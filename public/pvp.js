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
const coinFace = (side) => `<span class="cf-mini ${side}" title="${side === 'heads' ? 'Heads' : 'Tails'}">${side === 'heads' ? 'H' : 'T'}</span>`;
const coin3d = (id = '') => `<div class="cf-coin" ${id ? `id="${id}"` : ''}><div class="cf-face heads"><span>H</span></div><div class="cf-face tails"><span>T</span></div></div>`;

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
  const L = { side: 'heads', st: null, myOpen: new Set(), shown: new Set(), filter: 'all', flipping: new Set() };
  v.innerHTML = `
    <div class="pvp cf">
      <div class="card cf-create">
        <div class="cf-create-l">
          <h1>Coinflip <span class="pvp-tag">PvP</span></h1>
          <p class="muted">Pick a side and open a game. Another player matches your bet and the coin decides: the winner takes the pot minus a ${pvpCut()}% house cut (${(2 * (1 - pvpCut() / 100)).toFixed(2)}x). Tired of waiting? Call the bot to take the other side.</p>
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
      <div class="cf-list" id="cflist"><div class="card muted">Loading…</div></div>
      <div class="card cf-recent"><h2>Recent flips</h2><div id="cfrecent" class="cf-recent-list"></div></div>
    </div>
    <div class="pvp-modal hidden" id="cfmodal"></div>`;
  wireAmount('cfamt');
  const alive = () => document.body.contains(v) && !!v.querySelector('.cf');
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
      L.myOpen.add(r.game.id);
      setBalance(r.balance);
      toast(`Game opened for ${coins(r.game.amount)} Coins. Waiting for a player…`);
    } finally { btn.disabled = false; }
  }));

  const playerCell = (p, side, { waiting = false, bot = false, color } = {}) => waiting
    ? `<div class="cf-p waiting"><span class="pvp-av empty">?</span><div><b>Waiting…</b><span class="muted">${coinFace(side)} ${side}</span></div></div>`
    : `<div class="cf-p${p.mine ? ' mine' : ''}">${pvpInitials(p.name, color, bot)}<div><b>${esc(p.name)} ${bot ? '<span class="pvp-bot">BOT</span>' : levelBadge(p.level)}</b><span class="muted">${coinFace(side)} ${side}</span></div></div>`;

  function gameRow(g) {
    const other = g.creator.side === 'heads' ? 'tails' : 'heads';
    let actions;
    if (g.creator.mine) {
      actions = `<button class="btn-primary" data-bot="${g.id}" title="The house bot takes ${other}">Call bot</button><button class="btn-ghost" data-cancel="${g.id}">Cancel</button>`;
    } else {
      actions = `<button class="btn-primary" data-join="${g.id}">Join · ${coins(g.amount)}</button>`;
    }
    return `<div class="card cf-row${g.creator.mine ? ' mine' : ''}">
      ${playerCell(g.creator, g.creator.side, { color: PVP_COLORS[0] })}
      <span class="cf-vs">VS</span>
      ${playerCell(null, other, { waiting: true })}
      <div class="cf-amt"><span class="muted">Pot</span><b class="num"><span class="coin-dot"></span>${coins(g.pot)}</b></div>
      <div class="cf-act">${actions}</div>
      <div class="cf-hash muted" title="SHA-256 of this game's server seed">Hash ${esc(g.hash.slice(0, 16))}…</div>
    </div>`;
  }

  function render() {
    const st = L.st;
    if (!st) return;
    const open = L.filter === 'mine' ? st.open.filter((g) => g.creator.mine) : st.open;
    $('#cfsum').textContent = `${st.totals.open} open · ${coins(st.totals.value)} Coins`;
    $('#cflist').innerHTML = open.length ? open.map(gameRow).join('')
      : `<div class="card cf-empty muted">${L.filter === 'mine' ? 'You have no open games.' : 'No open games right now. Create one above.'}</div>`;
    const recent = st.recent.filter((g) => !L.flipping.has(g.id));
    $('#cfrecent').innerHTML = recent.length ? recent.map((g) => {
      const win = g.result === g.creator.side ? g.creator : g.joiner;
      return `<button class="cf-rec" data-show="${g.id}">${coinFace(g.result)}<span class="n">${esc(win.name)}${win.bot ? ' <span class="pvp-bot">BOT</span>' : ''}</span><b class="num win">+${coins(g.payout)}</b></button>`;
    }).join('') : '<span class="muted">No flips yet.</span>';
  }

  $('#cflist').addEventListener('click', guard(async (e) => {
    const b = e.target.closest('button');
    if (!b || needLogin()) return;
    b.disabled = true;
    try {
      if (b.dataset.join) {
        const r = await api(`/api/games/coinflip/${b.dataset.join}/join`, { method: 'POST' });
        showFlip(r.game, r.balance);
      } else if (b.dataset.bot) {
        const r = await api(`/api/games/coinflip/${b.dataset.bot}/bot`, { method: 'POST' });
        showFlip(r.game, r.balance);
      } else if (b.dataset.cancel) {
        const r = await api(`/api/games/coinflip/${b.dataset.cancel}/cancel`, { method: 'POST' });
        L.myOpen.delete(Number(b.dataset.cancel));
        setBalance(r.balance);
        toast('Game cancelled, your Coins are back');
      }
    } finally { b.disabled = false; }
  }));
  $('#cfrecent').addEventListener('click', (e) => {
    const b = e.target.closest('[data-show]');
    const g = b && L.st?.recent.find((x) => x.id === Number(b.dataset.show));
    if (g) showFlip(g, null, true);
  });

  // The flip: a big coin between the two players. The result is already decided; this is the reveal.
  function showFlip(g, balance, replay = false) {
    if (!replay && L.shown.has(g.id)) { if (balance != null) setTimeout(() => setBalance(balance), (L.st?.flipSeconds || 3) * 1000); return; }
    L.shown.add(g.id);
    L.myOpen.delete(g.id);
    if (!replay) { L.flipping.add(g.id); render(); }
    const m = $('#cfmodal');
    const meIn = g.creator.mine || g.joiner.mine;
    const side = (p, s, color) => `<div class="cfm-p ${s}" data-side="${s}">${pvpInitials(p.name, color, p.bot)}<b>${esc(p.name)}</b>${coinFace(s)}</div>`;
    m.innerHTML = `<div class="pvp-sheet cfm">
      <button class="pvp-x" aria-label="Close">×</button>
      <div class="cfm-top">${side(g.creator, g.creator.side, PVP_COLORS[0])}<div class="cfm-mid">${coin3d('cfcoin')}<div class="cfm-pot num"><span class="coin-dot"></span>${coins(g.pot)}</div></div>${side(g.joiner, g.joiner.side, PVP_COLORS[1])}</div>
      <div class="cfm-res" id="cfres">${replay ? '' : 'Flipping…'}</div>
      <details class="cfm-fair"><summary>Provably fair</summary>
        <div class="muted">Server seed <code>${esc(g.serverSeed)}</code><br>Hash <code>${esc(g.hash)}</code><br>Client seeds <code>${esc(g.creatorSeed)}</code> : <code>${esc(g.joinerSeed)}</code> · game ${g.id}<br>
        Result = first float of HMAC-SHA256(serverSeed, "${esc(g.creatorSeed)}:${esc(g.joinerSeed)}:${g.id}:0"), heads if under 0.5.</div></details>
    </div>`;
    m.classList.remove('hidden');
    const close = () => m.classList.add('hidden');
    m.querySelector('.pvp-x').addEventListener('click', close);
    m.addEventListener('click', (e) => { if (e.target === m) close(); }, { once: true });
    const coinEl = $('#cfcoin');
    const secs = replay ? 0.01 : (L.st?.flipSeconds || 3);
    coinEl.style.transition = `transform ${secs}s cubic-bezier(.2,.7,.25,1)`;
    requestAnimationFrame(() => requestAnimationFrame(() => { coinEl.style.transform = `rotateY(${(replay ? 0 : 1800) + (g.result === 'tails' ? 180 : 0)}deg)`; }));
    setTimeout(() => {
      const win = g.result === g.creator.side ? g.creator : g.joiner;
      m.querySelectorAll('.cfm-p').forEach((el) => el.classList.add(el.dataset.side === g.result ? 'won' : 'lost'));
      const mine = win.mine;
      $('#cfres').innerHTML = `<span class="${meIn ? (mine ? 'win' : 'lose') : ''}">${g.result === 'heads' ? 'Heads' : 'Tails'}! ${esc(win.name)} wins <b class="num">${coins(g.payout)}</b> Coins</span>`;
      if (balance != null) setBalance(balance);
      else if (meIn && !replay) refreshMe();
      if (L.flipping.delete(g.id)) render();
    }, secs * 1000);
  }

  function apply(st) {
    if (L.st && st.version < L.st.version) return;
    L.st = st;
    for (const g of st.open) if (g.creator.mine) L.myOpen.add(g.id);
    // One of my open games was joined by someone else: show the flip.
    for (const g of st.mine) if (L.myOpen.has(g.id) && !L.shown.has(g.id)) showFlip(g, null);
    render();
  }
  pvpPoll('/api/games/coinflip/state', alive, apply);
}

// ------------------------------------------------------------------ Jackpot
function viewJackpot(v) {
  const L = { st: null, spunRound: null, timer: null };
  v.innerHTML = `
    <div class="pvp jp">
      <div class="jp-layout">
        <div class="card jp-stage">
          <div class="jp-wheel-wrap">
            <div class="jp-pointer"></div>
            <svg class="jp-wheel" id="jpwheel" viewBox="0 0 200 200" aria-hidden="true"></svg>
            <div class="jp-center"><span class="muted" id="jpstatus">Loading…</span><b class="num" id="jppot">–</b><span class="jp-time num" id="jptime"></span></div>
          </div>
          <div class="jp-result" id="jpres"></div>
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
  const wheel = $('#jpwheel');
  const offset = () => (L.st ? L.st.serverTime - L.recv : 0);

  // Ring segments, one per entry, in ticket order clockwise from the top.
  function drawWheel(r) {
    const R = 80, C = 2 * Math.PI * R;
    let svg = `<circle cx="100" cy="100" r="${R}" fill="none" stroke="#1e2734" stroke-width="30"/>`;
    if (r && r.total > 0) {
      for (const t of r.tickets) {
        const len = ((t.to - t.from + 1) / r.total) * C;
        const start = (t.from / r.total) * C;
        svg += `<circle cx="100" cy="100" r="${R}" fill="none" stroke="${esc(r.players[t.player].color)}" stroke-width="30"
          stroke-dasharray="${Math.max(0, len - (r.tickets.length > 1 ? 0.8 : 0))} ${C}" stroke-dashoffset="${-start}" transform="rotate(-90 100 100)"/>`;
      }
    }
    wheel.innerHTML = svg;
  }

  function spin(r) {
    if (L.spunRound === r.id) return;
    L.spunRound = r.id;
    const spinMs = (L.st.spinSeconds || 7) * 1000;
    const elapsed = Date.now() + offset() - r.drawnAt;
    const angle = ((r.winningTicket + 0.5) / r.total) * 360;
    const final = 360 * 6 - angle;
    const left = Math.max(0, spinMs - elapsed);
    wheel.style.transition = 'none';
    wheel.style.transform = 'rotate(0deg)';
    $('#jpres').innerHTML = '';
    requestAnimationFrame(() => requestAnimationFrame(() => {
      wheel.style.transition = left > 50 ? `transform ${left}ms cubic-bezier(.12,.6,.12,1)` : 'none';
      wheel.style.transform = `rotate(${final}deg)`;
    }));
    setTimeout(() => {
      if (!alive() || L.st?.round?.id !== r.id) return;
      const w = r.players[r.winner];
      $('#jpres').innerHTML = `<div class="jp-winner${w.mine ? ' me' : ''}">${pvpInitials(w.name, w.color)}<div><b>${esc(w.name)}${w.mine ? ' (you)' : ''}</b> won <b class="num">${coins(r.payout)}</b> Coins<span class="muted"> with a ${pvpPct(w.chance)} chance</span></div></div>`;
      if (r.players.some((p) => p.mine)) refreshMe();
      render();
    }, left + 30);
  }

  function render() {
    const st = L.st, r = st?.round;
    if (!r) return;
    const spinning = r.status === 'drawn' && Date.now() + offset() < r.drawnAt + st.spinSeconds * 1000;
    $('#jppot').innerHTML = `<span class="coin-dot"></span>${coins(r.total)}`;
    if (r.status !== 'drawn') {
      if (L.spunRound !== null && L.spunRound !== r.id) { wheel.style.transition = 'none'; wheel.style.transform = 'rotate(0deg)'; $('#jpres').innerHTML = ''; }
      drawWheel(r);
    } else if (L.spunRound !== r.id) { drawWheel(r); spin(r); }
    $('#jpcount').textContent = `${r.players.length} in · round ${r.id}`;
    $('#jplist').innerHTML = r.players.length ? r.players.map((p) => `<li class="${p.mine ? 'mine' : ''}">
        <span class="jp-sw" style="background:${esc(p.color)}"></span><span class="n">${esc(p.name)} ${levelBadge(p.level)}</span>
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
    const r = L.st?.round;
    if (!r || !alive()) return;
    const t = Date.now() + offset();
    let status, time = '';
    if (r.status === 'waiting') status = r.players.length ? 'Waiting for a second player' : 'Waiting for players';
    else if (r.status === 'countdown') { status = 'Drawing in'; time = `${Math.max(0, (r.endsAt - t) / 1000).toFixed(1)}s`; }
    else status = t < r.drawnAt + L.st.spinSeconds * 1000 ? 'Spinning…' : 'Next round soon';
    $('#jpstatus').textContent = status;
    $('#jptime').textContent = time;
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
