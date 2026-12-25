from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlmodel import Session

from app.core.database import get_session
from app.schemas.cv_fit import CoverLetterCreateRequest, CoverLetterResponse
from app.ai.cover_letter.cover_letter_service import cover_letter_service
from app.services.outbound_email_service import (
    connect_email,
    disconnect_email,
    get_connection_status,
    send_cover_letter_email,
    send_test_email,
    verify_saved_connection,
)

router = APIRouter(prefix="/cover-letter", tags=["cover_letter"])


class ConnectEmailRequest(BaseModel):
    email_address: str
    password: str
    provider: str = "gmail"
    display_name: str = ""
    smtp_host: Optional[str] = None
    smtp_port: Optional[int] = None
    use_tls: Optional[bool] = None
    smtp_username: Optional[str] = None


class SendCoverLetterEmailRequest(BaseModel):
    to_email: str
    subject: str
    body_text: str
    cc_self: bool = False
    cv_doc_id: Optional[str] = None
    cover_letter_doc_id: Optional[str] = None
    attachment_filename: Optional[str] = None
    attachment_base64: Optional[str] = None


@router.post("", response_model=CoverLetterResponse)
def generate_cover_letter(payload: CoverLetterCreateRequest) -> CoverLetterResponse:
    try:
        return cover_letter_service.generate_cover_letter(payload)
    except Exception as exc:
        raise HTTPException(status_code=422, detail=str(exc))


@router.get("", response_model=List[CoverLetterResponse])
def list_cover_letters() -> List[CoverLetterResponse]:
    return cover_letter_service.list_cover_letters()


@router.get("/email/connection")
def get_email_connection(session: Session = Depends(get_session)) -> Dict[str, Any]:
    return get_connection_status(session)


@router.post("/email/connect")
def post_connect_email(
    payload: ConnectEmailRequest,
    session: Session = Depends(get_session),
) -> Dict[str, Any]:
    try:
        return connect_email(
            session,
            email_address=payload.email_address,
            password=payload.password,
            provider=payload.provider,
            display_name=payload.display_name,
            smtp_host=payload.smtp_host,
            smtp_port=payload.smtp_port,
            use_tls=payload.use_tls,
            smtp_username=payload.smtp_username,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/email/verify")
def post_verify_email(session: Session = Depends(get_session)) -> Dict[str, Any]:
    try:
        return verify_saved_connection(session)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/email/test")
def post_send_test_email(session: Session = Depends(get_session)) -> Dict[str, Any]:
    try:
        return send_test_email(session)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.delete("/email/connection")
def delete_email_connection(session: Session = Depends(get_session)) -> Dict[str, Any]:
    return disconnect_email(session)


@router.post("/email/send")
def post_send_cover_letter_email(
    payload: SendCoverLetterEmailRequest,
    session: Session = Depends(get_session),
) -> Dict[str, Any]:
    try:
        return send_cover_letter_email(
            session,
            to_email=payload.to_email,
            subject=payload.subject,
            body_text=payload.body_text,
            cc_self=payload.cc_self,
            cv_doc_id=payload.cv_doc_id,
            cover_letter_doc_id=payload.cover_letter_doc_id,
            attachment_filename=payload.attachment_filename,
            attachment_base64=payload.attachment_base64,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
