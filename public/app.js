// Coins Casino front end: plain JS, hash routing, no build step.
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const coins = (cents) => (cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const state = { me: null, cfg: null };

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
  startChat.refresh?.();
  const el = $('#account'), right = $('#account-right');
  document.body.classList.toggle('signed-in', !!state.me);
  document.body.classList.toggle('is-admin', !!state.me?.isAdmin);
  if (!state.me) {
    closeBalanceMenu();
    el.innerHTML = '';
    right.innerHTML = `<a href="#/login" class="btn-ghost top-login">Log in</a><a href="#/signup"><button class="btn-primary">Sign up</button></a>`;
    return;
  }
  el.innerHTML = `<div class="wallet-group"><button class="balance bal-btn" id="bal-btn" aria-haspopup="dialog" aria-expanded="${balanceMenu.el ? 'true' : 'false'}" title="Level and rakeback"><span class="coin-dot"></span>${coins(state.me.balance)}<svg class="caret" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button><a href="#/wallet"><button class="btn-primary">Wallet</button></a></div>`;
  $('#bal-btn').addEventListener('click', toggleBalanceMenu);
  right.innerHTML = `<a href="#/bonuses" class="icon-btn" title="Bonuses" aria-label="Bonuses"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="3" y="8" width="18" height="13" rx="2"/><path d="M12 8v13M3 12h18M12 8c-2-4-6-4-6-1s6 1 6 1 6 2 6-1-4-3-6 1"/></svg></a>
    <a href="#/profile" class="profile-btn" title="Profile">${avatarHtml(state.me.avatar, 28)}<span>${esc(state.me.firstName)}</span>${levelBadge(state.me.level?.level)}</a>`;
}

function amountInput(id, value = '1.00') {
  return `<label>Bet amount (Coins)
    <div class="amount-tools"><input id="${id}" type="number" step="0.01" min="0.1" value="${value}" style="width:130px">
    <button data-mul="0.5">½</button><button data-mul="2">2×</button><button data-max>Max</button></div></label>`;
}
// Bet amount for the left bet panel: the input with ½ / 2× / Max attached. wireAmount() wires it the same way.
function panelAmount(id, value = '1.00', label = 'Bet amount') {
  return `<div class="pa"><div class="pa-head"><span>${label}</span><span class="pa-unit">Coins</span></div>
    <div class="pa-field amount-tools"><span class="coin-dot"></span><input id="${id}" type="number" step="0.01" min="0.1" value="${value}" aria-label="${label}">
    <button data-mul="0.5">½</button><button data-mul="2">2×</button><button data-max>Max</button></div></div>`;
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

// viewCrash lives in crash.js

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
    <div class="game-layout">
    <div class="card game-stage dice-stage"><h1>Dice</h1>
      <div class="dice-roll${d.last == null ? ' idle' : ''}" id="droll">${(d.last ?? 50).toFixed(2)}</div>
      <div class="dice-track">
        <div class="dice-bar" id="dbar"></div>
        <input type="range" id="dslider" min="0" max="99.99" step="0.01">
        <div class="dice-marker hidden" id="dmark"></div>
      </div>
      <div class="dice-scale"><span>0</span><span>25</span><span>50</span><span>75</span><span>100</span></div>
      <div class="history" id="dhist"></div>
      <p class="muted dice-info">Roll is 0.00–99.99. Drag the line to set your risk: the smaller your winning zone, the higher the payout. Every win pays at least ${diceOdds('under', maxChance).multiplier.toFixed(2)}x. ${(100 * (1 - state.cfg.dice.houseEdge)).toFixed(0)}% RTP on every setting.</p>
    </div>
    <div class="card bet-panel dice-panel">
      <div class="row dice-top">
        <div class="dseg" id="dmode"><button data-mode="manual" class="on">Manual</button><button data-mode="auto">Auto</button></div>
        <div class="dseg" id="dspeed">${Object.keys(SPEEDS).map((s) => `<button data-speed="${s}" class="${s === d.speed ? 'on' : ''}">${s[0].toUpperCase() + s.slice(1)}</button>`).join('')}</div>
      </div>
      ${panelAmount('damt')}
      <div class="dice-fields">
        <label>Multiplier<input id="dmul" type="number" step="0.01" min="1.01"></label>
        <label>Win chance %<input id="dchance" type="number" step="0.01"></label>
        <label class="dice-target"><span id="dtlabel">Roll over</span><span class="dice-target-row"><input id="dtarget" type="number" step="0.01"><button id="dflip" type="button" title="Switch between roll over and roll under" aria-label="Flip roll over and roll under">⇄</button></span></label>
      </div>
      <div class="quick-grid quick-mults">
        ${[1.1, 1.5, 2, 3, 5, 10, 50, 100].map((m) => `<button class="chip" data-qm="${m}">${m}x</button>`).join('')}
      </div>
      <div class="dice-auto hidden" id="dauto">
        <label>Number of bets<input id="dacount" type="number" min="0" step="1" value="0" placeholder="0 = until stopped"></label>
        <label>On win<div class="split"><select id="dawin"><option value="reset">Reset bet</option><option value="inc">Increase by</option></select><input id="dawinp" type="number" min="0" step="1" value="0"><span>%</span></div></label>
        <label>On loss<div class="split"><select id="daloss"><option value="reset">Reset bet</option><option value="inc">Increase by</option></select><input id="dalossp" type="number" min="0" step="1" value="0"><span>%</span></div></label>
        <label>Stop on profit<input id="dastopw" type="number" min="0" step="0.01" placeholder="Off"></label>
        <label>Stop on loss<input id="dastopl" type="number" min="0" step="0.01" placeholder="Off"></label>
      </div>
      <div class="profit-box"><span>Payout on win</span><b class="num" id="dprofit"></b></div>
      <button class="btn-primary panel-go" id="dgo">Roll</button>
      <div class="crash-stats hidden" id="dstats"></div>
      <div class="result" id="dres"></div>
    </div>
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
    $('#dprofit').textContent = coins(Math.floor(Math.round(amt * 100) * multiplier));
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
  // Spins the big number through random values and slides the arrow, then lands on the result.
  function animate(r) {
    const ms = SPEEDS[d.speed];
    mark.classList.remove('hidden');
    mark.style.transition = ms ? `left ${ms}ms cubic-bezier(.2,.8,.3,1)` : 'none';
    mark.className = 'dice-marker rolling';
    mark.style.left = `${r.roll}%`;
    rollEl.className = 'dice-roll rolling';
    const finish = () => {
      rollEl.textContent = r.roll.toFixed(2);
      mark.title = r.roll.toFixed(2);
      rollEl.className = 'dice-roll ' + (r.win ? 'win' : 'lose');
      mark.className = 'dice-marker ' + (r.win ? 'win' : 'lose');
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
          rollEl.textContent = val;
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
        A.bet = Math.max(A.bet, state.cfg.minBet / 100);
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
  // Milliseconds a ball takes to fall one row.
  const SPEEDS = { slow: 300, normal: 200, fast: 110 };
  p.speed ||= 'normal';
  const maxBalls = state.cfg.plinko.maxBalls || 100;
  const boards = state.cfg.plinko;
  v.innerHTML = `
    <div class="game-layout">
    <div class="card game-stage"><h1>Plinko</h1>
      <div class="row" style="justify-content:space-between">
        <div class="tabs">
          <button data-mode="normal">Normal</button>
          <button data-mode="extreme">Extreme · 10,000x</button>
        </div>
        <div class="dseg" id="pspeed" title="Ball speed">${Object.keys(SPEEDS).map((k) => `<button data-speed="${k}" class="${k === p.speed ? 'on' : ''}">${k[0].toUpperCase() + k.slice(1)}</button>`).join('')}</div>
      </div>
      <div class="plinko-wrap"><canvas id="pc"></canvas><div class="plinko-slots" id="pslots"></div></div>
      <div class="history" id="phist"></div>
    </div>
    <div class="card bet-panel plinko-panel">
      ${panelAmount('pamt')}
      <div class="dice-fields">
        <label id="priskl">Risk<select id="prisk"><option value="easy">Easy</option><option value="normal">Normal</option><option value="hard">Hard</option></select></label>
        <label id="prowsl">Rows<select id="prows">${Object.keys(boards.normal).map((r) => `<option>${r}</option>`).join('')}</select></label>
      </div>
      <div class="pa"><div class="pa-head"><span>Balls per drop</span></div>
        <div class="balls-row"><input id="pballs" type="number" min="1" max="${maxBalls}" step="1" value="${p.balls}" aria-label="Balls per drop">
        ${[1, 5, 10, 25, 50, 100].filter((n) => n <= maxBalls).map((n) => `<button data-balls="${n}">${n}</button>`).join('')}</div></div>
      <div class="muted" id="ptotal"></div>
      <button class="btn-primary panel-go" id="pgo">Drop ball</button>
      <div class="result" id="pres"></div>
      <p class="muted panel-hint" id="pinfo"></p>
    </div>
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
    let landed = false;
    for (let i = balls.length - 1; i >= 0; i--) {
      const b = balls[i];
      const t = (now - b.start) / b.step;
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
  // Speed applies to the next drop; balls already falling keep their speed.
  v.querySelectorAll('#pspeed button').forEach((b) => b.addEventListener('click', () => {
    p.speed = b.dataset.speed;
    v.querySelectorAll('#pspeed button').forEach((x) => x.classList.toggle('on', x === b));
  }));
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
    // Stagger the drops: quicker for big batches so 100 balls don't take forever. Scales with ball speed.
    const step = SPEEDS[p.speed] || SPEEDS.normal;
    const gap = Math.max(40, Math.min(160, 3000 / r.drops.length)) * (step / SPEEDS.fast);
    const now = performance.now();
    let paid = 0, landedN = 0;
    const landings = r.drops.map((dr, i) => new Promise((done) => {
      balls.push({ path: dr.path, start: now + i * gap, step, extreme: dr.mode === 'extreme', done });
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
    await refreshMe(); location.hash = '#/';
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
const routes = { lobby: viewLobby, roulette: viewRoulette, crash: viewCrash, dice: viewDice, plinko: viewPlinko, blackjack: viewBlackjack, baccarat: viewBaccarat, login: viewLogin, signup: viewSignup, wallet: viewWallet, profile: viewProfile, bonuses: viewBonuses, admin: viewAdmin, stats: (v) => viewStats(v) }; // viewStats lives in admin-stats.js
// Sidebar drawer on small screens and the game search box in the top bar.
function wireShell() {
  $('#menu-btn').addEventListener('click', () => document.body.classList.toggle('side-open'));
  $('#side-scrim').addEventListener('click', () => document.body.classList.remove('side-open'));
  const search = $('#game-search');
  const go = () => {
    const q = search.value.trim().toLowerCase();
    const hit = ['roulette', 'crash', 'blackjack', 'baccarat', 'dice', 'plinko'].find((g) => q && g.startsWith(q));
    if (hit) { location.hash = '#/' + hit; search.value = ''; search.blur(); }
  };
  search.addEventListener('change', go);
  search.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
}

async function route() {
  // #/name or #/name/sub (e.g. #/profile/limits)
  const [name = 'lobby', sub] = (location.hash.replace(/^#\/?/, '').split('?')[0] || 'lobby').split('/');
  const fn = routes[name] || viewLobby; // viewLobby lives in lobby.js
  document.querySelectorAll('.side-nav a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === (name === 'lobby' ? '#/' : '#/' + name)));
  document.body.classList.remove('side-open');
  window.scrollTo(0, 0);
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
  startChat(); // chat.js
  wireShell();
  addEventListener('hashchange', route);
  route();
})();
