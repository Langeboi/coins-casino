// Self-hosted crypto deposits: no payment company.
//   - Addresses come from watch-only HD wallets (extended PUBLIC keys only, see src/chain/hd.js).
//   - src/chain/watcher.js reads the blockchains and reports payments to the wallet, which credits them once
//     they have enough confirmations.
//   - Prices come from a public exchange API (Coinbase, with CoinGecko as fallback). Nothing is custodied there.
// Implements the provider interface in ./payments.js. Payouts are manual: you send withdrawals from your own wallet.
const { request } = require('./http');
const { CURRENCIES } = require('./payments');
const { createHdWallet, ENCODERS } = require('../chain/hd');

// Per chain: address format, default data source and explorer, on mainnet and testnet.
const NETWORKS = {
  btc: {
    main: { encode: ENCODERS.p2wpkh('bc'), backend: 'esplora', api: 'https://mempool.space/api', tx: 'https://mempool.space/tx/', addr: 'https://mempool.space/address/' },
    test: { encode: ENCODERS.p2wpkh('tb'), backend: 'esplora', api: 'https://mempool.space/testnet4/api', tx: 'https://mempool.space/testnet4/tx/', addr: 'https://mempool.space/testnet4/address/' },
    decimals: 8,
  },
  ltc: {
    main: { encode: ENCODERS.p2wpkh('ltc'), backend: 'esplora', api: 'https://litecoinspace.org/api', tx: 'https://litecoinspace.org/tx/', addr: 'https://litecoinspace.org/address/' },
    test: { encode: ENCODERS.p2wpkh('tltc'), backend: 'esplora', api: 'https://litecoinspace.org/testnet/api', tx: 'https://litecoinspace.org/testnet/tx/', addr: 'https://litecoinspace.org/testnet/address/' },
    decimals: 8,
  },
  doge: {
    main: { encode: ENCODERS.p2pkh(0x1e), backend: 'blockcypher', api: 'https://api.blockcypher.com/v1/doge/main', tx: 'https://blockchair.com/dogecoin/transaction/', addr: 'https://blockchair.com/dogecoin/address/' },
    test: null,
    decimals: 8,
  },
  eth: {
    main: { encode: ENCODERS.evm(), backend: 'evm', tx: 'https://etherscan.io/tx/', addr: 'https://etherscan.io/address/' },
    test: { encode: ENCODERS.evm(), backend: 'evm', tx: 'https://sepolia.etherscan.io/tx/', addr: 'https://sepolia.etherscan.io/address/' },
    decimals: 18,
  },
};

// Which coin lives on which chain. ERC-20 tokens share the player's ETH address.
const COINS = {
  BTC: { chain: 'btc' },
  LTC: { chain: 'ltc' },
  DOGE: { chain: 'doge' },
  ETH: { chain: 'eth' },
  'USDT-ERC20': { chain: 'eth', token: { main: '0xdAC17F958D2ee523a2206206994597C13D831ec7', test: null }, decimals: 6 },
  USDC: { chain: 'eth', token: { main: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', test: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238' }, decimals: 6 },
};

// Coinbase / CoinGecko symbols
const PRICE_IDS = { BTC: 'bitcoin', LTC: 'litecoin', DOGE: 'dogecoin', ETH: 'ethereum', 'USDT-ERC20': 'tether', USDC: 'usd-coin' };
const CB_SYMBOL = { BTC: 'BTC', LTC: 'LTC', DOGE: 'DOGE', ETH: 'ETH', 'USDT-ERC20': 'USDT', USDC: 'USDC' };

class SelfHostedProvider {
  // cfg = config.selfhosted. http (optional) replaces the network layer in tests: (url, opts) => Promise<json>.
  constructor(cfg, { http = request } = {}) {
    this.cfg = cfg;
    this.http = http;
    this.net = cfg.testnet ? 'test' : 'main';
    this.chains = {};
    for (const [chain, c] of Object.entries(cfg.chains)) {
      if (!c.xpub) continue;
      const n = NETWORKS[chain][this.net];
      if (!n) { console.warn(`${chain.toUpperCase()}: no ${this.net}net support, skipped`); continue; }
      if (n.backend === 'evm' && !c.rpc) throw new Error('ETH_XPUB is set but ETH_RPC_URL is missing');
      this.chains[chain] = { ...n, api: c.api || n.api, rpc: c.rpc, token: c.token, confirmations: c.confirmations, decimals: NETWORKS[chain].decimals, hd: createHdWallet(c.xpub, n.encode) };
    }
    this.coins = Object.entries(COINS)
      .filter(([, c]) => this.chains[c.chain] && (!c.token || c.token[this.net]))
      .map(([code, c]) => ({ code, ...c, contract: c.token ? c.token[this.net] : null, decimals: c.decimals ?? NETWORKS[c.chain].decimals }));
    if (!this.coins.length) throw new Error('Self-hosted deposits: set at least one of BTC_XPUB, LTC_XPUB, DOGE_XPUB, ETH_XPUB (+ ETH_RPC_URL). See README.');
  }

  // Tells the wallet to hand out derivation indexes (one per player per chain).
  get allocatesIndex() { return true; }
  coin(code) { return this.coins.find((c) => c.code === code); }
  chainOf(code) { return this.coin(code)?.chain; }

  currencies() {
    return this.coins.map((c) => {
      const base = CURRENCIES.find((x) => x.code === c.code);
      const ch = this.chains[c.chain];
      return {
        code: c.code, name: base.name + (this.cfg.testnet ? ' (testnet)' : ''), network: base.network + (this.cfg.testnet && c.chain === 'eth' ? ' Sepolia' : ''),
        confirmations: ch.confirmations, explorerTx: ch.tx, explorerAddress: ch.addr,
      };
    });
  }

  deriveAddress(code, index) {
    const c = this.coin(code);
    if (!c) throw new Error(`${code} is not configured`);
    return this.chains[c.chain].hd.address(index);
  }

  async depositAddress({ code, index }) {
    const c = this.coin(code);
    if (!c) throw new Error(`${code} is not configured`);
    return { providerRef: `${code}:${index}`, address: this.chains[c.chain].hd.address(index), extraId: null, chain: c.chain, index };
  }

  // The first receive address of each chain, so you can check it matches your own wallet before going live.
  checkAddresses() {
    return Object.fromEntries(Object.entries(this.chains).map(([chain, c]) => [chain, c.hd.address(0)]));
  }

  async rates() {
    const want = this.coins.map((c) => c.code);
    const out = {};
    try {
      const r = await this.http('https://api.coinbase.com/v2/exchange-rates?currency=USD');
      for (const code of want) {
        const perUsd = Number(r?.data?.rates?.[CB_SYMBOL[code]]);
        if (perUsd > 0) out[code] = 1 / perUsd;
      }
    } catch (e) { console.warn('Coinbase price lookup failed:', e.message); }
    const missing = want.filter((c) => !out[c]);
    if (missing.length) {
      try {
        const ids = [...new Set(missing.map((c) => PRICE_IDS[c]))].join(',');
        const r = await this.http(`https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd`);
        for (const code of missing) if (Number(r?.[PRICE_IDS[code]]?.usd) > 0) out[code] = Number(r[PRICE_IDS[code]].usd);
      } catch (e) { console.warn('CoinGecko price lookup failed:', e.message); }
    }
    return out;
  }

  async estimateCrypto(code, usd) {
    const r = (await this.rates())[code];
    if (!(r > 0)) throw new Error(`No price for ${code}`);
    return (usd / r).toFixed(this.coin(code).decimals > 8 ? 8 : this.coin(code).decimals);
  }

  // Withdrawals are sent by hand from your own wallet.
  async sendPayout() { throw Object.assign(new Error('Self-hosted mode has no automatic payouts: send it from your wallet and mark it paid'), { notSent: true }); }
  parseDepositWebhook() { throw new Error('Self-hosted mode has no deposit webhooks'); }
  parsePayoutWebhook() { throw new Error('Self-hosted mode has no payout webhooks'); }
}

module.exports = { SelfHostedProvider, NETWORKS, COINS };
