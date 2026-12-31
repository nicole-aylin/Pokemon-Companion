// The scene chat's extras (feature 41): reactions, read markers, the pinned scene and handouts.
// The chat screen (views/chat.js) draws them; this file holds what they save and read.
//
// reactions/{msg}_{n}_{email}   { msg, e, by, at, msgDate }: one person's emoji on one shared chat
//   message. The id is fixed, so reacting twice is the same document, and taking it back deletes it.
//   Only public chat (not whispers) can be reacted to: a reaction is visible to every member.
//   firestore.rules: anyone may add their own; only they (or the owner) may take it back.
// seen/{email}                  { by, at, when }: the newest chat message's time that person has
//   read (at), and when they read it (when). Written by their own device while the chat is open
//   and on screen, at most every few seconds. Turned off, their document is deleted.
// meta/scene                    { place, weather, present, text, gameDate, by, at }: the scene
//   setter pinned at the top of the chat. Any member can set it (a GM-less table takes turns).
// handouts/{id}                 { title, path | data, w, h, by, byName, at, gameDate, msg }: a
//   picture given to the table, also sent as a chat message ({ handout: { id, title, path|data, w, h } }).
//   A handout whispered to one player is kept in that player's private_<email> collection instead,
//   marked _handout. The picture is in the bucket at handouts/<campaign>/<all | player email>/<id>.webp
//   (storage.rules: members read the 'all' folder; the player and the owner read theirs). In
//   this-browser-only mode it's kept in the record as a data: address. Append-only: only the owner
//   deletes one.
import { privateColl } from './store.js';

export const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🔥'];

// ---------------------------------------------------------------- reactions
const reactionId = (msgId, e, email) => `${msgId}_${REACTIONS.indexOf(e)}_${String(email).toLowerCase()}`;

/** A message's reactions: [{ e, n, mine, who: [emails] }], in the order of REACTIONS. */
export function reactionsOn(camp, msgId) {
  const list = camp.all('reactions').filter(r => r.msg === msgId && REACTIONS.includes(r.e));
  return REACTIONS.map(e => {
    const who = [...new Set(list.filter(r => r.e === e).map(r => r.by))];
    return { e, n: who.length, mine: who.includes(camp.me.email), who };
  }).filter(r => r.n);
}

/** Adds this person's reaction to a shared chat message, or takes it back if it's there. */
export async function toggleReaction(camp, msg, e) {
  if (!REACTIONS.includes(e) || !msg?.id || msg._chat) return;
  const id = reactionId(msg.id, e, camp.me.email);
  if (camp.get('reactions', id)) return camp.del('reactions', id);
  return camp.put('reactions', { id, msg: msg.id, e, by: camp.me.email, at: Date.now(), msgDate: msg.gameDate || '' });
}

/** Owner: deletes every reaction on a message (when the message is deleted). */
export async function dropReactions(camp, msgId) {
  const ids = camp.all('reactions').filter(r => r.msg === msgId).map(r => r.id);
  if (ids.length) await camp.delMany('reactions', ids);
}

// ---------------------------------------------------------------- read markers
// how long a read marker waits before saving: every other member reads each save, so a busy scene
// saves about once per 15 s instead of once per message (the tests shorten it)
export const SEEN = { gap: 15000 };
const pending = new WeakMap();   // campaign → { at, timer }

/** Whether this person shares when they've read the chat (a setting kept on this device). */
export const sharesSeen = camp => localStorage.getItem(`utt:chat-share-seen:${camp.id}`) !== 'off';

/** Turns sharing on or off. Off deletes this person's read marker. */
export async function setSharesSeen(camp, on) {
  localStorage.setItem(`utt:chat-share-seen:${camp.id}`, on ? 'on' : 'off');
  if (!on && camp.get('seen', camp.me.email)) await camp.del('seen', camp.me.email);
  else if (on) noteSeen(camp, latestChatAt(camp));
}

export const latestChatAt = camp => Math.max(0, ...camp.all('chat').map(m => m.at || 0));

/**
 * Records that this person has read the shared chat up to `at`. Saved a few seconds later, so a
 * busy scene doesn't write on every message, and only if it moves forward.
 */
export function noteSeen(camp, at) {
  if (!at || !sharesSeen(camp)) return;
  const saved = camp.get('seen', camp.me.email)?.at || 0;
  const p = pending.get(camp);
  if (at <= Math.max(saved, p?.at || 0)) return;
  if (p) clearTimeout(p.timer);
  const timer = setTimeout(() => {
    pending.delete(camp);
    if (!sharesSeen(camp) || at <= (camp.get('seen', camp.me.email)?.at || 0)) return;
    camp.put('seen', { id: camp.me.email, by: camp.me.email, at, when: Date.now() }).catch(err => console.warn('seen', err));
  }, SEEN.gap);
  pending.set(camp, { at, timer });
}

/**
 * Where each other member's read marker goes: Map(message id → [{ email, when }]), each person
 * under the newest shared message they've read. Nobody is shown under their own message, or under
 * a message from after they read (a marker from before the loaded chat shows nowhere).
 */
export function seenMarkers(camp) {
  const msgs = camp.all('chat').filter(m => m.at).sort((a, b) => a.at - b.at);
  const members = new Set(camp.record.members || []);
  const out = new Map();
  if (!msgs.length) return out;
  for (const s of camp.all('seen')) {
    const email = s.by || s.id;
    if (email === camp.me.email || !members.has(email) || !s.at) continue;
    let pick = null;
    for (const m of msgs) { if (m.at > s.at) break; if (m.by !== email) pick = m; }
    if (!pick) continue;
    if (!out.has(pick.id)) out.set(pick.id, []);
    out.get(pick.id).push({ email, when: s.when || 0 });
  }
  return out;
}

// ---------------------------------------------------------------- the pinned scene
export const SCENE_FIELDS = ['place', 'weather', 'present', 'text'];
/** The pinned scene, or null if there's none (or it was cleared). */
export function scene(camp) {
  const s = camp.get('meta', 'scene');
  return s && SCENE_FIELDS.some(k => String(s[k] || '').trim()) ? s : null;
}
export async function setScene(camp, fields) {
  const doc = { id: 'scene', by: camp.me.email, at: Date.now(), gameDate: camp.today() };
  for (const k of SCENE_FIELDS) doc[k] = String(fields[k] || '').trim().slice(0, k === 'text' ? 1500 : 160);
  return camp.put('meta', doc, SCENE_FIELDS.some(k => doc[k]) ? 'Scene set' : 'Scene cleared');
}

// ---------------------------------------------------------------- handouts
export const HANDOUT_MAX_KB = 1024, HANDOUT_LOCAL_KB = 300;
export const HANDOUT_SIDE = 1600, HANDOUT_LOCAL_SIDE = 1024;
/** The bucket folder for a handout: 'all', or the player a whisper is between. */
export const handoutFolder = player => (player ? String(player).toLowerCase() : 'all');
export const handoutPath = (cid, player, id) => `handouts/${cid}/${handoutFolder(player)}/${id}.webp`;
export const HANDOUT_PATH = /^handouts\/[A-Za-z0-9_-]{1,64}\/[^/]{1,200}\/[A-Za-z0-9_-]{1,40}\.webp$/;
export const HANDOUT_DATA = /^data:image\/webp;base64,[A-Za-z0-9+/=]+$/;

/**
 * Shrinks a picked image to a WebP no bigger than `side` pixels on its long edge and `maxKb` KB,
 * lowering the quality (then the size) until it fits. Resolves to { blob, w, h }.
 */
export async function shrinkImage(file, { side = HANDOUT_SIDE, maxKb = HANDOUT_MAX_KB } = {}) {
  if (!file || !/^image\//.test(file.type || '')) throw new Error("That isn't a picture. Pick a JPEG, PNG, WebP or GIF.");
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw new Error("That picture can't be opened. It may be damaged, or a kind this browser can't read."); }
  let scale = Math.min(1, side / Math.max(bmp.width, bmp.height));
  for (let tries = 0; tries < 8; tries++) {
    const w = Math.max(1, Math.round(bmp.width * scale)), h = Math.max(1, Math.round(bmp.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    canvas.getContext('2d').drawImage(bmp, 0, 0, w, h);
    for (const q of [0.85, 0.7, 0.55]) {
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', q));
      if (!blob || blob.type !== 'image/webp') throw new Error("This browser can't make WebP pictures, so the handout can't be prepared here.");
      if (blob.size <= maxKb * 1024) { bmp.close?.(); return { blob, w, h }; }
    }
    scale *= 0.75;
  }
  bmp.close?.();
  throw new Error(`That picture couldn't be made small enough (${maxKb} KB).`);
}

/** Saves a handout's record: in `handouts`, or in the player's private collection for a whisper. */
export async function saveHandout(camp, h, player) {
  const rec = { ...h, by: camp.me.email, byName: camp.me.name, at: Date.now(), gameDate: camp.today() };
  if (player) return camp.put(privateColl(player), { ...rec, _handout: true, to: player }, '', { history: false });
  return camp.put('handouts', rec, '', { history: false });
}

/** Every handout this person can see, newest first: the table's, and whispered ones (with `coll`). */
export function handouts(camp) {
  const all = camp.all('handouts').map(h => ({ ...h, coll: 'handouts' }));
  for (const c of camp.privateColls) all.push(...camp.all(c).filter(d => d._handout).map(h => ({ ...h, coll: c })));
  return all.filter(h => h.title && (typeof h.path === 'string' || typeof h.data === 'string')).sort((a, b) => (b.at || 0) - (a.at || 0));
}
