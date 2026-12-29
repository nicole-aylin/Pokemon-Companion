// App shell: connects storage, keeps the campaign list, opens the current campaign and shows
// one view at a time. The view is the URL hash (#team, #bag, #battles, #encounters, #calendar, #notes, #region, #marts, #story, #oracle, #lookup, #campaigns, #history…;
// the dice open in a pop-up from the header).
//
// Each view module exports mount(root, ctx) and returns { update(coll), unmount() }.
// update() is called when the open campaign's data changes, so a view can redraw only what it
// needs (and leave a field the person is typing in alone).
import { connect, firebaseEnabled } from './backend.js';
import { Campaign } from './store.js';
import { esc } from './ui.js';
import * as campaignsView from './views/campaigns.js';
import * as diceView from './views/dice-view.js';
import * as lookupView from './views/lookup.js';
import * as historyView from './views/history.js';
import * as setupView from './views/setup.js';
import * as regionView from './views/region-view.js';
import * as teamView from './views/team.js';
import * as calendarView from './views/calendar.js';
import * as notesView from './views/notes.js';
import * as martsView from './views/marts.js';
import * as battleView from './views/battle.js';
import * as contestsView from './views/contests.js';
import * as tradesView from './views/trades.js';
import * as oracleView from './views/oracle.js';
import * as storyView from './views/story.js';
import * as encountersView from './views/encounters.js';
import * as rumorsView from './views/rumors.js';
import * as npcgenView from './views/npcgen.js';
import * as travelView from './views/travel.js';
import * as breedingView from './views/breeding.js';
import { settleMine } from './trades.js';
import { secureLists } from './region.js';
import { toast, modal } from './ui.js';

// The navigation shows these in this order (hidden ones are reached from another screen).
// Dice isn't a tab: the Dice button in the header opens it over whatever screen is open.
const VIEWS = {
  team: { label: 'Team', icon: '☺', mod: teamView, needsCampaign: true },
  bag: { label: 'Bag', icon: '⛁', mod: { mount: (root, ctx) => teamView.mount(root, ctx, '@bag') }, needsCampaign: true },
  battles: { label: 'Battle', icon: '⚔', mod: battleView, needsCampaign: true },
  encounters: { label: 'Wild', icon: '❦', mod: encountersView, needsCampaign: true },
  calendar: { label: 'Calendar', icon: '▦', mod: calendarView, needsCampaign: true },
  region: { label: 'Region', icon: '⌖', mod: regionView, needsCampaign: true },
  marts: { label: 'Shopping', icon: '⛫', mod: martsView, needsCampaign: true },
  story: { label: 'Story', icon: '⚑', mod: storyView, needsCampaign: true },
  oracle: { label: 'Oracle', icon: '◎', mod: oracleView, needsCampaign: true },
  lookup: { label: 'Rules', icon: '❖', mod: lookupView, needsCampaign: false },
  campaigns: { label: 'Campaigns', icon: '◫', mod: campaignsView, needsCampaign: false },
  history: { label: 'History', icon: '↺', mod: historyView, needsCampaign: true },
  // reached from other screens
  notes: { label: 'Notes', mod: notesView, needsCampaign: true, hidden: true, navAs: 'calendar' },
  contests: { label: 'Contests', mod: contestsView, needsCampaign: true, hidden: true, navAs: 'battles' },
  trades: { label: 'Trades', mod: tradesView, needsCampaign: true, hidden: true, navAs: 'marts' },
  breeding: { label: 'Breeding', mod: breedingView, needsCampaign: true, hidden: true, navAs: 'team' },
  rumors: { label: 'Rumors', mod: rumorsView, needsCampaign: true, hidden: true, navAs: 'story' },
  npcgen: { label: 'Random NPC', mod: npcgenView, needsCampaign: true, hidden: true, navAs: 'story' },
  travel: { label: 'Travel', mod: travelView, needsCampaign: true, hidden: true, navAs: 'calendar' },
  setup: { label: 'New campaign', mod: setupView, needsCampaign: false, hidden: true },
};
const CURRENT = 'utt:current';

const ctx = {
  backend: null,
  campaigns: [],
  campaign: null,      // the open Campaign, or null
  go,
  openCampaign,
  closeCampaign,
};
let mounted = null;   // { name, view }

async function start() {
  ctx.backend = await connect();
  document.body.classList.toggle('local-mode', !firebaseEnabled);
  let first = true;
  ctx.backend.watchCampaigns(list => {
    ctx.campaigns = list.sort((a, b) => (b.created || 0) - (a.created || 0));
    // keep the open campaign's record up to date (name, members, owner)
    if (ctx.campaign) {
      const rec = list.find(c => c.id === ctx.campaign.id);
      if (rec) ctx.campaign.record = rec; else closeCampaign();
    } else if (first) {
      const saved = localStorage.getItem(CURRENT);
      if (saved && list.some(c => c.id === saved)) openCampaign(saved, { quiet: true });
    }
    first = false;
    renderHeader();
    mounted?.view.update?.('campaigns');
  });
  window.addEventListener('hashchange', route);
  // offline use (feature 25): the sync badge follows the connection, and a change the server
  // refused after it was saved here is reported
  window.addEventListener('utt-status', renderHeader);
  window.addEventListener('utt-write-failed', e => {
    const err = e.detail?.error;
    toast(err?.code === 'permission-denied' ? 'A change made offline was refused when it reached the server (you may not have permission for it). It has been taken back.'
      : `A change couldn't be saved to the server: ${err?.message || err}`, { error: true });
  });
  route();
}

// The app's files are kept for offline use (sw.js). Not for file:// pages, which can't have one.
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('./sw.js').catch(e => console.warn('Offline copy not available:', e));
}

function openCampaign(id, { quiet = false, view = 'team' } = {}) {
  const rec = ctx.campaigns.find(c => c.id === id);
  if (!rec) return;
  ctx.campaign?.close();
  ctx.campaign = new Campaign(ctx.backend, rec).open();
  ctx.campaign.onChange(coll => { mounted?.view.update?.(coll); dice?.view.update?.(coll); });
  // finish my part of any accepted trade (moving my Pokemon), whichever screen is open
  const camp = ctx.campaign;
  camp.whenLoaded().then(() => {
    const settle = () => { if (ctx.campaign === camp) settleMine(camp).catch(e => console.error('trade', e)); };
    settle();
    camp.onChange(coll => { if (coll === 'trades') settle(); });
    // wild Pokemon lists are the GM's: move any still on players' records into gm_lists
    if (camp.isOwner) {
      let busy = false, again = false, t;
      const secure = async () => {
        if (busy) { again = true; return; }
        busy = true;
        try {
          const n = await secureLists(camp);
          if (n) toast(`${n} wild Pokemon list${n > 1 ? 's are' : ' is'} now hidden from players. Reveal Pokemon one by one on the Region screen.`);
        } catch (e) { console.error('lists', e); }
        busy = false;
        if (again) { again = false; secure(); }
      };
      secure();
      // an undo or a copied setup can put a full list back on a shared record
      camp.onChange(coll => { if (['biomes', 'locations', 'gm_locations', 'history'].includes(coll)) { clearTimeout(t); t = setTimeout(secure, 400); } });
    }
  });
  localStorage.setItem(CURRENT, id);
  renderHeader();
  if (!quiet) go(view); else route();
}

function closeCampaign() {
  ctx.campaign?.close();
  ctx.campaign = null;
  localStorage.removeItem(CURRENT);
  renderHeader();
  route();
}

function go(name) {
  if (location.hash !== '#' + name) location.hash = name; else route();
}

// #join/<campaign id>/<invite code>: add yourself to a campaign from an invite link
async function join(cid, code) {
  history.replaceState(null, '', '#campaigns');
  if (ctx.campaigns.some(c => c.id === cid)) { openCampaign(cid); return; }
  try {
    await ctx.backend.joinCampaign(cid, code);
    toast('You joined the campaign.');
    const wait = setInterval(() => { if (ctx.campaigns.some(c => c.id === cid)) { clearInterval(wait); openCampaign(cid); } }, 150);
    setTimeout(() => clearInterval(wait), 8000);
  } catch (e) {
    console.error(e);
    toast(e.code === 'permission-denied' ? 'That invite link has been turned off or replaced. Ask the campaign owner for a new one.' : (e.message || String(e)), { error: true });
  }
  route();
}

function route() {
  const [head, ...rest] = location.hash.slice(1).split('/');
  if (head === 'join') { join(rest[0], rest[1]); return; }
  // old #dice links open the Dice pop-up over the Team screen
  if (head === 'dice') { history.replaceState(null, '', ctx.campaign ? '#team' : '#campaigns'); route(); openDice(); return; }
  let name = head || (ctx.campaign ? 'team' : 'campaigns');
  const param = rest.join('/');
  if (!VIEWS[name]) name = 'campaigns';
  if (VIEWS[name].needsCampaign && !ctx.campaign) name = 'campaigns';
  mounted?.view.unmount?.();
  closeDice();
  document.querySelectorAll('.modal-wrap').forEach(m => m.remove()); // a dialog belongs to the view it came from
  // each view gets a fresh element, so event listeners from the last view go with it
  const holder = document.getElementById('view');
  const root = document.createElement('div');
  root.className = 'view-root';
  holder.replaceChildren(root);
  holder.dataset.view = name;
  mounted = { name, view: VIEWS[name].mod.mount(root, ctx, param) || {} };
  renderNav(name);
  window.scrollTo(0, 0);
}

// ---------------------------------------------------------------- the Dice pop-up (feature 11)
// The dice roller and roll log open over the current screen, from the header's Dice button.
let dice = null;   // { view, close }
function openDice() {
  if (!ctx.campaign) return;
  if (dice) return;
  const m = modal('Dice', '', { onClose: () => { dice?.view.unmount?.(); dice = null; } });
  m.el.classList.add('dice-modal');
  const body = m.el.querySelector('.modal-body');
  dice = { view: diceView.mount(body, ctx) || {}, close: m.close };
}
function closeDice() { dice?.close(); }

function renderHeader() {
  const c = ctx.campaign;
  const waiting = ctx.backend.waiting || 0;
  const status = ctx.backend.status === 'offline'
    ? `Offline${waiting ? ` · ${waiting} change${waiting > 1 ? 's' : ''} to send` : ''}`
    : ({ local: 'This browser only', synced: waiting ? 'Saving…' : 'Synced' }[ctx.backend.status] || '');
  document.getElementById('top').innerHTML = `
    <a class="brand" href="#campaigns">Tasmere Companion</a>
    <span class="current">${c ? esc(c.record.name) + (c.isOwner ? ' <span class="badge">Owner</span>' : '') : '<span class="muted">No campaign open</span>'}</span>
    <span class="spacer"></span>
    ${c ? '<button class="dice-btn" aria-label="Dice: roll, and the roll log"><span aria-hidden="true">⚄</span> Dice</button>' : ''}
    <span class="sync ${ctx.backend.status}" title="${ctx.backend.status === 'offline' ? 'No connection. Your changes are saved on this device and sent when the connection returns.' : 'Where your changes are saved'}">${status}</span>
    ${ctx.backend.signOut ? `<button class="link signout" title="${esc(ctx.backend.me.email)}">Sign out</button>` : ''}`;
  document.querySelector('#top .signout')?.addEventListener('click', () => ctx.backend.signOut());
  document.querySelector('#top .dice-btn')?.addEventListener('click', openDice);
}

function renderNav(active) {
  document.getElementById('nav').innerHTML = Object.entries(VIEWS).filter(([, v]) => !v.hidden).map(([k, v]) => {
    const off = v.needsCampaign && !ctx.campaign;
    return `<a href="#${k}" class="${k === (VIEWS[active]?.navAs || active) ? 'on' : ''} ${off ? 'off' : ''}" ${off ? 'aria-disabled="true" title="Open a campaign first"' : ''}>
      <span class="ico" aria-hidden="true">${v.icon}</span><span>${v.label}</span></a>`;
  }).join('');
}

start().catch(e => {
  console.error(e);
  document.getElementById('view').innerHTML = `<div class="card neg"><h2>The app couldn't start</h2><p>${esc(e.message || e)}</p></div>`;
});
