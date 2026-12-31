// Trading (feature 36): Pokemon, items and money between two trainers, or with an NPC.
//
// Records:
//   trades/{id}  { status, npc, a, b, note, by, at, gameDate, answeredBy, answeredAt,
//                  parts { a, b }, ledgerIds [], flags [], problems [] }
//     a  the side that offers: { trainerId, owner (email), name, pokemon [{ id, name, species, rank }],
//        items [{ item, qty }], money }
//     b  the other side, the same shape. With an NPC (npc = the NPC's name) b has no trainerId or
//        owner, and its Pokemon are new ones: [{ species, nickname, rank }].
//   status  'offered' (a has confirmed) → 'accepted' (b has confirmed; items and money have
//           moved) → 'done' (every Pokemon has moved); or 'declined' / 'cancelled'
//
// Why Pokemon move in two parts: a sheet can be changed only by its player and the campaign owner
// (firestore.rules). So when b accepts, b's device moves the items, the money and b's own Pokemon,
// and a's device moves a's Pokemon the next time a has the campaign open (settleMine). The campaign
// owner's device, and this-browser-only mode, do it all at once.
//
// 🏠 Rules/03: a traded Pokemon with Rage or Fear keeps all of it; any other has 1 Friendship
// (tradedCompanion). 🏠 Rules/05: trading never evolves a Pokemon. The dex writes the games' trade
// evolutions as "Evolution Rock/Machine", found only where the GM places one: a traded Pokemon with
// one is noted, so nobody expects it to evolve.
import { newId } from './backend.js';
import * as C from './characters.js';
import * as D from './days.js';
import { roll } from './dice.js';
import { load as loadRules, settingOf } from './rules.js';

export const SIDES = ['a', 'b'];
/** 🏠 Rules/03: Companion Points after a trade: Rage or Fear is kept as it is; otherwise 1 Friendship. */
export function tradedCompanion(companion) {
  const kind = companion?.kind;
  if ((kind === 'rage' || kind === 'fear') && +companion.points > 0) return { kind, points: +companion.points };
  return { kind: 'friendship', points: 1 };
}
export const other = k => (k === 'a' ? 'b' : 'a');
export const pkLabel = p => p.name || p.nickname || p.species || 'Pokemon';

/** Whether this person can act for a side: its player, or the campaign owner. */
export const canActFor = (camp, side) => !!side && (camp.isOwner || (!!side.owner && side.owner === camp.me.email));

/** Whether this person can answer an offer: b's player or the owner (for an NPC trade, a's). */
export const canAnswer = (camp, t) => (t.npc ? canActFor(camp, t.a) : canActFor(camp, t.b));

/** A side as one line: "Pikachu (R3), 2 Potion, P500". */
export function sideText(side) {
  const parts = [
    ...(side.pokemon || []).map(p => `${pkLabel(p)}${p.species && pkLabel(p) !== p.species ? ` (${p.species})` : ''} R${+p.rank || 1}`),
    ...(side.items || []).map(i => `${i.qty} ${i.item}`),
    ...(+side.money ? [`P${(+side.money).toLocaleString()}`] : []),
  ];
  return parts.join(', ') || 'nothing';
}

/**
 * What a trainer's side is short of now: Pokemon no longer theirs, items or money they don't have.
 * NPC sides are never checked. Returns a list of readable problems.
 */
export function shortfalls(camp, side) {
  if (!side?.trainerId) return [];
  const out = [];
  for (const p of side.pokemon || []) {
    const cur = camp.get('pokemon', p.id);
    if (!cur || cur.trainerId !== side.trainerId) out.push(`${side.name} no longer has ${pkLabel(p)}`);
  }
  const h = C.holdings(camp.all('ledger'), side.trainerId);
  for (const i of side.items || []) {
    const have = h.items.get(i.item) || 0;
    if (have < i.qty) out.push(`${side.name} has ${have} ${i.item}, not ${i.qty}`);
  }
  if ((+side.money || 0) > h.money) out.push(`${side.name} has P${h.money.toLocaleString()}, not P${(+side.money).toLocaleString()}`);
  return out;
}

/** Checks a new offer before it's saved. Returns problems (empty when it's fine). */
export function checkOffer(camp, t) {
  const out = [];
  if (!t.a?.trainerId) out.push('Pick your trainer.');
  if (!t.npc && !t.b?.trainerId) out.push('Pick who to trade with.');
  if (!t.npc && t.a?.trainerId === t.b?.trainerId) out.push('A trainer can\'t trade with themselves.');
  if (t.npc && !String(t.npc).trim()) out.push('Give the NPC a name.');
  const empty = s => !(s?.pokemon || []).length && !(s?.items || []).length && !+s?.money;
  if (empty(t.a) && empty(t.b)) out.push('Put something in the trade.');
  for (const k of SIDES) for (const i of t[k]?.items || []) if (!(i.qty > 0)) out.push(`Give a quantity for ${i.item}.`);
  if (t.npc) for (const p of t.b?.pokemon || []) if (!p.species) out.push('Give each of the NPC\'s Pokemon a species.');
  out.push(...shortfalls(camp, t.a));
  if (!t.npc) out.push(...shortfalls(camp, t.b));
  return out;
}

/** The ledger entries for the items and money: each side's goes out, and in to the other side. */
export function ledgerEntries(t, by, gameDate) {
  const list = [];
  const who = k => (k === 'b' && t.npc ? t.npc : t[k].name);
  for (const k of SIDES) {
    const from = t[k], to = t[other(k)];
    const base = { reason: 'traded', gameDate, by, transfer: t.id, trade: t.id };
    for (const i of from.items || []) {
      if (from.trainerId) list.push({ ...base, holder: from.trainerId, item: i.item, qty: -i.qty, money: 0, note: `Trade with ${who(other(k))}` });
      if (to.trainerId) list.push({ ...base, holder: to.trainerId, item: i.item, qty: i.qty, money: 0, note: `Trade with ${who(k)}` });
    }
    if (+from.money) {
      if (from.trainerId) list.push({ ...base, holder: from.trainerId, item: '', qty: 0, money: -from.money, note: `Trade with ${who(other(k))}` });
      if (to.trainerId) list.push({ ...base, holder: to.trainerId, item: '', qty: 0, money: +from.money, note: `Trade with ${who(k)}` });
    }
  }
  return list;
}

/** Notes for the Pokemon that changed hands that evolve by trade in the games (see the 🏠 above). */
export function evolutionFlags(t, dex) {
  const flags = [];
  for (const k of SIDES) {
    for (const p of t[k].pokemon || []) {
      const opts = D.evolutionOptions(C.speciesInfo(dex.get(p.species))?.evolution);
      for (const o of opts.filter(x => /evolution rock|machine/i.test(x.needs))) {
        const to = k === 'a' ? (t.npc || t.b.name) : t.a.name;
        const rankOk = o.rank === null || (+p.rank || 1) >= o.rank;
        flags.push(`${pkLabel(p)}${pkLabel(p) !== p.species ? ` (${p.species})` : ''} went to ${to}: in the games it evolves by trade${o.into ? ` into ${o.into}` : ''}. The trade doesn't evolve it here (🏠 Rules/05): it needs ${o.rank ? `Rank ${o.rank} and ` : ''}an Evolution Rock/Machine, found only where the GM places one${rankOk ? '' : ` (it is Rank ${+p.rank || 1})`}.`);
      }
    }
  }
  return flags;
}

async function dexMap(camp) {
  const setting = settingOf(camp);
  const dex = new Map();
  try { for (const e of (await loadRules(camp)).entries) if (e.kind === `pokemon-${setting}`) dex.set(e.name, e.row); } catch { /* no rules data */ }
  return dex;
}

// ------------------------------------------------------------------ making and answering
/** Saves a new offer from side a. For an NPC trade the player's confirm is the whole trade. */
export async function offer(camp, t) {
  const rec = { ...t, id: t.id || newId(), status: 'offered', by: camp.me.email, at: Date.now(), gameDate: camp.today(), parts: { a: false, b: false } };
  await camp.put('trades', rec, `Trade offered: ${rec.a.name} ↔ ${rec.npc || rec.b.name}`);
  if (rec.npc) return accept(camp, rec.id);
  return { trade: rec, problems: [] };
}

/** b says yes. Re-checks both sides, moves the items and money, then the Pokemon it can. */
export async function accept(camp, id) {
  const t = camp.get('trades', id);
  if (!t || t.status !== 'offered') return { problems: ['This trade is no longer open.'] };
  if (!canAnswer(camp, t)) return { problems: [`Only ${t.b.name}'s player or the campaign owner can accept.`] };
  const problems = [...shortfalls(camp, t.a), ...(t.npc ? [] : shortfalls(camp, t.b))];
  if (problems.length) return { problems };
  const gameDate = camp.today();
  const ledgerIds = [];
  for (const e of ledgerEntries(t, camp.me.email, gameDate)) {
    const id2 = newId();
    await camp.put('ledger', { id: id2, at: Date.now(), ...e });
    ledgerIds.push(id2);
  }
  const dex = await dexMap(camp);
  const done = { ...t, status: 'accepted', answeredBy: camp.me.email, answeredAt: Date.now(), answeredOn: gameDate, ledgerIds, flags: evolutionFlags(t, dex), problems: [] };
  await camp.put('trades', done, `Trade accepted: ${t.a.name} ↔ ${t.npc || t.b.name}`);
  await settleMine(camp, { only: id, dex });
  return { trade: camp.get('trades', id), problems: [] };
}

export async function decline(camp, id) {
  const t = camp.get('trades', id);
  if (!t || t.status !== 'offered' || !canAnswer(camp, t)) return;
  await camp.put('trades', { ...t, status: 'declined', answeredBy: camp.me.email, answeredAt: Date.now() }, `Trade declined: ${t.a.name} ↔ ${t.b.name}`);
}

export async function cancel(camp, id) {
  const t = camp.get('trades', id);
  if (!t || t.status !== 'offered' || !canActFor(camp, t.a)) return;
  await camp.put('trades', { ...t, status: 'cancelled', answeredBy: camp.me.email, answeredAt: Date.now() }, `Trade withdrawn: ${t.a.name} ↔ ${t.b.name}`);
}

// ------------------------------------------------------------------ moving the Pokemon
const busy = new Map();   // trade id → the settling in progress, so a second call waits for it

/**
 * Does every part of an accepted trade that this person can: moves a side's Pokemon to the other
 * trainer, and adds what that side received to its trainer's Pokedex. Safe to call often.
 */
/** What settleMine reads and writes: load these first. */
export const SETTLE_COLLECTIONS = ['trades', 'trainers', 'pokemon', 'rules', 'rolls', 'meta'];

/**
 * Finishes this person's part of any accepted trade (moving their Pokemon), whichever screen is
 * open: now, and whenever the trades change. What settling reads loads first, and only when
 * there's an accepted trade, which is rare. Returns an off function.
 */
export function startSettling(camp) {
  let on = true;
  const settle = async () => {
    if (!on || !camp.all('trades').some(t => t.status === 'accepted')) return;
    await camp.need(SETTLE_COLLECTIONS);
    if (on) settleMine(camp).catch(e => console.error('trade', e));
  };
  settle();
  const off = camp.onChange(coll => { if (coll === 'trades') settle(); });
  return () => { on = false; off(); };
}

export async function settleMine(camp, { only = null, dex = null } = {}) {
  const open = camp.all('trades').filter(t => t.status === 'accepted' && (!only || t.id === only));
  for (const t0 of open) {
    if (busy.has(t0.id)) { await busy.get(t0.id); continue; }
    const mine = SIDES.filter(k => !t0.parts?.[k] && (k === 'b' && t0.npc ? canActFor(camp, t0.a) : canActFor(camp, t0[k])));
    if (!mine.length) continue;
    let finish;
    busy.set(t0.id, new Promise(r => { finish = r; }));
    try {
      dex ||= await dexMap(camp);
      const notes = [];
      for (const k of mine) notes.push(...await settlePart(camp, camp.get('trades', t0.id), k, dex));
      const t = camp.get('trades', t0.id);
      const parts = { ...(t.parts || {}) };
      for (const k of mine) parts[k] = true;
      const all = SIDES.every(k => parts[k]);
      await camp.put('trades', { ...t, parts, status: all ? 'done' : 'accepted', problems: [...(t.problems || []), ...notes], ...(all ? { doneAt: Date.now() } : {}) },
        all ? `Trade done: ${t.a.name} ↔ ${t.npc || t.b.name}` : `Trade: ${k2name(t, mine)}'s side done`);
    } finally { busy.delete(t0.id); finish(); }
  }
}
const k2name = (t, ks) => ks.map(k => (k === 'b' && t.npc ? t.npc : t[k].name)).join(' and ');

/** One side's part. For the NPC's side (b with an NPC) this makes the Pokemon the player receives. */
async function settlePart(camp, t, k, dex) {
  const notes = [];
  const from = t[k], to = t[other(k)];
  if (k === 'b' && t.npc) {
    // the NPC's Pokemon: new sheets for the player, with the Rules/04 generation rolls
    const trainer = camp.get('trainers', t.a.trainerId);
    if (!trainer) return [`${t.a.name} is gone, so the NPC's Pokemon weren't added`];
    for (const np of from.pokemon || []) await makePokemon(camp, trainer, np, dex, t);
    await addToDex(camp, trainer.id, (from.pokemon || []).map(p => p.species), dex);
    return notes;
  }
  if (k === 'a' && t.npc) {
    // the player's Pokemon go to the NPC: their sheets are deleted (the History screen keeps them)
    for (const p of from.pokemon || []) {
      const cur = camp.get('pokemon', p.id);
      if (!cur || cur.trainerId !== from.trainerId) { notes.push(`${pkLabel(p)} wasn't with ${from.name} any more, so it stayed where it is`); continue; }
      await camp.del('pokemon', p.id, `Traded ${pkLabel(p)} to ${t.npc}`);
    }
    return notes;
  }
  const dest = camp.get('trainers', to.trainerId);
  if (!dest) return [`${to.name} is gone, so ${from.name}'s Pokemon stayed`];
  let teamSize = camp.all('pokemon').filter(p => p.trainerId === dest.id && p.place !== 'box').length;
  for (const p of from.pokemon || []) {
    const cur = camp.get('pokemon', p.id);
    if (!cur || cur.trainerId !== from.trainerId) { notes.push(`${pkLabel(p)} wasn't with ${from.name} any more, so it didn't move`); continue; }
    const place = teamSize < 6 ? 'team' : 'box';
    if (place === 'team') teamSize++;
    await camp.put('pokemon', { ...cur, owner: dest.owner, trainerId: dest.id, place, order: Date.now(), companion: tradedCompanion(cur.companion), tradedIn: { from: from.name, date: t.answeredOn || camp.today(), trade: t.id } },
      `Traded ${pkLabel(p)} to ${dest.name}`);
  }
  // what this side received goes in its own trainer's Pokedex
  await addToDex(camp, from.trainerId, (to.pokemon || []).map(p => p.species), dex);
  return notes;
}

async function addToDex(camp, trainerId, species, dex) {
  const t = camp.get('trainers', trainerId);
  if (!t || !species.length) return;
  const d = { seen: [...(t.dex?.seen || [])], caught: [...(t.dex?.caught || [])] };
  let changed = false;
  for (const s of species) {
    if (!s || (dex.size && !dex.has(s))) continue;
    if (!d.seen.includes(s)) { d.seen.push(s); changed = true; }
    if (!d.caught.includes(s)) { d.caught.push(s); changed = true; }
  }
  if (changed) await camp.put('trainers', { ...t, dex: d }, `Pokedex: traded for ${species.join(', ')}`);
}

/** A new sheet for a Pokemon from an NPC, from the dex, with the generation rolls (logged). */
async function makePokemon(camp, trainer, np, dex, t) {
  const species = [...dex.keys()].find(k => k.toLowerCase() === String(np.species).trim().toLowerCase()) || String(np.species).trim();
  const info = C.speciesInfo(dex.get(species)) || { types: [], base: {}, abilities: [], hidden: '', speciesSkill: '', growth: 'Standard' };
  const rank = C.clampRank(+np.rank || 1);
  const tera = C.teraOn(camp);
  const team = camp.all('pokemon').filter(p => p.trainerId === trainer.id && p.place !== 'box').length;
  const p = {
    id: newId(), owner: trainer.owner, trainerId: trainer.id, place: team < 6 ? 'team' : 'box', order: Date.now(), at: Date.now(),
    species, nickname: String(np.nickname || '').trim(), rank, exp: C.GROWTH[info.growth][rank - 1], growth: info.growth,
    types: info.types, base: info.base, nature: '', vitamins: [], ability: info.abilities[0] || '',
    moves: ['', '', '', ''], gender: '', shiny: false, size: 'Average', speciesSkill: info.speciesSkill,
    randomSkill: '', teraType: tera ? info.types[0] || '' : '', heldItem: '', status: [], teraUsed: false,
    notes: `Traded from ${t.npc} on ${t.answeredOn || camp.today()}.`,
    companion: tradedCompanion(null),   // 🏠 Rules/03: traded Pokemon start at 1 Friendship
    tradedIn: { from: t.npc, date: t.answeredOn || camp.today(), trade: t.id },
  };
  const rolled = [];
  const d = (sides, what, meta) => { const r = roll(`d${sides}`); rolled.push({ sides, result: r, meta }); return r.total; };
  const { eggMoves, ...fields } = C.rollNewPokemon(info, d, { tera }).fields;
  Object.assign(p, fields);
  if (eggMoves) p.notes += ` Egg moves: ${eggMoves} to pick.`;
  for (const r of C.genRollEntries(rolled, `${species} from ${t.npc}`)) await camp.addRoll(r);
  p.health = C.pokemonMaxHealth(p);
  await camp.put('pokemon', p, `Traded ${p.nickname || species} from ${t.npc} to ${trainer.name}`);
}
