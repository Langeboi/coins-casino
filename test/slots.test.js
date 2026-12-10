const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'casino-slots-'));
process.env.KYC_STORAGE_DIR = path.join(tmp, 'kyc');
const config = require('../src/config');
const fair = require('../src/fair');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { MockPaymentProvider } = require('../src/providers/payments');
const { seeded } = require('../src/games/slots/rng');
const jb = require('../src/games/slots/jamboree-engine');
const cc = require('../src/games/slots/cascade-engine');
const slots = require('../src/games/slots');
const rtp = require('../scripts/slots-rtp');

test('Jamboree pays lines left to right, wilds substitute, scatters pay anywhere', () => {
  const e = jb.createEngine(config.slots.jamboree);
  // Middle row: king, wild, king, king, drop -> 4 kings on line 1 (index 0).
  const grid = [['drop', 'king', 'cube'], ['cube', 'wild', 'star'], ['star', 'king', 'cube'], ['heart', 'king', 'drop'], ['scatter', 'drop', 'scatter']];
  const r = e.evaluate(grid);
  const line0 = r.wins.find((w) => w.line === 0);
  assert.deepStrictEqual([line0.symbol, line0.count], ['king', 4]);
  assert.strictEqual(line0.pay, config.slots.jamboree.pays.king[1] / 20);
  assert.strictEqual(r.scatters, 2);
  // Line starting with a scatter never pays.
  assert.ok(!r.wins.some((w) => grid[0][jb.LINES[w.line][0]] === 'scatter'));
});

test('Cascade pays anywhere and tumbles until nothing wins', () => {
  const cfg = config.slots.cascade;
  const e = cc.createEngine(cfg);
  assert.strictEqual(e.payFor('nova', 7), 0);
  assert.strictEqual(e.payFor('nova', 8), cfg.pays.nova[0]);
  assert.strictEqual(e.payFor('nova', 11), cfg.pays.nova[1]);
  assert.strictEqual(e.payFor('nova', 30), cfg.pays.nova[3]);
  const next = seeded(5);
  for (let i = 0; i < 500; i++) {
    const t = e.tumble(next, 'base');
    const last = t.steps[t.steps.length - 1];
    assert.strictEqual(last.wins.length, 0);
    for (const s of t.steps) { assert.strictEqual(s.grid.length, cc.COLS); for (const col of s.grid) assert.strictEqual(col.length, cc.ROWS); }
    // Orbs never tumble away: the final screen keeps every orb of the first.
    const orbs = (g) => g.flat().filter((x) => typeof x === 'number').length;
    assert.ok(orbs(last.grid) >= orbs(t.steps[0].grid));
  }
});

test('max win cap holds, free spins included', () => {
  const capJ = jb.createEngine({ ...config.slots.jamboree, maxWin: 20 });
  const capC = cc.createEngine({ ...config.slots.cascade, maxWin: 50 });
  const next = seeded(9);
  let hitJ = false, hitC = false;
  for (let i = 0; i < 3000; i++) {
    const a = capJ.play(next);
    assert.ok(a.multiplier <= 20);
    hitJ ||= a.capped;
    const b = capC.play(next, { buy: i % 2 === 0 });
    assert.ok(b.multiplier <= 50);
    hitC ||= b.capped;
  }
  assert.ok(hitJ && hitC, 'cap was reached at least once');
});

test('every slot mode returns about 94%', () => {
  // Fixed seeds, so this is deterministic. scripts/slots-rtp.js runs the long version (millions of spins).
  const rows = rtp.report({ spins: 150_000, features: 15_000, seed: 11 });
  for (const r of rows) {
    const tol = Math.max(0.012, 3 * r.se);
    assert.ok(Math.abs(r.rtp - 0.94) < tol, `${r.game} ${r.mode}: ${(r.rtp * 100).toFixed(2)}% ±${(r.se * 100).toFixed(2)}`);
  }
  // Jamboree base game is exact, not simulated.
  const b = rtp.jamboreeBase();
  assert.ok(b.lines > 0.6 && b.lines < 0.7 && b.trigger > 1 / 260 && b.trigger < 1 / 160);
});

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
    let payload;
    if (body !== undefined) { payload = JSON.stringify(body); headers['content-type'] = 'application/json'; }
    const res = await fetch(base + p, { method, headers, body: payload });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return { status: res.status, data: await res.json() };
  };
}
const person = (email) => ({ firstName: 'Sam', lastName: 'Slot', email, password: 'longpassword', dateOfBirth: '1990-05-01', addressLine1: 'Street 1', city: 'Copenhagen', postalCode: '2100', country: 'DK', acceptTerms: true });
async function funded(c, email, coins, welcomeBonus = false) {
  await c('/api/signup', { method: 'POST', body: { ...person(email), welcomeBonus } });
  const d = await c('/api/wallet/deposit', { method: 'POST', body: { currency: 'BTC', coins } });
  await c('/api/dev/confirm-deposit', { method: 'POST', body: { id: d.data.id } });
}

test('slot API: costs, payouts, ledger and provable fairness', async () => {
  const c = client();
  await funded(c, 'slots@x.dk', 1000);
  const cfg = (await c('/api/config')).data.slots;
  assert.ok(cfg.betSizes.includes(1) && cfg.cascade.buyPrice === config.slots.cascade.buyPrice);
  assert.strictEqual((await c('/api/games/slots/nope', { method: 'POST', body: { amount: 1 } })).status, 404);
  assert.strictEqual((await c('/api/games/slots/constructor', { method: 'POST', body: { amount: 1 } })).status, 404);
  assert.strictEqual((await c('/api/games/slots/jamboree', { method: 'POST', body: { amount: 1, buy: true } })).status, 400);
  assert.strictEqual((await c('/api/games/slots/cascade', { method: 'POST', body: { amount: 200, buy: true } })).status, 400); // 20,000 > max bet

  const j = (await c('/api/games/slots/jamboree', { method: 'POST', body: { amount: 1 } })).data;
  assert.strictEqual(j.cost, 100);
  assert.strictEqual(j.payout, Math.floor(100 * j.multiplier + 1e-6));
  const a = (await c('/api/games/slots/cascade', { method: 'POST', body: { amount: 1, ante: true } })).data;
  assert.strictEqual(a.cost, Math.round(100 * config.slots.cascade.anteCost));
  assert.ok(a.ante && a.steps.length >= 1);
  const b = (await c('/api/games/slots/cascade', { method: 'POST', body: { amount: 0.5, buy: true } })).data;
  assert.strictEqual(b.cost, 50 * config.slots.cascade.buyPrice);
  assert.ok(b.freeSpins.length >= config.slots.cascade.freeSpins || b.capped);
  assert.strictEqual(b.payout, Math.floor(50 * b.multiplier + 1e-6));

  const me = (await c('/api/me')).data;
  assert.strictEqual(me.balance, 100000 - j.cost - a.cost - b.cost + j.payout + a.payout + b.payout);
  assert.strictEqual(db.prepare('SELECT SUM(amount) AS s FROM transactions WHERE user_id = ?').get(me.id).s, me.balance);
  const bets = (await c('/api/bets')).data;
  assert.deepStrictEqual(bets.map((x) => x.game).sort(), ['cascade', 'cascade', 'jamboree']);
  assert.ok(JSON.stringify(bets).length < 5000, 'bet history keeps a summary, not every grid');

  // Reveal the seed and recompute the bought feature from it.
  const rev = (await c('/api/fair/rotate', { method: 'POST', body: {} })).data.revealed;
  const again = slots.replay('cascade', fair.floats(rev.serverSeed, rev.clientSeed, b.nonce), { buy: true });
  assert.strictEqual(again.multiplier, b.multiplier);
  assert.deepStrictEqual(again.freeSpins.map((f) => f.win), b.freeSpins.map((f) => f.win));
  const againJ = slots.replay('jamboree', fair.floats(rev.serverSeed, rev.clientSeed, j.nonce));
  assert.deepStrictEqual(againJ.grid, j.grid);
});

test('bonus buy is blocked while a welcome bonus is active', async () => {
  const c = client();
  await funded(c, 'slotbonus@x.dk', 50, true);
  const r = await c('/api/games/slots/cascade', { method: 'POST', body: { amount: 0.1, buy: true } });
  assert.strictEqual(r.status, 400);
  assert.match(r.data.error, /bonus/i);
  assert.strictEqual((await c('/api/games/slots/cascade', { method: 'POST', body: { amount: 1 } })).status, 200);
});
