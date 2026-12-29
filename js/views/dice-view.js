// Dice roller and the campaign's shared roll log (feature 11).
// Every roll is saved to the `rolls` collection and shows for everyone at once. Rolls can't be
// edited or deleted. An Honour reroll is saved as a new roll that points to the one it replaces.
import { esc, when, toast, confirmBox } from '../ui.js';
import { parse, roll, rerollDie, formatExpr, DiceError } from '../dice.js';

const SIDES = [4, 6, 8, 10, 12, 20];

export function mount(root, ctx) {
  const camp = ctx.campaign;
  const state = { explode: true, adv: 0, dis: 0, mod: 0, filter: 'all' };

  root.innerHTML = `
    <section class="card roller">
      <h1>Roll</h1>
      <div class="quick" role="group" aria-label="Quick dice">
        ${SIDES.map(s => `<button class="die" data-s="${s}">d${s}</button>`).join('')}
      </div>
      <div class="row wrap opts">
        <label class="check"><input type="checkbox" class="explode" checked> Exploding (Stat Dice)</label>
        <span class="stepper" data-k="adv"><span>Advantage</span><button class="minus" aria-label="One less Advantage">−</button><output>0</output><button class="plus" aria-label="One more Advantage">+</button></span>
        <span class="stepper" data-k="dis"><span>Disadvantage</span><button class="minus" aria-label="One less Disadvantage">−</button><output>0</output><button class="plus" aria-label="One more Disadvantage">+</button></span>
        <label class="mod">Bonus <input type="number" class="modv" value="0" step="1" inputmode="numeric"></label>
      </div>
      <form class="row expr-row">
        <input class="expr" placeholder="Or type a roll: d8! + 3 + adv" aria-label="Roll to make" autocomplete="off" spellcheck="false">
        <button class="primary">Roll</button>
      </form>
      <input class="why" placeholder="What is it for? (optional, e.g. Athletics check)" aria-label="What the roll is for" maxlength="120">
      <p class="hint muted small">Stat Dice, Advantage and Disadvantage explode on their highest face. Table rolls (like d6 rows or the d20 oracle) don't: untick Exploding for those.</p>
      <div class="last" aria-live="polite"></div>
    </section>
    <section class="card log">
      <header class="row"><h2>Roll log</h2><span class="spacer"></span>
        <select class="filter" aria-label="Whose rolls to show"><option value="all">Everyone</option><option value="me">Mine</option></select>
      </header>
      <ol class="rolls plain"></ol>
    </section>`;

  const $ = s => root.querySelector(s);

  function buildExpr(sides) {
    const parts = [`d${sides}${state.explode ? '!' : ''}`];
    if (state.mod) parts.push(state.mod > 0 ? `+ ${state.mod}` : `- ${-state.mod}`);
    if (state.adv) parts.push(`+ ${state.adv > 1 ? state.adv : ''}adv`);
    if (state.dis) parts.push(`- ${state.dis > 1 ? state.dis : ''}dis`);
    return parts.join(' ');
  }

  async function doRoll(expr) {
    let terms;
    try { terms = parse(expr); } catch (e) {
      if (e instanceof DiceError) { toast(e.message, { error: true }); return; }
      throw e;
    }
    const result = roll(terms);
    const why = $('.why').value.trim();
    const r = await camp.addRoll({ expr: formatExpr(terms), result, why });
    showLast(r);
  }

  function dieHtml(t, ti, di, d, canReroll) {
    const exploded = d.chain.length > 1;
    const cls = ['face', t.kind, exploded ? 'boom' : '', d.rerolled ? 'rerolled' : ''].join(' ');
    const label = d.chain.join(' → ');
    const btn = canReroll && t.kind === 'die'
      ? ` data-t="${ti}" data-d="${di}" title="Spend 1 Honour to reroll this die"` : '';
    return canReroll && t.kind === 'die'
      ? `<button class="${cls} reroll"${btn} aria-label="d${t.sides}: ${label}. Reroll with Honour">${esc(label)}</button>`
      : `<span class="${cls}" title="${t.kind === 'die' ? 'd' + t.sides : t.kind}">${esc(label)}</span>`;
  }

  function breakdown(r, canReroll) {
    return r.result.terms.map((t, ti) => {
      const sign = ti === 0 ? (t.sign < 0 ? '−' : '') : (t.sign < 0 ? ' − ' : ' + ');
      if (t.kind === 'flat') return `${sign}<span class="flat">${t.value}</span>`;
      const name = t.kind === 'die' ? `${t.count > 1 ? t.count : ''}d${t.sides}${t.explode ? '!' : ''}` : (t.kind === 'adv' ? 'Adv' : 'Dis');
      return `${sign}<span class="term"><span class="tname">${name}</span>${t.dice.map((d, di) => dieHtml(t, ti, di, d, canReroll)).join('')}</span>`;
    }).join('');
  }

  function showLast(r) {
    $('.last').innerHTML = `<div class="result">
      <div class="total" aria-label="Total ${r.result.total}">${r.result.total}</div>
      <div class="detail"><div class="expr-txt">${esc(r.expr)}${r.why ? ` · ${esc(r.why)}` : ''}</div>
        <div class="dice">${breakdown(r, true)}</div>
        ${hasRerollable(r) ? '<div class="muted small">Tap a die to reroll it with 1 Honour (not Advantage dice).</div>' : ''}</div></div>`;
    $('.last').dataset.id = r.id;
  }

  const hasRerollable = r => r.result.terms.some(t => t.kind === 'die');

  async function honourReroll(rollId, ti, di) {
    const r = camp.get('rolls', rollId);
    if (!r || r.by !== camp.me.email) return;
    const ok = await confirmBox('Honour reroll', 'Spend 1 Honour point to reroll this die and take the new result? Take the point off your trainer sheet.', { yes: 'Spend 1 Honour' });
    if (!ok) return;
    try {
      const result = rerollDie(r.result, ti, di);
      const n = await camp.addRoll({ expr: r.expr, result, why: r.why, rerollOf: r.id, honour: true });
      showLast(n);
    } catch (e) { toast(e.message, { error: true }); }
  }

  function renderLog() {
    const me = camp.me.email;
    const all = camp.all('rolls').sort((a, b) => b.at - a.at);
    const replaced = new Set(all.filter(r => r.rerollOf).map(r => r.rerollOf));
    const list = state.filter === 'me' ? all.filter(r => r.by === me) : all;
    $('.rolls').innerHTML = list.slice(0, 200).map(r => `
      <li class="${replaced.has(r.id) ? 'superseded' : ''}">
        <div class="who"><strong>${esc(r.byName || r.by)}</strong> <span class="muted small">${esc(when(r.at))}</span>
          ${r.honour ? '<span class="badge">Honour reroll</span>' : ''}${replaced.has(r.id) ? '<span class="badge muted">Rerolled</span>' : ''}</div>
        <div class="line"><span class="total-sm">${r.result.total}</span>
          <span class="expr-txt">${esc(r.expr)}${r.why ? ` · ${esc(r.why)}` : ''}</span></div>
        <div class="dice small">${breakdown(r, false)}</div>
      </li>`).join('') || '<li class="muted">No rolls yet.</li>';
  }

  root.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.classList.contains('die') && b.dataset.s) doRoll(buildExpr(+b.dataset.s));
    else if (b.closest('.stepper')) {
      const k = b.closest('.stepper').dataset.k;
      state[k] = Math.max(0, Math.min(20, state[k] + (b.classList.contains('plus') ? 1 : b.classList.contains('minus') ? -1 : 0)));
      b.closest('.stepper').querySelector('output').textContent = state[k];
    } else if (b.classList.contains('reroll')) {
      honourReroll($('.last').dataset.id, +b.dataset.t, +b.dataset.d);
    }
  });
  $('.explode').addEventListener('change', e => { state.explode = e.target.checked; });
  $('.modv').addEventListener('input', e => { state.mod = Math.trunc(+e.target.value || 0); });
  $('.expr-row').addEventListener('submit', e => { e.preventDefault(); const v = $('.expr').value; if (v.trim()) doRoll(v); });
  $('.filter').addEventListener('change', e => { state.filter = e.target.value; renderLog(); });

  renderLog();
  return { update: coll => { if (coll === 'rolls') renderLog(); } };
}
