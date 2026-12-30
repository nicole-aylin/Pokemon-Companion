// Sprites for the custom species (tools/build_sprites.py makes them from the art in Art/Pokemon/).
//
// avatar() is the small square shown beside a Pokemon: its sprite when the species has one, else
// the usual initial on the type colour. Official species never have a sprite, so they always get
// the initial, and so does any custom species with no art yet.
//
// Where the images come from:
// - With SPRITE_BUCKET set (firebase-config.js) and Firebase on: the private Storage bucket, as
//   sprites/<file>.webp, read with the player's sign-in (backend.js spriteBlob). Each image is kept
//   in this browser's Cache Storage ('tasmere-sprites') under its fingerprint, so it's downloaded
//   once per device and works offline after that. A new fingerprint (the art changed) replaces it.
// - Otherwise: assets/sprites/ beside the app. That folder is on the GM's PC only (.gitignore), so
//   on the published site without a bucket every Pokemon shows its initial.
import { SPRITES } from './sprite-index.js';
import { spritesFromBucket, spriteBlob } from './backend.js';
import { esc } from './ui.js';

/** Name with case, spaces and punctuation ignored. build_sprites.py uses the same rule. */
const key = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** FNV-1a (32-bit) of the key, as 8 hex digits, the sprite's file name. Same as build_sprites.py. */
function code(name) {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(key(name))) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

/**
 * The sprite file for a species ('0ab86ddd' or '0ab86ddd-f'), or '' if it has none. A species can
 * have male and female sprites (<code>-m, <code>-f): a Pokemon gets the one for its gender, then
 * the one for any gender, then the male one (for a Pokemon whose gender isn't set yet), then the
 * female one.
 */
function spriteFile(species, gender) {
  if (!species) return '';
  const c = code(species), g = gender === 'Female' ? 'f' : gender === 'Male' ? 'm' : '';
  return [g && `${c}-${g}`, c, `${c}-m`, `${c}-f`].find(k => k && SPRITES[k]) || '';
}

/**
 * The avatar square: <span class="mono {cls}">, holding the sprite or the initial.
 * gender ('Male', 'Female' or '') picks a species' male or female sprite. bg is the background
 * behind the initial (the type colour). A sprite has a plain light or dark square instead (app.css),
 * and one that fails to load shows the initial on bg.
 */
export function avatar({ species, gender, label, bg, cls = '' }) {
  const initial = esc(String(label || species || '?').charAt(0) || '?');
  const f = spriteFile(species, gender);
  const style = `background:${bg}`;
  if (!f) return `<span class="mono ${cls}" style="${style}">${initial}</span>`;
  const box = `<span class="mono has-sprite ${cls}" data-bg="${esc(bg)}" data-initial="${initial}">`;
  if (!spritesFromBucket) {
    return `${box}<img src="assets/sprites/${f}.webp?v=${esc(SPRITES[f])}" alt="" loading="lazy" decoding="async"></span>`;
  }
  // No src yet: the watcher below fills it in once the image is loaded from the bucket.
  return `${box}<img data-sprite="${f}" alt="" decoding="async"></span>`;
}

// A sprite that can't load (offline before it was ever seen, deleted, or not signed in) falls back
// to the initial.
function toInitial(img) {
  const box = img?.parentNode;
  if (!box?.classList?.contains('has-sprite')) return;
  box.classList.remove('has-sprite');
  box.style.background = box.dataset.bg || '';
  img.replaceWith(box.dataset.initial || '?');
}

// Image errors don't bubble, so this listens in the capture phase.
document.addEventListener('error', e => {
  if (e.target?.tagName === 'IMG') toInitial(e.target);
}, true);

// ---------------------------------------------------------------- from the bucket
const CACHE = 'tasmere-sprites';
const loaded = new Map();   // file -> Promise of an object URL, for this page's lifetime

/** The address a sprite is kept under in Cache Storage. Only a key: nothing is ever fetched from it. */
const cacheKey = f => new URL(`sprite-cache/${f}.webp?v=${SPRITES[f]}`, location.href).href;

async function fromCache(f) {
  if (!('caches' in self)) return null;
  try { return await (await caches.open(CACHE)).match(cacheKey(f)); } catch { return null; }
}

async function keep(f, blob) {
  if (!('caches' in self)) return;
  try {
    const cache = await caches.open(CACHE);
    const k = cacheKey(f), path = new URL(k).pathname;
    await cache.put(k, new Response(blob, { headers: { 'Content-Type': blob.type || 'image/webp' } }));
    // drop the copies of this sprite with an older fingerprint
    for (const old of await cache.keys()) {
      if (old.url !== k && new URL(old.url).pathname === path) await cache.delete(old);
    }
  } catch { /* a full or blocked cache only costs a download next time */ }
}

function spriteObjectUrl(f) {
  if (!loaded.has(f)) {
    loaded.set(f, (async () => {
      const hit = await fromCache(f);
      if (hit) return URL.createObjectURL(await hit.blob());
      const blob = await spriteBlob(`sprites/${f}.webp`);
      await keep(f, blob);
      return URL.createObjectURL(blob);
    })().catch(err => { loaded.delete(f); throw err; }));
  }
  return loaded.get(f);
}

function fill(img) {
  const f = img.dataset.sprite;
  if (!f || img.dataset.filling) return;
  img.dataset.filling = '1';
  spriteObjectUrl(f).then(url => { img.src = url; }, err => { console.warn('sprite', f, err?.code || err); toInitial(img); });
}

function fillAll(root) {
  if (root.matches?.('img[data-sprite]')) fill(root);
  root.querySelectorAll?.('img[data-sprite]').forEach(fill);
}

// Views put avatars on the page as HTML text, so this watches the page for new ones.
if (spritesFromBucket) {
  const start = () => {
    fillAll(document.body);
    new MutationObserver(changes => {
      for (const c of changes) for (const n of c.addedNodes) if (n.nodeType === 1) fillAll(n);
    }).observe(document.body, { childList: true, subtree: true });
  };
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
}
