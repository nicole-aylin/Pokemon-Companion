// Housekeeping on the owner's device (feature 41 and the Battle screen): keeps the campaign's
// stored data from growing without end. Runs a few seconds after the campaign opens and after
// each day end. Only the owner can delete chat and rolls (firestore.rules: append-only).
//   - chat and rolls from more than CHAT_KEEP_DAYS real days ago go, but only from days whose
//     day end was posted to Discord (days/{iso}.end.posted), so Discord keeps the record.
//     Whispers are never posted, so they stay. Reactions on those days' messages go too.
//     Handouts stay: their list (chat-extras.js) keeps them when their chat message goes.
//   - a battle that ended more than BATTLE_KEEP_DAYS real days ago, with every award paid, is
//     shrunk to a one-line result (slimBattle).
export const CHAT_KEEP_DAYS = 30, BATTLE_KEEP_DAYS = 7;

const DAY = 864e5;
const done = new WeakMap();   // campaign → the running tidy, so two never overlap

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

/** Runs the housekeeping. Resolves with what went: { chat, rolls, battles }. */
export function tidy(camp, now = Date.now()) {
  if (!camp.isOwner) return Promise.resolve({ chat: 0, rolls: 0, battles: 0 });
  if (done.get(camp)) return done.get(camp);
  const run = (async () => {
    const posted = new Set(camp.all('days').filter(d => d.end?.posted).map(d => d.date));
    const cutoff = now - CHAT_KEEP_DAYS * DAY;
    const onDiscord = m => posted.has(m?.gameDate);
    const out = { chat: 0, rolls: 0, battles: 0 };
    if (posted.size) {
      out.chat = await camp.removeOlder('chat', cutoff, onDiscord);
      out.rolls = await camp.removeOlder('rolls', cutoff, onDiscord);
      // reactions on those messages (chat-extras.js): each knows its message's day
      await camp.removeOlder('reactions', cutoff, r => posted.has(r?.msgDate));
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
