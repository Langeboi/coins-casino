// Permanent deposit addresses, automatic crediting, held deposits and the manual withdrawal queue.
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'casino-pay-'));
process.env.KYC_STORAGE_DIR = path.join(tmp, 'kyc');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const ledger = require('../src/ledger');
const { MockPaymentProvider, MOCK_PRICES } = require('../src/providers/payments');
const { totp } = require('../src/providers/totp');

let server, base, db, payments;
test.before(async () => {
  db = openDb(path.join(tmp, 't.db'));
  payments = new MockPaymentProvider('pay-test');
  server = createApp({ db, payments }).listen(0);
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
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}
let n = 0;
async function newUser(c, extra = {}) {
  const email = `p${++n}@x.dk`;
  await c('/api/signup', { method: 'POST', body: { firstName: 'Pia', lastName: 'Test', email, password: 'longpassword', dateOfBirth: '1990-05-01', addressLine1: 'Street 1', city: 'Odense', postalCode: '5000', country: 'DK', acceptTerms: true, ...extra } });
  return db.prepare('SELECT * FROM users WHERE email = ?').get(email);
}
const hook = (ipn) => fetch(base + '/api/webhooks/payments/deposit', { method: 'POST', headers: ipn.headers, body: ipn.body });
let pid = 0;
const pay = (addr, code, cryptoPaid, status, extra = {}) => hook(payments.fakeAddressIpn({ parentId: addr.provider_ref, paymentId: `p${++pid}`, code, cryptoPaid, status, ...extra }));

test('permanent address: same address every time, credited automatically once confirmed', async () => {
  const c = client();
  const u = await newUser(c);
  const a1 = await c('/api/wallet/address/BTC');
  assert.strictEqual(a1.status, 200, JSON.stringify(a1.data));
  assert.match(a1.data.address, /^bc1q/);
  assert.ok(a1.data.qrSvg.startsWith('<svg'));
  assert.strictEqual(a1.data.rateUsd, MOCK_PRICES.BTC);
  assert.strictEqual(a1.data.confirmations, 2);
  assert.strictEqual((await c('/api/wallet/address/BTC')).data.address, a1.data.address);
  assert.notStrictEqual((await c('/api/wallet/address/ETH')).data.address, a1.data.address);
  assert.strictEqual((await c('/api/wallet/address/XYZ')).status, 400);
  const addr = db.prepare("SELECT * FROM deposit_addresses WHERE user_id = ? AND currency = 'BTC'").get(u.id);

  // Seen on chain, then confirmed: one deposit row, credited at the rate (0.001 BTC = 95 USD = 1,140 Coins), plus welcome bonus.
  const paymentId = 'pay-1';
  const send = (status, confirmations) => hook(payments.fakeAddressIpn({ parentId: addr.provider_ref, paymentId, code: 'BTC', cryptoPaid: '0.001', status, confirmations, txHash: 'f'.repeat(64) }));
  assert.strictEqual((await send('confirming', 0)).status, 200);
  let dep = (await c('/api/wallet')).data.deposits[0];
  assert.deepStrictEqual([dep.status, dep.kind, dep.confirmations, dep.crypto_paid], ['confirming', 'address', 0, '0.001']);
  assert.strictEqual(ledger.balance(db, u.id), 0);
  await send('confirming', 1);
  const fin = await (await send('finished', 2)).json();
  assert.strictEqual(fin.credited, 114000);
  assert.strictEqual(fin.bonus.amount, 114000);
  assert.ok((await (await send('finished', 2)).json()).duplicate); // replay
  dep = (await c('/api/wallet')).data.deposits[0];
  assert.deepStrictEqual([dep.status, dep.coins_credited, dep.tx_hash], ['credited', 114000, 'f'.repeat(64)]);
  assert.strictEqual(ledger.balance(db, u.id), 228000);

  // A second payment to the same address is its own deposit
  assert.strictEqual((await pay(addr, 'BTC', '0.0002', 'finished')).status, 200);
  assert.strictEqual(ledger.balance(db, u.id), 228000 + 22800 + 11400); // 2nd deposit: 50% bonus
  assert.strictEqual((await c('/api/wallet')).data.deposits.length, 2);

  // Forged, wrong coin, unknown address
  const forged = new MockPaymentProvider('other').fakeAddressIpn({ parentId: addr.provider_ref, paymentId: 'x1', code: 'BTC', cryptoPaid: '1', status: 'finished' });
  assert.strictEqual((await hook(forged)).status, 400);
  assert.strictEqual((await pay(addr, 'ETH', '1', 'finished')).status, 409);
  assert.strictEqual((await pay({ provider_ref: 'nope' }, 'BTC', '1', 'finished')).status, 404);
  assert.strictEqual(ledger.balance(db, u.id), 262200);
  // The placeholder payment expiring with nothing paid leaves no trace
  await pay(addr, 'BTC', '0', 'expired');
  assert.strictEqual((await c('/api/wallet')).data.deposits.length, 2);
  // Can't withdraw to a casino deposit address
  db.prepare("UPDATE users SET kyc_status = 'approved' WHERE id = ?").run(u.id);
  await c('/api/bonus/forfeit', { method: 'POST' });
  const self = await c('/api/wallet/withdraw', { method: 'POST', body: { currency: 'BTC', coins: 240, address: addr.address } });
  assert.strictEqual(self.status, 400);
});

test('deposits during a break or over a limit are held for an admin, not dropped', async () => {
  const c = client();
  const u = await newUser(c, { welcomeBonus: false });
  const a = (await c('/api/wallet/address/USDT')).data;
  assert.match(a.address, /^T/);
  const addr = db.prepare("SELECT * FROM deposit_addresses WHERE user_id = ? AND currency = 'USDT'").get(u.id);
  await c('/api/limits/deposit', { method: 'POST', body: { period: 'day', limit: 1200 } });
  assert.deepStrictEqual((await c('/api/wallet/address/USDT')).data.limits, [{ period: 'day', remaining: 120000 }]);
  const first = await (await pay(addr, 'USDT', '80', 'finished')).json();
  assert.strictEqual(first.credited, 96000, JSON.stringify(first));
  const over = await (await pay(addr, 'USDT', '50', 'finished')).json();
  assert.strictEqual(over.held, 60000);
  assert.strictEqual(ledger.balance(db, u.id), 96000);
  const dust = await (await pay(addr, 'USDT', '0.5', 'finished')).json();
  assert.strictEqual(dust.held, 600); // 0.5 USD is under the 12 Coin minimum

  // Break: no address shown, but money that still arrives is held
  await c('/api/limits/exclusion', { method: 'POST', body: { kind: 'break', length: '24h', confirm: true } });
  assert.strictEqual((await c('/api/wallet/address/USDT')).status, 403);

  // Admin credits one held deposit and records that another was sent back
  const ad = client();
  const admin = await newUser(ad);
  const { secret } = (await ad('/api/account/2fa/setup', { method: 'POST' })).data;
  await ad('/api/account/2fa/enable', { method: 'POST', body: { code: totp(secret) } });
  db.prepare('UPDATE users SET is_admin = 1 WHERE id = ?').run(admin.id);
  assert.strictEqual((await ad('/api/me')).data.adminQueue.heldDeposits >= 2, true);
  const held = (await ad('/api/admin/deposits')).data.filter((d) => d.user_id === u.id);
  assert.strictEqual(held.length, 2);
  const big = held.find((d) => d.coins_requested === 60000), small = held.find((d) => d.coins_requested === 600);
  assert.strictEqual((await ad(`/api/admin/deposits/${small.id}/resolve`, { method: 'POST', body: { decision: 'returned' } })).status, 400);
  assert.strictEqual((await ad(`/api/admin/deposits/${small.id}/resolve`, { method: 'POST', body: { decision: 'returned', note: 'sent back, tx abc' } })).status, 200);
  assert.strictEqual((await ad(`/api/admin/deposits/${big.id}/resolve`, { method: 'POST', body: { decision: 'credit' } })).data.credited, 60000);
  assert.strictEqual((await ad(`/api/admin/deposits/${big.id}/resolve`, { method: 'POST', body: { decision: 'credit' } })).status, 409);
  assert.strictEqual(ledger.balance(db, u.id), 156000);
  assert.ok(ledger.audit(db).ok);
});

test('manual withdrawal queue: held while pending, admin view has the context to decide', async () => {
  const c = client();
  const u = await newUser(c, { welcomeBonus: false });
  db.prepare("UPDATE users SET kyc_status = 'approved' WHERE id = ?").run(u.id);
  await c('/api/wallet/address/ETH');
  const addr = db.prepare("SELECT * FROM deposit_addresses WHERE user_id = ? AND currency = 'ETH'").get(u.id);
  await pay(addr, 'ETH', '0.1', 'finished'); // 350 USD = 4,200 Coins
  const to = '0x' + 'ab'.repeat(20);
  assert.strictEqual((await c('/api/wallet/withdraw', { method: 'POST', body: { currency: 'ETH', coins: 300, address: '0x123' } })).status, 400);
  assert.strictEqual((await c('/api/wallet/withdraw', { method: 'POST', body: { currency: 'ETH', coins: 4800, address: to } })).status, 400); // more than the balance
  // Nothing wagered yet: the 15% early-withdrawal fee has to be confirmed first.
  const early = await c('/api/wallet/withdraw', { method: 'POST', body: { currency: 'ETH', coins: 1200, address: to } });
  assert.strictEqual(early.status, 409);
  assert.strictEqual(early.data.feeQuote.fee, 18000);
  const w = (await c('/api/wallet/withdraw', { method: 'POST', body: { currency: 'ETH', coins: 1200, address: to, acceptFee: 18000 } })).data;
  assert.strictEqual(w.status, 'pending_review');
  assert.strictEqual(w.fee, 18000);
  assert.strictEqual(ledger.balance(db, u.id), 300000);

  const ad = client();
  const admin = await newUser(ad);
  const { secret } = (await ad('/api/account/2fa/setup', { method: 'POST' })).data;
  await ad('/api/account/2fa/enable', { method: 'POST', body: { code: totp(secret) } });
  db.prepare('UPDATE users SET is_admin = 1 WHERE id = ?').run(admin.id);
  const q = (await ad('/api/admin/withdrawals')).data;
  assert.strictEqual(q.payouts, 'manual');
  assert.strictEqual(q.rates.ETH, MOCK_PRICES.ETH);
  const row = q.withdrawals.find((x) => x.id === w.id);
  assert.deepStrictEqual([row.deposited, row.withdrawn, row.balance, row.address_shared, row.kyc_status], [420000, 0, 300000, 0, 'approved']);
  // Non-admins can't act
  assert.strictEqual((await c(`/api/admin/withdrawals/${w.id}/mark-sent`, { method: 'POST', body: {} })).status, 403);
  // Paid: moves to history with who did it
  assert.strictEqual((await ad(`/api/admin/withdrawals/${w.id}/mark-sent`, { method: 'POST', body: { txHash: '0x' + 'c'.repeat(64) } })).status, 200);
  assert.strictEqual((await ad(`/api/admin/withdrawals/${w.id}/reject`, { method: 'POST', body: { note: 'late' } })).status, 409);
  const hist = (await ad('/api/admin/withdrawals?view=history')).data.withdrawals.find((x) => x.id === w.id);
  assert.deepStrictEqual([hist.status, hist.reviewer], ['sent', admin.email]);
  assert.strictEqual(ledger.balance(db, u.id), 300000);
});
