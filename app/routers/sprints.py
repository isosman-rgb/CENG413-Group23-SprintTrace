from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import (
    Epic,
    HistoryLog,
    Requirement,
    Sprint,
    SprintRequirement,
    TestCase,
    TestRun,
    User,
)
from app.security import get_current_user, get_project_role, require_project_role
from app.services import ensure_project_writable, latest_run_status, log_history

router = APIRouter(prefix="/api", tags=["Sprints, Board & Traceability"])


class SprintIn(BaseModel):
    name: str = Field(min_length=1, max_length=150)
    goal: str = Field(default="", max_length=1000)
    state: str = Field(default="Planned", pattern="^(Planned|Active|Completed)$")


class SprintStateIn(BaseModel):
    state: str = Field(pattern="^(Planned|Active|Completed)$")


@router.get("/projects/{project_id}/sprints")
def list_sprints(
    project_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    get_project_role(db, project_id, user.id)
    sprints = (
        db.query(Sprint).filter(Sprint.project_id == project_id).order_by(Sprint.id.desc()).all()
    )
    return [
        {
            "id": s.id,
            "project_id": s.project_id,
            "name": s.name,
            "goal": s.goal,
            "state": s.state,
            "requirement_ids": [
                sr.requirement_id
                for sr in db.query(SprintRequirement)
                .filter(SprintRequirement.sprint_id == s.id)
                .all()
            ],
        }
        for s in sprints
    ]


@router.post("/projects/{project_id}/sprints", status_code=201)
def create_sprint(
    project_id: int,
    payload: SprintIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    require_project_role(db, project_id, user.id, ["PM"])
    ensure_project_writable(db, project_id)
    sprint = Sprint(
        project_id=project_id,
        name=payload.name.strip(),
        goal=payload.goal.strip(),
        state=payload.state,
    )
    db.add(sprint)
    db.flush()
    log_history(db, project_id, "SPRINT", sprint.id, "CREATED", sprint.name, user.full_name)
    db.commit()
    db.refresh(sprint)
    return {
        "id": sprint.id,
        "project_id": sprint.project_id,
        "name": sprint.name,
        "goal": sprint.goal,
        "state": sprint.state,
        "requirement_ids": [],
    }


@router.patch("/sprints/{sprint_id}/state")
def update_sprint_state(
    sprint_id: int,
    payload: SprintStateIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    sprint = db.query(Sprint).filter(Sprint.id == sprint_id).first()
    if not sprint:
        raise HTTPException(status_code=404, detail="Sprint not found.")
    require_project_role(db, sprint.project_id, user.id, ["PM"])
    ensure_project_writable(db, sprint.project_id)
    sprint.state = payload.state
    log_history(
        db,
        sprint.project_id,
        "SPRINT",
        sprint.id,
        "STATE_CHANGED",
        f"{sprint.name} -> {sprint.state}",
        user.full_name,
    )
    db.commit()
    return {"id": sprint.id, "state": sprint.state}


@router.put("/sprints/{sprint_id}/requirements/{req_id}")
def assign_requirement_to_sprint(
    sprint_id: int,
    req_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    sprint = db.query(Sprint).filter(Sprint.id == sprint_id).first()
    if not sprint:
        raise HTTPException(status_code=404, detail="Sprint not found.")
    require_project_role(db, sprint.project_id, user.id, ["PM"])
    ensure_project_writable(db, sprint.project_id)
    if sprint.state == "Completed":
        raise HTTPException(status_code=409, detail="Completed sprint is read-only.")
    req = (
        db.query(Requirement)
        .filter(Requirement.id == req_id, Requirement.project_id == sprint.project_id)
        .first()
    )
    if not req:
        raise HTTPException(status_code=404, detail="Requirement not found in project.")
    exists = (
        db.query(SprintRequirement)
        .filter(
            SprintRequirement.sprint_id == sprint.id, SprintRequirement.requirement_id == req.id
        )
        .first()
    )
    if not exists:
        db.add(SprintRequirement(sprint_id=sprint.id, requirement_id=req.id))
        log_history(
            db,
            sprint.project_id,
            "SPRINT",
            sprint.id,
            "REQ_ASSIGNED",
            f"{req.code} added to {sprint.name}",
            user.full_name,
        )
        db.commit()
    return {"sprint_id": sprint.id, "requirement_id": req.id}


@router.delete("/sprints/{sprint_id}/requirements/{req_id}", status_code=204)
def remove_requirement_from_sprint(
    sprint_id: int,
    req_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    sprint = db.query(Sprint).filter(Sprint.id == sprint_id).first()
    if not sprint:
        raise HTTPException(status_code=404, detail="Sprint not found.")
    require_project_role(db, sprint.project_id, user.id, ["PM"])
    ensure_project_writable(db, sprint.project_id)
    if sprint.state == "Completed":
        raise HTTPException(status_code=409, detail="Completed sprint is read-only.")
    db.query(SprintRequirement).filter(
        SprintRequirement.sprint_id == sprint.id, SprintRequirement.requirement_id == req_id
    ).delete()
    db.commit()


@router.get("/sprints/{sprint_id}/board")
def sprint_board(
    sprint_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    sprint = db.query(Sprint).filter(Sprint.id == sprint_id).first()
    if not sprint:
        raise HTTPException(status_code=404, detail="Sprint not found.")
    get_project_role(db, sprint.project_id, user.id)
    req_ids = [
        sr.requirement_id
        for sr in db.query(SprintRequirement).filter(SprintRequirement.sprint_id == sprint.id).all()
    ]
    reqs = db.query(Requirement).filter(Requirement.id.in_(req_ids)).all() if req_ids else []
    lanes = {"WAITING_FOR_TESTS": [], "FAILED": [], "VERIFIED": []}
    for r in reqs:
        tc_count = db.query(TestCase).filter(TestCase.requirement_id == r.id).count()
        item = {
            "id": r.id,
            "code": r.code,
            "title": r.title,
            "derived_status": r.derived_status,
            "test_count": tc_count,
        }
        lanes.setdefault(r.derived_status, []).append(item)

    total = len(reqs)
    verified = len(lanes["VERIFIED"])
    failed = len(lanes["FAILED"])
    return {
        "sprint": {
            "id": sprint.id,
            "name": sprint.name,
            "goal": sprint.goal,
            "state": sprint.state,
        },
        "metrics": {
            "total": total,
            "verified": verified,
            "failed": failed,
            "waiting": len(lanes["WAITING_FOR_TESTS"]),
            "progress_pct": round((verified / total) * 100) if total else 0,
        },
        "lanes": lanes,
    }


@router.get("/projects/{project_id}/dashboard")
def project_dashboard(
    project_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    get_project_role(db, project_id, user.id)
    reqs = db.query(Requirement).filter(Requirement.project_id == project_id).all()
    tcs = db.query(TestCase).filter(TestCase.project_id == project_id).all()
    req_counts = {"VERIFIED": 0, "FAILED": 0, "WAITING_FOR_TESTS": 0}
    needs_attention = []
    for r in reqs:
        req_counts[r.derived_status] = req_counts.get(r.derived_status, 0) + 1
        tc_count = sum(1 for tc in tcs if tc.requirement_id == r.id)
        if r.derived_status == "FAILED" or tc_count == 0:
            needs_attention.append(
                {
                    "id": r.id,
                    "code": r.code,
                    "title": r.title,
                    "status": r.derived_status,
                    "reason": "Failed test" if r.derived_status == "FAILED" else "No linked tests",
                }
            )
    tc_counts = {"PASSED": 0, "FAILED": 0, "IN_PROGRESS": 0, "NOT_RUN": 0}
    for tc in tcs:
        st = latest_run_status(db, tc.id)
        tc_counts[st] = tc_counts.get(st, 0) + 1

    covered_reqs = sum(1 for r in reqs if any(tc.requirement_id == r.id for tc in tcs))
    coverage_pct = round((covered_reqs / len(reqs)) * 100) if reqs else 0
    return {
        "requirements_total": len(reqs),
        "requirement_counts": req_counts,
        "test_cases_total": len(tcs),
        "test_case_counts": tc_counts,
        "coverage_pct": coverage_pct,
        "needs_attention": needs_attention,
    }


@router.get("/projects/{project_id}/traceability")
def traceability_matrix(
    project_id: int,
    gaps_only: bool = False,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Full chain: Epic -> Requirement -> Test Case -> Latest Run Steps -> Result."""
    get_project_role(db, project_id, user.id)
    epics = db.query(Epic).filter(Epic.project_id == project_id).order_by(Epic.id.asc()).all()
    epic_map = {e.id: e for e in epics}
    reqs = (
        db.query(Requirement)
        .filter(Requirement.project_id == project_id)
        .order_by(Requirement.id.asc())
        .all()
    )

    rows = []
    covered = 0
    for r in reqs:
        tcs = db.query(TestCase).filter(TestCase.requirement_id == r.id).all()
        if tcs:
            covered += 1
        if gaps_only and tcs:
            continue
        tc_items = []
        for tc in tcs:
            latest_run = (
                db.query(TestRun)
                .filter(TestRun.test_case_id == tc.id)
                .order_by(TestRun.id.desc())
                .first()
            )
            steps = (
                [
                    {"order": sr.step_order, "action": sr.action_snapshot, "status": sr.status}
                    for sr in latest_run.step_results
                ]
                if latest_run
                else [
                    {"order": s.step_order, "action": s.action, "status": "PENDING"}
                    for s in tc.steps
                ]
            )
            tc_items.append(
                {
                    "id": tc.id,
                    "code": tc.code,
                    "title": tc.title,
                    "status": latest_run.derived_status if latest_run else "NOT_RUN",
                    "steps": steps,
                }
            )
        epic = epic_map.get(r.epic_id)
        rows.append(
            {
                "epic_title": epic.title if epic else "",
                "epic_priority": epic.priority if epic else "Medium",
                "requirement_id": r.id,
                "requirement_code": r.code,
                "requirement_title": r.title,
                "requirement_status": r.derived_status,
                "test_cases": tc_items,
            }
        )

    return {
        "total_requirements": len(reqs),
        "covered_requirements": covered,
        "coverage_pct": round((covered / len(reqs)) * 100) if reqs else 0,
        "rows": rows,
    }


@router.get("/projects/{project_id}/history")
def project_history(
    project_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    get_project_role(db, project_id, user.id)
    logs = (
        db.query(HistoryLog)
        .filter(HistoryLog.project_id == project_id)
        .order_by(HistoryLog.id.desc())
        .limit(100)
        .all()
    )
    return [
        {
            "id": h.id,
            "entity_type": h.entity_type,
            "action": h.action,
            "detail": h.detail,
            "actor_name": h.actor_name,
            "created_at": h.created_at.isoformat() if h.created_at else "",
        }
        for h in logs
    ]
