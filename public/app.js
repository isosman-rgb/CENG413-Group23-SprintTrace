const $ = id => document.getElementById(id);
const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};

const state = { data: null, projectId: '', view: 'Sprints', sprintId: '', epicId: '', status: '', search: '', testId: '' };
const project = () => state.data?.projects.find(item => item.id === state.projectId);
const inProject = key => state.data[key].filter(item => item.projectId === state.projectId);
const statuses = ['Waiting for tests', 'Failed', 'Verified'];
const priorities = ['Low', 'Medium', 'High', 'Critical'];
const views = ['Sprints', 'Epics', 'Requirements', 'Test cases', 'History'];
const form = $('editor-form');
let saveEditor;
let savingEditor = false;
let requestSequence = 0;
let lastApplied = 0;
let writing = false;

function button(label, action, primary = false) {
  const node = el('button', label, primary ? 'primary' : '');
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

function pill(label) {
  const tone = ['Verified', 'Passed', 'Completed'].includes(label) ? 'good'
    : ['Failed', 'Critical', 'High'].includes(label) ? 'bad'
    : ['Waiting for tests', 'In progress', 'Active', 'Pending'].includes(label) ? 'wait' : '';
  return el('span', label, `pill ${tone}`);
}

function selectOptions(node, options, current) {
  node.replaceChildren(...options.map(([value, label]) => new Option(label, value)));
  node.value = current;
  return node;
}

function selectFilter(label, options, value, change) {
  const node = selectOptions(el('select'), options, value);
  node.setAttribute('aria-label', label);
  node.addEventListener('change', () => change(node.value));
  return node;
}

function field(label, value = '', options = {}) {
  const wrap = el('label', undefined, 'field');
  wrap.append(el('span', label));
  const control = el(options.choices ? 'select' : options.area ? 'textarea' : 'input');
  if (options.choices) selectOptions(control, options.choices, value);
  else control.value = value;
  if (options.required) control.required = true;
  if (options.max) control.maxLength = options.max;
  if (options.area) control.rows = options.rows ?? 3;
  wrap.append(control);
  return { wrap, control };
}

function notify(text, error = false) {
  const node = $('notice');
  node.textContent = text;
  node.hidden = !text;
  node.classList.toggle('error', error);
}

async function api(path, options) {
  const response = await fetch(path, options);
  const value = await response.json();
  if (!response.ok) throw new Error(value.error ?? 'Request failed.');
  return value;
}

function adopt(data, order) {
  if (order < lastApplied) return false;
  lastApplied = order;
  state.data = data;
  return true;
}

async function refresh() {
  const order = ++requestSequence;
  const data = await api('/api/workspace');
  if (state.data && data.history[0]?.id === state.data.history[0]?.id) return;
  if (!writing && adopt(data, order)) {
    if (!project()) state.projectId = data.projects.find(item => !item.archived)?.id ?? data.projects[0]?.id ?? '';
    render();
  }
}

async function command(type, input = {}, id) {
  if (writing) throw new Error('Another change is in progress.');
  writing = true;
  const order = ++requestSequence;
  try {
    const result = await api('/api/commands', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, id, input })
    });
    adopt(result.workspace, order);
    return result.id;
  } finally {
    writing = false;
  }
}

async function act(type, input, id, message) {
  try {
    await command(type, input, id);
    render();
    notify(message);
  } catch (error) {
    render();
    notify(error.message, true);
  }
}

function openEditor(title, fields, save) {
  $('editor-title').textContent = title;
  $('editor-error').hidden = true;
  $('fields').replaceChildren(...fields.map(item => item.wrap ?? item));
  saveEditor = save;
  $('editor').showModal();
}

function recordEditor(collection, record, defaults = {}) {
  const names = { project: 'project', epic: 'epic', requirement: 'requirement', test: 'test case', sprint: 'sprint' };
  const f = {
    name: field('Name', record?.name, { required: true, max: 120 }),
    description: field('Description', record?.description, { area: true, max: 1200 })
  };
  if (collection === 'epic') f.priority = field('Priority', record?.priority ?? 'Medium', { choices: priorities.map(value => [value, value]) });
  if (collection === 'sprint') {
    f.state = field('State', record?.state ?? 'Planned', { choices: ['Planned', 'Active', 'Completed'].map(value => [value, value]) });
  }
  if (collection === 'requirement') {
    const epics = inProject('epics');
    f.epicId = field('Epic', record?.epicId ?? defaults.epicId ?? epics[0]?.id, { choices: epics.map(item => [item.id, item.name]), required: true });
    f.criteria = field('Acceptance criteria · one per line', record?.criteria.join('\n'), { area: true, required: true });
  }
  if (collection === 'test') {
    const requirements = inProject('requirements');
    f.requirementId = field('Requirement', record?.requirementId ?? defaults.requirementId ?? requirements[0]?.id, {
      choices: requirements.map(item => [item.id, item.name]), required: true
    });
  }
  const additional = collection === 'test' ? stepsEditor(record?.steps ?? [{ action: '', expected: '' }]) : null;
  openEditor(`${record ? 'Edit' : 'New'} ${names[collection]}`, [...Object.values(f), ...(additional ? [additional.node] : [])], async () => {
    const input = Object.fromEntries(Object.entries(f).map(([key, item]) => [key, item.control.value]));
    if (f.criteria) input.criteria = input.criteria.split('\n').map(line => line.trim()).filter(Boolean);
    if (additional) input.steps = additional.values();
    input.projectId = state.projectId;
    const id = await command(`${collection}.save`, input, record?.id);
    if (collection === 'project' && !record) {
      Object.assign(state, { projectId: id, view: 'Sprints', sprintId: '', epicId: '', status: '', search: '', testId: '' });
    }
    if (collection === 'sprint') state.sprintId = id;
    if (collection === 'test') state.testId = id;
  });
}

function stepsEditor(initial) {
  const node = el('div', undefined, 'steps-editor');
  const list = el('div', undefined, 'steps-editor');
  const rows = [];
  function draw() {
    rows.forEach((row, index) => {
      row.legend.textContent = `Step ${index + 1}`;
      row.up.disabled = index === 0;
      row.down.disabled = index === rows.length - 1;
      row.remove.disabled = rows.length === 1;
    });
    list.replaceChildren(...rows.map(row => row.node));
    add.disabled = rows.length === 30;
  }
  function append(value = {}) {
    const row = { node: el('fieldset'), legend: el('legend') };
    const move = delta => {
      const index = rows.indexOf(row);
      [rows[index], rows[index + delta]] = [rows[index + delta], rows[index]];
      draw();
      (delta < 0 ? row.up : row.down).focus();
    };
    row.up = button('Move up', () => move(-1));
    row.down = button('Move down', () => move(1));
    row.remove = button('Remove', () => {
      rows.splice(rows.indexOf(row), 1);
      draw();
      add.focus();
    });
    const controls = el('div', undefined, 'step-controls');
    controls.append(row.up, row.down, row.remove);
    row.action = field('Action', value.action, { required: true, max: 350 });
    row.expected = field('Expected result', value.expected, { required: true, max: 350 });
    row.node.append(row.legend, row.action.wrap, row.expected.wrap, controls);
    rows.push(row);
    return row;
  }
  const add = button('Add step', () => {
    const row = append();
    draw();
    row.action.control.focus();
  });
  initial.forEach(append);
  node.append(list, add);
  draw();
  return { node, values: () => rows.map(row => ({ action: row.action.control.value, expected: row.expected.control.value })) };
}

function section(title, actions = []) {
  const node = el('section', undefined, 'panel');
  const heading = el('div', undefined, 'section-head');
  const controls = el('div', undefined, 'actions');
  controls.append(...actions);
  heading.append(el('h2', title), controls);
  node.append(heading);
  return node;
}

function row(title, text, actions = []) {
  const node = el('article', undefined, 'entry');
  const body = el('div');
  const controls = el('div', undefined, 'actions');
  body.append(el('h3', title));
  if (text) body.append(el('p', text, 'subtle'));
  controls.append(...actions);
  node.append(body, controls);
  return { node, body };
}

function details(title, lines) {
  const node = el('details', undefined, 'details');
  const list = el('ol');
  list.append(...lines.map(line => el('li', line)));
  node.append(el('summary', title), list);
  return node;
}

function go(view) {
  state.view = view;
  render();
  [...$('navigation').children].find(node => node.textContent === view)?.focus();
}

function readOnly(control) {
  control.disabled = Boolean(project()?.archived);
  return control;
}

function render() {
  if (!state.data) return;
  const current = project();
  const picker = $('project-select');
  const content = $('content');
  const banner = $('hero');
  const nav = $('navigation');
  picker.disabled = !state.data.projects.length;
  selectOptions(picker, state.data.projects.length
    ? state.data.projects.map(item => [item.id, item.archived ? `${item.name} (archived)` : item.name])
    : [['', 'No projects']], state.projectId);
  banner.replaceChildren();
  const heading = el('div');
  const h1 = el('h1', current?.name ?? 'Project workspace');
  h1.id = 'title';
  heading.append(h1);
  if (current?.description) heading.append(el('p', current.description));
  banner.append(heading);
  nav.replaceChildren();
  content.setAttribute('aria-busy', 'false');
  if (!current) {
    content.replaceChildren(section('Create a project to get started', [button('New project', () => recordEditor('project'), true)]));
    return;
  }
  const actions = el('div', undefined, 'actions');
  if (!current.archived) actions.append(button('Edit project', () => recordEditor('project', current)));
  actions.append(button(current.archived ? 'Restore project' : 'Archive project',
    () => act('project.archive', { archived: !current.archived }, current.id, current.archived ? 'Project restored.' : 'Project archived.')));
  banner.append(actions);
  for (const label of views) {
    const tab = button(label, () => go(label));
    if (label === state.view) tab.setAttribute('aria-current', 'page');
    nav.append(tab);
  }
  const screens = { Sprints: renderSprints, Epics: renderEpics, Requirements: renderRequirements, 'Test cases': renderTests, History: renderHistory };
  content.replaceChildren(...screens[state.view]());
}

function renderEpics() {
  const panel = section('Epics', [readOnly(button('New epic', () => recordEditor('epic'), true))]);
  const items = inProject('epics');
  for (const item of items) {
    const linked = inProject('requirements').filter(requirement => requirement.epicId === item.id).length;
    const entry = row(item.name, item.description, [
      pill(item.priority),
      button(`${linked} requirements`, () => { state.epicId = item.id; state.search = ''; state.status = ''; go('Requirements'); }),
      readOnly(button('Edit', () => recordEditor('epic', item)))
    ]);
    panel.append(entry.node);
  }
  if (!items.length) panel.append(el('p', 'Add an epic before writing requirements.', 'empty'));
  return [panel];
}

function showTest(testId) {
  state.testId = testId;
  go('Test cases');
  $('test-detail')?.focus();
}

function requirementRow(item) {
  const epic = inProject('epics').find(candidate => candidate.id === item.epicId);
  const linked = inProject('tests').filter(test => test.requirementId === item.id);
  const entry = row(item.name, epic?.name, [
    pill(item.status), readOnly(button('Edit', () => recordEditor('requirement', item))),
    readOnly(button('Add test', () => recordEditor('test', undefined, { requirementId: item.id })))
  ]);
  if (item.description) entry.body.append(el('p', item.description));
  entry.body.append(details('Acceptance criteria', item.criteria));
  const trace = el('details', undefined, 'details');
  trace.append(el('summary', `Linked tests (${linked.length})`));
  for (const test of linked) {
    const line = el('p');
    line.append(button(test.name, () => showTest(test.id)), ' ', pill(test.status));
    trace.append(line);
  }
  entry.body.append(trace);
  return entry.node;
}

function renderRequirements() {
  const epics = inProject('epics');
  const add = readOnly(button('New requirement', () => recordEditor('requirement', undefined, { epicId: state.epicId || undefined }), true));
  if (!epics.length) add.disabled = true;
  const panel = section('Requirements', [add]);
  const filters = el('div', undefined, 'filters');
  const search = el('input');
  search.type = 'search';
  search.value = state.search;
  search.placeholder = 'Search requirements';
  search.setAttribute('aria-label', 'Search requirements');
  const list = el('div');
  function fill() {
    const term = state.search.toLowerCase().trim();
    const rows = inProject('requirements').filter(item => (!state.epicId || item.epicId === state.epicId) &&
      (!state.status || item.status === state.status) &&
      (!term || `${item.name} ${item.description} ${item.criteria.join(' ')}`.toLowerCase().includes(term)));
    list.replaceChildren(...rows.map(requirementRow));
    if (!rows.length) list.append(el('p', epics.length ? 'No matching requirements.' : 'Create an epic first.', 'empty'));
  }
  search.addEventListener('input', () => { state.search = search.value; fill(); });
  filters.append(search,
    selectFilter('Filter by epic', [['', 'All epics'], ...epics.map(item => [item.id, item.name])], state.epicId, value => { state.epicId = value; fill(); }),
    selectFilter('Filter by status', [['', 'All statuses'], ...statuses.map(value => [value, value])], state.status, value => { state.status = value; fill(); }));
  panel.append(filters, list);
  fill();
  return [panel];
}

function resultEditor(run, step, index) {
  const result = field('Result', step.result, { choices: ['Pending', 'Passed', 'Failed'].map(value => [value, value]) });
  const evidence = field('Evidence note', step.evidence, { area: true, max: 600 });
  openEditor(`Record step ${index + 1}`, [result, evidence], () => command('run.result', {
    index, result: result.control.value, evidence: evidence.control.value
  }, run.id));
}

function formatDate(at) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(at));
}

function renderTestDetail(test) {
  const current = test.currentRun;
  const open = current?.finishedAt === null;
  const cmd = open
    ? button('End run early', () => act('run.abandon', {}, current.id, 'Run ended. Recorded results remain in history.'))
    : button('Start test run', () => act('run.start', {}, test.id, 'Test run started.'), true);
  const panel = section(test.name, [pill(test.status), readOnly(cmd)]);
  panel.id = 'test-detail';
  panel.tabIndex = -1;
  const requirement = inProject('requirements').find(item => item.id === test.requirementId);
  panel.append(el('p', `Requirement · ${requirement?.name ?? ''}`, 'subtle'));
  if (test.description) panel.append(el('p', test.description));
  const steps = current?.testVersion === test.version ? current.steps : test.steps;
  steps.forEach((step, index) => {
    const controls = [pill(step.result ?? 'Pending')];
    if (open) controls.push(readOnly(button('Record result', () => resultEditor(current, step, index))));
    const entry = row(`${index + 1}. ${step.action}`, `Expected · ${step.expected}`, controls);
    if (step.evidence) entry.body.append(el('p', `Evidence · ${step.evidence}`));
    panel.append(entry.node);
  });
  const previous = state.data.runs.filter(run => run.testId === test.id).slice().reverse();
  if (previous.length) {
    const group = el('details', undefined, 'details');
    group.append(el('summary', `Run history (${previous.length})`));
    for (const run of previous) {
      const label = run.abandoned ? 'Ended early' : run.finishedAt ? 'Completed' : 'Active';
      group.append(details(`${formatDate(run.startedAt)} · ${label}`, run.steps.map(step =>
        `${step.result} · ${step.action}${step.evidence ? ` · ${step.evidence}` : ''}`)));
    }
    panel.append(group);
  }
  return panel;
}

function renderTests() {
  const add = readOnly(button('New test case', () => recordEditor('test'), true));
  if (!inProject('requirements').length) add.disabled = true;
  const panel = section('Test cases', [add]);
  const tests = inProject('tests');
  for (const test of tests) {
    const requirement = inProject('requirements').find(item => item.id === test.requirementId);
    panel.append(row(test.name, requirement?.name, [
      pill(test.status), button('Open test', () => showTest(test.id)),
      readOnly(button('Edit', () => recordEditor('test', test))),
      readOnly(button('Copy', () => act('test.copy', {}, test.id, 'Test case copied.')))
    ]).node);
  }
  if (!tests.length) panel.append(el('p', 'Add a requirement and create a linked test case.', 'empty'));
  const selected = tests.find(test => test.id === state.testId);
  return selected ? [panel, renderTestDetail(selected)] : [panel];
}

function renderSprints() {
  const sprints = inProject('sprints');
  const current = sprints.find(item => item.id === state.sprintId) ?? sprints.find(item => item.state === 'Active') ?? sprints[0];
  const actions = [readOnly(button('New sprint', () => recordEditor('sprint'), true))];
  if (current) {
    actions.unshift(selectFilter('Choose sprint', sprints.map(item => [item.id, item.name]), current.id, value => { state.sprintId = value; render(); }));
    actions.push(readOnly(button('Edit sprint', () => recordEditor('sprint', current))));
  }
  const panel = section('Sprint board', actions);
  if (!current) {
    panel.append(el('p', 'Create a sprint to plan and track requirements.', 'empty'));
    return [panel];
  }

  const requirements = inProject('requirements');
  const assigned = requirements.filter(item => current.requirementIds.includes(item.id));
  const available = requirements.filter(item => !current.requirementIds.includes(item.id));
  const title = el('div', undefined, 'section-head');
  title.append(el('h3', current.name), pill(current.state));
  panel.append(title);
  if (current.description) panel.append(el('p', current.description, 'subtle'));
  const metrics = el('div', undefined, 'stats');
  for (const [label, value] of [['Requirements', assigned.length], ['Verified', assigned.filter(item => item.status === 'Verified').length], ['Failed', assigned.filter(item => item.status === 'Failed').length]]) {
    const metric = el('div', undefined, 'metric');
    metric.append(el('strong', value), el('span', label));
    metrics.append(metric);
  }
  panel.append(metrics);

  if (available.length && !project().archived) {
    const assignment = el('div', undefined, 'section-head');
    const select = selectFilter('Requirement to add', available.map(item => [item.id, item.name]), available[0].id, () => {});
    assignment.append(select, button('Add to sprint', () => act('sprint.requirement', { requirementId: select.value, assigned: true }, current.id, 'Requirement added.')));
    panel.append(assignment);
  }
  const board = el('div', undefined, 'board');
  for (const status of statuses) {
    const lane = el('section', undefined, 'lane');
    lane.append(el('h3', status));
    const matching = assigned.filter(item => item.status === status);
    for (const item of matching) {
      const card = el('article');
      const actions = el('div', undefined, 'actions');
      card.append(el('h3', item.name), el('p', `${item.testCount} linked test${item.testCount === 1 ? '' : 's'}`, 'subtle'));
      actions.append(readOnly(button('Remove', () => act('sprint.requirement', { requirementId: item.id, assigned: false }, current.id, 'Requirement removed from sprint.'))));
      card.append(actions);
      lane.append(card);
    }
    if (!matching.length) lane.append(el('p', 'No requirements', 'subtle'));
    board.append(lane);
  }
  panel.append(board);
  return [panel];
}

function renderHistory() {
  const panel = section('Project history');
  const entries = inProject('history');
  for (const item of entries) {
    const time = el('time', formatDate(item.at), 'subtle');
    time.dateTime = item.at;
    panel.append(row(item.title, item.detail, [time]).node);
  }
  if (!entries.length) panel.append(el('p', 'Changes to this project will appear here.', 'empty'));
  return [panel];
}

$('new-project').addEventListener('click', () => recordEditor('project'));
$('project-select').addEventListener('change', event => {
  Object.assign(state, { projectId: event.target.value, view: 'Sprints', sprintId: '', epicId: '', status: '', search: '', testId: '' });
  notify('');
  render();
});
for (const id of ['close-editor', 'cancel-editor']) $(id).addEventListener('click', () => { if (!savingEditor) $('editor').close(); });
$('editor').addEventListener('cancel', event => { if (savingEditor) event.preventDefault(); });
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (savingEditor) return;
  const submit = form.querySelector('[type=submit]');
  savingEditor = true;
  submit.disabled = true;
  try {
    await saveEditor();
    $('editor').close();
    render();
    notify('Saved.');
  } catch (error) {
    const message = $('editor-error');
    message.textContent = error.message;
    message.hidden = false;
  } finally {
    savingEditor = false;
    submit.disabled = false;
  }
});

refresh().catch(error => {
  $('content').textContent = 'The workspace could not load.';
  $('content').setAttribute('aria-busy', 'false');
  notify(error.message, true);
});
setInterval(() => {
  const focused = document.activeElement;
  if (!state.data || document.hidden || $('editor').open || writing ||
      (focused && ['INPUT', 'SELECT', 'TEXTAREA', 'SUMMARY'].includes(focused.tagName))) return;
  refresh().catch(error => notify(error.message, true));
}, 7000);
