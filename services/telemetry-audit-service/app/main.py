from __future__ import annotations

import asyncio
import json
import logging
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple
from uuid import UUID, uuid4

import clickhouse_connect
from fastapi import Depends, FastAPI, HTTPException, Query, Request, status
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
    require_internal_service,
)
from tailored_kit.auth.jwks_client import JWKSClient, verify_identity_headers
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


MAX_TELEMETRY_BODY_BYTES = 262_144  # 256 KB
MAX_PROPERTIES_KEYS = 32
MAX_PROPERTIES_JSON_BYTES = 4096


class TelemetryEventItem(BaseModel):
    event_id: str = Field(default_factory=lambda: str(uuid4()), max_length=64)
    occurred_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    session_id: str = Field(default_factory=lambda: str(uuid4()), max_length=64)
    feature_key: str = Field(..., min_length=1, max_length=96)
    event_name: str = Field(..., min_length=1, max_length=96)
    route: str = Field(default="/", max_length=256)
    persona_track: str = Field(default="unknown", max_length=48)
    job_id: Optional[str] = Field(default=None, max_length=64)
    doc_id: Optional[str] = Field(default=None, max_length=128)
    duration_ms: int = Field(default=0, ge=0, le=86_400_000)
    scroll_depth_pct: int = Field(default=0, ge=0, le=100)
    numeric_value: float = 0.0
    properties: Dict[str, Any] = Field(default_factory=dict)


class TelemetryBatchRequest(BaseModel):
    events: List[TelemetryEventItem] = Field(default_factory=list, max_length=100)


def _scrub_properties(raw: Dict[str, Any]) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for k, v in raw.items():
        if k.lower() in FORBIDDEN_PII_KEYS:
            continue
        if len(out) >= MAX_PROPERTIES_KEYS:
            break
        candidate = {**out, k: v}
        try:
            encoded = json.dumps(candidate, ensure_ascii=False).encode("utf-8")
        except Exception:
            continue
        if len(encoded) > MAX_PROPERTIES_JSON_BYTES:
            if not out:
                return {}
            break
        out = candidate
    return out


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
        int(max(0, min(int(p.get("duration_ms") or 0), 4_294_967_295))),
        int(max(0, min(int(p.get("scroll_depth_pct") or 0), 100))),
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

    def __init__(
        self,
        flush_interval_s: float = 2.0,
        max_batch: int = 1000,
        max_buffer_size: int = 20_000,
        dlq_producer: Optional[RedpandaProducer] = None,
    ) -> None:
        self.flush_interval_s = flush_interval_s
        self.max_batch = max_batch
        self.max_buffer_size = max(1, max_buffer_size)
        self.dlq_producer = dlq_producer
        self._audit_buf: List[List[Any]] = []
        self._analytics_buf: List[List[Any]] = []
        self._topic_buf: List[List[Any]] = []
        self._overflow_dlq: List[Tuple[str, List[List[Any]]]] = []
        self._lock = asyncio.Lock()
        self._task: Optional[asyncio.Task[None]] = None
        self._stop = False
        self._ch_client: Any = None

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
        try:
            await self.flush()
        except Exception as exc:
            logger.warning("Final ClickHouse flush failed during shutdown: %s", exc)
        finally:
            await asyncio.to_thread(self._close_client)

    def _append_bounded(self, buf: List[List[Any]], row: List[Any], label: str) -> bool:
        if len(buf) >= self.max_buffer_size:
            drop_count = max(1, len(buf) - self.max_buffer_size + 1)
            dropped_rows = buf[:drop_count]
            del buf[:drop_count]
            self._overflow_dlq.append((label, dropped_rows))
            logger.warning("ClickHouse %s buffer full (%s); routing %s row(s) to DLQ", label, self.max_buffer_size, drop_count)
        buf.append(row)
        return len(buf) >= self.max_batch

    def _requeue_bounded(self, buf: List[List[Any]], failed_rows: List[List[Any]], label: str) -> None:
        if not failed_rows:
            return
        combined = failed_rows + buf
        if len(combined) > self.max_buffer_size:
            dropped = len(combined) - self.max_buffer_size
            dropped_rows = combined[:dropped]
            combined = combined[-self.max_buffer_size:]
            self._overflow_dlq.append((label, dropped_rows))
            logger.warning("ClickHouse %s buffer overflow on requeue; routing %s row(s) to DLQ", label, dropped)
        buf[:] = combined

    async def _drain_overflow_to_dlq(self) -> None:
        async with self._lock:
            pending = self._overflow_dlq[:]
            self._overflow_dlq.clear()
        if not pending or not self.dlq_producer or not self.dlq_producer.is_ready:
            return
        for label, rows in pending:
            try:
                await self.dlq_producer.publish(
                    "telemetry.clickhouse.dlq",
                    EventEnvelope(
                        event_type="clickhouse.buffer.overflow",
                        producer_service=settings.service_name,
                        aggregate_type="clickhouse_batch",
                        aggregate_id=label,
                        payload={"stream": label, "row_count": len(rows), "rows": rows[:100]},
                    ),
                )
            except Exception as exc:
                logger.warning("Failed publishing ClickHouse overflow to DLQ: %s", exc)

    async def enqueue_audit(self, env: EventEnvelope) -> None:
        async with self._lock:
            flush_now = self._append_bounded(self._audit_buf, _to_audit_row(env), "audit")
        await self._drain_overflow_to_dlq()
        if flush_now:
            await self.flush()

    async def enqueue_analytics(self, env: EventEnvelope) -> None:
        async with self._lock:
            flush_now = self._append_bounded(self._analytics_buf, _to_analytics_row(env), "analytics")
        await self._drain_overflow_to_dlq()
        if flush_now:
            await self.flush()

    async def enqueue_topic(self, env: EventEnvelope) -> None:
        async with self._lock:
            flush_now = self._append_bounded(self._topic_buf, _to_topic_row(env), "topic")
        await self._drain_overflow_to_dlq()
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
        try:
            await asyncio.to_thread(self._write_batches, audit_batch, analytics_batch, topic_batch)
        except Exception:
            async with self._lock:
                self._requeue_bounded(self._audit_buf, audit_batch, "audit")
                self._requeue_bounded(self._analytics_buf, analytics_batch, "analytics")
                self._requeue_bounded(self._topic_buf, topic_batch, "topic")
            raise

    def _close_client(self) -> None:
        if self._ch_client is not None:
            try:
                self._ch_client.close()
            except Exception:
                pass
            self._ch_client = None

    def _write_batches(
        self,
        audit_batch: List[List[Any]],
        analytics_batch: List[List[Any]],
        topic_batch: Optional[List[List[Any]]] = None,
    ) -> None:
        if self._ch_client is None:
            self._ch_client = _get_ch_client()
        try:
            if audit_batch:
                self._ch_client.insert("tailored_audit.feature_audit_logs", audit_batch, column_names=AUDIT_COLUMNS)
            if analytics_batch:
                self._ch_client.insert(
                    "tailored_analytics.user_behavior_events",
                    analytics_batch,
                    column_names=ANALYTICS_COLUMNS,
                )
            if topic_batch:
                self._ch_client.insert(
                    "tailored_analytics.ai_topic_logs",
                    topic_batch,
                    column_names=TOPIC_COLUMNS,
                )
        except Exception:
            self._close_client()
            raise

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

    writer = _ClickHouseBatchWriter(
        flush_interval_s=2.0,
        max_batch=1000,
        max_buffer_size=20_000,
        dlq_producer=producer,
    )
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
        commit_batch_size=50,
        commit_interval_s=2.0,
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


_MEM_TELEMETRY_RL: Dict[str, Tuple[int, float]] = {}


def _enforce_telemetry_rate_limit(request: Request, limit: int = 120, window_s: int = 60) -> None:
    ip = request.client.host if request.client else "unknown"
    key = f"rl:telemetry:{ip}"
    now = time.time()
    cnt, exp = _MEM_TELEMETRY_RL.get(key, (0, now + window_s))
    if now > exp:
        cnt, exp = 0, now + window_s
    cnt += 1
    _MEM_TELEMETRY_RL[key] = (cnt, exp)
    if cnt > limit:
        raise HTTPException(status_code=429, detail="Telemetry rate limit exceeded")


@app.post("/api/v1/telemetry/events", status_code=status.HTTP_202_ACCEPTED)
async def ingest_telemetry_events(payload: TelemetryBatchRequest, request: Request) -> Dict[str, Any]:
    _enforce_telemetry_rate_limit(request)
    content_length = request.headers.get("Content-Length")
    if content_length:
        try:
            if int(content_length) > MAX_TELEMETRY_BODY_BYTES:
                raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="Telemetry batch too large")
        except ValueError:
            pass

    producer: Optional[RedpandaProducer] = getattr(request.app.state, "redpanda_producer", None)
    if producer is None or not producer.is_ready:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Telemetry ingestion temporarily unavailable",
        )

    trace_id, span_id = get_current_trace_context()
    zero_anon = str(UUID(int=0))
    anon_id = zero_anon
    user_id: Optional[str] = None

    hdr_uid = request.headers.get("X-User-Id")
    hdr_anon = request.headers.get("X-Analytics-Anon-Id") or ""
    if verify_identity_headers(
        secret=settings.internal_hmac_secret,
        user_id=hdr_uid,
        session_id=request.headers.get("X-Session-Id", ""),
        analytics_anon_id=hdr_anon,
        role=request.headers.get("X-User-Role", "user"),
        ts_raw=request.headers.get("X-Identity-Ts"),
        signature=request.headers.get("X-Identity-Sig"),
    ):
        user_id = hdr_uid
        anon_id = hdr_anon or zero_anon
    else:
        auth_header = request.headers.get("Authorization", "")
        if auth_header.lower().startswith("bearer "):
            token = auth_header.split(" ", 1)[1].strip()
            try:
                claims = await request.app.state.jwks_client.verify_token(token)
                user_id = str(claims.get("sub") or "") or None
                anon_id = str(claims.get("anon_id") or zero_anon)
            except Exception:
                pass

    items: List[Tuple[EventEnvelope, Optional[str]]] = []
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
        items.append((envelope, anon_id))

    published = await producer.publish_batch("telemetry.interactions.v1", items)
    return {"accepted": published, "trace_id": trace_id}


@app.post("/internal/phase0/probe")
@audit_feature(feature_key="system.phase0.probe", resource_type="probe", action="verify")
async def phase0_probe(
    request: Request,
    _: RequestContext = Depends(require_internal_service),
) -> Dict[str, Any]:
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
