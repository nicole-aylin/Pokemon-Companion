// Region builder (feature 18): towns, places, routes, railways, ferries, regions and biomes,
// and the wild Pokemon on each route.
//
// Everyone in the campaign can look things up and edit what they can see. Only the owner sees
// hidden places and GM notes, hides or reveals places, and deletes things.
//
// Wild Pokemon lists are the GM's (region.js): only the owner sees them in full and changes them.
// Players see the Pokemon the GM has made visible, and "?" for the rest.
import { esc, opt, md, modal, confirmBox, toast, reportError } from '../ui.js';
import { newId, uploadsOn, uploadFile, deleteFile, firebaseEnabled } from '../backend.js';
import * as X from '../chat-extras.js';
import {
  KINDS, GROUPS, COLUMNS, emptyLists, loadDex, checkSlot, effectiveLists, findPlace, placeName,
  fullOf, listCounts, saveLists, dropLists, setLocalPlaceVisible, mergeImport, saveMerge,
} from '../region.js';
import * as TR from '../travel.js';
import * as HF from './hexflower.js';
import { season as seasonOf } from '../days.js';
import * as W from '../weather.js';
import { notesFor } from './notes.js';
import { settingOf } from '../rules.js';
import { asDataUrl } from '../sprites.js';
import { visibleList } from '../store.js';
import { pkIcon } from '../icons.js';
// a slot's marks (region.js) with the Master Ball for Ultra Rare or Pseudo-legendary
const marksHtml = m => esc(m || '').replace('★', pkIcon('tm-rare', 14, 'Ultra Rare or Pseudo-legendary'));

export function mount(root, ctx, param = '') {
  const camp = ctx.campaign;
  const owner = camp.isOwner;
  const setting = settingOf(camp);
  const state = { group: 'towns', q: '', region: '', showHidden: true, sel: null };   // sel: { kind: 'place'|'biome', id }
  let pane = null;   // the place or biome shown in the middle of the screen: a sheet that lives in the page
  const narrow = () => matchMedia('(max-width: 899px)').matches;
  let dex = new Map();
  let openSheet = null;   // { kind: 'place'|'biome'|'region', id, el, close, edit }

  // ---------------------------------------------------------------- data helpers
  const regions = () => camp.all('regions').sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.name ?? '').localeCompare(String(b.name ?? '')));
  const biomes = () => camp.all('biomes');
  const swarms = () => camp.all('swarms');
  const restricted = () => camp.get('meta', 'restricted')?.list || [];
  const full = fullOf(camp);   // id → the GM's full list (owner only)
  const listsOf = doc => (doc ? full(doc.id) || doc.lists || null : null);
  const clone = v => JSON.parse(JSON.stringify(v));
  const isHidden = id => !camp.data.get('locations').has(id) && camp.data.get('gm_locations')?.has(id);
  const collOf = id => (isHidden(id) ? 'gm_locations' : 'locations');
  const places = () => {
    return visibleList(camp, 'locations').filter(p => !p._hidden || state.showHidden);
  };
  const regionName = id => camp.get('regions', id)?.name || '';
  const biomeName = id => camp.get('biomes', id)?.name || '';
  // routes by number, everything else by name
  const sortPlaces = (a, b) => (a.kind === 'route' && b.kind === 'route' && (a.number ?? 9999) - (b.number ?? 9999)) || String(a.name ?? '').localeCompare(String(b.name ?? ''));

  // ---------------------------------------------------------------- list screen
  function render() {
    const regs = regions();
    root.innerHTML = `<div class="region-dash">
      <section class="scr rg-list">
        <input type="search" class="q rg-q" placeholder="Search places" aria-label="Search places" value="${esc(state.q)}">
        <div class="chips" role="tablist" aria-label="What to show">
          ${GROUPS.map(([k, label]) => `<button class="chip ${state.group === k ? 'on' : ''}" data-g="${k}" role="tab" aria-selected="${state.group === k}">${label}</button>`).join('')}</div>
        <div class="rg-filters"><select class="reg" aria-label="Region"><option value="">All of ${esc(camp.record.region || 'the region')}</option>
            ${regs.map(r => `<option value="${esc(r.id)}" ${state.region === r.id ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>
          ${owner ? `<label class="check small"><input type="checkbox" class="show-hidden" ${state.showHidden ? 'checked' : ''}> Hidden too</label>` : ''}</div>
        <div class="results rg-items"></div>
        <span class="spacer-v"></span>
        <button class="primary add">+ Add a place, route or biome…</button>
        ${owner ? '<button class="key import-region">Import a region file…</button>' : ''}
      </section>
      <section class="scr rg-detail"><header class="sr-only"><h2></h2></header><div class="sheet-body"></div></section>
      <section class="scr rg-here"></section>
    </div>`;
    const dash = root.querySelector('.region-dash');
    pane = { inline: true, el: dash, kind: state.sel?.kind || 'place', id: state.sel?.id || null, edit: false,
      close() { state.sel = null; pane.id = null; renderResults(); fillSheet({}, pane); } };
    bindSheet(dash);
    renderResults();
  }

  /** Shows a place or biome in the middle panel (a modal on nothing: it's the page). */
  function select(kind, id, { scroll = true } = {}) {
    state.sel = id ? { kind, id } : null;
    if (kind === 'biome') state.group = 'biomes';
    else if (id) { const g = KINDS[findPlace(camp, id)?.kind]?.group; if (g && g !== state.group) state.group = g; }
    if (!pane) return;
    pane.kind = kind; pane.id = id; pane.edit = false;
    root.querySelectorAll('[data-g]').forEach(b => { b.classList.toggle('on', b.dataset.g === state.group); b.setAttribute('aria-selected', b.dataset.g === state.group); });
    renderResults();
    if (scroll && narrow()) root.querySelector('.rg-detail')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function renderResults() {
    const q = state.q.trim().toLowerCase();
    const box = root.querySelector('.results');
    if (!box) return;
    const sel = state.sel;
    if (state.group === 'biomes') {
      const regs = regions().filter(r => !state.region || r.id === state.region);
      const bs = biomes().filter(b => !q || b.name.toLowerCase().includes(q));
      const noRegion = bs.filter(b => !camp.get('regions', b.regionId));
      box.innerHTML = regs.map(r => {
        const list = bs.filter(b => b.regionId === r.id);
        if (q && !list.length) return '';
        return `<div class="rg-group"><div class="lbl-row"><span class="lbl">${esc(r.name)}</span><button class="link small edit-region" data-id="${esc(r.id)}">Edit</button></div>
          ${list.map(biomeRow).join('') || '<p class="muted small">No biomes yet.</p>'}</div>`;
      }).join('') + (noRegion.length && !state.region ? `<div class="rg-group"><div class="lbl">No region</div>${noRegion.map(biomeRow).join('')}</div>` : '')
        || '<p class="muted small">No regions or biomes yet. Use <strong>+ Add</strong> to make one, or <strong>Import a region file</strong>.</p>';
    } else {
      const list = places()
        .filter(p => KINDS[p.kind]?.group === state.group)
        .filter(p => !state.region || p.regionId === state.region)
        .filter(p => !q || p.name.toLowerCase().includes(q))
        .sort(sortPlaces);
      box.innerHTML = list.length ? list.map(placeRow).join('')
        : `<p class="muted small">${q || state.region ? 'Nothing matches.' : 'Nothing here yet. Use <strong>+ Add</strong> to make one.'}</p>`;
      if (!sel && !narrow() && list.length && pane) { state.sel = { kind: 'place', id: list[0].id }; pane.kind = 'place'; pane.id = list[0].id; box.querySelector('.open-place')?.classList.add('sel'); }
    }
    if (pane) fillSheet({}, pane);
  }

  function placeRow(p) {
    const flags = [];
    if (p._hidden) flags.push('Hidden');
    if (p.services?.gym) flags.push(`${esc(p.services.gym.type)} Gym`);
    if (p.kind === 'route' && swarms().some(s => s.routeId === p.id && s.active)) flags.push('Swarm');
    if (p.kind === 'route' && p.route && !p.route.safe) flags.push('Unsafe');
    if (p.id === W.partyPlaceId(camp)) flags.push('Party here');
    const on = state.sel?.kind === 'place' && state.sel.id === p.id;
    return `<button class="rg-row open-place ${on ? 'sel' : ''} ${p._hidden ? 'hid' : ''}" data-id="${esc(p.id)}">
      <span class="lbl rg-kind ${KINDS[p.kind]?.group === 'routes' || KINDS[p.kind]?.group === 'travel' ? 'way' : ''}">${esc(KINDS[p.kind]?.label || p.kind)}</span>
      <strong class="grow">${esc(p.name)}</strong>${flags.length ? `<span class="rg-flag">${flags.join(' · ')}</span>` : ''}</button>`;
  }

  function biomeRow(b) {
    const used = places().filter(p => p.kind === 'route' && p.biomeId === b.id && !p.lists).length;
    const L = listsOf(b);
    const blanks = COLUMNS.reduce((n, [c]) => n + (L?.[c] || []).filter(x => !x).length, 0);
    const n = listCounts(L);
    const on = state.sel?.kind === 'biome' && state.sel.id === b.id;
    return `<button class="rg-row open-biome ${on ? 'sel' : ''}" data-id="${esc(b.id)}"><span class="lbl rg-kind">Biome</span>
      <strong class="grow">${esc(b.name)}</strong><span class="rg-flag">${[owner && blanks ? `${blanks} empty` : '', used ? `${used} route${used > 1 ? 's' : ''}` : ''].filter(Boolean).join(' · ')}</span></button>`;
  }

  // ---------------------------------------------------------------- wild Pokemon table
  function listTable(lists, { editable, biomeId, owner: ownerKey }) {
    const L = lists || emptyLists();
    const n = listCounts(L);
    const cell = slot => {
      if (!slot) return '<span class="muted">—</span>';
      if (!slot.species) return '<span class="muted" title="The GM hasn\'t revealed this one">?</span>';
      return `${esc(slot.species)}${slot.marks ? ` <span class="marks">${marksHtml(slot.marks)}</span>` : ''}${owner ? ` <span class="small" title="${slot.visible ? 'Players can see this one' : 'Hidden from players'}">${slot.visible ? '👁' : '🔒'}</span>` : ''}`;
    };
    return `<div class="wild-wrap"><table class="wild ${editable ? 'editable' : ''}" data-owner="${esc(ownerKey || '')}" data-biome="${esc(biomeId || '')}">
      <thead><tr><th scope="col">d6</th>${COLUMNS.map(([, label]) => `<th scope="col">${label}</th>`).join('')}</tr></thead>
      <tbody>${[0, 1, 2, 3, 4, 5].map(i => `<tr><th scope="row">${i + 1}</th>${COLUMNS.map(([c]) => {
        const slot = L[c]?.[i];
        if (!editable) return `<td>${cell(slot)}</td>`;
        return `<td><input class="slot" list="dex-names" data-col="${c}" data-i="${i}" value="${esc(slot?.species || '')}" aria-label="${c} ${i + 1}" placeholder="—" autocomplete="off">
          <span class="marks">${marksHtml(slot?.marks)}</span>
          ${slot?.species ? `<button class="icon vis" data-col="${c}" data-i="${i}" aria-pressed="${!!slot.visible}" aria-label="${slot.visible ? `Hide ${esc(slot.species)} from players` : `Show ${esc(slot.species)} to players`}" title="${slot.visible ? 'Players can see this one: tap to hide it' : 'Hidden from players: tap to show it'}">${slot.visible ? '👁' : '🔒'}</button>` : ''}</td>`;
      }).join('')}</tr>`).join('')}</tbody></table></div>
      ${editable ? `<div class="row wrap"><span class="small muted">${n.filled ? (n.visible ? `Players can see ${n.visible} of ${n.filled}.` : 'Players can see none of these.') : ''}</span><span class="spacer"></span>
        <button class="small vis-all" data-v="1" ${n.filled && n.visible < n.filled ? '' : 'disabled'}>Show all to players</button><button class="small vis-all" data-v="0" ${n.visible ? '' : 'disabled'}>Hide all</button></div>` : ''}
      <p class="muted small">${owner ? '🔒 hidden from players · 👁 players can see it · ' : '? is a Pokemon the GM hasn\'t revealed · '}† not its usual rarity here · 📍 restricted to certain places · ${pkIcon('tm-rare', 14)} Ultra Rare or Pseudo-legendary · an empty slot is rerolled.</p>`;
  }

  /** The record a list table belongs to, and where it lives. */
  function listDoc(table) {
    const [kind, id] = table.dataset.owner.split(':');
    const doc = kind === 'biome' ? camp.get('biomes', id) : findPlace(camp, id);
    return { kind, id, doc, coll: kind === 'biome' ? 'biomes' : collOf(id) };
  }

  /** Shows or hides one slot (i = null: every filled slot) to players. */
  async function setVisible(table, col, i, visible) {
    const { doc, coll } = listDoc(table);
    if (!doc || !owner) return;
    const lists = clone(listsOf(doc) || emptyLists());
    for (const [c] of COLUMNS) lists[c].forEach((s, j) => { if (s?.species && (i === null || (c === col && j === i))) s.visible = visible; });
    const what = i === null ? 'every Pokemon' : lists[col][i].species;
    await saveLists(camp, coll, doc, lists, `Wild Pokemon: ${what} ${visible ? 'shown to' : 'hidden from'} players (${doc.name})`,
      `Wild Pokemon: ${doc.name}, ${visible ? 'revealed to players' : 'hidden again'}`);
    fillSheet();
  }

  async function saveSlot(input) {
    const table = input.closest('table.wild');
    const { kind, id, doc, coll } = listDoc(table);
    const col = input.dataset.col, i = +input.dataset.i;
    if (!doc || !owner) return;
    const biomeId = kind === 'biome' ? id : doc.biomeId;
    const res = checkSlot(dex, restricted(), input.value, col, biomeId);
    const msg = table.closest('.sheet-body').querySelector('.slot-msg');
    const lists = clone(listsOf(doc) || emptyLists());
    if (!res.ok) {
      msg.textContent = res.error; msg.className = 'slot-msg neg';
      input.value = lists[col][i]?.species || '';
      input.focus();
      return;
    }
    msg.textContent = res.warning || ''; msg.className = 'slot-msg muted small';
    const old = lists[col][i];
    // a new Pokemon in the slot starts hidden; the same one keeps what players could see
    lists[col][i] = res.slot ? { ...res.slot, visible: old?.species === res.slot.species ? !!old.visible : false } : null;
    input.value = res.slot?.species || '';
    input.nextElementSibling.innerHTML = marksHtml(res.slot?.marks);
    await saveLists(camp, coll, doc, lists, `Wild Pokemon: ${doc.name}`);
    // redraw for the new slot's 👁/🔒 button, unless the GM has moved on to another slot
    if (openSheet) openSheet.redraw = true;
    setTimeout(redrawIfIdle, 0);
  }

  function redrawIfIdle() {
    const a = document.activeElement;
    if (openSheet?.redraw && !(a && openSheet.el.contains(a) && a.matches('input.slot'))) { openSheet.redraw = false; fillSheet(); }
    if (pane?.redraw && !(a && pane.el.contains(a) && a.matches('input.slot'))) { pane.redraw = false; fillSheet({}, pane); }
  }

  // ---------------------------------------------------------------- detail sheets
  function sheet(kind, id, edit = false) {
    const title = kind === 'biome' ? biomeName(id) : kind === 'region' ? regionName(id) : findPlace(camp, id)?.name;
    openSheet?.close();
    const m = modal(title || 'New', '<div class="sheet-body"></div>', { onClose: () => { if (openSheet?.el === m.el) openSheet = null; } });
    m.el.querySelector('.modal').classList.add('wide');
    openSheet = { kind, id, el: m.el, close: m.close, edit };
    fillSheet();
    bindSheet(m.el);
  }

  /** Redraws the open sheet. remote = a change from elsewhere, which waits while someone is typing here. */
  function fillSheet({ remote = false } = {}, sh = openSheet) {
    if (!sh) return;
    const { kind, id, edit, el } = sh;
    const body = el.querySelector('.sheet-body');
    if (remote && (edit || (body.contains(document.activeElement) && document.activeElement.matches('input, textarea, select')))) return;
    if (sh.inline) {
      const here = el.querySelector('.rg-here');
      el.classList.toggle('no-sel', !id);
      if (!id) { body.innerHTML = '<p class="muted">Pick a place on the left.</p>'; here.innerHTML = ''; return; }
      if (kind === 'biome') {
        const b = camp.get('biomes', id);
        if (!b) { sh.close(); return; }
        body.innerHTML = biomePane(b); here.innerHTML = biomeHere(b); return;
      }
      const p = findPlace(camp, id);
      if (!p) { sh.close(); return; }
      body.innerHTML = placePane(p); here.innerHTML = hereHtml(p); return;
    }
    if (kind === 'region') { body.innerHTML = regionForm(id); return; }
    if (kind === 'biome') {
      const b = camp.get('biomes', id);
      if (!b && id) { openSheet.close(); return; }
      body.innerHTML = edit || !b ? biomeForm(b) : biomeView(b);
      el.querySelector('header h2').textContent = b?.name || 'New biome';
      return;
    }
    const p = id ? findPlace(camp, id) : null;
    if (!p && id) { openSheet.close(); return; }
    body.innerHTML = edit || !p ? placeForm(p, openSheet.newKind) : placeView(p);
    el.querySelector('header h2').textContent = p?.name || `New ${KINDS[openSheet.newKind]?.label.toLowerCase() || 'place'}`;
  }

  function placeView(p) {
    const hidden = isHidden(p.id);
    const gm = owner ? camp.get('gm_notes', p.id) : null;
    const f = [];
    const add = (k, v) => { if (v !== undefined && v !== null && v !== '') f.push(`<dt>${k}</dt><dd>${v}</dd>`); };
    add('Kind', esc(KINDS[p.kind]?.label || p.kind));
    add('Region', esc(regionName(p.regionId)));
    add('Area', esc(p.area));
    if (p.theme) add('Theme', `<em>${esc(p.theme)}</em>`);
    add('Description', md(p.description || ''));
    add('Local type', esc(p.localType));
    if (p.services) {
      const s = p.services;
      const list = [s.pokemart !== false && `<a href="#marts/${esc(p.id)}">Pokemart</a>`, s.pokemonCenter && 'Pokemon Center', s.gym && `${esc(s.gym.name || `${s.gym.type} Gym`)}${s.gym.name ? ` (${esc(s.gym.type)})` : ''}${s.gym.badge ? `, ${esc(s.gym.badge)}` : ''}${s.gym.leader ? ` (Leader: ${esc(s.gym.leader)})` : ''}`, s.contestHall && esc(s.contestHall)].filter(Boolean);
      add('Services', list.join(', ') || 'None');
    }
    if (p.route) {
      add('Between', p.route.ends.map(e => e ? `<button class="link goto" data-id="${esc(e)}">${esc(placeName(camp, e))}</button>` : '?').join(' – '));
      if (p.kind === 'route') add('Safety', p.route.safe ? 'Safe Route: patrolled and kept clear' : 'Unsafe Route');
      { const dflt = TR.settingsOf(camp)[p.kind === 'ferry' ? 'ferryDays' : 'routeDays'];
        add('Travel time', p.route.travelDays ? `${p.route.travelDays} day${p.route.travelDays == 1 ? '' : 's'}` : `<span class="muted">Not set: the Travel screen counts ${dflt} day${dflt == 1 ? '' : 's'} ⚠️</span>`); }
      add('Terrain', esc(p.route.terrain));
      add('Encounter DC', p.route.dc ?? '');
    }
    if (p.rail) add('Stops', p.rail.stops.map(e => `<button class="link goto" data-id="${esc(e)}">${esc(placeName(camp, e))}</button>`).join(' – '));
    if (p.biomeId) add('Biome', `<button class="link goto-biome" data-id="${esc(p.biomeId)}">${esc(biomeName(p.biomeId))}</button>`);
    const near = p.nearby || {};
    if (near.towns?.length) add('Nearby towns', esc(near.towns.join(', ')));
    if (near.places?.length) add('Nearby places', esc(near.places.join('; ')));
    add('Notes', md(p.notes || ''));

    // routes served by this town
    let served = '';
    if (p.kind === 'city' || p.kind === 'town' || p.kind === 'poi') {
      const links = places().filter(r => (r.route?.ends || []).includes(p.id) || (r.rail?.stops || []).includes(p.id)).sort(sortPlaces);
      if (links.length) served = `<h3>Routes and links</h3><p>${links.map(r => `<button class="link goto" data-id="${esc(r.id)}">${esc(r.name)}</button>`).join(', ')}</p>`;
    }

    const wild = wildBlock(p);
    const gmBlockHtml = gmBlock(p);


    return `${hidden ? '<p class="note warn-note">🔒 Hidden from players. Reveal it when they find it or hear of it.</p>' : ''}
      <dl class="fields">${f.join('')}</dl>${served}${wild}${gmBlockHtml}${refImageBlock(p)}
      <div class="row wrap end">
        ${owner ? `<button class="toggle-hidden">${hidden ? 'Reveal to players' : 'Hide from players'}</button>` : ''}
        ${owner ? '<button class="danger delete-place">Delete…</button>' : ''}
        <button class="primary edit">Edit</button></div>`;
  }

  function wildBlock(p) {
    let wild = '';
    if (p.kind === 'route' || p.kind === 'poi') {
      const eff = effectiveLists(p, biomes(), swarms(), full);
      const swarm = eff.swarm;
      wild = `<h3>Wild Pokemon</h3>
        ${swarm ? `<div class="note warn-note"><strong>Swarm: ${esc(swarm.species)}.</strong> ${esc(swarm.note || '')} Started ${esc(swarm.started || 'recently')}; lasts about a week.
          <button class="end-swarm" data-id="${esc(swarm.id)}">End the swarm</button></div>` : ''}
        ${eff.source === 'none' ? `<p class="muted">${owner ? `No biome picked yet, so this ${p.kind === 'route' ? 'route' : 'place'} has no wild Pokemon. Edit it to pick a biome, or give it its own lists.</p>
            <button class="own-lists">Give it its own lists</button>` : 'The GM hasn\'t said what lives here yet.</p>'}`
          : `<p class="muted small">${!owner ? 'Wild Pokemon live here. The GM reveals them as you learn about them.' : eff.source === 'route' ? `This ${p.kind === 'route' ? 'route' : 'place'} has its own lists.` : `Using the ${esc(biomeName(p.biomeId))} biome's lists.`}</p>
            ${listTable(eff.lists, { editable: owner && eff.source === 'route', owner: `place:${p.id}`, biomeId: p.biomeId })}<p class="slot-msg" role="status"></p>
            ${owner ? `<div class="row wrap">${eff.source === 'route' ? `<button class="biome-lists" ${p.biomeId ? '' : 'disabled'}>Use the biome's lists again</button>` : `<button class="own-lists">Change the lists for this ${p.kind === 'route' ? 'route' : 'place'} only</button>`}
            ${!swarm && p.kind === 'route' ? '<button class="start-swarm">Start a swarm</button>' : ''}
            <a class="button-like" href="#encounters/place/loc:${esc(p.id)}">Roll an encounter here</a></div>` : ''}`}`;
    }

    return wild;
  }
  function gmBlock(p) {
    const gm = owner ? camp.get('gm_notes', p.id) : null;
    return owner ? `<section class="gm-block"><h3>GM only <span class="badge">Players can't see this</span></h3>
      ${gm?.text ? `<div class="gm-text">${md(gm.text)}</div>` : '<p class="muted small">No GM notes.</p>'}
      ${gm?.localPlaces?.length ? `<h4>Local places</h4><p class="muted small">Show one to players and they see its name and this description on the town.</p>
        <ul class="local-places">${gm.localPlaces.map((lp, i) => `<li>${lp.hidden ? '🔒 ' : ''}<strong>${esc(lp.name)}</strong>${lp.visible ? ' <span class="badge">Players can see</span>' : ''}: ${md(lp.text)}
          <button class="link small lp-vis" data-i="${i}" data-v="${lp.visible ? '0' : '1'}">${lp.visible ? 'Hide from players' : 'Show to players'}</button></li>`).join('')}</ul>` : ''}
      ${gm?.nearby ? `<h4>Everything nearby (including hidden)</h4><p class="small">${esc([...(gm.nearby.towns || []), ...(gm.nearby.places || [])].join('; '))}</p>` : ''}
      </section>` : '';
  }

  // ---------------------------------------------------------------- a town's reference image
  // Towns and cities can have one picture, shown to everyone under the GM-only notes. The GM uploads,
  // replaces and removes it. It goes in the bucket's handouts/<campaign>/all/ folder (storage.rules:
  // members read it, any member may add one, the owner deletes), or, in this-browser-only mode,
  // into the place's record as a small WebP.
  const hasRefImage = p => KINDS[p.kind]?.group === 'towns';
  const canUpload = () => uploadsOn || !firebaseEnabled;
  function refImageHtml(r, alt) {
    if (typeof r?.data === 'string' && X.HANDOUT_DATA.test(r.data)) return `<img src="${r.data}" alt="${esc(alt)}">`;
    if (typeof r?.path === 'string' && X.HANDOUT_PATH.test(r.path) && uploadsOn) return `<img data-upload="${esc(r.path)}" data-v="1" alt="${esc(alt)}" decoding="async">`;
    return '';
  }
  function refImageBlock(p) {
    if (!hasRefImage(p)) return '';
    const img = refImageHtml(p.refImage, `${p.name}: reference image`);
    if (!img && !owner) return '';
    return `<section class="ref-img-block"><h3>Reference image</h3>
      ${img ? `<figure class="ref-img"><button type="button" class="ref-img-open" aria-label="Open the image full size">${img}</button></figure>` : '<p class="muted small">No reference image yet. Players see it here once you upload one.</p>'}
      ${owner ? (canUpload() ? `<div class="row wrap"><label class="button-like ref-img-pick">${img ? 'Replace image' : 'Upload image'}<input type="file" accept="image/*" class="ref-img-file" hidden></label>
        ${img ? '<button type="button" class="danger ref-img-del">Remove image</button>' : ''}<span class="small muted ref-img-msg" role="status"></span></div>`
        : '<p class="small muted">Uploads are off: the picture bucket isn\'t set up (SETUP.md).</p>') : ''}</section>`;
  }
  async function setRefImage(p, file, msgEl) {
    const say = t => { if (msgEl) msgEl.textContent = t; };
    try {
      say('Uploading…');
      const img = await X.shrinkImage(file, uploadsOn ? {} : { side: X.HANDOUT_LOCAL_SIDE, maxKb: X.HANDOUT_LOCAL_KB });
      const ref = { w: img.w, h: img.h };
      if (uploadsOn) { ref.path = X.handoutPath(camp.id, null, `town_${newId()}`); await uploadFile(ref.path, img.blob); }
      else ref.data = await asDataUrl(img.blob);
      const old = findPlace(camp, p.id)?.refImage;
      await camp.put(collOf(p.id), { ...findPlace(camp, p.id), refImage: ref }, `Reference image: ${p.name}`);
      if (old?.path && uploadsOn) await deleteFile(old.path).catch(err => console.warn('old town image', err));
      toast(`${p.name}: reference image saved.`);
    } catch (err) {
      console.error(err);
      say(err?.code === 'storage/unauthorized' ? 'The bucket refused it: storage.rules must be published with the handouts rule (SETUP.md).' : (err?.message || "The image couldn't be saved."));
    }
  }
  async function dropRefImage(p) {
    if (!await confirmBox('Remove image', `Remove the reference image for ${p.name}? It's deleted for everyone.`, { yes: 'Remove', danger: true })) return;
    const cur = findPlace(camp, p.id), old = cur?.refImage;
    const { refImage: _, ...rest } = cur;
    await camp.put(collOf(p.id), rest, `Removed reference image: ${p.name}`);
    if (old?.path && uploadsOn) await deleteFile(old.path).catch(err => console.warn('town image', err));
  }
  function viewRefImage(p) {
    modal(`${p.name}: reference image`, `<figure class="ref-img big">${refImageHtml(p.refImage, `${p.name}: reference image`)}</figure>`);
  }

  // ---------------------------------------------------------------- the place in the page (as P-Region)
  const cell = (lbl, v, sub = '') => `<div class="tile"><div class="lbl">${lbl}</div><strong>${v}</strong>${sub ? `<div class="small muted">${sub}</div>` : ''}</div>`;
  const linksOf = p => places().filter(r => (r.route?.ends || []).includes(p.id) || (r.rail?.stops || []).includes(p.id)).sort(sortPlaces);
  const daysText = r => { const d = r.route?.travelDays; return d ? `${d} day${d == 1 ? '' : 's'}` : ''; };

  function placePane(p) {
    const hidden = isHidden(p.id);
    const here = W.partyPlaceId(camp) === p.id;
    const s = p.services || {};
    const tiles = [];
    if (p.route) {
      if (p.kind === 'route') tiles.push(cell('Safety', p.route.safe ? 'Safe Route' : 'Unsafe Route', p.route.safe ? 'patrolled and kept clear' : ''));
      const dflt = TR.settingsOf(camp)[p.kind === 'ferry' ? 'ferryDays' : 'routeDays'];
      tiles.push(cell('Travel time', p.route.travelDays ? esc(daysText(p)) : `${dflt} day${dflt == 1 ? '' : 's'} ⚠️`, p.route.travelDays ? '' : 'not set: a guess'));
      tiles.push(cell('Encounter DC', esc(p.route.dc ?? '–'), esc(p.route.terrain || '')));
    } else if (p.services) {
      tiles.push(cell('Mart', s.pokemart !== false ? `<a href="#marts/${esc(p.id)}">Pokemart</a>` : 'None', s.pokemonCenter ? 'and a Pokemon Center' : ''));
      tiles.push(cell('Gym', s.gym ? esc(s.gym.name || `${s.gym.type} Gym`) : 'None', [s.gym?.badge && esc(s.gym.badge), s.gym?.leader && `Leader: ${esc(s.gym.leader)}`].filter(Boolean).join(' · ')));
      tiles.push(cell('Contest hall', s.contestHall ? esc(s.contestHall) : 'None'));
    }
    const w = here ? W.weatherOn(camp, camp.today()) : null;
    if (w) tiles.push(cell('Today', esc(TR.weatherOf(w.key)?.label || ''), 'where the party is'));
    const about = [p.theme ? `<em>${esc(p.theme)}</em>` : '', p.description ? md(p.description) : '', p.localType ? `<p class="small">Local type: ${esc(p.localType)}</p>` : '',
      p.area ? `<p class="small muted">Area: ${esc(p.area)}</p>` : ''].filter(Boolean).join('');
    let ways = '';
    if (p.route) ways = p.route.ends.map(e => e ? `<button class="tile way-tile goto" data-id="${esc(e)}"><strong>${esc(placeName(camp, e))}</strong><span class="small muted">${esc(KINDS[findPlace(camp, e)?.kind]?.label || 'Place')}</span></button>` : '').join('');
    else if (p.rail) ways = p.rail.stops.map(e => `<button class="tile way-tile goto" data-id="${esc(e)}"><strong>${esc(placeName(camp, e))}</strong><span class="small muted">a stop</span></button>`).join('');
    else ways = linksOf(p).map(r => { const other = (r.route?.ends || []).find(e => e !== p.id);
      return `<button class="tile way-tile goto" data-id="${esc(r.id)}"><strong>${esc(r.name)}</strong><span class="small muted">${esc(KINDS[r.kind]?.label.toLowerCase() || '')}${other ? ` to ${esc(placeName(camp, other))}` : r.rail ? ` · ${r.rail.stops.length} stops` : ''}${daysText(r) ? ` · ${esc(daysText(r))}` : ''}</span></button>`; }).join('');
    const near = p.nearby || {};
    return `<div class="rg-head"><div class="grow"><div class="lbl">${esc([KINDS[p.kind]?.label || p.kind, regionName(p.regionId)].filter(Boolean).join(' · '))}</div>
        <h1 class="g">${esc(p.name)}</h1>
        <div class="small">${[p.biomeId ? `Biome: <button class="link goto-biome" data-id="${esc(p.biomeId)}">${esc(biomeName(p.biomeId))}</button>` : '', here ? '<strong>the party is here</strong>' : ''].filter(Boolean).join(' · ')}</div></div>
        ${owner ? `<span class="vis-pill ${hidden ? 'private' : 'lcd-pill'}">${hidden ? '🔒 Hidden from players' : 'Visible to players'}</span>` : ''}</div>
      ${tiles.length ? `<div class="three-tiles">${tiles.slice(0, 3).join('')}</div>${tiles.length > 3 ? `<div class="three-tiles">${tiles.slice(3).join('')}</div>` : ''}` : ''}
      ${about ? `<div class="tile rg-about md">${about}</div>` : ''}
      ${ways ? `<div class="lbl">${p.route ? 'Between' : p.rail ? 'Stops' : 'Ways out'}</div><div class="way-grid">${ways}</div>` : ''}
      ${near.towns?.length || near.places?.length ? `<div class="small muted">Nearby: ${esc([...(near.towns || []), ...(near.places || [])].join('; '))}</div>` : ''}
      ${p.notes ? `<div class="tile md small">${md(p.notes)}</div>` : ''}
      ${!owner && p.localPlaces?.length ? `<div class="lbl">Local places</div><ul class="local-places">${p.localPlaces.map(lp => `<li><strong>${esc(lp.name)}</strong>${lp.text ? `: ${md(lp.text)}` : ''}</li>`).join('')}</ul>` : ''}
      ${wildBlock(p)}
      ${gmBlock(p)}
      ${refImageBlock(p)}`;
  }

  function hereHtml(p) {
    const hidden = isHidden(p.id);
    const notes = notesFor(camp, 'place', p.id);
    const people = visibleList(camp, 'npcs').filter(n => n.place === p.id && n.kind !== 'faction');
    const sw = swarms().find(x => x.routeId === p.id && x.active);
    const wildHere = p.kind === 'route' || p.kind === 'poi';
    const waiting = camp.all('trades').filter(x => x.status === 'offered' && (x.npc ? x.a.owner === camp.me.email : x.b.owner === camp.me.email)).length;
    return `<div class="lbl">Here</div>
      ${wildHere && owner ? `<a class="primary big-end rg-go" href="#encounters/place/loc:${esc(p.id)}">Roll an encounter here</a>` : ''}
      ${owner ? `<a class="key" href="#travel">${W.partyPlaceId(camp) === p.id ? `Travel from ${esc(p.name)}` : 'Travel'}</a>` : ''}
      ${p.services && p.services.pokemart !== false ? `<a class="key" href="#marts/${esc(p.id)}">Open the mart</a>` : ''}
      <a class="key" href="#trades">Trades${waiting ? ` · ${waiting} waiting for you` : ''}</a>
      <a class="key" href="#notes/new/place/${esc(p.id)}">+ Note about ${esc(p.name)}</a>
      ${notes.length ? `<div class="tile"><div class="lbl">Notes · ${notes.length}</div>${notes.slice(0, 5).map(n => `<a class="small" href="#notes/${esc(n.id)}">${esc(n.title || 'Untitled')}</a>`).join('<br>')}</div>` : ''}
      ${people.length ? `<div class="tile"><div class="lbl">People here · ${people.length}</div>${people.slice(0, 6).map(n => `<a class="small" href="#story/npc/${esc(n.id)}">${esc(n.name || 'Unnamed')}</a>`).join('<br>')}</div>` : ''}
      ${sw ? `<div class="lbl" style="margin-top:6px">This week</div><div class="egg-note small"><strong>Swarm: ${esc(sw.species)}</strong>${sw.started ? ` · since ${esc(sw.started)}` : ''}${sw.note ? `<br>${esc(sw.note)}` : ''}</div>` : ''}
      <span class="spacer-v"></span>
      <div class="two-in rg-actions"><button class="key edit">Edit</button>${owner ? `<button class="key toggle-hidden">${hidden ? 'Reveal to players' : 'Hide from players'}</button>` : ''}</div>
      ${owner ? '<button class="link danger-text delete-place">Delete this place…</button>' : ''}`;
  }

  function biomePane(b) {
    return `<div class="rg-head"><div class="grow"><div class="lbl">Biome · ${esc(regionName(b.regionId) || 'no region')}</div><h1 class="g">${esc(b.name)}</h1>
      <div class="small">${esc(b.where || '')}</div></div></div>${biomeView(b).replace(/<div class="row end">[\s\S]*<\/div>\s*$/, '')}`;
  }
  function biomeHere(b) {
    const using = places().filter(p => p.biomeId === b.id).sort(sortPlaces);
    return `<div class="lbl">Places in this biome · ${using.length}</div>
      ${using.map(p => `<button class="key goto" data-id="${esc(p.id)}">${esc(p.name)}${p.lists ? ' <span class="small muted">(own lists)</span>' : ''}</button>`).join('') || '<p class="muted small">None yet.</p>'}
      <span class="spacer-v"></span>
      <div class="two-in rg-actions"><button class="key edit">Edit</button>${owner ? '<button class="key danger-text delete-biome">Delete…</button>' : ''}</div>`;
  }

  // ---------------------------------------------------------------- forms
  const regionSelect = sel => `<select name="regionId"><option value="">No region</option>${regions().map(r => opt(r.id, r.name, r.id === sel)).join('')}</select>`;
  const biomeSelect = (sel, name = 'biomeId') => `<select name="${name}"><option value="">No biome</option>${regions().map(r => {
    const bs = biomes().filter(b => b.regionId === r.id);
    return bs.length ? `<optgroup label="${esc(r.name)}">${bs.map(b => opt(b.id, b.name, b.id === sel)).join('')}</optgroup>` : '';
  }).join('')}${biomes().filter(b => !camp.get('regions', b.regionId)).map(b => opt(b.id, b.name, b.id === sel)).join('')}</select>`;
  const endPlaces = () => places().filter(p => ['city', 'town', 'poi', 'daycare'].includes(p.kind)).sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? '')));
  const placeSelect = (name, sel) => `<select name="${name}"><option value="">—</option>${endPlaces().map(p => opt(p.id, p.name + (p._hidden ? ' (hidden)' : ''), p.id === sel)).join('')}</select>`;

  function placeForm(p, newKind) {
    const kind = p?.kind || newKind || 'town';
    const isTown = kind === 'city' || kind === 'town';
    const gm = owner && p ? camp.get('gm_notes', p.id) : null;
    const s = p?.services || {};
    return `<form class="form place-form">
      <label>Name <input name="name" required maxlength="100" value="${esc(p?.name || '')}"></label>
      <div class="two">
        <label>Kind <select name="kind">${Object.entries(KINDS).map(([k, v]) => opt(k, v.label, k === kind)).join('')}</select></label>
        <label>Number <input name="number" type="number" min="0" value="${esc(p?.number ?? '')}" placeholder="Optional"></label>
      </div>
      <div class="two"><label>Region ${regionSelect(p?.regionId)}</label><label>Biome ${biomeSelect(p?.biomeId)}</label></div>
      <label>Area <input name="area" maxlength="80" value="${esc(p?.area || '')}" placeholder="Optional, e.g. Western Seaboard"></label>
      ${isTown ? `<label>Theme <input name="theme" maxlength="80" value="${esc(p?.theme || '')}"></label>
        <label>Local type <input name="localType" maxlength="60" value="${esc(p?.localType || '')}" placeholder="e.g. Fairy / Water"></label>` : ''}
      <label>Description <textarea name="description" rows="3">${esc(p?.description || '')}</textarea></label>
      ${isTown ? `<fieldset class="choices inline"><legend>Services</legend>
          <label class="check"><input type="checkbox" name="pokemart" ${s.pokemart !== false ? 'checked' : ''}> Pokemart</label>
          <label class="check"><input type="checkbox" name="pokemonCenter" ${s.pokemonCenter !== false ? 'checked' : ''}> Pokemon Center</label></fieldset>
        <div class="two"><label>Gym type <input name="gymType" maxlength="20" value="${esc(s.gym?.type || '')}" placeholder="None"></label>
          <label>Gym leader <input name="gymLeader" maxlength="60" value="${esc(s.gym?.leader || '')}"></label></div>
        <div class="two"><label>Gym name <input name="gymName" maxlength="60" value="${esc(s.gym?.name || '')}" placeholder="Optional, e.g. Tidewater Gym"></label>
          <label>Badge name <input name="gymBadge" maxlength="60" value="${esc(s.gym?.badge || '')}" placeholder="Optional, e.g. Current Badge"></label></div>
        <label>Contest hall <input name="contestHall" maxlength="60" value="${esc(s.contestHall || '')}" placeholder="None, or e.g. Contest Hall"></label>
        <p class="muted small">This town's mart stock and its changes to the regional mart list are on the Marts screen${p ? ` (<a href="#marts/${esc(p.id)}">open this mart</a>)` : ''}.</p>` : ''}
      ${kind === 'route' || kind === 'ferry' ? `<div class="two"><label>From ${placeSelect('end0', p?.route?.ends?.[0])}</label><label>To ${placeSelect('end1', p?.route?.ends?.[1])}</label></div>
        <div class="two">
          ${kind === 'route' ? `<label>Safety <select name="safe">${opt('1', 'Safe Route', p?.route?.safe)}${opt('0', 'Unsafe Route', p && !p.route?.safe)}</select></label>` : ''}
          <label>Travel time (days) <input name="travelDays" type="number" min="0" step="0.5" value="${esc(p?.route?.travelDays ?? '')}"></label></div>
        <div class="two"><label>Terrain <input name="terrain" maxlength="60" value="${esc(p?.route?.terrain || '')}"></label>
          <label>Encounter DC <input name="dc" type="number" min="0" value="${esc(p?.route?.dc ?? '')}"></label></div>` : ''}
      ${kind === 'rail' ? `<label>Stops, one per line <textarea name="stops" rows="4">${esc((p?.rail?.stops || []).map(id => placeName(camp, id)).join('\n'))}</textarea></label>` : ''}
      <label>Nearby towns, one per line <textarea name="nearTowns" rows="3">${esc((p?.nearby?.towns || []).join('\n'))}</textarea></label>
      <label>Nearby places, one per line <textarea name="nearPlaces" rows="2">${esc((p?.nearby?.places || []).join('\n'))}</textarea></label>
      <label>Notes (everyone can see these) <textarea name="notes" rows="3">${esc(p?.notes || '')}</textarea></label>
      ${owner ? `<label>GM notes (only you can see these) <textarea name="gmText" rows="5">${esc(gm?.text || '')}</textarea></label>
        ${p ? '' : '<label class="check"><input type="checkbox" name="hidden"> Hidden from players</label>'}` : ''}
      <p class="neg err" role="alert"></p>
      <div class="row end"><button type="button" class="cancel-edit">Cancel</button><button class="primary">Save</button></div>
    </form>`;
  }

  async function savePlace(form) {
    const f = new FormData(form);
    const v = k => (f.get(k) ?? '').toString().trim();
    const err = t => { form.querySelector('.err').textContent = t; };
    const id = openSheet.id;
    const old = id ? findPlace(camp, id) : null;
    const kind = v('kind');
    const num = v('number');
    const p = {
      ...(old || {}), id: id || newId(), kind, name: v('name'), number: num === '' ? null : +num,
      regionId: v('regionId'), biomeId: v('biomeId'), area: v('area'), description: v('description'), notes: v('notes'),
      nearby: { towns: v('nearTowns').split('\n').map(x => x.trim()).filter(Boolean), places: v('nearPlaces').split('\n').map(x => x.trim()).filter(Boolean) },
    };
    if (!p.name) return err('Give it a name.');
    if (kind === 'city' || kind === 'town') {
      p.theme = v('theme'); p.localType = v('localType');
      p.services = { pokemart: f.has('pokemart'), pokemonCenter: f.has('pokemonCenter'),
        gym: v('gymType') ? { type: v('gymType'), leader: v('gymLeader'), name: v('gymName'), badge: v('gymBadge') } : null, contestHall: v('contestHall') };
    }
    if (kind === 'route' || kind === 'ferry') {
      const ends = [v('end0'), v('end1')];
      if (ends[0] && ends[0] === ends[1]) return err('A route needs two different ends.');
      p.route = { ...(old?.route || {}), ends, safe: kind === 'route' ? v('safe') === '1' : null,
        travelDays: v('travelDays') === '' ? null : +v('travelDays'), terrain: v('terrain'), dc: v('dc') === '' ? null : +v('dc') };
    } else delete p.route;
    if (kind === 'rail') {
      const names = v('stops').split('\n').map(x => x.trim()).filter(Boolean);
      const all = places();
      const ids = names.map(n => all.find(x => x.name.toLowerCase() === n.toLowerCase())?.id);
      const missing = names.filter((n, i) => !ids[i]);
      if (missing.length) return err(`No place called ${missing.join(', ')}.`);
      p.rail = { stops: ids };
    } else delete p.rail;
    const coll = id ? collOf(id) : (owner && f.has('hidden') ? 'gm_locations' : 'locations');
    await camp.put(coll, p, id ? `Edited ${p.name}` : `Added ${p.name}`);
    if (owner) {
      const gm = camp.get('gm_notes', p.id);
      const text = v('gmText');
      if (text !== (gm?.text || '')) await camp.put('gm_notes', { ...(gm || {}), id: p.id, text }, `GM notes: ${p.name}`);
    }
    openSheet?.close();
    select('place', p.id, { scroll: false });
    toast('Saved.');
  }

  function biomeView(b) {
    const using = places().filter(p => p.biomeId === b.id).sort(sortPlaces);
    return `<dl class="fields">
        <dt>Region</dt><dd>${esc(regionName(b.regionId) || '—')}</dd>
        ${b.where ? `<dt>Where</dt><dd>${esc(b.where)}</dd>` : ''}
        ${b.habitats ? `<dt>Dex habitats</dt><dd>${esc(b.habitats)}</dd>` : ''}
        <dt>Climate</dt><dd>${esc(TR.climateName(TR.guessClimate(b)))}${b.climate ? '' : ' <span class="muted small">(a guess from its name and habitats)</span>'}</dd>
        ${b.notes ? `<dt>Notes</dt><dd>${md(b.notes)}</dd>` : ''}
      </dl>
      <h3>Wild Pokemon</h3>
      ${owner ? '' : '<p class="muted small">The GM reveals these as you learn about them.</p>'}
      ${listTable(listsOf(b), { editable: owner, owner: `biome:${b.id}`, biomeId: b.id })}<p class="slot-msg" role="status"></p>
      ${biomeWeather(b)}
      ${using.length ? `<h3>Used by</h3><p>${using.map(p => `<button class="link goto" data-id="${esc(p.id)}">${esc(p.name)}</button>${p.lists ? ' (own lists)' : ''}`).join(', ')}</p>` : ''}
      <div class="row end">${owner ? '<button class="danger delete-biome">Delete…</button>' : ''}<button class="primary edit">Edit</button></div>`;
  }

  // ---------------------------------------------------------------- a biome's weather (feature 38)
  let flSeason = seasonOf(camp.today(), camp.record.config?.calendar?.hemisphere || 'southern') || 'Summer';
  function biomeWeather(b) {
    const climate = TR.guessClimate(b);
    const f = TR.flowerFor(TR.settingsOf(camp), { biome: b, climate, season: flSeason });
    return `<h3>Weather</h3>
      <div class="chips">${TR.SEASONS.map(se => `<button class="chip fl-season ${se === flSeason ? 'on' : ''}" data-se="${se}">${se}${b.flowers?.[se] ? ' ✎' : ''}</button>`).join('')}</div>
      <div class="flower-row">${HF.flowerSvg(f.cells)}<div>
        <p class="small">${f.source === 'biome' ? 'This biome\'s own flower.' : `The ${esc(TR.climateName(climate))} ${flSeason} flower${f.source === 'campaign' ? ' (this campaign\'s)' : ''}.`}</p>
        ${HF.sharesHtml(f.cells)}${HF.movesHtml()}
        ${owner ? `<div class="row wrap"><button class="small edit-flower">Change ${flSeason} for this biome…</button>${f.source === 'biome' ? '<button class="small link drop-flower">Use the climate\'s again</button>' : ''}</div>` : ''}</div></div>`;
  }
  function flowerDialog(b) {
    const climate = TR.guessClimate(b);
    const start = TR.flowerFor(TR.settingsOf(camp), { biome: b, climate, season: flSeason }).cells;
    const m = modal(`${b.name}: ${flSeason} weather`, `<div class="fl-editor"></div>${HF.movesHtml()}
      <div class="row end"><button class="cancel">Cancel</button><button class="primary save">Save</button></div>`);
    const ed = HF.flowerEditor(m.el.querySelector('.fl-editor'), start);
    m.el.querySelector('.cancel').onclick = m.close;
    m.el.querySelector('.save').onclick = async () => {
      const cur = camp.get('biomes', b.id);
      await camp.put('biomes', { ...cur, flowers: { ...(cur.flowers || {}), [flSeason]: ed.get() } }, `${cur.name}: ${flSeason} weather flower`);
      m.close(); fillSheet();
    };
  }

  function biomeForm(b) {
    return `<form class="form biome-form">
      <label>Name <input name="name" required maxlength="80" value="${esc(b?.name || '')}"></label>
      <label>Region ${regionSelect(b?.regionId)}</label>
      <label>Where <textarea name="where" rows="2">${esc(b?.where || '')}</textarea></label>
      <label>Dex habitats <input name="habitats" maxlength="120" value="${esc(b?.habitats || '')}"></label>
      <label>Climate, for the weather <select name="climate"><option value="">Guess from the name and habitats (${esc(TR.climateName(TR.guessClimate({ ...(b || {}), climate: '' })))})</option>
        ${TR.CLIMATES.map(([k, l]) => `<option value="${k}" ${b?.climate === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
      <label>Notes <textarea name="notes" rows="3">${esc(b?.notes || '')}</textarea></label>
      <p class="neg err" role="alert"></p>
      <div class="row end"><button type="button" class="cancel-edit">Cancel</button><button class="primary">Save</button></div></form>`;
  }

  function regionForm(id) {
    const r = id ? camp.get('regions', id) : null;
    return `<form class="form region-form">
      <label>Name <input name="name" required maxlength="80" value="${esc(r?.name || '')}"></label>
      <label>Description <textarea name="description" rows="3">${esc(r?.description || '')}</textarea></label>
      <label>Order in lists <input name="order" type="number" value="${esc(r?.order ?? regions().length + 1)}"></label>
      <p class="neg err" role="alert"></p>
      <div class="row end">${owner && r ? '<button type="button" class="danger delete-region">Delete…</button>' : ''}<button class="primary">Save</button></div></form>`;
  }

  // ---------------------------------------------------------------- sheet actions
  function bindSheet(el) {
    const cur = () => (pane && pane.el === el ? pane : openSheet);
    el.addEventListener('submit', async e => {
      e.preventDefault();
      const form = e.target;
      try {
        if (form.classList.contains('place-form')) await savePlace(form);
        else if (form.classList.contains('biome-form')) {
          const f = new FormData(form);
          const old = cur().id ? camp.get('biomes', cur().id) : null;
          const b = { ...(old || { lists: emptyLists() }), id: cur().id || newId(), name: f.get('name').trim(), regionId: f.get('regionId'),
            where: f.get('where').trim(), habitats: f.get('habitats').trim(), climate: f.get('climate') || '', notes: f.get('notes').trim() };
          if (!b.name) { form.querySelector('.err').textContent = 'Give it a name.'; return; }
          await camp.put('biomes', b, old ? `Edited ${b.name}` : `Added biome ${b.name}`);
          if (cur() === pane) { fillSheet({}, pane); } else { openSheet.close(); select('biome', b.id, { scroll: false }); }
        } else if (form.classList.contains('region-form')) {
          const f = new FormData(form);
          const old = cur().id ? camp.get('regions', cur().id) : null;
          const r = { ...(old || {}), id: cur().id || newId(), name: f.get('name').trim(), description: f.get('description').trim(), order: +f.get('order') || 0 };
          if (!r.name) { form.querySelector('.err').textContent = 'Give it a name.'; return; }
          await camp.put('regions', r, old ? `Edited region ${r.name}` : `Added region ${r.name}`);
          cur().close(); render();
        }
      } catch (err) { reportError(err); }
    });

    el.addEventListener('focusout', () => setTimeout(redrawIfIdle, 0));
    el.addEventListener('change', e => {
      if (e.target.classList.contains('slot')) saveSlot(e.target);
      if (e.target.classList.contains('ref-img-file') && owner) {
        const p = cur()?.kind === 'place' && cur().id ? findPlace(camp, cur().id) : null, file = e.target.files[0];
        if (p && file) setRefImage(p, file, e.target.closest('.ref-img-block')?.querySelector('.ref-img-msg'));
        e.target.value = '';
      }
      // the form's fields depend on the kind
      if (e.target.name === 'kind' && e.target.form?.classList.contains('place-form') && !cur().id) {
        cur().newKind = e.target.value; const name = e.target.form.name.value;
        fillSheet({}, cur()); el.querySelector('input[name=name]').value = name;
      }
    });

    el.addEventListener('click', async e => {
      const b = e.target.closest('button');
      if (!b || !cur()) return;
      const inPane = cur() === pane;
      const p = cur().kind === 'place' && cur().id ? findPlace(camp, cur().id) : null;
      try {
        if (b.classList.contains('edit')) { if (inPane) { sheet(pane.kind, pane.id, true); return; } cur().edit = true; fillSheet({}, cur()); el.querySelector('input')?.focus(); }
        else if (b.classList.contains('fl-season')) { flSeason = b.dataset.se; fillSheet({}, cur()); }
        else if (b.classList.contains('edit-flower') && owner) flowerDialog(camp.get('biomes', cur().id));
        else if (b.classList.contains('drop-flower') && owner) {
          const cur = camp.get('biomes', cur().id);
          const { [flSeason]: _, ...rest } = cur.flowers || {};
          await camp.put('biomes', { ...cur, flowers: rest }, `${cur.name}: ${flSeason} weather from the climate again`);
          fillSheet({}, cur());
        }
        else if (b.classList.contains('cancel-edit')) { if (!cur().id) cur().close(); else { cur().edit = false; fillSheet({}, cur()); } }
        else if (b.classList.contains('ref-img-open') && p) viewRefImage(p);
        else if (b.classList.contains('ref-img-del') && p && owner) await dropRefImage(p);
        else if (b.classList.contains('goto')) { if (inPane) select('place', b.dataset.id); else { openSheet.close(); select('place', b.dataset.id); } }
        else if (b.classList.contains('goto-biome')) { if (inPane) select('biome', b.dataset.id); else { openSheet.close(); select('biome', b.dataset.id); } }
        else if (b.classList.contains('vis') && owner) await setVisible(b.closest('table.wild'), b.dataset.col, +b.dataset.i, b.getAttribute('aria-pressed') !== 'true');
        else if (b.classList.contains('vis-all') && owner) await setVisible(el.querySelector('table.wild.editable'), null, null, b.dataset.v === '1');
        else if (b.classList.contains('own-lists') && p && owner) {
          const base = effectiveLists(p, biomes(), swarms(), full).lists;
          await saveLists(camp, collOf(p.id), p, clone(base || emptyLists()), `Own wild Pokemon lists: ${p.name}`);
          fillSheet({}, cur());
        } else if (b.classList.contains('biome-lists') && p && owner) {
          if (!await confirmBox('Use the biome\'s lists', `Drop ${p.name}'s own lists and use the ${biomeName(p.biomeId)} biome's lists again?`, { yes: 'Use the biome\'s lists' })) return;
          await dropLists(camp, collOf(p.id), p, `Biome lists again: ${p.name}`);
          fillSheet({}, cur());
        } else if (b.classList.contains('start-swarm') && p) startSwarm(p);
        else if (b.classList.contains('end-swarm')) {
          const sw = camp.get('swarms', b.dataset.id);
          await camp.put('swarms', { ...sw, active: false }, `Swarm ended: ${sw.species} on ${p?.name || ''}`);
          fillSheet({}, cur()); renderResults();
        } else if (b.classList.contains('lp-vis') && p && owner) {
          await setLocalPlaceVisible(camp, p.id, +b.dataset.i, b.dataset.v === '1');
          fillSheet({}, cur());
        } else if (b.classList.contains('toggle-hidden') && p) {
          const hidden = isHidden(p.id);
          await camp.move(hidden ? 'gm_locations' : 'locations', hidden ? 'locations' : 'gm_locations', p.id, `${hidden ? 'Revealed' : 'Hid'} ${p.name}`);
          toast(hidden ? `${p.name} is now visible to players.` : `${p.name} is hidden from players.`);
          fillSheet({}, cur()); renderResults();
        } else if (b.classList.contains('delete-place') && p) {
          const links = places().filter(r => (r.route?.ends || []).includes(p.id) || (r.rail?.stops || []).includes(p.id));
          const extra = links.length ? ` ${links.length} route${links.length > 1 ? 's' : ''} or line${links.length > 1 ? 's' : ''} end here and will show "unknown place".` : '';
          if (!await confirmBox(`Delete ${p.name}`, `Delete ${p.name}? You can undo this from the History screen.${extra}`, { yes: 'Delete', danger: true })) return;
          await camp.del(collOf(p.id), p.id, `Deleted ${p.name}`);
          if (camp.get('gm_notes', p.id)) await camp.del('gm_notes', p.id, `Deleted GM notes: ${p.name}`);
          if (camp.get('gm_lists', p.id)) await camp.del('gm_lists', p.id, `Deleted wild Pokemon list: ${p.name}`);
          cur().close(); renderResults();
        } else if (b.classList.contains('delete-biome')) {
          const bm = camp.get('biomes', cur().id);
          const n = places().filter(x => x.biomeId === bm.id).length;
          if (!await confirmBox(`Delete ${bm.name}`, `Delete the ${bm.name} biome?${n ? ` ${n} place${n > 1 ? 's use' : ' uses'} it and will have no biome.` : ''} You can undo this from the History screen.`, { yes: 'Delete', danger: true })) return;
          await camp.del('biomes', bm.id, `Deleted biome ${bm.name}`);
          if (camp.get('gm_lists', bm.id)) await camp.del('gm_lists', bm.id, `Deleted wild Pokemon list: ${bm.name}`);
          cur().close(); renderResults();
        } else if (b.classList.contains('delete-region')) {
          const r = camp.get('regions', cur().id);
          const n = biomes().filter(x => x.regionId === r.id).length;
          if (!await confirmBox(`Delete ${r.name}`, `Delete the ${r.name} region?${n ? ` Its ${n} biomes are kept, with no region.` : ''}`, { yes: 'Delete', danger: true })) return;
          await camp.del('regions', r.id, `Deleted region ${r.name}`);
          cur().close(); render();
        }
      } catch (err) { reportError(err); }
    });
  }

  function startSwarm(p) {
    const m = modal(`Swarm on ${p.name}`, `<form class="form">
      <label>Pokemon <input name="species" list="dex-names" placeholder="Type a species…" required autocomplete="off"></label>
      <label>When it started <input name="started" placeholder="In-game date, e.g. Sat 7 Sep 1996"></label>
      <label>Note <input name="note" maxlength="160" placeholder="Optional"></label>
      <p class="muted small">A swarm lasts about a week (Rules/12). While it's on, encounters on this route are the swarming Pokemon.</p>
      <p class="neg err" role="alert"></p>
      <div class="row end"><button class="primary">Start swarm</button></div></form>`);
    m.el.querySelector('form').onsubmit = async e => {
      e.preventDefault();
      const f = new FormData(e.target);
      const name = f.get('species').trim();
      const entry = dex.get(name) || [...dex.values()].find(d => d.name.toLowerCase() === name.toLowerCase());
      if (!entry) { e.target.querySelector('.err').textContent = `${name} isn't in this campaign's dex.`; return; }
      await camp.put('swarms', { id: newId(), routeId: p.id, species: entry.name, started: f.get('started').trim(), note: f.get('note').trim(), active: true }, `Swarm: ${entry.name} on ${p.name}`);
      m.close(); fillSheet(); renderResults();
    };
  }

  function addMenu() {
    const m = modal('Add', `<div class="add-grid">
      ${[['city', 'City'], ['town', 'Town'], ['poi', 'Point of interest'], ['daycare', 'Day care'], ['hideout', 'Villain hideout'], ['route', 'Route'], ['rail', 'Railway'], ['ferry', 'Ferry lane']]
        .map(([k, l]) => `<button data-k="${k}">${l}</button>`).join('')}
      <button data-k="biome">Biome</button><button data-k="region">Region</button></div>`);
    m.el.addEventListener('click', e => {
      const k = e.target.closest('button[data-k]')?.dataset.k;
      if (!k) return;
      m.close();
      if (k === 'region') sheet('region', null);
      else if (k === 'biome') sheet('biome', null, true);
      else { sheet('place', null, true); openSheet.newKind = k; fillSheet(); }
    });
  }

  // ---------------------------------------------------------------- list events
  root.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.g) { state.group = b.dataset.g; state.sel = null; if (pane) pane.id = null; render(); }
    else if (b.classList.contains('open-place')) select('place', b.dataset.id);
    else if (b.classList.contains('open-biome')) select('biome', b.dataset.id);
    else if (b.classList.contains('edit-region')) sheet('region', b.dataset.id);
    else if (b.classList.contains('add')) addMenu();
    else if (b.classList.contains('import-region')) importRegion();
  });

  // ---------------------------------------------------------------- import into this campaign (owner)
  function importRegion() {
    const m = modal('Import a region file', `<form class="form">
      <p class="small">Pick a region file, such as tasmere-region.json. Regions and biomes you already have (by name),
        and places and routes (by name), are kept, with only their empty fields filled in from the file: nothing you've
        written, revealed or hidden changes. Anything new comes in as it would in a new campaign, with hidden places hidden.</p>
      <label>File <input type="file" name="file" accept=".json,application/json" required></label>
      <fieldset class="row wrap"><legend class="small">Bring in</legend>
        <label class="check"><input type="radio" name="what" value="all" checked> Everything</label>
        <label class="check"><input type="radio" name="what" value="biomes"> Regions and biomes only</label></fieldset>
      <label class="check"><input type="checkbox" name="replaceTravel"> Replace travel times you've already set with the file's</label>
      <div class="preview small"></div><p class="neg err" role="alert"></p>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary" disabled>Import</button></div></form>`);
    const form = m.el.querySelector('form');
    let data = null, recs = null;
    m.el.querySelector('.cancel').onclick = m.close;
    const preview = () => {
      const err = form.querySelector('.err'), pv = form.querySelector('.preview'), go = form.querySelector('button.primary');
      err.textContent = ''; pv.textContent = ''; go.disabled = true; recs = null;
      if (!data) return;
      try {
        recs = mergeImport(data, {
          regions: camp.all('regions'), biomes: camp.all('biomes'), places: visibleList(camp, 'locations'),
          gmNote: id => camp.get('gm_notes', id), gmList: id => camp.get('gm_lists', id), restricted: restricted(),
        }, { what: form.what.value, replaceTravel: form.replaceTravel.checked });
        const c = recs.counts;
        const bits = [c.regions && `${c.regions} regions`, c.biomes && `${c.biomes} biomes`, c.places && `${c.places} places${c.hidden ? ` (${c.hidden} hidden)` : ''}`].filter(Boolean);
        pv.innerHTML = `<p>New: ${esc(bits.join(', ') || 'nothing')}.${c.filled ? ` ${esc(c.filled)} you already have get their empty fields filled.` : ''}${c.travel ? ` ${esc(c.travel)} routes get their travel time from the file.` : ''}${c.restricted ? ` ${esc(c.restricted)} more restricted Pokemon.` : ''}</p>`;
        go.disabled = !(c.regions + c.biomes + c.places + c.filled + c.restricted + recs.gmNotes.length);
        if (go.disabled) pv.innerHTML += '<p>Nothing new to import.</p>';
      } catch (e) { err.textContent = e.message || String(e); }
    };
    form.file.onchange = async () => {
      data = null;
      try { data = JSON.parse(await form.file.files[0].text()); } catch { form.querySelector('.err').textContent = "That file isn't JSON. Pick a region file, such as tasmere-region.json."; return; }
      preview();
    };
    form.addEventListener('change', e => { if (e.target.name !== 'file') preview(); });
    form.onsubmit = async e => {
      e.preventDefault();
      if (!recs) return;
      const go = form.querySelector('button.primary');
      go.disabled = true; go.textContent = 'Importing…';
      try {
        await saveMerge(camp, recs, `Imported ${data.name || 'region'}`);
        m.close();
        toast(`Region imported: ${recs.counts.places} new places, ${recs.counts.filled} updated.`);
        render();
      } catch (err) { reportError(err); go.disabled = false; go.textContent = 'Import'; }
    };
  }
  let timer;
  root.addEventListener('input', e => {
    if (e.target.classList.contains('q')) { clearTimeout(timer); timer = setTimeout(() => { state.q = e.target.value; renderResults(); }, 120); }
  });
  root.addEventListener('change', e => {
    if (e.target.classList.contains('reg')) { state.region = e.target.value; renderResults(); }
    if (e.target.classList.contains('show-hidden')) { state.showHidden = e.target.checked; renderResults(); }
  });

  // the dex for the species boxes
  const loadNames = () => loadDex(camp, setting).then(d => {
    dex = d;
    let dl = document.getElementById('dex-names');
    if (!dl) { dl = document.createElement('datalist'); dl.id = 'dex-names'; document.body.append(dl); }
    dl.innerHTML = [...d.keys()].sort().map(n => `<option value="${esc(n)}">`).join('');
  }).catch(err => toast(`Couldn't load the dex: ${err.message}`, { error: true }));
  loadNames();

  render();
  // #region/<place id>: open that place's sheet (used by links from notes)
  if (param && findPlace(camp, param)) select('place', param, { scroll: false });
  const watched = new Set(['regions', 'biomes', 'locations', 'gm_locations', 'gm_notes', 'gm_lists', 'swarms', 'meta']);
  return {
    update(coll) {
      if (coll === 'rules') { loadNames(); return; }
      if (!watched.has(coll)) return;
      if (coll === 'regions') render(); else renderResults();
      fillSheet({ remote: true });
      fillSheet({ remote: true }, pane);
    },
    unmount() { openSheet?.close(); },
  };
}
