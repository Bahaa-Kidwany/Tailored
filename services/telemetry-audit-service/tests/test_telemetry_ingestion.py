from __future__ import annotations

import asyncio
import importlib.util
import os
import sys
import types
from pathlib import Path
from uuid import UUID

import pytest
from fastapi.testclient import TestClient

os.environ.setdefault("OTEL_ENABLED", "false")

_REPO_ROOT = Path(__file__).resolve().parents[3]
_KIT_ROOT = _REPO_ROOT / "packages" / "tailored_kit"
_TELEMETRY_MAIN = Path(__file__).resolve().parents[1] / "app" / "main.py"

if str(_KIT_ROOT) not in sys.path:
    sys.path.insert(0, str(_KIT_ROOT))

if "clickhouse_connect" not in sys.modules:
    ch_stub = types.ModuleType("clickhouse_connect")
    ch_stub.get_client = lambda **kwargs: None  # type: ignore[attr-defined]
    sys.modules["clickhouse_connect"] = ch_stub

_SPEC = importlib.util.spec_from_file_location("telemetry_audit_ingest_test", _TELEMETRY_MAIN)
assert _SPEC and _SPEC.loader
telemetry_main = importlib.util.module_from_spec(_SPEC)
sys.modules[_SPEC.name] = telemetry_main
_SPEC.loader.exec_module(telemetry_main)

from tailored_kit import ActorContext, EventEnvelope  # noqa: E402
from tailored_kit.auth.jwks_client import sign_identity_headers  # noqa: E402


class _MockProducer:
    def __init__(self, ready: bool = True) -> None:
        self.is_ready = ready
        self.batches: list[tuple[str, list]] = []

    async def publish_batch(self, topic: str, items) -> int:
        self.batches.append((topic, list(items)))
        return len(items)


def _sample_event(**overrides):
    base = {
        "feature_key": "jobs.radar.view",
        "event_name": "ui.job.dwelled",
        "route": "/jobs",
        "persona_track": "default",
        "duration_ms": 1200,
        "scroll_depth_pct": 80,
        "properties": {"source": "feed"},
    }
    base.update(overrides)
    return base


def test_ingest_ignores_spoofed_identity_headers():
    producer = _MockProducer(ready=True)
    telemetry_main.app.state.redpanda_producer = producer
    client = TestClient(telemetry_main.app)

    resp = client.post(
        "/api/v1/telemetry/events",
        json={"events": [_sample_event(), _sample_event(event_name="ui.jd.scrolled")]},
        headers={
            "X-User-Id": "victim-user-123",
            "X-Analytics-Anon-Id": "11111111-1111-1111-1111-111111111111",
        },
    )
    assert resp.status_code == 202
    assert resp.json()["accepted"] == 2
    assert len(producer.batches) == 1
    topic, items = producer.batches[0]
    assert topic == "telemetry.interactions.v1"
    assert len(items) == 2
    envelope, partition_key = items[0]
    assert envelope.actor.user_id is None
    assert envelope.actor.analytics_anon_id == str(UUID(int=0))
    assert partition_key == str(UUID(int=0))


def test_ingest_accepts_hmac_signed_identity_headers():
    producer = _MockProducer(ready=True)
    telemetry_main.app.state.redpanda_producer = producer
    client = TestClient(telemetry_main.app)

    anon_id = "44444444-4444-4444-4444-444444444444"
    hdrs = sign_identity_headers(
        secret=telemetry_main.settings.internal_hmac_secret,
        user_id="real-user-1",
        analytics_anon_id=anon_id,
    )
    resp = client.post(
        "/api/v1/telemetry/events",
        json={"events": [_sample_event()]},
        headers=hdrs,
    )
    assert resp.status_code == 202
    _, items = producer.batches[0]
    envelope, partition_key = items[0]
    assert envelope.actor.user_id == "real-user-1"
    assert envelope.actor.analytics_anon_id == anon_id
    assert partition_key == anon_id


def test_ingest_validates_bounds_and_producer_readiness():
    producer = _MockProducer(ready=False)
    telemetry_main.app.state.redpanda_producer = producer
    client = TestClient(telemetry_main.app)

    assert client.post("/api/v1/telemetry/events", json={"events": [_sample_event()]}).status_code == 503

    producer.is_ready = True
    assert client.post("/api/v1/telemetry/events", json={"events": [_sample_event(scroll_depth_pct=150)]}).status_code == 422
    assert client.post("/api/v1/telemetry/events", json={"events": [_sample_event(scroll_depth_pct=-5)]}).status_code == 422
    assert client.post("/api/v1/telemetry/events", json={"events": [_sample_event(duration_ms=-1)]}).status_code == 422


def test_scrub_properties_caps_keys_and_size():
    huge = {f"k{i}": "x" * 200 for i in range(60)}
    huge["email"] = "secret@example.com"
    scrubbed = telemetry_main._scrub_properties(huge)
    assert "email" not in scrubbed
    assert len(scrubbed) <= telemetry_main.MAX_PROPERTIES_KEYS
    assert len(str(scrubbed).encode("utf-8")) <= telemetry_main.MAX_PROPERTIES_JSON_BYTES + 256


def test_clickhouse_writer_requeues_on_failure_and_bounds_buffer(monkeypatch):
    class _FailingClient:
        def insert(self, *args, **kwargs):
            raise RuntimeError("ch down")

        def close(self):
            pass

    monkeypatch.setattr(telemetry_main, "_get_ch_client", lambda: _FailingClient())

    async def _run():
        writer = telemetry_main._ClickHouseBatchWriter(flush_interval_s=10.0, max_batch=100, max_buffer_size=3)
        for i in range(5):
            env = EventEnvelope(
                event_type="ui.route.viewed",
                producer_service="telemetry-audit-service",
                trace_id="a" * 32,
                span_id="b" * 16,
                feature_key="telemetry.route.view",
                actor=ActorContext(analytics_anon_id=str(UUID(int=0))),
                payload={"event_name": "ui.route.viewed", "numeric_value": float(i)},
            )
            await writer.enqueue_analytics(env)

        assert len(writer._analytics_buf) == 3
        with pytest.raises(RuntimeError):
            await writer.flush()
        # Failed rows are re-queued and still bounded by max_buffer_size
        assert len(writer._analytics_buf) == 3

    asyncio.run(_run())
