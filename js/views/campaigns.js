// Campaigns: the list you see after signing in, plus creating, opening, members, archiving,
// backups and deleting. The full step-by-step setup (feature 26) builds on the "New campaign" form.
import { esc, modal, confirmBox, toast, download, slug, when, reportError } from '../ui.js';
import { Campaign, importCollections, deleteCampaignData } from '../store.js';
import { newCode } from './setup.js';
import { checkRulesFile, saveRulesFile } from '../rules.js';
import { uploadsOn, deleteFile, onThisComputer } from '../backend.js';
import { longDate, WEBHOOK_STORE, DISCORD_PREFIXES } from '../days.js';
import { KEY_STORE as LK_STORE } from '../legendkeeper.js';

const inGameDate = c => longDate(c.config?.calendar?.current || c.config?.calendar?.start);
const inviteLink = c => `${location.origin}${location.pathname}#join/${c.id}/${c.inviteCode}`;
const appLink = () => `${location.origin}${location.pathname}`;

const SETTINGS = { tasmere: 'Tasmere', standard: 'Standard', custom: 'Custom' };

const LENS = ['#3a9be0', '#3fae49', '#f3c623', '#c8102e', '#8a5ad0', '#d9822b'];
const shortDay = ms => (ms ? new Date(ms).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' }) : '');

export function mount(root, ctx) {
  let sel = null;   // the campaign shown on the right

  // as P-Campaigns: your campaigns | the one picked
  function render() {
    const me = ctx.backend.me.email;
    const live = ctx.campaigns.filter(c => !c.archived), arch = ctx.campaigns.filter(c => c.archived);
    const all = [...live, ...arch];
    if (!all.some(c => c.id === sel)) sel = (ctx.campaign && all.find(c => c.id === ctx.campaign.id)?.id) || all[0]?.id || null;
    const c = sel && byId(sel);
    root.innerHTML = `<div class="st-bar camp-bar"><span class="spacer"></span><button class="primary new">New campaign</button></div>
      <div class="camp-dash">
        <section class="scr cp-list"><div class="lbl">Your campaigns · ${live.length}</div>
          ${all.map((x, i) => campRow(x, i, me)).join('') || '<p class="muted small">No campaigns yet. Make one with <strong>New campaign</strong>.</p>'}
          ${ctx.backend.kind === 'local' ? '<p class="egg-note small">Firebase isn\'t set up yet, so campaigns are saved in this browser only. See SETUP.md to share them.</p>' : ''}
          <span class="spacer-v"></span>
          <button class="key restore-file">Open a backup file…</button></section>
        <section class="scr cp-main" ${c ? `data-id="${esc(c.id)}"` : ''}>${c ? detail(c, me) : '<p class="muted">Pick a campaign, or make one.</p>'}</section>
      </div>
      <input type="file" class="file" accept=".json,application/json" hidden>
      <input type="file" class="rules-file" accept=".json,application/json" hidden>`;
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

  function detail(c, me) {
    const owner = c.ownerEmail === me;
    const open = ctx.campaign?.id === c.id;
    const trainers = open ? ctx.campaign.all('trainers') : [];
    const cell = (l, v) => `<div class="tile"><div class="lbl">${l}</div><strong>${v}</strong></div>`;
    const status = ctx.backend.kind === 'local' ? 'This browser only' : open ? 'Shared · syncing' : 'Shared';
    const members = (c.members || []).map((e, i) => {
      const ts = trainers.filter(t => t.owner === e).map(t => t.name);
      const role = e === c.ownerEmail ? 'Owner · GM' : `Player · ${ts.length ? ts.join(', ') : open ? 'no trainer yet' : 'player'}`;
      return `<div class="tile cp-member"><span class="cp-init" style="background:${e === c.ownerEmail ? '#23262d' : LENS[(i + 3) % LENS.length]}">${esc(e.charAt(0).toUpperCase())}</span>
        <span class="grow"><strong>${esc(e === me ? 'You' : e.split('@')[0])}</strong><span class="small muted" style="display:block">${esc(role)}${e === me ? '' : ` · ${esc(e)}`}</span></span></div>`;
    }).join('');
    return `<div class="mt-head"><div class="grow"><div class="lbl">${open ? 'Open now' : c.archived ? 'Archived' : 'Not open'}${owner ? ' · you are the owner' : ''}</div>
        <h1 class="g">${esc(c.name)}</h1>
        <div class="small">${esc([`${SETTINGS[c.setting] || c.setting} setting`, c.region, c.game, inGameDate(c) && `in game ${inGameDate(c)}`, `made ${when(c.created)}`].filter(Boolean).join(' · '))}</div></div>
        <span class="cp-sync">● ${status}</span></div>
      <div class="cp-cells">${cell('Items', esc(SETTINGS[c.config?.items || c.setting] || c.setting))}${cell('Options', `Tera ${c.config?.tera === true ? 'on' : 'off'} · Crafting ${c.config?.crafting === true ? 'on' : 'off'}`)}
        ${cell('Rules data', c.rulesBuilt ? esc(c.rulesBuilt) : '<span class="neg">None yet</span>')}${cell('Last backup', c.lastBackup ? esc(shortDay(c.lastBackup)) : 'Never')}</div>
      <div class="st-row"><span class="lbl grow">Members · ${(c.members || []).length}</span>${owner ? '<button class="key members">People and invite link…</button>' : ''}</div>
      <div class="cp-members">${members}</div>
      ${!c.rulesBuilt && owner ? '<div class="egg-note small">No rules data yet: the dex, moves and items need it. Use <strong>Load rules data…</strong> with App-Import/rules-data.json.</div>' : ''}
      <span class="spacer-v"></span>
      <div class="cp-foot">
        ${open ? '<button class="key close-c">Close</button>' : c.archived ? '' : '<button class="primary open-c">Open</button>'}
        <button class="key export">Download a backup</button>
        ${owner ? '<button class="key copy-setup" title="Start a new campaign with this one\'s region, without its play history">Copy its setup to a new campaign</button>' : ''}
        ${owner ? '<button class="key load-rules" title="Load App-Import/rules-data.json into this campaign">Load rules data…</button>' : ''}
        <span class="spacer"></span>
        ${owner ? `<button class="key rename">Rename</button><button class="key options">Options</button><button class="key archive">${c.archived ? 'Restore' : 'Archive'}</button><button class="key danger-text delete">Delete…</button>`
          : ctx.backend.kind === 'local' ? '' : '<button class="key danger-text leave">Leave…</button>'}
      </div>`;
  }

  const byId = id => ctx.campaigns.find(c => c.id === id);

  function membersForm(c) {
    let added = null; // the email just added, for the "send them the link" notice
    const link = () => c.inviteCode ? inviteLink(c) : appLink();
    const addedNotice = () => !added ? '' : `
      <div class="note warn-note added-notice"><p><strong>No email is sent.</strong> ${esc(added)} won't hear about this from the app.
        Send them ${c.inviteCode ? 'the invite link' : 'the app’s address'} yourself (by Discord or text), and ask them to sign in with Google${c.inviteCode ? '.' : ` using exactly <strong>${esc(added)}</strong>.`}</p>
        ${onThisComputer ? '<p class="small"><strong>This link only works on this computer</strong>, because the app is running on a local test server. Host the app first (SETUP.md, Hosting) and send the hosted link.</p>' : ''}
        <div class="row"><input class="link-box" readonly value="${esc(link())}" aria-label="Link to send"><button class="copy-msg">Copy message</button></div>
        ${c.inviteCode ? '' : '<p class="small muted">Tip: an invite link works whichever Google account they sign in with. Make one below.</p>'}</div>`;
    const render = () => `
      <p>People listed here can open this campaign once they sign in with that Google account.
      As the owner, you see everything. Players see what has been revealed to them.
      <strong>Adding someone doesn't email them</strong>: send them the link yourself.</p>
      <ul class="plain members-list">${(c.members || []).map(e => `<li><span>${esc(e)}</span>
        ${e === c.ownerEmail ? '<span class="badge">Owner</span>' : `<span class="row"><button class="link make-owner" data-e="${esc(e)}">Make owner</button><button class="link remove" data-e="${esc(e)}">Remove</button></span>`}</li>`).join('')}</ul>
      <form class="row add"><input name="email" type="email" required placeholder="Email address" aria-label="Email address to add">
        <button class="primary">Add</button></form>
      ${addedNotice()}
      <h3>Invite link</h3>
      ${c.inviteCode ? `<p class="small">Anyone with this link can join after signing in with Google.</p>
        <div class="row"><input class="link-box invite-box" readonly value="${esc(inviteLink(c))}" aria-label="Invite link"><button class="copy-link">Copy</button></div>
        <div class="row"><button class="link new-link">Make a new link</button><button class="link no-link">Turn the link off</button></div>`
        : `<p class="small muted">No invite link. People can only join if you add their email.</p><button class="new-link">Make an invite link</button>`}
      ${ctx.backend.kind === 'local' ? '<p class="note">In this-browser-only mode, nobody else can open the campaign until Firebase is set up.</p>' : ''}`;
    const m = modal(`People in ${c.name}`, render());
    const refresh = () => { c = byId(c.id) || c; m.el.querySelector('.modal-body').innerHTML = render(); };
    m.el.addEventListener('submit', async e => {
      e.preventDefault();
      const email = new FormData(e.target).get('email').trim().toLowerCase();
      if (!email || c.members.includes(email)) return;
      await ctx.backend.updateCampaign(c.id, { members: [...c.members, email] });
      c = { ...c, members: [...c.members, email] };
      added = ctx.backend.kind === 'local' ? null : email; refresh();
    });
    m.el.addEventListener('click', async e => {
      const email = e.target.dataset?.e;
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
        return;
      }
      if (e.target.classList.contains('remove')) {
        if (!await confirmBox('Remove person', `Remove ${email} from ${c.name}? They won't be able to open it any more.`, { yes: 'Remove', danger: true })) return;
        const members = c.members.filter(x => x !== email);
        // remembered so deleting the campaign also deletes their private notes and whispers
        const formerMembers = [...new Set([...(c.formerMembers || []), email])];
        await ctx.backend.updateCampaign(c.id, { members, formerMembers });
        c = { ...c, members, formerMembers }; refresh();
      } else if (e.target.classList.contains('make-owner')) {
        if (!await confirmBox('Hand over ownership', `Make ${email} the owner of ${c.name}? You'll become a player and won't see GM-only things any more.`, { yes: 'Make owner', danger: true })) return;
        await ctx.backend.updateCampaign(c.id, { ownerEmail: email });
        m.close(); toast(`${email} is now the owner.`);
      }
    });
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
      if (b.dataset.pick) { sel = b.dataset.pick; render(); return; }
      if (b.classList.contains('new')) ctx.go('setup');
      else if (b.classList.contains('restore-file')) root.querySelector('.file').click();
      else if (!c) return;
      else if (b.classList.contains('open-c')) ctx.openCampaign(c.id);
      else if (b.classList.contains('copy-setup')) ctx.go(`setup/copy/${c.id}`);
      else if (b.classList.contains('load-rules')) { rulesTarget = c; root.querySelector('.rules-file').click(); }
      else if (b.classList.contains('close-c')) ctx.closeCampaign();
      else if (b.classList.contains('members')) membersForm(c);
      else if (b.classList.contains('rename')) {
        const m = modal('Rename campaign', `<form class="form"><label>Name <input name="name" required maxlength="80" value="${esc(c.name)}"></label>
          <div class="row end"><button class="primary">Save</button></div></form>`);
        m.el.querySelector('form').onsubmit = async ev => {
          ev.preventDefault();
          await ctx.backend.updateCampaign(c.id, { name: new FormData(ev.target).get('name').trim() });
          m.close();
        };
      }
      else if (b.classList.contains('options')) {
        const lk = c.config?.sync?.legendkeeper || {}, dc = c.config?.sync?.discord || {};
        const m = modal('Campaign options', `<form class="form">
          <label class="check"><input type="checkbox" name="tera" ${c.config?.tera === true ? 'checked' : ''}> Terastallization</label>
          <p class="muted small">Off by default. When it's on, trainers have Tera Orbs and Pokemon have Tera Types (Rules/07). Turning it off hides them; nothing is deleted.</p>
          <label class="check"><input type="checkbox" name="crafting" ${c.config?.crafting === true ? 'checked' : ''}> Crafting</label>
          <p class="muted small">Off by default. When it's on, loot can turn up cooking and crafting ingredients. Turning it off only stops new ones; ingredients already in a Bag stay.</p>
          <h3>Travel</h3>
          ${ctx.campaign?.id === c.id ? '<button type="button" class="key travel-tables">Travel and weather tables…</button>' : '<p class="muted small">Open this campaign to change its travel and weather tables.</p>'}
          <p class="muted small">The rumor check DC, default travel times, the d20 travel events and each climate's weather hex flowers.</p>
          <h3>Sync</h3>
          <label class="check"><input type="checkbox" name="lk" ${lk.on ? 'checked' : ''}> Sync days to LegendKeeper</label>
          <div class="indent two"><label>World or folder <input name="lkworld" value="${esc(lk.world || '')}" placeholder="e.g. Pokemon (Wed)"></label>
            <label>Calendar <input name="lkcal" value="${esc(lk.calendar || '')}" placeholder="e.g. Campaign Calendar"></label></div>
          <div class="indent"><label>API key <span class="muted small">(kept on this device only)</span> <input name="lkkey" type="password" autocomplete="off" value="${esc(localStorage.getItem(LK_STORE(c.id)) || '')}" placeholder="From LegendKeeper: Project Settings → Developers → API Keys"></label></div>
          <p class="muted small">The calendar is a LegendKeeper timeline with a "Current Date" lane holding a Today event, and an "Events" lane. The world (the folder it's in) is only needed if more than one resource has that name.</p>
          <label class="check"><input type="checkbox" name="dc" ${dc.on ? 'checked' : ''}> Post the day-end message to Discord</label>
          <div class="indent two"><label>Channel <input name="dcchan" value="${esc(dc.channel || '')}" placeholder="A reminder; the webhook decides"></label>
            <label>Webhook URL <span class="muted small">(this device only)</span> <input name="webhook" type="password" autocomplete="off" value="${esc(localStorage.getItem(WEBHOOK_STORE(c.id)) || '')}" placeholder="https://discord.com/api/webhooks/…"></label></div>
          <div class="row end"><button class="primary">Save</button></div></form>`);
        m.el.querySelector('.travel-tables')?.addEventListener('click', async () => {
          try {
            const [{ editTravelTables }] = await Promise.all([import('./travel.js'), ctx.campaign.need(['meta', 'biomes'])]);
            m.close();
            editTravelTables(ctx.campaign);
          } catch (err) { reportError(err); }
        });
        m.el.querySelector('form').onsubmit = async ev => {
          ev.preventDefault();
          const f = new FormData(ev.target), v = k => String(f.get(k) || '').trim();
          const sync = { ...(c.config?.sync || {}),
            legendkeeper: { ...lk, on: f.has('lk'), world: v('lkworld'), calendar: v('lkcal') },
            discord: { ...dc, on: f.has('dc'), channel: v('dcchan') } };
          // the secrets stay on this device: never in the campaign record
          const keep = (k, val) => { if (val) localStorage.setItem(k, val); else localStorage.removeItem(k); };
          const hook = v('webhook');
          if (hook && !DISCORD_PREFIXES.some(p => hook.startsWith(p))) { toast("That isn't a Discord webhook URL.", { error: true }); return; }
          keep(LK_STORE(c.id), v('lkkey')); keep(WEBHOOK_STORE(c.id), hook);
          await ctx.backend.updateCampaign(c.id, { config: { ...(c.config || {}), tera: f.has('tera'), crafting: f.has('crafting'), sync } });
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
    if (e.target.classList.contains('rules-file') && e.target.files[0] && rulesTarget) { loadRules(rulesTarget, e.target.files[0]); e.target.value = ''; return; }
    if (e.target.classList.contains('file') && e.target.files[0]) { restoreFile(e.target.files[0]).catch(err => { reportError(err); }); e.target.value = ''; }
  });

  render();
  return { update: coll => { if (coll === 'campaigns') render(); } };
}
