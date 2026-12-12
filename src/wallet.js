const config = require('./config');
const money = require('./money');
const ledger = require('./ledger');
const bonus = require('./bonus');
const turnover = require('./turnover');
const limits = require('./limits');
const { tx } = require('./db');
const { AppError } = require('./errors');
const { byCode } = require('./providers/payments');
const qrcode = require('qrcode-generator');

// SVG QR code for an address (rendered server side so the page needs no QR library).
function qrSvg(text) {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}

// Rough shape checks per network, so an ETH address pasted into a BTC withdrawal is caught before an admin sees it.
const B58 = '1-9A-HJ-NP-Za-km-z';
const EVM = /^0x[0-9a-fA-F]{40}$/, TRON = new RegExp(`^T[${B58}]{33}$`);
const ADDRESS_SHAPES = {
  BTC: /^((bc|tb)1[02-9ac-hj-np-z]{11,71}|[mn2][1-9A-HJ-NP-Za-km-z]{25,34}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/i, ETH: EVM, 'USDT-ERC20': EVM, USDC: EVM, USDT: TRON, TRX: TRON,
  LTC: /^((ltc|tltc)1[02-9ac-hj-np-z]{11,71}|[LM3][1-9A-HJ-NP-Za-km-z]{25,34})$/i, SOL: new RegExp(`^[${B58}]{32,44}$`), DOGE: new RegExp(`^[DA9][${B58}]{25,40}$`),
};
const validAddress = (code, a) => (ADDRESS_SHAPES[code] || /^[A-Za-z0-9:._-]{20,128}$/).test(a);

function createWallet(db, payments) {
  // The coins the active provider offers (self-hosted only offers the chains you configured).
  const curInfo = (code) => payments.currencies().find((c) => c.code === code);
  const supported = (code) => {
    if (!curInfo(code)) throw new AppError('Unsupported currency');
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
      const p = await payments.createDeposit({ orderId: id, coins, usd: money.coinsToUsd(coins), code, callbackUrl: `${config.PUBLIC_URL}/api/webhooks/payments/deposit` });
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
        const coins = Math.min(money.usdToCoins(ev.usdPaid), d.coins_requested);
        if (!(coins > 0)) throw new AppError('Nothing to credit');
        db.prepare("UPDATE deposits SET status = 'credited', coins_credited = ?, credited_at = datetime('now') WHERE id = ?").run(coins, d.id);
        const after = ledger.post(db, d.user_id, 'deposit', coins, `deposit:${d.id}`);
        turnover.onDeposit(db, d.user_id, coins, after - coins);
        const granted = bonus.onDeposit(db, d.user_id, coins);
        return { credited: coins, bonus: granted };
      }
      const map = { waiting: 'waiting', confirming: 'confirming', confirmed: 'confirming', sending: 'confirming', partially_paid: 'partially_paid', failed: 'failed', expired: 'expired' };
      db.prepare('UPDATE deposits SET status = ? WHERE id = ?').run(map[ev.status] || d.status, d.id);
      return { status: map[ev.status] || d.status };
    });
  }
  async function handleDepositWebhook(raw, headers) {
    const ev = payments.parseDepositWebhook(raw, headers);
    const addr = ev.parentId && db.prepare('SELECT * FROM deposit_addresses WHERE provider_ref = ?').get(String(ev.parentId));
    return addr ? applyAddressEvent(addr, ev) : applyDepositEvent(ev);
  }

  // ------------------------------------------------------------ Rates (USD per unit of each crypto, cached)
  let rateCache = { at: 0, rates: {} };
  let rateFetch = null;
  let rateFailedAt = 0;
  async function rates() {
    if (Date.now() - rateCache.at < config.deposits.rateCacheSeconds * 1000 && Object.keys(rateCache.rates).length) return rateCache.rates;
    // After a failed lookup, wait 15 s before asking the price API again (and keep serving the last prices).
    if (Date.now() - rateFailedAt < 15_000) return rateCache.rates;
    rateFetch ||= payments.rates().then((r) => {
      if (Object.keys(r).length) rateCache = { at: Date.now(), rates: { ...rateCache.rates, ...r } };
      else rateFailedAt = Date.now();
      return rateCache.rates;
    }).finally(() => { rateFetch = null; });
    return rateFetch;
  }

  // ------------------------------------------------------------ Permanent deposit addresses
  // Each user gets one address per coin, created the first time they open it. Anything sent there is credited
  // automatically at the rate when it confirms.
  async function depositAddress(userId, code) {
    supported(code);
    limits.assertNotExcluded(db, userId, 'deposit');
    let a = db.prepare('SELECT * FROM deposit_addresses WHERE user_id = ? AND currency = ?').get(userId, code);
    if (!a && payments.allocatesIndex) a = tx(db, () => allocateAddress(userId, code));
    if (!a) {
      let p;
      try {
        p = await payments.depositAddress({ code, ref: `addr-${userId}-${code}`, callbackUrl: `${config.PUBLIC_URL}/api/webhooks/payments/deposit` });
      } catch (e) {
        console.error('depositAddress failed', code, e.message);
        throw new AppError('Could not create a deposit address right now. Try another coin or try again shortly.', 502);
      }
      // Two tabs at once: keep whichever address was saved first.
      db.prepare('INSERT OR IGNORE INTO deposit_addresses (user_id, currency, address, extra_id, provider_ref) VALUES (?, ?, ?, ?, ?)').run(userId, code, p.address, p.extraId, p.providerRef);
      a = db.prepare('SELECT * FROM deposit_addresses WHERE user_id = ? AND currency = ?').get(userId, code);
    }
    db.prepare("UPDATE deposit_addresses SET opened_at = datetime('now') WHERE id = ?").run(a.id);
    const r = await rates().catch(() => ({}));
    const c = curInfo(code);
    return {
      currency: code, name: c.name, network: c.network, address: a.address, extraId: a.extra_id, confirmations: c.confirmations,
      rateUsd: r[code] ?? null, minCoins: config.deposits.addressMinCoins, qrSvg: qrSvg(a.address),
      limits: limits.depositLimits(db, userId).filter((l) => l.limit !== null).map(({ period, remaining }) => ({ period, remaining })),
    };
  }

  // Self-hosted: give the player the next unused HD index on this chain (or the one they already have there, so
  // ETH, USDT and USDC share one address). Runs inside a transaction so two players can never get the same index.
  function allocateAddress(userId, code) {
    const chain = payments.chainOf(code);
    const same = db.prepare('SELECT derivation_index FROM deposit_addresses WHERE user_id = ? AND chain = ? LIMIT 1').get(userId, chain);
    const index = same ? same.derivation_index : db.prepare('SELECT COALESCE(MAX(derivation_index), -1) + 1 AS n FROM deposit_addresses WHERE chain = ?').get(chain).n;
    const address = payments.deriveAddress(code, index);
    db.prepare('INSERT INTO deposit_addresses (user_id, currency, address, provider_ref, chain, derivation_index) VALUES (?, ?, ?, ?, ?, ?)')
      .run(userId, code, address, `${code}:${index}`, chain, index);
    return db.prepare('SELECT * FROM deposit_addresses WHERE user_id = ? AND currency = ?').get(userId, code);
  }

  // Self-hosted: a payment the blockchain watcher found. ev: { currency, address, providerId, txHash, cryptoPaid,
  // confirmations, need, blockHeight }. Credited once confirmations reach `need`.
  async function applyChainEvent(ev) {
    supported(ev.currency);
    let addr = db.prepare('SELECT * FROM deposit_addresses WHERE currency = ? AND address = ?').get(ev.currency, ev.address);
    if (!addr) {
      // e.g. USDT sent to the address a player opened for ETH: same address, so it is theirs.
      const sibling = db.prepare('SELECT * FROM deposit_addresses WHERE chain = ? AND address = ? LIMIT 1').get(payments.chainOf(ev.currency), ev.address);
      if (!sibling) throw new AppError('Unknown deposit address', 404);
      db.prepare('INSERT OR IGNORE INTO deposit_addresses (user_id, currency, address, provider_ref, chain, derivation_index) VALUES (?, ?, ?, ?, ?, ?)')
        .run(sibling.user_id, ev.currency, sibling.address, `${ev.currency}:${sibling.derivation_index}`, sibling.chain, sibling.derivation_index);
      addr = db.prepare('SELECT * FROM deposit_addresses WHERE currency = ? AND address = ?').get(ev.currency, ev.address);
    }
    const out = await applyAddressEvent(addr, {
      providerId: ev.providerId, status: ev.confirmations >= ev.need ? 'finished' : 'confirming', currency: ev.currency,
      cryptoPaid: ev.cryptoPaid, txHash: ev.txHash, confirmations: ev.confirmations, blockHeight: ev.blockHeight,
    });
    return out;
  }

  // A payment to a permanent address: one deposits row per provider payment, credited once when it is final.
  async function applyAddressEvent(addr, ev) {
    if (ev.currency && ev.currency !== addr.currency) throw new AppError('Deposit currency mismatch', 409);
    const final = ['finished', 'partially_paid'].includes(ev.status);
    const paid = Number(ev.cryptoPaid);
    // Price it before the transaction (never await inside one). The provider's own fiat value wins when given.
    let rate = null;
    if (final && Number.isFinite(paid) && paid > 0) {
      if (ev.usdAtFiat) rate = ev.usdAtFiat / paid;
      else {
        rate = (await rates())[addr.currency];
        // Never credit at a stale price (e.g. the price API has been down for a while): wait for a fresh one.
        if (!(rate > 0) || Date.now() - rateCache.at > 10 * 60_000) throw new AppError('No current exchange rate yet', 503); // retried later
      }
    }
    return tx(db, () => {
      let d = db.prepare('SELECT * FROM deposits WHERE provider_id = ?').get(String(ev.providerId));
      if (d && d.user_id !== addr.user_id) throw new AppError('Unknown deposit', 404);
      if (d && ['credited', 'held', 'returned'].includes(d.status)) return { duplicate: true };
      // Nothing has arrived yet (e.g. the placeholder payment that created the address expiring): nothing to show.
      if (!d && !(paid > 0) && !['confirming', 'confirmed', 'sending'].includes(ev.status)) return { ignored: true };
      if (!d) {
        const id = Number(db.prepare(`INSERT INTO deposits (user_id, provider_id, currency, address, kind, address_id, coins_requested, status)
          VALUES (?, ?, ?, ?, 'address', ?, 0, 'confirming')`).run(addr.user_id, String(ev.providerId), addr.currency, addr.address, addr.id).lastInsertRowid);
        d = db.prepare('SELECT * FROM deposits WHERE id = ?').get(id);
      }
      // Only touch updated_at when something changed: the player's page uses it to spot new activity.
      const changed = d.confirmations !== (ev.confirmations ?? d.confirmations) || (paid > 0 && d.crypto_paid !== String(ev.cryptoPaid)) || (ev.txHash && d.tx_hash !== ev.txHash) || final;
      db.prepare(`UPDATE deposits SET crypto_paid = COALESCE(?, crypto_paid), crypto_amount = COALESCE(?, crypto_amount), tx_hash = COALESCE(?, tx_hash),
        confirmations = COALESCE(?, confirmations), block_height = CASE WHEN ? THEN ? ELSE block_height END,
        updated_at = CASE WHEN ? THEN datetime('now') ELSE COALESCE(updated_at, datetime('now')) END WHERE id = ?`)
        .run(paid > 0 ? String(ev.cryptoPaid) : null, paid > 0 ? String(ev.cryptoPaid) : null, ev.txHash || null, ev.confirmations ?? null,
          'blockHeight' in ev ? 1 : 0, ev.blockHeight ?? null, changed ? 1 : 0, d.id);
      if (!final) {
        const status = ['failed', 'expired'].includes(ev.status) ? ev.status : 'confirming';
        db.prepare('UPDATE deposits SET status = ? WHERE id = ?').run(status, d.id);
        return { status };
      }
      const coins = money.usdToCoins(paid * rate);
      // Responsible gambling and dust: the money is real, so it is never dropped, but it is not credited
      // automatically. An admin credits it or sends it back.
      let hold = null;
      if (coins < config.deposits.addressMinCoins) hold = `Below the ${config.deposits.addressMinCoins / 100} Coins minimum`;
      else {
        try { limits.checkDeposit(db, d.user_id, coins); } catch (e) { hold = e.message; } // this row still counts as 0 here
      }
      db.prepare('UPDATE deposits SET coins_requested = ?, rate_usd = ? WHERE id = ?').run(coins, rate, d.id);
      if (hold) {
        db.prepare("UPDATE deposits SET status = 'held', note = ? WHERE id = ?").run(hold.slice(0, 300), d.id);
        return { held: coins, reason: hold };
      }
      return creditDeposit(d.id, coins);
    });
  }

  // Inside a transaction.
  function creditDeposit(id, coins) {
    const d = db.prepare('SELECT * FROM deposits WHERE id = ?').get(id);
    db.prepare("UPDATE deposits SET status = 'credited', coins_credited = ?, credited_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(coins, id);
    const after = ledger.post(db, d.user_id, 'deposit', coins, `deposit:${id}`);
    turnover.onDeposit(db, d.user_id, coins, after - coins);
    const granted = bonus.onDeposit(db, d.user_id, coins);
    return { credited: coins, bonus: granted };
  }

  // Admin decision on a held deposit: credit it, or record that it was sent back on chain.
  function resolveHeldDeposit(id, decision, adminId, note) {
    return tx(db, () => {
      const d = db.prepare('SELECT * FROM deposits WHERE id = ?').get(id);
      if (!d || d.status !== 'held') throw new AppError('Only held deposits can be resolved', 409);
      if (decision === 'credit') {
        db.prepare('UPDATE deposits SET reviewed_by = ? WHERE id = ?').run(adminId, id);
        return creditDeposit(id, d.coins_requested);
      }
      if (decision === 'returned') {
        const n = String(note || '').trim().slice(0, 300);
        if (!n) throw new AppError('Add the refund transaction hash or a note');
        db.prepare("UPDATE deposits SET status = 'returned', reviewed_by = ?, note = ?, updated_at = datetime('now') WHERE id = ?").run(adminId, n, id);
        return { returned: true };
      }
      throw new AppError('Decision must be credit or returned');
    });
  }

  // 3. Withdrawals: debit now (the Coins are held), then wait for an admin. With payouts = 'provider', small ones
  // can go out automatically through NOWPayments.
  async function withdraw(userId, body) {
    const code = body.currency;
    supported(code);
    const coins = coinsOf(body.coins);
    if (!Number.isFinite(coins) || coins < config.withdrawals.minCoins) throw new AppError(`Minimum withdrawal is ${config.withdrawals.minCoins / 100} Coins`);
    if (coins > config.withdrawals.maxCoins) throw new AppError(`Maximum withdrawal is ${config.withdrawals.maxCoins / 100} Coins`);
    const address = String(body.address || '').trim();
    if (!validAddress(code, address)) throw new AppError(`That is not a valid ${byCode(code).name} (${byCode(code).network}) address`);
    if (db.prepare('SELECT 1 FROM deposit_addresses WHERE address = ?').get(address)) throw new AppError('You cannot withdraw to a casino deposit address');
    const user = db.prepare('SELECT kyc_status FROM users WHERE id = ?').get(userId);
    if (config.withdrawals.requireKyc && user.kyc_status !== 'approved') throw new AppError('Verify your identity (KYC) before withdrawing', 403);
    // Checks and debit in one transaction, so two withdrawals at once can't both pass.
    const { id, auto } = tx(db, () => {
      if (bonus.active(db, userId)) throw new AppError('Finish the wagering requirement or forfeit your bonus before withdrawing', 403);
      // Deposits not yet wagered 3x: the player must have seen and accepted the exact fee (the quote endpoint).
      if (coins > ledger.balance(db, userId)) throw new AppError('Insufficient balance');
      const q = turnover.quote(db, userId, coins);
      if (q.fee > 0 && Number(body.acceptFee) !== q.fee) {
        throw Object.assign(new AppError(`Part of this withdrawal hasn't been wagered ${config.depositWagering.multiplier}x yet, so a ${q.feePercent}% fee of ${(q.fee / 100).toFixed(2)} Coins applies. Confirm the fee to continue.`, 409), { extra: { feeQuote: q } });
      }
      const wid = Number(db.prepare('INSERT INTO withdrawals (user_id, currency, address, coins, fee, wager_cleared) VALUES (?, ?, ?, ?, ?, ?)')
        .run(userId, code, address, coins, q.fee, q.clears).lastInsertRowid);
      turnover.onWithdrawal(db, userId, coins);
      ledger.post(db, userId, 'withdrawal', -(coins - q.fee), `withdrawal:${wid}`); // rolls the insert back too if the balance is short
      if (q.fee > 0) ledger.post(db, userId, 'withdrawal_fee', -q.fee, `withdrawal:${wid}`);
      return { id: wid, auto: canAutoApprove(userId, coins, wid) };
    });
    if (auto) return processWithdrawal(id);
    return publicWithdrawal(id);
  }

  // Small withdrawals go out without a human, but only while the user's daily and the site's hourly
  // automatic totals stay under their caps.
  function canAutoApprove(userId, coins, excludeId) {
    const c = config.withdrawals;
    if (c.payouts !== 'provider') return false;
    if (coins > c.autoApproveMaxCoins) return false;
    const autoStatuses = "status IN ('processing', 'sent', 'review') AND reviewed_by IS NULL";
    const userDay = db.prepare(`SELECT COALESCE(SUM(coins), 0) AS s FROM withdrawals WHERE user_id = ? AND id != ? AND ${autoStatuses} AND created_at >= datetime('now', '-1 day')`).get(userId, excludeId).s;
    if (userDay + coins > c.autoApproveDailyPerUser) return false;
    const siteHour = db.prepare(`SELECT COALESCE(SUM(coins), 0) AS s FROM withdrawals WHERE id != ? AND ${autoStatuses} AND created_at >= datetime('now', '-1 hour')`).get(excludeId).s;
    return siteHour + coins <= c.autoApproveHourlyTotal;
  }

  // adminId is set when an admin approved it (null = automatic).
  async function processWithdrawal(id, adminId = null) {
    if (config.withdrawals.payouts !== 'provider') throw new AppError('Payouts are manual: send the crypto yourself, then mark the withdrawal as paid', 409);
    // Claim it atomically: a double click or two admins at once can only send it once.
    const claimed = db.prepare("UPDATE withdrawals SET status = 'processing', reviewed_by = ?, updated_at = datetime('now') WHERE id = ? AND status = 'pending_review'").run(adminId, id);
    if (!claimed.changes) throw new AppError('Withdrawal is not pending', 409);
    const w = db.prepare('SELECT * FROM withdrawals WHERE id = ?').get(id);
    let amount;
    try {
      amount = await payments.estimateCrypto(w.currency, money.coinsToUsd(w.coins - w.fee)); // the fee stays with the house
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
      if (['failed', 'rejected', 'sent', 'cancelled'].includes(w.status)) return false;
      db.prepare("UPDATE withdrawals SET status = ?, note = ?, reviewed_by = COALESCE(?, reviewed_by), updated_at = datetime('now') WHERE id = ?").run(status, note, adminId, id);
      ledger.post(db, w.user_id, 'withdrawal_refund', w.coins, `withdrawal:${id}`); // includes the fee
      turnover.onWithdrawalRefund(db, w.user_id, w.wager_cleared);
      return true;
    });
  }

  // Admin: the crypto went out. Manual payouts: the admin sent it themselves (pending_review -> sent, with the
  // transaction hash). Provider payouts: a 'review' payout that the provider dashboard shows as sent.
  function markSent(id, adminId, txHash) {
    const hash = String(txHash || '').trim();
    if (hash && !/^[A-Za-z0-9:_-]{8,128}$/.test(hash)) throw new AppError('That does not look like a transaction hash');
    const from = config.withdrawals.payouts === 'manual' ? "('pending_review', 'review')" : "('review')";
    const r = db.prepare(`UPDATE withdrawals SET status = 'sent', reviewed_by = ?, tx_hash = COALESCE(?, tx_hash), updated_at = datetime('now') WHERE id = ? AND status IN ${from}`)
      .run(adminId, hash || null, id);
    if (!r.changes) throw new AppError('This withdrawal is not waiting to be paid', 409);
  }

  // Player: take back a withdrawal nobody has acted on yet.
  function cancelWithdrawal(userId, id) {
    const w = db.prepare('SELECT user_id, status FROM withdrawals WHERE id = ?').get(id);
    if (!w || w.user_id !== userId) throw new AppError('Withdrawal not found', 404);
    if (w.status !== 'pending_review') throw new AppError('This withdrawal can no longer be cancelled', 409);
    failAndRefund(id, 'Cancelled by you', 'cancelled');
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
    const w = db.prepare('SELECT id, currency, address, coins, fee, crypto_amount, status, tx_hash, created_at FROM withdrawals WHERE id = ?').get(id);
    return { ...w, cryptoAmount: w.crypto_amount };
  }

  const reject = (id, note, adminId = null) => {
    const w = db.prepare('SELECT status FROM withdrawals WHERE id = ?').get(id);
    if (!w || !['pending_review', 'review'].includes(w.status)) throw new AppError('Only withdrawals waiting for review can be rejected', 409);
    failAndRefund(id, String(note || 'Rejected by review').slice(0, 500), 'rejected', adminId);
  };
  // Balance changes, with the blockchain transaction for deposits and paid withdrawals.
  function transactions(userId) {
    const rows = ledger.history(db, userId);
    const dep = db.prepare('SELECT currency, tx_hash, crypto_paid, crypto_amount FROM deposits WHERE id = ?');
    const wd = db.prepare('SELECT currency, tx_hash, crypto_amount, status FROM withdrawals WHERE id = ?');
    return rows.map((t) => {
      const m = /^(deposit|withdrawal):(\d+)$/.exec(t.ref || '');
      if (!m) return t;
      const x = m[1] === 'deposit' ? dep.get(Number(m[2])) : wd.get(Number(m[2]));
      if (!x) return t;
      return { ...t, currency: x.currency, txHash: x.tx_hash || null, cryptoAmount: x.crypto_paid || x.crypto_amount || null };
    });
  }

  // What changed on the player's deposits since `since` (server time, 'YYYY-MM-DD HH:MM:SS'): drives the
  // "deposit detected" toast and the "deposit received" pop-up on every page.
  function depositUpdates(userId, since) {
    const now = db.prepare("SELECT datetime('now') AS t").get().t;
    const ok = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(String(since || ''));
    const deposits = ok ? db.prepare(`SELECT id, currency, crypto_paid, crypto_amount, coins_credited, coins_requested, status, confirmations, tx_hash
      FROM deposits WHERE user_id = ? AND updated_at >= ? AND kind = 'address' ORDER BY id LIMIT 20`).all(userId, since) : [];
    return { serverTime: now, deposits };
  }

  // Waiting invoices that never got paid are noise in the history; address deposits only exist once money is seen.
  const listDeposits = (userId) => db.prepare(`SELECT id, kind, currency, address, crypto_amount, crypto_paid, coins_requested, coins_credited, status, tx_hash, confirmations, note, created_at, credited_at
    FROM deposits WHERE user_id = ? AND NOT (kind = 'invoice' AND status IN ('waiting', 'failed', 'expired') AND created_at < datetime('now', '-1 day')) ORDER BY id DESC LIMIT 30`).all(userId);
  // Rejection notes are shown to the player; internal provider notes are not.
  const listWithdrawals = (userId) => db.prepare(`SELECT id, currency, address, coins, fee, crypto_amount, status, tx_hash, created_at, updated_at,
    CASE WHEN status IN ('rejected', 'cancelled') THEN note END AS note FROM withdrawals WHERE user_id = ? ORDER BY id DESC LIMIT 30`).all(userId);

  // ------------------------------------------------------------ Admin queue
  // Everything an admin needs to decide on a withdrawal, in one row.
  function adminWithdrawals(view = 'pending') {
    const where = view === 'history' ? "w.status IN ('sent', 'rejected', 'failed', 'cancelled')" : "w.status IN ('pending_review', 'processing', 'review')";
    const order = view === 'history' ? 'ORDER BY COALESCE(w.updated_at, w.created_at) DESC LIMIT 100' : 'ORDER BY w.id';
    return db.prepare(`SELECT w.*, u.email, u.first_name, u.last_name, u.kyc_status, u.balance, u.created_at AS user_since, r.email AS reviewer,
      (SELECT COALESCE(SUM(coins_credited), 0) FROM deposits WHERE user_id = w.user_id AND status = 'credited') AS deposited,
      (SELECT COALESCE(SUM(coins), 0) FROM withdrawals WHERE user_id = w.user_id AND status = 'sent') AS withdrawn,
      (SELECT COALESCE(SUM(amount), 0) FROM bets WHERE user_id = w.user_id) AS wagered,
      (SELECT COALESCE(SUM(amount - payout), 0) FROM bets WHERE user_id = w.user_id AND status = 'settled') AS house_win,
      (SELECT COUNT(DISTINCT user_id) FROM withdrawals WHERE address = w.address AND user_id != w.user_id) AS address_shared
      FROM withdrawals w JOIN users u ON u.id = w.user_id LEFT JOIN users r ON r.id = w.reviewed_by WHERE ${where} ${order}`).all();
  }
  function adminDeposits(view = 'held') {
    const where = view === 'held' ? "d.status = 'held'" : "d.kind = 'address' OR d.status = 'credited'";
    return db.prepare(`SELECT d.id, d.user_id, d.kind, d.currency, d.address, d.crypto_paid, d.crypto_amount, d.coins_requested, d.coins_credited, d.status, d.tx_hash,
      d.confirmations, d.note, d.created_at, d.credited_at, u.email, u.first_name, u.last_name
      FROM deposits d JOIN users u ON u.id = d.user_id WHERE ${where} ORDER BY d.id DESC LIMIT 100`).all();
  }
  const queueCounts = () => db.prepare(`SELECT (SELECT COUNT(*) FROM withdrawals WHERE status IN ('pending_review', 'review')) AS withdrawals,
    (SELECT COUNT(*) FROM deposits WHERE status = 'held') AS heldDeposits`).get();

  return {
    requestDeposit, applyDepositEvent, handleDepositWebhook, depositAddress, applyChainEvent, transactions, depositUpdates, rates, resolveHeldDeposit,
    withdraw, processWithdrawal, handlePayoutWebhook, reject, markSent, cancelWithdrawal, listDeposits, listWithdrawals,
    adminWithdrawals, adminDeposits, queueCounts,
  };
}

module.exports = { createWallet };
