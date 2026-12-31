// Rumors (feature 8): the campaign's rumor list, drawing a rumor when the party asks around in a
// town, and the random rumor generator. The records are in people.js.
//
// #rumors              the list (the Story screen's Rumors tab)
// #rumors/<id|new>     a rumor
//
// Players see a rumor once it's been heard, and its truth only once the GM reveals it. Rumors not
// yet heard are in gm_rumors, and every truth is in gm_notes, so neither reaches a player's device.
// Drawing and generating are the GM's, and their rolls stay out of the shared roll log: they can
// name hidden places, hidden Pokemon and the truth. Anyone can add a rumor they've heard.
//
// Two generators: Random rumor (the spec's tables, filled in from the campaign's places, swarms,
// hidden Pokemon and NPCs) for plot leads, and Town gossip (the app's own tables, people.js) for
// everyday talk from a random local or around town, which needs nothing from the campaign.
import { esc, md, mdBlock, modal, confirmBox, toast } from '../ui.js';
import { newId } from '../backend.js';
import { roll } from '../dice.js';
import { shortDate } from '../days.js';
import { effectiveLists, fullOf, COLUMNS } from '../region.js';
import * as E from '../encounters.js';
import * as P from '../people.js';
import * as S from '../story.js';

const opt = (v, l, sel) => `<option value="${esc(v)}" ${sel ? 'selected' : ''}>${esc(l)}</option>`;
const STORY_TABS = [['threads', 'Threads'], ['people', 'People'], ['factions', 'Factions'], ['rumors', 'Rumors'], ['npcgen', 'Random NPC']];
const TOWNISH = ['city', 'town', 'poi', 'daycare'];


export function mount(root, ctx, param = '') {
  const camp = ctx.campaign;
  const owner = camp.isOwner;
  const state = {
    id: param || null, editing: param === 'new', draft: null,
    status: 'open', q: '', showHidden: true,
    town: localStorage.getItem(`utt:rumor-town:${camp.id}`) || '',
    drawn: null,      // { id } an unheard rumor drawn from the list
    gen: null,        // a generated rumor waiting to be kept
    note: '',
  };
  const run = fn => Promise.resolve().then(fn).catch(err => { console.error(err); toast(err.message || String(err), { error: true }); });

  // ---------------------------------------------------------------- campaign data
  const places = () => [...camp.all('locations'), ...(owner ? camp.all('gm_locations').map(p => ({ ...p, _hidden: true })) : [])]
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const placeOf = id => places().find(p => p.id === id) || null;
  const placeName = id => placeOf(id)?.name || '';
  const towns = () => places().filter(p => TOWNISH.includes(p.kind));
  const npcName = id => S.find(camp, 'npcs', id)?.doc.name || '';
  const rumors = () => S.listOf(camp, 'rumors');
  const gmOf = id => (owner ? camp.get('gm_notes', id) || {} : {});
  // A rumor players can't see is always "not yet heard": one badge says both, so the status badge is left out then.
  const hiddenBadge = h => (h ? ' <span class="badge warn">🔒 Not yet heard</span>' : '');
  const statusBadge = (r, hidden) => (hidden ? '' : `<span class="badge ${r.status === 'following' ? 'safe' : 'muted'}">${esc(P.rumorStatus(r.status))}</span>`);
  // who it came from: an NPC on the list (if this person can see them), else the gossip's speaker
  const fromText = r => npcName(r.heardFrom) || r.sourceText || '';

  // ---------------------------------------------------------------- the generator's view of the campaign
  const clean = s => String(s || '').replace(/^[^\p{L}\p{N}"]+/u, '').trim().toLowerCase();
  /** Every place a nearby-list entry names: "Wildplain (The Haze Ranges, Route 22)" names three. */
  function namedPlaces(entries) {
    const byName = new Map(places().map(p => [clean(p.name), p]));
    const out = new Map();
    for (const e of entries || []) {
      const m = String(e).match(/^(.*?)\s*\((.*)\)\s*$/);
      for (const n of m ? [m[1], ...m[2].split(',')] : [e]) {
        const p = byName.get(clean(n)) || byName.get(clean(n).replace(/^the /, ''));
        if (p) out.set(p.id, p);
      }
    }
    return [...out.values()];
  }
  function nearbyOf(here) {
    if (!here) return [];
    const n = (owner && camp.get('gm_notes', here.id)?.nearby) || here.nearby || {};
    const list = namedPlaces([...(n.towns || []), ...(n.places || [])]);
    for (const r of places()) if ((r.route?.ends || []).includes(here.id) && !list.some(x => x.id === r.id)) list.push(r);
    return list.filter(p => p.id !== here.id);
  }
  function genCtx() {
    const here = placeOf(state.town);
    const nearby = nearbyOf(here);
    const full = fullOf(camp);
    const hiddenPokemon = [];
    for (const p of [here, ...nearby].filter(Boolean)) {
      const lists = effectiveLists(p, camp.all('biomes'), camp.all('swarms'), full).lists;
      const seen = new Set();
      for (const [c] of COLUMNS) for (const s of lists?.[c] || []) {
        if (s?.species && !s.visible && !seen.has(s.species)) { seen.add(s.species); hiddenPokemon.push({ species: s.species, placeId: p.id, placeName: p.name }); }
      }
    }
    return {
      here, nearby, hiddenPokemon,
      places: camp.all('locations').filter(p => [...TOWNISH, 'route'].includes(p.kind)),
      hidden: owner ? camp.all('gm_locations').map(p => ({ ...p, _hidden: true })) : [],
      swarms: camp.all('swarms').filter(s => s.active).map(s => ({ ...s, placeName: placeName(s.routeId) || 'a route' })),
      npcs: S.listOf(camp, 'npcs'),
    };
  }
  /** The GM's dice: never in the shared roll log (they can give away the truth or hidden places). */
  const secretly = fn => fn(E.recorder(roll).d);

  // ---------------------------------------------------------------- list
  function tabs() {
    return `<div class="chips" role="tablist">${STORY_TABS.map(([k, l]) => k === 'rumors'
      ? `<span class="chip tab on" role="tab" aria-selected="true">${l}</span>`
      : `<a class="chip tab" role="tab" aria-selected="false" href="${k === 'npcgen' ? '#npcgen' : `#story/${k}`}">${l}</a>`).join('')}</div>`;
  }

  function listPage() {
    const q = state.q.trim().toLowerCase();
    const list = rumors()
      .filter(r => state.showHidden || !r._hidden)
      .filter(r => state.status === 'all' || (state.status === 'open' ? r.status !== 'resolved' : (r.status || 'heard') === state.status))
      .filter(r => !q || [r.text, r.pointsText, placeName(r.where), fromText(r)].join(' ').toLowerCase().includes(q))
      .sort((a, b) => (a._hidden - b._hidden) || String(b.heardOn || b.created || '').localeCompare(String(a.heardOn || a.created || '')));
    const heard = rumors().filter(r => !r._hidden).length;
    return { ask: owner ? `<div class="st-head"><span class="lbl grow">Hear a rumor</span><button class="key small-key edit-tables">Tables…</button><a class="key small-key" href="#rumors/new">+ I heard one</a></div>
      ${askPanel()}` : '', list: `<div class="st-head"><span class="lbl grow">Rumors · ${heard} heard</span>${owner ? '' : '<a class="key small-key" href="#rumors/new">+ I heard one</a>'}</div>
      <div class="rm-filters"><input type="search" class="q" placeholder="Search rumors" value="${esc(state.q)}" aria-label="Search">
        <select class="f-status" aria-label="Status">${[['open', 'Not resolved'], ['all', 'All'], ...P.RUMOR_STATUS.filter(s => owner || s[0] !== 'unheard')].map(([k, l]) => opt(k, l, k === state.status)).join('')}</select>
        ${owner ? `<label class="check small"><input type="checkbox" class="show-hidden" ${state.showHidden ? 'checked' : ''}> Not yet heard too</label>` : ''}</div>
      <div class="rm-cells">${list.map(r => `<a class="tile rm-cell ${r._hidden ? 'hid' : ''}" href="#rumors/${esc(r.id)}">
        <span class="rm-text">“${esc(r.text || 'A rumor')}”</span>
        <span class="st-row small"><span class="muted grow">${esc([placeName(r.where) || 'Regional', fromText(r) ? `from ${fromText(r)}` : '', r.heardOn ? shortDate(r.heardOn) : ''].filter(Boolean).join(' · '))}</span>
          ${statusBadge(r, r._hidden)}${hiddenBadge(r._hidden)}${truthBadge(r)}</span></a>`).join('')
        || `<p class="muted small">${owner ? 'No rumors here. Draw or roll one, add one, or import the Tasmere rumors (Story → Import).' : 'No rumors heard yet. Add one when your trainer hears something.'}</p>`}</div>` };
  }

  function truthBadge(r) {
    const t = r.truthShown ? r.truth : owner ? gmOf(r.id).truth : '';
    if (!t) return owner && !r.truthShown ? ' <span class="badge muted" title="Only you see this">Truth not set</span>' : '';
    const tone = t === 'true' ? 'safe' : t === 'false' ? 'unsafe' : 'warn';
    return ` <span class="badge ${tone}" title="${r.truthShown ? 'Revealed to players' : 'Only you see this'}">${r.truthShown ? '' : '🔒 '}${esc(P.truthName(t))}</span>`;
  }

  // ---------------------------------------------------------------- asking around (owner)
  function askPanel() {
    const ts = towns();
    return `<div class="rm-ask"><span class="lbl">Ask around in</span>
        <select class="ask-town" aria-label="Town"><option value="">— pick a town —</option>${ts.map(p => opt(p.id, p.name + (p._hidden ? ' (hidden)' : ''), p.id === state.town)).join('')}</select>
        <button class="primary draw" ${state.town ? '' : 'disabled'}>Draw a rumor</button></div>
      ${state.note ? `<p class="small">${esc(state.note)}</p>` : ''}
      ${state.drawn ? drawnCard() : ''}${state.gen ? genCard() : ''}
      <div class="two-in"><button class="key generate">Random rumor</button><button class="key gossip">Town gossip</button></div>
      <details class="small muted"><summary>How these work</summary><p>Drawing takes an unheard rumor from this town's list, then from the regional list (rumors with no town). With both empty, it rolls a random one.
        <strong>Random rumor</strong> is a plot lead from the rumor tables, filled in from this campaign. <strong>Town gossip</strong> is everyday talk from a random local or around town. These rolls stay out of the shared roll log.</p></details>`;
  }

  function drawnCard() {
    const f = S.find(camp, 'rumors', state.drawn);
    if (!f) return '';
    const r = f.doc, g = gmOf(r.id);
    return `<div class="lcd rm-drawn"><div class="lbl">Just drawn · GM only until shared</div><p><strong>“${esc(r.text)}”</strong></p>
      <p class="small">${esc([placeName(r.where) || 'Regional', fromText(r) ? `from ${fromText(r)}` : '', r.pointsText].filter(Boolean).join(' · '))} · Truth: ${esc(P.truthName(g.truth))} (only you see this)</p>
      <div class="row wrap end"><button class="draw">Draw another</button><a class="button-like" href="#rumors/${esc(r.id)}">Open</a><button class="primary hear" data-id="${esc(r.id)}">They hear it</button></div></div>`;
  }

  function genCard() {
    const g = state.gen;
    const rr = (k, l) => `<button class="icon small regen" data-k="${k}" aria-label="Reroll ${esc(l)}" title="Reroll ${esc(l)}">↻</button>`;
    if (g.kind === 'gossip') return `<div class="lcd rm-drawn"><div class="lbl">Just rolled · GM only until shared</div><form class="form gen-form">
      <p class="small"><strong>Town gossip</strong>${state.town ? ` in ${esc(placeName(state.town))}` : ''}</p>
      <dl class="fields small">
        <dt>Who says it</dt><dd>${esc(g.sourceText)} <span class="muted">(d10 ${esc(g.rolls.who)}${g.who ? ': a local' : ': around town'})</span> ${rr('who', 'who says it')}</dd>
        <dt>Subject</dt><dd>${esc(g.subject)} <span class="muted">(d20 ${esc(g.rolls.subject)})</span> ${rr('subject', 'the subject')}</dd>
        <dt>What</dt><dd>${esc(g.what)} <span class="muted">(d6 ${esc(g.rolls.what)})</span> ${rr('what', 'what')}</dd>
        <dt>Truth</dt><dd>${esc(P.truthName(g.truth))} <span class="muted">(d6 ${esc(g.rolls.truth)}, only you see this)</span> ${rr('truth', 'the truth')}</dd>
      </dl>
      <label>As the party hears it <textarea name="text" rows="2">${esc(g.text)}</textarea></label>
      <div class="row wrap end"><button type="button" class="discard-gen">Discard</button><button type="button" class="keep-gen">Keep for later (not heard yet)</button><button class="primary">They hear it</button></div></form></div>`;
    return `<div class="lcd rm-drawn"><div class="lbl">Just rolled · GM only until shared</div><form class="form gen-form">
      <dl class="fields small">
        <dt>Source</dt><dd>${esc(g.source)} <span class="muted">(d20 ${esc(g.rolls.source)})</span> ${rr('source', 'the source')}</dd>
        <dt>Subject</dt><dd>${esc(g.subjectText)}${g.subjectText !== g.subject ? ` <span class="muted">(${esc(g.subject)})</span>` : ''} <span class="muted">(d20 ${g.rolls.subject ?? '—'})</span> ${rr('subject', 'the subject')}</dd>
        <dt>Detail</dt><dd>${esc(g.detail)} <span class="muted">(d20 ${esc(g.rolls.detail)})</span> ${rr('detail', 'the detail')}</dd>
        <dt>Where</dt><dd>${esc(P.WHERE_LABEL[g.whereKind])}: ${g.place ? `${esc(g.place.name)}${g.place.hidden ? ' 🔒' : ''}` : 'nowhere to pick'} <span class="muted">(d6 ${esc(g.rolls.where)})</span> ${rr('where', 'where')}</dd>
        <dt>Truth</dt><dd>${esc(P.truthName(g.truth))} <span class="muted">(d6 ${esc(g.rolls.truth)}, only you see this)</span> ${rr('truth', 'the truth')}</dd>
      </dl>
      <label>As the party hears it <textarea name="text" rows="2">${esc(g.text)}</textarea></label>
      <div class="row wrap end"><button type="button" class="discard-gen">Discard</button><button type="button" class="keep-gen">Keep for later (not heard yet)</button><button class="primary">They hear it</button></div></form></div>`;
  }

  async function draw1() {
    if (!state.town) return;
    localStorage.setItem(`utt:rumor-town:${camp.id}`, state.town);
    const unheard = camp.all('gm_rumors').filter(r => r.id !== state.drawn);
    const pool = P.drawPool(unheard, state.town);
    state.gen = null;
    if (pool.list.length) {
      const pick = secretly(d => pool.list[P.pickIndex(pool.list.length, d, 'which rumor') - 1]);
      state.drawn = pick.id;
      state.note = pool.from === 'town' ? `From ${placeName(state.town)}'s rumors (${pool.list.length} not yet heard).` : `${placeName(state.town)} has no unheard rumors, so this is from the regional list (${pool.list.length}).`;
    } else {
      state.drawn = null;
      state.note = `No unheard rumors in ${placeName(state.town)} or the regional list, so here's a random one.`;
      generate();
    }
  }
  /** Town gossip: the app's own tables, and the campaign's NPC tables for the local's name and role. */
  function gossip(keepPart) {
    const keep = keepPart && state.gen ? { ...state.gen } : {};
    if (keepPart) { delete keep[keepPart]; if (keepPart === 'who') { delete keep.who; delete keep.around; } if (keepPart === 'subject') delete keep.what; }
    state.gen = secretly(d => P.rollGossip(P.tablesOf(camp).npc, d, keepPart ? keep : {}));
    if (!keepPart) state.drawn = null;
  }
  function generate(keepPart) {
    if (keepPart && state.gen?.kind === 'gossip') return gossip(keepPart);
    const keep = keepPart && state.gen ? { ...state.gen } : {};
    if (keepPart) {
      delete keep[keepPart];
      if (keepPart === 'subject') { delete keep.subjectText; delete keep.subjectPoint; }
      if (keepPart === 'where') { delete keep.whereKind; delete keep.place; }
    }
    state.gen = secretly(d => P.rollRumor(P.tablesOf(camp), genCtx(), d, keepPart ? keep : {}));
    if (!keepPart) state.drawn = null;
  }

  async function hear(id) {
    const f = S.find(camp, 'rumors', id);
    if (!f) return;
    const r = { ...f.doc, status: 'heard', heardOn: camp.today(), where: f.doc.where || state.town || '' };
    await camp.put('rumors', r, 'A rumor was heard');
    if (f.coll !== 'rumors') await camp.del(f.coll, id, 'A rumor was heard');
    state.drawn = null; state.note = '';
    toast('Players can see it now. Its truth stays hidden until you reveal it.');
  }
  async function keepGen(heard, text) {
    const g = state.gen;
    const { rec, gm } = P.rumorFromRoll(camp, { ...g, text: text.trim() || g.text }, { here: state.town });
    rec.id = newId();
    if (heard) Object.assign(rec, { status: 'heard', heardOn: camp.today() });
    await camp.put('gm_notes', { id: rec.id, ...gm }, 'Rumor: GM notes');
    await camp.put(heard ? 'rumors' : 'gm_rumors', rec, heard ? 'A rumor was heard' : 'New rumor (not yet heard)');
    state.gen = null; state.note = '';
    toast(heard ? 'Players can see it now. Its truth stays hidden until you reveal it.' : 'Kept on the list, hidden from players.');
  }

  // ---------------------------------------------------------------- a rumor
  function rumorPage() {
    const f = state.id === 'new' ? null : S.find(camp, 'rumors', state.id);
    if (state.id !== 'new' && !f) return `<section class="card"><a href="#rumors" class="back-link">← Rumors</a><p>That rumor is gone, or you haven't heard it yet.</p></section>`;
    const r = (state.editing && state.draft) || f?.doc || state.draft || (state.draft = P.blankRumor(camp, owner ? {} : { heardOn: camp.today() }));
    const g = f ? gmOf(f.doc.id) : {};
    if (state.editing || !f) return rumorForm(r, f, g);
    const thread = r.threadId ? S.find(camp, 'threads', r.threadId) : null;
    const pts = (r.points || []).map(p => p.kind === 'npc' ? `<a href="#story/npc/${esc(p.id)}">${esc(p.name)}</a>` : p.kind === 'place' || p.kind === 'swarm' || p.kind === 'pokemon' ? `${p.kind === 'place' ? `<a href="#region/${esc(p.id)}">${esc(p.name)}</a>` : esc(p.name)}` : esc(p.name));
    return `<section class="card">
      <header class="row wrap"><a href="#rumors" class="back-link">← Rumors</a><h1>Rumor</h1>${statusBadge(r, f.hidden)}${hiddenBadge(f.hidden)}${truthBadge({ ...r, id: f.doc.id })}</header>
      ${f.hidden ? '<p class="note warn-note">🔒 Players can\'t see this until they hear it.</p>' : ''}
      <p class="lead">${md(r.text)}</p>
      <dl class="fields">
        ${r.where ? `<dt>Heard in</dt><dd><a href="#region/${esc(r.where)}">${esc(placeName(r.where) || '?')}</a></dd>` : '<dt>Heard in</dt><dd>Anywhere in the region</dd>'}
        ${npcName(r.heardFrom) ? `<dt>From</dt><dd><a href="#story/npc/${esc(r.heardFrom)}">${esc(npcName(r.heardFrom))}</a></dd>` : r.sourceText ? `<dt>From</dt><dd>${esc(r.sourceText)}</dd>` : ''}
        ${pts.length || r.pointsText ? `<dt>Points to</dt><dd>${[...pts, r.pointsText ? esc(r.pointsText) : ''].filter(Boolean).join(', ')}</dd>` : ''}
        ${r.heardOn ? `<dt>Heard on</dt><dd>${esc(shortDate(r.heardOn))}</dd>` : ''}
        ${thread ? `<dt>Thread</dt><dd><a href="#story/thread/${esc(thread.doc.id)}">${esc(thread.doc.title)}</a></dd>` : ''}
        ${r.truthShown ? `<dt>Truth</dt><dd><strong>${esc(P.truthName(r.truth))}</strong></dd>` : ''}
      </dl>
      ${owner ? `<section class="gm-block"><h3>GM only <span class="badge">Players can't see this</span></h3>
        <div class="row wrap"><label>Truth <select class="set-truth"><option value="">Not set</option>${P.TRUTHS.map(([k, l]) => opt(k, l, k === g.truth)).join('')}</select></label>
          ${g.truth ? `<button class="reveal-truth">${r.truthShown ? 'Hide the truth again' : 'Reveal the truth to players'}</button>` : ''}</div>
        ${g.text ? `<div class="md small">${mdBlock(g.text)}</div>` : ''}</section>` : ''}
      <div class="row wrap end">
        ${f.hidden ? '' : `<label>Status <select class="set-status">${P.RUMOR_STATUS.filter(s => s[0] !== 'unheard').map(([k, l]) => opt(k, l, k === r.status)).join('')}</select></label>`}
        ${!thread && !f.hidden ? '<button class="follow">Follow it (open a thread)</button>' : ''}
        <button class="edit">Edit</button>
        ${owner ? `<button class="toggle-heard">${f.hidden ? 'Players have heard it' : 'Hide from players'}</button>` : ''}
        ${owner || !f.hidden ? '<button class="danger del">Delete</button>' : ''}</div>
    </section>`;
  }

  function rumorForm(r, f, g) {
    const npcList = S.listOf(camp, 'npcs').filter(n => n.kind !== 'faction').sort((a, b) => String(a.name).localeCompare(String(b.name)));
    return `<section class="card"><header class="row wrap"><a href="${f ? `#rumors/${esc(f.doc.id)}` : '#rumors'}" class="back-link">← Rumors</a><h1>${f ? 'Edit rumor' : 'New rumor'}</h1></header>
      <form class="form rumor-form">
        <label>What's said <textarea name="text" rows="3" required>${esc(r.text)}</textarea></label>
        <div class="two"><label>Heard in <select name="where"><option value="">Anywhere (regional)</option>${places().map(p => opt(p.id, p.name + (p._hidden ? ' (hidden)' : ''), p.id === r.where)).join('')}</select></label>
          <label>Heard from <select name="heardFrom"><option value="">—</option>${npcList.map(n => opt(n.id, n.name + (n._hidden ? ' (hidden)' : ''), n.id === r.heardFrom)).join('')}</select></label></div>
        <label>Points to <input name="pointsText" value="${esc(r.pointsText || '')}" maxlength="300" placeholder="A place, an NPC, a Pokemon, a villain plan…"></label>
        ${owner ? `<fieldset class="gm-block"><legend>GM only</legend>
          <label>Truth <select name="truth"><option value="">Not set</option>${P.TRUTHS.map(([k, l]) => opt(k, l, k === g.truth)).join('')}</select></label>
          <label>GM notes <textarea name="gmText" rows="2">${esc(g.text || '')}</textarea></label>
          ${f ? '' : '<label class="check"><input type="checkbox" name="unheard"> Not heard yet (hidden from players)</label>'}</fieldset>` : '<p class="muted small">The GM decides whether it\'s true.</p>'}
        <div class="row end">${f ? '<button type="button" class="cancel-edit">Cancel</button>' : '<a class="button-like" href="#rumors">Cancel</a>'}<button class="primary">Save</button></div></form></section>`;
  }

  async function saveRumor(form) {
    const fd = new FormData(form);
    const v = k => (fd.get(k) ?? '').toString().trim();
    const f = state.id === 'new' ? null : S.find(camp, 'rumors', state.id);
    const r = { ...(f ? f.doc : state.draft) };
    Object.assign(r, { text: v('text'), where: v('where'), heardFrom: v('heardFrom'), pointsText: v('pointsText') });
    if (!r.text) return;
    if (!f) {
      r.id = newId();
      const unheard = owner && fd.has('unheard');
      Object.assign(r, { status: unheard ? 'unheard' : 'heard', heardOn: unheard ? '' : camp.today() });
    }
    const coll = f ? f.coll : r.status === 'unheard' ? 'gm_rumors' : 'rumors';
    await camp.put(coll, S.saveable(r), f ? 'Rumor edited' : coll === 'gm_rumors' ? 'New rumor (not yet heard)' : 'A rumor was heard');
    if (owner) {
      const old = camp.get('gm_notes', r.id) || {};
      const g = { ...old, id: r.id, truth: v('truth'), text: v('gmText') };
      if (g.truth !== (old.truth || '') || g.text !== (old.text || '')) await camp.put('gm_notes', g, 'Rumor: GM notes');
      if (r.truthShown && g.truth !== r.truth) await camp.put(coll, { ...S.saveable(r), truth: g.truth }, 'Rumor: truth revealed');
    }
    state.draft = null; state.editing = false;
    if (!f) location.hash = `#rumors/${r.id}`; else draw();
  }

  async function follow() {
    const f = S.find(camp, 'rumors', state.id);
    if (!f) return;
    const r = f.doc;
    const npcs = [...new Set([r.heardFrom, ...(r.points || []).filter(p => p.kind === 'npc').map(p => p.id)].filter(id => id && S.find(camp, 'npcs', id)))];
    const places_ = [...new Set([r.where, ...(r.points || []).filter(p => p.kind === 'place').map(p => p.id)].filter(id => id && placeOf(id)))];
    const t = S.blankThread(camp, { id: newId(), kind: 'rumor', title: r.text.length > 90 ? `${r.text.slice(0, 87)}…` : r.text, npcs, places: places_,
      notes: `Following a rumor${r.where ? ` heard in ${placeName(r.where)}` : ''}: ${r.text}${r.pointsText ? `\n\nPoints to: ${r.pointsText}` : ''}` });
    t.log = [S.logEntry(camp, { kind: 'status', text: 'Opened from a rumor' })];
    // a thread pointing at a hidden NPC or place would give it away: those links stay off
    t.npcs = t.npcs.filter(id => !S.find(camp, 'npcs', id)?.hidden);
    t.places = t.places.filter(id => !placeOf(id)?._hidden);
    await camp.put('threads', S.saveable(t), `New thread: ${t.title}`);
    await camp.put(f.coll, { ...r, status: 'following', threadId: t.id }, 'Rumor: being followed');
    toast('Thread opened.');
    location.hash = `#story/thread/${t.id}`;
  }

  function editTables() {
    const T = P.tablesOf(camp).rumor;
    const m = modal('Rumor generator tables', `<form class="form">
      <p class="muted small">One line per d20 result, 20 lines each. Read as one sentence: <em>[Source] says [subject] [detail]</em>. A subject that mentions
        <strong>swarm</strong>, <strong>hidden on a nearby route</strong>, <strong>NPC from the list</strong>, <strong>gym leader</strong> or <strong>rival</strong> fills in from the campaign.
        The Where and Truth d6 aren't editable: the app acts on them.</p>
      ${P.RUMOR_COLUMNS.map(([k, l]) => `<label>${esc(l)} <textarea name="${k}" rows="6">${esc(T[k].join('\n'))}</textarea></label>`).join('')}
      <p class="neg err" role="alert"></p>
      <div class="row end"><button type="button" class="reset">Back to the defaults</button><button type="button" class="cancel">Cancel</button><button class="primary">Save</button></div></form>`);
    m.el.querySelector('.modal').classList.add('wide');
    const form = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    m.el.querySelector('.reset').onclick = () => run(async () => {
      if (!await confirmBox('Default tables', 'Put the rumor tables back to the defaults?', { yes: 'Reset' })) return;
      const { rumor, ...rest } = camp.get('meta', 'storyTables') || {};
      await camp.put('meta', { ...rest, id: 'storyTables' }, 'Rumor generator tables reset');
      m.close();
    });
    form.onsubmit = e => {
      e.preventDefault();
      const rumor = {};
      for (const [k, l] of P.RUMOR_COLUMNS) {
        const r = P.parseColumn(form[k].value, l);
        if (!r.ok) { form.querySelector('.err').textContent = r.error; return; }
        rumor[k] = r.rows;
      }
      run(async () => {
        const s = camp.get('meta', 'storyTables') || {};
        await camp.put('meta', { ...s, id: 'storyTables', rumor }, 'Rumor generator tables');
        m.close(); toast('Tables saved.');
      });
    };
  }

  // ---------------------------------------------------------------- drawing and events
  function draw(force) {
    const a = document.activeElement;
    if (!force && a && root.contains(a) && a.matches('input, textarea, select') && (state.editing || state.id === 'new' || a.closest('.gen-form'))) return;
    if (state.id) { root.innerHTML = rumorPage(); return; }
    // the list: hearing a rumor (GM) | the rumors heard. Random NPC is its own Story tab (#npcgen).
    const page = listPage();
    if (!root.querySelector(':scope > .rumor-dash')) {
      root.innerHTML = `<div class="st-bar rm-bar">${tabs()}</div><div class="rumor-dash ${owner ? '' : 'solo'}">${owner ? '<section class="scr rm-ask-col"></section>' : ''}<section class="scr rm-col"></section></div>`;
    }
    if (owner) root.querySelector('.rm-ask-col').innerHTML = page.ask;
    root.querySelector('.rm-col').innerHTML = page.list;
  }

  root.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.classList.contains('draw')) return run(async () => { await draw1(); draw(true); });
    if (b.classList.contains('generate')) { state.note = ''; generate(); draw(true); return; }
    if (b.classList.contains('gossip')) { state.note = ''; gossip(); draw(true); return; }
    if (b.classList.contains('regen')) { generate(b.dataset.k); draw(true); return; }
    if (b.classList.contains('discard-gen')) { state.gen = null; state.note = ''; draw(true); return; }
    if (b.classList.contains('keep-gen')) return run(async () => { await keepGen(false, b.closest('form').text.value); draw(true); });
    if (b.classList.contains('hear')) return run(async () => { await hear(b.dataset.id); draw(true); });
    if (b.classList.contains('edit-tables') && owner) return editTables();
    if (b.classList.contains('edit')) { state.editing = true; state.draft = null; draw(true); return; }
    if (b.classList.contains('cancel-edit')) { state.editing = false; state.draft = null; draw(true); return; }
    if (b.classList.contains('follow')) return run(follow);
    if (b.classList.contains('reveal-truth')) return run(async () => {
      const f = S.find(camp, 'rumors', state.id);
      const g = gmOf(state.id);
      const shown = !f.doc.truthShown;
      const { truth, ...rest } = f.doc;
      await camp.put(f.coll, shown ? { ...rest, truthShown: true, truth: g.truth } : { ...rest, truthShown: false }, shown ? 'Rumor: truth revealed' : 'Rumor: truth hidden again');
    });
    if (b.classList.contains('toggle-heard')) return run(async () => {
      const f = S.find(camp, 'rumors', state.id);
      if (f.hidden) await hear(state.id);
      else {
        await camp.put('gm_rumors', { ...f.doc, status: 'unheard' }, 'Rumor hidden from players');
        await camp.del('rumors', state.id, 'Rumor hidden from players');
      }
    });
    if (b.classList.contains('del')) return run(async () => {
      const f = S.find(camp, 'rumors', state.id);
      if (!f || !await confirmBox('Delete', 'Delete this rumor? You can undo it from the History screen.', { yes: 'Delete', danger: true })) return;
      await camp.del(f.coll, f.doc.id, f.hidden ? 'Deleted a rumor (not yet heard)' : 'Deleted a rumor');
      if (camp.get('gm_notes', f.doc.id)) await camp.del('gm_notes', f.doc.id, 'Deleted a rumor\'s GM notes');
      location.hash = '#rumors';
    });
  });
  root.addEventListener('change', e => {
    const t = e.target;
    if (t.classList.contains('ask-town')) { state.town = t.value; state.drawn = null; state.note = ''; localStorage.setItem(`utt:rumor-town:${camp.id}`, t.value); draw(true); }
    if (t.classList.contains('f-status')) { state.status = t.value; draw(true); }
    if (t.classList.contains('show-hidden')) { state.showHidden = t.checked; draw(true); }
    if (t.classList.contains('set-status')) run(async () => { const f = S.find(camp, 'rumors', state.id); await camp.put(f.coll, { ...f.doc, status: t.value }, `Rumor: ${P.rumorStatus(t.value).toLowerCase()}`); });
    if (t.classList.contains('set-truth')) run(async () => {
      const f = S.find(camp, 'rumors', state.id);
      await camp.put('gm_notes', { ...gmOf(state.id), id: state.id, truth: t.value }, 'Rumor: truth set');
      if (f.doc.truthShown) await camp.put(f.coll, { ...f.doc, truth: t.value }, 'Rumor: truth revealed');
      draw(true);
    });
  });
  root.addEventListener('input', e => {
    if (e.target.classList.contains('q')) {
      state.q = e.target.value;
      const pos = e.target.selectionStart;
      draw(true);
      const q = root.querySelector('.q'); if (q) { q.focus(); q.setSelectionRange(pos, pos); }
    }
  });
  root.addEventListener('submit', e => {
    e.preventDefault();
    const form = e.target;
    if (form.classList.contains('rumor-form')) run(() => saveRumor(form));
    if (form.classList.contains('gen-form')) run(async () => { await keepGen(true, form.text.value); draw(true); });
  });

  draw(true);
  return {
    update(coll) {
      if (['rumors', 'gm_rumors', 'gm_notes', 'npcs', 'gm_npcs', 'threads', 'locations', 'gm_locations', 'meta'].includes(coll)) draw();
    },
  };
}
