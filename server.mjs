import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execute, InputError, view } from './domain.mjs';
import { memoryStore, postgresStore } from './store.mjs';

const digest = value => createHash('sha256').update(value).digest();
const paths = [
  ['/', 'index.html', 'text/html'],
  ['/styles.css', 'styles.css', 'text/css'],
  ['/app.js', 'app.js', 'text/javascript']
];
const assets = new Map(paths.map(([path, name, mime]) => [path, [readFileSync(new URL(`./public/${name}`, import.meta.url)), mime]]));

async function readCommand(request) {
  if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new InputError('Use Content-Type application/json.', 415);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= 65536) chunks.push(chunk);
  }
  if (size > 65536) throw new InputError('Request exceeds 64 KiB.', 413);
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new InputError('Invalid JSON.'); }
}

export function createApp({ store = memoryStore(), password = '' } = {}) {
  const authorization = password ? digest(`Basic ${Buffer.from(`reviewer:${password}`).toString('base64')}`) : null;

  return createServer(async (request, response) => {
    const send = (code, body, mime = 'application/json', headers = {}) => {
      response.writeHead(code, {
        'Content-Type': `${mime}; charset=utf-8`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        ...headers
      });
      response.end(request.method === 'HEAD' ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };

    try {
      const { pathname } = new URL(request.url, 'http://localhost');
      if (request.method === 'GET' && pathname === '/healthz') {
        try { await store.health(); }
        catch { return send(503, { status: 'database unavailable' }); }
        return send(200, { status: 'ok' });
      }
      if (authorization && !timingSafeEqual(authorization, digest(request.headers.authorization ?? ''))) {
        return send(401, { error: 'Sign in to continue.' }, undefined, { 'WWW-Authenticate': 'Basic realm="SprintTrace", charset="UTF-8"' });
      }
      if (['GET', 'HEAD'].includes(request.method) && assets.has(pathname)) {
        const [body, mime] = assets.get(pathname);
        return send(200, body, mime);
      }
      if (request.method === 'GET' && pathname === '/api/workspace') return send(200, view(await store.read()));
      if (request.method === 'POST' && pathname === '/api/commands') {
        const command = await readCommand(request);
        const result = await store.mutate(data => {
          const outcome = execute(data, command);
          return { ...outcome, workspace: view(data) };
        });
        return send(200, result);
      }
      return send(404, { error: 'Page not found.' });
    } catch (error) {
      if (error instanceof InputError) return send(error.status, { error: error.message });
      console.error(error.code ?? error.message);
      return send(500, { error: 'The server could not complete this request.' });
    }
  });
}

async function addSample(store) {
  await store.mutate(data => {
    const add = (type, input, id) => execute(data, { type, input, id }).id;
    const projectId = add('project.save', { name: 'Campus Library', description: 'Release QA for the student borrowing portal.' });
    const epicId = add('epic.save', { name: 'Book borrowing', projectId, priority: 'High' });
    const requirementId = add('requirement.save', {
      epicId, name: 'Reserve an available book', description: 'A signed-in student reserves a book from the catalogue.',
      criteria: ['The student sees a reservation confirmation.', 'The catalogue reflects the updated availability.']
    });
    const testId = add('test.save', { requirementId, name: 'Reserve an available copy', steps: [
      { action: 'Open a book with one available copy.', expected: 'The Reserve action is available.' },
      { action: 'Select Reserve and check the catalogue.', expected: 'Confirmation is displayed and availability is updated.' }
    ] });
    const sprintId = add('sprint.save', { projectId, name: 'Sprint 1', state: 'Active' });
    add('sprint.requirement', { requirementId, assigned: true }, sprintId);
    const runId = add('run.start', {}, testId);
    add('run.result', { index: 0, result: 'Passed' }, runId);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { DATABASE_URL, APP_PASSWORD = '', NODE_ENV, PORT = '8080', DEMO_DATA } = process.env;
  if (NODE_ENV === 'production' && (!DATABASE_URL || APP_PASSWORD.length < 12)) {
    throw new Error('Production requires DATABASE_URL and APP_PASSWORD (at least 12 characters).');
  }
  const store = DATABASE_URL ? await postgresStore(DATABASE_URL) : memoryStore();
  if (!DATABASE_URL && DEMO_DATA !== '0') await addSample(store);
  const server = createApp({ store, password: APP_PASSWORD });
  server.listen(Number(PORT), '0.0.0.0', () => console.log(`SprintTrace listening on port ${PORT}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => store.close()));
}
