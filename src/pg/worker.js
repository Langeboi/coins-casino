// Runs inside a worker thread. Owns one Postgres connection and answers queries from the main thread, which
// waits for each answer synchronously (see client.js). One connection per process is enough: the app's
// database code is synchronous, so the main thread never has two queries in flight.
const { workerData } = require('node:worker_threads');
const pg = require('pg');

// Same JavaScript types the SQLite driver returns: 64-bit integers and NUMERIC (SUM, AVG) as numbers.
pg.types.setTypeParser(20, (v) => Number(v)); // int8
pg.types.setTypeParser(1700, (v) => Number(v)); // numeric

const { url, port, flag, searchPath, appName } = workerData;
const state = new Int32Array(flag);
let client = null;
let dead = null;

function reply(msg) {
  port.postMessage(msg);
  Atomics.store(state, 0, 1);
  Atomics.notify(state, 0);
}

const errOut = (e) => ({ error: { message: e.message, code: e.code, detail: e.detail, constraint: e.constraint, table: e.table } });

async function connect() {
  client = new pg.Client({ connectionString: url, application_name: appName });
  // A lost connection is fatal: transactions and the engine lock live on it, so the main thread is told and
  // the process exits (pm2 / docker restart it on a fresh connection).
  client.on('error', (e) => { dead = e; });
  await client.connect();
  if (searchPath) await client.query(`SET search_path TO ${searchPath}`);
}

port.on('message', async (m) => {
  try {
    if (dead) throw Object.assign(new Error(`Postgres connection lost: ${dead.message}`), { code: 'CONNECTION_LOST' });
    if (m.op === 'connect') { await connect(); return reply({ ok: true }); }
    if (m.op === 'close') { await client?.end().catch(() => {}); return reply({ ok: true }); }
    if (m.op === 'exec') { await client.query(m.sql); return reply({ ok: true }); }
    const r = await client.query({ text: m.sql, values: m.params });
    reply({ rows: r.rows, rowCount: r.rowCount });
  } catch (e) {
    reply(errOut(e));
  }
});
