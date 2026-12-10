// Edge-cache key and the post list kept in memory by the Store (both cut database reads on the Workers Free plan).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store.js';
import { cacheKey, EDITOR_COOKIE, MEDIA_PATH } from '../src/routing.js';

// A stand-in for the Durable Object's SQLite storage (ctx.storage.sql.exec), on Node's built-in SQLite.
function fakeStorage(db = new DatabaseSync(':memory:')) {
  const log = [];
  const sql = {
    exec(q, ...v) {
      log.push(q);
      const r = db.prepare(q).all(...v.map((x) => (x === undefined ? null : x)));
      return { toArray: () => r, rowsWritten: 0 };
    },
  };
  return { db, log, sql };
}
async function startStore(db) {
  const s = fakeStorage(db);
  let ready;
  const store = new Store({ storage: { sql: s.sql }, blockConcurrencyWhile: (fn) => (ready = fn()) }, {});
  await ready;
  s.log.length = 0;
  return { store, ...s };
}
const LIST_QUERY = /length\(body\) AS chars/;
const post = (slug, extra = {}) => ({ slug, title: 'T ' + slug, description: 'd', excerpt: 'e', category: 'SEO', body: 'Body of ' + slug, action: 'publish', ...extra });

test('cache key: ad click ids and utm tags share the page; the blog topic is kept and cleaned', () => {
  const k = (u) => cacheKey(new URL(u));
  assert.equal(k('https://worlddigital.ai/ai-seo?gclid=abc&utm_source=x'), 'https://worlddigital.ai/ai-seo');
  assert.equal(k('https://worlddigital.ai/blog/some-post?fbclid=1'), 'https://worlddigital.ai/blog/some-post');
  assert.equal(k('https://worlddigital.ai/?anything=' + Math.random()), 'https://worlddigital.ai/');
  assert.equal(k('https://worlddigital.ai/blog?topic=SEO&utm_medium=cpc'), 'https://worlddigital.ai/blog?topic=seo');
  assert.equal(k('https://worlddigital.ai/blog?topic=ai-marketing'), 'https://worlddigital.ai/blog?topic=ai-marketing');
  assert.equal(k('https://worlddigital.ai/blog?topic=%3Cscript%3E'), 'https://worlddigital.ai/blog?topic=script');
  assert.equal(k('https://worlddigital.ai/blog?topic='), 'https://worlddigital.ai/blog');
  assert.equal(k('https://worlddigital.ai/pricing?topic=seo'), 'https://worlddigital.ai/pricing');   // only /blog uses topic
});

test('editor cookie and media addresses', () => {
  assert.ok(EDITOR_COOKIE.test('__Host-wd_editor=abc'));
  assert.ok(EDITOR_COOKIE.test('_ga=GA1.1.2; __Host-wd_editor=abc'));
  assert.ok(!EDITOR_COOKIE.test('_ga=GA1.1.2; _gcl_au=1.1'));            // analytics cookies keep the cached page
  assert.ok(!EDITOR_COOKIE.test('x__Host-wd_editor=abc'));
  assert.equal(MEDIA_PATH.exec('/media/0123456789abcdef0123.jpg')[1], '0123456789abcdef0123');
  assert.equal(MEDIA_PATH.exec('/media/0123456789abcdef0123')[1], '0123456789abcdef0123');
  assert.equal(MEDIA_PATH.exec('/media/0123456789abcdef0123.svg'), null);
  assert.equal(MEDIA_PATH.exec('/media/../admin'), null);
});

test('post list: read once, then served from memory until a post changes', async () => {
  const { store, log } = await startStore();
  store.seed([post('first', { published_at: '2026-01-01T00:00:00.000Z' }), post('second', { published_at: '2026-02-01T00:00:00.000Z' })]);
  const a = store.listPosts();
  const b = store.listPosts();
  const c = store.listPosts({ all: true });
  assert.deepEqual(a.map((p) => p.slug), ['second', 'first']);
  assert.deepEqual(b, a);
  assert.equal(c.length, 2);
  assert.equal(log.filter((q) => LIST_QUERY.test(q)).length, 1, 'one read for three lists');

  a[0].title = 'changed by a caller';
  assert.equal(store.listPosts()[0].title, 'T second', 'callers get copies');

  store.savePost(post('third'), 'test');
  assert.deepEqual(store.listPosts().map((p) => p.slug), ['third', 'second', 'first'], 'a new post shows at once');
  store.savePost({ ...post('third'), originalSlug: 'third', action: 'unpublish' }, 'test');
  assert.deepEqual(store.listPosts().map((p) => p.slug), ['second', 'first'], 'an unpublished post goes at once');
  assert.equal(log.filter((q) => LIST_QUERY.test(q)).length, 3);

  store._postRows.at -= 11 * 60e3;   // older than 10 minutes: read again
  store.listPosts();
  assert.equal(log.filter((q) => LIST_QUERY.test(q)).length, 4);
});

test('post list: a scheduled post goes live on time without a new read', async () => {
  const { store, log } = await startStore();
  store.savePost(post('later', { action: 'schedule', publish_at: new Date(Date.now() + 300).toISOString() }), 'test');
  assert.deepEqual(store.listPosts().map((p) => p.slug), []);
  await new Promise((r) => setTimeout(r, 350));
  const live = store.listPosts();
  assert.deepEqual(live.map((p) => p.slug), ['later']);
  assert.ok(live[0].published_at);
  assert.equal(log.filter((q) => LIST_QUERY.test(q)).length, 1);
});

test('merged topic: "AI & Marketing" posts move to "AI Marketing" once, not on every start', async () => {
  const db = new DatabaseSync(':memory:');
  await startStore(db);
  db.prepare(`DELETE FROM kv WHERE k = 'topic_ai_marketing_v1'`).run();
  db.prepare(`INSERT INTO posts (slug,title,description,excerpt,category,body,status,created_at,updated_at) VALUES ('old','Old','d','e','AI & Marketing','b','published','2026-01-01','2026-01-01')`).run();

  const s = fakeStorage(db);
  let ready;
  new Store({ storage: { sql: s.sql }, blockConcurrencyWhile: (fn) => (ready = fn()) }, {});
  await ready;
  assert.equal(db.prepare(`SELECT category FROM posts WHERE slug = 'old'`).get().category, 'AI Marketing');
  assert.equal(s.log.filter((q) => /SET category = 'AI Marketing'/.test(q)).length, 1);

  const again = fakeStorage(db);
  new Store({ storage: { sql: again.sql }, blockConcurrencyWhile: (fn) => (ready = fn()) }, {});
  await ready;
  assert.equal(again.log.filter((q) => /SET category = 'AI Marketing'/.test(q)).length, 0, 'no full scan on later starts');

  const { store } = await startStore(db);
  store.savePost(post('new-one', { category: 'AI & Marketing' }), 'test');
  assert.equal(db.prepare(`SELECT category FROM posts WHERE slug = 'new-one'`).get().category, 'AI Marketing');
});
