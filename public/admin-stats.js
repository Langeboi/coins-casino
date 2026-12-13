// Admin stats dashboard: #/stats?tab=overview|games|players|payments|bonuses&from=&to=&bucket=&game=&user=
// Uses the helpers from app.js ($, esc, coins, api, guard, toast). Charts are hand-drawn SVG, no libraries.

// Categorical slots in fixed order (validated for a dark surface). Colour follows the entity, never its rank.
const VIZ = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
const POS = '#338ced';
const NEG = '#eb6263';

const statsState = { hiddenSeries: {} };
const pct = (x, d = 1) => (x === null || x === undefined ? '–' : `${(x * 100).toFixed(d)}%`);
const int = (n) => Number(n || 0).toLocaleString();
const statSigned = (c) => `<span class="${c >= 0 ? 'pos' : 'neg'}">${coins(c)}</span>`;
const shortCoins = (c) => {
  const v = c / 100;
  const a = Math.abs(v);
  return a >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : a >= 1e4 ? `${(v / 1e3).toFixed(0)}k` : a >= 1e3 ? `${(v / 1e3).toFixed(1)}k` : v.toFixed(a < 10 && a > 0 ? 2 : 0);
};
const iso = (d) => d.toISOString().slice(0, 10);
const daysAgo = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() - n); return iso(d); };
const PRESETS = [
  ['today', 'Today', () => [daysAgo(0), daysAgo(0)]],
  ['7d', '7 days', () => [daysAgo(6), daysAgo(0)]],
  ['30d', '30 days', () => [daysAgo(29), daysAgo(0)]],
  ['90d', '90 days', () => [daysAgo(89), daysAgo(0)]],
  ['ytd', 'This year', () => [`${new Date().getUTCFullYear()}-01-01`, daysAgo(0)]],
  ['all', 'All time', () => ['', '']],
];

function statsParams() {
  const p = new URLSearchParams(location.hash.split('?')[1] || '');
  // Default is the last 30 days; the "all" flag keeps "All time" from snapping back to it.
  if (!p.has('from') && !p.has('to') && p.get('all') !== '1') { const [f, t] = PRESETS[2][2](); p.set('from', f); p.set('to', t); }
  return p;
}
function statsHref(changes) {
  const p = statsParams();
  for (const [k, v] of Object.entries(changes)) { if (v === null || v === '') p.delete(k); else p.set(k, v); }
  return `#/stats?${p}`;
}
const rangeQuery = (p) => new URLSearchParams([...['from', 'to', 'bucket'].filter((k) => p.get(k)).map((k) => [k, p.get(k)])]).toString();
// Game ids are user-visible names; a stable colour per game so a filter never repaints survivors.
const GAME_ORDER = ['roulette', 'mega', 'crash', 'blackjack', 'surge', 'baccarat', 'plinko', 'dice', 'mines', 'limbo', 'towers', 'coinflip', 'jackpot', 'jamboree', 'cascade', 'carnival'];
function colorFor(name, all) {
  const known = GAME_ORDER.indexOf(name);
  if (known >= 0 && known < VIZ.length) return VIZ[known];
  const rest = all.filter((g) => !GAME_ORDER.includes(g)).sort();
  return VIZ[(GAME_ORDER.length + rest.indexOf(name)) % VIZ.length];
}

// ------------------------------------------------------------------ chart primitives
function niceTicks(min, max, count = 4, integer = false) {
  if (min === max) { max = min + 1; }
  const step0 = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = Math.max(integer ? 1 : 0, [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0));
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const out = [];
  for (let v = lo; v <= hi + step / 2; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}
function bucketLabel(b) {
  if (b.length > 10) return b.slice(5); // MM-DD HH:00
  return b.slice(5, 10) === '01' && b.endsWith('-01') ? b.slice(0, 7) : b.slice(5);
}

let chartSeq = 0;
// rows: [{bucket, ...}] ; series: [{key, label, color}] ; kind: 'line' | 'bar' (bar = one series, signed)
function timeChart(rows, series, { kind = 'line', fmt = shortCoins, tipFmt = coins, height = 220, width = 760 } = {}) {
  const id = `ch${++chartSeq}`;
  const W = width; const H = height; const L = 52; const R = 12; const T = 12; const B = 26;
  const visible = series.filter((s) => !statsState.hiddenSeries[s.key]);
  const vals = rows.flatMap((r) => visible.map((s) => r[s.key] || 0));
  const ticks = niceTicks(Math.min(0, ...vals), Math.max(0, ...vals, kind === 'bar' ? 0 : 1), 4, fmt === int);
  const y0 = ticks[0]; const y1 = ticks[ticks.length - 1];
  const y = (v) => T + (H - T - B) * (1 - (v - y0) / (y1 - y0 || 1));
  const n = Math.max(rows.length, 1);
  const bw = (W - L - R) / n;
  const x = (i) => L + bw * i + bw / 2;
  let svg = `<svg viewBox="0 0 ${W} ${H}" class="viz-svg" role="img" aria-label="${esc(series.map((s) => s.label).join(', '))} over time">`;
  for (const t of ticks) {
    svg += `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}" class="${t === 0 ? 'viz-zero' : 'viz-grid'}"/>`;
    svg += `<text x="${L - 6}" y="${y(t) + 4}" text-anchor="end" class="viz-tick">${esc(fmt(t))}</text>`;
  }
  const every = Math.ceil(n / Math.max(3, Math.floor(W / 95)));
  rows.forEach((r, i) => { if (i % every === 0) svg += `<text x="${x(i)}" y="${H - 6}" text-anchor="middle" class="viz-tick">${esc(bucketLabel(r.bucket))}</text>`; });
  if (kind === 'bar') {
    const s = visible[0];
    if (s) rows.forEach((r, i) => {
      const v = r[s.key] || 0;
      if (!v) return;
      const top = Math.min(y(v), y(0)); const h = Math.max(Math.abs(y(v) - y(0)), 1);
      const w = Math.max(Math.min(bw - 2, 28), 1);
      svg += `<rect x="${x(i) - w / 2}" y="${top}" width="${w}" height="${h}" rx="${Math.min(4, w / 2)}" fill="${v >= 0 ? s.color : NEG}"/>`;
    });
  } else {
    for (const s of visible) {
      const pts = rows.map((r, i) => `${x(i).toFixed(1)},${y(r[s.key] || 0).toFixed(1)}`).join(' ');
      svg += `<polyline points="${pts}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
      if (rows.length === 1) svg += `<circle cx="${x(0)}" cy="${y(rows[0][s.key] || 0)}" r="4" fill="${s.color}"/>`;
    }
  }
  svg += `<line class="viz-cross" x1="0" x2="0" y1="${T}" y2="${H - B}" style="display:none"/>`;
  svg += `<rect class="viz-hit" x="${L}" y="0" width="${W - L - R}" height="${H}" fill="transparent"/></svg>`;
  const legend = series.length > 1 ? `<div class="viz-legend">${series.map((s) => `<button class="viz-key ${statsState.hiddenSeries[s.key] ? 'off' : ''}" data-series="${esc(s.key)}"><i style="background:${s.color}"></i>${esc(s.label)}</button>`).join('')}</div>` : '';
  chartData[id] = { rows, series: visible, n, L, R, W, tipFmt, x };
  return `<div class="viz" id="${id}">${legend}${svg}<div class="viz-tip hidden"></div></div>`;
}
const chartData = {};

// Horizontal bars for comparing categories: items [{label, value, color?, sub?}]
function barList(items, { fmt = coins, signedColor = false } = {}) {
  if (!items.length) return '<p class="muted">No data in this range.</p>';
  const max = Math.max(...items.map((i) => Math.abs(i.value)), 1);
  return `<div class="viz-bars">${items.map((i) => `<div class="viz-bar-row" title="${esc(i.label)}: ${esc(fmt(i.value))}">
    <span class="viz-bar-label">${esc(i.label)}</span>
    <span class="viz-bar-track"><span class="viz-bar-fill" style="width:${(Math.abs(i.value) / max) * 100}%;background:${signedColor ? (i.value >= 0 ? POS : NEG) : i.color || POS}"></span></span>
    <span class="viz-bar-val">${esc(fmt(i.value))}${i.sub ? ` <span class="muted">${esc(i.sub)}</span>` : ''}</span></div>`).join('')}</div>`;
}

function wireCharts(root, rerender) {
  root.querySelectorAll('.viz').forEach((el) => {
    const d = chartData[el.id];
    if (!d) return;
    const svg = el.querySelector('svg'); const tip = el.querySelector('.viz-tip'); const cross = el.querySelector('.viz-cross');
    const hit = el.querySelector('.viz-hit');
    hit.addEventListener('mousemove', (e) => {
      const box = svg.getBoundingClientRect();
      const sx = ((e.clientX - box.left) / box.width) * d.W;
      const i = Math.min(d.n - 1, Math.max(0, Math.floor(((sx - d.L) / (d.W - d.L - d.R)) * d.n)));
      const r = d.rows[i];
      if (!r) return;
      cross.setAttribute('x1', d.x(i)); cross.setAttribute('x2', d.x(i)); cross.style.display = '';
      tip.innerHTML = `<b>${esc(r.bucket)}</b>${d.series.map((s) => `<div><i style="background:${s.color}"></i>${esc(s.label)}: <b>${esc(d.tipFmt(r[s.key] || 0))}</b></div>`).join('')}`;
      tip.classList.remove('hidden');
      const px = (d.x(i) / d.W) * box.width;
      tip.style.left = `${Math.min(px + 12, box.width - tip.offsetWidth - 4)}px`;
    });
    hit.addEventListener('mouseleave', () => { tip.classList.add('hidden'); cross.style.display = 'none'; });
    el.querySelectorAll('[data-series]').forEach((b) => b.addEventListener('click', () => {
      statsState.hiddenSeries[b.dataset.series] = !statsState.hiddenSeries[b.dataset.series];
      rerender();
    }));
  });
}

// ------------------------------------------------------------------ building blocks
const tile = (label, value, sub = '') => `<div class="kpi"><div class="kpi-label">${esc(label)}</div><div class="kpi-value">${value}</div>${sub ? `<div class="kpi-sub">${sub}</div>` : ''}</div>`;
const card = (title, body, extra = '') => `<div class="card"><div class="card-head"><h2>${esc(title)}</h2>${extra}</div>${body}</div>`;
const userLink = (id, email) => `<a class="link" href="${statsHref({ tab: 'players', user: id, game: null })}">${esc(email)}</a>`;
const gameLink = (g) => `<a class="link" href="${statsHref({ tab: 'games', game: g, user: null })}">${esc(g)}</a>`;
const when = (s) => esc((s || '').slice(0, 16));
function grid(rows, cols) {
  if (!rows.length) return '<p class="muted">Nothing in this range.</p>';
  return `<div class="tscroll"><table class="list stats-table"><tr>${cols.map((c) => `<th class="${c.num ? 'num' : ''}">${esc(c.head)}</th>`).join('')}</tr>
    ${rows.map((r) => `<tr>${cols.map((c) => `<td class="${c.num ? 'num' : ''}">${c.cell(r)}</td>`).join('')}</tr>`).join('')}</table></div>`;
}
const winsTable = (rows) => grid(rows, [
  { head: 'When', cell: (r) => when(r.created_at) }, { head: 'Game', cell: (r) => gameLink(r.game) }, { head: 'Player', cell: (r) => userLink(r.user_id, r.email) },
  { head: 'Bet', num: 1, cell: (r) => coins(r.amount) }, { head: 'Payout', num: 1, cell: (r) => coins(r.payout) },
  { head: 'Multiplier', num: 1, cell: (r) => `${(r.multiplier || 0).toFixed(2)}×` }, { head: 'Profit', num: 1, cell: (r) => statSigned(r.profit) },
]);
const statusPill = (s) => `<span class="pill pill-${esc(s)}">${esc(s)}</span>`;

// ------------------------------------------------------------------ main view
async function viewStats(v) {
  if (needLogin()) return;
  if (!state.me.isAdmin) { v.innerHTML = '<div class="card"><h1>Admins only</h1></div>'; return; }
  const p = statsParams();
  const tab = p.get('tab') || 'overview';
  const preset = PRESETS.find(([, , f]) => { const [a, b] = f(); return a === (p.get('from') || '') && b === (p.get('to') || ''); })?.[0];
  const tabs = [['overview', 'Overview'], ['games', 'Games'], ['players', 'Players'], ['payments', 'Deposits & withdrawals'], ['bonuses', 'Bonuses']];
  v.innerHTML = `<div class="stats">
    <div class="stats-head"><h1>Stats</h1><a href="#/admin" class="muted">Admin tools →</a></div>
    <div class="tabs stats-tabs">${tabs.map(([k, l]) => `<a href="${statsHref({ tab: k, game: null, user: null, sort: null, offset: null })}" class="${tab === k ? 'active' : ''}">${l}</a>`).join('')}</div>
    <div class="stats-filters">
      <div class="seg">${PRESETS.map(([k, l, f]) => { const [a, b] = f(); return `<a class="${preset === k ? 'active' : ''}" href="${statsHref({ from: a || null, to: b || null, all: a ? null : '1' })}">${l}</a>`; }).join('')}</div>
      <label>From<input type="date" id="sf" value="${esc(p.get('from') || '')}"></label>
      <label>To<input type="date" id="st" value="${esc(p.get('to') || '')}"></label>
      <label>Group by<select id="sb">${['', 'hour', 'day', 'week', 'month'].map((b) => `<option value="${b}" ${b === (p.get('bucket') || '') ? 'selected' : ''}>${b || 'auto'}</option>`).join('')}</select></label>
      <span class="muted small">Times are UTC</span>
    </div>
    <div id="stats-body"><p class="muted">Loading…</p></div></div>`;
  const apply = () => { location.hash = statsHref({ from: $('#sf').value || null, to: $('#st').value || null, bucket: $('#sb').value || null, all: $('#sf').value || $('#st').value ? null : '1' }); };
  ['#sf', '#st', '#sb'].forEach((s) => $(s).addEventListener('change', apply));
  const body = $('#stats-body');
  const rq = rangeQuery(p);
  const render = async () => {
    for (const k of Object.keys(chartData)) delete chartData[k];
    if (tab === 'games' && p.get('game')) await renderGame(body, p.get('game'), rq);
    else if (tab === 'games') await renderGames(body, rq);
    else if (tab === 'players' && p.get('user')) await renderUser(body, p.get('user'), rq);
    else if (tab === 'players') await renderPlayers(body, p, rq);
    else if (tab === 'payments') await renderPayments(body, rq);
    else if (tab === 'bonuses') await renderBonuses(body, rq);
    else await renderOverview(body, rq);
    wireCharts(body, render);
  };
  try { await render(); } catch (e) { body.innerHTML = `<div class="card"><p class="neg">${esc(e.message)}</p></div>`; }
}

async function renderOverview(body, rq) {
  const o = await api(`/api/admin/stats/overview?${rq}`);
  const k = o.kpis; const l = o.live;
  body.innerHTML = `
    <div class="kpis">
      ${tile('Wagered', coins(k.wagered), `${int(k.rounds)} rounds · ${int(k.players)} players`)}
      ${tile('GGR (house win)', statSigned(k.ggr), `RTP ${pct(k.rtp, 2)}`)}
      ${tile('NGR (after bonuses)', statSigned(k.ngr), `Bonuses + rakeback ${coins(k.bonus_cost)}`)}
      ${tile('Deposits', coins(k.deposits), `${int(k.deposit_count)} from ${int(k.depositors)} players · ${int(k.first_time_depositors)} first-time`)}
      ${tile('Withdrawals', coins(k.withdrawals), `${int(k.withdrawal_count)} · ${coins(k.withdrawals_pending)} still pending`)}
      ${tile('Net deposits', statSigned(k.net_deposits))}
      ${tile('New signups', int(k.signups))}
      ${tile('Biggest single win', coins(k.biggest_win), `Avg bet ${coins(k.avg_bet)}`)}
    </div>
    <div class="kpis kpis-live">
      ${tile('Player balances now', coins(l.player_balances), `${int(l.players_total)} accounts`)}
      ${tile('Active bonuses', int(l.active_bonuses.n), coins(l.active_bonuses.amount) + ' Coins')}
      ${tile('Withdrawals to review', int(l.withdrawals_pending_review))}
      ${tile('KYC to review', int(l.kyc_pending))}
      ${tile('Open blackjack hands', int(l.open_blackjack_hands))}
    </div>
    ${card('GGR per period', timeChart(o.series, [{ key: 'ggr', label: 'GGR', color: POS }], { kind: 'bar' }), '<span class="muted small">Below zero means players won</span>')}
    ${card('Wagered and paid out', timeChart(o.series, [{ key: 'wagered', label: 'Wagered', color: VIZ[0] }, { key: 'paid', label: 'Paid out', color: VIZ[1] }]))}
    ${card('Deposits and withdrawals', timeChart(o.series, [{ key: 'deposits', label: 'Deposits', color: VIZ[2] }, { key: 'withdrawals', label: 'Withdrawals', color: VIZ[1] }]))}
    <div class="grid2">
      ${card('Active players', timeChart(o.series, [{ key: 'players', label: 'Players who bet', color: VIZ[0] }], { fmt: int, tipFmt: int, height: 220, width: 380 }))}
      ${card('Signups', timeChart(o.series, [{ key: 'signups', label: 'Signups', color: VIZ[6] }], { kind: 'bar', fmt: int, tipFmt: int, height: 220, width: 380 }))}
    </div>
    ${card('Ledger by type', grid(o.ledger_by_type, [{ head: 'Type', cell: (r) => esc(r.type) }, { head: 'Entries', num: 1, cell: (r) => int(r.count) }, { head: 'Coins', num: 1, cell: (r) => statSigned(r.amount) }]))}`;
}

async function renderGames(body, rq) {
  const g = await api(`/api/admin/stats/games?${rq}`);
  const names = g.games.map((r) => r.game);
  const wagerSeries = names.map((n) => ({ key: `${n}:wagered`, label: n, color: colorFor(n, names) }));
  body.innerHTML = `
    ${card('Games', grid(g.games, [
      { head: 'Game', cell: (r) => gameLink(r.game) }, { head: 'Rounds', num: 1, cell: (r) => int(r.rounds) }, { head: 'Players', num: 1, cell: (r) => int(r.players) },
      { head: 'Wagered', num: 1, cell: (r) => coins(r.wagered) }, { head: 'Paid out', num: 1, cell: (r) => coins(r.paid) }, { head: 'GGR', num: 1, cell: (r) => statSigned(r.ggr) },
      { head: 'RTP', num: 1, cell: (r) => pct(r.rtp, 2) }, { head: 'Avg bet', num: 1, cell: (r) => coins(r.avg_bet) }, { head: 'Max bet', num: 1, cell: (r) => coins(r.max_bet) },
      { head: 'Player win rate', num: 1, cell: (r) => pct(r.player_win_rate) }, { head: 'Biggest win', num: 1, cell: (r) => coins(r.biggest_win) },
    ]), '<span class="muted small">Click a game for details</span>')}
    <div class="grid2">
      ${card('GGR by game', barList(g.games.map((r) => ({ label: r.game, value: r.ggr })), { signedColor: true }))}
      ${card('Share of wagers', barList(g.games.map((r) => ({ label: r.game, value: r.wagered, color: colorFor(r.game, names) })), { fmt: (x) => coins(x) }))}
    </div>
    ${names.length ? card('Wagered per game', timeChart(g.series, wagerSeries)) : ''}
    ${card('Biggest wins', winsTable(g.biggest_wins))}`;
}

async function renderGame(body, game, rq) {
  const g = await api(`/api/admin/stats/games/${encodeURIComponent(game)}?${rq}`);
  const t = g.totals;
  body.innerHTML = `
    <p><a class="link" href="${statsHref({ game: null })}">← All games</a></p>
    <h2 class="cap">${esc(game)}</h2>
    <div class="kpis">
      ${tile('Wagered', coins(t.wagered), `${int(t.rounds)} rounds`)}
      ${tile('Paid out', coins(t.paid))}
      ${tile('GGR', statSigned(t.ggr))}
      ${tile('RTP', pct(t.rtp, 2), `Players win ${pct(t.player_win_rate)} of rounds`)}
      ${tile('Players', int(t.players), `Avg bet ${coins(t.avg_bet)}`)}
      ${tile('Biggest win', coins(t.biggest_win), `Max bet ${coins(t.max_bet)}`)}
    </div>
    ${card('GGR per period', timeChart(g.series, [{ key: 'ggr', label: 'GGR', color: POS }], { kind: 'bar' }))}
    ${card('Wagered and paid out', timeChart(g.series, [{ key: 'wagered', label: 'Wagered', color: VIZ[0] }, { key: 'paid', label: 'Paid out', color: VIZ[1] }]))}
    <div class="grid2">
      ${card('Rounds per period', timeChart(g.series, [{ key: 'rounds', label: 'Rounds', color: VIZ[0] }], { kind: 'bar', fmt: int, tipFmt: int, height: 220, width: 380 }))}
      ${card('Bet sizes (Coins)', barList(g.bet_sizes.map((b) => ({ label: b.label, value: b.rounds, sub: `${coins(b.wagered)} wagered` })), { fmt: int }))}
    </div>
    ${card('Top players', grid(g.top_players, [
      { head: 'Player', cell: (r) => userLink(r.user_id, r.email) }, { head: 'Rounds', num: 1, cell: (r) => int(r.rounds) },
      { head: 'Wagered', num: 1, cell: (r) => coins(r.wagered) }, { head: 'Paid out', num: 1, cell: (r) => coins(r.paid) }, { head: 'GGR', num: 1, cell: (r) => statSigned(r.ggr) },
    ]))}
    ${card('Biggest wins', winsTable(g.biggest_wins))}`;
}

async function renderPlayers(body, p, rq) {
  const sort = p.get('sort') || 'wagered'; const dir = p.get('dir') || 'desc';
  const offset = Number(p.get('offset') || 0);
  const q = new URLSearchParams(rq);
  for (const k of ['sort', 'dir', 'q', 'active']) if (p.get(k)) q.set(k, p.get(k));
  q.set('offset', offset); q.set('limit', 50);
  const u = await api(`/api/admin/stats/users?${q}`);
  const sortHead = (key, label) => {
    const next = sort === key && dir === 'desc' ? 'asc' : 'desc';
    return `<a class="link" href="${statsHref({ sort: key, dir: next, offset: null })}">${label}${sort === key ? (dir === 'desc' ? ' ↓' : ' ↑') : ''}</a>`;
  };
  const cols = [
    ['Player', null, (r) => `${userLink(r.id, r.email)}<br><span class="muted small">${esc(r.first_name)} ${esc(r.last_name)} · ${esc(r.country)}</span>`],
    ['Joined', 'created_at', (r) => when(r.created_at).slice(0, 10)],
    ['KYC', null, (r) => statusPill(r.kyc_status)],
    ['Rounds', 'rounds', (r) => int(r.rounds)],
    ['Wagered', 'wagered', (r) => coins(r.wagered)],
    ['GGR', 'ggr', (r) => statSigned(r.ggr)],
    ['RTP', null, (r) => pct(r.rtp)],
    ['Deposits', 'deposits', (r) => coins(r.deposits)],
    ['Withdrawals', 'withdrawals', (r) => coins(r.withdrawals)],
    ['Net dep.', 'net_deposits', (r) => statSigned(r.net_deposits)],
    ['Balance', 'balance', (r) => coins(r.balance)],
    ['Last bet', 'last_bet', (r) => when(r.last_bet)],
  ];
  const csv = new URLSearchParams(q); csv.set('format', 'csv'); csv.set('limit', 500); csv.set('offset', 0);
  body.innerHTML = card('Players', `
    <div class="row" style="margin-bottom:12px">
      <input id="pq" placeholder="Search email, name or id" value="${esc(p.get('q') || '')}" style="flex:1">
      <label class="check"><input type="checkbox" id="pa" ${p.get('active') === '1' ? 'checked' : ''}> Active in range only</label>
      <a class="btn-ghost btnlike" href="/api/admin/stats/users?${csv}">Download CSV</a>
    </div>
    <p class="muted small">Activity columns cover the chosen dates; balance and KYC are current. ${int(u.total)} players.</p>
    <div class="tscroll"><table class="list stats-table"><tr>${cols.map(([h, key], i) => `<th class="${i >= 3 && i !== 6 ? 'num' : ''}">${key ? sortHead(key, h) : h}</th>`).join('')}</tr>
    ${u.users.map((r) => `<tr>${cols.map(([, , f], i) => `<td class="${i >= 3 && i !== 6 ? 'num' : ''}">${f(r)}</td>`).join('')}</tr>`).join('')}</table></div>
    <div class="row" style="margin-top:12px;justify-content:space-between">
      ${offset > 0 ? `<a class="link" href="${statsHref({ offset: Math.max(0, offset - 50) || null })}">← Previous</a>` : '<span></span>'}
      <span class="muted small">${u.total ? `${offset + 1}–${Math.min(offset + 50, u.total)} of ${int(u.total)}` : ''}</span>
      ${offset + 50 < u.total ? `<a class="link" href="${statsHref({ offset: offset + 50 })}">Next →</a>` : '<span></span>'}
    </div>`);
  $('#pq').addEventListener('keydown', (e) => { if (e.key === 'Enter') location.hash = statsHref({ q: e.target.value.trim() || null, offset: null }); });
  $('#pa').addEventListener('change', (e) => { location.hash = statsHref({ active: e.target.checked ? '1' : null, offset: null }); });
}

async function renderUser(body, id, rq) {
  const d = await api(`/api/admin/stats/users/${encodeURIComponent(id)}?${rq}`);
  const u = d.user; const L = d.lifetime; const R = d.in_range;
  const sub = new URLSearchParams(location.hash.split('?')[1] || '').get('sub') || 'bets';
  const subTabs = [['bets', 'Bets'], ['transactions', 'Ledger'], ['deposits', 'Deposits'], ['withdrawals', 'Withdrawals'], ['bonuses', 'Bonuses']];
  const subTable = {
    bets: () => grid(d.recent_bets, [{ head: 'When', cell: (r) => when(r.created_at) }, { head: 'Game', cell: (r) => gameLink(r.game) }, { head: 'Bet', num: 1, cell: (r) => coins(r.amount) }, { head: 'Payout', num: 1, cell: (r) => coins(r.payout) }, { head: 'Profit', num: 1, cell: (r) => (r.status === 'settled' ? statSigned(r.payout - r.amount) : statusPill('active')) }]),
    transactions: () => grid(d.transactions, [{ head: 'When', cell: (r) => when(r.created_at) }, { head: 'Type', cell: (r) => esc(r.type) }, { head: 'Amount', num: 1, cell: (r) => statSigned(r.amount) }, { head: 'Balance after', num: 1, cell: (r) => coins(r.balance_after) }, { head: 'Ref', cell: (r) => `<span class="muted small">${esc(r.ref)}</span>` }]),
    deposits: () => grid(d.deposits, [{ head: 'When', cell: (r) => when(r.created_at) }, { head: 'Coin', cell: (r) => esc(r.currency) }, { head: 'Crypto', num: 1, cell: (r) => esc(r.crypto_amount) }, { head: 'Requested', num: 1, cell: (r) => coins(r.coins_requested) }, { head: 'Credited', num: 1, cell: (r) => coins(r.coins_credited) }, { head: 'Status', cell: (r) => statusPill(r.status) }]),
    withdrawals: () => grid(d.withdrawals, [{ head: 'When', cell: (r) => when(r.created_at) }, { head: 'Coin', cell: (r) => esc(r.currency) }, { head: 'Coins', num: 1, cell: (r) => coins(r.coins) }, { head: 'Address', cell: (r) => `<span class="mono">${esc(r.address)}</span>` }, { head: 'Status', cell: (r) => statusPill(r.status) }, { head: 'Note', cell: (r) => esc(r.note) }]),
    bonuses: () => grid(d.bonuses, [{ head: 'When', cell: (r) => when(r.created_at) }, { head: 'Kind', cell: (r) => esc(r.kind) }, { head: 'Amount', num: 1, cell: (r) => coins(r.amount) }, { head: 'Wagered', num: 1, cell: (r) => `${coins(r.wagered)} / ${coins(r.wager_required)}` }, { head: 'Status', cell: (r) => statusPill(r.status) }]),
  };
  body.innerHTML = `
    <p><a class="link" href="${statsHref({ user: null, sub: null })}">← All players</a></p>
    <div class="card"><div class="card-head"><h2>${esc(u.first_name)} ${esc(u.last_name)} <span class="muted small">#${u.id}</span></h2>${statusPill(u.kyc_status)}</div>
      <div class="muted small">${esc(u.email)} · born ${esc(u.date_of_birth)} · ${esc(u.address_line1)}, ${esc(u.postal_code)} ${esc(u.city)}, ${esc(u.country)}${u.phone ? ` · ${esc(u.phone)}` : ''}<br>
      Joined ${when(u.created_at)} · first bet ${when(L.first_bet) || '–'} · last bet ${when(L.last_bet) || '–'}${u.is_admin ? ' · admin' : ''}</div></div>
    <div class="kpis">
      ${tile('Balance', coins(u.balance))}
      ${tile('Lifetime deposits', coins(L.deposits), `${int(L.deposit_count)} deposits`)}
      ${tile('Lifetime withdrawals', coins(L.withdrawals))}
      ${tile('Net deposits', statSigned(L.net_deposits))}
      ${tile('Lifetime wagered', coins(L.wagered), `${int(L.rounds)} rounds · RTP ${pct(L.rtp)}`)}
      ${tile('Lifetime GGR', statSigned(L.ggr), `Bonus net ${coins(L.bonus_net)}`)}
      ${tile('Wagered in range', coins(R.wagered), `${int(R.rounds)} rounds`)}
      ${tile('GGR in range', statSigned(R.ggr), `RTP ${pct(R.rtp)}`)}
    </div>
    ${card('Wagered and GGR', timeChart(d.series, [{ key: 'wagered', label: 'Wagered', color: VIZ[0] }, { key: 'ggr', label: 'GGR', color: VIZ[1] }]))}
    <div class="grid2">
      ${card('By game (in range)', grid(d.by_game, [{ head: 'Game', cell: (r) => gameLink(r.game) }, { head: 'Rounds', num: 1, cell: (r) => int(r.rounds) }, { head: 'Wagered', num: 1, cell: (r) => coins(r.wagered) }, { head: 'GGR', num: 1, cell: (r) => statSigned(r.ggr) }, { head: 'RTP', num: 1, cell: (r) => pct(r.rtp) }]))}
      ${card('Biggest wins (all time)', grid(d.biggest_wins, [{ head: 'When', cell: (r) => when(r.created_at) }, { head: 'Game', cell: (r) => esc(r.game) }, { head: 'Bet', num: 1, cell: (r) => coins(r.amount) }, { head: 'Profit', num: 1, cell: (r) => statSigned(r.profit) }]))}
    </div>
    <div class="card"><div class="tabs stats-tabs">${subTabs.map(([k, l]) => `<a href="${statsHref({ sub: k })}" class="${sub === k ? 'active' : ''}">${l}</a>`).join('')}</div>
      ${(subTable[sub] || subTable.bets)()}<p class="muted small">Latest entries, all time.</p></div>`;
}

async function renderPayments(body, rq) {
  const p = await api(`/api/admin/stats/payments?${rq}`);
  const coinsList = p.deposits_by_coin.map((r) => r.currency);
  const sum = (rows, k) => rows.reduce((a, r) => a + (r[k] || 0), 0);
  const coinCols = [{ head: 'Coin', cell: (r) => esc(r.currency) }, { head: 'Count', num: 1, cell: (r) => int(r.count) }, { head: 'Players', num: 1, cell: (r) => int(r.users) },
    { head: 'Coins', num: 1, cell: (r) => coins(r.coins) }, { head: 'Average', num: 1, cell: (r) => coins(r.avg) }, { head: 'Largest', num: 1, cell: (r) => coins(r.max) }];
  body.innerHTML = `
    <div class="kpis">
      ${tile('Deposited', coins(sum(p.deposits_by_coin, 'coins')), `${int(sum(p.deposits_by_coin, 'count'))} deposits`)}
      ${tile('Withdrawn', coins(sum(p.withdrawals_by_coin, 'coins')), `${int(sum(p.withdrawals_by_coin, 'count'))} withdrawals`)}
      ${tile('Net', statSigned(sum(p.deposits_by_coin, 'coins') - sum(p.withdrawals_by_coin, 'coins')))}
      ${tile('Deposit success rate', pct((p.deposits_by_status.find((r) => r.status === 'credited')?.count || 0) / (sum(p.deposits_by_status, 'count') || 1)), 'Credited ÷ all requests')}
    </div>
    ${card('Deposits and withdrawals', timeChart(p.series, [{ key: 'deposits', label: 'Deposits', color: VIZ[2] }, { key: 'withdrawals', label: 'Withdrawals', color: VIZ[1] }]))}
    ${card('Net flow (deposits minus withdrawals)', timeChart(p.series, [{ key: 'net', label: 'Net', color: POS }], { kind: 'bar' }))}
    ${coinsList.length ? card('Deposits by coin', timeChart(p.deposit_series_by_coin, coinsList.slice(0, 8).map((c, i) => ({ key: c, label: c, color: VIZ[i] })))) : ''}
    <div class="grid2">
      ${card('Deposits by coin', grid(p.deposits_by_coin, coinCols))}
      ${card('Withdrawals by coin', grid(p.withdrawals_by_coin, coinCols))}
      ${card('Deposit requests by status', grid(p.deposits_by_status, [{ head: 'Status', cell: (r) => statusPill(r.status) }, { head: 'Count', num: 1, cell: (r) => int(r.count) }, { head: 'Requested', num: 1, cell: (r) => coins(r.coins_requested) }, { head: 'Credited', num: 1, cell: (r) => coins(r.coins_credited) }]))}
      ${card('Withdrawals by status', grid(p.withdrawals_by_status, [{ head: 'Status', cell: (r) => statusPill(r.status) }, { head: 'Count', num: 1, cell: (r) => int(r.count) }, { head: 'Coins', num: 1, cell: (r) => coins(r.coins) }]))}
    </div>
    ${card('Top depositors', grid(p.top_depositors, [{ head: 'Player', cell: (r) => userLink(r.user_id, r.email) }, { head: 'Deposits', num: 1, cell: (r) => int(r.count) }, { head: 'Coins', num: 1, cell: (r) => coins(r.coins) }]))}
    ${card('Latest deposits', grid(p.recent.deposits, [{ head: 'When', cell: (r) => when(r.created_at) }, { head: 'Player', cell: (r) => userLink(r.user_id, r.email) }, { head: 'Coin', cell: (r) => esc(r.currency) }, { head: 'Crypto', num: 1, cell: (r) => esc(r.crypto_amount) }, { head: 'Credited', num: 1, cell: (r) => coins(r.coins_credited) }, { head: 'Status', cell: (r) => statusPill(r.status) }]))}
    ${card('Latest withdrawals', grid(p.recent.withdrawals, [{ head: 'When', cell: (r) => when(r.created_at) }, { head: 'Player', cell: (r) => userLink(r.user_id, r.email) }, { head: 'Coin', cell: (r) => esc(r.currency) }, { head: 'Coins', num: 1, cell: (r) => coins(r.coins) }, { head: 'Status', cell: (r) => statusPill(r.status) }]))}`;
}

async function renderBonuses(body, rq) {
  const b = await api(`/api/admin/stats/bonuses?${rq}`);
  const k = b.kpis;
  body.innerHTML = `
    <div class="kpis">
      ${tile('Bonus granted', coins(k.granted), `${int(k.count)} bonuses`)}
      ${tile('Taken back (forfeits)', coins(k.forfeited), `${int(k.forfeited_count)} forfeited`)}
      ${tile('Net bonus cost', coins(k.net_cost))}
      ${tile('Completed wagering', pct(k.completion_rate), `${int(k.completed)} done · ${int(k.active)} still active`)}
      ${tile('Wagering progress', pct(k.wager_progress), 'Wagered ÷ required, all bonuses in range')}
    </div>
    ${card('Granted and forfeited', timeChart(b.series, [{ key: 'granted', label: 'Granted', color: VIZ[0] }, { key: 'forfeited', label: 'Forfeited', color: VIZ[1] }]))}
    ${card('By kind and status', grid(b.by_status, [{ head: 'Kind', cell: (r) => esc(r.kind) }, { head: 'Status', cell: (r) => statusPill(r.status) }, { head: 'Count', num: 1, cell: (r) => int(r.count) }, { head: 'Amount', num: 1, cell: (r) => coins(r.amount) }, { head: 'Wagered / required', num: 1, cell: (r) => `${coins(r.wagered)} / ${coins(r.wager_required)}` }]))}
    ${card('Active bonuses now', grid(b.active, [{ head: 'Player', cell: (r) => userLink(r.user_id, r.email) }, { head: 'Since', cell: (r) => when(r.created_at) }, { head: 'Bonus', num: 1, cell: (r) => coins(r.amount) },
      { head: 'Progress', cell: (r) => `<div class="progress"><span style="width:${Math.min(100, (r.wagered / r.wager_required) * 100)}%"></span></div><span class="muted small">${coins(r.wagered)} / ${coins(r.wager_required)}</span>` }]))}`;
}
