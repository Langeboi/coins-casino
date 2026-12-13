// Third-party casino games: the Slots and Live games pages (Pragmatic Play titles and anything else an aggregator offers).
//
// Studios like Pragmatic Play only license their games (and their official artwork) to licensed operators, usually
// through a game aggregator. This module is the provider-agnostic side of that:
//   catalog()   - the game list. The built-in list (src/casino/catalog.js) until an admin syncs the aggregator's own.
//   launch()    - asks the aggregator for a game URL for one player, shown in an iframe on our site.
//   wallet()    - the seamless-wallet callback: the aggregator debits and credits the player's Coins through us.
//
// Protocol (generic; adapt the three small functions marked ADAPTER to your aggregator's documented API):
//   Every request in both directions carries X-Signature: hex HMAC-SHA256 of the raw body with CASINO_API_SECRET.
//   Launch:   POST {apiUrl}/sessions   { operator_id, game_id, player_id, session_token, currency, language, return_url }
//             -> { url }
//   Games:    GET  {apiUrl}/games?operator_id=..   -> { games: [{ id, name, provider, type: slot|live, thumbnail }] }
//   Wallet:   POST {PUBLIC_URL}/api/webhooks/casino
//             { action: balance|bet|win|rollback, session_token, transaction_id, round_id, game_id, amount, reference_transaction_id }
//             -> { balance, currency }  or  { error: INSUFFICIENT_FUNDS | SESSION_EXPIRED | ... } (HTTP 200 either way)
//   Amounts are decimal strings in CASINO_CURRENCY (USD by default) and converted at config.COINS_PER_USD.
const crypto = require('node:crypto');
const config = require('./config');
const { tx } = require('./db');
const ledger = require('./ledger');
const bonus = require('./bonus');
const vip = require('./vip');
const turnover = require('./turnover');
const limits = require('./limits');
const { AppError } = require('./errors');
const { CATALOG } = require('./casino/catalog');

const cfg = () => config.casino;
const connected = () => !!(cfg().apiUrl && cfg().operatorId && cfg().secret);
const sign = (body) => crypto.createHmac('sha256', cfg().secret).update(body).digest('hex');
const safeEq = (a, b) => typeof a === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

// Coins (integer cents) <-> wallet currency (decimal string). Coins round down when shown to the aggregator, so it
// never thinks a player has more than they do.
const toMoney = (cents) => (Math.floor(cents / config.COINS_PER_USD) / 100).toFixed(2);
function toCents(amount) {
  const s = String(amount ?? '').trim();
  if (!/^\d{1,9}(\.\d{1,6})?$/.test(s)) throw new WalletError('INVALID_AMOUNT');
  return Math.round(Number(s) * 100 * config.COINS_PER_USD);
}

class WalletError extends Error { constructor(code) { super(code); this.code = code; } }

function createCasino(db, { fetchImpl = (...a) => fetch(...a) } = {}) {
  const synced = () => db.prepare('SELECT id, name, provider, kind, type, thumbnail FROM casino_games ORDER BY position').all();

  function catalog() {
    const list = synced();
    const games = list.length ? list.map((g) => ({ ...g, popular: false, isNew: false, tags: [], theme: g.type || 'party' })) : CATALOG;
    return { connected: connected(), aggregator: cfg().aggregator || null, source: list.length ? 'aggregator' : 'builtin', games };
  }

  const find = (id) => catalog().games.find((g) => g.id === id);

  // ADAPTER: the launch request.
  async function launch(user, gameId, returnUrl) {
    const game = find(String(gameId || ''));
    if (!game) throw new AppError('Game not found', 404);
    if (!connected()) throw Object.assign(new AppError('Slots and live games open once the site connects a licensed game provider.', 409), { extra: { notConnected: true } });
    limits.assertNotExcluded(db, user.id, 'play');
    const token = crypto.randomBytes(24).toString('base64url');
    db.prepare('INSERT INTO casino_sessions (token, user_id, game_id, expires_at) VALUES (?, ?, ?, ?)')
      .run(token, user.id, game.id, Date.now() + cfg().sessionHours * 3_600_000);
    const body = JSON.stringify({
      operator_id: cfg().operatorId, game_id: game.id, player_id: String(user.id), session_token: token,
      currency: cfg().currency, language: 'en', return_url: returnUrl || config.PUBLIC_URL,
    });
    let res;
    try {
      res = await fetchImpl(`${cfg().apiUrl}/sessions`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-signature': sign(body) }, body, signal: AbortSignal.timeout(10_000) });
    } catch { throw new AppError('The game provider did not answer. Try again in a moment.', 502); }
    const out = await res.json().catch(() => ({}));
    if (!res.ok || typeof out.url !== 'string' || !/^https:\/\//.test(out.url)) throw new AppError('The game provider could not start this game right now.', 502);
    return { url: out.url, game: { id: game.id, name: game.name, provider: game.provider, kind: game.kind } };
  }

  // ADAPTER: pulls the aggregator's game list (with official thumbnails) and replaces the built-in one.
  async function sync() {
    if (!connected()) throw new AppError('Set the CASINO_* settings first', 409);
    const q = `operator_id=${encodeURIComponent(cfg().operatorId)}`;
    const res = await fetchImpl(`${cfg().apiUrl}/games?${q}`, { headers: { 'x-signature': sign(q) }, signal: AbortSignal.timeout(30_000) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || !Array.isArray(out.games)) throw new AppError('The game provider returned no game list', 502);
    const rows = out.games.filter((g) => g && g.id && g.name).map((g, i) => ({
      id: String(g.id).slice(0, 120), name: String(g.name).slice(0, 120), provider: String(g.provider || cfg().aggregator || 'Provider').slice(0, 60),
      kind: g.type === 'live' ? 'live' : 'slot', type: g.type === 'live' ? (g.category || 'show') : null,
      thumbnail: typeof g.thumbnail === 'string' && /^https:\/\//.test(g.thumbnail) ? g.thumbnail : null, position: i,
    }));
    tx(db, () => {
      db.prepare('DELETE FROM casino_games').run();
      const ins = db.prepare('INSERT INTO casino_games (id, name, provider, kind, type, thumbnail, position) VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const r of rows) ins.run(r.id, r.name, r.provider, r.kind, r.type, r.thumbnail, r.position);
    });
    return { games: rows.length };
  }

  // ADAPTER: the seamless-wallet callback. Returns the JSON body to send back.
  function wallet(raw, headers) {
    if (!connected()) return { status: 404, body: { error: 'NOT_CONFIGURED' } };
    if (!safeEq(headers['x-signature'], sign(raw))) return { status: 401, body: { error: 'INVALID_SIGNATURE' } };
    let req;
    try { req = JSON.parse(raw); } catch { return { status: 400, body: { error: 'BAD_REQUEST' } }; }
    try {
      return { status: 200, body: { ...handle(req), currency: cfg().currency } };
    } catch (e) {
      if (e instanceof WalletError) return { status: 200, body: { error: e.code } };
      if (e instanceof AppError) return { status: 200, body: { error: /balance/i.test(e.message) ? 'INSUFFICIENT_FUNDS' : 'BET_NOT_ALLOWED', message: e.message } };
      throw e;
    }
  }

  function handle(req) {
    const s = db.prepare('SELECT * FROM casino_sessions WHERE token = ?').get(String(req.session_token || ''));
    if (!s) throw new WalletError('SESSION_NOT_FOUND');
    const userId = s.user_id;
    const balance = () => ({ balance: toMoney(ledger.balance(db, userId)) });
    if (req.action === 'balance') return balance();
    const txId = String(req.transaction_id || '');
    if (!txId || txId.length > 128) throw new WalletError('BAD_REQUEST');
    const gameId = String(req.game_id || s.game_id).slice(0, 120);
    const roundId = req.round_id == null ? null : String(req.round_id).slice(0, 128);
    return tx(db, () => {
      // Retries of a call we already handled answer the same way without moving money again.
      const done = db.prepare('SELECT user_id FROM casino_tx WHERE tx_id = ?').get(txId);
      if (done) {
        if (done.user_id !== userId) throw new WalletError('DUPLICATE_TRANSACTION');
        return balance();
      }
      const kind = find(gameId)?.kind === 'live' ? 'live' : 'slots';
      const ref = `casino:${gameId}:${roundId ?? txId}`.slice(0, 200);
      let amount = 0, refTx = null;
      if (req.action === 'bet') {
        // New bets need a live session; wins and rollbacks for rounds already started are always accepted.
        if (s.expires_at < Date.now()) throw new WalletError('SESSION_EXPIRED');
        amount = toCents(req.amount);
        if (amount > 0) {
          limits.assertNotExcluded(db, userId, 'place bets');
          bonus.checkBet(db, userId, amount);
          ledger.post(db, userId, 'bet', -amount, ref);
          bonus.onWager(db, userId, amount, kind);
          vip.onWager(db, userId, amount, kind);
          turnover.onWager(db, userId, amount);
        }
      } else if (req.action === 'win') {
        amount = toCents(req.amount);
        if (amount > 0) ledger.post(db, userId, 'win', amount, ref);
      } else if (req.action === 'rollback') {
        // Refunds a bet the game could not finish. A rollback for a bet we never saw is stored too, so if the bet
        // arrives late it is refused instead of charged.
        refTx = String(req.reference_transaction_id || '');
        const bet = db.prepare("SELECT * FROM casino_tx WHERE tx_id = ? AND user_id = ? AND action = 'bet'").get(refTx, userId);
        const already = db.prepare("SELECT 1 FROM casino_tx WHERE ref_tx = ? AND action = 'rollback'").get(refTx);
        if (bet && !already && bet.amount > 0) {
          amount = bet.amount;
          ledger.post(db, userId, 'bet_refund', amount, ref);
        }
        if (!bet) db.prepare("INSERT OR IGNORE INTO casino_tx (tx_id, user_id, game_id, round_id, action, amount, balance_after) VALUES (?, ?, ?, ?, 'cancelled', 0, ?)")
          .run(refTx, userId, gameId, roundId, ledger.balance(db, userId));
      } else {
        throw new WalletError('UNKNOWN_ACTION');
      }
      db.prepare('INSERT INTO casino_tx (tx_id, user_id, game_id, round_id, action, amount, ref_tx, balance_after) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(txId, userId, gameId, roundId, req.action, amount, refTx, ledger.balance(db, userId));
      return balance();
    });
  }

  function status() {
    const c = cfg();
    return {
      connected: connected(), aggregator: c.aggregator || null, apiUrl: c.apiUrl || null, operatorId: c.operatorId || null,
      walletUrl: `${config.PUBLIC_URL}/api/webhooks/casino`, source: synced().length ? 'aggregator' : 'builtin', games: catalog().games.length,
    };
  }

  return { catalog, launch, wallet, sync, status };
}

module.exports = { createCasino, toMoney, toCents };
