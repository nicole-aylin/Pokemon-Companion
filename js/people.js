// NPCs and rumors: the lists' extra fields, the random NPC generator (feature 6), the rumor list
// and generator (feature 8), and the Tasmere NPC and rumor import.
//
// NPCs and factions are story.js records (npcs / gm_npcs). Step 9 adds to an NPC:
//   roleKind, foundAt (text: the local place), pokemon (text), team [rolled Pokemon], quirk,
//   sideQuest, personality, wants. Their GM-only part is gm_notes/{npc id} { basedOn, hooks, text }.
//
// rumors/{id} (heard) or gm_rumors/{id} (not yet heard: players can't see it)
//   { text, status: 'unheard'|'heard'|'following'|'resolved', where (place id), heardFrom (NPC id),
//     points [{ kind: 'place'|'npc'|'pokemon'|'swarm', id, name }], pointsText, threadId,
//     truthShown, truth (only once shown), heardOn, created, log [...] }
// The truth always lives in gm_notes/{rumor id} { truth: 'true'|'partly'|'false'|'', text, rolls }:
// players see it only once the GM reveals it, which copies it onto the rumor.
//
// meta/storyTables { npc: { first: [20], surname, role, personality, wants, quirk },
//                    rumor: { source: [20], subject, detail } } the campaign's own tables
import { newId } from './backend.js';
import * as E from './encounters.js';
import * as C from './characters.js';
import { evolutionOptions } from './days.js';
import { untag } from './store.js';

// ------------------------------------------------------------------ NPC fields
export const ROLE_KINDS = [['gym-leader', 'Gym leader'], ['townsperson', 'Townsperson'], ['villain', 'Villain team'], ['rival', 'Rival'],
  ['league', 'League or Ranger'], ['professor', 'Professor'], ['trainer', 'Trainer'], ['other', 'Other']];
export const roleKindName = k => (ROLE_KINDS.find(x => x[0] === k) || [null, ''])[1];

/**
 * The letter on an NPC's icon: the first letter of their nickname, the part of the name in quotes
 * ('Tilly "Tink" McKenna' → T of Tink, '"Bramble"' → B), else of the name. Quotes and other marks
 * are skipped, so a name never shows as a speech mark.
 */
export function npcInitial(name) {
  const s = String(name || '');
  const nick = s.match(/["“”«»]\s*([^"“”«»]*?)\s*["“”«»]/);
  const first = t => (String(t).match(/[\p{L}\p{N}]/u) || [''])[0].toUpperCase();
  return (nick && first(nick[1])) || first(s) || '?';
}

// ------------------------------------------------------------------ the generator tables
// ⚠️ A first draft (feature 6 and 8). Each campaign can change them (meta/storyTables).
export const NPC_COLUMNS = [['first', 'First name'], ['surname', 'Surname'], ['role', 'Role'], ['personality', 'Personality'], ['wants', 'Wants to…'], ['quirk', 'Quirk']];
export const NPC_TABLES = {
  first: ['Jack', 'Mia', 'Kai', 'Aroha', 'Lachlan', 'Matilda', 'Priya', 'Hamish', 'Mele', 'Darcy', 'Tane', 'Ruby', 'Sione', 'Chloe', 'Oscar', 'Mei', 'Ngaio', 'Zara', 'Billie', 'Wiremu'],
  surname: ['Nguyen', 'Smith', 'Kelly', 'Tan', 'Patel', 'Murphy', 'Walker', 'Ngata', 'Brown', 'Fitzgerald', 'O’Brien', 'Rossi', 'Papadopoulos', 'Kaur', 'Taylor', 'Parata', 'Wilson', 'Ah Kee', 'Morrison', 'Silva'],
  role: ['Ace Trainer (T)', 'Pokemon Breeder (T)', 'Fisher (T)', 'Hiker (T)', 'Ranger (T)', 'Pokemon Center nurse', 'Researcher (T)', 'Station hand', 'Ferry captain', 'Busker (T)',
    'Chef', 'Tour guide', 'Miner', 'Surfer (T)', 'Camper (T)', 'Shopkeeper', 'Reporter', 'Retired champion (T)', 'Collector (T)', 'Kid trainer (T)'],
  personality: ['Cheerful', 'Gruff', 'Nervous', 'Boastful', 'Kind', 'Sarcastic', 'Curious', 'Lazy', 'Stern', 'Dreamy', 'Chatty', 'Shy', 'Competitive', 'Suspicious', 'Laid-back', 'Dramatic', 'Wise', 'Grumpy', 'Earnest', 'Mischievous'],
  wants: ['prove themselves in battle', 'find a lost Pokemon', 'protect their town', 'get rich', 'catch a rare species', 'win a Contest Ribbon', 'pay off a debt', 'uncover a secret', 'escape their past', 'help their family',
    'become a gym leader', 'finish their research', 'get back at a rival', 'find a cure', 'make a friend', 'see the whole region', 'keep a promise', 'expose the villain team', 'join the villain team', 'retire in peace'],
  quirk: ['Always eating something', 'Talks about themselves in the third person', 'Collects bottle caps', 'Far too formal', 'Makes terrible puns', 'Narrates their own battles', 'Afraid of one common Pokemon type',
    'Always checking the weather', 'Hums all the time', 'Gets Pokemon names wrong', 'Dresses in their Pokemon’s colours', 'Gives everyone a nickname', 'Never sits down', 'Carries far too many Potions',
    'Tells very long stories', 'Photographs everything', 'Whispers', 'Laughs at the wrong moments', 'Quotes their nan', 'Always barefoot'],
};
export const RUMOR_COLUMNS = [['source', 'Source'], ['subject', 'Subject'], ['detail', 'Detail']];
export const RUMOR_TABLES = {
  source: ['A gym leader', 'A barkeep', 'A kid trainer', 'A Pokemon Center nurse', 'A fisher', 'A truckie', 'A ferry captain', 'A shopkeeper', 'A news broadcast', 'A social media post',
    'A travelling trainer', 'A ranger', 'A researcher', 'A miner', 'A farmer', 'An old-timer', 'A busker', 'A villain team grunt (overheard)', 'A notice board or letter', 'A Pokemon (Empathy check)'],
  subject: ['a rare Pokemon', 'the current swarm', 'a Pokemon hidden on a nearby route', 'a legendary Pokemon', 'a hidden item', 'a lost trainer', 'the villain team’s plan', 'a gym leader', 'a secret place', 'a ruin or shrine',
    'a strange weather event', 'a shipwreck', 'a fossil', 'a tournament or contest', 'a missing Pokemon', 'a new item at the mart', 'a rival', 'an NPC from the list', 'a Tera phenomenon', 'a ghost story'],
  detail: ['has been seen at night', 'is moving towards town', 'is guarded by something', 'only appears in certain weather', 'was stolen', 'is in danger', 'is worth a fortune', 'is cursed', 'isn’t what it seems', 'has gone missing',
    'was found by a kid', 'is being hunted', 'is a trap', 'is tied to an old legend', 'is causing trouble', 'will be gone within a week', 'needs help', 'was there long ago', 'is wanted by someone else too', 'can only be reached with the right skill'],
};
// The Where and Truth d6 (feature 8). These two aren't editable: the app acts on them.
export const WHERE = ['here', 'here', 'nearby', 'nearby', 'random', 'unknown'];
export const WHERE_LABEL = { here: 'This town', nearby: 'A nearby route or place', random: 'A random place in the region', unknown: 'Somewhere the party hasn’t heard of yet' };
export const TRUTH = ['true', 'true', 'true', 'partly', 'partly', 'false'];
export const TRUTHS = [['true', 'True'], ['partly', 'Partly true'], ['false', 'False']];
export const truthName = t => (TRUTHS.find(x => x[0] === t) || [null, 'Not set'])[1];

const okColumn = c => Array.isArray(c) && c.length === 20 && c.every(x => typeof x === 'string' && x.trim());
/** The campaign's generator tables: meta/storyTables over the defaults, column by column. */
export function tablesOf(camp) {
  const s = camp?.get?.('meta', 'storyTables') || {};
  const pick = (defs, own) => Object.fromEntries(Object.entries(defs).map(([k, v]) => [k, okColumn(own?.[k]) ? own[k] : v]));
  return { npc: pick(NPC_TABLES, s.npc), rumor: pick(RUMOR_TABLES, s.rumor) };
}
/** Reads a textarea's lines into a column of 20, or an error. */
export function parseColumn(text, label) {
  const lines = String(text || '').split('\n').map(x => x.trim()).filter(Boolean);
  return lines.length === 20 ? { ok: true, rows: lines } : { ok: false, error: `${label} needs 20 lines (it has ${lines.length}).` };
}

// ------------------------------------------------------------------ NPC generator (feature 6)
export const isTrainerRole = r => /\(T\)\s*$/.test(r || '');
export const roleName = r => String(r || '').replace(/\s*\(T\)\s*$/, '');
export const TEAM_SIZE = { easy: 1, average: 2, hard: 3, 'very-hard': 4 };   // Easy 1 … Very Hard 4 (feature 6)

/** A die the size of a list (1 … n). A list of one needs no roll: the dice have at least 2 sides. */
export const pickIndex = (n, d, why) => (n > 1 ? d(n, why) : 1);

/** Rolls one d20 column. d(sides, why) is a recorder (encounters.js). */
export const rollColumn = (tables, col, d) => {
  const n = d(20, NPC_COLUMNS.find(c => c[0] === col)?.[1] || col);
  return { n, text: tables[col][n - 1] };
};

/** Rolls a whole NPC: every column, then a d10 attitude (the Reaction scale). */
export function rollNpc(tables, d) {
  const out = { rolls: {} };
  for (const [col] of NPC_COLUMNS) { const r = rollColumn(tables, col, d); out[col] = r.text; out.rolls[col] = r.n; }
  out.attitude = d(10, 'attitude to the party');
  return out;
}

/** The dex split by rarity for trainer teams: Common, Uncommon and Rare only. */
export function dexGroups(dex) {
  const g = { common: [], uncommon: [], rare: [] };
  for (const [name, row] of dex) {
    const r = String(row?.Rarity || '').trim().toLowerCase();
    if (g[r]) g[r].push(name);
  }
  for (const k of Object.keys(g)) g[k].sort();
  return g;
}

// The types a trainer's role draws from (settled 31 Dec 2026, To-Revisit.md): a Fisher's team is
// Water types, a Hiker's Rock, Ground and Fighting. Matched on the role's words, so a role typed
// by hand ("Bird Keeper", "Black Belt") works too. A role with no match draws from any type.
export const ROLE_TYPES = [
  [/fisher|fisherman|angler|swimmer|sailor|diver|surfer|ferry|beach/i, ['Water']],
  [/hiker|miner|ruin maniac|backpacker/i, ['Rock', 'Ground', 'Fighting']],
  [/ranger|camper|picnicker|bushwalker|station hand|farmer/i, ['Grass', 'Bug', 'Normal', 'Flying']],
  [/bug catcher|bug maniac/i, ['Bug']],
  [/bird keeper|pilot/i, ['Flying']],
  [/black ?belt|battle girl|athlete|boxer|martial/i, ['Fighting']],
  [/researcher|scientist|scholar|engineer|professor/i, ['Electric', 'Steel', 'Psychic']],
  [/busker|musician|performer|artist|dancer|idol|beauty|contest/i, ['Normal', 'Fairy', 'Psychic']],
  [/breeder|nurse|kindergarten|carer/i, ['Normal', 'Fairy']],
  [/psychic|medium|mystic|channeler|hex maniac/i, ['Psychic', 'Ghost']],
  [/kid trainer|youngster|lass|schoolkid/i, ['Normal', 'Bug', 'Flying']],
  [/chef|cook/i, ['Fire', 'Normal']],
  [/firebreather|kindler|volcano/i, ['Fire']],
  [/skier|snowboarder|boarder/i, ['Ice']],
  [/guitarist|rocker|electrician/i, ['Electric']],
  [/dragon tamer|ace trainer|veteran|retired champion/i, ['Dragon', 'Fighting', 'Steel', 'Water', 'Fire', 'Grass']],
  [/grunt|villain|thug|punk|biker|delinquent/i, ['Dark', 'Poison']],
];
/** The types a role draws from, or [] for any type. `gymType` (a gym leader's) wins. */
export function roleTypes(role, { roleKind = '', gymType = '' } = {}) {
  if (gymType) return [gymType];
  if (roleKind === 'villain') return ['Dark', 'Poison'];
  const hit = ROLE_TYPES.find(([re]) => re.test(String(role || '')));
  return hit ? hit[1] : [];
}

/**
 * Picks a species for a trainer's team: the Tasmere rarity d6 (1–3 Common, 4–5 Uncommon, 6 Rare),
 * then a die the size of that group. With `types`, only species of one of those types are in the
 * groups; a group with none of them uses its whole list, and an empty group falls back to Common.
 */
export function pickSpecies(groups, d, { types = [], dex = null } = {}) {
  const n = d(6, 'team rarity');
  let rarity = E.rarityFor(n);
  const fits = name => !types.length || !dex || (C.speciesInfo(dex.get(name))?.types || []).some(t => types.includes(t));
  const listOf = r => { const all = groups[r] || []; const typed = all.filter(fits); return typed.length ? typed : all; };
  if (!listOf(rarity).length || (types.length && dex && !listOf(rarity).some(fits) && listOf('common').some(fits))) rarity = 'common';
  const list = listOf(rarity);
  if (!list.length) return { species: null, rarity, rolls: [n] };
  const i = pickIndex(list.length, d, `which ${rarity} species`);
  return { species: list[i - 1], rarity, rolls: [n, i] };
}

/** What each species evolves from, by Rank: Map species → { from, rank }. */
export function preEvolutions(dex) {
  const out = new Map();
  for (const [name, row] of dex) {
    for (const o of evolutionOptions(C.speciesInfo(row)?.evolution)) {
      if (o.into && dex.has(o.into) && !out.has(o.into)) out.set(o.into, { from: name, rank: o.rank });
    }
  }
  return out;
}

/**
 * Fits a species to a Rank (settled 31 Dec 2026): steps back to its pre-evolution while it
 * couldn't have evolved by that Rank yet, then evolves while an evolution's Rank is reached (a
 * die picks between branches). Returns { species, steps: [text] }.
 */
export function fitToRank(dex, species, rank, d, pre = preEvolutions(dex)) {
  let cur = species;
  const steps = [];
  for (let guard = 0; guard < 4; guard++) {
    const back = pre.get(cur);
    if (!back || back.rank === null || back.rank <= rank) break;
    steps.push(`${cur} → ${back.from} (it evolves at Rank ${back.rank})`);
    cur = back.from;
  }
  for (let guard = 0; guard < 4; guard++) {
    const opts = evolutionOptions(C.speciesInfo(dex.get(cur))?.evolution).filter(o => o.rank !== null && o.rank <= rank && o.into && dex.has(o.into));
    const into = [...new Set(opts.map(o => o.into))];
    if (!into.length) break;
    const next = into[pickIndex(into.length, d, `which evolution of ${cur}`) - 1];
    steps.push(`${cur} → ${next} (Rank ${rank})`);
    cur = next;
  }
  return { species: cur, steps };
}

/**
 * A trainer NPC's team: the Tasmere 2d6 difficulty sets how many (Easy 1 … Very Hard 4) and the
 * Rank (the encounter generator's Rank option, from the party's average Rank). The role picks the
 * types (roleTypes), and each Pokemon evolves to fit the Rank (fitToRank).
 * Returns { total, band, size, rank, types, members: [wild Pokemon from encounters.js generate] }.
 */
export function rollTeam({ dex, settings = E.DEFAULTS, avg, d, tera = false, role = '', roleKind = '', gymType = '' }) {
  const a = d(6, 'team difficulty'), b = d(6, 'team difficulty');
  const band = E.bandFor(a + b, settings);
  const size = TEAM_SIZE[band.key] || 1;
  const { rank } = E.plan(band, 'rank', avg);
  const groups = dexGroups(dex);
  const types = roleTypes(role, { roleKind, gymType });
  const pre = preEvolutions(dex);
  const members = [];
  for (let i = 0; i < size; i++) {
    const pick = pickSpecies(groups, d, { types, dex });
    if (!pick.species) break;
    const { species } = fitToRank(dex, pick.species, rank, d, pre);
    const { wild } = E.generate(dex.get(species), rank, d, { tera });
    members.push(teamMember(wild));
  }
  return { total: a + b, band: band.label, size, rank, types, members };
}

/**
 * An NPC's team as Pokemon sheets for the combat tracker: each member's own rolls (nature,
 * ability, gender …) on a sheet with its dice and Health. No dice are rolled.
 */
export function teamSheets(team, dex) {
  return (team || []).filter(m => dex.has(m.species)).map(m => {
    const { wild } = E.generate(dex.get(m.species), +m.rank || 1, () => 1);
    const sheet = { ...wild, ...m, rank: +m.rank || 1 };
    sheet.maxHealth = C.pokemonMaxHealth(sheet);
    sheet.health = sheet.maxHealth;
    return sheet;
  });
}

/** The parts of a rolled Pokemon an NPC keeps on its record. */
export const teamMember = w => ({ species: w.species, rank: w.rank, gender: w.gender || '', nature: w.nature || '', ability: w.ability || '',
  size: w.size || '', shiny: !!w.shiny, randomSkill: w.randomSkill || '', teraType: w.teraType || '', eggMoves: w.eggMoves || 0 });
export const memberLine = m => `${m.species}${m.shiny ? ' ✨' : ''}, Rank ${m.rank}${[m.gender, m.nature, m.ability].filter(Boolean).length ? ` · ${[m.gender, m.nature, m.ability].filter(Boolean).join(' · ')}` : ''}`;

/** A generated NPC as a record for the list (not saved). */
export function npcFromRoll(camp, g, { place = '', trainerIds = [] } = {}) {
  const trainer = isTrainerRole(g.role);
  const rec = {
    kind: 'npc', name: `${g.first} ${g.surname}`.trim(), role: roleName(g.role), roleKind: trainer ? 'trainer' : 'townsperson',
    place, faction: '', villain: false, foundAt: '', personality: g.personality, wants: g.wants, quirk: g.quirk,
    notes: `${g.personality}. Wants to ${g.wants}.`, pokemon: '', team: g.team?.members || [], sideQuest: '',
    attitudes: {}, log: [], created: camp.today(), generated: true,
  };
  for (const id of trainerIds) {
    rec.attitudes[id] = g.attitude;
    rec.log.push({ at: Date.now(), gameDate: camp.today(), by: camp.me.email, trainerId: id, from: 0, to: g.attitude, reason: 'Generator roll' });
  }
  return rec;
}

// ------------------------------------------------------------------ rumors (feature 8)
export const RUMOR_STATUS = [['unheard', 'Not yet heard'], ['heard', 'Heard'], ['following', 'Being followed'], ['resolved', 'Resolved']];
export const rumorStatus = k => (RUMOR_STATUS.find(x => x[0] === k) || RUMOR_STATUS[1])[1];

export function blankRumor(camp, extra = {}) {
  return { text: '', status: 'heard', where: '', heardFrom: '', points: [], pointsText: '', threadId: '', truthShown: false,
    heardOn: '', created: camp.today(), log: [], ...extra };
}

// Subjects that name something in the campaign, by their words (so an edited table still works).
const FILLS = [
  ['swarm', /\bswarm\b/i],
  ['hidden-pokemon', /hidden on a nearby route/i],
  ['npc', /\bnpc from the list\b/i],
  ['gym-leader', /\bgym leader\b/i],
  ['rival', /\brival\b/i],
];
export const fillKind = subject => (FILLS.find(([, re]) => re.test(subject || '')) || [null])[0];

const pickFrom = (list, d, why) => (list.length ? list[pickIndex(list.length, d, why) - 1] : null);
const sentence = s => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Fills in a subject from the campaign. ctx gives the campaign's data (see rollRumor). Returns
 * { text, point } or null when there's nothing to fill it with (the generator then rerolls).
 */
export function fillSubject(kind, subject, ctx, d) {
  switch (kind) {
    case 'swarm': {
      const s = pickFrom(ctx.swarms || [], d, 'which swarm');
      return s ? { text: `the ${s.species} swarm on ${s.placeName}`, point: { kind: 'swarm', id: s.routeId, name: `${s.species} swarm` } } : null;
    }
    case 'hidden-pokemon': {
      const p = pickFrom(ctx.hiddenPokemon || [], d, 'which hidden Pokemon');
      return p ? { text: `a ${p.species} on ${p.placeName}`, point: { kind: 'pokemon', id: p.placeId, name: p.species } } : null;
    }
    case 'npc': {
      const n = pickFrom((ctx.npcs || []).filter(x => x.kind !== 'faction'), d, 'which NPC');
      return n ? { text: n.name, point: { kind: 'npc', id: n.id, name: n.name } } : null;
    }
    case 'gym-leader': case 'rival': {
      const list = (ctx.npcs || []).filter(x => x.roleKind === kind);
      if (!list.length) return { text: subject, point: null };   // nothing to name: keep the words
      const n = pickFrom(list, d, kind === 'rival' ? 'which rival' : 'which gym leader');
      return { text: `${kind === 'rival' ? 'the rival' : 'the gym leader'} ${n.name}`, point: { kind: 'npc', id: n.id, name: n.name } };
    }
    default: return { text: subject, point: null };
  }
}

/**
 * Rolls a random rumor. d(sides, why) is a recorder. ctx:
 *   here        the place the party is in, or null
 *   nearby      places near it (from the region builder's nearby lists and its routes)
 *   places      every place players can see (for "a random place")
 *   hidden      places hidden from players (for "somewhere the party hasn't heard of yet")
 *   swarms      [{ species, routeId, placeName }] active swarms
 *   hiddenPokemon [{ species, placeId, placeName }] Pokemon players can't see on nearby lists
 *   npcs        every NPC and faction
 * `keep` holds parts to keep from an earlier roll (a reroll of one part).
 */
export function rollRumor(tables, ctx, d, keep = {}) {
  const T = tables.rumor || tables;
  const r = { rolls: {}, points: [] };
  for (const [col, label] of [['source', 'Source'], ['detail', 'Detail']]) {
    if (keep[col]) { r[col] = keep[col]; r.rolls[col] = keep.rolls?.[col]; continue; }
    const n = d(20, label); r[col] = T[col][n - 1]; r.rolls[col] = n;
  }
  if (keep.subject) Object.assign(r, { subject: keep.subject, subjectText: keep.subjectText, rolls: { ...r.rolls, subject: keep.rolls?.subject } }, keep.subjectPoint ? { subjectPoint: keep.subjectPoint } : {});
  else {
    for (let tries = 0; tries < 20; tries++) {
      const n = d(20, 'Subject');
      const subject = T.subject[n - 1];
      const fill = fillSubject(fillKind(subject), subject, ctx, d);
      if (!fill) continue;   // nothing in the campaign to fill it with: reroll
      Object.assign(r, { subject, subjectText: fill.text, subjectPoint: fill.point });
      r.rolls.subject = n;
      break;
    }
    if (!r.subject) Object.assign(r, { subject: 'a rare Pokemon', subjectText: 'a rare Pokemon' });
  }
  if (keep.whereKind) Object.assign(r, { whereKind: keep.whereKind, place: keep.place, rolls: { ...r.rolls, where: keep.rolls?.where } });
  else {
    const n = d(6, 'Where');
    r.rolls.where = n;
    r.whereKind = WHERE[n - 1];
    const pools = { here: ctx.here ? [ctx.here] : [], nearby: ctx.nearby || [], random: ctx.places || [], unknown: ctx.hidden || [] };
    let pool = pools[r.whereKind];
    if (!pool.length) pool = pools.random;
    const p = pickFrom(pool, d, WHERE_LABEL[r.whereKind]);
    r.place = p ? { id: p.id, name: p.name, hidden: !!p._hidden } : null;
  }
  if (keep.truth) { r.truth = keep.truth; r.rolls.truth = keep.rolls?.truth; }
  else { const n = d(6, 'Truth'); r.truth = TRUTH[n - 1]; r.rolls.truth = n; }
  if (r.subjectPoint) r.points.push(r.subjectPoint);
  if (r.place) r.points.push({ kind: 'place', id: r.place.id, name: r.place.name });
  r.text = `${sentence(r.source)} says ${r.subjectText} ${r.detail}${r.place ? ` (${r.place.name})` : ''}.`;
  return r;
}

/** A generated rumor as a record (not saved), plus its GM part. */
export function rumorFromRoll(camp, g, { here = '' } = {}) {
  const rec = blankRumor(camp, { text: g.text, status: 'unheard', where: here, points: g.points || [], generated: true,
    ...(g.sourceText ? { sourceText: g.sourceText } : {}), ...(g.kind === 'gossip' ? { gossip: true } : {}) });
  const gm = { truth: g.truth, text: '', rolls: g.rolls };
  return { rec, gm };
}

// ------------------------------------------------------------------ town gossip
// The second rumor generator: everyday talk the party hears from a random local or around town. It
// reads nothing from the campaign (no places, lists or NPCs), so it works in any campaign. Its
// tables are the app's own and aren't edited per campaign. A d20 picks the subject, then a d6 what's
// said about it (each subject has its own six, so every pair reads right). ⚠️ The app's own
// tables: the spec has none for gossip.
export const GOSSIP = [
  ['the baker’s Lillipup', ['keeps sneaking off at night and coming back covered in mud', 'dug up something old in the back garden', 'has been guarding the shop like something’s out there', 'won’t go near the old well any more', 'followed a stranger halfway out of town', 'has learned to open the bread cupboard']],
  ['the old lighthouse', ['has had its light on again, though nobody’s kept it for years', 'is being sold to a company from the city', 'has Ghost Pokemon in it, if you believe the kids', 'had a boat wreck on the rocks below it last week', 'has a locked room nobody’s been into', 'is where smugglers used to land their cargo']],
  ['the Pokemon Center nurse', ['has been treating a lot of injured wild Pokemon lately', 'is worried about a sickness going around', 'is short of Potions until the next delivery', 'once trained a champion’s Pokemon', 'had a strange visitor asking about a trainer’s records', 'is looking for someone to carry medicine to the next town']],
  ['the mayor', ['is about to approve a big new building on the edge of town', 'has been meeting someone after dark', 'is offering a reward for whoever deals with a problem Pokemon', 'lost a valuable family heirloom', 'is planning a festival and needs help', 'is up for re-election, and it’s getting nasty']],
  ['a trainer from out of town', ['beat everyone at the gym in one afternoon', 'has a Pokemon nobody here has seen before', 'is asking a lot of questions about the old ruins', 'lost their Pokemon in the woods and is desperate', 'is challenging anyone who looks strong', 'paid for everything with brand-new notes']],
  ['the mart', ['is getting a new item in next week', 'had a break-in, and only one strange thing was taken', 'is selling Poke Balls cheap to clear stock', 'has a back room with things they don’t put on the shelves', 'might close if business doesn’t pick up', 'had a shipment go missing on the road']],
  ['the gym', ['is closed while the leader is away', 'has a new trainer who’s unbeaten so far', 'is changing its challenge, and nobody knows to what', 'had a battle so wild it broke a wall', 'is short of trainers and looking for help', 'has a leader who’s been distracted lately']],
  ['a wild Pokemon on the edge of town', ['has been raiding the bins every night', 'is huge, far bigger than it should be', 'might be a different colour from the usual ones', 'chased a farmer’s Pokemon off his land', 'seems to be hurt and won’t let anyone near', 'is leading a whole group of them now']],
  ['the fishing boats', ['are pulling up Pokemon nobody recognises', 'won’t go out past the point any more', 'saw something enormous under the water', 'have been losing nets to something with teeth', 'had a record catch, and nobody knows why', 'found a sealed crate floating offshore']],
  ['the night market', ['has a stall selling “lucky” items that actually seem to work', 'had a fight break out over a rare Pokemon Egg', 'has a fortune teller who knew things she shouldn’t', 'is where you go to buy things the mart won’t sell', 'is moving to a new spot, and not everyone’s happy', 'has a cook whose food makes Pokemon battle better']],
  ['somebody’s Berry patch', ['was stripped bare overnight', 'is growing a Berry nobody can name', 'is being guarded by a very cranky Pokemon', 'won first prize at the show, and there are accusations', 'has been drawing wild Pokemon from all over', 'is where a lost Pokemon has been hiding']],
  ['the school', ['is taking the class on a trip somewhere dangerous', 'had a student hatch an Egg in the middle of a lesson', 'has a new teacher with a mysterious past', 'is holding a battle tournament for the kids', 'found an old map in the library', 'has had a Pokemon living in the roof all term']],
  ['the town’s oldest Pokemon', ['has started behaving like it’s waiting for something', 'went missing and turned up somewhere it couldn’t have reached', 'is said to be older than the town itself', 'reacted badly to a new arrival', 'has been staring out at the same spot for days', 'is finally ready to evolve, they reckon']],
  ['a lost Poke Ball', ['was found, and there’s still a Pokemon inside', 'turned up with an old trainer’s name scratched on it', 'is one of a dozen found in the same place', 'rolled out of a drain and started shaking', 'is an old kind nobody makes any more', 'was handed in, and nobody has come to claim it']],
  ['a stranger in a long coat', ['has been asking about the local legends', 'is staying at the inn and paying in cash', 'was seen taking notes outside the gym', 'had a Pokemon that frightened everyone', 'left town in a hurry last night', 'has been buying up every map in town']],
  ['the local Pokemon Breeder', ['has an Egg that’s been glowing', 'is looking for trainers to help with a tricky Pokemon', 'had a whole litter go missing', 'is selling a rare Pokemon to the highest bidder', 'swears one of their Pokemon can talk', 'is retiring and giving their Pokemon away']],
  ['the bridge out of town', ['is cracking, and they’re talking about closing it', 'has a Pokemon living under it that charges a toll', 'was where someone was last seen', 'has strange marks scratched into the stone', 'shakes at night when nothing’s on it', 'is where the trainers meet to battle for money']],
  ['the ferry', ['has been running late because of something in the water', 'is cancelled until the weather clears', 'had a passenger who never got off', 'is carrying cargo nobody will talk about', 'has a captain who’s seen it all, and tells it all', 'is putting its prices up again']],
  ['a Pokemon Egg', ['was left on the Pokemon Center’s doorstep', 'is up for auction, and the bidding’s gone wild', 'hatched into something nobody can identify', 'was stolen from the breeder’s', 'is warm, though it’s been sitting out in the cold', 'turned up in a bird’s nest, and it’s too big for it']],
  ['the empty house on the hill', ['has lights on again after years', 'is haunted, and the Ghost Pokemon prove it', 'was bought by someone nobody’s met', 'has a cellar that goes much further down than it should', 'is where kids go to dare each other', 'is full of the old owner’s Pokemon research']],
];
// Who says it, on a d10: 1–6 a local (a random NPC from the NPC tables), 7–10 somewhere in town.
export const GOSSIP_AROUND = ['Overheard in the Pokemon Center waiting room', 'Pinned to the mart’s notice board', 'Talk at the café', 'On the local radio'];
const article = w => (/^[aeiou]/i.test(w) ? 'an' : 'a');

/**
 * Rolls a piece of town gossip. `npcTables` names the local who says it. d(sides, why) is a
 * recorder. `keep` holds parts to keep from an earlier roll: who, subject (with its what), what,
 * truth. Rerolling the subject rerolls what's said about it too.
 * Returns { kind: 'gossip', who: { name, role } | null, around, sourceText, subject, what, truth, rolls, text, points }.
 */
export function rollGossip(npcTables, d, keep = {}) {
  const r = { kind: 'gossip', rolls: { ...(keep.rolls || {}) }, points: [] };
  if ('who' in keep) { r.who = keep.who; r.around = keep.around; }
  else {
    const n = d(10, 'who says it'); r.rolls.who = n;
    if (n <= 6) {
      const first = rollColumn(npcTables, 'first', d).text, surname = rollColumn(npcTables, 'surname', d).text;
      r.who = { name: `${first} ${surname}`, role: roleName(rollColumn(npcTables, 'role', d).text) };
      r.around = '';
    } else { r.who = null; r.around = GOSSIP_AROUND[n - 7]; }
  }
  let entry = keep.subject ? GOSSIP.find(g => g[0] === keep.subject) : null;
  if (!entry) { const n = d(20, 'Gossip subject'); entry = GOSSIP[n - 1]; r.rolls.subject = n; }
  r.subject = entry[0];
  if (keep.what && keep.subject === r.subject) r.what = keep.what;
  else { const n = d(6, 'Gossip detail'); r.what = entry[1][n - 1]; r.rolls.what = n; }
  if (keep.truth) r.truth = keep.truth;
  else { const n = d(6, 'Truth'); r.truth = TRUTH[n - 1]; r.rolls.truth = n; }
  r.sourceText = r.who ? `${r.who.name}, ${article(r.who.role)} ${r.who.role}` : r.around;
  r.text = r.who ? `${r.sourceText}, says ${r.subject} ${r.what}.` : `${r.around}: ${sentence(r.subject)} ${r.what}.`;
  return r;
}

/** Unheard rumors to draw in a town: that town's first, then the regional ones (no town). */
export function drawPool(unheard, townId) {
  const town = unheard.filter(r => townId && r.where === townId);
  if (town.length) return { list: town, from: 'town' };
  const region = unheard.filter(r => !r.where);
  if (region.length) return { list: region, from: 'region' };
  return { list: [], from: 'none' };
}

// ------------------------------------------------------------------ import (App-Import/tasmere-story.json)
const norm = s => String(s || '').trim().toLowerCase().replace(/[’']/g, "'");

/**
 * Reads a story import file against the campaign. Existing NPCs and factions (by name) are kept,
 * with only their empty fields filled in. New ones start hidden (gm_npcs), as do new rumors.
 * Returns { puts: { coll: [records] }, gm: [gm_notes records], counts, missingPlaces }.
 * `existing(base)` lists a story.js base with _coll (story.js listOf); `places` every place.
 */
export function fromStoryImport(file, { existing, places, gmNote, today, me }) {
  if (file?.app !== 'tasmere-companion' || file?.kind !== 'story-import') {
    throw new Error("That file isn't an NPC and rumor import. Pick App-Import/tasmere-story.json (made by tools/build_story.py).");
  }
  const placeId = new Map(places.map(p => [norm(p.name), p.id]));
  const missingPlaces = new Set();
  const placeOf = name => {
    if (!name) return '';
    const id = placeId.get(norm(name));
    if (!id) missingPlaces.add(name);
    return id || '';
  };
  const have = new Map(existing('npcs').map(n => [norm(n.name), n]));
  const puts = {}, gm = [];
  const put = (coll, rec) => { (puts[coll] = puts[coll] || []).push(rec); };
  const counts = { factions: 0, npcs: 0, updated: 0, rumors: 0, rumorsSkipped: 0 };
  const strip = untag;
  const merge = (old, fields) => {
    const out = { ...old };
    let changed = false;
    for (const [k, v] of Object.entries(fields)) {
      const empty = out[k] === undefined || out[k] === '' || out[k] === null || (Array.isArray(out[k]) && !out[k].length);
      if (empty && v !== '' && v !== undefined) { out[k] = v; changed = true; }
    }
    return { out, changed };
  };
  const addGm = (id, g) => {
    if (!g) return;
    const old = gmNote(id) || {};
    const next = { ...old, id };
    let changed = false;
    for (const k of ['basedOn', 'hooks', 'text', 'truth']) if (g[k] && !old[k]) { next[k] = g[k]; changed = true; }
    if (changed) gm.push(next);
  };
  const factionId = new Map();
  for (const f of file.factions || []) {
    const fields = { kind: 'faction', name: f.name, role: f.role || '', villain: !!f.villain };
    const old = have.get(norm(f.name));
    let id;
    if (old) {
      id = old.id;
      const { out, changed } = merge(strip(old), fields);
      if (changed) { put(old._coll, out); counts.updated++; }
    } else {
      id = newId();
      put('gm_npcs', { id, ...fields, place: '', faction: '', notes: '', attitudes: {}, log: [], created: today });
      have.set(norm(f.name), { id, ...fields });
      counts.factions++;
    }
    factionId.set(norm(f.name), id);
    addGm(id, f.gm);
  }
  for (const n of file.npcs || []) {
    const fields = {
      kind: 'npc', name: n.name, role: n.role || '', roleKind: n.roleKind || 'other', place: placeOf(n.town), foundAt: n.foundAt || '',
      faction: n.faction ? factionId.get(norm(n.faction)) || '' : '', pokemon: n.pokemon || '', sideQuest: n.sideQuest || '',
      quirk: n.quirk || '', notes: n.notes || '',
    };
    const old = have.get(norm(n.name));
    let id;
    if (old && old.kind !== 'faction') {
      id = old.id;
      const { out, changed } = merge(strip(old), fields);
      if (changed) { put(old._coll, out); counts.updated++; }
    } else {
      id = newId();
      put('gm_npcs', { id, ...fields, villain: false, attitudes: {}, log: [], created: today });
      have.set(norm(n.name), { id, ...fields });
      counts.npcs++;
    }
    addGm(id, n.gm);
  }
  const haveRumors = new Set(existing('rumors').map(r => norm(r.text)));
  for (const r of file.rumors || []) {
    if (haveRumors.has(norm(r.text))) { counts.rumorsSkipped++; continue; }
    const id = newId();
    const from = r.heardFrom ? have.get(norm(r.heardFrom)) : null;
    put('gm_rumors', { id, text: r.text, status: 'unheard', where: placeOf(r.where), heardFrom: from?.id || '', points: [], pointsText: r.points || '',
      threadId: '', truthShown: false, heardOn: '', created: today, log: [], imported: true });
    addGm(id, { truth: r.gm?.truth || '', text: r.gm?.text || '' });
    counts.rumors++;
  }
  return { puts, gm, counts, missingPlaces: [...missingPlaces], by: me };
}

/** Saves what fromStoryImport read. */
export async function saveStoryImport(camp, recs, label) {
  for (const [coll, list] of Object.entries(recs.puts)) await camp.putMany(coll, list, `${label}: ${list.length} ${coll.replace('gm_', 'hidden ')}`);
  if (recs.gm.length) await camp.putMany('gm_notes', recs.gm, `${label}: GM notes`);
}
