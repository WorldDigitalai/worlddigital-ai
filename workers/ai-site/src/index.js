// worlddigital.ai company site (Cloudflare Worker).
// Owns the public marketing pages, blog and blog editor. Everything else (login, dashboard, /api, sign-up,
// Stripe webhooks, app assets) passes straight through to the existing worlddigital.ai app.
import { page, faqSchema, esc, SITE } from './layout.js';
import { PAGES, REDIRECTS } from './pages.js';
import { blogIndex, blogPost, feed, seedPosts } from './blog.js';
import { withPostFixes } from './desc-fix.js';
import { backfillCover, backfillRecentCovers, needsCover } from './covers.js';
import { handleAdmin, sendEmail, sha256 } from './admin.js';
import { ROBOTS, LLMS, LLMS_FULL, UPDATED } from './crawl-text.js';
import { SOCIAL_UPDATED } from './social.js';
import PAGE_DATES from '../data/page-dates.json';
import { INDEXNOW_KEY, PROD_HOSTS, isAppPath, MEDIA_PATH, EDITOR_COOKIE, cacheKey } from './routing.js';
import { backend, toolsProxy, ragAnswer, ragAnswerStream, ragFeedback, ragHandoff, askEmbed, stripeWebhook } from './tools-proxy.js';
import { ASK_WIDGET } from './ask-widget.js';
import { withTool } from './tools-widget.js';
import { humanOk } from './human.js';
import { internalAi, internalLeads } from './ai.js';
import { searchPage } from './search.js';
import { htmlToMarkdown, wantsMarkdown } from './markdown.js';
export { Store } from './store.js';
import { trackHit, ipSalt } from './analytics.js';

const RAW = new WeakSet(); // app responses we must not touch
let seeded = false;
const store = (env) => env.STORE.get(env.STORE.idFromName('site'));

// The blog's original posts ship inside the Worker. When the database is unavailable (for example Cloudflare's free daily read allowance is
// used up) these are served instead of an error page. Marked X-Fallback so they are never cached over a better copy.
const isDbDown = (e) => /Exceeded allowed rows|free tier|Durable Object/i.test(String(e && e.message));
let fallbackList = null;
function fallbackPosts() {
  if (!fallbackList) fallbackList = seedPosts().map((p) => ({ ...p, seo_title: null, cover_id: null, cover_alt: null, status: 'published', publish_at: null, updated_at: p.published_at, created_at: p.published_at,
    author: 'WorldDigital.ai Team', chars: p.body.length, body_head: p.body.slice(0, 4000), live: true })).sort((a, b) => b.published_at.localeCompare(a.published_at));
  return fallbackList;
}
const asFallback = (res) => { const h = new Headers(res.headers); h.set('X-Fallback', '1'); h.set('Cache-Control', 'no-store'); return new Response(res.body, { status: res.status, headers: h }); };

async function blogFromPosts(path, url, posts, prod) {
  if (path === '/sitemap.xml') return text(sitemap(posts), 'application/xml; charset=utf-8');
  if (path === '/sitemap.txt') return text([...sitemap(posts).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]).filter((u) => !u.includes('/media/')).join('\n') + '\n', 'text/plain; charset=utf-8');
  if (path === '/llms.txt') return text(llms(posts, false), 'text/plain; charset=utf-8');
  if (path === '/llms-full.txt') return text(llms(posts, true), 'text/plain; charset=utf-8');
  if (path === '/blog/feed.xml') return text(feed(posts), 'application/rss+xml; charset=utf-8');
  if (path === '/blog') {
    const topic = (url.searchParams.get('topic') || '').toLowerCase().replace(/[^a-z0-9-]/g, '');
    return html(blogIndex(posts, { category: topic || null, prod }), 200, 'no-store');
  }
  const slug = safeDecode(path.slice(6)).toLowerCase();
  const p = /^[a-z0-9-]+$/.test(slug) ? posts.find((x) => x.slug === slug) : null;
  return p ? html(blogPost(p, posts, { prod }), 200, 'no-store') : null;   // a post that is not bundled: honest 503, never a cached redirect
}

const staleKey = (u) => u + (u.includes('?') ? '&' : '?') + '__stale=1';
// A blog address with a broken %-escape (e.g. /blog/%E0) is not a post: '' instead of a URIError and a 500.
const safeDecode = (s) => { try { return decodeURIComponent(s); } catch { return ''; } };

async function ensureSeed(st) {
  if (seeded) return;
  await st.seed(seedPosts());
  seeded = true;
}

function withHeaders(res, prod, extra = {}) {
  const h = new Headers(res.headers);
  if (!h.has('X-Content-Type-Options')) h.set('X-Content-Type-Options', 'nosniff');
  if (!h.has('Referrer-Policy')) h.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (!h.has('X-Frame-Options')) h.set('X-Frame-Options', 'SAMEORIGIN');
  // Safe baseline that cannot break analytics or Turnstile: no plugins, no <base> hijack, no framing by other sites.
  if (!h.has('Content-Security-Policy')) h.set('Content-Security-Policy', "object-src 'none'; base-uri 'self'; frame-ancestors 'self'; upgrade-insecure-requests");
  if (!h.has('Permissions-Policy')) h.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), usb=()');
  h.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  if (!prod) h.set('X-Robots-Tag', 'noindex, nofollow');
  for (const [k, v] of Object.entries(extra)) h.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}
const html = (body, status = 200, cache = 'public, max-age=0, s-maxage=300') => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': cache } });
const text = (body, type) => new Response(body, { headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=600' } });
const redirect = (to, status = 301) => new Response(null, { status, headers: { Location: to, 'Cache-Control': status === 301 ? 'public, max-age=86400' : 'no-store' } });

function notFound(prod) {
  return html(page({
    path: '/404', title: 'Page not found | WorldDigital.ai', description: 'This page could not be found.', noindex: true, prod,
    body: `<section class="sec"><div class="wrap" style="max-width:760px"><div class="eyebrow">404</div><h1 class="h" style="font-size:44px;margin-top:10px">We couldn’t find that page.</h1>
<p class="muted" style="font-size:18px">It may have moved. Try one of these:</p><p style="display:flex;flex-wrap:wrap;gap:12px;margin-top:20px"><a class="btn red" href="/">Home</a><a class="btn ghost" href="/services">Services</a><a class="btn ghost" href="/blog">Blog</a></p></div></section>`,
  }), 404, 'no-store');
}

// The old customer app is retired. Its sign-in addresses get a clear page instead of the dead app's error.
const PORTAL = ['/login', '/signup', '/dashboard', '/account', '/forgot-password', '/reset-password', '/onboarding', '/billing', '/settings'];
function portalPage(prod) {
  return html(page({
    path: '/login', title: 'Customer portal | WorldDigital.ai', description: 'Sign-in for WorldDigital.ai customers.', noindex: true, prod, cta: false,
    body: `<section class="sec"><div class="wrap" style="max-width:760px"><div class="eyebrow">Customer portal</div><h1 class="h" style="font-size:42px;margin-top:10px">Our customer portal is being rebuilt.</h1>
<p class="muted" style="font-size:18px;line-height:1.6">Your plan, reports and billing aren’t affected. For anything you need right now, message us and we’ll reply within one business day.</p>
<p style="display:flex;flex-wrap:wrap;gap:12px;margin-top:22px"><a class="btn ghost" href="/tools">Start free</a><a class="btn ghost" href="mailto:support@worlddigital.ai">Email support@worlddigital.ai</a><a class="btn ghost" href="/help">Help center</a></p></div></section>`,
  }), 200, 'no-store');
}

const SECURITY_TXT = `Contact: mailto:support@worlddigital.ai
Expires: 2027-10-20T00:00:00.000Z
Preferred-Languages: en
Canonical: https://worlddigital.ai/.well-known/security.txt
`;

function sitemap(posts) {
  const today = new Date().toISOString().slice(0, 10);
  // Real change dates: stamping every page with today teaches Google to ignore lastmod. Each page's own date moves only when
  // its content does (data/page-dates.json, kept by scripts/page-dates.mjs); /social is dated by its feed.
  const mod = (p) => (p === '/social' && SOCIAL_UPDATED ? SOCIAL_UPDATED.slice(0, 10) : PAGES[p]?.sitemap?.lastmod || PAGE_DATES[p]?.date || UPDATED);
  const img = (u) => `<image:image><image:loc>${u}</image:loc></image:image>`;
  const urls = Object.entries(PAGES).filter(([, o]) => o.sitemap !== null && !o.noindex).map(([p, o]) => `<url><loc>${SITE}${p === '/' ? '/' : p}</loc><lastmod>${mod(p)}</lastmod><changefreq>${o.sitemap?.changefreq || 'monthly'}</changefreq><priority>${o.sitemap?.priority || '0.5'}</priority>${img(`${SITE}/og.png`)}</url>`);
  urls.push(`<url><loc>${SITE}/blog</loc><lastmod>${(posts[0]?.updated_at || today).slice(0, 10)}</lastmod><changefreq>weekly</changefreq><priority>0.8</priority></url>`);
  for (const p of posts) urls.push(`<url><loc>${SITE}/blog/${p.slug}</loc><lastmod>${(p.updated_at > p.published_at ? p.updated_at : p.published_at).slice(0, 10)}</lastmod><changefreq>monthly</changefreq><priority>0.7</priority>${p.cover_id ? img(`${SITE}/media/${p.cover_id}`) : ''}</url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n${urls.join('\n')}\n</urlset>\n`;
}

function llms(posts, full) {
  const list = posts.slice(0, 40).map((p) => `- [${p.title}](${SITE}/blog/${p.slug}) — ${p.description || p.excerpt || ''}`).join('\n');
  const topics = Object.entries(PAGES).filter(([, o]) => o.keywords).map(([p, o]) => `- ${SITE}${p === '/' ? '/' : p} — ${o.keywords}`).join('\n');
  return `${full ? LLMS_FULL : LLMS}\n## Topics by page (search terms each page answers)\n${topics}\n\n## Blog posts\n${list}\n`;
}

async function pingIndexNow(env, urls) {
  if (!urls.length) return;
  try {
    await fetch('https://api.indexnow.org/indexnow', {
      method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host: 'worlddigital.ai', key: INDEXNOW_KEY, keyLocation: `${SITE}/${INDEXNOW_KEY}.txt`, urlList: urls }),
    });
  } catch (e) { console.log('IndexNow failed', e.message); }
}
async function pingNew(env) {
  const st = store(env);
  const slugs = await st.unpinged();
  if (!slugs.length) return;
  await pingIndexNow(env, [...slugs.map((s) => `${SITE}/blog/${s}`), `${SITE}/blog`, `${SITE}/sitemap.xml`]);
  await st.markPinged(slugs);
}

async function siteBackup(req, env, url) {
  const j = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  const want = env.TOOLS_API_TOKEN || '';
  const got = req.headers.get('x-internal-token') || '';
  const [a, b] = await Promise.all([sha256(want), sha256(got)]);
  if (!want || a !== b) return j({ error: 'Forbidden' }, 403);
  const part = url.searchParams.get('part') || 'data';
  const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
  const s = store(env);
  if (req.method === 'GET') return j(part === 'media' ? { offset, items: await s.exportMedia(offset, 10) } : await s.exportData());
  if (req.method === 'POST') {
    const body = await req.json().catch(() => null);
    return j(part === 'media' ? { added: await s.importMedia(body && body.items) } : { added: await s.importData(body) });
  }
  return j({ error: 'GET or POST' }, 405);
}

async function formSubmit(req, env, ctx, kind) {
  const isJson = (req.headers.get('Accept') || '').includes('json');
  const reply = (ok, message, status = 200) => isJson
    ? new Response(JSON.stringify({ ok, message }), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
    : html(page({ path: '/thanks', title: 'Thank you | WorldDigital.ai', description: message, noindex: true, body: `<section class="sec"><div class="wrap" style="max-width:720px"><h1 class="h" style="font-size:38px">${ok ? 'Thank you!' : 'Something went wrong'}</h1><p style="font-size:18px">${esc(message)}</p><p><a class="btn red" href="/">Back to home</a></p></div></section>` }), status, 'no-store');
  const url = new URL(req.url);
  const o = req.headers.get('Origin');
  if (o && o !== url.origin) return reply(false, 'Please submit the form from our website.', 403);
  let f; try { f = await req.formData(); } catch { return reply(false, 'Please fill in the form and try again.', 400); }
  if (String(f.get('company_site') || '')) return reply(true, 'Thanks! We got it.'); // honeypot: quietly ignore bots
  if (!(await humanOk(env, String(f.get('cf-turnstile-response') || ''), req.headers.get('CF-Connecting-IP') || ''))) return reply(false, 'Please complete the quick human check and try again.', 403);
  const g = (k, n = 300) => String(f.get(k) || '').trim().slice(0, n);
  const email = g('email', 200).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return reply(false, 'Please enter a valid email address.', 400);
  let data, subject, message;
  if (kind === 'contact') {
    data = { name: g('name', 120), email, company: g('company', 160), website: g('website', 200), topic: g('topic', 120), message: g('message', 4000) };
    if (!data.name || !data.topic || !data.message) return reply(false, 'Please fill in your name, topic and message.', 400);
    subject = `Contact: ${data.topic} (${data.name}${data.company ? `, ${data.company}` : ''})`;
    message = 'Thanks! Your message is on its way. We reply within one business day.';
  } else if (kind === 'waitlist') {
    data = { business: g('business', 120), email };
    if (!data.business) return reply(false, 'Please enter your business name.', 400);
    subject = `Autopilot early list: ${data.business}`;
    message = 'You’re on the early list. We’ll email you when Social & Email Autopilot opens.';
  } else {
    data = { first_name: g('first_name', 80), last_name: g('last_name', 80), email, phone: g('phone', 40), position: g('position', 120),
      experience: g('experience', 40), linkedin: g('linkedin'), portfolio: g('portfolio'), why: g('why', 3000) };
    if (!data.first_name || !data.last_name || !data.position || !data.experience || !data.why) return reply(false, 'Please fill in all the required fields.', 400);
    subject = `Job application: ${data.first_name} ${data.last_name} (${data.position})`;
    message = 'Thanks for applying! We read every application and reply within 5 business days.';
  }
  const ipHash = await sha256(`${req.headers.get('CF-Connecting-IP') || ''}|${ipSalt(env)}`);
  const ok = await store(env).addLead(kind, data, ipHash.slice(0, 32));
  if (!ok) return reply(false, 'We already received several submissions from you. Please email support@worlddigital.ai instead.', 429);
  const rows = Object.entries(data).map(([k, v]) => `<tr><td style="padding:6px 12px;color:#4A5B70">${esc(k)}</td><td style="padding:6px 12px">${esc(v)}</td></tr>`).join('');
  ctx.waitUntil(sendEmail(env, env.NOTIFY_EMAIL || 'support@worlddigital.ai', subject,
    `<div style="font-family:Arial,sans-serif;font-size:15px"><p>New website form entry from worlddigital.ai.</p><table>${rows}</table><p><a href="${SITE}/blog-admin/leads">See all entries</a></p></div>`, kind === 'contact' ? email : undefined));
  return reply(true, message);
}

async function handle(req, env, ctx) {
  const url = new URL(req.url);
  const prod = PROD_HOSTS.has(url.hostname);
  const path = url.pathname;
  const passthrough = async () => {
    if (!prod) return redirect(`${SITE}${path}${url.search}`, 302);
    const r = await fetch(req);
    RAW.add(r);
    return r;
  };

  if (path.length > 1 && path.endsWith('/') && !path.startsWith('/api/')) {
    const clean = path.replace(/\/+$/, '');
    if (PAGES[clean] || clean.startsWith('/blog')) return redirect(clean + url.search);
  }
  // Old blog subdomain (if routed here): send each post to its new address.
  if (url.hostname === 'blog.worlddigital.ai') {
    const slug = path.replace(/^\/+|\/+$/g, '').split('/').pop() || '';
    return redirect(/^[a-z0-9-]+$/.test(slug) && !/sitemap|feed|author|tag|category|wp-/.test(slug) ? `${SITE}/blog/${slug}` : `${SITE}/blog`);
  }
  // Links copied with trailing punctuation, e.g. "/murfreesboro):" from Markdown lists.
  if (/[):.,;'"\]>]+$/.test(path) && path.length > 1) {
    const clean = path.replace(/[):.,;'"\]>]+$/, '') || '/';
    if (clean !== path) return redirect(clean + url.search);
  }
  if (path === '/favicon.svg') return redirect('/icon.svg');
  const lower = path.toLowerCase();
  if (REDIRECTS[lower]) return redirect(REDIRECTS[lower] + url.search);
  if (path !== lower && (PAGES[lower] || lower.startsWith('/blog'))) return redirect(lower + url.search);

  // Paid keyword/content tools: Python API in backend/ (Cloud Run + MongoDB).
  if (lower.startsWith('/api/tools/')) return toolsProxy(req, env, url);
  // Public knowledge API (answers from our own pages, with sources): docs/rag.md
  if (lower === '/api/rag/answer') return ragAnswer(req, env);
  if (lower === '/api/rag/answer-stream') return ragAnswerStream(req, env);
  if (lower === '/api/rag/feedback') return ragFeedback(req, env);
  if (lower === '/api/rag/handoff') return ragHandoff(req, env, async (d) => {
    // also a form entry + the usual notification email, so a question hand-off is handled like any other lead
    const ipHash = await sha256(`${req.headers.get('CF-Connecting-IP') || ''}|${ipSalt(env)}`);
    if (!(await store(env).addLead('question', { email: d.email, question: d.question }, ipHash.slice(0, 32)))) return;
    ctx.waitUntil(sendEmail(env, env.NOTIFY_EMAIL || 'support@worlddigital.ai', 'Question from the site search: please email back',
      `<div style="font-family:Arial,sans-serif;font-size:15px"><p>A visitor asked the AI a question and wants an email reply.</p><p><b>Email:</b> ${esc(d.email)}<br><b>Question:</b> ${esc(d.question)}</p><p><a href="${SITE}/blog-admin/leads">See all entries</a></p></div>`, d.email));
  });
  // Client "Ask AI" widget: script + its API (keyed per customer, see src/ask-widget.js)
  if (lower === '/ask.js') return new Response(ASK_WIDGET, { headers: { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=3600', 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin', 'X-Content-Type-Options': 'nosniff' } });
  const ask = /^\/api\/ask\/(answer|info|feedback|handoff)$/.exec(lower);
  if (ask) return askEmbed(req, env, ask[1]);
  if (lower === '/api/stripe/webhook') return stripeWebhook(req, env);
  // Workers AI for the knowledge base (embeddings, reranking): backend only, token-checked (src/ai.js)
  if (lower === '/api/internal/ai') return internalAi(req, env);
  // Recent form entries for the owner's MCP server (backend only, token-checked; docs/mcp.md)
  if (lower === '/api/internal/leads') return internalLeads(req, env, store(env));

  // Old customer app: retired. LEGACY_APP=1 sends these addresses to it again.
  const legacy = env.LEGACY_APP === '1';
  if (isAppPath(lower)) {
    if (legacy) return passthrough();
    if ((req.method === 'GET' || req.method === 'HEAD') && PORTAL.some((p) => lower === p || lower.startsWith(`${p}/`))) return portalPage(prod);
    if (lower.startsWith('/api/')) return new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    return notFound(prod);
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    if (path === '/search') return searchPage(req, env, url, ctx, prod);
    if (path === '/ask-preview') {  // preview of a customer's "Ask AI" widget (linked from the admin)
      const key = /^[0-9a-f]{32}$/.test(url.searchParams.get('key') || '') ? url.searchParams.get('key') : '';
      const body = `<section class="sec"><div class="wrap" style="max-width:760px"><h1 class="h" style="font-size:34px">Ask AI widget preview</h1>
<p style="font-size:17px;line-height:1.65;color:#33445A">${key ? 'This is how the widget looks on a website. Use the “Ask AI” button in the corner of this page: it answers from that customer’s knowledge base only.' : 'This preview link is missing its key. Open it from the knowledge base admin.'}</p></div></section>
${key ? `<script src="/ask.js" data-key="${key}" async></script>` : ''}`;
      return new Response(page({ path: '/ask-preview', title: 'Ask AI widget preview | WorldDigital.ai', description: 'Preview of the Ask AI website widget.', noindex: true, body, cta: false, tools: false, prod }),
        { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });
    }
    if (PAGES[path]) {
      // Paid tools show only once the Python API is configured (TOOLS_API_URL).
      const o = PAGES[path].tool && env.TOOLS_API_URL ? { ...PAGES[path], body: withTool(PAGES[path].body, PAGES[path].tool) } : PAGES[path];
      const schema = [].concat(o.schema || []);
      const faq = faqSchema(o.body);
      if (faq) schema.push(faq);
      return html(page({ ...o, path, schema, prod }));
    }
    if (path === '/robots.txt') return text(prod ? ROBOTS : 'User-agent: *\nDisallow: /\n', 'text/plain; charset=utf-8');
    if (path === `/${INDEXNOW_KEY}.txt`) return text(INDEXNOW_KEY, 'text/plain; charset=utf-8');
    if (path === '/.well-known/security.txt' || path === '/security.txt') return text(SECURITY_TXT, 'text/plain; charset=utf-8');
    // Merged blog topic: the old "AI & Marketing" topic page moves to "AI Marketing".
    if (path === '/blog' && url.searchParams.get('topic') === 'ai-and-marketing') return redirect('/blog?topic=ai-marketing');
    if (['/sitemap.xml', '/sitemap.txt', '/llms.txt', '/llms-full.txt', '/blog', '/blog/feed.xml'].includes(path) || path.startsWith('/blog/')) {
      let st, posts, fb = false;
      try { st = store(env); await ensureSeed(st); posts = (await st.listPosts()).map(withPostFixes); }
      catch (e) { if (!isDbDown(e)) throw e; console.log('database unavailable, serving the bundled posts:', String(e.message).slice(0, 120)); fb = true; posts = fallbackPosts(); }
      if (fb) {
        const r = await blogFromPosts(path, url, posts, prod);
        if (r) return asFallback(r);
        throw new Error('database unavailable and this page is not bundled: Exceeded allowed rows read');   // the catch below tries the spare cached copy, then answers 503
      }
      if (path === '/sitemap.xml') return text(sitemap(posts), 'application/xml; charset=utf-8');
      if (path === '/sitemap.txt') return text([...sitemap(posts).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]).filter((u) => !u.includes('/media/')).join('\n') + '\n', 'text/plain; charset=utf-8');
      if (path === '/llms.txt') return text(llms(posts, false), 'text/plain; charset=utf-8');
      if (path === '/llms-full.txt') return text(llms(posts, true), 'text/plain; charset=utf-8');
      if (path === '/blog/feed.xml') return text(feed(posts), 'application/rss+xml; charset=utf-8');
      if (path === '/blog') {
        const topic = (url.searchParams.get('topic') || '').toLowerCase().replace(/[^a-z0-9-]/g, '');
        return html(blogIndex(posts, { category: topic || null, prod }), 200, 'public, max-age=0, s-maxage=60');
      }
      const slug = safeDecode(path.slice(6)).toLowerCase();
      if (!/^[a-z0-9-]+$/.test(slug)) return redirect('/blog'); // old WordPress addresses (tags, feeds, sitemaps)
      const p = withPostFixes(await st.getPost(slug));
      if (p?.redirect) return redirect(`/blog/${p.redirect}`);
      if (!p) return redirect('/blog'); // retired post from the old site: the blog, not a dead end
      if (!p.live) {
        // An archived duplicate: send visitors and crawlers to the post that was kept.
        const kept = /-archived(-\d+)?$/.test(slug) ? await st.getPost(slug.replace(/-archived(-\d+)?$/, '')) : null;
        if (kept?.redirect) return redirect(`/blog/${kept.redirect}`);
        return notFound(prod);
      }
      // A recent post without a cover: make one in the background (at most once every 30 minutes per post).
      if (needsCover(p)) ctx.waitUntil(backfillCover(env, st, p, { throttleMinutes: 30 })
        .catch((e) => console.log('cover:', String((e && e.message) || e).slice(0, 160))));
      return html(blogPost(p, posts, { prod }), 200, 'public, max-age=0, s-maxage=60');
    }
    const media = MEDIA_PATH.exec(path);
    if (media) {
      const m = await store(env).getMedia(media[1]);
      if (!m) return new Response('Not found', { status: 404 });
      // Browsers keep a file for a year; the edge cache (s-maxage) for a day, so a removed file stops being served.
      return new Response(m.bytes, { headers: { 'Content-Type': m.type, 'Cache-Control': 'public, max-age=31536000, s-maxage=86400, immutable', 'Content-Security-Policy': "default-src 'none'" } });
    }
  }

  if (path === '/blog-admin' || path.startsWith('/blog-admin/')) {
    const st = store(env);
    await ensureSeed(st);
    return handleAdmin(req, env, url, st, ctx, { pingNow: () => pingNew(env), prod });
  }
  if (req.method === 'POST' && path === '/api/site/waitlist') return formSubmit(req, env, ctx, 'waitlist');
  if (req.method === 'POST' && path === '/api/site/apply') return formSubmit(req, env, ctx, 'apply');
  if (req.method === 'POST' && path === '/api/site/contact') return formSubmit(req, env, ctx, 'contact');
  // Backup (backup.yml): GET ?part=data | ?part=media&offset=N; POST the same to restore (adds missing rows only).
  // Needs the backend token; sign-in secrets and sessions are never included.
  if (path === '/api/site/backup') return siteBackup(req, env, url);
  // The Mercury plan sign-up was retired (SEO plan is paid by Stripe link): answer 410 Gone.
  if (path === '/api/site/plan') return new Response(JSON.stringify({ ok: false, message: 'This sign-up has moved. See https://worlddigital.ai/ai-seo-pricing.' }), { status: 410, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

  // Anything else: our own 404 (the old app only when LEGACY_APP=1).
  if (prod && legacy) return passthrough();
  return notFound(prod);
}

// Emails the owner when the tools API stops answering: at most one email every 6 hours (the check runs every 15 minutes).
async function alertOwner(env, detail) {
  console.log('tools API:', detail);
  try {   // at most one email every 6 hours, remembered by the Cache API (the check runs every 15 minutes)
    const key = new Request('https://worlddigital.ai/__alerts/tools-api');
    if (await caches.default.match(key)) return;
    await caches.default.put(key, new Response('sent', { headers: { 'Cache-Control': 'max-age=21600' } }));
  } catch (e) { console.log('alert throttle unavailable:', String((e && e.message) || e).slice(0, 120)); }
  const to = String(env.ADMIN_EMAILS || '').split(',').map((x) => x.trim()).filter(Boolean)[0];
  if (!to) return;
  await sendEmail(env, to, 'worlddigital.ai: the tools API is not responding',
    `<p style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6">${esc(detail)}</p>` +
    '<p style="font-family:Arial,sans-serif;font-size:14px;line-height:1.6;color:#4A5B70">The check runs every 15 minutes and sends at most one of these emails every 6 hours. Check the Cloud Run service worlddigital-ai-api and the latest Deploy tools API run in GitHub.</p>').catch(() => {});
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const prod = PROD_HOSTS.has(url.hostname);
    if (url.hostname === 'www.worlddigital.ai') return redirect(`${SITE}${url.pathname}${url.search}`);
    // Edge cache for pages built from the blog database (blog, sitemap, llms.txt, feed): crawlers get them
    // without a database round trip. Signed-in editors (their sign-in cookie; analytics cookies don't count) always
    // get a fresh copy. The key leaves out query parameters the pages don't use (see cacheKey).
    const isMedia = MEDIA_PATH.test(url.pathname);
    const cacheable = prod && req.method === 'GET' && !EDITOR_COOKIE.test(req.headers.get('Cookie') || '') && !wantsMarkdown(req) &&
      (/^\/blog(\/|$)/.test(url.pathname) || ['/sitemap.xml', '/sitemap.txt', '/llms.txt', '/llms-full.txt'].includes(url.pathname) ||
       // static marketing pages (same HTML for everyone): served from the edge for 5 minutes, like the blog
       (!!PAGES[url.pathname] && !PAGES[url.pathname].noindex) ||
       // images and videos never change at their address (kept at the edge for a day, see the /media route)
       isMedia);
    const key = cacheKey(url);
    const cache = caches.default;
    if (cacheable) {
      const hit = await cache.match(key);
      if (hit) { if (prod) trackHit(req, env, ctx, url, hit, store); return hit; }
    }
    try {
      const res = await handle(req, env, ctx);
      // Responses from the app pass through unchanged.
      if (RAW.has(res)) return res;
      let out = withHeaders(res, prod);
      // AI agents asking for Markdown get the same page as clean Markdown.
      if (wantsMarkdown(req) && out.status === 200 && (out.headers.get('Content-Type') || '').startsWith('text/html')) {
        const src = await out.text(), cc = out.headers.get('Cache-Control') || '';
        const h = { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': /no-store|private/.test(cc) ? cc : 'public, max-age=0, s-maxage=300', Vary: 'Accept' };
        // A page kept out of search (robots meta tag or header) stays out as Markdown too: the meta tag is not in the Markdown.
        const meta = /<meta name="robots" content="([^"]*noindex[^"]*)"/i.exec(src);
        const robots = out.headers.get('X-Robots-Tag') || (meta ? meta[1] : '');
        if (robots) h['X-Robots-Tag'] = robots;
        out = withHeaders(new Response(htmlToMarkdown(src, url.origin + url.pathname), { headers: h }), prod);
        return out;
      }
      const isFb = out.headers.get('X-Fallback') === '1';
      if (cacheable && out.status === 200 && !isFb) ctx.waitUntil(cache.put(key, out.clone()));
      if (cacheable && !isMedia && out.status === 200 && !isFb) {   // a day-long spare copy, used only if the database is down (see the catch below)
        const c = out.clone(), h = new Headers(c.headers); h.set('Cache-Control', 'public, max-age=86400'); h.delete('Set-Cookie');
        ctx.waitUntil(cache.put(staleKey(key), new Response(c.body, { status: 200, headers: h })));
      }
      if (prod && !isFb) trackHit(req, env, ctx, url, out, store);
      return out;
    } catch (e) {
      console.log('error', e.stack || e.message);
      if (cacheable) {   // visitors still get the last good copy of the page while the database is unavailable
        const old = await cache.match(staleKey(key));
        if (old) { const h = new Headers(old.headers); h.set('X-Served-Stale', '1'); h.set('Cache-Control', 'no-store'); return new Response(old.body, { status: 200, headers: h }); }
      }
      if (isDbDown(e)) {   // the database is over its allowance: say so honestly, and tell crawlers to come back
        const r = withHeaders(html('<!doctype html><title>Back soon</title><p style="font-family:sans-serif;padding:40px">This page is temporarily unavailable. Please try again in a few minutes, or email support@worlddigital.ai.</p>', 503, 'no-store'), prod);
        r.headers.set('Retry-After', '300'); return r;
      }
      return withHeaders(html('<!doctype html><title>Error</title><p style="font-family:sans-serif;padding:40px">Something went wrong. Please try again in a moment, or email support@worlddigital.ai.</p>', 500, 'no-store'), prod);
    }
  },
  async scheduled(event, env, ctx) {
    if (event.cron === '*/15 * * * *') {   // only the collector runs on this schedule
      ctx.waitUntil(backend(env, 'POST', '/api/admin/collect', {}, 120000)
        .then((r) => { if (!r.ok) return alertOwner(env, `The data collector answered with status ${r.status}.`); })
        .catch((e) => alertOwner(env, `The data collector could not be reached (${String((e && e.message) || e).slice(0, 120)}).`)));
      return;
    }
    if (env.PING_SEARCH === '1') ctx.waitUntil(pingNew(env));
    ctx.waitUntil(Promise.resolve(store(env).pruneHits()).catch((e) => console.log('prune hits', e.message)));
    ctx.waitUntil(store(env).autopilotTick().catch((e) => console.log('autopilot tick', e.message)));
    ctx.waitUntil(backfillRecentCovers(env, store(env)).catch((e) => console.log('cover job:', String((e && e.message) || e).slice(0, 160))));
  },
};

