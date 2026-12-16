import os
import sys
import tempfile
from pathlib import Path

PIPELINE_ROOT = Path(__file__).resolve().parents[1]
if str(PIPELINE_ROOT) not in sys.path:
    sys.path.insert(0, str(PIPELINE_ROOT))

_TMP_DIR = tempfile.mkdtemp(prefix="tailored_pipeline_test_")
os.environ.setdefault("DATABASE_URL", f"sqlite:///{_TMP_DIR}/pipeline.db")
os.environ.setdefault("OTEL_ENABLED", "false")

from sqlmodel import Session, SQLModel  # noqa: E402

import app.main as pipeline_main  # noqa: E402
from tailored_kit import ProcessedEvent  # noqa: E402
from tailored_kit.outbox.model import is_event_processed, mark_event_processed  # noqa: E402


def test_pipeline_processed_event_idempotency():
    SQLModel.metadata.drop_all(pipeline_main.engine, tables=pipeline_main.PIPELINE_TABLES)
    SQLModel.metadata.create_all(pipeline_main.engine, tables=pipeline_main.PIPELINE_TABLES)

    with Session(pipeline_main.engine) as session:
        assert is_event_processed(session, "pipe-evt-1", ProcessedEvent) is False
        mark_event_processed(session, "pipe-evt-1", "pipeline-erasure-cg", ProcessedEvent)
        session.commit()
        assert is_event_processed(session, "pipe-evt-1", ProcessedEvent) is True
