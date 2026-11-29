from __future__ import annotations

import asyncio
import json
import logging
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
from uuid import UUID, uuid4

import clickhouse_connect
from fastapi import Depends, FastAPI, Query, Request, status
from pydantic import BaseModel, Field

from tailored_kit import (
    ActorContext,
    EventEnvelope,
    RedpandaConsumer,
    RedpandaProducer,
    RequestContext,
    ServiceSettings,
    audit_feature,
    create_service_app,
    require_admin,
)
from tailored_kit.auth.jwks_client import JWKSClient
from tailored_kit.feature_context import get_current_feature_key
from tailored_kit.telemetry_otel.setup import get_current_trace_context

logger = logging.getLogger(__name__)

FORBIDDEN_PII_KEYS = {
    "email",
    "phone",
    "phone_number",
    "raw_cv",
    "latex_content",
    "password",
    "notes",
    "message_text",
}


class TelemetrySettings(ServiceSettings):
    service_name: str = "telemetry-audit-service"
    auth_service_url: str = "http://auth-service:8001"
    clickhouse_host: str = "clickhouse"
    clickhouse_port: int = 8123
    clickhouse_user: str = "tailored_ch"
    clickhouse_password: str = "tailored_ch_dev_pass"


settings = TelemetrySettings()


class TelemetryEventItem(BaseModel):
    event_id: str = Field(default_factory=lambda: str(uuid4()))
    occurred_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    session_id: str = Field(default_factory=lambda: str(uuid4()))
    feature_key: str
    event_name: str
    route: str = "/"
    persona_track: str = "unknown"
    job_id: Optional[str] = None
    doc_id: Optional[str] = None
    duration_ms: int = 0
    scroll_depth_pct: int = 0
    numeric_value: float = 0.0
    properties: Dict[str, Any] = Field(default_factory=dict)


class TelemetryBatchRequest(BaseModel):
    events: List[TelemetryEventItem] = Field(default_factory=list, max_length=100)


def _scrub_properties(raw: Dict[str, Any]) -> Dict[str, Any]:
    return {k: v for k, v in raw.items() if k.lower() not in FORBIDDEN_PII_KEYS}


def _fixed(value: Optional[str], length: int, fill: str = "0") -> str:
    s = (value or "").strip()
    if len(s) >= length:
        return s[:length]
    return s.ljust(length, fill)


def _parse_uuid(value: Optional[str], fallback: Optional[UUID] = None) -> Optional[UUID]:
    if not value:
        return fallback
    try:
        return UUID(str(value))
    except Exception:
        return fallback


def _get_ch_client():
    return clickhouse_connect.get_client(
        host=settings.clickhouse_host,
        port=settings.clickhouse_port,
        username=settings.clickhouse_user,
        password=settings.clickhouse_password,
    )


def _to_audit_row(envelope: EventEnvelope) -> List[Any]:
    p = envelope.payload
    return [
        _parse_uuid(envelope.event_id, uuid4()),
        envelope.occurred_at.astimezone(timezone.utc).replace(tzinfo=None),
        _fixed(envelope.trace_id, 32),
        _fixed(envelope.span_id, 16),
        p.get("feature_key") or envelope.feature_key or "unknown",
        p.get("service_name") or envelope.producer_service,
        p.get("action") or "execute",
        p.get("outcome") or "success",
        _fixed(p.get("actor_user_id_hash"), 64),
        p.get("resource_type") or "generic",
        str(p.get("resource_id") or ""),
        _fixed(p.get("before_hash"), 64),
        _fixed(p.get("after_hash"), 64),
        str(p.get("diff_summary") or "{}"),
        int(p.get("credit_delta") or 0),
        int(p.get("duration_ms") or 0),
        str(p.get("active_flags_json") or "{}"),
        str(p.get("error_code") or ""),
    ]


AUDIT_COLUMNS = [
    "audit_id",
    "occurred_at",
    "trace_id",
    "span_id",
    "feature_key",
    "service_name",
    "action",
    "outcome",
    "actor_user_id_hash",
    "resource_type",
    "resource_id",
    "before_hash",
    "after_hash",
    "diff_summary",
    "credit_delta",
    "duration_ms",
    "active_flags_json",
    "error_code",
]


def _to_analytics_row(envelope: EventEnvelope) -> List[Any]:
    p = envelope.payload
    occurred = envelope.occurred_at.astimezone(timezone.utc).replace(tzinfo=None)
    received = datetime.now(timezone.utc).replace(tzinfo=None)
    anon_uuid = _parse_uuid(envelope.actor.analytics_anon_id, UUID(int=0))
    sess_uuid = _parse_uuid(p.get("session_id"), UUID(int=0))
    job_uuid = _parse_uuid(p.get("job_id"), None)
    return [
        _parse_uuid(envelope.event_id, uuid4()),
        occurred,
        received,
        anon_uuid,
        sess_uuid,
        _fixed(envelope.trace_id, 32),
        p.get("feature_key") or envelope.feature_key or "unknown",
        p.get("event_name") or envelope.event_type,
        str(p.get("route") or "/"),
        str(p.get("persona_track") or "unknown"),
        job_uuid,
        p.get("doc_id"),
        int(p.get("duration_ms") or 0),
        int(p.get("scroll_depth_pct") or 0),
        float(p.get("numeric_value") or 0.0),
        json.dumps(p.get("properties") or {}, ensure_ascii=False),
    ]


ANALYTICS_COLUMNS = [
    "event_id",
    "occurred_at",
    "received_at",
    "analytics_anon_id",
    "session_id",
    "trace_id",
    "feature_key",
    "event_name",
    "route",
    "persona_track",
    "job_id",
    "doc_id",
    "duration_ms",
    "scroll_depth_pct",
    "numeric_value",
    "properties_json",
]

AI_TOPIC_DDL = """
CREATE TABLE IF NOT EXISTS tailored_analytics.ai_topic_logs
(
    event_id               UUID,
    occurred_at            DateTime64(3, 'UTC'),
    analytics_anon_id      UUID,
    trace_id               FixedString(32),
    surface                LowCardinality(String),
    mode                   LowCardinality(String),
    routed_intent          LowCardinality(String),
    topic_key              LowCardinality(String),
    normalized_template    String,
    template_hash          FixedString(16),
    tier_used              LowCardinality(String),
    prompt_tokens          UInt32 DEFAULT 0,
    completion_tokens      UInt32 DEFAULT 0,
    embed_tokens           UInt32 DEFAULT 0,
    latency_ms             UInt32 DEFAULT 0,
    emitted_card_type      LowCardinality(String),
    llm_fallback_triggered UInt8 DEFAULT 0,
    slices_fetched         Array(LowCardinality(String))
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(occurred_at)
ORDER BY (topic_key, routed_intent, occurred_at)
TTL occurred_at + INTERVAL 24 MONTH DELETE
"""

TOPIC_COLUMNS = [
    "event_id",
    "occurred_at",
    "analytics_anon_id",
    "trace_id",
    "surface",
    "mode",
    "routed_intent",
    "topic_key",
    "normalized_template",
    "template_hash",
    "tier_used",
    "prompt_tokens",
    "completion_tokens",
    "embed_tokens",
    "latency_ms",
    "emitted_card_type",
    "llm_fallback_triggered",
    "slices_fetched",
]


def _to_topic_row(envelope: EventEnvelope) -> List[Any]:
    p = envelope.payload
    occurred = envelope.occurred_at.astimezone(timezone.utc).replace(tzinfo=None)
    anon_uuid = _parse_uuid(envelope.actor.analytics_anon_id, UUID(int=0))
    slices = [str(s)[:32] for s in (p.get("slices_fetched") or [])][:12]
    return [
        _parse_uuid(envelope.event_id, uuid4()),
        occurred,
        anon_uuid,
        _fixed(envelope.trace_id, 32),
        str(p.get("surface") or "workspace")[:24],
        str(p.get("mode") or "Surgical")[:24],
        str(p.get("routed_intent") or "strategy")[:32],
        str(p.get("topic_key") or "general_strategy")[:48],
        str(p.get("normalized_template") or "")[:200],
        _fixed(p.get("template_hash"), 16),
        str(p.get("tier_used") or "tier0_zero_llm")[:32],
        max(0, int(p.get("prompt_tokens") or 0)),
        max(0, int(p.get("completion_tokens") or 0)),
        max(0, int(p.get("embed_tokens") or 0)),
        max(0, int(p.get("latency_ms") or 0)),
        str(p.get("emitted_card_type") or "none")[:24],
        1 if int(p.get("llm_fallback_triggered") or 0) else 0,
        slices,
    ]


def _ensure_topic_table() -> None:
    client = _get_ch_client()
    try:
        client.command("CREATE DATABASE IF NOT EXISTS tailored_analytics")
        client.command(AI_TOPIC_DDL)
    finally:
        client.close()


class _ClickHouseBatchWriter:
    """Async micro-batcher reducing ClickHouse insert overhead across high-rate streams."""

    def __init__(self, flush_interval_s: float = 0.4, max_batch: int = 100) -> None:
        self.flush_interval_s = flush_interval_s
        self.max_batch = max_batch
        self._audit_buf: List[List[Any]] = []
        self._analytics_buf: List[List[Any]] = []
        self._topic_buf: List[List[Any]] = []
        self._lock = asyncio.Lock()
        self._task: Optional[asyncio.Task[None]] = None
        self._stop = False

    def start(self) -> None:
        self._stop = False
        self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        self._stop = True
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        await self.flush()

    async def enqueue_audit(self, env: EventEnvelope) -> None:
        flush_now = False
        async with self._lock:
            self._audit_buf.append(_to_audit_row(env))
            flush_now = len(self._audit_buf) >= self.max_batch
        if flush_now:
            await self.flush()

    async def enqueue_analytics(self, env: EventEnvelope) -> None:
        flush_now = False
        async with self._lock:
            self._analytics_buf.append(_to_analytics_row(env))
            flush_now = len(self._analytics_buf) >= self.max_batch
        if flush_now:
            await self.flush()

    async def enqueue_topic(self, env: EventEnvelope) -> None:
        flush_now = False
        async with self._lock:
            self._topic_buf.append(_to_topic_row(env))
            flush_now = len(self._topic_buf) >= self.max_batch
        if flush_now:
            await self.flush()

    async def flush(self) -> None:
        async with self._lock:
            audit_batch = self._audit_buf[:]
            analytics_batch = self._analytics_buf[:]
            topic_batch = self._topic_buf[:]
            self._audit_buf.clear()
            self._analytics_buf.clear()
            self._topic_buf.clear()
        if not audit_batch and not analytics_batch and not topic_batch:
            return
        await asyncio.to_thread(self._write_batches, audit_batch, analytics_batch, topic_batch)

    @staticmethod
    def _write_batches(
        audit_batch: List[List[Any]],
        analytics_batch: List[List[Any]],
        topic_batch: Optional[List[List[Any]]] = None,
    ) -> None:
        client = _get_ch_client()
        try:
            if audit_batch:
                client.insert("tailored_audit.feature_audit_logs", audit_batch, column_names=AUDIT_COLUMNS)
            if analytics_batch:
                client.insert(
                    "tailored_analytics.user_behavior_events",
                    analytics_batch,
                    column_names=ANALYTICS_COLUMNS,
                )
            if topic_batch:
                client.insert(
                    "tailored_analytics.ai_topic_logs",
                    topic_batch,
                    column_names=TOPIC_COLUMNS,
                )
        finally:
            client.close()

    async def _loop(self) -> None:
        while not self._stop:
            await asyncio.sleep(self.flush_interval_s)
            try:
                await self.flush()
            except Exception as exc:
                logger.warning("ClickHouse batch flush error: %s", exc)


def _query_audit_by_trace(trace_id: str) -> List[Dict[str, Any]]:
    client = _get_ch_client()
    try:
        res = client.query(
            """
            SELECT
                toString(audit_id) AS audit_id,
                occurred_at,
                trace_id,
                span_id,
                feature_key,
                service_name,
                action,
                outcome,
                actor_user_id_hash,
                resource_type,
                resource_id,
                credit_delta,
                duration_ms,
                error_code
            FROM tailored_audit.feature_audit_logs
            WHERE trace_id = %(trace_id)s
            ORDER BY occurred_at ASC
            """,
            parameters={"trace_id": _fixed(trace_id, 32)},
        )
        cols = res.column_names
        rows: List[Dict[str, Any]] = []
        for r in res.result_rows:
            item = dict(zip(cols, r))
            if isinstance(item.get("occurred_at"), datetime):
                item["occurred_at"] = item["occurred_at"].isoformat()
            rows.append(item)
        return rows
    finally:
        client.close()


def _query_ai_topics_summary(days: int = 30, limit: int = 25, paid_only: bool = False) -> Dict[str, Any]:
    client = _get_ch_client()
    try:
        totals_res = client.query(
            """
            SELECT
                count() AS total_turns,
                countIf(tier_used = 'tier0_zero_llm') AS tier0_turns,
                sum(prompt_tokens + completion_tokens + embed_tokens) AS total_tokens
            FROM tailored_analytics.ai_topic_logs
            WHERE occurred_at >= now() - toIntervalDay(%(days)s)
            """,
            parameters={"days": days},
        )
        total_turns, tier0_turns, total_tokens = (
            totals_res.result_rows[0] if totals_res.result_rows else (0, 0, 0)
        )
        paid_clause = "AND tier_used != 'tier0_zero_llm'" if paid_only else ""
        res = client.query(
            f"""
            SELECT
                topic_key,
                routed_intent,
                tier_used,
                count() AS turns,
                uniq(analytics_anon_id) AS unique_users,
                sum(prompt_tokens + completion_tokens + embed_tokens) AS total_tokens,
                round(avg(prompt_tokens + completion_tokens + embed_tokens), 1) AS avg_tokens,
                round(avg(latency_ms)) AS avg_latency_ms,
                sum(llm_fallback_triggered) AS fallback_count,
                topK(3)(normalized_template) AS sample_templates
            FROM tailored_analytics.ai_topic_logs
            WHERE occurred_at >= now() - toIntervalDay(%(days)s)
            {paid_clause}
            GROUP BY topic_key, routed_intent, tier_used
            ORDER BY total_tokens DESC, turns DESC
            LIMIT %(limit)s
            """,
            parameters={"days": days, "limit": limit},
        )
        topics: List[Dict[str, Any]] = []
        for row in res.result_rows:
            topic_key, routed_intent, tier_used, turns, uniq_users, tok_sum, avg_tok, avg_ms, fb_cnt, samples = row
            opp_score = round(float(turns) * (float(avg_tok) + 1.0) / 100.0, 2) if tier_used != "tier0_zero_llm" else 0.0
            topics.append(
                {
                    "topic_key": topic_key,
                    "routed_intent": routed_intent,
                    "tier_used": tier_used,
                    "turns": int(turns),
                    "unique_users": int(uniq_users),
                    "total_tokens": int(tok_sum),
                    "avg_tokens": float(avg_tok),
                    "avg_latency_ms": int(avg_ms),
                    "fallback_count": int(fb_cnt),
                    "sample_templates": list(samples or []),
                    "automation_opportunity_score": opp_score,
                }
            )
        t_turns = int(total_turns or 0)
        t0_turns = int(tier0_turns or 0)
        return {
            "window_days": days,
            "total_turns": t_turns,
            "tier0_turns": t0_turns,
            "tier0_deflection_pct": round((t0_turns / t_turns) * 100.0, 1) if t_turns > 0 else 0.0,
            "total_tokens": int(total_tokens or 0),
            "topics": topics,
        }
    finally:
        client.close()


@asynccontextmanager
async def lifespan(app: FastAPI):
    try:
        await asyncio.to_thread(_ensure_topic_table)
    except Exception as exc:
        logger.warning("ClickHouse ai_topic_logs DDL step skipped (%s)", exc)

    producer = RedpandaProducer(settings.redpanda_brokers)
    for attempt in range(1, 11):
        try:
            await producer.start()
            break
        except Exception as exc:
            logger.warning("Waiting for Redpanda (%s/10): %s", attempt, exc)
            await asyncio.sleep(2)
    app.state.redpanda_producer = producer
    app.state.jwks_client = JWKSClient(f"{settings.auth_service_url}/.well-known/jwks.json")

    writer = _ClickHouseBatchWriter(flush_interval_s=0.4, max_batch=100)
    writer.start()

    async def on_audit(env: EventEnvelope) -> None:
        await writer.enqueue_audit(env)

    async def on_analytics(env: EventEnvelope) -> None:
        await writer.enqueue_analytics(env)

    async def on_ai_event(env: EventEnvelope) -> None:
        if env.event_type == "ai.turn.topic_logged":
            await writer.enqueue_topic(env)

    audit_consumer = RedpandaConsumer(
        brokers=settings.redpanda_brokers,
        topics=["audit.trail.v1"],
        group_id="clickhouse-audit-cg",
        handler=on_audit,
        dlq_producer=producer,
    )
    analytics_consumer = RedpandaConsumer(
        brokers=settings.redpanda_brokers,
        topics=["telemetry.interactions.v1"],
        group_id="clickhouse-analytics-cg",
        handler=on_analytics,
        dlq_producer=producer,
    )
    ai_topic_consumer = RedpandaConsumer(
        brokers=settings.redpanda_brokers,
        topics=["ai.events.v1"],
        group_id="clickhouse-ai-topics-cg",
        handler=on_ai_event,
        dlq_producer=producer,
    )
    await audit_consumer.start()
    await analytics_consumer.start()
    await ai_topic_consumer.start()
    try:
        yield
    finally:
        await ai_topic_consumer.stop()
        await analytics_consumer.stop()
        await audit_consumer.stop()
        await writer.stop()
        await producer.stop()


def _health_details(app: FastAPI) -> Dict[str, Any]:
    producer = getattr(app.state, "redpanda_producer", None)
    return {"redpanda_ready": bool(producer and producer.is_ready)}


app = create_service_app(
    settings,
    title="Tailored Telemetry & Audit Service",
    lifespan=lifespan,
    health_check_fn=_health_details,
)


@app.post("/api/v1/telemetry/events", status_code=status.HTTP_202_ACCEPTED)
async def ingest_telemetry_events(payload: TelemetryBatchRequest, request: Request) -> Dict[str, Any]:
    trace_id, span_id = get_current_trace_context()
    anon_id = request.headers.get("X-Analytics-Anon-Id") or str(UUID(int=0))
    user_id = request.headers.get("X-User-Id")
    auth_header = request.headers.get("Authorization", "")
    if not user_id and auth_header.lower().startswith("bearer "):
        token = auth_header.split(" ", 1)[1].strip()
        try:
            claims = await request.app.state.jwks_client.verify_token(token)
            user_id = str(claims.get("sub") or "") or None
            anon_id = str(claims.get("anon_id") or anon_id)
        except Exception:
            pass
    producer: RedpandaProducer = request.app.state.redpanda_producer

    published = 0
    for item in payload.events:
        envelope = EventEnvelope(
            event_id=item.event_id,
            event_type=item.event_name,
            occurred_at=item.occurred_at,
            producer_service=settings.service_name,
            trace_id=trace_id,
            span_id=span_id,
            feature_key=item.feature_key,
            actor=ActorContext(user_id=user_id, analytics_anon_id=anon_id),
            payload={
                "session_id": item.session_id,
                "feature_key": item.feature_key,
                "event_name": item.event_name,
                "route": item.route,
                "persona_track": item.persona_track,
                "job_id": item.job_id,
                "doc_id": item.doc_id,
                "duration_ms": item.duration_ms,
                "scroll_depth_pct": item.scroll_depth_pct,
                "numeric_value": item.numeric_value,
                "properties": _scrub_properties(item.properties),
            },
        )
        await producer.publish("telemetry.interactions.v1", envelope, partition_key=anon_id)
        published += 1

    return {"accepted": published, "trace_id": trace_id}


@app.post("/internal/phase0/probe")
@audit_feature(feature_key="system.phase0.probe", resource_type="probe", action="verify")
async def phase0_probe(request: Request) -> Dict[str, Any]:
    trace_id, span_id = get_current_trace_context()
    feature_key = get_current_feature_key() or "system.phase0.probe"
    logger.info("Executed Phase 0 probe for feature_key=%s", feature_key)
    return {
        "status": "ok",
        "trace_id": trace_id,
        "span_id": span_id,
        "feature_key": feature_key,
    }


@app.get("/api/v1/admin/audit/traces/{trace_id}")
async def get_audit_trace(
    trace_id: str,
    _: RequestContext = Depends(require_admin),
) -> Dict[str, Any]:
    rows = await asyncio.to_thread(_query_audit_by_trace, trace_id)
    return {"trace_id": trace_id, "count": len(rows), "records": rows}


@app.get("/api/v1/admin/audit/ai-topics")
async def get_ai_topic_analytics(
    days: int = Query(default=30, ge=1, le=365),
    limit: int = Query(default=25, ge=1, le=100),
    paid_only: bool = Query(default=False),
    _: RequestContext = Depends(require_admin),
) -> Dict[str, Any]:
    return await asyncio.to_thread(_query_ai_topics_summary, days, limit, paid_only)
