// The oracle (feature 10): yes/no questions on 1d20 + likelihood, random events on a natural 1 or
// 20 (with something picked from the campaign to go with each), and action + subject prompts.
// Every question, roll and answer goes to the roll log, and can be saved to the day's notes.
//
// An event never names a hidden thing in the shared roll log: the owner sees what was picked, and
// the log says only "a hidden thread". The villain team's move (event 18) rolls the villain
// faction's countdowns on the owner's device; a player's request waits for it (story.js).
import { esc, when, toast } from '../ui.js';
import { newId } from '../backend.js';
import { privateColl } from '../store.js';
import { shortDate } from '../days.js';
import * as O from '../oracle.js';
import * as S from '../story.js';

export function mount(root, ctx) {
  const camp = ctx.campaign;
  const me = camp.me.email;
  const state = { like: 'even', last: null };   // last: { kind: 'ask'|'event'|'inspire', … }

  // as P-Oracle: the question, the answer on the LCD, and inspiration with the recent questions beside it
  root.innerHTML = `<div class="or-pop">
    <p class="or-sub">Yes or no on 1d20 + how likely. A natural 1 or 20 adds a random event.</p>
    <form class="scr ask-form">
      <label class="stack"><span class="lbl">Question</span>
        <input class="q" placeholder="Is the gate locked?" aria-label="Question" maxlength="200" autocomplete="off"></label>
      <div class="lbl">How likely</div>
      <div class="or-likes" role="radiogroup" aria-label="How likely">
        ${[...O.LIKELIHOODS].reverse().map(([k, l, m]) => `<button type="button" class="key like ${k === state.like ? 'on-like' : ''}" data-k="${k}" role="radio" aria-checked="${k === state.like}"><strong>${esc(l)}</strong><span class="muted">${S.signed(m)}</span></button>`).join('')}
      </div>
      <button class="primary big-end">Ask</button>
    </form>
    <div class="or-bottom">
      <div class="lcd or-answer last" aria-live="polite"></div>
      <div class="scr or-side">
        <div class="lbl">Inspiration</div>
        <div class="or-insp"></div>
        <div class="two-in"><button type="button" class="key inspire">Roll action + subject</button><button type="button" class="key event">Random event</button></div>
        <div class="lbl">Recent</div>
        <ol class="plain oracle-log"></ol>
      </div>
    </div></div>`;
  const $ = s => root.querySelector(s);

  // ---------------------------------------------------------------- picks for events
  const placeLink = p => `<a href="#region/${esc(p.id)}">${esc(p.name)}</a>`;
  function pickFor(ev) {
    switch (ev.pick) {
      case 'place': {
        const p = O.pickOne(camp.all('locations'));
        return p ? { kind: 'place', id: p.id, name: p.name } : null;
      }
      case 'npc': {
        // a known NPC: one the players have met (the shared list)
        const n = O.pickOne(camp.all('npcs').filter(x => x.kind !== 'faction'));
        return n ? { kind: 'npc', id: n.id, name: n.name } : null;
      }
      case 'thread-forward': case 'thread-back': case 'thread-close': {
        const t = O.pickOne(S.listOf(camp, 'threads').filter(S.isOpen));
        return t ? { kind: 'thread', id: t.id, name: t.title || 'Untitled thread', hidden: t._hidden } : null;
      }
      case 'trainer': {
        const t = O.pickOne(camp.all('trainers'));
        return t ? { kind: 'trainer', id: t.id, name: t.name } : null;
      }
      default: return null;
    }
  }
  const pickPublic = p => (!p ? null : p.hidden ? { kind: p.kind, hidden: true, name: `a hidden ${p.kind}` } : p);

  function eventNote(ev) {
    const p = ev.picked;
    switch (ev.pick) {
      case 'place': return p ? `Where: ${placeLink(p)}.` : 'No places in the region yet.';
      case 'npc': return p ? `Who: <a href="#story/npc/${esc(p.id)}">${esc(p.name)}</a>.` : 'No known NPCs yet. Add them on the Story screen.';
      case 'new-npc': return '<a href="#npcgen">Roll a random NPC</a>, or make one up and <a href="#story/npc/new">add them</a>.';
      case 'thread-forward': case 'thread-back': case 'thread-close':
        return p ? `Thread: <a href="#story/thread/${esc(p.id)}">${esc(p.name)}</a>${p.hidden ? ' <span class="badge warn">🔒 Hidden</span>' : ''}.` : 'No open threads. Add them on the Story screen.';
      case 'trainer': return p ? `Who: <a href="#team/${esc(p.id)}">${esc(p.name)}</a>.` : '';
      case 'encounter': return camp.isOwner ? '<a href="#encounters">Roll the encounter</a> on the Wild screen.' : 'The GM rolls it on the Wild screen, and it shows in its Open tab.';
      case 'rumor': return camp.isOwner ? '<a href="#rumors">Draw a rumor</a> for the town the party is in (Story → Rumors).' : 'The GM draws one on Story → Rumors. When you hear it, it shows there.';
      case 'villain': return ev.villain || '';
      default: return '';
    }
  }

  function eventActions(ev) {
    const p = ev.picked;
    if (!p || p.kind !== 'thread' || ev.done) return '';
    const label = { 'thread-forward': 'Log it: moved forward', 'thread-back': 'Log it: set back', 'thread-close': 'Close the thread' }[ev.pick];
    return `<button class="key ev-apply" data-id="${esc(p.id)}">${label}</button>`;
  }

  async function villainMove() {
    if (camp.isOwner) {
      const cds = S.villainCountdowns(camp);
      if (!cds.length) return 'No active countdown belongs to a villain faction. Tick "Villain team" on a faction and give it a countdown on the Story screen.';
      const report = [];
      for (const cd of cds) report.push(...await S.advance(camp, cd.id, { why: 'oracle' }));
      return report.length ? `Villain countdown: ${report.map(S.reportLine).join(' ')}` : `Villain countdown rolled (${cds.map(c => c.name).join(', ')}): no change. Only you can see this.`;
    }
    await S.queueVillainMove(camp, 'Oracle random event');
    return 'The villain team\'s countdown is secret, so the campaign owner\'s device rolls it next time they open the Story screen.';
  }

  async function doEvent(from) {
    const ev = O.rollEvent();
    ev.picked = pickFor(ev);
    if (ev.pick === 'villain') ev.villain = await villainMove();
    await camp.addRoll({ expr: 'd20', result: ev.die, why: `Oracle random event: ${ev.text}${ev.picked ? ` (${pickPublic(ev.picked).name})` : ''}`,
      oracle: { kind: 'event', event: { roll: ev.roll, text: ev.text, picked: pickPublic(ev.picked) }, from: from || null } });
    return ev;
  }

  // ---------------------------------------------------------------- actions
  async function ask() {
    const question = $('.q').value.trim();
    const a = O.ask(state.like);
    const result = JSON.parse(JSON.stringify(a.die));
    if (a.mod) { result.terms.push({ kind: 'flat', sign: a.mod < 0 ? -1 : 1, value: Math.abs(a.mod), subtotal: a.mod }); result.total = a.total; }
    const r = await camp.addRoll({ expr: `d20${a.mod ? (a.mod > 0 ? ' + ' : ' − ') + Math.abs(a.mod) : ''}`, result,
      why: `Oracle: ${question || 'a question'} (${a.likelihoodLabel}) → ${a.answer}`,
      oracle: { kind: 'ask', question, likelihood: a.likelihood, natural: a.natural, mod: a.mod, total: a.total, answer: a.answer } });
    state.last = { kind: 'ask', question, ...a, rollId: r.id, gameDate: camp.today() };
    if (a.event) state.last.event = await doEvent(r.id);
    showLast();
  }

  async function inspire() {
    const i = O.inspire();
    const result = { terms: i.dice.map(d => d.terms[0]), total: i.actionRoll + i.subjectRoll };
    await camp.addRoll({ expr: 'd20, d20', result, why: `Oracle inspiration: ${i.action} + ${i.subject}`, oracle: { kind: 'inspire', action: i.action, subject: i.subject } });
    state.last = { kind: 'inspire', ...i, question: $('.q').value.trim(), gameDate: camp.today() };
    state.insp = i;
    showInsp();
    showLast();
  }

  async function eventOnly() {
    state.last = { kind: 'event', event: await doEvent(null), question: $('.q').value.trim(), gameDate: camp.today() };
    showLast();
  }

  const tone = k => (k?.startsWith('yes') ? (k === 'yes-but' ? 'warn' : 'safe') : k === 'no-but' ? 'warn' : 'unsafe');

  function eventHtml(ev) {
    return `<div class="or-event"><div class="lbl">${state.last?.kind === 'ask' ? `Natural ${state.last.natural} · random event` : 'Random event'} · d20 ${esc(ev.roll)}</div>
      <strong>${esc(ev.text)}</strong><div class="small">${eventNote(ev)}</div>${eventActions(ev)}</div>`;
  }

  function showInsp() {
    const i = state.insp;
    $('.or-insp').innerHTML = `<div class="tile"><div class="lbl">Action${i ? ` · d20 ${i.actionRoll}` : ''}</div><strong>${i ? esc(i.action) : '—'}</strong></div>
      <div class="tile"><div class="lbl">Subject${i ? ` · d20 ${i.subjectRoll}` : ''}</div><strong>${i ? esc(i.subject) : '—'}</strong></div>`;
  }

  function showLast() {
    const l = state.last;
    const box = $('.last');
    if (!l) { box.innerHTML = '<div class="lbl">Answer</div><div class="or-big muted-lcd">Ask a question</div><div class="small">Type it, pick how likely, and press Ask. Inspiration rolls an action and a subject for open questions ("what does the stranger want?").</div>'; return; }
    let body = '';
    if (l.kind === 'ask') {
      body = `<div class="lbl">Answer · d20 rolled ${esc(l.natural)}${l.mod ? `, ${S.signed(l.mod)} = ${l.total}` : ''}</div>
        <div class="g or-big or-${tone(l.answerKey)}">${esc(l.answer)}</div>
        <div class="small">${l.question ? `${esc(l.question)} · ` : ''}${esc(l.likelihoodLabel)}${l.meaning ? ` · ${esc(l.meaning)}` : ''}</div>`;
    } else if (l.kind === 'inspire') {
      body = `<div class="lbl">Inspiration · d20 ${esc(l.actionRoll)}, d20 ${esc(l.subjectRoll)}</div>
        <div class="g or-big">${esc(l.action)} + ${esc(l.subject)}</div>${l.question ? `<div class="small">${esc(l.question)}</div>` : ''}`;
    } else body = '<div class="lbl">Random event</div>';
    if (l.event) body += eventHtml(l.event);
    body += `<span class="spacer-v"></span><button class="key save-note" ${l.saved ? 'disabled' : ''}>${l.saved ? 'Saved to today\'s notes' : 'Save to today\'s notes'}</button>`;
    box.innerHTML = body;
  }

  async function applyEvent() {
    const ev = state.last?.event;
    const p = ev?.picked;
    if (!p) return;
    const f = S.find(camp, 'threads', p.id);
    if (!f) { toast('That thread is gone.', { error: true }); return; }
    const t = f.doc;
    if (ev.pick === 'thread-close') {
      t.status = 'done';
      t.log = [...(t.log || []), S.logEntry(camp, { kind: 'status', text: 'Closed by an oracle event' })];
    } else {
      t.log = [...(t.log || []), S.logEntry(camp, { kind: ev.pick === 'thread-forward' ? 'forward' : 'back', text: 'Oracle event' })];
    }
    await camp.put(f.coll, t, `${t.title}: ${ev.pick === 'thread-close' ? 'closed' : ev.pick === 'thread-forward' ? 'moved forward' : 'set back'} (oracle)`);
    ev.done = true;
    toast('Logged on the thread. Add what happened on the Story screen.');
    showLast();
  }

  // One "Oracle" note a day per person, added to each time
  async function saveNote() {
    const l = state.last;
    if (!l) return;
    const lines = [];
    if (l.kind === 'ask') lines.push(`**${l.question || 'Question'}** (${l.likelihoodLabel}): d20 ${l.natural}${l.mod ? ` ${S.signed(l.mod)}` : ''} = ${l.total} → **${l.answer}**`);
    if (l.kind === 'inspire') lines.push(`${l.question ? `**${l.question}** ` : ''}Inspiration: **${l.action}** + **${l.subject}**`);
    if (l.event) lines.push(`Random event ${l.event.roll}: **${l.event.text}**${l.event.picked ? ` (${l.event.picked.name})` : ''}${l.event.villain ? `. ${l.event.villain}` : ''}`);
    const hidden = !!l.event?.picked?.hidden || (l.event?.pick === 'villain' && camp.isOwner);
    const coll = hidden ? privateColl(me) : 'notes';
    const day = l.gameDate || camp.today();
    const existing = camp.all(coll).find(n => !n._h && n.day === day && n.by === me && (n.tags || []).includes('oracle'));
    const note = existing ? { ...existing } : { id: newId(), title: `Oracle, ${shortDate(day)}`, body: '', tags: ['oracle'], day, links: [{ kind: 'day', ref: day, label: '' }], by: me, at: Date.now() };
    note.body = [note.body, `- ${lines.join('\n  ')}`].filter(Boolean).join('\n');
    await camp.put(coll, note, existing ? 'Oracle: added to the day\'s note' : 'Oracle: new note');
    l.saved = true;
    toast(hidden ? 'Saved to your private notes, because it names something hidden.' : `Saved to "${note.title}".`);
    showLast();
  }

  function renderLog() {
    const list = camp.all('rolls').filter(r => r.oracle).sort((a, b) => b.at - a.at).slice(0, 40);
    $('.oracle-log').innerHTML = list.map(r => {
      const o = r.oracle;
      let line;
      if (o.kind === 'ask') line = `${esc(o.question || 'A question')} <strong class="or-${tone(O.answerFor(o.total)[0])}">${esc(o.answer)}</strong>`;
      else if (o.kind === 'inspire') line = `Inspiration: <strong>${esc(o.action)} + ${esc(o.subject)}</strong>`;
      else line = `Event ${esc(o.event?.roll)}: <strong>${esc(o.event?.text)}</strong>${o.event?.picked ? ` (${esc(o.event.picked.name)})` : ''}`;
      return `<li title="${esc(r.byName || r.by)} · ${esc(when(r.at))}${r.gameDate ? ` · ${esc(shortDate(r.gameDate))}` : ''}">${line} <span class="muted">· ${esc(String(r.byName || r.by || '').split('@')[0])}</span></li>`;
    }).join('') || '<li class="muted">No questions yet.</li>';
  }

  root.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    const run = fn => fn().catch(err => { console.error(err); toast(err.message || String(err), { error: true }); });
    if (b.classList.contains('like')) {
      state.like = b.dataset.k;
      root.querySelectorAll('.like').forEach(x => { x.classList.toggle('on-like', x === b); x.setAttribute('aria-checked', x === b); });
    } else if (b.classList.contains('inspire')) run(inspire);
    else if (b.classList.contains('event')) run(eventOnly);
    else if (b.classList.contains('ev-apply')) run(applyEvent);
    else if (b.classList.contains('save-note')) run(saveNote);
  });
  $('.ask-form').addEventListener('submit', e => { e.preventDefault(); ask().catch(err => { console.error(err); toast(err.message || String(err), { error: true }); }); });

  renderLog();
  showInsp();
  showLast();
  return { update: coll => { if (coll === 'rolls') renderLog(); } };
}
