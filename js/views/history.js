// Activity history and undo (feature 39). Every change made through the store is listed here.
// Players can undo their own changes; the owner can undo anyone's. An undo is itself a new entry.
// Only the newest HISTORY_LIMIT changes are loaded (store.js); "Load older" fetches more. The
// owner's clear-out deletes changes older than HISTORY_KEEP_DAYS real days and rolls bag entries
// older than LEDGER_KEEP_DAYS into opening balances.
import { esc, when, toast, confirmBox } from '../ui.js';
import { describe, HISTORY_KEEP_DAYS, LEDGER_KEEP_DAYS } from '../store.js';
import * as D from '../days.js';

// What each filter chip covers. A change goes in the first kind whose test matches its collection.
const KINDS = [
  ['pokemon', 'Pokemon', c => /^(pokemon|eggs|breeding)$/.test(c)],
  ['bag', 'Bag and money', c => /^(ledger|marts|stock|gm_stock|trades)$/.test(c)],
  ['battle', 'Battles', c => /^(battles|gm_battles|encounters|gm_encounters|contests)$/.test(c)],
  ['calendar', 'Calendar', c => /^(days|gm_days|activities)$/.test(c)],
  ['travel', 'Travel', c => /^(journeys|gm_travel)$/.test(c)],
  ['notes', 'Notes', c => /^(notes|private_)/.test(c)],
  ['trainer', 'Trainers', c => c === 'trainers'],
  ['world', 'World', () => true],
];
const kindOf = e => KINDS.find(k => k[2](e.coll))[0];
/** A collection as a plain place in the app ("Calendar", "Region"), never its internal name. */
const AREAS = { days: 'Calendar', gm_days: 'Calendar', activities: 'Calendar', journeys: 'Travel', gm_travel: 'Travel', meta: 'Campaign',
  locations: 'Region', gm_locations: 'Region', regions: 'Region', biomes: 'Region', gm_notes: 'GM notes', npcs: 'NPCs', gm_npcs: 'NPCs',
  rumors: 'Rumors', gm_rumors: 'Rumors', threads: 'Story', gm_threads: 'Story', countdowns: 'Story', gm_countdowns: 'Story',
  notes: 'Notes', pokemon: 'Pokemon', trainers: 'Trainers', ledger: 'Bag', marts: 'Shopping', stock: 'Shopping', gm_stock: 'Shopping',
  trades: 'Trades', battles: 'Battles', encounters: 'Encounters', contests: 'Contests', eggs: 'Breeding', breeding: 'Breeding',
  swarms: 'Wild', gm_lists: 'Wild', rules: 'Rules', handouts: 'Handouts' };
const areaOf = c => (c.startsWith('private_') ? 'Private note' : AREAS[c] || c.replace(/^gm_/, '').replace(/^./, x => x.toUpperCase()));
/** Changes saved by one person this close together came from one action (one button). */
const SAME_ACTION_MS = 3000;

export function mount(root, ctx) {
  const camp = ctx.campaign;
  const me = camp.me.email;
  const state = { who: 'all', kind: 'all', day: '', undos: false };

  // filter chips, then one row per action, under a heading per real day
  root.innerHTML = `<section class="scr hist">
      <div class="hist-filters">
        <span class="chips who-chips"></span><span class="hist-sep who-sep"></span><span class="chips kind-chips"></span>
        <span class="spacer"></span>
        <span class="day-pick hist-day"><button class="chip lcd-chip pick-day">📅 <span class="day-text">In-game day</span></button><button class="icon clear-day" hidden aria-label="Any day">×</button>
          <input type="date" class="day day-input" aria-label="In-game day" title="Only changes made on this in-game day" tabindex="-1"></span>
        <label class="check small"><input type="checkbox" class="show-undos"> Show undos</label>
      </div>
      <ol class="plain entries"></ol>
      <div class="row wrap hist-more"></div>
      <p class="small muted">Players can undo their own changes; the owner can undo anyone's. An undo is a new entry, so nothing is lost. Rolls are in the roll log and can't be undone. Battles and contests aren't recorded step by step: what they change on sheets (Health, EXP, items used) is.</p>
    </section>`;
  const $ = s => root.querySelector(s);
  const short = email => (email === camp.record.ownerEmail ? 'GM' : String(email || '').split('@')[0]);

  function options() {
    const all = camp.historyEntries();
    const authors = new Set(all.map(e => e.by));
    const chip = (cls, k, l) => `<button class="chip ${cls} ${state[cls === 'who-c' ? 'who' : 'kind'] === k ? 'on' : ''}" data-k="${esc(k)}">${esc(l)}</button>`;
    // Everyone / Mine only says something once more than one person has made changes
    const who = authors.size > 1 || state.who !== 'all';
    $('.who-chips').innerHTML = who ? chip('who-c', 'all', 'Everyone') + chip('who-c', me, 'Mine') : '';
    $('.who-sep').hidden = !who;
    const used = new Set(all.map(kindOf));
    $('.kind-chips').innerHTML = chip('kind-c', 'all', 'Everything') + KINDS.filter(k => used.has(k[0]) || state.kind === k[0]).map(k => chip('kind-c', k[0], k[1])).join('');
  }

  const clock = at => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  /** The heading for a real day: Today, Yesterday, or "Thu 31 Dec". */
  const dayHead = at => {
    const d = new Date(at), n = new Date();
    const y = new Date(n); y.setDate(n.getDate() - 1);
    return d.toDateString() === n.toDateString() ? 'Today' : d.toDateString() === y.toDateString() ? 'Yesterday'
      : d.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', ...(d.getFullYear() === n.getFullYear() ? {} : { year: 'numeric' }) });
  };

  /** Runs of changes by one person close together, as one action each (newest first). */
  function actions(list) {
    const out = [];
    for (const e of list) {
      const last = out[out.length - 1], prev = last?.entries[last.entries.length - 1];
      if (prev && prev.by === e.by && !!prev.undoOf === !!e.undoOf && prev.at - e.at <= SAME_ACTION_MS) last.entries.push(e);
      else out.push({ entries: [e] });
    }
    return out;
  }

  const state2 = { loading: false, pruning: false };
  const olderColls = () => ['history', ...(camp.isOwner ? ['gm_history'] : [])].filter(c => camp.hasOlder(c));
  function more() {
    $('.hist-more').innerHTML = (olderColls().length ? `<button class="small-key load-older" ${state2.loading ? 'disabled' : ''}>${state2.loading ? 'Loading…' : 'Load older changes'}</button>` : '')
      + '<span class="spacer"></span>'
      + (camp.isOwner ? `<button class="small-key danger prune" ${state2.pruning ? 'disabled' : ''} title="Deletes changes from more than ${HISTORY_KEEP_DAYS} days ago, and adds up each bag's entries from more than ${LEDGER_KEEP_DAYS} days ago into one opening balance.">${state2.pruning ? 'Clearing…' : 'Clear out old history and bag entries'}</button>` : '');
  }

  let shown = [];   // the actions on screen, for Undo
  function render() {
    options();
    more();
    const entries = camp.historyEntries();
    const undone = new Set(entries.filter(e => e.undoOf).map(e => e.undoOf));
    const list = entries
      .filter(e => (state.who === 'all' || e.by === state.who) && (state.kind === 'all' || kindOf(e) === state.kind)
        && (state.undos || !e.undoOf) && (!state.day || e.gameDate === state.day))
      .slice(0, 300);
    shown = actions(list);
    const html = [];
    let head = '';
    const many = new Set(entries.map(e => e.by)).size > 1;
    shown.forEach((g, gi) => {
      const es = g.entries, first = es[es.length - 1];   // the first change of the action names it
      const h = dayHead(first.at);
      if (h !== head) { head = h; html.push(`<li class="hist-day-head lbl">${esc(h)}</li>`); }
      const isUndone = es.every(e => undone.has(e.id));
      const gm = es.every(e => e.coll.startsWith('gm_'));
      const areas = [...new Set(es.map(e => areaOf(e.coll)))].join(', ');
      const day = first.gameDate ? ` · ${esc(D.shortDate(first.gameDate))}` : '';
      const canUndo = !isUndone && es.every(e => camp.canUndo(e) || undone.has(e.id));
      const detail = es.length > 1
        ? `<ul class="plain hist-parts small">${[...es].reverse().map(e => `<li><span class="${undone.has(e.id) ? 'struck' : ''}">${esc(e.label || describe(e))}</span> <span class="muted">· ${esc(areaOf(e.coll))}</span>${e.coll.startsWith('gm_') && !gm ? ' <span class="gm-tag">GM only</span>' : ''}${changes(e)}</li>`).join('')}</ul>`
        : changes(first);
      const row = `<span class="small muted hist-time" title="${esc(when(first.at))}">${esc(clock(first.at))}</span>
          <span class="hist-what"><span class="hist-label">${esc(first.label || describe(first))}</span>${gm ? ' <span class="gm-tag">GM only</span>' : ''}${first.coll.startsWith('private_') ? ' <span class="st-pill">Private</span>' : ''}
            <span class="small muted hist-where">${esc(areas)}${day}${es.length > 1 ? ` · ${es.length} changes` : ''}</span></span>
          ${many ? `<strong class="small hist-who" title="${esc(first.by)}">${esc(short(first.by))}</strong>` : ''}
          <span class="r">${canUndo ? `<button class="key small-key undo" data-g="${gi}">Undo</button>` : `<span class="small muted">${isUndone ? 'Undone' : first.undoOf ? 'An undo' : ''}</span>`}</span>`;
      html.push(`<li class="entry ${isUndone ? 'undone' : ''} ${first.undoOf ? 'is-undo' : ''}">${detail
        ? `<details><summary class="hist-row">${row}</summary><div class="hist-detail">${detail}</div></details>`
        : `<div class="hist-row">${row}</div>`}</li>`);
    });
    $('.entries').innerHTML = html.join('') || '<li class="muted">No changes match.</li>';
  }

  function changes(e) {
    const b = e.before || {}, a = e.after || {};
    const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])].filter(k => !['id', 'updated'].includes(k));
    const diff = keys.filter(k => JSON.stringify(b[k]) !== JSON.stringify(a[k])).slice(0, 6);
    if (!diff.length) return '';
    const show = v => v === undefined ? '—' : esc(typeof v === 'object' ? JSON.stringify(v).slice(0, 80) : String(v).slice(0, 80));
    return `<ul class="plain diff small">${diff.map(k => `<li><span class="k">${esc(k)}</span> ${show(b[k])} → ${show(a[k])}</li>`).join('')}</ul>`;
  }

  root.addEventListener('click', async ev => {
    if (ev.target.closest('.load-older')) {
      state2.loading = true; more();
      try { for (const c of olderColls()) await camp.loadOlder(c); }
      catch (err) { console.error(err); toast(`Couldn't load older changes: ${err.message || err}`, { error: true }); }
      state2.loading = false; render();
      return;
    }
    if (ev.target.closest('.prune')) {
      const ok = await confirmBox('Clear out old history and bag entries',
        `For everyone: changes in the history saved more than ${HISTORY_KEEP_DAYS} days ago (real days, not in-game days) are deleted, players' private-note changes included, and each bag's entries from more than ${LEDGER_KEEP_DAYS} days ago are added up into one opening balance. What's in each bag and how much money everyone has stay exactly the same, but those old changes and bag entries can no longer be undone one by one. It can't be taken back, so download a backup first (Campaigns screen) if you might want them.`,
        { yes: 'Clear them out', danger: true });
      if (!ok) return;
      state2.pruning = true; more();
      try {
        const n = await camp.pruneHistory(HISTORY_KEEP_DAYS, done => { const b = $('.prune'); if (b) b.textContent = `Clearing… ${done}`; });
        const m = await camp.rollUpLedger(LEDGER_KEEP_DAYS);
        toast(n || m ? `Cleared ${n} old change${n === 1 ? '' : 's'} and rolled up ${m} bag entr${m === 1 ? 'y' : 'ies'}.` : 'Nothing old to clear out.');
      } catch (err) { console.error(err); toast(`Stopped part-way: ${err.message || err}. Run it again to finish.`, { error: true }); }
      state2.pruning = false; render();
      return;
    }
    const b = ev.target.closest('.undo');
    if (!b) return;
    ev.preventDefault();   // inside a row's summary: don't open it
    // one action is undone as a whole, newest change first, so each one finds what it left
    const g = shown[+b.dataset.g];
    if (!g) return;
    const undone = new Set(camp.historyEntries().filter(e => e.undoOf).map(e => e.undoOf));
    let force = false, did = 0;
    try {
      for (const entry of g.entries.filter(e => !undone.has(e.id))) {
        let res = await camp.undo(entry, { force });
        if (res === 'conflict') {
          const ok = await confirmBox('Changed since', `${g.entries.length > 1 ? 'Part of this' : 'This'} was changed again afterwards. Undoing it will overwrite the newer change too. Go ahead?`, { yes: 'Undo anyway', danger: true });
          if (!ok) break;
          force = true;
          res = await camp.undo(entry, { force });
        }
        if (res === 'done') did++;
      }
      toast(did ? 'Undone.' : 'Nothing to undo: it is already as it was before.');
    } catch (err) { toast(err.message, { error: true }); }
  });
  root.addEventListener('click', ev => {
    const b = ev.target.closest('.who-c, .kind-c');
    if (!b) return;
    state[b.classList.contains('who-c') ? 'who' : 'kind'] = b.dataset.k; render();
  });
  $('.show-undos').addEventListener('change', e => { state.undos = e.target.checked; render(); });
  // the in-game day: a chip that opens the date picker, with × to show every day again
  const dayInput = $('.day');
  $('.pick-day').addEventListener('click', () => { try { dayInput.showPicker(); } catch { dayInput.classList.add('shown'); dayInput.focus(); } });
  const setDay = v => {
    state.day = v; dayInput.value = v; dayInput.classList.remove('shown');
    $('.day-text').textContent = v ? D.shortDate(v) : 'In-game day';
    $('.clear-day').hidden = !v;
    render();
  };
  dayInput.addEventListener('change', e => setDay(e.target.value));
  $('.clear-day').addEventListener('click', () => setDay(''));

  render();
  return { update: coll => { if (coll === 'history' || coll === 'gm_history' || coll.startsWith('private_')) render(); } };
}
