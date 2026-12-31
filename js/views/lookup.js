// Rules lookup (feature 14): search moves, abilities, items, the dex, archetypes and apps.
// The rules data lives in the open campaign (js/rules.js), so the lookup needs a campaign open.
// The campaign's setting decides which dex and item list show (Tasmere or Standard).
import { esc, md, mdBlock, toast } from '../ui.js';
import { load, search, FILTERS, NoRulesError, saveRulesFile } from '../rules.js';
import { teraOn, TYPES } from '../characters.js';
import { typeLoz } from '../icons.js';

const PLURAL = { Pokemon: 'Pokemon', Ability: 'Abilities' };

export function mount(root, ctx, param = '') {
  const camp = ctx.campaign;
  const cfg = camp?.record.config || {};
  const setting = cfg.dex || (camp?.record.setting === 'standard' ? 'standard' : camp ? 'tasmere' : null);
  const state = { q: '', label: null, open: 0 };
  let data = null;

  if (!camp) {
    root.innerHTML = `<section class="scr lk-none"><h2 class="g">Rules lookup</h2>
      <p>Open a campaign to look up the rules. The rules data is kept inside each campaign, where only its players can read it.</p>
      <button class="primary go-c">Go to campaigns</button></section>`;
    root.querySelector('.go-c').onclick = () => ctx.go('campaigns');
    return {};
  }

  root.innerHTML = `<div class="lk-pop">
    <input class="q" type="search" placeholder="Search: a Pokemon, move, ability, item…" aria-label="Search the rules" autocomplete="off">
    <div class="lk-bar"><div class="chips" role="group" aria-label="Show only"></div><span class="spacer"></span>
      <span class="lk-setting">${setting === 'standard' ? 'Standard' : 'Tasmere'} setting</span></div>
    <p class="meta lk-meta">Loading the rules…</p>
    <div class="lk-grid"><div class="scr lk-list results"></div><article class="scr lk-detail"></article></div></div>`;
  const $ = s => root.querySelector(s);

  const allowed = e => teraOn(camp) || !(e.label === 'Item' && /^Tera Orb$/i.test(e.name));
  const short = v => { const t = String(v || '').trim(); return t && t !== '-' && t.length <= 28 && !/\n/.test(t); };
  /** The entry's types (a Type column, or Type 1 and Type 2), for its lozenge. */
  const typesOf = e => e.columns.filter(c => /^(type|types|type \d)$/i.test(c)).flatMap(c => String(e.row[c] || '').split(/[\/,]/)).map(x => x.trim()).filter(x => TYPES.includes(x));
  function subOf(e) {
    const vals = e.columns.slice(1).filter(c => !/^(type|types|type \d)$/i.test(c) && short(e.row[c]) && !/^(yes|no)$/i.test(String(e.row[c]).trim())).slice(0, 2).map(c => e.row[c]);
    return [...typesOf(e), ...vals].join(' · ') || e.section;
  }
  function renderResults() {
    if (!data) return;
    // the Tera Orb item only shows when the campaign plays with Terastallization
    const every = search(data, state.q, { setting, limit: 2000 }).filter(allowed);
    const counts = new Map(); for (const e of every) counts.set(e.label, (counts.get(e.label) || 0) + 1);
    $('.chips').innerHTML = `<button class="chip ${state.label ? '' : 'on'}" data-l="">All${state.q ? ` · ${every.length}` : ''}</button>`
      + FILTERS.map(f => `<button class="chip ${state.label === f ? 'on' : ''}" data-l="${f}">${PLURAL[f] || f + 's'}${state.q && counts.get(f) ? ` · ${counts.get(f)}` : ''}</button>`).join('');
    const hits = (state.label ? every.filter(e => e.label === state.label) : every).slice(0, 80);
    if (state.exact) { const i = hits.findIndex(e => e.key === state.exact); if (i >= 0) state.open = i; state.exact = null; }
    if (state.open >= hits.length) state.open = 0;
    $('.results').innerHTML = hits.length ? hits.map((e, i) => `<button class="lk-hit ${state.open === i ? 'on' : ''}" data-i="${i}" aria-pressed="${state.open === i}">
        <span class="grow"><strong>${esc(e.name)}</strong><span class="small">${esc(subOf(e))}</span></span><span class="lbl">${esc(e.label)}</span></button>`).join('')
      : state.label === 'Rule' && !data.entries.some(e => e.label === 'Rule')
        ? `<p class="muted">This campaign's rules data is older than the rule chapters. ${camp.isOwner ? 'Load the new' : 'The campaign owner can load the new'} <code>App-Import/rules-data.json</code> on the Campaigns screen.</p>`
        : `<p class="muted">Nothing matches "${esc(state.q)}".</p>`;
    const e = hits[state.open];
    $('.lk-detail').innerHTML = e ? detail(e) : '<p class="muted">Search for a rule, Pokemon, move, ability, item, Archetype or App.</p>';
  }

  function detail(e) {
    const rows = e.columns.slice(1).filter(c => e.row[c] && e.row[c] !== '-' && !/^(type|types|type \d)$/i.test(c));
    const cells = e.kind === 'rule' ? [] : rows.filter(c => short(e.row[c])), long = rows.filter(c => !short(e.row[c]));
    const ts = typesOf(e);
    return `<div class="lk-head"><div class="grow"><div class="lbl">${esc(e.label)} · ${esc(e.section)}</div><h2 class="g">${esc(e.name)}</h2></div>${ts.length ? typeLoz(ts, { big: true }) : ''}</div>
      ${cells.length ? `<div class="lk-cells">${cells.map(c => `<div class="wl-cell"><span class="lbl">${esc(c)}</span><strong>${md(e.row[c])}</strong></div>`).join('')}</div>` : ''}
      ${e.kind === 'rule' ? `<div class="lk-rule">${mdBlock(e.row.Text)}</div>`
        : long.map(c => `<div class="wl-cell lk-long"><span class="lbl">${esc(c)}</span><div>${md(e.row[c])}</div></div>`).join('')}
      <span class="spacer-v"></span>
      <div class="small lk-src">Source: ${esc(e.source)}, ${esc(e.section)}</div>`;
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
    timer = setTimeout(() => { state.q = e.target.value; state.open = 0; renderResults(); }, 120);
  });
  root.addEventListener('click', e => {
    const chip = e.target.closest('.chip');
    if (chip) { state.label = chip.dataset.l || null; state.open = 0; renderResults(); return; }
    const hit = e.target.closest('.lk-hit');
    if (hit) {
      state.open = +hit.dataset.i; renderResults();
      if (matchMedia('(max-width: 719px)').matches) $('.lk-detail').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
  root.addEventListener('change', async e => {
    if (!e.target.classList.contains('rules-file') || !e.target.files[0]) return;
    const file = e.target.files[0];
    $('.meta').textContent = 'Loading the rules data…';
    try { await saveRulesFile(camp, JSON.parse(await file.text())); toast('Rules data loaded.'); }
    catch (err) { toast(err instanceof SyntaxError ? "That file isn't valid JSON." : err.message, { error: true }); noRules(); }
  });

  // #lookup/<name>: open with that search (used by links from notes)
  // #lookup/Rule:<heading>: open at that section of the rule chapters
  if (param) {
    const q = decodeURIComponent(param), rule = q.match(/^Rule:(.*)$/);
    state.q = rule ? rule[1] : q; $('.q').value = state.q;
    if (rule) { state.label = 'Rule'; state.exact = rule[1].toLowerCase(); }
  }
  refresh();
  $('.q').focus();
  return { update: coll => { if (coll === 'rules') refresh(); } };
}
