// Dice roller and the campaign's shared roll log (feature 11).
// Every roll is saved to the `rolls` collection and shows for everyone at once. Rolls can't be
// edited or deleted. An Honour reroll is saved as a new roll that points to the one it replaces.
import { esc, when, toast, confirmBox } from '../ui.js';
import { parse, roll, rerollDie, formatExpr, DiceError } from '../dice.js';
import { genWhy, resultFaces } from '../characters.js';

const SIDES = [4, 6, 8, 10, 12, 20];

export function mount(root, ctx) {
  const camp = ctx.campaign;
  const state = { explode: true, adv: 0, dis: 0, mod: 0, sides: 0, filter: 'all' };

  root.innerHTML = `<div class="dc-pop">
    <p class="or-sub">Every roll goes to the shared roll log.</p>
    <div class="dc-grid">
      <section class="scr roller">
        <div class="dc-keys" role="group" aria-label="Dice">
          ${SIDES.map(s => `<button class="key die" data-s="${s}"><strong>d${s}</strong></button>`).join('')}
          <button class="key die" data-s="100"><strong>d100</strong></button><button class="key bump" data-n="1"><strong>+1</strong></button>
        </div>
        <form class="expr-row"><label class="stack"><span class="lbl">Roll</span>
          <input class="expr" placeholder="d8! + 3 + adv" aria-label="Roll to make" autocomplete="off" spellcheck="false"></label></form>
        <div class="dc-steps">
          <span class="stepper" data-k="adv"><span class="lbl grow">Advantage</span><button class="key minus" aria-label="One less Advantage">−</button><output>0</output><button class="key plus" aria-label="One more Advantage">+</button></span>
          <span class="stepper" data-k="dis"><span class="lbl grow">Disadvantage</span><button class="key minus" aria-label="One less Disadvantage">−</button><output>0</output><button class="key plus" aria-label="One more Disadvantage">+</button></span>
        </div>
        <label class="check small"><input type="checkbox" class="explode" checked> Exploding (Stat Dice). Untick for table rolls like the d20 oracle.</label>
        <label class="stack"><span class="lbl">What for</span><input class="why" placeholder="e.g. Ember: Attack" aria-label="What the roll is for" maxlength="120"></label>
        <div class="lcd last" aria-live="polite"><span class="muted-lcd">Tap a die, or type a roll, then Roll. Stat Dice, Advantage and Disadvantage explode on their highest face.</span></div>
        <span class="spacer-v"></span>
        <button class="primary go-roll">Roll</button>
      </section>
      <section class="scr log">
        <div class="lbl-row"><span class="lbl">Roll log · <span class="who-lbl">everyone</span></span><button class="small-key mine-only" aria-pressed="false">Only mine</button></div>
        <ol class="rolls plain"></ol>
      </section>
    </div></div>`;
  const $ = s => root.querySelector(s);

  function buildExpr(sides) {
    const parts = [`d${sides}${state.explode ? '!' : ''}`];
    if (state.mod) parts.push(state.mod > 0 ? `+ ${state.mod}` : `- ${-state.mod}`);
    if (state.adv) parts.push(`+ ${state.adv > 1 ? state.adv : ''}adv`);
    if (state.dis) parts.push(`- ${state.dis > 1 ? state.dis : ''}dis`);
    return parts.join(' ');
  }

  /** The die keys, +1 and the steppers build the roll in the box; typing in it takes over. */
  function rebuild() { if (state.sides) $('.expr').value = buildExpr(state.sides); }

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
      ? `<button class="${cls} reroll"${btn} aria-label="d${esc(t.sides)}: ${label}. Reroll with Honour">${esc(label)}</button>`
      : `<span class="${cls}" title="${t.kind === 'die' ? 'd' + t.sides : t.kind}">${esc(label)}</span>`;
  }

  function breakdown(r, canReroll) {
    return r.result.terms.map((t, ti) => {
      const sign = ti === 0 ? (t.sign < 0 ? '−' : '') : (t.sign < 0 ? ' − ' : ' + ');
      if (t.kind === 'flat') return `${sign}<span class="flat">${esc(t.value)}</span>`;
      const name = t.kind === 'die' ? `${t.count > 1 ? t.count : ''}d${t.sides}${t.explode ? '!' : ''}` : (t.kind === 'adv' ? 'Adv' : 'Dis');
      return `${sign}<span class="term"><span class="tname">${name}</span>${t.dice.map((d, di) => dieHtml(t, ti, di, d, canReroll)).join('')}</span>`;
    }).join('');
  }

  function showLast(r) {
    const mine = r.by === camp.me.email;
    $('.last').innerHTML = `<div class="dc-result"><span class="n g" aria-label="Total ${esc(r.show ?? r.result.total)}">${esc(r.show ?? r.result.total)}</span>
      <div class="detail"><div class="expr-txt">${esc(r.expr)}${r.why ? ` · ${esc(r.why)}` : ''}${mine ? '' : ` · ${esc(r.byName || r.by)}`}</div>
        <div class="dice">${breakdown(r, mine)}</div>
        ${mine && hasRerollable(r) ? '<div class="small">Tap a die to reroll it with 1 Honour (not Advantage dice).</div>' : ''}</div></div>`;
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
      const extra = {};
      if (r.gen) {   // a new Pokemon's roll: say what the new face means
        const faces = resultFaces(result);
        Object.assign(extra, { gen: r.gen, why: genWhy(r.gen, result), ...(faces.length > 1 ? { show: faces.join(' · ') } : {}) });
        result.total = faces[faces.length - 1];
      }
      const n = await camp.addRoll({ expr: r.expr, result, why: r.why, rerollOf: r.id, honour: true, ...extra });
      showLast(n);
    } catch (e) { toast(e.message, { error: true }); }
  }

  function renderLog() {
    const me = camp.me.email;
    const all = camp.all('rolls').sort((a, b) => b.at - a.at);
    const replaced = new Set(all.filter(r => r.rerollOf).map(r => r.rerollOf));
    const list = state.filter === 'me' ? all.filter(r => r.by === me) : all;
    const shown = $('.last').dataset.id;
    $('.rolls').innerHTML = list.slice(0, 200).map(r => `
      <li class="dc-row ${replaced.has(r.id) ? 'superseded' : ''} ${r.id === shown ? 'on' : ''}">
        <button class="show-roll" data-id="${esc(r.id)}" title="Show its dice"><span class="n g">${esc(r.show ?? r.result.total)}</span>
          <span class="grow"><strong>${esc(r.why || r.expr)}</strong>
            <span class="small">${esc([r.byName || r.by, r.why ? r.expr : '', when(r.at)].filter(Boolean).join(' · '))}${r.honour ? ' · Honour reroll' : ''}${replaced.has(r.id) ? ' · rerolled' : ''}</span></span></button>
        ${r.by === me && !replaced.has(r.id) && hasRerollable(r) ? `<button class="small-key pick-reroll" data-id="${esc(r.id)}">Reroll · 1 Honour</button>` : ''}
      </li>`).join('') || '<li class="muted">No rolls yet.</li>';
  }

  root.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.classList.contains('die') && b.dataset.s) { state.sides = +b.dataset.s; state.explode = state.sides !== 100 && $('.explode').checked; rebuild(); return; }
    if (b.classList.contains('bump')) { state.mod += +b.dataset.n; if (!state.sides) { state.sides = 20; } rebuild(); return; }
    if (b.classList.contains('go-roll')) { const v = $('.expr').value; if (v.trim()) doRoll(v); else toast('Tap a die or type a roll first.', { error: true }); return; }
    if (b.classList.contains('mine-only')) { state.filter = state.filter === 'me' ? 'all' : 'me'; b.setAttribute('aria-pressed', state.filter === 'me'); b.classList.toggle('on', state.filter === 'me'); $('.who-lbl').textContent = state.filter === 'me' ? 'only mine' : 'everyone'; renderLog(); return; }
    if (b.classList.contains('show-roll') || b.classList.contains('pick-reroll')) { const r = camp.get('rolls', b.dataset.id); if (r) { showLast(r); renderLog(); } return; }
  });
  root.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.closest('.stepper')) {
      const k = b.closest('.stepper').dataset.k;
      state[k] = Math.max(0, Math.min(20, state[k] + (b.classList.contains('plus') ? 1 : b.classList.contains('minus') ? -1 : 0)));
      b.closest('.stepper').querySelector('output').textContent = state[k];
      rebuild();
    } else if (b.classList.contains('reroll')) {
      honourReroll($('.last').dataset.id, +b.dataset.t, +b.dataset.d);
    }
  });
  $('.explode').addEventListener('change', e => { state.explode = e.target.checked; rebuild(); });
  $('.expr').addEventListener('input', () => { state.sides = 0; state.mod = 0; });   // typed by hand: the keys start over
  $('.expr-row').addEventListener('submit', e => { e.preventDefault(); const v = $('.expr').value; if (v.trim()) doRoll(v); });

  renderLog();
  return { update: coll => { if (coll === 'rolls') renderLog(); } };
}
