// Pokemarts with weekly stock (feature 5): the regional item list, per-town tweaks, the Sunday
// night restock and buying from a shelf.
//
// ⚠️ The rules have no mart list, weights or stock sizes. The default list below is the app's
// starting point, built from the setting's item list, and the table edits it on the Marts screen.
//
// Records:
//   marts/regional          { items: [row], picks }  the regional list. A row is
//                            { item, weight, min, max, always }: weight is how often it is picked
//                            (0 = never), min..max the quantity rolled, always = on every shelf
//                            with no limit. picks = how many weighted items each mart rolls a week.
//   location.mart           { tweaks: [{ item, op: 'add'|'remove'|'change', weight, min, max,
//                            price, always }] }  a town's changes to the regional list, on the town
//                            itself (so a hidden town's tweaks stay hidden)
//   stock/{week}_{town id}  { week (Monday, ISO), locationId, town, items: [{ item, qty, left,
//                            price }], rolledBy, at, gameDate, from ('restock' | 'by hand') }
//                            qty and left are null for an always-stocked item (no limit).
//   gm_stock/…              the same, for a town hidden from players
//
// A week runs Monday to Sunday: the restock happens when the calendar passes from Sunday to Monday.
// Only the mart where the party is gets stock, and only it shows (partyTown): a town the party
// reaches later in the week is stocked when they arrive (stockHere), so no other town's shelf is
// ever rolled or seen.
import { addDays, weekday, longDate } from './days.js';
import { itemPrice } from './characters.js';
import { load as loadRules } from './rules.js';

export const DEFAULT_PICKS = 10;

/** The Monday (ISO) of the mart week a date falls in. Sunday belongs to the week before. */
export const weekOf = iso => (iso ? addDays(iso, -((weekday(iso) + 6) % 7)) : '');
export const stockId = (week, locationId) => `${week}_${locationId}`;

/** Towns and cities with a Pokemart. A town with no services set has one (the import's default). */
export const hasMart = p => (p.kind === 'city' || p.kind === 'town') && p.services?.pokemart !== false;

// ------------------------------------------------------------------ the default list
// Always on the shelf, with no limit: the everyday basics (feature 5's Poke Balls and Potions,
// plus the food every trainer and Pokemon eats each day, Rules/12)
const ALWAYS = /^(poke ?ball|potion|rations|pokefood \(basic\))$/i;
// Sections a Pokemart stocks, and how often (before the price tier below)
const SECTION_WEIGHT = [
  [/^Medicine/i, 4], [/^Poke Balls/i, 3], [/^Gear and Travel/i, 2], [/^Berries/i, 1],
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
    if (ALWAYS.test(name.trim())) { out.push({ item: name, weight: 0, min: 1, max: 1, always: true }); continue; }
    const base = SECTION_WEIGHT.find(([re]) => re.test(section))?.[1];
    if (!base) continue;
    const tier = price <= 300 ? 3 : price <= 1000 ? 2 : 1;
    const weight = base * tier;
    const [min, max] = price <= 300 ? [3, 8] : price <= 1000 ? [2, 5] : price <= 3000 ? [1, 3] : [1, 1];
    out.push({ item: name, weight, min, max, always: false });
  }
  return out.sort((a, b) => (b.always - a.always) || a.item.localeCompare(b.item));
}

// ------------------------------------------------------------------ a town's list
/**
 * The regional list with a town's tweaks applied. Each row gains `price`: the tweak's price, else
 * the item list's. Rows with no price at all are kept (shown as "no price") but never rolled.
 */
export function townList(regional, tweaks = [], items = new Map()) {
  const rows = new Map((regional?.items || []).map(r => [r.item.toLowerCase(), { ...r, price: null, tweaked: false }]));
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
 * drawn by weight, each with a quantity from min to max. `rng` returns 0 ≤ x < 1.
 * Returns { items: [{ item, qty, left, price }], log: [text] }.
 */
export function rollStock(list, picks = DEFAULT_PICKS, rng = Math.random) {
  const sellable = list.filter(r => r.price);
  const items = [], log = [];
  for (const r of sellable.filter(r => r.always)) items.push({ item: r.item, qty: null, left: null, price: r.price });
  let pool = sellable.filter(r => !r.always && (+r.weight || 0) > 0);
  for (let i = 0; i < Math.max(0, +picks || 0) && pool.length; i++) {
    const total = pool.reduce((n, r) => n + +r.weight, 0);
    let x = rng() * total, pick = pool[pool.length - 1];
    for (const r of pool) { x -= +r.weight; if (x < 0) { pick = r; break; } }
    pool = pool.filter(r => r !== pick);
    const lo = Math.max(1, Math.min(+pick.min || 1, +pick.max || 1)), hi = Math.max(lo, +pick.max || lo);
    const qty = lo + Math.floor(rng() * (hi - lo + 1));
    items.push({ item: pick.item, qty, left: qty, price: pick.price });
    log.push(`${pick.item} ×${qty}`);
  }
  items.sort((a, b) => ((b.qty === null) - (a.qty === null)) || a.item.localeCompare(b.item));
  return { items, log };
}

// ------------------------------------------------------------------ the campaign's marts
/** The setting's items (Map name → row with `_section`), as the Bag reads them. Empty without rules data. */
export async function loadItems(camp) {
  const setting = camp.record.config?.dex || (camp.record.setting === 'standard' ? 'standard' : 'tasmere');
  const kind = `item-${camp.record.config?.items || setting}`;
  const items = new Map();
  try {
    const data = await loadRules(camp);
    for (const e of data.entries) {
      if (e.kind === kind && !/Pricing|Travel Costs|Other Tables/i.test(e.section)) items.set(e.name, { ...e.row, _section: e.section });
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
    const list = townList(regional, town.mart?.tweaks, itemMap);
    const { items: shelf } = rollStock(list, regional?.picks ?? DEFAULT_PICKS);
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
