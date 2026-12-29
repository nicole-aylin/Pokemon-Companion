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
import { newId } from '../backend.js';
import { roll, formatResult } from '../dice.js';
import { load as loadRules } from '../rules.js';
import * as C from '../characters.js';
import * as D from '../days.js';

const TABS = [['sheet', 'Trainer'], ['pokemon', 'Pokemon'], ['bag', 'Bag'], ['progress', 'Progress'], ['dex', 'Pokedex']];

export function mount(root, ctx, param) {
  const camp = ctx.campaign;
  const me = camp.me.email;
  let startTab = 'sheet';
  if (param === '@bag') {
    // the Bag tab in the navigation: your own first trainer's bag, or the list if you have none
    const mine = camp.all('trainers').filter(t => t.owner === me).sort((a, b) => (a.at || 0) - (b.at || 0))[0];
    param = mine?.id || null;
    startTab = mine ? 'bag' : 'sheet';
  }
  const setting = camp.record.config?.dex || (camp.record.setting === 'standard' ? 'standard' : 'tasmere');
  const itemSetting = camp.record.config?.items || setting;
  const tera = () => C.teraOn(camp);
  const state = { tab: startTab, holder: null, openPk: null, pkSheet: null, specsOn: {} };
  const R = { dex: new Map(), moves: new Map(), abilities: new Map(), items: new Map(), archetypes: [] };
  let pending = false;

  const trainers = () => camp.all('trainers').sort((a, b) => (b.owner === me) - (a.owner === me) || a.name.localeCompare(b.name));
  const pokemonOf = tid => camp.all('pokemon').filter(p => p.trainerId === tid).sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.at || 0) - (b.at || 0));
  const ledger = () => camp.all('ledger').sort((a, b) => (a.at || 0) - (b.at || 0));
  const canEdit = rec => camp.isOwner || rec?.owner === me;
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
    drawPkSheet();
  }

  function healthBar(cur, max) {
    const pct = max ? Math.max(0, Math.min(100, (cur / max) * 100)) : 0;
    return `<span class="hbar ${cur <= 0 ? 'out' : pct <= 33 ? 'low' : ''}" title="${cur} of ${max} Health"><span style="width:${pct}%"></span></span>`;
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
        <span class="name">${esc(t.name)}</span>
        <span class="muted small">${esc((t.archetypes || []).filter(Boolean).join(', ') || 'No Archetype')} · Level ${+t.level || 0}${t.owner === me ? ' · You' : ` · ${esc(t.owner)}`}</span>
        <span class="row small">${healthBar(t.health ?? max, max)} ${t.health ?? max}/${max} Health · P${money.toLocaleString()}</span>
        <span class="small mini-team">${team.map(p => `<span class="badge ${C.pokemonMaxHealth(p) && (p.health ?? 1) <= 0 ? 'unsafe' : ''}">${esc(p.nickname || p.species || '?')} R${+p.rank || 1}</span>`).join(' ') || '<span class="muted">No Pokemon yet</span>'}</span>
      </button></li>`;
    }).join('')}</ul>
    ${list.length ? `<section class="card">${stashSummary()}</section>` : ''}`;
  }

  function stashSummary() {
    const h = C.holdings(ledger(), 'stash');
    return `<h2>Party stash</h2><p class="muted small">P${h.money.toLocaleString()} · ${h.items.size} kinds of item. Open a trainer's Bag to use it.</p>`;
  }

  function trainerPage(t) {
    const edit = canEdit(t);
    return `<section class="card">
      <header class="row wrap"><button class="back" aria-label="All trainers">← Team</button>
        <h1>${esc(t.name)}</h1><span class="spacer"></span>
        ${!edit ? '<span class="badge">View only</span>' : ''}</header>
      <div class="chips" role="tablist">${TABS.map(([k, l]) => `<button class="chip tab ${state.tab === k ? 'on' : ''}" data-tab="${k}" role="tab" aria-selected="${state.tab === k}">${l}</button>`).join('')}</div>
    </section>
    <div class="tab-body" data-rec="trainers:${esc(t.id)}">${{ sheet: sheetTab, pokemon: pokemonTab, bag: bagTab, progress: progressTab, dex: dexTab }[state.tab](t, edit)}</div>`;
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
      ${statusEditor(t, edit, C.TRAINER_STATUS_MAX)}
    </section>

    <section class="card">
      <h2>Stats <span class="badge ${spent > C.POINT_BUY ? 'unsafe' : spent === C.POINT_BUY ? 'safe' : ''}">${spent}/${C.POINT_BUY} points</span></h2>
      <div class="stat-grid">${C.TRAINER_STATS.map(([k, name]) => `<label>${name}
        <span class="row">${sel(`stats.${k}`, t.stats?.[k] || '', [['', '–'], 'd4', 'd6', 'd8', 'd10', 'd12'], edit)}
        <button class="roll-btn" data-roll="${t.stats?.[k] ? `${t.stats[k]}! + ${level}` : ''}" data-why="${esc(t.name)}: ${name}" ${t.stats?.[k] ? '' : 'disabled'} aria-label="Roll ${name}">⚄</button></span></label>`).join('')}</div>
      <p class="muted small">15-point buy: d4 = 1, d6 = 2, d8 = 3, d10 = 4, d12 = 5. Stat rolls add your Trainer Level.</p>
    </section>

    <section class="card">
      <h2>Skills <span class="badge ${sp > spAvail ? 'unsafe' : ''}">${sp}/${spAvail} Skill Points</span></h2>
      ${specToggles(t)}
      <table class="skills"><thead><tr><th>Skill</th><th>Points</th><th>Roll</th></tr></thead><tbody>
      ${C.SKILLS.map(([name, stats]) => {
        const pts = +t.skills?.[name] || 0;
        const add = level + pts + bonus.points;
        return `<tr><td>${esc(name)}</td><td>${num(`skills.${name}`, pts || '', edit, `min="0" max="${C.SKILL_MAX}" class="pts"`)}</td>
          <td>${stats.map(s => t.stats?.[s] ? `<button class="roll-btn small" data-roll="${t.stats[s]}! + ${add}" data-why="${esc(t.name)}: ${name} (${s})${esc(bonus.why)}">${s} ${t.stats[s]}+${add}</button>` : `<span class="muted small">${s} ?</span>`).join(' ')}</td></tr>`;
      }).join('')}
      </tbody></table>
      <h3>Type Specialization</h3>
      ${(t.typeSpecs || []).map((s, i) => `<div class="row wrap">${sel(`typeSpecs.${i}.type`, s.type, [['', 'Pick a type'], ...C.TYPES], edit)}
        <label class="inline">Points ${num(`typeSpecs.${i}.points`, s.points, edit, `min="0" max="${C.SKILL_MAX}" class="pts"`)}</label>
        <button class="remove-spec" data-k="typeSpecs" data-i="${i}" ${dis(edit)}>Remove</button></div>`).join('')}
      <button class="add-spec" data-k="typeSpecs" ${dis(edit)}>Add a Type Specialization</button>
      <h3>Other Specialization</h3>
      ${(t.specs || []).map((s, i) => `<div class="row wrap">${txt(`specs.${i}.name`, s.name, edit, 'maxlength="40" placeholder="What it covers, e.g. Sailing" aria-label="Specialization"')}
        <label class="inline">Points ${num(`specs.${i}.points`, s.points, edit, `min="0" max="${C.SKILL_MAX}" class="pts"`)}</label>
        <button class="remove-spec" data-k="specs" data-i="${i}" ${dis(edit)}>Remove</button></div>`).join('')}
      <button class="add-spec" data-k="specs" ${dis(edit)}>Add an Other Specialization</button>
      <p class="muted small">Skill Check = Stat Die + Trainer Level + Skill Points. 6 points at the start, 3 more each level, at most ${C.SKILL_MAX} in one skill. A specialization's points are added to a roll it relates to, on top of the skill's points: switch it on above the skills before rolling.</p>
    </section>

    <section class="card">
      <h2>Honour, Fame, ${tera() ? 'Tera Orb ' : ''}and Fatigue</h2>
      <div class="row wrap">${step('honour', +t.honour || 0, edit, { min: 0, label: 'Honour' })}
        <span class="muted small">Spend 1 to reroll one of your own dice (not an Advantage die).</span></div>
      ${fameEditor(t, edit)}
      ${tera() ? `<label class="check"><input type="checkbox" data-f="teraOrb" data-t="bool" ${t.teraOrb !== false ? 'checked' : ''} ${dis(edit)}> Tera Orb charged <span class="muted small">(recharges overnight)</span></label>` : ''}
      <div class="row wrap">${step('fatigue', +t.fatigue || 0, edit, { min: 0, label: 'Fatigue' })}
        <span class="muted small">Each level is −1 Training Limit (now ${D.effectiveTL(t)}). Using a night as a Day adds one; a full Night removes one.${D.exhausted(t) ? ' <strong class="neg">Exhausted</strong> until a Night.' : ''}</span></div>
    </section>

    <section class="card">
      <h2>Notes</h2>
      <textarea data-f="notes" rows="4" ${dis(edit)}>${esc(t.notes || '')}</textarea>
      ${edit ? `<div class="row end"><button class="danger delete-trainer">Delete trainer…</button></div>` : ''}
    </section>`;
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
      ${list.map(s => `<button class="chip small spec-on ${on.has(s.key) ? 'on' : ''}" data-key="${esc(s.key)}" aria-pressed="${on.has(s.key)}">${esc(s.label)} +${s.points}</button>`).join('')}</div>`;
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
  function statusEditor(rec, edit, max = Infinity) {
    const list = rec.status || [];
    const left = C.STATUSES.filter(s => !list.includes(s));
    const full = list.length >= max;
    return `<div class="status-row row wrap">${list.map((s, i) => `<span class="badge status">${esc(s)}${edit ? ` <button class="icon remove-status" data-i="${i}" aria-label="Remove ${esc(s)}">×</button>` : ''}</span>`).join('') || '<span class="muted small">No status conditions</span>'}
      ${edit && !full ? `<select class="add-status" aria-label="Add a status condition"><option value="">Add a condition…</option>${left.map(s => `<option>${esc(s)}</option>`).join('')}</select>` : ''}
      ${Number.isFinite(max) ? `<span class="muted small">${list.length}/${max}${full ? ': a trainer can have up to three at once' : ''}</span>` : ''}</div>`;
  }

  function fameEditor(t, edit) {
    const badges = (t.badges || []).length;
    return `<div class="fame">${C.FAME_TRACKS.map(([k, label]) => {
      const v = +t.fame?.[k] || 0, ft = C.fameTier(v);
      return `<div class="row wrap fame-row"><label class="inline">${label} Fame ${num(`fame.${k}`, v, edit, 'min="0" max="100" class="pts"')}</label>
        <span class="badge">Tier ${ft.tier}: ${esc(ft.title)}</span>
        ${edit ? `<span class="row"><select class="fame-die" aria-label="Fame die for ${label}">${['d2', 'd3', 'd4', 'd6'].map(d => `<option ${d === 'd4' ? 'selected' : ''}>${d}</option>`).join('')}</select>
        <button class="gain-fame small" data-track="${k}">Gain (die + ${badges} badges)</button></span>` : ''}</div>`;
    }).join('')}</div>`;
  }

  /** The Pokemon's adjusted size: dex height × its size roll (🏠 Rules/03), and the category that gives. */
  function sizeLine(p) {
    const z = D.sizeDetails(p, R.dex.get(p.species));
    const rations = D.rationsFor(z.category);
    const tail = `<strong>${esc(z.category)}</strong> (${rations} ration${rations > 1 ? 's' : ''} a day${['Large', 'Huge', 'Massive'].includes(z.category) ? ', ridable' : ''})`;
    const weight = z.weight === null ? '' : ` · <strong>Weight</strong> ${z.mult === 1 ? `${z.weight} kg` : `${z.weight} kg <span class="muted">(${z.weightBase} kg × ${z.mult})</span>`}`;
    let how;
    if (z.height !== null) {
      const hw = `<strong>Height</strong> ${z.mult === 1 ? `${z.height} m` : `${z.height} m <span class="muted">(${z.base} m × ${z.mult}, ${esc(p.size)})</span>`}${weight}`;
      how = `${hw}<br>Size: ${z.set ? `${esc(z.dexClass)} by height; set on this sheet as ${tail}.` : `${tail}.`}`;
    } else if (z.fromCategory) {
      how = `Dex size ${esc(z.dexClass)}${z.set ? `; set on this sheet as ${tail}` : ` → ${tail}`}.${p.size && p.size !== 'Average' ? ` ⚠️ The Pokedex gives a category, not a height, so the ${esc(p.size)} roll can't change it: set the category below if it should.` : ''}`;
    } else {
      how = z.set ? `Set on this sheet as ${tail}.` : `The dex has no size for this species, so it counts as ${tail}. Set the category below.`;
    }
    if (z.height === null) how = `<strong>Height</strong> –${weight || ' · <strong>Weight</strong> –'} <span class="muted">(this dex doesn't list ${weight ? 'height' : 'height or weight'})</span><br>${how}`;
    return `<p class="small size-line">${how}</p>`;
  }

  // ---------------------------------------------------------------- Pokemon tab
  function pokemonTab(t, edit) {
    const all = pokemonOf(t.id);
    const team = all.filter(p => p.place !== 'box'), box = all.filter(p => p.place === 'box');
    const row = p => {
      const max = C.pokemonMaxHealth(p), hp = p.health ?? max, ei = C.expInfo(p);
      return `<li class="card pk-row"><button class="open-pk row-btn" data-id="${esc(p.id)}">
        <span class="name">${esc(p.nickname || p.species || 'Unnamed')}${p.nickname && p.species ? ` <span class="muted small">${esc(p.species)}</span>` : ''}${p.shiny ? ' ✦' : ''}</span>
        <span class="small">${(p.types || []).map(ty => `<span class="badge type">${esc(ty)}</span>`).join(' ')} Rank ${+p.rank || 1} · ${esc(D.sizeDetails(p, R.dex.get(p.species)).category)}${p.size && p.size !== 'Average' ? ` (${esc(p.size)})` : ''}${ei.canRankUp ? ' <span class="badge safe">Can Rank up</span>' : ''}${D.evolutionStatus(p, R.dex.get(p.species)).ready.length ? ' <span class="badge safe">Can evolve</span>' : ''}${p.movesPending ? ' <span class="badge warn">New moves</span>' : ''}${p.readyOn && p.readyOn > camp.today() ? ` <span class="badge warn" title="Newly hatched (Rules/04)">Can battle from ${esc(D.shortDate(p.readyOn))}</span>` : ''}</span>
        <span class="row small">${healthBar(hp, max)} ${hp}/${max}${hp <= 0 ? ' <span class="badge unsafe">Fainted</span>' : ''} ${(p.status || []).map(s => `<span class="badge status">${esc(s)}</span>`).join(' ')}</span>
      </button></li>`;
    };
    return `<section class="card"><header class="row wrap"><h2>Team <span class="badge ${team.length > 6 ? 'unsafe' : ''}">${team.length}/6</span></h2><span class="spacer"></span>
      <button class="primary add-pk" ${dis(edit)}>Add a Pokemon</button></header>
      <p class="muted small">Training Limit ${C.trainingLimit(t.level)}: each Pokemon over it in one battle gives your Pokemon a cumulative Disadvantage.</p></section>
      <ul class="plain">${team.map(row).join('') || '<li class="card muted">No Pokemon on the team.</li>'}</ul>
      <section class="card"><h2>Box <span class="badge">${box.length}</span></h2>${box.length ? '' : '<p class="muted small">Pokemon in storage show here.</p>'}</section>
      <ul class="plain">${box.map(row).join('')}</ul>
      ${eggsCard(t)}`;
  }

  /** The trainer's Eggs (feature 32): they're tracked on the sheet until they hatch. */
  function eggsCard(t) {
    const eggs = camp.all('eggs').filter(e => e.trainerId === t.id && e.status === 'egg').sort((a, b) => (a.hatchOn || '9').localeCompare(b.hatchOn || '9'));
    const when = e => !e.species ? 'species not known yet' : !e.hatchOn ? 'no hatch date' : e.hatchOn <= camp.today() ? '<span class="badge safe">Ready to hatch</span>' : `hatches ${esc(D.shortDate(e.hatchOn))}`;
    return `<section class="card"><header class="row wrap"><h2>Eggs <span class="badge">${eggs.length}</span></h2><span class="spacer"></span>
      <a href="#breeding/${esc(t.id)}" class="small">Breeding, Eggs, buying and selling</a></header>
      <ul class="plain small">${eggs.map(e => `<li>${esc(e.species || 'Unknown Egg')} · ${when(e)}</li>`).join('') || '<li class="muted">No Eggs.</li>'}</ul></section>`;
  }

  function newPokemonForm(t) {
    const team = pokemonOf(t.id).filter(p => p.place !== 'box');
    const m = modal('Add a Pokemon', `<form class="form new-pk">
      <label>Species <input name="species" list="dl-species" required autocomplete="off" maxlength="60"></label>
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
      const rank = Math.max(1, Math.min(10, +f.rank.value || 1));
      const p = {
        id: newId(), owner: t.owner, trainerId: t.id, place: f.place.value, order: Date.now(), at: Date.now(),
        species, nickname: f.nickname.value.trim(), rank, exp: C.GROWTH[info.growth][rank - 1], growth: info.growth,
        types: info.types, base: info.base, nature: '', vitamins: [], ability: info.abilities[0] || '',
        moves: ['', '', '', ''], gender: '', shiny: false, size: 'Average', speciesSkill: info.speciesSkill,
        randomSkill: '', teraType: tera() ? info.types[0] || '' : '', heldItem: '', status: [], teraUsed: false, notes: '',
        companion: { kind: 'friendship', points: C.STARTING_FRIENDSHIP[f.how.value] ?? 0 },
      };
      if (f.roll.checked) {
        const rolls = [];
        const d = (sides, what) => { const r = roll(`d${sides}`); rolls.push({ expr: `d${sides}`, result: r, why: `New ${species}: ${what}` }); return r.total; };
        const out = C.rollNewPokemon(info, d, { tera: tera() });
        Object.assign(p, out.fields);
        for (const r of rolls) await camp.addRoll(r);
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

  // ---------------------------------------------------------------- Pokemon sheet (modal)
  function drawPkSheet() {
    const p = state.openPk && camp.get('pokemon', state.openPk);
    if (!p) { state.pkSheet?.close(); state.pkSheet = null; state.openPk = null; return; }
    if (!state.pkSheet) {
      state.pkSheet = modal(p.nickname || p.species || 'Pokemon', '<div class="sheet-body"></div>', {
        onClose: () => { state.pkSheet = null; state.openPk = null; },
      });
      state.pkSheet.el.querySelector('.modal').classList.add('wide');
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
        <label>Species ${txt('species', p.species, edit, 'list="dl-species" maxlength="60" data-species="1"')}</label>
        <label>Nickname ${txt('nickname', p.nickname, edit, 'maxlength="40"')}</label>
      </div>
      <p class="small">${(p.types || []).map(ty => `<span class="badge type">${esc(ty)}</span>`).join(' ')}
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
          <td>${dice[k] ? `<button class="roll-btn small" data-roll="${dice[k]}!" data-why="${esc(p.nickname || p.species)}: ${name}" aria-label="Roll ${name}">⚄</button>` : ''}</td></tr>`;
      }).join('')}</tbody></table>
      <p class="muted small">Die = species die, one size up and one down for the Nature, one size up per Vitamin (${vit.length}/${C.VITAMIN_MAX} used, up to d20). Every Pokemon has a d10 Charm for Friendship checks.</p>
    </section>

    <section class="card">
      <h2>Moves</h2>
      ${[0, 1, 2, 3].map(i => moveRow(p, i, dice, edit)).join('')}
      <p class="muted small">Damage = Base Damage + STAB (+1 for its own type${tera() ? ', or its Tera Type once Terastallized, +1 more if both match' : ''}) + half Rank (${Math.floor((+p.rank || 1) / 2)}). Then a crit adds 3, each weakness +1 and each resistance −1 (at least 1).</p>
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
      info = `<p class="small move-info"><span class="badge type">${esc(mv.Type)}</span> ${esc(cat)} · ${esc(mv.Range || '')} · PP ${esc(mv.PP || '–')}${mv.Priority && mv.Priority !== 'No' ? ` · Priority ${esc(mv.Priority)}` : ''}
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
    const mine = all.filter(e => e.holder === holder).reverse();
    const canWrite = holder === 'stash' || edit;
    const others = [...trainers().filter(x => x.id !== holder).map(x => [x.id, x.name]), ...(holder === 'stash' ? [] : [['stash', 'Party stash']])];
    return `<section class="card">
      <div class="chips"><button class="chip holder ${holder !== 'stash' ? 'on' : ''}" data-h="">${esc(t.name)}'s bag</button>
        <button class="chip holder ${holder === 'stash' ? 'on' : ''}" data-h="stash">Party stash</button></div>
      <p class="money">P${h.money.toLocaleString()}</p>
      ${h.items.size ? `<table class="items"><thead><tr><th>Item</th><th>Qty</th><th></th></tr></thead><tbody>
        ${[...h.items].map(([name, qty]) => {
          const row = R.items.get(name);
          const text = row ? (row.Effect || row.Description || '') : '';
          return `<tr><td>${row ? `<details><summary>${esc(name)}</summary><p class="small">${md(text)}${C.itemPrice(row) ? ` <span class="muted">P${C.itemPrice(row).toLocaleString()}</span>` : ''}</p></details>` : esc(name)}</td>
            <td class="${qty < 0 ? 'neg' : ''}">${qty}</td>
            <td class="row">${canWrite ? `<button class="quick-item small" data-item="${esc(name)}" data-q="-1" data-r="used" aria-label="Use one ${esc(name)}">Use 1</button>
              <button class="quick-item small" data-item="${esc(name)}" data-q="1" data-r="found" aria-label="Add one ${esc(name)}">+1</button>` : ''}</td></tr>`;
        }).join('')}</tbody></table>` : '<p class="muted">Nothing here yet.</p>'}
    </section>
    ${canWrite ? `<section class="card"><h2>Add to the ledger</h2>
      <form class="form ledger-form">
        <div class="two"><label>Item <input name="item" list="dl-items" maxlength="60" placeholder="Leave empty for money only"></label>
          <label>Quantity <input name="qty" type="number" step="1" value="1" inputmode="numeric"></label></div>
        <div class="two"><label>Money (P) <input name="money" type="number" step="1" placeholder="−500 for spending" inputmode="numeric"></label>
          <label>Reason <select name="reason">${C.REASONS.map(r => `<option>${r}</option>`).join('')}</select></label></div>
        <div class="two"><label>In-game date <input name="gameDate" type="date" value="${esc(C.gameDate(camp))}"></label>
          <label>Note <input name="note" maxlength="120"></label></div>
        <p class="small price-hint muted"></p>
        <div class="row end"><button class="primary">Add entry</button></div>
      </form></section>
      <section class="card"><header class="row wrap"><h2>Trade</h2><span class="spacer"></span>
        ${holder !== 'stash' ? `<button class="primary start-trade">Trade with someone…</button>` : ''}</header>
        <p class="muted small">Pokemon, items and money, with another trainer or an NPC. Both sides confirm before anything moves. ${tradesWaiting(t)}</p></section>
      <section class="card"><h2>Give or move</h2>
      <form class="form give-form"><div class="two"><label>Item <select name="item"><option value="">Money</option>${[...h.items.keys()].map(n => `<option>${esc(n)}</option>`).join('')}</select></label>
        <label>Amount <input name="qty" type="number" min="1" step="1" value="1" inputmode="numeric"></label></div>
        <div class="two"><label>To <select name="to">${others.map(([id, n]) => `<option value="${esc(id)}">${esc(n)}</option>`).join('')}</select></label>
          <label>Reason <select name="reason"><option>gifted</option><option>traded</option><option>other</option></select></label></div>
        <div class="row end"><button class="primary" ${others.length ? '' : 'disabled'}>Give</button></div></form></section>` : ''}
    <section class="card"><h2>History</h2>
      ${mine.length ? `<ul class="plain ledger">${mine.slice(0, 200).map(e => `<li class="${reversed.has(e.id) ? 'struck' : ''}">
        <span>${esc(C.describeEntry(e))}${e.note ? ` · ${esc(e.note)}` : ''}</span>
        <span class="muted small">${esc(e.gameDate || '')} in game · ${new Date(e.at).toLocaleDateString()} · ${esc(e.by)}</span>
        ${!e.reverses && !e.trade && !reversed.has(e.id) && (camp.isOwner || e.by === me) ? `<button class="undo-entry small" data-id="${esc(e.id)}">Undo</button>` : ''}
        ${e.trade ? '<a class="small" href="#trades">Trade</a>' : ''}
        ${reversed.has(e.id) ? '<span class="badge">Undone</span>' : ''}</li>`).join('')}</ul>` : '<p class="muted small">No entries yet.</p>'}
      <p class="muted small">Entries can't be changed or deleted. Undo adds a reversing entry.</p>
    </section>`;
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

  // ---------------------------------------------------------------- progress (feature 20)
  /** One badge slot per type: lit when the trainer has a badge of that type. Tapping one adds it (with
   *  today's in-game date and the gym of that type) or removes it. */
  function badgeCase(t, edit) {
    const have = new Map();
    for (const b of t.badges || []) { const ty = C.badgeType(b); if (ty && !have.has(ty)) have.set(ty, b); }
    const won = C.TYPES.filter(ty => have.has(ty));
    return `<div class="badge-case">${C.TYPES.map(ty => {
      const [colour, icon] = C.TYPE_LOOK[ty], b = have.get(ty);
      const tip = b ? `${ty}: ${b.name || `${ty} badge`}${b.gym ? `, ${b.gym}` : ''}${b.date ? `, ${D.shortDate(b.date)}` : ''}` : `${ty}: not yet`;
      return `<button class="gym-badge ${b ? 'on' : ''}" style="--tc:${colour}" data-type="${ty}" title="${esc(tip)}" aria-label="${esc(tip)}" aria-pressed="${!!b}" ${edit ? '' : 'disabled'}><span>${icon}</span></button>`;
    }).join('')}</div>
    ${won.length ? `<p class="small prog-dates">${won.map(ty => `${esc(ty)} <span class="muted">${esc(have.get(ty).date ? D.shortDate(have.get(ty).date) : '')}</span>`).join(' · ')}</p>` : ''}
    ${edit ? '<p class="muted small">Tap a type to add its badge, dated today in game, or tap it again to remove it.</p>' : ''}`;
  }

  /** The campaign's contest halls, each with its ribbon's name (the hall's name, for now). */
  function contestHalls() {
    return camp.all('locations').filter(l => l.services?.contestHall).sort((a, b) => a.name.localeCompare(b.name)).map(l => {
      const h = String(l.services.contestHall).trim();
      return { id: l.id, town: l.name, name: h.toLowerCase().includes(l.name.toLowerCase()) ? h : `${l.name} ${h}` };
    });
  }
  /** The ribbon a trainer has from a hall, if any (by its id, or by name for older ribbons). */
  const ribbonFrom = (t, h) => (t.ribbons || []).find(r => r.hallId === h.id || r.name === h.name || (r.hall || '').includes(h.town));

  /** One ribbon per contest hall, lit once won (tap to add or remove, dated today in game), and the
   *  Grand Festival rosette, which lights up for entry at five ribbons. */
  function ribbonCase(t, edit) {
    const ribbons = t.ribbons || [], n = C.RIBBONS_FOR_FESTIVAL, halls = contestHalls();
    const colours = ['#e0607e', '#4f8fd8', '#f0c43a', '#58b368', '#9b6bd3', '#e98a3c', '#3fb6b0'];
    const rosette = (cls, colour, star) => `<svg viewBox="0 0 40 54" class="${cls}" aria-hidden="true" style="--rc:${colour}">
      <path class="tail" d="M13 28 L6 52 L13 47 L18 53 L21 31Z"/><path class="tail" d="M27 28 L34 52 L27 47 L22 53 L19 31Z"/>
      <circle class="outer" cx="20" cy="19" r="17"/><circle class="inner" cx="20" cy="19" r="10"/>
      ${star ? '<path class="star" d="M20 11.5l2.3 4.7 5.2.8-3.8 3.6.9 5.1L20 23.3l-4.6 2.4.9-5.1-3.8-3.6 5.2-.8z"/>' : ''}</svg>`;
    const matched = new Set();
    const slots = halls.map((h, i) => {
      const r = ribbonFrom(t, h);
      if (r) matched.add(r);
      const tip = r ? `${h.name}${r.date ? `, ${D.shortDate(r.date)}` : ''}` : `${h.name}: not yet`;
      return `<span class="ribbon-slot"><button class="ribbon hall-ribbon ${r ? 'on' : ''}" data-hall="${esc(h.id)}" title="${esc(tip)}" aria-label="${esc(tip)}" aria-pressed="${!!r}" ${edit ? '' : 'disabled'}>${rosette('', colours[i % colours.length], false)}</button>
        <span class="ribbon-name small">${esc(h.town)}${r?.date ? `<br><span class="muted">${esc(D.shortDate(r.date))}</span>` : ''}</span></span>`;
    }).join('');
    const others = ribbons.filter(r => !matched.has(r));
    const ready = ribbons.length >= n, won = !!t.grandFestival;
    const tip = won ? 'Grand Festival: won' : ready ? 'Grand Festival: can enter' : `Grand Festival: needs ${n} ribbons`;
    return `<div class="ribbon-case">${slots || '<span class="muted small">No contest halls in this region yet. Add one to a town on the Region screen.</span>'}
      <span class="ribbon-slot"><button class="ribbon festival ${won ? 'on' : ready ? 'ready' : ''}" title="${esc(tip)}" aria-label="${esc(tip)}${edit && (ready || won) ? ' (tap to mark won or not)' : ''}" aria-pressed="${won}" ${edit && (ready || won) ? '' : 'disabled'}>${rosette('big', '#d4a017', true)}</button>
        <span class="ribbon-name small">Grand Festival</span></span></div>
      ${others.length ? `<p class="small">Other ribbons: ${others.map(r => `${esc(r.name || 'Ribbon')}${r.date ? ` <span class="muted">${esc(D.shortDate(r.date))}</span>` : ''}${edit ? ` <button class="icon remove-ribbon" data-i="${ribbons.indexOf(r)}" aria-label="Remove ${esc(r.name || 'ribbon')}">×</button>` : ''}`).join(' · ')}</p>` : ''}
      ${edit && halls.length ? '<p class="muted small">Tap a hall\'s ribbon to add it, dated today in game, or tap it again to remove it.</p>' : ''}`;
  }

  function progressTab(t, edit) {
    const ribbons = t.ribbons || [];
    const team = pokemonOf(t.id).filter(p => p.place !== 'box');
    const withReqs = R.archetypes.filter(a => a.prereq && a.prereq !== 'None' && a.section !== 'Community Archetypes');
    const list = (key, items, fmt) => items.length ? `<ul class="plain prog">${items.map((x, i) => `<li>${fmt(x)}
      ${edit ? `<button class="icon remove-prog" data-k="${key}" data-i="${i}" aria-label="Remove">×</button>` : ''}</li>`).join('')}</ul>` : '<p class="muted small">None yet.</p>';
    return `<section class="card"><h2>Gym badges <span class="badge">${(t.badges || []).length}</span></h2>
      ${badgeCase(t, edit)}
      <p class="muted small">Each badge usually means a Trainer Level: +3 Skill Points, and more Training Limit at levels 1, 3, 5, 7 and 9.</p></section>

    <section class="card"><h2>Contest Ribbons <span class="badge ${ribbons.length >= C.RIBBONS_FOR_FESTIVAL ? 'safe' : ''}">${ribbons.length}/${C.RIBBONS_FOR_FESTIVAL}</span></h2>
      <p class="small">${t.grandFestival ? '<strong>Won the Grand Festival.</strong>' : ribbons.length >= C.RIBBONS_FOR_FESTIVAL ? '<strong>Can enter the Grand Festival.</strong>' : `${C.RIBBONS_FOR_FESTIVAL - ribbons.length} more to enter the Grand Festival.`}</p>
      ${ribbonCase(t, edit)}
</section>

    <section class="card"><h2>Stickers <span class="badge">${(t.stickers || []).length}</span></h2>
      <p class="muted small">Register a win with the League for a sticker based on the trainer's ace.</p>
      ${list('stickers', t.stickers || [], s => `<strong>${esc(s.name)}</strong> <span class="muted small">from ${esc(s.from || '?')}${s.date ? ` · ${esc(s.date)}` : ''}</span>`)}
      ${edit ? `<form class="row wrap add-prog" data-k="stickers">
        <input name="name" placeholder="Sticker (their ace)" maxlength="60" required aria-label="Sticker">
        <input name="from" placeholder="Beaten trainer" maxlength="60" aria-label="Beaten trainer">
        <input name="date" type="date" value="${esc(C.gameDate(camp))}" aria-label="In-game date"><button>Add sticker</button></form>` : ''}</section>

    <section class="card"><h2>Fame and Honour</h2>
      ${fameEditor(t, edit)}
      <div class="row wrap">${step('honour', +t.honour || 0, edit, { min: 0, label: 'Honour' })}</div></section>

    <section class="card"><h2>Archetype requirements</h2>
      ${R.archetypes.length ? `<table class="arch-table"><thead><tr><th>Archetype</th><th>Pre-reqs</th><th></th></tr></thead><tbody>
      ${withReqs.map(a => { const c = C.checkArchetype(a.prereq, { ...t, _setting: setting }, team);
        return `<tr><td>${esc(a.name)}${(t.archetypes || []).includes(a.name) ? ' <span class="badge">Has it</span>' : ''}</td><td class="small">${esc(a.prereq)}${c.notes.length ? `<br><span class="muted">${esc(c.notes.join('; '))}</span>` : ''}</td>
          <td>${c.ok === true ? '<span class="badge safe">Met</span>' : c.ok === false ? '<span class="badge unsafe">Not yet</span>' : '<span class="badge warn">By hand</span>'}</td></tr>`; }).join('')}
      </tbody></table>
      <p class="muted small">⚠️ "Rank N" in an archetype's pre-reqs is read as Trainer Level N.</p>` : '<p class="muted small">Load the rules data to check archetypes.</p>'}</section>`;
  }

  // ---------------------------------------------------------------- Pokedex
  function dexTab(t, edit) {
    const owned = new Set(camp.all('pokemon').filter(p => p.trainerId === t.id).map(p => p.species));
    const caught = new Set([...(t.dex?.caught || []), ...owned]);
    const seen = new Set([...(t.dex?.seen || []), ...caught]);
    const total = R.dex.size;
    const chips = (key, items, removable) => items.length ? `<div class="row wrap">${items.map(s => `<span class="badge">${esc(s)}${edit && removable(s) ? ` <button class="icon remove-dex" data-k="${key}" data-s="${esc(s)}" aria-label="Remove ${esc(s)}">×</button>` : ''}</span>`).join('')}</div>` : '<p class="muted small">None yet.</p>';
    return `<section class="card"><h2>Pokedex</h2>
      <p>Seen ${seen.size}${total ? ` of ${total}` : ''} · Caught ${caught.size}${total ? ` of ${total}` : ''}</p>
      ${edit ? `<form class="row wrap add-dex"><input name="s" list="dl-species" placeholder="Species" required aria-label="Species" maxlength="60">
        <button name="k" value="seen">Mark seen</button><button name="k" value="caught">Mark caught</button></form>` : ''}
      <h3>Caught</h3>${chips('caught', [...caught].sort(), s => !owned.has(s))}
      <h3>Seen, not caught</h3>${chips('seen', [...seen].filter(s => !caught.has(s)).sort(), () => true)}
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
      if (n > C.POINT_BUY) { f.querySelector('.msg').textContent = `That's ${n} points: the point buy is 15.`; f.querySelector('.msg').className = 'small neg'; return; }
      const t = {
        id: newId(), owner: camp.isOwner ? f.owner.value : me, name: f.name.value.trim(),
        archetypes: [f.archetype.value],
        stats: stats(), level: 0, skills: {}, typeSpecs: [], honour: 0, fame: { league: 0, contest: 0, public: 0 },
        badges: [], ribbons: [], stickers: [], teraOrb: true, dex: { seen: [], caught: [] },
        status: [], notes: '', at: Date.now(),
      };
      t.health = C.trainerMaxHealth(t);
      await camp.put('trainers', t, `Made trainer ${t.name}`);
      m.close();
      if (n < C.POINT_BUY) toast(`${t.name} has ${C.POINT_BUY - n} stat points left to spend.`);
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

  function rollNow(expr, why) {
    try {
      const r = roll(expr);
      camp.addRoll({ expr, result: r, why });
      toast(`${why}: ${formatResult(r)}`);
    } catch (e) { toast(e.message, { error: true }); }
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
        if (r.coll === 'trainers' && list.length >= C.TRAINER_STATUS_MAX) { toast('A trainer can have up to three conditions at once.', { error: true }); return; }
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
      if (f === 'rank') v = Math.max(1, Math.min(10, +v || 1));
      setPath(r.rec, f, v);
      if (f.startsWith('archetypes.')) r.rec.archetypes = r.rec.archetypes.map(a => a || '');
      await save(r.coll, r.rec, el.closest('label')?.firstChild?.textContent?.trim() || f);
    });

    scope.addEventListener('click', async e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.matches('.roll-btn')) { if (b.dataset.roll) rollNow(b.dataset.roll, b.dataset.why); return; }
      const stepper = b.closest('[data-step]');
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
        await save(r.coll, r.rec, f === 'health' ? 'Health' : f === 'honour' ? 'Honour' : f);
        return;
      }
      if (b.matches('.set-full')) { const r = recOf(b); if (r) { r.rec.health = +b.dataset.v; await save(r.coll, r.rec, 'Health'); } return; }
      if (b.matches('.remove-status')) { const r = recOf(b); if (r) { r.rec.status.splice(+b.dataset.i, 1); await save(r.coll, r.rec, 'Status'); } return; }
      if (b.matches('.add-exp')) {
        const r = recOf(b); if (!r) return;
        const t = camp.get('trainers', r.rec.trainerId);
        const n = +b.dataset.n * ((+r.rec.rank || 1) < (+t?.level || 0) ? 2 : 1);
        r.rec.exp = (+r.rec.exp || 0) + n;
        await save(r.coll, r.rec, `EXP +${n}`);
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
  root.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    const t = trainerId() && camp.get('trainers', trainerId());
    if (b.matches('.new-trainer')) return newTrainerForm();
    if (b.matches('.open-trainer')) { state.tab = 'sheet'; return ctx.go(`team/${b.dataset.id}`); }
    if (b.matches('.back')) return ctx.go('team');
    if (b.matches('.tab')) { state.tab = b.dataset.tab; return draw(); }
    if (b.matches('.open-pk')) { state.openPk = b.dataset.id; return drawPkSheet(); }
    if (!t) return;
    const edit = canEdit(t);
    if (b.matches('.holder')) { state.holder = b.dataset.h || null; return draw(); }
    if (b.matches('.add-pk') && edit) return newPokemonForm(t);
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
    if (b.matches('.gain-fame') && edit) {
      const die = b.parentElement.querySelector('.fame-die').value, badges = (t.badges || []).length;
      const expr = `${die} + ${badges}`;
      const r = roll(expr);
      await camp.addRoll({ expr, result: r, why: `${t.name}: ${b.dataset.track} Fame` });
      const k = b.dataset.track;
      t.fame = { ...(t.fame || {}), [k]: Math.min(100, (+t.fame?.[k] || 0) + r.total) };
      await save('trainers', t, `${k} Fame +${r.total}`);
      return toast(`${formatResult(r)}: ${k} Fame is now ${t.fame[k]}.`);
    }
    if (b.matches('.gym-badge') && edit) {
      const ty = b.dataset.type;
      const mine = (t.badges || []).filter(x => C.badgeType(x) === ty);
      if (mine.length) {
        if (!await confirmBox('Remove badge', `Remove ${t.name}'s ${ty} badge${mine.length > 1 ? 's' : ''}${mine[0].name ? ` (${mine.map(x => x.name).filter(Boolean).join(', ')})` : ''}?`, { yes: 'Remove', danger: true })) return;
        t.badges = t.badges.filter(x => C.badgeType(x) !== ty);
        return save('trainers', t, `Removed the ${ty} badge`);
      }
      const gym = camp.all('locations').find(l => l.services?.gym?.type === ty);
      t.badges = [...(t.badges || []), { type: ty, name: '', gym: gym ? `${gym.name} (${ty})` : '', date: C.gameDate(camp) }];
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
      t.ribbons = [...(t.ribbons || []), { name: h.name, hall: h.name, hallId: h.id, date: C.gameDate(camp) }];
      await save('trainers', t, `Added the ${h.name} ribbon`);
      return toast(`🎀 ${h.name} ribbon added (${t.ribbons.length}/${C.RIBBONS_FOR_FESTIVAL}).`);
    }
    if (b.matches('.remove-ribbon') && edit) { t.ribbons.splice(+b.dataset.i, 1); return save('trainers', t, 'Removed a ribbon'); }
    if (b.matches('.festival') && edit) {
      t.grandFestival = !t.grandFestival;
      return save('trainers', t, t.grandFestival ? 'Won the Grand Festival' : 'Grand Festival: not won');
    }
    if (b.matches('.remove-prog') && edit) { t[b.dataset.k].splice(+b.dataset.i, 1); return save('trainers', t, `Removed from ${b.dataset.k}`); }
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
        ctx.go('team');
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
      const item = matchName(R.items, f.item.value) || f.item.value.trim();
      const qty = item ? Math.trunc(+f.qty.value || 0) : 0;
      let money = Math.trunc(+f.money.value || 0);
      if (f.reason.value === 'bought' && item && !f.money.value) {
        const price = C.itemPrice(R.items.get(item));
        if (price) money = -price * Math.abs(qty);
      }
      if (!qty && !money) { toast('Give a quantity or an amount of money.', { error: true }); return; }
      await addLedger({ holder, item, qty, money, reason: f.reason.value, note: f.note.value.trim(), gameDate: f.gameDate.value });
      toast(`Added: ${C.describeEntry({ item, qty, money, reason: f.reason.value })}`);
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
      await save('trainers', t, `Added ${k.slice(0, -1)}${entry.name ? `: ${entry.name}` : ''}`);
      if (k === 'badges') toast(`Badge added. Raise ${t.name}'s Trainer Level on the Trainer tab if this gym gives one.`);
      return;
    }
    if (f.matches('.add-dex')) {
      const k = e.submitter?.value || 'seen';
      const s = matchName(R.dex, f.s.value) || f.s.value.trim().replace(/^\p{Ll}/u, c => c.toUpperCase());
      const dex = { seen: [...(t.dex?.seen || [])], caught: [...(t.dex?.caught || [])] };
      if (!dex[k].includes(s)) dex[k].push(s);
      if (k === 'caught' && !dex.seen.includes(s)) dex.seen.push(s);
      await save('trainers', { ...t, dex }, `Pokedex: ${k} ${s}`);
      return;
    }
  });

  root.addEventListener('input', e => {
    const f = e.target.closest('.ledger-form');
    if (!f) return;
    const item = matchName(R.items, f.item.value);
    const price = item && C.itemPrice(R.items.get(item));
    f.querySelector('.price-hint').textContent = price ? `${item}: P${price.toLocaleString()} each. "Bought" with no money filled in charges P${(price * Math.abs(+f.qty.value || 0)).toLocaleString()}.` : '';
  });

  draw();
  loadData();
  return {
    update(coll) {
      if (coll === 'rules') return loadData();
      if (['trainers', 'pokemon', 'ledger', 'locations', 'campaigns', 'trades', 'eggs', 'meta'].includes(coll)) draw();
    },
    unmount() { state.pkSheet?.close(); },
  };
}
