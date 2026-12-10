// Crypto payment provider interface (1 Coin = 1 USD):
//   currencies(): [{ code, name, network }]
//   createDeposit({ orderId, coins, code, callbackUrl }): Promise<{ providerId, address, cryptoAmount }>
//   parseDepositWebhook(rawBody, headers): { providerId, orderId, status, usdPaid }   (throws on bad signature)
//       status: waiting | confirming | finished | partially_paid | failed | expired
//   estimateCrypto(code, usd): Promise<string>     crypto amount worth `usd`
//   sendPayout({ withdrawalId, code, address, amount, callbackUrl }): Promise<{ ref }>
//   parsePayoutWebhook(rawBody, headers): { ref, withdrawalId, status }  status: processing | sent | failed
const crypto = require('node:crypto');
const { request } = require('./http');
const { totp } = require('./totp');

// `provider` is the NOWPayments ticker. Check GET /v1/currencies on your account if one is rejected.
const CURRENCIES = [
  { code: 'BTC', name: 'Bitcoin', network: 'Bitcoin', provider: 'btc' },
  { code: 'ETH', name: 'Ethereum', network: 'Ethereum', provider: 'eth' },
  { code: 'USDT', name: 'Tether', network: 'Tron (TRC-20)', provider: 'usdttrc20' },
  { code: 'USDT-ERC20', name: 'Tether', network: 'Ethereum (ERC-20)', provider: 'usdterc20' },
  { code: 'USDC', name: 'USD Coin', network: 'Ethereum (ERC-20)', provider: 'usdc' },
  { code: 'LTC', name: 'Litecoin', network: 'Litecoin', provider: 'ltc' },
  { code: 'SOL', name: 'Solana', network: 'Solana', provider: 'sol' },
  { code: 'TRX', name: 'Tron', network: 'Tron', provider: 'trx' },
  { code: 'DOGE', name: 'Dogecoin', network: 'Dogecoin', provider: 'doge' },
];
const byCode = (code) => CURRENCIES.find((c) => c.code === code);
const byProvider = (p) => CURRENCIES.find((c) => c.provider === String(p).toLowerCase());
const publicList = () => CURRENCIES.map(({ code, name, network }) => ({ code, name, network }));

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

  async createDeposit({ orderId, coins, code, callbackUrl }) {
    const c = byCode(code);
    const p = await this.api('/v1/payment', {
      method: 'POST',
      body: { price_amount: coins / 100, price_currency: 'usd', pay_currency: c.provider, ipn_callback_url: callbackUrl, order_id: String(orderId), order_description: `Coins deposit #${orderId}` },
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
      priceCoins: Math.round(Number(b.price_amount) * 100), currency: cur ? cur.code : undefined,
    };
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
  async createDeposit({ orderId, coins, code }) {
    const providerId = `mock-${crypto.randomBytes(6).toString('hex')}`;
    const cryptoAmount = await this.estimateCrypto(code, coins / 100);
    this.payments.set(providerId, { orderId, coins, cryptoAmount });
    return { providerId, address: `mock-${code.toLowerCase()}-${crypto.randomBytes(12).toString('hex')}`, cryptoAmount };
  }
  // Builds a signed IPN like the real provider would send. Used by the "simulate deposit" button and tests.
  fakeDepositIpn(providerId, orderId, coins, status = 'finished') {
    const body = JSON.stringify({ payment_id: providerId, order_id: String(orderId), payment_status: status, price_amount: coins / 100 });
    return { body, headers: { 'x-mock-signature': this.sign(body) } };
  }
  sign(body) { return crypto.createHmac('sha256', this.secret).update(body).digest('hex'); }
  verify(rawBody, headers) {
    if (!safeEqualHex(headers['x-mock-signature'], this.sign(rawBody))) throw new Error('Bad mock signature');
    return JSON.parse(rawBody);
  }
  parseDepositWebhook(rawBody, headers) {
    const b = this.verify(rawBody, headers);
    return { providerId: b.payment_id, orderId: b.order_id, status: b.payment_status, usdPaid: Number(b.price_amount), priceCoins: Math.round(Number(b.price_amount) * 100) };
  }
  async estimateCrypto(code, usd) { return (usd / MOCK_PRICES[code]).toFixed(8); }
  async sendPayout({ withdrawalId }) { return { ref: `mock-payout-${withdrawalId}`, status: 'sent' }; }
  parsePayoutWebhook(rawBody, headers) {
    const b = this.verify(rawBody, headers);
    return { ref: b.id, withdrawalId: b.withdrawalId, status: b.status };
  }
}

module.exports = { NowPaymentsProvider, MockPaymentProvider, CURRENCIES, byCode, sortDeep };
