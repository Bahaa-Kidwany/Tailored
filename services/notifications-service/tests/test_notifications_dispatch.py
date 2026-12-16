import os
import sys
import tempfile
from pathlib import Path
from unittest.mock import AsyncMock

NOTIF_ROOT = Path(__file__).resolve().parents[1]
if str(NOTIF_ROOT) not in sys.path:
    sys.path.insert(0, str(NOTIF_ROOT))

_TMP_DIR = tempfile.mkdtemp(prefix="tailored_notif_test_")
os.environ.setdefault("DATABASE_URL", f"sqlite:///{_TMP_DIR}/notif.db")
os.environ.setdefault("OTEL_ENABLED", "false")

import pytest  # noqa: E402
from sqlmodel import SQLModel  # noqa: E402

import app.main as notif_main  # noqa: E402


@pytest.mark.asyncio
async def test_create_and_push_notif_passes_recipient_email(monkeypatch):
    SQLModel.metadata.drop_all(notif_main.engine, tables=notif_main.NOTIF_TABLES)
    SQLModel.metadata.create_all(notif_main.engine, tables=notif_main.NOTIF_TABLES)

    captured = {}

    def fake_send(subject, body, to_addr):
        captured["to_addr"] = to_addr
        return "sent_smtp" if to_addr else "logged_local"

    monkeypatch.setattr(notif_main, "_send_notif_email_sync", fake_send)
    fake_redis = AsyncMock()
    res = await notif_main._create_and_push_notif(
        fake_redis,
        user_id="u-n1",
        category="match",
        title="New Match",
        subtitle="Backend Engineer",
        action_label="View",
        target_path="/jobs/1",
        recipient_email="user@example.com",
    )
    assert res is not None
    assert captured["to_addr"] == "user@example.com"
    fake_redis.publish.assert_awaited_once()
