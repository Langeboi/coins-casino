// Double-spend protection and the deposit / withdrawal structure: database-level once-only rules, final states,
// the payment timeline, dropped payments and the payments-to-ledger reconciliation.
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'casino-money-'));
process.env.KYC_STORAGE_DIR = path.join(tmp, 'kyc');
const config = require('../src/config');
const { openDb, tx } = require('../src/db');
const ledger = require('../src/ledger');
const { createWallet } = require('../src/wallet');
const { reconcile } = require('../src/reconcile');
const events = require('../src/payment-events');
const { MockPaymentProvider } = require('../src/providers/payments');

const db = openDb(path.join(tmp, 't.db'));
const payments = new MockPaymentProvider('money-test');
const wallet = createWallet(db, payments);
let n = 0;
function newUser({ kyc = 'approved', coins = 0 } = {}) {
  const id = Number(db.prepare(`INSERT INTO users (email, password_hash, first_name, last_name, date_of_birth, address_line1, city, postal_code, country, kyc_status, wants_welcome_bonus)
    VALUES (?, 'x', 'Mia', 'Test', '1990-01-01', 'Street 1', 'Aarhus', '8000', 'DK', ?, 0)`).run(`m${++n}@x.dk`, kyc).lastInsertRowid);
  if (coins) tx(db, () => ledger.post(db, id, 'admin_adjustment', coins, 'test'));
  return id;
}
const BTC_ADDR = 'bc1qexampleaddress0000000000000000000';
const status = (kind, id) => db.prepare(`SELECT status FROM ${kind === 'deposit' ? 'deposits' : 'withdrawals'} WHERE id = ?`).get(id).status;

test('the database refuses a second ledger row for the same deposit, withdrawal or refund', () => {
  const u = newUser({ coins: 1000_00 });
  tx(db, () => ledger.post(db, u, 'tip_sent', -10_00, 'tip:999001'));
  assert.throws(() => tx(db, () => ledger.post(db, u, 'tip_sent', -10_00, 'tip:999001')), /UNIQUE|unique|duplicate/);
  tx(db, () => ledger.post(db, u, 'withdrawal_refund', 10_00, 'withdrawal:999001'));
  assert.throws(() => tx(db, () => ledger.post(db, u, 'withdrawal_refund', 10_00, 'withdrawal:999001')), /UNIQUE|unique|duplicate/);
  // Other types (bets, wins) are free to repeat a ref.
  tx(db, () => ledger.post(db, u, 'bet', -1_00, 'dice'));
  tx(db, () => ledger.post(db, u, 'bet', -1_00, 'dice'));
  assert.ok(ledger.audit(db).ok);
});

test('credited deposits and finished withdrawals can never change state again', async () => {
  const u = newUser();
  const addr = db.prepare("INSERT INTO deposit_addresses (user_id, currency, address, provider_ref) VALUES (?, 'BTC', 'bc1qfinal000000000000000000000000000', 'final-1') RETURNING *").get(u);
  await wallet.applyChainEvent({ currency: 'BTC', address: addr.address, providerId: 'BTC:final:0', txHash: 'a'.repeat(64), cryptoPaid: '0.001', confirmations: 2, need: 2, blockHeight: 1 });
  const d = db.prepare("SELECT * FROM deposits WHERE provider_id = 'BTC:final:0'").get();
  assert.strictEqual(d.status, 'credited');
  assert.throws(() => db.prepare("UPDATE deposits SET status = 'held' WHERE id = ?").run(d.id), /final/);
  assert.throws(() => db.prepare('UPDATE deposits SET coins_credited = coins_credited * 2 WHERE id = ?').run(d.id), /final/);
  db.prepare("UPDATE deposits SET note = 'admin note' WHERE id = ?").run(d.id); // harmless columns stay editable

  const w = newUser({ coins: 1000_00 });
  const out = await wallet.withdraw(w, { currency: 'BTC', coins: 300, address: BTC_ADDR });
  wallet.reject(out.id, 'no');
  assert.throws(() => db.prepare("UPDATE withdrawals SET status = 'pending_review' WHERE id = ?").run(out.id), /final/);
  assert.throws(() => wallet.reject(out.id, 'again'), /waiting for review/);
  assert.strictEqual(ledger.balance(db, w), 1000_00);
});

test('a player cancel cannot refund a withdrawal an admin has started paying out', async () => {
  config.withdrawals.payouts = 'provider';
  const orig = payments.sendPayout;
  let release;
  payments.sendPayout = ({ withdrawalId }) => new Promise((r) => { release = () => r({ ref: `slow-${withdrawalId}`, status: 'sent' }); });
  try {
    const u = newUser({ coins: 10_000_00 });
    const w = await wallet.withdraw(u, { currency: 'BTC', coins: 7_000, address: BTC_ADDR }); // over the auto cap: waits for an admin
    assert.strictEqual(w.status, 'pending_review');
    const paying = wallet.processWithdrawal(w.id, 1); // admin clicked Send, payout in flight
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(status('withdrawal', w.id), 'processing');
    assert.throws(() => wallet.cancelWithdrawal(u, w.id), /can no longer be cancelled/);
    assert.throws(() => wallet.reject(w.id, 'too late'), /waiting for review/);
    release();
    assert.strictEqual((await paying).status, 'sent');
    assert.strictEqual(ledger.balance(db, u), 3_000_00); // paid once, never refunded
    assert.deepStrictEqual(events.list(db, 'withdrawal', w.id).map((e) => e.to_status), ['pending_review', 'processing', 'sent']);
  } finally {
    config.withdrawals.payouts = 'manual';
    payments.sendPayout = orig;
  }
});

test('deposit timeline: every step recorded once; replays add nothing; reconciliation agrees', async () => {
  const u = newUser();
  const addr = db.prepare("INSERT INTO deposit_addresses (user_id, currency, address, provider_ref) VALUES (?, 'BTC', 'bc1qtimeline0000000000000000000000000', 'tl-1') RETURNING *").get(u);
  const ev = (confirmations) => ({ currency: 'BTC', address: addr.address, providerId: 'BTC:tl:0', txHash: 'b'.repeat(64), cryptoPaid: '0.002', confirmations, need: 2, blockHeight: confirmations ? 10 : null });
  await wallet.applyChainEvent(ev(0));
  await wallet.applyChainEvent(ev(0)); // same again: no new step
  await wallet.applyChainEvent(ev(1));
  // Twenty copies of the final event at once: credited exactly once.
  await Promise.all(Array.from({ length: 20 }, () => wallet.applyChainEvent(ev(2))));
  const d = db.prepare("SELECT * FROM deposits WHERE provider_id = 'BTC:tl:0'").get();
  assert.strictEqual(d.status, 'credited');
  assert.strictEqual(ledger.balance(db, u), d.coins_credited);
  const tl = events.list(db, 'deposit', d.id);
  assert.deepStrictEqual(tl.map((e) => [e.from_status, e.to_status, e.confirmations, e.source]), [
    [null, 'confirming', 0, 'chain'], ['confirming', 'confirming', 1, 'chain'], ['confirming', 'credited', 2, 'chain'],
  ]);
  assert.strictEqual(tl[2].coins, d.coins_credited);
  const detail = wallet.adminPayment('deposit', d.id);
  assert.deepStrictEqual(detail.ledger.map((t) => [t.type, t.amount]), [['deposit', d.coins_credited]]);
  assert.ok(reconcile(db).ok, JSON.stringify(reconcile(db).problems));
});

test('a payment that never confirms is dropped, and comes back if it shows up again', async () => {
  const u = newUser();
  const addr = db.prepare("INSERT INTO deposit_addresses (user_id, currency, address, provider_ref) VALUES (?, 'BTC', 'bc1qdropped00000000000000000000000000', 'dr-1') RETURNING *").get(u);
  const ev = (confirmations) => ({ currency: 'BTC', address: addr.address, providerId: 'BTC:dr:0', txHash: 'c'.repeat(64), cryptoPaid: '0.001', confirmations, need: 2, blockHeight: null });
  await wallet.applyChainEvent(ev(0));
  const id = db.prepare("SELECT id FROM deposits WHERE provider_id = 'BTC:dr:0'").get().id;
  assert.strictEqual(wallet.dropStaleDeposits(), 0); // fresh: left alone
  db.prepare("UPDATE deposits SET updated_at = datetime('now', '-73 hours') WHERE id = ?").run(id);
  assert.strictEqual(wallet.dropStaleDeposits(), 1);
  assert.strictEqual(status('deposit', id), 'dropped');
  assert.strictEqual(ledger.balance(db, u), 0);
  await wallet.applyChainEvent(ev(2)); // it was mined after all
  assert.strictEqual(status('deposit', id), 'credited');
  assert.deepStrictEqual(events.list(db, 'deposit', id).map((e) => e.to_status), ['confirming', 'dropped', 'credited']);
});

test('held deposit: credited by an admin once; a second decision is refused', async () => {
  const u = newUser();
  const addr = db.prepare("INSERT INTO deposit_addresses (user_id, currency, address, provider_ref) VALUES (?, 'BTC', 'bc1qheld000000000000000000000000000000', 'hd-1') RETURNING *").get(u);
  await wallet.applyChainEvent({ currency: 'BTC', address: addr.address, providerId: 'BTC:hd:0', txHash: 'd'.repeat(64), cryptoPaid: '0.000001', confirmations: 2, need: 2, blockHeight: 1 }); // dust
  const d = db.prepare("SELECT * FROM deposits WHERE provider_id = 'BTC:hd:0'").get();
  assert.strictEqual(d.status, 'held');
  wallet.resolveHeldDeposit(d.id, 'credit', 1);
  assert.throws(() => wallet.resolveHeldDeposit(d.id, 'credit', 1), /Only held/);
  assert.throws(() => wallet.resolveHeldDeposit(d.id, 'returned', 1, 'tx'), /Only held/);
  assert.strictEqual(ledger.balance(db, u), d.coins_requested);
  assert.deepStrictEqual(events.list(db, 'deposit', d.id).map((e) => [e.to_status, e.source]), [['confirming', 'chain'], ['held', 'chain'], ['credited', 'admin']]);
});

test('reconciliation catches Coins that appear without a deposit behind them', () => {
  assert.ok(reconcile(db).ok, JSON.stringify(reconcile(db).problems));
  const u = newUser();
  tx(db, () => ledger.post(db, u, 'deposit', 50_00, 'deposit:424242')); // e.g. a bug or a hand-written row
  const r = reconcile(db);
  assert.ok(!r.ok);
  assert.ok(r.problems.some((p) => p.issue.startsWith('ledger deposit row without') && p.ref === 'deposit:424242'));
  assert.ok(ledger.audit(db).ok); // the balance itself still matches its ledger: only reconciliation sees it
});
