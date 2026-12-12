const config = require('./config');
const ledger = require('./ledger');

// Deposit wagering: every deposit has to be bet config.depositWagering.multiplier (3x) times before it can be
// withdrawn for free. Withdrawing earlier is allowed, but earlyWithdrawalFeePercent (15%) of the part of the
// withdrawal that is still un-wagered deposit money is kept as a fee.
//
// Stored per player as one running number, `remaining` (cents still to bet). Each bet lowers it by its full stake.
// "Un-wagered deposit" = remaining / multiplier, never more than the balance. When a new deposit comes in, the old
// requirement is first capped at multiplier x the balance before it, so money already lost doesn't keep counting.

const cfg = () => config.depositWagering;
const row = (db, userId) => db.prepare('SELECT remaining, required FROM deposit_wagering WHERE user_id = ?').get(userId) || { remaining: 0, required: 0 };
const save = (db, userId, remaining, required) => db.prepare(`INSERT INTO deposit_wagering (user_id, remaining, required) VALUES (?, ?, ?)
  ON CONFLICT(user_id) DO UPDATE SET remaining = excluded.remaining, required = excluded.required`).run(userId, remaining, required);

// Inside the deposit transaction, after the deposit itself is on the ledger (before any bonus).
function onDeposit(db, userId, coins, balanceBefore) {
  const m = cfg().multiplier;
  const r = row(db, userId);
  const remaining = Math.min(r.remaining, m * Math.max(0, balanceBefore)) + m * coins;
  save(db, userId, remaining, remaining);
}

// Inside every bet transaction. Every game counts its full stake.
function onWager(db, userId, amount) {
  const r = row(db, userId);
  if (r.remaining <= 0) return;
  save(db, userId, Math.max(0, r.remaining - amount), r.required);
}

function unwagered(db, userId) {
  const r = row(db, userId);
  return Math.min(Math.ceil(r.remaining / cfg().multiplier), ledger.balance(db, userId));
}

// What a withdrawal of `coins` would cost right now.
function quote(db, userId, coins) {
  const { multiplier, earlyWithdrawalFeePercent } = cfg();
  const covered = Math.max(0, Math.min(coins, unwagered(db, userId)));
  const fee = Math.ceil((covered * earlyWithdrawalFeePercent) / 100);
  return { coins, fee, receive: coins - fee, unwageredPart: covered, feePercent: earlyWithdrawalFeePercent, clears: covered * multiplier };
}

// Inside the withdrawal transaction: paying the fee settles the wagering for the part withdrawn.
function onWithdrawal(db, userId, coins) {
  const q = quote(db, userId, coins);
  if (q.clears > 0) {
    const r = row(db, userId);
    save(db, userId, Math.max(0, r.remaining - q.clears), r.required);
  }
  return q;
}

// A cancelled or rejected withdrawal gives back the wagering its fee had settled (the fee itself is refunded too).
function onWithdrawalRefund(db, userId, cleared) {
  if (!(cleared > 0)) return;
  const r = row(db, userId);
  save(db, userId, r.remaining + cleared, Math.max(r.required, r.remaining + cleared));
}

function status(db, userId) {
  const r = row(db, userId);
  const { multiplier, earlyWithdrawalFeePercent } = cfg();
  const u = unwagered(db, userId);
  return {
    multiplier, feePercent: earlyWithdrawalFeePercent,
    required: r.required, remaining: r.remaining, wagered: Math.max(0, r.required - r.remaining),
    unwagered: u, feeNow: Math.ceil((u * earlyWithdrawalFeePercent) / 100),
  };
}

module.exports = { onDeposit, onWager, quote, onWithdrawal, onWithdrawalRefund, status, unwagered };
