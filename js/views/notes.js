// Notes (feature 3): Markdown notes with tags, search and links to a trainer, Pokemon, place, item,
// NPC or calendar day.
//
// The list of notes is part of the Calendar screen (mounted there with param '@calendar').
// #notes                       goes to the Calendar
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
import { esc, mdBlock, modal, confirmBox, toast } from '../ui.js';
import { newId } from '../backend.js';
import { privateColl, isPrivateColl } from '../store.js';
import { load as loadRules } from '../rules.js';
import { longDate, shortDate } from '../days.js';

export const LINK_KINDS = [['trainer', 'Trainer'], ['pokemon', 'Pokemon'], ['place', 'Place'], ['item', 'Item'], ['npc', 'NPC'], ['day', 'Day']];

/** Every note this person can read, with `coll` set on each. */
export function allNotes(camp) {
  const out = camp.all('notes').map(n => ({ ...n, coll: 'notes' }));
  for (const c of camp.privateColls) out.push(...camp.all(c).filter(d => !d._h).map(n => ({ ...n, coll: c })));
  return out.sort((a, b) => (b.updated || b.at || 0) - (a.updated || a.at || 0));
}
/** Notes that link to a thing (or, for a day, are dated that day). */
export function notesFor(camp, kind, ref) {
  return allNotes(camp).filter(n => (kind === 'day' && n.day === ref) || (n.links || []).some(l => l.kind === kind && l.ref === ref));
}

export function mount(root, ctx, param = '') {
  const camp = ctx.campaign;
  // on the Calendar screen: just the list, and a note opens on its own page
  const embed = param === '@calendar';
  if (embed) param = '';
  else if (!param) { ctx.go('calendar'); return {}; }
  const me = camp.me.email;
  const mine = privateColl(me);
  const state = { q: '', tag: '', show: 'all', open: null, editing: false, draft: null };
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
      case 'npc': return [...camp.all('npcs'), ...(camp.isOwner ? camp.all('gm_npcs') : [])]
        .map(n => [n.id, n.name]).sort((a, b) => String(a[1]).localeCompare(String(b[1])));
      case 'place': return [...camp.all('locations'), ...(camp.isOwner ? camp.all('gm_locations') : [])]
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
    const n = { id: newId(), coll: 'notes', title: '', body: '', tags: [], day: camp.today(), links: [], by: me, at: Date.now() };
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
    const list = visible();
    return `<section class="card">
      <div class="head-row"><h2>Notes</h2><button class="primary new-note">New note</button></div>
      <div class="row wrap filters">
        <input type="search" class="q" placeholder="Search notes" value="${esc(state.q)}" aria-label="Search notes">
        <select class="show" aria-label="Which notes">
          <option value="all" ${state.show === 'all' ? 'selected' : ''}>All notes</option>
          <option value="shared" ${state.show === 'shared' ? 'selected' : ''}>Shared</option>
          <option value="private" ${state.show === 'private' ? 'selected' : ''}>Private</option></select>
      </div>
      ${tags.length ? `<div class="chips">${tags.map(t => `<button class="chip tag-chip ${state.tag === t ? 'on' : ''}" data-tag="${esc(t)}">#${esc(t)}</button>`).join('')}</div>` : ''}
      <p class="muted small">Shared notes are for the whole group. Private notes are for you alone${camp.isOwner ? ', and you can read every player\'s as the owner' : ' (the campaign owner can read them too)'}.</p>
    </section>
    <ul class="plain place-list card note-list">${list.map(n => `<li><button class="row-btn open-note" data-id="${esc(n.id)}">
      <span class="name">${esc(n.title || 'Untitled')}</span>
      ${n.coll !== 'notes' ? `<span class="badge">${n.coll === mine ? 'Private' : `Private: ${esc(n.coll.slice(8))}`}</span>` : ''}
      ${(n.tags || []).map(t => `<span class="badge muted">#${esc(t)}</span>`).join('')}
      <span class="sub muted small">${n.day ? esc(shortDate(n.day)) + ' · ' : ''}${esc(snippet(n.body))}</span></button></li>`).join('')
      || `<li class="muted" style="padding:1rem">${all.length ? 'No notes match.' : 'No notes yet.'}</li>`}</ul>`;
  }
  const snippet = body => String(body || '').replace(/[#>*`_\[\]()-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);

  // ---------------------------------------------------------------- one note
  function findNote(id) { return allNotes(camp).find(n => n.id === id) || null; }
  const canEdit = n => camp.isOwner || n.by === me || (n.coll === mine);

  function viewHtml(n) {
    return `<section class="card note-view">
      <div class="row wrap"><button class="link back">← Calendar</button><span class="spacer"></span>
        ${canEdit(n) ? '<button class="edit-note">Edit</button>' : ''}</div>
      <h1>${esc(n.title || 'Untitled')}</h1>
      <p class="muted small">${n.coll === 'notes' ? 'Shared' : n.coll === mine ? (camp.isOwner ? 'Private (only you)' : 'Private (only you and the campaign owner)') : `Private note of ${esc(n.coll.slice(8))}`}
        · ${esc(n.by)}${n.day ? ` · <a href="#calendar/${esc(n.day)}">${esc(longDate(n.day))}</a>` : ''}</p>
      ${(n.tags || []).length ? `<p>${n.tags.map(t => `<span class="badge muted">#${esc(t)}</span>`).join(' ')}</p>` : ''}
      <div class="md">${mdBlock(n.body) || '<p class="muted">No text.</p>'}</div>
      ${(n.links || []).length ? `<h2>Linked to</h2><ul class="plain links">${n.links.map(l => {
        const href = linkHref(l);
        const kind = (LINK_KINDS.find(k => k[0] === l.kind) || [, l.kind])[1];
        return `<li><span class="muted small">${esc(kind)}</span> ${href ? `<a href="${esc(href)}">${esc(linkLabel(l))}</a>` : esc(linkLabel(l))}</li>`;
      }).join('')}</ul>` : ''}
    </section>`;
  }

  function editHtml(n) {
    const isPriv = n.coll !== 'notes';
    return `<section class="card note-edit"><form class="form note-form">
      <div class="row wrap"><button type="button" class="link cancel-edit">← ${n.title || findNote(n.id) ? 'Back' : 'Calendar'}</button></div>
      <label>Title <input name="title" maxlength="120" value="${esc(n.title)}" required></label>
      <label>Text (Markdown)
        <textarea name="body" rows="12" placeholder="# Heading&#10;Some **bold** text, a list:&#10;- one&#10;- two">${esc(n.body)}</textarea></label>
      <details class="preview"><summary class="small">Preview</summary><div class="md preview-body">${mdBlock(n.body)}</div></details>
      <div class="two">
        <label>Tags, separated by commas <input name="tags" value="${esc((n.tags || []).join(', '))}" placeholder="plot, gym, rival"></label>
        <label>In-game day <input name="day" type="date" value="${esc(n.day || '')}"></label>
      </div>
      <fieldset class="choices inline"><legend>Who can read it</legend>
        <label class="check"><input type="radio" name="vis" value="shared" ${!isPriv ? 'checked' : ''}> Shared with the group</label>
        <label class="check"><input type="radio" name="vis" value="private" ${isPriv ? 'checked' : ''} ${isPriv && n.coll !== mine ? 'disabled' : ''}> Private${camp.isOwner ? '' : ' (you and the owner)'}</label>
      </fieldset>
      <h2>Links</h2>
      <ul class="plain links edit-links">${(n.links || []).map((l, i) => `<li class="row"><span class="muted small">${esc((LINK_KINDS.find(k => k[0] === l.kind) || [, l.kind])[1])}</span>
        <span>${esc(linkLabel(l))}</span><button type="button" class="icon remove-link" data-i="${i}" aria-label="Remove link">×</button></li>`).join('') || '<li class="muted small">No links.</li>'}</ul>
      <div class="row wrap add-link">
        <select class="link-kind" aria-label="Link to">${LINK_KINDS.map(([k, l]) => `<option value="${k}" ${state.linkKind === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
        ${linkPicker(state.linkKind || 'trainer')}
        <button type="button" class="add-link-btn">Add link</button>
      </div>
      <datalist id="dl-note-items">${itemNames.map(i => `<option value="${esc(i)}">`).join('')}</datalist>
      <div class="row end">
        ${findNote(n.id) && canEdit(n) ? '<button type="button" class="danger delete-note">Delete</button><span class="spacer"></span>' : ''}
        <button type="button" class="cancel-edit">Cancel</button><button class="primary">Save</button></div>
    </form></section>`;
  }
  function linkPicker(kind) {
    const list = targets(kind);
    if (list) return `<select class="link-ref" aria-label="Which">${list.map(([id, name]) => `<option value="${esc(id)}">${esc(name)}</option>`).join('') || '<option value="">(none yet)</option>'}</select>`;
    if (kind === 'day') return `<input class="link-ref" type="date" value="${esc(camp.today())}" aria-label="Day">`;
    if (kind === 'item') return `<input class="link-ref" list="dl-note-items" placeholder="Item name" aria-label="Item">`;
    return `<input class="link-ref" placeholder="NPC name" maxlength="80" aria-label="NPC">`;
  }

  // ---------------------------------------------------------------- drawing
  function draw() {
    const a = document.activeElement;
    if (a && root.contains(a) && a.matches('textarea, input:not([type=radio]):not([type=checkbox]):not(.q)')) return;
    if (state.editing && state.draft) { root.innerHTML = editHtml(state.draft); return; }
    const n = state.open && findNote(state.open);
    if (state.open && !n) state.open = null;
    root.innerHTML = n ? viewHtml(n) : listHtml();
    if (!n && a?.classList.contains('q')) { const q = root.querySelector('.q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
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
    if (embed && b.matches('.new-note')) { ctx.go('notes/new'); return; }
    if (embed && b.matches('.open-note')) { ctx.go(`notes/${b.dataset.id}`); return; }
    if (b.matches('.new-note')) { state.draft = blank(); state.editing = true; draw(); return; }
    if (b.matches('.open-note')) { state.open = b.dataset.id; history.replaceState(null, '', `#notes/${state.open}`); draw(); return; }
    if (b.matches('.back')) { ctx.go('calendar'); return; }
    if (b.matches('.tag-chip')) { state.tag = state.tag === b.dataset.tag ? '' : b.dataset.tag; draw(); return; }
    if (b.matches('.edit-note')) { const n = findNote(state.open); state.draft = JSON.parse(JSON.stringify(n)); state.editing = true; draw(); return; }
    if (b.matches('.cancel-edit')) { state.editing = false; state.draft = null; document.activeElement?.blur(); if (!embed && !state.open) { ctx.go('calendar'); return; } draw(); return; }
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
        ctx.go('calendar');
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
    if (e.target.matches('.q')) { state.q = e.target.value; root.innerHTML = listHtml(); const q = root.querySelector('.q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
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
