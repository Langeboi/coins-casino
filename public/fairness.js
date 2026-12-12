// FeatureSpins: provably fair page. Seed management (see, rotate, history) and a verifier that recomputes any
// result in the browser from the server seed, client seed and nonce, using its own SHA-256 below, so nothing
// about the check depends on the server.
//
// Formula (src/fair.js): floats come from HMAC-SHA256(key = serverSeed, message = "clientSeed:nonce:round"),
// round = 0, 1, 2...; each 32-byte digest gives 8 floats (4 bytes big-endian / 2^32).
// Shared tables (roulette, crash) use a fresh server seed per round, clientSeed = the game name, nonce = round id.
//
// New games: add an entry to FAIR_GAMES (label, inputs, floats needed, render).

// ------------------------------------------------------------------ SHA-256 / HMAC (no dependencies)
const SHA_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
function sha256Bytes(msg) {
  const len = msg.length, bitLen = len * 8;
  const padded = new Uint8Array(((len + 9 + 63) >> 6) << 6);
  padded.set(msg); padded[len] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, Math.floor(bitLen / 2 ** 32)); dv.setUint32(padded.length - 4, bitLen >>> 0);
  const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const W = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < padded.length; o += 64) {
    for (let i = 0; i < 16; i++) W[i] = dv.getUint32(o + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + SHA_K[i] + W[i]) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  H.forEach((x, i) => ov.setUint32(i * 4, x));
  return out;
}
const utf8 = (s) => new TextEncoder().encode(s);
const toHex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const sha256Hex = (s) => toHex(sha256Bytes(utf8(s)));
function hmacSha256(key, msg) {
  let k = utf8(key);
  if (k.length > 64) k = sha256Bytes(k);
  const ipad = new Uint8Array(64 + msg.length), opad = new Uint8Array(64 + 32);
  for (let i = 0; i < 64; i++) { ipad[i] = (k[i] || 0) ^ 0x36; opad[i] = (k[i] || 0) ^ 0x5c; }
  ipad.set(msg, 64);
  opad.set(sha256Bytes(ipad), 64);
  return sha256Bytes(opad);
}
// The same float stream as src/fair.js floats().
function fairFloats(serverSeed, clientSeed, nonce, n) {
  const out = [], digests = [];
  for (let round = 0; out.length < n; round++) {
    const d = hmacSha256(serverSeed, utf8(`${clientSeed}:${nonce}:${round}`));
    digests.push({ round, hex: toHex(d) });
    const dv = new DataView(d.buffer);
    for (let i = 0; i < 32 && out.length < n; i += 4) out.push(dv.getUint32(i) / 2 ** 32);
  }
  return { floats: out, digests };
}

// ------------------------------------------------------------------ Game rules (mirror src/games/*)
const FAIR_RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const FAIR_SUITS = ['♠', '♥', '♦', '♣'];
const fairCard = (f) => { const i = Math.floor(f * 52); return { rank: FAIR_RANKS[i % 13], suit: FAIR_SUITS[Math.floor(i / 13)] }; };
const fvBacValue = (c) => (c.rank === 'A' ? 1 : ['10', 'J', 'Q', 'K'].includes(c.rank) ? 0 : Number(c.rank));
const fvBacTotal = (h) => h.reduce((s, c) => s + fvBacValue(c), 0) % 10;
function fvBacDeal(floats) {
  let i = 0;
  const next = () => fairCard(floats[i++]);
  const player = [next(), next()], banker = [next(), next()];
  let p = fvBacTotal(player), b = fvBacTotal(banker);
  if (p < 8 && b < 8) {
    let third = null;
    if (p <= 5) { third = next(); player.push(third); }
    let draws;
    if (!third) draws = b <= 5;
    else {
      const t = fvBacValue(third);
      draws = b <= 2 || (b === 3 && t !== 8) || (b === 4 && t >= 2 && t <= 7) || (b === 5 && t >= 4 && t <= 7) || (b === 6 && (t === 6 || t === 7));
    }
    if (draws) banker.push(next());
    p = fvBacTotal(player); b = fvBacTotal(banker);
  }
  return { player, banker, playerTotal: p, bankerTotal: b, winner: p > b ? 'player' : b > p ? 'banker' : 'tie' };
}
const rouletteColor = (slot) => (slot === 0 ? 'green' : slot <= 7 ? 'red' : 'black');
function crashFromFloat(f) {
  const { houseEdge, maxMultiplier } = state.cfg.crash;
  return Math.min(Math.max(1, Math.floor((100 * (1 - houseEdge)) / (1 - f)) / 100), maxMultiplier);
}
const cardsHtml = (cards) => `<div class="fv-cards">${cards.map((c) => cardHtml(c)).join('')}</div>`; // cardHtml: app.js

const FAIR_GAMES = {
  dice: {
    label: 'Dice', kind: 'player',
    inputs: [['direction', 'Roll', 'select', [['over', 'Over'], ['under', 'Under']]], ['target', 'Target', 'number', '50.50']],
    floats: () => 1,
    render(f, p) {
      const roll = Math.floor(f[0] * 10000) / 100;
      const t = Number(p.target);
      const win = p.direction === 'under' ? roll < t : roll > t;
      return { big: roll.toFixed(2), sub: p.target ? `Roll ${p.direction} ${t.toFixed(2)}: <b class="${win ? 'pos' : 'neg'}">${win ? 'win' : 'loss'}</b>` : '', steps: [`roll = floor(${f[0].toFixed(10)} × 10000) / 100 = ${roll.toFixed(2)}`] };
    },
  },
  plinko: {
    label: 'Plinko', kind: 'player',
    inputs: [['mode', 'Mode', 'select', [['normal', 'Normal'], ['extreme', 'Extreme']]], ['risk', 'Risk', 'select', [['easy', 'Easy'], ['normal', 'Normal'], ['hard', 'Hard']]], ['rows', 'Rows', 'select', () => Object.keys(state.cfg.plinko.normal).map((r) => [r, r])]],
    floats: (p) => (p.mode === 'extreme' ? state.cfg.plinko.extreme.rows : Number(p.rows)),
    render(f, p) {
      const path = f.map((x) => (x < 0.5 ? 'L' : 'R'));
      const slot = path.filter((x) => x === 'R').length;
      const table = p.mode === 'extreme' ? state.cfg.plinko.extreme.multipliers : state.cfg.plinko.normal[p.rows]?.[p.risk];
      const m = table?.[slot];
      return { big: m !== undefined ? `${m}x` : `Slot ${slot}`, sub: `Slot ${slot} of ${f.length} (counted from the left)`, steps: [`Each row: float < 0.5 bounces left, otherwise right`, `Path: ${path.join(' ')}`] };
    },
  },
  baccarat: {
    label: 'Baccarat', kind: 'player', inputs: [], floats: () => 6,
    render(f) {
      const r = fvBacDeal(f);
      return {
        big: r.winner === 'tie' ? 'Tie' : `${r.winner[0].toUpperCase() + r.winner.slice(1)} wins`,
        sub: `Player ${r.playerTotal} · Banker ${r.bankerTotal}`,
        html: `<div class="fv-hands"><div><span class="muted small">Player</span>${cardsHtml(r.player)}</div><div><span class="muted small">Banker</span>${cardsHtml(r.banker)}</div></div>`,
        steps: ['Card = floor(float × 52): rank = i mod 13 (A..K), suit = floor(i / 13) (♠ ♥ ♦ ♣)', 'Deal order: player, player, banker, banker, then third cards by the standard drawing rules'],
      };
    },
  },
  blackjack: {
    label: 'Blackjack', kind: 'player', inputs: [['cards', 'Cards to show', 'number', '12']], floats: (p) => Math.min(52, Math.max(4, Number(p.cards) || 12)),
    render(f) {
      const cards = f.map(fairCard);
      const label = (i) => (i === 0 ? 'You' : i === 1 ? 'Dealer' : i === 2 ? 'You' : i === 3 ? 'Hole' : `#${i + 1}`);
      return {
        big: `${cards[0].rank}${cards[0].suit} ${cards[2].rank}${cards[2].suit} vs ${cards[1].rank}${cards[1].suit}`,
        sub: 'Your two cards against the dealer\'s up card',
        html: `<div class="fv-stream">${cards.map((c, i) => `<div><span class="muted small">${label(i)}</span>${cardHtml(c)}</div>`).join('')}</div>`,
        steps: ['Cards come off the stream in order: you, dealer, you, dealer (hole card), then every hit, double, split and dealer draw takes the next card'],
      };
    },
  },
  roulette: {
    label: 'Roulette', kind: 'round', inputs: [], floats: () => 1,
    render(f) {
      const slot = Math.floor(f[0] * state.cfg.roulette.slots);
      const color = rouletteColor(slot);
      return { big: `<span class="fv-ball ${color}">${slot}</span> ${color[0].toUpperCase() + color.slice(1)}`, sub: '0 is green, 1-7 red, 8-14 black', steps: [`slot = floor(${f[0].toFixed(10)} × ${state.cfg.roulette.slots}) = ${slot}`] };
    },
  },
  crash: {
    label: 'Crash', kind: 'round', inputs: [], floats: () => 1,
    render(f) {
      const m = crashFromFloat(f[0]);
      const edge = state.cfg.crash.houseEdge;
      return { big: `${m.toFixed(2)}x`, sub: 'Crash point', steps: [`crash = floor(100 × ${1 - edge} / (1 − ${f[0].toFixed(10)})) / 100, at least 1.00x, at most ${state.cfg.crash.maxMultiplier}x`] };
    },
  },
};

// ------------------------------------------------------------------ Page
async function viewFairness(v, sub) {
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const tab = sub === 'seeds' ? 'seeds' : sub === 'how' ? 'how' : 'verify';
  v.innerHTML = `
    <div class="page-head"><h1>Provably fair</h1><p class="muted">Check any result yourself. Nothing here needs to trust us: the maths runs in your browser.</p></div>
    <nav class="subtabs">${[['verify', 'Verify a result'], ['seeds', 'My seeds'], ['how', 'How it works']].map(([k, l]) => `<a href="#/fairness/${k}" class="${k === tab ? 'active' : ''}">${l}</a>`).join('')}</nav>
    <div id="ftab"></div>`;
  const el = $('#ftab');
  if (tab === 'seeds') return renderSeedManager(el);
  if (tab === 'how') return renderFairHow(el);
  return renderVerifier(el, params);
}

async function renderVerifier(el, params) {
  const pre = { game: params.get('game') || 'dice', serverSeed: params.get('serverSeed') || '', clientSeed: params.get('clientSeed') || '', nonce: params.get('nonce') || '0', hash: params.get('hash') || '' };
  let bet = null;
  if (params.get('bet') && state.me) {
    bet = await api(`/api/bets/${encodeURIComponent(params.get('bet'))}`).catch((e) => { toast(e.message, true); return null; });
    if (bet) {
      Object.assign(pre, { game: bet.game, serverSeed: bet.fair.serverSeed || '', clientSeed: bet.fair.clientSeed, nonce: String(bet.fair.nonce), hash: bet.fair.serverSeedHash || '' });
      const r = bet.result || {};
      if (bet.game === 'dice') Object.assign(pre, { direction: r.direction, target: r.target });
      if (bet.game === 'plinko') Object.assign(pre, { mode: r.mode, risk: r.risk === 'extreme' ? 'normal' : r.risk, rows: r.rows });
    }
  }
  for (const k of ['direction', 'target', 'mode', 'risk', 'rows', 'cards']) if (params.get(k)) pre[k] = params.get(k);
  if (!FAIR_GAMES[pre.game]) pre.game = 'dice';

  el.innerHTML = `
    ${bet ? `<div class="card fv-bet"><div><b>Bet #${bet.id}</b> · ${esc(gameName(bet.game))} · ${esc(fmtDate(bet.createdAt))}</div>
      <div>Bet ${coins(bet.amount)} · paid ${coins(bet.payout)} · ${signed(bet.profit)}</div>
      ${bet.fair.kind === 'player' && !bet.fair.revealed ? `<div class="fv-warn">This bet used your <b>current</b> seed pair. Its server seed stays secret until you rotate it, so the result can't be checked yet. <a class="link" href="#/fairness/seeds">Rotate seeds</a></div>` : ''}</div>` : ''}
    <div class="fv-grid">
      <div class="card fv-form">
        <label>Game<select id="fvgame">${Object.entries(FAIR_GAMES).map(([k, g]) => `<option value="${k}" ${k === pre.game ? 'selected' : ''}>${esc(g.label)}</option>`).join('')}</select></label>
        <label>Server seed<input id="fvss" class="mono" spellcheck="false" autocomplete="off" placeholder="Revealed after you rotate (or after the round)" value="${esc(pre.serverSeed)}"></label>
        <label>Server seed hash <span class="muted small">(optional, shown before you bet)</span><input id="fvhash" class="mono" spellcheck="false" autocomplete="off" value="${esc(pre.hash)}"></label>
        <div class="grid2">
          <label><span id="fvcslabel">Client seed</span><input id="fvcs" class="mono" spellcheck="false" autocomplete="off" value="${esc(pre.clientSeed)}"></label>
          <label><span id="fvnlabel">Nonce</span><input id="fvnonce" type="number" min="0" step="1" value="${esc(pre.nonce)}"></label>
        </div>
        <div id="fvextra" class="grid2"></div>
        <p class="muted small" id="fvnote"></p>
      </div>
      <div class="card fv-out" id="fvout"></div>
    </div>`;

  const extra = () => {
    const g = FAIR_GAMES[$('#fvgame').value];
    $('#fvextra').innerHTML = g.inputs.map(([key, label, type, opts]) => {
      if (type === 'select') {
        const list = typeof opts === 'function' ? opts() : opts;
        return `<label>${label}<select data-fv="${key}">${list.map(([val, l]) => `<option value="${esc(val)}" ${String(pre[key] ?? '') === String(val) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
      }
      return `<label>${label}<input data-fv="${key}" type="number" step="0.01" value="${esc(pre[key] ?? opts)}"></label>`;
    }).join('');
    const round = g.kind === 'round';
    $('#fvcslabel').textContent = round ? 'Client seed (the game name)' : 'Client seed';
    $('#fvnlabel').textContent = round ? 'Round number' : 'Nonce';
    if (round && !$('#fvcs').value) $('#fvcs').value = $('#fvgame').value;
    $('#fvnote').innerHTML = round
      ? 'Shared tables use a new server seed every round. The round number and its seed are in your bet history, and each seed is shown on the table as soon as the round is over.'
      : 'Your bets use your own seed pair. The nonce counts up by one with every bet. You can see your current seed hash and rotate it under <a class="link" href="#/fairness/seeds">My seeds</a>.';
    $('#fvextra').querySelectorAll('[data-fv]').forEach((i) => i.addEventListener('input', compute));
    compute();
  };
  function compute() {
    const g = FAIR_GAMES[$('#fvgame').value];
    const p = {};
    $('#fvextra').querySelectorAll('[data-fv]').forEach((i) => { p[i.dataset.fv] = i.value; });
    const ss = $('#fvss').value.trim(), cs = $('#fvcs').value.trim(), nonce = $('#fvnonce').value.trim(), hash = $('#fvhash').value.trim().toLowerCase();
    const out = $('#fvout');
    if (!ss) { out.innerHTML = `<div class="fv-empty"><div class="fv-big muted">?</div><p class="muted">Enter a server seed to see the result.</p></div>`; return; }
    if (!/^\d+$/.test(nonce)) { out.innerHTML = '<p class="neg">The nonce is a whole number, starting at 0.</p>'; return; }
    const ssHash = sha256Hex(ss);
    const { floats, digests } = fairFloats(ss, cs, nonce, g.floats(p));
    const r = g.render(floats, p);
    const hashOk = hash ? ssHash === hash : null;
    out.innerHTML = `
      <div class="fv-result"><div class="muted small">${esc(g.label)} result</div><div class="fv-big">${r.big}</div>${r.sub ? `<div class="muted">${r.sub}</div>` : ''}${r.html || ''}</div>
      <div class="fv-check ${hashOk === null ? '' : hashOk ? 'ok' : 'bad'}">${hashOk === null ? 'SHA-256 of the server seed:' : hashOk ? '✓ Server seed matches the hash you were shown' : '✗ This server seed does not match the hash'}<div class="mono small">${ssHash}</div></div>
      <details class="fv-steps"><summary>Step by step</summary>
        <ol>
          <li>HMAC-SHA256(key = server seed, message = <span class="mono">"${esc(cs)}:${esc(nonce)}:round"</span>)</li>
          ${digests.map((d) => `<li>round ${d.round}: <span class="mono small">${d.hex}</span></li>`).join('')}
          <li>Every 4 bytes → a number from 0 to 1 (bytes ÷ 2<sup>32</sup>): ${floats.map((x) => `<span class="mono small">${x.toFixed(10)}</span>`).join(', ')}</li>
          ${r.steps.map((s) => `<li>${esc(s)}</li>`).join('')}
        </ol></details>`;
  }
  $('#fvgame').addEventListener('change', () => { if (FAIR_GAMES[$('#fvgame').value].kind === 'round') $('#fvcs').value = $('#fvgame').value; extra(); });
  ['#fvss', '#fvcs', '#fvnonce', '#fvhash'].forEach((s) => $(s).addEventListener('input', compute));
  extra();
}

async function renderSeedManager(el) {
  if (!state.me) {
    el.innerHTML = `<div class="card"><h2>My seeds</h2><p class="muted">Log in to see and change your seeds. You can still <a class="link" href="#/fairness/verify">verify results</a> without an account.</p><a href="#/login"><button class="btn-primary">Log in</button></a></div>`;
    return;
  }
  const s = await api('/api/fair/seeds');
  const a = s.active;
  const copy = (txt) => `<button type="button" class="chip fv-copy" data-copy="${esc(txt)}" title="Copy">Copy</button>`;
  el.innerHTML = `
    <div class="grid2 fv-seeds">
      <div class="card"><h2>Active seeds</h2>
        <div class="fv-kv"><span class="muted">Server seed (hashed)</span><div class="fv-val"><span class="mono">${esc(a.serverSeedHash)}</span>${copy(a.serverSeedHash)}</div></div>
        <div class="fv-kv"><span class="muted">Client seed</span><div class="fv-val"><span class="mono">${esc(a.clientSeed)}</span>${copy(a.clientSeed)}</div></div>
        <div class="fv-kv"><span class="muted">Bets made with this pair</span><div class="fv-val num">${a.nonce.toLocaleString()}</div></div>
        <p class="muted small">The server seed stays secret while you play so results can't be predicted. Its hash is fixed, so it can't be changed behind your back either.</p>
      </div>
      <div class="card"><h2>Rotate seeds</h2>
        <p class="muted">Rotating reveals your current server seed, so you can check every bet made with it, and starts a new pair.</p>
        <label>New client seed<div class="row"><input id="fvnewcs" class="mono" maxlength="64" placeholder="Leave empty for a random one" style="flex:1"><button type="button" class="btn-ghost" id="fvrand">Random</button></div></label>
        <button class="btn-primary" id="fvrot" style="margin-top:12px">Reveal and rotate</button>
        <div id="fvrevealed"></div>
      </div>
    </div>
    <div class="card"><h2>Revealed seeds</h2>${s.previous.length ? `<div class="table-wrap"><table class="list fv-prev"><tr><th>Revealed</th><th>Server seed</th><th>Client seed</th><th>Bets</th><th></th></tr>
      ${s.previous.map((p) => `<tr><td style="white-space:nowrap">${esc(fmtDate(p.revealedAt))}</td><td class="mono small">${esc(p.serverSeed)}<div class="muted">hash ${esc(p.serverSeedHash.slice(0, 16))}…</div></td><td class="mono small">${esc(p.clientSeed)}</td><td>${p.nonces ? `nonce 0–${p.nonces - 1}` : 'none'}</td>
        <td><a class="link" href="#/fairness/verify?serverSeed=${encodeURIComponent(p.serverSeed)}&clientSeed=${encodeURIComponent(p.clientSeed)}&nonce=0&hash=${p.serverSeedHash}">Verify</a></td></tr>`).join('')}</table></div>`
    : '<p class="muted">None yet. Seeds show up here once you rotate.</p>'}</div>`;
  el.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => navigator.clipboard?.writeText(b.dataset.copy).then(() => toast('Copied'))));
  $('#fvrand').addEventListener('click', () => { const r = new Uint8Array(8); crypto.getRandomValues(r); $('#fvnewcs').value = toHex(r); });
  $('#fvrot').addEventListener('click', guard(async () => {
    const cs = $('#fvnewcs').value.trim();
    const r = await api('/api/fair/rotate', { method: 'POST', body: cs ? { clientSeed: cs } : {} });
    await renderSeedManager(el);
    const old = r.revealed;
    $('#fvrevealed').innerHTML = `<div class="fv-check ok" style="margin-top:14px">Revealed server seed<div class="mono small">${esc(old.serverSeed)}</div>
      <div class="small" style="margin-top:6px">${old.lastNonce >= 0 ? `Covers nonces 0–${old.lastNonce}. ` : ''}<a class="link" href="#/fairness/verify?serverSeed=${encodeURIComponent(old.serverSeed)}&clientSeed=${encodeURIComponent(old.clientSeed)}&nonce=0&hash=${old.serverSeedHash}">Verify these bets</a></div></div>`;
    toast('Seeds rotated');
  }));
}

function renderFairHow(el) {
  el.innerHTML = `<div class="card fv-how">
    <h2>How provably fair works</h2>
    <ol>
      <li><b>Before you bet</b> we pick a secret random <i>server seed</i> and show you its SHA-256 hash. The hash locks the seed in: we can't swap it later without the hash changing.</li>
      <li><b>You add a client seed.</b> It's random by default and you can set your own any time, so we can't know the final input in advance either.</li>
      <li><b>Every bet</b> uses HMAC-SHA256(server seed, "client seed:nonce:round"). The nonce goes up by one per bet, so no two bets share a result.</li>
      <li><b>When you rotate</b>, the old server seed is revealed. Hash it and compare with what you were shown, then recompute any bet on the <a class="link" href="#/fairness/verify">verifier</a> or with your own code.</li>
    </ol>
    <h2>Shared tables</h2>
    <p class="muted">Roulette and Crash have one result for everybody, so each round gets its own server seed. Its hash is on the table while bets are open, and the seed is shown when the round ends. The client seed is the game name (<span class="mono">roulette</span> or <span class="mono">crash</span>) and the nonce is the round number.</p>
    <h2>Turning numbers into results</h2>
    <table class="list"><tr><th>Game</th><th>Rule</th></tr>
      <tr><td>Dice</td><td>roll = floor(float × 10000) / 100, giving 0.00–99.99</td></tr>
      <tr><td>Plinko</td><td>one float per row: below 0.5 goes left, otherwise right</td></tr>
      <tr><td>Roulette</td><td>slot = floor(float × ${state.cfg.roulette.slots}); 0 green, 1–7 red, 8–14 black</td></tr>
      <tr><td>Crash</td><td>floor(100 × ${1 - state.cfg.crash.houseEdge} / (1 − float)) / 100, between 1.00x and ${state.cfg.crash.maxMultiplier}x</td></tr>
      <tr><td>Blackjack, Baccarat</td><td>each card = floor(float × 52) from an infinite deck, dealt in order</td></tr>
    </table>
    <h2>Check it with your own code</h2>
    <pre class="fv-code">const crypto = require('crypto');
function floats(serverSeed, clientSeed, nonce, n) {
  const out = [];
  for (let round = 0; out.length &lt; n; round++) {
    const h = crypto.createHmac('sha256', serverSeed).update(\`\${clientSeed}:\${nonce}:\${round}\`).digest();
    for (let i = 0; i &lt; 32 &amp;&amp; out.length &lt; n; i += 4) out.push(h.readUInt32BE(i) / 2 ** 32);
  }
  return out;
}</pre></div>`;
}
