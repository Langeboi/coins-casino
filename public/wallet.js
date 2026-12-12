// Wallet (deposit to a permanent address, withdraw, history) and the admin payments queue.
// Loaded before app.js; uses its helpers ($, esc, coins, api, toast, guard, state, refreshMe, needLogin) at call time.

const COIN_STYLE = {
  BTC: ['#f7931a', '₿'], ETH: ['#627eea', 'Ξ'], USDT: ['#26a17b', '₮'], 'USDT-ERC20': ['#26a17b', '₮'], USDC: ['#2775ca', '$'],
  LTC: ['#345d9d', 'Ł'], SOL: ['#9945ff', 'S'], TRX: ['#ff060a', 'T'], DOGE: ['#c2a633', 'Ð'],
};
const coinIcon = (code, size = 34) => {
  const [bg, ch] = COIN_STYLE[code] || ['#555', code[0]];
  return `<span class="coin-ic" style="background:${bg};width:${size}px;height:${size}px;font-size:${Math.round(size * 0.5)}px">${ch}</span>`;
};
const curOf = (code) => state.cfg.currencies.find((c) => c.code === code) || { code, name: code, network: '', confirmations: 1 };
const fmtCrypto = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return '';
  return n >= 1000 ? n.toLocaleString(undefined, { maximumFractionDigits: 2 }) : String(parseFloat(n.toFixed(8)));
};
const fmtWhen = (s) => (s ? String(s).slice(0, 16).replace('T', ' ') : '');
const shortHash = (h) => (h && h.length > 20 ? `${h.slice(0, 10)}…${h.slice(-8)}` : h || '');
const txLink = (code, hash) => (hash ? (curOf(code).explorerTx && /^[A-Za-z0-9]+$/.test(hash.replace(/^0x/, ''))
  ? `<a class="link mono" target="_blank" rel="noopener noreferrer" href="${esc(curOf(code).explorerTx + hash)}">${esc(shortHash(hash))} ↗</a>` : `<span class="mono">${esc(shortHash(hash))}</span>`) : '<span class="muted">–</span>');
const addrLink = (code, a) => (curOf(code).explorerAddress
  ? `<a class="mono link" target="_blank" rel="noopener noreferrer" href="${esc(curOf(code).explorerAddress + a)}">${esc(a)}</a>` : `<span class="mono">${esc(a)}</span>`);
const STATUS_LABEL = {
  confirming: 'Confirming', credited: 'Credited', held: 'On hold', returned: 'Returned', waiting: 'Waiting for payment', expired: 'Expired', failed: 'Failed', partially_paid: 'Partly paid',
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
  v.innerHTML = `<div class="wallet">
    <div class="wallet-head"><div><h1>Wallet</h1><div class="muted">1 Coin ≈ 1 USD. Deposits are credited automatically; withdrawals are checked by hand.</div></div>
      <div class="wallet-bal"><span class="muted small">Balance</span><b><span class="c">◎</span> ${coins(state.me.balance)}</b></div></div>
    <nav class="subtabs">${WALLET_TABS.map(([k, label]) => `<a href="#/wallet/${k}" class="${k === tab ? 'active' : ''}">${label}</a>`).join('')}</nav>
    <div id="wtab"></div></div>`;
  const el = $('#wtab');
  if (tab === 'deposit') return walletDeposit(el, v);
  if (tab === 'withdraw') return walletWithdraw(el, v);
  return walletHistory(el);
}
// Stop polling when the player leaves the wallet.
addEventListener('hashchange', () => { if (!location.hash.startsWith('#/wallet')) clearInterval(walletPoll); });

async function walletDeposit(el, v) {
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
          <div class="dep-facts">
            <div><span class="muted small">Rate</span><b>${a.rateUsd ? `1 ${esc(code.replace('-ERC20', ''))} ≈ ${coins(Math.round(a.rateUsd * 100))} Coins` : 'Updating…'}</b></div>
            <div><span class="muted small">Credited after</span><b>${a.confirmations} confirmation${a.confirmations === 1 ? '' : 's'}</b></div>
            <div><span class="muted small">Minimum</span><b>${coins(a.minCoins)} Coins</b></div>
            ${lim ? `<div><span class="muted small">Your ${esc(lim.period)} limit left</span><b>${coins(lim.remaining)} Coins</b></div>` : ''}
          </div>
          ${a.rateUsd ? `<div class="calc-row"><label>You send<input id="calc-crypto" type="number" min="0" step="any" placeholder="0.00"></label><span class="calc-eq">≈</span><label>You get (Coins)<input id="calc-coins" type="number" min="0" step="any" placeholder="0.00"></label></div>` : ''}
          <p class="muted small" style="margin:10px 0 0">This address is yours and doesn't change: you can use it again any time. The Coins value is set at the rate when the payment confirms.</p>
          ${state.cfg.mode === 'play' ? `<div class="sim-box"><span class="small"><b>Play mode:</b> pretend a payment arrives</span><div class="row"><input id="simcoins" type="number" value="100" min="1" style="width:110px"><button class="btn-green" id="simgo">Simulate ${esc(code.replace('-ERC20', ''))} payment</button></div></div>` : ''}
        </div>
      </div>`;
    $('#copyaddr').addEventListener('click', (e) => copyText(a.address, e.target));
    if ($('#copymemo')) $('#copymemo').addEventListener('click', (e) => copyText(a.extraId, e.target));
    if (a.rateUsd) {
      const cc = $('#calc-crypto'), co = $('#calc-coins');
      cc.addEventListener('input', () => { co.value = cc.value ? (Number(cc.value) * a.rateUsd).toFixed(2) : ''; });
      co.addEventListener('input', () => { cc.value = co.value ? (Number(co.value) / a.rateUsd).toFixed(8).replace(/\.?0+$/, '') : ''; });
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
        <td>${walletPill(d.status)}${conf}${d.status === 'held' ? '<div class="small muted">Waiting for our team</div>' : ''}</td><td>${txLink(d.currency, d.tx_hash)}</td></tr>`;
    }).join('')}</table></div>`;
}

async function walletWithdraw(el, v) {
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
    $('#west').innerHTML = r && n > 0 ? `You get about <b>${esc(fmtCrypto(n / r))} ${esc(code.replace('-ERC20', ''))}</b> at today's rate` : '&nbsp;';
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
  const TYPE = { deposit: 'Deposit', withdrawal: 'Withdrawal', withdrawal_refund: 'Withdrawal returned', withdrawal_fee: 'Early withdrawal fee', bonus: 'Bonus', bonus_forfeit: 'Bonus forfeited', admin_adjustment: 'Adjustment', bet: 'Bet', win: 'Win' };
  el.innerHTML = `<div class="card"><h2>Deposits</h2>${depositRows(w.deposits)}</div>
    <div class="card"><h2>Withdrawals</h2>${withdrawalRows(w.withdrawals, true)}</div>
    <div class="card"><h2>Balance changes</h2>${w.transactions.length ? `<div class="tscroll"><table class="list wallet-table"><tr><th>Date (UTC)</th><th>Type</th><th>Coins</th><th>Balance</th></tr>
      ${w.transactions.map((t) => `<tr><td>${esc(fmtWhen(t.created_at))}</td><td>${esc(TYPE[t.type] || t.type)}</td><td class="${t.amount >= 0 ? 'pos' : 'neg'}">${t.amount >= 0 ? '+' : ''}${coins(t.amount)}</td><td>${coins(t.balance_after)}</td></tr>`).join('')}</table></div>` : '<p class="muted">Nothing yet.</p>'}</div>`;
  wireCancel(el, $('#view'));
}

// ------------------------------------------------------------------ Admin: withdrawals and held deposits
async function renderAdminPayments(el, view = 'pending') {
  const [q, held] = await Promise.all([api(`/api/admin/withdrawals?view=${view}`), api('/api/admin/deposits')]);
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
  </div>`;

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
        <div class="muted small">${r && view === 'pending' ? `≈ <b class="mono">${esc(fmtCrypto(net / 100 / r))} ${esc(sym)}</b> now` : ''}${w.crypto_amount ? ` · sent ${esc(fmtCrypto(w.crypto_amount))} ${esc(sym)}` : ''}</div></div></div>
      <div class="wd-meta"><span class="muted small">#${w.id} · ${esc(fmtWhen(w.created_at))} UTC</span> ${walletPill(w.status)}</div>
    </div>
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
        ${r && acting ? `<div class="addr-row small"><span class="muted">Amount</span><span class="mono">${esc((net / 100 / r).toFixed(8).replace(/\.?0+$/, ''))}</span><button class="small" data-copy="${esc((net / 100 / r).toFixed(8).replace(/\.?0+$/, ''))}">Copy</button></div>` : ''}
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
