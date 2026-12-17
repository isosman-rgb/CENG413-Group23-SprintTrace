import os

os.environ["DATABASE_URL"] = "sqlite:///./test_sprinttrace.db"
os.environ["JWT_SECRET"] = "test-only-jwt-secret-key"

from fastapi.testclient import TestClient

from app.db import Base, engine
from main import app


def setup_module():
    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)


def teardown_module():
    Base.metadata.drop_all(bind=engine)
    engine.dispose()
    if os.path.exists("test_sprinttrace.db"):
        os.remove("test_sprinttrace.db")


client = TestClient(app)


def _auth_header(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def test_health_and_security_headers():
    r1 = client.get("/healthz")
    assert r1.status_code == 200
    assert r1.headers["x-frame-options"] == "DENY"
    assert r1.headers["x-content-type-options"] == "nosniff"
    assert "content-security-policy" in r1.headers

    r2 = client.get("/readyz")
    assert r2.status_code == 200
    assert r2.json()["status"] == "ready"


def test_full_demo_flow_rbac_403_evidence_and_ai():
    # 1. Register PM and QA
    pm_res = client.post(
        "/api/auth/register",
        json={"full_name": "PM User", "email": "pm@test.local", "password": "password123"},
    )
    assert pm_res.status_code == 201
    pm_token = pm_res.json()["access_token"]

    qa_res = client.post(
        "/api/auth/register",
        json={"full_name": "QA User", "email": "qa@test.local", "password": "password123"},
    )
    assert qa_res.status_code == 201
    qa_token = qa_res.json()["access_token"]

    # 2. PM creates project and adds QA member
    proj = client.post(
        "/api/projects",
        headers=_auth_header(pm_token),
        json={"name": "SprintTrace Demo", "description": "E2E test"},
    ).json()
    pid = proj["id"]

    m_res = client.post(
        f"/api/auth/projects/{pid}/members",
        headers=_auth_header(pm_token),
        json={"email": "qa@test.local", "role": "QA"},
    )
    assert m_res.status_code == 201

    # 3. PM creates Epic & Requirement
    epic = client.post(
        f"/api/projects/{pid}/epics",
        headers=_auth_header(pm_token),
        json={"title": "Auth", "priority": "High"},
    ).json()

    req = client.post(
        f"/api/projects/{pid}/requirements",
        headers=_auth_header(pm_token),
        json={
            "epic_id": epic["id"],
            "title": "User login",
            "acceptance_criteria": ["Valid user logs in", "Invalid user gets 401"],
        },
    ).json()
    assert req["code"] == "REQ-001"
    assert req["derived_status"] == "WAITING_FOR_TESTS"

    # 4. BONUS 1: QA tries to delete requirement -> MUST return 403 Forbidden
    del_res = client.delete(
        f"/api/requirements/{req['id']}", headers=_auth_header(qa_token)
    )
    assert del_res.status_code == 403

    # 5. QA creates Test Case, copies it, and starts a run
    tc = client.post(
        f"/api/projects/{pid}/test-cases",
        headers=_auth_header(qa_token),
        json={
            "requirement_id": req["id"],
            "title": "Login happy path",
            "steps": [
                {"action": "Open login", "expected_result": "Form visible"},
                {"action": "Submit valid creds", "expected_result": "Redirected to dashboard"},
            ],
        },
    ).json()
    assert tc["code"] == "TC-001"

    # 6. PM creates Sprint and assigns Requirement
    sprint = client.post(
        f"/api/projects/{pid}/sprints",
        headers=_auth_header(pm_token),
        json={"name": "Sprint 1", "state": "Active"},
    ).json()
    client.put(
        f"/api/sprints/{sprint['id']}/requirements/{req['id']}",
        headers=_auth_header(pm_token),
    )

    # 7. QA starts run, passes step 1, fails step 2 -> Board updates to FAILED immediately
    run = client.post(
        f"/api/test-cases/{tc['id']}/runs",
        headers=_auth_header(qa_token),
        json={"sprint_id": sprint["id"]},
    ).json()
    step1_id = run["step_results"][0]["id"]
    step2_id = run["step_results"][1]["id"]

    r_pass = client.patch(
        f"/api/step-results/{step1_id}",
        headers=_auth_header(qa_token),
        json={"status": "PASSED", "actual_result": "Form shown"},
    ).json()
    assert r_pass["derived_run_status"] == "IN_PROGRESS"

    r_fail = client.patch(
        f"/api/step-results/{step2_id}",
        headers=_auth_header(qa_token),
        json={"status": "FAILED", "actual_result": "500 error"},
    ).json()
    assert r_fail["derived_run_status"] == "FAILED"
    assert r_fail["derived_requirement_status"] == "FAILED"

    board = client.get(
        f"/api/sprints/{sprint['id']}/board", headers=_auth_header(pm_token)
    ).json()
    assert board["metrics"]["failed"] == 1
    assert len(board["lanes"]["FAILED"]) == 1

    # 8. BONUS 2: Evidence upload (valid PNG + reject invalid type)
    bad_file = client.post(
        f"/api/step-results/{step2_id}/evidence",
        headers=_auth_header(qa_token),
        files={"file": ("evil.exe", b"MZ...", "application/octet-stream")},
    )
    assert bad_file.status_code == 415

    good_file = client.post(
        f"/api/step-results/{step2_id}/evidence",
        headers=_auth_header(qa_token),
        files={"file": ("proof.png", b"\x89PNG\r\n\x1a\nfake", "image/png")},
    )
    assert good_file.status_code == 201
    att_id = good_file.json()["id"]
    dl = client.get(f"/api/evidence/{att_id}", headers=_auth_header(pm_token))
    assert dl.status_code == 200
    assert dl.content.startswith(b"\x89PNG")

    # 9. BONUS 3: AI endpoints return suggestions without auto-saving
    ai_p = client.post(
        "/api/ai/suggest-priority",
        headers=_auth_header(pm_token),
        json={"project_id": pid, "title": "Security login fix", "description": "Auth"},
    )
    assert ai_p.status_code == 200
    assert ai_p.json()["priority"] in ("Low", "Medium", "High", "Critical")

    ai_t = client.post(
        "/api/ai/draft-test-cases",
        headers=_auth_header(qa_token),
        json={"requirement_id": req["id"]},
    )
    assert ai_t.status_code == 200
    assert len(ai_t.json()["drafts"]) >= 1

    ai_s = client.post(
        "/api/ai/sprint-summary",
        headers=_auth_header(pm_token),
        json={"sprint_id": sprint["id"]},
    )
    assert ai_s.status_code == 200
    assert "Sprint 1" in ai_s.json()["summary"]

    # 10. Dashboard & Traceability endpoints
    dash = client.get(f"/api/projects/{pid}/dashboard", headers=_auth_header(pm_token))
    assert dash.status_code == 200
    trace = client.get(f"/api/projects/{pid}/traceability", headers=_auth_header(pm_token))
    assert trace.status_code == 200
    assert trace.json()["coverage_pct"] == 100
