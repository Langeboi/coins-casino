process.env.CHAT = '1'; // chat (and chat rain) are off by default
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'casino-vip-'));
process.env.KYC_STORAGE_DIR = path.join(tmp, 'kyc');
const config = require('../src/config');
const vip = require('../src/vip');
const { openDb, tx } = require('../src/db');
const { createApp } = require('../src/app');
const { MockPaymentProvider } = require('../src/providers/payments');
const ledger = require('../src/ledger');

test('level curve: starts at 0, each level costs more, 2000+ reachable, no cap', () => {
  assert.strictEqual(vip.levelFor(0), 0);
  assert.strictEqual(vip.levelFor(vip.levelAt(1) - 1), 0);
  assert.strictEqual(vip.levelFor(vip.levelAt(1)), 1);
  let prev = 0;
  for (const l of [1, 2, 10, 99, 100, 500, 1999, 2000, 2500]) {
    assert.strictEqual(vip.levelFor(vip.levelAt(l)), l);
    assert.strictEqual(vip.levelFor(vip.levelAt(l) - 1), l - 1);
    const cost = vip.levelAt(l) - vip.levelAt(l - 1);
    assert.ok(cost > prev, `level ${l} should cost more than the one before`);
    prev = cost;
  }
  assert.strictEqual(vip.levelAt(2000), 480_000_000_00); // 480M Coins (40M USD)
  assert.strictEqual(vip.tierFor(0).name, 'Unranked');
  assert.strictEqual(vip.tierFor(2000).name, 'Legend');
});

test('rakeback never pays more than the house edge', () => {
  for (const [, share] of config.rakeback.weekly) assert.ok(share > 0 && share < 100);
  for (const [game, edge] of Object.entries(config.rakeback.edge)) assert.ok(edge <= 0.062, game);
  assert.strictEqual(vip.rateFor(0).share, 5);
  assert.strictEqual(vip.rateFor(6_000_00 - 1).share, 5);
  assert.strictEqual(vip.rateFor(6_000_00).share, 7.5);
  assert.strictEqual(vip.rateFor(1e12).next, null);
  // Monday 00:00 UTC
  const ws = new Date(vip.weekStart(Date.UTC(2026, 11, 12, 15)));
  assert.strictEqual(ws.toISOString(), '2026-12-07T00:00:00.000Z');
});

test('wagering accrues level + rakeback, claim pays it to the ledger', async () => {
  const db = openDb(path.join(tmp, 'unit.db'));
  const id = Number(db.prepare(`INSERT INTO users (email, password_hash, first_name, last_name, date_of_birth, address_line1, city, postal_code, country)
    VALUES ('a@x.dk', 'x', 'A', 'B', '1990-01-01', 's', 'c', '1', 'DK')`).run().lastInsertRowid);
  tx(db, () => ledger.post(db, id, 'admin_adjustment', 12_000_00, 'test'));
  const t = Date.UTC(2026, 11, 8);
  // 4,800 Coins on a 6% game at 5% of edge = 14.40 Coins. Many tiny bets still add up (kept in thousandths of a cent).
  tx(db, () => { for (let i = 0; i < 4000; i++) vip.onWager(db, id, 120, 'dice', t); });
  let s = vip.status(db, id, t);
  assert.strictEqual(s.wagered, 4_800_00);
  assert.strictEqual(s.level, vip.levelFor(4_800_00));
  assert.strictEqual(s.rakeback.available, 1440);
  assert.strictEqual(s.rakeback.weekWagered, 4_800_00);
  // Crossing 6,000 Coins this week raises the share for the next bets.
  tx(db, () => vip.onWager(db, id, 1_200_00, 'dice', t));
  assert.strictEqual(vip.status(db, id, t).rakeback.share, 7.5);
  tx(db, () => vip.onWager(db, id, 1_200_00, 'blackjack', t)); // 0.5% edge x 7.5% = 0.45 Coins
  s = vip.status(db, id, t);
  assert.strictEqual(s.rakeback.available, 1440 + 360 + 45);
  // A new week starts again at the bottom rate, keeps the unclaimed rakeback.
  const next = vip.status(db, id, t + 7 * 86_400_000);
  assert.strictEqual(next.rakeback.weekWagered, 0);
  assert.strictEqual(next.rakeback.share, 5);
  assert.strictEqual(next.rakeback.available, 1845);

  const before = ledger.balance(db, id);
  const r = tx(db, () => vip.claim(db, id));
  assert.strictEqual(r.claimed, 1845);
  assert.strictEqual(ledger.balance(db, id), before + 1845);
  assert.throws(() => tx(db, () => vip.claim(db, id)), /No rakeback/);
  assert.ok(ledger.audit(db).ok);
});

test('API: /api/vip, claim, level on /api/me and in chat', async () => {
  const db = openDb(path.join(tmp, 'api.db'));
  const server = createApp({ db, payments: new MockPaymentProvider() }).listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const c = async (p, { method = 'GET', body } = {}) => {
    const headers = { cookie };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return { status: res.status, data: await res.json() };
  };
  try {
    await c('/api/signup', { method: 'POST', body: { firstName: 'Vi', lastName: 'Pe', email: 'vip@x.dk', password: 'longpassword', dateOfBirth: '1990-05-01', addressLine1: 'Street 1', city: 'Aarhus', postalCode: '8000', country: 'DK', acceptTerms: true } });
    assert.deepStrictEqual((await c('/api/me')).data.level, { level: 0, name: 'Unranked', color: '#93a0b4', from: 0 });
    assert.strictEqual((await c('/api/vip/rakeback/claim', { method: 'POST' })).status, 400);
    const id = (await c('/api/me')).data.id ?? db.prepare("SELECT id FROM users WHERE email = 'vip@x.dk'").get().id;
    tx(db, () => ledger.post(db, id, 'admin_adjustment', 6_000_00, 'test'));
    for (let i = 0; i < 5; i++) assert.strictEqual((await c('/api/games/dice', { method: 'POST', body: { direction: 'under', target: 50, amount: 240 } })).status, 200);
    const s = (await c('/api/vip')).data;
    assert.strictEqual(s.wagered, 1_200_00);
    assert.strictEqual(s.level, 3);
    assert.strictEqual(s.rakeback.available, 360); // 1,200 x 6% x 5%
    const cl = await c('/api/vip/rakeback/claim', { method: 'POST' });
    assert.strictEqual(cl.data.claimed, 360);
    assert.strictEqual((await c('/api/me')).data.level.level, 3);
    await c('/api/chat', { method: 'POST', body: { text: 'hello' } });
    const msg = (await c('/api/chat')).data.messages.find((m) => m.text === 'hello');
    assert.strictEqual(msg.level, 3);
  } finally { server.close(); }
});
