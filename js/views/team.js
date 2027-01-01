// Team (features 1, 2 and 20): trainer sheets, Pokemon sheets, team and box, the bag with its
// ledger, progress (badges, ribbons, stickers, Fame, Honour, archetype checks) and the Pokedex
// (seen and caught).
//
// #team                    every trainer in the campaign
// #team/<trainer id>       one trainer; the tab is kept in the view's state
//
// Everyone can see every trainer. A trainer and their Pokemon can be changed by the player who
// owns them and by the campaign owner. The ledger is append-only: anyone can add an entry, and
// undoing one writes a reversing entry.
import { esc, md, modal, confirmBox, toast } from '../ui.js';
import { newId, uploadsOn, uploadFile, deleteFile, firebaseEnabled } from '../backend.js';
import { roll, formatResult } from '../dice.js';
import { load as loadRules, settingOf, rulesLink } from '../rules.js';
import * as C from '../characters.js';
import * as D from '../days.js';
import { heldItemDamage, moveInfo } from '../combat.js';
import * as breedingView from './breeding.js';
import { typeLoz, typeFill, badgeSvg, ribbonSvg, RIBBON_KINDS, uiIcon, categoryIcon, pkIcon, statusPill } from '../icons.js';
import { avatar, checkSprite, asDataUrl, trainerSpritePath, UPLOAD_RULE } from '../sprites.js';

// The trainer page's tabs. 'trainer' is the trainer panel on its own (phones: on wide screens it is always
// beside the team); 'sheet' edits the whole trainer sheet.
// Breeding, Eggs and buying and selling Pokemon are in the Box tab, under the stored Pokemon.
const TABS = [['trainer', 'Trainer'], ['pokemon', 'Pokemon'], ['box', 'Box'], ['bag', 'Bag'], ['progress', 'Progress'], ['dex', 'Pokedex']];
const narrow = () => matchMedia('(max-width: 899px)').matches;
const SHORT = { hp: 'HP', atk: 'Atk', def: 'Def', spa: 'Sp. Atk', spd: 'Sp. Def', spe: 'Spe' };
const BAG_CATS = ['Poke Balls', 'Medicine', 'Berries', 'Food', 'Held items', 'Evolution', 'Boosts', 'TMs', 'Gear', 'Valuables', 'Other'];
const BAG_TINT = { 'Poke Balls': 'tint-ball', Medicine: 'tint-med', Berries: 'tint-berry', Food: 'tint-gear', 'Held items': 'tint-held', Evolution: 'tint-held', Boosts: 'tint-tm', TMs: 'tint-tm', Gear: 'tint-gear', Valuables: 'tint-gear', Other: 'tint-gear' };
/** The quick action that fits each kind of item in the Bag (null: none, as gear and TMs aren't used up). The rest: Use. */
/** The Bag's category chips show from this many different items; below that the headings are enough. */
const BAG_CHIPS_AT = 21;
const ITEM_ACTION = { 'Poke Balls': 'Throw', Valuables: 'Sell', 'Held items': 'Hold', TMs: null, Gear: null };
/** An item's listed price, or the low end of a range like "2000 - 10000". */
/** What each Add-to-the-ledger mode does, and the reasons it offers (the first is the default). */
const LEDGER_MODES = { gain: ['Gain', ['found', 'bought', 'reward', 'gifted', 'crafted', 'traded', 'starting', 'other']], spend: ['Spend', ['used', 'bought', 'sold', 'traded', 'gifted', 'other']],
  give: ['Give', ['gifted', 'traded', 'other']], stash: ['Stash', ['other', 'gifted']] };

/** opts.tab: 'bag' (the Bag in the navigation) or 'breeding' (#breeding/<trainer id>, which opens the Box tab). */
export function mount(root, ctx, param, opts = {}) {
  const camp = ctx.campaign;
  const me = camp.me.email;
  let startTab = narrow() ? 'trainer' : 'pokemon';
  if (opts.tab === 'bag') {
    // the Bag tab in the navigation: your own first trainer's bag, or the list if you have none
    const mine = camp.all('trainers').filter(t => t.owner === me).sort((a, b) => (a.at || 0) - (b.at || 0))[0];
    param = mine?.id || null;
    startTab = mine ? 'bag' : startTab;
  } else if (opts.tab === 'breeding') {
    // #breeding/<trainer id>: that trainer's Box tab, where breeding is (or your own first trainer's)
    const want = param || '';
    const all = camp.all('trainers').sort((a, b) => (b.owner === me) - (a.owner === me) || (a.at || 0) - (b.at || 0));
    param = camp.get('trainers', want) ? want : all[0]?.id || null;
    if (param) startTab = 'box';
  } else if (!param) {
    // the Team tab: your own trainer (the first you made), or the list if you have none
    const mine = camp.all('trainers').filter(t => t.owner === me).sort((a, b) => (a.at || 0) - (b.at || 0))[0];
    param = mine?.id || '@list';
    if (mine) history.replaceState(null, '', `#team/${mine.id}`);
  }
  // breeding (in the Box tab) is the breeding view, kept between redraws so its own choices stay
  let breed = null;
  const setting = settingOf(camp);
  const itemSetting = camp.record.config?.items || setting;
  const tera = () => C.teraOn(camp);
  // heldOpen: the held item's effect stays open across redraws
  // lgOpen: the Bag's Add-to-the-ledger form is open
  // stkOpen: the Progress tab's Add sticker form is open
  const state = { tab: startTab, heldOpen: false, lgOpen: false, stkOpen: false, holder: null, openPk: null, pkSheet: null, specsOn: {}, selPk: null, last: {}, bagCat: '', dexSel: null, dexF: 'seen', lgMode: 'gain' };
  const R = { dex: new Map(), moves: new Map(), abilities: new Map(), items: new C.ItemMap(), archetypes: [] };
  let pending = false;

  const trainers = () => camp.trainersMineFirst();
  const pokemonOf = tid => camp.all('pokemon').filter(p => p.trainerId === tid).sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.at || 0) - (b.at || 0));
  const ledger = () => camp.all('ledger').sort((a, b) => (a.at || 0) - (b.at || 0));
  const canEdit = rec => camp.canEdit(rec);
  const trainerId = () => param && camp.get('trainers', param) ? param : null;

  // ---------------------------------------------------------------- rules data
  async function loadData() {
    try {
      const data = await loadRules(camp);
      R.dex.clear(); R.moves.clear(); R.abilities.clear(); R.items.clear(); R.archetypes = [];
      for (const e of data.entries) {
        if (e.kind === `pokemon-${setting}`) R.dex.set(e.name, e.row);
        else if (e.kind === 'move') R.moves.set(e.name, e.row);
        else if (e.kind === 'ability') R.abilities.set(e.name, e.row);
        else if (e.kind === `item-${itemSetting}` && !/Pricing|Travel Costs|Other Tables/i.test(e.section) && (tera() || !/^Tera Orb$/i.test(e.name))) R.items.set(e.name, { ...e.row, _section: e.section });
        else if (e.kind === 'archetype' && (setting === 'tasmere' || !/Tasmere/i.test(e.section))) {
          R.archetypes.push({ name: e.name, prereq: e.row['Pre-reqs'] ?? 'None', row: e.row, section: e.section });
        }
      }
    } catch { /* no rules data: the sheets still work, without look-ups */ }
    lists();
    draw();
  }

  function lists() {
    const opt = m => [...m.keys()].sort().map(n => `<option value="${esc(n)}">`).join('');
    let dl = root.querySelector('.team-lists');
    if (!dl) { dl = document.createElement('div'); dl.className = 'team-lists'; dl.hidden = true; root.append(dl); }
    dl.innerHTML = `<datalist id="dl-species">${opt(R.dex)}</datalist><datalist id="dl-moves">${opt(R.moves)}</datalist>
      <datalist id="dl-abilities">${opt(R.abilities)}</datalist><datalist id="dl-items">${opt(R.items)}</datalist>
`;
  }

  // ---------------------------------------------------------------- drawing
  function draw() {
    const el = document.activeElement;
    if (el && root.contains(el) && el.matches('input, textarea, select') && !el.closest('.team-lists')) { pending = true; return; }
    pending = false;
    const page = root.querySelector('.team-page') || Object.assign(document.createElement('div'), { className: 'team-page' });
    if (!page.parentNode) root.prepend(page);
    const tid = trainerId();
    page.innerHTML = tid ? trainerPage(camp.get('trainers', tid)) : listPage();
    const slot = page.querySelector('.breed-slot');
    if (slot) {
      if (!breed || breed.tid !== tid) {
        breed?.view.unmount?.();
        const host = document.createElement('div'); host.className = 'breed-host';
        breed = { tid, host, view: breedingView.mount(host, ctx, tid, { embed: true }) };
      }
      slot.append(breed.host);
    }
    drawPkSheet();
  }

  function healthBar(cur, max) {
    const pct = max ? Math.max(0, Math.min(100, (cur / max) * 100)) : 0;
    return `<span class="hbar ${cur <= 0 ? 'out' : pct <= 33 ? 'low' : ''}" title="${esc(cur)} of ${esc(max)} Health"><span style="width:${pct}%"></span></span>`;
  }

  /** A trainer's sprite (uploaded), else their initial. */
  const trainerFace = (t, cls = '') => avatar({ label: t.name, bg: '#23262d', cls, upload: t.sprite });
  /** Upload, change or remove a trainer's sprite: a WebP, 256 × 256, like the Pokemon sprites. */
  function spriteDialog(t) {
    const can = uploadsOn || !firebaseEnabled;
    const m = modal(`${t.name}'s sprite`, `<form class="form sprite-form">
      <div class="row">${trainerFace(t, 'big')}<p class="small grow">A sprite is ${esc(UPLOAD_RULE)}. It shows on the Team screen and in battles, for everyone in the campaign.</p></div>
      ${can ? `<label>Sprite file <input type="file" name="file" accept=".webp,image/webp"></label>` : '<p class="neg small">Uploads need the sprite bucket, which isn\'t set up for this app yet (SETUP.md, "Where the sprites live").</p>'}
      <p class="neg err" role="alert"></p>
      <div class="row end">${t.sprite ? '<button type="button" class="danger rm-sprite">Remove the sprite</button>' : ''}<span class="spacer"></span><button type="button" class="cancel">Cancel</button>${can ? '<button class="primary">Upload</button>' : ''}</div></form>`);
    const f = m.el.querySelector('form'), err = f.querySelector('.err');
    m.el.querySelector('.cancel').onclick = m.close;
    const busy = on => f.querySelectorAll('button').forEach(x => { x.disabled = on; });
    f.querySelector('.rm-sprite')?.addEventListener('click', async () => {
      busy(true);
      try {
        if (t.sprite?.path && uploadsOn) await deleteFile(t.sprite.path);
        const cur = camp.get('trainers', t.id); const { sprite, ...rest } = cur;
        await camp.put('trainers', rest, `${t.name}: sprite removed`);
        m.close(); toast('Sprite removed.');
      } catch (x) { console.warn(x); err.textContent = "The sprite couldn't be removed. Check the connection and try again."; busy(false); }
    });
    f.onsubmit = async ev => {
      ev.preventDefault();
      const file = f.file?.files?.[0];
      const ok = await checkSprite(file);
      if (!ok.ok) { err.textContent = ok.error; return; }
      busy(true); err.textContent = '';
      try {
        const v = Date.now().toString(36);
        let sprite;
        if (uploadsOn) { const path = trainerSpritePath(camp.id, t.id); await uploadFile(path, file); sprite = { path, v }; }
        else sprite = { data: await asDataUrl(file), v };
        await camp.put('trainers', { ...camp.get('trainers', t.id), sprite }, `${t.name}: new sprite`);
        m.close(); toast('Sprite uploaded.');
      } catch (x) {
        console.warn(x);
        err.textContent = x?.code === 'storage/unauthorized' ? "The bucket refused it: only the trainer's player or the campaign owner can change it, and storage.rules must be published (SETUP.md)." : "The sprite couldn't be uploaded. Check the connection and try again.";
        busy(false);
      }
    };
  }

  function listPage() {
    const list = trainers();
    return `<section class="card">
      <header class="row wrap"><h1>Team</h1><span class="spacer"></span><button class="primary new-trainer">New trainer</button></header>
      ${list.length ? '' : '<p class="muted">No trainers yet. Make one to start a sheet, a team and a bag.</p>'}
    </section>
    <ul class="plain trainer-list">${list.map(t => {
      const team = pokemonOf(t.id).filter(p => p.place !== 'box');
      const max = C.trainerMaxHealth(t);
      const money = C.holdings(ledger(), t.id).money;
      return `<li class="card"><button class="open-trainer row-btn" data-id="${esc(t.id)}">
        <span class="row tl-name">${trainerFace(t, 'sm')}<span class="name">${esc(t.name)}</span></span>
        <span class="muted small">${esc((t.archetypes || []).filter(Boolean).join(', ') || 'No Archetype')} · Level ${+t.level || 0}${t.owner === me ? ' · You' : ` · ${esc(t.owner)}`}</span>
        <span class="row small">${healthBar(t.health ?? max, max)} ${t.health ?? max}/${max} Health · P${money.toLocaleString()}</span>
        <span class="small mini-team">${team.map(p => `<span class="badge ${C.pokemonMaxHealth(p) && (p.health ?? 1) <= 0 ? 'unsafe' : ''}">${esc(p.nickname || p.species || '?')} R${+p.rank || 1}</span>`).join(' ') || '<span class="muted">No Pokemon yet</span>'}</span>
      </button></li>`;
    }).join('')}</ul>
`;
  }


  function trainerPage(t) {
    const edit = canEdit(t);
    const all = pokemonOf(t.id);
    const team = all.filter(p => p.place !== 'box'), box = all.filter(p => p.place === 'box');
    let tab = state.tab;
    if (tab === 'trainer' && !narrow()) tab = 'pokemon';
    const list = tab === 'box' ? box : team;
    if (!list.some(p => p.id === state.selPk)) state.selPk = list[0]?.id || null;
    const sel = state.selPk && camp.get('pokemon', state.selPk);
    const label = { pokemon: `Pokemon ${team.length}/6`, box: `Box ${box.length}` };
    const tabs = `<div class="dash-tabs" role="tablist">${TABS.map(([k, l]) => `<button class="tab ${k === 'trainer' ? 'phone-only' : ''} ${tab === k ? 'on' : ''}" data-tab="${k}" role="tab" aria-selected="${tab === k}">${label[k] || l}</button>`).join('')}
      ${tab === 'sheet' ? '<button class="tab on" role="tab" aria-selected="true">Trainer sheet</button>' : ''}</div>`;
    const withPanel = tab === 'pokemon' || tab === 'box';
    let middle;
    if (withPanel) middle = teamGrid(t, list, tab, edit, box.length) + (tab === 'box' ? '<div class="breed-slot"></div>' : '');
    else if (tab === 'trainer') middle = '';
    else middle = `<div class="tab-body tab-${tab}" data-rec="trainers:${esc(t.id)}">${{ sheet: sheetTab, bag: bagTab, progress: progressTab, dex: dexTab }[tab](t, edit)}</div>`;
    return `<div class="team-dash tab-${tab} ${withPanel ? 'with-panel' : ''}">
      ${trainerPanel(t, edit)}
      <div class="dash-mid">${tabs}${middle}</div>
      ${withPanel ? (sel ? pkPanel(sel) : `<section class="scr pk-panel empty"><p class="muted">${tab === 'box' ? 'The box is empty.' : 'No Pokemon on the team yet.'}</p>${edit && tab !== 'box' ? '<button class="primary add-pk">Add a Pokemon</button>' : ''}</section>`) : ''}
    </div>`;
  }

  /** The last roll made from a panel, shown in its LCD (everyone's rolls are in the roll log too). */
  const lcd = rec => {
    const l = state.last[rec];
    return `<div class="lcd" data-for="${esc(rec)}" aria-live="polite" ${l ? '' : 'hidden'}>${l ? `<span class="n">${esc(l.n)}</span><span>${esc(l.text)}</span>` : ''}</div>`;
  };

  function trainerPanel(t, edit) {
    const max = C.trainerMaxHealth(t), hp = t.health ?? max, level = +t.level || 0;
    const bonus = specBonus(t);
    const arch = (t.archetypes || []).filter(Boolean).join(', ') || 'No Archetype';
    const pct = max ? Math.max(0, Math.min(100, hp / max * 100)) : 0;
    const fame = t.fame || {};
    return `<section class="scr tr-panel" data-rec="trainers:${esc(t.id)}">
      <div class="tr-head">${edit ? `<button class="tr-sprite" aria-label="${esc(t.name)}'s sprite: change it" title="Change the sprite">${trainerFace(t, 'big')}</button>` : trainerFace(t, 'big')}<div class="grow"><div class="lbl">Trainer${edit ? '' : ' · view only'}</div><h1>${esc(t.name)}</h1>
        <div class="muted">${esc(arch)} · Level ${level}</div></div></div>
      <div class="tr-hp" data-step="health" data-min="${C.trainerDeathAt(t)}" data-max="${max}">
        <div class="lbl-row"><span class="lbl">Health</span><strong class="hp-n">${hp} / ${max}</strong></div>
        <div class="tr-hp-row"><button class="pm sm minus" ${dis(edit)} aria-label="1 damage">−</button><span class="bar ${pct <= 50 ? 'low' : ''}"><span style="width:${pct}%"></span></span><button class="pm sm plus" ${dis(edit && hp < max)} aria-label="Heal 1">+</button>
          ${edit ? `<button class="small rest-hour icon-btn" aria-label="Rest an hour" title="Rest an hour">${pkIcon('tm-rest', 16)}<span class="btn-label">Rest</span></button>` : ''}</div></div>
      ${(t.status || []).length ? `<div class="row wrap">${t.status.map(x => statusPill(x)).join('')}</div>` : ''}
      <div><div class="lbl">Stats</div>
        <div class="stat-keys">${C.TRAINER_STATS.map(([k, name]) => { const d = esc(t.stats?.[k] || '');
          return `<button class="key c roll-btn" data-roll="${d ? `${d}! + ${level}` : ''}" data-why="${esc(t.name)}: ${name}" ${d ? '' : 'disabled'} title="${name}: ${d ? `${d} + ${level}` : 'no die yet'}"><span class="lbl">${k}</span><strong>${d || '–'}</strong></button>`; }).join('')}</div></div>
      <div class="tr-tiles">
        <button class="tile go-sheet"><span class="g">${+t.honour || 0}</span><span class="lbl">Honour</span></button>
        <button class="tile go-sheet" title="League ${+fame.league || 0} · Contest ${+fame.contest || 0} · Public ${+fame.public || 0}"><span class="g">${+fame.league || 0}</span><span class="lbl">League Fame</span></button>
        <button class="tile go-sheet"><span class="g">${+t.fatigue || 0}</span><span class="lbl">Fatigue</span></button></div>
      <div class="tr-skills"><div class="lbl">Skills</div>
        ${(() => { const key = ([name, stats]) => { const pts = +t.skills?.[name] || 0; const ok = stats.some(x => t.stats?.[x]);
            return `<button class="sk skill-roll ${pts ? 'has' : ''}" data-skill="${esc(name)}" ${ok ? '' : 'disabled'} title="${esc(stats.join(' or '))} + ${level + pts + bonus.points}"><span>${esc(name)}</span><span>${pts}</span></button>`; };
          const has = C.SKILLS.filter(([n]) => +t.skills?.[n]), rest = C.SKILLS.filter(([n]) => !+t.skills?.[n]);
          // one list: the skills with points first, then the rest
          return `<div class="skill-keys">${has.map(key).join('')}${has.length && rest.length ? '<span class="sk-break" aria-hidden="true"></span>' : ''}${rest.map(key).join('')}</div>`; })()}
        ${specList(t).length ? `<div class="row wrap small">${specToggles(t)}</div>` : ''}</div>
      ${lcd(`trainers:${t.id}`)}
      ${state.tab === 'sheet' ? `<label class="tr-notes"><span class="lbl">Notes</span><textarea data-f="notes" rows="5" ${dis(edit)}>${esc(t.notes || '')}</textarea></label>` : ''}
      <div class="row tr-foot"><button class="back small">← Trainers</button><span class="small muted grow">Training Limit ${D.effectiveTL(t)}</span><button class="small go-sheet icon-btn" aria-label="${edit ? 'Edit sheet' : 'Full sheet'}">${edit ? `${uiIcon('pencil', 14)}<span class="btn-label">Edit sheet</span>` : 'Full sheet'}</button></div>
    </section>`;
  }

  /** The team (or box) as a grid of screens, one per Pokemon. */
  function teamGrid(t, list, tab, edit, boxCount) {
    const tile = p => {
      const max = C.pokemonMaxHealth(p), hp = p.health ?? max, pct = max ? Math.max(0, Math.min(100, hp / max * 100)) : 0;
      const name = p.nickname || p.species || 'Unnamed', kind = p.companion?.kind || 'friendship';
      const ei = C.expInfo(p);
      return `<button class="scr pk-tile pick-pk ${p.id === state.selPk ? 'sel' : ''} ${p.shiny ? 'shiny' : ''}" data-id="${esc(p.id)}" aria-pressed="${p.id === state.selPk}">
        ${avatar({ species: p.species, gender: p.gender, label: name, bg: typeFill(p.types) })}
        <span class="pk-tile-body"><span class="pk-tile-name"><strong>${esc(name)}</strong>${p.shiny ? ` ${pkIcon('bt-shiny', 14, 'Shiny')}` : ''}<span class="muted small">${esc(p.species && p.species !== name ? `${p.species} · ` : '')}R${+p.rank || 1}</span></span>
          <span class="row wrap tight">${typeLoz(p.types || [])}${(p.status || []).map(x => statusPill(x)).join('')}${hp <= 0 ? statusPill('Fainted') : ''}${ei.canRankUp ? '<span class="pill ok">Can Rank up</span>' : ''}</span>
          <span class="pk-hp"><span class="bar thin ${pct <= 50 ? 'low' : ''}"><span style="width:${pct}%"></span></span><span class="small"><strong>${esc(hp)} / ${esc(max)}</strong></span></span>
          <span class="small muted">${esc([p.nature, `${kind[0].toUpperCase()}${kind.slice(1)} ${+p.companion?.points || 0}/${C.COMPANION[kind]}`].filter(Boolean).join(' · '))}</span></span></button>`;
    };
    const empties = tab === 'pokemon' ? Math.max(0, 6 - list.length) : 0;
    const addBtn = !edit ? '' : tab === 'box' ? '<button class="pk-add add-pk">+ Add a Pokemon</button>'
      : empties ? `<button class="pk-add ${boxCount ? 'go-box' : 'add-pk'}">${boxCount ? `+ From the Box (${boxCount} waiting)` : `+ Add a Pokemon · ${empties} empty slot${empties > 1 ? 's' : ''}`}</button>` : '';
    return `<div class="pk-grid ${tab}">${list.map(tile).join('')}</div>${addBtn}
      ${tab === 'pokemon' && list.length > 6 ? '<p class="note small">More than 6 on the team: send some to the Box.</p>' : ''}`;
  }

  /** The selected Pokemon, as on its sheet's front: health, stat rolls, moves. */
  function pkPanel(p) {
    const edit = canEdit(p);
    const name = p.nickname || p.species || 'Pokemon';
    const dice = C.pokemonDice(p), max = C.pokemonMaxHealth(p), hp = p.health ?? max, rank = +p.rank || 1;
    const pct = max ? Math.max(0, Math.min(100, hp / max * 100)) : 0;
    const nat = C.NATURES[p.nature], ei = C.expInfo(p);
    const kind = p.companion?.kind || 'friendship', cp = +p.companion?.points || 0, cpMax = C.COMPANION[kind];
    const g = p.gender === 'Male' ? '<span class="g-m" title="Male">♂</span> ' : p.gender === 'Female' ? '<span class="g-f" title="Female">♀</span> ' : '';
    const mark = k => !nat || nat.up === nat.down ? '' : nat.up === k ? ' ▲' : nat.down === k ? ' ▼' : '';
    const moves = (p.moves || []).filter(Boolean);
    const t = camp.get('trainers', p.trainerId) || {};
    const below = rank < (+t.level || 0);
    const z = D.sizeDetails(p, R.dex.get(p.species));
    const evo = D.evolutionStatus(p, R.dex.get(p.species));
    const skills = `<div class="pk-skills">${p.speciesSkill ? `<span class="chip-i" title="Species skill"><strong>${esc(p.speciesSkill)}</strong></span>` : ''}${p.randomSkill ? `<span class="chip-i" title="Random skill"><strong>${esc(p.randomSkill)}</strong></span>` : ''}${!p.speciesSkill && !p.randomSkill ? '<span class="muted">None set</span>' : ''}</div>`;
    const size = { l: 'Size', v: `${esc(z.category)}${z.height !== null || z.weight !== null ? ` <span class="hw">(${[z.height !== null && `${z.height} m`, z.weight !== null && `${z.weight} kg`].filter(Boolean).join(', ')})</span>` : ''}`,
        sub: `${p.size && p.size !== 'Average' ? `${esc(p.size)} · ` : ''}${D.rationsFor(z.category)} ration${D.rationsFor(z.category) > 1 ? 's' : ''}/day${['Large', 'Huge', 'Massive'].includes(z.category) ? ' · ridable' : ''}`, raw: true, muted: true,
        title: z.mult !== 1 && z.height !== null ? `Dex ${z.base} m${z.weightBase !== null ? `, ${z.weightBase} kg` : ''} × ${z.mult} for ${p.size}` : '' };
    const info = [
      { l: 'Skills', title: 'A relevant skill gives +1', html: skills },
      { l: 'Held item', v: esc(p.heldItem || '–'), more: itemSummary(R.items.get(p.heldItem)).title || '' },
      ...(tera() ? [{ l: 'Tera Type', v: esc(p.teraType || '–'), title: p.teraUsed ? 'Terastallized this battle' : '' }] : []),
    ];
    const cpWarn = kind === 'friendship' && cp < 3;
    const alerts = [
      hp <= 0 && ['unsafe', 'Fainted'],
      ei.canRankUp && ['safe', 'Can Rank up'],
      evo.ready.length && ['safe', `Can evolve${evo.ready[0].into ? ` into ${evo.ready[0].into}` : ''}`],
      p.movesPending && ['warn', 'New moves to pick'],
      rank > (+t.level || 0) + 1 && ['unsafe', 'Won\'t obey: over Trainer Level + 1'],
      p.readyOn && p.readyOn > camp.today() && ['warn', `Can battle from ${D.shortDate(p.readyOn)}`],
    ].filter(Boolean);
    const expPct = ei.next ? Math.max(0, Math.min(100, (+p.exp || 0) / ei.next * 100)) : 100;
    return `<section class="scr pk-panel ${p.shiny ? 'shiny' : ''}" data-rec="pokemon:${esc(p.id)}">
      <div class="pk-head">${avatar({ species: p.species, gender: p.gender, label: name, bg: typeFill(p.types), cls: 'big' })}
        <div class="grow"><h2>${esc(name)} <span class="muted sub">${g}${esc(p.species && p.species !== name ? `${p.species} · ` : '')}Rank ${rank}</span></h2>
          <div class="small">${p.ability ? `<span title="${esc(R.abilities.get(p.ability)?.Description || '')}">${esc(p.ability)}</span>` : 'No ability set'}${p.nature ? ` <span class="sep">◆</span> <span title="${esc(nat && nat.up !== nat.down ? `▲ ${statName(nat.up)}, ▼ ${statName(nat.down)}` : 'No stat change')}">${esc(p.nature)}</span>` : ''}${p.shiny ? ` · ${pkIcon('bt-shiny', 14)} Shiny` : ''}</div></div>
        ${typeLoz(p.types || [], { big: true })}</div>
      ${alerts.length ? `<div class="row wrap tight">${alerts.map(([c, x]) => `<span class="badge ${c}">${esc(x)}</span>`).join('')}</div>` : ''}
      <div class="two-tiles">
        <div class="tile cp-tile" data-step="health" data-min="${C.pokemonDeathAt(p)}" data-max="${max}">
          <div class="lbl-row"><span class="lbl">Health · dies at ${C.pokemonDeathAt(p)}</span><strong>${hp} / ${max}</strong></div>
          <div class="cp-line"><button class="pm sm minus" ${dis(edit)} aria-label="1 damage">−</button>
            <span class="bar ${pct <= 50 ? 'low' : ''}"><span style="width:${pct}%"></span></span>
            <button class="pm sm plus" ${dis(edit && hp < max)} aria-label="Heal 1">+</button></div>
          ${(p.status || []).length ? `<div class="row wrap tight">${p.status.map(x => statusPill(x)).join('')}</div>` : ''}</div>
        <div class="tile cp-tile" data-step="companion.points" data-min="0" data-max="${cpMax}">
          <div class="lbl-row"><span class="lbl">${kind === 'friendship' ? 'Friendship' : kind === 'rage' ? 'Rage' : 'Fear'}</span><strong>${cp} / ${cpMax}</strong></div>
          <div class="cp-line"><button class="pm sm minus" ${dis(edit && cp > 0)} aria-label="${kind} −1">−</button>
            <div class="pips ${kind}" aria-label="${cp} of ${cpMax} Companion Points">${Array.from({ length: cpMax }, (_, i) => `<i class="${i < cp ? 'on' : ''}"></i>`).join('')}</div>
            <button class="pm sm plus" ${dis(edit && cp < cpMax)} aria-label="${kind} +1">+</button></div>
          ${cpWarn ? '<span class="badge warn">Friendship check to battle</span>' : ''}
          ${kind === 'friendship' ? `<button class="key cp-roll friend-check" ${t.stats?.CHA ? '' : 'disabled'} title="${t.stats?.CHA ? `${esc(t.stats.CHA)} + ${cp} vs d10 + ${9 - cp}` : 'The trainer needs a Charm die'} · trainer Charm + Friendship vs ${esc(name)}'s d10 Charm + (9 − Friendship); the trainer wins ties"><strong>${uiIcon('heart')} Friendship check</strong></button>` : ''}</div></div>
      ${moves.length ? `<div class="move-keys">${moves.map(m => { const mv = R.moves.get(m); const cat = mv?.Category || '';
        const atk = /physical/i.test(cat) ? dice.atk : /special/i.test(cat) ? dice.spa : '';
        const base = moveDamage(p, mv);
        const self = !atk && /^self$/i.test(mv?.['Target Type'] || '');
        return `<button class="key ${atk ? 'roll-btn' : self ? 'use-move' : 'open-pk'}" ${atk ? `data-roll="${atk}! + ${rank}" data-why="${esc(name)}: ${esc(m)}"` : self ? `data-why="${esc(name)}: ${esc(m)}"` : `data-id="${esc(p.id)}"`} title="${esc(mv?.['Desc. / Effects'] || m)}"><strong>${esc(m)}</strong><span class="sub">${mv ? `${typeLoz([mv.Type])} ${categoryIcon(cat)} ${esc([cat, base !== null ? `${base} dmg` : '', mv.PP ? `PP ${p.ppUsed?.[m] ? `${Math.max(0, (parseInt(mv.PP, 10) || 0) - p.ppUsed[m])}/` : ''}${mv.PP}` : ''].filter(Boolean).join(' · '))}` : 'Not in the moves list'}</span></button>`; }).join('')}</div>` : '<p class="small muted">No moves yet: open the sheet to add them.</p>'}
      <div><div class="lbl" style="margin-bottom:6px">Roll a stat · die + Rank</div>
        <div class="roll-keys pk-stats">${C.POKE_STATS.map(([k, l]) => `<button class="key roll-btn ${mark(k) === ' ▲' ? 'up' : mark(k) === ' ▼' ? 'down' : ''}" data-roll="${dice[k] ? `${dice[k]}! + ${rank}` : ''}" data-why="${esc(name)}: ${l}" ${dice[k] ? '' : 'disabled'}><span class="lbl">${l}${mark(k)}</span><strong>${dice[k] ? `${esc(dice[k])} + ${rank}` : '–'}</strong></button>`).join('')}
          <button class="key roll-btn" data-roll="d10!" data-why="${esc(name)}: Charm" title="Every Pokemon has a d10 Charm (no Rank added)"><span class="lbl">Charm</span><strong>d10</strong></button></div></div>
      ${(() => { const l = state.last[`pokemon:${p.id}`]; return `<div class="lcd" data-for="pokemon:${esc(p.id)}" aria-live="polite" ${l ? '' : 'hidden'}>${l ? `<span class="n">${esc(l.n)}</span><span>${esc(l.text)}</span>` : ''}</div>`; })()}
      <dl class="pk-facts${tera() ? ' tera' : ''}">${info.map(f => `<div${f.title ? ` title="${esc(f.title)}"` : ''}><dt class="lbl">${f.l}</dt><dd>${f.html ? f.html : f.more ? `<details class="held-more" ${state.heldOpen ? 'open' : ''}><summary><strong>${f.v}</strong></summary><span class="small">${esc(f.more)}</span></details>` : `<strong>${f.v}</strong>`}${f.sub ? `<span class="small${f.raw && !f.muted ? '' : ' muted'}">${f.raw ? f.sub : esc(f.sub)}</span>` : ''}</dd></div>`).join('')}</dl>
      <div class="two-tiles pk-lower">
        <div class="tile size-tile"${size.title ? ` title="${esc(size.title)}"` : ''}><div class="lbl">${size.l}</div><strong>${size.v}</strong><span class="small muted">${size.sub}</span></div>
        <div class="tile exp-tile"><div class="lbl-row"><span class="lbl">EXP${p.growth && p.growth !== 'Standard' ? ` · ${esc(p.growth)}` : ''}</span><strong>${+p.exp || 0}${ei.next !== null ? ` / ${ei.next}` : ''}</strong></div>
          <span class="bar ${ei.canRankUp ? 'full' : ''}"><span style="width:${expPct}%"></span></span>
          ${below ? '<div class="small muted exp-meta">Gains doubled (below Trainer Level)</div>' : ''}
          ${edit ? `<details class="exp-menu"><summary class="small">+ EXP</summary><div class="exp-btns"><button class="add-exp small" data-n="-0.5" aria-label="EXP −0.5" ${(+p.exp || 0) > 0 ? '' : 'disabled'}>−½</button>${[0.5, 1, 2].map(n => `<button class="add-exp small" data-n="${n}" aria-label="EXP +${n * (below ? 2 : 1)}">+${n * (below ? 2 : 1)}</button>`).join('')}</div></details>
          ${ei.canRankUp ? '<button class="primary rank-up">Rank up</button>' : ''}` : ''}</div></div>
      <div class="row wrap"><button class="primary open-pk icon-btn" data-id="${esc(p.id)}" aria-label="${edit ? 'Edit sheet' : 'Full sheet'}">${edit ? `${uiIcon('pencil')}<span class="btn-label">Edit sheet</span>` : 'Full sheet'}</button>
        ${edit ? `<button class="move-place icon-btn" aria-label="${p.place === 'box' ? 'To the team' : 'To the box'}">${pkIcon(p.place === 'box' ? 'tm-team' : 'tm-box')}<span class="btn-label">${p.place === 'box' ? 'To the team' : 'To the box'}</span></button>` : ''}</div>
    </section>`;
  }

  // input helpers: data-f is the field path, data-t the kind of value
  const dis = edit => (edit ? '' : 'disabled');
  const num = (f, v, edit, attrs = '') => `<input type="number" data-f="${f}" data-t="num" value="${esc(v ?? '')}" ${attrs} ${dis(edit)} inputmode="numeric">`;
  const txt = (f, v, edit, attrs = '') => `<input data-f="${f}" value="${esc(v ?? '')}" ${attrs} ${dis(edit)}>`;
  const sel = (f, v, options, edit, attrs = '') => `<select data-f="${f}" ${attrs} ${dis(edit)}>${options.map(o => {
    const [val, label] = Array.isArray(o) ? o : [o, o];
    return `<option value="${esc(val)}" ${String(v ?? '') === String(val) ? 'selected' : ''}>${esc(label)}</option>`;
  }).join('')}</select>`;
  const step = (f, v, edit, { min = null, max = null, label = '' } = {}) => `<span class="stepper" data-step="${f}" data-min="${min ?? ''}" data-max="${max ?? ''}">
    ${label ? `<span>${esc(label)}</span>` : ''}<button class="minus" ${dis(edit)} aria-label="${esc(label || f)} down">−</button><output>${esc(v ?? 0)}</output><button class="plus" ${dis(edit)} aria-label="${esc(label || f)} up">+</button></span>`;

  // ---------------------------------------------------------------- trainer sheet
  function sheetTab(t, edit) {
    const max = C.trainerMaxHealth(t), hp = t.health ?? max;
    const spent = C.pointsSpent(t.stats), level = +t.level || 0;
    const sp = C.skillPointsSpent(t), spAvail = C.skillPointsAvailable(level);
    const slots = C.archetypeSlots(level);
    const bonus = specBonus(t);
    const arch = [...(t.archetypes || [])];
    while (arch.length < slots) arch.push('');
    return `
<div class="sh-col">
    <section class="card">
      <h2>Trainer</h2>
      <div class="two">
        <label>Name ${txt('name', t.name, edit, 'maxlength="60"')}</label>
        <label>Trainer Level ${num('level', level, edit, 'min="0" max="10"')}</label>
      </div>
      ${arch.map((a, i) => {
        const found = R.archetypes.find(x => x.name === a);
        const chk = found ? C.checkArchetype(found.prereq, { ...t, _setting: setting }, pokemonOf(t.id).filter(p => p.place !== 'box')) : null;
        return `<label>Archetype ${i ? `(level ${i === 1 ? 4 : 8})` : ''} ${archSelect(`archetypes.${i}`, a, edit)}</label>
        ${found ? `<details class="arch"><summary>${esc(found.name)}${prereqBadge(chk)}</summary>
          ${found.prereq && found.prereq !== 'None' ? `<p class="small"><strong>Pre-reqs:</strong> ${esc(found.prereq)}${chk?.notes.length ? ` (${esc(chk.notes.join('; '))})` : ''}</p>` : ''}
          <p class="small"><strong>Overworld:</strong> ${md(found.row['Overworld Ability'] || '')}</p>
          <p class="small"><strong>Battle:</strong> ${md(found.row['Battle Ability'] || '')}</p></details>` : ''}`;
      }).join('')}
      <p class="muted small">Training Limit ${C.trainingLimit(level)} · ${slots} Archetype${slots > 1 ? 's' : ''} at this level · carries 6 Pokemon, the rest go to the box.</p>
    </section>
    <section class="card">
      <h2>Health</h2>
      <div class="row wrap health-row">
        ${healthBar(hp, max)}
        ${step('health', hp, edit, { max, label: 'Health' })}
        <span class="muted">of ${max}</span>
        <button class="set-full" data-f="health" data-v="${max}" ${dis(edit)}>Full</button>
      </div>
      <p class="small ${hp <= 0 ? 'neg' : 'muted'}">Max Health = 5 + Physique die max (${C.dieMax(t.stats?.PHY) || '?'}). ${hp <= C.trainerDeathAt(t) ? '<strong>Dead</strong>: at or below' : 'Dies at'} ${C.trainerDeathAt(t)} Health.</p>
      ${statusEditor(t, edit)}
    </section>
    <section class="card">
      <h2>Stats <span class="badge ${spent > C.POINT_BUY ? 'unsafe' : spent === C.POINT_BUY ? 'safe' : ''}">${spent}/${esc(C.POINT_BUY)} points</span></h2>
      <div class="stat-grid">${C.TRAINER_STATS.map(([k, name]) => `<label>${name}
        <span class="row">${sel(`stats.${k}`, t.stats?.[k] || '', [['', '–'], 'd4', 'd6', 'd8', 'd10', 'd12'], edit)}
        <button class="roll-btn" data-roll="${t.stats?.[k] ? `${esc(t.stats[k])}! + ${esc(level)}` : ''}" data-why="${esc(t.name)}: ${name}" ${t.stats?.[k] ? '' : 'disabled'} aria-label="Roll ${name}">${pkIcon('hdr-dice', 16)}</button></span></label>`).join('')}</div>
      <p class="muted small">15-point buy: d4 = 1, d6 = 2, d8 = 3, d10 = 4, d12 = 5. Stat rolls add your Trainer Level.</p>
    </section>
    <section class="card">
      <h2>Honour, Fame, ${tera() ? 'Tera Orb ' : ''}and Fatigue</h2>
      <div class="row wrap">${step('honour', +t.honour || 0, edit, { min: 0, label: 'Honour' })}
        <span class="muted small">Spend 1 to reroll one of your own dice (not an Advantage die).</span></div>
      ${fameEditor(t, edit)}
      ${tera() ? `<label class="check"><input type="checkbox" data-f="teraOrb" data-t="bool" ${t.teraOrb !== false ? 'checked' : ''} ${dis(edit)}> Tera Orb charged <span class="muted small">(recharges overnight)</span></label>` : ''}
      <div class="row wrap">${step('fatigue', +t.fatigue || 0, edit, { min: 0, label: 'Fatigue' })}
        <span class="muted small">Each level is −1 Training Limit (now ${D.effectiveTL(t)}). Using a night as a Day adds one; a full Night removes one.${D.exhausted(t) ? ' <strong class="neg">Exhausted</strong> until a Night.' : ''}</span></div>
      ${edit ? `<div class="row end"><button class="danger delete-trainer">Delete trainer…</button></div>` : ''}
    </section>
    </div>
    <div class="sh-col">
    <section class="card">
      <h2>Skills <span class="badge ${sp > spAvail ? 'unsafe' : ''}">${sp}/${spAvail} Skill Points</span></h2>
      ${specToggles(t)}
      <table class="skills"><thead><tr><th>Skill</th><th>Points</th><th>Roll</th></tr></thead><tbody>
      ${C.SKILLS.map(([name, stats]) => {
        const pts = +t.skills?.[name] || 0;
        const add = level + pts + bonus.points;
        return `<tr><td>${esc(name)}</td><td>${num(`skills.${name}`, pts || '', edit, `min="0" max="${C.SKILL_MAX}" class="pts"`)}</td>
          <td>${stats.map(s => t.stats?.[s] ? `<button class="roll-btn small" data-roll="${esc(t.stats[s])}! + ${add}" data-why="${esc(t.name)}: ${name} (${s})${esc(bonus.why)}">${s} ${esc(t.stats[s])}+${add}</button>` : `<span class="muted small">${s} ?</span>`).join(' ')}</td></tr>`;
      }).join('')}
      </tbody></table>
      <h3>Type Specialization</h3>
      ${(t.typeSpecs || []).map((s, i) => `<div class="row wrap">${sel(`typeSpecs.${i}.type`, s.type, [['', 'Pick a type'], ...C.TYPES], edit)}
        <label class="inline">Points ${num(`typeSpecs.${i}.points`, s.points, edit, `min="0" max="${C.SKILL_MAX}" class="pts"`)}</label>
        <button class="remove-spec" data-k="typeSpecs" data-i="${i}" ${dis(edit)}>Remove</button></div>`).join('')}
      <button class="add-spec" data-k="typeSpecs" ${dis(edit)}>Add a Type Specialization</button>
      <h3>Other Specialization</h3>
      ${(t.specs || []).map((s, i) => `<div class="row wrap">${txt(`specs.${i}.name`, s.name, edit, `maxlength="40" placeholder="${esc(s.free && C.FREE_SPEC_ARCHETYPES[s.from] ? C.FREE_SPEC_ARCHETYPES[s.from] : 'What it covers, e.g. Sailing')}" aria-label="Specialization"`)}
        <label class="inline">Points ${num(`specs.${i}.points`, s.points, edit, `min="0" max="${C.SKILL_MAX}" class="pts"`)}</label>
        ${s.free ? `<span class="badge safe" title="This point doesn't come out of the Skill Points">+${+s.free} free (${esc(s.from || 'Archetype')})</span>` : ''}
        <button class="remove-spec" data-k="specs" data-i="${i}" ${dis(edit)}>Remove</button></div>`).join('')}
      <button class="add-spec" data-k="specs" ${dis(edit)}>Add an Other Specialization</button>
      <p class="muted small">Skill Check = Stat Die + Trainer Level + Skill Points. 6 points at the start, 3 more each level, at most ${esc(C.SKILL_MAX)} in one skill. A specialization's points are added to a roll it relates to, on top of the skill's points: switch it on above the skills before rolling.</p>
    </section>
    </div>`;
  }

  /** A skill check: the stat die + Trainer Level + Skill Points (+ switched-on specializations). When the
   *  skill has two stats with dice, the player picks which. */
  function skillRoll(t, name) {
    const stats = (C.SKILLS.find(s => s[0] === name)?.[1] || []).filter(x => t.stats?.[x]);
    if (!stats.length) return;
    const bonus = specBonus(t), add = (+t.level || 0) + (+t.skills?.[name] || 0) + bonus.points;
    const go = x => rollNow(`${t.stats[x]}! + ${add}`, `${t.name}: ${name} (${x})${bonus.why}`, `trainers:${t.id}`);
    if (stats.length === 1) return go(stats[0]);
    const m = modal(`${name}: which stat?`, `<div class="roll-keys two">${stats.map(x => `<button class="key c pick-stat" data-x="${x}"><span class="lbl">${x}</span><strong>${esc(t.stats[x])} + ${add}</strong></button>`).join('')}</div>`);
    m.el.querySelectorAll('.pick-stat').forEach(k => k.onclick = () => { m.close(); go(k.dataset.x); });
  }

  /** The trainer's specializations, Type and Other, as [{ key, label, points }]. */
  function specList(t) {
    return [
      ...(t.typeSpecs || []).map((s, i) => ({ key: `typeSpecs.${i}`, label: s.type ? `${s.type} Spec.` : '', points: +s.points || 0 })),
      ...(t.specs || []).map((s, i) => ({ key: `specs.${i}`, label: (s.name || '').trim(), points: +s.points || 0 })),
    ].filter(s => s.label && s.points);
  }
  /** What the switched-on specializations add to skill rolls: { points, why }. Switches are kept per trainer while the page is open. */
  function specBonus(t) {
    const on = state.specsOn[t.id] || new Set();
    const list = specList(t).filter(s => on.has(s.key));
    return { points: list.reduce((n, s) => n + s.points, 0), why: list.length ? ` + ${list.map(s => `${s.label} ${s.points}`).join(', ')}` : '' };
  }
  function specToggles(t) {
    const list = specList(t);
    if (!list.length) return '';
    const on = state.specsOn[t.id] || new Set();
    return `<div class="spec-toggles row wrap"><span class="small muted">Add to skill rolls:</span>
      ${list.map(s => `<button class="chip small spec-on ${on.has(s.key) ? 'on' : ''}" data-key="${esc(s.key)}" aria-pressed="${on.has(s.key)}">${esc(s.label)} +${esc(s.points)}</button>`).join('')}</div>`;
  }

  /** A dropdown of the campaign's Archetypes, grouped by section. Keeps a value that isn't listed. */
  function archSelect(f, v, edit, attrs = '') {
    const groups = new Map();
    for (const a of R.archetypes) {
      if (!groups.has(a.section)) groups.set(a.section, new Set());
      groups.get(a.section).add(a.name);
    }
    const known = R.archetypes.some(a => a.name === v);
    const opt = n => `<option value="${esc(n)}" ${n === v ? 'selected' : ''}>${esc(n)}</option>`;
    return `<select ${f ? `data-f="${f}"` : ''} ${attrs} ${dis(edit)}>
      <option value="">${R.archetypes.length ? 'Pick an Archetype' : 'None (no rules data)'}</option>
      ${v && !known ? `<option value="${esc(v)}" selected>${esc(v)} (not in the list)</option>` : ''}
      ${[...groups].map(([sec, names]) => `<optgroup label="${esc(sec)}">${[...names].sort().map(opt).join('')}</optgroup>`).join('')}</select>`;
  }

  function prereqBadge(chk) {
    if (!chk) return '';
    if (chk.ok === true) return ' <span class="badge safe">Requirements met</span>';
    if (chk.ok === false) return ' <span class="badge unsafe">Requirements not met</span>';
    return ' <span class="badge warn">Check by hand</span>';
  }

  /** Status conditions as removable chips, plus a dropdown to add one. `max` caps how many (trainers: 3). */
  function statusEditor(rec, edit) {
    const list = rec.status || [];
    const left = C.STATUSES.filter(s => !list.includes(s));
    return `<div class="status-row row wrap">${list.map((s, i) => `<span class="badge status">${esc(s)}${edit ? ` <button class="icon remove-status" data-i="${i}" aria-label="Remove ${esc(s)}">×</button>` : ''}</span>`).join('') || '<span class="muted small">No status conditions</span>'}
      ${edit && left.length ? `<select class="add-status" aria-label="Add a status condition"><option value="">Add a condition…</option>${left.map(s => `<option>${esc(s)}</option>`).join('')}</select>` : ''}
      </div>`;
  }

  function fameEditor(t, edit) {
    const badges = (t.badges || []).length;
    return `<div class="fame">${C.FAME_TRACKS.map(([k, label]) => {
      const v = +t.fame?.[k] || 0, ft = C.fameTier(v);
      return `<div class="row wrap fame-row"><label class="inline">${label} Fame ${num(`fame.${k}`, v, edit, 'min="0" max="100" class="pts"')}</label>
        <span class="badge">Tier ${esc(ft.tier)}: ${esc(ft.title)}</span>
</div>`;
    }).join('')}${edit ? `<div class="fame-btns"><button class="key c gain-fame-open"><strong>Gain Fame</strong><span class="sub">GM's die + ${badges} badge${badges === 1 ? '' : 's'}</span></button>
      <button class="key c fame-check-open"><strong>Fame Check</strong><span class="sub">1d10 + Tier</span></button></div>` : ''}</div>`;
  }

  /** The Pokemon's adjusted size: dex height × its size roll (🏠 Rules/03), and the category that gives. */
  function sizeLine(p) {
    const z = D.sizeDetails(p, R.dex.get(p.species));
    const rations = D.rationsFor(z.category);
    const tail = `<strong>${esc(z.category)}</strong> (${rations} ration${rations > 1 ? 's' : ''} a day${['Large', 'Huge', 'Massive'].includes(z.category) ? ', ridable' : ''})`;
    const weight = z.weight === null ? '' : ` · <strong>Weight</strong> ${z.mult === 1 ? `${z.weight} kg` : `${esc(z.weight)} kg <span class="muted">(${esc(z.weightBase)} kg × ${esc(z.mult)})</span>`}`;
    let how;
    if (z.height !== null) {
      const hw = `<strong>Height</strong> ${z.mult === 1 ? `${z.height} m` : `${esc(z.height)} m <span class="muted">(${esc(z.base)} m × ${esc(z.mult)}, ${esc(p.size)})</span>`}${weight}`;
      how = `${hw}<br>Size: ${z.set ? `${esc(z.dexClass)} by height; set on this sheet as ${tail}.` : `${tail}.`}`;
    } else if (z.fromCategory) {
      how = `Dex size ${esc(z.dexClass)}${z.set ? `; set on this sheet as ${tail}` : ` → ${tail}`}.${p.size && p.size !== 'Average' ? ` ⚠️ The Pokedex gives a category, not a height, so the ${esc(p.size)} roll can't change it: set the category below if it should.` : ''}`;
    } else {
      how = z.set ? `Set on this sheet as ${tail}.` : `The dex has no size for this species, so it counts as ${tail}. Set the category below.`;
    }
    if (z.height === null) how = `<strong>Height</strong> –${weight || ' · <strong>Weight</strong> –'} <span class="muted">(this dex doesn't list ${weight ? 'height' : 'height or weight'})</span><br>${how}`;
    return `<p class="small size-line">${how}</p>`;
  }

  function newPokemonForm(t) {
    const team = pokemonOf(t.id).filter(p => p.place !== 'box');
    const m = modal('Add a Pokemon', `<form class="form new-pk">
      <label>Species <input name="species" list="dl-species" placeholder="Type a species…" required autocomplete="off" maxlength="60"></label>
      <p class="slot-msg small"></p>
      <div class="two"><label>Nickname <input name="nickname" maxlength="40"></label>
        <label>Rank ${'<input name="rank" type="number" min="1" max="10" value="1" inputmode="numeric">'}</label></div>
      <label>How it joined <select name="how">
        <option value="roleplay">Caught through roleplay (2 Friendship)</option>
        <option value="starter">Starter (5 Friendship)</option>
        <option value="unfriendly">Aggressive or unfriendly catch (0 Friendship)</option>
        <option value="other">Other (set Companion Points by hand)</option></select></label>
      <label>Goes to <select name="place"><option value="team" ${team.length < 6 ? 'selected' : ''}>Team</option><option value="box" ${team.length >= 6 ? 'selected' : ''}>Box</option></select></label>
      <label class="check"><input type="checkbox" name="roll" checked> Roll shiny, size, nature, ability, gender, random skill${tera() ? ' and Tera Type' : ''} (Rules/04). The rolls go to the roll log.</label>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Add</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    f.species.addEventListener('change', () => {
      const name = matchName(R.dex, f.species.value);
      f.querySelector('.slot-msg').textContent = R.dex.size && !name ? `${f.species.value} isn't in this campaign's dex. You can still add it and fill in the sheet by hand.` : '';
      if (name) f.species.value = name;
    });
    f.onsubmit = async e => {
      e.preventDefault();
      const species = matchName(R.dex, f.species.value) || f.species.value.trim();
      const info = C.speciesInfo(R.dex.get(species)) || { types: [], base: {}, abilities: [], hidden: '', speciesSkill: '', growth: 'Standard' };
      const rank = C.clampRank(+f.rank.value || 1);
      const p = {
        id: newId(), owner: t.owner, trainerId: t.id, place: f.place.value, order: Date.now(), at: Date.now(),
        species, nickname: f.nickname.value.trim(), rank, exp: C.GROWTH[info.growth][rank - 1], growth: info.growth,
        types: info.types, base: info.base, nature: '', vitamins: [], ability: info.abilities[0] || '',
        moves: ['', '', '', ''], gender: '', shiny: false, size: 'Average', speciesSkill: info.speciesSkill,
        randomSkill: '', teraType: tera() ? info.types[0] || '' : '', heldItem: '', status: [], teraUsed: false, notes: '',
        companion: { kind: 'friendship', points: C.STARTING_FRIENDSHIP[f.how.value] ?? 0 },
      };
      if (f.roll.checked) {
        const rolled = [];
        const d = (sides, what, meta) => { const r = roll(`d${sides}`); rolled.push({ sides, result: r, meta }); return r.total; };
        const out = C.rollNewPokemon(info, d, { tera: tera() });
        const { eggMoves, ...fields } = out.fields;
        Object.assign(p, fields);
        if (eggMoves) p.notes = `Egg moves: ${eggMoves} to pick.`;
        for (const r of C.genRollEntries(rolled, `New ${species}`)) await camp.addRoll(r);
        toast(out.log.join(' · '));
      }
      p.health = C.pokemonMaxHealth(p);
      await camp.put('pokemon', p, `Added ${p.nickname || species} to ${t.name}`);
      const dex = t.dex || { seen: [], caught: [] };
      if (!dex.caught?.includes(species) && R.dex.has(species)) {
        await camp.put('trainers', { ...t, dex: { seen: dex.seen || [], caught: [...(dex.caught || []), species] } }, `Caught ${species}`);
      }
      m.close();
      state.openPk = p.id; draw();
    };
  }

  // ---------------------------------------------------------------- an hour of rest (Rules/06)
  /** Rest for an hour: each creature regains 1 Health (a fainted one only every 2 hours), removes one
   *  status condition (never Asleep, Burned, Frozen, Paralyzed or Poisoned, 🏠 Rules/13) and regains all spent PP of one move. */
  function restDialog(t) {
    const team = pokemonOf(t.id).filter(p => p.place !== 'box');
    const tmax = C.trainerMaxHealth(t), thp = t.health ?? tmax;
    const ppMax = name => parseInt(R.moves.get(name)?.PP, 10) || 0;
    const spent = p => Object.entries(p.ppUsed || {}).filter(([, n]) => +n > 0).sort((a, b) => b[1] - a[1]);
    const statusSel = (key, list) => {   // rest can't remove D.REST_KEEPS conditions; one other can be removed
      const left = list.filter(s => !D.REST_KEEPS.includes(s));
      const ends = list.filter(s => D.REST_KEEPS.includes(s));
      return `${ends.length ? `<span class="small muted" title="Cured by an item, move, ability, fainting or a Pokemon Center (Rules/13)">${esc(ends.join(', '))} stay${ends.length > 1 ? '' : 's'}: rest can't cure ${ends.length > 1 ? 'them' : 'it'}.</span>` : ''}
        ${left.length ? `<label class="small">Remove <select name="st-${key}"><option value="">Nothing</option>${left.map((s, i) => `<option ${i === 0 ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></label>` : ''}
        ${!list.length ? '<span class="small muted">No conditions</span>' : ''}`;
    };
    const hpLine = (hp, max) => { const to = Math.min(max, hp <= 0 ? hp : hp + 1); return `<span class="small">Health ${hp} → <strong>${to}</strong> / ${max}${hp <= 0 ? ' <span class="muted">(fainted: 1 Health per 2 hours)</span>' : ''}</span>`; };
    const rows = team.map(p => {
      const max = C.pokemonMaxHealth(p), hp = p.health ?? max, sp = spent(p);
      return `<div class="rest-row"><div class="rest-who">${avatar({ species: p.species, gender: p.gender, label: p.nickname || p.species, bg: typeFill(p.types), cls: 'sm' })}<strong>${esc(p.nickname || p.species)}</strong></div>
        ${hpLine(hp, max)}${statusSel(p.id, p.status || [])}
        ${sp.length ? `<label class="small">Restore PP <select name="pp-${esc(p.id)}">${sp.map(([m, n], i) => `<option value="${esc(m)}" ${i === 0 ? 'selected' : ''}>${esc(m)} (PP ${Math.max(0, ppMax(m) - n)}/${ppMax(m) || '?'})</option>`).join('')}</select></label>` : '<span class="small muted">No PP spent</span>'}</div>`;
    }).join('');
    const m = modal(`${t.name}: rest an hour`, `<form class="form rest-form">
      <p class="muted small">Each regains 1 Health, loses one status condition and gets one move's PP back. ${rulesLink('Health and Resting', 'How resting works')}</p>
      <div class="rest-row"><div class="rest-who"><strong>${esc(t.name)}</strong></div>${hpLine(thp, tmax)}${statusSel('trainer', t.status || [])}</div>
      ${rows || '<p class="muted small">No Pokemon on the team.</p>'}
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Rest</button></div></form>`);
    m.el.querySelector('.modal').classList.add('wide');
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    const restOne = (rec, max, key) => {
      const hp = rec.health ?? max;
      const pick = f.elements[`st-${key}`]?.value || '';
      return { health: Math.min(max, hp <= 0 ? hp : hp + 1), status: (rec.status || []).filter(s => s !== pick || D.REST_KEEPS.includes(s)) };
    };
    f.onsubmit = async ev => {
      ev.preventDefault();
      const done = [];
      const tr = camp.get('trainers', t.id);
      await camp.put('trainers', { ...tr, ...restOne(tr, tmax, 'trainer') }, `${t.name}: rested an hour`);
      for (const p0 of team) {
        const p = camp.get('pokemon', p0.id), upd = { ...p, ...restOne(p, C.pokemonMaxHealth(p), p.id) };
        const mv = f.elements[`pp-${p.id}`]?.value;
        if (mv) { upd.ppUsed = { ...(p.ppUsed || {}) }; delete upd.ppUsed[mv]; done.push(`${p.nickname || p.species}: ${mv}`); }
        await camp.put('pokemon', upd, `${p.nickname || p.species}: rested an hour`);
      }
      m.close();
      toast(`${t.name} and the team rest for an hour.${done.length ? ` PP restored: ${done.join(', ')}.` : ''}`);
    };
  }

  // ---------------------------------------------------------------- Pokemon sheet (modal)
  function drawPkSheet() {
    const p = state.openPk && camp.get('pokemon', state.openPk);
    if (!p) { state.pkSheet?.close(); state.pkSheet = null; state.openPk = null; return; }
    if (!state.pkSheet) {
      state.pkSheet = modal(p.nickname || p.species || 'Pokemon', '<div class="sheet-body"></div>', {
        onClose: () => { state.pkSheet = null; state.openPk = null; },
      });
      state.pkSheet.el.querySelector('.modal').classList.add('wide', 'pk-modal');
      bindEditing(state.pkSheet.el);
    }
    const el = state.pkSheet.el;
    const a = document.activeElement;
    if (a && el.contains(a) && a.matches('input, textarea, select')) { pending = true; return; }
    el.querySelector('header h2').textContent = p.nickname || p.species || 'Pokemon';
    el.querySelector('.sheet-body').innerHTML = pkSheet(p);
  }

  function pkSheet(p) {
    const edit = canEdit(p);
    const t = camp.get('trainers', p.trainerId) || {};
    const dice = C.pokemonDice(p), max = C.pokemonMaxHealth(p), hp = p.health ?? max, ei = C.expInfo(p);
    const info = C.speciesInfo(R.dex.get(p.species));
    const nat = C.NATURES[p.nature];
    const abil = R.abilities.get(p.ability);
    const held = R.items.get(p.heldItem);
    const cpMax = C.COMPANION[p.companion?.kind || 'friendship'];
    const below = (+p.rank || 1) < (+t.level || 0);
    const vit = p.vitamins || [];
    return `<div data-rec="pokemon:${esc(p.id)}">
    <section class="card">
      <div class="two">
        <label>Species ${txt('species', p.species, edit, `list="dl-species" maxlength="60" data-species="1" ${edit ? 'placeholder="Type a species…"' : ''}`)}</label>
        <label>Nickname ${txt('nickname', p.nickname, edit, 'maxlength="40"')}</label>
      </div>
      <p class="small">${typeLoz(p.types || [])}
        ${info?.evolution && info.evolution !== '-' ? ` · Evolves: ${esc(info.evolution)}` : ''}
        ${info?.catchDie ? ` · Catch Die ${esc(info.catchDie)}` : ''}</p>
      <div class="three">
        <label>Gender ${sel('gender', p.gender, ['', 'Female', 'Male', 'Genderless'], edit)}</label>
        <label>Size ${sel('size', p.size, C.SIZES.map(s => s[1]), edit)}</label>
        <label class="check"><input type="checkbox" data-f="shiny" data-t="bool" ${p.shiny ? 'checked' : ''} ${dis(edit)}> Shiny</label>
      </div>
      ${sizeLine(p)}
      <label>Size category <span class="muted small">(rations and riding)</span> ${sel('sizeClass', p.sizeClass || '', [['', `From the dex${p.size && p.size !== 'Average' ? ` and its size (${p.size})` : ''}: ${D.sizeClassOf({ size: p.size }, R.dex.get(p.species))}`], ...D.SIZE_CLASSES], edit)}</label>
      <div class="two">
        <label>Nature ${sel('nature', p.nature, [['', '–'], ...Object.entries(C.NATURES).map(([n, v]) => [n, `${n} (+${statName(v.up)}, −${statName(v.down)})`])], edit)}</label>
        ${tera() ? `<label>Tera Type ${sel('teraType', p.teraType, ['', ...C.TYPES], edit)}</label>` : ''}
      </div>
      <div class="two">
        <label>Ability ${txt('ability', p.ability, edit, `list="dl-pk-abil" maxlength="60"`)}</label>
        <label>Held item ${txt('heldItem', p.heldItem, edit, 'list="dl-items" maxlength="60"')}</label>
      </div>
      <datalist id="dl-pk-abil">${(info?.abilities || []).map(a => `<option value="${esc(a)}">`).join('')}${[...R.abilities.keys()].map(a => `<option value="${esc(a)}">`).join('')}</datalist>
      ${abil ? `<p class="small"><strong>${esc(p.ability)}:</strong> ${md(abil.Description || '')}</p>` : ''}
      ${held ? `<p class="small"><strong>${esc(p.heldItem)}:</strong> ${md(held.Effect || held.Description || '')}</p>` : ''}
      <div class="two">
        <label>Species skill ${txt('speciesSkill', p.speciesSkill, edit, 'maxlength="40"')}</label>
        <label>Random skill ${sel('randomSkill', p.randomSkill, ['', ...[...C.RANDOM_SKILLS].sort()], edit)}</label>
      </div>
      <p class="muted small">A skill the Pokemon has adds +1 to its own roll, or to its trainer's roll when it helps.</p>
    </section>

    <section class="card">
      <h2>Health and condition</h2>
      <div class="row wrap health-row">${healthBar(hp, max)}${step('health', hp, edit, { max, label: 'Health' })}<span class="muted">of ${max}</span>
        <button class="set-full" data-f="health" data-v="${max}" ${dis(edit)}>Full</button></div>
      <p class="small ${hp <= 0 ? 'neg' : 'muted'}">Max Health = 5 + HP die (${C.dieMax(dice.hp) || '?'}) + Rank (${+p.rank || 1}).
        ${hp <= 0 ? '<strong>Fainted.</strong> ' : ''}${hp <= C.pokemonDeathAt(p) ? '<strong>Dead</strong>: at or below' : 'Dies at'} ${C.pokemonDeathAt(p)} Health.</p>
      ${statusEditor(p, edit)}
      <div class="row wrap">
        <label class="inline">Companion Points ${sel('companion.kind', p.companion?.kind || 'friendship', [['friendship', 'Friendship'], ['rage', 'Rage'], ['fear', 'Fear']], edit)}</label>
        ${step('companion.points', +p.companion?.points || 0, edit, { min: 0, max: cpMax, label: `0–${cpMax}` })}
      </div>
      ${p.companion?.kind !== 'rage' && p.companion?.kind !== 'fear' && (+p.companion?.points || 0) < 3 ? '<p class="small warn-text">Under 3 Friendship: a Friendship check is needed to use it in battle.</p>' : ''}
      ${tera() ? `<label class="check"><input type="checkbox" data-f="teraUsed" data-t="bool" ${p.teraUsed ? 'checked' : ''} ${dis(edit)}> Terastallized this battle <span class="muted small">(once per battle)</span></label>` : ''}
    </section>

    <section class="card">
      <h2>Stats</h2>
      <table class="stats"><thead><tr><th>Stat</th><th>Species</th><th>Vitamins</th><th>Die</th><th></th></tr></thead><tbody>
      ${C.POKE_STATS.map(([k, name]) => {
        const v = vit.filter(x => x === k).length;
        const mark = nat && nat.up !== nat.down ? (nat.up === k ? ' <span class="badge safe">+</span>' : nat.down === k ? ' <span class="badge unsafe">−</span>' : '') : '';
        return `<tr><td>${name}${mark}</td><td>${sel(`base.${k}`, p.base?.[k] || '', [['', '–'], ...C.DICE.map(n => `d${n}`)], edit)}</td>
          <td>${step(`vit.${k}`, v, edit && (vit.length < C.VITAMIN_MAX || v > 0), { min: 0 })}</td>
          <td><strong>${esc(dice[k] || '–')}</strong></td>
          <td>${dice[k] ? `<button class="roll-btn small" data-roll="${esc(dice[k])}!" data-why="${esc(p.nickname || p.species)}: ${name}" aria-label="Roll ${name}">${pkIcon('hdr-dice', 14)}</button>` : ''}</td></tr>`;
      }).join('')}</tbody></table>
      <p class="muted small">Die = species die, one size up and one down for the Nature, one size up per Vitamin (${vit.length}/${esc(C.VITAMIN_MAX)} used, up to d20). Every Pokemon has a d10 Charm for Friendship checks.</p>
    </section>

    <section class="card">
      <h2>Moves</h2>
      ${[0, 1, 2, 3].map(i => moveRow(p, i, dice, edit)).join('')}
      <p class="muted small">Damage = Base Damage + STAB (+1 for its own type${tera() ? ', or its Tera Type once Terastallized, +1 more if both match' : ''}) + half Rank (${Math.floor((+p.rank || 1) / 2)}). Then a crit adds the Base Damage again, each weakness +1 and each resistance −1 (at least 1).</p>
    </section>

    <section class="card">
      <h2>Notes</h2>
      <textarea data-f="notes" rows="3" ${dis(edit)}>${esc(p.notes || '')}</textarea>
    </section>

    <section class="card">
      <h2>Rank and EXP</h2>
      <div class="three">
        <label>Rank ${num('rank', p.rank || 1, edit, 'min="1" max="10"')}</label>
        <label>EXP ${num('exp', p.exp || 0, edit, 'min="0" step="0.5"')}</label>
        <label>Growth ${sel('growth', p.growth || 'Standard', Object.keys(C.GROWTH), edit)}</label>
      </div>
      <p class="small">${ei.next === null ? 'Rank 10 is the highest Rank.' : `${p.exp || 0} of ${ei.next} EXP for Rank ${(+p.rank || 1) + 1}.`}
        ${ei.canRankUp ? '<strong>It can Rank up.</strong>' : ''}
        ${(+p.rank || 1) > (+t.level || 0) + 1 ? ' <span class="neg">More than 1 above its trainer\'s level: it stops obeying.</span>' : ''}</p>
      ${evoLine(p)}
      ${p.movesPending ? `<p class="small note warn-note">Ranked up to ${+p.rank || 1}: it may replace any of its moves with moves from its new Rank. ${edit ? '<button class="small moves-done">Moves picked</button>' : ''}</p>` : ''}
      ${careLine(p)}
      ${edit ? `<div class="row wrap">
        <span class="muted small">Add EXP${below ? ' (doubled: Rank below Trainer Level)' : ''}:</span>
        ${[0.5, 1, 2, 4].map(n => `<button class="add-exp small" data-n="${n}">+${n * (below ? 2 : 1)}</button>`).join('')}
        ${ei.canRankUp ? '<button class="primary rank-up">Rank up</button>' : ''}</div>` : ''}
      <p class="muted small">Ranking up: you may swap moves for ones from the new Rank. Evolving costs no Companion Points, and a Pokemon must Rank up between evolutions. To evolve, change the species above.</p>
    </section>
      ${edit ? `<div class="row wrap end pk-actions">
        <button class="move-place">${p.place === 'box' ? 'Move to the team' : 'Send to the box'}</button>
        ${camp.isOwner ? `<label class="inline">Trainer ${sel('trainerId', p.trainerId, trainers().map(x => [x.id, x.name]), true, 'data-owner-move="1"')}</label>` : ''}
        <button class="danger release-pk">Release…</button></div>` : ''}
    </div>`;
  }

  const statName = k => (C.POKE_STATS.find(s => s[0] === k) || [k, k])[1];

  function evoLine(p) {
    const st = D.evolutionStatus(p, R.dex.get(p.species));
    if (!st.options.length) return '';
    if (st.blocked) return `<p class="small muted">Evolution: ${esc(st.blocked)}</p>`;
    if (!st.ready.length) {
      const next = Math.min(...st.options.map(o => o.rank).filter(n => n !== null));
      return Number.isFinite(next) ? `<p class="small muted">Can evolve from Rank ${next}.</p>` : '';
    }
    return `<p class="small"><strong class="ok-text">Can evolve</strong>: ${st.ready.map(o => `${esc(o.into || 'its next form')}${o.needs ? ` (needs ${esc(o.needs)})` : ''}`).join('; ')}. To evolve, change the species above.</p>`;
  }
  function careLine(p) {
    const last = D.lastCare(p);
    if (!last) return '';
    const until = D.friendshipUntil(p), today = C.gameDate(camp);
    return `<p class="small muted">Last Care Day ${esc(D.shortDate(last))}${today && today <= until ? `: can gain Friendship until ${esc(D.shortDate(until))}` : ''}. Next Care Day from ${esc(D.shortDate(D.addDays(last, 7)))}.</p>`;
  }

  /** A held item's effect, cut to its first sentence for the card; the whole text goes in the tooltip. */
  function itemSummary(row) {
    if (!row) return {};
    const effect = String(row.Effect || row.Description || '').replace(/[*_`]/g, '').trim();
    const full = [row.Trigger, effect].filter(x => x && String(x).trim()).join(': ');
    if (!full) return {};
    // up to two sentences, about two lines of the wide box
    let short = full.match(/^(?:.*?[.!?](?=\s|$)){1,2}/)?.[0] || full;
    if (short.length > 200) short = full.match(/^.*?[.!?](?=\s|$)/)?.[0] || short;
    if (short.length > 200) short = `${short.slice(0, 198).replace(/\s+\S*$/, '')}…`;
    return { sub: short, title: full };
  }

  /** A move's damage before crits and weaknesses: Base Damage + STAB (+1 more if the Tera Type matches too) + half Rank. */
  function moveDamage(p, mv) {
    const base = +mv?.['Base Damage'];
    if (!Number.isFinite(base) || base <= 0) return null;
    const types = p.types || [];
    const teraNow = tera() && p.teraUsed && p.teraType;
    const stab = types.includes(mv.Type) || (teraNow && p.teraType === mv.Type);
    const both = teraNow && types.includes(mv.Type) && p.teraType === mv.Type;
    // held items that add damage (the Expert Belt depends on the target, so it shows only in battle)
    const item = heldItemDamage(p, moveInfo(mv.Move, mv)).reduce((n, [, x]) => n + x, 0);
    return base + (stab ? 1 : 0) + (both ? 1 : 0) + Math.floor((+p.rank || 1) / 2) + item;
  }

  function moveRow(p, i, dice, edit) {
    const name = p.moves?.[i] || '';
    const mv = R.moves.get(name);
    let info = '';
    if (mv) {
      const cat = mv.Category || '';
      const types = p.types || [];
      const teraNow = tera() && p.teraUsed && p.teraType;
      const stab = types.includes(mv.Type) || (teraNow && p.teraType === mv.Type);
      const both = teraNow && types.includes(mv.Type) && p.teraType === mv.Type;
      const base = +mv['Base Damage'];
      const dmg = Number.isFinite(base) && base > 0 ? base + (stab ? 1 : 0) + (both ? 1 : 0) + Math.floor((+p.rank || 1) / 2) : null;
      const atk = /physical/i.test(cat) ? dice.atk : /special/i.test(cat) ? dice.spa : dice.hp;
      info = `<p class="small move-info">${typeLoz([mv.Type])} ${categoryIcon(cat)} ${esc(cat)} · ${esc(mv.Range || '')} · PP ${esc(mv.PP || '–')}${mv.Priority && mv.Priority !== 'No' ? ` · Priority ${esc(mv.Priority)}` : ''}
        ${dmg !== null ? ` · <strong>${dmg} damage</strong>${stab ? ' (STAB)' : ''}` : ''}
        ${atk ? ` <button class="roll-btn small" data-roll="${atk}!" data-why="${esc(p.nickname || p.species)}: ${esc(name)}">Roll ${esc(atk)}</button>` : ''}</p>
        <details><summary class="small">Effect</summary><p class="small">${md(mv['Desc. / Effects'] || '')}</p></details>`;
    } else if (name && R.moves.size) {
      info = '<p class="small warn-text">Not in the moves list.</p>';
    }
    return `<div class="move">${txt(`moves.${i}`, name, edit, `list="dl-moves" maxlength="60" placeholder="Move ${i + 1}" aria-label="Move ${i + 1}"`)}${info}</div>`;
  }

  // ---------------------------------------------------------------- bag (feature 2)
  function bagTab(t, edit) {
    const holder = state.holder === 'stash' ? 'stash' : t.id;
    const all = ledger();
    const h = C.holdings(all, holder);
    const reversed = C.reversedIds(all);
    const mine = C.liveLedger(all).filter(e => e.holder === holder).reverse();
    const canWrite = holder === 'stash' || edit;
    const others = [...trainers().filter(x => x.id !== holder).map(x => [x.id, x.name]), ...(holder === 'stash' ? [] : [['stash', 'Party stash']])];
    const items = [...h.items].filter(([, q]) => q !== 0).map(([name, qty]) => ({ name, qty, row: R.items.get(name) }));
    const catOf = it => bagCategory(it.name, it.row);
    const cats = BAG_CATS.filter(c => items.some(it => catOf(it) === c));
    const chips = items.length >= BAG_CHIPS_AT;   // a short bag is already grouped by its headings
    if (state.bagCat && (!chips || !cats.includes(state.bagCat))) state.bagCat = '';
    const shown = items.filter(it => !state.bagCat || catOf(it) === state.bagCat).sort((a, b) => catOf(a).localeCompare(catOf(b)) || String(a.name ?? '').localeCompare(String(b.name ?? '')));
    const stash = C.holdings(all, 'stash');
    return `<div class="bag-grid">
    <section class="scr bag-main">
      <div class="bag-top">
        <div class="lcd money-lcd"><div><div class="lbl">${holder === 'stash' ? 'Party stash' : 'Money'}</div><span class="n">P${h.money.toLocaleString()}</span></div></div>
        <div class="bag-cats">
          <button class="key holder ${holder !== 'stash' ? 'on' : ''}" data-h="">${esc(t.name)}'s bag</button><button class="key holder ${holder === 'stash' ? 'on' : ''}" data-h="stash">Party stash</button>
          ${chips ? `<span class="bag-sep"></span>
          <button class="key bag-cat ${!state.bagCat ? 'on' : ''}" data-c="">All · ${items.length}</button>${cats.map(c => `<button class="key bag-cat ${state.bagCat === c ? 'on' : ''}" data-c="${esc(c)}">${esc(c)} · ${items.filter(it => catOf(it) === c).length}</button>`).join('')}` : ''}</div>
      </div>
      ${shown.length ? `<div class="bag-groups">${(state.bagCat ? [state.bagCat] : cats).map(c => `<div class="bag-group"><div class="lbl">${esc(c)}</div><div class="item-grid">${shown.filter(it => catOf(it) === c).map(it => {
        const text = it.row ? String(it.row.Effect || it.row.Description || '') : '';
        const price = C.itemPrice(it.row);
        return `<div class="item-card"><span class="qty g ${BAG_TINT[c] || 'tint-gear'} ${it.qty < 0 ? 'neg' : ''}">×${esc(it.qty)}</span>
          <span class="grow"><strong>${esc(it.name)}</strong><span class="item-what" title="${esc(text)}">${esc(text.replace(/[*_`]/g, '').slice(0, 140) || (it.row ? '' : 'Not in the item list'))}${price ? ` · P${price.toLocaleString()}` : ''}</span></span>
          ${canWrite && it.qty > 0 ? itemAction(c, it.name, holder) : ''}</div>`;
      }).join('')}</div></div>`).join('')}</div>` : `<p class="muted">${items.length ? 'Nothing of that kind.' : 'Nothing here yet.'}</p>`}
      <span class="spacer-v"></span>
      <div class="bag-foot">${holder === 'stash' ? `${esc(t.name)}'s own bag is the other tab.` : `Party stash: P${stash.money.toLocaleString()} and ${stash.items.size} kind${stash.items.size === 1 ? '' : 's'} of item, shared by everyone in the party.`} ${tradesWaiting(t)}</div>
    </section>
    <div class="bag-side">
    ${canWrite ? ledgerPanel(t, holder, h, others) : ''}
    <section class="scr bag-history"><div class="lbl">History</div>
      ${mine.length ? `<ul class="plain ledger">${mine.slice(0, 200).map((e, i, list) => { const sign = e.money ? e.money : e.qty;
        const day = e.gameDate || '', head = i === 0 || (list[i - 1].gameDate || '') !== day;
        return `${head ? `<li class="ledger-day">${esc(day ? D.shortDate(day) : 'Undated')}</li>` : ''}<li class="${reversed.has(e.id) ? 'struck' : ''}"><strong class="amt ${sign < 0 ? 'neg' : 'pos'}">${e.money ? `${e.money < 0 ? '−' : '+'}P${Math.abs(e.money).toLocaleString()}` : `${e.qty < 0 ? '−' : '+'}${Math.abs(e.qty)}`}</strong>
        <span class="grow">${esc(C.describeEntry(e))}${e.note ? ` · ${esc(e.note)}` : ''}<span class="when">${esc(String(e.by || '').split('@')[0])}</span></span>
        ${!e.reverses && !e.trade && e.reason !== 'rollup' && !reversed.has(e.id) && (camp.isOwner || e.by === me) ? `<button class="link undo-entry small" data-id="${esc(e.id)}">Undo</button>` : ''}
        ${e.trade ? '<a class="small" href="#trades">Trade</a>' : ''}${reversed.has(e.id) ? '<span class="small muted">Undone</span>' : ''}</li>`; }).join('')}</ul>` : '<p class="muted small">No entries yet.</p>'}
</section>
    </div></div>`;
  }

  /** The button that fits an item: Use, Throw, Sell or Hold, or none. */
  function itemAction(cat, name, holder) {
    const act = cat in ITEM_ACTION ? ITEM_ACTION[cat] : 'Use';
    if (!act || (act === 'Hold' && holder === 'stash')) return '';
    if (act === 'Sell') return `<button class="key sell-item" data-item="${esc(name)}" aria-label="Sell ${esc(name)}">Sell</button>`;
    if (act === 'Hold') return `<button class="key hold-item" data-item="${esc(name)}" aria-label="Give ${esc(name)} to a Pokemon to hold">Hold</button>`;
    return `<button class="key quick-item" data-item="${esc(name)}" data-q="-1" data-r="used" aria-label="${act} one ${esc(name)}">${act}</button>`;
  }

  function ledgerPanel(t, holder, h, others) {
    const trade = holder !== 'stash' ? '<button type="button" class="key start-trade">Trade with someone…</button>' : '';
    if (!state.lgOpen) return `<section class="scr ledger-panel closed"><button class="primary wide-btn open-ledger">+ Add, spend or give…</button>${trade}</section>`;
    const mode = LEDGER_MODES[state.lgMode] ? state.lgMode : 'gain';
    const stashTo = holder === 'stash' ? `${t.name}'s bag` : 'the party stash';
    return `<section class="scr ledger-panel"><div class="lbl-row"><span class="lbl">Add to the ledger</span><button type="button" class="link small close-ledger">Done</button></div>
      <form class="form ledger-form" data-mode="${mode}">
        <div class="seg">${Object.entries(LEDGER_MODES).map(([k, [label]]) => `<button type="button" class="key lg-mode ${k === mode ? 'on' : ''}" data-m="${k}" aria-pressed="${k === mode}">${holder === 'stash' && k === 'stash' ? 'Take' : label}</button>`).join('')}</div>
        <div class="two-in"><input name="item" list="dl-bag-items" maxlength="60" placeholder="Item, or money like P500" aria-label="Item or money" autocomplete="off"><input name="qty" type="number" min="1" step="1" value="1" inputmode="numeric" aria-label="How many"></div>
        <div class="lg-to" ${mode === 'give' ? '' : 'hidden'}><select name="to" aria-label="Give to">${others.filter(([id]) => id !== 'stash').map(([id, n]) => `<option value="${esc(id)}">To ${esc(n)}</option>`).join('') || '<option value="">No one else to give to</option>'}</select></div>
        <p class="small muted lg-stash" ${mode === 'stash' ? '' : 'hidden'}>Moves it to ${esc(stashTo)}.</p>
        <div class="two-in lg-why"><select name="reason" aria-label="Reason">${LEDGER_MODES[mode][1].map(r => `<option>${r}</option>`).join('')}</select><input name="gameDate" type="date" value="${esc(C.gameDate(camp))}" aria-label="In-game date"></div>
        <input name="note" maxlength="120" placeholder="Details, e.g. on Wildplain grassland" aria-label="Details">
        <p class="small price-hint muted"></p>
        <button class="primary wide-btn">Add</button>
        ${trade}
      </form>
      <datalist id="dl-bag-items">${[...h.items.keys()].map(n => `<option value="${esc(n)}">`).join('')}${[...R.items.keys()].filter(n => !h.items.has(n)).map(n => `<option value="${esc(n)}">`).join('')}</datalist></section>`;
  }

  /** A short category for an item in the Bag, from its section in the item list (or its name). */
  function bagCategory(name, row) {
    const sec = String(row?._section || ''), n = name.toLowerCase();
    if (D.isTrainerFood(name) || D.isFoodItem(name)) return 'Food';
    if (/^tm\b|^tr\b/.test(n) || /TM \/ TR/.test(sec)) return 'TMs';
    if (/Poke Balls/i.test(sec) || / ball$/.test(n)) return 'Poke Balls';
    if (/Medicine/i.test(sec) || /potion|revive|antidote|heal|elixir|ether/.test(n)) return 'Medicine';
    if (/Berries/i.test(sec) || /berry$/.test(n)) return 'Berries';
    if (/Held/i.test(sec)) return 'Held items';
    if (/Evolution/i.test(sec) || /stone$/.test(n)) return 'Evolution';
    if (/Mints|Supplements|Candies/i.test(sec)) return 'Boosts';
    if (/Gear|Phones|Devices/i.test(sec)) return 'Gear';
    if (/Valuables/i.test(sec)) return 'Valuables';
    return 'Other';
  }

  function tradesWaiting(t) {
    const open = camp.all('trades').filter(x => x.status === 'offered' && (x.a?.trainerId === t.id || x.b?.trainerId === t.id));
    return open.length ? `<a href="#trades">${open.length} open trade${open.length > 1 ? 's' : ''}</a>.` : '<a href="#trades">All trades</a>.';
  }

  async function addLedger(entry) {
    const e = { id: newId(), at: Date.now(), by: me, gameDate: C.gameDate(camp), item: '', qty: 0, money: 0, note: '', ...entry };
    await camp.put('ledger', e);
    return e;
  }

  /** Sell a Valuable: the item goes and its price comes in, as one ledger entry. The price starts at the list price. */
  function sellDialog(t, holder, item) {
    const have = C.holdings(ledger(), holder).items.get(item) || 0;
    if (have <= 0) return;
    const each = C.itemPrice(R.items.get(item)) || 0;
    const m = modal(`Sell ${item}`, `<form class="form sell-form">
      <div class="two-in"><label>How many <input name="n" type="number" min="1" max="${have}" step="1" value="1" inputmode="numeric"></label>
        <label>Price each <input name="each" type="number" min="0" step="1" value="${each || ''}" inputmode="numeric" placeholder="P"></label></div>
      ${each ? `<p class="small muted">Listed at P${each.toLocaleString()}${/\d\s*[-–]\s*\d|\+/.test(String(R.items.get(item)?.Cost ?? '')) ? ` (the list gives ${esc(R.items.get(item).Cost)})` : ''}.</p>` : ''}
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Sell</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    f.onsubmit = async ev => {
      ev.preventDefault();
      const n = Math.min(have, Math.max(1, Math.trunc(+f.n.value || 1))), price = Math.max(0, Math.trunc(+f.each.value || 0));
      const e = await addLedger({ holder, item, qty: -n, money: price * n, reason: 'sold' });
      m.close();
      toast(`Sold: ${C.describeEntry(e)}`);
    };
  }

  /** Give a held item to one of the trainer's Pokemon. What it held before goes back in the bag. */
  function holdDialog(t, item) {
    const pks = pokemonOf(t.id).sort((a, b) => (a.place === 'box') - (b.place === 'box'));
    if (!pks.length) { toast(`${t.name} has no Pokemon to hold it.`, { error: true }); return; }
    const nameOf = p => p.nickname || p.species || 'Pokemon';
    const m = modal(`Hold ${item}`, `<form class="form hold-form"><p class="small muted">Which Pokemon holds it?</p>
      <div class="hold-picks">${pks.map((p, i) => `<label class="hold-pick"><input type="radio" name="pk" value="${esc(p.id)}" ${i === 0 ? 'checked' : ''}>
        ${avatar({ species: p.species, gender: p.gender, label: nameOf(p), bg: typeFill(p.types), cls: 'sm' })}
        <span class="grow"><strong>${esc(nameOf(p))}</strong><span class="small muted">${p.heldItem ? `Holds ${esc(p.heldItem)}: it goes back in the bag` : 'Holds nothing'}${p.place === 'box' ? ' · in the Box' : ''}</span></span></label>`).join('')}</div>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Hold it</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    f.onsubmit = async ev => {
      ev.preventDefault();
      const p = camp.get('pokemon', f.pk.value);
      if (!p) return;
      const before = p.heldItem || '';
      await addLedger({ holder: t.id, item, qty: -1, reason: 'other', note: `held by ${nameOf(p)}` });
      if (before) await addLedger({ holder: t.id, item: before, qty: 1, reason: 'other', note: `taken from ${nameOf(p)}` });
      await camp.put('pokemon', { ...p, heldItem: item }, `${nameOf(p)} holds ${item}`);
      m.close();
      toast(`${nameOf(p)} holds ${item}.${before ? ` ${before} is back in the bag.` : ''}`);
    };
  }

  // ---------------------------------------------------------------- progress (feature 20)
  /** The town whose gym is of this type, from the region notes (a gym's type may list several, e.g. "Fairy / Water"). */
  function gymOf(ty) {
    const t = ty.toLowerCase();
    return camp.all('locations').find(l => String(l.services?.gym?.type || '').split(/[\/,&]| and /i).some(x => x.trim().toLowerCase() === t));
  }
  /** A badge slot's name, first found of: the badge's name, its gym's name, its gym's type. A badge
   *  already won uses what was saved with it, then the region notes' gym of that type. A gym with no
   *  name of its own is "<town> Gym". */
  function badgeLabel(ty, b) {
    const g = gymOf(ty);
    if (b?.name || g?.services.gym.badge) return b?.name || g.services.gym.badge;
    const saved = b?.gym ? String(b.gym).replace(/\s*\([A-Za-z]+\)\s*$/, '').trim() : '';
    const town = saved || (g && (g.services.gym.name || g.name));
    return town ? (/\bgym\b/i.test(town) ? town : `${town} Gym`) : ty;
  }
  /** One badge slot per type: lit when the trainer has a badge of that type. Tapping one adds it (with
   *  today's in-game date and the gym of that type) or removes it. Each slot is named after its badge or gym (badgeLabel). */
  function badgeCase(t, edit) {
    const have = new Map();
    for (const b of t.badges || []) { const ty = C.badgeType(b); if (ty && !have.has(ty)) have.set(ty, b); }
    const won = C.TYPES.filter(ty => have.has(ty));
    return `<div class="badge-case">${C.TYPES.map(ty => {
      const b = have.get(ty);
      const label = badgeLabel(ty, b);
      const what = label === ty ? `${ty} badge` : /\bbadge$/i.test(label) ? `${label} (${ty})` : `${label} badge (${ty})`;
      const tip = b ? `${what}${b.date ? `, ${D.shortDate(b.date)}` : ''}` : `${what}: not yet`;
      return `<button class="gym-badge ${b ? 'on' : ''}" data-type="${ty}" title="${esc(tip)}" aria-label="${esc(tip)}" aria-pressed="${!!b}" ${edit ? '' : 'disabled'}>${badgeSvg(ty, !!b, { label: tip })}<span class="badge-name">${esc(label)}</span></button>`;
    }).join('')}</div>
    ${won.length ? `<p class="small prog-dates">${won.map(ty => `${esc(badgeLabel(ty, have.get(ty)))} <span class="muted">${esc(have.get(ty).date ? D.shortDate(have.get(ty).date) : '')}</span>`).join(' · ')}</p>` : ''}
`;
  }

  /** The campaign's contest halls, each with its ribbon's name (the hall's name, for now). */
  function contestHalls() {
    return camp.all('locations').filter(l => l.services?.contestHall).sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? ''))).map(l => {
      const h = String(l.services.contestHall).trim();
      return { id: l.id, town: l.name, name: h.toLowerCase().includes(l.name.toLowerCase()) ? h : `${l.name} ${h}` };
    });
  }
  /** Asks which category a new ribbon is: resolves a RIBBON_KINDS name, '' for none, or null if closed. */
  function pickRibbonCategory(hall) {
    return new Promise(resolve => {
      let done = false;
      const m = modal(`${hall} ribbon`, `<p class="small">Which contest category was it?</p>
        <div class="ribbon-pick">${RIBBON_KINDS.map(k => `<button class="pick-cat" data-k="${k}">${ribbonSvg(k, true, { size: .8 })}<span>${k}</span></button>`).join('')}
          <button class="pick-cat" data-k="">${ribbonSvg('', true, { size: .8, colour: '#8a6a2a' })}<span>No category</span></button></div>`,
      { onClose: () => { if (!done) resolve(null); } });
      m.el.querySelectorAll('.pick-cat').forEach(b => b.onclick = () => { done = true; m.close(); resolve(b.dataset.k); });
    });
  }
  /** The ribbon a trainer has from a hall, if any (by its id, or by name for older ribbons). */
  const ribbonFrom = (t, h) => (t.ribbons || []).find(r => r.hallId === h.id || r.name === h.name || (r.hall || '').includes(h.town));

  /** One ribbon per contest hall, lit once won (tap to add or remove, dated today in game), and the
   *  Grand Festival rosette, which lights up for entry at five ribbons. */
  function ribbonCase(t, edit) {
    const ribbons = t.ribbons || [], n = C.RIBBONS_FOR_FESTIVAL, halls = contestHalls();
    const colours = ['#8a6a2a', '#5b4a8c', '#2f7d3a', '#2563b8', '#b0302a', '#c2410c', '#3d3530'];
    const matched = new Set();
    const slots = halls.map((h, i) => {
      const r = ribbonFrom(t, h);
      if (r) matched.add(r);
      const tip = r ? `${h.name}${r.category ? ` (${r.category})` : ''}${r.date ? `, ${D.shortDate(r.date)}` : ''}` : `${h.name}: not yet`;
      return `<span class="ribbon-slot"><button class="ribbon hall-ribbon ${r ? 'on' : ''}" data-hall="${esc(h.id)}" title="${esc(tip)}" aria-label="${esc(tip)}" aria-pressed="${!!r}" ${edit ? '' : 'disabled'}>${ribbonSvg(r?.category || '', !!r, { colour: colours[i % colours.length], label: tip })}<span class="ribbon-tip">${esc(h.town)}${r?.date ? ` · ${esc(D.shortDate(r.date))}` : ''}</span></button></span>`;
    }).join('');
    const others = ribbons.filter(r => !matched.has(r));
    const ready = ribbons.length >= n, won = !!t.grandFestival;
    const tip = won ? 'Grand Festival: won' : ready ? 'Grand Festival: can enter' : `Grand Festival: needs ${n} ribbons`;
    return `<div class="ribbon-case">${slots || '<span class="muted small">No contest halls in this region yet. Add one to a town on the Region screen.</span>'}
      <span class="ribbon-slot"><button class="ribbon festival ${won ? 'on' : ready ? 'ready' : ''}" title="${esc(tip)}" aria-label="${esc(tip)}${edit && (ready || won) ? ' (tap to mark won or not)' : ''}" aria-pressed="${won}" ${edit && (ready || won) ? '' : 'disabled'}>${ribbonSvg('Grand Festival', won, { label: tip })}<span class="ribbon-tip">Grand Festival</span></button></span></div>
      ${others.length ? `<p class="small">Other ribbons: ${others.map(r => `${r.category ? ribbonSvg(r.category, true, { size: .5 }) : ''}${esc(r.name || 'Ribbon')}${r.date ? ` <span class="muted">${esc(D.shortDate(r.date))}</span>` : ''}${edit ? ` <button class="icon remove-ribbon" data-i="${ribbons.indexOf(r)}" aria-label="Remove ${esc(r.name || 'ribbon')}">×</button>` : ''}`).join(' · ')}</p>` : ''}
`;
  }

  function progressTab(t, edit) {
    const ribbons = t.ribbons || [];
    const team = pokemonOf(t.id).filter(p => p.place !== 'box');
    const badges = (t.badges || []).length;
    const mineA = (t.archetypes || []).filter(Boolean);
    const checks = R.archetypes.filter(a => a.section !== 'Community Archetypes' && !mineA.includes(a.name))
      .map(a => ({ a, c: C.checkArchetype(a.prereq, { ...t, _setting: setting }, team) }));
    const reach = [...checks.filter(x => x.c.ok === true), ...checks.filter(x => x.c.ok === null), ...checks.filter(x => x.c.ok === false)];
    const archCard = ({ a, c }) => `<div class="arch-card"><div class="lbl-row"><strong>${esc(a.name)}</strong><span class="small ${c.ok === true ? 'ok-text' : c.ok === false ? 'warn-text' : 'muted'}">${c.ok === true ? '✓ open' : c.ok === false ? 'Not yet' : 'Check by hand'}</span></div>
      <div class="small muted">${esc(!a.prereq || a.prereq === 'None' ? 'No requirement' : a.prereq)}${c.notes.length ? ` · ${esc(c.notes.join('; '))}` : ''}</div></div>`;
    return `<div class="prog-grid">
    <section class="scr prog-badges"><div class="lbl-row"><span class="lbl">Gym badges</span><span class="lbl">${badges} earned</span></div>
      ${badgeCase(t, edit)}
</section>

    <section class="scr prog-ribbons"><div class="lbl-row"><span class="lbl">Contest Ribbons</span><span class="lbl">${Math.min(ribbons.length, C.RIBBONS_FOR_FESTIVAL)} of ${esc(C.RIBBONS_FOR_FESTIVAL)} for the Grand Festival</span></div>
      ${ribbonCase(t, edit)}
      ${t.grandFestival ? '<p class="small"><strong>Won the Grand Festival.</strong></p>' : ribbons.length >= C.RIBBONS_FOR_FESTIVAL ? '<p class="small"><strong>Can enter the Grand Festival.</strong></p>' : ''}</section>

    <section class="scr prog-fame"><div class="lbl-row"><span class="lbl">Fame and Honour</span>${rulesLink('Fame Track', '?', 'info-tip')}</div>
      ${C.FAME_TRACKS.map(([k, label]) => { const v = +t.fame?.[k] || 0, ft = C.fameTier(v);
        return `<div class="fame-track"><div class="lbl-row"><strong>${label}</strong><span class="small"><strong class="g fame-n">${v}</strong> · Tier ${esc(ft.tier)}, ${esc(ft.title)}</span></div>
          <span class="fame-bar"><span style="width:${Math.max(0, Math.min(100, v))}%"></span></span>
</div>`; }).join('')}
      <span class="spacer-v"></span>
      ${edit ? `<div class="fame-btns"><button class="key c gain-fame-open"><strong>Gain Fame</strong><span class="sub">GM's die + ${badges} badge${badges === 1 ? '' : 's'}</span></button>
        <button class="key c fame-check-open"><strong>Fame Check</strong><span class="sub">1d10 + Tier</span></button></div>` : ''}
      <div class="honour-line"><span class="lbl">Honour</span><strong class="g honour-n">${+t.honour || 0}</strong>
      ${rulesLink('Honour', '?', 'info-tip')}<span class="spacer"></span>
      ${edit ? `<span class="stepper honour-keys" data-step="honour" data-min="0" data-max=""><button class="key c minus small">− Spend 1</button><button class="key c plus small">+ Gain 1</button></span>` : ''}</div></section>



    <section class="scr prog-stickers"><div class="lbl-row"><span class="lbl">Stickers ${rulesLink('Social Media Stickers', '?', 'info-tip')}</span><span class="lbl">${(t.stickers || []).length} earned</span></div>
      ${edit && !state.stkOpen ? `<button class="key stk-open">+ Add sticker</button>` : ''}
      ${edit && state.stkOpen ? `<form class="add-prog sticker-form stk-form" data-k="stickers">
        <label class="stk-f"><span class="lbl">Ace</span><input name="name" placeholder="Pokemon" list="dl-species" maxlength="60" required autocomplete="off"></label>
        <label class="stk-f"><span class="lbl">Trainer</span><input name="from" placeholder="Who you beat" maxlength="60"></label>
        <label class="stk-f"><span class="lbl">Date</span><input name="date" type="date" value="${esc(C.gameDate(camp))}"></label>
        <button type="button" class="stk-cancel">Cancel</button><button class="primary stk-add">Add sticker</button></form>` : ''}
      ${stickerTable(t, edit)}</section>

    <section class="scr prog-arch"><div class="lbl">Archetypes</div>
      ${mineA.length ? mineA.map(n => `<div class="arch-card current"><div class="lbl">Current</div><strong>${esc(n)}</strong></div>`).join('') : '<div class="arch-card current"><div class="lbl">Current</div><strong>None yet</strong></div>'}
      ${R.archetypes.length ? `<div class="lbl" style="margin-top:4px">Within reach</div>
        <div class="arch-list">${reach.slice(0, 5).map(archCard).join('')}</div>
        ${reach.length > 5 ? `<details><summary class="small">All ${reach.length} others</summary><div class="arch-list">${reach.slice(5).map(archCard).join('')}</div></details>` : ''}
        <p class="muted small">⚠️ "Rank N" in an archetype's pre-reqs is read as Trainer Level N.</p>` : '<p class="muted small">Load the rules data to check archetypes.</p>'}</section>
    </div>`;
  }

  // ---------------------------------------------------------------- Fame (Rules/02)
  const fameLabel = k => C.FAME_TRACKS.find(x => x[0] === k)?.[1] || k;
  const trackKeys = (t, name, sub) => `<div class="seg three">${C.FAME_TRACKS.map(([k, label], i) => `<label class="key c seg-opt"><input type="radio" name="${name}" value="${k}" ${i ? '' : 'checked'}>
    <strong>${label}</strong><span class="sub">${esc(sub(k))}</span></label>`).join('')}</div>`;

  /** Gain Fame: the GM picks a die for the moment, the trainer rolls it + their badges onto one track. */
  function gainFame(t) {
    const badges = (t.badges || []).length;
    const m = modal('Gain Fame', `<form class="form fame-form">
      <div class="lbl">Track</div>
      ${trackKeys(t, 'track', k => { const v = +t.fame?.[k] || 0; return `${v} · Tier ${C.fameTier(v).tier}`; })}
      <div class="lbl">The GM's die <span class="muted">· bigger for a bigger moment</span></div>
      <div class="seg">${['d2', 'd3', 'd4', 'd6'].map(d => `<label class="key c seg-opt"><input type="radio" name="die" value="${d}" ${d === 'd4' ? 'checked' : ''}><strong>${d}</strong></label>`).join('')}</div>
      <div class="lcd fame-preview" aria-live="polite"></div>
      <details class="sk-fold fame-set"><summary class="small">Set a track by hand</summary>
        <div class="row"><input name="setv" type="number" min="0" max="100" step="1" inputmode="numeric" aria-label="Set the track to" class="pts">
          <button type="button" class="key set-fame">Set it</button><span class="small muted">0 to 100</span></div></details>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Roll</button></div></form>`);
    const f = m.el.querySelector('form');
    const show = () => {
      const k = f.track.value, d = f.die.value, v = +t.fame?.[k] || 0, sides = +d.slice(1);
      const lo = Math.min(100, v + 1 + badges), hi = Math.min(100, v + sides + badges);
      f.querySelector('.fame-preview').innerHTML = `<span class="n">${esc(d)} + ${badges}</span><span>${esc(fameLabel(k))} Fame ${v} → ${lo === hi ? lo : `${lo} to ${hi}`}<br><span class="muted-lcd">+1 per Gym badge, up to 100</span></span>`;
    };
    // the "set by hand" box starts at the track's value, and follows the track picked, but not
    // its own change event: that fires as you leave the box to press Set it, and would undo what you typed
    const fillSet = () => { f.setv.value = +t.fame?.[f.track.value] || 0; };
    show(); fillSet();
    f.addEventListener('change', e => { if (e.target.name === 'setv') return; show(); if (e.target.name === 'track') fillSet(); });
    m.el.querySelector('.cancel').onclick = m.close;
    m.el.querySelector('.set-fame').onclick = async () => {
      const k = f.track.value, v = Math.max(0, Math.min(100, Math.trunc(+f.setv.value || 0)));
      m.close();
      t.fame = { ...(t.fame || {}), [k]: v };
      await save('trainers', t, `${fameLabel(k)} Fame set to ${v}`);
      toast(`${fameLabel(k)} Fame is now ${v}.`);
    };
    f.onsubmit = async ev => {
      ev.preventDefault();
      const k = f.track.value, expr = `${f.die.value} + ${badges}`;
      const r = roll(expr);
      m.close();
      await camp.addRoll({ expr, result: r, why: `${t.name}: ${fameLabel(k)} Fame` });
      t.fame = { ...(t.fame || {}), [k]: Math.min(100, (+t.fame?.[k] || 0) + r.total) };
      await save('trainers', t, `${fameLabel(k)} Fame +${r.total}`);
      toast(`${formatResult(r)}: ${fameLabel(k)} Fame is now ${t.fame[k]}.`);
    };
  }

  /** Fame Check: 1d10 + the track's Tier, when the GM calls for one. The pop-up stays open to roll again. */
  function fameCheck(t) {
    const m = modal('Fame Check', `<form class="form fame-form">
      <div class="lbl">Track</div>
      ${trackKeys(t, 'track', k => { const ft = C.fameTier(+t.fame?.[k] || 0); return `Tier ${ft.tier} · ${ft.title}`; })}
      <div class="lcd fame-preview" aria-live="polite"></div>
      <div class="row end"><button type="button" class="cancel">Close</button><button class="primary">Roll</button></div></form>`);
    const f = m.el.querySelector('form'), out = f.querySelector('.fame-preview');
    const show = () => { const tier = C.fameTier(+t.fame?.[f.track.value] || 0).tier; out.innerHTML = `<span class="n">1d10 + ${tier}</span><span>${esc(fameLabel(f.track.value))} Fame Check<br><span class="muted-lcd">The GM sets the target</span></span>`; };
    show();
    f.addEventListener('change', show);
    m.el.querySelector('.cancel').onclick = m.close;
    f.onsubmit = async ev => {
      ev.preventDefault();
      const k = f.track.value, tier = C.fameTier(+t.fame?.[k] || 0).tier, expr = `1d10 + ${tier}`;
      const r = roll(expr);
      await camp.addRoll({ expr, result: r, why: `${t.name}: ${fameLabel(k)} Fame Check` });
      out.innerHTML = `<span class="n">${esc(r.total)}</span><span>${esc(fameLabel(k))} Fame Check<br><span class="muted-lcd">${esc(formatResult(r))}</span></span>`;
    };
  }

  /** Stickers as a small scrolling table: a tiny sprite of the ace, who was beaten, and when. */
  function stickerTable(t, edit) {
    const items = t.stickers || [];
    if (!items.length) return '<p class="muted small">None yet.</p>';
    const rows = items.map((x, i) => [x, i]).reverse().map(([x, i]) => `<tr>
      <td>${avatar({ species: x.name, label: x.name, bg: typeFill(C.speciesInfo(R.dex.get(x.name))?.types || []), cls: 'sticker-sprite' })}</td>
      <td><strong>${esc(x.name)}</strong></td><td class="muted">${esc(x.from || '–')}</td><td class="muted">${esc(x.date ? D.shortDate(x.date) : '')}</td>
      ${edit ? `<td><button class="icon remove-prog" data-k="stickers" data-i="${i}" aria-label="Remove the ${esc(x.name)} sticker">×</button></td>` : ''}</tr>`).join('');
    return `<div class="sticker-wrap"><table class="sticker-table small"><thead><tr><th><span class="sr-only">Sprite</span></th><th>Ace</th><th>Beaten</th><th>Date</th>${edit ? '<th><span class="sr-only">Remove</span></th>' : ''}</tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  // ---------------------------------------------------------------- Pokedex
  /** A trainer's Pokedex: what they've caught (or own) and seen (caught counts as seen). */
  function dexSets(t) {
    const mine = camp.all('pokemon').filter(p => p.trainerId === t.id);
    const caught = new Set([...(t.dex?.caught || []), ...mine.map(p => p.species)]);
    return { mine, caught, seen: new Set([...(t.dex?.seen || []), ...caught]) };
  }

  function dexTab(t, edit) {
    const { mine, caught, seen } = dexSets(t);
    const no = name => { const r = R.dex.get(name); const v = String(r?.['Pokedex #'] ?? r?.['Pokedex Number'] ?? '').trim(); return v && v !== '-' ? v : ''; };
    const num = n => { const x = parseInt(n, 10); return Number.isFinite(x) ? x : 99999; };
    let names = [...R.dex.keys()];
    for (const n of seen) if (!R.dex.has(n)) names.push(n);
    names = [...new Set(names)].sort((a, b) => num(no(a)) - num(no(b)) || a.localeCompare(b));
    const stateOf = n => caught.has(n) ? 'caught' : seen.has(n) ? 'seen' : 'unknown';
    const f = state.dexF;
    // Seen lists everything seen, caught too
    const list = names.filter(n => f === 'all' || (f === 'seen' ? stateOf(n) !== 'unknown' : stateOf(n) === f));
    if (!state.dexSel || !names.includes(state.dexSel)) state.dexSel = [...caught][0] || [...seen][0] || null;
    const tile = n => { const st = stateOf(n), info = C.speciesInfo(R.dex.get(n)), known = st !== 'unknown';
      return `<button class="dex-tile dex-pick ${st} ${n === state.dexSel ? 'sel' : ''}" data-s="${esc(n)}" ${known ? `data-name="${esc(n.toLowerCase())}"` : ''} aria-label="${known ? esc(n) : `Number ${esc(no(n) || '?')}, not seen yet`}">
        <span class="dex-no">${esc(no(n) || '—')}</span>
        ${known ? `${avatar({ species: n, label: n, bg: typeFill(info?.types || []), cls: 'dex-mono g' })}<span class="dex-name">${esc(n.replace(/\s*\(Regional\b[^)]*\)/i, ''))}</span><span class="dex-state">${st === 'caught' ? 'Caught' : 'Seen'}</span>` : ''}</button>`; };
    return `<div class="dex-grid">
    <section class="scr dex-main">
      <div class="dex-bar"><button class="chip dex-filter ${f === 'all' ? 'on' : ''}" data-f="all">All · ${names.length}</button>
        <button class="chip dex-filter ${f === 'caught' ? 'on' : ''}" data-f="caught">Caught · ${esc(caught.size)}</button>
        <button class="chip dex-filter ${f === 'seen' ? 'on' : ''}" data-f="seen">Seen · ${seen.size}</button>
        <span class="spacer"></span><input class="dex-search" type="search" placeholder="Search, or name one to mark" aria-label="Search the Pokedex, or name a species to mark seen" ${edit ? 'list="dl-species"' : ''} autocomplete="off"></div>
      <div class="dex-found small" hidden></div>
      ${list.length ? `<div class="dex-tiles">${list.map(tile).join('')}</div>` : `<p class="muted">${R.dex.size ? 'None yet.' : 'Load the rules data on the Campaigns screen to see the whole Pokedex.'}</p>`}
    </section>
    ${dexPanel(t, edit, state.dexSel, { stateOf, no, mine })}
    </div>`;
  }

  function dexPanel(t, edit, name, { stateOf, no, mine }) {
    if (!name) return `<section class="scr dex-panel"><p class="muted">Pick a Pokemon, or mark one seen.</p></section>`;
    const st = stateOf(name), known = st !== 'unknown';
    const row = R.dex.get(name), info = C.speciesInfo(row);
    const g = k => String(row?.[k] ?? '').trim();
    const title = g('Title') || g('The ??? Pokémon');
    const ownedHere = mine.filter(p => p.species === name);
    // Gender stays on one line: in the facts row it takes the width it needs and the others share the rest
    const cell = (l, v) => `<div class="tile${l === 'Gender' ? ' one-line' : ''}"><div class="lbl">${l}</div><strong>${esc(v || '–')}</strong></div>`;
    // Extra dex fields, each left off when the dex has nothing for it.
    const has = v => v && v !== '-';
    const unit = (v, u) => /^\d+(\.\d+)?$/.test(v) ? `${v} ${u}` : v;
    const gender = (() => { const v = g('Gender') || g('Gender Ratio'), n = v.match(/\d+(\.\d+)?/g);
      return n?.length === 2 ? `${n[0]}% ♂ · ${n[1]}% ♀` : v; })();
    const facts = [['Height', unit(g('Height'), 'm')], ['Weight', unit(g('Weight'), 'kg')], ['Gender', gender],
      ['Movement', g('Movement')], ['Leveling rate', g('Leveling Rate')], ['Egg cycle', g('Egg Cycle')]].filter(([, v]) => has(v));
    const entry = g('Pokedex'), eggs = g('Egg Group(s)');
    return `<section class="scr dex-panel">
      <div class="dex-hero lcd">${known ? avatar({ species: name, label: name, bg: typeFill(info?.types || []), cls: 'dex-mono big g' }) : `<span class="dex-mono big g" style="background:var(--key-edge)">?</span>`}
        <div><div class="small">No. ${esc(no(name) || '?')}${known && title ? ` · ${esc(title)}` : ''} · ${{ caught: 'caught', seen: 'seen', unknown: 'not seen yet' }[st]}</div>
          <h2>${known ? esc(name) : '???'}</h2>${known ? typeLoz(info?.types || []) : ''}</div></div>
      ${known && info ? `${has(entry) ? `<div class="tile"><div class="lbl">Pokedex entry</div><div class="small">${esc(entry)}</div></div>` : ''}
      <div class="three-tiles">${cell('Catch die', info.catchDie)}${cell('Species skill', info.speciesSkill)}${cell('Rarity', info.rarity)}</div>
      ${facts.length ? `<div class="dex-facts">${facts.map(([l, v]) => cell(l, v)).join('')}</div>` : ''}
      ${has(eggs) ? `<div class="tile"><div class="lbl">Egg groups</div><div class="small">${esc(eggs)}</div></div>` : ''}
      <div class="tile"><div class="lbl">Stat dice</div><div class="dex-dice">${C.POKE_STATS.map(([k]) => `<span><span class="lbl">${esc(SHORT[k])}</span><strong>${esc(info.base[k] || '–')}</strong></span>`).join('')}</div></div>
      <div class="tile"><div class="lbl">Abilities</div><div class="small">${esc([g('Ability 1'), g('Ability 2')].filter(x => x && x !== '-').join(' · ') || '–')}${info.hidden && info.hidden !== '-' ? ` · hidden: ${esc(info.hidden)}` : ''}</div></div>
      <div class="tile"><div class="lbl">Evolves</div><div class="small">${esc(info.evolution && info.evolution !== '-' ? info.evolution : 'Does not evolve')}</div></div>
      ${g('Environment') || g('"Home" Region') ? `<div class="tile"><div class="lbl">Found in</div><div class="small">${esc(g('Environment') || g('"Home" Region'))}</div></div>` : ''}`
      : known ? '<p class="muted small">This species is not in the campaign\'s dex.</p>' : '<p class="muted small">Not seen yet. Mark it seen when the party meets one.</p>'}
      <span class="spacer-v"></span>
      ${ownedHere.length ? `<div class="small">${esc(t.name)}'s: ${ownedHere.map(p => `${esc(p.nickname || p.species)} (Rank ${+p.rank || 1})`).join(', ')}</div>` : ''}
      ${edit ? `<div class="row wrap">${st === 'unknown' ? `<button class="key dex-mark" data-k="seen" data-s="${esc(name)}">Mark seen</button>` : ''}
        ${st !== 'caught' ? `<button class="key dex-mark" data-k="caught" data-s="${esc(name)}">Mark caught</button>` : ''}
        ${st === 'caught' && !ownedHere.length ? `<button class="key remove-dex" data-k="caught" data-s="${esc(name)}">Not caught</button>` : ''}
        ${st !== 'unknown' && !ownedHere.length ? `<button class="key remove-dex" data-k="seen" data-s="${esc(name)}">Not seen</button>` : ''}</div>` : ''}
    </section>`;
  }

  // ---------------------------------------------------------------- new trainer
  function newTrainerForm() {
    const members = camp.record.members || [me];
    const m = modal('New trainer', `<form class="form new-trainer-form">
      <label>Name <input name="name" required maxlength="60"></label>
      ${camp.isOwner ? `<label>Player <select name="owner">${members.map(e => `<option ${e === me ? 'selected' : ''}>${esc(e)}</option>`).join('')}</select></label>` : ''}
      <label>Archetype ${archSelect('', '', true, 'name="archetype"')}</label>
      ${R.archetypes.length ? '' : '<p class="small warn-text">This campaign has no rules data yet, so there are no Archetypes to pick. The owner can load it from the Rules screen.</p>'}
      <fieldset><legend>Stats <span class="badge pts-total">0/15 points</span></legend>
        <div class="stat-grid">${C.TRAINER_STATS.map(([k, n]) => `<label>${n} <select name="${k}">${['d4', 'd6', 'd8', 'd10', 'd12'].map(d => `<option ${d === 'd6' ? 'selected' : ''}>${d}</option>`).join('')}</select></label>`).join('')}</div>
      </fieldset>
      <p class="small msg"></p>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Make trainer</button></div></form>`);
    const f = m.el.querySelector('form');
    const stats = () => Object.fromEntries(C.TRAINER_STATS.map(([k]) => [k, f[k].value]));
    const tally = () => {
      const n = C.pointsSpent(stats());
      const b = f.querySelector('.pts-total'); b.textContent = `${n}/15 points`;
      b.className = `badge pts-total ${n > 15 ? 'unsafe' : n === 15 ? 'safe' : ''}`;
      return n;
    };
    tally();
    f.addEventListener('change', tally);
    m.el.querySelector('.cancel').onclick = m.close;
    f.onsubmit = async e => {
      e.preventDefault();
      const n = tally();
      if (n > C.POINT_BUY) { f.querySelector('.msg').textContent = `That's ${n} points: the point buy is 15.`; f.querySelector('.msg').className = 'small msg neg'; return; }
      const arch = f.archetype.value;
      const freeSpec = C.FREE_SPEC_ARCHETYPES[arch];
      const t = {
        id: newId(), owner: camp.isOwner ? f.owner.value : me, name: f.name.value.trim(),
        archetypes: [arch],
        specs: [],
        stats: stats(), level: 0, skills: {}, typeSpecs: [], honour: 0, fame: { league: 0, contest: 0, public: 0 },
        badges: [], ribbons: [], stickers: [], teraOrb: true, dex: { seen: [], caught: [] },
        status: [], notes: '', at: Date.now(),
      };
      C.syncFreeSpecs(t);
      t.health = C.trainerMaxHealth(t);
      await camp.put('trainers', t, `Made trainer ${t.name}`);
      m.close();
      if (n < C.POINT_BUY) toast(`${t.name} has ${C.POINT_BUY - n} stat points left to spend.`);
      if (freeSpec) toast(`${arch}: ${t.name} gets a free point in an Other Specialization. Name it on the Skills tab.`);
      ctx.go(`team/${t.id}`);
    };
  }

  // ---------------------------------------------------------------- editing
  function matchName(map, v) {
    const s = String(v || '').trim().toLowerCase();
    if (!s) return '';
    for (const k of map.keys()) if (k.toLowerCase() === s) return k;
    return '';
  }

  function setPath(obj, path, value) {
    const keys = path.split('.');
    let o = obj;
    keys.slice(0, -1).forEach((k, i) => {
      const nextIsIndex = /^\d+$/.test(keys[i + 1]);
      if (o[k] === undefined || o[k] === null) o[k] = nextIsIndex ? [] : {};
      o = o[k];
    });
    o[keys.at(-1)] = value;
  }
  const getPath = (obj, path) => path.split('.').reduce((o, k) => o?.[k], obj);

  function recOf(el) {
    const box = el.closest('[data-rec]');
    if (!box) return null;
    const [coll, id] = box.dataset.rec.split(':');
    const rec = camp.get(coll, id);
    return rec && canEdit(rec) ? { coll, id, rec } : null;
  }

  async function save(coll, rec, label) {
    if (coll === 'pokemon') {
      // keep Health within the new maximum after Rank, dice, Nature or Vitamins change
      const max = C.pokemonMaxHealth(rec);
      if (rec.health > max) rec.health = max;
    }
    if (coll === 'trainers') {
      const max = C.trainerMaxHealth(rec);
      if (rec.health > max) rec.health = max;
      rec.archetypes = (rec.archetypes || []).map(a => matchName(new Map(R.archetypes.map(x => [x.name, 1])), a) || a);
    }
    await camp.put(coll, rec, label);
  }

  function rollNow(expr, why, rec) {
    try {
      const r = roll(expr);
      camp.addRoll({ expr, result: r, why });
      const text = `${why} · ${formatResult(r)}`;
      const shown = rec && root.querySelector(`.lcd[data-for="${CSS.escape(rec)}"]`);
      if (rec) state.last[rec] = { n: r.total, text };
      if (shown) { shown.hidden = false; shown.innerHTML = `<span class="n">${esc(r.total)}</span><span>${esc(text)}</span>`; }
      else toast(`${why}: ${formatResult(r)}`);
    } catch (e) { toast(e.message, { error: true }); }
  }

  /** A move that needs no roll (Self target): show "[Name]: [Move]" on the display. */
  function showUsed(text, rec) {
    const shown = rec && root.querySelector(`.lcd[data-for="${CSS.escape(rec)}"]`);
    if (rec) state.last[rec] = { n: '✓', text };
    if (shown) { shown.hidden = false; shown.innerHTML = `<span class="n">✓</span><span>${esc(text)}</span>`; }
    else toast(text);
  }

  function bindEditing(scope) {
    scope.addEventListener('focusout', () => setTimeout(() => { if (pending) draw(); }, 0));
    scope.addEventListener('change', async e => {
      const el = e.target;
      if (el.matches('.add-status')) {
        const r = recOf(el); const v = el.value;
        el.blur();   // let the sheet redraw at once
        if (!r || !v) return;
        const list = r.rec.status || [];
        if (list.includes(v)) return;
        r.rec.status = [...list, v];
        await save(r.coll, r.rec, `Status: ${v}`);
        return;
      }
      if (!el.dataset.f) return;
      const r = recOf(el); if (!r) return;
      let v = el.dataset.t === 'num' ? (el.value === '' ? 0 : +el.value) : el.dataset.t === 'bool' ? el.checked : el.value;
      const f = el.dataset.f;
      if (el.dataset.ownerMove) {
        const to = camp.get('trainers', v);
        if (to) { r.rec.owner = to.owner; r.rec.trainerId = to.id; await save(r.coll, r.rec, `Moved ${r.rec.nickname || r.rec.species} to ${to.name}`); }
        return;
      }
      if (f === 'species' && r.coll === 'pokemon') {
        const name = matchName(R.dex, v) || v.trim();
        const info = C.speciesInfo(R.dex.get(name));
        // evolving: the old species' dex entry names the new one (a Pokemon must Rank up between evolutions)
        const evo = D.evolutionOptions(C.speciesInfo(R.dex.get(r.rec.species))?.evolution);
        // (the Standard Pokedex names only the Rank, so there any new species at that Rank counts)
        if (name !== r.rec.species && evo.some(o => o.into ? name.toLowerCase().startsWith(o.into.toLowerCase().replace(/\s*\(.*\)$/, ''))
          : o.rank !== null && (+r.rec.rank || 1) >= o.rank)) r.rec.evolvedAtRank = +r.rec.rank || 1;
        r.rec.species = name;
        if (info && await confirmBox('Change species', `Take ${name}'s types, stat dice, abilities and species skill from the dex? Nature, Vitamins, moves and Rank stay the same.`, { yes: 'Use the dex', no: 'Only the name' })) {
          Object.assign(r.rec, { types: info.types, base: info.base, speciesSkill: info.speciesSkill || r.rec.speciesSkill });
          if (!info.abilities.includes(r.rec.ability)) r.rec.ability = info.abilities[0] || r.rec.ability;
          const t = camp.get('trainers', r.rec.trainerId);
          if (t && R.dex.has(name) && !(t.dex?.caught || []).includes(name)) {
            await camp.put('trainers', { ...t, dex: { seen: t.dex?.seen || [], caught: [...(t.dex?.caught || []), name] } }, `Caught ${name}`);
          }
        }
        await save(r.coll, r.rec, `Species: ${name}`);
        return;
      }
      if (/^(skills\.|(typeSpecs|specs)\.\d+\.points$|fame\.)/.test(f)) v = Math.max(0, Math.min(f.startsWith('fame') ? 100 : C.SKILL_MAX, +v || 0));
      if (f === 'level') v = Math.max(0, Math.min(10, +v || 0));
      if (f === 'rank') v = C.clampRank(+v || 1);
      setPath(r.rec, f, v);
      if (f.startsWith('archetypes.')) {
        r.rec.archetypes = r.rec.archetypes.map(a => a || '');
        const before = (r.rec.specs || []).filter(s => s.free).map(s => s.from).join();
        if (C.syncFreeSpecs(r.rec)) {
          const now = (r.rec.specs || []).filter(s => s.free).map(s => s.from);
          const added = now.filter(a => !before.split(',').includes(a));
          if (added.length) toast(`${added.join(' and ')}: ${r.rec.name} gets a free point in an Other Specialization. Name it on the Skills tab.`);
        }
      }
      await save(r.coll, r.rec, el.closest('label')?.firstChild?.textContent?.trim() || f);
    });

    scope.addEventListener('click', async e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.matches('.roll-btn')) { if (b.dataset.roll) rollNow(b.dataset.roll, b.dataset.why, b.closest('[data-rec]')?.dataset.rec); return; }
      if (b.matches('.use-move')) { showUsed(b.dataset.why, b.closest('[data-rec]')?.dataset.rec); return; }
      const stepper = b.matches('.plus, .minus') && b.closest('[data-step]');
      if (stepper) {
        const r = recOf(b); if (!r) return;
        const f = stepper.dataset.step, by = b.matches('.plus') ? 1 : -1;
        if (f.startsWith('vit.')) {
          const k = f.slice(4), vit = [...(r.rec.vitamins || [])];
          if (by > 0 && vit.length < C.VITAMIN_MAX) vit.push(k);
          if (by < 0) { const i = vit.lastIndexOf(k); if (i >= 0) vit.splice(i, 1); }
          r.rec.vitamins = vit;
          await save(r.coll, r.rec, 'Vitamins');
          return;
        }
        const min = stepper.dataset.min === '' ? -Infinity : +stepper.dataset.min;
        const max = stepper.dataset.max === '' ? Infinity : +stepper.dataset.max;
        const cur = +(getPath(r.rec, f) ?? (f === 'health' ? (r.coll === 'pokemon' ? C.pokemonMaxHealth(r.rec) : C.trainerMaxHealth(r.rec)) : 0));
        setPath(r.rec, f, Math.max(min, Math.min(max, cur + by)));
        if (f === 'health' && cur > 0 && r.rec.health <= 0) r.rec.status = [];   // fainting clears conditions (🏠 Rules/13)
        await save(r.coll, r.rec, f === 'health' ? 'Health' : f === 'honour' ? 'Honour' : f);
        return;
      }
      if (b.matches('.set-full')) { const r = recOf(b); if (r) { r.rec.health = +b.dataset.v; await save(r.coll, r.rec, 'Health'); } return; }
      if (b.matches('.remove-status')) { const r = recOf(b); if (r) { r.rec.status.splice(+b.dataset.i, 1); await save(r.coll, r.rec, 'Status'); } return; }
      if (b.matches('.friend-check')) {
        // 🏠 Rules/03: trainer Charm + Friendship vs the Pokemon's d10 Charm + (9 − Friendship); the trainer wins ties
        const r = recOf(b); if (!r) return;
        const p = r.rec, t = camp.get('trainers', p.trainerId), cp = +p.companion?.points || 0;
        if (!t?.stats?.CHA) return;
        const pn = p.nickname || p.species || 'Pokemon';
        try {
          const a = roll(`${t.stats.CHA}! + ${cp}`), d = roll(`d10! + ${9 - cp}`);
          const why = `Friendship check: ${t.name} vs ${pn}`;
          await camp.addRoll({ expr: `${t.stats.CHA}! + ${cp}`, result: a, why: `${why} (${t.name})` });
          await camp.addRoll({ expr: `d10! + ${9 - cp}`, result: d, why: `${why} (${pn})` });
          const ok = a.total >= d.total;
          const rk = `pokemon:${p.id}`, text = `Friendship check: ${t.name} ${formatResult(a)} vs ${pn} ${formatResult(d)} · ${ok ? `${pn} listens` : `${pn} refuses`}`;
          state.last[rk] = { n: ok ? '✓' : '✗', text };
          const shown = root.querySelector(`.lcd[data-for="${CSS.escape(rk)}"]`);
          if (shown) { shown.hidden = false; shown.innerHTML = `<span class="n">${esc(state.last[rk].n)}</span><span>${esc(text)}</span>`; }
          toast(`${t.name} ${a.total} vs ${pn} ${d.total}: ${ok ? `${pn} listens` : `${pn} refuses and acts in its own interest`}`, ok ? {} : { error: true });
        } catch (e) { toast(e.message, { error: true }); }
        return;
      }
      if (b.matches('.add-exp')) {
        const r = recOf(b); if (!r) return;
        const t = camp.get('trainers', r.rec.trainerId);
        const raw = +b.dataset.n;
        const n = raw < 0 ? raw : raw * ((+r.rec.rank || 1) < (+t?.level || 0) ? 2 : 1);
        r.rec.exp = Math.max(0, (+r.rec.exp || 0) + n);
        await save(r.coll, r.rec, `EXP ${n < 0 ? '' : '+'}${n}`);
        return;
      }
      if (b.matches('.rank-up')) {
        const r = recOf(b); if (!r) return;
        const was = C.pokemonMaxHealth(r.rec);
        r.rec.rank = Math.min(10, (+r.rec.rank || 1) + 1);
        r.rec.movesPending = true;
        r.rec.health = (r.rec.health ?? was) + (C.pokemonMaxHealth(r.rec) - was);
        await save(r.coll, r.rec, `Ranked up to ${r.rec.rank}`);
        const info = C.speciesInfo(R.dex.get(r.rec.species));
        toast(`${r.rec.nickname || r.rec.species} is now Rank ${r.rec.rank}.${info?.evolution && info.evolution !== '-' ? ` Evolves: ${info.evolution}.` : ''}`);
        return;
      }
      if (b.matches('.moves-done')) { const r = recOf(b); if (r) { r.rec.movesPending = false; await save(r.coll, r.rec, 'Moves picked'); } return; }
      if (b.matches('.move-place')) {
        const r = recOf(b); if (!r) return;
        const toTeam = r.rec.place === 'box';
        if (toTeam && pokemonOf(r.rec.trainerId).filter(p => p.place !== 'box').length >= 6) { toast('The team already has 6 Pokemon. Send one to the box first.', { error: true }); return; }
        r.rec.place = toTeam ? 'team' : 'box';
        await save(r.coll, r.rec, toTeam ? 'Moved to the team' : 'Sent to the box');
        return;
      }
      if (b.matches('.release-pk')) {
        const r = recOf(b); if (!r) return;
        if (await confirmBox('Release', `Release ${r.rec.nickname || r.rec.species}? Its sheet is deleted. The History screen can bring it back.`, { yes: 'Release', danger: true })) {
          state.pkSheet?.close();
          await camp.del('pokemon', r.id, `Released ${r.rec.nickname || r.rec.species}`);
        }
      }
    });
  }

  bindEditing(root);

  // ---------------------------------------------------------------- page actions
  // the folded skills stay as they were left when the screen redraws
  root.addEventListener('toggle', e => { if (e.target.matches?.('.held-more')) state.heldOpen = e.target.open; }, true);
  root.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    const t = trainerId() && camp.get('trainers', trainerId());
    if (b.matches('.new-trainer')) return newTrainerForm();
    if (b.matches('.open-trainer')) { state.tab = narrow() ? 'trainer' : 'pokemon'; state.selPk = null; return ctx.go(`team/${b.dataset.id}`); }
    if (b.matches('.back')) return ctx.go('team/@list');
    if (b.matches('.tr-sprite') && t && canEdit(t)) return spriteDialog(t);
    if (b.matches('.tab') && b.dataset.tab) { state.tab = b.dataset.tab; return draw(); }
    if (b.matches('.pick-pk')) { state.selPk = b.dataset.id; if (narrow()) { draw(); root.querySelector('.pk-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; } return draw(); }
    if (b.matches('.go-sheet')) { state.tab = 'sheet'; return draw(); }
    if (b.matches('.rest-hour') && t) return restDialog(t);
    if (b.matches('.go-box')) { state.tab = 'box'; return draw(); }
    if (b.matches('.bag-cat')) { state.bagCat = b.dataset.c || ''; return draw(); }
    if (b.matches('.lg-mode')) {
      const f = b.closest('form'), m = b.dataset.m;
      state.lgMode = m; f.dataset.mode = m;
      f.querySelectorAll('.lg-mode').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
      f.querySelector('.lg-to').hidden = m !== 'give';
      f.querySelector('.lg-stash').hidden = m !== 'stash';
      f.reason.innerHTML = LEDGER_MODES[m][1].map(r => `<option>${r}</option>`).join('');
      return;
    }
    if (b.matches('.dex-filter')) { state.dexF = b.dataset.f; return draw(); }
    if (b.matches('.dex-pick')) { state.dexSel = b.dataset.s; draw(); if (narrow()) root.querySelector('.dex-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    if (b.matches('.open-pk')) { state.openPk = b.dataset.id; return drawPkSheet(); }
    if (!t) return;
    const edit = canEdit(t);
    if (b.matches('.holder')) { state.holder = b.dataset.h || null; return draw(); }
    if (b.matches('.add-pk') && edit) return newPokemonForm(t);
    if (b.matches('.skill-roll')) return skillRoll(t, b.dataset.skill);
    if (b.matches('.spec-on')) {
      const on = state.specsOn[t.id] ||= new Set();
      if (on.has(b.dataset.key)) on.delete(b.dataset.key); else on.add(b.dataset.key);
      return draw();
    }
    if (b.matches('.add-spec') && edit) {
      const k = b.dataset.k === 'specs' ? 'specs' : 'typeSpecs';
      t[k] = [...(t[k] || []), k === 'specs' ? { name: '', points: 1 } : { type: '', points: 1 }];
      return save('trainers', t, k === 'specs' ? 'Specialization' : 'Type Specialization');
    }
    if (b.matches('.remove-spec') && edit) {
      const k = b.dataset.k === 'specs' ? 'specs' : 'typeSpecs';
      (t[k] || []).splice(+b.dataset.i, 1);
      delete state.specsOn[t.id];   // the switches are by position, so they're reset
      return save('trainers', t, k === 'specs' ? 'Specialization' : 'Type Specialization');
    }
    if (b.matches('.gain-fame-open') && edit) return gainFame(t);
    if (b.matches('.fame-check-open') && edit) return fameCheck(t);
    if (b.matches('.gym-badge') && edit) {
      const ty = b.dataset.type;
      const mine = (t.badges || []).filter(x => C.badgeType(x) === ty);
      if (mine.length) {
        if (!await confirmBox('Remove badge', `Remove ${t.name}'s ${ty} badge${mine.length > 1 ? 's' : ''}${mine[0].name ? ` (${mine.map(x => x.name).filter(Boolean).join(', ')})` : ''}?`, { yes: 'Remove', danger: true })) return;
        t.badges = t.badges.filter(x => C.badgeType(x) !== ty);
        return save('trainers', t, `Removed the ${ty} badge`);
      }
      const gym = gymOf(ty);
      t.badges = [...(t.badges || []), { type: ty, name: gym?.services.gym.badge || '', gym: gym ? `${gym.services.gym.name || gym.name} (${ty})` : '', date: C.gameDate(camp) }];
      await save('trainers', t, `Added the ${ty} badge`);
      return toast(`${ty} badge added. Raise ${t.name}'s Trainer Level on the Trainer tab if this gym gives one.`);
    }
    if (b.matches('.hall-ribbon') && edit) {
      const h = contestHalls().find(x => x.id === b.dataset.hall);
      if (!h) return;
      const r = ribbonFrom(t, h);
      if (r) {
        if (!await confirmBox('Remove ribbon', `Remove ${t.name}'s ${h.name} ribbon?`, { yes: 'Remove', danger: true })) return;
        t.ribbons = (t.ribbons || []).filter(x => x !== r && !(x.hallId === r.hallId && x.name === r.name && x.date === r.date));
        return save('trainers', t, `Removed the ${h.name} ribbon`);
      }
      const category = await pickRibbonCategory(h.name);
      if (category === null) return;
      t.ribbons = [...(t.ribbons || []), { name: h.name, hall: h.name, hallId: h.id, category, date: C.gameDate(camp) }];
      await save('trainers', t, `Added the ${h.name} ribbon`);
      return toast(`🎀 ${h.name} ribbon added (${t.ribbons.length}/${C.RIBBONS_FOR_FESTIVAL}).`);
    }
    if (b.matches('.remove-ribbon') && edit) { t.ribbons.splice(+b.dataset.i, 1); return save('trainers', t, 'Removed a ribbon'); }
    if (b.matches('.festival') && edit) {
      t.grandFestival = !t.grandFestival;
      return save('trainers', t, t.grandFestival ? 'Won the Grand Festival' : 'Grand Festival: not won');
    }
    if (b.matches('.remove-prog') && edit) { t[b.dataset.k].splice(+b.dataset.i, 1); return save('trainers', t, `Removed from ${b.dataset.k}`); }
    if (b.matches('.dex-mark') && edit) {
      const k = b.dataset.k, s = b.dataset.s;
      state.dexSel = s;
      const dex = { seen: [...(t.dex?.seen || [])], caught: [...(t.dex?.caught || [])] };
      if (!dex[k].includes(s)) dex[k].push(s);
      if (k === 'caught' && !dex.seen.includes(s)) dex.seen.push(s);
      return save('trainers', { ...t, dex }, `Pokedex: ${k} ${s}`);
    }
    if (b.matches('.remove-dex') && edit) {
      const k = b.dataset.k, s = b.dataset.s;
      const dex = { seen: [...(t.dex?.seen || [])], caught: [...(t.dex?.caught || [])] };
      dex[k] = dex[k].filter(x => x !== s);
      if (k === 'seen') dex.caught = dex.caught.filter(x => x !== s);
      return save('trainers', { ...t, dex }, `Pokedex: removed ${s}`);
    }
    if (b.matches('.quick-item')) {
      const holder = state.holder === 'stash' ? 'stash' : t.id;
      if (holder !== 'stash' && !edit) return;
      await addLedger({ holder, item: b.dataset.item, qty: +b.dataset.q, reason: b.dataset.r });
      return;
    }
    if (b.matches('.start-trade')) return ctx.go(`trades/new/${t.id}`);
    if (b.matches('.stk-open')) { state.stkOpen = true; return draw(); }
    if (b.matches('.stk-cancel')) { state.stkOpen = false; return draw(); }
    if (b.matches('.open-ledger')) { state.lgOpen = true; return draw(); }
    if (b.matches('.close-ledger')) { state.lgOpen = false; return draw(); }
    if (b.matches('.sell-item')) {
      const holder = state.holder === 'stash' ? 'stash' : t.id;
      if (holder !== 'stash' && !edit) return;
      return sellDialog(t, holder, b.dataset.item);
    }
    if (b.matches('.hold-item') && edit) return holdDialog(t, b.dataset.item);
    if (b.matches('.undo-entry')) {
      const entry = camp.get('ledger', b.dataset.id);
      if (!entry) return;
      const reversed = C.reversedIds(ledger());
      const group = entry.transfer ? ledger().filter(e => e.transfer === entry.transfer && !reversed.has(e.id)) : [entry];
      const what = entry.transfer ? `the gift "${C.describeEntry(entry)}" (both sides)` : `"${C.describeEntry(entry)}"`;
      const shelf = entry.mart && camp.get(entry.mart.coll, entry.mart.id);
      const shelfNote = shelf ? ` ${entry.qty} ${entry.item} goes back on the shelf at ${shelf.town}.` : '';
      if (entry.trade) { toast('This is part of a trade. A trade is undone by trading back.', { error: true }); return; }
      if (await confirmBox('Undo', `Undo ${what}? This adds a reversing entry; the original stays in the history.${shelfNote}`, { yes: 'Undo' })) {
        for (const e of group) await addLedger(C.reversal(e, me));
        // a purchase from a mart: back on the shelf (its line keeps its limit)
        if (shelf) {
          const line = shelf.items.find(i => i.item === entry.mart.item);
          if (line && line.qty !== null) { line.left = Math.min(line.qty, (+line.left || 0) + (+entry.qty || 0)); await camp.put(entry.mart.coll, shelf); }
        }
      }
      return;
    }
    if (b.matches('.delete-trainer') && edit) {
      const pks = pokemonOf(t.id);
      if (await confirmBox('Delete trainer', `Delete ${t.name}${pks.length ? ` and their ${pks.length} Pokemon` : ''}? The bag's ledger entries stay. The History screen can bring them back.`, { yes: 'Delete', danger: true })) {
        for (const p of pks) await camp.del('pokemon', p.id, `Deleted with ${t.name}`);
        await camp.del('trainers', t.id, `Deleted trainer ${t.name}`);
        ctx.go('team/@list');
      }
    }
  });

  root.addEventListener('submit', async e => {
    const f = e.target;
    const t = trainerId() && camp.get('trainers', trainerId());
    if (!t || f.matches('.new-trainer-form, .new-pk')) return;
    e.preventDefault();
    const edit = canEdit(t);
    const holder = state.holder === 'stash' ? 'stash' : t.id;
    if (f.matches('.ledger-form')) {
      if (holder !== 'stash' && !edit) return;
      const mode = f.dataset.mode || 'gain';
      const raw = f.item.value.trim();
      const cash = raw.match(/^P?\s*([\d,]+)$/i);
      const item = cash ? '' : (matchName(R.items, raw) || raw);
      const n = Math.max(1, Math.trunc(+f.qty.value || 1));
      const amount = cash ? +cash[1].replace(/,/g, '') : 0;
      if (!item && !amount) { toast('Name an item, or an amount of money like P500.', { error: true }); return; }
      const reason = f.reason.value, note = f.note.value.trim(), gameDate = f.gameDate.value;
      if (mode === 'gain' || mode === 'spend') {
        const sign = mode === 'gain' ? 1 : -1;
        const e = { holder, item, qty: item ? sign * n : 0, money: item ? 0 : sign * amount, reason, note, gameDate };
        if (mode === 'gain' && reason === 'bought' && item) { const price = C.itemPrice(R.items.get(item)); if (price) e.money = -price * n; }
        await addLedger(e);
        toast(`Added: ${C.describeEntry(e)}`);
      } else {
        const to = mode === 'stash' ? (holder === 'stash' ? t.id : 'stash') : f.to.value;
        if (!to) { toast('There is no one else to give it to.', { error: true }); return; }
        const toName = to === 'stash' ? 'the party stash' : camp.get('trainers', to)?.name;
        const fromName = holder === 'stash' ? 'the party stash' : t.name;
        const base = { reason, item, qty: item ? n : 0, money: item ? 0 : amount, gameDate };
        const transfer = newId();   // both sides are undone together
        await addLedger({ ...base, holder, qty: -base.qty, money: -base.money, note: [`to ${toName}`, note].filter(Boolean).join(' · '), transfer });
        await addLedger({ ...base, holder: to, note: [`from ${fromName}`, note].filter(Boolean).join(' · '), transfer });
        toast(`Moved ${item ? `${n} ${item}` : `P${amount.toLocaleString()}`} to ${toName}.`);
      }
      f.item.value = ''; f.note.value = ''; f.qty.value = 1;
      return;
    }
    if (f.matches('.give-form')) {
      if (holder !== 'stash' && !edit) return;
      const n = Math.max(1, Math.trunc(+f.qty.value || 1));
      const item = f.item.value, to = f.to.value;
      const toName = to === 'stash' ? 'the party stash' : camp.get('trainers', to)?.name;
      const fromName = holder === 'stash' ? 'the party stash' : t.name;
      const base = { reason: f.reason.value, item, qty: 0, money: 0 };
      if (item) { base.qty = n; } else { base.money = n; }
      const transfer = newId();   // both sides of a gift are undone together
      await addLedger({ ...base, holder, qty: -base.qty, money: -base.money, note: `to ${toName}`, transfer });
      await addLedger({ ...base, holder: to, note: `from ${fromName}`, transfer });
      toast(`Gave ${item ? `${n} ${item}` : `P${n.toLocaleString()}`} to ${toName}.`);
      return;
    }
    if (!edit) return;
    if (f.matches('.add-prog')) {
      const k = f.dataset.k;
      const v = Object.fromEntries(new FormData(f));
      const entry = k === 'badges' ? { name: v.name.trim(), gym: v.gym === 'other' ? '' : v.gym, date: v.date, type: v.type || C.badgeType({ gym: v.gym }) }
        : k === 'ribbons' ? { name: v.name.trim(), hall: v.hall === 'other' ? '' : v.hall, date: v.date }
        : { name: v.name.trim(), from: v.from.trim(), date: v.date };
      if (!entry.name && !entry.gym && !entry.hall && !entry.type) { toast('Give it a name.', { error: true }); return; }
      t[k] = [...(t[k] || []), entry];
      if (k === 'stickers') state.stkOpen = false;
      await save('trainers', t, `Added ${k.slice(0, -1)}${entry.name ? `: ${entry.name}` : ''}`);
      if (k === 'badges') toast(`Badge added. Raise ${t.name}'s Trainer Level on the Trainer tab if this gym gives one.`);
      return;
    }
  });

  root.addEventListener('input', e => {
    if (e.target.matches('.dex-search')) {
      const q = e.target.value.trim().toLowerCase();
      root.querySelectorAll('.dex-tile').forEach(x => { x.hidden = !!q && !(x.dataset.name || '').includes(q); });
      // a species named in full that this trainer hasn't seen: offer to mark it
      const t = trainerId() && camp.get('trainers', trainerId());
      const name = matchName(R.dex, q), box = root.querySelector('.dex-found');
      const fresh = t && canEdit(t) && name && !dexSets(t).seen.has(name);
      box.hidden = !fresh;
      box.innerHTML = fresh ? `<span>${esc(name)} isn't in ${esc(t.name)}'s Pokedex yet.</span>
        <button class="key small dex-mark" data-k="seen" data-s="${esc(name)}">Mark seen</button><button class="key small dex-mark" data-k="caught" data-s="${esc(name)}">Mark caught</button>` : '';
      return;
    }
    const f = e.target.closest('.ledger-form');
    if (!f) return;
    const item = matchName(R.items, f.item.value);
    const price = item && C.itemPrice(R.items.get(item));
    f.querySelector('.price-hint').textContent = price ? `${item}: P${price.toLocaleString()} each.${f.dataset.mode === 'gain' ? ` Gaining it as "bought" charges P${(price * Math.abs(+f.qty.value || 1)).toLocaleString()}.` : ''}` : '';
  });

  draw();
  loadData();
  return {
    update(coll) {
      if (coll === 'rules') return loadData();
      if (['trainers', 'pokemon', 'ledger', 'locations', 'campaigns', 'trades', 'eggs', 'meta'].includes(coll)) draw();
      if (breed && state.tab === 'box') breed.view.update?.(coll);
    },
    unmount() { state.pkSheet?.close(); },
  };
}
