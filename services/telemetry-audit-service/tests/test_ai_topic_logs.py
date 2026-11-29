from __future__ import annotations

import importlib.util
import os
import sys
import types
from datetime import datetime, timezone
from pathlib import Path
from uuid import UUID

from fastapi.testclient import TestClient

os.environ.setdefault("OTEL_ENABLED", "false")

_REPO_ROOT = Path(__file__).resolve().parents[3]
_KIT_ROOT = _REPO_ROOT / "packages" / "tailored_kit"
_TELEMETRY_MAIN = Path(__file__).resolve().parents[1] / "app" / "main.py"

if str(_KIT_ROOT) not in sys.path:
    sys.path.insert(0, str(_KIT_ROOT))

# Lightweight stub for optional host ClickHouse driver
if "clickhouse_connect" not in sys.modules:
    ch_stub = types.ModuleType("clickhouse_connect")
    ch_stub.get_client = lambda **kwargs: None  # type: ignore[attr-defined]
    sys.modules["clickhouse_connect"] = ch_stub

_SPEC = importlib.util.spec_from_file_location("telemetry_audit_main_under_test", _TELEMETRY_MAIN)
assert _SPEC and _SPEC.loader
telemetry_main = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(telemetry_main)

from tailored_kit import ActorContext, EventEnvelope  # noqa: E402
from tailored_kit.auth.jwks_client import sign_identity_headers  # noqa: E402


def test_to_topic_row_formats_clickhouse_tuple():
    env = EventEnvelope(
        event_id="22222222-2222-2222-2222-222222222222",
        event_type="ai.turn.topic_logged",
        occurred_at=datetime(2026, 11, 29, 10, 0, 0, tzinfo=timezone.utc),
        producer_service="ai-agent-service",
        trace_id="a" * 32,
        span_id="b" * 16,
        feature_key="ai.coach.topic_log",
        actor=ActorContext(
            user_id="user-1",
            analytics_anon_id="33333333-3333-3333-3333-333333333333",
        ),
        payload={
            "surface": "workspace",
            "mode": "Executive",
            "routed_intent": "strategy",
            "topic_key": "salary_negotiation",
            "normalized_template": "help negotiate <COMPANY> salary",
            "template_hash": "deadbeef12345678",
            "tier_used": "tier3_full",
            "prompt_tokens": 900,
            "completion_tokens": 120,
            "embed_tokens": 15,
            "latency_ms": 480,
            "emitted_card_type": "navigation",
            "llm_fallback_triggered": 0,
            "slices_fetched": ["feed_jobs", "profile_digest"],
        },
    )
    row = telemetry_main._to_topic_row(env)
    assert len(row) == len(telemetry_main.TOPIC_COLUMNS)
    assert row[0] == UUID("22222222-2222-2222-2222-222222222222")
    assert row[2] == UUID("33333333-3333-3333-3333-333333333333")
    assert row[6] == "strategy"
    assert row[7] == "salary_negotiation"
    assert row[10] == "tier3_full"
    assert row[11] == 900 and row[12] == 120 and row[13] == 15
    assert row[14] == 480
    assert row[17] == ["feed_jobs", "profile_digest"]


def test_admin_ai_topic_analytics_auth_and_response(monkeypatch):
    class _Res:
        def __init__(self, rows):
            self.result_rows = rows

    class _MockChClient:
        def __init__(self):
            self.queries = []

        def query(self, sql, parameters=None):
            self.queries.append((sql, parameters))
            if "countIf" in sql:
                return _Res([(100, 65, 42000)])
            return _Res(
                [
                    ("salary_negotiation", "strategy", "tier3_full", 20, 12, 24000, 1200.0, 520, 1, ["negotiate <COMPANY> offer"]),
                    ("job_feed_search", "list_jobs", "tier0_zero_llm", 65, 25, 0, 0.0, 18, 0, ["top jobs in riyadh"]),
                ]
            )

        def close(self):
            pass

    mock_ch = _MockChClient()
    monkeypatch.setattr(telemetry_main, "_get_ch_client", lambda: mock_ch)

    client = TestClient(telemetry_main.app)
    assert client.get("/api/v1/admin/audit/ai-topics").status_code == 401

    user_hdrs = sign_identity_headers(
        secret=telemetry_main.settings.internal_hmac_secret,
        user_id="regular-u",
        role="user",
    )
    assert client.get("/api/v1/admin/audit/ai-topics", headers=user_hdrs).status_code == 403

    admin_hdrs = sign_identity_headers(
        secret=telemetry_main.settings.internal_hmac_secret,
        user_id="admin-u",
        role="admin",
    )
    resp = client.get("/api/v1/admin/audit/ai-topics?days=14&limit=10&paid_only=true", headers=admin_hdrs)
    assert resp.status_code == 200
    body = resp.json()
    assert body["window_days"] == 14
    assert body["total_turns"] == 100
    assert body["tier0_turns"] == 65
    assert body["tier0_deflection_pct"] == 65.0
    assert body["total_tokens"] == 42000
    assert len(body["topics"]) == 2
    assert body["topics"][0]["topic_key"] == "salary_negotiation"
    assert body["topics"][0]["automation_opportunity_score"] > 0
    assert "AND tier_used != 'tier0_zero_llm'" in mock_ch.queries[1][0]
