const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fair = require('../src/fair');
const { crashPoint } = require('../src/games/crash');
const { colorOf } = require('../src/games/roulette');
const { deal } = require('../src/games/baccarat');
const { score } = require('../src/games/blackjack');
const { totp } = require('../src/providers/totp');
const { NowPaymentsProvider, sortDeep } = require('../src/providers/payments');
const { sniff } = require('../src/kyc');
const dice = require('../src/games/dice');
const plinko = require('../src/games/plinko');

test('provably fair floats are deterministic and in [0,1)', () => {
  const a = fair.take('s', 'c', 1, 20), b = fair.take('s', 'c', 1, 20);
  assert.deepStrictEqual(a, b);
  assert.ok(a.every((f) => f >= 0 && f < 1));
  assert.notDeepStrictEqual(a, fair.take('s', 'c', 2, 20));
});

test('roulette wheel has 7 red, 7 black, 1 green', () => {
  const counts = { red: 0, black: 0, green: 0 };
  for (let i = 0; i < 15; i++) counts[colorOf(i)]++;
  assert.deepStrictEqual(counts, { red: 7, black: 7, green: 1 });
});

test('crash RTP is about 96%', () => {
  let ret = 0; const N = 200000;
  for (let i = 0; i < N; i++) if (crashPoint(Math.random()) >= 2) ret += 2;
  assert.ok(Math.abs(ret / N - 0.96) < 0.015, `rtp ${ret / N}`);
});

test('baccarat naturals stop drawing', () => {
  // player 9 + K (natural 9), banker 2 + 3
  const f = (rank) => (rank - 1) / 52 + 0.001;
  const r = deal([f(9), f(13), f(2), f(3), f(5), f(5)]);
  assert.strictEqual(r.player.length, 2); assert.strictEqual(r.banker.length, 2);
  assert.strictEqual(r.winner, 'player');
});

test('blackjack soft aces', () => {
  assert.strictEqual(score([{ rank: 'A' }, { rank: 'K' }]).total, 21);
  assert.strictEqual(score([{ rank: 'A' }, { rank: 'A' }, { rank: '9' }]).total, 21);
  assert.strictEqual(score([{ rank: 'K' }, { rank: 'Q' }, { rank: '5' }]).total, 25);
});

test('TOTP matches RFC 6238 vector', () => {
  assert.strictEqual(totp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 59000), '287082');
});

test('NOWPayments IPN signature: sorted JSON, HMAC-SHA512', () => {
  const np = new NowPaymentsProvider({ apiKey: 'k', ipnSecret: 'secret', baseUrl: 'x' });
  const body = { payment_status: 'finished', payment_id: 5, order_id: '7', price_amount: 50, pay_amount: 0.001, actually_paid: 0.001 };
  const sig = crypto.createHmac('sha512', 'secret').update(JSON.stringify(sortDeep(body))).digest('hex');
  const ev = np.parseDepositWebhook(JSON.stringify(body), { 'x-nowpayments-sig': sig });
  assert.deepStrictEqual(ev, { providerId: '5', orderId: '7', status: 'finished', usdPaid: 50 });
  assert.throws(() => np.parseDepositWebhook(JSON.stringify(body), { 'x-nowpayments-sig': 'bad' }));
  // underpayment credits proportionally
  const under = { ...body, actually_paid: 0.0005 };
  const sig2 = crypto.createHmac('sha512', 'secret').update(JSON.stringify(sortDeep(under))).digest('hex');
  assert.strictEqual(np.parseDepositWebhook(JSON.stringify(under), { 'x-nowpayments-sig': sig2 }).usdPaid, 25);
});

test('KYC file sniffing ignores the claimed type', () => {
  assert.strictEqual(sniff(Buffer.from('%PDF-1.7 ...')), 'application/pdf');
  assert.strictEqual(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0])), 'image/jpeg');
  assert.strictEqual(sniff(Buffer.from('<html><script>')), null);
});

test('dice returns 96% on every target', () => {
  for (const [dir, t] of [['under', 50], ['over', 49.99], ['under', 2], ['over', 97], ['under', 98], ['under', 0.01]]) {
    const { multiplier, target } = dice.odds(dir, t);
    let wins = 0; // enumerate all 10,000 rolls
    for (let i = 0; i < 10000; i++) { const r = i / 100; if (dir === 'under' ? r < target : r > target) wins++; }
    const rtp = (wins / 10000) * multiplier;
    assert.ok(rtp <= 0.96 + 1e-9 && rtp > 0.959, `${dir} ${t}: rtp ${rtp}`);
  }
  assert.strictEqual(dice.rollFromFloat(0.99999999), 99.99);
  assert.throws(() => dice.odds('under', 99));
});

test('plinko tables are symmetric and each returns ~96%', () => {
  const C = (n, k) => { let r = 1; for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i; return r; };
  const all = plinko.boards();
  const boards = [all.extreme.multipliers];
  for (const r of Object.values(all.normal)) boards.push(...Object.values(r));
  for (const m of boards) {
    const n = m.length - 1;
    assert.deepStrictEqual(m, [...m].reverse());
    const rtp = m.reduce((s, x, k) => s + (C(n, k) / 2 ** n) * x, 0);
    assert.ok(rtp > 0.955 && rtp < 0.97, `rows ${n}: rtp ${rtp}`);
  }
  assert.strictEqual(all.extreme.multipliers[0], 10000);
  assert.deepStrictEqual(plinko.drop([0.1, 0.9, 0.5, 0.49]), { path: [0, 1, 1, 0], slot: 2 });
});
