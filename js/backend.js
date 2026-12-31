// Storage back ends. Both give the same interface, so the rest of the app doesn't care which runs:
//
//   me                                   { email, name }
//   watchCampaigns(cb) -> unsubscribe    cb(list of campaign records the user can open)
//   createCampaign(meta) -> id
//   updateCampaign(id, patch)
//   deleteCampaign(id, collections)      deletes the record and every document in those collections
//   fetchAll(cid, coll)                  -> Map: every document, once (no listener)
//   watch(cid, coll, cb) -> unsubscribe  cb(Map id -> value)
//   watchLatest(cid, coll, n, cb)        the same, for only the n newest documents (by `updated`)
//   fetchOlder(cid, coll, before, n, after) -> Map: the n newest documents saved before `before`
//                                        (ms), and not before `after` if given
//   set(cid, coll, id, value)
//   setMany(cid, coll, values)           values each carry their own id; written together
//   remove(cid, coll, id)
//   removeMany(cid, coll, ids)           deletes them together (in batches)
//   joinCampaign(cid, code)              adds the signed-in person to a campaign by its invite code
//   leaveCampaign(cid)                   takes the signed-in person (not the owner) out of a campaign
//   status                               'local' | 'synced' | 'offline'
//   waiting                              changes saved on this device and not yet sent (Firebase only)
//   signOut()                            (Firebase only)
//
// Offline (feature 25): Firestore keeps the campaigns in this browser (persistentLocalCache) and
// queues changes made offline, sending them when the connection returns. A Firestore write only
// resolves once the server has it, so set/setMany/remove resolve as soon as the change is saved
// here when there's no connection (or the server is slow), and a later failure is reported with
// a 'utt-write-failed' event. 'utt-status' fires when the status or the waiting count changes.
//
// A campaign record holds: id, name, region, setting, game, ownerEmail, members (lower-case emails,
// owner included), formerMembers (people removed since, so deleting the campaign can find their
// private collections), archived, created. Inside a campaign every document is stored as one JSON
// string (Firestore can't hold arrays of arrays), with `by` and `updated` beside it.
import { FIREBASE_CONFIG, GOOGLE_CLIENT_ID, SPRITE_BUCKET } from './firebase-config.js';

// On this computer (localhost) the app runs in this-browser-only mode unless the address has ?live,
// even when Firebase is set up. A copy opened here to try out a change (by a person or by Claude's
// own browser, which stays signed in) used to read the live campaign each time, and on 30 Dec 2026
// that used up the day's free reads. ?local still works, and ?live uses the real campaigns.
// None of this applies to the hosted app.
export const onThisComputer = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
const params = new URLSearchParams(location.search);
const forceLocal = onThisComputer && !params.has('live');
export const firebaseEnabled = !!FIREBASE_CONFIG.apiKey && !forceLocal;
// ?player also shows every campaign as a player sees it: someone else is the GM. It only changes
// what's read; nothing saved changes (testing the player view without a second account).
const asPlayer = forceLocal && params.has('player');
const GM_STAND_IN = 'gm@this-browser';

// Sprites (sprites.js) come from the private bucket when one is set and Firebase is on. Reading
// one needs a signed-in player, so spriteBlob() waits until sign-in has finished. Firebase's
// Storage script is only loaded when the first sprite is asked for.
export const spritesFromBucket = firebaseEnabled && !!SPRITE_BUCKET;
let signedInApp;
const appSignedIn = new Promise(resolve => (signedInApp = resolve));
// The player pass: storage.rules only let someone read a sprite if players/<their email> names a
// campaign they're a member of. The app writes it after sign-in (watchCampaigns, below), and
// sprite requests wait for that, or for 8 seconds at most.
let passWritten;
const passReady = new Promise(resolve => (passWritten = resolve));
let storage;
async function bucket() {
  await Promise.race([passReady, new Promise(resolve => setTimeout(resolve, 8000))]);
  storage ||= appSignedIn.then(async app => {
    const St = await import(CDN + 'firebase-storage.js');
    return { St, bucket: St.getStorage(app, `gs://${SPRITE_BUCKET}`) };
  });
  return storage;
}
/** The sprite file at `path` in the sprite bucket (such as 'sprites/0ab86ddd.webp'), as a Blob. */
export async function spriteBlob(path) {
  const { St, bucket: b } = await bucket();
  // getBlob sends the player's sign-in with every request, so storage.rules apply. (getDownloadURL
  // would give a link with its own key that works for anyone, signed in or not.)
  return St.getBlob(St.ref(b, path));
}
// Uploads (a trainer's sprite): into the same bucket, where storage.rules let a campaign's members
// read them and only the trainer's player or the campaign owner write them.
export const uploadsOn = spritesFromBucket;
/** Puts a WebP image at `path` in the bucket. */
export async function uploadFile(path, blob) {
  const { St, bucket: b } = await bucket();
  await St.uploadBytes(St.ref(b, path), blob, { contentType: 'image/webp', cacheControl: 'private, max-age=31536000' });
}
/** Deletes the file at `path` in the bucket; one already gone is fine. */
export async function deleteFile(path) {
  const { St, bucket: b } = await bucket();
  try { await St.deleteObject(St.ref(b, path)); } catch (err) { if (err?.code !== 'storage/object-not-found') throw err; }
}

export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
// the n documents with the latest `updated`
// (a roll saved before rolls were capped may have only `at`)
const when = v => v?.updated || v?.at || 0;
const newest = (map, n) => new Map([...map].sort((a, b) => when(b[1]) - when(a[1])).slice(0, n));

// ---------------------------------------------------------------- incoming documents
// Every document but the owner-only rules data arrives through tidy(). Fields that should only hold a number, a die or a
// fixed choice lose any character that could start HTML. The Firestore rules can't look inside
// the stored JSON, so a player could otherwise put markup in, say, their trainer's Health.
// (The views escape these fields too: this is the second line of defence.)
const PLAIN_KEYS = new Set(['health', 'maxHealth', 'rank', 'level', 'exp', 'qty', 'money', 'price', 'cost', 'points',
  'round', 'total', 'score', 'honour', 'kind', 'tier', 'sides', 'die', 'n', 'order', 'at', 'updated', 'init', 'tie',
  'FORT', 'PHY', 'EDU', 'AWR', 'CHA', 'hp', 'atk', 'def', 'spa', 'spd', 'spe']);
const UNSAFE = /[<>"'&`]/g;
// a trainer's stats hold a die (d4…d12) or nothing
const STAT_KEYS = new Set(['FORT', 'PHY', 'EDU', 'AWR', 'CHA']);
export function tidy(v, key = '') {
  if (typeof v === 'string' && STAT_KEYS.has(key)) return /^d\d{1,2}$/i.test(v) ? v : '';
  if (typeof v === 'string') return PLAIN_KEYS.has(key) ? v.replace(UNSAFE, '') : v;
  if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) v[i] = tidy(v[i], key); return v; }
  if (v && typeof v === 'object') { for (const k of Object.keys(v)) v[k] = tidy(v[k], k); return v; }
  return v;
}
// Character sheets: the screens expect these fields to be lists or records, and one sheet with
// something else in them (damaged, or saved by hand) would stop the whole Team screen.
const SHEET_LISTS = ['moves', 'types', 'status', 'vitamins', 'badges', 'ribbons', 'stickers', 'specs', 'archetypes', 'typeSpecs'];
const SHEET_RECORDS = ['stats', 'skills', 'fame', 'dex', 'companion', 'base'];
const SHEETS = new Set(['trainers', 'pokemon', 'eggs']);
// An Egg's `status` is a word ('egg', 'hatched', 'sold'), not a list of conditions.
const NOT_LISTS = { eggs: new Set(['status']) };
function shapeSheet(v, coll) {
  for (const k of SHEET_LISTS) if (k in v && !Array.isArray(v[k]) && !NOT_LISTS[coll]?.has(k)) v[k] = [];
  if (coll === 'eggs' && 'status' in v && typeof v.status !== 'string') v.status = 'egg';
  for (const k of SHEET_RECORDS) if (k in v && (!v[k] || typeof v[k] !== 'object' || Array.isArray(v[k]))) v[k] = {};
  for (const k of ['name', 'nickname', 'species']) if (k in v && typeof v[k] !== 'string') v[k] = v[k] == null ? '' : String(v[k]);
  return v;
}
export const tidyDoc = (coll, v) => (v && typeof v === 'object' && SHEETS.has(coll) ? shapeSheet(tidy(v), coll) : tidy(v));
// Append-only collections, where `by` is who sent the entry (and the rules check it)
const SENT = new Set(['chat', 'rolls', 'history', 'gm_history', 'ledger', 'reactions', 'seen', 'handouts']);

// ---------------------------------------------------------------- this browser only
// Most collections live in localStorage. localStorage holds only about 5 MB per site, so the
// big ones (the rules data, about 2 MB a campaign) live in IndexedDB instead.
const BIG = new Set(['rules']);
const idb = (() => {
  let dbp;
  const db = () => (dbp ||= new Promise((resolve, reject) => {
    const r = indexedDB.open('utt', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  }));
  const run = (mode, fn) => db().then(d => new Promise((resolve, reject) => {
    const tx = d.transaction('kv', mode);
    const req = fn(tx.objectStore('kv'));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
  }));
  return {
    get: k => run('readonly', st => st.get(k)),
    put: (k, v) => run('readwrite', st => st.put(v, k)),
    del: k => run('readwrite', st => st.delete(k)),
  };
})();

function localBackend() {
  const KEY = 'utt:campaigns';
  const ckey = (cid, coll) => `utt:c:${cid}:${coll}`;
  const read = k => { try { return JSON.parse(localStorage.getItem(k) || '{}'); } catch { return {}; } };
  const write = (k, v) => localStorage.setItem(k, JSON.stringify(v));
  const listeners = new Map(); // key -> Set(cb)
  const emit = k => (listeners.get(k) || []).forEach(cb => cb());
  const on = (k, cb) => {
    if (!listeners.has(k)) listeners.set(k, new Set());
    listeners.get(k).add(cb);
    return () => listeners.get(k).delete(cb);
  };
  // other tabs of the same browser
  window.addEventListener('storage', e => { if (e.key) emit(e.key); });

  const me = { email: 'you@this-browser', name: 'You' };
  return {
    kind: 'local', status: 'local', me,
    watchCampaigns(cb) {
      const fire = () => cb(Object.values(read(KEY)).map(c => asPlayer && c.ownerEmail === me.email
        ? { ...c, ownerEmail: GM_STAND_IN, members: [...new Set([GM_STAND_IN, ...(c.members || [])])] } : c));
      fire();
      return on(KEY, fire);
    },
    async createCampaign(meta) {
      const all = read(KEY); const id = newId();
      all[id] = { ...clone(meta), id, created: Date.now() };
      write(KEY, all); emit(KEY); return id;
    },
    async updateCampaign(id, patch) {
      const all = read(KEY); if (!all[id]) return;
      all[id] = { ...all[id], ...clone(patch) }; write(KEY, all); emit(KEY);
    },
    async deleteCampaign(id, collections) {
      for (const c of collections) {
        if (BIG.has(c)) await idb.del(ckey(id, c)); else localStorage.removeItem(ckey(id, c));
        emit(ckey(id, c));
      }
      const all = read(KEY); delete all[id]; write(KEY, all); emit(KEY);
    },
    watch(cid, coll, cb) {
      const k = ckey(cid, coll);
      const fire = BIG.has(coll)
        ? () => idb.get(k).then(v => cb(new Map(Object.entries(v || {}))))   // only `rules`, which is owner-only
        : () => cb(new Map(Object.entries(read(k)).map(([id, d]) => [id, tidyDoc(coll, d)])));
      fire();
      return on(k, fire);
    },
    watchLatest(cid, coll, n, cb) {
      return this.watch(cid, coll, map => cb(newest(map, n)));
    },
    async fetchAll(cid, coll) {
      const k = ckey(cid, coll);
      const all = BIG.has(coll) ? (await idb.get(k)) || {} : read(k);
      return new Map(Object.entries(all).map(([id, d]) => [id, tidyDoc(coll, d)]));
    },
    async fetchOlder(cid, coll, before, n, after = 0) {
      const all = Object.entries(read(ckey(cid, coll))).filter(([, v]) => when(v) < before && when(v) >= after).map(([id, d]) => [id, tidyDoc(coll, d)]);
      return newest(new Map(all), n);
    },
    async set(cid, coll, id, value) { return this.setMany(cid, coll, [{ ...value, id }]); },
    async setMany(cid, coll, values) {
      const k = ckey(cid, coll);
      const all = BIG.has(coll) ? (await idb.get(k)) || {} : read(k);
      for (const v of values) all[v.id] = { ...clone(v), updated: v.updated || Date.now() };   // sorted on, as in Firestore
      if (BIG.has(coll)) await idb.put(k, all); else write(k, all);
      emit(k);
    },
    async remove(cid, coll, id) {
      const k = ckey(cid, coll);
      const all = BIG.has(coll) ? (await idb.get(k)) || {} : read(k);
      delete all[id];
      if (BIG.has(coll)) await idb.put(k, all); else write(k, all);
      emit(k);
    },
    async removeMany(cid, coll, ids) {
      const k = ckey(cid, coll);
      const all = BIG.has(coll) ? (await idb.get(k)) || {} : read(k);
      for (const id of ids) delete all[id];
      if (BIG.has(coll)) await idb.put(k, all); else write(k, all);
      emit(k);
    },
    async joinCampaign() {
      throw new Error('Invite links work once Firebase is set up. In this-browser-only mode there is no one else to join.');
    },
  };
}

// ---------------------------------------------------------------- Firebase (Spark plan)
const V = '10.14.1';
const CDN = `https://www.gstatic.com/firebasejs/${V}/`;

function gate(message, { button = true, error = false } = {}) {
  let el = document.getElementById('signin-gate');
  if (!el) {
    el = document.createElement('div'); el.id = 'signin-gate'; el.className = 'signin-gate';
    el.innerHTML = `<div class="signin-box"><h1>Tasmere Companion</h1>
      <p class="signin-msg"></p><button class="primary signin-btn">Sign in with Google</button></div>`;
    document.body.append(el);
  }
  el.querySelector('.signin-msg').textContent = message;
  el.querySelector('.signin-msg').classList.toggle('neg', error);
  el.querySelector('.signin-btn').hidden = !button;
  el.hidden = false;
  return el;
}

// Google's own sign-in button (Google Identity Services). Its window talks straight back to this
// page, so it works on any host listed in the client ID's Authorized JavaScript origins. The Google
// token it returns signs in to Firebase with signInWithCredential: no firebaseapp.com hand-over.
function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) { resolve(); return; }
    const sc = Object.assign(document.createElement('script'), { src, async: true });
    sc.onload = resolve; sc.onerror = () => reject(new Error(`Couldn't load ${src}`));
    document.head.append(sc);
  });
}

async function googleButton(el, Au, auth, signinError) {
  const old = el.querySelector('.signin-btn');
  old.hidden = true;
  let slot = el.querySelector('.gsi-slot');
  if (!slot) { slot = Object.assign(document.createElement('div'), { className: 'gsi-slot' }); old.after(slot); }
  try {
    await loadScript('https://accounts.google.com/gsi/client');
  } catch (e) {
    console.error(e);
    gate("Couldn't load Google's sign-in button from accounts.google.com. Check the internet connection, or allow that site in your ad blocker, then reload.", { button: false, error: true });
    return;
  }
  google.accounts.id.initialize({
    client_id: GOOGLE_CLIENT_ID,
    auto_select: false,
    cancel_on_tap_outside: true,
    callback: async resp => {
      gate('Signing in…', { button: false });
      slot.hidden = true;
      try { await Au.signInWithCredential(auth, Au.GoogleAuthProvider.credential(resp.credential)); }
      catch (e) { console.error(e); gate(signinError(e), { button: false, error: true }); slot.hidden = false; }
    },
  });
  slot.hidden = false;
  slot.innerHTML = '';
  google.accounts.id.renderButton(slot, { type: 'standard', theme: 'filled_blue', size: 'large', text: 'signin_with', shape: 'pill' });
}

async function firebaseBackend() {
  gate('Connecting…', { button: false });
  // never sit on "Connecting…" without saying why
  const slow = setTimeout(() => gate("Still connecting. Firebase hasn't answered yet. Check the internet connection. If you use an ad blocker or tracking protection, allow this site and firebaseapp.com, then reload the page.", { button: false, error: true }), 12000);
  let A, Au, Fs;
  try {
    [A, Au, Fs] = await Promise.all([
      import(CDN + 'firebase-app.js'), import(CDN + 'firebase-auth.js'), import(CDN + 'firebase-firestore.js'),
    ]);
  } catch (e) {
    clearTimeout(slow);
    console.error(e);
    gate("Couldn't load Firebase from www.gstatic.com. Check the internet connection, or allow that site in your ad blocker, then reload the page.", { button: false, error: true });
    throw e;
  }
  const app = A.initializeApp(FIREBASE_CONFIG);
  const auth = Au.getAuth(app);
  await Au.setPersistence(auth, Au.browserLocalPersistence).catch(() => {});

  // Sign-in uses a pop-up window only. The full-page redirect doesn't work when the app is hosted
  // somewhere other than the Firebase authDomain (such as GitHub Pages): browsers that block
  // cross-site storage lose the result on the way back. Every problem is shown on the sign-in screen.
  const SIGNIN_ERRORS = {
    'auth/popup-blocked': 'Your browser blocked the sign-in window. Allow pop-ups for this site (look for a notice in the address bar), then press the button again.',
    'auth/popup-closed-by-user': 'The sign-in window closed before sign-in finished. Press the button to try again.',
    'auth/cancelled-popup-request': 'The sign-in window closed before sign-in finished. Press the button to try again.',
    'auth/unauthorized-domain': `This address (${location.hostname}) isn't allowed to sign in yet. In the Firebase console, add it under Authentication → Settings → Authorized domains.`,
    'auth/network-request-failed': "Couldn't reach Google. Check the internet connection and try again.",
    'auth/operation-not-allowed': 'Google sign-in is turned off for this Firebase project. Turn it on under Authentication → Sign-in method.',
    'auth/internal-error': 'Sign-in hit a problem inside Firebase. Try again; if it keeps happening, try another browser.',
    'auth/invalid-credential': "Firebase didn't accept the Google sign-in. Check that GOOGLE_CLIENT_ID in js/firebase-config.js is this Firebase project's Web client ID.",
    'auth/invalid-idp-response': "Firebase didn't accept the Google sign-in. Check that GOOGLE_CLIENT_ID in js/firebase-config.js is this Firebase project's Web client ID.",
  };
  const signinError = e => SIGNIN_ERRORS[e?.code] || `Sign-in failed: ${e?.message || e}${e?.code ? ` (${e.code})` : ''}`;
  // No getRedirectResult(): the app doesn't use redirect sign-in, and in browsers that block
  // cross-site storage, finishing an old redirect can wait forever.

  const user = await new Promise(resolve => {
    Au.onAuthStateChanged(auth, u => {
      clearTimeout(slow);
      if (u) { resolve(u); return; }
      const el = gate('Sign in with your Google account to open your campaigns.');
      if (GOOGLE_CLIENT_ID) { googleButton(el, Au, auth, signinError); return; }
      el.querySelector('.signin-btn').onclick = async () => {
        const btn = el.querySelector('.signin-btn');
        btn.disabled = true;
        gate('Finish signing in in the Google window. If no window appeared, your browser may have blocked it.');
        const provider = new Au.GoogleAuthProvider();
        provider.setCustomParameters({ prompt: 'select_account' });
        try { await Au.signInWithPopup(auth, provider); }
        catch (e) { console.error(e); gate(signinError(e), { error: true }); }
        finally { btn.disabled = false; }
      };
    });
  });
  document.getElementById('signin-gate').hidden = true;
  signedInApp(app);

  let fs;
  try { fs = Fs.initializeFirestore(app, { localCache: Fs.persistentLocalCache({ tabManager: Fs.persistentMultipleTabManager() }) }); }
  catch { fs = Fs.getFirestore(app); }

  // A rough count of reads this page has cost (Spark allows 50,000 a day): documents the server
  // sent, by collection. Type uttReads() in the browser console to see it.
  const reads = {};
  const count = (coll, snap, changes) => {
    if (snap.metadata.fromCache) return;
    const n = changes ? snap.docChanges().length : snap.size;
    if (n) reads[coll] = (reads[coll] || 0) + n;
  };
  window.uttReads = () => {
    const total = Object.values(reads).reduce((a, b) => a + b, 0);
    console.table(Object.fromEntries(Object.entries(reads).sort((a, b) => b[1] - a[1])));
    return `about ${total} reads since this page opened`;
  };

  // A listener's snapshot handler that unpacks only the documents that changed (the rest are kept
  // from the last snapshot), then hands the whole collection on as a new Map.
  function changesInto(coll, cb) {
    const docs = new Map();
    return snap => {
      count(coll, snap, true);
      for (const ch of snap.docChanges()) {
        const v = ch.type === 'removed' ? null : unpack(ch.doc, coll);
        if (v) docs.set(ch.doc.id, v); else docs.delete(ch.doc.id);
      }
      cb(new Map(docs));
    };
  }

  const email = user.email.toLowerCase();
  const me = { email, name: user.displayName || email };
  // `owner` is copied out of the JSON so the Firestore rules can check who may change a sheet
  const pack = (v) => ({ json: JSON.stringify(v), updated: Date.now(), by: email, ...(typeof v?.owner === 'string' ? { owner: v.owner.toLowerCase() } : {}) });
  // The Firestore rules check the fields beside the JSON (`owner`, `by`) and the document's own id,
  // not what's inside the JSON, so those win over any copy inside it. Otherwise a player could save
  // a chat message whose JSON says another player sent it, or a sheet whose JSON names another owner.
  const unpack = (d, coll) => {
    const x = d.data();
    let v;
    try { v = typeof x?.json === 'string' ? JSON.parse(x.json) : { ...x }; } catch { return null; }
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    v.id = d.id;
    if (typeof x.updated === 'number') v.updated = x.updated;   // the saved time, which the capped queries sort on
    if (typeof x.owner === 'string') v.owner = x.owner; else delete v.owner;
    if ((SENT.has(coll) || v._chat || v._handout) && typeof x.by === 'string') {
      v.by = x.by;
      // the display name can't be checked, so show who it really is
      v.byName = x.by.split('@')[0];
    }
    return coll === 'rules' ? v : tidyDoc(coll, v);   // rules: owner-only, and large
  };
  const cdoc = id => Fs.doc(fs, 'campaigns', id);
  const ccol = (cid, coll) => Fs.collection(fs, 'campaigns', cid, coll);

  // writes the server hasn't confirmed yet (see the top of this file)
  const inFlight = new Set();
  const notify = () => window.dispatchEvent(new CustomEvent('utt-status'));
  const setStatus = s => { if (backend.status !== s) { backend.status = s; notify(); } };
  window.addEventListener('online', () => setStatus('synced'));
  window.addEventListener('offline', () => setStatus('offline'));
  function settle(p, what) {
    let handedBack = false;
    const token = {};
    inFlight.add(token); backend.waiting = inFlight.size; notify();
    const done = p.then(() => true, err => {
      console.error(what, err);
      if (handedBack) window.dispatchEvent(new CustomEvent('utt-write-failed', { detail: { what, error: err } }));
      else throw err;
    }).finally(() => { inFlight.delete(token); backend.waiting = inFlight.size; notify(); });
    const wait = new Promise(resolve => setTimeout(resolve, navigator.onLine ? 4000 : 0));
    return Promise.race([done, wait.then(() => { handedBack = true; })]);
  }

  const backend = {
    kind: 'firebase', status: navigator.onLine ? 'synced' : 'offline', waiting: 0, me,
    signOut: async () => { try { window.google?.accounts.id.disableAutoSelect(); } catch {} await Au.signOut(auth); location.reload(); },
    watchCampaigns(cb) {
      const q = Fs.query(Fs.collection(fs, 'campaigns'), Fs.where('members', 'array-contains', email));
      let passSent = false;
      return Fs.onSnapshot(q, { includeMetadataChanges: true }, snap => {
        setStatus(snap.metadata.fromCache || !navigator.onLine ? 'offline' : 'synced');
        count('campaigns', snap, true);
        cb(snap.docs.map(d => ({ ...d.data(), id: d.id })));
        // once the server has answered: the player pass for the sprites (see spriteBlob), naming
        // any campaign this person is in. It's written again each visit, so it follows them if
        // they leave that campaign; someone in no campaign gets none, and sees initials instead.
        if (passSent || snap.metadata.fromCache) return;
        passSent = true;
        if (!snap.docs.length) { passWritten(); return; }
        Fs.setDoc(Fs.doc(fs, 'players', email), { cid: snap.docs[0].id, at: Date.now() })
          .catch(err => console.warn('player pass', err?.code || err))
          .finally(passWritten);
      }, err => { console.error(err); cb([]); passWritten(); });
    },
    async createCampaign(meta) {
      const ref = Fs.doc(Fs.collection(fs, 'campaigns'));
      try {
        await Fs.setDoc(ref, { ...clone(meta), created: Date.now() });
      } catch (e) {
        // firestore.rules: only people on the campaign makers list can make one
        if (e?.code === 'permission-denied') {
          throw new Error(`${email} isn't on this app's list of campaign makers yet. Ask the person who runs the app to add it, then try again. (You can still join campaigns by invite link.)`);
        }
        throw e;
      }
      return ref.id;
    },
    updateCampaign: (id, patch) => Fs.updateDoc(cdoc(id), clone(patch)),
    async deleteCampaign(id, collections) {
      for (const c of collections) {
        const snap = await Fs.getDocs(ccol(id, c));
        for (let i = 0; i < snap.docs.length; i += 400) {
          const b = Fs.writeBatch(fs);
          snap.docs.slice(i, i + 400).forEach(d => b.delete(d.ref));
          await b.commit();
        }
      }
      await Fs.deleteDoc(cdoc(id));
    },
    watch(cid, coll, cb) {
      return Fs.onSnapshot(ccol(cid, coll), changesInto(coll, cb), err => { console.warn(coll, err.code); cb(new Map()); });
    },
    // `updated` is saved beside the JSON (pack), so Firestore can sort on it. A long chat costs
    // one read per document loaded, so only the newest are watched (Spark's daily read limit).
    watchLatest(cid, coll, n, cb) {
      const q = Fs.query(ccol(cid, coll), Fs.orderBy('updated', 'desc'), Fs.limit(n));
      return Fs.onSnapshot(q, changesInto(coll, cb), err => { console.warn(coll, err.code); cb(new Map()); });
    },
    async fetchAll(cid, coll) {
      const snap = await Fs.getDocs(ccol(cid, coll));
      count(coll, snap);
      return new Map(snap.docs.map(d => [d.id, unpack(d, coll)]).filter(([, v]) => v));
    },
    async fetchOlder(cid, coll, before, n, after = 0) {
      const range = after > 0 ? [Fs.where('updated', '>=', after)] : [];
      const q = Fs.query(ccol(cid, coll), ...range, Fs.where('updated', '<', before), Fs.orderBy('updated', 'desc'), Fs.limit(n));
      const snap = await Fs.getDocs(q);
      count(coll, snap);
      return new Map(snap.docs.map(d => [d.id, unpack(d, coll)]).filter(([, v]) => v));
    },
    set: (cid, coll, id, value) => settle(Fs.setDoc(Fs.doc(fs, 'campaigns', cid, coll, id), pack(value)), `${coll}/${id}`),
    async setMany(cid, coll, values) {
      for (let i = 0; i < values.length; i += 400) {
        const b = Fs.writeBatch(fs);
        values.slice(i, i + 400).forEach(v => b.set(Fs.doc(fs, 'campaigns', cid, coll, v.id), pack(v)));
        await settle(b.commit(), coll);
      }
    },
    // The rules let anyone signed in add themselves (and only themselves) to `members`, if the
    // code they send matches the campaign's invite code. They can't read the campaign first.
    joinCampaign: (cid, code) => Fs.updateDoc(cdoc(cid), { members: Fs.arrayUnion(email), joinCode: code }),
    // formerMembers: so deleting the campaign later also deletes this person's private notes and whispers (private_ and whispers_)
    leaveCampaign: cid => Fs.updateDoc(cdoc(cid), { members: Fs.arrayRemove(email), formerMembers: Fs.arrayUnion(email) }),
    remove: (cid, coll, id) => settle(Fs.deleteDoc(Fs.doc(fs, 'campaigns', cid, coll, id)), `${coll}/${id}`),
    async removeMany(cid, coll, ids) {
      for (let i = 0; i < ids.length; i += 400) {
        const b = Fs.writeBatch(fs);
        ids.slice(i, i + 400).forEach(id => b.delete(Fs.doc(fs, 'campaigns', cid, coll, id)));
        await settle(b.commit(), coll);
      }
    },
  };
  return backend;
}

export async function connect() {
  if (!firebaseEnabled) return localBackend();
  return firebaseBackend();
}
