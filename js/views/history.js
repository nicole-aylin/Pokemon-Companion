// Activity history and undo (feature 39). Every change made through the store is listed here.
// Players can undo their own changes; the owner can undo anyone's. An undo is itself a new entry.
import { esc, when, toast, confirmBox } from '../ui.js';
import { describe } from '../store.js';

// What each filter chip covers, and the colour along the left of its rows
const KINDS = [
  ['pokemon', 'Pokemon', '#c8102e', c => /^(pokemon|eggs|breeding)$/.test(c)],
  ['bag', 'Bag and money', '#f3c623', c => /^(ledger|marts|stock|gm_stock|trades)$/.test(c)],
  ['battle', 'Battles', '#3a9be0', c => /^(battles|gm_battles|encounters|gm_encounters|contests)/.test(c)],
  ['world', 'World', '#3fae49', c => !/^(pokemon|eggs|breeding|ledger|marts|stock|gm_stock|trades|battles|gm_battles|encounters|gm_encounters|contests|trainers)$/.test(c)],
];
const kindOf = e => (e.undoOf ? ['undo', 'Undos', '#23262d'] : KINDS.find(k => k[3](e.coll)) || ['trainer', 'Trainers', '#8a5ad0']);

export function mount(root, ctx) {
  const camp = ctx.campaign;
  const me = camp.me.email;
  const state = { who: 'all', kind: 'all', coll: 'all', day: '' };

  // as P-History: filter chips, then one row per change
  root.innerHTML = `<section class="scr hist">
      <div class="hist-filters">
        <span class="chips who-chips"></span><span class="hist-sep"></span><span class="chips kind-chips"></span>
        <span class="spacer"></span>
        <select class="coll" aria-label="What changed"></select>
        <label class="hist-day"><span class="lbl">Day</span><input type="date" class="day" aria-label="In-game day" title="Only changes made on this in-game day"></label>
      </div>
      <div class="hist-row hist-headrow lbl"><span>Time</span><span>Who</span><span>What changed</span><span class="r">Undo</span></div>
      <ol class="plain entries"></ol>
      <p class="small muted">Players can undo their own changes; the owner can undo anyone's. An undo is a new entry, so nothing is lost. Rolls are in the roll log and can't be undone.</p>
    </section>`;
  const $ = s => root.querySelector(s);
  const short = email => (email === camp.record.ownerEmail ? 'GM' : String(email || '').split('@')[0]);

  function options() {
    const all = camp.historyEntries();
    const colls = [...new Set(all.map(e => e.coll))].sort();
    const chip = (cls, k, l) => `<button class="chip ${cls} ${state[cls === 'who-c' ? 'who' : 'kind'] === k ? 'on' : ''}" data-k="${esc(k)}">${esc(l)}</button>`;
    $('.who-chips').innerHTML = chip('who-c', 'all', 'Everyone') + chip('who-c', me, 'Mine');
    $('.kind-chips').innerHTML = chip('kind-c', 'all', 'Everything') + [...KINDS.map(k => [k[0], k[1]]), ['trainer', 'Trainers'], ['undo', 'Undos']].map(([k, l]) => chip('kind-c', k, l)).join('');
    $('.coll').innerHTML = `<option value="all">Any collection</option>` + colls.map(c => `<option ${state.coll === c ? 'selected' : ''}>${esc(c)}</option>`).join('');
  }

  const clock = at => {
    const d = new Date(at), today = new Date().toDateString() === d.toDateString();
    return today ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
  };

  function render() {
    options();
    const entries = camp.historyEntries();
    const undone = new Set(entries.filter(e => e.undoOf).map(e => e.undoOf));
    const list = entries
      .filter(e => (state.who === 'all' || e.by === state.who) && (state.kind === 'all' || kindOf(e)[0] === state.kind)
        && (state.coll === 'all' || e.coll === state.coll) && (!state.day || e.gameDate === state.day))
      .slice(0, 300);
    $('.entries').innerHTML = list.map(e => {
      const [, , edge] = kindOf(e);
      const isUndone = undone.has(e.id);
      const diff = changes(e);
      return `<li class="hist-row entry ${isUndone ? 'undone' : ''}" style="border-left-color:${edge}">
        <span class="small muted" title="${esc(when(e.at))}">${esc(clock(e.at))}</span>
        <strong class="small" title="${esc(e.by)}">${esc(short(e.by))}</strong>
        <span class="hist-what"><span class="small">${esc(e.label || describe(e))}</span>
          ${e.coll.startsWith('gm_') ? ' <span class="st-pill gm">GM only</span>' : ''}${e.coll.startsWith('private_') ? ' <span class="st-pill">Private</span>' : ''}
          ${diff ? `<details class="small"><summary class="muted">${esc(e.coll.startsWith('private_') ? 'private note' : e.coll)}${e.gameDate ? ` · in game ${esc(e.gameDate)}` : ''}</summary>${diff}</details>` : ''}</span>
        <span class="r">${camp.canUndo(e) && !isUndone ? `<button class="key small-key undo" data-id="${esc(e.id)}">Undo</button>` : `<span class="small muted">${isUndone ? 'Undone' : e.undoOf ? 'An undo' : ''}</span>`}</span>
      </li>`;
    }).join('') || '<li class="muted">No changes match.</li>';
  }

  function changes(e) {
    const b = e.before || {}, a = e.after || {};
    const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])].filter(k => !['id', 'updated'].includes(k));
    const diff = keys.filter(k => JSON.stringify(b[k]) !== JSON.stringify(a[k])).slice(0, 6);
    if (!diff.length) return '';
    const show = v => v === undefined ? '—' : esc(typeof v === 'object' ? JSON.stringify(v).slice(0, 80) : String(v).slice(0, 80));
    return `<ul class="plain diff small">${diff.map(k => `<li><span class="k">${esc(k)}</span> ${show(b[k])} → ${show(a[k])}</li>`).join('')}</ul>`;
  }

  root.addEventListener('click', async ev => {
    const b = ev.target.closest('.undo');
    if (!b) return;
    const entry = camp.historyEntries().find(x => x.id === b.dataset.id);
    try {
      let res = await camp.undo(entry);
      if (res === 'conflict') {
        const ok = await confirmBox('Changed since', 'This was changed again after this entry. Undoing it will overwrite the newer change too. Go ahead?', { yes: 'Undo anyway', danger: true });
        if (!ok) return;
        res = await camp.undo(entry, { force: true });
      }
      toast(res === 'nothing' ? 'Nothing to undo: it is already as it was before.' : 'Undone.');
    } catch (err) { toast(err.message, { error: true }); }
  });
  root.addEventListener('click', ev => {
    const b = ev.target.closest('.who-c, .kind-c');
    if (!b) return;
    state[b.classList.contains('who-c') ? 'who' : 'kind'] = b.dataset.k; render();
  });
  $('.coll').addEventListener('change', e => { state.coll = e.target.value; render(); });
  $('.day').addEventListener('change', e => { state.day = e.target.value; render(); });

  render();
  return { update: coll => { if (coll === 'history' || coll === 'gm_history' || coll.startsWith('private_')) render(); } };
}
