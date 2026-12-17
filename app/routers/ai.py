import json

import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.config import settings
from app.db import get_db
from app.models import Requirement, Sprint, SprintRequirement, User
from app.security import get_current_user, get_project_role

router = APIRouter(prefix="/api/ai", tags=["AI Assistant (Bonus 3)"])


class PrioritySuggestIn(BaseModel):
    project_id: int
    title: str
    description: str = ""


class DraftTestsIn(BaseModel):
    requirement_id: int


class SprintSummaryIn(BaseModel):
    sprint_id: int


async def _call_llm(prompt: str) -> str | None:
    if not settings.AI_API_KEY:
        return None
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.post(
                f"{settings.AI_BASE_URL.rstrip('/')}/chat/completions",
                headers={"Authorization": f"Bearer {settings.AI_API_KEY}"},
                json={
                    "model": settings.AI_MODEL,
                    "messages": [
                        {
                            "role": "system",
                            "content": "You are a concise QA & software engineering assistant. Return clean JSON when requested.",
                        },
                        {"role": "user", "content": prompt},
                    ],
                    "temperature": 0.2,
                },
            )
            resp.raise_for_status()
            return resp.json()["choices"][0]["message"]["content"]
    except Exception:
        return None


@router.post("/suggest-priority")
async def suggest_priority(
    payload: PrioritySuggestIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Suggests an Epic priority without saving automatically (user must Accept/Reject)."""
    get_project_role(db, payload.project_id, user.id)
    text = f"{payload.title} {payload.description}".lower()
    llm_raw = await _call_llm(
        f'Suggest priority (Low, Medium, High, Critical) and 1-sentence reason for epic "{payload.title}": "{payload.description}". '
        'Reply as JSON: {"priority": "...", "reason": "..."}'
    )
    if llm_raw:
        try:
            parsed = json.loads(llm_raw)
            if parsed.get("priority") in ("Low", "Medium", "High", "Critical"):
                return {"source": "ai", **parsed}
        except Exception:
            pass

    if any(k in text for k in ("security", "auth", "payment", "crash", "data loss", "login")):
        return {
            "source": "heuristic",
            "priority": "Critical",
            "reason": "Touches security, authentication, or core system reliability.",
        }
    if any(k in text for k in ("core", "checkout", "borrow", "api", "sprint", "search")):
        return {
            "source": "heuristic",
            "priority": "High",
            "reason": "Impacts primary user workflow and release goals.",
        }
    return {
        "source": "heuristic",
        "priority": "Medium",
        "reason": "Standard feature scope with moderate delivery risk.",
    }


@router.post("/draft-test-cases")
async def draft_test_cases(
    payload: DraftTestsIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Generates draft test cases for a requirement. Never auto-saves; QA accepts or rejects."""
    req = db.query(Requirement).filter(Requirement.id == payload.requirement_id).first()
    if not req:
        raise HTTPException(status_code=404, detail="Requirement not found.")
    get_project_role(db, req.project_id, user.id)
    criteria = [c.strip() for c in req.acceptance_criteria.split("\n") if c.strip()]

    llm_raw = await _call_llm(
        f'Generate 2 concise test cases for requirement "{req.title}" with criteria {criteria}. '
        'Reply as JSON list: [{"title": "...", "steps": [{"action": "...", "expected_result": "..."}]}]'
    )
    if llm_raw:
        try:
            drafts = json.loads(llm_raw)
            if isinstance(drafts, list) and drafts:
                return {"source": "ai", "requirement_id": req.id, "drafts": drafts}
        except Exception:
            pass

    drafts = [
        {
            "title": f"Verify happy path for {req.title}",
            "steps": [
                {
                    "action": f"Execute main flow for '{req.title}' with valid inputs",
                    "expected_result": criteria[0] if criteria else "Action succeeds without error",
                },
                {
                    "action": "Reload view and confirm persisted state",
                    "expected_result": criteria[1]
                    if len(criteria) > 1
                    else "Updated state is visible",
                },
            ],
        },
        {
            "title": f"Verify validation & error handling for {req.title}",
            "steps": [
                {
                    "action": f"Submit invalid or missing input for '{req.title}'",
                    "expected_result": "Clear validation error is displayed and state is unchanged",
                }
            ],
        },
    ]
    return {"source": "heuristic", "requirement_id": req.id, "drafts": drafts}


@router.post("/sprint-summary")
async def sprint_summary(
    payload: SprintSummaryIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    sprint = db.query(Sprint).filter(Sprint.id == payload.sprint_id).first()
    if not sprint:
        raise HTTPException(status_code=404, detail="Sprint not found.")
    get_project_role(db, sprint.project_id, user.id)

    req_ids = [
        sr.requirement_id
        for sr in db.query(SprintRequirement).filter(SprintRequirement.sprint_id == sprint.id).all()
    ]
    reqs = db.query(Requirement).filter(Requirement.id.in_(req_ids)).all() if req_ids else []
    verified = [r.code for r in reqs if r.derived_status == "VERIFIED"]
    failed = [f"{r.code} ({r.title})" for r in reqs if r.derived_status == "FAILED"]
    waiting = [r.code for r in reqs if r.derived_status == "WAITING_FOR_TESTS"]

    llm_raw = await _call_llm(
        f"Write a 3-sentence executive QA summary for sprint '{sprint.name}' (state: {sprint.state}). "
        f"Verified: {verified}, Failed: {failed}, Waiting: {waiting}."
    )
    if llm_raw:
        return {"source": "ai", "summary": llm_raw.strip()}

    risk = (
        f"Immediate blocker(s): {', '.join(failed)}."
        if failed
        else "No failing requirements detected."
    )
    summary = (
        f"{sprint.name} ({sprint.state}) tracks {len(reqs)} requirement(s): "
        f"{len(verified)} verified, {len(failed)} failed, and {len(waiting)} waiting for tests. "
        f"{risk}"
    )
    return {"source": "heuristic", "summary": summary}
