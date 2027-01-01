// The open campaign: a live cache of its collections, plus writes that record history.
//
// Every change made through put() or del() adds an entry to the `history` collection:
//   { id, coll, docId, before, after, by, at, label, undoOf? }
// Quick edits to the same document by the same person within HISTORY_MERGE_MS are merged into
// one entry, so typing in a field doesn't make dozens. History and rolls are append-only (the
// Firestore rules refuse updates), so nothing in them is ever rewritten after it's saved.
//
// Undo writes the entry's `before` value back as a new change, so the undo is in the history too.
//
// Collections named gm_<something> are owner-only (firestore.rules). Players never load them, and
// changes to them are recorded in gm_history, so a GM note never shows up in the shared history.
//
// Collections named private_<email> belong to one player (private notes); the owner can read them
// too. Changes to one are recorded in that same collection, as entries marked `_h`, so a private
// note never shows up in the shared history either.
//
// Loading (reads): each document loaded from Firestore is a read, and Spark allows 50,000 a day.
// So a collection is loaded only once something needs it: open(colls) loads the ones the whole app
// uses, and need(colls) the ones a screen uses (app.js asks before showing it). Once loaded, a
// collection stays watched until the campaign closes, so moving between screens costs nothing.
// Reading a collection nobody asked for (all() or get()) starts loading it and tells the
// onLate() listeners when it arrives, so the screen can be drawn again with it. Writing to one
// that hasn't arrived is refused (NotLoadedError), since the change may have been made from
// what looked like an empty collection and would overwrite what's saved.
import { newId } from './backend.js';

// Shared with every member of the campaign
// rules: the rules data (dex, moves, items...), loaded by the owner; players can read it, not change it
// trainers, pokemon: character sheets (each carries an `owner` email; only that player and the
// campaign owner may change it). ledger: the inventory ledger, append-only.
// days, activities: the calendar's days and what each trainer spent them on (features 4 and 31)
// marts: the regional mart list; stock: each mart's weekly stock (feature 5). trades (feature 36)
// threads, npcs, countdowns: quest threads, NPCs and factions, faction countdowns (features 15, 16, 30; story.js)
// encounters: rolled encounters and their wild Pokemon, caught or not (features 7 and 13; encounters.js)
// rumors: rumors the party has heard (feature 8; people.js)
// journeys: trips along routes, rail and ferries, day by day (feature 17; travel.js). Each day's weather is on days/{iso}
// battles: the combat tracker's battles (feature 12; combat.js). contests: the contest runner (feature 33; contests.js)
// eggs, breeding: Eggs on trainers' sheets and each trainer's weekly breeding checks (feature 32; breeding.js)
// chat: the scene chat (feature 41; views/chat.js), append-only. Only the newest CHAT_LIMIT are loaded
// (LATEST). Whispers between a player and the owner go in whispers_<player email>, append-only too
// and capped the same way. Older whispers, from before that collection, are in the player's
// private_<email> collection, marked `_chat`, and are still shown.
// rolls: the roll log, append-only. Only the newest ROLL_LIMIT are loaded; a screen that needs a
// whole day's rolls fetches back to it (loadBackTo).
// reactions, seen, handouts: the chat's reactions, read markers and handouts (chat-extras.js).
// The pinned scene is meta/scene.
export const SHARED = ['chat', 'rolls', 'reactions', 'seen', 'handouts', 'history', 'notes', 'rules', 'regions', 'biomes', 'locations', 'swarms', 'meta',
  'trainers', 'pokemon', 'ledger', 'days', 'activities', 'marts', 'stock', 'trades', 'threads', 'npcs', 'countdowns', 'encounters', 'rumors', 'journeys', 'battles', 'contests', 'eggs', 'breeding'];
// Owner only: hidden places, GM notes on places, hidden towns' mart stock, hidden threads, unmet NPCs,
// unrevealed countdowns, every wild Pokemon list in full (gm_lists, region.js), unheard rumors, and the
// history of changes to those. gm_notes also holds each NPC's and rumor's GM-only part (people.js),
// and gm_travel each travel day's event, encounter check and rumor check (views/travel.js).
// gm_days holds each day's secret events and secret planned events (views/calendar.js).
export const GM_ONLY = ['gm_history', 'gm_locations', 'gm_notes', 'gm_stock', 'gm_threads', 'gm_npcs', 'gm_countdowns', 'gm_lists', 'gm_rumors', 'gm_travel', 'gm_days'];
export const COLLECTIONS = [...SHARED, ...GM_ONLY];
// Shared collections only the owner can change, and ones only the owner can delete from: the same
// lists as ownerWrites() and ownerDeletes() in firestore.rules. Keep them in step.
export const OWNER_WRITES = ['rules', 'marts'];
export const OWNER_DELETES = ['regions', 'biomes', 'locations', 'swarms', 'meta', 'threads', 'npcs', 'countdowns', 'rumors', 'battles'];
// not recorded change by change. Mart stock is recorded by the roll log (restocks) and the ledger
// (purchases), and undoing a purchase in the Bag puts it back on the shelf.
// Battles and contests aren't either: each action saves the whole battle, so recording them made
// most of the history. What a battle uses from the bag is in the ledger.
// Generated and calendar records aren't either: encounters, journeys and travel days (gm_travel) are
// rerolled rather than undone; days, gm_days and activities are the calendar, and a day end keeps its
// own undo record (end.snapshot, views/calendar.js) of the sheets it rests.
// Marts (their settings) and trades aren't recorded either: undoing a trade record only changed its
// status back, and the ledger records what a trade moves.
const UNTRACKED = new Set(['chat', 'rolls', 'reactions', 'seen', 'handouts', 'history', 'gm_history', 'rules', 'ledger', 'stock', 'gm_stock', 'battles', 'contests',
  'encounters', 'journeys', 'gm_travel', 'days', 'gm_days', 'activities', 'marts', 'trades']);
// Trainer and Pokemon sheets: only deletions are recorded (releasing, selling, trading to an NPC,
// deleting a trainer), since a deleted sheet can't be rebuilt by hand. Edits are fixed by hand.
const DELETES_ONLY = new Set(['trainers', 'pokemon']);
// What "Copy setup" copies into a new campaign: the world, not the play
// Shared collections with an owner-only twin: what players can't see yet sits in the twin, and
// the owner sees both. Players never load the twins (firestore.rules keeps them out too).
export const GM_TWIN = { locations: 'gm_locations', stock: 'gm_stock', npcs: 'gm_npcs', notes: 'gm_notes', threads: 'gm_threads', countdowns: 'gm_countdowns', rumors: 'gm_rumors' };
/** Every record of `base` this person can see, each tagged with _coll and _hidden (from the twin). */
export function visibleList(camp, base) {
  const out = camp.all(base).map(d => ({ ...d, _coll: base, _hidden: false }));
  const twin = GM_TWIN[base];
  if (twin && camp.isOwner) out.push(...camp.all(twin).map(d => ({ ...d, _coll: twin, _hidden: true })));
  return out;
}
/** A record of `base` by id, shared or (for the owner) hidden: { doc, coll, hidden }, or null. */
export function locate(camp, base, id) {
  if (!id) return null;
  for (const coll of camp.isOwner && GM_TWIN[base] ? [base, GM_TWIN[base]] : [base]) {
    const doc = camp.get(coll, id);
    if (doc) return { doc, coll, hidden: coll !== base };
  }
  return null;
}
/** A record from visibleList without its tags, ready to save. */
export const untag = ({ _coll, _hidden, ...rest }) => rest;

export const SETUP_COLLECTIONS = ['rules', 'regions', 'biomes', 'locations', 'meta', 'gm_locations', 'gm_notes', 'gm_lists', 'marts'];
export const privateColl = email => `private_${String(email || '').toLowerCase()}`;
export const isPrivateColl = coll => coll.startsWith('private_');
export const whisperColl = email => `whispers_${String(email || '').toLowerCase()}`;
export const isWhisperColl = coll => coll.startsWith('whispers_');
export const historyCollFor = coll => (coll.startsWith('gm_') ? 'gm_history' : isPrivateColl(coll) ? coll : 'history');
const HISTORY_MERGE_MS = 10000;
// Collections that grow without end: only the newest are watched, and older ones are fetched on asking.
export const CHAT_LIMIT = 150, ROLL_LIMIT = 300, WHISPER_LIMIT = 100, HISTORY_LIMIT = 50;
const LATEST = { chat: CHAT_LIMIT, rolls: ROLL_LIMIT, history: HISTORY_LIMIT, gm_history: HISTORY_LIMIT };
/** How old (real days) a change or bag entry must be for the owner's clear-out to take it. */
export const HISTORY_KEEP_DAYS = 30, LEDGER_KEEP_DAYS = 30;
/** How many of a collection's newest documents are loaded, or 0 for all of them. */
export const latestLimit = coll => LATEST[coll] || (isWhisperColl(coll) ? WHISPER_LIMIT : 0);

// a time that always goes up, so entries made in the same millisecond still sort in order
let lastAt = 0;
const stamp = () => (lastAt = Math.max(Date.now(), lastAt + 1));

/** A write to a collection that hasn't loaded yet: nothing was saved. */
export class NotLoadedError extends Error {
  constructor(coll) {
    super('That part of the campaign is still loading, so nothing was saved. Try again in a moment.');
    this.name = 'NotLoadedError'; this.coll = coll;
  }
}

const clone = v => (v === undefined || v === null ? v ?? null : JSON.parse(JSON.stringify(v)));
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export class Campaign {
  constructor(backend, record) {
    this.backend = backend;
    this.record = record;
    this.id = record.id;
    this.data = new Map([...COLLECTIONS, ...this.privateColls, ...this.whisperColls].map(c => [c, new Map()]));
    this.listeners = new Set();
    this.unsubs = [];
    this.pendingHistory = new Map(); // `${coll}/${docId}` -> { entry, timer }
    this.loaded = new Set();     // collections that have arrived at least once
    this.watching = new Set();   // collections with a listener
    this.late = new Set();       // onLate() listeners
    this.lateColls = new Set();  // collections read before anything asked for them
    this.lateBy = new Map();     // late collection -> who read it (reader(), when it says)
    this.tasks = [];             // off functions of background jobs (addTask), run by close()
    this.reader = null;          // () => the name of whatever is reading now, or null (app.js sets it)
    this.complete = new Set();   // capped collections whose older documents have all been fetched
    this.previews = new Map();   // capped collection -> a smaller count read until a screen needs it (preview())
    this.latestOff = new Map();  // capped collection -> its listener's off function
  }

  get me() { return this.backend.me; }
  get isOwner() { return this.record.ownerEmail === this.me.email; }
  /** Whether this person may change `rec`: the owner may change anything, a player their own. */
  canEdit(rec) { return this.isOwner || rec?.owner === this.me.email; }
  /** The trainers, this person's first, then by name. */
  trainersMineFirst() {
    const me = this.me.email;
    return this.all('trainers').sort((a, b) => (b.owner === me) - (a.owner === me) || String(a.name ?? '').localeCompare(String(b.name ?? '')));
  }

  /** Private collections this person can read: their own, and every member's for the owner. */
  get privateColls() {
    const mine = privateColl(this.me.email);
    if (this.record.ownerEmail !== this.me.email) return [mine];
    return [...new Set([mine, ...(this.record.members || []).map(privateColl)])];
  }
  /** Whisper collections this person can read: their own, and every member's for the owner. */
  get whisperColls() {
    const mine = whisperColl(this.me.email);
    if (this.record.ownerEmail !== this.me.email) return [mine];
    return [...new Set((this.record.members || []).filter(e => e !== this.me.email).map(whisperColl))];
  }

  /** The collections this person can read: players don't load the owner-only ones. */
  get readable() { return [...(this.isOwner ? COLLECTIONS : SHARED), ...this.privateColls, ...this.whisperColls]; }

  /** The in-game date (ISO): the shared calendar, else the campaign's start date. */
  today() {
    const cal = this.get('meta', 'calendar');
    return cal?.current || this.record.config?.calendar?.current || this.record.config?.calendar?.start || '';
  }

  /**
   * Starts watching `colls` (default: every collection this person can read). Returns this
   * campaign, so `new Campaign(...).open()` still works.
   */
  open(colls = this.readable) {
    this._flushOnLeave ||= () => this.flushHistory();
    window.addEventListener('pagehide', this._flushOnLeave);
    this.watch(colls);
    return this;
  }

  /** Starts listeners for the readable collections among `colls` that have none yet. */
  watch(colls) {
    const can = new Set(this.readable);
    for (const c of colls) {
      if (!can.has(c) || this.watching.has(c)) continue;
      this.watching.add(c);
      if (latestLimit(c)) {
        // the newest n, plus any older ones already fetched with loadOlder()
        const off = this.backend.watchLatest(this.id, c, this.previews.get(c) || latestLimit(c), map => {
          const old = this.data.get(c);
          const floor = Math.min(...[...map.values()].map(v => v?.updated || v?.at || Infinity));
          for (const [id, v] of old) if (!map.has(id) && (v?.updated || v?.at || 0) < floor) map.set(id, v);
          this.arrived(c, map);
        });
        this.latestOff.set(c, off);
        this.unsubs.push(off);
        continue;
      }
      this.unsubs.push(this.backend.watch(this.id, c, map => this.arrived(c, map)));
    }
  }

  arrived(c, map) {
    const first = !this.loaded.has(c);
    this.keepPending(c, map);
    this.data.set(c, map); this.loaded.add(c); this.emit(c);
    if (first && this.lateColls.has(c)) this.late.forEach(cb => cb(c, this.lateBy.get(c) ?? null));
  }

  /**
   * Reads only the newest `n` of a capped collection until a screen needs it (need() without
   * { preview: true }): the chat's unread count needs a few messages, not the whole 150.
   */
  preview(coll, n) { if (!this.watching.has(coll)) this.previews.set(coll, n); return this; }

  /**
   * Loads `colls` (the readable ones) if they aren't already. Resolves (with this) once all have
   * arrived. A previewed collection is read in full now, unless { preview: true }.
   */
  need(colls, { preview = false } = {}) {
    const can = new Set(this.readable);
    const want = [...new Set(colls)].filter(c => can.has(c));
    if (!preview) for (const c of want) {
      if (!this.previews.delete(c) || !this.latestOff.has(c)) continue;
      this.latestOff.get(c)(); this.latestOff.delete(c);
      this.watching.delete(c); this.loaded.delete(c);   // arrived again once the full read is in
    }
    this.watch(want);
    return new Promise(resolve => {
      const check = () => { if (want.every(c => this.loaded.has(c))) { off(); resolve(this); } };
      const off = this.onChange(check);
      check();
    });
  }

  /** Whether `coll` has arrived (one this person can't read counts as arrived: it's empty to them). */
  isLoaded(coll) { return this.loaded.has(coll) || !this.readable.includes(coll); }

  /** cb(coll, reader) when a collection that was read before anything asked for it arrives (reader: who read it, or null). Returns an off function. */
  onLate(cb) { this.late.add(cb); return () => this.late.delete(cb); }

  /** A read of a collection that isn't being watched: start loading it. */
  touch(coll) {
    if (this.watching.has(coll) || !this.readable.includes(coll)) return;
    this.lateColls.add(coll);
    if (!this.lateBy.has(coll)) this.lateBy.set(coll, this.reader?.() ?? null);
    console.warn(`store: ${coll} was read before it was asked for; loading it now`);
    this.watch([coll]);
  }

  /** Throws NotLoadedError (and starts loading it) if `coll` hasn't arrived. */
  mustBeLoaded(coll) {
    if (this.isLoaded(coll)) return;
    this.touch(coll);
    throw new NotLoadedError(coll);
  }

  /** History entries still in their merge window aren't saved yet: keeps them on screen. */
  keepPending(c, map) {
    for (const p of this.pendingHistory.values()) if (historyCollFor(p.entry.coll) === c) map.set(p.entry.id, p.entry);
  }

  /** Loads every collection this person can read; resolves (with this campaign) once all have arrived. */
  whenLoaded() { return this.need(this.readable); }

  /** Keeps a background job's off function, to stop it when the campaign closes. */
  addTask(off) { if (typeof off === 'function') this.tasks.push(off); }

  close() {
    this.tasks.splice(0).forEach(off => off());
    this.flushHistory();
    this.unsubs.forEach(u => u && u());
    this.unsubs = [];
    this.watching.clear();
    window.removeEventListener('pagehide', this._flushOnLeave);
  }

  onChange(cb) { this.listeners.add(cb); return () => this.listeners.delete(cb); }
  emit(coll) { this.listeners.forEach(cb => cb(coll)); }

  all(coll) { this.touch(coll); return [...(this.data.get(coll) || new Map()).values()]; }
  get(coll, id) { this.touch(coll); return clone(this.data.get(coll)?.get(id)); }

  // ------------------------------------------------------------ writes with history
  /** Saves a document. `{ history: false }` skips the history entry, for housekeeping nobody would undo. */
  async put(coll, obj, label = '', { history = true } = {}) {
    this.mustBeLoaded(coll);
    if (!obj.id) obj.id = newId();
    const before = this.get(coll, obj.id) ?? null;
    const after = clone({ ...obj, updated: Date.now() });
    this.data.get(coll)?.set(obj.id, after);
    this.emit(coll);
    if (history && !UNTRACKED.has(coll) && !DELETES_ONLY.has(coll) && !same(stripMeta(before), stripMeta(after))) this.recordHistory(coll, obj.id, before, after, label);
    await this.backend.set(this.id, coll, obj.id, after);
    return obj.id;
  }

  async del(coll, id, label = '') {
    this.mustBeLoaded(coll);
    const before = this.get(coll, id);
    if (before === null || before === undefined) return;
    this.data.get(coll)?.delete(id);
    this.emit(coll);
    if (!UNTRACKED.has(coll)) this.recordHistory(coll, id, before, null, label || 'Deleted');
    await this.backend.remove(this.id, coll, id);
  }

  recordHistory(coll, docId, before, after, label, extra = {}) {
    const key = `${coll}/${docId}`;
    const p = this.pendingHistory.get(key);
    // merge quick edits of the same kind (typing in a field); a different action gets its own entry
    if (p && !extra.undoOf && !p.entry.undoOf && (p.entry.label || '') === (label || '') && Date.now() - p.entry.at < HISTORY_MERGE_MS) {
      p.entry.after = clone(after);
      clearTimeout(p.timer);
      p.timer = setTimeout(() => this.flushHistory(key), HISTORY_MERGE_MS);
      return;
    }
    if (p) this.flushHistory(key);
    const entry = { id: newId(), coll, docId, before: clone(before), after: clone(after), by: this.me.email, at: stamp(), label, _h: true, gameDate: this.today(), ...extra };
    // show it at once; it is saved when the merge window closes
    const hc = historyCollFor(coll);
    this.data.get(hc).set(entry.id, entry);
    this.emit(hc);
    const timer = setTimeout(() => this.flushHistory(key), extra.undoOf ? 0 : HISTORY_MERGE_MS);
    this.pendingHistory.set(key, { entry, timer });
  }

  flushHistory(key) {
    const keys = key ? [key] : [...this.pendingHistory.keys()];
    for (const k of keys) {
      const p = this.pendingHistory.get(k);
      if (!p) continue;
      clearTimeout(p.timer);
      this.pendingHistory.delete(k);
      this.backend.set(this.id, historyCollFor(p.entry.coll), p.entry.id, p.entry).catch(e => console.error('history', e));
    }
  }

  /**
   * Writes many documents at once (an import or a copied setup), with one history entry for the
   * lot instead of one each. A bulk entry can't be undone from the history screen.
   */
  async putMany(coll, docs, label) {
    this.mustBeLoaded(coll);
    const list = docs.map(d => clone({ ...d, id: d.id || newId(), updated: Date.now() }));
    for (const d of list) this.data.get(coll)?.set(d.id, d);
    this.emit(coll);
    await this.backend.setMany(this.id, coll, list);
    if (label && (!UNTRACKED.has(coll) || coll === 'rules')) {
      const entry = { id: newId(), coll, docId: null, before: null, after: null, bulk: list.length,
        by: this.me.email, at: stamp(), label, _h: true };
      const hc = historyCollFor(coll);
      this.data.get(hc).set(entry.id, entry);
      this.emit(hc);
      await this.backend.set(this.id, hc, entry.id, entry);
    }
    return list.map(d => d.id);
  }

  /** Deletes many documents at once, with one history entry for the lot (or none, without a label). */
  async delMany(coll, ids, label) {
    this.mustBeLoaded(coll);
    for (const id of ids) this.data.get(coll)?.delete(id);
    this.emit(coll);
    for (const id of ids) await this.backend.remove(this.id, coll, id);
    if (label && !UNTRACKED.has(coll)) {
      const entry = { id: newId(), coll, docId: null, before: null, after: null, bulk: ids.length, by: this.me.email, at: stamp(), label, _h: true };
      const hc = historyCollFor(coll);
      this.data.get(hc).set(entry.id, entry); this.emit(hc);
      await this.backend.set(this.id, hc, entry.id, entry);
    }
  }

  /** Moves a document to another collection, keeping its id (used to hide and reveal places). */
  async move(fromColl, toColl, id, label) {
    const doc = this.get(fromColl, id);
    if (!doc) return;
    await this.put(toColl, doc, label);
    await this.del(fromColl, id, label);
  }

  /** Every history entry this person can see, newest first. */
  historyEntries() {
    const all = this.all('history');
    if (this.isOwner) all.push(...this.all('gm_history'));
    for (const c of this.privateColls) all.push(...this.all(c).filter(d => d._h));
    return all.sort((a, b) => b.at - a.at);
  }

  /**
   * Owner only: deletes documents saved before `before` (ms), for everyone, fetching them in
   * pages so ones never loaded go too. `pick(doc)` says which go (default: all). Resolves with
   * how many went. `after` (ms): only documents saved at or after it are fetched, so a scan
   * that ran before needn't read again what it already kept (each document fetched is a read).
   */
  async removeOlder(coll, before, pick = () => true, onProgress, { after = 0 } = {}) {
    if (!this.isOwner) throw new Error('Only the campaign owner can delete these.');
    let gone = 0;
    const when = v => v?.updated || v?.at || 0;
    for (let at = before; ;) {
      const page = await this.backend.fetchOlder(this.id, coll, at, 400, after);
      if (!page.size) break;
      const ids = [...page].filter(([, v]) => pick(v)).map(([id]) => id);
      if (ids.length) await this.backend.removeMany(this.id, coll, ids);
      for (const id of ids) this.data.get(coll)?.delete(id);
      gone += ids.length; onProgress?.(gone);
      const next = Math.min(...[...page.values()].map(when));
      if (!(next < at)) break;
      at = next;
    }
    // what's loaded and old (saved before `updated` was kept, say) goes too
    for (const [id, v] of this.data.get(coll) || []) {
      if (when(v) && when(v) < before && pick(v)) { await this.backend.remove(this.id, coll, id); this.data.get(coll).delete(id); gone++; }
    }
    if (gone) this.emit(coll);
    return gone;
  }

  /**
   * Owner only: deletes history entries saved more than `days` real days ago, in history,
   * gm_history and every member's private collection (only the history entries there, not notes
   * or whispers). Resolves with how many went.
   */
  async pruneHistory(days = HISTORY_KEEP_DAYS, onProgress) {
    if (!this.isOwner) throw new Error('Only the campaign owner can delete old history.');
    this.flushHistory();
    const cutoff = Date.now() - days * 864e5;
    let gone = 0;
    for (const c of ['history', 'gm_history', ...this.privateColls]) {
      const isHist = !isPrivateColl(c);
      gone += await this.removeOlder(c, cutoff, v => isHist || !!v?._h, n => onProgress?.(gone + n));
    }
    return gone;
  }

  /**
   * Owner only: rolls each holder's bag entries from before `days` real days ago into one
   * opening-balance entry (see C.liveLedger), then deletes them. The opening balance is written
   * first, so the bags are right even if the deleting stops part-way; running it again finishes.
   * Resolves with how many entries went.
   */
  async rollUpLedger(days = LEDGER_KEEP_DAYS, by = this.me.email) {
    if (!this.isOwner) throw new Error('Only the campaign owner can roll up the bags.');
    const cut = Date.now() - days * 864e5;
    const all = this.all('ledger');
    const holders = [...new Set(all.filter(e => (e.at || 0) < cut).map(e => e.holder))];
    const gone = [];
    for (const holder of holders) {
      const mine = all.filter(e => e.holder === holder);
      const prior = Math.max(0, ...mine.filter(e => e.reason === 'rollup').map(e => e.upTo || 0));
      const old = mine.filter(e => (e.at || 0) < cut);
      const live = old.filter(e => e.reason === 'rollup' ? e.upTo === prior : (e.at || 0) >= prior);
      if (prior >= cut || (old.length === 1 && old[0].reason === 'rollup')) continue;   // already rolled up
      const items = {};
      let money = 0;
      for (const e of live) {
        money += +e.money || 0;
        if (e.items) for (const [k, n] of Object.entries(e.items)) items[k] = (items[k] || 0) + (+n || 0);
        if (e.item) items[e.item] = (items[e.item] || 0) + (+e.qty || 0);
      }
      for (const k of Object.keys(items)) if (!items[k]) delete items[k];
      const last = old.reduce((a, e) => (e.gameDate || '') > a ? e.gameDate : a, '');
      await this.put('ledger', {
        id: `rollup-${holder}-${cut}`, holder, item: '', qty: 0, money, items, reason: 'rollup', upTo: cut, at: cut,
        note: 'Opening balance: everything from before this, added up', gameDate: last, by,
      });
      gone.push(...old.map(e => e.id));
    }
    if (gone.length) await this.backend.removeMany(this.id, 'ledger', gone);
    return gone.length;
  }

  // ------------------------------------------------------------ undo
  canUndo(entry) {
    if (entry.bulk) return false;
    if (this.isOwner) return true;
    if (entry.by !== this.me.email) return false;
    // what the Firestore rules let only the owner do: change OWNER_WRITES, or delete from OWNER_DELETES
    // (undoing a creation deletes the document)
    if (OWNER_WRITES.includes(entry.coll)) return false;
    if (entry.before === null && OWNER_DELETES.includes(entry.coll)) return false;
    return true;
  }

  /**
   * Returns 'done'; 'nothing' if the document is already as it was before this entry; or
   * 'conflict' if it changed again since, in which case nothing is done (pass force to go ahead).
   */
  async undo(entry, { force = false } = {}) {
    if (!this.canUndo(entry)) throw new Error('Only the campaign owner can undo this change.');
    this.mustBeLoaded(entry.coll);
    const current = this.get(entry.coll, entry.docId) ?? null;
    if (same(stripMeta(current), stripMeta(entry.before))) return 'nothing';
    if (!force &&!same(stripMeta(current), stripMeta(entry.after))) return 'conflict';
    this.flushHistory(`${entry.coll}/${entry.docId}`);
    const label = `Undo: ${entry.label || describe(entry)}`;
    if (entry.before === null) {
      this.data.get(entry.coll)?.delete(entry.docId);
      this.recordHistory(entry.coll, entry.docId, current, null, label, { undoOf: entry.id });
      await this.backend.remove(this.id, entry.coll, entry.docId);
    } else {
      const restored = clone({ ...entry.before, updated: Date.now() });
      this.data.get(entry.coll)?.set(entry.docId, restored);
      this.recordHistory(entry.coll, entry.docId, current, restored, label, { undoOf: entry.id });
      await this.backend.set(this.id, entry.coll, entry.docId, restored);
    }
    this.emit(entry.coll);
    return 'done';
  }

  // ------------------------------------------------------------ rolls (append-only)
  async addRoll(roll) {
    const at = stamp();
    const r = { gameDate: this.today(), ...clone(roll), id: newId(), by: this.me.email, byName: this.me.name, at, updated: at };
    this.data.get('rolls').set(r.id, r);
    this.emit('rolls');
    await this.backend.set(this.id, 'rolls', r.id, r);
    return r;
  }

  // ------------------------------------------------------------ chat (feature 41, append-only)
  /**
   * Sends a chat message. msg: { kind: 'ic'|'ooc', text, as: { kind, ref, name }, emote, to }.
   * With `to` (an email) it is a whisper between that player and the owner, saved in the player's
   * private collection; otherwise it goes to everyone.
   */
  async addChat(msg) {
    const at = stamp();
    const m = { gameDate: this.today(), ...clone(msg), id: newId(), by: this.me.email, byName: this.me.name, at, updated: at };
    const player = m.to ? (this.isOwner ? m.to : this.me.email) : null;
    const coll = player ? whisperColl(player) : 'chat';
    if (player) { m._chat = true; m.to = player === this.me.email ? this.record.ownerEmail : player; }
    this.data.get(coll)?.set(m.id, m);
    this.emit(coll);
    await this.backend.set(this.id, coll, m.id, m);
    return m;
  }

  /** Every chat message this person can see (whispers included), oldest first. */
  chatMessages() {
    const all = this.all('chat').map(m => ({ ...m, coll: 'chat' }));
    for (const c of this.whisperColls) all.push(...this.all(c).map(m => ({ ...m, coll: c, _chat: true })));
    for (const c of this.privateColls) all.push(...this.all(c).filter(d => d._chat).map(m => ({ ...m, coll: c })));   // older whispers
    return all.sort((a, b) => (a.at || 0) - (b.at || 0));
  }

  /** Fetches older documents of a LATEST collection. Resolves with how many arrived. */
  async loadOlder(coll, n = latestLimit(coll) || 100) {
    const have = this.data.get(coll);
    const before = Math.min(Date.now() + 1, ...[...have.values()].map(v => v?.updated || v?.at || Infinity));
    const more = await this.backend.fetchOlder(this.id, coll, before, n);
    for (const [id, v] of more) have.set(id, v);
    if (more.size < n) this.complete.add(coll);
    if (more.size) this.emit(coll);
    return more.size;
  }

  /** Whether a capped collection may have older documents than the ones loaded. */
  hasOlder(coll) { return !!latestLimit(coll) && this.all(coll).length >= latestLimit(coll) && !this.complete.has(coll); }

  /**
   * Fetches older documents of a capped collection (chat, rolls) until those from in-game day
   * `iso` are all here: it stops at a document from before that day, or when there are no more.
   */
  async loadBackTo(coll, iso, { max = 20 } = {}) {
    for (let i = 0; i < max && this.hasOlder(coll); i++) {
      const loaded = this.all(coll);
      const oldest = loaded.reduce((a, d) => ((d.updated || d.at || 0) < (a.updated || a.at || 0) ? d : a), loaded[0]);
      if ((oldest?.gameDate || '') < iso) return;
      if (!await this.loadOlder(coll)) return;
    }
  }

  /** Fetches every document of the capped collections (for a backup). */
  async loadAllLatest() {
    for (const c of this.readable) {
      if (!latestLimit(c)) continue;
      while (await this.loadOlder(c, 500)) { /* keep going */ }
    }
  }

  // ------------------------------------------------------------ backup
  exportJSON() {
    this.flushHistory();
    const collections = {};
    for (const c of this.readable) collections[c] = this.all(c);
    const { id, ...record } = this.record;
    return { app: 'tasmere-companion', version: 1, exported: new Date().toISOString(), campaign: record, collections };
  }
}

function stripMeta(v) {
  if (!v || typeof v !== 'object') return v;
  const { updated, ...rest } = v;
  return rest;
}

export function describe(entry) {
  const what = entry.coll.replace(/s$/, '');
  if (entry.before === null) return `Added ${what}`;
  if (entry.after === null) return `Deleted ${what}`;
  return `Changed ${what}`;
}

/** Writes a backup's collections into an (empty) campaign. */
export async function importCollections(backend, cid, backup, onProgress) {
  const cols = backup.collections || {};
  const total = Object.values(cols).reduce((n, list) => n + list.length, 0);
  let done = 0;
  for (const [c, list] of Object.entries(cols)) {
    if (!COLLECTIONS.includes(c) && !isPrivateColl(c) && !isWhisperColl(c)) continue;
    await backend.setMany(cid, c, list.map(d => ({ ...d, id: d.id || newId() })));
    done += list.length;
    onProgress?.(done, total);
  }
}

// ------------------------------------------------------------ deleting a campaign
/** Where a trainer's uploaded sprite lives in the Storage bucket (sprites.js uses it too). */
export const trainerSpritePath = (campaignId, trainerId) => `trainers/${campaignId}/${trainerId}/sprite.webp`;
/** Where an NPC's uploaded sprite lives in the bucket (npcs or gm_npcs record, same id either way). */
export const npcSpritePath = (campaignId, npcId) => `npcs/${campaignId}/${npcId}/sprite.webp`;

/** Every collection a campaign has: the shared and GM ones, and each person's private notes and
 *  whispers, people who left or were removed included. */
export function campaignCollections(c) {
  const people = [...new Set([c.ownerEmail, ...(c.members || []), ...(c.formerMembers || [])].filter(Boolean).map(e => String(e).toLowerCase()))];
  return [...COLLECTIONS, ...people.map(privateColl), ...people.map(whisperColl)];
}

/**
 * Deletes a campaign and everything in it. With `deleteFile` (the Storage bucket is on), its
 * trainers' and NPCs' uploaded sprites and its handouts' pictures go first: the bucket's rules look up the campaign and the trainer,
 * so they can't be deleted once those are gone. Only paths in this campaign's own folder are
 * tried (the rules allow no other). If a sprite fails, nothing else is deleted, and the error
 * (marked `sprite`) is thrown, so deleting again tries the rest. The campaign record goes last,
 * so one left part-way still shows in the list.
 */
export async function deleteCampaignData(backend, c, { deleteFile = null } = {}) {
  if (deleteFile) {
    try {
      const trainers = await backend.fetchAll(c.id, 'trainers');
      const paths = new Set([...trainers.values()].flatMap(t => [t?.sprite?.path, trainerSpritePath(c.id, t.id)])
        .filter(p => typeof p === 'string' && p.startsWith(`trainers/${c.id}/`)));
      // NPC sprites: only the ones a record names (an NPC without one has no file to try)
      for (const coll of ['npcs', 'gm_npcs']) for (const n of (await backend.fetchAll(c.id, coll)).values())
        if (typeof n?.sprite?.path === 'string' && n.sprite.path.startsWith(`npcs/${c.id}/`)) paths.add(n.sprite.path);
      // handouts (chat-extras.js): the table's, and ones whispered into a player's private collection
      const people = [...new Set([c.ownerEmail, ...(c.members || []), ...(c.formerMembers || [])].filter(Boolean).map(e => String(e).toLowerCase()))];
      const recs = [...(await backend.fetchAll(c.id, 'handouts')).values()];
      for (const e of people) recs.push(...[...(await backend.fetchAll(c.id, privateColl(e))).values()].filter(d => d?._handout));
      for (const h of recs) if (typeof h?.path === 'string' && h.path.startsWith(`handouts/${c.id}/`)) paths.add(h.path);
      for (const p of paths) await deleteFile(p);
    } catch (err) {
      throw Object.assign(err instanceof Error ? err : new Error(String(err)), { sprite: true });
    }
  }
  await backend.deleteCampaign(c.id, campaignCollections(c));
}
