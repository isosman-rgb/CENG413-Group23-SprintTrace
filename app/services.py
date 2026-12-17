from sqlalchemy.orm import Session

from app.models import HistoryLog, Project, Requirement, TestCase, TestRun
from app.status_engine import derive_requirement_status, derive_test_status


def log_history(
    db: Session,
    project_id: int,
    entity_type: str,
    entity_id: int,
    action: str,
    detail: str,
    actor_name: str,
) -> None:
    entry = HistoryLog(
        project_id=project_id,
        entity_type=entity_type,
        entity_id=entity_id,
        action=action,
        detail=detail,
        actor_name=actor_name,
    )
    db.add(entry)


def ensure_project_writable(db: Session, project_id: int) -> Project:
    project = db.query(Project).filter(Project.id == project_id).first()
    if not project:
        from fastapi import HTTPException

        raise HTTPException(status_code=404, detail="Project not found.")
    if project.is_archived:
        from fastapi import HTTPException

        raise HTTPException(status_code=409, detail="Archived project is read-only.")
    return project


def next_code(db: Session, model, project_id: int, prefix: str) -> str:
    rows = db.query(model.code).filter(model.project_id == project_id).all()
    max_num = 0
    for (code,) in rows:
        if code and code.startswith(f"{prefix}-"):
            try:
                max_num = max(max_num, int(code.split("-")[1]))
            except ValueError:
                pass
    return f"{prefix}-{max_num + 1:03d}"


def latest_run_status(db: Session, test_case_id: int) -> str:
    run = (
        db.query(TestRun)
        .filter(TestRun.test_case_id == test_case_id)
        .order_by(TestRun.id.desc())
        .first()
    )
    if not run:
        return "NOT_RUN"
    return run.derived_status


def recompute_run_and_requirement(db: Session, test_run: TestRun) -> tuple[str, str]:
    step_statuses = [sr.status for sr in test_run.step_results]
    test_run.derived_status = derive_test_status(step_statuses)

    test_case = db.query(TestCase).filter(TestCase.id == test_run.test_case_id).first()
    if not test_case:
        return test_run.derived_status, "WAITING_FOR_TESTS"

    req = db.query(Requirement).filter(Requirement.id == test_case.requirement_id).first()
    if not req:
        return test_run.derived_status, "WAITING_FOR_TESTS"

    linked_tcs = db.query(TestCase).filter(TestCase.requirement_id == req.id).all()
    tc_statuses = []
    for tc in linked_tcs:
        if tc.id == test_case.id:
            tc_statuses.append(test_run.derived_status)
        else:
            tc_statuses.append(latest_run_status(db, tc.id))

    req.derived_status = derive_requirement_status(tc_statuses)
    return test_run.derived_status, req.derived_status


def recompute_requirement_status(db: Session, requirement_id: int) -> str:
    req = db.query(Requirement).filter(Requirement.id == requirement_id).first()
    if not req:
        return "WAITING_FOR_TESTS"
    linked_tcs = db.query(TestCase).filter(TestCase.requirement_id == req.id).all()
    statuses = [latest_run_status(db, tc.id) for tc in linked_tcs]
    req.derived_status = derive_requirement_status(statuses)
    return req.derived_status
