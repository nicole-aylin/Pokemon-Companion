// Travel and weather (features 17 and 38): where the party is, today's weather, and journeys.
//
// #travel   this screen (reached from the Calendar and from a place's sheet on the Region screen)
//
// A journey follows routes, railways and ferry lanes from one place to another, by the quickest
// way the Region screen knows. Setting out rolls the pace (d6). Each in-game day on the road is
// one "Travel today": the day's weather (for the leg the party is on), a travel event (d20), and
// on a road an encounter check and a rumor check. Obstacle weather (Rules/08) brings the hourly
// road checks for each trainer. The day goes on the Calendar as an event, and each party trainer's
// Spend the day… there starts on Travel, where their player picks which Pokemon get the EXP (up to
// the Training Limit). One travel day per in-game day: End the day on the Calendar to travel on.
//
// Who can do what: this screen is the GM's (the campaign owner's) alone; players see the weather and
// the day's travel on the Calendar. Only the GM travels a day, because the travel event, the encounter check and the
// rumor check are the GM's alone: they're saved in gm_travel, which players can't read, and they
// stay out of the shared roll log. The shared journey keeps only the weather and the progress.
// A hidden route is "a hidden route" in the shared journey and the roll log.
import { esc, modal, confirmBox, toast, reportError, holdWhileTyping } from '../ui.js';
import { newId } from '../backend.js';
import { roll } from '../dice.js';
import { findPlace, KINDS } from '../region.js';
import { rulesLink } from '../rules.js';
import * as D from '../days.js';
import * as T from '../travel.js';
import * as W from '../weather.js';
import * as C from '../characters.js';
import { MOVE_BONUS } from '../combat.js';
import { settingsOf as encSettings } from '../encounters.js';
import * as HF from './hexflower.js';
import * as M from '../marts.js';

const NODE_KINDS = new Set(['city', 'town', 'poi', 'daycare', 'hideout']);
/** The GM-only record of one travel day: its event, encounter check and rumor check. */
const gmId = (jid, iso) => `${jid}_${iso}`;
/** A Pokemon's movement speed (Rules/03): its Speed die's Movement Bonus + Rank. */
const moveSpeed = p => (MOVE_BONUS[C.dieMax(C.pokemonDice(p).spe)] || 0) + (+p.rank || 1);

export function mount(root, ctx) {
  const camp = ctx.campaign;
  const me = camp.me.email;
  const owner = camp.isOwner;
  const today = () => camp.today();
  const state = { from: '', to: '', rail: true, ferry: true, mountId: '', party: null };

  // ---------------------------------------------------------------- campaign data
  const S = () => T.settingsOf(camp);
  const trainers = () => camp.trainersMineFirst();
  const canEdit = rec => camp.canEdit(rec);
  const shared = () => camp.all('locations');
  const hidden = () => (owner ? camp.all('gm_locations') : []);
  const allPlaces = () => [...shared(), ...hidden()];
  const hiddenIds = () => new Set(hidden().map(p => p.id));
  const nodes = () => allPlaces().filter(p => NODE_KINDS.has(p.kind)).sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? '')));
  /** A place's name for this person: the owner sees hidden names, players see what's shared. */
  const nameFor = (id, fallback = '') => findPlace(camp, id)?.name || fallback || '(unknown place)';
  const legName = l => (l.hidden && owner ? `${nameFor(l.id, l.name)} 🔒` : l.name);
  const journeys = () => camp.all('journeys').sort((a, b) => (b.at || 0) - (a.at || 0));
  const active = () => W.activeJourney(camp);
  /** The journey to show: the one under way, else one that travelled today (so today's result stays up). */
  const current = () => active() || journeys().find(j => j.days.some(x => x.date === today())) || null;
  const partyIds = () => state.party || new Set(trainers().map(t => t.id));
  const pokemonOf = tid => camp.all('pokemon').filter(p => p.trainerId === tid).sort((a, b) => (a.place === 'box') - (b.place === 'box') || (a.order ?? 0) - (b.order ?? 0));
  const pkName = p => p.nickname || p.species || 'Pokemon';
  /** The Pokemon the party could ride: team Pokemon of the party's trainers, fastest first. */
  const mounts = () => [...partyIds()].flatMap(tid => pokemonOf(tid).filter(p => p.place !== 'box').map(p => ({ p, t: camp.get('trainers', tid), speed: moveSpeed(p) })))
    .filter(x => x.t && x.speed > 0).sort((a, b) => b.speed - a.speed);
  const mountSpeed = () => { const p = state.mountId && camp.get('pokemon', state.mountId); return p ? moveSpeed(p) : 0; };
  /** A day's GM-only part (gm_travel), or the old shared one from before it moved there. Owner only. */
  const secretOf = (j, x) => (owner ? camp.get('gm_travel', gmId(j.id, x.date)) || (x.event ? x : null) : null);

  /** Plain table dice through d(sides), logged as one roll. Returns fn's result. */
  async function logged(why, fn, extra = {}) {
    const rolls = [];
    const d = sides => { const r = roll(`d${sides}`); rolls.push(r); return r.total; };
    const out = fn(d);
    if (rolls.length) {
      await camp.addRoll({ expr: rolls.map(r => `d${r.terms[0].sides || ''}`).join(', '), result: { terms: rolls.map(r => r.terms[0]), total: rolls[rolls.length - 1].total },
        why: typeof why === 'function' ? why(out) : why, travel: true, ...extra });
    }
    return out;
  }
  /** The same dice, but kept out of the shared roll log: the line goes in `lines`, for the GM's record. */
  function secret(lines, why, fn) {
    const d = sides => roll(`d${sides}`).total;
    const out = fn(d);
    lines.push(why(out));
    return out;
  }

  const held = holdWhileTyping(root, () => draw(), { fields: 'input:not([type=checkbox]):not([type=radio]), textarea', catchUp: false });
  // ---------------------------------------------------------------- drawing
  function draw() {
    if (held()) return;
    const j = active();
    const cur = current();
    root.innerHTML = `<div class="travel-dash">
      <section class="scr tv-journey">${cur ? journeyHtml(cur) : planHtml()}</section>
      <section class="scr tv-today">${todayHtml(j, cur)}</section>
    </div>`;
    if (!j) preview();
  }

  /** The right-hand panel: where the party is, today's weather, and today on the road. */
  function todayHtml(j, cur) {
    const iso = today();
    const head = `<div class="lbl">Today · ${esc(D.shortDate(iso))} · ${esc(D.season(iso, W.hemisphere(camp)))}</div>${whereHtml(j)}`;
    const wx = weatherHtml();
    if (!cur) return `${head}${wx}<span class="spacer-v"></span>${pastHtml()}`;
    const di = cur.days.findIndex(x => x.date === iso);
    if (di >= 0) return `${head}${wx}${dayResultHtml(cur, di)}`;
    if (cur.status !== 'travelling') return `${head}${wx}<p class="small">${cur.status === 'arrived' ? `Arrived at <strong>${esc(cur.toName)}</strong>.` : 'The journey was stopped.'}</p><span class="spacer-v"></span>${pastHtml()}`;
    return `${head}${wx}<span class="spacer-v"></span>
      ${owner ? '<button class="primary big-end travel-today">Travel today</button>' : ''}
      <div class="small muted center">One travel day per in-game day.</div>`;
  }

  /** One line: where the party is, with a way to change it when it isn't on the road. */
  function whereHtml(j) {
    if (j) return `<div class="small">On the road: <strong>${esc(legName(j.legs[T.legAt(j.legs, j.done)]))}</strong></div>`;
    const here = W.partyPlaceId(camp);
    return `<div class="small">${here ? `The party is at <strong>${esc(nameFor(here))}</strong>` : 'Where the party is isn\'t set'} · <button class="link change-where">${here ? 'change' : 'set it'}</button></div>`;
  }
  function whereDialog() {
    const here = W.partyPlaceId(camp);
    const m = modal('Where the party is', `<form class="form"><label>Place <select name="place">
      <option value="">Not set</option>${placeOptions(here, allPlaces().filter(p => p.kind !== 'rail' && p.kind !== 'ferry'))}</select></label>
      <p class="muted small">The weather is rolled for this place's biome, and journeys start here.</p>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Set</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    f.onsubmit = async e => {
      e.preventDefault();
      m.close();
      await camp.put('meta', { id: 'party', placeId: f.place.value }, f.place.value ? `The party is at ${W.publicName(camp, f.place.value)}` : 'Where the party is: not set');
      await stockMart();
      state.from = '';
    };
  }
  function placeOptions(sel, list) {
    const groups = new Map();
    for (const p of [...list].sort((a, b) => (a.number ?? 999) - (b.number ?? 999) || String(a.name ?? '').localeCompare(String(b.name ?? '')))) {
      const g = KINDS[p.kind]?.group || 'places';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(p);
    }
    const label = { towns: 'Towns', places: 'Places', routes: 'Routes', travel: 'Rail and ferries' };
    return [...groups].map(([g, ps]) => `<optgroup label="${esc(label[g] || g)}">${ps.map(p => `<option value="${esc(p.id)}" ${p.id === sel ? 'selected' : ''}>${esc(p.name)}${hiddenIds().has(p.id) ? ' 🔒' : ''}</option>`).join('')}</optgroup>`).join('');
  }

  /**
   * Today's weather, on the flower it was rolled on (so its hex is lit, even if the party has
   * moved to another climate since). With no weather yet, the flower for where the party is.
   */
  function weatherHtml() {
    const iso = today();
    const w = W.weatherOn(camp, iso);
    const at = W.partyPlaceId(camp);
    const cl = W.climateAt(camp, at);
    const info = w ? T.weatherOf(w.key) : null;
    const f = (w && W.flowerOfWeather(camp, w)) || W.flowerAt(camp, iso, { placeId: at });
    const lit = w?.flower && w.flower.key === f.key;
    const where = w?.placeName && w.placeId && w.placeId !== at ? ` · rolled at ${esc(w.placeName)}` : '';
    return `<div class="tv-wx">
      <div class="lcd flower-lcd">${HF.flowerSvg(f.cells, { current: lit ? w.flower.cell : null, from: lit ? w.flower.from : null })}</div>
      <div class="grow"><div class="lbl">Weather</div>
        <strong class="wx-today">${w ? esc(info.label || T.weatherLine(w)) : 'Not rolled'}</strong>
        <div class="small muted">${w ? `${w.roll ? `2d6 = ${w.roll}: ${esc(w.flower?.dir === 'stay' ? 'stayed' : w.flower?.dir || '')}` : 'set by hand'}${where}` : 'The first day starts from the centre hex.'}</div>
        <div class="small muted">${esc(T.climateName(f.climate))} · ${esc(f.season)}${f.biome ? ` · ${esc(f.biome.name)}'s own flower` : ''}${!w && cl.biome && !cl.set ? ` <span title="Guessed from the biome's habitats: set its climate on its sheet on the Region screen">(climate guessed)</span>` : ''}</div>
        <form class="weather-form wx-keys">
          <button class="${w ? 'key' : 'primary'}">${w ? 'Roll again' : 'Roll the weather'}</button>
          <button type="button" class="key set-weather">Set by hand…</button>
          ${w ? '<button type="button" class="link clear-weather">Clear</button>' : ''}</form></div></div>
      ${w && info.obstacle ? `<div class="egg-note small"><strong>${esc(T.OBSTACLES[info.obstacle].label)}.</strong> ${esc(T.OBSTACLES[info.obstacle].text)} The party covers less ground on the road.</div>` : ''}
      ${w && info.noSail ? '<div class="egg-note small">Ferries don\'t sail today.</div>' : ''}`;
  }

  // ---------------------------------------------------------------- planning a journey
  function planHtml() {
    const here = W.partyPlaceId(camp);
    const from = state.from || (nodes().some(p => p.id === here) ? here : '');
    state.from = from;
    const ids = partyIds();
    const rides = mounts();
    if (state.mountId && !rides.some(x => x.p.id === state.mountId)) state.mountId = '';
    return `<div class="lbl">Plan a journey</div><h1 class="g tv-title">Where to?</h1>
      <form class="form plan-form">
        <div class="two"><label>From <select name="from"><option value="">Pick a place…</option>${placeOptions(from, nodes())}</select></label>
          <label>To <select name="to"><option value="">Pick a place…</option>${placeOptions(state.to, nodes())}</select></label></div>
        <label>Travel by <select name="mount"><option value="">On foot (${T.travelSpeed(0)} miles a day)</option>
          ${rides.map(x => `<option value="${esc(x.p.id)}" ${x.p.id === state.mountId ? 'selected' : ''}>Riding ${esc(pkName(x.p))} (${esc(x.t.name)}): ${T.travelSpeed(x.speed)} miles a day</option>`).join('')}</select></label>
        <fieldset class="choices party"><legend>Party</legend><div class="row wrap">${trainers().map(t => `<label class="check"><input type="checkbox" class="party-t" value="${esc(t.id)}" ${ids.has(t.id) ? 'checked' : ''}> ${esc(t.name)}</label>`).join('') || '<span class="muted small">No trainers yet.</span>'}</div></fieldset>
        <details class="small" ${state.rail && state.ferry ? '' : 'open'}><summary>Route options</summary><div class="row wrap">
          <label class="check"><input type="checkbox" name="rail" ${state.rail ? 'checked' : ''}> Railways</label>
          <label class="check"><input type="checkbox" name="ferry" ${state.ferry ? 'checked' : ''}> Ferries</label></div></details>
        ${(() => { const hp = here ? findPlace(camp, here) : null; return hp?.route && !from ? `<p class="small muted">The party is on ${esc(hp.name)}: start from ${hp.route.ends.map(e => esc(nameFor(e))).join(' or ')}.</p>` : ''; })()}
        <div class="route-preview"></div>
        <button class="primary big-end set-out" disabled>Set out (roll the pace)</button>
      </form>
      <div class="small">${rulesLink('Travel Day', 'How long a journey takes')}</div>`;
  }

  /** The legs for the planned journey, or null. */
  function plannedLegs() {
    if (!state.from || !state.to || state.from === state.to) return null;
    const g = T.buildGraph(allPlaces(), { rail: state.rail, ferry: state.ferry, settings: S(), hiddenIds: hiddenIds() });
    return T.findPath(g, state.from, state.to);
  }
  function preview() {
    const el = root.querySelector('.route-preview');
    const btn = root.querySelector('.set-out');
    if (!el) return;
    if (!state.from || !state.to) { el.innerHTML = ''; btn.disabled = true; return; }
    if (state.from === state.to) { el.innerHTML = '<p class="small warn-text">That\'s where the party is already.</p>'; btn.disabled = true; return; }
    const legs = plannedLegs();
    if (!legs) {
      el.innerHTML = `<p class="small warn-text">No way from ${esc(nameFor(state.from))} to ${esc(nameFor(state.to))} by ${['road', state.rail && 'rail', state.ferry && 'ferry'].filter(Boolean).join(', ')}. On the Region screen, check that the routes have both their ends set.</p>`;
      btn.disabled = true; return;
    }
    const p = T.plan(legs, { speed: T.travelSpeed(mountSpeed()) });
    el.innerHTML = `<ol class="legs">${p.legs.map(l => `<li>${legLine(l)}</li>`).join('')}</ol>
      ${guessNote(p.legs)}
      <p class="small">About <strong>${esc(p.total)} day${p.total === 1 ? '' : 's'}</strong> before the pace roll.</p>`;
    btn.disabled = false;
  }
  function legLine(l) {
    const kind = { route: 'Road', rail: 'Rail', ferry: 'Ferry' }[l.kind];
    return `<strong>${esc(legName(l))}</strong> <span class="muted small">${kind}: ${esc(nameFor(l.from))} → ${esc(nameFor(l.to))} · ${fmtDays(l.scaled ?? l.days)}${l.hops > 1 ? `, ${l.hops} stops` : ''}</span>`;
  }
  /** One note for every leg with no travel time set, in place of a warning on each. */
  function guessNote(legs) {
    const n = legs.filter(l => l.guessed).length;
    if (!n) return '';
    const s = S();
    return `<p class="small muted">⚠ ${n === legs.length ? (n === 1 ? 'This leg has' : `All ${n} legs have`) : `${n} of the ${legs.length} legs have`} no travel time set, so each counts as ${s.routeDays} day (a railway hop ${s.railDays}, a ferry ${s.ferryDays}). Set them on the Region screen.</p>`;
  }
  const fmtDays = n => `${+(+n).toFixed(2)} day${+n === 1 ? '' : 's'}`;

  async function setOut() {
    const legs = plannedLegs();
    if (!legs) return;
    if (active()) { toast('There\'s already a journey under way.', { error: true }); return; }
    const pace = await logged(x => `Travel pace, ${nameFor(state.from)} → ${pubName(state.to)}: d6 ${x.roll} → ${x.label}`, d => T.paceFor(d(6), S()));
    const ms = mountSpeed();
    const speed = T.travelSpeed(ms);
    const p = T.plan(legs, { pace, speed });
    const hid = hiddenIds();
    const ride = state.mountId && camp.get('pokemon', state.mountId);
    const j = {
      id: newId(), fromId: state.from, toId: state.to, fromName: pubName(state.from), toName: pubName(state.to),
      legs: p.legs.map(l => ({ ...l, name: l.hidden ? (l.kind === 'route' ? 'a hidden route' : 'a hidden link') : l.name, hidden: !!l.hidden || hid.has(l.id) })),
      speed, mount: ms, mountName: ride ? pkName(ride) : '', pace, sum: p.sum, total: p.total, done: 0, days: [], party: [...partyIds()],
      status: 'travelling', by: me, at: Date.now(), started: today(),
    };
    await camp.put('journeys', j, `Journey: ${j.fromName} → ${j.toName}`);
    toast(`${pace.label}: about ${p.total} day${p.total === 1 ? '' : 's'} to ${j.toName}.`);
  }
  const pubName = id => (camp.get('locations', id)?.name) || 'a hidden place';

  // ---------------------------------------------------------------- the journey
  function journeyHtml(j) {
    const iso = today();
    const di = j.days.findIndex(x => x.date === iso);
    const there = j.status === 'arrived';
    const cur = there ? j.legs.length : T.legAt(j.legs, j.done);   // arrived: every leg done, and the party is at the end
    const pct = Math.min(100, Math.round(j.done / j.sum * 100));
    const status = j.status !== 'travelling';
    const dayN = j.days.length + (di >= 0 ? 0 : 1);
    const left = T.daysLeft(j);
    const stateOf = i => i < cur ? ['done', 'Done'] : i === cur ? ['now', j.status === 'travelling' ? 'Today' : 'Here'] : ['next', `≈ ${fmtDays(j.legs[i].scaled ?? j.legs[i].days)}`];
    const earlier = j.days.filter(x => x.date !== iso);
    return `<div class="lbl">Journey · day ${Math.max(dayN, 1)} of about ${esc(j.total)}${status ? ` · ${j.status}` : ''}</div>
      <h1 class="g tv-title">${esc(j.fromName)} → ${esc(j.toName)}</h1>
      <div class="small">Set out ${esc(D.shortDate(j.started))} · pace: ${esc(j.pace.label)}${j.mount ? ` · riding${j.mountName ? ` ${esc(j.mountName)}` : ''}, ${j.speed} miles a day` : ''}</div>
      <div class="journey-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><span style="width:${pct}%"></span></div>
      ${status ? '' : `<div class="small muted" title="${esc(fmtDays(j.done))} of ${esc(fmtDays(j.sum))} travelled">About ${left} day${left === 1 ? '' : 's'} left</div>`}
      <ol class="leg-line">${j.legs.map((l, i) => { const [k, label] = stateOf(i), kind = { route: 'Road', rail: 'Rail', ferry: 'Ferry' }[l.kind];
        return `<li class="${k}"><span class="leg-rail"><span class="leg-dot"></span><span class="leg-bar"></span></span>
          <span class="grow"><strong>${esc(legName(l))}</strong><span class="small muted">${kind}: ${esc(nameFor(l.from))} → ${esc(nameFor(l.to))}${l.hops > 1 ? `, ${l.hops} stops` : ''}</span></span>
          <span class="leg-state">${label}</span></li>`; }).join('')}
        <li class="end ${there ? 'done now' : ''}"><span class="leg-rail"><span class="leg-dot"></span></span><span class="grow"><strong>${esc(j.toName)}</strong></span>${there ? '<span class="leg-state">Here</span>' : ''}</li></ol>
      ${guessNote(j.legs)}
      <div class="small muted">Party: ${j.party.map(id => esc(camp.get('trainers', id)?.name || '?')).join(', ') || 'nobody'}</div>
      ${earlier.length ? `<details><summary class="small">Earlier days on this journey</summary><ol class="plain small">${earlier.map(x => `<li>${esc(D.shortDate(x.date))}: ${esc(dayText(j, x))}</li>`).join('')}</ol></details>` : ''}
      <span class="spacer-v"></span>
      <div class="row wrap">${j.status === 'travelling' ? '<button class="key stop-journey">Stop the journey</button>' : '<span class="small muted">Plan the next journey once the party moves on.</span>'}</div>`;
  }

  /** A day on the road in one line. The event, encounter and rumor are in it for the GM only. */
  function dayText(j, x) {
    const l = j.legs[x.leg];
    const s = secretOf(j, x);
    return [`${legName(l)}`, T.weatherOf(x.weather?.key).label, s?.event?.text, s?.encounter?.pass ? 'an encounter' : '', s?.rumor?.pass ? 'a rumor' : '', `+${fmtDays(x.progress)}`].filter(Boolean).join(' · ');
  }

  function dayResultHtml(j, di) {
    const x = j.days[di];
    const l = j.legs[x.leg];
    const info = T.weatherOf(x.weather?.key);
    const tiles = [];
    const tile = (lbl, body, sub = '', note = '') => `<div class="tile"><div class="lbl">${lbl}${note ? ` <span class="muted">${note}</span>` : ''}</div><strong>${body}</strong>${sub ? `<div class="small">${sub}</div>` : ''}</div>`;
    const warn = [l.kind === 'ferry' && info.noSail ? 'The ferry doesn\'t sail today.' : '', l.kind === 'route' && info.slows ? `Slow going in this weather (${fmtDays(S().slowed)}).` : ''].filter(Boolean);
    if (warn.length) tiles.push(`<div class="small warn-text">${warn.map(esc).join(' ')}</div>`);
    // the GM's part: the travel event, the encounter check and the rumor check
    const sec = secretOf(j, x);
    if (sec) {
      const tags = sec.event?.tags || [];
      const rl = x.road !== null && x.road !== undefined ? j.legs[x.road] : l;
      tiles.push('<div class="lbl gm-only">GM only</div>');
      if (sec.event) tiles.push(tile('Travel event', esc(sec.event.text), eventLinks(tags, l), `d20 = ${sec.event.roll}`));
      if (sec.encounter) tiles.push(tile(`Encounter${rl !== l ? ` on ${esc(legName(rl))}` : ''}`, sec.encounter.pass ? 'An encounter' : 'No encounter', sec.encounter.pass ? encLink(rl) : '', `d20 = ${sec.encounter.roll} vs ${sec.encounter.dc}`));
      else if (tags.includes('encounter')) tiles.push(tile('Encounter', 'From the travel event', encLink(rl)));
      if (sec.rumor) tiles.push(tile('Rumor', sec.rumor.pass ? 'A rumor on the road' : 'No rumor today', sec.rumor.pass ? rumorLink() : '', `d20 = ${sec.rumor.roll} vs ${sec.rumor.dc}`));
      if (!sec.encounter && !T.onRoad(l)) tiles.push(`<div class="small muted">On ${l.kind === 'rail' ? 'the train' : 'the ferry'} all day: no encounter or rumor checks.</div>`);
    }
    tiles.push(tile('Progress', `${fmtDays(x.progress)}${x.arrived ? ` · arrived at ${esc(j.toName)}` : ''}`, x.adjust && owner ? `<span class="muted">adjusted ${x.adjust > 0 ? '+' : '−'}${fmtDays(Math.abs(x.adjust))}</span>` : ''));
    return `${tiles.join('')}
      ${info.obstacle ? `<div class="tile">${checksHtml(j, di)}</div>` : ''}
      <span class="spacer-v"></span>
      ${j.status !== 'stopped' && owner ? `<details class="small"><summary>Adjust progress</summary><div class="two-in"><button class="key adjust" data-n="-0.5">Lose half a day</button><button class="key adjust" data-n="0.5">Gain half a day</button></div></details>` : ''}
      ${j.status !== 'stopped' ? '<div class="small muted center">End the day on the <a href="#calendar">Calendar</a> to travel on tomorrow.</div>' : ''}`;
  }
  function eventLinks(tags, l) {
    const out = [];
    if (tags.includes('rumor')) out.push(rumorLink());
    if (tags.includes('item')) out.push('<a href="#encounters/loot">Roll an interesting item</a>');
    if (tags.includes('npc')) out.push('<a href="#npcgen">Roll a random NPC</a>');
    if (tags.includes('oracle')) out.push('<a href="#oracle">Roll an oracle event</a>');
    if (tags.includes('delay')) out.push('<span class="muted small">(half a day lost: already counted)</span>');
    if (tags.includes('ahead') && l.kind === 'route') out.push('<span class="muted small">(half a day gained: already counted)</span>');
    return out.join(' · ');
  }
  const encLink = l => `<a href="#encounters/place/loc:${esc(l.id)}">Roll it on the Wild screen</a>`;
  const rumorLink = () => '<a href="#rumors">Draw a rumor</a>';

  function checksHtml(j, di) {
    const x = j.days[di];
    const ob = T.weatherOf(x.weather.key).obstacle;
    const head = `<h4>${esc(T.OBSTACLES[ob].label)}: the road checks</h4><p class="small muted">${esc(T.OBSTACLES[ob].text)} The app rolls the stat die + Trainer Level.</p>`;
    if (!x.checks) return `${head}<form class="row wrap road-form"><label class="small">Hours on the road <input name="hours" type="number" min="1" max="12" value="12" inputmode="numeric" style="width:5rem"></label>
      <button class="road-checks">Roll the road checks</button></form>
      <p class="muted small">Fewer hours means sheltering for the rest of the day: fewer checks, and less progress.</p>`;
    return `${head}<p class="small">${x.checks.hours ?? 12} hours on the road.</p>${ob === 'thunderstorm' ? `<p class="small">Lightning: ${x.checks.strikes.length ? x.checks.strikes.map(s => `hour ${s.hour} (${s.chance}%, d100 ${s.roll})`).join(', ') : 'no strikes'}.</p>` : ''}
      <ul class="plain small">${x.checks.trainers.map(c => {
        const t = camp.get('trainers', c.id);
        const fix = (c.damage || c.fainted) && !c.applied && canEdit(t);
        return `<li class="row wrap"><span><strong>${esc(c.name)}</strong>: ${esc(c.text)}${c.hours.length ? ` <span class="muted">(${c.hours.map(h => `${h.hour}h ${h.roll}${h.fail ? '✗' : ''}`).join(', ')})</span>` : ''}</span>
          ${c.applied ? '<span class="muted">applied to the sheet</span>' : fix ? `<button class="small apply-check" data-t="${esc(c.id)}">Apply to the sheet</button>` : (c.damage || c.fainted) ? '<span class="muted">their player applies it</span>' : ''}</li>`;
      }).join('')}</ul>`;
  }

  // ---------------------------------------------------------------- travelling
  /**
   * The GM travels one day. The weather and the progress go in the shared journey; the travel
   * event and the encounter and rumor checks go in gm_travel, and their dice stay out of the shared
   * roll log. Nobody's Travel Day is recorded here: each player spends it on the Calendar.
   */
  async function travelToday() {
    const j = active();
    if (!j || !owner) return;
    const iso = today();
    if (j.days.some(x => x.date === iso)) return;
    const s = S();
    const li = T.legAt(j.legs, j.done);
    const l = j.legs[li];
    const where = l.hidden ? (l.kind === 'route' ? 'a hidden route' : 'a hidden link') : l.name;
    // the weather: today's if it's rolled already, else rolled for the leg
    let w = W.weatherOn(camp, iso);
    if (!w) w = await W.rollDayWeather(camp, iso, { placeId: l.id });
    const lines = [];
    const event = secret(lines, x => `Travel event (${where}): d20 ${x.roll} → ${x.text}`, d => T.rollEvent(s.events, d));
    // a day that starts on a train or a ferry can still reach a road: its checks are on that road
    const ri = T.legsTouched(j.legs, j.done).find(i => T.onRoad(j.legs[i]));
    const road = ri === undefined ? null : j.legs[ri];
    let encounter = null, rumor = null;
    if (road) {
      const route = findPlace(camp, road.id);
      const dc = route?.route?.dc ?? encSettings(camp).dc;
      const roadName = nameFor(road.id, road.name);
      encounter = secret(lines, x => `Encounter check (${roadName}): d20 ${x.roll} vs DC ${dc} → ${x.pass ? 'an encounter' : 'nothing'}`, d => { const n = d(20); return { roll: n, dc, pass: n >= dc }; });
      rumor = secret(lines, x => `Rumor check (${roadName}): d20 ${x.roll} vs DC ${s.rumorDC} → ${x.pass ? 'a rumor' : 'nothing'}`, d => { const n = d(20); return { roll: n, dc: s.rumorDC, pass: n >= s.rumorDC }; });
    }
    await camp.put('gm_travel', { id: gmId(j.id, iso), journeyId: j.id, date: iso, event, encounter, rumor, rolls: lines, by: me, at: Date.now() }, `Travel (GM): ${D.shortDate(iso)}`);
    const fresh = camp.get('journeys', j.id);
    // the last day counts only the distance left, so losing half of it can stop the party short
    const progress = Math.min(T.progressFor(l, w.key, event.tags, s), toGo(fresh));
    const day = { date: iso, leg: li, road: ri ?? null, weather: { key: w.key, label: w.label, battle: w.battle || '', obstacle: w.obstacle || '' }, progress, recorded: [] };
    fresh.days = [...fresh.days, day];
    fresh.done = Math.round((fresh.done + progress) * 100) / 100;
    if (T.arrived(fresh)) { fresh.status = 'arrived'; fresh.arrivedOn = iso; day.arrived = true; }
    await camp.put('journeys', fresh, `Travel: ${where}, ${D.shortDate(iso)}`);
    // the Calendar: an event everyone can see (the weather and where), without the GM's part
    const covered = T.legsTouched(fresh.legs, j.done, Math.max(progress, 0.01)).map(i => fresh.legs[i]).map(x => (x.hidden ? (x.kind === 'route' ? 'a hidden route' : 'a hidden link') : x.name));
    const text = `Travel: ${[...new Set(covered)].join(' and ')} (${w.label}).${day.arrived ? ` Arrived at ${fresh.toName}.` : ''}`;
    const d = camp.get('days', iso) || { id: iso, date: iso, events: [] };
    d.events = [...(d.events || []), { text: text.slice(0, 280), by: me, journeyId: j.id }];
    await camp.put('days', d, `Event: travel ${D.shortDate(iso)}`);
    if (day.arrived) { await camp.put('meta', { id: 'party', placeId: fresh.toId }, `The party arrived at ${fresh.toName}`); await stockMart(); }
    toast(`${day.arrived ? `Arrived at ${fresh.toName}.` : 'Travelled.'} Each player's Spend the day… on the Calendar now starts on Travel.`);
  }

  async function roadChecks(hours = 12) {
    const j = current();
    const iso = today();
    const x = j?.days.find(y => y.date === iso);
    if (!x || x.checks) return;
    const ob = T.weatherOf(x.weather.key).obstacle;
    const party = j.party.map(id => camp.get('trainers', id)).filter(Boolean);
    const rolls = new Map(party.map(t => [t.id, []]));
    const strikes = [];
    const res = T.roadChecks(ob, party, { hours,
      check: (t, expr) => { const r = roll(expr); rolls.get(t.id).push(r.total); return r.total; },
      chance: () => { const r = roll('d100'); strikes.push(r.total); return r.total; },
    });
    if (strikes.length) await camp.addRoll({ expr: `${strikes.length}d100`, result: { terms: [], total: strikes[strikes.length - 1] }, why: `Thunderstorm on the road: lightning rolls ${strikes.join(', ')} → ${res.strikes.length ? `struck at hour ${res.strikes.map(s => s.hour).join(', ')}` : 'no strikes'}`, travel: true });
    for (const c of res.trainers) {
      if (!c.hours.length) continue;
      const t = camp.get('trainers', c.id);
      await camp.addRoll({ expr: `${T.statExpr(t, ob === 'thunderstorm' ? 'PHY' : 'FORT')} ×${c.hours.length}`, result: { terms: [], total: c.damage }, why: `${c.name}: ${T.OBSTACLES[ob].label} road checks (${rolls.get(c.id).join(', ')}) → ${c.text}`, travel: true });
    }
    const fresh = camp.get('journeys', j.id);
    const y = fresh.days.find(z => z.date === iso);
    y.checks = { hours, strikes: res.strikes, trainers: res.trainers.map(c => ({ ...c, applied: false })) };
    await camp.put('journeys', fresh, `${T.OBSTACLES[ob].label} road checks`);
    // sheltering for part of the day: the day's progress shrinks to match
    if (hours < 12) await adjust(Math.round(y.progress * (hours / 12 - 1) * 100) / 100, `sheltered after ${hours} hours`);
  }

  async function applyCheck(jid, tid) {
    const j = camp.get('journeys', jid);
    const x = j?.days.find(y => y.date === today());
    const c = x?.checks?.trainers.find(y => y.id === tid);
    const t = camp.get('trainers', tid);
    if (!c || c.applied || !t || !canEdit(t)) return;
    const max = C.trainerMaxHealth(t);
    if (c.damage) t.health = Math.max(C.trainerDeathAt(t), (t.health ?? max) - c.damage);
    await camp.put('trainers', t, `${t.name}: ${c.damage ? `−${c.damage} Health` : 'fainted'} on the road`);
    if (c.fainted) {
      const d = camp.get('days', today()) || { id: today(), date: today(), events: [] };
      d.events = [...(d.events || []), { text: `${t.name} fainted from the heat (it ends after 1 hour of rest).`, by: me }];
      await camp.put('days', d, `Event: ${t.name} fainted`);
    }
    const fresh = camp.get('journeys', jid);
    fresh.days.find(y => y.date === today()).checks.trainers.find(y => y.id === tid).applied = true;
    await camp.put('journeys', fresh, `Road checks applied: ${t.name}`);
    toast(`${t.name}: ${c.text}.`);
  }

  /** The distance left on a journey, in days (never below 0). */
  const toGo = j => Math.max(0, Math.round((j.sum - j.done) * 100) / 100);

  async function adjust(n, why = '') {
    const j = current();
    const x = j?.days.find(y => y.date === today());
    if (!x) return;
    const fresh = camp.get('journeys', j.id);
    const y = fresh.days.find(z => z.date === today());
    const was = y.progress;
    y.progress = Math.max(0, Math.min(Math.round((y.progress + n) * 100) / 100, Math.round((y.progress + toGo(fresh)) * 100) / 100));   // not past the destination
    y.adjust = Math.round(((y.adjust || 0) + (y.progress - was)) * 100) / 100;
    fresh.done = Math.max(0, Math.round((fresh.done + (y.progress - was)) * 100) / 100);
    const wasArrived = fresh.status === 'arrived';
    if (T.arrived(fresh)) { fresh.status = 'arrived'; fresh.arrivedOn = today(); y.arrived = true; }
    else if (wasArrived) { fresh.status = 'travelling'; delete fresh.arrivedOn; y.arrived = false; }
    await camp.put('journeys', fresh, `Travel: ${why || (n > 0 ? 'gained half a day' : 'lost half a day')}`);
    if (fresh.status === 'arrived' && !wasArrived) { await camp.put('meta', { id: 'party', placeId: fresh.toId }, `The party arrived at ${fresh.toName}`); await stockMart(); toast(`Arrived at ${fresh.toName}.`); }
    if (wasArrived && fresh.status === 'travelling') await camp.put('meta', { id: 'party', placeId: fresh.legs[T.legAt(fresh.legs, fresh.done)].id }, 'The party is back on the road');
  }

  async function stopJourney() {
    const j = active();
    if (!j) return;
    const at = j.legs[T.legAt(j.legs, j.done)];
    const where = j.done ? (at.hidden && !owner ? at.name : nameFor(at.id, at.name)) : j.fromName;
    if (!await confirmBox('Stop the journey', j.done ? `Stop the journey on ${where}? The party stays there. Days already travelled stay on the Calendar.` : `Stop the journey to ${j.toName} before it starts? The party stays in ${j.fromName}.`, { yes: 'Stop the journey' })) return;
    const fresh = camp.get('journeys', j.id);
    fresh.status = 'stopped'; fresh.stoppedOn = today();
    await camp.put('journeys', fresh, `Journey stopped: ${j.fromName} → ${j.toName}`);
    await camp.put('meta', { id: 'party', placeId: j.done ? at.id : j.fromId }, 'Where the party is');
    await stockMart();
  }
  /** The party is somewhere new: its town's Pokemart gets this week's stock if it has none (marts.js). */
  async function stockMart() {
    try { const made = await M.stockHere(camp); if (made.length) toast(`${M.partyTown(camp)?.name} Pokemart: this week's stock is on the shelves.`); } catch (err) { console.error('stock', err); }
  }

  function pastHtml() {
    const past = journeys().filter(j => j.status !== 'travelling').slice(0, 8);
    if (!past.length) return '';
    return `<details class="tv-past"><summary class="small">Past journeys</summary><ul class="plain small">${past.map(j => `<li>${esc(D.shortDate(j.started))}: ${esc(j.fromName)} → ${esc(j.toName)} · ${j.days.length} day${j.days.length === 1 ? '' : 's'} on the road · ${j.status === 'arrived' ? `arrived ${esc(D.shortDate(j.arrivedOn))}` : 'stopped'}</li>`).join('')}</ul></details>`;
  }

  // ---------------------------------------------------------------- weather by hand
  /** Sets today's weather by hand, or rolls it on another climate's flower. */
  function setWeatherDialog() {
    const iso = today();
    const cur = W.weatherOn(camp, iso);
    const here = W.climateAt(camp, W.partyPlaceId(camp)).climate;
    const m = modal(`Weather for ${D.shortDate(iso)}`, `<form class="form"><label>Weather <select name="key">${Object.entries(T.WEATHER).map(([k, v]) => `<option value="${k}" ${k === cur?.key ? 'selected' : ''}>${v.icon} ${esc(v.label)}${v.battle ? ` (battles: ${esc(v.battle)})` : ''}${v.obstacle ? ' · road obstacle' : ''}</option>`).join('')}</select></label>
      <details class="small"><summary>Roll on another climate's flower</summary>
        <div class="row wrap"><select name="climate" aria-label="Climate" style="width:auto">${T.CLIMATES.map(([k, l]) => `<option value="${k}" ${k === here ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <button type="button" class="key roll-climate">Roll on it</button></div></details>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Set</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    f.querySelector('.roll-climate').onclick = async () => {
      m.close();
      try { await W.rollDayWeather(camp, iso, { climate: f.climate.value === here ? '' : f.climate.value }); } catch (err) { reportError(err); }
    };
    f.onsubmit = async e => {
      e.preventDefault();
      const rec = W.handWeather(camp, iso, f.key.value, { placeId: W.partyPlaceId(camp) });
      m.close();
      await W.saveDayWeather(camp, iso, rec);
    };
  }

  // ---------------------------------------------------------------- events
  root.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    try {
      if (b.matches('.set-out')) { e.preventDefault(); b.disabled = true; await setOut(); }
      else if (b.matches('.travel-today')) { b.disabled = true; await travelToday(); }
      else if (b.matches('.road-checks')) { e.preventDefault(); b.disabled = true; await roadChecks(Math.max(1, Math.min(12, Math.round(+b.form.hours.value || 12)))); }
      else if (b.matches('.apply-check')) { const j = current(); if (j) await applyCheck(j.id, b.dataset.t); }
      else if (b.matches('.adjust') && owner) await adjust(+b.dataset.n);
      else if (b.matches('.stop-journey')) await stopJourney();
      else if (b.matches('.change-where')) whereDialog();
      else if (b.matches('.set-weather')) setWeatherDialog();
      else if (b.matches('.clear-weather')) { if (await confirmBox('Clear the weather', `Clear the weather for ${D.shortDate(today())}? The roll stays in the roll log.`, { yes: 'Clear' })) await W.saveDayWeather(camp, today(), null); }
    } catch (err) { reportError(err); draw(); }
  });
  root.addEventListener('change', e => {
    const f = e.target.form;
    if (!f?.matches('.plan-form')) return;
    if (e.target.name === 'from') state.from = e.target.value;
    else if (e.target.name === 'to') state.to = e.target.value;
    else if (e.target.name === 'rail') state.rail = e.target.checked;
    else if (e.target.name === 'ferry') state.ferry = e.target.checked;
    else if (e.target.name === 'mount') state.mountId = e.target.value;
    else if (e.target.classList.contains('party-t')) { state.party = new Set([...f.querySelectorAll('.party-t:checked')].map(x => x.value)); draw(); return; }   // the riders follow the party
    preview();
  });
  root.addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    document.activeElement?.blur();
    try {
      if (f.matches('.weather-form')) await W.rollDayWeather(camp, today());
      else if (f.matches('.plan-form')) await setOut();
    } catch (err) { reportError(err); }
  });

  draw();
  const watched = new Set(['journeys', 'days', 'meta', 'trainers', 'pokemon', 'locations', 'gm_locations', 'gm_travel', 'biomes', 'activities', 'campaigns']);
  return { update: coll => { if (watched.has(coll)) draw(); } };
}

/**
 * The owner's travel and weather tables: the rumor DC, default travel times, the d20 travel events
 * and each climate's hex flowers. Drawn into `host` (the Travel and weather tab of the campaign's
 * settings, campaigns.js), or in a dialog when there is no host; on the open campaign.
 */
export function editTravelTables(camp, host = null) {
  const s = T.settingsOf(camp);
  const { weather: _old, ...own } = camp.get('meta', 'travel') || {};   // weather: the d20 tables before hex flowers
  const num = (name, label, attrs) => `<label>${label} <input name="${name}" type="number" ${attrs} value="${esc(s[name])}"></label>`;
  const html = `<form class="form travel-tables">
    <div class="tt-nums">${num('rumorDC', 'Rumor check DC', 'min="1" max="21"')}${num('slowed', 'Obstacle weather (days)', 'min="0" max="1" step="0.25"')}
      ${num('routeDays', 'Route, untimed (days)', 'min="0.25" max="30" step="0.25"')}${num('ferryDays', 'Ferry, untimed (days)', 'min="0.25" max="30" step="0.25"')}
      ${num('railDays', 'Railway hop (days)', 'min="0" max="5" step="0.05"')}</div>
    <div class="tt-events-head"><strong>Travel events</strong><span class="small muted">One per d20 row · <span class="ev-count"></span></span></div>
    <div class="tt-events"><ol class="tt-gutter" aria-hidden="true">${Array.from({ length: 20 }, () => '<li></li>').join('')}</ol>
      <textarea name="events" rows="12" wrap="off" aria-label="Travel events, one per d20 row">${esc(s.events.join('\n'))}</textarea></div>
    <p class="muted small">Tags in braces also do something: ${T.EVENT_TAGS.map(t => `{${t}}`).join(' ')}. {delay} and {ahead} change the day's progress by half a day on a road.</p>
    <h3>Weather hex flowers</h3>
    <p class="muted small">The flower each climate uses in each season, unless a biome has its own (on its sheet on the Region screen).</p>
    <div class="row wrap"><label class="small">Climate <select class="fl-climate">${T.CLIMATES.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label>
      <span class="chips fl-seasons">${T.SEASONS.map((se, i) => `<button type="button" class="chip fl-season ${i ? '' : 'on'}" data-se="${se}">${se}</button>`).join('')}</span></div>
    <div class="fl-editor"></div>${HF.movesHtml()}
    <p class="neg err" role="alert"></p>
    <div class="row end"><button type="button" class="fl-reset">Reset this season</button><button type="button" class="reset">Reset all</button>
      <span class="spacer"></span>${host ? '' : '<button type="button" class="cancel">Cancel</button>'}<button class="primary">Save</button></div></form>`;
  let m = null;
  if (host) host.innerHTML = html;
  else { m = modal('Travel and weather tables', html); m.el.querySelector('.modal').classList.add('wide'); }
  const done = () => m?.close();
  const f = (host || m.el).querySelector('form');
  f.querySelector('.cancel')?.addEventListener('click', done);
  // the d20 rows: numbered, and counted against the 20 they need
  const ta = f.events, gutter = f.querySelector('.tt-gutter'), count = f.querySelector('.ev-count');
  const lines = () => ta.value.split('\n').map(x => x.trim()).filter(Boolean).length;
  const showCount = () => { const n = lines(); count.textContent = `${n} / 20`; count.classList.toggle('neg', n !== 20); };
  ta.addEventListener('input', showCount);
  ta.addEventListener('scroll', () => { gutter.scrollTop = ta.scrollTop; });
  showCount();
  // a working copy of every climate's flowers; only ones that differ from the default are saved
  const work = Object.fromEntries(T.CLIMATES.map(([c]) => [c, Object.fromEntries(T.SEASONS.map(se => [se, [...(s.flowers[c]?.[se] || T.defaultFlower(c, se))]]))]));
  const fl = { c: 'temperate', se: T.SEASONS[0] };
  f.querySelector('.fl-climate').value = fl.c;
  const ed = HF.flowerEditor(f.querySelector('.fl-editor'), work[fl.c][fl.se], cells => { work[fl.c][fl.se] = cells; });
  const showFl = () => { ed.set(work[fl.c][fl.se]); f.querySelectorAll('.fl-season').forEach(b => b.classList.toggle('on', b.dataset.se === fl.se)); };
  f.querySelector('.fl-climate').onchange = e => { fl.c = e.target.value; showFl(); };
  f.querySelectorAll('.fl-season').forEach(b => { b.onclick = () => { fl.se = b.dataset.se; showFl(); }; });
  f.querySelector('.fl-reset').onclick = () => { work[fl.c][fl.se] = T.defaultFlower(fl.c, fl.se); showFl(); };
  f.querySelector('.reset').onclick = async () => {
    if (!await confirmBox('Reset all', 'Put all the travel and weather tables and settings back to the defaults?', { yes: 'Reset all' })) return;
    await camp.put('meta', { id: 'travel' }, 'Travel tables reset');
    if (host) editTravelTables(camp, host); else done();
  };
  f.onsubmit = async e => {
    e.preventDefault();
    const err = f.querySelector('.err');
    const events = f.events.value.split('\n').map(x => x.trim()).filter(Boolean);
    if (events.length !== 20) { err.textContent = `Travel events need 20 lines (there are ${events.length}).`; return; }
    const flowers = {};
    for (const [c] of T.CLIMATES) for (const se of T.SEASONS) {
      if (JSON.stringify(work[c][se]) !== JSON.stringify(T.defaultFlower(c, se))) { flowers[c] = flowers[c] || {}; flowers[c][se] = work[c][se]; }
    }
    await camp.put('meta', { ...own, id: 'travel', rumorDC: +f.rumorDC.value, slowed: +f.slowed.value, routeDays: +f.routeDays.value, ferryDays: +f.ferryDays.value,
      railDays: +f.railDays.value, events, flowers }, 'Travel and weather tables');
    err.textContent = '';
    done();
    toast('Saved.');
  };
}
