// Travel and weather (features 17 and 38): the rules, with no screen code, so test/travel.html
// can check them.
//
// Sources (Rules/ is canonical):
//   Rules/03  travel speed: 18 miles in a 12-hour day on foot; a mount's movement speed × 3
//   Rules/08  Travel Day (0.5 EXP for up to TL Pokemon), Travel Obstacles: Heat Wave, Heavy Snow
//             and Thunderstorm, their hourly checks and the battle weather each one brings
//   Rules/14  battle weather (Harsh Sunlight, Hail, Sandstorm, Rain) and Obscurement (fog)
//   Companion-App-Spec.md, features 17 and 38
//
// ⚠️ First drafts, editable per campaign (meta/travel): the weather hex flowers (one per climate and
// season, and a biome can have its own), the travel events, the rumor check DC, a route's travel time when the Region screen
// gives none, the pace roll, and how much an obstacle slows the party.
//
// Records:
//   meta/party        { placeId }   where the party is (a town, a route, a place)
//   meta/travel       the campaign's tables and settings (DEFAULTS below), changed by the owner
//   biome.flowers     a biome's own weather hex flowers: { season: [19 weathers] }
//   days/{iso}.weather { key, label, climate, season, roll, flower: { key, cell, from, dir }, placeId,
//                       placeName, battle, obstacle, by, auto }
//   journeys/{id}     { fromId, toId, fromName, toName, legs: [leg], speed, mount, pace, sum, total,
//                       done, days: [travel day], party: [trainer ids], status, by, at }
//     a leg is { id, kind 'route'|'rail'|'ferry', name, hidden, from, to, days, scaled }
//     a travel day is { date, leg, weather, event, encounter, rumor, progress, checks, recorded }

// ------------------------------------------------------------------ weather
// battle: the Rules/14 weather a battle starts in. obstacle: the Rules/08 Travel Obstacle.
// slows: half a day's progress on the road ⚠️. noSail: the ferry doesn't run.
// obscure: Rules/14 Obscurement on the battlefield.
export const WEATHER = {
  clear: { label: 'Clear', icon: '☀️' },
  hot: { label: 'Hot and sunny', icon: '🌞' },
  cloudy: { label: 'Overcast', icon: '☁️' },
  fog: { label: 'Fog', icon: '🌫️', obscure: 'Light' },
  windy: { label: 'Windy', icon: '🍃' },
  gale: { label: 'Gale', icon: '🌬️', noSail: true },
  showers: { label: 'Showers', icon: '🌦️' },
  rain: { label: 'Rain', icon: '🌧️', battle: 'Rain' },
  thunderstorm: { label: 'Thunderstorm', icon: '⛈️', battle: 'Rain', obstacle: 'thunderstorm', slows: true, noSail: true },
  cyclone: { label: 'Cyclone', icon: '🌀', battle: 'Rain', obstacle: 'thunderstorm', slows: true, noSail: true },
  snow: { label: 'Light snow', icon: '🌨️' },
  'heavy-snow': { label: 'Heavy snow', icon: '❄️', battle: 'Hail', obstacle: 'heavy-snow', slows: true, noSail: true },
  hail: { label: 'Hailstorm', icon: '🧊', battle: 'Hail', noSail: true },
  'heat-wave': { label: 'Heat wave', icon: '🔥', battle: 'Harsh Sunlight', obstacle: 'heat-wave', slows: true },
  'dust-storm': { label: 'Dust storm', icon: '🏜️', battle: 'Sandstorm', obscure: 'Light' },
  ash: { label: 'Ash fall', icon: '🌋', battle: 'Sandstorm', obscure: 'Light' },
  calm: { label: 'No weather (underground)', icon: '🪨' },
};
export const weatherOf = key => WEATHER[key] || { label: key || 'Unknown', icon: '❔' };

export const OBSTACLES = {
  'heat-wave': { label: 'Heat Wave', text: 'At the end of every hour of travel, each trainer makes a DC 10 Fortitude roll. Three failures over the 12-hour day and they Faint (it ends after 1 hour of rest).' },
  'heavy-snow': { label: 'Heavy Snow', text: 'At the end of every hour of travel, each trainer makes a DC 10 Fortitude roll. Each failure deals 1 + the number of consecutive failures in damage.' },
  thunderstorm: { label: 'Thunderstorm', text: 'At the end of every second hour, a cumulative 25% chance that lightning strikes. Each trainer makes a DC 12 Physique roll: a failure takes 3 damage, failing by 5 or more takes 6.' },
};

export const SEASONS = ['Summer', 'Autumn', 'Winter', 'Spring'];
export const CLIMATES = [
  ['temperate', 'Temperate'], ['coastal', 'Coastal'], ['tropical', 'Tropical (wet summers)'], ['arid', 'Arid and desert'],
  ['alpine', 'Alpine and mountains'], ['polar', 'Polar and storm-bound'], ['wet', 'Rain most days (fiords)'],
  ['volcanic', 'Volcanic'], ['underground', 'Underground (caves)'],
];
export const climateName = k => (CLIMATES.find(c => c[0] === k) || [null, k || 'Temperate'])[1];

// ⚠️ First draft. Each line is a weather and its share of 20; the default hex flowers are laid out
// from these (flowerFromTable). Southern Hemisphere seasons come from days.js; tropical Summer is
// the wet season.
const T = s => s.split(',').map(x => x.trim().split(/\s+/)).map(([key, n]) => [key, +n]);
export const WEATHER_TABLES = {
  temperate: {
    Summer: T('clear 6, hot 4, cloudy 3, showers 2, rain 2, thunderstorm 1, windy 1, heat-wave 1'),
    Autumn: T('clear 5, cloudy 5, fog 2, showers 3, rain 3, windy 2'),
    Winter: T('clear 3, cloudy 5, fog 3, showers 2, rain 4, windy 2, snow 1'),
    Spring: T('clear 5, cloudy 4, showers 4, rain 3, windy 3, thunderstorm 1'),
  },
  coastal: {
    Summer: T('clear 7, hot 2, cloudy 3, fog 2, showers 2, windy 3, thunderstorm 1'),
    Autumn: T('clear 4, cloudy 4, fog 3, showers 3, rain 3, windy 2, gale 1'),
    Winter: T('clear 2, cloudy 4, fog 2, showers 3, rain 4, windy 3, gale 2'),
    Spring: T('clear 4, cloudy 4, fog 2, showers 3, rain 2, windy 4, gale 1'),
  },
  tropical: {
    Summer: T('hot 4, cloudy 3, showers 3, rain 4, thunderstorm 4, cyclone 1, heat-wave 1'),
    Autumn: T('clear 4, hot 5, cloudy 3, showers 3, rain 2, thunderstorm 3'),
    Winter: T('clear 10, hot 6, cloudy 2, fog 1, windy 1'),
    Spring: T('clear 5, hot 6, cloudy 2, showers 2, thunderstorm 3, heat-wave 2'),
  },
  arid: {
    Summer: T('clear 5, hot 7, heat-wave 4, dust-storm 2, thunderstorm 1, windy 1'),
    Autumn: T('clear 9, hot 5, windy 2, dust-storm 2, cloudy 1, showers 1'),
    Winter: T('clear 12, cloudy 2, windy 2, dust-storm 1, fog 1, showers 2'),
    Spring: T('clear 9, hot 4, windy 3, dust-storm 2, thunderstorm 1, heat-wave 1'),
  },
  alpine: {
    Summer: T('clear 7, cloudy 4, fog 2, showers 3, thunderstorm 2, windy 2'),
    Autumn: T('clear 4, cloudy 4, fog 3, rain 3, snow 3, windy 2, heavy-snow 1'),
    Winter: T('clear 3, cloudy 3, fog 2, snow 5, heavy-snow 4, hail 1, windy 2'),
    Spring: T('clear 4, cloudy 4, fog 1, rain 3, snow 4, heavy-snow 1, windy 3'),
  },
  polar: {
    Summer: T('cloudy 3, rain 7, gale 4, fog 2, hail 3, thunderstorm 1'),
    Autumn: T('cloudy 1, rain 6, gale 4, fog 2, hail 5, snow 2'),
    Winter: T('rain 2, gale 4, hail 6, snow 4, heavy-snow 4'),
    Spring: T('cloudy 1, rain 6, gale 4, fog 2, hail 5, snow 2'),
  },
  wet: {
    Summer: T('clear 2, cloudy 2, showers 3, rain 12, thunderstorm 1'),
    Autumn: T('cloudy 2, fog 2, showers 2, rain 13, gale 1'),
    Winter: T('cloudy 2, fog 2, rain 12, snow 2, gale 2'),
    Spring: T('clear 1, cloudy 2, showers 3, rain 12, gale 2'),
  },
  volcanic: {
    Summer: T('clear 6, hot 4, cloudy 3, fog 3, ash 2, showers 1, thunderstorm 1'),
    Autumn: T('clear 5, cloudy 5, fog 4, ash 2, rain 3, windy 1'),
    Winter: T('clear 3, cloudy 5, fog 4, ash 2, rain 4, snow 2'),
    Spring: T('clear 5, cloudy 4, fog 3, ash 2, showers 3, windy 2, thunderstorm 1'),
  },
  underground: Object.fromEntries(SEASONS.map(s => [s, [['calm', 20]]])),
};

/** A table is a list of [weather key, share] whose shares add up to 20, every key known. */
export function checkTable(rows) {
  if (!Array.isArray(rows) || !rows.length) return 'It has no rows.';
  const bad = rows.find(([k, n]) => !WEATHER[k] || !(n > 0) || !Number.isInteger(n));
  if (bad) return WEATHER[bad[0]] ? `"${bad[0]} ${bad[1]}": the share must be a whole number above 0.` : `"${bad[0]}" isn't a weather. Use one of: ${Object.keys(WEATHER).join(', ')}.`;
  const sum = rows.reduce((n, [, x]) => n + x, 0);
  return sum === 20 ? '' : `The shares add up to ${sum}, not 20.`;
}
// ------------------------------------------------------------------ hex flowers
// A weather hex flower: 19 hexes (a centre, a ring of 6 and a ring of 12), one weather each. Each
// day the weather moves one hex from yesterday's, on 2d6 (MOVES). Off the edge, it stays put.
// Hexes are flat-topped, so the moves are N, NE, SE, S, SW and NW. By convention harsher weather
// is towards the top (north) and milder towards the bottom (south).
// A walk like this visits every hex about equally often, so a weather's share of the 19 hexes is
// about how often it comes up, and the flower adds runs of similar days.
//
// Each climate has a flower per season, built from its d20 table above (flowerFromTable), which
// the owner can change for the campaign (meta/travel.flowers). A biome can have its own flower for
// a season (biome.flowers), which wins.
export const HEX_CELLS = (() => {
  const out = [];
  for (let q = -2; q <= 2; q++) for (let r = -2; r <= 2; r++) if (Math.abs(q + r) <= 2) out.push({ q, r, y: r + q / 2 });
  return out.sort((a, b) => a.y - b.y || a.q - b.q).map((c, i) => ({ ...c, i }));
})();
export const HEX_COUNT = HEX_CELLS.length;   // 19
export const CENTER = HEX_CELLS.findIndex(c => c.q === 0 && c.r === 0);
const AT = new Map(HEX_CELLS.map(c => [`${c.q},${c.r}`, c.i]));
export const DIRS = { N: [0, -1], NE: [1, -1], SE: [1, 0], S: [0, 1], SW: [-1, 1], NW: [-1, 0] };
// ⚠️ The 2d6 moves: up and down balance out exactly, so over many days the walk spends about the
// same time on every hex (checked by simulation: 4.6–6.0% each, against 5.3% for an even spread).
export const MOVES = [[3, 'N'], [5, 'NE'], [6, 'SE'], [7, 'S'], [8, 'SW'], [10, 'NW'], [11, 'stay'], [12, 'N']];
export const moveFor = n => (MOVES.find(([top]) => n <= top) || MOVES[MOVES.length - 1])[1];
export const MOVES_TEXT = '2–3 N, 4–5 NE, 6 SE, 7 S, 8 SW, 9–10 NW, 11 stay, 12 N';

/** One step from a hex. Off the edge of the flower, it stays where it is. */
export function step(cell, dir) {
  const c = HEX_CELLS[cell] ?? HEX_CELLS[CENTER];
  const d = DIRS[dir];
  if (!d) return c.i;
  return AT.get(`${c.q + d[0]},${c.r + d[1]}`) ?? c.i;
}

/** Rolls the day: 2d6 from yesterday's hex. d(sides) rolls a plain die. */
export function rollFlower(cells, from, d) {
  const start = Number.isInteger(from) && from >= 0 && from < HEX_COUNT ? from : CENTER;
  const a = d(6, 'weather'), b = d(6, 'weather');
  const dir = moveFor(a + b);
  const to = step(start, dir);
  return { roll: a + b, dice: [a, b], dir, from: start, cell: to, key: cells[to] };
}

// mild to harsh, for laying a table out on a flower
const SEVERITY = ['calm', 'clear', 'hot', 'cloudy', 'fog', 'windy', 'showers', 'snow', 'rain', 'ash', 'dust-storm', 'gale', 'hail', 'heat-wave', 'heavy-snow', 'thunderstorm', 'cyclone'];
const severity = k => { const i = SEVERITY.indexOf(k); return i < 0 ? SEVERITY.length : i; };

/**
 * A flower from a d20 table: each weather gets its share of the 19 hexes (at least one), the most
 * common weather takes the centre, and the rest fill from the bottom (mildest) to the top (harshest).
 */
export function flowerFromTable(rows) {
  const total = rows.reduce((n, [, x]) => n + x, 0) || 1;
  const want = rows.map(([k, n]) => ({ k, exact: n / total * HEX_COUNT }));
  want.forEach(w => { w.n = Math.max(1, Math.floor(w.exact)); });
  let left = HEX_COUNT - want.reduce((n, w) => n + w.n, 0);
  const byRest = [...want].sort((a, b) => (b.exact - Math.floor(b.exact)) - (a.exact - Math.floor(a.exact)));
  for (let i = 0; left > 0; i++, left--) byRest[i % byRest.length].n++;
  for (let i = 0; left < 0; i++) { const w = [...want].sort((a, b) => b.n - a.n)[0]; w.n--; left++; }
  const top = [...want].sort((a, b) => b.n - a.n || severity(a.k) - severity(b.k))[0];
  const cells = Array(HEX_COUNT).fill(null);
  cells[CENTER] = top.k; top.n--;
  const queue = want.sort((a, b) => severity(a.k) - severity(b.k)).flatMap(w => Array(w.n).fill(w.k));
  const order = HEX_CELLS.filter(c => c.i !== CENTER).sort((a, b) => b.y - a.y || a.q - b.q);
  order.forEach((c, j) => { cells[c.i] = queue[j]; });
  return cells;
}

/** A flower is 19 known weathers. Returns '' or what's wrong. */
export function checkFlower(cells) {
  if (!Array.isArray(cells) || cells.length !== HEX_COUNT) return `A flower has ${HEX_COUNT} hexes.`;
  const bad = cells.find(k => !WEATHER[k]);
  return bad === undefined ? '' : `"${bad}" isn't a weather.`;
}
export const defaultFlower = (climate, season) => flowerFromTable((WEATHER_TABLES[climate] || WEATHER_TABLES.temperate)[season] || WEATHER_TABLES.temperate.Summer);

/**
 * The flower for a day: the biome's own for the season, else the climate's (the campaign's, else the
 * default). Returns { cells, source: 'biome'|'campaign'|'default', key }.
 */
export function flowerFor(settings, { biome = null, climate = 'temperate', season = 'Summer' } = {}) {
  const own = biome?.flowers?.[season];
  if (own && !checkFlower(own)) return { cells: own, source: 'biome', key: `biome:${biome.id}:${season}` };
  const camp = settings?.flowers?.[climate]?.[season];
  if (camp && !checkFlower(camp)) return { cells: camp, source: 'campaign', key: `climate:${climate}:${season}` };
  return { cells: defaultFlower(climate, season), source: 'default', key: `climate:${climate}:${season}` };
}
/** Each weather's count of hexes on a flower: [[key, n]], most first. */
export const flowerShares = cells => [...cells.reduce((m, k) => m.set(k, (m.get(k) || 0) + 1), new Map())].sort((a, b) => b[1] - a[1]);

/**
 * A biome's climate: its own if set on the Region screen, else a guess from its name and dex
 * habitats. Caves count only when a biome has nothing but caves.
 */
export function guessClimate(biome) {
  if (!biome) return 'temperate';
  if (biome.climate && WEATHER_TABLES[biome.climate]) return biome.climate;
  const name = String(biome.name || ''), hab = String(biome.habitats || '');
  const has = re => re.test(hab);
  if (/storm isle|polar|albatross|antarctic/i.test(name)) return 'polar';
  if (/fiord|fjord|sound/i.test(name)) return 'wet';
  if (has(/glacier|alpine|icy/i)) return 'alpine';
  if (has(/volcanic/i)) return 'volcanic';
  if (has(/tropical|mangrove|savanna/i)) return 'tropical';
  if (has(/desert|outback|rocky plateau/i)) return 'arid';
  if (has(/mountain/i)) return 'alpine';
  if (has(/beach|coastal|ocean|coral/i)) return 'coastal';
  const parts = hab.split(/[;,]/).map(x => x.trim()).filter(Boolean);
  if (parts.length && parts.every(p => /cave/i.test(p))) return 'underground';
  return 'temperate';
}

/**
 * A region's climate, for a place with no biome of its own: the most common climate among the
 * region's biomes (caves left out), the first one on a tie. '' if it has none.
 */
export function regionClimate(biomes) {
  const n = new Map();
  for (const b of biomes || []) {
    const c = guessClimate(b);
    if (c !== 'underground') n.set(c, (n.get(c) || 0) + 1);
  }
  let best = '', most = 0;
  for (const [c, k] of n) if (k > most) { best = c; most = k; }
  return best;
}

/** The weather record saved on a day, from a roll. w: { key, climate, season, roll, flower: { key, cell, from, dir } }. */
export function weatherRecord(w, { placeId = '', placeName = '', by = '', auto = false } = {}) {
  const info = weatherOf(w.key);
  return { key: w.key, label: info.label, climate: w.climate, season: w.season, roll: w.roll ?? null, flower: w.flower || null, placeId, placeName,
    battle: info.battle || '', obstacle: info.obstacle || '', obscure: info.obscure || '', by, auto, at: Date.now() };
}

/** One line for a day's weather: "🌧️ Rain (battles: Rain)". */
export function weatherLine(w) {
  if (!w?.key) return '';
  const info = weatherOf(w.key);
  const bits = [];
  if (info.battle) bits.push(`battles start in ${info.battle}`);
  if (info.obscure) bits.push(`${info.obscure} Obscurement`);
  if (info.obstacle) bits.push(`${OBSTACLES[info.obstacle].label} on the road`);
  return `${info.icon} ${info.label}${bits.length ? ` (${bits.join('; ')})` : ''}`;
}

// ------------------------------------------------------------------ travel settings
// Travel events: one line per d20 row. A tag in braces does something as well as the text:
//   {delay} lose half a day   {ahead} gain half a day   {encounter} an encounter
//   {rumor} a rumor           {item} an interesting item roll   {npc} a random NPC   {oracle} an oracle event
export const EVENT_TAGS = ['delay', 'ahead', 'encounter', 'rumor', 'item', 'npc', 'oracle'];
export const TRAVEL_EVENTS = [
  'A landslide, flood or fallen tree blocks the way. The detour costs half a day. {delay}',
  'A wrong turn. Unless someone makes a DC 12 Geography check, the party loses half a day.',
  'Wild Pokemon have the trail staked out. {encounter}',
  'Fresh Pokemon tracks cross the path. A DC 12 Tracking check follows them to a wild Pokemon.',
  'Bad footing: loose scree, mud or a creek crossing. Each trainer makes a DC 10 Athletics check or takes 1 damage.',
  'A travelling trainer on the road challenges the party to a battle. {npc}',
  'Fellow travellers share a camp and the news from the road. {rumor}',
  'An abandoned campsite, with something left behind. {item}',
  'A roadside stall or farm gate sells food: Rations at mart price.',
  'A quiet day on the road.',
  'A quiet day on the road.',
  'A quiet day on the road.',
  'A landmark, a great view or an old sign. Note it: it might matter later.',
  'A Pokemon in trouble (stuck, hurt or lost) needs help. Helping is worth 1 Honour if the table agrees.',
  'A ranger or League patrol checks on the party and warns them about the road ahead.',
  'Villain team grunts on the road, up to no good. {npc}',
  'Something glints beside the path. {item}',
  'A shortcut! The party gains half a day. {ahead}',
  'Good going all day: the party gains half a day. {ahead}',
  'Something strange on the road. {oracle}',
];
export const DEFAULTS = {
  rumorDC: 17,          // ⚠️ d20 at or above this: the party hears a rumor on the road
  routeDays: 1,         // ⚠️ a route's travel time when the Region screen gives none
  railDays: 0.5,        // ⚠️ each stop-to-stop hop on a railway
  ferryDays: 1,         // ⚠️ a ferry lane's crossing when the Region screen gives none
  slowed: 0.5,          // ⚠️ a day's progress in obstacle weather (Rules/08 says only that it slows)
  footSpeed: 18,        // Rules/03: miles in a 12-hour day on foot
  pace: [               // ⚠️ the d6 travel time roll, for the road legs of a journey
    { top: 1, label: 'Slow going', factor: 1.5 },
    { top: 5, label: 'Steady', factor: 1 },
    { top: 6, label: 'Good going', factor: 0.75 },
  ],
  events: TRAVEL_EVENTS,
  flowers: {},          // the campaign's own flowers: { climate: { season: [19 weathers] } }
};

/** The campaign's travel settings: meta/travel over the defaults (a broken table keeps the default). */
export function settingsOf(camp) {
  const s = camp?.get?.('meta', 'travel') || {};
  const flowers = {};
  for (const c of Object.keys(WEATHER_TABLES)) for (const se of SEASONS) {
    const own = s.flowers?.[c]?.[se];
    if (own && !checkFlower(own)) { flowers[c] = flowers[c] || {}; flowers[c][se] = own; }
  }
  const events = Array.isArray(s.events) && s.events.length === 20 && s.events.every(x => typeof x === 'string' && x.trim()) ? s.events : TRAVEL_EVENTS;
  const num = (k, lo, hi) => (Number.isFinite(+s[k]) && +s[k] >= lo && +s[k] <= hi && s[k] !== '' && s[k] !== null ? +s[k] : DEFAULTS[k]);
  return { ...DEFAULTS, rumorDC: num('rumorDC', 1, 21), routeDays: num('routeDays', 0.25, 30), railDays: num('railDays', 0, 5),
    ferryDays: num('ferryDays', 0.25, 30), slowed: num('slowed', 0, 1), events, flowers };
}

/** An event line split into its text and tags. */
export function parseEvent(line) {
  const tags = [];
  const text = String(line || '').replace(/\{([a-z]+)\}/gi, (_, t) => { if (EVENT_TAGS.includes(t.toLowerCase())) tags.push(t.toLowerCase()); return ''; }).replace(/\s+/g, ' ').trim();
  return { text, tags };
}
export function rollEvent(events, d) {
  const roll = d(20, 'travel event');
  return { roll, ...parseEvent(events[roll - 1]) };
}

/** The d6 pace roll. */
export function paceFor(n, settings = DEFAULTS) {
  const p = settings.pace.find(x => n <= x.top) || settings.pace[settings.pace.length - 1];
  return { roll: n, label: p.label, factor: p.factor };
}

/** Travel speed in miles a day: on foot, or a mount's movement speed × 3 (Rules/03). */
export const travelSpeed = mountMovement => (+mountMovement > 0 ? +mountMovement * 3 : DEFAULTS.footSpeed);

// ------------------------------------------------------------------ routes as a map
/**
 * The links between places: routes and ferry lanes join their two ends, railways join each stop
 * to the next. places: every place this person can see. Returns Map placeId -> [edge].
 * An edge is { to, leg: { id, kind, name, hidden, from, to, days } }.
 */
export function buildGraph(places, { rail = true, ferry = true, settings = DEFAULTS, hiddenIds = new Set() } = {}) {
  const g = new Map();
  const add = (a, b, leg) => {
    if (!a || !b || a === b) return;
    if (!g.has(a)) g.set(a, []);
    if (!g.has(b)) g.set(b, []);
    g.get(a).push({ to: b, leg: { ...leg, from: a, to: b } });
    g.get(b).push({ to: a, leg: { ...leg, from: b, to: a } });
  };
  for (const p of places) {
    const hidden = hiddenIds.has(p.id);
    if ((p.kind === 'route' || (p.kind === 'ferry' && ferry)) && p.route?.ends?.length === 2) {
      const base = p.kind === 'ferry' ? settings.ferryDays : settings.routeDays;
      const days = +p.route.travelDays > 0 ? +p.route.travelDays : base;
      add(p.route.ends[0], p.route.ends[1], { id: p.id, kind: p.kind, name: p.name, hidden, days, guessed: !(+p.route.travelDays > 0) });
    }
    if (p.kind === 'rail' && rail && p.rail?.stops?.length > 1) {
      for (let i = 1; i < p.rail.stops.length; i++) add(p.rail.stops[i - 1], p.rail.stops[i], { id: p.id, kind: 'rail', name: p.name, hidden, days: settings.railDays, guessed: true });
    }
  }
  return g;
}

/** The quickest way from one place to another (Dijkstra on days): [leg], or null if none. */
export function findPath(graph, from, to) {
  if (!from || !to || from === to) return null;
  const dist = new Map([[from, 0]]), prev = new Map(), done = new Set();
  const queue = [from];
  while (queue.length) {
    queue.sort((a, b) => dist.get(a) - dist.get(b));
    const at = queue.shift();
    if (done.has(at)) continue;
    done.add(at);
    if (at === to) break;
    for (const e of graph.get(at) || []) {
      const nd = dist.get(at) + e.leg.days + 0.001;   // a hair per leg: fewer legs win a tie
      if (nd < (dist.get(e.to) ?? Infinity)) { dist.set(e.to, nd); prev.set(e.to, e.leg); queue.push(e.to); }
    }
  }
  if (!prev.has(to)) return null;
  const legs = [];
  for (let at = to; at !== from; at = prev.get(at).from) legs.unshift(prev.get(at));
  // stop-to-stop hops on the same railway ride as one leg
  const out = [];
  for (const l of legs) {
    const last = out[out.length - 1];
    if (last && l.kind === 'rail' && last.kind === 'rail' && last.id === l.id) { last.to = l.to; last.days += l.days; last.hops = (last.hops || 1) + 1; }
    else out.push({ ...l });
  }
  return out;
}

/**
 * Sets out on a journey: road legs take longer or shorter by the pace and travel speed; rail and
 * ferries keep their time. Returns { legs (with scaled days), sum, total (whole days) }.
 */
export function plan(legs, { pace = { factor: 1 }, speed = DEFAULTS.footSpeed } = {}) {
  const road = DEFAULTS.footSpeed / (speed || DEFAULTS.footSpeed) * (pace.factor || 1);
  const scaled = legs.map(l => ({ ...l, scaled: round2(l.kind === 'route' ? l.days * road : l.days) }));
  const sum = round2(scaled.reduce((n, l) => n + l.scaled, 0));
  return { legs: scaled, sum, total: Math.max(1, Math.ceil(sum - 1e-9)) };
}
const round2 = n => Math.round(n * 100) / 100;

/** The leg the party is on after `done` days of progress (the last leg once they've arrived). */
export function legAt(legs, done) {
  let at = 0;
  for (let i = 0; i < legs.length; i++) {
    at += legs[i].scaled ?? legs[i].days;
    if (done < at - 1e-9) return i;
  }
  return legs.length - 1;
}

/** The legs a day of travel touches, from `done` to `done + span` days: [index]. */
export function legsTouched(legs, done, span = 1) {
  const out = [];
  let at = 0;
  for (let i = 0; i < legs.length; i++) {
    const start = at;
    at += legs[i].scaled ?? legs[i].days;
    if (at > done + 1e-9 && start < done + span - 1e-9) out.push(i);
  }
  return out.length ? out : [legs.length - 1];
}

/**
 * A day's progress: 1, less in obstacle weather on the road ⚠️, none if the ferry doesn't sail,
 * then half a day more or less from the travel event. Never below 0.
 */
export function progressFor(leg, weatherKey, tags = [], settings = DEFAULTS) {
  const w = weatherOf(weatherKey);
  let p = 1;
  if (leg?.kind === 'ferry' && w.noSail) p = 0;
  else if (leg?.kind === 'route' && w.slows) p = settings.slowed;
  if (leg?.kind === 'route') {
    if (tags.includes('delay')) p -= 0.5;
    if (tags.includes('ahead')) p += 0.5;
  }
  return Math.max(0, round2(p));
}
export const arrived = j => j.done >= j.sum - 1e-9;
/** Days of travel left, as whole days. */
export const daysLeft = j => Math.max(0, Math.ceil(j.sum - j.done - 1e-9));
/** Only road legs have wild encounters and rumors on the way (on a train or a ferry the party is on board). */
export const onRoad = leg => leg?.kind === 'route';

// ------------------------------------------------------------------ the road checks (Rules/08)
// ⚠️ "a Fortitude roll" and "a Physique roll": the app rolls the stat die (exploding, as every
// Stat Die) + Trainer Level, as a Skill Check with no Skill Points would.
export const statExpr = (t, stat) => `${t?.stats?.[stat] || 'd4'}! + ${+t?.level || 0}`;

/**
 * Hours on the road in an obstacle (12 for a full Travel Day), for the whole party. check(trainer, expr, why) rolls
 * and returns the total; chance(why) rolls a d100 (lightning strikes the party, so it's rolled
 * once for everyone). Returns { strikes: [{hour, chance, roll}], trainers: [{ id, name, hours,
 * damage, fainted, fails, text }] }.
 */
export function roadChecks(obstacle, trainers, { check, chance, hours: total = 12 }) {
  const strikes = [];
  if (obstacle === 'thunderstorm') {
    // ⚠️ the chance goes back to 25% after a strike
    let pct = 0;
    for (let h = 2; h <= total; h += 2) {
      pct += 25;
      const r = chance(`hour ${h}: lightning (${pct}%)`);
      if (r <= pct) { strikes.push({ hour: h, chance: pct, roll: r }); pct = 0; }
    }
  }
  const out = trainers.map(t => {
    const hours = [];
    let damage = 0, fainted = 0, fails = 0, streak = 0;
    if (obstacle === 'heat-wave' || obstacle === 'heavy-snow') {
      for (let h = 1; h <= total; h++) {
        const n = check(t, statExpr(t, 'FORT'), `hour ${h}`);
        const fail = n < 10;
        let dmg = 0;
        if (fail) { fails++; streak++; } else streak = 0;
        // ⚠️ Heavy Snow: "1 + the number of consecutive failed rolls", counting this one (2, 3, 4…)
        if (fail && obstacle === 'heavy-snow') { dmg = 1 + streak; damage += dmg; }
        if (fail && obstacle === 'heat-wave' && fails === 3 && !fainted) fainted = h;
        hours.push({ hour: h, roll: n, fail, damage: dmg });
      }
    } else if (obstacle === 'thunderstorm') {
      for (const s of strikes) {
        const n = check(t, statExpr(t, 'PHY'), `hour ${s.hour}: lightning`);
        const dmg = n <= 7 ? 6 : n < 12 ? 3 : 0;   // fail by 5 or more: 7 or less against DC 12
        if (n < 12) fails++;
        damage += dmg;
        hours.push({ hour: s.hour, roll: n, fail: n < 12, damage: dmg });
      }
    }
    const text = obstacle === 'heat-wave' ? (fainted ? `failed 3 Fortitude rolls by hour ${fainted}: Fainted (it ends after 1 hour of rest)` : `${fails} failed Fortitude roll${fails === 1 ? '' : 's'}: no effect`)
      : obstacle === 'heavy-snow' ? (damage ? `${fails} failed Fortitude roll${fails === 1 ? '' : 's'}: ${damage} damage` : 'no failed rolls: no damage')
      : !strikes.length ? 'no lightning strikes' : damage ? `struck: ${damage} damage` : 'struck, but passed every Physique roll';
    return { id: t.id, name: t.name, hours, damage, fainted, fails, text };
  });
  return { strikes, trainers: out };
}
