// Blockchain watcher for self-hosted deposits. Every few seconds it looks for payments to our deposit addresses and
// reports each one to the wallet (wallet.applyChainEvent), which shows it as confirming and credits it once it has
// enough confirmations. Running it again is always safe: payments are keyed by transaction, so nothing is credited twice.
//
// Data sources (all read-only, none of them holds money):
//   esplora     - Bitcoin / Litecoin: mempool.space-style REST API (or your own electrs/esplora/mempool instance)
//   blockcypher - Dogecoin
//   evm         - Ethereum JSON-RPC (your own node or an RPC provider): native ETH by scanning blocks, USDT/USDC by
//                 Transfer logs
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const HOT_MINUTES = 120; // an address opened in the last 2 hours is checked every round

// "123456789" with 8 decimals -> "1.23456789". Exact, no floating point.
function units(value, decimals) {
  const v = BigInt(value);
  const base = 10n ** BigInt(decimals);
  const frac = (v % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return `${v / base}${frac ? '.' + frac : ''}`;
}
const hex = (n) => '0x' + n.toString(16);

function createChainWatcher({ db, wallet, provider, log = console }) {
  const http = provider.http;
  const cfg = provider.cfg;
  const status = {};
  let timer = null;
  let running = false;
  const lastRun = {};

  const getState = (k) => db.prepare('SELECT value FROM chain_state WHERE key = ?').get(k)?.value;
  const setState = (k, v) => db.prepare('INSERT INTO chain_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, String(v));

  // Addresses on a chain that are due for a check: recently opened, or with a payment still confirming, every
  // round; the rest a few at a time every idleCheckMinutes.
  function dueAddresses(chain) {
    const hot = db.prepare(`SELECT DISTINCT a.address FROM deposit_addresses a WHERE a.chain = ? AND (a.opened_at >= datetime('now', '-${HOT_MINUTES} minutes')
      OR EXISTS (SELECT 1 FROM deposits d WHERE d.address = a.address AND d.status = 'confirming'))`).all(chain).map((r) => r.address);
    const idle = db.prepare(`SELECT address FROM deposit_addresses WHERE chain = ? AND (checked_at IS NULL OR checked_at < datetime('now', ?))
      GROUP BY address ORDER BY MIN(COALESCE(checked_at, '')) LIMIT 25`).all(chain, `-${cfg.idleCheckMinutes} minutes`).map((r) => r.address);
    return [...new Set([...hot, ...idle])];
  }
  const touch = (address) => db.prepare("UPDATE deposit_addresses SET checked_at = datetime('now') WHERE address = ?").run(address);

  async function report(ev) {
    try { return await wallet.applyChainEvent(ev); } catch (e) {
      // 503 = no price yet: tried again next round. Anything else is logged and retried too.
      log.warn(`deposit ${ev.providerId}: ${e.message}`);
      return null;
    }
  }

  // ------------------------------------------------------------ Bitcoin / Litecoin (Esplora API)
  async function scanEsplora(chain, c) {
    const coin = provider.coins.find((x) => x.chain === chain);
    const tip = Number(await http(`${c.api}/blocks/tip/height`));
    for (const address of dueAddresses(chain)) {
      const txs = await http(`${c.api}/address/${address}/txs`);
      for (const tx of txs || []) {
        const confs = tx.status?.confirmed ? Math.max(0, tip - tx.status.block_height + 1) : 0;
        (tx.vout || []).forEach((o, i) => {
          if (o.scriptpubkey_address !== address || !(o.value > 0)) return;
          pending.push({ currency: coin.code, chain, address, providerId: `${coin.code}:${tx.txid}:${i}`, txHash: tx.txid, cryptoPaid: units(o.value, 8), confirmations: confs, need: c.confirmations, blockHeight: tx.status?.block_height ?? null });
        });
      }
      touch(address);
    }
  }

  // ------------------------------------------------------------ Dogecoin (BlockCypher API)
  async function scanBlockcypher(chain, c) {
    const coin = provider.coins.find((x) => x.chain === chain);
    const tok = c.token ? `&token=${encodeURIComponent(c.token)}` : '';
    for (const address of dueAddresses(chain)) {
      const r = await http(`${c.api}/addrs/${address}/full?limit=50${tok}`);
      for (const tx of r?.txs || []) {
        (tx.outputs || []).forEach((o, i) => {
          if (!(o.addresses || []).includes(address) || !(o.value > 0)) return;
          pending.push({ currency: coin.code, chain, address, providerId: `${coin.code}:${tx.hash}:${i}`, txHash: tx.hash, cryptoPaid: units(o.value, 8), confirmations: Math.max(0, tx.confirmations || 0), need: c.confirmations, blockHeight: tx.block_height > 0 ? tx.block_height : null });
        });
      }
      touch(address);
    }
  }

  // ------------------------------------------------------------ Ethereum + ERC-20 (JSON-RPC)
  let rpcId = 0;
  const rpc = async (c, method, params) => {
    const r = await http(c.rpc, { method: 'POST', body: { jsonrpc: '2.0', id: ++rpcId, method, params } });
    if (r?.error) throw new Error(`${method}: ${r.error.message || JSON.stringify(r.error)}`);
    return r?.result;
  };
  async function scanEvm(chain, c) {
    const addrs = new Map(db.prepare('SELECT DISTINCT address FROM deposit_addresses WHERE chain = ?').all(chain).map((r) => [r.address.toLowerCase(), r.address]));
    const head = Number(BigInt(await rpc(c, 'eth_blockNumber', [])));
    const key = `${chain}:cursor`;
    let from = Number(getState(key) ?? head - 5) + 1;
    if (head - from > 5000) from = head - 5000; // after a long outage, don't try to read the whole chain
    const to = Math.min(head, from + 29);
    const coins = provider.coins.filter((x) => x.chain === chain);
    const ethCoin = coins.find((x) => !x.contract);
    if (addrs.size && from <= to) {
      // Native ETH sent straight to a deposit address. (ETH sent from inside a contract, e.g. some exchange
      // withdrawals, doesn't appear as a transaction: see README.)
      if (ethCoin) {
        for (let n = from; n <= to; n++) {
          const b = await rpc(c, 'eth_getBlockByNumber', [hex(n), true]);
          for (const tx of b?.transactions || []) {
            const address = tx.to && addrs.get(tx.to.toLowerCase());
            if (!address || BigInt(tx.value) === 0n) continue;
            pending.push({ currency: ethCoin.code, chain, address, providerId: `${ethCoin.code}:${tx.hash}:native`, txHash: tx.hash, cryptoPaid: units(tx.value, 18), confirmations: head - n + 1, need: c.confirmations, blockHeight: n });
          }
        }
      }
      // USDT / USDC Transfer events to deposit addresses
      const tokens = coins.filter((x) => x.contract);
      const padded = [...addrs.keys()].map((a) => '0x' + a.slice(2).padStart(64, '0'));
      for (let i = 0; tokens.length && i < padded.length; i += 500) {
        const logs = await rpc(c, 'eth_getLogs', [{ fromBlock: hex(from), toBlock: hex(to), address: tokens.map((t) => t.contract), topics: [TRANSFER_TOPIC, null, padded.slice(i, i + 500)] }]);
        for (const l of logs || []) {
          const t = tokens.find((x) => x.contract.toLowerCase() === l.address.toLowerCase());
          const address = addrs.get('0x' + l.topics[2].slice(26).toLowerCase());
          if (!t || !address || l.removed) continue;
          const n = Number(BigInt(l.blockNumber));
          pending.push({ currency: t.code, chain, address, providerId: `${t.code}:${l.transactionHash}:${Number(BigInt(l.logIndex))}`, txHash: l.transactionHash, cryptoPaid: units(BigInt(l.data), t.decimals), confirmations: head - n + 1, need: c.confirmations, blockHeight: n });
        }
      }
    }
    if (from <= to) setState(key, to);
    // Payments already seen: update confirmations, and before crediting make sure the transaction is still in the
    // chain (a reorg can drop it) and succeeded.
    const open = db.prepare(`SELECT d.provider_id, d.currency, d.address, d.tx_hash, d.crypto_paid, d.block_height FROM deposits d
      JOIN deposit_addresses a ON a.address = d.address AND a.currency = d.currency WHERE a.chain = ? AND d.status = 'confirming' AND d.kind = 'address'`).all(chain);
    for (const d of open) {
      let confs = d.block_height ? head - d.block_height + 1 : 0;
      let blockHeight = d.block_height;
      // Enough confirmations, or dropped by a reorg earlier (it may be back in another block): ask for the receipt.
      if (confs >= c.confirmations || !d.block_height) {
        const rc = await rpc(c, 'eth_getTransactionReceipt', [d.tx_hash]);
        if (!rc || rc.status !== '0x1') { confs = 0; blockHeight = null; } else { blockHeight = Number(BigInt(rc.blockNumber)); confs = head - blockHeight + 1; }
      }
      pending.push({ currency: d.currency, chain, address: d.address, providerId: d.provider_id, txHash: d.tx_hash, cryptoPaid: d.crypto_paid, confirmations: confs, need: c.confirmations, blockHeight });
    }
  }

  const SCANNERS = { esplora: scanEsplora, blockcypher: scanBlockcypher, evm: scanEvm };
  // BlockCypher's free tier is small, so Dogecoin is checked less often.
  const MIN_INTERVAL = { esplora: 0, evm: 0, blockcypher: 60_000 };
  let pending = [];

  async function runOnce() {
    if (running) return status;
    running = true;
    try {
      for (const [chain, c] of Object.entries(provider.chains)) {
        if (Date.now() - (lastRun[chain] || 0) < MIN_INTERVAL[c.backend]) continue;
        lastRun[chain] = Date.now();
        pending = [];
        const s = (status[chain] ||= {});
        try {
          await SCANNERS[c.backend](chain, c);
          s.lastOk = new Date().toISOString();
          s.error = null;
        } catch (e) {
          s.error = e.message;
          log.warn(`chain watcher ${chain}: ${e.message}`);
        }
        // Report what was found even if the scan stopped half way.
        for (const ev of pending) await report(ev);
        s.lastRun = new Date().toISOString();
      }
      try { wallet.dropStaleDeposits(); } catch (e) { log.warn(`drop stale deposits: ${e.message}`); }
    } finally { running = false; }
    return status;
  }

  return {
    runOnce,
    start() {
      if (timer) return;
      const tick = () => runOnce().catch((e) => log.error('chain watcher', e)).finally(() => { timer = setTimeout(tick, cfg.pollSeconds * 1000); timer.unref?.(); });
      timer = setTimeout(tick, 1000);
      timer.unref?.();
    },
    stop() { clearTimeout(timer); timer = null; },
    status: () => Object.entries(provider.chains).map(([chain, c]) => ({
      chain, network: provider.net, backend: c.backend, source: c.backend === 'evm' ? c.rpc.replace(/\/\/([^/]*@)?([^/]+).*/, '//$2/…') : c.api,
      confirmations: c.confirmations, checkAddress: c.hd.address(0),
      addresses: db.prepare('SELECT COUNT(DISTINCT address) AS n FROM deposit_addresses WHERE chain = ?').get(chain).n,
      ...(status[chain] || {}),
    })),
  };
}

module.exports = { createChainWatcher, units };
