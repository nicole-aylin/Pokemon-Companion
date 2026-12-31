// Reading a move's stage changes from its text (Rules/Data/Moves.md, "Desc. / Effects"), so the battle
// screen can apply them. 🏠 The text already gives the halved values (Rules/01), so they're applied as
// written (combat.js addStage).
//
//   stageEffects(move) → { sure: [ { who, k, n } ], may: [ … ], special: 'haze' | 'invert' | '', manual: [sentence] }
//     who: 'self' or 'target'; k: hp atk def spa spd spe; n: the raw change (+2, −1 …)
//     sure: happens when the move hits (a Self move always "hits")
//     may:  happens only when the secondary-effect roll succeeds
//     manual: sentences about stages this can't apply safely (conditions, chances, allies, Accuracy
//             or Evasion, two-turn moves), to be applied by hand

const STAT = String.raw`(?:Special Attack|Special Defense|Sp\.? ?Attack|Sp\.? ?Atk|Sp\.? ?Defense|Sp\.? ?Def|Attack|Atk|Defense|Def|Speed|Spe|HP|Accuracy|Evasion)`;
const LIST = String.raw`${STAT}(?:\s*,\s*(?:and\s+)?${STAT}|\s+and\s+${STAT})*`;
const VERB = String.raw`(?:increase|lower|reduce|raise|drop)[a-z]*`;
const NUM = String.raw`([+\-−–]?\s?\d+)\s+Stages?`;
// "Attack and Sp. Attack lower by -1 Stage" / "lowers their Attack by -1 Stage" / "Stats all increase by +1 Stages"
const A = new RegExp(String.raw`(${LIST})\s+(?:all\s+)?(?:may\s+)?(?:be\s+|have\s+been\s+|are\s+|is\s+)?(${VERB})\s+by\s+${NUM}`, 'gi');
const B = new RegExp(String.raw`(${VERB})\s+(?:its|their|the user[’']?s|the target[’']?s|the users)?\s*(${LIST})\s+by\s+${NUM}`, 'gi');
const ALL = new RegExp(String.raw`(?:Stats\s+(?:all\s+)?(${VERB})|(${VERB})\s+all\s+of\s+(?:its|their)\s+Stats)\s+by\s+${NUM}`, 'gi');
// stage sentences that depend on something this can't see: leave them to the table
const HOLD = /\b(if|when|whenever|unless|while|at the end|each round|chance|second turn|first turn|ally|allies|every|enemy creature enters|grass-type|commander|tatsugiri|tatsuguri|coated|web|contact move)\b|%/i;

const KEY = s => {
  const t = s.toLowerCase().replace(/\s+/g, ' ');
  if (/^(special attack|sp\.? ?attack|sp\.? ?atk)$/.test(t)) return 'spa';
  if (/^(special defense|sp\.? ?defense|sp\.? ?def)$/.test(t)) return 'spd';
  if (/^(attack|atk)$/.test(t)) return 'atk';
  if (/^(defense|def)$/.test(t)) return 'def';
  if (/^(speed|spe)$/.test(t)) return 'spe';
  if (t === 'hp') return 'hp';
  return '';   // Accuracy, Evasion: not tracked
};
const statsIn = list => list.split(/\s*,\s*(?:and\s+)?|\s+and\s+/).map(s => s.trim()).filter(Boolean);
const signed = (verb, num) => (/^(lower|reduce|drop)/i.test(verb) ? -1 : 1) * Math.abs(parseInt(String(num).replace(/[−–]/, '-').replace(/\s/g, ''), 10) || 0);

/** Who a stage change in this part of a sentence lands on: the nearest "user" or "target" before it. */
function whoIn(prefix, selfMove) {
  const p = prefix.toLowerCase();
  const u = Math.max(p.lastIndexOf('user'), p.lastIndexOf(' its '), p.startsWith('its ') ? 0 : -1);
  const t = Math.max(p.lastIndexOf('target'), p.lastIndexOf('creatures hit'), p.lastIndexOf('creature hit'), p.lastIndexOf('foe'), p.lastIndexOf('opponent'));
  if (u < 0 && t < 0) return selfMove ? 'self' : 'target';
  return u > t ? 'self' : 'target';
}

export function stageEffects(m) {
  const out = { sure: [], may: [], special: '', manual: [] };
  const text = String(m?.text || '');
  const selfMove = /^self$/i.test(m?.target || '');
  if (/Stages set to 0/i.test(text)) out.special = 'haze';
  else if (/Stage changes invert|flips the target's Stages/i.test(text)) out.special = 'invert';
  for (const s of text.split(/(?<=[.!])(?<!\b(?:Sp|Sq|Spe|Atk|Def)\.)\s+/)) {
    if (!/\bStages?\b/.test(s) && !/\bby\s+[+\-−–]\d+/.test(s)) continue;
    const hits = [];
    for (const re of [A, B]) {
      re.lastIndex = 0;
      for (const x of s.matchAll(re)) {
        const [list, verb, num] = re === A ? [x[1], x[2], x[3]] : [x[2], x[1], x[3]];
        hits.push({ at: x.index + (re === A ? 0 : x[0].indexOf(list)), list, verb, num, end: x.index + x[0].length });
      }
    }
    ALL.lastIndex = 0;
    for (const x of s.matchAll(ALL)) hits.push({ at: x.index, list: 'HP, Attack, Defense, Sp. Attack, Sp. Defense, Speed', verb: x[1] || x[2], num: x[3], end: x.index + x[0].length });
    if (!hits.length) { if ((/\bby\s+[+\-−–]?\s?\d+\s+Stage/i.test(s) || (/\bby\s+[+\-−–]?\s?\d+/.test(s) && HOLD.test(s))) && !out.special) out.manual.push(s.trim()); continue; }
    if (HOLD.test(s.replace(/\b(when|if) this move hits,?\s*/i, ''))) { out.manual.push(s.trim()); continue; }
    const may = /\bmay\b/i.test(s);
    // one change per stat per sentence (the two patterns can find the same words)
    const seen = new Set();
    let skipped = false;
    for (const h of hits.sort((p, q) => p.at - q.at)) {
      const who = whoIn(s.slice(0, h.at), selfMove);
      const n = signed(h.verb, h.num);
      for (const st of statsIn(h.list)) {
        const k = KEY(st);
        if (!k) { skipped = true; continue; }
        const id = `${who}:${k}`;
        if (seen.has(id) || !n) continue;
        seen.add(id);
        (may ? out.may : out.sure).push({ who, k, n });
      }
    }
    if (skipped) out.manual.push(s.trim());
  }
  return out;
}
