// PvP games: Coinflip and Jackpot. Loaded before app.js and uses its helpers ($, api, esc, coins, toast,
// panelAmount, wireAmount, needLogin, setBalance, levelBadge) at call time.
// Both follow the server with a long-poll (/api/games/<game>/state?v=…) like crash.

const PVP_COLORS = ['#e2c27a', '#7ea6ee', '#5cc995', '#e07a88', '#a991e8', '#62c6c0', '#e39a66', '#d68fc2', '#aeb4bf', '#a3c46a', '#8592e6', '#6fb9de'];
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

// One clean toss that lands once, different every time: random height, spin count, speed and duration.
// The spin slows down by a random amount as it comes down, so the last turns are slow and you can't tell
// which side it will settle on until it lands. Purely visual: the server already decided `result`.
// Returns Web Animations keyframes for the coin and its shadow, and the total duration in ms. `mini` is the same
// toss for the small coin in a list row: identical spin and timing (so a row and its Watch view stay in step), but
// a short hop that stays inside the row instead of a big throw that flies over the rows around it.
function cfFlipPlan(result) {
  const rnd = (a, b) => a + Math.random() * (b - a);
  const flightMs = rnd(2200, 4200);
  const height = rnd(120, 220);
  const halfTurns = 2 * Math.floor(rnd(4, 13)) + (result === 'tails' ? 1 : 0);
  const total = halfTurns * 180;
  const slow = rnd(1.6, 3.2); // how hard the spin brakes towards the end
  const tiltA = rnd(-14, 14), tiltF = rnd(1, 3);
  const settleMs = 420, duration = flightMs + settleMs;
  const build = (h, grow, lift) => {
    const N = 72, coin = [], shadow = [];
    for (let i = 0; i <= N; i++) {
      const k = i / N;
      const up = 4 * k * (1 - k); // 0 → 1 → 0
      const y = -h * up;
      const x = total * (1 - (1 - k) ** slow);
      const z = tiltA * Math.sin(Math.PI * k * tiltF) * (1 - k);
      const off = (k * flightMs) / duration;
      coin.push({ offset: off, transform: `translateY(${y.toFixed(1)}px) scale(${(1 + grow * up).toFixed(3)}) rotateZ(${z.toFixed(1)}deg) rotateX(${x.toFixed(1)}deg)` });
      shadow.push({ offset: off, transform: `scale(${(1 - lift * up).toFixed(3)})`, opacity: +(0.6 - 0.45 * lift / 0.85 * up).toFixed(3) });
    }
    // On the table: a small rocking that dies out. It never leaves the table again.
    const rock = [6, -3.5, 1.5, 0];
    rock.forEach((w, i) => {
      const off = (flightMs + ((i + 1) / rock.length) * settleMs) / duration;
      coin.push({ offset: off, transform: `translateY(0px) scale(1) rotateZ(0deg) rotateX(${(total + w).toFixed(1)}deg)` });
      shadow.push({ offset: off, transform: 'scale(1)', opacity: 0.6 });
    });
    return { coin, shadow };
  };
  const big = build(height, height / 380, Math.min(0.85, height / 260));
  return { ...big, mini: build(32, 0.12, 0.35), duration, flightMs };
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
    coin.animate(f.plan.mini.coin, { duration: f.plan.duration, fill: 'forwards' }).currentTime = t;
    sh.animate(f.plan.mini.shadow, { duration: f.plan.duration, fill: 'forwards' }).currentTime = t;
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

  // One loop for every coin on screen: the player whose side is facing up lights up. In the small rows that
  // only starts once the spin has slowed down, so the avatars don't strobe while the coin whirls.
  (function lean() {
    if (!alive()) return;
    for (const f of L.live.values()) {
      if (f.done) continue;
      const el = L.rows.get(`live:${f.g.id}`)?.el;
      const coin = el?.querySelector('.cf-coin');
      if (!coin) continue;
      const slowed = performance.now() - f.start > f.plan.flightMs * 0.6;
      const up = new DOMMatrix(getComputedStyle(coin).transform).m33 >= 0 ? 'heads' : 'tails';
      el.querySelectorAll('.cf-p[data-side]').forEach((p) => p.classList.toggle('lean', slowed && p.dataset.side === up));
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
  // Tick marks around the rim, every 6 degrees, a longer one every 30.
  const ticks = Array.from({ length: 60 }, (_, i) => {
    const a = (i / 60) * 2 * Math.PI, r1 = 98, r2 = i % 5 ? 95.5 : 94;
    const p = (r) => `${(100 + r * Math.sin(a)).toFixed(2)} ${(100 - r * Math.cos(a)).toFixed(2)}`;
    return `<path class="${i % 5 ? '' : 'major'}" d="M${p(r1)}L${p(r2)}"/>`;
  }).join('');
  v.innerHTML = `
    <div class="pvp jp">
      <div class="jp-layout">
        <div class="card jp-stage st-waiting" id="jpstage">
          <div class="jp-top"><span class="jp-round muted" id="jpround"></span><span class="jp-pill" id="jppill"></span></div>
          <div class="jp-wheel-wrap">
            <svg class="jp-ticks" viewBox="0 0 200 200" aria-hidden="true">${ticks}</svg>
            <svg class="jp-wheel" id="jpwheel" viewBox="0 0 200 200" aria-hidden="true"></svg>
            <svg class="jp-timer" viewBox="0 0 200 200" aria-hidden="true"><circle cx="100" cy="100" r="${62}" class="track"/><circle cx="100" cy="100" r="62" class="bar" id="jptbar" transform="rotate(-90 100 100)"/></svg>
            <div class="jp-pointer"></div>
            <div class="jp-center" id="jpcenter"><span class="jp-status" id="jpstatus">Loading…</span><b class="num" id="jppot">–</b><span class="jp-time num" id="jptime"></span></div>
            <div class="jp-reveal hidden" id="jpreveal"></div>
          </div>
          <div class="jp-fair" id="jpfair"></div>
        </div>
        <div class="jp-side">
          <div class="card jp-panel">
            <h1>Jackpot <span class="pvp-tag">PvP</span></h1>
            ${panelAmount('jpamt', '10.00', 'Add to the pot')}
            <button class="btn-primary panel-go" id="jpgo">Add to pot</button>
            <div class="jp-me" id="jpme"></div>
            <button class="btn-ghost hidden" id="jpleave">Take my Coins back</button>
          </div>
          <div class="card jp-players"><div class="cp-head"><b>Players</b><span class="muted" id="jpcount"></span></div><ul id="jplist"></ul></div>
        </div>
      </div>
      <div class="card jp-last"><h2>Last winners</h2><div class="jp-hist" id="jphist"></div></div>
    </div>`;
  wireAmount('jpamt');
  const alive = () => document.body.contains(v) && !!v.querySelector('.jp');
  const wheel = $('#jpwheel'), stage = $('#jpstage'), reveal = $('#jpreveal');
  const offset = () => (L.st ? L.st.serverTime - L.recv : 0);
  const R = 80, W = 18, C = 2 * Math.PI * R, TR = 2 * Math.PI * 62;
  $('#jptbar').style.strokeDasharray = `${TR} ${TR}`;

  // Ring segments, one per entry, in ticket order clockwise from the top.
  function drawWheel(r) {
    let svg = `<circle cx="100" cy="100" r="${R}" fill="none" stroke="var(--panel2)" stroke-width="${W}"/>`;
    if (r && r.total > 0) {
      const gap = r.tickets.length > 1 ? 1.4 : 0;
      for (const t of r.tickets) {
        const len = ((t.to - t.from + 1) / r.total) * C;
        const start = (t.from / r.total) * C;
        const me = r.players[t.player].mine ? ' me' : '';
        svg += `<circle class="seg${me}" data-p="${t.player}" cx="100" cy="100" r="${R}" fill="none" stroke="${esc(r.players[t.player].color)}" stroke-width="${W}"
          stroke-dasharray="${Math.max(0.5, len - gap)} ${C}" stroke-dashoffset="${-start}" transform="rotate(-90 100 100)"/>`;
      }
    }
    svg += `<circle cx="100" cy="100" r="${R - W / 2 + 2.5}" fill="none" stroke="#0000002e" stroke-width="5"/>
      <circle cx="100" cy="100" r="${R - W / 2 - 0.5}" fill="var(--stage)" stroke="var(--line)" stroke-width="1"/>`;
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
    $('#jpcount').textContent = `${r.players.length} in`;
    $('#jpround').textContent = `Round ${r.id} · ${r.players.length} ${r.players.length === 1 ? 'player' : 'players'}`;
    const winnerShown = r.status === 'drawn' && L.revealed === r.id;
    $('#jplist').innerHTML = r.players.length ? r.players.map((p, i) => `<li class="${p.mine ? 'mine' : ''}${winnerShown && i === r.winner ? ' won' : ''}${winnerShown && i !== r.winner ? ' lost' : ''}" style="--pc:${esc(p.color)};--ch:${(p.chance * 100).toFixed(2)}%">
        <span class="jp-sw"></span><span class="n">${esc(p.name)} ${levelBadge(p.level)}</span>
        <span class="a num">${coins(p.amount)}</span><span class="c num">${pvpPct(p.chance)}</span><i class="jp-bar"></i></li>`).join('')
      : '<li class="empty muted">Nobody in yet. Be the first.</li>';
    const me = r.players.find((p) => p.mine);
    $('#jpme').innerHTML = me ? `<span>Your stake <b class="num">${coins(me.amount)}</b></span><span>Chance <b class="num">${pvpPct(me.chance)}</b></span>` : '';
    $('#jpleave').classList.toggle('hidden', !(me && r.status === 'waiting' && r.players.length === 1));
    $('#jpgo').disabled = r.status === 'drawn';
    $('#jpfair').innerHTML = r.status === 'drawn' && !spinning
      ? `<span>Ticket <b class="num">${r.winningTicket}</b> of ${r.total}</span><span title="Server seed">Seed <code>${esc(r.serverSeed)}</code></span><span title="Entries hash">Entries <code>${esc(r.entriesHash)}</code></span>`
      : `<span title="Server seed hash, revealed after the draw">Seed hash <code>${esc(r.hash)}</code></span>`;
    const hist = spinning ? st.history.filter((h) => h.id !== r.id) : st.history;
    $('#jphist').innerHTML = hist.length ? hist.map((h) => `<div class="jp-h"><b>${esc(h.name)}</b><span class="num"><span class="coin-dot"></span>${coins(h.payout)}</span><span class="muted">${pvpPct(h.chance)} chance</span></div>`).join('') : '<span class="muted">No rounds yet.</span>';
    tickClock();
  }

  function tickClock() {
    const st = L.st, r = st?.round;
    if (!r || !alive()) return;
    const t = Date.now() + offset();
    let status, time = '', phase, frac = 0;
    const clock = (ms) => { const sec = Math.ceil(ms / 1000); return ms >= 10_000 ? `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}` : `${(ms / 1000).toFixed(1)}s`; };
    if (r.status === 'waiting') {
      phase = 'waiting';
      const need = st.minPlayers || 5, n = r.players.length;
      const left = r.deadline ? Math.max(0, r.deadline - t) : null;
      if (!n) status = `Waiting for ${need} players`;
      else if (left === 0 && n < 2) status = 'Waiting for a second player';
      else {
        status = `${n} of ${need} players`;
        time = `Draws in ${clock(left)}`;
        frac = left / ((st.fallbackSeconds || 300) * 1000);
      }
    } else if (r.status === 'countdown') {
      const left = Math.max(0, r.endsAt - t);
      frac = Math.min(1, left / (st.roundSeconds * 1000));
      phase = left <= 5000 ? 'urgent' : 'countdown';
      status = left <= 5000 ? 'Last chance!' : 'Drawing in';
      time = clock(left);
    } else if (t < r.drawnAt + st.spinSeconds * 1000) { phase = 'spinning'; status = 'Spinning…'; }
    else { phase = 'won'; status = 'Next round soon'; }
    stage.className = `card jp-stage st-${phase}`;
    $('#jpstatus').textContent = status;
    $('#jppill').textContent = { waiting: 'Open', countdown: 'Betting', urgent: 'Closing', spinning: 'Drawing', won: 'Settled' }[phase];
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
