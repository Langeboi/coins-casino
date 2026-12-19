// Wallet (deposit to a permanent address, withdraw, history) and the admin payments queue.
// Loaded before app.js; uses its helpers ($, esc, coins, api, toast, guard, state, refreshMe, needLogin) at call time.

const COIN_STYLE = {
  BTC: ['#f7931a', '₿'], ETH: ['#627eea', 'Ξ'], USDT: ['#26a17b', '₮'], 'USDT-ERC20': ['#26a17b', '₮'], USDC: ['#2775ca', '$'],
  LTC: ['#345d9d', 'Ł'], SOL: ['#9945ff', 'S'], TRX: ['#ff060a', 'T'], DOGE: ['#c2a633', 'Ð'],
};
const coinIcon = (code, size = 34) => {
  const [bg, ch] = COIN_STYLE[code] || ['#555', code[0]];
  return `<span class="coin-ic" style="--c:${bg};width:${size}px;height:${size}px;font-size:${Math.round(size * 0.48)}px">${ch}</span>`;
};
const curOf = (code) => state.cfg.currencies.find((c) => c.code === code) || { code, name: code, network: '', confirmations: 1 };
// Coins per USD (1 USD = 12 Coins). Exchange rates from the server are USD per unit of crypto.
const perUsd = () => state.cfg.coinsPerUsd || 1;
const fmtCrypto = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return '';
  return n >= 1000 ? n.toLocaleString(undefined, { maximumFractionDigits: 2 }) : String(parseFloat(n.toFixed(8)));
};
// ---- Player's own currency (EUR, DKK, ...): display only, balances stay in Coins.
let fxCache = null;
async function loadFx() {
  if (fxCache && Date.now() - fxCache.got < 5 * 60_000) return fxCache.t;
  const t = await api('/api/fx');
  fxCache = { t, got: Date.now() };
  return t;
}
const fiatOf = (fx, code) => fx.currencies.find((c) => c.code === code) || fx.currencies[0];
const myFiat = (fx) => fiatOf(fx, state.me?.displayCurrency || 'USD');
const fmtFiat = (amount, f, whole = false) => {
  const d = whole && Number.isInteger(amount) ? 0 : f.decimals;
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: f.code, minimumFractionDigits: d, maximumFractionDigits: d }).format(amount); } catch { return `${f.symbol} ${Number(amount).toFixed(f.decimals)}`; }
};
// Coins per 1 unit of the player's currency.
const coinsPerFiat = (f) => perUsd() / f.perUsd;
// A round amount near `usd` in currency f: 20 USD -> 20 EUR, 150 DKK, 200 SEK, 3,000 JPY.
const niceAmount = (usd, f) => {
  const x = usd * f.perUsd, m = 10 ** Math.floor(Math.log10(x));
  return [1, 1.5, 2, 2.5, 3, 5, 7.5, 10].map((k) => k * m).reduce((a, b) => (Math.abs(b - x) < Math.abs(a - x) ? b : a));
};
const fiatOptions = (fx, sel) => fx.currencies.map((c) => `<option value="${esc(c.code)}" ${c.code === sel ? 'selected' : ''}>${esc(c.code)} · ${esc(c.name)}</option>`).join('');
async function saveFiat(code) {
  state.me.displayCurrency = code;
  await api('/api/profile/currency', { method: 'POST', body: { currency: code } });
}
const fmtWhen = (s) => (s ? String(s).slice(0, 16).replace('T', ' ') : '');
const shortHash = (h) => (h && h.length > 20 ? `${h.slice(0, 10)}…${h.slice(-8)}` : h || '');
const txLink = (code, hash) => (hash ? (curOf(code).explorerTx && /^[A-Za-z0-9]+$/.test(hash.replace(/^0x/, ''))
  ? `<a class="link mono" target="_blank" rel="noopener noreferrer" href="${esc(curOf(code).explorerTx + hash)}">${esc(shortHash(hash))} ↗</a>` : `<span class="mono">${esc(shortHash(hash))}</span>`) : '<span class="muted">–</span>');
const addrLink = (code, a) => (curOf(code).explorerAddress
  ? `<a class="mono link" target="_blank" rel="noopener noreferrer" href="${esc(curOf(code).explorerAddress + a)}">${esc(a)}</a>` : `<span class="mono">${esc(a)}</span>`);
const STATUS_LABEL = {
  confirming: 'Confirming', credited: 'Credited', held: 'On hold', returned: 'Returned', waiting: 'Waiting for payment', expired: 'Expired', failed: 'Failed', partially_paid: 'Partly paid', dropped: 'Dropped',
  pending_review: 'Waiting for review', processing: 'Sending', review: 'Being checked', sent: 'Paid', rejected: 'Rejected', cancelled: 'Cancelled',
};
const walletPill = (s) => `<span class="pill pill-${esc(s)}">${esc(STATUS_LABEL[s] || s)}</span>`;
async function copyText(text, btn) {
  try { await navigator.clipboard.writeText(text); } catch {
    const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove();
  }
  if (btn) { const old = btn.textContent; btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = old; }, 1200); }
}

// ------------------------------------------------------------------ Player wallet
const WALLET_TABS = [['deposit', 'Deposit'], ['withdraw', 'Withdraw'], ['history', 'History']];
let walletPoll = null;

async function viewWallet(v, sub) {
  if (needLogin()) return;
  clearInterval(walletPoll);
  const tab = WALLET_TABS.some(([k]) => k === sub) ? sub : 'deposit';
  const fx = await loadFx().catch(() => null);
  const rateLine = () => (fx && myFiat(fx).code !== 'USD' ? `1 ${myFiat(fx).code} ≈ ${coins(Math.round(coinsPerFiat(myFiat(fx)) * 100))} Coins (1 USD ≈ ${perUsd()} Coins)` : `1 USD ≈ ${perUsd()} Coins`);
  v.innerHTML = `<div class="wallet">
    <div class="wallet-head"><div><h1>Wallet</h1><div class="muted"><span id="wrate">${rateLine()}</span>. Deposits are credited automatically; withdrawals are checked by hand.</div></div>
      <div class="wallet-bal"><span class="muted small">Balance</span><b><span class="c">◎</span> ${coins(state.me.balance)}</b></div></div>
    <nav class="subtabs">${WALLET_TABS.map(([k, label]) => `<a href="#/wallet/${k}" class="${k === tab ? 'active' : ''}">${label}</a>`).join('')}</nav>
    <div id="wtab"></div></div>`;
  const el = $('#wtab');
  const ctx = { fx, onFiat: () => { $('#wrate').textContent = rateLine(); } };
  if (tab === 'deposit') return walletDeposit(el, v, ctx);
  if (tab === 'withdraw') return walletWithdraw(el, v, ctx);
  return walletHistory(el);
}
// Stop polling when the player leaves the wallet.
addEventListener('hashchange', () => { if (!location.hash.startsWith('#/wallet')) clearInterval(walletPoll); });

async function walletDeposit(el, v, { fx, onFiat } = {}) {
  const [w, b] = await Promise.all([api('/api/wallet'), api('/api/bonus')]);
  const pick = localStorage.getItem('depositCoin');
  let code = state.cfg.currencies.some((c) => c.code === pick) ? pick : state.cfg.currencies[0].code;
  el.innerHTML = `<div class="dep-grid">
      <div class="card coin-list"><h2>Choose a coin</h2>${state.cfg.currencies.map((c) => `
        <button class="coin-btn" data-coin="${esc(c.code)}">${coinIcon(c.code)}<span><b>${esc(c.code.replace('-ERC20', ''))}</b><span class="muted small">${esc(c.name)} · ${esc(c.network)}</span></span></button>`).join('')}</div>
      <div class="card" id="addrbox"><p class="muted">Loading address…</p></div>
    </div>
    ${b.welcome === 'eligible' && b.next ? `<div class="card welcome-strip">🎁 Your ${['first', 'second', 'third'][b.next.deposit - 1] || 'next'} deposit gets a <b>${b.next.matchPercent}% bonus</b> up to ${coins(b.next.maxBonus)} Coins (min. ${coins(b.next.minDeposit)} Coins, ${b.next.wagerMultiplier}x wagering). <a class="link" href="#/bonuses">Details</a></div>` : ''}
    <p class="muted small" style="margin:0 2px">Deposits must be wagered ${state.cfg.depositWagering.multiplier}x before withdrawal; withdrawing earlier keeps a ${state.cfg.depositWagering.earlyWithdrawalFeePercent}% fee on the un-wagered part. <a class="link" href="#/bonuses">How it works</a></p>
    <div class="card"><div class="card-head"><h2>Recent deposits</h2><a class="link small" href="#/wallet/history">All history</a></div><div id="deplist"></div></div>`;
  const renderList = (deps) => { $('#deplist').innerHTML = depositRows(deps.slice(0, 8)); };
  renderList(w.deposits);

  const show = guard(async () => {
    el.querySelectorAll('.coin-btn').forEach((x) => x.classList.toggle('active', x.dataset.coin === code));
    localStorage.setItem('depositCoin', code);
    const box = $('#addrbox');
    box.innerHTML = '<p class="muted">Loading address…</p>';
    let a;
    try { a = await api(`/api/wallet/address/${encodeURIComponent(code)}`); } catch (e) { box.innerHTML = `<h2>Deposit</h2><p class="lose">${esc(e.message)}</p>`; return; }
    const c = curOf(code);
    const lim = a.limits.length ? a.limits.reduce((m, l) => (l.remaining < m.remaining ? l : m)) : null;
    box.innerHTML = `
      <div class="addr-head">${coinIcon(code, 40)}<div><h2 style="margin:0">Deposit ${esc(c.name)}</h2><div class="muted small">${esc(c.network)} network</div></div></div>
      <div class="addr-body">
        <div class="qr">${a.qrSvg}</div>
        <div class="addr-main">
          <label>Your personal ${esc(code.replace('-ERC20', ''))} deposit address</label>
          <div class="addr-row"><span class="mono" id="addrtxt">${esc(a.address)}</span><button class="btn-primary" id="copyaddr">Copy</button></div>
          ${a.extraId ? `<label style="margin-top:8px">Memo / tag (required)</label><div class="addr-row"><span class="mono">${esc(a.extraId)}</span><button id="copymemo">Copy</button></div>` : ''}
          <div class="warn-box">Only send <b>${esc(code.replace('-ERC20', ''))}</b> on the <b>${esc(c.network)}</b> network to this address. Other coins or networks will be lost.</div>
          <dl class="dep-facts">
            <div><dt>Rate</dt><dd>${a.rateUsd ? `1 ${esc(code.replace('-ERC20', ''))} ≈ ${coins(Math.round(a.rateUsd * perUsd() * 100))} Coins<span class="muted fx-alt" data-fx-usd="${a.rateUsd}"></span>` : 'Updating…'}</dd></div>
            <div><dt>Credited after</dt><dd>${a.confirmations} confirmation${a.confirmations === 1 ? '' : 's'}</dd></div>
            <div><dt>Minimum</dt><dd>${coins(a.minCoins)} Coins<span class="muted fx-alt" data-fx-usd="${a.minCoins / 100 / perUsd()}"></span></dd></div>
            ${lim ? `<div><dt>Your ${esc(lim.period)} limit left</dt><dd>${coins(lim.remaining)} Coins</dd></div>` : ''}
          </dl>
          ${a.rateUsd ? `<div class="fx-calc">
            <div class="fx-head"><b>How much to send</b>${fx ? `<label class="fx-pick"><span>Your currency</span><select id="fxcur">${fiatOptions(fx, myFiat(fx).code)}</select></label>` : ''}</div>
            ${fx ? '<div class="fx-chips" id="fxchips"></div>' : ''}
            <div class="calc-row">
              ${fx ? `<label><span>You pay (<span id="fxcode"></span>)</span><input id="calc-fiat" type="number" min="0" step="any" placeholder="0.00"></label><span class="calc-eq">=</span>` : ''}
              <label>You send (${esc(code.replace('-ERC20', ''))})<input id="calc-crypto" type="number" min="0" step="any" placeholder="0.00"></label><span class="calc-eq">≈</span>
              <label>You get (Coins)<input id="calc-coins" type="number" min="0" step="any" placeholder="0.00"></label></div>
            ${fx ? `<div class="muted small" id="fxnote"></div>` : ''}
          </div>` : ''}
          <p class="muted small" style="margin:10px 0 0">This address is yours and doesn't change: you can use it again any time. Payments show up here within about a minute of being sent, and the Coins value is set at the rate when the payment confirms.</p>
          ${state.cfg.mode === 'play' && state.me.isAdmin ? `<div class="sim-box"><span class="small"><b>Admin test tool (play mode):</b> pretend a payment arrives</span><div class="row"><input id="simcoins" type="number" value="${100 * perUsd()}" min="1" style="width:110px"><button class="btn-green" id="simgo">Simulate ${esc(code.replace('-ERC20', ''))} payment</button></div></div>` : ''}
        </div>
      </div>`;
    $('#copyaddr').addEventListener('click', (e) => copyText(a.address, e.target));
    if ($('#copymemo')) $('#copymemo').addEventListener('click', (e) => copyText(a.extraId, e.target));
    if (a.rateUsd) {
      const cc = $('#calc-crypto'), co = $('#calc-coins'), cf = $('#calc-fiat');
      const sym = code.replace('-ERC20', '');
      const cryptoStr = (usd) => (usd / a.rateUsd).toFixed(8).replace(/\.?0+$/, '');
      // Everything goes through USD: fiat -> USD -> crypto and Coins.
      const fill = (usd, from) => {
        if (from !== 'crypto') cc.value = usd === null ? '' : cryptoStr(usd);
        if (from !== 'coins') co.value = usd === null ? '' : (usd * perUsd()).toFixed(2);
        if (cf && from !== 'fiat') cf.value = usd === null ? '' : (usd * myFiat(fx).perUsd).toFixed(myFiat(fx).decimals);
      };
      cc.addEventListener('input', () => fill(cc.value ? Number(cc.value) * a.rateUsd : null, 'crypto'));
      co.addEventListener('input', () => fill(co.value ? Number(co.value) / perUsd() : null, 'coins'));
      if (cf) {
        cf.addEventListener('input', () => fill(cf.value ? Number(cf.value) / myFiat(fx).perUsd : null, 'fiat'));
        const paintFiat = () => {
          const f = myFiat(fx);
          $('#fxcode').textContent = f.code;
          box.querySelectorAll('[data-fx-usd]').forEach((x) => { x.textContent = ` · ${fmtFiat(Number(x.dataset.fxUsd) * f.perUsd, f)}`; });
          $('#fxchips').innerHTML = [20, 50, 100, 250, 500].map((usd) => {
            const amt = niceAmount(usd, f), u = amt / f.perUsd;
            return `<button type="button" class="fx-chip" data-fxamt="${amt}"><b>${esc(fmtFiat(amt, f, true))}</b><span>${esc(String(Number((u / a.rateUsd).toPrecision(4))))} ${esc(sym)}</span><span class="c">◎ ${coins(Math.round(u * perUsd() * 100))}</span></button>`;
          }).join('');
          $('#fxchips').querySelectorAll('[data-fxamt]').forEach((b) => b.addEventListener('click', () => { cf.value = b.dataset.fxamt; fill(Number(b.dataset.fxamt) / f.perUsd, 'fiat'); }));
          $('#fxnote').textContent = `1 ${f.code} ≈ ${coins(Math.round(coinsPerFiat(f) * 100))} Coins · ${fx.live ? `exchange rate from ${fmtWhen(fx.updatedAt)} UTC` : 'approximate exchange rate (live rates unavailable)'}. You're credited in Coins at the ${sym} price when the payment confirms.`;
          if (co.value) fill(Number(co.value) / perUsd(), 'coins');
        };
        $('#fxcur').addEventListener('change', guard(async (e) => { await saveFiat(e.target.value); paintFiat(); if (onFiat) onFiat(); }));
        paintFiat();
      }
    }
    const sim = $('#simgo');
    if (sim) sim.addEventListener('click', guard(async () => {
      await api('/api/dev/simulate-address-deposit', { method: 'POST', body: { currency: code, coins: $('#simcoins').value } });
      toast('Payment seen on chain. It will be credited once confirmed.');
      await poll();
    }));
  });
  // Live updates while something is confirming.
  const poll = async () => {
    const before = state.me.balance;
    const ww = await api('/api/wallet');
    if (!$('#deplist')) return;
    renderList(ww.deposits);
    await refreshMe();
    if (state.me.balance !== before) { const bal = document.querySelector('.wallet-bal b'); if (bal) bal.innerHTML = `<span class="c">◎</span> ${coins(state.me.balance)}`; }
  };
  clearInterval(walletPoll);
  walletPoll = setInterval(() => { if ($('#deplist')) poll().catch(() => {}); else clearInterval(walletPoll); }, 4000);
  el.querySelectorAll('.coin-btn').forEach((x) => x.addEventListener('click', () => { code = x.dataset.coin; show(); }));
  show();
}

function depositRows(deps) {
  if (!deps.length) return '<p class="muted">No deposits yet. Send crypto to your address above and it shows up here within a minute or two.</p>';
  return `<div class="tscroll"><table class="list wallet-table"><tr><th>Date (UTC)</th><th>Coin</th><th>Amount</th><th>Coins</th><th>Status</th><th>Transaction</th></tr>
    ${deps.map((d) => {
      const need = curOf(d.currency).confirmations;
      const conf = d.status === 'confirming' ? `<div class="conf"><div class="progress"><span style="width:${Math.min(100, Math.round(((d.confirmations || 0) / need) * 100))}%"></span></div><span class="small muted">${d.confirmations ?? 0}/${need} confirmations</span></div>` : '';
      const amt = d.crypto_paid || d.crypto_amount;
      const c = d.status === 'credited' ? d.coins_credited : d.coins_requested;
      return `<tr><td>${esc(fmtWhen(d.created_at))}</td><td><span class="coin-cell">${coinIcon(d.currency, 20)} ${esc(d.currency)}</span></td>
        <td class="mono">${amt ? esc(fmtCrypto(amt)) : '–'}</td><td>${c ? `<b class="${d.status === 'credited' ? 'pos' : ''}">${d.status === 'credited' ? '+' : '≈ '}${coins(c)}</b>` : '<span class="muted">–</span>'}</td>
        <td>${walletPill(d.status)}${conf}${d.status === 'held' ? '<div class="small muted">Waiting for our team</div>' : d.status === 'dropped' ? '<div class="small muted">Never confirmed by the network</div>' : ''}</td><td>${txLink(d.currency, d.tx_hash)}</td></tr>`;
    }).join('')}</table></div>`;
}

async function walletWithdraw(el, v, { fx } = {}) {
  const [w, b, wg] = await Promise.all([api('/api/wallet'), api('/api/bonus'), api('/api/wagering')]);
  const dep = wg.deposit;
  state.me.bonus = wg.bonus; state.me.wagering = wg.deposit;
  const kycOk = state.me.kycStatus === 'approved' || !state.cfg.kycRequired;
  const ready = kycOk && !b.active;
  const pending = w.withdrawals.filter((x) => ['pending_review', 'processing', 'review'].includes(x.status));
  const rates = await api('/api/wallet/rates').catch(() => ({}));
  const minC = state.cfg.withdrawals.minCoins / 100;
  el.innerHTML = `<div class="dep-grid wd-grid">
    <div class="card">
      <h2>Withdraw</h2>
      <div class="req-list">
        <div class="${kycOk ? 'ok' : 'todo'}">${kycOk ? '✓' : '○'} Identity verified ${kycOk ? '' : '· <a class="link" href="#/profile/verification">Verify now</a>'}</div>
        <div class="${b.active ? 'todo' : 'ok'}">${b.active ? '○' : '✓'} No bonus wagering left ${b.active ? `· ${coins(b.active.wagered)} / ${coins(b.active.wagerRequired)} wagered · <a class="link" href="#/bonuses">Finish or forfeit</a>` : ''}</div>
        <div class="${dep.remaining > 0 ? 'warnrow' : 'ok'}">${dep.remaining > 0 ? '!' : '✓'} Deposits wagered ${dep.multiplier}x ${dep.remaining > 0 ? `· ◎ ${coins(dep.remaining)} left · a ${dep.feePercent}% fee applies to un-wagered deposit money` : ''}</div>
      </div>
      ${b.active || dep.remaining > 0 ? `<div class="wd-wager" data-wagering="full"></div>` : ''}
      <div style="display:grid;gap:12px;margin-top:14px">
        <label>Coin<select id="wcur">${state.cfg.currencies.map((c) => `<option value="${esc(c.code)}">${esc(c.code.replace('-ERC20', ''))} · ${esc(c.name)} (${esc(c.network)})</option>`).join('')}</select></label>
        <label>Amount (Coins)<div class="amount-tools"><input id="wcoins" type="number" min="${minC}" step="0.01" placeholder="Min ${minC}" style="flex:1"><button id="wmax" type="button">Max</button></div></label>
        <div class="muted small" id="west">&nbsp;</div>
        <div class="fee-box hidden" id="wfee"></div>
        <label><span>Your <span id="wnet"></span> address</span><input id="waddr" autocomplete="off" spellcheck="false" placeholder="Paste your wallet address"></label>
        <button class="btn-primary" id="wgo" ${ready ? '' : 'disabled'}>Request withdrawal</button>
      </div>
    </div>
    <div class="card how">
      <h2>How withdrawals work</h2>
      <ol>
        <li>You request a withdrawal. The Coins leave your balance and are held for it.</li>
        <li>Our team checks it by hand, usually within 24 hours.</li>
        <li>We send the crypto and you see the transaction here.</li>
      </ol>
      <p class="muted small">Changed your mind? You can cancel while it's waiting for review and the Coins come straight back. If we can't approve it, they come back too, with the reason.</p>
      <p class="muted small">The crypto amount is worked out at the rate when it's sent. Network fees are covered by us.</p>
    </div></div>
    <div class="card"><h2>Pending withdrawals</h2>${pending.length ? withdrawalRows(pending, true) : '<p class="muted">Nothing pending.</p>'}</div>`;
  const est = () => {
    const code = $('#wcur').value, c = curOf(code), r = rates[code], n = Number($('#wcoins').value);
    $('#wnet').textContent = `${code.replace('-ERC20', '')} (${c.network})`;
    const f = fx && myFiat(fx);
    $('#west').innerHTML = r && n > 0 ? `You get about <b>${esc(fmtCrypto(n / perUsd() / r))} ${esc(code.replace('-ERC20', ''))}</b>${f ? ` (≈ ${esc(fmtFiat((n / perUsd()) * f.perUsd, f))})` : ''} at today's rate` : '&nbsp;';
  };
  // Early-withdrawal fee: quoted live as the amount changes, and the button turns into an explicit confirm.
  let quote = null, qSeq = 0;
  const showFee = async () => {
    const n = Number($('#wcoins').value), seq = ++qSeq, box = $('#wfee');
    quote = null;
    $('#wgo').textContent = 'Request withdrawal';
    if (!(n > 0) || !(dep.remaining > 0) || b.active) { box.classList.add('hidden'); return; }
    const q = await api(`/api/wallet/withdraw-quote?coins=${encodeURIComponent(n)}`).catch(() => null);
    if (seq !== qSeq) return;
    quote = q;
    if (!q || !q.fee) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    box.innerHTML = `<div class="fee-row"><span>Withdrawal</span><b>◎ ${coins(q.coins)}</b></div>
      <div class="fee-row fee"><span>${q.feePercent}% fee on ◎ ${coins(q.unwageredPart)} not wagered ${dep.multiplier}x</span><b>− ◎ ${coins(q.fee)}</b></div>
      <div class="fee-row total"><span>You receive</span><b>◎ ${coins(q.receive)}</b></div>
      <div class="muted small">Wager ◎ ${coins(dep.remaining)} more first to withdraw without a fee.</div>`;
    $('#wgo').textContent = `Withdraw and pay ◎ ${coins(q.fee)} fee`;
  };
  const onAmount = () => { est(); clearTimeout(showFee.t); showFee.t = setTimeout(showFee, 250); };
  $('#wcur').addEventListener('change', est); $('#wcoins').addEventListener('input', onAmount); est();
  $('#wmax').addEventListener('click', () => { $('#wcoins').value = (Math.min(state.me.balance, state.cfg.withdrawals.maxCoins) / 100).toFixed(2); onAmount(); });
  $('#wgo').addEventListener('click', guard(async () => {
    const body = { currency: $('#wcur').value, coins: $('#wcoins').value, address: $('#waddr').value };
    if (quote && quote.fee) body.acceptFee = quote.fee;
    try {
      await api('/api/wallet/withdraw', { method: 'POST', body });
    } catch (e) {
      // The fee changed (a bet settled in another tab): show the new one and let the player confirm again.
      if (e.data?.feeQuote) { await showFee(); throw new Error('The fee was updated. Check it and confirm again.'); }
      throw e;
    }
    toast(body.acceptFee ? `Withdrawal requested. ◎ ${coins(body.acceptFee)} fee kept for un-wagered deposits.` : 'Withdrawal requested. We will review it shortly.');
    await refreshMe(); viewWallet(v, 'withdraw');
  }));
  paintWagering();
  wireCancel(el, v);
}

function wireCancel(el, v) {
  el.querySelectorAll('[data-wcancel]').forEach((x) => x.addEventListener('click', guard(async () => {
    await api(`/api/wallet/withdrawals/${x.dataset.wcancel}/cancel`, { method: 'POST' });
    toast('Withdrawal cancelled. The Coins are back in your balance.');
    await refreshMe(); viewWallet(v, location.hash.includes('history') ? 'history' : 'withdraw');
  })));
}

function withdrawalRows(rows, cancel) {
  if (!rows.length) return '<p class="muted">No withdrawals yet.</p>';
  return `<div class="tscroll"><table class="list wallet-table"><tr><th>Date (UTC)</th><th>Coin</th><th>Coins</th><th>To</th><th>Status</th><th>Transaction</th>${cancel ? '<th></th>' : ''}</tr>
    ${rows.map((w) => `<tr><td>${esc(fmtWhen(w.created_at))}</td><td><span class="coin-cell">${coinIcon(w.currency, 20)} ${esc(w.currency)}</span></td>
      <td><b>${coins(w.coins)}</b>${w.fee ? `<div class="small" style="color:var(--accent)">− ${coins(w.fee)} fee · you get ${coins(w.coins - w.fee)}</div>` : ''}${w.crypto_amount ? `<div class="small muted">${esc(fmtCrypto(w.crypto_amount))}</div>` : ''}</td>
      <td class="mono small">${esc(shortHash(w.address))}</td>
      <td>${walletPill(w.status)}${w.note ? `<div class="small muted">${esc(w.note)}</div>` : ''}</td><td>${txLink(w.currency, w.tx_hash)}</td>
      ${cancel ? `<td>${w.status === 'pending_review' ? `<button class="btn-ghost small" data-wcancel="${w.id}">Cancel</button>` : ''}</td>` : ''}</tr>`).join('')}</table></div>`;
}

async function walletHistory(el) {
  const w = await api('/api/wallet');
  const TYPE = { deposit: 'Deposit', withdrawal: 'Withdrawal', withdrawal_refund: 'Withdrawal returned', withdrawal_fee: 'Early withdrawal fee', bonus: 'Bonus', bonus_forfeit: 'Bonus forfeited', admin_adjustment: 'Adjustment', bet: 'Bet', win: 'Win', tip_sent: 'Tip sent', tip_received: 'Tip received', reward: 'Reward', rain_sent: 'Rain sent', rain_received: 'Rain caught', rain_refund: 'Rain returned', rate_change: 'Coin rate change' };
  el.innerHTML = `<div class="card"><h2>Deposits</h2>${depositRows(w.deposits)}</div>
    <div class="card"><h2>Withdrawals</h2>${withdrawalRows(w.withdrawals, true)}</div>
    <div class="card"><h2>Transactions</h2>${w.transactions.length ? `<div class="tscroll"><table class="list wallet-table"><tr><th>Date (UTC)</th><th>Type</th><th>Coins</th><th>Balance</th><th>Blockchain</th></tr>
      ${w.transactions.map((t) => `<tr><td>${esc(fmtWhen(t.created_at))}</td><td>${t.currency ? `<span class="coin-cell">${coinIcon(t.currency, 18)} ${esc(TYPE[t.type] || t.type)}</span>` : esc(TYPE[t.type] || t.type)}${t.counterpart ? ` <span class="muted">${t.type === 'tip_sent' ? 'to' : 'from'} ${esc(t.counterpart)}</span>` : ''}</td>
        <td class="${t.amount >= 0 ? 'pos' : 'neg'}">${t.amount >= 0 ? '+' : ''}${coins(t.amount)}${t.cryptoAmount ? `<div class="small muted">${esc(fmtCrypto(t.cryptoAmount))} ${esc(t.currency.replace('-ERC20', ''))}</div>` : ''}</td>
        <td>${coins(t.balance_after)}</td><td>${t.currency ? txLink(t.currency, t.txHash) : '<span class="muted">–</span>'}</td></tr>`).join('')}</table></div>` : '<p class="muted">Nothing yet.</p>'}</div>`;
  wireCancel(el, $('#view'));
}

// ------------------------------------------------------------------ Deposit notifications (every page)
// Polls for deposit changes while logged in: a toast when a payment is first seen on chain, and a pop-up when it
// is credited.
const depositSeen = new Set(JSON.parse(sessionStorage.getItem('depositSeen') || '[]'));
let depositSince = null;
async function checkDeposits() {
  if (!state.me || document.hidden) return;
  const r = await api(`/api/wallet/updates${depositSince ? `?since=${encodeURIComponent(depositSince)}` : ''}`);
  const first = depositSince === null;
  depositSince = r.serverTime;
  if (first) return; // only what happens from now on
  let credited = false;
  for (const d of r.deposits) {
    const key = `${d.id}:${d.status}`;
    if (depositSeen.has(key)) continue;
    depositSeen.add(key);
    if (d.status === 'confirming' && !depositSeen.has(`${d.id}:credited`)) depositNotice('wait', 'Deposit detected', '', `${esc(fmtCrypto(d.crypto_paid))} ${esc(d.currency.replace('-ERC20', ''))} · waiting for confirmations`, 6000);
    if (d.status === 'credited') { credited = true; showDepositPopup(d); }
    if (d.status === 'held') toast('A deposit arrived and is waiting for our team to check it.');
  }
  sessionStorage.setItem('depositSeen', JSON.stringify([...depositSeen].slice(-200)));
  if (credited) {
    await refreshMe();
    if (location.hash.startsWith('#/wallet')) viewWallet($('#view'), location.hash.split('/')[2]);
  }
}
setInterval(() => { checkDeposits().catch(() => {}); }, 6000);

// Small notice in the top-right corner: doesn't block the game, closes by itself.
function showDepositPopup(d) {
  const sym = d.currency.replace('-ERC20', '');
  depositNotice('ok', 'Deposit received', `+<span class="c">◎</span> ${coins(d.coins_credited)}`,
    `${esc(fmtCrypto(d.crypto_paid))} ${esc(sym)}${d.tx_hash ? ` · ${txLink(d.currency, d.tx_hash).replace(esc(shortHash(d.tx_hash)), 'View transaction')}` : ''}`, 9000);
}
function depositNotice(kind, title, main, sub, ms) {
  let box = document.querySelector('.notices');
  if (!box) { box = document.createElement('div'); box.className = 'notices'; document.body.appendChild(box); }
  const el = document.createElement('div');
  el.className = `notice notice-${kind}`;
  el.setAttribute('role', 'status');
  el.innerHTML = `<span class="notice-ic">${kind === 'ok' ? '<svg viewBox="0 0 20 20"><path d="M5 10.5l3.2 3.2L15 7"/></svg>' : '<svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="6.5"/><path d="M10 6.5V10l2.2 1.6"/></svg>'}</span>
    <div class="notice-body"><div class="notice-title">${title}</div>${main ? `<div class="notice-main">${main}</div>` : ''}<div class="notice-sub">${sub}</div></div>
    <button class="notice-x" aria-label="Close">×</button>`;
  const close = () => { el.classList.add('out'); setTimeout(() => el.remove(), 200); };
  el.querySelector('.notice-x').addEventListener('click', close);
  box.prepend(el);
  setTimeout(close, ms);
}

// ------------------------------------------------------------------ Admin: withdrawals and held deposits
async function renderAdminPayments(el, view = 'pending') {
  const [q, held, ch, recent] = await Promise.all([api(`/api/admin/withdrawals?view=${view}`), api('/api/admin/deposits'), api('/api/admin/chains').catch(() => null), api('/api/admin/deposits?view=recent').catch(() => [])]);
  const manual = q.payouts === 'manual';
  const list = q.withdrawals;
  const pendingTotal = view === 'pending' ? list.filter((w) => w.status === 'pending_review').reduce((s, w) => s + w.coins, 0) : 0;
  el.innerHTML = `<div class="card">
    <div class="card-head"><h1 style="margin:0">Withdrawal requests ${view === 'pending' ? `<span class="pill pill-pending">${list.length}</span>` : ''}</h1>
      <div class="seg"><a href="#" data-wview="pending" class="${view === 'pending' ? 'active' : ''}">Waiting</a><a href="#" data-wview="history" class="${view === 'history' ? 'active' : ''}">History</a></div></div>
    <p class="muted small" style="margin:6px 0 14px">${manual
      ? 'Payouts are manual: send the crypto from your own wallet, then paste the transaction hash and mark it paid. Rejecting returns the Coins to the player and shows them your reason.'
      : 'Payouts go through NOWPayments. "Send" pays it out now.'}${view === 'pending' && pendingTotal ? ` Waiting in total: <b>◎ ${coins(pendingTotal)}</b>.` : ''}</p>
    ${list.length ? list.map((w) => adminWithdrawalCard(w, q.rates, manual, view)).join('') : `<p class="muted">${view === 'pending' ? 'No withdrawals waiting.' : 'No withdrawals handled yet.'}</p>`}
  </div>
  <div class="card"><h1>Held deposits ${held.length ? `<span class="pill pill-pending">${held.length}</span>` : ''}</h1>
    <p class="muted small" style="margin:-8px 0 14px">Payments that arrived but weren't credited automatically: the player was on a break or self-excluded, over a deposit limit, or it was below the minimum. Credit it, or send it back and record how.</p>
    ${held.length ? `<div class="tscroll"><table class="list"><tr><th>Date (UTC)</th><th>Player</th><th>Amount</th><th>Why</th><th>Transaction</th><th></th></tr>
      ${held.map((d) => `<tr><td>${esc(fmtWhen(d.created_at))}</td><td>${esc(d.first_name)} ${esc(d.last_name)}<div class="small muted">${esc(d.email)}</div></td>
        <td><b>◎ ${coins(d.coins_requested)}</b><div class="small muted">${esc(fmtCrypto(d.crypto_paid))} ${esc(d.currency)}</div></td><td class="small">${esc(d.note || '')}</td><td>${txLink(d.currency, d.tx_hash)}</td>
        <td><div class="row" style="flex-wrap:nowrap"><button class="btn-green" data-hcredit="${d.id}">Credit</button><input placeholder="Refund tx / note" data-hnote="${d.id}" style="width:150px"><button data-hret="${d.id}">Returned</button></div></td></tr>`).join('')}</table></div>` : '<p class="muted">Nothing held.</p>'}
  </div>
  <div class="card"><h1>Recent deposits</h1>
    <p class="muted small" style="margin:-8px 0 14px">Every payment seen, newest first. Open the timeline to see each step (seen on chain, each confirmation, held, credited, dropped), where it came from, and the ledger row it produced.</p>
    ${recent.length ? `<div class="tscroll"><table class="list"><tr><th>#</th><th>Date (UTC)</th><th>Player</th><th>Amount</th><th>Status</th><th>Transaction</th><th></th></tr>
      ${recent.slice(0, 50).map((d) => `<tr><td class="mono small">${d.id}</td><td>${esc(fmtWhen(d.created_at))}</td><td>${esc(d.first_name)} ${esc(d.last_name)}<div class="small muted">${esc(d.email)}</div></td>
        <td>${d.coins_credited || d.coins_requested ? `<b>◎ ${coins(d.coins_credited || d.coins_requested)}</b>` : '–'}<div class="small muted">${esc(fmtCrypto(d.crypto_paid || d.crypto_amount || ''))} ${esc(d.currency)}</div></td>
        <td>${walletPill(d.status)}${d.confirmations != null && d.status === 'confirming' ? `<div class="small muted">${d.confirmations} conf.</div>` : ''}</td><td>${txLink(d.currency, d.tx_hash)}</td>
        <td><a href="#" class="link small" data-timeline="deposit:${d.id}">Timeline</a></td></tr>
        <tr data-tlrow="deposit:${d.id}" hidden><td colspan="7"><div data-tlbox="deposit:${d.id}"></div></td></tr>`).join('')}</table></div>` : '<p class="muted">No deposits yet.</p>'}
  </div>
  ${ch ? depositWalletsCard(ch) : ''}`;
  el.querySelectorAll('[data-timeline]').forEach((a) => a.addEventListener('click', guard(async (e) => {
    e.preventDefault();
    const key = a.dataset.timeline, [kind, id] = key.split(':');
    const box = el.querySelector(`[data-tlbox="${key}"]`), row = el.querySelector(`[data-tlrow="${key}"]`);
    const open = !(row || box).hidden;
    if (row) row.hidden = open;
    box.hidden = open;
    if (!open) box.innerHTML = paymentTimeline(await api(`/api/admin/payments/${kind}/${id}`));
  })));

  const again = () => renderAdminPayments(el, view).then(refreshMe).catch((e) => toast(e.message, true));
  el.querySelectorAll('[data-wview]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); renderAdminPayments(el, a.dataset.wview).catch((er) => toast(er.message, true)); }));
  el.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => copyText(b.dataset.copy, b)));
  el.querySelectorAll('[data-wpaid]').forEach((b) => b.addEventListener('click', guard(async () => {
    const id = b.dataset.wpaid;
    const hash = el.querySelector(`[data-whash="${id}"]`).value.trim();
    if (!hash && !confirmInline(b, 'No hash: click again to mark paid anyway')) return;
    await api(`/api/admin/withdrawals/${id}/mark-sent`, { method: 'POST', body: { txHash: hash } });
    toast(`Withdrawal #${id} marked as paid`); again();
  })));
  el.querySelectorAll('[data-wrej]').forEach((b) => b.addEventListener('click', guard(async () => {
    const id = b.dataset.wrej;
    const note = el.querySelector(`[data-wnote="${id}"]`).value.trim();
    if (!note) { el.querySelector(`[data-wnote="${id}"]`).focus(); throw new Error('Write a reason first: the player sees it'); }
    if (!confirmInline(b, 'Click again to reject')) return;
    await api(`/api/admin/withdrawals/${id}/reject`, { method: 'POST', body: { note } });
    toast(`Withdrawal #${id} rejected and refunded`); again();
  })));
  el.querySelectorAll('[data-wsend]').forEach((b) => b.addEventListener('click', guard(async () => {
    if (!confirmInline(b, 'Click again to send')) return;
    const r = await api(`/api/admin/withdrawals/${b.dataset.wsend}/approve`, { method: 'POST' });
    toast(`Withdrawal ${STATUS_LABEL[r.status] || r.status}`); again();
  })));
  el.querySelectorAll('[data-hcredit]').forEach((b) => b.addEventListener('click', guard(async () => {
    if (!confirmInline(b, 'Click again to credit')) return;
    await api(`/api/admin/deposits/${b.dataset.hcredit}/resolve`, { method: 'POST', body: { decision: 'credit' } });
    toast('Deposit credited'); again();
  })));
  el.querySelectorAll('[data-hret]').forEach((b) => b.addEventListener('click', guard(async () => {
    await api(`/api/admin/deposits/${b.dataset.hret}/resolve`, { method: 'POST', body: { decision: 'returned', note: el.querySelector(`[data-hnote="${b.dataset.hret}"]`).value } });
    toast('Marked as returned'); again();
  })));
}

// Every step of one deposit or withdrawal, and the ledger rows it produced.
const SOURCE_LABEL = { chain: 'Blockchain', webhook: 'Provider', player: 'Player', admin: 'Admin', system: 'System' };
function paymentTimeline(p) {
  const steps = p.timeline.length ? p.timeline.map((e) => `<tr><td class="small">${esc(fmtWhen(e.created_at))}</td>
    <td>${e.from_status && e.from_status !== e.to_status ? `${walletPill(e.from_status)} → ` : ''}${walletPill(e.to_status)}</td>
    <td class="small">${e.confirmations != null ? `${e.confirmations} conf.` : ''}</td>
    <td class="small mono">${e.crypto ? esc(fmtCrypto(e.crypto)) : ''}${e.coins ? ` ◎ ${coins(e.coins)}` : ''}</td>
    <td class="small">${esc(SOURCE_LABEL[e.source] || e.source)}${e.actor_email ? ` · ${esc(e.actor_email)}` : ''}</td><td class="small">${esc(String(e.note || '').replace(/\b([0-9a-fA-Fx]{10})[0-9a-fA-F]{16,}([0-9a-fA-F]{8})\b/g, '$1…$2'))}</td></tr>`).join('')
    : '<tr><td colspan="6" class="muted small">No timeline (this payment is older than the timeline).</td></tr>';
  const led = p.ledger.length ? p.ledger.map((t) => `<span class="flag ${t.amount >= 0 ? 'flag-ok' : 'flag-warn'}">${esc(t.type)} ${t.amount >= 0 ? '+' : ''}${coins(t.amount)}</span>`).join(' ') : '<span class="muted small">none</span>';
  return `<div class="tscroll" style="margin:8px 0"><table class="list"><tr><th>When (UTC)</th><th>Step</th><th>Conf.</th><th>Amount</th><th>Source</th><th>Note</th></tr>${steps}</table></div>
    <div class="small" style="margin-bottom:8px">Ledger: ${led}</div>`;
}

// Self-hosted: where deposits are read from, and the first address of each chain to check against your wallet.
function depositWalletsCard(ch) {
  if (ch.provider !== 'selfhosted') {
    return `<div class="card"><h1>Deposit wallets</h1><p class="muted small">${ch.provider === 'mock' ? 'Play mode: deposits are simulated, no blockchain is read.' : 'Deposits go through NOWPayments.'}</p></div>`;
  }
  const ago = (t) => { if (!t) return 'never'; const s = Math.round((Date.now() - new Date(t)) / 1000); return s < 90 ? `${s}s ago` : `${Math.round(s / 60)} min ago`; };
  return `<div class="card"><h1>Deposit wallets</h1>
    <p class="muted small" style="margin:-8px 0 14px">Self-hosted: addresses come from your extended public keys, and the server never holds a private key. Check that each first address below is the first receive address in your own wallet app. If it isn't, stop: deposits would go to a wallet you don't control.</p>
    <div class="tscroll"><table class="list"><tr><th>Chain</th><th>First address (index 0)</th><th>Addresses given out</th><th>Credited after</th><th>Data source</th><th>Last check</th></tr>
    ${ch.chains.map((c) => `<tr><td><b>${esc(c.chain.toUpperCase())}</b> <span class="pill">${esc(c.network)}net</span></td><td class="mono small">${esc(c.checkAddress)}</td><td>${c.addresses}</td>
      <td>${c.confirmations} conf.</td><td class="small mono">${esc(c.source)}</td>
      <td>${c.error ? `<span class="lose small">${esc(c.error)}</span>` : `<span class="win small">OK</span> <span class="muted small">${esc(ago(c.lastOk))}</span>`}</td></tr>`).join('')}</table></div></div>`;
}

// Two-click confirm without a browser dialog: the first click arms the button for 4 seconds.
function confirmInline(btn, label) {
  if (btn.dataset.armed) return true;
  const old = btn.textContent;
  btn.dataset.armed = '1'; btn.textContent = label;
  setTimeout(() => { delete btn.dataset.armed; btn.textContent = old; }, 4000);
  return false;
}

function adminWithdrawalCard(w, rates, manual, view) {
  const c = curOf(w.currency), sym = w.currency.replace('-ERC20', '');
  const r = rates[w.currency];
  const net = w.coins - (w.fee || 0); // what actually gets sent
  const flags = [];
  if (w.kyc_status !== 'approved') flags.push(['bad', `KYC ${w.kyc_status}`]);
  if (w.address_shared > 0) flags.push(['bad', `Address also used by ${w.address_shared} other player${w.address_shared > 1 ? 's' : ''}`]);
  if (w.deposited === 0) flags.push(['bad', 'Never deposited']);
  else if (w.wagered < w.deposited) flags.push(['warn', `Wagered only ${Math.round((w.wagered / w.deposited) * 100)}% of deposits`]);
  if (w.withdrawn + w.coins > w.deposited * 3 && w.deposited > 0) flags.push(['warn', 'Withdrawing over 3x deposits']);
  const days = Math.floor((Date.now() - new Date(w.user_since.replace(' ', 'T') + 'Z')) / 86_400_000);
  if (days < 2) flags.push(['warn', 'New account']);
  const acting = view === 'pending' && ['pending_review', 'review'].includes(w.status);
  return `<div class="wd-card">
    <div class="wd-top">
      <div class="wd-amt">${coinIcon(w.currency, 36)}<div><div class="wd-coins">◎ ${coins(net)}</div>
        ${w.fee ? `<div class="small"><span class="flag flag-warn">◎ ${coins(w.coins)} − ◎ ${coins(w.fee)} early-withdrawal fee</span></div>` : ''}
        <div class="muted small">${r && view === 'pending' ? `≈ <b class="mono">${esc(fmtCrypto(net / 100 / perUsd() / r))} ${esc(sym)}</b> now` : ''}${w.crypto_amount ? ` · sent ${esc(fmtCrypto(w.crypto_amount))} ${esc(sym)}` : ''}</div></div></div>
      <div class="wd-meta"><span class="muted small">#${w.id} · ${esc(fmtWhen(w.created_at))} UTC</span> ${walletPill(w.status)} <a href="#" class="link small" data-timeline="withdrawal:${w.id}">Timeline</a></div>
    </div>
    <div data-tlbox="withdrawal:${w.id}" hidden></div>
    <div class="wd-body">
      <div class="wd-user">
        <b>${esc(w.first_name)} ${esc(w.last_name)}</b> <span class="muted small">${esc(w.email)} · player #${w.user_id} · joined ${days}d ago</span>
        <div class="wd-stats">
          <span>Deposited <b>◎ ${coins(w.deposited)}</b></span><span>Withdrawn <b>◎ ${coins(w.withdrawn)}</b></span>
          <span>Wagered <b>◎ ${coins(w.wagered)}</b></span><span>House result <b class="${w.house_win >= 0 ? 'pos' : 'neg'}">◎ ${coins(w.house_win)}</b></span><span>Balance <b>◎ ${coins(w.balance)}</b></span>
        </div>
        ${flags.length ? `<div class="wd-flags">${flags.map(([k, t]) => `<span class="flag flag-${k}">${esc(t)}</span>`).join('')}</div>` : '<div class="wd-flags"><span class="flag flag-ok">No warnings</span></div>'}
      </div>
      <div class="wd-to">
        <span class="muted small">Send ${esc(sym)} on ${esc(c.network)} to</span>
        <div class="addr-row">${addrLink(w.currency, w.address)}<button class="small" data-copy="${esc(w.address)}">Copy</button></div>
        ${r && acting ? `<div class="addr-row small"><span class="muted">Amount</span><span class="mono">${esc((net / 100 / perUsd() / r).toFixed(8).replace(/\.?0+$/, ''))}</span><button class="small" data-copy="${esc((net / 100 / perUsd() / r).toFixed(8).replace(/\.?0+$/, ''))}">Copy</button></div>` : ''}
        ${w.note && w.status === 'review' ? `<div class="warn-box small">${esc(w.note)}</div>` : ''}
      </div>
    </div>
    ${acting ? `<div class="wd-actions">
      ${manual || w.status === 'review' ? `<div class="row"><input data-whash="${w.id}" placeholder="Transaction hash" style="flex:1;min-width:200px"><button class="btn-green" data-wpaid="${w.id}">Mark paid</button></div>` : `<button class="btn-green" data-wsend="${w.id}">Send via NOWPayments</button>`}
      <div class="row"><input data-wnote="${w.id}" placeholder="Reason (the player sees it)" style="flex:1;min-width:200px"><button class="btn-red" data-wrej="${w.id}">Reject & refund</button></div>
    </div>` : ''}
    ${view === 'history' ? `<div class="wd-foot small muted">${w.status === 'sent' ? `Paid${w.reviewer ? ` by ${esc(w.reviewer)}` : ''} · ${txLink(w.currency, w.tx_hash)}` : `${esc(STATUS_LABEL[w.status] || w.status)}${w.reviewer ? ` by ${esc(w.reviewer)}` : ''}${w.note ? ` · ${esc(w.note)}` : ''}`} · ${esc(fmtWhen(w.updated_at))}</div>` : ''}
  </div>`;
}
