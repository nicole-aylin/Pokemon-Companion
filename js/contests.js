// The contest runner's rules (feature 33), with no screen code, so test/contests.html can check them.
//
// Source: Rules/12, Contests (house rules):
//   Stage 1, the Talent Round: each entrant makes one check against a DC the observers set. In a
//     formal Contest Circuit, that's a Flair check by the trainer and a Move by the Pokemon. Each
//     judge gives 1 point to each passing roll. Advantage or Disadvantage for a hyped or angry
//     audience, advertising and the like.
//   Stage 2, Action: 3 rounds. Each side uses a Move against a DC or a die (the situation or an
//     opponent), adding the trainer's skill points (Flair, in a formal contest). Repeating a Move
//     gives Disadvantage; matching the round's theme or obstacle can give Advantage or Disadvantage.
//     Each success is +1 point.
//   The Contest Circuit winner gets a Contest Ribbon (5 to enter the Grand Festival).
//
// ⚠️ Interpretations, for the table to change:
//   - A Move's roll is its stat die (Physical: Attack, Special: Sp. Atk, Status: HP) + the
//     Pokemon's Rank, as an attacking roll (Rules/03).
//   - "Adding the points from the trainer's skill" means the trainer's Skill Points in that skill.
//   - The Flair check uses the better of the trainer's Physique and Charm dice (Flair's two stats).
//   - A die opponent is rolled again for each entrant. A tie on points is left for the judges.
//
// Records:
//   contests/{id}  { title, hallId, hall, category (the ribbon's: Cool, Beauty, Cute, Clever, Tough, or ''),
//                    gameDate, circuit, skill ('Flair'), judges, talentDC,
//                    entrants [entrant], talent { eid: { check, move } }, rounds [round],
//                    status 'open'|'done', winners [eid], ribbon { trainerId, at }, by, at }
//   an entrant     { eid, trainerId, name, pokemonId, pokemonName, moves [], npc: { check, move } }
//                  npc is set for a rival with no sheet: the expressions they roll
//   a result       { expr, total, vs, pass, move?, adv, dis, repeat }
//   a round        { theme, mode 'dc'|'die', dc, die, results { eid: result } }
import * as C from './characters.js';

export const ROUNDS = 3;
export const DEFAULTS = { judges: 3, talentDC: 12, actionDC: 12, skill: 'Flair' };   // ⚠️ the rules set no numbers

/** The skill check's roll for a trainer: the better of the skill's stat dice, + Level + Skill Points. */
export function checkExpr(t, skill = 'Flair') {
  const stats = (C.SKILLS.find(([n]) => n === skill) || [, ['CHA']])[1];
  const best = stats.map(s => t?.stats?.[s]).filter(Boolean).sort((a, b) => C.dieMax(b) - C.dieMax(a))[0] || 'd4';
  return `${best}! + ${(+t?.level || 0) + (+t?.skills?.[skill] || 0)}`;
}
/** The stat a move rolls with: Physical Attack, Special Sp. Atk, Status HP. */
export const moveStat = category => (/physical/i.test(category) ? 'atk' : /special/i.test(category) ? 'spa' : 'hp');
/** A Pokemon's Move roll: the move's stat die + Rank (+ the trainer's skill points in the Action rounds). */
export function moveExpr(p, moveRow, addPoints = 0) {
  const die = C.pokemonDice(p)[moveStat(moveRow?.Category)] || 'd4';
  return `${die}! + ${(+p?.rank || 1) + (+addPoints || 0)}`;
}
/** Adds Advantage and Disadvantage to an expression (they cancel one for one). */
export function withEdge(expr, adv = 0, dis = 0) {
  const n = (+adv || 0) - (+dis || 0);
  return n > 0 ? `${expr} + ${n}adv` : n < 0 ? `${expr} + ${-n}dis` : expr;
}

/** Whether an entrant has used this move before this round (in the Talent Round or an earlier round). */
export function repeated(contest, eid, move, roundIndex) {
  const m = String(move || '').toLowerCase();
  if (!m) return false;
  if (String(contest.talent?.[eid]?.move?.move || '').toLowerCase() === m) return true;
  return (contest.rounds || []).slice(0, roundIndex).some(r => String(r.results?.[eid]?.move || '').toLowerCase() === m);
}

/** An entrant's points: each passing Talent roll is worth one point per judge; each Action success is 1. */
export function pointsOf(contest, eid) {
  const j = +contest.judges || DEFAULTS.judges;
  const t = contest.talent?.[eid] || {};
  const talent = ((t.check?.pass ? 1 : 0) + (t.move?.pass ? 1 : 0)) * j;
  const action = (contest.rounds || []).reduce((n, r) => n + (r.results?.[eid]?.pass ? 1 : 0), 0);
  return { talent, action, total: talent + action };
}

/** Everyone by points, most first, with a place (ties share it). */
export function standings(contest) {
  const rows = (contest.entrants || []).map(e => ({ eid: e.eid, name: e.name, ...pointsOf(contest, e.eid) })).sort((a, b) => b.total - a.total);
  let place = 0, last = null;
  rows.forEach((r, i) => { if (r.total !== last) { place = i + 1; last = r.total; } r.place = place; });
  return rows;
}
/** The leaders (more than one on a tie). */
export const leaders = contest => { const s = standings(contest); return s.filter(r => r.place === 1 && s.length).map(r => r.eid); };

/** Whether every entrant has rolled everything (the Talent Round's two rolls, and all three rounds). */
export function complete(contest) {
  return (contest.entrants || []).every(e => {
    const t = contest.talent?.[e.eid];
    return t?.check && t?.move && (contest.rounds || []).length >= ROUNDS && contest.rounds.slice(0, ROUNDS).every(r => r.results?.[e.eid]);
  });
}

/** A new contest's three empty rounds. */
export const emptyRounds = (dc = DEFAULTS.actionDC) => Array.from({ length: ROUNDS }, () => ({ theme: '', mode: 'dc', dc, die: '', results: {} }));
