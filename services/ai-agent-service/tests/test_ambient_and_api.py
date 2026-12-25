from __future__ import annotations

import json
import math
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, select

import app.ambient as ambient_mod
import app.main as app_main
from app.coach import _get_top_memory_facts
from app.models import AgentThreadDB, BehavioralMemoryFactDB, UserBehaviorProfileDB
from tailored_kit import OutboxEvent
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

        # First distillation: should call embed_text_with_usage once per distilled fact + emit 1 nudge
        embed_usage: dict[str, int] = {"embed_tokens": 0}
        facts1, sugg1 = await ambient_mod.evaluate_distillation_and_proactive_rules(
            session,
            fake_redis,
            prof=prof,
            latest_event_id="ev-10",
            llm_client=llm,  # type: ignore[arg-type]
            usage_out=embed_usage,
        )
        session.commit()
        assert len(facts1) == 2
        assert sugg1 is not None and sugg1["rule_key"] == "persona_drift_detected"
        assert len(llm.embed_calls) == 2
        assert embed_usage["embed_tokens"] == 32

        # Second distillation immediately after with unchanged text / < 6h -> ZERO new embed calls & cooldown blocks nudge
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
async def test_ambient_expanded_events_and_proactive_friction_rules(sqlite_engine, fake_redis):
    with Session(sqlite_engine) as session:
        for i in range(3):
            prof = ambient_mod.update_tier0_behavior_aggregates(
                session,
                user_id="u-friction",
                event_id=f"ev-f-{i}",
                event_name="ui.studio.abandoned",
                feature_key="studio.abandon",
                persona_track="Backend",
                payload={"properties": {}},
            )
        ambient_mod.update_tier0_behavior_aggregates(
            session,
            user_id="u-friction",
            event_id="ev-saved",
            event_name="ui.job.saved_interest",
            feature_key="radar.save",
            persona_track="Backend",
            payload={"properties": {"job_country": "UAE", "normalized_role": "Platform Engineer"}},
        )
        session.commit()

        assert json.loads(prof.writing_style_prefs_json)["studio_abandoned"] == 3
        assert json.loads(prof.dominant_locations_json)["UAE"] == 2
        _facts, sugg = await ambient_mod.evaluate_distillation_and_proactive_rules(
            session,
            fake_redis,
            prof=prof,
            latest_event_id="ev-saved",
            llm_client=None,
            pipeline_overdue_count=2,
        )
        assert sugg is not None and sugg["rule_key"] == "studio_friction_detected"

        # Separate user with overdue followups triggers pipeline_followup_overdue
        prof_p = ambient_mod.update_tier0_behavior_aggregates(
            session,
            user_id="u-pipe",
            event_id="ev-p1",
            event_name="ui.jd.scrolled",
            feature_key="radar.scroll",
            persona_track="Data Engineer",
            payload={"properties": {"scroll_depth_pct": 85}},
        )
        _f2, sugg_pipe = await ambient_mod.evaluate_distillation_and_proactive_rules(
            session,
            fake_redis,
            prof=prof_p,
            latest_event_id="ev-p1",
            llm_client=None,
            pipeline_overdue_count=2,
        )
        assert sugg_pipe is not None and sugg_pipe["rule_key"] == "pipeline_followup_overdue"


@pytest.mark.asyncio
async def test_get_top_memory_facts_python_cosine_fallback_and_cost_gate(sqlite_engine):
    with Session(sqlite_engine) as session:
        llm_q = StubLlmClient(configured=True)
        # Cost guard: user with 0 facts skips remote embed_text call completely
        empty_facts, empty_tok = await _get_top_memory_facts(session, "u-empty", "anything", llm_client=llm_q)  # type: ignore[arg-type]
        assert empty_facts == [] and empty_tok == 0
        assert len(llm_q.embed_calls) == 0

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

        llm_q2 = StubLlmClient(configured=True, embedding=v_target, embed_tokens=14)
        # Budget exhausted skips remote embedding while still retrieving via deterministic cosine fallback
        facts_local, tok_local = await _get_top_memory_facts(
            session, "u-mem", "riyadh roles", llm_client=llm_q2, top_k=2, allow_remote_embed=False  # type: ignore[arg-type]
        )
        assert len(facts_local) == 2 and tok_local == 0 and len(llm_q2.embed_calls) == 0

        facts, embed_tok = await _get_top_memory_facts(session, "u-mem", "riyadh roles", llm_client=llm_q2, top_k=2)  # type: ignore[arg-type]
        assert facts[0] == "Prefers Riyadh hybrid roles"
        assert embed_tok == 14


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


def test_hardened_api_refine_idempotency_consent_and_branching(sqlite_engine, fake_redis, monkeypatch):
    """Verifies proposal validation/state machine, action replay protection, fail-closed consent, and branch isolation."""
    monkeypatch.setattr(app_main, "engine", sqlite_engine)
    monkeypatch.setattr(app_main, "llm_client", StubLlmClient(configured=False))
    mock_http = MockInternalHttp()
    app_main.app.state.redis = fake_redis
    app_main.app.state.internal_http = mock_http

    client = TestClient(app_main.app)
    h_u1 = sign_identity_headers(
        secret=app_main.settings.internal_hmac_secret,
        user_id="user-hardened-1",
        session_id="sess-h1",
        analytics_anon_id="anon-h1",
    )

    th = client.post(
        "/api/v1/agent/threads",
        headers=h_u1,
        json={"surface": "cv", "scope": "role", "doc_id": "doc-1", "job_id": "job-101", "title": "Hardened Thread"},
    )
    assert th.status_code == 201
    tid = th.json()["id"]

    # 1. Missing consent key fails closed: streaming does NOT populate UserBehaviorProfileDB
    r_cv = client.post(
        f"/api/v1/agent/threads/{tid}/messages:stream",
        headers=h_u1,
        json={"prompt": "Tighten my first bullet", "mode": "Surgical"},
    )
    evs_cv = _parse_sse(r_cv.text)
    prop_id = evs_cv["proposal_card"][0]["id"]
    cp1_id = evs_cv["done"][0]["checkpoint_id"]
    with Session(sqlite_engine) as session:
        assert session.get(UserBehaviorProfileDB, "user-hardened-1") is None

    # 2. Proposal refine blocks unverified metric with HTTP 422, allows clean refine, and enforces apply state machine
    bad_ref = client.post(
        f"/api/v1/agent/proposals/{prop_id}/resolve",
        headers=h_u1,
        json={"action": "refine", "refine_instruction": "Boost revenue 500%"},
    )
    assert bad_ref.status_code == 422
    assert bad_ref.json()["error_code"] == "UNVERIFIED_METRIC"

    ok_ref = client.post(
        f"/api/v1/agent/proposals/{prop_id}/resolve",
        headers=h_u1,
        json={"action": "refine", "refine_instruction": "Make this concise"},
    )
    assert ok_ref.status_code == 200
    assert "(" not in ok_ref.json()["proposal"]["new_text"]
    assert client.post(f"/api/v1/agent/proposals/{prop_id}/resolve", headers=h_u1, json={"action": "undo"}).status_code == 409

    # Upstream document apply success transitions to applied; duplicate apply blocked with 409; undo then allowed
    assert client.post(f"/api/v1/agent/proposals/{prop_id}/resolve", headers=h_u1, json={"action": "apply"}).status_code == 200
    assert client.post(f"/api/v1/agent/proposals/{prop_id}/resolve", headers=h_u1, json={"action": "apply"}).status_code == 409
    assert client.post(f"/api/v1/agent/proposals/{prop_id}/resolve", headers=h_u1, json={"action": "undo"}).status_code == 200

    # 3. Confirming an action card twice returns 409 Conflict & mutates downstream only once
    r_sw = client.post(
        f"/api/v1/agent/threads/{tid}/messages:stream",
        headers=h_u1,
        json={"prompt": "Switch to MLOps persona", "mode": "Surgical"},
    )
    ac_id = _parse_sse(r_sw.text)["action_card"][0]["id"]
    c1 = client.post(f"/api/v1/agent/actions/{ac_id}/confirm", headers=h_u1, json={"confirm": True})
    c2 = client.post(f"/api/v1/agent/actions/{ac_id}/confirm", headers=h_u1, json={"confirm": True})
    assert c1.status_code == 200 and c2.status_code == 409
    patch_calls = [c for c in mock_http.calls if c[0] == "PATCH" and "/active-persona" in c[1]]
    assert len(patch_calls) == 1

    # 4. Branching from cp1_id isolates branch messages away from sibling branch ('Switch to MLOps persona')
    r_br = client.post(
        f"/api/v1/agent/threads/{tid}/branch",
        headers=h_u1,
        json={"checkpoint_id": cp1_id, "new_prompt": "Rewrite opening executive line", "mode": "Executive"},
    )
    assert r_br.status_code == 200
    branch_view = client.get(f"/api/v1/agent/threads/{tid}", headers=h_u1).json()
    branch_prompts = [m["content_text"] for m in branch_view["messages"] if m["role"] == "user"]
    assert "Switch to MLOps persona" not in branch_prompts
    assert "Rewrite opening executive line" in branch_prompts
    full_view = client.get(f"/api/v1/agent/threads/{tid}?all_branches=true", headers=h_u1).json()
    assert len(full_view["messages"]) > len(branch_view["messages"])

    # 5. Radar sweep action enforces 429 cooldown after first dispatch & SSE preserves newlines
    r_sw1 = client.post(
        f"/api/v1/agent/threads/{tid}/messages:stream",
        headers=h_u1,
        json={"prompt": "Run radar sweep for MLOps", "mode": "Surgical"},
    )
    sw_id1 = _parse_sse(r_sw1.text)["action_card"][0]["id"]
    assert client.post(f"/api/v1/agent/actions/{sw_id1}/confirm", headers=h_u1, json={"confirm": True}).status_code == 200
    r_sw2 = client.post(
        f"/api/v1/agent/threads/{tid}/messages:stream",
        headers=h_u1,
        json={"prompt": "Run radar sweep for MLOps", "mode": "Surgical"},
    )
    sw_id2 = _parse_sse(r_sw2.text)["action_card"][0]["id"]
    assert client.post(f"/api/v1/agent/actions/{sw_id2}/confirm", headers=h_u1, json={"confirm": True}).status_code == 429

    # SSE progressive streaming emits initial thinking_step + preserves markdown newlines
    monkeypatch.setattr(
        app_main,
        "llm_client",
        StubLlmClient(configured=True, reply_json={"thinking_summary": "Done", "text": "Line 1\nLine 2\n- bullet", "quick_replies": ["Next"]}),
    )
    r_nl = client.post(
        f"/api/v1/agent/threads/{tid}/messages:stream",
        headers=h_u1,
        json={"prompt": "Compare these roles and explain tradeoffs", "mode": "Executive"},
    )
    evs_nl = _parse_sse(r_nl.text)
    assert len(evs_nl["thinking_step"]) == 2
    joined_delta = "".join(d["delta"] for d in evs_nl["text_delta"])
    assert "\n" in joined_delta and joined_delta == "Line 1\nLine 2\n- bullet"


@pytest.mark.asyncio
async def test_passive_learning_consent_defaults_fail_closed(fake_redis):
    assert await app_main._is_passive_learning_allowed(fake_redis, "user-with-missing-redis-key") is False
    await fake_redis.setex("consent:user-optin", 300, json.dumps({"ai_passive_learning": True}))
    assert await app_main._is_passive_learning_allowed(fake_redis, "user-optin") is True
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

    # Cross-user delete blocked (404), owner dismiss succeeds, clear-all with include_threads wipes everything
    assert client.delete(f"/api/v1/agent/memory/{fid}", headers=h_u2).status_code == 404
    assert client.delete(f"/api/v1/agent/memory/{fid}", headers=h_u1).status_code == 200
    assert client.get("/api/v1/agent/memory", headers=h_u1).json()["memory_facts"] == []
    assert client.delete("/api/v1/agent/memory?include_threads=true", headers=h_u1).status_code == 200


def test_coach_turn_enqueues_pii_scrubbed_topic_log_outbox(sqlite_engine, fake_redis, monkeypatch):
    monkeypatch.setattr(app_main, "engine", sqlite_engine)
    monkeypatch.setattr(app_main, "llm_client", StubLlmClient(configured=False))
    app_main.app.state.redis = fake_redis
    app_main.app.state.internal_http = MockInternalHttp()

    client = TestClient(app_main.app)
    h_u1 = sign_identity_headers(
        secret=app_main.settings.internal_hmac_secret,
        user_id="user-topic-1",
        session_id="sess-t1",
        analytics_anon_id="11111111-1111-1111-1111-111111111111",
    )
    th = client.post(
        "/api/v1/agent/threads",
        headers=h_u1,
        json={"surface": "workspace", "scope": "workspace", "title": "Topic Log Thread"},
    )
    assert th.status_code == 201
    tid = th.json()["id"]

    res = client.post(
        f"/api/v1/agent/threads/{tid}/messages:stream",
        headers=h_u1,
        json={
            "prompt": "Help negotiate Swvl salary email recruiter@swvl.com $5000",
            "mode": "Surgical",
        },
    )
    assert res.status_code == 200

    with Session(sqlite_engine) as session:
        ev = session.exec(
            select(OutboxEvent).where(OutboxEvent.event_type == "ai.turn.topic_logged")
        ).first()
        assert ev is not None
        assert ev.topic == "ai.events.v1"
        payload = json.loads(ev.payload_json)
        assert payload["topic_key"] == "salary_negotiation"
        assert payload["routed_intent"] == "strategy"
        assert payload["emitted_card_type"] == "navigation"
        assert "recruiter@swvl.com" not in payload["normalized_template"]
        assert "<EMAIL>" in payload["normalized_template"]
        assert "<NUM>" in payload["normalized_template"]
        assert "<COMPANY>" in payload["normalized_template"]


def test_always_on_user_memory_capture_edit_delete_and_recall(sqlite_engine, fake_redis, monkeypatch):
    """Verify user-stated facts are captured even when ai_passive_learning=False, traced, editable, deletable, and recalled."""
    monkeypatch.setattr(app_main, "engine", sqlite_engine)
    monkeypatch.setattr(app_main, "llm_client", StubLlmClient(configured=False))
    app_main.app.state.redis = fake_redis
    app_main.app.state.internal_http = MockInternalHttp()

    # Explicitly set ai_passive_learning=False to prove user memories cannot be disabled
    import asyncio
    asyncio.run(
        fake_redis.setex("consent:u-mem-always", 300, json.dumps({"ai_passive_learning": False}))
    )

    client = TestClient(app_main.app)
    h_u1 = sign_identity_headers(
        secret=app_main.settings.internal_hmac_secret,
        user_id="u-mem-always",
        session_id="sess-m1",
    )
    h_other = sign_identity_headers(
        secret=app_main.settings.internal_hmac_secret,
        user_id="u-mem-other",
        session_id="sess-m2",
    )

    # 1. Chat turn with new career fact -> auto-captured & traced
    th = client.post(
        "/api/v1/agent/threads",
        headers=h_u1,
        json={"surface": "cv", "scope": "role", "title": "Memory Capture"},
    )
    assert th.status_code == 201
    tid = th.json()["id"]

    res = client.post(
        f"/api/v1/agent/threads/{tid}/messages:stream",
        headers=h_u1,
        json={
            "prompt": "I built a Rust vector indexing service reducing query latency by 35%.",
            "mode": "Surgical",
        },
    )
    assert res.status_code == 200

    mem = client.get("/api/v1/agent/memory", headers=h_u1).json()
    assert mem["memories_always_enabled"] is True
    assert len(mem["memory_facts"]) == 1
    captured = mem["memory_facts"][0]
    assert captured["category"] == "user_project"
    assert "Rust vector indexing" in captured["fact_text"]
    assert captured["source_event_ids"][0].startswith(f"chat:{tid}:")

    # 2. Manual create, edit (with IDOR guard), and delete
    created = client.post(
        "/api/v1/agent/memory",
        headers=h_u1,
        json={"fact_text": "I know Kubernetes and Helm", "category": "user_skill"},
    )
    assert created.status_code == 201
    cid = created.json()["id"]

    assert client.patch(f"/api/v1/agent/memory/{cid}", headers=h_other, json={"fact_text": "hacked"}).status_code == 404
    patched = client.patch(
        f"/api/v1/agent/memory/{cid}",
        headers=h_u1,
        json={"fact_text": "I know Kubernetes, Helm, and Terraform"},
    )
    assert patched.status_code == 200
    assert "Terraform" in patched.json()["fact_text"]

    assert client.delete(f"/api/v1/agent/memory/{cid}", headers=h_u1).status_code == 200
    remaining = client.get("/api/v1/agent/memory", headers=h_u1).json()["memory_facts"]
    assert all(f["id"] != cid for f in remaining)

