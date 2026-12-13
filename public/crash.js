// Crash: one shared rocket for everybody, like the roulette wheel. Loaded before app.js and uses its
// helpers ($, api, esc, coins, toast, amountInput…) at call time.
// The server runs the rounds: after each crash the crashed screen stays up for 10 s while everyone bets
// on the next round (one countdown), then the rocket launches.
// The client follows them with a long-poll (/api/games/crash/state?v=…) that answers on every change,
// and animates e^(growth * t) on the server's clock in between. The crash point never reaches the
// browser before the crash.

// Autobet survives leaving and coming back to the page (not a reload).
const crashAuto = { on: false, stopping: false, base: 0, bet: 0, target: 2, count: 0, played: 0, profit: 0, stopW: 0, stopL: 0, onWin: null, onLoss: null, placedRound: null, countedRound: null };

function viewCrash(v) {
  v.innerHTML = `
    <div class="crash-layout">
      <div class="card crash-panel">
        <div class="seg" id="cmode"><button data-mode="manual" class="on">Manual</button><button data-mode="auto">Auto</button></div>
        ${panelAmount('camt')}
        <label><span>Auto cash-out <span id="ctnote">(optional)</span></span><input id="ctarget" type="number" step="0.01" min="1.01" placeholder="Off"></label>
        <details class="crash-auto hidden" id="cauto">
          <summary>Autobet settings</summary>
          <label>Number of bets<input id="acount" type="number" min="0" step="1" value="0"><span class="hint">0 = until stopped</span></label>
          <label>On win<div class="split"><select id="awin"><option value="reset">Reset bet</option><option value="inc">Increase by</option></select><input id="awinp" type="number" min="0" step="1" value="0"><span>%</span></div></label>
          <label>On loss<div class="split"><select id="aloss"><option value="reset">Reset bet</option><option value="inc">Increase by</option></select><input id="alossp" type="number" min="0" step="1" value="0"><span>%</span></div></label>
          <label>Stop on profit (Coins)<input id="astopw" type="number" min="0" step="0.01" placeholder="Off"></label>
          <label>Stop on loss (Coins)<input id="astopl" type="number" min="0" step="0.01" placeholder="Off"></label>
        </details>
        <button class="crash-btn" id="cgo"><span class="lbl">Place bet</span><b class="sub"></b></button>
        <div class="crash-stats hidden" id="astats"></div>
        <div class="result" id="cres"></div>
      </div>
      <div class="crash-right">
        <div class="card crash-main">
          <div class="crash-stage"><canvas id="cc"></canvas>
            <div class="crash-hud"><div class="crash-mult" id="cm">…</div><div class="crash-sub" id="csub">Connecting…</div>
              <div class="crash-timer hidden" id="ctimer"><div id="cbar"></div></div></div>
          </div>
          <div class="history" id="chist"></div>
        </div>
        <div class="card crash-players">
          <div class="cp-head"><b>Players</b><span id="cpsum" class="muted"></span></div>
          <ul id="cplist"></ul>
        </div>
      </div>
    </div>`;
  wireAmount('camt');
  const canvas = $('#cc'), ctx = canvas.getContext('2d');
  const btn = $('#cgo'), cm = $('#cm'), csub = $('#csub'), cres = $('#cres'), ctimer = $('#ctimer'), cbar = $('#cbar');
  const A = crashAuto;
  // st: latest server state. queued: a bet waiting for the next betting window.
  const L = { st: null, mode: A.on ? 'auto' : 'manual', queued: null, pending: false, shownRound: null, endedAt: 0, shakeUntil: 0, tip: null, resultShown: null };
  let G = state.cfg?.crash?.growthPerMs || 0.00007;
  const multAt = (ms) => Math.floor(100 * Math.exp(G * Math.max(0, ms))) / 100;
  const msTo = (m) => (m <= 1 ? 0 : Math.ceil(Math.log(m) / G));
  const payoutAt = (amount, m) => Math.floor((amount * Math.round(m * 100)) / 100);
  const serverNow = () => serverClock.now();
  let particles = [];
  const stars = Array.from({ length: 140 }, () => ({ x: Math.random(), y: Math.random(), z: 0.2 + Math.random() * 0.8 }));

  // ---------------------------------------------------------------- server state
  async function pollLoop() {
    let ver = 0;
    while (canvas.isConnected) {
      const t0 = serverClock.mark();
      let st;
      try { st = await api(`/api/games/crash/state?v=${ver}`); } catch { await sleep(1000); continue; }
      // heldMs: how long the server waited for a change before answering, so it isn't counted as network time.
      serverClock.sample(st.serverTime, t0, serverClock.mark(), st.heldMs);
      ver = st.version;
      if (!canvas.isConnected) return;
      apply(st);
    }
  }

  function apply(st) {
    if (L.st && st.version < L.st.version) return; // an older answer arrived late
    const prev = L.st;
    L.st = st;
    G = st.growthPerMs || G;
    const r = st.round;
    if (!r) return;
    // The crash: explode once, on the round we watched fly (or a crash that just happened).
    const lc = st.lastCrash;
    if (lc && L.shownRound !== lc.id) {
      L.shownRound = lc.id;
      const fresh = serverNow() - lc.crashedAt < 1500;
      if (fresh || prev?.round?.id === lc.id) { L.endedAt = performance.now(); L.shakeUntil = L.endedAt + 450; boom(); }
    }
    if (r.phase === 'betting') onBettingOpen(r);
    renderResult();
    renderPlayers();
    renderHistory();
    trackAuto();
    updateButton();
  }

  // ---------------------------------------------------------------- actions
  async function placeBet(amount, target) {
    L.pending = true; updateButton();
    try {
      const st = await api('/api/games/crash/bet', { method: 'POST', body: { amount, autoCashout: target || null } });
      apply(st);
      refreshMe();
    } finally { L.pending = false; updateButton(); }
  }

  async function cashOut() {
    L.pending = true; updateButton();
    try {
      const st = await api('/api/games/crash/cashout', { method: 'POST' });
      apply(st);
      refreshMe();
    } finally { L.pending = false; updateButton(); }
  }

  // A new betting window: place the queued manual bet or the autobet's next bet.
  function onBettingOpen(r) {
    if (L.st.me || serverNow() > r.bettingEndsAt - 150) return;
    if (L.queued) {
      const q = L.queued; L.queued = null;
      placeBet(q.amount, q.target).catch((e) => toast(e.message, true));
    } else if (A.on && !A.stopping && A.placedRound !== r.id) {
      A.placedRound = r.id;
      const amt = $('#camt');
      if (amt) amt.value = A.bet.toFixed(2);
      placeBet(A.bet, A.target).catch((e) => stopAuto(`Autobet stopped: ${e.message}`));
    }
  }

  btn.addEventListener('click', guard(async () => {
    if (needLogin()) return;
    const st = L.st, me = st?.me, phase = st?.round?.phase;
    if (A.on) {
      if (A.stopping) return;
      A.stopping = true;
      // Let a bet the autobet already placed finish its round; otherwise stop now.
      if (!me || me.settled || A.placedRound !== st.round.id) stopAuto('Autobet stopped');
      updateButton();
      return;
    }
    if (me && !me.settled && phase === 'running') return cashOut();
    if (L.queued) { L.queued = null; updateButton(); return; }
    if (L.mode === 'auto') return startAuto();
    const amount = Number($('#camt').value), target = $('#ctarget').value;
    if (!(amount > 0)) throw new Error('Enter a bet amount');
    if (phase === 'betting' && !me && serverNow() < st.round.bettingEndsAt - 150) return placeBet(amount, target);
    L.queued = { amount, target }; // too late for this round: goes in at the start of the next one
    updateButton();
  }));

  // The button keeps the same two child elements; only their text changes. Rebuilding its HTML every
  // frame swapped the element under the mouse between press and release, so clicks on the text were lost.
  function setBtn(cls, label, sub, disabled) {
    btn.className = 'crash-btn' + (cls ? ' ' + cls : '');
    const l = btn.firstElementChild, s = btn.lastElementChild;
    if (l.textContent !== label) l.textContent = label;
    if (s.textContent !== sub) s.textContent = sub;
    s.classList.toggle('hidden', !sub);
    btn.disabled = !!disabled;
  }

  function updateButton() {
    const st = L.st, me = st?.me, r = st?.round;
    if (!r) return setBtn('', 'Connecting…', '', true);
    if (A.on) return setBtn('stop', A.stopping ? 'Stopping…' : 'Stop autobet', A.stopping ? 'after this round' : '', false);
    if (me && !me.settled && r.phase === 'running') {
      const m = multAt(serverNow() - r.startedAt);
      return setBtn('cash', 'Cash out', `◎ ${coins(payoutAt(me.amount, m))}`, L.pending);
    }
    if (me && !me.settled && r.phase === 'betting') return setBtn('placed', 'Bet placed', 'Waiting for launch', true);
    if (L.queued) return setBtn('queued', 'Cancel bet', 'Queued for the next round', false);
    if (L.mode === 'auto') return setBtn('', 'Start autobet', '', L.pending);
    if (r.phase === 'betting' && !me) return setBtn('', 'Place bet', '', L.pending);
    return setBtn('', 'Bet next round', '', L.pending);
  }

  // ---------------------------------------------------------------- mode + autobet
  v.querySelectorAll('#cmode button').forEach((b) => b.addEventListener('click', () => {
    if (A.on) return;
    setMode(b.dataset.mode);
  }));
  function setMode(mode) {
    L.mode = mode;
    v.querySelectorAll('#cmode button').forEach((x) => x.classList.toggle('on', x.dataset.mode === mode));
    $('#cauto').classList.toggle('hidden', mode !== 'auto');
    $('#ctnote').textContent = mode === 'auto' ? '(required)' : '(optional)';
    if (mode === 'auto' && !$('#ctarget').value) $('#ctarget').value = '2.00';
    updateButton();
  }

  const lockPanel = (on) => v.querySelectorAll('.crash-panel input, .crash-panel select, #cmode button').forEach((x) => (x.disabled = on));
  const showStats = () => {
    const el = $('#astats');
    if (!el) return;
    el.classList.toggle('hidden', !A.on && !A.played);
    el.innerHTML = `<span>Bets <b>${A.played}${A.count ? ' / ' + A.count : ''}</b></span><span>Profit <b class="${A.profit >= 0 ? 'pos' : 'neg'}">${A.profit >= 0 ? '+' : '−'}◎ ${coins(Math.abs(A.profit))}</b></span><span>Next bet <b>◎ ${A.bet.toFixed(2)}</b></span>`;
  };

  function startAuto() {
    const base = Number($('#camt').value), target = Number($('#ctarget').value);
    if (!(base > 0)) throw new Error('Enter a bet amount');
    if (!(target >= 1.01)) throw new Error('Set an auto cash-out of at least 1.01x for autobet');
    Object.assign(A, {
      on: true, stopping: false, base, bet: base, target, played: 0, profit: 0, placedRound: null, countedRound: null,
      count: Math.max(0, Math.floor(Number($('#acount').value) || 0)),
      stopW: Number($('#astopw').value) || 0, stopL: Number($('#astopl').value) || 0,
      onWin: { mode: $('#awin').value, pct: Number($('#awinp').value) || 0 },
      onLoss: { mode: $('#aloss').value, pct: Number($('#alossp').value) || 0 },
    });
    lockPanel(true); showStats(); updateButton();
    const r = L.st?.round;
    if (r?.phase === 'betting') onBettingOpen(r); // else it starts with the next round
  }

  function stopAuto(why) {
    if (!A.on) return;
    A.on = false; A.stopping = false;
    if (!canvas.isConnected) return;
    lockPanel(false);
    $('#camt').value = A.base.toFixed(2);
    showStats(); updateButton();
    toast(why);
  }

  // Counts each autobet round once, when our bet in it is settled (cash-out or crash).
  function trackAuto() {
    if (!A.on || A.placedRound == null || A.countedRound === A.placedRound) return;
    const { round: r, lastCrash: lc } = L.st;
    const me = r.id === A.placedRound && L.st.me?.settled ? L.st.me : lc?.id === A.placedRound ? lc.me : null;
    if (!me) return;
    A.countedRound = A.placedRound;
    A.played++;
    A.profit += me.payout - me.amount;
    const rule = me.payout > 0 ? A.onWin : A.onLoss;
    A.bet = rule.mode === 'reset' ? A.base : Math.round(A.bet * (1 + rule.pct / 100) * 100) / 100;
    A.bet = Math.max(A.bet, state.cfg.minBet / 100);
    showStats();
    if (A.stopping) return stopAuto('Autobet stopped');
    if (A.count && A.played >= A.count) return stopAuto(`Autobet finished ${A.count} bets`);
    if (A.stopW && A.profit >= A.stopW * 100) return stopAuto('Profit target reached');
    if (A.stopL && -A.profit >= A.stopL * 100) return stopAuto('Loss limit reached');
  }

  // ---------------------------------------------------------------- panels
  function renderResult() {
    const { me, round: r, lastCrash: lc } = L.st;
    // While bets are open, your result from the round that just crashed stays up until you bet again.
    const shown = me || (r.phase === 'betting' && lc?.me ? { ...lc.me, settled: true, crashPoint: lc.crashPoint } : null);
    const key = shown ? `${r.id}:${!!me}:${shown.settled}:${r.phase}` : 'none';
    if (L.resultShown === key) return;
    L.resultShown = key;
    if (!shown) { cres.textContent = ''; return; }
    if (shown.cashedOutAt) cres.innerHTML = `<span class="win">Cashed out at ${shown.cashedOutAt.toFixed(2)}x · won ◎ ${coins(shown.payout)}</span>`;
    else if (shown.settled) cres.innerHTML = `<span class="lose">Crashed${shown.crashPoint ? ` at ${shown.crashPoint.toFixed(2)}x` : ''} · −◎ ${coins(shown.amount)}</span>`;
    else cres.innerHTML = `<span class="muted">◎ ${coins(me.amount)} on this round${me.autoCashout ? ` · auto cash-out ${me.autoCashout.toFixed(2)}x` : ''}</span>`;
  }

  function renderPlayers() {
    const { bets, round: r } = L.st;
    const total = bets.reduce((s, b) => s + b.amount, 0);
    setHtml($('#cpsum'), bets.length ? `${bets.length} · ◎ ${coins(total)}` : '');
    setHtml($('#cplist'), bets.length ? bets.map((b) => {
      const status = b.cashedOutAt ? 'win' : b.payout === 0 ? 'lose' : '';
      const right = b.cashedOutAt ? `${b.cashedOutAt.toFixed(2)}x · ◎ ${coins(b.payout)}` : status === 'lose' ? 'Crashed' : r.phase === 'running' ? 'Flying' : '';
      return `<li class="${status}${b.mine ? ' mine' : ''}"><span class="n">${esc(b.name)}</span><span class="a">◎ ${coins(b.amount)}</span><span class="o">${right}</span></li>`;
    }).join('') : '<li class="empty muted">No bets yet this round</li>');
  }
  // With bots playing, the state changes a few times a second: only touch the DOM when the HTML changed.
  function setHtml(el, html) { if (el.dataset.h !== html) { el.dataset.h = html; el.innerHTML = html; } }

  function renderHistory() {
    const list = L.st.history.map((h) => h.crashPoint);
    setHtml($('#chist'), list.slice(0, 18).map((m) => `<span class="crash-pill ${m >= 10 ? 'hi' : m >= 2 ? 'ok' : 'lo'}">${m.toFixed(2)}x</span>`).join(''));
  }

  // ---------------------------------------------------------------- drawing
  const dpr = () => devicePixelRatio || 1;
  // Reading canvas.clientWidth every frame forced a layout right after the HUD changed: measure on resize only.
  const box = { w: 0, h: 0 };
  const ro = new ResizeObserver(([e]) => { box.w = e.contentRect.width; box.h = e.contentRect.height; });
  ro.observe(canvas);
  function resize() {
    if (!box.w) { box.w = canvas.clientWidth; box.h = canvas.clientHeight; }
    const w = Math.round(box.w * dpr()), h = Math.round(box.h * dpr());
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  }
  const niceStep = (range, lines, steps) => steps.find((s) => range / s <= lines) || steps[steps.length - 1];

  function boom() {
    const p = L.tip || { x: 0, y: 0 };
    const k = dpr();
    for (let i = 0; i < 90; i++) {
      const a = Math.random() * Math.PI * 2, sp = (1 + Math.random() * 7) * k;
      particles.push({ x: p.x, y: p.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 1, decay: 0.012 + Math.random() * 0.02, size: (2 + Math.random() * 4) * k, color: ['#ffd23f', '#ff8c2b', '#ff4d4d', '#fff3b0'][i % 4] });
    }
  }

  // CrashX rocket: a tall stainless-steel ship (our own drawing, no logos), nose along +x. Units are ~1 px at
  // scale 1; it is 54 long and 9.6 wide with steel sheen, a dark heat-shield belly, forward and aft flaps and
  // a blue-white methalox flame.
  function drawRocket(x, y, angle, scale, t) {
    ctx.save();
    ctx.translate(x, y); ctx.rotate(angle); ctx.scale(scale, scale);
    const R = 4.8, tail = -30, nose = 24, ogive = 13;
    // Flame: soft orange plume with a blue-white core.
    const fl = 18 + Math.sin(t / 37) * 4 + Math.random() * 5;
    const plume = ctx.createLinearGradient(tail, 0, tail - fl * 1.5, 0);
    plume.addColorStop(0, 'rgba(255,190,110,.9)'); plume.addColorStop(0.45, 'rgba(255,120,50,.45)'); plume.addColorStop(1, 'rgba(255,80,30,0)');
    ctx.fillStyle = plume;
    ctx.beginPath(); ctx.moveTo(tail + 1, -R + 0.6); ctx.quadraticCurveTo(tail - fl * 1.6, 0, tail + 1, R - 0.6); ctx.closePath(); ctx.fill();
    const core = ctx.createLinearGradient(tail, 0, tail - fl, 0);
    core.addColorStop(0, '#ffffff'); core.addColorStop(0.35, '#bfe0ff'); core.addColorStop(1, 'rgba(110,170,255,0)');
    ctx.fillStyle = core;
    ctx.beginPath(); ctx.moveTo(tail + 1, -R * 0.55); ctx.quadraticCurveTo(tail - fl, 0, tail + 1, R * 0.55); ctx.closePath(); ctx.fill();
    // Aft flaps (behind the body).
    ctx.fillStyle = '#8f969f'; ctx.strokeStyle = '#4b5058'; ctx.lineWidth = 0.5;
    for (const sgn of [-1, 1]) {
      ctx.beginPath(); ctx.moveTo(tail + 1, sgn * R); ctx.lineTo(tail + 2, sgn * (R + 4.6)); ctx.lineTo(tail + 9, sgn * (R + 4.6)); ctx.lineTo(tail + 13, sgn * R); ctx.closePath(); ctx.fill(); ctx.stroke();
    }
    // Forward flaps near the nose.
    for (const sgn of [-1, 1]) {
      ctx.beginPath(); ctx.moveTo(nose - ogive - 6, sgn * R); ctx.lineTo(nose - ogive - 5, sgn * (R + 2.8)); ctx.lineTo(nose - ogive + 1, sgn * (R + 2.4)); ctx.lineTo(nose - ogive + 4, sgn * (R - 0.6)); ctx.closePath(); ctx.fill(); ctx.stroke();
    }
    // Body: a steel cylinder that tapers into an ogive nose.
    const steel = ctx.createLinearGradient(0, -R, 0, R);
    steel.addColorStop(0, '#7b828b'); steel.addColorStop(0.22, '#e9edf2'); steel.addColorStop(0.38, '#ffffff');
    steel.addColorStop(0.62, '#b8bec7'); steel.addColorStop(1, '#5f656d');
    ctx.fillStyle = steel;
    const hull = () => {
      ctx.beginPath(); ctx.moveTo(tail, -R); ctx.lineTo(nose - ogive, -R);
      ctx.bezierCurveTo(nose - ogive * 0.45, -R, nose - 1.5, -R * 0.55, nose, 0);
      ctx.bezierCurveTo(nose - 1.5, R * 0.55, nose - ogive * 0.45, R, nose - ogive, R);
      ctx.lineTo(tail, R); ctx.closePath();
    };
    hull(); ctx.fill();
    // Heat-shield belly: dark tiles along the lower side.
    ctx.save(); hull(); ctx.clip();
    ctx.fillStyle = 'rgba(28,31,36,.92)'; ctx.fillRect(tail, R * 0.28, nose - tail, R);
    ctx.strokeStyle = 'rgba(255,255,255,.07)'; ctx.lineWidth = 0.35;
    for (let px = tail + 2; px < nose; px += 2.4) { ctx.beginPath(); ctx.moveTo(px, R * 0.28); ctx.lineTo(px, R); ctx.stroke(); }
    // Ring seams between the steel barrel sections.
    ctx.strokeStyle = 'rgba(40,44,50,.28)'; ctx.lineWidth = 0.45;
    for (let px = tail + 6; px < nose - ogive; px += 6) { ctx.beginPath(); ctx.moveTo(px, -R); ctx.lineTo(px, R); ctx.stroke(); }
    ctx.restore();
    hull(); ctx.strokeStyle = 'rgba(30,34,40,.55)'; ctx.lineWidth = 0.6; ctx.stroke();
    // Engine skirt.
    ctx.fillStyle = '#3a3f46'; ctx.fillRect(tail - 1.4, -R + 0.9, 1.6, 2 * R - 1.8);
    ctx.restore();
  }

  function frame(now) {
    if (!canvas.isConnected) return ro.disconnect(); // view left: stop the loop
    requestAnimationFrame(frame);
    resize();
    const k = dpr(), W = canvas.width, H = canvas.height;
    const r = L.st?.round, me = L.st?.me, lc = L.st?.lastCrash;
    const phase = r?.phase || 'betting';
    const sNow = serverNow();
    // While bets are open the last round's crash stays on screen (a brand-new server has none yet).
    const crashed = phase === 'betting' && !!lc;
    const flying = phase === 'running';
    // The flight runs on the server's clock. Once crashed, the curve stops at the crash.
    let elapsed = 0;
    if (flying) elapsed = Math.max(0, sNow - r.startedAt);
    else if (crashed) elapsed = lc.crashedAt - lc.startedAt;
    const exact = Math.exp(G * elapsed);
    const m = crashed ? lc.crashPoint : multAt(elapsed);
    const shownBet = crashed ? lc.me : me; // whose cash-out marker to draw
    const cashedAt = shownBet?.cashedOutAt;

    ctx.save();
    if (now < L.shakeUntil) { const s = ((L.shakeUntil - now) / 450) * 8 * k; ctx.translate((Math.random() - 0.5) * s, (Math.random() - 0.5) * s); }

    const sky = ctx.createRadialGradient(W * 0.8, H * 0.1, 0, W * 0.6, H * 0.4, W);
    sky.addColorStop(0, crashed ? '#3a1420' : '#2a1d55'); sky.addColorStop(1, '#0b0d16');
    ctx.fillStyle = sky; ctx.fillRect(-20, -20, W + 40, H + 40);
    const speed = flying ? Math.min(0.012, 0.0008 + G * exact * 6) : 0.0002;
    for (const s of stars) {
      s.x -= speed * s.z; s.y += speed * s.z * 0.55;
      if (s.x < 0) s.x += 1; if (s.y > 1) s.y -= 1;
      ctx.fillStyle = `rgba(255,255,255,${0.25 + s.z * 0.6})`;
      const len = flying ? Math.min(14, speed * 900 * s.z) * k : 0;
      if (len > 1.5) { ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = s.z * 1.4 * k; ctx.beginPath(); ctx.moveTo(s.x * W, s.y * H); ctx.lineTo(s.x * W + len, s.y * H - len * 0.55); ctx.stroke(); } else ctx.fillRect(s.x * W, s.y * H, s.z * 1.8 * k, s.z * 1.8 * k);
    }

    // axes: time on x, multiplier on y, both rescale as the round grows
    const Lm = 48 * k, B = 30 * k, T = 20 * k, R = 30 * k;
    const tMax = Math.max(10000, elapsed * 1.2), mMax = Math.max(2, exact * 1.25);
    const X = (ms) => Lm + ((W - Lm - R) * ms) / tMax;
    const Y = (mm) => H - B - ((H - B - T) * (mm - 1)) / (mMax - 1);
    ctx.font = `${11 * k}px Verdana, Geneva, sans-serif`; ctx.fillStyle = 'rgba(200,205,225,.55)'; ctx.strokeStyle = 'rgba(255,255,255,.06)'; ctx.lineWidth = k;
    const ys = niceStep(mMax - 1, 5, [0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500]);
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (let mm = 1; mm <= mMax; mm += ys) { const y = Y(mm); ctx.beginPath(); ctx.moveTo(Lm, y); ctx.lineTo(W - R, y); ctx.stroke(); ctx.fillText(`${+mm.toFixed(1)}x`, Lm - 8 * k, y); }
    const xs = niceStep(tMax / 1000, 6, [2, 5, 10, 15, 30, 60]);
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (let s = xs; s * 1000 <= tMax; s += xs) { const x = X(s * 1000); ctx.beginPath(); ctx.moveTo(x, T); ctx.lineTo(x, H - B); ctx.stroke(); ctx.fillText(`${s}s`, x, H - B + 8 * k); }

    const pts = [];
    for (let i = 0; i <= 90; i++) { const ms = (elapsed * i) / 90; pts.push([X(ms), Y(Math.exp(G * ms))]); }
    const tip = { x: pts[pts.length - 1][0], y: pts[pts.length - 1][1] };
    L.tip = tip;
    const hot = crashed ? '#ff4d5e' : cashedAt ? '#2fbf71' : '#ffb020';
    if (elapsed > 0) {
      const area = ctx.createLinearGradient(0, tip.y, 0, H - B);
      area.addColorStop(0, hot + '55'); area.addColorStop(1, hot + '00');
      ctx.beginPath(); ctx.moveTo(X(0), H - B); pts.forEach(([x, y]) => ctx.lineTo(x, y)); ctx.lineTo(tip.x, H - B); ctx.closePath();
      ctx.fillStyle = area; ctx.fill();
      const line = ctx.createLinearGradient(X(0), 0, tip.x, 0);
      line.addColorStop(0, crashed ? '#8a2a3a' : '#f5b301'); line.addColorStop(1, hot);
      ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.strokeStyle = line; ctx.lineWidth = 4 * k; ctx.lineCap = 'round'; ctx.shadowColor = hot; ctx.shadowBlur = 18 * k; ctx.stroke(); ctx.shadowBlur = 0;
    }
    // everyone's cash-outs as small dots, yours with a label
    if (flying || crashed) {
      if (flying) for (const b of L.st.bets) {
        if (!b.cashedOutAt || b.mine) continue;
        ctx.fillStyle = 'rgba(47,191,113,.7)'; ctx.beginPath(); ctx.arc(X(msTo(b.cashedOutAt)), Y(b.cashedOutAt), 3.5 * k, 0, Math.PI * 2); ctx.fill();
      }
      if (cashedAt) {
        const cx = X(msTo(cashedAt)), cy = Y(cashedAt);
        ctx.fillStyle = '#2fbf71'; ctx.beginPath(); ctx.arc(cx, cy, 6 * k, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 2 * k; ctx.stroke();
        ctx.font = `700 ${12 * k}px Verdana, Geneva, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
        ctx.fillText(`${cashedAt.toFixed(2)}x · ◎ ${coins(shownBet.payout)}`, cx, cy - 10 * k);
      }
    }
    if (!crashed) {
      const [px, py] = pts[Math.max(0, pts.length - 4)];
      const angle = elapsed > 0 ? Math.atan2(tip.y - py, tip.x - px) : -0.5;
      if (flying) for (let i = 0; i < 2; i++) particles.push({ x: tip.x - Math.cos(angle) * (Math.min(27, -42 + elapsed * 0.035) + 48) * k, y: tip.y - Math.sin(angle) * (Math.min(27, -42 + elapsed * 0.035) + 48) * k, vx: -Math.cos(angle) * 2 * k + (Math.random() - 0.5) * k, vy: -Math.sin(angle) * 2 * k + (Math.random() - 0.5) * k, life: 0.8, decay: 0.03, size: (2 + Math.random() * 3) * k, color: Math.random() < 0.4 ? '#ffb070' : '#c9d2e0' });
      // On the pad the whole ship sits ahead of the curve's start; in flight its nose leads the curve.
      const back = Math.min(27, -42 + elapsed * 0.035) * k;
      drawRocket(tip.x - Math.cos(angle) * back, tip.y - Math.sin(angle) * back, angle, 1.4 * k, now);
    }
    for (const p of particles) {
      p.x += p.vx; p.y += p.vy; p.vx *= 0.97; p.vy *= 0.97; p.life -= p.decay;
      ctx.globalAlpha = Math.max(0, p.life); ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.size * Math.max(0.3, p.life), 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
    particles = particles.filter((p) => p.life > 0);
    if (crashed && now - L.endedAt < 160) { ctx.fillStyle = `rgba(255,80,80,${0.25 * (1 - (now - L.endedAt) / 160)})`; ctx.fillRect(0, 0, W, H); }
    ctx.restore();

    // HUD
    if (!r) { cm.textContent = '…'; return; }
    if (phase === 'betting') {
      // One countdown: the crashed screen doubles as the betting window for the next round.
      const left = Math.max(0, r.bettingEndsAt - sNow);
      const sub = `${me ? 'You\'re in · ' : ''}Next round in ${(left / 1000).toFixed(1)}s`;
      if (crashed) setHud('crash-mult bust', `<small>CRASHED</small>${lc.crashPoint.toFixed(2)}x`, sub, true);
      else setHud('crash-mult wait', `${(left / 1000).toFixed(1)}s`, me ? 'You\'re in. Launching soon' : 'Place your bets');
      ctimer.classList.remove('hidden');
      const bw = `${Math.min(100, (left / (L.st.bettingSeconds * 1000)) * 100).toFixed(2)}%`;
      if (cbar.style.width !== bw) cbar.style.width = bw;
      cm.style.transform = '';
    } else {
      ctimer.classList.add('hidden');
      setHud('crash-mult' + (cashedAt ? ' cashed' : m >= 10 ? ' hot' : m >= 2 ? ' warm' : ''), `${m.toFixed(2)}x`,
        cashedAt ? `You cashed out at ${cashedAt.toFixed(2)}x` : me && !me.settled ? (me.autoCashout ? `Auto cash-out at ${me.autoCashout.toFixed(2)}x` : 'Cash out before it crashes') : 'Round in progress');
      cm.style.transform = `scale(${1 + Math.min(0.25, Math.log10(exact) * 0.12)})`;
      if (me && !me.settled) updateButton();
    }
  }
  function setHud(cls, main, sub, html = false) {
    if (cm.className !== cls) cm.className = cls;
    if (html ? cm.innerHTML !== main : cm.textContent !== main) html ? (cm.innerHTML = main) : (cm.textContent = main);
    if (csub.textContent !== sub) csub.textContent = sub;
  }

  if (A.on) { setMode('auto'); lockPanel(true); $('#ctarget').value = A.target.toFixed(2); showStats(); }
  requestAnimationFrame(frame);
  updateButton();
  pollLoop();
}
