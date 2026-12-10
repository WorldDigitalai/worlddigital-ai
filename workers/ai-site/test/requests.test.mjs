// Odd requests get a proper answer instead of a 500, and visitor-typed text stays where it belongs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sendEmail } from '../src/admin.js';

const worker = (await import('../src/index.js')).default;
const env = { ADMIN_EMAILS: 'owner@example.com', STORE: { idFromName: () => 'x', get: () => new Proxy({}, { get: () => async () => [] }) } };
const go = (path, headers = {}) => {
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
  return worker.fetch(new Request('https://worlddigital.ai' + path, { headers }), env, { waitUntil() {} });
};

test('a blog address with a broken %-escape goes to the blog instead of failing', async () => {
  const r = await go('/blog/%e0%a4%a');
  assert.ok([301, 302].includes(r.status), `status ${r.status}`);
  assert.equal(r.headers.get('Location'), '/blog');
});

test('a broken editor cookie shows the sign-in page, not an error', async () => {
  const r = await go('/blog-admin', { Cookie: '__Host-wd_editor=%E0%A4%A' });
  assert.ok(r.status < 500, `status ${r.status}`);
});

test('Markdown copies keep a page out of search when the page itself is', async () => {
  const hidden = await go('/unsubscribe', { Accept: 'text/markdown' });
  assert.equal(hidden.status, 200);
  assert.match(hidden.headers.get('Content-Type'), /text\/markdown/);
  assert.match(hidden.headers.get('X-Robots-Tag') || '', /noindex/);
  const open = await go('/contact', { Accept: 'text/markdown' });
  assert.equal(open.status, 200);
  assert.equal(open.headers.get('X-Robots-Tag'), null);
});

test('email subjects are one line and the reply-to is a plain address or left out', async () => {
  const sent = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (u, init) => { sent.push(JSON.parse(init.body)); return new Response('{}', { status: 200 }); };
  try {
    await sendEmail({ RESEND_API_KEY: 'k' }, 'owner@example.com', 'Contact: Hi\r\nBcc: someone@example.org', '<p>x</p>', 'Visitor <v@example.org>, other@example.org');
    await sendEmail({ RESEND_API_KEY: 'k' }, 'owner@example.com', 'Contact: Hi', '<p>x</p>', 'v.name+tag@example.co.uk');
  } finally { globalThis.fetch = real; }
  assert.equal(sent[0].subject, 'Contact: Hi Bcc: someone@example.org');
  assert.equal(sent[0].reply_to, undefined);
  assert.equal(sent[1].reply_to, 'v.name+tag@example.co.uk');
});
