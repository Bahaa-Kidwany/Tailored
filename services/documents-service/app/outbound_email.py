from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import os
import re
import smtplib
import ssl
import time
from datetime import datetime, timezone
from email.message import EmailMessage
from email.utils import formataddr, make_msgid
from typing import Any, Callable, Dict, List, Optional, Tuple
from urllib.parse import urlencode

import httpx
from cryptography.fernet import Fernet, InvalidToken
from sqlmodel import Session, select

from app.models import EmailConnectionDB, GeneratedDocumentDB, SentEmailLogDB

logger = logging.getLogger(__name__)

PROVIDER_PRESETS: Dict[str, Tuple[str, int, bool]] = {
    "gmail": ("smtp.gmail.com", 587, True),
    "outlook": ("smtp.office365.com", 587, True),
    "yahoo": ("smtp.mail.yahoo.com", 587, True),
    "icloud": ("smtp.mail.me.com", 587, True),
}


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024  # 10 MB


def _fernet() -> Fernet:
    raw = (
        os.getenv("EMAIL_ENCRYPTION_KEY")
        or os.getenv("EMAIL_CREDENTIAL_SECRET")
        or os.getenv("INTERNAL_HMAC_SECRET")
        or os.getenv("SECRET_KEY")
        or "tailored-local-email-secret-v1"
    )
    env = os.getenv("ENVIRONMENT", "development").strip().lower()
    if env in {"production", "prod"} and (
        raw == "tailored-local-email-secret-v1" or raw.startswith("dev_") or len(raw) < 16
    ):
        raise ValueError("Production EMAIL_ENCRYPTION_KEY / INTERNAL_HMAC_SECRET must be a strong non-dev secret.")
    digest = hashlib.sha256(raw.encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt_secret(plain: str) -> str:
    return _fernet().encrypt(plain.encode("utf-8")).decode("ascii")


def decrypt_secret(token: str) -> str:
    try:
        return _fernet().decrypt(token.encode("ascii")).decode("utf-8")
    except (InvalidToken, Exception) as exc:
        raise ValueError("Unable to decrypt stored email credential.") from exc


def sanitize_attachment_filename(filename: Optional[str], default: str = "Tailored_CV.pdf") -> str:
    base = os.path.basename((filename or "").replace("\\", "/")).strip()
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", base)
    return cleaned[:120] if cleaned else default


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


def verify_smtp_credentials(host: str, port: int, use_tls: bool, username: str, password: str, provider: str = "custom") -> None:
    smtp = _open_smtp(host, port, use_tls, username, password, provider=provider)
    try:
        smtp.noop()
    finally:
        try:
            smtp.quit()
        except Exception:
            pass


def _build_email_message(
    *,
    from_email: str,
    display_name: str,
    to_email: str,
    subject: str,
    body_text: str,
    cc_email: Optional[str] = None,
    attachment_bytes: Optional[bytes] = None,
    attachment_filename: Optional[str] = None,
) -> Tuple[EmailMessage, str]:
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
        msg.add_attachment(attachment_bytes, maintype="application", subtype="pdf", filename=attachment_filename)
    return msg, msg_id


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
    msg, msg_id = _build_email_message(
        from_email=from_email,
        display_name=display_name,
        to_email=to_email,
        subject=subject,
        body_text=body_text,
        cc_email=cc_email,
        attachment_bytes=attachment_bytes,
        attachment_filename=attachment_filename,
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


def _google_oauth_client() -> Tuple[str, str]:
    cid = (os.getenv("GOOGLE_OAUTH_CLIENT_ID") or "").strip()
    csec = (os.getenv("GOOGLE_OAUTH_CLIENT_SECRET") or "").strip()
    return cid, csec


def google_oauth_configured() -> bool:
    cid, csec = _google_oauth_client()
    return bool(cid and csec)


def _sign_oauth_state(payload: Dict[str, Any]) -> str:
    raw = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    b64 = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    sig = hmac.new(_secret_key(), b64.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{b64}.{sig}"


def _verify_oauth_state(state: str) -> Dict[str, Any]:
    if not state or "." not in state:
        raise ValueError("Invalid OAuth state.")
    b64, sig = state.rsplit(".", 1)
    expected = hmac.new(_secret_key(), b64.encode("ascii"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected):
        raise ValueError("Invalid OAuth state signature.")
    padded = b64 + "=" * (-len(b64) % 4)
    payload = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
    if int(payload.get("exp", 0)) < int(time.time()):
        raise ValueError("OAuth session expired. Please try connecting again.")
    return payload


def create_google_oauth_url(user_id: str, return_origin: str, redirect_uri: str) -> str:
    cid, _ = _google_oauth_client()
    if not cid or not google_oauth_configured():
        raise ValueError(
            "Google OAuth2 is not configured on the server yet. Set GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET in .env."
        )
    override_redirect = (os.getenv("GOOGLE_OAUTH_REDIRECT_URI") or "").strip()
    final_redirect = override_redirect or redirect_uri
    state = _sign_oauth_state(
        {
            "user_id": user_id,
            "return_origin": return_origin,
            "redirect_uri": final_redirect,
            "exp": int(time.time()) + 600,
        }
    )
    params = urlencode(
        {
            "client_id": cid,
            "redirect_uri": final_redirect,
            "response_type": "code",
            "scope": "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/userinfo.email",
            "access_type": "offline",
            "prompt": "consent",
            "state": state,
        }
    )
    return f"https://accounts.google.com/o/oauth2/v2/auth?{params}"


def handle_google_oauth_callback(session: Session, code: str, state: str) -> Tuple[str, str]:
    cid, csec = _google_oauth_client()
    if not cid or not csec:
        raise ValueError("Google OAuth2 is not configured on the server.")
    payload = _verify_oauth_state(state)
    user_id = str(payload["user_id"])
    return_origin = str(payload["return_origin"])
    redirect_uri = str(payload["redirect_uri"])

    with httpx.Client(timeout=15.0) as client:
        tok_res = client.post(
            "https://oauth2.googleapis.com/token",
            data={
                "code": code,
                "client_id": cid,
                "client_secret": csec,
                "redirect_uri": redirect_uri,
                "grant_type": "authorization_code",
            },
        )
        if tok_res.status_code >= 400:
            raise ValueError(f"Google token exchange failed: {tok_res.text}")
        tok_data = tok_res.json()
        access_token = tok_data.get("access_token") or ""
        refresh_token = tok_data.get("refresh_token") or ""
        expires_in = int(tok_data.get("expires_in") or 3600)
        if not access_token:
            raise ValueError("Google did not return an access token.")

        info_res = client.get(
            "https://www.googleapis.com/oauth2/v2/userinfo",
            headers={"Authorization": f"Bearer {access_token}"},
        )
        if info_res.status_code >= 400:
            raise ValueError("Unable to read your Google email address.")
        info_data = info_res.json()
        email_addr = (info_data.get("email") or "").strip()
        if "@" not in email_addr:
            raise ValueError("Google account did not return a valid email address.")

    now = _utc_now()
    conn = session.exec(select(EmailConnectionDB).where(EmailConnectionDB.user_id == user_id)).first()
    existing_refresh = ""
    if conn and conn.provider == "google_oauth":
        try:
            existing_refresh = json.loads(decrypt_secret(conn.encrypted_password)).get("refresh_token", "")
        except Exception:
            existing_refresh = ""

    token_blob = encrypt_secret(
        json.dumps(
            {
                "access_token": access_token,
                "refresh_token": refresh_token or existing_refresh,
                "expires_at": int(time.time()) + expires_in,
            }
        )
    )
    if not conn:
        conn = EmailConnectionDB(
            user_id=user_id,
            email_address=email_addr,
            display_name=info_data.get("name") or "",
            provider="google_oauth",
            smtp_host="gmail.googleapis.com",
            smtp_port=443,
            use_tls=True,
            smtp_username=email_addr,
            encrypted_password=token_blob,
            verified=True,
            last_verified_at=now,
            last_error=None,
            created_at=now,
            updated_at=now,
        )
    else:
        conn.email_address = email_addr
        conn.display_name = conn.display_name or (info_data.get("name") or "")
        conn.provider = "google_oauth"
        conn.smtp_host = "gmail.googleapis.com"
        conn.smtp_port = 443
        conn.use_tls = True
        conn.smtp_username = email_addr
        conn.encrypted_password = token_blob
        conn.verified = True
        conn.last_verified_at = now
        conn.last_error = None
        conn.updated_at = now
    session.add(conn)
    session.commit()
    return return_origin, email_addr


def _ensure_google_access_token(session: Session, conn: EmailConnectionDB) -> str:
    data = json.loads(decrypt_secret(conn.encrypted_password))
    access_token = data.get("access_token") or ""
    refresh_token = data.get("refresh_token") or ""
    expires_at = int(data.get("expires_at") or 0)
    if access_token and expires_at > int(time.time()) + 60:
        return access_token
    if not refresh_token:
        raise ValueError("Google OAuth session expired. Reconnect with Google.")
    cid, csec = _google_oauth_client()
    if not cid or not csec:
        raise ValueError("Google OAuth2 is not configured on the server.")
    with httpx.Client(timeout=15.0) as client:
        res = client.post(
            "https://oauth2.googleapis.com/token",
            data={
                "client_id": cid,
                "client_secret": csec,
                "refresh_token": refresh_token,
                "grant_type": "refresh_token",
            },
        )
        if res.status_code >= 400:
            raise ValueError("Google OAuth token refresh failed. Please reconnect with Google.")
        tok = res.json()
        new_access = tok.get("access_token") or ""
        expires_in = int(tok.get("expires_in") or 3600)
        if not new_access:
            raise ValueError("Google did not return a refreshed access token.")
        conn.encrypted_password = encrypt_secret(
            json.dumps(
                {
                    "access_token": new_access,
                    "refresh_token": refresh_token,
                    "expires_at": int(time.time()) + expires_in,
                }
            )
        )
        conn.updated_at = _utc_now()
        session.add(conn)
        session.commit()
        return new_access


def _send_via_gmail_api(
    session: Session,
    conn: EmailConnectionDB,
    *,
    to_email: str,
    subject: str,
    body_text: str,
    cc_email: Optional[str] = None,
    attachment_bytes: Optional[bytes] = None,
    attachment_filename: Optional[str] = None,
) -> str:
    token = _ensure_google_access_token(session, conn)
    msg, msg_id = _build_email_message(
        from_email=conn.email_address,
        display_name=conn.display_name,
        to_email=to_email,
        subject=subject,
        body_text=body_text,
        cc_email=cc_email,
        attachment_bytes=attachment_bytes,
        attachment_filename=attachment_filename,
    )
    raw = base64.urlsafe_b64encode(msg.as_bytes()).decode("ascii")
    with httpx.Client(timeout=20.0) as client:
        res = client.post(
            "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
            json={"raw": raw},
        )
        if res.status_code >= 400:
            raise ValueError(f"Gmail API send failed: {res.text}")
        data = res.json()
        return str(data.get("id") or msg_id)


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


def get_connection_status(session: Session, user_id: str) -> Dict[str, Any]:
    conn = session.exec(select(EmailConnectionDB).where(EmailConnectionDB.user_id == user_id)).first()
    logs: List[SentEmailLogDB] = list(
        session.exec(
            select(SentEmailLogDB)
            .where(SentEmailLogDB.user_id == user_id)
            .order_by(SentEmailLogDB.sent_at.desc())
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
            "google_oauth_configured": google_oauth_configured(),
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
        "google_oauth_configured": google_oauth_configured(),
        "recent_sent": [_log_to_dict(l) for l in logs],
    }


def connect_email(
    session: Session,
    *,
    user_id: str,
    email_address: str,
    password: str,
    provider: str = "gmail",
    display_name: str = "",
    smtp_host: Optional[str] = None,
    smtp_port: Optional[int] = None,
    use_tls: Optional[bool] = None,
    smtp_username: Optional[str] = None,
) -> Dict[str, Any]:
    clean_email = (email_address or "").strip()
    if "@" not in clean_email:
        raise ValueError("Enter a valid email address.")
    if not password or not password.strip():
        raise ValueError("Password or App Password is required.")

    host, port, tls = resolve_smtp_settings(provider, smtp_host, smtp_port, use_tls)
    username = (smtp_username or clean_email).strip()

    verify_smtp_credentials(host, port, tls, username, password, provider=provider)

    now = _utc_now()
    conn = session.exec(select(EmailConnectionDB).where(EmailConnectionDB.user_id == user_id)).first()
    if not conn:
        conn = EmailConnectionDB(
            user_id=user_id,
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
    return get_connection_status(session, user_id=user_id)


def verify_saved_connection(session: Session, user_id: str) -> Dict[str, Any]:
    conn = session.exec(select(EmailConnectionDB).where(EmailConnectionDB.user_id == user_id)).first()
    if not conn:
        raise ValueError("No email account is connected yet.")
    now = _utc_now()
    try:
        if conn.provider == "google_oauth":
            token = _ensure_google_access_token(session, conn)
            with httpx.Client(timeout=10.0) as client:
                r = client.get(
                    "https://www.googleapis.com/oauth2/v2/userinfo",
                    headers={"Authorization": f"Bearer {token}"},
                )
                if r.status_code >= 400:
                    raise ValueError("Google OAuth token is no longer valid. Reconnect with Google.")
        else:
            password = decrypt_secret(conn.encrypted_password)
            verify_smtp_credentials(conn.smtp_host, conn.smtp_port, conn.use_tls, conn.smtp_username, password, provider=conn.provider)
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
    return get_connection_status(session, user_id=user_id)


def send_test_email(session: Session, user_id: str) -> Dict[str, Any]:
    conn = session.exec(select(EmailConnectionDB).where(EmailConnectionDB.user_id == user_id)).first()
    if not conn:
        raise ValueError("No email account is connected yet.")
    subject = "Tailored — Outbound Email Connection Verified"
    body = (
        f"Hi {conn.display_name or conn.email_address},\n\n"
        f"This test email confirms that your {conn.provider.upper()} mailbox ({conn.email_address}) "
        "is live-connected to Tailored Cover Letters and ready to send applications directly.\n"
    )
    if conn.provider == "google_oauth":
        msg_id = _send_via_gmail_api(
            session,
            conn,
            to_email=conn.email_address,
            subject=subject,
            body_text=body,
        )
    else:
        password = decrypt_secret(conn.encrypted_password)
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
    session.add(
        SentEmailLogDB(
            user_id=user_id,
            from_email=conn.email_address,
            to_email=conn.email_address,
            subject=subject,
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
        "to_email": conn.email_address,
        "sent_at": now.isoformat(),
    }


def disconnect_email(session: Session, user_id: str) -> Dict[str, Any]:
    conn = session.exec(select(EmailConnectionDB).where(EmailConnectionDB.user_id == user_id)).first()
    if conn:
        session.delete(conn)
        session.commit()
    return {"ok": True}


def send_cover_letter_email(
    session: Session,
    *,
    user_id: str,
    to_email: str,
    subject: str,
    body_text: str,
    cc_self: bool = False,
    cv_doc_id: Optional[str] = None,
    cover_letter_doc_id: Optional[str] = None,
    attachment_filename: Optional[str] = None,
    attachment_base64: Optional[str] = None,
    s3_loader: Optional[Callable[[str], Optional[bytes]]] = None,
) -> Dict[str, Any]:
    clean_to = (to_email or "").strip()
    if "@" not in clean_to:
        raise ValueError("Enter a valid recipient email address.")
    if not subject or not subject.strip():
        raise ValueError("Email subject is required.")

    conn = session.exec(select(EmailConnectionDB).where(EmailConnectionDB.user_id == user_id)).first()
    if not conn or not conn.verified:
        raise ValueError("No verified email account is connected. Connect and verify your mailbox first.")

    attachment_bytes: Optional[bytes] = None
    resolved_name: Optional[str] = sanitize_attachment_filename(attachment_filename) if attachment_filename else None
    if attachment_base64:
        raw_b64 = attachment_base64.split(",", 1)[-1]
        if len(raw_b64) > (MAX_ATTACHMENT_BYTES * 4 // 3) + 16:
            raise ValueError("Attachment exceeds maximum allowed size of 10 MB.")
        attachment_bytes = base64.b64decode(raw_b64, validate=True)
        if len(attachment_bytes) > MAX_ATTACHMENT_BYTES:
            raise ValueError("Attachment exceeds maximum allowed size of 10 MB.")
        resolved_name = resolved_name or "Tailored_CV.pdf"
    elif cv_doc_id and s3_loader:
        doc = session.exec(
            select(GeneratedDocumentDB).where(
                GeneratedDocumentDB.doc_id == cv_doc_id,
                GeneratedDocumentDB.user_id == user_id,
            )
        ).first()
        if doc and doc.pdf_object_key:
            attachment_bytes = s3_loader(doc.pdf_object_key)
            if attachment_bytes:
                resolved_name = resolved_name or f"Tailored_CV_{cv_doc_id}.pdf"

    cc_addr = conn.email_address if cc_self else None
    now = _utc_now()
    try:
        if conn.provider == "google_oauth":
            msg_id = _send_via_gmail_api(
                session,
                conn,
                to_email=clean_to,
                subject=subject.strip(),
                body_text=body_text,
                cc_email=cc_addr,
                attachment_bytes=attachment_bytes,
                attachment_filename=resolved_name if attachment_bytes else None,
            )
        else:
            password = decrypt_secret(conn.encrypted_password)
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
                attachment_filename=resolved_name if attachment_bytes else None,
            )
    except Exception as exc:
        session.add(
            SentEmailLogDB(
                user_id=user_id,
                from_email=conn.email_address,
                to_email=clean_to,
                cc_email=cc_addr,
                subject=subject.strip(),
                attachment_name=resolved_name if attachment_bytes else None,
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
            user_id=user_id,
            from_email=conn.email_address,
            to_email=clean_to,
            cc_email=cc_addr,
            subject=subject.strip(),
            attachment_name=resolved_name if attachment_bytes else None,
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
        "attachment_name": resolved_name if attachment_bytes else None,
        "sent_at": now.isoformat(),
    }
