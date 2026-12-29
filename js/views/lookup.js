// Rules lookup (feature 14): search moves, abilities, items, the dex, archetypes and apps.
// The rules data lives in the open campaign (js/rules.js), so the lookup needs a campaign open.
// The campaign's setting decides which dex and item list show (Tasmere or Standard).
import { esc, md, toast } from '../ui.js';
import { load, search, FILTERS, NoRulesError, saveRulesFile } from '../rules.js';
import { teraOn } from '../characters.js';

const PLURAL = { Pokemon: 'Pokemon', Ability: 'Abilities' };

export function mount(root, ctx, param = '') {
  const camp = ctx.campaign;
  const cfg = camp?.record.config || {};
  const setting = cfg.dex || (camp?.record.setting === 'standard' ? 'standard' : camp ? 'tasmere' : null);
  const state = { q: '', label: null, open: null };
  let data = null;

  if (!camp) {
    root.innerHTML = `<section class="card"><h1>Rules lookup</h1>
      <p>Open a campaign to look up the rules. The rules data is kept inside each campaign, where only its players can read it.</p>
      <button class="primary go-c">Go to campaigns</button></section>`;
    root.querySelector('.go-c').onclick = () => ctx.go('campaigns');
    return {};
  }

  root.innerHTML = `
    <section class="card">
      <h1>Rules lookup</h1>
      <input class="q" type="search" placeholder="Search: a Pokemon, move, ability, item…" aria-label="Search the rules" autocomplete="off">
      <div class="chips" role="group" aria-label="Show only">
        <button class="chip on" data-l="">All</button>
        ${FILTERS.map(f => `<button class="chip" data-l="${f}">${PLURAL[f] || f + 's'}</button>`).join('')}
      </div>
      <p class="muted small meta">Loading the rules…</p>
    </section>
    <section class="results"></section>`;
  const $ = s => root.querySelector(s);

  function renderResults() {
    if (!data) return;
    // the Tera Orb item only shows when the campaign plays with Terastallization
    const hits = search(data, state.q, { label: state.label, setting })
      .filter(e => teraOn(camp) || !(e.label === 'Item' && /^Tera Orb$/i.test(e.name)));
    $('.results').innerHTML = hits.length ? `<ul class="plain hits">${hits.map((e, i) => `
      <li class="card hit ${state.open === i ? 'open' : ''}">
        <button class="hit-head" data-i="${i}" aria-expanded="${state.open === i}">
          <span class="name">${esc(e.name)}</span>
          <span class="badge">${esc(e.label)}</span>
          <span class="muted small sec">${esc(e.section)}</span>
        </button>
        ${state.open === i ? detail(e) : ''}
      </li>`).join('')}</ul>` : `<p class="card muted">Nothing matches "${esc(state.q)}".</p>`;
  }

  function detail(e) {
    const rows = e.columns.slice(1).filter(c => e.row[c] && e.row[c] !== '-');
    return `<dl class="fields">${rows.map(c => `<dt>${esc(c)}</dt><dd>${md(e.row[c])}</dd>`).join('')}</dl>
      <p class="muted small">From ${esc(e.source)}, ${esc(e.section)}</p>`;
  }

  function noRules() {
    $('.meta').innerHTML = camp.isOwner
      ? `This campaign has no rules data yet. Load <code>App-Import/rules-data.json</code>, made by <code>tools/build_data.py</code>.
         <label class="file-pick">Rules data file <input type="file" class="rules-file" accept=".json,application/json"></label>`
      : 'This campaign has no rules data yet. The campaign owner needs to load it.';
  }

  async function refresh() {
    try {
      data = await load(camp);
      const which = setting ? ` Showing the ${setting === 'tasmere' ? 'Tasmere' : 'Standard'} dex and items for this campaign.` : '';
      $('.meta').textContent = `${data.entries.length.toLocaleString()} entries. Rules data built ${data.built}.${which}${data.incomplete ? ' Some parts are still arriving.' : ''}`;
      renderResults();
    } catch (err) {
      if (err instanceof NoRulesError) noRules();
      else { $('.meta').textContent = err.message; $('.meta').classList.add('neg'); }
    }
  }

  let timer;
  $('.q').addEventListener('input', e => {
    clearTimeout(timer);
    timer = setTimeout(() => { state.q = e.target.value; state.open = null; renderResults(); }, 120);
  });
  root.addEventListener('click', e => {
    const chip = e.target.closest('.chip');
    if (chip) {
      root.querySelectorAll('.chip').forEach(c => c.classList.toggle('on', c === chip));
      state.label = chip.dataset.l || null; state.open = null; renderResults(); return;
    }
    const head = e.target.closest('.hit-head');
    if (head) { const i = +head.dataset.i; state.open = state.open === i ? null : i; renderResults(); }
  });
  root.addEventListener('change', async e => {
    if (!e.target.classList.contains('rules-file') || !e.target.files[0]) return;
    const file = e.target.files[0];
    $('.meta').textContent = 'Loading the rules data…';
    try { await saveRulesFile(camp, JSON.parse(await file.text())); toast('Rules data loaded.'); }
    catch (err) { toast(err instanceof SyntaxError ? "That file isn't valid JSON." : err.message, { error: true }); noRules(); }
  });

  // #lookup/<name>: open with that search (used by links from notes)
  if (param) { state.q = decodeURIComponent(param); $('.q').value = state.q; }
  refresh();
  $('.q').focus();
  return { update: coll => { if (coll === 'rules') refresh(); } };
}
