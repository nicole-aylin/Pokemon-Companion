// Throwing a ball at a wild Pokemon (Rules/04), from the Wild screen or a battle's Throw Ball
// Trainer Action: the thrower's ball die + Trainer Level against the species' Catch Die + Rank +
// modifiers. A catch adds the Pokemon to the thrower's team (or box) and marks it caught in the
// encounter. Only a ball in the thrower's bag can be thrown, and each throw takes one out of it.
import { esc, modal, toast } from './ui.js';
import { newId } from './backend.js';
import { roll, formatResult } from './dice.js';
import * as C from './characters.js';
import * as E from './encounters.js';
import { shortDate } from './days.js';

export function throwDialog(camp, eid, wid, { items, trainers, tid = '', rounds = 0, extra = null, live = null, onDone = () => {} }) {
  const me = camp.me.email;
  const e = camp.get('encounters', eid);
  const saved = e?.wild.find(x => x.wid === wid);
  if (!saved) return;
  // In a battle, the combatant's Health and conditions are the live ones (the encounter copy can lag).
  const w = live ? { ...saved, health: live.health, maxHealth: live.maxHealth || saved.maxHealth, status: live.status || [] } : saved;
  const ts = trainers;
  if (!ts.length) { toast('You need a trainer of your own to throw a ball. Add one on the Team screen.', { error: true }); return; }
  const all = [...items].filter(([, row]) => E.ballDieText(row)).map(([name, row]) => ({ name, row, info: E.ballInfo(E.ballDieText(row)) }));
  const bag = id => C.holdings(camp.all('ledger'), id).items;
  const extraDefault = extra ?? e.wild.filter(x => x.wid !== wid && !x.outcome && +x.health > 0).length;
  const m = modal(`Throw a ball at ${w.species}`, `<form class="form throw-form">
    <div class="two"><label>Thrower <select name="t">${ts.map(t => `<option value="${esc(t.id)}" ${t.id === tid ? 'selected' : ''}>${esc(t.name)} (Level ${+t.level || 0})</option>`).join('')}</select></label>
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

  // Only balls in the thrower's bag can be thrown; each throw takes one out. Poke Ball is the default.
  const isPokeball = n => /^pok[eé] ?ball$/i.test(n);
  const fillBalls = (reset = false) => {
    const have = bag(f.t.value);
    const keep = reset ? '' : f.ball.value;
    const inBag = all.filter(b => (have.get(b.name) || 0) > 0);
    f.ball.innerHTML = inBag.length ? inBag.map(b => `<option value="${esc(b.name)}">${esc(b.name)} ×${have.get(b.name)}</option>`).join('')
      : '<option value="">No balls in the bag</option>';
    f.ball.disabled = !inBag.length;
    const pick = inBag.find(b => b.name === keep) || inBag.find(b => isPokeball(b.name));
    if (pick) f.ball.value = pick.name;
  };
  const ballOf = () => {
    const name = f.ball.value;
    if (!name) return null;
    return all.find(b => b.name === name) || { name, row: {}, info: E.ballInfo('d4') };
  };
  const fillExtra = () => {
    const b = ballOf()?.info;
    f.querySelector('.ball-extra').innerHTML = !b ? ''
      : b.auto ? '<p class="small">Automatic catch.</p>'
      : b.cond ? `<label class="check"><input type="checkbox" name="cond"> Its condition is met (${esc(b.cond)}): ${esc(b.condText)}</label>`
      : b.graduated === 'timer' ? `<label>Rounds of battle so far <input name="rounds" type="number" min="0" max="30" value="${+rounds || 0}" inputmode="numeric"></label>`
      : b.graduated === 'steps' ? `<label>Ball die <select name="step">${b.steps.map(([die, txt]) => `<option value="${esc(die)}">${esc(die)}: ${esc(txt)}</option>`).join('')}</select></label>`
      : `<p class="small muted">${esc(b.base)}</p>`;
  };
  const plan = () => {
    const t = camp.get('trainers', f.t.value);
    const b = ballOf();
    if (!b) return { t, b: null, mods: { cannot: false, parts: [] }, none: true };
    const i = b.info;
    const die = i.auto ? null : i.cond && f.cond?.checked ? i.cond : i.graduated === 'timer' ? E.timerDie(i, f.rounds?.value) : i.graduated === 'steps' ? f.step?.value || i.base : i.base;
    const mods = E.catchMods(w, { extra: +f.extra.value || 0, other: +f.other.value || 0 });
    const level = +t?.level || 0;
    const trainerExpr = die ? `${die} + ${level}` : '';
    const tot = (+w.rank || 1) + mods.total;
    const pokeExpr = `${E.catchDieExpr(w.catchDie)} ${tot < 0 ? '-' : '+'} ${Math.abs(tot)}`;
    return { t, b, die, mods, trainerExpr, pokeExpr, level };
  };
  const showOdds = () => {
    const p = plan();
    const go = f.querySelector('.go');
    go.disabled = p.none || p.mods.cannot;
    f.querySelector('.odds').innerHTML = p.none ? `<span class="warn-text">${esc(p.t?.name || 'This trainer')} has no balls in the bag, so they can't throw. Buy some at a Mart first.</span>`
      : p.mods.cannot ? '<span class="warn-text">Its Health is above 75%, so it can\'t be caught yet (Rules/04).</span>'
      : p.b.info.auto ? 'Automatic catch.'
      : `${esc(p.t?.name || 'Trainer')}: <strong>${esc(p.trainerExpr)}</strong> vs ${esc(w.species)}: <strong>${esc(p.pokeExpr)}</strong> (Catch Die ${esc(w.catchDie || 'd10?')}, Rank ${esc(w.rank)}${p.mods.parts.filter(x => x[1]).map(([l, v]) => `, ${esc(l)} ${v > 0 ? '+' : ''}${v}`).join('')}). About <strong>${Math.round(E.catchChance(p.trainerExpr, p.pokeExpr) * 100)}%</strong> to catch.`;
  };
  fillBalls(); fillExtra(); showOdds();
  f.t.onchange = () => { fillBalls(true); fillExtra(); showOdds(); };
  f.ball.onchange = () => { fillExtra(); showOdds(); };
  f.addEventListener('input', showOdds);
  f.addEventListener('change', showOdds);

  f.onsubmit = async ev => {
    ev.preventDefault();
    const p = plan();
    if (p.none || p.mods.cannot) return;
    if (!((bag(p.t.id).get(p.b.name) || 0) > 0)) { toast(`${p.t.name} has no ${p.b.name} left.`, { error: true }); fillBalls(); fillExtra(); showOdds(); return; }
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
      {
        await camp.put('ledger', { id: newId(), at: Date.now(), by: me, gameDate: C.gameDate(camp), holder: p.t.id, item: p.b.name, qty: -1, money: 0, reason: 'used', note: `Thrown at a wild ${w.species}` });
      }
      let msg = `<p class="${caught ? 'ok-text' : 'warn-text'}"><strong>${caught ? 'Caught!' : 'It broke free.'}</strong> ${esc(line)}</p>`;
      if (caught) {
        const pk = await catchIt(camp, eid, wid, p.t, p.b, f.how.value);
        msg += `<p>${esc(w.species)} joined ${esc(p.t.name)}'s ${esc(pk.place === 'box' ? 'box' : 'team')}. <a href="#team/${esc(p.t.id)}">Open the sheet</a> to give it a nickname and moves.</p>`;
        f.hidden = true;
      } else {
        fillBalls(); fillExtra(); showOdds();
        f.querySelector('.go').textContent = 'Throw again';
      }
      m.el.querySelector('.throw-result').innerHTML = msg;
      await onDone({ caught, line, trainer: p.t, ball: p.b.name });
    } catch (err) {
      console.error(err); toast(err.message || String(err), { error: true });
    } finally { showOdds(); }
  };
}

async function catchIt(camp, eid, wid, t, ball, how) {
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
