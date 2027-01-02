// Campaigns: the list you see after signing in, plus creating, opening, members, archiving,
// backups and deleting. The campaign's settings (options, travel and weather tables, sync) open as
// tabs in place of its details, so no dialog opens over another.
import { esc, modal, confirmBox, toast, download, slug, reportError, menu } from '../ui.js';
import { Campaign, importCollections, deleteCampaignData } from '../store.js';
import { newCode } from './setup.js';
import { checkRulesFile, saveRulesFile } from '../rules.js';
import { uploadsOn, deleteFile, onThisComputer } from '../backend.js';
import { longDate, WEBHOOK_STORE, DISCORD_PREFIXES } from '../days.js';
import { KEY_STORE as LK_STORE } from '../legendkeeper.js';
import * as Alerts from '../alerts.js';
import { importRegionDialog, REGION_COLLECTIONS } from './region-import.js';

const inGameDate = c => longDate(c.config?.calendar?.current || c.config?.calendar?.start);
const inviteLink = c => `${location.origin}${location.pathname}#join/${c.id}/${c.inviteCode}`;
const appLink = () => `${location.origin}${location.pathname}`;

const SETTINGS = { tasmere: 'Tasmere', standard: 'Standard', custom: 'Custom' };

const LENS = ['#3a9be0', '#3fae49', '#f3c623', '#c8102e', '#8a5ad0', '#d9822b'];
const shortDay = ms => (ms ? new Date(ms).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' }) : '');
const BACKUP_DAYS = 14;   // after this many days, the last backup shows as a warning
// the "Finish setting up" list can be hidden, per campaign, on this device
const HIDE_SETUP = id => `tc-setup-hidden-${id}`;

export function mount(root, ctx) {
  let sel = null;        // the campaign shown on the right
  let settings = null;   // { id, tab } while that campaign's settings are shown in place of its details

  // as P-Campaigns: your campaigns | the one picked
  function render() {
    const me = ctx.backend.me.email;
    const live = ctx.campaigns.filter(c => !c.archived), arch = ctx.campaigns.filter(c => c.archived);
    const all = [...live, ...arch];
    if (!all.some(c => c.id === sel)) sel = (ctx.campaign && all.find(c => c.id === ctx.campaign.id)?.id) || all[0]?.id || null;
    if (settings && settings.id !== sel) settings = null;
    const c = sel && byId(sel);
    root.innerHTML = `<div class="camp-dash">
        <section class="scr cp-list"><div class="st-row"><span class="lbl grow">Your campaigns · ${live.length}</span><button class="primary new">New campaign</button></div>
          ${all.map((x, i) => campRow(x, i, me)).join('') || '<p class="muted small">No campaigns yet. Make one with <strong>New campaign</strong>.</p>'}
          ${ctx.backend.kind === 'local' ? '<p class="egg-note small">Firebase isn\'t set up yet, so campaigns are saved in this browser only. See SETUP.md to share them.</p>' : ''}
          <span class="spacer-v"></span>
          <button class="link restore-file">Open a backup file…</button></section>
        <section class="scr cp-main" ${c ? `data-id="${esc(c.id)}"` : ''}>${!c ? '<p class="muted">Pick a campaign, or make one.</p>' : settings ? settingsHtml(c) : detail(c, me)}</section>
      </div>
      <input type="file" class="file" accept=".json,application/json" hidden>
      <input type="file" class="rules-file" accept=".json,application/json" hidden>`;
    if (c && settings?.tab === 'travel') mountTravel(c);
  }

  function campRow(c, i, me) {
    const open = ctx.campaign?.id === c.id;
    const n = (c.members || []).length;
    const sub = c.archived ? `Archived${c.archivedAt ? ` on ${shortDay(c.archivedAt)}` : ''}`
      : [SETTINGS[c.setting] || c.setting, `${n} ${n === 1 ? 'member' : 'members'}`, inGameDate(c)].filter(Boolean).join(' · ');
    return `<button class="cp-row pick-c ${c.id === sel ? 'sel' : ''} ${c.archived ? 'arch' : ''}" data-pick="${esc(c.id)}">
      <span class="cp-lens" style="background:${c.archived ? '#c9cec6' : LENS[i % LENS.length]}" aria-hidden="true"></span>
      <span class="grow"><strong>${esc(c.name)}</strong><span class="small muted" style="display:block">${esc(sub)}</span></span>
      <span class="cp-state ${open ? 'pos' : ''}">${open ? 'Open' : c.archived ? 'Archived' : c.ownerEmail === me ? 'Owner' : ''}</span></button>`;
  }

  // the things a new campaign still needs, for its owner; each is a button that does it
  function setupList(c) {
    if (c.archived || localStorage.getItem(HIDE_SETUP(c.id))) return '';
    const sync = c.config?.sync || {};
    const todo = [
      (c.members || []).length < 2 && ctx.backend.kind !== 'local' && '<button class="key invite">Invite players</button>',
      !c.rulesBuilt && '<button class="key load-rules">Load the rules data</button>',
      !sync.legendkeeper?.on && '<button class="key options" data-tab="sync">Connect LegendKeeper</button>',
      !sync.discord?.on && '<button class="key options" data-tab="sync">Post day-ends to Discord</button>',
    ].filter(Boolean);
    if (!todo.length) return '';
    return `<div class="cp-todo"><div class="st-row"><strong class="grow">Finish setting up</strong><button class="link hide-setup">Hide this</button></div>
      <div class="row wrap">${todo.join('')}</div>
      ${!c.rulesBuilt ? '<p class="small muted">Until the rules data is loaded, the dex, moves and items are empty.</p>' : ''}</div>`;
  }

  function detail(c, me) {
    const owner = c.ownerEmail === me;
    const open = ctx.campaign?.id === c.id;
    const trainers = open ? ctx.campaign.all('trainers') : [];
    const cell = (l, v, action = '', cls = '') => `<div class="tile ${cls}"><div class="lbl">${l}</div><div class="cp-cell"><strong>${v}</strong>${action}</div></div>`;
    const backupAge = c.lastBackup ? (Date.now() - c.lastBackup) / 864e5 : Infinity;
    const members = (c.members || []).map((e, i) => {
      const ts = trainers.filter(t => t.owner === e).map(t => t.name);
      const role = e === c.ownerEmail ? 'Owner · GM' : `Player · ${ts.length ? ts.join(', ') : open ? 'no trainer yet' : 'player'}`;
      // only the owner sees the other members' email addresses
      const actions = owner && e !== c.ownerEmail ? menu('⋯', `<button class="make-owner" data-e="${esc(e)}">Make owner…</button>
        <button class="danger-text remove" data-e="${esc(e)}">Remove from the campaign…</button>`, { label: `Actions for ${e.split('@')[0]}`, right: true }) : '';
      return `<div class="tile cp-member"><span class="cp-init" style="background:${e === c.ownerEmail ? '#23262d' : LENS[(i + 3) % LENS.length]}">${esc(e.charAt(0).toUpperCase())}</span>
        <span class="grow"><strong>${esc(e === me ? 'You' : e.split('@')[0])}</strong><span class="small muted" style="display:block">${esc(role)}${owner && e !== me ? ` · ${esc(e)}` : ''}</span></span>${actions}</div>`;
    }).join('');
    const more = [
      owner && '<button class="copy-setup">Copy its setup to a new campaign</button>',
      owner && `<button class="archive">${c.archived ? 'Restore from the archive' : 'Archive'}</button>`,
      owner && '<button class="danger-text delete">Delete for everyone…</button>',
      !owner && ctx.backend.kind !== 'local' && '<button class="danger-text leave">Leave the campaign…</button>',
    ].filter(Boolean).join('');
    return `<div class="mt-head"><div class="grow">
        <h1 class="g">${owner ? `<button class="cp-title rename" title="Rename">${esc(c.name)} <span class="cp-pen" aria-hidden="true">✎</span></button>` : esc(c.name)}</h1>
        <div class="small">${esc([c.region, inGameDate(c) && `in game ${inGameDate(c)}`, c.created && `created ${shortDay(c.created)}`].filter(Boolean).join(' · '))}</div></div>
        <button class="key options" data-tab="${owner ? 'general' : 'alerts'}">⚙ Settings</button></div>
      ${owner ? setupList(c) : ''}
      <div class="cp-cells">${cell('Setting', esc(SETTINGS[c.config?.items || c.setting] || c.setting))}
        ${cell('Options', `Tera ${c.config?.tera === true ? 'on' : 'off'} · Crafting ${c.config?.crafting === true ? 'on' : 'off'}`)}
        ${cell('Rules data', c.rulesBuilt ? `Built ${esc(c.rulesBuilt)}` : '<span class="neg">None yet</span>', owner ? `<button class="small load-rules">${c.rulesBuilt ? 'Replace…' : 'Load…'}</button>` : '')}
        ${owner ? cell('Region', esc(c.region || 'Tasmere'), '<button class="small import-region">Import…</button>') : ''}
        ${cell('Last backup', c.lastBackup ? esc(shortDay(c.lastBackup)) : 'Never', '<button class="small export">Download</button>', backupAge > BACKUP_DAYS && !c.archived ? 'warn-tile' : '')}</div>
      <div class="st-row"><span class="lbl grow">Members · ${(c.members || []).length}</span>${owner && ctx.backend.kind !== 'local' ? '<button class="key invite">Invite…</button>' : ''}</div>
      <div class="cp-members">${members}</div>
      <span class="spacer-v"></span>
      <div class="cp-foot">
        ${open ? '<button class="key close-c">Close campaign</button>' : c.archived ? '' : '<button class="primary open-c">Open</button>'}
        <span class="spacer"></span>
        ${more ? menu('More ▾', more, { label: 'More actions', right: true }) : ''}
      </div>`;
  }

  // the campaign's settings, as tabs in place of its details. Everyone has Alerts (their own
  // choices, saved as they're ticked); the campaign's own settings are the owner's.
  const TABS = [['general', 'General'], ['travel', 'Travel and weather'], ['sync', 'Sync'], ['alerts', 'Alerts']];
  const OWN_PANELS = ['travel', 'alerts'];   // tabs outside the owner's form (it's hidden on them)
  function settingsHtml(c) {
    const owner = c.ownerEmail === ctx.backend.me.email;
    const tab = owner || settings.tab === 'alerts' ? settings.tab : 'alerts';
    const tabs = owner ? TABS : TABS.filter(([k]) => k === 'alerts');
    const lk = c.config?.sync?.legendkeeper || {}, dc = c.config?.sync?.discord || {};
    const panel = (k, html) => `<div class="set-panel" data-p="${k}" ${tab === k ? '' : 'hidden'}>${html}</div>`;
    return `<div class="mt-head"><div class="grow"><button class="link back-detail">← ${esc(c.name)}</button><h1 class="g">Settings</h1></div></div>
      <div class="chips sections set-tabs" role="tablist">${tabs.map(([k, l]) => `<button type="button" role="tab" class="chip set-tab ${tab === k ? 'on' : ''}" data-tab="${k}" aria-selected="${tab === k}">${l}</button>`).join('')}</div>
      ${panel('alerts', alertsHtml(c))}
      ${owner ? `<form class="form cp-settings" ${OWN_PANELS.includes(tab) ? 'hidden' : ''}>
        ${panel('general', `
          <label class="check"><input type="checkbox" name="tera" ${c.config?.tera === true ? 'checked' : ''}> Terastallization <span class="muted small">Tera Orbs and Tera Types. Turning it off hides them.</span></label>
          <label class="check"><input type="checkbox" name="crafting" ${c.config?.crafting === true ? 'checked' : ''}> Crafting <span class="muted small">Loot can turn up cooking and crafting ingredients.</span></label>`)}
        ${panel('sync', `
          <label class="check"><input type="checkbox" name="lk" ${lk.on ? 'checked' : ''}> Sync days to LegendKeeper</label>
          <div class="indent two"><label>World or folder <input name="lkworld" value="${esc(lk.world || '')}" placeholder="e.g. Pokemon (Wed)"></label>
            <label>Calendar <input name="lkcal" value="${esc(lk.calendar || '')}" placeholder="e.g. Campaign Calendar"></label></div>
          <div class="indent"><label>API key <span class="muted small">(kept on this device only)</span> <input name="lkkey" type="password" autocomplete="off" value="${esc(localStorage.getItem(LK_STORE(c.id)) || '')}" placeholder="From LegendKeeper: Project Settings → Developers → API Keys"></label>
            <details class="small set-help"><summary>How to set up the calendar</summary>
              <p class="muted">The calendar is a LegendKeeper timeline with a "Current Date" lane holding a Today event, and an "Events" lane. The world (the folder it's in) is only needed if more than one resource has that name.</p></details></div>
          <label class="check"><input type="checkbox" name="dc" ${dc.on ? 'checked' : ''}> Post the day-end message to Discord</label>
          <div class="indent two"><label>Channel <input name="dcchan" value="${esc(dc.channel || '')}" placeholder="A reminder; the webhook decides"></label>
            <label>Webhook URL <span class="muted small">(this device only)</span> <input name="webhook" type="password" autocomplete="off" value="${esc(localStorage.getItem(WEBHOOK_STORE(c.id)) || '')}" placeholder="https://discord.com/api/webhooks/…"></label></div>`)}
        <div class="row end"><button class="primary">Save</button></div>
      </form>
      ${panel('travel', ctx.campaign?.id === c.id ? '<div class="travel-host"><p class="muted small">Loading…</p></div>' : '<p class="muted">Open this campaign to change its travel and weather tables.</p>')}` : ''}`;
  }

  // this person's own alert choices (alerts.js): saved as soon as they're ticked
  function alertsHtml(c) {
    const camp = ctx.campaign?.id === c.id ? ctx.campaign : null;
    const device = Alerts.canNotify()
      ? `<label class="check"><input type="checkbox" class="al-notify" ${Alerts.notifyOn() ? 'checked' : ''}> <span>Notifications on this device<br><span class="muted small">While the app is open, even in a background tab. On an iPhone, only once the app is on the Home Screen. This choice is for this device, in every campaign.</span></span></label>`
      : '<p class="muted small">This browser can\'t show notifications.</p>';
    return `<div class="form al-settings">
      <p class="muted small">You're alerted when a chat message from someone else has been unread for 2 hours, when someone offers one of your trainers a trade, and when it's your turn in a battle and nothing has happened for 2 hours. They show in a strip at the top of the app. You can also have them sent to you:</p>
      ${device}
      ${camp ? `<label class="check"><input type="checkbox" class="al-discord" ${Alerts.discordOn(camp) ? 'checked' : ''}> <span>Discord pings<br><span class="muted small">When the app is closed, if the GM has set up Discord alerts.</span></span></label>`
        : '<p class="muted small">Open this campaign to change its Discord pings.</p>'}
      <p class="muted small">You get at most one notification or ping of each kind (chat, trades, battles) until you next open the app. What came up in the meantime waits in the strip.</p></div>`;
  }

  async function mountTravel(c) {
    const host = root.querySelector('.travel-host');
    if (!host || ctx.campaign?.id !== c.id) return;
    try {
      const [{ editTravelTables }] = await Promise.all([import('./travel.js'), ctx.campaign.need(['meta', 'biomes'])]);
      if (host.isConnected) editTravelTables(ctx.campaign, host);
    } catch (err) { reportError(err); }
  }

  async function saveSettings(c, form) {
    const f = new FormData(form), v = k => String(f.get(k) || '').trim();
    const lk = c.config?.sync?.legendkeeper || {}, dc = c.config?.sync?.discord || {};
    const sync = { ...(c.config?.sync || {}),
      legendkeeper: { ...lk, on: f.has('lk'), world: v('lkworld'), calendar: v('lkcal') },
      discord: { ...dc, on: f.has('dc'), channel: v('dcchan') } };
    // the secrets stay on this device: never in the campaign record
    const keep = (k, val) => { if (val) localStorage.setItem(k, val); else localStorage.removeItem(k); };
    const hook = v('webhook');
    if (hook && !DISCORD_PREFIXES.some(p => hook.startsWith(p))) { toast("That isn't a Discord webhook URL.", { error: true }); return; }
    keep(LK_STORE(c.id), v('lkkey')); keep(WEBHOOK_STORE(c.id), hook);
    await ctx.backend.updateCampaign(c.id, { config: { ...(c.config || {}), tera: f.has('tera'), crafting: f.has('crafting'), sync } });
    toast('Settings saved.');
  }

  const byId = id => ctx.campaigns.find(c => c.id === id);

  // inviting people: the invite link first, then letting one Google account in by email
  function inviteForm(c) {
    let added = null; // the email just added, for the "send them the link" notice
    const link = () => c.inviteCode ? inviteLink(c) : appLink();
    const addedNotice = () => !added ? '' : `
      <div class="note warn-note added-notice"><p><strong>${esc(added)} can join now.</strong> Send them ${c.inviteCode ? 'the invite link' : 'the app’s address'} yourself, and ask them to sign in with Google${c.inviteCode ? '.' : ` using exactly <strong>${esc(added)}</strong>.`}</p>
        ${onThisComputer ? '<p class="small"><strong>This link only works on this computer</strong>, because the app is running on a local test server. Host the app first and send the hosted link.</p>' : ''}
        <div class="row"><input class="link-box" readonly value="${esc(link())}" aria-label="Link to send"><button class="copy-msg">Copy message</button></div></div>`;
    const render = () => `
      <p class="small"><strong>The app doesn't send emails.</strong> Send the link to your players yourself.</p>
      <h3>Anyone with the link</h3>
      ${c.inviteCode ? `<div class="row"><input class="link-box invite-box" readonly value="${esc(inviteLink(c))}" aria-label="Invite link"><button class="primary copy-link">Copy</button></div>
        <p class="small muted">They join after signing in with any Google account. <button class="link new-link">Make a new link</button> · <button class="link no-link">Turn the link off</button></p>`
        : '<p class="small muted">The invite link is off.</p><button class="new-link">Make an invite link</button>'}
      <h3>Only these accounts</h3>
      <form class="row add"><input name="email" type="email" required placeholder="Their Google email address" aria-label="Email address to add">
        <button>Add</button></form>
      ${addedNotice()}`;
    const m = modal(`Invite players to ${c.name}`, render());
    const refresh = () => { c = byId(c.id) || c; m.el.querySelector('.modal-body').innerHTML = render(); };
    m.el.addEventListener('submit', async e => {
      e.preventDefault();
      const email = new FormData(e.target).get('email').trim().toLowerCase();
      if (!email || c.members.includes(email)) return;
      await ctx.backend.updateCampaign(c.id, { members: [...c.members, email] });
      c = { ...c, members: [...c.members, email] };
      added = email; refresh();
    });
    m.el.addEventListener('click', async e => {
      try {
        if (e.target.classList.contains('copy-msg')) {
          const msg = `You're invited to ${c.name} in the Tasmere Companion. Open ${link()} and sign in with Google`
            + (c.inviteCode ? '.' : ` using ${added}.`);
          await navigator.clipboard.writeText(msg).then(() => toast('Message copied. Paste it to them.'), () => m.el.querySelector('.added-notice .link-box').select());
          return;
        }
        if (e.target.classList.contains('copy-link')) {
          await navigator.clipboard.writeText(inviteLink(c)).then(() => toast('Invite link copied.'), () => m.el.querySelector('.invite-box').select());
          return;
        }
        if (e.target.classList.contains('new-link') || e.target.classList.contains('no-link')) {
          const off = e.target.classList.contains('no-link');
          if (c.inviteCode && !await confirmBox(off ? 'Turn the link off' : 'Make a new link', off ? 'The current link will stop working. People who already joined stay in the campaign.' : 'The current link will stop working, and only the new one will let people join.', { yes: off ? 'Turn off' : 'Make new link' })) return;
          const inviteCode = off ? '' : newCode();
          await ctx.backend.updateCampaign(c.id, { inviteCode });
          c = { ...c, inviteCode }; refresh();
        }
      } catch (err) { reportError(err); }
    });
  }

  async function removeMember(c, email) {
    if (!await confirmBox('Remove person', `Remove ${email} from ${c.name}? They won't be able to open it any more.`, { yes: 'Remove', danger: true })) return;
    const members = c.members.filter(x => x !== email);
    // remembered so deleting the campaign also deletes their private notes and whispers
    const formerMembers = [...new Set([...(c.formerMembers || []), email])];
    await ctx.backend.updateCampaign(c.id, { members, formerMembers });
  }

  async function makeOwner(c, email) {
    if (!await confirmBox('Hand over ownership', `Make ${email} the owner of ${c.name}? You'll become a player and won't see GM-only things any more.`, { yes: 'Make owner', danger: true })) return;
    await ctx.backend.updateCampaign(c.id, { ownerEmail: email });
    toast(`${email} is now the owner.`);
  }

  async function exportBackup(c) {
    // a campaign that isn't open is opened briefly to read its data
    let camp = ctx.campaign?.id === c.id ? ctx.campaign : null;
    let temp = null;
    if (!camp) {
      temp = new Campaign(ctx.backend, c).open();
      await new Promise(r => setTimeout(r, 1200));
      camp = temp;
    }
    await camp.loadAllLatest();   // the whole chat, not just the newest messages
    const data = camp.exportJSON();
    temp?.close();
    download(`${slug(c.name)}-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(data, null, 1));
    // only the owner may change the campaign record (firestore.rules); a player's backup isn't recorded
    if (c.ownerEmail === ctx.backend.me.email) await ctx.backend.updateCampaign(c.id, { lastBackup: Date.now() });
    toast('Backup downloaded.');
  }

  async function restoreFile(file) {
    let backup;
    try { backup = JSON.parse(await file.text()); } catch { toast("That file isn't a backup.", { error: true }); return; }
    if (backup?.app !== 'tasmere-companion') { toast("That file isn't a Tasmere Companion backup.", { error: true }); return; }
    const name = `${backup.campaign?.name || 'Restored campaign'} (restored)`;
    if (!await confirmBox('Restore from backup', `Make a new campaign, "${name}", from this backup? Your other campaigns aren't touched.`, { yes: 'Restore' })) return;
    const me = ctx.backend.me.email;
    const rec = backup.campaign || {};
    const id = await ctx.backend.createCampaign({
      name, region: rec.region || '', setting: rec.setting || 'tasmere', game: rec.game || '',
      ownerEmail: me, members: [me], archived: false,
    });
    await importCollections(ctx.backend, id, backup);
    toast('Backup restored as a new campaign.');
  }

  async function remove(c) {
    const choice = await new Promise(resolve => {
      const m = modal(`Delete ${c.name}`, `
        <p>This deletes the campaign and everything in it for everyone: characters, notes, rolls and history. It can't be undone.</p>
        <p>Download a backup first, so you could restore it later.</p>
        <div class="row end"><button class="b">Download backup</button><button class="cancel">Cancel</button><button class="danger d">Delete for everyone</button></div>`,
      { onClose: () => resolve(null) });
      m.el.querySelector('.b').onclick = () => exportBackup(c);
      m.el.querySelector('.cancel').onclick = () => { m.close(); };
      m.el.querySelector('.d').onclick = () => { resolve('delete'); m.close(); };
    });
    if (choice !== 'delete') return;
    if (ctx.campaign?.id === c.id) ctx.closeCampaign();
    try {
      await deleteCampaignData(ctx.backend, c, { deleteFile: uploadsOn ? deleteFile : null });
    } catch (err) {
      console.error('delete campaign', err);
      toast(err.sprite ? `${c.name} wasn't deleted: a trainer sprite couldn't be removed (${err.code || err.message || err}). Try again.`
        : `${c.name} wasn't fully deleted (${err.code || err.message || err}). Try again to finish.`, { error: true });
      return;
    }
    toast(`${c.name} was deleted.`);
  }

  root.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    const id = b.closest('[data-id]')?.dataset.id;
    const c = id && byId(id);
    try {
      if (b.dataset.pick) { sel = b.dataset.pick; settings = null; render(); return; }
      if (b.classList.contains('new')) ctx.go('setup');
      else if (b.classList.contains('restore-file')) root.querySelector('.file').click();
      else if (!c) return;
      else if (b.classList.contains('open-c')) ctx.openCampaign(c.id);
      else if (b.classList.contains('copy-setup')) ctx.go(`setup/copy/${c.id}`);
      else if (b.classList.contains('load-rules')) { rulesTarget = c; root.querySelector('.rules-file').click(); }
      else if (b.classList.contains('import-region')) await importRegion(c);
      else if (b.classList.contains('close-c')) ctx.closeCampaign();
      else if (b.classList.contains('invite')) inviteForm(c);
      else if (b.classList.contains('make-owner')) await makeOwner(c, b.dataset.e);
      else if (b.classList.contains('remove')) await removeMember(c, b.dataset.e);
      else if (b.classList.contains('hide-setup')) { localStorage.setItem(HIDE_SETUP(c.id), '1'); render(); }
      else if (b.classList.contains('set-tab') && settings) {
        // the tabs only show and hide their panels, so what is typed in one isn't lost
        settings.tab = b.dataset.tab;
        root.querySelectorAll('.set-tab').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', x === b); });
        root.querySelectorAll('.set-panel').forEach(p => { p.hidden = p.dataset.p !== settings.tab; });
        const form = root.querySelector('.cp-settings');
        if (form) form.hidden = OWN_PANELS.includes(settings.tab);
        if (settings.tab === 'travel' && !root.querySelector('.travel-host form')) mountTravel(c);
      }
      else if (b.classList.contains('options')) { settings = { id: c.id, tab: b.dataset.tab || 'general' }; render(); }
      else if (b.classList.contains('back-detail')) { settings = null; render(); }
      else if (b.classList.contains('rename')) {
        const m = modal('Rename campaign', `<form class="form"><label>Name <input name="name" required maxlength="80" value="${esc(c.name)}"></label>
          <div class="row end"><button class="primary">Save</button></div></form>`);
        m.el.querySelector('form').onsubmit = async ev => {
          ev.preventDefault();
          await ctx.backend.updateCampaign(c.id, { name: new FormData(ev.target).get('name').trim() });
          m.close();
        };
      }
      else if (b.classList.contains('archive')) await ctx.backend.updateCampaign(c.id, { archived: !c.archived, archivedAt: c.archived ? null : Date.now() });
      else if (b.classList.contains('export')) await exportBackup(c);
      else if (b.classList.contains('delete')) await remove(c);
      else if (b.classList.contains('leave')) {
        if (!await confirmBox('Leave the campaign', `Leave ${c.name}? It goes from your list. Your trainers and Pokemon stay in it, and the GM can add you back or send you an invite link.`, { yes: 'Leave', danger: true })) return;
        if (ctx.campaign?.id === c.id) ctx.closeCampaign();
        await ctx.backend.leaveCampaign(c.id);
        toast('You left the campaign.');
      }
    } catch (err) { reportError(err); }
  });
  root.addEventListener('submit', e => {
    if (!e.target.classList.contains('cp-settings')) return;
    e.preventDefault();
    const c = byId(settings?.id);
    if (c) saveSettings(c, e.target).catch(reportError);
  });

  // a region file into this campaign: opened just for the import when it isn't the open campaign
  async function importRegion(c) {
    const open = ctx.campaign?.id === c.id;
    const camp = open ? ctx.campaign : await new Campaign(ctx.backend, c).open(REGION_COLLECTIONS).need(REGION_COLLECTIONS);
    importRegionDialog(camp, { onClose: () => { if (!open) camp.close(); } });
  }

  let rulesTarget = null;
  async function loadRules(c, file) {
    let data;
    try { data = JSON.parse(await file.text()); checkRulesFile(data); }
    catch (e) { toast(e instanceof SyntaxError ? "That file isn't valid JSON." : e.message, { error: true }); return; }
    if (c.rulesBuilt && !await confirmBox('Load rules data', `Replace ${c.name}'s rules data (built ${c.rulesBuilt}) with this file (built ${data.built})?`, { yes: 'Replace' })) return;
    const camp = ctx.campaign?.id === c.id ? ctx.campaign : await new Campaign(ctx.backend, c).open(['rules']).need(['rules']);
    try { await saveRulesFile(camp, data); toast(`Rules data loaded into ${c.name}.`); }
    finally { if (camp !== ctx.campaign) camp.close(); }
  }

  root.addEventListener('change', e => {
    const t = e.target;
    if (t.classList.contains('al-notify')) {
      const want = t.checked;
      Alerts.setNotify(want).then(on => {
        t.checked = on;
        if (want && !on) toast('This browser blocks notifications from the app. Allow them in the browser\'s site settings, then tick this again.', { error: true });
      });
      return;
    }
    if (t.classList.contains('al-discord') && ctx.campaign) {
      Alerts.setDiscord(ctx.campaign, t.checked).then(() => toast(t.checked ? 'Discord pings on.' : 'Discord pings off.'))
        .catch(err => { t.checked = !t.checked; reportError(err); });
      return;
    }
    if (e.target.classList.contains('rules-file') && e.target.files[0] && rulesTarget) { loadRules(rulesTarget, e.target.files[0]); e.target.value = ''; return; }
    if (e.target.classList.contains('file') && e.target.files[0]) { restoreFile(e.target.files[0]).catch(err => { reportError(err); }); e.target.value = ''; }
  });

  render();
  // while the settings are open, a change to the campaign list doesn't redraw them (it would throw
  // away what is being typed), unless that campaign is gone
  return { update: coll => { if (coll === 'campaigns' && !(settings && byId(settings.id))) render(); } };
}
