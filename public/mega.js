// Mega Roulette: one shared wheel with a fixed pointer at the top. Loaded before app.js and uses its
// helpers ($, api, esc, coins, toast, panelAmount…) at call time.
// The server decides the segment when betting closes (src/games/mega.js). The browser only animates the wheel
// to that segment. The animation is for show: every spin ends on the real result, and the way it gets
// there (slow crawl, overshoot and rock back, crawling past 50x) never changes what was rolled.
const MEGA_PICKS = ['1', '2', '5', '50'];
// Four clearly different hues so a segment reads at a glance without a label. Misses are near-black.
const MEGA_COLORS = { 0: '#1c2430', 1: '#3d8bfd', 2: '#22c47a', 5: '#ff4d6d', 50: '#ffc23d' };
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
          <div class="m-drought" id="mdrought" title="Rounds since the wheel last stopped on 50x"><span class="m-gem"></span><span id="mdroughttxt">50x</span></div>
        </div>
        <div class="m-wheel-wrap" id="mwrap">
          <div class="m-wheel-box" id="mbox">
            <canvas id="mwheel"></canvas>
            <svg class="m-pointer" id="mptr" viewBox="0 0 30 44" aria-hidden="true"><defs><linearGradient id="mptrg" x1="0" x2="1"><stop offset="0" stop-color="#ffd76a"/><stop offset=".5" stop-color="#f2b632"/><stop offset="1" stop-color="#c98a0e"/></linearGradient></defs><path d="M15 42 L3 14 A12 12 0 1 1 27 14 Z" fill="url(#mptrg)" stroke="#0b1017" stroke-width="2.5" stroke-linejoin="round"/><circle cx="15" cy="12" r="4.5" fill="#0b1017"/><circle cx="15" cy="12" r="2" fill="#fff3c4"/></svg>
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
  // Wheel geometry, as fractions of the radius: segments run from the hub to the rim ring.
  const SEG_IN = 0.34, SEG_OUT = 0.9, PEG_R = 0.945;
  const shade = (hex, k) => {
    const n = parseInt(hex.slice(1), 16), f = (c) => Math.round(k < 0 ? c * (1 + k) : c + (255 - c) * k);
    return `rgb(${f(n >> 16)}, ${f((n >> 8) & 255)}, ${f(n & 255)})`;
  };

  function buildFace() {
    const css = Math.min(box.parentElement.clientWidth, 440);
    const dpr = Math.min(devicePixelRatio || 1, 2);
    if (css === L.size && dpr === L.dpr && L.face) return;
    L.size = css; L.dpr = dpr;
    box.style.width = box.style.height = `${css}px`;
    canvas.width = canvas.height = Math.round(css * dpr);
    canvas.style.width = canvas.style.height = `${css}px`;
    const face = document.createElement('canvas');
    face.width = face.height = canvas.width;
    const g = face.getContext('2d');
    const S = face.width, c = S / 2, R = S / 2 - 2 * dpr;
    const n = L.wheel.length, step = (Math.PI * 2) / n;
    g.translate(c, c);
    // Rim ring: brushed slate, lighter at the top.
    const rim = g.createLinearGradient(0, -R, 0, R);
    rim.addColorStop(0, '#3a475b'); rim.addColorStop(0.5, '#1d2533'); rim.addColorStop(1, '#2b3546');
    g.beginPath(); g.arc(0, 0, R, 0, Math.PI * 2); g.fillStyle = rim; g.fill();
    g.beginPath(); g.arc(0, 0, R * SEG_OUT + 3 * dpr, 0, Math.PI * 2); g.fillStyle = '#0b1017'; g.fill();
    // Segments: solid colour, a touch darker towards the hub, a thin highlight along the outer edge.
    for (let i = 0; i < n; i++) {
      const col = MEGA_COLORS[L.wheel[i]];
      const a0 = -Math.PI / 2 + i * step, a1 = a0 + step;
      const grad = g.createRadialGradient(0, 0, R * SEG_IN, 0, 0, R * SEG_OUT);
      grad.addColorStop(0, shade(col, -0.45)); grad.addColorStop(0.55, col); grad.addColorStop(1, shade(col, 0.12));
      g.beginPath(); g.arc(0, 0, R * SEG_OUT, a0, a1); g.arc(0, 0, R * SEG_IN, a1, a0, true); g.closePath();
      g.fillStyle = grad; g.fill();
    }
    // Dividers between segments.
    g.strokeStyle = '#0b1017'; g.lineWidth = 2 * dpr;
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + i * step;
      g.beginPath(); g.moveTo(Math.cos(a) * R * SEG_IN, Math.sin(a) * R * SEG_IN); g.lineTo(Math.cos(a) * R * SEG_OUT, Math.sin(a) * R * SEG_OUT); g.stroke();
    }
    // The 50x segment: a soft gold glow and a star near the rim.
    const top = L.wheel.indexOf('50');
    if (top >= 0) {
      const a0 = -Math.PI / 2 + top * step, am = a0 + step / 2;
      g.save(); g.shadowColor = '#ffd166'; g.shadowBlur = 16 * dpr;
      g.beginPath(); g.arc(0, 0, R * SEG_OUT, a0, a0 + step); g.arc(0, 0, R * SEG_IN, a0 + step, a0, true); g.closePath();
      g.strokeStyle = '#fff1c2'; g.lineWidth = 2 * dpr; g.stroke(); g.restore();
      g.save(); g.rotate(am); g.translate(R * (SEG_OUT - 0.09), 0);
      const sr = R * 0.045;
      g.beginPath();
      for (let k = 0; k < 10; k++) { const rr = k % 2 ? sr * 0.45 : sr, aa = (k * Math.PI) / 5; g.lineTo(Math.cos(aa) * rr, Math.sin(aa) * rr); }
      g.closePath(); g.fillStyle = '#fffaf0'; g.fill(); g.restore();
    }
    // Pegs on the rim, one per divider: the pointer clicks over these.
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + i * step, x = Math.cos(a) * R * PEG_R, y = Math.sin(a) * R * PEG_R;
      g.beginPath(); g.arc(x, y, R * 0.017, 0, Math.PI * 2); g.fillStyle = '#e9edf3'; g.fill();
      g.beginPath(); g.arc(x - R * 0.005, y - R * 0.005, R * 0.007, 0, Math.PI * 2); g.fillStyle = '#ffffff'; g.fill();
    }
    // Hub: dark disc with a thin gold ring (the HTML countdown sits on top).
    g.beginPath(); g.arc(0, 0, R * SEG_IN, 0, Math.PI * 2); g.fillStyle = '#0b1017'; g.fill();
    g.beginPath(); g.arc(0, 0, R * SEG_IN - 3 * dpr, 0, Math.PI * 2); g.strokeStyle = '#f2b63266'; g.lineWidth = 2 * dpr; g.stroke();
    L.face = face;
  }

  function segPath(ctx, R, i, inner = SEG_IN, outer = SEG_OUT) {
    const step = (Math.PI * 2) / L.wheel.length, a0 = -Math.PI / 2 + i * step;
    ctx.beginPath(); ctx.arc(0, 0, R * outer, a0, a0 + step); ctx.arc(0, 0, R * inner, a0 + step, a0, true); ctx.closePath();
  }

  function draw(t) {
    const S = canvas.width, c = S / 2, dpr = L.dpr, R = S / 2 - 2 * dpr;
    ctx.clearRect(0, 0, S, S);
    ctx.save(); ctx.translate(c, c); ctx.rotate((L.angle * Math.PI) / 180); ctx.drawImage(L.face, -c, -c);
    // 50x heartbeat while the wheel is slow and the gold segment is close to the pointer.
    if (L.glow > 0.01) {
      ctx.save(); ctx.globalAlpha = L.glow * (0.45 + 0.4 * Math.sin(t / 90));
      ctx.shadowColor = '#ffd166'; ctx.shadowBlur = 30 * dpr;
      segPath(ctx, R, L.wheel.indexOf('50')); ctx.fillStyle = '#fff3c4'; ctx.fill(); ctx.restore();
    }
    // Once the wheel stops, every other segment dims so the winner stands out.
    if (L.win) {
      const k = Math.min(1, (t - L.win.at) / 350);
      ctx.save(); ctx.globalAlpha = 0.55 * k;
      ctx.beginPath(); ctx.arc(0, 0, R * SEG_OUT, 0, Math.PI * 2); ctx.arc(0, 0, R * SEG_IN, 0, Math.PI * 2, true);
      ctx.fillStyle = '#0b1017'; ctx.fill('evenodd'); ctx.restore();
    }
    ctx.restore();
    if (L.win) {
      // Winning segment: redrawn bright on top of the dimmed wheel, with a white outline that pulses a few times.
      ctx.save(); ctx.translate(c, c); ctx.rotate((L.angle * Math.PI) / 180);
      segPath(ctx, R, L.win.segment); ctx.save(); ctx.clip(); ctx.drawImage(L.face, -c, -c); ctx.restore();
      const pulse = Math.max(0, 1 - (t - L.win.at) / 2600);
      ctx.globalAlpha = 0.7 + 0.3 * Math.abs(Math.sin((t - L.win.at) / 170)) * pulse;
      segPath(ctx, R, L.win.segment, SEG_IN, SEG_OUT); ctx.strokeStyle = '#fff'; ctx.lineWidth = 3 * dpr; ctx.stroke();
      ctx.restore();
    }
    // Gold burst for a 50x.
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
    // The 50x glow: only when the wheel is crawling and 50x is within a few segments either side.
    const top = L.wheel.indexOf('50');
    const d = Math.min(mod(seg - top, L.wheel.length), mod(top - seg, L.wheel.length));
    const want = L.anim && speed < 220 && d <= 3 ? 1 - d / 4 : 0;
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
    const top = L.wheel.indexOf('50');
    // The pointer meets segments in falling index order (the wheel turns clockwise).
    // ahead = segments still to come before 50x; behind = segments since 50x passed.
    const ahead = mod(r.segment - top, n); // 50x is this many segments past the stop
    const behind = mod(top - r.segment, n); // 50x passed this many segments before the stop
    let f, style;
    if (r.segment === top) { f = 0.82 + rnd() * 0.12; style = 'crawl'; } // just tips over onto 50x
    else if (ahead >= 1 && ahead <= 3) { f = 0.03 + rnd() * 0.08; style = 'crawl'; } // stops short of 50x
    else if (behind >= 1 && behind <= 4) { f = 0.55 + rnd() * 0.4; style = 'crawl'; } // crawls past 50x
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
    if (r.pick === '50') {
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
      L.angle = last ? angleFor(last.segment, 0.5) : angleFor(L.wheel.indexOf('50'), 0.5);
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
    const since = r.pick === '50' ? 0 : st.sinceTop == null ? null : st.sinceTop + (sameRound ? 1 : 0);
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
    const txt = since == null ? '50x' : since === 0 ? '50x just hit!' : `50x · ${since} round${since === 1 ? '' : 's'} ago`;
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
        setHtml(sub, r.pick === '50' ? 'MEGA HIT' : r.pick === '0' ? 'Nobody wins' : 'Winner');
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
