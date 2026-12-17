from fastapi import APIRouter, Depends, File, HTTPException, Response, UploadFile
from sqlalchemy.orm import Session

from app.config import settings
from app.db import get_db
from app.models import EvidenceAttachment, StepResult, TestCase, TestRun, User
from app.security import get_current_user, get_project_role, require_project_role
from app.services import ensure_project_writable, log_history

router = APIRouter(prefix="/api", tags=["Evidence Attachments (Bonus 2)"])


@router.post("/step-results/{step_result_id}/evidence", status_code=201)
async def upload_evidence(
    step_result_id: int,
    file: UploadFile = File(...),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    sr = db.query(StepResult).filter(StepResult.id == step_result_id).first()
    if not sr:
        raise HTTPException(status_code=404, detail="Step result not found.")
    run = db.query(TestRun).filter(TestRun.id == sr.test_run_id).first()
    tc = db.query(TestCase).filter(TestCase.id == run.test_case_id).first()
    require_project_role(db, tc.project_id, user.id, ["QA", "PM"])
    ensure_project_writable(db, tc.project_id)

    if file.content_type not in settings.ALLOWED_EVIDENCE_MIMES:
        raise HTTPException(
            status_code=415,
            detail=f"Unsupported file type '{file.content_type}'. Allowed: PNG, JPEG, PDF.",
        )
    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="Empty file.")
    if len(data) > settings.MAX_EVIDENCE_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"File exceeds max size of {settings.MAX_EVIDENCE_BYTES // (1024 * 1024)} MB.",
        )

    att = EvidenceAttachment(
        step_result_id=sr.id,
        file_name=(file.filename or "evidence")[:255],
        mime_type=file.content_type,
        file_size=len(data),
        file_data=data,
        uploaded_by=user.id,
    )
    db.add(att)
    db.flush()
    log_history(
        db,
        tc.project_id,
        "EVIDENCE",
        att.id,
        "UPLOADED",
        f"{att.file_name} attached to {tc.code} Step {sr.step_order}",
        user.full_name,
    )
    db.commit()
    return {
        "id": att.id,
        "file_name": att.file_name,
        "mime_type": att.mime_type,
        "file_size": att.file_size,
    }


@router.get("/evidence/{evidence_id}")
def download_evidence(
    evidence_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    att = db.query(EvidenceAttachment).filter(EvidenceAttachment.id == evidence_id).first()
    if not att:
        raise HTTPException(status_code=404, detail="Attachment not found.")
    sr = db.query(StepResult).filter(StepResult.id == att.step_result_id).first()
    run = db.query(TestRun).filter(TestRun.id == sr.test_run_id).first()
    tc = db.query(TestCase).filter(TestCase.id == run.test_case_id).first()
    get_project_role(db, tc.project_id, user.id)
    return Response(
        content=att.file_data,
        media_type=att.mime_type,
        headers={"Content-Disposition": f'inline; filename="{att.file_name}"'},
    )
