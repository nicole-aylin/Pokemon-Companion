// Trading (feature 36): offers between trainers or with an NPC, answering them, and past trades.
//
// #trades                       open trades (those waiting for you first) and past ones
// #trades/new/<trainer id>      a new trade from that trainer
//
// Both sides confirm: offering is the first side's confirm, accepting the second's. Nothing moves
// until the trade is accepted. With an NPC, the player's confirm is the whole trade.
import { esc, modal, toast, confirmBox, when } from '../ui.js';
import * as C from '../characters.js';
import * as D from '../days.js';
import * as T from '../trades.js';
import { load as loadRules } from '../rules.js';

const NPC = '@npc';

import { typeLoz, typeFill } from '../icons.js';
import { avatar } from '../sprites.js';

export function mount(root, ctx, param = '') {
  const camp = ctx.campaign;
  const me = camp.me.email;
  const [mode, fromId] = param.split('/');
  let sel = mode && mode !== 'new' ? mode : null;   // #trades/<id>: that trade
  const setting = camp.record.config?.dex || (camp.record.setting === 'standard' ? 'standard' : 'tasmere');
  const itemKind = `item-${camp.record.config?.items || setting}`;
  const lists = { species: [], items: [] };

  const trainers = () => camp.all('trainers').sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? '')));
  const mineToAct = () => trainers().filter(t => camp.isOwner || t.owner === me);
  const pokemonOf = tid => camp.all('pokemon').filter(p => p.trainerId === tid)
    .sort((a, b) => (a.place === 'box') - (b.place === 'box') || (a.order ?? 0) - (b.order ?? 0));
  const holdings = tid => C.holdings(camp.all('ledger'), tid);
  const pkName = p => p.nickname || p.species || 'Pokemon';

  // ---------------------------------------------------------------- a new trade
  const blankSide = () => ({ pokemon: [], items: [], money: 0, npcPokemon: [] });
  const draft = {
    aId: (mineToAct().find(t => t.id === fromId) || mineToAct()[0])?.id || '',
    bId: '', npc: '', note: '', a: blankSide(), b: blankSide(),
  };
  const sideName = k => (k === 'b' && draft.bId === NPC ? (draft.npc || 'The NPC') : camp.get('trainers', k === 'a' ? draft.aId : draft.bId)?.name || '');

  function sideHtml(k) {
    const tid = k === 'a' ? draft.aId : draft.bId;
    const s = draft[k];
    if (k === 'b' && !tid) return '<p class="muted">Pick who to trade with.</p>';
    const npc = k === 'b' && tid === NPC;
    const pks = npc ? [] : pokemonOf(tid);
    const h = npc ? null : holdings(tid);
    return `<h3>${esc(sideName(k))} gives</h3>
      <h4>Pokemon</h4>
      ${npc ? `${s.npcPokemon.map((p, i) => `<div class="row wrap npc-pk" data-i="${i}">
          <input class="np-f" data-k="species" list="dl-trade-species" value="${esc(p.species)}" placeholder="Species" aria-label="Species" style="flex:2">
          <input class="np-f" data-k="nickname" value="${esc(p.nickname)}" placeholder="Nickname" aria-label="Nickname" style="flex:2">
          <label class="inline-num">Rank <input class="np-f pts" data-k="rank" type="number" min="1" max="10" value="${esc(p.rank)}" inputmode="numeric"></label>
          <button type="button" class="icon np-del" aria-label="Remove">×</button></div>`).join('')}
        <button type="button" class="np-add small">Add a Pokemon</button>
        <p class="muted small">A new sheet is made for each, with the Rules/04 rolls (logged) and 1 Friendship.</p>`
        : pks.length ? `<ul class="plain">${pks.map(p => `<li><label class="check"><input type="checkbox" class="pk-pick" data-side="${k}" value="${esc(p.id)}" ${s.pokemon.includes(p.id) ? 'checked' : ''}>
          ${esc(pkName(p))}${p.nickname ? ` <span class="muted small">${esc(p.species)}</span>` : ''} · R${+p.rank || 1}${p.place === 'box' ? ' <span class="badge muted">Box</span>' : ''}</label></li>`).join('')}</ul>`
        : '<p class="muted small">No Pokemon.</p>'}
      <h4>Items</h4>
      ${s.items.map((it, i) => `<div class="row wrap item-row" data-side="${k}" data-i="${i}">
        ${npc ? `<input class="it-f" data-k="item" list="dl-trade-items" value="${esc(it.item)}" placeholder="Item" aria-label="Item" style="flex:3">`
          : `<select class="it-f" data-k="item" aria-label="Item" style="flex:3">${[...h.items].filter(([, q]) => q > 0).map(([n, q]) => `<option value="${esc(n)}" ${n === it.item ? 'selected' : ''}>${esc(n)} (has ${q})</option>`).join('')}</select>`}
        <input class="it-f pts" data-k="qty" type="number" min="1" value="${esc(it.qty)}" aria-label="How many" inputmode="numeric">
        <button type="button" class="icon it-del" aria-label="Remove">×</button></div>`).join('')}
      ${npc || [...h.items.values()].some(q => q > 0) ? `<button type="button" class="it-add small" data-side="${k}">Add an item</button>` : '<p class="muted small">No items.</p>'}
      <h4>Money</h4>
      <label class="inline-num">P <input class="money" data-side="${k}" type="number" min="0" step="1" value="${esc(s.money || '')}" placeholder="0" inputmode="numeric"></label>
      ${npc ? '' : `<span class="muted small">has P${h.money.toLocaleString()}</span>`}`;
  }

  function newPage() {
    const mine = mineToAct();
    if (!mine.length) return '<section class="card"><h1>New trade</h1><p class="muted">You have no trainer to trade with. Make one on the Team screen.</p><a href="#trades">← Trades</a></section>';
    const others = trainers().filter(t => t.id !== draft.aId);
    return tradeBar() + `<section class="scr tr-new"><div class="mt-head"><div class="grow"><div class="lbl">New trade</div><h1 class="g">What's on offer?</h1></div><a href="#trades" class="key">← Trades</a></div>
      <form class="form trade-form">
        <div class="two"><label>Your trainer <select name="aId">${mine.map(t => `<option value="${esc(t.id)}" ${t.id === draft.aId ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
          <label>Trade with <select name="bId"><option value="">Pick…</option>${others.map(t => `<option value="${esc(t.id)}" ${t.id === draft.bId ? 'selected' : ''}>${esc(t.name)}${t.owner === me ? ' (yours)' : ''}</option>`).join('')}
            <option value="${NPC}" ${draft.bId === NPC ? 'selected' : ''}>An NPC…</option></select></label></div>
        ${draft.bId === NPC ? `<label>NPC's name <input name="npc" maxlength="60" value="${esc(draft.npc)}" required></label>` : ''}
        <div class="trade-sides"><div class="side">${sideHtml('a')}</div><span class="swap" aria-hidden="true">⇄</span><div class="side">${sideHtml('b')}</div></div>
        <label>Note <input name="note" maxlength="160" value="${esc(draft.note)}" placeholder="Optional"></label>
        <p class="neg err" role="alert"></p>
        <p class="muted small">${draft.bId === NPC ? 'With an NPC, confirming makes the trade at once.' : 'Offering is your confirm. Nothing moves until the other trainer\'s player (or the campaign owner) accepts.'}</p>
        <div class="row end"><a href="#trades" class="key">Cancel</a><button class="primary">${draft.bId === NPC ? 'Trade' : 'Offer the trade'}</button></div>
      </form></section>
      <datalist id="dl-trade-species">${lists.species.map(n => `<option value="${esc(n)}">`).join('')}</datalist>
      <datalist id="dl-trade-items">${lists.items.map(n => `<option value="${esc(n)}">`).join('')}</datalist>`;
  }

  /** The draft as a trade record. */
  function toTrade() {
    const side = k => {
      const tid = k === 'a' ? draft.aId : draft.bId;
      const s = draft[k];
      const items = s.items.filter(i => i.item).map(i => ({ item: i.item, qty: Math.max(0, Math.trunc(+i.qty || 0)) }));
      const money = Math.max(0, Math.trunc(+s.money || 0));
      if (k === 'b' && tid === NPC) {
        return { trainerId: null, owner: null, name: draft.npc.trim(), items, money,
          pokemon: s.npcPokemon.filter(p => p.species.trim() || p.nickname.trim()).map(p => ({ species: matchSpecies(p.species), nickname: p.nickname.trim(), rank: Math.max(1, Math.min(10, +p.rank || 1)) })) };
      }
      const t = camp.get('trainers', tid);
      return { trainerId: tid, owner: t?.owner || '', name: t?.name || '', items, money,
        pokemon: s.pokemon.map(id => camp.get('pokemon', id)).filter(Boolean).map(p => ({ id: p.id, name: pkName(p), species: p.species, rank: +p.rank || 1 })) };
    };
    return { npc: draft.bId === NPC ? draft.npc.trim() : '', a: side('a'), b: side('b'), note: draft.note.trim() };
  }
  const matchSpecies = v => lists.species.find(n => n.toLowerCase() === String(v).trim().toLowerCase()) || String(v).trim();
  const matchItem = v => lists.items.find(n => n.toLowerCase() === String(v).trim().toLowerCase()) || String(v).trim();

  // ---------------------------------------------------------------- the list
  const STATUS = { offered: ['Open', ''], accepted: ['Moving Pokemon', 'warn'], done: ['Done', 'safe'], declined: ['Declined', 'muted'], cancelled: ['Withdrawn', 'muted'] };
  // reached from Region's Here panel
  const tradeBar = (extra = '') => `<div class="st-bar"><a class="key" href="#region">← Region</a><strong class="g tr-title">Trades</strong><span class="spacer"></span>${extra}</div>`;

  // the list | the open trade (as P-Trades)
  function groups() {
    // a trade without both sides can't be shown (damaged, or not saved by the app)
    const all = camp.all('trades').filter(t => t?.a && t?.b).sort((a, b) => (b.at || 0) - (a.at || 0));
    const forMe = all.filter(t => t.status === 'offered' && T.canAnswer(camp, t));
    const open = all.filter(t => (t.status === 'offered' || t.status === 'accepted') && !forMe.includes(t));
    const past = all.filter(t => !forMe.includes(t) && !open.includes(t));
    return { all, forMe, open, past };
  }
  const title = t => `${t.a.name} ⇄ ${t.npc || t.b.name}`;
  function itemBtn(t) {
    const [label, cls] = STATUS[t.status] || [t.status, ''];
    return `<button class="tr-item open-trade ${t.id === sel ? 'sel' : ''}" data-id="${esc(t.id)}"><strong>${esc(title(t))}</strong>
      <span class="small muted">${esc(T.sideText(t.a))} for ${esc(T.sideText(t.b))}</span>
      <span class="small ${cls === 'muted' ? 'muted' : cls === 'safe' ? 'pos' : ''}">${esc(label)} · ${esc(D.shortDate(t.gameDate))}${t.npc ? ' · with an NPC' : ''}</span></button>`;
  }
  function listPage() {
    const { all, forMe, open, past } = groups();
    if (!all.some(t => t.id === sel)) sel = (forMe[0] || open[0] || past[0])?.id || null;
    const t = sel && camp.get('trades', sel);
    return tradeBar(`<button class="primary new-trade" ${mineToAct().length ? '' : 'disabled'}>New trade</button>`) + `<div class="trades-dash">
      <section class="scr tr-list">
        <div class="lbl">Waiting for you · ${forMe.length}</div>${forMe.map(itemBtn).join('') || '<p class="muted small">Nothing to answer.</p>'}
        <div class="lbl">Waiting for others · ${open.length}</div>${open.map(itemBtn).join('') || '<p class="muted small">None.</p>'}
        <div class="lbl">Past trades</div>${past.slice(0, 100).map(itemBtn).join('') || '<p class="muted small">None yet.</p>'}
        <span class="spacer-v"></span>
        <details class="small muted"><summary>How trades work</summary>Trade Pokemon, items and money with another trainer or an NPC. Both sides confirm, then each Bag's history records it and a traded Pokemon's sheet moves to its new trainer. A traded Pokemon keeps any Rage or Fear; otherwise it has 1 Friendship (Rules/03).</details>
      </section>
      <section class="scr tr-main">${t ? tradeView(t) : '<p class="muted">No trades yet. Start one with <strong>New trade</strong>.</p>'}</section></div>`;
  }

  function sideBox(t, k) {
    const side = t[k];
    const name = k === 'b' && t.npc ? t.npc : side.name;
    const confirmed = t.status === 'done' || t.status === 'accepted' || (k === 'a' && t.status === 'offered');
    const pill = t.status === 'declined' ? '<span class="st-pill">Declined</span>' : t.status === 'cancelled' ? '<span class="st-pill">Withdrawn</span>'
      : confirmed ? `<span class="att-pill safe">✓ ${esc(name)} confirmed</span>` : `<span class="att-pill warn">Waiting for ${esc(name)}</span>`;
    const pks = (side.pokemon || []).map(p => {
      const rec = p.id && camp.get('pokemon', p.id);
      const types = rec ? (rec.types || []).filter(Boolean) : [];
      return `<div class="tr-thing">${avatar({ species: p.species, gender: rec?.gender || p.gender, label: p.nickname || p.name || p.species, bg: types.length ? typeFill(types) : '#3a9be0' })}
        <span class="grow"><strong>${esc(p.name || p.nickname || p.species)}</strong>${p.species && p.species !== p.name ? ` · ${esc(p.species)}` : ''}<span class="small muted" style="display:block">Rank ${+p.rank || 1} ${typeLoz(types)}${rec ? ` Health ${rec.health ?? '–'}` : ''}</span></span></div>`;
    });
    const its = (side.items || []).map(i => `<div class="tr-thing"><span class="mono" style="background:#f3c623;color:#1a1d22">×${+i.qty || 1}</span><span class="grow"><strong>${esc(i.item)}</strong><span class="small muted" style="display:block">Item</span></span></div>`);
    const cash = side.money ? [`<div class="tr-thing"><span class="mono" style="background:#5f6377">P</span><span class="grow"><strong>P${(+side.money).toLocaleString()}</strong><span class="small muted" style="display:block">Money</span></span></div>`] : [];
    const all = [...pks, ...its, ...cash];
    return `<div class="tr-side"><div class="st-row"><strong class="g grow">${esc(name)} gives</strong>${pill}</div>${all.join('') || '<p class="muted small">Nothing.</p>'}</div>`;
  }

  function tradeView(t) {
    const open = t.status === 'offered';
    const short = open ? [...T.shortfalls(camp, t.a), ...(t.npc ? [] : T.shortfalls(camp, t.b))] : [];
    const waitingOn = t.status === 'accepted' ? T.SIDES.filter(k => !t.parts?.[k]).map(k => (k === 'b' && t.npc ? t.a.name : t[k].name)) : [];
    const answer = T.canAnswer(camp, t);
    const [label] = STATUS[t.status] || [t.status];
    return `<div class="mt-head"><div class="grow"><div class="lbl">Trade ${open ? 'offer' : label.toLowerCase()} · from ${esc(t.a.name)}</div><h1 class="g">${esc(title(t))}</h1></div>
        <span class="small muted">${open ? 'Nothing moves until both sides confirm.' : esc(label)}</span></div>
      <div class="tr-sides">${sideBox(t, 'a')}<span class="swap" aria-hidden="true">⇄</span>${sideBox(t, 'b')}</div>
      ${t.note ? `<div class="tile small"><span class="lbl">Note</span> ${esc(t.note)}</div>` : ''}
      ${short.length ? `<div class="egg-note small">Can't go through as it is: ${short.map(esc).join('; ')}.</div>` : ''}
      ${waitingOn.length ? `<div class="egg-note small">Items and money have moved. Waiting for ${waitingOn.map(esc).join(' and ')}'s player to open the campaign, which moves their Pokemon.</div>` : ''}
      ${(t.flags || []).length ? `<div class="egg-note small"><strong>Trade evolution</strong><ul>${t.flags.map(f => `<li>${esc(f)}</li>`).join('')}</ul></div>` : ''}
      ${(t.problems || []).length ? `<p class="small warn-text">${t.problems.map(esc).join('. ')}.</p>` : ''}
      <span class="spacer-v"></span>
      <div class="tr-foot"><span class="grow small muted">Offered by ${esc(t.by)} on ${esc(D.shortDate(t.gameDate))} in game (${esc(when(t.at))})${t.answeredBy && !open ? ` · answered by ${esc(t.answeredBy)} (${esc(when(t.answeredAt))})` : ''}.</span>
        ${open && T.canActFor(camp, t.a) && !(answer && t.npc) ? `<button class="key withdraw" data-id="${esc(t.id)}">Withdraw</button>` : ''}
        ${open && answer ? `<button class="key danger-text decline" data-id="${esc(t.id)}">Decline</button><button class="primary big-end accept" data-id="${esc(t.id)}" ${short.length ? 'disabled' : ''}>Accept the trade</button>`
          : open ? `<span class="small muted">Waiting for ${esc(t.b.name)}'s player.</span>` : ''}</div>`;
  }

  // ---------------------------------------------------------------- drawing and events
  let pending = false;
  function draw() {
    if (mode === 'new') { root.innerHTML = newPage(); return; }
    const el = document.activeElement;
    if (el && root.contains(el) && el.matches('input, select, textarea')) { pending = true; return; }
    pending = false;
    root.innerHTML = listPage();
  }

  function showDone(t) {
    const lines = [`${esc(t.a.name)} gave ${esc(T.sideText(t.a))}.`, `${esc(t.npc || t.b.name)} gave ${esc(T.sideText(t.b))}.`];
    const m = modal('Trade made', `<ul class="small">${lines.map(l => `<li>${l}</li>`).join('')}</ul>
      ${t.status === 'accepted' ? `<p class="small warn-text">${esc(T.SIDES.filter(k => !t.parts?.[k]).map(k => t[k].name).join(' and '))}'s Pokemon move when their player next opens the campaign.</p>` : ''}
      ${(t.flags || []).length ? `<div class="note warn-note small"><strong>Trade evolution</strong><ul>${t.flags.map(f => `<li>${esc(f)}</li>`).join('')}</ul></div>` : ''}
      ${(t.problems || []).length ? `<p class="small warn-text">${t.problems.map(esc).join('. ')}.</p>` : ''}
      <div class="row end"><button class="primary ok">OK</button></div>`);
    m.el.querySelector('.ok').onclick = m.close;
  }

  root.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.matches('.open-trade')) { sel = b.dataset.id; history.replaceState(null, '', `#trades/${sel}`); return draw(); }
    if (b.matches('.new-trade')) return ctx.go(`trades/new/${mineToAct().find(t => t.owner === me)?.id || mineToAct()[0]?.id || ''}`);
    if (b.matches('.np-add')) { draft.b.npcPokemon.push({ species: '', nickname: '', rank: 1 }); return draw(); }
    if (b.matches('.np-del')) { draft.b.npcPokemon.splice(+b.closest('.npc-pk').dataset.i, 1); return draw(); }
    if (b.matches('.it-add')) {
      const k = b.dataset.side, tid = k === 'a' ? draft.aId : draft.bId;
      const first = tid === NPC ? '' : [...holdings(tid).items].find(([n, q]) => q > 0 && !draft[k].items.some(i => i.item === n))?.[0] || '';
      draft[k].items.push({ item: first, qty: 1 });
      return draw();
    }
    if (b.matches('.it-del')) { const r = b.closest('.item-row'); draft[r.dataset.side].items.splice(+r.dataset.i, 1); return draw(); }
    const id = b.dataset.id;
    if (b.matches('.withdraw')) { if (await confirmBox('Withdraw', 'Withdraw this offer?', { yes: 'Withdraw' })) await T.cancel(camp, id); return; }
    if (b.matches('.decline')) { if (await confirmBox('Decline', 'Decline this trade? Nothing moves.', { yes: 'Decline' })) await T.decline(camp, id); return; }
    if (b.matches('.accept')) {
      const t = camp.get('trades', id);
      if (!await confirmBox('Accept the trade', `${t.a.name} gives ${T.sideText(t.a)}. ${t.b.name} gives ${T.sideText(t.b)}. Accept? Both Bags record it, and the Pokemon move to their new trainers.`, { yes: 'Accept' })) return;
      b.disabled = true;
      const res = await T.accept(camp, id);
      if (res.problems.length) { toast(res.problems.join('. ') + '.', { error: true }); b.disabled = false; return; }
      showDone(res.trade);
    }
  });

  root.addEventListener('input', e => {
    const el = e.target;
    if (el.matches('.np-f')) { const i = +el.closest('.npc-pk').dataset.i; draft.b.npcPokemon[i][el.dataset.k] = el.value; }
    else if (el.matches('.it-f')) { const r = el.closest('.item-row'); draft[r.dataset.side].items[+r.dataset.i][el.dataset.k] = el.dataset.k === 'qty' ? el.value : el.value; }
    else if (el.matches('.money')) draft[el.dataset.side].money = el.value;
    else if (el.name === 'npc') draft.npc = el.value;
    else if (el.name === 'note') draft.note = el.value;
  });
  root.addEventListener('change', e => {
    const el = e.target;
    if (el.name === 'aId') { draft.aId = el.value; draft.a = blankSide(); if (draft.bId === el.value) { draft.bId = ''; draft.b = blankSide(); } return draw(); }
    if (el.name === 'bId') { draft.bId = el.value; draft.b = blankSide(); return draw(); }
    if (el.matches('.pk-pick')) {
      const s = draft[el.dataset.side];
      s.pokemon = el.checked ? [...new Set([...s.pokemon, el.value])] : s.pokemon.filter(x => x !== el.value);
      return;
    }
    if (el.matches('.it-f') && el.dataset.k === 'item' && el.tagName === 'INPUT') { el.value = matchItem(el.value); el.dispatchEvent(new Event('input', { bubbles: true })); }
    if (el.matches('.np-f') && el.dataset.k === 'species') { el.value = matchSpecies(el.value); el.dispatchEvent(new Event('input', { bubbles: true })); }
  });
  root.addEventListener('focusout', () => setTimeout(() => { if (pending) draw(); }, 0));

  root.addEventListener('submit', async e => {
    if (!e.target.matches('.trade-form')) return;
    e.preventDefault();
    const f = e.target;
    const err = f.querySelector('.err');
    const t = toTrade();
    // the same item twice on one side is one line
    for (const k of T.SIDES) {
      const merged = new Map();
      for (const i of t[k].items) merged.set(i.item, (merged.get(i.item) || 0) + i.qty);
      t[k].items = [...merged].map(([item, qty]) => ({ item, qty }));
    }
    const problems = T.checkOffer(camp, t);
    if (problems.length) { err.textContent = problems.join(' '); return; }
    if (t.npc && !await confirmBox('Trade with an NPC', `${t.a.name} gives ${T.sideText(t.a)}. ${t.npc} gives ${T.sideText(t.b)}. Make the trade now?${t.a.pokemon.length ? ' The Pokemon going to the NPC leave the campaign (their sheets can be brought back from the History screen).' : ''}`, { yes: 'Trade' })) return;
    const btn = f.querySelector('button.primary'); btn.disabled = true;
    try {
      const res = await T.offer(camp, t);
      if (res.problems?.length) { err.textContent = res.problems.join(' '); btn.disabled = false; return; }
      // the dialog opens once the Trades list is up (changing screens closes dialogs)
      if (t.npc) window.addEventListener('hashchange', () => setTimeout(() => showDone(camp.get('trades', res.trade.id)), 0), { once: true });
      ctx.go('trades');
      if (!t.npc) toast(`Offered to ${t.b.name}. Their player accepts it on the Trades screen.`);
    } catch (x) { console.error(x); err.textContent = x.message || String(x); btn.disabled = false; }
  });

  draw();
  loadRules(camp).then(data => {
    lists.species = data.entries.filter(e => e.kind === `pokemon-${setting}`).map(e => e.name).sort();
    lists.items = data.entries.filter(e => e.kind === itemKind).map(e => e.name).sort();
    if (mode === 'new') {
      for (const [id, k] of [['dl-trade-species', 'species'], ['dl-trade-items', 'items']]) {
        const dl = root.querySelector(`#${id}`);
        if (dl) dl.innerHTML = lists[k].map(n => `<option value="${esc(n)}">`).join('');
      }
    }
  }).catch(() => {});
  return {
    update(coll) {
      if (mode === 'new') return;   // a remote change doesn't redraw the form being filled in
      if (['trades', 'trainers', 'pokemon', 'ledger'].includes(coll)) draw();
    },
  };
}
