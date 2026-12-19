// Removes the betting bots and resets the site's stats. Real player accounts are kept.
//
// Usage (stop the server first, e.g. `pm2 stop <name>`):
//   node scripts/reset-site.js                 dry run: shows what would be removed, changes nothing
//   node scripts/reset-site.js --yes           backs up the database, then resets
//   node scripts/reset-site.js --yes --money   also sets every balance to 0 and clears all money history
//
// Always (with --yes):
//   - deletes every bot account (users.is_bot = 1) and everything that belongs to it
//   - deletes all finished game history: bets, roulette / mega / crash / jackpot rounds, finished coinflips
//     (so My bets, the admin stats, house result, biggest wins, live bets and race leaderboards start from zero)
//   - deletes chat messages, rains and race results
//   - resets the roulette green jackpot to its starting pool (config.roulette.jackpot.seed) and clears the streak,
//     so whatever the bots built up isn't handed to the first real player
//   Kept: real accounts, logins, 2FA, KYC, balances and the ledger, deposits, withdrawals, bonuses, levels,
//   referrals, support tickets, the audit log, settings, and anything still in play (an open blackjack hand,
//   a mines round, a coinflip waiting for a joiner, the current shared rounds), so no player loses a stake.
//
// --money (play-mode test data only): also sets every balance to 0 and deletes the ledger, deposits,
// withdrawals, bonuses, levels / rakeback, referral earnings, tips, reward claims and every round still in play.
// Accounts, KYC, deposit addresses and support tickets stay.
//
// A copy of the database is written next to it first (casino.db.before-reset-<time>). To undo: stop the
// server and copy that file back over the database (and delete the -wal and -shm files next to it).
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
// Same settings as the server: read .env from the app folder when there is one (values already set win).
if (fs.existsSync('.env')) process.loadEnvFile('.env');
const config = require('../src/config');
const { openDb } = require('../src/db');
const ledger = require('../src/ledger');
const audit = require('../src/audit');

const args = new Set(process.argv.slice(2));
const apply = args.has('--yes');
const money = args.has('--money');
const dbPath = path.resolve(config.DB_PATH);

function serverRunning() {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port: config.PORT });
    s.setTimeout(800);
    s.on('connect', () => { s.destroy(); resolve(true); });
    s.on('timeout', () => { s.destroy(); resolve(false); });
    s.on('error', () => resolve(false));
  });
}

(async () => {
  if (process.env.DATABASE_URL) {
    console.error('This reset works on the SQLite file only. On Postgres: back up with pg_dump first (docs/scaling.md), then ask for a Postgres version of this script.');
    process.exit(1);
  }
  if (!fs.existsSync(dbPath)) { console.error(`No database at ${dbPath}. Run this from the app folder (or set DB_PATH).`); process.exit(1); }
  if (apply && await serverRunning()) {
    console.error(`Something is answering on port ${config.PORT}. Stop the server first (pm2 stop <name>), then run this again.`);
    process.exit(1);
  }
  const db = openDb(dbPath);
  const n = (sql, ...p) => db.prepare(sql).get(...p).n;
  const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const maxId = (t) => (has(t) ? db.prepare(`SELECT COALESCE(MAX(id), 0) AS m FROM ${t}`).get().m : 0);

  const bots = db.prepare('SELECT id FROM users WHERE is_bot = 1').all().map((r) => r.id);
  const real = n('SELECT COUNT(*) AS n FROM users WHERE is_bot = 0');
  console.log(`Database: ${dbPath}`);
  console.log(`Bot accounts: ${bots.length}. Real accounts (kept): ${real}.`);
  console.log(`Bets: ${n('SELECT COUNT(*) AS n FROM bets')} (${n('SELECT COUNT(*) AS n FROM bets b JOIN users u ON u.id = b.user_id WHERE u.is_bot = 1')} by bots).`);
  console.log(`Chat messages: ${has('chat_messages') ? n('SELECT COUNT(*) AS n FROM chat_messages') : 0}.`);
  if (money) console.log(`--money: ${n('SELECT COUNT(*) AS n FROM users WHERE is_bot = 0 AND balance != 0')} real balances go to 0 (total ${(db.prepare('SELECT COALESCE(SUM(balance), 0) AS s FROM users WHERE is_bot = 0').get().s / 100).toFixed(2)} Coins).`);
  const jpNow = has('roulette_jackpot') && db.prepare('SELECT amount FROM roulette_jackpot WHERE id = 1').get();
  if (jpNow) console.log(`Roulette jackpot pool: ${(jpNow.amount / 100).toFixed(2)} Coins (goes back to ${(config.roulette.jackpot.seed / 100).toFixed(2)}).`);
  if (!apply) { console.log('\nDry run, nothing changed. Add --yes to reset (a backup is made first).'); return; }

  const backup = `${dbPath}.before-reset-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
  console.log(`Backup written: ${backup}`);

  // Every (table, column) that points at users, so a bot can be removed from all of them.
  const userRefs = [];
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) {
    for (const fk of db.prepare(`PRAGMA foreign_key_list(${name})`).all()) if (fk.table === 'users') userRefs.push([name, fk.from]);
  }
  const del = (sql, ...p) => (db.prepare(sql).run(...p).changes);
  const removed = {};
  const count = (k, c) => { removed[k] = (removed[k] || 0) + c; };

  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN IMMEDIATE');
  // The ledger and bets are append-only by trigger. This offline reset is the one deliberate exception: the
  // guards are lifted inside the transaction and put back, unchanged, before it commits.
  const guards = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN ('transactions', 'bets', 'payment_events')").all();
  try {
    for (const g of guards) db.exec(`DROP TRIGGER ${g.name}`);
    // 1. Bots and everything that belongs to them.
    if (bots.length) {
      const ids = bots.join(',');
      for (const [t, col] of userRefs) count(t, del(`DELETE FROM ${t} WHERE ${col} IN (${ids})`));
      // Rows of other tables hanging off what was just removed.
      if (has('jackpot_rounds')) db.exec('UPDATE jackpot_rounds SET total = (SELECT COALESCE(SUM(amount), 0) FROM jackpot_entries e WHERE e.round_id = jackpot_rounds.id) WHERE status != \'drawn\'');
      count('users', del(`DELETE FROM users WHERE id IN (${ids})`));
    }

    // 2. Finished game history. The newest shared round of each game stays (it may hold live stakes).
    count('bets', del(money ? 'DELETE FROM bets' : "DELETE FROM bets WHERE status = 'settled'"));
    for (const [rounds, children] of [['roulette_rounds', 'roulette_bets'], ['mega_rounds', 'mega_bets'], ['crash_rounds', 'crash_bets'], ['jackpot_rounds', 'jackpot_entries']]) {
      if (!has(rounds)) continue;
      const keepFrom = money ? Infinity : maxId(rounds);
      const cut = money ? 'TRUE' : `round_id < ${keepFrom}`;
      count(children, del(`DELETE FROM ${children} WHERE ${cut}`));
      count(rounds, del(`DELETE FROM ${rounds} WHERE ${money ? 'TRUE' : `id < ${keepFrom}`}`));
    }
    if (has('coinflip_games')) count('coinflip_games', del(money ? 'DELETE FROM coinflip_games' : "DELETE FROM coinflip_games WHERE status != 'open'"));
    if (has('chat_messages')) count('chat_messages', del('DELETE FROM chat_messages'));
    if (has('rains')) {
      const done = money ? 'TRUE' : "rain_id IN (SELECT id FROM rains WHERE status != 'open')";
      count('rain_entries', del(`DELETE FROM rain_entries WHERE ${done}`));
      count('rain_contributions', del(`DELETE FROM rain_contributions WHERE ${done}`));
      count('rains', del(`DELETE FROM rains WHERE ${money ? 'TRUE' : "status != 'open'"}`));
    }
    if (has('race_results')) count('race_results', del('DELETE FROM race_results'));
    if (has('roulette_jackpot')) {
      const jp = db.prepare('SELECT amount, green_streak FROM roulette_jackpot WHERE id = 1').get();
      if (jp) console.log(`Roulette jackpot: ${(jp.amount / 100).toFixed(2)} Coins (streak ${jp.green_streak}) -> ${(config.roulette.jackpot.seed / 100).toFixed(2)} Coins.`);
      db.prepare('UPDATE roulette_jackpot SET amount = ?, green_streak = 0, bonus_pending = 0 WHERE id = 1').run(config.roulette.jackpot.seed);
    }

    // 3. --money: a clean slate for every balance.
    if (money) {
      for (const t of ['payment_events', 'transactions', 'deposits', 'withdrawals', 'bonuses', 'deposit_wagering', 'user_vip', 'vip_rewards', 'vip_weekly', 'affiliate_earnings', 'tips', 'reward_claims', 'casino_tx', 'casino_sessions']) {
        if (has(t)) count(t, del(`DELETE FROM ${t}`));
      }
      if (has('referrals')) db.exec('UPDATE referrals SET wagered = 0, commission_milli = 0');
      db.exec('UPDATE users SET balance = 0');
    }

    for (const g of guards) db.exec(g.sql);
    const broken = db.prepare('PRAGMA foreign_key_check').all();
    if (broken.length) throw new Error(`would leave ${broken.length} dangling rows, e.g. ${JSON.stringify(broken[0])}`);
    const a = ledger.audit(db);
    if (!a.ok) throw new Error(`balances would no longer match the ledger for ${a.mismatches.length} account(s)`);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    db.exec('PRAGMA foreign_keys = ON');
    console.error(`Nothing changed: ${e.message}`);
    process.exit(1);
  }
  db.exec('PRAGMA foreign_keys = ON');
  audit.log(db, { action: 'site_reset', details: { bots: bots.length, money, backup: path.basename(backup) } });
  db.exec('VACUUM');

  console.log('\nRemoved:');
  for (const [k, v] of Object.entries(removed)) if (v) console.log(`  ${k.padEnd(20)} ${v}`);
  console.log(`\nDone. ${real} real accounts kept. Start the server again (pm2 start <name>). Bots stay off unless BOTS is set.`);
})();
