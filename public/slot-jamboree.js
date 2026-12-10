// Jelly Jamboree: 5x3 line slot. Reels spin as falling strips and land with a jelly squish; wins jiggle and
// draw their lines; scatters trigger Sticky Jam free spins where every wild that lands stays put.
const JJ_SYMS = ['drop', 'cube', 'star', 'heart', 'blob', 'squid', 'king', 'wild', 'scatter'];
const JJ_LINE_COLORS = ['#ffe27a', '#ff4d6d', '#3fa9ff', '#52e07a', '#ff9dff', '#ffb703', '#00e5ff', '#b36bff', '#ff7a00', '#a8ff60'];

function viewJamboree(v) {
  const cfg = state.cfg.slots.jamboree;
  const lineBet = 1 / cfg.lineCount;
  const xb = (n) => `${Number((n * lineBet).toFixed(2))}x`;
  const shell = slotShell(v, {
    id: 'jamboree',
    paytable: () => `<div class="paytable">${['king', 'squid', 'blob', 'heart', 'star', 'cube', 'drop'].map((s) => `<div class="pt">${symSvg('jj-' + s, '')}<div>
        <b>5</b> ${xb(cfg.pays[s][2])}<br><b>4</b> ${xb(cfg.pays[s][1])}<br><b>3</b> ${xb(cfg.pays[s][0])}</div></div>`).join('')}
      <div class="pt">${symSvg('jj-wild', '')}<div><b>Wild</b> on reels 2-4, stands in for every symbol but the scatter</div></div>
      <div class="pt">${symSvg('jj-scatter', '')}<div><b>5</b> ${cfg.scatterPays[5]}x + ${cfg.freeSpins[5]} FS<br><b>4</b> ${cfg.scatterPays[4]}x + ${cfg.freeSpins[4]} FS<br><b>3</b> ${cfg.scatterPays[3]}x + ${cfg.freeSpins[3]} FS</div></div></div>
      <p class="muted">${cfg.lineCount} fixed lines, paying left to right from the first reel; the highest win per line counts. Pays shown as multiples of your total bet.
      <b>Sticky Jam free spins:</b> every wild that lands during free spins sticks to its spot until the feature ends. 3+ scatters during free spins add ${cfg.retrigger} more spins.</p>`,
  });
  // Floating bubbles in the background.
  shell.bg.innerHTML = Array.from({ length: 16 }, (_, i) => {
    const s = 14 + ((i * 37) % 50);
    return `<span style="left:${(i * 61) % 100}%;width:${s}px;height:${s}px;--dx:${(i % 2 ? 1 : -1) * (10 + i * 3)}px;animation-duration:${7 + (i % 5) * 2}s;animation-delay:-${i * 1.3}s"></span>`;
  }).join('');
  shell.board.innerHTML = `<div class="jj-frame"><div class="jj-reels">${[0, 1, 2, 3, 4].map(() => '<div class="jj-reel"><div class="jj-strip"></div></div>').join('')}<svg class="jj-lines"></svg></div><div class="jj-sticky"></div></div>`;
  const reels = [...shell.board.querySelectorAll('.jj-reel')];
  const linesSvg = shell.board.querySelector('.jj-lines');
  const stickyEl = shell.board.querySelector('.jj-sticky');
  const randSym = (r) => { const pool = JJ_SYMS.filter((s) => s !== 'scatter' && (s !== 'wild' || (r > 0 && r < 4))); return pool[Math.floor(Math.random() * pool.length)]; };
  const cellHtml = (s) => `<div class="jj-cell">${symSvg('jj-' + s)}</div>`;
  let current = [0, 1, 2, 3, 4].map((r) => [0, 1, 2].map(() => randSym(r)));
  const cellPx = () => reels[0].clientHeight / 3;
  reels.forEach((el, r) => { el.querySelector('.jj-strip').innerHTML = current[r].map(cellHtml).join(''); });
  const cellEl = (r, y) => reels[r].querySelectorAll('.jj-strip .jj-cell')[y];

  function clearWins() {
    linesSvg.innerHTML = '';
    shell.board.querySelectorAll('.jj-cell').forEach((c) => c.classList.remove('win', 'dim', 'scat'));
  }

  // Spins every reel to `grid`. Reels after two scatters slow down to tease the feature.
  async function spinTo(grid) {
    clearWins();
    const h = cellPx();
    const f = shell.speed();
    const turbo = f < 0.3;
    let scat = 0;
    const ends = [];
    let t = 0;
    for (let r = 0; r < 5; r++) {
      t += (r === 0 ? 650 : 230) * f;
      if (scat >= 2 && !turbo) t += 700 * f;
      ends.push(t);
      scat += grid[r].filter((s) => s === 'scatter').length;
    }
    const t0 = performance.now();
    reels.forEach((el, r) => {
      const strip = el.querySelector('.jj-strip');
      const filler = Array.from({ length: turbo ? 4 : 8 + r * 3 }, () => randSym(r));
      const syms = [...grid[r], ...filler, ...current[r]];
      strip.innerHTML = syms.map(cellHtml).join('');
      strip.style.transition = 'none';
      strip.style.transform = `translateY(${-(syms.length - 3) * h}px)`;
      strip.offsetHeight; // reflow so the transition starts from here
      strip.style.transition = `transform ${ends[r]}ms cubic-bezier(.35,.05,.3,1.06)`;
      strip.style.transform = 'translateY(0)';
      el.classList.add('blur');
      el.classList.remove('land');
    });
    let scatSeen = 0;
    for (let r = 0; r < 5; r++) {
      while (performance.now() - t0 < ends[r] && !shell.hurry) await new Promise((res) => setTimeout(res, 16));
      const strip = reels[r].querySelector('.jj-strip');
      if (shell.hurry) { strip.style.transition = 'none'; strip.style.transform = 'translateY(0)'; }
      // Drop the filler so only the 3 visible cells remain.
      strip.innerHTML = grid[r].map(cellHtml).join('');
      strip.style.transition = 'none'; strip.style.transform = 'translateY(0)';
      reels[r].classList.remove('blur');
      reels[r].classList.add('land');
      scatSeen += grid[r].filter((s) => s === 'scatter').length;
      if (scatSeen >= 2) grid[r].forEach((s, y) => { if (s === 'scatter') cellEl(r, y).classList.add('scat'); });
      for (let rr = 0; rr <= r; rr++) grid[rr].forEach((s, y) => { if (s === 'scatter' && scatSeen >= 2) cellEl(rr, y).classList.add('scat'); });
    }
    current = grid;
  }

  const centre = (r, y) => { const h = cellPx(); const gap = 6; return [r * (h + gap) + h / 2, y * h + h / 2]; };
  async function showWins(wins, scatterCells, total, bet) {
    if (!wins.length && !(scatterCells.length >= 3)) return;
    const w = reels[0].parentElement;
    linesSvg.setAttribute('viewBox', `0 0 ${w.clientWidth} ${w.clientHeight}`);
    const lit = new Set();
    wins.forEach((win) => cfg.lines[win.line].slice(0, win.count).forEach((y, r) => lit.add(`${r},${y}`)));
    if (scatterCells.length >= 3) scatterCells.forEach(([r, y]) => lit.add(`${r},${y}`));
    for (let r = 0; r < 5; r++) for (let y = 0; y < 3; y++) cellEl(r, y).classList.add(lit.has(`${r},${y}`) ? 'win' : 'dim');
    linesSvg.innerHTML = wins.map((win, i) => `<polyline style="stroke:${JJ_LINE_COLORS[win.line % JJ_LINE_COLORS.length]};animation-delay:${i * 60 * shell.speed()}ms" points="${cfg.lines[win.line].map((y, r) => centre(r, y).join(',')).join(' ')}"/>`).join('');
    const label = wins.length === 1 ? `${wins[0].count}× ${wins[0].symbol} on line ${wins[0].line + 1}` : wins.length ? `${wins.length} winning lines` : `${scatterCells.length} scatters`;
    if (total > 0) shell.winText(label, Math.floor(bet * total + 1e-6));
    await shell.wait(1100);
    // Then each line on its own (first few), unless in turbo.
    if (wins.length > 1 && shell.speed() > 0.3) {
      for (const win of wins.slice(0, 4)) {
        if (shell.hurry) break;
        const cells = new Set(cfg.lines[win.line].slice(0, win.count).map((y, r) => `${r},${y}`));
        for (let r = 0; r < 5; r++) for (let y = 0; y < 3; y++) { const c = cellEl(r, y); c.classList.toggle('win', cells.has(`${r},${y}`)); c.classList.toggle('dim', !cells.has(`${r},${y}`)); }
        [...linesSvg.children].forEach((p, i) => { p.style.opacity = wins[i] === win ? 1 : 0.12; });
        shell.setWin(`<span>Line ${win.line + 1}: ${win.count}× ${win.symbol}</span><span class="amt">◎ ${coins(Math.floor(bet * win.pay + 1e-6))}</span>`);
        await shell.wait(700);
      }
    }
  }

  function placeSticky(cells, animate) {
    const h = cellPx();
    for (const [r, y] of cells) {
      const d = document.createElement('div');
      d.className = 'sw';
      d.style.left = `${r * (h + 6)}px`; d.style.top = `${y * h}px`;
      if (!animate) d.style.animation = 'none';
      d.innerHTML = symSvg('jj-wild');
      stickyEl.appendChild(d);
    }
  }

  shell.onSpin(async () => {
    const bet = shell.betCents();
    stickyEl.innerHTML = '';
    shell.setWin('<span class="muted">Spinning…</span>', false);
    const resP = api('/api/games/slots/jamboree', { method: 'POST', body: { amount: (bet / 100).toFixed(2) } });
    const r = await resP;
    shell.charge(r.cost);
    await spinTo(r.grid);
    const baseCents = Math.floor(bet * r.baseWin + 1e-6);
    await showWins(r.wins, r.scatterCells, r.baseWin, bet);
    if (!r.freeSpins.length) {
      if (r.payout > 0) { shell.winText('You won', r.payout); shell.setLast(r.payout); await shell.bigWin(r.payout, bet); } else { shell.setWin('<span class="muted">No win, spin again!</span>', false); shell.setLast(0); }
      return;
    }
    // Free spins
    shell.rain(60, 'confetti');
    await shell.overlay(`<div class="title">FREE SPINS!</div><div class="count">${r.freeSpinsAwarded} <span class="c">Sticky Jam</span> spins</div><div class="sub">Every wild that lands sticks until the end</div>`, 2600);
    let total = baseCents, left = r.freeSpinsAwarded, n = 0;
    const hud = () => shell.fsHud(`FREE SPINS <span class="n">${n} / ${n + left}</span> · WIN <span class="n">◎ ${coins(total)}</span>`);
    hud();
    for (const fsp of r.freeSpins) {
      if (!shell.alive()) return;
      shell.hurry = false;
      left--; n++; hud();
      shell.setWin('<span class="muted">Free spin…</span>', false);
      await spinTo(fsp.grid);
      if (fsp.newWilds.length) { placeSticky(fsp.newWilds, true); await shell.wait(500); }
      await showWins(fsp.wins, fsp.scatterCells, fsp.win, bet);
      total += Math.floor(bet * fsp.win + 1e-6);
      if (fsp.extraSpins) {
        left += fsp.extraSpins; hud();
        shell.rain(30, 'confetti');
        await shell.overlay(`<div class="title">+${fsp.extraSpins} SPINS</div>`, 1500);
      }
      hud();
      await shell.wait(350);
    }
    total = r.payout;
    shell.fsHud('');
    await shell.overlay(`<div class="title">${r.capped ? 'MAX WIN!' : 'FEATURE COMPLETE'}</div><div class="count"><span class="c">◎</span> ${coins(total)}</div><div class="sub">${n} free spins · ${(total / bet).toFixed(2)}x your bet</div>`, 2600);
    stickyEl.innerHTML = '';
    shell.winText('Free spins paid', total); shell.setLast(total);
    await shell.bigWin(total, bet);
  });
}
