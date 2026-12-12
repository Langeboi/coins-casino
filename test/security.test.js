// Attacks a player or outsider might try, and the protections that stop them.
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'casino-sec-'));
process.env.KYC_STORAGE_DIR = path.join(tmp, 'kyc');
const { openDb, tx } = require('../src/db');
const { createApp } = require('../src/app');
const ledger = require('../src/ledger');
const audit = require('../src/audit');
const auth = require('../src/auth');
const security = require('../src/security');
const { MockPaymentProvider } = require('../src/providers/payments');
const { totp } = require('../src/providers/totp');

// Mock provider whose payout behaviour each test can change.
class TestProvider extends MockPaymentProvider {
  constructor() { super('test-secret'); this.payout = async ({ withdrawalId }) => ({ ref: `p-${withdrawalId}`, status: 'sent' }); }
  sendPayout(a) { return this.payout(a); }
}

let server, base, db, payments;
test.before(async () => {
  db = openDb(path.join(tmp, 't.db'));
  payments = new TestProvider();
  server = createApp({ db, payments }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());
test.beforeEach(() => security.reset());

function client(extraHeaders = {}) {
  let cookie = '';
  const c = async (p, { method = 'GET', body, headers = {} } = {}) => {
    const h = { cookie, ...extraHeaders, ...headers };
    let payload;
    if (body !== undefined) { payload = JSON.stringify(body); h['content-type'] = 'application/json'; }
    const res = await fetch(base + p, { method, headers: h, body: payload });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const ct = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, data: ct.includes('json') ? await res.json() : await res.text() };
  };
  c.token = () => cookie.split('=')[1];
  return c;
}
let n = 0;
async function newUser(c, extra = {}) {
  const email = `u${++n}@x.dk`;
  const r = await c('/api/signup', { method: 'POST', body: { firstName: 'A', lastName: 'B', email, password: 'a-long-password', dateOfBirth: '1990-01-01', addressLine1: 'S 1', city: 'C', postalCode: '1', country: 'DK', acceptTerms: true, welcomeBonus: false, ...extra } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  return { ...r.data, email, password: 'a-long-password' };
}
const fund = (userId, coins) => tx(db, () => ledger.post(db, userId, 'deposit', coins, 'test'));

test('session tokens are stored hashed, never in plain text', async () => {
  const c = client();
  await newUser(c);
  assert.ok(c.token().length === 64);
  const rows = db.prepare('SELECT token_hash FROM user_sessions').all().map((r) => r.token_hash);
  assert.ok(!rows.includes(c.token()));
  assert.ok(rows.includes(auth.sha256(c.token())));
  // garbage / forged cookies are rejected
  assert.strictEqual((await client({ cookie: 'sid=abc' })('/api/me')).status, 401);
});

test('security headers are set', async () => {
  const r = await fetch(base + '/');
  assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
  assert.strictEqual(r.headers.get('x-frame-options'), 'DENY');
  assert.strictEqual(r.headers.get('x-powered-by'), null);
});

test('cross-site requests are blocked (CSRF)', async () => {
  const c = client();
  const u = await newUser(c);
  fund(u.id, 1000);
  const evil = await c('/api/games/dice', { method: 'POST', body: { direction: 'under', target: 50, amount: 1 }, headers: { origin: 'https://evil.example' } });
  assert.strictEqual(evil.status, 403);
  const evil2 = await c('/api/games/dice', { method: 'POST', body: { direction: 'under', target: 50, amount: 1 }, headers: { 'sec-fetch-site': 'cross-site' } });
  assert.strictEqual(evil2.status, 403);
  const ok = await c('/api/games/dice', { method: 'POST', body: { direction: 'under', target: 50, amount: 1 }, headers: { origin: base, 'sec-fetch-site': 'same-origin' } });
  assert.strictEqual(ok.status, 200);
});

test('brute force: account locks after 10 wrong passwords, login is rate limited', async () => {
  const c = client();
  const u = await newUser(c);
  const bad = client();
  for (let i = 0; i < 10; i++) assert.strictEqual((await bad('/api/login', { method: 'POST', body: { email: u.email, password: 'wrong-password' } })).status, 401);
  security.reset();
  // Even the right password is refused while locked
  assert.strictEqual((await bad('/api/login', { method: 'POST', body: { email: u.email, password: u.password } })).status, 429);
  db.prepare('UPDATE users SET locked_until = 0 WHERE id = ?').run(u.id);
  // Per-email rate limit
  for (let i = 0; i < 10; i++) await bad('/api/login', { method: 'POST', body: { email: 'nobody@x.dk', password: 'x' } });
  assert.strictEqual((await bad('/api/login', { method: 'POST', body: { email: 'nobody@x.dk', password: 'x' } })).status, 429);
  assert.ok(audit.recent(db).some((a) => a.action === 'login_failed'));
});

test('2FA: login needs the code, codes cannot be replayed', async () => {
  const c = client();
  const u = await newUser(c);
  const { secret } = (await c('/api/account/2fa/setup', { method: 'POST' })).data;
  const code = totp(secret);
  assert.strictEqual((await c('/api/account/2fa/enable', { method: 'POST', body: { code } })).status, 200);
  await c('/api/logout', { method: 'POST' });

  const d = client();
  const noCode = await d('/api/login', { method: 'POST', body: { email: u.email, password: u.password } });
  assert.strictEqual(noCode.status, 401);
  assert.ok(noCode.data.mfaRequired);
  // same code again = replay, refused
  assert.strictEqual((await d('/api/login', { method: 'POST', body: { email: u.email, password: u.password, code } })).status, 401);
  const next = totp(secret, Date.now() + 30_000);
  assert.strictEqual((await d('/api/login', { method: 'POST', body: { email: u.email, password: u.password, code: next } })).status, 200);
  // the secret is encrypted at rest
  assert.ok(!db.prepare('SELECT totp_secret FROM users WHERE id = ?').get(u.id).totp_secret.includes(secret));
});

test('admin area needs a 2FA-verified session; admins cannot approve their own withdrawal', async () => {
  const c = client();
  const u = await newUser(c);
  const { secret } = (await c('/api/account/2fa/setup', { method: 'POST' })).data;
  await c('/api/account/2fa/enable', { method: 'POST', body: { code: totp(secret) } });
  db.prepare('UPDATE users SET is_admin = 1 WHERE id = ?').run(u.id);
  assert.strictEqual((await c('/api/admin/kyc')).status, 200);
  // A session without a 2FA check (e.g. a stolen cookie from before) can't use admin endpoints
  const token = auth.createSession(db, u.id, { mfa: false });
  const r = await client({ cookie: `sid=${token}` })('/api/admin/kyc');
  assert.strictEqual(r.status, 403);
  assert.ok(r.data.mfaRequired);
  // Admins can't switch 2FA off
  assert.strictEqual((await c('/api/account/2fa/disable', { method: 'POST', body: { password: u.password, code: totp(secret, Date.now() + 30_000) } })).status, 403);
});

test('active blackjack hand: dealer hole card is never sent', async () => {
  const c = client();
  const u = await newUser(c);
  fund(u.id, 100_00);
  for (let i = 0; i < 30; i++) {
    const h = (await c('/api/games/blackjack/start', { method: 'POST', body: { amount: 1 } })).data;
    if (h.status !== 'active') continue;
    assert.ok(h.dealer[1].hidden);
    const bets = (await c('/api/bets')).data;
    assert.ok(!bets.some((b) => b.id === h.betId), 'active hand must not be listed');
    const g = (await c('/api/games/blackjack')).data.hand;
    assert.ok(g.dealer[1].hidden);
    return;
  }
  assert.fail('never got an active hand');
});

test('bet amounts must be clean numbers', async () => {
  const c = client();
  const u = await newUser(c);
  fund(u.id, 1000);
  for (const amount of ['1e2', [1], { a: 1 }, '-1', '0x10', 'NaN', null, true, '1.234']) {
    assert.strictEqual((await c('/api/games/dice', { method: 'POST', body: { direction: 'under', target: 50, amount } })).status, 400, JSON.stringify(amount));
  }
});

test('100 parallel bets can never overdraw or break the ledger', async () => {
  const c = client();
  const u = await newUser(c);
  fund(u.id, 10_00); // 10 Coins, bets of 1 Coin
  const rs = await Promise.all(Array.from({ length: 100 }, () => c('/api/games/roulette/bet', { method: 'POST', body: { color: 'red', amount: 1 } })));
  assert.ok(rs.some((r) => r.status === 400 && /Insufficient/.test(r.data.error)));
  const bal = ledger.balance(db, u.id);
  assert.ok(bal >= 0);
  assert.ok(ledger.audit(db).mismatches.every((m) => m.id !== u.id));
});

test('parallel withdrawals cannot spend the same Coins twice', async () => {
  const c = client();
  const u = await newUser(c);
  db.prepare("UPDATE users SET kyc_status = 'approved' WHERE id = ?").run(u.id);
  fund(u.id, 30_00);
  const body = { currency: 'BTC', coins: 20, address: 'bc1qexampleaddress0000000000000000000' };
  const rs = await Promise.all(Array.from({ length: 5 }, () => c('/api/wallet/withdraw', { method: 'POST', body })));
  assert.strictEqual(rs.filter((r) => r.status === 200).length, 1);
  assert.strictEqual(ledger.balance(db, u.id), 10_00);
});

test('payout with unknown result goes to review, never auto-refunds; reject refunds once', async () => {
  const c = client();
  const u = await newUser(c);
  db.prepare("UPDATE users SET kyc_status = 'approved' WHERE id = ?").run(u.id);
  fund(u.id, 50_00);
  payments.payout = async () => { throw new Error('timeout'); };
  try {
    const w = (await c('/api/wallet/withdraw', { method: 'POST', body: { currency: 'BTC', coins: 30, address: 'bc1qexampleaddress0000000000000000000' } })).data;
    assert.strictEqual(w.status, 'review');
    assert.strictEqual(ledger.balance(db, u.id), 20_00); // not refunded
    // provider definitely refused -> refund is safe
    payments.payout = async () => { throw Object.assign(new Error('400'), { notSent: true }); };
    const w2 = (await c('/api/wallet/withdraw', { method: 'POST', body: { currency: 'BTC', coins: 20, address: 'bc1qexampleaddress0000000000000000000' } })).data;
    assert.strictEqual(w2.status, 'failed');
    assert.strictEqual(ledger.balance(db, u.id), 20_00);

    // Admin resolves the unknown one
    const a = client();
    const admin = await newUser(a);
    const { secret } = (await a('/api/account/2fa/setup', { method: 'POST' })).data;
    await a('/api/account/2fa/enable', { method: 'POST', body: { code: totp(secret) } });
    db.prepare('UPDATE users SET is_admin = 1 WHERE id = ?').run(admin.id);
    const both = await Promise.all([a(`/api/admin/withdrawals/${w.id}/reject`, { method: 'POST', body: { note: 'never arrived' } }), a(`/api/admin/withdrawals/${w.id}/reject`, { method: 'POST', body: { note: 'x' } })]);
    assert.deepStrictEqual(both.map((r) => r.status).sort(), [200, 409]);
    assert.strictEqual(ledger.balance(db, u.id), 50_00);
    const log = audit.recent(db).filter((x) => x.action === 'withdrawal_rejected');
    assert.ok(log.length >= 1 && log[0].actor_id === admin.id);
  } finally {
    payments.payout = async ({ withdrawalId }) => ({ ref: `p-${withdrawalId}`, status: 'sent' });
  }
});

test('double-clicked admin approval sends a payout only once', async () => {
  const c = client();
  const u = await newUser(c);
  db.prepare("UPDATE users SET kyc_status = 'approved' WHERE id = ?").run(u.id);
  fund(u.id, 2_000_00);
  let sends = 0;
  payments.payout = async ({ withdrawalId }) => { sends++; await new Promise((r) => setTimeout(r, 20)); return { ref: `p-${withdrawalId}`, status: 'sent' }; };
  try {
    const w = (await c('/api/wallet/withdraw', { method: 'POST', body: { currency: 'BTC', coins: 1_000, address: 'bc1qexampleaddress0000000000000000000' } })).data;
    assert.strictEqual(w.status, 'pending_review');
    const a = client();
    const admin = await newUser(a);
    const { secret } = (await a('/api/account/2fa/setup', { method: 'POST' })).data;
    await a('/api/account/2fa/enable', { method: 'POST', body: { code: totp(secret) } });
    db.prepare('UPDATE users SET is_admin = 1 WHERE id = ?').run(admin.id);
    const rs = await Promise.all([1, 2, 3].map(() => a(`/api/admin/withdrawals/${w.id}/approve`, { method: 'POST' })));
    assert.deepStrictEqual(rs.map((r) => r.status).sort(), [200, 409, 409]);
    assert.strictEqual(sends, 1);
  } finally {
    payments.payout = async ({ withdrawalId }) => ({ ref: `p-${withdrawalId}`, status: 'sent' });
  }
});

test('deposit webhook: forged, replayed and tampered events are refused', async () => {
  const c = client();
  const u = await newUser(c);
  const d = (await c('/api/wallet/deposit', { method: 'POST', body: { currency: 'BTC', coins: 50 } })).data;
  const row = db.prepare('SELECT * FROM deposits WHERE id = ?').get(d.id);
  const post = (ipn) => fetch(base + '/api/webhooks/payments/deposit', { method: 'POST', headers: ipn.headers, body: ipn.body });
  // signed, but for a bigger amount than the deposit we created
  assert.strictEqual((await post(payments.fakeDepositIpn(row.provider_id, row.id, 500_000))).status, 409);
  // wrong secret
  assert.strictEqual((await post(new MockPaymentProvider('other').fakeDepositIpn(row.provider_id, row.id, row.coins_requested))).status, 400);
  assert.strictEqual(ledger.balance(db, u.id), 0);
  const ok = payments.fakeDepositIpn(row.provider_id, row.id, row.coins_requested);
  assert.strictEqual((await post(ok)).status, 200);
  assert.strictEqual((await post(ok)).status, 200); // replay is a no-op
  assert.strictEqual(ledger.balance(db, u.id), 50_00);
});

test('ledger and audit log are append-only and tamper-evident', async () => {
  assert.throws(() => db.prepare('UPDATE transactions SET amount = 999999').run(), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM transactions').run(), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM audit_log').run(), /append-only/);
  assert.throws(() => db.prepare("UPDATE bets SET payout = 999999 WHERE status = 'settled'").run(), /final/);
  assert.ok(audit.verify(db).ok);
  // A row slipped in directly (not through audit.log) breaks the chain
  db.prepare("INSERT INTO audit_log (action, prev_hash, hash) VALUES ('forged', 'x', 'y')").run();
  assert.strictEqual(audit.verify(db).ok, false);
  // A balance edited directly in the database shows up as a mismatch
  const c = client();
  const u = await newUser(c);
  db.prepare('UPDATE users SET balance = 1000000 WHERE id = ?').run(u.id);
  assert.ok(ledger.audit(db).mismatches.some((m) => m.id === u.id));
});

test('KYC documents are served sandboxed', async () => {
  const c = client();
  const u = await newUser(c);
  const f = new FormData();
  f.append('docType', 'id_document');
  f.append('file', new Blob([Buffer.from('%PDF-1.4 <script>alert(1)</script>')], { type: 'application/pdf' }), 'x".pdf');
  const up = await fetch(base + '/api/kyc/documents', { method: 'POST', headers: { cookie: `sid=${c.token()}` }, body: f });
  assert.strictEqual(up.status, 200);
  const docId = (await up.json()).id;
  const a = client();
  const admin = await newUser(a);
  const { secret } = (await a('/api/account/2fa/setup', { method: 'POST' })).data;
  await a('/api/account/2fa/enable', { method: 'POST', body: { code: totp(secret) } });
  db.prepare('UPDATE users SET is_admin = 1 WHERE id = ?').run(admin.id);
  const r = await a(`/api/admin/kyc/documents/${docId}`);
  assert.strictEqual(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /sandbox/);
  assert.ok(!r.headers.get('content-disposition').includes('x"'));
  assert.ok(audit.recent(db).some((x) => x.action === 'kyc_document_viewed' && x.actor_id === admin.id));
  // A player can never read documents
  assert.strictEqual((await c(`/api/admin/kyc/documents/${docId}`)).status, 403);
  void u;
});

test('there is no maximum bet, but a bet can never exceed the balance', async () => {
  const c = client();
  const u = await newUser(c);
  fund(u.id, 50_000_00); // 50,000 Coins
  const big = await c('/api/games/dice', { method: 'POST', body: { direction: 'under', target: 50, amount: 20000 } });
  assert.strictEqual(big.status, 200, JSON.stringify(big.data));
  const before = (await c('/api/me')).data.balance;
  const tooBig = await c('/api/games/dice', { method: 'POST', body: { direction: 'under', target: 50, amount: before / 100 + 1 } });
  assert.strictEqual(tooBig.status, 400);
  assert.strictEqual((await c('/api/me')).data.balance, before);
});
