import os
import sys
import tempfile
import time
from datetime import timedelta
from pathlib import Path
from unittest.mock import AsyncMock

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from sqlmodel import Session, SQLModel, select

AUTH_SVC_ROOT = Path(__file__).resolve().parents[1]
if str(AUTH_SVC_ROOT) not in sys.path:
    sys.path.insert(0, str(AUTH_SVC_ROOT))

_TMP_DIR = tempfile.mkdtemp(prefix="tailored_auth_test_")
os.environ.setdefault("DATABASE_URL", f"sqlite:///{_TMP_DIR}/auth.db")
os.environ.setdefault("PRIVACY_VAULT_DATABASE_URL", f"sqlite:///{_TMP_DIR}/vault.db")
os.environ.setdefault("RSA_KEY_DIR", f"{_TMP_DIR}/keys")
os.environ.setdefault("OTEL_ENABLED", "false")

import app.main as auth_main  # noqa: E402
from app.models import IdentityPseudonymDB, OtpVerificationDB, UserDB, utc_now  # noqa: E402
from tailored_kit.auth.jwks_client import JWKSClient  # noqa: E402


class FakeRedis:
    def __init__(self) -> None:
        self.store: dict[str, str] = {}

    async def get(self, key: str):
        return self.store.get(key)

    async def setex(self, key: str, ttl: int, value: str):
        self.store[key] = value

    async def delete(self, *keys: str):
        for key in keys:
            self.store.pop(key, None)

    async def incr(self, key: str):
        val = int(self.store.get(key, "0")) + 1
        self.store[key] = str(val)
        return val

    async def expire(self, key: str, ttl: int):
        return True


@pytest.fixture(autouse=True)
def _reset_state(monkeypatch):
    SQLModel.metadata.drop_all(auth_main.auth_engine, tables=auth_main.AUTH_TABLES)
    SQLModel.metadata.create_all(auth_main.auth_engine, tables=auth_main.AUTH_TABLES)
    SQLModel.metadata.drop_all(auth_main.vault_engine, tables=[IdentityPseudonymDB.__table__])
    SQLModel.metadata.create_all(auth_main.vault_engine, tables=[IdentityPseudonymDB.__table__])
    auth_main._MEM_RATE_LIMITS.clear()
    auth_main._MEM_EPHEMERAL.clear()
    auth_main.app.state.redis = FakeRedis()
    auth_main.app.state.redpanda_producer = AsyncMock(is_ready=False)
    jwks_doc = auth_main.key_manager.jwks()
    auth_main.app.state.jwks_client._public_keys_by_kid = {
        k["kid"]: jwt.algorithms.RSAAlgorithm.from_jwk(k) for k in jwks_doc["keys"]
    }
    auth_main.app.state.jwks_client._fetched_at = time.time()
    monkeypatch.setattr(auth_main.settings, "environment", "development")
    yield


def _register_and_get_tokens(client: TestClient, email: str = "alice@example.com", password: str = "StrongPass123!"):
    r = client.post(
        "/api/v1/auth/register",
        json={"email": email, "password": password, "full_name": "Alice"},
    )
    assert r.status_code == 201, r.text
    return r.json()


def test_erase_account_requires_valid_password():
    client = TestClient(auth_main.app)
    tokens = _register_and_get_tokens(client, "erase@example.com", "SecretPass123!")
    headers = {"Authorization": f"Bearer {tokens['access_token']}"}

    # Omitted password must fail
    r1 = client.request("DELETE", "/api/v1/account", headers=headers, json={"confirm": "DELETE"})
    assert r1.status_code == 401

    # Wrong password must fail
    r2 = client.request("DELETE", "/api/v1/account", headers=headers, json={"confirm": "DELETE", "password": "wrong"})
    assert r2.status_code == 401

    # Valid password succeeds
    r3 = client.request(
        "DELETE", "/api/v1/account", headers=headers, json={"confirm": "DELETE", "password": "SecretPass123!"}
    )
    assert r3.status_code == 202


def test_otp_expiry_and_max_attempts_across_verify_reset_and_change_email(monkeypatch):
    monkeypatch.setattr(auth_main.settings, "require_email_verification", True)
    client = TestClient(auth_main.app)
    tokens = _register_and_get_tokens(client, "otpuser@example.com", "SecretPass123!")
    headers = {"Authorization": f"Bearer {tokens['access_token']}"}

    # 1. verify-email max attempts lockout
    for _ in range(auth_main.MAX_OTP_ATTEMPTS):
        r = client.post("/api/v1/auth/verify-email", json={"email": "otpuser@example.com", "code": "000000"})
        assert r.status_code == 401
    r_locked = client.post("/api/v1/auth/verify-email", json={"email": "otpuser@example.com", "code": "000000"})
    assert r_locked.status_code == 429

    # 2. reset-password expired OTP rejected even with valid code
    r_forgot = client.post("/api/v1/auth/forgot-password", json={"email": "otpuser@example.com"})
    assert r_forgot.status_code == 200
    reset_code = r_forgot.json()["dev_otp"]
    with Session(auth_main.auth_engine) as session:
        otp = session.exec(
            select(OtpVerificationDB).where(OtpVerificationDB.purpose == "reset_pw")
        ).first()
        otp.expires_at = utc_now() - timedelta(minutes=1)
        session.add(otp)
        session.commit()
    r_exp = client.post(
        "/api/v1/auth/reset-password",
        json={"email": "otpuser@example.com", "code": reset_code, "new_password": "NewPassword123!"},
    )
    assert r_exp.status_code == 401

    # 3. change-email expired OTP rejected
    r_ce = client.post("/api/v1/account/change-email", headers=headers, json={"new_email": "new@example.com"})
    assert r_ce.status_code == 200
    ce_code = r_ce.json()["dev_otp"]
    with Session(auth_main.auth_engine) as session:
        otp_ce = session.exec(
            select(OtpVerificationDB).where(OtpVerificationDB.purpose == "change_email")
        ).first()
        otp_ce.expires_at = utc_now() - timedelta(minutes=1)
        session.add(otp_ce)
        session.commit()
    r_ce_exp = client.post(
        "/api/v1/account/change-email",
        headers=headers,
        json={"new_email": "new@example.com", "otp_code": ce_code},
    )
    assert r_ce_exp.status_code == 401


def test_oauth_state_and_production_spoof_prevention(monkeypatch):
    client = TestClient(auth_main.app)

    # Missing/invalid state rejected even in dev
    r_no_state = client.post(
        "/api/v1/auth/oauth/google/callback",
        json={"provider_user_id": "g1", "email": "victim@example.com"},
    )
    assert r_no_state.status_code == 401

    # Valid state in dev works once, replay fails
    r_start = client.get("/api/v1/auth/oauth/google/start")
    assert r_start.status_code == 200
    state = r_start.json()["state"]
    r_ok = client.post(
        "/api/v1/auth/oauth/google/callback",
        json={"state": state, "provider_user_id": "g1", "email": "oauth@example.com"},
    )
    assert r_ok.status_code == 200
    r_replay = client.post(
        "/api/v1/auth/oauth/google/callback",
        json={"state": state, "provider_user_id": "g1", "email": "oauth@example.com"},
    )
    assert r_replay.status_code == 401

    # Production rejects unconfigured OAuth & missing code
    monkeypatch.setattr(auth_main.settings, "environment", "production")
    monkeypatch.setattr(auth_main.settings, "google_client_id", "")
    assert client.get("/api/v1/auth/oauth/google/start").status_code == 503

    monkeypatch.setattr(auth_main.settings, "google_client_id", "cid")
    r_prod_start = client.get("/api/v1/auth/oauth/google/start")
    assert r_prod_start.status_code == 200
    assert "accounts.google.com" in r_prod_start.json()["authorization_url"]
    r_prod_spoof = client.post(
        "/api/v1/auth/oauth/google/callback",
        json={"state": r_prod_start.json()["state"], "provider_user_id": "g1", "email": "victim@example.com"},
    )
    assert r_prod_spoof.status_code == 401


def test_login_rate_limiting():
    client = TestClient(auth_main.app)
    _register_and_get_tokens(client, "rl@example.com", "SecretPass123!")
    for _ in range(15):
        r = client.post("/api/v1/auth/login", json={"email": "rl@example.com", "password": "wrong"})
        assert r.status_code == 401
    r_429 = client.post("/api/v1/auth/login", json={"email": "rl@example.com", "password": "wrong"})
    assert r_429.status_code == 429


def test_stream_ticket_one_time_and_prod_rejects_query_token(monkeypatch):
    client = TestClient(auth_main.app)
    tokens = _register_and_get_tokens(client, "stream@example.com", "SecretPass123!")
    access_tok = tokens["access_token"]

    r_ticket = client.post("/api/v1/auth/stream-ticket", headers={"Authorization": f"Bearer {access_tok}"})
    assert r_ticket.status_code == 200
    ticket = r_ticket.json()["ticket"]

    # First redemption succeeds and returns signed identity headers
    r_v1 = client.get(f"/internal/verify?ticket={ticket}")
    assert r_v1.status_code == 200
    assert "X-Identity-Sig" in r_v1.headers

    # Replay of same ticket fails
    r_v2 = client.get(f"/internal/verify?ticket={ticket}")
    assert r_v2.status_code == 401

    # ?token= works in dev, rejected in production
    assert client.get(f"/internal/verify?token={access_tok}").status_code == 200
    monkeypatch.setattr(auth_main.settings, "environment", "production")
    assert client.get(f"/internal/verify?token={access_tok}").status_code == 401


@pytest.mark.asyncio
async def test_jwks_rotation_and_issuer_audience_interconnection():
    client = TestClient(auth_main.app)
    tokens = _register_and_get_tokens(client, "jwks@example.com", "SecretPass123!")
    access_tok = tokens["access_token"]

    # Add a previous rotated public key and ensure JWKS exposes both
    old_priv = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    auth_main.key_manager.add_previous_public_key("tailored-rs256-v0", old_priv.public_key())
    jwks_doc = client.get("/.well-known/jwks.json").json()
    kids = {k["kid"] for k in jwks_doc["keys"]}
    assert {auth_main.key_manager.kid, "tailored-rs256-v0"}.issubset(kids)

    # Interconnected with Step 1 JWKSClient: matching iss/aud succeeds, wrong fails
    jwks_client = JWKSClient(
        "http://auth-service:8001/.well-known/jwks.json",
        expected_issuer="tailored-auth",
        expected_audience="tailored-api",
    )
    jwks_client._public_keys_by_kid = {
        k["kid"]: jwt.algorithms.RSAAlgorithm.from_jwk(k) for k in jwks_doc["keys"]
    }
    jwks_client._fetched_at = time.time()
    claims = await jwks_client.verify_token(access_tok)
    assert claims["iss"] == "tailored-auth"
    assert claims["aud"] == "tailored-api"

    wrong_aud_client = JWKSClient(
        "http://auth-service:8001/.well-known/jwks.json",
        expected_issuer="tailored-auth",
        expected_audience="other-api",
    )
    wrong_aud_client._public_keys_by_kid = jwks_client._public_keys_by_kid
    wrong_aud_client._fetched_at = time.time()
    with pytest.raises(jwt.InvalidAudienceError):
        await wrong_aud_client.verify_token(access_tok)
