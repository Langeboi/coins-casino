const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'casino-stats-'));
process.env.KYC_STORAGE_DIR = path.join(tmp, 'kyc');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { createStats, parseRange, toCsv } = require('../src/stats');
const { MockPaymentProvider } = require('../src/providers/payments');

const db = openDb(path.join(tmp, 's.db'));
const stats = createStats(db);

function addUser(email, created, extra = {}) {
  return Number(db.prepare(`INSERT INTO users (email, password_hash, first_name, last_name, date_of_birth, address_line1, city, postal_code, country, balance, is_admin, created_at)
    VALUES (?, 'x', 'First', 'Last', '1990-01-01', 'Street', 'City', '1000', 'DK', ?, ?, ?)`).run(email, extra.balance || 0, extra.admin ? 1 : 0, created).lastInsertRowid);
}
function addBet(userId, game, amount, payout, at, status = 'settled') {
  const seed = db.prepare("INSERT INTO seeds (user_id, server_seed, server_seed_hash, client_seed) VALUES (?, 's', 'h', 'c')").run(userId).lastInsertRowid;
  db.prepare("INSERT INTO bets (user_id, game, amount, payout, seed_id, nonce, result, status, created_at) VALUES (?, ?, ?, ?, ?, 0, '{}', ?, ?)")
    .run(userId, game, amount, payout, seed, status, at);
}
const tx = (userId, type, amount, at) => db.prepare('INSERT INTO transactions (user_id, type, amount, balance_after, created_at) VALUES (?, ?, ?, 0, ?)').run(userId, type, amount, at);

const alice = addUser('alice@x.dk', '2026-11-01 10:00:00', { balance: 1234 });
const bob = addUser('bob@x.dk', '2026-11-03 10:00:00', { balance: 500 });
addUser('carol@x.dk', '2026-11-20 10:00:00');
const boss = addUser('boss@x.dk', '2026-10-01 10:00:00', { admin: true });

// Nov 1-3: roulette + a brand-new game id ("plinko") that stats must pick up with no code change
addBet(alice, 'roulette', 1000, 2000, '2026-11-01 12:00:00'); // player +10
addBet(alice, 'roulette', 1000, 0, '2026-11-02 12:00:00');
addBet(bob, 'roulette', 500, 0, '2026-11-03 12:00:00');
addBet(bob, 'plinko', 200, 2000, '2026-11-03 13:00:00'); // player +18, biggest win
addBet(alice, 'crash', 300, 0, '2026-12-01 09:00:00'); // outside the Nov range
addBet(alice, 'blackjack', 999, 0, '2026-11-02 12:00:00', 'active'); // open hand, never counted

db.prepare("INSERT INTO deposits (user_id, currency, coins_requested, coins_credited, status, created_at, credited_at) VALUES (?, 'BTC', 5000, 5000, 'credited', '2026-11-01 11:00:00', '2026-11-01 11:05:00')").run(alice);
db.prepare("INSERT INTO deposits (user_id, currency, coins_requested, coins_credited, status, created_at, credited_at) VALUES (?, 'ETH', 2000, 2000, 'credited', '2026-11-03 11:00:00', '2026-11-03 11:01:00')").run(bob);
db.prepare("INSERT INTO deposits (user_id, currency, coins_requested, coins_credited, status, created_at, credited_at) VALUES (?, 'BTC', 1000, 1000, 'credited', '2026-11-02 11:00:00', '2026-11-02 11:01:00')").run(alice);
db.prepare("INSERT INTO deposits (user_id, currency, coins_requested, status, created_at) VALUES (?, 'LTC', 999, 'expired', '2026-11-02 11:00:00')").run(bob);
db.prepare("INSERT INTO withdrawals (user_id, currency, address, coins, status, created_at) VALUES (?, 'BTC', 'addr', 3000, 'sent', '2026-11-02 15:00:00')").run(alice);
db.prepare("INSERT INTO withdrawals (user_id, currency, address, coins, status, created_at) VALUES (?, 'BTC', 'addr', 9999, 'rejected', '2026-11-02 16:00:00')").run(alice);
db.prepare("INSERT INTO withdrawals (user_id, currency, address, coins, status, created_at) VALUES (?, 'USDT', 'addr', 700, 'pending_review', '2026-11-03 16:00:00')").run(bob);
db.prepare("INSERT INTO bonuses (user_id, kind, amount, wager_required, wagered, status, created_at) VALUES (?, 'welcome', 5000, 150000, 2000, 'forfeited', '2026-11-01 11:05:00')").run(alice);
tx(alice, 'bonus', 5000, '2026-11-01 11:05:00');
tx(alice, 'bonus_forfeit', -4000, '2026-11-02 14:00:00');

const NOV = { from: '2026-11-01', to: '2026-11-30' };

test('parseRange validates and picks a bucket', () => {
  assert.strictEqual(parseRange(NOV).bucket, 'day');
  assert.strictEqual(parseRange({ from: '2026-11-01', to: '2026-11-01' }).bucket, 'hour');
  assert.strictEqual(parseRange({}).bucket, 'month');
  assert.throws(() => parseRange({ from: 'yesterday' }));
  assert.throws(() => parseRange({ from: '2026-12-01', to: '2026-11-01' }));
  assert.throws(() => parseRange({ bucket: 'year' }));
});

test('overview totals for a range', () => {
  const o = stats.overview(NOV);
  assert.strictEqual(o.kpis.rounds, 4);
  assert.strictEqual(o.kpis.wagered, 2700);
  assert.strictEqual(o.kpis.paid, 4000);
  assert.strictEqual(o.kpis.ggr, -1300);
  assert.strictEqual(o.kpis.biggest_win, 1800);
  assert.strictEqual(o.kpis.bonus_cost, 1000);
  assert.strictEqual(o.kpis.ngr, -2300);
  assert.strictEqual(o.kpis.deposits, 8000);
  assert.strictEqual(o.kpis.first_time_depositors, 2);
  assert.strictEqual(o.kpis.withdrawals, 3700); // rejected excluded
  assert.strictEqual(o.kpis.withdrawals_pending, 700);
  assert.strictEqual(o.kpis.signups, 3);
  assert.strictEqual(o.live.open_blackjack_hands, 1);
  assert.strictEqual(o.series.length, 30); // every day of November, gaps filled
  assert.strictEqual(o.series[0].bucket, '2026-11-01');
  assert.strictEqual(o.series[0].wagered, 1000);
  assert.strictEqual(o.series[0].deposits, 5000);
  assert.strictEqual(o.series[10].wagered, 0);
});

test('weekly and monthly buckets start on Monday / the 1st', () => {
  const w = stats.overview({ ...NOV, bucket: 'week' });
  assert.strictEqual(w.series[0].bucket, '2026-10-26'); // Monday before Sun Nov 1
  assert.strictEqual(w.series[0].wagered, 1000);
  assert.strictEqual(w.series[1].bucket, '2026-11-02');
  assert.strictEqual(w.series[1].wagered, 1700);
  const m = stats.overview({ bucket: 'month' });
  assert.deepStrictEqual(m.series.map((r) => r.bucket), ['2026-10-01', '2026-11-01', '2026-12-01']);
});

test('games are generic over the game id', () => {
  const g = stats.games(NOV);
  const by = Object.fromEntries(g.games.map((r) => [r.game, r]));
  assert.deepStrictEqual(Object.keys(by).sort(), ['plinko', 'roulette']);
  assert.strictEqual(by.roulette.wagered, 2500);
  assert.strictEqual(by.roulette.ggr, 500);
  assert.strictEqual(by.roulette.rtp, 0.8);
  assert.strictEqual(by.plinko.rtp, 10);
  assert.strictEqual(g.biggest_wins[0].game, 'plinko');
  assert.strictEqual(g.biggest_wins[0].multiplier, 10);
  assert.ok('plinko:wagered' in g.series[0]);

  const one = stats.game('roulette', NOV);
  assert.strictEqual(one.totals.rounds, 3);
  assert.strictEqual(one.top_players[0].email, 'alice@x.dk');
  assert.strictEqual(one.bet_sizes.find((b) => b.label === '10–50').rounds, 2);
});

test('player leaderboard sorts, searches and drills down', () => {
  const u = stats.users({ ...NOV, sort: 'deposits' });
  assert.strictEqual(u.users[0].email, 'alice@x.dk');
  assert.strictEqual(u.users[0].deposits, 6000);
  assert.strictEqual(u.users[0].net_deposits, 3000);
  assert.strictEqual(u.total, 4);
  assert.strictEqual(stats.users({ ...NOV, active: '1' }).total, 2);
  assert.strictEqual(stats.users({ q: 'bob' }).users.length, 1);
  assert.strictEqual(stats.users({ sort: 'nonsense' }).sort, 'wagered');

  const d = stats.user(alice, NOV);
  assert.strictEqual(d.lifetime.rounds, 3); // includes the Dec crash bet
  assert.strictEqual(d.in_range.rounds, 2);
  assert.strictEqual(d.lifetime.bonus_net, 1000);
  assert.strictEqual(d.recent_bets.length, 4); // includes the open hand
  assert.throws(() => stats.user(9999, {}), /not found/);
});

test('payments by coin and status', () => {
  const p = stats.payments(NOV);
  assert.deepStrictEqual(p.deposits_by_coin.map((r) => [r.currency, r.coins, r.count]), [['BTC', 6000, 2], ['ETH', 2000, 1]]);
  assert.ok(p.deposits_by_status.find((r) => r.status === 'expired'));
  assert.deepStrictEqual(p.withdrawals_by_coin.map((r) => [r.currency, r.coins]), [['BTC', 3000], ['USDT', 700]]);
  assert.strictEqual(p.series[1].net, -2000); // Nov 2: +1000 deposit, 3000 sent, rejected one ignored
  assert.strictEqual(p.deposit_series_by_coin[0].BTC, 5000);
  assert.strictEqual(p.top_depositors[0].coins, 6000);
});

test('bonus costs', () => {
  const b = stats.bonuses(NOV);
  assert.strictEqual(b.kpis.granted, 5000);
  assert.strictEqual(b.kpis.forfeited, 4000);
  assert.strictEqual(b.kpis.net_cost, 1000);
  assert.strictEqual(b.kpis.forfeited_count, 1);
});

test('csv escapes text but keeps negative numbers', () => {
  assert.strictEqual(toCsv([{ a: '=HYPERLINK()', b: -5, c: 'x,y' }]), "a,b,c\n'=HYPERLINK(),-5,\"x,y\"");
});

test('stats endpoints are admin-only', async () => {
  const server = createApp({ db, payments: new MockPaymentProvider() }).listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const login = async (id) => {
      const token = require('../src/auth').createSession(db, id, { mfa: true });
      return (p) => fetch(base + p, { headers: { cookie: `sid=${token}` } });
    };
    const player = await login(alice);
    assert.strictEqual((await player('/api/admin/stats/overview')).status, 403);
    db.prepare('UPDATE users SET totp_enabled = 1 WHERE id = ?').run(boss); // admin area needs 2FA
    const admin = await login(boss);
    for (const p of ['overview', 'games', 'games/plinko', 'users', `users/${bob}`, 'payments', 'bonuses']) {
      const r = await admin(`/api/admin/stats/${p}?from=2026-11-01&to=2026-11-30`);
      assert.strictEqual(r.status, 200, p);
    }
    assert.strictEqual((await admin('/api/admin/stats/overview?from=bad')).status, 400);
    const csv = await admin('/api/admin/stats/users?format=csv');
    assert.match(csv.headers.get('content-type'), /text\/csv/);
    assert.match(await csv.text(), /^id,email,/);
  } finally {
    server.close();
  }
});
