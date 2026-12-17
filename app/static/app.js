const $ = id => document.getElementById(id);
const el = (tag, text, cls) => {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = text;
  if (cls) n.className = cls;
  return n;
};

const i18n = {
  en: {
    Dashboard: "Dashboard", Sprints: "Sprint Board", Traceability: "Traceability",
    Epics: "Epics", Requirements: "Requirements", Tests: "Test Cases", History: "History",
    signIn: "Sign in", signOut: "Sign out", newProject: "New project"
  },
  tr: {
    Dashboard: "Panel", Sprints: "Sprint Panosu", Traceability: "İzlenebilirlik",
    Epics: "Epicler", Requirements: "Gereksinimler", Tests: "Test Senaryoları", History: "Geçmiş",
    signIn: "Giriş", signOut: "Çıkış", newProject: "Yeni proje"
  }
};

const state = {
  token: localStorage.getItem("st_token") || "",
  user: null,
  projects: [],
  projectId: null,
  view: "Dashboard",
  sprintId: null,
  lang: localStorage.getItem("st_lang") || "en",
  theme: localStorage.getItem("st_theme") || "light",
  gapsOnly: false
};

document.documentElement.dataset.theme = state.theme;
let saveEditorFn = null;

function t(k) { return i18n[state.lang]?.[k] || k; }

function notify(msg, isError = false) {
  const n = $("notice");
  n.textContent = msg;
  n.hidden = !msg;
  n.classList.toggle("error", isError);
}

function pill(text) {
  const s = String(text || "");
  const tone = ["VERIFIED", "PASSED", "Completed"].includes(s) ? "good"
    : ["FAILED", "Critical", "High"].includes(s) ? "bad"
    : ["WAITING_FOR_TESTS", "IN_PROGRESS", "Active", "PENDING"].includes(s) ? "wait" : "";
  return el("span", s.replaceAll("_", " "), `pill ${tone}`);
}

function btn(label, onClick, cls = "") {
  const b = el("button", label, cls);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

async function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (state.token) headers["Authorization"] = `Bearer ${state.token}`;
  if (!(opts.body instanceof FormData) && opts.body && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(path, { ...opts, headers });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || `Request failed (${res.status})`);
  return data;
}

function openModal(title, fieldNodes, onSave) {
  $("editor-title").textContent = title;
  $("editor-error").hidden = true;
  $("fields").replaceChildren(...fieldNodes);
  saveEditorFn = onSave;
  $("editor").showModal();
}

function inputField(label, value = "", opts = {}) {
  const wrap = el("label", undefined, "field");
  wrap.append(el("span", label));
  const ctrl = el(opts.choices ? "select" : opts.area ? "textarea" : "input");
  if (opts.type) ctrl.type = opts.type;
  if (opts.required) ctrl.required = true;
  if (opts.choices) {
    opts.choices.forEach(([v, l]) => ctrl.append(new Option(l, v)));
    ctrl.value = value;
  } else {
    ctrl.value = value;
  }
  if (opts.area) ctrl.rows = opts.rows || 3;
  wrap.append(ctrl);
  return { wrap, ctrl };
}

function openAuthModal() {
  const email = inputField("Email", "pm@sprinttrace.dev", { type: "email", required: true });
  const pass = inputField("Password", "demo1234", { type: "password", required: true });
  const seedBtn = btn("Seed Demo (PM / BA / QA)", async () => {
    try {
      await api("/api/auth/demo-seed", { method: "POST" });
      notify("Demo accounts ready! Login with pm@ / ba@ / qa@sprinttrace.dev (pass: demo1234)");
    } catch (e) { notify(e.message, true); }
  });
  const regBtn = btn("Register New Account", () => openRegisterModal());
  const tools = el("div", undefined, "actions");
  tools.append(seedBtn, regBtn);
  openModal("Sign in to SprintTrace", [email.wrap, pass.wrap, tools], async () => {
    const res = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: email.ctrl.value, password: pass.ctrl.value })
    });
    state.token = res.access_token;
    localStorage.setItem("st_token", state.token);
    await bootstrap();
  });
}

function openRegisterModal() {
  const name = inputField("Full name", "", { required: true });
  const email = inputField("Email", "", { type: "email", required: true });
  const pass = inputField("Password (min 6 chars)", "", { type: "password", required: true });
  openModal("Create account", [name.wrap, email.wrap, pass.wrap], async () => {
    const res = await api("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({
        full_name: name.ctrl.value, email: email.ctrl.value, password: pass.ctrl.value
      })
    });
    state.token = res.access_token;
    localStorage.setItem("st_token", state.token);
    await bootstrap();
  });
}

function currentProject() {
  return state.projects.find(p => p.id === Number(state.projectId)) || null;
}

async function bootstrap() {
  $("lang-toggle").textContent = state.lang === "en" ? "TR" : "EN";
  $("new-project").textContent = t("newProject");
  if (!state.token) {
    state.user = null;
    state.projects = [];
    $("auth-btn").textContent = t("signIn");
    $("role-badge").hidden = true;
    renderLoggedOut();
    return;
  }
  try {
    state.user = await api("/api/auth/me");
    state.projects = await api("/api/projects");
    $("auth-btn").textContent = `${state.user.full_name} · ${t("signOut")}`;
    if (!currentProject() && state.projects.length) state.projectId = state.projects[0].id;
    renderShell();
    await renderView();
  } catch (e) {
    state.token = "";
    localStorage.removeItem("st_token");
    renderLoggedOut();
  }
}

function renderLoggedOut() {
  $("hero").replaceChildren(el("div", "SprintTrace — Sign in or seed demo workspace to begin."));
  $("navigation").replaceChildren();
  const p = el("section", undefined, "panel");
  p.append(
    el("h2", "Welcome to SprintTrace"),
    el("p", "Track Epics, Requirements, Sprints, Test Execution, Evidence Attachments & AI Drafts.", "subtle"),
    el("div", undefined, "actions")
  );
  p.lastChild.append(btn("Sign in / Demo Seed", openAuthModal, "primary"));
  $("content").replaceChildren(p);
}

function renderShell() {
  const picker = $("project-select");
  picker.replaceChildren(...(state.projects.length
    ? state.projects.map(p => new Option(p.is_archived ? `${p.name} (archived)` : p.name, p.id))
    : [new Option("No projects", "")]));
  if (state.projectId) picker.value = String(state.projectId);

  const proj = currentProject();
  const badge = $("role-badge");
  if (proj) {
    badge.textContent = `Role: ${proj.my_role}`;
    badge.hidden = false;
  } else {
    badge.hidden = true;
  }

  const hero = $("hero");
  hero.replaceChildren();
  const head = el("div");
  const h1 = el("h1", proj ? proj.name : "Create your first project");
  h1.id = "title";
  head.append(h1);
  if (proj?.description) head.append(el("p", proj.description));
  hero.append(head);

  const nav = $("navigation");
  nav.replaceChildren();
  if (!proj) return;
  ["Dashboard", "Sprints", "Traceability", "Epics", "Requirements", "Tests", "History"].forEach(v => {
    const b = btn(t(v), () => { state.view = v; renderShell(); renderView(); });
    if (v === state.view) b.setAttribute("aria-current", "page");
    nav.append(b);
  });
}

async function renderView() {
  const proj = currentProject();
  if (!proj) {
    const p = el("section", undefined, "panel");
    p.append(el("p", "Create a project to get started."));
    $("content").replaceChildren(p);
    return;
  }
  const map = {
    Dashboard: renderDashboard,
    Sprints: renderSprintBoard,
    Traceability: renderTraceability,
    Epics: renderEpics,
    Requirements: renderRequirements,
    Tests: renderTests,
    History: renderHistory
  };
  try {
    await map[state.view](proj);
  } catch (e) {
    notify(e.message, true);
  }
}

async function renderDashboard(proj) {
  const d = await api(`/api/projects/${proj.id}/dashboard`);
  const wrap = el("section", undefined, "panel");
  wrap.append(el("h2", "Project Quality Dashboard"));
  const stats = el("div", undefined, "stats");
  [
    ["Requirements", d.requirements_total],
    ["Verified", d.requirement_counts.VERIFIED],
    ["Failed", d.requirement_counts.FAILED],
    ["Test Coverage", `${d.coverage_pct}%`]
  ].forEach(([l, v]) => {
    const m = el("div", undefined, "metric");
    m.append(el("strong", String(v)), el("span", l));
    stats.append(m);
  });
  wrap.append(stats);

  const att = el("section", undefined, "panel");
  att.append(el("h3", "Requirements Needing Attention"));
  if (!d.needs_attention.length) {
    att.append(el("p", "All requirements are covered and passing!", "subtle"));
  } else {
    d.needs_attention.forEach(item => {
      const row = el("div", undefined, "entry");
      row.append(el("div", `${item.code} · ${item.title}`), pill(item.reason));
      att.append(row);
    });
  }
  $("content").replaceChildren(wrap, att);
}

async function renderSprintBoard(proj) {
  const sprints = await api(`/api/projects/${proj.id}/sprints`);
  const panel = el("section", undefined, "panel");
  const head = el("div", undefined, "section-head");
  const acts = el("div", undefined, "actions");
  acts.append(btn("New sprint", () => {
    const name = inputField("Sprint name", "", { required: true });
    const goal = inputField("Goal", "", { area: true });
    const st = inputField("State", "Active", { choices: [["Planned", "Planned"], ["Active", "Active"], ["Completed", "Completed"]] });
    openModal("New Sprint", [name.wrap, goal.wrap, st.wrap], async () => {
      const created = await api(`/api/projects/${proj.id}/sprints`, {
        method: "POST", body: JSON.stringify({ name: name.ctrl.value, goal: goal.ctrl.value, state: st.ctrl.value })
      });
      state.sprintId = created.id;
      await renderView();
    });
  }, "primary"));

  const current = sprints.find(s => s.id === Number(state.sprintId)) || sprints.find(s => s.state === "Active") || sprints[0];
  if (current) {
    state.sprintId = current.id;
    const sel = el("select");
    sprints.forEach(s => sel.append(new Option(`${s.name} (${s.state})`, s.id)));
    sel.value = String(current.id);
    sel.addEventListener("change", () => { state.sprintId = Number(sel.value); renderView(); });
    acts.prepend(sel);
    acts.append(btn("AI Sprint Summary", async () => {
      const res = await api("/api/ai/sprint-summary", { method: "POST", body: JSON.stringify({ sprint_id: current.id }) });
      const box = el("div", undefined, "ai-box");
      box.append(el("strong", `AI Summary (${res.source}): `), el("p", res.summary));
      panel.append(box);
    }));
  }
  head.append(el("h2", "Live Sprint Board"), acts);
  panel.append(head);

  if (!current) {
    panel.append(el("p", "Create a sprint to start tracking requirements.", "subtle"));
    $("content").replaceChildren(panel);
    return;
  }

  const boardData = await api(`/api/sprints/${current.id}/board`);
  const bar = el("div", undefined, "progress-bar");
  const fill = el("div", undefined, "progress-fill");
  fill.style.width = `${boardData.metrics.progress_pct}%`;
  bar.append(fill);
  panel.append(el("p", `Progress: ${boardData.metrics.progress_pct}% (${boardData.metrics.verified}/${boardData.metrics.total} verified)`, "subtle"), bar);

  const reqs = await api(`/api/projects/${proj.id}/requirements`);
  const unassigned = reqs.filter(r => !current.requirement_ids.includes(r.id));
  if (unassigned.length && current.state !== "Completed") {
    const addRow = el("div", undefined, "section-head");
    const rSel = el("select");
    unassigned.forEach(r => rSel.append(new Option(`${r.code} · ${r.title}`, r.id)));
    addRow.append(rSel, btn("Assign to sprint", async () => {
      await api(`/api/sprints/${current.id}/requirements/${rSel.value}`, { method: "PUT" });
      await renderView();
    }));
    panel.append(addRow);
  }

  const board = el("div", undefined, "board");
  [["WAITING_FOR_TESTS", "Waiting for tests"], ["FAILED", "Failed"], ["VERIFIED", "Verified"]].forEach(([key, label]) => {
    const lane = el("div", undefined, "lane");
    lane.append(el("h3", `${label} (${boardData.lanes[key].length})`));
    boardData.lanes[key].forEach(item => {
      const card = el("article");
      card.append(el("strong", `${item.code} · ${item.title}`), el("p", `${item.test_count} linked test(s)`, "subtle"));
      lane.append(card);
    });
    board.append(lane);
  });
  panel.append(board);
  $("content").replaceChildren(panel);
}

async function renderTraceability(proj) {
  const data = await api(`/api/projects/${proj.id}/traceability?gaps_only=${state.gapsOnly}`);
  const panel = el("section", undefined, "panel");
  const head = el("div", undefined, "section-head");
  const gapBtn = btn(state.gapsOnly ? "Show All" : "Show Gaps Only (No Tests)", () => {
    state.gapsOnly = !state.gapsOnly;
    renderView();
  });
  head.append(el("h2", `Traceability Matrix · Coverage ${data.coverage_pct}%`), gapBtn);
  panel.append(head);

  const wrap = el("div", undefined, "table-wrap");
  const table = el("table");
  table.innerHTML = "<thead><tr><th>Epic</th><th>Requirement</th><th>Status</th><th>Linked Test Cases & Steps</th></tr></thead>";
  const tbody = el("tbody");
  data.rows.forEach(r => {
    const tr = el("tr");
    tr.append(
      el("td", `${r.epic_title} (${r.epic_priority})`),
      el("td", `${r.requirement_code} · ${r.requirement_title}`),
      (() => { const td = el("td"); td.append(pill(r.requirement_status)); return td; })(),
      (() => {
        const td = el("td");
        if (!r.test_cases.length) td.append(pill("NO TESTS"));
        r.test_cases.forEach(tc => {
          const d = el("div");
          d.append(el("strong", `${tc.code} ${tc.title} `), pill(tc.status));
          td.append(d);
        });
        return td;
      })()
    );
    tbody.append(tr);
  });
  table.append(tbody);
  wrap.append(table);
  panel.append(wrap);
  $("content").replaceChildren(panel);
}

async function renderEpics(proj) {
  const epics = await api(`/api/projects/${proj.id}/epics`);
  const panel = el("section", undefined, "panel");
  const head = el("div", undefined, "section-head");
  head.append(el("h2", "Epics"), btn("New epic", () => {
    const title = inputField("Title", "", { required: true });
    const desc = inputField("Description", "", { area: true });
    const prio = inputField("Priority", "Medium", { choices: [["Low", "Low"], ["Medium", "Medium"], ["High", "High"], ["Critical", "Critical"]] });
    const aiBtn = btn("AI Suggest Priority", async () => {
      const res = await api("/api/ai/suggest-priority", {
        method: "POST", body: JSON.stringify({ project_id: proj.id, title: title.ctrl.value, description: desc.ctrl.value })
      });
      prio.ctrl.value = res.priority;
      notify(`AI suggested ${res.priority}: ${res.reason} (click Save to Accept, Cancel to Reject)`);
    });
    openModal("New Epic", [title.wrap, desc.wrap, prio.wrap, aiBtn], async () => {
      await api(`/api/projects/${proj.id}/epics`, {
        method: "POST", body: JSON.stringify({ title: title.ctrl.value, description: desc.ctrl.value, priority: prio.ctrl.value })
      });
      await renderView();
    });
  }, "primary"));
  panel.append(head);
  epics.forEach(e => {
    const row = el("div", undefined, "entry");
    row.append(el("div", `${e.title} — ${e.description}`), pill(e.priority));
    panel.append(row);
  });
  $("content").replaceChildren(panel);
}

async function renderRequirements(proj) {
  const [epics, reqs] = await Promise.all([
    api(`/api/projects/${proj.id}/epics`),
    api(`/api/projects/${proj.id}/requirements`)
  ]);
  const panel = el("section", undefined, "panel");
  const head = el("div", undefined, "section-head");
  head.append(el("h2", "Requirements"), btn("New requirement", () => {
    const epicSel = inputField("Epic", String(epics[0]?.id || ""), { choices: epics.map(e => [String(e.id), e.title]), required: true });
    const title = inputField("Title", "", { required: true });
    const desc = inputField("Description", "", { area: true });
    const crit = inputField("Acceptance criteria (one per line)", "", { area: true, required: true });
    openModal("New Requirement", [epicSel.wrap, title.wrap, desc.wrap, crit.wrap], async () => {
      await api(`/api/projects/${proj.id}/requirements`, {
        method: "POST",
        body: JSON.stringify({
          epic_id: Number(epicSel.ctrl.value), title: title.ctrl.value,
          description: desc.ctrl.value, acceptance_criteria: crit.ctrl.value.split("\n")
        })
      });
      await renderView();
    });
  }, "primary"));
  panel.append(head);

  reqs.forEach(r => {
    const row = el("div", undefined, "entry");
    const info = el("div");
    info.append(el("h3", `${r.code} · ${r.title}`), el("p", `${r.epic_title} · ${r.linked_tests.length} test(s)`, "subtle"));
    const acts = el("div", undefined, "actions");
    acts.append(
      pill(r.derived_status),
      btn("AI Draft Tests", async () => {
        const res = await api("/api/ai/draft-test-cases", { method: "POST", body: JSON.stringify({ requirement_id: r.id }) });
        const draft = res.drafts[0];
        const box = el("div", undefined, "ai-box");
        box.append(el("strong", `AI Draft (${res.source}): ${draft.title}`));
        const accept = btn("Accept & Create Test", async () => {
          await api(`/api/projects/${proj.id}/test-cases`, {
            method: "POST", body: JSON.stringify({ requirement_id: r.id, title: draft.title, steps: draft.steps })
          });
          notify("AI draft accepted and saved as test case.");
          await renderView();
        }, "primary");
        const reject = btn("Reject", () => box.remove());
        const bRow = el("div", undefined, "actions");
        bRow.append(accept, reject);
        box.append(bRow);
        info.append(box);
      }),
      btn("Delete", async () => {
        try {
          await api(`/api/requirements/${r.id}`, { method: "DELETE" });
          notify("Requirement deleted.");
          await renderView();
        } catch (err) {
          notify(err.message, true);
        }
      }, "danger")
    );
    row.append(info, acts);
    panel.append(row);
  });
  $("content").replaceChildren(panel);
}

async function renderTests(proj) {
  const [reqs, tcs, runs] = await Promise.all([
    api(`/api/projects/${proj.id}/requirements`),
    api(`/api/projects/${proj.id}/test-cases`),
    api(`/api/projects/${proj.id}/runs`)
  ]);
  const panel = el("section", undefined, "panel");
  const head = el("div", undefined, "section-head");
  head.append(el("h2", "Test Cases & Execution"), btn("New test case", () => {
    const reqSel = inputField("Requirement", String(reqs[0]?.id || ""), { choices: reqs.map(r => [String(r.id), `${r.code} ${r.title}`]), required: true });
    const title = inputField("Title", "", { required: true });
    const s1a = inputField("Step 1 Action", "", { required: true });
    const s1e = inputField("Step 1 Expected", "", { required: true });
    openModal("New Test Case", [reqSel.wrap, title.wrap, s1a.wrap, s1e.wrap], async () => {
      await api(`/api/projects/${proj.id}/test-cases`, {
        method: "POST",
        body: JSON.stringify({
          requirement_id: Number(reqSel.ctrl.value), title: title.ctrl.value,
          steps: [{ action: s1a.ctrl.value, expected_result: s1e.ctrl.value }]
        })
      });
      await renderView();
    });
  }, "primary"));
  panel.append(head);

  tcs.forEach(tc => {
    const row = el("div", undefined, "entry");
    const info = el("div");
    info.append(el("h3", `${tc.code} · ${tc.title}`), el("p", `${tc.requirement_code} · ${tc.steps.length} step(s)`, "subtle"));
    const acts = el("div", undefined, "actions");
    acts.append(
      pill(tc.derived_status),
      btn("Copy", async () => { await api(`/api/test-cases/${tc.id}/copy`, { method: "POST" }); await renderView(); }),
      btn("Start Run", async () => { await api(`/api/test-cases/${tc.id}/runs`, { method: "POST", body: "{}" }); await renderView(); }, "primary")
    );
    row.append(info, acts);
    panel.append(row);
  });

  const runsPanel = el("section", undefined, "panel");
  runsPanel.append(el("h2", "Recent Test Runs (Record Results & Evidence)"));
  runs.slice(0, 6).forEach(run => {
    const box = el("div", undefined, "entry");
    const left = el("div");
    left.append(el("h3", `${run.test_case_code} · ${run.test_case_title}`), pill(run.derived_status));
    run.step_results.forEach(sr => {
      const sRow = el("div", undefined, "actions");
      sRow.append(
        el("span", `Step ${sr.step_order}: ${sr.action}`),
        pill(sr.status),
        btn("Pass", async () => {
          await api(`/api/step-results/${sr.id}`, { method: "PATCH", body: JSON.stringify({ status: "PASSED", actual_result: "Passed" }) });
          await renderView();
        }),
        btn("Fail", async () => {
          await api(`/api/step-results/${sr.id}`, { method: "PATCH", body: JSON.stringify({ status: "FAILED", actual_result: "Failed during test" }) });
          await renderView();
        }, "danger"),
        btn("Attach Evidence", () => {
          const f = inputField("Screenshot / PDF (max 2MB)", "", { type: "file", required: true });
          openModal("Upload Evidence", [f.wrap], async () => {
            const fd = new FormData();
            fd.append("file", f.ctrl.files[0]);
            await api(`/api/step-results/${sr.id}/evidence`, { method: "POST", body: fd });
            notify("Evidence uploaded & stored in database.");
            await renderView();
          });
        })
      );
      sr.attachments.forEach(a => {
        sRow.append(el("span", `📎 ${a.file_name}`, "pill"));
      });
      left.append(sRow);
    });
    box.append(left);
    runsPanel.append(box);
  });
  $("content").replaceChildren(panel, runsPanel);
}

async function renderHistory(proj) {
  const logs = await api(`/api/projects/${proj.id}/history`);
  const panel = el("section", undefined, "panel");
  panel.append(el("h2", "Audit History"));
  logs.forEach(h => {
    const row = el("div", undefined, "entry");
    row.append(el("div", `[${h.entity_type}] ${h.action} — ${h.detail}`), el("span", `${h.actor_name}`, "subtle"));
    panel.append(row);
  });
  $("content").replaceChildren(panel);
}

$("auth-btn").addEventListener("click", () => {
  if (state.token) {
    state.token = "";
    localStorage.removeItem("st_token");
    bootstrap();
  } else {
    openAuthModal();
  }
});
$("new-project").addEventListener("click", () => {
  if (!state.token) return openAuthModal();
  const name = inputField("Project name", "", { required: true });
  const desc = inputField("Description", "", { area: true });
  openModal("New Project", [name.wrap, desc.wrap], async () => {
    const p = await api("/api/projects", { method: "POST", body: JSON.stringify({ name: name.ctrl.value, description: desc.ctrl.value }) });
    state.projectId = p.id;
    await bootstrap();
  });
});
$("project-select").addEventListener("change", e => { state.projectId = Number(e.target.value); renderShell(); renderView(); });
$("lang-toggle").addEventListener("click", () => {
  state.lang = state.lang === "en" ? "tr" : "en";
  localStorage.setItem("st_lang", state.lang);
  bootstrap();
});
$("theme-toggle").addEventListener("click", () => {
  state.theme = state.theme === "light" ? "dark" : "light";
  localStorage.setItem("st_theme", state.theme);
  document.documentElement.dataset.theme = state.theme;
});
["close-editor", "cancel-editor"].forEach(id => $(id).addEventListener("click", () => $("editor").close()));
$("editor-form").addEventListener("submit", async e => {
  e.preventDefault();
  try {
    await saveEditorFn();
    $("editor").close();
  } catch (err) {
    $("editor-error").textContent = err.message;
    $("editor-error").hidden = false;
  }
});

// Auto-refresh live board every 3 seconds (FR-23)
setInterval(() => {
  if (state.token && state.view === "Sprints" && !$("editor").open && !document.hidden) {
    renderView();
  }
}, 3000);

bootstrap();
