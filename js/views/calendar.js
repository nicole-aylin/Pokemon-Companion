// Calendar (features 4, 21 and 31): the in-game date, a month of days, and for each day its
// events, notes, rolls, bag changes and what each trainer spent it on. Everything here is in-game. Ending a day
// rests everyone, subtracts rations, recharges Tera Orbs, moves the date on and fires that day's
// timed events (the Monday swarm roll). A day end can be undone while it is the latest one.
//
// #calendar           the current in-game day
// #calendar/<iso>     that day
//
// Who can do what: any player can record a day for their own trainers, add events and
// notes, and end the day. Sheets can only be changed by their player and the owner
// (firestore.rules), so when a player ends the day, the rest for other players' trainers waits
// until that player (or the owner) applies it from this screen.
import { esc, modal, confirmBox, toast } from '../ui.js';
import { newId } from '../backend.js';
import { roll } from '../dice.js';
import { load as loadRules } from '../rules.js';
import * as C from '../characters.js';
import * as D from '../days.js';
import { notesFor } from './notes.js';

const WEBHOOK_KEY = cid => `utt:webhook:${cid}`;   // the Discord webhook stays on the owner's device

export function mount(root, ctx, param = '') {
  const camp = ctx.campaign;
  const me = camp.me.email;
  const cfg = () => camp.record.config || {};
  const hemi = () => cfg().calendar?.hemisphere || 'southern';
  const setting = cfg().dex || (camp.record.setting === 'standard' ? 'standard' : 'tasmere');
  const dex = new Map();
  const today = () => camp.today();
  const state = { sel: /^\d{4}-\d{2}-\d{2}$/.test(param) ? param : today(), month: '' };
  state.month = (state.sel || '1996-01-01').slice(0, 7);

  loadRules(camp).then(data => {
    for (const e of data.entries) if (e.kind === `pokemon-${setting}`) dex.set(e.name, e.row);
  }).catch(() => {});

  // ---------------------------------------------------------------- data
  const trainers = () => camp.all('trainers').sort((a, b) => (b.owner === me) - (a.owner === me) || a.name.localeCompare(b.name));
  const pokemonOf = tid => camp.all('pokemon').filter(p => p.trainerId === tid).sort((a, b) => (a.place === 'box') - (b.place === 'box') || (a.order ?? 0) - (b.order ?? 0));
  const teamOf = tid => pokemonOf(tid).filter(p => p.place !== 'box');
  const canEdit = rec => camp.isOwner || rec?.owner === me;
  const pkName = p => p ? (p.nickname || p.species || 'Pokemon') : 'a released Pokemon';
  const dayDoc = iso => camp.get('days', iso) || { id: iso, date: iso, events: [] };
  const activitiesOn = iso => camp.all('activities').filter(a => a.date === iso).sort((a, b) => (a.at || 0) - (b.at || 0));
  const rollsOn = iso => camp.all('rolls').filter(r => r.gameDate === iso).sort((a, b) => b.at - a.at);
  const ledgerOn = iso => camp.all('ledger').filter(e => e.gameDate === iso).sort((a, b) => (a.at || 0) - (b.at || 0));
  const holderName = h => h === 'stash' ? 'Party stash' : camp.get('trainers', h)?.name || 'someone';
  /** The latest ended day, if its end moved the calendar to today. */
  const lastEnded = () => camp.all('days').filter(d => d.ended && d.end?.next === today()).sort((a, b) => b.date.localeCompare(a.date))[0] || null;

  // ---------------------------------------------------------------- drawing
  function draw() {
    const a = document.activeElement;
    if (a && root.contains(a) && a.matches('input:not([type=checkbox]):not([type=radio]), textarea')) return;
    if (!today()) {
      root.innerHTML = `<section class="card"><h1>Calendar</h1><p>This campaign has no in-game date yet.</p>
        ${camp.isOwner ? `<form class="row wrap set-date-form"><input type="date" name="d" required style="width:auto"><button class="primary">Start the calendar</button></form>` : '<p class="muted">The campaign owner sets it.</p>'}</section>`;
      return;
    }
    root.innerHTML = headHtml() + pendingHtml() + monthHtml() + dayHtml(state.sel || today());
  }

  function headHtml() {
    const t = today();
    const le = lastEnded();
    return `<section class="card cal-head">
      <div class="head-row"><div><p class="muted small" style="margin:0">Today in game</p>
        <h1>${esc(D.longDate(t))}</h1>
        <p class="muted small" style="margin:0">${esc(D.season(t, hemi()))}${D.weekday(t) === 1 ? ' · Monday: swarm week starts' : ''}</p></div>
        <div class="row wrap"><button class="primary end-day">End the day…</button>
        ${camp.isOwner ? '<button class="set-date">Set the date…</button>' : ''}</div></div>
      ${le ? `<p class="small muted">${esc(D.shortDate(le.date))} was ended by ${esc(le.endedBy || 'someone')}. <button class="link undo-end" data-d="${esc(le.date)}">Undo that day end</button></p>` : ''}
    </section>`;
  }

  /** Rest from a day end that this person still has to apply to their own trainers. */
  function pendingHtml() {
    const rows = [];
    for (const d of camp.all('days')) {
      for (const tid of d.end?.pending || []) {
        const t = camp.get('trainers', tid);
        if (t && canEdit(t)) rows.push(`<li class="row wrap"><span>Rest after ${esc(D.shortDate(d.date))} for <strong>${esc(t.name)}</strong> and their Pokemon</span>
          <button class="primary small apply-rest" data-d="${esc(d.date)}" data-t="${esc(tid)}">Apply it</button></li>`);
      }
    }
    return rows.length ? `<section class="card note warn-note"><h2>Rest to apply</h2><p class="small">Someone else ended these days, and only you (or the owner) can change these sheets.</p><ul class="plain">${rows.join('')}</ul></section>` : '';
  }

  function monthHtml() {
    const [y, m] = state.month.split('-').map(Number);
    const first = `${state.month}-01`;
    const startPad = (D.weekday(first) + 6) % 7;   // weeks start on Monday
    const daysIn = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const marks = new Map();
    const mark = (iso, k) => { if (iso?.startsWith(state.month)) { const o = marks.get(iso) || {}; o[k] = (o[k] || 0) + 1; marks.set(iso, o); } };
    for (const d of camp.all('days')) { if (d.events?.length) mark(d.date, 'event'); if (d.ended) mark(d.date, 'ended'); }
    for (const a of camp.all('activities')) mark(a.date, 'activity');
    for (const n of allDayNotes()) mark(n.day, 'note');
    for (const e of camp.all('ledger')) mark(e.gameDate, 'bag');
    for (const r of camp.all('rolls')) mark(r.gameDate, 'roll');
    const cells = [];
    for (let i = 0; i < startPad; i++) cells.push('<span class="cal-cell pad"></span>');
    for (let d = 1; d <= daysIn; d++) {
      const iso = `${state.month}-${String(d).padStart(2, '0')}`;
      const k = marks.get(iso) || {};
      const cls = [iso === today() ? 'today' : '', iso === state.sel ? 'sel' : '', k.ended ? 'ended' : '', iso > today() ? 'future' : ''].join(' ');
      const dots = ['event', 'activity', 'note', 'bag', 'roll'].filter(x => k[x]).map(x => `<i class="dot d-${x}"></i>`).join('');
      cells.push(`<button class="cal-cell ${cls}" data-day="${iso}" aria-label="${esc(D.longDate(iso))}"><span>${d}</span><span class="dots">${dots}</span></button>`);
    }
    return `<section class="card cal-month">
      <div class="row"><button class="icon prev-month" aria-label="Previous month">‹</button>
        <h2 class="spacer" style="text-align:center;margin:0">${D.MONTHS[m - 1]} ${y}</h2>
        <button class="icon next-month" aria-label="Next month">›</button></div>
      <div class="cal-grid">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(w => `<span class="cal-wd">${w}</span>`).join('')}${cells.join('')}</div>
      <p class="muted small cal-key"><i class="dot d-event"></i> event <i class="dot d-activity"></i> day spent <i class="dot d-note"></i> note <i class="dot d-bag"></i> bag <i class="dot d-roll"></i> rolls
        ${today().slice(0, 7) !== state.month ? ' · <button class="link to-today">Back to today</button>' : ''}</p>
    </section>`;
  }
  function allDayNotes() {
    // every note with a day, shared and private alike
    const out = camp.all('notes');
    for (const c of camp.privateColls) out.push(...camp.all(c).filter(d => !d._h));
    return out.filter(n => n.day);
  }

  function dayHtml(iso) {
    const d = dayDoc(iso);
    const isToday = iso === today();
    const acts = activitiesOn(iso);
    const notes = notesFor(camp, 'day', iso);
    const rolls = rollsOn(iso);
    const bag = ledgerOn(iso);
    return `<section class="card day-card">
      <h2>${esc(D.longDate(iso))}${isToday ? ' <span class="badge">Today</span>' : ''}${d.ended ? ' <span class="badge muted">Ended</span>' : ''}${iso > today() ? ' <span class="badge muted">Not yet</span>' : ''}</h2>

      <h3>Events</h3>
      <ul class="plain day-list">${(d.events || []).map((ev, i) => `<li class="row"><span>${esc(ev.text)}</span><span class="spacer"></span>
        <button class="icon remove-event" data-i="${i}" aria-label="Remove event">×</button></li>`).join('') || '<li class="muted small">No events.</li>'}</ul>
      <form class="row wrap add-event"><input name="text" placeholder="What happened (players can see this)" maxlength="140" aria-label="Event" style="flex:1 1 14rem;width:auto"><button>Add event</button></form>

      <h3>How the day was spent</h3>
      ${spentHtml(iso, acts)}

      <h3>Notes <a class="small" href="#notes/new/day/${esc(iso)}">+ New note for this day</a></h3>
      <ul class="plain day-list">${notes.map(n => `<li><a href="#notes/${esc(n.id)}">${esc(n.title || 'Untitled')}</a>${n.coll !== 'notes' ? ' <span class="badge">Private</span>' : ''}</li>`).join('') || '<li class="muted small">No notes.</li>'}</ul>

      <h3>Bag changes</h3>
      <ul class="plain day-list small">${bag.map(e => `<li class="${e.reverses ? 'muted' : ''}">${esc(holderName(e.holder))}: ${esc(C.describeEntry(e))}${e.note ? ` · ${esc(e.note)}` : ''}</li>`).join('') || '<li class="muted">None.</li>'}</ul>

      <h3>Rolls</h3>
      ${rolls.length ? `<details><summary class="small">${rolls.length} roll${rolls.length > 1 ? 's' : ''}</summary><ul class="plain day-list small">${rolls.slice(0, 60).map(r =>
        `<li><strong>${esc(r.result?.total ?? '')}</strong> ${esc(r.why || r.expr || '')} <span class="muted">· ${esc(r.byName || r.by)}</span></li>`).join('')}</ul></details>`
        : '<p class="muted small">None.</p>'}

      ${d.ended && d.end ? endSummaryHtml(d) : ''}
    </section>`;
  }

  function spentHtml(iso, acts) {
    const isToday = iso === today();
    const rows = trainers().map(t => {
      const mine = acts.filter(a => a.trainerId === t.id);
      const items = mine.map(a => `<li class="row wrap act">
        <span><strong>${esc(a.type === 'battle-exp' ? 'Battle EXP' : D.DAY_TYPES[a.type]?.label || a.type)}</strong>${a.night ? ' <span class="badge warn">at night</span>' : ''}
        ${(a.applied || []).length ? `<span class="muted small">· ${a.applied.map(x => `${esc(pkName(camp.get('pokemon', x.pid)) || x.name)}${x.exp ? ` +${x.exp} EXP` : ''}${x.friendship ? ` +${x.friendship} CP` : ''}`).join(', ')}</span>` : ''}
        ${a.funds ? `<span class="muted small">· earned P${a.funds.toLocaleString()}</span>` : ''}
        ${a.note ? `<span class="muted small">· ${esc(a.note)}</span>` : ''}</span>
        <span class="spacer"></span>${canEdit(t) && !dayDoc(iso).ended ? `<button class="icon remove-act" data-id="${esc(a.id)}" aria-label="Remove">×</button>` : ''}</li>`).join('');
      const tl = D.effectiveTL(t);
      return `<li class="trainer-day"><div class="row wrap"><strong>${esc(t.name)}</strong>
        <span class="muted small">TL ${tl}${+t.fatigue ? ` (Fatigue ${+t.fatigue})` : ''}${D.exhausted(t) ? ' · <span class="neg">exhausted: can\'t complete a Day until a Night</span>' : ''}</span>
        <span class="spacer"></span>
        ${isToday && canEdit(t) && !dayDoc(iso).ended ? `<button class="small spend" data-t="${esc(t.id)}">${mine.some(a => a.type !== 'battle-exp' && !a.night) ? 'Add a night activity' : 'Spend the day'}</button>
          <button class="small battle-exp" data-t="${esc(t.id)}">Battle EXP</button>` : ''}</div>
        <ul class="plain">${items || `<li class="muted small">${isToday ? 'Nothing recorded: counts as an Adventure Day.' : 'Nothing recorded.'}</li>`}</ul></li>`;
    }).join('');
    return `<ul class="plain spent">${rows || '<li class="muted small">No trainers yet. Add one on the Team screen.</li>'}</ul>
      ${isToday ? '' : '<p class="muted small">Days are spent on the current in-game day.</p>'}`;
  }

  function endSummaryHtml(d) {
    const e = d.end;
    const lines = [];
    lines.push(`Ended by ${esc(d.endedBy || '')}. The night: ${e.center ? 'at a Pokemon Center (everyone fully healed)' : `${e.hours} hours of rest`}.`);
    if (e.rations?.length) lines.push(`Rations: ${e.rations.map(r => `${esc(r.trainer)} −${r.qty} ${esc(r.item)}`).join(', ')}.`);
    if (e.swarm) lines.push(`Monday swarm roll: ${e.swarm}${e.swarm === 4 ? ' (a swarm occurs)' : ''}.`);
    if (e.careDue?.length) lines.push(`Care Day due again: ${e.careDue.map(esc).join(', ')}.`);
    if (e.pending?.length) lines.push(`Rest still to apply: ${e.pending.map(id => esc(camp.get('trainers', id)?.name || '?')).join(', ')}.`);
    return `<h3>Day end</h3><ul class="plain small day-list">${lines.map(l => `<li>${l}</li>`).join('')}</ul>`;
  }

  // ---------------------------------------------------------------- events
  async function saveDay(iso, change, label) {
    const d = dayDoc(iso);
    change(d);
    await camp.put('days', d, label);
  }

  // ---------------------------------------------------------------- spending a day (feature 31)
  function spendDialog(t) {
    const iso = today();
    const acts = activitiesOn(iso).filter(a => a.trainerId === t.id);
    const hasDay = acts.some(a => a.type !== 'battle-exp' && !a.night);
    const tl = D.effectiveTL(t);
    const pks = pokemonOf(t.id);
    const m = modal(`${t.name}: ${hasDay ? 'a night activity' : 'spend the day'}`, `<form class="form spend-form">
      ${hasDay ? '<p class="note warn-note small">This uses the night as another Day. At the end of the day the trainer gains 1 Fatigue (−1 Training Limit) instead of resting.</p>' : ''}
      ${D.exhausted(t) ? '<p class="note warn-note small">This trainer is exhausted (Fatigue above their Training Limit) and can\'t complete a Day until they complete a Night.</p>' : ''}
      <label>Day <select name="type">${Object.entries(D.DAY_TYPES).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('')}</select></label>
      <p class="small type-info"></p>
      <div class="pick-wrap">
        <p class="small"><strong>Pokemon</strong> <span class="muted">(up to ${tl}, the Training Limit${+t.fatigue ? ` after ${t.fatigue} Fatigue` : ''})</span></p>
        <ul class="plain pick-list">${pks.map(p => `<li><label class="check"><input type="checkbox" name="pk" value="${esc(p.id)}"> ${esc(pkName(p))}
          <span class="muted small">Rank ${+p.rank || 1}${p.place === 'box' ? ' · box' : ''}</span> <span class="small gain" data-pid="${esc(p.id)}"></span></label></li>`).join('') || '<li class="muted small">No Pokemon.</li>'}</ul>
      </div>
      <label class="check opt-exp" hidden><input type="checkbox" name="optExp" checked> Found nothing, or didn't battle what was found (0.5 EXP)</label>
      <div class="fossil" hidden><button type="button" class="roll-fossil">Roll 2d6 for the find</button> <span class="fossil-out small"></span></div>
      <label>Note <input name="note" maxlength="140" placeholder="Where, what was found, which move was swapped…"></label>
      <p class="small warn-text pick-msg"></p>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Save</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    const expToday = pid => activitiesOn(iso).some(a => (a.applied || []).some(x => x.pid === pid && x.exp));
    const refresh = () => {
      const type = f.type.value, dt = D.DAY_TYPES[type];
      f.querySelector('.type-info').textContent = dt.info;
      f.querySelector('.pick-wrap').hidden = !dt.pick;
      f.querySelector('.opt-exp').hidden = !dt.optionalExp;
      f.querySelector('.fossil').hidden = !dt.fossil;
      const picked = [...f.querySelectorAll('[name=pk]:checked')];
      for (const box of f.querySelectorAll('[name=pk]')) {
        const p = camp.get('pokemon', box.value);
        const careBlocked = dt.care && !D.canCare(p, iso);
        box.disabled = careBlocked || (!box.checked && picked.length >= tl);
        const exp = D.dayExp(type, p, t, { optional: f.optExp.checked });
        const bits = [];
        if (exp) bits.push(`+${exp} EXP${expToday(p.id) ? ' (already earned EXP today)' : ''}`);
        const ck = p.companion?.kind;
        if (dt.friendship) bits.push((ck === 'rage' || ck === 'fear') && +p.companion.points > 0 ? `−1 ${ck === 'rage' ? 'Rage' : 'Fear'} (it has no Friendship)` : `+${dt.friendship} Friendship`);
        if (careBlocked) bits.push(`had a Care Day on ${D.shortDate(D.lastCare(p))}: next from ${D.shortDate(D.addDays(D.lastCare(p), 7))}`);
        f.querySelector(`.gain[data-pid="${CSS.escape(p.id)}"]`).textContent = bits.length ? `· ${bits.join(', ')}` : '';
      }
      f.querySelector('.pick-msg').textContent = dt.pick && picked.length >= tl ? `That's the Training Limit (${tl}).` : '';
    };
    f.addEventListener('change', refresh);
    f.querySelector('.roll-fossil').onclick = async () => {
      const r = roll('2d6');
      await camp.addRoll({ expr: '2d6', result: r, why: `${t.name}: Fossil Hunting find` });
      const n = r.total;
      f.querySelector('.fossil-out').textContent = `${n}: ${n <= 4 ? 'a Pokemon encounter (roll as normal)' : n <= 9 ? 'a valuable item (roll 1d12)' : 'a fossil fragment (roll 1d112)'}`;
      if (!f.note.value) f.note.value = `Fossil roll ${n}`;
    };
    refresh();
    f.onsubmit = async e => {
      e.preventDefault();
      const type = f.type.value, dt = D.DAY_TYPES[type];
      const pids = dt.pick ? [...f.querySelectorAll('[name=pk]:checked')].map(x => x.value) : [];
      const gains = pids.map(pid => {
        const p = camp.get('pokemon', pid);
        return { pid, exp: D.dayExp(type, p, t, { optional: f.optExp.checked }), friendship: dt.friendship || 0, care: !!dt.care };
      });
      await applyActivity({ trainer: t, type, night: hasDay, gains, funds: !!dt.funds, note: f.note.value.trim() });
      m.close();
    };
  }

  function battleDialog(t) {
    const tl = D.effectiveTL(t);
    const pks = pokemonOf(t.id);
    const m = modal(`${t.name}: Battle EXP`, `<form class="form battle-form">
      <p class="small muted">Rules/05: compare the enemy's highest Rank with your team's average Rank. Then pick up to ${tl} Pokemon (the Training Limit) to share the EXP. Pokemon ranked below ${esc(t.name)}'s level get double.</p>
      <ul class="plain pick-list">${pks.map(p => `<li><label class="check"><input type="checkbox" name="pk" value="${esc(p.id)}"> ${esc(pkName(p))}
        <span class="muted small">Rank ${+p.rank || 1}</span> <span class="small gain" data-pid="${esc(p.id)}"></span></label></li>`).join('') || '<li class="muted small">No Pokemon.</li>'}</ul>
      <div class="two"><label>Enemy's highest Rank <input name="enemy" type="number" min="1" max="10" inputmode="numeric"></label>
        <label>Your team's average Rank <input name="avg" type="number" min="1" max="10" step="0.1" inputmode="decimal"></label></div>
      <label>Difficulty <select name="diff">${Object.entries(D.BATTLE).map(([k, v]) => `<option value="${k}" ${k === 'standard' ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select></label>
      <fieldset class="choices inline"><legend>Result</legend>
        <label class="check"><input type="radio" name="won" value="1" checked> Won</label>
        <label class="check"><input type="radio" name="won" value="0"> Lost or drew</label></fieldset>
      <label>Extra Pokemon the enemy used, beyond yours <input name="extra" type="number" min="0" value="0" inputmode="numeric"></label>
      <p class="small yield"></p>
      <label>Note <input name="note" maxlength="140" placeholder="Who you fought"></label>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Give EXP</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    let avgTouched = false, diffTouched = false;
    f.avg.addEventListener('input', () => { avgTouched = true; });
    f.diff.addEventListener('change', () => { diffTouched = true; });
    const refresh = () => {
      const picked = [...f.querySelectorAll('[name=pk]:checked')].map(x => camp.get('pokemon', x.value));
      if (!avgTouched && picked.length) f.avg.value = Math.round(picked.reduce((n, p) => n + (+p.rank || 1), 0) / picked.length * 10) / 10;
      if (!diffTouched && f.enemy.value && f.avg.value) f.diff.value = D.battleDifficulty(f.enemy.value, f.avg.value);
      const y = D.battleYield(f.diff.value, f.won.value === '1', f.extra.value);
      f.querySelector('.yield').textContent = `Each picked Pokemon gets ${y} EXP (double if its Rank is below ${t.level || 0}).`;
      for (const box of f.querySelectorAll('[name=pk]')) {
        const p = camp.get('pokemon', box.value);
        box.disabled = !box.checked && picked.length >= tl;
        f.querySelector(`.gain[data-pid="${CSS.escape(p.id)}"]`).textContent = box.checked ? `· +${y * ((+p.rank || 1) < (+t.level || 0) ? 2 : 1)} EXP` : '';
      }
    };
    f.addEventListener('change', refresh); f.addEventListener('input', refresh);
    refresh();
    f.onsubmit = async e => {
      e.preventDefault();
      const y = D.battleYield(f.diff.value, f.won.value === '1', f.extra.value);
      const gains = [...f.querySelectorAll('[name=pk]:checked')].map(x => {
        const p = camp.get('pokemon', x.value);
        return { pid: p.id, exp: y * ((+p.rank || 1) < (+t.level || 0) ? 2 : 1), friendship: 0 };
      });
      if (!gains.length) { toast('Pick at least one Pokemon.', { error: true }); return; }
      const note = [`${D.BATTLE[f.diff.value].label.split(':')[0]}, ${f.won.value === '1' ? 'won' : 'lost or drew'}`, f.note.value.trim()].filter(Boolean).join(' · ');
      await applyActivity({ trainer: t, type: 'battle-exp', night: false, gains, funds: false, note });
      m.close();
    };
  }

  /** Writes an activity and its gains to the Pokemon sheets (and funds to the ledger). */
  async function applyActivity({ trainer: t, type, night, gains, funds, note }) {
    const iso = today();
    const act = { id: newId(), date: iso, trainerId: t.id, owner: t.owner, type, night, applied: [], funds: 0, ledgerId: null, note, by: me, at: Date.now() };
    const label = type === 'battle-exp' ? 'Battle EXP' : `${D.DAY_TYPES[type].label} Day`;
    for (const g of gains) {
      const p = camp.get('pokemon', g.pid);
      if (!p) continue;
      const before = { exp: +p.exp || 0, companion: p.companion || null, careDays: p.careDays || [] };
      p.exp = (+p.exp || 0) + g.exp;
      if (g.friendship) p.companion = D.gainFriendship(p.companion, g.friendship);
      if (g.care) p.careDays = [...new Set([...(p.careDays || []), iso])].sort();
      const after = { exp: p.exp, companion: p.companion || null, careDays: p.careDays || [] };
      await camp.put('pokemon', p, `${label}: ${pkName(p)}${g.exp ? ` +${g.exp} EXP` : ''}`);
      act.applied.push({ pid: p.id, name: pkName(p), exp: g.exp, friendship: g.friendship || 0, before, after });
      const ei = C.expInfo(p);
      if (ei.canRankUp && !C.expInfo({ ...p, exp: before.exp }).canRankUp) toast(`${pkName(p)} can Rank up now. Open its sheet on the Team screen.`);
    }
    if (funds) {
      const r = roll('2d4');
      await camp.addRoll({ expr: '2d4', result: r, why: `${t.name}: trainer battle funds ((2d4 + level ${+t.level || 0}) × 200)` });
      act.funds = (r.total + (+t.level || 0)) * 200;
      const entry = { id: newId(), at: Date.now(), by: me, gameDate: iso, holder: t.id, item: '', qty: 0, money: act.funds, reason: 'reward', note: 'Trainer battles on a Training Day' };
      await camp.put('ledger', entry);
      act.ledgerId = entry.id;
      toast(`${t.name} earned P${act.funds.toLocaleString()} (2d4 rolled ${r.total}).`);
    }
    await camp.put('activities', act, `${t.name}: ${label}${night ? ' at night' : ''}`);
  }

  /** Takes an activity back: its EXP, Companion Points and Care Day, and any funds. */
  async function removeActivity(act) {
    const problems = [];
    for (const x of act.applied || []) {
      const p = camp.get('pokemon', x.pid);
      if (!p) continue;
      p.exp = Math.max(0, (+p.exp || 0) - (+x.exp || 0));
      if (JSON.stringify(p.companion || null) === JSON.stringify(x.after.companion)) p.companion = x.before.companion;
      else if (x.friendship) problems.push(`${pkName(p)}'s Companion Points changed since, so they were left as they are`);
      if (act.type === 'care') p.careDays = (p.careDays || []).filter(d => d !== act.date);
      await camp.put('pokemon', p, `Took back ${pkName(p)}'s day`);
    }
    if (act.ledgerId) {
      const e = camp.get('ledger', act.ledgerId);
      if (e && !camp.all('ledger').some(x => x.reverses === e.id)) await camp.put('ledger', { id: newId(), at: Date.now(), ...C.reversal(e, me) });
    }
    await camp.del('activities', act.id, `Removed a day: ${camp.get('trainers', act.trainerId)?.name || ''}`);
    toast(problems.length ? problems.join('. ') + '.' : 'Removed.');
  }

  // ---------------------------------------------------------------- ending the day (feature 21)
  function rationRows() {
    const ledger = camp.all('ledger');
    return trainers().map(t => {
      const team = teamOf(t.id);
      const need = team.reduce((n, p) => n + D.rationsFor(D.sizeClassOf(p, dex.get(p.species))), 0);
      const { items } = C.holdings(ledger, t.id);
      const food = [...items.keys()].filter(D.isFoodItem);
      return { t, team, need, items, food, pick: food[0] || '' };
    });
  }

  function endDialog() {
    const iso = today();
    const next = D.addDays(iso, 1);
    const acts = activitiesOn(iso);
    const rows = rationRows();
    const sync = cfg().sync || {};
    const untouched = trainers().filter(t => !acts.some(a => a.trainerId === t.id && a.type !== 'battle-exp'));
    const night = trainers().filter(t => acts.some(a => a.trainerId === t.id && a.night));
    const m = modal(`End ${D.shortDate(iso)}`, `<form class="form end-form">
      <p>The calendar moves to <strong>${esc(D.longDate(next))}</strong> (${esc(D.season(next, hemi()))}).</p>
      ${untouched.length ? `<p class="small muted">No day recorded for ${untouched.map(t => esc(t.name)).join(', ')}: that counts as an Adventure Day.</p>` : ''}

      <h3>The night</h3>
      <div class="two"><label>Hours of rest <input name="hours" type="number" min="0" max="24" value="8" inputmode="numeric"></label>
        <label class="check" style="margin-top:1.8rem"><input type="checkbox" name="center"> At a Pokemon Center</label></div>
      <p class="muted small">Each hour heals 1 Health and removes one status condition (a fainted creature heals every 2 hours). A Pokemon Center heals everyone fully. Asleep and Frozen end, ${C.teraOn(camp) ? 'Tera Orbs recharge, ' : ''}and each trainer who rested loses 1 Fatigue.
        ⚠️ The rules don't say how many hours a Night's sleep is: 8 is a default, so change it if the table agrees on another.</p>
      ${night.length ? `<p class="small warn-text">${night.map(t => esc(t.name)).join(', ')} used the night as another Day: they don't rest, and gain 1 Fatigue. Their Pokemon still rest in their balls.</p>` : ''}

      <h3>Rations</h3>
      <table class="items"><thead><tr><th>Trainer</th><th>Needs</th><th>Food from the bag</th></tr></thead><tbody>
      ${rows.map((r, i) => `<tr><td>${esc(r.t.name)}<br><span class="muted small">${r.team.map(p => `${esc(pkName(p))} ${esc(D.sizeClassOf(p, dex.get(p.species)))}`).join(', ') || 'no team'}</span></td>
        <td><input name="need${i}" type="number" min="0" value="${r.need}" class="pts" inputmode="numeric" aria-label="Rations needed"></td>
        <td><select name="item${i}" aria-label="Food item"><option value="">Don't subtract</option>${[...r.items.keys()].map(k => `<option ${k === r.pick ? 'selected' : ''}>${esc(k)}</option>`).join('')}</select>
          <span class="small have" data-i="${i}"></span></td></tr>`).join('') || '<tr><td colspan="3" class="muted">No trainers.</td></tr>'}</tbody></table>
      <p class="muted small">Rules/12: 1 ration a day for a Pokemon that is Medium or smaller, 2 for Large, 3 for Huge or bigger. Team Pokemon only; the box is fed by the PC. Sizes come from the dex (TM Dex height in metres), or from the Size set on a Pokemon's sheet.</p>

      <h3>What happens next</h3>
      <ul class="small">${D.weekday(next) === 1 ? '<li>It\'s Monday: the weekly swarm roll (1d4, a 4 means a swarm somewhere in the region) is rolled and logged.</li>' : ''}
        <li>Asleep and Frozen end${C.teraOn(camp) ? ', Tera Orbs recharge, and "Terastallized this battle" is cleared' : ''}.</li>
        ${sync.discord?.on ? `<li>Discord: ${camp.isOwner ? 'the day-end message is posted with the webhook saved on this device.' : 'the campaign owner posts the message.'}</li>` : ''}
        ${sync.legendkeeper?.on ? '<li>LegendKeeper: ⚠️ the app can\'t move the Today event itself yet. Move it, or run <code>day_end.py</code>, as before.</li>' : ''}</ul>
      ${sync.discord?.on && camp.isOwner ? `<details ${localStorage.getItem(WEBHOOK_KEY(camp.id)) ? '' : 'open'}><summary class="small">Discord webhook (kept on this device only)</summary>
        <label>Webhook URL <input name="webhook" type="password" autocomplete="off" value="${esc(localStorage.getItem(WEBHOOK_KEY(camp.id)) || '')}" placeholder="https://discord.com/api/webhooks/…"></label></details>` : ''}
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">End the day</button></div></form>`);
    m.el.querySelector('.modal').classList.add('wide');
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    const showHave = () => rows.forEach((r, i) => {
      const item = f[`item${i}`].value, need = +f[`need${i}`].value || 0, have = r.items.get(item) || 0;
      const el = f.querySelector(`.have[data-i="${i}"]`);
      el.textContent = item ? `has ${have}${have < need ? `, ${need - have} short` : ''}` : (need ? 'no food subtracted' : '');
      el.className = `small have ${item && have < need ? 'warn-text' : 'muted'}`;
    });
    f.addEventListener('change', showHave); f.addEventListener('input', showHave);
    showHave();
    f.onsubmit = async e => {
      e.preventDefault();
      const btn = f.querySelector('button.primary'); btn.disabled = true;
      try {
        const opts = { hours: Math.max(0, Math.min(24, +f.hours.value || 0)), center: f.center.checked };
        const rations = rows.map((r, i) => ({ t: r.t, item: f[`item${i}`].value, qty: Math.min(+f[`need${i}`].value || 0, r.items.get(f[`item${i}`].value) || 0), short: Math.max(0, (+f[`need${i}`].value || 0) - (r.items.get(f[`item${i}`].value) || 0)) }));
        if (f.webhook) { const w = f.webhook.value.trim(); if (w) localStorage.setItem(WEBHOOK_KEY(camp.id), w); else localStorage.removeItem(WEBHOOK_KEY(camp.id)); }
        m.close();
        await endDay(iso, opts, rations);
      } catch (err) { console.error(err); toast(err.message || String(err), { error: true }); btn.disabled = false; }
    };
  }

  /** Rests one trainer and their Pokemon. Returns the snapshot entries for undo. */
  async function restTrainer(t, { hours, center, night }) {
    const snap = [];
    const put = async (coll, rec, fields, label) => {
      const cur = camp.get(coll, rec.id);
      const before = Object.fromEntries(fields.map(k => [k, cur[k] ?? null]));
      const after = Object.fromEntries(fields.map(k => [k, rec[k] ?? null]));
      if (JSON.stringify(before) === JSON.stringify(after)) return;
      await camp.put(coll, rec, label);
      snap.push({ coll, id: rec.id, before, after });
    };
    const tr = camp.get('trainers', t.id);
    const tmax = C.trainerMaxHealth(tr);
    if (!night) Object.assign(tr, D.rested({ health: tr.health ?? tmax, max: tmax, status: tr.status || [] }, hours, center));
    tr.fatigue = night ? (+tr.fatigue || 0) + 1 : Math.max(0, (+tr.fatigue || 0) - 1);
    if (C.teraOn(camp)) tr.teraOrb = true;
    await put('trainers', tr, ['health', 'status', 'fatigue', 'teraOrb'], `Night: ${tr.name}`);
    for (const { id } of pokemonOf(t.id)) {
      const p = camp.get('pokemon', id);   // a copy: camp.all() hands out the live records
      const max = C.pokemonMaxHealth(p);
      Object.assign(p, D.rested({ health: p.health ?? max, max, status: p.status || [] }, hours, center));
      if (C.teraOn(camp)) p.teraUsed = false;
      await put('pokemon', p, ['health', 'status', 'teraUsed'], `Night: ${pkName(p)}`);
    }
    return snap;
  }

  async function endDay(iso, opts, rations) {
    const next = D.addDays(iso, 1);
    const acts = activitiesOn(iso);
    const snapshot = [], pending = [], ledgerIds = [], rationLog = [];
    for (const t of trainers()) {
      const night = acts.some(a => a.trainerId === t.id && a.night);
      if (canEdit(t)) snapshot.push(...await restTrainer(t, { ...opts, night }));
      else pending.push(t.id);
    }
    for (const r of rations) {
      if (!r.item || !r.qty) continue;
      const entry = { id: newId(), at: Date.now(), by: me, gameDate: iso, holder: r.t.id, item: r.item, qty: -r.qty, money: 0, reason: 'used', note: `Rations for ${D.shortDate(iso)}` };
      await camp.put('ledger', entry);
      ledgerIds.push(entry.id);
      rationLog.push({ trainer: r.t.name, item: r.item, qty: r.qty, short: r.short });
    }
    // timed events of the new day
    let swarm = null;
    if (D.weekday(next) === 1) {
      const r = roll('1d4');
      await camp.addRoll({ expr: '1d4', result: r, why: 'Weekly swarm roll (Rules/12): a 4 means a swarm', gameDate: next });
      swarm = r.total;
    }
    // (Pokemarts restock on Sunday night here once they are built: feature 5.)
    const careDue = camp.all('pokemon').filter(p => D.lastCare(p) && D.daysBetween(D.lastCare(p), next) === 7)
      .map(p => `${pkName(p)} (${camp.get('trainers', p.trainerId)?.name || '?'})`);

    const day = dayDoc(iso);
    day.ended = true; day.endedBy = me; day.endedAt = Date.now();
    day.end = { next, hours: opts.hours, center: opts.center, snapshot, ledgerIds, rations: rationLog, swarm, careDue, pending };
    await camp.put('days', day, `Ended ${D.shortDate(iso)}`);
    await camp.put('meta', { id: 'calendar', current: next }, `Calendar: ${D.shortDate(next)}`);
    if (camp.isOwner) await camp.backend.updateCampaign(camp.id, { config: { ...cfg(), calendar: { ...(cfg().calendar || {}), current: next } } }).catch(() => {});
    state.sel = next; state.month = next.slice(0, 7);
    draw();

    const msg = D.dayEndMessage(iso, { hemisphere: hemi(), careDue, swarm });
    const posted = await postDiscord(msg, iso);
    const short = rationLog.filter(r => r.short);
    const res = modal(`It's ${D.shortDate(next)}`, `<p>${esc(D.longDate(next))}, ${esc(D.season(next, hemi()))}.</p>
      <ul class="small">
        <li>${snapshot.length} sheet${snapshot.length === 1 ? '' : 's'} rested${pending.length ? `; rest waits for ${pending.map(id => esc(camp.get('trainers', id)?.name)).join(', ')} (their player applies it from the Calendar)` : ''}.</li>
        ${rationLog.length ? `<li>Rations: ${rationLog.map(r => `${esc(r.trainer)} −${r.qty} ${esc(r.item)}`).join(', ')}.</li>` : '<li>No rations subtracted.</li>'}
        ${short.length ? `<li class="warn-text">Short of food: ${short.map(r => `${esc(r.trainer)} (${r.short})`).join(', ')}.</li>` : ''}
        ${swarm !== null ? `<li><strong>Swarm roll: ${swarm}.</strong> ${swarm === 4 ? 'A swarm occurs somewhere in the region. Start it on the Region screen (a route\'s sheet → Start a swarm).' : 'No swarm this week.'}</li>` : ''}
        ${careDue.length ? `<li>Care Day available again: ${careDue.map(esc).join(', ')}.</li>` : ''}
        ${posted ? `<li>${esc(posted)}</li>` : ''}
      </ul>
      ${cfg().sync?.discord?.on && !posted?.startsWith('Posted') ? `<details><summary class="small">Day-end message to copy</summary><textarea rows="6" readonly>${esc(msg)}</textarea></details>` : ''}
      <div class="row end"><button class="primary ok">OK</button></div>`);
    res.el.querySelector('.ok').onclick = res.close;
  }

  async function postDiscord(text, iso) {
    if (!cfg().sync?.discord?.on) return '';
    if (!camp.isOwner) return 'Discord: only the campaign owner\'s device posts. Copy the message below if it should go out now.';
    const url = (localStorage.getItem(WEBHOOK_KEY(camp.id)) || '').trim();
    if (!url) return 'Discord: no webhook saved on this device, so nothing was posted.';
    if (!D.DISCORD_PREFIXES.some(p => url.startsWith(p))) return 'Discord: the saved webhook isn\'t a Discord webhook URL, so nothing was posted.';
    try {
      const r = await fetch(url.split('?')[0] + '?wait=true', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: text, allowed_mentions: { parse: [] } }) });
      if (!r.ok) return `Discord: not posted (Discord answered ${r.status}).`;
      await saveDay(iso, d => { d.end = { ...(d.end || {}), posted: Date.now() }; }, 'Posted the day end to Discord');
      return 'Posted the day-end message to Discord.';
    } catch {
      return 'Discord: no answer, so it may not have posted. Check the channel before posting again.';
    }
  }

  async function applyPendingRest(iso, tid) {
    const d = camp.get('days', iso);
    const t = camp.get('trainers', tid);
    if (!d?.end || !t) return;
    const night = activitiesOn(iso).some(a => a.trainerId === tid && a.night);
    const snap = await restTrainer(t, { hours: d.end.hours, center: d.end.center, night });
    const fresh = camp.get('days', iso);
    fresh.end.snapshot = [...(fresh.end.snapshot || []), ...snap];
    fresh.end.pending = (fresh.end.pending || []).filter(x => x !== tid);
    await camp.put('days', fresh, `Rest applied: ${t.name}`);
    toast(`${t.name} rested.`);
  }

  async function undoEnd(iso) {
    const d = camp.get('days', iso);
    if (!d?.end || today() !== d.end.next) return;
    const ok = await confirmBox('Undo the day end', `Move the calendar back to ${D.longDate(iso)} and undo the night's rest and rations? Rolls stay in the roll log${d.end.swarm !== null && d.end.swarm !== undefined ? ', including the swarm roll' : ''}.`, { yes: 'Undo it' });
    if (!ok) return;
    const skipped = [];
    const changed = [];
    for (const s of d.end.snapshot || []) {
      const cur = camp.get(s.coll, s.id);
      if (!cur) continue;
      const name = s.coll === 'trainers' ? cur.name : pkName(cur);
      if (!canEdit(cur)) { skipped.push(name); continue; }
      const now = Object.fromEntries(Object.keys(s.after).map(k => [k, cur[k] ?? null]));
      if (JSON.stringify(now) !== JSON.stringify(s.after)) changed.push(name);
      await camp.put(s.coll, { ...cur, ...s.before }, `Undo night: ${name}`);
    }
    for (const id of d.end.ledgerIds || []) {
      const e = camp.get('ledger', id);
      if (e && !camp.all('ledger').some(x => x.reverses === id)) await camp.put('ledger', { id: newId(), at: Date.now(), ...C.reversal(e, me) });
    }
    const { end, ended, endedBy, endedAt, ...rest } = d;
    await camp.put('days', { ...rest, undoneEnds: [...(d.undoneEnds || []), { by: me, at: Date.now() }] }, `Undid the end of ${D.shortDate(iso)}`);
    await camp.put('meta', { id: 'calendar', current: iso }, `Calendar: ${D.shortDate(iso)}`);
    if (camp.isOwner) await camp.backend.updateCampaign(camp.id, { config: { ...cfg(), calendar: { ...(cfg().calendar || {}), current: iso } } }).catch(() => {});
    state.sel = iso; state.month = iso.slice(0, 7);
    draw();
    toast([`Back to ${D.shortDate(iso)}.`, changed.length ? `Changed since the night, and put back anyway: ${changed.join(', ')}.` : '',
      skipped.length ? `Only their player or the owner can undo: ${skipped.join(', ')}.` : ''].filter(Boolean).join(' '));
  }

  function setDateDialog() {
    const m = modal('Set the in-game date', `<form class="form"><label>Date <input type="date" name="d" value="${esc(today())}" required></label>
      <p class="muted small">This moves the calendar without ending any days: no rest, rations or timed events. Use End the day for normal play.</p>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Set</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    f.onsubmit = async e => { e.preventDefault(); await setDate(f.d.value); m.close(); };
  }
  async function setDate(iso) {
    if (!iso) return;
    await camp.put('meta', { id: 'calendar', current: iso }, `Calendar set to ${D.shortDate(iso)}`);
    if (camp.isOwner) await camp.backend.updateCampaign(camp.id, { config: { ...cfg(), calendar: { ...(cfg().calendar || {}), current: iso } } }).catch(() => {});
    state.sel = iso; state.month = iso.slice(0, 7);
    draw();
  }

  // ---------------------------------------------------------------- events
  const selectDay = iso => { state.sel = iso; state.month = iso.slice(0, 7); history.replaceState(null, '', `#calendar/${iso}`); draw(); };
  root.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    try {
      if (b.matches('.cal-cell[data-day]')) selectDay(b.dataset.day);
      else if (b.matches('.prev-month, .next-month')) {
        const [y, m] = state.month.split('-').map(Number);
        const d = new Date(Date.UTC(y, m - 1 + (b.matches('.prev-month') ? -1 : 1), 1));
        state.month = D.isoOf(d).slice(0, 7); draw();
      } else if (b.matches('.to-today')) selectDay(today());
      else if (b.matches('.end-day')) endDialog();
      else if (b.matches('.set-date')) setDateDialog();
      else if (b.matches('.undo-end')) await undoEnd(b.dataset.d);
      else if (b.matches('.apply-rest')) await applyPendingRest(b.dataset.d, b.dataset.t);
      else if (b.matches('.spend')) spendDialog(camp.get('trainers', b.dataset.t));
      else if (b.matches('.battle-exp')) battleDialog(camp.get('trainers', b.dataset.t));
      else if (b.matches('.remove-act')) {
        const a = camp.get('activities', b.dataset.id);
        if (a && await confirmBox('Remove', 'Remove this and take back the EXP, Companion Points and funds it gave?', { yes: 'Remove', danger: true })) await removeActivity(a);
      } else if (b.matches('.remove-event')) await saveDay(state.sel, d => d.events.splice(+b.dataset.i, 1), 'Removed an event');
    } catch (err) { console.error(err); toast(err.message || String(err), { error: true }); }
  });
  root.addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    document.activeElement?.blur();
    try {
      if (f.matches('.add-event')) {
        const text = f.text.value.trim(); if (!text) return;
        await saveDay(state.sel, d => { d.events = [...(d.events || []), { text, by: me }]; }, `Event: ${text}`);
      } else if (f.matches('.set-date-form')) await setDate(f.d.value);
    } catch (err) { console.error(err); toast(err.message || String(err), { error: true }); }
  });

  draw();
  const watched = new Set(['days', 'activities', 'meta', 'trainers', 'pokemon', 'ledger', 'rolls', 'notes', 'campaigns']);
  return { update: coll => { if (watched.has(coll) || coll.startsWith('private_')) draw(); } };
}
