from __future__ import annotations

import base64
import hashlib
import hmac
import logging
import os
import smtplib
import ssl
from datetime import datetime, timezone
from email.message import EmailMessage
from email.utils import formataddr, make_msgid
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from sqlmodel import Session, select

from app.models.document import GeneratedDocumentDB
from app.models.email_connection import EmailConnectionDB, SentEmailLogDB

logger = logging.getLogger(__name__)

PROVIDER_PRESETS: Dict[str, Tuple[str, int, bool]] = {
    "gmail": ("smtp.gmail.com", 587, True),
    "outlook": ("smtp.office365.com", 587, True),
    "yahoo": ("smtp.mail.yahoo.com", 587, True),
    "icloud": ("smtp.mail.me.com", 587, True),
}


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _secret_key() -> bytes:
    raw = os.getenv("EMAIL_CREDENTIAL_SECRET") or os.getenv("SECRET_KEY") or "tailored-local-email-secret-v1"
    return hashlib.sha256(raw.encode("utf-8")).digest()


def _keystream(key: bytes, nonce: bytes, length: int) -> bytes:
    out = bytearray()
    counter = 0
    while len(out) < length:
        block = hmac.new(key, nonce + counter.to_bytes(4, "big"), hashlib.sha256).digest()
        out.extend(block)
        counter += 1
    return bytes(out[:length])


def encrypt_secret(plain: str) -> str:
    key = _secret_key()
    nonce = os.urandom(16)
    data = plain.encode("utf-8")
    stream = _keystream(key, nonce, len(data))
    cipher = bytes(a ^ b for a, b in zip(data, stream))
    tag = hmac.new(key, nonce + cipher, hashlib.sha256).digest()
    return base64.urlsafe_b64encode(nonce + tag + cipher).decode("ascii")


def decrypt_secret(token: str) -> str:
    key = _secret_key()
    raw = base64.urlsafe_b64decode(token.encode("ascii"))
    if len(raw) < 48:
        raise ValueError("Corrupted encrypted email credential.")
    nonce, tag, cipher = raw[:16], raw[16:48], raw[48:]
    expected = hmac.new(key, nonce + cipher, hashlib.sha256).digest()
    if not hmac.compare_digest(tag, expected):
        raise ValueError("Unable to decrypt stored email credential.")
    stream = _keystream(key, nonce, len(cipher))
    plain = bytes(a ^ b for a, b in zip(cipher, stream))
    return plain.decode("utf-8")


def resolve_smtp_settings(
    provider: str,
    smtp_host: Optional[str] = None,
    smtp_port: Optional[int] = None,
    use_tls: Optional[bool] = None,
) -> Tuple[str, int, bool]:
    prov = (provider or "gmail").strip().lower()
    if prov in PROVIDER_PRESETS and not (smtp_host and smtp_host.strip()):
        return PROVIDER_PRESETS[prov]
    default_host, default_port, default_tls = PROVIDER_PRESETS.get(prov, ("", 587, True))
    host = (smtp_host or default_host).strip()
    port = int(smtp_port or default_port or 587)
    tls = default_tls if use_tls is None else bool(use_tls)
    if not host:
        raise ValueError("SMTP host is required for custom email providers.")
    return host, port, tls


def _format_smtp_error(exc: Exception, provider: str) -> str:
    prov = (provider or "custom").lower()
    if isinstance(exc, smtplib.SMTPAuthenticationError):
        if prov == "gmail":
            return (
                "Gmail rejected login. Enable 2-Step Verification on your Google account and "
                "use a 16-character Google App Password (not your regular Gmail password)."
            )
        if prov == "outlook":
            return "Outlook/Microsoft 365 rejected login. Check SMTP AUTH is enabled and use an App Password if MFA is on."
        return "SMTP authentication failed. Double-check your email address and App Password."
    return f"SMTP error: {exc}"


def _open_smtp(host: str, port: int, use_tls: bool, username: str, password: str, provider: str = "custom", timeout: int = 15):
    try:
        context = ssl.create_default_context()
        if port == 465:
            smtp = smtplib.SMTP_SSL(host, port, timeout=timeout, context=context)
            smtp.ehlo()
        else:
            smtp = smtplib.SMTP(host, port, timeout=timeout)
            smtp.ehlo()
            if use_tls:
                smtp.starttls(context=context)
                smtp.ehlo()
        smtp.login(username, password)
        return smtp
    except Exception as exc:
        raise ValueError(_format_smtp_error(exc, provider)) from exc


def verify_smtp_credentials(
    host: str,
    port: int,
    use_tls: bool,
    username: str,
    password: str,
    provider: str = "custom",
) -> None:
    smtp = _open_smtp(host, port, use_tls, username, password, provider=provider)
    try:
        smtp.noop()
    finally:
        try:
            smtp.quit()
        except Exception:
            pass


def send_smtp_email(
    *,
    host: str,
    port: int,
    use_tls: bool,
    username: str,
    password: str,
    provider: str,
    from_email: str,
    display_name: str,
    to_email: str,
    subject: str,
    body_text: str,
    cc_email: Optional[str] = None,
    attachment_bytes: Optional[bytes] = None,
    attachment_filename: Optional[str] = None,
) -> str:
    msg = EmailMessage()
    msg["From"] = formataddr((display_name.strip(), from_email)) if display_name.strip() else from_email
    msg["To"] = to_email
    if cc_email and cc_email.strip() and cc_email.strip().lower() != to_email.strip().lower():
        msg["Cc"] = cc_email.strip()
    msg["Subject"] = subject
    msg_id = make_msgid(domain=from_email.split("@")[-1] if "@" in from_email else None)
    msg["Message-ID"] = msg_id
    msg.set_content(body_text or "")

    if attachment_bytes and attachment_filename:
        msg.add_attachment(
            attachment_bytes,
            maintype="application",
            subtype="pdf",
            filename=attachment_filename,
        )

    smtp = _open_smtp(host, port, use_tls, username, password, provider=provider)
    try:
        smtp.send_message(msg)
    finally:
        try:
            smtp.quit()
        except Exception:
            pass
    return msg_id


def _log_to_dict(row: SentEmailLogDB) -> Dict[str, Any]:
    return {
        "id": row.id,
        "from_email": row.from_email,
        "to_email": row.to_email,
        "cc_email": row.cc_email,
        "subject": row.subject,
        "attachment_name": row.attachment_name,
        "provider_message_id": row.provider_message_id,
        "status": row.status,
        "error_message": row.error_message,
        "sent_at": row.sent_at.isoformat() if row.sent_at else None,
    }


def get_connection_status(session: Session, user_key: str = "default") -> Dict[str, Any]:
    conn = session.exec(select(EmailConnectionDB).where(EmailConnectionDB.user_key == user_key)).first()
    logs: List[SentEmailLogDB] = list(
        session.exec(
            select(SentEmailLogDB)
            .where(SentEmailLogDB.user_key == user_key)
            .order_by(SentEmailLogDB.id.desc())
            .limit(10)
        ).all()
    )
    if not conn:
        return {
            "connected": False,
            "verified": False,
            "email_address": None,
            "display_name": "",
            "provider": None,
            "smtp_host": None,
            "smtp_port": None,
            "use_tls": True,
            "last_verified_at": None,
            "last_error": None,
            "recent_sent": [_log_to_dict(l) for l in logs],
        }
    return {
        "connected": True,
        "verified": bool(conn.verified),
        "email_address": conn.email_address,
        "display_name": conn.display_name,
        "provider": conn.provider,
        "smtp_host": conn.smtp_host,
        "smtp_port": conn.smtp_port,
        "use_tls": bool(conn.use_tls),
        "last_verified_at": conn.last_verified_at.isoformat() if conn.last_verified_at else None,
        "last_error": conn.last_error,
        "recent_sent": [_log_to_dict(l) for l in logs],
    }


def connect_email(
    session: Session,
    *,
    email_address: str,
    password: str,
    provider: str = "gmail",
    display_name: str = "",
    smtp_host: Optional[str] = None,
    smtp_port: Optional[int] = None,
    use_tls: Optional[bool] = None,
    smtp_username: Optional[str] = None,
    user_key: str = "default",
) -> Dict[str, Any]:
    clean_email = (email_address or "").strip()
    if "@" not in clean_email:
        raise ValueError("Enter a valid email address.")
    if not password or not password.strip():
        raise ValueError("Password or App Password is required.")

    host, port, tls = resolve_smtp_settings(provider, smtp_host, smtp_port, use_tls)
    username = (smtp_username or clean_email).strip()

    # Live SMTP verification BEFORE persisting as connected.
    verify_smtp_credentials(host, port, tls, username, password, provider=provider)

    now = _utc_now()
    conn = session.exec(select(EmailConnectionDB).where(EmailConnectionDB.user_key == user_key)).first()
    if not conn:
        conn = EmailConnectionDB(
            user_key=user_key,
            email_address=clean_email,
            display_name=(display_name or "").strip(),
            provider=(provider or "gmail").strip().lower(),
            smtp_host=host,
            smtp_port=port,
            use_tls=tls,
            smtp_username=username,
            encrypted_password=encrypt_secret(password),
            verified=True,
            last_verified_at=now,
            last_error=None,
            created_at=now,
            updated_at=now,
        )
        session.add(conn)
    else:
        conn.email_address = clean_email
        conn.display_name = (display_name or "").strip()
        conn.provider = (provider or "gmail").strip().lower()
        conn.smtp_host = host
        conn.smtp_port = port
        conn.use_tls = tls
        conn.smtp_username = username
        conn.encrypted_password = encrypt_secret(password)
        conn.verified = True
        conn.last_verified_at = now
        conn.last_error = None
        conn.updated_at = now
        session.add(conn)

    session.commit()
    return get_connection_status(session, user_key=user_key)


def verify_saved_connection(session: Session, user_key: str = "default") -> Dict[str, Any]:
    conn = session.exec(select(EmailConnectionDB).where(EmailConnectionDB.user_key == user_key)).first()
    if not conn:
        raise ValueError("No email account is connected yet.")
    now = _utc_now()
    try:
        password = decrypt_secret(conn.encrypted_password)
        verify_smtp_credentials(
            conn.smtp_host,
            conn.smtp_port,
            conn.use_tls,
            conn.smtp_username,
            password,
            provider=conn.provider,
        )
        conn.verified = True
        conn.last_verified_at = now
        conn.last_error = None
        conn.updated_at = now
        session.add(conn)
        session.commit()
    except Exception as exc:
        conn.verified = False
        conn.last_error = str(exc)
        conn.updated_at = now
        session.add(conn)
        session.commit()
        raise ValueError(str(exc)) from exc
    return get_connection_status(session, user_key=user_key)


def send_test_email(session: Session, user_key: str = "default") -> Dict[str, Any]:
    conn = session.exec(select(EmailConnectionDB).where(EmailConnectionDB.user_key == user_key)).first()
    if not conn:
        raise ValueError("No email account is connected yet.")
    password = decrypt_secret(conn.encrypted_password)
    subject = "Tailored — Outbound Email Connection Verified"
    body = (
        f"Hi {conn.display_name or conn.email_address},\n\n"
        f"This test email confirms that your {conn.provider.upper()} mailbox ({conn.email_address}) "
        "is live-connected to Tailored Cover Letters and ready to send applications directly.\n"
    )
    msg_id = send_smtp_email(
        host=conn.smtp_host,
        port=conn.smtp_port,
        use_tls=conn.use_tls,
        username=conn.smtp_username,
        password=password,
        provider=conn.provider,
        from_email=conn.email_address,
        display_name=conn.display_name,
        to_email=conn.email_address,
        subject=subject,
        body_text=body,
    )
    now = _utc_now()
    conn.verified = True
    conn.last_verified_at = now
    conn.last_error = None
    conn.updated_at = now
    session.add(conn)
    log = SentEmailLogDB(
        user_key=user_key,
        from_email=conn.email_address,
        to_email=conn.email_address,
        subject=subject,
        provider_message_id=msg_id,
        status="sent",
        sent_at=now,
    )
    session.add(log)
    session.commit()
    return {
        "ok": True,
        "message_id": msg_id,
        "from_email": conn.email_address,
        "to_email": conn.email_address,
        "sent_at": now.isoformat(),
    }


def disconnect_email(session: Session, user_key: str = "default") -> Dict[str, Any]:
    conn = session.exec(select(EmailConnectionDB).where(EmailConnectionDB.user_key == user_key)).first()
    if conn:
        session.delete(conn)
        session.commit()
    return {"ok": True}


def send_cover_letter_email(
    session: Session,
    *,
    to_email: str,
    subject: str,
    body_text: str,
    cc_self: bool = False,
    cv_doc_id: Optional[str] = None,
    cover_letter_doc_id: Optional[str] = None,
    attachment_filename: Optional[str] = None,
    attachment_base64: Optional[str] = None,
    user_key: str = "default",
) -> Dict[str, Any]:
    clean_to = (to_email or "").strip()
    if "@" not in clean_to:
        raise ValueError("Enter a valid recipient email address.")
    if not subject or not subject.strip():
        raise ValueError("Email subject is required.")

    conn = session.exec(select(EmailConnectionDB).where(EmailConnectionDB.user_key == user_key)).first()
    if not conn or not conn.verified:
        raise ValueError("No verified email account is connected. Connect and verify your mailbox first.")

    password = decrypt_secret(conn.encrypted_password)

    attachment_bytes: Optional[bytes] = None
    resolved_attachment_name: Optional[str] = attachment_filename
    if attachment_base64:
        attachment_bytes = base64.b64decode(attachment_base64)
        resolved_attachment_name = resolved_attachment_name or "Tailored_CV.pdf"
    elif cv_doc_id:
        doc = session.exec(select(GeneratedDocumentDB).where(GeneratedDocumentDB.doc_id == cv_doc_id)).first()
        if doc and doc.generated_pdf_path:
            pdf_path = Path(doc.generated_pdf_path)
            if pdf_path.exists():
                attachment_bytes = pdf_path.read_bytes()
                resolved_attachment_name = resolved_attachment_name or pdf_path.name

    cc_addr = conn.email_address if cc_self else None
    now = _utc_now()
    try:
        msg_id = send_smtp_email(
            host=conn.smtp_host,
            port=conn.smtp_port,
            use_tls=conn.use_tls,
            username=conn.smtp_username,
            password=password,
            provider=conn.provider,
            from_email=conn.email_address,
            display_name=conn.display_name,
            to_email=clean_to,
            subject=subject.strip(),
            body_text=body_text,
            cc_email=cc_addr,
            attachment_bytes=attachment_bytes,
            attachment_filename=resolved_attachment_name if attachment_bytes else None,
        )
    except Exception as exc:
        session.add(
            SentEmailLogDB(
                user_key=user_key,
                from_email=conn.email_address,
                to_email=clean_to,
                cc_email=cc_addr,
                subject=subject.strip(),
                attachment_name=resolved_attachment_name if attachment_bytes else None,
                cover_letter_doc_id=cover_letter_doc_id,
                cv_doc_id=cv_doc_id,
                status="failed",
                error_message=str(exc),
                sent_at=now,
            )
        )
        session.commit()
        raise ValueError(str(exc)) from exc

    session.add(
        SentEmailLogDB(
            user_key=user_key,
            from_email=conn.email_address,
            to_email=clean_to,
            cc_email=cc_addr,
            subject=subject.strip(),
            attachment_name=resolved_attachment_name if attachment_bytes else None,
            cover_letter_doc_id=cover_letter_doc_id,
            cv_doc_id=cv_doc_id,
            provider_message_id=msg_id,
            status="sent",
            sent_at=now,
        )
    )
    session.commit()
    return {
        "ok": True,
        "message_id": msg_id,
        "from_email": conn.email_address,
        "to_email": clean_to,
        "cc_email": cc_addr,
        "attachment_name": resolved_attachment_name if attachment_bytes else None,
        "sent_at": now.isoformat(),
    }
