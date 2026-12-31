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
import { esc, mdBlock, modal, confirmBox, toast, holdWhileTyping } from '../ui.js';
import { newId } from '../backend.js';
import { privateColl, isPrivateColl, visibleList } from '../store.js';
import { load as loadRules } from '../rules.js';
import { longDate, shortDate } from '../days.js';

export const LINK_KINDS = [['trainer', 'Trainer'], ['pokemon', 'Pokemon'], ['place', 'Place'], ['item', 'Item'], ['npc', 'NPC'], ['day', 'Day']];

/** Every note this person can read, with `coll` set on each. */
export function allNotes(camp) {
  const out = camp.all('notes').map(n => ({ ...n, coll: 'notes' }));
  for (const c of camp.privateColls) out.push(...camp.all(c).filter(d => !d._h && !d._chat && !d._handout).map(n => ({ ...n, coll: c })));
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
  const state = { q: '', tag: '', show: 'all', open: null, editing: false, draft: null };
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
    return `<div class="nt-top"><input type="search" class="q" placeholder="Search notes" value="${esc(state.q)}" aria-label="Search notes"><button class="primary new-note">New note</button></div>
      <div class="chips">${chip('all', `All · ${all.length}`)}${chip('shared', `Shared · ${nShared}`)}${chip('private', `Private · ${all.length - nShared}`)}
        ${tags.map(t => `<button class="chip tag-chip ${state.tag === t ? 'on' : ''}" data-tag="${esc(t)}">#${esc(t)}</button>`).join('')}</div>
      <div class="nt-items">${itemsHtml()}</div>
      <p class="muted small">Shared notes are for the whole group. Private notes are for you alone${camp.isOwner ? ', and you can read every player\'s as the owner' : ' (the campaign owner can read them too)'}.</p>`;
  }
  function itemsHtml() {
    const all = allNotes(camp), list = visible();
    const sel = state.editing ? state.draft?.id : state.open;
    return list.map(n => `<button class="nt-item open-note ${n.id === sel ? 'sel' : ''}" data-id="${esc(n.id)}">
      <span class="nt-row"><strong class="grow">${esc(n.title || 'Untitled')}</strong><span class="small muted">${n.day ? esc(shortDate(n.day)) : ''}</span></span>
      <span class="small nt-snip">${esc(snippet(n.body)) || '<span class="muted">No text.</span>'}</span>
      ${(n.tags || []).length || n.coll !== 'notes' ? `<span class="nt-tags small">${n.coll !== 'notes' ? `<span class="priv">${n.coll === mine ? 'Private' : `Private: ${esc(n.coll.slice(8))}`}</span> ` : ''}${(n.tags || []).map(t => `#${esc(t)}`).join(' ')}</span>` : ''}
    </button>`).join('') || `<p class="muted small">${all.length ? 'No notes match.' : 'No notes yet. Start one with New note.'}</p>`;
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

  function editHtml(n) {
    const isPriv = n.coll !== 'notes';
    return `<form class="form note-form">
      <div class="nt-head"><input name="title" class="g nt-title" maxlength="120" value="${esc(n.title)}" placeholder="Title" required aria-label="Title">
        <fieldset class="seg two vis-seg"><legend class="sr-only">Who can read it</legend>
          <label class="key seg-opt"><input type="radio" name="vis" value="shared" ${!isPriv ? 'checked' : ''}> Shared</label>
          <label class="key seg-opt"><input type="radio" name="vis" value="private" ${isPriv ? 'checked' : ''} ${isPriv && n.coll !== mine ? 'disabled' : ''}> Private</label></fieldset></div>
      <div class="nt-links">
        <span class="lbl">Linked to</span>
        ${(n.links || []).map((l, i) => `<span class="chip">${esc(kindName(l))} · ${esc(linkLabel(l))} <button type="button" class="icon remove-link" data-i="${i}" aria-label="Remove link">×</button></span>`).join('') || '<span class="small muted">Nothing yet</span>'}
        <span class="add-link"><select class="link-kind" aria-label="Link to">${LINK_KINDS.map(([k, l]) => `<option value="${k}" ${state.linkKind === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
          ${linkPicker(state.linkKind || 'trainer')}<button type="button" class="key add-link-btn">+ Link</button></span>
      </div>
      <div class="two-in nt-meta"><input name="tags" value="${esc((n.tags || []).join(', '))}" placeholder="Tags, e.g. plot, gym, rival" aria-label="Tags, separated by commas">
        <input name="day" type="date" value="${esc(n.day || '')}" aria-label="In-game day"></div>
      <div class="nt-write">
        <label class="stack"><span class="lbl">Write · Markdown</span>
          <textarea name="body" placeholder="# Heading&#10;Some **bold** text, a list:&#10;- one&#10;- two">${esc(n.body)}</textarea></label>
        <div class="stack"><span class="lbl">Preview</span><div class="lcd md preview-body">${mdBlock(n.body)}</div></div>
      </div>
      <datalist id="dl-note-items">${itemNames.map(i => `<option value="${esc(i)}">`).join('')}</datalist>
      <div class="nt-foot">
        ${findNote(n.id) && canEdit(n) ? '<button type="button" class="key danger-text delete-note">Delete</button>' : ''}<span class="spacer"></span>
        <button type="button" class="key cancel-edit">Cancel</button><button class="primary">Save</button></div>
    </form>`;
  }
  function linkPicker(kind) {
    const list = targets(kind);
    if (list) return `<select class="link-ref" aria-label="Which">${list.map(([id, name]) => `<option value="${esc(id)}">${esc(name)}</option>`).join('') || '<option value="">(none yet)</option>'}</select>`;
    if (kind === 'day') return `<input class="link-ref" type="date" value="${esc(camp.today())}" aria-label="Day">`;
    if (kind === 'item') return `<input class="link-ref" list="dl-note-items" placeholder="Item name" aria-label="Item">`;
    return `<input class="link-ref" placeholder="NPC name" maxlength="80" aria-label="NPC">`;
  }

  const held = holdWhileTyping(root, () => draw(), { fields: 'textarea, input:not([type=radio]):not([type=checkbox]):not(.q)', catchUp: false });
  // ---------------------------------------------------------------- drawing
  function draw() {
    if (held()) return;
    const a = document.activeElement;   // the search box keeps its focus
    let n = state.open && findNote(state.open);
    if (state.open && !n) state.open = null;
    if (!state.open && !state.editing && !narrow()) { n = visible()[0] || null; state.open = n?.id || null; }
    const main = state.editing && state.draft ? editHtml(state.draft) : n ? viewHtml(n)
      : '<p class="muted">Pick a note, or start one with <strong>New note</strong>.</p>';
    const showing = state.editing || (n && (narrow() ? location.hash.startsWith('#notes/') : true));
    root.innerHTML = `<div class="notes-dash ${showing ? 'has-note' : ''}"><section class="scr nt-list">${listHtml()}</section><section class="scr nt-main">${main}</section></div>`;
    if (a?.classList.contains('q')) { const q = root.querySelector('.q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
  }

  function readForm() {
    const f = root.querySelector('.note-form');
    if (!f) return;
    const d = state.draft;
    d.title = f.title.value; d.body = f.body.value; d.day = f.day.value;
    d.tags = f.tags.value.split(',').map(t => t.trim().replace(/^#/, '')).filter(Boolean);
    d._vis = f.querySelector('[name=vis]:checked')?.value || 'shared';
  }

  async function save() {
    readForm();
    const d = state.draft;
    if (!d.title.trim()) { toast('Give the note a title.', { error: true }); return; }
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
    state.editing = false; state.draft = null; state.open = rec.id;
    history.replaceState(null, '', `#notes/${rec.id}`);
    draw();
  }

  // ---------------------------------------------------------------- events
  root.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.matches('.new-note')) { state.draft = blank(); state.editing = true; history.replaceState(null, '', '#notes/new'); draw(); return; }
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
    if (b.matches('.cancel-edit')) { state.editing = false; state.draft = null; document.activeElement?.blur(); history.replaceState(null, '', state.open ? `#notes/${state.open}` : '#notes'); draw(); return; }
    if (b.matches('.remove-link')) { readForm(); state.draft.links.splice(+b.dataset.i, 1); document.activeElement?.blur(); draw(); return; }
    if (b.matches('.add-link-btn')) {
      readForm();
      const kind = root.querySelector('.link-kind').value;
      const ref = root.querySelector('.link-ref').value.trim();
      if (!ref) { toast('Pick or type what to link to.', { error: true }); return; }
      if (!state.draft.links.some(l => l.kind === kind && l.ref === ref)) {
        const list = targets(kind);
        state.draft.links.push({ kind, ref, label: list ? (list.find(([id]) => id === ref)?.[1] || '') : ref });
      }
      document.activeElement?.blur(); draw(); return;
    }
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
    if (e.target.matches('.link-kind')) {
      state.linkKind = e.target.value;
      e.target.parentElement.querySelector('.link-ref').outerHTML = linkPicker(state.linkKind);
    } else if (e.target.matches('.show')) { state.show = e.target.value; draw(); }
  });
  root.addEventListener('input', e => {
    if (e.target.matches('.q')) { state.q = e.target.value; const box = root.querySelector('.nt-items'); if (box) box.innerHTML = itemsHtml(); }
    else if (e.target.name === 'body') { const pv = root.querySelector('.preview-body'); if (pv) pv.innerHTML = mdBlock(e.target.value); }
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
