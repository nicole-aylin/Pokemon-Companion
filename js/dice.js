// Dice for Unbeatable (Rules/01 and Rules/02).
//
// - Exploding dice: a Stat Die, an Advantage or a Disadvantage that rolls its maximum is rolled
//   again and added, with no limit. Write an exploding die with "!": d8!  2d6!
//   Plain dice (table rolls such as the d20 oracle or a d6 row) don't explode: d20  2d6
// - Advantage is +d4 and Disadvantage is −d4, both exploding. Write them as "adv" and "dis",
//   with a count if there are several: 2adv. They never cancel out: roll both.
// - Honour (Rules/02): spend 1 Honour to reroll one of your own dice, but not an Advantage die.
//   rerollDie() refuses Advantage and Disadvantage dice for the same reason.
//
// Expressions: terms joined by + or −, e.g.  "d8! + 2 + adv",  "d20 - 1",  "2d6",  "d10! + dis".

const MAX_EXPLOSIONS = 100;

export class DiceError extends Error {}

/** Parses an expression into terms. Throws DiceError with a readable message. */
export function parse(expr) {
  const src = String(expr || '').toLowerCase().replace(/\u2212/g, '-').replace(/\s+/g, '');
  if (!src) throw new DiceError('Type a roll, such as d8! + 2.');
  const terms = [];
  const re = /([+-]?)(?:(\d*)d(\d+)(!?)|(\d*)(adv|dis)|(\d+))/y;
  let pos = 0;
  while (pos < src.length) {
    re.lastIndex = pos;
    const m = re.exec(src);
    if (!m || m[0] === '' || (pos > 0 && !m[1])) {
      throw new DiceError(`I can't read "${src.slice(pos)}". Use dice like d8!, numbers, adv or dis, joined by + or −.`);
    }
    const sign = m[1] === '-' ? -1 : 1;
    if (m[3] !== undefined) {
      const count = m[2] ? +m[2] : 1, sides = +m[3];
      if (count < 1 || count > 50) throw new DiceError('Roll between 1 and 50 dice at a time.');
      if (sides < 2 || sides > 1000) throw new DiceError('Dice need between 2 and 1000 sides.');
      terms.push({ kind: 'die', sign, count, sides, explode: m[4] === '!' });
    } else if (m[6]) {
      const count = m[5] ? +m[5] : 1;
      if (count < 1 || count > 20) throw new DiceError('Use between 1 and 20 Advantages or Disadvantages.');
      // "dis" is always subtracted; a leading minus on it would flip it, so ignore that sign
      terms.push({ kind: m[6], sign: m[6] === 'adv' ? 1 : -1, count, sides: 4, explode: true });
    } else {
      terms.push({ kind: 'flat', sign, value: +m[7] });
    }
    pos = re.lastIndex;
  }
  return terms;
}

/** Rolls one die, exploding if asked. Returns the chain of faces, e.g. [8, 8, 3]. */
export function rollDie(sides, explode, rng = Math.random) {
  const chain = [];
  let face;
  do {
    face = 1 + Math.floor(rng() * sides);
    chain.push(face);
  } while (explode && face === sides && chain.length <= MAX_EXPLOSIONS);
  return chain;
}

const sum = a => a.reduce((x, y) => x + y, 0);

/** Rolls parsed terms (or an expression string). */
export function roll(termsOrExpr, rng = Math.random) {
  const terms = typeof termsOrExpr === 'string' ? parse(termsOrExpr) : termsOrExpr;
  const out = terms.map(t => {
    if (t.kind === 'flat') return { ...t, subtotal: t.sign * t.value };
    const dice = [];
    for (let i = 0; i < t.count; i++) dice.push({ chain: rollDie(t.sides, t.explode, rng) });
    return { ...t, dice, subtotal: t.sign * sum(dice.map(d => sum(d.chain))) };
  });
  return { terms: out, total: sum(out.map(t => t.subtotal)) };
}

/** Rerolls one die for an Honour point. Advantage and Disadvantage dice can't be rerolled. */
export function rerollDie(result, termIndex, dieIndex, rng = Math.random) {
  const t = result.terms[termIndex];
  if (!t || !t.dice || !t.dice[dieIndex]) throw new DiceError('That die is not in this roll.');
  if (t.kind !== 'die') throw new DiceError("Advantage and Disadvantage dice can't be rerolled.");
  const next = JSON.parse(JSON.stringify(result));
  const nt = next.terms[termIndex];
  nt.dice[dieIndex] = { chain: rollDie(t.sides, t.explode, rng), rerolled: true };
  nt.subtotal = nt.sign * sum(nt.dice.map(d => sum(d.chain)));
  next.total = sum(next.terms.map(x => x.subtotal));
  return next;
}

/** The expression back as text: "d8! + 2 + adv". */
export function formatExpr(terms) {
  return terms.map((t, i) => {
    const s = t.sign < 0 ? '−' : '+';
    let body;
    if (t.kind === 'flat') body = String(t.value);
    else if (t.kind === 'die') body = `${t.count > 1 ? t.count : ''}d${t.sides}${t.explode ? '!' : ''}`;
    else body = `${t.count > 1 ? t.count : ''}${t.kind}`;
    if (t.kind === 'dis') return (i ? ' − ' : '−') + body;
    return i ? ` ${s} ${body}` : (t.sign < 0 ? '−' : '') + body;
  }).join('');
}

/** A short breakdown: "d8! [8→5] + 2 + adv [3] = 18". */
export function formatResult(result) {
  const parts = result.terms.map((t, i) => {
    let body;
    if (t.kind === 'flat') body = String(t.value);
    else {
      const label = t.kind === 'die' ? `${t.count > 1 ? t.count : ''}d${t.sides}${t.explode ? '!' : ''}` : t.kind;
      body = `${label} [${t.dice.map(d => d.chain.join('→')).join(', ')}]`;
    }
    const neg = t.sign < 0;
    return i ? `${neg ? ' − ' : ' + '}${body}` : (neg ? '−' : '') + body;
  });
  return `${parts.join('')} = ${result.total}`;
}
