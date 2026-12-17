from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.db import Base, check_db_health, engine
from app.routers import ai, auth, evidence, projects, requirements, runs, sprints, test_cases
from app.security import SecurityHeadersMiddleware


@asynccontextmanager
async def lifespan(_app: FastAPI):
    Base.metadata.create_all(bind=engine)
    yield


app = FastAPI(
    title="SprintTrace — CENG413 Term Project",
    description="Requirements, Sprints & Tests Tracker with Live Status, RBAC, Evidence & AI Drafts",
    version="2.0.0",
    lifespan=lifespan,
)

app.add_middleware(SecurityHeadersMiddleware)

app.include_router(auth.router)
app.include_router(projects.router)
app.include_router(requirements.router)
app.include_router(test_cases.router)
app.include_router(sprints.router)
app.include_router(runs.router)
app.include_router(evidence.router)
app.include_router(ai.router)

static_dir = Path(__file__).parent / "app" / "static"
app.mount("/static", StaticFiles(directory=static_dir), name="static")


@app.get("/healthz", tags=["Health"])
@app.get("/health", tags=["Health"])
def healthz():
    return {"status": "ok", "service": "sprinttrace"}


@app.get("/readyz", tags=["Health"])
def readyz():
    if not check_db_health():
        raise HTTPException(status_code=503, detail="Database unavailable")
    return {"status": "ready", "database": "connected"}


@app.get("/", include_in_schema=False)
def serve_index():
    return FileResponse(static_dir / "index.html")
