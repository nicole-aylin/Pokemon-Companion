// The region map (World → Map): the player map with every town, place, route, railway and ferry
// lane on it tappable. Tapping one shows what the Region screen knows about it.
//
// The image (assets/tasmere-map.webp) is the player map, which leaves hidden places off, so it is
// published with the app. Where each place sits is saved on the place's own record (`map`), so a
// hidden place's position is as hidden as the place:
//   place: map { x, y, drawn }       drawn: the image shows it (else the app draws a pin)
//   place in a town: map { at, how }  at: the town's id; how: 'in' or 'near'. It has no pin: the
//                                     town's card lists it, and Find goes to the town
//   way:   map { line: [x, y, ...] }  route, railway or ferry lane, in image pixels
//   meta/map { image, width, height, name }
// What a player sees follows what they can read: a hidden place (gm_locations) and a town's local
// places (gm_notes) are the owner's only, and show only with "Hidden too" ticked.
// The owner loads the positions from App-Import/tasmere-map.json (tools/build_map.py).
//
// Leaflet draws the map. It is loaded from unpkg on first use, and sw.js keeps a copy for offline.
import { esc, toast } from '../ui.js';
import { KINDS, placeName, setLocalPlaceVisible } from '../region.js';
import * as W from '../weather.js';
import { visibleList } from '../store.js';

const LEAFLET = 'https://unpkg.com/leaflet@1.9.4/dist/';
// Subresource Integrity: the browser refuses the files if unpkg ever serves anything else.
// Changing the Leaflet version means new hashes (sha384 of each file, base64).
const LEAFLET_SRI = {
  css: 'sha384-sHL9NAb7lN7rfvG5lfHpm643Xkcjzp4jFvuavGOndn6pjVqS6ny56CAt3nsEVT4H',
  js: 'sha384-cxOPjt7s7Iz04uaHJceBmS+qpjv2JkIHNVcuOrM+YHwZOmJGBXI00mdUXEq65HTH',
};
let leafletReady = null;
function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  leafletReady ||= new Promise((resolve, reject) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet'; css.href = LEAFLET + 'leaflet.css'; css.integrity = LEAFLET_SRI.css; css.crossOrigin = 'anonymous';
    document.head.append(css);
    const js = document.createElement('script');
    js.src = LEAFLET + 'leaflet.js'; js.integrity = LEAFLET_SRI.js; js.crossOrigin = 'anonymous';
    js.onload = () => resolve(window.L);
    js.onerror = () => { leafletReady = null; reject(new Error("The map library couldn't be loaded. Check the connection and try again.")); };
    document.head.append(js);
  });
  return leafletReady;
}

const WAYS = new Set(['route', 'rail', 'ferry']);

/** True if there's a map file for this campaign's region: only Tasmere has one (tools/build_map.py). */
export const hasMapFile = camp => String(camp.record.region || '').trim().toLowerCase() === 'tasmere';
const hover = matchMedia('(hover: hover)').matches;

export function mount(root, ctx) {
  const camp = ctx.campaign;
  const owner = camp.isOwner;
  const state = { sel: null, showHidden: true };
  let L = null, map = null, layers = null, highlight = null, gone = false, starting = false;

  const meta = () => camp.get('meta', 'map');
  const isHidden = id => !camp.data.get('locations').has(id);
  const gm = () => owner && state.showHidden;
  const visible = () => [...camp.all('locations'), ...(gm() ? camp.all('gm_locations') : [])];
  const seen = id => camp.get('locations', id) || (gm() ? camp.get('gm_locations', id) : null);
  const hasSpot = p => !!p?.map && (WAYS.has(p.kind) ? p.map.line?.length >= 4 : Number.isFinite(p.map.x));
  // places with a pin or a line of their own
  const placed = () => visible().filter(hasSpot);
  // a place in a town sits at its town, if the town is on the map and this person can see it
  const townOf = p => (p?.map?.at ? seen(p.map.at) : null);
  const spotOf = p => (!p ? null : hasSpot(p) && !WAYS.has(p.kind) ? p : hasSpot(townOf(p)) ? townOf(p) : null);
  const insideOf = townId => visible().filter(p => p.map?.at === townId).sort((a, b) => (a.map.how === 'near') - (b.map.how === 'near') || String(a.name ?? '').localeCompare(String(b.name ?? '')));

  root.innerHTML = `<section class="scr map-scr">
      <div class="map-bar">
        <select class="map-find" aria-label="Find a place on the map"></select>
        ${owner && (meta() || hasMapFile(camp)) ? `<label class="check small"><input type="checkbox" class="map-hidden" checked> Hidden too</label>
          <button class="map-load">Load map positions…</button><input type="file" class="map-file" accept=".json,application/json" hidden>` : ''}
      </div>
      <div class="map-box"><div class="map-canvas" role="application" aria-label="Region map"></div>
        <div class="map-sheet" hidden aria-live="polite"></div></div>
    </section>`;
  const canvas = root.querySelector('.map-canvas');
  const sheet = root.querySelector('.map-sheet');
  const find = root.querySelector('.map-find');

  find.addEventListener('change', () => { if (find.value) { select(find.value, { fly: true }); find.value = ''; } });
  root.querySelector('.map-hidden')?.addEventListener('change', e => { state.showHidden = e.target.checked; draw(); });
  root.querySelector('.map-load')?.addEventListener('click', () => root.querySelector('.map-file').click());
  root.querySelector('.map-file')?.addEventListener('change', async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try { await loadPositions(JSON.parse(await file.text())); } catch (err) { toast(err.message || String(err), { error: true }); }
  });

  start();

  async function start() {
    if (map || starting) return;
    if (!meta()) { empty(); return; }
    starting = true;
    canvas.innerHTML = '';
    try { L = await loadLeaflet(); } catch (e) { canvas.innerHTML = `<p class="map-msg">${esc(e.message)}</p>`; return; } finally { starting = false; }
    if (gone || map) return;
    const m = meta();
    const bounds = [[-m.height, 0], [0, m.width]];
    map = L.map(canvas, {
      crs: L.CRS.Simple, minZoom: -5, maxZoom: 2, attributionControl: false, zoomSnap: 0.25, zoomDelta: 0.5, wheelPxPerZoomLevel: 90,
      maxBounds: bounds, maxBoundsViscosity: 1, bounceAtZoomLimits: false, tap: false,
    });
    L.imageOverlay(m.image, bounds).addTo(map);
    // Zoomed right out, the whole map fits in the box. It opens a little closer, filling the box
    // (on a phone that's the map's full height, panned sideways), centred on the party if the map
    // shows where they are. The ⤢ button goes back to the whole map.
    const fit = () => { map.invalidateSize(); map.setMinZoom(map.getBoundsZoom(bounds, false)); };
    fit();
    const party = spotOf(seen(W.partyPlaceId(camp)));
    const centre = party ? ll(party.map.x, party.map.y) : [-m.height / 2, m.width / 2];
    map.setView(centre, map.getBoundsZoom(bounds, true), { animate: false });
    new ResizeObserver(() => map && fit()).observe(canvas);
    const Whole = L.Control.extend({ options: { position: 'topleft' }, onAdd() {
      const bar = L.DomUtil.create('div', 'leaflet-bar');
      const a = L.DomUtil.create('a', 'map-whole', bar);
      a.href = '#'; a.role = 'button'; a.title = 'Show the whole map'; a.setAttribute('aria-label', 'Show the whole map'); a.textContent = '⤢';
      L.DomEvent.disableClickPropagation(bar);
      L.DomEvent.on(a, 'click', e => { L.DomEvent.preventDefault(e); map.flyToBounds(bounds, { duration: 0.5 }); });
      return bar;
    } });
    new Whole().addTo(map);
    map.on('click', () => select(null));
    // the app's own labels (places the image doesn't show) only once zoomed in a little
    const far = () => canvas.classList.toggle('map-far', map.getZoom() < -0.9);
    map.on('zoomend', far);
    far();
    layers = L.layerGroup().addTo(map);
    draw();
  }

  function empty() {
    // only the owner of a Tasmere campaign gets here without a map (app.js hides the tab otherwise)
    canvas.innerHTML = owner && hasMapFile(camp) ? `<div class="map-msg"><p><strong>This campaign has no map yet.</strong></p>
      <p class="muted">Pick <strong>Load map positions…</strong> and choose <code>App-Import/tasmere-map.json</code>, made by <code>python app/tools/build_map.py</code>. It puts each town, place and route on the map. Hidden places stay hidden from players.</p>
      <p class="muted">Players see the Map tab once the map is loaded.</p></div>`
      : '<div class="map-msg"><p><strong>This campaign has no map.</strong></p></div>';
    find.hidden = true;
  }

  // ---------------------------------------------------------------- drawing
  const ll = (x, y) => [-y, x];
  const lineOf = p => { const a = p.map.line, out = []; for (let i = 0; i + 1 < a.length; i += 2) out.push(ll(a[i], a[i + 1])); return out; };

  function draw() {
    if (!map) return;
    layers.clearLayers();
    const list = placed();
    const party = W.partyPlaceId(camp);
    // ways first, so places sit on top of them
    for (const p of list.filter(p => WAYS.has(p.kind)).sort((a, b) => (a.kind === 'route') - (b.kind === 'route'))) {
      const hidden = isHidden(p.id);
      // the owner sees a hidden way as a grey dashed line; everything is tapped through a wide clear line
      if (hidden) L.polyline(lineOf(p), { color: '#9aa0ab', opacity: 0.8, weight: 4, dashArray: '6 8', interactive: false }).addTo(layers);
      bind(L.polyline(lineOf(p), { color: '#000', opacity: 0, weight: hover ? 14 : 22, lineCap: 'round', className: 'map-hit' }).addTo(layers), p);
    }
    for (const p of list.filter(p => !WAYS.has(p.kind))) {
      const hidden = isHidden(p.id);
      const at = ll(p.map.x, p.map.y);
      // a place the image doesn't show (hidden on the player map) gets a pin of its own
      if (!p.map.drawn || hidden) {
        const pin = L.circleMarker(at, { radius: p.kind === 'city' ? 9 : 7, color: '#1a1d22', weight: 2,
          fillColor: hidden ? '#9aa0ab' : '#c58cff', fillOpacity: 1, dashArray: hidden ? '3 3' : null, interactive: false }).addTo(layers);
        if (!p.map.drawn) pin.bindTooltip(esc(p.name) + (hidden ? ' (hidden)' : ''), { permanent: true, direction: 'right', offset: [8, 0], className: `map-label ${hidden ? 'hid' : ''}` });
      }
      bind(L.circleMarker(at, { radius: hover ? 13 : 18, stroke: false, fillColor: '#000', fillOpacity: 0, className: 'map-hit' }).addTo(layers), p);
    }
    // where the party is
    const partyAt = party && seen(party);
    const here = partyAt && (WAYS.has(partyAt.kind) ? (hasSpot(partyAt) ? partyAt : null) : spotOf(partyAt));
    if (here) {
      const at = WAYS.has(here.kind) ? midpoint(lineOf(here)) : ll(here.map.x, here.map.y);
      L.marker(at, { interactive: false, keyboard: false, icon: L.divIcon({ className: 'map-party', html: '<span>Party</span>', iconSize: [0, 0] }) }).addTo(layers);
    }
    fillFind([...list, ...visible().filter(p => !hasSpot(p) && spotOf(p))]);
    const sel = state.sel && seen(state.sel);
    if (state.sel && !(sel && (hasSpot(sel) || spotOf(sel)))) select(null); else if (state.sel) select(state.sel);
  }

  function bind(layer, p) {
    if (hover) layer.bindTooltip(esc(p.name), { sticky: true, direction: 'top', offset: [0, -8], className: 'map-tip' });
    layer.on('click', e => { L.DomEvent.stop(e); select(p.id); });
  }

  function midpoint(pts) {
    let total = 0;
    for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    let left = total / 2;
    for (let i = 1; i < pts.length; i++) {
      const [a, b] = [pts[i - 1], pts[i]], d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (d >= left && d > 0) return [a[0] + (b[0] - a[0]) * left / d, a[1] + (b[1] - a[1]) * left / d];
      left -= d;
    }
    return pts[pts.length - 1];
  }

  function fillFind(list) {
    const groups = [['Towns', p => p.kind === 'city' || p.kind === 'town'], ['Places', p => !WAYS.has(p.kind) && p.kind !== 'city' && p.kind !== 'town'],
      ['Routes', p => p.kind === 'route'], ['Rail and ferries', p => p.kind === 'rail' || p.kind === 'ferry']];
    const sort = (a, b) => (a.kind === 'route' && b.kind === 'route' ? (a.number ?? 999) - (b.number ?? 999) : String(a.name ?? '').localeCompare(String(b.name ?? '')));
    find.hidden = false;
    find.innerHTML = `<option value="">Find on the map…</option>` + groups.map(([label, test]) => {
      const items = list.filter(test).sort(sort);
      return items.length ? `<optgroup label="${label}">${items.map(p => `<option value="${esc(p.id)}">${esc(p.name)}${p.map.at ? ` (${p.map.how === 'near' ? 'near' : 'in'} ${esc(townOf(p).name)})` : ''}${isHidden(p.id) ? ' (hidden)' : ''}</option>`).join('')}</optgroup>` : '';
    }).join('');
  }

  // ---------------------------------------------------------------- the selected place
  function select(id, { fly = false } = {}) {
    state.sel = id;
    highlight?.remove();
    highlight = null;
    const p = id ? seen(id) : null;
    const spot = p && (WAYS.has(p.kind) ? (hasSpot(p) ? p : null) : spotOf(p));
    if (!spot) { sheet.hidden = true; sheet.innerHTML = ''; return; }
    const style = { color: '#ffd400', weight: 7, opacity: 0.9, interactive: false, lineCap: 'round' };
    if (WAYS.has(p.kind)) {
      const pts = lineOf(p);
      highlight = L.polyline(pts, style).addTo(map);
      if (fly) map.flyToBounds(L.latLngBounds(pts), { padding: [40, 40], maxZoom: 1, duration: 0.6 });
    } else {
      const at = ll(spot.map.x, spot.map.y);
      highlight = L.circleMarker(at, { ...style, weight: 4, radius: 17, fill: false }).addTo(map);
      if (fly) map.flyTo(at, Math.max(map.getZoom(), 0.5), { duration: 0.6 });
    }
    sheet.hidden = false;
    sheet.innerHTML = sheetHtml(p);
    sheet.querySelector('.map-close').addEventListener('click', () => select(null));
    sheet.querySelectorAll('[data-sel]').forEach(b => b.addEventListener('click', () => select(b.dataset.sel)));
    sheet.querySelectorAll('.lp-vis').forEach(b => b.addEventListener('click', async () => {
      try { await setLocalPlaceVisible(camp, p.id, +b.dataset.i, b.dataset.v === '1'); select(p.id); } catch (e) { toast(e.message || String(e), { error: true }); }
    }));
  }

  function sheetHtml(p) {
    const tags = [esc(KINDS[p.kind]?.label || p.kind)];
    const region = camp.get('regions', p.regionId)?.name;
    if (region) tags.push(esc(region));
    const flags = [];
    if (isHidden(p.id)) flags.push('<span class="badge muted">Hidden from players</span>');
    if (p.id === W.partyPlaceId(camp)) flags.push('<span class="badge">Party here</span>');
    if (p.kind === 'route' && p.route) flags.push(`<span class="badge ${p.route.safe ? '' : 'muted'}">${p.route.safe ? 'Safe Route' : 'Unsafe Route'}</span>`);
    const gym = p.services?.gym;
    const facts = [];
    if (gym) facts.push(`<li><strong>${esc(gym.type)} Gym</strong>${gym.leader ? `: ${esc(gym.leader)}` : ''}</li>`);
    if (p.services?.contestHall) facts.push(`<li>${esc(p.services.contestHall)}</li>`);
    if ((p.kind === 'route' || p.kind === 'ferry') && !p.description) {
      const ends = (p.route?.ends || []).filter(Boolean).filter(seen).map(e => esc(seen(e).name));
      if (ends.length === 2) facts.push(`<li>${ends.join(' to ')}</li>`);
    }
    if (p.kind === 'rail') {
      const stops = (p.rail?.stops || []).filter(seen).map(e => esc(seen(e).name));
      if (stops.length) facts.push(`<li>Stops: ${stops.join(', ')}</li>`);
    }
    const text = p.theme ? `<p><em>${esc(p.theme)}</em></p>` : '';
    const town = townOf(p);
    const inTown = town ? `<p class="map-in">${p.map.how === 'near' ? 'Near' : 'In'} <button class="link" data-sel="${esc(town.id)}">${esc(town.name)}</button></p>` : '';
    // the places in or near this one: records players can see, then (owner) hidden ones and local places
    const here = insideOf(p.id);
    // local places: the owner's full list (GM notes) with "Hidden too", else the ones shown to players
    const local = gm() ? (camp.get('gm_notes', p.id)?.localPlaces || []) : (p.localPlaces || []);
    const row = q => `<li><button class="link" data-sel="${esc(q.id)}">${esc(q.name)}</button>${q.map.how === 'near' ? ' <span class="muted small">nearby</span>' : ''}${isHidden(q.id) ? ' <span class="badge muted">Hidden</span>' : ''}</li>`;
    const lists = (here.length ? `<div class="lbl">Also here</div><ul class="map-here">${here.map(row).join('')}</ul>` : '')
      + (local.length ? `<div class="lbl">Local places${gm() ? ' <span class="badge muted">GM notes</span>' : ''}</div><ul class="map-here map-local">${local.map((l, i) => `<li><span><strong>${esc(l.name)}</strong>${gm() && l.hidden ? ' <span class="badge muted">Secret</span>' : ''}${gm() && l.visible ? ' <span class="badge">Players can see</span>' : ''}</span>${l.text ? `<span class="muted small">${esc(l.text)}</span>` : ''}${gm() ? `<button class="link small lp-vis" data-i="${i}" data-v="${l.visible ? '0' : '1'}">${l.visible ? 'Hide from players' : 'Show to players'}</button>` : ''}</li>`).join('')}</ul>` : '');
    return `<div class="map-sheet-head"><div><div class="lbl">${tags.join(' · ')}</div><h2>${esc(p.name)}</h2></div>
        <button class="icon map-close" aria-label="Close">✕</button></div>
      ${flags.length ? `<div class="map-flags">${flags.join(' ')}</div>` : ''}
      ${inTown}${text}${p.description ? `<p>${esc(p.description)}</p>` : ''}
      ${facts.length ? `<ul class="map-facts">${facts.join('')}</ul>` : ''}${lists}
      <a class="map-open" href="#region/${encodeURIComponent(p.id)}">Open in Region →</a>`;
  }

  // ---------------------------------------------------------------- loading positions (owner)
  async function loadPositions(file) {
    if (file?.app !== 'tasmere-companion' || file?.kind !== 'map-positions') {
      throw new Error("That file isn't a map file. Pick App-Import/tasmere-map.json (made by tools/build_map.py).");
    }
    const norm = s => String(s || '').trim().toLowerCase();
    const byName = new Map(file.places.map(p => [norm(p.name), p]));
    // routes by number, ferries by their two ports (either way round), railways by name
    const ports = names => `ferry:${names.map(norm).sort().join('|')}`;
    const wayKey = w => (w.kind === 'route' ? `route:${w.number}` : w.kind === 'ferry' && w.ends ? ports(w.ends) : `${w.kind}:${norm(w.name)}`);
    const ways = new Map(file.ways.map(w => [wayKey(w), w]));
    const docKey = d => {
      if (d.kind === 'route') return `route:${d.number}`;
      const ends = (d.route?.ends || []).filter(Boolean);
      return d.kind === 'ferry' && ends.length === 2 ? ports(ends.map(id => placeName(camp, id))) : `${d.kind}:${norm(d.name)}`;
    };
    let placedN = 0;
    const missing = [], writes = [];
    for (const coll of ['locations', 'gm_locations']) {
      const docs = [];
      for (const doc of camp.all(coll)) {
        let pos = null;
        if (WAYS.has(doc.kind)) {
          const w = ways.get(docKey(doc)) || ways.get(`${doc.kind}:${norm(doc.name)}`);
          if (w) pos = { line: w.line };
        } else {
          const p = byName.get(norm(doc.name));
          if (p?.at) {
            const town = visibleList(camp, 'locations').find(t => norm(t.name) === norm(p.at));
            if (town) pos = { at: town.id, how: p.how === 'near' ? 'near' : 'in' };
          } else if (p) pos = { x: p.x, y: p.y, drawn: !!p.drawn };
        }
        if (!pos) { if (!doc.map) missing.push(doc.name); continue; }
        placedN++;
        if (JSON.stringify(doc.map) !== JSON.stringify(pos)) docs.push({ ...doc, map: pos });
      }
      if (docs.length) writes.push([coll, docs]);
    }
    // a map for another region matches nothing here: say so and change nothing
    if (!placedN) {
      throw new Error(`None of this campaign's places are in that map file${file.name ? ` (it's the map of ${file.name})` : ''}, so nothing was changed. A map file only fits the region it was made for.`);
    }
    for (const [coll, docs] of writes) {
      await camp.putMany(coll, docs, coll === 'gm_locations' ? `Map positions: ${docs.length} hidden places` : `Map positions: ${docs.length} places`);
    }
    await camp.put('meta', { id: 'map', name: file.name || '', image: file.image, width: file.width, height: file.height, built: file.built || '' }, 'Region map');
    toast(`${placedN} places and routes are on the map.${missing.length ? ` ${missing.length} have no position: ${missing.slice(0, 6).join(', ')}${missing.length > 6 ? '…' : ''}.` : ''}`);
    if (!map) start(); else draw();
  }

  return {
    update(coll) {
      if (coll === 'meta' && meta() && !map) { start(); return; }
      if (['locations', 'gm_locations', 'gm_notes', 'meta', 'regions', 'journeys'].includes(coll)) draw();
    },
    unmount() { gone = true; map?.remove(); map = null; },
  };
}
