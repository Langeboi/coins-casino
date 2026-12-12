// Mega Roulette: one shared wheel with a fixed pointer at the top. Loaded before app.js and uses its
// helpers ($, api, esc, coins, toast, panelAmount…) at call time.
// The server decides the segment when betting closes (src/games/mega.js). The browser only animates the wheel
// to that segment. The animation is for show: every spin ends on the real result, and the way it gets
// there (slow crawl, overshoot and rock back, crawling past 150x) never changes what was rolled.
const MEGA_PICKS = ['1', '2', '5', '150'];
const MEGA_COLORS = { 0: '#2a3647', 1: '#3d8bfd', 2: '#9b6bff', 5: '#ff5d8f', 150: '#f2b632' };
const MEGA_SPIN_MS = 11000; // wheel animation; the server keeps the result up for spinSeconds in total

// Autobet survives leaving and coming back to the page (not a reload).
const megaAuto = { running: false, settings: null, current: 0, played: 0, profit: 0, placedRound: null };

function viewMega(v) {
  const label = (p) => (p === '0' ? 'Miss' : `${p}x`);
  v.innerHTML = `
    <div class="game-layout">
      <div class="card bet-panel">
        <div class="seg" id="mmode"><button data-mode="manual">Manual</button><button data-mode="auto">Auto</button></div>
        <div id="mmanual">
          ${panelAmount('mamt')}
          <div class="quick-grid"><button data-add="1">+1</button><button data-add="10">+10</button><button data-add="100">+100</button><button data-clear>Clear</button></div>
          <p class="panel-hint">Click a multiplier to bet on it. You can back more than one in the same round.</p>
        </div>
        <div id="mautobox" class="hidden">
          <div class="auto-row">
            <label>Amount per multiplier<input id="mab-amt" type="number" step="0.01" min="${(state.cfg?.minBet || 100) / 100}" value="1.00"></label>
            <div class="ab-field"><span>Multipliers</span><div class="seg m-seg" id="mab-picks">${MEGA_PICKS.map((p) => `<button type="button" class="chip m-pick-${p}" data-abp="${p}">${p}x</button>`).join('')}</div></div>
            <label>Rounds<input id="mab-rounds" type="number" step="1" min="0" value="10" title="0 = until you stop it"></label>
            <div class="ab-field"><span>On loss</span><div class="seg" id="mab-loss"><button type="button" data-loss="same">Same bet</button><button type="button" data-loss="double">Double</button></div></div>
            <label>Stop if down<input id="mab-sl" type="number" step="0.01" min="0" value="0" title="0 = off"></label>
            <button class="btn-primary ab-go" id="mab-go">Start autobet</button>
          </div>
          <p class="muted ab-info" id="mab-info">Bets the same amount on each picked multiplier every round while this tab is open. Wins go back to the base amount.</p>
        </div>
        <div class="m-odds" id="modds"></div>
      </div>
      <div class="card game-stage mega">
        <div class="r-head m-head">
          <h1>Mega Roulette</h1>
          <div class="m-drought" id="mdrought" title="Rounds since the wheel last stopped on 150x"><span class="m-gem"></span><span id="mdroughttxt">150x</span></div>
        </div>
        <div class="m-wheel-wrap" id="mwrap">
          <div class="m-wheel-box" id="mbox">
            <canvas id="mwheel"></canvas>
            <svg class="m-pointer" id="mptr" viewBox="0 0 40 52" aria-hidden="true"><defs><linearGradient id="mptrg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#cfd8e6"/></linearGradient></defs><path d="M20 50 L4 12 A16 16 0 1 1 36 12 Z" fill="url(#mptrg)" stroke="#10161f" stroke-width="3" stroke-linejoin="round"/><circle cx="20" cy="15" r="6" fill="#10161f"/><circle cx="20" cy="15" r="3" fill="#f2b632"/></svg>
            <div class="m-hub" id="mhub"><span class="m-hub-big" id="mhubbig">…</span><span class="m-hub-sub" id="mhubsub">Connecting…</span></div>
          </div>
        </div>
        <div class="r-timer" id="mtimer"><div class="r-timer-bar" id="mbar"></div><span class="r-timer-label" id="mtime">Connecting…</span></div>
        <div class="r-status">
          <span id="minfo"></span>
          <div class="m-history" id="mhist" title="Last results, newest first"></div>
        </div>
        <div class="bet-cols m-cols">
          ${MEGA_PICKS.map((p) => `<div class="bet-col">
            <button class="r-bet m-bet m-bet-${p}" data-p="${p}"><b>${p}x</b><span class="r-x" id="mx-${p}"></span></button>
            <div class="col-total" id="mt-${p}"></div>
            <ul class="col-bets" id="mb-${p}"></ul>
          </div>`).join('')}
        </div>
      </div>
    </div>`;
  wireAmount('mamt');
  const amt = $('#mamt');
  v.querySelectorAll('[data-add]').forEach((b) => b.addEventListener('click', () => { amt.value = (Number(amt.value || 0) + Number(b.dataset.add)).toFixed(2); }));
  v.querySelector('[data-clear]').addEventListener('click', () => { amt.value = '0.00'; });

  const canvas = $('#mwheel'), ctx = canvas.getContext('2d'), box = $('#mbox'), ptr = $('#mptr');
  const L = {
    st: null, offset: 0, wheel: null, face: null, size: 0, dpr: 1,
    angle: 0, // degrees, clockwise. The wheel coordinate under the pointer is (-angle) mod 360.
    anim: null, animatedRound: null, resultFor: null, resultHtml: '', poll: null, raf: null,
    kick: 0, lastSeg: null, lastAngle: 0, lastT: 0, glow: 0, win: null, burst: [],
  };
  const alive = () => document.body.contains(v) && v.contains(canvas);
  const serverNow = () => Date.now() + L.offset;
  const segDeg = () => 360 / L.wheel.length;
  const mod = (a, n) => ((a % n) + n) % n;
  const underPointer = (angle) => Math.floor(mod(-angle, 360) / segDeg());
  // Angle that puts fraction f (0..1, clockwise inside the segment) of segment i under the pointer.
  const angleFor = (i, f) => -(i + f) * segDeg();

  function stop() { clearInterval(L.poll); cancelAnimationFrame(L.raf); removeEventListener('resize', onResize); }

  // ---------------------------------------------------------------- drawing
  function buildFace() {
    const css = Math.min(box.parentElement.clientWidth, 460);
    const dpr = Math.min(devicePixelRatio || 1, 2);
    if (css === L.size && dpr === L.dpr && L.face) return;
    L.size = css; L.dpr = dpr;
    box.style.width = box.style.height = `${css}px`;
    canvas.width = canvas.height = Math.round(css * dpr);
    canvas.style.width = canvas.style.height = `${css}px`;
    const face = document.createElement('canvas');
    face.width = face.height = canvas.width;
    const g = face.getContext('2d');
    const S = face.width, c = S / 2, R = S / 2 - 4 * dpr;
    const n = L.wheel.length, step = (Math.PI * 2) / n;
    g.translate(c, c);
    // Rim
    g.beginPath(); g.arc(0, 0, R, 0, Math.PI * 2); g.fillStyle = '#0b1017'; g.fill();
    const bandOut = R * 0.93, bandIn = R * 0.66;
    for (let i = 0; i < n; i++) {
      const p = L.wheel[i];
      const a0 = -Math.PI / 2 + i * step, a1 = a0 + step;
      const out = p === '150' ? R * 0.985 : bandOut;
      g.beginPath(); g.arc(0, 0, out, a0, a1); g.arc(0, 0, bandIn, a1, a0, true); g.closePath();
      g.fillStyle = MEGA_COLORS[p]; g.fill();
      // Darker inner half gives the band some depth.
      g.beginPath(); g.arc(0, 0, bandIn + (out - bandIn) * 0.38, a0, a1); g.arc(0, 0, bandIn, a1, a0, true); g.closePath();
      g.fillStyle = '#00000033'; g.fill();
    }
    // Separators
    g.strokeStyle = '#0b1017'; g.lineWidth = Math.max(1, 0.9 * dpr);
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + i * step;
      g.beginPath(); g.moveTo(Math.cos(a) * bandIn, Math.sin(a) * bandIn); g.lineTo(Math.cos(a) * R, Math.sin(a) * R); g.stroke();
    }
    // Gold edge around the 150x segment and a gem just inside it.
    const top = L.wheel.indexOf('150');
    if (top >= 0) {
      const a0 = -Math.PI / 2 + top * step, a1 = a0 + step, am = (a0 + a1) / 2;
      g.save(); g.shadowColor = '#ffd166'; g.shadowBlur = 14 * dpr;
      g.beginPath(); g.arc(0, 0, R * 0.985, a0, a1); g.arc(0, 0, bandIn, a1, a0, true); g.closePath();
      g.strokeStyle = '#ffe9a8'; g.lineWidth = 1.5 * dpr; g.stroke(); g.restore();
      g.save(); g.rotate(am + Math.PI / 2); g.translate(0, -bandIn + R * 0.075);
      g.fillStyle = '#f2b632'; g.beginPath(); g.moveTo(0, -R * 0.045); g.lineTo(R * 0.03, 0); g.lineTo(0, R * 0.045); g.lineTo(-R * 0.03, 0); g.closePath(); g.fill();
      g.fillStyle = '#fff6d6'; g.font = `800 ${Math.round(R * 0.06)}px "Space Grotesk", Inter, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('150x', 0, R * 0.11);
      g.restore();
    }
    // Outer ticks and the inner disc.
    g.beginPath(); g.arc(0, 0, R, 0, Math.PI * 2); g.strokeStyle = '#2a3647'; g.lineWidth = 3 * dpr; g.stroke();
    const disc = g.createRadialGradient(0, 0, R * 0.1, 0, 0, bandIn);
    disc.addColorStop(0, '#1e2734'); disc.addColorStop(1, '#121a24');
    g.beginPath(); g.arc(0, 0, bandIn - 1, 0, Math.PI * 2); g.fillStyle = disc; g.fill();
    // Faint spokes so the spin reads even when the band blurs.
    g.strokeStyle = '#ffffff0d'; g.lineWidth = 2 * dpr;
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      g.beginPath(); g.moveTo(Math.cos(a) * R * 0.47, Math.sin(a) * R * 0.47); g.lineTo(Math.cos(a) * (bandIn - 6 * dpr), Math.sin(a) * (bandIn - 6 * dpr)); g.stroke();
    }
    L.face = face;
  }

  function draw(t) {
    const S = canvas.width, c = S / 2, dpr = L.dpr, R = S / 2 - 4 * dpr;
    ctx.clearRect(0, 0, S, S);
    ctx.save(); ctx.translate(c, c); ctx.rotate((L.angle * Math.PI) / 180); ctx.drawImage(L.face, -c, -c);
    // 150x heartbeat while the wheel is slow and the gold segment is close to the pointer.
    const n = L.wheel.length, step = (Math.PI * 2) / n;
    if (L.glow > 0.01) {
      const top = L.wheel.indexOf('150'), a0 = -Math.PI / 2 + top * step;
      ctx.save(); ctx.globalAlpha = L.glow * (0.55 + 0.45 * Math.sin(t / 90));
      ctx.shadowColor = '#ffd166'; ctx.shadowBlur = 30 * dpr;
      ctx.beginPath(); ctx.arc(0, 0, R * 0.985, a0, a0 + step); ctx.arc(0, 0, R * 0.66, a0 + step, a0, true); ctx.closePath();
      ctx.fillStyle = '#fff3c4'; ctx.fill(); ctx.restore();
    }
    // Winning segment flashes once the wheel stops.
    if (L.win) {
      const a0 = -Math.PI / 2 + L.win.segment * step;
      const k = Math.max(0, 1 - (t - L.win.at) / 2400);
      ctx.save(); ctx.globalAlpha = 0.35 + 0.4 * Math.abs(Math.sin((t - L.win.at) / 160)) * k;
      ctx.beginPath(); ctx.arc(0, 0, R * 0.995, a0, a0 + step); ctx.arc(0, 0, R * 0.64, a0 + step, a0, true); ctx.closePath();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5 * dpr; ctx.stroke(); ctx.fillStyle = '#ffffff30'; ctx.fill(); ctx.restore();
    }
    ctx.restore();
    // Shine on the top half, fixed (doesn't spin).
    const sh = ctx.createLinearGradient(0, 0, 0, S);
    sh.addColorStop(0, '#ffffff12'); sh.addColorStop(0.5, '#ffffff00');
    ctx.beginPath(); ctx.arc(c, c, R, 0, Math.PI * 2); ctx.fillStyle = sh; ctx.fill();
    // Gold burst for a 150x.
    if (L.burst.length) {
      ctx.save(); ctx.translate(c, c);
      L.burst = L.burst.filter((p) => p.life > 0);
      for (const p of L.burst) {
        p.x += p.vx; p.y += p.vy; p.vy += 0.12 * dpr; p.life -= 1;
        ctx.globalAlpha = Math.min(1, p.life / 40); ctx.fillStyle = p.c;
        ctx.fillRect(p.x, p.y, p.s, p.s);
      }
      ctx.restore();
    }
  }

  // Pointer: leans back while the wheel races, and flicks each time a segment edge passes once it's slow.
  function movePointer(t) {
    const dt = Math.max(1, t - L.lastT);
    const speed = Math.abs(L.angle - L.lastAngle) / dt * 1000; // deg/s
    L.lastAngle = L.angle; L.lastT = t;
    const seg = underPointer(L.angle);
    if (L.lastSeg !== null && seg !== L.lastSeg && speed < 260) L.kick = Math.min(26, 10 + speed * 0.06);
    L.lastSeg = seg;
    L.kick *= 0.86;
    const lean = speed >= 260 ? Math.min(16, 6 + speed / 120) : 0;
    ptr.style.transform = `translateX(-50%) rotate(${(-(lean + L.kick)).toFixed(2)}deg)`;
    // The 150x glow: only when the wheel is crawling and 150x is within a few segments either side.
    const top = L.wheel.indexOf('150');
    const d = Math.min(mod(seg - top, L.wheel.length), mod(top - seg, L.wheel.length));
    const want = L.anim && speed < 220 && d <= 6 ? 1 - d / 7 : 0;
    L.glow += (want - L.glow) * 0.12;
    $('#mwrap').classList.toggle('m-tense', want > 0.4);
  }

  // ---------------------------------------------------------------- spin
  // A small seeded RNG from the round hash, so everyone watching sees the same tease.
  function rngFrom(hex) {
    let s = parseInt(String(hex).slice(0, 8), 16) >>> 0 || 1;
    return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 2 ** 32; };
  }

  function plan(r, fromAngle) {
    const n = L.wheel.length;
    const rnd = rngFrom(r.hash);
    const top = L.wheel.indexOf('150');
    // The pointer meets segments in falling index order (the wheel turns clockwise).
    // ahead = segments still to come before 150x; behind = segments since 150x passed.
    const ahead = mod(r.segment - top, n); // 150x is this many segments past the stop
    const behind = mod(top - r.segment, n); // 150x passed this many segments before the stop
    let f, style;
    if (r.segment === top) { f = 0.82 + rnd() * 0.12; style = 'crawl'; } // just tips over onto 150x
    else if (ahead >= 1 && ahead <= 3) { f = 0.03 + rnd() * 0.08; style = 'crawl'; } // stops short of 150x
    else if (behind >= 1 && behind <= 4) { f = 0.55 + rnd() * 0.4; style = 'crawl'; } // crawls past 150x
    else {
      const k = rnd();
      if (k < 0.38) { style = 'rock'; f = 0.25 + rnd() * 0.4; }
      else if (k < 0.72) { style = 'crawl'; f = 0.03 + rnd() * 0.09; } // nearly tips into the next segment
      else { style = 'crawl'; f = 0.3 + rnd() * 0.45; }
    }
    const end = angleFor(r.segment, f);
    const turns = 6 + Math.floor(rnd() * 2);
    let travel = mod(end - fromAngle, 360) + turns * 360;
    let over = 0;
    if (style === 'rock') over = (f + 0.25 + rnd() * 0.35) * segDeg(); // overshoot into the next segment, then rock back
    return { from: fromAngle, travel: travel + over, over, rockMs: style === 'rock' ? 1300 : 0 };
  }

  // Position along the spin. The main phase is a long ease-out with a slow crawl at the end;
  // a "rock" spin then eases back over the segment edge it overshot.
  function angleAt(p, ms) {
    const mainMs = MEGA_SPIN_MS - p.rockMs;
    if (ms <= 0) return p.from;
    if (ms < mainMs) {
      const u = ms / mainMs;
      return p.from + p.travel * (1 - Math.pow(1 - u, 3.4));
    }
    const end = p.from + p.travel;
    if (!p.rockMs || ms >= MEGA_SPIN_MS) return end - p.over;
    const u = (ms - mainMs) / p.rockMs;
    const e = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
    return end - p.over * e;
  }

  function startSpin(r) {
    L.animatedRound = r.id;
    L.win = null;
    L.anim = { round: r, plan: plan(r, L.angle), start: r.spinsAt ?? r.bettingEndsAt };
  }

  function finishSpin(r, t) {
    L.anim = null;
    L.angle = mod(L.angle, 360);
    L.win = { segment: r.segment, at: t };
    if (r.pick === '150') {
      const dpr = L.dpr;
      L.burst = Array.from({ length: 140 }, () => {
        const a = Math.random() * Math.PI * 2, sp = (2 + Math.random() * 6) * dpr;
        return { x: 0, y: -L.size * 0.2 * dpr, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 3 * dpr, s: (2 + Math.random() * 3) * dpr, life: 70 + Math.random() * 50, c: Math.random() < 0.7 ? '#f2b632' : '#fff3c4' };
      });
    }
    showResult(r);
  }

  function frame(t) {
    if (!alive()) return stop();
    if (L.wheel) {
      if (!L.face) buildFace();
      if (L.anim) {
        const ms = serverNow() - L.anim.start;
        L.angle = angleAt(L.anim.plan, ms);
        if (ms >= MEGA_SPIN_MS) finishSpin(L.anim.round, t);
      }
      movePointer(t);
      draw(t);
      tickClock();
    }
    L.raf = requestAnimationFrame(frame);
  }

  function onResize() { L.face = null; }
  addEventListener('resize', onResize);

  // ---------------------------------------------------------------- server state
  async function refresh() {
    if (!alive()) return stop();
    try {
      const t0 = Date.now();
      const st = await api('/api/games/mega/state');
      L.offset = st.serverTime - (t0 + Date.now()) / 2;
      apply(st);
    } catch { /* keep polling */ }
  }

  function apply(st) {
    if (!alive()) return;
    const prev = L.st;
    L.st = st;
    const r = st.round;
    if (!prev) {
      L.wheel = st.wheel;
      drawOdds(st);
      // First paint: park on the last result. Joining mid-spin picks the animation up where it is.
      const last = st.history[0];
      L.angle = last ? angleFor(last.segment, 0.5) : angleFor(L.wheel.indexOf('150'), 0.5);
      L.lastAngle = L.angle;
    }
    if (r?.phase === 'spinning' && L.animatedRound !== r.id) {
      if (serverNow() - (r.spinsAt ?? r.bettingEndsAt) < MEGA_SPIN_MS) startSpin(r);
      else { L.animatedRound = r.id; L.angle = angleFor(r.segment, 0.5); showResult(r); }
    }
    if (r?.phase === 'betting' && prev?.round?.id !== r.id) {
      L.resultHtml = '';
      L.win = null;
      autobetRound(r);
    }
    // While the result of this round is showing, showResult() owns the history (the server leaves it out until the next round).
    if (r?.phase !== 'spinning') drawHistory(st.history, st.sinceTop);
    drawBets(st);
  }

  function drawOdds(st) {
    for (const o of st.odds) $(`#mx-${o.pick}`).textContent = `${(o.chance * 100).toFixed(o.chance < 0.01 ? 2 : 1)}%`;
    $('#modds').innerHTML = `<div class="m-odds-head">Wheel odds</div>${st.odds.map((o) => `<div class="m-odds-row"><span class="m-sw" style="background:${MEGA_COLORS[o.pick]}"></span><b>${o.pick}x</b><span class="muted">${o.count}/${st.wheel.length}</span><span>pays ${o.returns}x</span></div>`).join('')}
      <div class="m-odds-row"><span class="m-sw" style="background:${MEGA_COLORS[0]}"></span><b>Miss</b><span class="muted">${st.wheel.filter((s) => s === '0').length}/${st.wheel.length}</span><span>pays 0</span></div>
      <p class="muted m-odds-note">A win pays the multiplier on top of your stake: 1 Coin on 5x returns 6 Coins.</p>`;
  }

  function showResult(r) {
    L.resultFor = r.id;
    const st = L.st;
    const sameRound = st.round?.id === r.id;
    const hist = sameRound ? [{ id: r.id, segment: r.segment, pick: r.pick }, ...st.history] : st.history;
    const since = r.pick === '150' ? 0 : st.sinceTop == null ? null : st.sinceTop + (sameRound ? 1 : 0);
    drawHistory(hist, since);
    const mine = sameRound ? MEGA_PICKS.flatMap((p) => st.bets[p].filter((b) => b.mine)) : [];
    const staked = mine.reduce((s, b) => s + b.amount, 0);
    const won = mine.reduce((s, b) => s + (b.payout || 0), 0);
    let html = `<b class="m-res m-res-${r.pick}">${label(r.pick)}</b>`;
    if (staked) html += won ? ` · <span class="win">You won ${coins(won)}</span>` : ` · <span class="lose">You lost ${coins(staked)}</span>`;
    L.resultHtml = html;
    drawBets(st);
    if (staked) refreshMe();
    autobetSettled(r.id, staked, won);
  }

  function drawHistory(hist, since) {
    const html = hist.slice(0, 14).map((h) => `<span class="m-chip m-chip-${h.pick}" title="Round #${h.id}">${label(h.pick)}</span>`).join('');
    const el = $('#mhist');
    if (el.dataset.h !== html) { el.dataset.h = html; el.innerHTML = html; }
    const txt = since == null ? '150x' : since === 0 ? '150x just hit!' : `150x · ${since} round${since === 1 ? '' : 's'} ago`;
    const d = $('#mdroughttxt');
    if (d.textContent !== txt) d.textContent = txt;
    $('#mdrought').classList.toggle('hot', since === 0);
  }

  // Bet lists are patched in place, keyed by bet id, so the 1s poll never rebuilds them.
  function drawBets(st) {
    const r = st.round;
    const betting = r?.phase === 'betting';
    const revealed = r?.phase === 'spinning' && L.resultFor === r.id;
    for (const p of MEGA_PICKS) {
      const list = st.bets[p];
      const total = list.reduce((s, b) => s + b.amount, 0);
      const totalHtml = `<span>${list.length} bet${list.length === 1 ? '' : 's'}</span><span><span class="c">◎</span> ${coins(total)}</span>`;
      const tEl = $(`#mt-${p}`);
      if (tEl.dataset.h !== totalHtml) { tEl.dataset.h = totalHtml; tEl.innerHTML = totalHtml; }
      const ul = $(`#mb-${p}`);
      const old = new Map([...ul.children].map((li) => [li.dataset.id, li]));
      let prevEl = null;
      for (const b of list) {
        const key = String(b.id);
        let li = old.get(key);
        if (li) old.delete(key);
        else {
          li = document.createElement('li');
          li.dataset.id = key;
          li.className = 'new';
          li.innerHTML = '<span class="who"></span><span class="amt"></span>';
          li.addEventListener('animationend', () => li.classList.remove('new'), { once: true });
          li.querySelector('.who').textContent = b.mine ? 'You' : b.name;
        }
        li.classList.toggle('mine', !!b.mine);
        li.classList.toggle('lost', revealed && r.pick !== p);
        li.classList.toggle('won', revealed && r.pick === p);
        const a = revealed && r.pick === p ? `+${coins(b.payout)}` : coins(b.amount);
        const aEl = li.querySelector('.amt');
        if (aEl.textContent !== a) aEl.textContent = a;
        const want = prevEl ? prevEl.nextSibling : ul.firstChild;
        if (want !== li) ul.insertBefore(li, want);
        prevEl = li;
      }
      for (const li of old.values()) li.remove();
      v.querySelector(`.m-bet-${p}`).classList.toggle('m-hit', revealed && r.pick === p);
    }
    v.querySelectorAll('[data-p]').forEach((b) => (b.disabled = !betting));
  }

  // Timer bar under the wheel and the hub in its middle.
  function tickClock() {
    const st = L.st;
    if (!st?.round) return;
    const timer = $('#mtimer'), bar = $('#mbar'), lbl = $('#mtime'), info = $('#minfo'), big = $('#mhubbig'), sub = $('#mhubsub'), hub = $('#mhub');
    const setHtml = (el, html) => { if (el.dataset.h !== html) { el.dataset.h = html; el.innerHTML = html; } };
    const setMode = (m) => { if (timer.dataset.mode !== m) { timer.dataset.mode = m; hub.dataset.mode = m; } };
    const r = st.round, t = serverNow();
    if (r.phase === 'betting' && t < r.bettingEndsAt) {
      const left = r.bettingEndsAt - t;
      const frac = Math.min(1, left / (st.bettingSeconds * 1000));
      bar.style.width = `${frac * 100}%`;
      bar.style.setProperty('--hue', String(Math.round(8 + 37 * Math.min(1, frac * 2))));
      setMode(left <= 5000 ? 'urgent' : 'betting');
      const sec = Math.ceil(left / 1000);
      if (left <= 5000 && timer.dataset.sec !== String(sec)) {
        timer.dataset.sec = sec;
        lbl.classList.remove('tick'); lbl.offsetWidth; lbl.classList.add('tick');
      }
      setHtml(lbl, `Spinning in <b>${(left / 1000).toFixed(1)}s</b>`);
      setHtml(big, `${(left / 1000).toFixed(1)}`);
      setHtml(sub, 'Place your bets');
    } else if (r.phase !== 'spinning') {
      const closingMs = (st.closingSeconds || 0) * 1000;
      const left = Math.max(0, (r.spinsAt ?? r.bettingEndsAt) - t);
      bar.style.width = closingMs ? `${(left / closingMs) * 100}%` : '0%';
      setMode('closing');
      setHtml(lbl, 'Bets closing…');
      setHtml(big, '…'); setHtml(sub, 'Bets closed');
    } else {
      bar.style.width = '0%';
      const done = L.resultFor === r.id;
      setMode(done ? 'result' : 'rolling');
      setHtml(lbl, done ? `Next round in <b>${Math.max(0, (r.nextRoundAt - t) / 1000).toFixed(1)}s</b>` : 'Spinning…');
      if (done) {
        setHtml(big, `<span class="m-res m-res-${r.pick}">${label(r.pick)}</span>`);
        setHtml(sub, r.pick === '150' ? 'MEGA HIT' : r.pick === '0' ? 'Nobody wins' : 'Winner');
      } else { setHtml(big, ''); setHtml(sub, ''); }
    }
    if (r.phase === 'spinning' && L.resultFor === r.id) setHtml(info, L.resultHtml);
    else {
      const all = MEGA_PICKS.flatMap((p) => st.bets[p]);
      const players = new Set(all.map((b) => (b.mine ? '\u0000me' : b.name))).size;
      setHtml(info, all.length
        ? `<span class="muted"><span class="c">◎</span> ${coins(all.reduce((s, b) => s + b.amount, 0))} on the wheel · ${players} player${players === 1 ? '' : 's'}</span>`
        : '<span class="muted">No bets yet this round</span>');
    }
  }

  async function bet(pick, amount) {
    const st = await api('/api/games/mega/bet', { method: 'POST', body: { pick, amount } });
    setBalance(state.me.balance - Math.round(amount * 100));
    apply(st);
  }
  v.querySelectorAll('[data-p]').forEach((b) => b.addEventListener('click', guard(async () => {
    if (needLogin()) return;
    await bet(b.dataset.p, Number(amt.value));
  })));

  // ---------------------------------------------------------------- Manual / Auto
  let mode = megaAuto.running ? 'auto' : 'manual';
  function drawMode() {
    v.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
    $('#mmanual').classList.toggle('hidden', mode !== 'manual');
    $('#mautobox').classList.toggle('hidden', mode !== 'auto');
  }
  v.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => { mode = b.dataset.mode; drawMode(); }));

  const abSel = { picks: new Set(['1']), loss: 'same' };
  const num = (id) => Number($(id).value) || 0;
  function drawPickers() {
    v.querySelectorAll('[data-abp]').forEach((b) => b.classList.toggle('on', abSel.picks.has(b.dataset.abp)));
    v.querySelectorAll('#mab-loss [data-loss]').forEach((b) => b.classList.toggle('on', abSel.loss === b.dataset.loss));
  }
  v.querySelectorAll('[data-abp]').forEach((b) => b.addEventListener('click', () => {
    if (megaAuto.running) return;
    const p = b.dataset.abp;
    if (abSel.picks.has(p)) abSel.picks.delete(p); else abSel.picks.add(p);
    drawPickers();
  }));
  v.querySelectorAll('#mab-loss [data-loss]').forEach((b) => b.addEventListener('click', () => {
    if (megaAuto.running) return;
    abSel.loss = b.dataset.loss;
    drawPickers();
  }));
  function drawAutobet() {
    const go = $('#mab-go');
    go.textContent = megaAuto.running ? 'Stop autobet' : 'Start autobet';
    go.className = `ab-go ${megaAuto.running ? 'btn-red' : 'btn-primary'}`;
    if (megaAuto.settings) {
      $('#mab-info').innerHTML = `Round ${megaAuto.played}${megaAuto.settings.rounds ? ` of ${megaAuto.settings.rounds}` : ''} · Next bet ${megaAuto.current.toFixed(2)} each · Profit <span class="${megaAuto.profit >= 0 ? 'pos' : 'neg'}">${megaAuto.profit >= 0 ? '+' : ''}${megaAuto.profit.toFixed(2)}</span>`;
    }
    v.querySelectorAll('#mautobox input').forEach((el) => (el.disabled = megaAuto.running));
    $('#mab-picks').classList.toggle('locked', megaAuto.running);
    $('#mab-loss').classList.toggle('locked', megaAuto.running);
  }
  function stopAutobet(reason) {
    megaAuto.running = false;
    if (reason && alive()) toast(`Autobet stopped: ${reason}`);
    if (alive()) drawAutobet();
  }
  if (megaAuto.settings) {
    const s = megaAuto.settings;
    $('#mab-amt').value = s.amount.toFixed(2); $('#mab-rounds').value = s.rounds; $('#mab-sl').value = s.stopLoss;
    abSel.picks = new Set(s.picks); abSel.loss = s.onLoss;
  }
  drawMode();
  drawPickers();
  drawAutobet();
  $('#mab-go').addEventListener('click', () => {
    if (megaAuto.running) return stopAutobet();
    if (needLogin()) return;
    const s = {
      amount: Math.round(num('#mab-amt') * 100) / 100, picks: MEGA_PICKS.filter((p) => abSel.picks.has(p)),
      rounds: Math.floor(num('#mab-rounds')), onLoss: abSel.loss, stopLoss: num('#mab-sl'),
    };
    if (!(s.amount > 0)) return toast('Set an amount', true);
    if (!s.picks.length) return toast('Pick at least one multiplier', true);
    Object.assign(megaAuto, { running: true, settings: s, current: s.amount, played: 0, profit: 0, placedRound: null });
    drawAutobet();
    const r = L.st?.round;
    if (r?.phase === 'betting' && r.bettingEndsAt - serverNow() > 1500) autobetRound(r);
  });

  async function autobetRound(r) {
    if (!megaAuto.running || megaAuto.placedRound === r.id) return;
    megaAuto.placedRound = r.id;
    try {
      for (const p of megaAuto.settings.picks) await bet(p, megaAuto.current);
    } catch (e) { stopAutobet(e.message); }
  }

  function autobetSettled(roundId, stakedCents, wonCents) {
    if (!megaAuto.running || megaAuto.placedRound !== roundId || !stakedCents) return;
    const s = megaAuto.settings;
    const net = (wonCents - stakedCents) / 100;
    megaAuto.played++;
    megaAuto.profit = Math.round((megaAuto.profit + net) * 100) / 100;
    if (net >= 0) megaAuto.current = s.amount;
    else if (s.onLoss === 'double') megaAuto.current = Math.round(megaAuto.current * 2 * 100) / 100;
    if (s.rounds && megaAuto.played >= s.rounds) return stopAutobet(`${s.rounds} rounds done`);
    if (s.stopLoss && -megaAuto.profit >= s.stopLoss) return stopAutobet(`loss limit reached (${megaAuto.profit.toFixed(2)})`);
    drawAutobet();
  }

  refresh();
  L.poll = setInterval(refresh, 1000);
  L.raf = requestAnimationFrame(frame);
}
