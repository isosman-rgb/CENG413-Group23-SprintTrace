from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import Epic, Requirement, TestCase, User
from app.security import get_current_user, get_project_role, require_project_role
from app.services import ensure_project_writable, latest_run_status, log_history, next_code

router = APIRouter(prefix="/api", tags=["Requirements"])


class RequirementIn(BaseModel):
    epic_id: int
    title: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=1200)
    acceptance_criteria: list[str] = Field(min_length=1)


def _serialize_req(db: Session, r: Requirement) -> dict:
    tcs = db.query(TestCase).filter(TestCase.requirement_id == r.id).all()
    epic = db.query(Epic).filter(Epic.id == r.epic_id).first()
    return {
        "id": r.id,
        "code": r.code,
        "project_id": r.project_id,
        "epic_id": r.epic_id,
        "epic_title": epic.title if epic else "",
        "title": r.title,
        "description": r.description,
        "acceptance_criteria": [c for c in r.acceptance_criteria.split("\n") if c.strip()],
        "derived_status": r.derived_status,
        "linked_tests": [
            {
                "id": tc.id,
                "code": tc.code,
                "title": tc.title,
                "status": latest_run_status(db, tc.id),
            }
            for tc in tcs
        ],
    }


@router.get("/projects/{project_id}/requirements")
def list_requirements(
    project_id: int,
    epic_id: int | None = None,
    status: str | None = None,
    q: str | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    get_project_role(db, project_id, user.id)
    query = db.query(Requirement).filter(Requirement.project_id == project_id)
    if epic_id:
        query = query.filter(Requirement.epic_id == epic_id)
    if status:
        query = query.filter(Requirement.derived_status == status.upper())
    reqs = query.order_by(Requirement.id.asc()).all()
    if q:
        term = q.strip().lower()
        reqs = [
            r
            for r in reqs
            if term in r.code.lower()
            or term in r.title.lower()
            or term in (r.description or "").lower()
            or term in (r.acceptance_criteria or "").lower()
        ]
    return [_serialize_req(db, r) for r in reqs]


@router.get("/requirements/{req_id}")
def get_requirement(
    req_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    req = db.query(Requirement).filter(Requirement.id == req_id).first()
    if not req:
        raise HTTPException(status_code=404, detail="Requirement not found.")
    get_project_role(db, req.project_id, user.id)
    return _serialize_req(db, req)


@router.post("/projects/{project_id}/requirements", status_code=201)
def create_requirement(
    project_id: int,
    payload: RequirementIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    require_project_role(db, project_id, user.id, ["PM", "BA"])
    ensure_project_writable(db, project_id)
    epic = db.query(Epic).filter(Epic.id == payload.epic_id, Epic.project_id == project_id).first()
    if not epic:
        raise HTTPException(status_code=404, detail="Epic not found in this project.")
    criteria = [c.strip() for c in payload.acceptance_criteria if c.strip()]
    if not criteria:
        raise HTTPException(
            status_code=422, detail="At least one acceptance criterion is required."
        )

    req = Requirement(
        code=next_code(db, Requirement, project_id, "REQ"),
        project_id=project_id,
        epic_id=epic.id,
        title=payload.title.strip(),
        description=payload.description.strip(),
        acceptance_criteria="\n".join(criteria),
        created_by=user.id,
    )
    db.add(req)
    db.flush()
    log_history(
        db,
        project_id,
        "REQUIREMENT",
        req.id,
        "CREATED",
        f"{req.code} · {req.title}",
        user.full_name,
    )
    db.commit()
    db.refresh(req)
    return _serialize_req(db, req)


@router.put("/requirements/{req_id}")
def update_requirement(
    req_id: int,
    payload: RequirementIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    req = db.query(Requirement).filter(Requirement.id == req_id).first()
    if not req:
        raise HTTPException(status_code=404, detail="Requirement not found.")
    require_project_role(db, req.project_id, user.id, ["PM", "BA"])
    ensure_project_writable(db, req.project_id)
    epic = (
        db.query(Epic).filter(Epic.id == payload.epic_id, Epic.project_id == req.project_id).first()
    )
    if not epic:
        raise HTTPException(status_code=404, detail="Epic not found in this project.")
    criteria = [c.strip() for c in payload.acceptance_criteria if c.strip()]
    if not criteria:
        raise HTTPException(
            status_code=422, detail="At least one acceptance criterion is required."
        )

    req.epic_id = epic.id
    req.title = payload.title.strip()
    req.description = payload.description.strip()
    req.acceptance_criteria = "\n".join(criteria)
    log_history(
        db,
        req.project_id,
        "REQUIREMENT",
        req.id,
        "UPDATED",
        f"{req.code} · {req.title}",
        user.full_name,
    )
    db.commit()
    return _serialize_req(db, req)


@router.delete("/requirements/{req_id}", status_code=204)
def delete_requirement(
    req_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Bonus 1 RBAC rule: QA analyst CANNOT delete a requirement -> 403 Forbidden."""
    req = db.query(Requirement).filter(Requirement.id == req_id).first()
    if not req:
        raise HTTPException(status_code=404, detail="Requirement not found.")
    require_project_role(db, req.project_id, user.id, ["PM", "BA"])
    ensure_project_writable(db, req.project_id)
    log_history(
        db,
        req.project_id,
        "REQUIREMENT",
        req.id,
        "DELETED",
        f"{req.code} · {req.title}",
        user.full_name,
    )
    db.delete(req)
    db.commit()
