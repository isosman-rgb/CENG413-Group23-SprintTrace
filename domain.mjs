import { randomUUID } from 'node:crypto';

export class InputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export const empty = () => ({
  projects: [], epics: [], requirements: [], tests: [], sprints: [], runs: [], history: []
});

const choices = {
  priority: ['Low', 'Medium', 'High', 'Critical'],
  sprint: ['Planned', 'Active', 'Completed'],
  result: ['Pending', 'Passed', 'Failed']
};

function field(value, label, max, required = true) {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) {
    throw new InputError(`${label} must contain ${required ? '1' : '0'}–${max} characters.`);
  }
  return value.trim();
}

function pick(value, options, label) {
  if (!choices[options].includes(value)) throw new InputError(`Choose a valid ${label}.`);
  return value;
}

function list(value, label) {
  if (!Array.isArray(value) || !value.length || value.length > 30) {
    throw new InputError(`Enter 1–30 ${label.toLowerCase()} entries.`);
  }
  return value.map(item => field(item, label, 350));
}

function orderedSteps(value) {
  if (!Array.isArray(value) || !value.length || value.length > 30) {
    throw new InputError('Enter 1–30 test steps.');
  }
  return value.map(step => ({
    action: field(step?.action, 'Step action', 350),
    expected: field(step?.expected, 'Expected result', 350)
  }));
}

function find(data, collection, id) {
  const record = data[collection].find(item => item.id === id);
  if (!record) throw new InputError('Record not found.', 404);
  return record;
}

function latestRun(data, testId) {
  return data.runs.findLast(run => run.testId === testId);
}

export function testStatus(run) {
  if (!run?.steps.length) return 'Not run';
  if (run.steps.some(step => step.result === 'Failed')) return 'Failed';
  if (run.steps.every(step => step.result === 'Passed')) return 'Passed';
  if (run.steps.some(step => step.result === 'Passed')) return 'In progress';
  return 'Not run';
}

export function requirementStatus(statuses) {
  if (statuses.includes('Failed')) return 'Failed';
  if (statuses.length && statuses.every(status => status === 'Passed')) return 'Verified';
  return 'Waiting for tests';
}

export function view(data) {
  const runsByTest = Map.groupBy(data.runs, run => run.testId);
  const tests = data.tests.map(test => {
    const runs = (runsByTest.get(test.id) ?? []).slice().reverse();
    const currentRun = runs[0];
    return { ...test, currentRun, status: currentRun?.testVersion === test.version ? testStatus(currentRun) : 'Not run' };
  });
  const testsByRequirement = Map.groupBy(tests, test => test.requirementId);
  const requirements = data.requirements.map(requirement => {
    const linked = testsByRequirement.get(requirement.id) ?? [];
    return { ...requirement, testCount: linked.length, status: requirementStatus(linked.map(test => test.status)) };
  });
  return { ...data, tests, requirements, history: data.history.slice().reverse() };
}

export function execute(data, command) {
  if (!command || typeof command !== 'object' || Array.isArray(command)) throw new InputError('Invalid command.');
  const { type, id: recordId } = command;
  const input = command.input ?? {};
  const at = new Date().toISOString();
  const add = (collection, values) => {
    const record = { id: randomUUID(), ...values };
    data[collection].push(record);
    return record;
  };
  const project = projectId => {
    const found = find(data, 'projects', projectId);
    if (found.archived) throw new InputError('Restore the archived project before editing it.', 409);
    return found;
  };
  const event = (projectId, title, detail) => add('history', { projectId, title, detail, at });
  const name = () => field(input.name, 'Name', 120);
  const description = () => field(input.description ?? '', 'Description', 1200, false);
  const edit = (collection, record, values) => record ? Object.assign(record, values) : add(collection, values);
  let record;
  let parent;

  switch (type) {
    case 'project.save':
      record = recordId ? project(recordId) : undefined;
      record = edit('projects', record, { name: name(), description: description(), archived: false });
      event(record.id, record.name, recordId ? 'Project updated' : 'Project created');
      break;
    case 'project.archive':
      record = find(data, 'projects', recordId);
      if (typeof input.archived !== 'boolean') throw new InputError('Choose an archive state.');
      if (record.archived === input.archived) return { id: record.id };
      record.archived = input.archived;
      event(record.id, record.name, record.archived ? 'Project archived' : 'Project restored');
      break;
    case 'epic.save':
      record = recordId ? find(data, 'epics', recordId) : undefined;
      parent = project(record?.projectId ?? input.projectId);
      record = edit('epics', record, { projectId: parent.id, name: name(), description: description(), priority: pick(input.priority, 'priority', 'priority') });
      event(parent.id, record.name, recordId ? 'Epic updated' : 'Epic created');
      break;
    case 'requirement.save': {
      record = recordId ? find(data, 'requirements', recordId) : undefined;
      parent = find(data, 'epics', input.epicId);
      project(parent.projectId);
      if (record && record.projectId !== parent.projectId) throw new InputError('Choose an epic in the same project.');
      record = edit('requirements', record, {
        projectId: parent.projectId, epicId: parent.id, name: name(), description: description(),
        criteria: list(input.criteria, 'Acceptance criteria')
      });
      event(parent.projectId, record.name, recordId ? 'Requirement updated' : 'Requirement created');
      break;
    }
    case 'test.save': {
      record = recordId ? find(data, 'tests', recordId) : undefined;
      parent = find(data, 'requirements', input.requirementId);
      project(parent.projectId);
      if (record && record.projectId !== parent.projectId) throw new InputError('Choose a requirement in the same project.');
      const steps = orderedSteps(input.steps);
      const changed = record && (record.requirementId !== parent.id || JSON.stringify(record.steps) !== JSON.stringify(steps));
      if (changed && latestRun(data, record.id)?.finishedAt === null) throw new InputError('Finish or abandon the active run before changing the steps or requirement.', 409);
      record = edit('tests', record, {
        projectId: parent.projectId, requirementId: parent.id, name: name(), description: description(),
        steps, version: record ? record.version + Number(changed) : 1
      });
      event(parent.projectId, record.name, recordId ? 'Test case updated' : 'Test case created');
      break;
    }
    case 'test.copy': {
      const source = find(data, 'tests', recordId);
      project(source.projectId);
      const { id, ...values } = source;
      record = add('tests', { ...values, name: `${source.name.slice(0, 113)} (copy)`, version: 1 });
      event(source.projectId, record.name, 'Test case copied');
      break;
    }
    case 'sprint.save':
      record = recordId ? find(data, 'sprints', recordId) : undefined;
      parent = project(record?.projectId ?? input.projectId);
      record = edit('sprints', record, {
        projectId: parent.id, name: name(), description: description(),
        state: pick(input.state, 'sprint', 'sprint state'), requirementIds: record?.requirementIds ?? []
      });
      event(parent.id, record.name, recordId ? `Sprint updated · ${record.state}` : 'Sprint created');
      break;
    case 'sprint.requirement': {
      record = find(data, 'sprints', recordId);
      parent = find(data, 'requirements', input.requirementId);
      project(record.projectId);
      if (record.projectId !== parent.projectId || typeof input.assigned !== 'boolean') throw new InputError('Choose a requirement in this project and an assignment state.');
      if (input.assigned === record.requirementIds.includes(parent.id)) return { id: record.id };
      if (input.assigned) record.requirementIds.push(parent.id);
      else record.requirementIds = record.requirementIds.filter(id => id !== parent.id);
      event(record.projectId, record.name, `${input.assigned ? 'Assigned' : 'Removed'} requirement · ${parent.name}`);
      break;
    }
    case 'run.start':
      parent = find(data, 'tests', recordId);
      project(parent.projectId);
      if (latestRun(data, parent.id)?.finishedAt === null) throw new InputError('This test already has an active run.', 409);
      record = add('runs', {
        testId: parent.id, testVersion: parent.version, startedAt: at, finishedAt: null, abandoned: false,
        steps: parent.steps.map(step => ({ ...step, result: 'Pending', evidence: '' }))
      });
      event(parent.projectId, parent.name, 'Test run started');
      break;
    case 'run.result': {
      record = find(data, 'runs', recordId);
      parent = find(data, 'tests', record.testId);
      project(parent.projectId);
      if (record.finishedAt !== null) throw new InputError('This run is closed. Start a new run to retest.', 409);
      const step = record.steps[input.index];
      if (!Number.isInteger(input.index) || !step) throw new InputError('Choose a valid step.');
      step.result = pick(input.result, 'result', 'step result');
      step.evidence = field(input.evidence ?? '', 'Evidence note', 600, false);
      if (record.steps.every(item => item.result !== 'Pending')) record.finishedAt = at;
      event(parent.projectId, parent.name, `Step ${input.index + 1} · ${step.result}`);
      break;
    }
    case 'run.abandon':
      record = find(data, 'runs', recordId);
      parent = find(data, 'tests', record.testId);
      project(parent.projectId);
      if (record.finishedAt !== null) throw new InputError('This run is already closed.', 409);
      record.finishedAt = at;
      record.abandoned = true;
      event(parent.projectId, parent.name, 'Test run ended early');
      break;
    default:
      throw new InputError('Unknown action.', 404);
  }

  return { id: record.id };
}
