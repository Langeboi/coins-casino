// PvP coinflip and jackpot: money moves exactly, the house keeps 5%, wagering counts only when decided,
// results match the published provably fair formulas.
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'casino-pvp-'));
process.env.KYC_STORAGE_DIR = path.join(tmp, 'kyc');
const config = require('../src/config');
const { openDb, tx } = require('../src/db');
const ledger = require('../src/ledger');
const fair = require('../src/fair');
const { createCoinflip, flip } = require('../src/games/coinflip');
const { createJackpot, draw } = require('../src/games/jackpot');

const db = openDb(path.join(tmp, 't.db'));
let clock = 1_700_000_000_000;
const now = () => clock;
let n = 0;
function user(first, coins = 1000) {
  const id = Number(db.prepare(`INSERT INTO users (email, password_hash, first_name, last_name, date_of_birth, address_line1, city, postal_code, country)
    VALUES (?, 'x', ?, 'Test', '1990-01-01', 'a', 'b', 'c', 'DK')`).run(`p${++n}@x.dk`, first).lastInsertRowid);
  if (coins) tx(db, () => ledger.post(db, id, 'admin_adjustment', coins * 100, 'test'));
  return id;
}
const bal = (id) => ledger.balance(db, id);
const wagered = (id) => db.prepare('SELECT wagered FROM user_vip WHERE user_id = ?').get(id)?.wagered || 0;
const sumBalances = () => db.prepare('SELECT SUM(balance) AS s FROM users').get().s;

test('coinflip: join pays the winner 95% of the pot and the result is the published formula', () => {
  const cf = createCoinflip(db, { now });
  const a = user('Ava'), b = user('Ben');
  const before = sumBalances();
  const { game } = cf.create(a, { amount: '100', side: 'heads' });
  assert.strictEqual(bal(a), 900_00);
  assert.strictEqual(wagered(a), 0, 'stake does not count until the flip');
  assert.ok(!('serverSeed' in game) && game.hash.length === 64);
  assert.strictEqual(cf.state(null).open.length, 1);
  const out = cf.join(b, game.id).game;
  assert.strictEqual(out.status, 'done');
  assert.strictEqual(fair.sha256(out.serverSeed), game.hash);
  assert.strictEqual(out.result, flip(out.serverSeed, out.creatorSeed, out.joinerSeed, game.id));
  assert.strictEqual(out.payout, 190_00);
  const winner = out.result === 'heads' ? a : b, loser = winner === a ? b : a;
  assert.strictEqual(bal(winner), 1090_00);
  assert.strictEqual(bal(loser), 900_00);
  assert.strictEqual(before - sumBalances(), 10_00, 'house keeps 5% of the 200 pot');
  assert.deepStrictEqual([wagered(a), wagered(b)], [100_00, 100_00]);
  const rows = db.prepare("SELECT user_id, amount, payout FROM bets WHERE game = 'coinflip' ORDER BY user_id").all();
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows.reduce((s, r) => s + r.amount - r.payout, 0), 10_00);
  assert.throws(() => cf.join(user('Cat'), game.id), /joined this coinflip first/);
  assert.ok(ledger.audit(db).ok);
});

test('coinflip: no self-join, cancel refunds without counting wagering, bot takes the other side', () => {
  const cf = createCoinflip(db, { now });
  const a = user('Dan');
  const g1 = cf.create(a, { amount: 50, side: 'tails' }).game;
  assert.throws(() => cf.join(a, g1.id), /own coinflip/);
  assert.throws(() => cf.callBot(user('Eve'), g1.id), /not found/);
  cf.cancel(a, g1.id);
  assert.strictEqual(bal(a), 1000_00);
  assert.strictEqual(wagered(a), 0);
  assert.throws(() => cf.cancel(a, g1.id), /no longer open/);

  const g2 = cf.create(a, { amount: 50, side: 'tails' }).game;
  const out = cf.callBot(a, g2.id).game;
  assert.strictEqual(out.joiner.bot, true);
  assert.strictEqual(out.joinerSeed, 'house');
  assert.strictEqual(bal(a), out.result === 'tails' ? 1045_00 : 950_00);
  assert.strictEqual(wagered(a), 50_00);
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM bets WHERE game = 'coinflip' AND nonce = ?").get(g2.id).n, 1, 'one bet row: the bot has none');
});

test('coinflip: validation, open-game cap, bonus guard, insufficient balance', () => {
  const cf = createCoinflip(db, { now });
  const a = user('Fay', 20);
  assert.throws(() => cf.create(a, { amount: 1, side: 'edge' }), /heads or tails/);
  assert.throws(() => cf.create(a, { amount: 0.5, side: 'heads' }), /Minimum bet/);
  assert.throws(() => cf.create(a, { amount: 21, side: 'heads' }), /Insufficient/);
  for (let i = 0; i < config.coinflip.maxOpenPerPlayer; i++) cf.create(a, { amount: 1, side: 'heads' });
  assert.throws(() => cf.create(a, { amount: 1, side: 'heads' }), /open coinflips at a time/);
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM coinflip_games WHERE creator_id = ? AND status = 'open'").get(a).n, config.coinflip.maxOpenPerPlayer);
  const b = user('Gus');
  db.prepare("INSERT INTO bonuses (user_id, kind, amount, wager_required, wagered, status) VALUES (?, 'welcome', 100, 4500, 0, 'active')").run(b);
  assert.throws(() => cf.create(b, { amount: 1, side: 'heads' }), /bonus is active/);
  const open = cf.state(null).open.find((g) => g.creator.name === 'Fay T.');
  assert.throws(() => cf.join(b, open.id), /bonus is active/);
});

test('coinflip: bot can be gated behind a wait', () => {
  const cf = createCoinflip(db, { now });
  const a = user('Hal');
  config.coinflip.botAfterSeconds = 10;
  try {
    const g = cf.create(a, { amount: 5, side: 'heads' }).game;
    assert.throws(() => cf.callBot(a, g.id), /after 10 more seconds/);
    clock += 10_000;
    assert.strictEqual(cf.callBot(a, g.id).game.status, 'done');
  } finally { config.coinflip.botAfterSeconds = 0; }
});

test('coinflip: heads and tails are 50/50 over many seeds', () => {
  let heads = 0;
  for (let i = 0; i < 20000; i++) if (flip(crypto.randomBytes(8).toString('hex'), 'a', 'b', i) === 'heads') heads++;
  assert.ok(Math.abs(heads / 20000 - 0.5) < 0.015, `heads ${heads}`);
});

test('jackpot: waits for a second player, counts down, draws by ticket, pays 95% of the pot', () => {
  const jp = createJackpot(db, { now });
  jp.tick();
  const a = user('Ida'), b = user('Jon'), c = user('Kim');
  const before = sumBalances();
  jp.enter(a, { amount: 100 });
  jp.enter(a, { amount: 50 });
  let s = jp.state(a);
  assert.strictEqual(s.round.status, 'waiting');
  assert.strictEqual(s.round.total, 150_00);
  assert.strictEqual(s.round.players[0].mine, true);
  // Alone: can take it back, nothing counted.
  jp.leave(a);
  assert.strictEqual(bal(a), 1000_00);
  assert.strictEqual(wagered(a), 0);
  jp.enter(a, { amount: 100 });
  jp.enter(b, { amount: 300 });
  s = jp.state(null);
  assert.strictEqual(s.round.status, 'countdown');
  assert.strictEqual(s.round.endsAt, clock + config.jackpot.roundSeconds * 1000);
  assert.throws(() => jp.leave(a), /round has started/);
  jp.enter(c, { amount: 100 });
  assert.deepStrictEqual(jp.state(null).round.players.map((p) => p.chance), [0.2, 0.6, 0.2]);
  clock += config.jackpot.roundSeconds * 1000;
  assert.throws(() => jp.enter(c, { amount: 1 }), /closed/);
  jp.tick();
  s = jp.state(null);
  const r = s.round;
  assert.strictEqual(r.status, 'drawn');
  assert.strictEqual(fair.sha256(r.serverSeed), r.hash);
  assert.strictEqual(r.payout, 475_00);
  assert.strictEqual(r.rake, 25_00);
  const entries = db.prepare('SELECT * FROM jackpot_entries WHERE round_id = ? ORDER BY id').all(r.id);
  const d = draw(r.serverSeed, r.id, entries);
  assert.strictEqual(d.ticket, r.winningTicket);
  assert.strictEqual(d.hash, r.entriesHash);
  const winnerId = entries[d.index].user_id;
  const ids = [a, b, c];
  for (const id of ids) assert.strictEqual(bal(id), 1000_00 - entries.filter((e) => e.user_id === id).reduce((x, e) => x + e.amount, 0) + (id === winnerId ? 475_00 : 0));
  assert.strictEqual(before - sumBalances(), 25_00);
  assert.deepStrictEqual(ids.map(wagered), [100_00, 300_00, 100_00]);
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM bets WHERE game = 'jackpot' AND nonce = ?").get(r.id).n, 3);
  // Next round opens after the spin and the winner screen.
  assert.throws(() => jp.enter(a, { amount: 1 }), /closed/);
  clock += (config.jackpot.spinSeconds + config.jackpot.showSeconds) * 1000;
  jp.tick();
  assert.strictEqual(jp.state(null).round.status, 'waiting');
  assert.strictEqual(jp.state(null).history[0].pot, 500_00);
  assert.ok(ledger.audit(db).ok);
});

test('jackpot: win chance follows the stake', () => {
  const entries = [{ id: 1, user_id: 1, amount: 100, client_seed: 'x' }, { id: 2, user_id: 2, amount: 300, client_seed: 'y' }];
  let wins = 0;
  for (let i = 0; i < 20000; i++) if (draw(crypto.randomBytes(8).toString('hex'), i, entries).index === 1) wins++;
  assert.ok(Math.abs(wins / 20000 - 0.75) < 0.015, `wins ${wins}`);
});

test('jackpot: per-player entry cap and bonus guard', () => {
  const jp = createJackpot(db, { now });
  jp.tick();
  const a = user('Lea');
  for (let i = 0; i < config.jackpot.maxEntriesPerPlayer; i++) jp.enter(a, { amount: 1 });
  assert.throws(() => jp.enter(a, { amount: 1 }), /times per round/);
  const b = user('Max');
  db.prepare("INSERT INTO bonuses (user_id, kind, amount, wager_required, wagered, status) VALUES (?, 'welcome', 100, 4500, 0, 'active')").run(b);
  assert.throws(() => jp.enter(b, { amount: 1 }), /bonus is active/);
});
