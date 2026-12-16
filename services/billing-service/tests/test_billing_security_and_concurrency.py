import hashlib
import hmac
import json
import os
import sys
import tempfile
import time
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
from sqlmodel import SQLModel, Session

BILLING_SVC_ROOT = Path(__file__).resolve().parents[1]
if str(BILLING_SVC_ROOT) not in sys.path:
    sys.path.insert(0, str(BILLING_SVC_ROOT))

_TMP_DIR = tempfile.mkdtemp(prefix="tailored_billing_test_")
os.environ.setdefault("DATABASE_URL", f"sqlite:///{_TMP_DIR}/billing.db")
os.environ.setdefault("OTEL_ENABLED", "false")

import app.main as billing_main  # noqa: E402
from tailored_kit.auth.jwks_client import sign_identity_headers  # noqa: E402
from tailored_kit.http_client.internal import InternalHttpClient  # noqa: E402


@pytest.fixture(autouse=True)
def _reset_db(monkeypatch):
    SQLModel.metadata.drop_all(billing_main.engine, tables=billing_main.BILLING_TABLES)
    SQLModel.metadata.create_all(billing_main.engine, tables=billing_main.BILLING_TABLES)
    billing_main._seed_packs()
    monkeypatch.setattr(billing_main.settings, "environment", "development")
    monkeypatch.setattr(billing_main.settings, "stripe_webhook_secret", "whsec_test_1234567890")
    monkeypatch.setattr(billing_main.settings, "paymob_hmac_secret", "paymob_secret_1234567890")
    monkeypatch.setattr(billing_main.settings, "stripe_api_key", "")
    monkeypatch.setattr(billing_main.settings, "paymob_api_key", "")
    yield


def _user_headers(user_id: str = "u-1"):
    return sign_identity_headers(
        secret=billing_main.settings.internal_hmac_secret,
        user_id=user_id,
        session_id="s-1",
    )


def _internal_headers():
    return InternalHttpClient(
        caller_service="documents-service",
        hmac_secret=billing_main.settings.internal_hmac_secret,
    )._build_headers()


def _stripe_sig(raw_body: bytes, secret: str, ts: int | None = None) -> str:
    t = str(ts if ts is not None else int(time.time()))
    v1 = hmac.new(secret.encode(), f"{t}.".encode() + raw_body, hashlib.sha256).hexdigest()
    return f"t={t},v1={v1}"


def test_checkout_prod_fails_503_when_unconfigured_and_succeeds_in_dev(monkeypatch):
    client = TestClient(billing_main.app)
    r_dev = client.post(
        "/api/v1/credits/checkout",
        headers=_user_headers(),
        json={"pack_id": "starter", "currency": "USD", "provider": "stripe", "idempotency_key": "ck-1"},
    )
    assert r_dev.status_code == 201
    assert "checkout.tailored.app" in r_dev.json()["checkout_url"]

    monkeypatch.setattr(billing_main.settings, "environment", "production")
    r_prod = client.post(
        "/api/v1/credits/checkout",
        headers=_user_headers(),
        json={"pack_id": "starter", "currency": "USD", "provider": "stripe", "idempotency_key": "ck-2"},
    )
    assert r_prod.status_code == 503


def test_stripe_webhook_signature_variants_and_idempotent_settlement(monkeypatch):
    client = TestClient(billing_main.app)
    r_ck = client.post(
        "/api/v1/credits/checkout",
        headers=_user_headers("u-stripe"),
        json={"pack_id": "starter", "currency": "USD", "provider": "stripe", "idempotency_key": "ck-stripe-1"},
    )
    assert r_ck.status_code == 201
    prov_id = r_ck.json()["provider_order_id"]

    monkeypatch.setattr(billing_main.settings, "environment", "production")

    # Missing signature -> 401
    payload = {
        "type": "checkout.session.completed",
        "data": {"object": {"id": "cs_1", "client_reference_id": prov_id, "payment_status": "paid"}},
    }
    raw = json.dumps(payload).encode()
    assert client.post("/api/v1/webhooks/stripe", content=raw).status_code == 401

    # Expired timestamp -> 401
    expired_sig = _stripe_sig(raw, "whsec_test_1234567890", ts=int(time.time()) - 600)
    assert client.post("/api/v1/webhooks/stripe", content=raw, headers={"Stripe-Signature": expired_sig}).status_code == 401

    # Wrong signature -> 401
    assert client.post("/api/v1/webhooks/stripe", content=raw, headers={"Stripe-Signature": "t=123,v1=bad"}).status_code == 401

    # Invalid JSON -> 400
    bad_raw = b"{not-json"
    assert (
        client.post(
            "/api/v1/webhooks/stripe",
            content=bad_raw,
            headers={"Stripe-Signature": _stripe_sig(bad_raw, "whsec_test_1234567890")},
        ).status_code
        == 400
    )

    # Non-paid status ignored
    unpaid_raw = json.dumps(
        {
            "type": "checkout.session.completed",
            "data": {"object": {"client_reference_id": prov_id, "payment_status": "unpaid"}},
        }
    ).encode()
    r_unpaid = client.post(
        "/api/v1/webhooks/stripe",
        content=unpaid_raw,
        headers={"Stripe-Signature": _stripe_sig(unpaid_raw, "whsec_test_1234567890")},
    )
    assert r_unpaid.status_code == 200
    assert r_unpaid.json()["ignored"] is True

    # Valid paid webhook settles once; duplicate webhook does not double-grant credits
    sig = _stripe_sig(raw, "whsec_test_1234567890")
    r1 = client.post("/api/v1/webhooks/stripe", content=raw, headers={"Stripe-Signature": sig})
    assert r1.status_code == 200
    assert r1.json()["available_credits"] == 5

    r2 = client.post("/api/v1/webhooks/stripe", content=raw, headers={"Stripe-Signature": sig})
    assert r2.status_code == 200
    assert r2.json()["available_credits"] == 5


def test_paymob_webhook_hmac_and_hold_commit_refund_conservation():
    client = TestClient(billing_main.app)
    r_ck = client.post(
        "/api/v1/credits/checkout",
        headers=_user_headers("u-pm"),
        json={"pack_id": "starter", "currency": "EGP", "provider": "paymob", "idempotency_key": "ck-pm-1"},
    )
    assert r_ck.status_code == 201
    prov_id = r_ck.json()["provider_order_id"]

    pm_raw = json.dumps({"provider_order_id": prov_id, "success": True}).encode()
    assert client.post("/api/v1/webhooks/paymob", content=pm_raw, headers={"X-Paymob-Hmac": "bad"}).status_code == 401

    pm_hmac = hmac.new(b"paymob_secret_1234567890", pm_raw, hashlib.sha512).hexdigest()
    r_settle = client.post("/api/v1/webhooks/paymob", content=pm_raw, headers={"X-Paymob-Hmac": pm_hmac})
    assert r_settle.status_code == 200
    assert r_settle.json()["available_credits"] == 5

    # Hold 2 credits using Step 1 timestamped internal HMAC
    r_hold = client.post(
        "/internal/credits/hold",
        headers=_internal_headers(),
        json={"user_id": "u-pm", "amount": 2, "reason": "cv_fit", "doc_id": "d1", "idempotency_key": "h-1"},
    )
    assert r_hold.status_code == 201
    assert r_hold.json()["available_credits"] == 3
    hold_id = r_hold.json()["hold_id"]

    # Commit once -> available stays 3, held becomes 0; second commit returns 404/no double-deduct
    r_commit = client.post("/internal/credits/commit", headers=_internal_headers(), json={"hold_id": hold_id})
    assert r_commit.status_code == 200
    assert r_commit.json()["available_credits"] == 3

    r_refund_after_commit = client.post("/internal/credits/refund", headers=_internal_headers(), json={"hold_id": hold_id})
    assert r_refund_after_commit.status_code == 404
