// Recording how a trainer spent a day (feature 31), shared by the Calendar and the Travel screen
// (feature 17: a travel day records each trainer's Travel Day). See days.js for the day types.
import { newId } from './backend.js';
import { roll } from './dice.js';
import { toast } from './ui.js';
import * as C from './characters.js';
import * as D from './days.js';

const pkName = p => (p ? (p.nickname || p.species || 'Pokemon') : 'a released Pokemon');

/**
 * Writes an activity and its gains to the Pokemon sheets (and funds to the ledger).
 * gains: [{ pid, exp, friendship, care }]. Returns the activity record.
 */
export async function applyActivity(camp, { date, trainer: t, type, night = false, gains = [], funds = false, note = '', extra = {} }) {
  const iso = date || camp.today();
  const me = camp.me.email;
  const act = { id: newId(), date: iso, trainerId: t.id, owner: t.owner, type, night, applied: [], funds: 0, ledgerId: null, note, by: me, at: Date.now(), ...extra };
  const label = type === 'battle-exp' ? 'Battle EXP' : (D.DAY_TYPES[type].dayLabel || `${D.DAY_TYPES[type].label} Day`);
  for (const g of gains) {
    const p = camp.get('pokemon', g.pid);
    if (!p) continue;
    const before = { exp: +p.exp || 0, companion: p.companion || null, careDays: p.careDays || [] };
    p.exp = (+p.exp || 0) + g.exp;
    if (g.friendship) p.companion = D.gainFriendship(p.companion, g.friendship);
    if (g.care) p.careDays = [...new Set([...(p.careDays || []), iso])].sort();
    const after = { exp: p.exp, companion: p.companion || null, careDays: p.careDays || [] };
    await camp.put('pokemon', p, `${label}: ${pkName(p)}${g.exp ? ` +${g.exp} EXP` : ''}`);
    act.applied.push({ pid: p.id, name: pkName(p), exp: g.exp, friendship: g.friendship || 0, before, after });
    const ei = C.expInfo(p);
    if (ei.canRankUp && !C.expInfo({ ...p, exp: before.exp }).canRankUp) toast(`${pkName(p)} can Rank up now. Open its sheet on the Team screen.`);
  }
  if (funds) {
    const r = roll('2d4');
    await camp.addRoll({ expr: '2d4', result: r, why: `${t.name}: trainer battle funds ((2d4 + level ${+t.level || 0}) × 200)` });
    act.funds = (r.total + (+t.level || 0)) * 200;
    const entry = { id: newId(), at: Date.now(), by: me, gameDate: iso, holder: t.id, item: '', qty: 0, money: act.funds, reason: 'reward', note: 'Trainer battles on a Training Day' };
    await camp.put('ledger', entry);
    act.ledgerId = entry.id;
    toast(`${t.name} earned P${act.funds.toLocaleString()} (2d4 rolled ${r.total}).`);
  }
  await camp.put('activities', act, `${t.name}: ${label}${night ? ' at night' : ''}`);
  return act;
}

/** Whether a trainer already spent this day (not counting Battle EXP or a night activity). */
export const spentDay = (camp, tid, iso) => camp.all('activities').some(a => a.date === iso && a.trainerId === tid && a.type !== 'battle-exp' && !a.night);

/**
 * A Travel Day for one trainer: 0.5 EXP each for the first Pokemon of their team, up to their
 * Training Limit (after Fatigue). Their player can take it back and pick others on the Calendar.
 */
export function travelGains(camp, t, iso) {
  const team = camp.all('pokemon').filter(p => p.trainerId === t.id && p.place !== 'box').sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  return team.slice(0, D.effectiveTL(t)).map(p => ({ pid: p.id, exp: D.dayExp('travel', p, t), friendship: 0 }));
}
