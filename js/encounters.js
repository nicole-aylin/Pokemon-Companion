// The encounter generator, catch helper and loot (features 7, 13 and 19): the rules, with no
// screen code, so test/encounters.html can check them.
//
// Sources:
//   RPG-Sage-Macros/Encounters.md, Item-Tables.md   the roll tables (built into the rules data as
//                                                    kind 'table' by tools/build_data.py)
//   Companion-App-Spec.md, feature 7                 the steps, the d12 Who columns, the Tasmere
//                                                    2d6 difficulty and what it sets
//   Rules/04                                         catch dice, ball dice, Health and other modifiers
//   Rules/05                                         Battle EXP bands
//
// Records:
//   encounters/{id}  { gameDate, placeId, placeName, hidden, steps: [step], band, mode, partyAvg,
//                      wild: [wild], status 'open'|'done', by, at, log: [text] }
//     a step is { key, label, roll, sides, text, chain: [{ table, roll, sides, text }] }
//     a wild Pokemon is a Pokemon sheet's fields plus { wid, maxHealth, boss, catchDie, eggMoves,
//                      outcome: ''|'caught'|'fled'|'defeated', caughtBy (trainer id), pokemonId }
//   meta/encounters  the campaign's settings (DEFAULTS below), changed by the owner
import * as C from './characters.js';

// ------------------------------------------------------------------ settings
// The difficulty steps (settled 31 Dec 2026, To-Revisit.md). An encounter has one Pokemon per
// player (the GM doesn't count). The Rank option moves their Rank from the party average by
// `rankStep`; the Number option keeps the average and adds `extra` Pokemon (at least 1 in all).
//   Easy: 1 Rank below, or one fewer · Average: the average · Hard: 1 above, or one more ·
//   Very Hard: 2 above, or two more.
export const DEFAULTS = {
  dc: 15,
  bands: [
    { key: 'easy', label: 'Easy', top: 4, rankStep: -1, extra: -1, exp: 'Easy' },
    { key: 'average', label: 'Average', top: 8, rankStep: 0, extra: 0, exp: 'Standard' },
    { key: 'hard', label: 'Hard', top: 11, rankStep: 1, extra: 1, exp: 'Difficult' },
    { key: 'very-hard', label: 'Very Hard', top: 12, rankStep: 2, extra: 2, exp: 'Difficult' },
  ],
};

/** The campaign's settings: meta/encounters over the defaults. */
export function settingsOf(camp) {
  const s = camp?.get?.('meta', 'encounters') || {};
  const bands = DEFAULTS.bands.map(b => ({ ...b, ...(s.bands || []).find(x => x.key === b.key) }));
  const rest = { ...s };
  delete rest.prize;   // older campaigns saved prize dice here; prize money is Rules/07's now (combat.js)
  return { ...DEFAULTS, ...rest, bands };
}

export const EXP = {   // Rules/05 Battle EXP: [on a win, on a loss or draw, per extra enemy Pokemon]
  Easy: [0.5, 0, 0.5], Standard: [2, 1, 0.5], Difficult: [4, 2, 1],
};

// ------------------------------------------------------------------ roll tables
/** The Sage tables from the rules data: Map lower-case name → { name, sides, rows: [{ lo, hi, text, next }] }. */
export function tablesFrom(entries) {
  const out = new Map();
  for (const e of entries || []) {
    if (e.kind !== 'table') continue;
    const name = e.row.Table;
    const key = name.toLowerCase();
    if (!out.has(key)) out.set(key, { name, sides: 0, rows: [] });
    const t = out.get(key);
    const [lo, hi = lo] = String(e.row.Roll).split('-').map(Number);
    const next = String(e.row.Result).match(/roll (\w+)\s*$/)?.[1] || null;
    t.rows.push({ lo, hi, text: e.row.Result, next });
    t.sides = Math.max(t.sides, hi);
  }
  for (const t of out.values()) t.rows.sort((a, b) => a.lo - b.lo);
  return out;
}

export const rowFor = (table, n) => table.rows.find(r => n >= r.lo && n <= r.hi) || null;

/**
 * The tables of cooking and crafting ingredients. 🏠 They're behind the campaign's Crafting
 * option, which is off by default: then they aren't offered, and a roll that names one rerolls.
 */
export const CRAFTING_TABLES = ['FoodItems', 'CraftingIngredients', 'Apricorns'];
/** The tables to leave out for a campaign: the crafting ones unless Crafting is on. */
export const skippedTables = crafting => (crafting ? [] : CRAFTING_TABLES);

/**
 * Rolls a table and any table its result names ("Trainer item: roll TrainerItems"), up to 6 deep.
 * `d(sides, why)` rolls one plain die. A result that names a table in `skip` is rolled again on
 * the same table (each reroll is in the chain, marked `skipped`). Returns
 * [{ table, sides, roll, text, skipped? }]: the last is the result.
 */
export function rollTable(tables, name, d, { skip = [] } = {}) {
  const chain = [];
  const skipped = new Set(skip.map(n => String(n).toLowerCase()));
  let t = tables.get(String(name).toLowerCase());
  if (!t) throw new Error(`The ${name} table isn't in this campaign's rules data. Rebuild it with tools/build_data.py and load it again.`);
  let tries = 0;
  while (t && chain.length < 6 + tries) {
    const n = d(t.sides, t.name);
    const row = rowFor(t, n);
    const step = { table: t.name, sides: t.sides, roll: n, text: row?.text || '' };
    chain.push(step);
    if (row?.next && skipped.has(row.next.toLowerCase()) && tries < 20) { step.skipped = true; tries++; continue; }
    t = row?.next ? tables.get(row.next.toLowerCase()) : null;
  }
  return chain;
}

/** The thing a table result names: "Ember Figs (Spicy) - Needs processing" → { name, note }. */
export function resultItem(text) {
  const s = String(text || '').replace(/^.*?:\s*roll \w+\s*$/, '').trim();
  const m = s.match(/^(.*?)\s+-\s+(.+)$/);
  return m ? { name: m[1].trim(), note: m[2].trim() } : { name: s, note: '' };
}

/** 🏠 A SentimentalItems result ("... - Keepsake"): it goes in a bag, but it has no price. */
export const isKeepsake = note => /^keepsake$/i.test(String(note || '').trim());

/** Whether a result is a thing to put in a bag, rather than a prompt ("A plot device"). */
export const isPrompt = name => /^(an? |the )/i.test(name) || /\bor\b/.test(name);

// ------------------------------------------------------------------ the steps
// Who (d12): what each result brings, and the list column for a wild Pokemon (feature 7)
export const WHO = [
  [5, 'common', 'A local common Pokemon', 'common'],
  [7, 'uncommon', 'A local uncommon Pokemon', 'uncommon'],
  [8, 'rare', 'A rare or unexpected/invasive Pokemon', 'rare'],
  [9, 'villain', 'A member of the Villain Team', null],
  [10, 'rival', 'A rival or wandering trainer', null],
  [11, 'civilian', 'A non-trainer, such as an archeologist, scientist, farmer etc.', null],
  [12, 'league', 'A member of the League/Ranger/League-adjacent person', null],
];
export function whoFor(n) {
  const [, key, text, column] = WHO.find(([top]) => n <= top) || WHO[WHO.length - 1];
  return { key, text, column, pokemon: !!column };
}

// The d10 steps, each from the Sage table of the same name
export const D10_STEPS = [['what', 'What', 'What'], ['where', 'Where', 'Where'], ['why', 'Why', 'Why'], ['reaction', 'Reaction', 'Reaction']];

/** Encounter check: 1d20 against the DC (feature 7). */
export const checkPasses = (n, dc) => n >= dc;

/** Tasmere rarity d6 for a wild-only roll: 1–3 Common, 4–5 Uncommon, 6 Rare. */
export const rarityFor = n => (n <= 3 ? 'common' : n <= 5 ? 'uncommon' : 'rare');

/** The difficulty band for a 2d6 total. */
export function bandFor(total, settings = DEFAULTS) {
  return settings.bands.find(b => total <= b.top) || settings.bands[settings.bands.length - 1];
}

/** The party's average Rank: the mean of the team Pokemon's Ranks, rounded, or null with none. */
export function partyAverage(pokemon) {
  const ranks = (pokemon || []).map(p => +p.rank || 1);
  if (!ranks.length) return null;
  return Math.max(1, Math.min(10, Math.round(ranks.reduce((a, b) => a + b, 0) / ranks.length)));
}

const clampRank = r => Math.max(1, Math.min(10, r));

/**
 * What a band sets for `players` players (the GM not counted, at least 1): mode 'rank' (one
 * Pokemon per player, Rank moved) or 'number' (the average Rank, Pokemon added or taken away).
 */
export function plan(band, mode, avg, players = 1) {
  const base = avg || 1, n = Math.max(1, Math.trunc(+players) || 1);
  if (mode === 'number') return { count: Math.max(1, Math.min(12, n + (+band.extra || 0))), rank: clampRank(base) };
  return { count: n, rank: clampRank(base + (+band.rankStep || 0)) };
}

// Species that live in groups default to Number (feature 7). ⚠️ The dex has no "lives in packs"
// column, so this reads its Pokedex and Environment text.
const GROUP_WORDS = /\b(packs?|herds?|flocks?|swarms?|schools?|colon(?:y|ies)|troops?|pods?|hives?|gangs?|in groups)\b/i;
export const livesInGroups = row => GROUP_WORDS.test(`${row?.Pokedex || ''} ${row?.Environment || ''} ${row?.Title || ''}`);

/**
 * Picks a wild Pokemon from a list column with d6 rows: the GM's list for the place is the only
 * weighting. A blank slot rerolls on the same column. Returns { species, marks, rolls: [n], error }.
 */
export function pickWild(lists, column, d) {
  const col = lists?.[column];
  if (!col) return { species: null, rolls: [], error: 'This place has no wild Pokemon list.' };
  if (!col.some(s => s?.species)) return { species: null, rolls: [], error: `The ${column} column of this list is empty.` };
  const rolls = [];
  const rollRow = () => {
    let n, slot, tries = 0;
    do { n = d(6, `${column} row`); rolls.push(n); slot = col[n - 1]?.species ? col[n - 1] : null; } while (!slot && ++tries < 40);
    return slot;
  };
  const slot = rollRow();
  return { species: slot?.species || null, marks: slot?.marks || '', rolls, error: slot ? '' : 'Only blank slots came up.' };
}

/**
 * Rolls a wild Pokemon's sheet (Rules/04 generation, egg moves included). `row` is its dex row. Returns { wild, log }.
 */
export function generate(row, rank, d, { tera = false, boss = false } = {}) {
  const info = C.speciesInfo(row);
  const { fields, log } = C.rollNewPokemon(info, d, { tera });
  const wild = {
    wid: Math.random().toString(36).slice(2, 10), species: info.name, rank, types: info.types, base: info.base,
    growth: info.growth, ability: '', speciesSkill: info.speciesSkill, catchDie: info.catchDie, eggMoves: 0,
    status: [], boss, outcome: '', moves: ['', '', '', ''], ...fields,
  };
  wild.maxHealth = C.pokemonMaxHealth(wild);
  wild.health = wild.maxHealth;
  return { wild, log };
}

// ------------------------------------------------------------------ catching (Rules/04)
const DIE = /d\d+/i;

/**
 * Reads a ball's "Ball Die 🏠" text into { auto, base, cond, condText, graduated, steps }.
 *  - "d6"                                     base d6
 *  - "d4, or d10 if used on a Sleeping ..."   base d4, cond d10 with its condition
 *  - "Automatic catch"                        auto
 *  - the Heavy Ball: steps [[die, text]]      the table picks the step (weight)
 *  - the Timer Ball: graduated 'timer'        +1 die size per 3 rounds, to d10
 */
export function ballInfo(text) {
  const t = String(text || '').replace(/⚠️/g, '').trim();
  if (/automatic/i.test(t)) return { auto: true, base: null, cond: null, text: t };
  const base = t.match(DIE)?.[0] || 'd4';
  if (/every 3 rounds/i.test(t)) return { auto: false, base, cond: null, graduated: 'timer', max: t.match(/maximum of (d\d+)/i)?.[1] || 'd10', text: t };
  if (/weighs/i.test(t)) {
    const steps = t.split(/,\s*/).map(s => [s.match(DIE)?.[0], s.replace(DIE, '').replace(/^\s*if\s*/i, '').trim()]).filter(([die]) => die);
    return { auto: false, base, cond: null, graduated: 'steps', steps, text: t };
  }
  const m = t.match(/or (d\d+) if (.+)$/i);
  return { auto: false, base, cond: m ? m[1] : null, condText: m ? m[2].trim() : '', text: t };
}

/** The Timer Ball's die after a number of rounds: one size up for every 3 rounds, to its maximum. */
export function timerDie(info, rounds) {
  let die = info.base;
  for (let i = 0; i < Math.floor((+rounds || 0) / 3); i++) {
    if (C.dieMax(die) >= C.dieMax(info.max)) break;
    die = C.stepDie(die, 1);
  }
  return die;
}

/** A ball's column in an items row (the Ball Die column), or ''. */
export function ballDieText(row) {
  const k = Object.keys(row || {}).find(c => /^Ball Die/i.test(c));
  return k ? row[k] : '';
}

/** Extra Friendship from the ball (Friend Ball +1, Luxury Ball +2), from its Effect text. */
export function ballFriendship(row) {
  const m = String(row?.Effect || '').match(/gains an additional (\d+|a|an)?\s*Friendship/i);
  if (!m) return 0;
  return /^\d+$/.test(m[1] || '') ? +m[1] : 1;
}
export const ballHeals = row => /fully restores/i.test(row?.Effect || '');

/**
 * The Health Modifier (Rules/04): above 75% can't be caught, 75–50% +2, 50–25% +1, 25–0% +0.
 * ⚠️ A boundary (exactly 50% or 25%) takes the higher modifier, as the table lists 75–50 first.
 */
export function healthMod(cur, max) {
  const pct = max > 0 ? (Math.max(0, cur) / max) * 100 : 0;
  if (pct > 75) return { mod: 0, cannot: true, pct };
  if (pct >= 50) return { mod: 2, cannot: false, pct };
  if (pct >= 25) return { mod: 1, cannot: false, pct };
  return { mod: 0, cannot: false, pct };
}

/** Every modifier on the Pokemon's roll: [[label, value]], its total, and whether it can be caught. */
export function catchMods(w, { extra = 0, other = 0 } = {}) {
  const max = +w.maxHealth || C.pokemonMaxHealth(w);   // older records may lack maxHealth
  const h = healthMod(w.health === undefined || w.health === '' ? max : +w.health, max);
  const parts = [[`Health ${Math.round(h.pct)}%`, h.mod]];
  if ((w.status || []).length || +w.health <= 0) parts.push(['Status condition', -1]);
  if (w.boss) parts.push(['Boss', 2]);
  if (+extra) parts.push([`${extra} more conscious enemy Pokemon`, +extra]);
  if (+other) parts.push(['Other', +other]);
  return { parts, total: parts.reduce((n, [, v]) => n + v, 0), cannot: h.cannot };
}

/** The species' Catch Die as an expression: "d20 + 5" → "d20+5". Blank → d10. */
export const catchDieExpr = die => (String(die || '').trim() || 'd10').replace(/\s+/g, '');

/** Every face and its odds for an expression of plain dice and numbers ("2d4+3"): Map total → p. */
function spread(expr) {
  let dist = new Map([[0, 1]]);
  for (const m of String(expr).replace(/\s+/g, '').matchAll(/([+-]?)(?:(\d*)d(\d+)|(\d+))/g)) {
    const sign = m[1] === '-' ? -1 : 1;
    const faces = m[3] ? Array.from({ length: +m[3] }, (_, i) => i + 1) : [+m[4]];
    for (let k = 0; k < (m[3] ? +(m[2] || 1) : 1); k++) {
      const next = new Map();
      for (const [v, p] of dist) for (const f of faces) next.set(v + sign * f, (next.get(v + sign * f) || 0) + p / faces.length);
      dist = next;
    }
  }
  return dist;
}

/** The chance (0..1) that the trainer's roll is equal to or higher than the Pokemon's. */
export function catchChance(trainerExpr, pokemonExpr) {
  const a = spread(trainerExpr), b = spread(pokemonExpr);
  let p = 0;
  for (const [x, px] of a) for (const [y, py] of b) if (x >= y) p += px * py;
  return p;
}

/** A caught wild Pokemon as a Pokemon sheet for a trainer. */
export function toSheet(w, trainer, { friendship = 2, place = 'team', heal = false } = {}) {
  const { wid, maxHealth, boss, catchDie, eggMoves, outcome, caughtBy, pokemonId, ...fields } = w;
  return {
    ...fields, owner: trainer.owner, trainerId: trainer.id, place, order: Date.now(), at: Date.now(),
    nickname: '', exp: C.GROWTH[w.growth || 'Standard'][(+w.rank || 1) - 1], vitamins: [], heldItem: '',
    teraUsed: false, notes: eggMoves ? `Egg moves: ${eggMoves} to pick.` : '',
    companion: { kind: 'friendship', points: friendship },
    health: heal ? maxHealth : Math.max(0, +w.health), status: heal ? [] : (w.status || []),
  };
}

// ------------------------------------------------------------------ loot

/** The pieces of a roll for the roll log, from plain table dice: d(sides) results in order. */
export function recorder(roll) {
  const rolls = [];
  const d = (sides, why) => { const r = roll(`d${sides}`); rolls.push({ sides, why, r }); return r.total; };
  return { d, rolls };
}
