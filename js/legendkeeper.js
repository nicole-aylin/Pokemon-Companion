// LegendKeeper calendar sync (feature 4). Runs in the campaign owner's browser when a day ends.
//
// The campaign's LegendKeeper calendar is a timeline resource with two lanes:
//   Current Date   one event named "Today", on the current in-game date
//   Events         the day events, dated the day they happened
//
// The API key is kept on the owner's device (localStorage), never in the campaign.
//
// LegendKeeper's API answers browser calls (CORS) for GET, POST, PUT and DELETE, but not PATCH,
// and events can't be PUT. So Today is moved by adding a new Today event on the new date and then
// deleting the old one.
const BASE = 'https://www.legendkeeper.com/api/v3';
export const KEY_STORE = cid => `utt:lk:${cid}`;
export const TODAY_LANE = 'Current Date';
export const EVENTS_LANE = 'Events';
const fold = s => String(s || '').trim().toLowerCase();
const seg = s => encodeURIComponent(s);

async function call(key, method, path, body) {
  const headers = { Authorization: `Bearer ${key}`, Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method === 'POST') headers['Idempotency-Key'] = `utt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  // LegendKeeper redirects paths without a trailing slash, and a redirect drops the key
  const [p, q = ''] = path.split('?');
  const url = `${BASE}${p.endsWith('/') ? p : p + '/'}${q ? '?' + q : ''}`;
  let r;
  try {
    r = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  } catch (err) {
    if (err?.name === 'TimeoutError') throw new Error('LegendKeeper took more than 20 seconds to answer, so the sync stopped. Use Sync now on the Calendar to try again.');
    // LegendKeeper leaves the CORS header off some error answers, so a bad key can look like this too
    throw new Error('LegendKeeper did not answer (or refused the key). Check the API key and the connection.');
  }
  if (r.status === 204) return null;
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!r.ok) {
    const msg = data?.error?.message || data?.message || text.slice(0, 160) || r.statusText;
    const e = new Error(r.status === 401 ? 'LegendKeeper refused the API key (401). Check it in the End the day dialog.' : `LegendKeeper answered ${r.status}: ${msg}`);
    e.status = r.status;
    throw e;
  }
  return data;
}

async function all(key, path) {
  const out = [];
  let cursor = '';
  for (let i = 0; i < 50; i++) {
    const page = await call(key, 'GET', `${path}?limit=100${cursor ? `&cursor=${seg(cursor)}` : ''}`);
    out.push(...(page?.data || []));
    if (!page?.hasMore || !page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return out;
}

/**
 * Finds the campaign's calendar. `calendar` is the timeline resource's name or id; `world` (optional)
 * is a folder or project name used to pick between resources with the same name.
 * Returns { key, pid, project, rid, docId, todayLane, eventsLane, name }.
 */
const found = new Map();   // remembered for this page load: finding the calendar lists every resource
export async function connect(key, { world = '', calendar = '' } = {}) {
  if (!key) throw new Error('No LegendKeeper API key is saved on this device.');
  const memo = JSON.stringify([key, world.trim(), calendar.trim()]);
  if (!found.has(memo)) found.set(memo, find(key, world, calendar).catch(e => { found.delete(memo); throw e; }));
  return found.get(memo);
}

async function find(key, world, calendar) {
  if (!calendar.trim()) throw new Error('This campaign has no LegendKeeper calendar set. Set it in the campaign\'s Options.');
  const projects = await call(key, 'GET', '/projects?limit=1');
  const proj = projects?.data?.[0];
  if (!proj) throw new Error('That API key doesn\'t belong to a LegendKeeper project.');
  const pid = proj.id;
  const base = `/projects/${seg(pid)}`;
  const resources = await all(key, `${base}/resources`);
  const byId = new Map(resources.map(r => [r.id, r]));
  const pathOf = r => { const names = []; let p = r && byId.get(r.parentId); for (let i = 0; p && i < 30; i++) { names.push(p.name); p = byId.get(p.parentId); } return names; };
  let matches = byId.has(calendar.trim()) ? [byId.get(calendar.trim())]
    : resources.filter(r => !r.isTemplate && (fold(r.name) === fold(calendar) || (r.aliases || []).some(a => fold(a) === fold(calendar))));
  if (matches.length > 1 && world.trim()) {
    const inWorld = matches.filter(r => pathOf(r).some(n => fold(n) === fold(world)));
    if (inWorld.length || fold(proj.name || proj.title) !== fold(world)) matches = inWorld;
  }
  if (!matches.length) throw new Error(`No resource named "${calendar}" in LegendKeeper${world ? ` (looked in "${world}")` : ''}.`);
  if (matches.length > 1) throw new Error(`${matches.length} resources are named "${calendar}". Put the world (its folder) in the campaign's Options, or use the resource's id.`);
  const res = matches[0];
  const docs = (await call(key, 'GET', `${base}/resources/${seg(res.id)}/docs`))?.data || [];
  const doc = docs.find(d => d.type === 'time');
  if (!doc) throw new Error(`"${res.name}" in LegendKeeper has no timeline.`);
  const lanesPath = `${base}/resources/${seg(res.id)}/docs/${seg(doc.id)}/lanes`;
  const lanes = (await call(key, 'GET', lanesPath))?.data || [];
  const todayLane = lanes.find(l => fold(l.name) === fold(TODAY_LANE));
  if (!todayLane) throw new Error(`"${res.name}" has no "${TODAY_LANE}" lane for the Today event.`);
  let eventsLane = lanes.find(l => fold(l.name) === fold(EVENTS_LANE));
  if (!eventsLane) {
    const last = lanes.map(l => l.rank || '').sort().pop() || 'a0';
    eventsLane = await call(key, 'POST', lanesPath, { name: EVENTS_LANE, rank: last + 'V', size: 'lg' });
  }
  return { key, pid, project: proj.name || proj.title || '', rid: res.id, docId: doc.id, todayLane: todayLane.id, eventsLane: eventsLane.id, name: res.name };
}

const eventsPath = c => `/projects/${seg(c.pid)}/resources/${seg(c.rid)}/docs/${seg(c.docId)}/events`;
const isoOfEvent = e => e?.startDate?.iso || '';

async function events(c) { return all(c.key, eventsPath(c)); }

/** The Today event and its date: { event, iso }, or { event: null } if there isn't one. */
export async function readToday(c) {
  const list = (await events(c)).filter(e => e.laneId === c.todayLane);
  const event = list.find(e => fold(e.name) === 'today') || null;
  return { event, iso: isoOfEvent(event), count: list.filter(e => fold(e.name) === 'today').length };
}

/** Moves Today to `iso` (adds the new event first, then deletes the old). Returns the new event's id. */
export async function moveToday(c, iso) {
  const { event: old } = await readToday(c);
  if (old && isoOfEvent(old) === iso) return old.id;
  const body = { laneId: c.todayLane, type: 'event', name: old?.name || 'Today', formattedStart: iso, showOnCalendar: old?.showOnCalendar ?? true, isHidden: old?.isHidden ?? false };
  // (an event's rank can't be set when it's made: LegendKeeper refuses the key)
  if (old?.color) body.color = old.color;
  if (old?.iconGlyph) body.iconGlyph = old.iconGlyph;
  if (old?.uri) body.uri = old.uri;
  const made = await call(c.key, 'POST', eventsPath(c), body);
  if (isoOfEvent(made) !== iso) {
    await call(c.key, 'DELETE', `${eventsPath(c)}/${seg(made.id)}`).catch(() => {});
    throw new Error(`LegendKeeper read the date as ${made?.formattedStart || '?'}, not ${iso}, so Today wasn't moved.`);
  }
  if (old) await call(c.key, 'DELETE', `${eventsPath(c)}/${seg(old.id)}`);
  return made.id;
}

/** Adds day events (names) to the Events lane on `iso`. Returns their ids. */
export async function addEvents(c, iso, names) {
  const ids = [];
  for (const name of names) {
    const made = await call(c.key, 'POST', eventsPath(c), { laneId: c.eventsLane, type: 'event', name: String(name).slice(0, 500), formattedStart: iso });
    ids.push(made.id);
  }
  return ids;
}

/** Deletes events by id (ones already gone are skipped). */
export async function deleteEvents(c, ids) {
  for (const id of ids || []) {
    try { await call(c.key, 'DELETE', `${eventsPath(c)}/${seg(id)}`); }
    catch (e) { if (e.status !== 404) throw e; }
  }
}
