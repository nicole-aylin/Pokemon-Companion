// The contest runner (feature 33): the Talent Round, three Action rounds, points, and the Contest
// Ribbon for a Contest Circuit winner. The rules and their ⚠️ readings are in contests.js.
//
// #contests          the contests, and a new one
// #contests/<id>     one contest
//
// Anyone in the campaign can run one (contests is shared). Every roll goes to the roll log. The
// ribbon goes on the winner's sheet, so it needs someone who can change that sheet.
import { esc, md, modal, toast, confirmBox, holdWhileTyping, help, menu } from '../ui.js';
import { newId } from '../backend.js';
import { roll, formatResult } from '../dice.js';
import { load as loadRules } from '../rules.js';
import * as C from '../characters.js';
import * as D from '../days.js';
import * as K from '../contests.js';
import { RIBBON_KINDS } from '../icons.js';

const clone = v => JSON.parse(JSON.stringify(v));

export function mount(root, ctx, param = '') {
  const camp = ctx.campaign;
  const me = camp.me.email;
  const R = { moves: new Map() };
  const id = param || '';
  let stage = null;   // the stage shown: 'talent', 'r0'..'r2' or 'results' (null: the first not finished)
  let editSetup = false;   // the setup line opened to change it, once the rolling has started
  const edges = {};        // each entrant's Advantage or Disadvantage for their next roll: 'adv', 'dis' or ''

  const contest = () => (id ? camp.get('contests', id) : null);
  const canEdit = rec => camp.canEdit(rec);
  const trainers = () => camp.trainersMineFirst();
  const teamOf = tid => camp.all('pokemon').filter(p => p.trainerId === tid && p.place !== 'box').sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
  const halls = () => camp.all('locations').filter(l => l.services?.contestHall).sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? '')));
  const entrant = (c, eid) => c.entrants.find(e => e.eid === eid);

  function logRoll(expr, why) {
    const r = roll(expr);
    camp.addRoll({ expr, result: r, why, gameDate: camp.today(), contest: id });
    return r;
  }
  async function change(fn, label) {
    const cur = contest();
    if (!cur) return;
    const c = clone(cur);
    if (await fn(c) === false) return;
    await camp.put('contests', c, label);
  }

  async function loadData() {
    try { const data = await loadRules(camp); for (const e of data.entries) if (e.kind === 'move') R.moves.set(e.name, e.row); } catch { /* moves typed by hand */ }
    draw();
  }
  const moveRow = name => R.moves.get(name) || [...R.moves].find(([k]) => k.toLowerCase() === String(name || '').toLowerCase())?.[1] || null;

  const held = holdWhileTyping(root, () => draw());
  // ---------------------------------------------------------------- drawing
  function draw() {
    if (held()) return;
    const c = contest();
    root.innerHTML = id ? (c ? contestPage(c) : '<section class="scr cs-empty"><p>This contest was deleted.</p><a href="#contests">All contests</a></section>') : listPage();
  }

  function listPage() {
    const all = camp.all('contests').sort((a, b) => (b.at || 0) - (a.at || 0));
    const card = c => { const st = K.standings(c), done = c.status === 'done';
      return `<a class="scr cs-card ${done ? 'done' : ''}" href="#contests/${esc(c.id)}">
        <div class="lbl">${esc([c.circuit ? 'Contest Circuit' : 'Contest', c.category, `${c.judges} judges`].filter(Boolean).join(' · '))}</div>
        <h2 class="g">${esc(c.title)}</h2>
        <div class="small">${esc([D.shortDate(c.gameDate || ''), c.hall].filter(Boolean).join(' · '))}</div>
        <div class="cs-mini">${st.map(r => `<div class="cs-mini-row ${r.place === 1 && r.total ? 'lead' : ''}"><span class="grow"><strong>${esc(r.name)}</strong>${entrant(c, r.eid)?.pokemonName ? ` <span class="muted small">with ${esc(entrant(c, r.eid).pokemonName)}</span>` : ''}</span><strong class="g">${esc(r.total)}</strong></div>`).join('')}</div>
        <span class="att-pill ${done ? 'safe' : 'warn'}">${done ? `Won by ${esc((c.winners || []).map(w => entrant(c, w)?.name).join(' and ') || '?')}` : `Going on · ${esc(stageLabel(autoStage(c)))}`}</span></a>`; };
    return `<div class="st-bar"><span class="spacer"></span><button class="primary new-contest">New contest</button></div>
      <div class="contest-list">${all.map(card).join('') || `<section class="scr cs-empty"><h2 class="g">No contests yet</h2>
        <p class="muted">Any contest of skill in front of judges: a Talent Round, then three Action rounds. A Contest Circuit winner gets a Contest Ribbon; ${esc(C.RIBBONS_FOR_FESTIVAL)} enter the Grand Festival.</p></section>`}</div>`;
  }

  const STAGES = [['talent', 'Talent'], ['r0', 'Action 1'], ['r1', 'Action 2'], ['r2', 'Action 3'], ['results', 'Results']];
  const stageLabel = k => STAGES.find(x => x[0] === k)?.[1] || '';
  const talentDone = c => c.entrants.every(e => c.talent?.[e.eid]?.check && c.talent?.[e.eid]?.move);
  const roundDone = (c, i) => c.entrants.every(e => c.rounds[i]?.results?.[e.eid]);
  const stageDone = (c, k) => k === 'talent' ? talentDone(c) : k === 'results' ? c.status === 'done' : roundDone(c, +k.slice(1));
  function autoStage(c) {
    if (c.status === 'done') return 'results';
    if (!talentDone(c)) return 'talent';
    const i = c.rounds.findIndex((_, n) => !roundDone(c, n));
    return i < 0 ? 'results' : `r${i}`;
  }

  /** Whether anyone has rolled yet: from then on the setup shows as a line, with Edit to change it. */
  const started = c => Object.keys(c.talent || {}).length > 0 || c.rounds.some(r => Object.keys(r.results || {}).length);

  function contestPage(c) {
    const done = c.status === 'done';
    const st = K.standings(c);
    const cur = stage && STAGES.some(x => x[0] === stage) ? stage : autoStage(c);
    const mark = res => res ? `<span class="${res.pass ? 'ok-text' : 'neg'}">${res.pass ? '✓' : '✗'}</span> ${res.move ? `${esc(res.move)} ` : ''}${esc(res.total)}` : '';
    const dash = '<span class="muted">–</span>';
    // the current stage's column is where the rolling happens: each entrant's controls are in their own cell
    const talentCell = (e, r) => { const t = c.talent?.[e.eid] || {};
      if (cur === 'talent' && !done) return talentControls(c, e);
      return t.check || t.move ? `<strong>${esc(r.talent)}</strong> <span class="small muted">${[t.check ? `${esc(c.skill)} ${t.check.pass ? '✓' : '✗'}` : '', t.move ? `Move ${t.move.pass ? '✓' : '✗'}` : ''].filter(Boolean).join(' · ')}</span>` : dash; };
    const roundCell = (e, rd, i) => (cur === `r${i}` && !done ? roundControls(c, e, rd, i) : rd.results?.[e.eid] ? mark(rd.results[e.eid]) : dash);
    const table = `<table class="cs-table"><thead><tr class="lbl"><th>Entrant</th>${STAGES.slice(0, 4).map(([k, l]) => `<th class="${k === cur ? 'cur' : ''}">${l}</th>`).join('')}<th class="num">Points</th></tr></thead><tbody>
      ${st.map(r => { const e = entrant(c, r.eid);
        return `<tr class="${r.place === 1 && r.total ? 'lead' : ''}" data-eid="${esc(r.eid)}"><td><strong>${esc(r.name)}</strong><div class="small muted">${esc([e?.pokemonName, e?.npc ? 'rival' : ''].filter(Boolean).join(' · '))}</div></td>
          <td class="${cur === 'talent' ? 'cur' : ''}">${talentCell(e, r)}</td>
          ${c.rounds.map((rd, i) => `<td class="${cur === `r${i}` ? 'cur' : ''}" data-round="${i}">${roundCell(e, rd, i)}</td>`).join('')}
          <td class="num"><strong class="g">${esc(r.total)}</strong></td></tr>`; }).join('')}</tbody></table>`;
    const setupOpen = !done && (!started(c) || editSetup);
    return `<div class="st-bar contest-bar"><a class="key" href="#contests">← Contests</a><span class="spacer"></span>
        <div class="stage-seg" role="tablist">${STAGES.map(([k, l]) => `<button class="go-stage ${k === cur ? 'on' : ''}" data-s="${k}" role="tab" aria-selected="${k === cur}">${l}${stageDone(c, k) ? ' ✓' : ''}</button>`).join('')}</div></div>
      <div class="contest-dash one">
          <div class="scr cs-head"><div class="row wrap tight"><h1 class="g grow">${esc(c.title)}</h1>
              ${done ? '' : '<button class="key add-entrant">Add an entrant…</button>'}${done ? '<button class="key reopen">Reopen</button>' : ''}
              ${menu('⋯', '<button class="danger-text del-contest">Delete the contest</button>', { label: 'More', right: true })}</div>
            <div class="small">${esc([c.circuit ? 'Contest Circuit' : 'Contest', c.category, D.shortDate(c.gameDate || ''), c.hall].filter(Boolean).join(' · '))}${c.circuit ? ' · the winner earns a Contest Ribbon' : ''}</div>
            ${setupOpen ? `<form class="row wrap contest-set">
              <label class="small">Judges <input name="judges" type="number" min="1" max="9" class="pts" value="${esc(c.judges)}"></label>
              <label class="small">Talent Round DC <input name="talentDC" type="number" min="1" max="40" class="pts" value="${esc(c.talentDC)}"></label>
              <label class="small">Skill <select name="skill">${C.SKILLS.map(([n]) => `<option ${n === c.skill ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
              ${started(c) ? '<button type="button" class="link small setup-done">Done</button>' : ''}</form>`
            : `<div class="small">${esc(`${c.judges} judges · ${c.skill} · Talent DC ${c.talentDC}`)}${done ? '' : ' · <button class="link small setup-edit">Edit</button>'}</div>`}</div>
          <div class="scr cs-stage-bar ${done ? '' : 'live'}">${stageBar(c, cur, done, st)}</div>
          <div class="scr cs-points">${table}</div>
      </div>
      <datalist id="dl-contest-moves">${[...R.moves.keys()].map(n => `<option value="${esc(n)}">`).join('')}</datalist>`;
  }

  /** What this stage is, and its settings: one line above the scoreboard. */
  function stageBar(c, cur, done, st) {
    const scoring = `Each judge gives 1 point for each passing Talent roll, and each Action success is +1. ⚠️ The rules set no DCs or number of judges, and give no tie-break: the observers decide. ${c.circuit ? 'A formal Contest Circuit uses Flair.' : 'An informal contest can use any skill.'}`;
    if (cur === 'talent') return `<div class="row wrap tight"><span class="lbl">Talent Round</span><strong>${esc(c.skill)} and a Move, each against DC ${esc(c.talentDC)}</strong>
      ${help(`${c.skill} check by the trainer and a Move by the Pokemon, each against DC ${c.talentDC}. Each judge gives 1 point to each passing roll (${c.judges} a pass). Give Advantage or Disadvantage for a hyped or angry audience, advertising and the like. ${scoring}`)}</div>`;
    if (cur === 'results') return `<div class="row wrap tight"><span class="lbl">Results</span>
      ${done ? doneHtml(c) : `<span>${K.complete(c) ? 'Everyone has rolled.' : 'Not everyone has rolled everything yet.'} ${(() => { const top = K.leaders(c); return top.length > 1 ? 'A tie on points: the judges pick.' : top.length ? `${esc(entrant(c, top[0])?.name || '')} leads with ${st[0]?.total || 0} points.` : ''; })()}</span>
        <span class="spacer"></span><button class="primary decide">Decide the winner…</button>`}${help(scoring)}</div>`;
    const i = +cur.slice(1), r = c.rounds[i];
    return `<form class="row wrap tight round-set" data-round="${i}"><span class="lbl">Action round ${i + 1}</span>
        <label class="small">Theme or obstacle <input name="theme" maxlength="80" value="${esc(r.theme)}" placeholder="e.g. Cute, or a rain-soaked stage" ${done ? 'disabled' : ''}></label>
        <label class="small">Against <select name="mode" ${done ? 'disabled' : ''}><option value="dc" ${r.mode === 'dc' ? 'selected' : ''}>a DC</option><option value="die" ${r.mode === 'die' ? 'selected' : ''}>a die (an opponent)</option></select></label>
        ${r.mode === 'die' ? `<label class="small">Die <input name="die" maxlength="30" value="${esc(r.die)}" placeholder="d10! + 4" ${done ? 'disabled' : ''}></label>` : `<label class="small">DC <input name="dc" type="number" min="1" max="40" class="pts" value="${esc(r.dc)}" ${done ? 'disabled' : ''}></label>`}
        ${help(`A Move against ${r.mode === 'die' ? `the die${r.die ? ` (${r.die})` : ''}, rolled for each entrant` : `DC ${r.dc}`}, adding the trainer's ${c.skill} Skill Points. A repeated Move has Disadvantage; matching the theme can give Advantage, and clashing with it Disadvantage. Each success is +1 point. ${scoring}`)}</form>`;
  }

  /** One Advantage · none · Disadvantage switch for an entrant, for every roll they make in this stage. */
  const edgeSwitch = eid => { const v = edges[eid] || '';
    return `<span class="edge-seg" role="radiogroup" aria-label="Advantage or Disadvantage">${[['adv', 'Adv'], ['', '—'], ['dis', 'Dis']].map(([k, l]) => `<button type="button" class="edge ${v === k ? 'on' : ''}" data-edge="${k}" role="radio" aria-checked="${v === k}" title="${k === 'adv' ? 'Advantage' : k === 'dis' ? 'Disadvantage' : 'No edge'}">${l}</button>`).join('')}</span>`; };

  function talentControls(c, e) {
    const t = c.talent?.[e.eid] || {};
    return `<div class="cs-ctl">${edgeSwitch(e.eid)}
      <div class="row wrap tight">${t.check ? `<span class="small">${esc(c.skill)}:</span> ${resultText(t.check)}` : `<button class="small roll-check">Roll ${esc(c.skill)}</button>`}</div>
      <div class="row wrap tight">${t.move ? `<span class="small">Move:</span> ${resultText(t.move)}` : `${movePicker(e, 't-move')}<button class="small roll-tmove">Roll the Move</button>`}</div>
      ${t.check || t.move ? '<button class="link small redo-talent">Roll again</button>' : ''}</div>`;
  }
  function roundControls(c, e, r, i) {
    const res = r.results?.[e.eid];
    return `<div class="cs-ctl">${res ? `${resultText(res)} <button class="link small redo-round">Roll again</button>`
      : `${edgeSwitch(e.eid)}<div class="row wrap tight">${movePicker(e, 'r-move', c, i)}<button class="small roll-round">Roll</button></div>`}</div>`;
  }

  const resultText = r => (r ? `${r.move ? `${esc(r.move)}: ` : ''}<strong>${esc(r.total)}</strong> vs ${esc(r.vs)}${r.repeat ? ' (repeated: Disadvantage)' : ''} → <span class="badge ${r.pass ? 'safe' : 'muted'}">${r.pass ? 'pass' : 'fail'}</span>` : '');
  const movesOf = e => (e.pokemonId ? (camp.get('pokemon', e.pokemonId)?.moves || []).filter(Boolean) : e.moves || []);
  /** A move list, with the first move not used yet picked (a repeated Move has Disadvantage). */
  const movePicker = (e, cls, c = null, round = 0) => {
    if (e.npc) return '';
    const ms = movesOf(e);
    const fresh = c ? ms.find(m => !K.repeated(c, e.eid, m, round)) : ms[0];
    // no move on its sheet yet: a box the same size as the list, to type one in, so the row keeps its shape
    return ms.length ? `<select class="${cls} small cs-move" aria-label="Move">${ms.map(m => `<option value="${esc(m)}" ${m === fresh ? 'selected' : ''}>${esc(m)}${c && K.repeated(c, e.eid, m, round) ? ' (used)' : ''}</option>`).join('')}</select>` : `<input class="${cls} small cs-move" list="dl-contest-moves" placeholder="No move set: type one" aria-label="Move (none set on its sheet)">`;
  };

  function doneHtml(c) {
    const names = (c.winners || []).map(w => entrant(c, w)?.name).join(' and ');
    const w = c.winners?.length === 1 ? entrant(c, c.winners[0]) : null;
    const t = w?.trainerId ? camp.get('trainers', w.trainerId) : null;
    return `<p><strong>${esc(names || 'No winner')} won${c.winners?.length > 1 ? ' (a tie)' : ''}.</strong></p>
      ${c.circuit ? (c.ribbon ? `<p class="small">🎀 ${esc(t?.name || 'The winner')} has the Contest Ribbon (${(t?.ribbons || []).length}/${esc(C.RIBBONS_FOR_FESTIVAL)}).</p>`
        : t ? (canEdit(t) ? `<button class="primary give-ribbon">Give ${esc(t.name)} the Contest Ribbon</button>` : `<p class="small">${esc(t.name)}'s player (or the owner) can give the Contest Ribbon from here.</p>`)
        : '<p class="muted small">The winner has no sheet, so there is no ribbon to give.</p>') : ''}`;
  }

  // ---------------------------------------------------------------- a new contest
  function newContestDialog() {
    const ts = trainers().filter(t => teamOf(t.id).length);
    const m = modal('New contest', `<form class="form">
      <label>Name <input name="cname" maxlength="80" value="Contest" required></label>
      <div class="two"><label>Contest hall <select name="hall"><option value="">None</option>${halls().map(h => `<option value="${esc(h.id)}">${esc(h.services.contestHall)}, ${esc(h.name)}</option>`).join('')}</select></label>
        <label class="check"><input type="checkbox" name="circuit" checked> A Contest Circuit event (Flair; the winner gets a ribbon)</label></div>
      <label>Ribbon category <select name="category"><option value="">None</option>${RIBBON_KINDS.map(k => `<option>${k}</option>`).join('')}</select></label>
      <div class="two"><label>Judges <input name="judges" type="number" min="1" max="9" value="${esc(K.DEFAULTS.judges)}"></label><label>Talent Round DC <input name="talentDC" type="number" min="1" max="40" value="${esc(K.DEFAULTS.talentDC)}"></label></div>
      <fieldset><legend>Entrants</legend>${ts.map(t => `<div class="row wrap"><label class="check"><input type="checkbox" name="t" value="${esc(t.id)}" checked> ${esc(t.name)}</label>
        <label class="small">with <select name="p-${esc(t.id)}">${teamOf(t.id).map(p => `<option value="${esc(p.id)}">${esc(p.nickname || p.species)}</option>`).join('')}</select></label></div>`).join('') || '<p class="muted small">No trainer has a team yet.</p>'}
        <label>Rivals, one a line: name, their skill roll, their Move roll <textarea name="npcs" rows="3" placeholder="Rhea and Milcery, d8! + 3, d10! + 4"></textarea></label></fieldset>
      <p class="neg err" role="alert"></p><div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Start</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    f.onsubmit = async ev => {
      ev.preventDefault();
      const entrants = [];
      for (const i of f.querySelectorAll('input[name="t"]:checked')) {
        const t = camp.get('trainers', i.value), p = camp.get('pokemon', f[`p-${t.id}`].value);
        entrants.push({ eid: newId(), trainerId: t.id, name: t.name, pokemonId: p?.id || '', pokemonName: p ? p.nickname || p.species : '' });
      }
      for (const line of f.npcs.value.split('\n').map(s => s.trim()).filter(Boolean)) {
        const [name, check, move] = line.split(',').map(s => s.trim());
        try { roll(check || 'd6! + 2'); roll(move || 'd8! + 2'); } catch (err) { f.querySelector('.err').textContent = `${name}: ${err.message}`; return; }
        entrants.push({ eid: newId(), name, npc: { check: check || 'd6! + 2', move: move || 'd8! + 2' } });
      }
      if (entrants.length < 1) { f.querySelector('.err').textContent = 'Add at least one entrant.'; return; }
      const hall = f.hall.value ? camp.get('locations', f.hall.value) : null;
      const c = {
        id: newId(), title: f.cname.value.trim() || 'Contest', hallId: hall?.id || '', hall: hall ? `${hall.services.contestHall}, ${hall.name}` : '', category: f.category.value,
        gameDate: camp.today(), circuit: f.circuit.checked, skill: 'Flair', judges: Math.max(1, +f.judges.value || 3), talentDC: Math.max(1, +f.talentDC.value || 12),
        entrants, talent: {}, rounds: K.emptyRounds(), status: 'open', winners: [], ribbon: null, by: me, at: Date.now(),
      };
      await camp.put('contests', c, `Contest: ${c.title}`);
      m.close();
      ctx.go(`contests/${c.id}`);
    };
  }

  function addEntrantDialog() {
    const c = contest();
    const free = trainers().filter(t => teamOf(t.id).length && !c.entrants.some(e => e.trainerId === t.id));
    const m = modal('Add an entrant', `<form class="form">
      <label>A trainer <select name="tid"><option value="">None</option>${free.map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}</select></label>
      <label>Or a rival: name, skill roll, Move roll <input name="npc" placeholder="Rhea, d8! + 3, d10! + 4"></label>
      <p class="neg err" role="alert"></p><div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Add</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    f.onsubmit = async ev => {
      ev.preventDefault();
      let e = null;
      if (f.tid.value) { const t = camp.get('trainers', f.tid.value), p = teamOf(t.id)[0]; e = { eid: newId(), trainerId: t.id, name: t.name, pokemonId: p?.id || '', pokemonName: p ? p.nickname || p.species : '' }; }
      else if (f.npc.value.trim()) {
        const [name, check, move] = f.npc.value.split(',').map(s => s.trim());
        try { roll(check || 'd6! + 2'); roll(move || 'd8! + 2'); } catch (err) { f.querySelector('.err').textContent = err.message; return; }
        e = { eid: newId(), name, npc: { check: check || 'd6! + 2', move: move || 'd8! + 2' } };
      }
      if (!e) return;
      await change(x => { x.entrants.push(e); }, `Contest: ${e.name} enters`);
      m.close();
    };
  }

  // ---------------------------------------------------------------- rolling
  const edgeOf = v => ({ adv: v === 'adv' ? 1 : 0, dis: v === 'dis' ? 1 : 0 });
  function trainerOf(e) { return e.trainerId ? camp.get('trainers', e.trainerId) : null; }
  function pokemonOf(e) { return e.pokemonId ? camp.get('pokemon', e.pokemonId) : null; }

  async function rollCheck(eid, edge) {
    const c = contest(), e = entrant(c, eid);
    const base = e.npc ? e.npc.check : K.checkExpr(trainerOf(e), c.skill);
    const { adv, dis } = edgeOf(edge);
    const expr = K.withEdge(base, adv, dis);
    const r = logRoll(expr, `${c.title}: ${e.name}'s ${c.skill} check (Talent Round, DC ${c.talentDC})`);
    await change(x => { x.talent[eid] = { ...(x.talent[eid] || {}), check: { expr, total: r.total, vs: x.talentDC, pass: r.total >= x.talentDC, adv, dis } }; }, `Contest: ${e.name}'s ${c.skill} check`);
    toast(`${e.name}: ${formatResult(r)} vs DC ${c.talentDC}`);
  }

  function moveRollFor(c, e, move, addPoints) {
    if (e.npc) return addPoints ? `${e.npc.move}` : e.npc.move;
    const p = pokemonOf(e);
    return K.moveExpr(p, moveRow(move), addPoints);
  }

  async function rollTalentMove(eid, move, edge) {
    const c = contest(), e = entrant(c, eid);
    if (!e.npc && !move) { toast('Pick a Move.', { error: true }); return; }
    const { adv, dis } = edgeOf(edge);
    const expr = K.withEdge(moveRollFor(c, e, move, 0), adv, dis);
    const r = logRoll(expr, `${c.title}: ${e.name}${e.pokemonName ? `'s ${e.pokemonName}` : ''}${move ? `, ${move}` : ''} (Talent Round, DC ${c.talentDC})`);
    await change(x => { x.talent[eid] = { ...(x.talent[eid] || {}), move: { expr, move: move || '', total: r.total, vs: x.talentDC, pass: r.total >= x.talentDC, adv, dis } }; }, `Contest: ${e.name}'s Talent Round Move`);
    toast(`${e.name}: ${formatResult(r)} vs DC ${c.talentDC}`);
  }

  async function rollRound(i, eid, move, edge) {
    const c = contest(), e = entrant(c, eid), r0 = c.rounds[i];
    if (!e.npc && !move) { toast('Pick a Move.', { error: true }); return; }
    const t = trainerOf(e);
    const repeat = K.repeated(c, eid, move, i);
    const ed = edgeOf(edge);
    const dis = ed.dis + (repeat ? 1 : 0);
    const expr = K.withEdge(moveRollFor(c, e, move, e.npc ? 0 : +t?.skills?.[c.skill] || 0), ed.adv, dis);
    let vs = +r0.dc;
    if (r0.mode === 'die') {
      try { vs = logRoll(r0.die || 'd10!', `${c.title}: round ${i + 1}, the opposition against ${e.name}`).total; } catch (err) { toast(err.message, { error: true }); return; }
    }
    const r = logRoll(expr, `${c.title}: round ${i + 1}, ${e.name}${move ? `: ${move}` : ''}${r0.theme ? ` (theme: ${r0.theme})` : ''}${repeat ? ', repeated Move' : ''}`);
    await change(x => { x.rounds[i].results = { ...(x.rounds[i].results || {}), [eid]: { expr, move: move || '', total: r.total, vs, pass: r.total >= vs, adv: ed.adv, dis, repeat } }; }, `Contest: round ${i + 1}, ${e.name}`);
    toast(`${e.name}: ${formatResult(r)} vs ${vs}`);
  }

  function decideDialog() {
    const c = contest();
    const st = K.standings(c), top = K.leaders(c);
    const m = modal('Decide the winner', `<form class="form">
      ${K.complete(c) ? '' : '<p class="warn-text small">Not everyone has rolled everything yet.</p>'}
      <p>${top.length > 1 ? 'A tie on points: the judges pick (⚠️ the rules give no tie-break).' : `${esc(entrant(c, top[0])?.name || '')} leads with ${st[0]?.total || 0} points.`}</p>
      <label>Winner <select name="w">${st.map(r => `<option value="${esc(r.eid)}" ${r.eid === top[0] ? 'selected' : ''}>${esc(r.name)} (${esc(r.total)})</option>`).join('')}</select></label>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Decide</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    f.onsubmit = async ev => {
      ev.preventDefault();
      await change(x => { x.status = 'done'; x.winners = [f.w.value]; }, `Contest won by ${entrant(c, f.w.value)?.name}`);
      m.close();
    };
  }

  async function giveRibbon() {
    const c = contest(), w = entrant(c, c.winners[0]), t = camp.get('trainers', w.trainerId);
    if (!t || !canEdit(t) || c.ribbon) return;
    // the ribbon is named after its contest hall for now (as on the Progress tab)
    const loc = c.hallId ? camp.get('locations', c.hallId) : null;
    const h = String(loc?.services?.contestHall || '').trim();
    const name = loc && h ? (h.toLowerCase().includes(loc.name.toLowerCase()) ? h : `${loc.name} ${h}`) : (c.hall || `${c.title} Ribbon`);
    await camp.put('trainers', { ...t, ribbons: [...(t.ribbons || []), { name, hall: name, hallId: c.hallId || '', category: c.category || '', date: c.gameDate || camp.today() }] }, `${t.name}: a Contest Ribbon (${name})`);
    await change(x => { x.ribbon = { trainerId: t.id, at: Date.now() }; }, 'Contest: the ribbon is given');
    toast(`🎀 ${t.name} has ${(t.ribbons || []).length + 1} Contest Ribbon${(t.ribbons || []).length ? 's' : ''}.`);
  }

  // ---------------------------------------------------------------- events
  root.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    const li = b.closest('[data-eid]'), eid = li?.dataset.eid;
    const ri = b.closest('[data-round]')?.dataset.round;
    if (b.matches('.go-stage')) { stage = b.dataset.s; return draw(); }
    if (b.matches('.setup-edit')) { editSetup = true; return draw(); }
    if (b.matches('.setup-done')) { editSetup = false; return draw(); }
    if (b.matches('.new-contest')) return newContestDialog();
    if (b.matches('.add-entrant')) return addEntrantDialog();
    if (b.matches('.decide')) return decideDialog();
    if (b.matches('.give-ribbon')) { b.disabled = true; return giveRibbon(); }
    if (b.matches('.reopen')) return change(x => { x.status = 'open'; }, 'Contest reopened');
    if (b.matches('.del-contest')) {
      if (!await confirmBox('Delete the contest', 'Delete this contest? Its rolls stay in the roll log, and a ribbon already given stays on the sheet.', { yes: 'Delete', danger: true })) return;
      await camp.del('contests', id, 'Contest deleted');
      return ctx.go('contests');
    }
    if (!eid) return;
    if (b.matches('.edge')) { edges[eid] = b.dataset.edge; return draw(); }
    if (b.matches('.roll-check')) { b.disabled = true; return rollCheck(eid, edges[eid]); }
    if (b.matches('.roll-tmove')) { b.disabled = true; return rollTalentMove(eid, li.querySelector('.t-move')?.value.trim() || '', edges[eid]); }
    if (b.matches('.redo-talent')) return change(x => { delete x.talent[eid]; }, 'Contest: Talent Round rolled again');
    if (b.matches('.roll-round') && ri !== undefined) { b.disabled = true; return rollRound(+ri, eid, (li.querySelector('.r-move')?.value || '').replace(/ \(used\)$/, '').trim(), edges[eid]); }
    if (b.matches('.redo-round') && ri !== undefined) return change(x => { delete x.rounds[+ri].results[eid]; }, 'Contest: rolled again');
  });
  root.addEventListener('change', async e => {
    const f = e.target.closest('form');
    if (f?.matches('.contest-set')) return change(x => { x.judges = Math.max(1, +f.judges.value || 1); x.talentDC = Math.max(1, +f.talentDC.value || 1); x.skill = f.skill.value; }, 'Contest: settings');
    if (f?.matches('.round-set')) {
      const i = +f.closest('[data-round]').dataset.round;
      return change(x => { const r = x.rounds[i]; r.theme = f.theme.value.trim(); r.mode = f.mode.value; if (f.dc) r.dc = Math.max(1, +f.dc.value || 1); if (f.die) r.die = f.die.value.trim(); }, `Contest: round ${i + 1}`);
    }
  });

  draw();
  loadData();
  return { update(coll) { if (['contests', 'trainers', 'pokemon'].includes(coll)) draw(); } };
}
