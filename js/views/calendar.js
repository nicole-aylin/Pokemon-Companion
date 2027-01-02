// Calendar (features 4, 21 and 31): the in-game date, a month of days, and for each day its
// events, notes, rolls, bag changes and what each trainer spent it on. Everything here is in-game. Ending a day
// rests everyone, subtracts rations, recharges Tera Orbs, moves the date on and fires that day's
// timed events (the Monday swarm roll and the Sunday night mart restock), and rolls the new day's
// weather where the party is (feature 38, weather.js). A day end can be undone while it is the latest one.
// Events can also be planned ahead (a festival, a gym match): a planned event shows in Coming up and
// on the month, and on its day it can be marked as happened, which makes it one of the day's events.
// The GM (the campaign owner) can make an event or planned event secret: it's saved in gm_days, which
// players can't read, and stays out of the recap and LegendKeeper unless the GM reveals it.
// It also says which Eggs are ready to hatch, and on Mondays that the weekly breeding checks are due
// (feature 32, the Breeding screen). Each day can build a daily recap (feature 22, recap.js), which
// can be edited and saved as that day's note.
//
// #calendar           the current in-game day
// #calendar/<iso>     that day
//
// The campaign's notes are on their own tab (Calendar → Notes, notes.js); a note opens at #notes/<id>.
//
// Who can do what: any player can record a day for their own trainers, add and plan events and
// notes, and end the day. Sheets can only be changed by their player and the owner
// (firestore.rules), so when a player ends the day, the rest for other players' trainers waits
// until that player (or the owner) applies it from this screen.
import { esc, modal, confirmBox, toast, reportError, holdWhileTyping, mdBlock } from '../ui.js';
import { newId } from '../backend.js';
import { roll } from '../dice.js';
import { load as loadRules, rulesLink } from '../rules.js';
import * as C from '../characters.js';
import * as D from '../days.js';
import { notesFor } from './notes.js';
import * as LK from '../legendkeeper.js';
import * as M from '../marts.js';
import * as S from '../story.js';
import * as A from '../activities.js';
import * as T from '../travel.js';
import * as W from '../weather.js';
import * as B from '../breeding.js';
import * as RC from '../recap.js';
import { tidy } from '../housekeeping.js';

const WEBHOOK_KEY = D.WEBHOOK_STORE;                  // the Discord webhook stays on the owner's device
const LK_KEY = LK.KEY_STORE;                         // and so does the LegendKeeper API key

export function mount(root, ctx, param = '') {
  const camp = ctx.campaign;
  // the notes list is part of this screen (feature 3): the calendar draws in its own part, above it
  // the notes list has its own tab (Calendar → Notes); a day's notes show in its panel here
  const me = camp.me.email;
  const cfg = () => camp.record.config || {};
  const hemi = () => cfg().calendar?.hemisphere || 'southern';
  const setting = cfg().dex || (camp.record.setting === 'standard' ? 'standard' : 'tasmere');
  const dex = new Map();
  const today = () => camp.today();
  const state = { sel: /^\d{4}-\d{2}-\d{2}$/.test(param) ? param : today(), month: '' };
  state.month = (state.sel || '1996-01-01').slice(0, 7);

  // sizes (for rations) come from the dex, so End the day waits for it
  const dexReady = loadRules(camp).then(data => {
    for (const e of data.entries) if (e.kind === `pokemon-${setting}`) dex.set(e.name, e.row);
  }).catch(() => {}).then(() => draw());   // the food warning on today needs the sizes

  // ---------------------------------------------------------------- data
  const trainers = () => camp.trainersMineFirst();
  const pokemonOf = tid => camp.all('pokemon').filter(p => p.trainerId === tid).sort((a, b) => (a.place === 'box') - (b.place === 'box') || (a.order ?? 0) - (b.order ?? 0));
  const teamOf = tid => pokemonOf(tid).filter(p => p.place !== 'box');
  const canEdit = rec => camp.canEdit(rec);
  const pkName = p => p ? (p.nickname || p.species || 'Pokemon') : 'a released Pokemon';
  const dayDoc = (iso, coll = 'days') => camp.get(coll, iso) || { id: iso, date: iso, events: [] };
  /** The GM's secret events for a day (gm_days). Players get an empty one: they can't read it. */
  const gmDay = iso => (camp.isOwner ? dayDoc(iso, 'gm_days') : { id: iso, date: iso, events: [] });
  /** Each day doc this person can see: the shared one, then the GM's (owner only). */
  const allDays = () => [...camp.all('days').map(d => ({ d, secret: false })), ...(camp.isOwner ? camp.all('gm_days').map(d => ({ d, secret: true })) : [])];
  const activitiesOn = iso => camp.all('activities').filter(a => a.date === iso).sort((a, b) => (a.at || 0) - (b.at || 0));
  const rollsOn = iso => camp.all('rolls').filter(r => r.gameDate === iso).sort((a, b) => b.at - a.at);
  const ledgerOn = iso => camp.all('ledger').filter(e => e.gameDate === iso && e.reason !== 'rollup').sort((a, b) => (a.at || 0) - (b.at || 0));
  const holderName = h => h === 'stash' ? 'Party stash' : camp.get('trainers', h)?.name || 'someone';
  /** The latest ended day, if its end moved the calendar to today. */
  const lastEnded = () => camp.all('days').filter(d => d.ended && d.end?.next === today()).sort((a, b) => b.date.localeCompare(a.date))[0] || null;

  const held = holdWhileTyping(root, () => draw(), { fields: 'input:not([type=checkbox]):not([type=radio]), textarea', catchUp: false });
  // ---------------------------------------------------------------- drawing
  function draw() {
    if (held()) return;
    if (!today()) {
      root.innerHTML = `<section class="card"><h1>Calendar</h1><p>This campaign has no in-game date yet.</p>
        ${camp.isOwner ? `<form class="row wrap set-date-form"><input type="date" name="d" required style="width:auto"><button class="primary">Start the calendar</button></form>` : '<p class="muted">The campaign owner sets it.</p>'}</section>`;
      return;
    }
    root.innerHTML = pendingHtml() + `<div class="cal-dash">${monthHtml()}${dayHtml(state.sel || today())}</div>`;
  }

  /**
   * The weather tile at the top of a day: its weather, or a button to roll today's. The place shows
   * only when the weather was rolled somewhere other than where the party is now.
   */
  function weatherTile(iso) {
    const w = W.weatherOn(camp, iso);
    const isToday = iso === today();
    const here = W.partyPlaceId(camp);
    const elsewhere = isToday && w?.placeId && here && w.placeId !== here;
    if (w) return `<div class="lcd wx-tile"><div class="g wx-name">${esc(T.weatherLine(w).split(/[.,(]/)[0])}</div>
      ${elsewhere ? `<div class="small">Rolled at ${esc(w.placeName || 'another place')}</div>` : ''}
      ${isToday ? `<div class="row wx-acts">${elsewhere ? `<button class="key small roll-weather">Roll for ${esc(W.publicName(camp, here))}</button>` : ''}${camp.isOwner ? '<a class="key small" href="#travel">Change</a>' : ''}</div>` : ''}</div>`;
    if (iso !== today()) return '';
    return `<div class="lcd wx-tile"><div class="small">Weather not rolled</div><button class="link roll-weather">Roll it</button></div>`;
  }

  /** Where the party is, for the head of today. */
  function whereLine() {
    const id = W.partyPlaceId(camp);
    const where = id ? W.publicName(camp, id) : '';
    const j = W.activeJourney(camp);
    return [where ? `The party is at ${esc(where)}` : camp.isOwner ? 'Set where the party is on the <a href="#travel">Travel</a> screen' : '', j ? 'on the road' : '', esc(D.season(today(), hemi()))].filter(Boolean).join(' · ');
  }

  // ---------------------------------------------------------------- LegendKeeper (feature 4)
  const lkOn = () => !!cfg().sync?.legendkeeper?.on;
  const lkKey = () => (localStorage.getItem(LK_KEY(camp.id)) || '').trim();
  /** Ended days whose LegendKeeper sync hasn't gone through yet. */
  const lkUnsynced = () => camp.all('days').filter(d => d.ended && d.end?.lk && !d.end.lk.synced).sort((a, b) => a.date.localeCompare(b.date));
  function lkHeadHtml() {
    if (!lkOn() || !camp.isOwner) return '';
    const todo = lkUnsynced();
    if (!todo.length) return '';
    const last = todo[todo.length - 1].end.lk;
    const span = todo.length === 1 ? D.shortDate(todo[0].date) : `${D.shortDate(todo[0].date)} – ${D.shortDate(todo[todo.length - 1].date)}`;
    return `<p class="small warn-text lk-head" title="${esc(todo.map(d => D.shortDate(d.date)).join(', '))}${last.error ? `: ${esc(last.error)}` : ''}">LegendKeeper: ${todo.length === 1 ? '1 day' : `${todo.length} days`} not synced (${esc(span)}) ·
      ${lkKey() ? '<button class="link lk-sync">Sync now</button>' : 'add the API key on the campaign\'s Sync tab (<a href="#campaigns">Campaigns</a>)'}</p>`;
  }

  /**
   * Adds an ended day's events to the Events lane and moves Today to the current in-game date.
   * Runs on the owner's device with the key saved there. Steps already done aren't repeated.
   * Returns a line for the person.
   */
  async function syncLK(iso) {
    const d = camp.get('days', iso);
    if (!lkOn() || !d?.end) return '';
    const lk = { ...(d.end.lk || {}) };
    if (!camp.isOwner || !lkKey()) {
      if (!lk.synced) { lk.pending = true; await saveDay(iso, x => { x.end.lk = lk; }, 'LegendKeeper sync waiting'); }
      return camp.isOwner ? 'LegendKeeper: no API key on this device, so Today wasn\'t moved. Use Sync now on the Calendar once it\'s added.'
        : 'LegendKeeper: the campaign owner\'s device syncs this day end.';
    }
    try {
      const c = await LK.connect(lkKey(), cfg().sync.legendkeeper);
      const texts = (d.events || []).map(e => e.text).filter(Boolean);
      if (!lk.eventsAdded) {
        lk.eventIds = [...(lk.eventIds || []), ...await LK.addEvents(c, iso, texts.slice((lk.eventIds || []).length))];
        lk.eventsAdded = true;
      }
      const to = today();
      lk.todayId = await LK.moveToday(c, to);
      const check = await LK.readToday(c);
      if (check.iso !== to) throw new Error(`Today reads ${check.iso || 'nothing'} after the move, not ${to}`);
      Object.assign(lk, { synced: Date.now(), to, from: lk.from || iso, pending: false, error: '' });
      await saveDay(iso, x => { x.end.lk = lk; }, `LegendKeeper: Today moved to ${D.shortDate(to)}`);
      return `LegendKeeper: Today moved to ${D.shortDate(to)}${texts.length ? `, and ${texts.length} event${texts.length > 1 ? 's' : ''} added to ${c.name}` : ''}.`;
    } catch (err) {
      console.error(err);
      Object.assign(lk, { pending: true, error: err.message || String(err) });
      await saveDay(iso, x => { x.end.lk = lk; }, 'LegendKeeper sync failed').catch(() => {});
      return `LegendKeeper: not synced. ${lk.error}`;
    }
  }

  /** Puts LegendKeeper back for an undone day end: removes its events and moves Today back. */
  async function unsyncLK(d) {
    const lk = d.end?.lk;
    if (!lk?.synced && !(lk?.eventIds || []).length) return '';
    if (!camp.isOwner || !lkKey()) return 'LegendKeeper wasn\'t put back: only the owner\'s device with the API key can. Move Today back and remove the day\'s events there by hand.';
    try {
      const c = await LK.connect(lkKey(), cfg().sync.legendkeeper);
      await LK.deleteEvents(c, lk.eventIds);
      await LK.moveToday(c, d.date);
      return `LegendKeeper: Today moved back to ${D.shortDate(d.date)}${(lk.eventIds || []).length ? ' and the day\'s events removed' : ''}.`;
    } catch (err) {
      console.error(err);
      return `LegendKeeper wasn't put back (${err.message || err}). Fix it there by hand.`;
    }
  }

  async function lkSyncNow() {
    if (!lkKey()) {
      const m = modal('LegendKeeper API key', `<form class="form">${lkKeyField(true)}<div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Save and sync</button></div></form>`);
      m.el.querySelector('.cancel').onclick = m.close;
      m.el.querySelector('form').onsubmit = async e => { e.preventDefault(); saveLkKey(m.el.querySelector('form')); m.close(); if (lkKey()) await lkSyncNow(); };
      return;
    }
    const msgs = [];
    for (const d of lkUnsynced()) msgs.push(await syncLK(d.date));
    toast(msgs.filter(Boolean).join(' ') || 'Nothing to sync.', { error: msgs.some(m => m.includes('not synced')) });
  }

  function lkKeyField(open) {
    return `<details ${open || !lkKey() ? 'open' : ''}><summary class="small">LegendKeeper API key (kept on this device only)</summary>
      <label>API key <input name="lkkey" type="password" autocomplete="off" value="${esc(lkKey())}" placeholder="From LegendKeeper: Project Settings → Developers → API Keys"></label></details>`;
  }
  function saveLkKey(f) {
    if (!f.lkkey) return;
    const k = f.lkkey.value.trim();
    if (k) localStorage.setItem(LK_KEY(camp.id), k); else localStorage.removeItem(LK_KEY(camp.id));
  }

  /** In a dialog: reads Today from LegendKeeper and says whether it matches the app's date. */
  async function lkDateCheck(el, onUse) {
    if (!el) return;
    if (!lkKey()) { el.textContent = 'To check the date against LegendKeeper, add its API key on the campaign Sync tab (Campaigns).'; return; }
    el.textContent = 'Checking the date in LegendKeeper…';
    try {
      const c = await LK.connect(lkKey(), cfg().sync.legendkeeper);
      const { iso, count } = await LK.readToday(c);
      if (!iso) { el.textContent = `There's no Today event in ${c.name}'s "${LK.TODAY_LANE}" lane. Ending the day adds one.`; el.className = 'small warn-text lk-check'; return; }
      if (iso === today()) { el.textContent = `LegendKeeper agrees: Today is ${D.shortDate(iso)} in ${c.name}.${count > 1 ? ` ⚠️ There are ${count} Today events; the others should be deleted.` : ''}`; el.className = 'small muted lk-check'; return; }
      el.innerHTML = `LegendKeeper's Today is <strong>${esc(D.longDate(iso))}</strong>, not ${esc(D.shortDate(today()))}. <button type="button" class="link use-lk">Use LegendKeeper's date</button>`;
      el.className = 'small warn-text lk-check';
      el.querySelector('.use-lk').onclick = () => onUse(iso);
    } catch (err) {
      el.textContent = `LegendKeeper: ${err.message || err}`;
      el.className = 'small warn-text lk-check';
    }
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
    for (const { d } of allDays()) { if (d.events?.length) mark(d.date, 'event'); if (d.planned?.length) mark(d.date, 'planned'); if (d.ended) mark(d.date, 'ended'); }
    for (const a of camp.all('activities')) mark(a.date, 'activity');
    for (const n of allDayNotes()) mark(n.day, 'note');
    for (const e of camp.all('ledger')) if (e.reason !== 'rollup') mark(e.gameDate, 'bag');
    for (const r of camp.all('rolls')) mark(r.gameDate, 'roll');
    const cells = [];
    for (let i = 0; i < startPad; i++) cells.push('<span class="cal-cell pad"></span>');
    for (let d = 1; d <= daysIn; d++) {
      const iso = `${state.month}-${String(d).padStart(2, '0')}`;
      const k = marks.get(iso) || {};
      const cls = [iso === today() ? 'today' : '', iso === state.sel ? 'sel' : '', k.ended ? 'ended' : '', iso > today() ? 'future' : ''].join(' ');
      const dots = ['event', 'planned', 'activity', 'note'].filter(x => k[x]).map(x => `<i class="dot d-${x}"></i>`).join('') || (k.bag || k.roll ? '<i class="dot d-other"></i>' : '');
      cells.push(`<button class="cal-cell ${cls}" data-day="${iso}" aria-label="${esc(D.longDate(iso))}"><span>${d}</span><span class="dots">${dots}</span></button>`);
    }
    return `<section class="scr cal-month">
      <div class="cal-nav"><button class="key prev-month" aria-label="Previous month">‹</button>
        <strong class="g">${D.MONTHS[m - 1]} ${y}</strong>
        <button class="key next-month" aria-label="Next month">›</button></div>
      <div class="cal-grid">${['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map(w => `<span class="lbl">${w}</span>`).join('')}${cells.join('')}</div>
      ${today().slice(0, 7) !== state.month || state.sel !== today() ? '<button class="key to-today">Back to today</button>' : ''}
      ${comingUpHtml()}
      <span class="spacer-v"></span>
      ${lkHeadHtml()}
      <div class="cal-foot small"><details class="cal-key-wrap"><summary>What the dots mean</summary>
        <div class="cal-key"><span><i class="dot d-event"></i> events</span><span><i class="dot d-planned"></i> planned</span><span><i class="dot d-activity"></i> days spent</span><span><i class="dot d-note"></i> notes</span><span><i class="dot d-other"></i> rolls or Bag</span></div></details>
        ${camp.isOwner ? '<button class="link set-date">Set the date…</button>' : ''}</div>
    </section>`;
  }

  /**
   * What's still to come: the planned events from today to SOON_DAYS ahead, and this week's timed
   * events (the Sunday night mart restock and the Monday swarm roll).
   */
  const SOON_DAYS = 14;
  function comingUpHtml() {
    const wd = D.weekday(today());   // 0 is Sunday
    const mon = D.addDays(today(), ((8 - wd) % 7) || 7), sun = D.addDays(mon, -1);
    const last = D.addDays(today(), SOON_DAYS);
    const items = [
      { iso: sun, order: 1, html: 'night: Pokemart restock' },
      { iso: mon, order: 0, html: 'swarm roll' },
    ];
    for (const { d, secret } of allDays()) {
      if (d.date < today() || d.date > last) continue;
      for (const ev of d.planned || []) items.push({ iso: d.date, order: -1, html: esc(ev.text) + (secret ? ' <span class="gm-tag">GM</span>' : ''), day: d.date });
    }
    items.sort((a, b) => a.iso.localeCompare(b.iso) || a.order - b.order);
    return `<div class="cal-soon small"><div class="lbl">Coming up</div><ul class="plain">
      ${items.map(it => `<li>${it.day ? `<button class="link soon-day" data-day="${esc(it.day)}">${esc(D.shortDate(it.iso))}</button>` : `<strong>${esc(D.shortDate(it.iso))}</strong>`}${it.html.startsWith('night') ? ' ' : ': '}${it.html}</li>`).join('')}</ul></div>`;
  }
  function allDayNotes() {
    // every note with a day, shared and private alike
    const out = camp.all('notes');
    for (const c of camp.privateColls) out.push(...camp.all(c).filter(d => !d._h && !d._chat && !d._handout && !d._alerts));
    return out.filter(n => n.day);
  }

  // A past day's rolls may be older than the ones loaded: fetch them once, and the screen redraws.
  const fetched = new Set();
  function fetchDay(iso) {
    if (fetched.has(iso) || !camp.hasOlder('rolls')) return;
    fetched.add(iso);
    camp.loadBackTo('rolls', iso).catch(err => console.error('older rolls', err));
  }

  /** How far a day is from today: "Tomorrow", "In 4 days", "Yesterday", "4 days ago". */
  function whenText(iso) {
    const n = D.daysBetween(today(), iso);
    return n === 1 ? 'Tomorrow' : n === -1 ? 'Yesterday' : n > 0 ? `In ${n} days` : `${-n} days ago`;
  }

  function dayHtml(iso) {
    const d = dayDoc(iso);
    const isToday = iso === today();
    const acts = activitiesOn(iso);
    const notes = notesFor(camp, 'day', iso);
    const rolls = rollsOn(iso);
    fetchDay(iso);
    const bag = ledgerOn(iso);
    const future = iso > today();
    const tag = isToday ? 'Today' : `${whenText(iso)}${d.ended ? ' · ended' : ''}`;
    const g = gmDay(iso);
    // data-s="1" marks a secret one (gm_days); Reveal moves it to the shared day
    const gmTag = s => (s ? ' <span class="gm-tag" title="Only you can see this">GM only</span>' : '');
    const reveal = (s, i, kind) => (s ? `<button class="key small reveal-${kind}" data-i="${i}" title="Move it to the shared day, where everyone sees it">Reveal</button>` : '');
    const plannedRow = (ev, i, s) => `<div class="happened planned${s ? ' secret' : ''}"><span class="bar pl"></span><span class="grow">${esc(ev.text)}${gmTag(s)}</span>
        ${future ? '' : `<button class="key small planned-done" data-i="${i}" data-s="${s ? 1 : ''}" title="Move it to what happened on this day">It happened</button>`}
        ${reveal(s, i, 'planned')}<button class="icon remove-planned" data-i="${i}" data-s="${s ? 1 : ''}" aria-label="Remove planned event">×</button></div>`;
    const eventRow = (ev, i, s) => `<div class="happened${s ? ' secret' : ''}"><span class="bar ev"></span><span class="grow">${esc(ev.text)}${gmTag(s)}</span>
        ${reveal(s, i, 'event')}<button class="icon remove-event" data-i="${i}" data-s="${s ? 1 : ''}" aria-label="Remove event">×</button></div>`;
    const planned = [...(d.planned || []).map((ev, i) => plannedRow(ev, i, false)), ...(g.planned || []).map((ev, i) => plannedRow(ev, i, true))];
    const happened = [
      ...(d.events || []).map((ev, i) => eventRow(ev, i, false)),
      ...(g.events || []).map((ev, i) => eventRow(ev, i, true)),
      ...notes.map(n => `<div class="happened"><span class="bar nt"></span><span class="grow"><strong>Note</strong> · ${esc(n.title || 'Untitled')}${n.coll !== 'notes' ? ' <span class="muted small">(private)</span>' : ''}</span>
        <a class="open-link" href="#notes/${esc(n.id)}">Open</a></div>`),
    ];
    return `<section class="scr cal-day">
      <div class="cal-day-head"><div class="grow"><div class="lbl">${tag}</div><h1 class="g">${esc(D.longDate(iso))}</h1>
        <div class="small">${isToday ? whereLine() : esc(D.season(iso, hemi()))}</div></div>${weatherTile(iso)}</div>

      ${planned.length ? `<div class="lbl">Planned</div><div class="happened-list">${planned.join('')}</div>` : ''}
      ${future ? '' : `<div class="lbl">What happened</div>
      <div class="happened-list">${happened.join('') || '<p class="muted small">Nothing yet.</p>'}</div>`}
      <form class="add-event"><input name="text" placeholder="${future ? 'Plan an event…' : 'Add a short event…'}" maxlength="140" aria-label="${future ? 'Planned event' : 'Event'}">
        ${future ? '' : `<label class="small plan-check"><input type="checkbox" name="plan"> Planned</label>`}${camp.isOwner ? '<label class="small plan-check" title="Only you see it: kept out of the recap and LegendKeeper until you reveal it"><input type="checkbox" name="secret"> GM only</label>' : ''}<button class="key">${future ? 'Plan it' : 'Add'}</button></form>
      <a class="small write-note" href="#notes/new/day/${esc(iso)}" title="A longer write-up, shared or private, kept on the Notes tab">Write a note about this day…</a>

      ${future ? '' : `<div class="lbl">How each trainer spent the day</div>
      ${spentHtml(iso, acts)}`}

      ${d.ended && d.end ? endSummaryHtml(d) : ''}
      <span class="spacer-v"></span>
      ${future ? '' : `<div class="day-tools"><details class="day-more grow"><summary class="small">Rolls and Bag changes</summary>
        <div class="lbl">Bag changes</div>
        <ul class="plain day-list small">${bag.map(e => `<li class="${e.reverses ? 'muted' : ''}">${esc(holderName(e.holder))}: ${esc(C.describeEntry(e))}${e.note ? ` · ${esc(e.note)}` : ''}</li>`).join('') || '<li class="muted">None.</li>'}</ul>
        <div class="lbl">Rolls</div>
        <ul class="plain day-list small">${rolls.slice(0, 60).map(r => `<li><strong>${esc(r.result?.total ?? '')}</strong> ${esc(r.why || r.expr || '')} <span class="muted">· ${esc(r.byName || r.by)}</span></li>`).join('') || '<li class="muted">None.</li>'}</ul></details>
        <button class="key recap">${RC.recapNote(camp, iso) ? 'Daily recap (saved)' : 'Write the daily recap'}</button></div>`}
      ${isToday ? endHtml() : ''}
    </section>`;
  }

  /** Who goes short of food if the day ends as things stand: [{ name, rations, food }]. */
  function foodShortages() {
    return planAll(rationRows()).filter(pl => pl.tshort || pl.short)
      .map(pl => ({ name: pl.r.t.name, rations: pl.tshort, food: pl.short }));
  }
  const shortageText = list => list.map(s => `${esc(s.name)} (${[s.rations && `${s.rations} Rations`, s.food && `${s.food} Pokemon food`].filter(Boolean).join(', ')})`).join(', ');

  /** The foot of today: what ending it will do, and the button (the dialog sets the details). */
  function endHtml() {
    const iso = today(), next = D.addDays(iso, 1);
    const wd = D.WEEKDAYS[D.weekday(iso)];
    const le = lastEnded();
    const where = W.partyPlaceId(camp) ? W.publicName(camp, W.partyPlaceId(camp)) : '';
    const ready = camp.all('eggs').filter(e => B.canHatch(e, next));
    const byT = [...new Set(ready.map(e => camp.get('trainers', e.trainerId)?.name).filter(Boolean))];
    const short = foodShortages();
    const items = [
      `rest everyone (${D.REST_HOURS} hours unless you change it)`,
      trainers().length && !short.length ? 'eat the day\'s Rations and Pokemon food' : '',
      W.canAutoRoll(camp) ? `roll ${esc(D.WEEKDAYS[D.weekday(next)])}'s weather at ${esc(where)}` : '',
      D.weekday(next) === 1 ? 'roll the Monday swarm (1d4) and restock the Pokemart' : '',
      `move the date to ${esc(D.longDate(next).replace(/ \d{4}$/, ''))}`,
    ].filter(Boolean);
    const all = short.length > 1 && short.length === trainers().length;
    return `<div class="cal-end">
      <div class="grow"><div class="lbl">Ending ${esc(wd)} will</div>
        <ul class="end-list small">${items.map(x => `<li>${x}</li>`).join('')}</ul>
        ${short.length ? `<div class="egg-note small warn-food">⚠ ${all ? `Nobody has enough food. Short: ${shortageText(short)}.` : `Short of food: ${shortageText(short)}.`}</div>` : ''}
        ${ready.length ? `<div class="egg-note small">${ready.length} Egg${ready.length > 1 ? 's' : ''} ready to hatch (${byT.map(esc).join(', ')}). <a href="#breeding">Breeding</a></div>` : ''}
        ${D.weekday(next) === 1 ? '<div class="egg-note small">Monday: the weekly breeding checks are due.</div>' : ''}</div>
      <div class="end-act"><button class="primary end-day big-end">End ${esc(wd)}…</button>
      ${le ? `<div class="small center">${esc(D.shortDate(le.date))} was ended by ${esc(le.endedBy || 'someone')}. <button class="link undo-end" data-d="${esc(le.date)}">Undo it</button></div>`
        : '<div class="small muted center">You can undo it while it\'s the latest day.</div>'}</div>
    </div>`;
  }

  /** The journey a trainer travelled on today, if the GM has travelled a day of it (Travel screen). */
  const travelledOn = (t, iso) => camp.all('journeys').find(j => (j.party || []).includes(t.id) && (j.days || []).some(x => x.date === iso)) || null;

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
      const hasDay = mine.some(a => a.type !== 'battle-exp' && !a.night);
      // a day with nothing recorded counts as an Adventure Day: say so as its state
      // on the road it's a Travel Day instead, with the Pokemon still to pick
      const road = !hasDay && isToday && travelledOn(t, iso);
      const dflt = hasDay ? '' : road ? `<li class="row wrap act"><span><strong>Travel</strong> <span class="muted small">· on the road to ${esc(road.toName)}: pick the Pokemon with Spend the day…</span></span></li>`
        : `<li class="row wrap act"><span><strong>Adventure</strong> <span class="muted small">· the default</span></span></li>`;
      const acting = isToday && canEdit(t) && !dayDoc(iso).ended;
      return `<li class="trainer-day"><div class="row wrap"><strong>${esc(t.name)}</strong>
        <span class="muted small">TL ${tl}${+t.fatigue ? ` (Fatigue ${+t.fatigue})` : ''}${D.exhausted(t) ? ' · <span class="neg">exhausted: can\'t complete a Day until a Night</span>' : ''}</span></div>
        <ul class="plain">${isToday ? dflt + items : items || '<li class="muted small">Nothing recorded.</li>'}</ul>
        ${acting ? `<div class="row td-acts"><button class="small spend" data-t="${esc(t.id)}">${hasDay ? 'Use the night…' : 'Spend the day…'}</button>
          <button class="small battle-exp" data-t="${esc(t.id)}" title="For a battle fought off the Battle screen. The Battle screen gives EXP itself when a battle ends.">Battle EXP…</button></div>` : ''}</li>`;
    }).join('');
    return `<ul class="plain spent">${rows || '<li class="muted small">No trainers yet. Add one on the Team screen.</li>'}</ul>
      ${isToday ? '' : '<p class="muted small">Days are spent on the current in-game day.</p>'}`;
  }

  const shortText = r => `${esc(r.trainer)} (${r.short}${r.of ? ` ${esc(r.of)}` : ''})`;

  function endSummaryHtml(d) {
    const e = d.end;
    const lines = [];
    lines.push(`Ended by ${esc(d.endedBy || '')}. The night: ${e.center ? 'at a Pokemon Center (everyone fully healed)' : `${e.hours} hours of rest`}.`);
    const used = (e.rations || []).filter(r => r.qty), short = (e.rations || []).filter(r => r.short);
    if (used.length) lines.push(`Rations: ${used.map(r => `${esc(r.trainer)} −${r.qty} ${esc(r.item)}`).join(', ')}.`);
    if (short.length) lines.push(`Short of food: ${short.map(shortText).join(', ')}.`);
    const fed = (e.rations || []).filter(r => r.fed);
    if (fed.length) lines.push(`Fed, no rations used: ${fed.map(r => esc(r.trainer)).join(', ')}.`);
    if (e.swarm) lines.push(`Monday swarm roll: ${e.swarm}${e.swarm === 4 ? ' (a swarm occurs)' : ''}.`);
    const marts = Array.isArray(e.restocked) ? e.restocked.length : +e.restocked || 0;
    if (marts) lines.push(`Pokemart stock rolled: ${marts} mart${marts > 1 ? 's' : ''}.`);
    if (e.careDue?.length) lines.push(`Care Day due again: ${e.careDue.map(esc).join(', ')}.`);
    if (e.pending?.length) lines.push(`Rest still to apply: ${e.pending.map(id => esc(camp.get('trainers', id)?.name || '?')).join(', ')}.`);
    if (lastEnded()?.date === d.date) lines.push(`<button class="link undo-end" data-d="${esc(d.date)}">Undo this day end</button>`);
    return `<h3>Day end</h3><ul class="plain small day-list">${lines.map(l => `<li>${l}</li>`).join('')}</ul>`;
  }

  // ---------------------------------------------------------------- events
  async function saveDay(iso, change, label, coll = 'days') {
    const d = dayDoc(iso, coll);
    change(d);
    await camp.put(coll, d, label);
  }
  const dayColl = b => (b.dataset.s ? 'gm_days' : 'days');
  /** Moves a secret event (or planned one) from gm_days to the shared day, where everyone sees it. */
  async function revealOne(iso, list, i) {
    const ev = gmDay(iso)[list]?.[i];
    if (!ev) return;
    await saveDay(iso, d => { d[list] = [...(d[list] || []), { text: ev.text, by: ev.by }]; }, `Revealed: ${ev.text}`);
    await saveDay(iso, d => d[list].splice(i, 1), 'Revealed a secret event', 'gm_days');
  }

  // ---------------------------------------------------------------- spending a day (feature 31)
  function spendDialog(t) {
    const iso = today();
    const acts = activitiesOn(iso).filter(a => a.trainerId === t.id);
    const hasDay = acts.some(a => a.type !== 'battle-exp' && !a.night);
    const tl = D.effectiveTL(t);
    const pks = pokemonOf(t.id);
    // a day the party travelled starts as a Travel Day (the GM travels it on the Travel screen)
    const road = !hasDay && travelledOn(t, iso);
    const dflt = road ? 'travel' : '';
    // one dialog for the day and the night: the night is another Day, at the cost of the rest
    const m = modal(`${t.name}: spend the day`, `<form class="form spend-form">
      <fieldset class="choices inline"><legend>When</legend>
        <label class="check"><input type="radio" name="when" value="day" ${hasDay ? 'disabled' : 'checked'}> The day${hasDay ? ' <span class="muted small">(already spent)</span>' : ''}</label>
        <label class="check"><input type="radio" name="when" value="night" ${hasDay ? 'checked' : ''}> The night, as another Day</label></fieldset>
      <p class="note warn-note small night-warn" ${hasDay ? '' : 'hidden'}>Using the night means no rest: the trainer gains 1 Fatigue (−1 Training Limit) at the end of the day.</p>
      ${D.exhausted(t) ? '<p class="note warn-note small">This trainer is exhausted (Fatigue above their Training Limit) and can\'t complete a Day until they complete a Night.</p>' : ''}
      <label>Day <select name="type">${Object.entries(D.DAY_TYPES).filter(([, v]) => !v.hidden).map(([k, v]) => `<option value="${k}" ${k === dflt ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select></label>
      <p class="small type-info"></p>
      <div class="pick-wrap">
        <p class="small"><strong>Pokemon</strong> <span class="muted">(up to ${tl}, the Training Limit${+t.fatigue ? ` after ${t.fatigue} Fatigue` : ''})</span></p>
        <ul class="plain pick-list">${pks.map(p => `<li><label class="check"><input type="checkbox" name="pk" value="${esc(p.id)}"> ${esc(pkName(p))}
          <span class="muted small">Rank ${+p.rank || 1}${p.place === 'box' ? ' · box' : ''}</span> <span class="small gain" data-pid="${esc(p.id)}"></span></label></li>`).join('') || '<li class="muted small">No Pokemon.</li>'}</ul>
      </div>
      <label class="check opt-exp" hidden><input type="checkbox" name="optExp" checked> Found nothing, or didn't battle what was found (0.5 EXP)</label>
      <div class="fossil" hidden><button type="button" class="roll-fossil">Roll 2d6 for the find</button> <span class="fossil-out small"></span></div>
      <label>Note <input name="note" maxlength="140" value="${road ? esc(`${road.fromName} → ${road.toName}`) : ''}" placeholder="Where, what was found, which move was swapped…"></label>
      <p class="small warn-text pick-msg"></p>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Save</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    const expToday = pid => activitiesOn(iso).some(a => (a.applied || []).some(x => x.pid === pid && x.exp));
    const refresh = () => {
      const type = f.type.value, dt = D.DAY_TYPES[type];
      f.querySelector('.night-warn').hidden = f.when.value !== 'night';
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
      const extra = type === 'travel' && road && f.when.value === 'day' ? { journeyId: road.id } : {};
      await applyActivity({ trainer: t, type, night: f.when.value === 'night', gains, funds: !!dt.funds, note: f.note.value.trim(), extra });
      m.close();
    };
  }

  function battleDialog(t) {
    const tl = D.effectiveTL(t);
    const pks = pokemonOf(t.id);
    // the team's average Rank comes from the team on the sheet; the first TL of the team start ticked
    const team = teamOf(t.id).length ? teamOf(t.id) : pks;
    const avg = team.length ? Math.round(team.reduce((n, p) => n + (+p.rank || 1), 0) / team.length * 10) / 10 : 1;
    const ticked = new Set(teamOf(t.id).slice(0, tl).map(p => p.id));
    const m = modal(`${t.name}: Battle EXP`, `<form class="form battle-form">
      <p class="small muted">For a battle fought off the Battle screen. ${rulesLink('Battle EXP', 'How Battle EXP works')}</p>
      <ul class="plain pick-list">${pks.map(p => `<li><label class="check"><input type="checkbox" name="pk" value="${esc(p.id)}" ${ticked.has(p.id) ? 'checked' : ''}> ${esc(pkName(p))}
        <span class="muted small">Rank ${+p.rank || 1}</span> <span class="small gain" data-pid="${esc(p.id)}"></span></label></li>`).join('') || '<li class="muted small">No Pokemon.</li>'}</ul>
      <label>Enemy's highest Rank <input name="enemy" type="number" min="1" max="10" inputmode="numeric" style="max-width:8rem"></label>
      <p class="small diff-line"></p>
      <label class="diff-pick" hidden>Difficulty <select name="diff">${Object.entries(D.BATTLE).map(([k, v]) => `<option value="${k}" ${k === 'standard' ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select></label>
      <fieldset class="choices inline"><legend>Result</legend>
        <label class="check"><input type="radio" name="won" value="1" checked> Won</label>
        <label class="check"><input type="radio" name="won" value="0"> Lost or drew</label></fieldset>
      <label>Extra Pokemon the enemy used, beyond yours <input name="extra" type="number" min="0" value="0" inputmode="numeric" style="max-width:8rem"></label>
      <p class="small yield"></p>
      <label>Note <input name="note" maxlength="140" placeholder="Who you fought"></label>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Give EXP</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    let diffTouched = false;
    f.diff.addEventListener('change', () => { diffTouched = true; });
    const dl = f.querySelector('.diff-line');
    dl.innerHTML = '<span class="dl-text"></span> <button type="button" class="link change-diff">Change the difficulty</button>';
    dl.querySelector('.change-diff').onclick = e => { f.querySelector('.diff-pick').hidden = false; e.currentTarget.remove(); };
    const refresh = () => {
      const picked = [...f.querySelectorAll('[name=pk]:checked')].map(x => camp.get('pokemon', x.value));
      if (!diffTouched && f.enemy.value) f.diff.value = D.battleDifficulty(f.enemy.value, avg);
      const label = D.BATTLE[f.diff.value].label.split(':')[0];
      dl.querySelector('.dl-text').innerHTML = `Your team's average Rank is <strong>${avg}</strong>. ${f.enemy.value || diffTouched ? `Difficulty: <strong>${esc(label)}</strong>.` : 'Enter the enemy\'s Rank to work out the difficulty.'}`;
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

  const applyActivity = opts => A.applyActivity(camp, { ...opts, date: today() });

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
      // Pokefood first, then Gourmet; "Rations" (trainer food) only if picked by hand
      const food = D.foodOrder([...items.keys()].filter(D.isFoodItem), items);
      return { t, team, need, tneed: D.TRAINER_RATIONS, items, food, pick: food[0] || '' };
    });
  }
  const stashItems = () => C.holdings(camp.all('ledger'), 'stash').items;
  /**
   * Where each trainer's rations come from, in order (the stash is shared, so it's planned in turn).
   * With no form, it plans the defaults (what the End the day dialog opens with).
   */
  function planAll(rows, f = null) {
    const stash = new Map(stashItems());
    return rows.map((r, i) => {
      const need = f ? Math.max(0, +f[`need${i}`].value || 0) : r.need, first = f ? f[`item${i}`].value : r.pick;
      const tneed = f ? Math.max(0, +f[`tneed${i}`].value || 0) : r.tneed;
      if (f?.[`fed${i}`].checked) return { r, need, tneed, takes: [], short: 0, ttakes: [], tshort: 0, skipped: true, fed: true };
      if (first === '-') return { r, need, tneed, takes: [], short: 0, ttakes: [], tshort: 0, skipped: true };
      const pk = D.planRations(need, first, r.items, stash, r.t.id);
      const tr = D.planRations(tneed, '', r.items, stash, r.t.id, D.isTrainerFood);
      return { r, need, tneed, ...pk, ttakes: tr.takes, tshort: tr.short };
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
    const lkHere = sync.legendkeeper?.on && camp.isOwner && lkKey();
    const hasHook = !!(localStorage.getItem(WEBHOOK_KEY(camp.id)) || '').trim();
    const setUp = 'add it on the campaign Sync tab (Campaigns)';
    const next5 = [
      D.weekday(next) === 1 ? '<li>Monday: the weekly swarm roll (1d4; a 4 means a swarm somewhere in the region).</li>' : '',
      D.weekday(next) === 1 ? `<li>Sunday night: ${M.partyTown(camp) ? `the ${esc(M.partyTown(camp).name)} Pokemart rolls a new week's stock` : 'no Pokemart restocks (the party isn\'t in a town with one)'}.</li>` : '',
      C.teraOn(camp) ? '<li>Tera Orbs recharge.</li>' : '',
      `<li>${W.canAutoRoll(camp) ? `The weather is rolled for ${esc(W.publicName(camp, W.partyPlaceId(camp)) || 'where the party is')} (${esc(T.climateName(W.climateAt(camp, W.partyPlaceId(camp)).climate))}, ${esc(D.season(next, hemi()))}).` : 'The weather isn\'t rolled: set where the party is on the Travel screen.'}</li>`,
      sync.discord?.on ? (!camp.isOwner ? '<li>Discord: the campaign owner posts the day end.</li>'
        : hasHook ? '<li>✓ Posts the day end, chat and roll log to Discord.</li>' : `<li class="warn-text">⚠ Discord: no webhook on this device, so nothing is posted. To post, ${setUp}.</li>`) : '',
      sync.legendkeeper?.on ? (!camp.isOwner ? '<li>LegendKeeper: the campaign owner\'s device moves Today.</li>'
        : lkHere ? `<li>✓ Updates LegendKeeper: the day's events, and Today moves to ${esc(D.shortDate(next))}.</li>` : `<li class="warn-text">⚠ LegendKeeper: no API key on this device. To sync, ${setUp}.</li>`) : '',
    ].filter(Boolean);
    // the amounts each trainer eats are worked out; they're shown as text, and the inputs open on request
    const m = modal(`End ${D.shortDate(iso)}`, `<form class="form end-form">
      <p>The calendar moves to <strong>${esc(D.longDate(next))}</strong> (${esc(D.season(next, hemi()))}).</p>
      <ul class="small end-next">${next5.join('')}</ul>
      ${[...(dayDoc(iso).planned || []), ...(gmDay(iso).planned || [])].length ? `<p class="small muted">Still planned for today and not marked as happened: ${[...(dayDoc(iso).planned || []), ...(gmDay(iso).planned || [])].map(ev => esc(ev.text)).join(', ')}. They stay on ${esc(D.shortDate(iso))} as planned.</p>` : ''}
      ${untouched.length ? `<p class="small muted">No day recorded for ${untouched.map(t => esc(t.name)).join(', ')}: that counts as an Adventure Day.</p>` : ''}
      ${sync.legendkeeper?.on && lkHere ? '<p class="small muted lk-check"></p>' : ''}

      <h3>The night</h3>
      <div class="row wrap night-row"><label>Hours of Rest <input name="hours" type="number" min="0" max="24" value="${D.REST_HOURS}" inputmode="numeric" class="pts"></label>
        <label class="check"><input type="checkbox" name="center"> At a Pokemon Center <span class="muted small">(everyone healed and fed)</span></label>
        ${rulesLink('Nights', 'How resting works')}</div>
      ${night.length ? `<p class="small warn-text">${night.map(t => esc(t.name)).join(', ')} used the night as another Day: no rest, and +1 Fatigue. Their Pokemon still rest.</p>` : ''}

      <h3>Food</h3>
      <div class="egg-note small food-warn" hidden><span class="fw-text"></span> <button type="button" class="link all-fed">Mark everyone Fed</button></div>
      <table class="items rations"><thead><tr><th>Trainer</th><th>Fed</th><th>Eats</th><th>From the bag</th></tr></thead><tbody>
      ${rows.map((r, i) => `<tr><td>${esc(r.t.name)}<br><span class="muted small">${r.team.map(p => `${esc(pkName(p))} ${esc(D.sizeClassOf(p, dex.get(p.species)))}`).join(', ') || 'no team'}</span></td>
        <td><label class="check small"><input type="checkbox" name="fed${i}" class="fed" aria-label="${esc(r.t.name)} and their team are fed: nothing is taken from the bag"> Fed</label></td>
        <td><span class="small amt" data-i="${i}"></span>
          <span class="edit-amt" hidden><label class="small">Rations <input name="tneed${i}" type="number" min="0" value="${esc(r.tneed)}" class="pts" inputmode="numeric" aria-label="Rations for ${esc(r.t.name)}"></label>
          <label class="small">Pokemon food <input name="need${i}" type="number" min="0" value="${esc(r.need)}" class="pts" inputmode="numeric" aria-label="Pokemon food needed"></label></span></td>
        <td><span class="small have" data-i="${i}"></span>
          <select name="item${i}" aria-label="Food item" class="edit-amt" hidden><option value="">Pokemon food, most first</option>${[...r.items.keys()].filter(k => !D.isTrainerFood(k)).map(k => `<option ${k === r.pick ? 'selected' : ''}>${esc(k)}</option>`).join('')}<option value="-">Don't subtract</option></select></td></tr>`).join('') || '<tr><td colspan="4" class="muted">No trainers.</td></tr>'}</tbody></table>
      <div class="row wrap"><button type="button" class="link edit-food">Change the amounts or the food used</button><span class="spacer"></span>${rulesLink('Food', 'How food is worked out')}</div>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">End the day</button></div></form>`);
    m.el.querySelector('.modal').classList.add('wide');
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    f.querySelector('.edit-food').onclick = e => { f.querySelectorAll('.edit-amt').forEach(x => { x.hidden = false; }); f.querySelectorAll('.amt').forEach(x => { x.hidden = true; }); e.currentTarget.remove(); };
    f.querySelector('.all-fed').onclick = () => { f.querySelectorAll('input.fed').forEach(c => { c.checked = true; }); showHave(); };
    const showHave = () => {
      const plans = planAll(rows, f);
      plans.forEach((pl, i) => {
        const el = f.querySelector(`.have[data-i="${i}"]`);
        const from = [...pl.ttakes, ...pl.takes].map(t => `${t.qty} ${t.item}${t.holder === 'stash' ? ' (stash)' : ''}`).join(', ');
        const shorts = [pl.tshort && `${pl.tshort} Rations`, pl.short && `${pl.short} Pokemon food`].filter(Boolean).join(', ');
        el.textContent = pl.fed ? 'fed: nothing taken' : pl.skipped ? (pl.need || pl.tneed ? 'nothing taken' : '')
          : !pl.need && !pl.tneed ? '' : `${from ? `takes ${from}` : 'has none'}${shorts ? ` · short ${shorts}` : ''}`;
        el.className = `small have ${!pl.skipped && (pl.short || pl.tshort) ? 'warn-text' : 'muted'}`;
        f.querySelector(`.amt[data-i="${i}"]`).textContent = pl.fed ? '—' : [pl.tneed && `${pl.tneed} Rations`, pl.need && `${pl.need} Pokemon food`].filter(Boolean).join(', ') || 'nothing';
        for (const k of [`need${i}`, `tneed${i}`, `item${i}`]) f[k].disabled = !!pl.fed;
      });
      // one warning for everyone who goes short, in place of reading each row
      const short = plans.filter(pl => !pl.skipped && (pl.short || pl.tshort));
      const fw = f.querySelector('.food-warn');
      fw.hidden = !short.length;
      f.querySelector('.fw-text').textContent = short.length === rows.length && rows.length > 1
        ? '⚠ Nobody has enough food.' : `⚠ Short of food: ${short.map(pl => pl.r.t.name).join(', ')}.`;
    };
    f.center.addEventListener('change', () => { f.querySelectorAll('input.fed').forEach(c => { c.checked = f.center.checked; }); showHave(); });
    f.addEventListener('change', showHave); f.addEventListener('input', showHave);
    showHave();
    if (lkHere) lkDateCheck(f.querySelector('.lk-check'), async iso => { m.close(); await setDate(iso); toast(`The calendar now matches LegendKeeper: ${D.shortDate(iso)}.`); });
    f.onsubmit = async e => {
      e.preventDefault();
      const btn = f.querySelector('button.primary'); btn.disabled = true;
      try {
        const opts = { hours: Math.max(0, Math.min(24, +f.hours.value || 0)), center: f.center.checked };
        const rations = planAll(rows, f).filter(pl => !pl.skipped || pl.fed).map(pl => ({ t: pl.r.t, fed: !!pl.fed, takes: pl.takes, short: pl.short, ttakes: pl.ttakes, tshort: pl.tshort }));
        m.close();
        await endDay(iso, opts, rations);
      } catch (err) { reportError(err); btn.disabled = false; }
    };
  }

  /**
   * Only the latest day end can be undone, so once a day ends, the earlier days' undo records go:
   * the night's before-and-after sheets, the ration entries and the restocked marts (kept as a
   * count, for the day's summary). A day with a rest still waiting keeps its record.
   */
  async function forgetOldUndo(latest) {
    for (const d of camp.all('days')) {
      const e = d.end;
      if (d.date === latest || !e || (e.pending || []).length) continue;
      if (!(e.snapshot || []).length && !(e.ledgerIds || []).length && !Array.isArray(e.restocked)) continue;
      const { snapshot, ledgerIds, ...keep } = e;
      await camp.put('days', { ...d, end: { ...keep, restocked: Array.isArray(e.restocked) ? e.restocked.length : e.restocked } }, '', { history: false });
    }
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
    if (!night) { const { health, status } = D.rested({ health: tr.health ?? tmax, max: tmax, status: tr.status || [] }, hours, center); Object.assign(tr, { health, status }); }
    // 🏠 Hours of Rest: a night used as another Day is no rest at all (under 8 hours: +1 Fatigue)
    tr.fatigue = Math.max(0, (+tr.fatigue || 0) + D.restFatigue(night ? 0 : hours));
    if (C.teraOn(camp)) tr.teraOrb = true;
    await put('trainers', tr, ['health', 'status', 'fatigue', 'teraOrb'], `Night: ${tr.name}`);
    for (const { id } of pokemonOf(t.id)) {
      const p = camp.get('pokemon', id);   // a copy: camp.all() hands out the live records
      const max = C.pokemonMaxHealth(p);
      Object.assign(p, D.rested({ health: p.health ?? max, max, status: p.status || [], ppUsed: p.ppUsed || {} }, hours, center));
      if (C.teraOn(camp)) p.teraUsed = false;
      await put('pokemon', p, ['health', 'status', 'teraUsed', 'ppUsed'], `Night: ${pkName(p)}`);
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
      if (r.fed) { rationLog.push({ trainer: r.t.name, item: '', qty: 0, short: 0, fed: true }); continue; }
      for (const [tk, whose] of [...r.ttakes.map(x => [x, r.t.name]), ...r.takes.map(x => [x, `${r.t.name}'s team`])]) {
        const entry = { id: newId(), at: Date.now(), by: me, gameDate: iso, holder: tk.holder, item: tk.item, qty: -tk.qty, money: 0, reason: 'used',
          note: `Rations for ${D.shortDate(iso)}${tk.holder === 'stash' ? `: ${whose}` : ''}` };
        await camp.put('ledger', entry);
        ledgerIds.push(entry.id);
        rationLog.push({ trainer: r.t.name, item: tk.item + (tk.holder === 'stash' ? ' (stash)' : ''), qty: tk.qty, short: 0 });
      }
      if (r.tshort) rationLog.push({ trainer: r.t.name, item: '', qty: 0, short: r.tshort, of: 'Rations' });
      if (r.short) rationLog.push({ trainer: r.t.name, item: '', qty: 0, short: r.short, of: 'Pokemon food' });
    }
    // timed events of the new day
    let swarm = null;
    if (D.weekday(next) === 1) {
      const r = roll('1d4');
      await camp.addRoll({ expr: '1d4', result: r, why: 'Weekly swarm roll (Rules/12): a 4 means a swarm', gameDate: next });
      swarm = r.total;
    }
    // Sunday night: the mart where the party is rolls a new week's stock. No other town's is rolled
    // (marts.js partyTown). On any other night it's stocked only if it has none this week yet.
    let restocked = [];
    try { restocked = await M.stockHere(camp, next, { from: D.weekday(next) === 1 ? 'restock' : 'arrival', gameDate: next }); } catch (err) { console.error('restock', err); }
    // faction countdowns (Rules/09) roll on their time scale. Hidden ones are the owner's alone,
    // so only the owner's device rolls them; days ended elsewhere are rolled from the Story screen.
    let factions = [];
    if (camp.isOwner) {
      try { factions = [...await S.rollDue(camp, iso), ...await S.runVillainQueue(camp)]; } catch (err) { console.error('factions', err); }
    }
    const careDue = camp.all('pokemon').filter(p => D.lastCare(p) && D.daysBetween(D.lastCare(p), next) === 7)
      .map(p => `${pkName(p)} (${camp.get('trainers', p.trainerId)?.name || '?'})`);
    // feature 32: Eggs ready to hatch, and the new week's breeding checks
    const hatching = camp.all('eggs').filter(e => e.status === 'egg' && e.species && e.hatchOn && e.hatchOn <= next)
      .map(e => `${e.species} (${camp.get('trainers', e.trainerId)?.name || '?'})`);
    const breeders = D.weekday(next) === 1 ? trainers().filter(t => B.breedingPairs(pokemonOf(t.id), s => dex.get(s) || null).pairs.length).map(t => t.name) : [];

    const day = dayDoc(iso);
    day.ended = true; day.endedBy = me; day.endedAt = Date.now();
    day.end = { next, hours: opts.hours, center: opts.center, snapshot, ledgerIds, rations: rationLog, swarm, careDue, pending, restocked };
    await camp.put('days', day, `Ended ${D.shortDate(iso)}`);
    await camp.put('meta', { id: 'calendar', current: next }, `Calendar: ${D.shortDate(next)}`);
    if (camp.isOwner) await camp.backend.updateCampaign(camp.id, { config: { ...cfg(), calendar: { ...(cfg().calendar || {}), current: next } } }).catch(() => {});
    selectDay(next);   // the address follows, so a reload stays on this day
    await forgetOldUndo(iso).catch(err => console.error('day-end undo records', err));
    if (camp.isOwner) tidy(camp).catch(err => console.error('housekeeping', err));

    // the new day's weather, where the party is (feature 38)
    let weather = W.weatherOn(camp, next);
    if (!weather && W.canAutoRoll(camp)) {
      try { weather = await W.rollDayWeather(camp, next, { auto: true }); } catch (err) { console.error('weather', err); }
    }
    // Discord goes first, and LegendKeeper after it, so a LegendKeeper failure can't hold the post back.
    const msg = D.dayEndMessage(iso, { hemisphere: hemi(), careDue, swarm, weather: weather ? T.weatherLine(weather) : '' });
    if (cfg().sync?.discord?.on && camp.isOwner) await loadDay(iso);
    const rollLines = D.dayRollLines(camp.all('rolls'), iso);
    const rollHead = `🎲 **Rolls on ${D.longDate(iso)}** (${rollLines.length})`;
    const chatLines = D.dayChatLines(camp.all('chat'), iso);
    const chatHead = `💬 **Chat on ${D.longDate(iso)}** (${chatLines.length})`;
    let posted = '';
    try { posted = await postDiscord(msg, iso, { rollHead, rollLines, chatHead, chatLines }); } catch (err) { console.error('discord', err); posted = `Discord: not posted (${err.message || err}).`; }
    let lkMsg = '';
    try { lkMsg = await syncLK(iso); } catch (err) { console.error('legendkeeper', err); lkMsg = `LegendKeeper: not synced. ${err.message || err}`; }
    const short = rationLog.filter(r => r.short);
    const res = modal(`It's ${D.shortDate(next)}`, `<p>${esc(D.longDate(next))}, ${esc(D.season(next, hemi()))}.</p>
      <ul class="small">
        ${weather ? `<li>Weather: <strong>${esc(T.weatherLine(weather))}</strong>.</li>` : ''}
        ${W.activeJourney(camp) && camp.isOwner ? '<li>On the road: <a href="#travel">travel today</a>.</li>' : ''}
        <li>${snapshot.length} sheet${snapshot.length === 1 ? '' : 's'} rested${pending.length ? `; rest waits for ${pending.map(id => esc(camp.get('trainers', id)?.name)).join(', ')} (their player applies it from the Calendar)` : ''}.</li>
        ${rationLog.some(r => r.qty) ? `<li>Rations: ${rationLog.filter(r => r.qty).map(r => `${esc(r.trainer)} −${r.qty} ${esc(r.item)}`).join(', ')}.</li>` : '<li>No rations subtracted.</li>'}
        ${short.length ? `<li class="warn-text">Short of food: ${short.map(shortText).join(', ')}.</li>` : ''}
        ${rationLog.some(r => r.fed) ? `<li>Fed, no rations used: ${rationLog.filter(r => r.fed).map(r => esc(r.trainer)).join(', ')}.</li>` : ''}
        ${swarm !== null ? `<li><strong>Swarm roll: ${swarm}.</strong> ${swarm === 4 ? 'A swarm occurs somewhere in the region. Start it on the Region screen (a route\'s sheet → Start a swarm).' : 'No swarm this week.'}</li>` : ''}
        ${careDue.length ? `<li>Care Day available again: ${careDue.map(esc).join(', ')}.</li>` : ''}
        ${hatching.length ? `<li>Ready to hatch: ${hatching.map(esc).join(', ')} (<a href="#breeding">Breeding screen</a>).</li>` : ''}
        ${breeders.length ? `<li>A new week: the weekly breeding check is due for ${breeders.map(esc).join(', ')} (<a href="#breeding">Breeding screen</a>).</li>` : ''}
        ${restocked.length ? `<li>${D.weekday(next) === 1 ? 'Sunday night restock' : 'Pokemart stocked'}: ${esc(M.partyTown(camp)?.name || 'the party\'s town')} has this week\'s stock (Marts screen).</li>` : ''}
        ${factions.length ? `<li>Faction countdowns: ${factions.map(r => esc(S.reportLine(r))).join(' ')}</li>` : ''}
        ${lkMsg ? `<li class="${lkMsg.includes('not synced') ? 'warn-text' : ''}">${esc(lkMsg)}</li>` : ''}
        ${posted ? `<li>${esc(posted)}</li>` : ''}
      </ul>
      ${cfg().sync?.discord?.on && !posted?.startsWith('Posted') ? `<details><summary class="small">Day-end message to copy</summary><textarea rows="6" readonly>${esc([msg, chatLines.length ? [chatHead, ...chatLines].join('\n') : '', rollLines.length ? [rollHead, ...rollLines].join('\n') : ''].filter(Boolean).join('\n\n'))}</textarea></details>` : ''}
      <div class="row end"><button class="primary ok">OK</button></div>`);
    res.el.querySelector('.ok').onclick = res.close;
  }

  /**
   * Only the newest chat messages and rolls are loaded (store.js), so before a day's are used in
   * full (the Discord post, the recap) this fetches older ones back to that day.
   */
  async function loadDay(iso) {
    for (const c of ['chat', 'rolls']) {
      try { await camp.loadBackTo(c, iso); } catch (err) { console.error(`older ${c}`, err); }
    }
  }

  /**
   * Posts the day-end message, then the day's scene chat and roll log. Each log goes as messages
   * when it fits in a few, otherwise as one message with the whole log attached as a text file.
   * Whispers never go: they're private.
   */
  async function postDiscord(text, iso, { rollHead = '', rollLines = [], chatHead = '', chatLines = [] } = {}) {
    if (!cfg().sync?.discord?.on) return '';
    if (!camp.isOwner) return 'Discord: only the campaign owner\'s device posts. Copy the message below if it should go out now.';
    const url = (localStorage.getItem(WEBHOOK_KEY(camp.id)) || '').trim();
    if (!url) return 'Discord: no webhook saved on this device, so nothing was posted.';
    if (!D.DISCORD_PREFIXES.some(p => url.startsWith(p))) return 'Discord: the saved webhook isn\'t a Discord webhook URL, so nothing was posted.';
    const hook = url.split('?')[0] + '?wait=true';
    try {
      const r = await sendDiscord(hook, { content: text, allowed_mentions: { parse: [] } });
      if (!r.ok) return `Discord: not posted (Discord answered ${r.status}).`;
    } catch {
      return 'Discord: no answer, so it may not have posted. Check the channel before posting again.';
    }
    // the message is out: the logs follow whatever happens to the bookkeeping
    const chat = chatLines.length ? await postLog(hook, chatHead, chatLines, { one: 'chat message', many: 'chat messages', name: `chat-${iso}.txt`, max: 10 }) : 'no chat that day';
    const rolls = rollLines.length ? await postLog(hook, rollHead, rollLines, { one: 'roll', many: 'rolls', name: `rolls-${iso}.txt`, max: 4 }) : 'no rolls that day';
    await saveDay(iso, d => { d.end = { ...(d.end || {}), posted: Date.now() }; }, 'Posted the day end to Discord').catch(err => console.error('discord bookkeeping', err));
    return `Posted the day-end message to Discord: ${chat}; ${rolls}.`;
  }

  /** One webhook call. Waits and tries again (up to 3 times) when Discord says it's being sent too much. */
  async function sendDiscord(url, body) {
    const opts = () => body instanceof FormData ? { method: 'POST', body }
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
    for (let i = 0; ; i++) {
      const r = await fetch(url, opts());
      if (r.status !== 429 || i >= 3) return r;
      const wait = Number((await r.json().catch(() => ({}))).retry_after) || Number(r.headers.get('Retry-After')) || 1;
      await new Promise(res => setTimeout(res, Math.min(10, Math.max(0.5, wait)) * 1000 + 100));
    }
  }

  /** Posts a log (chat or rolls) under its header. Returns how it went, for the result line. */
  async function postLog(url, head, lines, { one, many, name, max }) {
    const count = `${lines.length} ${lines.length === 1 ? one : many}`;
    try {
      const chunks = D.chunkLines(head, lines);
      if (chunks.length <= max) {
        for (const c of chunks) {
          const r = await sendDiscord(url, { content: c, allowed_mentions: { parse: [] } });
          if (!r.ok) return `the ${one} log stopped part-way (Discord answered ${r.status})`;
        }
        return count;
      }
      const fd = new FormData();
      fd.append('payload_json', JSON.stringify({ content: `${head}: too long for messages, so the full log is attached.`, allowed_mentions: { parse: [] } }));
      fd.append('files[0]', new Blob([lines.join('\n').replace(/\*\*|~~|`|\\/g, '')], { type: 'text/plain' }), name);
      const r = await sendDiscord(url, fd);
      return r.ok ? `${count} attached as a file` : `not the ${one} log (Discord answered ${r.status})`;
    } catch {
      return `the ${one} log may not have posted (check the channel)`;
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
    const lkDone = d.end.lk?.synced || (d.end.lk?.eventIds || []).length;
    const ok = await confirmBox('Undo the day end', `Move the calendar back to ${D.longDate(iso)} and undo the night's rest and rations? Rolls stay in the roll log${d.end.swarm !== null && d.end.swarm !== undefined ? ', including the swarm roll' : ''}.${d.end.restocked?.length ? ' The Sunday night restock is taken back, except at marts bought from since.' : ''}${lkDone ? ' In LegendKeeper, Today moves back and the day\'s events are removed.' : ''}${d.end.posted ? ' The Discord message stays posted: delete it there if it should go.' : ''}`, { yes: 'Undo it' });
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
    // take back the restock, except at marts someone has bought from since
    const kept = [];
    for (const { coll, id } of d.end.restocked || []) {
      const st = camp.get(coll, id);
      if (!st) continue;
      if (M.untouched(st)) await camp.del(coll, id); else kept.push(st.town);
    }
    const lkBack = await unsyncLK(d);
    const { end, ended, endedBy, endedAt, ...rest } = d;
    await camp.put('days', { ...rest, undoneEnds: [...(d.undoneEnds || []), { by: me, at: Date.now() }] }, `Undid the end of ${D.shortDate(iso)}`);
    await camp.put('meta', { id: 'calendar', current: iso }, `Calendar: ${D.shortDate(iso)}`);
    if (camp.isOwner) await camp.backend.updateCampaign(camp.id, { config: { ...cfg(), calendar: { ...(cfg().calendar || {}), current: iso } } }).catch(() => {});
    selectDay(iso);   // the address follows, so a reload stays on this day
    toast([`Back to ${D.shortDate(iso)}.`, changed.length ? `Changed since the night, and put back anyway: ${changed.join(', ')}.` : '',
      skipped.length ? `Only their player or the owner can undo: ${skipped.join(', ')}.` : '',
      kept.length ? `Bought from since, so this week's stock stays: ${kept.join(', ')}.` : '', lkBack].filter(Boolean).join(' '), { error: lkBack.includes("wasn't") });
  }

  // ---------------------------------------------------------------- daily recap (feature 22)
  async function recapDialog(iso) {
    await loadDay(iso);
    const saved = RC.recapNote(camp, iso);
    const fresh = RC.buildRecap(camp, iso, { weatherLine: T.weatherLine });
    // battles never finished are left out of the recap; say so, so they can be closed
    const open = camp.all('battles').filter(b => b.gameDate === iso && b.status !== 'done');
    const names = [...open.reduce((mp, b) => mp.set(b.title || 'A battle', (mp.get(b.title || 'A battle') || 0) + 1), new Map())].map(([n, k]) => `${n}${k > 1 ? ` ×${k}` : ''}`);
    const m = modal(RC.recapTitle(iso), `<form class="form recap-form">
      <p class="small muted">Edit, then save as the day's note. Every member can read it.</p>
      ${saved ? `<p class="small">A recap is already saved: <a href="#notes/${esc(saved.id)}">open it</a>. Saving replaces its text.</p>` : ''}
      ${open.length ? `<p class="small warn-text">Left out: ${open.length} unfinished battle${open.length > 1 ? 's' : ''} (${names.map(esc).join(', ')}). <a href="#battles">Finish or delete them</a></p>` : ''}
      <div class="recap-preview md">${mdBlock(saved ? saved.body : fresh)}</div>
      <textarea name="body" rows="16" hidden>${esc(saved ? saved.body : fresh)}</textarea>
      <div class="row wrap end"><button type="button" class="edit-recap">Edit</button>${saved ? '<button type="button" class="rebuild">Build it again from the day</button>' : ''}<span class="spacer"></span>
        <button type="button" class="cancel">Cancel</button><button class="primary">${saved ? 'Save' : 'Save as the day\'s note'}</button></div></form>`);
    const f = m.el.querySelector('form');
    const preview = f.querySelector('.recap-preview');
    m.el.querySelector('.cancel').onclick = m.close;
    // a rendered preview first; Edit swaps it for the text, and Preview swaps back
    f.querySelector('.edit-recap').onclick = e => {
      const editing = f.body.hidden;
      f.body.hidden = !editing; preview.hidden = editing;
      if (!editing) preview.innerHTML = mdBlock(f.body.value);
      e.currentTarget.textContent = editing ? 'Preview' : 'Edit';
    };
    m.el.querySelector('.rebuild')?.addEventListener('click', () => { f.body.value = fresh; preview.innerHTML = mdBlock(fresh); });
    f.onsubmit = async e => {
      e.preventDefault();
      const cur = RC.recapNote(camp, iso);
      // a shared note carries `owner` (firestore.rules): only they or the campaign owner may change it
      const owner = cur ? cur.owner || cur.by || me : me;
      if (!camp.isOwner && owner !== me) { toast(`This recap was saved by ${owner}: only they or the campaign owner can change it.`, { error: true }); return; }
      const note = cur ? { ...cur, owner, body: f.body.value } : { id: newId(), title: RC.recapTitle(iso), body: f.body.value, tags: [RC.RECAP_TAG], day: iso, links: [], by: me, owner, at: Date.now() };
      await camp.put('notes', note, `${cur ? 'Changed' : 'Saved'} the recap for ${D.shortDate(iso)}`);
      m.close();
      toast('Recap saved as the day\'s note.');
    };
  }

  function setDateDialog() {
    // the LegendKeeper key is set on the campaign's Sync tab; here it's only used if this device has it
    const lk = lkOn() && camp.isOwner && !!lkKey();
    const m = modal('Set the in-game date', `<form class="form"><label>Date <input type="date" name="d" value="${esc(today())}" required></label>
      <p class="muted small">Moves the date only. No rest, rations or timed events.</p>
      ${lk ? '<p class="small muted lk-check"></p><label class="check"><input type="checkbox" name="movelk"> Also move Today in LegendKeeper</label>' : ''}
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Set</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    if (lk) lkDateCheck(f.querySelector('.lk-check'), iso => { f.d.value = iso; f.movelk.checked = false; });
    f.onsubmit = async e => {
      e.preventDefault();
      const iso = f.d.value;
      m.close();
      await setDate(iso);
      if (lk && f.movelk.checked) {
        try {
          if (!lkKey()) throw new Error('no API key on this device');
          const c = await LK.connect(lkKey(), cfg().sync.legendkeeper);
          await LK.moveToday(c, iso);
          toast(`Set to ${D.shortDate(iso)}, and Today moved in LegendKeeper.`);
        } catch (err) { toast(`Set to ${D.shortDate(iso)}, but LegendKeeper wasn't moved: ${err.message || err}`, { error: true }); }
      }
    };
  }
  async function setDate(iso) {
    if (!iso) return;
    await camp.put('meta', { id: 'calendar', current: iso }, `Calendar set to ${D.shortDate(iso)}`);
    if (camp.isOwner) await camp.backend.updateCampaign(camp.id, { config: { ...cfg(), calendar: { ...(cfg().calendar || {}), current: iso } } }).catch(() => {});
    selectDay(iso);   // the address follows, so a reload stays on this day
  }

  // ---------------------------------------------------------------- events
  // picks a day and puts it in the address (only while this screen is the one shown: ending a day
  // can finish after the person has moved to another screen)
  const selectDay = iso => {
    state.sel = iso; state.month = iso.slice(0, 7);
    if (location.hash.startsWith('#calendar')) history.replaceState(null, '', `#calendar/${iso}`);
    draw();
  };
  root.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    try {
      if (b.matches('.cal-cell[data-day], .soon-day')) selectDay(b.dataset.day);
      else if (b.matches('.prev-month, .next-month')) {
        const [y, m] = state.month.split('-').map(Number);
        const d = new Date(Date.UTC(y, m - 1 + (b.matches('.prev-month') ? -1 : 1), 1));
        state.month = D.isoOf(d).slice(0, 7); draw();
      } else if (b.matches('.to-today')) selectDay(today());
      else if (b.matches('.end-day')) { await dexReady; endDialog(); }
      else if (b.matches('.roll-weather')) await W.rollDayWeather(camp, today());
      else if (b.matches('.set-date')) setDateDialog();
      else if (b.matches('.recap')) recapDialog(state.sel || today());
      else if (b.matches('.undo-end')) await undoEnd(b.dataset.d);
      else if (b.matches('.lk-sync')) await lkSyncNow();
      else if (b.matches('.apply-rest')) await applyPendingRest(b.dataset.d, b.dataset.t);
      else if (b.matches('.spend')) spendDialog(camp.get('trainers', b.dataset.t));
      else if (b.matches('.battle-exp')) battleDialog(camp.get('trainers', b.dataset.t));
      else if (b.matches('.remove-act')) {
        const a = camp.get('activities', b.dataset.id);
        if (a && await confirmBox('Remove', 'Remove this and take back the EXP, Companion Points and funds it gave?', { yes: 'Remove', danger: true })) await removeActivity(a);
      } else if (b.matches('.remove-event')) await saveDay(state.sel, d => d.events.splice(+b.dataset.i, 1), 'Removed an event', dayColl(b));
      else if (b.matches('.remove-planned')) await saveDay(state.sel, d => d.planned.splice(+b.dataset.i, 1), 'Removed a planned event', dayColl(b));
      else if (b.matches('.planned-done')) await saveDay(state.sel, d => {
        const [ev] = d.planned.splice(+b.dataset.i, 1);
        if (ev) d.events = [...(d.events || []), { text: ev.text, by: ev.by }];
      }, 'A planned event happened', dayColl(b));
      else if (b.matches('.reveal-event')) await revealOne(state.sel, 'events', +b.dataset.i);
      else if (b.matches('.reveal-planned')) await revealOne(state.sel, 'planned', +b.dataset.i);
    } catch (err) { reportError(err); }
  });
  root.addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    document.activeElement?.blur();
    try {
      if (f.matches('.add-event')) {
        const text = f.text.value.trim(); if (!text) return;
        const iso = state.sel || today();
        const coll = camp.isOwner && f.secret?.checked ? 'gm_days' : 'days';
        const gm = coll === 'gm_days' ? ' (GM)' : '';
        if (iso > today() || f.plan?.checked) await saveDay(iso, d => { d.planned = [...(d.planned || []), { text, by: me }]; }, `Planned for ${D.shortDate(iso)}${gm}: ${text}`, coll);
        else await saveDay(iso, d => { d.events = [...(d.events || []), { text, by: me }]; }, `Event${gm}: ${text}`, coll);
      } else if (f.matches('.set-date-form')) await setDate(f.d.value);
    } catch (err) { reportError(err); }
  });

  draw();
  const watched = new Set(['days', 'gm_days', 'activities', 'meta', 'trainers', 'pokemon', 'ledger', 'rolls', 'notes', 'campaigns', 'journeys', 'biomes']);
  return { update: coll => { if (watched.has(coll) || coll.startsWith('private_')) draw(); } };
}
