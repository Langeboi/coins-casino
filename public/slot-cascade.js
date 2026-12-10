// Cosmic Cascade: 6x5 pays-anywhere tumble slot. Symbols rain in column by column, winners glow and burst
// into sparks, the rest fall into the gaps. Star orbs fly into the multiplier meter at the end of a winning
// sequence. Free spins keep a running multiplier. Bonus chance (ante) and bonus buy live in the controls.
const CC_COLS = 6, CC_ROWS = 5;
const CC_SYMS = ['sapphire', 'emerald', 'topaz', 'amethyst', 'ruby', 'planet', 'rocket', 'ufo', 'nova'];
const CC_GLOW = { sapphire: '#3fa9ff', emerald: '#52e07a', topaz: '#ffc21a', amethyst: '#b36bff', ruby: '#ff2e56', planet: '#ff9a4d', rocket: '#ff3d6e', ufo: '#7dff9e', nova: '#ffcc00' };
const CC_NAMES = { sapphire: 'Sapphire', emerald: 'Emerald', topaz: 'Topaz', amethyst: 'Amethyst', ruby: 'Ruby', planet: 'Planet', rocket: 'Rocket', ufo: 'UFO', nova: 'Nova' };
const ccOrbTier = (m) => (m >= 250 ? 5 : m >= 50 ? 4 : m >= 12 ? 3 : m >= 6 ? 2 : 1);

function viewCascade(v) {
  const cfg = state.cfg.slots.cascade;
  const prefs = slotPrefs.cascade ||= { bet: 1, speed: 'normal' };
  const tierLabel = (i) => (i === cfg.tiers.length - 1 ? `${cfg.tiers[i]}+` : `${cfg.tiers[i]}-${cfg.tiers[i + 1] - 1}`);
  const shell = slotShell(v, {
    id: 'cascade',
    costOf: (bet) => Math.round(bet * (prefs.ante ? cfg.anteCost : 1)),
    extraLeft: `<div class="slot-ante" data-c="ante" title="Bet ${cfg.anteCost}x for about twice the chance of free spins"><span class="sw"></span><span>Bonus chance<br><small>${cfg.anteCost}x bet · 2x FS chance</small></span></div>
      <button class="slot-buy" data-c="buy">BUY BONUS<small data-c="price"></small></button>`,
    onBet: (bet) => { const p = v.querySelector('[data-c="price"]'); if (p) p.textContent = `◎ ${coins(Math.round(bet * cfg.buyPrice))}`; },
    onLock: (on) => { v.querySelector('[data-c="buy"]').disabled = on; v.querySelector('[data-c="ante"]').classList.toggle('locked', on); },
    paytable: () => `<div class="paytable">${[...CC_SYMS].reverse().map((s) => `<div class="pt">${symSvg('cc-' + s, '')}<div>${cfg.pays[s].map((p, i) => `<b>${tierLabel(i)}</b> ${p}x`).reverse().join('<br>')}</div></div>`).join('')}
      <div class="pt">${symSvg('cc-scatter', '')}<div>${Object.entries(cfg.scatterPays).reverse().map(([n, p]) => `<b>${n}</b> ${p}x`).join('<br>')}<br>${cfg.trigger}+ = ${cfg.freeSpins} FS</div></div>
      <div class="pt"><div class="cc-orb t5" style="width:46px;height:46px;flex:none;font-size:13px">500x</div><div><b>Star orbs</b> ${cfg.orbValues[0]}x to ${cfg.orbValues[cfg.orbValues.length - 1]}x</div></div></div>
      <p class="muted">Pays anywhere: ${cfg.tiers[0]} or more of a symbol anywhere on screen win. Winning symbols burst and the rest tumble down until nothing more wins.
      When a tumble sequence ends with a win, every star orb on screen is added up and multiplies that spin's win.
      <b>Free spins:</b> ${cfg.trigger}+ black holes give ${cfg.freeSpins} free spins. Orbs from winning spins add to a running multiplier that applies to every later win in the feature. ${cfg.retrigger.scatters}+ black holes add ${cfg.retrigger.spins} spins.
      <b>Bonus chance:</b> bet ${cfg.anteCost}x for about twice the chance of free spins. <b>Bonus buy:</b> ${cfg.buyPrice}x bet starts the free spins straight away (not available while a bonus is active).</p>`,
  });
  shell.bg.innerHTML = '<div class="stars"></div><div class="stars s2"></div>' + [0, 1, 2].map((i) => `<div class="shoot" style="top:${10 + i * 22}%;left:${70 + i * 10}%;animation-delay:${i * 2.1}s"></div>`).join('');
  shell.board.innerHTML = `<div class="cc-wrap"><div class="cc-frame"><div class="cc-grid"></div></div>
    <div class="cc-side"><div class="cc-meter tumble"><small>TUMBLE WIN</small><b data-c="tw">0.00</b></div>
      <div class="cc-meter" data-c="mm"><small data-c="ml">ORB MULTIPLIER</small><b data-c="mv">–</b></div></div></div>`;
  const gridEl = shell.board.querySelector('.cc-grid');
  const q = (s) => v.querySelector(`[data-c="${s}"]`);
  const ante = q('ante');
  ante.classList.toggle('on', !!prefs.ante);
  ante.addEventListener('click', () => { if (shell.busy) return; prefs.ante = !prefs.ante; saveSlotPrefs(); ante.classList.toggle('on', prefs.ante); shell.syncBet(); });
  shell.syncBet();

  const cellInner = (c) => (typeof c === 'number' ? `<div class="cc-orb t${ccOrbTier(c)}">${c}x</div>` : symSvg('cc-' + c));
  const cellPx = () => gridEl.clientHeight / CC_ROWS;
  let current = Array.from({ length: CC_COLS }, () => Array.from({ length: CC_ROWS }, () => CC_SYMS[Math.floor(Math.random() * CC_SYMS.length)]));
  // from[c][r]: rows the cell falls before reaching its spot (0 = still).
  function render(grid, from, delayFn) {
    const f = shell.speed();
    gridEl.innerHTML = grid.map((col, c) => col.map((cell, r) => {
      const d = from ? from[c][r] : 0;
      const style = `--c:${c};--r:${r};--from:${d};--delay:${(delayFn ? delayFn(c, r) : 0) * f}ms;--dur:${Math.round((260 + d * 45) * Math.max(f, 0.35))}ms`;
      return `<div class="cc-cell${d ? ' drop' : ''}" data-cr="${c},${r}" style="${style}">${cellInner(cell)}</div>`;
    }).join('')).join('');
  }
  render(current);
  const cellAt = (c, r) => gridEl.querySelector(`[data-cr="${c},${r}"]`);
  const setMeter = (k, text, bump = true) => { const el = q(k); el.innerHTML = bump ? `<span class="bump">${text}</span>` : text; };

  async function dropIn(grid) {
    // Old screen falls away, the new one rains in column by column.
    gridEl.querySelectorAll('.cc-cell').forEach((el) => { const [c, r] = el.dataset.cr.split(',').map(Number); el.classList.add('out'); el.style.setProperty('--delay', `${(c * 25 + (CC_ROWS - r) * 10) * shell.speed()}ms`); });
    await shell.wait(260);
    render(grid, grid.map(() => Array(CC_ROWS).fill(CC_ROWS + 1)), (c, r) => c * 70 + (CC_ROWS - 1 - r) * 35);
    await shell.wait(70 * CC_COLS + 450);
  }

  function sparks(el, color) {
    const gr = gridEl.getBoundingClientRect(), b = el.getBoundingClientRect();
    for (let i = 0; i < 7; i++) {
      const s = document.createElement('div');
      s.className = 'cc-spark';
      const a = (Math.PI * 2 * i) / 7 + Math.random();
      const d = 30 + Math.random() * 40;
      s.style.left = `${b.left - gr.left + b.width / 2}px`; s.style.top = `${b.top - gr.top + b.height / 2}px`;
      s.style.background = i % 2 ? '#fff' : color;
      s.style.boxShadow = `0 0 8px ${color}`;
      s.style.setProperty('--dx', `${Math.cos(a) * d}px`); s.style.setProperty('--dy', `${Math.sin(a) * d}px`);
      gridEl.appendChild(s);
      setTimeout(() => s.remove(), 600);
    }
  }

  // Plays one spin's tumble steps. Returns the tumble win in cents (before orbs).
  async function playSteps(steps, bet) {
    await dropIn(steps[0].grid);
    let tw = 0;
    setMeter('tw', '0.00', false);
    for (let i = 0; i < steps.length - 1; i++) {
      const { grid, wins } = steps[i];
      const gone = new Set(wins.map((w) => w.symbol));
      grid.forEach((col, c) => col.forEach((cell, r) => { if (gone.has(cell)) { const el = cellAt(c, r); el.classList.add('win'); el.style.setProperty('--glow', CC_GLOW[cell]); } }));
      const stepWin = wins.reduce((a, w) => a + w.pay, 0);
      tw += stepWin;
      setMeter('tw', coins(Math.floor(bet * tw + 1e-6)));
      shell.setWin(wins.map((w) => `<span>${w.count}× ${CC_NAMES[w.symbol]}</span>`).join('') + `<span class="amt">◎ ${coins(Math.floor(bet * stepWin + 1e-6))}</span>`);
      await shell.wait(750);
      grid.forEach((col, c) => col.forEach((cell, r) => { if (gone.has(cell)) { const el = cellAt(c, r); sparks(el, CC_GLOW[cell]); el.classList.remove('win'); el.classList.add('boom'); } }));
      await shell.wait(330);
      // Work out how far each cell of the next screen falls.
      const from = grid.map((col) => {
        const keptRows = col.map((cell, r) => (gone.has(cell) ? -1 : r)).filter((r) => r >= 0);
        const k = CC_ROWS - keptRows.length;
        return [...Array(k).fill(k + 1), ...keptRows.map((oldR, j) => k + j - oldR)];
      });
      render(steps[i + 1].grid, from, (c, r) => c * 30 + (CC_ROWS - 1 - r) * 20);
      await shell.wait(520);
    }
    return Math.floor(bet * tw + 1e-6);
  }

  // Flies each orb's value into the multiplier meter.
  async function collectOrbs(grid) {
    const target = q('mv').getBoundingClientRect();
    const flights = [];
    grid.forEach((col, c) => col.forEach((cell, r) => {
      if (typeof cell !== 'number') return;
      const el = cellAt(c, r);
      el.classList.add('orbhit');
      const b = el.getBoundingClientRect();
      const fly = document.createElement('div');
      fly.className = 'cc-fly';
      fly.textContent = `${cell}x`;
      fly.style.left = `${b.left + b.width / 2 - 20}px`; fly.style.top = `${b.top + b.height / 2 - 13}px`;
      document.body.appendChild(fly);
      flights.push([fly, target.left + target.width / 2 - 20 - (b.left + b.width / 2 - 20), target.top + target.height / 2 - 13 - (b.top + b.height / 2 - 13)]);
    }));
    await shell.wait(450);
    flights.forEach(([f, dx, dy]) => { f.style.transform = `translate(${dx}px, ${dy}px) scale(1.4)`; f.style.opacity = '0.2'; });
    await shell.wait(560);
    flights.forEach(([f]) => f.remove());
  }

  function markScatters(grid) {
    grid.forEach((col, c) => col.forEach((cell, r) => { if (cell === 'scatter') cellAt(c, r).classList.add('scat'); }));
  }

  async function freeSpins(r, bet, startCents) {
    const portal = document.createElement('div');
    portal.className = 'cc-portal';
    shell.stage.appendChild(portal);
    setTimeout(() => portal.remove(), 1300);
    shell.rain(50, 'confetti', ['#ff4dff', '#7a5cff', '#00e5ff', '#ffcc00', '#fff']);
    await shell.overlay(`<div class="title mega">FREE SPINS!</div><div class="count">${r.freeSpinsAwarded} <span class="c">spins</span></div><div class="sub">Star orbs build a multiplier that stays for the whole feature</div>`, 2600);
    let total = startCents, left = r.freeSpinsAwarded, n = 0;
    const hud = (m) => shell.fsHud(`FREE SPINS <span class="n">${n} / ${n + left}</span> · MULTIPLIER <span class="m">${m ? m + 'x' : '–'}</span> · WIN <span class="n">◎ ${coins(total)}</span>`);
    q('ml').textContent = 'TOTAL MULTIPLIER';
    let shownMulti = 0;
    setMeter('mv', '–', false);
    hud(0);
    for (const fsp of r.freeSpins) {
      if (!shell.alive()) return total;
      shell.hurry = false;
      left--; n++; hud(shownMulti);
      const tw = await playSteps(fsp.steps, bet);
      const last = fsp.steps[fsp.steps.length - 1].grid;
      if (tw > 0 && fsp.orbs > 0) {
        await collectOrbs(last);
        shownMulti = fsp.multiplier;
        q('mm').classList.add('hot');
        setMeter('mv', `${shownMulti}x`);
      }
      if (fsp.win > 0) {
        const winC = Math.floor(bet * fsp.win + 1e-6);
        total += winC;
        shell.setWin(shownMulti > 0 ? `<span>◎ ${coins(tw)} × ${shownMulti}x</span><span class="amt">◎ ${coins(winC)}</span>` : `<span>Spin win</span><span class="amt">◎ ${coins(winC)}</span>`);
      } else shell.setWin('<span class="muted">No win</span>', false);
      if (fsp.extraSpins) {
        markScatters(last);
        left += fsp.extraSpins;
        shell.rain(30, 'confetti', ['#ff4dff', '#00e5ff', '#fff']);
        await shell.overlay(`<div class="title mega">+${fsp.extraSpins} SPINS</div>`, 1500);
      }
      hud(shownMulti);
      await shell.wait(fsp.win > 0 ? 700 : 300);
    }
    shell.fsHud('');
    q('mm').classList.remove('hot');
    q('ml').textContent = 'ORB MULTIPLIER';
    return total;
  }

  async function round(body, bet) {
    shell.setWin('<span class="muted">Spinning…</span>', false);
    q('mm').classList.remove('hot');
    setMeter('mv', '–', false);
    const r = await api('/api/games/slots/cascade', { method: 'POST', body });
    shell.charge(r.cost);
    let total = 0;
    if (!r.buy) {
      const tw = await playSteps(r.steps, bet);
      const last = r.steps[r.steps.length - 1].grid;
      total = Math.floor(bet * r.baseWin + 1e-6);
      if (tw > 0 && r.orbs > 0) {
        await collectOrbs(last);
        q('mm').classList.add('hot');
        setMeter('mv', `${r.orbs}x`);
        shell.setWin(`<span>◎ ${coins(tw)} × ${r.orbs}x</span><span class="amt">◎ ${coins(Math.floor(bet * r.tumbleWin * r.orbs + 1e-6))}</span>`);
        await shell.wait(900);
      }
      if (r.scatters >= cfg.trigger) {
        markScatters(last);
        shell.setWin(`<span>${r.scatters} black holes</span><span class="amt">◎ ${coins(Math.floor(bet * r.scatterPay + 1e-6))}</span>`);
        await shell.wait(1300);
      }
    }
    if (r.freeSpins.length) total = await freeSpins(r, bet, total);
    if (!shell.alive()) return;
    if (r.freeSpins.length) await shell.overlay(`<div class="title ${r.capped ? 'epic' : 'mega'}">${r.capped ? 'MAX WIN!' : 'FEATURE COMPLETE'}</div><div class="count"><span class="c">◎</span> ${coins(r.payout)}</div><div class="sub">${r.freeSpins.length} free spins · ${(r.payout / bet).toFixed(2)}x your bet</div>`, 2600);
    if (r.payout > 0) { shell.winText(r.freeSpins.length ? 'Free spins paid' : 'You won', r.payout); shell.setLast(r.payout); await shell.bigWin(r.payout, bet); } else { shell.setWin('<span class="muted">No win, spin again!</span>', false); shell.setLast(0); }
  }

  shell.onSpin(() => round({ amount: (shell.betCents() / 100).toFixed(2), ante: !!prefs.ante }, shell.betCents()));
  q('buy').addEventListener('click', async () => {
    if (shell.busy || needLogin()) return;
    const bet = shell.betCents();
    const price = Math.round(bet * cfg.buyPrice);
    const ok = await slotModal(`<h2>Buy free spins</h2><p>Start <b>${cfg.freeSpins} free spins</b> right away for <b>◎ ${coins(price)}</b> (${cfg.buyPrice}x your ${coins(bet)} bet).</p><p class="muted">Wins are paid on the ${coins(bet)} bet. Same 94% RTP as a normal spin.</p>`,
      [{ label: 'Cancel', value: false }, { label: `Buy for ◎ ${coins(price)}`, value: true, primary: true }]);
    if (!ok) return;
    shell.lock(true);
    try { await round({ amount: (bet / 100).toFixed(2), buy: true }, bet); } catch (e) { if (shell.alive()) toast(e.message, true); } finally { if (shell.alive()) shell.lock(false); refreshMe(); }
  });
}
