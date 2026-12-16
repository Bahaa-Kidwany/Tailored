import base64
import os
import sys
import tempfile
import types
from pathlib import Path

if "boto3" not in sys.modules:
    _boto3 = types.ModuleType("boto3")
    _boto3.client = lambda *a, **kw: types.SimpleNamespace(put_object=lambda **k: None, get_object=lambda **k: None)
    sys.modules["boto3"] = _boto3
    _botocore = types.ModuleType("botocore")
    _botocore.__path__ = []
    _botocore_client = types.ModuleType("botocore.client")
    _botocore_client.Config = lambda **kw: kw
    _botocore_exc = types.ModuleType("botocore.exceptions")

    class _ClientError(Exception):
        pass

    _botocore_exc.ClientError = _ClientError
    sys.modules["botocore"] = _botocore
    sys.modules["botocore.client"] = _botocore_client
    sys.modules["botocore.exceptions"] = _botocore_exc

DOCS_ROOT = Path(__file__).resolve().parents[1]
if str(DOCS_ROOT) not in sys.path:
    sys.path.insert(0, str(DOCS_ROOT))

_TMP_DIR = tempfile.mkdtemp(prefix="tailored_docs_test_")
os.environ.setdefault("DATABASE_URL", f"sqlite:///{_TMP_DIR}/docs.db")
os.environ.setdefault("OTEL_ENABLED", "false")

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlmodel import Session, SQLModel  # noqa: E402

import app.main as docs_main  # noqa: E402
import app.outbound_email as outbound_email  # noqa: E402
from app.models import EmailConnectionDB  # noqa: E402


@pytest.fixture(autouse=True)
def _reset_db(monkeypatch):
    SQLModel.metadata.drop_all(docs_main.engine, tables=docs_main.DOCS_TABLES)
    SQLModel.metadata.create_all(docs_main.engine, tables=docs_main.DOCS_TABLES)
    monkeypatch.setattr(docs_main.settings, "cors_allow_origins", ["https://frontend.hostinger.app"])
    yield


def test_google_oauth_callback_blocks_open_redirect_and_escapes_xss(monkeypatch):
    def fake_cb(session, *, code, state):
        return "https://evil.attacker", "<script>alert(1)</script>@example.com"

    monkeypatch.setattr(docs_main, "handle_google_oauth_callback", fake_cb)
    client = TestClient(docs_main.app)
    r = client.get("/api/v1/cover-letter/email/oauth/google/callback?code=c1&state=s1")
    assert r.status_code == 200
    assert "https://evil.attacker" not in r.text
    assert "<script>alert(1)</script>" not in r.text
    assert "&lt;script&gt;alert(1)&lt;/script&gt;" in r.text
    assert '"/cover-letters?email_connected=1"' in r.text

    # Allowlisted Hostinger origin IS preserved
    monkeypatch.setattr(
        docs_main,
        "handle_google_oauth_callback",
        lambda session, *, code, state: ("https://frontend.hostinger.app", "ok@example.com"),
    )
    r_ok = client.get("/api/v1/cover-letter/email/oauth/google/callback?code=c1&state=s1")
    assert r_ok.status_code == 200
    assert "https://frontend.hostinger.app/cover-letters?email_connected=1" in r_ok.text


def test_fernet_encryption_and_prod_secret_check(monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "development")
    monkeypatch.setenv("EMAIL_ENCRYPTION_KEY", "test_key_1234567890abcdef")
    tok = outbound_email.encrypt_secret("smtp-app-password")
    assert tok.startswith("gAAAAA")  # Fernet token prefix
    assert outbound_email.decrypt_secret(tok) == "smtp-app-password"

    monkeypatch.setenv("ENVIRONMENT", "production")
    monkeypatch.setenv("EMAIL_ENCRYPTION_KEY", "tailored-local-email-secret-v1")
    with pytest.raises(ValueError, match="Production EMAIL_ENCRYPTION_KEY"):
        outbound_email.encrypt_secret("secret")


def test_attachment_size_cap_and_filename_sanitization():
    assert outbound_email.sanitize_attachment_filename("../../etc/passwd") == "passwd"
    assert outbound_email.sanitize_attachment_filename("my cv (final)!.pdf") == "my_cv__final__.pdf"

    with Session(docs_main.engine) as session:
        session.add(
            EmailConnectionDB(
                user_id="u1",
                provider="gmail",
                email_address="u1@example.com",
                smtp_host="smtp.gmail.com",
                smtp_username="u1@example.com",
                encrypted_password="enc",
                verified=True,
            )
        )
        session.commit()
        oversized = base64.b64encode(b"x" * (outbound_email.MAX_ATTACHMENT_BYTES + 100)).decode("ascii")
        with pytest.raises(ValueError, match="10 MB"):
            outbound_email.send_cover_letter_email(
                session,
                user_id="u1",
                to_email="hr@company.com",
                subject="Application",
                body_text="Hello",
                attachment_base64=oversized,
            )
