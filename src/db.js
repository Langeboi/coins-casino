const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('./config');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  date_of_birth TEXT NOT NULL,
  address_line1 TEXT NOT NULL,
  city TEXT NOT NULL,
  postal_code TEXT NOT NULL,
  country TEXT NOT NULL,
  phone TEXT,
  balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
  kyc_status TEXT NOT NULL DEFAULT 'none', -- none | pending | approved | retry | rejected
  kyc_note TEXT,
  is_admin INTEGER NOT NULL DEFAULT 0,
  wants_welcome_bonus INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Sessions are stored by SHA-256 of the cookie token, so a leaked database or backup can't be used to log in.
DROP TABLE IF EXISTS sessions;
CREATE TABLE IF NOT EXISTS user_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  mfa_at INTEGER, -- set when this session passed a 2FA check
  ip TEXT,
  user_agent TEXT
);
CREATE INDEX IF NOT EXISTS user_sessions_user ON user_sessions(user_id);
-- Tamper-evident admin/security log. Each row's hash covers the previous row's hash.
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  actor_id INTEGER,
  action TEXT NOT NULL,
  target TEXT,
  ip TEXT,
  details TEXT,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL
);
-- Append-only ledger. users.balance is always the balance_after of the latest row.
CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  type TEXT NOT NULL, -- deposit | withdrawal | bet | win | bonus | bonus_forfeit | withdrawal_refund | rate_change | ...
  amount INTEGER NOT NULL, -- signed cents
  balance_after INTEGER NOT NULL,
  ref TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS tx_user ON transactions(user_id, id);
CREATE TABLE IF NOT EXISTS seeds (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  server_seed TEXT NOT NULL,
  server_seed_hash TEXT NOT NULL,
  client_seed TEXT NOT NULL,
  nonce INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  revealed_at TEXT
);
CREATE TABLE IF NOT EXISTS bets (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  game TEXT NOT NULL,
  amount INTEGER NOT NULL,
  payout INTEGER NOT NULL DEFAULT 0,
  seed_id INTEGER NOT NULL REFERENCES seeds(id),
  nonce INTEGER NOT NULL,
  result TEXT NOT NULL, -- JSON
  status TEXT NOT NULL DEFAULT 'settled', -- active | settled
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS bonuses (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL,
  amount INTEGER NOT NULL,
  wager_required INTEGER NOT NULL,
  wagered INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active', -- active | completed | forfeited
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- One row per deposit request ("pay X of currency Y to this address"). Credited once, on provider confirmation.
CREATE TABLE IF NOT EXISTS deposits (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  provider_id TEXT UNIQUE,
  currency TEXT NOT NULL,
  address TEXT,
  crypto_amount TEXT,
  coins_requested INTEGER NOT NULL,
  coins_credited INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'waiting', -- waiting | confirming | credited | failed | expired
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  credited_at TEXT
);
-- One permanent deposit address per user and coin. Every payment to it becomes its own row in deposits (kind = 'address').
CREATE TABLE IF NOT EXISTS deposit_addresses (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  currency TEXT NOT NULL,
  address TEXT NOT NULL,
  extra_id TEXT, -- memo / destination tag, for coins that need one
  provider_ref TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, currency)
);
-- Small key/value store for the blockchain watcher (e.g. the last Ethereum block scanned).
CREATE TABLE IF NOT EXISTS chain_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS withdrawals (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  currency TEXT NOT NULL,
  address TEXT NOT NULL,
  coins INTEGER NOT NULL,
  crypto_amount TEXT,
  status TEXT NOT NULL DEFAULT 'pending_review', -- pending_review | processing | sent | failed | rejected
  provider_ref TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS kyc_documents (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  doc_type TEXT NOT NULL, -- id_document | id_document_back | proof_of_address | selfie | other
  original_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  storage_key TEXT NOT NULL UNIQUE,
  iv TEXT NOT NULL,
  auth_tag TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS kyc_reviews (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  admin_id INTEGER NOT NULL REFERENCES users(id),
  decision TEXT NOT NULL, -- approved | rejected | retry
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Profile extras kept out of users so existing databases need no migration.
CREATE TABLE IF NOT EXISTS user_profiles (
  user_id INTEGER PRIMARY KEY REFERENCES users(id),
  avatar_preset TEXT,
  avatar_mime TEXT,
  avatar_data BLOB,
  avatar_updated_at INTEGER NOT NULL DEFAULT 0
);
-- Responsible gambling. Lowering a limit applies at once; raising or removing one waits a cooling-off period.
CREATE TABLE IF NOT EXISTS deposit_limits (
  user_id INTEGER NOT NULL REFERENCES users(id),
  period TEXT NOT NULL, -- day | week | month
  amount INTEGER, -- cents; NULL = no limit
  pending_amount INTEGER,
  has_pending INTEGER NOT NULL DEFAULT 0,
  pending_from INTEGER, -- ms epoch when the pending change takes effect
  PRIMARY KEY (user_id, period)
);
CREATE TABLE IF NOT EXISTS exclusions (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL, -- break | self_exclusion
  until INTEGER NOT NULL, -- ms epoch
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS exclusions_user ON exclusions(user_id, until);
-- Levels and rakeback (src/vip.js). wagered counts every stake ever placed; rakeback is kept in
-- thousandths of a cent so tiny bets still add up, and is paid out in whole cents when claimed.
CREATE TABLE IF NOT EXISTS user_vip (
  user_id INTEGER PRIMARY KEY REFERENCES users(id),
  wagered INTEGER NOT NULL DEFAULT 0,
  rakeback_milli INTEGER NOT NULL DEFAULT 0,
  rakeback_claimed INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS vip_weekly (
  user_id INTEGER NOT NULL REFERENCES users(id),
  week TEXT NOT NULL, -- Monday of the week, YYYY-MM-DD (UTC)
  wagered INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, week)
);
-- VIP rewards (src/vip.js): one row per level-up / tier-up payout, so players can see what they got and when.
-- amount_milli is thousandths of a cent, like user_vip.reward_milli where it waits to be claimed.
CREATE TABLE IF NOT EXISTS vip_rewards (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL, -- level | tier
  level INTEGER NOT NULL,
  tier TEXT,
  amount_milli INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS vip_rewards_user ON vip_rewards(user_id, id);
-- Referrals (src/referrals.js). Each player has one code; a referred player belongs to one referrer for life.
CREATE TABLE IF NOT EXISTS referral_codes (
  user_id INTEGER PRIMARY KEY REFERENCES users(id),
  code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS referrals (
  referred_id INTEGER PRIMARY KEY REFERENCES users(id),
  referrer_id INTEGER NOT NULL REFERENCES users(id),
  wagered INTEGER NOT NULL DEFAULT 0, -- cents the referred player has bet since joining
  commission_milli INTEGER NOT NULL DEFAULT 0, -- commission earned from them, thousandths of a cent
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS referrals_referrer ON referrals(referrer_id);
CREATE TABLE IF NOT EXISTS affiliate_earnings (
  user_id INTEGER PRIMARY KEY REFERENCES users(id),
  available_milli INTEGER NOT NULL DEFAULT 0,
  claimed INTEGER NOT NULL DEFAULT 0 -- cents
);
-- Deposit wagering (src/turnover.js): how much still has to be bet before deposits are free to withdraw.
-- required is the target set at the last deposit, so the front end can draw a progress bar.
CREATE TABLE IF NOT EXISTS deposit_wagering (
  user_id INTEGER PRIMARY KEY REFERENCES users(id),
  remaining INTEGER NOT NULL DEFAULT 0,
  required INTEGER NOT NULL DEFAULT 0
);
-- Payment timeline (src/payment-events.js): one row for every step of every deposit and withdrawal (created, seen
-- on chain, each new confirmation, held, credited, dropped, sent, refunded ...), with where it came from (chain
-- watcher, provider webhook, admin, player, system). Append-only, like the ledger.
CREATE TABLE IF NOT EXISTS payment_events (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL, -- deposit | withdrawal
  ref_id INTEGER NOT NULL, -- deposits.id or withdrawals.id
  user_id INTEGER NOT NULL REFERENCES users(id),
  from_status TEXT,
  to_status TEXT NOT NULL,
  confirmations INTEGER,
  crypto TEXT, -- crypto amount seen / sent at this step
  coins INTEGER, -- Coin cents credited / debited / refunded at this step
  source TEXT NOT NULL, -- chain | webhook | player | admin | system
  actor_id INTEGER,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS payment_events_ref ON payment_events(kind, ref_id, id);
-- Indexes for the admin stats queries
CREATE INDEX IF NOT EXISTS bets_created ON bets(created_at);
CREATE INDEX IF NOT EXISTS bets_game_created ON bets(game, created_at);
CREATE INDEX IF NOT EXISTS bets_user ON bets(user_id, created_at);
CREATE INDEX IF NOT EXISTS tx_created ON transactions(created_at, type);
CREATE INDEX IF NOT EXISTS deposits_user ON deposits(user_id, status);
CREATE INDEX IF NOT EXISTS deposits_created ON deposits(created_at);
CREATE INDEX IF NOT EXISTS withdrawals_user ON withdrawals(user_id);
CREATE INDEX IF NOT EXISTS withdrawals_created ON withdrawals(created_at);
CREATE INDEX IF NOT EXISTS users_created ON users(created_at);
CREATE INDEX IF NOT EXISTS bonuses_created ON bonuses(created_at);
`;

// Ledger and audit rows can never be edited or deleted, even by a bug in the app.
const GUARDS = `
CREATE TRIGGER IF NOT EXISTS transactions_no_update BEFORE UPDATE ON transactions BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS transactions_no_delete BEFORE DELETE ON transactions BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;
-- Third-party casino games (src/casino.js). A session is handed to the aggregator at launch; every wallet call it
-- makes is stored once by its transaction id, so a retried call never moves money twice.
CREATE TABLE IF NOT EXISTS casino_sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  game_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS casino_tx (
  tx_id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  game_id TEXT NOT NULL,
  round_id TEXT,
  action TEXT NOT NULL, -- bet | win | rollback
  amount INTEGER NOT NULL, -- cents of a Coin, unsigned
  ref_tx TEXT, -- rollback: the bet it cancels
  balance_after INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS casino_tx_round ON casino_tx(user_id, round_id);
CREATE TABLE IF NOT EXISTS casino_games (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  provider TEXT NOT NULL,
  kind TEXT NOT NULL, -- slot | live
  type TEXT,
  thumbnail TEXT,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE TRIGGER IF NOT EXISTS payment_events_no_update BEFORE UPDATE ON payment_events BEGIN SELECT RAISE(ABORT, 'payment events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS payment_events_no_delete BEFORE DELETE ON payment_events BEGIN SELECT RAISE(ABORT, 'payment events are append-only'); END;
-- A credited (or sent back) deposit and a finished withdrawal can never change state or amount again, whatever the
-- app code does: this is what makes crediting or refunding twice impossible at the database level.
CREATE TRIGGER IF NOT EXISTS deposits_final BEFORE UPDATE ON deposits WHEN OLD.status IN ('credited', 'returned')
  AND (NEW.status != OLD.status OR NEW.coins_credited != OLD.coins_credited OR NEW.user_id != OLD.user_id) BEGIN SELECT RAISE(ABORT, 'finished deposits are final'); END;
CREATE TRIGGER IF NOT EXISTS withdrawals_final BEFORE UPDATE ON withdrawals WHEN OLD.status IN ('sent', 'rejected', 'failed', 'cancelled')
  AND (NEW.status != OLD.status OR NEW.coins != OLD.coins OR NEW.fee != OLD.fee OR NEW.user_id != OLD.user_id) BEGIN SELECT RAISE(ABORT, 'finished withdrawals are final'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS bets_no_delete BEFORE DELETE ON bets BEGIN SELECT RAISE(ABORT, 'bets cannot be deleted'); END;
CREATE TRIGGER IF NOT EXISTS bets_settled_final BEFORE UPDATE ON bets WHEN OLD.status = 'settled' BEGIN SELECT RAISE(ABORT, 'settled bets are final'); END;
`;

// Columns added after the first release. ALTER TABLE only runs when the column is missing.
const COLUMNS = {
  users: {
    totp_secret: 'TEXT', // encrypted with the data key
    totp_enabled: 'INTEGER NOT NULL DEFAULT 0',
    totp_last_step: 'INTEGER NOT NULL DEFAULT 0', // blocks reuse of the same code
    failed_logins: 'INTEGER NOT NULL DEFAULT 0',
    locked_until: 'INTEGER NOT NULL DEFAULT 0',
    display_currency: 'TEXT', // fiat the deposit page shows amounts in (EUR, DKK, ...); NULL = USD
    is_bot: 'INTEGER NOT NULL DEFAULT 0', // stress-test bot (scripts/stress.js): left out of admin stats and races
  },
  // fee: early-withdrawal fee kept from coins (the player receives coins - fee). wager_cleared: deposit wagering
  // that the fee paid off, given back if the withdrawal is cancelled or rejected.
  withdrawals: { reviewed_by: 'INTEGER', updated_at: 'TEXT', tx_hash: 'TEXT', fee: 'INTEGER NOT NULL DEFAULT 0', wager_cleared: 'INTEGER NOT NULL DEFAULT 0' },
  // kind: invoice (fixed amount, old flow) | address (permanent address). Statuses added for address deposits:
  // confirming (seen on chain) | held (arrived during a break / over a deposit limit: waits for an admin) | returned
  deposits: {
    kind: "TEXT NOT NULL DEFAULT 'invoice'", address_id: 'INTEGER', crypto_paid: 'TEXT', rate_usd: 'REAL',
    tx_hash: 'TEXT', confirmations: 'INTEGER', note: 'TEXT', reviewed_by: 'INTEGER', updated_at: 'TEXT',
    block_height: 'INTEGER', // self-hosted: block the payment was mined in (for confirmations and reorg checks)
  },
  // Self-hosted: chain (btc | ltc | doge | eth) and HD derivation index. ETH, USDT and USDC rows of one player share
  // the same index and address. opened_at / checked_at drive how often the watcher looks at an address.
  deposit_addresses: { chain: 'TEXT', derivation_index: 'INTEGER', opened_at: 'TEXT', checked_at: 'TEXT' },
  // VIP rewards, thousandths of a cent: levelup/tierup build up with every bet and move to reward_milli (claimable)
  // at the next level / tier. rewards_claimed is cents.
  user_vip: { levelup_milli: 'INTEGER NOT NULL DEFAULT 0', tierup_milli: 'INTEGER NOT NULL DEFAULT 0', reward_milli: 'INTEGER NOT NULL DEFAULT 0', rewards_claimed: 'INTEGER NOT NULL DEFAULT 0' },
};

function migrate(db) {
  for (const [table, cols] of Object.entries(COLUMNS)) {
    const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
    for (const [name, type] of Object.entries(cols)) if (!have.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  }
}

// Changing config.COINS_PER_USD on a database that already has players: rescale everything that is still in play
// once, so each balance, bonus, level, limit and pending withdrawal keeps its USD value. Finished history (settled
// bets, credited deposits, sent withdrawals, past ledger rows) keeps the numbers it had at the time. Balances move
// through one 'rate_change' ledger row per player, so the ledger still adds up to every balance.
// Databases from before the rate setting existed were run at 1 Coin = 1 USD.
function rescaleForCoinRate(db, rate) {
  db.exec('CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const saved = db.prepare("SELECT value FROM app_meta WHERE key = 'coins_per_usd'").get();
  const hasUsers = !!db.prepare('SELECT 1 FROM users LIMIT 1').get();
  const from = saved ? Number(saved.value) : hasUsers ? 1 : rate;
  const save = () => db.prepare("INSERT INTO app_meta (key, value) VALUES ('coins_per_usd', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(rate));
  if (from === rate || !hasUsers) return save();
  const f = rate / from;
  const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const scale = (table, cols, where = 'TRUE') => {
    if (!has(table)) return;
    db.exec(`UPDATE ${table} SET ${cols.map((c) => `${c} = CAST(ROUND(${c} * ${f}) AS INTEGER)`).join(', ')} WHERE ${where}`);
  };
  const sc = (n) => (typeof n === 'number' ? Math.round(n * f) : n);
  const outer = db.isTransaction;
  if (!outer) db.exec('BEGIN IMMEDIATE');
  try {
    const ref = `coin-rate:${from}->${rate}`;
    const ins = db.prepare("INSERT INTO transactions (user_id, type, amount, balance_after, ref) VALUES (?, 'rate_change', ?, ?, ?)");
    for (const u of db.prepare('SELECT id, balance FROM users WHERE balance > 0').all()) {
      const after = sc(u.balance);
      if (after === u.balance) continue;
      db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(after, u.id);
      ins.run(u.id, after - u.balance, after, ref);
    }
    scale('bonuses', ['amount', 'wager_required', 'wagered'], "status = 'active'");
    scale('user_vip', ['wagered', 'rakeback_milli', 'rakeback_claimed', 'levelup_milli', 'tierup_milli', 'reward_milli', 'rewards_claimed']);
    scale('referrals', ['wagered', 'commission_milli']);
    scale('affiliate_earnings', ['available_milli', 'claimed']);
    scale('vip_weekly', ['wagered']);
    scale('deposit_wagering', ['remaining', 'required']);
    scale('deposit_limits', ['amount', 'pending_amount']);
    scale('withdrawals', ['coins', 'fee', 'wager_cleared'], "status IN ('pending_review', 'review', 'processing')");
    scale('deposits', ['coins_requested'], "status IN ('waiting', 'confirming', 'partially_paid', 'held')");
    scale('roulette_jackpot', ['amount']);
    if (has('roulette_rounds')) scale('roulette_bets', ['amount'], "round_id IN (SELECT id FROM roulette_rounds WHERE status != 'settled')");
    scale('crash_bets', ['amount'], 'settled = 0');
    // Blackjack hands in progress keep their stakes in the JSON state too.
    for (const b of db.prepare("SELECT id, amount, result FROM bets WHERE status = 'active'").all()) {
      const st = JSON.parse(b.result);
      for (const h of st.hands || []) h.bet = sc(h.bet);
      if ('amount' in st) st.amount = sc(st.amount);
      for (const k of Object.keys(st.side || {})) { st.side[k].bet = sc(st.side[k].bet); st.side[k].payout = sc(st.side[k].payout); }
      if ('sidePayout' in st) st.sidePayout = sc(st.sidePayout);
      if (st.insurance) { st.insurance.bet = sc(st.insurance.bet); st.insurance.payout = sc(st.insurance.payout); }
      db.prepare('UPDATE bets SET amount = ?, result = ? WHERE id = ?').run(sc(b.amount), JSON.stringify(st), b.id);
    }
    save();
    if (!outer) db.exec('COMMIT');
    console.log(`Coin rate changed from ${from} to ${rate} per USD: balances and open amounts rescaled x${f}.`);
  } catch (e) {
    if (!outer) db.exec('ROLLBACK');
    throw e;
  }
}

// Postgres versions of the GUARDS triggers.
const PG_GUARDS = `
CREATE OR REPLACE FUNCTION guard_raise() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '%', TG_ARGV[0]; END $$;
CREATE OR REPLACE FUNCTION guard_settled_final() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN IF OLD.status = 'settled' THEN RAISE EXCEPTION 'settled bets are final'; END IF; RETURN NEW; END $$;
CREATE OR REPLACE TRIGGER transactions_no_update BEFORE UPDATE ON transactions FOR EACH ROW EXECUTE FUNCTION guard_raise('ledger is append-only');
CREATE OR REPLACE TRIGGER transactions_no_delete BEFORE DELETE ON transactions FOR EACH ROW EXECUTE FUNCTION guard_raise('ledger is append-only');
CREATE OR REPLACE TRIGGER audit_no_update BEFORE UPDATE ON audit_log FOR EACH ROW EXECUTE FUNCTION guard_raise('audit log is append-only');
CREATE OR REPLACE TRIGGER audit_no_delete BEFORE DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION guard_raise('audit log is append-only');
CREATE OR REPLACE TRIGGER bets_no_delete BEFORE DELETE ON bets FOR EACH ROW EXECUTE FUNCTION guard_raise('bets cannot be deleted');
CREATE OR REPLACE TRIGGER bets_settled_final BEFORE UPDATE ON bets FOR EACH ROW EXECUTE FUNCTION guard_settled_final();
CREATE OR REPLACE TRIGGER payment_events_no_update BEFORE UPDATE ON payment_events FOR EACH ROW EXECUTE FUNCTION guard_raise('payment events are append-only');
CREATE OR REPLACE TRIGGER payment_events_no_delete BEFORE DELETE ON payment_events FOR EACH ROW EXECUTE FUNCTION guard_raise('payment events are append-only');
CREATE OR REPLACE FUNCTION guard_deposit_final() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN IF OLD.status IN ('credited', 'returned') AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.coins_credited IS DISTINCT FROM OLD.coins_credited OR NEW.user_id IS DISTINCT FROM OLD.user_id)
  THEN RAISE EXCEPTION 'finished deposits are final'; END IF; RETURN NEW; END $$;
CREATE OR REPLACE FUNCTION guard_withdrawal_final() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN IF OLD.status IN ('sent', 'rejected', 'failed', 'cancelled') AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.coins IS DISTINCT FROM OLD.coins OR NEW.fee IS DISTINCT FROM OLD.fee OR NEW.user_id IS DISTINCT FROM OLD.user_id)
  THEN RAISE EXCEPTION 'finished withdrawals are final'; END IF; RETURN NEW; END $$;
CREATE OR REPLACE TRIGGER deposits_final BEFORE UPDATE ON deposits FOR EACH ROW EXECUTE FUNCTION guard_deposit_final();
CREATE OR REPLACE TRIGGER withdrawals_final BEFORE UPDATE ON withdrawals FOR EACH ROW EXECUTE FUNCTION guard_withdrawal_final();
CREATE OR REPLACE VIEW sqlite_master AS SELECT 'table'::text AS type, table_name::text AS name, table_name::text AS tbl_name
  FROM information_schema.tables WHERE table_schema = current_schema();
`;

// Postgres when DATABASE_URL is set, otherwise the SQLite file at `file`.
// With DATABASE_SCHEMA_PER_FILE=1 (the test suite on Postgres) every file name gets its own schema, so each
// test file starts empty just like it does with a fresh SQLite file.
function openDb(file) {
  const url = process.env.DATABASE_URL;
  return url ? openPg(url, file) : openSqlite(file);
}

function openSqlite(file) {
  const db = new DatabaseSync(file);
  db.dialect = 'sqlite';
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA secure_delete = ON;');
  init(db);
  db.exec(GUARDS);
  ensureMoneyIndexes(db);
  return db;
}

// One ledger row per deposit credit, withdrawal debit, fee, refund and tip side, enforced by the database itself
// (partial unique indexes on transactions.ref). Even a bug that called the credit code twice would be refused.
// A database that already holds a duplicate can't get the index: that is reported as an integrity alert instead of
// stopping the server, and moneyIndexProblems lists it on the Admin page.
const MONEY_ONCE = [
  ['tx_once_deposit', "type = 'deposit'", 'ref'],
  ['tx_once_withdrawal', "type = 'withdrawal'", 'ref'],
  ['tx_once_withdrawal_fee', "type = 'withdrawal_fee'", 'ref'],
  ['tx_once_withdrawal_refund', "type = 'withdrawal_refund'", 'ref'],
  ['tx_once_tip_sent', "type = 'tip_sent'", 'ref'],
  ['tx_once_tip_received', "type = 'tip_received'", 'ref'],
  ['tx_once_jackpot', "type = 'jackpot'", 'user_id, ref'],
];
const moneyIndexProblems = [];
function ensureMoneyIndexes(db) {
  moneyIndexProblems.length = 0;
  for (const [name, where, cols] of MONEY_ONCE) {
    const sql = `CREATE UNIQUE INDEX IF NOT EXISTS ${name} ON transactions(${cols}) WHERE ${where}`;
    try {
      if (db.dialect === 'pg') {
        try {
          db.pgExec(`BEGIN; SELECT pg_advisory_xact_lock(72011002); ${sql}; COMMIT;`);
        } catch (e) {
          try { db.pgExec('ROLLBACK'); } catch { /* not in a transaction */ }
          throw e;
        }
      } else db.exec(sql);
    } catch (e) {
      moneyIndexProblems.push({ index: name, error: e.message });
      console.error(`INTEGRITY ALERT: the ledger already holds two rows where only one is allowed (${where}), so ${name} could not be created: ${e.message}`);
    }
  }
}

function pgSchemaFor(file) {
  if (process.env.DATABASE_SCHEMA_PER_FILE === '1') return `t_${crypto.createHash('sha256').update(path.resolve(String(file))).digest('hex').slice(0, 20)}`;
  return process.env.DATABASE_SCHEMA || 'public';
}

function openPg(url, file) {
  const { SyncPgDatabase, quoteIdent } = require('./pg/client');
  const schema = pgSchemaFor(file);
  const db = new SyncPgDatabase(url, { schema, appName: `coins-casino:${process.pid}` });
  // Set-up runs under one lock so several servers starting together don't trip over each other.
  db.pgExec(`BEGIN; SELECT pg_advisory_xact_lock(72011002); CREATE SCHEMA IF NOT EXISTS ${quoteIdent(schema)};
    ${fs.readFileSync(path.join(__dirname, 'pg', 'compat.sql'), 'utf8')}; COMMIT;`);
  db.begin();
  try {
    // The tables the app needs, in Postgres types. The sqlite_master view must exist before init() looks.
    db.pgExec("CREATE OR REPLACE VIEW sqlite_master AS SELECT 'table'::text AS type, table_name::text AS name, table_name::text AS tbl_name FROM information_schema.tables WHERE table_schema = current_schema()");
    init(db);
    db.exec(GUARDS.replace(/CREATE TRIGGER[\s\S]*?END;/g, ''));
    db.pgExec(PG_GUARDS);
    db.commit();
  } catch (e) {
    if (db.isTransaction) db.rollback();
    throw e;
  }
  ensureMoneyIndexes(db);
  return db;
}

function init(db) {
  const hadVip = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'user_vip'").get();
  db.exec(SCHEMA);
  migrate(db);
  // First start with levels: everyone keeps the level their past bets earned.
  if (!hadVip) db.exec("INSERT INTO user_vip (user_id, wagered) SELECT user_id, SUM(amount) FROM bets WHERE status = 'settled' GROUP BY user_id");
  rescaleForCoinRate(db, config.COINS_PER_USD);
}

// Runs fn inside a transaction; rolls back on throw.
// Never pass an async function: the transaction must not stay open across an await.
// Nested calls run inside the outer transaction as a savepoint, so a helper that uses tx() can be called from
// inside another transaction (the shared-game ticks do this).
// On Postgres every transaction takes one cluster-wide lock first (see pg/client.js), so two servers never
// interleave writes: the same one-writer-at-a-time rule SQLite enforced on one server.
let savepoints = 0;
function tx(db, fn) {
  if (fn.constructor.name === 'AsyncFunction') throw new Error('tx() callback must be synchronous');
  if (db.isTransaction) {
    const sp = `sp_${++savepoints}`;
    db.exec(`SAVEPOINT ${sp}`);
    try {
      const out = fn();
      db.exec(`RELEASE SAVEPOINT ${sp}`);
      return out;
    } catch (e) {
      db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
      db.exec(`RELEASE SAVEPOINT ${sp}`);
      throw e;
    }
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

module.exports = { openDb, tx, rescaleForCoinRate, moneyIndexProblems };
