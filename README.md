# SprintTrace — CENG413 Software Quality Standards Term Project

**Group 23:** Ibrahim Abdalmajed · Islam · Sadeq · Imran

SprintTrace is a stateless, DevSecOps-compliant web application for tracking **Epics, Functional Requirements, Sprints, and Test Execution** with live derived statuses, **Role-Based Access Control (403)**, **Database-persisted Evidence Attachments**, **Traceability Matrix**, and **AI Draft Assistance**.

---

## Key Features
* **All 24 Core Features (FR-01 to FR-24):** Projects, Epics with priorities, Requirements with Acceptance Criteria & filters, Test Cases with ordered steps & Copy, Sprints, Live Sprint Board (auto-refresh every 3s), and Audit History.
* **Quality Dashboard & Traceability Matrix:** Displays live requirement/test metrics, coverage percentage, gap analysis (`Epic -> Requirement -> Test Case -> Step -> Result`).
* **Bonus 1 — Roles & Permissions (JWT RBAC):** Project-scoped roles (`PM`, `BA`, `QA`). A `QA` analyst attempting to delete a requirement receives `403 Forbidden`.
* **Bonus 2 — Evidence Attachments:** Upload `PNG`, `JPEG`, or `PDF` (max 2MB) to any test step result. Stored in the database (`BYTEA`/`BLOB`) so files survive container restarts while keeping the app 100% stateless.
* **Bonus 3 — AI Assistant (Accept / Reject):** Priority suggestions, draft test cases, and sprint summaries. Uses `AI_API_KEY` from environment variables only (never in code) and never auto-saves without user confirmation.
* **Stateless UX:** Light/Dark theme and EN/TR language switch stored client-side.

## Engineering & DevSecOps Standards
* **Stateless App:** All persistent data lives in VibeHub PostgreSQL (`DATABASE_URL`).
* **Hardened Container:** Multi-stage `Dockerfile` on pinned `python:3.12.8-slim`, non-root user (`appuser`), port `8080`, `HEALTHCHECK`.
* **Health Probes:** `GET /healthz` (liveness) and `GET /readyz` (database readiness).
* **Security Headers:** Strict `Content-Security-Policy` (no inline scripts/styles), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`.
* **CI/CD Pipeline (`.github/workflows/ci.yml`):**
  1. `ruff` lint & format + `pytest` with `>= 85%` coverage.
  2. `bandit` (SAST) + `pip-audit` (SCA) + `gitleaks` (secret scan).
  3. Docker build + non-root verification + live container smoke test + `Trivy` image scan (`HIGH,CRITICAL`).

## Local Setup & Run
```bash
python -m venv .venv
source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt -r requirements-dev.txt
uvicorn main:app --port 8080 --reload
```
Open `http://localhost:8080` (UI) or `http://localhost:8080/docs` (Swagger API docs).

## Run Tests & Security Checks
```bash
pytest --cov=app
ruff check . && ruff format --check .
bandit -r app main.py -ll
pip-audit -r requirements.txt
```

## Docker Build & Run
```bash
docker build -t sprinttrace .
docker run -p 8080:8080 -e DATABASE_URL="postgresql://..." -e JWT_SECRET="change-me" sprinttrace
```
