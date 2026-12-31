// Housekeeping on the owner's device (feature 41 and the Battle screen): keeps the campaign's
// stored data from growing without end. Runs a few seconds after the campaign opens and after
// each day end. Only the owner can delete chat and rolls (firestore.rules: append-only).
//   - chat and rolls from more than CHAT_KEEP_DAYS real days ago go, but only from days whose
//     day end was posted to Discord (days/{iso}.end.posted), so Discord keeps the record.
//     Whispers are never posted, so they stay. Reactions on those days' messages go too.
//     Handouts stay: their list (chat-extras.js) keeps them when their chat message goes.
//   - a battle that ended more than BATTLE_KEEP_DAYS real days ago, with every award paid, is
//     shrunk to a one-line result (slimBattle).
//
// Reads: finding the old chat and rolls means fetching them, one read each, and those from days
// never posted are kept, so scanning them all on every open read the same ones again each time
// (most of the daily read limit). Now this device remembers how far it got (localStorage), scans
// at most once every SCAN_EVERY_HOURS, and each scan only reads what went past the cutoff since
// the last one, plus RESCAN_DAYS before it for a day end that was posted late.
export const CHAT_KEEP_DAYS = 30, BATTLE_KEEP_DAYS = 7, SCAN_EVERY_HOURS = 20, RESCAN_DAYS = 7;

const DAY = 864e5;
const done = new WeakMap();   // campaign → the running tidy, so two never overlap
export const scanKey = cid => `utt:tidy:${cid}`;
const readScan = cid => { try { return JSON.parse(localStorage.getItem(scanKey(cid))) || {}; } catch { return {}; } };
const writeScan = (cid, v) => { try { localStorage.setItem(scanKey(cid), JSON.stringify(v)); } catch { /* private mode */ } };

/** A finished battle as a one-line result: what the list, the recap and the battle page show. */
export function slimBattle(b) {
  const names = side => (b.combatants || []).filter(c => c.side === side).map(c => c.name).filter(Boolean);
  const label = b.result?.label || 'Ended';
  const rounds = +b.round || 1;
  const summary = `${label}. ${names('party').join(', ') || 'The party'} against ${names('enemy').join(', ') || 'the enemy'}, ${rounds} round${rounds === 1 ? '' : 's'}.`;
  return {
    id: b.id, title: b.title, gameDate: b.gameDate, at: b.at, by: b.by, encounterId: b.encounterId,
    status: 'done', slim: true, round: rounds, result: { outcome: b.result?.outcome, label }, summary, combatants: [],
  };
}

/** Whether a battle can be shrunk now: ended long enough ago, and every EXP award paid out. */
export function canSlim(b, now = Date.now()) {
  if (b.status !== 'done' || b.slim) return false;
  if ((b.result?.awards || []).some(a => !a.done)) return false;
  return (b.endedAt || b.updated || b.at || now) < now - BATTLE_KEEP_DAYS * DAY;
}

/** Tidies old chat, rolls and battles on the owner's device, a few seconds after opening. Returns an off function. */
export function startHousekeeping(camp, delay = 4000) {
  if (!camp.isOwner) return () => {};
  const t = setTimeout(() => tidy(camp).catch(e => console.error('housekeeping', e)), delay);
  return () => clearTimeout(t);
}

/** Runs the housekeeping. Resolves with what went: { chat, rolls, battles }. */
export function tidy(camp, now = Date.now()) {
  if (!camp.isOwner) return Promise.resolve({ chat: 0, rolls: 0, battles: 0 });
  if (done.get(camp)) return done.get(camp);
  const run = (async () => {
    const out = { chat: 0, rolls: 0, battles: 0 };
    const scan = readScan(camp.id);
    const due = !(scan.ran > now - SCAN_EVERY_HOURS * 36e5);
    // between scans, days and battles aren't read just for this: battles are slimmed then only if
    // a screen has loaded them anyway
    if (!due && camp.isLoaded?.('battles') === false) return out;
    await camp.need?.(['days', 'battles']);
    const posted = new Set(camp.all('days').filter(d => d.end?.posted).map(d => d.date));
    const cutoff = now - CHAT_KEEP_DAYS * DAY;
    const onDiscord = m => posted.has(m?.gameDate);
    if (posted.size && due) {
      const opts = { after: scan.to ? scan.to - RESCAN_DAYS * DAY : 0 };
      out.chat = await camp.removeOlder('chat', cutoff, onDiscord, undefined, opts);
      out.rolls = await camp.removeOlder('rolls', cutoff, onDiscord, undefined, opts);
      // reactions on those messages (chat-extras.js): each knows its message's day
      await camp.removeOlder('reactions', cutoff, r => posted.has(r?.msgDate), undefined, opts);
      writeScan(camp.id, { ran: now, to: cutoff });
    }
    for (const b of camp.all('battles')) {
      if (!canSlim(b, now)) continue;
      await camp.put('battles', slimBattle(b), '', { history: false });
      out.battles++;
    }
    return out;
  })();
  done.set(camp, run);
  return run.finally(() => done.delete(camp));
}
