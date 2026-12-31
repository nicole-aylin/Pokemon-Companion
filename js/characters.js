// Character rules: trainers, Pokemon, the inventory ledger and progress (features 1, 2 and 20).
//
// Rules sources (Rules/ is canonical):
//   Rules/02  trainer stats (15-point buy, no d20), Health, skills and Skill Points, Training
//             Limit, Advancement, Fame Track, Honour
//   Rules/03  Pokemon stats, Health, skills, natures, Companion Points, Vitamins
//   Rules/04  generating a Pokemon (size, nature, ability, gender, skills, Tera Type)
//   Rules/05  growth rate tables, Rank, evolution
//   Rules/12  Contest Ribbons, stickers
//
// Records:
//   trainers/{id}  { owner (email), name, archetypes [], stats {FORT,PHY,EDU,AWR,CHA}, level,
//                    skills {skill: points}, typeSpecs [{type, points}], specs [{name, points, free?, from?}]
//                    (🏠 non-type specializations), health, honour, fame {league, contest, public},
//                    badges [{type, name, gym, date}], ribbons [{name, hall, hallId, category, date}]
//                    (category: Cool, Beauty, Cute, Clever, Tough or ''), grandFestival, stickers [],
//                    teraOrb, fatigue, dex {seen [], caught []}, status [] }
//   pokemon/{id}   { owner, trainerId, place 'team'|'box', order, species, nickname, rank, exp,
//                    growth, types [], teraType, base {hp,atk,def,spa,spd,spe}, nature, vitamins [],
//                    ability, moves [4], gender, shiny, size, speciesSkill, randomSkill,
//                    companion {kind, points}, heldItem, health, status [], teraUsed, notes,
//                    sizeClass (for rations; blank = from the dex), careDays [iso], evolvedAtRank,
//                    movesPending (Ranked up: may swap moves) }
//   ledger/{id}    { holder (trainer id or 'stash'), item, qty, money, reason, note, gameDate,
//                    reverses (id), by, at }  append-only: undo writes a reversing entry
//                    An opening balance (reason 'rollup', upTo, items {name: qty}) replaces a
//                    holder's entries from before upTo: see liveLedger.

// ------------------------------------------------------------------ dice sizes
export const DICE = [4, 6, 8, 10, 12, 14, 16, 18, 20];
export const dieMax = d => +String(d || '').replace(/^d/i, '') || 0;
export const dieName = n => (n ? `d${n}` : '');
/** One die size up (+1) or down (−1), within d4..d20. */
export function stepDie(d, by) {
  const i = DICE.indexOf(dieMax(d));
  if (i < 0) return d;
  return dieName(DICE[Math.max(0, Math.min(DICE.length - 1, i + by))]);
}

// ------------------------------------------------------------------ trainers (Rules/02)
export const TRAINER_STATS = [
  ['FORT', 'Fortitude'], ['PHY', 'Physique'], ['EDU', 'Education'], ['AWR', 'Awareness'], ['CHA', 'Charm'],
];
export const POINT_COST = { 4: 1, 6: 2, 8: 3, 10: 4, 12: 5 };   // 🏠 15-point buy, no d20
export const POINT_BUY = 15;
export const pointsSpent = stats => TRAINER_STATS.reduce((n, [k]) => n + (POINT_COST[dieMax(stats?.[k])] || 0), 0);

export const SKILLS = [
  ['Athletics', ['FORT', 'PHY']], ['Bluff', ['CHA', 'FORT']], ['Crafting', ['PHY', 'EDU']],
  ['Empathy', ['AWR', 'CHA']], ['Flair', ['PHY', 'CHA']], ['Geography', ['EDU']],
  ['Handling', ['AWR', 'EDU']], ['History', ['EDU']], ['Intimidate', ['CHA', 'PHY']],
  ['Medicine', ['EDU']], ['Persuade', ['AWR', 'CHA']], ['Pokemon Lore', ['EDU']],
  ['Observe', ['AWR']], ['Stealth', ['PHY']], ['Subtlety', ['PHY', 'AWR']],
  ['Technology', ['EDU']], ['Tracking', ['AWR', 'EDU']],
].sort((a, b) => a[0].localeCompare(b[0]));   // alphabetical (the Rules/02 table puts Observe after Pokemon Lore)
export const SKILL_MAX = 10;
/** Skill Points to spend: 6 at creation, plus 3 per Trainer Level. */
export const skillPointsAvailable = level => 6 + 3 * (+level || 0);
/** A free specialization point doesn't come out of the Skill Points (Scholar's Studious, Traveller's
 *  Foreign Knowledge: see FREE_SPEC_ARCHETYPES). */
export const skillPointsSpent = t =>
  Object.values(t.skills || {}).reduce((n, v) => n + (+v || 0), 0)
  + [...(t.typeSpecs || []), ...(t.specs || [])].reduce((n, s) => n + Math.max(0, (+s.points || 0) - (+s.free || 0)), 0);
/** Archetypes that start with a free point in an Other Specialization, and what it covers. */
export const FREE_SPEC_ARCHETYPES = {
  Scholar: 'Studious: an academic area (not a Pokemon type)',
  Traveller: 'Foreign Knowledge: your home region\'s Pokemon',
};

/** Gives a trainer the free Other Specialization point of each Scholar or Traveller Archetype they
 *  have, and takes it back from one they no longer have (a blank 1-point row is removed; a named one
 *  stays, its points now coming out of the Skill Points). Changes t in place; true if it changed. */
export function syncFreeSpecs(t) {
  const arch = new Set((t.archetypes || []).filter(a => FREE_SPEC_ARCHETYPES[a]));
  let specs = [...(t.specs || [])], changed = false;
  for (const a of arch) if (!specs.some(s => s.free && s.from === a)) { specs.push({ name: '', points: 1, free: 1, from: a }); changed = true; }
  specs = specs.flatMap(s => {
    if (!s.free || arch.has(s.from)) return [s];
    changed = true;
    const points = Math.max(0, (+s.points || 0) - (+s.free || 0));
    if (!String(s.name || '').trim() && !points) return [];
    const { free, from, ...rest } = s;
    return [{ ...rest, points }];
  });
  if (changed) t.specs = specs;
  return changed;
}

/**
 * How many times an archetype ability can be used, read from its text: { max, per, how } or null when
 * it gives no limit. per is 'battle', 'day' or 'session' (a limit with no period is read as per battle,
 * as the battle abilities mean). how says where max came from, e.g. "Training Limit".
 */
export function abilityUses(text, t = {}) {
  const s = String(text || '');
  const tl = trainingLimit(t.level), lvl = +t.level || 0;
  const perOf = rest => /\b(session)\b/i.test(rest) ? 'session' : /\b(day)\b/i.test(rest) ? 'day' : 'battle';
  // "a number of times (or of Pokemon) equal to …"
  let m = s.match(/a number of (?:times|pokemon)([^.]*)/i);
  if (m) {
    const r = m[1];
    if (/half of (?:your|their) (?:Training Limit|TL)/i.test(r)) return { max: Math.ceil(tl / 2), per: perOf(r), how: 'half the Training Limit, rounded up' };
    if (/(?:Training Limit|\bTL\b)/i.test(r)) return { max: tl, per: perOf(r), how: 'Training Limit' };
    if (/\bLevel\b/i.test(r)) return { max: lvl, per: perOf(r), how: 'Trainer Level' };
  }
  m = s.match(/\b(once|twice|thrice)\s+(?:per|each)\s+([^.,;]+)/i);
  if (m) return { max: { once: 1, twice: 2, thrice: 3 }[m[1].toLowerCase()], per: perOf(m[2]), how: m[1].toLowerCase() };
  return null;
}

export const trainerMaxHealth = t => 5 + dieMax(t.stats?.PHY);
export const trainerDeathAt = t => -Math.floor(dieMax(t.stats?.PHY) / 2);
export function trainingLimit(level) {
  const l = +level || 0;
  return l >= 9 ? 6 : l >= 7 ? 5 : l >= 5 ? 4 : l >= 3 ? 3 : l >= 1 ? 2 : 1;
}
/** Archetypes a trainer may have: 1, plus one at level 4 and one at level 8. */
export const archetypeSlots = level => 1 + (+level >= 4) + (+level >= 8);

export const FAME_TRACKS = [['league', 'League'], ['contest', 'Contest'], ['public', 'Public']];
const FAME_TIERS = [[10, 0, 'Unknown'], [25, 1, 'Local Trainer'], [50, 2, 'Rising Talent'],
  [75, 3, 'Regional Name'], [90, 4, 'Celebrity Trainer'], [100, 5, 'Living Legend']];
export function fameTier(score) {
  const s = Math.max(0, Math.min(100, +score || 0));
  const [, tier, title] = FAME_TIERS.find(([max]) => s <= max);
  return { tier, title };
}

export const RIBBONS_FOR_FESTIVAL = 5;

/** A badge's type: its own field, else the "(Type)" at the end of its gym, as older badges were saved. */
export function badgeType(b) {
  if (b?.type) return b.type;
  const m = String(b?.gym || '').match(/\(([A-Za-z]+)\)\s*$/);
  return m && TYPES.includes(m[1]) ? m[1] : '';
}

/**
 * Checks an archetype's Pre-reqs against the trainer. Returns { ok: true|false|null, notes [] }:
 * null when part of it can't be checked by the app (the table decides).
 */
export function checkArchetype(prereq, t, team = []) {
  const p = String(prereq || '').trim();
  if (!p || /^none$/i.test(p)) return { ok: true, notes: [] };
  const notes = [];
  let ok = true, unknown = false;
  for (const part of p.split(/,\s*/)) {
    let m;
    if ((m = part.match(/(\d+)\s+Contest Ribbons?/i))) {
      const have = (t.ribbons || []).length;
      if (have < +m[1]) { ok = false; notes.push(`needs ${m[1]} Contest Ribbons (has ${have})`); }
    } else if ((m = part.match(/(?:at least\s+)?(\d+)\s+Gym Badges?/i))) {
      const have = (t.badges || []).length;
      if (have < +m[1]) { ok = false; notes.push(`needs ${m[1]} Gym Badges (has ${have})`); }
    } else if ((m = part.match(/^Rank\s+(\d+)$/i))) {
      // ⚠️ archetype "Rank N" read as Trainer Level N (archetypes are gained at levels 4 and 8)
      if ((+t.level || 0) < +m[1]) { ok = false; notes.push(`needs Trainer Level ${m[1]} (is ${+t.level || 0})`); }
    } else if ((m = part.match(/at least\s+(\d+)\s+pokemon of (?:one|that) type in your active team/i))) {
      const counts = {};
      for (const pk of team) for (const ty of pk.types || []) counts[ty] = (counts[ty] || 0) + 1;
      const best = Math.max(0, ...Object.values(counts));
      if (best < +m[1]) { ok = false; notes.push(`needs ${m[1]} team Pokemon of one type (best is ${best})`); }
    } else if (/Tasmere/i.test(part)) {
      // a setting requirement: the caller passes the campaign's setting in t._setting
      if (t._setting && t._setting !== 'tasmere') { ok = false; notes.push('Tasmere games only'); }
    } else {
      unknown = true; notes.push(`check by hand: ${part}`);
    }
  }
  return { ok: ok ? (unknown ? null : true) : false, notes };
}

// ------------------------------------------------------------------ Pokemon (Rules/03, 04, 05)
export const POKE_STATS = [
  ['hp', 'HP'], ['atk', 'Attack'], ['def', 'Defense'], ['spa', 'Sp. Atk'], ['spd', 'Sp. Def'], ['spe', 'Speed'],
];
export const TYPES = ['Normal', 'Fire', 'Water', 'Electric', 'Grass', 'Ice', 'Fighting', 'Poison', 'Ground',
  'Flying', 'Psychic', 'Bug', 'Rock', 'Ghost', 'Dragon', 'Dark', 'Steel', 'Fairy'];
export const TERA_TYPES = [...TYPES, 'Stellar'];
/** Colour and symbol for each type, for the badge case. */
export const TYPE_LOOK = {
  Normal: ['#a8a77a', '⭐'], Fire: ['#ee8130', '🔥'], Water: ['#6390f0', '💧'], Electric: ['#f7d02c', '⚡'],
  Grass: ['#7ac74c', '🌿'], Ice: ['#96d9d6', '❄️'], Fighting: ['#c22e28', '👊'], Poison: ['#a33ea1', '☠️'],
  Ground: ['#e2bf65', '⛰️'], Flying: ['#a98ff3', '🕊️'], Psychic: ['#f95587', '🔮'], Bug: ['#a6b91a', '🐛'],
  Rock: ['#b6a136', '🗿'], Ghost: ['#735797', '👻'], Dragon: ['#6f35fc', '🐉'], Dark: ['#705746', '🌙'],
  Steel: ['#b7b7ce', '⚙️'], Fairy: ['#d685ad', '✨'],
};

// Natures (Rules/03): first d6 raises that stat one size, second d6 lowers one
const NATURE_ORDER = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];
const NATURE_TABLE = [
  ['Playful', 'Tactful', 'Generous', 'Optimistic', 'Pragmatic', 'Resilient'],
  ['Assertive', 'Hardy', 'Lonely', 'Adamant', 'Naughty', 'Brave'],
  ['Meticulous', 'Bold', 'Docile', 'Impish', 'Lax', 'Relaxed'],
  ['Analytical', 'Modest', 'Mild', 'Bashful', 'Rash', 'Quiet'],
  ['Vibrant', 'Calm', 'Gentle', 'Careful', 'Quirky', 'Sassy'],
  ['Energetic', 'Timid', 'Hasty', 'Jolly', 'Naive', 'Serious'],
];
export const NATURES = Object.fromEntries(NATURE_TABLE.flatMap((row, i) =>
  row.map((name, j) => [name, { up: NATURE_ORDER[i], down: NATURE_ORDER[j], roll: [i + 1, j + 1] }])));
export const natureFromRoll = (a, b) => NATURE_TABLE[a - 1][b - 1];
export const VITAMIN_MAX = 5;

/** Stat dice after Nature and Vitamins. A neutral nature (same stat up and down) changes nothing. */
export function pokemonDice(p) {
  const out = {};
  for (const [k] of POKE_STATS) out[k] = p.base?.[k] || '';
  const n = NATURES[p.nature];
  if (n && n.up !== n.down) {
    if (out[n.up]) out[n.up] = stepDie(out[n.up], 1);
    if (out[n.down]) out[n.down] = stepDie(out[n.down], -1);
  }
  for (const v of (p.vitamins || []).slice(0, VITAMIN_MAX)) if (out[v]) out[v] = stepDie(out[v], 1);
  return out;
}
export const pokemonMaxHealth = p => 5 + dieMax(pokemonDice(p).hp) + (+p.rank || 1);
export const pokemonDeathAt = p => -Math.floor(dieMax(pokemonDice(p).hp) / 2);
/** Damage bonus on top of a move's Base Damage: STAB (+1) and half Rank, rounded down. */
export const damageBonus = (p, stab) => (stab ? 1 : 0) + Math.floor((+p.rank || 1) / 2);

export const GROWTH = {
  Slow: [0, 8, 24, 48, 80, 120, 168, 224, 288, 360],
  Standard: [0, 7, 21, 42, 70, 105, 147, 196, 252, 315],
  Fast: [0, 6, 18, 36, 60, 90, 126, 168, 216, 270],
};
/** Maps a dex "Leveling Rate" (game curve names) to a growth table. */
export function growthFor(rate) {
  const r = String(rate || '').toLowerCase();
  if (/slow|fluctuat/.test(r) && !/medium/.test(r)) return 'Slow';
  if (/fast|erratic/.test(r) && !/medium/.test(r)) return 'Fast';
  return 'Standard';
}
/** EXP progress: the Rank its EXP reaches, the EXP for the next Rank, and whether it can Rank up. */
export function expInfo(p) {
  const table = GROWTH[p.growth] || GROWTH.Standard;
  const exp = +p.exp || 0, rank = +p.rank || 1;
  let reached = 1;
  for (let i = 0; i < table.length; i++) if (exp >= table[i]) reached = i + 1;
  const next = rank < 10 ? table[rank] : null;
  return { reached, next, canRankUp: rank < 10 && exp >= table[rank] };
}

export const COMPANION = { friendship: 9, rage: 9, fear: 7 };
export const STARTING_FRIENDSHIP = { starter: 5, roleplay: 2, unfriendly: 0 };

export const RANDOM_SKILLS = ['Athletics', 'Bluff', 'Empathy', 'Flair', 'Intimidate', 'Observe', 'Stealth', 'Tracking', 'Geography', 'Subtlety'];
export const SIZES = [[10, 'Pygmy'], [20, 'Below Average'], [80, 'Average'], [90, 'Above Average'], [99, 'Alpha'], [100, 'King']];

/** Reads a dex row (TM Dex or Standard Pokedex) into the fields a Pokemon sheet needs. */
export function speciesInfo(row) {
  if (!row) return null;
  const g = k => row[k] ?? '';
  const t1 = g('Type1') || g('Type One'), t2 = g('Type2') || g('Type Two');
  const dice = {
    hp: g('HP'), atk: g('Attack'), def: g('Defense'),
    spa: g('Special Attack') || g('Sp. Atk'), spd: g('Special Defense') || g('Sp. Def'), spe: g('Speed'),
  };
  for (const k in dice) if (!/^d\d+$/i.test(dice[k])) dice[k] = '';
  return {
    name: g('Pokemon Name'),
    types: [t1, t2].map(x => x.trim()).filter(x => x && x !== '-' && x.toLowerCase() !== 'none'),
    base: dice,
    abilities: [g('Ability 1'), g('Ability 2'), g('Hidden Ability')].map(x => x.trim()).filter(x => x && x !== '-'),
    hidden: g('Hidden Ability').trim(),
    speciesSkill: g('Species Skill').trim(),
    growth: growthFor(g('Leveling Rate')),
    gender: g('Gender') || g('Gender Ratio'),
    evolution: g('Evolution Rank') || g('Evolution Prerequisite'),
    catchDie: g('Catch Die') || g('Capture Die'),
    rarity: g('Rarity') || g('Rarity (Lore)'),
  };
}

/** The female share (0-100) from a gender ratio such as "50/50", "87% / 13%" or "Genderless". */
function femaleShare(ratio) {
  const r = String(ratio || '');
  if (/genderless|none|unknown/i.test(r) || !r.trim()) return null;
  if (/female only|all female|100% female/i.test(r)) return 100;
  if (/male only|all male|100% male/i.test(r)) return 0;
  const nums = r.match(/\d+(\.\d+)?/g);
  if (nums && nums.length >= 2) return +nums[1];   // "male / female"
  return 50;
}

/**
 * Rolls the generation steps of Rules/04 for a species, in the rules' order: shiny, size, nature,
 * ability, egg moves, gender, random skill, Tera Type. `d` is a die roller d(sides, what, meta) → number;
 * `meta` ({ key, params }) says which step a die belongs to, so genMeaning() can say what it means.
 * Egg moves: d100, 91+ gives one, and each one rolls again (at most 4).
 * Returns the fields and a readable list of what was rolled, for the roll log.
 */
export function rollNewPokemon(info, d, { tera = true } = {}) {
  const log = [], out = {};
  const roll = (sides, what, key, params) => d(sides, what, { key, params });
  const shiny = roll(100, 'shiny', 'shiny'); out.shiny = genMeaning('shiny', [shiny]) === 'Shiny!'; log.push(`Shiny: d100 ${shiny}${out.shiny ? ' (shiny!)' : ''}`);
  const sz = roll(100, 'size', 'size'); out.size = genMeaning('size', [sz]); log.push(`Size: d100 ${sz} (${out.size})`);
  const a = roll(6, 'nature, raised stat', 'nature'), b = roll(6, 'nature, lowered stat', 'nature');
  out.nature = natureFromRoll(a, b); log.push(`Nature: 2d6 ${a}, ${b} (${out.nature})`);
  const abilities = [info.abilities[0], info.abilities.length > 2 ? info.abilities[1] : '', info.hidden];
  const ab = roll(10, 'ability', 'ability', { abilities });
  out.ability = genMeaning('ability', [ab], { abilities }).replace(/ \(Hidden Ability\)$/, '');
  if (out.ability === 'none listed') out.ability = '';
  log.push(`Ability: d10 ${ab} (${out.ability || 'none listed'})`);
  let eggMoves = 0, n;
  do { n = roll(100, 'egg move', 'egg'); if (n >= 91) eggMoves++; } while (n >= 91 && eggMoves < 4);
  out.eggMoves = eggMoves;
  log.push(`Egg moves: ${eggMoves ? `${eggMoves} (pick from its egg moves)` : 'none'} (d100 ${n})`);
  const share = femaleShare(info.gender);
  if (share === null) { out.gender = 'Genderless'; log.push('Gender: genderless'); }
  else { const g = roll(100, 'gender', 'gender', { share }); out.gender = genMeaning('gender', [g], { share }); log.push(`Gender: d100 ${g} (${out.gender}, ${share}% female)`); }
  let s, tries = 0;
  do { s = roll(10, 'random skill', 'skill', { species: info.speciesSkill }); tries++; } while (RANDOM_SKILLS[s - 1] === info.speciesSkill && tries < 20);
  out.randomSkill = RANDOM_SKILLS[s - 1]; log.push(`Random skill: d10 ${s} (${out.randomSkill})`);
  if (!tera) return { fields: out, log };   // Terastallization is off: no Tera Type roll
  const types = info.types || [];
  const t = roll(10, 'Tera Type', 'tera', { types });
  if (t <= 9) {
    out.teraType = types.length > 1 ? types[roll(2, 'Tera Type, which natural type', 'teraCoin', { types }) - 1] : types[0] || '';
    log.push(`Tera Type: d10 ${t} (${out.teraType})`);
  } else {
    const u = roll(18, 'unusual Tera Type', 'teraUnusual'); out.teraType = TYPES[u - 1]; log.push(`Tera Type: d10 ${t}, unusual d18 ${u} (${out.teraType})`);
  }
  return { fields: out, log };
}

/** What a generation die (or dice) means, for the roll log: genMeaning('size', [63]) → 'Average'. */
export function genMeaning(key, faces, params = {}) {
  const [f, g] = faces;
  switch (key) {
    case 'shiny': return f === 100 ? 'Shiny!' : 'Not shiny';
    case 'size': return (SIZES.find(([max]) => f <= max) || SIZES[SIZES.length - 1])[1];
    case 'nature': {
      if (!g) return `raised ${NATURE_ORDER[f - 1]}`;
      const name = natureFromRoll(f, g), n = NATURES[name];
      return n.up === n.down ? `${name} (neutral)` : `${name} (+${STAT_SHORT[n.up]}, −${STAT_SHORT[n.down]})`;
    }
    case 'ability': {
      const list = params.abilities || [];
      const pick = f <= 4 ? 0 : f <= 8 ? 1 : 2;
      const name = list[pick] || list[0] || 'none listed';
      return pick === 2 && list[2] ? `${name} (Hidden Ability)` : name;
    }
    case 'egg': return f >= 91 ? 'Egg Move! Roll again' : 'No Egg Move';
    case 'gender': return f <= params.share ? 'Female' : 'Male';
    case 'skill': {
      const sk = RANDOM_SKILLS[f - 1];
      return sk === params.species ? `${sk} (its species skill: roll again)` : sk;
    }
    case 'tera': {
      if (f === 10) return 'an unusual type (roll d18)';
      const types = params.types || [];
      return types.length > 1 ? 'one of its own types (flip a coin)' : types[0] || 'its own type';
    }
    case 'teraCoin': return (params.types || [])[f - 1] || '';
    case 'teraUnusual': return TYPES[f - 1] || '';
    default: return '';
  }
}

const STAT_SHORT = { hp: 'HP', atk: 'Atk', def: 'Def', spa: 'SpA', spd: 'SpD', spe: 'Spe' };
const GEN_LABELS = { shiny: 'Shiny', size: 'Size', nature: 'Nature', ability: 'Ability', egg: 'Egg move', gender: 'Gender',
  skill: 'Random skill', tera: 'Tera Type', teraCoin: 'Tera Type', teraUnusual: 'Tera Type' };

/** The faces of a roll-log result, in order: [5, 4]. */
export const resultFaces = result => (result.terms || []).flatMap(t => (t.dice || []).map(x => x.chain.reduce((s, y) => s + y, 0)));

/** A generation roll-log entry's title: "New Absol: Size: Average". */
export function genWhy(gen, result) {
  return `${gen.prefix}: ${GEN_LABELS[gen.key] || gen.key}: ${genMeaning(gen.key, resultFaces(result), gen.params)}`;
}

/**
 * Turns the dice a generation rolled (each { sides, result, meta }) into roll-log entries, one per
 * step, with what each means. The two nature dice become one entry. `prefix` heads each title.
 */
export function genRollEntries(rolled, prefix) {
  const entries = [];
  for (const x of rolled) {
    const key = x.meta?.key || '';
    const last = entries[entries.length - 1];
    if (key === 'nature' && last?.gen.key === 'nature' && last.result.terms.length === 1) {
      last.result.terms.push(x.result.terms[0]);
      last.expr = 'd6, d6';
    } else {
      entries.push({ expr: `d${x.sides}`, result: { terms: [...x.result.terms], total: 0 }, gen: { prefix, key, params: x.meta?.params || {} } });
    }
  }
  for (const e of entries) {
    const faces = resultFaces(e.result);
    e.result.total = faces[faces.length - 1];
    if (faces.length > 1) e.show = faces.join(' · ');
    e.why = genWhy(e.gen, e.result);
  }
  return entries;
}

// ------------------------------------------------------------------ inventory ledger (feature 2)
export const REASONS = ['bought', 'found', 'used', 'sold', 'traded', 'gifted', 'reward', 'crafted', 'starting', 'other'];

/** Entries that have been reversed (undone), as a Set of their ids. */
export function reversedIds(entries) {
  return new Set(entries.filter(e => e.reverses).map(e => e.reverses));
}

/**
 * The entries that count, without those an opening balance has replaced. The owner's clear-out
 * (store.js rollUpLedger) adds up a holder's old entries into one { reason: 'rollup', upTo, items,
 * money } entry and deletes them; until the deleting is done, entries from before `upTo` (and
 * older opening balances) are skipped here, so nothing is counted twice.
 */
export function liveLedger(entries) {
  const cut = new Map();
  for (const e of entries) if (e.reason === 'rollup' && (e.upTo || 0) > (cut.get(e.holder) || 0)) cut.set(e.holder, e.upTo);
  if (!cut.size) return entries;
  return entries.filter(e => { const c = cut.get(e.holder); return !c || (e.reason === 'rollup' ? e.upTo === c : (e.at || 0) >= c); });
}

/** What a holder has: { money, items: Map(name → qty) }. Items at 0 are left out. */
export function holdings(entries, holder) {
  let money = 0;
  const items = new Map();
  for (const e of liveLedger(entries)) {
    if (e.holder !== holder) continue;
    money += +e.money || 0;
    if (e.items) for (const [k, n] of Object.entries(e.items)) items.set(k, (items.get(k) || 0) + (+n || 0));
    if (e.item) items.set(e.item, (items.get(e.item) || 0) + (+e.qty || 0));
  }
  for (const [k, v] of items) if (!v) items.delete(k);
  return { money, items: new Map([...items].sort((a, b) => a[0].localeCompare(b[0]))) };
}

/** A reversing entry for an undo. */
export function reversal(e, by) {
  return {
    holder: e.holder, item: e.item || '', qty: -(+e.qty || 0), money: -(+e.money || 0),
    reason: 'undo', note: `Undid: ${describeEntry(e)}`, gameDate: e.gameDate, reverses: e.id, by,
  };
}

export function describeEntry(e) {
  if (e.reason === 'rollup') {
    const n = Object.keys(e.items || {}).length;
    return `Opening balance: P${(+e.money || 0).toLocaleString()} and ${n} kind${n === 1 ? '' : 's'} of item`;
  }
  const parts = [];
  if (e.item) parts.push(`${e.qty > 0 ? '+' : ''}${e.qty} ${e.item}`);
  if (+e.money) parts.push(`${e.money > 0 ? '+' : '−'}P${Math.abs(e.money).toLocaleString()}`);
  return parts.join(', ') + (e.reason ? ` (${e.reason})` : '');
}

// ------------------------------------------------------------------ item names
// Some item rows stand for a whole family, with a placeholder in brackets: "Elemental Gem (Various)",
// "Incense (Type)", "Coloured Shard (Color)". A loot result or Bag line names the real one
// ("Elemental Gem (Fire)", "Incense (Dark)"), so it finds the family's row.
const PLACEHOLDER = /^(type|various|colou?r|coloured)$/i;
const splitName = name => { const m = String(name || '').trim().match(/^(.*?)\s*\(([^()]*)\)$/); return m ? [m[1], m[2]] : [String(name || '').trim(), '']; };

/**
 * A Map of item name → row that also finds a family's row: get('Elemental Gem (Fire)') gives the
 * 'Elemental Gem (Various)' row when there's no row of its own. A name with no brackets
 * ('Coloured Shard') finds 'Coloured Shard (Color)'. Keys and iteration are the rows as listed.
 */
export class ItemMap extends Map {
  set(key, value) {
    super.set(key, value);
    const [base, inside] = splitName(key);
    if (inside && PLACEHOLDER.test(inside)) (this._families ||= new Map()).set(base.toLowerCase(), key);
    return this;
  }
  /** The name of the row that stands for `name`: itself, its family's row, or null. */
  resolve(name) {
    if (super.has(name)) return name;
    const [base] = splitName(name);
    return this._families?.get(base.toLowerCase()) ?? null;
  }
  get(name) { const k = this.resolve(name); return k === null ? undefined : super.get(k); }
  has(name) { return this.resolve(name) !== null; }
  clear() { this._families?.clear(); super.clear(); }
  delete(key) { const [base] = splitName(key); if (this._families?.get(base.toLowerCase()) === key) this._families.delete(base.toLowerCase()); return super.delete(key); }
}

/** Item price from an items row: the first of Cost / Price, as a number, or null. */
export function itemPrice(row) {
  const v = row?.Cost ?? row?.Price ?? row?.['TM Price'];
  const n = +String(v ?? '').replace(/[^\d.]/g, '');
  return n ? n : null;
}

/** Whether the campaign plays with Terastallization (Rules/12, a campaign option, off by default).
 *  Off: no Tera Orbs, Tera Types or Terastallizing anywhere in the app. */
export const teraOn = camp => (camp?.record ?? camp)?.config?.tera === true;

/** 🏠 Whether the campaign uses cooking and crafting ingredients (a campaign option, off by
 *  default). Off: the ingredient loot tables aren't rolled. */
export const craftingOn = camp => (camp?.record ?? camp)?.config?.crafting === true;

/** The campaign's in-game date (ISO): the shared calendar (meta/calendar), else the start date. */
export const gameDate = camp => camp?.today?.() || camp?.record.config?.calendar?.current || camp?.record.config?.calendar?.start || '';

// Status conditions (Rules/13). Fainted is shown from Health, not picked.
export const STATUSES = ['Asleep', 'Blinded', 'Bound', 'Burned', 'Confused', 'Flinched', 'Frozen',
  'Infatuation', 'Paralyzed', 'Poisoned', 'Poisoned (Badly)'];
