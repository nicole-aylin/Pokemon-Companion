// New campaign setup (feature 26): a step-by-step screen. #setup starts a new campaign;
// #setup/copy/<id> starts one from another campaign's setup (its world, not its play history).
//
// Steps: Basics, Setting, Calendar, Sync, Players, Region, Marts, then a review. Nothing is saved
// until the last step's Create button. The campaign tables join this screen when they are built.
import { esc, toast } from '../ui.js';
import { Campaign, SETUP_COLLECTIONS } from '../store.js';
import { fromImport, saveImport, copySetup } from '../region.js';
import { checkRulesFile, saveRulesFile } from '../rules.js';
import { defaultList, loadItems, DEFAULT_PICKS } from '../marts.js';

const STEPS = ['Basics', 'Setting', 'Calendar', 'Sync', 'Players', 'Region', 'Marts', 'Review'];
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
    emails: '', invite: !local,
    regionMode: source ? 'copy' : 'import', importWhat: 'all', copyFrom: source?.id || '',
    importFile: null, importRecs: null, importError: '',
    rulesFile: null, rulesData: null, rulesInfo: null, rulesError: '',
    martMode: source ? 'copy' : 'default', martFrom: source?.id || '',
  };

  function stepHtml() {
    switch (STEPS[s.step]) {
      case 'Basics': return `
        <label>Campaign name <input name="name" required maxlength="80" value="${esc(s.name)}" placeholder="e.g. The Wednesday game"></label>
        <label>Region name <input name="region" maxlength="60" value="${esc(s.region)}"></label>
        <label>Game it's for <input name="game" maxlength="60" value="${esc(s.game)}" placeholder="Optional, e.g. Wednesday game or solo"></label>`;
      case 'Setting': return `
        <fieldset class="choices"><legend>Setting</legend>
          ${Object.entries(SETTINGS).map(([k, [label, text]]) => `<label class="choice"><input type="radio" name="setting" value="${k}" ${s.setting === k ? 'checked' : ''}>
            <span><strong>${label}</strong><br><span class="muted small">${text}</span></span></label>`).join('')}
        </fieldset>
        ${s.setting === 'custom' ? `
          <label>Dex <select name="dex"><option value="tasmere" ${s.dex === 'tasmere' ? 'selected' : ''}>TM Dex</option><option value="standard" ${s.dex === 'standard' ? 'selected' : ''}>Full Pokedex</option></select></label>
          <label>Item list <select name="items"><option value="tasmere" ${s.items === 'tasmere' ? 'selected' : ''}>Tasmere items</option><option value="standard" ${s.items === 'standard' ? 'selected' : ''}>Standard items</option></select></label>` : ''}
        <h3>Options</h3>
        <label class="check"><input type="checkbox" name="tera" ${s.tera ? 'checked' : ''}> Terastallization</label>
        <p class="muted small">Off by default. When it's on, trainers have Tera Orbs and Pokemon have Tera Types (Rules/07). You can change it later from the campaign's Options button.</p>
        <label class="check"><input type="checkbox" name="crafting" ${s.crafting ? 'checked' : ''}> Crafting</label>
        <p class="muted small">Off by default. When it's on, loot can turn up cooking and crafting ingredients (berries for cooking, Apricorns and the like). You can change it later from the campaign's Options button.</p>
        <h3>Rules data</h3>
        ${source ? `<p class="muted small">Comes from ${esc(source.name)}${source.rulesBuilt ? ` (built ${esc(source.rulesBuilt)})` : ''}, unless you pick a newer file.</p>` : ''}
        <label>Rules data file <input type="file" name="rulesfile" accept=".json,application/json"></label>
        ${s.rulesFile ? `<p class="${s.rulesError ? 'neg' : 'ok-text'}">${esc(s.rulesError || `${s.rulesFile}: ${s.rulesInfo.rows.toLocaleString()} entries, built ${s.rulesInfo.built}`)}</p>` : ''}
        <p class="muted small">The dex, moves, items and the rest: <code>App-Import/rules-data.json</code>, made by <code>tools/build_data.py</code>. It's kept inside the campaign, where only its players can read it. You can also load it later from the Rules screen.</p>`;
      case 'Calendar': return `
        <label>Calendar <select name="ctype"><option value="gregorian">Gregorian</option></select></label>
        <fieldset class="choices inline"><legend>Hemisphere, for the seasons</legend>
          <label class="check"><input type="radio" name="hemi" value="southern" ${s.calendar.hemisphere === 'southern' ? 'checked' : ''}> Southern</label>
          <label class="check"><input type="radio" name="hemi" value="northern" ${s.calendar.hemisphere === 'northern' ? 'checked' : ''}> Northern</label>
        </fieldset>
        <label>Start date <input type="date" name="start" value="${esc(s.calendar.start)}"></label>
        <p class="muted small">${startDay()}. The current Tasmere game started on Saturday 31 August 1996, with Southern Hemisphere seasons.</p>`;
      case 'Sync': return `
        <p class="muted">Both are off unless you turn them on, and you can change them later. Keys are never saved in the campaign: you enter them on your own device when the day-end helper is built.</p>
        <label class="check"><input type="checkbox" name="lk" ${s.sync.legendkeeper.on ? 'checked' : ''}> Sync days to LegendKeeper</label>
        ${s.sync.legendkeeper.on ? `<div class="indent"><label>World <input name="lkworld" value="${esc(s.sync.legendkeeper.world)}" placeholder="LegendKeeper world name"></label>
          <label>Calendar <input name="lkcal" value="${esc(s.sync.legendkeeper.calendar)}" placeholder="Calendar name in that world"></label></div>` : ''}
        <label class="check"><input type="checkbox" name="dc" ${s.sync.discord.on ? 'checked' : ''}> Post the day-end summary to Discord</label>
        ${s.sync.discord.on ? `<div class="indent"><label>Channel <input name="dcchan" value="${esc(s.sync.discord.channel)}" placeholder="Channel name"></label></div>` : ''}`;
      case 'Players': return `
        <label>Players' Google email addresses, one per line
          <textarea name="emails" rows="4" placeholder="player@example.com">${esc(s.emails)}</textarea></label>
        <label class="check"><input type="checkbox" name="invite" ${s.invite ? 'checked' : ''} ${local ? 'disabled' : ''}> Make an invite link as well</label>
        <p class="muted small">${local ? 'Invite links and other players work once Firebase is set up (SETUP.md).'
          : '<strong>The app doesn\'t email anyone.</strong> Once the campaign is made, send each player the invite link (or the app\'s address) yourself, from the People button. Anyone with the invite link can join after signing in, and you can turn the link off or make a new one there.'}
          Each player makes their trainer once character sheets are built.</p>`;
      case 'Region': return `
        <fieldset class="choices"><legend>Where the region's towns and routes come from</legend>
          <label class="choice"><input type="radio" name="rmode" value="import" ${s.regionMode === 'import' ? 'checked' : ''}>
            <span><strong>Import a region file</strong><br><span class="muted small">For Tasmere: <code>App-Import/tasmere-region.json</code>. Hidden places and GM notes stay hidden from players.</span></span></label>
          <label class="choice"><input type="radio" name="rmode" value="copy" ${s.regionMode === 'copy' ? 'checked' : ''} ${ownCampaigns().length ? '' : 'disabled'}>
            <span><strong>Copy from another campaign</strong><br><span class="muted small">Its regions, biomes and places, without its play history.</span></span></label>
          <label class="choice"><input type="radio" name="rmode" value="blank" ${s.regionMode === 'blank' ? 'checked' : ''}>
            <span><strong>Start blank</strong><br><span class="muted small">Build towns and routes in the Region screen.</span></span></label>
        </fieldset>
        ${s.regionMode === 'import' ? `
          <label>Region file <input type="file" name="rfile" accept=".json,application/json"></label>
          ${s.importFile ? `<p class="${s.importError ? 'neg' : 'ok-text'}">${esc(s.importError || `${s.importFile}: ${summary(s.importRecs)}`)}</p>` : ''}
          <fieldset class="choices inline"><legend>Import</legend>
            <label class="check"><input type="radio" name="rwhat" value="all" ${s.importWhat === 'all' ? 'checked' : ''}> Everything</label>
            <label class="check"><input type="radio" name="rwhat" value="biomes" ${s.importWhat === 'biomes' ? 'checked' : ''}> Regions and biomes only</label>
          </fieldset>` : ''}
        ${s.regionMode === 'copy' ? `<label>Copy from <select name="copyfrom">${ownCampaigns().map(c => `<option value="${esc(c.id)}" ${s.copyFrom === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>` : ''}`;
      case 'Marts': return `
        <fieldset class="choices"><legend>The regional mart list</legend>
          <label class="choice"><input type="radio" name="mmode" value="default" ${s.martMode === 'default' ? 'checked' : ''}>
            <span><strong>Start from the item list</strong><br><span class="muted small">Poke Balls, Potions, Rations and basic Pokemon food always in stock, and the setting's medicine, balls, gear and other items drawn by weight each week. ${hasRules() ? '' : '<span class="warn-text">Needs the rules data (the Setting step), or fill it later on the Marts screen.</span>'}</span></span></label>
          <label class="choice"><input type="radio" name="mmode" value="copy" ${s.martMode === 'copy' ? 'checked' : ''} ${ctx.campaigns.length ? '' : 'disabled'}>
            <span><strong>Copy from another campaign</strong><br><span class="muted small">Its regional list. Each town's own changes come with the towns, if the region is copied too.</span></span></label>
          <label class="choice"><input type="radio" name="mmode" value="empty" ${s.martMode === 'empty' ? 'checked' : ''}>
            <span><strong>Start empty</strong><br><span class="muted small">Build the list on the Marts screen.</span></span></label>
        </fieldset>
        ${s.martMode === 'copy' ? `<label>Copy from <select name="martfrom">${ctx.campaigns.map(c => `<option value="${esc(c.id)}" ${s.martFrom === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>` : ''}
        <p class="muted small">Every Pokemart restocks from this list on Sunday night, in game. A town can add, remove or change items on its own mart.</p>`;
      case 'Review': return `
        <dl class="fields review">
          <dt>Campaign</dt><dd>${esc(s.name || '(no name)')}${s.game ? ` · ${esc(s.game)}` : ''}</dd>
          <dt>Region</dt><dd>${esc(s.region || '—')}</dd>
          <dt>Setting</dt><dd>${esc(SETTINGS[s.setting][0])}</dd>
          <dt>Terastallization</dt><dd>${s.tera ? 'On' : 'Off'}</dd>
          <dt>Crafting</dt><dd>${s.crafting ? 'On' : 'Off'}</dd>
          <dt>Rules data</dt><dd>${s.rulesInfo ? `Built ${esc(s.rulesInfo.built)}` : source?.rulesBuilt && s.regionMode === 'copy' ? `From ${esc(source.name)} (built ${esc(source.rulesBuilt)})` : '<span class="warn-text">None yet: the lookup and the dex checks won\'t work until you load it</span>'}</dd>
          <dt>Calendar</dt><dd>Gregorian, ${esc(s.calendar.hemisphere)} seasons, from ${esc(startDay())}</dd>
          <dt>Sync</dt><dd>${[s.sync.legendkeeper.on && 'LegendKeeper', s.sync.discord.on && 'Discord'].filter(Boolean).join(' and ') || 'Off'}</dd>
          <dt>Players</dt><dd>${emailList().length ? esc(emailList().join(', ')) : 'Just you for now'}${s.invite ? ', plus an invite link' : ''}</dd>
          <dt>Towns and routes</dt><dd>${esc(regionSummary())}</dd>
          <dt>Marts</dt><dd>${esc(s.martMode === 'default' ? (hasRules() ? 'Start from the item list' : 'Start from the item list, once the rules data is loaded') : s.martMode === 'copy' ? `Copy from ${ctx.campaigns.find(c => c.id === s.martFrom)?.name || '?'}` : 'Start empty')}</dd>
        </dl>
        <p class="muted small">The campaign's tables are added to setup when that feature is built.</p>`;
    }
    return '';
  }

  const hasRules = () => !!s.rulesData || (s.regionMode === 'copy' && !!ctx.campaigns.find(c => c.id === s.copyFrom)?.rulesBuilt);
  const ownCampaigns = () => ctx.campaigns.filter(c => c.ownerEmail === ctx.backend.me.email);
  const emailList = () => [...new Set(s.emails.split(/[\s,;]+/).map(e => e.trim().toLowerCase()).filter(e => e.includes('@')))];
  const startDay = () => {
    const d = new Date(s.calendar.start + 'T12:00:00');
    return isNaN(d) ? 'No start date' : d.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  };
  const summary = r => r ? `${r.counts.regions} regions, ${r.counts.biomes} biomes, ${r.counts.places} places (${r.counts.hidden} hidden from players)` : '';
  function regionSummary() {
    if (s.regionMode === 'blank') return 'Start blank';
    if (s.regionMode === 'copy') return `Copy from ${ctx.campaigns.find(c => c.id === s.copyFrom)?.name || '?'}`;
    if (!s.importRecs) return 'Import: no file picked yet';
    return `Import ${s.importWhat === 'all' ? 'everything' : 'regions and biomes only'}: ${summary(s.importRecs)}`;
  }

  // as P-Setup: the steps | this step
  const TITLES = { Basics: 'Name the campaign', Setting: 'Which items and rules?', Calendar: 'When does it start?', Sync: 'Sync to other tools?',
    Players: 'Who is playing?', Region: 'Where is it set?', Marts: 'What do the marts sell?', Review: 'Check, then create' };
  function render() {
    root.innerHTML = `<div class="setup-dash">
      <nav class="scr su-steps" aria-label="Setup steps"><div class="lbl">${source ? `From ${esc(source.name)}` : 'New campaign'} · step ${s.step + 1} of ${STEPS.length}</div>
        <ol class="plain">${STEPS.map((t, i) => `<li><button type="button" class="su-step go-step ${i === s.step ? 'on' : i < s.step ? 'done' : ''}" data-i="${i}" ${i < s.step ? '' : 'disabled'} ${i === s.step ? 'aria-current="step"' : ''}>
          <span class="su-dot">${i < s.step ? '✓' : i + 1}</span><span>${t === 'Review' ? 'Review and create' : t}</span></button></li>`).join('')}</ol>
        <span class="spacer-v"></span>
        <p class="small muted">Nothing is saved until <strong>Create</strong>, on the last step.</p></nav>
      <form class="scr form step su-main" novalidate>
        <div><div class="lbl">Step ${s.step + 1} · ${STEPS[s.step]}</div><h1 class="g">${TITLES[STEPS[s.step]] || STEPS[s.step]}</h1></div>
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
      case 'Basics': s.name = v('name').trim(); s.region = v('region').trim(); s.game = v('game').trim(); break;
      case 'Setting': s.setting = v('setting') || s.setting; s.tera = f.has('tera'); s.crafting = f.has('crafting'); if (f.has('dex')) { s.dex = v('dex'); s.items = v('items'); } break;
      case 'Calendar': s.calendar.hemisphere = v('hemi') || 'southern'; s.calendar.start = v('start'); break;
      case 'Sync':
        s.sync.legendkeeper.on = f.has('lk'); s.sync.discord.on = f.has('dc');
        if (f.has('lkworld')) { s.sync.legendkeeper.world = v('lkworld').trim(); s.sync.legendkeeper.calendar = v('lkcal').trim(); }
        if (f.has('dcchan')) s.sync.discord.channel = v('dcchan').trim();
        break;
      case 'Players': s.emails = v('emails'); s.invite = f.has('invite') && !local; break;
      case 'Region': s.regionMode = v('rmode') || s.regionMode; s.importWhat = v('rwhat') || s.importWhat; if (f.has('copyfrom')) s.copyFrom = v('copyfrom'); break;
      case 'Marts': s.martMode = v('mmode') || s.martMode; if (f.has('martfrom')) s.martFrom = v('martfrom'); break;
    }
  }

  function problem() {
    switch (STEPS[s.step]) {
      case 'Basics': return s.name ? '' : 'Give the campaign a name.';
      case 'Calendar': return s.calendar.start ? '' : 'Pick a start date.';
      case 'Players': {
        const bad = s.emails.split(/[\s,;]+/).filter(e => e && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
        return bad.length ? `These don't look like email addresses: ${bad.join(', ')}` : '';
      }
      case 'Region':
        if (s.regionMode === 'import' && !s.importRecs) return 'Pick the region file, or choose another option.';
        if (s.regionMode === 'copy' && !s.copyFrom) return 'Pick a campaign to copy from.';
        return '';
      case 'Marts':
        if (s.martMode === 'copy' && !s.martFrom) return 'Pick a campaign to copy the list from.';
        return '';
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
      ownerEmail: me, members: [...new Set([me, ...emailList()])], archived: false,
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
      } else if (s.regionMode === 'copy' && s.copyFrom) {
        btn.textContent = 'Copying the setup…';
        const srcRec = ctx.campaigns.find(c => c.id === s.copyFrom);
        const src = ctx.campaign?.id === srcRec.id ? ctx.campaign : await new Campaign(ctx.backend, srcRec).open(SETUP_COLLECTIONS).need(SETUP_COLLECTIONS);
        // a newly picked rules file wins over the copied one
        // the mart list is the Marts step's choice
        await copySetup(src, camp, SETUP_COLLECTIONS.filter(c => c !== 'marts' && !(s.rulesData && c === 'rules')));
        if (!s.rulesData && srcRec.rulesBuilt) await ctx.backend.updateCampaign(id, { rulesBuilt: srcRec.rulesBuilt });
        if (src !== ctx.campaign) src.close();
      }
      btn.textContent = 'Setting up the marts…';
      let martNote = '';
      if (s.martMode === 'copy' && s.martFrom) {
        const srcRec = ctx.campaigns.find(c => c.id === s.martFrom);
        const src = ctx.campaign?.id === srcRec?.id ? ctx.campaign : srcRec ? await new Campaign(ctx.backend, srcRec).open(['marts']).need(['marts']) : null;
        const list = src?.get('marts', 'regional');
        if (list) await camp.put('marts', { ...list, id: 'regional' }, `Regional mart list copied from ${srcRec.name}`);
        else martNote = ` ${srcRec?.name || 'That campaign'} has no mart list, so the list starts empty.`;
        if (src && src !== ctx.campaign) src.close();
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
    if (['setting', 'lk', 'dc', 'rmode', 'mmode'].includes(n)) { collect(); render(); }
  });

  render();
  return {};
}
