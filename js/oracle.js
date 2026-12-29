// The oracle (feature 10): yes/no answers on 1d20 + a likelihood, random events on a natural 1
// or 20, and action + subject inspiration prompts. The tables are the ones in Companion-App-Spec.md.
// These are table rolls, so the d20 never explodes.
import { roll } from './dice.js';

export const LIKELIHOODS = [
  ['certain', 'Almost certain', 6],
  ['likely', 'Likely', 3],
  ['even', '50/50', 0],
  ['unlikely', 'Unlikely', -3],
  ['impossible', 'Almost impossible', -6],
];
export const likelihood = key => LIKELIHOODS.find(l => l[0] === key) || LIKELIHOODS[2];

/** The answer for a total: [key, text, meaning]. */
export function answerFor(total) {
  if (total <= 3) return ['no-and', 'No, and…', 'Worse than a plain no.'];
  if (total <= 8) return ['no', 'No', ''];
  if (total <= 10) return ['no-but', 'No, but…', 'A small upside.'];
  if (total <= 12) return ['yes-but', 'Yes, but…', 'A cost or a catch.'];
  if (total <= 17) return ['yes', 'Yes', ''];
  return ['yes-and', 'Yes, and…', 'Better than a plain yes.'];
}

// The random event table. `pick` says what the app picks from the campaign to go with it.
export const EVENTS = [
  [2, 'Something happens elsewhere in the region', 'place'],
  [4, 'A known NPC acts', 'npc'],
  [6, 'A new NPC appears', 'new-npc'],
  [8, 'An open thread moves forward', 'thread-forward'],
  [10, 'An open thread is set back', 'thread-back'],
  [11, 'An open thread closes', 'thread-close'],
  [13, 'Bad news for a player character', 'trainer'],
  [15, 'Good news for a player character', 'trainer'],
  [16, 'Something strange or ambiguous', ''],
  [17, 'A wild Pokemon appears', 'encounter'],
  [18, 'The villain team makes a move', 'villain'],
  [19, 'Weather or terrain shifts', ''],
  [20, 'A rumor surfaces', 'rumor'],
];
export const eventFor = n => EVENTS.find(([top]) => n <= top);

export const ACTIONS = ['Attack', 'Protect', 'Seek', 'Hide', 'Trade', 'Betray', 'Travel', 'Build', 'Break', 'Reveal',
  'Steal', 'Heal', 'Challenge', 'Follow', 'Escape', 'Gather', 'Celebrate', 'Warn', 'Capture', 'Release'];
export const SUBJECTS = ['Pokemon', 'Trainer', 'Item', 'Rumor', 'Place', 'Weather', 'League', 'Villain team', 'Ruin', 'Food',
  'Money', 'Secret', 'Family', 'Rival', 'Legend', 'Journey', 'Home', 'Power', 'Friendship', 'Nature'];

const d20 = rng => roll('d20', rng);

/** Asks a yes/no question. Returns the dice results and the answer, ready for the roll log. */
export function ask(likelihoodKey, rng = Math.random) {
  const [key, label, mod] = likelihood(likelihoodKey);
  const die = d20(rng);
  const natural = die.total;
  const total = natural + mod;
  const [answerKey, answer, meaning] = answerFor(total);
  const out = { likelihood: key, likelihoodLabel: label, mod, natural, total, answerKey, answer, meaning, die };
  if (natural === 1 || natural === 20) out.event = rollEvent(rng);
  return out;
}

export function rollEvent(rng = Math.random) {
  const die = d20(rng);
  const [, text, pick] = eventFor(die.total);
  return { roll: die.total, text, pick, die };
}

export function inspire(rng = Math.random) {
  const a = d20(rng), s = d20(rng);
  return { action: ACTIONS[a.total - 1], subject: SUBJECTS[s.total - 1], actionRoll: a.total, subjectRoll: s.total, dice: [a, s] };
}

/** One random entry of a list, or null. */
export const pickOne = (list, rng = Math.random) => (list.length ? list[Math.floor(rng() * list.length)] : null);
