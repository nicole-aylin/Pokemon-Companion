// Story: quest and plot threads (feature 15), NPCs and factions with their attitude to each player
// character (feature 16), and faction countdowns (feature 30). The records are in story.js.
//
// #story                      the lists (tabs: threads, people, factions)
// #story/threads|people|factions
// #story/thread/<id|new>      a thread
// #story/npc/<id|new>         an NPC or faction (#story/npc/new/faction for a new faction)
// #story/countdown/<id|new>   a countdown (#story/countdown/new/<faction id>)
//
// Hidden records (villain plans, unmet NPCs, unrevealed countdowns) are the owner's alone, in the
// gm_ collections. Revealing one moves it to the shared collection.
import { esc, md, mdBlock, modal, confirmBox, toast } from '../ui.js';
import { newId } from '../backend.js';
import { roll } from '../dice.js';
import { shortDate, addDays } from '../days.js';
import * as S from '../story.js';

const TABS = [['threads', 'Threads'], ['people', 'People'], ['factions', 'Factions']];
const opt = (v, l, sel) => `<option value="${esc(v)}" ${sel ? 'selected' : ''}>${esc(l)}</option>`;
const STEP_DICE = [20, 12, 10, 8, 6];
const LOG_KINDS = [['forward', 'Moved forward'], ['back', 'Set back'], ['note', 'Note']];

export function mount(root, ctx, param = '') {
  const camp = ctx.campaign;
  const owner = camp.isOwner;
  const [p0, p1, p2] = param.split('/');
  const state = {
    tab: TABS.some(t => t[0] === p0) ? p0 : 'threads',
    page: ['thread', 'npc', 'countdown'].includes(p0) ? p0 : null,
    id: p1 || null, extra: p2 || '',
    q: '', showDone: false, showHidden: true, editing: false, report: null,
  };
  if (state.id === 'new') state.editing = true;

  const $ = s => root.querySelector(s);
  const trainers = () => camp.all('trainers').sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const places = () => [...camp.all('locations'), ...(owner ? camp.all('gm_locations').map(p => ({ ...p, _hidden: true })) : [])]
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const placeName = id => places().find(p => p.id === id)?.name || '';
  const npcs = () => S.listOf(camp, 'npcs').filter(n => !state.showHidden ? !n._hidden : true);
  const npcName = id => S.find(camp, 'npcs', id)?.doc.name || '';
  const factions = () => S.listOf(camp, 'npcs').filter(n => n.kind === 'faction').sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const hiddenBadge = h => (h ? ' <span class="badge warn">🔒 Hidden</span>' : '');
  const go = hash => { location.hash = hash; };
  const run = fn => Promise.resolve().then(fn).catch(err => { console.error(err); toast(err.message || String(err), { error: true }); });

  // ================================================================ lists
  function listPage() {
    const tabs = `<div class="chips" role="tablist">${TABS.map(([k, l]) => `<button class="chip tab ${state.tab === k ? 'on' : ''}" data-tab="${k}" role="tab" aria-selected="${state.tab === k}">${l}</button>`).join('')}</div>`;
    const filters = `<div class="row wrap filters">
      <input type="search" class="q" placeholder="Search" value="${esc(state.q)}" aria-label="Search">
      ${state.tab === 'threads' ? `<label class="check"><input type="checkbox" class="show-done" ${state.showDone ? 'checked' : ''}> Show finished threads</label>` : ''}
      ${owner ? `<label class="check"><input type="checkbox" class="show-hidden" ${state.showHidden ? 'checked' : ''}> Show hidden</label>` : ''}</div>`;
    const body = { threads: threadsList, people: peopleList, factions: factionsList }[state.tab]();
    return `<section class="card"><div class="head-row"><h1>Story</h1>${newButton()}</div>${tabs}${filters}</section>${body}`;
  }
  function newButton() {
    if (state.tab === 'threads') return '<a class="button-like primary" href="#story/thread/new">New thread</a>';
    if (state.tab === 'people') return '<a class="button-like primary" href="#story/npc/new">New NPC</a>';
    return '<a class="button-like primary" href="#story/npc/new/faction">New faction</a>';
  }
  const matches = (...parts) => !state.q.trim() || parts.join(' \n ').toLowerCase().includes(state.q.trim().toLowerCase());

  function threadsList() {
    const list = S.listOf(camp, 'threads')
      .filter(t => (state.showHidden || !t._hidden) && (state.showDone || ['open', 'paused'].includes(t.status || 'open')))
      .filter(t => matches(t.title, t.notes, S.threadKind(t.kind), ...(t.npcs || []).map(npcName), ...(t.places || []).map(placeName)))
      .sort((a, b) => (S.isOpen(b) - S.isOpen(a)) || (b.updated || 0) - (a.updated || 0));
    return `<ul class="plain place-list card">${list.map(t => {
      const last = (t.log || []).at(-1);
      const links = [...(t.npcs || []).map(npcName), ...(t.places || []).map(placeName)].filter(Boolean);
      return `<li><a class="row-btn" href="#story/thread/${esc(t.id)}"><span class="name">${esc(t.title || 'Untitled thread')}</span>
        <span class="badge muted">${esc(S.threadKind(t.kind))}</span>${t.status && t.status !== 'open' ? `<span class="badge">${esc(S.threadStatus(t.status))}</span>` : ''}${hiddenBadge(t._hidden)}
        <span class="sub muted small">${esc(links.join(', '))}${links.length && last ? ' · ' : ''}${last ? `${esc(shortDate(last.gameDate))}: ${esc(logText(last))}` : ''}</span></a></li>`;
    }).join('') || `<li class="muted" style="padding:1rem">No threads${state.showDone ? '' : ' open'}.</li>`}</ul>`;
  }

  function attitudeBadges(n) {
    return trainers().filter(t => n.attitudes?.[t.id]).map(t => `<span class="badge ${S.reactionTone(n.attitudes[t.id])}" title="${esc(t.name)}: ${esc(S.reactionName(n.attitudes[t.id]))}">${esc(t.name)}: ${esc(S.reactionName(n.attitudes[t.id]))}</span>`).join('');
  }

  function peopleList() {
    const list = npcs().filter(n => n.kind !== 'faction')
      .filter(n => matches(n.name, n.role, n.notes, npcName(n.faction), placeName(n.place)))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    return `<ul class="plain place-list card">${list.map(n => `<li><a class="row-btn" href="#story/npc/${esc(n.id)}"><span class="name">${esc(n.name || 'Unnamed')}</span>
      ${n.faction ? `<span class="badge muted">${esc(npcName(n.faction))}</span>` : ''}${hiddenBadge(n._hidden)}${attitudeBadges(n)}
      <span class="sub muted small">${esc([n.role, placeName(n.place)].filter(Boolean).join(' · '))}</span></a></li>`).join('')
      || '<li class="muted" style="padding:1rem">No NPCs yet. The NPC generator comes in a later build; add the ones you meet here.</li>'}</ul>`;
  }

  function dueBanner() {
    if (!owner) return '';
    const through = addDays(camp.today(), -1);
    const owe = S.owed(camp, through);
    const q = camp.get('meta', S.QUEUE)?.requests || [];
    if (!owe.length && !q.length) return '';
    const n = owe.reduce((s, x) => s + x.days.length, 0);
    return `<section class="card note warn-note"><p>${n ? `${n} faction roll${n > 1 ? 's are' : ' is'} due for days ended on another device (${owe.map(x => `${esc(x.cd.name)}: ${x.days.length}`).join(', ')}).` : ''}
      ${q.length ? ` The oracle asked for the villain team to move ${q.length} time${q.length > 1 ? 's' : ''}.` : ''}</p>
      <div class="row end"><button class="primary roll-due">Roll them</button></div></section>`;
  }

  function countdownRow(cd) {
    const badge = cd.status === 'done' ? '<span class="badge">Done</span>' : cd.status === 'waiting' ? '<span class="badge muted">Waiting</span>' : `<span class="badge type">d${cd.die}</span>`;
    return `<li><a class="row-btn" href="#story/countdown/${esc(cd.id)}"><span class="name">${esc(cd.name || 'Countdown')}</span>${badge}
      ${hiddenBadge(cd._hidden)}
      <span class="sub muted small">${esc(cd.goal || '')}${cd.goal ? ' · ' : ''}${esc(S.scaleName(cd.scale))}</span></a></li>`;
  }

  function factionsList() {
    const cds = S.countdowns(camp).filter(c => state.showHidden || !c._hidden);
    const list = factions().filter(f => state.showHidden || !f._hidden).filter(f => matches(f.name, f.role, f.notes));
    const loose = cds.filter(c => !list.some(f => f.id === c.factionId) && (!c.factionId || !S.find(camp, 'npcs', c.factionId)));
    return dueBanner() + list.map(f => `<section class="card faction">
      <header class="row wrap"><h2><a href="#story/npc/${esc(f.id)}">${esc(f.name || 'Unnamed faction')}</a></h2>${f.villain ? '<span class="badge unsafe">Villain team</span>' : ''}${hiddenBadge(f._hidden)}<span class="spacer"></span>
        ${owner || !f._hidden ? `<a class="button-like small" href="#story/countdown/new/${esc(f.id)}">New countdown</a>` : ''}</header>
      ${f.role ? `<p class="muted small">${esc(f.role)}</p>` : ''}
      <div class="chips">${attitudeBadges(f)}</div>
      <ul class="plain place-list">${cds.filter(c => c.factionId === f.id).map(countdownRow).join('') || `<li class="muted small" style="padding:.5rem 1rem">${owner ? 'No countdowns.' : 'No countdowns revealed.'}</li>`}</ul></section>`).join('')
      + (loose.length ? `<section class="card"><h2>Other countdowns</h2><ul class="plain place-list">${loose.map(countdownRow).join('')}</ul></section>` : '')
      + (!list.length && !loose.length ? '<section class="card"><p class="muted">No factions yet. A faction has an attitude to each player character, and countdowns (Rules/09) for its goals.</p></section>' : '')
      + `<p class="muted small">${owner ? 'Your device rolls each active countdown at day end, on its time scale. Countdowns stay hidden from players until you reveal them.' : 'Faction countdowns are secret until the campaign owner reveals them.'}</p>`;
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
          : `<div class="two"><label>Faction <select name="faction"><option value="">—</option>${factions().map(x => opt(x.id, x.name + (x._hidden ? ' (hidden)' : ''), x.id === n.faction)).join('')}</select></label>
          <label>Usually found <select name="place"><option value="">—</option>${places().map(p => opt(p.id, p.name + (p._hidden ? ' (hidden)' : ''), p.id === n.place)).join('')}</select></label></div>`}
        <label>Notes <textarea name="notes" rows="5">${esc(n.notes)}</textarea></label>
        ${!f && owner ? `<label class="check"><input type="checkbox" name="hidden" checked> Hidden from players until they meet ${isFaction ? 'or hear of it' : 'them'}</label>` : ''}
        <div class="row end">${f ? '<button type="button" class="cancel-edit">Cancel</button>' : `<a class="button-like" href="${back}">Cancel</a>`}<button class="primary">Save</button></div></form></section>`;
    }
    const log = [...(n.log || [])].reverse();
    const tname = id => camp.get('trainers', id)?.name || 'a trainer who has left';
    const members = isFaction ? S.listOf(camp, 'npcs').filter(x => x.faction === n.id) : [];
    const cds = isFaction ? S.countdowns(camp).filter(c => c.factionId === n.id) : [];
    const threads = S.listOf(camp, 'threads').filter(t => (t.npcs || []).includes(n.id));
    return `<section class="card">
      <header class="row wrap"><a href="${back}" class="back-link">← Story</a><h1>${esc(n.name || 'Unnamed')}</h1>
        ${isFaction ? `<span class="badge muted">Faction</span>${n.villain ? '<span class="badge unsafe">Villain team</span>' : ''}` : ''}${hiddenBadge(f.hidden)}</header>
      ${f.hidden ? `<p class="note warn-note">🔒 Hidden from players. Reveal ${isFaction ? 'it' : 'them'} when the party ${isFaction ? 'hears of it' : 'meets them'}.</p>` : ''}
      <dl class="fields">
        ${n.role ? `<dt>${isFaction ? 'Public face' : 'Who'}</dt><dd>${esc(n.role)}</dd>` : ''}
        ${n.faction ? `<dt>Faction</dt><dd><a href="#story/npc/${esc(n.faction)}">${esc(npcName(n.faction) || '?')}</a></dd>` : ''}
        ${n.place ? `<dt>Found</dt><dd><a href="#region/${esc(n.place)}">${esc(placeName(n.place) || '?')}</a></dd>` : ''}
        ${members.length ? `<dt>Members</dt><dd>${members.map(m => `<a href="#story/npc/${esc(m.id)}">${esc(m.name)}</a>`).join(', ')}</dd>` : ''}
        ${threads.length ? `<dt>Threads</dt><dd>${threads.map(t => `<a href="#story/thread/${esc(t.id)}">${esc(t.title)}</a>`).join(', ')}</dd>` : ''}
      </dl>
      ${n.notes ? `<div class="md">${mdBlock(n.notes)}</div>` : ''}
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
    ${isFaction ? `<section class="card"><header class="row wrap"><h2>Countdowns</h2><span class="spacer"></span><a class="button-like small" href="#story/countdown/new/${esc(n.id)}">New countdown</a></header>
      <ul class="plain place-list">${cds.map(countdownRow).join('') || `<li class="muted small" style="padding:.5rem 1rem">${owner ? 'None yet.' : 'None revealed.'}</li>`}</ul></section>` : ''}`;
  }

  async function saveNpc(form) {
    const fd = new FormData(form);
    const f = state.id === 'new' ? null : S.find(camp, 'npcs', state.id);
    const n = f ? f.doc : state.draft;
    Object.assign(n, { name: fd.get('name').trim(), role: fd.get('role').trim(), notes: fd.get('notes') });
    if (n.kind === 'faction') n.villain = fd.has('villain');
    else Object.assign(n, { faction: fd.get('faction') || '', place: fd.get('place') || '' });
    if (!f) n.id = n.id || newId();
    const coll = f ? f.coll : (owner && fd.has('hidden') ? 'gm_npcs' : 'npcs');
    await camp.put(coll, S.saveable(n), f ? `${n.kind === 'faction' ? 'Faction' : 'NPC'}: ${n.name}` : `New ${n.kind === 'faction' ? 'faction' : 'NPC'}: ${n.name}`);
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
        ${+cd.resetTo ? `<dt>After a success</dt><dd>Starts again at d${cd.resetTo}</dd>` : cd.next ? `<dt>After a success</dt><dd>Starts <a href="#story/countdown/${esc(cd.next)}">${esc(others.find(o => o.id === cd.next)?.name || '?')}</a></dd>` : ''}
        ${(cd.links || []).length ? `<dt>Links</dt><dd>${cd.links.map(l => esc(linkText(l, others))).join('<br>')}</dd>` : ''}
        ${cd.setbacks ? `<dt>Setbacks</dt><dd>${md(cd.setbacks)}</dd>` : ''}
      </dl>
      ${cd.status === 'active' ? `<div class="row wrap"><button class="primary cd-roll">Roll d${cd.die}</button>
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
          <button class="small mk-thread" data-at="${e.at}" data-kind="villain">Make a thread</button><button class="small mk-thread" data-at="${e.at}" data-kind="rumor">Make a rumor thread</button></div>` : ''}</li>`).join('') || '<li class="muted">Nothing has happened yet.</li>'}</ol></section>`;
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
        ${!f && owner ? '<label class="check"><input type="checkbox" name="hidden" checked> Hidden from players</label>' : ''}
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
    const coll = f ? f.coll : (owner && fd.has('hidden') ? 'gm_countdowns' : 'countdowns');
    await camp.put(coll, S.saveable(cd), f ? `Countdown: ${cd.name}` : `New countdown: ${cd.name}`);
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
    await camp.move(f.coll, f.hidden ? base : S.BASES[base], f.doc.id, `${f.hidden ? 'Revealed' : 'Hid'} ${name}`);
    toast(f.hidden ? `${name} is now visible to players.` : `${name} is hidden from players.`);
  }

  async function remove() {
    const base = baseOf[state.page];
    const f = S.find(camp, base, state.id);
    if (!f) return;
    const name = f.doc.title || f.doc.name || 'this';
    if (!await confirmBox('Delete', `Delete ${name}? You can undo it from the History screen.`, { yes: 'Delete', danger: true })) return;
    await camp.del(f.coll, f.doc.id, `Deleted ${name}`);
    go(`#story/${{ thread: 'threads', npc: f.doc.kind === 'faction' ? 'factions' : 'people', countdown: 'factions' }[state.page]}`);
  }

  function draw() {
    const html = state.page === 'thread' ? threadPage() : state.page === 'npc' ? npcPage() : state.page === 'countdown' ? countdownPage() : listPage();
    root.innerHTML = html;
  }

  function editingNow() {
    const a = document.activeElement;
    return a && root.contains(a) && a.matches('input, textarea, select') && (state.editing || state.id === 'new' || a.closest('.log-form, .attitudes, .cd-reason'));
  }

  // ---------------------------------------------------------------- events
  root.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.classList.contains('tab')) { history.replaceState(null, '', `#story/${b.dataset.tab}`); state.tab = b.dataset.tab; draw(); return; }
    if (b.classList.contains('edit')) { state.editing = true; draw(); return; }
    if (b.classList.contains('cancel-edit')) { state.editing = false; state.draft = null; draw(); return; }
    if (b.classList.contains('toggle-hidden')) return run(toggleHidden);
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
    if (t.classList.contains('show-hidden')) { state.showHidden = t.checked; draw(); }
  });
  root.addEventListener('input', e => {
    if (e.target.classList.contains('q')) {
      state.q = e.target.value;
      const pos = e.target.selectionStart;
      draw();
      const q = $('.q'); q.focus(); q.setSelectionRange(pos, pos);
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

  function reportBox(report) {
    const m = modal('Faction rolls', `${report.length ? `<ul class="small">${report.map(r => `<li>${esc(S.reportLine(r))}</li>`).join('')}</ul>` : '<p>No change to any countdown.</p>'}
      <div class="row end"><button class="primary ok">OK</button></div>`);
    m.el.querySelector('.ok').onclick = m.close;
  }

  draw();
  return {
    update: coll => {
      if (!['threads', 'gm_threads', 'npcs', 'gm_npcs', 'countdowns', 'gm_countdowns', 'trainers', 'locations', 'gm_locations', 'meta'].includes(coll)) return;
      if (editingNow()) return;
      draw();
    },
  };
}
