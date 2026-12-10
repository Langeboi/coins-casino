// Shared slot shell: lobby, header, controls (bet size, speed, spin), win bar, overlays, paytable modal.
// Every slot uses this, so controls look and behave the same; a game only draws its own stage.
// Loaded before app.js; uses its globals ($, esc, coins, api, toast, refreshMe, setBalance, needLogin, state).

const SLOT_GAMES = {
  jamboree: { title: 'Jelly Jamboree', blurb: '5 reels · 20 lines · Sticky Jam free spins', art: ['jj-king', 'jj-wild', 'jj-squid'], view: (v) => viewJamboree(v) },
  carnival: { title: 'Midnight Carnival', blurb: 'Shifting reels · up to 15,552 ways · cursed multiplier wilds', art: ['cv-ringmaster', 'cv-wild', 'cv-fortune'], view: (v) => viewCarnival(v) },
  cascade: { title: 'Cosmic Cascade', blurb: 'Pays anywhere · tumbles · star orbs up to 500x', art: ['cc-nova', 'cc-scatter', 'cc-ufo'], view: (v) => viewCascade(v) },
};
const SLOT_SPEEDS = { normal: { label: 'Normal', icon: '▶', f: 1 }, fast: { label: 'Fast', icon: '▶▶', f: 0.5 }, turbo: { label: 'Turbo', icon: '⚡', f: 0.2 } };
const slotPrefs = (() => { try { return JSON.parse(localStorage.getItem('slotPrefs')) || {}; } catch { return {}; } })();
const saveSlotPrefs = () => { try { localStorage.setItem('slotPrefs', JSON.stringify(slotPrefs)); } catch { /* private mode */ } };
const symSvg = (id, cls = 'slot-sym') => `<svg class="${cls}" viewBox="0 0 100 100"><use href="#${id}"/></svg>`;

function viewSlots(v, sub) {
  if (sub && SLOT_GAMES[sub]) return SLOT_GAMES[sub].view(v);
  v.innerHTML = `<h1>Slots</h1><div class="slot-lobby">${Object.entries(SLOT_GAMES).map(([id, g]) => `
    <a class="slot-tile theme-${id}" href="#/slots/${id}">
      <div class="syms">${g.art.map((a) => symSvg(a, '')).join('')}</div>
      <h2>${esc(g.title)}</h2><p>${esc(g.blurb)} · max ${state.cfg.slots[id].maxWin.toLocaleString()}x</p>
      <button class="btn-primary play">Play</button></a>`).join('')}</div>`;
}

// Builds the page. opts: { id, extraLeft (html), costOf(bet) -> cents, paytable() -> html }
function slotShell(v, opts) {
  const sizes = state.cfg.slots.betSizes;
  const prefs = slotPrefs[opts.id] ||= { bet: 1, speed: 'normal' };
  let betIdx = Math.max(0, sizes.indexOf(prefs.bet));
  if (sizes[betIdx] !== prefs.bet) betIdx = sizes.indexOf(1);
  const game = SLOT_GAMES[opts.id];
  const cfg = state.cfg.slots[opts.id];
  v.innerHTML = `<div class="slot-page theme-${opts.id}">
    <div class="slot-head"><a class="slot-back" href="#/slots">← Slots</a><h1>${esc(game.title)}</h1>
      <span class="slot-tag">94% RTP</span><span class="slot-tag">Max win ${cfg.maxWin.toLocaleString()}x</span><span class="spacer"></span>
      <button class="btn-ghost" data-s="info">ⓘ Paytable</button></div>
    <div class="slot-stage"><div class="bg"></div><div class="slot-fs hidden"></div><div class="slot-board"></div>
      <div class="slot-winbar"><span class="muted">Good luck!</span></div></div>
    <div class="slot-controls">
      <div class="left"><div class="slot-bet"><button data-s="minus" title="Lower bet">−</button><div class="v"><small>BET</small><b><span class="c">◎</span> <span data-s="bet"></span></b><span class="cost" data-s="cost"></span></div><button data-s="plus" title="Raise bet">+</button></div>
        <div class="slot-extra">${opts.extraLeft || ''}</div></div>
      <button class="slot-spin" data-s="spin" title="Spin (space)"><span class="ic">↻</span></button>
      <div class="right"><div class="slot-speed">${Object.entries(SLOT_SPEEDS).map(([k, s]) => `<button data-speed="${k}"><span class="i">${s.icon}</span> ${s.label}</button>`).join('')}</div>
        <div class="slot-last"><small>LAST WIN</small><b data-s="last">–</b></div></div>
    </div></div>`;
  const q = (s) => v.querySelector(`[data-s="${s}"]`);
  const page = v.querySelector('.slot-page');
  const shell = {
    page, stage: v.querySelector('.slot-stage'), board: v.querySelector('.slot-board'), bg: v.querySelector('.bg'), fs: v.querySelector('.slot-fs'),
    busy: false, hurry: false,
    bet: () => sizes[betIdx],
    betCents: () => Math.round(sizes[betIdx] * 100),
    speed: () => SLOT_SPEEDS[prefs.speed].f,
    alive: () => document.body.contains(page),
    // Waits ms scaled by the speed setting; near-instant once the player slams the spin button.
    wait: (ms) => new Promise((r) => setTimeout(r, shell.hurry ? Math.min(ms, 30) : ms * shell.speed())),
  };
  const syncBet = () => {
    q('bet').textContent = coins(shell.betCents());
    const cost = opts.costOf ? opts.costOf(shell.betCents()) : shell.betCents();
    q('cost').textContent = cost !== shell.betCents() ? `costs ${coins(cost)}` : '';
    q('minus').disabled = shell.busy || betIdx === 0;
    q('plus').disabled = shell.busy || betIdx === sizes.length - 1;
    prefs.bet = sizes[betIdx]; saveSlotPrefs();
    opts.onBet?.(shell.betCents());
  };
  shell.syncBet = syncBet;
  q('minus').addEventListener('click', () => { betIdx = Math.max(0, betIdx - 1); syncBet(); });
  q('plus').addEventListener('click', () => { betIdx = Math.min(sizes.length - 1, betIdx + 1); syncBet(); });
  const syncSpeed = () => v.querySelectorAll('[data-speed]').forEach((b) => b.classList.toggle('on', b.dataset.speed === prefs.speed));
  v.querySelectorAll('[data-speed]').forEach((b) => b.addEventListener('click', () => { prefs.speed = b.dataset.speed; saveSlotPrefs(); syncSpeed(); }));
  syncSpeed(); syncBet();
  q('info').addEventListener('click', () => slotModal(`<h2>${esc(game.title)}: how it pays</h2>${opts.paytable()}<p class="muted">All wins are multiples of your bet. Return to player 94% in every mode. Wins are capped at ${cfg.maxWin.toLocaleString()}x your bet per spin, free spins included; the feature ends early when the cap is reached. Every symbol comes from your provably fair seed, so any spin can be recomputed.</p>`));

  shell.setWin = (html, pop = true) => { const w = v.querySelector('.slot-winbar'); w.innerHTML = html; if (pop) [...w.children].forEach((c) => c.classList.add('pop')); };
  shell.winText = (label, cents) => shell.setWin(`<span>${label}</span><span class="amt">◎ ${coins(cents)}</span>`);
  shell.setLast = (cents) => { q('last').textContent = cents > 0 ? coins(cents) : '–'; q('last').style.color = cents > 0 ? 'var(--green)' : ''; };
  shell.lock = (on) => {
    shell.busy = on; shell.hurry = false;
    q('spin').classList.toggle('spinning', on);
    syncBet();
    opts.onLock?.(on);
  };
  // Spin button: starts a spin, or during a spin hurries the animation along.
  shell.onSpin = (fn) => {
    const go = async () => {
      if (shell.busy) { shell.hurry = true; return; }
      if (needLogin()) return;
      shell.lock(true);
      try { await fn(); } catch (e) { if (shell.alive()) toast(e.message, true); } finally { if (shell.alive()) shell.lock(false); refreshMe(); }
    };
    q('spin').addEventListener('click', go);
    const key = (e) => {
      if (!shell.alive()) return removeEventListener('keydown', key);
      if (e.code === 'Space' && !/INPUT|SELECT|TEXTAREA|BUTTON/.test(document.activeElement?.tagName) && !document.querySelector('.slot-modal-back')) { e.preventDefault(); go(); }
    };
    addEventListener('keydown', key);
  };
  shell.fsHud = (html) => { shell.fs.classList.toggle('hidden', !html); if (html) shell.fs.innerHTML = html; };

  // Full-stage overlay; resolves when clicked or after `ms`.
  shell.overlay = (html, ms = 2500, extra = '') => new Promise((done) => {
    const o = document.createElement('div');
    o.className = 'slot-overlay ' + extra;
    o.innerHTML = `<div class="rays"></div>${html}<div class="hint">Click to continue</div>`;
    shell.stage.appendChild(o);
    let t;
    const close = () => { clearTimeout(t); o.remove(); done(); };
    o.addEventListener('click', close);
    t = setTimeout(close, shell.hurry ? Math.min(ms, 600) : ms * Math.max(shell.speed(), 0.5));
  });
  shell.rain = (n = 40, kind = 'coin', colors = ['#ff4d6d', '#ffb703', '#52e07a', '#3fa9ff', '#b36bff', '#ff2e8a']) => {
    const h = shell.stage.clientHeight;
    for (let i = 0; i < n; i++) {
      const p = document.createElement('div');
      p.className = kind === 'coin' ? 'slot-coin' : 'slot-confetti';
      p.style.left = `${Math.random() * 100}%`;
      p.style.setProperty('--fall', `${h + 80}px`);
      p.style.setProperty('--rot', `${(Math.random() * 2 - 1) * 900}deg`);
      p.style.animationDuration = `${1.4 + Math.random() * 1.6}s`;
      p.style.animationDelay = `${Math.random() * 1.2}s`;
      if (kind !== 'coin') p.style.background = colors[i % colors.length];
      shell.stage.appendChild(p);
      setTimeout(() => p.remove(), 4500);
    }
  };
  // Counts the win up in a "BIG / MEGA / EPIC WIN" overlay for wins of 10x and more.
  shell.bigWin = async (cents, bet) => {
    const x = cents / bet;
    if (x < 10) return;
    const [label, cls] = x >= 200 ? ['EPIC WIN', 'epic'] : x >= 50 ? ['MEGA WIN', 'mega'] : ['BIG WIN', ''];
    shell.rain(x >= 50 ? 70 : 40, 'coin');
    const p = shell.overlay(`<div class="title ${cls}">${label}</div><div class="count"><span class="c">◎</span> <span class="n">0.00</span></div><div class="sub">${x.toFixed(2)}x your bet</div>`, 4200);
    const n = shell.stage.querySelector('.slot-overlay .n');
    const t0 = performance.now(), dur = 2200 * shell.speed();
    const tick = (now) => {
      if (!n.isConnected) return;
      const f = Math.min(1, (now - t0) / Math.max(dur, 1));
      n.textContent = coins(Math.floor(cents * (1 - (1 - f) ** 3)));
      if (f < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    await p;
  };
  shell.charge = (cents) => setBalance(state.me.balance - cents);
  return shell;
}

// In-page modal (no browser dialogs). Returns a promise of the clicked button's value.
function slotModal(html, buttons = [{ label: 'Close', value: false, primary: true }]) {
  return new Promise((done) => {
    const back = document.createElement('div');
    back.className = 'slot-modal-back';
    back.innerHTML = `<div class="slot-modal">${html}<div class="actions">${buttons.map((b, i) => `<button data-i="${i}" class="${b.primary ? 'btn-primary' : 'btn-ghost'}">${esc(b.label)}</button>`).join('')}</div></div>`;
    const close = (val) => { back.remove(); done(val); };
    back.addEventListener('click', (e) => { if (e.target === back) close(false); });
    back.querySelectorAll('[data-i]').forEach((b) => b.addEventListener('click', () => close(buttons[b.dataset.i].value)));
    document.body.appendChild(back);
  });
}
