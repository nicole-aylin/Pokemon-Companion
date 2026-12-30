// Travel and weather (features 17 and 38): where the party is, today's weather, and journeys.
//
// #travel   this screen (reached from the Calendar and from a place's sheet on the Region screen)
//
// A journey follows routes, railways and ferry lanes from one place to another, by the quickest
// way the Region screen knows. Setting out rolls the pace (d6). Each in-game day on the road is
// one "Travel today": the day's weather (for the leg the party is on), a travel event (d20), and
// on a road an encounter check and a rumor check. Obstacle weather (Rules/08) brings the hourly
// road checks for each trainer. The day goes on the Calendar as an event, and each party trainer
// this person can edit gets a Travel Day (0.5 EXP for up to their Training Limit). One travel day
// per in-game day: End the day on the Calendar to travel on.
//
// Who can do what: any member can plan, travel and roll the weather (it's all in the open). The
// encounter and the rumor a check calls for are the GM's to roll, on the Wild and Rumors screens.
// A hidden route is "a hidden route" in the shared journey and the roll log.
import { esc, modal, confirmBox, toast } from '../ui.js';
import { newId } from '../backend.js';
import { roll } from '../dice.js';
import { findPlace, KINDS } from '../region.js';
import * as D from '../days.js';
import * as T from '../travel.js';
import * as W from '../weather.js';
import * as A from '../activities.js';
import * as C from '../characters.js';
import { settingsOf as encSettings } from '../encounters.js';
import * as HF from './hexflower.js';
import * as M from '../marts.js';

const NODE_KINDS = new Set(['city', 'town', 'poi', 'daycare', 'hideout']);

export function mount(root, ctx) {
  const camp = ctx.campaign;
  const me = camp.me.email;
  const owner = camp.isOwner;
  const today = () => camp.today();
  const state = { from: '', to: '', rail: true, ferry: true, mount: '', party: null, climate: '' };

  // ---------------------------------------------------------------- campaign data
  const S = () => T.settingsOf(camp);
  const trainers = () => camp.all('trainers').sort((a, b) => (b.owner === me) - (a.owner === me) || String(a.name ?? '').localeCompare(String(b.name ?? '')));
  const canEdit = t => owner || t?.owner === me;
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

  // ---------------------------------------------------------------- drawing
  function draw() {
    const a = document.activeElement;
    if (a && root.contains(a) && a.matches('input:not([type=checkbox]):not([type=radio]), textarea')) return;
    const j = active();
    const cur = current();
    root.innerHTML = `<div class="travel-dash">
      <section class="scr tv-journey">${cur ? journeyHtml(cur) : planHtml()}</section>
      <section class="scr tv-weather">${weatherHtml()}</section>
      <section class="scr tv-today">${todayHtml(j, cur)}</section>
    </div>`;
    if (!j) preview();
  }

  /** The right-hand panel: today on the road, or (with no journey) where the party is and past journeys. */
  function todayHtml(j, cur) {
    const head = `<div class="lbl">Travel today · ${esc(D.shortDate(today()))} · ${esc(D.season(today(), W.hemisphere(camp)))}</div>`;
    if (!cur) return `${head}${whereHtml(null)}<span class="spacer-v"></span>${pastHtml()}
      <div class="small muted center">Plan a journey on the left, then travel one day at a time. End the day on the <a href="#calendar">Calendar</a> to go on.</div>`;
    const iso = today();
    const di = cur.days.findIndex(x => x.date === iso);
    const l = cur.legs[T.legAt(cur.legs, cur.done)];
    if (di >= 0) return `${head.replace('Travel today', `Travel today · ${esc(legName(cur.legs[cur.days[di].leg]))}`)}${dayResultHtml(cur, di)}`;
    if (cur.status !== 'travelling') return `${head}<p class="small">${cur.status === 'arrived' ? `Arrived at <strong>${esc(cur.toName)}</strong>.` : 'The journey was stopped.'}</p><span class="spacer-v"></span>${pastHtml()}`;
    const road = T.legsTouched(cur.legs, cur.done).some(i => T.onRoad(cur.legs[i]));
    return `${head.replace('Travel today', `Travel today · ${esc(legName(l))}`)}
      <div class="tile"><div class="lbl">Rolls when you travel</div><div class="small">The weather (if it isn't rolled yet), a travel event${road ? ', an encounter check and a rumor check' : ''}, and a Travel Day for each trainer in the party.</div></div>
      <div class="lcd small">Travel Day: each trainer gives 0.5 EXP to up to their Training Limit of Pokemon.</div>
      <span class="spacer-v"></span>
      <button class="primary big-end travel-today">Travel today</button>
      <div class="small muted center">One travel day per in-game day. End the day on the <a href="#calendar">Calendar</a> to go on.</div>`;
  }

  function whereHtml(j) {
    const here = W.partyPlaceId(camp);
    if (j) return `<div class="tile"><div class="lbl">Where the party is</div>On the road: ${esc(j.fromName)} → ${esc(j.toName)}, on <strong>${esc(legName(j.legs[T.legAt(j.legs, j.done)]))}</strong>.</div>`;
    return `<div class="tile"><div class="lbl">Where the party is</div>
      <form class="where-form two-in"><select name="place" aria-label="Where the party is">
        <option value="">Not set</option>${placeOptions(here, allPlaces().filter(p => p.kind !== 'rail' && p.kind !== 'ferry'))}</select>
        <button class="key">Set</button></form>
      <div class="muted small">Weather is rolled for the biome here, and a journey starts here. Arriving at the end of a journey moves the party.</div></div>`;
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

  function weatherHtml() {
    const iso = today();
    const w = W.weatherOn(camp, iso);
    const at = W.partyPlaceId(camp);
    const cl = W.climateAt(camp, at);
    const climate = state.climate || cl.climate;
    const info = w ? T.weatherOf(w.key) : null;
    const f = W.flowerAt(camp, iso, { placeId: at, climate: state.climate });
    const onFlower = w?.flower && w.flower.key === f.key;
    const whose = f.source === 'biome' ? `${f.biome.name}'s own ${f.season} flower` : `the ${T.climateName(f.climate)} ${f.season} flower${f.source === 'campaign' ? ' (this campaign\'s)' : ''}`;
    return `<div class="lbl">Weather · ${esc(T.climateName(climate))} · ${esc(f.season)} hex flower</div>
      <div class="lcd flower-lcd">${HF.flowerSvg(f.cells, { current: onFlower ? w.flower.cell : null, from: onFlower ? w.flower.from : null })}</div>
      <div class="two-tiles">
        <div class="tile"><div class="lbl">Today</div><strong>${w ? esc(info.label || T.weatherLine(w)) : 'Not rolled'}</strong>
          <div class="small muted">${w ? `${w.roll ? `2d6 = ${w.roll}: ${esc(w.flower?.dir === 'stay' ? 'stayed' : w.flower?.dir || '')}` : 'set by hand'}${w.placeName ? ` · ${esc(w.placeName)}` : ''}` : 'The first day starts from the centre hex.'}</div></div>
        <div class="tile"><div class="lbl">In battle</div><strong>${w && info.battle ? esc(info.battle) : 'No weather'}</strong>
          <div class="small muted">${w && info.obscure ? `${esc(info.obscure)} Obscurement: −1 to attack and spot rolls` : w && info.battle ? 'Until a move replaces it (Rules/14)' : '–'}</div></div>
      </div>
      ${w && info.obstacle ? `<div class="egg-note small"><strong>${esc(T.OBSTACLES[info.obstacle].label)} (Rules/08).</strong> ${esc(T.OBSTACLES[info.obstacle].text)} The party covers less ground on the road.</div>` : ''}
      ${w && info.noSail ? '<div class="egg-note small">Ferries don\'t sail today.</div>' : ''}
      <form class="weather-form wx-keys">
        <select name="climate" aria-label="Climate">${T.CLIMATES.map(([k, l]) => `<option value="${k}" ${k === climate ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <button class="${w ? 'key' : 'primary'}">${w ? 'Roll again' : 'Roll the weather'}</button>
        <button type="button" class="key set-weather">Set by hand…</button>
        ${w ? '<button type="button" class="link clear-weather">Clear</button>' : ''}</form>
      <span class="spacer-v"></span>
      <details class="small"><summary>How the flower moves</summary>${HF.movesHtml()}
        <p class="muted">On ${esc(whose)}.${w && !onFlower ? ' Today\'s weather was rolled on another flower.' : ''} ${cl.biome ? `The climate comes from the ${esc(cl.biome.name)} biome${cl.set ? '' : ' (a guess from its habitats: set it on the biome\'s sheet on the Region screen)'}.` : cl.region ? `This place has no biome, so the climate is ${esc(cl.region.name)}'s most common one.` : 'Set where the party is for its climate.'}
        Seasons are ${esc(W.hemisphere(camp))} hemisphere. ⚠️ The default flowers are a first draft: change a climate's with the Tables button${owner ? '' : ' (the owner)'}, or give a biome its own on its sheet on the Region screen.</p></details>
      ${owner ? '<button class="key edit-tables">Travel tables…</button>' : ''}`;
  }

  // ---------------------------------------------------------------- planning a journey
  function planHtml() {
    const here = W.partyPlaceId(camp);
    const from = state.from || (nodes().some(p => p.id === here) ? here : '');
    state.from = from;
    const ids = partyIds();
    return `<div class="lbl">Plan a journey</div><h1 class="g tv-title">Where to?</h1>
      <form class="form plan-form">
        <div class="two"><label>From <select name="from"><option value="">Pick a place…</option>${placeOptions(from, nodes())}</select></label>
          <label>To <select name="to"><option value="">Pick a place…</option>${placeOptions(state.to, nodes())}</select></label></div>
        <div class="row wrap"><label class="check"><input type="checkbox" name="rail" ${state.rail ? 'checked' : ''}> Railways</label>
          <label class="check"><input type="checkbox" name="ferry" ${state.ferry ? 'checked' : ''}> Ferries</label>
          <label class="small">Riding a Pokemon: its movement speed <input name="mount" type="number" min="0" max="30" value="${esc(state.mount)}" placeholder="on foot" inputmode="numeric" style="width:6rem"></label></div>
        <fieldset class="choices party"><legend>Party</legend><div class="row wrap">${trainers().map(t => `<label class="check"><input type="checkbox" class="party-t" value="${esc(t.id)}" ${ids.has(t.id) ? 'checked' : ''}> ${esc(t.name)}</label>`).join('') || '<span class="muted small">No trainers yet.</span>'}</div></fieldset>
        ${(() => { const hp = here ? findPlace(camp, here) : null; return hp?.route && !from ? `<p class="small muted">The party is on ${esc(hp.name)}: start from ${hp.route.ends.map(e => esc(nameFor(e))).join(' or ')}.</p>` : ''; })()}
        <div class="route-preview"></div>
        <button class="primary big-end set-out" disabled>Set out (roll the pace)</button>
      </form>
      <details class="small muted"><summary>How long a journey takes</summary><p>On foot the party covers 18 miles a day (Rules/03). Riding a Pokemon, it's that Pokemon's movement speed × 3. Each road leg takes its travel time from the Region screen; ⚠️ a route with none set counts as ${S().routeDays} day, a railway hop as ${S().railDays} and a ferry crossing as ${S().ferryDays}. The pace d6 (1 slow ×1.5, 6 good going ×0.75) changes the road legs.</p></p></details>`;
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
    const p = T.plan(legs, { speed: T.travelSpeed(state.mount) });
    el.innerHTML = `<ol class="legs">${p.legs.map(l => `<li>${legLine(l)}</li>`).join('')}</ol>
      <p class="small">About <strong>${esc(p.total)} day${p.total === 1 ? '' : 's'}</strong> before the pace roll${state.mount ? ` (riding: ${T.travelSpeed(state.mount)} miles a day)` : ''}.</p>`;
    btn.disabled = false;
  }
  function legLine(l, cur = false) {
    const kind = { route: 'Road', rail: 'Rail', ferry: 'Ferry' }[l.kind];
    return `<span class="${cur ? 'cur-leg' : ''}">${cur ? '▶ ' : ''}<strong>${esc(legName(l))}</strong> <span class="muted small">${kind}: ${esc(nameFor(l.from))} → ${esc(nameFor(l.to))} · ${fmtDays(l.scaled ?? l.days)}${l.guessed ? ' ⚠️' : ''}${l.hops > 1 ? `, ${l.hops} stops` : ''}</span></span>`;
  }
  const fmtDays = n => `${+(+n).toFixed(2)} day${+n === 1 ? '' : 's'}`;

  async function setOut() {
    const legs = plannedLegs();
    if (!legs) return;
    if (active()) { toast('There\'s already a journey under way.', { error: true }); return; }
    const pace = await logged(x => `Travel pace, ${nameFor(state.from)} → ${pubName(state.to)}: d6 ${x.roll} → ${x.label}`, d => T.paceFor(d(6), S()));
    const speed = T.travelSpeed(state.mount);
    const p = T.plan(legs, { pace, speed });
    const hid = hiddenIds();
    const j = {
      id: newId(), fromId: state.from, toId: state.to, fromName: pubName(state.from), toName: pubName(state.to),
      legs: p.legs.map(l => ({ ...l, name: l.hidden ? (l.kind === 'route' ? 'a hidden route' : 'a hidden link') : l.name, hidden: !!l.hidden || hid.has(l.id) })),
      speed, mount: +state.mount || 0, pace, sum: p.sum, total: p.total, done: 0, days: [], party: [...partyIds()],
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
    const cur = T.legAt(j.legs, j.done);
    const pct = Math.min(100, Math.round(j.done / j.sum * 100));
    const status = j.status !== 'travelling';
    const dayN = j.days.length + (di >= 0 ? 0 : 1);
    const stateOf = i => i < cur ? ['done', 'Done'] : i === cur ? ['now', j.status === 'travelling' ? 'Today' : 'Here'] : ['next', `≈ ${fmtDays(j.legs[i].scaled ?? j.legs[i].days)}`];
    return `<div class="lbl">Journey · day ${Math.max(dayN, 1)} of about ${esc(j.total)}${status ? ` · ${j.status}` : ''}</div>
      <h1 class="g tv-title">${esc(j.fromName)} → ${esc(j.toName)}</h1>
      <div class="small">Set out ${esc(D.shortDate(j.started))} · pace d6 rolled ${esc(j.pace.roll)}: ${esc(j.pace.label)}${j.mount ? ` · riding, ${j.speed} miles a day` : ''}</div>
      <div class="journey-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><span style="width:${pct}%"></span></div>
      <div class="small muted">${fmtDays(j.done)} of ${fmtDays(j.sum)} travelled · about ${T.daysLeft(j)} day${T.daysLeft(j) === 1 ? '' : 's'} left</div>
      <ol class="leg-line">${j.legs.map((l, i) => { const [k, label] = stateOf(i), kind = { route: 'Road', rail: 'Rail', ferry: 'Ferry' }[l.kind];
        return `<li class="${k}"><span class="leg-rail"><span class="leg-dot"></span><span class="leg-bar"></span></span>
          <span class="grow"><strong>${esc(legName(l))}</strong><span class="small muted">${kind}: ${esc(nameFor(l.from))} → ${esc(nameFor(l.to))}${l.guessed ? ' ⚠️ no travel time set' : ''}${l.hops > 1 ? `, ${l.hops} stops` : ''}</span></span>
          <span class="leg-state">${label}</span></li>`; }).join('')}
        <li class="end ${j.status === 'arrived' ? 'done' : ''}"><span class="leg-rail"><span class="leg-dot"></span></span><span class="grow"><strong>${esc(j.toName)}</strong></span></li></ol>
      <div class="small muted">Party: ${j.party.map(id => esc(camp.get('trainers', id)?.name || '?')).join(', ') || 'nobody'}</div>
      ${j.days.filter(x => x.date !== iso).length ? `<details><summary class="small">Earlier days on this journey</summary><ol class="plain small">${j.days.filter(x => x.date !== iso).map(x => `<li>${esc(D.shortDate(x.date))}: ${esc(dayText(j, x))}</li>`).join('')}</ol></details>` : ''}
      <span class="spacer-v"></span>
      <div class="row wrap">${j.status === 'travelling' ? `<button class="key stop-journey">${j.done ? 'Stop here' : 'Call it off'}</button>` : '<span class="small muted">Plan the next journey once the party moves on.</span>'}</div>`;
  }

  function dayText(j, x) {
    const l = j.legs[x.leg];
    return [`${legName(l)}`, T.weatherOf(x.weather?.key).label, x.event?.text, x.encounter?.pass ? 'an encounter' : '', x.rumor?.pass ? 'a rumor' : '', `+${fmtDays(x.progress)}`].filter(Boolean).join(' · ');
  }

  function dayResultHtml(j, di) {
    const x = j.days[di];
    const l = j.legs[x.leg];
    const w = x.weather;
    const info = T.weatherOf(w?.key);
    const tags = x.event?.tags || [];
    const tiles = [];
    const tile = (lbl, body, sub = '') => `<div class="tile"><div class="lbl">${lbl}</div><strong>${body}</strong>${sub ? `<div class="small muted">${sub}</div>` : ''}</div>`;
    tiles.push(tile('Weather', esc(info.label || T.weatherLine(w)), [l.kind === 'ferry' && info.noSail ? '<span class="warn-text">the ferry doesn\'t sail today</span>' : '', l.kind === 'route' && info.slows ? `<span class="warn-text">slow going (${fmtDays(S().slowed)})</span>` : ''].filter(Boolean).join(' · ')));
    if (x.event) tiles.push(tile(`Travel event · d20 = ${x.event.roll}`, esc(x.event.text), eventLinks(tags, l)));
    const rl = x.road !== null && x.road !== undefined ? j.legs[x.road] : l;
    if (x.encounter) tiles.push(tile(`Encounter check${rl !== l ? ` on ${esc(legName(rl))}` : ''} · d20 = ${x.encounter.roll} vs ${x.encounter.dc}`, x.encounter.pass ? 'An encounter' : 'No encounter', x.encounter.pass ? encLink(rl) : ''));
    else if (tags.includes('encounter')) tiles.push(tile('Encounter', 'From the travel event', encLink(rl)));
    if (x.rumor) tiles.push(tile(`Rumor check · d20 = ${x.rumor.roll} vs ${x.rumor.dc}`, x.rumor.pass ? 'A rumor on the road' : 'No rumor today', x.rumor.pass ? rumorLink() : ''));
    if (!x.encounter && !T.onRoad(l)) tiles.push(`<div class="small muted">On ${l.kind === 'rail' ? 'the train' : 'the ferry'} all day: no encounter or rumor checks.</div>`);
    tiles.push(tile('Progress', `${fmtDays(x.progress)}${x.arrived ? ` · arrived at ${esc(j.toName)}` : ''}`, x.adjust ? `adjusted ${x.adjust > 0 ? '+' : '−'}${fmtDays(Math.abs(x.adjust))}` : ''));
    const rec = trainers().filter(t => j.party.includes(t.id)).map(t => {
      const done = (x.recorded || []).includes(t.id) || A.spentDay(camp, t.id, x.date);
      return `<li class="row wrap">${esc(t.name)}: ${done ? 'Travel Day recorded <span class="muted small">(change it on the Calendar)</span>'
        : canEdit(t) ? `<button class="key record-day" data-t="${esc(t.id)}">Record the Travel Day</button>` : '<span class="muted small">their player records it</span>'}</li>`;
    }).join('');
    return `${tiles.join('')}
      ${info.obstacle ? `<div class="tile">${checksHtml(j, di)}</div>` : ''}
      <div class="lcd small tv-days"><div><strong>Travel Days</strong><ul class="plain">${rec || '<li>No party trainers.</li>'}</ul></div></div>
      <span class="spacer-v"></span>
      ${j.status !== 'stopped' ? `<div class="two-in"><button class="key adjust" data-n="-0.5">Lose half a day</button><button class="key adjust" data-n="0.5">Gain half a day</button></div>
        <div class="small muted center">End the day on the <a href="#calendar">Calendar</a> to travel on tomorrow.</div>` : ''}`;
  }
  function eventLinks(tags, l) {
    const out = [];
    if (tags.includes('rumor')) out.push(rumorLink());
    if (tags.includes('item')) out.push('<a href="#encounters/loot">Roll an interesting item</a>');
    if (tags.includes('npc')) out.push('<a href="#npcgen">Roll a random NPC</a>');
    if (tags.includes('oracle')) out.push('<a href="#oracle">Roll an oracle event</a>');
    if (tags.includes('delay')) out.push('<span class="muted small">(half a day lost)</span>');
    if (tags.includes('ahead') && l.kind === 'route') out.push('<span class="muted small">(half a day gained)</span>');
    return out.join(' · ');
  }
  const encLink = l => (owner ? `<a href="#encounters/place/loc:${esc(l.id)}">Roll it on the Wild screen</a>` : 'The GM rolls it on the Wild screen.');
  const rumorLink = () => (owner ? '<a href="#rumors">Draw a rumor</a> (Story → Rumors)' : 'The GM draws it on Story → Rumors.');

  function checksHtml(j, di) {
    const x = j.days[di];
    const ob = T.weatherOf(x.weather.key).obstacle;
    const head = `<h4>${esc(T.OBSTACLES[ob].label)}: the road checks (Rules/08)</h4><p class="small muted">${esc(T.OBSTACLES[ob].text)} ⚠️ The app rolls the stat die + Trainer Level.</p>`;
    if (!x.checks) return `${head}<form class="row wrap road-form"><label class="small">Hours on the road <input name="hours" type="number" min="1" max="12" value="12" inputmode="numeric" style="width:5rem"></label>
      <button class="road-checks">Roll the road checks</button></form>
      <p class="muted small">Fewer hours means sheltering for the rest of the day: fewer checks, and the day's progress shrinks to match. Rules/08 suggests playing an obstacle day hour by hour, as an Adventure Day.</p>`;
    return `${head}<p class="small">${x.checks.hours ?? 12} hours on the road.</p>${ob === 'thunderstorm' ? `<p class="small">Lightning: ${x.checks.strikes.length ? x.checks.strikes.map(s => `hour ${s.hour} (${s.chance}%, d100 ${s.roll})`).join(', ') : 'no strikes'}.</p>` : ''}
      <ul class="plain small">${x.checks.trainers.map(c => {
        const t = camp.get('trainers', c.id);
        const fix = (c.damage || c.fainted) && !c.applied && canEdit(t);
        return `<li class="row wrap"><span><strong>${esc(c.name)}</strong>: ${esc(c.text)}${c.hours.length ? ` <span class="muted">(${c.hours.map(h => `${h.hour}h ${h.roll}${h.fail ? '✗' : ''}`).join(', ')})</span>` : ''}</span>
          ${c.applied ? '<span class="muted">applied to the sheet</span>' : fix ? `<button class="small apply-check" data-t="${esc(c.id)}">Apply to the sheet</button>` : (c.damage || c.fainted) ? '<span class="muted">their player applies it</span>' : ''}</li>`;
      }).join('')}</ul>`;
  }

  // ---------------------------------------------------------------- travelling
  async function travelToday() {
    const j = active();
    if (!j) return;
    const iso = today();
    if (j.days.some(x => x.date === iso)) return;
    const s = S();
    const li = T.legAt(j.legs, j.done);
    const l = j.legs[li];
    const where = l.hidden ? (l.kind === 'route' ? 'a hidden route' : 'a hidden link') : l.name;
    // the weather: today's if it's rolled already, else rolled for the leg
    let w = W.weatherOn(camp, iso);
    if (!w) w = await W.rollDayWeather(camp, iso, { placeId: l.id });
    const event = await logged(x => `Travel event (${where}): d20 ${x.roll} → ${x.text}`, d => T.rollEvent(s.events, d));
    // a day that starts on a train or a ferry can still reach a road: its checks are on that road
    const ri = T.legsTouched(j.legs, j.done).find(i => T.onRoad(j.legs[i]));
    const road = ri === undefined ? null : j.legs[ri];
    const roadName = road ? (road.hidden ? 'a hidden route' : road.name) : '';
    let encounter = null, rumor = null;
    if (road) {
      const route = findPlace(camp, road.id);
      const dc = route?.route?.dc ?? encSettings(camp).dc;
      encounter = await logged(x => `Encounter check on the road (${roadName}): d20 ${x.roll} vs DC ${dc} → ${x.pass ? 'an encounter' : 'nothing'}`, d => { const n = d(20); return { roll: n, dc, pass: n >= dc }; });
      rumor = await logged(x => `Rumor check on the road (${roadName}): d20 ${x.roll} vs DC ${s.rumorDC} → ${x.pass ? 'a rumor' : 'nothing'}`, d => { const n = d(20); return { roll: n, dc: s.rumorDC, pass: n >= s.rumorDC }; });
    }
    const progress = T.progressFor(l, w.key, event.tags, s);
    const fresh = camp.get('journeys', j.id);
    const day = { date: iso, leg: li, road: ri ?? null, weather: { key: w.key, label: w.label, battle: w.battle || '', obstacle: w.obstacle || '' }, event, encounter, rumor, progress, recorded: [] };
    fresh.days = [...fresh.days, day];
    fresh.done = Math.round((fresh.done + progress) * 100) / 100;
    if (T.arrived(fresh)) { fresh.status = 'arrived'; fresh.arrivedOn = iso; day.arrived = true; }
    await camp.put('journeys', fresh, `Travel: ${where}, ${D.shortDate(iso)}`);
    // the Calendar: an event, and each trainer's Travel Day
    const covered = T.legsTouched(fresh.legs, j.done, Math.max(progress, 0.01)).map(i => fresh.legs[i]).map(x => (x.hidden ? (x.kind === 'route' ? 'a hidden route' : 'a hidden link') : x.name));
    const text = `Travel: ${[...new Set(covered)].join(' and ')} (${w.label}). ${event.text}${encounter?.pass || event.tags.includes('encounter') ? ' An encounter.' : ''}${rumor?.pass ? ' A rumor on the road.' : ''}${day.arrived ? ` Arrived at ${fresh.toName}.` : ''}`;
    const d = camp.get('days', iso) || { id: iso, date: iso, events: [] };
    d.events = [...(d.events || []), { text: text.slice(0, 280), by: me, journeyId: j.id }];
    await camp.put('days', d, `Event: travel ${D.shortDate(iso)}`);
    if (day.arrived) { await camp.put('meta', { id: 'party', placeId: fresh.toId }, `The party arrived at ${fresh.toName}`); await stockMart(); }
    const recorded = await recordDays(fresh, iso);
    if (day.arrived) toast(`Arrived at ${fresh.toName}.`);
    else if (recorded.length) toast(`Travel Day recorded for ${recorded.join(', ')}.`);
  }

  /** Records a Travel Day for each party trainer this person can edit who hasn't spent today. */
  async function recordDays(j, iso, only = null) {
    const names = [];
    for (const tid of only ? [only] : j.party) {
      const t = camp.get('trainers', tid);
      if (!t || !canEdit(t) || A.spentDay(camp, tid, iso)) continue;
      if (D.exhausted(t)) { toast(`${t.name} is exhausted and can't complete a Day until they complete a Night.`, { error: true }); continue; }
      await A.applyActivity(camp, { date: iso, trainer: t, type: 'travel', gains: A.travelGains(camp, t, iso), note: `${j.fromName} → ${j.toName}`, extra: { journeyId: j.id } });
      names.push(t.name);
    }
    if (names.length) {
      const fresh = camp.get('journeys', j.id);
      const x = fresh.days.find(y => y.date === iso);
      if (x) { x.recorded = [...new Set([...(x.recorded || []), ...(only ? [only] : j.party.filter(id => names.includes(camp.get('trainers', id)?.name)))])]; await camp.put('journeys', fresh, `Travel Days: ${names.join(', ')}`); }
    }
    return names;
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

  async function adjust(n, why = '') {
    const j = current();
    const x = j?.days.find(y => y.date === today());
    if (!x) return;
    const fresh = camp.get('journeys', j.id);
    const y = fresh.days.find(z => z.date === today());
    const was = y.progress;
    y.progress = Math.max(0, Math.round((y.progress + n) * 100) / 100);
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
    if (!await confirmBox(j.done ? 'Stop here' : 'Call it off', j.done ? `Stop the journey on ${where}? The party stays there. Days already travelled stay on the Calendar.` : `Call off the journey to ${j.toName}? The party stays in ${j.fromName}.`, { yes: j.done ? 'Stop here' : 'Call it off' })) return;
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
  function setWeatherDialog() {
    const iso = today();
    const cur = W.weatherOn(camp, iso);
    const m = modal(`Weather for ${D.shortDate(iso)}`, `<form class="form"><label>Weather <select name="key">${Object.entries(T.WEATHER).map(([k, v]) => `<option value="${k}" ${k === cur?.key ? 'selected' : ''}>${v.icon} ${esc(v.label)}${v.battle ? ` (battles: ${esc(v.battle)})` : ''}${v.obstacle ? ' · road obstacle' : ''}</option>`).join('')}</select></label>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Set</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    f.onsubmit = async e => {
      e.preventDefault();
      const at = W.partyPlaceId(camp);
      const climate = state.climate || W.climateAt(camp, at).climate;
      const rec = W.handWeather(camp, iso, f.key.value, { placeId: at, climate: state.climate });
      m.close();
      await W.saveDayWeather(camp, iso, rec);
    };
  }

  // ---------------------------------------------------------------- the owner's tables
  function editTables() {
    const s = S();
    const { weather: _old, ...own } = camp.get('meta', 'travel') || {};   // weather: the d20 tables before hex flowers
    const m = modal('Travel and weather tables', `<form class="form travel-tables">
      <div class="two"><label>Rumor check DC (d20) <input name="rumorDC" type="number" min="1" max="21" value="${esc(s.rumorDC)}"></label>
        <label>Progress in obstacle weather (days) <input name="slowed" type="number" min="0" max="1" step="0.25" value="${esc(s.slowed)}"></label></div>
      <div class="two"><label>A route with no travel time (days) <input name="routeDays" type="number" min="0.25" max="30" step="0.25" value="${esc(s.routeDays)}"></label>
        <label>A ferry with no travel time (days) <input name="ferryDays" type="number" min="0.25" max="30" step="0.25" value="${esc(s.ferryDays)}"></label></div>
      <label>Each railway hop (days) <input name="railDays" type="number" min="0" max="5" step="0.05" value="${esc(s.railDays)}"></label>
      <label>Travel events, one per d20 row <textarea name="events" rows="10">${esc(s.events.join('\n'))}</textarea></label>
      <p class="muted small">Tags in braces also do something: ${T.EVENT_TAGS.map(t => `{${t}}`).join(' ')}. {delay} and {ahead} change the day's progress by half a day on a road.</p>
      <h3>Weather hex flowers</h3>
      <p class="muted small">The flower each climate uses in each season, unless a biome has its own (on its sheet on the Region screen).</p>
      <div class="row wrap"><label class="small">Climate <select class="fl-climate">${T.CLIMATES.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label>
        <span class="chips fl-seasons">${T.SEASONS.map((se, i) => `<button type="button" class="chip fl-season ${i ? '' : 'on'}" data-se="${se}">${se}</button>`).join('')}</span>
        <button type="button" class="small fl-reset">Default for this season</button></div>
      <div class="fl-editor"></div>${HF.movesHtml()}
      <p class="neg err" role="alert"></p>
      <div class="row end"><button type="button" class="reset">Defaults</button><button type="button" class="cancel">Cancel</button><button class="primary">Save</button></div></form>`);
    m.el.querySelector('.modal').classList.add('wide');
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    // a working copy of every climate's flowers; only ones that differ from the default are saved
    const work = Object.fromEntries(T.CLIMATES.map(([c]) => [c, Object.fromEntries(T.SEASONS.map(se => [se, [...(s.flowers[c]?.[se] || T.defaultFlower(c, se))]]))]));
    const fl = { c: 'temperate', se: T.SEASONS[0] };
    f.querySelector('.fl-climate').value = fl.c;
    const ed = HF.flowerEditor(f.querySelector('.fl-editor'), work[fl.c][fl.se], cells => { work[fl.c][fl.se] = cells; });
    const showFl = () => { ed.set(work[fl.c][fl.se]); f.querySelectorAll('.fl-season').forEach(b => b.classList.toggle('on', b.dataset.se === fl.se)); };
    f.querySelector('.fl-climate').onchange = e => { fl.c = e.target.value; showFl(); };
    f.querySelectorAll('.fl-season').forEach(b => { b.onclick = () => { fl.se = b.dataset.se; showFl(); }; });
    f.querySelector('.fl-reset').onclick = () => { work[fl.c][fl.se] = T.defaultFlower(fl.c, fl.se); showFl(); };
    m.el.querySelector('.reset').onclick = async () => {
      if (!await confirmBox('Default tables', 'Put the travel and weather tables and settings back to the defaults?', { yes: 'Reset' })) return;
      await camp.put('meta', { id: 'travel' }, 'Travel tables reset');
      m.close();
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
      m.close();
      toast('Saved.');
    };
  }

  // ---------------------------------------------------------------- events
  root.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    try {
      if (b.matches('.set-out')) { e.preventDefault(); b.disabled = true; await setOut(); }
      else if (b.matches('.travel-today')) { b.disabled = true; await travelToday(); }
      else if (b.matches('.record-day')) { const j = current(); if (j) { const n = await recordDays(j, today(), b.dataset.t); if (n.length) toast(`Travel Day recorded for ${n[0]}.`); } }
      else if (b.matches('.road-checks')) { e.preventDefault(); b.disabled = true; await roadChecks(Math.max(1, Math.min(12, Math.round(+b.form.hours.value || 12)))); }
      else if (b.matches('.apply-check')) { const j = current(); if (j) await applyCheck(j.id, b.dataset.t); }
      else if (b.matches('.adjust')) await adjust(+b.dataset.n);
      else if (b.matches('.stop-journey')) await stopJourney();
      else if (b.matches('.set-weather')) setWeatherDialog();
      else if (b.matches('.clear-weather')) { if (await confirmBox('Clear the weather', `Clear the weather for ${D.shortDate(today())}? The roll stays in the roll log.`, { yes: 'Clear' })) await W.saveDayWeather(camp, today(), null); }
      else if (b.matches('.edit-tables') && owner) editTables();
    } catch (err) { console.error(err); toast(err.message || String(err), { error: true }); draw(); }
  });
  root.addEventListener('change', e => {
    const f = e.target.form;
    if (f?.matches('.plan-form')) {
      if (e.target.name === 'from') state.from = e.target.value;
      else if (e.target.name === 'to') state.to = e.target.value;
      else if (e.target.name === 'rail') state.rail = e.target.checked;
      else if (e.target.name === 'ferry') state.ferry = e.target.checked;
      else if (e.target.classList.contains('party-t')) state.party = new Set([...f.querySelectorAll('.party-t:checked')].map(x => x.value));
      preview();
    } else if (f?.matches('.weather-form') && e.target.name === 'climate') { state.climate = e.target.value === W.climateAt(camp, W.partyPlaceId(camp)).climate ? '' : e.target.value; draw(); }
  });
  root.addEventListener('input', e => {
    if (e.target.name === 'mount' && e.target.form?.matches('.plan-form')) { state.mount = e.target.value; preview(); }
  });
  root.addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    document.activeElement?.blur();
    try {
      if (f.matches('.where-form')) {
        await camp.put('meta', { id: 'party', placeId: f.place.value }, f.place.value ? `The party is at ${W.publicName(camp, f.place.value)}` : 'Where the party is: not set');
        await stockMart();
        state.from = '';
      } else if (f.matches('.weather-form')) {
        await W.rollDayWeather(camp, today(), { climate: f.climate.value });
      } else if (f.matches('.plan-form')) await setOut();
    } catch (err) { console.error(err); toast(err.message || String(err), { error: true }); }
  });

  draw();
  const watched = new Set(['journeys', 'days', 'meta', 'trainers', 'locations', 'gm_locations', 'biomes', 'activities', 'campaigns']);
  return { update: coll => { if (watched.has(coll)) draw(); } };
}
