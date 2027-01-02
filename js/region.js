// The region builder's rules (feature 18): the campaign's dex, wild Pokemon lists and their
// markers, the checks on a list slot, and turning an import file into campaign records.
//
// Records, all in the open campaign:
//   regions/{id}       { name, description, order }
//   biomes/{id}        { regionId, name, where, habitats, lists, notes }
//   locations/{id}     a place players can see: town, city, poi, daycare, hideout, route, rail, ferry
//   gm_locations/{id}  a place hidden from players (same shape). Revealing moves it to locations.
//   gm_notes/{id}      the GM-only part of a place, under the same id as the place
//   swarms/{id}        { routeId, species, started, ends, note, active }
//   meta/restricted    { list: [{ species, foundOnly, why, biomeIds, placedByGM }] }
//   gm_lists/{id}      { lists } the full wild list of the biome or place with the same id
//
// A wild Pokemon list is { common: [6 slots], uncommon: [6], rare: [6] }, one slot per d6 row.
// A slot is null (empty: the generator rerolls it) or { species, marks, visible }.
//
// Wild lists are the GM's: the full list is in gm_lists, which players can't read, and only the
// owner changes it. The biome or place keeps a players' copy in its own `lists` (publicLists):
// a slot the GM has made visible shows its species, and any other filled slot is { hidden: true }
// ("a Pokemon lives here"). Every filled slot starts hidden.
import { load as loadRules } from './rules.js';
import { newId } from './backend.js';
import { toast } from './ui.js';

export const COLUMNS = [['common', 'Common'], ['uncommon', 'Uncommon'], ['rare', 'Rare']];
export const emptyLists = () => ({ common: Array(6).fill(null), uncommon: Array(6).fill(null), rare: Array(6).fill(null) });

export const KINDS = {
  city: { label: 'City', group: 'towns' },
  town: { label: 'Town', group: 'towns' },
  poi: { label: 'Point of interest', group: 'places' },
  daycare: { label: 'Day care', group: 'places' },
  hideout: { label: 'Villain hideout', group: 'places' },
  route: { label: 'Route', group: 'routes' },
  rail: { label: 'Railway', group: 'travel' },
  ferry: { label: 'Ferry lane', group: 'travel' },
};
export const GROUPS = [['towns', 'Towns'], ['places', 'Places'], ['routes', 'Routes'], ['travel', 'Rail and ferries'], ['biomes', 'Biomes']];

// Which list column a dex rarity belongs in. Fossil and Special Pokemon are never on the tables:
// fossils are revived and the Special legends are placed by the GM (Setting/Biome-Encounters.md).
const COLUMN_OF = { Common: 'common', Uncommon: 'uncommon', Rare: 'rare', 'Very Rare': 'rare', 'Ultra Rare': 'rare', Pseudo: 'rare' };
const STAR = new Set(['Ultra Rare', 'Pseudo']);

/** The campaign's dex: Map name -> { name, rarity, types, row }. Empty if it has no rules data. */
export async function loadDex(camp, setting) {
  let data;
  try { data = await loadRules(camp); } catch { return new Map(); }
  const kind = setting === 'standard' ? 'pokemon-standard' : 'pokemon-tasmere';
  const dex = new Map();
  for (const e of data.entries) {
    if (e.kind !== kind) continue;
    dex.set(e.name, { name: e.name, rarity: e.row.Rarity || '', types: [e.row.Type1, e.row.Type2].filter(t => t && t !== '-'), row: e.row });
  }
  return dex;
}

/**
 * Checks a species for a list slot. Returns { ok, slot, error, warning }.
 * - only species in the campaign's dex
 * - no Fossil or Special Pokemon
 * - a restricted Pokemon only in its listed biomes (biomeId is the biome the list belongs to)
 * Markers are worked out, not typed: † when the column differs from the dex rarity, ★ for an
 * Ultra Rare or Pseudo-legendary, 📍 for a restricted species.
 */
export function checkSlot(dex, restricted, species, column, biomeId) {
  const name = String(species || '').trim();
  if (!name) return { ok: true, slot: null };
  const entry = dex.get(name) || [...dex.values()].find(d => d.name.toLowerCase() === name.toLowerCase());
  if (!dex.size) return { ok: false, error: "This campaign has no rules data yet, so there's no dex to check against. The owner can load it from the Rules screen." };
  if (!entry) return { ok: false, error: `${name} isn't in this campaign's dex.` };
  const want = COLUMN_OF[entry.rarity];
  if (!want) return { ok: false, error: `${entry.name} is ${entry.rarity}: ${entry.rarity === 'Fossil' ? 'fossils are revived, not found wild' : 'placed by the GM, not rolled'}.` };
  const rule = restricted.find(r => r.species === entry.name);
  if (rule?.placedByGM) return { ok: false, error: `${entry.name} is placed by the GM, not rolled. ${rule.foundOnly}` };
  if (rule && biomeId && !rule.biomeIds.includes(biomeId)) {
    return { ok: false, error: `${entry.name} is restricted to certain places: ${rule.foundOnly}.` };
  }
  let marks = '';
  if (want !== column) marks += '†';
  if (rule) marks += '📍';
  if (STAR.has(entry.rarity) && column === 'rare') marks += '★';
  const warning = want !== column ? `${entry.name} is ${entry.rarity} in the dex, so it's marked † in the ${column} column.` : '';
  return { ok: true, slot: { species: entry.name, marks }, warning };
}

/**
 * The lists a route actually uses: an active swarm, else its own lists, else its biome's.
 * `full(id)` gives the GM's full list of a biome or place (fullOf), else the players' copy is used.
 */
export function effectiveLists(route, biomes, swarms, full = () => null) {
  const swarm = swarms.find(s => s.routeId === route.id && s.active);
  if (route.lists) return { lists: full(route.id) || route.lists, source: 'route', swarm };
  const biome = biomes.find(b => b.id === route.biomeId);
  return { lists: biome ? full(biome.id) || biome.lists || null : null, source: biome ? 'biome' : 'none', biome, swarm };
}

// ------------------------------------------------------------------ GM-only lists
/** The players' copy of a full list: visible slots by name, other filled slots { hidden: true }. */
export function publicLists(full) {
  if (!full) return null;
  return Object.fromEntries(COLUMNS.map(([c]) => [c, Array.from({ length: 6 }, (_, i) => {
    const s = full[c]?.[i];
    if (!s || (!s.species && !s.hidden)) return null;
    return s.visible && s.species ? { species: s.species, marks: s.marks || '', visible: true } : { hidden: true };
  })]));
}

/** A function id → the full list of that biome or place, for the owner; null for players. */
export const fullOf = camp => id => (camp.isOwner ? camp.get('gm_lists', id)?.lists || null : null);

/** How many filled slots a list has, and how many of them players can see. */
export function listCounts(lists) {
  const slots = COLUMNS.flatMap(([c]) => lists?.[c] || []).filter(s => s && (s.species || s.hidden));
  return { filled: slots.length, visible: slots.filter(s => s.visible).length };
}

/**
 * Saves a biome's or place's full list (owner only): the full list in gm_lists, the players' copy
 * on the record itself. `coll` is where the record lives (biomes, locations or gm_locations).
 * `label` goes in the owner's history and may name hidden Pokemon; the shared history gets
 * `publicLabel`, which must not.
 */
export async function saveLists(camp, coll, doc, lists, label, publicLabel = `Wild Pokemon: ${doc.name}`) {
  await camp.put('gm_lists', { id: doc.id, lists }, label);
  await camp.put(coll, { ...doc, lists: publicLists(lists) }, coll === 'gm_locations' ? label : publicLabel);
}

/** Drops a place's own list (it goes back to its biome's). */
export async function dropLists(camp, coll, doc, label) {
  const { lists, ...rest } = doc;
  await camp.put(coll, rest, label);
  if (camp.get('gm_lists', doc.id)) await camp.del('gm_lists', doc.id, label);
}

/** True if a list on a record names a Pokemon players aren't meant to see. */
export const leaks = lists => !!lists && COLUMNS.some(([c]) => (lists[c] || []).some(s => s?.species && !s.visible));

const LIST_COLLS = ['biomes', 'locations', 'gm_locations'];

/**
 * Moves wild lists that name hidden Pokemon on the record itself (campaigns from before 29 Dec
 * 2026, a copied setup, an undo from the History screen) into gm_lists, keeping what was visible,
 * and leaves the players' copy on the record. Shared history entries that hold such lists move to
 * the owner's gm_history. Owner only; runs when the owner opens the campaign and after changes to
 * places and biomes. Returns how many lists moved.
 */
/**
 * Wild Pokemon lists are the GM's: moves any still on players' records into gm_lists, on the
 * owner's device, once the World screen (or anything else) has loaded the places, biomes and lists,
 * and again after a change to them (an undo or a copied setup can put a full list back on a shared
 * record). Returns an off function.
 */
export function startSecuring(camp) {
  if (!camp.isOwner) return () => {};
  const LISTS = ['history', 'gm_history', 'gm_lists', 'biomes', 'locations', 'gm_locations'];
  let on = true, busy = false, again = false, t;
  const secure = async () => {
    if (!on || !LISTS.every(c => camp.isLoaded(c))) return;
    if (busy) { again = true; return; }
    busy = true;
    try {
      const n = await secureLists(camp);
      if (n && on) toast(`${n} wild Pokemon list${n > 1 ? 's are' : ' is'} now hidden from players. Reveal Pokemon one by one on the Region screen.`);
    } catch (e) { console.error('lists', e); }
    busy = false;
    if (again) { again = false; secure(); }
  };
  secure();
  const off = camp.onChange(coll => { if (LISTS.includes(coll)) { clearTimeout(t); t = setTimeout(secure, 400); } });
  return () => { on = false; clearTimeout(t); off(); };
}

export async function secureLists(camp) {
  if (!camp.isOwner) return 0;
  // old history entries with full lists: players can read `history`, so they go to gm_history
  const shared = camp.all('history').filter(h => ['biomes', 'locations'].includes(h.coll) && (leaks(h.before?.lists) || leaks(h.after?.lists)));
  if (shared.length) {
    camp.flushHistory?.();
    for (const h of shared) { await camp.put('gm_history', h); await camp.del('history', h.id); }
  }
  const gm = [], byColl = { biomes: [], locations: [], gm_locations: [] };
  for (const coll of LIST_COLLS) {
    for (const doc of camp.all(coll)) {
      // a hidden place's record is owner-only, but its list still belongs in gm_lists
      if (!doc.lists || !(leaks(doc.lists) || (coll === 'gm_locations' && !camp.get('gm_lists', doc.id)))) continue;
      if (!COLUMNS.some(([c]) => (doc.lists[c] || []).some(s => s?.species))) continue;
      const full = Object.fromEntries(COLUMNS.map(([c]) => [c, Array.from({ length: 6 }, (_, i) => {
        const s = doc.lists[c]?.[i];
        return s?.species ? { species: s.species, marks: s.marks || '', visible: !!s.visible } : null;
      })]));
      gm.push({ id: doc.id, lists: full });
      byColl[coll].push({ ...doc, lists: publicLists(full) });
    }
  }
  if (!gm.length) return 0;
  await camp.putMany('gm_lists', gm, `Wild Pokemon lists hidden from players: ${gm.length}`);
  for (const [coll, docs] of Object.entries(byColl)) if (docs.length) await camp.putMany(coll, docs);
  return gm.length;
}

// ------------------------------------------------------------------ import file -> records
/**
 * Turns a tasmere-region.json import into campaign records, with fresh ids.
 * what = 'all' (regions, biomes, places, routes) or 'biomes' (regions and biomes only).
 * Returns { regions, biomes, locations, gmLocations, gmNotes, restricted, counts }.
 */
export function fromImport(file, what = 'all') {
  if (file?.app !== 'tasmere-companion' || file?.kind !== 'region-import') {
    throw new Error("That file isn't a region import. Pick a region file, such as tasmere-region.json.");
  }
  const regionId = new Map(), biomeId = new Map(), locId = new Map();
  const regions = file.regions.map(r => {
    const id = newId(); regionId.set(r.key, id);
    return { id, name: r.name, description: r.description || '', order: r.order ?? 0 };
  });
  const biomes = file.biomes.map(b => {
    const id = newId(); biomeId.set(b.key, id);
    return { id, regionId: regionId.get(b.regionKey) || '', name: b.name, where: b.where || '', habitats: b.habitats || '',
      lists: b.lists, notes: b.notes || '' };
  });
  const biomeByName = new Map(file.biomes.map(b => [b.name, biomeId.get(b.key)]));
  const restricted = (file.restricted || []).map(r => ({
    species: r.species, foundOnly: r.foundOnly, why: r.why, placedByGM: !!r.placedByGM,
    biomeIds: (r.biomes || []).map(n => biomeByName.get(n)).filter(Boolean),
  }));
  const out = { regions, biomes, locations: [], gmLocations: [], gmNotes: [], restricted };
  if (what === 'all') {
    for (const l of file.locations) locId.set(l.key, newId());
    for (const l of file.locations) {
      const id = locId.get(l.key);
      const rec = {
        id, kind: l.kind, name: l.name, number: l.number ?? null, area: l.area || '', group: l.group || '',
        regionId: regionId.get(l.regionKey) || '', biomeId: biomeId.get(l.biomeKey) || '',
        theme: l.theme || '', description: l.description || '', localType: l.localType || '',
        services: l.services || null, nearby: l.nearby || { towns: [], places: [] }, notes: '',
      };
      if (l.mart) rec.mart = { tweaks: [], coastal: !!l.mart.coastal, surrounds: l.mart.surrounds || [] };
      if (l.route) rec.route = { ...l.route, ends: l.route.ends.map(k => locId.get(k) || '') };
      if (l.rail) rec.rail = { stops: l.rail.stops.map(k => locId.get(k) || '') };
      (l.hidden ? out.gmLocations : out.locations).push(rec);
      const gm = l.gm || {};
      const text = gmText(gm);
      if (text || gm.nearby) out.gmNotes.push({ id, text, nearby: gm.nearby || null, localPlaces: gm.localPlaces || [] });
    }
  }
  out.counts = { regions: regions.length, biomes: biomes.length, places: out.locations.length + out.gmLocations.length, hidden: out.gmLocations.length };
  return out;
}

/** The GM-only fields of an imported place, as one block of notes the owner can edit. */
function gmText(gm) {
  const parts = [];
  if (gm.basedOn) parts.push(`Based on: ${gm.basedOn}`);
  if (gm.theme) parts.push(gm.theme);
  if (gm.gymWhy) parts.push(`Gym: ${gm.gymWhy}`);
  if (gm.contest) parts.push(`Contest Hall: ${gm.contest}`);
  if (gm.hooks) parts.push(`Hooks: ${gm.hooks}`);
  for (const n of gm.notes || []) parts.push(n);
  return parts.join('\n\n');
}

/** Saves imported records into a campaign, a collection at a time. */
export async function saveImport(camp, recs, label) {
  if (recs.regions.length) await camp.putMany('regions', recs.regions, `${label}: ${recs.regions.length} regions`);
  // every wild list goes to gm_lists, all hidden; the biome keeps only the players' copy
  const full = recs.biomes.filter(b => b.lists).map(b => ({ id: b.id, lists: hideAll(b.lists) }));
  if (full.length) await camp.putMany('gm_lists', full, `${label}: wild Pokemon lists (hidden)`);
  recs.biomes = recs.biomes.map(b => (b.lists ? { ...b, lists: publicLists(hideAll(b.lists)) } : b));
  if (recs.biomes.length) await camp.putMany('biomes', recs.biomes, `${label}: ${recs.biomes.length} biomes`);
  if (recs.locations.length) await camp.putMany('locations', recs.locations, `${label}: ${recs.locations.length} places`);
  if (recs.gmLocations.length) await camp.putMany('gm_locations', recs.gmLocations, `${label}: ${recs.gmLocations.length} hidden places`);
  if (recs.gmNotes.length) await camp.putMany('gm_notes', recs.gmNotes, `${label}: GM notes`);
  if (recs.restricted.length) await camp.putMany('meta', [{ id: 'restricted', list: recs.restricted }], `${label}: restricted Pokemon`);
}

// ------------------------------------------------------------------ import into a campaign that has a region
// Regions and biomes match by name, places by kind and name, hidden or not. One the campaign
// already has is kept, with only its empty fields filled in from the file: nothing the GM typed,
// revealed or hid changes. Anything new comes in as a fresh import would. replaceTravel: a route's
// or ferry lane's travel time from the file replaces the one it has (when the file gives one).

const isEmpty = v => v == null || v === '' || (Array.isArray(v) && !v.length)
  || (typeof v === 'object' && !Array.isArray(v) && Object.values(v).every(isEmpty));
const isPlain = v => v && typeof v === 'object' && !Array.isArray(v);

/** `have` with its empty fields (deep, in plain objects) taken from `from`. Never changes ids. */
export function fillEmpty(have, from) {
  const out = { ...have };
  for (const [k, v] of Object.entries(from || {})) {
    if (k === 'id' || isEmpty(v)) continue;
    if (isEmpty(out[k])) out[k] = v;
    else if (isPlain(out[k]) && isPlain(v)) out[k] = fillEmpty(out[k], v);
  }
  return out;
}

const DISTANCE_NOTE = /^Real distance: /;
/** GM notes text with the file's "Real distance" paragraph in place of any old one. */
function withDistance(text, fileText) {
  const note = (fileText || '').split('\n\n').find(p => DISTANCE_NOTE.test(p));
  if (!note) return text || '';
  const kept = (text || '').split('\n\n').filter(p => p && !DISTANCE_NOTE.test(p));
  return [...kept, note].join('\n\n');
}

/**
 * Merges a region import file into what a campaign already has.
 * have: { regions, biomes, places (shared and hidden, each with _coll), gmNote(id), gmList(id), restricted }.
 * Returns recs for saveMerge: { regions, biomes, locations, gmLocations, gmNotes, listIds, restricted, counts }.
 */
export function mergeImport(file, have, { what = 'all', replaceTravel = false } = {}) {
  const recs = fromImport(file, what);
  const idMap = new Map();   // the file's fresh id -> the id the campaign already uses
  const match = (list, existing, key) => {
    const by = new Map(existing.map(x => [key(x), x]));
    return list.map(r => { const e = by.get(key(r)); if (e) idMap.set(r.id, e.id); return [r, e]; });
  };
  const id = x => idMap.get(x) || x;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const counts = { regions: 0, biomes: 0, places: 0, hidden: 0, filled: 0, travel: 0, restricted: 0 };
  const out = { regions: [], biomes: [], locations: [], gmLocations: [], gmNotes: [], listIds: new Set(), restricted: null, counts };

  const regionPairs = match(recs.regions, have.regions, x => x.name);
  const biomePairs = match(recs.biomes, have.biomes, x => x.name);
  const placeKey = x => `${x.kind}|${x.name}`;
  const placePairs = match([...recs.locations.map(r => [r, 'locations']), ...recs.gmLocations.map(r => [r, 'gm_locations'])].map(([r, c]) => ({ ...r, _coll: c })),
    have.places, placeKey);

  const keep = (put, e, merged) => { if (!same(merged, e)) { put.push(merged); counts.filled++; } };

  for (const [r, e] of regionPairs) {
    if (!e) { out.regions.push(r); counts.regions++; } else keep(out.regions, e, fillEmpty(e, r));
  }
  for (const [r, e] of biomePairs) {
    const rec = { ...r, regionId: id(r.regionId) };
    if (!e) { out.biomes.push(rec); if (rec.lists) out.listIds.add(rec.id); counts.biomes++; continue; }
    // a biome's wild lists come in only when it has none at all (a list the GM has filled is theirs)
    const { lists, ...rest } = rec;
    const merged = fillEmpty(e, rest);
    if (lists && !have.gmList(e.id) && isEmpty(e.lists)) { merged.lists = lists; out.listIds.add(e.id); }
    keep(out.biomes, e, merged);
  }
  const gmFile = new Map(recs.gmNotes.map(n => [n.id, n]));
  for (const [r, e] of placePairs) {
    const { _coll, ...rec } = r;
    rec.regionId = id(rec.regionId); rec.biomeId = id(rec.biomeId);
    if (rec.route) rec.route = { ...rec.route, ends: rec.route.ends.map(id) };
    if (rec.rail) rec.rail = { stops: rec.rail.stops.map(id) };
    const note = gmFile.get(r.id);
    if (!e) {
      (_coll === 'gm_locations' ? out.gmLocations : out.locations).push(rec);
      if (note) out.gmNotes.push(note);
      counts.places++; if (_coll === 'gm_locations') counts.hidden++;
      continue;
    }
    const { _coll: coll, _hidden, ...was } = e;
    const merged = fillEmpty(was, rec);
    // a route's or railway's ends are filled one at a time: a route with one end set gets the other
    if (merged.route?.ends && rec.route) merged.route = { ...merged.route, ends: merged.route.ends.map((x, i) => x || rec.route.ends[i] || '') };
    if (merged.rail?.stops && rec.rail && merged.rail.stops.length === rec.rail.stops.length) merged.rail = { stops: merged.rail.stops.map((x, i) => x || rec.rail.stops[i]) };
    const fileDays = +rec.route?.travelDays > 0 ? +rec.route.travelDays : null;
    if (fileDays && replaceTravel && merged.route) merged.route = { ...merged.route, travelDays: fileDays };
    const travelFromFile = fileDays && merged.route?.travelDays === fileDays && was.route?.travelDays !== fileDays;
    if (travelFromFile) counts.travel++;
    if (!same(merged, was)) { (coll === 'gm_locations' ? out.gmLocations : out.locations).push(merged); counts.filled++; }
    if (note) {
      const old = have.gmNote(e.id);
      const base = old ? { ...old } : { id: e.id, text: '', nearby: null, localPlaces: [] };
      let n = fillEmpty(base, { ...note, id: e.id });
      if (fileDays && merged.route?.travelDays === fileDays) n = { ...n, text: withDistance(n.text, note.text) };
      if (!old || !same(n, old)) out.gmNotes.push(n);
    }
  }
  // restricted Pokemon: the file's species the campaign doesn't list yet
  const species = new Set(have.restricted.map(r => r.species));
  const more = recs.restricted.filter(r => !species.has(r.species)).map(r => ({ ...r, biomeIds: r.biomeIds.map(id) }));
  if (more.length) { out.restricted = [...have.restricted, ...more]; counts.restricted = more.length; }
  return out;
}

/** Saves what mergeImport returned. New wild lists go in hidden, as in a fresh import. */
export async function saveMerge(camp, recs, label) {
  if (recs.regions.length) await camp.putMany('regions', recs.regions, `${label}: ${recs.regions.length} regions`);
  const full = recs.biomes.filter(b => recs.listIds.has(b.id)).map(b => ({ id: b.id, lists: hideAll(b.lists) }));
  if (full.length) await camp.putMany('gm_lists', full, `${label}: wild Pokemon lists (hidden)`);
  const biomes = recs.biomes.map(b => (recs.listIds.has(b.id) ? { ...b, lists: publicLists(hideAll(b.lists)) } : b));
  if (biomes.length) await camp.putMany('biomes', biomes, `${label}: ${biomes.length} biomes`);
  if (recs.locations.length) await camp.putMany('locations', recs.locations, `${label}: ${recs.locations.length} places`);
  if (recs.gmLocations.length) await camp.putMany('gm_locations', recs.gmLocations, `${label}: ${recs.gmLocations.length} hidden places`);
  if (recs.gmNotes.length) await camp.putMany('gm_notes', recs.gmNotes, `${label}: GM notes`);
  if (recs.restricted) await camp.putMany('meta', [{ id: 'restricted', list: recs.restricted }], `${label}: restricted Pokemon`);
}

const hideAll = lists => Object.fromEntries(COLUMNS.map(([c]) => [c, (lists[c] || Array(6).fill(null)).map(s => (s?.species ? { species: s.species, marks: s.marks || '', visible: false } : null))]));

// ------------------------------------------------------------------ local places
// A town's local places (the Ironbark Lab, The Vault...) are GM notes: gm_notes/{town id}.localPlaces,
// [{ name, text, hidden, visible }]. One the owner shows to players is copied, name and text only, to
// the town's own record as `localPlaces`, which players read. Hiding it again takes the copy away.
// A hidden town's copy is on its owner-only record, so players see it once the town is revealed.

/** The players' copy of a town's local places: the ones the owner has shown. */
export const publicLocalPlaces = list => (list || []).filter(lp => lp.visible).map(lp => ({ name: lp.name, text: lp.text || '' }));

/** Shows one of a place's local places to players, or hides it again (owner only). */
export async function setLocalPlaceVisible(camp, placeId, index, visible) {
  const notes = camp.get('gm_notes', placeId);
  const lp = notes?.localPlaces?.[index];
  if (!lp) return;
  const list = notes.localPlaces.map((l, i) => (i === index ? { ...l, visible } : l));
  await camp.put('gm_notes', { ...notes, localPlaces: list }, `${visible ? 'Shown to players' : 'Hidden from players'}: ${lp.name}`);
  const coll = camp.get('locations', placeId) ? 'locations' : 'gm_locations';
  const place = camp.get(coll, placeId);
  if (!place) return;
  const pub = publicLocalPlaces(list);
  const { localPlaces, ...rest } = place;
  await camp.put(coll, pub.length ? { ...rest, localPlaces: pub } : rest,
    `${visible ? 'Local place shown to players' : 'Local place hidden from players'}: ${lp.name} (${place.name})`);
}

/** Copies the setup collections of one campaign into another (feature 26, "copy setup"). */
export async function copySetup(fromCamp, toCamp, collections) {
  for (const c of collections) {
    const docs = fromCamp.all(c);
    if (docs.length) await toCamp.putMany(c, docs, `Copied from ${fromCamp.record.name}: ${c.replace('gm_', 'GM ')}`);
  }
}

/** A place by id, whether players can see it or not (the owner has both). */
export function findPlace(camp, id) {
  return camp.get('locations', id) || camp.get('gm_locations', id);
}

export function placeName(camp, id) {
  return findPlace(camp, id)?.name || '(unknown place)';
}
