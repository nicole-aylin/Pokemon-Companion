// Encounters (features 7, 13 and 19): roll an encounter step by step or all at once, keep the
// open encounters with their wild Pokemon, throw balls at them, and roll loot and prize money.
//
// #encounters                     roll an encounter (the Roll tab)
// #encounters/place/<loc:id|biome:id>   the same, with a place picked (from the Region screen)
// #encounters/open                the open encounters
// #encounters/loot                prize money, item drops and stickers
//
// Only the GM (the campaign owner) rolls encounters and adds wild Pokemon: the wild lists are
// theirs (gm_lists, region.js), and players can't read them. Every roll goes to the shared roll
// log; a roll on a place hidden from players says only "a hidden place" there. A rolled encounter
// stays on the GM's screen until they save it, which shares it with everyone in the Open tab. Any
// member can then track it; a ball can only be thrown by a trainer the person can edit (their own,
// or any for the owner), because the catch adds a Pokemon to that trainer.
import { esc, modal, toast, confirmBox } from '../ui.js';
import { newId } from '../backend.js';
import { roll, formatResult } from '../dice.js';
import { load as loadRules } from '../rules.js';
import { effectiveLists, findPlace, fullOf, COLUMNS } from '../region.js';
import * as C from '../characters.js';
import * as E from '../encounters.js';
import { shortDate } from '../days.js';
import { weatherOn } from '../weather.js';
import { weatherLine, weatherOf } from '../travel.js';

const TABS = [['roll', 'Roll'], ['open', 'Open'], ['loot', 'Loot']];
const COL_LABEL = Object.fromEntries(COLUMNS);

export function mount(root, ctx, param = '') {
  const camp = ctx.campaign;
  const me = camp.me.email;
  const setting = camp.record.config?.dex || (camp.record.setting === 'standard' ? 'standard' : 'tasmere');
  const itemSetting = camp.record.config?.items || setting;
  const R = { dex: new Map(), items: new Map(), tables: new Map(), loaded: false, noRules: false };
  const [head, ...rest] = String(param || '').split('/');
  const state = {
    tab: TABS.some(([k]) => k === head) ? head : camp.isOwner ? 'roll' : 'open',
    place: head === 'place' ? rest.join('/') : localStorage.getItem(`utt:enc-place:${camp.id}`) || '',
    party: null,            // Set of trainer ids, or null for everyone
    draft: null,            // the encounter being rolled
    loot: [],               // item results waiting to go into a bag
    lootTable: 'InterestingItem', lootTimes: 1, prize: [],
  };
  let pending = false;

  // ---------------------------------------------------------------- campaign data
  const S = () => E.settingsOf(camp);
  const trainers = () => camp.all('trainers').sort((a, b) => (b.owner === me) - (a.owner === me) || a.name.localeCompare(b.name));
  const canEdit = t => camp.isOwner || t?.owner === me;
  const mine = () => trainers().filter(canEdit);
  const partyIds = () => state.party || new Set(trainers().map(t => t.id));
  const teamOf = tid => camp.all('pokemon').filter(p => p.trainerId === tid && p.place !== 'box');
  const partyAvg = () => E.partyAverage([...partyIds()].flatMap(teamOf));
  const encounters = () => camp.all('encounters').sort((a, b) => (b.at || 0) - (a.at || 0));
  const bag = tid => C.holdings(camp.all('ledger'), tid).items;
  const balls = () => [...R.items].filter(([, row]) => E.ballDieText(row)).map(([name, row]) => ({ name, row, info: E.ballInfo(E.ballDieText(row)) }));
  const P = n => `P${(+n || 0).toLocaleString()}`;

  // Places with a wild list: every route (its own list, else its biome's), then every biome
  function places() {
    const out = [];
    const add = (p, hidden) => { if (p.kind === 'route' || p.biomeId || p.lists) out.push({ value: `loc:${p.id}`, name: p.name, hidden, p }); };
    camp.all('locations').forEach(p => add(p, false));
    if (camp.isOwner) camp.all('gm_locations').forEach(p => add(p, true));
    out.sort((a, b) => (a.p.kind !== 'route') - (b.p.kind !== 'route') || (a.p.number ?? 999) - (b.p.number ?? 999) || a.name.localeCompare(b.name));
    for (const b of camp.all('biomes').sort((a, c) => a.name.localeCompare(c.name))) out.push({ value: `biome:${b.id}`, name: `Biome: ${b.name}`, hidden: false, biome: b });
    return out;
  }
  /** The picked place: { name, publicName, hidden, lists, swarm, dc, source } or null. */
  function placeInfo(value = state.place) {
    const pl = places().find(x => x.value === value);
    if (!pl) return null;
    if (pl.biome) return { value, name: pl.name, publicName: pl.name, hidden: false, lists: fullOf(camp)(pl.biome.id) || pl.biome.lists, swarm: null, dc: null, source: 'biome' };
    const eff = effectiveLists(pl.p, camp.all('biomes'), camp.all('swarms'), fullOf(camp));
    const name = pl.p.name;
    return { value, id: pl.p.id, name, publicName: pl.hidden ? 'a hidden place' : name, hidden: pl.hidden, lists: eff.lists, swarm: eff.swarm,
      dc: pl.p.route?.dc ?? null, source: eff.swarm ? 'swarm' : eff.source, biome: eff.biome };
  }

  // ---------------------------------------------------------------- rules data
  async function loadData() {
    try {
      const data = await loadRules(camp);
      R.dex.clear(); R.items.clear();
      for (const e of data.entries) {
        if (e.kind === `pokemon-${setting}`) R.dex.set(e.name, e.row);
        else if (e.kind === `item-${itemSetting}` && !/Pricing|Travel Costs|Other Tables/i.test(e.section) && (C.teraOn(camp) || !/^Tera Orb$/i.test(e.name))) R.items.set(e.name, { ...e.row, _section: e.section });
      }
      R.tables = E.tablesFrom(data.entries);
      R.noRules = false;
    } catch { R.noRules = true; }
    R.loaded = true;
    draw(true);
  }

  // ---------------------------------------------------------------- rolling and the roll log
  /** Rolls plain table dice through d(sides, why), then logs them as one roll. Returns fn's result. */
  async function logged(why, fn) {
    const rec = E.recorder(roll);
    const out = fn(rec.d);
    if (rec.rolls.length) {
      const last = rec.rolls[rec.rolls.length - 1].r.total;
      await camp.addRoll({ expr: rec.rolls.map(x => `d${x.sides}`).join(', '), result: { terms: rec.rolls.map(x => x.r.terms[0]), total: last },
        why: typeof why === 'function' ? why(out) : why, encounter: true });
    }
    return out;
  }
  const where = d => (d?.place ? ` (${d.place.publicName})` : '');

  function newDraft() {
    const place = placeInfo();
    return { id: newId(), place, steps: {}, band: null, mode: null, plan: null, wild: [], wildError: '', at: Date.now() };
  }

  async function rollCheck(d) {
    const dc = +root.querySelector('.dc')?.value || d.place?.dc || S().dc;
    const n = await logged(x => `Encounter check${where(d)}: d20 ${x} vs DC ${dc} → ${E.checkPasses(x, dc) ? 'an encounter' : 'nothing'}`, r => r(20, 'check'));
    d.steps.check = { label: 'Encounter check', roll: n, sides: 20, text: E.checkPasses(n, dc) ? `${n} vs DC ${dc}: an encounter` : `${n} vs DC ${dc}: nothing this time`, pass: E.checkPasses(n, dc), dc };
    return d.steps.check.pass;
  }

  async function rollWho(d) {
    const chain = await logged(x => `Encounter Who${where(d)}: ${x[0].roll} → ${E.whoFor(x[0].roll).text}`, r => (R.tables.has('who') ? E.rollTable(R.tables, 'Who', r) : [{ table: 'Who', sides: 12, roll: r(12, 'who'), text: '' }]));
    const who = E.whoFor(chain[0].roll);
    d.steps.who = { label: 'Who', roll: chain[0].roll, sides: 12, text: chain[0].text || who.text, who };
  }

  async function rollD10(d, key, label, table) {
    const chain = await logged(x => `Encounter ${label}${where(d)}: ${x[0].roll} → ${x[0].text}`, r => E.rollTable(R.tables, table, r));
    d.steps[key] = { label, roll: chain[0].roll, sides: chain[0].sides, text: chain[0].text };
  }

  async function rollItem(d) {
    const chain = await logged(x => `Encounter interesting item${where(d)}: ${x.map(c => `${c.table} ${c.roll}`).join(' → ')} → ${x[x.length - 1].text}`, r => E.rollTable(R.tables, 'InterestingItem', r));
    const last = chain[chain.length - 1];
    d.steps.item = { label: 'Interesting item', roll: chain[0].roll, sides: chain[0].sides, text: E.resultItem(last.text).name || last.text, chain, item: E.resultItem(last.text) };
  }

  async function rollDifficulty(d) {
    const s = S();
    const n = await logged(x => `Encounter difficulty${where(d)}: 2d6 ${x} → ${E.bandFor(x, s).label}`, r => r(6, 'difficulty') + r(6, 'difficulty'));
    d.band = E.bandFor(n, s);
    d.steps.difficulty = { label: 'Difficulty', roll: n, sides: '2d6', text: `${d.band.label} (${d.band.exp} battle)` };
  }

  /** Picks the species and rolls its sheets. column: from Who, or the rarity d6 for a wild-only roll. */
  async function rollWild(d, column) {
    d.wild = []; d.wildError = '';
    const place = d.place;
    if (!place) { d.wildError = 'Pick a place with a wild Pokemon list first.'; return; }
    let species, marks = '';
    if (place.swarm) {
      species = place.swarm.species;
      d.steps.which = { label: 'Which Pokemon', roll: null, text: `${species}: the swarm replaces this route's list` };
    } else {
      const pick = await logged(x => `Encounter Pokemon${where(d)}: ${COL_LABEL[column]} d6 ${x.rolls.join(', ')} → ${x.species || 'none'}`,
        r => E.pickWild(place.lists, column, r));
      if (!pick.species) { d.wildError = pick.error; d.steps.which = { label: 'Which Pokemon', roll: null, text: pick.error }; return; }
      species = pick.species; marks = pick.marks;
      d.steps.which = { label: 'Which Pokemon', roll: pick.rolls[pick.rolls.length - 1], sides: 6,
        text: `${COL_LABEL[column]}: ${species}${marks ? ` ${marks}` : ''}${pick.rolls.length > 1 ? ` (blank rows rerolled: ${pick.rolls.join(', ')})` : ''}` };
    }
    const row = R.dex.get(species);
    if (!row) { d.wildError = `${species} isn't in this campaign's dex, so there's no sheet to roll.`; return; }
    if (!d.mode) d.mode = place.swarm || E.livesInGroups(row) ? 'number' : await logged(x => `Encounter: Rank or Number? d2 ${x === 1 ? '1 (Rank)' : '2 (Number)'}`, r => (r(2, 'rank or number') === 1 ? 'rank' : 'number'));
    if (!d.band) await rollDifficulty(d);
    d.avg = partyAvg();
    d.plan = E.plan(d.band, d.mode, d.avg);
    await genWild(d, species, d.plan.count, d.plan.rank);
  }

  async function genWild(d, species, count, rank) {
    const row = R.dex.get(species);
    for (let i = 0; i < count; i++) {
      const { wild, log } = await logged(`New wild ${species}, Rank ${rank}${count > 1 ? ` (${i + 1} of ${count})` : ''}${where(d)}`, r => E.generate(row, rank, r, { tera: C.teraOn(camp) }));
      wild.log = log;
      d.wild.push(wild);
    }
  }

  async function rollAll() {
    const d = state.draft = newDraft();
    if (!(await rollCheck(d))) { draw(true); return; }
    await rollRest(d);
  }
  async function rollRest(d) {
    await rollWho(d);
    for (const [key, label, table] of E.D10_STEPS) await rollD10(d, key, label, table);
    await rollItem(d);
    await rollDifficulty(d);
    if (d.steps.who.who.pokemon) await rollWild(d, d.steps.who.who.column);
    draw(true);
  }

  async function wildOnly() {
    const d = state.draft = newDraft();
    const n = await logged(x => `Wild Pokemon${where(d)}: rarity d6 ${x} → ${COL_LABEL[E.rarityFor(x)]}`, r => r(6, 'rarity'));
    const column = E.rarityFor(n);
    d.steps.rarity = { label: 'Rarity', roll: n, sides: 6, text: COL_LABEL[column], column };
    await rollDifficulty(d);
    await rollWild(d, column);
    draw(true);
  }

  /** Rerolls one step of the draft; Who, Difficulty and Rank-or-Number roll the Pokemon again. */
  async function reroll(key) {
    const d = state.draft;
    if (!d) return;
    d.place = d.place || placeInfo();
    const column = () => d.steps.rarity?.column || d.steps.who?.who.column;
    if (key === 'check') { if (await rollCheck(d) && !d.steps.who) await rollRest(d); }
    else if (key === 'who') { await rollWho(d); d.mode = null; if (d.steps.who.who.pokemon) await rollWild(d, column()); else { d.wild = []; delete d.steps.which; } }
    else if (key === 'item') await rollItem(d);
    else if (key === 'difficulty') { await rollDifficulty(d); if (column()) await rollWild(d, column()); }
    else if (key === 'rarity') { delete d.steps.rarity; return wildOnly(); }
    else if (key === 'which') { if (column() || d.place?.swarm) await rollWild(d, column()); }
    else {
      const s = E.D10_STEPS.find(x => x[0] === key);
      if (s) await rollD10(d, ...s);
    }
    draw(true);
  }

  async function saveDraft() {
    const d = state.draft;
    if (!d) return;
    const who = d.steps.who?.text || (d.steps.rarity ? 'A wild Pokemon' : 'An encounter');
    const enc = {
      id: d.id, gameDate: camp.today(), placeId: d.place?.id || null, placeName: d.place?.publicName || '', hidden: !!d.place?.hidden,
      steps: Object.entries(d.steps).map(([key, s]) => ({ key, label: s.label, roll: s.roll ?? null, sides: s.sides ?? null, text: s.text })),
      band: d.band ? { key: d.band.key, label: d.band.label, exp: d.band.exp } : null, mode: d.mode, partyAvg: d.avg ?? null,
      wild: d.wild.map(w => { const { log, ...rest } = w; return rest; }), status: 'open', by: me, at: Date.now(), title: who,
      // the day's weather carries into the battle (Rules/08, Rules/14; feature 38)
      weather: (() => { const w = weatherOn(camp, camp.today()); return w ? { key: w.key, label: w.label, battle: w.battle || '', obscure: w.obscure || '' } : null; })(),
    };
    await camp.put('encounters', enc, `Encounter: ${who}${enc.placeName ? ` at ${enc.placeName}` : ''}`);
    await markSeen(d.wild.map(w => w.species));
    state.draft = null; state.tab = 'open';
    toast('Saved. Everyone can see it in the Open tab.');
    draw(true);
  }

  /** Marks species seen in the Pokedex of every party trainer this person can edit. */
  async function markSeen(species) {
    const list = [...new Set(species.filter(Boolean))];
    if (!list.length) return;
    for (const id of partyIds()) {
      const t = camp.get('trainers', id);
      if (!canEdit(t)) continue;
      const seen = t.dex?.seen || [];
      const add = list.filter(s => !seen.includes(s) && !(t.dex?.caught || []).includes(s));
      if (add.length) await camp.put('trainers', { ...t, dex: { seen: [...seen, ...add], caught: t.dex?.caught || [] } }, `Pokedex: seen ${add.join(', ')}`);
    }
  }

  // ---------------------------------------------------------------- drawing
  function draw(force = false) {
    const el = document.activeElement;
    if (!force && el && root.contains(el) && el.matches('input, textarea, select')) { pending = true; return; }
    pending = false;
    root.innerHTML = `<section class="card">
      <header class="row wrap"><h1>Encounters</h1><span class="spacer"></span>
        <button class="settings small">${camp.isOwner ? 'Settings' : 'Table settings'}</button></header>
      <div class="chips" role="tablist">${TABS.map(([k, l]) => `<button class="chip tab ${state.tab === k ? 'on' : ''}" data-tab="${k}" role="tab" aria-selected="${state.tab === k}">${l}${k === 'open' ? ` <span class="badge muted">${encounters().filter(e => e.status === 'open').length}</span>` : ''}</button>`).join('')}</div>
      ${R.noRules ? '<p class="note warn-note small">This campaign has no rules data, so there are no roll tables, dex or items. The owner can load it on the Rules screen.</p>'
        : R.loaded && !R.tables.size ? '<p class="note warn-note small">The campaign\'s rules data is older than the roll tables. The owner can rebuild it (python app/tools/build_data.py) and load App-Import/rules-data.json again on the Rules screen.</p>' : ''}
    </section>
    ${state.tab === 'roll' ? rollTab() : state.tab === 'open' ? openTab() : lootTab()}
    <datalist id="dl-enc-species">${[...R.dex.keys()].sort().map(n => `<option value="${esc(n)}">`).join('')}</datalist>
    <datalist id="dl-enc-items">${[...R.items.keys()].sort().map(n => `<option value="${esc(n)}">`).join('')}</datalist>`;
  }

  // ---------------------------------------------------------------- the Roll tab
  function rollTab() {
    if (!camp.isOwner) return `<section class="card"><p>Only the GM rolls encounters, because the wild Pokemon lists are theirs. When they save one, it shows in the <button class="link tab" data-tab="open">Open</button> tab, where you can battle and catch.</p></section>`;
    const pl = placeInfo();
    const all = places();
    const ids = partyIds();
    const avg = partyAvg();
    const s = S();
    return `<section class="card enc-setup">
      <div class="two">
        <label>Where <select class="place" aria-label="Place">
          <option value="">Pick a route or biome…</option>
          ${all.map(x => `<option value="${esc(x.value)}" ${x.value === state.place ? 'selected' : ''}>${esc(x.name)}${x.hidden ? ' 🔒' : ''}</option>`).join('')}</select></label>
        <label>Encounter DC <input type="number" class="dc" min="1" max="30" value="${esc(pl?.dc ?? s.dc)}" inputmode="numeric"></label>
      </div>
      ${pl ? `<p class="small muted">${pl.swarm ? `<span class="badge warn">Swarm</span> ${esc(pl.swarm.species)} replaces this route's list.` : pl.lists ? `Wild list: ${pl.source === 'route' ? 'this route\'s own' : pl.source === 'biome' ? `the ${esc(pl.biome?.name || 'biome')} biome's` : 'the biome\'s'}.` : '<span class="warn-text">This place has no wild Pokemon list. Give it a biome on the Region screen.</span>'}
        ${pl.hidden ? ' <span class="badge warn">🔒 Hidden</span> The roll log says "a hidden place".' : ''}</p>` : ''}
      <fieldset class="choices party"><legend>Party <span class="muted small">(average Rank ${avg ?? '—'})</span></legend>
        <div class="row wrap">${trainers().map(t => `<label class="check"><input type="checkbox" class="party-t" value="${esc(t.id)}" ${ids.has(t.id) ? 'checked' : ''}> ${esc(t.name)}</label>`).join('') || '<span class="muted small">No trainers yet: Rank comes out as if the party were Rank 1.</span>'}</div></fieldset>
      ${(() => { const w = weatherOn(camp, camp.today()); return `<p class="small">${w ? `Today: ${esc(weatherLine(w))}.` : '<span class="muted">Today\'s weather isn\'t rolled yet</span> (<a href="#travel">Travel</a>).'}</p>`; })()}
      <div class="row wrap"><button class="primary roll-all" ${R.tables.size ? '' : 'disabled'}>Roll an encounter</button>
        <button class="wild-only" ${pl?.lists || pl?.swarm ? '' : 'disabled'}>Wild Pokemon only</button>
        <span class="spacer"></span>${state.draft ? '<button class="clear-draft small">Clear</button>' : ''}</div>
      <p class="muted small">"Roll an encounter" makes the DC check, then Who (d12), What, Where, Why and Reaction (d10 each), an interesting item (d100), the 2d6 difficulty and, for a Pokemon, which one and its sheet. "Wild Pokemon only" skips to the Pokemon with the rarity d6.</p>
    </section>
    ${state.draft ? draftCard(state.draft) : ''}`;
  }

  function stepRow(key, st, { reroll = true } = {}) {
    return `<li class="enc-step"><span class="tname">${esc(st.label)}</span>
      ${st.roll !== null && st.roll !== undefined ? `<span class="face" title="${esc(st.sides ? (String(st.sides).includes('d') ? st.sides : `d${st.sides}`) : '')}">${esc(st.roll)}</span>` : ''}
      <span class="txt">${esc(st.text)}</span>
      ${reroll ? `<button class="icon reroll" data-k="${esc(key)}" aria-label="Reroll ${esc(st.label)}" title="Reroll">↻</button>` : ''}
      ${key === 'item' && st.item?.name ? `<button class="small to-loot" data-name="${esc(st.item.name)}" data-note="${esc(st.item.note || '')}">To loot</button>` : ''}</li>`;
  }

  function draftCard(d) {
    const order = ['check', 'rarity', 'who', 'what', 'where', 'why', 'reaction', 'item', 'difficulty', 'which'];
    const steps = order.filter(k => d.steps[k]).map(k => stepRow(k, d.steps[k])).join('');
    const failed = d.steps.check && !d.steps.check.pass;
    return `<section class="card enc-draft">
      <h2>${failed ? 'No encounter' : esc(d.steps.who?.text || (d.steps.rarity ? 'A wild Pokemon' : 'Encounter'))}</h2>
      <p class="muted small">${d.place ? esc(d.place.name) : 'No place picked'} · ${esc(shortDate(camp.today()))}</p>
      <ol class="plain enc-steps">${steps}</ol>
      ${failed ? '<div class="row wrap"><button class="roll-anyway">Roll one anyway</button></div>' : ''}
      ${d.band && (d.steps.who?.who.pokemon || d.steps.rarity) ? `<div class="row wrap mode-row"><span>Difficulty sets</span>
        <span class="chips" role="radiogroup" aria-label="What the difficulty sets">${['rank', 'number'].map(m => `<button class="chip mode ${d.mode === m ? 'on' : ''}" data-m="${m}" role="radio" aria-checked="${d.mode === m}">${m === 'rank' ? 'Rank' : 'Number'}</button>`).join('')}</span>
        ${d.plan ? `<span class="muted small">${d.plan.count} × Rank ${d.plan.rank} (party average ${d.avg ?? '— (taken as 1)'}).</span>` : ''}</div>` : ''}
      ${d.wildError ? `<p class="warn-text small">${esc(d.wildError)}</p>` : ''}
      ${d.wild.length ? `<ul class="plain wild-list">${d.wild.map(w => wildSummary(w, true)).join('')}</ul>` : ''}
      ${!failed ? `<div class="row end"><button class="primary save-draft">Save encounter</button></div>` : ''}
    </section>`;
  }

  function wildSummary(w, withLog = false) {
    return `<li class="wild"><div><strong>${esc(w.species)}</strong>${w.shiny ? ' ✨' : ''} <span class="badge">Rank ${esc(w.rank)}</span>
      ${(w.types || []).map(t => `<span class="badge type">${esc(t)}</span>`).join('')}</div>
      <div class="small muted">${[w.gender, w.nature, w.ability, w.size, w.randomSkill && `Skills: ${w.speciesSkill || '—'}, ${w.randomSkill}`, w.teraType && `Tera ${w.teraType}`, w.eggMoves && `${w.eggMoves} egg move${w.eggMoves > 1 ? 's' : ''}`, `Catch Die ${w.catchDie || '?'}`].filter(Boolean).map(esc).join(' · ')}</div>
      ${withLog && w.log ? `<details class="small"><summary>Rolls</summary>${w.log.map(esc).join('<br>')}</details>` : ''}</li>`;
  }

  // ---------------------------------------------------------------- the Open tab
  function openTab() {
    const list = encounters();
    const open = list.filter(e => e.status === 'open');
    const past = list.filter(e => e.status !== 'open').slice(0, 12);
    return `${open.length ? open.map(encCard).join('') : `<p class="card muted">No open encounters. ${camp.isOwner ? 'Roll one on the Roll tab, or add a wild Pokemon by hand.' : 'The GM rolls them.'}</p>`}
      ${camp.isOwner ? '<section class="card"><div class="row wrap"><button class="add-wild-enc">Add a wild Pokemon by hand</button></div></section>' : ''}
      ${past.length ? `<section class="card"><h2>Past encounters</h2><ul class="plain place-list">${past.map(e => `<li class="row wrap"><span>${esc(encTitle(e))}</span>
        <span class="muted small">${esc(shortDate(e.gameDate || ''))} · ${e.wild.map(w => `${esc(w.species)}${w.outcome ? ` (${esc(w.outcome)})` : ''}`).join(', ') || 'no Pokemon'}</span>
        <span class="spacer"></span><button class="small reopen" data-id="${esc(e.id)}">Reopen</button></li>`).join('')}</ul></section>` : ''}`;
  }

  const encTitle = e => `${e.title || 'Encounter'}${e.placeName ? ` · ${e.hidden && camp.isOwner ? findPlace(camp, e.placeId)?.name || e.placeName : e.placeName}` : ''}`;

  function encCard(e) {
    const left = e.wild.filter(w => !w.outcome);
    const exp = e.band ? E.EXP[e.band.exp] : null;
    return `<section class="card enc" data-id="${esc(e.id)}">
      <header class="row wrap"><h2>${esc(encTitle(e))}</h2>${e.hidden ? '<span class="badge warn">🔒 Hidden place</span>' : ''}<span class="spacer"></span>
        <span class="muted small">${esc(shortDate(e.gameDate || ''))}</span></header>
      ${e.steps?.length ? `<details class="small"><summary>${esc(e.steps.filter(s => ['what', 'where', 'why', 'reaction'].includes(s.key)).map(s => s.text).join(' · ') || 'Rolls')}</summary>
        <ol class="plain enc-steps">${e.steps.map(s => stepRow(s.key, s, { reroll: false })).join('')}</ol></details>` : ''}
      ${e.weather?.battle || e.weather?.obscure ? `<p class="small">${esc(weatherOf(e.weather.key).icon)} ${esc(e.weather.label)}: the battle starts in ${e.weather.battle ? `<strong>${esc(e.weather.battle)}</strong>` : 'no weather'}${e.weather.obscure ? `, with ${esc(e.weather.obscure)} Obscurement` : ''} (Rules/14).</p>` : ''}
      ${e.band ? `<p class="small"><span class="badge">${esc(e.band.label)}</span> ${esc(e.band.exp)} battle: ${exp[0]} EXP on a win, ${exp[1]} on a loss or draw, +${exp[2]} for each enemy Pokemon beyond the party's (Rules/05).</p>` : ''}
      ${e.wild.length ? `<ul class="plain wild-list">${e.wild.map(w => wildRow(e, w)).join('')}</ul>` : '<p class="muted small">No wild Pokemon in this encounter.</p>'}
      <div class="row wrap">${camp.isOwner ? `<button class="small add-wild" data-id="${esc(e.id)}">Add a wild Pokemon</button>` : ''}<span class="spacer"></span>
        ${left.length ? `<a class="button-like small" href="#battles/new/${esc(e.id)}">Battle…</a>` : ''}<button class="small close-enc" data-id="${esc(e.id)}">${left.length ? 'End the encounter' : 'Done'}</button>
        ${camp.isOwner || e.by === me ? `<button class="small danger del-enc" data-id="${esc(e.id)}">Delete</button>` : ''}</div>
    </section>`;
  }

  function wildRow(e, w) {
    const max = +w.maxHealth || C.pokemonMaxHealth(w);
    const cur = +w.health;
    const pct = max ? Math.max(0, Math.min(100, (cur / max) * 100)) : 0;
    const hm = E.healthMod(cur, max);
    const done = !!w.outcome;
    const by = w.caughtBy ? camp.get('trainers', w.caughtBy) : null;
    return `<li class="wild ${done ? 'done' : ''}" data-e="${esc(e.id)}" data-w="${esc(w.wid)}">
      ${wildSummary(w).replace(/^<li class="wild">|<\/li>$/g, '')}
      ${done ? `<p><span class="badge ${w.outcome === 'caught' ? 'safe' : 'muted'}">${esc(w.outcome === 'caught' ? `Caught${by ? ` by ${by.name}` : ''}` : w.outcome === 'fled' ? 'Fled' : 'Defeated')}</span>
        ${w.outcome === 'caught' && by ? `<a href="#team/${esc(by.id)}">Open ${esc(by.name)}'s Pokemon</a>` : `<button class="small undo-out">Back in the encounter</button>`}</p>` : `
      <div class="health-row row wrap"><span class="hbar ${cur <= 0 ? 'out' : pct <= 33 ? 'low' : ''}"><span style="width:${pct}%"></span></span>
        <button class="icon hp" data-d="-1" aria-label="1 damage">−</button>
        <input type="number" class="w-health pts" value="${esc(cur)}" min="${C.pokemonDeathAt(w)}" max="${max}" aria-label="${esc(w.species)} Health" inputmode="numeric">
        <button class="icon hp" data-d="1" aria-label="Heal 1">+</button><span class="small muted">of ${max}</span>
        <span class="small ${hm.cannot ? 'warn-text' : ''}">${hm.cannot ? 'Above 75%: can\'t be caught yet' : `Catch modifier +${hm.mod}`}</span></div>
      <div class="status-row row wrap">${(w.status || []).map(s => `<span class="badge status">${esc(s)} <button class="icon w-unstatus" data-s="${esc(s)}" aria-label="Remove ${esc(s)}">×</button></span>`).join('')}
        <select class="w-status small" aria-label="Add a status condition"><option value="">+ Status</option>${C.STATUSES.filter(s => !(w.status || []).includes(s)).map(s => `<option>${esc(s)}</option>`).join('')}</select>
        <label class="check small"><input type="checkbox" class="w-boss" ${w.boss ? 'checked' : ''}> Boss (+2)</label></div>
      <div class="row wrap"><button class="primary small throw">Throw a ball</button><span class="spacer"></span>
        <button class="small out" data-o="defeated">Defeated</button><button class="small out" data-o="fled">Fled</button><button class="icon small rm-wild" aria-label="Take ${esc(w.species)} out of the encounter">×</button></div>`}
    </li>`;
  }

  async function changeWild(eid, wid, fn, label) {
    const e = camp.get('encounters', eid);
    const w = e?.wild.find(x => x.wid === wid);
    if (!w) return;
    fn(w, e);
    await camp.put('encounters', e, `${w.species}: ${label}`);
  }

  function addWildForm(eid) {
    const m = modal('Add a wild Pokemon', `<form class="form">
      <label>Species <input name="species" list="dl-enc-species" required autocomplete="off" maxlength="60"></label>
      <div class="two"><label>Rank <input name="rank" type="number" min="1" max="10" value="${esc(partyAvg() || 1)}" inputmode="numeric"></label>
        <label>How many <input name="count" type="number" min="1" max="6" value="1" inputmode="numeric"></label></div>
      <p class="muted small">Rolls its sheet as Rules/04 says (the rolls go to the log).</p>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Add</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    f.onsubmit = async ev => {
      ev.preventDefault();
      const name = [...R.dex.keys()].find(k => k.toLowerCase() === f.species.value.trim().toLowerCase());
      if (!name) { toast(`${f.species.value} isn't in this campaign's dex.`, { error: true }); return; }
      const rank = Math.max(1, Math.min(10, +f.rank.value || 1)), count = Math.max(1, Math.min(6, +f.count.value || 1));
      const d = { wild: [], place: null };
      await genWild(d, name, count, rank);
      const e = eid ? camp.get('encounters', eid) : { id: newId(), gameDate: camp.today(), placeId: null, placeName: '', hidden: false, steps: [], band: null, mode: null, partyAvg: null, wild: [], status: 'open', by: me, at: Date.now(), title: `Wild ${name}` };
      e.wild.push(...d.wild.map(w => { const { log, ...r } = w; return r; }));
      await camp.put('encounters', e, `Encounter: added ${count > 1 ? `${count} × ` : ''}${name}`);
      await markSeen([name]);
      m.close();
      state.tab = 'open'; draw(true);
    };
  }

  // ---------------------------------------------------------------- throwing a ball (feature 13)
  function throwForm(eid, wid) {
    const e = camp.get('encounters', eid);
    const w = e?.wild.find(x => x.wid === wid);
    if (!w) return;
    const ts = mine();
    if (!ts.length) { toast('You need a trainer of your own to throw a ball. Add one on the Team screen.', { error: true }); return; }
    const all = balls();
    const extraDefault = e.wild.filter(x => x.wid !== wid && !x.outcome && +x.health > 0).length;
    const m = modal(`Throw a ball at ${w.species}`, `<form class="form throw-form">
      <div class="two"><label>Thrower <select name="t">${ts.map(t => `<option value="${esc(t.id)}">${esc(t.name)} (Level ${+t.level || 0})</option>`).join('')}</select></label>
        <label>Ball <select name="ball"></select></label></div>
      <div class="ball-extra"></div>
      <div class="two"><label>More conscious enemy Pokemon <input name="extra" type="number" min="0" max="10" value="${extraDefault}" inputmode="numeric"></label>
        <label>Other modifier <input name="other" type="number" min="-10" max="10" value="0" inputmode="numeric"></label></div>
      <label>How it's caught <select name="how"><option value="roleplay">Through roleplay (2 Friendship)</option><option value="unfriendly">Aggressively (0 Friendship)</option></select></label>
      <p class="odds small"></p>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary go">Throw</button></div></form>
      <div class="throw-result" aria-live="polite"></div>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;

    const fillBalls = () => {
      const have = bag(f.t.value);
      const inBag = all.filter(b => (have.get(b.name) || 0) > 0);
      f.ball.innerHTML = (inBag.length ? `<optgroup label="In the bag">${inBag.map(b => `<option value="bag:${esc(b.name)}">${esc(b.name)} ×${have.get(b.name)}</option>`).join('')}</optgroup>` : '')
        + `<optgroup label="Not from the bag (nothing is taken)">${all.map(b => `<option value="free:${esc(b.name)}">${esc(b.name)}</option>`).join('')}</optgroup>`;
      if (!all.length) f.ball.innerHTML = '<option value="free:Pokeball">Pokeball (d4)</option>';
    };
    const ballOf = () => {
      const name = f.ball.value.replace(/^\w+:/, '');
      return all.find(b => b.name === name) || { name, row: {}, info: E.ballInfo('d4') };
    };
    const fillExtra = () => {
      const b = ballOf().info;
      f.querySelector('.ball-extra').innerHTML = b.auto ? '<p class="small">Automatic catch.</p>'
        : b.cond ? `<label class="check"><input type="checkbox" name="cond"> Its condition is met (${esc(b.cond)}): ${esc(b.condText)}</label>`
        : b.graduated === 'timer' ? `<label>Rounds of battle so far <input name="rounds" type="number" min="0" max="30" value="0" inputmode="numeric"></label>`
        : b.graduated === 'steps' ? `<label>Ball die <select name="step">${b.steps.map(([die, txt]) => `<option value="${esc(die)}">${esc(die)}: ${esc(txt)}</option>`).join('')}</select></label>`
        : `<p class="small muted">${esc(b.base)}</p>`;
    };
    const plan = () => {
      const t = camp.get('trainers', f.t.value);
      const b = ballOf();
      const i = b.info;
      const die = i.auto ? null : i.cond && f.cond?.checked ? i.cond : i.graduated === 'timer' ? E.timerDie(i, f.rounds?.value) : i.graduated === 'steps' ? f.step?.value || i.base : i.base;
      const mods = E.catchMods(w, { extra: +f.extra.value || 0, other: +f.other.value || 0 });
      const level = +t?.level || 0;
      const trainerExpr = die ? `${die} + ${level}` : '';
      const tot = (+w.rank || 1) + mods.total;
      const pokeExpr = `${E.catchDieExpr(w.catchDie)} ${tot < 0 ? '-' : '+'} ${Math.abs(tot)}`;
      return { t, b, die, mods, trainerExpr, pokeExpr, level, fromBag: f.ball.value.startsWith('bag:') };
    };
    const showOdds = () => {
      const p = plan();
      const go = f.querySelector('.go');
      go.disabled = p.mods.cannot;
      f.querySelector('.odds').innerHTML = p.mods.cannot ? '<span class="warn-text">Its Health is above 75%, so it can\'t be caught yet (Rules/04).</span>'
        : p.b.info.auto ? 'Automatic catch.'
        : `${esc(p.t?.name || 'Trainer')}: <strong>${esc(p.trainerExpr)}</strong> vs ${esc(w.species)}: <strong>${esc(p.pokeExpr)}</strong> (Catch Die ${esc(w.catchDie || 'd10?')}, Rank ${esc(w.rank)}${p.mods.parts.filter(x => x[1]).map(([l, v]) => `, ${esc(l)} ${v > 0 ? '+' : ''}${v}`).join('')}). About <strong>${Math.round(E.catchChance(p.trainerExpr, p.pokeExpr) * 100)}%</strong> to catch.`;
    };
    fillBalls(); fillExtra(); showOdds();
    f.t.onchange = () => { fillBalls(); fillExtra(); showOdds(); };
    f.ball.onchange = () => { fillExtra(); showOdds(); };
    f.addEventListener('input', showOdds);
    f.addEventListener('change', showOdds);

    f.onsubmit = async ev => {
      ev.preventDefault();
      const p = plan();
      if (p.mods.cannot) return;
      f.querySelector('.go').disabled = true;
      try {
        let caught, line;
        if (p.b.info.auto) {
          caught = true; line = `${p.t.name} throws a ${p.b.name} at ${w.species}: automatic catch.`;
          await camp.addRoll({ expr: '—', result: { terms: [], total: 0 }, why: line, encounter: true });
        } else {
          const tr = roll(p.trainerExpr), pr = roll(p.pokeExpr);
          caught = tr.total >= pr.total;
          line = `${p.t.name}'s ${p.b.name} ${tr.total} vs ${w.species} ${pr.total}: ${caught ? 'caught!' : 'it broke free'}`;
          await camp.addRoll({ expr: p.trainerExpr, result: tr, why: `${p.t.name} throws a ${p.b.name} at ${w.species}`, encounter: true });
          await camp.addRoll({ expr: p.pokeExpr, result: pr, why: `${w.species} resists capture → ${caught ? 'caught' : 'breaks free'}`, encounter: true });
          line += ` (${formatResult(tr)} vs ${formatResult(pr)})`;
        }
        if (p.fromBag) {
          await camp.put('ledger', { id: newId(), at: Date.now(), by: me, gameDate: C.gameDate(camp), holder: p.t.id, item: p.b.name, qty: -1, money: 0, reason: 'used', note: `Thrown at a wild ${w.species}` });
        }
        let msg = `<p class="${caught ? 'ok-text' : 'warn-text'}"><strong>${caught ? 'Caught!' : 'It broke free.'}</strong> ${esc(line)}</p>`;
        if (caught) {
          const pk = await catchIt(eid, wid, p.t, p.b, f.how.value);
          msg += `<p>${esc(w.species)} joined ${esc(p.t.name)}'s ${esc(pk.place === 'box' ? 'box' : 'team')}. <a href="#team/${esc(p.t.id)}">Open the sheet</a> to give it a nickname and moves.</p>`;
          f.hidden = true;
        } else {
          fillBalls(); showOdds();
          f.querySelector('.go').textContent = 'Throw again';
        }
        m.el.querySelector('.throw-result').innerHTML = msg;
      } catch (err) {
        console.error(err); toast(err.message || String(err), { error: true });
      } finally { f.querySelector('.go').disabled = false; }
    };
  }

  async function catchIt(eid, wid, t, ball, how) {
    const e = camp.get('encounters', eid);
    const w = e.wild.find(x => x.wid === wid);
    const team = camp.all('pokemon').filter(p => p.trainerId === t.id && p.place !== 'box');
    const friendship = (C.STARTING_FRIENDSHIP[how] ?? 2) + E.ballFriendship(ball.row);
    const pk = { id: newId(), ...E.toSheet(w, t, { friendship, place: team.length < 6 ? 'team' : 'box', heal: E.ballHeals(ball.row) }) };
    pk.notes = [pk.notes, `Caught in a ${ball.name}${e.placeName ? ` at ${e.placeName}` : ''}, ${shortDate(camp.today())}.`].filter(Boolean).join(' ');
    await camp.put('pokemon', pk, `${t.name} caught ${w.species}`);
    w.outcome = 'caught'; w.caughtBy = t.id; w.pokemonId = pk.id;
    await camp.put('encounters', e, `${w.species}: caught by ${t.name}`);
    const fresh = camp.get('trainers', t.id);
    const dex = fresh.dex || { seen: [], caught: [] };
    if (!(dex.caught || []).includes(w.species)) {
      await camp.put('trainers', { ...fresh, dex: { seen: [...new Set([...(dex.seen || []), w.species])], caught: [...(dex.caught || []), w.species] } }, `Caught ${w.species}`);
    }
    return pk;
  }

  // ---------------------------------------------------------------- the Loot tab (feature 19)
  function lootTab() {
    const ts = mine();
    const s = S();
    const tables = [...R.tables.values()].filter(t => !['who', 'what', 'where', 'why', 'reaction'].includes(t.name.toLowerCase())).sort((a, b) => a.name.localeCompare(b.name));
    const holders = [...ts.map(t => [t.id, t.name]), ['stash', 'Party stash']];
    return `<section class="card"><h2>Prize money</h2>
      <p class="muted small">After a win against a trainer, each winner rolls ${esc(E.prizeLabel(s))}. ⚠️ The rules give no prize money for a single battle, so this uses the Trainer Battles funds of Rules/08. The owner can change it in Settings.</p>
      ${ts.length ? `<form class="form prize-form"><div class="row wrap">${ts.map(t => `<label class="check"><input type="checkbox" name="w" value="${esc(t.id)}" ${t.owner === me ? 'checked' : ''}> ${esc(t.name)} (Level ${+t.level || 0})</label>`).join('')}</div>
        <div class="row wrap"><input name="from" placeholder="Beaten trainer (optional)" maxlength="60" aria-label="Beaten trainer"><button class="primary">Roll prize money</button></div></form>
        ${state.prize.length ? `<ul class="plain small">${state.prize.map(p => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}` : '<p class="muted">You have no trainer to pay. Add one on the Team screen.</p>'}
    </section>
    <section class="card"><h2>Item drops</h2>
      <form class="row wrap loot-form"><label>Table <select name="table">${tables.map(t => `<option value="${esc(t.name)}" ${t.name === state.lootTable ? 'selected' : ''}>${esc(t.name.replace(/([a-z])([A-Z])/g, '$1 $2'))} (d${t.sides})</option>`).join('')}</select></label>
        <label>Times <input name="times" type="number" min="1" max="10" value="${esc(state.lootTimes)}" class="pts" inputmode="numeric"></label>
        <button class="primary" ${tables.length ? '' : 'disabled'}>Roll</button></form>
      <p class="muted small">Interesting Item names a second table and rolls it. Pickup and Pickup (official) are the ability's tables. Check each result, then add it to a bag.</p>
      ${state.loot.length ? `<ul class="plain loot-list">${state.loot.map((l, i) => `<li class="row wrap" data-i="${i}">
        <input class="loot-name" value="${esc(l.name)}" list="dl-enc-items" maxlength="60" aria-label="Item">
        ${l.note ? `<span class="small muted">${esc(l.note)}</span>` : ''}
        ${R.items.has(l.name) ? (C.itemPrice(R.items.get(l.name)) ? `<span class="small muted">${P(C.itemPrice(R.items.get(l.name)))}</span>` : '') : `<span class="badge warn small" title="Not in the item list">${E.isPrompt(l.name) ? 'Make it up' : 'Not in the item list'}</span>`}
        <span class="small muted">${esc(l.chain)}</span><span class="spacer"></span>
        <select class="loot-holder" aria-label="Whose bag">${holders.map(([id, n]) => `<option value="${esc(id)}" ${id === l.holder ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>
        <button class="small loot-add">Add</button><button class="icon loot-drop" aria-label="Discard">×</button></li>`).join('')}</ul>
        <div class="row end"><button class="loot-clear small">Clear</button><button class="loot-all primary small">Add all</button></div>` : ''}
    </section>
    <section class="card"><h2>Social Media Sticker</h2>
      <p class="muted small">After a win against a trainer, register it with the League for a sticker based on their ace (Rules/12).</p>
      ${ts.length ? `<form class="row wrap sticker-form"><select name="t" aria-label="Winner">${ts.map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}</select>
        <input name="from" placeholder="Beaten trainer" maxlength="60" required aria-label="Beaten trainer">
        <input name="ace" placeholder="Their ace" list="dl-enc-species" maxlength="60" required aria-label="Their ace">
        <button>Add sticker</button></form>` : ''}
    </section>`;
  }

  async function rollLoot(table, times) {
    const holder = mine()[0]?.id || 'stash';
    for (let i = 0; i < times; i++) {
      const chain = await logged(x => `Loot: ${x.map(c => `${c.table} ${c.roll}`).join(' → ')} → ${x[x.length - 1].text}`, r => E.rollTable(R.tables, table, r));
      const it = E.resultItem(chain[chain.length - 1].text);
      state.loot.push({ name: it.name || chain[chain.length - 1].text, note: it.note, holder, chain: chain.map(c => `${c.table} ${c.roll}`).join(' → ') });
    }
  }

  async function addLoot(i) {
    const l = state.loot[i];
    if (!l?.name.trim()) return;
    await camp.put('ledger', { id: newId(), at: Date.now(), by: me, gameDate: C.gameDate(camp), holder: l.holder, item: l.name.trim(), qty: 1, money: 0, reason: 'found', note: l.note ? `Loot (${l.note})` : 'Loot' });
    const who = l.holder === 'stash' ? 'the party stash' : camp.get('trainers', l.holder)?.name;
    state.loot.splice(i, 1);
    return `${l.name} → ${who}`;
  }

  // ---------------------------------------------------------------- settings
  function settingsForm() {
    const s = S();
    const edit = camp.isOwner;
    const dis = edit ? '' : 'disabled';
    const m = modal('Encounter settings', `<form class="form enc-settings">
      <p class="muted small">⚠️ The Rank steps and counts are a first draft (feature 7). ${edit ? 'Changes apply to the next roll.' : 'Only the campaign owner can change them.'}</p>
      <label>Default encounter DC <input name="dc" type="number" min="1" max="30" value="${esc(s.dc)}" ${dis} inputmode="numeric"></label>
      <div class="wild-wrap"><table class="items"><thead><tr><th>2d6</th><th>Rank option: Ranks ±</th><th>Number option: how many</th><th>at Ranks ±</th><th>EXP band</th></tr></thead><tbody>
        ${s.bands.map((b, i) => `<tr><td>${esc(b.label)} (to ${b.top})</td>
          <td><input type="number" class="pts" name="rank${i}" value="${esc(b.rank)}" min="-5" max="5" ${dis} aria-label="${esc(b.label)} Rank step"></td>
          <td><input type="number" class="pts" name="count${i}" value="${esc(b.count)}" min="1" max="6" ${dis} aria-label="${esc(b.label)} count"></td>
          <td><input type="number" class="pts" name="countRank${i}" value="${esc(b.countRank)}" min="-5" max="5" ${dis} aria-label="${esc(b.label)} Rank step with more Pokemon"></td>
          <td>${esc(b.exp)}</td></tr>`).join('')}</tbody></table></div>
      <div class="two"><label>Prize money dice <input name="pdice" value="${esc(s.prize.dice)}" maxlength="12" ${dis}></label>
        <label>× <input name="ptimes" type="number" min="1" value="${esc(s.prize.times)}" ${dis} inputmode="numeric"></label></div>
      <div class="row end"><button type="button" class="cancel">${edit ? 'Cancel' : 'Close'}</button>${edit ? '<button type="button" class="reset">Defaults</button><button class="primary">Save</button>' : ''}</div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    m.el.querySelector('.reset')?.addEventListener('click', async () => { await camp.put('meta', { id: 'encounters' }, 'Encounter settings: back to the defaults'); m.close(); draw(true); });
    f.onsubmit = async ev => {
      ev.preventDefault();
      if (!/^\d*d\d+$/i.test(f.pdice.value.trim())) { toast('Prize dice look like 2d4 or d10.', { error: true }); return; }
      const bands = s.bands.map((b, i) => ({ key: b.key, rank: +f[`rank${i}`].value || 0, count: Math.max(1, +f[`count${i}`].value || 1), countRank: +f[`countRank${i}`].value || 0 }));
      await camp.put('meta', { id: 'encounters', dc: +f.dc.value || 15, bands, prize: { dice: f.pdice.value.trim().toLowerCase(), times: +f.ptimes.value || 200 } }, 'Encounter settings');
      m.close(); toast('Saved.'); draw(true);
    };
  }

  // ---------------------------------------------------------------- events
  const run = fn => Promise.resolve().then(fn).catch(err => { console.error(err); toast(err.message || String(err), { error: true }); draw(true); });

  root.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b || !root.contains(b)) return;
    const li = b.closest('.wild[data-w]');
    if (b.matches('.tab')) { state.tab = b.dataset.tab; history.replaceState(null, '', `#encounters/${state.tab}`); return draw(true); }
    if (b.matches('.settings')) return settingsForm();
    if (!camp.isOwner && b.matches('.roll-all, .wild-only, .roll-anyway, .reroll, .mode, .save-draft, .add-wild-enc, .add-wild')) return;
    if (b.matches('.roll-all')) return run(rollAll);
    if (b.matches('.wild-only')) return run(wildOnly);
    if (b.matches('.roll-anyway')) return run(async () => { await rollRest(state.draft); });
    if (b.matches('.clear-draft')) { state.draft = null; return draw(true); }
    if (b.matches('.reroll')) return run(() => reroll(b.dataset.k));
    if (b.matches('.mode')) return run(async () => {
      const d = state.draft;
      d.mode = b.dataset.m;
      if (d.wild.length) { const sp = d.wild[0].species; d.wild = []; d.plan = E.plan(d.band, d.mode, d.avg); await genWild(d, sp, d.plan.count, d.plan.rank); }
      draw(true);
    });
    if (b.matches('.save-draft')) return run(saveDraft);
    if (b.matches('.to-loot')) { state.loot.push({ name: b.dataset.name, note: b.dataset.note, holder: mine()[0]?.id || 'stash', chain: 'Encounter item' }); state.tab = 'loot'; return draw(true); }
    if (b.matches('.add-wild-enc')) return addWildForm(null);
    if (b.matches('.add-wild')) return addWildForm(b.dataset.id);
    if (b.matches('.reopen')) return run(async () => { const x = camp.get('encounters', b.dataset.id); await camp.put('encounters', { ...x, status: 'open' }, `Encounter reopened: ${x.title}`); });
    if (b.matches('.close-enc')) return run(async () => { const x = camp.get('encounters', b.dataset.id); await camp.put('encounters', { ...x, status: 'done' }, `Encounter ended: ${x.title}`); });
    if (b.matches('.del-enc')) return run(async () => {
      const x = camp.get('encounters', b.dataset.id);
      if (await confirmBox('Delete this encounter?', `${x.title}. Its rolls stay in the roll log, and caught Pokemon stay with their trainers. You can undo this from the History screen.`, { yes: 'Delete', danger: true })) await camp.del('encounters', x.id, `Deleted encounter: ${x.title}`);
    });
    if (li) {
      const { e: eid, w: wid } = li.dataset;
      if (b.matches('.throw')) return throwForm(eid, wid);
      if (b.matches('.hp')) return run(() => changeWild(eid, wid, w => { w.health = Math.min(+w.maxHealth, +w.health + +b.dataset.d); }, 'Health'));
      if (b.matches('.w-unstatus')) return run(() => changeWild(eid, wid, w => { w.status = (w.status || []).filter(s => s !== b.dataset.s); }, `no longer ${b.dataset.s}`));
      if (b.matches('.out')) return run(() => changeWild(eid, wid, w => { w.outcome = b.dataset.o; }, b.dataset.o));
      if (b.matches('.undo-out')) return run(() => changeWild(eid, wid, w => { w.outcome = ''; }, 'back in the encounter'));
      if (b.matches('.rm-wild')) return run(async () => { const x = camp.get('encounters', eid); const w = x.wild.find(y => y.wid === wid); x.wild = x.wild.filter(y => y.wid !== wid); await camp.put('encounters', x, `Encounter: took ${w?.species} out`); });
    }
    const lrow = b.closest('.loot-list li');
    if (b.matches('.loot-add') && lrow) return run(async () => { const msg = await addLoot(+lrow.dataset.i); if (msg) toast(`Added: ${msg}.`); draw(true); });
    if (b.matches('.loot-drop') && lrow) { state.loot.splice(+lrow.dataset.i, 1); return draw(true); }
    if (b.matches('.loot-clear')) { state.loot = []; return draw(true); }
    if (b.matches('.loot-all')) return run(async () => { const out = []; while (state.loot.length) { const msg = await addLoot(0); if (!msg) state.loot.shift(); else out.push(msg); } toast(`Added ${out.length} item${out.length === 1 ? '' : 's'}.`); draw(true); });
  });

  root.addEventListener('change', e => {
    const el = e.target;
    if (el.matches('.place')) {
      state.place = el.value; localStorage.setItem(`utt:enc-place:${camp.id}`, el.value);
      if (state.draft) state.draft.place = placeInfo();
      return draw(true);
    }
    if (el.matches('.party-t')) {
      const ids = new Set(partyIds());
      if (el.checked) ids.add(el.value); else ids.delete(el.value);
      state.party = ids; return draw(true);
    }
    const li = el.closest('.wild[data-w]');
    if (li) {
      const { e: eid, w: wid } = li.dataset;
      if (el.matches('.w-health')) return run(() => changeWild(eid, wid, w => { w.health = Math.max(C.pokemonDeathAt(w), Math.min(+w.maxHealth, Math.round(+el.value || 0))); }, 'Health'));
      if (el.matches('.w-status') && el.value) return run(() => changeWild(eid, wid, w => { w.status = [...(w.status || []), el.value]; }, el.value));
      if (el.matches('.w-boss')) return run(() => changeWild(eid, wid, w => { w.boss = el.checked; }, el.checked ? 'a Boss' : 'not a Boss'));
    }
    const lrow = el.closest('.loot-list li');
    if (lrow) {
      const l = state.loot[+lrow.dataset.i];
      if (el.matches('.loot-name')) l.name = el.value.trim();
      if (el.matches('.loot-holder')) l.holder = el.value;
    }
  });

  root.addEventListener('submit', e => {
    e.preventDefault();
    const f = e.target;
    if (f.matches('.loot-form')) return run(async () => {
      state.lootTable = f.table.value; state.lootTimes = Math.max(1, Math.min(10, +f.times.value || 1));
      await rollLoot(state.lootTable, state.lootTimes); draw(true);
    });
    if (f.matches('.prize-form')) return run(async () => {
      const s = S();
      const ids = [...f.querySelectorAll('input[name=w]:checked')].map(x => x.value);
      if (!ids.length) { toast('Tick a winner.', { error: true }); return; }
      const from = f.from.value.trim();
      state.prize = [];
      for (const id of ids) {
        const t = camp.get('trainers', id);
        const expr = E.prizeExpr(s, t.level);
        const r = roll(expr);
        const money = r.total * s.prize.times;
        await camp.addRoll({ expr, result: r, why: `Prize money for ${t.name}: (${r.total}) × ${s.prize.times} = P${money.toLocaleString()}${from ? `, beating ${from}` : ''}`, encounter: true });
        await camp.put('ledger', { id: newId(), at: Date.now(), by: me, gameDate: C.gameDate(camp), holder: t.id, item: '', qty: 0, money, reason: 'reward', note: `Prize money${from ? `: beat ${from}` : ''}` });
        state.prize.push(`${t.name}: ${formatResult(r)} × ${s.prize.times} = ${P(money)}`);
      }
      draw(true);
    });
    if (f.matches('.sticker-form')) return run(async () => {
      const t = camp.get('trainers', f.t.value);
      const ace = [...R.dex.keys()].find(k => k.toLowerCase() === f.ace.value.trim().toLowerCase()) || f.ace.value.trim();
      const sticker = { name: ace, from: f.from.value.trim(), date: C.gameDate(camp) };
      await camp.put('trainers', { ...t, stickers: [...(t.stickers || []), sticker] }, `Sticker: ${ace} (beat ${sticker.from})`);
      toast(`${t.name} got a ${ace} sticker.`);
      draw(true);
    });
  });

  root.addEventListener('focusout', () => setTimeout(() => { if (pending) draw(); }, 0));

  draw(true);
  loadData();
  return {
    update(coll) {
      if (coll === 'rules') { loadData(); return; }
      if (['encounters', 'trainers', 'pokemon', 'ledger', 'locations', 'gm_locations', 'biomes', 'swarms', 'meta'].includes(coll)) {
        if (state.draft?.place) state.draft.place = placeInfo(state.draft.place.value) || state.draft.place;
        draw();
      }
    },
  };
}
