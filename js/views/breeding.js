// Breeding, eggs, and buying and selling Pokemon and eggs (feature 32). The rules are in breeding.js.
//
// #breeding                one of your trainers (or the first trainer)
// #breeding/<trainer id>   that trainer
//
// A trainer's Eggs show on their Team sheet too. Only the trainer's player and the campaign owner
// can breed, hatch, buy or sell for a trainer (firestore.rules: eggs and breeding carry an owner,
// like the sheets). Money goes through the ledger, so the Bag's history shows every purchase and sale.
import { esc, modal, confirmBox, toast } from '../ui.js';
import { newId } from '../backend.js';
import { roll, formatResult } from '../dice.js';
import { load as loadRules } from '../rules.js';
import * as C from '../characters.js';
import * as D from '../days.js';
import * as E from '../encounters.js';
import * as B from '../breeding.js';
import { weekOf } from '../marts.js';
import { applyActivity, spentDay } from '../activities.js';
import { typeFill } from '../icons.js';
import { avatar } from '../sprites.js';

export function mount(root, ctx, param = '', { embed = false } = {}) {
  const camp = ctx.campaign;
  const me = camp.me.email;
  const setting = camp.record.config?.dex || (camp.record.setting === 'standard' ? 'standard' : 'tasmere');
  const tera = () => C.teraOn(camp);
  const dex = new Map();
  let rows = [];
  let noRules = false;
  const state = { shop: 'buy', what: 'egg' };

  const trainers = () => camp.all('trainers').sort((a, b) => (b.owner === me) - (a.owner === me) || String(a.name ?? '').localeCompare(String(b.name ?? '')));
  const pick = () => camp.get('trainers', param) || trainers()[0] || null;
  const pokemonOf = tid => camp.all('pokemon').filter(p => p.trainerId === tid).sort((a, b) => (a.place === 'box') - (b.place === 'box') || (a.order ?? 0) - (b.order ?? 0));
  const eggsOf = tid => camp.all('eggs').filter(e => e.trainerId === tid).sort((a, b) => (a.hatchOn || '9').localeCompare(b.hatchOn || '9') || (a.at || 0) - (b.at || 0));
  const canEdit = rec => camp.isOwner || rec?.owner === me;
  const pkName = p => (p ? p.nickname || p.species || 'Pokemon' : 'a Pokemon no longer here');
  const sym = p => ({ Female: '♀', Male: '♂' }[p?.gender] || '');
  const money = t => C.holdings(camp.all('ledger'), t.id).money;
  const today = () => camp.today();
  const row = s => dex.get(s) || null;
  const datalist = () => `<datalist id="dl-breed-species">${[...dex.keys()].sort().map(n => `<option value="${esc(n)}">`).join('')}</datalist>`;

  loadRules(camp).then(data => {
    for (const e of data.entries) if (e.kind === `pokemon-${setting}`) dex.set(e.name, e.row);
    rows = [...dex.values()];
    draw();
  }).catch(() => { noRules = true; draw(); });

  // ---------------------------------------------------------------- drawing
  function draw() {
    const a = document.activeElement;
    if (a && root.contains(a) && a.matches('input:not([type=checkbox]):not([type=radio]), textarea')) return;
    const t = pick();
    if (!t) { root.innerHTML = '<section class="card"><h1>Breeding and eggs</h1><p>No trainers yet. Add one on the <a href="#team">Team screen</a>.</p></section>'; return; }
    const edit = canEdit(t);
    root.innerHTML = `<div class="breed-dash ${embed ? 'embed' : ''}">
      ${embed ? '' : `<div class="dash-tabs"><a class="tab back-tab" href="#team/${esc(t.id)}">← ${esc(t.name)}</a><span class="tab on">Breeding</span></div>`}
      <section class="scr bd-head"><h1>Breeding and eggs</h1>
        ${embed ? '' : `<label class="small">Trainer <select class="pick-trainer">${trainers().map(x => `<option value="${esc(x.id)}" ${x.id === t.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>`}
        <span class="spacer"></span><span class="lcd money-lcd small"><span class="lbl">Money</span> <strong class="g">P${money(t).toLocaleString()}</strong></span>
        ${edit ? '' : '<span class="small muted">Only their player or the campaign owner can act for this trainer.</span>'}
        ${noRules ? '<p class="warn-text small">This campaign has no rules data yet, so the dex (egg groups, Egg Cycles, prices) isn\'t available. Load it on the Campaigns screen.</p>' : ''}</section>
      <div class="scr bd-col bd-main">
        <div class="bd-pairs">${pairsHtml(t, edit) || '<div class="lbl">Breeding pairs</div><p class="muted small">Needs the rules data (egg groups) from the Campaigns screen.</p>'}</div>
        <div class="bd-eggs">${eggsHtml(t, edit)}</div>
        <details class="bd-how"><summary class="small">How breeding works</summary><ul class="small">
          <li>A pair is a female with at least ${esc(B.MOTHER_MIN)} Friendship and a male on the team with more than ${esc(B.FATHER_MORE_THAN)} who shares an egg group with her. Pairs come from the team: there is nothing to add by hand (Rules/04).</li>
          <li>Each week every pair rolls 1d20: DC 20, or DC 15 after a Downtime Day together.</li>
          <li>An Egg hatches after its species' Egg Cycle. A hatched Pokemon can battle and be trained ${esc(B.READY_EXPR)} days later.</li>
          <li>Buying and selling is with a professional breeder. Anything not paid for is rolled. Money goes through the Bag's ledger, and a bought Pokemon gets a sheet.</li></ul></details>
      </div>
      <div class="scr bd-col bd-shop">${shopHtml(t, edit)}</div>
    </div>`;
  }

  function eggsHtml(t, edit) {
    const all = eggsOf(t.id);
    const live = all.filter(e => e.status === 'egg'), past = all.filter(e => e.status !== 'egg');
    const now = today();
    const prog = e => {
      if (!e.hatchOn || !e.laid) return 0;
      const total = Math.max(1, D.daysBetween(e.laid, e.hatchOn)), gone = D.daysBetween(e.laid, now);
      return Math.max(0, Math.min(100, Math.round(gone / total * 100)));
    };
    const when = e => {
      if (!e.species) return '<span class="warn-text">Species not known yet: set it to hatch</span>';
      if (!e.hatchOn) return '<span class="warn-text">No hatch date</span>';
      const n = D.daysBetween(now, e.hatchOn);
      return n <= 0 ? '<span class="ok-text">Ready to hatch</span>' : `Hatches on ${esc(D.shortDate(e.hatchOn))} (in ${n} day${n > 1 ? 's' : ''})`;
    };
    const title = e => e.source === 'bred' && e.mother ? `Egg from ${esc(e.mother.nickname || e.mother.species)}${e.father ? ` and ${esc(e.father.nickname || e.father.species)}` : ''}`
      : `${esc({ bought: 'Egg bought', found: 'Egg found' }[e.source] || 'Egg')}`;
    const from = e => [`${esc({ bred: 'Laid', bought: 'Bought', found: 'Found' }[e.source] || 'Got')} ${esc(D.shortDate(e.laid))}`,
      e.cycle ? `${e.cycle}-day cycle` : '', e.species ? `${esc(e.species)}${e.speciesGuessed ? ' ⚠️' : ''}` : 'species unknown',
      e.price ? `paid P${e.price.toLocaleString()}` : ''].filter(Boolean).join(' · ');
    const card = e => `<article class="egg-card ${B.canHatch(e, now) ? 'ready' : ''}">
      <span class="egg-shell" aria-hidden="true"></span>
      <span class="grow egg-body"><strong>${title(e)}</strong><span class="small muted">${from(e)}</span>
        <span class="egg-bar"><span style="width:${prog(e)}%"></span></span>
        <span class="small egg-when">${when(e)}</span>
        ${e.notes ? `<span class="small muted">${esc(e.notes)}</span>` : ''}
        ${edit ? `<span class="egg-keys">${B.canHatch(e, now) ? `<button class="primary hatch" data-id="${esc(e.id)}">Hatch</button>` : ''}
          <button class="key edit-egg" data-id="${esc(e.id)}">Edit</button><button class="key sell-egg" data-id="${esc(e.id)}">Sell</button></span>` : ''}</span></article>`;
    const pastLi = e => `<li class="small">${esc(e.species || 'Egg')}: ${e.status === 'hatched'
      ? `hatched ${esc(D.shortDate(e.hatchedOn))}${camp.get('pokemon', e.pokemonId) ? ` (<a href="#team/${esc(t.id)}">${esc(pkName(camp.get('pokemon', e.pokemonId)))}</a>)` : ''}`
      : `sold ${esc(D.shortDate(e.soldOn))} for P${(+e.soldFor || 0).toLocaleString()}`}</li>`;
    return `<div class="lbl">Eggs · ${live.length}</div>
      ${live.map(card).join('') || '<p class="muted small">No Eggs.</p>'}
      ${past.length ? `<details><summary class="small">Hatched and sold (${past.length})</summary><ul class="plain">${past.map(pastLi).join('')}</ul></details>` : ''}`;
  }

  function checkState(t) {
    const doc = camp.get('breeding', t.id);
    const checks = doc?.checks || [];
    const week = weekOf(today());
    const done = checks.find(c => c.week === week) || null;
    const last = checks.length ? Math.max(...checks.map(c => c.at || 0)) : 0;
    return { doc, week, done, downtime: B.downtimeFor(camp.all('activities'), t.id, last) };
  }

  function pairsHtml(t, edit) {
    if (!dex.size) return '';
    const team = pokemonOf(t.id);
    const { pairs, notes } = B.breedingPairs(team, row);
    const st = checkState(t);
    const groups = p => B.eggGroups(row(p.species)).join(', ') || 'none';
    const mono = p => { const info = C.speciesInfo(row(p.species)); return avatar({ species: p.species, gender: p.gender, label: pkName(p), bg: typeFill(info?.types || []), cls: 'sh' }); };
    const dt = st.downtime ? { m: camp.get('pokemon', st.downtime.motherId), f: camp.get('pokemon', st.downtime.fatherId) } : null;
    const pairCard = pr => {
      const chk = B.checkFor(pr, st.downtime);
      const early = B.earliestStage(pr.mother.species, rows);
      return `<article class="pair-card ${chk.downtime ? 'on' : ''}">
        <div class="pair-head">${mono(pr.mother)}<span class="pair-x">×</span>${mono(chk.father)}
          <span class="grow"><strong>${esc(pkName(pr.mother))} ${sym(pr.mother)} × ${esc(pkName(chk.father))} ${sym(chk.father)}</strong>
            <span class="small muted">${esc(groups(pr.mother))} egg group · ${B.friendshipOf(pr.mother)} and ${B.friendshipOf(chk.father)} Friendship</span></span></div>
        <div class="pair-foot"><span class="grow small ${chk.downtime ? 'ok-text' : 'warn-text'}">${chk.downtime ? '✓ Downtime Day together: DC 15' : 'No Downtime Day yet this week: DC 20'}</span>
          ${edit && !st.done ? `<button class="key downtime" data-m="${esc(pr.mother.id)}">${chk.downtime ? 'Change the day' : 'Plan a day…'}</button>` : ''}</div>
        <div class="small muted">The Egg would hold ${esc(early.species)}${early.guessed ? ' (⚠️ the standard Pokedex doesn\'t name evolutions: check it\'s the earliest stage)' : ''}.</div></article>`;
    };
    const results = st.done ? `<div class="lcd small">This week's check is done: ${st.done.pairs.map(x => `${esc(pkName(camp.get('pokemon', x.motherId)))} rolled ${x.roll} vs DC ${x.dc}${x.eggId ? ' <strong>an Egg!</strong>' : ''}`).join('; ') || 'no pairs'}.</div>` : '';
    return `<div class="lbl-row"><span class="lbl">Breeding pairs · ${pairs.length}</span><span class="lbl">Week of ${esc(D.shortDate(st.week))}</span></div>
      ${!st.done && pairs.length ? `<div class="due-note small"><strong>This week's check is due.</strong> Each pair rolls 1d20${dt ? `; ${esc(pkName(dt.m))} and ${esc(pkName(dt.f))} had a Downtime Day together (DC 15)` : ''}.
        ${edit ? '<button class="primary weekly">Roll this week\'s check</button>' : ''}</div>` : ''}
      ${results}
      ${pairs.map(pairCard).join('') || '<p class="muted small">No Breeding Pairs on the team.</p>'}
      ${notes.length ? `<details><summary class="small">Females not in a pair (${notes.length})</summary><ul class="plain small">${notes.map(n => `<li>${esc(pkName(n.p))} (${esc(n.p.species)}): ${esc(n.why)}</li>`).join('')}</ul></details>` : ''}`;
  }

  function shopHtml(t, edit) {
    const sell = state.shop === 'sell', found = state.shop === 'found';
    const opts = found ? [['egg', 'An Egg']] : sell ? [['pk', 'A Pokemon'], ['egg', 'An Egg']] : [['egg', 'An Egg'], ['pk', 'A Pokemon']];
    const what = opts.some(o => o[0] === state.what) ? state.what : opts[0][0];
    const go = found ? 'Add a found Egg…' : sell ? (what === 'pk' ? 'Sell a Pokemon…' : 'Sell an Egg…') : (what === 'pk' ? 'Buy a Pokemon…' : 'Buy an Egg…');
    const cls = found ? 'found-egg' : sell ? (what === 'pk' ? 'sell-pk' : 'sell-egg-pick') : (what === 'pk' ? 'buy-pk' : 'get-egg');
    const live = eggsOf(t.id).filter(e => e.status === 'egg');
    const off = !edit || (what === 'pk' && !sell && !dex.size) || (sell && what === 'pk' && !pokemonOf(t.id).length) || (sell && what === 'egg' && !live.length);
    return `<div class="lbl">Buy and sell</div>
      <div class="seg three">${[['buy', 'Buy'], ['sell', 'Sell'], ['found', 'Found']].map(([k, l]) => `<button class="key shop-mode ${state.shop === k ? 'on' : ''}" data-m="${k}" aria-pressed="${state.shop === k}">${l}</button>`).join('')}</div>
      <label class="stack"><span class="lbl">What</span><select class="shop-what">${opts.map(([k, l]) => `<option value="${k}" ${k === what ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      ${sell && what === 'egg' && live.length ? `<label class="stack"><span class="lbl">Which Egg</span><select class="shop-egg">${live.map(e => `<option value="${esc(e.id)}">${esc(e.species || 'Unknown Egg')} · ${esc(D.shortDate(e.laid))}</option>`).join('')}</select></label>` : ''}
      ${found ? '<div class="tile small">For an Egg received without payment: found in the wild, a gift, or a reward. Nothing is charged.</div>'
        : `<div class="tile small"><div class="lbl-row"><span>Prices</span><strong>From the Rules/04 tables</strong></div><div class="lbl-row"><span>${esc(t.name)} has</span><strong>P${money(t).toLocaleString()}</strong></div></div>`}
      <button class="primary wide-btn ${cls}" ${off ? 'disabled' : ''}>${go}</button>`;
  }

  // ---------------------------------------------------------------- shared helpers
  /** Rolls with the dice log, as encounters do: one roll-log entry for the lot. */
  async function logged(why, fn) {
    const rec = E.recorder(roll);
    const out = fn(rec.d);
    if (rec.rolls.length) {
      await camp.addRoll({ expr: rec.rolls.map(x => `d${x.sides}`).join(', '), result: { terms: rec.rolls.map(x => x.r.terms[0]), total: rec.rolls[rec.rolls.length - 1].r.total }, why });
    }
    return out;
  }
  async function pay(t, amount, reason, note) {
    await camp.put('ledger', { id: newId(), at: Date.now(), by: me, gameDate: today(), holder: t.id, item: '', qty: 0, money: amount, reason, note });
  }
  async function addToDex(t, species) {
    const fresh = camp.get('trainers', t.id);
    const d = fresh.dex || { seen: [], caught: [] };
    if ((d.caught || []).includes(species)) return;
    await camp.put('trainers', { ...fresh, dex: { seen: [...new Set([...(d.seen || []), species])], caught: [...(d.caught || []), species] } }, `Pokedex: ${species}`);
  }
  const placeFor = t => (pokemonOf(t.id).filter(p => p.place !== 'box').length < 6 ? 'team' : 'box');
  const regionSelect = (name = 'region') => `<label>Home region <select name="${name}">${B.REGIONS.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label>`;

  // ---------------------------------------------------------------- the weekly check
  async function weekly(t) {
    const st = checkState(t);
    if (st.done) { toast('This week\'s check is already done.'); return; }
    const { pairs } = B.breedingPairs(pokemonOf(t.id), row);
    if (!pairs.length) return;
    const results = [], laid = [];
    for (const pr of pairs) {
      const chk = B.checkFor(pr, st.downtime);
      const r = roll('1d20');
      await camp.addRoll({ expr: '1d20', result: r, why: `${t.name}: weekly breeding check, ${pkName(pr.mother)} and ${pkName(chk.father)} (DC ${chk.dc}${chk.downtime ? ', after a Downtime Day' : ''})` });
      let eggId = null;
      if (r.total >= chk.dc) {
        const stage = B.earliestStage(pr.mother.species, rows);
        const egg = B.newEgg({ species: stage.species, guessed: stage.guessed, iso: today(), cycle: B.eggCycle(row(stage.species)),
          mother: { id: pr.mother.id, species: pr.mother.species }, father: { id: chk.father.id, species: chk.father.species } });
        eggId = newId();
        await camp.put('eggs', { ...egg, id: eggId, owner: t.owner, trainerId: t.id, by: me, at: Date.now() }, `${t.name}: an Egg from ${pkName(pr.mother)} and ${pkName(chk.father)}`);
        laid.push(stage.species);
      }
      results.push({ motherId: pr.mother.id, fatherId: chk.father.id, roll: r.total, dc: chk.dc, eggId, downtime: chk.downtime });
    }
    const doc = camp.get('breeding', t.id) || { id: t.id, owner: t.owner, trainerId: t.id, checks: [] };
    doc.owner = t.owner;
    doc.checks = [...(doc.checks || []), { week: st.week, date: today(), at: Date.now(), pairs: results }];
    await camp.put('breeding', doc, `${t.name}: weekly breeding check`);
    toast(laid.length ? `An Egg! ${laid.length > 1 ? `${laid.length} Eggs: ` : ''}${laid.join(', ')}.` : `No Eggs this week (${results.map(x => x.roll).join(', ')}).`);
  }

  function downtimeDialog(t, motherId) {
    const { pairs } = B.breedingPairs(pokemonOf(t.id), row);
    const pr = pairs.find(x => x.mother.id === motherId);
    if (!pr) return;
    const night = spentDay(camp, t.id, today());
    const m = modal('Downtime Day with a Breeding Pair', `<form class="form">
      <p class="small">${esc(t.name)} takes ${esc(pkName(pr.mother))} and a partner somewhere they can relax, on ${esc(D.shortDate(today()))}. Their next weekly check is DC 15, and an Egg from it is guaranteed to be from this partner. Downtime Days don't stack: the latest one before the check counts.</p>
      ${night ? '<p class="note warn-note small">This trainer already spent today, so this is a night activity: at the end of the day they gain 1 Fatigue instead of resting.</p>' : ''}
      <label>Partner <select name="f">${pr.mates.map(x => `<option value="${esc(x.id)}" ${x.id === pr.father.id ? 'selected' : ''}>${esc(pkName(x))} (${esc(x.species)}, ${B.friendshipOf(x)} Friendship)</option>`).join('')}</select></label>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Spend the day</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    f.onsubmit = async e => {
      e.preventDefault();
      const father = camp.get('pokemon', f.f.value);
      await applyActivity(camp, { trainer: t, type: 'breeding', night, note: `${pkName(pr.mother)} and ${pkName(father)}`, extra: { motherId: pr.mother.id, fatherId: father.id } });
      m.close();
      toast('Downtime Day recorded. It shows on the Calendar, where it can be taken back.');
    };
  }

  // ---------------------------------------------------------------- hatching
  async function hatch(t, egg) {
    const r0 = row(egg.species);
    if (!r0) { toast(`${egg.species} isn't in the dex. Edit the Egg's species first.`, { error: true }); return; }
    const ok = await confirmBox('Hatch the Egg', `Hatch ${egg.species}? It's rolled up like any new Pokemon (Rules/04), at Rank 1, and joins ${t.name}'s ${placeFor(t)}.`, { yes: 'Hatch it' });
    if (!ok) return;
    const { wild, log } = await logged(`${t.name}'s Egg hatched: ${egg.species}`, d => E.generate(r0, 1, d, { tera: tera() }));
    const ready = roll(B.READY_EXPR);
    await camp.addRoll({ expr: B.READY_EXPR, result: ready, why: `${egg.species} (hatched): days until it can battle and be trained` });
    const readyOn = D.addDays(today(), ready.total);
    const pk = { id: newId(), ...E.toSheet(wild, t, { friendship: B.READY_FRIENDSHIP, place: placeFor(t), heal: true }) };
    pk.readyOn = readyOn;
    pk.hatchedFrom = egg.id;
    pk.notes = [pk.notes, `Hatched ${D.shortDate(today())}${egg.mother ? ` (${egg.mother.species}${egg.father ? ` × ${egg.father.species}` : ''})` : ''}. Can battle and be trained from ${D.shortDate(readyOn)}.`].filter(Boolean).join(' ');
    await camp.put('pokemon', pk, `${t.name}'s Egg hatched: ${egg.species}`);
    await camp.put('eggs', { ...camp.get('eggs', egg.id), status: 'hatched', pokemonId: pk.id, hatchedOn: today(), readyOn }, `Hatched: ${egg.species}`);
    await addToDex(t, egg.species);
    const m = modal(`${egg.species} hatched!`, `<p>It joined ${esc(t.name)}'s ${esc(pk.place)}. It can battle and be trained from <strong>${esc(D.shortDate(readyOn))}</strong> (${esc(formatResult(ready))}).</p>
      <ul class="small">${log.map(l => `<li>${esc(l)}</li>`).join('')}</ul>
      <div class="row end"><a class="button-like" href="#team/${esc(t.id)}">Open the sheet</a><button class="primary ok">OK</button></div>`);
    m.el.querySelector('.ok').onclick = m.close;
  }

  function editEgg(t, egg) {
    const m = modal('Edit the Egg', `<form class="form">${datalist()}
      <label>Species <input name="species" list="dl-breed-species" placeholder="Type a species…" value="${esc(egg.species)}" autocomplete="off" maxlength="60"></label>
      <label>Hatches on <input type="date" name="hatchOn" value="${esc(egg.hatchOn)}"></label>
      <p class="small muted cycle-hint"></p>
      <label>Notes <input name="notes" value="${esc(egg.notes || '')}" maxlength="140"></label>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary">Save</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    const hint = () => {
      const c = B.eggCycle(row(f.species.value.trim()));
      f.querySelector('.cycle-hint').innerHTML = c ? `${esc(f.species.value)}: Egg Cycle ${c} days, so from ${esc(D.shortDate(egg.laid))} it hatches ${esc(D.shortDate(D.addDays(egg.laid, c)))}. <button type="button" class="link use-cycle">Use that date</button>` : '';
      f.querySelector('.use-cycle')?.addEventListener('click', () => { f.hatchOn.value = D.addDays(egg.laid, c); });
    };
    f.species.addEventListener('change', hint); hint();
    f.onsubmit = async e => {
      e.preventDefault();
      const species = f.species.value.trim();
      if (species && dex.size && !row(species)) { toast(`${species} isn't in the dex.`, { error: true }); return; }
      const cur = camp.get('eggs', egg.id);
      await camp.put('eggs', { ...cur, species, speciesGuessed: species === cur.species ? cur.speciesGuessed : false, hatchOn: f.hatchOn.value, notes: f.notes.value.trim() }, `Egg: ${species || 'unknown'}`);
      m.close();
    };
  }

  // ---------------------------------------------------------------- buying and selling
  function buyPokemonDialog(t) {
    const m = modal('Buy a Pokemon', `<form class="form buy-form">${datalist()}
      <label>Species <input name="species" list="dl-breed-species" placeholder="Type a species…" required autocomplete="off" maxlength="60"></label>
      <p class="small muted sp-info"></p>
      <label class="base-wrap" hidden>Base price (no listed price for this rarity: agree one) <input type="number" name="base" min="0" step="100"></label>
      ${regionSelect()}
      <label>Nature <select name="nature"><option value="">Rolled</option>${Object.keys(C.NATURES).sort().map(n => `<option>${esc(n)}</option>`).join('')}</select></label>
      <label>Ability <select name="ability"><option value="">Rolled</option></select></label>
      <label>Egg move <select name="eggMove"><option value="none">Rolled (91+ on d100 each)</option><option value="random">A random egg move (×2)</option><option value="specific">A specific egg move (×4)</option></select></label>
      <label class="egg-name" hidden>Which egg move <input name="eggName" maxlength="40"></label>
      <label>Size <select name="size"><option value="random">Rolled</option>${['Pygmy', 'Below Average', 'Above Average', 'Alpha', 'King'].map(s => `<option>${s}</option>`).join('')}</select></label>
      <label>Gender <select name="gender"><option value="">Rolled</option><option>Female</option><option>Male</option></select></label>
      ${tera() ? '<label>Tera Type <select name="tera"><option value="">Rolled</option></select></label>' : ''}
      <label>Rank <input type="number" name="rank" min="1" max="10" value="1"></label>
      <p class="muted small">🏠 A bought Pokemon is Rank 1 unless the table agrees otherwise (Rules/04).</p>
      <label>Agreed multiplier (lineage) <input type="number" name="times" min="1" step="0.5" value="1"></label>
      <p class="price"></p>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary go">Buy</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    let info = null;
    const opts = () => {
      const ab = f.ability.value;
      const teraV = f.tera?.value || '';
      return {
        rarity: info?.rarity, base: +f.base.value, region: f.region.value, nature: !!f.nature.value,
        ability: !ab ? 'random' : ab === info?.hidden ? 'hidden' : 'specific', eggMove: f.eggMove.value, size: f.size.value,
        gender: !!f.gender.value, teraSpecific: !!teraV && info?.types.includes(teraV), teraUncommon: !!teraV && !info?.types.includes(teraV), times: +f.times.value || 1,
      };
    };
    const refresh = () => {
      const r = row(f.species.value.trim());
      const was = info?.name;
      info = r ? C.speciesInfo(r) : null;
      if (info?.name !== was) {
        f.ability.innerHTML = '<option value="">Rolled</option>' + (info ? info.abilities.map(a => `<option value="${esc(a)}">${esc(a)}${a === info.hidden ? ' (Hidden, ×3)' : ' (×1.5)'}</option>`).join('') : '');
        if (f.tera) f.tera.innerHTML = '<option value="">Rolled</option>' + C.TYPES.map(ty => `<option>${ty}</option>`).join('');
      }
      const genderless = info && /genderless|unknown|none/i.test(info.gender);
      f.gender.disabled = !!genderless; if (genderless) f.gender.value = '';
      f.querySelector('.sp-info').textContent = info ? `${info.name}: ${info.rarity || 'no rarity'} · ${info.types.join('/')} · gender ${info.gender || '?'}` : (f.species.value ? 'Not in the dex.' : '');
      const tier = B.priceRarity(info?.rarity);
      f.querySelector('.base-wrap').hidden = !info || !!tier;
      f.querySelector('.egg-name').hidden = f.eggMove.value !== 'specific';
      const p = B.buyPokemonPrice(opts());
      const have = money(t);
      f.querySelector('.price').innerHTML = !info ? '' : p.total === null
        ? `<span class="warn-text">${esc(info.rarity || 'This rarity')} has no listed price (🏠 Special, Pseudo and Fossil Pokemon sell for an agreed base price, Rules/04). Type the agreed base price to go ahead.</span>`
        : `Price: <strong>P${p.total.toLocaleString()}</strong> <span class="small muted">(${esc(B.partsText(p))})</span>${p.total > have ? `<br><span class="warn-text small">${esc(t.name)} has P${have.toLocaleString()}.</span>` : ''}${tera() && (opts().teraSpecific || opts().teraUncommon) ? '<br><span class="small muted">⚠️ The Tera Type prices are "Paldean-Only" in Rules/04: the table decides if they apply.</span>' : ''}`;
      f.querySelector('.go').disabled = !info || p.total === null || p.total > have;
    };
    f.addEventListener('input', refresh); f.addEventListener('change', refresh); refresh();
    f.onsubmit = async e => {
      e.preventDefault();
      const p = B.buyPokemonPrice(opts());
      if (!info || p.total === null) return;
      const o = opts();
      const rank = Math.max(1, Math.min(10, +f.rank.value || 1));
      const { wild } = await logged(`${t.name} bought ${info.name} from a breeder: the rolls for what wasn't paid for`, d => E.generate(row(info.name), rank, d, { tera: tera() }));
      if (f.nature.value) wild.nature = f.nature.value;
      if (f.ability.value) wild.ability = f.ability.value;
      if (o.size !== 'random') wild.size = o.size;
      if (f.gender.value) wild.gender = f.gender.value;
      if (f.tera?.value) wild.teraType = f.tera.value;
      if (o.eggMove !== 'none') wild.eggMoves = Math.max(1, +wild.eggMoves || 0);
      wild.maxHealth = C.pokemonMaxHealth(wild); wild.health = wild.maxHealth;
      const pk = { id: newId(), ...E.toSheet(wild, t, { friendship: C.STARTING_FRIENDSHIP.roleplay, place: placeFor(t), heal: true }) };
      pk.notes = [pk.notes, o.eggMove === 'specific' && f.eggName.value.trim() ? `Egg move: ${f.eggName.value.trim()}.` : '', `Bought from a breeder for P${p.total.toLocaleString()}, ${D.shortDate(today())}.`].filter(Boolean).join(' ');
      await pay(t, -p.total, 'bought', `Bought ${info.name} (Pokemon) from a breeder`);
      await camp.put('pokemon', pk, `${t.name} bought ${info.name}`);
      await addToDex(t, info.name);
      m.close();
      toast(`${info.name} joined ${t.name}'s ${pk.place} for P${p.total.toLocaleString()}. Open the sheet to name it and pick its moves.`);
    };
  }

  function eggDialog(t, how = 'bought') {
    const m = modal(how === 'found' ? 'Add a found Egg' : 'Buy or add an Egg', `<form class="form">${datalist()}
      <label>How <select name="source"><option value="bought" ${how === 'bought' ? 'selected' : ''}>Bought from a breeder</option><option value="found" ${how === 'found' ? 'selected' : ''}>Found or given (no payment)</option></select></label>
      <label>Species <input name="species" list="dl-breed-species" autocomplete="off" maxlength="60" placeholder="Blank if nobody knows yet"></label>
      <p class="small muted sp-info"></p>
      <label>Hatches in (days) <input type="number" name="days" min="0" max="200"></label>
      <div class="bought-only">
        <label class="check"><input type="checkbox" name="matching" checked> Matching parent species (paid for by its rarity)</label>
        ${regionSelect()}
        <label>Agreed multiplier (lineage) <input type="number" name="times" min="1" step="0.5" value="1"></label>
        <p class="price"></p>
      </div>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="primary go">Add the Egg</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    let lastSp = null;
    const refresh = () => {
      const sp = f.species.value.trim(), r = row(sp), info = r ? C.speciesInfo(r) : null;
      if (sp !== lastSp) { lastSp = sp; const c = B.eggCycle(r); if (c) f.days.value = c; }
      f.querySelector('.sp-info').textContent = info ? `${info.name}: ${info.rarity || 'no rarity'}, Egg Cycle ${B.eggCycle(r) ?? '?'} days.` : sp ? 'Not in the dex.' : '';
      const bought = f.source.value === 'bought';
      f.querySelector('.bought-only').hidden = !bought;
      const p = B.eggPrice({ rarity: f.matching.checked && info ? info.rarity : '', region: f.region.value, times: +f.times.value || 1 });
      const have = money(t);
      f.querySelector('.price').innerHTML = p.total === null ? `<span class="warn-text">${esc(info?.rarity)} has no listed Egg price. Untick Matching parent species, or add it as found or given.</span>`
        : `Price: <strong>P${p.total.toLocaleString()}</strong> <span class="small muted">(${esc(B.partsText(p))})</span>${p.total > have ? `<br><span class="warn-text small">${esc(t.name)} has P${have.toLocaleString()}.</span>` : ''}`;
      f.querySelector('.go').disabled = !!sp && dex.size > 0 && !info || (bought && (p.total === null || p.total > have));
      f.querySelector('.go').textContent = bought ? 'Buy the Egg' : 'Add the Egg';
    };
    f.addEventListener('input', refresh); f.addEventListener('change', refresh); refresh();
    f.onsubmit = async e => {
      e.preventDefault();
      const sp = f.species.value.trim(), info = sp ? C.speciesInfo(row(sp)) : null;
      const bought = f.source.value === 'bought';
      const p = B.eggPrice({ rarity: f.matching.checked && info ? info.rarity : '', region: f.region.value, times: +f.times.value || 1 });
      const days = f.days.value === '' ? null : Math.max(0, +f.days.value);
      const egg = B.newEgg({ species: info?.name || sp, iso: today(), cycle: days, source: f.source.value, price: bought ? p.total : 0 });
      if (days === 0) egg.hatchOn = today();
      if (bought) await pay(t, -p.total, 'bought', `Bought an Egg${info ? ` (${info.name})` : ''} from a breeder`);
      await camp.put('eggs', { ...egg, id: newId(), owner: t.owner, trainerId: t.id, by: me, at: Date.now() }, `${t.name}: ${bought ? 'bought' : 'got'} an Egg${info ? ` (${info.name})` : ''}`);
      m.close();
    };
  }

  function sellPokemonDialog(t) {
    const pks = pokemonOf(t.id);
    const m = modal('Sell a Pokemon', `<form class="form">
      <label>Pokemon <select name="pid">${pks.map(p => `<option value="${esc(p.id)}">${esc(pkName(p))}${p.nickname ? ` (${esc(p.species)})` : ''}, Rank ${+p.rank || 1}${p.place === 'box' ? ' · box' : ''}</option>`).join('')}</select></label>
      <p class="small muted sp-info"></p>
      <label class="base-wrap" hidden>Base price (no listed price for this rarity: agree one) <input type="number" name="base" min="0" step="100"></label>
      ${regionSelect()}
      <label class="check"><input type="checkbox" name="hidden"> Hidden Ability (×1.5)</label>
      <label class="check"><input type="checkbox" name="eggMoves"> Egg moves (×4)</label>
      <label>Size <select name="size">${['Average', 'Pygmy', 'Below Average', 'Above Average', 'Alpha', 'King'].map(s => `<option>${s}</option>`).join('')}</select></label>
      <label>Agreed multiplier (lineage) <input type="number" name="times" min="1" step="0.5" value="1"></label>
      <p class="price"></p>
      <p class="small muted">Its sheet is removed. The History screen can undo that, and the sale stays in the Bag's history.</p>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="danger go">Sell</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    let last = null, info = null;
    const refresh = () => {
      const p = camp.get('pokemon', f.pid.value);
      if (p && p.id !== last) {
        last = p.id;
        const s = B.sellFactors(p, row(p.species));
        f.hidden.checked = s.hidden; f.eggMoves.checked = s.eggMoves; f.size.value = s.size || 'Average';
        info = C.speciesInfo(row(p.species));
      }
      f.querySelector('.sp-info').textContent = info ? `${info.name}: ${info.rarity || 'no rarity'}.` : 'Not in the dex: type a base price.';
      const tier = B.priceRarity(info?.rarity);
      f.querySelector('.base-wrap').hidden = !!tier;
      const r = B.sellPokemonPrice({ rarity: info?.rarity, base: +f.base.value, region: f.region.value, hidden: f.hidden.checked, eggMoves: f.eggMoves.checked, size: f.size.value, times: +f.times.value || 1 });
      f.querySelector('.price').innerHTML = r.total === null ? '<span class="warn-text">No listed price (🏠 Special, Pseudo and Fossil Pokemon sell for an agreed base price, Rules/04). Type the agreed base price to go ahead.</span>'
        : `Sells for <strong>P${r.total.toLocaleString()}</strong> <span class="small muted">(${esc(B.partsText(r))})</span>`;
      f.querySelector('.go').disabled = r.total === null;
      return r;
    };
    f.addEventListener('input', refresh); f.addEventListener('change', refresh); refresh();
    f.onsubmit = async e => {
      e.preventDefault();
      const r = refresh(), p = camp.get('pokemon', f.pid.value);
      if (!p || r.total === null) return;
      if (!await confirmBox('Sell the Pokemon', `Sell ${pkName(p)} for P${r.total.toLocaleString()}? Its sheet is removed.`, { yes: 'Sell', danger: true })) return;
      await pay(t, r.total, 'sold', `Sold ${pkName(p)}${p.nickname ? ` (${p.species})` : ''} (Pokemon) to a breeder`);
      await camp.del('pokemon', p.id, `${t.name} sold ${pkName(p)}`);
      m.close();
      toast(`Sold ${pkName(p)} for P${r.total.toLocaleString()}.`);
    };
  }

  function sellEggDialog(t, egg) {
    const info = egg.species ? C.speciesInfo(row(egg.species)) : null;
    const m = modal('Sell an Egg', `<form class="form">
      <p class="small">${esc(egg.species || 'An Egg of unknown species')}${info ? `: ${esc(info.rarity || 'no rarity')}` : ''}.</p>
      <label class="check"><input type="checkbox" name="matching" ${info ? 'checked' : 'disabled'}> Matching parent species (paid for by its rarity)</label>
      ${regionSelect()}
      <label>Agreed multiplier (lineage) <input type="number" name="times" min="1" step="0.5" value="1"></label>
      <p class="price"></p>
      <div class="row end"><button type="button" class="cancel">Cancel</button><button class="danger go">Sell</button></div></form>`);
    const f = m.el.querySelector('form');
    m.el.querySelector('.cancel').onclick = m.close;
    const refresh = () => {
      const r = B.eggPrice({ rarity: f.matching.checked && info ? info.rarity : '', region: f.region.value, times: +f.times.value || 1 }, true);
      f.querySelector('.price').innerHTML = r.total === null ? '<span class="warn-text">No listed Egg price for this rarity. Untick Matching parent species.</span>' : `Sells for <strong>P${r.total.toLocaleString()}</strong> <span class="small muted">(${esc(B.partsText(r))})</span>`;
      f.querySelector('.go').disabled = r.total === null;
      return r;
    };
    f.addEventListener('change', refresh); f.addEventListener('input', refresh); refresh();
    f.onsubmit = async e => {
      e.preventDefault();
      const r = refresh();
      if (r.total === null) return;
      await pay(t, r.total, 'sold', `Sold an Egg${egg.species ? ` (${egg.species})` : ''} to a breeder`);
      await camp.put('eggs', { ...camp.get('eggs', egg.id), status: 'sold', soldFor: r.total, soldOn: today() }, `${t.name} sold an Egg`);
      m.close();
    };
  }

  // ---------------------------------------------------------------- events
  root.addEventListener('change', e => {
    if (e.target.matches('.pick-trainer')) ctx.go(`breeding/${e.target.value}`);
    if (e.target.matches('.shop-what')) { state.what = e.target.value; draw(); }
  });
  root.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    const t = pick();
    if (!t || !canEdit(t)) return;
    const egg = b.dataset.id ? camp.get('eggs', b.dataset.id) : null;
    try {
      if (b.matches('.shop-mode')) { state.shop = b.dataset.m; draw(); return; }
      if (b.matches('.sell-egg-pick')) { const sold = camp.get('eggs', root.querySelector('.shop-egg')?.value); if (sold) sellEggDialog(t, sold); return; }
      if (b.matches('.weekly')) { b.disabled = true; await weekly(t); }
      else if (b.matches('.downtime')) downtimeDialog(t, b.dataset.m);
      else if (b.matches('.hatch') && egg) await hatch(t, egg);
      else if (b.matches('.edit-egg') && egg) editEgg(t, egg);
      else if (b.matches('.sell-egg') && egg) sellEggDialog(t, egg);
      else if (b.matches('.buy-pk')) buyPokemonDialog(t);
      else if (b.matches('.get-egg')) eggDialog(t, 'bought');
      else if (b.matches('.found-egg')) eggDialog(t, 'found');
      else if (b.matches('.sell-pk')) sellPokemonDialog(t);
    } catch (err) { console.error(err); toast(err.message || String(err), { error: true }); }
  });

  draw();
  const watched = new Set(['trainers', 'pokemon', 'eggs', 'breeding', 'activities', 'ledger', 'meta', 'rules']);
  return { update: coll => { if (watched.has(coll)) draw(); } };
}
