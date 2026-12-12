// Crypto payment provider interface. Providers work in USD; src/money.js converts to Coins (config.COINS_PER_USD):
//   currencies(): [{ code, name, network }]
//   createDeposit({ orderId, coins, usd, code, callbackUrl }): Promise<{ providerId, address, cryptoAmount }>
//   parseDepositWebhook(rawBody, headers): { providerId, orderId, status, usdPaid }   (throws on bad signature)
//       status: waiting | confirming | finished | partially_paid | failed | expired
//   estimateCrypto(code, usd): Promise<string>     crypto amount worth `usd`
//   sendPayout({ withdrawalId, code, address, amount, callbackUrl }): Promise<{ ref }>
//   parsePayoutWebhook(rawBody, headers): { ref, withdrawalId, status }  status: processing | sent | failed
//   depositAddress({ code, ref, callbackUrl }): Promise<{ providerRef, address, extraId }>
//       A permanent address for one user and coin. Every payment sent to it later arrives as a deposit webhook
//       whose parentId is providerRef.
//   rates(): Promise<{ [code]: usdPrice }>
// Deposit webhooks also carry: parentId (address deposits), cryptoPaid, usdAtFiat, txHash, confirmations.
const crypto = require('node:crypto');
const { request } = require('./http');
const { totp } = require('./totp');
const money = require('../money');

// `provider` is the NOWPayments ticker. Check GET /v1/currencies on your account if one is rejected.
// confirmations: what the network usually needs before the provider reports the payment as final (shown to players).
const CURRENCIES = [
  { code: 'BTC', name: 'Bitcoin', network: 'Bitcoin', provider: 'btc', confirmations: 2, tx: 'https://mempool.space/tx/', addr: 'https://mempool.space/address/' },
  { code: 'ETH', name: 'Ethereum', network: 'Ethereum', provider: 'eth', confirmations: 12, tx: 'https://etherscan.io/tx/', addr: 'https://etherscan.io/address/' },
  { code: 'USDT', name: 'Tether', network: 'Tron (TRC-20)', provider: 'usdttrc20', confirmations: 20, tx: 'https://tronscan.org/#/transaction/', addr: 'https://tronscan.org/#/address/' },
  { code: 'USDT-ERC20', name: 'Tether', network: 'Ethereum (ERC-20)', provider: 'usdterc20', confirmations: 12, tx: 'https://etherscan.io/tx/', addr: 'https://etherscan.io/address/' },
  { code: 'USDC', name: 'USD Coin', network: 'Ethereum (ERC-20)', provider: 'usdc', confirmations: 12, tx: 'https://etherscan.io/tx/', addr: 'https://etherscan.io/address/' },
  { code: 'LTC', name: 'Litecoin', network: 'Litecoin', provider: 'ltc', confirmations: 6, tx: 'https://blockchair.com/litecoin/transaction/', addr: 'https://blockchair.com/litecoin/address/' },
  { code: 'SOL', name: 'Solana', network: 'Solana', provider: 'sol', confirmations: 1, tx: 'https://solscan.io/tx/', addr: 'https://solscan.io/account/' },
  { code: 'TRX', name: 'Tron', network: 'Tron', provider: 'trx', confirmations: 20, tx: 'https://tronscan.org/#/transaction/', addr: 'https://tronscan.org/#/address/' },
  { code: 'DOGE', name: 'Dogecoin', network: 'Dogecoin', provider: 'doge', confirmations: 6, tx: 'https://blockchair.com/dogecoin/transaction/', addr: 'https://blockchair.com/dogecoin/address/' },
];
const byCode = (code) => CURRENCIES.find((c) => c.code === code);
const byProvider = (p) => CURRENCIES.find((c) => c.provider === String(p).toLowerCase());
const publicList = () => CURRENCIES.map(({ code, name, network, confirmations, tx, addr }) => ({ code, name, network, confirmations, explorerTx: tx, explorerAddress: addr }));

function sortDeep(v) {
  if (Array.isArray(v)) return v.map(sortDeep);
  if (v && typeof v === 'object') return Object.keys(v).sort().reduce((o, k) => ((o[k] = sortDeep(v[k])), o), {});
  return v;
}
function safeEqualHex(a, b) {
  const A = Buffer.from(String(a || ''), 'utf8'), B = Buffer.from(String(b || ''), 'utf8');
  return A.length === B.length && crypto.timingSafeEqual(A, B);
}

// ---------------------------------------------------------------- NOWPayments
class NowPaymentsProvider {
  constructor(cfg) {
    for (const k of ['apiKey', 'ipnSecret']) if (!cfg[k]) throw new Error(`NOWPayments ${k} is missing`);
    this.cfg = cfg;
  }
  currencies() { return publicList(); }
  api(path, opts = {}) {
    return request(this.cfg.baseUrl + path, { ...opts, headers: { 'x-api-key': this.cfg.apiKey, ...(opts.headers || {}) } });
  }

  async createDeposit({ orderId, usd, code, callbackUrl }) {
    const c = byCode(code);
    const p = await this.api('/v1/payment', {
      method: 'POST',
      body: { price_amount: usd, price_currency: 'usd', pay_currency: c.provider, ipn_callback_url: callbackUrl, order_id: String(orderId), order_description: `Coins deposit #${orderId}` },
    });
    return { providerId: String(p.payment_id), address: p.pay_address, cryptoAmount: String(p.pay_amount), extraId: p.payin_extra_id || null };
  }

  verifyIpn(rawBody, headers) {
    const body = JSON.parse(rawBody);
    const want = crypto.createHmac('sha512', this.cfg.ipnSecret).update(JSON.stringify(sortDeep(body))).digest('hex');
    if (!safeEqualHex(headers['x-nowpayments-sig'], want)) throw new Error('Bad NOWPayments signature');
    return body;
  }

  parseDepositWebhook(rawBody, headers) {
    const b = this.verifyIpn(rawBody, headers);
    const paidRatio = Number(b.pay_amount) > 0 ? Math.min(1, Number(b.actually_paid) / Number(b.pay_amount)) : 0;
    const cur = byProvider(b.pay_currency);
    return {
      providerId: String(b.payment_id), orderId: String(b.order_id), status: b.payment_status, usdPaid: Number(b.price_amount) * paidRatio,
      priceCoins: money.priceToCoins(b.price_amount), currency: cur ? cur.code : undefined,
      // Permanent-address deposits: a re-deposit names the first payment on the address in parent_payment_id.
      parentId: b.parent_payment_id ? String(b.parent_payment_id) : String(b.payment_id),
      cryptoPaid: b.actually_paid !== undefined && b.actually_paid !== null ? String(b.actually_paid) : null,
      usdAtFiat: Number(b.actually_paid_at_fiat) > 0 ? Number(b.actually_paid_at_fiat) : null,
      txHash: b.payin_hash ? String(b.payin_hash) : null, confirmations: null,
    };
  }

  // A permanent address: one payment per user and coin, created once. NOWPayments keeps accepting payments sent to
  // its address later ("re-deposits") and reports each one with parent_payment_id set to this payment.
  // The price only needs to clear NOWPayments' minimum for the coin; every payment is credited at what was actually paid.
  async depositAddress({ code, ref, callbackUrl }) {
    const c = byCode(code);
    let price = 20;
    try {
      const m = await this.api(`/v1/min-amount?currency_from=${c.provider}&currency_to=${c.provider}&fiat_equivalent=usd`);
      if (Number(m.fiat_equivalent) > 0) price = Math.max(price, Math.ceil(Number(m.fiat_equivalent) * 1.2));
    } catch (e) { console.warn('min-amount lookup failed', code, e.message); }
    const p = await this.api('/v1/payment', {
      method: 'POST',
      body: { price_amount: price, price_currency: 'usd', pay_currency: c.provider, ipn_callback_url: callbackUrl, order_id: ref, order_description: 'Coins deposit address', is_fixed_rate: false },
    });
    return { providerRef: String(p.payment_id), address: p.pay_address, extraId: p.payin_extra_id || null };
  }

  async rates() {
    const out = {};
    await Promise.all(CURRENCIES.map(async (c) => {
      try {
        const r = await this.api(`/v1/estimate?amount=1&currency_from=${c.provider}&currency_to=usd`);
        if (Number(r.estimated_amount) > 0) out[c.code] = Number(r.estimated_amount);
      } catch (e) { console.warn('rate lookup failed', c.code, e.message); }
    }));
    return out;
  }

  async estimateCrypto(code, usd) {
    const c = byCode(code);
    const r = await this.api(`/v1/estimate?amount=${encodeURIComponent(usd)}&currency_from=usd&currency_to=${c.provider}`);
    return String(r.estimated_amount);
  }

  async jwt() {
    const { email, password } = this.cfg;
    if (!email || !password) throw new Error('NOWPAYMENTS_EMAIL / NOWPAYMENTS_PASSWORD are needed for payouts');
    const r = await request(this.cfg.baseUrl + '/v1/auth', { method: 'POST', body: { email, password } });
    return r.token;
  }

  async sendPayout({ withdrawalId, code, address, amount, callbackUrl }) {
    const c = byCode(code);
    // Errors tagged notSent mean the provider definitely did not create a payout, so a refund is safe.
    // Anything else (timeouts, 5xx, a failure after creation) leaves the withdrawal for an admin to check.
    const notSent = (e) => Object.assign(e, { notSent: true });
    let token;
    try { token = await this.jwt(); } catch (e) { throw notSent(e); }
    const headers = { authorization: `Bearer ${token}` };
    let r;
    try {
      r = await this.api('/v1/payout', {
        method: 'POST', headers,
        body: { ipn_callback_url: callbackUrl, withdrawals: [{ address, currency: c.provider, amount: Number(amount), ipn_callback_url: callbackUrl, unique_external_id: `wd-${withdrawalId}` }] },
      });
    } catch (e) {
      if (e.status >= 400 && e.status < 500) throw notSent(e);
      throw e;
    }
    // With payout 2FA on, the batch must be verified with a TOTP code.
    if (this.cfg.totpSecret) {
      await this.api(`/v1/payout/${r.id}/verify`, { method: 'POST', headers, body: { verification_code: totp(this.cfg.totpSecret) } });
    }
    const w = (r.withdrawals || [])[0] || {};
    return { ref: String(w.id || r.id) };
  }

  parsePayoutWebhook(rawBody, headers) {
    const b = this.verifyIpn(rawBody, headers);
    const s = String(b.status || '').toUpperCase();
    const status = s === 'FINISHED' ? 'sent' : ['FAILED', 'REJECTED'].includes(s) ? 'failed' : 'processing';
    const m = /^wd-(\d+)$/.exec(b.unique_external_id || '');
    return { ref: String(b.id), withdrawalId: m ? Number(m[1]) : null, status };
  }
}

// ---------------------------------------------------------------- Mock (play mode)
const MOCK_PRICES = { BTC: 95000, ETH: 3500, USDT: 1, 'USDT-ERC20': 1, USDC: 1, LTC: 100, SOL: 200, TRX: 0.25, DOGE: 0.35 };
class MockPaymentProvider {
  constructor(secret = 'mock-ipn-secret') { this.secret = secret; this.payments = new Map(); }
  currencies() { return publicList(); }
  async createDeposit({ orderId, coins, usd, code }) {
    const providerId = `mock-${crypto.randomBytes(6).toString('hex')}`;
    const cryptoAmount = await this.estimateCrypto(code, usd);
    this.payments.set(providerId, { orderId, coins, cryptoAmount });
    return { providerId, address: `mock-${code.toLowerCase()}-${crypto.randomBytes(12).toString('hex')}`, cryptoAmount };
  }
  // Builds a signed IPN like the real provider would send. Used by the "simulate deposit" button and tests.
  fakeDepositIpn(providerId, orderId, coins, status = 'finished') {
    const body = JSON.stringify({ payment_id: providerId, order_id: String(orderId), payment_status: status, price_amount: money.coinsToUsd(coins) });
    return { body, headers: { 'x-mock-signature': this.sign(body) } };
  }
  sign(body) { return crypto.createHmac('sha256', this.secret).update(body).digest('hex'); }
  verify(rawBody, headers) {
    if (!safeEqualHex(headers['x-mock-signature'], this.sign(rawBody))) throw new Error('Bad mock signature');
    return JSON.parse(rawBody);
  }
  parseDepositWebhook(rawBody, headers) {
    const b = this.verify(rawBody, headers);
    if (b.parent_payment_id) {
      return { providerId: b.payment_id, parentId: b.parent_payment_id, status: b.payment_status, currency: b.pay_currency, cryptoPaid: b.actually_paid, usdAtFiat: null, txHash: b.payin_hash || null, confirmations: b.confirmations ?? null };
    }
    return { providerId: b.payment_id, orderId: b.order_id, status: b.payment_status, usdPaid: Number(b.price_amount), priceCoins: money.priceToCoins(b.price_amount) };
  }
  async estimateCrypto(code, usd) { return (Math.ceil((usd / MOCK_PRICES[code]) * 1e8) / 1e8).toFixed(8); } // round up: a simulated 120 is credited as 120
  async rates() { return { ...MOCK_PRICES }; }
  async depositAddress({ code }) {
    const h = (n) => crypto.randomBytes(n).toString('hex');
    const b58 = (n) => Array.from(crypto.randomBytes(n), (x) => '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'[x % 58]).join('');
    const shapes = { BTC: () => `bc1q${h(19)}`, ETH: () => `0x${h(20)}`, 'USDT-ERC20': () => `0x${h(20)}`, USDC: () => `0x${h(20)}`, USDT: () => `T${b58(33)}`, TRX: () => `T${b58(33)}`, LTC: () => `ltc1q${h(19)}`, SOL: () => b58(44), DOGE: () => `D${b58(33)}` };
    return { providerRef: `mock-addr-${h(6)}`, address: shapes[code](), extraId: null };
  }
  // A signed IPN for a payment to a permanent address (what the "simulate deposit" button and tests send).
  fakeAddressIpn({ parentId, paymentId, code, cryptoPaid, status = 'finished', confirmations = null, txHash = null }) {
    const body = JSON.stringify({ payment_id: paymentId, parent_payment_id: parentId, payment_status: status, pay_currency: code, actually_paid: String(cryptoPaid), confirmations, payin_hash: txHash });
    return { body, headers: { 'x-mock-signature': this.sign(body) } };
  }
  async sendPayout({ withdrawalId }) { return { ref: `mock-payout-${withdrawalId}`, status: 'sent' }; }
  parsePayoutWebhook(rawBody, headers) {
    const b = this.verify(rawBody, headers);
    return { ref: b.id, withdrawalId: b.withdrawalId, status: b.status };
  }
}

module.exports = { NowPaymentsProvider, MockPaymentProvider, CURRENCIES, byCode, sortDeep, MOCK_PRICES };
