// Notes (feature 3): Markdown notes with tags, search and links to a trainer, Pokemon, place, item,
// NPC or calendar day.
//
// #notes                       the list of notes (Calendar → Notes)
// #notes/<id>                  one note open
// #notes/new/<kind>/<ref>      a new note linked to something (kind: day, trainer, pokemon, place)
//
// Shared notes live in `notes`, which every member can read and add to. A private note lives in
// the writer's own private_<email> collection: other players can't read it, and the owner can
// (firestore.rules). Changes to a private note are recorded in that collection, not the shared
// history (store.js).
//
// notes/{id} or private_<email>/{id}
//   { title, body (Markdown), tags [], day (in-game ISO date), links [{kind, ref, label}], by, at }
import { esc, mdBlock, modal, confirmBox, toast, holdWhileTyping, help } from '../ui.js';
import { newId } from '../backend.js';
import { privateColl, isPrivateColl, visibleList } from '../store.js';
import { load as loadRules } from '../rules.js';
import { longDate, shortDate } from '../days.js';

export const LINK_KINDS = [['trainer', 'Trainer'], ['pokemon', 'Pokemon'], ['place', 'Place'], ['item', 'Item'], ['npc', 'NPC'], ['day', 'Day']];
/** Starting points for a new note: a title, a tag and headings to fill in. */
const STARTERS = [
  ['session', 'Session notes', 'session', '## What happened\n\n## Loose ends\n'],
  ['npc', 'Someone we met', 'npc', '## Who they are\n\n## Where we met them\n\n## What they want\n'],
  ['place', 'A place', 'place', '## What\'s here\n\n## Who\'s here\n'],
  ['plan', 'A plan', 'plan', '## The goal\n\n## Steps\n- \n'],
];
const FORMAT_HELP = [['# Heading', 'a heading'], ['**bold**', 'bold'], ['*italic*', 'italic'], ['- item', 'a list'], ['> quote', 'a quote'], ['[text](https://…)', 'a link']];

/** Every note this person can read, with `coll` set on each. */
export function allNotes(camp) {
  const out = camp.all('notes').map(n => ({ ...n, coll: 'notes' }));
  for (const c of camp.privateColls) out.push(...camp.all(c).filter(d => !d._h && !d._chat && !d._handout && !d._alerts).map(n => ({ ...n, coll: c })));
  return out.sort((a, b) => (b.updated || b.at || 0) - (a.updated || a.at || 0));
}
/** Notes that link to a thing (or, for a day, are dated that day). */
export function notesFor(camp, kind, ref) {
  return allNotes(camp).filter(n => (kind === 'day' && n.day === ref) || (n.links || []).some(l => l.kind === kind && l.ref === ref));
}

export function mount(root, ctx, param = '') {
  const camp = ctx.campaign;
  // the list and the open note side by side (Calendar → Notes)
  if (param === '@calendar') param = '';
  const me = camp.me.email;
  const mine = privateColl(me);
  const state = { q: '', tag: '', show: 'all', open: null, editing: false, draft: null, tab: 'write' };
  const narrow = () => matchMedia('(max-width: 899px)').matches;
  const itemNames = [];

  const [p0, p1, p2] = param.split('/');
  if (p0 === 'new') state.draft = blank(p1 && p2 ? { kind: p1, ref: decodeURIComponent(p2) } : null);
  else if (p0) state.open = p0;
  if (state.draft) state.editing = true;

  loadRules(camp).then(data => {
    const setting = camp.record.config?.items || camp.record.config?.dex || 'tasmere';
    for (const e of data.entries) if (e.kind === `item-${setting}`) itemNames.push(e.name);
    if (state.editing) draw();
  }).catch(() => {});

  // ---------------------------------------------------------------- link targets
  function targets(kind) {
    switch (kind) {
      case 'trainer': return camp.all('trainers').map(t => [t.id, t.name]).sort((a, b) => a[1].localeCompare(b[1]));
      case 'pokemon': return camp.all('pokemon').map(p => {
        const t = camp.get('trainers', p.trainerId);
        return [p.id, `${p.nickname ? `${p.nickname} (${p.species})` : p.species}${t ? `, ${t.name}` : ''}`];
      }).sort((a, b) => a[1].localeCompare(b[1]));
      case 'npc': return visibleList(camp, 'npcs')
        .map(n => [n.id, n.name]).sort((a, b) => String(a[1]).localeCompare(String(b[1])));
      case 'place': return visibleList(camp, 'locations')
        .map(l => [l.id, l.name]).sort((a, b) => String(a[1]).localeCompare(String(b[1])));
      default: return null;
    }
  }
  function linkLabel(l) {
    if (l.kind === 'day') return longDate(l.ref);
    const list = targets(l.kind);
    return list?.find(([id]) => id === l.ref)?.[1] || l.label || l.ref;
  }
  function linkHref(l) {
    if (l.kind === 'day') return `#calendar/${l.ref}`;
    if (l.kind === 'trainer') return `#team/${l.ref}`;
    if (l.kind === 'pokemon') { const p = camp.get('pokemon', l.ref); return p ? `#team/${p.trainerId}` : ''; }
    if (l.kind === 'place') return `#region/${l.ref}`;
    if (l.kind === 'item') return `#lookup/${encodeURIComponent(l.ref)}`;
    if (l.kind === 'npc') return targets('npc').some(([id]) => id === l.ref) ? `#story/npc/${l.ref}` : '';   // older notes named NPCs as text
    return '';
  }

  function blank(link) {
    const n = { id: newId(), coll: 'notes', title: '', body: '', tags: [], day: camp.today(), links: [], by: me, owner: me, at: Date.now() };
    if (link?.kind === 'day') n.day = link.ref;
    else if (link) n.links.push({ kind: link.kind, ref: link.ref, label: '' });
    return n;
  }

  // ---------------------------------------------------------------- list
  function visible() {
    const q = state.q.trim().toLowerCase();
    return allNotes(camp).filter(n => {
      if (state.show === 'shared' && n.coll !== 'notes') return false;
      if (state.show === 'private' && n.coll === 'notes') return false;
      if (state.tag && !(n.tags || []).includes(state.tag)) return false;
      if (!q) return true;
      const hay = [n.title, n.body, ...(n.tags || []), ...(n.links || []).map(linkLabel), n.day, longDate(n.day)].join(' \n ').toLowerCase();
      return hay.includes(q);
    });
  }

  function listHtml() {
    const all = allNotes(camp);
    const tags = [...new Set(all.flatMap(n => n.tags || []))].sort();
    const nShared = all.filter(n => n.coll === 'notes').length;
    const chip = (k, label) => `<button class="chip show-chip ${state.show === k ? 'on' : ''}" data-show="${k}">${label}</button>`;
    // the Shared / Private filters only once there's one of each; tags only once there are some
    const both = nShared && nShared < all.length;
    const chips = [both ? chip('all', `All · ${all.length}`) + chip('shared', `Shared · ${nShared}`) + chip('private', `Private · ${all.length - nShared}`) : '',
      ...tags.map(t => `<button class="chip tag-chip ${state.tag === t ? 'on' : ''}" data-tag="${esc(t)}">#${esc(t)}</button>`)].join('');
    if (!both && state.show !== 'all') state.show = 'all';
    return `<div class="nt-top"><input type="search" class="q" placeholder="Search notes" value="${esc(state.q)}" aria-label="Search notes"><button class="primary new-note">New note</button></div>
      ${chips ? `<div class="chips">${chips}</div>` : ''}
      <div class="nt-items">${itemsHtml()}</div>`;
  }
  function itemsHtml() {
    const all = allNotes(camp), list = visible();
    const sel = state.editing ? state.draft?.id : state.open;
    return list.map(n => `<button class="nt-item open-note ${n.id === sel ? 'sel' : ''}" data-id="${esc(n.id)}">
      <span class="nt-row"><strong class="grow">${esc(n.title || 'Untitled')}</strong><span class="small muted">${n.day ? esc(shortDate(n.day)) : ''}</span></span>
      <span class="small nt-snip">${esc(snippet(n.body)) || '<span class="muted">No text.</span>'}</span>
      ${(n.tags || []).length || n.coll !== 'notes' ? `<span class="nt-tags small">${n.coll !== 'notes' ? `<span class="priv">${n.coll === mine ? 'Private' : `Private: ${esc(n.coll.slice(8))}`}</span> ` : ''}${(n.tags || []).map(t => `#${esc(t)}`).join(' ')}</span>` : ''}
    </button>`).join('') || `<p class="muted small">${all.length ? 'No notes match.' : ''}</p>`;
  }
  const snippet = body => String(body || '').replace(/[#>*`_\[\]()-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);

  // ---------------------------------------------------------------- one note
  function findNote(id) { return allNotes(camp).find(n => n.id === id) || null; }
  // `owner` is checked by the Firestore rules; notes from before it have only `by`
  const canEdit = n => camp.isOwner || (n.owner || n.by) === me || (n.coll === mine);

  const visText = n => n.coll === 'notes' ? 'Shared with the party' : n.coll === mine ? (camp.isOwner ? 'Private: only you' : 'Private: you and the owner') : `Private note of ${esc(n.coll.slice(8))}`;
  const kindName = l => (LINK_KINDS.find(k => k[0] === l.kind) || [, l.kind])[1];

  function viewHtml(n) {
    const linkChips = [
      n.day ? `<a class="chip lcd-chip" href="#calendar/${esc(n.day)}">Day · ${esc(shortDate(n.day))}</a>` : '',
      ...(n.links || []).map(l => { const href = linkHref(l); return href ? `<a class="chip" href="${esc(href)}">${esc(kindName(l))} · ${esc(linkLabel(l))}</a>` : `<span class="chip">${esc(kindName(l))} · ${esc(linkLabel(l))}</span>`; }),
    ].filter(Boolean);
    return `<div class="nt-head"><button class="link back phone-only">← Notes</button>
        <h1 class="g grow">${esc(n.title || 'Untitled')}</h1>
        <span class="vis-pill ${n.coll === 'notes' ? 'shared' : 'private'}">${visText(n)}</span>
        ${canEdit(n) ? '<button class="key edit-note">Edit</button>' : ''}</div>
      ${linkChips.length || (n.tags || []).length ? `<div class="nt-links">${linkChips.length ? `<span class="lbl">Linked to</span>${linkChips.join('')}` : ''}<span class="spacer"></span>
        ${(n.tags || []).length ? `<span class="lbl">Tags</span>${n.tags.map(t => `<span class="chip">#${esc(t)}</span>`).join('')}` : ''}</div>` : ''}
      <div class="lcd nt-body md">${mdBlock(n.body) || '<p class="muted">No text.</p>'}</div>
      <div class="nt-foot small"><span class="grow">${esc(String(n.by || '').split('@')[0])} wrote this${n.at ? ` on ${esc(new Date(n.at).toLocaleDateString())}` : ''}</span></div>`;
  }

  /** Who can read a note, for the "?" next to Shared / Private. */
  const visHelp = () => `Shared notes are for the whole group. Private notes are for you alone${camp.isOwner ? ', and as the owner you can read every player\'s' : ' (the campaign owner can read them too)'}.`;

  function editHtml(n) {
    const isPriv = n.coll !== 'notes';
    const tags = n.tags || [];
    const others = [...new Set(allNotes(camp).flatMap(x => x.tags || []))].filter(t => !tags.includes(t)).sort();
    const preview = state.tab === 'preview';
    return `<form class="form note-form">
      <div class="nt-head"><input name="title" class="g nt-title" maxlength="120" value="${esc(n.title)}" placeholder="Title (optional)" aria-label="Title"></div>
      <div class="nt-tabs"><span class="chips"><button type="button" class="chip nt-tab ${preview ? '' : 'on'}" data-tab="write">Write</button><button type="button" class="chip nt-tab ${preview ? 'on' : ''}" data-tab="preview">Preview</button></span>
        <span class="spacer"></span>
        <details class="fmt-help small"><summary>Formatting help</summary><ul class="plain">${FORMAT_HELP.map(([k, v]) => `<li><code>${esc(k)}</code> ${esc(v)}</li>`).join('')}</ul></details></div>
      <textarea name="body" aria-label="The note" ${preview ? 'hidden' : ''} placeholder="Write your note…">${esc(n.body)}</textarea>
      <div class="lcd md preview-body" ${preview ? '' : 'hidden'}>${mdBlock(n.body) || '<p class="muted">Nothing to preview yet.</p>'}</div>
      <div class="nt-meta">
        <span class="day-pick"><button type="button" class="chip lcd-chip pick-day">📅 <span class="day-text">${n.day ? esc(shortDate(n.day)) : 'Add a day'}</span></button>
          <input name="day" type="date" class="day-input" value="${esc(n.day || '')}" aria-label="In-game day" tabindex="-1"></span>
        ${tags.map(t => `<span class="chip">#${esc(t)} <button type="button" class="icon remove-tag" data-t="${esc(t)}" aria-label="Remove the tag ${esc(t)}">×</button></span>`).join('')}
        <input name="tags" class="tag-input" list="dl-note-tags" placeholder="+ tag" aria-label="Add tags, separated by commas" autocomplete="off">
        ${(n.links || []).map((l, i) => `<span class="chip">🔗 ${esc(kindName(l))} · ${esc(linkLabel(l))} <button type="button" class="icon remove-link" data-i="${i}" aria-label="Remove link">×</button></span>`).join('')}
        <button type="button" class="chip add-link-btn">🔗 Link…</button>
      </div>
      <datalist id="dl-note-tags">${others.map(t => `<option value="${esc(t)}">`).join('')}</datalist>
      <span class="spacer-v"></span>
      <div class="nt-foot">
        ${findNote(n.id) && canEdit(n) ? '<button type="button" class="key danger-text delete-note">Delete</button>' : ''}<span class="spacer"></span>
        <fieldset class="seg two vis-seg"><legend class="sr-only">Who can read it</legend>
          <label class="key seg-opt"><input type="radio" name="vis" value="shared" ${!isPriv ? 'checked' : ''}> 🌐 Shared</label>
          <label class="key seg-opt"><input type="radio" name="vis" value="private" ${isPriv ? 'checked' : ''} ${isPriv && n.coll !== mine ? 'disabled' : ''}> 🔒 Private</label></fieldset>${help(visHelp())}
        <button type="button" class="key cancel-edit">Cancel</button><button class="primary">Save</button></div>
    </form>`;
  }

  /** Every trainer, Pokemon, place and NPC to link to, and items once something is typed. */
  function linkDialog() {
    const all = ['trainer', 'pokemon', 'place', 'npc'].flatMap(k => targets(k).map(([id, name]) => ({ kind: k, ref: id, name })));
    const m = modal('Link this note to…', `<div class="form"><input type="search" class="link-q" placeholder="Search trainers, Pokemon, places, NPCs and items" aria-label="Search">
      <div class="link-list"></div></div>`);
    const q = m.el.querySelector('.link-q'), box = m.el.querySelector('.link-list');
    const have = new Set((state.draft.links || []).map(l => `${l.kind}:${l.ref}`));
    const show = () => {
      const s = q.value.trim().toLowerCase();
      let rows = all.filter(r => !have.has(`${r.kind}:${r.ref}`) && (!s || r.name.toLowerCase().includes(s)));
      if (s.length >= 2) rows = rows.concat(itemNames.filter(i => i.toLowerCase().includes(s) && !have.has(`item:${i}`)).slice(0, 20).map(i => ({ kind: 'item', ref: i, name: i })));
      const groups = LINK_KINDS.filter(([k]) => rows.some(r => r.kind === k));
      box.innerHTML = groups.map(([k, label]) => `<div class="lbl">${esc(label)}</div><div class="chips">${rows.filter(r => r.kind === k).slice(0, 40).map(r => `<button type="button" class="chip pick-link" data-k="${r.kind}" data-r="${esc(r.ref)}">${esc(r.name)}</button>`).join('')}</div>`).join('')
        || `<p class="muted small">${s ? 'Nothing matches.' : 'Nothing to link to yet.'}</p>`;
    };
    q.oninput = show;
    box.onclick = e => {
      const b = e.target.closest('.pick-link');
      if (!b) return;
      const row = all.find(x => x.kind === b.dataset.k && x.ref === b.dataset.r) || { kind: b.dataset.k, ref: b.dataset.r, name: b.dataset.r };
      state.draft.links.push({ kind: row.kind, ref: row.ref, label: row.name });
      m.close();
      draw();
    };
    show();
    q.focus();
  }

  /** The first line of the text, as a title for a note without one. */
  const titleFrom = body => (String(body || '').split('\n').map(l => l.replace(/^[#>\-*\s]+/, '').replace(/[*_`[\]]/g, '').trim()).find(Boolean) || '').slice(0, 60);

  function emptyHtml() {
    return `<div class="nt-empty"><h2 class="g">No notes yet</h2>
      <p class="muted">Write up a session, someone you met, a place or a plan. Keep it to yourself or share it with the group.</p>
      <button class="primary big-end new-note">New note</button>
      <div class="lbl">Or start from</div>
      <div class="chips nt-starters">${STARTERS.map(([k, label]) => `<button class="chip starter" data-k="${k}">${esc(label)}</button>`).join('')}</div></div>`;
  }

  const held = holdWhileTyping(root, () => draw(), { fields: 'textarea, input:not([type=radio]):not([type=checkbox]):not(.q)', catchUp: false });
  // ---------------------------------------------------------------- drawing
  function draw() {
    if (held()) return;
    const a = document.activeElement;   // the search box keeps its focus
    let n = state.open && findNote(state.open);
    if (state.open && !n) state.open = null;
    if (!state.open && !state.editing && !narrow()) { n = visible()[0] || null; state.open = n?.id || null; }
    const solo = !allNotes(camp).length;   // no notes yet: one panel, no empty list beside it
    const main = state.editing && state.draft ? editHtml(state.draft) : n ? viewHtml(n)
      : solo ? emptyHtml() : '<p class="muted">Pick a note from the list.</p>';
    const showing = solo || state.editing || (n && (narrow() ? location.hash.startsWith('#notes/') : true));
    root.innerHTML = `<div class="notes-dash ${showing ? 'has-note' : ''} ${solo ? 'solo' : ''}">${solo ? '' : `<section class="scr nt-list">${listHtml()}</section>`}<section class="scr nt-main">${main}</section></div>`;
    if (a?.classList.contains('q')) { const q = root.querySelector('.q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
  }

  function readForm() {
    const f = root.querySelector('.note-form');
    if (!f) return;
    const d = state.draft;
    d.title = f.title.value; d.body = f.body.value; d.day = f.day.value;
    d.tags = [...new Set([...(d.tags || []), ...f.tags.value.split(',').map(t => t.trim().replace(/^#/, '')).filter(Boolean)])];
    d._vis = f.querySelector('[name=vis]:checked')?.value || 'shared';
  }

  async function save() {
    readForm();
    const d = state.draft;
    if (!d.title.trim()) d.title = titleFrom(d.body);
    if (!d.title.trim()) { toast('Write something first.', { error: true }); return; }
    const old = findNote(d.id);
    const wantColl = d._vis === 'private' ? (old && old.coll !== 'notes' ? old.coll : mine) : 'notes';
    const { coll, _vis, ...rec } = d;
    rec.title = rec.title.trim();
    rec.tags = [...new Set(rec.tags)];
    if (!rec.owner) rec.owner = rec.by || me;   // notes from before owners (firestore.rules)
    if (old && old.coll !== wantColl) {
      await camp.put(wantColl, rec, wantColl === 'notes' ? `Shared a note: ${rec.title}` : `Made a note private: ${rec.title}`);
      await camp.del(old.coll, rec.id, `Moved a note: ${rec.title}`);
    } else {
      await camp.put(wantColl, rec, old ? `Note: ${rec.title}` : `New note: ${rec.title}`);
    }
    state.editing = false; state.draft = null; state.open = rec.id; state.tab = 'write';
    document.activeElement?.blur();   // the editor is going: don't hold the redraw for it
    history.replaceState(null, '', `#notes/${rec.id}`);
    draw();
  }

  // ---------------------------------------------------------------- events
  root.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.matches('.new-note, .starter')) {
      state.draft = blank(); state.editing = true; state.tab = 'write';
      const st = STARTERS.find(x => x[0] === b.dataset.k);
      if (st) { state.draft.title = st[0] === 'session' ? `Session: ${shortDate(camp.today())}` : ''; state.draft.tags = [st[2]]; state.draft.body = st[3]; }
      history.replaceState(null, '', '#notes/new'); draw();
      root.querySelector(st && st[0] !== 'session' ? '[name=title]' : '[name=body]')?.focus();
      return;
    }
    if (b.matches('.nt-tab')) {
      state.tab = b.dataset.tab;
      const f = b.form, pv = f.querySelector('.preview-body');
      pv.innerHTML = mdBlock(f.body.value) || '<p class="muted">Nothing to preview yet.</p>';
      f.body.hidden = state.tab === 'preview'; pv.hidden = state.tab !== 'preview';
      f.querySelectorAll('.nt-tab').forEach(x => x.classList.toggle('on', x === b));
      return;
    }
    if (b.matches('.pick-day')) {
      const inp = b.form.day;
      try { inp.showPicker(); } catch { inp.classList.add('shown'); inp.focus(); }
      return;
    }
    if (b.matches('.remove-tag')) { readForm(); state.draft.tags = state.draft.tags.filter(t => t !== b.dataset.t); document.activeElement?.blur(); draw(); return; }
    if (b.matches('.open-note')) {
      if (state.editing && !await confirmBox('Leave the note', 'Stop editing? Changes not saved will be lost.', { yes: 'Leave it' })) return;
      state.editing = false; state.draft = null;
      state.open = b.dataset.id; history.replaceState(null, '', `#notes/${state.open}`); draw();
      if (narrow()) root.querySelector('.nt-main')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    if (b.matches('.show-chip')) { state.show = b.dataset.show; draw(); return; }
    if (b.matches('.back')) { state.open = null; history.replaceState(null, '', '#notes'); draw(); return; }
    if (b.matches('.tag-chip')) { state.tag = state.tag === b.dataset.tag ? '' : b.dataset.tag; draw(); return; }
    if (b.matches('.edit-note')) { const n = findNote(state.open); state.draft = JSON.parse(JSON.stringify(n)); state.editing = true; draw(); return; }
    if (b.matches('.cancel-edit')) { state.editing = false; state.draft = null; state.tab = 'write'; document.activeElement?.blur(); history.replaceState(null, '', state.open ? `#notes/${state.open}` : '#notes'); draw(); return; }
    if (b.matches('.remove-link')) { readForm(); state.draft.links.splice(+b.dataset.i, 1); document.activeElement?.blur(); draw(); return; }
    if (b.matches('.add-link-btn')) { readForm(); linkDialog(); return; }
    if (b.matches('.delete-note')) {
      const n = findNote(state.draft.id);
      if (n && await confirmBox('Delete note', `Delete "${n.title}"? The History screen can bring it back.`, { yes: 'Delete', danger: true })) {
        await camp.del(n.coll, n.id, `Deleted a note: ${n.title}`);
        state.editing = false; state.draft = null; state.open = null;
        history.replaceState(null, '', '#notes'); draw();
      }
    }
  });
  root.addEventListener('change', e => {
    if (e.target.matches('.day-input')) {
      e.target.classList.remove('shown');
      e.target.form.querySelector('.day-text').textContent = e.target.value ? shortDate(e.target.value) : 'Add a day';
    } else if (e.target.matches('.show')) { state.show = e.target.value; draw(); }
  });
  root.addEventListener('input', e => {
    // a tag picked from the suggestions becomes a chip at once
    if (e.target.matches('.tag-input') && (!e.inputType || e.inputType === 'insertReplacementText') && others(e.target)) { addTags(e.target); return; }
    if (e.target.matches('.q')) { state.q = e.target.value; const box = root.querySelector('.nt-items'); if (box) box.innerHTML = itemsHtml(); }
  });
  /** Whether a tag box holds a tag picked from the suggestions (one already used on another note). */
  const others = inp => [...(inp.list?.options || [])].some(o => o.value === inp.value.trim());
  /** Turns what's typed in the tag box into chips, and keeps the box ready for the next one. */
  function addTags(inp) {
    if (!inp.value.trim()) return;
    readForm();
    document.activeElement?.blur(); draw();
    root.querySelector('.tag-input')?.focus();
  }
  root.addEventListener('keydown', e => {
    if (!e.target.matches?.('.tag-input')) return;
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addTags(e.target); }
    else if (e.key === 'Backspace' && !e.target.value && state.draft?.tags?.length) { readForm(); state.draft.tags.pop(); e.target.blur(); draw(); root.querySelector('.tag-input')?.focus(); }
  });
  root.addEventListener('submit', e => { e.preventDefault(); save(); });

  draw();
  return {
    update: coll => {
      if (state.editing) return;
      if (coll === 'notes' || isPrivateColl(coll) || coll === 'trainers' || coll === 'pokemon' || coll === 'locations') draw();
    },
  };
}
