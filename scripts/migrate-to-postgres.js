// Copies everything from the SQLite database (casino.db) into Postgres, once, when moving to Postgres.
//
// Usage (stop the server first, e.g. `pm2 stop coins`):
//   DATABASE_URL=postgres://casino:PASSWORD@127.0.0.1:5432/casino node scripts/migrate-to-postgres.js
//   (or put DATABASE_URL in .env, which this script reads like reset-site.js does)
//
// What it does:
//   1. Takes a snapshot of the SQLite file (casino.db.before-postgres-<time>) and reads only from that copy.
//      casino.db itself is never changed or deleted: it is your way back.
//   2. Creates every table and index in Postgres (the app's own schema plus each game's tables).
//   3. Copies every row in one Postgres transaction, keeping all ids, then moves the id counters past them.
//      If anything fails, nothing is kept in Postgres and you can run it again.
//   4. Checks the copy: row counts per table, every balance against the ledger, and the audit log chain.
//
// It refuses to copy into a Postgres database that already has players, so it can't mix two sites.
const fs = require('node:fs');
const path = require('node:path');
if (fs.existsSync('.env')) process.loadEnvFile('.env');
const { DatabaseSync } = require('node:sqlite');
const config = require('../src/config');
const { openDb } = require('../src/db');
const { translateDdl } = require('../src/pg/translate');
const { quoteIdent: q } = require('../src/pg/client');
const ledger = require('../src/ledger');
const audit = require('../src/audit');

function fail(msg) { console.error(`\n${msg}`); process.exit(1); }

const src = path.resolve(process.argv[2] || config.DB_PATH);
if (!process.env.DATABASE_URL) fail('Set DATABASE_URL (postgres://user:password@host:5432/dbname) to the Postgres database to copy into.');
if (!fs.existsSync(src)) fail(`No SQLite database at ${src}. Run this from the app folder, or pass the path: node scripts/migrate-to-postgres.js /path/to/casino.db`);

// 1. Snapshot. VACUUM INTO writes a consistent copy even if something still had the file open.
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const snap = `${src}.before-postgres-${stamp}`;
{
  const live = new DatabaseSync(src, { readOnly: true });
  live.exec(`VACUUM INTO '${snap.replace(/'/g, "''")}'`);
  live.close();
  fs.chmodSync(snap, 0o600);
}
console.log(`Snapshot of ${src} written to ${snap} (casino.db itself is untouched).`);

// Bring the snapshot up to the current schema (same migrations the server runs at start), on the copy only.
const DB_URL = process.env.DATABASE_URL;
delete process.env.DATABASE_URL;
openDb(snap).close();
process.env.DATABASE_URL = DB_URL;
const lite = new DatabaseSync(snap, { readOnly: true });

// 2. Postgres: the app's core schema, then every other table from the SQLite definitions.
const pg = openDb('postgres');
const pgRows = (sql, ...p) => pg.pgQuery(sql, p);
const tables = lite.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
const already = pgRows("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = 'users'")[0].n
  ? pgRows('SELECT COUNT(*) AS n FROM users')[0].n : 0;
if (already > 0) fail(`Postgres already has ${already} users. This script only copies into an empty database. Create a fresh one (see docs/scaling.md) and run it again.`);

const colsOf = (t) => lite.prepare(`PRAGMA table_info(${q(t)})`).all();
const pgCols = (t) => new Set(pgRows('SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1', t).map((r) => r.column_name));

// Parents before children, so every foreign key finds its table and its row.
const deps = new Map(tables.map((t) => [t.name, lite.prepare(`PRAGMA foreign_key_list(${q(t.name)})`).all().map((f) => f.table).filter((x) => x !== t.name)]));
const order = [];
{
  const seen = new Set();
  const visit = (name) => { if (seen.has(name)) return; seen.add(name); for (const d of deps.get(name) || []) if (deps.has(d)) visit(d); order.push(name); };
  for (const t of tables) visit(t.name);
}
const byName = new Map(tables.map((t) => [t.name, t]));

pg.begin();
try {
  for (const t of order.map((n) => byName.get(n))) {
    const ddl = translateDdl(t.sql.replace(/^CREATE TABLE\s+(?!IF NOT EXISTS)/i, 'CREATE TABLE IF NOT EXISTS '));
    pg.pgExec(ddl);
    const have = pgCols(t.name);
    for (const c of colsOf(t.name)) {
      if (!have.has(c.name)) pg.pgExec(translateDdl(`ALTER TABLE ${t.name} ADD COLUMN ${c.name} ${(c.type || 'TEXT').toUpperCase()}`));
    }
  }
  for (const ix of lite.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL").all()) {
    pg.pgExec(translateDdl(ix.sql.replace(/^CREATE (UNIQUE )?INDEX\s+(?!IF NOT EXISTS)/i, (m, u) => `CREATE ${u || ''}INDEX IF NOT EXISTS `)));
  }

  // 3. Copy.
  const counts = {};
  for (const name of order) {
    const cols = colsOf(name).map((c) => c.name);
    const total = lite.prepare(`SELECT COUNT(*) AS n FROM ${q(name)}`).get().n;
    counts[name] = total;
    // Rows the server writes on its own when it starts (settings) are replaced by the old site's.
    pg.pgExec(`DELETE FROM ${q(name)}`);
    if (!total) continue;
    const per = Math.max(1, Math.floor(20000 / cols.length));
    const select = lite.prepare(`SELECT ${cols.map(q).join(', ')} FROM ${q(name)} ORDER BY rowid LIMIT ? OFFSET ?`);
    for (let off = 0; off < total; off += per) {
      const rows = select.all(per, off);
      const params = [];
      const values = rows.map((r) => `(${cols.map((c) => { params.push(r[c]); return `$${params.length}`; }).join(', ')})`);
      pg.pgQuery(`INSERT INTO ${q(name)} (${cols.map(q).join(', ')}) VALUES ${values.join(', ')}`, params);
    }
    process.stdout.write(`  ${name}: ${total} rows\n`);
  }
  // Ids continue after the copied ones.
  for (const name of order) {
    if (!pgCols(name).has('id')) continue;
    const seq = pgRows('SELECT pg_get_serial_sequence($1, $2) AS s', q(name), 'id')[0].s;
    if (seq) pg.pgQuery(`SELECT setval($1, COALESCE((SELECT MAX(id) FROM ${q(name)}), 0) + 1, false)`, [seq]);
  }

  // 4. Check before committing.
  const bad = [];
  for (const name of order) {
    const n = pgRows(`SELECT COUNT(*) AS n FROM ${q(name)}`)[0].n;
    if (n !== counts[name]) bad.push(`${name}: SQLite ${counts[name]}, Postgres ${n}`);
  }
  if (bad.length) throw new Error(`Row counts differ:\n  ${bad.join('\n  ')}`);
  const led = ledger.audit(pg);
  if (!led.ok) throw new Error(`Balances that don't match the ledger after the copy: ${JSON.stringify(led.mismatches.slice(0, 5))}`);
  const chain = audit.verify(pg);
  if (!chain.ok) throw new Error(`Audit log chain broken at row ${chain.brokenAt} after the copy`);
  pg.commit();
  const users = pgRows('SELECT COUNT(*) AS n FROM users')[0].n;
  const coins = pgRows('SELECT COALESCE(SUM(balance), 0) AS n FROM users')[0].n;
  console.log(`\nDone. ${order.length} tables, ${users} players, ${coins / 100} Coins in balances. Every balance matches the ledger and the audit log chain is intact.`);
  console.log('Start the server with DATABASE_URL set. casino.db and the snapshot are kept; delete them yourself once you are happy.');
} catch (e) {
  if (pg.isTransaction) pg.rollback();
  fail(`Migration failed, nothing was kept in Postgres: ${e.message}`);
} finally {
  pg.close();
  lite.close();
}
