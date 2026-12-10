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
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL
);
-- Append-only ledger. users.balance is always the balance_after of the latest row.
CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  type TEXT NOT NULL, -- deposit | withdrawal | bet | win | bonus | bonus_forfeit | withdrawal_refund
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

function openDb(path) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  return db;
}

// Runs fn inside a transaction; rolls back on throw.
function tx(db, fn) {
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

module.exports = { openDb, tx };
