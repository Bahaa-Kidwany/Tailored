from __future__ import annotations

import json
import math
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session

import app.ambient as ambient_mod
import app.main as app_main
from app.coach import _get_top_memory_facts
from app.models import AgentThreadDB, BehavioralMemoryFactDB, UserBehaviorProfileDB
from tailored_kit.auth.jwks_client import sign_identity_headers
from tests.conftest import StubLlmClient


def test_deterministic_embedding_is_unit_length_and_repeatable():
    v1 = ambient_mod.deterministic_embedding_768("MLOps Platform Engineer in Riyadh")
    v2 = ambient_mod.deterministic_embedding_768("MLOps Platform Engineer in Riyadh")
    assert len(v1) == 768
    assert v1 == v2
    norm = math.sqrt(sum(x * x for x in v1))
    assert abs(norm - 1.0) < 1e-6


def test_tier0_behavior_and_agent_self_interaction_aggregation(sqlite_engine):
    with Session(sqlite_engine) as session:
        prof = ambient_mod.update_tier0_behavior_aggregates(
            session,
            user_id="u-beh",
            event_id="ev-1",
            event_name="ui.job.dwelled",
            feature_key="radar.job.dwell",
            persona_track="MLOps",
            payload={"properties": {"job_country": "Saudi Arabia", "normalized_role": "MLOps Engineer"}},
        )
        assert prof.total_events_processed == 1
        assert json.loads(prof.dominant_locations_json)["Saudi Arabia"] == 1

        ambient_mod.update_agent_self_interaction(
            session,
            user_id="u-beh",
            interaction_type="ai.proposal.resolved",
            payload={"resolution": "applied"},
        )
        prof2 = ambient_mod.update_agent_self_interaction(
            session,
            user_id="u-beh",
            interaction_type="ai.proposal.resolved",
            payload={"resolution": "skipped"},
        )
        assert prof2.avg_proposal_accept_rate == 0.5

        prof3 = ambient_mod.update_agent_self_interaction(
            session,
            user_id="u-beh",
            interaction_type="ai.action.confirmed",
            payload={"action_type": "save_interest", "confirmed": True},
        )
        style = json.loads(prof3.writing_style_prefs_json)
        assert style["confirm:save_interest"] == 1
        session.commit()


@pytest.mark.asyncio
async def test_distillation_debounce_and_proactive_cooldown(sqlite_engine, fake_redis):
    llm = StubLlmClient(configured=True)
    with Session(sqlite_engine) as session:
        prof = UserBehaviorProfileDB(
            user_id="u-distill",
            implicit_role_drift_json='{"MLOps Engineer": 5}',
            dominant_locations_json='{"Saudi Arabia": 4}',
            total_events_processed=9,
        )
        session.add(prof)
        session.commit()

        # First distillation: should call embed_text once per distilled fact + emit 1 nudge
        facts1, sugg1 = await ambient_mod.evaluate_distillation_and_proactive_rules(
            session,
            fake_redis,
            prof=prof,
            latest_event_id="ev-10",
            llm_client=llm,  # type: ignore[arg-type]
        )
        session.commit()
        assert len(facts1) == 2
        assert sugg1 is not None and sugg1["rule_key"] == "persona_drift_detected"
        assert len(llm.embed_calls) == 2

        # Second distillation immediately after with unchanged text / < 6h -> ZERO new embed_text calls & cooldown blocks nudge
        facts2, sugg2 = await ambient_mod.evaluate_distillation_and_proactive_rules(
            session,
            fake_redis,
            prof=prof,
            latest_event_id="ev-11",
            llm_client=llm,  # type: ignore[arg-type]
        )
        session.commit()
        assert len(facts2) == 2
        assert sugg2 is None  # Blocked by Redis global cooldown
        assert len(llm.embed_calls) == 2  # Debounced! No redundant embedding API calls


@pytest.mark.asyncio
async def test_get_top_memory_facts_python_cosine_fallback(sqlite_engine):
    with Session(sqlite_engine) as session:
        v_target = [1.0] + [0.0] * 767
        v_other = [0.0, 1.0] + [0.0] * 766
        session.add(
            BehavioralMemoryFactDB(
                user_id="u-mem",
                category="skill_gap",
                fact_text="Needs Kubernetes hands-on examples",
                embedding=v_other,
            )
        )
        session.add(
            BehavioralMemoryFactDB(
                user_id="u-mem",
                category="role_drift",
                fact_text="Prefers Riyadh hybrid roles",
                embedding=v_target,
            )
        )
        session.commit()

        llm_q = StubLlmClient(configured=True, embedding=v_target)
        facts = await _get_top_memory_facts(session, "u-mem", "riyadh roles", llm_client=llm_q, top_k=2)  # type: ignore[arg-type]
        assert facts[0] == "Prefers Riyadh hybrid roles"


class MockInternalHttp:
    def __init__(self) -> None:
        self.calls = []
        self.active_persona = "ds_track"

    async def get(self, url: str, params=None):
        self.calls.append(("GET", url, params))
        if "/agent-digest" in url:
            data = {
                "user_id": "user-test-1",
                "exists": True,
                "full_name": "Mostafa Test",
                "active_persona_id": self.active_persona,
                "personas": [
                    {
                        "persona_id": "ds_track",
                        "target_title": "Data Scientist",
                        "is_primary": self.active_persona == "ds_track",
                        "years_of_experience": 4,
                        "core_skills": ["Python", "PyTorch", "SQL"],
                        "verified_metrics": ["42%"],
                        "top_achievements": ["Cut latency by 42%"],
                    },
                    {
                        "persona_id": "mlops_track",
                        "target_title": "MLOps Platform Engineer",
                        "is_primary": self.active_persona == "mlops_track",
                        "years_of_experience": 4,
                        "core_skills": ["Docker", "Kubernetes"],
                        "verified_metrics": [],
                        "top_achievements": [],
                    },
                ],
            }
            return SimpleNamespace(status_code=200, json=lambda: data)
        if "/agent-feed" in url:
            data = {
                "total_active": 2,
                "interest_count": 0,
                "hidden_count": 0,
                "items": [
                    {
                        "id": "job-101",
                        "legacy_int_id": 101,
                        "title": "Lead Data Scientist",
                        "company_name": "Swvl",
                        "location": "Cairo, Egypt",
                        "work_mode": "Hybrid",
                        "fit_score": 94.0,
                        "is_interested": False,
                        "parsed_skills": ["Python", "PyTorch"],
                    }
                ],
            }
            return SimpleNamespace(status_code=200, json=lambda: data)
        if "/documents/by-user/" in url:
            return SimpleNamespace(status_code=200, json=lambda: [])
        if "/pipeline/by-user/" in url:
            return SimpleNamespace(status_code=200, json=lambda: [])
        return SimpleNamespace(status_code=404, json=lambda: {})

    async def post(self, url: str, json=None):
        self.calls.append(("POST", url, json))
        return SimpleNamespace(status_code=200, json=lambda: {"job_id": "job-101", "in_interest_list": True})

    async def patch(self, url: str, json=None):
        self.calls.append(("PATCH", url, json))
        if "/active-persona" in url and json:
            self.active_persona = json["persona_id"]
            return SimpleNamespace(status_code=200, json=lambda: {"active_persona_id": self.active_persona})
        return SimpleNamespace(status_code=200, json=lambda: {"ok": True})


def _parse_sse(raw_text: str) -> dict[str, list]:
    out: dict[str, list] = {}
    cur = None
    for line in raw_text.splitlines():
        if line.startswith("event:"):
            cur = line.split(":", 1)[1].strip()
        elif line.startswith("data:") and cur:
            out.setdefault(cur, []).append(json.loads(line.split(":", 1)[1].strip()))
            cur = None
    return out


def test_agent_fastapi_routes_streaming_actions_usage_and_idor(sqlite_engine, fake_redis, monkeypatch):
    monkeypatch.setattr(app_main, "engine", sqlite_engine)
    monkeypatch.setattr(app_main, "llm_client", StubLlmClient(configured=False))
    mock_http = MockInternalHttp()
    app_main.app.state.redis = fake_redis
    app_main.app.state.internal_http = mock_http

    client = TestClient(app_main.app)
    h_u1 = sign_identity_headers(
        secret=app_main.settings.internal_hmac_secret,
        user_id="user-test-1",
        session_id="sess-u1",
        analytics_anon_id="anon-u1",
    )
    h_u2 = sign_identity_headers(
        secret=app_main.settings.internal_hmac_secret,
        user_id="user-other-2",
        session_id="sess-u2",
        analytics_anon_id="anon-u2",
    )

    # 1. Create & list thread
    th = client.post(
        "/api/v1/agent/threads",
        headers=h_u1,
        json={"surface": "workspace", "scope": "workspace", "title": "Unit Advisor"},
    )
    assert th.status_code == 201
    tid = th.json()["id"]
    assert len(client.get("/api/v1/agent/threads", headers=h_u1).json()) == 1

    # 2. Stream @Jobs -> Tier-0 resource_list, 0 tokens, lazy slice fetch ONLY hit feed+profile
    r_jobs = client.post(
        f"/api/v1/agent/threads/{tid}/messages:stream",
        headers=h_u1,
        json={"prompt": "@Jobs show top matching jobs", "mode": "Surgical"},
    )
    assert r_jobs.status_code == 200
    evs_jobs = _parse_sse(r_jobs.text)
    assert evs_jobs["done"][0]["tier_used"] == "tier0_zero_llm"
    assert evs_jobs["done"][0]["prompt_tokens"] == 0
    assert evs_jobs["resource_list"][0]["items"][0]["id"] == "res_job_job-101"
    assert evs_jobs["resource_list"][0]["items"][0]["payloadId"] == "101"
    # Lazy slice guarantee: documents & pipeline endpoints were NOT called for @Jobs
    called_urls = [c[1] for c in mock_http.calls]
    assert any("/agent-feed" in u for u in called_urls)
    assert not any("/documents/by-user/" in u for u in called_urls)
    assert not any("/pipeline/by-user/" in u for u in called_urls)

    # 3. Stream navigation request -> navigation_card with autoRedirect=True
    r_nav = client.post(
        f"/api/v1/agent/threads/{tid}/messages:stream",
        headers=h_u1,
        json={"prompt": "Take me to pipeline", "mode": "Surgical"},
    )
    evs_nav = _parse_sse(r_nav.text)
    assert evs_nav["navigation_card"][0]["route"] == "/pipeline"
    assert evs_nav["navigation_card"][0]["autoRedirect"] is True

    # 4. Persona switch action card -> IDOR blocked for user-other-2 -> confirmed by user-test-1
    r_sw = client.post(
        f"/api/v1/agent/threads/{tid}/messages:stream",
        headers=h_u1,
        json={"prompt": "Switch to MLOps persona", "mode": "Surgical"},
    )
    ac_id = _parse_sse(r_sw.text)["action_card"][0]["id"]

    # Other user cannot confirm user-test-1's action card
    idor = client.post(f"/api/v1/agent/actions/{ac_id}/confirm", headers=h_u2, json={"confirm": True})
    assert idor.status_code == 404

    ok_conf = client.post(f"/api/v1/agent/actions/{ac_id}/confirm", headers=h_u1, json={"confirm": True})
    assert ok_conf.status_code == 200
    assert ok_conf.json()["result"]["active_persona_id"] == "mlops_track"

    # 5. Usage endpoint reports exact Tier-0 count and 0 tokens consumed
    usage = client.get("/api/v1/agent/usage", headers=h_u1).json()
    assert usage["tokens_used"] == 0
    assert usage["tiers"]["tier0_zero_llm"] == 3

    # 6. Thread history returns stored navigationCard and quickReplies
    detail = client.get(f"/api/v1/agent/threads/{tid}", headers=h_u1).json()
    nav_msgs = [m for m in detail["messages"] if m.get("navigationCard")]
    assert len(nav_msgs) >= 1 and nav_msgs[0]["navigationCard"]["route"] == "/pipeline"


def test_confirmed_api_defects_refine_replay_and_consent_bypass(sqlite_engine, fake_redis, monkeypatch):
    """Documents confirmed API defects in proposal refine, action replay, and consent opt-out."""
    monkeypatch.setattr(app_main, "engine", sqlite_engine)
    monkeypatch.setattr(app_main, "llm_client", StubLlmClient(configured=False))
    mock_http = MockInternalHttp()
    app_main.app.state.redis = fake_redis
    app_main.app.state.internal_http = mock_http

    client = TestClient(app_main.app)
    h_u1 = sign_identity_headers(
        secret=app_main.settings.internal_hmac_secret,
        user_id="user-defect-1",
        session_id="sess-d1",
        analytics_anon_id="anon-d1",
    )

    th = client.post(
        "/api/v1/agent/threads",
        headers=h_u1,
        json={"surface": "cv", "scope": "role", "doc_id": "doc-1", "job_id": "job-101", "title": "Defect Audit"},
    )
    assert th.status_code == 201
    tid = th.json()["id"]

    # Defect A: proposal 'refine' appends raw instruction without LLM rewrite or number validation
    r_cv = client.post(
        f"/api/v1/agent/threads/{tid}/messages:stream",
        headers=h_u1,
        json={"prompt": "Tighten my first bullet", "mode": "Surgical"},
    )
    prop_id = _parse_sse(r_cv.text)["proposal_card"][0]["id"]
    ref = client.post(
        f"/api/v1/agent/proposals/{prop_id}/resolve",
        headers=h_u1,
        json={"action": "refine", "refine_instruction": "Boost revenue 500%"},
    )
    assert ref.status_code == 200
    assert "(Boost revenue 500%)" in ref.json()["proposal"]["new_text"]

    # Defect B: confirming an action card twice replays downstream mutation cleanly with HTTP 200
    r_sw = client.post(
        f"/api/v1/agent/threads/{tid}/messages:stream",
        headers=h_u1,
        json={"prompt": "Switch to MLOps persona", "mode": "Surgical"},
    )
    ac_id = _parse_sse(r_sw.text)["action_card"][0]["id"]
    c1 = client.post(f"/api/v1/agent/actions/{ac_id}/confirm", headers=h_u1, json={"confirm": True})
    c2 = client.post(f"/api/v1/agent/actions/{ac_id}/confirm", headers=h_u1, json={"confirm": True})
    assert c1.status_code == 200 and c2.status_code == 200
    patch_calls = [c for c in mock_http.calls if c[0] == "PATCH" and "/active-persona" in c[1]]
    assert len(patch_calls) == 2

    # Defect C: streaming coach turns write UserBehaviorProfileDB even when consent opts out
    fake_redis.kv["consent:user-defect-1"] = json.dumps({"ai_passive_learning": False})
    r_optout = client.post(
        f"/api/v1/agent/threads/{tid}/messages:stream",
        headers=h_u1,
        json={"prompt": "@Jobs show matches", "mode": "Surgical"},
    )
    assert r_optout.status_code == 200
    with Session(sqlite_engine) as session:
        prof = session.get(UserBehaviorProfileDB, "user-defect-1")
        assert prof is not None
        assert json.loads(prof.writing_style_prefs_json).get("mode:Surgical", 0) >= 1


@pytest.mark.asyncio
async def test_passive_learning_consent_defaults_fail_open(fake_redis):
    assert await app_main._is_passive_learning_allowed(fake_redis, "user-with-missing-redis-key") is True
    await fake_redis.setex("consent:user-optout", 300, json.dumps({"ai_passive_learning": False}))
    assert await app_main._is_passive_learning_allowed(fake_redis, "user-optout") is False


def test_memory_inspector_and_erasure_idor(sqlite_engine, fake_redis, monkeypatch):
    monkeypatch.setattr(app_main, "engine", sqlite_engine)
    app_main.app.state.redis = fake_redis
    client = TestClient(app_main.app)

    h_u1 = sign_identity_headers(secret=app_main.settings.internal_hmac_secret, user_id="u-mem-1")
    h_u2 = sign_identity_headers(secret=app_main.settings.internal_hmac_secret, user_id="u-mem-2")

    with Session(sqlite_engine) as session:
        fact = BehavioralMemoryFactDB(
            user_id="u-mem-1",
            category="role_drift",
            fact_text="Frequently views MLOps roles in Riyadh",
        )
        session.add(fact)
        session.commit()
        fid = fact.id

    mem = client.get("/api/v1/agent/memory", headers=h_u1).json()
    assert len(mem["memory_facts"]) == 1

    # Cross-user delete blocked (404), owner dismiss succeeds, clear-all wipes profile/facts
    assert client.delete(f"/api/v1/agent/memory/{fid}", headers=h_u2).status_code == 404
    assert client.delete(f"/api/v1/agent/memory/{fid}", headers=h_u1).status_code == 200
    assert client.get("/api/v1/agent/memory", headers=h_u1).json()["memory_facts"] == []
    assert client.delete("/api/v1/agent/memory", headers=h_u1).status_code == 200

