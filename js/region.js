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
//
// A wild Pokemon list is { common: [6 slots], uncommon: [6], rare: [6] }, one slot per d6 row.
// A slot is null (empty: the generator rerolls it) or { species, marks }.
import { load as loadRules } from './rules.js';
import { newId } from './backend.js';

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

/** The lists a route actually uses: an active swarm, else its own lists, else its biome's. */
export function effectiveLists(route, biomes, swarms) {
  const swarm = swarms.find(s => s.routeId === route.id && s.active);
  if (route.lists) return { lists: route.lists, source: 'route', swarm };
  const biome = biomes.find(b => b.id === route.biomeId);
  return { lists: biome?.lists || null, source: biome ? 'biome' : 'none', biome, swarm };
}

// ------------------------------------------------------------------ import file -> records
/**
 * Turns a tasmere-region.json import into campaign records, with fresh ids.
 * what = 'all' (regions, biomes, places, routes) or 'biomes' (regions and biomes only).
 * Returns { regions, biomes, locations, gmLocations, gmNotes, restricted, counts }.
 */
export function fromImport(file, what = 'all') {
  if (file?.app !== 'tasmere-companion' || file?.kind !== 'region-import') {
    throw new Error("That file isn't a region import. Pick App-Import/tasmere-region.json (made by tools/build_region.py).");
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
  if (recs.biomes.length) await camp.putMany('biomes', recs.biomes, `${label}: ${recs.biomes.length} biomes`);
  if (recs.locations.length) await camp.putMany('locations', recs.locations, `${label}: ${recs.locations.length} places`);
  if (recs.gmLocations.length) await camp.putMany('gm_locations', recs.gmLocations, `${label}: ${recs.gmLocations.length} hidden places`);
  if (recs.gmNotes.length) await camp.putMany('gm_notes', recs.gmNotes, `${label}: GM notes`);
  if (recs.restricted.length) await camp.putMany('meta', [{ id: 'restricted', list: recs.restricted }], `${label}: restricted Pokemon`);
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
