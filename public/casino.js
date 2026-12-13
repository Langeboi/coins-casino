// Casino: the Slots and Live games pages (third-party games from a licensed aggregator, src/casino.js).
// Until the site connects a provider, the catalog shows with our own illustrated thumbnails and a notice. Once an
// aggregator's game list is synced, its official thumbnails are used instead (game.thumbnail).

// ------------------------------------------------------------------ Thumbnails
// One original 300x400 SVG scene per game: a themed background, a motif for the theme and the title as a logo.
// Everything varies a little per title (seeded by its id) so a row of similar games doesn't look copy-pasted.
const CASINO_THEMES = {
  candy: { bg: ['#ff5fa8', '#5a1248'], glow: '#ffd1ea', ink: ['#fff6b0', '#ff8fd0'], rays: true },
  xmas: { bg: ['#d6243c', '#3c0710'], glow: '#ffe7a3', ink: ['#ffffff', '#ffd36b'], rays: false },
  olympus: { bg: ['#3d6dff', '#0b1446'], glow: '#ffe08a', ink: ['#fff3c4', '#f2b632'], rays: true },
  norse: { bg: ['#3e5873', '#0c141d'], glow: '#a8d8ff', ink: ['#e9f6ff', '#8cc2ff'], rays: false },
  fish: { bg: ['#14a6d6', '#03263f'], glow: '#b8f3ff', ink: ['#fff6b0', '#ffb321'], rays: true },
  dog: { bg: ['#ff8a3d', '#4a1a06'], glow: '#ffe1b8', ink: ['#ffffff', '#ffd166'], rays: true },
  egypt: { bg: ['#d99a2b', '#3a2304'], glow: '#fff0b8', ink: ['#fff3c4', '#e0a02a'], rays: true },
  wild: { bg: ['#c2552b', '#200a04'], glow: '#ffcf8a', ink: ['#fff3c4', '#ff9a3d'], rays: false },
  aztec: { bg: ['#1fa37a', '#062419'], glow: '#ffe28a', ink: ['#fff3c4', '#f2b632'], rays: true },
  asia: { bg: ['#e0243c', '#3a040c'], glow: '#ffd36b', ink: ['#fff3c4', '#f2b632'], rays: true },
  fruit: { bg: ['#ffb020', '#5a1d04'], glow: '#fff1b0', ink: ['#ffffff', '#ff5a5a'], rays: true },
  fire: { bg: ['#ff5a1f', '#3a0802'], glow: '#ffd36b', ink: ['#fff3c4', '#ff8a3d'], rays: false },
  gems: { bg: ['#7b3dff', '#160a3d'], glow: '#c9b3ff', ink: ['#ffffff', '#7ae7ff'], rays: true },
  irish: { bg: ['#2fbf5f', '#06280f'], glow: '#d8ffb3', ink: ['#fff3c4', '#f2b632'], rays: true },
  spooky: { bg: ['#6b2fbf', '#12051f'], glow: '#b3ff8a', ink: ['#e6ffd6', '#8cff6b'], rays: false },
  space: { bg: ['#4a3dff', '#05061f'], glow: '#9be7ff', ink: ['#ffffff', '#7ae7ff'], rays: false },
  cash: { bg: ['#1f9f5a', '#032112'], glow: '#ffe08a', ink: ['#fff3c4', '#f2b632'], rays: true },
  joker: { bg: ['#c21f6b', '#22041a'], glow: '#ffd36b', ink: ['#fff3c4', '#f2b632'], rays: true },
  party: { bg: ['#ff3d8b', '#2a0a3d'], glow: '#ffd36b', ink: ['#ffffff', '#ffd36b'], rays: true },
  // Live games
  roulette: { bg: ['#0f6b45', '#03170f'], glow: '#9dffd0', ink: ['#ffffff', '#ffd36b'], rays: false },
  blackjack: { bg: ['#145a8a', '#03111f'], glow: '#9fd4ff', ink: ['#ffffff', '#ffd36b'], rays: false },
  baccarat: { bg: ['#6a1f9f', '#14052a'], glow: '#d8b3ff', ink: ['#ffffff', '#ffd36b'], rays: false },
  dice: { bg: ['#b31f3a', '#24040b'], glow: '#ffb3c1', ink: ['#ffffff', '#ffd36b'], rays: false },
  wheel: { bg: ['#ff7a1f', '#3a0d02'], glow: '#ffe08a', ink: ['#ffffff', '#ffd36b'], rays: true },
  show: { bg: ['#2f3dbf', '#070a2a'], glow: '#ff9ae0', ink: ['#ffffff', '#ffd36b'], rays: true },
};

function seeded(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return () => { h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); h ^= h >>> 16; return (h >>> 0) / 4294967296; };
}
// Shift a #rrggbb colour's hue a little (keeps saturation and lightness), for per-game variety.
function hueShift(hex, deg) {
  let [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  let h = 0, s = 0;
  if (d) {
    s = d / (1 - Math.abs(2 * l - 1));
    h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  }
  h = (h * 60 + deg + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
  [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return '#' + [r, g, b].map((v) => Math.round((v + m) * 255).toString(16).padStart(2, '0')).join('');
}

// Motifs, drawn around (0,0) at roughly 160px wide. p = unique id prefix, c = theme colours, rnd = seeded random.
const MOTIFS = {
  candy: (p) => `<circle r="62" fill="#fff"/><path d="M0 0m-58 0a58 58 0 1 1 116 0a46 46 0 1 1-92 0a34 34 0 1 1 68 0a22 22 0 1 1-44 0a10 10 0 1 1 20 0" fill="none" stroke="#ff3d8b" stroke-width="13"/><rect x="-5" y="58" width="10" height="70" rx="5" fill="#fff" opacity=".95"/>
    <g transform="translate(-92 46) rotate(-25)"><path d="M-14 0l-14-12v24zM14 0l14-12v24z" fill="#ffd166"/><ellipse rx="18" ry="13" fill="#7ae7ff"/><path d="M-8-11v22M4-12v24" stroke="#fff" stroke-width="3" opacity=".7"/></g>
    <g transform="translate(94 40) rotate(20)"><path d="M-14 0l-14-12v24zM14 0l14-12v24z" fill="#9b5cff"/><ellipse rx="18" ry="13" fill="#ffd166"/><path d="M-8-11v22M4-12v24" stroke="#fff" stroke-width="3" opacity=".7"/></g>`,
  xmas: () => `<rect x="-58" y="-34" width="116" height="94" rx="10" fill="#1fa35a"/><rect x="-66" y="-52" width="132" height="28" rx="8" fill="#2fbf6b"/><rect x="-10" y="-52" width="20" height="112" fill="#ffd36b"/><path d="M0-52c-30-40-62-12-34 0zM0-52c30-40 62-12 34 0z" fill="none" stroke="#ffd36b" stroke-width="9" stroke-linejoin="round"/>
    ${[[-86, -60], [84, -40], [-78, 62], [90, 70]].map(([x, y]) => `<g transform="translate(${x} ${y})" stroke="#fff" stroke-width="3" stroke-linecap="round" opacity=".9"><path d="M0-12v24M-10-6l20 12M-10 6l20-12"/></g>`).join('')}`,
  olympus: (p) => `<path d="M-70 30c-30 0-34-38-4-42 4-30 44-36 56-12 16-22 56-14 54 16 30 0 32 38 2 38z" fill="#fff" opacity=".92"/><path d="M14-92l-46 86h34l-22 76 64-100h-38l26-62z" fill="url(#${p}gold)" stroke="#fff6c4" stroke-width="3" stroke-linejoin="round"/>`,
  norse: () => `<g transform="rotate(-18)"><rect x="-8" y="-20" width="16" height="120" rx="6" fill="#7a4a24"/><rect x="-62" y="-78" width="124" height="66" rx="10" fill="#cfd8e2"/><rect x="-62" y="-78" width="124" height="20" rx="8" fill="#fff" opacity=".5"/><path d="M-40-58v26M-20-58l10 26M20-58v26l12-12" stroke="#5a7a99" stroke-width="5" stroke-linecap="round" fill="none"/></g>`,
  fish: () => `<path d="M-80 0c34-52 104-56 140 0-36 56-106 52-140 0z" fill="#ffb321"/><path d="M52 0l40-34v68z" fill="#ff8a3d"/><circle cx="-46" cy="-8" r="9" fill="#fff"/><circle cx="-44" cy="-8" r="5" fill="#1d1f26"/><path d="M-20-30c10 18 10 42 0 60M6-36c10 22 10 50 0 72" stroke="#ff8a3d" stroke-width="5" fill="none" opacity=".7"/>
    <circle cx="-96" cy="-56" r="9" fill="none" stroke="#fff" stroke-width="3" opacity=".7"/><circle cx="-80" cy="-84" r="6" fill="none" stroke="#fff" stroke-width="3" opacity=".6"/><path d="M70-96v34c0 18-24 18-24 4" fill="none" stroke="#e6eef5" stroke-width="5" stroke-linecap="round"/>`,
  dog: () => `<ellipse cx="0" cy="22" rx="44" ry="38" fill="#fff"/>${[[-52, -26], [-20, -58], [20, -58], [52, -26]].map(([x, y]) => `<ellipse cx="${x}" cy="${y}" rx="17" ry="22" fill="#fff"/>`).join('')}<g transform="translate(70 70) rotate(-30)"><rect x="-34" y="-8" width="68" height="16" rx="8" fill="#ffe1b8"/><circle cx="-34" cy="-9" r="11" fill="#ffe1b8"/><circle cx="-34" cy="9" r="11" fill="#ffe1b8"/><circle cx="34" cy="-9" r="11" fill="#ffe1b8"/><circle cx="34" cy="9" r="11" fill="#ffe1b8"/></g>`,
  egypt: (p) => `<path d="M0-86l100 150H-100z" fill="url(#${p}gold)"/><path d="M0-86l100 150H0z" fill="#000" opacity=".18"/><path d="M-60 4l60-90 60 90" fill="none" stroke="#fff6c4" stroke-width="2" opacity=".5"/><path d="M-34 18c20-22 48-22 68 0-20 22-48 22-68 0z" fill="#fff"/><circle cy="18" r="11" fill="#1a2f6b"/><path d="M-34 18c-6 18-2 26 8 30M14 30l6 22" stroke="#1a2f6b" stroke-width="4" fill="none" stroke-linecap="round"/>`,
  wild: () => `<circle cx="20" cy="-34" r="56" fill="#fff3d6"/><circle cx="2" cy="-48" r="10" fill="#e8d6b0"/><circle cx="38" cy="-20" r="7" fill="#e8d6b0"/><path d="M-110 80l52-64 30 30 40-58 48 54 26-20 40 58z" fill="#1a0a04"/><path d="M-28 46l16-30 12 14" fill="none" stroke="#1a0a04" stroke-width="2"/>`,
  aztec: (p) => `<circle r="74" fill="url(#${p}gold)"/><circle r="56" fill="none" stroke="#7a4a10" stroke-width="5"/><circle r="30" fill="#7a4a10"/><circle r="20" fill="url(#${p}gold)"/>${Array.from({ length: 12 }, (_, i) => `<path d="M0-74l9 16h-18z" fill="#7a4a10" transform="rotate(${i * 30}) translate(0 -2) scale(1 -1) translate(0 148)"/>`).join('')}<path d="M-8-6h4M4-6h4M-8 8h16" stroke="#ffd36b" stroke-width="4" stroke-linecap="round"/>`,
  asia: (p) => `<path d="M0-104v18" stroke="#ffd36b" stroke-width="4"/><rect x="-26" y="-88" width="52" height="12" rx="4" fill="#ffd36b"/><ellipse cy="-6" rx="62" ry="74" fill="#ff2d3a"/><path d="M-30-74c-16 40-16 96 0 136M30-74c16 40 16 96 0 136M0-80v148" stroke="#b3001b" stroke-width="3" fill="none"/><rect x="-26" y="64" width="52" height="12" rx="4" fill="#ffd36b"/><path d="M-10 76l-4 30M0 76v34M10 76l4 30" stroke="#ffd36b" stroke-width="3"/>
    <g transform="translate(-86 50)"><circle r="20" fill="url(#${p}gold)"/><rect x="-6" y="-6" width="12" height="12" fill="#7a4a10"/></g><g transform="translate(88 40)"><circle r="16" fill="url(#${p}gold)"/><rect x="-5" y="-5" width="10" height="10" fill="#7a4a10"/></g>`,
  fruit: () => `<path d="M-10-70c-10 30-26 50-40 70M-10-70c10 30 32 50 44 64" stroke="#3a7a1a" stroke-width="6" fill="none" stroke-linecap="round"/><path d="M-10-70c20-14 44-10 54 4-22 8-40 6-54-4z" fill="#3ddc4a"/><circle cx="-52" cy="20" r="38" fill="#e0243c"/><circle cx="36" cy="30" r="38" fill="#ff2d4a"/><circle cx="-64" cy="6" r="10" fill="#fff" opacity=".5"/><circle cx="24" cy="16" r="10" fill="#fff" opacity=".5"/>
    <g transform="translate(82 -46) rotate(25)"><path d="M-40 0a40 40 0 0 0 80 0z" fill="#3ddc4a"/><path d="M-32 0a32 32 0 0 0 64 0z" fill="#ff4d6a"/><circle cx="-10" cy="10" r="3" fill="#1d1f26"/><circle cx="8" cy="14" r="3" fill="#1d1f26"/></g>`,
  fire: () => `<path d="M0-100c30 40 70 62 70 112 0 44-32 74-70 74s-70-30-70-74c0-34 20-48 30-74 8 24 20 30 26 30-8-30 0-50 14-68z" fill="#ff8a1f"/><path d="M0-40c18 26 40 40 40 70 0 26-18 44-40 44s-40-18-40-44c0-18 10-30 18-44 6 14 12 18 16 18-4-18 0-30 6-44z" fill="#ffd36b"/><path d="M0 10c8 14 18 20 18 34 0 12-8 20-18 20s-18-8-18-20c0-10 8-18 18-34z" fill="#fff6d6"/>`,
  gems: () => `<path d="M-70-30l30-40h80l30 40-70 90z" fill="#7ae7ff"/><path d="M-70-30h140L0 60z" fill="#3db8ff"/><path d="M-40-70l12 40h56l12-40M-28-30L0 60l28-90" fill="none" stroke="#fff" stroke-width="3" opacity=".75"/><path d="M-70-30l30-40h20l-8 40z" fill="#fff" opacity=".45"/>
    <g transform="translate(-86 54) scale(.4)"><path d="M-70-30l30-40h80l30 40-70 90z" fill="#ff5fa8"/></g><g transform="translate(88 50) scale(.34)"><path d="M-70-30l30-40h80l30 40-70 90z" fill="#3ddc97"/></g>`,
  irish: () => `<path d="M-110 70a110 110 0 0 1 220 0" fill="none" stroke="#ff4d4d" stroke-width="12"/><path d="M-96 70a96 96 0 0 1 192 0" fill="none" stroke="#ffb321" stroke-width="12"/><path d="M-82 70a82 82 0 0 1 164 0" fill="none" stroke="#ffe14d" stroke-width="12"/><path d="M-68 70a68 68 0 0 1 136 0" fill="none" stroke="#3ddc4a" stroke-width="12"/><path d="M-54 70a54 54 0 0 1 108 0" fill="none" stroke="#3db8ff" stroke-width="12"/>
    <g transform="translate(0 -30)">${[0, 90, 180, 270].map((r) => `<path d="M0 0c-30-10-36-46-14-50 8-2 14 4 14 10 0-6 6-12 14-10 22 4 16 40-14 50z" fill="#3ddc4a" stroke="#1a7a2a" stroke-width="3" transform="rotate(${r + 45})"/>`).join('')}<path d="M0 0c6 24 2 44-10 60" stroke="#1a7a2a" stroke-width="6" fill="none" stroke-linecap="round"/></g>`,
  spooky: () => `<path d="M-62 10c0-50 28-82 62-82s62 32 62 82c0 22-12 32-22 36v26h-80V46c-10-4-22-14-22-36z" fill="#f2f0e6"/><ellipse cx="-24" cy="4" rx="17" ry="20" fill="#1a0a2a"/><ellipse cx="24" cy="4" rx="17" ry="20" fill="#1a0a2a"/><path d="M0 26l-8 14h16z" fill="#1a0a2a"/><path d="M-22 60v12M-8 60v12M8 60v12M22 60v12" stroke="#1a0a2a" stroke-width="4"/><circle cx="-24" cy="6" r="5" fill="#8cff6b"/><circle cx="24" cy="6" r="5" fill="#8cff6b"/>`,
  space: () => `<circle r="56" fill="#ff8a3d"/><path d="M-56 0a56 56 0 0 0 112 0c-20 14-92 14-112 0z" fill="#000" opacity=".2"/><path d="M-30-40c20 8 40 8 62-6M-50 12c30 10 70 10 100-4" stroke="#ffd36b" stroke-width="6" fill="none" opacity=".6"/><ellipse rx="104" ry="24" fill="none" stroke="#9be7ff" stroke-width="8" transform="rotate(-16)"/><path d="M-100 28a104 24 0 0 0 200-56" fill="none" stroke="#9be7ff" stroke-width="8" transform="rotate(-16)" opacity="0"/>`,
  cash: (p) => `${[60, 40, 20, 0, -20].map((y, i) => `<ellipse cx="${-44 + (i % 2) * 6}" cy="${y}" rx="42" ry="14" fill="url(#${p}gold)" stroke="#7a4a10" stroke-width="3"/>`).join('')}${[60, 40, 20].map((y) => `<ellipse cx="46" cy="${y}" rx="42" ry="14" fill="url(#${p}gold)" stroke="#7a4a10" stroke-width="3"/>`).join('')}
    <g transform="translate(10 -54)"><circle r="40" fill="url(#${p}gold)" stroke="#7a4a10" stroke-width="4"/><circle r="30" fill="none" stroke="#7a4a10" stroke-width="2" stroke-dasharray="4 4"/><text y="14" text-anchor="middle" font-family="Space Grotesk, Inter, sans-serif" font-weight="700" font-size="40" fill="#7a4a10">$</text></g>`,
  joker: (p) => `<text y="40" text-anchor="middle" font-family="Space Grotesk, Inter, sans-serif" font-weight="700" font-size="150" fill="url(#${p}gold)" stroke="#7a0a2a" stroke-width="6" paint-order="stroke" letter-spacing="-10">777</text>`,
  party: (p) => `<path d="M-80 40l-12-90 48 46L0-80l44 76 48-46-12 90z" fill="url(#${p}gold)" stroke="#fff6c4" stroke-width="3" stroke-linejoin="round"/><rect x="-82" y="40" width="164" height="22" rx="6" fill="url(#${p}gold)" stroke="#fff6c4" stroke-width="3"/><circle cy="-8" r="12" fill="#ff3d5a"/><circle cx="-46" cy="14" r="9" fill="#3db8ff"/><circle cx="46" cy="14" r="9" fill="#3ddc97"/>`,
  // Live games
  roulette: () => `<circle r="86" fill="#5a3214"/><circle r="74" fill="#1d1f26"/>${Array.from({ length: 18 }, (_, i) => `<path d="M0 0L${(74 * Math.sin((i * 20) * Math.PI / 180)).toFixed(1)} ${(-74 * Math.cos((i * 20) * Math.PI / 180)).toFixed(1)}A74 74 0 0 1 ${(74 * Math.sin(((i + 1) * 20) * Math.PI / 180)).toFixed(1)} ${(-74 * Math.cos(((i + 1) * 20) * Math.PI / 180)).toFixed(1)}z" fill="${i === 0 ? '#2ed38a' : i % 2 ? '#e0243c' : '#1d1f26'}"/>`).join('')}<circle r="44" fill="#7a4a24"/><circle r="36" fill="#a8743a"/><circle r="8" fill="#ffd36b"/><path d="M0-30v60M-30 0h60" stroke="#ffd36b" stroke-width="5" stroke-linecap="round"/><circle cx="52" cy="-40" r="8" fill="#fff"/>`,
  blackjack: () => `<g transform="rotate(-12 -30 0)"><rect x="-90" y="-70" width="96" height="134" rx="10" fill="#f7f7f4"/><text x="-78" y="-42" font-family="Space Grotesk, Inter, sans-serif" font-weight="700" font-size="28" fill="#17181c">A</text><text x="-42" y="18" text-anchor="middle" font-size="54" fill="#17181c">♠</text></g><g transform="rotate(12 30 0)"><rect x="-6" y="-62" width="96" height="134" rx="10" fill="#f7f7f4"/><text x="6" y="-34" font-family="Space Grotesk, Inter, sans-serif" font-weight="700" font-size="28" fill="#d8364e">K</text><text x="42" y="26" text-anchor="middle" font-size="54" fill="#d8364e">♥</text></g><text y="104" text-anchor="middle" font-family="Space Grotesk, Inter, sans-serif" font-weight="700" font-size="30" fill="#ffd36b">21</text>`,
  baccarat: () => `<g transform="rotate(-10 -46 0)"><rect x="-100" y="-66" width="96" height="134" rx="12" fill="#3f7bff"/><text x="-52" y="22" text-anchor="middle" font-family="Space Grotesk, Inter, sans-serif" font-weight="700" font-size="64" fill="#fff">P</text></g><g transform="rotate(10 46 0)"><rect x="4" y="-66" width="96" height="134" rx="12" fill="#e94a62"/><text x="52" y="22" text-anchor="middle" font-family="Space Grotesk, Inter, sans-serif" font-weight="700" font-size="64" fill="#fff">B</text></g>`,
  dice: () => `${[[-48, -10, -14, '#fff'], [44, 20, 16, '#ffd36b'], [0, -70, 6, '#ff5a6a']].map(([x, y, r, f]) => `<g transform="translate(${x} ${y}) rotate(${r})"><rect x="-36" y="-36" width="72" height="72" rx="14" fill="${f}"/><circle r="7" fill="#1d1f26"/><circle cx="-18" cy="-18" r="7" fill="#1d1f26"/><circle cx="18" cy="18" r="7" fill="#1d1f26"/></g>`).join('')}`,
  wheel: () => `<circle r="88" fill="#ffd36b"/>${Array.from({ length: 16 }, (_, i) => `<path d="M0 0L${(80 * Math.sin((i * 22.5) * Math.PI / 180)).toFixed(1)} ${(-80 * Math.cos((i * 22.5) * Math.PI / 180)).toFixed(1)}A80 80 0 0 1 ${(80 * Math.sin(((i + 1) * 22.5) * Math.PI / 180)).toFixed(1)} ${(-80 * Math.cos(((i + 1) * 22.5) * Math.PI / 180)).toFixed(1)}z" fill="${['#ff3d5a', '#3db8ff', '#3ddc97', '#9b5cff'][i % 4]}"/>`).join('')}<circle r="24" fill="#ffd36b"/><circle r="12" fill="#fff"/><path d="M0-104l-12-22h24z" fill="#fff"/>`,
  show: (p) => `<path d="M-90-110L-20 70h-50zM90-110L20 70h50z" fill="#fff" opacity=".12"/><path d="M0-30l14 30 32 4-24 22 6 32-28-16-28 16 6-32-24-22 32-4z" fill="url(#${p}gold)" stroke="#fff6c4" stroke-width="3" stroke-linejoin="round"/><ellipse cy="84" rx="96" ry="16" fill="#ff3d8b"/><ellipse cy="80" rx="96" ry="16" fill="#ff7ab8"/>`,
};

function titleLines(name) {
  const main = name.split(' - ')[0].replace(/\s*Megaways$/i, '');
  const words = main.toUpperCase().split(/\s+/);
  const lines = [];
  for (const w of words) {
    const last = lines[lines.length - 1];
    if (last && (last + ' ' + w).length <= 11) lines[lines.length - 1] = last + ' ' + w;
    else lines.push(w);
  }
  return lines.slice(0, 4);
}

const svgEsc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function casinoArt(g) {
  const t = CASINO_THEMES[g.theme] || CASINO_THEMES.party;
  const rnd = seeded(g.id);
  const shift = (rnd() - 0.5) * 36;
  // Ids must be unique per drawing: the same game can show twice on a page (a rail and the hero), and a gradient
  // referenced from a hidden copy would paint nothing.
  const p = 'c' + (++casinoArt.n).toString(36) + '_';
  const [top, bottom] = [hueShift(t.bg[0], shift), hueShift(t.bg[1], shift / 2)];
  const lines = titleLines(g.name);
  const longest = Math.max(...lines.map((l) => l.length));
  // Fit the title into the band under the motif (y 236-384): 270px wide at most, never more than 148px tall.
  const size = Math.max(20, Math.min(48, Math.floor(268 / (longest * 0.64)), Math.floor(148 / (lines.length * 0.98))));
  const lh = size * 0.98;
  const ty = 236 + (148 - lines.length * lh) / 2 + size * 0.8;
  const rays = t.rays ? `<g transform="translate(150 150) rotate(${Math.floor(rnd() * 30)})" opacity=".16">${Array.from({ length: 14 }, (_, i) => `<path d="M0 0L-22 -260L22 -260z" fill="${t.glow}" transform="rotate(${i * (360 / 14)})"/>`).join('')}</g>` : '';
  const sparkles = Array.from({ length: 7 }, () => {
    const x = 20 + rnd() * 260, y = 24 + rnd() * 210, s = 4 + rnd() * 7;
    return `<path d="M${x.toFixed(0)} ${(y - s).toFixed(1)}q${(s * 0.2).toFixed(1)} ${(s * 0.8).toFixed(1)} ${s.toFixed(1)} ${s.toFixed(1)}q${(-s * 0.8).toFixed(1)} ${(s * 0.2).toFixed(1)} ${(-s).toFixed(1)} ${s.toFixed(1)}q${(-s * 0.2).toFixed(1)} ${(-s * 0.8).toFixed(1)} ${(-s).toFixed(1)} ${(-s).toFixed(1)}q${(s * 0.8).toFixed(1)} ${(-s * 0.2).toFixed(1)} ${s.toFixed(1)} ${(-s).toFixed(1)}z" fill="#fff" opacity="${(0.4 + rnd() * 0.5).toFixed(2)}"/>`;
  }).join('');
  const tilt = ((rnd() - 0.5) * 10).toFixed(1);
  const motif = (MOTIFS[g.theme] || MOTIFS.party)(p, t, rnd);
  const text = lines.map((l, i) => `<tspan x="150" y="${(ty + i * lh).toFixed(1)}">${svgEsc(l)}</tspan>`).join('');
  return `<svg class="gart" viewBox="0 0 300 400" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><defs>
    <linearGradient id="${p}bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient>
    <radialGradient id="${p}glow" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="${t.glow}" stop-opacity=".55"/><stop offset="1" stop-color="${t.glow}" stop-opacity="0"/></radialGradient>
    <linearGradient id="${p}gold" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff3b0"/><stop offset=".5" stop-color="#ffc83d"/><stop offset="1" stop-color="#d08a12"/></linearGradient>
    <linearGradient id="${p}ink" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${t.ink[0]}"/><stop offset="1" stop-color="${t.ink[1]}"/></linearGradient>
    <linearGradient id="${p}fade" x1="0" y1="0" x2="0" y2="1"><stop offset=".45" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".55"/></linearGradient></defs>
    <rect width="300" height="400" fill="url(#${p}bg)"/>${rays}<circle cx="150" cy="150" r="150" fill="url(#${p}glow)"/>${sparkles}
    <g transform="translate(150 ${g.kind === 'live' ? 150 : 140}) rotate(${tilt}) scale(${g.kind === 'live' ? 1.05 : 1})">${motif}</g>
    <rect width="300" height="400" fill="url(#${p}fade)"/>
    <text text-anchor="middle" font-family="Space Grotesk, Inter, sans-serif" font-weight="700" font-size="${size}" letter-spacing="-.5" fill="url(#${p}ink)" stroke="#120818" stroke-width="${(size / 6).toFixed(1)}" stroke-linejoin="round" paint-order="stroke" transform="rotate(${(-tilt / 3).toFixed(1)} 150 310)">${text}</text>
  </svg>`;
}

casinoArt.n = 0;

// ------------------------------------------------------------------ Pages
const CASINO_CATS = {
  slot: [
    { id: 'lobby', label: 'Lobby' }, { id: 'popular', label: 'Popular' }, { id: 'new', label: 'New' },
    { id: 'megaways', label: 'Megaways' }, { id: 'high', label: '1000 & Super Scatter' }, { id: 'hold', label: 'Hold & Spin' }, { id: 'all', label: 'A–Z' },
  ],
  live: [
    { id: 'lobby', label: 'Lobby' }, { id: 'show', label: 'Game shows' }, { id: 'roulette', label: 'Roulette' },
    { id: 'blackjack', label: 'Blackjack' }, { id: 'baccarat', label: 'Baccarat' }, { id: 'dice', label: 'Sic Bo' }, { id: 'all', label: 'A–Z' },
  ],
};
const casinoState = { data: null, at: 0 };
async function casinoCatalog() {
  if (!casinoState.data || Date.now() - casinoState.at > 5 * 60_000) {
    casinoState.data = await api('/api/casino/games');
    casinoState.at = Date.now();
  }
  return casinoState.data;
}

const casinoPath = (g) => `#/${g.kind === 'live' ? 'live' : 'slots'}/${encodeURIComponent(g.id)}`;
// Until a provider is connected the cards are muted, labelled "Coming soon" and can't be opened.
function casinoCard(g) {
  const art = g.thumbnail ? `<img class="gart" src="${esc(g.thumbnail)}" alt="" loading="lazy" referrerpolicy="no-referrer" />` : casinoArt(g);
  const meta = `<span class="ccard-meta"><b>${esc(g.name)}</b><span>${esc(g.provider)}</span></span>`;
  if (!casinoState.data?.connected) {
    return `<div class="gcard ccard soon" title="${esc(g.name)}: coming soon" aria-disabled="true">${art}<span class="ccard-soon">Coming soon</span>${meta}</div>`;
  }
  const badge = g.kind === 'live' ? '<span class="gcard-badge live"><i></i>Live</span>' : g.isNew ? '<span class="gcard-badge new">New</span>' : '';
  return `<a class="gcard ccard" href="${casinoPath(g)}" title="${esc(g.name)}">${art}${badge}${meta}</a>`;
}

function casinoNotice(data) {
  if (data.connected) return '';
  const admin = state.me?.isAdmin;
  return `<div class="casino-notice"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/></svg>
    <div><b>Coming soon.</b> Slots and live games are in the works. Here's a preview of the lineup; the games open once FeatureSpins connects its licensed game provider.${admin ? ` <span class="muted">Admin: set the CASINO_* settings in .env (README, "Slots and live games").</span>` : ''}</div></div>`;
}

const viewSlots = (v, sub) => viewCasino(v, 'slot', sub);
const viewLive = (v, sub) => viewCasino(v, 'live', sub);

async function viewCasino(v, kind, sub) {
  v.innerHTML = '<div class="casino"><p class="muted">Loading…</p></div>';
  const data = await casinoCatalog();
  if (sub) return viewCasinoGame(v, data, decodeURIComponent(sub));
  const q = new URLSearchParams(location.hash.split('?')[1] || '').get('q') || '';
  const games = data.games.filter((g) => g.kind === kind);
  const isLive = kind === 'live';
  const cats = CASINO_CATS[kind];
  const heroGames = games.filter((g) => g.popular).slice(0, 3);
  v.innerHTML = `<div class="casino">
    <section class="casino-hero ${isLive ? 'live' : ''}">
      <div class="casino-hero-text">
        <span class="hero-kicker">${isLive ? 'Live casino' : 'Casino'}</span>
        <h1>${isLive ? 'Live games' : 'Slots'}</h1>
        <p>${isLive ? 'Real dealers and game shows, streamed live. Roulette, blackjack, baccarat and the big wheels.' : 'The biggest video slots: tumbles, multipliers, Megaways and bonus buys.'}</p>
        <div class="casino-stats"><span><b class="num">${games.length}</b> ${isLive ? 'tables' : 'games'}</span><span><b>${esc([...new Set(games.map((g) => g.provider))].join(', '))}</b></span></div>
      </div>
      <div class="casino-hero-cards">${heroGames.map(casinoCard).join('')}</div>
    </section>
    ${casinoNotice(data)}
    <div class="lobby-bar casino-bar">
      <div class="cat-tabs" id="casino-tabs">${cats.map((c, i) => `<button class="${i ? '' : 'on'}" data-cat="${c.id}">${c.label}</button>`).join('')}</div>
      <label class="casino-search"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg><input id="casino-q" placeholder="Search ${isLive ? 'live games' : 'slots'}" value="${esc(q)}" aria-label="Search" /></label>
    </div>
    <div id="casino-games"></div>
  </div>`;

  const box = $('#casino-games');
  const PAGE = 48;
  const rail = (title, list, more) => list.length ? `<section class="rail-sec"><div class="rail-head"><h2>${title}</h2>${more ? `<button class="rail-more" data-goto="${more}">See all</button>` : ''}<button class="rail-nav" data-dir="-1" aria-label="Scroll back">${CHEV('M15 6l-6 6 6 6')}</button><button class="rail-nav" data-dir="1" aria-label="Scroll on">${CHEV('M9 6l6 6-6 6')}</button></div>
    <div class="rail">${list.map(casinoCard).join('')}</div></section>` : '';
  const grid = (title, list) => {
    let shown = Math.min(PAGE, list.length);
    box.innerHTML = `<section class="rail-sec"><div class="rail-head"><h2>${title} <span class="muted count">${list.length}</span></h2></div>
      ${list.length ? `<div class="gcard-grid" id="casino-grid">${list.slice(0, shown).map(casinoCard).join('')}</div>` : '<p class="muted">No games match that search.</p>'}
      <div class="casino-more"${shown < list.length ? '' : ' hidden'}><span class="muted" id="casino-shown">Showing ${shown} of ${list.length}</span><button class="hero-btn ghost" id="casino-load">Load more</button></div></section>`;
    $('#casino-load')?.addEventListener('click', () => {
      const next = list.slice(shown, shown + PAGE);
      $('#casino-grid').insertAdjacentHTML('beforeend', next.map(casinoCard).join(''));
      shown += next.length;
      $('#casino-shown').textContent = `Showing ${shown} of ${list.length}`;
      if (shown >= list.length) $('.casino-more').hidden = true;
    });
  };
  const byName = (a, b) => a.name.localeCompare(b.name);
  const filter = (cat) => {
    if (cat === 'popular') return games.filter((g) => g.popular);
    if (cat === 'new') return games.filter((g) => g.isNew);
    if (cat === 'all') return [...games].sort(byName);
    return isLive ? games.filter((g) => g.type === cat) : games.filter((g) => g.tags?.includes(cat));
  };
  const show = (cat) => {
    const term = $('#casino-q').value.trim().toLowerCase();
    if (term) {
      const hits = data.games.filter((g) => g.name.toLowerCase().includes(term)).sort((a, b) => (a.kind === kind ? 0 : 1) - (b.kind === kind ? 0 : 1) || byName(a, b));
      return grid(`Results for “${esc(term)}”`, hits);
    }
    if (cat !== 'lobby') return grid(cats.find((c) => c.id === cat).label, filter(cat));
    const sections = isLive
      ? [['Popular tables', filter('popular'), 'popular'], ['Game shows', filter('show'), 'show'], ['Roulette', filter('roulette'), 'roulette'], ['Blackjack', filter('blackjack'), 'blackjack'], ['Baccarat & more', [...filter('baccarat'), ...filter('dice')], 'baccarat']]
      : [['Popular right now', filter('popular'), 'popular'], ['New releases', filter('new'), 'new'], ['Fishing', games.filter((g) => /bass|fish/i.test(g.name)).slice(0, 18)], ['Megaways', filter('megaways').slice(0, 18), 'megaways'], ['Max win editions', filter('high'), 'high'], ['Ancient gods', games.filter((g) => ['olympus', 'egypt', 'norse', 'aztec'].includes(g.theme)).slice(0, 18)]];
    box.innerHTML = sections.map(([t, l, more]) => rail(t, l, more)).join('') + `<div class="casino-all"><button class="hero-btn ghost" data-goto="all">Browse all ${games.length} ${isLive ? 'live games' : 'slots'}</button></div>`;
    box.querySelectorAll('.rail-nav').forEach((b) => b.addEventListener('click', () => {
      const r = b.closest('.rail-sec').querySelector('.rail');
      r.scrollBy({ left: Number(b.dataset.dir) * r.clientWidth * 0.8, behavior: 'smooth' });
    }));
  };
  const select = (cat) => { v.querySelectorAll('#casino-tabs [data-cat]').forEach((x) => x.classList.toggle('on', x.dataset.cat === cat)); show(cat); };
  v.querySelectorAll('#casino-tabs [data-cat]').forEach((b) => b.addEventListener('click', () => { $('#casino-q').value = ''; select(b.dataset.cat); }));
  box.addEventListener('click', (e) => { const b = e.target.closest('[data-goto]'); if (b) { select(b.dataset.goto); v.querySelector('.casino-bar').scrollIntoView({ behavior: 'smooth' }); } });
  let deb;
  $('#casino-q').addEventListener('input', () => { clearTimeout(deb); deb = setTimeout(() => show(v.querySelector('#casino-tabs .on')?.dataset.cat || 'lobby'), 120); });
  show('lobby');
}

async function viewCasinoGame(v, data, id) {
  const g = data.games.find((x) => x.id === id);
  if (!g) { location.hash = '#/slots'; return; }
  const back = g.kind === 'live' ? ['#/live', 'Live games'] : ['#/slots', 'Slots'];
  const similar = data.games.filter((x) => x.id !== g.id && x.kind === g.kind && (x.theme === g.theme || x.type === g.type)).slice(0, 12);
  v.innerHTML = `<div class="casino">
    <div class="cgame-head"><a class="cgame-back" href="${back[0]}">${CHEV('M15 6l-6 6 6 6')}${back[1]}</a><h1>${esc(g.name)}</h1><span class="muted">${esc(g.provider)}</span>
      <button class="rail-nav cgame-full" id="cgame-full" aria-label="Full screen" title="Full screen" hidden><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg></button></div>
    <div class="cgame-stage" id="cgame-stage"><div class="cgame-backdrop">${g.thumbnail ? `<img src="${esc(g.thumbnail)}" alt="" />` : casinoArt(g)}</div>
      <div class="cgame-cover"><div class="cgame-thumb">${g.thumbnail ? `<img class="gart" src="${esc(g.thumbnail)}" alt="" />` : casinoArt(g)}</div><div class="cgame-msg" id="cgame-msg"></div></div></div>
    ${similar.length ? `<section class="rail-sec"><div class="rail-head"><h2>More like this</h2></div><div class="rail">${similar.map(casinoCard).join('')}</div></section>` : ''}
  </div>`;
  const msg = $('#cgame-msg');
  if (!data.connected) {
    msg.innerHTML = `<b>Coming soon</b><span>${esc(g.name)} opens for real play once FeatureSpins connects its licensed game provider.</span><a class="hero-btn ghost" href="${back[0]}">Back to ${back[1].toLowerCase()}</a>`;
    return;
  }
  if (!state.me) {
    msg.innerHTML = `<b>Log in to play</b><span>Bets use your Coins balance.</span><div class="hero-btns"><a class="hero-btn" href="#/login">Log in</a><a class="hero-btn ghost" href="#/signup">Sign up</a></div>`;
    return;
  }
  msg.innerHTML = `<button class="hero-btn" id="cgame-play">Play for real</button><span>Bets use your Coins balance${state.me.bonus ? ' (bonus rules apply)' : ''}.</span>`;
  $('#cgame-play').addEventListener('click', guard(async () => {
    $('#cgame-play').disabled = true;
    try {
      const r = await api('/api/casino/launch', { method: 'POST', body: { gameId: g.id, kind: g.kind } });
      const stage = $('#cgame-stage');
      stage.innerHTML = '';
      const f = document.createElement('iframe');
      f.src = r.url;
      f.title = g.name;
      f.allow = 'autoplay; fullscreen';
      f.referrerPolicy = 'no-referrer';
      stage.append(f);
      stage.classList.add('playing');
      const full = $('#cgame-full');
      full.hidden = false;
      full.onclick = () => stage.requestFullscreen?.();
      // The game moves money through the wallet callback; keep the top-bar balance fresh while it's open.
      const t = setInterval(() => { if (!document.body.contains(stage)) return clearInterval(t); refreshMe(); }, 8000);
    } finally { const b = $('#cgame-play'); if (b) b.disabled = false; }
  }));
}
