// Activity history and undo (feature 39). Every change made through the store is listed here.
// Players can undo their own changes; the owner can undo anyone's. An undo is itself a new entry.
import { esc, when, toast, confirmBox } from '../ui.js';
import { describe } from '../store.js';

export function mount(root, ctx) {
  const camp = ctx.campaign;
  const state = { who: 'all', coll: 'all', day: '' };

  root.innerHTML = `
    <section class="card">
      <header class="row wrap"><h1>History</h1><span class="spacer"></span>
        <select class="who" aria-label="Whose changes"></select>
        <select class="coll" aria-label="What changed"></select>
        <input type="date" class="day" aria-label="In-game day" title="Only changes made on this in-game day" style="width:auto">
      </header>
      <p class="muted small">Every change to this campaign, newest first. Undo puts back what was there before, and is recorded here too. Rolls are in the roll log and can't be undone.</p>
      <ol class="plain entries"></ol>
    </section>`;
  const $ = s => root.querySelector(s);

  function options() {
    const all = camp.historyEntries();
    const people = [...new Set(all.map(e => e.by))].sort();
    const colls = [...new Set(all.map(e => e.coll))].sort();
    $('.who').innerHTML = `<option value="all">Everyone</option>` + people.map(p => `<option ${state.who === p ? 'selected' : ''}>${esc(p)}</option>`).join('');
    $('.coll').innerHTML = `<option value="all">Everything</option>` + colls.map(c => `<option ${state.coll === c ? 'selected' : ''}>${esc(c)}</option>`).join('');
  }

  function render() {
    options();
    const entries = camp.historyEntries();
    const undone = new Set(entries.filter(e => e.undoOf).map(e => e.undoOf));
    const list = entries
      .filter(e => (state.who === 'all' || e.by === state.who) && (state.coll === 'all' || e.coll === state.coll) && (!state.day || e.gameDate === state.day))
      .slice(0, 300);
    $('.entries').innerHTML = list.map(e => `
      <li class="entry ${undone.has(e.id) ? 'undone' : ''}">
        <div><strong>${esc(e.label || describe(e))}</strong> <span class="muted small">${esc(e.coll.startsWith('private_') ? 'private note' : e.coll)}</span>${e.coll.startsWith('gm_') ? ' <span class="badge">GM only</span>' : ''}${e.coll.startsWith('private_') ? ' <span class="badge">Private</span>' : ''}${e.bulk ? ` <span class="badge muted">${e.bulk} records</span>` : ''}</div>
        <div class="muted small">${esc(e.by)} · ${esc(when(e.at))}${e.gameDate ? ` · in game ${esc(e.gameDate)}` : ''}${undone.has(e.id) ? ' · undone' : ''}</div>
        ${changes(e)}
        ${camp.canUndo(e) && !undone.has(e.id) ? `<button class="undo" data-id="${esc(e.id)}">Undo</button>` : ''}
      </li>`).join('') || '<li class="muted">No changes yet.</li>';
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
  $('.who').addEventListener('change', e => { state.who = e.target.value; render(); });
  $('.coll').addEventListener('change', e => { state.coll = e.target.value; render(); });
  $('.day').addEventListener('change', e => { state.day = e.target.value; render(); });

  render();
  return { update: coll => { if (coll === 'history' || coll === 'gm_history' || coll.startsWith('private_')) render(); } };
}
