// Drawing and editing a weather hex flower (feature 38; the rules are in travel.js).
//
// flowerSvg(cells, opts) is the flower as an SVG string: one flat-topped hex per weather, with its
// icon. opts.current marks today's hex; opts.from marks yesterday's; opts.editable makes each hex
// a button (data-i).
// flowerEditor(el, cells, onChange) puts an editor in el: pick a weather, then click hexes to paint it.
import { esc } from '../ui.js';
import * as T from '../travel.js';
import { WX, weatherPaths, weatherSvg } from '../icons.js';

const S = 34;                     // hex radius in px
const W = S * 1.5, H = Math.sqrt(3) * S;
const pts = (x, y) => [0, 1, 2, 3, 4, 5].map(k => { const a = Math.PI / 3 * k; return `${(x + S * Math.cos(a)).toFixed(1)},${(y + S * Math.sin(a)).toFixed(1)}`; }).join(' ');

export function flowerSvg(cells, { current = null, from = null, editable = false, size = 1 } = {}) {
  const w = W * 4 + S * 2 + 4, h = H * 5 + 4;
  const ox = w / 2, oy = h / 2;
  const hexes = T.HEX_CELLS.map(c => {
    const x = ox + W * c.q, y = oy + H * (c.r + c.q / 2);
    const k = cells[c.i], info = T.weatherOf(k);
    const cls = ['hex', `w-${k}`, c.i === current ? 'cur' : '', c.i === from && from !== current ? 'from' : '', info.obstacle ? 'obstacle' : ''].filter(Boolean).join(' ');
    return `<g class="${cls}" data-i="${esc(c.i)}" ${editable ? 'role="button" tabindex="0"' : ''} aria-label="${esc(info.label)}${c.i === current ? ' (today)' : ''}">
      <title>${esc(info.label)}${info.battle ? ` (battles: ${esc(info.battle)})` : ''}${c.i === T.CENTER ? ' · centre' : ''}</title>
      <polygon points="${pts(x, y)}"></polygon><g class="wx-ico" transform="translate(${(x - 12).toFixed(1)} ${(y - 21).toFixed(1)})">${weatherPaths(k)}</g>
      <text x="${x.toFixed(1)}" y="${(y + 17).toFixed(1)}" text-anchor="middle">${esc(WX[k]?.[0] || info.label)}</text></g>`;
  }).join('');
  return `<svg class="hexflower ${editable ? 'editable' : ''}" viewBox="0 0 ${w.toFixed(0)} ${h.toFixed(0)}" width="${(w * size).toFixed(0)}" height="${(h * size).toFixed(0)}" role="img" aria-label="Weather hex flower">${hexes}</svg>`;
}

/** The flower's weathers and their share, as a short list. */
export const sharesHtml = cells => `<p class="small muted">${T.flowerShares(cells).map(([k, n]) => `${weatherSvg(k, 16)} ${esc(T.weatherOf(k).label)} ${n}`).join(' · ')} <span>(hexes of ${esc(T.HEX_COUNT)})</span></p>`;
export const movesHtml = () => `<p class="small muted">Each day: 2d6 from yesterday's hex (${esc(T.MOVES_TEXT)}). Off the edge, it stays. Harsher weather goes at the top, milder at the bottom.</p>`;

/**
 * An editor: a weather picker and the flower; clicking a hex paints it. onChange(cells) after each
 * change. Returns { get() } for the current cells.
 */
export function flowerEditor(el, cells, onChange = () => {}) {
  let cur = [...cells];
  let paint = 'clear';
  // the flower beside a palette: one chip per weather, with how many hexes it has; the chip picked
  // is the paint
  const draw = () => {
    const n = k => cur.filter(x => x === k).length;
    el.innerHTML = `<div class="flower-edit">${flowerSvg(cur, { editable: true })}
      <div class="fl-palette"><span class="small muted">Paint with, then click hexes (${esc(T.HEX_COUNT)} in all)</span>
        <div class="chips" role="radiogroup" aria-label="Paint with">${Object.entries(T.WEATHER).map(([k, v]) => `<button type="button" class="chip paint-c ${k === paint ? 'on' : ''}" data-k="${k}" role="radio" aria-checked="${k === paint}">
          ${weatherSvg(k, 16)} ${esc(v.label)} <span class="muted">${n(k)}</span></button>`).join('')}</div></div></div>`;
  };
  const set = i => { if (cur[i] === paint) return; cur[i] = paint; draw(); onChange([...cur]); };
  el.addEventListener('click', e => {
    const p = e.target.closest('.paint-c');
    if (p) { paint = p.dataset.k; draw(); return; }
    const g = e.target.closest('g.hex'); if (g) set(+g.dataset.i);
  });
  el.addEventListener('keydown', e => { const g = e.target.closest('g.hex'); if (g && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); set(+g.dataset.i); } });
  draw();
  return { get: () => [...cur], set: c => { cur = [...c]; draw(); } };
}
