from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import Epic, Project, ProjectMember, User
from app.security import get_current_user, get_project_role, require_project_role
from app.services import ensure_project_writable, log_history

router = APIRouter(prefix="/api", tags=["Projects & Epics"])


class ProjectIn(BaseModel):
    name: str = Field(min_length=1, max_length=150)
    description: str = Field(default="", max_length=1200)


class ArchiveIn(BaseModel):
    is_archived: bool


class EpicIn(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=1200)
    priority: str = Field(default="Medium", pattern="^(Low|Medium|High|Critical)$")


@router.get("/projects")
def list_projects(
    include_archived: bool = True,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    q = (
        db.query(Project, ProjectMember.role)
        .join(ProjectMember, Project.id == ProjectMember.project_id)
        .filter(ProjectMember.user_id == user.id)
    )
    if not include_archived:
        q = q.filter(Project.is_archived.is_(False))
    rows = q.order_by(Project.id.desc()).all()
    return [
        {
            "id": p.id,
            "name": p.name,
            "description": p.description,
            "is_archived": p.is_archived,
            "my_role": role,
        }
        for p, role in rows
    ]


@router.post("/projects", status_code=201)
def create_project(
    payload: ProjectIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    project = Project(
        name=payload.name.strip(),
        description=payload.description.strip(),
        created_by=user.id,
    )
    db.add(project)
    db.flush()
    db.add(ProjectMember(project_id=project.id, user_id=user.id, role="PM"))
    log_history(db, project.id, "PROJECT", project.id, "CREATED", project.name, user.full_name)
    db.commit()
    db.refresh(project)
    return {
        "id": project.id,
        "name": project.name,
        "description": project.description,
        "is_archived": project.is_archived,
        "my_role": "PM",
    }


@router.put("/projects/{project_id}")
def update_project(
    project_id: int,
    payload: ProjectIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    require_project_role(db, project_id, user.id, ["PM"])
    project = ensure_project_writable(db, project_id)
    project.name = payload.name.strip()
    project.description = payload.description.strip()
    log_history(db, project.id, "PROJECT", project.id, "UPDATED", project.name, user.full_name)
    db.commit()
    return {
        "id": project.id,
        "name": project.name,
        "description": project.description,
        "is_archived": project.is_archived,
    }


@router.patch("/projects/{project_id}/archive")
def archive_project(
    project_id: int,
    payload: ArchiveIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    require_project_role(db, project_id, user.id, ["PM"])
    project = db.query(Project).filter(Project.id == project_id).first()
    if not project:
        raise HTTPException(status_code=404, detail="Project not found.")
    project.is_archived = payload.is_archived
    action = "ARCHIVED" if payload.is_archived else "RESTORED"
    log_history(db, project.id, "PROJECT", project.id, action, project.name, user.full_name)
    db.commit()
    return {"id": project.id, "is_archived": project.is_archived}


@router.get("/projects/{project_id}/epics")
def list_epics(
    project_id: int,
    include_archived: bool = False,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    get_project_role(db, project_id, user.id)
    q = db.query(Epic).filter(Epic.project_id == project_id)
    if not include_archived:
        q = q.filter(Epic.is_archived.is_(False))
    epics = q.order_by(Epic.id.asc()).all()
    return [
        {
            "id": e.id,
            "project_id": e.project_id,
            "title": e.title,
            "description": e.description,
            "priority": e.priority,
            "is_archived": e.is_archived,
        }
        for e in epics
    ]


@router.post("/projects/{project_id}/epics", status_code=201)
def create_epic(
    project_id: int,
    payload: EpicIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    require_project_role(db, project_id, user.id, ["PM"])
    ensure_project_writable(db, project_id)
    epic = Epic(
        project_id=project_id,
        title=payload.title.strip(),
        description=payload.description.strip(),
        priority=payload.priority,
    )
    db.add(epic)
    db.flush()
    log_history(
        db,
        project_id,
        "EPIC",
        epic.id,
        "CREATED",
        f"{epic.title} ({epic.priority})",
        user.full_name,
    )
    db.commit()
    db.refresh(epic)
    return {
        "id": epic.id,
        "project_id": epic.project_id,
        "title": epic.title,
        "description": epic.description,
        "priority": epic.priority,
        "is_archived": epic.is_archived,
    }


@router.put("/epics/{epic_id}")
def update_epic(
    epic_id: int,
    payload: EpicIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    epic = db.query(Epic).filter(Epic.id == epic_id).first()
    if not epic:
        raise HTTPException(status_code=404, detail="Epic not found.")
    require_project_role(db, epic.project_id, user.id, ["PM"])
    ensure_project_writable(db, epic.project_id)
    epic.title = payload.title.strip()
    epic.description = payload.description.strip()
    epic.priority = payload.priority
    log_history(db, epic.project_id, "EPIC", epic.id, "UPDATED", epic.title, user.full_name)
    db.commit()
    return {
        "id": epic.id,
        "project_id": epic.project_id,
        "title": epic.title,
        "description": epic.description,
        "priority": epic.priority,
        "is_archived": epic.is_archived,
    }


@router.patch("/epics/{epic_id}/archive")
def archive_epic(
    epic_id: int,
    payload: ArchiveIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    epic = db.query(Epic).filter(Epic.id == epic_id).first()
    if not epic:
        raise HTTPException(status_code=404, detail="Epic not found.")
    require_project_role(db, epic.project_id, user.id, ["PM"])
    ensure_project_writable(db, epic.project_id)
    epic.is_archived = payload.is_archived
    log_history(
        db,
        epic.project_id,
        "EPIC",
        epic.id,
        "ARCHIVED" if payload.is_archived else "RESTORED",
        epic.title,
        user.full_name,
    )
    db.commit()
    return {"id": epic.id, "is_archived": epic.is_archived}
