// Story: quest and plot threads (feature 15), NPCs and factions with their attitude to each player
// character (feature 16), and faction countdowns (feature 30). The records are in story.js.
//
// #story                      the lists (tabs: threads, people, factions; the Rumors tab opens #rumors)
// #story/threads|people|factions
// #story/thread/<id|new>      a thread
// #story/npc/<id|new>         an NPC or faction (#story/npc/new/faction for a new faction)
// #story/countdown/<id|new>   a countdown (#story/countdown/new/<faction id>)
//
// Hidden records (villain plans, unmet NPCs, unrevealed countdowns) are the owner's alone, in the
// gm_ collections. Revealing one moves it to the shared collection. An NPC's GM-only notes (the real
// basis, hooks) are in gm_notes/{npc id} (people.js).
import { esc, opt, md, mdBlock, modal, confirmBox, toast, attempt } from '../ui.js';
import { newId, uploadsOn, uploadFile, deleteFile, firebaseEnabled } from '../backend.js';
import { avatar, checkSprite, asDataUrl, npcSpritePath, UPLOAD_RULE } from '../sprites.js';
import { roll } from '../dice.js';
import { shortDate, addDays } from '../days.js';
import * as S from '../story.js';
import * as P from '../people.js';
import { visibleList } from '../store.js';

const TABS = [['threads', 'Threads'], ['people', 'People'], ['factions', 'Factions'], ['rumors', 'Rumors'], ['npcgen', 'Random NPC']];
const STEP_DICE = [20, 12, 10, 8, 6];
const LOG_KINDS = [['forward', 'Moved forward'], ['back', 'Set back'], ['note', 'Note']];

export function mount(root, ctx, param = '') {
  const camp = ctx.campaign;
  const owner = camp.isOwner;
  const [p0, p1, p2] = param.split('/');
  const state = {
    tab: TABS.some(t => t[0] === p0) && !['rumors', 'npcgen'].includes(p0) ? p0 : 'threads',
    page: ['thread', 'npc', 'countdown'].includes(p0) ? p0 : null,
    id: p1 || null, extra: p2 || '',
    q: '', showDone: false, showHidden: true, editing: false, report: null,
    town: '', roleKind: '', faction: '',
  };
  if (state.id === 'new') state.editing = true;

  const $ = s => root.querySelector(s);
  const trainers = () => camp.all('trainers').sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const places = () => visibleList(camp, 'locations')
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const placeName = id => places().find(p => p.id === id)?.name || '';
  const npcs = () => S.listOf(camp, 'npcs').filter(n => !state.showHidden ? !n._hidden : true);
  const npcName = id => S.find(camp, 'npcs', id)?.doc.name || '';
  const factions = () => S.listOf(camp, 'npcs').filter(n => n.kind === 'faction').sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const hiddenBadge = h => (h ? ' <span class="badge warn">🔒 Hidden</span>' : '');
  // A countdown whose faction is hidden stays hidden too: players see a countdown only once its
  // faction is revealed (and then only the countdowns the GM reveals). For a player a hidden
  // faction can't be found at all, so a countdown that names one is left out.
  const factionHidden = factionId => !!factionId && !!S.find(camp, 'npcs', factionId)?.hidden;
  const playerSeesCd = cd => !cd.factionId || !!S.find(camp, 'npcs', cd.factionId);
  const go = hash => { location.hash = hash; };
  const run = attempt;

  // ================================================================ lists
  // all three lists side by side (as P-Story); on a phone the chips pick one
  function listPage() {
    const tabs = `<div class="chips st-tabs" role="tablist">${TABS.map(([k, l]) => `<button class="chip tab ${state.tab === k ? 'on' : ''}" data-tab="${k}" role="tab" aria-selected="${state.tab === k}">${l}</button>`).join('')}</div>`;
    const sel = (cls, label, list, cur) => `<select class="${cls}" aria-label="${label}"><option value="">${label}: all</option>${list.map(([v, l]) => opt(v, l, v === cur)).join('')}</select>`;
    const all = npcs().filter(n => n.kind !== 'faction');
    const towns = [...new Set(all.map(n => n.place).filter(Boolean))].map(id => [id, placeName(id) || '?']).sort((a, b) => a[1].localeCompare(b[1]));
    const peopleFilters = sel('f-town', 'Town', towns, state.town) + sel('f-role', 'Role', P.ROLE_KINDS, state.roleKind)
      + sel('f-faction', 'Faction', factions().filter(f => state.showHidden || !f._hidden).map(f => [f.id, f.name]), state.faction);
    const nOpen = S.listOf(camp, 'threads').filter(t => (state.showHidden || !t._hidden) && S.isOpen(t)).length;
    return `<div class="st-bar">${tabs}
        <input type="search" class="q" placeholder="Search the story" value="${esc(state.q)}" aria-label="Search">
        <label class="check small"><input type="checkbox" class="show-done" ${state.showDone ? 'checked' : ''}> Finished threads</label>
        ${owner ? `<label class="check small"><input type="checkbox" class="show-hidden" ${state.showHidden ? 'checked' : ''}> Hidden too</label>` : ''}
        <span class="spacer"></span>
        <a class="key rm-link" href="#rumors">Rumors</a><a class="key rm-link" href="#npcgen">Random NPC</a>
        ${owner ? '<button class="key import-story">Import NPCs and rumors…</button>' : ''}</div>
      <div class="story-dash" data-tab="${esc(state.tab)}">
        <section class="scr st-col st-threads"><div class="st-head"><span class="lbl grow">Threads · ${nOpen} open</span><a class="key small-key" href="#story/thread/new">+ Thread</a></div>${threadsList()}</section>
        <section class="scr st-col st-people"><div class="st-head"><span class="lbl grow">People</span>${owner ? '<a class="key small-key" href="#story/npc/new">+ NPC</a>' : ''}</div>
          <div class="st-filters">${peopleFilters}</div>${peopleList()}</section>
        <section class="scr st-col st-factions"><div class="st-head"><span class="lbl grow">Factions and countdowns</span>${owner ? '<a class="key small-key" href="#story/npc/new/faction">+ Faction</a>' : ''}</div>${factionsList()}</section>
      </div>`;
  }
  const matches = (...parts) => !state.q.trim() || parts.join(' \n ').toLowerCase().includes(state.q.trim().toLowerCase());

  function threadsList() {
    const list = S.listOf(camp, 'threads')
      .filter(t => (state.showHidden || !t._hidden) && (state.showDone || ['open', 'paused'].includes(t.status || 'open')))
      .filter(t => matches(t.title, t.notes, S.threadKind(t.kind), ...(t.npcs || []).map(npcName), ...(t.places || []).map(placeName)))
      .sort((a, b) => (S.isOpen(b) - S.isOpen(a)) || (b.updated || 0) - (a.updated || 0));
    return `<div class="st-cards">${list.map(t => {
      const log = t.log || [], last = log.at(-1);
      const links = [...(t.npcs || []).map(npcName), ...(t.places || []).map(placeName)].filter(Boolean);
      const steps = Math.min(log.length, 8);
      return `<a class="st-card ${t.kind === 'villain' ? 'villain' : ''}" href="#story/thread/${esc(t.id)}">
        <span class="st-row"><strong class="grow">${esc(t.title || 'Untitled thread')}</strong>
          <span class="st-pill">${esc(t.status && t.status !== 'open' ? S.threadStatus(t.status) : S.threadKind(t.kind))}</span>${t._hidden ? '<span class="st-pill gm">🔒 Hidden</span>' : ''}</span>
        ${last ? `<span class="small">${esc(shortDate(last.gameDate))}: ${esc(logText(last))}</span>` : t.notes ? `<span class="small muted">${esc(String(t.notes).slice(0, 110))}</span>` : ''}
        ${links.length ? `<span class="small muted">${esc(links.join(', '))}</span>` : ''}
        ${log.length ? `<span class="st-steps" title="${log.length} step${log.length > 1 ? 's' : ''} so far">${'<i class="on"></i>'.repeat(steps)}${log.length > 8 ? `<b>+${log.length - 8}</b>` : ''}</span>` : ''}
      </a>`;
    }).join('') || `<p class="muted small">No threads${state.showDone ? '' : ' open'}.</p>`}</div>`;
  }

  function attitudeBadges(n) {
    return trainers().filter(t => n.attitudes?.[t.id]).map(t => `<span class="att-pill ${S.reactionTone(n.attitudes[t.id])}" title="${esc(t.name)}: ${esc(S.reactionName(n.attitudes[t.id]))}">${esc(t.name)}: ${esc(S.reactionName(n.attitudes[t.id]))}</span>`).join('');
  }
  /** An NPC's icon: their uploaded sprite, else the first letter of their nickname or name. */
  const npcFace = (n, cls = '') => avatar({ label: P.npcInitial(n.name), bg: tintOf(n.id), cls, upload: n.sprite });
  const MONO_TINTS = ['#c8102e', '#3a9be0', '#2e9a5a', '#8a5ad0', '#d9822b', '#4a5560'];
  const tintOf = id => MONO_TINTS[[...String(id)].reduce((a, c) => a + c.charCodeAt(0), 0) % MONO_TINTS.length];

  function peopleList() {
    const list = npcs().filter(n => n.kind !== 'faction')
      .filter(n => (!state.town || n.place === state.town) && (!state.roleKind || (n.roleKind || 'other') === state.roleKind) && (!state.faction || n.faction === state.faction))
      .filter(n => matches(n.name, n.role, n.notes, n.foundAt, n.pokemon, npcName(n.faction), placeName(n.place)))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const filtered = state.town || state.roleKind || state.faction || state.q.trim();
    return `<div class="st-cards">${list.map(n => `<a class="st-card st-npc" href="#story/npc/${esc(n.id)}">
      ${npcFace(n)}
      <span class="st-npc-main"><span class="st-row"><strong class="grow">${esc(n.name || 'Unnamed')}</strong>${n._hidden ? '<span class="st-pill gm">🔒</span>' : ''}</span>
        <span class="small muted">${esc([n.role || (n.roleKind ? P.roleKindName(n.roleKind) : ''), n.faction ? npcName(n.faction) : '', placeName(n.place)].filter(Boolean).join(' · '))}</span>
        ${attitudeBadges(n) ? `<span class="att-row">${attitudeBadges(n)}</span>` : ''}</span></a>`).join('')
      || `<p class="muted small">${filtered ? 'No NPCs match.' : (owner ? 'No NPCs yet. Add the ones you meet, roll a <a href="#npcgen">random NPC</a>, or import the Tasmere NPCs. Every new NPC starts hidden from players.' : 'No NPCs revealed yet. The GM reveals people as you meet them.')}</p>`}</div>`;
  }

  function dueBanner() {
    if (!owner) return '';
    const through = addDays(camp.today(), -1);
    const owe = S.owed(camp, through);
    const q = camp.get('meta', S.QUEUE)?.requests || [];
    if (!owe.length && !q.length) return '';
    const n = owe.reduce((s, x) => s + x.days.length, 0);
    return `<section class="egg-note small"><p>${n ? `${n} faction roll${n > 1 ? 's are' : ' is'} due for days ended on another device (${owe.map(x => `${esc(x.cd.name)}: ${x.days.length}`).join(', ')}).` : ''}
      ${q.length ? ` The oracle asked for the villain team to move ${q.length} time${q.length > 1 ? 's' : ''}.` : ''}</p>
      <div class="row end"><button class="primary roll-due">Roll them</button></div></section>`;
  }

  function countdownRow(cd) {
    // the die shrinks toward d4 as the faction gets closer to its goal
    const from = Math.max(+cd.startDie || +cd.die || 4, +cd.die || 4);
    const dice = S.FACTION_DICE.filter(d => d <= from);
    const done = cd.status === 'done';
    const at = done ? dice.length : dice.length - dice.indexOf(+cd.die);
    const segs = dice.map((d, i) => `<i class="${i < at - (done ? 0 : 1) ? 'on' : i === at - 1 && !done ? 'now' : ''}" title="d${d}"></i>`).join('');
    const state_ = done ? 'Done' : cd.status === 'waiting' ? 'Waiting' : `d${cd.die}`;
    return `<a class="st-cd ${done ? 'done' : ''}" href="#story/countdown/${esc(cd.id)}">
      <span class="st-row"><strong class="grow">${esc(cd.name || 'Countdown')}</strong><span class="st-pill ${done ? '' : 'die'}">${state_}</span>${cd._hidden ? '<span class="st-pill gm">🔒</span>' : ''}</span>
      <span class="cd-segs">${segs}</span>
      <span class="small muted">${esc(cd.goal || '')}${cd.goal ? ' · ' : ''}${esc(S.scaleName(cd.scale))}</span></a>`;
  }

  function factionsList() {
    const cds = S.countdowns(camp).filter(c => (state.showHidden || !c._hidden) && (owner || playerSeesCd(c)));
    const list = factions().filter(f => state.showHidden || !f._hidden).filter(f => matches(f.name, f.role, f.notes));
    const loose = cds.filter(c => !list.some(f => f.id === c.factionId) && (!c.factionId || !S.find(camp, 'npcs', c.factionId)));
    return dueBanner() + `<div class="st-cards">` + list.map(f => `<div class="st-faction">
      <div class="st-row"><a class="grow" href="#story/npc/${esc(f.id)}"><strong>${esc(f.name || 'Unnamed faction')}</strong></a>${f.villain ? '<span class="st-pill villain">Villain team</span>' : ''}${f._hidden ? '<span class="st-pill gm">🔒</span>' : ''}</div>
      ${f.role ? `<span class="small muted">${esc(f.role)}</span>` : ''}
      ${attitudeBadges(f) ? `<span class="att-row">${attitudeBadges(f)}</span>` : ''}
      ${cds.filter(c => c.factionId === f.id).map(countdownRow).join('') || `<span class="muted small">${owner ? 'No countdowns.' : 'No countdowns revealed.'}</span>`}
      ${owner ? `<a class="key small-key dashed" href="#story/countdown/new/${esc(f.id)}">+ Countdown</a>` : ''}</div>`).join('')
      + (loose.length ? `<div class="st-faction"><strong>Other countdowns</strong>${loose.map(countdownRow).join('')}</div>` : '')
      + (!list.length && !loose.length ? `<p class="muted small">${owner ? 'No factions yet. A faction has an attitude to each player character, and countdowns (Rules/09) for its goals.' : 'No factions revealed yet.'}</p>` : '')
      + `</div><div class="egg-note small">${owner ? '<strong>GM only:</strong> your device rolls each active countdown at day end, on its time scale. Factions and their countdowns stay hidden from players until you reveal them: a countdown can only be revealed once its faction is.' : 'Factions and their countdowns are secret until the GM reveals them.'}</div>`;
  }

  // ================================================================ thread page
  function logText(e) {
    const k = LOG_KINDS.find(x => x[0] === e.kind);
    return `${k ? `${k[1]}${e.text ? ': ' : ''}` : ''}${e.text || ''}`;
  }

  function linkPicker(name, list, selected) {
    return `<div class="chips">${selected.map(id => `<span class="badge muted">${esc(list.find(x => x[0] === id)?.[1] || '?')} <button type="button" class="icon unlink" data-k="${name}" data-id="${esc(id)}" aria-label="Remove">×</button></span>`).join('')}
      <select class="add-link" data-k="${name}" aria-label="Add"><option value="">Add…</option>${list.filter(x => !selected.includes(x[0])).map(([v, l]) => opt(v, l)).join('')}</select></div>`;
  }

  function threadPage() {
    const f = state.id === 'new' ? null : S.find(camp, 'threads', state.id);
    if (state.id !== 'new' && !f) return missing('That thread');
    const t = (state.editing && state.draft) || f?.doc || state.draft || (state.draft = S.blankThread(camp));
    const npcList = S.listOf(camp, 'npcs').map(n => [n.id, n.name + (n._hidden ? ' (hidden)' : '')]);
    const placeList = places().map(p => [p.id, p.name + (p._hidden ? ' (hidden)' : '')]);
    const form = `<form class="form thread-form">
      <label>Title <input name="title" value="${esc(t.title)}" required maxlength="120"></label>
      <div class="two"><label>Kind <select name="kind">${S.THREAD_KINDS.map(([k, l]) => opt(k, l, k === t.kind)).join('')}</select></label>
        <label>Status <select name="status">${S.THREAD_STATUS.map(([k, l]) => opt(k, l, k === (t.status || 'open'))).join('')}</select></label></div>
      <label>NPCs and factions</label>${linkPicker('npcs', npcList, t.npcs || [])}
      <label>Places</label>${linkPicker('places', placeList, t.places || [])}
      <label>Notes <textarea name="notes" rows="5">${esc(t.notes)}</textarea></label>
      ${!f && owner ? `<label class="check"><input type="checkbox" name="hidden" ${t.kind === 'villain' ? 'checked' : ''}> Hidden from players</label>` : ''}
      <div class="row end">${f ? '<button type="button" class="cancel-edit">Cancel</button>' : '<a class="button-like" href="#story/threads">Cancel</a>'}<button class="primary">Save</button></div></form>`;
    if (state.editing || !f) return `<section class="card"><header class="row wrap"><a href="#story/threads" class="back-link">← Story</a><h1>${f ? 'Edit thread' : 'New thread'}</h1></header>${form}</section>`;
    const log = [...(t.log || [])].reverse();
    return `<section class="card" data-coll="${esc(f.coll)}">
      <header class="row wrap"><a href="#story/threads" class="back-link">← Story</a><h1>${esc(t.title || 'Untitled thread')}</h1>
        <span class="badge muted">${esc(S.threadKind(t.kind))}</span><span class="badge">${esc(S.threadStatus(t.status))}</span>${hiddenBadge(f.hidden)}</header>
      ${f.hidden ? '<p class="note warn-note">🔒 Hidden from players. Reveal it when they learn of it.</p>' : ''}
      <dl class="fields">
        ${(t.npcs || []).length ? `<dt>Who</dt><dd>${t.npcs.map(id => `<a href="#story/npc/${esc(id)}">${esc(npcName(id) || '?')}</a>`).join(', ')}</dd>` : ''}
        ${(t.places || []).length ? `<dt>Where</dt><dd>${t.places.map(id => `<a href="#region/${esc(id)}">${esc(placeName(id) || '?')}</a>`).join(', ')}</dd>` : ''}
        ${t.countdownId ? `<dt>From</dt><dd><a href="#story/countdown/${esc(t.countdownId)}">${esc(S.find(camp, 'countdowns', t.countdownId)?.doc.name || 'a countdown')}</a></dd>` : ''}
        ${t.created ? `<dt>Started</dt><dd>${esc(shortDate(t.created))}</dd>` : ''}
      </dl>
      ${t.notes ? `<div class="md">${mdBlock(t.notes)}</div>` : ''}
      <div class="row wrap end"><button class="edit">Edit</button>${owner ? `<button class="toggle-hidden">${f.hidden ? 'Reveal to players' : 'Hide from players'}</button>` : ''}<button class="danger del">Delete</button></div>
    </section>
    <section class="card"><h2>What moved it</h2>
      <form class="row wrap log-form"><select name="kind" aria-label="What happened">${LOG_KINDS.map(([k, l]) => opt(k, l)).join('')}</select>
        <input name="text" placeholder="What happened" aria-label="What happened" maxlength="300" style="flex:3"><button class="primary">Add</button></form>
      <ol class="plain entries">${log.map(e => `<li><span class="badge ${e.kind === 'forward' ? 'safe' : e.kind === 'back' ? 'unsafe' : 'muted'}">${esc(LOG_KINDS.find(x => x[0] === e.kind)?.[1] || (e.kind === 'status' ? 'Status' : e.kind))}</span>
        ${esc(e.text || '')} <span class="muted small">${esc(shortDate(e.gameDate))} · ${esc(e.by)}</span></li>`).join('') || '<li class="muted">Nothing yet.</li>'}</ol></section>`;
  }

  async function saveThread(form) {
    const fd = new FormData(form);
    const f = state.id === 'new' ? null : S.find(camp, 'threads', state.id);
    const t = f ? f.doc : state.draft;
    const before = f ? f.doc.status : null;
    if (f && state.draft) Object.assign(t, { npcs: state.draft.npcs || [], places: state.draft.places || [] });
    Object.assign(t, { title: fd.get('title').trim(), kind: fd.get('kind'), status: fd.get('status'), notes: fd.get('notes') });
    if (f && before !== t.status) t.log = [...(t.log || []), S.logEntry(camp, { kind: 'status', text: S.threadStatus(t.status) })];
    if (!f) { t.id = t.id || newId(); t.log = [S.logEntry(camp, { kind: 'status', text: 'Opened' })]; }
    const coll = f ? f.coll : (owner && fd.has('hidden') ? 'gm_threads' : 'threads');
    await camp.put(coll, S.saveable(t), f ? `Thread: ${t.title}` : `New thread: ${t.title}`);
    state.draft = null; state.editing = false;
    if (!f) go(`#story/thread/${t.id}`); else draw();
  }

  // ================================================================ NPC / faction page
  function npcPage() {
    const f = state.id === 'new' ? null : S.find(camp, 'npcs', state.id);
    if (state.id !== 'new' && !f) return missing('That NPC');
    if (!f && !owner) return missing(state.extra === 'faction' ? 'A new faction' : 'A new NPC'); // NPCs and factions are the GM's to add
    const n = f?.doc || state.draft || (state.draft = S.blankNpc(camp, state.extra === 'faction' ? 'faction' : 'npc'));
    const isFaction = n.kind === 'faction';
    const back = isFaction ? '#story/factions' : '#story/people';
    const what = isFaction ? 'faction' : 'NPC';
    if (state.editing || !f) {
      return `<section class="card"><header class="row wrap"><a href="${back}" class="back-link">← Story</a><h1>${f ? `Edit ${what}` : `New ${what}`}</h1></header>
      <form class="form npc-form">
        <label>Name <input name="name" value="${esc(n.name)}" required maxlength="120"></label>
        <label>${isFaction ? 'Public face' : 'Who they are'} <input name="role" value="${esc(n.role)}" maxlength="200" placeholder="${isFaction ? 'The region\'s best-loved wildlife charity' : 'Ranger at the Quarantine Yards'}"></label>
        ${isFaction ? `<label class="check"><input type="checkbox" name="villain" ${n.villain ? 'checked' : ''}> Villain team (the oracle's "the villain team makes a move" rolls its countdowns)</label>`
          : `<div class="two"><label>Role <select name="roleKind"><option value="">—</option>${P.ROLE_KINDS.map(([k, l]) => opt(k, l, k === n.roleKind)).join('')}</select></label>
          <label>Faction <select name="faction"><option value="">—</option>${factions().map(x => opt(x.id, x.name + (x._hidden ? ' (hidden)' : ''), x.id === n.faction)).join('')}</select></label></div>
          <div class="two"><label>Town <select name="place"><option value="">—</option>${places().map(p => opt(p.id, p.name + (p._hidden ? ' (hidden)' : ''), p.id === n.place)).join('')}</select></label>
          <label>Found at <input name="foundAt" value="${esc(n.foundAt || '')}" maxlength="200" placeholder="The Hill Hospital"></label></div>
          <label>Pokemon <textarea name="pokemon" rows="2">${esc(n.pokemon || '')}</textarea></label>
          <label>Quirk <input name="quirk" value="${esc(n.quirk || '')}" maxlength="300"></label>
          <label>Side quest <textarea name="sideQuest" rows="2">${esc(n.sideQuest || '')}</textarea></label>`}
        <label>Notes <textarea name="notes" rows="5">${esc(n.notes)}</textarea></label>
        ${owner ? (() => { const g = f ? camp.get('gm_notes', n.id) || {} : {}; return `<fieldset class="gm-block"><legend>GM only <span class="badge">Players can't see this</span></legend>
          ${isFaction ? '' : `<label>Based on <input name="basedOn" value="${esc(g.basedOn || '')}" maxlength="400"></label>`}
          <label>Hooks <textarea name="hooks" rows="3">${esc(g.hooks || '')}</textarea></label>
          <label>GM notes <textarea name="gmText" rows="3">${esc(g.text || '')}</textarea></label></fieldset>`; })() : ''}
        ${!f && owner ? `<label class="check"><input type="checkbox" name="hidden" checked> Hidden from players until they meet ${isFaction ? 'or hear of it' : 'them'}</label>` : ''}
        <div class="row end">${f ? '<button type="button" class="cancel-edit">Cancel</button>' : `<a class="button-like" href="${back}">Cancel</a>`}<button class="primary">Save</button></div></form></section>`;
    }
    const log = [...(n.log || [])].reverse();
    const tname = id => camp.get('trainers', id)?.name || 'a trainer who has left';
    const members = isFaction ? S.listOf(camp, 'npcs').filter(x => x.faction === n.id) : [];
    const cds = isFaction ? S.countdowns(camp).filter(c => c.factionId === n.id) : [];
    const newCd = owner ? `<a class="button-like small" href="#story/countdown/new/${esc(n.id)}">New countdown</a>` : '';
    const threads = S.listOf(camp, 'threads').filter(t => (t.npcs || []).includes(n.id));
    return `<section class="card">
      <header class="row wrap"><a href="${back}" class="back-link">← Story</a>${isFaction ? '' : `<button class="tr-sprite npc-sprite" aria-label="${esc(n.name || 'NPC')}'s sprite: change it" title="Change the sprite">${npcFace(n, 'big')}</button>`}<h1>${esc(n.name || 'Unnamed')}</h1>
        ${isFaction ? `<span class="badge muted">Faction</span>${n.villain ? '<span class="badge unsafe">Villain team</span>' : ''}` : ''}${hiddenBadge(f.hidden)}</header>
      ${f.hidden ? `<p class="note warn-note">🔒 Hidden from players. Reveal ${isFaction ? 'it' : 'them'} when the party ${isFaction ? 'hears of it' : 'meets them'}.</p>` : ''}
      <dl class="fields">
        ${n.role ? `<dt>${isFaction ? 'Public face' : 'Who'}</dt><dd>${esc(n.role)}</dd>` : ''}
        ${n.faction ? `<dt>Faction</dt><dd><a href="#story/npc/${esc(n.faction)}">${esc(npcName(n.faction) || '?')}</a></dd>` : ''}
        ${n.roleKind ? `<dt>Role</dt><dd>${esc(P.roleKindName(n.roleKind))}</dd>` : ''}
        ${n.place || n.foundAt ? `<dt>Found</dt><dd>${[n.foundAt ? esc(n.foundAt) : '', n.place ? `<a href="#region/${esc(n.place)}">${esc(placeName(n.place) || '?')}</a>` : ''].filter(Boolean).join(', ')}</dd>` : ''}
        ${n.pokemon ? `<dt>Pokemon</dt><dd>${md(n.pokemon)}</dd>` : ''}
        ${(n.team || []).length ? `<dt>Team</dt><dd>${n.team.map(m => esc(P.memberLine(m))).join('<br>')}${owner ? `<br><a class="button-like small" href="#battles/new/npc:${esc(n.id)}">Battle sheets</a> <span class="muted small">Makes their team's Pokemon sheets in a new battle.</span>` : ''}</dd>` : ''}
        ${n.quirk ? `<dt>Quirk</dt><dd>${md(n.quirk)}</dd>` : ''}
        ${n.sideQuest ? `<dt>Side quest</dt><dd>${md(n.sideQuest)}</dd>` : ''}
        ${members.length ? `<dt>Members</dt><dd>${members.map(m => `<a href="#story/npc/${esc(m.id)}">${esc(m.name)}</a>`).join(', ')}</dd>` : ''}
        ${threads.length ? `<dt>Threads</dt><dd>${threads.map(t => `<a href="#story/thread/${esc(t.id)}">${esc(t.title)}</a>`).join(', ')}</dd>` : ''}
      </dl>
      ${n.notes ? `<div class="md">${mdBlock(n.notes)}</div>` : ''}
      ${owner ? gmBlock(camp.get('gm_notes', n.id)) : ''}
      <div class="row wrap end"><a class="button-like" href="#notes/new/npc/${esc(n.id)}">New note</a><button class="edit">Edit</button>
        ${owner ? `<button class="toggle-hidden">${f.hidden ? 'Reveal to players' : 'Hide from players'}</button>` : ''}<button class="danger del">Delete</button></div>
    </section>
    <section class="card"><h2>Attitude to the party</h2>
      <p class="muted small">The encounter tables' reaction scale. Roll it when you first meet, then change it as things happen; every change is logged with the day and the reason.</p>
      <ul class="plain attitudes">${trainers().map(t => {
        const a = n.attitudes?.[t.id] || 0;
        return `<li class="row wrap" data-t="${esc(t.id)}"><strong style="min-width:7rem">${esc(t.name)}</strong>
          <span class="badge ${S.reactionTone(a)}">${a ? `${a}: ` : ''}${esc(S.reactionName(a))}</span><span class="spacer"></span>
          <select class="att-to" aria-label="New attitude for ${esc(t.name)}">${opt(0, 'Not met', !a)}${S.REACTIONS.map((r, i) => opt(i + 1, `${i + 1}: ${r}`, a === i + 1)).join('')}</select>
          <input class="att-why" placeholder="Why" aria-label="Why it changed" maxlength="200" style="flex:2;min-width:8rem">
          <button class="att-set small">Change</button><button class="att-roll small" title="Roll 1d10 on the reaction table">Roll</button></li>`;
      }).join('') || '<li class="muted">No trainers yet.</li>'}</ul>
      ${log.length ? `<h3>Changes</h3><ol class="plain entries small">${log.map(e => `<li><strong>${esc(tname(e.trainerId))}</strong>: ${esc(S.reactionName(e.from))} → <strong>${esc(S.reactionName(e.to))}</strong>${e.reason ? ` · ${esc(e.reason)}` : ''}
        <span class="muted">${esc(shortDate(e.gameDate))} · ${esc(e.by)}</span></li>`).join('')}</ol>` : ''}
    </section>
    ${isFaction ? `<section class="card"><header class="row wrap"><h2>Countdowns</h2><span class="spacer"></span>${newCd}</header>
      <ul class="plain place-list">${cds.map(countdownRow).join('') || `<li class="muted small" style="padding:.5rem 1rem">${owner ? 'None yet.' : 'None revealed.'}</li>`}</ul></section>` : ''}`;
  }

  /** Upload, change or remove an NPC's sprite: a WebP, 256 × 256, like the Pokemon and trainer ones. */
  function spriteDialog() {
    const f = S.find(camp, 'npcs', state.id);
    if (!f) return;
    const n = f.doc;
    const can = uploadsOn || !firebaseEnabled;
    const m = modal(`${n.name || 'NPC'}'s sprite`, `<form class="form sprite-form">
      <div class="row">${npcFace(n, 'big')}<p class="small grow">A sprite is ${esc(UPLOAD_RULE)}. It shows on the People list, the NPC's page and in chat, for everyone who can see the NPC.</p></div>
      ${can ? `<label>Sprite file <input type="file" name="file" accept=".webp,image/webp"></label>` : '<p class="neg small">Uploads need the sprite bucket, which isn\'t set up for this app yet (SETUP.md, "Where the sprites live").</p>'}
      <p class="neg err" role="alert"></p>
      <div class="row end">${n.sprite ? '<button type="button" class="danger rm-sprite">Remove the sprite</button>' : ''}<span class="spacer"></span><button type="button" class="cancel">Cancel</button>${can ? '<button class="primary">Upload</button>' : ''}</div></form>`);
    const form = m.el.querySelector('form'), err = form.querySelector('.err');
    m.el.querySelector('.cancel').onclick = m.close;
    const busy = on => form.querySelectorAll('button').forEach(x => { x.disabled = on; });
    // The record may have moved (revealed or hidden) while the dialog was open: save to where it is now.
    const current = () => S.find(camp, 'npcs', n.id);
    form.querySelector('.rm-sprite')?.addEventListener('click', async () => {
      busy(true);
      try {
        const cur = current(); if (!cur) throw new Error('gone');
        if (cur.doc.sprite?.path && uploadsOn) await deleteFile(cur.doc.sprite.path);
        const { sprite, ...rest } = S.saveable(cur.doc);
        await camp.put(cur.coll, rest, `${n.name}: sprite removed`);
        m.close(); toast('Sprite removed.');
      } catch (x) { console.warn(x); err.textContent = "The sprite couldn't be removed. Check the connection and try again."; busy(false); }
    });
    form.onsubmit = async ev => {
      ev.preventDefault();
      const file = form.file?.files?.[0];
      const ok = await checkSprite(file);
      if (!ok.ok) { err.textContent = ok.error; return; }
      busy(true); err.textContent = '';
      try {
        const v = Date.now().toString(36);
        let sprite;
        if (uploadsOn) { const path = npcSpritePath(camp.id, n.id); await uploadFile(path, file); sprite = { path, v }; }
        else sprite = { data: await asDataUrl(file), v };
        const cur = current(); if (!cur) throw new Error('gone');
        await camp.put(cur.coll, { ...S.saveable(cur.doc), sprite }, `${n.name}: new sprite`);
        m.close(); toast('Sprite uploaded.');
      } catch (x) {
        console.warn(x);
        err.textContent = x?.code === 'storage/unauthorized' ? 'The bucket refused it: storage.rules must be published with the NPC sprite rule (SETUP.md).' : "The sprite couldn't be uploaded. Check the connection and try again.";
        busy(false);
      }
    };
  }

  function gmBlock(g) {
    if (!g || !(g.basedOn || g.hooks || g.text)) return '';
    return `<section class="gm-block"><h3>GM only <span class="badge">Players can't see this</span></h3><dl class="fields">
      ${g.basedOn ? `<dt>Based on</dt><dd>${md(g.basedOn)}</dd>` : ''}${g.hooks ? `<dt>Hooks</dt><dd>${md(g.hooks)}</dd>` : ''}${g.text ? `<dt>Notes</dt><dd>${mdBlock(g.text)}</dd>` : ''}</dl></section>`;
  }

  async function saveNpc(form) {
    const fd = new FormData(form);
    const f = state.id === 'new' ? null : S.find(camp, 'npcs', state.id);
    const n = f ? f.doc : state.draft;
    const v = k => (fd.get(k) ?? '').toString().trim();
    Object.assign(n, { name: v('name'), role: v('role'), notes: fd.get('notes') });
    if (n.kind === 'faction') n.villain = fd.has('villain');
    else Object.assign(n, { faction: v('faction'), place: v('place'), roleKind: v('roleKind'), foundAt: v('foundAt'), pokemon: v('pokemon'), quirk: v('quirk'), sideQuest: v('sideQuest') });
    if (!f) n.id = n.id || newId();
    const coll = f ? f.coll : (owner && fd.has('hidden') ? 'gm_npcs' : 'npcs');
    await camp.put(coll, S.saveable(n), f ? `${n.kind === 'faction' ? 'Faction' : 'NPC'}: ${n.name}` : `New ${n.kind === 'faction' ? 'faction' : 'NPC'}: ${n.name}`);
    if (owner) {
      const old = camp.get('gm_notes', n.id) || {};
      const g = { ...old, id: n.id, hooks: v('hooks'), text: v('gmText'), ...(n.kind === 'faction' ? {} : { basedOn: v('basedOn') }) };
      if (['basedOn', 'hooks', 'text'].some(k => (g[k] || '') !== (old[k] || ''))) await camp.put('gm_notes', g, `GM notes: ${n.name}`);
    }
    state.draft = null; state.editing = false;
    if (!f) go(`#story/npc/${n.id}`); else draw();
  }

  async function changeAttitude(li, rolled) {
    const f = S.find(camp, 'npcs', state.id);
    if (!f) return;
    const tid = li.dataset.t;
    const tname = camp.get('trainers', tid)?.name || '';
    let to = +li.querySelector('.att-to').value || 0;
    let why = li.querySelector('.att-why').value.trim();
    if (rolled) {
      const r = roll('d10');
      to = r.total;
      await camp.addRoll({ expr: 'd10', result: r, why: `Reaction: ${f.hidden ? 'an NPC' : f.doc.name} to ${tname} → ${S.reactionName(to)}` });
      why = why || 'Reaction roll';
    }
    if ((f.doc.attitudes?.[tid] || 0) === to) { toast('That is already their attitude.'); return; }
    const n = S.setAttitude(camp, f.doc, tid, to, why);
    await camp.put(f.coll, n, `${n.name} → ${tname}: ${S.reactionName(to)}`);
    if (rolled) toast(`${n.name}: ${to}, ${S.reactionName(to)}.`);
  }

  // ================================================================ countdown page
  function countdownPage() {
    const f = state.id === 'new' ? null : S.find(camp, 'countdowns', state.id);
    if (state.id !== 'new' && !f) return missing('That countdown');
    if (!f && !owner) return missing('A new countdown'); // countdowns are the GM's to add
    const cd = f?.doc || state.draft || (state.draft = S.blankCountdown(camp, { factionId: state.extra || '' }));
    if (state.editing || !f) return countdownForm(cd, f);
    const fac = S.find(camp, 'npcs', cd.factionId);
    const log = [...(cd.log || [])].reverse().filter(e => !(e.kind === 'roll' && e.result === 'none')).slice(0, 100);
    const plain = (cd.log || []).filter(e => e.kind === 'roll' && e.result === 'none').length;
    const nextStep = cd.status === 'active' ? (cd.die === 4 ? cd.success : S.stepText(cd, cd.die)) : '';
    const others = S.countdowns(camp);
    return `<section class="card countdown">
      <header class="row wrap"><a href="#story/factions" class="back-link">← Story</a><h1>${esc(cd.name || 'Countdown')}</h1>${hiddenBadge(f.hidden)}</header>
      ${f.hidden ? '<p class="note warn-note">🔒 Hidden from players, and its rolls stay out of the shared roll log. Reveal it when the party learns of it.</p>' : ''}
      <div class="result"><div class="total">${cd.status === 'done' ? '✓' : `d${cd.die}`}</div>
        <div class="detail"><div><strong>${cd.status === 'done' ? 'Succeeded' : cd.status === 'waiting' ? 'Waiting to start' : 'Active'}</strong></div>
          ${cd.goal ? `<div class="small">Goal: ${esc(cd.goal)}</div>` : ''}
          ${nextStep ? `<div class="small muted">Next ${cd.die === 4 ? 'success' : 'progression'}: ${esc(nextStep)}</div>` : ''}</div></div>
      <dl class="fields">
        ${fac ? `<dt>Faction</dt><dd><a href="#story/npc/${esc(fac.doc.id)}">${esc(fac.doc.name)}</a></dd>` : ''}
        <dt>Time scale</dt><dd>${esc(S.scaleName(cd.scale))}</dd>
        <dt>Rolled</dt><dd>${+cd.rolls || 0} time${+cd.rolls === 1 ? '' : 's'}${cd.rolledThrough ? `, through the end of ${esc(shortDate(cd.rolledThrough))}` : ''}${+cd.successes ? ` · ${cd.successes} success${cd.successes > 1 ? 'es' : ''}` : ''}</dd>
        ${+cd.resetTo ? `<dt>After a success</dt><dd>Starts again at d${esc(cd.resetTo)}</dd>` : cd.next ? `<dt>After a success</dt><dd>Starts <a href="#story/countdown/${esc(cd.next)}">${esc(others.find(o => o.id === cd.next)?.name || '?')}</a></dd>` : ''}
        ${(cd.links || []).length ? `<dt>Links</dt><dd>${cd.links.map(l => esc(linkText(l, others))).join('<br>')}</dd>` : ''}
        ${cd.setbacks ? `<dt>Setbacks</dt><dd>${md(cd.setbacks)}</dd>` : ''}
      </dl>
      ${cd.status === 'active' ? `<div class="row wrap"><button class="primary cd-roll">Roll d${esc(cd.die)}</button>
        <button class="cd-force" data-o="progression" title="The party's actions give the faction a progression">Progression now</button>
        <button class="cd-force" data-o="setback" title="The party's actions give the faction a setback">Setback now</button>
</div>
        <input class="cd-reason" placeholder="Why (for a progression or setback now)" aria-label="Why" maxlength="200">
        <p class="muted small">🏠 Only a natural ${cd.die === 4 ? '4 succeeds' : `${cd.die} is a progression`} and only a natural 1 a setback. Faction Dice take no bonuses (Rules/09): when the party helps or hinders a faction, give it a progression or setback now.</p>` : cd.status === 'waiting' ? '<button class="cd-start">Start it now</button>' : ''}
      ${state.report ? `<div class="note" aria-live="polite">${state.report.map(r => `<div>${esc(S.reportLine(r))}</div>`).join('') || 'No change.'}</div>` : ''}
      <div class="row wrap end"><button class="edit">Edit</button>${owner ? `<button class="toggle-hidden">${f.hidden ? 'Reveal to players' : 'Hide from players'}</button>` : ''}<button class="danger del">Delete</button></div>
    </section>
    <section class="card"><h2>Steps</h2>
      <p class="muted small">Progressions, setbacks and changes. ${plain ? `${plain} roll${plain > 1 ? 's' : ''} with no change are left out.` : ''} Make a thread from a step to give the party something to follow.</p>
      <ol class="plain entries">${log.map(e => `<li><div>${esc(S.reportLine({ ...e, name: shortDate(e.gameDate) }))}</div>
        ${['progression', 'setback', 'success'].includes(e.kind === 'roll' ? e.result : e.kind) ? `<div class="row wrap"><span class="muted small">${esc(e.by)}</span><span class="spacer"></span>
          <button class="small mk-thread" data-at="${esc(e.at)}" data-kind="villain">Make a thread</button><button class="small mk-thread" data-at="${esc(e.at)}" data-kind="rumor">Make a rumor thread</button></div>` : ''}</li>`).join('') || '<li class="muted">Nothing has happened yet.</li>'}</ol></section>`;
  }

  function linkText(l, others) {
    const target = others.find(o => o.id === l.target)?.name || '?';
    const eff = l.effect === 'mod' ? `a modifier for ${target} (no longer used)` : `${S.outcomeName(l.effect).toLowerCase()} for ${target}`;
    return `On a ${S.outcomeName(l.on).toLowerCase()}: ${eff}`;
  }

  function countdownForm(cd, f) {
    const others = S.countdowns(camp).filter(o => o.id !== cd.id);
    const dieSel = (name, sel, none) => `<select name="${name}">${none ? opt(0, none, !+sel) : ''}${S.FACTION_DICE.map(d => opt(d, `d${d}`, +sel === d)).join('')}</select>`;
    const after = +cd.resetTo ? 'reset' : cd.next ? 'next' : 'end';
    return `<section class="card"><header class="row wrap"><a href="#story/factions" class="back-link">← Story</a><h1>${f ? 'Edit countdown' : 'New countdown'}</h1></header>
      <form class="form cd-form">
        <div class="two"><label>Name <input name="name" value="${esc(cd.name)}" required maxlength="120" placeholder="Act 1: The Charter"></label>
          <label>Faction <select name="factionId"><option value="">—</option>${factions().map(x => opt(x.id, x.name + (x._hidden ? ' (hidden)' : ''), x.id === cd.factionId)).join('')}</select></label></div>
        <label>Goal <input name="goal" value="${esc(cd.goal)}" maxlength="300"></label>
        <div class="two"><label>Difficulty (starting Faction Die) <select name="startDie">${S.DIFFICULTIES.map(([d, l]) => opt(d, `${l}: d${d}`, +cd.startDie === d)).join('')}</select></label>
          <label>Time scale <select name="scale">${S.SCALES.map(([k, l]) => opt(k, l, k === cd.scale)).join('')}</select></label></div>
        ${f ? `<div class="two"><label>Current die ${dieSel('die', cd.die)}</label>
          <label>Status <select name="status">${[['active', 'Active'], ['waiting', 'Waiting to start'], ['done', 'Done']].map(([k, l]) => opt(k, l, k === cd.status)).join('')}</select></label></div>`
          : `<label>Status <select name="status">${[['active', 'Active'], ['waiting', 'Waiting to start (a later act)']].map(([k, l]) => opt(k, l, k === cd.status)).join('')}</select></label>`}
        <h3>What each progression means</h3>
        ${STEP_DICE.map(d => `<label>d${d} → d${S.smaller(d)} <input name="step${d}" value="${esc(cd.steps?.[d] || '')}" maxlength="300"></label>`).join('')}
        <label>Success (d4 → done) <input name="success" value="${esc(cd.success)}" maxlength="300"></label>
        <label>Setbacks (ideas) <textarea name="setbacks" rows="2">${esc(cd.setbacks)}</textarea></label>
        <h3>After a success</h3>
        <label class="check"><input type="radio" name="after" value="end" ${after === 'end' ? 'checked' : ''}> It's over</label>
        <label class="check"><input type="radio" name="after" value="reset" ${after === 'reset' ? 'checked' : ''}> Start again at ${dieSel('resetTo', +cd.resetTo || 10)} (one score at a time)</label>
        <label class="check"><input type="radio" name="after" value="next" ${after === 'next' ? 'checked' : ''}> Start the next act: <select name="next"><option value="">—</option>${others.map(o => opt(o.id, o.name, o.id === cd.next)).join('')}</select></label>
        <h3>Links to other countdowns</h3>
        <p class="muted small">For example, when the League captures a villain team's Admin, the villain team takes a setback at once.</p>
        <div class="links">${(cd.links || []).map((l, i) => linkRow(l, i, others)).join('')}</div>
        <button type="button" class="small add-link-row">Add a link</button>
        ${!f && owner ? '<label class="check"><input type="checkbox" name="hidden" checked> Hidden from players</label><p class="muted small">A countdown for a hidden faction stays hidden whatever this says, until the faction is revealed.</p>' : ''}
        <div class="row end">${f ? '<button type="button" class="cancel-edit">Cancel</button>' : '<a class="button-like" href="#story/factions">Cancel</a>'}<button class="primary">Save</button></div>
      </form></section>`;
  }
  function linkRow(l, i, others) {
    return `<div class="row wrap link-row" data-i="${i}">On a <select class="ln" data-k="on">${['progression', 'setback', 'success'].map(o => opt(o, S.outcomeName(o).toLowerCase(), o === l.on)).join('')}</select>
      <select class="ln" data-k="target" aria-label="Which countdown"><option value="">—</option>${others.map(o => opt(o.id, o.name, o.id === l.target)).join('')}</select> gets
      <select class="ln" data-k="effect">${[['progression', 'a progression'], ['setback', 'a setback']].map(([k, t]) => opt(k, t, k === l.effect)).join('')}</select>
      <button type="button" class="icon ln-del" aria-label="Remove">×</button></div>`;
  }
  function readLinks(form) {
    return [...form.querySelectorAll('.link-row')].map(row => {
      const l = {};
      row.querySelectorAll('.ln').forEach(el => { l[el.dataset.k] = el.value; });
      return l;
    });
  }

  async function saveCountdown(form) {
    const fd = new FormData(form);
    const f = state.id === 'new' ? null : S.find(camp, 'countdowns', state.id);
    const cd = f ? f.doc : state.draft;
    const steps = {};
    for (const d of STEP_DICE) { const v = fd.get(`step${d}`).trim(); if (v) steps[d] = v; }
    const after = fd.get('after');
    Object.assign(cd, { name: fd.get('name').trim(), factionId: fd.get('factionId') || '', goal: fd.get('goal').trim(),
      startDie: +fd.get('startDie'), scale: fd.get('scale'), status: fd.get('status'), steps, success: fd.get('success').trim(), setbacks: fd.get('setbacks'),
      resetTo: after === 'reset' ? +fd.get('resetTo') : 0, next: after === 'next' ? fd.get('next') || '' : '', links: readLinks(form).filter(l => l.target) });
    if (f) {
      const die = +fd.get('die');
      if (die !== +cd.die) { cd.log = [...(cd.log || []), { ...S.logEntry(camp, { kind: 'note', text: `Die set by hand: d${cd.die} → d${die}` }) }]; cd.die = die; }
    } else {
      cd.id = cd.id || newId();
      cd.die = cd.startDie;
      cd.rolledThrough = addDays(camp.today(), -1);
    }
    let coll = f ? f.coll : (owner && fd.has('hidden') ? 'gm_countdowns' : 'countdowns');
    if (factionHidden(cd.factionId)) coll = 'gm_countdowns'; // a hidden faction's countdowns are hidden too
    await camp.put(coll, S.saveable(cd), f ? `Countdown: ${cd.name}` : `New countdown: ${cd.name}`);
    if (f && f.coll !== coll) {
      await camp.del(f.coll, cd.id, `Hid ${cd.name}`);
      toast(`${cd.name} is now hidden from players, as its faction is.`);
    }
    state.draft = null; state.editing = false;
    if (!f) go(`#story/countdown/${cd.id}`); else draw();
  }

  async function makeThread(at, kind) {
    const f = S.find(camp, 'countdowns', state.id);
    const e = (f?.doc.log || []).find(x => String(x.at) === String(at));
    if (!e) return;
    const fac = f.doc.factionId;
    const t = S.blankThread(camp, { id: newId(), kind, title: e.text || `${f.doc.name}: ${S.outcomeName(e.kind === 'roll' ? e.result : e.kind)}`,
      npcs: fac ? [fac] : [], countdownId: f.doc.id, notes: `From **${f.doc.name}** (${shortDate(e.gameDate)}): ${S.reportLine({ ...e, name: f.doc.name })}` });
    t.log = [S.logEntry(camp, { kind: 'status', text: 'Opened from a faction countdown' })];
    const coll = f.hidden || kind === 'villain' ? (owner ? 'gm_threads' : 'threads') : 'threads';
    await camp.put(coll, S.saveable(t), `New thread: ${t.title}`);
    toast(coll === 'gm_threads' ? 'Thread made, hidden from players. Reveal it from the thread when they learn of it.' : 'Thread made.');
    go(`#story/thread/${t.id}`);
  }

  // ================================================================ shared bits
  function missing(what) {
    return `<section class="card"><a href="#story" class="back-link">← Story</a><p>${what} is gone, or is hidden from you.</p></section>`;
  }

  const baseOf = { thread: 'threads', npc: 'npcs', countdown: 'countdowns' };

  async function toggleHidden() {
    const base = baseOf[state.page];
    const f = S.find(camp, base, state.id);
    if (!f) return;
    const name = f.doc.title || f.doc.name;
    if (base === 'countdowns' && f.hidden && factionHidden(f.doc.factionId)) {
      return toast(`Reveal ${S.find(camp, 'npcs', f.doc.factionId).doc.name || 'its faction'} first: players can't see a countdown for a faction they don't know of.`);
    }
    const isFaction = base === 'npcs' && f.doc.kind === 'faction';
    const own = isFaction ? S.countdowns(camp).filter(c => c.factionId === f.doc.id) : [];
    let alsoCds = [];
    if (isFaction && f.hidden) {
      const hiddenCds = own.filter(c => c._hidden);
      if (hiddenCds.length && await confirmBox(`Reveal ${name}`, `Reveal its ${hiddenCds.length} countdown${hiddenCds.length > 1 ? 's' : ''} as well (${hiddenCds.map(c => c.name).join(', ')})? Otherwise only the faction is revealed, and you can reveal each countdown from its page later.`, { yes: 'Reveal the countdowns too', no: 'Only the faction' })) alsoCds = hiddenCds;
    } else if (isFaction) alsoCds = own.filter(c => !c._hidden); // hiding a faction hides all its countdowns
    await camp.move(f.coll, f.hidden ? base : S.BASES[base], f.doc.id, `${f.hidden ? 'Revealed' : 'Hid'} ${name}`);
    for (const c of alsoCds) await camp.move(f.hidden ? 'gm_countdowns' : 'countdowns', f.hidden ? 'countdowns' : 'gm_countdowns', c.id, `${f.hidden ? 'Revealed' : 'Hid'} ${c.name}`);
    const cdNote = alsoCds.length ? ` with ${alsoCds.length} countdown${alsoCds.length > 1 ? 's' : ''}` : '';
    toast(f.hidden ? `${name}${cdNote} is now visible to players.` : `${name}${cdNote} is hidden from players.`);
  }

  // Older records: a countdown left in the shared collection while its faction is hidden. The
  // owner's device moves it to gm_countdowns, so no player can read it.
  let fixing = false;
  async function hideOrphanCountdowns() {
    if (!owner || fixing) return;
    const stray = camp.all('countdowns').filter(c => factionHidden(c.factionId));
    if (!stray.length) return;
    fixing = true;
    try { for (const c of stray) await camp.move('countdowns', 'gm_countdowns', c.id, `Hid ${c.name} (its faction is hidden)`); }
    catch (err) { console.error('hide countdowns', err); }
    finally { fixing = false; }
  }

  async function remove() {
    const base = baseOf[state.page];
    const f = S.find(camp, base, state.id);
    if (!f) return;
    const name = f.doc.title || f.doc.name || 'this';
    if (!await confirmBox('Delete', `Delete ${name}? You can undo it from the History screen.`, { yes: 'Delete', danger: true })) return;
    await camp.del(f.coll, f.doc.id, `Deleted ${name}`);
    if (camp.get('gm_notes', f.doc.id)) await camp.del('gm_notes', f.doc.id, `Deleted GM notes: ${name}`);
    go(`#story/${{ thread: 'threads', npc: f.doc.kind === 'faction' ? 'factions' : 'people', countdown: 'factions' }[state.page]}`);
  }

  function draw() {
    const html = state.page === 'thread' ? threadPage() : state.page === 'npc' ? npcPage() : state.page === 'countdown' ? countdownPage() : listPage();
    root.innerHTML = html;
    hideOrphanCountdowns();
  }

  function editingNow() {
    const a = document.activeElement;
    return a && root.contains(a) && a.matches('input, textarea, select') && (state.editing || state.id === 'new' || a.closest('.log-form, .attitudes, .cd-reason'));
  }

  // ---------------------------------------------------------------- events
  root.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.classList.contains('tab')) {
      if (b.dataset.tab === 'rumors') { go('#rumors'); return; }
      if (b.dataset.tab === 'npcgen') { go('#npcgen'); return; }
      history.replaceState(null, '', `#story/${b.dataset.tab}`); state.tab = b.dataset.tab; draw(); return;
    }
    if (b.classList.contains('import-story')) return run(importStory);
    if (b.classList.contains('edit')) { state.editing = true; draw(); return; }
    if (b.classList.contains('cancel-edit')) { state.editing = false; state.draft = null; draw(); return; }
    if (b.classList.contains('toggle-hidden')) return run(toggleHidden);
    if (b.classList.contains('npc-sprite')) return spriteDialog();
    if (b.classList.contains('del')) return run(remove);
    if (b.classList.contains('unlink')) {
      const d = draftOf();
      d[b.dataset.k] = (d[b.dataset.k] || []).filter(x => x !== b.dataset.id);
      keepForm(); draw(); return;
    }
    if (b.classList.contains('att-set')) return run(() => changeAttitude(b.closest('li'), false));
    if (b.classList.contains('att-roll')) return run(() => changeAttitude(b.closest('li'), true));
    if (b.classList.contains('roll-due')) return run(async () => {
      const report = [...await S.rollDue(camp, addDays(camp.today(), -1)), ...await S.runVillainQueue(camp)];
      reportBox(report);
    });
    if (b.classList.contains('cd-roll')) return run(async () => { state.report = await S.advance(camp, state.id, { why: 'rolled by hand' }); if (!state.report.length) state.report = [{ name: 'Rolled', kind: 'note', text: 'no change.' }]; draw(); });
    if (b.classList.contains('cd-force')) return run(async () => {
      const reason = $('.cd-reason')?.value.trim() || 'The party\'s actions';
      state.report = await S.advance(camp, state.id, { force: b.dataset.o, reason }); draw();
    });
    if (b.classList.contains('cd-start')) return run(async () => {
      const f = S.find(camp, 'countdowns', state.id);
      Object.assign(f.doc, { status: 'active', die: +f.doc.startDie || 20, rolledThrough: addDays(camp.today(), -1) });
      await camp.put(f.coll, f.doc, `${f.doc.name}: started`);
    });
    if (b.classList.contains('mk-thread')) return run(() => makeThread(b.dataset.at, b.dataset.kind));
    if (b.classList.contains('add-link-row')) {
      const wrap = $('.links');
      const others = S.countdowns(camp).filter(o => o.id !== state.id);
      wrap.insertAdjacentHTML('beforeend', linkRow({ on: 'success', target: '', effect: 'progression' }, wrap.children.length, others));
      return;
    }
    if (b.classList.contains('ln-del')) { b.closest('.link-row').remove(); return; }
  });

  // the thread form's link pickers live in the draft, so keep the typed fields when it redraws
  function draftOf() {
    if (state.id === 'new') return state.draft;
    if (!state.draft) { const f = S.find(camp, 'threads', state.id); state.draft = f ? { ...f.doc } : S.blankThread(camp); }
    return state.draft;
  }
  function keepForm() {
    const form = $('.thread-form');
    if (!form) return;
    const fd = new FormData(form);
    Object.assign(draftOf(), { title: fd.get('title'), kind: fd.get('kind'), status: fd.get('status'), notes: fd.get('notes') });
  }

  root.addEventListener('change', e => {
    const t = e.target;
    if (t.classList.contains('add-link') && t.value) {
      const d = draftOf();
      d[t.dataset.k] = [...(d[t.dataset.k] || []), t.value];
      keepForm(); draw(); return;
    }
    if (t.classList.contains('show-done')) { state.showDone = t.checked; draw(); }
    if (t.classList.contains('f-town')) { state.town = t.value; draw(); }
    if (t.classList.contains('f-role')) { state.roleKind = t.value; draw(); }
    if (t.classList.contains('f-faction')) { state.faction = t.value; draw(); }
    if (t.classList.contains('show-hidden')) { state.showHidden = t.checked; draw(); }
  });
  root.addEventListener('input', e => {
    if (e.target.classList.contains('q')) {
      state.q = e.target.value;
      const pos = e.target.selectionStart;
      draw();
      const q = $('.q'); if (q) { q.focus(); q.setSelectionRange(pos, pos); }
    }
  });
  root.addEventListener('submit', e => {
    e.preventDefault();
    const form = e.target;
    if (form.classList.contains('thread-form')) run(() => saveThread(form));
    else if (form.classList.contains('npc-form')) run(() => saveNpc(form));
    else if (form.classList.contains('cd-form')) run(() => saveCountdown(form));
    else if (form.classList.contains('log-form')) run(async () => {
      const fd = new FormData(form);
      const f = S.find(camp, 'threads', state.id);
      if (!f) return;
      const text = fd.get('text').trim();
      if (!text && fd.get('kind') === 'note') return;
      f.doc.log = [...(f.doc.log || []), S.logEntry(camp, { kind: fd.get('kind'), text })];
      await camp.put(f.coll, f.doc, `${f.doc.title}: ${LOG_KINDS.find(x => x[0] === fd.get('kind'))[1].toLowerCase()}`);
    });
  });

  // ================================================================ import (owner)
  async function importStory() {
    const m = modal('Import NPCs and rumors', `<form class="form">
      <p class="small">Pick the NPC and rumor file (tasmere-story.json). It holds the
        Tasmere NPCs, gym leaders, villain teams and the setting's rumors. Every new one starts hidden from players.
        NPCs and factions you already have (by name) are kept, with only their empty fields filled in.</p>
      <label>File <input type="file" name="file" accept=".json,application/json" required></label>
      <div class="preview small"></div><p class="neg err" role="alert"></p>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary" disabled>Import</button></div></form>`);
    const form = m.el.querySelector('form');
    let recs = null;
    m.el.querySelector('.cancel').onclick = m.close;
    form.file.onchange = async () => {
      const err = form.querySelector('.err'), pv = form.querySelector('.preview'), go = form.querySelector('button.primary');
      err.textContent = ''; pv.textContent = ''; go.disabled = true; recs = null;
      try {
        const file = JSON.parse(await form.file.files[0].text());
        recs = P.fromStoryImport(file, { existing: base => S.listOf(camp, base), places: places(), gmNote: id => camp.get('gm_notes', id),
          today: camp.today(), me: camp.me.email });
        const c = recs.counts;
        pv.innerHTML = `<p>New: ${esc(c.factions)} factions, ${esc(c.npcs)} NPCs, ${esc(c.rumors)} rumors (all hidden).${c.updated ? ` ${c.updated} you already have get their empty fields filled.` : ''}${c.rumorsSkipped ? ` ${c.rumorsSkipped} rumors are already here.` : ''}</p>
          ${recs.missingPlaces.length ? `<p class="warn-note note">No place in this campaign called ${esc(recs.missingPlaces.join(', '))}: those come in with no town. Import the Tasmere region first to link them.</p>` : ''}`;
        go.disabled = !(c.factions + c.npcs + c.rumors + c.updated + recs.gm.length);
        if (go.disabled) pv.innerHTML += '<p>Nothing new to import.</p>';
      } catch (e) { err.textContent = e.message || String(e); }
    };
    form.onsubmit = e => {
      e.preventDefault();
      if (!recs) return;
      run(async () => {
        await P.saveStoryImport(camp, recs, 'Imported NPCs and rumors');
        m.close();
        toast(`Imported ${recs.counts.npcs} NPCs, ${recs.counts.factions} factions and ${recs.counts.rumors} rumors, hidden from players.`);
        draw();
      });
    };
  }

  function reportBox(report) {
    const m = modal('Faction rolls', `${report.length ? `<ul class="small">${report.map(r => `<li>${esc(S.reportLine(r))}</li>`).join('')}</ul>` : '<p>No change to any countdown.</p>'}
      <div class="row end"><button class="primary ok">OK</button></div>`);
    m.el.querySelector('.ok').onclick = m.close;
  }

  draw();
  return {
    update: coll => {
      if (!['threads', 'gm_threads', 'npcs', 'gm_npcs', 'countdowns', 'gm_countdowns', 'trainers', 'locations', 'gm_locations', 'meta', 'gm_notes'].includes(coll)) return;
      if (editingNow()) return;
      draw();
    },
  };
}
