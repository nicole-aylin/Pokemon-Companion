// Sprites for every species with art (tools/build_sprites.py makes them from Art/Pokemon/).
//
// avatar() is the small square shown beside a Pokemon: its sprite when the species has one, else
// the usual initial on the type colour, as for a species with no art yet.
//
// Where the images come from:
// - With SPRITE_BUCKET set (firebase-config.js) and Firebase on: the private Storage bucket, as
//   sprites/<file>.webp, read with the player's sign-in (backend.js spriteBlob). Each image is kept
//   in this browser's Cache Storage ('tasmere-sprites') under its fingerprint, so it's downloaded
//   once per device and works offline after that. A new fingerprint (the art changed) replaces it.
// - Otherwise: assets/sprites/ beside the app. That folder is on the GM's PC only (.gitignore), so
//   on the published site without a bucket every Pokemon shows its initial.
//
// Uploaded sprites (a trainer's or an NPC's): the record holds sprite { path, v } for a file in the
// bucket (trainers/<campaign>/<trainer>/sprite.webp or npcs/<campaign>/<npc>/sprite.webp), kept in Cache Storage like the others, or, in
// this-browser-only mode, sprite { data, v } with the image itself. checkSprite() holds them to the
// Pokemon sprites' format: WebP, 256 × 256 pixels.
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

/** Whether a species has a sprite (of any gender). Chat stickers use it. */
export const hasSprite = species => !!spriteFile(species, '');

/**
 * The avatar square: <span class="mono {cls}">, holding the sprite or the initial.
 * gender ('Male', 'Female' or '') picks a species' male or female sprite. bg is the background
 * behind the initial (the type colour). A sprite has a plain light or dark square instead (app.css),
 * and one that fails to load shows the initial on bg.
 */
export function avatar({ species, gender, label, bg, cls = '', upload = null }) {
  const initial = esc(String(label || species || '?').charAt(0) || '?');
  const style = `background:${bg}`;
  const up = uploaded(upload);
  if (up) {
    const box = `<span class="mono has-sprite ${cls}" data-bg="${esc(bg)}" data-initial="${initial}">`;
    return up.data ? `${box}<img src="${up.data}" alt="" decoding="async"></span>` : `${box}<img data-upload="${esc(up.path)}" data-v="${esc(up.v)}" alt="" decoding="async"></span>`;
  }
  const f = spriteFile(species, gender);
  if (!f) return `<span class="mono ${cls}" style="${esc(style)}">${initial}</span>`;
  const box = `<span class="mono has-sprite ${cls}" data-bg="${esc(bg)}" data-initial="${initial}">`;
  if (!spritesFromBucket) {
    return `${box}<img src="assets/sprites/${f}.webp?v=${esc(SPRITES[f])}" alt="" loading="lazy" decoding="async"></span>`;
  }
  // No src yet: the watcher below fills it in once the image is loaded from the bucket.
  return `${box}<img data-sprite="${f}" alt="" decoding="async"></span>`;
}

// ---------------------------------------------------------------- uploaded sprites
export const UPLOAD_SIZE = 256, UPLOAD_MAX_KB = 100;
export const UPLOAD_RULE = `a WebP image, ${UPLOAD_SIZE} × ${UPLOAD_SIZE} pixels (the size of the Pokemon sprites), at most ${UPLOAD_MAX_KB} KB`;
const UPLOAD_PATH = /^(trainers|npcs)\/[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9_-]{1,64}\/sprite\.webp$/;
const UPLOAD_DATA = /^data:image\/webp;base64,[A-Za-z0-9+/=]+$/;
/** A record's sprite, if it's one this app made: a bucket path, or (this browser only) the image. */
function uploaded(s) {
  if (!s || typeof s !== 'object') return null;
  if (typeof s.data === 'string' && UPLOAD_DATA.test(s.data) && s.data.length < UPLOAD_MAX_KB * 1400) return { data: s.data };
  if (typeof s.path === 'string' && UPLOAD_PATH.test(s.path) && spritesFromBucket) return { path: s.path, v: String(s.v || '').replace(/[^a-z0-9]/gi, '').slice(0, 20) };
  return null;
}
/** Where a trainer's sprite goes in the bucket. */
export { trainerSpritePath, npcSpritePath } from './store.js';
/**
 * Checks a picked file is a sprite like the Pokemon ones: WebP (by its bytes, not only its name),
 * exactly 256 × 256 pixels, and at most 100 KB. Resolves to { ok, error }.
 */
export async function checkSprite(file) {
  const no = error => ({ ok: false, error });
  if (!file) return no('Pick a file first.');
  if (!/\.webp$/i.test(file.name || '') && file.type !== 'image/webp') return no(`That isn't a WebP file. A sprite must be ${UPLOAD_RULE}.`);
  if (file.size > UPLOAD_MAX_KB * 1024) return no(`That's ${Math.round(file.size / 1024)} KB. A sprite must be at most ${UPLOAD_MAX_KB} KB.`);
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const tag = String.fromCharCode(...head);
  if (tag.slice(0, 4) !== 'RIFF' || tag.slice(8, 12) !== 'WEBP') return no(`That file isn't really a WebP image. A sprite must be ${UPLOAD_RULE}.`);
  let size;
  try { const bmp = await createImageBitmap(file); size = [bmp.width, bmp.height]; bmp.close?.(); }
  catch { return no("That WebP image can't be opened. It may be damaged."); }
  if (size[0] !== UPLOAD_SIZE || size[1] !== UPLOAD_SIZE) return no(`That image is ${size[0]} × ${size[1]} pixels. A sprite must be exactly ${UPLOAD_SIZE} × ${UPLOAD_SIZE}, like the Pokemon sprites.`);
  return { ok: true };
}
/** The file as a data: address, for this-browser-only mode. */
export const asDataUrl = file => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(file); });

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

/** An uploaded sprite, kept in Cache Storage under its path and version like the others. */
function uploadObjectUrl(path, v) {
  const id = `${path}@${v}`;
  if (!loaded.has(id)) {
    loaded.set(id, (async () => {
      const k = new URL(`sprite-cache/${path}?v=${v}`, location.href).href;
      const cache = 'caches' in self ? await caches.open(CACHE).catch(() => null) : null;
      const hit = await cache?.match(k).catch(() => null);
      if (hit) return URL.createObjectURL(await hit.blob());
      const blob = await spriteBlob(path);
      try {
        await cache?.put(k, new Response(blob, { headers: { 'Content-Type': 'image/webp' } }));
        for (const old of await cache?.keys() || []) if (old.url !== k && new URL(old.url).pathname === new URL(k).pathname) await cache.delete(old);
      } catch { /* only costs a download next time */ }
      return URL.createObjectURL(blob);
    })().catch(err => { loaded.delete(id); throw err; }));
  }
  return loaded.get(id);
}

function fill(img) {
  if (img.dataset.filling) return;
  const f = img.dataset.sprite, up = img.dataset.upload;
  if (!f && !up) return;
  img.dataset.filling = '1';
  (f ? spriteObjectUrl(f) : uploadObjectUrl(up, img.dataset.v || '')).then(url => { img.src = url; }, err => { console.warn('sprite', f || up, err?.code || err); toInitial(img); });
}

// A sprite is fetched only once it's on screen or about to be (300px off), so a long list such as
// the sticker picker downloads what's looked at, not every sprite in it. Without
// IntersectionObserver (very old browsers) every one is fetched at once, as before.
/**
 * Watches `root` for sprite images (img[data-sprite] or img[data-upload]) and calls `fillFn` on
 * each once it's near the screen. Views put avatars on the page as HTML text, so new ones are
 * picked up as they appear, and images taken off the page are no longer watched. Returns a
 * function that stops watching.
 */
export function lazySprites(root, fillFn = fill, { margin = '300px' } = {}) {
  const SEL = 'img[data-sprite], img[data-upload]';
  const near = 'IntersectionObserver' in self ? new IntersectionObserver(seen => {
    for (const e of seen) if (e.isIntersecting) { near.unobserve(e.target); fillFn(e.target); }
  }, { rootMargin: margin }) : null;
  const each = (n, fn) => { if (n.matches?.(SEL)) fn(n); n.querySelectorAll?.(SEL).forEach(fn); };
  const queue = img => { if (img.dataset.filling) return; if (near) near.observe(img); else fillFn(img); };
  each(root, queue);
  const watch = new MutationObserver(changes => {
    for (const c of changes) {
      for (const n of c.addedNodes) if (n.nodeType === 1) each(n, queue);
      // a redrawn list drops its old images: stop watching them
      if (near) for (const n of c.removedNodes) if (n.nodeType === 1) each(n, img => near.unobserve(img));
    }
  });
  watch.observe(root, { childList: true, subtree: true });
  return () => { watch.disconnect(); near?.disconnect(); };
}

if (spritesFromBucket) {
  const start = () => lazySprites(document.body);
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
}
