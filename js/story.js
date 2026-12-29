// The story records: quest and plot threads (feature 15), NPCs and factions with their attitude to
// each player character (feature 16), and faction countdowns (feature 30, Rules/09).
//
// Each kind has a shared collection and an owner-only gm_ one. Hidden things (villain plans, unmet
// NPCs, countdowns not yet revealed) live in the gm_ collection, and revealing one moves it across,
// keeping its id, as hidden places do.
//
// threads/{id} or gm_threads/{id}
//   { title, kind, status, npcs [npc ids], places [location ids], notes,
//     log [{ at, gameDate, by, kind: 'forward'|'back'|'status'|'note', text }], countdownId? }
// npcs/{id} or gm_npcs/{id}
//   { kind: 'npc'|'faction', name, role, place, faction (an NPC's faction id), villain (a faction
//     that is "the villain team"), notes, attitudes { trainerId: 1–10 },
//     log [{ at, gameDate, by, trainerId, from, to, reason }] }
// countdowns/{id} or gm_countdowns/{id}
//   { factionId, name, goal, startDie, die, scale, status: 'active'|'waiting'|'done',
//     steps { 20: text, 12: text, … } (what each progression from that die means), success, setbacks,
//     resetTo (a die: after a success, start again at this die), next (countdown to start after a
//     success), links [{ on, target, effect }], rolledThrough (the last in-game day whose
//     rolls are done), rolls, successes, log [...] }
import { roll } from './dice.js';
import { addDays, daysBetween, weekday } from './days.js';

const clone = v => JSON.parse(JSON.stringify(v));

// ------------------------------------------------------------------ shared helpers
export const BASES = { threads: 'gm_threads', npcs: 'gm_npcs', countdowns: 'gm_countdowns', rumors: 'gm_rumors' };

/** Every record of a kind this person can see, each with _coll and _hidden. */
export function listOf(camp, base) {
  const out = camp.all(base).map(d => ({ ...d, _coll: base, _hidden: false }));
  if (camp.isOwner) out.push(...camp.all(BASES[base]).map(d => ({ ...d, _coll: BASES[base], _hidden: true })));
  return out;
}
/** A record and the collection it's in, or null. */
export function find(camp, base, id) {
  if (!id) return null;
  for (const coll of [base, BASES[base]]) {
    const doc = camp.get(coll, id);
    if (doc) return { doc, coll, hidden: coll !== base };
  }
  return null;
}
const strip = d => { const { _coll, _hidden, ...rest } = d; return rest; };
export const saveable = strip;

export function logEntry(camp, extra) {
  return { at: Date.now(), gameDate: camp.today(), by: camp.me.email, ...extra };
}

// ------------------------------------------------------------------ threads (feature 15)
export const THREAD_KINDS = [['quest', 'Quest'], ['lead', 'Lead'], ['rumor', 'Rumor being followed'], ['villain', "Villain team's plan"], ['other', 'Other']];
export const THREAD_STATUS = [['open', 'Open'], ['paused', 'On hold'], ['done', 'Done'], ['failed', 'Failed']];
export const threadKind = k => (THREAD_KINDS.find(x => x[0] === k) || THREAD_KINDS[4])[1];
export const threadStatus = k => (THREAD_STATUS.find(x => x[0] === k) || THREAD_STATUS[0])[1];
export const isOpen = t => (t.status || 'open') === 'open';

export function blankThread(camp, extra = {}) {
  return { title: '', kind: 'quest', status: 'open', npcs: [], places: [], notes: '', log: [], created: camp.today(), ...extra };
}

// ------------------------------------------------------------------ NPCs and factions (feature 16)
// The reaction scale from the RPG Sage encounter tables (RPG-Sage-Macros/Encounters.md, [reaction]).
export const REACTIONS = ['Severely hostile', 'Hostile', 'Wary', 'Dismissive or bored', 'Neutral', 'Curious',
  'Friendly', 'Oppressively positive', 'Wants something', 'Offers help'];
export const reactionName = n => (n >= 1 && n <= 10 ? REACTIONS[n - 1] : 'Not met');
/** A tone for the badge colour: 1–3 bad, 4–5 flat, 6–10 good (9 is mixed). */
export const reactionTone = n => (!n ? 'muted' : n <= 3 ? 'unsafe' : n <= 5 ? 'muted' : n === 9 ? 'warn' : 'safe');

export function blankNpc(camp, kind = 'npc') {
  return { kind, name: '', role: '', place: '', faction: '', villain: false, notes: '', attitudes: {}, log: [], created: camp.today() };
}

/** Changes one attitude, with a log line. Returns the updated record (not saved). */
export function setAttitude(camp, npc, trainerId, to, reason) {
  const n = clone(npc);
  n.attitudes = n.attitudes || {};
  const from = n.attitudes[trainerId] || 0;
  if (to) n.attitudes[trainerId] = to; else delete n.attitudes[trainerId];
  n.log = [...(n.log || []), logEntry(camp, { trainerId, from, to: to || 0, reason: reason || '' })];
  return n;
}

// ------------------------------------------------------------------ faction countdowns (feature 30)
export const FACTION_DICE = [4, 6, 8, 10, 12, 20];
export const DIFFICULTIES = [[4, 'Simple'], [6, 'Moderate'], [8, 'Complex'], [10, 'Challenging'], [12, 'Arduous'], [20, 'Near impossible']];
export const SCALES = [
  ['hourly', 'Hourly (roll by hand)'],
  ['twice', 'Twice daily'],
  ['daily', 'Daily'],
  ['semiweekly', 'Semi-weekly (Wednesday and Sunday nights)'],
  ['weekly', 'Weekly (Sunday night)'],
  ['biweekly', 'Biweekly (every other Sunday night)'],
];
export const scaleName = k => (SCALES.find(s => s[0] === k) || SCALES[2])[1];
export const smaller = d => FACTION_DICE[Math.max(0, FACTION_DICE.indexOf(+d) - 1)];
export const larger = d => FACTION_DICE[Math.min(FACTION_DICE.length - 1, FACTION_DICE.indexOf(+d) + 1)];
const LOG_KEEP = 300;
export const MAX_CATCHUP = 400;

export function blankCountdown(camp, extra = {}) {
  return { factionId: '', name: '', goal: '', startDie: 20, die: 20, scale: 'daily', status: 'active',
    steps: {}, success: '', setbacks: '', resetTo: 0, next: '', links: [], rolledThrough: addDays(camp.today(), -1),
    rolls: 0, successes: 0, log: [], ...extra };
}

/** What a step from this die means ("d20 → d12: …"). */
export const stepText = (cd, die) => cd.steps?.[die] || '';

/**
 * Reads one Faction Die roll (Rules/09). 🏠 Natural rolls only: a natural highest face is a
 * progression and a natural 1 a setback, with no bonuses or penalties. A progression on a d4 (a
 * natural 4) is the goal's success.
 */
export function readRoll(die, natural) {
  let result = natural === die ? 'progression' : natural === 1 ? 'setback' : 'none';
  if (result === 'progression' && die === 4) result = 'success';
  return { natural, total: natural, result };
}

/** Rolls the countdown's die once. Returns { roll: dice result, natural, total, result }. */
export function rollFaction(cd, rng = Math.random) {
  const r = roll(`d${cd.die}`, rng);
  return { roll: r, ...readRoll(+cd.die, r.total) };
}

const trimLog = log => {
  if (log.length <= LOG_KEEP) return log;
  const extra = log.length - LOG_KEEP;
  let dropped = 0;
  return log.filter(e => !(e.kind === 'roll' && e.result === 'none' && dropped++ < extra));
};

/**
 * Applies an outcome to a countdown record (mutating it): 'progression', 'setback', 'success' or
 * 'none'. Returns a line for the log.
 */
export function applyOutcome(cd, outcome) {
  const from = +cd.die;
  let to = from, text = '';
  if (outcome === 'progression' && from === 4) outcome = 'success';
  if (outcome === 'progression') { to = smaller(from); text = stepText(cd, from); }
  else if (outcome === 'setback') { to = larger(from); }
  else if (outcome === 'success') {
    text = cd.success || '';
    cd.successes = (+cd.successes || 0) + 1;
    if (+cd.resetTo) to = +cd.resetTo;
    else cd.status = 'done';
  }
  delete cd.mod;   // older countdowns carried a modifier; Faction Dice take none (🏠 Rules/09)
  cd.die = to;
  return { from, to, outcome, text };
}

/** How many rolls ending this in-game day owes on the countdown's time scale. */
export function rollsFor(scale, iso) {
  const wd = weekday(iso);
  switch (scale) {
    case 'hourly': return 0;
    case 'twice': return 2;
    case 'semiweekly': return wd === 3 || wd === 0 ? 1 : 0;
    case 'weekly': return wd === 0 ? 1 : 0;
    case 'biweekly': return wd === 0 && Math.floor(daysBetween('2000-01-02', iso) / 7) % 2 === 0 ? 1 : 0;
    default: return 1;
  }
}

/** The rolls an active countdown owes for the days after rolledThrough, up to and including `through`. */
export function dueRolls(cd, through) {
  if (cd.status !== 'active' || !through) return [];
  let d = cd.rolledThrough || addDays(through, -1);
  const out = [];
  while (d < through && out.length < MAX_CATCHUP) {
    d = addDays(d, 1);
    for (let i = rollsFor(cd.scale, d); i > 0; i--) out.push(d);
  }
  return out;
}

/** Every countdown this person can see, with the faction's name. */
export function countdowns(camp) {
  return listOf(camp, 'countdowns').map(cd => ({ ...cd, factionName: find(camp, 'npcs', cd.factionId)?.doc.name || '' }));
}

/**
 * Rolls a countdown (and saves it), then applies its links to other countdowns.
 * opts: { days: [iso…] one roll per entry (catch-up); force: 'progression'|'setback'|'success'
 * an immediate change instead of a roll; reason; why (for the roll log); rng }.
 * Returns a list of { name, ...outcome, natural, total, gameDate } for everything that changed.
 */
export async function advance(camp, id, opts = {}, depth = 0) {
  const found = find(camp, 'countdowns', id);
  if (!found) return [];
  const cd = found.doc;
  const name = cd.name || 'Countdown';
  const report = [];
  const outcomes = [];
  const steps = opts.force ? [null] : (opts.days?.length ? opts.days : [camp.today()]);
  const shared = found.coll === 'countdowns';
  for (const day of steps) {
    if (cd.status !== 'active') break;
    let entry;
    if (opts.force) {
      const o = applyOutcome(cd, opts.force);
      entry = { kind: o.outcome, from: o.from, to: o.to, text: o.text, reason: opts.reason || '' };
      outcomes.push(o.outcome);
    } else {
      const r = rollFaction(cd, opts.rng);
      const o = applyOutcome(cd, r.result);
      cd.rolls = (+cd.rolls || 0) + 1;
      entry = { kind: 'roll', natural: r.natural, total: r.total, result: o.outcome, from: o.from, to: o.to, text: o.text };
      if (shared) await camp.addRoll({ expr: `d${o.from}`, result: r.roll,
        why: `Faction die: ${name}${o.outcome !== 'none' ? ` (${outcomeName(o.outcome)})` : ''}${opts.why ? ` · ${opts.why}` : ''}`, gameDate: day, faction: true });
      if (o.outcome !== 'none') outcomes.push(o.outcome);
    }
    cd.log = trimLog([...(cd.log || []), { at: Date.now(), gameDate: day || camp.today(), by: camp.me.email, ...entry }]);
    if (entry.kind !== 'roll' || entry.result !== 'none') report.push({ name, id, gameDate: day || camp.today(), ...entry });
  }
  if (opts.days?.length) cd.rolledThrough = opts.days[opts.days.length - 1] > (cd.rolledThrough || '') ? opts.days[opts.days.length - 1] : cd.rolledThrough;
  const label = opts.force ? `${name}: ${outcomeName(opts.force)}` : `${name}: Faction die rolled${steps.length > 1 ? ` ×${steps.length}` : ''}`;
  await camp.put(found.coll, cd, label);
  // the next act starts after a success
  if (cd.status === 'done' && outcomes.includes('success') && cd.next) {
    const nx = find(camp, 'countdowns', cd.next);
    if (nx && nx.doc.status !== 'active') {
      Object.assign(nx.doc, { status: 'active', die: +nx.doc.startDie || 20, rolledThrough: steps[steps.length - 1] || camp.today() });
      nx.doc.log = [...(nx.doc.log || []), { at: Date.now(), gameDate: camp.today(), by: camp.me.email, kind: 'start', text: `Started after ${name} succeeded` }];
      await camp.put(nx.coll, nx.doc, `${nx.doc.name}: started`);
      report.push({ name: nx.doc.name, id: nx.doc.id, kind: 'start', text: 'Started', gameDate: camp.today() });
    }
  }
  // links: one faction's progression, setback or success moves another's
  if (depth < 3) {
    for (const link of cd.links || []) {
      // older links could give a modifier; Faction Dice take none now (🏠 Rules/09)
      if (!outcomes.includes(link.on) || !link.target || link.target === id || link.effect === 'mod') continue;
      const times = outcomes.filter(o => o === link.on).length;
      for (let i = 0; i < times; i++) {
        report.push(...await advance(camp, link.target, { force: link.effect, reason: `Because ${name} had a ${outcomeName(link.on).toLowerCase()}` }, depth + 1));
      }
    }
  }
  return report;
}

/**
 * The owner's device rolls every active countdown's due rolls up to `through` (the last ended day).
 * Players can't see hidden countdowns, so only the owner rolls them. Returns the report.
 */
export async function rollDue(camp, through) {
  if (!camp.isOwner) return [];
  const report = [];
  for (const cd of listOf(camp, 'countdowns')) {
    const days = dueRolls(cd, through);
    if (days.length) report.push(...await advance(camp, cd.id, { days, why: 'time scale' }));
    else if (cd.status === 'active' && (cd.rolledThrough || '') < through) {
      const c = find(camp, 'countdowns', cd.id);
      if (c) { c.doc.rolledThrough = through; await camp.put(c.coll, c.doc); }
    }
  }
  return report;
}

/** How many rolls are owed in all: [{ cd, days }]. */
export function owed(camp, through) {
  return listOf(camp, 'countdowns').map(cd => ({ cd, days: dueRolls(cd, through) })).filter(x => x.days.length);
}

export const outcomeName = o => ({ progression: 'Progression', setback: 'Setback', success: 'Success', none: 'No change', start: 'Started', mod: 'Modifier' }[o] || o);
export const signed = n => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');

/** One line for a report or log entry. */
export function reportLine(e) {
  if (e.kind === 'start') return `${e.name}: started.`;
  if (e.kind === 'mod') return `${e.name}: modifier ${signed(e.from)} → ${signed(e.to)}${e.reason ? ` (${e.reason})` : ''} (no longer used).`;
  if (e.kind === 'note') return `${e.name}: ${e.text}`;
  const o = e.kind === 'roll' ? e.result : e.kind;
  const rolled = e.kind === 'roll' ? `rolled ${e.natural}: ` : '';
  const dice = o === 'success' ? (e.to !== e.from ? ` Starts again at d${e.to}.` : '') : o === 'none' ? '' : ` d${e.from} → d${e.to}.`;
  return `${e.name}: ${rolled}${outcomeName(o)}.${dice}${e.text ? ` ${e.text}` : ''}${e.reason ? ` (${e.reason})` : ''}`;
}

// ------------------------------------------------------------------ oracle → villain team
// A player's oracle can roll "the villain team makes a move", but players can't see hidden
// countdowns. The request waits in meta/factionQueue until the owner's device rolls it.
export const QUEUE = 'factionQueue';
export const villainCountdowns = camp => listOf(camp, 'countdowns')
  .filter(cd => cd.status === 'active' && find(camp, 'npcs', cd.factionId)?.doc.villain);

export async function queueVillainMove(camp, why) {
  const q = camp.get('meta', QUEUE) || { id: QUEUE, requests: [] };
  q.requests = [...(q.requests || []), { at: Date.now(), by: camp.me.email, gameDate: camp.today(), why }];
  await camp.put('meta', q, 'Oracle: the villain team makes a move');
}

/** The owner rolls each active villain countdown once per queued request, then clears the queue. */
export async function runVillainQueue(camp) {
  if (!camp.isOwner) return [];
  const q = camp.get('meta', QUEUE);
  if (!q?.requests?.length) return [];
  const report = [];
  for (const req of q.requests) {
    for (const cd of villainCountdowns(camp)) report.push(...await advance(camp, cd.id, { why: `oracle (${req.by})` }));
  }
  await camp.put('meta', { id: QUEUE, requests: [] }, 'Villain moves rolled');
  return report;
}
