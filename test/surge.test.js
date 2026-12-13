// Surge Blackjack: the seeded surge and golden card, the carried multiplier, payouts and the ledger.
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'casino-surge-'));
process.env.KYC_STORAGE_DIR = path.join(tmp, 'kyc');
const config = require('../src/config');
const fair = require('../src/fair');
const { card } = require('../src/games/common');
const surge = require('../src/games/surge');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { MockPaymentProvider } = require('../src/providers/payments');

test('surge layout comes from floats 0-11', () => {
  // count weight 1 (first bucket), no shuffle moves (every float 0.999 keeps each slot in place), multiplier 25.
  const f = [0, 0.999, 0.999, 0.999, 0.999, 0.999, 0.9999, 0, 0, 0, 0.5, 0.2];
  const r = surge.surgeFromFloats(f);
  assert.deepStrictEqual(r, { surge: { 17: 25 }, golden: null });
  // Top count bucket, lowest multipliers, a golden second card.
  const g = surge.surgeFromFloats([0.9999, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.7]);
  assert.strictEqual(Object.keys(g.surge).length, Math.max(...Object.keys(config.surge.counts).map(Number)));
  assert.ok(Object.values(g.surge).every((m) => m === 2));
  assert.strictEqual(g.golden, 1);
  // Every slot surges about as often (Fisher-Yates is fair), counts follow the weights.
  const hits = Object.fromEntries(surge.SLOTS.map((s) => [s, 0]));
  let golden = 0;
  const N = 20000;
  for (let n = 0; n < N; n++) {
    const s = surge.surgeFromFloats(fair.take('srv', 'cli', n, 12));
    for (const k of Object.keys(s.surge)) hits[k]++;
    if (s.golden != null) golden++;
  }
  const w = config.surge.counts, wt = Object.values(w).reduce((a, b) => a + b, 0);
  const avgCount = Object.entries(w).reduce((s, [k, v]) => s + k * v, 0) / wt;
  for (const k of surge.SLOTS) assert.ok(Math.abs(hits[k] / N - avgCount / 6) < 0.02, `${k}: ${hits[k] / N}`);
  assert.ok(golden > 0 && golden / N < config.surge.golden.chance * 2, `golden ${golden}`);
});

test('hand payouts: charge cap, golden card and naturals', () => {
  const st = (carryIn) => ({ stake: 100, carryIn });
  const pay = (state, h, natural = false) => surge.handPayout(state, { bet: 100, ...h }, natural);
  assert.strictEqual(pay(st(null), {}), 200); // 1:1
  assert.strictEqual(pay(st(null), {}, true), 250); // 3:2
  assert.strictEqual(pay(st({ mult: 8, cap: 100 }), {}), 900); // 8 to 1
  assert.strictEqual(pay(st({ mult: 8, cap: 40 }), {}), 100 + 40 * 8 + 60); // charge only covers 40
  assert.strictEqual(pay(st({ mult: 8, cap: 100 }), { bet: 200, doubled: true }), 200 + 800 + 100); // double's extra pays 1:1
  assert.strictEqual(pay(st({ mult: 2, cap: 100 }), {}, true), 300); // a natural pays the better of 3:2 and the charge
  assert.strictEqual(pay(st(null), { golden: 0 }), 100 + 100 * config.surge.golden.pays);
  assert.strictEqual(pay(st({ mult: 25, cap: 50 }), { golden: 1 }), 100 + 50 * 25 + 50 * config.surge.golden.pays);
});

let server, base, db;
test.before(async () => {
  db = openDb(path.join(tmp, 's.db'));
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
const person = (email) => ({ firstName: 'Sam', lastName: 'Test', email, password: 'longpassword', dateOfBirth: '1990-05-01', addressLine1: 'Street 1', city: 'Copenhagen', postalCode: '2100', country: 'DK', acceptTerms: true });

test('rounds replay from the seed, charges carry to the next round, and the ledger adds up', async () => {
  const c = client();
  await c('/api/signup', { method: 'POST', body: person('surge@x.dk') });
  const d = await c('/api/wallet/deposit', { method: 'POST', body: { currency: 'BTC', coins: 2400 } });
  await c('/api/dev/confirm-deposit', { method: 'POST', body: { id: d.data.id } });
  const me = (await c('/api/me')).data;
  assert.strictEqual((await c('/api/games/surge/action', { method: 'POST', body: { action: 'hit' } })).status, 404);

  let charged = 0, carried = 0, splits = 0, prevCarry = null;
  for (let i = 0; i < 400 && (carried < 3 || splits < 1); i++) {
    const pending = (await c('/api/games/surge')).data.charge;
    assert.deepStrictEqual(pending, prevCarry);
    if (prevCarry) {
      // A charge locks the next hand to a rebet of the same stake.
      const bad = await c('/api/games/surge/start', { method: 'POST', body: { amount: 2 } });
      assert.strictEqual(bad.status, 400);
      assert.match(bad.data.error, /rebet of 1\.00/);
    }
    const s = await c('/api/games/surge/start', { method: 'POST', body: { amount: 1 } });
    assert.strictEqual(s.status, 200, JSON.stringify(s.data));
    let h = s.data;
    assert.strictEqual(h.fee, Math.round(100 * config.surge.fee));
    assert.deepStrictEqual(h.carryIn, prevCarry);
    if (h.carryIn) carried++;
    if (h.status === 'active') assert.strictEqual((await c('/api/games/surge/start', { method: 'POST', body: { amount: 1 } })).status, 400);

    // The surge and the first four cards replay from the seed.
    const bet = db.prepare('SELECT * FROM bets WHERE id = ?').get(h.betId);
    const seed = db.prepare('SELECT * FROM seeds WHERE id = ?').get(bet.seed_id);
    const f = fair.take(seed.server_seed, seed.client_seed, bet.nonce, surge.CARD_OFFSET + 4);
    const expect = surge.surgeFromFloats(f);
    assert.deepStrictEqual(h.surge, expect.surge);
    const first = card(f[surge.CARD_OFFSET]);
    assert.deepStrictEqual({ rank: h.hands[0].cards[0].rank, suit: h.hands[0].cards[0].suit }, first);
    assert.strictEqual(h.dealer[0].rank, card(f[surge.CARD_OFFSET + 1]).rank);

    if (h.canSplit) { h = (await c('/api/games/surge/action', { method: 'POST', body: { action: 'split' } })).data; splits++; assert.strictEqual(h.amount, 250); }
    while (h.status === 'active') {
      const t = h.hands[h.activeHand].total;
      h = (await c('/api/games/surge/action', { method: 'POST', body: { action: h.canDouble && t >= 10 && t <= 11 ? 'double' : t < 17 ? 'hit' : 'stand' } })).data;
    }
    assert.strictEqual(h.payout, h.hands.reduce((a, x) => a + x.payout, 0));
    // A charge is only won by a winning hand on a surged total.
    const wins = h.hands.filter((x) => ['win', 'blackjack'].includes(x.outcome));
    const earned = wins.map((x) => h.surge[x.outcome === 'blackjack' ? 'BJ' : String(x.total)]).filter(Boolean);
    assert.deepStrictEqual(h.carryOut, earned.length ? { mult: Math.max(...earned), cap: 100 } : null);
    if (h.carryOut) charged++;
    // With a charge, every winning hand pays at least the multiplier.
    if (h.carryIn) for (const x of wins) assert.ok(x.payout >= x.bet + 100 * Math.max(h.carryIn.mult, x.outcome === 'blackjack' ? 1.5 : 1), JSON.stringify(x));
    prevCarry = h.carryOut;
  }
  assert.ok(charged > 0 && carried > 0, `charged ${charged}, carried ${carried}`);
  assert.ok(splits > 0);

  const bal = (await c('/api/me')).data.balance;
  assert.strictEqual(db.prepare('SELECT SUM(amount) AS s FROM transactions WHERE user_id = ?').get(me.id).s, bal);
  const bets = db.prepare("SELECT SUM(amount) AS a, SUM(payout) AS p FROM bets WHERE user_id = ? AND game = 'surge'").get(me.id);
  const tx = db.prepare("SELECT SUM(CASE WHEN type = 'bet' THEN -amount ELSE 0 END) AS a, SUM(CASE WHEN type = 'win' THEN amount ELSE 0 END) AS p FROM transactions WHERE user_id = ?").get(me.id);
  assert.deepStrictEqual([bets.a, bets.p], [tx.a, tx.p]);
});

test('the Surge edge model reduces to plain blackjack and prices a charge sensibly', () => {
  const { surgeEdge, blackjackEdge } = require('../scripts/house-edge');
  const bj = blackjackEdge({ winPays: 2, blackjackPays: 2.5, dealerHitsSoft17: false });
  // A 1x "surge", no fee and no golden card is just blackjack.
  const plain = surgeEdge({ fee: 0, counts: { 1: 1 }, values: { 1: 1 }, golden: { chance: 0, pays: 15 }, dealerHitsSoft17: false });
  assert.ok(Math.abs(plain.edge - bj) < 1e-9, `${plain.edge} vs ${bj}`);
  // One 25x total per round: a charge is worth well over 10x the stake next round, and the fee has to cover it.
  const one = surgeEdge({ fee: 0.5, counts: { 1: 1 }, values: { 25: 1 }, golden: { chance: 0, pays: 15 }, dealerHitsSoft17: false });
  assert.ok(one.chargeWorth[25] > 10 && one.chargeWorth[25] < 12, JSON.stringify(one));
});
