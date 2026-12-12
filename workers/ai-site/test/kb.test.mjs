import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kbPage, readyPage, mcpConsentPage, handleAdmin } from '../src/admin.js';
import { htmlToMarkdown } from '../src/markdown.js';

const ed = { email: 'a@b.co', csrf: 'x' };
const st = {
  sites: { ai: { pages: 49, chunks: 209 } },
  content: { discovered: 52, website_pages: 30, blog_posts: 18, chunks: 209 },
  sync: { last_success: '2026-11-03T09:40:00Z', pending: 0, failed_30d: 1, recent_errors: ['https://worlddigital.ai/x: ReadTimeout'],
    removed_30d: ['https://worlddigital.ai/blog/old'], history: [
      { started: '2026-11-03T09:37:00Z', mode: 'incremental', trigger: 'nightly', status: 'ok', done: 49, total: 49, updated: 1, unchanged: 48, removed: 0, errors: 0, duration_ms: 41000 },
      { started: '2026-11-03T10:00:00Z', mode: 'page', trigger: 'publish', status: 'ok', url: 'https://worlddigital.ai/blog/new', errors: 0, duration_ms: 2100 }] },
  usage_30d: { searches: 120, avg_search_ms: 640, answers: 30, avg_answer_ms: 3900, public_answers: 7, embed_errors: 0 },
  config: { embedding_model: 'text-embedding-3-small', embedding_dims: 1536, chunk_tokens: 550, overlap_tokens: 80 },
  eval: { total: 23, passed: 22, score: 96, at: '2026-11-03T09:45:00Z', metrics: { retrieval_hit_rate: 100, mrr: 0.91, citation_accuracy: 95, answer_accuracy: 95, unsupported_answer_rate: 0, avg_ms: 3800, p95_ms: 6100 } },
  search_indexes: { vector: 'ready', text: 'ready' },
};

test('knowledge base page shows monitoring, history, quality metrics and escapes input', async () => {
  const qs = { total: 2, uncovered: 1, questions: [{ q: '<script>x</script>price?', covered: false, at: '2026-11-02T10:00:00Z', top_url: 'https://worlddigital.ai/tools', channel: 'api' }] };
  const html = await kbPage('n', ed, st, qs, [{ id: 't1', name: 'Bayou "Dental"', website: 'https://bayoudental.com', pages: 3, docs: 1, chunks: 9 }],
    [{ url: 'doc:onboarding-1', title: 'Onboarding <b>', chunks: 4, updated: '2026-11-01T00:00:00Z' }]).text();
  const body = html.split('</style>')[1];
  for (const s of ['Found in sitemap', '>52<', 'Blog posts', '>18<', 'Failed syncs', 'ReadTimeout', '/blog/old', '22/23', 'Made-up answers', '0%',
    'Visitor answers', 'Instant answers', '>7<', 'nightly', 'one page', '/blog/new', 'meaning: ready', 'text-embedding-3-small', 'Private company knowledge', 'data-i-del="doc:onboarding-1"', 'public API'])
    assert.ok(body.includes(s), `missing ${s}`);
  assert.ok(!body.includes('<script>x</script>') && body.includes('&lt;script&gt;') && body.includes('Onboarding &lt;b&gt;'));
  assert.match(body, /data-t-del="t1"/);
  assert.ok(!body.includes('worlddigital.us'));
});

test('empty state and backend error', async () => {
  const html = await kbPage('n', ed, { error: 'Knowledge base error' }, {}, [], []).text();
  assert.match(html, /Not run yet/);
  assert.match(html, /No customers yet/);
  assert.match(html, /No private documents yet/);
  assert.match(html, /Knowledge base error/);
});

test('markdown for agents carries page metadata', () => {
  const md = htmlToMarkdown('<html lang="en"><title>Post</title><meta name="description" content="D"><link rel="canonical" href="https://worlddigital.ai/blog/x">'
    + '<script type="application/ld+json">{"@type":"BlogPosting","datePublished":"2026-10-01","dateModified":"2026-10-05","articleSection":"AI Marketing"}</script>'
    + '<main><h1>Hi</h1><p>Body</p></main>', 'https://worlddigital.ai/blog/x');
  for (const s of ['type: blog_post', 'published: 2026-10-01', 'modified: 2026-10-05', 'category: AI Marketing', 'canonical: https://worlddigital.ai/blog/x', 'language: en'])
    assert.ok(md.includes(s), s);
  const hidden = htmlToMarkdown('<html lang="en"><title>T</title><meta name="robots" content="noindex, nofollow"><main><p>x</p></main>', 'https://worlddigital.ai/tools');
  assert.ok(hidden.includes('robots: noindex') && hidden.includes('type: product_page'));
});

test('public tools proxy refuses encoded paths and billing in any form', async () => {
  const { toolsProxy } = await import('../src/tools-proxy.js');
  const env = { TOOLS_API_URL: 'https://api.invalid', TOOLS_API_TOKEN: 't' };
  const seen = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (u) => { seen.push(String(u)); return new Response('{}', { headers: { 'content-type': 'application/json' } }); };
  try {
    for (const p of ['/api/tools/%62illing', '/api/tools/%62illing/invoice', '/api/tools/billing', '/api/tools//billing/run', '/api/tools/BILLING', '/api/tools/bill%69ng',
      // only the routes the site's pages use are forwarded: the paid site audit and unknown routes never are
      '/api/tools/site-audit', '/api/tools/site-audit?fresh=1', '/api/tools/anything-new', '/api/tools/chat/x', '/api/tools/']) {
      const r = await toolsProxy(new Request('https://worlddigital.ai' + p), env, new URL('https://worlddigital.ai' + p));
      assert.ok([400, 404].includes(r.status), p);
    }
    assert.equal(seen.length, 0);
    const ok = await toolsProxy(new Request('https://worlddigital.ai/api/tools/health'), env, new URL('https://worlddigital.ai/api/tools/health'));
    assert.equal(ok.status, 200);
    assert.equal(seen.length, 1);
  } finally { globalThis.fetch = orig; }
});

test('Autopilot treats reworded titles as duplicates but not related topics', async () => {
  const { titleSimilarity, DUPLICATE_AT } = await import('../src/autopilot.js');
  assert.ok(titleSimilarity('Best AI SEO Tools for 2026: Free and Paid Picks', 'Best AI SEO Tools for 2026: Free and Paid Options') >= DUPLICATE_AT);
  assert.ok(titleSimilarity('Google Ads for plumbers', 'Google Ads for dentists') < DUPLICATE_AT);
  assert.ok(titleSimilarity('Local SEO checklist', 'TikTok vs Instagram ads') === 0);
});

test('tool previews need the human check before reaching the backend', async () => {
  const { toolsProxy } = await import('../src/tools-proxy.js');
  const seen = [];
  const orig = globalThis.fetch;
  const human = [];
  globalThis.fetch = async (u, init) => { seen.push(String(u)); human.push(init.headers.get('x-wd-human')); return new Response('{}', { headers: { 'content-type': 'application/json' } }); };
  const env = (ok) => ({ TOOLS_API_URL: 'https://api.invalid', TOOLS_API_TOKEN: 't', TS_REQUIRED: '1',
    REPORT: { fetch: async (_u, init) => new Response(JSON.stringify({ ok: ok && JSON.parse(init.body).token === 'good' })) } });
  const post = (e, body, p = '/api/tools/keywords/preview') => toolsProxy(new Request('https://worlddigital.ai' + p, { method: 'POST', body: JSON.stringify(body) }), e, new URL('https://worlddigital.ai' + p));
  try {
    assert.equal((await post(env(true), { url: 'a.com' })).status, 403);
    assert.equal((await post(env(true), { url: 'a.com', turnstile: 'bad' })).status, 403);
    assert.equal((await post(env(false), { url: 'a.com', turnstile: 'good' }, '/api/tools/content/preview')).status, 403);
    assert.equal(seen.length, 0);
    assert.equal((await post(env(true), { url: 'a.com', turnstile: 'good' })).status, 200);
    assert.equal((await post(env(true), { id: 'x' }, '/api/tools/checkout')).status, 200); // other tool calls are not gated
    assert.equal(seen.length, 2);
    assert.deepEqual(human, ['1', null], 'the backend is told the token was checked (it works only once)');
  } finally { globalThis.fetch = orig; }
});

test('Stripe webhook route passes the raw body and signature through', async () => {
  const { stripeWebhook } = await import('../src/tools-proxy.js');
  const seen = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (u, init) => { seen.push({ u: String(u), sig: init.headers['stripe-signature'], body: new TextDecoder().decode(init.body) }); return new Response('{"ok":true}'); };
  const env = { TOOLS_API_URL: 'https://api.invalid', TOOLS_API_TOKEN: 't' };
  try {
    assert.equal((await stripeWebhook(new Request('https://worlddigital.ai/api/stripe/webhook', { method: 'POST', body: '{}' }), env)).status, 400);
    const r = await stripeWebhook(new Request('https://worlddigital.ai/api/stripe/webhook', { method: 'POST', body: '{"a": 1}', headers: { 'Stripe-Signature': 't=1,v1=x' } }), env);
    assert.equal(r.status, 200);
    assert.deepEqual(seen, [{ u: 'https://api.invalid/api/stripe/webhook', sig: 't=1,v1=x', body: '{"a": 1}' }]);
  } finally { globalThis.fetch = orig; }
});

test('ready answers page lists, escapes and offers edit and remove', async () => {
  const html = await readyPage('n', ed, { per_page: 15, total: 2, by_origin: { page: 1, visitor: 1, test: 0 }, answers: [
    { id: 'a1', q: 'How much is <b>keyword</b> research?', answer: 'From $9.99 [1].', covered: true, url: 'https://worlddigital.ai/services/keyword-research', origin: 'page', page: 'https://worlddigital.ai/tools', approved: true },
    { id: 'a2', q: 'do u do "seo"', answer: 'Yes.', covered: true, url: '', origin: 'visitor', page: '', approved: false }] }).text();
  const body = html.split('</style>')[1];
  for (const s of ['Ready answers', 'Written from a page: /tools', 'Asked by a visitor', 'approved answer in use', 'data-rm="a1"', 'data-edit', '15 likely questions', '&lt;b&gt;keyword&lt;/b&gt;', 'do u do &quot;seo&quot;'])
    assert.ok(body.includes(s), `missing ${s}`);
  assert.ok(!body.includes('<b>keyword</b>'));
  const script = /<script[^>]*>([\s\S]*?)<\/script>/.exec(html)[1];
  new Function(script.replace(/^var CSRF.*?;/, 'var CSRF="x";'));
  const empty = await readyPage('n', ed, { error: 'down' }).text();
  assert.ok(empty.includes('No ready answers yet') && empty.includes('down'));
});

test('MCP consent page names the assistant, lists what it can read, and escapes', async () => {
  const html = await mcpConsentPage('n', ed, 'req-1', { client_name: 'Claude <b>', redirect_host: 'claude.ai' }).text();
  const body = html.split('</style>')[1];
  for (const s of ['Connect an AI assistant', 'Claude &lt;b&gt;', 'claude.ai', 'names, emails and messages', 'cannot change, send or delete', 'Allow read-only access', "Don't allow"])
    assert.ok(body.includes(s), `missing ${s}`);
  new Function(/<script[^>]*>([\s\S]*?)<\/script>/.exec(html)[1]);
  const gone = await mcpConsentPage('n', ed, 'x', null).text();
  assert.ok(gone.includes('has expired') && !gone.includes('id="allow"'));
});

test('internal leads endpoint: token-checked, limited, plain fields only', async () => {
  const { internalLeads } = await import('../src/ai.js');
  const rows = Array.from({ length: 60 }, (_, i) => ({ id: i, kind: i ? 'contact' : 'question', created_at: '2026-11-13T10:00:00Z',
    data: JSON.stringify({ name: 'Pat', email: `p${i}@example.com`, message: 'Hi', nested: { a: 1 } }) }));
  const env = { TOOLS_API_TOKEN: 'secret' }; const st = { listLeads: async () => rows };
  const post = (token, body) => internalLeads(new Request('https://worlddigital.ai/api/internal/leads', { method: 'POST', headers: { 'x-internal-token': token }, body: JSON.stringify(body) }), env, st);
  assert.equal((await post('wrong', {})).status, 403);
  assert.equal((await internalLeads(new Request('https://worlddigital.ai/api/internal/leads'), env, st)).status, 405);
  const d = await (await post('secret', { limit: 3 })).json();
  assert.equal(d.leads.length, 3);
  assert.deepEqual(d.leads[0], { kind: 'AI question: email back', at: '2026-11-13T10:00:00Z', name: 'Pat', email: 'p0@example.com', message: 'Hi' });
  assert.equal((await (await post('secret', { limit: 999 })).json()).leads.length, 50);
});

test('signing in from an assistant connect request comes back to that request, nowhere else', async () => {
  const env = { ADMIN_EMAILS: 'owner@example.com' };
  const st = { useLoginToken: async () => 'owner@example.com', addSession: async () => {} };
  const call = (u, init = {}) => handleAdmin(new Request(u, init), env, new URL(u), st, {}, { pingNow: () => {}, prod: true });
  const g = await call('https://worlddigital.ai/blog-admin/mcp?req=abcdefghijklmnop');
  assert.match(await g.text(), /connect your AI assistant/);
  assert.match(g.headers.get('Set-Cookie'), /^wd_next=%2Fblog-admin%2Fmcp%3Freq%3Dabcdefghijklmnop; Path=\/blog-admin; HttpOnly; Secure/);
  assert.equal((await call('https://worlddigital.ai/blog-admin/mcp?req=x"><script>')).headers.get('Set-Cookie'), null);
  const verify = (cookie) => call('https://worlddigital.ai/blog-admin/verify', { method: 'POST', body: new URLSearchParams({ t: 'tok' }),
    headers: { Origin: 'https://worlddigital.ai', Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' } });
  const v = await verify('wd_next=%2Fblog-admin%2Fmcp%3Freq%3Dabcdefghijklmnop');
  assert.equal(v.status, 303); assert.equal(v.headers.get('Location'), '/blog-admin/mcp?req=abcdefghijklmnop');
  assert.match(v.headers.get('Set-Cookie'), /wd_next=; Path=\/blog-admin;.*Max-Age=0/);
  assert.equal((await verify('wd_next=https%3A%2F%2Fevil.example')).headers.get('Location'), '/blog-admin');
  assert.equal((await verify('')).headers.get('Location'), '/blog-admin');
});

test('approved answer form: Fix Grammar button and searchable source dropdown on both pages', async () => {
  for (const html of [await kbPage('N', ed, st, {}, [], [], { corrections: [] }), await readyPage('N', ed, { answers: [], per_page: 15 })]) {
    const h = typeof html === 'string' ? html : await html.text();
    assert.match(h, /id="gfix"[^>]*>Fix Grammar</);
    assert.match(h, /id="srcq"[^>]*placeholder="Search or select an indexed website page/);
    assert.match(h, /name="url" id="srcval"/);                 // the saved field is still called url
    assert.match(h, /action:'fix-grammar'/);
    assert.match(h, /action:'pages'/);
    assert.match(h, /Manual URL/);
    assert.ok(!h.includes('https://worlddigital.ai/tools"'));  // no hardcoded page list in the form
  }
});

test('caps boxes: only values the backend sent are shown, and only edited boxes are saved', async () => {
  const ed = { email: 'a@b.c', csrf: 'x' };
  const prov = { order: ['cerebras', 'claude', 'openai'], caps: { cerebras: 15, openai: 1 }, providers: [{ id: 'cerebras', on: true }, { id: 'claude', on: true }, { id: 'openai', on: true }] };
  const html = await kbPage('n', ed, {}, {}, [], [], {}, null, 30, prov).text();
  assert.ok(html.includes('data-cap="cerebras" data-orig="15" value="15"') && html.includes('data-cap="openai" data-orig="1" value="1"'));
  assert.ok(!html.includes('data-cap="groq"') && !html.includes('data-cap="claude"'), 'a cap the backend did not send is not shown as 0');
  assert.ok(html.includes("Number(i.value)===Number(i.dataset.orig)") && html.includes('stops '), 'unchanged boxes are skipped; a $0 cap asks first');
});

test('web research form: off until Gemini has a switch and a cap, safe links, Google suggestions sandboxed', async () => {
  const page = async (g) => (await kbPage('N', ed, st, {}, [], [], {}, null, 30, { providers: [{ id: 'gemini', ...g }], caps: {}, order: [] })).text();
  const off = await page({ on: false, cap: 0 });
  assert.match(off, /<form id="rs"/);
  assert.match(off, /Switch Gemini on and give it a spending cap/);
  assert.match(await page({ on: true, cap: 0 }), /Switch Gemini on and give it a spending cap/);
  const on = await page({ on: true, cap: 2 });
  assert.match(on, /counted against the Gemini spending cap/);
  for (const m of ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']) assert.ok(on.includes(`value="${m}"`), m);
  assert.match(on, /post\('\/blog-admin\/kb\/research',\{q:f\.q\.value,model:f\.model\.value\}\)/);
  assert.match(on, /if\(\/\^https:\/\.test\(s\.url\)\)/);                       // only https sources become links
  assert.match(on, /setAttribute\('sandbox','allow-popups allow-popups-to-escape-sandbox'\)/);   // no scripts, no same-origin
  assert.match(on, /rel='noopener noreferrer'/);
});

test('embedding comparison table: variants, significance and list-price costs', async () => {
  const compare = { set: 'golden', questions: 104, at: '2026-12-11T10:00:00Z', variants: [
    { id: 'main_h', variant: 'OpenAI small · hybrid (answers now)', hit1: 70, hit_rate: 95, mrr: 0.81, on_topic: 60, avg_ms: 420 },
    { id: 'alt_h', variant: 'BGE-M3 · hybrid', hit1: 75, hit_rate: 97, mrr: 0.85, on_topic: 64, median_ms: 380, better: 12, worse: 2, p: 0.013 },
    { id: 'main_a', variant: 'OpenAI small · hybrid, rerank when unsure', hit1: 74, hit_rate: 96, mrr: 0.84, on_topic: 62, median_ms: 450, reranked_pct: 23, better: 5, worse: 1, p: 0.219 },
    { id: 'main_d', variant: 'OpenAI small · hybrid, multi-part questions split', hit1: 70, hit_rate: 95, mrr: 0.81, on_topic: 61, median_ms: 640, split_pct: 8, all_parts: 75, better: 1, worse: 0, p: 1 },
    { id: 'text', variant: 'Keywords <b>only</b>', hit1: 50, hit_rate: 80, mrr: 0.6, on_topic: 40, avg_ms: 90, better: 1, worse: 20, p: 0 }],
    cost: { per_1000_searches_usd: { 'text-embedding-3-small': 0.00008, '@cf/baai/bge-m3': 0.000048 }, rerank_per_1000_searches_usd: 0.0405,
      embed_knowledge_base_usd: { 'text-embedding-3-small': 0.0021, '@cf/baai/bge-m3': 0.0013 } } };
  const h = await (await kbPage('N', ed, { ...st, compare }, {}, [], [])).text();
  assert.match(h, /Embedding comparison/);
  assert.match(h, /BGE-M3 · hybrid<\/td><td>75%<\/td><td>97%<\/td><td>0.85<\/td><td>64%<\/td><td>0.4 s<\/td><td>12 better, 2 worse <b>\(likely real\)<\/b>/);
  assert.ok(h.includes('Keywords &lt;b&gt;only&lt;/b&gt;'));
  assert.match(h, /reranks 23%/);
  assert.match(h, /splits 8%, all parts found 75%/);
  assert.match(h, /@cf\/baai\/bge-m3 \$0.000048/);
  assert.match(h, /the reranker adds \$0.04\. Embedding the whole knowledge base once: text-embedding-3-small \$0.0021 · @cf\/baai\/bge-m3 \$0.0013\. List prices/);
  const none = await (await kbPage('N', ed, st, {}, [], [])).text();
  assert.ok(!none.includes('Embedding comparison'));
});

test('unseen questions: score line apart from the main test, and a run button', async () => {
  const eval_holdout = { total: 45, passed: 40, score: 89, at: '2026-12-12T10:00:00Z', metrics: { retrieval_hit_rate: 93, factual_accuracy: 95, all_parts_answered: 71 } };
  const h = await (await kbPage('N', ed, { ...st, eval_holdout }, {}, [], [])).text();
  assert.match(h, /Unseen questions \(never used for tuning\): <b>40\/45<\/b> passed \(89%\) · right page found 93% · facts right 95% · every part of multi-part questions answered 71%/);
  assert.match(h, /id="evalh">Run unseen questions</);
  assert.match(h, /runEval\(\{set:'holdout'\},'Unseen questions: '\)/);
  assert.match(h, /runEval\(\{\},''\)/);
  const none = await (await kbPage('N', ed, st, {}, [], [])).text();
  assert.ok(!none.includes('never used for tuning'));
});

test('embedding comparison: per-language table for the multilingual set', async () => {
  const variants = [{ id: 'main_h', variant: 'OpenAI small · hybrid (answers now)', hit_rate: 90 }, { id: 'alt_h', variant: 'BGE-M3 · <i>hybrid</i>', hit_rate: 95 },
    { id: 'main_a', variant: 'rerank when unsure', hit_rate: 91 }];
  const by_language = { ar: { main_h: { hit1: 40, hit_rate: 70, mrr: 0.5 }, alt_h: { hit1: 60, hit_rate: 92, mrr: 0.7 } }, en: { main_h: { hit1: 80, hit_rate: 96, mrr: 0.9 }, alt_h: { hit1: 82, hit_rate: 97, mrr: 0.9 } } };
  const h = await (await kbPage('N', ed, { ...st, compare: { set: 'multilingual', questions: 12, variants, languages: ['ar', 'en'], by_language } }, {}, [], [])).text();
  assert.match(h, /By language/);
  assert.match(h, /<td>Arabic<\/td><td>70%<div class="muted" style="font-size:12px">top 1: 40%<\/div><\/td><td>92%<div class="muted" style="font-size:12px">top 1: 60%<\/div><\/td><\/tr>/);
  const lang = h.split('By language')[1];
  assert.ok(lang.includes('BGE-M3 · &lt;i&gt;hybrid&lt;/i&gt;') && !lang.includes('rerank when unsure'));   // main variants only, escaped
  const one = await (await kbPage('N', ed, { ...st, compare: { set: 'golden', questions: 12, variants, languages: ['en'], by_language: {} } }, {}, [], [])).text();
  assert.ok(!one.includes('By language'));
});
