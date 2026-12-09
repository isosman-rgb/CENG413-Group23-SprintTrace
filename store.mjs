import { empty } from './domain.mjs';

export async function postgresStore(connectionString) {
  const { Pool } = (await import('pg')).default;
  const pool = new Pool({ connectionString, max: 5, connectionTimeoutMillis: 5000, idleTimeoutMillis: 15000 });
  pool.on('error', error => console.error('Idle database connection failed:', error.code));
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS sprinttrace_workspace (
      id integer PRIMARY KEY CHECK (id = 1), data jsonb NOT NULL
    )`);
    await pool.query('INSERT INTO sprinttrace_workspace VALUES (1, $1) ON CONFLICT (id) DO NOTHING', [empty()]);
  } catch (error) {
    await pool.end();
    throw error;
  }
  return {
    async read() {
      const result = await pool.query('SELECT data FROM sprinttrace_workspace WHERE id = 1');
      return result.rows[0].data;
    },
    async mutate(change) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await client.query('SELECT data FROM sprinttrace_workspace WHERE id = 1 FOR UPDATE');
        const data = result.rows[0].data;
        const outcome = change(data);
        await client.query('UPDATE sprinttrace_workspace SET data = $1 WHERE id = 1', [data]);
        await client.query('COMMIT');
        return outcome;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
    async health() { await pool.query('SELECT 1'); },
    close: () => pool.end()
  };
}

export function memoryStore(initial = empty()) {
  let data = structuredClone(initial);
  return {
    async read() { return structuredClone(data); },
    async mutate(change) {
      const next = structuredClone(data);
      const result = change(next);
      data = next;
      return result;
    },
    async health() {},
    async close() {}
  };
}
