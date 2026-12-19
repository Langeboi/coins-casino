// 1 USD = config.COINS_PER_USD Coins: conversions, and rescaling a database that ran at another rate.
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'casino-rate-'));
const config = require('../src/config');
const money = require('../src/money');
const ledger = require('../src/ledger');
const { openDb, tx, rescaleForCoinRate } = require('../src/db');

test('USD <-> Coins at 12 per dollar', () => {
  assert.strictEqual(config.COINS_PER_USD, 12);
  assert.strictEqual(money.usdToCoins(1), 12_00);
  assert.strictEqual(money.usdToCoins(95), 1_140_00);
  assert.strictEqual(money.usdToCoins(0.001), 1); // rounds down
  assert.strictEqual(money.coinsToUsd(1_200_00), 100);
  // Every Coin amount survives a trip through USD (what a provider echoes back), even when it isn't a whole cent of USD.
  for (const c of [1, 7, 100_00, 123_45, 600_000_00]) {
    assert.strictEqual(money.priceToCoins(money.coinsToUsd(c)), c);
    assert.strictEqual(money.usdToCoins(money.coinsToUsd(c)), c);
  }
});

test('a database from the 1 Coin = 1 USD days is rescaled once, keeping the ledger straight', () => {
  const file = path.join(tmp, 'old.db');
  let db = openDb(file);
  const id = Number(db.prepare(`INSERT INTO users (email, password_hash, first_name, last_name, date_of_birth, address_line1, city, postal_code, country)
    VALUES ('old@x.dk', 'x', 'A', 'B', '1990-01-01', 's', 'c', '1', 'DK')`).run().lastInsertRowid);
  tx(db, () => ledger.post(db, id, 'admin_adjustment', 50_00, 'test'));
  db.prepare("INSERT INTO bonuses (user_id, kind, amount, wager_required, wagered) VALUES (?, 'deposit', 10_00, 450_00, 5_00)").run(id);
  db.prepare("INSERT INTO bonuses (user_id, kind, amount, wager_required, wagered, status) VALUES (?, 'deposit', 10_00, 450_00, 450_00, 'completed')").run(id);
  db.prepare('INSERT INTO user_vip (user_id, wagered, rakeback_milli) VALUES (?, 90_00, 5000)').run(id);
  db.prepare('INSERT INTO deposit_wagering (user_id, remaining, required) VALUES (?, 100_00, 150_00)').run(id);
  db.prepare("INSERT INTO deposit_limits (user_id, period, amount) VALUES (?, 'day', 200_00)").run(id);
  db.prepare("INSERT INTO withdrawals (user_id, currency, address, coins, fee) VALUES (?, 'BTC', 'bc1q', 20_00, 3_00)").run(id);
  db.prepare("INSERT INTO withdrawals (user_id, currency, address, coins, status) VALUES (?, 'BTC', 'bc1q', 20_00, 'sent')").run(id);
  db.prepare("UPDATE app_meta SET value = '1' WHERE key = 'coins_per_usd'").run(); // pretend it ran at the old rate
  db.close();

  db = openDb(file); // startup does the rescale
  assert.strictEqual(ledger.balance(db, id), 600_00);
  assert.ok(ledger.audit(db).ok);
  const last = db.prepare('SELECT type, amount, ref FROM transactions WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(id);
  assert.deepStrictEqual({ ...last }, { type: 'rate_change', amount: 550_00, ref: 'coin-rate:1->12' });
  const bonuses = db.prepare('SELECT status, amount, wager_required, wagered FROM bonuses WHERE user_id = ? ORDER BY id').all(id).map((r) => ({ ...r }));
  assert.deepStrictEqual(bonuses, [
    { status: 'active', amount: 120_00, wager_required: 5_400_00, wagered: 60_00 },
    { status: 'completed', amount: 10_00, wager_required: 450_00, wagered: 450_00 }, // history untouched
  ]);
  assert.deepStrictEqual({ ...db.prepare('SELECT wagered, rakeback_milli FROM user_vip WHERE user_id = ?').get(id) }, { wagered: 1_080_00, rakeback_milli: 60000 });
  assert.deepStrictEqual({ ...db.prepare('SELECT remaining, required FROM deposit_wagering WHERE user_id = ?').get(id) }, { remaining: 1_200_00, required: 1_800_00 });
  assert.strictEqual(db.prepare('SELECT amount FROM deposit_limits WHERE user_id = ?').get(id).amount, 2_400_00);
  assert.deepStrictEqual(db.prepare('SELECT status, coins, fee FROM withdrawals WHERE user_id = ? ORDER BY id').all(id).map((r) => [r.status, r.coins, r.fee]),
    [['pending_review', 240_00, 36_00], ['sent', 20_00, 0]]);
  db.close();

  db = openDb(file); // only once
  assert.strictEqual(ledger.balance(db, id), 600_00);
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE type = 'rate_change'").get().n, 1);
  db.close();
});

test('a new database just records the rate', () => {
  const db = openDb(path.join(tmp, 'new.db'));
  assert.strictEqual(db.prepare("SELECT value FROM app_meta WHERE key = 'coins_per_usd'").get().value, '12');
  rescaleForCoinRate(db, 12);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM transactions').get().n, 0);
});
