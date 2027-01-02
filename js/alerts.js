// Alerts: what needs this person, shown as a strip above the screen and, if they turn it on, as a
// notification on this device while the app is open (in a tab, even one in the background).
//
// - Chat: a message from someone else has sat unread for ALERT_AFTER (2 hours). Whispers count.
// - Trades: a trade offered to one of this person's trainers, as soon as it's offered. (For the
//   owner: one offered to a trainer with no player.) A trade with an NPC needs no answer from
//   anyone else, so it never alerts.
// - Battles: it's this person's turn in a battle, and nothing has happened in it for ALERT_AFTER.
//   The owner plays the wild Pokemon and foes, so their turns are the owner's.
//
// The same checks run on a schedule on GitHub (tools/discord_alerts.py), which pings players on
// Discord when the app is closed. Both read these records:
//
// meta/turns               { id, by, at, battles: { [battle id]: { title, cid, name, who, since } } }:
//   each battle waiting on someone in its Turns Phase: the combatant whose turn it is (cid, name),
//   the email of whoever plays it (who), and when the battle last changed (since). Written by
//   whoever acts in the battle (syncTurns): when the turn moves, and otherwise at most every
//   TURNS_GAP. A battle that ends, leaves the Turns Phase or is deleted leaves the list. It lives in
//   meta because every screen already loads meta, so the alerts cost no extra reads.
// private_<email>/alerts   { id, _alerts, by, chatSeen, active, discord }: how far this person has
//   read the chat (chatSeen) and when they last had the app in front (active), on any of their
//   devices, and whether they want Discord pings (discord: false for none). It's in their private
//   collection, so only they and the owner can read it, and Discord can tell what's unread even
//   with "Show the others how far I've read" off. Saved without history. `active` is saved at
//   most every ACTIVE_GAP.
//
// One of each kind at a time: once this person has had a notification (or, on Discord, a ping)
// about the chat, a trade or a battle, nothing more of that kind is sent until they're back in the
// app. So a long absence brings at most three: one for the chat, one for trades, one for battles.
// Whatever comes up meanwhile waits in the strip, and counts as sent, so coming back never brings
// a burst of old news.
//
// On this device only (localStorage): which alerts were dismissed, which have been notified, when
// the last notification was shown and the app was last in front, and whether notifications are on.
// The choices are in the campaign's Settings → Alerts (views/campaigns.js).
import { privateColl } from './store.js';
import { esc } from './ui.js';
import { pkIcon } from './icons.js';

export const ALERT_AFTER = 2 * 3600e3;
export const TURNS_GAP = 2 * 60e3;
/** A battle entry older than this is left out (and dropped at the next write): a battle left open. */
export const TURNS_KEEP = 30 * 864e5;
export const TURNS = 'turns';
export const PREFS = 'alerts';
export const ACTIVE_GAP = 10 * 60e3;

// ---------------------------------------------------------------- battles: meta/turns
/** The email of whoever plays combatant `c`: its sheet's player, else its trainer's, else the owner. */
export function playerOf(camp, b, c) {
  for (let x = c, hops = 0; x && hops < 4; hops++) {
    if (x.ref?.coll === 'trainers' || x.ref?.coll === 'pokemon') {
      const owner = camp.get(x.ref.coll, x.ref.id)?.owner;
      if (owner) return String(owner).toLowerCase();
    }
    x = x.trainerCid ? (b.combatants || []).find(y => y.cid === x.trainerCid) : null;
  }
  return camp.record.ownerEmail;
}

/** The battle's meta/turns entry: who it waits on, or null if it isn't waiting on anyone's turn. */
export function turnEntry(camp, b, now = Date.now()) {
  if (!b || b.status === 'done' || b.phase !== 'turns' || !b.turn) return null;
  const c = (b.combatants || []).find(x => x.cid === b.turn);
  if (!c) return null;
  return { title: String(b.title || 'Battle'), cid: c.cid, name: String(c.name || ''), who: playerOf(camp, b, c), since: now };
}

/**
 * Brings the battle's entry in meta/turns up to date after it changed (`b` null: it was deleted).
 * Writes when the turn moves, and otherwise at most every TURNS_GAP. Never throws: an alert that
 * comes late is better than an action that fails.
 */
export async function syncTurns(camp, id, b, now = Date.now()) {
  try {
    if (!id || !camp.isLoaded('meta')) return false;
    const doc = camp.get('meta', TURNS) || {};
    const old = doc.battles?.[id] || null;
    const next = b ? turnEntry(camp, b, now) : null;
    if (!next && !old) return false;
    if (next && old && old.cid === next.cid && old.who === next.who && old.title === next.title && now - (old.since || 0) < TURNS_GAP) return false;
    const battles = {};
    for (const [k, v] of Object.entries(doc.battles || {})) if (k !== id && now - (v?.since || 0) < TURNS_KEEP) battles[k] = v;
    if (next) battles[id] = next;
    await camp.put('meta', { id: TURNS, battles }, '', { history: false });
    return true;
  } catch (err) {
    console.warn('alerts: turns', err);
    return false;
  }
}

// ---------------------------------------------------------------- this person's settings
export const prefsOf = camp => camp.get(privateColl(camp.me.email), PREFS) || {};
/** Whether this person wants Discord pings (on unless they turned it off). */
export const discordOn = camp => prefsOf(camp).discord !== false;

async function savePrefs(camp, patch) {
  const coll = privateColl(camp.me.email);
  await camp.put(coll, { ...prefsOf(camp), ...patch, id: PREFS, _alerts: true }, '', { history: false });
}
export const setDiscord = (camp, on) => savePrefs(camp, { discord: !!on });

/** When this person was last in the app: on this device, or (their alerts record) on any. */
export const lastBack = camp => Math.max(+localStorage.getItem(FOCUS) || 0, prefsOf(camp).active || 0);

const savingActive = new WeakSet();
/**
 * Records that this person has the app in front now: on this device at once, and in their alerts
 * record (for their other devices and Discord) at most every ACTIVE_GAP.
 */
export function noteActive(camp, now = Date.now()) {
  if (document.visibilityState !== 'visible' || !document.hasFocus()) return;
  localStorage.setItem(FOCUS, String(now));
  const coll = privateColl(camp.me.email);
  if (!camp.isLoaded(coll) || savingActive.has(camp) || now - (prefsOf(camp).active || 0) < ACTIVE_GAP) return;
  savingActive.add(camp);
  savePrefs(camp, { active: now }).catch(err => console.warn('alerts: active', err)).finally(() => savingActive.delete(camp));
}

const pendingSeen = new WeakMap();
/**
 * Records, for every device and for Discord, that this person has read the chat up to `at`.
 * Saved a few seconds later, so a busy scene doesn't write on every message, and only if it moves forward.
 */
export function noteChatSeen(camp, at, gap = 5000) {
  if (!at || !camp.isLoaded(privateColl(camp.me.email))) return;
  const p = pendingSeen.get(camp);
  if (at <= Math.max(prefsOf(camp).chatSeen || 0, p?.at || 0)) return;
  if (p) clearTimeout(p.timer);
  const timer = setTimeout(() => {
    pendingSeen.delete(camp);
    if (at <= (prefsOf(camp).chatSeen || 0)) return;
    savePrefs(camp, { chatSeen: at }).catch(err => console.warn('alerts: seen', err));
  }, gap);
  pendingSeen.set(camp, { at, timer });
}

// ---------------------------------------------------------------- what needs this person
const nameOf = m => m.as?.name || m.byName || String(m.by || '').split('@')[0] || 'Someone';
export const ago = ms => {
  const h = Math.floor(ms / 3600e3);
  if (h >= 48) return `${Math.floor(h / 24)} days`;
  if (h >= 1) return `${h} hour${h === 1 ? '' : 's'}`;
  const m = Math.max(1, Math.floor(ms / 60e3));
  return `${m} minute${m === 1 ? '' : 's'}`;
};

/** Who has to answer a trade: the other trainer's player, or the owner if it has none. Null for an NPC trade. */
export function answererOf(camp, t) {
  if (t.npc) return null;
  return String(t.b?.owner || camp.record.ownerEmail || '').toLowerCase() || null;
}

/**
 * What needs this person now: [{ key, kind 'chat'|'trade'|'battle', at, text, href }], oldest
 * first. `seen` is the chat time this device has read to (views/chat.js); the time saved in their
 * alerts record (from another device) counts too.
 */
export function alertsFor(camp, { now = Date.now(), seen = 0 } = {}) {
  const me = camp.me.email, out = [];
  const read = Math.max(seen || 0, prefsOf(camp).chatSeen || 0);
  const unread = camp.chatMessages().filter(m => m.by && m.by !== me && (m.at || 0) > read);
  if (unread.length && now - unread[0].at >= ALERT_AFTER) {
    const first = unread[0];
    out.push({ key: `chat:${first.id}`, kind: 'chat', at: first.at, href: '#chat',
      text: `${unread.length} unread chat message${unread.length === 1 ? '' : 's'}. ${nameOf(first)} wrote ${ago(now - first.at)} ago.` });
  }
  for (const t of camp.all('trades')) {
    if (t.status !== 'offered' || t.by === me || answererOf(camp, t) !== me) continue;
    out.push({ key: `trade:${t.id}`, kind: 'trade', at: t.at || 0, href: '#trades',
      text: `${t.a?.name || 'Someone'} has offered ${t.b?.name || 'you'} a trade.` });
  }
  for (const [id, e] of Object.entries(camp.get('meta', TURNS)?.battles || {})) {
    if (!e || e.who !== me || now - (e.since || 0) < ALERT_AFTER || now - e.since >= TURNS_KEEP) continue;
    out.push({ key: `battle:${id}:${e.cid}:${e.since}`, kind: 'battle', at: e.since, href: `#battles/${encodeURIComponent(id)}`,
      text: `It's ${e.name || 'your'}'s turn in ${e.title}. Nothing has happened for ${ago(now - e.since)}.` });
  }
  return out.sort((a, b) => a.at - b.at);
}

// ---------------------------------------------------------------- on this device
const DISMISSED = cid => `utt:alerts-dismissed:${cid}`;
const NOTIFIED = cid => `utt:alerts-notified:${cid}`;
const SHOWN_AT = cid => `utt:alerts-shown:${cid}`;   // { kind: when this device last showed a notification of it }
const NOTIFY = 'utt:alerts-notify';
const FOCUS = 'utt:alerts-focus';                     // when this device last had the app in front
const readSet = k => { try { return new Set(JSON.parse(localStorage.getItem(k)) || []); } catch { return new Set(); } };
const writeSet = (k, set, max = 200) => { try { localStorage.setItem(k, JSON.stringify([...set].slice(-max))); } catch { /* only costs a repeat */ } };

export const canNotify = () => typeof Notification !== 'undefined';
/** Whether this device shows notifications: turned on here, and allowed by the browser. */
export const notifyOn = () => canNotify() && localStorage.getItem(NOTIFY) === 'on' && Notification.permission === 'granted';
/** Turns notifications on this device on (asking the browser) or off. Resolves with whether they're on. */
export async function setNotify(on) {
  if (!on || !canNotify()) { localStorage.setItem(NOTIFY, 'off'); return false; }
  const answer = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
  localStorage.setItem(NOTIFY, answer === 'granted' ? 'on' : 'off');
  return answer === 'granted';
}

export function dismiss(camp, key) {
  const set = readSet(DISMISSED(camp.id));
  set.add(key);
  writeSet(DISMISSED(camp.id), set);
}

/** The alerts not dismissed on this device. Dismissals of alerts that have gone are forgotten. */
export function shown(camp, list) {
  const set = readSet(DISMISSED(camp.id));
  const live = new Set(list.map(a => a.key));
  const kept = new Set([...set].filter(k => live.has(k)));
  if (kept.size !== set.size) writeSet(DISMISSED(camp.id), kept);
  return list.filter(a => !kept.has(a.key));
}

const TITLES = { chat: 'Unread chat', trade: 'A trade for you', battle: 'Your turn' };
const ICONS = { chat: 'hdr-chat', trade: 'tm-trade', battle: 'nav-battle' };

/**
 * The one notification for the alerts this device hasn't notified yet, or null for none. None while
 * the app is in front (the strip shows them), and none of a kind (chat, trade, battle) that was
 * already notified since this person was last in the app. Either way they count as notified.
 * `front`: whether the app is in front now.
 */
export function nextNotification(camp, list, { now = Date.now(), front = false } = {}) {
  const set = readSet(NOTIFIED(camp.id));
  const fresh = list.filter(a => !set.has(a.key));
  if (!fresh.length) return null;
  fresh.forEach(a => set.add(a.key));
  writeSet(NOTIFIED(camp.id), set);
  if (front) return null;
  let shownAt;
  try { shownAt = JSON.parse(localStorage.getItem(SHOWN_AT(camp.id))) || {}; } catch { shownAt = {}; }
  if (typeof shownAt !== 'object') shownAt = {};
  const back = lastBack(camp);
  const due = fresh.filter(a => !((shownAt[a.kind] || 0) > back));
  if (!due.length) return null;
  for (const a of due) shownAt[a.kind] = now;
  localStorage.setItem(SHOWN_AT(camp.id), JSON.stringify(shownAt));
  const one = due.length === 1 ? due[0] : null;
  return {
    title: `${camp.record.name}: ${one ? TITLES[one.kind] : `${due.length} things need you`}`,
    body: due.map(a => a.text).join('\n'),
    href: one ? one.href : '#team',
  };
}

/** Shows nextNotification(), if there is one and this device has notifications on. */
export async function notifyNew(camp, list) {
  if (!notifyOn()) return false;
  const n = nextNotification(camp, list, { front: document.visibilityState === 'visible' && document.hasFocus() });
  if (!n) return false;
  const opts = { body: n.body, tag: `tasmere:${camp.id}`, renotify: true, icon: 'assets/icons/app-icon-192.png', data: { href: n.href } };
  try {
    const reg = await navigator.serviceWorker?.getRegistration?.().catch(() => null);
    if (reg?.showNotification) await reg.showNotification(n.title, opts);
    else new Notification(n.title, opts).onclick = () => { window.focus(); location.hash = n.href; };
    return true;
  } catch (err) { console.warn('alerts: notify', err); return false; }
}

/** The strip's markup, or '' when nothing needs this person. */
export function stripHtml(list) {
  if (!list.length) return '';
  return `<ul class="plain">${list.map(a => `<li class="alert al-${a.kind}">
    <span class="al-ico" aria-hidden="true">${pkIcon(ICONS[a.kind], 20)}</span>
    <a href="${esc(a.href)}">${esc(a.text)}</a>
    <button type="button" class="icon al-x" data-key="${esc(a.key)}" aria-label="Dismiss this alert" title="Dismiss">×</button></li>`).join('')}</ul>`;
}
