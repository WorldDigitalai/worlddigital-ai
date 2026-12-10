import test from 'node:test';
import assert from 'node:assert/strict';
import { mdToHtml, readMinutes, parseFrontmatter } from '../src/md.js';
import { isAppPath } from '../src/routing.js';

test('headings, lists, bold, links', () => {
  const h = mdToHtml('## Title\n\nSome **bold** and [a link](/services).\n\n- one\n- two\n\n1. a\n2. b');
  assert.match(h, /<h2 id="title">Title<\/h2>/);
  assert.match(h, /<strong>bold<\/strong>/);
  assert.match(h, /<a href="\/services">a link<\/a>/);
  assert.match(h, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
  assert.match(h, /<ol><li>a<\/li><li>b<\/li><\/ol>/);
});

test('escapes HTML and drops unsafe links', () => {
  const h = mdToHtml('<script>alert(1)</script> [x](javascript:alert(1)) ![i](data:image/png;base64,AAA)');
  assert.ok(!h.includes('<script>'));
  assert.ok(!h.includes('javascript:'));
  assert.ok(!h.includes('data:image'));
  assert.ok(h.includes('&lt;script&gt;'));
});

test('external links open in a new tab, own links do not', () => {
  assert.match(mdToHtml('[g](https://google.com)'), /rel="noopener" target="_blank"/);
  assert.doesNotMatch(mdToHtml('[w](https://worlddigital.ai/blog)'), /target/);
});

test('tables', () => {
  const h = mdToHtml('| A | B |\n|---|---|\n| 1 | 2 |');
  assert.match(h, /<th scope="col">A<\/th>/);
  assert.match(h, /<th scope="row">1<\/th><td>2<\/td>/);
});

test('frontmatter and reading time', () => {
  const { meta, body } = parseFrontmatter('---\ntitle: Hi: there\ndate: 2026-05-07\n---\nBody');
  assert.equal(meta.title, 'Hi: there');
  assert.equal(body, 'Body');
  assert.equal(readMinutes('word '.repeat(450)), 3);
});

test('heading ids are unique on a page and never empty', () => {
  const ids = [...mdToHtml('## Example\n\na\n\n## Example\n\nb\n\n## !!!\n').matchAll(/<h2 id="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, ['example', 'example-2', 'section']);
  assert.match(mdToHtml('## Example\n'), /<h2 id="example">/, 'each page starts fresh');
});

test('a post shows the same reading time on the blog cards and on its own page', async () => {
  const { blogIndex, blogPost } = await import('../src/blog.js');
  for (const words of [180, 900, 1100, 2600]) {
    const body = ('Lorem ipsum dolor [sit](https://example.com/a-fairly-long-link-address) amet. ').repeat(words / 8);
    const post = { slug: 'p', title: 'P', description: 'd', excerpt: 'e', category: 'SEO', body, published_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z', live: true };
    const card = /(\d+) min read/.exec(blogIndex([{ ...post, body: undefined, chars: body.length }], { category: null, prod: true }))[1];
    const page = /(\d+) min read/.exec(blogPost(post, [], { prod: true }))[1];
    assert.equal(card, page, `${words} words`);
  }
});

test('app paths pass through, site pages do not', () => {
  for (const p of ['/login', '/dashboard', '/dashboard/x', '/api/stripe/webhook', '/signup', '/_next/static/a.js', '/subscribe']) assert.ok(isAppPath(p), p);
  for (const p of ['/', '/blog', '/services', '/about', '/api/site/waitlist', '/help']) assert.ok(!isAppPath(p), p);
});
