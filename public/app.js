// Coins Casino front end: plain JS, hash routing, no build step.
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const coins = (cents) => (cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const state = { me: null, cfg: null, crashHistory: [] };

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
    el.innerHTML = `<a href="#/bonuses" class="nav-bonus" title="Bonuses">🎁<span> Bonuses</span></a><a href="#/login" class="btn-ghost" style="padding:8px 14px;border-radius:8px">Log in</a><a href="#/signup"><button class="btn-primary">Sign up</button></a>`;
    return;
  }
  el.innerHTML = `
    <span class="balance"><span class="c">◎</span> ${coins(state.me.balance)}</span>
    <a href="#/wallet"><button class="btn-primary">Wallet</button></a>
    <a href="#/bonuses" class="nav-bonus" title="Bonuses">🎁<span> Bonuses</span></a>
    <a href="#/profile" class="profile-btn">${avatarHtml(state.me.avatar, 28)}<span>${esc(state.me.firstName)}</span></a>
    ${state.me.isAdmin ? '<a href="#/stats"><button class="btn-ghost">Stats</button></a><a href="#/admin"><button class="btn-ghost">Admin</button></a>' : ''}`;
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

// Roulette lives in roulette.js.

// ------------------------------------------------------------------ Crash
// Live rounds timed by the server: the client animates e^(growth * t) and asks the server to cash out.
// The crash point stays on the server until the round is over (long-poll /wait answers at the crash).
function viewCrash(v) {
  v.innerHTML = `
    <div class="crash-layout">
      <div class="card crash-panel">
        <div class="seg" id="cmode"><button data-mode="manual" class="on">Manual</button><button data-mode="auto">Auto</button></div>
        ${amountInput('camt')}
        <label><span>Auto cash-out <span id="ctnote">(optional)</span></span><input id="ctarget" type="number" step="0.01" min="1.01" placeholder="Off"></label>
        <details class="crash-auto hidden" id="cauto">
          <summary>Autobet settings</summary>
          <label>Number of bets<input id="acount" type="number" min="0" step="1" value="0"><span class="hint">0 = until stopped</span></label>
          <label>On win<div class="split"><select id="awin"><option value="reset">Reset bet</option><option value="inc">Increase by</option></select><input id="awinp" type="number" min="0" step="1" value="0"><span>%</span></div></label>
          <label>On loss<div class="split"><select id="aloss"><option value="reset">Reset bet</option><option value="inc">Increase by</option></select><input id="alossp" type="number" min="0" step="1" value="0"><span>%</span></div></label>
          <label>Stop on profit (Coins)<input id="astopw" type="number" min="0" step="0.01" placeholder="Off"></label>
          <label>Stop on loss (Coins)<input id="astopl" type="number" min="0" step="0.01" placeholder="Off"></label>
        </details>
        <button class="crash-btn" id="cgo">Place bet</button>
        <div class="crash-stats hidden" id="astats"></div>
        <div class="result" id="cres"></div>
      </div>
      <div class="card crash-main">
        <div class="crash-stage"><canvas id="cc"></canvas>
          <div class="crash-hud"><div class="crash-mult" id="cm">1.00x</div><div class="crash-sub" id="csub">Place a bet to launch</div></div>
        </div>
        <div class="history" id="chist"></div>
      </div>
    </div>`;
  wireAmount('camt');
  const canvas = $('#cc'), ctx = canvas.getContext('2d');
  const btn = $('#cgo'), cm = $('#cm'), csub = $('#csub'), cres = $('#cres');
  let G = state.cfg?.crash?.growthPerMs || 0.00007;
  const multAt = (ms) => Math.floor(100 * Math.exp(G * Math.max(0, ms))) / 100;
  const msTo = (m) => (m <= 1 ? 0 : Math.ceil(Math.log(m) / G));

  // S.phase: idle | running | crashed. S.round is the latest server view of the round.
  const S = { phase: 'idle', round: null, t0: 0, crashMs: null, cashedAt: null, endedAt: 0, shakeUntil: 0, pending: false, onCrash: null };
  const A = { on: false, mode: 'manual' };
  let particles = [];
  const stars = Array.from({ length: 140 }, () => ({ x: Math.random(), y: Math.random(), z: 0.2 + Math.random() * 0.8 }));

  const hist = () => { $('#chist').innerHTML = state.crashHistory.slice(0, 18).map((m) => `<span class="crash-pill ${m >= 10 ? 'hi' : m >= 2 ? 'ok' : 'lo'}">${m.toFixed(2)}x</span>`).join(''); };
  api('/api/games/crash').then((s) => {
    G = s.growthPerMs || G;
    if (!state.crashHistory.length) state.crashHistory = s.history.filter((x) => x != null);
    hist();
    if (s.active && S.phase === 'idle') resume(s.active);
  }).catch(() => hist());

  // ---------------------------------------------------------------- mode + settings
  v.querySelectorAll('#cmode button').forEach((b) => b.addEventListener('click', () => {
    if (A.on) return;
    A.mode = b.dataset.mode;
    v.querySelectorAll('#cmode button').forEach((x) => x.classList.toggle('on', x === b));
    $('#cauto').classList.toggle('hidden', A.mode !== 'auto');
    $('#ctnote').textContent = A.mode === 'auto' ? '(required)' : '(optional)';
    if (A.mode === 'auto' && !$('#ctarget').value) $('#ctarget').value = '2.00';
    updateButton();
  }));

  function updateButton() {
    const r = S.round;
    const live = S.phase === 'running' && r && r.status === 'active';
    btn.className = 'crash-btn';
    if (A.on) { btn.classList.add('stop'); btn.textContent = A.stopping ? 'Stopping…' : 'Stop autobet'; btn.disabled = !!A.stopping; return; }
    if (live && A.mode === 'manual') {
      const m = multAt(performance.now() - S.t0);
      btn.classList.add('cash');
      btn.innerHTML = `Cash out <b>◎ ${coins(Math.floor((r.amount * Math.round(m * 100)) / 100))}</b>`;
      btn.disabled = S.pending;
      return;
    }
    btn.textContent = A.mode === 'auto' ? 'Start autobet' : 'Place bet';
    btn.disabled = S.pending || live;
  }

  btn.addEventListener('click', guard(async () => {
    if (needLogin()) return;
    if (A.on) { A.stopping = true; updateButton(); return; }
    if (S.phase === 'running' && S.round?.status === 'active') return cashOut();
    if (A.mode === 'auto') return runAuto();
    await playRound(Number($('#camt').value), $('#ctarget').value);
  }));

  // ---------------------------------------------------------------- round flow
  function beginRound(view, t0) {
    if (S.phase === 'running' && S.round?.crashPoint) state.crashHistory.unshift(S.round.crashPoint), hist(); // replaced before it landed
    Object.assign(S, { phase: 'running', round: view, t0, crashMs: null, cashedAt: null, shakeUntil: 0 });
    particles = [];
    cres.textContent = '';
    cm.className = 'crash-mult';
    csub.textContent = view.autoCashout ? `Auto cash-out at ${view.autoCashout.toFixed(2)}x` : 'Cash out before it crashes';
    if (view.status === 'settled') settled(view);
  }
  function resume(view) {
    beginRound(view, performance.now() - view.elapsedMs);
    const done = new Promise((r) => { S.onCrash = r; });
    watch(view.betId);
    return done;
  }

  // Places a bet. Returns promises for the server's verdict (settled) and the end of the flight (landed).
  async function playRound(amount, target) {
    S.pending = true; updateButton();
    let view;
    try {
      view = await api('/api/games/crash', { method: 'POST', body: { amount, autoCashout: target || null } });
    } finally { S.pending = false; }
    setBalance(state.me.balance - Math.round(amount * 100));
    const landed = new Promise((r) => { S.onCrash = r; });
    const settledP = new Promise((r) => { S.onSettled = r; });
    beginRound(view, performance.now());
    if (view.status === 'active') watch(view.betId);
    updateButton();
    return { landed, settledP };
  }

  // Long-poll until the server says the round is over (crash or auto cash-out).
  async function watch(betId) {
    while (canvas.isConnected && S.round?.betId === betId && S.round.status === 'active') {
      let r;
      try { r = await api(`/api/games/crash/${betId}/wait`); } catch (e) { await sleep(1000); continue; }
      if (S.round?.betId !== betId) return;
      if (r.status === 'active') { S.t0 = Math.min(S.t0, performance.now() - r.elapsedMs); continue; }
      settled(r);
    }
  }

  async function cashOut() {
    const r = S.round;
    S.pending = true; updateButton();
    try { settled(await api('/api/games/crash/cashout', { method: 'POST', body: { betId: r.betId } })); } finally { S.pending = false; updateButton(); }
  }

  function settled(view) {
    if (S.round?.settledSeen) return;
    S.round = { ...view, settledSeen: true };
    S.crashMs = view.crashMs;
    const cb = S.onSettled; S.onSettled = null;
    if (cb) cb(S.round);
    if (view.cashedOutAt) {
      S.cashedAt = view.cashedOutAt;
      cres.innerHTML = `<span class="win">Cashed out at ${view.cashedOutAt.toFixed(2)}x · won ◎ ${coins(view.payout)}</span>`;
      csub.textContent = `You cashed out at ${view.cashedOutAt.toFixed(2)}x`;
      refreshMe();
    } else {
      // The server already crashed it: never let the client show a later multiplier.
      S.t0 = Math.min(S.t0, performance.now() - view.crashMs);
    }
    updateButton();
  }

  function crashNow(now) {
    const r = S.round;
    S.phase = 'crashed'; S.endedAt = now; S.shakeUntil = now + 450;
    cm.className = 'crash-mult bust';
    cm.innerHTML = `<small>CRASHED</small>${r.crashPoint.toFixed(2)}x`;
    if (!r.cashedOutAt) { cres.innerHTML = `<span class="lose">Crashed at ${r.crashPoint.toFixed(2)}x · −◎ ${coins(r.amount)}</span>`; csub.textContent = 'Better luck next round'; refreshMe(); }
    state.crashHistory.unshift(r.crashPoint); hist();
    S.round = { ...r, crashPoint: null }; // pushed to history once
    boom();
    updateButton();
    const cb = S.onCrash; S.onCrash = null;
    if (cb) cb(r);
  }

  // ---------------------------------------------------------------- autobet
  async function runAuto() {
    const base = Number($('#camt').value), target = Number($('#ctarget').value);
    if (!(target >= 1.01)) throw new Error('Set an auto cash-out of at least 1.01x for autobet');
    const count = Math.max(0, Math.floor(Number($('#acount').value) || 0));
    const stopW = Number($('#astopw').value) || 0, stopL = Number($('#astopl').value) || 0;
    const onWin = { mode: $('#awin').value, pct: Number($('#awinp').value) || 0 };
    const onLoss = { mode: $('#aloss').value, pct: Number($('#alossp').value) || 0 };
    Object.assign(A, { on: true, stopping: false, played: 0, profit: 0, bet: base });
    v.querySelectorAll('.crash-panel input, .crash-panel select').forEach((x) => (x.disabled = true));
    const stats = $('#astats'); stats.classList.remove('hidden');
    const showStats = () => { stats.innerHTML = `<span>Bets <b>${A.played}${count ? ' / ' + count : ''}</b></span><span>Profit <b class="${A.profit >= 0 ? 'pos' : 'neg'}">${A.profit >= 0 ? '+' : '−'}◎ ${coins(Math.abs(A.profit))}</b></span><span>Next bet <b>◎ ${A.bet.toFixed(2)}</b></span>`; };
    showStats(); updateButton();
    let why = 'Autobet stopped';
    try {
      while (A.on && !A.stopping && canvas.isConnected) {
        $('#camt').value = A.bet.toFixed(2);
        const { landed, settledP } = await playRound(A.bet, target);
        // Wait for the server's verdict, then give the rocket up to 1.5 s to finish its flight.
        const r = await settledP;
        if (!canvas.isConnected) break;
        await Promise.race([landed, sleep(1500)]);
        A.played++;
        A.profit += r.payout - r.amount; // cents
        const rule = r.payout > 0 ? onWin : onLoss;
        A.bet = rule.mode === 'reset' ? base : Math.round(A.bet * (1 + rule.pct / 100) * 100) / 100;
        A.bet = Math.min(Math.max(A.bet, state.cfg.minBet / 100), state.cfg.maxBet / 100);
        showStats();
        if (count && A.played >= count) { why = `Autobet finished ${count} bets`; break; }
        if (stopW && A.profit >= stopW * 100) { why = 'Profit target reached'; break; }
        if (stopL && -A.profit >= stopL * 100) { why = 'Loss limit reached'; break; }
        await sleep(600);
      }
    } catch (e) {
      why = `Autobet stopped: ${e.message}`;
    } finally {
      A.on = false; A.stopping = false;
      if (canvas.isConnected) {
        v.querySelectorAll('.crash-panel input, .crash-panel select').forEach((x) => (x.disabled = false));
        $('#camt').value = base.toFixed(2);
        updateButton();
        toast(why);
      }
    }
  }

  // ---------------------------------------------------------------- drawing
  const dpr = () => devicePixelRatio || 1;
  function resize() {
    const w = Math.round(canvas.clientWidth * dpr()), h = Math.round(canvas.clientHeight * dpr());
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  }
  const niceStep = (range, lines, steps) => steps.find((s) => range / s <= lines) || steps[steps.length - 1];

  function boom() {
    const p = S.tip || { x: 0, y: 0 };
    const k = dpr();
    for (let i = 0; i < 90; i++) {
      const a = Math.random() * Math.PI * 2, sp = (1 + Math.random() * 7) * k;
      particles.push({ x: p.x, y: p.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 1, decay: 0.012 + Math.random() * 0.02, size: (2 + Math.random() * 4) * k, color: ['#ffd23f', '#ff8c2b', '#ff4d4d', '#fff3b0'][i % 4] });
    }
  }

  function drawRocket(x, y, angle, scale, t) {
    ctx.save();
    ctx.translate(x, y); ctx.rotate(angle); ctx.scale(scale, scale);
    // flame
    const fl = 14 + Math.sin(t / 40) * 4 + Math.random() * 4;
    const fg = ctx.createLinearGradient(-12, 0, -12 - fl, 0);
    fg.addColorStop(0, '#fff6c2'); fg.addColorStop(0.4, '#ffb020'); fg.addColorStop(1, 'rgba(255,60,30,0)');
    ctx.fillStyle = fg;
    ctx.beginPath(); ctx.moveTo(-10, -5); ctx.quadraticCurveTo(-12 - fl, 0, -10, 5); ctx.closePath(); ctx.fill();
    // fins
    ctx.fillStyle = '#e5484d';
    ctx.beginPath(); ctx.moveTo(-8, -5); ctx.lineTo(-14, -12); ctx.lineTo(-2, -6); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(-8, 5); ctx.lineTo(-14, 12); ctx.lineTo(-2, 6); ctx.closePath(); ctx.fill();
    // body
    const bg = ctx.createLinearGradient(0, -7, 0, 7);
    bg.addColorStop(0, '#ffffff'); bg.addColorStop(1, '#b9c0d4');
    ctx.fillStyle = bg;
    ctx.beginPath(); ctx.moveTo(-11, -6); ctx.lineTo(8, -6); ctx.quadraticCurveTo(20, 0, 8, 6); ctx.lineTo(-11, 6); ctx.closePath(); ctx.fill();
    // nose + window
    ctx.fillStyle = '#e5484d';
    ctx.beginPath(); ctx.moveTo(8, -6); ctx.quadraticCurveTo(20, 0, 8, 6); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#3ec5ff'; ctx.strokeStyle = '#1b2233'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(1, 0, 3.2, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.restore();
  }

  function frame(now) {
    if (!canvas.isConnected) return; // view left: stop the loop
    requestAnimationFrame(frame);
    resize();
    const k = dpr(), W = canvas.width, H = canvas.height;
    const r = S.round;
    let elapsed = S.phase === 'idle' ? 0 : S.phase === 'crashed' ? S.crashMs : now - S.t0;
    if (S.phase === 'running' && S.crashMs != null && elapsed >= S.crashMs) { elapsed = S.crashMs; crashNow(now); }
    const flying = S.phase === 'running';
    const exact = Math.exp(G * elapsed);
    const m = multAt(elapsed);

    ctx.save();
    if (now < S.shakeUntil) { const s = ((S.shakeUntil - now) / 450) * 8 * k; ctx.translate((Math.random() - 0.5) * s, (Math.random() - 0.5) * s); }

    // sky
    const sky = ctx.createRadialGradient(W * 0.8, H * 0.1, 0, W * 0.6, H * 0.4, W);
    sky.addColorStop(0, S.phase === 'crashed' ? '#3a1420' : '#2a1d55'); sky.addColorStop(1, '#0b0d16');
    ctx.fillStyle = sky; ctx.fillRect(-20, -20, W + 40, H + 40);
    // stars drift faster as the multiplier climbs
    const speed = flying ? Math.min(0.012, 0.0008 + G * exact * 6) : 0.0002;
    for (const s of stars) {
      s.x -= speed * s.z; s.y += speed * s.z * 0.55;
      if (s.x < 0) s.x += 1; if (s.y > 1) s.y -= 1;
      ctx.fillStyle = `rgba(255,255,255,${0.25 + s.z * 0.6})`;
      const len = flying ? Math.min(14, speed * 900 * s.z) * k : 0;
      if (len > 1.5) { ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = s.z * 1.4 * k; ctx.beginPath(); ctx.moveTo(s.x * W, s.y * H); ctx.lineTo(s.x * W + len, s.y * H - len * 0.55); ctx.stroke(); } else ctx.fillRect(s.x * W, s.y * H, s.z * 1.8 * k, s.z * 1.8 * k);
    }

    // axes: time on x, multiplier on y, both rescale as the round grows
    const L = 48 * k, B = 30 * k, T = 20 * k, R = 30 * k;
    const tMax = Math.max(10000, elapsed * 1.2), mMax = Math.max(2, exact * 1.25);
    const X = (ms) => L + ((W - L - R) * ms) / tMax;
    const Y = (mm) => H - B - ((H - B - T) * (mm - 1)) / (mMax - 1);
    ctx.font = `${11 * k}px system-ui, sans-serif`; ctx.fillStyle = 'rgba(200,205,225,.55)'; ctx.strokeStyle = 'rgba(255,255,255,.06)'; ctx.lineWidth = k;
    const ys = niceStep(mMax - 1, 5, [0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500]);
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (let mm = 1; mm <= mMax; mm += ys) { const y = Y(mm); ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(W - R, y); ctx.stroke(); ctx.fillText(`${+mm.toFixed(1)}x`, L - 8 * k, y); }
    const xs = niceStep(tMax / 1000, 6, [2, 5, 10, 15, 30, 60]);
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (let s = xs; s * 1000 <= tMax; s += xs) { const x = X(s * 1000); ctx.beginPath(); ctx.moveTo(x, T); ctx.lineTo(x, H - B); ctx.stroke(); ctx.fillText(`${s}s`, x, H - B + 8 * k); }

    // curve with glow and filled area
    const pts = [];
    for (let i = 0; i <= 90; i++) { const ms = (elapsed * i) / 90; pts.push([X(ms), Y(Math.exp(G * ms))]); }
    const tip = { x: pts[pts.length - 1][0], y: pts[pts.length - 1][1] };
    S.tip = tip;
    const hot = S.phase === 'crashed' ? '#ff4d5e' : S.cashedAt ? '#2fbf71' : '#ffb020';
    if (elapsed > 0) {
      const area = ctx.createLinearGradient(0, tip.y, 0, H - B);
      area.addColorStop(0, hot + '55'); area.addColorStop(1, hot + '00');
      ctx.beginPath(); ctx.moveTo(X(0), H - B); pts.forEach(([x, y]) => ctx.lineTo(x, y)); ctx.lineTo(tip.x, H - B); ctx.closePath();
      ctx.fillStyle = area; ctx.fill();
      const line = ctx.createLinearGradient(X(0), 0, tip.x, 0);
      line.addColorStop(0, S.phase === 'crashed' ? '#8a2a3a' : '#f5b301'); line.addColorStop(1, hot);
      ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.strokeStyle = line; ctx.lineWidth = 4 * k; ctx.lineCap = 'round'; ctx.shadowColor = hot; ctx.shadowBlur = 18 * k; ctx.stroke(); ctx.shadowBlur = 0;
    }
    // cash-out marker
    if (S.cashedAt && r) {
      const cx = X(msTo(S.cashedAt)), cy = Y(S.cashedAt);
      ctx.fillStyle = '#2fbf71'; ctx.beginPath(); ctx.arc(cx, cy, 6 * k, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2 * k; ctx.stroke();
      ctx.font = `700 ${12 * k}px system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      ctx.fillText(`${S.cashedAt.toFixed(2)}x · ◎ ${coins(Math.floor((r.amount * Math.round(S.cashedAt * 100)) / 100))}`, cx, cy - 10 * k);
    }
    // rocket + exhaust
    if (S.phase !== 'crashed') {
      const [px, py] = pts[Math.max(0, pts.length - 4)];
      const angle = elapsed > 0 ? Math.atan2(tip.y - py, tip.x - px) : -0.5;
      if (flying) for (let i = 0; i < 2; i++) particles.push({ x: tip.x - Math.cos(angle) * 14 * k, y: tip.y - Math.sin(angle) * 14 * k, vx: -Math.cos(angle) * 2 * k + (Math.random() - 0.5) * k, vy: -Math.sin(angle) * 2 * k + (Math.random() - 0.5) * k, life: 0.8, decay: 0.03, size: (2 + Math.random() * 3) * k, color: Math.random() < 0.5 ? '#ffb020' : '#9aa3c7' });
      drawRocket(tip.x, tip.y, angle, 1.6 * k, now);
    }
    for (const p of particles) {
      p.x += p.vx; p.y += p.vy; p.vx *= 0.97; p.vy *= 0.97; p.life -= p.decay;
      ctx.globalAlpha = Math.max(0, p.life); ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.size * Math.max(0.3, p.life), 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
    particles = particles.filter((p) => p.life > 0);
    if (S.phase === 'crashed' && now - S.endedAt < 160) { ctx.fillStyle = `rgba(255,80,80,${0.25 * (1 - (now - S.endedAt) / 160)})`; ctx.fillRect(0, 0, W, H); }
    ctx.restore();

    // HUD
    if (S.phase !== 'crashed') {
      cm.textContent = m.toFixed(2) + 'x';
      cm.className = 'crash-mult' + (S.cashedAt ? ' cashed' : m >= 10 ? ' hot' : m >= 2 ? ' warm' : '');
      cm.style.transform = flying ? `scale(${1 + Math.min(0.25, Math.log10(exact) * 0.12)})` : '';
    } else cm.style.transform = '';
    if (flying && r?.status === 'active') updateButton();
  }
  requestAnimationFrame(frame);
  updateButton();
}

// ------------------------------------------------------------------ Cards
const cardHtml = (c) => (c.hidden ? '<div class="pc back"></div>' : `<div class="pc ${['♥', '♦'].includes(c.suit) ? 'r' : ''}"><span>${esc(c.rank)}</span><span class="s">${esc(c.suit)}</span></div>`);

// viewBlackjack lives in blackjack.js

// viewBaccarat lives in baccarat.js

// ------------------------------------------------------------------ Dice
// Mirrors src/games/dice.js odds() so the panel can show multiplier and chance before you bet.
function diceOdds(direction, target) {
  const t = Math.round(target * 100);
  const chance = (direction === 'under' ? t : 9999 - t) / 100;
  const multiplier = Math.floor(((1 - state.cfg.dice.houseEdge) * 100 / chance) * 10000 + 1e-9) / 10000;
  return { chance, multiplier };
}

function viewDice(v) {
  const { minChance, maxChance } = state.cfg.dice;
  const d = state.dice ||= { direction: 'over', target: 50.49, history: [], speed: 'normal' };
  const SPEEDS = { normal: 800, fast: 250, instant: 0 };
  const A = { mode: 'manual', on: false, stopping: false };
  v.innerHTML = `
    <div class="card"><h1>Dice</h1>
      <div class="dice-roll${d.last == null ? ' idle' : ''}" id="droll">${(d.last ?? 50).toFixed(2)}</div>
      <div class="dice-track">
        <div class="dice-bar" id="dbar"></div>
        <input type="range" id="dslider" min="0" max="99.99" step="0.01">
        <div class="dice-marker hidden" id="dmark"></div>
      </div>
      <div class="dice-scale"><span>0</span><span>25</span><span>50</span><span>75</span><span>100</span></div>
      <div class="history" id="dhist"></div>
    </div>
    <div class="card dice-panel">
      <div class="row dice-top">
        <div class="dseg" id="dmode"><button data-mode="manual" class="on">Manual</button><button data-mode="auto">Auto</button></div>
        <div class="dseg" id="dspeed">${Object.keys(SPEEDS).map((s) => `<button data-speed="${s}" class="${s === d.speed ? 'on' : ''}">${s[0].toUpperCase() + s.slice(1)}</button>`).join('')}</div>
      </div>
      <div class="row">${amountInput('damt')}
        <label>Multiplier<input id="dmul" type="number" step="0.01" min="1.01" style="width:120px"></label>
        <label><span id="dtlabel">Roll over</span><input id="dtarget" type="number" step="0.01" style="width:120px"></label>
        <label>Win chance %<input id="dchance" type="number" step="0.01" style="width:120px"></label>
        <button id="dflip" title="Switch between roll over and roll under">⇄ Flip</button>
      </div>
      <div class="row" style="margin-top:12px">
        <span class="muted">Quick:</span>
        ${[1.1, 1.5, 2, 3, 5, 10, 50, 100, 1000].map((m) => `<button class="btn-ghost chip" data-qm="${m}">${m}x</button>`).join('')}
      </div>
      <div class="dice-auto hidden" id="dauto">
        <label>Number of bets<input id="dacount" type="number" min="0" step="1" value="0" placeholder="0 = until stopped"></label>
        <label>On win<div class="split"><select id="dawin"><option value="reset">Reset bet</option><option value="inc">Increase by</option></select><input id="dawinp" type="number" min="0" step="1" value="0"><span>%</span></div></label>
        <label>On loss<div class="split"><select id="daloss"><option value="reset">Reset bet</option><option value="inc">Increase by</option></select><input id="dalossp" type="number" min="0" step="1" value="0"><span>%</span></div></label>
        <label>Stop on profit<input id="dastopw" type="number" min="0" step="0.01" placeholder="Off"></label>
        <label>Stop on loss<input id="dastopl" type="number" min="0" step="0.01" placeholder="Off"></label>
      </div>
      <div class="row" style="margin-top:14px">
        <button class="btn-primary" id="dgo" style="padding:12px 28px">Roll</button>
        <span class="muted" id="dprofit"></span>
      </div>
      <div class="crash-stats hidden" id="dstats" style="margin-top:10px"></div>
      <div class="result" id="dres"></div>
      <p class="muted">Roll is 0.00–99.99. Drag the line to set your risk: the smaller your winning zone, the higher the payout. Every win pays at least ${diceOdds('under', maxChance).multiplier.toFixed(2)}x. ${(100 * (1 - state.cfg.dice.houseEdge)).toFixed(0)}% RTP on every setting.</p>
    </div>`;
  wireAmount('damt');
  const slider = $('#dslider'), btn = $('#dgo'), rollEl = $('#droll'), mark = $('#dmark');
  // Clamp the target so the win chance stays within the allowed range for the current direction.
  const bounds = () => (d.direction === 'under' ? [minChance, maxChance] : [99.99 - maxChance, 99.99 - minChance]);
  const setTarget = (t) => {
    const [lo, hi] = bounds();
    d.target = Math.min(hi, Math.max(lo, Math.round(Number(t) * 100) / 100));
    sync();
  };
  function sync(skip) {
    const { chance, multiplier } = diceOdds(d.direction, d.target);
    slider.value = d.target;
    if (skip !== 'target') $('#dtarget').value = d.target.toFixed(2);
    if (skip !== 'mul') $('#dmul').value = multiplier.toFixed(4).replace(/0{1,2}$/, '');
    if (skip !== 'chance') $('#dchance').value = chance.toFixed(2);
    $('#dtlabel').textContent = d.direction === 'over' ? 'Roll over' : 'Roll under';
    const pct = d.target;
    // Winning zone is green, losing zone red.
    $('#dbar').style.background = d.direction === 'over'
      ? `linear-gradient(90deg, var(--red) ${pct}%, var(--green) ${pct}%)`
      : `linear-gradient(90deg, var(--green) ${pct}%, var(--red) ${pct}%)`;
    const amt = Number($('#damt').value) || 0;
    $('#dprofit').textContent = `Payout on win: ${coins(Math.floor(Math.round(amt * 100) * multiplier))} Coins`;
  }
  slider.addEventListener('input', () => setTarget(slider.value));
  $('#dtarget').addEventListener('change', (e) => setTarget(e.target.value));
  $('#dchance').addEventListener('change', (e) => {
    const c = Number(e.target.value);
    if (c > 0) setTarget(d.direction === 'under' ? c : 99.99 - c);
  });
  const fromMultiplier = (m) => {
    m = Number(m);
    if (!(m > 0)) return sync(); // anything below the minimum snaps to the safest allowed bet
    const c = (100 * (1 - state.cfg.dice.houseEdge)) / m;
    setTarget(d.direction === 'under' ? c : 99.99 - c);
  };
  $('#dmul').addEventListener('change', (e) => fromMultiplier(e.target.value));
  v.querySelectorAll('[data-qm]').forEach((b) => b.addEventListener('click', () => fromMultiplier(b.dataset.qm)));
  $('#damt').addEventListener('input', () => sync('amt'));
  $('#dflip').addEventListener('click', () => {
    // Flip keeps the same win chance on the other side.
    d.direction = d.direction === 'over' ? 'under' : 'over';
    setTarget(99.99 - d.target);
  });
  const hist = () => { $('#dhist').innerHTML = d.history.slice(0, 15).map((h) => `<span class="balance" style="padding:3px 8px;font-size:13px;color:${h.win ? 'var(--green)' : 'var(--red)'}">${h.roll.toFixed(2)}</span>`).join(''); };
  hist(); sync();

  // ---------------------------------------------------------------- mode + speed
  const updateButton = () => {
    if (A.on) { btn.textContent = A.stopping ? 'Stopping…' : 'Stop autobet'; btn.disabled = A.stopping; btn.classList.add('stop'); return; }
    btn.classList.remove('stop');
    btn.textContent = A.mode === 'auto' ? 'Start autobet' : 'Roll';
  };
  v.querySelectorAll('#dmode button').forEach((b) => b.addEventListener('click', () => {
    if (A.on) return;
    A.mode = b.dataset.mode;
    v.querySelectorAll('#dmode button').forEach((x) => x.classList.toggle('on', x === b));
    $('#dauto').classList.toggle('hidden', A.mode !== 'auto');
    updateButton();
  }));
  v.querySelectorAll('#dspeed button').forEach((b) => b.addEventListener('click', () => {
    d.speed = b.dataset.speed;
    v.querySelectorAll('#dspeed button').forEach((x) => x.classList.toggle('on', x === b));
  }));

  // ---------------------------------------------------------------- one roll
  // Spins the big number through random values and slides the marker, then lands on the result.
  function animate(r) {
    const ms = SPEEDS[d.speed];
    mark.classList.remove('hidden');
    mark.style.transition = ms ? `left ${ms}ms cubic-bezier(.2,.8,.3,1)` : 'none';
    mark.className = 'dice-marker rolling';
    mark.style.left = `${r.roll}%`;
    rollEl.className = 'dice-roll rolling';
    const finish = () => {
      rollEl.textContent = mark.textContent = r.roll.toFixed(2);
      rollEl.className = 'dice-roll ' + (r.win ? 'win' : 'lose');
      mark.className = 'dice-marker ' + (r.win ? 'win-bg' : 'lose-bg');
    };
    if (!ms) { finish(); return Promise.resolve(); }
    return new Promise((done) => {
      const t0 = performance.now();
      let lastTick = 0;
      (function tick(now) {
        if (!rollEl.isConnected) return done();
        const t = (now - t0) / ms;
        if (t >= 1) { finish(); return done(); }
        // Ticks slow down as the roll settles.
        if (now - lastTick > 30 + 90 * t * t) {
          lastTick = now;
          const val = (Math.random() * 100).toFixed(2);
          rollEl.textContent = mark.textContent = val;
        }
        requestAnimationFrame(tick);
      })(t0);
    });
  }

  async function rollOnce(amount) {
    const before = state.me.balance;
    const r = await api('/api/games/dice', { method: 'POST', body: { amount: amount.toFixed(2), direction: d.direction, target: d.target } });
    setBalance(before - Math.round(amount * 100));
    await animate(r);
    d.last = r.roll;
    setBalance(r.balance);
    $('#dres').innerHTML = r.win ? `<span class="win">${r.multiplier}x · won ${coins(r.payout)}</span>` : `<span class="lose">Rolled ${r.roll.toFixed(2)} · lost</span>`;
    d.history.unshift(r); d.history.length = Math.min(d.history.length, 30); hist();
    return r;
  }

  // ---------------------------------------------------------------- autobet
  async function runAuto() {
    const base = Number($('#damt').value);
    const count = Math.max(0, Math.floor(Number($('#dacount').value) || 0));
    const stopW = Number($('#dastopw').value) || 0, stopL = Number($('#dastopl').value) || 0;
    const onWin = { mode: $('#dawin').value, pct: Number($('#dawinp').value) || 0 };
    const onLoss = { mode: $('#daloss').value, pct: Number($('#dalossp').value) || 0 };
    Object.assign(A, { on: true, stopping: false, played: 0, profit: 0, bet: base });
    const inputs = v.querySelectorAll('.dice-panel input, .dice-panel select, .dice-panel .chip, #dflip, .amount-tools button, #dmode button, #dslider');
    inputs.forEach((x) => (x.disabled = true));
    const stats = $('#dstats'); stats.classList.remove('hidden');
    const showStats = () => { stats.innerHTML = `<span>Bets <b>${A.played}${count ? ' / ' + count : ''}</b></span><span>Profit <b class="${A.profit >= 0 ? 'pos' : 'neg'}">${A.profit >= 0 ? '+' : '−'}${coins(Math.abs(A.profit))}</b></span><span>Next bet <b>${A.bet.toFixed(2)}</b></span>`; };
    showStats(); updateButton();
    let why = 'Autobet stopped';
    try {
      while (A.on && !A.stopping && rollEl.isConnected) {
        const t0 = performance.now();
        $('#damt').value = A.bet.toFixed(2); sync('amt');
        const r = await rollOnce(A.bet);
        A.played++;
        A.profit += r.payout - Math.round(A.bet * 100); // cents
        const rule = r.win ? onWin : onLoss;
        A.bet = rule.mode === 'reset' ? base : Math.round(A.bet * (1 + rule.pct / 100) * 100) / 100;
        A.bet = Math.min(Math.max(A.bet, state.cfg.minBet / 100), state.cfg.maxBet / 100);
        showStats();
        if (count && A.played >= count) { why = `Autobet finished ${count} bets`; break; }
        if (stopW && A.profit >= stopW * 100) { why = 'Profit target reached'; break; }
        if (stopL && -A.profit >= stopL * 100) { why = 'Loss limit reached'; break; }
        // Short pause so each result can be read; never faster than ~4 bets a second.
        await sleep(Math.max(d.speed === 'normal' ? 400 : 120, 260 - (performance.now() - t0)));
      }
    } catch (e) {
      why = `Autobet stopped: ${e.message}`;
    } finally {
      A.on = false; A.stopping = false;
      if (rollEl.isConnected) {
        inputs.forEach((x) => (x.disabled = false));
        $('#damt').value = base.toFixed(2); sync('amt');
        updateButton();
        toast(why);
      }
    }
  }

  btn.addEventListener('click', guard(async () => {
    if (needLogin()) return;
    if (A.on) { A.stopping = true; updateButton(); return; }
    if (A.mode === 'auto') return runAuto();
    btn.disabled = true;
    try { await rollOnce(Number($('#damt').value)); } finally { btn.disabled = false; }
  }));
}

// ------------------------------------------------------------------ Plinko
const fmtMul = (m) => (m >= 1000 ? `${m / 1000}k` : String(m));
// Colour each slot by how far it is from the centre: gold in the middle, red at the edges.
function slotColor(i, n) {
  const t = Math.abs(i - n / 2) / (n / 2);
  const hue = 45 - 45 * t;
  return `hsl(${hue}, 90%, ${50 - 6 * t}%)`;
}

function viewPlinko(v) {
  const p = state.plinko ||= { mode: 'normal', risk: 'normal', rows: 16, history: [], balls: 1 };
  const maxBalls = state.cfg.plinko.maxBalls || 100;
  const boards = state.cfg.plinko;
  v.innerHTML = `
    <div class="card"><h1>Plinko</h1>
      <div class="tabs">
        <button data-mode="normal">Normal</button>
        <button data-mode="extreme">Extreme · 10,000x</button>
      </div>
      <div class="plinko-wrap"><canvas id="pc"></canvas><div class="plinko-slots" id="pslots"></div></div>
      <div class="history" id="phist"></div>
    </div>
    <div class="card"><div class="row">${amountInput('pamt')}
      <label id="priskl">Risk<select id="prisk"><option value="easy">Easy</option><option value="normal">Normal</option><option value="hard">Hard</option></select></label>
      <label id="prowsl">Rows<select id="prows">${Object.keys(boards.normal).map((r) => `<option>${r}</option>`).join('')}</select></label>
      <label>Balls<div class="amount-tools"><input id="pballs" type="number" min="1" max="${maxBalls}" step="1" value="${p.balls}" style="width:80px">
        ${[1, 5, 10, 25, 50, 100].filter((n) => n <= maxBalls).map((n) => `<button data-balls="${n}">${n}</button>`).join('')}</div></label>
      <button class="btn-primary" id="pgo" style="padding:12px 28px">Drop ball</button></div>
      <div class="muted" id="ptotal" style="margin-top:8px"></div>
      <div class="result" id="pres"></div>
      <p class="muted" id="pinfo"></p>
    </div>`;
  wireAmount('pamt');
  const canvas = $('#pc');
  const ctx = canvas.getContext('2d');
  const balls = [];
  const board = () => (p.mode === 'extreme' ? boards.extreme.multipliers : boards.normal[p.rows][p.risk]);
  let geo;

  function layout() {
    canvas.width = canvas.clientWidth * devicePixelRatio;
    canvas.height = canvas.clientHeight * devicePixelRatio;
    const n = board().length - 1;
    const W = canvas.width, H = canvas.height;
    const s = Math.min(W / (n + 2), (H * 0.95) / (n + 0.5));
    geo = { n, s, cx: W / 2, top: s * 0.6 };
    const m = board();
    $('#pslots').innerHTML = m.map((x, i) => `<div class="pslot" style="background:${slotColor(i, n)};width:${(s / devicePixelRatio) - 3}px">${fmtMul(x)}</div>`).join('');
  }
  // Position of the ball after `k` right bounces out of `r` rows (r = 0 is the drop point).
  const pos = (r, k) => ({ x: geo.cx + (k - r / 2) * geo.s, y: geo.top + (r - 0.5) * geo.s });

  let raf = 0;
  const kick = () => { if (!raf) raf = requestAnimationFrame((t) => { raf = 0; draw(t); }); };
  function draw(now) {
    const { n, s, cx, top } = geo;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#c9cfdd';
    for (let r = 0; r < n; r++) for (let j = 0; j <= r + 2; j++) {
      ctx.beginPath(); ctx.arc(cx + (j - (r + 2) / 2) * s, top + r * s, Math.max(2, s * 0.1), 0, Math.PI * 2); ctx.fill();
    }
    const STEP = 110;
    let landed = false;
    for (let i = balls.length - 1; i >= 0; i--) {
      const b = balls[i];
      const t = (now - b.start) / STEP;
      if (t < 0) continue; // queued, not dropped yet
      const r = Math.min(Math.floor(t), n);
      const f = Math.min(t - r, 1);
      const k0 = b.path.slice(0, r).reduce((a, c) => a + c, 0);
      const a = pos(r, k0);
      const z = r < n ? pos(r + 1, k0 + b.path[r]) : pos(n + 0.6, k0);
      const x = a.x + (z.x - a.x) * f;
      const y = a.y + (z.y - a.y) * f - Math.sin(Math.PI * f) * s * 0.35; // small hop off each peg
      ctx.fillStyle = b.extreme ? '#ff4d6d' : '#f5b301';
      ctx.beginPath(); ctx.arc(x, y, s * 0.22, 0, Math.PI * 2); ctx.fill();
      if (t >= n + 1) { balls.splice(i, 1); b.done(); landed = true; }
    }
    if (balls.length || landed) kick(); // one extra frame clears the last ball
  }

  function setMode(mode) {
    if (balls.length) return;
    p.mode = mode;
    v.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('btn-primary', b.dataset.mode === mode));
    $('#priskl').classList.toggle('hidden', mode === 'extreme');
    $('#prowsl').classList.toggle('hidden', mode === 'extreme');
    $('#pinfo').textContent = mode === 'extreme'
      ? 'Extreme: 16 rows, 10,000x on either edge (1 in 65,536 each). Most drops land on 0x in the middle.'
      : 'Harder risk moves the value to the edges: bigger multipliers further out, smaller ones in the middle.';
    layout(); draw(performance.now());
  }
  $('#prisk').value = p.risk; $('#prows').value = p.rows;
  $('#prisk').addEventListener('change', (e) => { p.risk = e.target.value; layout(); draw(performance.now()); });
  $('#prows').addEventListener('change', (e) => { p.rows = Number(e.target.value); layout(); draw(performance.now()); });
  v.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
  const hist = () => { $('#phist').innerHTML = p.history.slice(0, 15).map((h) => `<span class="balance" style="padding:3px 8px;font-size:13px;color:${h >= 1 ? 'var(--green)' : 'var(--red)'}">${fmtMul(h)}x</span>`).join(''); };
  hist(); setMode(p.mode);

  // ---------------------------------------------------------------- ball count
  const ballCount = () => Math.min(maxBalls, Math.max(1, Math.floor(Number($('#pballs').value) || 1)));
  const syncBalls = () => {
    const n = ballCount(); p.balls = n;
    $('#pgo').textContent = n === 1 ? 'Drop ball' : `Drop ${n} balls`;
    const amt = Math.round((Number($('#pamt').value) || 0) * 100);
    $('#ptotal').textContent = n > 1 ? `Total bet: ${coins(amt * n)} Coins (${n} × ${coins(amt)})` : '';
  };
  $('#pballs').addEventListener('input', syncBalls);
  $('#pballs').addEventListener('change', () => { $('#pballs').value = ballCount(); syncBalls(); });
  $('#pamt').addEventListener('input', syncBalls);
  $('#pamt').parentElement.querySelectorAll('button').forEach((b) => b.addEventListener('click', syncBalls));
  v.querySelectorAll('[data-balls]').forEach((b) => b.addEventListener('click', () => { $('#pballs').value = b.dataset.balls; syncBalls(); }));
  syncBalls();

  let inFlight = 0;
  const lock = (on) => { $('#prisk').disabled = $('#prows').disabled = on; };
  $('#pgo').addEventListener('click', guard(async () => {
    if (needLogin()) return;
    const count = ballCount();
    const body = { amount: $('#pamt').value, mode: p.mode, risk: p.risk, rows: p.rows, count };
    const r = await api('/api/games/plinko', { method: 'POST', body });
    setBalance(state.me.balance - r.totalBet);
    // Lock board settings while balls are in flight so the board matches the result.
    lock(true);
    inFlight += r.drops.length;
    // Stagger the drops: quick for big batches so 100 balls still finish in a few seconds.
    const gap = Math.max(40, Math.min(160, 3000 / r.drops.length));
    const now = performance.now();
    let paid = 0, landedN = 0;
    const landings = r.drops.map((dr, i) => new Promise((done) => {
      balls.push({ path: dr.path, start: now + i * gap, extreme: dr.mode === 'extreme', done });
    }).then(() => {
      inFlight--; landedN++; paid += dr.payout;
      setBalance(state.me.balance + dr.payout);
      const slot = $('#pslots').children[dr.slot];
      if (slot) { slot.classList.remove('hit'); slot.offsetWidth; slot.classList.add('hit'); }
      p.history.unshift(dr.multiplier); p.history.length = Math.min(p.history.length, 30); hist();
      if (r.drops.length === 1) {
        $('#pres').innerHTML = `<span class="${dr.payout >= r.amount ? 'win' : 'lose'}">${fmtMul(dr.multiplier)}x · ${coins(dr.payout)}</span>`;
      } else {
        const net = paid - r.amount * landedN;
        $('#pres').innerHTML = `<span class="${net >= 0 ? 'win' : 'lose'}">${landedN}/${r.drops.length} balls · paid ${coins(paid)} · ${net >= 0 ? '+' : '−'}${coins(Math.abs(net))}</span>`;
      }
    }));
    kick();
    await Promise.all(landings);
    if (!inFlight) { lock(false); await refreshMe(); }
  }));
  addEventListener('resize', () => { if ($('#pc') === canvas) { layout(); draw(performance.now()); } });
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
        ${kycOk ? '' : '<p class="muted">Verify your identity on your <a href="#/profile/verification" style="color:var(--accent)">profile</a> before withdrawing.</p>'}
        ${b.active ? '<p class="muted">You have an active bonus. Finish wagering or forfeit it on the <a href="#/bonuses" style="color:var(--accent)">Bonuses page</a> to withdraw.</p>' : ''}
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

// Profile and Bonuses pages live in account.js.

// ------------------------------------------------------------------ Admin
async function viewAdmin(v) {
  if (needLogin()) return;
  let queue, wds, integrity, log;
  try {
    [queue, wds, integrity, log] = await Promise.all([api('/api/admin/kyc'), api('/api/admin/withdrawals'), api('/api/admin/integrity'), api('/api/admin/audit')]);
  } catch (e) {
    if (e.data?.mfaSetupRequired) { v.innerHTML = `<div class="card"><h1>Admin</h1><p>${esc(e.message)}.</p><a href="#/profile/account"><button class="btn-primary">Go to profile</button></a></div>`; return; }
    if (e.data?.mfaRequired) { v.innerHTML = `<div class="card"><h1>Admin</h1><p>${esc(e.message)}.</p><button class="btn-primary" id="relog">Log in again</button></div>`; $('#relog').addEventListener('click', guard(async () => { await api('/api/logout', { method: 'POST' }); state.me = null; renderAccount(); location.hash = '#/login'; })); return; }
    throw e;
  }
  const intOk = integrity.ledger.ok && integrity.auditLog.ok;
  v.innerHTML = `<div class="card"><h1>Players</h1>
      <div class="row"><input id="usearch" placeholder="Search by email or name" style="flex:1"><button id="ugo">Search</button></div>
      <div id="ulist" style="margin-top:12px"></div></div>
    <div class="card"><h1>KYC review (${queue.length})</h1>${queue.length ? '' : '<p class="muted">Nothing waiting.</p>'}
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
  const loadUsers = guard(async () => {
    const users = await api('/api/admin/users?q=' + encodeURIComponent($('#usearch').value));
    $('#ulist').innerHTML = users.length ? `<table class="list"><tr><th>Player</th><th>Balance</th><th>KYC</th><th>Give / take Coins</th></tr>
      ${users.map((u) => `<tr><td>${esc(u.first_name)} ${esc(u.last_name)}<br><span class="muted">${esc(u.email)}</span></td><td>${coins(u.balance)}</td><td>${esc(u.kyc_status)}</td>
      <td><div class="row"><input type="number" step="0.01" placeholder="e.g. 100 or -50" data-amt="${u.id}" style="width:130px"><input placeholder="Reason" data-why="${u.id}" style="width:160px"><button class="btn-primary" data-adj="${u.id}">Apply</button></div></td></tr>`).join('')}</table>` : '<p class="muted">No players found.</p>';
    $('#ulist').querySelectorAll('[data-adj]').forEach((b) => b.addEventListener('click', guard(async () => {
      const id = b.dataset.adj;
      const r = await api(`/api/admin/users/${id}/adjust`, { method: 'POST', body: { coins: $(`[data-amt="${id}"]`).value, reason: $(`[data-why="${id}"]`).value } });
      toast(`New balance: ${coins(r.balance)} Coins`); await refreshMe(); loadUsers();
    })));
  });
  $('#ugo').addEventListener('click', loadUsers);
  $('#usearch').addEventListener('keydown', (e) => e.key === 'Enter' && loadUsers());
  loadUsers();
  v.querySelectorAll('[data-kyc]').forEach((b) => b.addEventListener('click', guard(async () => {
    await api(`/api/admin/kyc/${b.dataset.kyc}`, { method: 'POST', body: { decision: b.dataset.d, note: $(`[data-note="${b.dataset.kyc}"]`).value } });
    toast('Saved'); viewAdmin(v);
  })));
  v.querySelectorAll('[data-wa]').forEach((b) => b.addEventListener('click', guard(async () => { const r = await api(`/api/admin/withdrawals/${b.dataset.wa}/approve`, { method: 'POST' }); toast(`Withdrawal ${r.status}`); viewAdmin(v); })));
  v.querySelectorAll('[data-ws]').forEach((b) => b.addEventListener('click', guard(async () => { await api(`/api/admin/withdrawals/${b.dataset.ws}/mark-sent`, { method: 'POST' }); toast('Marked as sent'); viewAdmin(v); })));
  v.querySelectorAll('[data-wr]').forEach((b) => b.addEventListener('click', guard(async () => { await api(`/api/admin/withdrawals/${b.dataset.wr}/reject`, { method: 'POST', body: { note: 'Rejected by review' } }); toast('Rejected and refunded'); viewAdmin(v); })));
}

// ------------------------------------------------------------------ Router
const routes = { roulette: viewRoulette, slots: viewSlots, crash: viewCrash, dice: viewDice, plinko: viewPlinko, blackjack: viewBlackjack, baccarat: viewBaccarat, login: viewLogin, signup: viewSignup, wallet: viewWallet, profile: viewProfile, bonuses: viewBonuses, admin: viewAdmin, stats: (v) => viewStats(v) }; // viewStats lives in admin-stats.js
async function route() {
  // #/name or #/name/sub (e.g. #/profile/limits)
  const [name = 'roulette', sub] = (location.hash.replace(/^#\/?/, '').split('?')[0] || 'roulette').split('/');
  const fn = routes[name] || viewRoulette;
  document.querySelectorAll('.games-nav a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === '#/' + name));
  try { await fn($('#view'), sub); } catch (e) { toast(e.message, true); }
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
