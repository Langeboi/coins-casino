// Two real servers on one Postgres database and one Redis, like a load-balanced setup.
// Runs only when both are available:
//   TEST_DATABASE_URL=postgres://... TEST_REDIS_URL=redis://... npm run test:pg
// (plain `npm test` skips it).
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const PG = process.env.TEST_DATABASE_URL || (process.env.DATABASE_SCHEMA_PER_FILE === '1' ? process.env.DATABASE_URL : '');
const REDIS = process.env.TEST_REDIS_URL || process.env.REDIS_URL;
const skip = !PG || !REDIS ? 'needs TEST_DATABASE_URL and TEST_REDIS_URL' : false;

const ROOT = path.join(__dirname, '..');
const tag = `mn_${crypto.randomBytes(4).toString('hex')}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'multinode-'));
const servers = [];

const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startServer(name) {
  const port = await freePort();
  const env = {
    ...process.env, MODE: 'play', BOTS: '0', PORT: String(port), HOST: '127.0.0.1', PUBLIC_URL: `http://127.0.0.1:${port}`,
    DATABASE_URL: PG, DATABASE_SCHEMA: tag, DATABASE_SCHEMA_PER_FILE: '', REDIS_URL: REDIS, REDIS_PREFIX: tag, REDIS_PREFIX_PER_PROCESS: '',
    ENGINE_POLL_MS: '300', KYC_STORAGE_DIR: path.join(tmp, 'kyc'),
  };
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'src', 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const s = { name, port, child, base: `http://127.0.0.1:${port}`, log: () => out };
  servers.push(s);
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${s.base}/api/health`)).ok) return s; } catch { /* not up yet */ }
    if (child.exitCode != null) break;
    await sleep(100);
  }
  throw new Error(`${name} did not start:\n${out}`);
}

const health = async (s) => (await fetch(`${s.base}/api/health`)).json();

// One player, one cookie, any server.
function player() {
  let cookie = '';
  return async (s, p, { method = 'GET', body } = {}) => {
    const headers = { cookie };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(s.base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}
const person = (email) => ({ firstName: 'Mo', lastName: 'Node', email, password: 'longpassword', dateOfBirth: '1990-05-01', addressLine1: 'Street 1', city: 'Aarhus', postalCode: '8000', country: 'DK', acceptTerms: true, welcomeBonus: false });

test.after(async () => {
  for (const s of servers) if (s.child.exitCode == null) s.child.kill('SIGKILL');
  if (skip) return;
  const { SyncPgDatabase } = require('../src/pg/client');
  const db = new SyncPgDatabase(PG);
  db.pgExec(`DROP SCHEMA IF EXISTS "${tag}" CASCADE`);
  db.close();
});

test('two servers share players, live updates, rate limits and one game engine that fails over', { skip, timeout: 120_000 }, async (t) => {
  const a = await startServer('A');
  const b = await startServer('B');
  await sleep(500);
  const roles = [(await health(a)).engine, (await health(b)).engine].sort();
  assert.deepStrictEqual(roles, ['leader', 'standby'], 'exactly one server runs the shared rounds');
  assert.strictEqual((await health(a)).db, 'pg');

  // Sign up on A, the cookie works on B (sessions are in the database).
  const c = player();
  assert.strictEqual((await c(a, '/api/signup', { method: 'POST', body: person('multi@x.dk') })).status, 200);
  const me = await c(b, '/api/me');
  assert.strictEqual(me.status, 200);
  assert.strictEqual(me.data.email ?? me.data.user?.email, 'multi@x.dk');

  // Deposit through A, balance on B.
  const d = await c(a, '/api/wallet/deposit', { method: 'POST', body: { currency: 'BTC', coins: 1200 } });
  assert.strictEqual((await c(a, '/api/dev/confirm-deposit', { method: 'POST', body: { id: d.data.id } })).status, 200);
  const bal = (await c(b, '/api/me')).data;
  assert.ok(JSON.stringify(bal).includes('120000'), 'B sees the deposit made on A');

  // Live update: a browser long-polling crash on A wakes when a bet lands on B.
  let bet = null;
  for (let i = 0; i < 60 && !bet; i++) {
    const v = (await c(a, '/api/games/crash/state')).data.version;
    const t0 = Date.now();
    const poll = c(a, `/api/games/crash/state?v=${v}`);
    await sleep(150);
    const r = await c(b, '/api/games/crash/bet', { method: 'POST', body: { amount: 1 } });
    if (r.status !== 200) { await poll; await sleep(500); continue; } // betting closed: wait for the next round
    const woke = await poll;
    bet = { ms: Date.now() - t0, state: woke.data };
  }
  assert.ok(bet, 'placed a crash bet on B');
  t.diagnostic(`crash long-poll on A woke ${bet.ms} ms after the bet on B was sent`);
  assert.ok(bet.ms < 5000, `long-poll on A woke after ${bet.ms} ms`);
  assert.ok(bet.state.bets.some((x) => x.name === 'Mo N.'), 'A answers with the bet placed on B');

  // Rate limits count across servers: 10 logins per 15 min per email.
  const bad = { email: 'limit@x.dk', password: 'wrongwrongwrong' };
  const codes = [];
  for (let i = 0; i < 12; i++) codes.push((await fetch(`${(i % 2 ? b : a).base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(bad) })).status);
  assert.ok(codes.slice(0, 10).every((x) => x !== 429), `first 10 allowed: ${codes}`);
  assert.strictEqual(codes[11], 429, `11th+ refused across both servers: ${codes}`);

  // Failover: kill the leader, the standby takes over and the rounds keep moving.
  const leader = (await health(a)).engine === 'leader' ? a : b;
  const standby = leader === a ? b : a;
  const before = (await c(standby, '/api/games/roulette/state')).data.round;
  leader.child.kill('SIGKILL');
  let took = null;
  for (let i = 0; i < 50 && !took; i++) { await sleep(200); if ((await health(standby)).engine === 'leader') took = i * 200; }
  assert.ok(took != null, `standby took over:\n${standby.log()}`);
  t.diagnostic(`standby became leader about ${took} ms after the leader was killed`);
  let moved = false;
  for (let i = 0; i < 60 && !moved; i++) {
    const r = (await c(standby, '/api/games/roulette/state')).data.round;
    moved = r.id !== before.id || r.phase !== before.phase;
    if (!moved) await sleep(500);
  }
  assert.ok(moved, 'roulette carries on after the failover');
  // The player is still logged in and their money adds up.
  assert.strictEqual((await c(standby, '/api/me')).status, 200);

  const { SyncPgDatabase } = require('../src/pg/client');
  const db = new SyncPgDatabase(PG, { schema: tag });
  const ledger = require('../src/ledger');
  const audit = ledger.audit(db);
  db.close();
  assert.ok(audit.ok, `balances match the ledger: ${JSON.stringify(audit.mismatches)}`);
});
