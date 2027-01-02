// Random NPC generator (feature 6): roll a name, role, personality, motivation, quirk and a starting
// attitude to the party; a trainer role also rolls a team from the campaign's dex, sized by the
// Tasmere 2d6 difficulty. A generated NPC goes on the NPC list in one click, linked to a place.
//
// #npcgen
//
// Anyone in the campaign can roll one (the oracle's "a new NPC appears"), but only the owner adds one
// to the NPC list, hidden from players by default. A player's rolls go to the shared roll log. The owner's rolls stay out of it unless
// they untick "secret", so GM prep doesn't show. The tables are the campaign's (people.js); only
// the owner changes them.
import { esc, opt, modal, toast, confirmBox, attempt, holdWhileTyping } from '../ui.js';
import { newId } from '../backend.js';
import { roll } from '../dice.js';
import { load as loadRules, settingOf } from '../rules.js';
import * as C from '../characters.js';
import * as E from '../encounters.js';
import * as P from '../people.js';
import * as S from '../story.js';
import { visibleList } from '../store.js';


export function mount(root, ctx, param = '') {
  const embed = param === '@embed';   // the right half of the Rumors screen
  const camp = ctx.campaign;
  const owner = camp.isOwner;
  const setting = settingOf(camp);
  const R = { dex: new Map(), loaded: false, noRules: false };
  const state = { draft: null, secret: owner, place: '', hidden: true }; // a kept NPC starts hidden, as every new NPC does
  const run = attempt;

  const tables = () => P.tablesOf(camp).npc;
  const trainers = () => camp.all('trainers').sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const teamOf = tid => camp.all('pokemon').filter(p => p.trainerId === tid && p.place !== 'box');
  const partyAvg = () => E.partyAverage(trainers().flatMap(t => teamOf(t.id)));
  const places = () => visibleList(camp, 'locations')
    .filter(p => ['city', 'town', 'poi', 'route', 'daycare', 'hideout'].includes(p.kind)).sort((a, b) => String(a.name).localeCompare(String(b.name)));

  async function loadData() {
    try {
      const data = await loadRules(camp);
      R.dex.clear();
      for (const e of data.entries) if (e.kind === `pokemon-${setting}`) R.dex.set(e.name, e.row);
      R.noRules = !R.dex.size;
    } catch { R.noRules = true; }
    R.loaded = true;
    draw();
  }

  /** Rolls through d(sides, why), then logs them as one roll unless the owner keeps them secret. */
  async function logged(why, fn) {
    const rec = E.recorder(roll);
    const out = fn(rec.d);
    if (rec.rolls.length && !(owner && state.secret)) {
      await camp.addRoll({ expr: rec.rolls.map(x => `d${x.sides}`).join(', '), result: { terms: rec.rolls.map(x => x.r.terms[0]), total: rec.rolls[rec.rolls.length - 1].r.total },
        why: typeof why === 'function' ? why(out) : why });
    }
    return out;
  }
  const label = g => `${g.first} ${g.surname}, ${P.roleName(g.role)}`;

  async function rollAll() {
    const g = await logged(x => `New NPC: ${label(x)} · ${x.personality} · wants to ${x.wants} · ${x.quirk} · attitude ${x.attitude} (${S.reactionName(x.attitude)})`, d => P.rollNpc(tables(), d));
    state.draft = g;
    if (P.isTrainerRole(g.role)) await rollTeam();
    draw();
  }
  async function rerollColumn(col) {
    const g = state.draft;
    const r = await logged(x => `New NPC, ${col} rerolled: ${x.text}`, d => P.rollColumn(tables(), col, d));
    g[col] = r.text; g.rolls[col] = r.n;
    if (col === 'role') { if (P.isTrainerRole(g.role)) await rollTeam(); if (!P.isTrainerRole(g.role)) delete g.team; }
    draw();
  }
  async function rerollName() {
    const g = state.draft;
    const r = await logged(x => `New NPC, name rerolled: ${x.first} ${x.surname}`, d => ({ first: P.rollColumn(tables(), 'first', d).text, surname: P.rollColumn(tables(), 'surname', d).text }));
    Object.assign(g, r); draw();
  }
  async function rerollAttitude() {
    const g = state.draft;
    g.attitude = await logged(x => `New NPC, attitude rerolled: ${x} (${S.reactionName(x)})`, d => d(10, 'attitude'));
    draw();
  }
  async function rollTeam() {
    const g = state.draft;
    if (!R.dex.size) { g.team = null; g.teamError = 'No dex in this campaign yet: load the rules data to roll a team.'; return; }
    g.teamError = '';
    g.team = await logged(x => `New NPC team: ${x.band} (2d6 ${x.total}), ${x.members.map(m => `${m.species} Rank ${m.rank}`).join(', ')}`,
      d => P.rollTeam({ dex: R.dex, settings: E.settingsOf(camp), avg: partyAvg(), d, tera: C.teraOn(camp), role: P.roleName(g.role) }));
  }

  async function keep() {
    if (!owner) return; // NPCs are the GM's to add: players see one once the GM reveals it
    const g = state.draft;
    const rec = { id: newId(), ...P.npcFromRoll(camp, g, { place: state.place, trainerIds: trainers().map(t => t.id) }) };
    const coll = owner && state.hidden ? 'gm_npcs' : 'npcs';
    await camp.put(coll, rec, `New NPC: ${rec.name}`);
    state.draft = null;
    toast(`${rec.name} is on the NPC list${coll === 'gm_npcs' ? ', hidden from players' : ''}.`);
    location.hash = `#story/npc/${rec.id}`;
  }

  function editTables() {
    const T = tables();
    const m = modal('NPC generator tables', `<form class="form">
      <p class="muted small">One line per d20 result, 20 lines each. A role ending in <strong>(T)</strong> is a trainer, who gets a team. These are this campaign's alone.</p>
      ${P.NPC_COLUMNS.map(([k, l]) => `<label>${esc(l)} <textarea name="${k}" rows="6">${esc(T[k].join('\n'))}</textarea></label>`).join('')}
      <p class="neg err" role="alert"></p>
      <div class="row end"><button type="button" class="reset">Back to the defaults</button><button type="button" class="cancel">Cancel</button><button class="primary">Save</button></div></form>`);
    m.el.querySelector('.modal').classList.add('wide');
    const form = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    m.el.querySelector('.reset').onclick = () => run(async () => {
      if (!await confirmBox('Default tables', 'Put the NPC tables back to the defaults?', { yes: 'Reset' })) return;
      const s = camp.get('meta', 'storyTables') || { id: 'storyTables' };
      const { npc, ...rest } = s;
      await camp.put('meta', { ...rest, id: 'storyTables' }, 'NPC generator tables reset');
      m.close(); draw();
    });
    form.onsubmit = e => {
      e.preventDefault();
      const npc = {};
      for (const [k, l] of P.NPC_COLUMNS) {
        const r = P.parseColumn(form[k].value, l);
        if (!r.ok) { form.querySelector('.err').textContent = r.error; return; }
        npc[k] = r.rows;
      }
      run(async () => {
        const s = camp.get('meta', 'storyTables') || {};
        await camp.put('meta', { ...s, id: 'storyTables', npc }, 'NPC generator tables');
        m.close(); toast('Tables saved.'); draw();
      });
    };
  }

  const initial = n => esc(String(n || '?').charAt(0).toUpperCase());
  function draftCard(g) {
    const rr = (k, l) => `<button class="key icon-key reroll" data-k="${k}" title="Reroll ${esc(l)}" aria-label="Reroll ${esc(l)}">↻</button>`;
    const cellOf = (k, l, v) => `<div class="tile npc-cell"><div class="grow"><div class="lbl">${esc(l)} <span class="muted">· d20 ${g.rolls[k] ?? '—'}</span></div><strong>${esc(v)}</strong></div>${rr(k, l)}</div>`;
    const trainer = P.isTrainerRole(g.role);
    return `<div class="npc-card">
        <span class="mono big" style="background:${trainer ? '#c8102e' : '#3a9be0'}">${initial(g.first)}</span>
        <div class="grow"><h2 class="g">${esc(g.first)} ${esc(g.surname)}</h2><div class="small muted">${esc(P.roleName(g.role))}</div></div>
        <span class="att-pill ${S.reactionTone(g.attitude)}">${esc(g.attitude)}: ${esc(S.reactionName(g.attitude))}</span>
        <button class="key icon-key reroll-att" aria-label="Reroll the attitude" title="Reroll the attitude">↻</button>
      </div>
      <div class="npc-cells">
        <div class="tile npc-cell"><div class="grow"><div class="lbl">Name <span class="muted">· d20 ${g.rolls.first ?? '—'}, ${g.rolls.surname ?? '—'}</span></div><strong>${esc(g.first)} ${esc(g.surname)}</strong></div><button class="key icon-key reroll-name" title="Reroll the name" aria-label="Reroll the name">↻</button></div>
        ${cellOf('role', 'Role', g.role)}${cellOf('personality', 'Personality', g.personality)}${cellOf('wants', 'Wants to…', g.wants)}${cellOf('quirk', 'Quirk', g.quirk)}
      </div>
      ${trainer ? `<div class="tile npc-team"><div class="st-row"><span class="lbl grow">${g.team ? `Team · ${esc(g.team.band)} (2d6 ${g.team.total}): ${g.team.size} Pokemon at Rank ${g.team.rank}${g.team.types?.length ? ` · ${esc(g.team.types.join(', '))}` : ''}` : 'Team'}</span><button class="key icon-key reroll-team" title="Reroll the team" aria-label="Reroll the team">↻</button></div>
        ${g.teamError ? `<span class="neg small">${esc(g.teamError)}</span>` : g.team ? `<div class="npc-mons">${g.team.members.map(m => `<span class="npc-mon small">${esc(P.memberLine(m))}</span>`).join('')}</div>` : ''}
        <details class="small muted"><summary>⚠️ About the team</summary>It's rolled from the Common, Uncommon and Rare Pokemon in the dex (the rarity d6, then which one), at the Rank the difficulty sets from the party's average. It isn't evolved to fit its Rank: change it on the NPC once saved if it should be.</details></div>` : ''}
      <form class="form keep-form">
        <div class="npc-keep"><span class="lbl">At</span><select name="place" aria-label="Where they're found"><option value="">— nowhere yet —</option>${places().map(p => opt(p.id, p.name + (p._hidden ? ' (hidden)' : ''), p.id === state.place)).join('')}</select>
          ${owner ? `<label class="check small"><input type="checkbox" name="hidden" ${state.hidden ? 'checked' : ''}> Hidden</label>` : ''}</div>
        <div class="npc-actions"><button type="button" class="key discard">Discard</button><button type="button" class="key roll">Roll again</button>${owner ? '<button class="primary">Add to the NPC list</button>' : ''}</div>
        ${owner ? '' : '<p class="muted small">Only the GM adds NPCs to the list. Players see one once the GM reveals it.</p>'}</form>`;
  }

  const held = holdWhileTyping(root, () => draw(), { fields: 'select, input', when: a => !!a.closest('.keep-form'), catchUp: false });
  function draw() {
    if (held()) return;
    const html = `<div class="st-head"><span class="lbl grow">Random NPC</span>${owner ? '<button class="key small-key npc-tables">Tables…</button>' : ''}
        ${owner ? `<label class="check small"><input type="checkbox" class="secret" ${state.secret ? 'checked' : ''}> Secret roll</label>` : ''}</div>
      ${R.loaded && R.noRules ? '<p class="egg-note small">No rules data in this campaign yet, so trainers get no team. The campaign owner loads it on the Rules screen.</p>' : ''}
      ${state.draft ? draftCard(state.draft) : `<div class="npc-empty"><p class="muted small">A d20 on each column, and a d10 on the Reaction scale for their attitude to the party. A trainer role (T) also rolls a team: Easy 1 Pokemon, Average 2, Hard 3, Very Hard 4, on the Tasmere 2d6 difficulty.</p>
        ${owner ? '' : '<p class="muted small">Every roll goes to the roll log, so the GM can add the NPC later.</p>'}
        <button class="primary big-end roll">Roll an NPC</button></div>`}`;
    // as a Story tab: the same tabs as Threads, People, Factions and Rumors
    const tabs = [['threads', 'Threads'], ['people', 'People'], ['factions', 'Factions'], ['rumors', 'Rumors'], ['npcgen', 'Random NPC']].map(([k, l]) => k === 'npcgen'
      ? `<span class="chip tab on" role="tab" aria-selected="true">${l}</span>` : `<a class="chip tab" role="tab" aria-selected="false" href="${k === 'rumors' ? '#rumors' : `#story/${k}`}">${l}</a>`).join('');
    root.innerHTML = embed ? html : `<div class="st-bar rm-bar"><div class="chips" role="tablist">${tabs}</div></div><div class="rumor-dash solo"><section class="scr npc-col">${html}</section></div>`;
  }

  root.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.classList.contains('roll')) return run(rollAll);
    if (b.classList.contains('npc-tables') && owner) return editTables();
    if (!state.draft) return;
    if (b.classList.contains('reroll')) return run(() => rerollColumn(b.dataset.k));
    if (b.classList.contains('reroll-name')) return run(rerollName);
    if (b.classList.contains('reroll-att')) return run(rerollAttitude);
    if (b.classList.contains('reroll-team')) return run(async () => { await rollTeam(); draw(); });
    if (b.classList.contains('discard')) { state.draft = null; draw(); }
  });
  root.addEventListener('change', e => {
    const t = e.target;
    if (t.classList.contains('secret')) state.secret = t.checked;
    if (t.name === 'place') state.place = t.value;
    if (t.name === 'hidden') state.hidden = t.checked;
  });
  root.addEventListener('submit', e => { e.preventDefault(); if (e.target.classList.contains('keep-form')) run(keep); });

  draw();
  loadData();
  return {
    update(coll) {
      if (coll === 'rules') { loadData(); return; }
      if (['meta', 'locations', 'gm_locations', 'trainers'].includes(coll)) draw();
    },
  };
}
