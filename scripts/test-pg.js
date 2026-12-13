// Runs the whole test suite on Postgres instead of SQLite.
//   TEST_DATABASE_URL=postgres://casino:casino@127.0.0.1:5432/casino_test npm run test:pg
// Every test database file becomes its own schema (t_...); old ones are dropped first. Use a database that
// holds nothing else. Add TEST_REDIS_URL=redis://127.0.0.1:6379 to run it with Redis too (live updates and
// rate limits through Redis; each test process gets its own key prefix).
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const url = process.env.TEST_DATABASE_URL;
if (!url) { console.error('Set TEST_DATABASE_URL to an empty Postgres database for tests.'); process.exit(1); }
const { SyncPgDatabase } = require('../src/pg/client');
const db = new SyncPgDatabase(url);
for (const { s } of db.pgQuery("SELECT nspname AS s FROM pg_namespace WHERE nspname LIKE 't\\_%'")) db.pgExec(`DROP SCHEMA "${s}" CASCADE`);
db.close();
const dir = path.join(__dirname, '..', 'test');
const files = (process.argv.slice(2).length ? process.argv.slice(2) : fs.readdirSync(dir).filter((f) => f.endsWith('.test.js')).map((f) => path.join('test', f)));
const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--test', ...files], {
  stdio: 'inherit', cwd: path.join(__dirname, '..'), env: { ...process.env, DATABASE_URL: url, DATABASE_SCHEMA_PER_FILE: '1', ...(process.env.TEST_REDIS_URL ? { REDIS_URL: process.env.TEST_REDIS_URL, REDIS_PREFIX_PER_PROCESS: '1' } : {}) },
});
process.exit(r.status ?? 1);
