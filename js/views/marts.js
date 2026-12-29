// Pokemarts (feature 5): every town's mart and its stock this week, buying, past weeks, each
// town's tweaks, and the regional item list.
//
// #marts            the marts, and the regional list
// #marts/<town id>  one town's mart
//
// Every member can buy, roll a missing week's stock, and edit the regional list and the tweaks of
// the towns they can see. Only the owner sees hidden towns' marts.
import { esc, md, toast, confirmBox } from '../ui.js';
import { newId } from '../backend.js';
import * as C from '../characters.js';
import * as D from '../days.js';
import * as M from '../marts.js';

export function mount(root, ctx, param = '') {
  const camp = ctx.campaign;
  const me = camp.me.email;
  const state = { tab: 'marts', week: null, buyer: null };
  let items = new Map();
  let pending = false;

  const regional = () => camp.get('marts', 'regional') || { id: 'regional', items: [], picks: M.DEFAULT_PICKS };
  const town = () => (param ? camp.get('locations', param) || (camp.isOwner ? camp.get('gm_locations', param) : null) : null);
  const townColl = id => (camp.get('locations', id) ? 'locations' : 'gm_locations');
  const thisWeek = () => M.weekOf(camp.today());
  const stockFor = (week, id) => camp.get('stock', M.stockId(week, id)) || (camp.isOwner ? camp.get('gm_stock', M.stockId(week, id)) : null);
  const stockColl = (week, id) => (camp.get('stock', M.stockId(week, id)) ? 'stock' : 'gm_stock');
  const buyers = () => {
    const ts = camp.all('trainers').filter(t => camp.isOwner || t.owner === me).sort((a, b) => (b.owner === me) - (a.owner === me) || a.name.localeCompare(b.name));
    return [...ts.map(t => [t.id, t.name]), ['stash', 'Party stash']];
  };
  const money = holder => C.holdings(camp.all('ledger'), holder).money;
  const P = n => `P${(+n || 0).toLocaleString()}`;

  // ---------------------------------------------------------------- drawing
  function draw() {
    const el = document.activeElement;
    if (el && root.contains(el) && el.matches('input, textarea, select')) { pending = true; return; }
    pending = false;
    const t = town();
    root.innerHTML = (param && t ? townPage(t) : listPage()) + `<datalist id="dl-mart-items">${[...items.keys()].sort().map(n => `<option value="${esc(n)}">`).join('')}</datalist>`;
  }

  function listPage() {
    const week = thisWeek();
    const here = M.partyTown(camp);
    const reg = regional();
    const others = camp.isOwner ? M.martTowns(camp).filter(x => x.town.id !== here?.id) : [];
    const travelling = camp.all('journeys').some(j => j.status === 'travelling');
    const s = here ? stockFor(week, here.id) : null;
    const n = s ? s.items.filter(i => i.qty === null || i.left > 0).length : 0;
    return `<section class="card">
      <header class="row wrap"><h1>Shopping</h1><span class="spacer"></span><a class="button-like" href="#trades">Trades</a><a class="button-like" href="#breeding">Buy and sell Pokemon</a></header>
      <h2>Pokemarts</h2>
      <div class="chips" role="tablist">
        <button class="chip tab ${state.tab === 'marts' ? 'on' : ''}" data-tab="marts" role="tab" aria-selected="${state.tab === 'marts'}">Marts</button>
        <button class="chip tab ${state.tab === 'list' ? 'on' : ''}" data-tab="list" role="tab" aria-selected="${state.tab === 'list'}">Regional list</button></div>
      <p class="muted small">Week of ${esc(D.longDate(week))}. Only the Pokemart of the town the party is in opens, and only it gets stock: at the Sunday night restock, or when the party arrives.</p>
    </section>
    ${state.tab === 'list' ? regionalTab(reg) : `
      ${!reg.items.length ? `<p class="card note">The regional list is empty, so marts have nothing to stock. Open <strong>Regional list</strong> to fill it.</p>` : ''}
      ${here ? `<ul class="plain place-list card"><li><button class="row-btn open-mart" data-id="${esc(here.id)}"><span class="name">${esc(here.name)} Pokemart</span>
          ${camp.get('gm_locations', here.id) ? '<span class="badge warn">🔒 Hidden</span>' : ''}
          <span class="muted small sub">${s ? `${n} item${n === 1 ? '' : 's'} on the shelf` : 'No stock this week yet'}</span></button></li></ul>`
        : `<p class="card muted">${travelling ? 'The party is on the road, so no Pokemart is open. ' : 'The party isn\'t in a town with a Pokemart. '}Set where the party is on the <a href="#travel">Travel</a> screen.</p>`}
      ${others.length ? `<details class="card"><summary>Other towns' marts (only you see these)</summary>
        <p class="muted small">For their changes to the regional list. Their shelves aren't stocked or shown until the party is there.</p>
        <ul class="plain place-list">${others.map(({ town: p, hidden }) => `<li><button class="row-btn open-mart" data-id="${esc(p.id)}"><span class="name">${esc(p.name)}</span>
          ${hidden ? '<span class="badge warn">🔒 Hidden</span>' : ''}${(p.mart?.tweaks || []).length ? `<span class="badge muted">${p.mart.tweaks.length} tweak${p.mart.tweaks.length > 1 ? 's' : ''}</span>` : ''}</button></li>`).join('')}</ul></details>` : ''}`}`;
  }

  // ---------------------------------------------------------------- the regional list
  function regionalTab(reg) {
    const noPrice = reg.items.filter(r => !(C.itemPrice(items.get(r.item))));
    return `<section class="card"><h2>Regional item list</h2>
      <p class="muted small">Each week a mart puts every <strong>Always</strong> item on the shelf with no limit, then draws <strong>Items a week</strong> different items by weight (higher comes up more often; 0 never), each with a quantity from Min to Max. Prices come from the item list; a town can change them. Changes apply from the next restock.
        ⚠️ The rules give no mart list: the default is the app's starting point, built from the item list (cheaper items more often, in bigger stacks). Change it to suit the campaign.</p>
      <label class="inline-num">Items a week <input type="number" class="picks" min="0" max="60" value="${esc(reg.picks ?? M.DEFAULT_PICKS)}" inputmode="numeric"></label>
      ${reg.items.length ? `<div class="wild-wrap"><table class="items mart-list"><thead><tr><th>Item</th><th>Price</th><th>Always</th><th>Weight</th><th>Min</th><th>Max</th><th></th></tr></thead><tbody>
        ${reg.items.map((r, i) => `<tr data-i="${i}"><td>${esc(r.item)}</td><td class="small">${C.itemPrice(items.get(r.item)) ? P(C.itemPrice(items.get(r.item))) : '<span class="warn-text">none</span>'}</td>
          <td><input type="checkbox" class="reg-f" data-k="always" ${r.always ? 'checked' : ''} aria-label="${esc(r.item)} always in stock"></td>
          <td><input type="number" class="reg-f pts" data-k="weight" min="0" value="${esc(r.weight)}" ${r.always ? 'disabled' : ''} aria-label="${esc(r.item)} weight" inputmode="numeric"></td>
          <td><input type="number" class="reg-f pts" data-k="min" min="1" value="${esc(r.min)}" ${r.always ? 'disabled' : ''} aria-label="${esc(r.item)} least" inputmode="numeric"></td>
          <td><input type="number" class="reg-f pts" data-k="max" min="1" value="${esc(r.max)}" ${r.always ? 'disabled' : ''} aria-label="${esc(r.item)} most" inputmode="numeric"></td>
          <td><button class="icon reg-del" aria-label="Take ${esc(r.item)} off the list">×</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">Nothing on the list yet.</p>'}
      ${noPrice.length ? `<p class="small warn-text">No price in the item list, so never stocked unless a town sets one: ${noPrice.map(r => esc(r.item)).join(', ')}.</p>` : ''}
      <form class="form reg-add row wrap"><label style="flex:1">Add an item <input name="item" list="dl-mart-items" maxlength="60" required></label>
        <button class="primary">Add</button></form>
      <div class="row wrap end">${items.size ? `<button class="reg-default">${reg.items.length ? 'Replace with the default list…' : 'Fill from the item list'}</button>` : '<span class="muted small">Load the rules data to fill the list from the item list.</span>'}</div>
    </section>`;
  }

  async function saveRegional(change, label) {
    const reg = regional();
    change(reg);
    await camp.put('marts', reg, label);
  }

  // ---------------------------------------------------------------- one town's mart
  function townPage(t) {
    const cur = thisWeek();
    if (M.partyTown(camp)?.id !== t.id) {
      return `<section class="card"><header class="row wrap"><button class="back" aria-label="All marts">← Marts</button><h1>${esc(t.name)} Pokemart</h1></header>
        <p>The party isn't in ${esc(t.name)}, so its Pokemart is closed to them. It opens, with this week's stock, when they arrive.</p></section>
        ${camp.isOwner ? tweaksCard(t, M.townList(regional(), t.mart?.tweaks, items)) : ''}`;
    }
    const weeks = [...new Set([cur, ...[...camp.all('stock'), ...(camp.isOwner ? camp.all('gm_stock') : [])]
      .filter(s => s.locationId === t.id).map(s => s.week)])].sort().reverse();
    const week = weeks.includes(state.week) ? state.week : cur;
    const s = stockFor(week, t.id);
    const past = week !== cur;
    const bs = buyers();
    if (!bs.some(([id]) => id === state.buyer)) state.buyer = bs[0][0];
    const list = M.townList(regional(), t.mart?.tweaks, items);
    const hidden = townColl(t.id) === 'gm_locations';
    return `<section class="card">
      <header class="row wrap"><button class="back" aria-label="All marts">← Marts</button><h1>${esc(t.name)} Pokemart</h1>
        ${hidden ? '<span class="badge warn">🔒 Hidden</span>' : ''}<span class="spacer"></span></header>
      <div class="row wrap"><label>Week <select class="week">${weeks.map(w => `<option value="${esc(w)}" ${w === week ? 'selected' : ''}>${esc(D.shortDate(w))} – ${esc(D.shortDate(D.addDays(w, 6)))}${w === cur ? ' (this week)' : ''}</option>`).join('')}</select></label>
        ${!past ? `<label>Buying for <select class="buyer">${bs.map(([id, n]) => `<option value="${esc(id)}" ${id === state.buyer ? 'selected' : ''}>${esc(n)} (${P(money(id))})</option>`).join('')}</select></label>` : ''}</div>
      ${s ? `<p class="muted small">Rolled ${s.from === 'restock' ? 'at the Sunday night restock' : 'by hand'}${s.gameDate ? ` (${esc(D.shortDate(s.gameDate))})` : ''} by ${esc(s.rolledBy)}.${past ? ' A past week: it can be looked at, not bought from.' : ''}</p>` : ''}
    </section>
    <section class="card">
      ${s ? shelf(s, past) : past ? '<p class="muted">No stock that week.</p>'
        : `<p>No stock for this week yet.</p>${regional().items.length ? '<button class="primary roll-one">Roll this week\'s stock</button>' : '<p class="muted small">The regional list is empty: fill it on the Marts screen first.</p>'}`}
    </section>
    ${tweaksCard(t, list)}`;
  }

  function shelf(s, past) {
    if (!s.items.length) return '<p class="muted">The shelves are empty this week.</p>';
    return `<div class="wild-wrap"><table class="items shelf"><thead><tr><th>Item</th><th>Price</th><th>Left</th>${past ? '' : '<th>Buy</th>'}</tr></thead><tbody>
      ${s.items.map((line, i) => {
        const row = items.get(line.item);
        const text = row ? (row.Effect || row.Description || '') : '';
        const out = line.qty !== null && line.left <= 0;
        return `<tr class="${out ? 'struck' : ''}"><td>${text ? `<details><summary>${esc(line.item)}</summary><p class="small">${md(text)}</p></details>` : esc(line.item)}</td>
          <td>${P(line.price)}</td><td>${line.qty === null ? '<span title="Always in stock">∞</span>' : `${line.left}/${line.qty}`}</td>
          ${past ? '' : `<td class="row">${out ? '<span class="muted small">Sold out</span>' : `<input type="number" class="buy-qty pts" min="1" ${line.qty !== null ? `max="${line.left}"` : ''} value="1" aria-label="How many ${esc(line.item)}" inputmode="numeric">
            <button class="buy small" data-i="${i}">Buy</button>`}</td>`}</tr>`;
      }).join('')}</tbody></table></div>
      ${past ? '' : '<p class="muted small">Buying takes the item off the shelf and adds it, and the cost, to the buyer\'s Bag. Undo it in the Bag to put it back on the shelf.</p>'}`;
  }

  const OPS = [['add', 'Add or set'], ['change', 'Change'], ['remove', 'Remove']];
  function tweaksCard(t, list) {
    const tw = t.mart?.tweaks || [];
    return `<section class="card"><h2>This town's changes</h2>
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
    </section>`;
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
    if (price > have) { toast(`${name} has ${P(have)}: ${n} ${line.item} costs ${P(price)}.`, { error: true }); return; }
    if (line.qty !== null) line.left -= n;
    await camp.put(coll, s);
    await camp.put('ledger', { id: newId(), at: Date.now(), by: me, gameDate: camp.today(), holder, item: line.item, qty: n, money: -price,
      reason: 'bought', note: `${t.name} Pokemart`, mart: { coll, id: s.id, item: line.item } });
    toast(`${name} bought ${n} ${line.item} for ${P(price)}.`);
  }

  // ---------------------------------------------------------------- events
  root.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    const t = town();
    if (b.matches('.tab')) { state.tab = b.dataset.tab; return draw(); }
    if (b.matches('.open-mart')) { state.week = null; return ctx.go(`marts/${b.dataset.id}`); }
    if (b.matches('.back')) return ctx.go('marts');
    if (b.matches('.roll-one') && t && M.partyTown(camp)?.id === t.id) {
      b.disabled = true;
      await M.restock(camp, thisWeek(), { only: [t.id], items, from: 'by hand', gameDate: camp.today() });
      return toast(`${t.name}'s stock is rolled and logged.`);
    }
    if (b.matches('.buy') && t && M.partyTown(camp)?.id === t.id) {
      b.disabled = true;
      await buy(t, thisWeek(), +b.dataset.i, b.parentElement.querySelector('.buy-qty').value);
      return;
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
    const t = town();
    if (el.matches('.week')) { state.week = el.value; return draw(); }
    if (el.matches('.buyer')) { state.buyer = el.value; return; }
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
    const t = town();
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
      const inList = M.townList(regional(), [], items).find(r => r.item.toLowerCase() === name.toLowerCase());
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
