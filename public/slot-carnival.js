// Midnight Carnival: 6 reels that change height every spin (ways), cursed cards that flip into multiplier
// wilds, Midnight Show free spins with full-height reels and sticky wilds, three bonus buy tiers.
const CV_SYMS = ['ticket', 'popcorn', 'balloon', 'candy', 'mask', 'fortune', 'strongman', 'ringmaster'];
const CV_NAMES = { ticket: 'Ticket', popcorn: 'Popcorn', balloon: 'Balloon', candy: 'Cotton Candy', mask: 'Mask', fortune: 'Crystal Ball', strongman: 'Strongman', ringmaster: 'Ringmaster' };
const CV_TIERS = { normal: { label: 'Midnight Show', blurb: 'free spins' }, better: { label: 'Grand Show', blurb: 'free spins, starts with 1 cursed wild' }, super: { label: 'Cursed Show', blurb: 'free spins, starts with 3 cursed wilds' } };

function viewCarnival(v) {
  const cfg = state.cfg.slots.carnival;
  const fmt = (n) => Number(n).toLocaleString();
  const shell = slotShell(v, {
    id: 'carnival',
    extraLeft: '<button class="slot-buy" data-m="buy" style="background:linear-gradient(135deg,#ffd36a,#ff3d5a 55%,#7a2fe0)">BUY BONUS<small>3 tiers</small></button>',
    onLock: (on) => { v.querySelector('[data-m="buy"]').disabled = on; },
    paytable: () => `<div class="paytable">${[...CV_SYMS].reverse().map((s) => `<div class="pt">${symSvg('cv-' + s, '')}<div>${cfg.pays[s].map((p, i) => `<b>${i + 3}</b> ${p}x`).reverse().join('<br>')}</div></div>`).join('')}
      <div class="pt">${symSvg('cv-curse', '')}<div><b>Cursed card</b> reels 2-5, flips into a wild x${cfg.curseValues.join(' / x')}</div></div>
      <div class="pt">${symSvg('cv-scatter', '')}<div>${Object.entries(cfg.freeSpins).map(([n, s]) => `<b>${n}</b> ${s} FS`).join('<br>')}</div></div></div>
      <p class="muted">Every reel changes height each spin, up to ${cfg.maxHeights.join(' × ')} = ${fmt(cfg.maxHeights.reduce((a, b) => a * b, 1))} ways. Pays are per way for 3-6 reels in a row from the left (shown for 6 / 5 / 4 / 3 reels, as multiples of your bet).
      <b>Cursed cards</b> land on reels 2-5 and flip into wilds that carry a multiplier. Wild multipliers on the same way multiply each other.
      <b>Midnight Show free spins:</b> every reel opens to full height and each cursed wild stays on its spot until the end. ${cfg.retrigger.scatters}+ big tops add ${cfg.retrigger.spins} spins.
      <b>Bonus buy:</b> ${Object.entries(cfg.buyTiers).map(([k, t]) => `${CV_TIERS[k].label} ${t.price}x`).join(', ')}. Not available while a bonus is active.</p>`,
  });
  shell.bg.innerHTML = '<div class="spot" style="left:8%"></div><div class="spot s2" style="right:8%"></div>' +
    Array.from({ length: 18 }, (_, i) => `<div class="dust" style="left:${(i * 53) % 100}%;bottom:${(i * 17) % 30}%;animation-duration:${6 + (i % 5)}s;animation-delay:-${i * 0.7}s"></div>`).join('');
  shell.board.innerHTML = `<div class="cv-top"><div class="cv-ways">WAYS <b data-m="ways">–</b></div><div class="cv-ways">MAX WIN <b>${fmt(cfg.maxWin)}x</b></div></div>
    <div class="cv-frame"><div class="cv-bulbs"></div><div class="cv-bulbs b2"></div><div class="cv-reels">${cfg.maxHeights.map(() => '<div class="cv-reel"></div>').join('')}</div></div>`;
  const frame = shell.board.querySelector('.cv-frame');
  const reels = [...shell.board.querySelectorAll('.cv-reel')];
  const q = (s) => v.querySelector(`[data-m="${s}"]`);
  const cellHtml = (c, h, y, extra = '') => {
    const top = (100 / h) * y, height = 100 / h;
    const isWild = typeof c === 'number';
    const inner = isWild ? `${symSvg('cv-wild')}<span class="mult">x${c}</span>` : symSvg('cv-' + c);
    return `<div class="cv-cell${isWild ? ' wild' : ''}${h >= 5 ? ' small' : ''} ${extra}" data-y="${y}" style="top:${top}%;height:${height}%">${inner}</div>`;
  };
  let current = cfg.maxHeights.map((m, r) => Array.from({ length: Math.min(m, 4) }, () => CV_SYMS[(r * 3 + Math.floor(Math.random() * 8)) % 8]));
  current.forEach((col, r) => { reels[r].innerHTML = col.map((c, y) => cellHtml(c, col.length, y)).join(''); });
  const cellAt = (r, y) => reels[r].querySelector(`[data-y="${y}"]`);
  const setWays = (grid) => { const w = grid.reduce((a, col) => a * col.length, 1); q('ways').outerHTML = `<b data-m="ways" class="bump">${fmt(w)}</b>`; };

  // Drops a new grid in reel by reel. Cursed cards land face down; sticky wilds stay where they are.
  async function spinTo(grid, cursed, stickySet) {
    frame.classList.remove('win');
    const f = shell.speed();
    const cursedSet = new Set(cursed.map(([r, y]) => `${r},${y}`));
    let scat = 0;
    for (let r = 0; r < reels.length; r++) {
      const el = reels[r];
      [...el.children].forEach((c, i) => { if (!c.classList.contains('sticky')) { c.classList.add('out'); c.style.setProperty('--delay', `${i * 15 * f}ms`); } });
      await shell.wait(r === 0 ? 220 : 90);
      if (scat >= 2) { el.classList.add('tease'); await shell.wait(550); }
      const h = grid[r].length;
      el.innerHTML = grid[r].map((c, y) => {
        const key = `${r},${y}`;
        if (stickySet?.has(key)) return cellHtml(c, h, y, 'sticky');
        const shown = cursedSet.has(key) ? 'curse' : c;
        return cellHtml(shown, h, y, `drop${cursedSet.has(key) ? ' curse' : ''}`).replace('style="', `style="--delay:${(h - 1 - y) * 40 * f}ms;--dur:${Math.round(380 * Math.max(f, 0.4))}ms;`);
      }).join('');
      el.classList.remove('tease');
      scat += grid[r].filter((c) => c === 'scatter').length;
    }
    await shell.wait(350);
    setWays(grid);
    // Flip the cursed cards one by one.
    for (const [r, y] of cursed) {
      const el = cellAt(r, y);
      if (!el) continue;
      el.classList.remove('curse', 'drop');
      el.classList.add('flip');
      await shell.wait(250);
      const c = grid[r][y];
      el.classList.add('wild');
      el.innerHTML = `${symSvg('cv-wild')}<span class="mult">x${c}</span><div class="cv-burst"></div>`;
      await shell.wait(330);
    }
    if (scat >= 3) grid.forEach((col, r) => col.forEach((c, y) => { if (c === 'scatter') cellAt(r, y)?.classList.add('scat'); }));
  }

  async function showWins(grid, wins, bet) {
    if (!wins.length) return;
    frame.classList.add('win');
    const lit = (w) => { const s = new Set(); for (let r = 0; r < w.reels; r++) grid[r].forEach((c, y) => { if (c === w.symbol || (r > 0 && typeof c === 'number')) s.add(`${r},${y}`); }); return s; };
    const all = new Set(); wins.forEach((w) => lit(w).forEach((k) => all.add(k)));
    const mark = (set) => grid.forEach((col, r) => col.forEach((c, y) => { const el = cellAt(r, y); if (!el) return; el.classList.toggle('win', set.has(`${r},${y}`)); el.classList.toggle('dim', !set.has(`${r},${y}`)); }));
    mark(all);
    const total = wins.reduce((a, w) => a + w.pay, 0);
    shell.winText(wins.length === 1 ? `${CV_NAMES[wins[0].symbol]} · ${wins[0].reels} reels · ${fmt(wins[0].ways)} ways` : `${wins.length} symbols pay`, Math.floor(bet * total + 1e-6));
    await shell.wait(1100);
    if (wins.length > 1 && shell.speed() > 0.3) {
      for (const w of [...wins].sort((a, b) => b.pay - a.pay).slice(0, 3)) {
        if (shell.hurry) break;
        mark(lit(w));
        shell.setWin(`<span>${CV_NAMES[w.symbol]} · ${w.reels} reels · ${fmt(w.ways)} ways</span><span class="amt">◎ ${coins(Math.floor(bet * w.pay + 1e-6))}</span>`);
        await shell.wait(750);
      }
    }
    grid.forEach((col, r) => col.forEach((c, y) => cellAt(r, y)?.classList.remove('dim', 'win')));
  }

  async function freeSpins(r, bet, startCents) {
    const tier = r.buy ? CV_TIERS[r.buy].label : 'Midnight Show';
    shell.rain(50, 'confetti', ['#ffd36a', '#ff3d5a', '#7dfff0', '#fff']);
    await shell.overlay(`<div class="title">${tier.toUpperCase()}</div><div class="count">${r.freeSpinsAwarded} <span class="c">free spins</span></div><div class="sub">Full-height reels · cursed wilds stick until the end</div>`, 2600);
    const sticky = new Set();
    let total = startCents, left = r.freeSpinsAwarded, n = 0;
    const hud = () => shell.fsHud(`${tier.toUpperCase()} <span class="n">${n} / ${n + left}</span> · STICKY WILDS <span class="n">${sticky.size}</span> · WIN <span class="n">◎ ${coins(total)}</span>`);
    // Bought tiers start with wilds already in place: show them landing on an empty full-height board.
    if (r.startWilds?.length) {
      reels.forEach((el, i) => { el.innerHTML = ''; void i; });
      for (const [rr, y, m] of r.startWilds) {
        const h = cfg.maxHeights[rr];
        reels[rr].insertAdjacentHTML('beforeend', cellHtml(m, h, y, 'sticky flip'));
        sticky.add(`${rr},${y}`);
        hud();
        await shell.wait(550);
      }
    }
    hud();
    for (const fsp of r.freeSpins) {
      if (!shell.alive()) return total;
      shell.hurry = false;
      left--; n++; hud();
      await spinTo(fsp.grid, fsp.cursed, sticky);
      fsp.cursed.forEach(([rr, y]) => { sticky.add(`${rr},${y}`); cellAt(rr, y)?.classList.add('sticky'); });
      hud();
      await showWins(fsp.grid, fsp.wins, bet);
      if (fsp.win > 0) { total += Math.floor(bet * fsp.win + 1e-6); if (fsp.win >= 100) await shell.bigWin(Math.floor(bet * fsp.win + 1e-6), bet); }
      else shell.setWin('<span class="muted">No win</span>', false);
      if (fsp.extraSpins) {
        left += fsp.extraSpins;
        shell.rain(30, 'confetti', ['#ffd36a', '#ff3d5a', '#fff']);
        await shell.overlay(`<div class="title">+${fsp.extraSpins} SPINS</div>`, 1500);
      }
      hud();
      await shell.wait(300);
    }
    shell.fsHud('');
    return total;
  }

  async function round(body, bet) {
    shell.setWin('<span class="muted">The show begins…</span>', false);
    const r = await api('/api/games/slots/carnival', { method: 'POST', body });
    shell.charge(r.cost);
    let total = 0;
    if (!r.buy) {
      await spinTo(r.grid, r.cursed);
      await showWins(r.grid, r.wins, bet);
      total = Math.floor(bet * r.baseWin + 1e-6);
      if (r.freeSpinsAwarded) { shell.setWin(`<span>${r.scatters} big tops!</span>`); await shell.wait(1200); }
    }
    if (r.freeSpins.length) total = await freeSpins(r, bet, total);
    if (!shell.alive()) return;
    if (r.freeSpins.length) await shell.overlay(`<div class="title ${r.capped ? 'epic' : ''}">${r.capped ? 'MAX WIN!' : 'SHOW OVER'}</div><div class="count"><span class="c">◎</span> ${coins(r.payout)}</div><div class="sub">${r.freeSpins.length} free spins · ${(r.payout / bet).toFixed(2)}x your bet</div>`, 2600);
    if (r.payout > 0) { shell.winText(r.freeSpins.length ? 'Free spins paid' : 'You won', r.payout); shell.setLast(r.payout); if (!r.freeSpins.length || r.payout / bet >= 10) await shell.bigWin(r.payout, bet); }
    else { shell.setWin('<span class="muted">No win, spin again!</span>', false); shell.setLast(0); }
  }

  shell.onSpin(() => round({ amount: (shell.betCents() / 100).toFixed(2) }, shell.betCents()));
  q('buy').addEventListener('click', async () => {
    if (shell.busy || needLogin()) return;
    const bet = shell.betCents();
    const back = document.createElement('div');
    back.className = 'slot-modal-back';
    back.innerHTML = `<div class="slot-modal"><h2>Buy free spins</h2><p class="muted">Wins are paid on your ${coins(bet)} bet. Every tier returns 94% on average.</p>
      <div class="cv-buys">${Object.entries(cfg.buyTiers).map(([k, t]) => `<div class="cv-buy t-${k}" data-tier="${k}"><div class="cards">${Array.from({ length: t.startWilds || 1 }, () => symSvg(t.startWilds ? 'cv-wild' : 'cv-scatter', '')).join('')}</div>
        <h3>${CV_TIERS[k].label}</h3><small>${t.spins} ${CV_TIERS[k].blurb}</small><span class="p">◎ ${coins(Math.round(bet * t.price))}</span><small>${t.price}x bet</small></div>`).join('')}</div>
      <div class="actions"><button class="btn-ghost" data-x>Cancel</button></div></div>`;
    document.body.appendChild(back);
    const tier = await new Promise((done) => {
      back.addEventListener('click', (e) => { if (e.target === back || e.target.closest('[data-x]')) done(null); const t = e.target.closest('[data-tier]'); if (t) done(t.dataset.tier); });
    });
    back.remove();
    if (!tier) return;
    shell.lock(true);
    try { await round({ amount: (bet / 100).toFixed(2), buy: tier }, bet); } catch (e) { if (shell.alive()) toast(e.message, true); } finally { if (shell.alive()) shell.lock(false); refreshMe(); }
  });
}
