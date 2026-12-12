// PvP games: Coinflip and Jackpot. Loaded before app.js and uses its helpers ($, api, esc, coins, toast,
// panelAmount, wireAmount, needLogin, setBalance, levelBadge) at call time.
// Both follow the server with a long-poll (/api/games/<game>/state?v=…) like crash.

const PVP_COLORS = ['#f2b632', '#3d8bfd', '#35c27d', '#ef4b5a', '#a77bff', '#4fd6c4', '#ff8a3d', '#ff5d8f', '#c3ccd9', '#8bd450'];
const pvpPct = (x) => `${(x * 100).toFixed(x >= 0.1 || x === 0 ? 1 : 2)}%`;
const pvpCut = () => Math.round((state.cfg?.pvp?.houseCut ?? 0.05) * 100);
function pvpInitials(name, color, bot = false) {
  const t = bot ? '🤖' : esc(String(name || '?').split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase());
  return `<span class="pvp-av${bot ? ' bot' : ''}" style="--pc:${esc(color)}">${t}</span>`;
}
// The coin is the site's Coin logo (the amber disc with the darker ring, .coin-dot): gold for heads, silver for tails.
const coinFace = (side) => `<span class="cf-mini ${side}" title="${side === 'heads' ? 'Heads (gold)' : 'Tails (silver)'}"></span>`;
const coin3d = (id = '') => `<div class="cf-arena"><div class="cf-shadow" ${id ? `id="${id}-sh"` : ''}></div><div class="cf-coin" ${id ? `id="${id}"` : ''}>
  ${Array.from({ length: 9 }, (_, i) => `<div class="cf-edge" style="transform:translateZ(${i - 4}px)"></div>`).join('')}
  <div class="cf-face heads"><span></span></div><div class="cf-face tails"><span></span></div></div></div>`;

// A different flip every time: a big toss, then a random run of fake landings, small hops and teeters on
// the edge before it settles on `result`. Purely visual: the result was decided by the server already.
// Returns Web Animations keyframes for the coin and its shadow, and the total duration in ms.
function cfFlipPlan(result) {
  const rnd = (a, b) => a + Math.random() * (b - a);
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const target = result === 'heads' ? 0 : 1;
  let X = 0, Z = 0, t = 0;
  const side = () => ((Math.round(X / 180) % 2) + 2) % 2;
  const coin = [], shadow = [];
  const key = (dt, y, sc, easing) => {
    t += dt;
    coin.push({ t, transform: `translateY(${y.toFixed(1)}px) scale(${sc.toFixed(3)}) rotateZ(${Z.toFixed(1)}deg) rotateX(${X.toFixed(1)}deg)`, easing });
    shadow.push({ t, transform: `scale(${(1 + y / 260).toFixed(3)})`, opacity: Math.max(0.15, 0.6 + y / 300), easing });
  };
  key(0, 0, 1, 'ease-out');
  const hop = (h, halfTurns, dur) => {
    X += halfTurns * 90; Z = rnd(-14, 14);
    key(dur * 0.45, -h, 1 + h / 380, 'ease-in');
    X += halfTurns * 90; Z = rnd(-4, 4);
    key(dur * 0.55, 0, 1, 'ease-out');
  };
  // Rolls up onto its edge, wobbles there, then falls one way or the other.
  const teeter = (fallOver) => {
    const dir = pick([1, -1]);
    X += dir * 90; Z = rnd(-6, 6);
    key(rnd(380, 600), -14, 1.04, 'ease-out');
    for (let i = 0, n = Math.floor(rnd(2, 6)); i < n; i++) {
      const lean = rnd(10, 32) * (i % 2 ? 1 : -1);
      X += lean; Z = rnd(-9, 9);
      key(rnd(150, 260), -10, 1.03, 'ease-in-out');
      X -= lean;
    }
    X += fallOver ? dir * 90 : -dir * 90; Z = 0;
    key(rnd(260, 420), 0, 1, 'cubic-bezier(.5,0,.9,.5)');
  };
  const straight = Math.random() < 0.15;
  // Where the big toss lands first: often the losing side, so the tease can turn it around.
  const firstSide = straight ? target : (Math.random() < 0.65 ? 1 - target : target);
  const big = 2 * Math.floor(rnd(5, 9)) + (firstSide === 0 ? 0 : 1);
  hop(rnd(150, 210), big * 2, rnd(1300, 1900));
  if (!straight) {
    const teases = Math.floor(rnd(1, 4));
    for (let i = 0; i < teases; i++) {
      const last = i === teases - 1 || t > 4500;
      const flip = last ? side() !== target : Math.random() < 0.6;
      const move = pick(['hop', 'hop', 'teeter']);
      key(rnd(120, 420), 0, 1, 'linear'); // a beat where it looks settled
      if (move === 'teeter') teeter(flip);
      else hop(rnd(30, 95), flip ? pick([1, 3]) * 2 : pick([2, 4]) * 2, rnd(420, 760));
      if (last) break;
    }
  }
  // Settle: a last tiny bounce and a wobble that dies out.
  Z = rnd(-6, 6); key(140, -8, 1.01, 'ease-out');
  Z = 0; key(160, 0, 1, 'ease-in');
  for (const w of [5, -3, 1.5, 0]) { X += w; key(90, 0, 1, 'ease-in-out'); X -= w; }
  const total = t;
  const frames = (list) => list.map(({ t: at, ...f }) => ({ ...f, offset: at / total }));
  return { coin: frames(coin), shadow: frames(shadow), duration: total };
}

// Long-poll helper: calls apply(state) on every change while `alive()` holds.
async function pvpPoll(path, alive, apply) {
  let ver = 0;
  while (alive()) {
    let st;
    try { st = await api(`${path}?v=${ver}`); } catch { await sleep(1500); continue; }
    if (!alive()) return;
    ver = st.version;
    apply(st);
  }
}

// ------------------------------------------------------------------ Coinflip
function viewCoinflip(v) {
  // live: flips playing (or just finished) inside their row. id -> { g, plan, start, done, balance, endsAt }
  const L = { side: 'heads', st: null, filter: 'all', live: new Map(), seen: null, rows: new Map(), focus: null };
  v.innerHTML = `
    <div class="pvp cf">
      <div class="card cf-create">
        <div class="cf-create-l">
          <h1>Coinflip <span class="pvp-tag">PvP</span></h1>
          <p class="muted">Pick a side and open a game. Another player matches your bet and the coin decides: the winner takes the pot minus a ${pvpCut()}% house cut (${(2 * (1 - pvpCut() / 100)).toFixed(2)}x). Tired of waiting? Call the bot to take the other side. Flips play right in the list, so you can run several at once; press Watch to follow one up close.</p>
        </div>
        <div class="cf-create-r">
          ${panelAmount('cfamt')}
          <div class="cf-sides" id="cfside">
            <button data-side="heads" class="on">${coinFace('heads')} Heads</button>
            <button data-side="tails">${coinFace('tails')} Tails</button>
          </div>
          <button class="btn-primary panel-go" id="cfgo">Create game</button>
        </div>
      </div>
      <div class="cf-head">
        <div class="pill-tabs" id="cftabs"><button class="on" data-f="all">All games</button><button data-f="mine">My games</button></div>
        <span class="muted" id="cfsum"></span>
      </div>
      <div class="cf-list" id="cflist"><div class="card muted cf-loading">Loading…</div></div>
      <div class="card cf-recent"><h2>Recent flips</h2><div id="cfrecent" class="cf-recent-list"></div></div>
    </div>
    <div class="pvp-modal hidden" id="cfmodal"></div>`;
  wireAmount('cfamt');
  const alive = () => document.body.contains(v) && !!v.querySelector('.cf');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const KEEP_MS = 8000; // a finished flip stays in the list this long before moving to Recent flips
  v.querySelectorAll('#cfside button').forEach((b) => b.addEventListener('click', () => {
    L.side = b.dataset.side;
    v.querySelectorAll('#cfside button').forEach((x) => x.classList.toggle('on', x === b));
  }));
  v.querySelectorAll('#cftabs button').forEach((b) => b.addEventListener('click', () => {
    L.filter = b.dataset.f;
    v.querySelectorAll('#cftabs button').forEach((x) => x.classList.toggle('on', x === b));
    render();
  }));
  $('#cfgo').addEventListener('click', guard(async () => {
    if (needLogin()) return;
    const btn = $('#cfgo');
    btn.disabled = true;
    try {
      const r = await api('/api/games/coinflip', { method: 'POST', body: { amount: $('#cfamt').value, side: L.side } });
      setBalance(r.balance);
      toast(`Game opened for ${coins(r.game.amount)} Coins. Waiting for a player…`);
    } finally { btn.disabled = false; }
  }));

  const meIn = (g) => g.creator.mine || !!g.joiner?.mine;
  const winnerOf = (g) => (g.result === g.creator.side ? g.creator : g.joiner);
  const playerCell = (p, side, { waiting = false, bot = false, color } = {}) => waiting
    ? `<div class="cf-p waiting"><span class="pvp-av empty">?</span><div><b>Waiting…</b><span class="muted">${coinFace(side)} ${side}</span></div></div>`
    : `<div class="cf-p${p.mine ? ' mine' : ''}" data-side="${side}">${pvpInitials(p.name, color, bot)}<div><b>${esc(p.name)} ${bot ? '<span class="pvp-bot">BOT</span>' : levelBadge(p.level)}</b><span class="muted">${coinFace(side)} ${side}</span></div></div>`;

  function openRow(g) {
    const other = g.creator.side === 'heads' ? 'tails' : 'heads';
    const actions = g.creator.mine
      ? `<button class="btn-primary" data-bot="${g.id}" title="The house bot takes ${other}">Call bot</button><button class="btn-ghost" data-cancel="${g.id}">Cancel</button>`
      : `<button class="btn-primary" data-join="${g.id}">Join · ${coins(g.amount)}</button>`;
    return `${playerCell(g.creator, g.creator.side, { color: PVP_COLORS[0] })}
      <span class="cf-vs">VS</span>
      ${playerCell(null, other, { waiting: true })}
      <div class="cf-amt"><span class="muted">Pot</span><b class="num"><span class="coin-dot"></span>${coins(g.pot)}</b></div>
      <div class="cf-act">${actions}</div>
      <div class="cf-hash muted" title="SHA-256 of this game's server seed">Hash ${esc(g.hash.slice(0, 16))}…</div>`;
  }
  function liveRow(g) {
    return `${playerCell(g.creator, g.creator.side, { color: PVP_COLORS[0] })}
      <div class="cf-mini-coin">${coin3d()}</div>
      ${playerCell(g.joiner, g.joiner.side, { color: PVP_COLORS[1], bot: g.joiner.bot })}
      <div class="cf-amt"><span class="muted cf-state">Flipping</span><b class="num"><span class="coin-dot"></span>${coins(g.pot)}</b></div>
      <div class="cf-act"><button class="btn-ghost" data-watch="${g.id}">Watch</button></div>`;
  }

  // Shows the end state on a live row.
  function markDone(el, f) {
    const g = f.g, win = winnerOf(g);
    el.classList.add('done');
    el.querySelectorAll('.cf-p[data-side]').forEach((p) => { p.classList.remove('lean'); p.classList.add(p.dataset.side === g.result ? 'won' : 'lost'); });
    const coin = el.querySelector('.cf-coin');
    coin.getAnimations().forEach((a) => a.cancel());
    coin.style.transform = `rotateX(${g.result === 'tails' ? 180 : 0}deg)`;
    const stateEl = el.querySelector('.cf-state');
    stateEl.innerHTML = meIn(g) ? (win.mine ? '<span class="win">You won</span>' : '<span class="lose">You lost</span>') : `${esc(win.name)} won`;
    const lost = meIn(g) && !win.mine;
    const amt = el.querySelector('.cf-amt b');
    amt.classList.toggle('lose', lost);
    amt.innerHTML = `<span class="coin-dot"></span>${lost ? `−${coins(g.amount)}` : coins(g.payout)}`;
  }

  // Starts (or re-attaches) the coin animation of a live row, in step with the flip's own clock.
  function animateRow(el, f) {
    if (f.done || reduced) return markDone(el, f);
    const coin = el.querySelector('.cf-coin'), sh = el.querySelector('.cf-shadow');
    if (coin.getAnimations().length) return;
    const t = performance.now() - f.start;
    coin.animate(f.plan.coin, { duration: f.plan.duration, fill: 'forwards' }).currentTime = t;
    sh.animate(f.plan.shadow, { duration: f.plan.duration, fill: 'forwards' }).currentTime = t;
  }

  function startFlip(g, balance = null) {
    let f = L.live.get(g.id);
    if (f) {
      if (balance != null) { if (f.done) setBalance(balance); else f.balance = balance; }
      return;
    }
    const plan = cfFlipPlan(g.result);
    f = { g, plan, start: performance.now(), done: false, balance };
    L.live.set(g.id, f);
    setTimeout(() => {
      f.done = true;
      if (f.balance != null) setBalance(f.balance);
      else if (meIn(g)) refreshMe();
      const el = L.rows.get(`live:${g.id}`)?.el;
      if (el) markDone(el, f);
      render();
      setTimeout(() => { L.live.delete(g.id); render(); }, KEEP_MS);
    }, reduced ? 0 : plan.duration);
    render();
  }

  // Keyed render: rows that still exist keep their element, so coins keep spinning across updates.
  function render() {
    const st = L.st;
    if (!st || !alive()) return;
    const mineOnly = L.filter === 'mine';
    const live = [...L.live.values()].filter((f) => !mineOnly || meIn(f.g)).sort((a, b) => b.start - a.start);
    const open = mineOnly ? st.open.filter((g) => g.creator.mine) : st.open;
    const flipping = [...L.live.values()].filter((f) => !f.done).length;
    $('#cfsum').textContent = `${st.totals.open} open · ${coins(st.totals.value)} Coins${flipping ? ` · ${flipping} flipping` : ''}`;
    const list = $('#cflist');
    const want = [...live.map((f) => ({ key: `live:${f.g.id}`, f })), ...open.map((g) => ({ key: `open:${g.id}`, g }))];
    const keep = new Set(want.map((w) => w.key));
    for (const [k, r] of L.rows) if (!keep.has(k)) { r.el.remove(); L.rows.delete(k); }
    list.querySelectorAll('.cf-empty, .cf-loading').forEach((x) => x.remove());
    want.forEach((w, i) => {
      let r = L.rows.get(w.key);
      if (!r) {
        const el = document.createElement('div');
        el.className = `card cf-row${w.f ? ' live' : ''}${(w.g || w.f.g).creator.mine ? ' mine' : ''}`;
        el.innerHTML = w.f ? liveRow(w.f.g) : openRow(w.g);
        r = { el };
        L.rows.set(w.key, r);
      }
      if (list.children[i] !== r.el) list.insertBefore(r.el, list.children[i] || null);
      if (w.f) animateRow(r.el, w.f);
    });
    if (!want.length) list.innerHTML = `<div class="card cf-empty muted">${mineOnly ? 'You have no open games.' : 'No open games right now. Create one above.'}</div>`;
    const recent = st.recent.filter((g) => !L.live.has(g.id));
    $('#cfrecent').innerHTML = recent.length ? recent.map((g) => {
      const win = winnerOf(g);
      return `<button class="cf-rec" data-show="${g.id}">${coinFace(g.result)}<span class="n">${esc(win.name)}${win.bot ? ' <span class="pvp-bot">BOT</span>' : ''}</span><b class="num win">+${coins(g.payout)}</b></button>`;
    }).join('') : '<span class="muted">No flips yet.</span>';
  }

  // One loop for every coin on screen: the player whose side is facing up lights up.
  (function lean() {
    if (!alive()) return;
    for (const f of L.live.values()) {
      if (f.done) continue;
      const el = L.rows.get(`live:${f.g.id}`)?.el;
      const coin = el?.querySelector('.cf-coin');
      if (!coin) continue;
      const up = new DOMMatrix(getComputedStyle(coin).transform).m33 >= 0 ? 'heads' : 'tails';
      el.querySelectorAll('.cf-p[data-side]').forEach((p) => p.classList.toggle('lean', p.dataset.side === up));
    }
    requestAnimationFrame(lean);
  })();

  $('#cflist').addEventListener('click', guard(async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.watch) return openFocus(Number(b.dataset.watch));
    if (needLogin()) return;
    b.disabled = true;
    try {
      if (b.dataset.join) {
        const r = await api(`/api/games/coinflip/${b.dataset.join}/join`, { method: 'POST' });
        startFlip(r.game, r.balance);
      } else if (b.dataset.bot) {
        const r = await api(`/api/games/coinflip/${b.dataset.bot}/bot`, { method: 'POST' });
        startFlip(r.game, r.balance);
      } else if (b.dataset.cancel) {
        const r = await api(`/api/games/coinflip/${b.dataset.cancel}/cancel`, { method: 'POST' });
        setBalance(r.balance);
        toast('Game cancelled, your Coins are back');
      }
    } finally { b.disabled = false; }
  }));
  $('#cfrecent').addEventListener('click', (e) => {
    const b = e.target.closest('[data-show]');
    const g = b && L.st?.recent.find((x) => x.id === Number(b.dataset.show));
    if (g) openFocus(g.id, g);
  });

  // Focus: one flip up close, in step with its row. Closing it leaves the flip running in the list.
  function openFocus(id, past = null) {
    const f = L.live.get(id);
    const g = f ? f.g : past;
    if (!g) return;
    const token = (L.focus = {});
    const m = $('#cfmodal');
    const side = (p, s, color) => `<div class="cfm-p ${s}" data-side="${s}">${pvpInitials(p.name, color, p.bot)}<b>${esc(p.name)}</b>${coinFace(s)}</div>`;
    m.innerHTML = `<div class="pvp-sheet cfm">
      <button class="pvp-x" aria-label="Close">×</button>
      <div class="cfm-top">${side(g.creator, g.creator.side, PVP_COLORS[0])}<div class="cfm-mid">${coin3d('cfcoin')}<div class="cfm-pot num"><span class="coin-dot"></span>${coins(g.pot)}</div></div>${side(g.joiner, g.joiner.side, PVP_COLORS[1])}</div>
      <div class="cfm-res" id="cfres"></div>
      <details class="cfm-fair"><summary>Provably fair</summary>
        <div class="muted">Server seed <code>${esc(g.serverSeed)}</code><br>Hash <code>${esc(g.hash)}</code><br>Client seeds <code>${esc(g.creatorSeed)}</code> : <code>${esc(g.joinerSeed)}</code> · game ${g.id}<br>
        Result = first float of HMAC-SHA256(serverSeed, "${esc(g.creatorSeed)}:${esc(g.joinerSeed)}:${g.id}:0"), heads if under 0.5.</div></details>
    </div>`;
    m.classList.remove('hidden');
    const close = () => { L.focus = null; m.classList.add('hidden'); m.innerHTML = ''; };
    m.querySelector('.pvp-x').addEventListener('click', close);
    m.onclick = (e) => { if (e.target === m) close(); };
    const coinEl = $('#cfcoin');
    const finish = () => {
      if (L.focus !== token) return;
      const win = winnerOf(g);
      m.querySelectorAll('.cfm-p').forEach((el) => { el.classList.remove('lean'); el.classList.add(el.dataset.side === g.result ? 'won' : 'lost'); });
      m.querySelector('.cfm').classList.add('landed');
      coinEl.getAnimations().forEach((a) => a.cancel());
      coinEl.style.transform = `rotateX(${g.result === 'tails' ? 180 : 0}deg)`;
      $('#cfres').innerHTML = `<span class="${meIn(g) ? (win.mine ? 'win' : 'lose') : ''}">${g.result === 'heads' ? 'Heads' : 'Tails'}! ${esc(win.name)} wins <b class="num">${coins(g.payout)}</b> Coins</span>`;
    };
    if (!f || f.done || reduced) return finish();
    const t = performance.now() - f.start;
    const anim = coinEl.animate(f.plan.coin, { duration: f.plan.duration, fill: 'forwards' });
    anim.currentTime = t;
    $('#cfcoin-sh').animate(f.plan.shadow, { duration: f.plan.duration, fill: 'forwards' }).currentTime = t;
    const cards = [...m.querySelectorAll('.cfm-p')];
    (function watch() {
      if (L.focus !== token || anim.playState === 'finished') return;
      const up = new DOMMatrix(getComputedStyle(coinEl).transform).m33 >= 0 ? 'heads' : 'tails';
      cards.forEach((c) => c.classList.toggle('lean', c.dataset.side === up));
      requestAnimationFrame(watch);
    })();
    anim.finished.then(finish, () => {});
  }

  function apply(st) {
    if (L.st && st.version < L.st.version) return;
    L.st = st;
    // Every flip that finishes while the page is open plays in the list: yours and everyone else's.
    const fresh = L.seen ? st.recent.filter((g) => !L.seen.has(g.id)) : [];
    L.seen = new Set([...(L.seen || []), ...st.recent.map((g) => g.id)]);
    for (const g of fresh.reverse()) startFlip(g);
    render();
  }
  pvpPoll('/api/games/coinflip/state', alive, apply);
}

// ------------------------------------------------------------------ Jackpot
function viewJackpot(v) {
  const L = { st: null, spunRound: null, timer: null, potShown: 0, revealed: null, recv: Date.now() };
  const lights = Array.from({ length: 40 }, (_, i) => {
    const a = (i / 40) * 2 * Math.PI;
    return `<circle class="${i % 2 ? 'odd' : 'even'}" cx="${(100 + 96 * Math.sin(a)).toFixed(2)}" cy="${(100 - 96 * Math.cos(a)).toFixed(2)}" r="2"/>`;
  }).join('');
  v.innerHTML = `
    <div class="pvp jp">
      <div class="jp-layout">
        <div class="card jp-stage st-waiting" id="jpstage">
          <div class="jp-glow"></div>
          <div class="jp-wheel-wrap">
            <div class="jp-pointer"></div>
            <svg class="jp-lights" viewBox="0 0 200 200" aria-hidden="true">${lights}</svg>
            <svg class="jp-wheel" id="jpwheel" viewBox="0 0 200 200" aria-hidden="true"></svg>
            <svg class="jp-timer" viewBox="0 0 200 200" aria-hidden="true"><circle cx="100" cy="100" r="58" class="track"/><circle cx="100" cy="100" r="58" class="bar" id="jptbar" transform="rotate(-90 100 100)"/></svg>
            <div class="jp-center" id="jpcenter"><span class="jp-status" id="jpstatus">Loading…</span><b class="num" id="jppot">–</b><span class="jp-time num" id="jptime"></span></div>
            <div class="jp-reveal hidden" id="jpreveal"></div>
          </div>
          <div class="jp-fair muted" id="jpfair"></div>
        </div>
        <div class="jp-side">
          <div class="card jp-panel">
            <h1>Jackpot <span class="pvp-tag">PvP</span></h1>
            ${panelAmount('jpamt', '10.00', 'Add to the pot')}
            <button class="btn-primary panel-go" id="jpgo">Add to pot</button>
            <div class="jp-me" id="jpme"></div>
            <button class="btn-ghost hidden" id="jpleave">Take my Coins back</button>
            <p class="muted jp-rules">Every 0.01 Coin is one ticket: your chance is your share of the pot. The countdown starts when a second player joins. The winner takes the pot minus a ${pvpCut()}% house cut.</p>
          </div>
          <div class="card jp-players"><div class="cp-head"><b>Players</b><span class="muted" id="jpcount"></span></div><ul id="jplist"></ul></div>
        </div>
      </div>
      <div class="card"><h2>Last winners</h2><div class="jp-hist" id="jphist"></div></div>
    </div>`;
  wireAmount('jpamt');
  const alive = () => document.body.contains(v) && !!v.querySelector('.jp');
  const wheel = $('#jpwheel'), stage = $('#jpstage'), reveal = $('#jpreveal');
  const offset = () => (L.st ? L.st.serverTime - L.recv : 0);
  const R = 78, C = 2 * Math.PI * R, TR = 2 * Math.PI * 58;
  $('#jptbar').style.strokeDasharray = `${TR} ${TR}`;

  // Ring segments, one per entry, in ticket order clockwise from the top.
  function drawWheel(r) {
    let svg = `<defs><radialGradient id="jpshade" cx="50%" cy="50%" r="50%"><stop offset="80%" stop-color="#000" stop-opacity="0"/><stop offset="100%" stop-color="#000" stop-opacity=".35"/></radialGradient></defs>
      <circle cx="100" cy="100" r="${R}" fill="none" stroke="#1e2734" stroke-width="26"/>`;
    if (r && r.total > 0) {
      const gap = r.tickets.length > 1 ? 1.2 : 0;
      for (const t of r.tickets) {
        const len = ((t.to - t.from + 1) / r.total) * C;
        const start = (t.from / r.total) * C;
        svg += `<circle class="seg" data-p="${t.player}" cx="100" cy="100" r="${R}" fill="none" stroke="${esc(r.players[t.player].color)}" stroke-width="26"
          stroke-dasharray="${Math.max(0.5, len - gap)} ${C}" stroke-dashoffset="${-start}" transform="rotate(-90 100 100)"/>`;
      }
    }
    svg += `<circle cx="100" cy="100" r="${R}" fill="none" stroke="url(#jpshade)" stroke-width="26"/>
      <circle cx="100" cy="100" r="${R + 13.5}" fill="none" stroke="#ffffff22" stroke-width="1"/><circle cx="100" cy="100" r="${R - 13.5}" fill="none" stroke="#00000055" stroke-width="1.5"/>`;
    wheel.innerHTML = svg;
  }

  // Pot number counts up instead of jumping.
  function showPot(total) {
    const el = $('#jppot'), from = L.potShown, t0 = performance.now(), dur = 700;
    L.potShown = total;
    if (from === total) { el.innerHTML = `<span class="coin-dot"></span>${coins(total)}`; return; }
    el.classList.remove('bump'); void el.offsetWidth; if (total > from) el.classList.add('bump');
    const step = (now) => {
      const k = Math.min(1, (now - t0) / dur), e = 1 - (1 - k) ** 3;
      el.innerHTML = `<span class="coin-dot"></span>${coins(Math.round(from + (total - from) * e))}`;
      if (k < 1 && L.potShown === total) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function spin(r) {
    if (L.spunRound === r.id) return;
    L.spunRound = r.id;
    const spinMs = (L.st.spinSeconds || 7) * 1000;
    const elapsed = Date.now() + offset() - r.drawnAt;
    const angle = ((r.winningTicket + 0.5) / r.total) * 360;
    const final = 360 * 7 - angle;
    const left = Math.max(0, spinMs - elapsed);
    wheel.style.transition = 'none';
    wheel.style.transform = 'rotate(0deg)';
    reveal.classList.add('hidden');
    requestAnimationFrame(() => requestAnimationFrame(() => {
      wheel.style.transition = left > 50 ? `transform ${left}ms cubic-bezier(.1,.62,.08,1)` : 'none';
      wheel.style.transform = `rotate(${final}deg)`;
    }));
    setTimeout(() => {
      if (!alive() || L.st?.round?.id !== r.id) return;
      L.revealed = r.id;
      const w = r.players[r.winner];
      wheel.querySelectorAll('.seg').forEach((s) => s.classList.toggle('dim', Number(s.dataset.p) !== r.winner));
      reveal.innerHTML = `<div class="jp-rv${w.mine ? ' me' : ''}" style="--pc:${esc(w.color)}">
        <span class="jp-rv-k">${w.mine ? 'YOU WON!' : 'WINNER'}</span>${pvpInitials(w.name, w.color)}
        <b class="jp-rv-n">${esc(w.name)}</b><b class="num jp-rv-a"><span class="coin-dot"></span>${coins(r.payout)}</b>
        <span class="muted">${pvpPct(w.chance)} chance</span></div>`;
      reveal.classList.remove('hidden');
      if (w.mine && left > 0) pvpConfetti();
      if (r.players.some((p) => p.mine)) refreshMe();
      render();
    }, left + 30);
  }

  function render() {
    const st = L.st, r = st?.round;
    if (!r) return;
    const spinning = r.status === 'drawn' && Date.now() + offset() < r.drawnAt + st.spinSeconds * 1000;
    showPot(r.total);
    if (r.status !== 'drawn') {
      if (L.spunRound !== null && L.spunRound !== r.id) { wheel.style.transition = 'none'; wheel.style.transform = 'rotate(0deg)'; L.spunRound = null; }
      reveal.classList.add('hidden');
      drawWheel(r);
    } else if (L.spunRound !== r.id) { drawWheel(r); spin(r); }
    $('#jpcount').textContent = `${r.players.length} in · round ${r.id}`;
    const winnerShown = r.status === 'drawn' && L.revealed === r.id;
    $('#jplist').innerHTML = r.players.length ? r.players.map((p, i) => `<li class="${p.mine ? 'mine' : ''}${winnerShown && i === r.winner ? ' won' : ''}${winnerShown && i !== r.winner ? ' lost' : ''}" style="--pc:${esc(p.color)};--ch:${(p.chance * 100).toFixed(2)}%">
        <span class="jp-sw"></span><span class="n">${esc(p.name)} ${levelBadge(p.level)}</span>
        <span class="a num">${coins(p.amount)}</span><span class="c num">${pvpPct(p.chance)}</span></li>`).join('')
      : '<li class="empty muted">Nobody in yet. Be the first.</li>';
    const me = r.players.find((p) => p.mine);
    $('#jpme').innerHTML = me ? `<span>Your stake <b class="num">${coins(me.amount)}</b></span><span>Chance <b class="num">${pvpPct(me.chance)}</b></span>` : '';
    $('#jpleave').classList.toggle('hidden', !(me && r.status === 'waiting'));
    $('#jpgo').disabled = r.status === 'drawn';
    $('#jpfair').innerHTML = r.status === 'drawn' && !spinning
      ? `Round ${r.id} · ticket <b>${r.winningTicket}</b> of ${r.total} · server seed <code>${esc(r.serverSeed)}</code> · entries hash <code>${esc(r.entriesHash)}</code>`
      : `Round ${r.id} · server seed hash <code>${esc(r.hash)}</code>`;
    const hist = spinning ? st.history.filter((h) => h.id !== r.id) : st.history;
    $('#jphist').innerHTML = hist.length ? hist.map((h) => `<div class="jp-h"><b>${esc(h.name)}</b><span class="num">${coins(h.payout)}</span><span class="muted">${pvpPct(h.chance)} chance · pot ${coins(h.pot)}</span></div>`).join('') : '<span class="muted">No rounds yet.</span>';
    tickClock();
  }

  function tickClock() {
    const st = L.st, r = st?.round;
    if (!r || !alive()) return;
    const t = Date.now() + offset();
    let status, time = '', phase, frac = 0;
    if (r.status === 'waiting') { phase = 'waiting'; status = r.players.length ? 'Waiting for a second player' : 'Waiting for players'; }
    else if (r.status === 'countdown') {
      const left = Math.max(0, r.endsAt - t);
      frac = left / (st.roundSeconds * 1000);
      phase = left <= 5000 ? 'urgent' : 'countdown';
      status = left <= 5000 ? 'Last chance!' : 'Drawing in';
      time = `${(left / 1000).toFixed(1)}s`;
    } else if (t < r.drawnAt + st.spinSeconds * 1000) { phase = 'spinning'; status = 'Spinning…'; }
    else { phase = 'won'; status = 'Next round soon'; }
    stage.className = `card jp-stage st-${phase}`;
    $('#jpstatus').textContent = status;
    $('#jptime').textContent = time;
    $('#jptbar').style.strokeDashoffset = `${TR * (1 - frac)}`;
  }
  L.timer = setInterval(() => { if (!alive()) return clearInterval(L.timer); tickClock(); }, 100);

  $('#jpgo').addEventListener('click', guard(async () => {
    if (needLogin()) return;
    const btn = $('#jpgo');
    btn.disabled = true;
    try {
      const r = await api('/api/games/jackpot/enter', { method: 'POST', body: { amount: $('#jpamt').value } });
      setBalance(r.balance);
      apply(r);
    } finally { btn.disabled = L.st?.round?.status === 'drawn'; }
  }));
  $('#jpleave').addEventListener('click', guard(async () => {
    const r = await api('/api/games/jackpot/leave', { method: 'POST' });
    setBalance(r.balance);
    apply(r);
    toast('Your Coins are back in your balance');
  }));

  function apply(st) {
    if (L.st && st.version < L.st.version) return;
    L.st = st;
    L.recv = Date.now();
    render();
  }
  pvpPoll('/api/games/jackpot/state', alive, apply);
}

// Confetti rain over the whole screen (a jackpot win). Canvas on top, ignores clicks, removes itself.
function pvpConfetti(ms = 6000) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const cv = document.createElement('canvas');
  cv.className = 'pvp-confetti';
  document.body.appendChild(cv);
  const ctx = cv.getContext('2d'), dpr = Math.min(2, devicePixelRatio || 1);
  const size = () => { cv.width = innerWidth * dpr; cv.height = innerHeight * dpr; };
  size();
  addEventListener('resize', size);
  const colors = ['#f2b632', '#ffd166', '#35c27d', '#3d8bfd', '#ef4b5a', '#a77bff', '#4fd6c4', '#ffffff'];
  const make = (burst) => {
    const W = innerWidth;
    return burst
      ? { x: W / 2 + (Math.random() - 0.5) * 80, y: innerHeight * 0.45, vx: (Math.random() - 0.5) * 16, vy: -6 - Math.random() * 12 }
      : { x: Math.random() * W, y: -20 - Math.random() * innerHeight * 0.5, vx: (Math.random() - 0.5) * 2, vy: 1 + Math.random() * 3 };
  };
  const parts = [];
  const add = (n, burst) => { for (let i = 0; i < n; i++) parts.push({ ...make(burst), w: 6 + Math.random() * 6, h: 8 + Math.random() * 10, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.3, c: colors[i % colors.length], wob: Math.random() * 6 }); };
  add(160, true);
  add(220, false);
  const t0 = performance.now();
  let last = t0;
  (function frame(now) {
    const dt = Math.min(3, (now - last) / 16.7);
    last = now;
    const age = now - t0;
    if (age < ms - 2000 && parts.length < 600) add(4, false);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    for (const p of parts) {
      p.vy = Math.min(p.vy + 0.18 * dt, 5.5);
      p.vx *= 0.985;
      p.wob += 0.08 * dt;
      p.x += (p.vx + Math.sin(p.wob) * 0.8) * dt;
      p.y += p.vy * dt;
      p.r += p.vr * dt;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.r);
      ctx.scale(1, Math.abs(Math.cos(p.wob)) + 0.2);
      ctx.globalAlpha = age > ms - 1000 ? Math.max(0, (ms - age) / 1000) : 1;
      ctx.fillStyle = p.c;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    }
    if (age < ms) requestAnimationFrame(frame);
    else { removeEventListener('resize', size); cv.remove(); }
  })(t0);
}
