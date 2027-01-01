// The Pokedex look's icons, as SVG and HTML strings: type colours and split type lozenges, a gym
// badge for each type, the contest ribbons (five categories and the Grand Festival), and a weather
// icon for each weather in travel.js. No screen code, so any view (and the tests) can use them.
import { esc } from './ui.js';
import { PK_ICONS } from './pk-icons.js';

// Type colours: [background, text]. Dark enough for white text, except Electric and Ice (dark text).
export const TYPE = {
  Normal: ['#6b6b5a', '#fff'], Fire: ['#c2410c', '#fff'], Water: ['#2563b8', '#fff'], Electric: ['#f2c418', '#1a1d22'],
  Grass: ['#2f7d3a', '#fff'], Ice: ['#74cdd2', '#1a1d22'], Fighting: ['#b0302a', '#fff'], Poison: ['#8b3fa8', '#fff'],
  Ground: ['#8a6a2a', '#fff'], Flying: ['#5a67b8', '#fff'], Psychic: ['#c8336b', '#fff'], Bug: ['#6a7d12', '#fff'],
  Rock: ['#7a6a30', '#fff'], Ghost: ['#5b4a8c', '#fff'], Dragon: ['#4a3ec0', '#fff'], Dark: ['#3d3530', '#fff'],
  Steel: ['#66727f', '#fff'], Fairy: ['#c2407e', '#fff'],
};
const look = t => TYPE[t] || ['#6b7178', '#fff'];

/** A type lozenge: one half per type, each in its own colour. types: ['Fairy', 'Steel'] or 'Fairy/Steel'. */
export function typeLoz(types, { big = false, title = '' } = {}) {
  const list = (Array.isArray(types) ? types : String(types || '').split(/[\/·,]/)).map(s => String(s).trim()).filter(Boolean);
  if (!list.length) return '';
  return `<span class="tl${big ? ' big' : ''}"${title ? ` title="${esc(title)}"` : ''}>${list.map(t => { const [bg, ink] = look(t); return `<span style="background:${bg};color:${ink}">${esc(t)}</span>`; }).join('')}</span>`;
}
/** A marker's background: one colour, or split down the middle for a dual type. */
export function typeFill(types) {
  const [a, b] = (Array.isArray(types) ? types : String(types || '').split(/[\/·,]/)).map(s => String(s).trim()).filter(Boolean);
  if (!a) return '#6b7380';
  return b ? `linear-gradient(90deg, ${look(a)[0]} 50%, ${look(b)[0]} 50%)` : look(a)[0];
}

// Badge glyphs on a 24 box: [path, 'f' fill | 's' stroke | 'fe' fill, even-odd]
const GLYPH = {
  Normal: ['M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 1 0 0-17zM12 8a4 4 0 1 1 0 8a4 4 0 1 1 0-8z', 'f'],
  Fire: ['M12 2c1.2 4.2 6.5 6.4 6.5 12.2a6.5 6.5 0 0 1-13 0c0-3.2 1.9-5.4 3.3-6.6c0 2.2 1 3.4 2.3 3.6c-.4-4 .1-6.6.9-9.2z', 'f'],
  Water: ['M12 2.5c4.2 5.8 7 9.2 7 12.8a7 7 0 0 1-14 0c0-3.6 2.8-7 7-12.8z', 'f'],
  Electric: ['M13.5 2L4.5 13.5h6L9.5 22l9-12h-6z', 'f'],
  Grass: ['M4 20C4 10 10 4 20.5 3.5C20.5 14 14 20 4 20zM4 20l8.5-8.5', 'f'],
  Ice: ['M12 2.5v19M3.8 7.2l16.4 9.6M3.8 16.8l16.4-9.6M9.5 3.8L12 6.2l2.5-2.4M9.5 20.2L12 17.8l2.5 2.4', 's'],
  Fighting: ['M7 11.5V8.5a1.6 1.6 0 0 1 3.2 0v2.5M10.2 10.5V7.3a1.6 1.6 0 0 1 3.2 0v3.2M13.4 10.5V8a1.6 1.6 0 0 1 3.2 0v2.8M16.6 11a1.6 1.6 0 0 1 3.2 0v2.6a6.6 6.6 0 0 1-6.6 6.6h-.6A6.6 6.6 0 0 1 6 13.6V12.4c0-1 .8-1.6 1.6-1.4l3.4.9', 's'],
  Poison: ['M4.5 15a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0-9 0zM12.5 7.5a3.3 3.3 0 1 0 6.6 0a3.3 3.3 0 1 0-6.6 0zM15 17.6a2.3 2.3 0 1 0 4.6 0a2.3 2.3 0 1 0-4.6 0z', 'f'],
  Ground: ['M1.5 19.5l6.5-10l4.2 5.6l3.3-4.4l7 8.8z', 'f'],
  Flying: ['M2.5 16.5c4.5.3 7.6-1.8 9.6-5.7c1.9-3.6 5-5.9 9.4-6.8c-.9 6.8-4.3 11.6-9.6 13.6c-3.4 1.2-6.6.6-9.4-1.1z', 'f'],
  Psychic: ['M2 12s4-6.5 10-6.5S22 12 22 12s-4 6.5-10 6.5S2 12 2 12zM9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0z', 's'],
  Bug: ['M8 10.5a4 4 0 0 1 8 0v4.5a4 4 0 0 1-8 0zM12 7v12M9.5 6.5L7.5 3.5M14.5 6.5l2-3M8 12H4.5M16 12h3.5M8 16l-3 2M16 16l3 2', 's'],
  Rock: ['M3.5 16.5l3-9.5l7.5-3.5l6.5 6.5l-2 9.5H8.5z', 'f'],
  Ghost: ['M5 20.5V11a7 7 0 0 1 14 0v9.5l-2.4-1.9l-2.3 1.9l-2.3-1.9l-2.3 1.9l-2.3-1.9zM8.3 11a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0-3.2 0zM12.5 11a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0-3.2 0z', 'fe'],
  Dragon: ['M5.5 3c.4 8 2.4 13.2 6.5 18.5C16.1 16.2 18.1 11 18.5 3c-2 3-4.2 4.8-6.5 4.8S7.5 6 5.5 3z', 'f'],
  Dark: ['M15.5 2.5a9.5 9.5 0 1 0 6 15.6a7.6 7.6 0 0 1-6-15.6z', 'f'],
  Steel: ['M12 2l8.7 5v10L12 22l-8.7-5V7zM8.5 12a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0-7 0z', 'fe'],
  Fairy: ['M12 2l2.3 7.7L22 12l-7.7 2.3L12 22l-2.3-7.7L2 12l7.7-2.3z', 'f'],
};
const PLATE = 'M19 3h18l16 16v18L37 53H19L3 37V19z';
/** A gym badge for a type: an octagon in the type's colour with its symbol; grey and dashed if not earned. */
export function badgeSvg(type, earned = true, { size = 56, label = '' } = {}) {
  const [d, mode] = GLYPH[type] || ['', 'f']; const [bg, ink] = look(type);
  const g = earned ? ink : '#9aa19a';
  return `<svg class="badge-svg" width="${size}" height="${size}" viewBox="0 0 56 56" role="img" aria-label="${esc(label || `${type} badge${earned ? '' : ', not yet earned'}`)}">
    <path d="${PLATE}" fill="${earned ? bg : 'var(--slot, #e2e5df)'}" stroke="var(--bezel, #23262d)" stroke-width="3" stroke-linejoin="round" ${earned ? '' : 'stroke-dasharray="4 3"'}/>
    <circle cx="28" cy="28" r="19" fill="none" stroke="${earned ? 'rgba(255,255,255,.55)' : '#c9cec6'}" stroke-width="1.5"/>
    <g transform="translate(14 14) scale(1.1667)"><path d="${d}" fill="${mode === 's' ? 'none' : g}" fill-rule="${mode === 'fe' ? 'evenodd' : 'nonzero'}" stroke="${mode === 's' ? g : 'none'}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></g></svg>`;
}

// Contest ribbons: [colour, glyph ink, glyph, 'f' | 's']
export const RIBBON = {
  Cool: ['#c8102e', '#fff', 'M13.5 2L4.5 13.5h6L9.5 22l9-12h-6z', 'f'],
  Beauty: ['#2563b8', '#fff', 'M12 2l2.3 7.7L22 12l-7.7 2.3L12 22l-2.3-7.7L2 12l7.7-2.3z', 'f'],
  Cute: ['#e47aa9', '#1a1d22', 'M12 20.5S3 15 3 9a4.5 4.5 0 0 1 9-1a4.5 4.5 0 0 1 9 1c0 6-9 11.5-9 11.5z', 'f'],
  Clever: ['#2f7d3a', '#fff', 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z', 's'],
  Tough: ['#e0a21b', '#1a1d22', 'M1.5 19.5l6.5-10l4.2 5.6l3.3-4.4l7 8.8z', 'f'],
  'Grand Festival': ['#5b3fa8', '#f3c623', 'M12 2l2.9 6.1l6.6.8l-4.9 4.6l1.3 6.5L12 16.8L6.1 20l1.3-6.5L2.5 8.9l6.6-.8z', 'f'],
};
export const RIBBON_KINDS = ['Cool', 'Beauty', 'Cute', 'Clever', 'Tough'];
const rosette = (n, R, r) => { let s = ''; for (let i = 0; i < n; i++) { const a0 = i * 2 * Math.PI / n, a1 = (i + .5) * 2 * Math.PI / n, a2 = (i + 1) * 2 * Math.PI / n;
  const p = (a, rr) => (30 + rr * Math.sin(a)).toFixed(1) + ' ' + (26 - rr * Math.cos(a)).toFixed(1);
  s += (i ? 'L' : 'M') + p(a0, r) + 'Q' + p(a1, R * 1.18) + ' ' + p(a2, r); } return s + 'z'; };
const ROSE = rosette(12, 22, 18);
const PETAL_C = ['#c8102e', '#2563b8', '#e47aa9', '#2f7d3a', '#e0a21b'];
const petals = earned => Array.from({ length: 10 }, (_, i) => { const a = i * Math.PI / 5;
  const p = (b, rr) => (30 + rr * Math.sin(b)).toFixed(1) + ' ' + (26 - rr * Math.cos(b)).toFixed(1);
  return `<path d="M${p(a - .36, 11)}Q${p(a - .34, 23.5)} ${p(a, 25.5)}Q${p(a + .34, 23.5)} ${p(a + .36, 11)}z" fill="${earned ? PETAL_C[i % 5] : 'var(--slot, #e2e5df)'}" stroke="var(--bezel, #23262d)" stroke-width="1.5" stroke-linejoin="round"${earned ? '' : ' stroke-dasharray="4 3"'}/>`; }).join('');
/** A contest ribbon. kind: one of RIBBON_KINDS, 'Grand Festival', or '' for a ribbon with no category
 *  (a plain rosette in `colour`). earned false: an empty, dashed slot. */
export function ribbonSvg(kind, earned = true, { colour = '#8a6a2a', label = '', size = 1 } = {}) {
  const fest = kind === 'Grand Festival';
  const [bg, ink, d, mode] = RIBBON[kind] || [colour, '#fff', '', 'f'];
  const dash = earned ? '' : ' stroke-dasharray="4 3"';
  const fill = earned ? bg : 'var(--slot, #e2e5df)', tail = fest ? (earned ? '#5b3fa8' : '#d3d7d0') : earned ? bg : '#d3d7d0';
  const glyph = earned ? (fest ? '#f3c623' : ink === '#fff' ? bg : '#1a1d22') : '#9aa19a';
  const w = Math.round((fest ? 58 : 42) * size), h = Math.round((fest ? 77 : 56) * size);
  return `<svg class="ribbon-svg" width="${w}" height="${h}" viewBox="0 0 60 80" role="img" aria-label="${esc(label || `${kind || 'Contest'} ribbon${earned ? '' : ', not yet won'}`)}">
    <path d="M21 38L13 76l8.5-4.5L26 78l4-38z" fill="${tail}" stroke="var(--bezel, #23262d)" stroke-width="2" stroke-linejoin="round"${dash}/>
    <path d="M39 38l8 38l-8.5-4.5L34 78l-4-38z" fill="${tail}" stroke="var(--bezel, #23262d)" stroke-width="2" stroke-linejoin="round"${dash}/>
    ${fest ? `<path d="M26 40l-2 40l6-5l6 5l-2-40z" fill="${earned ? '#f3c623' : '#d3d7d0'}" stroke="var(--bezel, #23262d)" stroke-width="2" stroke-linejoin="round"${dash}/>${petals(earned)}`
    : `<path d="${ROSE}" fill="${fill}" stroke="var(--bezel, #23262d)" stroke-width="2" stroke-linejoin="round"${dash}/>`}
    <circle cx="30" cy="26" r="12.5" fill="${fest && earned ? '#23262d' : earned ? 'rgba(255,255,255,.92)' : '#f6f7f3'}" stroke="var(--bezel, #23262d)" stroke-width="1.5"/>
    ${fest && earned ? '<circle cx="30" cy="26" r="15.5" fill="none" stroke="#f3c623" stroke-width="2"/>' : ''}
    ${d ? `<g transform="translate(20 16) scale(.8333)"><path d="${d}" fill="${mode === 's' ? 'none' : glyph}" stroke="${mode === 's' ? glyph : 'none'}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></g>` : ''}</svg>`;
}

// Weather icons on a 24 box, one per weather key in travel.js: [short label, stroke path, fill path]
const CLOUD = 'M7 17h10.5a4 4 0 0 0 .4-8a5.5 5.5 0 0 0-10.6-1.4A4.6 4.6 0 0 0 7 17z';
const SUN = 'M12 8.2a3.8 3.8 0 1 0 0 7.6a3.8 3.8 0 1 0 0-7.6zM12 2.5v2.3M12 19.2v2.3M2.5 12h2.3M19.2 12h2.3M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6';
export const WX = {
  clear: ['Clear', SUN, ''],
  hot: ['Hot', SUN, 'M12 8.2a3.8 3.8 0 1 0 0 7.6a3.8 3.8 0 1 0 0-7.6z'],
  cloudy: ['Overcast', 'M6 19h11.5a4.2 4.2 0 0 0 .4-8.4a5.8 5.8 0 0 0-11.2-1.5A5 5 0 0 0 6 19z', ''],
  fog: ['Fog', 'M7 11h10.5a3.5 3.5 0 0 0 .3-7a5 5 0 0 0-9.6-1.1A4 4 0 0 0 7 11zM3.5 14.5h17M5.5 18h13M8 21.5h8', ''],
  windy: ['Windy', 'M3 9h10.5a2.8 2.8 0 1 0-2.8-2.8M3 13.5h15a3 3 0 1 1-3 3M3 18h7', ''],
  gale: ['Gale', 'M2.5 7.5h11a2.6 2.6 0 1 0-2.6-2.6M2.5 11.5h16.5a2.8 2.8 0 1 1-2.8 2.8M2.5 15.5h9M5 19.5h11a2.4 2.4 0 1 1-2.4 2.4', ''],
  showers: ['Showers', 'M15.5 3.5v1.6M20 8h1.6M18.6 4.9l1.1-1.1M13.2 7.3a3 3 0 0 1 5.3 2.2M5.5 16h9.5a3.5 3.5 0 0 0 .3-7a4.8 4.8 0 0 0-9.3-1.2A4 4 0 0 0 5.5 16zM8 19l-.8 2.2M12.5 19l-.8 2.2', ''],
  rain: ['Rain', CLOUD + 'M8.5 19.5l-1 2.5M12.5 19.5l-1 2.5M16.5 19.5l-1 2.5', ''],
  thunderstorm: ['Storm', 'M7 13.5h10.5a3.6 3.6 0 0 0 .4-7.2a5 5 0 0 0-9.6-1.3A4.2 4.2 0 0 0 7 13.5z', 'M13.6 12.5l-4.6 6.3h3.3l-1.3 4.7l5.6-7h-3.3l1.8-4z'],
  cyclone: ['Cyclone', 'M12 12m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0M14 12a5 5 0 0 0-8.5-3.5M10 12a5 5 0 0 0 8.5 3.5M5 14.5A8 8 0 0 0 19 18M19 9.5A8 8 0 0 0 5 6', ''],
  snow: ['Snow', CLOUD + 'M8.5 20.3h.01M12.5 21.3h.01M16.5 20.3h.01', ''],
  'heavy-snow': ['Heavy snow', 'M12 2.5v19M3.8 7.2l16.4 9.6M3.8 16.8l16.4-9.6M9.5 3.8L12 6.2l2.5-2.4M9.5 20.2L12 17.8l2.5 2.4', ''],
  hail: ['Hail', CLOUD, 'M8.4 20.4a1.4 1.4 0 1 0 .01 0zM12.4 21.4a1.4 1.4 0 1 0 .01 0zM16.4 20.4a1.4 1.4 0 1 0 .01 0z'],
  'heat-wave': ['Heat wave', 'M12 3c1 3.4 5.2 5.2 5.2 10a5.2 5.2 0 0 1-10.4 0c0-2.6 1.5-4.4 2.7-5.3c0 1.8.8 2.8 1.9 3c-.3-3.3.1-5.4.6-7.7z', ''],
  'dust-storm': ['Dust storm', 'M3 8h12a2.5 2.5 0 1 0-2.5-2.5M3 12.5h15.5M3 17h9a2.5 2.5 0 1 1-2.5 2.5M18 16.5h.01M20.5 9h.01M16 20.5h.01', ''],
  ash: ['Ash fall', 'M3 21l5.5-9h7L21 21zM8.5 12l1.5-2.5h4L15.5 12M10 6.5h.01M13 4h.01M15.5 6.5h.01', ''],
  calm: ['None', 'M3.5 16.5l3-9.5l7.5-3.5l6.5 6.5l-2 9.5H8.5z', ''],
};
/** A weather icon as an SVG group drawn at (x, y) with its centre there, or a standalone SVG. */
export function weatherPaths(key, colour = 'currentColor') {
  const [, d, fd] = WX[key] || WX.calm;
  return `<path d="${d}" fill="none" stroke="${colour}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>${fd ? `<path d="${fd}" fill="${colour}"/>` : ''}`;
}
export const weatherSvg = (key, size = 22) => `<svg class="wx" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true">${weatherPaths(key)}</svg>`;

// Small line icons on a 24 box, drawn in the text colour: buttons and labels
const UI_ICONS = {
  pencil: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
  box: '<path d="M3 7.5 12 3l9 4.5v9L12 21l-9-4.5z"/><path d="M3 7.5 12 12l9-4.5M12 12v9"/>',
  sword: '<path d="M14.5 3.5H20.5V9.5L10 20l-6-6z"/><path d="M6.5 13.5l4 4M3.5 20.5l3-3"/>',
  hourglass: '<path d="M6 3h12M6 21h12"/><path d="M7 3c0 5 10 5 10 9s-10 4-10 9M17 3c0 5-10 5-10 9s10 4 10 9"/>',
  heart: '<path d="M12 20s-7.5-4.6-7.5-10.2A4.2 4.2 0 0 1 12 7.2a4.2 4.2 0 0 1 7.5 2.6C19.5 15.4 12 20 12 20z"/>',
  chat: '<path d="M4 5.5h16v10H10l-4.5 4v-4H4z"/><path d="M8 9.5h8M8 12.5h5"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>',
};
export const uiIcon = (name, size = 16) => `<svg class="ui-icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${UI_ICONS[name] || ''}</svg>`;

// Move categories, coloured as in the games: Physical a burst, Special rings, Status a half-filled circle
const CATEGORY = {
  physical: ['Physical', '#e0582b', '<path fill="#e0582b" d="M12 1.5l2.4 5.6 5.9-1.7-2.9 5.4 5 3.4-6 .9.4 6.1L12 17l-4.8 3.7.4-6.1-6-.9 5-3.4-2.9-5.4 5.9 1.7z"/>'],
  special: ['Special', '#4a74d0', '<circle cx="12" cy="12" r="9.5" fill="none" stroke="#4a74d0" stroke-width="2.2"/><circle cx="12" cy="12" r="5" fill="none" stroke="#4a74d0" stroke-width="2.2"/><circle cx="12" cy="12" r="1.6" fill="#4a74d0"/>'],
  status: ['Status', '#8a8f99', '<circle cx="12" cy="12" r="9.5" fill="none" stroke="#8a8f99" stroke-width="2.2"/><path fill="#8a8f99" d="M12 2.5a9.5 9.5 0 0 0 0 19 4.75 4.75 0 0 0 0-9.5 4.75 4.75 0 0 1 0-9.5z"/>'],
};
/** A move category as a coloured icon, its name on hover; '' for an unknown category. */
export function categoryIcon(cat, size = 14) {
  const k = /phys/i.test(cat) ? 'physical' : /spec/i.test(cat) ? 'special' : /status/i.test(cat) ? 'status' : '';
  if (!k) return '';
  const [name, , paths] = CATEGORY[k];
  return `<svg class="cat-icon" width="${size}" height="${size}" viewBox="0 0 24 24" role="img" aria-label="${name}"><title>${name}</title>${paths}</svg>`;
}

/** One of the Pokemon-style icons (tools/make_icons.py draws them). label: read out and shown on
 *  hover; without one the icon is decoration and screen readers skip it. */
export function pkIcon(name, size = 18, label = '') {
  const a = label ? `role="img" aria-label="${esc(label)}"><title>${esc(label)}</title>` : 'aria-hidden="true">';
  return `<svg class="pk-icon" width="${size}" height="${size}" viewBox="0 0 24 24" ${a}${PK_ICONS[name] || ''}</svg>`;
}

// Status conditions as game-style tags: [tag, background, text]
const STATUS_TAG = {
  Asleep: ['SLP', '#6b6b5a', '#fff'], Blinded: ['BLD', '#3d3530', '#fff'], Bound: ['BND', '#8a6a2a', '#fff'],
  Burned: ['BRN', '#c2410c', '#fff'], Confused: ['CNF', '#c8336b', '#fff'], Flinched: ['FLN', '#66727f', '#fff'],
  Frozen: ['FRZ', '#74cdd2', '#1a1d22'], Infatuation: ['INF', '#e47aa9', '#1a1d22'], Paralyzed: ['PAR', '#f2c418', '#1a1d22'],
  Poisoned: ['PSN', '#8b3fa8', '#fff'], 'Poisoned (Badly)': ['TOX', '#5c1f78', '#fff'], Fainted: ['FNT', '#23262d', '#fff'],
};
/** A status pill: its tag in the condition's colour, the full name on hover and for screen readers.
 *  extra: HTML after the tag (a round count, a remove button). */
export function statusPill(s, extra = '') {
  const [tag, bg, ink] = STATUS_TAG[s] || [s, '', ''];
  return `<span class="pill status st-tag" title="${esc(s)}"${bg ? ` style="background:${bg};color:${ink}"` : ''}><span aria-hidden="true">${esc(tag)}</span><span class="sr-only">${esc(s)}</span>${extra}</span>`;
}
