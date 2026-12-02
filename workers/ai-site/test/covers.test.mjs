import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MODEL_IMAGE, REDO_COVER_IDS, backfillCover, b64ToBytes, coverPrompt, imageType, makeCover, needsCover, postsNeedingCovers } from '../src/covers.js';

const NOW = Date.parse('2026-12-02T18:00:00Z');
const live = (over = {}) => ({ slug: 's', title: 'A title', live: true, cover_id: null, published_at: '2026-12-02T15:00:00.000Z', ...over });
const PNG_B64 = 'iVBORw0KGgo=';   // the PNG signature
const JPEG_B64 = '/9j/4A==';      // the JPEG start of image

function fakeCache() {
  const seen = new Set();
  return { match: async (req) => (seen.has(req.url) ? new Response('1') : undefined), put: async (req) => { seen.add(req.url); } };
}

function fakeStore(full) {
  const puts = [], saves = [];
  return {
    puts, saves,
    getPost: async () => full,
    putMedia: (buf, type, alt) => { puts.push({ size: buf.byteLength, type, alt }); return 'media-1'; },
    savePost: (data) => { saves.push(data); return { ok: true, slug: data.slug, status: 'published' }; },
  };
}

test('needsCover: only live posts from the last 14 days that have no cover', () => {
  assert.equal(needsCover(live(), NOW), true);
  assert.equal(needsCover(live({ cover_id: 'abc' }), NOW), false);
  assert.equal(needsCover(live({ live: false }), NOW), false);
  assert.equal(needsCover(live({ published_at: null }), NOW), false);
  assert.equal(needsCover(live({ published_at: '2026-11-01T00:00:00Z' }), NOW), false);
  assert.equal(needsCover(null, NOW), false);
  assert.equal(needsCover(live({ cover_id: [...REDO_COVER_IDS][0] }), NOW), true);   // a garbled cover is made again
});

test('postsNeedingCovers: newest first, and only the ones that need a cover', () => {
  const posts = [live({ slug: 'old', published_at: '2026-11-25T15:00:00Z' }), live({ slug: 'new', published_at: '2026-12-02T15:00:00Z' }),
    live({ slug: 'has', cover_id: 'x' }), live({ slug: 'gone', published_at: '2026-10-01T00:00:00Z' })];
  assert.deepEqual(postsNeedingCovers(posts, NOW).map((p) => p.slug), ['new', 'old']);
});

test('imageType reads PNG, JPEG and WebP from the bytes and rejects anything else', () => {
  assert.equal(imageType(b64ToBytes(PNG_B64)), 'image/png');
  assert.equal(imageType(b64ToBytes(JPEG_B64)), 'image/jpeg');
  assert.equal(imageType(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])), 'image/webp');
  assert.throws(() => imageType(new Uint8Array([1, 2, 3, 4])), /not a PNG, JPEG or WebP/);
});

test('b64ToBytes decodes raw base64; coverPrompt uses the category and leaves the title out', () => {
  assert.deepEqual([...b64ToBytes('AQID')], [1, 2, 3]);
  const p = coverPrompt('SEO');
  assert.match(p, /about SEO/);
  assert.match(p, /Wordless/);
  assert.doesNotMatch(coverPrompt(''), /undefined/);
});

test('makeCover uses the house illustration when it works', async () => {
  const env = { AI: { run: async () => assert.fail('Workers AI should not run') } };
  const out = await makeCover(env, { title: 'T', category: 'C' }, { ask: async () => ({ b64: JPEG_B64, alt: 'House alt' }) });
  assert.equal(out.via, 'openai');
  assert.equal(out.type, 'image/jpeg');
  assert.equal(out.alt, 'House alt');
});

test('makeCover falls back to Workers AI when the house illustration fails', async () => {
  const env = { AI: { run: async (model, input) => {
    assert.equal(model, MODEL_IMAGE);
    assert.equal(input.width, undefined);   // the model rejects width and height
    assert.equal(input.steps, 8);
    return { image: PNG_B64 };
  } } };
  const out = await makeCover(env, { title: 'T' }, { ask: async () => { throw new Error('OpenAI 403'); } });
  assert.equal(out.via, 'workers-ai');
  assert.equal(out.type, 'image/png');
  assert.match(out.alt, /^Illustration for T/);
});

test('backfillCover saves the cover once, keeps the post fields, then waits for the throttle', async () => {
  const full = { slug: 's', live: true, cover_id: null, title: 'T', seo_title: 'SEO', description: 'D', excerpt: 'E', category: 'C', body: 'BODY', status: 'published' };
  const st = fakeStore(full);
  const cache = fakeCache();
  const make = async () => ({ bytes: b64ToBytes(JPEG_B64), type: 'image/jpeg', alt: 'Alt', via: 'openai' });
  assert.equal(await backfillCover({}, st, { slug: 's' }, { cache, make }), 'openai');
  assert.equal(st.puts.length, 1);
  assert.equal(st.puts[0].type, 'image/jpeg');
  assert.equal(st.saves.length, 1);
  assert.equal(st.saves[0].cover_id, 'media-1');
  assert.equal(st.saves[0].body, 'BODY');
  assert.equal(st.saves[0].originalSlug, 's');
  assert.equal(await backfillCover({}, st, { slug: 's' }, { cache, make }), 'throttled');
  assert.equal(st.puts.length, 1);
});

test('a failed picture still waits for the throttle before the next try', async () => {
  const st = fakeStore({ slug: 's', live: true, cover_id: null, title: 'T', body: 'B' });
  const cache = fakeCache();
  await assert.rejects(backfillCover({}, st, { slug: 's' }, { cache, make: async () => { throw new Error('no picture'); } }), /no picture/);
  assert.equal(await backfillCover({}, st, { slug: 's' }, { cache, make: async () => { throw new Error('must not run'); } }), 'throttled');
  assert.equal(st.saves.length, 0);
});

test('a post with a garbled cover gets a new one', async () => {
  const bad = [...REDO_COVER_IDS][0];
  const st = fakeStore({ slug: 's', live: true, cover_id: bad, title: 'T', body: 'B' });
  const out = await backfillCover({}, st, { slug: 's' }, { cache: fakeCache(), make: async () => ({ bytes: b64ToBytes(PNG_B64), type: 'image/png', alt: 'Alt', via: 'workers-ai' }) });
  assert.equal(out, 'workers-ai');
  assert.equal(st.saves[0].cover_id, 'media-1');
});

test('without a cache nothing is made, and a post that already has a cover is left alone', async () => {
  const st = fakeStore({ slug: 's', live: true, cover_id: null, title: 'T', body: 'B' });
  assert.equal(await backfillCover({}, st, { slug: 's' }, { cache: null, make: async () => assert.fail('must not run') }), 'no-cache');
  const done = fakeStore({ slug: 's', live: true, cover_id: 'already', title: 'T', body: 'B' });
  assert.equal(await backfillCover({}, done, { slug: 's' }, { cache: fakeCache(), make: async () => assert.fail('must not run') }), 'not-needed');
  assert.equal(done.puts.length, 0);
});
