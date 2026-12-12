// Mines, Limbo and Towers: odds, layouts and full API rounds.
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'casino-orig-'));
process.env.KYC_STORAGE_DIR = path.join(tmp, 'kyc');
const config = require('../src/config');
const fair = require('../src/fair');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { MockPaymentProvider } = require('../src/providers/payments');
const mines = require('../src/games/mines');
const towers = require('../src/games/towers');
const limbo = require('../src/games/limbo');
const { drawDistinct } = require('../src/games/steps');

// ------------------------------------------------------------------ odds
test('every mines cash-out point returns 94% or a hair less', () => {
  for (let m = 1; m <= 24; m++) {
    for (let k = 1; k <= 25 - m; k++) {
      const mult = mines.multiplier({ mines: m }, k);
      if (mult >= config.mines.maxMultiplier) continue;
      const rtp = mult * mines.survival({ mines: m }, k);
      assert.ok(rtp <= 0.94 + 1e-9, `m=${m} k=${k} rtp=${rtp}`);
      assert.ok(rtp > 0.94 - 0.01 * mines.survival({ mines: m }, k) - 1e-9, `m=${m} k=${k} rtp=${rtp}`);
    }
  }
  assert.strictEqual(mines.multiplier({ mines: 24 }, 1), 23.5);
  assert.strictEqual(mines.multiplier({ mines: 3 }, 1), 1.06);
});

test('every towers row returns 94% or a hair less', () => {
  for (const name of Object.keys(config.towers.difficulties)) {
    const setup = { difficulty: name };
    const ladder = towers.ladder(setup);
    assert.strictEqual(ladder.length, config.towers.rows + 1);
    for (let k = 1; k <= config.towers.rows; k++) {
      const rtp = ladder[k] * towers.survival(setup, k);
      assert.ok(rtp <= 0.94 + 1e-9 && rtp > 0.94 - 0.01 * towers.survival(setup, k) - 1e-9, `${name} k=${k} rtp=${rtp}`);
      assert.ok(ladder[k] > 1, 'every row pays more than the stake');
    }
  }
  assert.strictEqual(towers.multiplier({ difficulty: 'hard' }, 1), 1.88);
});

test('limbo: P(result >= target) = 94% / target', () => {
  // Exact: result >= t  <=>  f >= 1 - 0.94 / t. Check the boundary on both sides.
  for (const t of [1.01, 2, 3.33, 10, 1000]) {
    const edge = 1 - 0.94 / t;
    assert.ok(limbo.resultFromFloat(edge + 1e-9) >= t, `t=${t} just above`);
    assert.ok(limbo.resultFromFloat(edge - 1e-6) < t, `t=${t} just below`);
  }
  assert.strictEqual(limbo.resultFromFloat(0), 1);
  assert.strictEqual(limbo.resultFromFloat(1 - 2 ** -32), config.limbo.maxTarget);
  let won = 0; const N = 200000;
  for (let i = 0; i < N; i++) if (limbo.resultFromFloat(Math.random()) >= 2) won++;
  assert.ok(Math.abs(won / N - 0.47) < 0.006, `win rate ${won / N}`);
  assert.strictEqual(limbo.winChance(2), 47);
});

test('layouts draw distinct tiles and match the seed', () => {
  const f = fair.take('server', 'client', 7, 24);
  const a = drawDistinct(f, 25, 24);
  assert.strictEqual(new Set(a).size, 24);
  assert.ok(a.every((x) => x >= 0 && x < 25));
  assert.deepStrictEqual(drawDistinct(f, 25, 24), a);
  // Mines layout is the first `mines` draws, sorted.
  assert.deepStrictEqual(drawDistinct(f, 25, 5).sort((x, y) => x - y), a.slice(0, 5).sort((x, y) => x - y));
});

// ------------------------------------------------------------------ API
let server, base, db;
test.before(async () => {
  db = openDb(path.join(tmp, 't.db'));
  server = createApp({ db, payments: new MockPaymentProvider() }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

function client() {
  let cookie = '';
  return async (p, { method = 'GET', body } = {}) => {
    const headers = { cookie };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return { status: res.status, data: await res.json() };
  };
}
const person = (email) => ({ firstName: 'Ann', lastName: 'Test', email, password: 'longpassword', dateOfBirth: '1990-05-01', addressLine1: 'Street 1', city: 'Copenhagen', postalCode: '2100', country: 'DK', acceptTerms: true, welcomeBonus: false });
async function funded(email) {
  const c = client();
  await c('/api/signup', { method: 'POST', body: person(email) });
  const d = await c('/api/wallet/deposit', { method: 'POST', body: { currency: 'BTC', coins: 1200 } });
  await c('/api/dev/confirm-deposit', { method: 'POST', body: { id: d.data.id } });
  return c;
}
const seedOf = (betId) => db.prepare('SELECT s.server_seed, s.client_seed, b.nonce FROM bets b JOIN seeds s ON s.id = b.seed_id WHERE b.id = ?').get(betId);
const ledgerOk = async (c) => {
  const me = (await c('/api/me')).data;
  assert.strictEqual(db.prepare('SELECT SUM(amount) AS s FROM transactions WHERE user_id = ?').get(me.id).s, me.balance);
};

test('mines: start, reveal, cash out, bust and autobet', async () => {
  const c = await funded('mines@x.dk');
  assert.strictEqual((await c('/api/games/mines/start', { method: 'POST', body: { amount: 1, mines: 25 } })).status, 400);
  assert.strictEqual((await c('/api/games/mines/start', { method: 'POST', body: { amount: 1, mines: 0 } })).status, 400);
  assert.strictEqual((await c('/api/games/mines/cashout', { method: 'POST' })).status, 404);

  const bal0 = (await c('/api/me')).data.balance;
  const s = (await c('/api/games/mines/start', { method: 'POST', body: { amount: 2, mines: 3 } })).data;
  assert.strictEqual(s.status, 'active');
  assert.strictEqual(s.layout, undefined, 'mines stay hidden while the round is open');
  assert.strictEqual(s.balance, bal0 - 200);
  assert.strictEqual((await c('/api/games/mines/start', { method: 'POST', body: { amount: 1, mines: 3 } })).status, 400); // one round at a time
  assert.strictEqual((await c('/api/fair/rotate', { method: 'POST', body: {} })).status, 400); // no seed change mid-round
  assert.strictEqual((await c('/api/games/mines/cashout', { method: 'POST' })).status, 400); // nothing opened yet
  assert.deepStrictEqual((await c('/api/games/mines')).data.round.betId, s.betId);

  // The layout is recomputable from the seed: open a safe tile, then cash out.
  const sd = seedOf(s.betId);
  const layout = drawDistinct(fair.take(sd.server_seed, sd.client_seed, sd.nonce, 3), 25, 3).sort((a, b) => a - b);
  const safe = [...Array(25).keys()].filter((t) => !layout.includes(t));
  const p1 = (await c('/api/games/mines/pick', { method: 'POST', body: { pick: safe[0] } })).data;
  assert.strictEqual(p1.status, 'active'); assert.strictEqual(p1.multiplier, 1.06); assert.strictEqual(p1.next, 1.22);
  assert.strictEqual((await c('/api/games/mines/pick', { method: 'POST', body: { pick: safe[0] } })).status, 400); // already open
  const p2 = (await c('/api/games/mines/pick', { method: 'POST', body: { pick: safe[1] } })).data;
  const out = (await c('/api/games/mines/cashout', { method: 'POST' })).data;
  assert.strictEqual(out.status, 'settled'); assert.strictEqual(out.outcome, 'cashout');
  assert.strictEqual(out.payout, Math.floor(200 * p2.multiplier));
  assert.deepStrictEqual(out.layout, layout);
  assert.strictEqual(out.balance, bal0 - 200 + out.payout);

  // Bust on a mine.
  const s2 = (await c('/api/games/mines/start', { method: 'POST', body: { amount: 1, mines: 24 } })).data;
  const sd2 = seedOf(s2.betId);
  const mine = drawDistinct(fair.take(sd2.server_seed, sd2.client_seed, sd2.nonce, 24), 25, 24)[0];
  const b = (await c('/api/games/mines/pick', { method: 'POST', body: { pick: mine } })).data;
  assert.strictEqual(b.outcome, 'bust'); assert.strictEqual(b.payout, 0); assert.strictEqual(b.layout.length, 24);
  assert.strictEqual((await c('/api/games/mines')).data.round, null);

  // Autobet: a whole round per request.
  assert.strictEqual((await c('/api/games/mines/auto', { method: 'POST', body: { amount: 1, mines: 3, picks: [] } })).status, 400);
  assert.strictEqual((await c('/api/games/mines/auto', { method: 'POST', body: { amount: 1, mines: 3, picks: [1, 1] } })).status, 400);
  for (let i = 0; i < 20; i++) {
    const a = (await c('/api/games/mines/auto', { method: 'POST', body: { amount: 1, mines: 5, picks: [0, 6, 12] } })).data;
    assert.strictEqual(a.status, 'settled');
    const hit = [0, 6, 12].find((t) => a.layout.includes(t));
    if (hit === undefined) { assert.strictEqual(a.outcome, 'cashout'); assert.strictEqual(a.payout, Math.floor(100 * mines.multiplier({ mines: 5 }, 3))); }
    else { assert.strictEqual(a.outcome, 'bust'); assert.strictEqual(a.payout, 0); assert.strictEqual(a.picks.at(-1), hit); }
  }
  await ledgerOk(c);
});

test('towers: climb, cash out, bust, finish the tower and autobet', async () => {
  const c = await funded('towers@x.dk');
  assert.strictEqual((await c('/api/games/towers/start', { method: 'POST', body: { amount: 1, difficulty: 'insane' } })).status, 400);
  assert.strictEqual((await c('/api/games/towers/start', { method: 'POST', body: { amount: 1, difficulty: '__proto__' } })).status, 400);

  const s = (await c('/api/games/towers/start', { method: 'POST', body: { amount: 1, difficulty: 'easy' } })).data;
  assert.strictEqual(s.rows, 9); assert.strictEqual(s.tiles, 4); assert.strictEqual(s.layout, undefined);
  const sd = seedOf(s.betId);
  const f = fair.take(sd.server_seed, sd.client_seed, sd.nonce, 9);
  const layout = Array.from({ length: 9 }, (_, r) => drawDistinct([f[r]], 4, 1));
  assert.strictEqual((await c('/api/games/towers/pick', { method: 'POST', body: { pick: 4 } })).status, 400);
  let last;
  for (let r = 0; r < 9; r++) {
    last = (await c('/api/games/towers/pick', { method: 'POST', body: { pick: (layout[r][0] + 1) % 4 } })).data;
  }
  // Climbing all 9 rows cashes out automatically at the top.
  assert.strictEqual(last.status, 'settled'); assert.strictEqual(last.outcome, 'cashout');
  assert.strictEqual(last.payout, Math.floor(100 * towers.multiplier({ difficulty: 'easy' }, 9)));
  assert.deepStrictEqual(last.layout, layout);

  // Bust on row 1.
  const s2 = (await c('/api/games/towers/start', { method: 'POST', body: { amount: 1, difficulty: 'hard' } })).data;
  const sd2 = seedOf(s2.betId);
  const skull = drawDistinct(fair.take(sd2.server_seed, sd2.client_seed, sd2.nonce, 1), 2, 1)[0];
  const b = (await c('/api/games/towers/pick', { method: 'POST', body: { pick: skull } })).data;
  assert.strictEqual(b.outcome, 'bust'); assert.strictEqual(b.payout, 0); assert.strictEqual(b.safe, 0);

  // Cash out after one row.
  const s3 = (await c('/api/games/towers/start', { method: 'POST', body: { amount: 1, difficulty: 'master' } })).data;
  const sd3 = seedOf(s3.betId);
  const skulls = drawDistinct(fair.take(sd3.server_seed, sd3.client_seed, sd3.nonce, 3), 4, 3);
  const safe = [0, 1, 2, 3].find((x) => !skulls.includes(x));
  const p = (await c('/api/games/towers/pick', { method: 'POST', body: { pick: safe } })).data;
  assert.strictEqual(p.multiplier, 3.76);
  const out = (await c('/api/games/towers/cashout', { method: 'POST' })).data;
  assert.strictEqual(out.payout, 376);

  for (let i = 0; i < 10; i++) {
    const a = (await c('/api/games/towers/auto', { method: 'POST', body: { amount: 1, difficulty: 'medium', picks: [0, 1, 2] } })).data;
    assert.strictEqual(a.status, 'settled');
    assert.strictEqual(a.payout, a.outcome === 'bust' ? 0 : Math.floor(100 * towers.multiplier({ difficulty: 'medium' }, 3)));
  }
  assert.strictEqual((await c('/api/games/towers/auto', { method: 'POST', body: { amount: 1, difficulty: 'medium', picks: [0, 3] } })).status, 400);
  await ledgerOk(c);
});

test('limbo: validates the target and pays target x stake', async () => {
  const c = await funded('limbo@x.dk');
  assert.strictEqual((await c('/api/games/limbo', { method: 'POST', body: { amount: 1, target: 1 } })).status, 400);
  assert.strictEqual((await c('/api/games/limbo', { method: 'POST', body: { amount: 1, target: 2_000_000 } })).status, 400);
  for (let i = 0; i < 20; i++) {
    const r = (await c('/api/games/limbo', { method: 'POST', body: { amount: 1, target: 1.5 } })).data;
    assert.strictEqual(r.win, r.result >= 1.5);
    assert.strictEqual(r.payout, r.win ? 150 : 0);
    const sd = seedOf(r.betId);
    assert.strictEqual(r.result, limbo.resultFromFloat(fair.take(sd.server_seed, sd.client_seed, sd.nonce, 1)[0]));
  }
  await ledgerOk(c);
  // Counts toward weekly wager and rakeback like the other 6% games.
  const v = (await c('/api/vip')).data;
  assert.strictEqual(v.rakeback.weekWagered, 2000);
  assert.ok(v.rakeback.available > 0, 'limbo earns rakeback at the 6% edge');
});
