// Original vector art for the in-house slots, as one hidden SVG sprite: <svg><use href="#jj-drop"/></svg>.
// Jelly Jamboree: wobbly jelly critters. Cosmic Cascade: gems, space things, star orbs.
(function () {
  const eyes = (x1, x2, y, r = 7) => `
    <ellipse cx="${x1}" cy="${y}" rx="${r}" ry="${r * 1.15}" fill="#fff"/><ellipse cx="${x2}" cy="${y}" rx="${r}" ry="${r * 1.15}" fill="#fff"/>
    <circle cx="${x1 + 1.5}" cy="${y + 1.5}" r="${r * 0.55}" fill="#1b1033"/><circle cx="${x2 + 1.5}" cy="${y + 1.5}" r="${r * 0.55}" fill="#1b1033"/>
    <circle cx="${x1 + 3}" cy="${y - 1}" r="${r * 0.2}" fill="#fff"/><circle cx="${x2 + 3}" cy="${y - 1}" r="${r * 0.2}" fill="#fff"/>`;
  const shine = (x, y, rx = 9, ry = 5, rot = -30) => `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="#fff" opacity=".55" transform="rotate(${rot} ${x} ${y})"/>`;
  const smile = (x, y, w = 10) => `<path d="M${x - w} ${y} Q${x} ${y + w * 0.9} ${x + w} ${y}" stroke="#1b1033" stroke-width="3.5" fill="none" stroke-linecap="round"/>`;
  const grad = (id, a, b) => `<radialGradient id="${id}" cx="35%" cy="30%" r="75%"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></radialGradient>`;
  const lin = (id, stops, x2 = 0, y2 = 1) => `<linearGradient id="${id}" x1="0" y1="0" x2="${x2}" y2="${y2}">${stops.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join('')}</linearGradient>`;
  // Faceted gem: an outline polygon split into light and dark facets around a table.
  const gem = (id, light, mid, dark, shape) => {
    const shapes = {
      round: { o: '50,8 80,20 92,50 80,80 50,92 20,80 8,50 20,20', t: '50,28 68,38 72,50 68,62 50,72 32,62 28,50 32,38' },
      square: { o: '22,10 78,10 90,22 90,78 78,90 22,90 10,78 10,22', t: '32,30 68,30 70,32 70,68 68,70 32,70 30,68 30,32' },
      tri: { o: '50,6 94,86 6,86', t: '50,36 70,74 30,74' },
      drop: { o: '50,4 80,46 82,64 66,88 34,88 18,64 20,46', t: '50,34 64,54 58,72 42,72 36,54' },
      heart: { o: '50,90 12,52 10,30 24,14 42,14 50,26 58,14 76,14 90,30 88,52', t: '50,68 30,48 30,36 40,30 50,40 60,30 70,36 70,48' },
    }[shape];
    const o = shapes.o.split(' ').map((p) => p.split(',').map(Number));
    const t = shapes.t.split(' ').map((p) => p.split(',').map(Number));
    // Pair outline points with the nearest table point for facet triangles.
    const near = (p) => t.reduce((b, q) => (Math.hypot(q[0] - p[0], q[1] - p[1]) < Math.hypot(b[0] - p[0], b[1] - p[1]) ? q : b));
    let facets = '';
    o.forEach((p, i) => {
      const n = o[(i + 1) % o.length];
      const a = near(p), b = near(n);
      const shade = i % 2 ? dark : mid;
      facets += `<polygon points="${p} ${n} ${b} ${a}" fill="${shade}" opacity=".85"/>`;
    });
    return `<symbol id="${id}" viewBox="0 0 100 100">
      <polygon points="${shapes.o}" fill="${mid}" stroke="${dark}" stroke-width="2"/>${facets}
      <polygon points="${shapes.t}" fill="url(#cc-gemtable)" opacity=".9"/><polygon points="${shapes.t}" fill="${light}" opacity=".55"/>
      ${shine(38, 32, 8, 3.5)}<circle cx="70" cy="26" r="3" fill="#fff" class="twinkle"/></symbol>`;
  };

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" style="position:absolute;width:0;height:0;overflow:hidden" aria-hidden="true"><defs>
    ${grad('jj-g-drop', '#8fe3ff', '#1f7fe0')}${grad('jj-g-cube', '#b6ff7a', '#2fa33a')}${grad('jj-g-star', '#ffe27a', '#ff8a00')}
    ${grad('jj-g-heart', '#ffb3d9', '#ff2e8a')}${grad('jj-g-blob', '#d7a8ff', '#7a2fe0')}${grad('jj-g-squid', '#8bfff0', '#0fa3a0')}
    ${grad('jj-g-king', '#ff9a8a', '#d61f3a')}${lin('jj-g-gold', [[0, '#fff3a0'], [0.5, '#ffc400'], [1, '#d98a00']])}
    ${lin('jj-g-rainbow', [[0, '#ff4d6d'], [0.25, '#ffb703'], [0.5, '#52e07a'], [0.75, '#3fa9ff'], [1, '#b36bff']], 1, 0)}
    ${lin('jj-g-glass', [[0, '#ffffffcc'], [1, '#ffffff33']])}
    ${grad('cc-gemtable', '#ffffff', '#ffffff00')}
    ${grad('cc-g-planet', '#ffd59e', '#e0602f')}${lin('cc-g-ring', [[0, '#c9f6ff'], [1, '#6a8dff']], 1, 0)}
    ${lin('cc-g-rocket', [[0, '#ffffff'], [1, '#b9c4dd']], 1, 0)}${grad('cc-g-flame', '#fff6a0', '#ff4d00')}
    ${grad('cc-g-ufo', '#b9ff9e', '#1fae5a')}${lin('cc-g-ufodisc', [[0, '#e6ecff'], [1, '#7480a8']])}
    ${grad('cc-g-nova', '#ffffff', '#ffcc00')}${grad('cc-g-hole', '#000000', '#3a0b6b')}
    ${lin('cc-g-swirl', [[0, '#ff4dff'], [0.5, '#7a5cff'], [1, '#00e5ff']], 1, 1)}
    ${grad('cv-g-red', '#ff6b6b', '#8a0f22')}${grad('cv-g-gold', '#fff3a0', '#c98a00')}${grad('cv-g-teal', '#7dfff0', '#0b6e6a')}
    ${grad('cv-g-ball', '#e6d0ff', '#4a148c')}${grad('cv-g-card', '#3a1030', '#12040f')}${lin('cv-g-wild', [[0, '#ffe27a'], [0.5, '#ff4d6d'], [1, '#7a2fe0']])}
    ${lin('cv-g-tent', [[0, '#ff3d5a'], [1, '#8a0f22']], 1, 0)}${lin('cv-g-steel', [[0, '#f0f3fa'], [1, '#6a7390']])}
  </defs>
  <symbol id="jj-drop" viewBox="0 0 100 100"><path d="M50 6 C62 30 84 46 84 64 A34 32 0 0 1 16 64 C16 46 38 30 50 6Z" fill="url(#jj-g-drop)" stroke="#0d4f9e" stroke-width="3"/>${shine(36, 48)}${eyes(39, 61, 62, 6.5)}${smile(50, 76, 8)}</symbol>
  <symbol id="jj-cube" viewBox="0 0 100 100"><rect x="12" y="16" width="76" height="72" rx="20" fill="url(#jj-g-cube)" stroke="#1b6e24" stroke-width="3"/><rect x="22" y="22" width="56" height="10" rx="5" fill="#fff" opacity=".35"/>${eyes(37, 63, 50, 7)}${smile(50, 68, 10)}</symbol>
  <symbol id="jj-star" viewBox="0 0 100 100"><path d="M50 5 L62 36 L95 38 L69 58 L78 92 L50 73 L22 92 L31 58 L5 38 L38 36Z" fill="url(#jj-g-star)" stroke="#b35400" stroke-width="3" stroke-linejoin="round"/>${shine(38, 34, 7, 4)}${eyes(41, 59, 52, 5.5)}<circle cx="50" cy="66" r="4" fill="#1b1033"/></symbol>
  <symbol id="jj-heart" viewBox="0 0 100 100"><path d="M50 90 C14 64 6 44 10 30 C14 14 36 8 50 26 C64 8 86 14 90 30 C94 44 86 64 50 90Z" fill="url(#jj-g-heart)" stroke="#a3135a" stroke-width="3"/>${shine(28, 32, 8, 4)}${eyes(38, 62, 44, 6)}${smile(50, 60, 8)}<circle cx="27" cy="56" r="5" fill="#ff7ab8" opacity=".8"/><circle cx="73" cy="56" r="5" fill="#ff7ab8" opacity=".8"/></symbol>
  <symbol id="jj-blob" viewBox="0 0 100 100"><path d="M20 82 C6 70 10 40 24 26 C38 10 66 8 80 26 C94 44 92 72 80 84 C70 92 62 84 56 90 C48 96 42 86 34 90 C28 92 24 86 20 82Z" fill="url(#jj-g-blob)" stroke="#4a148c" stroke-width="3"/>${shine(34, 30)}
    <ellipse cx="50" cy="48" rx="17" ry="19" fill="#fff"/><circle cx="53" cy="51" r="10" fill="#1b1033"/><circle cx="57" cy="46" r="3.5" fill="#fff"/>
    <path d="M38 72 Q50 82 62 72" stroke="#1b1033" stroke-width="3.5" fill="#ff7ab8" stroke-linecap="round"/><path d="M30 14 Q36 2 42 14" stroke="#7a2fe0" stroke-width="4" fill="none"/><circle cx="36" cy="5" r="4" fill="#ffe27a"/></symbol>
  <symbol id="jj-squid" viewBox="0 0 100 100"><path d="M18 52 C18 22 34 8 50 8 C66 8 82 22 82 52Z" fill="url(#jj-g-squid)" stroke="#06706e" stroke-width="3"/>
    ${[22, 36, 50, 64, 78].map((x, i) => `<path d="M${x} 50 C${x - 6} 66 ${x + 6} 74 ${x + (i % 2 ? 6 : -6)} 92" stroke="#0fa3a0" stroke-width="7" fill="none" stroke-linecap="round"/>`).join('')}
    ${shine(34, 24)}${eyes(39, 61, 36, 6)}${smile(50, 46, 7)}</symbol>
  <symbol id="jj-king" viewBox="0 0 100 100"><path d="M14 88 C8 60 18 34 50 34 C82 34 92 60 86 88Z" fill="url(#jj-g-king)" stroke="#8a0f22" stroke-width="3"/>
    <path d="M26 36 L22 10 L38 22 L50 4 L62 22 L78 10 L74 36Z" fill="url(#jj-g-gold)" stroke="#a36500" stroke-width="2.5" stroke-linejoin="round"/>
    <circle cx="50" cy="20" r="4" fill="#3fa9ff"/><circle cx="34" cy="28" r="3" fill="#ff4d6d"/><circle cx="66" cy="28" r="3" fill="#52e07a"/>
    ${shine(30, 50)}${eyes(39, 61, 58, 6.5)}<path d="M36 72 Q50 84 64 72" stroke="#1b1033" stroke-width="3.5" fill="#fff" stroke-linecap="round"/></symbol>
  <symbol id="jj-wild" viewBox="0 0 100 100"><rect x="18" y="8" width="64" height="16" rx="5" fill="url(#jj-g-gold)" stroke="#a36500" stroke-width="2.5"/>
    <path d="M16 26 H84 V80 Q84 94 70 94 H30 Q16 94 16 80Z" fill="url(#jj-g-rainbow)" stroke="#5a1a8c" stroke-width="3"/>
    <path d="M16 26 H84 V80 Q84 94 70 94 H30 Q16 94 16 80Z" fill="url(#jj-g-glass)" opacity=".35"/>
    <rect x="22" y="46" width="56" height="26" rx="6" fill="#fff" stroke="#5a1a8c" stroke-width="2.5"/>
    <text x="50" y="66" text-anchor="middle" font-family="Arial Black,Impact,sans-serif" font-weight="900" font-size="19" fill="#ff2e8a" stroke="#5a1a8c" stroke-width=".8">WILD</text>
    <path d="M24 30 C30 40 36 30 42 38 C48 30 56 40 62 32 C68 40 74 30 78 36" stroke="#fff" stroke-width="3" fill="none" opacity=".7"/></symbol>
  <symbol id="jj-scatter" viewBox="0 0 100 100">
    <path d="M30 92 L46 44 L60 58Z" fill="url(#jj-g-gold)" stroke="#a36500" stroke-width="2.5" stroke-linejoin="round"/>
    <path d="M36 74 L52 60 M40 62 L50 52" stroke="#ff2e8a" stroke-width="4"/>
    ${[[60, 20, '#ff4d6d'], [80, 30, '#3fa9ff'], [72, 8, '#52e07a'], [88, 50, '#ffb703'], [50, 12, '#b36bff'], [84, 70, '#ff2e8a']].map(([x, y, c], i) => `<rect x="${x - 4}" y="${y - 2}" width="8" height="4" rx="2" fill="${c}" transform="rotate(${i * 40} ${x} ${y})"/>`).join('')}
    ${[[66, 40], [76, 18], [56, 30]].map(([x, y]) => `<path d="M${x} ${y - 6} L${x + 2} ${y - 2} L${x + 6} ${y} L${x + 2} ${y + 2} L${x} ${y + 6} L${x - 2} ${y + 2} L${x - 6} ${y} L${x - 2} ${y - 2}Z" fill="#fff"/>`).join('')}
    <rect x="6" y="74" width="60" height="20" rx="10" fill="#ff2e8a" stroke="#fff" stroke-width="2.5"/>
    <text x="36" y="89" text-anchor="middle" font-family="Arial Black,Impact,sans-serif" font-weight="900" font-size="13" fill="#fff">BONUS</text></symbol>
  ${gem('cc-sapphire', '#b9e6ff', '#2f7cff', '#163fa8', 'round')}
  ${gem('cc-emerald', '#c8ffd9', '#1fcf6a', '#0b7a3a', 'square')}
  ${gem('cc-topaz', '#fff4b8', '#ffc21a', '#c27a00', 'tri')}
  ${gem('cc-amethyst', '#f0d0ff', '#b04dff', '#6a1fb0', 'drop')}
  ${gem('cc-ruby', '#ffd0d8', '#ff2e56', '#a3102c', 'heart')}
  <symbol id="cc-planet" viewBox="0 0 100 100"><ellipse cx="50" cy="54" rx="46" ry="13" fill="none" stroke="url(#cc-g-ring)" stroke-width="6" transform="rotate(-18 50 54)" opacity=".6"/>
    <circle cx="50" cy="50" r="28" fill="url(#cc-g-planet)"/><path d="M26 42 Q50 36 74 44 M24 56 Q50 50 76 60" stroke="#b33d1a" stroke-width="4" fill="none" opacity=".5"/>
    <path d="M6 64 A46 13 -18 0 0 94 38" fill="none" stroke="url(#cc-g-ring)" stroke-width="6" transform="rotate(0)"/>${shine(40, 36, 8, 4)}</symbol>
  <symbol id="cc-rocket" viewBox="0 0 100 100"><path d="M42 74 Q50 100 58 74Z" fill="url(#cc-g-flame)" class="flame"/>
    <path d="M50 4 C66 18 68 44 62 74 H38 C32 44 34 18 50 4Z" fill="url(#cc-g-rocket)" stroke="#5a6480" stroke-width="2.5"/>
    <path d="M38 52 L22 70 L24 80 L38 72Z M62 52 L78 70 L76 80 L62 72Z" fill="#ff3d6e" stroke="#a3102c" stroke-width="2"/>
    <path d="M50 4 C58 10 62 18 63 26 H37 C38 18 42 10 50 4Z" fill="#ff3d6e"/>
    <circle cx="50" cy="42" r="9" fill="#3fa9ff" stroke="#5a6480" stroke-width="3"/>${shine(47, 39, 4, 2)}</symbol>
  <symbol id="cc-ufo" viewBox="0 0 100 100"><path d="M30 46 C30 22 70 22 70 46Z" fill="#bfe9ff" opacity=".7" stroke="#fff" stroke-width="2"/>
    <circle cx="50" cy="38" r="9" fill="url(#cc-g-ufo)"/><circle cx="46" cy="36" r="2.5" fill="#1b1033"/><circle cx="54" cy="36" r="2.5" fill="#1b1033"/>
    <ellipse cx="50" cy="54" rx="44" ry="14" fill="url(#cc-g-ufodisc)" stroke="#3a4466" stroke-width="2.5"/>
    ${[18, 34, 50, 66, 82].map((x, i) => `<circle cx="${x}" cy="${56 + (i === 0 || i === 4 ? -2 : 1)}" r="4" fill="${['#ff4d6d', '#ffb703', '#52e07a', '#3fa9ff', '#b36bff'][i]}" class="blink" style="animation-delay:${i * 0.2}s"/>`).join('')}
    <path d="M34 66 L22 92 H78 L66 66Z" fill="#b9ff9e" opacity=".25"/></symbol>
  <symbol id="cc-nova" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="#ffcc00" opacity=".25"/>
    <path d="M50 2 L58 40 L98 50 L58 60 L50 98 L42 60 L2 50 L42 40Z" fill="url(#cc-g-nova)" stroke="#ff9500" stroke-width="2"/>
    <path d="M50 18 L54 46 L82 50 L54 54 L50 82 L46 54 L18 50 L46 46Z" fill="#fff" transform="rotate(45 50 50)" opacity=".85"/><circle cx="50" cy="50" r="10" fill="#fff"/></symbol>
  <symbol id="cc-scatter" viewBox="0 0 100 100"><circle cx="50" cy="46" r="42" fill="url(#cc-g-hole)"/>
    <g class="swirl"><path d="M50 46 m-34 0 a34 34 0 0 1 34 -34 a26 26 0 0 1 26 26 a18 18 0 0 1 -18 18 a10 10 0 0 1 -10 -10" fill="none" stroke="url(#cc-g-swirl)" stroke-width="6" stroke-linecap="round"/>
    <path d="M50 46 m34 0 a34 34 0 0 1 -34 34 a26 26 0 0 1 -26 -26 a18 18 0 0 1 18 -18" fill="none" stroke="url(#cc-g-swirl)" stroke-width="5" stroke-linecap="round" opacity=".8"/></g>
    <circle cx="50" cy="46" r="7" fill="#000" stroke="#fff" stroke-width="1.5"/>
    <rect x="14" y="76" width="72" height="20" rx="10" fill="#7a5cff" stroke="#fff" stroke-width="2.5"/>
    <text x="50" y="91" text-anchor="middle" font-family="Arial Black,Impact,sans-serif" font-weight="900" font-size="13" fill="#fff">BONUS</text></symbol>

  <symbol id="cv-ticket" viewBox="0 0 100 100"><path d="M10 30 H90 V44 A8 8 0 0 0 90 60 V74 H10 V60 A8 8 0 0 0 10 44Z" fill="url(#cv-g-red)" stroke="#ffd36a" stroke-width="3" transform="rotate(-12 50 52)"/>
    <g transform="rotate(-12 50 52)"><path d="M28 34 V70" stroke="#ffd36a" stroke-width="2" stroke-dasharray="4 4"/><text x="60" y="58" text-anchor="middle" font-family="Georgia,serif" font-weight="900" font-size="15" fill="#ffd36a">ADMIT</text>
    <path d="M18 52 l3 -6 l3 6 l-6 -4 h6z" fill="#ffd36a"/></g></symbol>
  <symbol id="cv-popcorn" viewBox="0 0 100 100">
    ${[[30, 28], [44, 20], [58, 22], [70, 30], [38, 34], [54, 32], [64, 38], [26, 38]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="11" fill="#fff6d6" stroke="#e8c66a" stroke-width="2"/>`).join('')}
    <path d="M18 40 H82 L74 94 H26Z" fill="#fff" stroke="#8a0f22" stroke-width="3"/>
    ${[0, 1, 2].map((i) => `<path d="M${30 + i * 16} 40 L${32 + i * 14} 94 H${40 + i * 14} L${38 + i * 16} 40Z" fill="#e5484d"/>`).join('')}
    <rect x="34" y="56" width="32" height="16" rx="3" fill="#ffd36a" stroke="#8a0f22" stroke-width="2"/></symbol>
  <symbol id="cv-balloon" viewBox="0 0 100 100"><path d="M50 72 C50 82 44 86 48 96" stroke="#ddd" stroke-width="2" fill="none"/>
    <ellipse cx="50" cy="40" rx="28" ry="33" fill="url(#cv-g-teal)" stroke="#063f3c" stroke-width="2.5"/><path d="M46 72 h8 l-4 -5z" fill="#0b6e6a"/>${shine(40, 26, 7, 11, 20)}</symbol>
  <symbol id="cv-candy" viewBox="0 0 100 100"><path d="M42 56 L50 96 L58 56Z" fill="#e8c66a" stroke="#a36500" stroke-width="2"/>
    ${[[50, 30, 24], [34, 40, 16], [66, 40, 16], [50, 48, 18], [40, 22, 14], [62, 22, 14]].map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#ff8ad8"/>`).join('')}
    ${[[44, 24], [58, 34], [38, 44], [56, 50]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="5" fill="#ffc8ef"/>`).join('')}</symbol>
  <symbol id="cv-mask" viewBox="0 0 100 100"><path d="M8 40 C20 26 40 30 50 40 C60 30 80 26 92 40 C92 62 74 70 60 62 L50 54 L40 62 C26 70 8 62 8 40Z" fill="url(#cv-g-teal)" stroke="#ffd36a" stroke-width="3"/>
    <ellipse cx="30" cy="46" rx="10" ry="6" fill="#0a0410"/><ellipse cx="70" cy="46" rx="10" ry="6" fill="#0a0410"/>
    <path d="M12 38 C4 22 14 10 22 20 M88 38 C96 22 86 10 78 20" stroke="#ff4d6d" stroke-width="4" fill="none"/><circle cx="50" cy="38" r="4" fill="#ffd36a"/></symbol>
  <symbol id="cv-fortune" viewBox="0 0 100 100"><path d="M26 82 H74 L68 94 H32Z" fill="url(#cv-g-gold)" stroke="#7a4a00" stroke-width="2"/>
    <circle cx="50" cy="48" r="34" fill="url(#cv-g-ball)" stroke="#d7a8ff" stroke-width="2"/>
    <g class="swirl" style="transform-origin:50px 48px"><path d="M30 50 Q50 20 70 46" stroke="#ff9dff" stroke-width="3" fill="none" opacity=".7"/><path d="M34 60 Q52 74 68 56" stroke="#7dfff0" stroke-width="3" fill="none" opacity=".6"/></g>
    <ellipse cx="50" cy="48" rx="12" ry="7" fill="#fff"/><circle cx="50" cy="48" r="5" fill="#2a0f4d"/>${shine(38, 30, 9, 5)}</symbol>
  <symbol id="cv-strongman" viewBox="0 0 100 100"><rect x="16" y="46" width="68" height="8" rx="4" fill="url(#cv-g-steel)" stroke="#3a4466" stroke-width="2"/>
    <circle cx="20" cy="50" r="17" fill="#2b2f3a" stroke="#ffd36a" stroke-width="3"/><circle cx="80" cy="50" r="17" fill="#2b2f3a" stroke="#ffd36a" stroke-width="3"/>
    <text x="20" y="56" text-anchor="middle" font-family="Georgia,serif" font-weight="900" font-size="15" fill="#ffd36a">1T</text><text x="80" y="56" text-anchor="middle" font-family="Georgia,serif" font-weight="900" font-size="15" fill="#ffd36a">1T</text>
    <path d="M38 72 Q50 64 62 72 Q56 70 50 76 Q44 70 38 72Z" fill="#3b1a0a"/></symbol>
  <symbol id="cv-ringmaster" viewBox="0 0 100 100"><ellipse cx="50" cy="78" rx="40" ry="10" fill="#12040f" stroke="#ffd36a" stroke-width="2.5"/>
    <path d="M28 76 V22 Q28 14 36 14 H64 Q72 14 72 22 V76Z" fill="#1a0a14" stroke="#ffd36a" stroke-width="2.5"/>
    <rect x="28" y="58" width="44" height="10" fill="url(#cv-g-red)"/><path d="M34 22 V54" stroke="#ffffff22" stroke-width="5"/>
    <path d="M78 30 C92 40 90 60 80 70" stroke="#c98a00" stroke-width="3" fill="none"/><circle cx="78" cy="30" r="3" fill="#ffd36a"/></symbol>
  <symbol id="cv-curse" viewBox="0 0 100 100"><rect x="12" y="4" width="76" height="92" rx="8" fill="url(#cv-g-card)" stroke="#ffd36a" stroke-width="3"/>
    <rect x="19" y="11" width="62" height="78" rx="5" fill="none" stroke="#ff4d6d" stroke-width="1.5" stroke-dasharray="3 3"/>
    <path d="M50 22 L60 50 L50 78 L40 50Z" fill="none" stroke="#ffd36a" stroke-width="2"/><ellipse cx="50" cy="50" rx="16" ry="9" fill="#ffd36a"/><circle cx="50" cy="50" r="5" fill="#12040f"/>
    <text x="50" y="30" text-anchor="middle" font-size="10" fill="#ff4d6d">✶</text><text x="50" y="80" text-anchor="middle" font-size="10" fill="#ff4d6d">✶</text></symbol>
  <symbol id="cv-wild" viewBox="0 0 100 100"><rect x="12" y="4" width="76" height="92" rx="8" fill="url(#cv-g-wild)" stroke="#fff3a0" stroke-width="3"/>
    <rect x="18" y="10" width="64" height="80" rx="5" fill="#12040f" opacity=".35"/>
    <text x="50" y="40" text-anchor="middle" font-family="Georgia,serif" font-weight="900" font-size="18" fill="#fff3a0" stroke="#5a0f22" stroke-width=".8">WILD</text></symbol>
  <symbol id="cv-scatter" viewBox="0 0 100 100"><path d="M50 4 L56 14 L50 12Z" fill="#ffd36a"/><path d="M50 10 L92 64 H8Z" fill="url(#cv-g-tent)" stroke="#ffd36a" stroke-width="2.5"/>
    ${[0, 1, 2, 3].map((i) => `<path d="M50 10 L${20 + i * 20} 64 L${30 + i * 20} 64Z" fill="#fff" opacity=".85"/>`).join('')}
    <rect x="12" y="62" width="76" height="20" fill="#8a0f22" stroke="#ffd36a" stroke-width="2.5"/><path d="M42 82 Q50 64 58 82Z" fill="#12040f"/>
    <rect x="14" y="80" width="72" height="16" rx="8" fill="#ffd36a"/><text x="50" y="92" text-anchor="middle" font-family="Georgia,serif" font-weight="900" font-size="11" fill="#5a0f22">BONUS</text></symbol>
  </svg>`;
  document.body.insertAdjacentHTML('afterbegin', svg);
})();
