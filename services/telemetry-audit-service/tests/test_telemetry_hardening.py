import os
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

TELEMETRY_ROOT = Path(__file__).resolve().parents[1]
if str(TELEMETRY_ROOT) not in sys.path:
    sys.path.insert(0, str(TELEMETRY_ROOT))

os.environ.setdefault("OTEL_ENABLED", "false")

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import app.main as telemetry_main  # noqa: E402
from tailored_kit import ActorContext, EventEnvelope  # noqa: E402
from tailored_kit.http_client.internal import InternalHttpClient  # noqa: E402


def test_phase0_probe_requires_internal_hmac():
    client = TestClient(telemetry_main.app)
    assert client.post("/internal/phase0/probe").status_code == 401

    headers = InternalHttpClient(
        caller_service="ops-smoke",
        hmac_secret=telemetry_main.settings.internal_hmac_secret,
    )._build_headers()
    r = client.post("/internal/phase0/probe", headers=headers)
    assert r.status_code == 200
    assert r.json()["status"] == "ok"


def test_telemetry_events_rate_limit(monkeypatch):
    telemetry_main._MEM_TELEMETRY_RL.clear()
    telemetry_main.app.state.redpanda_producer = SimpleNamespace(is_ready=True, publish_batch=AsyncMock(return_value=1))
    client = TestClient(telemetry_main.app)
    payload = {
        "events": [
            {
                "event_id": "e1",
                "feature_key": "radar.view",
                "event_name": "page.viewed",
                "route": "/radar",
            }
        ]
    }
    for _ in range(120):
        r = client.post("/api/v1/telemetry/events", json=payload)
        assert r.status_code == 202
    r_429 = client.post("/api/v1/telemetry/events", json=payload)
    assert r_429.status_code == 429


@pytest.mark.asyncio
async def test_clickhouse_writer_overflow_routes_to_dlq():
    dlq = SimpleNamespace(is_ready=True, publish=AsyncMock())
    writer = telemetry_main._ClickHouseBatchWriter(max_batch=10, max_buffer_size=2, dlq_producer=dlq)

    for i in range(3):
        await writer.enqueue_audit(
            EventEnvelope(
                event_id=f"aud-{i}",
                event_type="auth.login",
                producer_service="auth-service",
                actor=ActorContext(user_id="u1"),
                payload={},
            )
        )
    dlq.publish.assert_awaited_once()
    topic, env = dlq.publish.call_args.args
    assert topic == "telemetry.clickhouse.dlq"
    assert env.event_type == "clickhouse.buffer.overflow"
