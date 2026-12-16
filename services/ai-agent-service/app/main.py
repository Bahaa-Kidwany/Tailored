from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import json
import logging
import os
import re
import time
from contextlib import asynccontextmanager
from typing import Any, Dict, List, Optional, Set
from uuid import uuid4

import redis.asyncio as aioredis
from fastapi import Depends, FastAPI, HTTPException, Query, Request, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import create_engine, delete, text
from sqlmodel import Session, SQLModel, select

from tailored_kit import (
    ActorContext,
    ConflictError,
    EventEnvelope,
    InternalHttpClient,
    LangfuseClient,
    LlmClient,
    NotFoundError,
    OutboxEvent,
    OutboxRelay,
    ProcessedEvent,
    RedpandaConsumer,
    RedpandaProducer,
    RequestContext,
    ServiceSettings,
    TailoredError,
    audit_feature,
    create_service_app,
    require_internal_service,
    require_user,
)
from tailored_kit.telemetry_otel.setup import get_current_trace_context

from tailored_kit.outbox.model import is_event_processed, mark_event_processed
from app.ambient import (
    deterministic_embedding_768,
    evaluate_distillation_and_proactive_rules,
    update_agent_self_interaction,
    update_tier0_behavior_aggregates,
)
from app.coach import (
    _get_top_memory_facts,
    build_compact_behavior_summary,
    classify_turn_intent,
    extract_user_provided_facts,
    generate_coach_reply,
    normalize_prompt_for_topic_log,
    refine_proposal_text,
)
from app.models import (
    AgentCheckpointDB,
    AgentMessageDB,
    AgentThreadDB,
    BehavioralMemoryFactDB,
    ProactiveSuggestionDB,
    ProposalCardDB,
    UserBehaviorProfileDB,
    utc_now,
)

logger = logging.getLogger(__name__)


class AiAgentSettings(ServiceSettings):
    service_name: str = "ai-agent-service"
    database_url: str = "postgresql+psycopg://ai_agent_svc:tailored_ai_pass@postgres:5432/ai_agent_db"
    profile_service_url: str = "http://profile-service:8002"
    jobs_service_url: str = "http://jobs-service:8003"
    documents_service_url: str = "http://documents-service:8004"
    pipeline_service_url: str = "http://pipeline-service:8005"
    daily_token_budget: int = int(os.getenv("AGENT_DAILY_TOKEN_BUDGET", "150000"))


settings = AiAgentSettings()
engine = create_engine(settings.database_url, pool_pre_ping=True)
llm_client = LlmClient()
langfuse_client = LangfuseClient()

AI_TABLES = [
    UserBehaviorProfileDB.__table__,
    BehavioralMemoryFactDB.__table__,
    AgentThreadDB.__table__,
    AgentCheckpointDB.__table__,
    AgentMessageDB.__table__,
    ProposalCardDB.__table__,
    ProactiveSuggestionDB.__table__,
    OutboxEvent.__table__,
    ProcessedEvent.__table__,
]

ALLOWLIST_BEHAVIOR_EVENTS = {
    "ui.job.dwelled",
    "ui.jd.scrolled",
    "ui.skill_gap.clicked",
    "ui.job.saved_interest",
    "ui.job.hidden",
    "ui.persona.switched",
    "ui.studio.abandoned",
    "ui.proposal.resolved",
    "ui.studio.manual_undo_loop",
    "ui.radar.searched",
}


def _enqueue_outbox(
    session: Session,
    *,
    event_type: str,
    user_id: str,
    anon_id: Optional[str],
    feature_key: str,
    payload: Dict[str, Any],
) -> None:
    trace_id, span_id = get_current_trace_context()
    session.add(
        OutboxEvent(
            event_id=str(uuid4()),
            aggregate_type="ai_agent",
            aggregate_id=user_id,
            topic="ai.events.v1",
            event_type=event_type,
            partition_key=user_id,
            payload_json=json.dumps(payload, default=str),
            headers_json=json.dumps(
                {
                    "trace_id": trace_id,
                    "span_id": span_id,
                    "feature_key": feature_key,
                    "actor": {"user_id": user_id, "analytics_anon_id": anon_id},
                }
            ),
        )
    )


def _persist_user_stated_memories(
    session: Session,
    user_id: str,
    prompt: str,
    source_ref: str,
) -> List[BehavioralMemoryFactDB]:
    """
    Always-on detection & tracing of career facts shared by the user.
    Never gated by consent and cannot be disabled; traces source_ref for audit/edit/delete.
    """
    extracted = extract_user_provided_facts(prompt)
    if not extracted:
        return []

    existing = session.exec(
        select(BehavioralMemoryFactDB).where(
            BehavioralMemoryFactDB.user_id == user_id,
            BehavioralMemoryFactDB.status == "active",
        )
    ).all()
    by_norm = {f.fact_text.strip().lower(): f for f in existing}
    saved: List[BehavioralMemoryFactDB] = []

    for cat, fact_text in extracted:
        norm = fact_text.strip().lower()
        if norm in by_norm:
            row = by_norm[norm]
            row.last_reinforced_at = utc_now()
            row.confidence = 1.0
            try:
                src_ids = json.loads(row.source_event_ids_json or "[]")
            except Exception:
                src_ids = []
            if source_ref not in src_ids:
                src_ids.append(source_ref)
            row.source_event_ids_json = json.dumps(src_ids[-20:])
            session.add(row)
            saved.append(row)
        else:
            row = BehavioralMemoryFactDB(
                user_id=user_id,
                category=cat,
                fact_text=fact_text,
                embedding=deterministic_embedding_768(fact_text),
                confidence=1.0,
                source_event_ids_json=json.dumps([source_ref]),
                status="active",
            )
            session.add(row)
            by_norm[norm] = row
            saved.append(row)
    return saved


def _delete_user_ai_data(user_id: str) -> None:
    with Session(engine) as session:
        threads = session.exec(select(AgentThreadDB).where(AgentThreadDB.user_id == user_id)).all()
        for t in threads:
            session.exec(delete(ProposalCardDB).where(ProposalCardDB.thread_id == t.id))
            session.exec(delete(AgentMessageDB).where(AgentMessageDB.thread_id == t.id))
            session.exec(delete(AgentCheckpointDB).where(AgentCheckpointDB.thread_id == t.id))
        session.exec(delete(AgentThreadDB).where(AgentThreadDB.user_id == user_id))
        session.exec(delete(BehavioralMemoryFactDB).where(BehavioralMemoryFactDB.user_id == user_id))
        session.exec(delete(ProactiveSuggestionDB).where(ProactiveSuggestionDB.user_id == user_id))
        session.exec(delete(UserBehaviorProfileDB).where(UserBehaviorProfileDB.user_id == user_id))
        session.commit()


async def _is_passive_learning_allowed(redis_client: aioredis.Redis, user_id: str) -> bool:
    raw = await redis_client.get(f"consent:{user_id}")
    if not raw:
        return False
    try:
        data = json.loads(raw)
        return bool(data.get("ai_passive_learning", False))
    except Exception:
        return False


@asynccontextmanager
async def lifespan(app: FastAPI):
    with engine.connect() as conn:
        conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
        conn.commit()
    SQLModel.metadata.create_all(engine, tables=AI_TABLES)
    try:
        with engine.connect() as conn:
            conn.execute(
                text(
                    "CREATE INDEX IF NOT EXISTS ix_behavioral_memory_embedding_hnsw "
                    "ON behavioral_memory_facts USING hnsw (embedding vector_cosine_ops)"
                )
            )
            conn.execute(text("ALTER TABLE agent_threads ADD COLUMN IF NOT EXISTS rolling_summary TEXT"))
            conn.execute(text("ALTER TABLE agent_messages ADD COLUMN IF NOT EXISTS navigation_json JSONB"))
            conn.execute(text("ALTER TABLE agent_messages ADD COLUMN IF NOT EXISTS quick_replies_json JSONB"))
            conn.execute(text("ALTER TABLE agent_messages ADD COLUMN IF NOT EXISTS tier_used VARCHAR(32) DEFAULT 'tier0_zero_llm'"))
            conn.execute(text("ALTER TABLE agent_messages ADD COLUMN IF NOT EXISTS prompt_tokens INTEGER DEFAULT 0"))
            conn.execute(text("ALTER TABLE agent_messages ADD COLUMN IF NOT EXISTS completion_tokens INTEGER DEFAULT 0"))
            conn.commit()
    except Exception as exc:
        logger.warning("Schema / HNSW upgrade step skipped (%s)", exc)

    redis_client = aioredis.from_url(settings.redis_url, decode_responses=True)
    app.state.redis = redis_client

    producer = RedpandaProducer(settings.redpanda_brokers)
    try:
        await producer.start()
    except Exception as exc:
        logger.warning("Redpanda unavailable (%s)", exc)
    app.state.redpanda_producer = producer

    relay = OutboxRelay(
        session_factory=lambda: Session(engine),
        producer=producer,
        service_name=settings.service_name,
    )
    await relay.start()

    internal_http = InternalHttpClient(
        caller_service=settings.service_name,
        hmac_secret=settings.internal_hmac_secret,
        timeout_seconds=4.0,
    )
    app.state.internal_http = internal_http

    async def on_behavior_event(env: EventEnvelope) -> None:
        if env.event_id:
            with Session(engine) as session:
                if is_event_processed(session, env.event_id, ProcessedEvent):
                    return
                mark_event_processed(session, env.event_id, "ai-agent-cg", ProcessedEvent)
                session.commit()
        p = env.payload
        uid = p.get("user_id") or env.actor.user_id
        if env.event_type == "user.erasure.requested":
            if uid:
                _delete_user_ai_data(uid)
                await redis_client.delete(
                    f"agent:digest:profile:{uid}",
                    f"agent:digest:feed:{uid}",
                    f"agent:digest:docs:{uid}",
                    f"agent:digest:pipeline:{uid}",
                )
            return

        if not uid:
            return

        # Invalidate cached agent digests immediately when upstream state changes
        if env.event_type in ("profile.updated", "persona.changed"):
            await redis_client.delete(f"agent:digest:profile:{uid}", f"agent:digest:feed:{uid}")
            return
        if env.event_type.startswith("pipeline."):
            await redis_client.delete(f"agent:digest:pipeline:{uid}")
            return
        if env.event_type.startswith("documents.") or env.event_type.startswith("latex."):
            await redis_client.delete(f"agent:digest:docs:{uid}")
            return

        # Record user interactions with the AI Agent itself (Tier 0, $0 cost)
        if env.event_type in ("ai.proposal.resolved", "ai.action.confirmed", "ai.navigation.clicked", "ai.coach.mode_used"):
            if await _is_passive_learning_allowed(redis_client, uid):
                with Session(engine) as session:
                    update_agent_self_interaction(
                        session,
                        user_id=uid,
                        interaction_type=env.event_type,
                        payload=p,
                    )
                    session.commit()
            return

        if env.event_type not in ALLOWLIST_BEHAVIOR_EVENTS and p.get("event_name") not in ALLOWLIST_BEHAVIOR_EVENTS:
            return
        if not await _is_passive_learning_allowed(redis_client, uid):
            return

        ev_name = p.get("event_name") or env.event_type
        fk = p.get("feature_key") or env.feature_key or ev_name
        persona_track = p.get("persona_track") or "unknown"

        day_str = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        tokens_today = await _get_daily_tokens_used(redis_client, uid, day_str)
        budget_exhausted = tokens_today >= settings.daily_token_budget
        embed_usage: Dict[str, int] = {"embed_tokens": 0}
        overdue_cnt = int(p.get("overdue_count") or (p.get("properties") or {}).get("overdue_count") or 0)

        with Session(engine) as session:
            prof = update_tier0_behavior_aggregates(
                session,
                user_id=uid,
                event_id=env.event_id,
                event_name=ev_name,
                feature_key=fk,
                persona_track=persona_track,
                payload=p,
            )
            distilled, sugg = await evaluate_distillation_and_proactive_rules(
                session,
                redis_client,
                prof=prof,
                latest_event_id=env.event_id,
                llm_client=llm_client,
                pipeline_overdue_count=overdue_cnt,
                allow_remote_embed=not budget_exhausted,
                usage_out=embed_usage,
            )
            if distilled:
                _enqueue_outbox(
                    session,
                    event_type="ai.memory.distilled",
                    user_id=uid,
                    anon_id=env.actor.analytics_anon_id,
                    feature_key="ai.ambient.memory_distill",
                    payload={"user_id": uid, "facts_count": len(distilled)},
                )
            if sugg:
                _enqueue_outbox(
                    session,
                    event_type="ai.suggestion.emitted",
                    user_id=uid,
                    anon_id=env.actor.analytics_anon_id,
                    feature_key="ai.ambient.nudge_emit",
                    payload=sugg,
                )
            session.commit()

        if embed_usage.get("embed_tokens", 0) > 0:
            await _record_usage_metrics(
                redis_client,
                user_id=uid,
                tier_used="tier1_embed",
                prompt_tokens=embed_usage["embed_tokens"],
                completion_tokens=0,
            )

    consumer = RedpandaConsumer(
        brokers=settings.redpanda_brokers,
        topics=[
            "telemetry.interactions.v1",
            "identity.lifecycle.v1",
            "pipeline.events.v1",
            "profile.events.v1",
            "documents.events.v1",
            "ai.events.v1",
        ],
        group_id="ai-behavior-cg",
        handler=on_behavior_event,
        dlq_producer=producer,
    )
    try:
        await consumer.start()
    except Exception as exc:
        logger.warning("Consumer delayed (%s)", exc)

    try:
        yield
    finally:
        await consumer.stop()
        await internal_http.close()
        await relay.stop()
        await producer.stop()
        await redis_client.aclose()


app = create_service_app(
    settings,
    title="Tailored AI Agent & Ambient Intelligence Service",
    lifespan=lifespan,
)


# --- Schemas ---

class ThreadCreateRequest(BaseModel):
    surface: str = Field(default="cv", max_length=24)
    scope: str = Field(default="role", max_length=16)
    doc_id: Optional[str] = Field(default=None, max_length=64)
    job_id: Optional[str] = Field(default=None, max_length=64)
    title: str = Field(default="Studio Coach", max_length=200)


class MessageStreamRequest(BaseModel):
    prompt: str = Field(min_length=1, max_length=2000)
    mode: str = Field(default="Surgical", max_length=32)
    focused_anchor: Optional[Dict[str, str]] = None
    job_id: Optional[str] = Field(default=None, max_length=64)
    doc_id: Optional[str] = Field(default=None, max_length=64)


class BranchRequest(BaseModel):
    checkpoint_id: str = Field(min_length=1, max_length=64)
    new_prompt: str = Field(min_length=1, max_length=2000)
    mode: str = Field(default="Surgical", max_length=32)


class ProposalResolveRequest(BaseModel):
    action: str = Field(min_length=1, max_length=24)  # apply | skip | undo | refine
    refine_instruction: Optional[str] = Field(default=None, max_length=300)


class ActionConfirmRequest(BaseModel):
    confirm: bool = True


class SuggestionResolveRequest(BaseModel):
    status: str  # clicked | dismissed


# --- Threads & Streaming Coach ---

@app.get("/api/v1/agent/threads")
async def list_threads(
    surface: Optional[str] = Query(default=None),
    ctx: RequestContext = Depends(require_user),
) -> List[Dict[str, Any]]:
    with Session(engine) as session:
        stmt = select(AgentThreadDB).where(AgentThreadDB.user_id == ctx.user_id)
        if surface:
            stmt = stmt.where(AgentThreadDB.surface == surface)
        rows = session.exec(stmt.order_by(AgentThreadDB.updated_at.desc())).all()
        return [r.model_dump() for r in rows]


@app.post("/api/v1/agent/threads", status_code=status.HTTP_201_CREATED)
async def create_thread(
    payload: ThreadCreateRequest, ctx: RequestContext = Depends(require_user)
) -> Dict[str, Any]:
    with Session(engine) as session:
        t = AgentThreadDB(
            user_id=ctx.user_id,
            surface=payload.surface,
            scope=payload.scope,
            doc_id=payload.doc_id,
            job_id=payload.job_id,
            title=payload.title,
        )
        session.add(t)
        session.flush()
        cp = AgentCheckpointDB(thread_id=t.id, state_json=json.dumps({"turn": 0}))
        session.add(cp)
        session.flush()
        t.active_checkpoint_id = cp.id
        session.add(t)
        session.commit()
        session.refresh(t)
        return t.model_dump()


def _get_checkpoint_lineage(session: Session, thread_id: str, leaf_checkpoint_id: Optional[str]) -> Optional[Set[str]]:
    """Collects valid checkpoint IDs along the active ancestor branch for isolated thread branching."""
    if not leaf_checkpoint_id:
        return None
    all_cps = {
        cp.id: cp
        for cp in session.exec(select(AgentCheckpointDB).where(AgentCheckpointDB.thread_id == thread_id)).all()
    }
    if leaf_checkpoint_id not in all_cps:
        return None
    lineage: Set[str] = set()
    cur: Optional[str] = leaf_checkpoint_id
    while cur and cur not in lineage:
        lineage.add(cur)
        cp_row = all_cps.get(cur)
        cur = cp_row.parent_checkpoint_id if cp_row else None
    return lineage


@app.get("/api/v1/agent/threads/{thread_id}")
async def get_thread(
    thread_id: str,
    all_branches: bool = Query(default=False),
    ctx: RequestContext = Depends(require_user),
) -> Dict[str, Any]:
    with Session(engine) as session:
        t = session.get(AgentThreadDB, thread_id)
        if not t or t.user_id != ctx.user_id:
            raise NotFoundError("Thread not found.")
        stmt = select(AgentMessageDB).where(AgentMessageDB.thread_id == t.id)
        if not all_branches and t.active_checkpoint_id:
            lineage = _get_checkpoint_lineage(session, t.id, t.active_checkpoint_id)
            if lineage:
                stmt = stmt.where(AgentMessageDB.checkpoint_id.in_(lineage))
        msgs = session.exec(stmt.order_by(AgentMessageDB.created_at.asc())).all()
        proposals = {
            p.message_id: p.model_dump()
            for p in session.exec(select(ProposalCardDB).where(ProposalCardDB.thread_id == t.id)).all()
        }
        formatted_msgs = []
        for m in msgs:
            d = m.model_dump()
            if m.id in proposals:
                d["proposal"] = proposals[m.id]
            if m.navigation_json:
                d["navigationCard"] = json.loads(m.navigation_json)
            if m.quick_replies_json:
                d["quickReplies"] = json.loads(m.quick_replies_json)
            formatted_msgs.append(d)
        return {"thread": t.model_dump(), "messages": formatted_msgs}


async def _fetch_cached_slice(
    redis_client: aioredis.Redis,
    client: InternalHttpClient,
    *,
    cache_key: str,
    ttl_seconds: int,
    url: str,
    params: Optional[Dict[str, Any]] = None,
    default_value: Any = None,
) -> Any:
    try:
        cached = await redis_client.get(cache_key)
        if cached:
            return json.loads(cached)
    except Exception:
        pass
    try:
        resp = await client.get(url, params=params)
        if resp.status_code == 200:
            data = resp.json()
            try:
                await redis_client.setex(cache_key, ttl_seconds, json.dumps(data, default=str))
            except Exception:
                pass
            return data
    except Exception as exc:
        logger.debug("Agent slice fetch failed for %s: %s", url, exc)
    return default_value


async def _get_daily_tokens_used(redis_client: aioredis.Redis, user_id: str, day_str: str) -> int:
    tok_key = f"agent:tokens:daily:{user_id}:{day_str}"
    try:
        raw = await redis_client.get(tok_key)
        if raw is not None:
            return max(0, int(raw))
    except Exception:
        pass
    total = 0
    try:
        with Session(engine) as session:
            rows = session.exec(
                select(AgentMessageDB)
                .join(AgentThreadDB, AgentMessageDB.thread_id == AgentThreadDB.id)
                .where(AgentThreadDB.user_id == user_id)
            ).all()
            for m in rows:
                ca = m.created_at
                if ca and ca.date().isoformat() == day_str:
                    total += max(0, int(m.prompt_tokens or 0)) + max(0, int(m.completion_tokens or 0))
        if total:
            await redis_client.setex(tok_key, 172800, str(total))
    except Exception:
        pass
    return total


async def _record_usage_metrics(
    redis_client: aioredis.Redis,
    *,
    user_id: str,
    tier_used: str,
    prompt_tokens: int,
    completion_tokens: int,
) -> None:
    day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    tok_key = f"agent:tokens:daily:{user_id}:{day}"
    tier_key = f"agent:tiers:daily:{user_id}:{day}"
    total = max(0, int(prompt_tokens) + int(completion_tokens))
    try:
        if total:
            cnt = await redis_client.incrby(tok_key, total)
            if cnt == total:
                await redis_client.expire(tok_key, 172800)
        await redis_client.hincrby(tier_key, tier_used, 1)
        await redis_client.expire(tier_key, 172800)
    except Exception:
        pass


async def _run_coach_turn_and_stream(
    *,
    request: Request,
    ctx: RequestContext,
    thread_id: str,
    prompt: str,
    mode: str,
    focused_anchor: Optional[Dict[str, str]],
    job_id: Optional[str],
    doc_id: Optional[str],
    parent_checkpoint_id: Optional[str] = None,
):
    client: InternalHttpClient = request.app.state.internal_http
    redis_client: aioredis.Redis = request.app.state.redis
    trace_id, _ = get_current_trace_context()

    with Session(engine) as session:
        thread = session.get(AgentThreadDB, thread_id)
        if not thread or thread.user_id != ctx.user_id:
            raise NotFoundError("Thread not found.")

        eff_job_id = job_id or thread.job_id
        eff_doc_id = doc_id or thread.doc_id
        surface = thread.surface
        scope = thread.scope
        rolling_summary = thread.rolling_summary
        parent_cp = parent_checkpoint_id or thread.active_checkpoint_id
        if parent_checkpoint_id:
            cp_parent = session.get(AgentCheckpointDB, parent_checkpoint_id)
            if not cp_parent or cp_parent.thread_id != thread.id:
                raise NotFoundError("Checkpoint not found.")

    intent_info = classify_turn_intent(prompt, surface=surface, mode=mode, scope=scope)
    req_slices = intent_info["required_slices"]
    q_filter = intent_info.get("query_filter")

    day_str = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    tokens_today = await _get_daily_tokens_used(redis_client, ctx.user_id, day_str)
    budget_exhausted = tokens_today >= settings.daily_token_budget
    allow_passive = await _is_passive_learning_allowed(redis_client, ctx.user_id)

    with Session(engine) as session:
        thread = session.get(AgentThreadDB, thread_id)
        lineage_ids = _get_checkpoint_lineage(session, thread.id, parent_cp)

        msg_stmt = select(AgentMessageDB).where(AgentMessageDB.thread_id == thread.id)
        if lineage_ids:
            msg_stmt = msg_stmt.where(AgentMessageDB.checkpoint_id.in_(lineage_ids))
        prior_msgs = session.exec(msg_stmt.order_by(AgentMessageDB.created_at.asc())).all()

        prior_user_texts = [m.content_text for m in prior_msgs if m.role == "user"]
        recent_messages = [
            {"role": m.role, "text": m.content_text}
            for m in prior_msgs[-6:]
        ]
        if len(prior_msgs) >= 6 and (not rolling_summary or len(prior_msgs) % 4 == 0):
            rolling_summary = (
                "Earlier context: "
                + " ; ".join(f"{m.role[:1]}:{m.content_text[:48]}" for m in prior_msgs[:-4])[:380]
            )
            thread.rolling_summary = rolling_summary

        cp = AgentCheckpointDB(
            thread_id=thread.id,
            parent_checkpoint_id=parent_cp,
            state_json=json.dumps({"prompt": prompt[:200], "mode": mode, "intent": intent_info["intent"]}),
        )
        session.add(cp)
        session.flush()
        cp_id = cp.id

        memory_facts: List[str] = []
        embed_tokens = 0
        if "memory_facts" in req_slices:
            memory_facts, embed_tokens = await _get_top_memory_facts(
                session,
                ctx.user_id,
                prompt,
                llm_client=llm_client,
                allow_remote_embed=not budget_exhausted,
            )

        # Always recall user-provided career memories (cannot be disabled)
        user_stated_rows = session.exec(
            select(BehavioralMemoryFactDB)
            .where(
                BehavioralMemoryFactDB.user_id == ctx.user_id,
                BehavioralMemoryFactDB.status == "active",
                BehavioralMemoryFactDB.category.startswith("user_"),
            )
            .order_by(BehavioralMemoryFactDB.last_reinforced_at.desc())
            .limit(12)
        ).all()
        for urow in user_stated_rows:
            if urow.fact_text not in memory_facts:
                memory_facts.append(urow.fact_text)

        behavior_summary = ""
        if "behavior_profile" in req_slices:
            bprof = session.get(UserBehaviorProfileDB, ctx.user_id)
            if bprof:
                behavior_summary = build_compact_behavior_summary(bprof.model_dump())

        user_msg = AgentMessageDB(
            thread_id=thread.id,
            checkpoint_id=cp_id,
            role="user",
            content_text=prompt,
            focused_anchor_json=json.dumps(focused_anchor) if focused_anchor else None,
        )
        session.add(user_msg)
        session.flush()
        newly_captured = _persist_user_stated_memories(
            session,
            ctx.user_id,
            prompt,
            f"chat:{thread.id}:{user_msg.id}",
        )
        for nrow in newly_captured:
            if nrow.fact_text not in memory_facts:
                memory_facts.append(nrow.fact_text)
        thread.active_checkpoint_id = cp_id
        thread.updated_at = utc_now()
        session.add(thread)
        session.commit()

    async def _empty_dict() -> Dict[str, Any]:
        return {}

    async def _empty_list() -> List[Any]:
        return []

    async def sse_gen():
        t_start = time.perf_counter()
        initial_step = f"Routing {intent_info['intent']} and checking grounded context..."
        yield f"event: thinking_step\ndata: {json.dumps({'step': initial_step})}\n\n"

        prof_coro = (
            _fetch_cached_slice(
                redis_client,
                client,
                cache_key=f"agent:digest:profile:{ctx.user_id}",
                ttl_seconds=300,
                url=f"{settings.profile_service_url}/internal/profiles/{ctx.user_id}/agent-digest",
                default_value={},
            )
            if "profile_digest" in req_slices
            else _empty_dict()
        )
        job_coro = (
            _fetch_cached_slice(
                redis_client,
                client,
                cache_key=f"agent:digest:job:{ctx.user_id}:{eff_job_id}",
                ttl_seconds=300,
                url=f"{settings.jobs_service_url}/internal/jobs/{eff_job_id}/fit-context",
                params={"user_id": ctx.user_id},
                default_value={},
            )
            if ("job_ctx" in req_slices and eff_job_id)
            else _empty_dict()
        )
        feed_cache_key = (
            f"agent:digest:feed:{ctx.user_id}:q:{q_filter.lower()}"
            if q_filter
            else f"agent:digest:feed:{ctx.user_id}"
        )
        feed_coro = (
            _fetch_cached_slice(
                redis_client,
                client,
                cache_key=feed_cache_key,
                ttl_seconds=120,
                url=f"{settings.jobs_service_url}/internal/jobs/agent-feed",
                params={"user_id": ctx.user_id, **({"q": q_filter} if q_filter else {}), "limit": 12},
                default_value={"items": []},
            )
            if "feed_jobs" in req_slices
            else _empty_dict()
        )
        docs_coro = (
            _fetch_cached_slice(
                redis_client,
                client,
                cache_key=f"agent:digest:docs:{ctx.user_id}",
                ttl_seconds=180,
                url=f"{settings.documents_service_url}/internal/documents/by-user/{ctx.user_id}",
                params={"limit": 10},
                default_value=[],
            )
            if "saved_docs" in req_slices
            else _empty_list()
        )
        pipe_coro = (
            _fetch_cached_slice(
                redis_client,
                client,
                cache_key=f"agent:digest:pipeline:{ctx.user_id}",
                ttl_seconds=180,
                url=f"{settings.pipeline_service_url}/internal/pipeline/by-user/{ctx.user_id}",
                params={"limit": 12},
                default_value=[],
            )
            if "pipeline_items" in req_slices
            else _empty_list()
        )

        prof_summary, job_ctx, feed_payload, saved_docs, pipeline_items = await asyncio.gather(
            prof_coro, job_coro, feed_coro, docs_coro, pipe_coro
        )
        radar_jobs = feed_payload.get("items", []) if isinstance(feed_payload, dict) else []

        reply = await generate_coach_reply(
            prompt=prompt,
            surface=surface,
            mode=mode,
            profile_summary=prof_summary,
            job_ctx=job_ctx,
            prior_user_texts=prior_user_texts,
            memory_facts=memory_facts,
            focused_anchor=focused_anchor,
            saved_docs=saved_docs,
            radar_jobs=radar_jobs,
            pipeline_items=pipeline_items,
            behavior_summary=behavior_summary,
            rolling_summary=rolling_summary,
            recent_messages=recent_messages,
            intent_info=intent_info,
            llm_client=llm_client,
            force_tier0=budget_exhausted,
        )
        tier_used = reply.get("tier_used") or "tier0_zero_llm"
        prompt_tokens = int(reply.get("prompt_tokens") or 0) + embed_tokens
        completion_tokens = int(reply.get("completion_tokens") or 0)
        await _record_usage_metrics(
            redis_client,
            user_id=ctx.user_id,
            tier_used=tier_used,
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
        )

        if trace_id:
            await langfuse_client.record_trace(
                trace_id=trace_id,
                name=f"coach.{surface}.{intent_info['intent']}",
                user_id=ctx.analytics_anon_id or "anonymous",
                input_data={"prompt": redact_pii(prompt), "mode": mode, "surface": surface, "slices": sorted(req_slices)},
                output_data={
                    "text": redact_pii(reply.get("text")),
                    "tier_used": tier_used,
                    "prompt_tokens": prompt_tokens,
                    "completion_tokens": completion_tokens,
                    "has_proposal": bool(reply.get("proposal")),
                    "has_action_card": bool(reply.get("action_card")),
                    "has_navigation_card": bool(reply.get("navigation_card")),
                },
                metadata={"thread_id": thread_id, "job_id": eff_job_id, "doc_id": eff_doc_id},
            )

        with Session(engine) as session:
            if allow_passive:
                update_agent_self_interaction(
                    session,
                    user_id=ctx.user_id,
                    interaction_type="ai.coach.mode_used",
                    payload={"mode": mode, "intent": intent_info["intent"]},
                )
            assistant_msg = AgentMessageDB(
                thread_id=thread_id,
                checkpoint_id=cp_id,
                role="assistant",
                content_text=reply["text"],
                thinking_summary=reply.get("thinking_summary"),
                resources_json=json.dumps(reply["resources"]) if reply.get("resources") else None,
                action_card_json=json.dumps(reply["action_card"]) if reply.get("action_card") else None,
                audit_json=json.dumps(reply["audit"]) if reply.get("audit") else None,
                navigation_json=json.dumps(reply["navigation_card"]) if reply.get("navigation_card") else None,
                quick_replies_json=json.dumps(reply["quick_replies"]) if reply.get("quick_replies") else None,
                tier_used=tier_used,
                prompt_tokens=prompt_tokens,
                completion_tokens=completion_tokens,
                langfuse_trace_id=trace_id,
            )
            session.add(assistant_msg)
            session.flush()

            proposal_dict = None
            if reply.get("proposal"):
                pr_in = reply["proposal"]
                pcard = ProposalCardDB(
                    thread_id=thread_id,
                    message_id=assistant_msg.id,
                    user_id=ctx.user_id,
                    doc_id=eff_doc_id,
                    target_anchor_id=pr_in["targetAnchorId"],
                    target_label=pr_in["targetLabel"],
                    old_text=pr_in["oldText"],
                    new_text=pr_in["newText"],
                    is_metric_question=bool(pr_in.get("isMetricQuestion")),
                )
                session.add(pcard)
                session.flush()
                proposal_dict = {
                    "id": pcard.id,
                    "targetAnchorId": pcard.target_anchor_id,
                    "targetLabel": pcard.target_label,
                    "oldText": pcard.old_text,
                    "newText": pcard.new_text,
                    "status": pcard.status,
                    "isMetricQuestion": pcard.is_metric_question,
                }
                if pcard.is_metric_question:
                    _enqueue_outbox(
                        session,
                        event_type="ai.metric.intercepted",
                        user_id=ctx.user_id,
                        anon_id=ctx.analytics_anon_id,
                        feature_key="ai.studio.metric_guard",
                        payload={"user_id": ctx.user_id, "proposal_id": pcard.id, "thread_id": thread_id},
                    )

            action_dict = None
            if reply.get("action_card"):
                ac = dict(reply["action_card"])
                ac["id"] = f"act_{assistant_msg.id[:12]}"
                assistant_msg.action_card_json = json.dumps(ac)
                session.add(assistant_msg)
                action_dict = ac

            latency_ms = max(0, int((time.perf_counter() - t_start) * 1000))
            emitted_card_type = (
                "proposal"
                if proposal_dict
                else "action"
                if action_dict
                else "navigation"
                if reply.get("navigation_card")
                else "resource"
                if reply.get("resources")
                else "audit"
                if reply.get("audit")
                else "none"
            )
            llm_fallback_triggered = (
                1
                if (
                    intent_info.get("llm_tier") != "tier0_zero_llm"
                    and getattr(llm_client, "is_configured", False)
                    and not budget_exhausted
                    and tier_used == "tier0_zero_llm"
                )
                else 0
            )
            known_companies: List[str] = []
            if isinstance(job_ctx, dict) and job_ctx.get("company_name"):
                known_companies.append(str(job_ctx["company_name"]))
            for rj in radar_jobs or []:
                if isinstance(rj, dict) and rj.get("company_name"):
                    known_companies.append(str(rj["company_name"]))
            for pi in pipeline_items or []:
                if isinstance(pi, dict) and pi.get("company_name"):
                    known_companies.append(str(pi["company_name"]))
            topic_meta = normalize_prompt_for_topic_log(prompt, intent_info["intent"], known_companies)
            _enqueue_outbox(
                session,
                event_type="ai.turn.topic_logged",
                user_id=ctx.user_id,
                anon_id=ctx.analytics_anon_id,
                feature_key="ai.coach.topic_log",
                payload={
                    "surface": surface,
                    "mode": mode,
                    "routed_intent": intent_info["intent"],
                    "topic_key": topic_meta["topic_key"],
                    "normalized_template": topic_meta["normalized_template"],
                    "template_hash": topic_meta["template_hash"],
                    "tier_used": tier_used,
                    "prompt_tokens": int(reply.get("prompt_tokens") or 0),
                    "completion_tokens": completion_tokens,
                    "embed_tokens": embed_tokens,
                    "latency_ms": latency_ms,
                    "emitted_card_type": emitted_card_type,
                    "llm_fallback_triggered": llm_fallback_triggered,
                    "slices_fetched": sorted(req_slices),
                },
            )

            session.commit()
            msg_id = assistant_msg.id

        if reply.get("thinking_summary") and reply["thinking_summary"] != initial_step:
            yield f"event: thinking_step\ndata: {json.dumps({'step': reply['thinking_summary']})}\n\n"
            await asyncio.sleep(0.01)

        tokens = re.findall(r"[^\S\n]*\S+[^\S\n]*|\n", reply["text"]) or [reply["text"]]
        chunk_size = max(6, len(tokens) // 4 + 1)
        for idx in range(0, len(tokens), chunk_size):
            chunk = "".join(tokens[idx : idx + chunk_size])
            yield f"event: text_delta\ndata: {json.dumps({'delta': chunk})}\n\n"
        if proposal_dict:
            yield f"event: proposal_card\ndata: {json.dumps(proposal_dict)}\n\n"
        if action_dict:
            yield f"event: action_card\ndata: {json.dumps(action_dict)}\n\n"
        if reply.get("navigation_card"):
            yield f"event: navigation_card\ndata: {json.dumps(reply['navigation_card'])}\n\n"
        if reply.get("resources"):
            yield f"event: resource_list\ndata: {json.dumps(reply['resources'])}\n\n"
        if reply.get("audit"):
            yield f"event: audit_summary\ndata: {json.dumps(reply['audit'])}\n\n"
        if reply.get("quick_replies"):
            yield f"event: quick_replies\ndata: {json.dumps(reply['quick_replies'])}\n\n"
        yield (
            f"event: done\ndata: {json.dumps({'message_id': msg_id, 'checkpoint_id': cp_id, 'langfuse_trace_id': trace_id, 'tier_used': tier_used, 'prompt_tokens': prompt_tokens, 'completion_tokens': completion_tokens})}\n\n"
        )

    return StreamingResponse(
        sse_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


_EMAIL_PII_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_PHONE_PII_RE = re.compile(r"\+?\d[\d\s\-()]{7,}\d")
_BEARER_PII_RE = re.compile(r"\bBearer\s+[A-Za-z0-9._\-]+\b", re.IGNORECASE)
_MEM_AGENT_RL: Dict[str, tuple[int, float]] = {}


def redact_pii(text: Optional[str]) -> str:
    if not text:
        return ""
    cleaned = _EMAIL_PII_RE.sub("[REDACTED_EMAIL]", text)
    cleaned = _BEARER_PII_RE.sub("Bearer [REDACTED]", cleaned)
    cleaned = _PHONE_PII_RE.sub("[REDACTED_PHONE]", cleaned)
    return cleaned


async def _enforce_agent_rate_limit(request: Request, user_id: str, limit: int = 30, window_s: int = 60) -> None:
    key = f"rl:agent:{user_id}"
    redis_client = getattr(request.app.state, "redis", None)
    if redis_client is not None and hasattr(redis_client, "incr"):
        try:
            count = await redis_client.incr(key)
            if count == 1 and hasattr(redis_client, "expire"):
                await redis_client.expire(key, window_s)
            if int(count) > limit:
                raise HTTPException(status_code=429, detail="Agent rate limit exceeded. Please wait a minute.")
            return
        except HTTPException:
            raise
        except Exception:
            pass
    now = time.time()
    cnt, exp = _MEM_AGENT_RL.get(key, (0, now + window_s))
    if now > exp:
        cnt, exp = 0, now + window_s
    cnt += 1
    _MEM_AGENT_RL[key] = (cnt, exp)
    if cnt > limit:
        raise HTTPException(status_code=429, detail="Agent rate limit exceeded. Please wait a minute.")


@app.post("/api/v1/agent/threads/{thread_id}/messages:stream")
@audit_feature(feature_key="ai.coach.chat_turn", resource_type="agent_message", action="stream_turn")
async def stream_coach_message(
    thread_id: str,
    payload: MessageStreamRequest,
    request: Request,
    ctx: RequestContext = Depends(require_user),
):
    await _enforce_agent_rate_limit(request, ctx.user_id)
    return await _run_coach_turn_and_stream(
        request=request,
        ctx=ctx,
        thread_id=thread_id,
        prompt=payload.prompt,
        mode=payload.mode,
        focused_anchor=payload.focused_anchor,
        job_id=payload.job_id,
        doc_id=payload.doc_id,
    )


@app.post("/api/v1/agent/threads/{thread_id}/branch")
async def branch_thread(
    thread_id: str,
    payload: BranchRequest,
    request: Request,
    ctx: RequestContext = Depends(require_user),
):
    await _enforce_agent_rate_limit(request, ctx.user_id)
    return await _run_coach_turn_and_stream(
        request=request,
        ctx=ctx,
        thread_id=thread_id,
        prompt=payload.new_prompt,
        mode=payload.mode,
        focused_anchor=None,
        job_id=None,
        doc_id=None,
        parent_checkpoint_id=payload.checkpoint_id,
    )


@app.post("/api/v1/agent/proposals/{proposal_id}/resolve")
@audit_feature(feature_key="ai.coach.proposal.resolve", resource_type="proposal_card", action="resolve")
async def resolve_proposal(
    proposal_id: str,
    payload: ProposalResolveRequest,
    request: Request,
    ctx: RequestContext = Depends(require_user),
) -> Dict[str, Any]:
    client: InternalHttpClient = request.app.state.internal_http
    redis_client: aioredis.Redis = request.app.state.redis
    action = payload.action.lower().strip()

    with Session(engine) as session:
        card = session.get(ProposalCardDB, proposal_id)
        if not card or card.user_id != ctx.user_id:
            raise NotFoundError("Proposal card not found.")

        if action in ("undo", "undone"):
            if card.status != "applied":
                raise ConflictError(f"Only applied proposals can be undone (current: {card.status}).")
        elif action in ("refine", "apply", "applied", "skip", "skipped"):
            if card.status != "pending":
                raise ConflictError(f"Proposal already {card.status}.")
        else:
            raise TailoredError(f"Unsupported proposal action: {action}", status_code=400, error_code="INVALID_ACTION")

        doc_id = card.doc_id
        old_text = card.old_text
        current_new_text = card.new_text
        thread_id = card.thread_id
        card_id = card.id
        prior_user_texts = [
            m.content_text
            for m in session.exec(
                select(AgentMessageDB)
                .where(AgentMessageDB.thread_id == thread_id, AgentMessageDB.role == "user")
                .order_by(AgentMessageDB.created_at.asc())
            ).all()
        ]

    refined_text: Optional[str] = None
    if action == "refine":
        prof_summary = await _fetch_cached_slice(
            redis_client,
            client,
            cache_key=f"agent:digest:profile:{ctx.user_id}",
            ttl_seconds=300,
            url=f"{settings.profile_service_url}/internal/profiles/{ctx.user_id}/agent-digest",
            default_value={},
        )
        day_str = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        budget_exhausted = (await _get_daily_tokens_used(redis_client, ctx.user_id, day_str)) >= settings.daily_token_budget
        refined_cand, ref_meta = await refine_proposal_text(
            old_text=old_text,
            current_new_text=current_new_text,
            instruction=payload.refine_instruction or "concise",
            profile_summary=prof_summary,
            prior_user_texts=prior_user_texts,
            llm_client=llm_client,
            allow_llm=not budget_exhausted,
        )
        if ref_meta.get("error") == "unverified_metric":
            raise TailoredError(
                f"Cannot refine with unverified numbers ({', '.join(ref_meta.get('missing') or [])}) absent from your Master Profile.",
                status_code=422,
                error_code="UNVERIFIED_METRIC",
                metadata={"missing": ref_meta.get("missing") or []},
            )
        p_tok = int(ref_meta.get("prompt_tokens") or 0)
        c_tok = int(ref_meta.get("completion_tokens") or 0)
        if p_tok or c_tok:
            await _record_usage_metrics(
                redis_client,
                user_id=ctx.user_id,
                tier_used=str(ref_meta.get("tier_used") or "tier2_fast"),
                prompt_tokens=p_tok,
                completion_tokens=c_tok,
            )
        refined_text = refined_cand
    elif action in ("apply", "applied") and doc_id:
        try:
            resp = await client.patch(
                f"{settings.documents_service_url}/internal/documents/{doc_id}/apply-proposal",
                json={
                    "user_id": ctx.user_id,
                    "old_text": old_text,
                    "new_text": current_new_text,
                    "proposal_card_id": card_id,
                },
            )
        except Exception as exc:
            raise TailoredError(
                f"Failed to apply proposal to document: {exc}",
                status_code=502,
                error_code="UPSTREAM_DOC_APPLY_FAILED",
            )
        if resp.status_code >= 400:
            raise TailoredError(
                f"Document service rejected proposal apply (HTTP {resp.status_code}).",
                status_code=502,
                error_code="UPSTREAM_DOC_APPLY_FAILED",
            )
        await redis_client.delete(f"agent:digest:docs:{ctx.user_id}")

    with Session(engine) as session:
        card = session.get(ProposalCardDB, proposal_id)
        if not card or card.user_id != ctx.user_id:
            raise NotFoundError("Proposal card not found.")
        if action == "refine":
            if card.status != "pending":
                raise ConflictError(f"Proposal already {card.status}.")
            card.refine_count += 1
            card.new_text = refined_text or card.new_text
        elif action in ("apply", "applied"):
            if card.status != "pending":
                raise ConflictError(f"Proposal already {card.status}.")
            card.status = "applied"
            card.resolved_at = utc_now()
        elif action in ("skip", "skipped"):
            if card.status != "pending":
                raise ConflictError(f"Proposal already {card.status}.")
            card.status = "skipped"
            card.resolved_at = utc_now()
        elif action in ("undo", "undone"):
            if card.status != "applied":
                raise ConflictError("Only applied proposals can be undone.")
            card.status = "undone"
            card.resolved_at = utc_now()

        score_map = {"applied": 1.0, "skipped": 0.0, "undone": -1.0, "pending": 0.5}
        eval_score = score_map.get(card.status, 0.5)
        msg_obj = session.get(AgentMessageDB, card.message_id)
        trace_id_for_score = (msg_obj.langfuse_trace_id if msg_obj else None) or get_current_trace_context()[0]
        session.add(card)
        _enqueue_outbox(
            session,
            event_type="ai.proposal.resolved",
            user_id=ctx.user_id,
            anon_id=ctx.analytics_anon_id,
            feature_key="ai.coach.proposal.resolve",
            payload={
                "user_id": ctx.user_id,
                "proposal_id": card.id,
                "resolution": card.status,
                "eval_score": eval_score,
            },
        )
        session.commit()
        session.refresh(card)
        out_card = card.model_dump()

    if trace_id_for_score:
        await langfuse_client.record_score(
            trace_id=trace_id_for_score,
            name="proposal_resolution",
            value=eval_score,
            comment=f"action={action},status={out_card['status']}",
        )
    return {"proposal": out_card, "langfuse_eval_score": eval_score}


@app.post("/api/v1/agent/actions/{action_id}/confirm")
@audit_feature(feature_key="ai.coach.action.confirm", resource_type="action_card", action="confirm")
async def confirm_action_card(
    action_id: str,
    payload: ActionConfirmRequest,
    request: Request,
    ctx: RequestContext = Depends(require_user),
) -> Dict[str, Any]:
    client: InternalHttpClient = request.app.state.internal_http
    redis_client: aioredis.Redis = request.app.state.redis
    if not action_id.startswith("act_"):
        raise NotFoundError("Action card not found.")
    msg_prefix = action_id[4:]
    if len(msg_prefix) < 8:
        raise NotFoundError("Action card not found.")

    allow_passive = await _is_passive_learning_allowed(redis_client, ctx.user_id)

    with Session(engine) as session:
        msg = session.exec(
            select(AgentMessageDB)
            .join(AgentThreadDB, AgentMessageDB.thread_id == AgentThreadDB.id)
            .where(
                AgentThreadDB.user_id == ctx.user_id,
                AgentMessageDB.id.startswith(msg_prefix),
            )
        ).first()
        if not msg or not msg.action_card_json:
            raise NotFoundError("Action card not found.")
        ac = json.loads(msg.action_card_json)
        if ac.get("status") != "pending":
            raise ConflictError(f"Action card already {ac.get('status')}.")
        msg_id = msg.id
        action_type = str(ac.get("actionType") or "")
        p = ac.get("payload") or {}

    if not payload.confirm:
        with Session(engine) as session:
            msg = session.get(AgentMessageDB, msg_id)
            if not msg or not msg.action_card_json:
                raise NotFoundError("Action card not found.")
            ac = json.loads(msg.action_card_json)
            if ac.get("status") != "pending":
                raise ConflictError(f"Action card already {ac.get('status')}.")
            ac["status"] = "cancelled"
            msg.action_card_json = json.dumps(ac)
            session.add(msg)
            if allow_passive:
                update_agent_self_interaction(
                    session,
                    user_id=ctx.user_id,
                    interaction_type="ai.action.confirmed",
                    payload={"action_type": action_type, "confirmed": False},
                )
            session.commit()
            return {"status": "cancelled", "action_card": ac}

    action_result: Dict[str, Any] = {}
    redirect_route: Optional[str] = None

    async def _checked_downstream(coro, err_label: str) -> Dict[str, Any]:
        try:
            resp = await coro
        except Exception as exc:
            raise TailoredError(
                f"{err_label} failed: {exc}",
                status_code=502,
                error_code="UPSTREAM_ACTION_FAILED",
            )
        if resp.status_code >= 400:
            raise TailoredError(
                f"{err_label} rejected (HTTP {resp.status_code}).",
                status_code=502,
                error_code="UPSTREAM_ACTION_FAILED",
            )
        return resp.json()

    if action_type == "pipeline_stage" and p.get("jobId"):
        action_result = await _checked_downstream(
            client.patch(
                f"{settings.pipeline_service_url}/internal/pipeline/by-job/{p['jobId']}",
                json={
                    "user_id": ctx.user_id,
                    "status": p.get("status", "applied"),
                    "company_name": p.get("company_name", ""),
                    "job_title": p.get("job_title", ""),
                },
            ),
            "Pipeline update",
        )
        await redis_client.delete(f"agent:digest:pipeline:{ctx.user_id}")
    elif action_type in ("save_interest", "hide_job") and (p.get("jobId") or p.get("legacyJobId")):
        target_jid = p.get("jobId") or p.get("legacyJobId")
        action_result = await _checked_downstream(
            client.post(
                f"{settings.jobs_service_url}/internal/jobs/{target_jid}/triage",
                json={"user_id": ctx.user_id, "action": action_type},
            ),
            "Job triage",
        )
        await redis_client.delete(f"agent:digest:feed:{ctx.user_id}")
    elif action_type == "switch_persona" and p.get("persona_id"):
        action_result = await _checked_downstream(
            client.patch(
                f"{settings.profile_service_url}/internal/profiles/{ctx.user_id}/active-persona",
                json={"persona_id": p["persona_id"]},
            ),
            "Persona switch",
        )
        await redis_client.delete(
            f"agent:digest:profile:{ctx.user_id}",
            f"agent:digest:feed:{ctx.user_id}",
        )
    elif action_type == "trigger_radar_sweep":
        sweep_cd_key = f"agent:sweep:cooldown:{ctx.user_id}"
        if await redis_client.get(sweep_cd_key):
            raise TailoredError(
                "Radar sweep cooldown active. Please wait a few minutes before starting another sweep.",
                status_code=429,
                error_code="SWEEP_COOLDOWN",
            )
        action_result = await _checked_downstream(
            client.post(
                f"{settings.jobs_service_url}/internal/jobs/agent-sweep",
                json={
                    "user_id": ctx.user_id,
                    "query": p.get("query", "AI & Data Science"),
                    "location": p.get("location", "Egypt, Saudi Arabia, Remote"),
                },
            ),
            "Radar sweep",
        )
        await redis_client.setex(sweep_cd_key, 300, "1")
        await redis_client.delete(f"agent:digest:feed:{ctx.user_id}")
    elif action_type in ("navigate", "start_tailor_cv"):
        redirect_route = p.get("route")

    with Session(engine) as session:
        msg = session.get(AgentMessageDB, msg_id)
        if not msg or not msg.action_card_json:
            raise NotFoundError("Action card not found.")
        ac = json.loads(msg.action_card_json)
        if ac.get("status") != "pending":
            raise ConflictError(f"Action card already {ac.get('status')}.")
        ac["status"] = "confirmed"
        msg.action_card_json = json.dumps(ac)
        session.add(msg)
        if allow_passive:
            update_agent_self_interaction(
                session,
                user_id=ctx.user_id,
                interaction_type="ai.action.confirmed",
                payload={"action_type": action_type, "confirmed": True},
            )
        _enqueue_outbox(
            session,
            event_type="ai.action.confirmed",
            user_id=ctx.user_id,
            anon_id=ctx.analytics_anon_id,
            feature_key="ai.coach.action.confirm",
            payload={"user_id": ctx.user_id, "action_type": action_type, "confirmed": True},
        )
        session.commit()
        return {
            "status": "confirmed",
            "action_card": ac,
            "result": action_result,
            "redirect_route": redirect_route,
        }


@app.get("/api/v1/agent/usage")
async def get_agent_usage(
    request: Request,
    ctx: RequestContext = Depends(require_user),
) -> Dict[str, Any]:
    redis_client: aioredis.Redis = request.app.state.redis
    day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    tokens_used = await _get_daily_tokens_used(redis_client, ctx.user_id, day)
    tiers_raw = await redis_client.hgetall(f"agent:tiers:daily:{ctx.user_id}:{day}")
    tiers = {k: int(v) for k, v in tiers_raw.items()}
    return {
        "date": day,
        "tokens_used": tokens_used,
        "daily_token_budget": settings.daily_token_budget,
        "remaining_tokens": max(0, settings.daily_token_budget - tokens_used),
        "tiers": tiers,
    }


# --- AI Behavioral Memory Inspector & Proactive Suggestions ---

class MemoryFactCreateRequest(BaseModel):
    fact_text: str = Field(..., min_length=3, max_length=600)
    category: str = Field(default="user_fact", max_length=32)


class MemoryFactUpdateRequest(BaseModel):
    fact_text: str = Field(..., min_length=3, max_length=600)
    category: Optional[str] = Field(default=None, max_length=32)


@app.get("/api/v1/agent/memory")
async def get_ai_memory(ctx: RequestContext = Depends(require_user)) -> Dict[str, Any]:
    with Session(engine) as session:
        prof = session.get(UserBehaviorProfileDB, ctx.user_id)
        facts = session.exec(
            select(BehavioralMemoryFactDB)
            .where(
                BehavioralMemoryFactDB.user_id == ctx.user_id,
                BehavioralMemoryFactDB.status == "active",
            )
            .order_by(BehavioralMemoryFactDB.last_reinforced_at.desc())
        ).all()
        suggestions = session.exec(
            select(ProactiveSuggestionDB)
            .where(ProactiveSuggestionDB.user_id == ctx.user_id)
            .order_by(ProactiveSuggestionDB.created_at.desc())
        ).all()
        return {
            "memories_always_enabled": True,
            "behavior_profile": prof.model_dump() if prof else None,
            "memory_facts": [
                {
                    "id": f.id,
                    "category": f.category,
                    "fact_text": f.fact_text,
                    "confidence": f.confidence,
                    "source_event_ids": json.loads(f.source_event_ids_json or "[]"),
                    "last_reinforced_at": f.last_reinforced_at.isoformat(),
                }
                for f in facts
            ],
            "proactive_suggestions": [s.model_dump() for s in suggestions],
        }


@app.post("/api/v1/agent/memory", status_code=status.HTTP_201_CREATED)
async def create_memory_fact(
    payload: MemoryFactCreateRequest,
    ctx: RequestContext = Depends(require_user),
) -> Dict[str, Any]:
    clean_text = payload.fact_text.strip()
    if len(clean_text) < 3:
        raise TailoredError("Memory fact cannot be empty.", status_code=400, error_code="INVALID_MEMORY")
    with Session(engine) as session:
        fact = BehavioralMemoryFactDB(
            user_id=ctx.user_id,
            category=(payload.category or "user_fact").strip()[:32],
            fact_text=clean_text,
            embedding=deterministic_embedding_768(clean_text),
            confidence=1.0,
            source_event_ids_json=json.dumps(["manual:user"]),
            status="active",
        )
        session.add(fact)
        session.commit()
        session.refresh(fact)
        return {
            "id": fact.id,
            "category": fact.category,
            "fact_text": fact.fact_text,
            "confidence": fact.confidence,
            "source_event_ids": json.loads(fact.source_event_ids_json or "[]"),
            "last_reinforced_at": fact.last_reinforced_at.isoformat(),
        }


@app.patch("/api/v1/agent/memory/{fact_id}")
async def update_memory_fact(
    fact_id: str,
    payload: MemoryFactUpdateRequest,
    ctx: RequestContext = Depends(require_user),
) -> Dict[str, Any]:
    clean_text = payload.fact_text.strip()
    if len(clean_text) < 3:
        raise TailoredError("Memory fact cannot be empty.", status_code=400, error_code="INVALID_MEMORY")
    with Session(engine) as session:
        fact = session.get(BehavioralMemoryFactDB, fact_id)
        if not fact or fact.user_id != ctx.user_id or fact.status != "active":
            raise NotFoundError("Memory fact not found.")
        fact.fact_text = clean_text
        if payload.category:
            fact.category = payload.category.strip()[:32]
        fact.embedding = deterministic_embedding_768(clean_text)
        fact.last_reinforced_at = utc_now()
        session.add(fact)
        session.commit()
        session.refresh(fact)
        return {
            "id": fact.id,
            "category": fact.category,
            "fact_text": fact.fact_text,
            "confidence": fact.confidence,
            "source_event_ids": json.loads(fact.source_event_ids_json or "[]"),
            "last_reinforced_at": fact.last_reinforced_at.isoformat(),
        }


@app.delete("/api/v1/agent/memory/{fact_id}")
async def delete_memory_fact(fact_id: str, ctx: RequestContext = Depends(require_user)) -> Dict[str, Any]:
    with Session(engine) as session:
        fact = session.get(BehavioralMemoryFactDB, fact_id)
        if not fact or fact.user_id != ctx.user_id:
            raise NotFoundError("Memory fact not found.")
        fact.status = "dismissed_by_user"
        session.add(fact)
        session.commit()
        return {"deleted": fact_id}


@app.delete("/api/v1/agent/memory")
async def clear_all_memory(
    request: Request,
    include_threads: bool = Query(default=False),
    ctx: RequestContext = Depends(require_user),
) -> Dict[str, Any]:
    if include_threads:
        _delete_user_ai_data(ctx.user_id)
    else:
        with Session(engine) as session:
            session.exec(delete(BehavioralMemoryFactDB).where(BehavioralMemoryFactDB.user_id == ctx.user_id))
            session.exec(delete(ProactiveSuggestionDB).where(ProactiveSuggestionDB.user_id == ctx.user_id))
            session.exec(delete(UserBehaviorProfileDB).where(UserBehaviorProfileDB.user_id == ctx.user_id))
            session.commit()
    try:
        redis_client: aioredis.Redis = request.app.state.redis
        await redis_client.delete(
            f"agent:digest:profile:{ctx.user_id}",
            f"agent:digest:feed:{ctx.user_id}",
            f"agent:digest:docs:{ctx.user_id}",
            f"agent:digest:pipeline:{ctx.user_id}",
        )
    except Exception:
        pass
    return {"cleared": True, "include_threads": include_threads}


@app.post("/api/v1/agent/suggestions/{suggestion_id}/resolve")
async def resolve_suggestion(
    suggestion_id: str,
    payload: SuggestionResolveRequest,
    ctx: RequestContext = Depends(require_user),
) -> Dict[str, Any]:
    with Session(engine) as session:
        s = session.get(ProactiveSuggestionDB, suggestion_id)
        if not s or s.user_id != ctx.user_id:
            raise NotFoundError("Suggestion not found.")
        s.status = payload.status
        s.resolved_at = utc_now()
        session.add(s)
        session.commit()
        return s.model_dump()
