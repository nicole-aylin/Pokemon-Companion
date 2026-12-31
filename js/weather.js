// A campaign's weather and whereabouts (features 17 and 38): where the party is, the climate
// there, and each day's weather. The tables and rules are in travel.js.
import { roll } from './dice.js';
import { findPlace } from './region.js';
import { season, shortDate, addDays } from './days.js';
import * as T from './travel.js';

export const hemisphere = camp => camp.record.config?.calendar?.hemisphere || 'southern';

/** The journey under way, if there is one. */
export const activeJourney = camp => camp.all('journeys').filter(j => j.status === 'travelling').sort((a, b) => (b.at || 0) - (a.at || 0))[0] || null;

/** Where the party is: on a journey, the leg they're on; else meta/party. Returns a place id or ''. */
export function partyPlaceId(camp) {
  const j = activeJourney(camp);
  if (j) return j.legs[T.legAt(j.legs, j.done)]?.id || j.fromId || '';
  return camp.get('meta', 'party')?.placeId || '';
}

/** A name for a place that's safe for the shared log: a hidden place is "a hidden place". */
export function publicName(camp, id) {
  if (!id) return '';
  if (camp.get('locations', id)) return camp.get('locations', id).name;
  return 'a hidden place';
}

/**
 * The climate at a place: its biome's; for a route or railway with no biome, the biome of one of
 * its ends or stops; else the region's most common climate (travel.js regionClimate); else
 * Temperate. Also the biome or region it came from, for the screen.
 */
export function climateAt(camp, placeId) {
  const p = placeId ? findPlace(camp, placeId) : null;
  const biomeOf = x => (x?.biomeId ? camp.get('biomes', x.biomeId) : null);
  let b = biomeOf(p);
  if (!b && p?.route?.ends) for (const e of p.route.ends) { b = biomeOf(findPlace(camp, e)); if (b) break; }
  if (!b && p?.rail?.stops) for (const e of p.rail.stops) { b = biomeOf(findPlace(camp, e)); if (b) break; }
  if (b) return { climate: T.guessClimate(b), biome: b, set: !!b.climate };
  const regionId = p?.regionId || [...(p?.route?.ends || []), ...(p?.rail?.stops || [])].map(e => findPlace(camp, e)?.regionId).find(Boolean) || '';
  const region = regionId ? camp.get('regions', regionId) : null;
  const rc = region ? T.regionClimate(camp.all('biomes').filter(x => x.regionId === regionId)) : '';
  return { climate: rc || 'temperate', biome: null, region: rc ? region : null, set: false };
}

/** The day's weather, or null. */
export const weatherOn = (camp, iso) => camp.get('days', iso)?.weather || null;

/**
 * The flower for a day at a place: the biome's own for the season, else its climate's. climate:
 * a climate picked by hand (if it isn't the place's, the biome's own flower doesn't apply).
 */
export function flowerAt(camp, iso, { placeId = partyPlaceId(camp), climate = '' } = {}) {
  const cl = climateAt(camp, placeId);
  const c = climate || cl.climate;
  const se = season(iso, hemisphere(camp));
  const f = T.flowerFor(T.settingsOf(camp), { biome: c === cl.climate ? cl.biome : null, climate: c, season: se });
  return { ...f, climate: c, season: se, biome: c === cl.climate ? cl.biome : null };
}

/**
 * The flower a day's weather was rolled (or set) on, from the key saved with it, so the screen can
 * show that flower with the day's hex lit even after the party has moved to another climate.
 * Returns null if the weather has no flower, or its biome's own flower is gone.
 */
export function flowerOfWeather(camp, w) {
  const key = w?.flower?.key;
  if (!key) return null;
  const [kind, id, se] = key.split(':');
  if (kind === 'biome') {
    const b = camp.get('biomes', id);
    return b?.flowers?.[se] ? { cells: b.flowers[se], source: 'biome', key, biome: b, climate: w.climate, season: se } : null;
  }
  return { ...T.flowerFor(T.settingsOf(camp), { climate: id, season: se }), climate: id, season: se, biome: null };
}

/**
 * Rolls a day's weather on the hex flower and saves it on the day: 2d6 from yesterday's hex (the
 * centre if yesterday has none). The hex carries over when the flower changes (a new season or
 * biome), since every flower runs mild at the bottom to harsh at the top. Logs the 2d6.
 */
export async function rollDayWeather(camp, iso, { placeId = partyPlaceId(camp), climate = '', auto = false } = {}) {
  const f = flowerAt(camp, iso, { placeId, climate });
  const prev = weatherOn(camp, addDays(iso, -1));
  const from = Number.isInteger(prev?.flower?.cell) ? prev.flower.cell : T.CENTER;
  let die = null;
  const w = T.rollFlower(f.cells, from, () => { const r = roll('d6'); die = die ? { terms: [...die.terms, r.terms[0]], total: die.total + r.total } : r; return r.total; });
  const name = publicName(camp, placeId);
  const rec = T.weatherRecord({ key: w.key, climate: f.climate, season: f.season, roll: w.roll, flower: { key: f.key, cell: w.cell, from: w.from, dir: w.dir } },
    { placeId, placeName: name, by: camp.me.email, auto });
  const whose = f.source === 'biome' ? `${f.biome.name}'s own flower` : `${T.climateName(f.climate)} flower`;
  await camp.addRoll({ expr: '2d6', result: die,
    why: `Weather for ${shortDate(iso)}${name ? ` (${name})` : ''}: ${whose}, ${f.season}, 2d6 ${w.roll} → ${w.dir === 'stay' ? 'stays' : w.dir}${from === w.cell && w.dir !== 'stay' ? ' (the edge: stays)' : ''} → ${rec.label}`, gameDate: iso, weather: true });
  await saveDayWeather(camp, iso, rec, `Weather ${shortDate(iso)}: ${rec.label}`);
  return rec;
}

/** A weather set by hand: on the flower, the hex nearest yesterday's with that weather (so tomorrow moves on from it). */
export function handWeather(camp, iso, key, { placeId = partyPlaceId(camp), climate = '' } = {}) {
  const f = flowerAt(camp, iso, { placeId, climate });
  const prev = weatherOn(camp, addDays(iso, -1));
  const from = Number.isInteger(prev?.flower?.cell) ? prev.flower.cell : T.CENTER;
  const dist = (a, b) => { const x = T.HEX_CELLS[a], y = T.HEX_CELLS[b]; return (Math.abs(x.q - y.q) + Math.abs(x.r - y.r) + Math.abs(x.q + x.r - y.q - y.r)) / 2; };
  const cells = f.cells.map((k, i) => (k === key ? i : -1)).filter(i => i >= 0).sort((a, b) => dist(a, from) - dist(b, from));
  return T.weatherRecord({ key, climate: f.climate, season: f.season, roll: null, flower: cells.length ? { key: f.key, cell: cells[0], from: null, dir: 'by hand' } : null },
    { placeId, placeName: publicName(camp, placeId), by: camp.me.email });
}

/** Sets a day's weather by hand (or clears it with null). */
export async function saveDayWeather(camp, iso, rec, label) {
  const d = camp.get('days', iso) || { id: iso, date: iso, events: [] };
  d.weather = rec;
  await camp.put('days', d, label || (rec ? `Weather ${shortDate(iso)}: ${rec.label}` : `Weather ${shortDate(iso)} cleared`));
}

/** Whether the app can roll weather on its own: a place is known, so there's a climate. */
export const canAutoRoll = camp => !!partyPlaceId(camp);
