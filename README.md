# SprintTrace

CENG413 Software Quality Standards · Group 23

SprintTrace tracks work from an epic to a functional requirement, a test case, its ordered steps, and a test run. A recorded result updates the requirement and its sprint board. The app has three workflow areas for the project manager, business analyst, and QA analyst. They use a shared workspace. Role-based permissions, evidence file uploads, and product AI features are outside this implementation. QA can record plain-text evidence with each step.

## Run locally

Requires Node.js 24. For a disposable demo, run:

```sh
npm start
```

Open http://localhost:8080. The demo starts with a sample project and stores changes in memory until the process exits. Set `DEMO_DATA=0` to start with an empty local workspace.

For a durable local environment, install Docker with Compose and set the following values in a local .env file. Replace each placeholder with your own value. Use a URL-safe database password or percent-encode it in the connection URL.

```dotenv
POSTGRES_PASSWORD=<your-local-database-password>
DATABASE_URL=postgresql://sprinttrace:<your-local-database-password>@database:5432/sprinttrace
APP_PASSWORD=<your-reviewer-password-at-least-12-characters>
```

Run `docker compose up --build`. Open http://localhost:8080 and sign in as `reviewer` using your APP_PASSWORD. PostgreSQL persists across app restarts. The database is not exposed on a host port.

## VibeHub deployment

1. Put the repository contents on GitHub and select **Existing repo** in the VibeHub project wizard for **2026 Fall - CENG413**. Give the course evaluator access to the GitHub repository according to the course instructions.
2. Configure a web service that builds the repository's root Dockerfile and routes traffic to port **8080**. Add a PostgreSQL component and link it to the web service. Set `DATABASE_URL` to the PostgreSQL connection string supplied by the linked component. If the platform uses a different environment variable name, map its value to `DATABASE_URL`.
3. Set `APP_PASSWORD` as a service secret with at least 12 characters. The reviewer account uses the username `reviewer`. Use the platform's HTTPS URL when signing in remotely. Share the password separately with authorized reviewers.
4. Configure `GET /healthz` on port **8080** for the health probe. As starting resource settings, use a CPU request of **100m** and limit of **500m**, and a memory request of **128 MiB** and limit of **256 MiB**. Check the service's memory and CPU during the demo.
5. Build and deploy the release. Verify `/healthz`, sign in, and run the demo below. Confirm the project remains available after an app restart. On O’Learn, submit the team’s GitHub repository link in **Project Assignment**.

The container runs as the `node` user and uses a version-pinned Node image. Application data lives in PostgreSQL. Each mutation acquires a row lock while updating the workspace and writes the change and its history in the same transaction. The single workspace row keeps the course implementation small, with one logical workspace per database. It serializes writes within that workspace.

## Functional coverage

| Brief block | Implementation |
| --- | --- |
| FR-01–04 · Projects and epics | Create, edit, archive and restore projects. Create and edit epics with a priority. |
| FR-05–08 · Requirements | Create and edit functional requirements with acceptance criteria. Filter by epic, derived status and text, and see linked tests. |
| FR-09–13 · Test cases | Create, edit and copy a test case linked to a requirement. Add, reorder and remove steps. Each step has an action and an expected result. |
| FR-14–17 · Sprints | Create and edit sprints, move them between Planned, Active and Completed, and add or remove requirements. |
| FR-18–24 · Execution and reporting | Start a run, record step results and evidence notes, derive test and requirement status, view the sprint board, and review run and project history. |

The briefing groups FR numbers by feature block. The table maps the implementation at that same level.

### Status rules

- A failed step makes its test **Failed** immediately, even if other steps are pending.
- A test with every step passed is **Passed**. A partial run with a pass but no failure is **In progress**. An untouched test is **Not run**.
- A requirement with any failed test is **Failed**. With at least one linked test and every linked test passed, it is **Verified**. Otherwise it is **Waiting for tests**.
- Changes to the test procedure or its linked requirement require a new run. Past runs keep the original steps and results. The latest run on the current procedure determines the current status.
- The person recording a result receives updated statuses in the save response. Other open dashboards refresh in the background when the page is idle.

## Tests and pipeline

Run `npm test` locally. Provide `TEST_DATABASE_URL` for a disposable PostgreSQL database to include the persistence and concurrent-write test. The GitHub Actions workflow starts that database, runs the tests, audits production npm dependencies at the High threshold, and builds the container. The local memory demonstration requires no third-party packages. The PostgreSQL deployment installs the exact declared `pg` version.

## Five-minute demo

1. Create a project and an epic. Add a functional requirement and its acceptance criteria.
2. Create a linked test case with two ordered steps and expected results.
3. Create an Active sprint and assign the requirement. Show it under **Waiting for tests**.
4. Open the test case, start a run, and mark one step **Failed**. Return to the board and show that the requirement has moved to **Failed** already.
5. Finish the remaining step or end that run, start a fresh run, and mark both steps **Passed**. Show **Verified** on the sprint board and the first run in test history.

## AI use log

| Tool | Use | Review and change made |
| --- | --- | --- |
| OpenAI Codex | Drafted the application, tests, deployment configuration and README. | The first draft inferred a general release-readiness dashboard from the Blackboard summary. After the complete TermProject briefing arrived, that draft was replaced with the epic, requirement, sprint and test workflow. The original SQLite persistence plan was replaced with PostgreSQL for deployment. |
| OpenAI Codex | Executed local status and HTTP tests and reviewed the course deployment form. | Local results and deployment verification are reported separately. A live deployment and GitHub Actions run are only verified after they are observed on their respective platforms. |
