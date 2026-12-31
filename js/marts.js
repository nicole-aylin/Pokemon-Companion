// Pokemarts with weekly stock (feature 5): the regional item list, per-town tweaks, the Sunday
// night restock and buying from a shelf.
//
// The default list (settled 31 Dec 2026, To-Revisit.md): the everyday basics are always on the
// shelf, plus Honey in an inland town or Bait in a coastal one, and a Pokedoll in a random
// Pokemon's shape. Each week a mart draws 20 more items by weight (cheaper items more often), and
// adds berries and practical gear that suit the town's surrounds (mosquito netting in the tropics,
// ice terrain gear in the snow). The table edits all of it on the Marts screen.
//
// Records:
//   marts/regional          { items: [row], picks }  the regional list. A row is
//                            { item, weight, min, max, always }: weight is how often it is picked
//                            (0 = never), min..max the quantity rolled, always = on every shelf
//                            with no limit. picks = how many weighted items each mart rolls a week.
//   location.mart           { tweaks: [{ item, op: 'add'|'remove'|'change', weight, min, max,
//                            price, always }], coastal, surrounds: [key] }  a town's changes to the
//                            regional list, on the town itself (so a hidden town's tweaks stay
//                            hidden). coastal and surrounds are guessed from the town's text when
//                            unset (guessCoastal, guessSurrounds).
//   stock/{week}_{town id}  { week (Monday, ISO), locationId, town, items: [{ item, qty, left,
//                            price, note, local }], rolledBy, at, gameDate, from ('restock' | 'by hand') }
//                            qty and left are null for an always-stocked item (no limit). note is
//                            the Pokedoll's shape; local marks an item from the town's surrounds.
//   gm_stock/…              the same, for a town hidden from players
//
// A week runs Monday to Sunday: the restock happens when the calendar passes from Sunday to Monday.
// Only the mart where the party is gets stock, and only it shows (partyTown): a town the party
// reaches later in the week is stocked when they arrive (stockHere), so no other town's shelf is
// ever rolled or seen.
import { addDays, weekday, longDate } from './days.js';
import { itemPrice, ItemMap } from './characters.js';
import { load as loadRules } from './rules.js';

export const DEFAULT_PICKS = 20;
/** Berries a mart rolls each week when its surrounds don't say. */
export const DEFAULT_BERRIES = 2;

/** The Monday (ISO) of the mart week a date falls in. Sunday belongs to the week before. */
export const weekOf = iso => (iso ? addDays(iso, -((weekday(iso) + 6) % 7)) : '');
export const stockId = (week, locationId) => `${week}_${locationId}`;

/** Towns and cities with a Pokemart. A town with no services set has one (the import's default). */
export const hasMart = p => (p.kind === 'city' || p.kind === 'town') && p.services?.pokemart !== false;

// ------------------------------------------------------------------ the default list
// Always on the shelf, with no limit: the everyday basics. Honey (inland) and Bait (coastal) are
// added by the town (localRows), and the Pokedoll gets a random shape when the stock is rolled.
export const ALWAYS_ITEMS = ['Pokeball', 'Potion', 'Antidote', 'Paralyze Heal', 'Awakening', 'Burn Heal', 'Ether',
  'Ice Heal', 'Rations', 'Pokefood (Basic)', 'Flashlight', 'Shovel', 'Sleeping Bag', 'Tent', 'Cooking Equipment',
  'Rope', 'Compass', 'Binoculars', 'Pokedoll', 'Chalk', 'Grooming Kit'];
const norm = n => String(n || '').toLowerCase().replace(/[^a-z0-9()]+/g, '');
const ALWAYS_SET = new Set(ALWAYS_ITEMS.map(norm));
const isAlways = name => ALWAYS_SET.has(norm(name));

// A town's surrounds: the practical gear always on its shelf, and how many berries it rolls a
// week. `match` guesses them from the town's name, area, description and biome.
export const SURROUNDS = {
  coast: { label: 'Coast', items: ['Flotation Device', 'Old Fishing Rod', 'Dive Ball'], berries: 2,
    match: /harbou?r|\bport|port\b|coast|bay|beach|shore|cove|reef|sea\b|seas\b|ferry|pearl|island|isle|strait|surf|dive|fishing|kelp|mussel/i },
  tropical: { label: 'Tropics and rainforest', items: ['Mosquito Netting', 'Insect repellent'], berries: 4,
    match: /tropic|rainforest|top end|wet season|cyclone|mangrove|lagoon|savanna|jungle/i },
  wetland: { label: 'Rivers, swamps and wetlands', items: ['Mosquito Netting', 'Flotation Device', 'Insect repellent'], berries: 2,
    match: /swamp|wetland|floodplain|marsh|river|lake/i },
  snow: { label: 'Snow, ice and alpine', items: ['Ice Terrain Gear', 'Thermal blanket', 'Go-Goggles'], berries: 1,
    match: /snow|ice\b|icy|glacier|\balp|polar|fiord|cold winter|frost/i },
  mountains: { label: 'Mountains and ranges', items: ['Climbing Kit', 'Thermal blanket', 'Signal Mirror'], berries: 1,
    match: /\bmount|\branges?\b|gorge|highland|cliff|tunnel/i },
  desert: { label: 'Desert and outback', items: ['Canteen (3 litres)', 'Go-Goggles', 'Flare Gun'], berries: 1,
    match: /desert|outback|dune|gibber|remote|station kids|dust|red centre/i },
  caves: { label: 'Caves and mines', items: ['Lantern', 'Night-Vision Goggles', 'Climbing Kit'], berries: 1,
    match: /cave|mine\b|mining|dugout|carved into the rock|opal|underground/i },
  volcanic: { label: 'Volcanoes and hot springs', items: ['Gas Mask', 'Go-Goggles', 'Thermal blanket'], berries: 1,
    match: /volcan|lava|\bash|geyser|hot spring|steam|crater|caldera/i },
  forest: { label: 'Forest and bush', items: ['Insect repellent', 'Survival Glowsticks', 'Waterproof Lighter or Match Case'], berries: 3,
    match: /forest|bush|woodland|eucalypt|kauri|gum\b|wood\b/i },
  farmland: { label: 'Farms, orchards and gardens', items: ['Rice/Wheat/Potato/Fruit Seeds'], berries: 5,
    match: /farm|wheat|sheep|orchard|garden|vineyard|wine|berry|harvest|market garden|paddock/i },
};
const townText = (t, biome) => [t?.name, t?.description, t?.localType, biome?.name].filter(Boolean).join(' ');
/** Whether a town is on the coast: its own setting, else a guess from its text. */
export function isCoastal(t, biome) {
  if (typeof t?.mart?.coastal === 'boolean') return t.mart.coastal;
  return SURROUNDS.coast.match.test(townText(t, biome));
}
/** A town's surrounds keys: its own setting, else a guess from its text. */
export function surroundsOf(t, biome) {
  if (Array.isArray(t?.mart?.surrounds)) return t.mart.surrounds.filter(k => SURROUNDS[k]);
  const text = townText(t, biome);
  return Object.keys(SURROUNDS).filter(k => SURROUNDS[k].match.test(text));
}
/** How many berries a town rolls a week: the most its surrounds give, else DEFAULT_BERRIES. */
export function berriesOf(t, biome) {
  if (Number.isFinite(t?.mart?.berries)) return Math.max(0, t.mart.berries);
  const ks = surroundsOf(t, biome);
  return ks.length ? Math.max(...ks.map(k => SURROUNDS[k].berries)) : DEFAULT_BERRIES;
}
/**
 * The rows a town adds for itself, before its tweaks: Honey (inland) or Bait (coastal), and its
 * surrounds' gear, all always in stock. Items not in the item list are left out.
 */
export function localRows(t, items = new Map(), biome = null) {
  const names = [isCoastal(t, biome) ? 'Bait' : 'Honey', ...surroundsOf(t, biome).flatMap(k => SURROUNDS[k].items)];
  const out = new Map();
  for (const n of names) {
    const k = items.resolve ? items.resolve(n) : items.has(n) ? n : null;
    if (k && !out.has(k.toLowerCase())) out.set(k.toLowerCase(), { item: k, weight: 0, min: 1, max: 1, always: true, local: true });
  }
  return [...out.values()];
}
// Sections a Pokemart stocks, and how often (before the price tier below)
const SECTION_WEIGHT = [
  [/^Medicine/i, 4], [/^Poke Balls/i, 3], [/^Gear and Travel/i, 2],
  [/^Other Items/i, 2], [/^Held Items/i, 1], [/^Evolution Items/i, 1], [/^EXP Candies/i, 1],
  [/^Supplements/i, 1], [/^Mints/i, 1], [/^Skill Candies/i, 1],
];
// Never stocked by default: things a shop doesn't sell off the shelf
const SKIP_SECTION = /Valuables|Phones|Pricing|Travel Costs|Other Tables|Battle Gimmick/i;

/**
 * The starting regional list from the setting's items: Map name → row (with `_section`).
 * Items with no price aren't stocked (they can't be bought). Cheaper items come up more often
 * and in bigger stacks.
 */
export function defaultList(items) {
  const out = [];
  for (const [name, row] of items) {
    const section = row._section || '';
    const price = itemPrice(row);
    if (!price || SKIP_SECTION.test(section)) continue;
    if (/tera orb/i.test(name)) continue;
    if (isAlways(name)) { out.push({ item: name, weight: 0, min: 1, max: 1, always: true }); continue; }
    if (/^(honey|bait)$/i.test(name.trim())) continue;   // a town's own, by its coast (localRows)
    if (/^Berries/i.test(section)) continue;              // rolled by the town's surrounds (berriesOf)
    const base = SECTION_WEIGHT.find(([re]) => re.test(section))?.[1];
    if (!base) continue;
    const tier = price <= 300 ? 4 : price <= 1000 ? 3 : price <= 3000 ? 2 : 1;   // cheaper more often
    const weight = base * tier;
    const [min, max] = price <= 300 ? [3, 8] : price <= 1000 ? [2, 5] : price <= 3000 ? [1, 3] : [1, 1];
    out.push({ item: name, weight, min, max, always: false });
  }
  return out.sort((a, b) => (b.always - a.always) || a.item.localeCompare(b.item));
}

// ------------------------------------------------------------------ a town's list
/**
 * The regional list with a town's own rows (localRows) and then its tweaks applied. Each row gains `price`: the tweak's price, else
 * the item list's. Rows with no price at all are kept (shown as "no price") but never rolled.
 */
export function townList(regional, tweaks = [], items = new Map(), local = []) {
  const rows = new Map((regional?.items || []).map(r => [r.item.toLowerCase(), { ...r, price: null, tweaked: false }]));
  for (const r of local) rows.set(r.item.toLowerCase(), { ...rows.get(r.item.toLowerCase()), ...r, price: null, tweaked: false });
  for (const t of tweaks || []) {
    const k = String(t.item || '').trim().toLowerCase();
    if (!k) continue;
    if (t.op === 'remove') { rows.delete(k); continue; }
    const cur = rows.get(k);
    if (!cur) {   // a new item for this town (a change to an item not on the list adds it)
      rows.set(k, { item: t.item.trim(), weight: num(t.weight, 1), min: num(t.min, 1), max: num(t.max, 1), always: !!t.always, price: num(t.price, null), tweaked: true });
    } else {
      rows.set(k, { ...cur, weight: num(t.weight, cur.weight), min: num(t.min, cur.min), max: num(t.max, cur.max),
        always: t.always ?? cur.always, price: num(t.price, cur.price), tweaked: true });
    }
  }
  for (const r of rows.values()) if (r.price === null) r.price = itemPrice(items.get(r.item)) ?? null;
  return [...rows.values()].sort((a, b) => (b.always - a.always) || a.item.localeCompare(b.item));
}
const num = (v, dflt) => (v === '' || v === null || v === undefined || !Number.isFinite(+v) ? dflt : +v);

// ------------------------------------------------------------------ rolling a week's stock
/**
 * Rolls one mart's stock from its list: every always-stocked item, then `picks` different items
 * drawn by weight, each with a quantity from min to max, then `berries` different berries from
 * `berryList` (rows like the list's, cheaper ones more often). A Pokedoll on the shelf gets a
 * random shape from `shapes` (species names). `rng` returns 0 ≤ x < 1.
 * Returns { items: [{ item, qty, left, price, note?, local? }], log: [text] }.
 */
export function rollStock(list, picks = DEFAULT_PICKS, rng = Math.random, { berries = 0, berryList = [], shapes = [] } = {}) {
  const sellable = list.filter(r => r.price);
  const items = [], log = [];
  for (const r of sellable.filter(r => r.always)) {
    const line = { item: r.item, qty: null, left: null, price: r.price };
    if (r.local) line.local = true;
    if (/^pok[eé] ?doll$/i.test(r.item) && shapes.length) line.note = `Shaped like a ${shapes[Math.floor(rng() * shapes.length)]}`;
    items.push(line);
  }
  const draw = (pool, n, local) => {
    for (let i = 0; i < Math.max(0, +n || 0) && pool.length; i++) {
      const total = pool.reduce((a, r) => a + +r.weight, 0);
      let x = rng() * total, pick = pool[pool.length - 1];
      for (const r of pool) { x -= +r.weight; if (x < 0) { pick = r; break; } }
      pool = pool.filter(r => r !== pick);
      const lo = Math.max(1, Math.min(+pick.min || 1, +pick.max || 1)), hi = Math.max(lo, +pick.max || lo);
      const qty = lo + Math.floor(rng() * (hi - lo + 1));
      items.push({ item: pick.item, qty, left: qty, price: pick.price, ...(local ? { local: true } : {}) });
      log.push(`${pick.item} ×${qty}`);
    }
  };
  draw(sellable.filter(r => !r.always && (+r.weight || 0) > 0), picks, false);
  const taken = new Set(items.map(i => i.item.toLowerCase()));
  draw(berryList.filter(r => r.price && (+r.weight || 0) > 0 && !taken.has(r.item.toLowerCase())), berries, true);
  items.sort((a, b) => ((b.qty === null) - (a.qty === null)) || a.item.localeCompare(b.item));
  return { items, log };
}

/** The berries a mart can roll: every priced berry in the item list, cheaper ones more often. */
export function berryRows(items) {
  const out = [];
  for (const [name, row] of items) {
    if (!/^Berries/i.test(row._section || '')) continue;
    const price = itemPrice(row);
    if (!price) continue;
    out.push({ item: name, weight: price <= 200 ? 4 : price <= 1000 ? 2 : 1, min: price <= 200 ? 2 : 1, max: price <= 200 ? 5 : 2, price });
  }
  return out;
}

// ------------------------------------------------------------------ the campaign's marts
/** The setting's items (Map name → row with `_section`), as the Bag reads them, with `.species`
 *  (the setting's species names). Empty without rules data. */
export async function loadItems(camp) {
  const setting = camp.record.config?.dex || (camp.record.setting === 'standard' ? 'standard' : 'tasmere');
  const kind = `item-${camp.record.config?.items || setting}`;
  const items = new ItemMap();
  items.species = [];   // the setting's species, for a Pokedoll's shape
  try {
    const data = await loadRules(camp);
    for (const e of data.entries) {
      if (e.kind === kind && !/Pricing|Travel Costs|Other Tables/i.test(e.section)) items.set(e.name, { ...e.row, _section: e.section });
      if (e.kind === `pokemon-${setting}` && e.name) items.species.push(e.name);
    }
  } catch { /* no rules data */ }
  return items;
}

/** The marts this person can see: [{ town, hidden, coll (where its stock goes) }]. */
export function martTowns(camp) {
  const list = camp.all('locations').filter(hasMart).map(town => ({ town, hidden: false, coll: 'stock' }));
  if (camp.isOwner) list.push(...camp.all('gm_locations').filter(hasMart).map(town => ({ town, hidden: true, coll: 'gm_stock' })));
  return list.sort((a, b) => a.town.name.localeCompare(b.town.name));
}

/**
 * Rolls the week's stock for every mart (or only `only`, a list of town ids) that has none yet,
 * and logs it in the roll log. A player's device restocks only the towns players can see; the
 * owner's Marts screen offers the hidden ones. Returns [{ coll, id }] of the stock rolled.
 */
export async function restock(camp, week, { only = null, items = null, from = 'restock', gameDate = week } = {}) {
  const regional = camp.get('marts', 'regional');
  const itemMap = items || await loadItems(camp);
  const made = { stock: [], gm_stock: [] }, names = [];
  for (const { town, coll } of martTowns(camp)) {
    if (only && !only.includes(town.id)) continue;
    const id = stockId(week, town.id);
    if (camp.get(coll, id)) continue;
    const biome = town.biomeId ? camp.get('biomes', town.biomeId) : null;
    const list = townList(regional, town.mart?.tweaks, itemMap, localRows(town, itemMap, biome));
    const { items: shelf } = rollStock(list, regional?.picks ?? DEFAULT_PICKS, Math.random,
      { berries: berriesOf(town, biome), berryList: berryRows(itemMap), shapes: itemMap.species || [] });
    made[coll].push({ id, week, locationId: town.id, town: town.name, items: shelf, rolledBy: camp.me.email, at: Date.now(), gameDate, from });
    names.push(town.name);
  }
  for (const coll of ['stock', 'gm_stock']) if (made[coll].length) await camp.putMany(coll, made[coll]);
  // one roll log entry for the lot (gm_stock towns are named only as a count, so players don't learn of them)
  const shown = made.stock.map(s => s.town), hiddenN = made.gm_stock.length;
  if (names.length) {
    await camp.addRoll({ expr: 'Mart stock', result: { terms: [], total: names.length }, gameDate,
      why: `${from === 'restock' ? 'Sunday night restock' : from === 'arrival' ? 'The party arrived: stock rolled' : 'Stock rolled'} for the week of ${longDate(week)}: ${[shown.join(', '), hiddenN ? `${hiddenN} hidden mart${hiddenN > 1 ? 's' : ''}` : ''].filter(Boolean).join(', ')}` });
  }
  return [...made.stock.map(s => ({ coll: 'stock', id: s.id })), ...made.gm_stock.map(s => ({ coll: 'gm_stock', id: s.id }))];
}

/**
 * The town with a Pokemart where the party is (meta/party, set on the Travel screen), or null: on
 * the road, at a place with no mart, or nowhere set. A hidden town only for the owner.
 */
export function partyTown(camp) {
  if (camp.all('journeys').some(j => j.status === 'travelling')) return null;
  const id = camp.get('meta', 'party')?.placeId;
  const p = id ? camp.get('locations', id) || (camp.isOwner ? camp.get('gm_locations', id) : null) : null;
  return p && hasMart(p) ? p : null;
}

/** Stocks the party's town for the week of `iso` if it has no stock yet. Returns what restock() does. */
export async function stockHere(camp, iso = camp.today(), { from = 'arrival', gameDate = iso, items = null } = {}) {
  const t = partyTown(camp);
  if (!t || !camp.get('marts', 'regional')?.items?.length) return [];
  return restock(camp, weekOf(iso), { only: [t.id], from, gameDate, items });
}

/** Whether nothing has been bought from a stock yet (so a restock can be taken back). */
export const untouched = stock => (stock?.items || []).every(i => i.qty === null || i.left === i.qty);

/** A shelf line's cost for n of it. */
export const cost = (line, n) => (+line.price || 0) * Math.max(0, +n || 0);
