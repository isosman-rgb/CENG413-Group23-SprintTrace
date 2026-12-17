# AI Use Log — CENG413 Group 23 (SprintTrace)

| Date | Member | Tool | Task | What We Changed | One Mistake AI Made |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 2026-12-09 | Team | Gemini | Initial architecture, database schema, and derived status rules | Aligned schema to VibeHub PostgreSQL stateless requirement and added 403 RBAC rules | Initially placed attachments on local disk; we moved them to DB `BYTEA` so they survive restarts |
| 2026-12-17 | Team | Gemini | Full FastAPI backend, strict-CSP frontend, 3-job DevSecOps CI pipeline, and E2E tests | Reviewed every endpoint, verified non-root Docker build, and configured environment variables | *(Record any deployment/VibeHub tweak discovered during release)* |
