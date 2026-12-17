from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import StepResult, TestCase, TestRun, User
from app.security import get_current_user, get_project_role, require_project_role
from app.services import ensure_project_writable, log_history, recompute_run_and_requirement

router = APIRouter(prefix="/api", tags=["Test Execution"])


class StartRunIn(BaseModel):
    sprint_id: int | None = None


class StepResultIn(BaseModel):
    status: str = Field(pattern="^(PENDING|PASSED|FAILED)$")
    actual_result: str = Field(default="", max_length=600)


def _serialize_run(run: TestRun, tc: TestCase | None) -> dict:
    return {
        "id": run.id,
        "test_case_id": run.test_case_id,
        "test_case_code": tc.code if tc else "",
        "test_case_title": tc.title if tc else "",
        "sprint_id": run.sprint_id,
        "derived_status": run.derived_status,
        "started_at": run.started_at.isoformat() if run.started_at else "",
        "finished_at": run.finished_at.isoformat() if run.finished_at else None,
        "step_results": [
            {
                "id": sr.id,
                "step_order": sr.step_order,
                "action": sr.action_snapshot,
                "expected_result": sr.expected_snapshot,
                "status": sr.status,
                "actual_result": sr.actual_result,
                "attachments": [
                    {
                        "id": a.id,
                        "file_name": a.file_name,
                        "mime_type": a.mime_type,
                        "file_size": a.file_size,
                    }
                    for a in sr.attachments
                ],
            }
            for sr in run.step_results
        ],
    }


@router.get("/projects/{project_id}/runs")
def list_runs(
    project_id: int,
    test_case_id: int | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    get_project_role(db, project_id, user.id)
    q = (
        db.query(TestRun, TestCase)
        .join(TestCase, TestRun.test_case_id == TestCase.id)
        .filter(TestCase.project_id == project_id)
    )
    if test_case_id:
        q = q.filter(TestRun.test_case_id == test_case_id)
    rows = q.order_by(TestRun.id.desc()).limit(50).all()
    return [_serialize_run(run, tc) for run, tc in rows]


@router.post("/test-cases/{tc_id}/runs", status_code=201)
def start_run(
    tc_id: int,
    payload: StartRunIn | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    tc = db.query(TestCase).filter(TestCase.id == tc_id).first()
    if not tc:
        raise HTTPException(status_code=404, detail="Test case not found.")
    require_project_role(db, tc.project_id, user.id, ["QA", "PM"])
    ensure_project_writable(db, tc.project_id)

    run = TestRun(
        test_case_id=tc.id,
        sprint_id=payload.sprint_id if payload else None,
        executed_by=user.id,
        derived_status="NOT_RUN",
    )
    db.add(run)
    db.flush()
    for step in tc.steps:
        db.add(
            StepResult(
                test_run_id=run.id,
                test_step_id=step.id,
                step_order=step.step_order,
                action_snapshot=step.action,
                expected_snapshot=step.expected_result,
                status="PENDING",
                actual_result="",
            )
        )
    db.flush()
    recompute_run_and_requirement(db, run)
    log_history(
        db,
        tc.project_id,
        "TEST_RUN",
        run.id,
        "STARTED",
        f"Run started for {tc.code}",
        user.full_name,
    )
    db.commit()
    db.refresh(run)
    return _serialize_run(run, tc)


@router.patch("/step-results/{step_result_id}")
def record_step_result(
    step_result_id: int,
    payload: StepResultIn,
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

    sr.status = payload.status
    sr.actual_result = payload.actual_result.strip()
    db.flush()
    db.refresh(run)

    run_status, req_status = recompute_run_and_requirement(db, run)
    if all(item.status != "PENDING" for item in run.step_results):
        run.finished_at = datetime.now(timezone.utc)

    log_history(
        db,
        tc.project_id,
        "TEST_RUN",
        run.id,
        f"STEP_{sr.status}",
        f"{tc.code} Step {sr.step_order} -> {sr.status} (Req: {req_status})",
        user.full_name,
    )
    db.commit()
    db.refresh(run)
    return {
        "run": _serialize_run(run, tc),
        "derived_run_status": run_status,
        "derived_requirement_status": req_status,
    }
