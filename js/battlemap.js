// Themed battle maps: lays out terrain on the battle map's grid (feature 12), and finds how far a
// creature can go over it. No screen code, so test/combat.html can check it.
//
// A map's terrain is a string, one character a square, row by row (w × h):
//   .  open ground (the theme's floor)       b  brush or tall grass (scenery)
//   T  trees      ┐ blocked, except to       w  water: Swimming, or each square costs double
//   R  rock       │ Climbing (and Flying     p  a path, street or line (scenery)
//   H  a building ┘ or Levitating)           s  sand (scenery)
//   L  lava: blocked, except to Flying or     i  ice or packed snow (scenery)
//      Levitating
// battles/{id}.map  { w, h, theme, seed, terrain }   theme '' (or none) is a plain grid.
//
// Moving (Rules/03 movement types, from the dex's Movement column):
// - 🏠 Diagonals alternate: the first diagonal step costs 1, the second 2, then 1, 2… over the move.
//   *(Replaces: the rules give no diagonal rule.)*
// - Water: Swimming moves through it at full speed. Without it, a creature moves as though its speed
//   were halved (Rules/03), so each water square costs double.
// - Trees, rock and buildings: Climbing goes over them at full speed (Rules/03 Climbing). 🏠 Without
//   it, they block.
// - Flying and Levitating go over everything, lava included. ⚠️ Height isn't tracked, so Levitating's
//   double cost to rise isn't counted.
// - Brush, paths, sand and ice are scenery.
// ⚠️ Trainers walk: they have no Swimming or Climbing.
//
// The same theme, seed and size always give the same map, so a resized map keeps its look as far
// as it can. Both sides' starting edges (two columns each) are kept clear of anything that blocks,
// and a walker can always get from one side to the other.

/** Blocks a walker. Climbing gets over the first three; only Flying or Levitating gets over lava. */
export const BLOCKS = new Set(['T', 'R', 'H', 'L']);
export const CLIMBABLE = new Set(['T', 'R', 'H']);
export const TILE_NAMES = { '.': 'open ground', T: 'trees', R: 'rock', H: 'a building', L: 'lava', b: 'brush', w: 'water', p: 'path', s: 'sand', i: 'ice' };

/**
 * Each theme is a recipe: the floor, clumps (tile, how many on a 12 × 12 map, how big), scattered
 * single squares (tile, chance a square), and features (a stream, river, path, shore, sea, cave
 * walls, town blocks, ruined walls, a crater, an arena's centre line).
 */
export const THEMES = {
  field:    { label: 'Field',     floor: 'grass',   clumps: [['b', 3, 6], ['T', 1, 4]], scatter: [['T', 0.03], ['R', 0.01], ['b', 0.04]], path: 0.5 },
  forest:   { label: 'Forest',    floor: 'grass',   clumps: [['T', 6, 7], ['b', 4, 6]], scatter: [['T', 0.07], ['b', 0.05]], stream: 0.5, path: 0.6 },
  jungle:   { label: 'Rainforest', floor: 'jungle', clumps: [['T', 9, 8], ['b', 6, 6]], scatter: [['T', 0.08], ['b', 0.08]], stream: 0.8 },
  savanna:  { label: 'Savanna',   floor: 'savanna', clumps: [['b', 4, 5]], scatter: [['T', 0.035], ['R', 0.01], ['b', 0.04]], path: 0.3 },
  cave:     { label: 'Cave',      floor: 'stone',   clumps: [['R', 6, 8], ['w', 1, 4]], scatter: [['R', 0.06]], walls: true },
  beach:    { label: 'Beach',     floor: 'sand',    clumps: [['R', 2, 3], ['b', 2, 3]], scatter: [['T', 0.02], ['R', 0.02]], shore: true },
  sea:      { label: 'Open water', floor: 'sand',   clumps: [['s', 3, 6], ['R', 2, 2]], scatter: [['R', 0.01]], sea: true },
  river:    { label: 'River or lake', floor: 'grass', clumps: [['b', 3, 5], ['T', 2, 3]], scatter: [['T', 0.02], ['R', 0.02]], river: true },
  marsh:    { label: 'Marsh',     floor: 'mud',     clumps: [['w', 5, 7], ['b', 5, 6]], scatter: [['T', 0.03], ['b', 0.06]] },
  desert:   { label: 'Desert',    floor: 'redsand', clumps: [['s', 4, 7], ['R', 2, 4]], scatter: [['R', 0.03], ['b', 0.015]] },
  mountain: { label: 'Mountain',  floor: 'scree',   clumps: [['R', 5, 8]], scatter: [['R', 0.06], ['T', 0.02]], path: 0.7 },
  snow:     { label: 'Snowfield', floor: 'snow',    clumps: [['T', 3, 5], ['i', 3, 6], ['R', 2, 3]], scatter: [['T', 0.03], ['R', 0.02]] },
  volcanic: { label: 'Volcanic',  floor: 'ash',     clumps: [['L', 3, 6], ['R', 3, 5]], scatter: [['R', 0.04]] },
  crater:   { label: 'Impact crater', floor: 'scree', clumps: [['R', 1, 3]], scatter: [['R', 0.02], ['i', 0.03]], crater: true },
  town:     { label: 'Town',      floor: 'pave',    clumps: [['b', 2, 3]], scatter: [['T', 0.015]], town: true },
  ruins:    { label: 'Ruins',     floor: 'stone',   clumps: [['b', 4, 5], ['T', 1, 2]], scatter: [['R', 0.02], ['b', 0.04]], ruins: true },
  arena:    { label: 'Gym arena', floor: 'court',   clumps: [], scatter: [], centre: true },
};

/** A theme for a place, from words in its name, biome or habitats. '' if nothing matches.
 *  The first match wins, so the narrower themes come first. */
const THEME_WORDS = [
  ['crater', /\b(impact|crater|meteor)/i],
  ['volcanic', /\b(volcan|lava|ash\b|ash plain|steam|magma|geyser)/i],
  ['arena', /\b(gym|arena|stadium|contest hall)/i],
  ['town', /\b(town|city|cities|street|village|suburb)/i],
  ['ruins', /\b(ruin|cemeter|grave|tomb|temple|ancient)/i],
  ['cave', /\b(cave|cavern|tunnel|mine|grotto|underground)/i],
  ['sea', /\b(reef|ocean|seas?\b|lagoon|seagrass|fiord|fjord|sound)/i],
  ['jungle', /\b(rainforest|jungle|cloud forest)/i],
  ['marsh', /\b(marsh|swamp|bog|wetland|fen|mangrove|estuar|floodplain)/i],
  ['snow', /\b(snow|ice|icy|tundra|glacier|frozen|alpine|alps)/i],
  ['desert', /\b(desert|dune|gibber|outback|red hills|salt pan|goldfield)/i],
  ['savanna', /\b(savanna|boab|mallee|scrub)/i],
  ['forest', /\b(forest|wood|woods|grove|thicket|bush|kauri)/i],
  ['beach', /\b(beach|coast|shore|bay|harbou?r|island|isle|surf)/i],
  ['river', /\b(river|lake|waterhole|stream|creek|calder)/i],
  ['mountain', /\b(mountain|mount|peak|cliff|ridge|range|crag|canyon|gorge|quarry|slope|high country)/i],
  ['field', /\b(field|meadow|grass|plain|prairie|farm|pasture|route|heath|tussock|moor|garden|wine)/i],
];
export function themeFor(text) {
  const s = String(text || '');
  return THEME_WORDS.find(([, re]) => re.test(s))?.[0] || '';
}

/** A creature's movement types, from the dex's Movement column ("Walking, Swimming"). */
export function movementOf(text) {
  const s = String(text || '');
  return { swim: /swim/i.test(s), climb: /climb/i.test(s), fly: /fly|flying|levitat/i.test(s), label: s.replace(/\s+/g, ' ').trim() };
}

/** A small seeded random number generator (mulberry32): the same seed gives the same map. */
export function rng(seed) {
  let a = (+seed >>> 0) || 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const newSeed = () => Math.floor(Math.random() * 2 ** 31);

const STEPS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

/** 🏠 A straight-line count with alternating diagonals: the longer side, plus a half of the shorter. */
export const lineDist = (a, b) => { const dx = Math.abs(a.x - b.x), dy = Math.abs(a.y - b.y); return Math.max(dx, dy) + Math.floor(Math.min(dx, dy) / 2); };

/** Can this mover enter a square of this tile? */
export const canEnter = (tile, mv = {}) => mv.fly || (tile === 'L' ? false : CLIMBABLE.has(tile) ? !!mv.climb : true);

/**
 * The cost in squares from `from` to every square, for a mover { swim, climb, fly }: 8 ways, with
 * 🏠 alternating diagonals (1, 2, 1, 2…), double for water without Swimming, and around what it
 * can't enter. A diagonal can't squeeze between two squares it can't enter. Tokens don't block.
 * Returns an array (index y * w + x); Infinity where it can't get.
 */
export function distances(w, h, terrain, from, mv = {}) {
  const best = new Array(w * h).fill(Infinity);
  if (!from || from.x < 0 || from.y < 0 || from.x >= w || from.y >= h) return best;
  const tile = (x, y) => terrain?.[y * w + x] || '.';
  const open = (x, y) => canEnter(tile(x, y), mv);
  // Dijkstra over (square, whether the next diagonal costs 2): a small binary heap of [cost, state].
  const seen = new Array(w * h * 2).fill(Infinity);
  const heap = [];
  const push = (c, s) => { heap.push([c, s]); let i = heap.length - 1; while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  const start = (from.y * w + from.x) * 2;
  seen[start] = 0; push(0, start);
  while (heap.length) {
    const [cost, st] = pop();
    if (cost > seen[st]) continue;
    const at = st >> 1, odd = st & 1, x = at % w, y = (at - x) / w;
    if (cost < best[at]) best[at] = cost;
    for (const [dx, dy] of STEPS) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h || !open(nx, ny)) continue;
      const diag = !!(dx && dy);
      if (diag && !open(x + dx, y) && !open(x, y + dy)) continue;
      let step = diag ? (odd ? 2 : 1) : 1;
      if (tile(nx, ny) === 'w' && !mv.swim && !mv.fly) step *= 2;   // wading
      const ns = (ny * w + nx) * 2 + (diag ? 1 - odd : odd);
      if (cost + step < seen[ns]) { seen[ns] = cost + step; push(cost + step, ns); }
    }
  }
  return best;
}

/**
 * Lays out a themed map. keep: squares to leave clear of anything that blocks (where tokens stand).
 * Returns the terrain string, or '' for a plain grid.
 */
export function generate(theme, w, h, seed, keep = []) {
  const T = THEMES[theme];
  if (!T) return '';
  const r = rng(seed);
  const ri = n => Math.floor(r() * n);
  const g = new Array(w * h).fill('.');
  const at = (x, y) => g[y * w + x];
  const set = (x, y, t) => { if (x >= 0 && y >= 0 && x < w && y < h) g[y * w + x] = t; };
  const scale = (w * h) / 144;

  if (T.walls) {   // a cave: rock along the top and bottom, ragged
    for (let x = 0; x < w; x++) {
      const top = ri(3), bot = ri(3);
      for (let y = 0; y < top; y++) set(x, y, 'R');
      for (let y = 0; y < bot; y++) set(x, h - 1 - y, 'R');
    }
  }
  if (T.shore) {   // a beach: water along the top, a wavy line of shore
    let depth = Math.max(1, Math.round(h * 0.25));
    for (let x = 0; x < w; x++) {
      depth = Math.max(1, Math.min(Math.round(h * 0.4), depth + ri(3) - 1));
      for (let y = 0; y < depth; y++) set(x, y, 'w');
    }
  }
  if (T.sea) {   // open water: water from shore to shore, with a sandy strip on each side
    for (let y = 0; y < h; y++) {
      const a = 2 + ri(2), b = w - 3 - ri(2);
      for (let x = a; x <= b; x++) set(x, y, 'w');
    }
  }
  if (T.river) {   // a wide river from top to bottom, wandering; sometimes a lake in it
    let x = Math.floor(w * (0.35 + r() * 0.3));
    const width = w >= 10 ? 2 + ri(2) : 1;
    for (let y = 0; y < h; y++) {
      for (let k = 0; k < width; k++) set(x + k, y, 'w');
      if (r() < 0.4) x = Math.max(2, Math.min(w - 2 - width, x + (r() < 0.5 ? -1 : 1)));
    }
    if (r() < 0.5) { const cx = x, cy = ri(h), rad = 1 + ri(2); for (let y = cy - rad; y <= cy + rad; y++) for (let xx = cx - rad; xx <= cx + rad + width; xx++) if (xx > 1 && xx < w - 2) set(xx, y, 'w'); }
  }
  if (T.town) {   // a town: blocks of buildings with streets between
    for (let y = 1; y < h - 1; y += 4) for (let x = 2; x < w - 2; x += 4) {
      if (r() < 0.25) continue;
      const bw = 2 + ri(2), bh = 2 + ri(2) - (r() < 0.3 ? 1 : 0);
      for (let yy = y; yy < Math.min(h - 1, y + bh); yy++) for (let xx = x; xx < Math.min(w - 2, x + bw); xx++) set(xx, yy, 'H');
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (at(x, y) === '.' && (y % 4 === 0 || x % 4 === 1)) set(x, y, 'p');
  }
  if (T.ruins) {   // ruins: broken walls, across and down
    const n = Math.max(2, Math.round(5 * scale));
    for (let k = 0; k < n; k++) {
      const across = r() < 0.5, len = 3 + ri(5);
      let x = 2 + ri(Math.max(1, w - 4)), y = ri(h);
      for (let s = 0; s < len; s++) { if (r() > 0.2) set(x, y, 'R'); if (across) x++; else y++; }
    }
  }
  if (T.crater) {   // a crater: a ring of rock round the middle, broken in places
    const cx = (w - 1) / 2, cy = (h - 1) / 2, rad = Math.max(2, Math.min(w, h) * 0.32);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const d = Math.hypot(x - cx, y - cy);
      if (Math.abs(d - rad) < 0.6 && r() < 0.8) set(x, y, 'R');
      else if (d < rad * 0.35) set(x, y, 'i');
    }
  }
  if (T.centre) {   // an arena: a line down the middle
    for (let y = 0; y < h; y++) set(Math.floor(w / 2), y, 'p');
  }
  for (const [tile, count, size] of T.clumps || []) {   // clumps: a random walk from a random square
    const n = Math.max(1, Math.round(count * scale * (0.7 + r() * 0.6)));
    for (let k = 0; k < n; k++) {
      let x = ri(w), y = ri(h);
      const len = Math.max(1, Math.round(size * (0.6 + r() * 0.8)));
      for (let s = 0; s < len; s++) {
        const here = at(x, y);
        if (here !== 'w' && here !== 'H' || (T.sea && tile === 's')) set(x, y, tile);
        const [dx, dy] = STEPS[ri(8)];
        x = Math.max(0, Math.min(w - 1, x + dx)); y = Math.max(0, Math.min(h - 1, y + dy));
      }
    }
  }
  for (const [tile, p] of T.scatter || []) for (let i = 0; i < g.length; i++) if (g[i] === '.' && r() < p) g[i] = tile;
  if (T.stream && r() < T.stream) {   // a stream from top to bottom, wandering
    let x = Math.floor(w * (0.3 + r() * 0.4));
    for (let y = 0; y < h; y++) { set(x, y, 'w'); if (r() < 0.45) { x = Math.max(2, Math.min(w - 3, x + (r() < 0.5 ? -1 : 1))); set(x, y, 'w'); } }
  }
  if (T.path && r() < T.path) carve(g, w, h, r, 'p');   // a trail from one side to the other

  // Both sides' starting edges stay clear of anything that blocks, and so do the squares tokens stand on.
  const clear = i => { if (BLOCKS.has(g[i])) g[i] = '.'; };
  for (let y = 0; y < h; y++) for (const x of [0, 1, w - 2, w - 1]) if (x >= 0 && x < w) clear(y * w + x);
  for (const k of keep) if (k && k.x >= 0 && k.y >= 0 && k.x < w && k.y < h) clear(k.y * w + k.x);

  // A walker can always get across: if the left edge can't reach the right, carve a way.
  for (let tries = 0; tries < 4 && !crosses(g, w, h); tries++) carve(g, w, h, r, null);
  return g.join('');
}

/** Can a walker on the left edge get to the right edge? */
function crosses(g, w, h) {
  const t = g.join('');
  for (let y = 0; y < h; y++) {
    if (BLOCKS.has(t[y * w])) continue;
    const d = distances(w, h, t, { x: 0, y });
    for (let yy = 0; yy < h; yy++) if (d[yy * w + w - 1] !== Infinity) return true;
    return false;   // the left edge is all one open strip, so one start is enough
  }
  return false;
}

/** A wandering line from the left edge to the right, as a tile (a path), or just cleared (null). */
function carve(g, w, h, r, tile) {
  let y = Math.floor(h * (0.25 + r() * 0.5));
  const put = i => { if (tile && g[i] !== 'w') g[i] = tile; else if (BLOCKS.has(g[i])) g[i] = '.'; };
  for (let x = 0; x < w; x++) {
    put(y * w + x);
    if (r() < 0.35) { y = Math.max(1, Math.min(h - 2, y + (r() < 0.5 ? -1 : 1))); put(y * w + x); }
  }
}
