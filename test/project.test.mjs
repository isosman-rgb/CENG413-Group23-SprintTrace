import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { empty, execute, requirementStatus, testStatus, view } from '../domain.mjs';
import { memoryStore, postgresStore } from '../store.mjs';
import { createApp } from '../server.mjs';

const submit = (data, type, input, id) => execute(data, { type, input, id }).id;
const steps = [{ action: 'Open page', expected: 'Page opens' }, { action: 'Confirm', expected: 'Done' }];

function fixture(data) {
  const projectId = submit(data, 'project.save', { name: 'Demo' });
  const epicId = submit(data, 'epic.save', { projectId, name: 'Epic', priority: 'High' });
  const requirementId = submit(data, 'requirement.save', { epicId, name: 'Book a copy', criteria: ['Show confirmation'] });
  const testId = submit(data, 'test.save', { requirementId, name: 'Checks reservation', steps });
  const sprintId = submit(data, 'sprint.save', { projectId, name: 'Sprint A', state: 'Active' });
  submit(data, 'sprint.requirement', { requirementId, assigned: true }, sprintId);
  return { projectId, epicId, requirementId, testId, sprintId };
}

test('status precedence and empty lists', () => {
  assert.equal(testStatus(undefined), 'Not run');
  assert.equal(testStatus({ steps: [{ result: 'Pending' }, { result: 'Failed' }] }), 'Failed');
  assert.equal(testStatus({ steps: [{ result: 'Pending' }, { result: 'Passed' }] }), 'In progress');
  assert.equal(testStatus({ steps: [{ result: 'Passed' }, { result: 'Passed' }] }), 'Passed');
  assert.equal(requirementStatus([]), 'Waiting for tests');
  assert.equal(requirementStatus(['Passed', 'Not run']), 'Waiting for tests');
  assert.equal(requirementStatus(['Passed', 'Failed', 'Not run']), 'Failed');
  assert.equal(requirementStatus(['Passed', 'Passed']), 'Verified');
});

test('a failed step flows through to the sprint and a successful retest preserves history', () => {
  const data = empty();
  const { requirementId, testId, sprintId } = fixture(data);
  const first = submit(data, 'run.start', {}, testId);
  submit(data, 'run.result', { index: 0, result: 'Failed', evidence: 'Confirmation missing' }, first);
  const failed = view(data);
  assert.equal(failed.tests[0].status, 'Failed');
  assert.equal(failed.requirements.find(item => item.id === requirementId).status, 'Failed');
  assert.ok(failed.sprints.find(item => item.id === sprintId).requirementIds.includes(requirementId));
  assert.throws(() => submit(data, 'run.start', {}, testId), /active run/);
  submit(data, 'run.abandon', {}, first);
  const second = submit(data, 'run.start', {}, testId);
  for (const index of [0, 1]) submit(data, 'run.result', { index, result: 'Passed' }, second);
  assert.equal(view(data).requirements[0].status, 'Verified');
  assert.equal(data.runs[0].steps[0].evidence, 'Confirmation missing');
  assert.throws(() => submit(data, 'run.result', { index: 0, result: 'Failed' }, second), /closed/);
  assert.ok(view(data).history.some(event => event.detail === 'Step 1 · Failed'));
});

test('copy retains ordered steps and has no run history', () => {
  const data = empty();
  const { testId } = fixture(data);
  const copy = submit(data, 'test.copy', {}, testId);
  const copied = view(data).tests.find(item => item.id === copy);
  assert.deepEqual(copied.steps, steps);
  assert.equal(copied.currentRun, undefined);
  assert.equal(copied.status, 'Not run');
});

test('a changed test definition requires reverification', () => {
  const data = empty();
  const { testId, requirementId } = fixture(data);
  const runId = submit(data, 'run.start', {}, testId);
  const updated = { requirementId, name: 'New order', steps: steps.slice().reverse() };
  assert.throws(() => submit(data, 'test.save', updated, testId), /active run/);
  for (const index of [0, 1]) submit(data, 'run.result', { index, result: 'Passed' }, runId);
  submit(data, 'test.save', updated, testId);
  assert.equal(view(data).requirements[0].status, 'Waiting for tests');
  assert.equal(data.runs[0].steps[0].action, 'Open page');
  assert.equal(data.tests[0].steps[0].action, 'Confirm');
});

test('invalid cross-project assignment and edits to archived projects are rejected', () => {
  const data = empty();
  const first = fixture(data);
  const second = fixture(data);
  assert.throws(() => submit(data, 'sprint.requirement', { requirementId: second.requirementId, assigned: true }, first.sprintId), /this project/);
  submit(data, 'sprint.requirement', { requirementId: first.requirementId, assigned: false }, first.sprintId);
  assert.deepEqual(data.sprints[0].requirementIds, []);
  submit(data, 'project.archive', { archived: true }, first.projectId);
  assert.throws(() => submit(data, 'sprint.save', { name: 'Closed' }, first.sprintId), /archived/);
  submit(data, 'project.archive', { archived: false }, first.projectId);
  submit(data, 'sprint.save', { name: 'Restored', state: 'Completed' }, first.sprintId);
  assert.equal(data.sprints[0].state, 'Completed');
});

test('HTTP serves the UI and protects project data while allowing health checks', async context => {
  const store = memoryStore();
  const password = 'test-Fixture-only';
  const server = createApp({ store, password });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'Content-Type': 'application/json', Authorization: `Basic ${Buffer.from(`reviewer:${password}`).toString('base64')}` };
  assert.equal((await fetch(url + '/healthz')).status, 200);
  assert.equal((await fetch(url + '/api/workspace')).status, 401);
  const html = await fetch(url, { headers });
  assert.match(await html.text(), /SprintTrace/);
  assert.match(html.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  const bad = await fetch(url + '/api/commands', { method: 'POST', headers, body: '{"type":"project.save","input":{"name":""}}' });
  assert.equal(bad.status, 400);
  const good = await fetch(url + '/api/commands', { method: 'POST', headers, body: '{"type":"project.save","input":{"name":"Campus"}}' });
  assert.equal(good.status, 200);
  assert.equal((await good.json()).workspace.projects[0].name, 'Campus');
  const workspace = await (await fetch(url + '/api/workspace', { headers })).json();
  assert.equal(workspace.projects[0].name, 'Campus');
});

test('PostgreSQL stores concurrent writes and survives reconnecting', {
  skip: !process.env.TEST_DATABASE_URL
}, async () => {
  const connection = process.env.TEST_DATABASE_URL;
  const store = await postgresStore(connection);
  const token = crypto.randomUUID();
  try {
    await Promise.all(Array.from({ length: 5 }, (_, index) => store.mutate(data =>
      submit(data, 'project.save', { name: `${token} ${index}` })
    )));
  } finally { await store.close(); }
  const reopened = await postgresStore(connection);
  try {
    const data = await reopened.read();
    assert.equal(data.projects.filter(item => item.name.startsWith(token)).length, 5);
  } finally { await reopened.close(); }
});
