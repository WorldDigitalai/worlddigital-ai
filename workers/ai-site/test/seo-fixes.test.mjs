// Organic SEO fixes: FAQ answers on the money pages, title and description lengths, blog topic pages kept out of search
// (but followed), topic pages out of the sitemap, and /pricing going to the AI SEO pricing page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { faqSchema } from '../src/layout.js';
import { blogIndex } from '../src/blog.js';
import { PAGES } from '../src/pages.js';
import generativeEngine from '../src/pages/generative-engine-optimization.html';
import localSeo from '../src/pages/local-seo-services.html';
import customSoftware from '../src/pages/custom-software.html';

for (const [name, body] of [['generative engine optimization', generativeEngine], ['local SEO', localSeo],
  ['custom software', customSoftware], ['free SEO report', PAGES['/free-seo-report'].body]]) {
  test(`FAQ with FAQPage schema on the ${name} page`, () => {
    const s = faqSchema(body);
    assert.ok(s, 'no FAQPage schema');
    assert.equal(s['@type'], 'FAQPage');
    assert.ok(s.mainEntity.length >= 3, `only ${s.mainEntity.length} questions`);
    for (const q of s.mainEntity) assert.ok(q.acceptedAnswer.text.length >= 40, `short answer: ${q.name}`);
  });
}

test('titles fit in search results (60 characters or fewer) and descriptions are 110-160 characters', () => {
  for (const p of ['/', '/custom-software', '/free-seo-report', '/murfreesboro']) {
    assert.ok(PAGES[p].title.length <= 60, `${p} title is ${PAGES[p].title.length} characters`);
  }
  for (const p of ['/services', '/contact', '/tools', '/free-seo-report']) {
    const n = PAGES[p].description.length;
    assert.ok(n >= 110 && n <= 160, `${p} description is ${n} characters`);
  }
});

test('blog topic pages are noindex but followed, canonical to /blog; the main blog page stays indexable', () => {
  const posts = [{ slug: 'a-post', title: 'A post', category: 'AI SEO', published_at: '2026-10-01T00:00:00Z', excerpt: 'An excerpt.' }];
  const topic = blogIndex(posts, { category: 'ai-seo', prod: true });
  assert.match(topic, /<meta name="robots" content="noindex, follow">/);
  assert.match(topic, /<link rel="canonical" href="https:\/\/worlddigital\.ai\/blog">/);
  const main = blogIndex(posts, { category: null, prod: true });
  assert.match(main, /<meta name="robots" content="index, follow, max-image-preview:large">/);
  assert.match(main, /<link rel="canonical" href="https:\/\/worlddigital\.ai\/blog">/);
});

test('the sitemap lists no topic pages; /pricing goes to the AI SEO pricing page', async () => {
  const worker = (await import('../src/index.js')).default;
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
  const env = { STORE: { idFromName: () => 'x', get: () => new Proxy({}, { get: () => async () => {
    throw new Error('Exceeded allowed rows read in Durable Objects free tier.');
  } }) } };
  const go = (path) => worker.fetch(new Request('https://worlddigital.ai' + path), env, { waitUntil() {} });
  const map = await (await go('/sitemap.xml')).text();
  assert.doesNotMatch(map, /\?topic=/);
  assert.match(map, /<loc>https:\/\/worlddigital\.ai\/ai-seo-pricing<\/loc>/);
  const r = await go('/pricing');
  assert.equal(r.status, 301);
  assert.equal(r.headers.get('Location'), '/ai-seo-pricing');
});
