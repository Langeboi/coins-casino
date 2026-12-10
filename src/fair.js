// Provably fair RNG (HMAC-SHA256 over serverSeed, "clientSeed:nonce:round").
// Players see sha256(serverSeed) before betting; rotating the seed reveals the old serverSeed so
// every past result can be recomputed independently.
const crypto = require('node:crypto');
const { AppError } = require('./errors');

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const newServerSeed = () => crypto.randomBytes(32).toString('hex');
const newClientSeed = () => crypto.randomBytes(8).toString('hex');

// Infinite stream of floats in [0,1), 4 bytes each, 8 per HMAC round.
function* floats(serverSeed, clientSeed, nonce) {
  for (let round = 0; ; round++) {
    const buf = crypto.createHmac('sha256', serverSeed).update(`${clientSeed}:${nonce}:${round}`).digest();
    for (let i = 0; i < 32; i += 4) yield buf.readUInt32BE(i) / 2 ** 32;
  }
}

function take(serverSeed, clientSeed, nonce, n) {
  const out = [];
  const it = floats(serverSeed, clientSeed, nonce);
  while (out.length < n) out.push(it.next().value);
  return out;
}

function getActiveSeed(db, userId) {
  let seed = db.prepare('SELECT * FROM seeds WHERE user_id = ? AND active = 1').get(userId);
  if (!seed) {
    const s = newServerSeed();
    db.prepare('INSERT INTO seeds (user_id, server_seed, server_seed_hash, client_seed) VALUES (?, ?, ?, ?)')
      .run(userId, s, sha256(s), newClientSeed());
    seed = db.prepare('SELECT * FROM seeds WHERE user_id = ? AND active = 1').get(userId);
  }
  return seed;
}

// Reserves the next nonce for a bet. Call inside a transaction.
function nextRoll(db, userId) {
  const seed = getActiveSeed(db, userId);
  const nonce = seed.nonce;
  db.prepare('UPDATE seeds SET nonce = nonce + 1 WHERE id = ?').run(seed.id);
  return { seedId: seed.id, nonce, floats: (n) => take(seed.server_seed, seed.client_seed, nonce, n), stream: () => floats(seed.server_seed, seed.client_seed, nonce) };
}

function publicSeed(db, userId) {
  const s = getActiveSeed(db, userId);
  return { serverSeedHash: s.server_seed_hash, clientSeed: s.client_seed, nonce: s.nonce };
}

function rotate(db, userId, clientSeed) {
  const old = getActiveSeed(db, userId);
  const active = db.prepare("SELECT COUNT(*) AS n FROM bets WHERE user_id = ? AND status = 'active'").get(userId).n;
  if (active) throw new AppError('Finish your active game before changing seeds');
  db.prepare("UPDATE seeds SET active = 0, revealed_at = datetime('now') WHERE id = ?").run(old.id);
  const s = newServerSeed();
  db.prepare('INSERT INTO seeds (user_id, server_seed, server_seed_hash, client_seed) VALUES (?, ?, ?, ?)')
    .run(userId, s, sha256(s), clientSeed || newClientSeed());
  return { revealed: { serverSeed: old.server_seed, serverSeedHash: old.server_seed_hash, clientSeed: old.client_seed, lastNonce: old.nonce - 1 }, next: publicSeed(db, userId) };
}

module.exports = { sha256, floats, take, nextRoll, publicSeed, rotate, getActiveSeed };
