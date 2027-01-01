// Encounters (features 7, 13 and 19): roll an encounter step by step or all at once, keep the
// open encounters with their wild Pokemon, throw balls at them, and roll loot. Prize money is paid
// on the Battle screen (Rules/07: 250 × the loser's best Rank).
//
// #encounters/open                the open encounters (the first tab, and the default)
// #encounters/roll                roll an encounter (the Roll tab)
// #encounters/place/<loc:id|biome:id>   the Roll tab, with a place picked (from the Region screen)
// #encounters/loot                item drops (stickers are on the Battle screen, when a trainer battle ends)
//
// Only the GM (the campaign owner) rolls encounters and adds wild Pokemon: the wild lists are
// theirs (gm_lists, region.js), and players can't read them. Every roll goes to the shared roll
// log; a roll on a place hidden from players says only "a hidden place" there. A rolled encounter
// stays on the GM's screen until they save it, which shares it with everyone in the Open tab. Any
// member can then track it; a ball can only be thrown by a trainer the person can edit (their own,
// or any for the owner), because the catch adds a Pokemon to that trainer.
import { esc, modal, toast, confirmBox, attempt, holdWhileTyping, help, menu } from '../ui.js';
import { newId } from '../backend.js';
import { roll } from '../dice.js';
import { load as loadRules, settingOf } from '../rules.js';
import { effectiveLists, findPlace, fullOf, COLUMNS } from '../region.js';
import * as C from '../characters.js';
import * as E from '../encounters.js';
import { shortDate } from '../days.js';
import { weatherOn } from '../weather.js';
import { weatherLine, weatherOf } from '../travel.js';
import { typeLoz, typeFill, pkIcon } from '../icons.js';
import { avatar } from '../sprites.js';
import { throwDialog } from '../catching.js';

const TABS = [['open', 'Open'], ['roll', 'Roll'], ['loot', 'Loot']];
const COL_LABEL = Object.fromEntries(COLUMNS);
/** A roll table's name for people: "InterestingItem" → "Interesting Item". */
const tableName = n => String(n || '').replace(/([a-z])([A-Z])/g, '$1 $2');

export function mount(root, ctx, param = '') {
  const camp = ctx.campaign;
  const me = camp.me.email;
  const setting = settingOf(camp);
  const itemSetting = camp.record.config?.items || setting;
  const R = { dex: new Map(), items: new C.ItemMap(), moves: new Map(), tables: new Map(), loaded: false, noRules: false };
  // 🏠 the ingredient tables are left out unless the campaign's Crafting option is on
  const skip = () => E.skippedTables(C.craftingOn(camp));
  const chainStep = c => `${tableName(c.table)} ${c.roll}${c.skipped ? ' (ingredient, rerolled)' : ''}`;

  const [head, ...rest] = String(param || '').split('/');
  const state = {
    tab: TABS.some(([k]) => k === head) ? head : head === 'place' && camp.isOwner ? 'roll' : 'open',
    place: head === 'place' ? rest.join('/') : localStorage.getItem(`utt:enc-place:${camp.id}`) || '',
    party: null,            // Set of trainer ids, or null for everyone
    draft: null,            // the encounter being rolled
    loot: [],               // item results waiting to go into a bag
    lootHolder: '',         // whose bag they go to, unless a row says otherwise
    lootTable: 'InterestingItem', lootTimes: 1,
    sel: head === 'open' ? rest[0] || '' : '',   // the open encounter shown
  };

  // ---------------------------------------------------------------- campaign data
  const S = () => E.settingsOf(camp);
  const trainers = () => camp.trainersMineFirst();
  const canEdit = rec => camp.canEdit(rec);
  const mine = () => trainers().filter(canEdit);
  const partyIds = () => state.party || new Set(trainers().map(t => t.id));
  const teamOf = tid => camp.all('pokemon').filter(p => p.trainerId === tid && p.place !== 'box');
  const partyAvg = () => E.partyAverage([...partyIds()].flatMap(teamOf));
  /** Players in the party (the GM's own trainers don't count), at least 1. */
  const partyPlayers = () => {
    const owners = [...partyIds()].map(id => camp.get('trainers', id)?.owner).filter(o => o && o !== camp.record.ownerEmail);
    return Math.max(1, new Set(owners).size);
  };
  const encounters = () => camp.all('encounters').sort((a, b) => (b.at || 0) - (a.at || 0));
  const P = n => `P${(+n || 0).toLocaleString()}`;

  // Places with a wild list: every route (its own list, else its biome's), then every biome
  function places() {
    const out = [];
    const add = (p, hidden) => { if (p.kind === 'route' || p.biomeId || p.lists) out.push({ value: `loc:${p.id}`, name: p.name, hidden, p }); };
    camp.all('locations').forEach(p => add(p, false));
    if (camp.isOwner) camp.all('gm_locations').forEach(p => add(p, true));
    out.sort((a, b) => (a.p.kind !== 'route') - (b.p.kind !== 'route') || (a.p.number ?? 999) - (b.p.number ?? 999) || String(a.name ?? '').localeCompare(String(b.name ?? '')));
    for (const b of camp.all('biomes').sort((a, c) => String(a.name ?? '').localeCompare(String(c.name ?? '')))) out.push({ value: `biome:${b.id}`, name: `Biome: ${b.name}`, hidden: false, biome: b });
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
      R.dex.clear(); R.items.clear(); R.moves.clear();
      for (const e of data.entries) {
        if (e.kind === `pokemon-${setting}`) R.dex.set(e.name, e.row);
        else if (e.kind === 'move') R.moves.set(e.name, e.row);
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
    const chain = await logged(x => `Encounter interesting item${where(d)}: ${x.map(chainStep).join(' → ')} → ${x[x.length - 1].text}`, r => E.rollTable(R.tables, 'InterestingItem', r, { skip: skip() }));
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
    d.players = partyPlayers();
    d.plan = E.plan(d.band, d.mode, d.avg, d.players);
    await genWild(d, species, d.plan.count, d.plan.rank);
  }

  async function genWild(d, species, count, rank) {
    const row = R.dex.get(species);
    for (let i = 0; i < count; i++) {
      const { wild, log } = await logged(`a new wild Pokemon: ${species}, Rank ${rank}${count > 1 ? ` (${i + 1} of ${count})` : ''}${where(d)}`, r => E.generate(row, rank, r, { tera: C.teraOn(camp) }));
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

  const held = holdWhileTyping(root, () => draw());
  // ---------------------------------------------------------------- drawing
  function draw(force = false) {
    if (!force && held()) return;
    // one level: the open encounters, with Roll and Loot as steps reached from them (and back)
    const bar = state.tab === 'open'
      ? `${camp.isOwner ? `<span class="bar-lbl">New encounter:</span><button class="primary tab" data-tab="roll">Roll</button><button class="key add-wild-enc">By hand</button>` : ''}
        <span class="spacer"></span><button class="key tab" data-tab="loot">Loot</button><button class="key settings">${camp.isOwner ? 'Settings' : 'Table settings'}</button>`
      : `<button class="key tab" data-tab="open">← Encounters</button><span class="g bl-title">${state.tab === 'roll' ? 'Roll an encounter' : 'Loot'}</span>
        <span class="spacer"></span>${state.tab === 'roll' ? `<button class="key settings">${camp.isOwner ? 'Settings' : 'Table settings'}</button>` : ''}`;
    root.innerHTML = `<div class="st-bar wild-bar">${bar}</div>
    ${R.noRules ? '<p class="egg-note small">This campaign has no rules data, so there are no roll tables, dex or items. The owner can load it on the Rules screen.</p>'
      : R.loaded && !R.tables.size ? '<p class="egg-note small">The campaign\'s rules data is older than the roll tables. The owner can load a newer rules data file on the Campaigns screen.</p>' : ''}
    ${state.tab === 'roll' ? rollTab() : state.tab === 'open' ? openTab() : lootTab()}
    <datalist id="dl-enc-species">${[...R.dex.keys()].sort().map(n => `<option value="${esc(n)}">`).join('')}</datalist>
    <datalist id="dl-enc-moves">${[...R.moves.keys()].sort().map(n => `<option value="${esc(n)}">`).join('')}</datalist>
    <datalist id="dl-enc-items">${[...R.items.keys()].sort().map(n => `<option value="${esc(n)}">`).join('')}</datalist>`;
  }

  // ---------------------------------------------------------------- the Roll tab
  function rollTab() {
    if (!camp.isOwner) return `<section class="scr wl-solo"><div class="lbl">Roll an encounter</div><p>Only the GM rolls encounters, because the wild Pokemon lists are theirs. When they save one, it shows in the <button class="link tab" data-tab="open">Open</button> tab, where you can battle and catch.</p></section>`;
    const pl = placeInfo();
    const all = places();
    const ids = partyIds();
    const avg = partyAvg();
    const s = S();
    const dc = pl?.dc ?? s.dc;
    return `<div class="wild-dash roll"><section class="scr enc-setup">
      <label>Where <select class="place" aria-label="Place">
          <option value="">Pick a route or biome…</option>
          ${all.map(x => `<option value="${esc(x.value)}" ${x.value === state.place ? 'selected' : ''}>${esc(x.name)}${x.hidden ? ' 🔒' : ''}</option>`).join('')}</select></label>
      <details class="dc-edit"><summary>Encounter DC <strong>${esc(dc)}</strong> · <span class="link">change</span></summary>
        <label class="small">For this roll <input type="number" class="dc pts" min="1" max="30" value="${esc(dc)}" inputmode="numeric"></label>
        <span class="small muted">The default is in Settings.</span></details>
      ${pl ? `<p class="small muted">${pl.swarm ? `<span class="badge warn">Swarm</span> ${esc(pl.swarm.species)} replaces this route's list.` : pl.lists ? `Wild list: ${pl.source === 'route' ? 'this route\'s own' : pl.source === 'biome' ? `the ${esc(pl.biome?.name || 'biome')} biome's` : 'the biome\'s'}.` : '<span class="warn-text">This place has no wild Pokemon list. Give it a biome on the Region screen.</span>'}
        ${pl.hidden ? ' <span class="badge warn">🔒 Hidden</span> The roll log says "a hidden place".' : ''}</p>` : ''}
      <fieldset class="choices party"><legend>Party <span class="muted small">(average Rank ${avg ?? '—'})</span></legend>
        <div class="row wrap">${trainers().map(t => `<label class="check"><input type="checkbox" class="party-t" value="${esc(t.id)}" ${ids.has(t.id) ? 'checked' : ''}> ${esc(t.name)}</label>`).join('') || '<span class="muted small">No trainers yet: Rank comes out as if the party were Rank 1.</span>'}</div></fieldset>
      ${(() => { const w = weatherOn(camp, camp.today()); return `<p class="small">${w ? `Today: ${esc(weatherLine(w))}.` : '<span class="muted">Today\'s weather isn\'t rolled yet</span>' + (camp.isOwner ? ' (<a href="#travel">Travel</a>)' : '') + '.'}</p>`; })()}
      <div class="row wrap"><button class="primary roll-all" ${R.tables.size ? '' : 'disabled'}>Roll an encounter</button>
        <button class="wild-only" ${pl?.lists || pl?.swarm ? '' : 'disabled'}>Wild Pokemon only</button>
        ${help('"Roll an encounter" makes the DC check, then Who (d12), What, Where, Why and Reaction (d10 each), an interesting item (d100), the 2d6 difficulty and, for a Pokemon, which one and its sheet. "Wild Pokemon only" skips to the Pokemon with the rarity d6. Each roll can be rerolled with ↻ before you save the encounter for everyone.')}
        <span class="spacer"></span>${state.draft ? '<button class="clear-draft small">Clear</button>' : ''}</div>
    </section>
    ${state.draft ? draftCard(state.draft) : ''}</div>`;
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
    const failed = d.steps.check && !d.steps.check.pass && !d.steps.who && !d.steps.rarity;
    return `<section class="scr enc-draft"><div class="lbl">${d.place ? esc(d.place.name) : 'No place picked'} · ${esc(shortDate(camp.today()))}</div>
      <h1 class="g">${failed ? 'No encounter' : esc(d.steps.who?.text || (d.steps.rarity ? 'A wild Pokemon' : 'Encounter'))}</h2>
      <ol class="plain enc-steps">${steps}</ol>
      ${failed ? '<div class="row wrap"><button class="roll-anyway">Roll one anyway</button></div>' : ''}
      ${d.band && (d.steps.who?.who.pokemon || d.steps.rarity) ? `<div class="row wrap mode-row"><span>Difficulty sets</span>
        <span class="chips" role="radiogroup" aria-label="What the difficulty sets">${['rank', 'number'].map(m => `<button class="chip mode ${d.mode === m ? 'on' : ''}" data-m="${m}" role="radio" aria-checked="${d.mode === m}">${m === 'rank' ? 'Rank' : 'Number'}</button>`).join('')}</span>
        ${d.plan ? `<span class="muted small">${esc(d.plan.count)} × Rank ${esc(d.plan.rank)} (party average ${d.avg ?? '— (taken as 1)'}, ${esc(d.players || 1)} player${(d.players || 1) > 1 ? 's' : ''}).</span>` : ''}</div>` : ''}
      ${d.wildError ? `<p class="warn-text small">${esc(d.wildError)}</p>` : ''}
      ${d.wild.length ? `<ul class="plain wild-list draft-wild">${d.wild.map(w => wildSummary(w, true)).join('')}</ul>` : ''}
      ${!failed ? `<div class="row end"><button class="primary save-draft">Save encounter</button></div>` : ''}
    </section>`;
  }

  function wildSummary(w, withLog = false) {
    return `<li class="wild"><div><strong>${esc(w.species)}</strong>${w.shiny ? ` ${pkIcon('bt-shiny', 14, 'Shiny')}` : ''} <span class="badge">Rank ${esc(w.rank)}</span>
      ${typeLoz(w.types || [])}</div>
      <div class="small muted">${[w.gender, w.nature, w.ability, w.size, w.randomSkill && `Skills: ${w.speciesSkill || '—'}, ${w.randomSkill}`, w.teraType && `Tera ${w.teraType}`, w.eggMoves && `${w.eggMoves} egg move${w.eggMoves > 1 ? 's' : ''}`, `Catch Die ${w.catchDie || '?'}`].filter(Boolean).map(esc).join(' · ')}</div>
      ${withLog && w.log ? `<details class="small"><summary>Rolls</summary>${w.log.map(esc).join('<br>')}</details>` : ''}</li>`;
  }

  // ---------------------------------------------------------------- the Open tab
  function openTab() {
    const list = encounters();
    const open = list.filter(e => e.status === 'open');
    const past = list.filter(e => e.status !== 'open').slice(0, 12);
    // encounters with no wild Pokemon left go to a dimmed group at the bottom, ready to end
    const live = open.filter(x => x.wild.some(w => !w.outcome)), spent = open.filter(x => !x.wild.some(w => !w.outcome));
    const e = open.find(x => x.id === state.sel) || live[0] || open[0] || null;
    const pick = x => { const left = x.wild.filter(w => !w.outcome);
      return `<button class="key pick-enc ${x === e ? 'sel' : ''} ${left.length ? '' : 'spent'}" data-id="${esc(x.id)}" aria-pressed="${x === e}"><strong>${esc(encTitle(x))}</strong>
        <span class="sub">${esc([x.gameDate && x.gameDate !== camp.today() ? shortDate(x.gameDate) : '', left.length ? `${left.length} wild` : 'Nothing left', left.map(w => w.species).slice(0, 3).join(', ')].filter(Boolean).join(' · '))}</span></button>`; };
    const listHtml = `<section class="scr wl-list"><div class="lbl">Open encounters</div>
      ${live.map(pick).join('') || (spent.length ? '' : `<p class="muted small">No open encounters. ${camp.isOwner ? 'Roll one, or make one by hand.' : 'The GM rolls them.'}</p>`)}
      ${spent.length ? `<div class="lbl wl-spent-lbl">Nothing left · ready to end</div>${spent.map(pick).join('')}` : ''}
      ${past.length ? `<details class="wl-past"><summary class="lbl">Past encounters · ${past.length}</summary>${past.map(x => `<div class="wl-past-row"><span class="grow"><strong>${esc(encTitle(x))}</strong>
        <span class="small muted">${esc(shortDate(x.gameDate || ''))} · ${x.wild.map(w => `${esc(w.species)}${w.outcome ? ` (${esc(w.outcome)})` : ''}`).join(', ') || 'no Pokemon'}</span></span>
        <button class="small-key reopen" data-id="${esc(x.id)}">Reopen</button></div>`).join('')}</details>` : ''}
    </section>`;
    return `<div class="wild-dash ${e && hasSide(e) ? '' : 'no-side'}">${listHtml}${e ? encCard(e) : '<section class="wl-main"><section class="scr wl-empty"><div class="lbl">Encounters</div><h1 class="g">No encounter open</h1><p class="muted">Open encounters show here, with their wild Pokemon to battle and catch.</p></section></section>'}</div>`;
  }

  const encTitle = e => `${e.title || 'Encounter'}${e.placeName ? ` · ${e.hidden && camp.isOwner ? findPlace(camp, e.placeId)?.name || e.placeName : e.placeName}` : ''}`;

  function encCard(e) {
    const left = e.wild.filter(w => !w.outcome);
    const exp = e.band ? E.EXP[e.band.exp] : null;
    const pl = e.placeId ? findPlace(camp, e.placeId) : null;
    const canDel = camp.isOwner || e.by === me;
    const side = hasSide(e) ? `<section class="scr wl-side"><div class="lbl">The rolls</div>
      ${e.steps?.length ? `<ol class="plain enc-steps">${e.steps.map(st => stepRow(st.key, st, { reroll: false })).join('')}</ol>` : ''}
      ${e.weather?.battle || e.weather?.obscure ? `<p class="small wl-cell"><span class="lbl">Weather</span>${esc(weatherOf(e.weather.key).icon)} ${esc(e.weather.label)}: the battle starts in ${e.weather.battle ? `<strong>${esc(e.weather.battle)}</strong>` : 'no weather'}${e.weather.obscure ? `, with ${esc(e.weather.obscure)} Obscurement` : ''} (Rules/14).</p>` : ''}
      ${e.band && exp ? `<p class="small wl-cell"><span class="lbl">Difficulty · ${esc(e.band.label)}</span>${esc(e.band.exp)} battle: ${esc(exp[0])} EXP on a win, ${esc(exp[1])} on a loss or draw, +${esc(exp[2])} for each enemy Pokemon beyond the party's (Rules/05).</p>` : ''}
    </section>` : '';
    return `<section class="wl-main enc" data-id="${esc(e.id)}">
      <div class="scr wl-head"><div class="grow"><div class="lbl">${esc([pl?.kind, e.hidden ? '🔒 Hidden place' : ''].filter(Boolean).join(' · ') || 'Encounter')}</div>
        <h1 class="g">${esc(encTitle(e))}</h1>
        <div class="small">${esc([e.gameDate && e.gameDate !== camp.today() ? shortDate(e.gameDate) : '', e.weather?.label, e.wild.length ? `${left.length} of ${e.wild.length} wild Pokemon left` : 'No wild Pokemon yet', e.steps?.length ? '' : 'made by hand'].filter(Boolean).join(' · '))}</div></div>
        <div class="row wrap tight wl-acts">
          ${camp.isOwner ? `<button class="key add-wild" data-id="${esc(e.id)}">Add a Pokemon to this encounter</button>` : ''}
          ${left.length ? `<a class="key primary-key" href="#battles/new/${esc(e.id)}">Open the battle</a>` : ''}
          <button class="key close-enc ${left.length ? '' : 'primary'}" data-id="${esc(e.id)}">${left.length ? 'End the encounter' : 'End it: nothing left'}</button>
          ${canDel ? menu('⋯', `<button class="danger-text del-enc" data-id="${esc(e.id)}">Delete the encounter</button>`, { label: 'More', right: true }) : ''}</div></div>
      <div class="wild-grid">${e.wild.length ? e.wild.map(w => wildRow(e, w)).join('') : '<p class="scr muted small wl-none">No wild Pokemon in this encounter.</p>'}</div>
    </section>${side}`;
  }
  /** Whether an encounter has rolls, weather or a difficulty to show beside it. */
  const hasSide = e => !!(e.steps?.length || e.weather?.battle || e.weather?.obscure || (e.band && E.EXP[e.band.exp]));

  function wildRow(e, w) {
    const max = +w.maxHealth || C.pokemonMaxHealth(w);
    const cur = +w.health;
    const pct = max ? Math.max(0, Math.min(100, (cur / max) * 100)) : 0;
    const hm = E.healthMod(cur, max);
    const done = !!w.outcome;
    const by = w.caughtBy ? camp.get('trainers', w.caughtBy) : null;
    const cell = (l, v) => `<div class="wl-cell"><span class="lbl">${l}</span><strong>${v}</strong></div>`;
    // the status cell is its own control: the conditions it has, each with ×, and a list to add one
    const chips = (w.status || []).map(x => `<span class="st-chip">${esc(x)}${done ? '' : ` <button class="icon w-unstatus" data-s="${esc(x)}" aria-label="Remove ${esc(x)}">×</button>`}</span>`).join(' ');
    const status = done ? chips || (cur <= 0 ? 'Fainted' : 'None')
      : `${chips}${cur <= 0 && !chips ? 'Fainted ' : ''}<select class="w-status add-chip" aria-label="Add a status condition"><option value="">${chips ? '+ Add' : 'None · add…'}</option>${C.STATUSES.filter(x => !(w.status || []).includes(x)).map(x => `<option>${esc(x)}</option>`).join('')}</select>`;
    const extra = [w.size, w.randomSkill && `Skills: ${w.speciesSkill || '—'}, ${w.randomSkill}`, w.teraType && `Tera ${w.teraType}`, w.eggMoves && `${w.eggMoves} egg move${w.eggMoves > 1 ? 's' : ''}`].filter(Boolean);
    return `<article class="scr wild wild-card ${done ? 'done' : ''} ${cur <= 0 && !done ? 'out' : ''}" data-e="${esc(e.id)}" data-w="${esc(w.wid)}">
      <div class="wc-head">${avatar({ species: w.species, gender: w.gender, bg: typeFill(w.types || []), cls: 'big' })}
        <div class="grow"><h2 class="g">${esc(w.species)}${w.shiny ? ` ${pkIcon('bt-shiny', 20, 'Shiny')}` : ''}</h2><div class="small">${w.gender === 'Male' ? '<span class="g-m" title="Male">♂</span> ' : w.gender === 'Female' ? '<span class="g-f" title="Female">♀</span> ' : ''}${esc([`Rank ${w.rank}`, w.boss ? 'Boss' : ''].filter(Boolean).join(' '))}</div></div>
        ${typeLoz(w.types || [])}</div>
      ${done ? `<p class="wc-out"><span class="att-pill ${w.outcome === 'caught' ? 'safe' : ''}">${esc(w.outcome === 'caught' ? `Caught${by ? ` by ${by.name}` : ''}` : w.outcome === 'fled' ? 'Fled' : 'Defeated')}</span>
        ${w.outcome === 'caught' && by ? `<a href="#team/${esc(by.id)}">Open ${esc(by.name)}'s Pokemon</a>` : `<button class="small-key undo-out">Back in the encounter</button>`}</p>` : `
      <div><div class="lbl-row"><span class="lbl">Health</span><span class="row tight"><button class="pm hp" data-d="-1" aria-label="1 damage">−</button>
          <input type="number" class="w-health hp-in" value="${esc(cur)}" min="${C.pokemonDeathAt(w)}" max="${max}" aria-label="${esc(w.species)} Health" inputmode="numeric"><strong>/ ${max}</strong>
          <button class="pm hp" data-d="1" aria-label="Heal 1">+</button></span></div>
        <span class="bar ${pct <= 50 ? 'low' : ''}"><span style="width:${pct}%"></span></span></div>`}
      <div class="wc-cells">${cell('Catch die', esc(w.catchDie || '?'))}${cell('Status', status)}${cell('Nature', esc(w.nature || '–'))}${cell('Ability', esc(w.ability || '–'))}</div>
      ${extra.length ? `<div class="small muted">${esc(extra.join(' · '))}</div>` : ''}
      ${movesHtml(w, done)}
      ${done ? '' : `<label class="check small"><input type="checkbox" class="w-boss" ${w.boss ? 'checked' : ''}> Boss (+2)</label>
      <span class="spacer-v"></span>
      <div class="row wc-foot"><button class="primary grow throw" ${hm.cannot ? `title="Above 75% Health it can't be caught. Weaken it first."` : ''}>Throw a ball
          <span class="sub">${hm.cannot ? 'too healthy to catch' : cur <= 0 ? `fainted · catch +${hm.mod}` : `catch +${hm.mod}`}</span></button>
        ${menu('End ▾', `<button class="out" data-o="fled">Fled</button><button class="out" data-o="defeated">Defeated</button>
          <button class="rm-wild">Take it out of the encounter</button>`, { label: `How ${w.species} leaves the encounter`, right: true })}</div>
      ${cur <= 0 ? '<div class="small muted">Fainted: catch it before the battle ends, or it is defeated.</div>' : ''}`}
    </article>`;
  }

  /** The wild Pokemon's four moves: the GM picks them from the moves list, and a battle uses them as its move buttons. */
  function movesHtml(w, done) {
    const ms = [0, 1, 2, 3].map(i => (w.moves || [])[i] || '');
    const info = n => { const r = R.moves.get(n); return r ? [r.Type, r.Category || r['Damage Class']].filter(Boolean).join(' · ') : ''; };
    if (done || !camp.isOwner) {
      const set = ms.filter(Boolean);
      return `<div class="wc-moves"><span class="lbl">Moves</span>${set.length ? `<div class="small">${set.map(esc).join(' · ')}</div>` : '<div class="small muted">None picked.</div>'}</div>`;
    }
    // the moves it has, and one empty box for the next (not four empty boxes for a Pokemon with none yet)
    const next = ms.findIndex(x => !x);
    return `<div class="wc-moves"><span class="lbl">Moves${ms.some(Boolean) ? '' : ' <span class="muted">· none yet</span>'}</span><div class="wc-move-grid">${ms.map((m, i) => (m || i === next ? `<label class="wc-move">
        <input class="w-move" data-i="${i}" list="dl-enc-moves" value="${esc(m)}" placeholder="${m ? `Move ${i + 1}` : '+ Add a move'}" maxlength="60" autocomplete="off" aria-label="${esc(w.species)} move ${i + 1}">
        <span class="small muted">${esc(info(m))}</span></label>` : '')).join('')}</div></div>`;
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
      <label>Species <input name="species" list="dl-enc-species" placeholder="Type a species…" required autocomplete="off" maxlength="60"></label>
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
      const rank = C.clampRank(+f.rank.value || 1), count = Math.max(1, Math.min(6, +f.count.value || 1));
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
    throwDialog(camp, eid, wid, { items: R.items, trainers: mine() });
  }

  // ---------------------------------------------------------------- the Loot tab (feature 19)
  function lootTab() {
    const ts = mine();
    const skipped = skip().map(n => n.toLowerCase());
    const tables = [...R.tables.values()].filter(t => !['who', 'what', 'where', 'why', 'reaction', ...skipped].includes(t.name.toLowerCase())).sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? '')));
    const holders = [...ts.map(t => [t.id, t.name]), ['stash', 'Party stash']];
    const giveTo = holders.some(([id]) => id === state.lootHolder) ? state.lootHolder : holders[0][0];
    const pick = (cls, cur, label) => `<select class="${cls}" aria-label="${label}">${holders.map(([id, n]) => `<option value="${esc(id)}" ${id === cur ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>`;
    const many = state.loot.length > 1;
    const price = l => (R.items.has(l.name) ? (C.itemPrice(R.items.get(l.name)) ? `<span class="lt-price">${P(C.itemPrice(R.items.get(l.name)))}</span>` : '')
      : E.isKeepsake(l.note) ? '' : `<span class="badge warn small">${E.isPrompt(l.name) ? 'Make it up' : 'Not in the item list'}</span>`);
    return `<div class="loot-dash one">
    <section class="scr lt-panel"><h2 class="g">Item drops</h2>
      <form class="row wrap loot-form"><label>Table <select name="table">${tables.map(t => `<option value="${esc(t.name)}" ${t.name === state.lootTable ? 'selected' : ''}>${esc(tableName(t.name))} (d${esc(t.sides)})</option>`).join('')}</select></label>
        <label>Times <input name="times" type="number" min="1" max="10" value="${esc(state.lootTimes)}" class="pts" inputmode="numeric"></label>
        <button class="primary" ${tables.length ? '' : 'disabled'}>Roll</button>
        ${help(`Interesting Item names a second table and rolls it. Pickup and Pickup (official) are the ability's tables. Check each result, then add it to a bag. The rolls also go to the chat.${skipped.length ? ' Crafting is off for this campaign, so the ingredient tables are left out and a roll that lands on one is rolled again.' : ''}`)}</form>
      ${state.loot.length ? `<ul class="plain loot-list">${state.loot.map((l, i) => `<li data-i="${i}">
        <div class="row wrap lt-line"><input class="loot-name" value="${esc(l.name)}" list="dl-enc-items" maxlength="60" aria-label="Item">${price(l)}
          ${many ? `<span class="lt-to">→ ${pick('loot-holder', l.holder, 'Whose bag')}</span>` : ''}
          <button class="icon loot-drop" aria-label="Leave ${esc(l.name)} out" title="Leave it out">×</button></div>
        <div class="small muted lt-chain">${esc([l.chain, l.note].filter(Boolean).join(' · '))}</div></li>`).join('')}</ul>
        <div class="row wrap lt-foot"><label class="small">${many ? 'Give them all to' : 'Give it to'} ${pick('loot-give', giveTo, 'Whose bag')}</label>
          <span class="spacer"></span><button class="loot-clear small">Clear</button><button class="loot-all primary">Add ${many ? `all ${state.loot.length}` : 'it'}</button></div>` : ''}
    </section></div>`;
  }

  async function rollLoot(table, times) {
    const holder = state.lootHolder || mine()[0]?.id || 'stash';
    for (let i = 0; i < times; i++) {
      const chain = await logged(x => `loot: ${x[x.length - 1].text} (${x.map(chainStep).join(' → ')})`, r => E.rollTable(R.tables, table, r, { skip: skip() }));
      const it = E.resultItem(chain[chain.length - 1].text);
      state.loot.push({ name: it.name || chain[chain.length - 1].text, note: it.note, holder, chain: chain.map(chainStep).join(' → ') });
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
      <label>Default encounter DC <input name="dc" type="number" min="1" max="30" value="${esc(s.dc)}" ${dis} inputmode="numeric"></label>
      <p class="muted small">How the difficulty roll changes an encounter of one Pokemon per player. Each encounter uses one of the two columns: you pick Rank or Number when you roll it. ${help('Rank moves the Pokemon\'s Rank up or down from the party average. Number keeps the average Rank and adds or takes away Pokemon (at least 1). The GM doesn\'t count as a player.')}${edit ? '' : ' Only the campaign owner can change these.'}</p>
      <div class="wild-wrap"><table class="items enc-bands"><thead><tr><th>Difficulty (2d6)</th><th>Rank ±</th><th>Pokemon ±</th><th class="muted">EXP band</th></tr></thead><tbody>
        ${s.bands.map((b, i) => `<tr><td>${esc(b.label)} (to ${esc(b.top)})</td>
          <td><input type="number" class="pts" name="rank${i}" value="${esc(b.rankStep)}" min="-5" max="5" ${dis} aria-label="${esc(b.label)} Rank step"></td>
          <td><input type="number" class="pts" name="extra${i}" value="${esc(b.extra)}" min="-5" max="6" ${dis} aria-label="${esc(b.label)} Pokemon more or fewer"></td>
          <td class="muted small">${esc(b.exp)}</td></tr>`).join('')}</tbody></table></div>
      <div class="row end"><button type="button" class="cancel">${edit ? 'Cancel' : 'Close'}</button>${edit ? '<button type="button" class="reset">Defaults</button><button class="primary">Save</button>' : ''}</div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    m.el.querySelector('.reset')?.addEventListener('click', async () => { await camp.put('meta', { id: 'encounters' }, 'Encounter settings: back to the defaults'); m.close(); draw(true); });
    f.onsubmit = async ev => {
      ev.preventDefault();
      const bands = s.bands.map((b, i) => ({ key: b.key, rankStep: +f[`rank${i}`].value || 0, extra: +f[`extra${i}`].value || 0 }));
      await camp.put('meta', { id: 'encounters', dc: +f.dc.value || 15, bands }, 'Encounter settings');
      m.close(); toast('Saved.'); draw(true);
    };
  }

  // ---------------------------------------------------------------- events
  const run = fn => attempt(fn, () => draw(true));

  root.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b || !root.contains(b)) return;
    const li = b.closest('.wild[data-w]');
    if (b.matches('.tab')) { state.tab = b.dataset.tab; history.replaceState(null, '', `#encounters/${state.tab}`); return draw(true); }
    if (b.matches('.settings')) return settingsForm();
    if (b.matches('.pick-enc')) { state.sel = b.dataset.id; history.replaceState(null, '', `#encounters/open/${state.sel}`); return draw(true); }
    if (!camp.isOwner && b.matches('.roll-all, .wild-only, .roll-anyway, .reroll, .mode, .save-draft, .add-wild-enc, .add-wild')) return;
    if (b.matches('.roll-all')) return run(rollAll);
    if (b.matches('.wild-only')) return run(wildOnly);
    if (b.matches('.roll-anyway')) return run(async () => { await rollRest(state.draft); });
    if (b.matches('.clear-draft')) { state.draft = null; return draw(true); }
    if (b.matches('.reroll')) return run(() => reroll(b.dataset.k));
    if (b.matches('.mode')) return run(async () => {
      const d = state.draft;
      d.mode = b.dataset.m;
      if (d.wild.length) { const sp = d.wild[0].species; d.wild = []; d.players = partyPlayers(); d.plan = E.plan(d.band, d.mode, d.avg, d.players); await genWild(d, sp, d.plan.count, d.plan.rank); }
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
      if (el.matches('.w-move')) {
        const i = +el.dataset.i, typed = el.value.trim();
        const name = !typed ? '' : R.moves.size ? [...R.moves.keys()].find(k => k.toLowerCase() === typed.toLowerCase()) : typed;
        const cur = camp.get('encounters', eid)?.wild.find(x => x.wid === wid);
        if (typed && !name) { toast(`${typed} isn't in the moves list. Pick a move from the list.`, { error: true }); el.value = cur?.moves?.[i] || ''; return; }
        if (name && (cur?.moves || []).some((m, j) => j !== i && m === name)) { toast(`It already knows ${name}.`, { error: true }); el.value = cur?.moves?.[i] || ''; return; }
        return run(() => changeWild(eid, wid, w => { const ms = [0, 1, 2, 3].map(j => (w.moves || [])[j] || ''); ms[i] = name; w.moves = ms; }, name ? `learns ${name}` : `move ${i + 1} cleared`));
      }
      if (el.matches('.w-boss')) return run(() => changeWild(eid, wid, w => { w.boss = el.checked; }, el.checked ? 'a Boss' : 'not a Boss'));
    }
    const lrow = el.closest('.loot-list li');
    if (lrow) {
      const l = state.loot[+lrow.dataset.i];
      if (el.matches('.loot-name')) l.name = el.value.trim();
      if (el.matches('.loot-holder')) l.holder = el.value;
    }
    if (el.matches('.loot-give')) { state.lootHolder = el.value; for (const l of state.loot) l.holder = el.value; return draw(true); }
    if (el.matches('.dc')) { const s = el.closest('.dc-edit')?.querySelector('summary strong'); if (s) s.textContent = el.value; }
  });

  root.addEventListener('submit', e => {
    e.preventDefault();
    const f = e.target;
    if (f.matches('.loot-form')) return run(async () => {
      state.lootTable = f.table.value; state.lootTimes = Math.max(1, Math.min(10, +f.times.value || 1));
      await rollLoot(state.lootTable, state.lootTimes); draw(true);
    });
  });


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
