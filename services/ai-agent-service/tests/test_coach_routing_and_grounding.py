from __future__ import annotations

import pytest

from app.coach import (
    _compact_context_for_llm,
    _extract_query_filter,
    _resolve_navigation_target,
    build_coach_turn,
    build_compact_behavior_summary,
    classify_turn_intent,
    extract_quantitative_tokens,
    generate_coach_reply,
    verify_numbers_against_context,
)
from tests.conftest import StubLlmClient


def _sample_digest(with_metrics: bool = True) -> dict:
    return {
        "user_id": "u-1",
        "exists": True,
        "full_name": "Mostafa Ibrahim",
        "active_persona_id": "ds_track",
        "personas": [
            {
                "persona_id": "ds_track",
                "target_title": "Lead Data Scientist",
                "is_primary": True,
                "years_of_experience": 4,
                "core_skills": ["Python", "PyTorch", "FastAPI", "Docker", "SQL"],
                "verified_metrics": ["42%", "1,400 routes"] if with_metrics else [],
                "top_achievements": (
                    ["Reduced route pricing latency by 42% across 1,400 routes."]
                    if with_metrics
                    else ["Built route optimization pipelines in Python."]
                ),
            },
            {
                "persona_id": "mlops_track",
                "target_title": "MLOps Platform Engineer",
                "is_primary": False,
                "years_of_experience": 4,
                "core_skills": ["Kubernetes", "Docker", "FastAPI", "Terraform"],
                "verified_metrics": [],
                "top_achievements": ["Containerized production inference workloads."],
            },
        ],
    }


def _sample_jobs() -> list[dict]:
    return [
        {
            "id": "job-swvl",
            "legacy_int_id": 101,
            "title": "Lead Data Scientist",
            "company_name": "Swvl",
            "location": "Cairo, Egypt",
            "work_mode": "Hybrid",
            "fit_score": 94.2,
            "is_interested": False,
            "parsed_skills": ["Python", "PyTorch", "FastAPI"],
        },
        {
            "id": "job-noon",
            "legacy_int_id": 102,
            "title": "Senior ML Engineer",
            "company_name": "Noon",
            "location": "Riyadh, Saudi Arabia",
            "work_mode": "On-site",
            "fit_score": 89.5,
            "is_interested": True,
            "parsed_skills": ["Python", "Kubernetes", "Docker"],
        },
    ]


@pytest.mark.parametrize(
    ("prompt", "surface", "mode", "scope", "expected_intent", "expected_tier", "expected_slices"),
    [
        ("Move Swvl to applied in pipeline", "cv", "Surgical", "role", "pipeline_action", "tier0_zero_llm", {"job_ctx", "pipeline_items", "feed_jobs"}),
        ("Run a radar sweep for MLOps in Riyadh", "workspace", "Surgical", "workspace", "radar_sweep", "tier0_zero_llm", {"profile_digest"}),
        ("Save Swvl job to interest", "workspace", "Surgical", "workspace", "job_triage", "tier0_zero_llm", {"feed_jobs", "job_ctx"}),
        ("Switch to MLOps persona", "workspace", "Surgical", "workspace", "switch_persona", "tier0_zero_llm", {"profile_digest"}),
        ("Tailor CV for Noon", "workspace", "Surgical", "workspace", "start_tailor", "tier0_zero_llm", {"feed_jobs", "job_ctx"}),
        ("Take me to pipeline", "workspace", "Surgical", "workspace", "navigate", "tier0_zero_llm", {"profile_digest", "feed_jobs", "pipeline_items"}),
        ("@Master Profile list all personas", "workspace", "Surgical", "workspace", "list_profiles", "tier0_zero_llm", {"profile_digest", "behavior_profile"}),
        ("@Pipeline check overdue follow-ups", "workspace", "Surgical", "workspace", "pipeline_audit", "tier0_zero_llm", {"pipeline_items"}),
        ("@Saved CVs show available drafts", "cv", "Surgical", "role", "list_cvs", "tier0_zero_llm", {"saved_docs", "job_ctx"}),
        ("@Jobs show top matching jobs", "workspace", "Surgical", "workspace", "list_jobs", "tier0_zero_llm", {"feed_jobs", "profile_digest"}),
        ("Why is my fit score lower?", "workspace", "Surgical", "workspace", "strategy", "tier2_fast", {"profile_digest", "job_ctx", "feed_jobs", "saved_docs", "pipeline_items", "behavior_profile", "memory_facts"}),
        ("Compare these two roles for me", "workspace", "Surgical", "workspace", "strategy", "tier3_full", {"profile_digest", "job_ctx", "feed_jobs", "saved_docs", "pipeline_items", "behavior_profile", "memory_facts"}),
        ("Tighten my first bullet", "cv", "Surgical", "role", "cv_edit", "tier2_fast", {"profile_digest", "job_ctx", "behavior_profile", "memory_facts"}),
        ("Rewrite my executive intro strongly", "cv", "Executive", "role", "cv_edit", "tier3_full", {"profile_digest", "job_ctx", "behavior_profile", "memory_facts"}),
    ],
)
def test_classify_turn_intent_all_12_intents_and_tiers(
    prompt, surface, mode, scope, expected_intent, expected_tier, expected_slices
):
    res = classify_turn_intent(prompt, surface=surface, mode=mode, scope=scope)
    assert res["intent"] == expected_intent
    assert res["llm_tier"] == expected_tier
    assert res["required_slices"] == expected_slices


def test_extract_query_filter_stops_generic_nouns_and_captures_targets():
    assert _extract_query_filter("@Jobs show top matching jobs") is None
    assert _extract_query_filter("Show available roles in my feed") is None
    assert _extract_query_filter("Open radar for Riyadh") == "Riyadh"
    assert _extract_query_filter("Switch to MLOps track") == "mlops"
    assert _extract_query_filter("Jobs in Dubai") == "Dubai"


def test_resolve_navigation_target_company_and_routes():
    jobs = _sample_jobs()
    pipes = [{"id": "pipe_noon_1", "company_name": "Noon", "status": "applied"}]

    nav_pipe = _resolve_navigation_target("Take me to pipeline", jobs, pipes)
    assert nav_pipe["route"] == "/pipeline"
    assert nav_pipe["autoRedirect"] is True

    nav_job = _resolve_navigation_target("Open Swvl job", jobs, pipes)
    assert nav_job["route"] == "/jobs/101"
    assert nav_job["autoRedirect"] is True

    nav_studio = _resolve_navigation_target("Tailor CV for Noon in studio", jobs, pipes)
    assert nav_studio["route"] == "/studio?job_id=102"

    nav_radar = _resolve_navigation_target("Go to radar for Riyadh", jobs, pipes)
    assert nav_radar["route"] == "/radar?q=Riyadh"

    nav_plans = _resolve_navigation_target("Show me my plans and credits page", jobs, pipes)
    assert nav_plans["route"] == "/plans"
    assert nav_plans["autoRedirect"] is False


def test_extract_and_verify_numbers_against_context():
    assert extract_quantitative_tokens("Cut p95 latency by 42% and $1,200 saved") == ["42%", "$1,200"]

    digest_with = _sample_digest(with_metrics=True)
    digest_without = _sample_digest(with_metrics=False)

    ok, missing = verify_numbers_against_context("Reduced latency by 42%", digest_with, [])
    assert ok is True and missing == []

    # Fabricated number blocked when absent from profile and prior turns
    ok_bad, missing_bad = verify_numbers_against_context("Increased revenue by 87% across $500k", digest_without, [])
    assert ok_bad is False and missing_bad == ["87%", "$500"]

    # User-supplied number in prior turn satisfies grounding check
    ok_user, missing_user = verify_numbers_against_context(
        "Lowered cold starts by 65%", digest_without, ["We cut cold starts by 65% last quarter"]
    )
    assert ok_user is True and missing_user == []


def test_build_coach_turn_metric_interception_and_grounded_edits():
    digest_no_num = _sample_digest(with_metrics=False)
    job = _sample_jobs()[0]

    # Asks to quantify without numbers in profile -> emits metric question instead of inventing
    turn_q = build_coach_turn(
        prompt="Quantify my backend routing achievement with percentages",
        surface="cv",
        mode="Surgical",
        profile_summary=digest_no_num,
        job_ctx=job,
        prior_user_texts=[],
        memory_facts=[],
    )
    assert turn_q["proposal"]["isMetricQuestion"] is True
    assert turn_q["proposal"]["newText"] == ""

    # User supplies 35% in prompt -> emits grounded proposal containing 35%
    turn_ok = build_coach_turn(
        prompt="We improved throughput by 35% on FastAPI",
        surface="cv",
        mode="Surgical",
        profile_summary=digest_no_num,
        job_ctx=job,
        prior_user_texts=[],
        memory_facts=[],
    )
    assert turn_ok["proposal"]["isMetricQuestion"] is False
    assert "35%" in turn_ok["proposal"]["newText"]


def test_build_coach_turn_workspace_cards():
    digest = _sample_digest()
    jobs = _sample_jobs()

    # Overdue pipeline item generates followup audit action
    pipes = [
        {
            "id": "p-1",
            "job_id": "job-swvl",
            "company_name": "Swvl",
            "job_title": "Lead Data Scientist",
            "status": "applied",
            "is_overdue": True,
            "recruiter_email": "hr@swvl.test",
        }
    ]
    res_pipe = build_coach_turn(
        prompt="@Pipeline check overdue follow-ups",
        surface="workspace",
        mode="Surgical",
        profile_summary=digest,
        job_ctx={},
        prior_user_texts=[],
        memory_facts=[],
        pipeline_items=pipes,
    )
    assert res_pipe["audit"]["items"][0]["actionType"] == "open_followup"
    assert res_pipe["navigation_card"]["route"] == "/pipeline"

    # Saved CVs / Letters resource card distinguishes cover letters vs CVs
    docs = [
        {"doc_id": "cv_1", "doc_type": "tailored_cv", "company_name": "Swvl", "job_title": "DS", "status": "completed", "fit_score": 93},
        {"doc_id": "cl_1", "doc_type": "cover_letter", "company_name": "Noon", "job_title": "ML", "status": "completed", "fit_score": 89},
    ]
    res_cvs = build_coach_turn(
        prompt="@Saved CVs",
        surface="workspace",
        mode="Surgical",
        profile_summary=digest,
        job_ctx={},
        prior_user_texts=[],
        memory_facts=[],
        saved_docs=docs,
    )
    kinds = [it["kind"] for it in res_cvs["resources"]["items"]]
    assert kinds == ["cv", "letter"]

    # Job triage + persona switch action cards
    triage = build_coach_turn(
        prompt="Hide Swvl job",
        surface="workspace",
        mode="Surgical",
        profile_summary=digest,
        job_ctx={},
        prior_user_texts=[],
        memory_facts=[],
        radar_jobs=jobs,
    )
    assert triage["action_card"]["actionType"] == "hide_job"

    switch = build_coach_turn(
        prompt="Switch to MLOps persona",
        surface="workspace",
        mode="Surgical",
        profile_summary=digest,
        job_ctx={},
        prior_user_texts=[],
        memory_facts=[],
    )
    assert switch["action_card"]["actionType"] == "switch_persona"
    assert switch["action_card"]["payload"]["persona_id"] == "mlops_track"


@pytest.mark.asyncio
async def test_generate_coach_reply_tiers_budget_and_hallucination_guard():
    digest = _sample_digest(with_metrics=True)
    jobs = _sample_jobs()

    # 1. Tier-0 query never calls LLM even when configured
    llm_tier0 = StubLlmClient(configured=True, reply_json={"text": "should not run"})
    r_tier0 = await generate_coach_reply(
        prompt="@Jobs top matches",
        surface="workspace",
        mode="Surgical",
        profile_summary=digest,
        job_ctx={},
        prior_user_texts=[],
        memory_facts=[],
        radar_jobs=jobs,
        llm_client=llm_tier0,  # type: ignore[arg-type]
    )
    assert r_tier0["tier_used"] == "tier0_zero_llm"
    assert r_tier0["prompt_tokens"] == 0
    assert len(llm_tier0.generate_calls) == 0

    # 2. Tier-2 fast turn uses LLM with tier="fast" and grounded output
    llm_fast = StubLlmClient(
        configured=True,
        reply_json={
            "thinking_summary": "Grounded fast rewrite",
            "text": "Updated lead bullet with your verified 42% metric:",
            "new_text": "Cut pricing latency by 42% using FastAPI and PyTorch.",
            "quick_replies": ["Make shorter", "@Jobs compare"],
        },
        prompt_tokens=210,
        completion_tokens=60,
    )
    r_fast = await generate_coach_reply(
        prompt="Tighten my first bullet",
        surface="cv",
        mode="Surgical",
        profile_summary=digest,
        job_ctx=jobs[0],
        prior_user_texts=[],
        memory_facts=[],
        llm_client=llm_fast,  # type: ignore[arg-type]
    )
    assert r_fast["tier_used"] == "tier2_fast"
    assert llm_fast.generate_calls[0]["tier"] == "fast"
    assert "42%" in r_fast["proposal"]["newText"]
    assert r_fast["prompt_tokens"] == 210 and r_fast["completion_tokens"] == 60

    # 3. Tier-3 Executive turn uses tier="full", but hallucinated 999% is REJECTED
    llm_halluc = StubLlmClient(
        configured=True,
        reply_json={
            "thinking_summary": "Bad LLM pass",
            "text": "Improved reliability by 999%.",
            "new_text": "Boosted revenue by 999% with FastAPI.",
        },
    )
    r_guarded = await generate_coach_reply(
        prompt="Rewrite this executive bullet",
        surface="cv",
        mode="Executive",
        profile_summary=_sample_digest(with_metrics=False),
        job_ctx=jobs[0],
        prior_user_texts=[],
        memory_facts=[],
        llm_client=llm_halluc,  # type: ignore[arg-type]
    )
    assert llm_halluc.generate_calls[0]["tier"] == "full"
    # Rejected LLM reply -> reverted cleanly to deterministic tier0 output without 999%
    assert "999%" not in r_guarded["proposal"]["newText"]
    assert r_guarded["tier_used"] == "tier0_zero_llm"

    # 4. Daily token budget exhausted -> force_tier0=True skips LLM
    llm_budget = StubLlmClient(configured=True, reply_json={"text": "unused"})
    r_forced = await generate_coach_reply(
        prompt="Rewrite my executive bullet",
        surface="cv",
        mode="Executive",
        profile_summary=digest,
        job_ctx=jobs[0],
        prior_user_texts=[],
        memory_facts=[],
        llm_client=llm_budget,  # type: ignore[arg-type]
        force_tier0=True,
    )
    assert r_forced["tier_used"] == "tier0_zero_llm"
    assert len(llm_budget.generate_calls) == 0


def test_compact_prompt_and_behavior_summary():
    beh = build_compact_behavior_summary(
        {
            "dominant_locations_json": '{"Saudi Arabia": 6, "hidden:UAE": 3}',
            "implicit_role_drift_json": '{"MLOps": 5}',
            "writing_style_prefs_json": '{"applied": 3, "skipped": 1, "mode:Surgical": 4}',
            "skill_gap_clicks_json": '{"Kubernetes": 3}',
            "avg_proposal_accept_rate": 0.75,
        }
    )
    assert "Proposal accept rate: 75%" in beh
    assert "Saudi Arabia(6)" in beh
    assert "hidden:UAE" not in beh
    assert "Kubernetes" in beh

    # Large bloated payloads still fit cleanly inside 4,800 chars
    huge_jobs = [{"id": i, "title": "Engineer " * 20, "company_name": f"Co{i}", "fit_score": 90} for i in range(50)]
    compact = _compact_context_for_llm(
        profile_summary=_sample_digest(),
        job_ctx=_sample_jobs()[0],
        radar_jobs=huge_jobs,
        saved_docs=[],
        pipeline_items=[],
        memory_facts=["fact 1"] * 10,
        behavior_summary=beh,
        rolling_summary="Earlier summary " * 40,
        prior_user_texts=["turn " * 50] * 10,
        prompt="Summarize fit",
    )
    assert len(compact) <= 4800


def test_confirmed_defects_routing_collisions_and_grounding_bypass():
    """Documents confirmed production edge-case defects via deterministic assertions."""
    # Defect 1: 'summary' in strategy keywords hijacks CV summary rewrite prompts on cv surface
    r_summary = classify_turn_intent("Rewrite my summary strongly", surface="cv", mode="Executive", scope="role")
    assert r_summary["intent"] == "strategy"

    # Defect 2: 'open ' substring hijacks 'open source' CV edit requests to navigate at tier0
    r_open = classify_turn_intent("Improve my open source section", surface="cv", mode="Surgical", scope="role")
    assert r_open["intent"] == "navigate"

    # Defect 3: bare suffix numbers ('2.5M') / multiplier words ('doubled') are ignored,
    # and digit-substring matching lets '10%' pass if '100' exists anywhere in evidence_blob
    assert extract_quantitative_tokens("Scaled traffic to 2.5M and doubled throughput") == []
    ok_bypass, missing_bypass = verify_numbers_against_context(
        "Boosted ARR by 10%",
        {"personas": [{"persona_id": "p100", "core_skills": ["Python 101"]}]},
        [],
    )
    assert ok_bypass is True and missing_bypass == []

