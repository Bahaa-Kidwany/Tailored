from datetime import datetime, timezone
from typing import Optional
from sqlmodel import Field, SQLModel


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


class EmailConnectionDB(SQLModel, table=True):
    """Persisted SMTP outbound email connection verified against the provider."""

    __tablename__ = "email_connections"

    id: Optional[int] = Field(default=None, primary_key=True)
    user_key: str = Field(default="default", index=True, unique=True, max_length=64)
    email_address: str = Field(max_length=255)
    display_name: str = Field(default="", max_length=255)
    provider: str = Field(default="gmail", max_length=32)  # gmail | outlook | yahoo | icloud | custom
    smtp_host: str = Field(max_length=255)
    smtp_port: int = Field(default=587)
    use_tls: bool = Field(default=True)
    smtp_username: str = Field(max_length=255)
    encrypted_password: str
    verified: bool = Field(default=False)
    last_verified_at: Optional[datetime] = Field(default=None)
    last_error: Optional[str] = Field(default=None)
    created_at: datetime = Field(default_factory=utc_now)
    updated_at: datetime = Field(default_factory=utc_now)


class SentEmailLogDB(SQLModel, table=True):
    """Audit log of real emails dispatched through the connected mailbox."""

    __tablename__ = "sent_email_logs"

    id: Optional[int] = Field(default=None, primary_key=True)
    user_key: str = Field(default="default", index=True, max_length=64)
    from_email: str = Field(max_length=255)
    to_email: str = Field(max_length=255)
    cc_email: Optional[str] = Field(default=None, max_length=255)
    subject: str = Field(max_length=500)
    attachment_name: Optional[str] = Field(default=None, max_length=255)
    cover_letter_doc_id: Optional[str] = Field(default=None, max_length=64)
    cv_doc_id: Optional[str] = Field(default=None, max_length=64)
    provider_message_id: str = Field(default="", max_length=255)
    status: str = Field(default="sent", max_length=24)  # sent | failed
    error_message: Optional[str] = Field(default=None)
    sent_at: datetime = Field(default_factory=utc_now)
