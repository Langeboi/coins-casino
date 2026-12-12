// Fiat currencies for showing deposit amounts in the player's own money (EUR, DKK, GBP, ...).
// Only for display and the deposit calculator: balances stay in Coins, and deposits are still credited at the
// crypto's USD price when they confirm. Rates are units of each currency per 1 USD, fetched live and cached.
const { request } = require('./providers/http');

// [code, name, symbol, decimals, approx units per USD]. The last column is only a fallback for when the rate APIs
// can't be reached (the page then says the rates are approximate).
const FIAT = [
  ['USD', 'US dollar', '$', 2, 1],
  ['EUR', 'Euro', '€', 2, 0.86],
  ['GBP', 'British pound', '£', 2, 0.75],
  ['DKK', 'Danish krone', 'kr.', 2, 6.4],
  ['SEK', 'Swedish krona', 'kr', 2, 9.5],
  ['NOK', 'Norwegian krone', 'kr', 2, 10.1],
  ['ISK', 'Icelandic króna', 'kr', 0, 125],
  ['CHF', 'Swiss franc', 'CHF', 2, 0.8],
  ['PLN', 'Polish złoty', 'zł', 2, 3.65],
  ['CZK', 'Czech koruna', 'Kč', 2, 21],
  ['HUF', 'Hungarian forint', 'Ft', 0, 335],
  ['RON', 'Romanian leu', 'lei', 2, 4.4],
  ['BGN', 'Bulgarian lev', 'лв', 2, 1.68],
  ['TRY', 'Turkish lira', '₺', 2, 42],
  ['UAH', 'Ukrainian hryvnia', '₴', 2, 41.5],
  ['CAD', 'Canadian dollar', 'C$', 2, 1.39],
  ['AUD', 'Australian dollar', 'A$', 2, 1.53],
  ['NZD', 'New Zealand dollar', 'NZ$', 2, 1.74],
  ['MXN', 'Mexican peso', 'MX$', 2, 18.5],
  ['BRL', 'Brazilian real', 'R$', 2, 5.4],
  ['ARS', 'Argentine peso', 'AR$', 2, 1400],
  ['CLP', 'Chilean peso', 'CLP$', 0, 940],
  ['COP', 'Colombian peso', 'COL$', 0, 3900],
  ['PEN', 'Peruvian sol', 'S/', 2, 3.5],
  ['JPY', 'Japanese yen', '¥', 0, 152],
  ['CNY', 'Chinese yuan', 'CN¥', 2, 7.1],
  ['HKD', 'Hong Kong dollar', 'HK$', 2, 7.78],
  ['KRW', 'South Korean won', '₩', 0, 1400],
  ['SGD', 'Singapore dollar', 'S$', 2, 1.3],
  ['INR', 'Indian rupee', '₹', 2, 88],
  ['IDR', 'Indonesian rupiah', 'Rp', 0, 16500],
  ['PHP', 'Philippine peso', '₱', 2, 58],
  ['THB', 'Thai baht', '฿', 2, 32.5],
  ['VND', 'Vietnamese đồng', '₫', 0, 26000],
  ['MYR', 'Malaysian ringgit', 'RM', 2, 4.2],
  ['AED', 'UAE dirham', 'AED', 2, 3.6725],
  ['SAR', 'Saudi riyal', 'SAR', 2, 3.75],
  ['ILS', 'Israeli shekel', '₪', 2, 3.3],
  ['ZAR', 'South African rand', 'R', 2, 17.5],
  ['NGN', 'Nigerian naira', '₦', 0, 1500],
  ['KES', 'Kenyan shilling', 'KSh', 0, 129],
];
const CODES = new Set(FIAT.map((f) => f[0]));

// A sensible first pick from the country on the player's sign-up address. Anything unknown starts on USD.
const EURO = 'AT BE CY DE EE ES FI FR GR HR IE IT LT LU LV MT NL PT SI SK'.split(' ');
const BY_COUNTRY = {
  ...Object.fromEntries(EURO.map((c) => [c, 'EUR'])),
  US: 'USD', GB: 'GBP', DK: 'DKK', GL: 'DKK', FO: 'DKK', SE: 'SEK', NO: 'NOK', IS: 'ISK', CH: 'CHF', LI: 'CHF', PL: 'PLN', CZ: 'CZK', HU: 'HUF',
  RO: 'RON', BG: 'BGN', TR: 'TRY', UA: 'UAH', CA: 'CAD', AU: 'AUD', NZ: 'NZD', MX: 'MXN', BR: 'BRL', AR: 'ARS', CL: 'CLP', CO: 'COP', PE: 'PEN',
  JP: 'JPY', CN: 'CNY', HK: 'HKD', KR: 'KRW', SG: 'SGD', IN: 'INR', ID: 'IDR', PH: 'PHP', TH: 'THB', VN: 'VND', MY: 'MYR', AE: 'AED',
  SA: 'SAR', IL: 'ILS', ZA: 'ZAR', NG: 'NGN', KE: 'KES',
};
const defaultFor = (country) => BY_COUNTRY[String(country || '').toUpperCase()] || 'USD';
const isSupported = (code) => CODES.has(String(code || '').toUpperCase());

// Live rates: Coinbase first (the same API the self-hosted wallet already uses for crypto prices), then
// open.er-api.com. Each returns units per USD.
async function fetchLive(http = request) {
  const out = {};
  try {
    const r = await http('https://api.coinbase.com/v2/exchange-rates?currency=USD', { timeoutMs: 6000 });
    for (const code of CODES) { const v = Number(r?.data?.rates?.[code]); if (v > 0) out[code] = v; }
  } catch (e) { console.warn('Coinbase FX lookup failed:', e.message); }
  const missing = [...CODES].filter((c) => !out[c]);
  if (missing.length) {
    try {
      const r = await http('https://open.er-api.com/v6/latest/USD', { timeoutMs: 6000 });
      for (const code of missing) { const v = Number(r?.rates?.[code]); if (v > 0) out[code] = v; }
    } catch (e) { console.warn('open.er-api FX lookup failed:', e.message); }
  }
  out.USD = 1;
  return out;
}

function createFx({ fetchRates = fetchLive, cacheSeconds = 600, retrySeconds = 60 } = {}) {
  const fallback = Object.fromEntries(FIAT.map((f) => [f[0], f[4]]));
  let cache = { at: 0, rates: {} };
  let inflight = null;
  let failedAt = 0;
  async function load() {
    const fresh = Date.now() - cache.at < cacheSeconds * 1000;
    if (!fresh && Date.now() - failedAt > retrySeconds * 1000) {
      inflight ||= Promise.resolve().then(fetchRates).then((r) => {
        // Only count it as live if most currencies came back; keep the older value for any that didn't.
        if (Object.keys(r).length > CODES.size / 2) cache = { at: Date.now(), rates: { ...cache.rates, ...r } };
        else failedAt = Date.now();
      }).catch(() => { failedAt = Date.now(); }).finally(() => { inflight = null; });
      await inflight;
    }
    return cache;
  }
  // { base, live, updatedAt, currencies: [{ code, name, symbol, decimals, perUsd }] }
  async function table() {
    const c = await load();
    const live = c.at > 0;
    return {
      base: 'USD', live, updatedAt: live ? new Date(c.at).toISOString() : null,
      currencies: FIAT.map(([code, name, symbol, decimals]) => ({ code, name, symbol, decimals, perUsd: c.rates[code] || fallback[code] })),
    };
  }
  return { table };
}

module.exports = { createFx, fetchLive, defaultFor, isSupported, FIAT_CODES: [...CODES] };
