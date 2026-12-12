// Mines, Limbo and Towers. Bet panel on the left like Dice and Plinko, each with Manual and Auto modes.
// Server code: src/games/mines.js, limbo.js, towers.js (shared round engine in steps.js).

// ------------------------------------------------------------------ shared bits
const OG_GEM = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h12l4 6-10 12L2 9z" fill="#35c27d"/><path d="M2 9h20M8 3l4 18 4-18M6 3l2 6 4-6 4 6 2-6" fill="none" stroke="#1d8a55" stroke-width="1.2" stroke-linejoin="round"/></svg>';
const OG_MINE = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="13" r="7.5" fill="#ef4b5a"/><path d="M12 2.5v3M12 20.5v1M3.5 13h-1M21.5 13h-1M5.6 6.6l1.6 1.6M18.4 6.6l-1.6 1.6" stroke="#ef4b5a" stroke-width="2" stroke-linecap="round"/><circle cx="9.5" cy="10.5" r="2" fill="#ffd0d4"/></svg>';
const OG_SKULL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5c-5 0-8.5 3.4-8.5 8 0 2.6 1.2 4.6 3 5.8V20a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-3.7c1.8-1.2 3-3.2 3-5.8 0-4.6-3.5-8-8.5-8z" fill="#ef4b5a"/><circle cx="8.5" cy="11.5" r="2.2" fill="#3a0d12"/><circle cx="15.5" cy="11.5" r="2.2" fill="#3a0d12"/><path d="M12 14.5l-1.2 2.2h2.4z" fill="#3a0d12"/></svg>';
const OG_COIN = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="#f2b632"/><circle cx="12" cy="12" r="6.2" fill="none" stroke="#c48f00" stroke-width="1.6"/><path d="M12 8.5v7" stroke="#c48f00" stroke-width="1.8" stroke-linecap="round"/></svg>';
const ogMul = (m) => (m >= 1e6 ? `${(m / 1e6).toFixed(m % 1e6 ? 2 : 0)}M` : m >= 1e4 ? `${Math.floor(m).toLocaleString()}` : m.toFixed(2)) + 'x';

// Manual / Auto toggle markup for the top of a panel.
const ogModeSeg = (id) => `<div class="dseg" id="${id}"><button data-mode="manual" class="on">Manual</button><button data-mode="auto">Auto</button></div>`;

// Autobet settings, same fields as Dice.
function ogAutoFields(p) {
  return `<div class="dice-auto hidden" id="${p}auto">
    <label>Number of bets<input id="${p}acount" type="number" min="0" step="1" value="0" placeholder="0 = until stopped"></label>
    <label>On win<div class="split"><select id="${p}awin"><option value="reset">Reset bet</option><option value="inc">Increase by</option></select><input id="${p}awinp" type="number" min="0" step="1" value="0"><span>%</span></div></label>
    <label>On loss<div class="split"><select id="${p}aloss"><option value="reset">Reset bet</option><option value="inc">Increase by</option></select><input id="${p}alossp" type="number" min="0" step="1" value="0"><span>%</span></div></label>
    <label>Stop on profit<input id="${p}astopw" type="number" min="0" step="0.01" placeholder="Off"></label>
    <label>Stop on loss<input id="${p}astopl" type="number" min="0" step="0.01" placeholder="Off"></label>
  </div>`;
}

// Runs autobet: calls play(amount) until stopped, a limit is hit or a bet fails. play() resolves to { win, payout }.
// A = shared { on, stopping } object the caller's button reads. lock(true/false) disables the caller's inputs.
async function ogRunAuto({ p, A, play, lock, paint, alive, pauseMs = 350 }) {
  const amt = $(`#${p}amt`);
  const base = Number(amt.value);
  const count = Math.max(0, Math.floor(Number($(`#${p}acount`).value) || 0));
  const stopW = Number($(`#${p}astopw`).value) || 0, stopL = Number($(`#${p}astopl`).value) || 0;
  const onWin = { mode: $(`#${p}awin`).value, pct: Number($(`#${p}awinp`).value) || 0 };
  const onLoss = { mode: $(`#${p}aloss`).value, pct: Number($(`#${p}alossp`).value) || 0 };
  Object.assign(A, { on: true, stopping: false, played: 0, profit: 0, bet: base });
  lock(true);
  const stats = $(`#${p}stats`);
  stats.classList.remove('hidden');
  const showStats = () => { stats.innerHTML = `<span>Bets <b>${A.played}${count ? ' / ' + count : ''}</b></span><span>Profit <b class="${A.profit >= 0 ? 'pos' : 'neg'}">${A.profit >= 0 ? '+' : '−'}${coins(Math.abs(A.profit))}</b></span><span>Next bet <b>${A.bet.toFixed(2)}</b></span>`; };
  showStats(); paint();
  let why = 'Autobet stopped';
  try {
    while (A.on && !A.stopping && alive()) {
      const t0 = performance.now();
      amt.value = A.bet.toFixed(2);
      const r = await play(A.bet);
      A.played++;
      A.profit += r.payout - Math.round(A.bet * 100);
      const rule = r.win ? onWin : onLoss;
      A.bet = rule.mode === 'reset' ? base : Math.round(A.bet * (1 + rule.pct / 100) * 100) / 100;
      A.bet = Math.max(A.bet, state.cfg.minBet / 100);
      showStats();
      if (count && A.played >= count) { why = `Autobet finished ${count} bets`; break; }
      if (stopW && A.profit >= stopW * 100) { why = 'Profit target reached'; break; }
      if (stopL && -A.profit >= stopL * 100) { why = 'Loss limit reached'; break; }
      await sleep(Math.max(120, pauseMs - (performance.now() - t0)));
    }
  } catch (e) {
    why = `Autobet stopped: ${e.message}`;
  } finally {
    A.on = false; A.stopping = false;
    if (alive()) { lock(false); amt.value = base.toFixed(2); paint(); toast(why); }
  }
}

function ogWireMode(v, id, A, onChange) {
  v.querySelectorAll(`#${id} button`).forEach((b) => b.addEventListener('click', () => {
    if (A.on || A.busy) return;
    A.mode = b.dataset.mode;
    v.querySelectorAll(`#${id} button`).forEach((x) => x.classList.toggle('on', x === b));
    onChange();
  }));
}

// ------------------------------------------------------------------ Mines
function viewMines(v) {
  const N = state.cfg.mines?.tiles || 25;
  const m = state.minesUi ||= { mines: 3, autoTiles: [] };
  const A = { mode: 'manual', on: false, stopping: false, busy: false };
  let round = null; // the open (or last finished) round from the server
  v.innerHTML = `
    <div class="game-layout">
    <div class="card game-stage og-stage"><h1>Mines</h1>
      <div class="mines-grid" id="mgrid">${Array.from({ length: N }, (_, i) => `<button class="mtile" data-t="${i}" aria-label="Tile ${i + 1}"></button>`).join('')}</div>
      <div class="og-pop hidden" id="mpop"></div>
      <p class="muted og-info">Open gems, avoid mines. Every gem raises the multiplier; cash out whenever you like. ${(100 * (1 - state.cfg.mines.houseEdge)).toFixed(0)}% RTP at every step.</p>
    </div>
    <div class="card bet-panel og-panel">
      ${ogModeSeg('mmode')}
      ${panelAmount('mamt')}
      <div class="dice-fields">
        <label>Mines<select id="mmines">${Array.from({ length: N - 1 }, (_, i) => `<option ${i + 1 === m.mines ? 'selected' : ''}>${i + 1}</option>`).join('')}</select></label>
        <label>Gems<input id="mgems" readonly></label>
      </div>
      ${ogAutoFields('m')}
      <div class="profit-box" id="mprofitbox"><span id="mplabel">Next tile</span><b class="num" id="mprofit"></b></div>
      <button class="btn-primary panel-go" id="mgo">Bet</button>
      <button class="og-random hidden" id="mrand">Pick random tile</button>
      <div class="crash-stats hidden" id="mstats"></div>
    </div>
    </div>`;
  wireAmount('mamt');
  const grid = $('#mgrid'), btn = $('#mgo'), pop = $('#mpop');
  const alive = () => grid.isConnected;
  const ladder = (mines, k) => {
    if (k === 0) return 0;
    let p = 1;
    for (let i = 0; i < k; i++) p *= (N - mines - i) / (N - i);
    return Math.min(state.cfg.mines.maxMultiplier, Math.floor(((1 - state.cfg.mines.houseEdge) / p) * 100 + 1e-7) / 100);
  };
  const open = () => round && round.status === 'active';

  function paintGrid() {
    const picks = new Set(round?.picks || []);
    const layout = new Set(round?.layout || []);
    const done = round && round.status === 'settled';
    grid.querySelectorAll('.mtile').forEach((b) => {
      const t = Number(b.dataset.t);
      let cls = 'mtile', html = '';
      if (A.mode === 'auto' && !open() && m.autoTiles.includes(t)) cls += ' sel';
      if (picks.has(t) || (done && round.layout)) {
        const mine = layout.has(t) || (picks.has(t) && round.outcome === 'bust' && round.picks.at(-1) === t);
        html = mine ? OG_MINE : OG_GEM;
        cls += mine ? ' mine' : ' gem';
        if (!picks.has(t)) cls += ' dim';
        if (mine && round.picks.at(-1) === t && round.outcome === 'bust') cls += ' hit';
      }
      b.className = cls;
      b.innerHTML = html;
      b.disabled = A.on || (A.mode === 'manual' && (!open() || picks.has(t)));
    });
  }
  function paint() {
    const mines = round && open() ? round.mines : m.mines;
    $('#mgems').value = N - mines;
    const k = open() ? round.safe : A.mode === 'auto' ? m.autoTiles.length : 0;
    const amt = Number($('#mamt').value) || 0;
    if (open()) {
      $('#mplabel').textContent = `Profit (${ogMul(round.multiplier || 0)})`;
      $('#mprofit').textContent = coins(Math.floor(round.amount * (round.multiplier || 0)) - (round.safe ? round.amount : 0));
    } else if (A.mode === 'auto') {
      $('#mplabel').textContent = k ? `${k} tile${k > 1 ? 's' : ''} · ${ogMul(ladder(mines, k))}` : 'Pick tiles on the grid';
      $('#mprofit').textContent = k ? coins(Math.floor(Math.round(amt * 100) * ladder(mines, k))) : '';
    } else {
      $('#mplabel').textContent = 'First gem pays';
      $('#mprofit').textContent = ogMul(ladder(mines, 1));
    }
    $('#mauto').classList.toggle('hidden', A.mode !== 'auto');
    $('#mrand').classList.toggle('hidden', !(A.mode === 'manual' && open()));
    btn.classList.toggle('stop', A.on);
    btn.classList.toggle('cash', open() && round.safe > 0);
    if (A.on) { btn.textContent = A.stopping ? 'Stopping…' : 'Stop autobet'; btn.disabled = A.stopping; }
    else if (open()) {
      btn.textContent = round.safe ? `Cash out ${coins(Math.floor(round.amount * round.multiplier))}` : 'Pick a tile';
      btn.disabled = A.busy || !round.safe;
    } else { btn.textContent = A.mode === 'auto' ? 'Start autobet' : 'Bet'; btn.disabled = A.busy; }
    const lockSetup = A.on || open();
    ['#mmines', '#mamt'].forEach((s) => ($(s).disabled = lockSetup));
    v.querySelectorAll('.og-panel .amount-tools button, #mmode button').forEach((b) => (b.disabled = lockSetup));
    v.querySelectorAll('#mauto input, #mauto select').forEach((x) => (x.disabled = A.on));
    paintGrid();
  }
  function showPop() {
    if (round?.status === 'settled' && round.outcome === 'cashout') {
      pop.innerHTML = `<b>${ogMul(round.multiplier)}</b><span>${coins(round.payout)}</span>`;
      pop.classList.remove('hidden');
    } else pop.classList.add('hidden');
  }
  function apply(r) {
    round = r;
    if (r.balance != null) setBalance(r.balance);
    showPop(); paint();
  }

  $('#mmines').addEventListener('change', (e) => { m.mines = Number(e.target.value); m.autoTiles = m.autoTiles.slice(0, N - m.mines); paint(); });
  $('#mamt').addEventListener('input', paint);
  ogWireMode(v, 'mmode', A, () => { if (A.mode === 'auto' && !open()) round = null; pop.classList.add('hidden'); paint(); });

  const pick = guard(async (t) => {
    if (A.busy) return;
    A.busy = true;
    try { apply(await api('/api/games/mines/pick', { method: 'POST', body: { pick: t } })); } finally { A.busy = false; paint(); }
  });
  grid.addEventListener('click', (e) => {
    const b = e.target.closest('.mtile');
    if (!b || A.on) return;
    const t = Number(b.dataset.t);
    if (A.mode === 'auto' && !open()) {
      if (round) { round = null; pop.classList.add('hidden'); }
      const i = m.autoTiles.indexOf(t);
      if (i >= 0) m.autoTiles.splice(i, 1);
      else if (m.autoTiles.length < N - m.mines) m.autoTiles.push(t);
      paint();
      return;
    }
    if (open()) pick(t);
  });
  $('#mrand').addEventListener('click', () => {
    if (!open()) return;
    const free = [...Array(N).keys()].filter((t) => !round.picks.includes(t));
    pick(free[Math.floor(Math.random() * free.length)]);
  });

  btn.addEventListener('click', guard(async () => {
    if (needLogin()) return;
    if (A.on) { A.stopping = true; paint(); return; }
    if (open()) {
      A.busy = true;
      try { apply(await api('/api/games/mines/cashout', { method: 'POST' })); } finally { A.busy = false; paint(); }
      return;
    }
    if (A.mode === 'auto') {
      if (!m.autoTiles.length) throw new Error('Pick the tiles to open on the grid first');
      const tiles = [...m.autoTiles];
      return ogRunAuto({
        p: 'm', A, alive, paint, pauseMs: 600,
        lock: () => paint(),
        play: async (amount) => {
          const before = state.me.balance;
          setBalance(before - Math.round(amount * 100));
          const r = await api('/api/games/mines/auto', { method: 'POST', body: { amount: amount.toFixed(2), mines: m.mines, picks: tiles } });
          apply(r);
          return { win: r.outcome === 'cashout', payout: r.payout };
        },
      });
    }
    A.busy = true;
    pop.classList.add('hidden');
    try { apply(await api('/api/games/mines/start', { method: 'POST', body: { amount: $('#mamt').value, mines: m.mines } })); } finally { A.busy = false; paint(); }
  }));

  paint();
  if (state.me) api('/api/games/mines').then((r) => { if (alive() && r.round) { round = r.round; $('#mamt').value = (r.round.amount / 100).toFixed(2); paint(); } }).catch(() => {});
}

// ------------------------------------------------------------------ Limbo
function viewLimbo(v) {
  const cfg = state.cfg.limbo;
  const L = state.limbo ||= { target: 2, history: [] };
  const A = { mode: 'manual', on: false, stopping: false, busy: false };
  const chanceOf = (t) => ((1 - cfg.houseEdge) * 100) / t;
  v.innerHTML = `
    <div class="game-layout">
    <div class="card game-stage og-stage limbo-stage"><h1>Limbo</h1>
      <div class="history limbo-hist" id="lhist"></div>
      <div class="limbo-big idle" id="lbig">1.00x</div>
      <div class="limbo-target muted" id="ltgt"></div>
      <p class="muted og-info">Pick a target multiplier. If the result lands on or above it, you win target × bet. Win chance = ${(100 * (1 - cfg.houseEdge)).toFixed(0)}% ÷ target, so every target is ${(100 * (1 - cfg.houseEdge)).toFixed(0)}% RTP.</p>
    </div>
    <div class="card bet-panel og-panel">
      ${ogModeSeg('lmode')}
      ${panelAmount('lamt')}
      <div class="dice-fields">
        <label>Target multiplier<input id="ltarget" type="number" step="0.01" min="${cfg.minTarget}" max="${cfg.maxTarget}"></label>
        <label>Win chance %<input id="lchance" type="number" step="0.01"></label>
      </div>
      <div class="quick-grid quick-mults">${[1.5, 2, 3, 5, 10, 25, 100, 1000].map((x) => `<button class="chip" data-qm="${x}">${x >= 1000 ? x / 1000 + 'k' : x}x</button>`).join('')}</div>
      ${ogAutoFields('l')}
      <div class="profit-box"><span>Payout on win</span><b class="num" id="lprofit"></b></div>
      <button class="btn-primary panel-go" id="lgo">Bet</button>
      <div class="crash-stats hidden" id="lstats"></div>
    </div>
    </div>`;
  wireAmount('lamt');
  const big = $('#lbig'), btn = $('#lgo');
  const alive = () => big.isConnected;
  const setTarget = (t, skip) => {
    t = Math.round(Number(t) * 100) / 100;
    if (!(t > 0)) t = L.target;
    L.target = Math.min(cfg.maxTarget, Math.max(cfg.minTarget, t));
    if (skip !== 'target') $('#ltarget').value = L.target.toFixed(2);
    if (skip !== 'chance') $('#lchance').value = chanceOf(L.target).toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
    $('#ltgt').textContent = `Target ${ogMul(L.target)} · ${chanceOf(L.target).toFixed(2)}% chance`;
    const amt = Number($('#lamt').value) || 0;
    $('#lprofit').textContent = coins(Math.floor(Math.round(amt * 100) * L.target));
  };
  $('#ltarget').addEventListener('change', (e) => setTarget(e.target.value));
  $('#lchance').addEventListener('change', (e) => { const c = Number(e.target.value); if (c > 0) setTarget(((1 - cfg.houseEdge) * 100) / c); });
  v.querySelectorAll('[data-qm]').forEach((b) => b.addEventListener('click', () => setTarget(b.dataset.qm)));
  $('#lamt').addEventListener('input', () => setTarget(L.target));
  const hist = () => { $('#lhist').innerHTML = L.history.slice(0, 14).map((h) => `<span class="og-chip ${h.win ? 'win' : 'lose'}">${ogMul(h.result)}</span>`).join(''); };
  const paint = () => {
    $('#lauto').classList.toggle('hidden', A.mode !== 'auto');
    btn.classList.toggle('stop', A.on);
    if (A.on) { btn.textContent = A.stopping ? 'Stopping…' : 'Stop autobet'; btn.disabled = A.stopping; }
    else { btn.textContent = A.mode === 'auto' ? 'Start autobet' : 'Bet'; btn.disabled = A.busy; }
    v.querySelectorAll('.og-panel input, .og-panel select, .og-panel .chip, .og-panel .amount-tools button, #lmode button').forEach((x) => (x.disabled = A.on));
  };
  ogWireMode(v, 'lmode', A, paint);

  // Counts up from 1.00x to the result, then colours it.
  function animate(r) {
    const ms = A.on ? 260 : 520;
    big.className = 'limbo-big rolling';
    return new Promise((done) => {
      const t0 = performance.now();
      const end = r.result;
      (function tick(now) {
        if (!alive()) return done();
        const t = Math.min(1, (now - t0) / ms);
        const eased = 1 - (1 - t) ** 3;
        big.textContent = ogMul(1 + (end - 1) * eased);
        if (t < 1) return requestAnimationFrame(tick);
        big.textContent = ogMul(end);
        big.className = 'limbo-big ' + (r.win ? 'win' : 'lose');
        done();
      })(t0);
    });
  }
  async function playOnce(amount) {
    const before = state.me.balance;
    const r = await api('/api/games/limbo', { method: 'POST', body: { amount: amount.toFixed(2), target: L.target } });
    setBalance(before - Math.round(amount * 100));
    await animate(r);
    setBalance(r.balance);
    L.history.unshift(r); L.history.length = Math.min(L.history.length, 30); hist();
    return r;
  }
  btn.addEventListener('click', guard(async () => {
    if (needLogin()) return;
    if (A.on) { A.stopping = true; paint(); return; }
    if (A.mode === 'auto') return ogRunAuto({ p: 'l', A, alive, paint, lock: paint, play: playOnce, pauseMs: 300 });
    A.busy = true; paint();
    try { await playOnce(Number($('#lamt').value)); } finally { A.busy = false; paint(); }
  }));
  setTarget(L.target); hist(); paint();
}

// ------------------------------------------------------------------ Towers
function viewTowers(v) {
  const cfg = state.cfg.towers;
  const T = state.towersUi ||= { difficulty: 'medium', autoPicks: [] };
  const A = { mode: 'manual', on: false, stopping: false, busy: false };
  let round = null;
  const diff = () => cfg.difficulties[round && round.status === 'active' ? round.difficulty : T.difficulty];
  const ladder = (name, k) => {
    if (k === 0) return 0;
    const { tiles, bombs } = cfg.difficulties[name];
    return Math.min(cfg.maxMultiplier, Math.floor(((1 - cfg.houseEdge) / ((tiles - bombs) / tiles) ** k) * 100 + 1e-7) / 100);
  };
  v.innerHTML = `
    <div class="game-layout">
    <div class="card game-stage og-stage"><h1>Towers</h1>
      <div class="tower" id="tw"></div>
      <div class="og-pop hidden" id="tpop"></div>
      <p class="muted og-info">Climb one row at a time. Each row hides skulls; pick a safe tile to move up and raise the multiplier. Cash out any time, or reach the top. ${(100 * (1 - cfg.houseEdge)).toFixed(0)}% RTP on every row.</p>
    </div>
    <div class="card bet-panel og-panel">
      ${ogModeSeg('tmode')}
      ${panelAmount('tamt')}
      <label>Difficulty<select id="tdiff">${Object.entries(cfg.difficulties).map(([k, d]) => `<option value="${k}" ${k === T.difficulty ? 'selected' : ''}>${k[0].toUpperCase() + k.slice(1)} · ${d.tiles - d.bombs} of ${d.tiles} safe</option>`).join('')}</select></label>
      ${ogAutoFields('t')}
      <div class="profit-box"><span id="tplabel"></span><b class="num" id="tprofit"></b></div>
      <button class="btn-primary panel-go" id="tgo">Bet</button>
      <button class="og-random hidden" id="trand">Pick random tile</button>
      <div class="crash-stats hidden" id="tstats"></div>
    </div>
    </div>`;
  wireAmount('tamt');
  const tw = $('#tw'), btn = $('#tgo'), pop = $('#tpop');
  const alive = () => tw.isConnected;
  const open = () => round && round.status === 'active';

  function paintTower() {
    const name = open() || round ? round.difficulty : T.difficulty;
    const { tiles } = cfg.difficulties[name];
    const shown = round && round.difficulty === name ? round : null;
    const cur = open() ? round.picks.length : -1;
    let html = '';
    for (let r = cfg.rows - 1; r >= 0; r--) {
      const pick = shown ? shown.picks[r] : undefined;
      const skulls = shown?.layout ? shown.layout[r] : null;
      const autoPick = A.mode === 'auto' && !open() ? T.autoPicks[r] : undefined;
      const rowCls = r === cur ? ' current' : shown && r < shown.picks.length ? ' passed' : '';
      html += `<div class="trow${rowCls}"><span class="tmul num">${ogMul(ladder(name, r + 1))}</span><div class="tcells" style="--n:${tiles}">`;
      for (let c = 0; c < tiles; c++) {
        let cls = 'ttile', inner = '';
        const isSkull = skulls?.includes(c);
        if (pick === c) {
          const bust = shown.outcome === 'bust' && r === shown.picks.length - 1;
          cls += bust ? ' skull hit' : ' safe';
          inner = bust ? OG_SKULL : OG_COIN;
        } else if (skulls) {
          cls += isSkull ? ' skull dim' : ' safe dim';
          inner = isSkull ? OG_SKULL : OG_COIN;
        }
        if (autoPick === c) cls += ' sel';
        const clickable = !A.on && ((A.mode === 'manual' && r === cur) || (A.mode === 'auto' && !open() && r <= T.autoPicks.length));
        html += `<button class="${cls}" data-r="${r}" data-c="${c}" ${clickable ? '' : 'disabled'} aria-label="Row ${r + 1} tile ${c + 1}">${inner}</button>`;
      }
      html += '</div></div>';
    }
    tw.innerHTML = html;
  }
  function paint() {
    const amt = Number($('#tamt').value) || 0;
    if (open()) {
      $('#tplabel').textContent = round.safe ? `Profit (${ogMul(round.multiplier)})` : `Next row ${ogMul(round.next)}`;
      $('#tprofit').textContent = round.safe ? coins(Math.floor(round.amount * round.multiplier) - round.amount) : '';
    } else if (A.mode === 'auto') {
      const k = T.autoPicks.length;
      $('#tplabel').textContent = k ? `${k} row${k > 1 ? 's' : ''} · ${ogMul(ladder(T.difficulty, k))}` : 'Pick a tile per row, from the bottom';
      $('#tprofit').textContent = k ? coins(Math.floor(Math.round(amt * 100) * ladder(T.difficulty, k))) : '';
    } else {
      $('#tplabel').textContent = 'Top of the tower pays';
      $('#tprofit').textContent = ogMul(ladder(T.difficulty, cfg.rows));
    }
    $('#tauto').classList.toggle('hidden', A.mode !== 'auto');
    $('#trand').classList.toggle('hidden', !(A.mode === 'manual' && open()));
    btn.classList.toggle('stop', A.on);
    btn.classList.toggle('cash', open() && round.safe > 0);
    if (A.on) { btn.textContent = A.stopping ? 'Stopping…' : 'Stop autobet'; btn.disabled = A.stopping; }
    else if (open()) { btn.textContent = round.safe ? `Cash out ${coins(Math.floor(round.amount * round.multiplier))}` : 'Pick a tile'; btn.disabled = A.busy || !round.safe; }
    else { btn.textContent = A.mode === 'auto' ? 'Start autobet' : 'Bet'; btn.disabled = A.busy; }
    const lockSetup = A.on || open();
    ['#tdiff', '#tamt'].forEach((s) => ($(s).disabled = lockSetup));
    v.querySelectorAll('.og-panel .amount-tools button, #tmode button').forEach((b) => (b.disabled = lockSetup));
    v.querySelectorAll('#tauto input, #tauto select').forEach((x) => (x.disabled = A.on));
    paintTower();
  }
  function apply(r) {
    round = r;
    if (r.balance != null) setBalance(r.balance);
    if (r.status === 'settled' && r.outcome === 'cashout') { pop.innerHTML = `<b>${ogMul(r.multiplier)}</b><span>${coins(r.payout)}</span>`; pop.classList.remove('hidden'); }
    else pop.classList.add('hidden');
    paint();
  }

  $('#tdiff').addEventListener('change', (e) => { T.difficulty = e.target.value; T.autoPicks = T.autoPicks.filter((c) => c < cfg.difficulties[T.difficulty].tiles); round = null; pop.classList.add('hidden'); paint(); });
  $('#tamt').addEventListener('input', paint);
  ogWireMode(v, 'tmode', A, () => { if (!open()) round = null; pop.classList.add('hidden'); paint(); });

  const pick = guard(async (c) => {
    if (A.busy) return;
    A.busy = true;
    try { apply(await api('/api/games/towers/pick', { method: 'POST', body: { pick: c } })); } finally { A.busy = false; paint(); }
  });
  tw.addEventListener('click', (e) => {
    const b = e.target.closest('.ttile');
    if (!b || b.disabled) return;
    const r = Number(b.dataset.r), c = Number(b.dataset.c);
    if (A.mode === 'auto' && !open()) {
      // Clicking the picked tile of the top chosen row removes it; any other click sets that row (and trims above).
      if (T.autoPicks[r] === c && r === T.autoPicks.length - 1) T.autoPicks.pop();
      else { T.autoPicks = T.autoPicks.slice(0, r); T.autoPicks[r] = c; }
      paint();
      return;
    }
    if (open()) pick(c);
  });
  $('#trand').addEventListener('click', () => { if (open()) pick(Math.floor(Math.random() * diff().tiles)); });

  btn.addEventListener('click', guard(async () => {
    if (needLogin()) return;
    if (A.on) { A.stopping = true; paint(); return; }
    if (open()) {
      A.busy = true;
      try { apply(await api('/api/games/towers/cashout', { method: 'POST' })); } finally { A.busy = false; paint(); }
      return;
    }
    if (A.mode === 'auto') {
      if (!T.autoPicks.length) throw new Error('Pick a tile in each row you want to climb, starting from the bottom');
      const picks = [...T.autoPicks];
      return ogRunAuto({
        p: 't', A, alive, paint, lock: paint, pauseMs: 600,
        play: async (amount) => {
          setBalance(state.me.balance - Math.round(amount * 100));
          const r = await api('/api/games/towers/auto', { method: 'POST', body: { amount: amount.toFixed(2), difficulty: T.difficulty, picks } });
          apply(r);
          return { win: r.outcome === 'cashout', payout: r.payout };
        },
      });
    }
    A.busy = true;
    pop.classList.add('hidden');
    try { apply(await api('/api/games/towers/start', { method: 'POST', body: { amount: $('#tamt').value, difficulty: T.difficulty } })); } finally { A.busy = false; paint(); }
  }));

  paint();
  if (state.me) api('/api/games/towers').then((r) => { if (alive() && r.round) { round = r.round; T.difficulty = r.round.difficulty; $('#tdiff').value = T.difficulty; $('#tamt').value = (r.round.amount / 100).toFixed(2); paint(); } }).catch(() => {});
}
