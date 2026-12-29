// Campaigns: the list you see after signing in, plus creating, opening, members, archiving,
// backups and deleting. The full step-by-step setup (feature 26) builds on the "New campaign" form.
import { esc, modal, confirmBox, toast, download, slug, when } from '../ui.js';
import { Campaign, COLLECTIONS, importCollections } from '../store.js';
import { newCode } from './setup.js';
import { checkRulesFile, saveRulesFile } from '../rules.js';

const inGameDate = c => {
  const d = c.config?.calendar?.current || c.config?.calendar?.start;
  if (!d) return '';
  const t = new Date(d + 'T12:00:00');
  return isNaN(t) ? '' : t.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
};
const inviteLink = c => `${location.origin}${location.pathname}#join/${c.id}/${c.inviteCode}`;
const appLink = () => `${location.origin}${location.pathname}`;
// links made on a local test server point at this computer, so nobody else can open them
const onThisComputerOnly = () => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);

const SETTINGS = { tasmere: 'Tasmere', standard: 'Standard', custom: 'Custom' };

export function mount(root, ctx) {
  let showArchived = false;

  function render() {
    const me = ctx.backend.me.email;
    const list = ctx.campaigns.filter(c => !!c.archived === showArchived);
    const archivedCount = ctx.campaigns.filter(c => c.archived).length;
    root.innerHTML = `
      <section class="head-row">
        <h1>${showArchived ? 'Archived campaigns' : 'Your campaigns'}</h1>
        <div class="row">
          <button class="primary new">New campaign</button>
          <button class="restore-file">Restore from backup…</button>
        </div>
      </section>
      ${ctx.backend.kind === 'local' ? `<p class="note">Firebase isn't set up yet, so campaigns are saved in this browser only. See SETUP.md to share them.</p>` : ''}
      ${list.length ? `<div class="cards">${list.map(c => card(c, me)).join('')}</div>`
        : `<div class="card empty"><p>${showArchived ? 'No archived campaigns.' : 'No campaigns yet. Make one with <strong>New campaign</strong>.'}</p></div>`}
      ${archivedCount || showArchived ? `<p><button class="link toggle-arch">${showArchived ? 'Back to your campaigns' : `Show archived (${archivedCount})`}</button></p>` : ''}
      <input type="file" class="file" accept=".json,application/json" hidden>
      <input type="file" class="rules-file" accept=".json,application/json" hidden>`;
  }

  function card(c, me) {
    const owner = c.ownerEmail === me;
    const open = ctx.campaign?.id === c.id;
    return `<article class="card campaign ${open ? 'open' : ''}" data-id="${esc(c.id)}">
      <header><h2>${esc(c.name)}</h2>${owner ? '<span class="badge">Owner</span>' : ''}</header>
      <p class="muted">${esc(SETTINGS[c.setting] || c.setting)} setting${c.region ? ` · ${esc(c.region)}` : ''}${c.game ? ` · ${esc(c.game)}` : ''}</p>
      <p class="muted small">${c.rulesBuilt ? `Rules data built ${esc(c.rulesBuilt)}` : '<span class="warn-text">No rules data yet</span>'}</p>
      <p class="muted small">${inGameDate(c) ? `In-game: ${esc(inGameDate(c))} · ` : ''}${(c.members || []).length} ${(c.members || []).length === 1 ? 'person' : 'people'} · made ${esc(when(c.created))}</p>
      <div class="row">
        ${open ? '<button class="close-c">Close</button>' : '<button class="primary open-c">Open</button>'}
        ${owner ? `<button class="members">People</button><button class="rename">Rename</button><button class="options">Options</button>
          <button class="archive">${c.archived ? 'Restore' : 'Archive'}</button>` : ''}
        <button class="export">Download backup</button>
 ${owner ? '<button class="load-rules" title="Load App-Import/rules-data.json into this campaign">Load rules data…</button>' : ''}
        ${owner ? '<button class="copy-setup" title="Start a new campaign with this one\'s region, without its play history">Copy setup</button>' : ''}
        ${owner ? '<button class="danger delete">Delete…</button>' : ''}
      </div></article>`;
  }

  const byId = id => ctx.campaigns.find(c => c.id === id);

  function membersForm(c) {
    let added = null; // the email just added, for the "send them the link" notice
    const link = () => c.inviteCode ? inviteLink(c) : appLink();
    const addedNotice = () => !added ? '' : `
      <div class="note warn-note added-notice"><p><strong>No email is sent.</strong> ${esc(added)} won't hear about this from the app.
        Send them ${c.inviteCode ? 'the invite link' : 'the app’s address'} yourself (by Discord or text), and ask them to sign in with Google${c.inviteCode ? '.' : ` using exactly <strong>${esc(added)}</strong>.`}</p>
        ${onThisComputerOnly() ? '<p class="small"><strong>This link only works on this computer</strong>, because the app is running on a local test server. Host the app first (SETUP.md, Hosting) and send the hosted link.</p>' : ''}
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
        await ctx.backend.updateCampaign(c.id, { members });
        c = { ...c, members }; refresh();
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
    const data = camp.exportJSON();
    temp?.close();
    download(`${slug(c.name)}-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(data, null, 1));
    await ctx.backend.updateCampaign(c.id, { lastBackup: Date.now() });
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
    await ctx.backend.deleteCampaign(c.id, COLLECTIONS);
    toast(`${c.name} was deleted.`);
  }

  root.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    const id = b.closest('[data-id]')?.dataset.id;
    const c = id && byId(id);
    try {
      if (b.classList.contains('new')) ctx.go('setup');
      else if (b.classList.contains('restore-file')) root.querySelector('.file').click();
      else if (b.classList.contains('toggle-arch')) { showArchived = !showArchived; render(); }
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
          <h3>Sync</h3>
          <label class="check"><input type="checkbox" name="lk" ${lk.on ? 'checked' : ''}> Sync days to LegendKeeper</label>
          <div class="indent two"><label>World or folder <input name="lkworld" value="${esc(lk.world || '')}" placeholder="e.g. Pokemon (Wed)"></label>
            <label>Calendar <input name="lkcal" value="${esc(lk.calendar || '')}" placeholder="e.g. Campaign Calendar"></label></div>
          <p class="muted small">The calendar is a LegendKeeper timeline with a "Current Date" lane holding a Today event, and an "Events" lane. The world (the folder it's in) is only needed if more than one resource has that name. The API key is entered in End the day, and stays on your device.</p>
          <label class="check"><input type="checkbox" name="dc" ${dc.on ? 'checked' : ''}> Post the day-end message to Discord</label>
          <div class="indent"><label>Channel <input name="dcchan" value="${esc(dc.channel || '')}" placeholder="Channel name (a reminder; the webhook decides)"></label></div>
          <div class="row end"><button class="primary">Save</button></div></form>`);
        m.el.querySelector('form').onsubmit = async ev => {
          ev.preventDefault();
          const f = new FormData(ev.target), v = k => String(f.get(k) || '').trim();
          const sync = { ...(c.config?.sync || {}),
            legendkeeper: { ...lk, on: f.has('lk'), world: v('lkworld'), calendar: v('lkcal') },
            discord: { ...dc, on: f.has('dc'), channel: v('dcchan') } };
          await ctx.backend.updateCampaign(c.id, { config: { ...(c.config || {}), tera: f.has('tera'), sync } });
          m.close();
        };
      }
      else if (b.classList.contains('archive')) await ctx.backend.updateCampaign(c.id, { archived: !c.archived });
      else if (b.classList.contains('export')) await exportBackup(c);
      else if (b.classList.contains('delete')) await remove(c);
    } catch (err) { console.error(err); toast(err.message || String(err), { error: true }); }
  });
  let rulesTarget = null;
  async function loadRules(c, file) {
    let data;
    try { data = JSON.parse(await file.text()); checkRulesFile(data); }
    catch (e) { toast(e instanceof SyntaxError ? "That file isn't valid JSON." : e.message, { error: true }); return; }
    if (c.rulesBuilt && !await confirmBox('Load rules data', `Replace ${c.name}'s rules data (built ${c.rulesBuilt}) with this file (built ${data.built})?`, { yes: 'Replace' })) return;
    const camp = ctx.campaign?.id === c.id ? ctx.campaign : await new Campaign(ctx.backend, c).open().whenLoaded();
    try { await saveRulesFile(camp, data); toast(`Rules data loaded into ${c.name}.`); }
    finally { if (camp !== ctx.campaign) camp.close(); }
  }

  root.addEventListener('change', e => {
    if (e.target.classList.contains('rules-file') && e.target.files[0] && rulesTarget) { loadRules(rulesTarget, e.target.files[0]); e.target.value = ''; return; }
    if (e.target.classList.contains('file') && e.target.files[0]) { restoreFile(e.target.files[0]); e.target.value = ''; }
  });

  render();
  return { update: coll => { if (coll === 'campaigns') render(); } };
}
