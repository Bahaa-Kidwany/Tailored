import os
import sys
import tempfile
from pathlib import Path

PROFILE_ROOT = Path(__file__).resolve().parents[1]
if str(PROFILE_ROOT) not in sys.path:
    sys.path.insert(0, str(PROFILE_ROOT))

_TMP_DIR = tempfile.mkdtemp(prefix="tailored_profile_test_")
os.environ.setdefault("DATABASE_URL", f"sqlite:///{_TMP_DIR}/profile.db")
os.environ.setdefault("OTEL_ENABLED", "false")

from fastapi.testclient import TestClient  # noqa: E402
from sqlmodel import SQLModel  # noqa: E402

import app.latex_template as latex_template  # noqa: E402
import app.main as profile_main  # noqa: E402
from tailored_kit.auth.jwks_client import sign_identity_headers  # noqa: E402


def test_parse_latex_requires_authentication():
    SQLModel.metadata.create_all(profile_main.engine, tables=profile_main.PROFILE_TABLES)
    client = TestClient(profile_main.app)

    r_unauth = client.post(
        "/api/v1/profiles/parse-latex",
        json={"latex_content": r"\documentclass{article}\begin{document}Alice\end{document}"},
    )
    assert r_unauth.status_code == 401

    headers = sign_identity_headers(
        secret=profile_main.settings.internal_hmac_secret,
        user_id="u-prof-1",
        session_id="s-1",
    )
    r_auth = client.post(
        "/api/v1/profiles/parse-latex",
        headers=headers,
        json={"latex_content": r"\documentclass{article}\begin{document}Alice\end{document}"},
    )
    assert r_auth.status_code == 200
    assert r_auth.json()["success"] is True


def test_no_hardcoded_company_defaults_in_latex_template():
    assert latex_template._infer_default_role_intro("Angelsta", "Engineer") is None
    assert latex_template._infer_default_role_intro("Multiples", "Data") is None
    assert latex_template._infer_default_stack_for_bullet("financial model automation pipeline", "X") is None
