// The combat tracker (feature 12): turn order, Health, conditions, stages, weather and terrain,
// the attack and damage helper, Terastallization, the Cleanup and Crowd phases, Battle EXP, and the
// battle map (a square grid of tokens: tap a token, then a square, to move it).
//
// #battles                 the battles, and a new one
// #battles/new/<enc id>    a new battle against an open encounter's wild Pokemon
// #battles/<id>            one battle
//
// The rules are in combat.js. Anyone in the campaign can run a battle (battles is shared). A
// combatant's Health and conditions go back to its sheet as they change, from any device that can
// change that sheet; the others wait for one that can (the player's, or the owner's). Every roll
// goes to the roll log.
import { esc, md, modal, toast, confirmBox, holdWhileTyping, help, menu } from '../ui.js';
import { newId } from '../backend.js';
import { roll, formatResult } from '../dice.js';
import { load as loadRules, settingOf } from '../rules.js';
import * as C from '../characters.js';
import * as D from '../days.js';
import * as E from '../encounters.js';
import * as B from '../combat.js';
import { syncTurns } from '../alerts.js';
import * as P from '../people.js';
import * as M from '../battlemap.js';
import { findPlace } from '../region.js';
import { weatherOn } from '../weather.js';
import { TYPE, typeLoz, typeFill, categoryIcon, uiIcon, pkIcon, weatherSvg, statusPill } from '../icons.js';
import { avatar } from '../sprites.js';
import { throwDialog } from '../catching.js';
import { stageEffects } from '../stages.js';

const PHASES = { priority: 'Priority Phase', turns: 'Turn Order', crowd: 'Crowd Phase' };
const STAT_LABEL = Object.fromEntries(B.STAGE_STATS);
const clone = v => JSON.parse(JSON.stringify(v));

export function mount(root, ctx, param = '') {
  const camp = ctx.campaign;
  const me = camp.me.email;
  const setting = settingOf(camp);
  const itemSetting = camp.record.config?.items || setting;
  const R = { moves: new Map(), dex: new Map(), items: new C.ItemMap(), archetypes: new Map() };
  const [head, encParam] = String(param || '').split('/');
  const id = head && head !== 'new' ? head : '';
  const view = { sel: null, last: {}, mapHidden: false, stagesOpen: new Set(), fxOpen: '' };   // the combatant shown in the middle panel, the last stat roll of each, and the map folded away

  const battle = () => (id ? camp.get('battles', id) : null);
  const canEdit = rec => camp.canEdit(rec);
  const teraOn = () => C.teraOn(camp);
  const teamOf = tid => camp.all('pokemon').filter(p => p.trainerId === tid && p.place !== 'box').sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
  const trainers = () => camp.trainersMineFirst();
  const byCid = (b, cid) => b.combatants.find(c => c.cid === cid);
  /** A trainer's uploaded sprite, from their sheet. */
  const spriteOf = c => (c.kind === 'trainer' && c.ref?.coll === 'trainers' ? camp.get('trainers', c.ref.id)?.sprite || null : null);
  const P = n => `P${(+n || 0).toLocaleString()}`;

  // ---------------------------------------------------------------- rolls
  function logRoll(expr, why) {
    const r = roll(expr);
    camp.addRoll({ expr, result: r, why, gameDate: camp.today(), battle: id || true });
    return r;
  }
  const d100 = why => () => logRoll('d100', why).total;
  const plain = why => sides => logRoll(`d${sides}`, why).total;
  const addLog = (b, text) => { b.log = [...(b.log || []), { round: b.round, text }].slice(-400); };

  // ---------------------------------------------------------------- saving, and the sheets
  /** Writes the changed combatants' Health and conditions to the sheets this person can change. */
  async function writeSheets(b) {
    for (const c of b.combatants) {
      if (!c.dirty) continue;
      if (!c.ref) { c.dirty = false; continue; }
      if (c.ref.coll) {
        const rec = camp.get(c.ref.coll, c.ref.id);
        if (!rec) { c.dirty = false; continue; }
        if (!canEdit(rec)) continue;
        const upd = { ...rec, health: c.health, status: c.status };
        if (c.kind === 'pokemon' && (c.ppUsed && Object.keys(c.ppUsed).length || rec.ppUsed)) upd.ppUsed = { ...(c.ppUsed || {}) };
        if (c.kind === 'pokemon') upd.teraUsed = !!c.tera && b.status !== 'done';
        if (c.kind === 'trainer' && c.teraOrb === false) upd.teraOrb = false;
        if (JSON.stringify(upd) !== JSON.stringify(rec)) await camp.put(c.ref.coll, upd, `${c.name}: from the battle`);
        c.dirty = false;
      } else if (c.ref.enc) {
        const e = camp.get('encounters', c.ref.enc);
        const w = e?.wild.find(x => x.wid === c.ref.wid);
        if (w) {
          w.health = c.health; w.status = c.status; w.ppUsed = { ...(c.ppUsed || {}) };
          if (b.status === 'done' && c.health <= 0 && !w.outcome) w.outcome = 'defeated';
          await camp.put('encounters', e, `${w.species}: from the battle`);
        }
        c.dirty = false;
      }
    }
  }
  /** Gives the EXP and Fatigue an ended battle left for sheets this person can change. */
  async function payAwards(b) {
    let paid = false;
    for (const a of b.result?.awards || []) {
      if (a.done) continue;
      const rec = camp.get(a.coll, a.id);
      if (!rec) { a.done = true; paid = true; continue; }
      if (!canEdit(rec)) continue;
      if (a.exp) await camp.put('pokemon', { ...rec, exp: Math.round(((+rec.exp || 0) + a.exp) * 100) / 100 }, `${rec.nickname || rec.species}: ${a.exp} Battle EXP`);
      if (a.fatigue) await camp.put('trainers', { ...rec, fatigue: (+rec.fatigue || 0) + a.fatigue }, `${rec.name}: 1 Fatigue (past the Training Limit)`);
      a.done = true; paid = true;
    }
    return paid;
  }
  async function change(fn, label) {
    const cur = battle();
    if (!cur) return;
    const b = clone(cur);
    const r = await fn(b);
    if (r === false) return;
    if (b.map) {   // the battle map: whoever left the field loses their square, and whoever came on gets one
      for (const c of b.combatants) if (c.pos && (c.fled || (!c.inBattle && c.kind !== 'trainer'))) delete c.pos;
      B.placeAll(b);
    }
    await writeSheets(b);
    await payAwards(b);
    await camp.put('battles', b, label);
    await syncTurns(camp, b.id, b);   // whose turn it is, for the alerts (alerts.js)
  }
  /** Catch-up: sheets left for this device, and wild Pokemon caught or gone on the Wild screen. */
  async function catchUp() {
    const b = battle();
    if (!b) return;
    const mineToWrite = b.combatants.some(c => c.dirty && c.ref?.coll && canEdit(camp.get(c.ref.coll, c.ref.id)));
    const awards = (b.result?.awards || []).some(a => !a.done && canEdit(camp.get(a.coll, a.id)));
    const gone = b.status === 'done' ? [] : b.combatants.filter(c => c.kind === 'wild' && c.inBattle && wildOutcome(c));
    if (!mineToWrite && !awards && !gone.length) return;
    await change(x => {
      for (const c of x.combatants) if (c.kind === 'wild' && c.inBattle && wildOutcome(c)) { c.inBattle = false; c.outcome = wildOutcome(c); addLog(x, `${c.name}: ${c.outcome}.`); }
    }, 'Battle: caught up');
  }
  const wildOutcome = c => { const e = camp.get('encounters', c.ref?.enc); return e?.wild.find(w => w.wid === c.ref.wid)?.outcome || ''; };

  // ---------------------------------------------------------------- rules data
  async function loadData() {
    try {
      const data = await loadRules(camp);
      for (const e of data.entries) {
        if (e.kind === 'move') R.moves.set(e.name, e.row);
        else if (e.kind === `pokemon-${setting}`) R.dex.set(e.name, e.row);
        else if (e.kind === `item-${itemSetting}` && !/Pricing|Travel Costs|Other Tables/i.test(e.section)) R.items.set(e.name, e.row);
        else if (e.kind === 'archetype' && (setting === 'tasmere' || !/Tasmere/i.test(e.section)) && !R.archetypes.has(e.name)) R.archetypes.set(e.name, e.row);
      }
    } catch (err) { console.warn('battle: no rules data', err); }
    draw();
  }
  /** A species in the dex: the exact name, else its only form ("Rattata" → "Rattata (Regional)"). */
  function findSpecies(text) {
    const q = String(text || '').trim().toLowerCase();
    const names = [...R.dex.keys()];
    const exact = names.find(k => k.toLowerCase() === q);
    if (exact) return exact;
    const forms = names.filter(k => k.toLowerCase().startsWith(`${q} (`));
    return forms.length === 1 ? forms[0] : '';
  }
  /** A combatant's moves, from its sheet as it is now (or the encounter's wild Pokemon). */
  function movesOf(c) {
    let ms = c.moves || [];
    if (c.ref?.coll === 'pokemon') ms = camp.get('pokemon', c.ref.id)?.moves || ms;
    else if (c.ref?.enc) ms = camp.get('encounters', c.ref.enc)?.wild.find(w => w.wid === c.ref.wid)?.moves || ms;
    return [...new Set(ms.map(m => String(m || '').trim()).filter(Boolean))];
  }
  const moveOf = name => B.moveInfo(name, R.moves.get(name) || [...R.moves].find(([k]) => k.toLowerCase() === String(name).toLowerCase())?.[1]);

  const held = holdWhileTyping(root, () => draw());
  // ---------------------------------------------------------------- drawing
  function draw() {
    if (held()) return;
    const b = battle();
    root.innerHTML = id ? (b ? (b.slim ? slimPage(b) : battlePage(b)) : '<section class="card"><p>This battle was deleted.</p><a href="#battles">All battles</a></section>') : listPage();
  }

  /** A finished battle shrunk to its result (housekeeping.js). */
  function slimPage(b) {
    return `<section class="card"><div class="lbl">${esc(D.shortDate(b.gameDate || ''))} · ended</div><h2 class="g">${esc(b.title || 'A battle')}</h2>
      <p>${esc(b.summary || b.result?.label || 'Ended')}</p>
      <p class="small muted">Only the result is kept once a battle has been over for a week and its EXP is paid out. What it did to sheets stays on them.</p>
      <div class="row"><a href="#battles">All battles</a>${camp.isOwner ? '<span class="spacer"></span><button class="small-key danger del-battle">Delete</button>' : ''}</div></section>`;
  }

  function listPage() {
    const all = camp.all('battles').sort((a, b) => (b.at || 0) - (a.at || 0));
    const live = all.filter(b => b.status !== 'done'), done = all.filter(b => b.status === 'done');
    const encs = camp.all('encounters').filter(e => e.status === 'open' && e.wild.some(w => !w.outcome) && !live.some(b => b.encounterId === e.id));
    const today = camp.today();
    const day = d => (d && d !== today ? D.shortDate(d) : '');
    // battles with the same name get the place they're at, then a number, so each can be told apart
    const placeOf = b => { const e = b.encounterId ? camp.get('encounters', b.encounterId) : null; return e?.placeName || ''; };
    const baseOf = b => [b.title || 'A battle', placeOf(b)].filter(Boolean).join(' · ');
    const count = new Map(), seen = new Map(), nameOf = new Map();
    for (const b of live) count.set(baseOf(b), (count.get(baseOf(b)) || 0) + 1);
    for (const b of [...live].reverse()) {   // oldest first: the first one started is #1
      const base = baseOf(b), n = (seen.get(base) || 0) + 1;
      seen.set(base, n);
      nameOf.set(b.id, count.get(base) > 1 ? `${base} #${n}` : base);
    }
    const hp = c => (mine(c) ? ` ${c.health}/${c.maxHealth}` : B.fainted(c) ? ' (fainted)' : '');
    const card = b => { const now = b.phase === 'turns' && b.turn ? byCid(b, b.turn) : null;
      const foes = b.combatants.filter(c => c.side === 'enemy' && B.isPokemon(c) && (c.inBattle || B.fainted(c)));
      const ready = foes.length > 0 && foes.every(c => B.fainted(c) || c.fled || !c.inBattle);
      return `<a class="scr bt-card ${ready ? 'ready' : ''}" href="#battles/${esc(b.id)}">
        <div class="row tight"><h2 class="g grow">${esc(nameOf.get(b.id))}</h2>${ready ? '<span class="att-pill warn">Ready to end</span>' : ''}</div>
        <div class="small">${esc([day(b.gameDate), `Round ${b.round}`, ready ? 'every enemy is down' : now ? `${now.name}'s turn` : PHASES[b.phase] || '', b.weather?.key].filter(Boolean).join(' · '))}</div>
        <div class="small muted">${esc(foes.map(c => `${c.name}${hp(c)}`).join(', ') || 'No enemy yet')}</div></a>`; };
    const side = encs.length || done.length;
    return `<div class="st-bar"><span class="spacer"></span><button class="primary new-battle">New battle</button></div>
      <div class="battles-dash ${side ? '' : 'no-side'}">
        <section class="bl-live">${live.length ? live.map(card).join('') : `<section class="scr bl-empty"><h2 class="g">No battle going on</h2>
          <p class="muted">Start one with New battle, or from an encounter.</p></section>`}</section>
        ${side ? `<section class="scr bl-side">
          ${encs.length ? `<div class="lbl">Ready to battle · open encounters</div>${encs.map(e => `<a class="key bl-enc" href="#battles/new/${esc(e.id)}"><strong>${esc(e.title || 'Encounter')}</strong><span class="sub">${esc(e.wild.filter(w => !w.outcome).map(w => `${w.species} R${w.rank}`).join(', '))}</span></a>`).join('')}` : ''}
          ${done.length ? `<div class="lbl" style="margin-top:6px">Past battles · ${done.length}</div>
          <div class="bl-past">${done.slice(0, 30).map(b => `<a class="bl-past-row" href="#battles/${esc(b.id)}"><span class="grow"><strong>${esc(b.title)}</strong>
            <span class="small muted">${esc([D.shortDate(b.gameDate || ''), b.slim ? b.summary : b.combatants.filter(c => B.isPokemon(c)).map(c => c.name).join(', ')].filter(Boolean).join(' · '))}</span></span>
            <span class="att-pill">${esc(b.result?.label || 'Ended')}</span></a>`).join('')}</div>` : ''}
        </section>` : ''}
      </div>`;
  }

  function battlePage(b) {
    const done = b.status === 'done';
    const order = B.roundOrder(b);
    const now = b.phase === 'turns' ? byCid(b, b.turn) : null;
    const inB = order.filter(c => !B.fainted(c));
    const out = b.combatants.filter(c => !c.inBattle || c.joinNext || B.fainted(c));
    // the middle card shows a combatant or a phase (phase:priority, phase:crowd); a new phase shows its own card
    if (view.phaseSeen !== `${b.round}:${b.phase}`) { if (String(view.sel).startsWith('phase:')) view.sel = null; view.phaseSeen = `${b.round}:${b.phase}`; }
    const crowdOn = !!b.crowd?.on;
    if (view.sel === 'phase:crowd' && !crowdOn) view.sel = null;
    const phaseSel = done ? '' : String(view.sel).startsWith('phase:') ? view.sel.slice(6)
      : view.sel ? '' : b.phase === 'priority' ? 'priority' : b.phase === 'crowd' && crowdOn ? 'crowd' : '';
    if (!phaseSel && !byCid(b, view.sel)) view.sel = null;
    const sel = byCid(b, view.sel) || now || inB[0] || b.combatants[0];
    const phaseRow = (key, label, sub) => `<li><button class="order-row pick-phase phase-row ${phaseSel === key ? 'sel' : ''} ${b.phase === key ? 'cur' : ''}" data-phase="${key}" aria-pressed="${phaseSel === key}">
      <span class="init g" aria-hidden="true">${key === 'priority' ? pkIcon('bt-priority', 20) : '📣'}</span><span class="grow"><span class="order-name"><strong>${label}</strong><span class="small muted">${sub}</span></span></span></button></li>`;
    const declared = b.combatants.filter(c => c.priority && c.inBattle && !B.fainted(c)).length;
    const fans = crowdOn ? spectators(b) : [];
    const w = b.weather;
    return `<div class="battle-dash${b.map && !view.mapHidden ? ' with-map' : ''}">
    <section class="scr bt-head">
      <div class="row wrap"><a href="#battles" class="back" aria-label="All battles">←</a><h1>${esc(b.title)}</h1>
        ${done ? `<span class="pill dark">${esc(b.result?.label || 'Ended')}</span>` : `<span class="pill dark">Round ${esc(b.round)} · ${PHASES[b.phase]}</span>`}
        ${done ? '' : fieldChips(b)}
        <span class="spacer"></span>
        ${b.map ? `<button class="small map-toggle" aria-expanded="${!view.mapHidden}">${view.mapHidden ? 'Show the map' : 'Hide the map'}</button>` : done ? '' : '<button class="small map-new" title="A square grid to move Pokemon and trainers on">Use a battle map</button>'}
        ${!done && camp.isOwner ? menu('⋯', '<button class="danger-text del-battle">Delete the battle</button>', { label: 'More', right: true }) : ''}</div>
      ${done ? resultHtml(b) : phaseHtml(b, now)}
    </section>
    ${b.map && !view.mapHidden ? mapHtml(b, sel, now) : ''}
    <section class="scr bt-order"><div class="lbl">${done ? 'At the end' : 'Turn order'}</div>
      <ol class="plain order-list">${done ? '' : phaseRow('priority', 'Priority Phase', b.phase === 'priority' ? (declared ? `${declared} declared` : 'now') : declared ? `${declared} declared` : 'done this round')}
        ${inB.map(c => orderRow(b, c, phaseSel ? { cid: '' } : sel)).join('') || '<li class="muted small">No one is in battle.</li>'}
        ${crowdOn && !done ? phaseRow('crowd', 'Crowd Phase', b.phase === 'crowd' ? 'cheer now' : fans.length ? `${fans.length} in the crowd` : 'no one in the crowd') : ''}</ol>
      ${out.length ? `<div class="lbl">Not in battle</div><ol class="plain order-list">${out.map(c => orderRow(b, c, phaseSel ? { cid: '' } : sel)).join('')}</ol>` : ''}
      ${done ? '' : `<div class="row bt-add">${camp.isOwner ? '<button class="add-foe small">Add Pokemon</button>' : ''}<button class="add-trainer small">Add trainer</button></div>`}
    </section>
    ${phaseSel === 'priority' ? priorityCard(b) : phaseSel === 'crowd' ? `<section class="scr bt-focus phase-card">${crowdHtml(b)}</section>`
      : sel ? focusHtml(b, sel, now) : '<section class="scr bt-focus"><p class="muted">No one in this battle yet.</p></section>'}
    <section class="scr bt-side">
      ${limitNotes(b)}
      <div class="lbl">Log</div>
      ${logHtml(b)}
    </section>
    </div>`;
  }

  // ---------------------------------------------------------------- the battle map
  /** Whose combatant c is: the GM's (every one), or a player's own trainer and Pokemon (its sheet is theirs).
   *  🏠 A player controls only those, and sees only the name and picture of everyone else's. */
  const mine = c => camp.isOwner || (!!c?.ref?.coll && canEdit(camp.get(c.ref.coll, c.ref.id)));
  /** Who can move c's token: the same people. */
  const canMove = mine;
  const onTurn = (b, c) => b.status !== 'done' && b.phase === 'turns' && b.turn === c.cid;
  const TILE_CLASS = { T: 'tree', R: 'rock', H: 'wall', L: 'lava', b: 'brush', w: 'water', p: 'path', s: 'sand', i: 'ice' };
  /** How c moves over terrain: a Pokemon's Movement from the dex (Swimming, Climbing, Flying,
   *  Levitating); ⚠️ a trainer walks. */
  function mvOf(c) {
    if (!c || c.kind === 'trainer') return {};
    const name = R.dex.has(c.species) ? c.species : findSpecies(c.species || '');
    return M.movementOf(name ? R.dex.get(name)?.Movement : '');
  }
  const mvLabel = mv => [mv.swim && 'Swimming', mv.climb && 'Climbing', mv.fly && 'Flying or Levitating'].filter(Boolean).join(', ');
  /** The theme for a new map: from the encounter's place, its biome and habitats, else a plain grid. */
  function defaultTheme(b) {
    const enc = b.encounterId ? camp.get('encounters', b.encounterId) : null;
    const place = enc?.placeId ? findPlace(camp, enc.placeId) : null;
    const biome = place?.biomeId ? camp.get('biomes', place.biomeId) : null;
    return M.themeFor([enc?.title, enc?.placeName, place?.name, place?.kind, biome?.name, biome?.habitats, ...(enc?.steps || []).map(st => st.text)].filter(Boolean).join(' '));
  }
  /** Lays out the map's terrain for its theme and seed, leaving the squares tokens stand on clear. */
  function layTerrain(b, theme, seed) {
    b.map.theme = theme || '';
    b.map.seed = seed ?? b.map.seed ?? M.newSeed();
    const keep = b.combatants.filter(c => B.onMap(c) && c.pos.x < b.map.w && c.pos.y < b.map.h).map(c => c.pos);
    b.map.terrain = M.generate(b.map.theme, b.map.w, b.map.h, b.map.seed, keep);
  }
  /** The grid: one button a square, a token on each occupied one. On the selected creature's turn its
   *  reach is shaded. */
  function mapHtml(b, sel, now) {
    const { w, h } = b.map;
    const done = b.status === 'done';
    const mover = sel && B.onMap(sel) && canMove(sel) && !done ? sel : null;
    const turn = !!mover && onTurn(b, mover);
    const left = turn ? B.moveLeft(mover) : 0;
    const mv = mover ? mvOf(mover) : {};
    const steps = mover ? B.stepsFrom(b, mover.pos, mv) : null;
    const ter = b.map.terrain || '';
    const gender = c => (c.ref?.coll === 'pokemon' ? camp.get('pokemon', c.ref.id)?.gender : c.gender);
    const cells = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const c = B.occupant(b, x, y);
      const tile = ter[y * w + x] || '.';
      const blocked = mover ? !M.canEnter(tile, mv) : M.BLOCKS.has(tile);
      const d = steps ? steps[y * w + x] : 0;
      const reach = turn && !c && !blocked && d <= left;
      const cls = ['gm-cell', TILE_CLASS[tile] ? `t-${TILE_CLASS[tile]}` : '', blocked ? 'blocked' : '', reach ? 'reach' : '', c ? `tok ${c.side === 'enemy' ? 'enemy' : 'party'}` : '', c && c.cid === sel?.cid ? 'sel' : '',
        c && now && c.cid === now.cid ? 'cur' : '', c && B.fainted(c) ? 'out' : '', c?.kind === 'trainer' ? 'trainer' : ''].filter(Boolean).join(' ');
      const pct = c?.maxHealth ? Math.max(0, Math.min(100, c.health / c.maxHealth * 100)) : 0;
      const away = !mover || blocked ? '' : d === Infinity ? 'no way there' : `${d} square${d === 1 ? '' : 's'}`;
      const where = tile !== '.' ? `, ${M.TILE_NAMES[tile]}` : '';
      const own = c && mine(c);
      const label = c ? `${c.name}, ${c.side === 'enemy' ? 'enemy' : 'party'}${own ? `, ${c.health} of ${c.maxHealth} Health` : ''}${where}` : `Square ${x + 1}, ${y + 1}${where}${blocked ? ': blocked' : away ? `, ${away}` : ''}`;
      cells.push(`<button class="${cls}" data-x="${x}" data-y="${y}" aria-label="${esc(label)}" title="${esc(c ? (own ? `${c.name} · ${c.health}/${c.maxHealth}` : c.name) : blocked ? `${M.TILE_NAMES[tile]}: blocks movement` : away)}">${c
        ? `${avatar({ species: B.isPokemon(c) && c.species, gender: gender(c), label: c.name, bg: B.isPokemon(c) ? typeFill(B.defTypes(c)) : '#23262d', cls: 'gm-av', upload: spriteOf(c) })}${own ? `<span class="gm-hp ${pct <= 50 ? 'low' : ''}"><span style="width:${pct}%"></span></span>` : ''}`
        : ''}</button>`);
    }
    const note = !sel || done ? '' : !B.onMap(sel) ? `${esc(sel.name)} isn't on the map.`
      : !canMove(sel) ? `${esc(sel.name)} is moved by ${sel.ref?.coll ? 'their player or ' : ''}the GM.`
      : turn ? `<strong>${esc(sel.name)}</strong>: ${left} of ${B.moveSpeed(sel)} squares left this turn${sel.sprint ? ' (Sprinting)' : ''}${mvLabel(mv) ? ` · ${esc(mvLabel(mv))}` : ''}. Tap a square to move.`
      : `<strong>${esc(sel.name)}</strong>: free move (pushed or setting up). Tap a square.`;
    return `<section class="scr bt-map">
      <div class="row wrap gm-bar"><span class="small gm-note">${note}</span><span class="spacer"></span>
        ${help(ter ? 'Diagonals cost 1, then 2, in turn. Water costs double without Swimming. Trees, rock and buildings need Climbing; lava, Flying or Levitating. The rest is scenery.' : 'Diagonals cost 1, then 2, in turn.')}
        ${done ? '' : menu('⚙ Map', `<label class="small">Theme <select class="map-theme" aria-label="Map theme"><option value="">Plain grid</option>${Object.entries(M.THEMES).map(([k, t]) => `<option value="${k}" ${b.map.theme === k ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}</select></label>
          <label class="small gm-size">Size <input type="number" class="map-w pts" min="${B.MAP_MIN}" max="${B.MAP_MAX}" value="${w}" aria-label="Map width" inputmode="numeric"> × <input type="number" class="map-h pts" min="${B.MAP_MIN}" max="${B.MAP_MAX}" value="${h}" aria-label="Map height" inputmode="numeric"></label>
          ${b.map.theme ? '<button class="map-reroll" title="A new layout of the same theme">Lay it out again</button>' : ''}
          <button class="danger-text map-del">Remove the map</button>`, { label: `Map settings: ${b.map.theme && M.THEMES[b.map.theme] ? `${M.THEMES[b.map.theme].label}, ` : ''}${w} × ${h}`, right: true, cls: 'gm-set' })}</div>
      <div class="gm-wrap"><div class="gm-grid floor-${esc(M.THEMES[b.map.theme]?.floor || 'plain')} ${turn ? 'moving' : ''}" style="--gw:${w};--gh:${h}" role="group" aria-label="Battle map">${cells.join('')}</div></div>
    </section>`;
  }
  /** A tap on a square: a token there is selected; an empty one is where the selected token moves. */
  async function mapTap(x, y) {
    const b = battle();
    if (!b?.map) return;
    const there = B.occupant(b, x, y);
    if (there) { view.sel = there.cid; return draw(); }
    const sel = byCid(b, view.sel) || (b.phase === 'turns' ? byCid(b, b.turn) : null);
    if (!sel || b.status === 'done' || !B.onMap(sel) || !canMove(sel)) return;
    const mv = mvOf(sel), tile = b.map.terrain?.[y * b.map.w + x] || '.';
    if (!M.canEnter(tile, mv)) return toast(`${sel.name} can't go into ${M.TILE_NAMES[tile]}${tile === 'L' ? ' without Flying or Levitating' : ' without Climbing'}.`, { error: true });
    const d = B.stepsFrom(b, sel.pos, mv)[y * b.map.w + x];
    const left = B.moveLeft(sel);
    if (onTurn(b, sel) && d > left) {
      const stop = (sel.status || []).find(s => B.NO_MOVING.includes(s)) || (B.fainted(sel) ? 'fainted' : '');
      const why = B.moveSpeed(sel) === 0 ? `${sel.name} can't move${stop ? ` (${stop})` : ''}.`
        : d === Infinity ? `Something's in the way: ${sel.name} can't get there.` : `That's ${d} squares, and ${sel.name} has ${left} left this turn.`;
      if (!await confirmBox('Further than it can move', `${why} Move anyway?`, { yes: 'Move anyway' })) return;
    }
    view.sel = sel.cid;
    return change(bb => {
      const c = byCid(bb, sel.cid);
      if (!c?.pos || !bb.map || B.occupant(bb, x, y) || !M.canEnter(bb.map.terrain?.[y * bb.map.w + x] || '.', mv)) return false;
      const far = B.stepsFrom(bb, c.pos, mv)[y * bb.map.w + x];
      const n = far === Infinity ? B.gridDist(c.pos, { x, y }) : far;
      c.pos = { x, y };
      const own = onTurn(bb, c);
      if (own) c.moved = (+c.moved || 0) + n;
      addLog(bb, `${c.name} ${own ? 'moves' : 'is moved'} ${n} square${n === 1 ? '' : 's'}.`);
    }, 'Battle: a move on the map');
  }

  /** One line of the turn order: initiative, name, Health, notes, and the side's colour. */
  function orderRow(b, c, sel) {
    const pct = c.maxHealth ? Math.max(0, Math.min(100, (c.health / c.maxHealth) * 100)) : 0;
    const iv = B.initValue(c);
    const tr = c.trainerCid ? byCid(b, c.trainerCid) : null;
    const cur = c.cid === b.turn && b.phase === 'turns';
    const own = mine(c);
    const sub = !own ? esc(c.kind === 'trainer' ? 'Trainer' : c.kind === 'wild' ? 'Wild' : tr ? `${tr.name}'s` : 'Pokemon')
      : c.kind === 'trainer' ? `Trainer · PHY ${esc(c.phy || '?')}` : `${esc(c.kind === 'wild' ? 'Wild' : c.species && c.species !== c.name ? c.species : tr ? `${tr.name}'s` : 'Pokemon')} · R${c.rank}`;
    const stages = B.STAGE_STATS.filter(([k]) => c.stages?.[k]).map(([k, l]) => `${l.replace('Attack', 'Atk').replace('Defense', 'Def').replace('Speed', 'Spe')} ${c.stages[k] > 0 ? '+' : ''}${c.stages[k]}`);
    const note = !own ? [c.fled ? 'Fled' : ''].filter(Boolean) : [...(c.status || []), ...stages, B.dead(c) ? 'Dead' : B.fainted(c) ? 'Fainted' : '', c.fled ? 'Fled' : '', c.joinNext && c.inBattle ? 'Joins next round' : '', c.dodge ? (c.kind === 'trainer' ? 'Dodge Dance' : 'Dodging') : '', c.hiding ? 'Hiding' : '', B.obscureOf(c, b) ? `${B.obscureOf(c, b)} Obscurement` : '', c.restrained ? 'Restrained' : '', c.priority && b.phase !== 'crowd' ? 'Priority' : ''].filter(Boolean);
    return `<li><button class="order-row pick-c ${c.cid === sel.cid ? 'sel' : ''} ${cur ? 'cur' : ''} ${B.fainted(c) || c.fled ? 'out' : ''}" data-cid="${esc(c.cid)}" aria-pressed="${c.cid === sel.cid}">
      <span class="init g" title="Turn order">${iv ?? '–'}</span>
      <span class="grow"><span class="order-name"><strong>${esc(c.name)}</strong><span class="small muted">${sub}</span></span>
        ${own ? `<span class="pk-hp"><span class="bar thin ${pct <= 50 ? 'low' : ''}"><span style="width:${pct}%"></span></span><span class="small"><strong>${esc(c.health)}/${esc(c.maxHealth)}</strong></span></span>` : ''}
        ${note.length ? `<span class="order-note">${esc(note.join(' · '))}</span>` : ''}</span>
      <span class="side ${c.side === 'enemy' ? 'enemy' : 'party'}" title="${c.side === 'enemy' ? 'Enemy' : 'Party'}"></span></button></li>`;
  }

  /** Someone else's combatant, for a player: its picture and name, and nothing to change. */
  function othersFocus(b, c, now) {
    const tr = c.trainerCid ? byCid(b, c.trainerCid) : null;
    const acting = now && now.cid === c.cid;
    const pk = B.isPokemon(c);
    const who = `${acting ? 'Now acting · ' : ''}${c.side === 'enemy' ? (c.kind === 'wild' ? 'Wild · enemy' : 'Enemy') : 'Party'}${tr ? ` · ${esc(tr.name)}'s` : ''}`;
    return `<section class="scr bt-focus others ${acting ? 'acting' : ''}" data-cid="${esc(c.cid)}">
      <div class="pk-head">${avatar({ species: pk && c.species, gender: c.gender, label: c.name, bg: '#e9ebe6', cls: 'big', upload: spriteOf(c) })}
        <div class="grow"><div class="lbl ${acting ? 'acting-lbl' : ''}">${who}</div><h2>${esc(c.name)}</h2></div></div>
      <p class="muted small">${c.side === 'enemy' ? 'The GM runs' : `${tr ? esc(tr.name) : 'Its player'} and the GM run`} ${c.kind === 'trainer' ? 'this trainer' : 'this Pokemon'}.</p>
    </section>`;
  }

  /** The selected combatant: everything to play its turn. */
  function focusHtml(b, c, now) {
    if (!mine(c)) return othersFocus(b, c, now);
    const done = b.status === 'done';
    const pct = c.maxHealth ? Math.max(0, Math.min(100, (c.health / c.maxHealth) * 100)) : 0;
    const tr = c.trainerCid ? byCid(b, c.trainerCid) : null;
    const sheet = c.ref?.coll === 'pokemon' ? camp.get('pokemon', c.ref.id) : null;
    const nat = sheet ? C.NATURES[sheet.nature] : null;
    const types = B.defTypes(c);
    const acting = now && now.cid === c.cid;
    const pk = B.isPokemon(c);
    const g = sheet?.gender === 'Male' ? '<span class="g-m" title="Male">♂</span> ' : sheet?.gender === 'Female' ? '<span class="g-f" title="Female">♀</span> ' : '';
    const who = acting ? `Now acting${tr ? ` · ${esc(tr.name)}'s` : ''}` : c.side === 'enemy' ? (c.kind === 'wild' ? 'Wild · enemy' : `Enemy${tr ? ` · ${esc(tr.name)}'s` : ''}`) : `Party${tr ? ` · ${esc(tr.name)}'s` : ''}`;
    const SH = { atk: 'Atk', def: 'Def', spa: 'Sp. Atk', spd: 'Sp. Def', spe: 'Spe', hp: 'HP' };
    const mark = k => !nat || nat.up === nat.down ? '' : nat.up === k ? ' ▲' : nat.down === k ? ' ▼' : '';
    const kind = sheet?.companion?.kind || 'friendship';
    const chips = [
      // the nature's ▲ and ▼ show on the stat tiles below; the chip names it (and says them on hover)
      nat ? `<span class="chip-i" ${nat.up !== nat.down ? `title="${esc(`${sheet.nature}: ▲ ${SH[nat.up]}, ▼ ${SH[nat.down]}`)}"` : ''}><strong>${esc(sheet.nature)}</strong></span>` : '',
      sheet ? (() => { const cp = +sheet.companion?.points || 0, mx = C.COMPANION[kind], ed = !done && canEdit(sheet), lbl = `${kind[0].toUpperCase()}${kind.slice(1)}`;
        return `<span class="chip-i cp-chip" title="${esc(lbl)}">${ed ? `<button class="icon cp-step" data-d="-1" ${cp <= 0 ? 'disabled' : ''} aria-label="${lbl} −1">−</button>` : ''}<span aria-hidden="true">${kind === 'friendship' ? pkIcon('bt-friendship', 16) : esc(lbl)}</span><span class="sr-only">${lbl}</span> <strong>${cp}/${esc(mx)}</strong>${ed ? `<button class="icon cp-step" data-d="1" ${cp >= mx ? 'disabled' : ''} aria-label="${lbl} +1">+</button>` : ''}</span>`; })() : '',
      c.heldItem ? `<span class="chip-i">${esc(c.heldItem)}</span>` : '',
      c.tera ? `<span class="chip-i tera-chip" style="--tera:${TYPE[c.teraType]?.[0] || '#74cdd2'}">${pkIcon('bt-tera', 16)} Tera ${esc(c.teraType)}</span>` : '', c.boss ? '<span class="chip-i">Boss</span>' : '',
      c.dirty ? '<span class="chip-i muted" title="Its sheet is updated from its player\'s device or the owner\'s">Sheet not updated yet</span>' : '',
      ...(c.status || []).map(s => statusPill(s, `${c.timers?.[s] && B.TIMED.includes(s) ? ` (${c.timers[s]})` : ''}${!done ? ` <button class="icon c-unstatus" data-s="${esc(s)}" aria-label="Remove ${esc(s)}">×</button>` : ''}`)),
      (() => { const ob = B.obscureOf(c, b);
        return ob ? `<span class="pill status obscure" title="Minus this on its attack and spot rolls (Rules/14)">${esc(ob)} Obscurement (−${B.OBSCURE[ob]})${!done ? ` <button class="icon c-unobscure" aria-label="Remove ${esc(ob)} Obscurement">×</button>` : ''}</span>` : ''; })(),
      done ? '' : (() => { const ob = B.obscureOf(c, b);
        return `<select class="c-cond add-chip" aria-label="Add a condition or Obscurement"><option value="">+ Condition</option>
          <optgroup label="Status">${C.STATUSES.filter(s => !(c.status || []).includes(s)).map(s => `<option value="s:${esc(s)}">${esc(s)}</option>`).join('')}</optgroup>
          <optgroup label="Obscurement (Rules/14)">${Object.entries(B.OBSCURE).filter(([k]) => k && k !== ob).map(([k, n]) => `<option value="o:${k}">${k} Obscurement (−${n})</option>`).join('')}</optgroup></select>`; })(),
    ].join('');
    const last = view.last[c.cid];
    const moves = pk ? movesOf(c) : [];
    return `<section class="scr bt-focus ${acting ? 'acting' : ''}" data-cid="${esc(c.cid)}">
      <div class="pk-head">${avatar({ species: pk && c.species, gender: sheet?.gender || c.gender, label: c.name, bg: pk ? typeFill(types) : '#23262d', cls: 'big', upload: spriteOf(c) })}
        <div class="grow"><div class="lbl ${acting ? 'acting-lbl' : ''}">${who}</div>
          <h2>${esc(c.name)} <span class="muted sub">${c.kind === 'trainer' ? `Trainer · Level ${c.level}` : `${g}${esc(c.species && c.species !== c.name ? `${c.species} · ` : '')}Rank ${c.rank}${c.ability ? ` · ${esc(c.ability)}` : ''}`}</span></h2></div>
        ${pk ? typeLoz(types, { big: true }) : ''}</div>
      <div class="chips-i">${chips}</div>
      <div class="hp-line">${done ? '' : `<button class="pm hp" data-d="-1" aria-label="1 damage">−</button>`}
        <div class="grow"><div class="lbl-row"><span class="lbl">Health · dies at ${esc(c.deathAt)}</span>
          <span>${done ? `<strong>${esc(c.health)}</strong>` : `<input type="number" class="c-health hp-in" value="${esc(c.health)}" min="${esc(c.deathAt)}" max="${esc(c.maxHealth)}" aria-label="${esc(c.name)} Health" inputmode="numeric">`}<strong> / ${esc(c.maxHealth)}</strong></span></div>
          <span class="bar ${pct <= 50 ? 'low' : ''}"><span style="width:${pct}%"></span></span></div>
        ${done ? '' : `<button class="pm hp" data-d="1" aria-label="Heal 1">+</button>`}</div>
      ${!done ? (() => { const set = B.STAGE_STATS.filter(([k]) => +c.stages?.[k]);
        return `<details class="stage-fold" data-fold="${esc(c.cid)}" ${view.stagesOpen.has(c.cid) ? 'open' : ''}><summary><span class="lbl">Stages</span>
          <span class="stage-sum">${set.length ? set.map(([k]) => { const v = +c.stages[k]; return `<span class="${v > 0 ? 'pos' : 'neg'}">${esc(SH[k])} ${v > 0 ? '+' : ''}${v}</span>`; }).join(' ') : '<span class="muted">all 0</span>'}</span></summary>
        <div class="lbl-row"><span class="lbl muted">−12 to +12 · moves apply theirs · change by hand here</span><button class="link small stage-reset">Reset</button></div>
        <div class="stage-grid">${B.STAGE_STATS.map(([k, l]) => { const v = +c.stages?.[k] || 0;
          return `<div class="stage-cell ${v ? 'set' : ''}"><button class="st stage-btn" data-k="${k}" data-d="-1" aria-label="Lower ${l}">−</button>
            <span><span class="lbl">${esc(SH[k])}</span><strong class="${v > 0 ? 'pos' : v < 0 ? 'neg' : ''}">${v > 0 ? '+' : ''}${v}</strong></span>
            <button class="st stage-btn" data-k="${k}" data-d="1" aria-label="Raise ${l}">+</button></div>`; }).join('')}</div></details>`; })() : ''}
      ${c.kind === 'trainer' ? archetypeBlock(b, c) : ''}
      ${!pk && !done && c.inBattle && !c.fled ? trainerBlock(b, c) : ''}
      ${pk && !B.fainted(c) ? `<div><div class="lbl" style="margin-bottom:6px">Roll a stat · die + Rank + stage</div>
        <div class="roll-keys seven">${B.ROLL_STATS.map(([k, l]) => { const ex = B.statExpr(c, k, b);
          return `<button class="key stat-roll ${mark(k) === ' ▲' ? 'up' : mark(k) === ' ▼' ? 'down' : ''}" data-k="${k}" title="${esc(`${l}: ${ex}`)}"><span class="lbl">${esc(SH[k])}${mark(k)}</span><strong>${esc(ex.replace('! ', ' ').replace(/ \+ /g, '+').replace(/ - /g, '−').replace(/^(\S+) /, '$1'))}</strong></button>`; }).join('')}
          <button class="key charm-roll" title="Charm: d10 (every Pokemon has one, no Rank added)"><span class="lbl">Charm</span><strong>d10</strong></button></div></div>
        <div class="lcd" data-for="${esc(c.cid)}" aria-live="polite" ${last ? '' : 'hidden'}>${last ? `<span class="n">${esc(last.n)}</span><span>${esc(last.text)}</span>` : ''}</div>` : ''}
      ${moves.length && !done && c.inBattle && !B.fainted(c) ? `<div class="move-keys four">${moves.slice(0, 6).map(m => { const mv = moveOf(m);
        const pp = B.ppOf(c, mv), out = pp && pp.left <= 0, wait = !actNow(b, c);
        return `<button class="key attack ${out ? 'spent' : ''}" data-move="${esc(m)}" ${out || wait ? 'disabled' : ''} title="${esc(out ? `${m}: no PP left. It comes back with rest (Rules/06).` : wait ? `${m}: ${waitWhy(b, c)}` : `Use ${m}`)}"><strong>${esc(m)}</strong><span class="sub">${mv.type ? `${typeLoz([mv.type])} ${categoryIcon(mv.category)}${mv.base ? ` <span class="dmg" title="Base Damage">${uiIcon('sword', 12)}${esc(mv.base)}</span>` : ''}${pp ? ` <span class="pp" title="PP left">PP ${pp.left}/${pp.max}</span>` : ''}` : 'Pick from the list'}</span></button>`; }).join('')}</div>` : ''}
      ${(acts => acts ? `<div class="bt-acts">${acts}</div>` : '')(done ? '' : actionsHtml(b, c, moves))}
    </section>`;
  }

  // ---------------------------------------------------------------- Trainer Actions (🏠 Rules/07)
  const tSheet = c => (c.ref?.coll === 'trainers' ? camp.get('trainers', c.ref.id) : null);
  /** A trainer's roll: the Physique die + Trainer Level (+ the skill's points). 🏠 Athletics and Subtlety use Physique. */
  function tExpr(c, skill = '', adv = 0) {
    const t = tSheet(c);
    const die = t?.stats?.PHY || c.phy || 'd4';
    const pts = !skill ? 0 : t ? +t.skills?.[skill] || 0 : skill === 'Athletics' ? +c.athletics || 0 : 0;
    return `${die}! + ${(+(t?.level ?? c.level) || 0) + pts}${adv > 0 ? ` + ${adv}adv` : ''}`;
  }
  /** A trainer stat roll (Rules/02): the stat's die + Trainer Level, or '' with no die. */
  function tStatExpr(c, k) {
    const t = tSheet(c), die = t?.stats?.[k] || (k === 'PHY' ? c.phy : '');
    return die ? `${die}! + ${+(t?.level ?? c.level) || 0}` : '';
  }
  // ---------------------------------------------------------------- the trainer's Archetypes
  /** Uses of an archetype's Battle Ability: per battle on the combatant (a new battle starts fresh);
   *  per day on the sheet, for that in-game day; per session on the sheet, until reset by hand. */
  function archUsed(c, name, per) {
    if (per === 'battle') return +c.archUses?.[name] || 0;
    const u = tSheet(c)?.archUses?.[name];
    if (!u) return 0;
    return per === 'day' ? (u.day === C.gameDate(camp) ? +u.used || 0 : 0) : +u.used || 0;
  }
  function archetypeBlock(b, c) {
    const t = tSheet(c);
    const names = (t?.archetypes || []).filter(Boolean);
    if (!names.length) return '';
    const done = b.status === 'done';
    return `<div class="bt-arch"><div class="lbl" style="margin-bottom:6px">Archetype${names.length > 1 ? 's' : ''}</div>${names.map(n => {
      const row = R.archetypes.get(n);
      if (!row) return `<div class="arch-card"><strong>${esc(n)}</strong> <span class="muted small">(not in the rules data)</span></div>`;
      const u = C.abilityUses(row['Battle Ability'], t);
      const used = u ? archUsed(c, n, u.per) : 0, left = u ? Math.max(0, u.max - used) : 0;
      const canUse = !done && (u?.per === 'battle' || canEdit(t));
      const per = u ? { battle: 'this battle', day: 'today', session: 'this session' }[u.per] : '';
      // one line: the archetype, its Battle Ability's name and the uses; the rules text is behind the "?"
      // (the flavour text is on the character sheet)
      const text = String(row['Battle Ability'] || '');
      const ability = (text.match(/^\s*([^-–:.]{2,40}?)\s+[-–:]\s/) || [])[1] || '';
      return `<div class="row wrap arch-line" ${u ? `data-arch="${esc(n)}" data-per="${esc(u.per)}"` : ''}>
        <strong>${esc(n)}</strong>${ability ? ` <span class="muted">· ${esc(ability)}</span>` : ''} ${text ? help(`Battle: ${text}${u ? ` (Max: ${u.how})` : ''}`) : ''}
        ${u ? `<span class="spacer"></span><span class="arch-ctl"><span class="badge ${left ? 'safe' : 'unsafe'}" title="${esc(`${left} of ${u.max} uses left ${per}. Max: ${u.how}`)}">${left}/${esc(u.max)} left${u.per === 'battle' ? '' : ` ${per}`}</span>
          <button class="arch-use small" ${canUse && left ? '' : 'disabled'}>Use it</button>
          ${canUse && used ? `<button class="arch-undo small" title="Undo a use">↶ Undo</button>` : ''}
          ${u.per === 'session' && canUse && used ? `<button class="arch-reset small" title="Reset the uses for a new session">New session</button>` : ''}</span>` : ''}</div>`;
    }).join('')}</div>`;
  }
  /** Adds by (1 or −1) to the uses of a trainer's archetype ability; by 0 resets a per-session count. */
  async function useArch(cid, name, per, by) {
    const c = byCid(battle(), cid), t = tSheet(c);
    if (!c || !t) return;
    const u = C.abilityUses(R.archetypes.get(name)?.['Battle Ability'], t);
    if (!u) return;
    const used = archUsed(c, name, per);
    const next = by === 0 ? 0 : Math.max(0, Math.min(u.max, used + by));
    if (next === used) return;
    const line = by > 0 ? `${c.name} uses ${name}'s Battle Ability (${u.max - next}/${u.max} left).` : by < 0 ? `${c.name}: one use of ${name}'s Battle Ability undone.` : `${c.name}: ${name}'s uses are reset for a new session.`;
    if (per === 'battle') return change(b => { const y = byCid(b, cid); y.archUses = { ...(y.archUses || {}), [name]: next }; addLog(b, line); }, `Battle: ${name}`);
    if (!canEdit(t)) return;
    await camp.put('trainers', { ...t, archUses: { ...(t.archUses || {}), [name]: { used: next, day: C.gameDate(camp) } } }, `${t.name}: ${name} uses`);
    return change(b => { addLog(b, line); }, `Battle: ${name}`);
  }

  const wildTargets = b => b.combatants.filter(x => x.kind === 'wild' && x.ref?.enc && !x.fled && !x.outcome && !wildOutcome(x) && (x.inBattle || B.fainted(x)));
  const otherTrainers = (b, c) => b.combatants.filter(x => x.kind === 'trainer' && x.cid !== c.cid && x.inBattle && !x.fled);
  function trainerBlock(b, c) {
    const t = tSheet(c), mineT = !t || canEdit(t), last = view.last[c.cid];
    const wild = wildTargets(b).length, foes = otherTrainers(b, c).length, flee = B.fleeTarget(b, c);
    const now = actNow(b, c);
    // plain buttons, the most used first; what each does is in its tooltip
    const key = (cls, name, sub, on = true) => `<button class="${cls}" ${on ? '' : 'disabled'} title="${esc(sub)}">${name}</button>`;
    const short = ex => ex.replace('! ', ' ').replace(/ \+ /g, '+');
    const acts = [
      key('t-throw', 'Throw Ball…', wild ? 'At a wild Pokemon' : 'No wild Pokemon in this battle', wild && mineT),
      key('t-item', 'Use Item…', 'On one of your Pokemon', mineT && !!t),
      key('t-attack', 'Attack a trainer…', foes ? 'Athletics vs Athletics or Subtlety' : 'No other trainer in battle', !!foes),
      key(`t-hide ${c.hiding ? 'on' : ''}`, c.hiding ? 'Stop hiding' : 'Hide', 'Cover, or Advantage on staying unseen'),
      key('t-sprint', 'Sprint', 'Move your speed again'),
      key(`dodge ${c.dodge ? 'on' : ''}`, c.dodge ? 'Stop the Dodge Dance' : 'Dodge Dance', 'Advantage on defending rolls'),
      key('t-flee', 'Flee', flee === null ? 'No opponent to outrun' : `Athletics vs ${flee} (their best Speed + Rank)`)];
    return `<div><div class="lbl" style="margin-bottom:6px">Roll · die + Trainer Level</div>
        <div class="roll-keys seven">${C.TRAINER_STATS.map(([k, l]) => { const ex = tStatExpr(c, k);
          return `<button class="key t-stat" data-k="${k}" data-l="${esc(l)}" ${ex ? '' : 'disabled'} title="${esc(`${l}: ${ex || 'no die yet'}`)}"><span class="lbl">${k}</span><strong>${esc(ex ? short(ex) : '–')}</strong></button>`; }).join('')}${['Athletics', 'Subtlety'].map(k =>
          `<button class="key t-roll" data-skill="${k}" title="${esc(`${k} (Physique): ${tExpr(c, k)}`)}"><span class="lbl">${k}</span><strong>${esc(short(tExpr(c, k)))}</strong></button>`).join('')}</div>
        <div class="lcd" data-for="${esc(c.cid)}" aria-live="polite" ${last ? '' : 'hidden'}>${last ? `<span class="n">${esc(last.n)}</span><span>${esc(last.text)}</span>` : ''}</div></div>
      <div class="tr-acts-box"><div class="lbl" style="margin-bottom:6px">Trainer Action · one each turn, after moving ${help('Throw Ball, Use Item and Attack a trainer open a dialog. Hover a button to see what it does.')}</div>
        ${now ? `<div class="row wrap tr-acts">${acts.join('')}</div>` : `<p class="muted small" style="margin:0">${esc(b.phase === 'turns' ? `Trainer Action on ${c.name}'s turn.` : waitWhy(b, c))}</p>`}</div>`;
  }
  function showRoll(cid, r, text) {
    view.last[cid] = { n: r.total, text };
    const shown = root.querySelector(`.lcd[data-for="${CSS.escape(cid)}"]`);
    if (shown) { shown.hidden = false; shown.innerHTML = `<span class="n">${esc(r.total)}</span><span>${esc(text)}</span>`; }
  }

  /** Throw Ball: the Wild screen's throw, at a wild Pokemon in this battle. */
  function throwAt(cid) {
    const b = battle(), c = byCid(b, cid), t = tSheet(c);
    const go = w => {
      const extra = b.combatants.filter(x => x.side !== c.side && x.cid !== w.cid && B.isPokemon(x) && x.inBattle && !B.fainted(x)).length;
      throwDialog(camp, w.ref.enc, w.ref.wid, { items: R.items, trainers: [t], tid: t.id, rounds: b.round, extra, live: w,
        onDone: ({ caught, line }) => change(x => { addLog(x, `Throw Ball: ${line}`); const y = byCid(x, w.cid); if (caught && y) { y.inBattle = false; y.outcome = 'caught'; } }, 'Battle: Throw Ball') });
    };
    const ws = wildTargets(b);
    if (!t) return toast('This trainer has no sheet to catch with.', { error: true });
    if (ws.length === 1) return go(ws[0]);
    const m = modal('Throw a ball at…', `<div class="roll-keys two">${ws.map(w => `<button class="key pick-w" data-cid="${esc(w.cid)}"><strong>${esc(w.name)}</strong><span class="sub">${esc(w.health)}/${esc(w.maxHealth)} Health</span></button>`).join('')}</div>`);
    m.el.querySelectorAll('.pick-w').forEach(k => k.onclick = () => { m.close(); go(ws.find(w => w.cid === k.dataset.cid)); });
  }

  const effectText = row => row ? row.Effect || Object.values(row).filter(v => typeof v === 'string' && v.trim()).pop() || '' : '';
  /** Use Item: an item from the trainer's bag on one of their Pokemon (in battle or not). */
  function itemDialog(cid) {
    const b = battle(), c = byCid(b, cid), t = tSheet(c);
    if (!t) return;
    const have = C.holdings(camp.all('ledger'), t.id).items;
    const list = [...have].filter(([, n]) => n > 0).map(([name, n]) => { const text = effectText(R.items.get(name)); return { name, n, text, fx: B.itemEffect(text) }; })
      .sort((x, y) => B.itemDoesSomething(y.fx) - B.itemDoesSomething(x.fx) || String(x.name ?? '').localeCompare(String(y.name ?? '')));
    const mons = b.combatants.filter(x => x.trainerCid === cid && !B.dead(x));
    if (!list.length) return toast(`${t.name}'s bag is empty.`, { error: true });
    if (!mons.length) return toast(`${t.name} has no Pokemon in this battle.`, { error: true });
    const m = modal(`${t.name}: use an item`, `<form class="form use-item">
      <label>Item <select name="item">${list.map(x => `<option value="${esc(x.name)}">${esc(x.name)} ×${esc(x.n)}</option>`).join('')}</select></label>
      <p class="small fx"></p>
      <label>On <select name="tgt">${mons.map(x => `<option value="${esc(x.cid)}" ${x.cid === view.sel ? 'selected' : ''}>${esc(x.name)} · ${esc(x.health)}/${esc(x.maxHealth)}${(x.status || []).length ? ` · ${esc(x.status.join(', '))}` : ''}${x.inBattle ? '' : ' (in its ball)'}</option>`).join('')}</select></label>
      <p class="muted small">You must be next to the Pokemon, or use it on its Poke Ball (Rules/07). The item is taken from the bag.</p>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Use it</button></div></form>`);
    const f = m.el.querySelector('form');
    const cur = () => list.find(x => x.name === f.item.value);
    const show = () => { const x = cur(); f.querySelector('.fx').textContent = x.text || 'No effect text for this item: its use is only logged.'; };
    show(); f.item.onchange = show;
    m.el.querySelector('.cancel').onclick = m.close;
    f.onsubmit = async ev => {
      ev.preventDefault();
      const x = cur(), auto = B.itemDoesSomething(x.fx);
      let result = null;
      await change(bb => {
        const y = byCid(bb, f.tgt.value);
        result = auto ? B.applyItem(y, x.fx) : { ok: true, text: x.text || 'used' };
        if (!result.ok) return false;
        y.dirty = true;
        addLog(bb, `${t.name} uses a ${x.name} on ${y.name}: ${result.text}.`);
      }, 'Battle: Use Item');
      if (!result?.ok) { toast(result?.text || 'It did nothing.', { error: true }); return; }
      await camp.put('ledger', { id: newId(), at: Date.now(), by: me, gameDate: C.gameDate(camp), holder: t.id, item: x.name, qty: -1, money: 0, reason: 'used', note: `Used in a battle on ${byCid(battle(), f.tgt.value)?.name || 'a Pokemon'}` });
      m.close(); toast(`${x.name}: ${result.text}.`);
    };
  }

  /** Attacking another trainer (Rules/07): Athletics vs Athletics or Subtlety; 1 damage (3 on a critical hit) or restraint. */
  function trainerAttackDialog(cid) {
    const b = battle(), a = byCid(b, cid), foes = otherTrainers(b, a);
    const m = modal(`${a.name}: attack a trainer`, `<form class="form t-att">
      <div class="two"><label>Target <select name="tgt">${foes.map(x => `<option value="${esc(x.cid)}">${esc(x.name)}${x.side === a.side ? ' (ally)' : ''}</option>`).join('')}</select></label>
        <label>They defend with <select name="skill"><option>Athletics</option><option>Subtlety</option></select></label></div>
      <div class="row wrap"><label class="check"><input type="radio" name="what" value="damage" checked> Damage: 1, or 3 on a critical hit</label>
        <label class="check"><input type="radio" name="what" value="restrain"> Restraint: they can't move away, use items or swap until the end of ${esc(a.name)}'s next turn</label></div>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Attack</button></div></form><div class="t-att-result" aria-live="polite"></div>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    f.onsubmit = async ev => {
      ev.preventDefault();
      const d = byCid(battle(), f.tgt.value), skill = f.skill.value, what = f.what.value;
      const ar = logRoll(tExpr(a, 'Athletics'), `${a.name} attacks ${d.name} (Athletics)`);
      const dr = logRoll(tExpr(d, skill, d.dodge ? 1 : 0), `${d.name} defends (${skill}${d.dodge ? ', Dodge Dance' : ''})`);
      const h = B.hitResult(ar.total, dr.total, { category: 'Physical' });
      const line = `${a.name} attacks ${d.name}: ${formatResult(ar)} vs ${formatResult(dr)}, ${h.hit ? (h.crit ? 'a critical hit' : 'a hit') : 'a miss'}`;
      await change(bb => {
        const y = byCid(bb, d.cid);
        let tail = '';
        if (h.hit && what === 'damage') { const n = h.crit ? 2 : 1; /* 🏠 Rules/07: trainer attacks are Base Damage 1, so a crit adds 1 */ const r = B.hurt(y, n); y.dirty = true; tail = `: ${n} damage${r.fainted ? `, and ${y.name} falls` : ''}`; }
        if (h.hit && what === 'restrain') { y.restrained = { by: a.cid, round: bb.round }; tail = `: ${y.name} is restrained`; }
        addLog(bb, `${line}${tail}.`);
      }, 'Battle: trainer attack');
      m.el.querySelector('.t-att-result').innerHTML = `<p class="${h.hit ? 'ok-text' : 'warn-text'}"><strong>${h.hit ? (h.crit ? 'Critical hit!' : 'Hit!') : 'Miss.'}</strong> ${esc(line)}.</p>`;
      f.hidden = true;
    };
  }

  /** 🏠 Players don't see Health in the log: "(14 → 8)" is left out for them. */
  const logText = t => (camp.isOwner ? t : String(t || '').replace(/\s\(-?\d+ → -?\d+\)/g, ''));
  const endBtn = () => (camp.isOwner ? '<span class="spacer"></span><button class="end-battle">End the battle…</button>' : '');
  function phaseHtml(b, now) {
    if (b.phase === 'priority') {
      // only what can happen in this battle: Tera when the campaign has it, SOS when a wild Pokemon could call
      const sos = b.combatants.some(c => c.side === 'enemy' && !c.trainerCid && B.isPokemon(c) && c.inBattle && !B.fainted(c)) && b.sosFailed !== b.round;
      const can = [teraOn() && 'Terastallization', 'priority moves (tick <em>Priority</em>)', 'swaps', sos && 'SOS calls'].filter(Boolean);
      return `<p class="small">Declare ${can.length > 1 ? `${can.slice(0, -1).join(', ')} and ${can.at(-1)}` : can[0]}, then begin Turn Order (Rules/07).</p>
        <div class="row wrap"><button class="primary begin-turns">Begin Turn Order</button>${endBtn()}</div>`;
    }
    if (b.phase === 'turns') {
      const next = B.nextUp({ ...b, acted: [...(b.acted || []), b.turn] });
      // on the map, the map's own line says how far they can move; here, only whose turn it is
      const onMapNow = now && b.map && !view.mapHidden && B.onMap(now);
      return `<p>${now ? `<strong>${esc(now.name)}'s turn.</strong> ${onMapNow ? '' : now.kind === 'trainer' ? 'Move up to their Physique die in squares, and take a Trainer Action.' : 'Move up to its movement speed, then a Pokemon Action: a move, Dodge, Flee, Hide or Sprint.'}` : 'Everyone has acted.'}</p>
        <div class="row wrap"><button class="primary end-turn">${next ? `End turn: ${esc(next.name)} next` : 'End turn: Cleanup Phase'}</button>
${endBtn()}</div>`;
    }
    return `<p class="small">Each player not battling may Cheer for a Pokemon in battle (Rules/07). Then the next round starts.</p>
      <div class="row wrap"><button class="primary next-round">Next round</button>${endBtn()}</div>`;
  }

  /** The weather, the terrain and the crowd, as chips in the header: each opens to change it, since
   *  moves change them often mid-fight. The chip says what it is and how many rounds are left. */
  function fieldChips(b) {
    const w = b.weather, t = b.terrain;
    const how = `${b.dayWeather ? `The day's weather makes it ${b.dayWeather} until a move replaces it (Rules/14). ` : ''}A move's weather or terrain counts down at each Cleanup Phase; leave Rounds left empty for no end.`;
    const chip = (key, x, rounds, empty, label, sel, rName, note) => `<details class="menu fx-chip ${x?.key ? 'on' : ''}" data-fx="${key}" ${view.fxOpen === key ? 'open' : ''}>
      <summary class="key" title="${esc(x?.key ? `${x.key}: ${note(x.key)}` : label)}">${x?.key ? `${FIELD_ICON[x.key] || ''} ${esc(x.key)}${x.rounds ? ` <span class="muted">· ${esc(x.rounds)}</span>` : ''}` : `<span class="muted">${empty}</span>`}</summary>
      <div class="menu-body"><label class="small">${label} ${sel}</label>
        <label class="small">Rounds left <input name="${rName}" type="number" min="0" max="20" class="pts" value="${esc(rounds ?? '')}" placeholder="–" inputmode="numeric"></label>
        ${x?.key && note(x.key) ? `<p class="small muted">${esc(note(x.key))}</p>` : ''}</div></details>`;
    return `<form class="field-form fx-chips row tight">
      ${chip('w', w, w?.rounds, 'No weather', 'Weather', `<select name="weather"><option value="">None</option>${B.BATTLE_WEATHER.map(k => `<option value="${k}" ${w?.key === k ? 'selected' : ''}>${k}</option>`).join('')}</select>`, 'wRounds', weatherNote)}
      ${chip('t', t, t?.rounds, 'No terrain', 'Terrain', `<select name="terrain"><option value="">None</option>${B.TERRAINS.map(k => `<option value="${k}" ${t?.key === k ? 'selected' : ''}>${k}</option>`).join('')}</select>`, 'tRounds', terrainNote)}
      <label class="key fx-crowd ${b.crowd?.on ? 'on' : ''}" title="For gym and major battles (Rules/07): players not battling get 3 Cheer Points (+1 each round) to cheer a Pokemon on in the Crowd Phase: +1 to its next attack or defence roll, 1 Health back, or 1 Friendship Point."><input type="checkbox" name="crowd" ${b.crowd?.on ? 'checked' : ''}> Crowd cheers</label>
      ${help(how)}</form>`;
  }

  /** The log, newest first, a divider for each round, without the lines that only mark a phase. */
  const MARKER = /^(Round \d+ begins|Turn Order begins|Cleanup: nothing to resolve|[^.]+'s turn)\.$/;
  function logHtml(b) {
    const rows = [];
    let round = null;
    for (const l of [...(b.log || [])].reverse().slice(0, 120)) {
      if (MARKER.test(l.text)) continue;
      if (l.round !== round) { round = l.round; rows.push(`<li class="log-round">Round ${esc(round)}</li>`); }
      rows.push(`<li>${esc(logText(l.text))}</li>`);
      if (rows.length > 90) break;
    }
    return rows.length ? `<ol class="plain battle-log">${rows.join('')}</ol>` : '<p class="muted small">Nothing yet.</p>';
  }
  /** Icons for battle weather and terrain (Rules/14), matching the travel weather where they overlap. */
  const WX_OF = { 'Harsh Sunlight': 'hot', Rain: 'rain', Sandstorm: 'dust-storm', Hail: 'hail', 'Strong Winds': 'gale',
    'Extremely Harsh Sunlight': 'heat-wave', 'Heavy Rain': 'thunderstorm' };
  const FIELD_ICON = new Proxy({}, { get: (o, k) => WX_OF[k] ? weatherSvg(WX_OF[k], 18)
    : /Terrain$/.test(k) ? pkIcon(`terrain-${String(k).split(' ')[0].toLowerCase()}`, 18) : '' });
  const terrainNote = k => ({
    'Electric Terrain': 'Electric moves +2 damage; no one can fall Asleep.',
    'Grassy Terrain': 'Grass moves +2 damage; everyone heals 1 at the end of each round.',
    'Misty Terrain': 'Dragon moves deal half; no Asleep, Burned, Confused, Frozen, Paralyzed or Poisoned.',
    'Psychic Terrain': 'Psychic moves +2 damage; enemy single-target Priority moves can\'t hit.',
  }[k] || '');
  const weatherNote = k => ({
    'Harsh Sunlight': 'Fire +2 damage, Water −2; no Freezing; Thunder and Hurricane at Disadvantage.',
    Rain: 'Water +2 damage, Fire −2; Thunder and Hurricane need no roll.',
    Sandstorm: '1 damage a round to Pokemon not Rock, Steel or Ground; Rock types\' Sp. Def two sizes up.',
    Hail: '1 damage a round to Pokemon not Ice; Blizzard needs no roll.',
    'Strong Winds': 'Moves super effective on Flying types deal 1 less.',
    'Extremely Harsh Sunlight': 'Water moves fail; Fire +2 damage.',
    'Heavy Rain': 'Fire moves fail; Water +2 damage.',
  }[k] || '');

  function limitNotes(b) {
    const notes = b.combatants.filter(c => c.kind === 'trainer' && c.ref).map(t => {
      const n = B.overLimit(b, t.cid, camp.get('trainers', t.ref.id));
      return n ? `<li><strong>${esc(t.name)}</strong> has brought out ${n} Pokemon past their Training Limit: their Pokemon roll with Disadvantage ×${n}, and they gain 1 Fatigue when the battle ends (🏠 Rules/07).</li>` : '';
    }).join('');
    return notes ? `<section class="card note"><ul class="small">${notes}</ul></section>` : '';
  }

  /** Moves and actions only in the Priority Phase or on the creature's own turn. Returning or sending out
   *  a Pokemon is its trainer's action, so it also works on the trainer's turn. */
  const actNow = (b, c, trainerToo = false) => b.phase === 'priority' || (b.phase === 'turns' && (b.turn === c.cid || (trainerToo && c.trainerCid && b.turn === c.trainerCid)));
  const waitWhy = (b, c) => b.phase === 'turns' ? `Wait for ${c.name}'s turn` : 'Not during the Cleanup Phase';
  /** The Pokemon Actions besides a move (the move buttons are the moves themselves), under the
   *  moves (they're used less often): Dodge, Hide, Sprint, Return, Flee. "Use a move…" only when it has no move buttons. */
  function actionsHtml(b, c, moves = []) {
    const btn = [];
    const now = actNow(b, c), swapNow = actNow(b, c, true);
    const off = ok => ok ? '' : `disabled title="${esc(waitWhy(b, c))}"`;
    const live = c.inBattle && !c.fled && !c.joinNext;
    if (B.isPokemon(c) && live && !B.fainted(c)) {
      if (!moves.length || moves.length > 6) btn.push(`<button class="attack" ${off(now)}>${moves.length ? 'Another move…' : 'Use a move…'}</button>`);
      btn.push(`<button class="dodge" ${off(now)}>${c.dodge ? 'Stop dodging' : 'Dodge'}</button>`);
      if (b.phase === 'turns') {
        btn.push(`<button class="t-hide" ${off(now)}>${c.hiding ? 'Stop hiding' : 'Hide'}</button>`);
        btn.push(`<button class="t-sprint" ${off(now && !c.sprint)}>${c.sprint ? 'Sprinting' : 'Sprint'}</button>`);
      }
      if (b.phase === 'priority') btn.push(`<label class="check small"><input type="checkbox" class="prio" ${c.priority ? 'checked' : ''}> Priority</label>`);
      // 🏠 Rules/07: a wild Pokemon (no trainer) can call SOS as a free Priority action; a failed call ends the chain this round
      if (b.phase === 'priority' && c.side === 'enemy' && !c.trainerCid && b.sosFailed !== b.round) btn.push('<button class="sos" title="50% chance another Pokemon comes to its defense (Rules/07)">SOS call</button>');
    }
    if (c.kind === 'trainer' && live && teraOn() && b.phase === 'priority' && !(b.teraBy || []).includes(c.cid)) btn.push('<button class="tera">Terastallize…</button>');
    if (B.isPokemon(c) && c.inBattle) btn.push(`<button class="return" ${off(swapNow || B.fainted(c))} ${B.fainted(c) ? '' : 'title="A voluntary swap uses both the trainer\'s and the Pokemon\'s action (Rules/07)"'}>Return</button>`);
    if (B.isPokemon(c) && !c.inBattle && !c.fled && !c.outcome && !B.fainted(c)) btn.push(`<button class="primary send-out" ${off(swapNow)}>Send out</button>`);
    if (B.isPokemon(c) && c.inBattle && !c.fled) btn.push(`<button class="fled" ${off(now)}>Flee</button>`);
    return btn.length ? `<div class="row wrap bt-actions">${btn.join('')}</div>` : '';
  }

  /** The Priority Phase card (from its row in Turn Order): who declares a priority move this round. */
  function priorityCard(b) {
    const now = b.phase === 'priority';
    const who = b.combatants.filter(c => B.isPokemon(c) && c.inBattle && !c.fled && !B.fainted(c));
    return `<section class="scr bt-focus phase-card">
      <div class="pk-head"><div class="grow"><div class="lbl ${now ? 'acting-lbl' : ''}">${now ? 'Now · ' : ''}Round ${esc(b.round)}</div><h2>Priority Phase</h2></div></div>
      <p class="small" style="margin:0">${now ? 'Tick each Pokemon using a priority move this round: it acts before Turn Order. Swaps, SOS calls and Terastallization are declared now too, from each one\'s card.' : 'Priority was declared at the start of this round.'} ${help('Rules/07: priority moves resolve before Turn Order, highest priority first.')}</p>
      <ul class="plain prio-list">${who.map(c => `<li class="row" data-cid="${esc(c.cid)}">
        <label class="check"><input type="checkbox" class="prio" ${c.priority ? 'checked' : ''} ${now && mine(c) ? '' : 'disabled'}> <strong>${esc(c.name)}</strong></label>
        <span class="muted small">${esc(c.side === 'party' ? 'Party' : c.kind === 'wild' ? 'Wild' : 'Enemy')}</span></li>`).join('') || '<li class="muted small">No Pokemon in battle.</li>'}</ul>
    </section>`;
  }
  function crowdHtml(b) {
    const fans = spectators(b);
    if (!fans.length) return '<div class="pk-head"><div class="grow"><h2>Crowd Phase</h2></div></div><p class="muted small">Every trainer is battling, so no one is in the crowd.</p>';
    const targets = b.combatants.filter(c => B.isPokemon(c) && c.inBattle && !B.fainted(c));
    return `<div><div class="pk-head"><div class="grow"><div class="lbl ${b.phase === 'crowd' ? 'acting-lbl' : ''}">${b.phase === 'crowd' ? 'Now · ' : ''}Round ${esc(b.round)}</div><h2>Crowd Phase</h2></div></div><p class="muted small">Each player not battling starts with ${esc(B.CHEER_START)} Cheer Points and gets 1 back at the end of each round (Rules/07). Cheers happen in the Crowd Phase.</p>
      <table class="crowd"><tbody>${fans.map(t => `<tr data-tid="${esc(t.id)}"><td>${esc(t.name)}</td><td><span class="badge">${b.crowd.points?.[t.id] ?? B.CHEER_START} points</span></td>
        <td>${b.phase === 'crowd' ? `<select class="cheer small" aria-label="Cheer"><option value="">Cheer…</option>${B.CHEERS.map(ch => `<option value="${esc(ch.key)}" ${(b.crowd.points?.[t.id] ?? B.CHEER_START) < ch.cost ? 'disabled' : ''}>${esc(ch.label)} (${esc(ch.cost)})</option>`).join('')}</select>
          <select class="cheer-for small" aria-label="For">${targets.map(c => `<option value="${esc(c.cid)}">${esc(c.name)}</option>`).join('')}</select><button class="small do-cheer">Cheer</button>` : '<span class="muted small">In the Crowd Phase</span>'}</td></tr>`).join('')}</tbody></table>
      <ul class="muted small">${B.CHEERS.map(ch => `<li>${esc(ch.label)} (${esc(ch.cost)}): ${esc(ch.text)}</li>`).join('')}</ul></div>`;
  }
  const spectators = b => trainers().filter(t => !b.combatants.some(c => c.kind === 'trainer' && c.ref?.id === t.id));

  function resultHtml(b) {
    const r = b.result || {};
    const awards = r.awards || [];
    return `<p><strong>${esc(r.label || 'Ended')}</strong>${r.exp ? `: a ${esc(r.exp.difficulty)} battle (the enemy's best Rank ${r.exp.best}, the party's average ${r.exp.avg}${r.exp.extra ? `, ${r.exp.extra} extra enemy Pokemon` : ''}), ${r.exp.yield} EXP each.` : '.'}</p>
      ${awards.length ? `<ul class="small">${awards.map(a => `<li>${esc(a.name)}: ${a.exp ? `${a.exp} EXP` : '1 Fatigue'} ${a.done ? '✓' : '<span class="muted">(waiting for their player\'s device or the owner\'s)</span>'}</li>`).join('')}</ul>` : ''}
      ${r.prize ? `<p class="small">${esc(r.prize)}</p>` : ''}
      <div class="row wrap">${stickerOwed(b) ? `<button class="primary small add-sticker">Register the win for a sticker…</button>` : ''}
        ${(r.stickers || []).length ? `<span class="small">✓ Sticker: ${esc(r.stickers.map(s => `${s.who} (${s.ace})`).join(', '))}</span>` : ''}
        <a class="key small" href="#encounters/loot">Roll loot</a>
        ${camp.isOwner ? `<span class="spacer"></span><button class="small reopen">Reopen</button>${menu('⋯', '<button class="danger-text del-battle">Delete the battle</button>', { label: 'More', right: true })}` : ''}</div>`;
  }

  // ---------------------------------------------------------------- the Social Media Sticker, after a win against a trainer
  const foeTrainersOf = b => b.combatants.filter(c => c.kind === 'trainer' && c.side === 'enemy');
  /** A won trainer battle where a party trainer this person can change hasn't registered a sticker yet. */
  const stickerOwed = b => b.result?.outcome === 'won' && foeTrainersOf(b).length > 0
    && b.combatants.some(c => c.kind === 'trainer' && c.side === 'party' && c.ref?.coll === 'trainers' && canEdit(camp.get('trainers', c.ref.id)) && !(b.result.stickers || []).some(s => s.tid === c.ref.id));
  function stickerDialog() {
    const b = battle();
    const winners = b.combatants.filter(c => c.kind === 'trainer' && c.side === 'party' && c.ref?.coll === 'trainers').map(c => camp.get('trainers', c.ref.id))
      .filter(t => t && canEdit(t) && !(b.result.stickers || []).some(s => s.tid === t.id));
    const foes = foeTrainersOf(b);
    // their Ace: the highest-Rank Pokemon the beaten trainer sent out
    const ace = b.combatants.filter(c => c.side === 'enemy' && B.isPokemon(c) && c.used && foes.some(f => f.cid === c.trainerCid)).sort((x, y) => (y.rank || 0) - (x.rank || 0))[0];
    const m = modal('Social Media Sticker', `<form class="form">
      <p class="muted small">Register the win with the League for a sticker based on the beaten trainer's Ace.</p>
      <label>Winner <select name="t">${winners.map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}</select></label>
      <div class="two"><label>Their Ace <input name="ace" value="${esc(ace?.species || '')}" placeholder="Pokemon" maxlength="60" required autocomplete="off"></label>
        <label>Trainer beaten <input name="from" value="${esc(foes.map(f => f.name).join(' and '))}" maxlength="60" required></label></div>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Add sticker</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    f.onsubmit = async ev => {
      ev.preventDefault();
      const t = camp.get('trainers', f.t.value);
      if (!t) return;
      const name = findSpecies(f.ace.value) || f.ace.value.trim();
      const sticker = { name, from: f.from.value.trim(), date: b.gameDate || C.gameDate(camp) };
      await camp.put('trainers', { ...t, stickers: [...(t.stickers || []), sticker] }, `Sticker: ${name} (beat ${sticker.from})`);
      await change(x => { x.result.stickers = [...(x.result.stickers || []), { tid: t.id, who: t.name, ace: name }]; }, 'Battle: a sticker');
      m.close();
      toast(`${t.name} got a ${name} sticker.`);
    };
  }

  // ---------------------------------------------------------------- a new battle
  function newBattleDialog(encId = '') {
    const npcId = encId.startsWith('npc:') ? encId.slice(4) : '';
    if (npcId) encId = '';
    const npcs = camp.isOwner ? [...camp.all('npcs'), ...camp.all('gm_npcs')].filter(n => (n.team || []).length).sort((a, b) => String(a.name).localeCompare(String(b.name))) : [];
    const open = camp.all('encounters').filter(e => e.status !== 'done' && e.wild.some(w => !w.outcome)).sort((a, b) => (b.at || 0) - (a.at || 0));
    const ts = trainers().filter(t => teamOf(t.id).length);
    const w = weatherOn(camp, camp.today());
    const m = modal('New battle', `<form class="form new-battle-form">
      <label>Name <input name="bname" maxlength="80" value="${encId ? esc(camp.get('encounters', encId)?.title || 'Wild battle') : npcId ? esc(`Battle with ${npcs.find(n => n.id === npcId)?.name || 'a trainer'}`) : 'Battle'}"></label>
      <fieldset><legend>The party</legend>${ts.length ? ts.map(t => `<div class="row wrap"><label class="check"><input type="checkbox" name="t" value="${esc(t.id)}" checked> ${esc(t.name)}</label>
        <label class="small">Sends out <select name="lead-${esc(t.id)}">${teamOf(t.id).map((p, i) => `<option value="${esc(p.id)}" ${i === 0 ? 'selected' : ''} ${p.health !== undefined && p.health <= 0 ? 'disabled' : ''}>${esc(p.nickname || p.species)} (Rank ${p.rank || 1})</option>`).join('')}<option value="">Nobody yet</option></select></label></div>`).join('') : '<p class="muted small">No trainer has a team yet.</p>'}</fieldset>
      <fieldset><legend>Against</legend>
        <label>An encounter <select name="enc"><option value="">None</option>${open.map(e => `<option value="${esc(e.id)}" ${e.id === encId ? 'selected' : ''}>${esc(e.title || 'Encounter')}${e.placeName ? ` · ${esc(e.placeName)}` : ''}: ${e.wild.filter(x => !x.outcome).map(x => esc(x.species)).join(', ')}</option>`).join('')}</select></label>
        ${npcs.length ? `<label>An NPC trainer <select name="npc"><option value="">None</option>${npcs.map(n => `<option value="${esc(n.id)}" ${n.id === npcId ? 'selected' : ''}>${esc(n.name)}: ${n.team.map(m => `${esc(m.species)} R${esc(m.rank)}`).join(', ')}</option>`).join('')}</select></label>
          <p class="muted small">Their team becomes Pokemon sheets for this battle, with the natures, abilities and genders rolled for them. The first is sent out; the rest wait.</p>` : ''}
        <label>An opposing trainer <input name="foeName" maxlength="60" placeholder="Their name (or leave empty)"></label>
        <p class="small">Opposing Pokemon</p><div class="foe-rows"></div>
        <button type="button" class="small add-foe-row">Add another Pokemon</button>
        <datalist id="dl-new-dex">${[...R.dex.keys()].map(n => `<option value="${esc(n)}">`).join('')}</datalist>
        <p class="muted small">Each is rolled as Rules/04 says (the rolls go to the log). With a trainer, the first one starts in battle and the rest wait to be sent out. More can be added during the battle.</p></fieldset>
      <label class="check"><input type="checkbox" name="crowd"> Crowd cheers (gym and major battles, Rules/07)</label>
      <p class="muted small">${w?.battle ? `Today's ${esc(w.label)}: the battle starts in ${esc(w.battle)}.` : 'No battle weather today.'}${w?.obscure ? ` Everyone starts in ${esc(w.obscure)} Obscurement: change it on each one as they move out of it.` : ''} Everyone rolls for turn order when the battle starts.</p>
      <p class="neg err" role="alert"></p>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Start the battle</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    const rows = f.querySelector('.foe-rows');
    const addRow = () => rows.insertAdjacentHTML('beforeend', `<div class="row wrap foe-row">
      <label class="small">Species <input class="foe-species" list="dl-new-dex" autocomplete="off" maxlength="60" placeholder="e.g. Rattata"></label>
      <label class="small">Rank <input class="foe-rank pts" type="number" min="1" max="10" value="${esc(partyRank())}" inputmode="numeric"></label>
      <label class="small">How many <input class="foe-count pts" type="number" min="1" max="6" value="1" inputmode="numeric"></label>
      <button type="button" class="icon rm-foe-row" aria-label="Remove this Pokemon">×</button></div>`);
    if (!npcId) addRow();
    f.querySelector('.add-foe-row').onclick = addRow;
    rows.onclick = ev => { const x = ev.target.closest('.rm-foe-row'); if (x) x.closest('.foe-row').remove(); };
    f.onsubmit = async ev => {
      ev.preventDefault();
      const err = f.querySelector('.err');
      const foes = [];
      for (const r of rows.querySelectorAll('.foe-row')) {
        const species = r.querySelector('.foe-species').value.trim();
        if (!species) continue;
        const rank = C.clampRank(Math.round(+r.querySelector('.foe-rank').value || 1));
        const count = Math.max(1, Math.min(6, Math.round(+r.querySelector('.foe-count').value || 1)));
        for (let i = 0; i < count; i++) foes.push({ species, rank });
      }
      for (const x of foes) {
        const name = findSpecies(x.species);
        if (!name) { err.textContent = `${x.species} isn't in this campaign's dex${R.dex.size ? ' (pick a form, such as one from the Add a Pokemon list)' : ' (load the rules data first)'}.`; return; }
        x.species = name; x.rank = C.clampRank(x.rank);
      }
      const picked = [...f.querySelectorAll('input[name="t"]:checked')].map(i => i.value);
      const combatants = [];
      for (const tid of picked) {
        const t = camp.get('trainers', tid);
        const tc = B.fromTrainer(t);
        combatants.push(tc);
        const lead = f[`lead-${tid}`].value;
        for (const p of teamOf(tid)) { const pc = B.fromPokemon(p, tc.cid); if (p.id === lead) { pc.inBattle = true; pc.used = true; } combatants.push(pc); }
      }
      const enc = f.enc.value ? camp.get('encounters', f.enc.value) : null;
      if (enc) for (const w2 of enc.wild.filter(x => !x.outcome)) combatants.push(B.fromWild(w2, enc.id));
      let foeT = null;
      const npc = f.npc?.value ? npcs.find(n => n.id === f.npc.value) : null;
      if (npc) {
        const sheets = P.teamSheets(npc.team, R.dex);
        if (!sheets.length) { err.textContent = `${npc.name}'s team isn't in this campaign's dex${R.dex.size ? '' : ' (load the rules data first)'}.`; return; }
        const nt = B.foeTrainer({ name: npc.name });
        combatants.push(nt);
        sheets.forEach((p, i) => { const c = B.foe(p, 'enemy', nt.cid); c.inBattle = i === 0; c.used = c.inBattle; combatants.push(c); });
      }
      if (f.foeName.value.trim()) { foeT = B.foeTrainer({ name: f.foeName.value.trim() }); combatants.push(foeT); }
      for (const [i, x] of foes.entries()) {
        const p = genFoe(x.species, x.rank);
        const c = B.foe(p, 'enemy', foeT?.cid || null);
        c.inBattle = i === 0 || !foeT; c.used = c.inBattle;
        combatants.push(c);
      }
      if (!combatants.some(c => c.side === 'party') || !combatants.some(c => c.side === 'enemy')) { err.textContent = 'A battle needs someone on each side.'; return; }
      const b = {
        id: newId(), title: f.bname.value.trim() || (npc ? `Battle with ${npc.name}` : 'Battle'), gameDate: camp.today(), encounterId: enc?.id || '', band: enc?.band?.exp || '',
        status: 'active', round: 1, phase: 'priority', turn: '', acted: [], teraBy: [],
        weather: w?.battle ? { key: w.battle, rounds: null, from: 'day' } : null, dayWeather: w?.battle || '',
        terrain: null, crowd: { on: f.crowd.checked, points: {} }, combatants, log: [], by: me, at: Date.now(),
      };
      for (const c of combatants) c.obscure = w?.obscure || '';   // the day's fog or dust covers everyone at the start (Rules/14)
      for (const c of combatants) if (c.inBattle) rollInit(b, c);
      addLog(b, `The battle starts${b.weather ? ` in ${b.weather.key}` : ''}. Turn order: ${B.sortOrder(combatants.filter(c => c.inBattle)).map(c => `${c.name} ${B.initValue(c)}`).join(', ')}.`);
      await camp.put('battles', b, `Battle: ${b.title}`);
      await syncTurns(camp, b.id, b);
      m.close();
      ctx.go(`battles/${b.id}`);
    };
  }

  /** The party's average Rank (rounded), as a starting Rank for opposing Pokemon. */
  function partyRank() {
    const ps = trainers().flatMap(t => teamOf(t.id));
    return ps.length ? Math.max(1, Math.round(ps.reduce((n, p) => n + (+p.rank || 1), 0) / ps.length)) : 1;
  }

  /** Rolls a Pokemon with no sheet (an opposing trainer's), as the Wild screen does. */
  /** A Pokemon for this battle. extra: { shiny, ability } rolls of each, keeping the best (🏠 Rules/07 SOS friends). */
  function genFoe(species, rank, extra = {}) {
    const rec = E.recorder(roll);
    const times = { shiny: extra.shiny || 1, ability: extra.ability || 1 };
    const d = (sides, what, meta) => { let best = 0; for (let i = 0; i < (times[meta?.key] || 1); i++) best = Math.max(best, rec.d(sides, what, meta)); return best; };
    const { wild, log } = E.generate(R.dex.get(species), rank, d, { tera: teraOn() });
    if (rec.rolls.length) camp.addRoll({ expr: rec.rolls.map(x => `d${x.sides}`).join(', '), result: { terms: rec.rolls.map(x => x.r.terms[0]), total: rec.rolls[rec.rolls.length - 1].r.total }, why: `Opposing ${species}, Rank ${rank}: ${log.join('; ')}`, gameDate: camp.today() });
    return wild;
  }

  function rollInit(b, c) {
    const expr = B.initExpr(c);
    c.init = logRoll(expr, `${c.name}: turn order (${c.kind === 'trainer' ? 'Athletics, Physique' : 'Speed'})`).total;
    c.tie = Math.random();
    return c.init;
  }

  // ---------------------------------------------------------------- the round
  async function beginTurns() {
    await change(b => {
      b.phase = 'turns'; b.acted = [];
      const first = B.nextUp(b);
      b.turn = first?.cid || '';
      const pri = b.combatants.filter(c => c.priority && c.inBattle).map(c => c.name);
      addLog(b, `Turn Order begins${pri.length ? ` (priority: ${pri.join(', ')})` : ''}.`);
      if (first) startTurn(b, first);
    }, 'Battle: Turn Order');
  }
  function startTurn(b, c) {
    c.dodge = false;   // Dodge lasts until its next turn
    c.moveLock = false;   // a move was rolled: no other until this, its next turn
    c.moved = 0; c.sprint = false;   // squares moved on the battle map this turn, and a Sprint
    const s = B.startOfTurn(c, d100(`${c.name}: start of turn`));
    if (s.damage) { const h = B.hurt(c, s.damage); c.dirty = true; if (h.fainted) addLog(b, `${c.name} faints.`); }
    addLog(b, `${c.name}'s turn.${s.blocked.length ? ` ${s.blocked.join('. ')}.` : ''}`);
  }
  async function endTurn() {
    await change(async b => {
      if (b.turn) b.acted = [...new Set([...(b.acted || []), b.turn])];
      for (const x of b.combatants) if (x.restrained?.by === b.turn && x.restrained.round < b.round) { delete x.restrained; addLog(b, `${x.name} is no longer restrained.`); }
      const next = B.nextUp(b);
      if (next) { b.turn = next.cid; startTurn(b, next); return; }
      b.turn = '';
      runCleanup(b);
      if (b.crowd?.on && spectators(b).length) b.phase = 'crowd';
      else newRound(b);
    }, 'Battle: next turn');
  }
  function runCleanup(b) {
    const effects = B.cleanup(b, d100('Cleanup Phase'));
    for (const e of effects) {
      const c = byCid(b, e.cid);
      c.timers = e.timers;
      for (const s of e.ends) B.loseStatus(c, s);
      if (e.heal) B.heal(c, e.heal);
      let tail = '';
      if (e.damage) { const h = B.hurt(c, e.damage); if (h.died) tail = ` ${c.name} has died.`; else if (h.fainted) tail = ` ${c.name} faints.`; }
      c.dirty = true;
      addLog(b, `Cleanup, ${c.name}: ${e.lines.join('; ')}.${tail}`);
    }
    for (const line of B.tickField(b)) addLog(b, line);
    if (!effects.length) addLog(b, 'Cleanup: nothing to resolve.');
  }
  function newRound(b) {
    b.round += 1; b.phase = 'priority'; b.acted = []; b.turn = '';
    for (const c of b.combatants) { c.priority = false; c.joinNext = false; }
    for (const t of spectators(b)) b.crowd.points[t.id] = (b.crowd.points?.[t.id] ?? B.CHEER_START) + (b.crowd?.on ? 1 : 0);
    addLog(b, `Round ${b.round} begins.`);
  }

  // ---------------------------------------------------------------- a move
  const isSelfMove = mv => /^self$/i.test(mv?.target || '');
  function attackDialog(cid, preset = '') {
    const b = battle(), a = byCid(b, cid);
    // opposing Pokemon first, then allies, then trainers; nobody fainted, fled or still waiting to join
    const rank = c => (c.kind === 'trainer' ? 2 : 0) + (c.side === a.side ? 1 : 0);
    const foeFirst = b.combatants.filter(c => c.cid !== cid && c.inBattle && !c.fled && !c.joinNext && !B.fainted(c)).sort((x, y) => rank(x) - rank(y));
    const cheer = b.cheer?.[cid]?.att || 0;
    const known = movesOf(a);
    const tgtOptions = foeFirst.map(c => `<option value="${esc(c.cid)}">${esc(c.name)}${c.side === a.side ? ' (ally)' : ''}${c.kind === 'trainer' ? ' (a trainer)' : ''}</option>`).join('');
    const box = (name, label, min, max, v = 0) => `<input name="${name}" type="number" min="${min}" max="${max}" value="${v}" class="pts" inputmode="numeric" aria-label="${esc(label)}">`;
    const m = modal(`${a.name}: use a move`, `<form class="form attack-form" novalidate>
      <div class="two">
        <label>Move ${known.length ? `<select name="pick">${known.map(n => { const p = B.ppOf(a, moveOf(n));
          return `<option value="${esc(n)}" ${p && p.left <= 0 ? 'disabled' : ''}>${esc(n)}${p ? ` · PP ${p.left}/${p.max}` : ''}</option>`; }).join('')}<option value="">Another move…</option></select>` : ''}
          <input name="move" list="dl-battle-moves" autocomplete="off" placeholder="Type a move" ${known.length ? 'hidden' : ''}></label>
        <label>Target <select name="tgt">${tgtOptions}</select></label></div>
      <datalist id="dl-battle-moves">${[...R.moves.keys()].map(n => `<option value="${esc(n)}">`).join('')}</datalist>
      <div class="move-preview"></div>
      <details class="atk-mods"><summary class="small">Advantage, Disadvantage and bonuses</summary>
        <div class="mods-grid"><span></span><span class="lbl">Advantage</span><span class="lbl">Disadvantage</span><span class="lbl">Bonus</span>
          <span class="lbl">Attacker</span>${box('adv', 'Attacker Advantage', 0, 5)}${box('dis', 'Attacker Disadvantage', 0, 5)}${box('bonus', 'Attack bonus', -10, 10, cheer)}
          <span class="lbl">Defender</span>${box('defAdv', 'Defender Advantage', 0, 5)}${box('defDis', 'Defender Disadvantage', 0, 5)}${box('defBonus', 'Defence bonus', -10, 10)}</div>
        ${cheer ? `<p class="muted small">The attack bonus includes +${cheer} from "Get 'em!" cheers.</p>` : ''}</details>
      <div class="attack-result"></div>
      <div class="row end atk-foot"><span class="lock-note small muted grow" hidden></span><button type="button" class="cancel">Close</button><button class="primary roll-attack">Roll</button></div></form>`);
    m.el.querySelector('.modal').classList.add('wide', 'atk-modal');
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    if (preset && f.pick && [...f.pick.options].some(o => o.value === preset && !o.disabled)) f.pick.value = preset;
    const moveName = () => (f.pick && f.pick.value ? f.pick.value : f.move.value.trim());
    f._moveName = moveName;
    // Roll is off once this Pokemon has rolled a move this turn, or when the move has no PP left
    f._lock = () => {
      const cur = byCid(battle(), cid), mv = moveOf(moveName()), pp = B.ppOf(cur, mv);
      const why = cur?.moveLock ? `${a.name} has used a move: it can use another on its next turn.` : pp && pp.left <= 0 ? `${mv.name} has no PP left.` : cur && !actNow(battle(), cur) ? `${waitWhy(battle(), cur)}.` : '';
      const note = f.querySelector('.lock-note');
      f.querySelector('.roll-attack').disabled = !!why;
      note.hidden = !why; note.textContent = why;
    };
    const preview = () => {
      if (f.pick) for (const o of f.pick.options) {   // PP as it is now: a roll spends one
        if (!o.value) continue;
        const p = B.ppOf(byCid(battle(), cid), moveOf(o.value));
        if (p) { o.textContent = `${o.value} · PP ${p.left}/${p.max}`; o.disabled = p.left <= 0; }
      }
      if (f.pick) { f.move.hidden = !!f.pick.value; if (!f.pick.value && document.activeElement === f.pick) f.move.focus(); }
      const mv = moveOf(moveName());
      const self = isSelfMove(mv);
      if (self !== f.tgt.disabled) {   // Self moves affect only the user: the Target field greys out
        if (self) { f._tgtPick = f.tgt.value; f.tgt.innerHTML = `<option value="${esc(cid)}">${esc(a.name)} (itself)</option>`; }
        else { f.tgt.innerHTML = tgtOptions; if (f._tgtPick) f.tgt.value = f._tgtPick; }
        f.tgt.disabled = self;
      }
      const t = self ? null : byCid(battle(), f.tgt.value);
      const pp = B.ppOf(byCid(battle(), cid), mv);
      const mu = t && mv.type ? B.matchup(mv.type, t) : null;
      const vs = mu ? (mu.immune ? ['unsafe', 'Immune'] : mu.net > 0 ? ['safe', `Vulnerable ×${mu.net}`] : mu.net < 0 ? ['warn', `Resists ×${-mu.net}`] : ['', 'Neutral']) : null;
      const notListed = R.moves.size && !mv.type ? '<p class="warn-text small">Not in the moves list: it rolls as a status move. Pick the move from the list.</p>' : '';
      f.querySelector('.move-preview').innerHTML = mv.type ? `<div class="mv-card">
          <div class="mv-top">${typeLoz([mv.type], { big: true })} <span class="mv-cat">${categoryIcon(mv.category, 16)} ${esc(mv.category)}</span>
            ${mv.base ? `<span class="mv-stat" title="Base Damage">${uiIcon('sword', 14)} ${esc(mv.base)}</span>` : ''}
            ${pp ? `<span class="mv-stat ${pp.left <= 0 ? 'neg' : ''}" title="PP left">PP ${pp.left}/${pp.max}</span>` : ''}
            ${mv.autoHit ? '<span class="badge">Auto Hit</span>' : ''}${mv.priority ? '<span class="badge">Priority</span>' : ''}</div>
          <div class="mv-line small">${mv.target ? `<span class="muted">Target:</span> ${esc(mv.target)}` : ''}${t ? `${mv.target ? ' · ' : ''}<span class="muted">vs ${esc(t.name)} (${esc(B.defTypes(t).join('/'))}):</span> <span class="badge ${vs[0]}">${esc(vs[1])}</span>` : ''}</div>
          ${mv.text ? `<details><summary class="small">Effect</summary><div class="small">${md(mv.text)}</div></details>` : ''}</div>` : notListed;
      f._lock();
    };
    f.oninput = ev => { if (['move', 'pick', 'tgt'].includes(ev.target.name)) preview(); };
    f.onchange = preview;
    preview();
    f._preview = preview;
    f.onsubmit = ev => { ev.preventDefault(); resolve(f, cid); };
  }

  /** Gives a combatant a status condition, if it can have it (Rules/13). */
  function addStatus(cid, s) {
    return change(b => {
      const c = byCid(b, cid);
      const why = B.cannotGain(c, s, b);
      if (why) { toast(why, { error: true }); return false; }
      const n = B.gainStatus(c, s, plain(`${c.name}: how long ${s} lasts (1d4 + 1 rounds)`));
      c.dirty = true;
      addLog(b, `${c.name} is ${s}${B.TIMED.includes(s) ? ` for ${n} rounds` : ''}.`);
    }, 'Battle: status');
  }
  /** Applies a move's stage changes (as its text gives them, within ±12) and logs them. */
  function applyStages(x, list, moveName, aCid, tCid, special = '') {
    const parts = [];
    for (const { who, k, n } of list) {
      const c = byCid(x, who === 'self' ? aCid : tCid);
      if (!c || B.fainted(c)) continue;
      const was = +c.stages?.[k] || 0, now = B.addStage(was, n);
      c.stages = { ...B.emptyStages(), ...c.stages, [k]: now };
      parts.push(now === was ? `${c.name} ${STAT_LABEL[k]} stays ${now > 0 ? '+' : ''}${now} (at the limit)` : `${c.name} ${STAT_LABEL[k]} ${now > 0 ? '+' : ''}${now}`);
    }
    if (special === 'haze') { for (const c of x.combatants) c.stages = B.emptyStages(); parts.push('every combatant\'s stages are back to 0'); }
    if (special === 'invert') { const c = byCid(x, tCid); if (c) { c.stages = Object.fromEntries(Object.entries({ ...B.emptyStages(), ...c.stages }).map(([k, v]) => [k, -v || 0])); parts.push(`${c.name}'s stages flip`); } }
    if (parts.length) addLog(x, `${moveName}: ${parts.join(', ')} (stages).`);
  }

  async function resolve(f, cid) {
    const b = battle(), a = byCid(b, cid);
    const out = f.querySelector('.attack-result');
    const mv = moveOf(f._moveName());
    const self = isSelfMove(mv), t = self ? a : byCid(b, f.tgt.value);
    if (!a || !t) return;
    if (!mv.name) { toast('Pick or type a move.', { error: true }); return; }
    const pp0 = B.ppOf(a, mv);
    if (a.moveLock || (pp0 && pp0.left <= 0) || !actNow(b, a)) { f._lock(); return; }
    f.querySelector('.roll-attack').disabled = true;
    // using the move: 1 PP (Rules/03), and no other move until this Pokemon's next turn
    const spend = x => {
      const aa = byCid(x, cid);
      if (B.ppOf(aa, mv)) aa.ppUsed = { ...(aa.ppUsed || {}), [mv.name]: (+aa.ppUsed?.[mv.name] || 0) + 1 };
      aa.moveLock = true; aa.dirty = true;
    };
    const fails = B.failsReason(mv, b, a);
    const lines = [];
    let hit = true, crit = false, attR = null, defR = null, ex = null;
    if (fails) { out.innerHTML = `<p class="warn-text">${esc(fails)} (Rules/14).</p>`; await change(x => { spend(x); addLog(x, `${a.name} uses ${mv.name}: ${fails}.`); }, 'Battle: a move'); f._preview(); return; }
    const noRoll = B.noRollReason(mv, b);
    if (!noRoll) {
      const tA = a.trainerCid ? byCid(b, a.trainerCid) : null, tT = t.trainerCid ? byCid(b, t.trainerCid) : null;
      const n = (el, lo, hi) => Math.max(lo, Math.min(hi, Math.round(+el.value || 0)));
      ex = B.attackExprs(a, t, mv, b, {
        adv: n(f.adv, 0, 5), dis: n(f.dis, 0, 5), bonus: n(f.bonus, -20, 20), defAdv: n(f.defAdv, 0, 5), defDis: n(f.defDis, 0, 5),
        defBonus: n(f.defBonus, -20, 20) + (b.cheer?.[t.cid]?.def || 0),
        overTL: tA?.ref ? B.overLimit(b, tA.cid, camp.get('trainers', tA.ref.id)) : 0,
        defOverTL: tT?.ref ? B.overLimit(b, tT.cid, camp.get('trainers', tT.ref.id)) : 0,
      });
      attR = logRoll(ex.att, `${a.name}: ${mv.name} (attacking roll)`);
      defR = logRoll(ex.def, `${t.name}: defending against ${mv.name}`);
      const h = B.hitResult(attR.total, defR.total, mv);
      hit = h.hit; crit = h.crit;
      lines.push(`${a.name} uses ${mv.name} on ${t.name}: ${formatResult(attR)} vs ${formatResult(defR)}, ${hit ? (crit ? 'a critical hit!' : 'a hit') : 'a miss'}`);
    } else lines.push(self ? `${a.name} uses ${mv.name}` : `${a.name} uses ${mv.name} on ${t.name}: ${noRoll}`);
    const dmg = hit ? B.damage(a, t, mv, b, { crit }) : null;
    const recoil = dmg?.total && B.hasRecoil(mv) ? B.recoilOf(dmg.total) : 0;
    // stage changes from the move's text (stages.js), applied on a hit; "may" ones after a successful roll
    const se = stageEffects(mv);
    const stageList = list => list.map(({ who, k, n }) => `${who === 'self' ? a.name : t.name} ${STAT_LABEL[k]} ${n > 0 ? '+' : ''}${n}`).join(', ');
    const special = se.special === 'haze' ? 'every combatant\'s stages go back to 0' : se.special === 'invert' ? `${t.name}'s stages flip` : '';
    const autoStages = hit && (se.sure.length || special);
    const stageNote = [autoStages ? `<p class="small"><strong>Stages</strong> (applied): ${esc([stageList(se.sure), special].filter(Boolean).join('; '))}.</p>` : '',
      hit && se.may.length ? `<p class="small">If the secondary effect happens: ${esc(stageList(se.may))} (applied with the roll).</p>` : '',
      hit && se.manual.length ? `<p class="small warn-text">Apply by hand if it applies: ${esc(se.manual.join(' '))}</p>` : ''].join('');
    out.innerHTML = `<div class="day-result"><p><strong>${esc(lines[0])}</strong></p>
      ${ex ? `<p class="muted small">Attacking: ${esc(ex.att)}${ex.why.length ? ` (${esc(ex.why.join(', '))})` : ''} · Defending: ${esc(ex.def)}${ex.defWhy.length ? ` (${esc(ex.defWhy.join(', '))})` : ''}</p>` : ''}
      ${dmg ? (dmg.total || dmg.immune ? `<p>${dmg.immune ? esc(dmg.note) : `<strong>${esc(dmg.total)} damage</strong>: ${esc(dmg.steps.map(([l, n]) => `${l} ${n > 0 ? '+' : ''}${n}`).join(', '))}${dmg.total === 1 ? ' (at least 1)' : ''}`}</p>` : (autoStages && !se.manual.length ? '' : `<p class="small">${esc(dmg.note)}: apply ${autoStages ? 'the rest of ' : ''}its effect by hand.</p>`)) : ''}
      ${stageNote}
      <div class="row wrap">${dmg?.total ? `<button type="button" class="primary apply-dmg">Apply ${esc(dmg.total)} damage to ${esc(t.name)}${recoil ? ` and ${recoil} recoil to ${esc(a.name)}` : ''}</button>` : ''}
        ${hit && B.hasMay(mv) ? '<button type="button" class="roll-may">Roll the secondary effect ("may")</button>' : ''}</div><div class="may-result small"></div></div>`;
    // the result also shows in the attacker's green box on the battle screen
    showRoll(cid, { total: attR ? attR.total : '—' }, self ? `${mv.name}${autoStages && se.sure.length ? `: ${stageList(se.sure)}` : ''}` : `${mv.name} on ${t.name}: ${attR ? `${attR.total} vs ${defR.total}, ${hit ? (crit ? 'critical hit' : 'hit') : 'miss'}` : 'no roll'}${dmg?.total ? `, ${dmg.total} damage` : dmg?.immune ? ', immune' : ''}${autoStages && se.sure.length ? `, ${stageList(se.sure)}` : ''}`);
    await change(x => {
      spend(x);
      addLog(x, `${lines[0].replace(/[.!]$/, '')}${/!$/.test(lines[0]) ? '!' : '.'}${dmg && dmg.immune ? ` ${dmg.note}.` : ''}`);
      if (x.cheer) { if (x.cheer[a.cid]) x.cheer[a.cid].att = 0; if (x.cheer[t.cid]) x.cheer[t.cid].def = 0; }
      if (hit) applyStages(x, se.sure, mv.name, a.cid, t.cid, se.special);
    }, 'Battle: a move');
    f._preview();
    const ap = out.querySelector('.apply-dmg');
    if (ap) ap.onclick = async () => {
      ap.disabled = true;
      await change(x => {
        const tt = byCid(x, t.cid), aa = byCid(x, a.cid);
        const h = B.hurt(tt, dmg.total); tt.dirty = true;
        addLog(x, `${tt.name} takes ${dmg.total} damage from ${mv.name} (${h.from} → ${h.to}).${h.died ? ` ${tt.name} has died (Rules/03).` : h.fainted ? ` ${tt.name} faints.` : ''}`);
        if (recoil) { const r2 = B.hurt(aa, recoil); aa.dirty = true; addLog(x, `${aa.name} takes ${recoil} recoil from ${mv.name} (${r2.from} → ${r2.to}).${r2.fainted ? ` ${aa.name} faints.` : ''}`); }
      }, `Battle: ${t.name} takes ${dmg.total}`);
      toast(`${t.name} takes ${dmg.total} damage.`);
    };
    const mayBtn = out.querySelector('.roll-may');
    if (mayBtn) mayBtn.onclick = async () => {
      mayBtn.disabled = true;
      const [ak] = B.rollStats(mv);
      const r1 = logRoll(`${B.statDie(a, ak, b)}! + ${a.rank || 1}`, `${a.name}: ${mv.name}, secondary effect`);
      const r2 = logRoll(`${t.dice?.hp || 'd4'}! + ${t.rank || +t.level || 1}`, `${t.name}: resisting ${mv.name}'s secondary effect (HP)`);
      const ok = r1.total >= r2.total;
      out.querySelector('.may-result').textContent = `${formatResult(r1)} vs ${formatResult(r2)}: ${ok ? 'the effect happens' : 'no effect'}.`;
      await change(x => { addLog(x, `${mv.name}'s secondary effect on ${t.name}: ${r1.total} vs ${r2.total}, ${ok ? 'it happens' : 'no effect'}.`); if (ok) applyStages(x, se.may, mv.name, a.cid, t.cid); }, 'Battle: secondary effect');
    };
  }

  // ---------------------------------------------------------------- Terastallization
  function teraDialog(tcid) {
    const b = battle(), tr = byCid(b, tcid);
    const mons = b.combatants.filter(c => c.trainerCid === tcid && c.inBattle && !B.fainted(c));
    const m = modal(`${tr.name}: Terastallize`, `<form class="form"><label>Pokemon <select name="p">${mons.map(c => `<option value="${esc(c.cid)}">${esc(c.name)}: Tera ${esc(c.teraType || '?')}</option>`).join('')}</select></label>
      <p class="muted small">🏠 Uses ${esc(tr.name)}'s charged Tera Orb and their Trainer Action this round, once per battle; it resolves before priority moves. The Pokemon's defending type becomes its Tera Type only, with a Stellar weakness, and it gets STAB on its Tera Type too (Rules/07).</p>
      <p class="neg err" role="alert"></p><div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Terastallize</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    f.onsubmit = async ev => {
      ev.preventDefault();
      const why = B.cannotTera(battle(), tr, byCid(battle(), f.p.value), { on: teraOn() });
      if (why) { f.querySelector('.err').textContent = why; return; }
      await change(x => {
        const p = byCid(x, f.p.value), t = byCid(x, tcid);
        p.tera = true; p.dirty = true; t.teraOrb = false; t.dirty = true;
        x.teraBy = [...(x.teraBy || []), tcid];
        addLog(x, `${t.name} Terastallizes ${p.name}: Tera ${p.teraType}. Their Tera Orb is spent until a Night.`);
      }, 'Battle: Terastallization');
      m.close();
    };
  }

  // ---------------------------------------------------------------- adding combatants
  function addFoeDialog() {
    const b = battle();
    const tr = b.combatants.filter(c => c.kind === 'trainer');
    const m = modal('Add a Pokemon', `<form class="form"><div class="two">
      <label>Species <input name="species" list="dl-battle-dex" placeholder="Type a species…" required autocomplete="off"></label><label>Rank <input name="rank" type="number" min="1" max="10" value="1" inputmode="numeric"></label></div>
      <datalist id="dl-battle-dex">${[...R.dex.keys()].map(n => `<option value="${esc(n)}">`).join('')}</datalist>
      <div class="two"><label>Side <select name="side"><option value="enemy">Enemy</option><option value="party">Party (an ally)</option></select></label>
        <label>Trainer <select name="trainer"><option value="">None (wild or alone)</option>${tr.map(c => `<option value="${esc(c.cid)}">${esc(c.name)}</option>`).join('')}</select></label></div>
      <label class="check"><input type="checkbox" name="now" checked> In battle now (joins at the next Priority Phase)</label>
      <p class="muted small">For a party trainer's own Pokemon, use Send out on it instead. An SOS ally joins this way (🏠 Rules/07).</p>
      <p class="neg err" role="alert"></p><div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Add</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    f.onsubmit = async ev => {
      ev.preventDefault();
      const name = findSpecies(f.species.value);
      if (!name) { f.querySelector('.err').textContent = `${f.species.value} isn't in this campaign's dex.`; return; }
      const p = genFoe(name, C.clampRank(+f.rank.value || 1));
      await change(x => {
        const c = B.foe(p, f.side.value, f.trainer.value || null);
        if (f.now.checked) joinBattle(x, c);
        x.combatants.push(c);
        addLog(x, `${c.name} (Rank ${c.rank}) joins the ${c.side === 'party' ? 'party' : 'enemy'} side${c.init !== null ? `: turn order ${B.initValue(c)}` : ''}.`);
      }, `Battle: ${name} added`);
      m.close();
    };
  }
  function addTrainerDialog() {
    const b = battle();
    // a player adds only their own trainer; an opposing trainer is the GM's
    const free = trainers().filter(t => !b.combatants.some(c => c.ref?.id === t.id) && (camp.isOwner || canEdit(t)));
    const m = modal('Add a trainer', `<form class="form">
      <label>A party trainer <select name="tid"><option value="">None</option>${free.map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}</select></label>
      ${camp.isOwner ? `<label>Or an opposing trainer <input name="foe" maxlength="60" placeholder="Their name"></label>
      <div class="two"><label class="small">Their Physique <select name="phy">${[4, 6, 8, 10, 12].map(n => `<option ${n === 6 ? 'selected' : ''}>d${n}</option>`).join('')}</select></label><label class="small">Level <input name="level" type="number" min="0" max="10" value="0"></label></div>` : ''}
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Add</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    f.onsubmit = async ev => {
      ev.preventDefault();
      await change(x => {
        if (f.tid.value) {
          const t = camp.get('trainers', f.tid.value), tc = B.fromTrainer(t);
          joinBattle(x, tc); x.combatants.push(tc);
          for (const p of teamOf(t.id)) x.combatants.push(B.fromPokemon(p, tc.cid));
          addLog(x, `${t.name} joins the battle.`);
        } else if (f.foe?.value.trim()) {
          const tc = B.foeTrainer({ name: f.foe.value.trim(), phy: f.phy.value, level: +f.level.value || 0 });
          joinBattle(x, tc); x.combatants.push(tc);
          addLog(x, `${tc.name} joins the enemy side.`);
        } else return false;
      }, 'Battle: a trainer joins');
      m.close();
    };
  }
  /** Rolls turn order and puts a combatant in battle, from the next Priority Phase (Rules/06). */
  // ---------------------------------------------------------------- SOS calls (🏠 Rules/07)
  const SOS_BONUS = [{ shiny: 2 }, { shiny: 2, ability: 2 }, { shiny: 3, ability: 2 }];
  const bonusText = x => [x.shiny > 1 && `Shininess ×${x.shiny}`, x.ability > 1 && `Ability ×${x.ability}`].filter(Boolean).join(', ');
  async function sosCall(cid) {
    const c = byCid(battle(), cid);
    const r = logRoll('d100', `${c.name}: SOS call (50% or less answers)`);
    if (r.total > 50) {
      await change(x => { x.sosFailed = x.round; addLog(x, `${c.name} calls SOS: d100 ${r.total}, nobody comes. No more SOS calls this round.`); }, 'Battle: SOS call');
      toast(`SOS: d100 ${r.total}. Nobody answers.`);
      return;
    }
    const n = +battle().sosFriends || 0, bonus = SOS_BONUS[Math.min(n, SOS_BONUS.length - 1)];
    await change(x => addLog(x, `${c.name} calls SOS: d100 ${r.total}, a friend answers!`), 'Battle: SOS call');
    const m = modal(`SOS: a friend answers ${c.name}`, `<form class="form"><p class="small">d100 ${esc(r.total)}: success. This is friend ${n + 1}: it rolls ${esc(bonusText(bonus))}, keeping the best.</p>
      <div class="two"><label>Species <input name="species" list="dl-sos-dex" placeholder="Type a species…" required autocomplete="off" value="${esc(c.species || '')}"></label>
        <label>Rank <input name="rank" type="number" min="1" max="10" value="${esc(c.rank || 1)}" inputmode="numeric"></label></div>
      <datalist id="dl-sos-dex">${[...R.dex.keys()].map(k => `<option value="${esc(k)}">`).join('')}</datalist>
      <p class="muted small">The same or a different species (Rules/07). It joins the enemy side and can call SOS too.</p>
      <p class="neg err" role="alert"></p><div class="row end"><button type="button" class="cancel">No one comes after all</button><button class="primary">Join the battle</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    f.onsubmit = async ev => {
      ev.preventDefault();
      const name = findSpecies(f.species.value);
      if (!name) { f.querySelector('.err').textContent = `${f.species.value} isn't in this campaign's dex.`; return; }
      const p = genFoe(name, C.clampRank(+f.rank.value || 1), bonus);
      await change(x => {
        const nc = B.foe(p, 'enemy', null);
        joinBattle(x, nc);
        x.combatants.push(nc);
        x.sosFriends = (+x.sosFriends || 0) + 1;
        addLog(x, `${nc.name} (Rank ${nc.rank}) answers ${c.name}'s SOS call${p.shiny ? ': it\'s shiny!' : '.'}${nc.init !== null ? ` Turn order ${B.initValue(nc)}.` : ''}`);
      }, `Battle: ${name} answers the SOS`);
      m.close();
    };
  }

  function joinBattle(b, c) {
    c.inBattle = true; c.used = true; c.fled = false;
    c.joinNext = !(b.phase === 'priority');
    rollInit(b, c);
  }

  // ---------------------------------------------------------------- the end
  function endDialog() {
    const b = battle();
    const party = b.combatants.filter(c => c.kind === 'trainer' && c.side === 'party' && c.ref);
    const foeTrainers = b.combatants.filter(c => c.kind === 'trainer' && c.side === 'enemy');
    const m = modal('End the battle', `<form class="form end-form">
      <fieldset><legend>The party…</legend>${[['won', 'Won'], ['lost', 'Lost, or a draw'], ['fled', 'Fled']].map(([k, l], i) => `<label class="check"><input type="radio" name="outcome" value="${k}" ${i === 0 ? 'checked' : ''}> ${l}</label>`).join(' ')}</fieldset>
      <div class="exp-box"></div>
      <p class="muted small">Battle EXP (Rules/05): each trainer picks up to their Training Limit of their Pokemon, and a Pokemon ranked below its trainer's Level gets twice as much. ⚠️ Fleeing counts as a loss here.
        Blinded, Bound, Confused, Flinched and Infatuation end with the battle (Rules/13); Asleep and Frozen last until rest; stages and Terastallization end.</p>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">End the battle</button></div></form>`);
    m.el.querySelector('.modal').classList.add('wide');
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    const box = f.querySelector('.exp-box');
    const drawExp = () => {
      const won = f.outcome.value === 'won';
      const x = B.battleExp(b, won);
      box.innerHTML = `<p><strong>${esc(D.BATTLE[x.difficulty].label)}</strong>${b.band ? ' (from the encounter)' : ''}: ${esc(x.yield)} EXP${x.extra ? ` (with ${x.extra} extra enemy Pokemon)` : ''}.</p>
        ${party.map(tc => {
          const t = camp.get('trainers', tc.ref.id);
          if (!t) return '';
          const tl = D.effectiveTL(t);
          const used = new Set(b.combatants.filter(c => c.trainerCid === tc.cid && c.used).map(c => c.ref?.id));
          const team = teamOf(t.id).sort((p, q) => used.has(q.id) - used.has(p.id));
          const over = B.overLimit(b, tc.cid, t);
          return `<fieldset><legend>${esc(t.name)} (Training Limit ${tl})</legend>${team.map((p, i) => `<label class="check small"><input type="checkbox" name="exp" value="${esc(p.id)}" data-t="${esc(t.id)}" ${i < tl ? 'checked' : ''}>
            ${esc(p.nickname || p.species)} (Rank ${p.rank || 1}${used.has(p.id) ? ', battled' : ''}): ${B.expFor(x.yield, p.rank, t.level)} EXP</label>`).join('')}
            ${over ? `<label class="check small"><input type="checkbox" name="fatigue" value="${esc(t.id)}" checked> +1 Fatigue: ${over} Pokemon past the Training Limit (🏠 Rules/07)</label>` : ''}</fieldset>`;
        }).join('')}
        ${foeTrainers.length ? (() => {
          const bestFoe = b.combatants.filter(c => c.side === 'enemy' && B.isPokemon(c) && c.used).reduce((n, c) => Math.max(n, c.rank), 0);
          const bestParty = b.combatants.filter(c => c.side === 'party' && B.isPokemon(c) && c.used).reduce((n, c) => Math.max(n, c.rank), 0);
          return `<p class="small">${won ? `Prize money from ${esc(foeTrainers.map(c => c.name).join(', '))}: 250 × their best Rank ${bestFoe} = <strong>${P(250 * bestFoe)}</strong>, from what they have over P1000 (Rules/07). Add it in the winners' Bags.` : `If the party lost to a trainer, the winner is owed 250 × the party's best Rank ${bestParty} = ${P(250 * bestParty)}, but nobody drops below P1000 (Rules/07).`}</p>`;
        })() : ''}`;
    };
    f.onchange = ev => { if (ev.target.name === 'outcome') drawExp(); };
    drawExp();
    f.onsubmit = async ev => {
      ev.preventDefault();
      const outcome = f.outcome.value, won = outcome === 'won';
      const x = B.battleExp(b, won);
      const awards = [];
      for (const i of f.querySelectorAll('input[name="exp"]:checked')) {
        const p = camp.get('pokemon', i.value), t = camp.get('trainers', i.dataset.t);
        const n = B.expFor(x.yield, p?.rank, t?.level);
        if (p && n) awards.push({ coll: 'pokemon', id: p.id, name: p.nickname || p.species, exp: n, done: false });
      }
      for (const i of f.querySelectorAll('input[name="fatigue"]:checked')) { const t = camp.get('trainers', i.value); if (t) awards.push({ coll: 'trainers', id: t.id, name: t.name, fatigue: 1, done: false }); }
      const label = { won: 'The party won', lost: 'The party lost (or a draw)', fled: 'The party fled' }[outcome];
      await change(y => {
        y.status = 'done'; y.phase = 'priority'; y.turn = ''; y.endedAt = Date.now();
        for (const c of y.combatants) {
          for (const s of B.LEAVES_WITH_BATTLE) if ((c.status || []).includes(s)) B.loseStatus(c, s);
          c.stages = B.emptyStages(); c.tera = false; c.dodge = false; c.priority = false;
          c.dirty = true;
        }
        y.result = { outcome, label, exp: x, awards, prize: '' };
        addLog(y, `${label}. ${x.yield} Battle EXP each for up to the Training Limit (${x.difficulty}).`);
      }, `Battle ended: ${label}`);
      m.close();
      toast(`${label}.`);
    };
  }

  // ---------------------------------------------------------------- events
  root.addEventListener('click', async e => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const cid = btn.closest('[data-cid]')?.dataset.cid || btn.dataset.cid;
    // 🏠 a player acts only for their own trainer and Pokemon; ending, reopening, deleting and adding Pokemon are the GM's
    if (!camp.isOwner) {
      const b0 = battle();
      if (btn.matches('.end-battle, .reopen, .del-battle, .add-foe')) return toast('Only the GM can do that.', { error: true });
      if (b0 && cid && !btn.matches('.pick-c') && !mine(byCid(b0, cid))) return toast('Only its player or the GM can do that.', { error: true });
    }
    if (btn.matches('.new-battle')) return newBattleDialog();
    if (btn.matches('.gm-cell')) return mapTap(+btn.dataset.x, +btn.dataset.y);
    if (btn.matches('.map-toggle')) { view.mapHidden = !view.mapHidden; return draw(); }
    if (btn.matches('.map-new')) {
      view.mapHidden = false;
      return change(b => {
        b.map = { w: B.MAP_SIZE, h: B.MAP_SIZE };
        layTerrain(b, defaultTheme(b), M.newSeed());
        addLog(b, `A ${B.MAP_SIZE} × ${B.MAP_SIZE} battle map is set out${b.map.theme ? `: ${M.THEMES[b.map.theme].label.toLowerCase()}` : ''}.`);
      }, 'Battle: a map');
    }
    if (btn.matches('.map-reroll')) return change(b => { if (!b.map) return false; layTerrain(b, b.map.theme, M.newSeed()); B.fitMap(b); addLog(b, 'The battle map is laid out again.'); }, 'Battle: map reroll');
    if (btn.matches('.map-del')) {
      if (!await confirmBox('Remove the map', "Put the battle map away, with everyone's square on it? The battle goes on without it.", { yes: 'Remove', danger: true })) return;
      return change(b => { delete b.map; for (const c of b.combatants) delete c.pos; addLog(b, 'The battle map is put away.'); }, 'Battle: map removed');
    }
    if (btn.matches('.begin-turns')) { btn.disabled = true; return beginTurns(); }
    if (btn.matches('.end-turn')) { btn.disabled = true; view.sel = null; return endTurn(); }   // the next one's turn: show them
    if (btn.matches('.next-round')) { btn.disabled = true; return change(b => newRound(b), 'Battle: next round'); }
    if (btn.matches('.end-battle')) return endDialog();
    if (btn.matches('.attack') && cid) return attackDialog(cid, btn.dataset.move || '');
    if (btn.matches('.pick-phase')) { view.sel = `phase:${btn.dataset.phase}`; draw(); if (matchMedia('(max-width: 899px)').matches) root.querySelector('.bt-focus')?.scrollIntoView({ behavior: 'smooth' }); return; }
    if (btn.matches('.pick-c') && cid) { view.sel = cid; draw(); if (matchMedia('(max-width: 899px)').matches) root.querySelector('.bt-focus')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    if (btn.matches('.stage-reset') && cid) return change(b => { const c = byCid(b, cid); c.stages = B.emptyStages(); addLog(b, `${c.name}'s stages are reset.`); }, 'Battle: stages reset');
    if (btn.matches('.stat-roll') && cid) {
      const b = battle(), c = byCid(b, cid), k = btn.dataset.k;
      const label = B.ROLL_STATS.find(([x]) => x === k)?.[1] || k;
      const tr = c.trainerCid ? byCid(b, c.trainerCid) : null;
      const overTL = tr?.ref ? B.overLimit(b, tr.cid, camp.get('trainers', tr.ref.id)) : 0;
      const r = logRoll(B.statExpr(c, k, b, { overTL }), `${c.name}: ${label} roll${overTL ? ` (Disadvantage ×${overTL}: past the Training Limit)` : ''}`);
      const text = `${label} · ${formatResult(r)}${overTL ? ` · Disadvantage ×${overTL} (past the Training Limit)` : ''}`;
      view.last[cid] = { n: r.total, text };
      const shown = root.querySelector(`.lcd[data-for="${CSS.escape(cid)}"]`);
      if (shown) { shown.hidden = false; shown.innerHTML = `<span class="n">${esc(r.total)}</span><span>${esc(text)}</span>`; }
      else toast(`${c.name}, ${label}: ${r.total} (${formatResult(r)})`);
      return;
    }
    if (btn.matches('.cp-step') && cid) {
      const c = byCid(battle(), cid), p = c?.ref?.coll === 'pokemon' ? camp.get('pokemon', c.ref.id) : null;
      if (!p || !canEdit(p)) return;
      const kind = p.companion?.kind || 'friendship', mx = C.COMPANION[kind];
      const pts = Math.max(0, Math.min(mx, (+p.companion?.points || 0) + (+btn.dataset.d || 0)));
      return camp.put('pokemon', { ...p, companion: { ...(p.companion || {}), kind, points: pts } }, `${c.name}: ${kind} ${pts}/${mx}`);
    }
    if (btn.matches('.charm-roll') && cid) {
      const c = byCid(battle(), cid);
      const r = logRoll('d10!', `${c.name}: Charm`);
      return showRoll(cid, r, `Charm · ${formatResult(r)}`);
    }
    if (btn.matches('.tera') && cid) return teraDialog(cid);
    if (btn.matches('.t-stat') && cid) {
      const c = byCid(battle(), cid), l = btn.dataset.l;
      const r = logRoll(tStatExpr(c, btn.dataset.k), `${c.name}: ${l}`);
      return showRoll(cid, r, `${l} · ${formatResult(r)}`);
    }
    if (btn.matches('.t-roll') && cid) {
      const c = byCid(battle(), cid), k = btn.dataset.skill, l = k || 'Physique';
      const r = logRoll(tExpr(c, k), `${c.name}: ${l}`);
      return showRoll(cid, r, `${l} · ${formatResult(r)}`);
    }
    if (btn.matches('.t-hide') && cid) return change(b => { const c = byCid(b, cid); c.hiding = !c.hiding; addLog(b, c.hiding ? `${c.name} Hides: behind cover, or Advantage on staying unseen.` : `${c.name} stops hiding.`); }, 'Battle: Hide');
    if (btn.matches('.t-sprint') && cid) return change(b => { const c = byCid(b, cid); c.sprint = true; addLog(b, `${c.name} Sprints: moves their speed again (an Athletics check if the way is hard).`); }, 'Battle: Sprint');
    if (btn.matches('.t-throw') && cid) return throwAt(cid);
    if (btn.matches('.arch-use, .arch-undo, .arch-reset') && cid) {
      const box = btn.closest('.arch-line');
      return useArch(cid, box.dataset.arch, box.dataset.per, btn.matches('.arch-use') ? 1 : btn.matches('.arch-undo') ? -1 : 0);
    }
    if (btn.matches('.t-item') && cid) return itemDialog(cid);
    if (btn.matches('.t-attack') && cid) return trainerAttackDialog(cid);
    if (btn.matches('.t-flee') && cid) {
      const b = battle(), c = byCid(b, cid), need = B.fleeTarget(b, c);
      const r = logRoll(tExpr(c, 'Athletics'), `${c.name}: Flee (Athletics${need !== null ? ` vs ${need}` : ''})`);
      const ok = need === null || r.total >= need;
      showRoll(cid, r, `Flee · ${formatResult(r)}${need !== null ? ` vs ${need}` : ''} · ${ok ? 'got away' : 'caught'}`);
      return change(bb => { const y = byCid(bb, cid); if (ok) { y.fled = true; y.inBattle = false; } addLog(bb, `${y.name} tries to flee: ${r.total}${need !== null ? ` vs ${need}` : ''}, ${ok ? 'and gets away' : 'but can\'t get away'}.`); }, 'Battle: Flee');
    }
    if (btn.matches('.add-foe')) return addFoeDialog();
    if (btn.matches('.add-trainer')) return addTrainerDialog();
    if (btn.matches('.add-sticker')) return stickerDialog();
    if (btn.matches('.reopen')) return change(b => { b.status = 'active'; addLog(b, 'The battle is reopened.'); }, 'Battle reopened');
    if (btn.matches('.del-battle')) {
      if (!await confirmBox('Delete the battle', 'Delete this battle and its log? The sheets keep their Health, and the rolls stay in the roll log.', { yes: 'Delete', danger: true })) return;
      await camp.del('battles', id, 'Battle deleted');
      await syncTurns(camp, id, null);
      return ctx.go('battles');
    }
    if (btn.matches('.do-cheer')) {
      const row = btn.closest('tr'), tid = row.dataset.tid, key = row.querySelector('.cheer').value, target = row.querySelector('.cheer-for').value;
      const ch = B.CHEERS.find(x => x.key === key);
      if (!ch || !target) return;
      return change(b => {
        const have = b.crowd.points?.[tid] ?? B.CHEER_START;
        if (have < ch.cost) return false;
        const c = byCid(b, target), fan = camp.get('trainers', tid);
        b.cheer = b.cheer || {};
        if (key === 'believe' && (b.believed || {})[target] === b.round) { toast(`${c.name} already gained Friendship from a cheer this round.`, { error: true }); return false; }
        b.crowd.points = { ...(b.crowd.points || {}), [tid]: have - ch.cost };
        if (key === 'get') b.cheer[target] = { ...(b.cheer[target] || {}), att: (b.cheer[target]?.att || 0) + 1 };
        if (key === 'look') b.cheer[target] = { ...(b.cheer[target] || {}), def: (b.cheer[target]?.def || 0) + 1 };
        if (key === 'can') { B.heal(c, 1); c.dirty = true; }
        if (key === 'believe') {
          b.believed = { ...(b.believed || {}), [target]: b.round };
          const p = c.ref?.coll === 'pokemon' ? camp.get('pokemon', c.ref.id) : null;
          if (p && canEdit(p)) camp.put('pokemon', { ...p, companion: D.gainFriendship(p.companion, 1) }, `${c.name}: 1 Friendship from a cheer`);
        }
        addLog(b, `${fan?.name || 'A fan'} cheers ${ch.label} for ${c.name}: ${ch.text}.`);
      }, 'Battle: a cheer');
    }
    if (!cid) return;
    if (btn.matches('.hp')) return change(b => { const c = byCid(b, cid); const n = +btn.dataset.d; const h = n < 0 ? B.hurt(c, -n) : B.heal(c, n); c.dirty = true; if (h.fainted) addLog(b, `${c.name} faints.`); if (h.died) addLog(b, `${c.name} has died (Rules/03).`); }, 'Battle: Health');
    if (btn.matches('.c-unobscure')) return change(b => { const c = byCid(b, cid); c.obscure = ''; addLog(b, `${c.name} is out of the Obscurement.`); }, 'Battle: Obscurement');
    if (btn.matches('.c-unstatus')) return change(b => { const c = byCid(b, cid); B.loseStatus(c, btn.dataset.s); c.dirty = true; addLog(b, `${c.name} is no longer ${btn.dataset.s}.`); }, 'Battle: status');
    if (btn.matches('.stage-btn')) return change(b => { const c = byCid(b, cid); const k = btn.dataset.k; c.stages = { ...c.stages, [k]: B.addStage(c.stages?.[k], btn.dataset.d) }; addLog(b, `${c.name}: ${STAT_LABEL[k]} stage ${c.stages[k] > 0 ? '+' : ''}${c.stages[k]}.`); }, 'Battle: stage');
    if (btn.matches('.sos') && cid) { btn.disabled = true; return sosCall(cid); }
    if (btn.matches('.dodge')) return change(b => { const c = byCid(b, cid); c.dodge = !c.dodge; addLog(b, c.dodge ? `${c.name} ${c.kind === 'trainer' ? 'does a Dodge Dance' : 'Dodges'}: Advantage on defending rolls until ${c.kind === 'trainer' ? 'their' : 'its'} next turn.` : `${c.name} stops dodging.`); }, 'Battle: Dodge');
    if (btn.matches('.return')) return change(b => { const c = byCid(b, cid); c.inBattle = false; c.joinNext = false; c.stages = B.emptyStages(); for (const s of B.LEAVES_WITH_BATTLE) if ((c.status || []).includes(s)) B.loseStatus(c, s); if (c.timers?.['Poisoned (Badly)']) c.timers['Poisoned (Badly)'] = 0; c.dirty = true; addLog(b, `${c.name} returns.`); }, 'Battle: return');
    if (btn.matches('.send-out')) return change(b => { const c = byCid(b, cid); joinBattle(b, c); addLog(b, `${c.name} is sent out: turn order ${B.initValue(c)}${c.joinNext ? ', from the next round' : ''}.`); }, 'Battle: send out');
    if (btn.matches('.fled')) return change(b => { const c = byCid(b, cid); c.fled = true; c.inBattle = false; addLog(b, `${c.name} flees.`); }, 'Battle: fled');
  });

  root.addEventListener('submit', e => { if (e.target.matches('.field-form')) e.preventDefault(); });   // Enter in Rounds left just saves it
  // a folded Stages panel stays as it was left when the screen redraws
  root.addEventListener('toggle', e => { const d = e.target; if (d.matches?.('.stage-fold')) d.open ? view.stagesOpen.add(d.dataset.fold) : view.stagesOpen.delete(d.dataset.fold);
    if (d.matches?.('.fx-chip')) { if (d.open) view.fxOpen = d.dataset.fx; else if (view.fxOpen === d.dataset.fx) view.fxOpen = ''; } }, true);
  root.addEventListener('change', async e => {
    const el = e.target;
    const cid = el.closest('[data-cid]')?.dataset.cid;
    if (!camp.isOwner && cid && battle() && !mine(byCid(battle(), cid))) { toast('Only its player or the GM can do that.', { error: true }); return draw(); }
    if (el.matches('.c-health') && cid) {
      return change(b => { const c = byCid(b, cid); const v = Math.max(c.deathAt, Math.min(c.maxHealth, Math.round(+el.value || 0))); const was = c.health; c.health = v; c.dirty = true; if (was > 0 && v <= 0) { c.status = []; c.timers = {}; addLog(b, `${c.name} faints.`); } if (was > c.deathAt && v <= c.deathAt) addLog(b, `${c.name} has died (Rules/03).`); }, 'Battle: Health');
    }
    if (el.matches('.c-cond') && cid && el.value) {
      el.blur();   // the screen holds its redraw while a field has focus; this one is done with
      const [kind, ...rest] = el.value.split(':'), v = rest.join(':');
      if (kind === 'o') return change(b => { const c = byCid(b, cid); c.obscure = v; addLog(b, `${c.name} is in ${v} Obscurement: −${B.OBSCURE[v]} to its attack and spot rolls.`); }, 'Battle: Obscurement');
      if (kind === 's') return addStatus(cid, v);
    }
    if (el.matches('.c-obscure') && cid) {
      const v = el.value;
      return change(b => { const c = byCid(b, cid); c.obscure = v; addLog(b, v ? `${c.name} is in ${v} Obscurement: −${B.OBSCURE[v]} to its attack and spot rolls.` : `${c.name} is out of the Obscurement.`); }, 'Battle: Obscurement');
    }
    if (el.matches('.c-status') && cid && el.value) return addStatus(cid, el.value);
    if (el.matches('.prio') && cid) return change(b => { byCid(b, cid).priority = el.checked; }, 'Battle: priority');
    if (el.matches('.map-theme')) {
      const theme = el.value;
      return change(b => {
        if (!b.map) return false;
        layTerrain(b, theme, M.newSeed());
        const moved = B.fitMap(b);
        addLog(b, `The battle map becomes ${theme ? M.THEMES[theme].label.toLowerCase() : 'a plain grid'}.${moved.length ? ` ${moved.map(c => c.name).join(', ')} ${moved.length === 1 ? 'is' : 'are'} moved.` : ''}`);
      }, 'Battle: map theme');
    }
    if (el.matches('.map-w, .map-h')) {
      const box = el.closest('.bt-map');
      const n = v => Math.max(B.MAP_MIN, Math.min(B.MAP_MAX, Math.round(+v || B.MAP_SIZE)));
      const wv = n(box.querySelector('.map-w').value), hv = n(box.querySelector('.map-h').value);
      el.blur();
      return change(b => {
        if (!b.map || (b.map.w === wv && b.map.h === hv)) { draw(); return false; }
        b.map = { ...b.map, w: wv, h: hv };
        layTerrain(b, b.map.theme, b.map.seed);
        const moved = B.fitMap(b);
        addLog(b, `The battle map is now ${wv} × ${hv}.${moved.length ? ` ${moved.map(c => c.name).join(', ')} ${moved.length === 1 ? 'is' : 'are'} moved onto it.` : ''}`);
      }, 'Battle: map size');
    }
    const ff = el.closest('.field-form');
    if (ff) {
      return change(b => {
        const wk = ff.weather.value, tk = ff.terrain.value;
        const wr = ff.wRounds.value === '' ? null : +ff.wRounds.value, tr = ff.tRounds.value === '' ? null : +ff.tRounds.value;
        if ((b.weather?.key || '') !== wk) addLog(b, wk ? `The weather becomes ${wk}${wr ? ` for ${wr} rounds` : ''}.` : 'The weather clears.');
        if ((b.terrain?.key || '') !== tk) addLog(b, tk ? `${tk}${tr ? ` for ${tr} rounds` : ''}.` : 'The terrain fades.');
        b.weather = wk ? { key: wk, rounds: wr, from: wk === b.dayWeather && !wr ? 'day' : 'move' } : null;
        b.terrain = tk ? { key: tk, rounds: tr } : null;
        b.crowd = { ...(b.crowd || {}), on: ff.crowd.checked, points: b.crowd?.points || {} };
      }, 'Battle: the field');
    }
  });

  draw();
  loadData().then(() => {
    // the app draws a screen again when data it read late arrives: replace the dialog the last draw
    // opened from this address instead of stacking a second one on it
    if (head === 'new') {
      document.querySelectorAll('.new-battle-form').forEach(f => f.closest('.modal-wrap')?.remove());
      newBattleDialog(encParam || '');
    }
    catchUp();
  });
  return {
    update(coll) {
      if (['battles', 'trainers', 'pokemon', 'encounters'].includes(coll)) { draw(); if (coll !== 'battles') catchUp(); }
      if (coll === 'battles') catchUp();
    },
  };
}
