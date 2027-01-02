// App shell: connects storage, keeps the campaign list, opens the current campaign and shows
// one view at a time. The view is the URL hash (#team, #battles, #calendar, #region, #map, #marts, #campaigns, and the screens under
// them; #chat, #dice, #oracle and #lookup open as pop-ups from the header).
//
// Each view module exports mount(root, ctx) and returns { update(coll), unmount() }.
// update() is called when the open campaign's data changes, so a view can redraw only what it
// needs (and leave a field the person is typing in alone).
import { connect, firebaseEnabled } from './backend.js';
import { Campaign } from './store.js';
import { esc } from './ui.js';
import { shortDate } from './days.js';
import { uiIcon, pkIcon } from './icons.js';
import * as mapView from './views/map.js';
import * as chatView from './views/chat.js';
import { startSettling } from './trades.js';
import { startSecuring } from './region.js';
import { toast, modal, reportError } from './ui.js';
import { startHousekeeping } from './housekeeping.js';
import * as Alerts from './alerts.js';

// Five tabs, in this order: Team, Battle, Calendar, World (with Shopping), Campaigns. Every other screen
// belongs to one of them (navAs). A tab with `sections` shows them as tabs along the top of each of
// its screens. Dice, Oracle and Rules aren't tabs: header buttons open them over the current screen.
// the Team screen's collections: the Bag is the same screen on another tab
const TEAM_NEEDS = ['activities', 'breeding', 'days', 'eggs', 'ledger', 'locations', 'notes', 'pokemon', 'rules', 'trainers'];   // the Box tab holds Breeding too
const VIEWS = {
  team: { label: 'Team', icon: pkIcon('nav-team', 22), load: () => import('./views/team.js'), needsCampaign: true, needs: TEAM_NEEDS },
  battles: { label: 'Battle', icon: pkIcon('nav-battle', 22), load: () => import('./views/battle.js'), needsCampaign: true, sections: ['encounters', 'battles', 'contests'], tabLabel: 'Battles', needs: ['battles', 'biomes', 'encounters', 'gm_npcs', 'ledger', 'npcs', 'pokemon', 'trainers'] },
  calendar: { label: 'Calendar', icon: pkIcon('nav-calendar', 22), load: () => import('./views/calendar.js'), needsCampaign: true, sections: ['calendar', 'travel', 'notes'], tabLabel: 'Calendar', needs: ['activities', 'biomes', 'chat', 'contests', 'countdowns', 'days', 'eggs', 'encounters', 'gm_countdowns', 'gm_days', 'journeys', 'ledger', 'notes', 'pokemon', 'rolls', 'trainers'] },
  region: { label: 'World', icon: pkIcon('nav-world', 22), load: () => import('./views/region-view.js'), needsCampaign: true, sections: ['region', 'map', 'story', 'marts'], tabLabel: 'Region', needs: ['biomes', 'gm_lists', 'gm_locations', 'gm_notes', 'gm_npcs', 'locations', 'notes', 'npcs', 'regions', 'rules', 'swarms'] },
  campaigns: { label: 'Campaigns', icon: pkIcon('nav-campaigns', 22), load: () => import('./views/campaigns.js'), needsCampaign: false, sections: ['campaigns', 'history'], needs: ['trainers'] },
  // reached from those
  encounters: { label: 'Encounters', load: () => import('./views/encounters.js'), needsCampaign: true, hidden: true, navAs: 'battles', needs: ['biomes', 'encounters', 'gm_locations', 'ledger', 'locations', 'pokemon', 'rules', 'swarms', 'trainers'] },
  contests: { label: 'Contests', load: () => import('./views/contests.js'), needsCampaign: true, hidden: true, navAs: 'battles', needs: ['contests', 'locations', 'npcs', 'pokemon', 'trainers'] },
  // only where there's a map to see: a campaign that has one, or (owner only, to load it) a Tasmere
  // campaign, the one region with a map file
  map: { label: 'Map', mod: mapView, needsCampaign: true, hidden: true, navAs: 'region', when: c => !!c.get('meta', 'map') || (c.isOwner && mapView.hasMapFile(c)), needs: ['gm_locations', 'gm_notes', 'journeys', 'locations', 'regions'] },
  story: { label: 'Story', load: () => import('./views/story.js'), needsCampaign: true, hidden: true, navAs: 'region', needs: ['countdowns', 'gm_countdowns', 'gm_locations', 'gm_notes', 'gm_npcs', 'gm_threads', 'locations', 'notes', 'npcs', 'pokemon', 'rumors', 'threads', 'trainers'] },
  marts: { label: 'Shopping', load: () => import('./views/marts.js'), needsCampaign: true, hidden: true, navAs: 'region', needs: ['biomes', 'breeding', 'gm_locations', 'gm_stock', 'journeys', 'ledger', 'locations', 'marts', 'rules', 'stock', 'trainers'] },
  rumors: { label: 'Rumors', load: () => import('./views/rumors.js'), needsCampaign: true, hidden: true, navAs: 'region', section: 'story', needs: ['biomes', 'gm_locations', 'gm_notes', 'gm_npcs', 'gm_rumors', 'locations', 'npcs', 'pokemon', 'rumors', 'swarms', 'threads'] },
  npcgen: { label: 'Random NPC', load: () => import('./views/npcgen.js'), needsCampaign: true, hidden: true, navAs: 'region', section: 'story', needs: ['gm_locations', 'gm_npcs', 'locations', 'npcs', 'pokemon', 'rules', 'rumors', 'threads', 'trainers'] },
  history: { label: 'History', load: () => import('./views/history.js'), needsCampaign: true, hidden: true, navAs: 'campaigns', needs: ['gm_history', 'history', 'pokemon'] },
  setup: { label: 'New campaign', load: () => import('./views/setup.js'), needsCampaign: false, hidden: true, navAs: 'campaigns', section: 'campaigns', needs: ['biomes', 'marts', 'rules'] },
  bag: { label: 'Bag', load: () => import('./views/team.js'), opts: { tab: 'bag' }, needsCampaign: true, hidden: true, navAs: 'team', needs: TEAM_NEEDS },
  breeding: { label: 'Breeding', load: () => import('./views/team.js'), opts: { tab: 'breeding' }, needsCampaign: true, hidden: true, navAs: 'team', needs: ['activities', 'breeding', 'days', 'eggs', 'ledger', 'notes', 'pokemon', 'rules', 'trainers'] },
  notes: { label: 'Notes', load: () => import('./views/notes.js'), needsCampaign: true, hidden: true, navAs: 'calendar', needs: ['gm_locations', 'gm_npcs', 'locations', 'notes', 'npcs', 'pokemon', 'trainers'] },
  travel: { label: 'Travel', load: () => import('./views/travel.js'), needsCampaign: true, hidden: true, navAs: 'calendar', gmOnly: true, needs: ['activities', 'biomes', 'days', 'gm_locations', 'gm_travel', 'journeys', 'locations', 'pokemon', 'stock', 'trainers'] },
  trades: { label: 'Trades', load: () => import('./views/trades.js'), needsCampaign: true, hidden: true, navAs: 'region', section: 'region', needs: ['ledger', 'pokemon', 'trainers'] },
};
// The pop-ups the header opens over the current screen. Their old addresses (#dice, #oracle,
// #lookup/<search>) open them too. A pop-up that `keep`s stays open when the screen changes (the chat
// is a side panel on wide screens).
const POPUPS = {
  chat: { label: 'Chat', icon: uiIcon('chat', 14), mod: chatView, needsCampaign: true, keep: true, about: 'Chat: talk in and out of character', needs: ['chat', 'gm_locations', 'gm_npcs', 'handouts', 'locations', 'npcs', 'pokemon', 'reactions', 'rolls', 'rules', 'seen', 'trainers'] },
  dice: { label: 'Dice', icon: pkIcon('hdr-dice', 16), load: () => import('./views/dice-view.js'), needsCampaign: true, about: 'Dice: roll, and the roll log', needs: ['pokemon', 'rolls', 'trainers'] },
  oracle: { label: 'Oracle', icon: pkIcon('hdr-oracle', 16), load: () => import('./views/oracle.js'), needsCampaign: true, about: 'Oracle: the 1d20 oracle', needs: ['locations', 'notes', 'npcs', 'pokemon', 'rolls', 'threads', 'trainers'] },
  lookup: { label: 'Rules', icon: pkIcon('hdr-rules', 16), load: () => import('./views/lookup.js'), needsCampaign: false, about: 'Rules: look up the rules and data', needs: ['pokemon', 'rules', 'trainers'] },
};
const CURRENT = 'utt:current';

// ---------------------------------------------------------------- what each screen loads
// Each document loaded is a Firestore read (Spark: 50,000 a day), so a campaign loads only what
// the open screens use (store.js need()). CORE is what the whole app uses: the header's date
// (meta), the chat's unread count, and trades to settle. A screen lists more in NEEDS; any it
// reads without listing are loaded when first read, the screen is drawn again, and this browser
// remembers them for that screen (LEARNED), so next time they load before it's shown.
// A collection named here that this person can't read (gm_ for a player) is skipped.
const CHAT_PREVIEW = 20;
const CORE = camp => ['meta', 'trades', 'chat', ...camp.privateColls, ...camp.whisperColls];
const LEARNED = 'utt:needs';
const learned = () => { try { return JSON.parse(localStorage.getItem(LEARNED)) || {}; } catch { return {}; } };
function learn(name, coll) {
  const all = learned();
  // private_ and whispers_ are already in CORE (and are named after people): not kept
  if (/^(private|whispers)_/.test(coll) || (all[name] || []).includes(coll)) return;
  (all[name] ||= []).push(coll);
  try { localStorage.setItem(LEARNED, JSON.stringify(all)); } catch { /* only costs a redraw */ }
}
const needsOf = (name, def) => [...(def?.needs || []), ...(learned()[name] || [])];

// A save that fails without its own catch (most buttons await camp.put) still tells the person, so
// "nothing was saved" (NotLoadedError) never reaches only the console.
window.addEventListener('unhandledrejection', e => { if (e.reason?.name !== 'AbortError') reportError(e.reason); });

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
    safeUpdate(mounted, 'campaigns');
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
  closePopup();   // a pop-up belongs to the campaign it was opened in
  ctx.campaign?.close();
  ctx.campaign = new Campaign(ctx.backend, rec);
  // the header's unread count needs only the newest chat; the Chat pop-up and the Calendar's
  // recaps read it in full (their needs)
  ctx.campaign.preview('chat', CHAT_PREVIEW).open(CORE(ctx.campaign));
  ctx.campaign.reader = () => reading;
  ctx.campaign.onLate((coll, reader) => lateArrival(ctx.campaign, coll, reader));
  ctx.campaign.onChange(coll => {
    safeUpdate(mounted, coll); safeUpdate(popup, coll);
    if (coll === 'meta') refreshSections();
    if (coll === 'chat' || coll.startsWith('private_') || coll.startsWith('whispers_')) renderHeader();   // the Chat button's unread count
    if (coll === 'meta' || coll === 'trades') renderAlerts();   // the chat's are redrawn with the header
  });
  const camp = ctx.campaign;
  camp.need(CORE(camp), { preview: true }).then(() => {
    // the background jobs: each stops when the campaign closes
    if (camp === ctx.campaign) [startSettling(camp), startHousekeeping(camp), startSecuring(camp), startAlerts(camp)].forEach(off => camp.addTask(off));
  });
  localStorage.setItem(CURRENT, id);
  renderHeader();
  if (!quiet) go(view); else route();
}

function closeCampaign() {
  closePopup();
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
  const param = rest.join('/');
  // a pop-up's address opens it over the screen that's open (or the first one)
  if (POPUPS[head]) {
    const back = mounted ? `#${mounted.name}${mounted.param ? `/${mounted.param}` : ''}` : (ctx.campaign ? '#team' : '#campaigns');
    history.replaceState(null, '', back);
    if (!mounted) route();
    openPopup(head, param);
    return;
  }
  let name = head || (ctx.campaign ? 'team' : 'campaigns');
  if (!VIEWS[name]) name = 'campaigns';
  if (VIEWS[name].needsCampaign && !ctx.campaign) name = 'campaigns';
  if (VIEWS[name].gmOnly && !ctx.campaign?.isOwner) { name = VIEWS[name].navAs; history.replaceState(null, '', `#${name}`); }   // the GM's screens (Travel)
  mounted?.view.unmount?.();
  if (!POPUPS[popup?.name]?.keep || !ctx.campaign) closePopup();
  document.querySelectorAll('.modal-wrap:not(.keep-open)').forEach(m => m.remove()); // a dialog belongs to the view it came from
  // each view gets a fresh element, so event listeners from the last view go with it
  const holder = document.getElementById('view');
  const root = document.createElement('div');
  root.className = 'view-root';
  holder.replaceChildren(...sectionTabs(name), root);
  holder.dataset.view = name;
  mounted = { name, param, root, view: {} };
  renderNav(name);
  window.scrollTo(0, 0);
  whenReady(name, VIEWS[name], root, () => { if (mounted?.root === root) mounted.view = safeMount(VIEWS[name], root, param); });
}

/**
 * Mounts once the screen's code and collections have arrived (at once if they already have).
 * A screen's code (`load`) is fetched the first time it's opened, so starting the app doesn't
 * fetch and compile every screen.
 */
function whenReady(name, def, root, mountFn) {
  const camp = ctx.campaign;
  const needs = camp ? needsOf(name, def) : [];
  const loaded = needs.every(c => camp.isLoaded(c) && !camp.previews.has(c));
  if (loaded && def.mod) { mountFn(); return; }
  root.innerHTML = '<p class="muted loading">Loading…</p>';
  Promise.all([loaded || camp.need(needs), def.mod || def.load().then(m => { def.mod = m; })])
    .then(() => { if (ctx.campaign === camp) { root.replaceChildren(); mountFn(); } })
    .catch(e => showBroken(root, e));
}

// A collection a screen read without asking (store.js onLate) has arrived: remember it for the
// screen and pop-up that are open, and draw them again with it.
let lateTimer = null;
function lateArrival(camp, coll, reader) {
  if (camp !== ctx.campaign) return;
  // learnt by the screen or pop-up that read it; when that isn't known (a button), by both
  if (mounted && (!reader || reader === mounted.name)) learn(mounted.name, coll);
  if (popup && (!reader || reader === popup.name)) learn(popup.name, coll);
  clearTimeout(lateTimer);
  lateTimer = setTimeout(() => {
    if (camp !== ctx.campaign) return;
    // a screen whose code is still arriving isn't drawn yet: whenReady draws it, with this collection, once it has
    if (mounted && VIEWS[mounted.name]?.mod) {
      mounted.view.unmount?.();
      mounted.root = freshRoot(mounted.root);
      mounted.view = safeMount(VIEWS[mounted.name], mounted.root, mounted.param);
    }
    if (popup && POPUPS[popup.name]?.mod) {
      popup.view.unmount?.();
      popup.root = freshRoot(popup.root);
      popup.view = safeMount(POPUPS[popup.name], popup.root, popup.param);
    }
  }, 150);
}

/**
 * Swaps a view's element for an empty copy before it is mounted again. Mounting into the
 * old element would keep its event listeners, so every click and submit would run twice.
 */
function freshRoot(old) {
  const root = old.cloneNode(false);
  old.replaceWith(root);
  return root;
}

// ---------------------------------------------------------------- when a screen breaks
// A document a screen can't make sense of (damaged, or saved by an older or tampered copy of the
// app) stops only that screen, with a message, instead of leaving it blank.
function showBroken(root, err) {
  console.error(err);
  if (!root) return;
  root.innerHTML = `<section class="card"><h1>This screen couldn't be shown</h1>
    <p>Something in this campaign's data doesn't look right, so this screen stopped. The other screens still work.</p>
    <p class="muted small">If it keeps happening, the History screen shows the latest changes, and the GM can undo the one that caused it.</p>
    <p class="muted small">${esc(err?.message || err)}</p></section>`;
}
// which screen or pop-up is drawing now (mounting or updating), so a late read is learnt by it alone
let reading = null;
const readingAs = (name, fn) => { const was = reading; reading = name; try { return fn(); } finally { reading = was; } };
function safeMount(def, root, param) {
  const name = Object.keys(VIEWS).find(k => VIEWS[k] === def) || Object.keys(POPUPS).find(k => POPUPS[k] === def) || null;
  try { return readingAs(name, () => def.mod.mount(root, ctx, param, def.opts || {})) || {}; } catch (e) { showBroken(root, e); return {}; }
}
function safeUpdate(holder, coll) {
  if (!holder?.view?.update) return;
  try { readingAs(holder.name, () => holder.view.update(coll)); } catch (e) { showBroken(holder.root, e); holder.view = {}; }
}

/** Redraws the open screen's section tabs (a section with `when` may come or go). */
function refreshSections() {
  if (!mounted) return;
  const old = document.querySelector('#view > nav.sections');
  const [fresh] = sectionTabs(mounted.name);
  if (old && fresh) old.replaceWith(fresh); else if (old) old.remove(); else if (fresh) document.getElementById('view').prepend(fresh);
}

/** The section tabs along the top of a screen whose tab has sections (Battle, World, Campaigns). */
function sectionTabs(name) {
  const tab = VIEWS[name].sections ? name : VIEWS[name].navAs;
  // a section can show only sometimes (`when`), but the screen that's open always keeps its tab
  const list = (VIEWS[tab]?.sections || []).filter(k => (!VIEWS[k].needsCampaign || ctx.campaign) && (!VIEWS[k].gmOnly || ctx.campaign?.isOwner) && (!VIEWS[k].when || k === name || (ctx.campaign && VIEWS[k].when(ctx.campaign))));
  if (list.length < 2) return [];
  const here = VIEWS[name].section || name;
  const el = document.createElement('nav');
  el.className = 'chips sections';
  el.setAttribute('aria-label', `${VIEWS[tab].label} sections`);
  el.innerHTML = list.map(k => `<a class="chip ${k === here ? 'on' : ''}" href="#${k}" ${k === here ? 'aria-current="page"' : ''}>${esc(k === tab ? VIEWS[k].tabLabel || VIEWS[k].label : VIEWS[k].label)}</a>`).join('');
  return [el];
}

// ---------------------------------------------------------------- the header pop-ups
// Dice (feature 11), the Oracle (feature 10) and Rules lookup (feature 14) open over the current
// screen, so a roll or a look-up never loses your place. One is open at a time.
let popup = null;   // { name, view, close }
function openPopup(name, param = '') {
  const p = POPUPS[name];
  if (!p || (p.needsCampaign && !ctx.campaign)) return;
  if (popup?.name === name && (!param || param === popup.param)) return;   // a link to another section opens it afresh
  closePopup();
  const m = modal(p.label, '', { onClose: () => { if (popup?.close === m.close) { popup.view.unmount?.(); popup = null; renderHeader(); } } });
  m.el.classList.add('popup-modal', `${name}-modal`);
  if (p.keep) m.el.classList.add('keep-open');
  const body = m.el.querySelector('.modal-body');
  const me = { name, param, close: m.close, root: body, view: {} };
  popup = me;
  whenReady(name, p, body, () => { if (popup === me) me.view = safeMount(p, body, param); });
  renderHeader();
}
function closePopup() { popup?.close(); }

function renderHeader() {
  const c = ctx.campaign;
  const waiting = ctx.backend.waiting || 0;
  // the save status is a light: green when synced, red while syncing or offline. Its words are the hover.
  const status = ctx.backend.status === 'offline'
    ? `Offline${waiting ? ` · ${waiting} change${waiting > 1 ? 's' : ''} to send` : ''}. Your changes are saved on this device and sent when the connection returns.`
    : ({ local: 'This browser only', synced: waiting ? 'Syncing' : 'Synced' }[ctx.backend.status] || '');
  document.getElementById('top').innerHTML = `
    <span class="lens" aria-hidden="true"></span><span class="lights" aria-hidden="true"><i></i><i></i><i></i></span>
    <span class="brand-block"><a class="brand" href="#campaigns">Tasmere Companion</a>
      <span class="current">${c ? `${esc(c.record.name)}${c.today() ? ` · ${esc(shortDate(c.today()))}` : ''}` : 'No campaign open'}</span></span>
    <span class="spacer"></span>
    <span class="pop-btns">${Object.entries(POPUPS).filter(([, p]) => !p.needsCampaign || c).map(([k, p]) => {
      const n = k === 'chat' && popup?.name !== 'chat' ? chatView.unread(c) : 0;
      const about = n ? `${p.about}. ${n} unread` : p.about;
      return `<button class="pop-btn" data-pop="${k}" aria-label="${esc(about)}" title="${esc(p.label)}"><span aria-hidden="true">${p.icon}</span><span class="lbl">${esc(p.label)}</span>${n ? `<span class="unread" aria-hidden="true">${n > 99 ? '99+' : n}</span>` : ''}</button>`;
    }).join('')}</span>
    <button class="tools-btn" aria-haspopup="menu" aria-controls="tools-menu" aria-expanded="${toolsOpen()}">Tools <span aria-hidden="true">▾</span></button>
    <span class="sync ${esc(ctx.backend.status)}${waiting ? ' saving' : ''}" role="img" aria-label="${esc(status)}" title="${esc(status)}">${pkIcon('save', 20)}</span>
    ${ctx.backend.signOut ? `<button class="link signout" title="${esc(ctx.backend.me.email)}">Sign out</button>` : ''}`;
  document.querySelector('#top .signout')?.addEventListener('click', () => ctx.backend.signOut());
  document.querySelectorAll('#top .pop-btn').forEach(b => b.addEventListener('click', () => openPopup(b.dataset.pop)));
  document.querySelector('#top .tools-btn').addEventListener('click', () => toolsOpen() ? closeTools() : openTools());
  renderChatFab();
  renderAlerts();
}

// ---------------------------------------------------------------- alerts (alerts.js)
// A strip above the screen lists what needs this person: chat unread for 2 hours, a trade to
// answer, their turn in a quiet battle. The 2-hour ones come due with no change to any record,
// so the strip is checked every minute too. New alerts are also a notification on this device, if
// they turned those on (Settings → Alerts): one, then none until they're back in the app.
const ALERT_CHECK_MS = 60e3;
function startAlerts(camp) {
  renderAlerts();
  const timer = setInterval(() => { if (camp === ctx.campaign) renderAlerts(); }, ALERT_CHECK_MS);
  return () => clearInterval(timer);
}
function renderAlerts() {
  let strip = document.getElementById('alerts');
  if (!strip) {
    strip = document.createElement('div');
    strip.id = 'alerts';
    strip.setAttribute('role', 'region');
    strip.setAttribute('aria-label', 'Alerts');
    strip.addEventListener('click', e => {
      const x = e.target.closest('.al-x');
      if (!x || !ctx.campaign) return;
      Alerts.dismiss(ctx.campaign, x.dataset.key);
      renderAlerts();
    });
    document.getElementById('view').before(strip);
  }
  const c = ctx.campaign;
  // nothing until the records the checks read have arrived (else every chat message looks unread)
  const ready = c && ['meta', 'trades', 'chat', ...c.privateColls, ...c.whisperColls].every(k => c.isLoaded(k));
  const list = ready ? Alerts.alertsFor(c, { seen: chatView.seenAt(c) }).filter(a => !(a.kind === 'chat' && popup?.name === 'chat')) : [];
  const show = ready ? Alerts.shown(c, list) : [];
  strip.innerHTML = Alerts.stripHtml(show);
  strip.hidden = !show.length;
  if (!ready) return;
  Alerts.noteActive(c);
  Alerts.notifyNew(c, list).catch(e => console.warn('alerts', e));
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') renderAlerts(); });
window.addEventListener('focus', () => renderAlerts());
// a notification that was clicked (sw.js) opens what it's about
navigator.serviceWorker?.addEventListener('message', e => { if (typeof e.data?.go === 'string' && e.data.go.startsWith('#')) location.hash = e.data.go; });

// ---------------------------------------------------------------- phones: Chat button and Tools menu
// Under 720px the four header buttons give way to a round Chat button above the bottom tabs (with
// the unread count) and a Tools menu in the header for the other pop-ups. Both live outside the
// header, which clips what overflows it on phones. Wider screens keep the header buttons.
function renderChatFab() {
  let fab = document.getElementById('chat-fab');
  if (!fab) {
    fab = document.createElement('button');
    fab.id = 'chat-fab';
    fab.innerHTML = '<span aria-hidden="true">' + uiIcon('chat', 24) + '</span><span class="unread" aria-hidden="true" hidden></span>';
    fab.addEventListener('click', () => openPopup('chat'));
    document.body.append(fab);
  }
  const c = ctx.campaign;
  const n = c && popup?.name !== 'chat' ? chatView.unread(c) : 0;
  fab.hidden = !c || !!popup;
  fab.setAttribute('aria-label', n ? `${POPUPS.chat.about}. ${n} unread` : POPUPS.chat.about);
  fab.title = POPUPS.chat.label;
  const badge = fab.querySelector('.unread');
  badge.hidden = !n;
  badge.textContent = n > 99 ? '99+' : String(n);
}

const toolsOpen = () => !!document.getElementById('tools-menu');
function openTools() {
  closeTools();
  const items = Object.entries(POPUPS).filter(([k, p]) => k !== 'chat' && (!p.needsCampaign || ctx.campaign));
  const menu = document.createElement('div');
  menu.id = 'tools-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', 'Tools');
  menu.innerHTML = items.map(([k, p]) =>
    `<button role="menuitem" data-pop="${k}"><span class="ico" aria-hidden="true">${p.icon}</span><span><b>${esc(p.label)}</b><small>${esc(p.about.replace(/^[^:]*:\s*/, ''))}</small></span></button>`).join('');
  const bar = document.getElementById('bar').getBoundingClientRect();
  menu.style.top = `${Math.max(0, bar.bottom) + 6}px`;
  document.body.append(menu);
  const btns = [...menu.querySelectorAll('button')];
  menu.addEventListener('click', e => {
    const b = e.target.closest('button[data-pop]');
    if (b) { closeTools(); openPopup(b.dataset.pop); }
  });
  menu.addEventListener('keydown', e => {
    const i = btns.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      btns[(i + (e.key === 'ArrowDown' ? 1 : -1) + btns.length) % btns.length].focus();
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      if (e.key === 'Escape') e.preventDefault();
      closeTools(e.key === 'Escape');
    }
  });
  // a tap anywhere else closes it; added on the next turn so the tap that opened it doesn't count
  setTimeout(() => document.addEventListener('pointerdown', outside, true));
  document.querySelector('#top .tools-btn')?.setAttribute('aria-expanded', 'true');
  btns[0]?.focus();
}
function outside(e) {
  if (!e.target.closest('#tools-menu, #top .tools-btn')) closeTools();
}
function closeTools(refocus = false) {
  document.removeEventListener('pointerdown', outside, true);
  if (!toolsOpen()) return;
  document.getElementById('tools-menu').remove();
  const btn = document.querySelector('#top .tools-btn');
  btn?.setAttribute('aria-expanded', 'false');
  if (refocus) btn?.focus();
}
// the round button steps aside while the on-screen keyboard is up, so it never sits on a text box
// (the height is scaled back up, so zooming in with two fingers doesn't count as the keyboard)
window.visualViewport?.addEventListener('resize', () => {
  const v = window.visualViewport;
  document.body.classList.toggle('kbd-up', v.height * v.scale < window.innerHeight * 0.75);
});
// the menu is placed under the header; if the screen turns or resizes, it closes rather than drift
window.addEventListener('resize', () => { if (toolsOpen()) closeTools(); });

function renderNav(active) {
  document.getElementById('nav').innerHTML = Object.entries(VIEWS).filter(([, v]) => !v.hidden).map(([k, v]) => {
    const off = v.needsCampaign && !ctx.campaign;
    return `<a href="#${k}" class="${k === (VIEWS[active]?.navAs || active) ? 'on' : ''} ${off ? 'off' : ''}" ${off ? 'aria-disabled="true" title="Open a campaign first"' : ''}>
      <span class="ico" aria-hidden="true">${v.icon}</span><span>${esc(v.label)}</span></a>`;
  }).join('');
}

start().catch(e => {
  console.error(e);
  document.getElementById('view').innerHTML = `<div class="card neg"><h2>The app couldn't start</h2><p>${esc(e.message || e)}</p></div>`;
});
