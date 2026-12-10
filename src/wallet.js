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
  const coinsOf = (v) => Math.round(Number(v) * 100);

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
      if (ev.status === 'finished') {
        const coins = Math.floor(ev.usdPaid * 100);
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
    const address = String(body.address || '').trim();
    if (!/^[A-Za-z0-9:._-]{20,128}$/.test(address)) throw new AppError('Enter a valid wallet address');
    const user = db.prepare('SELECT kyc_status FROM users WHERE id = ?').get(userId);
    if (config.withdrawals.requireKyc && user.kyc_status !== 'approved') throw new AppError('Verify your identity (KYC) before withdrawing', 403);
    if (bonus.active(db, userId)) throw new AppError('Finish the wagering requirement or forfeit your bonus before withdrawing', 403);
    const id = tx(db, () => {
      ledger.post(db, userId, 'withdrawal', -coins, code);
      return Number(db.prepare('INSERT INTO withdrawals (user_id, currency, address, coins) VALUES (?, ?, ?, ?)').run(userId, code, address, coins).lastInsertRowid);
    });
    if (coins <= config.withdrawals.autoApproveMaxCoins) return processWithdrawal(id);
    return publicWithdrawal(id);
  }

  async function processWithdrawal(id) {
    const w = db.prepare('SELECT * FROM withdrawals WHERE id = ?').get(id);
    if (!w || w.status !== 'pending_review') throw new AppError('Withdrawal is not pending', 409);
    db.prepare("UPDATE withdrawals SET status = 'processing' WHERE id = ?").run(id);
    try {
      const amount = await payments.estimateCrypto(w.currency, w.coins / 100);
      db.prepare('UPDATE withdrawals SET crypto_amount = ? WHERE id = ?').run(amount, id);
      const r = await payments.sendPayout({ withdrawalId: id, code: w.currency, address: w.address, amount, callbackUrl: `${config.PUBLIC_URL}/api/webhooks/payments/payout` });
      db.prepare('UPDATE withdrawals SET provider_ref = ?, status = ? WHERE id = ?').run(r.ref, r.status || 'processing', id);
    } catch (e) {
      console.error('payout failed', id, e.message);
      failAndRefund(id, 'Payout failed');
    }
    return publicWithdrawal(id);
  }

  function failAndRefund(id, note, status = 'failed') {
    tx(db, () => {
      const w = db.prepare('SELECT * FROM withdrawals WHERE id = ?').get(id);
      if (!w || ['failed', 'rejected', 'sent'].includes(w.status)) return;
      db.prepare('UPDATE withdrawals SET status = ?, note = ? WHERE id = ?').run(status, note, id);
      ledger.post(db, w.user_id, 'withdrawal_refund', w.coins, `withdrawal:${id}`);
    });
  }

  function handlePayoutWebhook(raw, headers) {
    const ev = payments.parsePayoutWebhook(raw, headers);
    const w = ev.withdrawalId
      ? db.prepare('SELECT * FROM withdrawals WHERE id = ?').get(ev.withdrawalId)
      : db.prepare('SELECT * FROM withdrawals WHERE provider_ref = ?').get(ev.ref);
    if (!w) throw new AppError('Unknown withdrawal', 404);
    if (ev.status === 'failed') failAndRefund(w.id, 'Provider reported failure');
    else if (ev.status === 'sent' && w.status === 'processing') db.prepare("UPDATE withdrawals SET status = 'sent' WHERE id = ?").run(w.id);
    return { ok: true };
  }

  function publicWithdrawal(id) {
    const w = db.prepare('SELECT id, currency, address, coins, crypto_amount, status, created_at FROM withdrawals WHERE id = ?').get(id);
    return { ...w, cryptoAmount: w.crypto_amount };
  }

  const reject = (id, note) => failAndRefund(id, note || 'Rejected by review', 'rejected');
  const listDeposits = (userId) => db.prepare('SELECT id, currency, address, crypto_amount, coins_requested, coins_credited, status, created_at FROM deposits WHERE user_id = ? ORDER BY id DESC LIMIT 20').all(userId);
  const listWithdrawals = (userId) => db.prepare('SELECT id, currency, address, coins, crypto_amount, status, created_at FROM withdrawals WHERE user_id = ? ORDER BY id DESC LIMIT 20').all(userId);

  return { requestDeposit, applyDepositEvent, handleDepositWebhook, withdraw, processWithdrawal, handlePayoutWebhook, reject, listDeposits, listWithdrawals };
}

module.exports = { createWallet };
