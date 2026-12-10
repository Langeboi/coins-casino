const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'casino-'));
process.env.KYC_STORAGE_DIR = path.join(tmp, 'kyc');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { MockPaymentProvider } = require('../src/providers/payments');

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
  return async (p, { method = 'GET', body, form } = {}) => {
    const headers = { cookie };
    let payload;
    if (form) payload = form; else if (body !== undefined) { payload = JSON.stringify(body); headers['content-type'] = 'application/json'; }
    const res = await fetch(base + p, { method, headers, body: payload });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const ct = res.headers.get('content-type') || '';
    return { status: res.status, data: ct.includes('json') ? await res.json() : await res.arrayBuffer() };
  };
}
const person = (email, dob = '1990-05-01') => ({ firstName: 'Ann', lastName: 'Test', email, password: 'longpassword', dateOfBirth: dob, addressLine1: 'Street 1', city: 'Copenhagen', postalCode: '2100', country: 'DK', acceptTerms: true });

test('full player journey', async () => {
  const c = client();
  const under = new Date(); under.setFullYear(under.getFullYear() - 17);
  assert.strictEqual((await c('/api/signup', { method: 'POST', body: person('kid@x.dk', under.toISOString().slice(0, 10)) })).status, 400);
  const s = await c('/api/signup', { method: 'POST', body: person('ann@x.dk') });
  assert.strictEqual(s.status, 200, JSON.stringify(s.data));

  // Deposit 50 Coins in BTC, confirm via signed mock webhook -> +50 and +50 welcome bonus
  const d = await c('/api/wallet/deposit', { method: 'POST', body: { currency: 'BTC', coins: 50 } });
  assert.strictEqual(d.status, 200, JSON.stringify(d.data));
  const conf = await c('/api/dev/confirm-deposit', { method: 'POST', body: { id: d.data.id } });
  assert.deepStrictEqual([conf.data.credited, conf.data.bonus.amount], [5000, 5000]);
  // Replaying the same webhook doesn't double credit
  const dep = db.prepare('SELECT * FROM deposits WHERE id = ?').get(d.data.id);
  const ipn = new MockPaymentProvider().fakeDepositIpn(dep.provider_id, dep.id, dep.coins_requested);
  const replay = await fetch(base + '/api/webhooks/payments/deposit', { method: 'POST', headers: ipn.headers, body: ipn.body }).then((r) => r.json());
  assert.ok(replay.duplicate);
  const forged = await fetch(base + '/api/webhooks/payments/deposit', { method: 'POST', headers: { 'x-mock-signature': 'nope' }, body: ipn.body });
  assert.strictEqual(forged.status, 400);
  assert.strictEqual((await c('/api/me')).data.balance, 10000);

  // Bonus max-bet rule
  assert.strictEqual((await c('/api/games/roulette', { method: 'POST', body: { color: 'red', amount: 50 } })).status, 400);
  // Games
  const r = await c('/api/games/roulette', { method: 'POST', body: { color: 'red', amount: 1 } });
  assert.ok(['red', 'black', 'green'].includes(r.data.color));
  const cr = await c('/api/games/crash', { method: 'POST', body: { amount: 1, cashout: 1.5 } });
  assert.ok(cr.data.crashPoint >= 1);
  const ba = await c('/api/games/baccarat', { method: 'POST', body: { side: 'banker', amount: 1 } });
  assert.ok(['player', 'banker', 'tie'].includes(ba.data.winner));
  let bj = (await c('/api/games/blackjack/start', { method: 'POST', body: { amount: 1 } })).data;
  while (bj.status === 'active') bj = (await c('/api/games/blackjack/action', { method: 'POST', body: { action: 'stand' } })).data;
  assert.ok(bj.outcome);

  // Ledger always matches the balance
  const me = (await c('/api/me')).data;
  const sum = db.prepare('SELECT SUM(amount) AS s FROM transactions WHERE user_id = ?').get(me.id).s;
  assert.strictEqual(sum, me.balance);
  assert.strictEqual(me.bonus.wagered, 400);

  // Withdrawal blocked until KYC
  const addr = 'bc1qexampleaddress0000000000000000000';
  assert.strictEqual((await c('/api/wallet/withdraw', { method: 'POST', body: { currency: 'BTC', coins: 20, address: addr } })).status, 403);

  // KYC: upload, reject HTML disguised as PNG, submit
  const up = async (docType, buf, name) => { const f = new FormData(); f.append('docType', docType); f.append('file', new Blob([buf], { type: 'image/png' }), name); return c('/api/kyc/documents', { method: 'POST', form: f }); };
  assert.strictEqual((await up('id_document', Buffer.from('<html>'), 'x.png')).status, 400);
  assert.strictEqual((await c('/api/kyc/submit', { method: 'POST' })).status, 400);
  const pdf = Buffer.from('%PDF-1.4 passport scan');
  for (const t of ['id_document', 'proof_of_address', 'selfie']) assert.strictEqual((await up(t, pdf, `${t}.pdf`)).status, 200);
  assert.strictEqual((await c('/api/kyc/submit', { method: 'POST' })).data.status, 'pending');
  // stored encrypted on disk
  const files = fs.readdirSync(process.env.KYC_STORAGE_DIR);
  assert.ok(files.every((f) => !fs.readFileSync(path.join(process.env.KYC_STORAGE_DIR, f)).includes('passport')));

  // Non-admin can't reach admin; admin approves
  assert.strictEqual((await c('/api/admin/kyc')).status, 403);
  const admin = client();
  await admin('/api/signup', { method: 'POST', body: person('boss@x.dk') });
  db.prepare("UPDATE users SET is_admin = 1 WHERE email = 'boss@x.dk'").run();
  const q = (await admin('/api/admin/kyc')).data;
  assert.strictEqual(q.length, 1);
  const doc = await admin(`/api/admin/kyc/documents/${q[0].documents[0].id}`);
  assert.strictEqual(Buffer.from(doc.data).toString(), '%PDF-1.4 passport scan');
  assert.strictEqual((await admin(`/api/admin/kyc/${q[0].id}`, { method: 'POST', body: { decision: 'approved' } })).status, 200);

  // Still blocked by active bonus; forfeit, then withdraw small (auto) and large (review)
  assert.strictEqual((await c('/api/wallet/withdraw', { method: 'POST', body: { currency: 'BTC', coins: 20, address: addr } })).status, 403);
  await c('/api/bonus/forfeit', { method: 'POST' });
  const w = await c('/api/wallet/withdraw', { method: 'POST', body: { currency: 'BTC', coins: 20, address: addr } });
  assert.strictEqual(w.data.status, 'sent', JSON.stringify(w.data));
  db.prepare('UPDATE users SET balance = balance + 100000 WHERE id = ?').run(me.id); // test-only top up
  const big = await c('/api/wallet/withdraw', { method: 'POST', body: { currency: 'USDT', coins: 600, address: 'TXexampleaddress000000000000000000' } });
  assert.strictEqual(big.data.status, 'pending_review');
  const rej = await admin(`/api/admin/withdrawals/${big.data.id}/reject`, { method: 'POST', body: { note: 'AML' } });
  assert.strictEqual(rej.status, 200);
  const after = (await c('/api/me')).data.balance;
  const rows = db.prepare("SELECT type FROM transactions WHERE user_id = ? ORDER BY id DESC LIMIT 1").get(me.id);
  assert.strictEqual(rows.type, 'withdrawal_refund');
  assert.ok(after > 0);
});

test('blackjack splits and side bets keep the ledger straight', async () => {
  const c = client();
  await c('/api/signup', { method: 'POST', body: person('split@x.dk') });
  const d = await c('/api/wallet/deposit', { method: 'POST', body: { currency: 'BTC', coins: 200 } });
  await c('/api/dev/confirm-deposit', { method: 'POST', body: { id: d.data.id } });
  const rules = (await c('/api/games/blackjack/rules')).data;
  assert.strictEqual(rules.sideBets.perfectPairs.perfect, 25);
  assert.strictEqual(rules.sideBets.twentyOnePlus3.suitedTrips, 100);

  assert.strictEqual((await c('/api/games/blackjack/start', { method: 'POST', body: { amount: 1, perfectPairs: 0.01 } })).status, 400);
  let splits = 0, sideBets = 0;
  for (let i = 0; i < 300 && splits < 2; i++) {
    let bj = (await c('/api/games/blackjack/start', { method: 'POST', body: { amount: 0.1, perfectPairs: 0.1, twentyOnePlus3: 0.1 } })).data;
    assert.ok(bj.side.perfectPairs && bj.side.twentyOnePlus3, JSON.stringify(bj));
    sideBets++;
    if (bj.canSplit) {
      bj = (await c('/api/games/blackjack/action', { method: 'POST', body: { action: 'split' } })).data;
      assert.strictEqual(bj.hands.length, 2);
      assert.strictEqual(bj.amount, 40);
      assert.strictEqual((await c('/api/games/blackjack/action', { method: 'POST', body: { action: 'split' } })).status, bj.status === 'active' ? 400 : 404);
      splits++;
    }
    while (bj.status === 'active') bj = (await c('/api/games/blackjack/action', { method: 'POST', body: { action: bj.canDouble ? 'double' : 'stand' } })).data;
    assert.ok(bj.outcome);
    const handsPay = bj.hands.reduce((s, h) => s + h.payout, 0);
    const sidePay = (bj.side.perfectPairs?.payout || 0) + (bj.side.twentyOnePlus3?.payout || 0);
    assert.strictEqual(bj.payout, handsPay + sidePay);
  }
  assert.ok(splits > 0, 'expected at least one pair in 300 hands');
  const me = (await c('/api/me')).data;
  assert.strictEqual(db.prepare('SELECT SUM(amount) AS s FROM transactions WHERE user_id = ?').get(me.id).s, me.balance);
  const bets = db.prepare("SELECT SUM(amount) AS a, SUM(payout) AS p FROM bets WHERE user_id = ? AND game = 'blackjack'").get(me.id);
  const tx = db.prepare("SELECT SUM(CASE WHEN type = 'bet' THEN -amount ELSE 0 END) AS a, SUM(CASE WHEN type = 'win' THEN amount ELSE 0 END) AS p FROM transactions WHERE user_id = ?").get(me.id);
  assert.deepStrictEqual([bets.a, bets.p], [tx.a, tx.p]);
  assert.ok(sideBets > 0);
});
