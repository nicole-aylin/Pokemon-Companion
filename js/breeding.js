// Breeding, eggs, and buying and selling Pokemon and eggs (feature 32): the rules, with no screen
// code, so test/breeding.html can check them.
//
// Sources:
//   Rules/04  Breeding Pokemon (Breeding Pairs, the weekly 1d20, the Downtime Day, the Egg's
//             species, Egg Cycle, 1d6 + 1 days to battle-ready), Generating a Pokemon, and
//             Buying and Selling Pokemon (the four price tables)
//
// Records:
//   eggs/{id}      { owner, trainerId, species, speciesGuessed, mother { id, species }, father { id,
//                    species }, laid (iso), cycle (days), hatchOn (iso), source 'bred'|'bought'|'found',
//                    price, status 'egg'|'hatched'|'sold', pokemonId, hatchedOn, readyOn, soldFor,
//                    notes, by, at }
//   breeding/{trainer id}  { owner, trainerId, checks: [{ week, date, at, pairs: [{ motherId, fatherId,
//                    roll, dc, eggId }] }] }   one weekly check per week (Monday to Sunday)
//   activities     a Downtime Day for a pair is an activity of type 'breeding' with { motherId,
//                    fatherId } (activities.js), so taking it back on the Calendar takes it back here
//   pokemon        a hatched Pokemon has readyOn: the day it can battle and be trained
import * as C from './characters.js';
import { evolutionOptions, addDays } from './days.js';

// ------------------------------------------------------------------ egg groups and pairs
const NO_EGGS = /^(no eggs discovered|undiscovered|none|-)$/i;
const FIX = { faity: 'Fairy' };   // a typo in the standard Pokedex

/** A dex row's egg groups, as a list. "No Eggs Discovered" gives none. */
export function eggGroups(row) {
  const raw = String(row?.['Egg Group(s)'] ?? row?.['Egg Groups'] ?? '');
  return raw.split(/[,.;/]/).map(s => s.trim()).filter(Boolean).map(s => FIX[s.toLowerCase()] || s).filter(s => !NO_EGGS.test(s));
}

/** Friendship points (0 if the Pokemon has Rage or Fear instead). */
export const friendshipOf = p => (!p?.companion || p.companion.kind === 'friendship' ? +p?.companion?.points || 0 : 0);

export const MOTHER_MIN = 6;   // "at least 6 Friendship"
export const FATHER_MORE_THAN = 6;   // "more than 6 Friendship"

/** 🏠 Whether a Pokemon is a Ditto (its species, or the Ditto egg group). */
export const isDitto = (p, row) => /^ditto\b/i.test(String(p?.species || '')) || eggGroups(row).some(g => /^ditto$/i.test(g));
const genderless = p => /^genderless$/i.test(String(p?.gender || ''));

/**
 * Why a Pokemon can't be the parent whose species the Egg holds (the female, or the partner of a
 * Ditto), or '' if it can (it still needs a mate).
 */
export function motherProblem(p, row) {
  if (isDitto(p, row)) return 'a Ditto is always the other parent';
  if (!['Female', 'Male'].includes(p.gender) && !genderless(p)) return 'no gender set';
  if (friendshipOf(p) < MOTHER_MIN) return `needs ${MOTHER_MIN} Friendship (has ${friendshipOf(p)})`;
  if (!eggGroups(row).length) return 'its species has no egg group';
  return '';
}
/**
 * Whether `male` is an eligible mate for `mother`: more than 6 Friendship, and either a male
 * sharing an egg group with a female, or 🏠 a Ditto with any Pokemon that has an egg group (a
 * genderless or male one only with Ditto; two Ditto can't breed).
 */
export function canMate(mother, mRow, male, fRow) {
  if (!male || male.id === mother.id) return false;
  if (friendshipOf(male) <= FATHER_MORE_THAN) return false;
  if (isDitto(mother, mRow) || !eggGroups(mRow).length) return false;
  if (isDitto(male, fRow)) return true;
  if (mother.gender !== 'Female' || male.gender !== 'Male') return false;
  const groups = new Set(eggGroups(mRow));
  return eggGroups(fRow).some(g => groups.has(g));
}

/**
 * The Breeding Pairs on a team (Pokemon in the party, not the box). Each female is paired with
 * her eligible mate of highest Friendship who isn't already in another pair (a male of her egg
 * group, or a Ditto). Then 🏠 each genderless Pokemon, and each male left over, may pair with a
 * Ditto still free. `dex(species)` gives a dex row.
 * Returns { pairs: [{ mother, father, mates }], notes: [{ p, why }] }.
 */
export function breedingPairs(team, dex) {
  const party = team.filter(p => p.place !== 'box');
  const used = new Set();
  const pairs = [], notes = [];
  const byFr = (a, b) => friendshipOf(b) - friendshipOf(a) || String(a.id).localeCompare(String(b.id));
  const pairUp = (m, why0) => {
    const why = motherProblem(m, dex(m.species));
    if (why) { notes.push({ p: m, why }); return; }
    const mates = party.filter(x => canMate(m, dex(m.species), x, dex(x.species))).sort(byFr);
    const father = mates.find(x => !used.has(x.id));
    if (!father) { if (why0) notes.push({ p: m, why: mates.length ? `${m.gender === 'Female' ? 'her' : 'its'} eligible mates are all in other pairs` : why0 }); return; }
    used.add(father.id); used.add(m.id);
    pairs.push({ mother: m, father, mates });
  };
  for (const m of party.filter(p => p.gender === 'Female' && !isDitto(p, dex(p.species))).sort(byFr)) {
    pairUp(m, `no male on the team shares an egg group and has more than ${FATHER_MORE_THAN} Friendship, and no Ditto has`);
  }
  for (const m of party.filter(p => genderless(p) && !isDitto(p, dex(p.species))).sort(byFr)) {
    if (!eggGroups(dex(m.species)).length) { notes.push({ p: m, why: 'its species is in No Eggs Discovered' }); continue; }
    pairUp(m, `a genderless Pokemon breeds only with a Ditto that has more than ${FATHER_MORE_THAN} Friendship`);
  }
  if (party.some(p => isDitto(p, dex(p.species)) && !used.has(p.id))) {
    for (const m of party.filter(p => p.gender === 'Male' && !used.has(p.id) && !isDitto(p, dex(p.species)) && friendshipOf(p) >= MOTHER_MIN && eggGroups(dex(p.species)).length).sort(byFr)) pairUp(m, '');
  }
  return { pairs, notes };
}

// ------------------------------------------------------------------ the weekly check
export const DC = 20;           // 1d20: a 20 lays an Egg (5%)
export const DOWNTIME_DC = 15;  // after a Downtime Day with that partner

/**
 * The Downtime Day that counts for this week's check: the latest 'breeding' activity of the
 * trainer since their last check (they don't stack). Returns the activity or null.
 */
export function downtimeFor(activities, trainerId, lastCheckAt = 0) {
  return activities.filter(a => a.type === 'breeding' && a.trainerId === trainerId && (a.at || 0) > lastCheckAt)
    .sort((a, b) => (b.at || 0) - (a.at || 0))[0] || null;
}

/**
 * What one pair rolls against: DC 15 and a guaranteed father if a Downtime Day was spent with
 * this mother and a partner who is still one of her eligible mates; else DC 20 with her pair's father.
 */
export function checkFor(pair, downtime) {
  if (downtime && downtime.motherId === pair.mother.id) {
    const partner = pair.mates.find(x => x.id === downtime.fatherId);
    if (partner) return { dc: DOWNTIME_DC, father: partner, downtime: true };
  }
  return { dc: DC, father: pair.father, downtime: false };
}

// ------------------------------------------------------------------ the Egg
/**
 * The earliest evolutionary stage of a species. The Tasmere dex names what each species evolves
 * into ("Rank 3 - Ivysaur"), so the chain can be walked back. The standard Pokedex doesn't, so
 * there the mother's own species is returned with guessed: true, for the table to correct.
 * `rows` is every dex row. Returns { species, guessed }.
 */
export function earliestStage(species, rows) {
  const prev = new Map();
  let named = false;
  for (const r of rows) {
    const name = r['Pokemon Name'];
    for (const o of evolutionOptions(r['Evolution Rank'] ?? r['Evolution Prerequisite'] ?? '')) {
      if (o.into) { named = true; if (!prev.has(o.into)) prev.set(o.into, name); }
    }
  }
  let s = species;
  const seen = new Set([s]);
  while (prev.has(s) && !seen.has(prev.get(s))) { s = prev.get(s); seen.add(s); }
  return { species: s, guessed: !named };
}

/** A species' Egg Cycle in days ("20 Days" or "20"), or null. */
export function eggCycle(row) {
  const n = parseInt(String(row?.['Egg Cycle'] ?? ''), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** A new Egg record laid on `iso` (without id, owner or trainer). */
export function newEgg({ species, guessed = false, mother = null, father = null, iso, cycle, source = 'bred', price = 0 }) {
  return {
    species: species || '', speciesGuessed: !!guessed, mother, father, laid: iso, cycle: cycle ?? null,
    hatchOn: cycle ? addDays(iso, cycle) : '', source, price, status: 'egg', pokemonId: null, notes: '',
  };
}

export const canHatch = (egg, today) => egg.status === 'egg' && !!egg.species && !!egg.hatchOn && egg.hatchOn <= today;

/** Days it takes a hatched Pokemon to be able to battle and train: 1d6 + 1. */
export const READY_EXPR = '1d6 + 1';
export const READY_FRIENDSHIP = 2;   // 🏠 Rules/04: a hatched Pokemon starts at Rank 1 with 2 Friendship

// ------------------------------------------------------------------ prices (Rules/04)
const RARITY = { common: 'Common', uncommon: 'Uncommon', rare: 'Rare', 'very rare': 'Very Rare', 'ultra rare': 'Ultra Rare' };
/** The price table's rarity for a dex rarity, or null (Special, Pseudo, Fossil: no price listed). */
export function priceRarity(r) {
  return RARITY[String(r || '').trim().toLowerCase()] || null;
}
export const REGIONS = [['local', 'Local', 1], ['non-local', 'Non-Local', 2], ['distant', 'Distant', 4]];
const regionX = k => (REGIONS.find(r => r[0] === k) || REGIONS[0])[2];

const BUY_BASE = { Common: 1000, Uncommon: 3000, Rare: 5000, 'Very Rare': 7000, 'Ultra Rare': 20000 };
const SELL_BASE = { Common: 500, Uncommon: 1000, Rare: 3000, 'Very Rare': 5000, 'Ultra Rare': 12000 };
const EGG_BUY = { base: 500, Common: 250, Uncommon: 1500, Rare: 3000, 'Very Rare': 4500, 'Ultra Rare': 14000 };
const EGG_SELL = { base: 300, Common: 100, Uncommon: 1000, Rare: 2000, 'Very Rare': 3000, 'Ultra Rare': 8000 };
const SIZE_X = { 'Above Average': 1.5, 'Below Average': 1.5, Pygmy: 3, Alpha: 3, King: 10 };

/**
 * Totals a price: base × every multiplier, then the flat additions (🏠 Rules/04: a +500 is never
 * multiplied). `base` may be typed: a Special, Pseudo or Fossil Pokemon's agreed base price.
 */
function total(base, parts) {
  if (!Number.isFinite(base) || base <= 0) return { total: null, parts };
  let x = base;
  for (const p of parts) if (p.times) x *= p.times;
  for (const p of parts) if (p.plus) x += p.plus;
  return { total: Math.round(x), parts };
}

/**
 * Buying a Pokemon. o: { rarity, base (typed, if the rarity has no price), region, nature (bool),
 * ability 'random'|'specific'|'hidden', eggMove 'none'|'random'|'specific', size ('random' or a size),
 * gender (bool), teraSpecific, teraUncommon (bool), times (an agreed extra multiplier, e.g. lineage) }.
 */
export function buyPokemonPrice(o) {
  const tier = priceRarity(o.rarity);
  const base = tier ? BUY_BASE[tier] : +o.base;
  const parts = [{ label: tier ? `${tier} base` : 'Base (typed)', base }];
  if (regionX(o.region) > 1) parts.push({ label: REGIONS.find(r => r[0] === o.region)[1], times: regionX(o.region) });
  if (o.nature) parts.push({ label: 'Specific nature', times: 1.5 });
  if (o.ability === 'specific') parts.push({ label: 'Specific ability', times: 1.5 });
  if (o.ability === 'hidden') parts.push({ label: 'Hidden Ability', times: 3 });
  if (o.eggMove === 'random') parts.push({ label: 'Random egg move', times: 2 });
  if (o.eggMove === 'specific') parts.push({ label: 'Specific egg move', times: 4 });
  if (SIZE_X[o.size]) parts.push({ label: o.size, times: SIZE_X[o.size] });
  if (o.gender) parts.push({ label: 'Specific gender', plus: 500 });
  if (o.teraSpecific) parts.push({ label: 'Specific natural Tera Type', plus: 500 });
  if (o.teraUncommon) parts.push({ label: 'Uncommon natural Tera Type', plus: 2000 });
  if (+o.times > 1) parts.push({ label: 'Agreed (lineage)', times: +o.times });
  return { ...total(base, parts), tier, available: !!tier || +o.base > 0 };
}

/** Selling a Pokemon. o: { rarity, base, region, hidden (bool), eggMoves (bool), size, teraSpecific, teraUncommon, times }. */
export function sellPokemonPrice(o) {
  const tier = priceRarity(o.rarity);
  const base = tier ? SELL_BASE[tier] : +o.base;
  const parts = [{ label: tier ? `${tier} base` : 'Base (typed)', base }];
  if (regionX(o.region) > 1) parts.push({ label: REGIONS.find(r => r[0] === o.region)[1], times: regionX(o.region) });
  if (o.hidden) parts.push({ label: 'Hidden Ability', times: 1.5 });
  if (o.eggMoves) parts.push({ label: 'Egg moves', times: 4 });
  if (SIZE_X[o.size]) parts.push({ label: o.size, times: SIZE_X[o.size] });
  if (o.teraSpecific) parts.push({ label: 'Specific natural Tera Type', plus: 500 });
  if (o.teraUncommon) parts.push({ label: 'Uncommon natural Tera Type', plus: 2000 });
  if (+o.times > 1) parts.push({ label: 'Agreed (lineage)', times: +o.times });
  return { ...total(base, parts), tier, available: !!tier || +o.base > 0 };
}

/**
 * Buying or selling an Egg: the base, plus the matching parent species' rarity, which is doubled
 * for a non-local species and ×4 for a distant one (🏠 Rules/04: Non-Local and Distant multiply
 * that part only, not the base).
 * o: { rarity ('' for no matching species), region, times }.
 */
export function eggPrice(o, selling = false) {
  const t = selling ? EGG_SELL : EGG_BUY;
  const parts = [{ label: 'Base', base: t.base }];
  const tier = priceRarity(o.rarity);
  if (o.rarity && !tier) return { total: null, parts, tier, available: false };
  if (tier) parts.push({ label: `Matching ${tier} parent species${regionX(o.region) > 1 ? ` (${REGIONS.find(r => r[0] === o.region)[1]} ×${regionX(o.region)})` : ''}`, plus: t[tier] * regionX(o.region) });
  let x = t.base + (tier ? t[tier] * regionX(o.region) : 0);
  if (+o.times > 1) { parts.push({ label: 'Agreed (lineage)', times: +o.times }); x *= +o.times; }
  return { total: Math.round(x), parts, tier, available: true };
}

export const priceText = r => (r.total === null ? 'no listed price' : `P${r.total.toLocaleString()}`);
export const partsText = r => r.parts.map(p => (p.base ? `${p.label} P${p.base.toLocaleString()}` : p.times ? `${p.label} ×${p.times}` : `${p.label} +P${p.plus.toLocaleString()}`)).join(', ');

/** A Pokemon's selling factors from its sheet and dex row. */
export function sellFactors(p, row) {
  const info = C.speciesInfo(row);
  return {
    rarity: info?.rarity || '', hidden: !!(info?.hidden && p.ability && p.ability === info.hidden),
    eggMoves: /egg move/i.test(p.notes || '') || (+p.eggMoves || 0) > 0, size: p.size || 'Average',
  };
}
