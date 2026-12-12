// Coins <-> USD. Balances are integer cents of a Coin; payment providers and price feeds work in USD.
// 1 USD = config.COINS_PER_USD Coins.
const config = require('./config');

const rate = () => config.COINS_PER_USD;

// USD -> Coin cents, rounded down (never credit more than was paid). toFixed: 99.9999999 from float maths is 100.
const usdToCoins = (usd) => Math.floor(Number((Number(usd) * 100 * rate()).toFixed(2)));
// Coin cents -> USD, to 6 decimals so it converts back to exactly the same cents.
const coinsToUsd = (cents) => Number((cents / 100 / rate()).toFixed(6));
// Exact match for a price the provider echoes back (price_amount in USD).
const priceToCoins = (usd) => Math.round(Number(usd) * 100 * rate());

module.exports = { usdToCoins, coinsToUsd, priceToCoins, rate };
