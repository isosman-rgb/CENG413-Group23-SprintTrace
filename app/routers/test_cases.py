from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import Requirement, TestCase, TestRun, TestStep, User
from app.security import get_current_user, get_project_role, require_project_role
from app.services import (
    ensure_project_writable,
    latest_run_status,
    log_history,
    next_code,
    recompute_requirement_status,
)

router = APIRouter(prefix="/api", tags=["Test Cases"])


class StepIn(BaseModel):
    action: str = Field(min_length=1, max_length=500)
    expected_result: str = Field(min_length=1, max_length=500)


class TestCaseIn(BaseModel):
    requirement_id: int
    title: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=1200)
    steps: list[StepIn] = Field(min_length=1)


def _serialize_tc(db: Session, tc: TestCase) -> dict:
    req = db.query(Requirement).filter(Requirement.id == tc.requirement_id).first()
    return {
        "id": tc.id,
        "code": tc.code,
        "project_id": tc.project_id,
        "requirement_id": tc.requirement_id,
        "requirement_code": req.code if req else "",
        "requirement_title": req.title if req else "",
        "title": tc.title,
        "description": tc.description,
        "version": tc.version,
        "derived_status": latest_run_status(db, tc.id),
        "steps": [
            {
                "id": s.id,
                "step_order": s.step_order,
                "action": s.action,
                "expected_result": s.expected_result,
            }
            for s in tc.steps
        ],
    }


@router.get("/projects/{project_id}/test-cases")
def list_test_cases(
    project_id: int,
    requirement_id: int | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    get_project_role(db, project_id, user.id)
    q = db.query(TestCase).filter(TestCase.project_id == project_id)
    if requirement_id:
        q = q.filter(TestCase.requirement_id == requirement_id)
    tcs = q.order_by(TestCase.id.asc()).all()
    return [_serialize_tc(db, tc) for tc in tcs]


@router.post("/projects/{project_id}/test-cases", status_code=201)
def create_test_case(
    project_id: int,
    payload: TestCaseIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    require_project_role(db, project_id, user.id, ["QA", "PM"])
    ensure_project_writable(db, project_id)
    req = (
        db.query(Requirement)
        .filter(Requirement.id == payload.requirement_id, Requirement.project_id == project_id)
        .first()
    )
    if not req:
        raise HTTPException(status_code=404, detail="Requirement not found in this project.")

    tc = TestCase(
        code=next_code(db, TestCase, project_id, "TC"),
        project_id=project_id,
        requirement_id=req.id,
        title=payload.title.strip(),
        description=payload.description.strip(),
        created_by=user.id,
    )
    db.add(tc)
    db.flush()
    for idx, step in enumerate(payload.steps, start=1):
        db.add(
            TestStep(
                test_case_id=tc.id,
                step_order=idx,
                action=step.action.strip(),
                expected_result=step.expected_result.strip(),
            )
        )
    db.flush()
    recompute_requirement_status(db, req.id)
    log_history(
        db, project_id, "TEST_CASE", tc.id, "CREATED", f"{tc.code} · {tc.title}", user.full_name
    )
    db.commit()
    db.refresh(tc)
    return _serialize_tc(db, tc)


@router.put("/test-cases/{tc_id}")
def update_test_case(
    tc_id: int,
    payload: TestCaseIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    tc = db.query(TestCase).filter(TestCase.id == tc_id).first()
    if not tc:
        raise HTTPException(status_code=404, detail="Test case not found.")
    require_project_role(db, tc.project_id, user.id, ["QA", "PM"])
    ensure_project_writable(db, tc.project_id)

    old_req_id = tc.requirement_id
    tc.requirement_id = payload.requirement_id
    tc.title = payload.title.strip()
    tc.description = payload.description.strip()
    tc.version += 1

    db.query(TestStep).filter(TestStep.test_case_id == tc.id).delete()
    for idx, step in enumerate(payload.steps, start=1):
        db.add(
            TestStep(
                test_case_id=tc.id,
                step_order=idx,
                action=step.action.strip(),
                expected_result=step.expected_result.strip(),
            )
        )
    db.flush()
    recompute_requirement_status(db, old_req_id)
    recompute_requirement_status(db, tc.requirement_id)
    log_history(
        db, tc.project_id, "TEST_CASE", tc.id, "UPDATED", f"{tc.code} · {tc.title}", user.full_name
    )
    db.commit()
    db.refresh(tc)
    return _serialize_tc(db, tc)


@router.post("/test-cases/{tc_id}/copy", status_code=201)
def copy_test_case(
    tc_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    source = db.query(TestCase).filter(TestCase.id == tc_id).first()
    if not source:
        raise HTTPException(status_code=404, detail="Test case not found.")
    require_project_role(db, source.project_id, user.id, ["QA", "PM"])
    ensure_project_writable(db, source.project_id)

    copy_tc = TestCase(
        code=next_code(db, TestCase, source.project_id, "TC"),
        project_id=source.project_id,
        requirement_id=source.requirement_id,
        title=f"{source.title} (copy)",
        description=source.description,
        created_by=user.id,
    )
    db.add(copy_tc)
    db.flush()
    for step in source.steps:
        db.add(
            TestStep(
                test_case_id=copy_tc.id,
                step_order=step.step_order,
                action=step.action,
                expected_result=step.expected_result,
            )
        )
    db.flush()
    recompute_requirement_status(db, copy_tc.requirement_id)
    log_history(
        db,
        source.project_id,
        "TEST_CASE",
        copy_tc.id,
        "COPIED",
        f"{copy_tc.code} copied from {source.code}",
        user.full_name,
    )
    db.commit()
    db.refresh(copy_tc)
    return _serialize_tc(db, copy_tc)


@router.delete("/test-cases/{tc_id}", status_code=204)
def delete_test_case(
    tc_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    tc = db.query(TestCase).filter(TestCase.id == tc_id).first()
    if not tc:
        raise HTTPException(status_code=404, detail="Test case not found.")
    require_project_role(db, tc.project_id, user.id, ["QA", "PM"])
    ensure_project_writable(db, tc.project_id)
    has_runs = db.query(TestRun).filter(TestRun.test_case_id == tc.id).first()
    if has_runs:
        raise HTTPException(
            status_code=409,
            detail="Cannot delete a test case that already has recorded test runs.",
        )
    req_id = tc.requirement_id
    db.delete(tc)
    db.flush()
    recompute_requirement_status(db, req_id)
    db.commit()
