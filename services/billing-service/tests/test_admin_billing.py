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
    _botocore_cfg = types.ModuleType("botocore.config")
    _botocore_cfg.Config = lambda **kw: kw
    _botocore_exc = types.ModuleType("botocore.exceptions")
    _botocore_exc.ClientError = Exception
    sys.modules["botocore"] = _botocore
    sys.modules["botocore.client"] = _botocore_client
    sys.modules["botocore.config"] = _botocore_cfg
    sys.modules["botocore.exceptions"] = _botocore_exc

import pytest
from fastapi.testclient import TestClient
from sqlmodel import SQLModel, Session, select

BILLING_SVC_ROOT = Path(__file__).resolve().parents[1]
if str(BILLING_SVC_ROOT) not in sys.path:
    sys.path.insert(0, str(BILLING_SVC_ROOT))

_TMP_DIR = tempfile.mkdtemp(prefix="tailored_billing_admin_test_")
os.environ.setdefault("DATABASE_URL", f"sqlite:///{_TMP_DIR}/billing.db")
os.environ.setdefault("OTEL_ENABLED", "false")

import app.main as billing_main  # noqa: E402
from app.models import CreditLedgerEntryDB  # noqa: E402
from tailored_kit.auth.jwks_client import sign_identity_headers  # noqa: E402


@pytest.fixture(autouse=True)
def _reset_db(monkeypatch):
    SQLModel.metadata.drop_all(billing_main.engine, tables=billing_main.BILLING_TABLES)
    SQLModel.metadata.create_all(billing_main.engine, tables=billing_main.BILLING_TABLES)
    billing_main._seed_packs()
    monkeypatch.setattr(billing_main.settings, "environment", "development")
    yield


def _admin_headers():
    return sign_identity_headers(
        secret=billing_main.settings.internal_hmac_secret,
        user_id="admin-1",
        session_id="s-admin",
        role="admin",
    )


def _user_headers():
    return sign_identity_headers(
        secret=billing_main.settings.internal_hmac_secret,
        user_id="u-1",
        session_id="s-user",
        role="user",
    )


def test_admin_billing_requires_admin():
    client = TestClient(billing_main.app)
    assert client.get("/api/v1/admin/billing/wallets", headers=_user_headers()).status_code == 403
    assert (
        client.put(
            "/api/v1/admin/billing/users/u-1/plan",
            headers=_user_headers(),
            json={"plan_tier": "hunter", "set_credits": 25},
        ).status_code
        == 403
    )


def test_admin_update_plan_and_credits_writes_ledger():
    client = TestClient(billing_main.app)
    r = client.put(
        "/api/v1/admin/billing/users/u-1/plan",
        headers=_admin_headers(),
        json={"plan_tier": "hunter", "set_credits": 25, "reason": "Manual upgrade"},
    )
    assert r.status_code == 200
    body = r.json()
    assert body["plan_tier"] == "hunter"
    assert body["available_credits"] == 25

    with Session(billing_main.engine) as session:
        entries = session.exec(
            select(CreditLedgerEntryDB).where(CreditLedgerEntryDB.user_id == "u-1")
        ).all()
        assert len(entries) == 1
        assert entries[0].entry_type == "admin_adjustment"
        assert entries[0].delta == 25
        assert entries[0].balance_after == 25
