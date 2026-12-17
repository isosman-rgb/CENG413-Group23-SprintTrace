from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import (
    Epic,
    Project,
    ProjectMember,
    Requirement,
    Sprint,
    SprintRequirement,
    StepResult,
    TestCase,
    TestRun,
    TestStep,
    User,
)
from app.security import (
    create_access_token,
    get_current_user,
    hash_password,
    require_project_role,
    verify_password,
)
from app.services import log_history, recompute_run_and_requirement

router = APIRouter(prefix="/api/auth", tags=["Auth & Roles"])


class RegisterIn(BaseModel):
    full_name: str = Field(min_length=2, max_length=100)
    email: str = Field(min_length=5, max_length=150)
    password: str = Field(min_length=6, max_length=128)


class LoginIn(BaseModel):
    email: str
    password: str


class MemberIn(BaseModel):
    email: str
    role: str = Field(pattern="^(PM|BA|QA)$")


@router.post("/register", status_code=201)
def register(payload: RegisterIn, db: Session = Depends(get_db)):
    email = payload.email.strip().lower()
    if db.query(User).filter(User.email == email).first():
        raise HTTPException(status_code=409, detail="Email is already registered.")
    user = User(
        full_name=payload.full_name.strip(),
        email=email,
        password_hash=hash_password(payload.password),
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    token = create_access_token(user.id, user.email)
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": {"id": user.id, "full_name": user.full_name, "email": user.email},
    }


@router.post("/login")
def login(payload: LoginIn, db: Session = Depends(get_db)):
    email = payload.email.strip().lower()
    user = db.query(User).filter(User.email == email).first()
    if not user or not verify_password(payload.password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid email or password."
        )
    token = create_access_token(user.id, user.email)
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": {"id": user.id, "full_name": user.full_name, "email": user.email},
    }


@router.get("/me")
def me(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    memberships = db.query(ProjectMember).filter(ProjectMember.user_id == user.id).all()
    return {
        "id": user.id,
        "full_name": user.full_name,
        "email": user.email,
        "roles": [{"project_id": m.project_id, "role": m.role} for m in memberships],
    }


@router.post("/projects/{project_id}/members", status_code=201)
def add_project_member(
    project_id: int,
    payload: MemberIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    require_project_role(db, project_id, user.id, ["PM"])
    target = db.query(User).filter(User.email == payload.email.strip().lower()).first()
    if not target:
        raise HTTPException(status_code=404, detail="Target user not found.")
    existing = (
        db.query(ProjectMember)
        .filter(ProjectMember.project_id == project_id, ProjectMember.user_id == target.id)
        .first()
    )
    if existing:
        existing.role = payload.role
    else:
        db.add(ProjectMember(project_id=project_id, user_id=target.id, role=payload.role))
    log_history(
        db,
        project_id,
        "MEMBER",
        target.id,
        "ROLE_ASSIGNED",
        f"{target.full_name} assigned as {payload.role}",
        user.full_name,
    )
    db.commit()
    return {"project_id": project_id, "user_email": target.email, "role": payload.role}


@router.post("/demo-seed")
def seed_demo_workspace(db: Session = Depends(get_db)):
    """Creates demo PM, BA, QA accounts and a sample project for fast live demos."""
    demo_users = [
        ("PM Demo", "pm@sprinttrace.dev", "demo1234", "PM"),
        ("BA Demo", "ba@sprinttrace.dev", "demo1234", "BA"),
        ("QA Demo", "qa@sprinttrace.dev", "demo1234", "QA"),
    ]
    user_objs = {}
    for name, email, pw, role in demo_users:
        u = db.query(User).filter(User.email == email).first()
        if not u:
            u = User(full_name=name, email=email, password_hash=hash_password(pw))
            db.add(u)
            db.flush()
        user_objs[role] = u

    project = db.query(Project).filter(Project.name == "Campus Library Portal").first()
    if not project:
        project = Project(
            name="Campus Library Portal",
            description="Release QA workspace for student book borrowing and returns.",
            created_by=user_objs["PM"].id,
        )
        db.add(project)
        db.flush()
        for role, u in user_objs.items():
            db.add(ProjectMember(project_id=project.id, user_id=u.id, role=role))

        epic = Epic(
            project_id=project.id,
            title="Book Borrowing Flow",
            description="Core reservation and checkout workflows.",
            priority="High",
        )
        db.add(epic)
        db.flush()

        req1 = Requirement(
            code="REQ-001",
            project_id=project.id,
            epic_id=epic.id,
            title="Reserve an available book",
            description="Signed-in students can reserve an available copy from the catalogue.",
            acceptance_criteria="Confirmation message appears\nCatalogue availability decreases by 1",
            created_by=user_objs["BA"].id,
        )
        req2 = Requirement(
            code="REQ-002",
            project_id=project.id,
            epic_id=epic.id,
            title="Receive overdue return reminder",
            description="System notifies students 24h before due date.",
            acceptance_criteria="Reminder email sent 24h prior\nNotification shown in portal",
            created_by=user_objs["BA"].id,
        )
        db.add_all([req1, req2])
        db.flush()

        tc1 = TestCase(
            code="TC-001",
            project_id=project.id,
            requirement_id=req1.id,
            title="Reserve available copy",
            description="Verify reservation updates catalogue.",
            created_by=user_objs["QA"].id,
        )
        db.add(tc1)
        db.flush()

        s1 = TestStep(
            test_case_id=tc1.id,
            step_order=1,
            action="Open a book with 1 available copy",
            expected_result="Reserve button is enabled",
        )
        s2 = TestStep(
            test_case_id=tc1.id,
            step_order=2,
            action="Click Reserve and refresh catalogue",
            expected_result="Confirmation shown and available count is 0",
        )
        db.add_all([s1, s2])
        db.flush()

        sprint = Sprint(
            project_id=project.id,
            name="Sprint 1",
            goal="Deliver core borrowing flow",
            state="Active",
        )
        db.add(sprint)
        db.flush()
        db.add(SprintRequirement(sprint_id=sprint.id, requirement_id=req1.id))
        db.add(SprintRequirement(sprint_id=sprint.id, requirement_id=req2.id))

        run = TestRun(
            test_case_id=tc1.id, sprint_id=sprint.id, executed_by=user_objs["QA"].id
        )
        db.add(run)
        db.flush()
        db.add_all(
            [
                StepResult(
                    test_run_id=run.id,
                    test_step_id=s1.id,
                    step_order=1,
                    action_snapshot=s1.action,
                    expected_snapshot=s1.expected_result,
                    status="PASSED",
                    actual_result="Button enabled as expected",
                ),
                StepResult(
                    test_run_id=run.id,
                    test_step_id=s2.id,
                    step_order=2,
                    action_snapshot=s2.action,
                    expected_snapshot=s2.expected_result,
                    status="PENDING",
                    actual_result="",
                ),
            ]
        )
        db.flush()
        recompute_run_and_requirement(db, run)
        log_history(
            db, project.id, "PROJECT", project.id, "CREATED", "Demo workspace seeded", "System"
        )
        db.commit()

    return {
        "message": "Demo accounts ready",
        "accounts": [
            {"role": "PM", "email": "pm@sprinttrace.dev", "password": "demo1234"},
            {"role": "BA", "email": "ba@sprinttrace.dev", "password": "demo1234"},
            {"role": "QA", "email": "qa@sprinttrace.dev", "password": "demo1234"},
        ],
    }
