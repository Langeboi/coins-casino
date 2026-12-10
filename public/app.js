// Coins Casino front end: plain JS, hash routing, no build step.
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const coins = (cents) => (cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const state = { me: null, cfg: null, rouletteHistory: [], crashHistory: [] };

async function api(path, { method = 'GET', body, form } = {}) {
  const opts = { method, headers: {} };
  if (form) opts.body = form;
  else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['content-type'] = 'application/json'; }
  const res = await fetch(path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { data, status: res.status });
  return data;
}

function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (err ? ' err' : '');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.add('hidden'), 3500);
}
const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };

async function refreshMe() {
  try { state.me = await api('/api/me'); } catch { state.me = null; }
  renderAccount();
}
function setBalance(cents) { if (state.me) { state.me.balance = cents; renderAccount(); } }

function renderAccount() {
  const el = $('#account');
  if (!state.me) {
    el.innerHTML = `<a href="#/login" class="btn-ghost" style="padding:8px 14px;border-radius:8px">Log in</a><a href="#/signup"><button class="btn-primary">Sign up</button></a>`;
    return;
  }
  el.innerHTML = `
    <span class="balance"><span class="c">◎</span> ${coins(state.me.balance)}</span>
    <a href="#/wallet"><button class="btn-primary">Wallet</button></a>
    <a href="#/profile"><button class="btn-ghost">${esc(state.me.firstName)}</button></a>
    ${state.me.isAdmin ? '<a href="#/admin"><button class="btn-ghost">Admin</button></a>' : ''}`;
}

function amountInput(id, value = '1.00') {
  return `<label>Bet amount (Coins)
    <div class="amount-tools"><input id="${id}" type="number" step="0.01" min="0.1" value="${value}" style="width:130px">
    <button data-mul="0.5">½</button><button data-mul="2">2×</button><button data-max>Max</button></div></label>`;
}
function wireAmount(id) {
  const input = $('#' + id);
  input.parentElement.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.max !== undefined) input.value = (state.me ? state.me.balance / 100 : 0).toFixed(2);
    else input.value = Math.max(0.1, Number(input.value) * Number(b.dataset.mul)).toFixed(2);
  }));
}
const needLogin = () => { if (!state.me) { location.hash = '#/login'; return true; } return false; };

// ------------------------------------------------------------------ Roulette
const SLOT_COLORS = Array.from({ length: 15 }, (_, i) => (i === 0 ? 'green' : i <= 7 ? 'red' : 'black'));
// Visual order of the wheel: alternate red/black with green in the middle.
const WHEEL = [1, 8, 2, 9, 3, 10, 4, 0, 11, 5, 12, 6, 13, 7, 14];

function viewRoulette(v) {
  const p = state.cfg.roulette.payout;
  v.innerHTML = `
    <div class="card"><h1>Roulette</h1>
      <div class="reel-wrap"><div class="pointer"></div><div class="reel" id="reel"></div></div>
      <div class="history" id="rhist"></div>
    </div>
    <div class="card">
      <div class="row">${amountInput('ramt')}</div>
      <div class="bet-buttons">
        <button class="btn-red" data-c="red">Red · ${p.red}x</button>
        <button class="btn-green" data-c="green">Green · ${p.green}x</button>
        <button class="btn-black" data-c="black">Black · ${p.black}x</button>
      </div>
      <div class="result" id="rres"></div>
    </div>`;
  wireAmount('ramt');
  const reel = $('#reel');
  const tiles = [];
  for (let r = 0; r < 8; r++) for (const s of WHEEL) tiles.push(`<div class="tile ${SLOT_COLORS[s]}">${s}</div>`);
  reel.innerHTML = tiles.join('');
  const TILE = 76;
  const center = () => reel.parentElement.clientWidth / 2 - TILE / 2 + 3;
  reel.style.transform = `translateX(${center() - TILE * WHEEL.length}px)`;
  drawHistory();

  v.querySelectorAll('[data-c]').forEach((b) => b.addEventListener('click', guard(async () => {
    if (needLogin()) return;
    v.querySelectorAll('[data-c]').forEach((x) => (x.disabled = true));
    $('#rres').textContent = '';
    try {
      const r = await api('/api/games/roulette', { method: 'POST', body: { color: b.dataset.c, amount: $('#ramt').value } });
      setBalance(state.me.balance - Math.round($('#ramt').value * 100));
      const idx = WHEEL.length * 6 + WHEEL.indexOf(r.slot);
      const jitter = (Math.random() - 0.5) * (TILE - 16);
      reel.style.transition = 'none';
      reel.style.transform = `translateX(${center() - TILE * WHEEL.length}px)`;
      reel.offsetWidth; // reflow
      reel.style.transition = 'transform 4.5s cubic-bezier(.12,.75,.2,1)';
      reel.style.transform = `translateX(${center() - TILE * idx + jitter}px)`;
      await sleep(4600);
      state.rouletteHistory.unshift(r.color);
      drawHistory();
      $('#rres').innerHTML = r.win ? `<span class="win">${r.color.toUpperCase()} · won ${coins(r.payout)}</span>` : `<span class="lose">${r.color.toUpperCase()} · lost</span>`;
      await refreshMe();
    } finally { v.querySelectorAll('[data-c]').forEach((x) => (x.disabled = false)); }
  })));
  function drawHistory() { $('#rhist').innerHTML = state.rouletteHistory.slice(0, 20).map((c) => `<span class="dot ${c}"></span>`).join(''); }
}

// ------------------------------------------------------------------ Crash
function viewCrash(v) {
  v.innerHTML = `
    <div class="card"><h1>Crash</h1>
      <div class="crash-stage"><canvas id="cc"></canvas><div class="crash-mult" id="cm">1.00x</div></div>
      <div class="history" id="chist"></div>
    </div>
    <div class="card"><div class="row">${amountInput('camt')}
      <label>Auto cash-out at<input id="ctarget" type="number" step="0.01" min="1.01" value="2.00" style="width:120px"></label>
      <button class="btn-primary" id="cgo" style="padding:12px 28px">Place bet</button></div>
      <div class="result" id="cres"></div>
      <p class="muted">Your bet cashes out automatically when the multiplier reaches your target. If it crashes first, you lose the stake.</p>
    </div>`;
  wireAmount('camt');
  const canvas = $('#cc');
  const ctx = canvas.getContext('2d');
  const resize = () => { canvas.width = canvas.clientWidth * devicePixelRatio; canvas.height = canvas.clientHeight * devicePixelRatio; };
  resize();
  const hist = () => { $('#chist').innerHTML = state.crashHistory.slice(0, 15).map((m) => `<span class="balance" style="padding:3px 8px;font-size:13px;color:${m >= 2 ? 'var(--green)' : 'var(--red)'}">${m.toFixed(2)}x</span>`).join(''); };
  hist();

  function draw(m, color) {
    const W = canvas.width, H = canvas.height, pad = 20 * devicePixelRatio;
    ctx.clearRect(0, 0, W, H);
    const maxM = Math.max(2, m * 1.2);
    ctx.strokeStyle = color; ctx.lineWidth = 4 * devicePixelRatio; ctx.beginPath();
    for (let i = 0; i <= 60; i++) {
      const mm = 1 + ((m - 1) * i) / 60;
      const t = Math.log(mm) / Math.log(maxM);
      const x = pad + (W - 2 * pad) * (i / 60) * Math.min(1, Math.log(m + 0.01) / Math.log(maxM) + 0.3);
      const y = H - pad - (H - 2 * pad) * t;
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.stroke();
  }
  draw(1, '#f5b301');

  $('#cgo').addEventListener('click', guard(async () => {
    if (needLogin()) return;
    const btn = $('#cgo'); btn.disabled = true;
    $('#cres').textContent = '';
    const cm = $('#cm'); cm.className = 'crash-mult';
    try {
      const r = await api('/api/games/crash', { method: 'POST', body: { amount: $('#camt').value, cashout: $('#ctarget').value } });
      setBalance(state.me.balance - Math.round($('#camt').value * 100));
      // Animate: multiplier grows exponentially, ~ e^(0.08 t) like most crash games.
      const start = performance.now();
      let cashed = false;
      await new Promise((resolve) => {
        const step = (now) => {
          const t = (now - start) / 1000;
          const m = Math.min(Math.floor(Math.exp(0.12 * t) * 100) / 100, r.crashPoint);
          if (!cashed && r.win && m >= r.cashout) { cashed = true; $('#cres').innerHTML = `<span class="win">Cashed out at ${r.cashout.toFixed(2)}x · +${coins(r.payout)}</span>`; }
          cm.textContent = m.toFixed(2) + 'x';
          draw(m, cashed ? '#2fbf71' : '#f5b301');
          if (m >= r.crashPoint) { cm.classList.add('bust'); cm.textContent = `Crashed @ ${r.crashPoint.toFixed(2)}x`; draw(m, '#e5484d'); resolve(); }
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
      if (!r.win) $('#cres').innerHTML = `<span class="lose">Crashed before ${r.cashout.toFixed(2)}x</span>`;
      state.crashHistory.unshift(r.crashPoint); hist();
      await refreshMe();
    } finally { btn.disabled = false; }
  }));
}

// ------------------------------------------------------------------ Cards
const cardHtml = (c) => (c.hidden ? '<div class="pc back"></div>' : `<div class="pc ${['♥', '♦'].includes(c.suit) ? 'r' : ''}"><span>${esc(c.rank)}</span><span class="s">${esc(c.suit)}</span></div>`);

function viewBlackjack(v) {
  v.innerHTML = `
    <div class="card"><h1>Blackjack</h1>
      <div class="table">
        <div class="hand-label">Dealer <span id="dt"></span></div><div class="cards" id="dc"></div>
        <div class="hand-label">You <span id="pt"></span></div><div class="cards" id="pcards"></div>
        <div class="result" id="bres"></div>
      </div>
    </div>
    <div class="card"><div class="row" id="bjctl"></div><p class="muted">Blackjack pays 3:2. Dealer stands on all 17s. Double on your first two cards.</p></div>`;
  const show = (h) => {
    $('#dc').innerHTML = h ? h.dealer.map(cardHtml).join('') : '';
    $('#pcards').innerHTML = h ? h.player.map(cardHtml).join('') : '';
    $('#dt').textContent = h ? `(${h.dealerTotal})` : '';
    $('#pt').textContent = h ? `(${h.playerTotal})` : '';
    const done = !h || h.status === 'settled';
    const labels = { win: 'You win', blackjack: 'Blackjack!', push: 'Push', lose: 'Dealer wins', bust: 'Bust', dealer_blackjack: 'Dealer blackjack' };
    $('#bres').innerHTML = h && h.outcome ? `<span class="${h.payout > h.amount ? 'win' : h.payout === h.amount ? '' : 'lose'}">${labels[h.outcome]}${h.payout ? ' · ' + coins(h.payout) : ''}</span>` : '';
    $('#bjctl').innerHTML = done
      ? `${amountInput('bamt')}<button class="btn-primary" id="deal" style="padding:12px 28px">Deal</button>`
      : `<button class="btn-primary" data-a="hit">Hit</button><button data-a="stand">Stand</button>${h.canDouble ? '<button data-a="double">Double</button>' : ''}`;
    if (done) {
      wireAmount('bamt');
      $('#deal').addEventListener('click', guard(async () => {
        if (needLogin()) return;
        show(await api('/api/games/blackjack/start', { method: 'POST', body: { amount: $('#bamt').value } }));
        await refreshMe();
      }));
    } else {
      v.querySelectorAll('[data-a]').forEach((b) => b.addEventListener('click', guard(async () => {
        show(await api('/api/games/blackjack/action', { method: 'POST', body: { action: b.dataset.a } }));
        await refreshMe();
      })));
    }
  };
  show(null);
  if (state.me) api('/api/games/blackjack').then((r) => r.hand && show(r.hand)).catch(() => {});
}

function viewBaccarat(v) {
  const p = state.cfg.baccarat.payout;
  v.innerHTML = `
    <div class="card"><h1>Baccarat</h1>
      <div class="table">
        <div class="hand-label">Player <span id="bpt"></span></div><div class="cards" id="bpc"></div>
        <div class="hand-label">Banker <span id="bbt"></span></div><div class="cards" id="bbc"></div>
        <div class="result" id="bares"></div>
      </div>
    </div>
    <div class="card"><div class="row">${amountInput('baamt')}</div>
      <div class="bet-buttons">
        <button data-s="player" style="background:#2563eb">Player · ${p.player}x</button>
        <button data-s="tie" class="btn-green">Tie · ${p.tie}x</button>
        <button data-s="banker" class="btn-red">Banker · ${p.banker}x</button>
      </div></div>`;
  wireAmount('baamt');
  v.querySelectorAll('[data-s]').forEach((b) => b.addEventListener('click', guard(async () => {
    if (needLogin()) return;
    v.querySelectorAll('[data-s]').forEach((x) => (x.disabled = true));
    try {
      const r = await api('/api/games/baccarat', { method: 'POST', body: { side: b.dataset.s, amount: $('#baamt').value } });
      $('#bpc').innerHTML = ''; $('#bbc').innerHTML = ''; $('#bares').textContent = ''; $('#bpt').textContent = ''; $('#bbt').textContent = '';
      const order = [['bpc', r.player[0]], ['bbc', r.banker[0]], ['bpc', r.player[1]], ['bbc', r.banker[1]]];
      if (r.player[2]) order.push(['bpc', r.player[2]]);
      if (r.banker[2]) order.push(['bbc', r.banker[2]]);
      for (const [id, c] of order) { $('#' + id).insertAdjacentHTML('beforeend', cardHtml(c)); await sleep(350); }
      $('#bpt').textContent = `(${r.playerTotal})`; $('#bbt').textContent = `(${r.bankerTotal})`;
      $('#bares').innerHTML = `${r.winner.toUpperCase()} wins · ` + (r.win ? `<span class="win">+${coins(r.payout)}</span>` : r.payout ? 'push, stake returned' : '<span class="lose">you lost</span>');
      await refreshMe();
    } finally { v.querySelectorAll('[data-s]').forEach((x) => (x.disabled = false)); }
  })));
}

// ------------------------------------------------------------------ Auth
function viewLogin(v) {
  v.innerHTML = `<div class="card auth-box"><h1>Log in</h1>
    <form id="f"><div style="display:grid;gap:12px">
      <label>Email<input name="email" type="email" required autocomplete="email"></label>
      <label>Password<input name="password" type="password" required autocomplete="current-password"></label>
      <label id="codewrap" class="hidden">2FA code<input name="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code"></label>
      <button class="btn-primary">Log in</button>
      <span class="muted">No account? <a href="#/signup" style="color:var(--accent)">Sign up</a></span></div></form></div>`;
  $('#f').addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    if (!body.code) delete body.code;
    try {
      await api('/api/login', { method: 'POST', body });
    } catch (err) {
      if (err.data?.mfaRequired) { $('#codewrap').classList.remove('hidden'); $('[name=code]').focus(); }
      throw err;
    }
    await refreshMe(); location.hash = '#/roulette';
  }));
}

function viewSignup(v) {
  const b = state.cfg.welcomeBonus;
  v.innerHTML = `<div class="card auth-box"><h1>Create account</h1>
    <form id="f"><div style="display:grid;gap:12px">
      <div class="grid2"><label>First name<input name="firstName" required autocomplete="given-name"></label><label>Last name<input name="lastName" required autocomplete="family-name"></label></div>
      <label>Email<input name="email" type="email" required autocomplete="email"></label>
      <label>Password (10+ characters)<input name="password" type="password" minlength="10" maxlength="128" required autocomplete="new-password"></label>
      <div class="grid2"><label>Date of birth<input name="dateOfBirth" type="date" required></label><label>Phone (optional)<input name="phone" autocomplete="tel"></label></div>
      <label>Address<input name="addressLine1" required autocomplete="address-line1"></label>
      <div class="grid2"><label>City<input name="city" required autocomplete="address-level2"></label><label>Postal code<input name="postalCode" required autocomplete="postal-code"></label></div>
      <label>Country (2-letter code)<input name="country" required maxlength="2" placeholder="DK" autocomplete="country"></label>
      <label style="flex-direction:row;gap:8px;align-items:center"><input type="checkbox" name="welcomeBonus" checked> Claim welcome bonus: ${b.matchPercent}% of first deposit up to ${coins(b.maxBonus)} Coins (${b.wagerMultiplier}x wagering)</label>
      <label style="flex-direction:row;gap:8px;align-items:center"><input type="checkbox" name="acceptTerms" required> I am 18 or older and accept the terms</label>
      <button class="btn-primary">Create account</button></div></form></div>`;
  $('#f').addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const body = Object.fromEntries(fd);
    body.welcomeBonus = fd.has('welcomeBonus');
    body.acceptTerms = fd.has('acceptTerms');
    await api('/api/signup', { method: 'POST', body });
    await refreshMe(); toast('Welcome! Make a deposit to get started.'); location.hash = '#/wallet';
  }));
}

// ------------------------------------------------------------------ Wallet
async function viewWallet(v) {
  if (needLogin()) return;
  const [w, b] = await Promise.all([api('/api/wallet'), api('/api/bonus')]);
  const cur = state.cfg.currencies.map((c) => `<option value="${c.code}">${esc(c.code)} · ${esc(c.name)} (${esc(c.network)})</option>`).join('');
  const kycOk = state.me.kycStatus === 'approved';
  v.innerHTML = `
    <div class="grid2">
      <div class="card"><h2>Deposit</h2>
        <div style="display:grid;gap:10px">
          <label>Currency<select id="dcur">${cur}</select></label>
          <label>Amount in Coins (1 Coin ≈ 1 USD)<input id="dcoins" type="number" min="${state.cfg.deposits.minCoins / 100}" step="1" value="50"></label>
          <button class="btn-primary" id="dgo">Get deposit address</button>
          <div id="dout"></div>
        </div></div>
      <div class="card"><h2>Withdraw</h2>
        ${kycOk ? '' : '<p class="muted">Verify your identity on your <a href="#/profile" style="color:var(--accent)">profile</a> before withdrawing.</p>'}
        ${b.active ? '<p class="muted">You have an active bonus. Finish wagering or forfeit it on your profile to withdraw.</p>' : ''}
        <div style="display:grid;gap:10px">
          <label>Currency<select id="wcur">${cur}</select></label>
          <label>Coins<input id="wcoins" type="number" min="${state.cfg.withdrawals.minCoins / 100}" step="0.01"></label>
          <label>Your wallet address<input id="waddr" autocomplete="off"></label>
          <button id="wgo" ${kycOk && !b.active ? '' : 'disabled'}>Withdraw</button>
        </div></div>
    </div>
    <div class="card"><h2>Deposits</h2>${table(w.deposits, ['created_at', 'currency', 'crypto_amount', 'coins_requested', 'status'], ['Date', 'Coin', 'Amount', 'Coins', 'Status'])}</div>
    <div class="card"><h2>Withdrawals</h2>${table(w.withdrawals, ['created_at', 'currency', 'crypto_amount', 'coins', 'status'], ['Date', 'Coin', 'Amount', 'Coins', 'Status'])}</div>
    <div class="card"><h2>Transactions</h2>${table(w.transactions, ['created_at', 'type', 'amount', 'balance_after'], ['Date', 'Type', 'Coins', 'Balance'])}</div>`;

  $('#dgo').addEventListener('click', guard(async () => {
    const d = await api('/api/wallet/deposit', { method: 'POST', body: { currency: $('#dcur').value, coins: $('#dcoins').value } });
    $('#dout').innerHTML = `<div class="card" style="margin:0;background:var(--panel2)">
      Send exactly <b>${esc(d.cryptoAmount)} ${esc(d.currency)}</b> to:<div class="mono" style="margin:8px 0">${esc(d.address)}</div>
      ${d.extraId ? `<div>Memo / tag: <span class="mono">${esc(d.extraId)}</span></div>` : ''}
      <span class="muted">Your ${coins(d.coins)} Coins are credited after network confirmations.</span>
      ${state.cfg.mode === 'play' ? `<div style="margin-top:10px"><button class="btn-green" id="dsim">Simulate payment (play mode)</button></div>` : ''}</div>`;
    const sim = $('#dsim');
    if (sim) sim.addEventListener('click', guard(async () => {
      const r = await api('/api/dev/confirm-deposit', { method: 'POST', body: { id: d.id } });
      toast(`Credited ${coins(r.credited)} Coins` + (r.bonus ? ` + ${coins(r.bonus.amount)} bonus` : ''));
      await refreshMe(); viewWallet(v);
    }));
  }));
  $('#wgo').addEventListener('click', guard(async () => {
    const r = await api('/api/wallet/withdraw', { method: 'POST', body: { currency: $('#wcur').value, coins: $('#wcoins').value, address: $('#waddr').value } });
    toast(r.status === 'pending_review' ? 'Withdrawal requested. It will be reviewed shortly.' : r.status === 'failed' ? 'Withdrawal failed and was refunded.' : 'Withdrawal sent.');
    await refreshMe(); viewWallet(v);
  }));
}

function table(rows, cols, heads) {
  if (!rows.length) return '<p class="muted">Nothing yet.</p>';
  const fmt = (k, val) => {
    if (['amount', 'coins', 'coins_requested', 'balance_after', 'payout'].includes(k)) return `<span class="${k === 'amount' ? (val >= 0 ? 'pos' : 'neg') : ''}">${coins(val)}</span>`;
    return esc(val ?? '');
  };
  return `<table class="list"><tr>${heads.map((h) => `<th>${h}</th>`).join('')}</tr>${rows.map((r) => `<tr>${cols.map((c) => `<td>${fmt(c, r[c])}</td>`).join('')}</tr>`).join('')}</table>`;
}

// ------------------------------------------------------------------ Profile (KYC, bonus, fairness)
async function viewProfile(v) {
  if (needLogin()) return;
  const [k, b, f] = await Promise.all([api('/api/kyc'), api('/api/bonus'), api('/api/fair')]);
  const m = state.me;
  const kycText = { none: 'Not started', pending: 'Submitted, waiting for review', approved: 'Verified ✓', retry: 'More information needed', rejected: 'Rejected' }[k.status];
  const canEdit = ['none', 'retry'].includes(k.status);
  const docRows = k.documents.map((d) => `<tr><td>${esc(k.docTypes[d.doc_type])}</td><td>${esc(d.original_name)}</td><td>${(d.size / 1024).toFixed(0)} KB</td><td>${canEdit ? `<button class="btn-ghost" data-del="${d.id}">Remove</button>` : ''}</td></tr>`).join('');
  const bonusHtml = b.active
    ? `<p>Bonus: <b>${coins(b.active.amount)}</b> Coins. Wagered ${coins(b.active.wagered)} of ${coins(b.active.wagerRequired)}.</p>
       <div class="progress"><div style="width:${(100 * b.active.wagered) / b.active.wagerRequired}%"></div></div>
       <p class="muted">Max bet ${coins(b.offer.maxBetWhileActive)} Coins while the bonus is active. Withdrawals unlock when wagering is complete.</p>
       <button class="btn-ghost" id="forfeit">Forfeit bonus</button>`
    : `<p class="muted">No active bonus. Welcome offer: ${b.offer.matchPercent}% of your first deposit up to ${coins(b.offer.maxBonus)} Coins, ${b.offer.wagerMultiplier}x wagering.</p>`;
  v.innerHTML = `
    <div class="card"><h1>${esc(m.firstName)} ${esc(m.lastName)}</h1>
      <p class="muted">${esc(m.email)} · born ${esc(m.dateOfBirth)} · ${esc(m.address.line1)}, ${esc(m.address.postalCode)} ${esc(m.address.city)}, ${esc(m.address.country)}</p>
      <button class="btn-ghost" id="logout">Log out</button> <button class="btn-ghost" id="logout-others">Log out other devices</button></div>
    <div class="card"><h2>Two-factor authentication: ${m.twoFactor ? 'On ✓' : 'Off'}</h2>
      ${m.twoFactor
    ? `<p class="muted">Logging in asks for a code from your authenticator app.</p>${m.isAdmin ? '' : `<div class="row"><label>Password<input id="tfpw" type="password" autocomplete="current-password"></label><label>Code<input id="tfoff" inputmode="numeric" maxlength="6"></label><button id="tfdisable">Turn off</button></div>`}`
    : `<p class="muted">Protect your account with an authenticator app (Google Authenticator, Authy, 1Password...).${m.isAdmin ? ' <b>Required for the admin area.</b>' : ''}</p><button id="tfsetup">Set up 2FA</button><div id="tfbox"></div>`}
    </div>
    <div class="card"><h2>Identity verification (KYC): ${kycText}</h2>
      ${k.note ? `<p class="lose">Note from our team: ${esc(k.note)}</p>` : ''}
      <p class="muted">Needed before withdrawals. Required: ${k.required.map((t) => esc(k.docTypes[t])).join('; ')}. JPG, PNG or PDF up to 10 MB.</p>
      ${docRows ? `<table class="list">${docRows}</table>` : ''}
      ${canEdit ? `<div class="row" style="margin-top:12px">
        <label>Document<select id="kt">${Object.entries(k.docTypes).map(([key, label]) => `<option value="${key}">${esc(label)}</option>`).join('')}</select></label>
        <label>File<input id="kf" type="file" accept="image/jpeg,image/png,application/pdf"></label>
        <button id="kup">Upload</button>
        <button class="btn-primary" id="ksub">Submit for review</button></div>` : ''}
    </div>
    <div class="card"><h2>Bonus</h2>${bonusHtml}</div>
    <div class="card"><h2>Provably fair</h2>
      <p class="muted">Every result is HMAC-SHA256(serverSeed, "clientSeed:nonce:round"). You see the hash of the server seed before you bet; rotating reveals it so you can check every past bet.</p>
      <p>Server seed hash: <span class="mono">${esc(f.serverSeedHash)}</span></p>
      <p>Client seed: <span class="mono">${esc(f.clientSeed)}</span> · Next nonce: ${f.nonce}</p>
      <div class="row"><label>New client seed<input id="cs" placeholder="optional"></label><button id="rot">Rotate seeds</button></div>
      <div id="revealed"></div></div>`;

  $('#logout').addEventListener('click', guard(async () => { await api('/api/logout', { method: 'POST' }); state.me = null; renderAccount(); location.hash = '#/roulette'; }));
  $('#logout-others').addEventListener('click', guard(async () => { await api('/api/account/sessions/revoke-others', { method: 'POST' }); toast('Other devices logged out'); }));
  const tfs = $('#tfsetup');
  if (tfs) tfs.addEventListener('click', guard(async () => {
    const r = await api('/api/account/2fa/setup', { method: 'POST' });
    $('#tfbox').innerHTML = `<p>Add this key to your authenticator app (choose "enter a setup key", time-based):</p>
      <p class="mono" style="font-size:18px;letter-spacing:2px">${esc(r.secret.replace(/(.{4})/g, '$1 ').trim())}</p>
      <p class="muted">On a phone you can also tap: <a style="color:var(--accent)" href="${esc(r.otpauthUrl)}">open in authenticator</a></p>
      <div class="row"><label>Code from the app<input id="tfcode" inputmode="numeric" maxlength="6" autocomplete="one-time-code"></label><button class="btn-primary" id="tfenable">Turn on</button></div>`;
    $('#tfenable').addEventListener('click', guard(async () => {
      await api('/api/account/2fa/enable', { method: 'POST', body: { code: $('#tfcode').value.trim() } });
      toast('2FA is on. Other devices were logged out.'); await refreshMe(); viewProfile(v);
    }));
  }));
  const tfd = $('#tfdisable');
  if (tfd) tfd.addEventListener('click', guard(async () => {
    await api('/api/account/2fa/disable', { method: 'POST', body: { password: $('#tfpw').value, code: $('#tfoff').value.trim() } });
    toast('2FA is off'); await refreshMe(); viewProfile(v);
  }));
  v.querySelectorAll('[data-del]').forEach((btn) => btn.addEventListener('click', guard(async () => { await api(`/api/kyc/documents/${btn.dataset.del}`, { method: 'DELETE' }); viewProfile(v); })));
  if (canEdit) {
    $('#kup').addEventListener('click', guard(async () => {
      const file = $('#kf').files[0];
      if (!file) throw new Error('Choose a file');
      const form = new FormData(); form.append('docType', $('#kt').value); form.append('file', file);
      await api('/api/kyc/documents', { method: 'POST', form }); toast('Uploaded'); viewProfile(v);
    }));
    $('#ksub').addEventListener('click', guard(async () => { await api('/api/kyc/submit', { method: 'POST' }); toast('Submitted for review'); await refreshMe(); viewProfile(v); }));
  }
  const ff = $('#forfeit');
  if (ff) ff.addEventListener('click', guard(async () => { await api('/api/bonus/forfeit', { method: 'POST' }); await refreshMe(); viewProfile(v); }));
  $('#rot').addEventListener('click', guard(async () => {
    const cs = $('#cs').value.trim();
    const r = await api('/api/fair/rotate', { method: 'POST', body: cs ? { clientSeed: cs } : {} });
    await viewProfile(v);
    $('#revealed').innerHTML = `<p>Previous server seed: <span class="mono">${esc(r.revealed.serverSeed)}</span><br>Client seed: <span class="mono">${esc(r.revealed.clientSeed)}</span> · nonces 0-${r.revealed.lastNonce}</p>`;
  }));
}

// ------------------------------------------------------------------ Admin
async function viewAdmin(v) {
  if (needLogin()) return;
  let queue, wds, integrity, log;
  try {
    [queue, wds, integrity, log] = await Promise.all([api('/api/admin/kyc'), api('/api/admin/withdrawals'), api('/api/admin/integrity'), api('/api/admin/audit')]);
  } catch (e) {
    if (e.data?.mfaSetupRequired) { v.innerHTML = `<div class="card"><h1>Admin</h1><p>${esc(e.message)}.</p><a href="#/profile"><button class="btn-primary">Go to profile</button></a></div>`; return; }
    if (e.data?.mfaRequired) { v.innerHTML = `<div class="card"><h1>Admin</h1><p>${esc(e.message)}.</p><button class="btn-primary" id="relog">Log in again</button></div>`; $('#relog').addEventListener('click', guard(async () => { await api('/api/logout', { method: 'POST' }); state.me = null; renderAccount(); location.hash = '#/login'; })); return; }
    throw e;
  }
  const intOk = integrity.ledger.ok && integrity.auditLog.ok;
  v.innerHTML = `<div class="card"><h1>KYC review (${queue.length})</h1>${queue.length ? '' : '<p class="muted">Nothing waiting.</p>'}
    ${queue.map((u) => `<div class="card" style="background:var(--panel2)">
      <b>${esc(u.first_name)} ${esc(u.last_name)}</b> · ${esc(u.email)} · born ${esc(u.date_of_birth)}<br>
      <span class="muted">${esc(u.address_line1)}, ${esc(u.postal_code)} ${esc(u.city)}, ${esc(u.country)}</span>
      <ul>${u.documents.map((d) => `<li><a target="_blank" rel="noopener" style="color:var(--accent)" href="/api/admin/kyc/documents/${d.id}">${esc(d.doc_type)}: ${esc(d.original_name)}</a></li>`).join('')}</ul>
      <div class="row"><input placeholder="Note to user (needed to reject)" data-note="${u.id}" style="flex:1">
        <button class="btn-green" data-kyc="${u.id}" data-d="approved">Approve</button>
        <button data-kyc="${u.id}" data-d="retry">Ask for more</button>
        <button class="btn-red" data-kyc="${u.id}" data-d="rejected">Reject</button></div></div>`).join('')}</div>
    <div class="card"><h1>Withdrawals waiting (${wds.length})</h1>${wds.length ? `<table class="list"><tr><th>ID</th><th>User</th><th>Coins</th><th>Coin</th><th>Address</th><th>Status</th><th></th></tr>
      ${wds.map((w) => `<tr><td>${w.id}</td><td>${esc(w.email)}</td><td>${coins(w.coins)}</td><td>${esc(w.currency)}</td><td class="mono">${esc(w.address)}</td><td>${esc(w.status)}</td>
      <td>${w.status === 'pending_review' ? `<button class="btn-green" data-wa="${w.id}">Send</button> <button class="btn-red" data-wr="${w.id}">Reject</button>` : ''}
        ${w.status === 'review' ? `<div class="muted">${esc(w.note)}</div><button class="btn-green" data-ws="${w.id}">It was sent</button> <button class="btn-red" data-wr="${w.id}">It was not sent: refund</button>` : ''}</td></tr>`).join('')}</table>` : '<p class="muted">Nothing waiting.</p>'}</div>
    <div class="card"><h1>Integrity: ${intOk ? '<span class="win">OK</span>' : '<span class="lose">PROBLEM FOUND</span>'}</h1>
      <p class="muted">Checks that every balance matches its ledger and that the audit log hasn't been edited.</p>
      ${integrity.ledger.ok ? '' : `<p class="lose">Balances that don't match the ledger: ${integrity.ledger.mismatches.map((m) => `${esc(m.email)} (${coins(m.balance)} vs ${coins(m.ledger)})`).join(', ')}</p>`}
      ${integrity.auditLog.ok ? '' : `<p class="lose">Audit log broken at entry ${integrity.auditLog.brokenAt}</p>`}</div>
    <div class="card"><h1>Audit log</h1><table class="list"><tr><th>When (UTC)</th><th>Who</th><th>Action</th><th>Target</th><th>IP</th></tr>
      ${log.slice(0, 100).map((a) => `<tr><td>${esc(a.at.replace('T', ' ').slice(0, 19))}</td><td>${esc(a.actor_email || '')}</td><td>${esc(a.action)}</td><td>${esc(a.target || '')}</td><td class="mono">${esc(a.ip || '')}</td></tr>`).join('')}</table></div>`;
  v.querySelectorAll('[data-kyc]').forEach((b) => b.addEventListener('click', guard(async () => {
    await api(`/api/admin/kyc/${b.dataset.kyc}`, { method: 'POST', body: { decision: b.dataset.d, note: $(`[data-note="${b.dataset.kyc}"]`).value } });
    toast('Saved'); viewAdmin(v);
  })));
  v.querySelectorAll('[data-wa]').forEach((b) => b.addEventListener('click', guard(async () => { const r = await api(`/api/admin/withdrawals/${b.dataset.wa}/approve`, { method: 'POST' }); toast(`Withdrawal ${r.status}`); viewAdmin(v); })));
  v.querySelectorAll('[data-ws]').forEach((b) => b.addEventListener('click', guard(async () => { await api(`/api/admin/withdrawals/${b.dataset.ws}/mark-sent`, { method: 'POST' }); toast('Marked as sent'); viewAdmin(v); })));
  v.querySelectorAll('[data-wr]').forEach((b) => b.addEventListener('click', guard(async () => { await api(`/api/admin/withdrawals/${b.dataset.wr}/reject`, { method: 'POST', body: { note: 'Rejected by review' } }); toast('Rejected and refunded'); viewAdmin(v); })));
}

// ------------------------------------------------------------------ Router
const routes = { roulette: viewRoulette, crash: viewCrash, blackjack: viewBlackjack, baccarat: viewBaccarat, login: viewLogin, signup: viewSignup, wallet: viewWallet, profile: viewProfile, admin: viewAdmin };
async function route() {
  const name = (location.hash.replace(/^#\/?/, '').split('?')[0]) || 'roulette';
  const fn = routes[name] || viewRoulette;
  document.querySelectorAll('.games-nav a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === '#/' + name));
  try { await fn($('#view')); } catch (e) { toast(e.message, true); }
}

(async function init() {
  state.cfg = await api('/api/config');
  if (state.cfg.mode !== 'live') {
    const b = $('#test-banner');
    b.textContent = state.cfg.mode === 'play' ? 'PLAY MONEY MODE: no real crypto moves. Deposits are simulated.' : 'SANDBOX MODE: connected to the payment provider sandbox.';
    b.classList.remove('hidden');
  }
  await refreshMe();
  addEventListener('hashchange', route);
  route();
})();
