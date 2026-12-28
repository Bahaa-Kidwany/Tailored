import base64
import os
import sys
import tempfile
import types
from pathlib import Path

if "boto3" not in sys.modules:
    _boto3 = types.ModuleType("boto3")
    _boto3.client = lambda *a, **kw: types.SimpleNamespace(put_object=lambda **k: None)
    sys.modules["boto3"] = _boto3
    _botocore = types.ModuleType("botocore")
    _botocore.__path__ = []
    _botocore_client = types.ModuleType("botocore.client")
    _botocore_client.Config = lambda **kw: kw
    sys.modules["botocore"] = _botocore
    sys.modules["botocore.client"] = _botocore_client

JOBS_ROOT = Path(__file__).resolve().parents[1]
if str(JOBS_ROOT) not in sys.path:
    sys.path.insert(0, str(JOBS_ROOT))

_TMP_DIR = tempfile.mkdtemp(prefix="tailored_jobs_test_")
os.environ.setdefault("DATABASE_URL", f"sqlite:///{_TMP_DIR}/jobs.db")
os.environ.setdefault("OTEL_ENABLED", "false")

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlmodel import Session, SQLModel, select  # noqa: E402

import app.main as jobs_main  # noqa: E402
from app.models import JobDB  # noqa: E402
from tailored_kit import ProcessedEvent  # noqa: E402
from tailored_kit.auth.jwks_client import sign_identity_headers  # noqa: E402
from tailored_kit.outbox.model import is_event_processed, mark_event_processed  # noqa: E402


@pytest.fixture(autouse=True)
def _reset_db(monkeypatch):
    SQLModel.metadata.drop_all(jobs_main.engine, tables=jobs_main.JOBS_TABLES)
    SQLModel.metadata.create_all(jobs_main.engine, tables=jobs_main.JOBS_TABLES)
    jobs_main.app.state.internal_http = types.SimpleNamespace(
        get=lambda *a, **kw: None,
        post=lambda *a, **kw: None,
    )

    async def _fake_prof(_client, _uid):
        return {"personas": []}

    monkeypatch.setattr(jobs_main, "_fetch_user_profile", _fake_prof)
    monkeypatch.setattr(jobs_main.settings, "environment", "development")
    yield


def _user_headers(uid: str = "u-j1"):
    return sign_identity_headers(secret=jobs_main.settings.internal_hmac_secret, user_id=uid, session_id="s1")


def test_seed_jobs_skipped_in_production(monkeypatch):
    monkeypatch.setattr(jobs_main.settings, "environment", "production")
    jobs_main._seed_initial_jobs()
    with Session(jobs_main.engine) as session:
        assert session.exec(select(JobDB)).first() is None


def test_screenshot_size_and_magic_bytes_validation():
    client = TestClient(jobs_main.app)
    headers = _user_headers()

    # Non-image payload rejected
    bad_b64 = base64.b64encode(b"#!/bin/sh\necho pwn").decode("ascii")
    r_bad = client.post(
        "/api/v1/jobs/ingest-screenshot",
        headers=headers,
        json={"image_base64": bad_b64, "extracted_text": "Backend Engineer"},
    )
    assert r_bad.status_code == 400

    # Oversized >5MB rejected
    big_b64 = base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"0" * (jobs_main.MAX_SCREENSHOT_BYTES + 100)).decode("ascii")
    r_big = client.post(
        "/api/v1/jobs/ingest-screenshot",
        headers=headers,
        json={"image_base64": big_b64, "extracted_text": "Backend Engineer"},
    )
    assert r_big.status_code == 413

    # Valid PNG accepted
    ok_b64 = base64.b64encode(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR").decode("ascii")
    r_ok = client.post(
        "/api/v1/jobs/ingest-screenshot",
        headers=headers,
        json={"image_base64": ok_b64, "extracted_text": "Backend Engineer Python"},
    )
    assert r_ok.status_code == 201


def test_jobs_pagination_and_placeholder_upsert():
    with Session(jobs_main.engine) as session:
        j1 = jobs_main._upsert_raw_job(
            session,
            {
                "title": "Data Engineer",
                "company_name": "Acme",
                "location": "Cairo",
                "raw_description": "Imported from https://example.com/1. Role: Data Engineer at Acme.",
            },
        )
        # Re-upsert with real scraped description updates placeholder
        j2 = jobs_main._upsert_raw_job(
            session,
            {
                "title": "Data Engineer",
                "company_name": "Acme",
                "location": "Cairo",
                "raw_description": "Full scraped JD: FastAPI, Kubernetes, PyTorch, 5 years experience.",
            },
        )
        assert j1.id == j2.id
        assert "Full scraped JD" in j2.raw_description

        for i in range(5):
            jobs_main._upsert_raw_job(
                session,
                {"title": f"Role {i}", "company_name": f"Co {i}", "location": "Remote", "raw_description": "Python"},
            )
        session.commit()

    client = TestClient(jobs_main.app)
    r_page = client.get("/api/v1/jobs?limit=2&offset=1", headers=_user_headers())
    assert r_page.status_code == 200
    assert len(r_page.json()) == 2


def test_processed_event_idempotency_in_jobs():
    with Session(jobs_main.engine) as session:
        assert is_event_processed(session, "job-evt-1", ProcessedEvent) is False
        mark_event_processed(session, "job-evt-1", "jobs-ingest-cg", ProcessedEvent)
        session.commit()
        assert is_event_processed(session, "job-evt-1", ProcessedEvent) is True


def test_public_explore_search_5_per_day_limit(monkeypatch):
    jobs_main._local_daily_search_counts.clear()
    monkeypatch.setattr(jobs_main.settings, "redis_url", "")
    client = TestClient(jobs_main.app)

    for i in range(5):
        r = client.post(
            "/api/v1/explore/search",
            headers={"X-Forwarded-For": "203.0.113.10"},
            json={"query": "Python"},
        )
        assert r.status_code == 200
        body = r.json()
        assert body["quota"]["used"] == i + 1
        assert body["quota"]["remaining"] == 5 - (i + 1)
        assert body["quota"]["unlimited"] is False

    r6 = client.post(
        "/api/v1/explore/search",
        headers={"X-Forwarded-For": "203.0.113.10"},
        json={"query": "Python"},
    )
    assert r6.status_code == 429


def test_auto_search_empty_profile_5_per_day_limit(monkeypatch):
    jobs_main._local_daily_search_counts.clear()
    monkeypatch.setattr(jobs_main.settings, "redis_url", "")

    async def _empty_prof(_client, _uid):
        return {"version": 1, "profile": {}}

    monkeypatch.setattr(jobs_main, "_fetch_user_profile", _empty_prof)
    client = TestClient(jobs_main.app)
    headers = _user_headers("u-noprof")

    for i in range(5):
        r = client.post("/api/v1/jobs/auto-search", headers=headers, json={"query": "ML"})
        assert r.status_code == 200
        assert r.json()["quota"]["used"] == i + 1
        assert r.json()["quota"]["unlimited"] is False

    r6 = client.post("/api/v1/jobs/auto-search", headers=headers, json={"query": "ML"})
    assert r6.status_code == 429


def test_auto_search_with_profile_is_unlimited(monkeypatch):
    jobs_main._local_daily_search_counts.clear()
    monkeypatch.setattr(jobs_main.settings, "redis_url", "")

    async def _full_prof(_client, _uid):
        return {
            "version": 1,
            "exists": True,
            "profile": {
                "personal_info": {"full_name": "Nadia Hassan"},
                "career_personas": [
                    {
                        "persona_id": "backend",
                        "target_title": "Backend Engineer",
                        "skills_and_tools": {"core_skills": ["Python", "FastAPI"]},
                    }
                ],
            },
        }

    monkeypatch.setattr(jobs_main, "_fetch_user_profile", _full_prof)
    client = TestClient(jobs_main.app)
    headers = _user_headers("u-withprof")

    for _ in range(7):
        r = client.post("/api/v1/jobs/auto-search", headers=headers, json={"query": "Python"})
        assert r.status_code == 200
        assert r.json()["quota"]["unlimited"] is True
