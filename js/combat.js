// The combat tracker's rules (feature 12), with no screen code, so test/combat.html can check them.
//
// Sources (Rules/ is canonical):
//   Rules/01  Advantage and Disadvantage (a d4, exploding), Stages (🏠 halved, rounding up; ±12)
//   Rules/03  attacking and defending rolls, critical hits (🏠 + Base Damage again, at 10 or more over), 🏠 auto-hit
//             moves (Rank added twice), 🏠 damage (Base + STAB + half Rank), types, recoil, secondary
//             effects ("may": the attack die against the target's HP die)
//   Rules/05  Battle EXP
//   Rules/06  turn order (Speed die + Rank; ties: die size, Rank, then a contested roll), 🏠 trainer
//             turns (Athletics, Physique), entering battle
//   Rules/07  phases (Priority, Turn Order, Cleanup, Crowd), 🏠 Terastallization, 🏠 Fatigue past
//             the Training Limit, Crowd Cheers, Earning Funds
//   Rules/13  status conditions and how long they last (🏠 Asleep and Frozen: a cumulative 20% a round)
//   Rules/14  weather, terrain and obscurement
//   Rules/03  movement speed (the Speed die's Movement Bonus + Rank, moved by Speed stages); 🏠 Rules/07 a trainer moves
//             their Physique die in squares
//
// Records:
//   battles/{id}  { title, gameDate, encounterId, status 'active'|'done', round, phase, turn (cid),
//                   acted [cid], weather { key, rounds, from 'day'|'move' }, dayWeather, terrain
//                   { key, rounds }, crowd { on, points {tid: n} },
//                   teraBy [trainer cid], combatants [combatant], log [{ round, text }], result, by, at }
//   a combatant   { cid, side 'party'|'enemy', kind 'trainer'|'pokemon'|'wild'|'foe', ref (the sheet:
//                   { coll, id } or { enc, wid } for a wild Pokemon), trainerCid (a Pokemon's trainer),
//                   name, species, types, teraType, rank, level, dice { hp, atk, def, spa, spd, spe },
//                   phy, athletics, ability, heldItem, moves, maxHealth, health, deathAt, status [],
//                   timers { condition: n }, stages { hp, atk, def, spa, spd, spe }, init, tie, inBattle,
//                   joinNext, used (has been in this battle), priority, tera, dodge, dirty,
//                   pos { x, y } (its square on the battle map), moved (squares moved this turn),
//                   sprint (Sprinted this turn) }
//   battles/{id}.map  { w, h, theme, seed, terrain } the battle map, when it has one (battlemap.js)
//   A combatant's Health and status live on the battle while it runs, and go back to its sheet as
//   they change, wherever this person can change that sheet (dirty marks the ones still to write).
import * as C from './characters.js';
import { BLOCKS, distances, lineDist } from './battlemap.js';
import * as D from './days.js';

// ------------------------------------------------------------------ types
// The usual type chart (the rules list no chart): attacking type → defending type → 2, 0.5 or 0.
const CHART_TEXT = {
  Normal: 'Rock .5, Ghost 0, Steel .5',
  Fire: 'Fire .5, Water .5, Grass 2, Ice 2, Bug 2, Rock .5, Dragon .5, Steel 2',
  Water: 'Fire 2, Water .5, Grass .5, Ground 2, Rock 2, Dragon .5',
  Electric: 'Water 2, Electric .5, Grass .5, Ground 0, Flying 2, Dragon .5',
  Grass: 'Fire .5, Water 2, Grass .5, Poison .5, Ground 2, Flying .5, Bug .5, Rock 2, Dragon .5, Steel .5',
  Ice: 'Fire .5, Water .5, Grass 2, Ice .5, Ground 2, Flying 2, Dragon 2, Steel .5',
  Fighting: 'Normal 2, Ice 2, Poison .5, Flying .5, Psychic .5, Bug .5, Rock 2, Ghost 0, Dark 2, Steel 2, Fairy .5',
  Poison: 'Grass 2, Poison .5, Ground .5, Rock .5, Ghost .5, Steel 0, Fairy 2',
  Ground: 'Fire 2, Electric 2, Grass .5, Poison 2, Flying 0, Bug .5, Rock 2, Steel 2',
  Flying: 'Electric .5, Grass 2, Fighting 2, Bug 2, Rock .5, Steel .5',
  Psychic: 'Fighting 2, Poison 2, Psychic .5, Dark 0, Steel .5',
  Bug: 'Fire .5, Grass 2, Fighting .5, Poison .5, Flying .5, Psychic 2, Ghost .5, Dark 2, Steel .5, Fairy .5',
  Rock: 'Fire 2, Ice 2, Fighting .5, Ground .5, Flying 2, Bug 2, Steel .5',
  Ghost: 'Normal 0, Psychic 2, Ghost 2, Dark .5',
  Dragon: 'Dragon 2, Steel .5, Fairy 0',
  Dark: 'Fighting .5, Psychic 2, Ghost 2, Dark .5, Fairy .5',
  Steel: 'Fire .5, Water .5, Electric .5, Ice 2, Rock 2, Steel .5, Fairy 2',
  Fairy: 'Fire .5, Fighting 2, Poison .5, Dragon 2, Dark 2, Steel .5',
};
export const CHART = Object.fromEntries(Object.entries(CHART_TEXT).map(([a, s]) =>
  [a, Object.fromEntries(s.split(', ').map(x => { const [t, m] = x.split(' '); return [t, +m]; }))]));

/** A combatant's defending types: its Tera Type only while Terastallized (Rules/07). */
export const defTypes = c => (c.tera && c.teraType ? [c.teraType] : (c.types || []));

/**
 * How a move's type meets the defender's types (Rules/03): each type that is vulnerable adds 1 and
 * each that resists takes 1 off; any immunity means no damage. A Terastallized Pokemon is also
 * vulnerable to Stellar.
 */
export function matchup(moveType, def) {
  const types = defTypes(def);
  let vuln = 0, resist = 0, immune = false;
  for (const t of types) {
    const m = CHART[moveType]?.[t];
    if (m === 2) vuln++; else if (m === 0.5) resist++; else if (m === 0) immune = true;
  }
  if (def.tera && moveType === 'Stellar') vuln++;
  return { vuln, resist, immune, net: vuln - resist };
}

// ------------------------------------------------------------------ stages (Rules/01)
export const STAGE_STATS = [['hp', 'HP'], ['atk', 'Attack'], ['def', 'Defense'], ['spa', 'Sp. Atk'], ['spd', 'Sp. Def'], ['spe', 'Speed']];
export const STAGE_MAX = 12;
/** Adds a move's or ability's stage change to a stage, within ±12. 🏠 The values in Rules/Data are
 *  already the halved ones (Rules/01), so they're added as written. */
export const addStage = (cur, n) => Math.max(-STAGE_MAX, Math.min(STAGE_MAX, (+cur || 0) + (+n || 0)));

// ------------------------------------------------------------------ combatants
const bySide = { party: 'party', enemy: 'enemy' };
let seq = 0;
export const newCid = () => `c${Date.now().toString(36)}${(seq++).toString(36)}`;
export const emptyStages = () => ({ hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 });

/** A trainer as a combatant. Trainers roll Athletics (Physique) for turn order (🏠 Rules/06). */
export function fromTrainer(t, side = 'party') {
  return {
    cid: newCid(), side: bySide[side] || 'party', kind: 'trainer', ref: { coll: 'trainers', id: t.id },
    name: t.name, types: [], rank: 0, level: +t.level || 0, phy: t.stats?.PHY || 'd4',
    athletics: +t.skills?.Athletics || 0, maxHealth: C.trainerMaxHealth(t),
    health: t.health ?? C.trainerMaxHealth(t), deathAt: C.trainerDeathAt(t), status: [...(t.status || [])],
    timers: {}, stages: emptyStages(), init: null, tie: 0, inBattle: true, used: true, teraOrb: t.teraOrb !== false,
  };
}

/** A Pokemon sheet (a party Pokemon) as a combatant. */
export function fromPokemon(p, trainerCid = null, side = 'party') {
  const max = C.pokemonMaxHealth(p);
  return {
    cid: newCid(), side: bySide[side] || 'party', kind: 'pokemon', ref: { coll: 'pokemon', id: p.id }, trainerCid,
    name: p.nickname || p.species, species: p.species, types: [...(p.types || [])], teraType: p.teraType || '',
    rank: +p.rank || 1, dice: C.pokemonDice(p), ability: p.ability || '', heldItem: p.heldItem || '',
    moves: (p.moves || []).filter(Boolean), maxHealth: max, health: p.health ?? max, deathAt: C.pokemonDeathAt(p),
    status: [...(p.status || [])], timers: {}, stages: emptyStages(), init: null, tie: 0, inBattle: false, used: false,
    ppUsed: { ...(p.ppUsed || {}) },
  };
}

/** A wild Pokemon from an encounter. Its Health and status go back to the encounter. */
export function fromWild(w, encId) {
  const max = +w.maxHealth || C.pokemonMaxHealth(w);
  return {
    cid: newCid(), side: 'enemy', kind: 'wild', ref: { enc: encId, wid: w.wid },
    name: w.nickname || w.species, species: w.species, types: [...(w.types || [])], teraType: w.teraType || '',
    rank: +w.rank || 1, dice: C.pokemonDice(w), ability: w.ability || '', heldItem: w.heldItem || '',
    moves: (w.moves || []).filter(Boolean), maxHealth: max, health: w.health ?? max, deathAt: C.pokemonDeathAt(w),
    status: [...(w.status || [])], timers: {}, stages: emptyStages(), init: null, tie: 0, inBattle: true, used: true, boss: !!w.boss,
    ppUsed: { ...(w.ppUsed || {}) },
  };
}

/** An opposing trainer's Pokemon (or any Pokemon with no sheet), made for this battle only. */
export function foe(p, side = 'enemy', trainerCid = null) {
  const c = fromWild({ ...p, wid: '' }, null);
  return { ...c, kind: 'foe', ref: null, side: bySide[side] || 'enemy', trainerCid };
}

/** An opposing trainer (an NPC) with no sheet. */
export const foeTrainer = ({ name, phy = 'd6', level = 0, athletics = 0 }) => ({
  ...fromTrainer({ id: '', name, stats: { PHY: phy }, level, skills: { Athletics: athletics } }, 'enemy'),
  ref: null, health: 5 + C.dieMax(phy),
});

export const isPokemon = c => c.kind !== 'trainer';
export const fainted = c => c.health <= 0;
export const dead = c => c.health <= c.deathAt;
export const canAct = c => c.inBattle && !fainted(c) && !c.fled;

// ------------------------------------------------------------------ rolls
/** The Speed roll for turn order (Rules/06), or a trainer's Athletics (Physique) check (🏠). */
// a die from a sheet, or d4 if the sheet holds something that isn't a die (so turn order still rolls)
const sheetDie = d => (/^d\d{1,2}$/i.test(String(d || '')) ? d : 'd4');
export function initExpr(c) {
  if (c.kind === 'trainer') return `${sheetDie(c.phy)}! + ${(+c.level || 0) + (+c.athletics || 0)}`;
  return `${sheetDie(c.dice?.spe)}! + ${+c.rank || 1}`;
}
/** The die size that breaks a tie: the Speed die, or Physique for a trainer. */
export const initDie = c => C.dieMax(c.kind === 'trainer' ? c.phy : c.dice?.spe);

/** Where a combatant stands in turn order now: Paralyzed halves it (down), Speed stages move it. */
export function initValue(c) {
  if (c.init === null || c.init === undefined) return null;
  const init = +c.init || 0;   // a number, whatever the saved battle holds
  const base = (c.status || []).includes('Paralyzed') ? Math.floor(init / 2) : init;
  return base + (+c.stages?.spe || 0);
}

/** Highest first; ties by die size, then Rank (Level for a trainer), then the tie roll. */
export function sortOrder(list) {
  return [...list].sort((a, b) => (initValue(b) ?? -99) - (initValue(a) ?? -99)
    || initDie(b) - initDie(a) || ((+b.rank || +b.level || 0) - (+a.rank || +a.level || 0)) || (b.tie || 0) - (a.tie || 0));
}

/** This round's order: Terastallizing trainers first, then declared priority, then the rest. */
export function roundOrder(battle) {
  const live = battle.combatants.filter(c => c.inBattle && !c.joinNext && !c.fled && initValue(c) !== null);
  const s = sortOrder(live);
  return [...s.filter(c => c.priority), ...s.filter(c => !c.priority)];
}

/** Who acts next: the first in this round's order that hasn't acted and can (fainted are skipped). */
export function nextUp(battle) {
  const acted = new Set(battle.acted || []);
  return roundOrder(battle).find(c => !acted.has(c.cid) && !fainted(c)) || null;
}

// ------------------------------------------------------------------ status conditions (Rules/13)
export const TIMED = ['Blinded', 'Confused', 'Infatuation'];          // 1d4 + 1 rounds
export const SLEEPS = ['Asleep', 'Frozen'];                            // 🏠 cumulative 20% a round
export const LEAVES_WITH_BATTLE = ['Blinded', 'Bound', 'Confused', 'Flinched', 'Infatuation'];
export const NO_ACTION = { Asleep: 'Asleep: no moving, moves or items', Frozen: 'Frozen: no moving, moves or items', Flinched: 'Flinched: no moving or moves' };
export const TURN_CHECKS = { Confused: 30, Infatuation: 50, Paralyzed: 25 };   // % chance it can't act

const IMMUNE_TYPES = { Burned: ['Fire'], Frozen: ['Ice'], Paralyzed: ['Electric'], Poisoned: ['Poison', 'Steel'], 'Poisoned (Badly)': ['Poison', 'Steel'], Bound: ['Ghost'] };
const MISTY = ['Asleep', 'Burned', 'Confused', 'Frozen', 'Paralyzed', 'Poisoned', 'Poisoned (Badly)'];

/** Why a combatant can't gain a condition now, or ''. */
export function cannotGain(c, status, battle = {}) {
  if ((c.status || []).includes(status)) return `Already ${status}.`;
  const types = defTypes(c);
  const t = (IMMUNE_TYPES[status] || []).find(x => types.includes(x));
  if (t && isPokemon(c)) return `${t}-type Pokemon can't be ${status}.`;
  const terrain = battle.terrain?.key;
  if (terrain === 'Misty Terrain' && MISTY.includes(status)) return 'Misty Terrain stops it.';
  if (terrain === 'Electric Terrain' && status === 'Asleep') return 'Electric Terrain stops sleep.';
  const w = battle.weather?.key;
  if (status === 'Frozen' && /Harsh Sunlight/.test(w || '')) return 'Nothing can be Frozen in Harsh Sunlight.';
  return '';
}

/** Adds a condition, with its timer. d(sides) rolls a plain die (1d4 + 1 rounds for the timed ones). */
export function gainStatus(c, status, d) {
  c.status = [...(c.status || []), status];
  c.timers = { ...(c.timers || {}) };
  if (TIMED.includes(status)) c.timers[status] = d(4) + 1;
  else if (SLEEPS.includes(status) || status === 'Poisoned (Badly)') c.timers[status] = 0;
  return c.timers[status];
}
export function loseStatus(c, status) {
  c.status = (c.status || []).filter(s => s !== status);
  if (c.timers) { const { [status]: _, ...rest } = c.timers; c.timers = rest; }
}

/** The start of a creature's turn: what stops it acting, and the 30/50/25% checks it rolls. */
export function startOfTurn(c, d100) {
  const out = { blocked: [], checks: [], damage: 0 };
  for (const s of c.status || []) if (NO_ACTION[s]) out.blocked.push(NO_ACTION[s]);
  for (const [s, pct] of Object.entries(TURN_CHECKS)) {
    if (!(c.status || []).includes(s)) continue;
    const r = d100();
    const fails = r <= pct;
    out.checks.push({ status: s, roll: r, pct, fails });
    if (fails) {
      out.blocked.push(`${s}: d100 ${r} (${pct}% or less) means no moving, moves or items this turn${s === 'Confused' ? ', and 2 damage' : ''}`);
      if (s === 'Confused') out.damage += 2;
    }
  }
  return out;
}

const HAIL_SAFE = /^(Ice Body|Snow Cloak|Magic Guard|Overcoat)$/i;
const SAND_SAFE = /^(Sand Force|Sand Rush|Sand Veil|Magic Guard|Overcoat)$/i;

/**
 * The Cleanup Phase (Rules/07, Rules/13, Rules/14): for each creature in battle, the damage, healing
 * and conditions that end. d100() rolls the wake/thaw chance and d(sides) any other die. Returns
 * [{ cid, damage, heal, ends [status], timers, lines [text] }] and changes nothing.
 */
export function cleanup(battle, d100) {
  const out = [];
  const weather = battle.weather?.key || '', terrain = battle.terrain?.key || '';
  for (const c of battle.combatants) {
    if (!c.inBattle || c.fled || fainted(c)) continue;
    const st = c.status || [];
    const e = { cid: c.cid, damage: 0, heal: 0, ends: [], timers: { ...(c.timers || {}) }, lines: [] };
    if (st.includes('Poisoned')) { e.damage += 1; e.lines.push('Poisoned: 1 damage'); }
    if (st.includes('Poisoned (Badly)')) {
      const n = (+e.timers['Poisoned (Badly)'] || 0) + 1;
      e.timers['Poisoned (Badly)'] = n; e.damage += n; e.lines.push(`Badly Poisoned, round ${n}: ${n} damage`);
    }
    if (st.includes('Burned')) { e.damage += 1; e.lines.push('Burned: 1 damage'); }
    if (st.includes('Bound')) { e.damage += 1; e.lines.push('Bound: 1 damage'); }
    if (isPokemon(c)) {
      const types = defTypes(c);
      if (weather === 'Hail' && !types.includes('Ice') && !HAIL_SAFE.test(c.ability || '') && !/safety goggles/i.test(c.heldItem || '')) { e.damage += 1; e.lines.push('Hail: 1 damage'); }
      if (weather === 'Sandstorm' && !types.some(t => ['Rock', 'Steel', 'Ground'].includes(t)) && !SAND_SAFE.test(c.ability || '')) { e.damage += 1; e.lines.push('Sandstorm: 1 damage'); }
    }
    if (terrain === 'Grassy Terrain' && c.health < c.maxHealth) { e.heal += 1; e.lines.push('Grassy Terrain: heals 1'); }
    for (const s of SLEEPS) {
      if (!st.includes(s)) continue;
      const n = (+e.timers[s] || 0) + 1;
      const pct = Math.min(100, 20 * n);   // ⚠️ "cumulative 20%": 20% the first round, 40% the second…
      const r = d100();
      e.timers[s] = n;
      if (r <= pct) { e.ends.push(s); e.lines.push(`${s}: d100 ${r} (${pct}% or less): ${s === 'Asleep' ? 'wakes up' : 'thaws'}`); }
      else e.lines.push(`${s}: d100 ${r} (needs ${pct}% or less): still ${s}`);
    }
    for (const s of TIMED) {
      if (!st.includes(s)) continue;
      const left = (+e.timers[s] || 1) - 1;
      e.timers[s] = left;
      if (left <= 0) { e.ends.push(s); e.lines.push(`${s} ends`); } else e.lines.push(`${s}: ${left} round${left > 1 ? 's' : ''} left`);
    }
    if (st.includes('Flinched')) { e.ends.push('Flinched'); e.lines.push('Flinched ends'); }
    if (e.lines.length) out.push(e);
  }
  return out;
}

/** Health after damage, no lower than the death threshold. Fainting clears conditions (Rules/13). */
export function hurt(c, n) {
  const was = c.health;
  c.health = Math.max(c.deathAt, c.health - Math.max(0, +n || 0));
  const out = { from: was, to: c.health, fainted: was > 0 && c.health <= 0, died: was > c.deathAt && c.health <= c.deathAt };
  if (out.fainted) { c.status = []; c.timers = {}; }
  return out;
}
export function heal(c, n) {
  const was = c.health;
  c.health = Math.min(c.maxHealth, c.health + Math.max(0, +n || 0));
  return { from: was, to: c.health };
}

// ------------------------------------------------------------------ items (the Use Item Trainer Action, Rules/07)
const CURE_WORDS = [[/Poison/i, ['Poisoned', 'Poisoned (Badly)']], [/Sleep|Asleep/i, ['Asleep']], [/Burn/i, ['Burned']],
  [/Freez|Frozen/i, ['Frozen']], [/Paraly/i, ['Paralyzed']], [/Confus/i, ['Confused']], [/Infatuat/i, ['Infatuation']], [/Blind/i, ['Blinded']]];

/** What an item's Effect text does to a Pokemon: { heal, full, revive, cures: [statuses] | 'all' }. 🏠 Revives restore 50%. */
export function itemEffect(text) {
  const t = String(text || '');
  const out = { heal: 0, full: false, revive: /\bRevives\b/i.test(t), cures: [] };
  if (out.revive) out.full = /all of a Pokemon|all Health|Fully/i.test(t);
  else out.full = /Fully Restores (a Pokemon.s |all )?Health|Restores all Health/i.test(t);
  const m = t.match(/Restores (\d+) Health/i);
  if (m) out.heal = +m[1];
  if (/Cures all Status/i.test(t)) out.cures = 'all';
  else { const c = t.match(/Cures ([^.]*)/i); if (c) out.cures = [...new Set(CURE_WORDS.filter(([re]) => re.test(c[1])).flatMap(([, x]) => x))]; }
  return out;
}
export const itemDoesSomething = fx => fx.revive || fx.full || fx.heal > 0 || fx.cures === 'all' || fx.cures.length > 0;

/** Uses an item's effect on a combatant. Returns { ok, text } (ok false: it does nothing, and why). */
export function applyItem(c, fx) {
  const parts = [];
  if (fx.revive) {
    if (!fainted(c)) return { ok: false, text: `${c.name} hasn't fainted.` };
    const to = fx.full ? c.maxHealth : Math.ceil(c.maxHealth / 2);
    c.health = to; parts.push(`revived with ${to} Health`);
  } else if (fx.full || fx.heal) {
    if (fainted(c)) return { ok: false, text: `${c.name} has fainted: only a revive helps.` };
    const h = heal(c, fx.full ? c.maxHealth : fx.heal);
    parts.push(`${h.to - h.from} Health back (${h.to}/${c.maxHealth})`);
  }
  const had = c.status || [];
  const cured = fx.cures === 'all' ? [...had] : had.filter(s => fx.cures.includes(s));
  for (const s of cured) loseStatus(c, s);
  if (cured.length) parts.push(`no longer ${cured.join(', ')}`);
  if (!parts.length) return { ok: false, text: fx.cures === 'all' || fx.cures.length ? `${c.name} has nothing for it to cure.` : `It does nothing to ${c.name} here.` };
  return { ok: true, text: parts.join('; ') };
}

/** The Flee target (Rules/07): the opponents' highest Speed die max + Rank. */
export function fleeTarget(b, c) {
  const foes = (b.combatants || []).filter(x => x.side !== c.side && isPokemon(x) && x.inBattle && !fainted(x));
  return foes.length ? Math.max(...foes.map(x => C.dieMax(x.dice?.spe) + (+x.rank || 0))) : null;
}

// ------------------------------------------------------------------ the battle map
export const MAP_MIN = 5, MAP_MAX = 30, MAP_SIZE = 12;
/** Can't use its movement speed at all (Rules/13). */
export const NO_MOVING = ['Asleep', 'Frozen', 'Flinched'];
/** The Movement Bonus of a Speed die (Rules/03): its size in the dice ladder, 🏠 counting on past d12
 *  (d4 1, d6 2 … d12 5, d14 6, d16 7, d18 8, d20 9). */
export const MOVE_BONUS = { 4: 1, 6: 2, 8: 3, 10: 4, 12: 5, 14: 6, 16: 7, 18: 8, 20: 9 };
/**
 * Squares it can move on its turn: a Pokemon's movement speed (its Speed die's Movement Bonus + Rank
 * + Speed stage, Rules/03), or a trainer's Physique die (🏠 Rules/07). Paralyzed halves it, rounding down; Asleep,
 * Frozen, Flinched and fainting stop it (Rules/13). A Sprint moves it again.
 */
export function moveSpeed(c) {
  if (!c || fainted(c) || (c.status || []).some(s => NO_MOVING.includes(s))) return 0;
  let n = c.kind === 'trainer' ? C.dieMax(c.phy) : (MOVE_BONUS[C.dieMax(c.dice?.spe)] || 0) + (+c.rank || 0) + (+c.stages?.spe || 0);
  if ((c.status || []).includes('Paralyzed')) n = Math.floor(n / 2);
  return Math.max(0, n) * (c.sprint ? 2 : 1);
}
/** Squares left this turn. */
export const moveLeft = c => Math.max(0, moveSpeed(c) - (+c.moved || 0));
/** 🏠 Squares in a straight line, diagonals alternating 1, 2, 1, 2 (battlemap.js). */
export const gridDist = lineDist;
/** The cost from `from` to each square for a mover { swim, climb, fly } (index y * w + x; Infinity:
 *  no way there). See battlemap.js for terrain and diagonals. */
export const stepsFrom = (b, from, mv = {}) => distances(b.map.w, b.map.h, b.map.terrain || '', from, mv);
/** On the map: in battle (or a trainer who hasn't fled), with a square. */
export const onMap = c => !!c.pos && !c.fled && (c.inBattle || c.kind === 'trainer');
export const occupant = (b, x, y) => (b.combatants || []).find(c => onMap(c) && c.pos.x === x && c.pos.y === y);
/** Trees or rock on the square: nobody stands there (battlemap.js). */
export const blockedAt = (b, x, y) => BLOCKS.has(b.map?.terrain?.[y * b.map.w + x]);
/** A free square for c near its side's edge (party on the left, enemy on the right), nearest the
 *  middle row: a trainer on the edge, a Pokemon one square in front. */
export function freeSquare(b, c) {
  const { w, h } = b.map;
  let cols = c.side === 'enemy' ? [...Array(w).keys()].reverse() : [...Array(w).keys()];
  if (c.kind !== 'trainer' && w > 1) cols = [...cols.slice(1), cols[0]];
  const mid = Math.floor((h - 1) / 2);
  const rows = [...Array(h).keys()].sort((p, q) => Math.abs(p - mid) - Math.abs(q - mid) || p - q);
  for (const x of cols) for (const y of rows) if (!occupant(b, x, y) && !blockedAt(b, x, y)) return { x, y };
  return null;
}
/** Puts everyone in battle who has no square near their side's edge, trainers behind their Pokemon. */
export function placeAll(b) {
  const want = (b.combatants || []).filter(c => !c.pos && !c.fled && (c.inBattle || c.kind === 'trainer'));
  const placed = [];
  for (const c of want) {
    const sq = freeSquare(b, c);
    if (sq) { c.pos = sq; placed.push(c); }
  }
  return placed;
}
/** Keeps squares inside the map and out of trees and rock, moving anyone pushed off to a free square. */
export function fitMap(b) {
  for (const c of b.combatants || []) if (c.pos && (c.pos.x >= b.map.w || c.pos.y >= b.map.h || blockedAt(b, c.pos.x, c.pos.y))) delete c.pos;
  return placeAll(b);
}

// ------------------------------------------------------------------ weather and terrain (Rules/14)
export const BATTLE_WEATHER = ['Harsh Sunlight', 'Rain', 'Sandstorm', 'Hail', 'Strong Winds', 'Extremely Harsh Sunlight', 'Heavy Rain'];
export const TERRAINS = ['Electric Terrain', 'Grassy Terrain', 'Misty Terrain', 'Psychic Terrain'];
export const OBSCURE = { '': 0, Light: 1, Heavy: 3, Full: 5 };
/** The Obscurement a creature is in: each creature's own (Rules/14). Older battles kept one for the whole field. */
export const obscureOf = (c, battle = {}) => c?.obscure ?? battle.obscure ?? '';

/** Ticks a move's weather or terrain down at the end of the round. Returns the lines to log. */
export function tickField(battle) {
  const lines = [];
  for (const k of ['weather', 'terrain']) {
    const f = battle[k];
    if (!f?.key || !f.rounds) continue;
    f.rounds -= 1;
    if (f.rounds <= 0) {
      lines.push(`${f.key} ends.`);
      if (k === 'weather' && battle.dayWeather) { battle.weather = { key: battle.dayWeather, rounds: null, from: 'day' }; lines.push(`The day's ${battle.dayWeather} returns.`); }
      else battle[k] = null;
    }
  }
  return lines;
}

// ------------------------------------------------------------------ moves (Rules/03)
/** The move row's fields this needs: { name, type, category, priority, autoHit, base, target, text }. */
export function moveInfo(name, row) {
  if (!row) return { name, type: '', category: 'Status', priority: false, autoHit: false, base: 0, target: '', text: '' };
  const base = parseInt(row['Base Damage'], 10);
  return {
    name, type: row.Type || '', category: /physical/i.test(row.Category) ? 'Physical' : /special/i.test(row.Category) ? 'Special' : 'Status',
    priority: /^(yes|conditional)/i.test(row.Priority || ''), autoHit: /^yes/i.test(row['Auto Hit'] || ''),
    base: Number.isFinite(base) ? base : 0, target: row['Target Type'] || '', text: row['Desc. / Effects'] || '', pp: row.PP || '',
  };
}
const STATS_FOR = { Physical: ['atk', 'def'], Special: ['spa', 'spd'], Status: ['hp', 'hp'] };
export const rollStats = m => STATS_FOR[m.category] || STATS_FOR.Status;
/** A move's PP: { max, left }, or null when the move lists no PP. Using a move spends 1 (Rules/03). */
export function ppOf(c, mv) {
  const max = parseInt(mv?.pp, 10);
  if (!Number.isFinite(max) || max <= 0) return null;
  return { max, left: Math.max(0, max - (+c?.ppUsed?.[mv.name] || 0)) };
}
export const hasMay = m => /\bmay\b/i.test(m.text || '');
export const hasRecoil = m => /recoil/i.test(m.text || '');
export const recoilOf = dealt => Math.ceil((+dealt || 0) / 3);

/** Why a move needs no attacking roll, or '' (self and ally moves; weather that makes it sure to hit). */
export function noRollReason(m, battle = {}) {
  const w = battle.weather?.key || '';
  if (/^(self|barrier)$/i.test(m.target)) return `${m.target} moves need no roll`;
  if (/^(Thunder|Hurricane)$/i.test(m.name) && /Rain/.test(w)) return `${m.name} hits without a roll in ${w}`;
  if (/^Blizzard$/i.test(m.name) && w === 'Hail') return 'Blizzard hits without a roll in Hail';
  return '';
}
/** Why a move fails outright, or '' (Heavy Rain and Extremely Harsh Sunlight). */
export function failsReason(m, battle = {}, a = null) {
  const w = battle.weather?.key || '';
  if (a && m.autoHit && obscureOf(a, battle) === 'Full') return 'Moves that hit without fail can\'t be used in Full Obscurement (Rules/14)';
  if (w === 'Heavy Rain' && m.type === 'Fire' && m.category !== 'Status') return 'Fire moves fail in Heavy Rain';
  if (w === 'Extremely Harsh Sunlight' && m.type === 'Water' && m.category !== 'Status') return 'Water moves fail in Extremely Harsh Sunlight';
  return '';
}

/** The die a combatant rolls for a stat: Sandstorm raises a Rock type's Sp. Def two sizes (Rules/14). */
export function statDie(c, k, battle = {}) {
  let die = c.dice?.[k] || 'd4';
  if (k === 'spd' && battle.weather?.key === 'Sandstorm' && defTypes(c).includes('Rock')) die = C.stepDie(die, 2);
  return die;
}

const plus = n => (n >= 0 ? ` + ${n}` : ` - ${-n}`);
/** Advantage and Disadvantage as dice: adv and dis cancel one for one (Rules/01). */
const advText = (adv, dis) => { const n = adv - dis; return n > 0 ? ` + ${n}adv` : n < 0 ? ` + ${-n}dis` : ''; };

/** The six stats a Pokemon can roll from the battle display, with short labels. */
export const ROLL_STATS = [['hp', 'HP'], ['atk', 'Atk'], ['def', 'Def'], ['spa', 'Sp. Atk'], ['spd', 'Sp. Def'], ['spe', 'Speed']];
/** A plain stat roll (Rules/01, Rules/03): the stat's die, exploding, + Rank + that stat's stage
 *  (HP has none). overTL adds a Disadvantage die for each Pokemon past the trainer's Training Limit
 *  (🏠 Rules/07); adv and dis add more. */
export function statExpr(c, k, battle = {}, { overTL = 0, adv = 0, dis = 0 } = {}) {
  const stage = +c.stages?.[k] || 0;
  return `${statDie(c, k, battle)}!${plus((+c.rank || 1) + stage)}${advText(+adv || 0, (+dis || 0) + (+overTL || 0))}`;
}

/**
 * The attacking and defending roll expressions for a move. opts: { adv, dis, bonus, defAdv, defDis,
 * defBonus, overTL (cumulative Disadvantage, 🏠 Rules/07), defOverTL }. Returns
 * { att, def, why: [text], defWhy: [text] }.
 */
export function attackExprs(a, t, m, battle = {}, opts = {}) {
  const [ak, dk] = rollStats(m);
  const why = [], defWhy = [];
  let aFlat = +a.rank || 1, dFlat = +t.rank || 1;
  let adv = +opts.adv || 0, dis = +opts.dis || 0, dAdv = +opts.defAdv || 0, dDis = +opts.defDis || 0;
  if (m.autoHit) { aFlat += +a.rank || 1; why.push('Auto Hit: Rank twice'); }
  const as = +a.stages?.[ak] || 0, ds = +t.stages?.[dk] || 0;
  if (as) { aFlat += as; why.push(`stage ${as > 0 ? '+' : ''}${as}`); }
  if (ds) { dFlat += ds; defWhy.push(`stage ${ds > 0 ? '+' : ''}${ds}`); }
  const blind = (a.status || []).includes('Blinded');
  const obk = obscureOf(a, battle), ob = blind ? 3 : OBSCURE[obk] || 0;
  if (ob) { aFlat -= ob; why.push(blind ? 'Blinded: −3' : `${obk} Obscurement: −${ob}`); }
  if (/^(Thunder|Hurricane)$/i.test(m.name) && /Harsh Sunlight/.test(battle.weather?.key || '')) { dis++; why.push('Disadvantage in Harsh Sunlight'); }
  if (+opts.overTL) { dis += +opts.overTL; why.push(`Disadvantage ×${opts.overTL}: past the Training Limit`); }
  if (+opts.defOverTL) { dDis += +opts.defOverTL; defWhy.push(`Disadvantage ×${opts.defOverTL}: past the Training Limit`); }
  if ((t.status || []).includes('Asleep')) { dDis++; defWhy.push('Asleep: Disadvantage'); }
  if (t.dodge) { dAdv++; defWhy.push('Dodge: Advantage'); }
  if (+opts.bonus) { aFlat += +opts.bonus; why.push(`${opts.bonus > 0 ? '+' : ''}${opts.bonus} bonus`); }
  if (+opts.defBonus) { dFlat += +opts.defBonus; defWhy.push(`${opts.defBonus > 0 ? '+' : ''}${opts.defBonus} bonus`); }
  return {
    att: `${statDie(a, ak, battle)}!${plus(aFlat)}${advText(adv, dis)}`,
    def: `${statDie(t, dk, battle)}!${plus(dFlat)}${advText(dAdv, dDis)}`,
    why, defWhy,
  };
}

/** A hit at or over the defending roll; a critical hit at 10 or more over, for damaging moves. */
export function hitResult(att, def, m) {
  const hit = att >= def;
  return { hit, crit: hit && m.category !== 'Status' && att - def >= 10, by: att - def };
}

/**
 * Damage (🏠 Rules/03): Base + STAB + half Rank, then a critical hit (+ Base Damage again), weather, terrain and Burned,
 * then vulnerability (+1 each) and resistance (−1 each, to a minimum of 1). Immunity is no damage.
 * Returns { total, steps: [[label, n]], immune, note }.
 */
// ------------------------------------------------------------------ held items that add damage (Data/Items-*.md)
/** Type-boosting held items: a move of this type done by the holder deals +1 damage. */
export const TYPE_BOOST_ITEMS = {
  'Black Belt': 'Fighting', 'Black Glasses': 'Dark', 'Charcoal': 'Fire', 'Dragon Fang': 'Dragon', 'Hard Stone': 'Rock',
  'Magnet': 'Electric', 'Metal Coat': 'Steel', 'Miracle Seed': 'Grass', 'Mystic Water': 'Water', 'NeverMeltIce': 'Ice',
  'Poison Barb': 'Poison', 'Sharp Beak': 'Flying', 'Silk Scarf': 'Normal', 'Silver Powder': 'Bug', 'Soft Sand': 'Ground',
  'Spell Tag': 'Ghost', 'Twisted Spoon': 'Psychic',
};
/** The Punching Glove's list of punching moves. */
export const PUNCHING_MOVES = ['Bullet Punch', 'Comet Punch', 'Dizzy Punch', 'Double Iron Bash', 'Drain Punch', 'Dynamic Punch', 'Fire Punch',
  'Focus Punch', 'Hammer Arm', 'Ice Hammer', 'Ice Punch', 'Mach Punch', 'Mega Punch', 'Meteor Mash', 'Plasma Fists', 'Power-Up Punch',
  'Shadow Punch', 'Sky Uppercut', 'Surging Strikes', 'Thunder Punch', 'Wicked Blow'];
const norm = s => String(s || '').toLowerCase().replace(/[^a-z]/g, '');
/**
 * The damage a held item adds to a damaging move: [[label, n], …]. `superEffective` is for the Expert Belt
 * (pass null to leave it out, as when the target isn't known). `holder` needs heldItem and species.
 */
export function heldItemDamage(holder, m, superEffective = null) {
  const item = String(holder?.heldItem || '').trim();
  if (!item || m.category === 'Status' || !(m.base > 0)) return [];
  const n = norm(item), lbl = x => `${item}${x ? ` (${x})` : ''}`;
  const boost = Object.entries(TYPE_BOOST_ITEMS).find(([k]) => norm(k) === n);
  if (boost) return boost[1] === m.type ? [[lbl(`${m.type} move`), 1]] : [];
  const gem = /^(\w+)\s*gem$/i.exec(item) || /gem\s*\((\w+)\)$/i.exec(item);   // "Fire Gem" or "Elemental Gem (Fire)"
  if (gem) return norm(gem[1]) === norm(m.type) ? [[lbl('used up on a hit'), 2]] : [];
  if (n === 'lifeorb') return [[lbl('1 damage to the holder each Round'), 2]];
  if (n === 'muscleband') return m.category === 'Physical' ? [[lbl('Physical move'), 1]] : [];
  if (n === 'wiseglasses') return m.category === 'Special' ? [[lbl('Special move'), 1]] : [];
  if (n === 'thickclub') return m.category === 'Physical' && /^(cubone|marowak)/i.test(holder.species || '') ? [[lbl('Physical move'), 2]] : [];
  if (n === 'punchingglove') return PUNCHING_MOVES.some(x => norm(x) === norm(m.name)) ? [[lbl('punching move'), 1]] : [];
  if (n === 'expertbelt') return superEffective ? [[lbl('super effective'), 1]] : [];
  return [];
}

export function damage(a, t, m, battle = {}, { crit = false } = {}) {
  if (m.category === 'Status' || !(m.base > 0)) return { total: 0, steps: [], immune: false, note: 'No damage: a status move' };
  const steps = [['Base Damage', m.base]];
  const types = a.types || [];
  const teraNow = a.tera && a.teraType;
  const stab = types.includes(m.type) || (teraNow && a.teraType === m.type);
  if (stab) steps.push(['STAB', 1]);
  if (teraNow && a.teraType === m.type && types.includes(m.type)) steps.push(['Tera Type matches an original type', 1]);
  const half = Math.floor((+a.rank || 1) / 2);
  if (half) steps.push(['Half Rank', half]);
  if (crit) steps.push(['Critical hit: Base Damage again', m.base]);
  const w = battle.weather?.key || '';
  if (/Harsh Sunlight/.test(w)) { if (m.type === 'Fire') steps.push([w, 2]); if (m.type === 'Water' && w === 'Harsh Sunlight') steps.push([w, -2]); }
  if (/Rain/.test(w)) { if (m.type === 'Water') steps.push([w, 2]); if (m.type === 'Fire' && w === 'Rain') steps.push([w, -2]); }
  const terr = battle.terrain?.key || '';
  if ((terr === 'Electric Terrain' && m.type === 'Electric') || (terr === 'Grassy Terrain' && m.type === 'Grass') || (terr === 'Psychic Terrain' && m.type === 'Psychic')) steps.push([terr, 2]);
  if (m.category === 'Physical' && (a.status || []).includes('Burned')) steps.push(['Burned', -1]);
  const mu = matchup(m.type, t);
  if (mu.immune) return { total: 0, steps, immune: true, note: `${defTypes(t).join('/')} is immune to ${m.type}` };
  steps.push(...heldItemDamage(a, m, mu.net > 0));
  if (mu.vuln) steps.push([`Vulnerable${mu.vuln > 1 ? ` ×${mu.vuln}` : ''}`, mu.vuln]);
  if (mu.resist) steps.push([`Resistant${mu.resist > 1 ? ` ×${mu.resist}` : ''}`, -mu.resist]);
  if (w === 'Strong Winds' && defTypes(t).includes('Flying') && CHART[m.type]?.Flying === 2) steps.push(['Strong Winds', -1]);
  let total = Math.max(1, steps.reduce((n, [, x]) => n + x, 0));
  if (terr === 'Misty Terrain' && m.type === 'Dragon') { const was = total; total = Math.max(1, Math.floor(total / 2)); steps.push(['Misty Terrain: halved', total - was]); }
  return { total, steps, immune: false, note: '' };
}

// ------------------------------------------------------------------ Terastallization (🏠 Rules/07)
/** Why a trainer can't Terastallize this Pokemon now, or ''. */
export function cannotTera(battle, trainer, p, { on = false } = {}) {
  if (!on) return 'Terastallization is off in this campaign.';
  if (!trainer || trainer.kind !== 'trainer') return 'Only a trainer can Terastallize their Pokemon.';
  if ((battle.teraBy || []).includes(trainer.cid)) return 'Once per battle.';
  if (trainer.teraOrb === false) return 'Their Tera Orb is spent (it recharges overnight).';
  if (!p || !isPokemon(p) || !p.inBattle || fainted(p)) return 'Pick one of their Pokemon in battle.';
  if (!p.teraType) return `${p.name} has no Tera Type.`;
  if (p.tera) return `${p.name} is already Terastallized.`;
  return '';
}

// ------------------------------------------------------------------ Fatigue past the Training Limit (🏠 Rules/07)
/** How many Pokemon past their Training Limit a trainer has brought out (each gives Disadvantage). */
export function overLimit(battle, trainerCid, trainerRec) {
  const used = battle.combatants.filter(c => c.trainerCid === trainerCid && c.used).length;
  const tl = trainerRec ? D.effectiveTL(trainerRec) : Infinity;
  return Math.max(0, used - tl);
}

// ------------------------------------------------------------------ the end (Rules/05, Rules/07)
/**
 * Battle EXP for the party: the difficulty from the enemy's highest Rank and the party's average,
 * the yield on a win or a loss, and the bonus for each enemy Pokemon beyond the party's.
 */
export function battleExp(battle, won) {
  const party = battle.combatants.filter(c => c.side === 'party' && isPokemon(c) && c.used);
  const enemy = battle.combatants.filter(c => c.side === 'enemy' && isPokemon(c) && c.used);
  const avg = party.length ? party.reduce((n, c) => n + (+c.rank || 1), 0) / party.length : 0;
  const best = enemy.reduce((n, c) => Math.max(n, +c.rank || 1), 0);
  const difficulty = battle.band ? ({ Easy: 'easy', Standard: 'standard', Difficult: 'difficult' }[battle.band] || D.battleDifficulty(best, avg)) : D.battleDifficulty(best, avg);
  const extra = Math.max(0, enemy.length - party.length);
  return { difficulty, avg: Math.round(avg * 10) / 10, best, extra, yield: D.battleYield(difficulty, won, extra) };
}
/** EXP one Pokemon gets: twice the yield if its Rank is below its trainer's Level (Rules/05). */
export const expFor = (amount, rank, level) => amount * ((+rank || 1) < (+level || 0) ? 2 : 1);

/** Prize money (Rules/07): 250 × the loser's highest Rank, from what the loser has over P1000. */
export function prize(loserBestRank, loserMoney = Infinity) {
  const owed = 250 * (+loserBestRank || 0);
  return { owed, paid: Math.max(0, Math.min(owed, (+loserMoney || 0) - 1000)) };
}

// ------------------------------------------------------------------ the crowd (Rules/07)
export const CHEERS = [
  { key: 'get', label: '"Get \'em!"', cost: 1, text: '+1 to its next attacking roll before the end of its next turn, per cheering player' },
  { key: 'look', label: '"Look Out!"', cost: 1, text: '+1 to its next defending roll before the end of its next turn, per cheering player' },
  { key: 'can', label: '"You can do this!"', cost: 2, text: 'regains 1 Health per cheering player' },
  { key: 'believe', label: '"Believe in them!"', cost: 3, text: 'gains 1 Friendship Point (once a round)' },
];
export const CHEER_START = 3;
