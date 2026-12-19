// Payment timeline: every step of every deposit and withdrawal, in order, in the append-only payment_events table.
//
// Deposits (kind = 'deposit'):
//   (new) -> waiting       invoice created (fixed-amount flow), or
//   (new) -> confirming    a payment to a permanent address was seen (mempool / first block / provider webhook)
//   confirming -> confirming   one row per new confirmation count
//   confirming -> dropped  not seen again for config.deposits.dropAfterHours (replaced, double-spent or reorged
//                          out before it confirmed). If it shows up again it goes back to confirming.
//   confirming -> held     final, but not credited automatically (break / self-exclusion / deposit limit / dust)
//   confirming | held -> credited   Coins added to the balance (exactly one ledger row, ref deposit:<id>)
//   held -> returned       an admin sent the crypto back
//   waiting -> failed | expired     invoices the provider gave up on
// Withdrawals (kind = 'withdrawal'):
//   (new) -> pending_review -> processing -> sent | review | failed
//   pending_review | review -> sent (admin paid it) | rejected (refunded) ; pending_review -> cancelled (refunded)
//
// record() must run inside the same transaction as the change it describes, so the timeline and the state can never
// disagree.
const SOURCES = new Set(['chain', 'webhook', 'player', 'admin', 'system']);

function record(db, { kind, refId, userId, from = null, to, source, actorId = null, confirmations = null, crypto = null, coins = null, note = null }) {
  if (!SOURCES.has(source)) throw new Error(`unknown payment event source ${source}`);
  db.prepare(`INSERT INTO payment_events (kind, ref_id, user_id, from_status, to_status, confirmations, crypto, coins, source, actor_id, note)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(kind, refId, userId, from, to, confirmations ?? null, crypto == null ? null : String(crypto), coins ?? null, source, actorId, note == null ? null : String(note).slice(0, 300));
}

function list(db, kind, refId) {
  return db.prepare(`SELECT e.id, e.from_status, e.to_status, e.confirmations, e.crypto, e.coins, e.source, e.actor_id, a.email AS actor_email, e.note, e.created_at
    FROM payment_events e LEFT JOIN users a ON a.id = e.actor_id WHERE e.kind = ? AND e.ref_id = ? ORDER BY e.id`).all(kind, refId);
}

module.exports = { record, list };
