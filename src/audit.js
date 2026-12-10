// Append-only, hash-chained security log: logins, 2FA changes and every admin action.
// The database refuses UPDATE/DELETE on it (triggers in db.js) and verify() detects edited or removed rows.
const crypto = require('node:crypto');

const GENESIS = '0'.repeat(64);
const rowHash = (r) => crypto.createHash('sha256')
  .update(JSON.stringify([r.prev_hash, r.at, r.actor_id ?? null, r.action, r.target ?? null, r.ip ?? null, r.details ?? null]))
  .digest('hex');

// Call inside or outside a transaction. details: any JSON-able object (never put passwords or codes in it).
function log(db, { actorId = null, action, target = null, ip = null, details = null }) {
  const prev = db.prepare('SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1').get();
  const row = {
    prev_hash: prev ? prev.hash : GENESIS, at: new Date().toISOString(), actor_id: actorId, action,
    target: target == null ? null : String(target), ip, details: details == null ? null : JSON.stringify(details),
  };
  row.hash = rowHash(row);
  db.prepare('INSERT INTO audit_log (at, actor_id, action, target, ip, details, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(row.at, row.actor_id, row.action, row.target, row.ip, row.details, row.prev_hash, row.hash);
}

function recent(db, limit = 200) {
  return db.prepare(`SELECT a.id, a.at, a.actor_id, u.email AS actor_email, a.action, a.target, a.ip, a.details
    FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id ORDER BY a.id DESC LIMIT ?`).all(limit)
    .map((r) => ({ ...r, details: r.details ? JSON.parse(r.details) : null }));
}

function verify(db) {
  let prev = GENESIS, n = 0;
  for (const r of db.prepare('SELECT * FROM audit_log ORDER BY id').iterate()) {
    if (r.prev_hash !== prev || rowHash(r) !== r.hash) return { ok: false, brokenAt: r.id, checked: n };
    prev = r.hash; n++;
  }
  return { ok: true, checked: n };
}

module.exports = { log, recent, verify };
