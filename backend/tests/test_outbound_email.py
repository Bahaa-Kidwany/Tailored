import base64
import smtplib
import sys
from pathlib import Path
from unittest.mock import MagicMock

import pytest
from sqlmodel import Session, SQLModel, create_engine, select

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.models.document import GeneratedDocumentDB  # noqa: E402
from app.models.email_connection import EmailConnectionDB, SentEmailLogDB  # noqa: E402
from app.models.profile import UserProfileDB  # noqa: F401, E402
from app.services import outbound_email_service as email_svc  # noqa: E402


@pytest.fixture()
def session():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False})
    SQLModel.metadata.create_all(engine)
    with Session(engine) as sess:
        yield sess


def test_connect_email_verifies_live_and_encrypts_password(session, monkeypatch):
    fake_smtp = MagicMock()
    monkeypatch.setattr(smtplib, "SMTP", MagicMock(return_value=fake_smtp))

    status = email_svc.connect_email(
        session,
        email_address="mostafa@gmail.com",
        password="abcd efgh ijkl mnop",
        provider="gmail",
        display_name="Mostafa",
    )

    assert status["connected"] is True
    assert status["verified"] is True
    assert status["email_address"] == "mostafa@gmail.com"
    assert status["provider"] == "gmail"
    assert "encrypted_password" not in status
    assert "password" not in status

    fake_smtp.starttls.assert_called_once()
    fake_smtp.login.assert_called_once_with("mostafa@gmail.com", "abcd efgh ijkl mnop")
    fake_smtp.noop.assert_called_once()

    row = session.exec(select(EmailConnectionDB)).first()
    assert row is not None
    assert row.encrypted_password != "abcd efgh ijkl mnop"
    assert email_svc.decrypt_secret(row.encrypted_password) == "abcd efgh ijkl mnop"


def test_connect_email_rejects_invalid_credentials_and_does_not_persist(session, monkeypatch):
    fake_smtp = MagicMock()
    fake_smtp.login.side_effect = smtplib.SMTPAuthenticationError(535, b"Username and Password not accepted")
    monkeypatch.setattr(smtplib, "SMTP", MagicMock(return_value=fake_smtp))

    with pytest.raises(ValueError, match="App Password"):
        email_svc.connect_email(
            session,
            email_address="mostafa@gmail.com",
            password="wrong-password",
            provider="gmail",
        )

    assert session.exec(select(EmailConnectionDB)).first() is None


def test_verify_saved_connection_marks_unverified_when_login_fails(session, monkeypatch):
    fake_smtp = MagicMock()
    monkeypatch.setattr(smtplib, "SMTP", MagicMock(return_value=fake_smtp))

    email_svc.connect_email(
        session,
        email_address="mostafa@gmail.com",
        password="valid-app-password",
        provider="gmail",
    )

    fake_smtp.login.side_effect = smtplib.SMTPAuthenticationError(535, b"Revoked")
    with pytest.raises(ValueError, match="Gmail rejected login"):
        email_svc.verify_saved_connection(session)

    status = email_svc.get_connection_status(session)
    assert status["connected"] is True
    assert status["verified"] is False
    assert status["last_error"] is not None


def test_send_cover_letter_email_dispatches_mime_with_pdf_attachment(session, monkeypatch, tmp_path):
    fake_smtp = MagicMock()
    monkeypatch.setattr(smtplib, "SMTP", MagicMock(return_value=fake_smtp))

    email_svc.connect_email(
        session,
        email_address="mostafa@gmail.com",
        password="valid-app-password",
        provider="gmail",
        display_name="Mostafa",
    )

    pdf_file = tmp_path / "Tailored_CV.pdf"
    pdf_file.write_bytes(b"%PDF-1.4\n%fake-pdf\n")
    session.add(
        GeneratedDocumentDB(
            doc_id="doc_cv_99",
            doc_type="tailored_cv",
            generated_pdf_path=str(pdf_file),
        )
    )
    session.commit()

    result = email_svc.send_cover_letter_email(
        session,
        to_email="recruiter@acme.io",
        subject="Application for ML Engineer",
        body_text="Hello team, please find my tailored CV attached.",
        cc_self=True,
        cv_doc_id="doc_cv_99",
        cover_letter_doc_id="cl_1",
    )

    assert result["ok"] is True
    assert result["from_email"] == "mostafa@gmail.com"
    assert result["to_email"] == "recruiter@acme.io"
    assert result["cc_email"] == "mostafa@gmail.com"
    assert result["attachment_name"] == "Tailored_CV.pdf"
    assert result["message_id"]

    sent_msg = fake_smtp.send_message.call_args[0][0]
    assert sent_msg["To"] == "recruiter@acme.io"
    assert sent_msg["Cc"] == "mostafa@gmail.com"
    assert sent_msg["Subject"] == "Application for ML Engineer"
    attachments = list(sent_msg.iter_attachments())
    assert len(attachments) == 1
    assert attachments[0].get_filename() == "Tailored_CV.pdf"
    assert attachments[0].get_payload(decode=True) == b"%PDF-1.4\n%fake-pdf\n"

    log = session.exec(select(SentEmailLogDB)).first()
    assert log is not None
    assert log.status == "sent"
    assert log.attachment_name == "Tailored_CV.pdf"


def test_send_cover_letter_email_requires_verified_connection(session):
    with pytest.raises(ValueError, match="No verified email account is connected"):
        email_svc.send_cover_letter_email(
            session,
            to_email="recruiter@acme.io",
            subject="Hello",
            body_text="Body",
            attachment_base64=base64.b64encode(b"%PDF").decode("ascii"),
        )
