const config = require('./config');
const ledger = require('./ledger');
const bonus = require('./bonus');
const limits = require('./limits');
const { tx } = require('./db');
const { AppError } = require('./errors');
const { byCode } = require('./providers/payments');

function createWallet(db, payments) {
  const supported = (code) => {
    if (!byCode(code)) throw new AppError('Unsupported currency');
  };
  const coinsOf = (v) => {
    if (typeof v === 'string') v = v.trim();
    if (!((typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && /^\d{1,9}(\.\d{1,2})?$/.test(v)))) return NaN;
    return Math.round(Number(v) * 100);
  };

  // 1. User asks to deposit N Coins in currency X; provider returns an address + exact crypto amount.
  async function requestDeposit(userId, body) {
    const code = body.currency;
    supported(code);
    const coins = coinsOf(body.coins);
    const { minCoins, maxCoins } = config.deposits;
    if (!Number.isFinite(coins) || coins < minCoins || coins > maxCoins) throw new AppError(`Deposit between ${minCoins / 100} and ${maxCoins / 100} Coins`);
    limits.checkDeposit(db, userId, coins);
    const id = Number(db.prepare('INSERT INTO deposits (user_id, currency, coins_requested) VALUES (?, ?, ?)').run(userId, code, coins).lastInsertRowid);
    try {
      const p = await payments.createDeposit({ orderId: id, coins, code, callbackUrl: `${config.PUBLIC_URL}/api/webhooks/payments/deposit` });
      db.prepare('UPDATE deposits SET provider_id = ?, address = ?, crypto_amount = ? WHERE id = ?').run(p.providerId, p.address, p.cryptoAmount, id);
      return { id, currency: code, coins, address: p.address, cryptoAmount: p.cryptoAmount, extraId: p.extraId || null, status: 'waiting' };
    } catch (e) {
      db.prepare("UPDATE deposits SET status = 'failed' WHERE id = ?").run(id);
      console.error('createDeposit failed', e.message);
      throw new AppError('Could not create a deposit address right now. Try another coin or try again.', 502);
    }
  }

  // 2. Provider confirms on-chain payment via signed webhook. Credits exactly once.
  function applyDepositEvent(ev) {
    return tx(db, () => {
      const d = db.prepare('SELECT * FROM deposits WHERE id = ?').get(Number(ev.orderId));
      if (!d || (d.provider_id && d.provider_id !== ev.providerId)) throw new AppError('Unknown deposit', 404);
      if (d.status === 'credited') return { duplicate: true };
      // The signed event must be about the payment we created: same price and same coin.
      if (ev.priceCoins !== undefined && ev.priceCoins !== d.coins_requested) throw new AppError('Deposit amount mismatch', 409);
      if (ev.currency && ev.currency !== d.currency) throw new AppError('Deposit currency mismatch', 409);
      if (ev.status === 'finished') {
        const coins = Math.min(Math.floor(ev.usdPaid * 100), d.coins_requested);
        if (!(coins > 0)) throw new AppError('Nothing to credit');
        db.prepare("UPDATE deposits SET status = 'credited', coins_credited = ?, credited_at = datetime('now') WHERE id = ?").run(coins, d.id);
        ledger.post(db, d.user_id, 'deposit', coins, `deposit:${d.id}`);
        const granted = bonus.onDeposit(db, d.user_id, coins);
        return { credited: coins, bonus: granted };
      }
      const map = { waiting: 'waiting', confirming: 'confirming', confirmed: 'confirming', sending: 'confirming', partially_paid: 'partially_paid', failed: 'failed', expired: 'expired' };
      db.prepare('UPDATE deposits SET status = ? WHERE id = ?').run(map[ev.status] || d.status, d.id);
      return { status: map[ev.status] || d.status };
    });
  }
  const handleDepositWebhook = (raw, headers) => applyDepositEvent(payments.parseDepositWebhook(raw, headers));

  // 3. Withdrawals: debit now, then auto-send small ones; larger ones wait for admin approval.
  async function withdraw(userId, body) {
    const code = body.currency;
    supported(code);
    const coins = coinsOf(body.coins);
    if (!Number.isFinite(coins) || coins < config.withdrawals.minCoins) throw new AppError(`Minimum withdrawal is ${config.withdrawals.minCoins / 100} Coins`);
    if (coins > config.withdrawals.maxCoins) throw new AppError(`Maximum withdrawal is ${config.withdrawals.maxCoins / 100} Coins`);
    const address = String(body.address || '').trim();
    if (!/^[A-Za-z0-9:._-]{20,128}$/.test(address)) throw new AppError('Enter a valid wallet address');
    const user = db.prepare('SELECT kyc_status FROM users WHERE id = ?').get(userId);
    if (config.withdrawals.requireKyc && user.kyc_status !== 'approved') throw new AppError('Verify your identity (KYC) before withdrawing', 403);
    // Checks and debit in one transaction, so two withdrawals at once can't both pass.
    const { id, auto } = tx(db, () => {
      if (bonus.active(db, userId)) throw new AppError('Finish the wagering requirement or forfeit your bonus before withdrawing', 403);
      ledger.post(db, userId, 'withdrawal', -coins, code);
      const wid = Number(db.prepare('INSERT INTO withdrawals (user_id, currency, address, coins) VALUES (?, ?, ?, ?)').run(userId, code, address, coins).lastInsertRowid);
      return { id: wid, auto: canAutoApprove(userId, coins, wid) };
    });
    if (auto) return processWithdrawal(id);
    return publicWithdrawal(id);
  }

  // Small withdrawals go out without a human, but only while the user's daily and the site's hourly
  // automatic totals stay under their caps.
  function canAutoApprove(userId, coins, excludeId) {
    const c = config.withdrawals;
    if (coins > c.autoApproveMaxCoins) return false;
    const autoStatuses = "status IN ('processing', 'sent', 'review') AND reviewed_by IS NULL";
    const userDay = db.prepare(`SELECT COALESCE(SUM(coins), 0) AS s FROM withdrawals WHERE user_id = ? AND id != ? AND ${autoStatuses} AND created_at >= datetime('now', '-1 day')`).get(userId, excludeId).s;
    if (userDay + coins > c.autoApproveDailyPerUser) return false;
    const siteHour = db.prepare(`SELECT COALESCE(SUM(coins), 0) AS s FROM withdrawals WHERE id != ? AND ${autoStatuses} AND created_at >= datetime('now', '-1 hour')`).get(excludeId).s;
    return siteHour + coins <= c.autoApproveHourlyTotal;
  }

  // adminId is set when an admin approved it (null = automatic).
  async function processWithdrawal(id, adminId = null) {
    // Claim it atomically: a double click or two admins at once can only send it once.
    const claimed = db.prepare("UPDATE withdrawals SET status = 'processing', reviewed_by = ?, updated_at = datetime('now') WHERE id = ? AND status = 'pending_review'").run(adminId, id);
    if (!claimed.changes) throw new AppError('Withdrawal is not pending', 409);
    const w = db.prepare('SELECT * FROM withdrawals WHERE id = ?').get(id);
    let amount;
    try {
      amount = await payments.estimateCrypto(w.currency, w.coins / 100);
      if (!(Number(amount) > 0)) throw new Error(`bad estimate ${amount}`);
      db.prepare('UPDATE withdrawals SET crypto_amount = ? WHERE id = ?').run(String(amount), id);
    } catch (e) {
      // Nothing was sent yet, so refunding is safe.
      console.error('payout estimate failed', id, e.message);
      failAndRefund(id, 'Could not price the payout');
      return publicWithdrawal(id);
    }
    try {
      const r = await payments.sendPayout({ withdrawalId: id, code: w.currency, address: w.address, amount, callbackUrl: `${config.PUBLIC_URL}/api/webhooks/payments/payout` });
      const status = r.status === 'sent' ? 'sent' : 'processing';
      db.prepare("UPDATE withdrawals SET provider_ref = ?, status = ?, updated_at = datetime('now') WHERE id = ? AND status = 'processing'").run(r.ref, status, id);
    } catch (e) {
      console.error('payout failed', id, e.message);
      if (e.notSent) failAndRefund(id, 'Payout failed');
      else {
        // Timeout, network error or failure after the provider accepted the request: the money may have left.
        // Never auto-refund here (that would pay twice). An admin checks the provider dashboard and resolves it.
        db.prepare("UPDATE withdrawals SET status = 'review', note = ?, updated_at = datetime('now') WHERE id = ? AND status = 'processing'")
          .run(`Payout result unknown (${String(e.message).slice(0, 200)}). Check NOWPayments before refunding.`, id);
      }
    }
    return publicWithdrawal(id);
  }

  function failAndRefund(id, note, status = 'failed', adminId = null) {
    return tx(db, () => {
      const w = db.prepare('SELECT * FROM withdrawals WHERE id = ?').get(id);
      if (!w) throw new AppError('Withdrawal not found', 404);
      if (['failed', 'rejected', 'sent'].includes(w.status)) return false;
      db.prepare("UPDATE withdrawals SET status = ?, note = ?, reviewed_by = COALESCE(?, reviewed_by), updated_at = datetime('now') WHERE id = ?").run(status, note, adminId, id);
      ledger.post(db, w.user_id, 'withdrawal_refund', w.coins, `withdrawal:${id}`);
      return true;
    });
  }

  // Admin resolution of a 'review' payout after checking the provider: it did go out.
  function markSent(id, adminId) {
    const r = db.prepare("UPDATE withdrawals SET status = 'sent', reviewed_by = ?, updated_at = datetime('now') WHERE id = ? AND status = 'review'").run(adminId, id);
    if (!r.changes) throw new AppError('Only withdrawals in review can be marked as sent', 409);
  }

  function handlePayoutWebhook(raw, headers) {
    const ev = payments.parsePayoutWebhook(raw, headers);
    const w = ev.withdrawalId
      ? db.prepare('SELECT * FROM withdrawals WHERE id = ?').get(ev.withdrawalId)
      : db.prepare('SELECT * FROM withdrawals WHERE provider_ref = ?').get(ev.ref);
    if (!w) throw new AppError('Unknown withdrawal', 404);
    if (ev.status === 'failed' && ['processing', 'review'].includes(w.status)) failAndRefund(w.id, 'Provider reported failure');
    else if (ev.status === 'sent' && ['processing', 'review'].includes(w.status)) db.prepare("UPDATE withdrawals SET status = 'sent', updated_at = datetime('now') WHERE id = ?").run(w.id);
    return { ok: true };
  }

  function publicWithdrawal(id) {
    const w = db.prepare('SELECT id, currency, address, coins, crypto_amount, status, created_at FROM withdrawals WHERE id = ?').get(id);
    return { ...w, cryptoAmount: w.crypto_amount };
  }

  const reject = (id, note, adminId = null) => {
    const w = db.prepare('SELECT status FROM withdrawals WHERE id = ?').get(id);
    if (!w || !['pending_review', 'review'].includes(w.status)) throw new AppError('Only withdrawals waiting for review can be rejected', 409);
    failAndRefund(id, String(note || 'Rejected by review').slice(0, 500), 'rejected', adminId);
  };
  const listDeposits = (userId) => db.prepare('SELECT id, currency, address, crypto_amount, coins_requested, coins_credited, status, created_at FROM deposits WHERE user_id = ? ORDER BY id DESC LIMIT 20').all(userId);
  const listWithdrawals = (userId) => db.prepare('SELECT id, currency, address, coins, crypto_amount, status, created_at FROM withdrawals WHERE user_id = ? ORDER BY id DESC LIMIT 20').all(userId);

  return { requestDeposit, applyDepositEvent, handleDepositWebhook, withdraw, processWithdrawal, handlePayoutWebhook, reject, markSent, listDeposits, listWithdrawals };
}

module.exports = { createWallet };
