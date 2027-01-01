// New campaign setup (feature 26): a step-by-step screen. #setup starts a new campaign;
// #setup/copy/<id> starts one from another campaign's setup (its world, not its play history).
//
// Steps: Basics (name, region, start date), Rules and world (setting, rules data, options, towns
// and routes, marts), then a review. Nothing is saved until the last step's Create button. A copy
// takes the source's towns, routes and marts. Players, LegendKeeper and Discord are set up
// afterwards, from the campaign's "Finish setting up" list.
import { esc, toast } from '../ui.js';
import { Campaign, SETUP_COLLECTIONS } from '../store.js';
import { fromImport, saveImport, copySetup } from '../region.js';
import { checkRulesFile, saveRulesFile } from '../rules.js';
import { defaultList, loadItems, DEFAULT_PICKS } from '../marts.js';
import { longDate } from '../days.js';

const STEPS = ['Basics', 'Rules and world', 'Review'];
const SETTINGS = {
  tasmere: ['Tasmere', 'The TM Dex, Tasmere items and Tasmere archetypes.'],
  standard: ['Standard', 'The full Pokedex and the Standard item list.'],
  custom: ['Custom', 'Pick the dex and item list yourself.'],
};
// An invite code: 10 characters from 31 (no 0/o, 1/l/i), about 49 bits. Bytes of 248 and over are
// skipped so every character is equally likely (248 = 8 × 31).
export function newCode(length = 10) {
  const ABC = 'abcdefghjkmnpqrstuvwxyz23456789';
  let out = '';
  while (out.length < length) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) if (b < 248 && out.length < length) out += ABC[b % 31];
  }
  return out;
}

export function mount(root, ctx, param = '') {
  const [mode, srcId] = param.split('/');
  const source = mode === 'copy' ? ctx.campaigns.find(c => c.id === srcId) : null;
  const local = ctx.backend.kind === 'local';
  const s = {
    step: 0,
    name: source ? `${source.name} (copy)` : '',
    region: source?.region ?? 'Tasmere',
    game: source?.game ?? '',
    setting: source?.setting ?? 'tasmere',
    dex: source?.config?.dex ?? 'tasmere', items: source?.config?.items ?? 'tasmere',
    tera: source?.config?.tera === true,   // Terastallization: off unless turned on
    crafting: source?.config?.crafting === true,   // 🏠 cooking and crafting ingredients: off unless turned on
    calendar: { type: 'gregorian', hemisphere: 'southern', start: '1996-08-31', ...(source?.config?.calendar || {}) },
    sync: {
      legendkeeper: { on: false, world: '', calendar: '', ...(source?.config?.sync?.legendkeeper || {}) },
      discord: { on: false, channel: '', ...(source?.config?.sync?.discord || {}) },
    },
    invite: !local,   // a shared campaign starts with an invite link; the People panel can turn it off
    regionMode: source ? 'copy' : 'import', importWhat: 'all',
    importFile: null, importRecs: null, importError: '',
    rulesFile: null, rulesData: null, rulesInfo: null, rulesError: '',
    martMode: source ? 'copy' : 'default',
  };

  // a styled file picker: the native input stays hidden inside a button-like label
  const filePick = (name, picked, text) => `<label class="file-pick"><input type="file" name="${name}" accept=".json,application/json" hidden>
    <span class="key">${picked ? 'Change file…' : text}</span><span class="small muted">${picked ? esc(picked) : 'No file yet'}</span></label>`;

  function stepHtml() {
    switch (STEPS[s.step]) {
      case 'Basics': return `
        <label>Campaign name <input name="name" required maxlength="80" value="${esc(s.name)}" placeholder="e.g. The Wednesday game"></label>
        <label>Region name <input name="region" maxlength="60" value="${esc(s.region)}"></label>
        <div class="two">
          <label>Start date <input type="date" name="start" value="${esc(s.calendar.start)}"></label>
          <fieldset class="choices inline"><legend>Seasons</legend>
            <label class="check"><input type="radio" name="hemi" value="southern" ${s.calendar.hemisphere === 'southern' ? 'checked' : ''}> Southern</label>
            <label class="check"><input type="radio" name="hemi" value="northern" ${s.calendar.hemisphere === 'northern' ? 'checked' : ''}> Northern</label>
          </fieldset>
        </div>
        <p class="muted small">${startDay()}, on the Gregorian calendar.</p>`;
      case 'Rules and world': return `
        <fieldset class="choices"><legend>Setting</legend>
          ${Object.entries(SETTINGS).map(([k, [label, text]]) => `<label class="choice"><input type="radio" name="setting" value="${k}" ${s.setting === k ? 'checked' : ''}>
            <span><strong>${label}</strong><br><span class="muted small">${text}</span></span></label>`).join('')}
        </fieldset>
        ${s.setting === 'custom' ? `<div class="two">
          <label>Dex <select name="dex"><option value="tasmere" ${s.dex === 'tasmere' ? 'selected' : ''}>TM Dex</option><option value="standard" ${s.dex === 'standard' ? 'selected' : ''}>Full Pokedex</option></select></label>
          <label>Item list <select name="items"><option value="tasmere" ${s.items === 'tasmere' ? 'selected' : ''}>Tasmere items</option><option value="standard" ${s.items === 'standard' ? 'selected' : ''}>Standard items</option></select></label></div>` : ''}
        <div class="su-field"><strong>Rules data</strong>
          <span class="muted small">The dex, moves and items for this setting. It's kept inside the campaign, where only its players can read it.</span>
          ${filePick('rulesfile', s.rulesFile, 'Choose the rules file…')}
          ${s.rulesFile ? `<span class="small ${s.rulesError ? 'neg' : 'ok-text'}">${esc(s.rulesError || `${s.rulesInfo.rows.toLocaleString()} entries, built ${s.rulesInfo.built}`)}</span>`
            : copiedRules() ? `<span class="small ok-text">Comes from ${esc(copiedRules().name)} (built ${esc(copiedRules().rulesBuilt)}), unless you pick a newer file.</span>`
            : '<span class="small warn-text">Without it, the dex, the lookup and the default mart list stay empty until you load it.</span>'}</div>
        <div class="su-opts">
          <label class="check"><input type="checkbox" name="tera" ${s.tera ? 'checked' : ''}> Terastallization <span class="muted small">Tera Orbs and Tera Types</span></label>
          <label class="check"><input type="checkbox" name="crafting" ${s.crafting ? 'checked' : ''}> Crafting <span class="muted small">Loot can turn up cooking and crafting ingredients</span></label>
        </div>
        ${source ? `<div class="su-field"><strong>Towns, routes and marts</strong>
          <span class="small ok-text">Copied from ${esc(source.name)}: its regions, biomes, places and mart list, without its play history.</span></div>` : `
        <fieldset class="choices"><legend>Towns and routes</legend>
          <label class="choice"><input type="radio" name="rmode" value="import" ${s.regionMode === 'import' ? 'checked' : ''}>
            <span><strong>Import a region file</strong><br><span class="muted small">Hidden places and GM notes stay hidden from players.</span></span></label>
          <label class="choice"><input type="radio" name="rmode" value="blank" ${s.regionMode === 'blank' ? 'checked' : ''}>
            <span><strong>Start blank</strong><br><span class="muted small">Build towns and routes on the Region screen.</span></span></label>
        </fieldset>
        ${s.regionMode === 'import' ? `
          ${filePick('rfile', s.importFile, 'Choose the region file…')}
          ${s.importFile ? `<p class="small ${s.importError ? 'neg' : 'ok-text'}">${esc(s.importError || summary(s.importRecs))}</p>` : ''}
          <fieldset class="choices inline"><legend>Import</legend>
            <label class="check"><input type="radio" name="rwhat" value="all" ${s.importWhat === 'all' ? 'checked' : ''}> Everything</label>
            <label class="check"><input type="radio" name="rwhat" value="biomes" ${s.importWhat === 'biomes' ? 'checked' : ''}> Regions and biomes only</label>
          </fieldset>` : ''}
        <fieldset class="choices inline"><legend>Marts</legend>
          <label class="check"><input type="radio" name="mmode" value="default" ${s.martMode === 'default' ? 'checked' : ''}> The setting's default list</label>
          <label class="check"><input type="radio" name="mmode" value="empty" ${s.martMode === 'empty' ? 'checked' : ''}> Start empty</label>
        </fieldset>`}`;
      case 'Review': return `
        <dl class="fields review">
          <dt>Campaign</dt><dd>${esc(s.name || '(no name)')}</dd>
          <dt>Region</dt><dd>${esc(s.region || '—')}</dd>
          <dt>Starts</dt><dd>${esc(startDay())}, ${esc(s.calendar.hemisphere)} seasons</dd>
          <dt>Setting</dt><dd>${esc(SETTINGS[s.setting][0])}</dd>
          <dt>Rules data</dt><dd>${s.rulesInfo ? `Built ${esc(s.rulesInfo.built)}` : copiedRules() ? `From ${esc(copiedRules().name)} (built ${esc(copiedRules().rulesBuilt)})` : '<span class="warn-text">None yet: the dex and lookup stay empty until you load it</span>'}</dd>
          <dt>Options</dt><dd>Terastallization ${s.tera ? 'on' : 'off'} · Crafting ${s.crafting ? 'on' : 'off'}</dd>
          <dt>Towns and routes</dt><dd>${esc(regionSummary())}</dd>
          <dt>Marts</dt><dd>${esc(source ? `Copied from ${source.name}` : s.martMode === 'default' ? (hasRules() ? "The setting's default list" : "The setting's default list, once the rules data is loaded") : 'Start empty')}</dd>
        </dl>
        <p class="muted small">You can invite players and connect LegendKeeper or Discord once the campaign is made.</p>`;
    }
    return '';
  }

  const copiedRules = () => (source?.rulesBuilt ? source : null);
  const hasRules = () => !!s.rulesData || !!copiedRules();
  const startDay = () => longDate(s.calendar.start) || 'No start date';
  const summary = r => r ? `${r.counts.regions} regions, ${r.counts.biomes} biomes, ${r.counts.places} places (${r.counts.hidden} hidden from players)` : '';
  function regionSummary() {
    if (s.regionMode === 'blank') return 'Start blank';
    if (s.regionMode === 'copy') return `Copied from ${source?.name || '?'}`;
    if (!s.importRecs) return 'Import: no file picked yet';
    return `Import ${s.importWhat === 'all' ? 'everything' : 'regions and biomes only'}: ${summary(s.importRecs)}`;
  }

  // as P-Setup: the steps | this step
  const TITLES = { Basics: 'Name the campaign', 'Rules and world': 'Rules and world', Review: 'Check, then create' };
  function render() {
    root.innerHTML = `<div class="setup-dash">
      <nav class="scr su-steps" aria-label="Setup steps"><div class="lbl">${source ? `Copy of ${esc(source.name)}` : 'New campaign'}</div>
        <ol class="plain">${STEPS.map((t, i) => `<li><button type="button" class="su-step go-step ${i === s.step ? 'on' : i < s.step ? 'done' : ''}" data-i="${i}" ${i < s.step ? '' : 'disabled'} ${i === s.step ? 'aria-current="step"' : ''}>
          <span class="su-dot">${i < s.step ? '✓' : i + 1}</span><span>${t === 'Review' ? 'Review and create' : t}</span></button></li>`).join('')}</ol>
        <span class="spacer-v"></span>
        <p class="small muted">Nothing is saved until <strong>Create</strong>, on the last step.</p></nav>
      <form class="scr form step su-main" novalidate>
        <h1 class="g">${TITLES[STEPS[s.step]] || STEPS[s.step]}</h1>
        ${stepHtml()}
        <p class="neg err" role="alert"></p>
        <span class="spacer-v"></span>
        <div class="su-foot">
          <button type="button" class="key cancel">Cancel</button>
          ${s.step > 0 ? '<button type="button" class="key back">Back</button>' : ''}
          <span class="spacer"></span>
          ${s.step < STEPS.length - 1 ? `<button type="submit" class="primary">Next: ${STEPS[s.step + 1]}</button>` : '<button type="submit" class="primary create">Create campaign</button>'}
        </div>
      </form></div>`;
    root.querySelector('input:not([type=radio]):not([type=checkbox]), select, textarea')?.focus();
  }

  // read the current step's fields into s
  function collect() {
    const f = new FormData(root.querySelector('form'));
    const v = k => (f.get(k) ?? '').toString();
    switch (STEPS[s.step]) {
      case 'Basics': s.name = v('name').trim(); s.region = v('region').trim(); s.calendar.hemisphere = v('hemi') || 'southern'; s.calendar.start = v('start'); break;
      case 'Rules and world':
        s.setting = v('setting') || s.setting; s.tera = f.has('tera'); s.crafting = f.has('crafting');
        if (f.has('dex')) { s.dex = v('dex'); s.items = v('items'); }
        s.regionMode = v('rmode') || s.regionMode; s.importWhat = v('rwhat') || s.importWhat; s.martMode = v('mmode') || s.martMode;
        break;
    }
  }

  function problem() {
    switch (STEPS[s.step]) {
      case 'Basics': return !s.name ? 'Give the campaign a name.' : !s.calendar.start ? 'Pick a start date.' : '';
      case 'Rules and world':
        return s.regionMode === 'import' && !s.importRecs ? 'Pick the region file, or choose Start blank.' : '';
    }
    return '';
  }

  async function readImport(file) {
    s.importFile = file.name; s.importRecs = null; s.importError = '';
    try { s.importRecs = fromImport(JSON.parse(await file.text()), s.importWhat); }
    catch (e) { s.importError = e instanceof SyntaxError ? "That file isn't valid JSON." : e.message; }
    s.importData = s.importRecs ? JSON.parse(await file.text()) : null;
    collect(); render();
  }

  async function readRules(file) {
    s.rulesFile = file.name; s.rulesData = null; s.rulesInfo = null; s.rulesError = '';
    try { const data = JSON.parse(await file.text()); s.rulesInfo = checkRulesFile(data); s.rulesData = data; }
    catch (e) { s.rulesError = e instanceof SyntaxError ? "That file isn't valid JSON." : e.message; }
    collect(); render();
  }

  async function create(btn) {
    btn.disabled = true; btn.textContent = 'Creating…';
    const me = ctx.backend.me.email;
    const effSetting = s.setting === 'custom' ? s.dex : s.setting;
    const rec = {
      name: s.name, region: s.region, game: s.game, setting: s.setting,
      ownerEmail: me, members: [me], archived: false,
      inviteCode: s.invite ? newCode() : '',
      config: {
        dex: s.setting === 'custom' ? s.dex : effSetting, items: s.setting === 'custom' ? s.items : effSetting,
        calendar: s.calendar, sync: s.sync, tera: s.tera, crafting: s.crafting,
      },
    };
    try {
      const id = await ctx.backend.createCampaign(rec);
      // wait for the new campaign's first (empty) reads, so a late one can't hide what's written next
      const camp = await new Campaign(ctx.backend, { ...rec, id }).open().whenLoaded();
      if (s.rulesData) {
        btn.textContent = 'Loading the rules data…';
        await saveRulesFile(camp, s.rulesData);
      }
      if (s.regionMode === 'import' && s.importData) {
        btn.textContent = 'Importing the region…';
        await saveImport(camp, fromImport(s.importData, s.importWhat), `Imported ${s.importData.name || 'region'}`);
      } else if (s.regionMode === 'copy' && source) {
        btn.textContent = 'Copying the setup…';
        const srcRec = source;
        const src = ctx.campaign?.id === srcRec.id ? ctx.campaign : await new Campaign(ctx.backend, srcRec).open(SETUP_COLLECTIONS).need(SETUP_COLLECTIONS);
        // a newly picked rules file wins over the copied one
        // the mart list comes too
        await copySetup(src, camp, SETUP_COLLECTIONS.filter(c => !(s.rulesData && c === 'rules')));
        if (!s.rulesData && srcRec.rulesBuilt) await ctx.backend.updateCampaign(id, { rulesBuilt: srcRec.rulesBuilt });
        if (src !== ctx.campaign) src.close();
      }
      btn.textContent = 'Setting up the marts…';
      let martNote = '';
      if (s.regionMode === 'copy') {
        // the mart list came with the copied setup
      } else if (s.martMode === 'default') {
        const items = await loadItems(camp);
        if (items.size) await camp.put('marts', { id: 'regional', items: defaultList(items), picks: DEFAULT_PICKS }, 'Regional mart list: the default');
        else martNote = ' The mart list starts empty until the rules data is loaded (then fill it on the Marts screen).';
      }
      camp.close();
      toast(`${s.name} is ready.${martNote}`);
      const wait = setInterval(() => { if (ctx.campaigns.some(c => c.id === id)) { clearInterval(wait); ctx.openCampaign(id, { view: 'region' }); } }, 100);
      setTimeout(() => clearInterval(wait), 8000);
    } catch (e) {
      console.error(e);
      btn.disabled = false; btn.textContent = 'Create campaign';
      root.querySelector('.err').textContent = `Couldn't create the campaign: ${e.message || e}`;
    }
  }

  root.addEventListener('submit', e => {
    e.preventDefault();
    collect();
    const p = problem();
    if (p) { root.querySelector('.err').textContent = p; return; }
    if (s.step < STEPS.length - 1) { s.step++; render(); } else create(e.submitter || root.querySelector('.create'));
  });
  root.addEventListener('click', e => {
    if (e.target.closest('.back')) { collect(); s.step--; render(); }
    else if (e.target.closest('.go-step')) { const i = +e.target.closest('.go-step').dataset.i; if (i < s.step) { collect(); s.step = i; render(); } }
    else if (e.target.closest('.cancel')) ctx.go('campaigns');
  });
  root.addEventListener('change', e => {
    const n = e.target.name;
    if (n === 'rfile' && e.target.files[0]) { readImport(e.target.files[0]); return; }
    if (n === 'rulesfile' && e.target.files[0]) { readRules(e.target.files[0]); return; }
    if (n === 'rwhat' && s.importData) { collect(); s.importRecs = fromImport(s.importData, s.importWhat); render(); return; }
    // these change which fields the step shows
    if (['setting', 'rmode'].includes(n)) { collect(); render(); }
  });

  render();
  return {};
}
