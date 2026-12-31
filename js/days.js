// Calendar and day rules (features 4, 21 and 31): in-game dates, day types, Training and Care
// Days, Battle EXP, rest at night, food rations, Fatigue, evolution checks and the day-end message.
//
// Rules sources (Rules/ is canonical):
//   Rules/03  Companion Points (Friendship 0-9; another kind loses a point instead), Size
//   Rules/05  growth rates, Battle EXP, evolution (no Companion Point cost, Rank up between evolutions)
//   Rules/06  Health and Resting (1 Health and one condition per hour; Pokemon Center heals all)
//   Rules/07  Tera Orb recharges overnight
//   Rules/08  day types, Training Day (1 EXP, x2 below Trainer Level), trainer battles, Travel,
//             Care (7-day rule), Tracking, Fishing, Fossil Hunting, Crafting, Nights and Fatigue
//   Rules/12  Food (rations by size), Swarms (weekly 1d4)
//   Rules/13  rest can't cure Asleep, Burned, Frozen, Paralyzed or Poisoned
//   CLAUDE.md Training Days give 1 Companion Point to up to TL Pokemon
//
// Records:
//   meta/calendar      { current }   the in-game date (ISO), shared so any player can end a day
//   days/{iso}         { date, events [{text, by}], planned [{text, by}], ended, end {...} }
//   gm_days/{iso}      { date, events [{text, by}], planned [{text, by}] }: the GM's secret ones (owner only)
//   activities/{id}    { date, trainerId, owner, type, night, pokemon [ids], applied [{pid, exp,
//                        friendship, before, after}], funds, ledgerId, note, by, at }
import { trainingLimit, COMPANION, speciesInfo } from './characters.js';

// ------------------------------------------------------------------ dates (ISO, no time zone)
export const toDate = iso => new Date(iso + 'T00:00:00Z');
export const isoOf = d => d.toISOString().slice(0, 10);
export const addDays = (iso, n) => { const d = toDate(iso); d.setUTCDate(d.getUTCDate() + n); return isoOf(d); };
export const daysBetween = (a, b) => Math.round((toDate(b) - toDate(a)) / 86400000);
export const weekday = iso => toDate(iso).getUTCDay();   // 0 Sunday … 6 Saturday
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
// a date saved in a document that isn't a real date shows as nothing, instead of stopping the screen
const realDate = iso => { const d = iso ? toDate(iso) : null; return d && !Number.isNaN(d.getTime()) ? d : null; };
export function longDate(iso) {
  const d = realDate(iso);
  if (!d) return '';
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
/** "Sat 31 Aug 1996": the app's one date format. */
export function shortDate(iso) {
  const d = realDate(iso);
  if (!d) return '';
  return `${WEEKDAYS[d.getUTCDay()].slice(0, 3)} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()].slice(0, 3)} ${d.getUTCFullYear()}`;
}
const SOUTH = ['Summer', 'Summer', 'Autumn', 'Autumn', 'Autumn', 'Winter', 'Winter', 'Winter', 'Spring', 'Spring', 'Spring', 'Summer'];
const OPPOSITE = { Summer: 'Winter', Winter: 'Summer', Autumn: 'Spring', Spring: 'Autumn' };
export function season(iso, hemisphere = 'southern') {
  if (!iso) return '';
  const s = SOUTH[toDate(iso).getUTCMonth()];
  return hemisphere === 'northern' ? OPPOSITE[s] : s;
}

// ------------------------------------------------------------------ day types (Rules/08)
// exp: EXP for each chosen Pokemon; doubles: x2 when its Rank is below its trainer's level;
// friendship: Companion Points; pick: whether Pokemon are picked (up to the Training Limit)
export const DAY_TYPES = {
  adventure: { label: 'Adventure', exp: 0, pick: false, info: 'Active play: battles and roleplay. Battle EXP is added separately.' },
  training: { label: 'Training', exp: 1, doubles: true, friendship: 1, pick: true,
    info: 'Up to TL Pokemon gain 1 EXP (x2 if their Rank is below your level) and 1 Companion Point. One Pokemon may swap a move for one it learned before, one it could learn by Ranking up, or a compatible TM.' },
  battle: { label: 'Training with trainer battles', exp: 0.5, doubles: true, friendship: 1, funds: true, pick: true,
    info: 'Needs non-player trainers nearby. Up to TL Pokemon gain 0.5 EXP (x2 below your level) and 1 Companion Point, and you earn (2d4 + level) × 200.' },
  travel: { label: 'Travel', exp: 0.5, pick: true, info: 'Move your travel speed in miles. Up to TL Pokemon gain 0.5 EXP.' },
  care: { label: 'Care', friendship: 1, care: true, pick: true,
    info: 'Up to TL Pokemon gain 1 Friendship, and can gain Friendship for the next 7 days. A Pokemon can\'t benefit from two Care Days within 7 days.' },
  tracking: { label: 'Tracking', exp: 0.5, optionalExp: true, pick: true,
    info: 'Tracking check vs DC 8 + rarity (Common 10, Uncommon 12, Rare 16, Very Rare 20, Ultra Rare 24). Each failure lowers the DC by 1. 0.5 EXP if you find nothing or don\'t battle what you find.' },
  fishing: { label: 'Fishing', pick: false, info: 'Tracking checks vs DC 12, each failure lowers it by 1. Your rod limits the rarity you can catch.' },
  fossil: { label: 'Fossil Hunting', exp: 0.5, optionalExp: true, pick: true, fossil: true,
    info: 'In a suitable area: Tracking check vs DC 12 (each failure lowers it by 1). On a success roll 2d6: 2–4 a Pokemon encounter, 5–9 a valuable item (1d12), 10–12 a fossil fragment (1d112). 0.5 EXP if you find nothing.' },
  crafting: { label: 'Crafting', pick: false,
    info: 'Needs a Crafting Kit. Make up to TL consumable items, one gathered ingredient each, each worth no more than your Rank × 500.' },
  // Rules/04: a Downtime Day taking a Breeding Pair somewhere to relax. Spent from the Breeding
  // screen, which picks the pair, so the Calendar's own list leaves it out (hidden).
  breeding: { label: 'Downtime with a Breeding Pair', dayLabel: 'Downtime Day (breeding)', pick: false, hidden: true,
    info: 'The pair\'s next weekly breeding check is against DC 15, and an Egg from it is guaranteed to be from this partner. Downtime Days don\'t stack.' },
};

/** The Training Limit after Fatigue (Rules/08: each level of Fatigue is −1 TL). */
export const effectiveTL = t => Math.max(0, trainingLimit(t.level) - (+t.fatigue || 0));
/** Exhausted: Fatigue above the Training Limit. */
export const exhausted = t => (+t.fatigue || 0) > trainingLimit(t.level);

/** EXP one Pokemon gets from a day type, with the doubling for Pokemon ranked below their trainer. */
export function dayExp(type, p, t, { optional = true } = {}) {
  const d = DAY_TYPES[type];
  if (!d?.exp || (d.optionalExp && !optional)) return 0;
  return d.exp * (d.doubles && (+p.rank || 1) < (+t.level || 0) ? 2 : 1);
}

// ------------------------------------------------------------------ Companion Points (Rules/03)
/** Gives n Friendship. A Pokemon with Rage or Fear loses one of those per point instead. */
export function gainFriendship(companion, n = 1) {
  let { kind = 'friendship', points = 0 } = companion || {};
  points = +points || 0;
  for (let i = 0; i < n; i++) {
    if (kind === 'friendship' || points <= 0) { kind = 'friendship'; points = Math.min(COMPANION.friendship, points + 1); }
    else points -= 1;
  }
  return { kind: points > 0 ? kind : 'friendship', points };
}

// ------------------------------------------------------------------ Care Days (Rules/08 🏠)
export const lastCare = p => [...(p.careDays || [])].sort().pop() || '';
/** Whether a Pokemon can benefit from a Care Day on this date (none in the 6 days before). */
export function canCare(p, iso) {
  const last = lastCare(p);
  return !last || daysBetween(last, iso) >= 7;
}
/** The last day a Pokemon can still gain Friendship from its latest Care Day, or ''. */
export function friendshipUntil(p) {
  const last = lastCare(p);
  return last ? addDays(last, 7) : '';
}

// ------------------------------------------------------------------ Battle EXP (Rules/05)
export const BATTLE = {
  easy: { label: 'Easy: enemy\'s best is 2+ Ranks below your average', win: 0.5, loss: 0, extra: 0.5 },
  standard: { label: 'Standard: within 1 Rank of your average', win: 2, loss: 1, extra: 0.5 },
  difficult: { label: 'Difficult: enemy\'s best is 2+ Ranks above your average', win: 4, loss: 2, extra: 1 },
};
/** Suggests the difficulty from the enemy's highest Rank and the team's average Rank. */
export function battleDifficulty(enemyBest, teamAverage) {
  const d = (+enemyBest || 0) - (+teamAverage || 0);
  return d <= -2 ? 'easy' : d >= 2 ? 'difficult' : 'standard';
}
/** The battle's EXP yield, before doubling. extraEnemies = Pokemon the enemy used beyond yours. */
export function battleYield(difficulty, won, extraEnemies = 0) {
  const b = BATTLE[difficulty] || BATTLE.standard;
  return (won ? b.win : b.loss) + Math.max(0, +extraEnemies || 0) * b.extra;
}

// ------------------------------------------------------------------ evolution and Rank-ups (Rules/05)
/**
 * Reads a dex evolution entry such as "Rank 3 - Ivysaur" or "Rank 4 + Fire Stone - Ninetales /
 * Rank 4 + Thunder Stone - Jolteon" into [{ rank, needs, into }].
 */
export function evolutionOptions(text) {
  const t = String(text || '').trim();
  if (!t || t === '-' || /^none$/i.test(t)) return [];
  // "Rock/Machine" has no spaces round its slash, so it stays whole
  const opts = t.split(/\s+\/\s+|,\s*or\s+/i).map(part => {
    const [, head, into = ''] = part.match(/^(.*?)(?:\s+-\s+(.+))?$/);
    const m = head.match(/Rank\s+(\d+)\s*(.*)$/i);
    return { rank: m ? +m[1] : null, needs: (m ? m[2] : head).replace(/^\+\s*/, '').trim(), into: into.trim() };
  });
  // an option may share its Rank or its result with the next one ("A, or B - Milotic")
  for (let i = opts.length - 2; i >= 0; i--) if (!opts[i].into) opts[i].into = opts[i + 1].into;
  for (let i = 1; i < opts.length; i++) if (opts[i].rank === null) opts[i].rank = opts[i - 1].rank;
  return opts;
}
/**
 * Whether a Pokemon can evolve now: its Rank meets an option and it has Ranked up since it last
 * evolved (the evolution timing house rule). Returns { ready [options], blocked reason }.
 */
export function evolutionStatus(p, dexRow) {
  const info = speciesInfo(dexRow);
  const opts = evolutionOptions(info?.evolution);
  const rank = +p.rank || 1;
  const reached = opts.filter(o => o.rank !== null && rank >= o.rank);
  if (!reached.length) return { ready: [], options: opts, blocked: '' };
  if (p.evolvedAtRank && rank <= +p.evolvedAtRank) return { ready: [], options: opts, blocked: 'It must Rank up once before it can evolve again.' };
  return { ready: reached, options: opts, blocked: '' };
}

// ------------------------------------------------------------------ size and rations (Rules/03, 12)
export const SIZE_CLASSES = ['Small', 'Medium', 'Large', 'Huge', 'Massive'];
// 🏠 Rules/03 Size Variance: the d100 size roll multiplies the species' height and weight
export const HEIGHT_MULTIPLIER = { Pygmy: 0.75, 'Below Average': 0.9, Average: 1, 'Above Average': 1.25, Alpha: 1.5, King: 1.75 };
/** Rules/03 size table: the largest height (m) for each category; above 4.5 m is Massive. */
export function sizeFromHeight(h) {
  return h <= 0.75 ? 'Small' : h <= 1.5 ? 'Medium' : h <= 3 ? 'Large' : h <= 4.5 ? 'Huge' : 'Massive';
}
/**
 * A Pokemon's size category. The Size set on its sheet wins. Otherwise the TM Dex height (metres)
 * times its size variance, or the Standard Pokedex's Size column. Medium if neither is known.
 * ⚠️ The Standard Pokedex gives a category, not a height, so size variance can't move it: set the
 * Size on the sheet if a roll should change it. Long Pokemon (Onix, Arbok) are the table's call
 * (Rules/03 says halve their height): set those on the sheet too.
 */
export function sizeClassOf(p, dexRow) {
  if (p.sizeClass) return p.sizeClass;
  const h = parseFloat(dexRow?.Height);
  if (Number.isFinite(h)) return sizeFromHeight(h * (HEIGHT_MULTIPLIER[p.size] || 1));
  const size = String(dexRow?.Size || '').trim();
  if (size) return SIZE_CLASSES.find(s => size.toLowerCase().startsWith(s.toLowerCase())) || 'Medium';
  return 'Medium';
}
/**
 * How a Pokemon's size is worked out, for showing on its sheet:
 * { base (dex height in m, or null), mult, height (adjusted m, or null), weightBase and weight (dex
 *   and adjusted kg, or null), dexClass (from the dex and
 *   size roll), category (what's used: the sheet's own setting if any), set (true if set on the sheet) }
 */
export function sizeDetails(p, dexRow) {
  const mult = HEIGHT_MULTIPLIER[p.size] || 1;
  const h = parseFloat(dexRow?.Height);
  const base = Number.isFinite(h) ? h : null;
  const height = base === null ? null : Math.round(base * mult * 100 + 1e-6) / 100;
  const w = parseFloat(dexRow?.Weight);
  const weightBase = Number.isFinite(w) ? w : null;
  // 🏠 Rules/03: the size roll's multiplier applies to weight as well as height
  const weight = weightBase === null ? null : Math.round(weightBase * mult * 10 + 1e-6) / 10;
  const dexClass = sizeClassOf({ size: p.size }, dexRow);
  return { base, mult, height, weightBase, weight, dexClass, category: p.sizeClass || dexClass, set: !!p.sizeClass,
    fromCategory: base === null && !!String(dexRow?.Size || '').trim(), known: base !== null || !!String(dexRow?.Size || '').trim() };
}
/** Rations a day (Rules/12): Medium or smaller 1, Large 2, Huge or bigger 3. */
export const rationsFor = size => (size === 'Large' ? 2 : size === 'Huge' || size === 'Massive' ? 3 : 1);
/**
 * Pokemon food: Pokefood (Basic) and Gourmet Pokemon Food (a type). Not "Rations" (trainer
 * food, "sustains a human") and not Pokemon Snacks. An older "Pokemon Food (a type)" in a Bag
 * still counts, as Gourmet.
 * 🏠 Rules/12 names these as Pokemon food.
 */
export const isFoodItem = name => /pok[eé](mon)?\s*food/i.test(name || '');
/**
 * 🏠 Which Pokemon food is eaten first (Rules/12): 0 Pokefood (Basic), then 1 Gourmet Pokemon
 * Food. Within a tier, the food there is most of goes first.
 */
export const foodTier = name => (/^pok[eé]food\b/i.test(String(name || '').trim()) ? 0 : 1);
/** Food names in the order they're eaten: by tier, then most first, then by name. */
export const foodOrder = (names, pool) => [...names].sort((a, b) => foodTier(a) - foodTier(b) || (pool.get(b) || 0) - (pool.get(a) || 0) || a.localeCompare(b));
/** 🏠 Trainer food: each trainer eats 1 of the "Rations" item a day (Rules/12). */
export const TRAINER_RATIONS = 1;
export const isTrainerFood = name => /^rations?$/i.test(String(name || '').trim());

/**
 * Plans where a trainer's rations come from: the chosen item first, then the trainer's other
 * food, then food in the party stash. Each pool is eaten in foodOrder: Pokefood, then Gourmet
 * Pokemon Food, most first within each. `isFood` says which items count: Pokemon
 * food by default, or isTrainerFood for the trainer's own ration. `stash` (Map item → qty) is
 * reduced as it's used, so trainers planned one after another share it.
 * Returns { takes [{ holder, item, qty }], short }.
 */
export function planRations(need, first, own, stash, ownHolder, isFood = isFoodItem) {
  let left = Math.max(0, +need || 0);
  const takes = [];
  const take = (holder, item, pool) => {
    if (!left || !item) return;
    const n = Math.min(left, pool.get(item) || 0);
    if (n <= 0) return;
    const prev = takes.find(t => t.holder === holder && t.item === item);
    if (prev) prev.qty += n; else takes.push({ holder, item, qty: n });
    pool.set(item, (pool.get(item) || 0) - n);
    left -= n;
  };
  const mine = new Map(own);
  const byMost = pool => foodOrder([...pool.keys()].filter(isFood), pool);
  take(ownHolder, first, mine);
  for (const item of byMost(mine)) take(ownHolder, item, mine);
  for (const item of byMost(stash)) take('stash', item, stash);
  return { takes, short: left };
}

// ------------------------------------------------------------------ rest (Rules/06, 13)
// 🏠 Rules/13: rest can't remove these; an item, move, ability, fainting or a Pokemon Center cures them
// 🏠 Hours of Rest (Rules/08 Nights): a Night is 12 hours of rest by default. Under 8 hours gives the
// trainer 1 Fatigue; a full 12 takes 1 away; 8 to 11 changes nothing.
export const REST_HOURS = 12, SHORT_REST = 8;
/** The change to a trainer's Fatigue after a night's rest of `hours`: +1, 0 or −1. */
export const restFatigue = hours => ((+hours || 0) < SHORT_REST ? 1 : (+hours || 0) >= REST_HOURS ? -1 : 0);

export const REST_KEEPS = ['Asleep', 'Burned', 'Frozen', 'Paralyzed', 'Poisoned', 'Poisoned (Badly)'];
/**
 * A creature after resting for `hours`: 1 Health an hour (a fainted one only every 2 hours), and
 * one status condition removed an hour, but never one of REST_KEEPS. Each hour also restores
 * all spent PP of one move, the most spent first (Rules/06). At a Pokemon Center, everything is
 * healed. Returns { health, status, ppUsed }.
 */
export function rested({ health, max, status = [], ppUsed = {} }, hours, center = false) {
  if (center) return { health: max, status: [], ppUsed: {} };
  const spent = Object.entries(ppUsed || {}).filter(([, n]) => +n > 0).sort((a, b) => b[1] - a[1]);
  const pp = Object.fromEntries(spent.slice(Math.max(0, Math.floor(+hours || 0))));
  const h = Math.max(0, +hours || 0);
  let hp = health ?? max;
  hp = Math.min(max, hp + (hp <= 0 ? Math.floor(h / 2) : h));
  const keep = status.filter(s => REST_KEEPS.includes(s));
  let st = status.filter(s => !REST_KEEPS.includes(s));
  if (h > 0) st = st.slice(Math.min(st.length, h));
  st = [...keep, ...st];
  return { health: hp, status: st, ppUsed: pp };
}

// ------------------------------------------------------------------ day-end message (Discord)
/** The same message Tasmere/Day-End/day_end.py builds, for the day after `ending`. weather: a line, once rolled. */
export function dayEndMessage(ending, { hemisphere = 'southern', careDue = [], swarm = null, weather = '' } = {}) {
  const next = addDays(ending, 1);
  const d = toDate(next);
  const lines = [`📅 **${WEEKDAYS[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}** (${season(next, hemisphere)})`, '',
    weather ? `🌦️ Today's weather: ${weather}.` : '🌦️ Roll for today\'s weather.',
    '🍖 Rations were subtracted for yesterday: 1 per trainer, and 1 per Pokemon that is Medium or smaller, 2 per Large, 3 per Huge or bigger (not for anyone fed at a Pokemon Center).'];
  if (weekday(next) === 1) {
    lines.push(swarm === null ? '🐾 It\'s Monday: roll 1d4 for a swarm. On a 4, one occurs somewhere in the region.'
      : `🐾 It's Monday: the swarm roll was ${swarm}.${swarm === 4 ? ' A swarm occurs somewhere in the region.' : ' No swarm this week.'}`);
  }
  if (careDue.length) lines.push(`💗 Seven days since their last Care Day, so they can benefit from another: ${careDue.join(', ')}.`);
  return lines.join('\n');
}

/** Escapes Discord markdown in text typed by players. */
const discordSafe = s => String(s ?? '').replace(/([\\*_~`|[\]])/g, '\\$1').replace(/@/g, '@\u200b');

/**
 * The roll log for one in-game day (`iso`), oldest first, as Discord lines. A roll replaced by an
 * Honour reroll is struck through. `zone` is for tests; the clock time is the device's local time.
 */
export function dayRollLines(rolls, iso, { zone } = {}) {
  const day = rolls.filter(r => r.gameDate === iso).sort((a, b) => (a.at || 0) - (b.at || 0));
  const replaced = new Set(day.filter(r => r.rerollOf).map(r => r.rerollOf));
  const clock = at => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: zone });
  return day.map(r => {
    const what = discordSafe(r.why || r.expr);
    const dice = r.expr && r.expr !== '—' ? ` · ${discordSafe(r.expr)} → **${r.result?.total ?? '?'}**` : '';
    const body = `${what}${dice}${r.honour ? ' (Honour reroll)' : ''}`;
    return `• \`${clock(r.at)}\` ${discordSafe(r.byName || String(r.by || '').split('@')[0])}: ${replaced.has(r.id) ? `~~${body}~~ (rerolled)` : body}`;
  });
}

/**
 * The scene chat for one in-game day (`iso`), oldest first, as Discord lines: in-character lines
 * by the speaker's name, /me actions and the Narrator in italics, out-of-character lines marked
 * OOC under the player's name, stickers as "(Pikachu sticker)" and handouts as "(handout: Torn flyer)". Pass only the shared chat:
 * whispers are private and never go to Discord. `zone` is for tests.
 */
export function dayChatLines(chat, iso, { zone } = {}) {
  const day = chat.filter(m => m.gameDate === iso && !m._chat).sort((a, b) => (a.at || 0) - (b.at || 0));
  const clock = at => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: zone });
  const player = m => discordSafe(m.byName || String(m.by || '').split('@')[0]);
  // the chat's own **bold**, *italic* and `code` are Discord's too, so they're kept; the rest is escaped
  const chatSafe = t => String(t ?? '').replace(/([\\_~|[\]])/g, '\\$1').replace(/@/g, '@\u200b');
  return day.map(m => {
    const text = m.sticker ? `(${discordSafe(m.sticker)} sticker)` : m.handout ? `(handout: ${discordSafe(m.handout.title || 'a picture')})` : chatSafe(String(m.text || '').replace(/\s*\n\s*/g, ' ')).trim();
    const who = discordSafe(m.as?.name || m.byName || 'Someone');
    const line = m.kind !== 'ic' ? `(OOC) ${player(m)}: ${text}`
      : m.as?.kind === 'narrator' ? `*${text}*`
      : m.emote ? `*${who} ${text}*`
      : `**${who}:** ${text}`;
    return `• \`${clock(m.at)}\` ${line}`;
  });
}

/** Splits lines into Discord messages of at most `limit` characters, the header on the first. */
export function chunkLines(header, lines, limit = 1900) {
  const out = [];
  let cur = header;
  for (const raw of lines) {
    const line = raw.length > limit ? raw.slice(0, limit - 1) + '…' : raw;
    if (cur && cur.length + 1 + line.length > limit) { out.push(cur); cur = line; }
    else cur = cur ? `${cur}\n${line}` : line;
  }
  if (cur) out.push(cur);
  return out;
}

export const DISCORD_PREFIXES = ['https://discord.com/api/webhooks/', 'https://discordapp.com/api/webhooks/'];
/** Where a campaign's Discord webhook is kept: on the owner's device only (localStorage). */
export const WEBHOOK_STORE = cid => `utt:webhook:${cid}`;
