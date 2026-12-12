// Bonus wagering (45x, oldest bonus first) and deposit wagering (3x, 15% early-withdrawal fee).
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'casino-wager-'));
process.env.KYC_STORAGE_DIR = path.join(tmp, 'kyc');
const { openDb, tx } = require('../src/db');
const ledger = require('../src/ledger');
const bonus = require('../src/bonus');
const turnover = require('../src/turnover');

const db = openDb(path.join(tmp, 't.db'));
let n = 0;
function user(wantsBonus = 1) {
  return Number(db.prepare(`INSERT INTO users (email, password_hash, first_name, last_name, date_of_birth, address_line1, city, postal_code, country, wants_welcome_bonus)
    VALUES (?, 'x', 'A', 'B', '1990-01-01', 'S', 'C', '1', 'DK', ?)`).run(`w${++n}@x.dk`, wantsBonus).lastInsertRowid);
}
// Same steps as wallet.creditDeposit.
function deposit(uid, coins) {
  return tx(db, () => {
    const id = Number(db.prepare("INSERT INTO deposits (user_id, currency, coins_requested, coins_credited, status) VALUES (?, 'BTC', ?, ?, 'credited')").run(uid, coins, coins).lastInsertRowid);
    const after = ledger.post(db, uid, 'deposit', coins, `deposit:${id}`);
    turnover.onDeposit(db, uid, coins, after - coins);
    return bonus.onDeposit(db, uid, coins);
  });
}
// A losing bet (same steps as games/common.placeBet).
function bet(uid, amount, game = 'roulette') {
  tx(db, () => {
    ledger.post(db, uid, 'bet', -amount, game);
    bonus.onWager(db, uid, amount, game);
    turnover.onWager(db, uid, amount);
  });
}

test('welcome bonus is 100% with 45x wagering, and stays active until wagered', () => {
  const u = user();
  const b = deposit(u, 600_00);
  assert.deepStrictEqual([b.amount, b.wagerRequired], [600_00, 600_00 * 45]);
  bet(u, 120_00);
  const a = bonus.activeSummary(db, u);
  assert.deepStrictEqual([a.wagered, a.wagerRequired], [120_00, 27_000_00]);
  // Wagering rolls over into the second bonus once the first is done
  const b2 = deposit(u, 1_200_00);
  assert.strictEqual(b2.amount, 600_00); // 50%
  tx(db, () => bonus.onWager(db, u, 27_000_00, 'roulette')); // test-only: wager without moving money
  const s = bonus.status(db, u);
  assert.deepStrictEqual(s.history.map((h) => h.status), ['active', 'completed']);
  assert.strictEqual(s.active.wagered, 120_00);
});

test('opting out skips deposit bonuses; a too-small deposit uses up its slot', () => {
  const u = user(0);
  assert.strictEqual(deposit(u, 600_00), null);
  const v = user();
  assert.strictEqual(deposit(v, 100_00), null); // under the 120 Coins minimum
  assert.strictEqual(deposit(v, 600_00).matchPercent, 50); // next deposit gets the 2nd offer
});

test('deposits must be wagered 3x; withdrawing earlier costs 15% of the un-wagered part', () => {
  const u = user(0);
  deposit(u, 100_00);
  let s = turnover.status(db, u);
  assert.deepStrictEqual([s.required, s.remaining, s.unwagered, s.feeNow], [300_00, 300_00, 100_00, 15_00]);
  // Wager 150 (half): balance 100 -> lose 50 on the way, say. Un-wagered = 150/3 = 50.
  bet(u, 50_00);
  tx(db, () => turnover.onWager(db, u, 100_00)); // test-only: 100 more wagered, won back
  s = turnover.status(db, u);
  assert.deepStrictEqual([s.remaining, s.unwagered], [150_00, 50_00]);
  // Withdraw 30: all 30 is un-wagered money -> 4.50 fee
  assert.deepStrictEqual(turnover.quote(db, u, 30_00), { coins: 30_00, fee: 4_50, receive: 25_50, unwageredPart: 30_00, feePercent: 15, clears: 90_00 });
  // Withdraw everything (50 balance): un-wagered part is 50 -> 7.50
  assert.strictEqual(turnover.quote(db, u, 50_00).fee, 7_50);
  // Paying the fee clears that part; a refund puts it back
  tx(db, () => turnover.onWithdrawal(db, u, 30_00));
  assert.strictEqual(turnover.status(db, u).remaining, 60_00);
  tx(db, () => turnover.onWithdrawalRefund(db, u, 90_00));
  assert.strictEqual(turnover.status(db, u).remaining, 150_00);
  // Fully wagered: no fee
  tx(db, () => turnover.onWager(db, u, 150_00));
  assert.strictEqual(turnover.quote(db, u, 50_00).fee, 0);
});

test('busting a deposit does not leave its requirement on the next one', () => {
  const u = user(0);
  deposit(u, 100_00);
  bet(u, 100_00); // lost it all, 200 still "to wager"
  deposit(u, 50_00);
  const s = turnover.status(db, u);
  assert.deepStrictEqual([s.remaining, s.unwagered], [150_00, 50_00]);
});
