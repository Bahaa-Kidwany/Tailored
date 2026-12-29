import os
import sys
import tempfile
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, SQLModel

AUTH_SVC_ROOT = Path(__file__).resolve().parents[1]
if str(AUTH_SVC_ROOT) not in sys.path:
    sys.path.insert(0, str(AUTH_SVC_ROOT))

_TMP_DIR = tempfile.mkdtemp(prefix="tailored_auth_admin_test_")
os.environ.setdefault("DATABASE_URL", f"sqlite:///{_TMP_DIR}/auth.db")
os.environ.setdefault("PRIVACY_VAULT_DATABASE_URL", f"sqlite:///{_TMP_DIR}/vault.db")
os.environ.setdefault("RSA_KEY_DIR", f"{_TMP_DIR}/keys")
os.environ.setdefault("OTEL_ENABLED", "false")

import app.main as auth_main  # noqa: E402
from app.models import IdentityPseudonymDB, UserDB  # noqa: E402
from tailored_kit.auth.jwks_client import sign_identity_headers  # noqa: E402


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
    SQLModel.metadata.drop_all(auth_main.vault_engine, tables=[IdentityPseudonymDB.__table__])
    auth_main._init_databases()
    auth_main.app.state.redis = FakeRedis()
    auth_main.app.state.redpanda_producer = AsyncMock(is_ready=False)
    yield


def _admin_headers(uid: str = "admin-1"):
    return sign_identity_headers(
        secret=auth_main.settings.internal_hmac_secret,
        user_id=uid,
        session_id="s-admin",
        role="admin",
    )


def _user_headers(uid: str = "user-1"):
    return sign_identity_headers(
        secret=auth_main.settings.internal_hmac_secret,
        user_id=uid,
        session_id="s-user",
        role="user",
    )


def test_admin_endpoints_reject_non_admin():
    client = TestClient(auth_main.app)
    r = client.get("/api/v1/admin/users", headers=_user_headers())
    assert r.status_code == 403
    r2 = client.post(
        "/api/v1/admin/users",
        headers=_user_headers(),
        json={"email": "x@example.com", "password": "Password123!"},
    )
    assert r2.status_code == 403


def test_admin_create_list_update_delete_and_block_services():
    with Session(auth_main.auth_engine) as session:
        session.add(UserDB(id="admin-1", email="admin@tailored.test", full_name="Admin", role="admin", email_verified=True))
        session.commit()

    client = TestClient(auth_main.app)

    # Create user
    r_create = client.post(
        "/api/v1/admin/users",
        headers=_admin_headers(),
        json={
            "email": "alice@example.com",
            "full_name": "Alice",
            "password": "Password123!",
            "role": "user",
            "email_verified": True,
        },
    )
    assert r_create.status_code == 201
    alice = r_create.json()
    alice_id = alice["id"]

    # List users
    r_list = client.get("/api/v1/admin/users?q=alice", headers=_admin_headers())
    assert r_list.status_code == 200
    assert r_list.json()["total"] == 1

    # Block cv_studio for Alice
    r_block = client.put(
        f"/api/v1/admin/users/{alice_id}/blocked-services",
        headers=_admin_headers(),
        json={"blocked_services": ["cv_studio", "invalid_key"]},
    )
    assert r_block.status_code == 200
    assert r_block.json()["blocked_services"] == ["cv_studio"]

    # Login as Alice and verify forward-auth blocks /api/v1/cv-fit but allows /api/v1/jobs
    r_login = client.post(
        "/api/v1/auth/login",
        json={"email": "alice@example.com", "password": "Password123!"},
    )
    assert r_login.status_code == 200
    token = r_login.json()["access_token"]

    r_blocked_uri = client.get(
        "/internal/verify",
        headers={"Authorization": f"Bearer {token}", "X-Forwarded-Uri": "/api/v1/cv-fit/123"},
    )
    assert r_blocked_uri.status_code == 403

    r_allowed_uri = client.get(
        "/internal/verify",
        headers={"Authorization": f"Bearer {token}", "X-Forwarded-Uri": "/api/v1/jobs"},
    )
    assert r_allowed_uri.status_code == 200

    # Admin cannot delete themselves
    r_self_del = client.delete("/api/v1/admin/users/admin-1", headers=_admin_headers("admin-1"))
    assert r_self_del.status_code == 400

    # Admin can delete Alice
    r_del = client.delete(f"/api/v1/admin/users/{alice_id}", headers=_admin_headers("admin-1"))
    assert r_del.status_code == 200
    assert r_del.json()["deleted"] is True
