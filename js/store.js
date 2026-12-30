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
// (LATEST); whispers are kept in the player's private_<email> collection, marked `_chat`.
export const SHARED = ['chat', 'rolls', 'history', 'notes', 'rules', 'regions', 'biomes', 'locations', 'swarms', 'meta',
  'trainers', 'pokemon', 'ledger', 'days', 'activities', 'marts', 'stock', 'trades', 'threads', 'npcs', 'countdowns', 'encounters', 'rumors', 'journeys', 'battles', 'contests', 'eggs', 'breeding'];
// Owner only: hidden places, GM notes on places, hidden towns' mart stock, hidden threads, unmet NPCs,
// unrevealed countdowns, every wild Pokemon list in full (gm_lists, region.js), unheard rumors, and the
// history of changes to those. gm_notes also holds each NPC's and rumor's GM-only part (people.js).
export const GM_ONLY = ['gm_history', 'gm_locations', 'gm_notes', 'gm_stock', 'gm_threads', 'gm_npcs', 'gm_countdowns', 'gm_lists', 'gm_rumors'];
export const COLLECTIONS = [...SHARED, ...GM_ONLY];
// Shared collections only the owner can change, and ones only the owner can delete from: the same
// lists as ownerWrites() and ownerDeletes() in firestore.rules. Keep them in step.
export const OWNER_WRITES = ['rules', 'marts'];
export const OWNER_DELETES = ['regions', 'biomes', 'locations', 'swarms', 'meta', 'threads', 'npcs', 'countdowns', 'rumors'];
// not recorded change by change. Mart stock is recorded by the roll log (restocks) and the ledger
// (purchases), and undoing a purchase in the Bag puts it back on the shelf.
const UNTRACKED = new Set(['chat', 'rolls', 'history', 'gm_history', 'rules', 'ledger', 'stock', 'gm_stock']);
// What "Copy setup" copies into a new campaign: the world, not the play
export const SETUP_COLLECTIONS = ['rules', 'regions', 'biomes', 'locations', 'meta', 'gm_locations', 'gm_notes', 'gm_lists', 'marts'];
export const privateColl = email => `private_${String(email || '').toLowerCase()}`;
export const isPrivateColl = coll => coll.startsWith('private_');
export const historyCollFor = coll => (coll.startsWith('gm_') ? 'gm_history' : isPrivateColl(coll) ? coll : 'history');
const HISTORY_MERGE_MS = 10000;
// Collections that grow without end: only the newest are watched, and older ones are fetched on asking.
export const CHAT_LIMIT = 150;
const LATEST = { chat: CHAT_LIMIT };

// a time that always goes up, so entries made in the same millisecond still sort in order
let lastAt = 0;
const stamp = () => (lastAt = Math.max(Date.now(), lastAt + 1));

const clone = v => (v === undefined || v === null ? v ?? null : JSON.parse(JSON.stringify(v)));
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export class Campaign {
  constructor(backend, record) {
    this.backend = backend;
    this.record = record;
    this.id = record.id;
    this.data = new Map([...COLLECTIONS, ...this.privateColls].map(c => [c, new Map()]));
    this.listeners = new Set();
    this.unsubs = [];
    this.pendingHistory = new Map(); // `${coll}/${docId}` -> { entry, timer }
    this.loaded = new Set();
  }

  get me() { return this.backend.me; }
  get isOwner() { return this.record.ownerEmail === this.me.email; }

  /** Private collections this person can read: their own, and every member's for the owner. */
  get privateColls() {
    const mine = privateColl(this.me.email);
    if (this.record.ownerEmail !== this.me.email) return [mine];
    return [...new Set([mine, ...(this.record.members || []).map(privateColl)])];
  }

  /** The collections this person can read: players don't load the owner-only ones. */
  get readable() { return [...(this.isOwner ? COLLECTIONS : SHARED), ...this.privateColls]; }

  /** The in-game date (ISO): the shared calendar, else the campaign's start date. */
  today() {
    const cal = this.get('meta', 'calendar');
    return cal?.current || this.record.config?.calendar?.current || this.record.config?.calendar?.start || '';
  }

  open() {
    for (const c of this.readable) {
      if (LATEST[c]) {
        // the newest n, plus any older ones already fetched with loadOlder()
        this.unsubs.push(this.backend.watchLatest(this.id, c, LATEST[c], map => {
          const old = this.data.get(c);
          const floor = Math.min(...[...map.values()].map(v => v?.updated || Infinity));
          for (const [id, v] of old) if (!map.has(id) && (v?.updated || 0) < floor) map.set(id, v);
          this.data.set(c, map); this.loaded.add(c); this.emit(c);
        }));
        continue;
      }
      this.unsubs.push(this.backend.watch(this.id, c, map => {
        // history entries still in their merge window aren't saved yet: keep them on screen
        for (const p of this.pendingHistory.values()) if (historyCollFor(p.entry.coll) === c) map.set(p.entry.id, p.entry);
        this.data.set(c, map); this.loaded.add(c); this.emit(c);
      }));
    }
    this._flushOnLeave = () => this.flushHistory();
    window.addEventListener('pagehide', this._flushOnLeave);
    return this;
  }

  /** Resolves (with this campaign) once every collection has arrived at least once. */
  whenLoaded() {
    return new Promise(resolve => {
      const check = () => { if (this.readable.every(c => this.loaded.has(c))) { off(); resolve(this); } };
      const off = this.onChange(check);
      check();
    });
  }

  close() {
    this.flushHistory();
    this.unsubs.forEach(u => u && u());
    this.unsubs = [];
    window.removeEventListener('pagehide', this._flushOnLeave);
  }

  onChange(cb) { this.listeners.add(cb); return () => this.listeners.delete(cb); }
  emit(coll) { this.listeners.forEach(cb => cb(coll)); }

  all(coll) { return [...(this.data.get(coll) || new Map()).values()]; }
  get(coll, id) { return clone(this.data.get(coll)?.get(id)); }

  // ------------------------------------------------------------ writes with history
  async put(coll, obj, label = '') {
    if (!obj.id) obj.id = newId();
    const before = this.get(coll, obj.id) ?? null;
    const after = clone({ ...obj, updated: Date.now() });
    this.data.get(coll)?.set(obj.id, after);
    this.emit(coll);
    if (!UNTRACKED.has(coll) && !same(stripMeta(before), stripMeta(after))) this.recordHistory(coll, obj.id, before, after, label);
    await this.backend.set(this.id, coll, obj.id, after);
    return obj.id;
  }

  async del(coll, id, label = '') {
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
    const r = { gameDate: this.today(), ...clone(roll), id: newId(), by: this.me.email, byName: this.me.name, at: stamp() };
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
    const coll = player ? privateColl(player) : 'chat';
    if (player) { m._chat = true; m.to = player === this.me.email ? this.record.ownerEmail : player; }
    this.data.get(coll)?.set(m.id, m);
    this.emit(coll);
    await this.backend.set(this.id, coll, m.id, m);
    return m;
  }

  /** Every chat message this person can see (whispers included), oldest first. */
  chatMessages() {
    const all = this.all('chat').map(m => ({ ...m, coll: 'chat' }));
    for (const c of this.privateColls) all.push(...this.all(c).filter(d => d._chat).map(m => ({ ...m, coll: c })));
    return all.sort((a, b) => (a.at || 0) - (b.at || 0));
  }

  /** Fetches older documents of a LATEST collection. Resolves with how many arrived. */
  async loadOlder(coll, n = LATEST[coll] || 100) {
    const have = this.data.get(coll);
    const before = Math.min(Date.now() + 1, ...[...have.values()].map(v => v?.updated || Infinity));
    const more = await this.backend.fetchOlder(this.id, coll, before, n);
    for (const [id, v] of more) have.set(id, v);
    if (more.size) this.emit(coll);
    return more.size;
  }

  /** Fetches every document of the LATEST collections (for a backup). */
  async loadAllLatest() {
    for (const c of Object.keys(LATEST)) {
      if (!this.readable.includes(c)) continue;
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
    if (!COLLECTIONS.includes(c) && !isPrivateColl(c)) continue;
    await backend.setMany(cid, c, list.map(d => ({ ...d, id: d.id || newId() })));
    done += list.length;
    onProgress?.(done, total);
  }
}
