// A harness for click-through tests of the real app's screens.
//
// It runs the app (../../index.html) in an iframe in this-browser-only mode (?local) with a
// throwaway campaign, lets a test click and type as a player would, and reads back what the app
// saved. When the page is done it puts this browser's saved app data back exactly as it was.
//
//   const app = await startApp({ seed });     // seed: { trainers: [...], pokemon: [...], ... }
//   await app.go('team');
//   await app.click('New trainer');           // a button by its text, or a CSS selector
//   app.fill('input[name=name]', 'Ash');
//   await app.waitFor(() => app.docs('trainers').length === 1);
//   ...
//   await finish();                            // removes the iframe and restores the saved data
//
// Test pages report with `t(name, fn)`, like the other test pages.
import RULES from './rules-fixture.js';

export const CID = 'flows-test';
export const ME = 'you@this-browser';

const saved = Object.fromEntries(Object.keys(localStorage).filter(k => k.startsWith('utt:')).map(k => [k, localStorage.getItem(k)]));
function restore() {
  for (const k of Object.keys(localStorage)) if (k.startsWith('utt:') && !(k in saved)) localStorage.removeItem(k);
  for (const [k, v] of Object.entries(saved)) localStorage.setItem(k, v);
}
const sameAsSaved = () => {
  const now = Object.fromEntries(Object.keys(localStorage).filter(k => k.startsWith('utt:')).map(k => [k, localStorage.getItem(k)]));
  return JSON.stringify(Object.entries(now).sort()) === JSON.stringify(Object.entries(saved).sort());
};

// ------------------------------------------------------------------ reporting
const out = document.getElementById('out');
let pass = 0, fail = 0;
const escHtml = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
export async function t(name, fn) {
  try { await fn(); pass++; out.insertAdjacentHTML('beforeend', `<li class="ok">${escHtml(name)}</li>`); }
  catch (e) { fail++; out.insertAdjacentHTML('beforeend', `<li class="bad">${escHtml(name)}: ${escHtml(e.message)}</li>`); console.error(name, e); }
}
export const eq = (a, b, m = '') => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
export const ok = (v, m = '') => { if (!v) throw new Error(m || 'expected true'); };
export const sleep = ms => new Promise(r => setTimeout(r, ms));

// ------------------------------------------------------------------ the throwaway campaign
const key = coll => `utt:c:${CID}:${coll}`;

// The rules data (dex, moves, items...) lives in IndexedDB in this-browser-only mode (backend.js).
const idb = (mode, fn) => new Promise((resolve, reject) => {
  const r = indexedDB.open('utt', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onerror = () => reject(r.error);
  r.onsuccess = () => {
    const tx = r.result.transaction('kv', mode), req = fn(tx.objectStore('kv'));
    tx.oncomplete = () => { r.result.close(); resolve(req?.result); };
    tx.onerror = () => reject(tx.error);
  };
});
let savedRules;   // what IndexedDB held under this campaign's key before the tests (normally nothing)
async function seedRules(withRules) {
  if (savedRules === undefined) savedRules = (await idb('readonly', st => st.get(key('rules')))) ?? null;
  if (!withRules) return idb('readwrite', st => st.delete(key('rules')));
  const manifest = { id: 'manifest', built: RULES.built, loaded: Date.now(), files: RULES.files, updated: 1 };
  const docs = Object.fromEntries([...RULES.parts.map(p => [p.id, { ...p, updated: 1 }]), ['manifest', manifest]]);
  return idb('readwrite', st => st.put(docs, key('rules')));
}
const restoreRules = () => savedRules === undefined ? null
  : idb('readwrite', st => savedRules === null ? st.delete(key('rules')) : st.put(savedRules, key('rules')));
function seedCampaign(seed = {}, config = {}, setting = 'standard') {
  for (const k of Object.keys(localStorage)) if (k.startsWith(`utt:c:${CID}:`)) localStorage.removeItem(k);
  const campaigns = JSON.parse(localStorage.getItem('utt:campaigns') || '{}');
  campaigns[CID] = { id: CID, name: 'Button tests (removed when the test ends)', region: 'Testland', setting, game: '', rulesBuilt: RULES.built,
    ownerEmail: ME, members: [ME], created: Date.now(), config: { calendar: { start: '2026-12-01', hemisphere: 'southern' }, ...config } };
  localStorage.setItem('utt:campaigns', JSON.stringify(campaigns));
  localStorage.setItem('utt:current', CID);
  const all = { meta: [{ id: 'calendar', current: '2026-12-31' }], ...seed };
  for (const [coll, docs] of Object.entries(all)) {
    localStorage.setItem(key(coll), JSON.stringify(Object.fromEntries(docs.map(d => [d.id, { updated: 1, ...structuredClone(d) }]))));
  }
}

/** A trainer, a Pokemon and some money: enough for most screens. */
export const BASIC = () => ({
  trainers: [{ id: 't1', owner: ME, name: 'Ash', archetypes: ['Aspiring Breeder'], level: 2, stats: { FORT: 'd6', PHY: 'd8', EDU: 'd6', AWR: 'd6', CHA: 'd4' },
    skills: { Athletics: 2 }, health: 13, honour: 1, fame: { league: 12 }, badges: [], ribbons: [], dex: { seen: ['Pikachu'], caught: ['Pikachu'] }, status: [] }],
  pokemon: [{ id: 'p1', owner: ME, trainerId: 't1', place: 'team', order: 0, species: 'Pikachu', nickname: 'Pip', rank: 2, exp: 8, growth: 'Standard',
    types: ['Electric'], base: { hp: 'd6', atk: 'd6', def: 'd4', spa: 'd8', spd: 'd6', spe: 'd10' }, nature: 'Timid', moves: ['Thunder Shock', '', '', ''],
    companion: { kind: 'friendship', points: 3 }, health: 13, status: [], careDays: [], vitamins: [] }],
  ledger: [{ id: 'l1', holder: 't1', item: 'Pokeball', qty: 3, money: 2000, reason: 'starting', by: ME, at: 1 }],
});

// ------------------------------------------------------------------ the app
let frame = null;
export async function startApp({ seed = BASIC(), config = {}, hash = 'team', rules = true, setting = 'standard', player = false } = {}) {
  frame?.remove();
  seedCampaign(seed, config, setting);
  await seedRules(rules);
  frame = document.createElement('iframe');
  frame.title = 'The app, under test';
  frame.style.cssText = 'width:100%;height:560px;border:1px solid #ccc;margin-top:1rem';
  document.body.append(frame);
  await new Promise((resolve, reject) => {
    frame.onload = resolve;
    setTimeout(() => reject(new Error('the app did not load in 15 seconds')), 15000);
    frame.src = `../../index.html?local${player ? '&player' : ''}#${hash}`;   // player: as a player sees it (backend.js)
  });
  const w = frame.contentWindow, doc = frame.contentDocument;
  const errors = [];
  w.addEventListener('error', e => errors.push(e.message || String(e.error)));
  w.addEventListener('unhandledrejection', e => errors.push(`unhandled: ${e.reason?.message || e.reason}`));
  const realError = w.console.error.bind(w.console);
  w.console.error = (...a) => { errors.push(a.map(x => x?.message || String(x)).join(' ')); realError(...a); };
  // the app's confirm boxes are its own dialogs; window.confirm/prompt answer yes unless a test says otherwise
  w.confirm = () => app.answer ?? true;
  w.prompt = (q, d) => app.promptAnswer ?? d ?? '';

  const app = {
    w, doc, errors, answer: undefined, promptAnswer: undefined,
    $: sel => doc.querySelector(sel),
    $$: sel => [...doc.querySelectorAll(sel)],
    /** Everything the app saved in a collection, as a list. */
    docs: coll => Object.values(JSON.parse(localStorage.getItem(key(coll)) || '{}')),
    get: (coll, id) => JSON.parse(localStorage.getItem(key(coll)) || '{}')[id],
    text: () => doc.body.innerText,
    async waitFor(cond, { timeout = 4000, what = '' } = {}) {
      const end = Date.now() + timeout;
      for (;;) {
        let v;
        try { v = typeof cond === 'string' ? doc.body.innerText.includes(cond) : cond(); } catch { v = false; }
        if (v) return v;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what || (typeof cond === 'string' ? `"${cond}"` : cond.toString().slice(0, 120))}`);
        await sleep(50);
      }
    },
    /** An element by CSS selector, or a button/link by its text (exact, then starting with it). */
    find(target, within = doc) {
      if (typeof target !== 'string') return target;
      try { const el = within.querySelector(target); if (el) return el; } catch { /* not a selector */ }
      const clickable = [...within.querySelectorAll('button, a, [role=button], [role=tab], [role=radio], label, summary')]
        .filter(el => el.offsetParent !== null || el.closest('.modal-wrap'));
      const norm = s => s.replace(/\s+/g, ' ').trim();
      return clickable.find(el => norm(el.textContent) === target) || clickable.find(el => norm(el.textContent).startsWith(target))
        || clickable.find(el => el.getAttribute('aria-label') === target || el.title === target) || null;
    },
    async click(target, { within } = {}) {
      const el = await app.waitFor(() => app.find(target, within ? app.find(within) : doc), { what: `something to click: ${target}` });
      if (el.disabled) throw new Error(`"${target}" is disabled`);
      el.click();
      await sleep(80);
      return el;
    },
    /** Sets a field's value as typing would, firing input and change. */
    fill(target, value, { within } = {}) {
      const el = app.find(target, within ? app.find(within) : doc);
      if (!el) throw new Error(`no field ${target}`);
      if (el.type === 'checkbox' || el.type === 'radio') el.checked = !!value;
      else el.value = value;
      el.dispatchEvent(new w.Event('input', { bubbles: true }));
      el.dispatchEvent(new w.Event('change', { bubbles: true }));
      return el;
    },
    async submit(formTarget = '.modal-wrap form') {
      const f = await app.waitFor(() => app.find(formTarget), { what: `a form: ${formTarget}` });
      f.requestSubmit();
      await sleep(150);
    },
    async go(hash) {
      w.location.hash = hash;
      await app.waitFor(() => doc.querySelector('#view')?.dataset.view && doc.querySelector('#view .view-root')?.childElementCount, { what: `#${hash} to open` });
      await sleep(150);
    },
    dialog: () => [...doc.querySelectorAll('.modal-wrap')].pop() || null,
    /** Closes every pop-up with its own × (so the app knows), and removes any without one. */
    closeDialogs: () => [...doc.querySelectorAll('.modal-wrap')].reverse().forEach(m => { const x = m.querySelector('.close'); if (x) x.click(); else m.remove(); }),
    /** Fails if the app logged an error or a screen broke since the last call. */
    noErrors() {
      const broken = /This screen couldn't be shown/.test(doc.body.innerText);
      const list = errors.splice(0);
      if (broken) throw new Error('the screen broke');
      if (list.length) throw new Error(`the app logged: ${list.join(' | ')}`);
    },
    toast: () => doc.querySelector('.toast')?.textContent || '',
  };
  await app.waitFor(() => doc.querySelector('#view .view-root')?.childElementCount, { what: 'the app to start' });
  return app;
}

export async function finish() {
  frame?.remove();
  frame = null;
  restore();
  await restoreRules();
  await t("this browser's saved app data is back as it was", () => ok(sameAsSaved(), 'it changed'));
  document.getElementById('sum').textContent = `${pass} passed, ${fail} failed`;
}
