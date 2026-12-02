// Cover photos for posts: the picture at the top of a post. The blog index and the structured data use it too.
// A post gets its cover when it is shared to social. If that step failed, or has not run yet, the post has none.
// This module makes the cover: the house illustration (from the backend), or a Workers AI picture if that fails.
// It runs for recent posts without a cover: on a visit to the post, and in the hourly job (one post per run).
import { callAi } from './autopilot.js';

const DAY = 864e5;
export const COVER_WINDOW_DAYS = 14;
export const MODEL_IMAGE = '@cf/black-forest-labs/flux-1-schnell';
const MAX_BYTES = 1900 * 1024; // a stored row holds at most 2 MB

// The title is left out on purpose: when it was in the prompt, the picture came out with the title drawn into it, garbled.
export function coverPrompt(category = '') {
  const topic = String(category || 'search visibility and business growth').slice(0, 80);
  return `Modern, clean editorial illustration about ${topic} for a business blog. ` +
    'Flat vector style with soft depth, navy (#0E1A2B), warm red (#C13A2A) and white, plenty of empty space, professional and optimistic. ' +
    'Wordless: no letters, words, numbers, symbols, logos, brand marks or real people\'s faces anywhere in the picture.';
}

// Covers that came out with garbled text in the picture. Their posts get a new cover, once a new one can be made.
export const REDO_COVER_IDS = new Set(['f612f07c47a64e63b6b8']);

export function b64ToBytes(b64) {
  const bin = atob(String(b64 || ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

// The media type from the first bytes of the picture (the model's documentation names both PNG and JPEG).
export function imageType(b) {
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  throw new Error('the picture is not a PNG, JPEG or WebP');
}

// A live post, published within the window, that has no cover yet.
export function needsCover(p, now = Date.now()) {
  const none = !!p && (!p.cover_id || REDO_COVER_IDS.has(p.cover_id));
  return !!(p && p.live && none && p.published_at && Date.parse(p.published_at) > now - COVER_WINDOW_DAYS * DAY);
}

export function postsNeedingCovers(posts, now = Date.now()) {
  return (posts || []).filter((p) => needsCover(p, now)).sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at));
}

const withTimeout = (promise, ms) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('timed out')), ms);
  promise.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
});

// The house illustration first (the same style as the other covers). If that fails or takes over 90 seconds, Workers AI.
export async function makeCover(env, p, { ask = callAi } = {}) {
  const alt = `Illustration for ${String(p.title || 'this post').slice(0, 120)}`;
  try {
    const im = await withTimeout(ask(env, 'image', { title: p.title, keyword: p.category || '', idea: '' }), 90000);
    const bytes = b64ToBytes(im.b64);
    if (!bytes.byteLength || bytes.byteLength > MAX_BYTES) throw new Error('the picture is empty or too large');
    return { bytes, type: 'image/jpeg', alt: String(im.alt || alt).slice(0, 200), via: 'openai' };
  } catch (e) {
    console.log('cover: house illustration failed, trying Workers AI:', String((e && e.message) || e).slice(0, 160));
  }
  // The model takes a prompt and a step count only (it rejects width and height), so its default size is used.
  const out = await env.AI.run(MODEL_IMAGE, { prompt: coverPrompt(p.category), steps: 8 });
  if (!out || !out.image) throw new Error('Workers AI returned no picture');
  const bytes = b64ToBytes(out.image);
  if (!bytes.byteLength || bytes.byteLength > MAX_BYTES) throw new Error('the picture is empty or too large');
  return { bytes, type: imageType(bytes), alt: alt.slice(0, 200), via: 'workers-ai' };
}

// Makes and saves the cover of one post, at most once per `throttleMinutes`. A failure also waits for that long.
// Without the cache there is no throttle, so nothing is made.
export async function backfillCover(env, st, post, { throttleMinutes = 30, cache, make } = {}) {
  const c = cache === undefined ? (typeof caches !== 'undefined' ? caches.default : null) : cache;
  if (!c) return 'no-cache';
  const key = new Request(`https://worlddigital.ai/__covers/${encodeURIComponent(post.slug)}`);
  if (await c.match(key)) return 'throttled';
  await c.put(key, new Response('1', { headers: { 'Cache-Control': `max-age=${throttleMinutes * 60}` } }));
  const full = await st.getPost(post.slug);   // the list leaves out the body
  if (!full || !full.live || (full.cover_id && !REDO_COVER_IDS.has(full.cover_id))) return 'not-needed';
  const made = await (make || makeCover)(env, full);
  const id = await st.putMedia(made.bytes.buffer, made.type, made.alt, 'cover');
  const saved = await st.savePost({ originalSlug: full.slug, slug: full.slug, title: full.title, seo_title: full.seo_title,
    description: full.description, excerpt: full.excerpt, category: full.category, body: full.body,
    cover_id: id, cover_alt: made.alt }, 'cover');
  if (!saved || saved.error) throw new Error(`cover not saved: ${(saved && saved.error) || 'no answer'}`);
  return made.via;
}

// Hourly: the newest post that needs a cover, one per run.
export async function backfillRecentCovers(env, st, { cache, make } = {}) {
  const [next] = postsNeedingCovers(await st.listPosts());
  if (!next) return 'none';
  return backfillCover(env, st, next, { throttleMinutes: 60, cache, make });
}
