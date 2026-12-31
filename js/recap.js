// The daily recap (feature 22): a Markdown summary of one in-game day, built from its events, how
// each trainer spent it, encounters, battles, contests, Eggs, bag changes, notes, the scene chat's
// in-character lines (feature 41; not whispers) and rolls. The
// Calendar shows it for editing and saves it as the day's note (tagged "recap").
//
// Only shared records go in: a player's private notes and the owner's gm_ collections stay out,
// and so do hidden encounters, because every member can read the saved recap.
import * as C from './characters.js';
import * as D from './days.js';

export const RECAP_TAG = 'recap';
export const recapTitle = iso => `Recap: ${D.shortDate(iso)}`;
/** The day's saved recap note, if any. */
export const recapNote = (camp, iso) => camp.all('notes').find(n => n.day === iso && (n.tags || []).includes(RECAP_TAG)) || null;

const MAX_ROLLS = 25;
const MAX_SCENE = 60;

/**
 * Builds the recap. `camp` needs all(coll) and get(coll, id). opts.weatherLine(weather) turns a
 * day's weather into text. Returns Markdown.
 */
export function buildRecap(camp, iso, { weatherLine = w => w?.label || '' } = {}) {
  const trainer = id => camp.get('trainers', id)?.name || 'someone';
  const pk = id => { const p = camp.get('pokemon', id); return p ? p.nickname || p.species || 'Pokemon' : ''; };
  const holder = h => (h === 'stash' ? 'Party stash' : trainer(h));
  // the note's title carries the date, so the text starts with the day itself
  const out = [];
  const section = (title, lines) => { if (lines.length) out.push('', `## ${title}`, ...lines); };

  const day = camp.get('days', iso) || {};
  if (day.weather) out.push(`Weather:${weatherLine(day.weather)}${day.weather.placeName ? ` (${day.weather.placeName})` : ''}.`);
  section('Events', (day.events || []).map(e => `- ${e.text}`));

  const acts = camp.all('activities').filter(a => a.date === iso).sort((a, b) => (a.at || 0) - (b.at || 0));
  section('How the day was spent', acts.map(a => {
    const what = a.type === 'battle-exp' ? 'Battle EXP' : D.DAY_TYPES[a.type]?.label || a.type;
    const gains = (a.applied || []).map(x => `${pk(x.pid) || x.name}${x.exp ? ` +${x.exp} EXP` : ''}${x.friendship ? ` +${x.friendship} CP` : ''}`);
    return `- **${trainer(a.trainerId)}**: ${what}${a.night ? ' (at night)' : ''}${gains.length ? `: ${gains.join(', ')}` : ''}${a.funds ? `, earned P${a.funds.toLocaleString()}` : ''}${a.note ? `. ${a.note}` : ''}`;
  }));

  const encs = camp.all('encounters').filter(e => e.gameDate === iso && !e.hidden).sort((a, b) => (a.at || 0) - (b.at || 0));
  section('Encounters', encs.map(e => {
    const wild = (e.wild || []).map(w => `${w.species} (Rank ${w.rank})${w.outcome === 'caught' ? `, caught by ${trainer(w.caughtBy)}` : w.outcome ? `, ${w.outcome}` : ''}`);
    return `- ${e.placeName ? `At ${e.placeName}: ` : ''}${wild.join('; ') || 'no Pokemon'}`;
  }));

  // only finished battles: one left open is usually abandoned (the Calendar's recap dialog says so)
  const battles = camp.all('battles').filter(b => b.gameDate === iso && b.status === 'done').sort((a, b) => (a.at || 0) - (b.at || 0));
  section('Battles', battles.map(b => `- ${b.title || 'A battle'}: ${b.result?.label || 'ended'}`));

  const contests = camp.all('contests').filter(c => c.gameDate === iso);
  section('Contests', contests.map(c => {
    const names = (c.winners || []).map(eid => c.entrants?.find(x => x.eid === eid)?.name).filter(Boolean);
    return `- ${c.title || c.hall || 'A contest'}: ${c.status === 'done' ? (names.length ? `won by ${names.join(' and ')}` : 'finished') : 'not finished'}`;
  }));

  const eggs = camp.all('eggs');
  const eggLines = [];
  for (const e of eggs) {
    const who = trainer(e.trainerId), sp = e.species || 'unknown species';
    if (e.laid === iso) eggLines.push(`- ${who} ${e.source === 'bought' ? 'bought' : e.source === 'found' ? 'got' : 'had'} an Egg (${sp})${e.source === 'bred' && e.mother ? ` from ${e.mother.species}${e.father ? ` and ${e.father.species}` : ''}` : ''}`);
    if (e.hatchedOn === iso) eggLines.push(`- ${who}'s Egg hatched: ${pk(e.pokemonId) || sp}`);
    if (e.soldOn === iso) eggLines.push(`- ${who} sold an Egg (${sp})`);
  }
  section('Eggs', eggLines);

  const ledger = camp.all('ledger').filter(e => e.gameDate === iso && e.reason !== 'rollup');
  const undone = C.reversedIds(ledger);
  section('Bag changes', ledger.filter(e => !e.reverses && !undone.has(e.id)).sort((a, b) => (a.at || 0) - (b.at || 0))
    .map(e => `- ${holder(e.holder)}: ${C.describeEntry(e)}${e.note ? `. ${e.note}` : ''}`));

  // only the chat that is loaded (the newest messages): a recap made long after the day may miss some
  const scene = camp.all('chat').filter(m => m.gameDate === iso && m.kind === 'ic').sort((a, b) => (a.at || 0) - (b.at || 0));
  if (scene.length) {
    const flat = (t, m) => m?.sticker ? `*(${String(m.sticker)} sticker)*` : m?.handout ? `*(handout: ${String(m.handout.title || 'a picture')})*` : String(t || '').replace(/\s*\n\s*/g, ' ');
    const lines = scene.slice(0, MAX_SCENE).map(m => m.as?.kind === 'narrator' ? `- *${flat(m.text, m)}*`
      : m.emote ? `- *${m.as?.name || 'Someone'} ${flat(m.text)}*` : `- **${m.as?.name || 'Someone'}:** ${flat(m.text, m)}`);
    if (scene.length > MAX_SCENE) lines.push(`- …and ${scene.length - MAX_SCENE} more (Chat)`);
    section('Scene', lines);
  }

  const notes = camp.all('notes').filter(n => n.day === iso && !(n.tags || []).includes(RECAP_TAG));
  section('Notes', notes.map(n => `- ${n.title || 'Untitled'}`));

  const rolls = camp.all('rolls').filter(r => r.gameDate === iso).sort((a, b) => (a.at || 0) - (b.at || 0));
  if (rolls.length) {
    const lines = rolls.slice(0, MAX_ROLLS).map(r => `- ${r.byName || r.by || ''}: **${r.result?.total ?? ''}** ${r.why || r.expr || ''}`.replace(/\s+$/, ''));
    if (rolls.length > MAX_ROLLS) lines.push(`- …and ${rolls.length - MAX_ROLLS} more (Dice screen)`);
    section(`Rolls (${rolls.length})`, lines);
  }

  if (day.ended && day.end) {
    const e = day.end, lines = [`- The night: ${e.center ? 'at a Pokemon Center' : `${e.hours} hours of rest`}`];
    if (e.swarm !== null && e.swarm !== undefined) lines.push(`- Monday swarm roll: ${e.swarm}${e.swarm === 4 ? ' (a swarm occurs)' : ''}`);
    section('Day end', lines);
  }
  if (!out.length) out.push('Nothing was recorded for this day.');
  return out.join('\n').replace(/^\n+/, '');
}
