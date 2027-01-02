// Offline use (feature 25): keeps a copy of the app's own files and the Firebase scripts, so the
// app opens with no internet connection. The campaign data itself is kept offline by Firestore's
// own cache (backend.js), or lives in this browser in this-browser-only mode.
//
// - The app's stamped files (js/x.js?v=…): the copy first. The fingerprint changes with the file,
//   so a copy is never stale; a new fingerprint is fetched once and replaces the older copies.
// - The app's other files (the page, unstamped files): from the network when it answers, so
//   updates show at once, and from the copy when it doesn't.
// - The Firebase scripts (www.gstatic.com/firebasejs/<version>/): their address names the
//   version, so the copy is used first.
// - The two web fonts (fonts.googleapis.com and fonts.gstatic.com): copy first, so they work
//   offline once loaded. Without them the app uses the system fonts.
// - The map library (unpkg.com/leaflet@<version>/): its address names the version, so the copy
//   is used first.
// - Only opening the app itself (its folder or index.html, with any ?query) is kept as the page.
//   Opening any other page of the site (the test pages, say) goes straight to the network, so it
//   can't replace the app's offline page, and a moment's network trouble can't show the app instead.
// - Nothing else is touched: sign-in and Firestore's own traffic go straight to Google.
const CACHE = 'tasmere-app';
const SHELL = new URL('./', self.registration.scope).href;   // the page itself, whatever its #view
const APP_PAGES = [new URL(SHELL).pathname, new URL('./index.html', SHELL).pathname];

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => c.add(SHELL)).catch(() => {}));
});
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

// An alert's notification (alerts.js), clicked: bring the app to the front at what it's about
// (data.href, an address like #trades), or open it there if it isn't open.
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const href = String(e.notification.data?.href || '');
  const go = href.startsWith('#') ? href : '';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const open = list.find(w => w.url.startsWith(SHELL));
    if (open) { open.postMessage({ go }); return open.focus(); }
    return self.clients.openWindow(SHELL + go);
  }));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (req.mode === 'navigate' && (url.origin !== location.origin || !APP_PAGES.includes(url.pathname))) return;
  if (url.origin === location.origin) e.respondWith(url.searchParams.has('v') ? cacheFirst(req, url) : networkFirst(req));
  else if (url.hostname === 'www.gstatic.com' && url.pathname.startsWith('/firebasejs/')) e.respondWith(cacheFirst(req));
  else if (url.hostname === 'unpkg.com' && url.pathname.startsWith('/leaflet@')) e.respondWith(cacheFirst(req));
  else if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') e.respondWith(cacheFirst(req));
});

async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  const nav = req.mode === 'navigate';
  try {
    const res = await fetch(req);
    if (res.ok && res.type === 'basic') {
      await cache.put(nav ? SHELL : req, res.clone());
    }
    return res;
  } catch (err) {
    const hit = await cache.match(nav ? SHELL : req);
    if (hit) return hit;
    throw err;
  }
}

async function cacheFirst(req, stamped = null) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) {
    await cache.put(req, res.clone());
    // a new fingerprint of an app file: drop the older copies of it (once, on its first fetch)
    if (stamped) for (const k of await cache.keys()) {
      const ku = new URL(k.url);
      if (ku.pathname === stamped.pathname && ku.search !== stamped.search) await cache.delete(k);
    }
  }
  return res;
}
