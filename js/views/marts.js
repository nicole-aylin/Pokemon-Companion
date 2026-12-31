// Pokemarts (feature 5): every town's mart and its stock this week, buying, past weeks, each
// town's tweaks, and the regional item list.
//
// #marts            the marts, and the regional list
// #marts/<town id>  one town's mart
//
// Every member can buy and roll a missing week's stock, and see the regional list. Only the owner
// can change the regional list (firestore.rules: marts is owner-only) and the towns' tweaks, and
// only the owner sees hidden towns' marts.
import { esc, md, toast, confirmBox } from '../ui.js';
import { newId } from '../backend.js';
import * as C from '../characters.js';
import * as D from '../days.js';
import * as M from '../marts.js';

/** The bar along the top of the Shopping screens (World → Shopping): back to World, and the shop's parts. */
export function shopBar(active, extra = '') {
  const chip = (k, href, label) => `<a class="chip ${k === active ? 'on' : ''}" href="${href}" ${k === active ? 'aria-current="page"' : ''}>${label}</a>`;
  return `<div class="st-bar shop-bar"><a class="key" href="#region">← World</a>
    ${chip('marts', '#marts', 'Marts')}${chip('breeding', '#breeding', 'Buy and sell Pokemon')}
    <span class="spacer"></span>${extra}</div>`;
}

export function mount(root, ctx, param = '') {
  const camp = ctx.campaign;
  const me = camp.me.email;
  const state = { view: 'week', town: param || null, week: null, buyer: null, basket: {}, basketFor: '' };
  let items = new Map();
  let pending = false;

  const regional = () => camp.get('marts', 'regional') || { id: 'regional', items: [], picks: M.DEFAULT_PICKS };
  const town = () => (param ? camp.get('locations', param) || (camp.isOwner ? camp.get('gm_locations', param) : null) : null);
  const townColl = id => (camp.get('locations', id) ? 'locations' : 'gm_locations');
  const thisWeek = () => M.weekOf(camp.today());
  const stockFor = (week, id) => camp.get('stock', M.stockId(week, id)) || (camp.isOwner ? camp.get('gm_stock', M.stockId(week, id)) : null);
  const stockColl = (week, id) => (camp.get('stock', M.stockId(week, id)) ? 'stock' : 'gm_stock');
  const buyers = () => {
    const ts = camp.all('trainers').filter(t => camp.isOwner || t.owner === me).sort((a, b) => (b.owner === me) - (a.owner === me) || String(a.name ?? '').localeCompare(String(b.name ?? '')));
    return [...ts.map(t => [t.id, t.name]), ['stash', 'Party stash']];
  };
  const money = holder => C.holdings(camp.all('ledger'), holder).money;
  const biomeOf = t => (t?.biomeId ? camp.get('biomes', t.biomeId) : null);
  const listFor = t => M.townList(regional(), t.mart?.tweaks, items, M.localRows(t, items, biomeOf(t)));
  const P = n => `P${(+n || 0).toLocaleString()}`;

  // ---------------------------------------------------------------- drawing (as P-Mart: towns | the shelf | the basket)
  const placeOf = id => camp.get('locations', id) || (camp.isOwner ? camp.get('gm_locations', id) : null);
  function townsList() {
    const here = M.partyTown(camp);
    const others = camp.isOwner ? M.martTowns(camp).filter(x => x.town.id !== here?.id) : [];
    return [...(here ? [{ town: here, hidden: !!camp.get('gm_locations', here.id), here: true }] : []), ...others];
  }
  function selected() {
    const list = townsList();
    if (state.town && placeOf(state.town)) return placeOf(state.town);
    return list[0]?.town || null;
  }

  function draw() {
    const el = document.activeElement;
    if (el && root.contains(el) && el.matches('input, textarea, select')) { pending = true; return; }
    pending = false;
    const t = selected();
    const open = t && M.partyTown(camp)?.id === t.id;
    const key = `${t?.id || ''}:${thisWeek()}`;
    if (state.basketFor !== key) { state.basket = {}; state.basketFor = key; }
    root.innerHTML = shopBar('marts') + `<div class="mart-dash">${townsHtml(t)}
      <section class="scr mt-mid">${state.view === 'list' ? regionalTab(regional()) : !t ? noTown() : open ? openMart(t) : closedMart(t)}</section>
      ${basketHtml(t, open && state.view === 'week')}</div>`
      + `<datalist id="dl-mart-items">${[...items.keys()].sort().map(n => `<option value="${esc(n)}">`).join('')}</datalist>`;
  }

  function townsHtml(sel) {
    const list = townsList();
    const travelling = camp.all('journeys').some(j => j.status === 'travelling');
    const kind = p => ({ city: 'City', town: 'Town' }[p.kind] || 'Place');
    return `<section class="scr mt-towns"><div class="lbl">Towns</div>
      ${list.map(({ town: p, hidden, here }) => `<button class="mt-town open-mart ${state.view !== 'list' && sel?.id === p.id ? 'sel' : ''}" data-id="${esc(p.id)}">
        <strong>${esc(p.name)}</strong><span class="small muted">${[kind(p), here ? 'the party is here' : 'closed: the party isn\'t here', hidden ? '🔒 hidden' : '', (p.mart?.tweaks || []).length ? `${p.mart.tweaks.length} tweak${p.mart.tweaks.length > 1 ? 's' : ''}` : ''].filter(Boolean).join(' · ')}</span></button>`).join('')
        || `<p class="muted small">${travelling ? 'The party is on the road, so no Pokemart is open.' : 'The party isn\'t in a town with a Pokemart.'} Set where they are on <a href="#travel">Travel</a>.</p>`}
      ${camp.isOwner && list.length > 1 ? '<p class="muted small">Only the party\'s town opens. The others are listed for you alone, for their tweaks.</p>' : ''}
      <span class="spacer-v"></span>
      <button class="key reg-open ${state.view === 'list' ? 'on' : ''}">Regional item list</button></section>`;
  }
  const noTown = () => `<p class="muted">No Pokemart is open. Only the Pokemart of the town the party is in opens, and only it gets stock: at the Sunday night restock, or when the party arrives.</p>`;

  function martHead(t, label) {
    const hidden = townColl(t.id) === 'gm_locations';
    const chip = (v, l) => `<button class="chip mt-view ${state.view === v ? 'on' : ''}" data-view="${v}">${l}</button>`;
    return `<div class="mt-head"><div class="grow"><div class="lbl">${esc(label)}</div><h1 class="g">${esc(t.name)} Mart ${hidden ? '<span class="st-pill gm">🔒 Hidden</span>' : ''}</h1></div>
      <div class="chips">${chip('week', 'This week')}${chip('past', 'Past weeks')}${chip('tweaks', 'Town tweaks')}</div></div>`;
  }

  function closedMart(t) {
    return `<div class="mt-head"><div class="grow"><div class="lbl">Closed</div><h1 class="g">${esc(t.name)} Mart</h1></div></div>
      <p>The party isn't in ${esc(t.name)}, so its Pokemart is closed to them. It opens, with this week's stock, when they arrive.</p>
      ${camp.isOwner ? tweaksCard(t, listFor(t)) : ''}`;
  }

  function openMart(t) {
    const cur = thisWeek();
    const kind = { city: 'City', town: 'Town' }[t.kind] || 'Place';
    if (state.view === 'tweaks') return martHead(t, `${kind} · this town's changes`) + tweaksCard(t, listFor(t));
    if (state.view === 'past') {
      const weeks = [...new Set([...camp.all('stock'), ...(camp.isOwner ? camp.all('gm_stock') : [])].filter(x => x.locationId === t.id && x.week !== cur).map(x => x.week))].sort().reverse();
      const week = weeks.includes(state.week) ? state.week : weeks[0];
      const s = week && stockFor(week, t.id);
      return martHead(t, `${kind} · past weeks`) + (weeks.length
        ? `<label class="small mt-week">Week <select class="week">${weeks.map(w => `<option value="${esc(w)}" ${w === week ? 'selected' : ''}>${esc(D.shortDate(w))} – ${esc(D.shortDate(D.addDays(w, 6)))}</option>`).join('')}</select></label>
          ${s ? shelf(s, true) : '<p class="muted">No stock that week.</p>'}`
        : '<p class="muted">No past weeks yet.</p>');
    }
    const s = stockFor(cur, t.id);
    return martHead(t, `${kind} · stock for the week of ${D.shortDate(cur)}`)
      + (s ? shelf(s, false) + `<div class="small muted">Rolled ${s.from === 'restock' ? 'at the Sunday night restock' : 'by hand'}${s.gameDate ? ` (${esc(D.shortDate(s.gameDate))})` : ''} by ${esc(s.rolledBy)}. Restocks on Sunday night. Any member can buy.</div>`
        : `<div class="mt-empty"><p>No stock for this week yet.</p>${regional().items.length ? '<button class="primary big-end roll-one">Roll this week\'s stock</button>' : '<p class="muted small">The regional list is empty: fill it with <strong>Regional item list</strong> first.</p>'}</div>`);
  }

  function shelf(s, past) {
    if (!s.items.length) return '<p class="muted">The shelves are empty this week.</p>';
    return `<div class="mt-grid">${s.items.map((line, i) => {
      const row = items.get(line.item);
      const text = row ? String(row.Effect || row.Description || '').replace(/\s+/g, ' ') : '';
      const out = line.qty !== null && line.left <= 0;
      const inB = state.basket[i] || 0;
      const room = line.qty === null || line.left > inB;
      return `<div class="mt-card ${out ? 'out' : ''} ${inB && !past ? 'sel' : ''}">
        <span class="st-row"><strong class="grow">${esc(line.item)}</strong>${line.local ? '<span class="badge muted" title="Suits the town\'s surrounds">local</span>' : ''}<span class="g price">${P(line.price)}</span></span>
        ${line.note ? `<span class="small">${esc(line.note)}</span>` : ''}
        ${text ? `<span class="small muted mt-what" title="${esc(text)}">${esc(text.length > 90 ? text.slice(0, 88) + '…' : text)}</span>` : ''}
        <span class="st-row"><span class="grow small mt-left ${out ? 'neg' : 'pos'}">${line.qty === null ? 'Always in stock' : out ? 'Sold out' : `${line.left} in stock`}</span>
          ${past || out ? '' : `<button class="key small-key add-b" data-i="${i}" ${room ? '' : 'disabled'} aria-label="Add one ${esc(line.item)} to the basket">+ Add</button>`}</span></div>`;
    }).join('')}</div>`;
  }

  function basketHtml(t, open) {
    const bs = buyers();
    if (!bs.some(([id]) => id === state.buyer)) state.buyer = bs[0][0];
    const s = open ? stockFor(thisWeek(), t.id) : null;
    const lines = s ? Object.entries(state.basket).filter(([i, n]) => n > 0 && s.items[i]).map(([i, n]) => ({ i: +i, n, line: s.items[i], cost: M.cost(s.items[i], n) })) : [];
    const total = lines.reduce((a, l) => a + l.cost, 0);
    const have = money(state.buyer);
    const who = bs.find(([id]) => id === state.buyer)?.[1] || '';
    return `<section class="scr mt-basket"><div class="lbl">Basket</div>
      <label class="stack"><span class="lbl">Buyer</span><select class="buyer">${bs.map(([id, n]) => `<option value="${esc(id)}" ${id === state.buyer ? 'selected' : ''}>${esc(n)} · ${P(money(id))}</option>`).join('')}</select></label>
      ${!open ? '<p class="muted small">Open this week\'s stock at the party\'s town to fill the basket.</p>'
        : lines.length ? lines.map(l => `<div class="mt-line"><button class="key icon-key b-less" data-i="${esc(l.i)}" aria-label="One fewer ${esc(l.line.item)}">−</button><strong class="q">${esc(l.n)}</strong>
            <button class="key icon-key b-more" data-i="${esc(l.i)}" ${l.line.qty === null || l.line.left > l.n ? '' : 'disabled'} aria-label="One more ${esc(l.line.item)}">+</button>
            <span class="grow">${esc(l.line.item)}</span><strong>${P(l.cost)}</strong></div>`).join('')
        : '<p class="muted small">Tap <strong>+ Add</strong> on an item.</p>'}
      ${lines.length ? `<div class="lcd mt-total"><div><span>Total</span><strong class="g">${P(total)}</strong></div><div><span>${esc(who)} after</span><strong class="${have - total < 0 ? 'neg' : ''}">${P(have - total)}</strong></div></div>` : ''}
      <span class="spacer-v"></span>
      ${lines.length ? `<button class="primary big-end buy-basket" ${total > have ? 'disabled' : ''}>Buy for ${P(total)}</button>
        <div class="small muted center">${total > have ? `${esc(who)} has only ${P(have)}.` : `Goes to ${esc(who)}'s Bag and ledger. Undo from the Bag puts it back on the shelf.`}</div>` : ''}
    </section>`;
  }

  // ---------------------------------------------------------------- the regional list
  function regionalTab(reg) {
    const ed = camp.isOwner, off = ed ? '' : 'disabled';
    const noPrice = reg.items.filter(r => !(C.itemPrice(items.get(r.item))));
    return `<div class="mt-head"><div class="grow"><div class="lbl">Every mart's stock</div><h1 class="g">Regional item list</h1></div></div>
      <p class="muted small">Each week a mart puts every <strong>Always</strong> item on the shelf with no limit, then draws <strong>Items a week</strong> different items by weight (higher comes up more often; 0 never), each with a quantity from Min to Max. Prices come from the item list; a town can change them. Changes apply from the next restock.
        Each town also stocks Honey (inland) or Bait (on the coast), and berries and gear that suit its surrounds: set those in the town's <strong>Town tweaks</strong>. The default list has the everyday basics always in stock (a Pokedoll comes in a random Pokemon's shape) and 20 items a week, cheaper ones more often.</p>
      ${ed ? '' : '<p class="note">Only the campaign owner can change this list.</p>'}
      <label class="inline-num">Items a week <input type="number" class="picks" min="0" max="60" value="${esc(reg.picks ?? M.DEFAULT_PICKS)}" inputmode="numeric" ${off}></label>
      ${reg.items.length ? `<div class="wild-wrap"><table class="items mart-list"><thead><tr><th>Item</th><th>Price</th><th>Always</th><th>Weight</th><th>Min</th><th>Max</th>${ed ? '<th></th>' : ''}</tr></thead><tbody>
        ${reg.items.map((r, i) => `<tr data-i="${i}"><td>${esc(r.item)}</td><td class="small">${C.itemPrice(items.get(r.item)) ? P(C.itemPrice(items.get(r.item))) : '<span class="warn-text">none</span>'}</td>
          <td><input type="checkbox" class="reg-f" data-k="always" ${r.always ? 'checked' : ''} ${off} aria-label="${esc(r.item)} always in stock"></td>
          <td><input type="number" class="reg-f pts" data-k="weight" ${off} min="0" value="${esc(r.weight)}" ${r.always ? 'disabled' : ''} aria-label="${esc(r.item)} weight" inputmode="numeric"></td>
          <td><input type="number" class="reg-f pts" data-k="min" ${off} min="1" value="${esc(r.min)}" ${r.always ? 'disabled' : ''} aria-label="${esc(r.item)} least" inputmode="numeric"></td>
          <td><input type="number" class="reg-f pts" data-k="max" ${off} min="1" value="${esc(r.max)}" ${r.always ? 'disabled' : ''} aria-label="${esc(r.item)} most" inputmode="numeric"></td>
          ${ed ? `<td><button class="icon reg-del" aria-label="Take ${esc(r.item)} off the list">×</button></td>` : ''}</tr>`).join('')}</tbody></table></div>` : '<p class="muted">Nothing on the list yet.</p>'}
      ${noPrice.length ? `<p class="small warn-text">No price in the item list, so never stocked unless a town sets one: ${noPrice.map(r => esc(r.item)).join(', ')}.</p>` : ''}
      ${ed ? `<form class="form reg-add row wrap"><label style="flex:1">Add an item <input name="item" list="dl-mart-items" maxlength="60" required></label>
        <button class="primary">Add</button></form>
      <div class="row wrap end">${items.size ? `<button class="key reg-default">${reg.items.length ? 'Replace with the default list…' : 'Fill from the item list'}</button>` : '<span class="muted small">Load the rules data to fill the list from the item list.</span>'}</div>` : ''}
    `;
  }

  async function saveRegional(change, label) {
    if (!camp.isOwner) { toast('Only the campaign owner can change the regional list.', { error: true }); return; }
    const reg = regional();
    change(reg);
    await camp.put('marts', reg, label);
  }

  const OPS = [['add', 'Add or set'], ['change', 'Change'], ['remove', 'Remove']];
  function tweaksCard(t, list) {
    const tw = t.mart?.tweaks || [];
    const biome = biomeOf(t);
    const coastal = M.isCoastal(t, biome), sur = M.surroundsOf(t, biome);
    const guessed = typeof t.mart?.coastal !== 'boolean' || !Array.isArray(t.mart?.surrounds);
    return `<div class="mt-tweaks"><div class="lbl">Where it is</div>
      <p class="muted small">A coastal mart always stocks Bait, an inland one Honey. Each surround adds its gear, always in stock, and the town rolls its berries a week.${guessed ? ' ⚠️ Not set for this town yet: guessed from its description.' : ''}</p>
      <div class="row wrap"><label class="check"><input type="checkbox" class="tw-coast" ${coastal ? 'checked' : ''}> On the coast</label>
        <label class="inline-num">Berries a week <input type="number" class="tw-berries pts" min="0" max="20" value="${esc(M.berriesOf(t, biome))}" inputmode="numeric"></label></div>
      <div class="chips wrap">${Object.entries(M.SURROUNDS).map(([k, x]) => `<label class="chip ${sur.includes(k) ? 'on' : ''}" title="${esc(x.items.join(', '))}"><input type="checkbox" class="tw-sur" data-k="${k}" ${sur.includes(k) ? 'checked' : ''} hidden> ${esc(x.label)}</label>`).join('')}</div>
      <div class="lbl">This town's changes</div>
      <p class="muted small">Changes to the regional list for this mart only: add an item (a coastal town's Dive Balls), remove one, or change its weight, quantity or price. Leave a box empty to keep the regional value. They apply from the next restock.</p>
      ${tw.length ? `<div class="wild-wrap"><table class="items tweaks"><thead><tr><th>Item</th><th>Change</th><th>Always</th><th>Weight</th><th>Min</th><th>Max</th><th>Price</th><th></th></tr></thead><tbody>
        ${tw.map((x, i) => `<tr data-i="${i}"><td>${esc(x.item)}</td>
          <td><select class="tw-f" data-k="op" aria-label="What to do with ${esc(x.item)}">${OPS.map(([v, l]) => `<option value="${v}" ${x.op === v ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
          ${x.op === 'remove' ? '<td colspan="5" class="muted small">Not stocked here</td>' : `
          <td><input type="checkbox" class="tw-f" data-k="always" ${x.always ? 'checked' : ''} aria-label="${esc(x.item)} always in stock"></td>
          ${['weight', 'min', 'max', 'price'].map(k => `<td><input type="number" class="tw-f pts" data-k="${k}" min="0" value="${esc(x[k] ?? '')}" placeholder="—" aria-label="${esc(x.item)} ${k}" inputmode="numeric"></td>`).join('')}`}
          <td><button class="icon tw-del" aria-label="Drop the change to ${esc(x.item)}">×</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted small">No changes: this mart uses the regional list as it is.</p>'}
      <form class="form tw-add row wrap"><label style="flex:1">Item <input name="item" list="dl-mart-items" maxlength="60" required></label>
        <label>Change <select name="op">${OPS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></label>
        <button class="primary">Add change</button></form>
      <details><summary class="small">This mart's list (${list.length} items)</summary>
        <table class="items small"><thead><tr><th>Item</th><th>Price</th><th>Stock</th></tr></thead><tbody>
        ${list.map(r => `<tr><td>${esc(r.item)}${r.tweaked ? ' <span class="badge muted">changed here</span>' : ''}</td><td>${r.price ? P(r.price) : '<span class="warn-text">none</span>'}</td>
          <td>${r.always ? 'Always' : `weight ${r.weight}, ${r.min}–${r.max}`}</td></tr>`).join('')}</tbody></table></details>
    </div>`;
  }

  async function saveTweaks(t, change, label) {
    const fresh = camp.get(townColl(t.id), t.id);
    const mart = { ...(fresh.mart || {}), tweaks: [...(fresh.mart?.tweaks || [])] };
    change(mart.tweaks);
    await camp.put(townColl(t.id), { ...fresh, mart }, label);
  }

  // ---------------------------------------------------------------- buying
  async function buy(t, week, i, n) {
    const coll = stockColl(week, t.id);
    const s = camp.get(coll, M.stockId(week, t.id));
    const line = s?.items[i];
    if (!line) return;
    n = Math.max(1, Math.trunc(+n || 1));
    if (line.qty !== null && n > line.left) { toast(`Only ${line.left} ${line.item} left.`, { error: true }); return; }
    const holder = state.buyer;
    const name = holder === 'stash' ? 'The party stash' : camp.get('trainers', holder)?.name;
    const price = M.cost(line, n);
    const have = money(holder);
    if (price > have) { toast(`${name} has ${P(have)}: ${n} ${line.item} costs ${P(price)}.`, { error: true }); return 0; }
    if (line.qty !== null) line.left -= n;
    await camp.put(coll, s);
    await camp.put('ledger', { id: newId(), at: Date.now(), by: me, gameDate: camp.today(), holder, item: line.item, qty: n, money: -price,
      reason: 'bought', note: `${t.name} Pokemart${line.note ? ` · ${line.note}` : ''}`, mart: { coll, id: s.id, item: line.item } });
    return price;
  }

  // ---------------------------------------------------------------- events
  root.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    const t = selected();
    if (b.matches('.reg-open')) { state.view = 'list'; return draw(); }
    if (b.matches('.open-mart')) { state.week = null; state.town = b.dataset.id; if (state.view === 'list') state.view = 'week'; history.replaceState(null, '', `#marts/${b.dataset.id}`); return draw(); }
    if (b.matches('.mt-view')) { state.view = b.dataset.view; return draw(); }
    const sh = t && stockFor(thisWeek(), t.id);
    if (b.matches('.add-b, .b-more') && sh) { const i = +b.dataset.i, line = sh.items[i]; const n = (state.basket[i] || 0) + 1; if (line && (line.qty === null || n <= line.left)) state.basket[i] = n; return draw(); }
    if (b.matches('.b-less')) { const i = +b.dataset.i; state.basket[i] = Math.max(0, (state.basket[i] || 0) - 1); return draw(); }
    if (b.matches('.buy-basket') && t && M.partyTown(camp)?.id === t.id) {
      b.disabled = true;
      const who = buyers().find(([id]) => id === state.buyer)?.[1] || '';
      let spent = 0, n = 0;
      for (const [i, q] of Object.entries(state.basket)) if (q > 0) { const c = await buy(t, thisWeek(), +i, q); if (c) { spent += c; n += q; } }
      state.basket = {};
      draw();
      if (n) toast(`${who} bought ${n} item${n > 1 ? 's' : ''} for ${P(spent)}.`);
      return;
    }
    if (b.matches('.roll-one') && t && M.partyTown(camp)?.id === t.id) {
      b.disabled = true;
      await M.restock(camp, thisWeek(), { only: [t.id], items, from: 'by hand', gameDate: camp.today() });
      return toast(`${t.name}'s stock is rolled and logged.`);
    }

    if (b.matches('.reg-del')) {
      const i = +b.closest('tr').dataset.i, name = regional().items[i]?.item;
      return saveRegional(r => r.items.splice(i, 1), `Regional mart list: removed ${name}`);
    }
    if (b.matches('.reg-default')) {
      if (regional().items.length && !await confirmBox('Default list', 'Replace the whole regional list with the default built from the item list? Towns keep their own changes.', { yes: 'Replace', danger: true })) return;
      const list = M.defaultList(items);
      return saveRegional(r => { r.items = list; r.picks ??= M.DEFAULT_PICKS; }, 'Regional mart list: the default');
    }
    if (b.matches('.tw-del') && t) {
      const i = +b.closest('tr').dataset.i, name = t.mart?.tweaks?.[i]?.item;
      return saveTweaks(t, tw => tw.splice(i, 1), `${t.name} mart: dropped the change to ${name}`);
    }
  });

  root.addEventListener('change', async e => {
    const el = e.target;
    const t = selected();
    if (el.matches('.week')) { state.week = el.value; return draw(); }
    if (el.matches('.buyer')) { state.buyer = el.value; el.blur(); return draw(); }
    if (el.matches('.picks')) return saveRegional(r => { r.picks = Math.max(0, Math.min(60, Math.trunc(+el.value || 0))); }, 'Regional mart list: items a week');
    if (el.matches('.reg-f')) {
      const i = +el.closest('tr').dataset.i, k = el.dataset.k;
      const v = k === 'always' ? el.checked : Math.max(k === 'weight' ? 0 : 1, Math.trunc(+el.value || 0));
      el.blur();
      return saveRegional(r => {
        const row = r.items[i]; if (!row) return;
        row[k] = v;
        if (row.min > row.max) { if (k === 'min') row.max = row.min; else row.min = row.max; }
      }, `Regional mart list: ${regional().items[i]?.item}`);
    }
    if (el.matches('.tw-coast, .tw-sur, .tw-berries') && t) {
      const biome = biomeOf(t);
      const fresh = camp.get(townColl(t.id), t.id);
      const mart = { ...(fresh.mart || {}), tweaks: [...(fresh.mart?.tweaks || [])] };
      mart.coastal = M.isCoastal(fresh, biome);
      mart.surrounds = M.surroundsOf(fresh, biome);
      if (el.matches('.tw-coast')) mart.coastal = el.checked;
      if (el.matches('.tw-sur')) mart.surrounds = el.checked ? [...new Set([...mart.surrounds, el.dataset.k])] : mart.surrounds.filter(k => k !== el.dataset.k);
      if (el.matches('.tw-berries')) mart.berries = Math.max(0, Math.min(20, Math.trunc(+el.value || 0)));
      el.blur();
      return camp.put(townColl(t.id), { ...fresh, mart }, `${t.name} mart: where it is`);
    }
    if (el.matches('.tw-f') && t) {
      const i = +el.closest('tr').dataset.i, k = el.dataset.k;
      const v = k === 'always' ? el.checked : k === 'op' ? el.value : el.value === '' ? null : Math.max(0, Math.trunc(+el.value));
      el.blur();
      return saveTweaks(t, tw => { if (tw[i]) tw[i] = { ...tw[i], [k]: v }; }, `${t.name} mart: ${t.mart?.tweaks?.[i]?.item}`);
    }
  });

  root.addEventListener('focusout', () => setTimeout(() => { if (pending) draw(); }, 0));

  const matchItem = v => { const s = String(v || '').trim().toLowerCase(); return [...items.keys()].find(k => k.toLowerCase() === s) || String(v || '').trim(); };
  root.addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    const t = selected();
    if (f.matches('.reg-add')) {
      const name = matchItem(f.item.value);
      if (!name) return;
      if (regional().items.some(r => r.item.toLowerCase() === name.toLowerCase())) { toast(`${name} is on the list already.`, { error: true }); return; }
      const price = C.itemPrice(items.get(name));
      await saveRegional(r => { r.items = [...r.items, { item: name, weight: 1, min: 1, max: price && price <= 300 ? 5 : 2, always: false }].sort((a, b) => a.item.localeCompare(b.item)); }, `Regional mart list: added ${name}`);
      if (!price) toast(`${name} has no price in the item list: set one in a town's changes for it to be stocked there.`);
      return;
    }
    if (f.matches('.tw-add') && t) {
      const name = matchItem(f.item.value);
      if (!name) return;
      if ((t.mart?.tweaks || []).some(x => x.item.toLowerCase() === name.toLowerCase())) { toast(`${name} already has a change here.`, { error: true }); return; }
      const inList = listFor({ ...t, mart: { ...t.mart, tweaks: [] } }).find(r => r.item.toLowerCase() === name.toLowerCase());
      const op = f.op.value === 'change' && !inList ? 'add' : f.op.value;
      const row = op === 'remove' ? { item: name, op } : op === 'add' && !inList ? { item: name, op, weight: 2, min: 1, max: 3, price: null, always: false } : { item: name, op, weight: null, min: null, max: null, price: null, always: inList?.always ?? false };
      await saveTweaks(t, tw => tw.push(row), `${t.name} mart: ${op} ${name}`);
    }
  });

  // the party's town has no stock this week (they arrived on another device, or before a list existed)
  let stocking = false;
  const stockIfNeeded = async () => {
    const here = M.partyTown(camp);
    if (stocking || !here || stockFor(thisWeek(), here.id) || !regional().items.length) return;
    stocking = true;
    try { await M.stockHere(camp, camp.today(), { items }); } catch (err) { console.error('stock', err); }
    stocking = false;
  };
  draw();
  M.loadItems(camp).then(m => { items = m; draw(); stockIfNeeded(); });
  return {
    update(coll) {
      if (coll === 'rules') { M.loadItems(camp).then(m => { items = m; draw(); }); return; }
      if (['marts', 'stock', 'gm_stock', 'locations', 'gm_locations', 'meta', 'ledger', 'trainers', 'journeys'].includes(coll)) draw();
      if (coll === 'meta' || coll === 'journeys') stockIfNeeded();
    },
  };
}
