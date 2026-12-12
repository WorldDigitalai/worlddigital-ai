import { backend } from './tools-proxy.js';
// Private blog editor at /blog-admin. One-time email sign-in links, only for ADMIN_EMAILS.
import { esc, CSS, SITE } from './layout.js';
import { mdToHtml } from './md.js';
import { blogPost } from './blog.js';
import { humanOk, widget } from './human.js';
import { AI_CSS, aiPanelHtml, aiPanelClient, TYPES } from './ai-panel.js';

import analyticsClient from './analytics-client.txt';
const COOKIE = '__Host-wd_editor';
const SESSION_MS = 7 * 86400e3;
const LINK_MS = 20 * 60e3;
const MAX_IMAGE = 1900 * 1024;
const IMAGE_TYPES = ['image/webp', 'image/jpeg', 'image/png', 'image/gif'];

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export const sha256 = async (s) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const randomToken = () => { const b = new Uint8Array(32); crypto.getRandomValues(b); return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
async function hmac(key, msg) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(msg)));
}
const getCookie = (req, name) => {
  const c = req.headers.get('Cookie') || '';
  for (const part of c.split(/;\s*/)) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === name) { try { return decodeURIComponent(part.slice(i + 1)); } catch { return null; } }   // a broken %-escape: no cookie, not a 500
  }
  return null;
};
const admins = (env) => String(env.ADMIN_EMAILS || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);

function headers(nonce, extra = {}, ts = false) {
  const tsSrc = ts ? ' https://challenges.cloudflare.com' : '';
  return {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow',
    'Content-Security-Policy': `default-src 'self'; script-src 'nonce-${nonce}'${tsSrc}; frame-src${tsSrc || " 'none'"}; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'${tsSrc}; frame-ancestors 'none'; form-action 'self'; base-uri 'none'`,
    'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff', ...extra,
  };
}
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

function shell(title, body, nonce, script = '', ts = false) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Blog editor · WorldDigital.ai</title><meta name="robots" content="noindex, nofollow"><link rel="icon" href="/icon.svg" type="image/svg+xml">

${ts ? `<script nonce="${nonce}" src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>` : ''}<style>${CSS}
.ad-top{background:#0E1A2B;color:#fff}.ad-top a{color:#fff;text-decoration:none;font-weight:600}.ad-top .wrap{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:60px;flex-wrap:wrap}
.ad-top button{background:none;border:1px solid #33506F;color:#fff;border-radius:10px;padding:8px 12px;font:inherit;cursor:pointer}
.ed{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:24px;align-items:start}@media(max-width:1000px){.ed{grid-template-columns:1fr}}
.tool{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0}.tool button{min-height:38px;padding:6px 10px;border:1px solid #B9C7D8;background:#fff;border-radius:8px;font:inherit;font-size:14px;cursor:pointer;font-weight:600}
#body{min-height:520px;font-family:'IBM Plex Mono',ui-monospace,monospace;font-size:14.5px;line-height:1.6}
.count{font-size:13px;color:#4A5B70;font-weight:500;float:right}.count.over{color:#B42318;font-weight:700}
.serp{border:1px solid #DCE5EF;border-radius:12px;padding:14px;background:#fff;margin-top:10px}.serp .t{color:#1A0DAB;font-size:19px;line-height:1.3}.serp .u{color:#0D652D;font-size:14px}.serp .d{color:#4D5156;font-size:14px;margin-top:4px}
.bar{position:sticky;bottom:0;background:#fff;border-top:1px solid #DCE5EF;padding:12px 0;z-index:10;margin-top:24px}.bar .wrap{display:flex;flex-wrap:wrap;gap:10px;align-items:center}
.status{font-weight:700;font-size:14px;padding:4px 10px;border-radius:99px;background:#EEF2F7}.status.published{background:#DCFCE7;color:#14532D}.status.scheduled{background:#FEF3C7;color:#92400E}
.msg{font-weight:600}.msg.err{color:#B42318}.msg.ok{color:#15803D}
.list td,.list th{padding:12px 10px;border-bottom:1px solid #DCE5EF;text-align:left;vertical-align:top}.list{width:100%;border-collapse:collapse;background:#fff;border-radius:14px;overflow:hidden}
.cover-prev{max-width:100%;border-radius:12px;margin-top:10px;display:block}
.pv{background:#F4F8FC;border:1px solid #DCE5EF;border-radius:16px;padding:22px;position:sticky;top:12px;max-height:calc(100vh - 120px);overflow:auto}
${AI_CSS}
</style></head><body>${body}${script ? `<script nonce="${nonce}">${script}</script>` : ''}</body></html>`;
}

function topbar(email, csrf) {
  return `<div class="ad-top"><div class="wrap"><a href="/blog-admin">WorldDigital.ai · Blog editor</a>
<div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap"><a href="/blog" target="_blank" rel="noopener">View blog ↗</a><a href="/blog-admin/analytics">Analytics</a><a href="/blog-admin/leads">Form entries</a><a href="/blog-admin/kb">Knowledge base</a><span style="color:#C9D6E6;font-size:14px">${esc(email)}</span>
<form method="post" action="/blog-admin/logout" style="margin:0"><input type="hidden" name="csrf" value="${esc(csrf)}"><button type="submit">Sign out</button></form></div></div></div>`;
}

// Subjects and reply-to addresses can carry what a visitor typed into a form: one line only, and a plain address or none.
const oneLine = (s, n = 200) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const plainAddress = (s) => (/^[A-Za-z0-9._%+'-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/.test(String(s || '')) ? String(s) : '');
async function sendEmail(env, to, subject, html, replyTo) {
  if (!env.RESEND_API_KEY) { console.log('No RESEND_API_KEY; sign-in link not emailed.'); return false; }
  const reply = plainAddress(replyTo);
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST', headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: env.MAIL_FROM || 'WorldDigital.ai <login@worlddigital.ai>', to: [to], subject: oneLine(subject), html, ...(reply ? { reply_to: reply } : {}) }),
  });
  if (!r.ok) console.log('Resend error', r.status, (await r.text()).slice(0, 300));
  return r.ok;
}
export { sendEmail };

async function currentEditor(env, store, req) {
  const tok = getCookie(req, COOKIE);
  if (!tok) return null;
  const hash = await sha256(tok);
  const email = await store.getSession(hash);
  if (!email || !admins(env).includes(email)) return null;
  const csrf = await hmac(await store.secret(), `csrf:${hash}`);
  return { email, hash, csrf };
}

function sameOrigin(req, url) {
  const o = req.headers.get('Origin');
  if (o) return o === url.origin;
  const r = req.headers.get('Referer');
  return !!r && r.startsWith(url.origin + '/');
}

const NEXT_RE = /^\/blog-admin\/mcp\?req=[A-Za-z0-9_-]{10,80}$/;   // the only place sign-in may return to

function loginPage(nonce, { sent = false, error = '', notice = '' } = {}) {
  const body = `<main class="wrap" style="max-width:480px;padding-top:70px;padding-bottom:70px"><div class="card">
<div class="eyebrow">WorldDigital.ai</div><h1 class="h" style="font-size:28px;margin-top:8px">Blog editor</h1>
${sent ? `<p style="line-height:1.6">If that email can use the editor, a sign-in link is on its way. It works once and expires in 20 minutes.</p><p><a href="/blog-admin">Use a different email</a></p>`
  : `<p class="muted">We’ll email you a one-time sign-in link. No password needed.</p>
${error ? `<p class="msg err" role="alert">${esc(error)}</p>` : ''}${notice ? `<p class="msg ok" role="status">${esc(notice)}</p>` : ''}
<form method="post" action="/blog-admin/login"><label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" required>
${widget()}<button class="btn red" type="submit" style="width:100%;margin-top:16px">Email me a sign-in link</button></form>`}
</div></main>`;
  return new Response(shell('Sign in', body, nonce, '', true), { headers: headers(nonce, {}, true) });
}

function fmt(iso) { return iso ? new Date(iso).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Chicago' }) : ''; }

function dashboard(nonce, ed, posts, flash) {
  const rowsHtml = posts.map((p) => {
    const st = p.live ? 'published' : p.status;
    const when = p.live ? `Live since ${fmt(p.published_at)}` : p.status === 'scheduled' ? `Goes live ${fmt(p.publish_at)}` : `Edited ${fmt(p.updated_at)}`;
    return `<tr><td><a href="/blog-admin/edit/${encodeURIComponent(p.slug)}" style="font-weight:700">${esc(p.title)}</a><div class="muted" style="font-size:13.5px">/blog/${esc(p.slug)}</div></td>
<td><span class="status ${st}">${st === 'published' ? 'Live' : st === 'scheduled' ? 'Scheduled' : 'Draft'}</span></td><td class="muted" style="font-size:14px">${esc(p.category || '')}</td><td class="muted" style="font-size:14px">${esc(when)}</td>
<td>${p.live ? `<a href="/blog/${encodeURIComponent(p.slug)}" target="_blank" rel="noopener">View ↗</a>` : `<a href="/blog-admin/preview/${encodeURIComponent(p.slug)}" target="_blank" rel="noopener">Preview ↗</a>`}</td></tr>`;
  }).join('');
  const body = `${topbar(ed.email, ed.csrf)}<main class="wrap" style="padding-top:36px;padding-bottom:60px">
<div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px"><h1 class="h" style="font-size:32px">Posts</h1><a class="btn red" href="/blog-admin/new">+ New post</a></div>
${flash ? `<p class="msg ok" role="status">${esc(flash)}</p>` : ''}
<div style="overflow-x:auto;margin-top:20px;border:1px solid #DCE5EF;border-radius:14px"><table class="list"><thead><tr><th>Title</th><th>Status</th><th>Topic</th><th>Date</th><th></th></tr></thead><tbody>${rowsHtml || '<tr><td colspan="5">No posts yet.</td></tr>'}</tbody></table></div>
</main>`;
  return new Response(shell('Posts', body, nonce), { headers: headers(nonce) });
}

function editorPage(nonce, ed, p, cats) {
  const isNew = !p;
  p = p || { title: '', slug: '', category: '', excerpt: '', seo_title: '', description: '', body: '', cover_id: '', cover_alt: '', status: 'draft' };
  const st = p.live ? 'published' : p.status;
  const localDT = (iso) => { if (!iso) return ''; const d = new Date(iso); const z = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}T${z(d.getHours())}:${z(d.getMinutes())}`; };
  const body = `${topbar(ed.email, ed.csrf)}
<main class="wrap" style="padding-top:28px">
<div style="display:flex;flex-wrap:wrap;align-items:center;gap:12px"><a href="/blog-admin">← All posts</a><h1 class="h" style="font-size:28px">${isNew ? 'New post' : 'Edit post'}</h1>
<span class="status ${st}" id="st">${st === 'published' ? 'Live' : st === 'scheduled' ? `Scheduled · ${esc(fmt(p.publish_at))}` : 'Draft'}</span></div>
<div class="ed" style="margin-top:18px">
<div>
<label for="title">Title</label><input id="title" maxlength="140" value="${esc(p.title)}" placeholder="e.g. How to rank on Google Maps in Houston">
<label for="slug">Page address <span class="muted" style="font-weight:400">worlddigital.ai/blog/…</span></label><input id="slug" maxlength="90" value="${esc(p.slug)}" pattern="[a-z0-9]+(-[a-z0-9]+)*">
<p class="muted" style="font-size:13px;margin:6px 0 0" id="slughint">${p.live ? 'This post is live. If you change the address, the old one redirects to the new one automatically.' : 'Filled in from the title. Lowercase letters, numbers and dashes.'}</p>
<div class="two"><div><label for="cat">Topic</label><input id="cat" list="cats" maxlength="40" value="${esc(p.category || '')}" placeholder="e.g. Local SEO"><datalist id="cats">${cats.map((c) => `<option value="${esc(c)}">`).join('')}</datalist></div>
<div><label for="cover">Cover photo <span class="muted" style="font-weight:400">(optional)</span></label><input id="cover" type="file" accept="image/*"></div></div>
<input type="hidden" id="cover_id" value="${esc(p.cover_id || '')}">
<div id="coverbox" ${p.cover_id ? '' : 'hidden'}><img id="coverimg" class="cover-prev" alt="Cover image preview" src="${p.cover_id ? `/media/${esc(p.cover_id)}` : ''}"><label for="cover_alt">Describe the photo (for Google and screen readers)</label><input id="cover_alt" maxlength="160" value="${esc(p.cover_alt || '')}"><button type="button" class="btn ghost" id="rmcover" style="margin-top:8px;min-height:40px">Remove photo</button></div>
<label for="excerpt">Short summary <span class="count" id="c-ex"></span></label><textarea id="excerpt" maxlength="300" style="min-height:80px" placeholder="One or two sentences under the title.">${esc(p.excerpt || '')}</textarea>
<label for="body">Post</label>
<div class="tool" role="toolbar" aria-label="Formatting">
<button type="button" data-md="h2">Heading</button><button type="button" data-md="h3">Subheading</button><button type="button" data-md="b"><b>B</b> Bold</button><button type="button" data-md="i"><i>I</i> Italic</button><button type="button" data-md="ul">• List</button><button type="button" data-md="ol">1. List</button><button type="button" data-md="q">“ Quote</button><button type="button" data-md="a">Link</button><button type="button" data-md="img">Photo</button><button type="button" data-md="tbl">Table</button>
</div>
<input type="file" id="imgfile" accept="image/*" hidden>
<textarea id="body" spellcheck="true" placeholder="Write here. Use the buttons above for headings, lists, links and photos.">${esc(p.body || '')}</textarea>
<p class="muted" style="font-size:13px" id="wc"></p>
<details style="margin-top:8px" open><summary>Google search settings</summary>
<label for="seo_title">Title on Google <span class="count" id="c-st"></span></label><input id="seo_title" maxlength="90" value="${esc(p.seo_title || '')}" placeholder="Leave empty to use the post title">
<label for="desc">Description on Google <span class="count" id="c-ds"></span></label><textarea id="desc" maxlength="200" style="min-height:80px" placeholder="What the post covers, in about 150 characters.">${esc(p.description || '')}</textarea>
<div class="serp" aria-label="Google preview"><div class="u">worlddigital.ai › blog › <span id="s-u"></span></div><div class="t" id="s-t"></div><div class="d" id="s-d"></div></div>
</details>
</div>
<div><div class="tabs" role="tablist" aria-label="Side panel"><button type="button" role="tab" data-tab="ai" aria-selected="false">✨ AI assistant</button><button type="button" role="tab" data-tab="pv" aria-selected="true">Live preview</button></div>
${aiPanelHtml()}<div class="pv" id="pvpanel" role="tabpanel"><div class="eyebrow">Live preview</div><h1 class="h" id="pv-t" style="font-size:32px;margin-top:10px"></h1><p id="pv-e" style="font-size:17px;color:#33445A"></p><div class="prose" id="pv"></div></div></div>
</div>
</main>
<div class="bar"><div class="wrap">
<button class="btn ghost" type="button" data-act="draft">${p.live ? 'Save &amp; unpublish' : p.status === 'scheduled' ? 'Save changes' : 'Save draft'}</button>
<button class="btn red" type="button" data-act="publish">${p.live ? 'Update live post' : 'Publish now'}</button>
<span style="display:inline-flex;gap:6px;align-items:center;flex-wrap:wrap"><input type="datetime-local" id="when" aria-label="Publish date and time" style="width:auto;min-height:44px" value="${esc(localDT(p.status === 'scheduled' ? p.publish_at : ''))}"><button class="btn ghost" type="button" data-act="schedule">Schedule</button></span>
${!isNew ? `<a class="btn ghost" href="${p.live ? `/blog/${esc(p.slug)}` : `/blog-admin/preview/${esc(p.slug)}`}" target="_blank" rel="noopener" id="viewlink">${p.live ? 'View live ↗' : 'Full preview ↗'}</a>` : ''}
<span class="msg" id="msg" role="status" aria-live="polite"></span>
</div></div>`;
  const script = `
window.WD_AI=${JSON.stringify({ isNew, types: TYPES }).replace(/</g, '\\u003c')};
var CSRF=${JSON.stringify(ed.csrf)}, ORIG=${JSON.stringify(isNew ? null : p.slug)}, LIVE=${p.live ? 'true' : 'false'};
var __name=function(f){return f};
var md=${mdToHtml.toString()};
var $=function(id){return document.getElementById(id)};
var dirty=false, slugEdited=${isNew ? 'false' : 'true'};
function slugify(s){return s.toLowerCase().normalize('NFKD').replace(/[\\u0300-\\u036f]/g,'').replace(/&/g,' and ').replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,80)}
function cnt(id,el,max,ideal){var n=$(el).value.length;var c=$(id);c.textContent=n+' / '+ideal;c.className='count'+(n>max?' over':'')}
function upd(){var t=$('title').value;if(!slugEdited)$('slug').value=slugify(t);
$('pv-t').textContent=t||'Your title';$('pv-e').textContent=$('excerpt').value;$('pv').innerHTML=md($('body').value);
var words=($('body').value.match(/\\S+/g)||[]).length;$('wc').textContent=words+' words · about '+Math.max(1,Math.round(words/220))+' min read';
cnt('c-st','seo_title',60,60);cnt('c-ds','desc',160,160);cnt('c-ex','excerpt',300,200);
$('s-u').textContent=$('slug').value||'…';$('s-t').textContent=($('seo_title').value||t||'Title')+' | WorldDigital.ai';$('s-d').textContent=$('desc').value||$('excerpt').value||'Add a description so Google shows the right summary.';
try{localStorage.setItem('wd-draft-'+(ORIG||'new'),JSON.stringify(data('autosave')))}catch(e){}}
['title','excerpt','body','seo_title','desc','cat','cover_alt'].forEach(function(id){var el=$(id);if(el)el.addEventListener('input',function(){dirty=true;upd()})});
$('slug').addEventListener('input',function(){slugEdited=true;dirty=true;this.value=this.value.toLowerCase().replace(/[^a-z0-9-]/g,'-');upd()});
window.addEventListener('beforeunload',function(e){if(dirty){e.preventDefault();e.returnValue=''}});
function wrapSel(a,b,ph){var ta=$('body'),s=ta.selectionStart,e=ta.selectionEnd,sel=ta.value.slice(s,e)||ph;ta.setRangeText(a+sel+b,s,e,'end');ta.focus();dirty=true;upd()}
function linePrefix(pre,ph){var ta=$('body'),s=ta.selectionStart,e=ta.selectionEnd,sel=ta.value.slice(s,e)||ph;var out=sel.split('\\n').map(function(l,i){return (typeof pre==='function'?pre(i):pre)+l}).join('\\n');var before=s>0&&ta.value[s-1]!=='\\n'?'\\n\\n':'';ta.setRangeText(before+out+'\\n',s,e,'end');ta.focus();dirty=true;upd()}
document.querySelector('.tool').addEventListener('click',function(e){var b=e.target.closest('button');if(!b)return;var k=b.getAttribute('data-md');
if(k==='h2')linePrefix('## ','Heading');if(k==='h3')linePrefix('### ','Subheading');if(k==='b')wrapSel('**','**','bold text');if(k==='i')wrapSel('*','*','italic text');
if(k==='ul')linePrefix('- ','List item');if(k==='ol')linePrefix(function(i){return (i+1)+'. '},'List item');if(k==='q')linePrefix('> ','Quote');
if(k==='a'){var u=prompt('Link address (https://…, or /page on this site)');if(u)wrapSel('[','](' + u.trim() + ')','link text')}
if(k==='tbl')linePrefix('','| Column 1 | Column 2 |\\n|---|---|\\n| Value | Value |');
if(k==='img')$('imgfile').click()});
function shrink(file){return new Promise(function(res,rej){if(file.type==='image/gif'&&file.size<${MAX_IMAGE})return res(file);var img=new Image();img.onload=function(){var max=1600,w=img.naturalWidth,h=img.naturalHeight;if(w>max){h=Math.round(h*max/w);w=max}
var c=document.createElement('canvas');c.width=w;c.height=h;c.getContext('2d').drawImage(img,0,0,w,h);var q=0.85;(function go(){c.toBlob(function(b){if(!b)return rej(new Error('This photo could not be read.'));if(b.size>${MAX_IMAGE}&&q>0.4){q-=0.15;go()}else res(b)},'image/webp',q)})()};img.onerror=function(){rej(new Error('This file is not a photo we can use.'))};img.src=URL.createObjectURL(file)})}
function upload(file,alt){say('Uploading photo…','');return shrink(file).then(function(b){var fd=new FormData();fd.append('file',b,'photo.webp');fd.append('alt',alt||'');
return fetch('/blog-admin/upload',{method:'POST',body:fd,headers:{'X-CSRF':CSRF}}).then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.error||'Upload failed');say('Photo uploaded.','ok');return j})})}).catch(function(e){say(e.message,'err');throw e})}
$('imgfile').addEventListener('change',function(){var f=this.files[0];this.value='';if(!f)return;var alt=prompt('Describe the photo in a few words (helps Google and screen readers)')||'';upload(f,alt).then(function(j){linePrefix('','!['+alt.replace(/[\\[\\]]/g,'')+']('+j.url+')')})});
$('cover').addEventListener('change',function(){var f=this.files[0];this.value='';if(!f)return;upload(f,$('cover_alt').value).then(function(j){$('cover_id').value=j.id;$('coverimg').src=j.url;$('coverbox').hidden=false;dirty=true;upd()})});
$('rmcover').addEventListener('click',function(){$('cover_id').value='';$('coverbox').hidden=true;dirty=true});
function data(act){return {originalSlug:ORIG,action:act,title:$('title').value.trim(),slug:$('slug').value.trim(),category:$('cat').value.trim(),excerpt:$('excerpt').value.trim(),body:$('body').value,
seo_title:$('seo_title').value.trim(),description:$('desc').value.trim(),cover_id:$('cover_id').value,cover_alt:$('cover_alt').value.trim(),publish_at:$('when').value?new Date($('when').value).toISOString():''}}
function say(t,k){var m=$('msg');m.textContent=t;m.className='msg '+(k||'')}
document.querySelector('.bar').addEventListener('click',function(e){var b=e.target.closest('button[data-act]');if(!b)return;var act=b.getAttribute('data-act');
if(act==='draft'&&LIVE&&!confirm('Take this post off the blog and keep it as a draft?'))return;
if(act==='publish'&&!LIVE&&!confirm('Publish this post on worlddigital.ai now?'))return;
if(act==='schedule'&&!$('when').value){say('Pick a date and time first.','err');$('when').focus();return}
var d=data(act==='draft'?(LIVE?'unpublish':'save'):(act==='publish'&&LIVE?'update':act));
document.querySelectorAll('.bar button').forEach(function(x){x.disabled=true});say('Saving…','');
fetch('/blog-admin/save',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF':CSRF},body:JSON.stringify(d)}).then(function(r){return r.json().then(function(j){return {ok:r.ok,j:j}})}).then(function(x){
document.querySelectorAll('.bar button').forEach(function(y){y.disabled=false});
if(!x.ok){say(x.j.error||'Could not save.','err');return}
dirty=false;try{localStorage.removeItem('wd-draft-'+(ORIG||'new'))}catch(e){}
location.href='/blog-admin/edit/'+encodeURIComponent(x.j.slug)+'?saved='+encodeURIComponent(x.j.message||'Saved.')}).catch(function(){document.querySelectorAll('.bar button').forEach(function(y){y.disabled=false});say('No connection. Your text is still here; try again.','err')})});
(function(){var q=new URLSearchParams(location.search).get('saved');if(q){say(q,'ok');history.replaceState(null,'',location.pathname)}
try{var s=localStorage.getItem('wd-draft-'+(ORIG||'new'));if(s){var o=JSON.parse(s);if(o.body&&o.body!==$('body').value&&confirm('You have unsaved changes from earlier on this device. Restore them?')){['title','slug','excerpt','body'].forEach(function(k){$(k).value=o[k]||''});$('cat').value=o.category||'';$('seo_title').value=o.seo_title||'';$('desc').value=o.description||'';dirty=true}}}catch(e){}
upd()})();
(${aiPanelClient.toString()})();`;
  return new Response(shell(isNew ? 'New post' : p.title, body, nonce, script), { headers: headers(nonce) });
}


// Approved-answer form pieces shared by the Knowledge base page and the Ready answers page:
// Fix Grammar button under the answer, and a searchable Source link dropdown fed by the indexed pages (server-side search).
const ANSWER_SOURCE_FIELDS = `<label for="fixans">Answer to give</label><textarea id="fixans" name="answer" rows="4" maxlength="1500" required></textarea>
<p style="margin:8px 0 0"><button type="button" id="gfix">Fix Grammar</button> <span id="gmsg" class="muted" style="font-size:14px" role="status" aria-live="polite"></span></p>
<label for="srcq">Source link (optional)</label>
<div id="srcbox" style="position:relative"><input type="text" id="srcq" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="srclist" aria-autocomplete="list" placeholder="Search or select an indexed website page ▼">
<div id="srclist" role="listbox" hidden style="position:absolute;left:0;right:0;top:100%;z-index:20;max-height:320px;overflow:auto;background:#fff;border:1px solid #DCE5EF;border-radius:12px;box-shadow:0 10px 30px rgba(15,35,70,.14);margin-top:4px"></div></div>
<input type="hidden" name="url" id="srcval">
<div id="srcmanw" hidden style="margin-top:8px"><input type="url" id="srcman" maxlength="300" placeholder="https://worlddigital.ai/…" aria-label="Manual source URL"><div id="srcerr" class="err" style="font-size:14px;margin-top:4px"></div></div>`;
const ANSWER_SOURCE_JS = String.raw`var SRCSEQ=0,SRCT=0,SRCOPT=[],SRCI=-1;
function srcKey(u){return String(u||'').trim().toLowerCase().replace(/\/+$/,'')}
function srcValid(u){if(!u||u.length>300||/\s/.test(u))return false;try{var p=new URL(u);return p.protocol==='https:'&&!!p.hostname&&p.hostname.indexOf('.')>0}catch(e){return false}}
function srcLabel(u,t){return u?(t&&t!==u?t+' — '+u:u):''}
function srcOpen(o){$('srclist').hidden=!o;$('srcq').setAttribute('aria-expanded',o?'true':'false')}
function srcShow(){var u=$('srcval').value;$('srcq').value=srcLabel(u,$('srcq').dataset.t)}
function srcPick(o){SRCI=-1;srcOpen(false);$('srcerr').textContent='';
if(o.manual){$('srcmanw').hidden=false;$('srcval').value='';$('srcq').dataset.t='';$('srcq').value='Manual URL';$('srcman').value='';$('srcman').focus();return}
$('srcmanw').hidden=true;$('srcman').value='';$('srcval').value=o.url||'';$('srcq').dataset.t=o.title||'';srcShow()}
function srcRender(pages,total,q){var box=$('srclist'),seen={},opts=[{manual:true}];box.textContent='';
if(!q)opts.push({url:'',none:true});
(pages||[]).forEach(function(p){var k=srcKey(p.url);if(!k||seen[k])return;seen[k]=1;opts.push(p)});
SRCOPT=opts;
opts.forEach(function(o,i){var d=document.createElement('div');d.setAttribute('role','option');d.dataset.i=i;d.style.cssText='padding:9px 14px;cursor:pointer;border-bottom:1px solid #EEF3F8';
if(o.manual){var a=el('div','✎ Manual URL','font-weight:600;color:#0D5EC7');d.appendChild(a);d.appendChild(el('div','Type your own https:// link','font-size:13px;color:#5B6B80'))}
else if(o.none){d.appendChild(el('div','No source link','font-weight:600'));d.appendChild(el('div','Save the answer without a link','font-size:13px;color:#5B6B80'))}
else{d.appendChild(el('div',o.title||o.url,'font-weight:600'));d.appendChild(el('div',o.url,'font-size:13px;color:#5B6B80;word-break:break-all'))}
d.onmousedown=function(e){e.preventDefault();srcPick(o)};d.onmouseover=function(){srcHi(i)};box.appendChild(d)});
if(total>(pages||[]).length)box.appendChild(el('div','Showing '+(pages||[]).length+' of '+total+'. Type to narrow the list.','padding:8px 14px;font-size:13px;color:#5B6B80'));
if(!(pages||[]).length)box.appendChild(el('div',q?'No indexed page matches “'+q+'”. Use Manual URL for another link.':'No indexed pages yet.','padding:8px 14px;font-size:13px;color:#5B6B80'));
SRCI=-1}
function srcHi(i){SRCI=i;var c=$('srclist').children;for(var k=0;k<c.length;k++)c[k].style.background=(k===i?'#EAF2FF':'')}
function srcLoad(q){var n=++SRCSEQ;post('/blog-admin/kb/insights',{action:'pages',q:q,limit:40}).then(function(x){if(n!==SRCSEQ)return;if(!x.ok){$('srclist').textContent='';$('srclist').appendChild(el('div',err(x,'Could not load the pages.'),'padding:10px 14px;color:#B42318'));SRCOPT=[{manual:true}];return}srcRender(x.j.pages,x.j.total||0,q)})}
function setSrc(url,title){url=String(url||'').trim();$('srcerr').textContent='';$('srcmanw').hidden=true;$('srcman').value='';$('srcval').value=url;$('srcq').dataset.t=title||'';srcShow();
if(url&&!title){var n=++SRCSEQ;post('/blog-admin/kb/insights',{action:'pages',q:url,limit:5}).then(function(x){if(n!==SRCSEQ||!x.ok||$('srcval').value!==url)return;var m=(x.j.pages||[]).filter(function(p){return srcKey(p.url)===srcKey(url)})[0];if(m){$('srcq').dataset.t=m.title;srcShow()}})}}
function srcOk(){var m=!$('srcmanw').hidden;if(!m)return true;var v=$('srcman').value.trim();if(!v){$('srcval').value='';return true}if(srcValid(v)){$('srcval').value=v;return true}$('srcerr').textContent='Enter a full link that starts with https:// (for example https://worlddigital.ai/tools).';$('srcman').focus();return false}
$('srcq').onfocus=function(){this.select();srcOpen(true);srcLoad('')};
$('srcq').onclick=function(){if($('srclist').hidden){srcOpen(true);srcLoad('')}};
$('srcq').oninput=function(){var q=this.value.trim();srcOpen(true);clearTimeout(SRCT);SRCT=setTimeout(function(){srcLoad(q)},180)};
$('srcq').onblur=function(){srcOpen(false);if($('srcmanw').hidden)srcShow();else if(!$('srcval').value)$('srcq').value='Manual URL'};
$('srcq').onkeydown=function(e){var k=e.key;if(k==='ArrowDown'||k==='ArrowUp'){e.preventDefault();if($('srclist').hidden){srcOpen(true);srcLoad('');return}var n=SRCOPT.length;if(!n)return;srcHi(k==='ArrowDown'?(SRCI+1)%n:(SRCI<=0?n-1:SRCI-1));var c=$('srclist').children[SRCI];if(c&&c.scrollIntoView)c.scrollIntoView({block:'nearest'})}
else if(k==='Enter'&&!$('srclist').hidden){e.preventDefault();if(SRCI>=0&&SRCOPT[SRCI])srcPick(SRCOPT[SRCI])}
else if(k==='Escape'){srcOpen(false);srcShow()}};
$('srcman').oninput=function(){var v=this.value.trim();$('srcerr').textContent='';if(!v){$('srcval').value='';return}if(srcValid(v)){$('srcval').value=v}else{$('srcval').value='';if(v.length>8||/\s/.test(v))$('srcerr').textContent='Enter a full link that starts with https://'}};
var GPREV=null;
$('gfix').onclick=function(){var a=$('fixans'),b=this,m=$('gmsg'),t=a.value.trim();m.textContent='';if(t.length<3){m.textContent='Write the answer first.';return}
var before=a.value;b.disabled=true;a.readOnly=true;a.setAttribute('aria-busy','true');b.textContent='⏳ Fixing…';m.textContent='Checking spelling and grammar…';
post('/blog-admin/kb/insights',{action:'fix-grammar',answer:before}).then(function(x){b.disabled=false;a.readOnly=false;a.removeAttribute('aria-busy');b.textContent='Fix Grammar';m.textContent='';
if(!x.ok){m.textContent=err(x,'Could not fix the grammar right now.');return}
if(!x.j.changed){m.textContent='No changes needed.';return}
a.value=x.j.text;m.textContent='Fixed. Read it through, edit if needed, then save. ';var u=el('button','Undo','margin-left:4px');u.type='button';u.onclick=function(){a.value=before;m.textContent='Original restored.'};m.appendChild(u)})};`;

function kbPage(nonce, ed, st, qs, tenants, internal, ins = {}, live = null, win = 30, prov = null) {
  const n = (v) => (v == null ? '–' : Number(v).toLocaleString('en-US'));
  const ms = (v) => (v == null ? '–' : `${(v / 1000).toFixed(1)} s`);
  const ai = (st.sites || {}).ai || {};
  const ct = st.content || {}; const sy = st.sync || {}; const us = st.usage_30d || {}; const cf = st.config || {};
  const ev = st.eval && st.eval.total ? st.eval : null; const em = (ev && ev.metrics) || {};
  const pc = (v) => (v == null ? '–' : `${v}%`);
  const idx = Object.entries(st.search_indexes || {}).map(([k, v]) => `${k === 'vector' ? 'meaning' : 'keywords'}: ${esc(v)}`).join(' · ') || 'unknown';
  const stat = (label, value, sub = '') => `<div><div class="muted" style="font-size:13px">${label}</div><div style="font-size:20px;font-weight:700">${value}</div>${sub ? `<div class="muted" style="font-size:13px">${sub}</div>` : ''}</div>`;
  const grid = (items) => `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:14px;margin-top:10px">${items.join('')}</div>`;
  const badge = (s) => `<span class="status ${s === 'ok' ? 'published' : s === 'running' ? '' : 'scheduled'}">${esc(s || '')}</span>`;
  const hist = (sy.history || []).map((r) => `<tr><td style="white-space:nowrap">${esc(fmt(r.started))}</td><td>${esc(r.mode === 'page' ? 'one page' : r.mode)}<div class="muted" style="font-size:12px">${esc(r.trigger || '')}</div></td><td>${badge(r.status)}</td>
<td>${r.mode === 'page' ? esc((r.url || '').replace('https://worlddigital.ai', '') || '/') : `${n(r.done)}/${n(r.total)} read · ${n(r.updated)} updated · ${n(r.unchanged)} unchanged`}${r.removed ? ` · ${n(r.removed)} removed` : ''}</td><td>${r.errors ? `<b style="color:#B42318">${n(r.errors)}</b>` : '0'}</td><td>${ms(r.duration_ms)}</td></tr>`).join('');
  const errs = (sy.recent_errors || []).map((e) => `<li>${esc(e)}</li>`).join('');
  const removed = (sy.removed_30d || []).map((u) => `<li>${esc(u.replace('https://worlddigital.ai', '') || '/')}</li>`).join('');
  const qrows = (qs.questions || []).slice(0, 60).map((q) => `<tr><td style="white-space:nowrap">${esc(fmt(q.at))}</td><td>${esc(q.q)}<div class="muted" style="font-size:12px">${q.channel === 'api' ? 'public API' : q.channel === 'search' ? 'site search' : q.channel === 'embed' ? 'customer widget' : 'website chat'}${q.vote === 1 ? ' · 👍' : q.vote === -1 ? ' · 👎' : ''}${q.cached ? ' · instant' : ''}</div></td><td>${q.covered ? '<span class="status published">answered</span>' : '<span class="status scheduled">not covered</span>'}</td><td style="font-size:13px">${q.top_url ? esc(q.top_url.replace('https://worlddigital.ai', '') || '/') : ''}</td></tr>`).join('');
  const trows = (tenants || []).map((t) => `<tr><td><b>${esc(t.name)}</b><div class="muted" style="font-size:13px">${esc(t.website || 'no website')}</div></td><td>${n(t.pages)} pages · ${n(t.docs)} docs · ${n(t.chunks)} chunks<div class="muted" style="font-size:13px">${n(t.questions_30d)} visitor questions in 30 days</div></td>
<td style="white-space:nowrap"><button type="button" data-t-ask="${esc(t.id)}" data-name="${esc(t.name)}">Ask</button> <button type="button" data-t-embed="${esc(t.embed_key || '')}" data-name="${esc(t.name)}" data-id="${esc(t.id)}">Website widget</button> <button type="button" data-t-doc="${esc(t.id)}" data-name="${esc(t.name)}">Add document</button> ${t.website ? `<button type="button" data-t-site="${esc(t.id)}">Re-read website</button>` : ''} <button type="button" data-t-del="${esc(t.id)}" data-name="${esc(t.name)}">Delete</button></td></tr>`).join('');
  const irows = (internal || []).map((d) => `<tr><td><b>${esc(d.title)}</b></td><td>${n(d.chunks)} chunks</td><td style="white-space:nowrap">${esc(fmt(d.updated))}</td><td><button type="button" data-i-del="${esc(d.url)}" data-name="${esc(d.title)}">Remove</button></td></tr>`).join('');
  const au = st.ai_usage_30d || {};
  const NAMES = { products_generate_keywords: 'Keyword research', products_generate_content: 'Content packs', chat_reply: 'Website chat',
    rag_answer: 'Knowledge base answers', rag_embed: 'Knowledge base embeddings', blog_ai_research: 'Blog research', blog_ai_draft: 'Blog drafts', blog_ai_social: 'Social copy',
    blog_ai_cover_image: 'Cover images', blog_video_voiceover: 'Video voice-over', blog_video_write_script: 'Video scripts' };
  const aiRows = (au.features || []).map((r) => `<tr><td>${esc(NAMES[r.feature] || r.feature.replace(/_/g, ' '))}</td><td>${n(r.calls)}</td><td>${n(r.in)}</td><td>${n(r.out)}</td><td>${r.units ? n(r.units) : ''}</td></tr>`).join('');
  const lu = live ? live.usage || {} : us, la = live ? live.ai_usage || {} : au, li = live ? live.insights || {} : ins;
  const winLabel = win === 0 ? 'today' : win === 1 ? 'last 24 hours' : `last ${win} days`;
  const pctOf = (a, b) => (b ? `${Math.round((100 * (a || 0)) / b)}%` : '–');
  const bulkN = lu.bulk_answers || 0, bulkC = lu.bulk_cached || 0, pubN = li.total != null ? (li.answered || 0) : Math.max(0, (lu.public_answers || 0) - bulkN), instN = li.total != null ? (li.instant || 0) : Math.max(0, (lu.cached_answers || 0) - bulkC), fbN = la.fallbacks || 0, ungN = lu.ungrounded_answers || 0;
  const mixTotal = Object.values(la.models || {}).reduce((a, c) => a + (c || 0), 0);
  const mixBars = Object.entries(la.models || {}).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([m, c]) => `<div style="display:flex;align-items:center;gap:10px;margin-top:6px;font-size:14px"><span style="width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(m.replace(/_/g, '.'))}</span><span style="flex:1;background:#EAF0F7;border-radius:6px;height:12px"><span style="display:block;height:12px;border-radius:6px;background:#1D6FDC;width:${mixTotal ? Math.max(2, Math.round((100 * c) / mixTotal)) : 0}%"></span></span><b style="width:90px;text-align:right">${n(c)} · ${pctOf(c, mixTotal)}</b></div>`).join('');
  const liveCard = `${grid([
    stat('Visitor answers', n(pubN), `${n(instN)} of them instant · from the visitor log`), stat('Instant answers', pctOf(instN, pubN), 'served from memory'),
    stat('First words', ms(lu.avg_first_words_ms), 'average, all answers'), stat('Full answer', ms(lu.avg_public_answer_ms), 'average, all public answers'),
    stat('Tests & bulk preparation', n((lu.answers || 0) + bulkN + bulkC), 'not visitors: quality tests, admin and the nightly warm-up (counted since 18 Nov)'), stat('Figures not in sources', n(ungN), 'prices or numbers to check'),
    stat('Visitor questions answered', li.total ? pctOf(li.answered, li.total) : '–', `${n(li.total)} asked${win === 0 ? ' (last 24 hours)' : ''}`), stat('Visitor ratings', `👍 ${n(li.up)} · 👎 ${n(li.down)}`)])}
<h3 class="h" style="font-size:16px;margin-top:14px">Which models are answering</h3>${mixBars || '<p class="muted">No AI calls recorded yet.</p>'}`;
  const aiTable = `<h3 class="h" style="font-size:17px;margin-top:16px">AI usage (OpenAI, last 30 days)</h3>${au.fallbacks ? `<p style="color:#B42318;font-weight:700">${n(au.fallbacks)} calls used a backup model instead of the first choice (all traffic, including tests and bulk preparation). A few are normal; a lot means the first model is failing or out of credit.</p>` : ''}
<div style="overflow-x:auto;border:1px solid #DCE5EF;border-radius:14px;margin-top:8px"><table class="list"><thead><tr><th>Feature</th><th>Calls</th><th>Input tokens</th><th>Output tokens</th><th>Images / characters</th></tr></thead><tbody>${aiRows || '<tr><td colspan="5">No AI calls recorded yet.</td></tr>'}</tbody></table></div>
<p class="muted" style="font-size:13px;margin-top:6px">Models used: ${Object.entries(au.models || {}).map(([m, c]) => `${esc(m.replace(/_/g, '.'))} (${n(c)})`).join(', ') || '–'} · total ${n(au.tokens_in)} input and ${n(au.tokens_out)} output tokens</p>`;
  const table = (head, rows, empty, cols) => `<div style="overflow-x:auto;border:1px solid #DCE5EF;border-radius:14px;margin-top:10px"><table class="list"><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows || `<tr><td colspan="${cols}">${empty}</td></tr>`}</tbody></table></div>`;
  const cut = (t, k) => (String(t || '').length > k ? String(t).slice(0, k) + '…' : String(t || ''));
  const una = (ins.unanswered || []).map((u) => `<tr><td>${esc(u.q)}<div class="muted" style="font-size:12.5px">${esc(cut(u.reply, 160))}</div></td><td>${n(u.n)}</td><td>${esc(fmt(u.last))}</td><td><button type="button" data-fix="${esc(u.q)}">Write the answer</button></td></tr>`).join('');
  const bad = (ins.rated_down || []).map((u) => `<tr><td>${esc(u.q)}<div class="muted" style="font-size:12.5px">${esc(cut(u.reply, 200))}</div></td><td>👎 ${n(u.down)} · 👍 ${n(u.up)}</td><td>${u.fixed ? '<span class="status published">answer approved</span>' : `<button type="button" data-fix="${esc(u.q)}">Write the answer</button>`}</td></tr>`).join('');
  const hand = (ins.handoffs || []).map((h) => `<tr><td style="white-space:nowrap">${esc(fmt(h.at))}</td><td><a href="mailto:${esc(h.email)}">${esc(h.email)}</a></td><td>${esc(h.q)}</td></tr>`).join('');
  const fixes = (ins.corrections || []).map((c) => `<tr><td><b>${esc(c.q)}</b><div style="font-size:14px;margin-top:4px">${esc(cut(c.answer, 260))}</div>${c.url ? `<div class="muted" style="font-size:12.5px">${esc(c.url)}</div>` : ''}</td><td style="white-space:nowrap">${esc(fmt(c.at))}</td><td><button type="button" data-unfix="${esc(c.id)}" data-name="${esc(c.q)}">Remove</button></td></tr>`).join('');
  const weeks = (ins.weeks || []).map((w) => `<tr><td style="white-space:nowrap">Week of ${esc(w.week)}<div class="muted" style="font-size:12.5px">${n(w.total)} questions</div></td><td>${(w.top || []).map((t) => `${esc(t.q)} <span class="muted">(${n(t.n)})</span>`).join('<br>')}</td></tr>`).join('');
  const cited = (ins.pages || []).map((pg) => `<tr><td>${esc(pg.url.replace('https://worlddigital.ai', '') || '/')}</td><td>${n(pg.n)}</td></tr>`).join('');
  const insightsHtml = `<h2 class="h" style="font-size:22px;margin-top:28px">Visitor questions (last 30 days)</h2>
<p class="muted">What people ask the site search and the public answer API, and how the answers did. Our own automated tests are not counted.</p>
<div class="card" style="margin-top:10px">${grid([stat('Questions', n(ins.total)), stat('Answered', n(ins.answered), ins.total ? `${Math.round(100 * (ins.answered || 0) / ins.total)}%` : ''),
    stat('Instant answers', n(ins.instant), 'from ready or approved answers'), stat('Ratings', `👍 ${n(ins.up)} · 👎 ${n(ins.down)}`), stat('Asked for an email', n((ins.handoffs || []).length))])}</div>
<p style="margin-top:12px"><a class="btn" href="/blog-admin/kb/answers">See and edit all ready answers →</a></p>
<h3 class="h" style="font-size:19px;margin-top:20px">Questions the site could not answer</h3>
<p class="muted">Each one is a page worth writing, or a question you can answer yourself below.</p>
${table(['Question', 'Asked', 'Last asked', ''], una, 'Nothing unanswered. 🎉', 4)}
<h3 class="h" style="font-size:19px;margin-top:20px">Answers rated not helpful</h3>
${table(['Question and answer given', 'Ratings', ''], bad, 'No thumbs-down ratings.', 3)}
<h3 class="h" style="font-size:19px;margin-top:20px">Visitors who asked for an email reply</h3>
<p class="muted">Also listed under Form entries, and emailed to you when they arrive.</p>
${table(['When', 'Email', 'Question'], hand, 'No requests yet.', 3)}
<h3 class="h" style="font-size:19px;margin-top:20px" id="fixh">Approved answers</h3>
<p class="muted">Write the exact answer to a question. The AI then gives it word for word, also when the question is worded a little differently.</p>
<form id="fix" class="card" style="margin-top:10px"><label>Question</label><input name="question" maxlength="300" required placeholder="e.g. Do I need an account to use the tools?">
${ANSWER_SOURCE_FIELDS}
<p style="margin-top:12px"><button class="btn" type="submit">Save approved answer</button> <span id="fmsg" class="muted"></span></p></form>
${table(['Question and approved answer', 'Saved', ''], fixes, 'No approved answers yet.', 3)}
<h3 class="h" style="font-size:19px;margin-top:20px">Top questions by week</h3>
${table(['Week', 'Most asked'], weeks, 'No questions yet.', 2)}
<h3 class="h" style="font-size:19px;margin-top:20px">Pages the answers cite most</h3>
${table(['Page', 'Times cited'], cited, 'No answers yet.', 2)}`;
  const body = `${topbar(ed.email, ed.csrf)}<main class="wrap" style="padding-top:36px;padding-bottom:60px"><h1 class="h" style="font-size:32px">Knowledge base</h1>
<p class="muted">What AI Ahmad, the blog assistant and the public answer API know about worlddigital.ai. It refreshes every night and whenever you publish, update or unpublish a post.${st.error ? ` <b style="color:#B42318">${esc(st.error)}</b>` : ''}</p>
<div class="card" style="margin-top:14px"><h2 class="h" style="font-size:20px">Content</h2>${grid([
    stat('Found in sitemap', n(ct.discovered)), stat('Website pages', n(ct.website_pages)), stat('Blog posts', n(ct.blog_posts)),
    stat('Chunks', n(ct.chunks != null ? ct.chunks : ai.chunks)), stat('Last successful sync', esc(fmt(sy.last_success) || 'never')),
    stat('Waiting to sync', n(sy.pending)), stat('Failed syncs (30 days)', n(sy.failed_30d)), stat('Embedding errors (30 days)', n(us.embed_errors))])}
<p style="margin-top:14px"><button type="button" class="btn" id="quick">Sync changed pages</button> <button type="button" class="btn ghost" id="full">Full rebuild</button> <span class="muted" style="font-size:13px">re-reads and re-embeds every page</span> <span id="smsg" class="muted"></span></p>
${errs ? `<details style="margin-top:8px"><summary>Errors in the last sync (${(sy.recent_errors || []).length})</summary><ul style="font-size:14px">${errs}</ul></details>` : ''}
${removed ? `<details style="margin-top:8px"><summary>Pages removed in the last 30 days (${(sy.removed_30d || []).length})</summary><ul style="font-size:14px">${removed}</ul></details>` : ''}</div>
<div class="card" style="margin-top:14px"><h2 class="h" style="font-size:20px">Answer quality</h2>${ev ? grid([
    stat('Test questions passed', `${n(ev.passed)}/${n(ev.total)}`, `${ev.score}% · ${esc(fmt(ev.at))}`), stat('Right page found', pc(em.retrieval_hit_rate), `rank score ${em.mrr == null ? '–' : em.mrr}`),
    stat('Right page cited', pc(em.citation_accuracy)), stat('Answer correct', pc(em.answer_accuracy)),
    stat('Facts right', pc(em.factual_accuracy), 'no made-up price or figure, right yes or no'), stat('Sentences backed by the page they cite', pc(em.claim_support), `${pc(em.claims_cited)} of sentences cite a page`),
    stat('Made-up answers', pc(em.unsupported_answer_rate), 'to questions the site does not cover'), stat('First words shown', ms(em.first_words_ms), `slowest 5%: ${ms(em.first_words_p95_ms)}`), stat('Full answer written', ms(em.avg_ms), `slowest 5%: ${ms(em.p95_ms)}`)]) : '<p class="muted">Not run yet.</p>'}
${(() => {
    const s = st.eval_sample || {}; const of = (s.sample || {}).of; const miss = s.failed || [];
    if (!s.total) return '';
    return `<p class="muted" style="margin-top:10px">Nightly sample: <b>${n(s.passed)}/${n(s.total)}</b> passed (${s.score}%)${of ? ` from the ${n(of)} questions` : ''} · ${esc(fmt(s.at))}. The full test above runs on Mondays.${miss.length ? ` Failed: ${miss.map(esc).join(' · ')}` : ''}</p>`;
  })()}
${(() => {
    const h = st.eval_holdout || {}; const hm = h.metrics || {};
    if (!h.total) return '';
    return `<p class="muted" style="margin-top:10px">Unseen questions (never used for tuning): <b>${n(h.passed)}/${n(h.total)}</b> passed (${h.score}%) · right page found ${pc(hm.retrieval_hit_rate)} · facts right ${pc(hm.factual_accuracy)}${hm.all_parts_answered != null ? ` · every part of multi-part questions answered ${pc(hm.all_parts_answered)}` : ''} · ${esc(fmt(h.at))}</p>`;
  })()}
<p style="margin-top:12px"><button type="button" class="btn" id="evalb">Run quality test</button> <button type="button" class="btn ghost" id="evalh">Run unseen questions</button> <span id="emsg" class="muted"></span></p><div id="evout"></div>${(() => {
    const cmp = st.compare || {}; const vs = cmp.variants || [];
    if (!vs.length) return '';
    const usd = (v) => (v == null ? '–' : `$${Number(v) < 0.01 ? Number(v).toPrecision(2) : Number(v).toFixed(2)}`);
    const rows = vs.map((v) => `<tr><td>${esc(v.variant)}</td><td>${pc(v.hit1)}</td><td>${pc(v.hit_rate)}</td><td>${v.mrr == null ? '–' : v.mrr}</td><td>${pc(v.on_topic)}</td><td>${ms(v.median_ms != null ? v.median_ms : v.avg_ms)}${v.reranked_pct != null ? `<div class="muted" style="font-size:12px">reranks ${v.reranked_pct}%</div>` : ''}${v.translated_pct != null ? `<div class="muted" style="font-size:12px">in English ${v.translated_pct}%</div>` : ''}${v.split_pct != null ? `<div class="muted" style="font-size:12px">splits ${v.split_pct}%${v.all_parts != null ? `, all parts found ${v.all_parts}%` : ''}</div>` : ''}</td><td>${v.better == null ? '–' : `${n(v.better)} better, ${n(v.worse)} worse${v.p != null && v.p < 0.05 ? ' <b>(likely real)</b>' : ''}`}</td></tr>`).join('');
    const c = cmp.cost || {}; const per = c.per_1000_searches_usd || {}; const kb = c.embed_knowledge_base_usd || {};
    const costs = Object.keys(per).length ? `<p class="muted" style="font-size:13px;margin-top:8px">Query embeddings per 1,000 searches: ${Object.entries(per).map(([m, v]) => `${esc(m)} ${usd(v)}`).join(' · ')}; the reranker adds ${usd(c.rerank_per_1000_searches_usd)}.${Object.keys(kb).length ? ` Embedding the whole knowledge base once: ${Object.entries(kb).map(([m, v]) => `${esc(m)} ${usd(v)}`).join(' · ')}.` : ''} List prices.</p>` : '';
    return `<h3 style="font-size:16px;margin-top:18px">Embedding comparison <span class="muted" style="font-size:13px;font-weight:400">${esc(cmp.set || 'golden')} questions · ${n(cmp.questions)} · ${esc(fmt(cmp.at))}</span></h3>
<p class="muted" style="font-size:13px;margin:4px 0 0">Right page among the six passages an answer reads. "Better/worse" counts questions where the right page ranks higher or lower than with the search answers use now.</p>
${table(['Variant', 'Top 1', 'Top 6', 'Rank score', 'On-topic passages', 'Speed', 'Against what answers use now'], rows, '', 7)}${(() => {
    // multilingual set: the right page among the six passages, per language, for the main search variants
    const bl = cmp.by_language || {}; const langs = Object.keys(bl);
    if (langs.length < 2) return '';
    const LANG = { en: 'English', es: 'Spanish', fr: 'French', ar: 'Arabic', ur: 'Urdu', hi: 'Hindi' };
    const cols = vs.filter((v) => ['main_h', 'main_hr', 'main_t', 'alt_h', 'alt_hr', 'text'].includes(v.id));
    const lrows = langs.map((lg) => `<tr><td>${esc(LANG[lg] || lg)}</td>${cols.map((v) => { const x = (bl[lg] || {})[v.id] || {}; return `<td>${pc(x.hit_rate)}${x.hit1 != null ? `<div class="muted" style="font-size:12px">top 1: ${pc(x.hit1)}</div>` : ''}</td>`; }).join('')}</tr>`).join('');
    return `<p class="muted" style="font-size:13px;margin:10px 0 0">By language: the right page among the six passages (top 6), same questions in each language.</p>${table(['Language', ...cols.map((v) => esc(v.variant))], lrows, '', cols.length + 1)}`;
  })()}${costs}`;
  })()}</div>
<div class="card" id="providers" style="margin-top:14px"><h2 class="h" style="font-size:20px">AI providers and controls</h2>
<p class="muted" style="margin:0 0 8px">Turn a provider off to stop its Knowledge Base answer-generation calls. OpenAI search embeddings are separate. The others answer instead. At least one of Cerebras, Claude and OpenAI must stay on. Changes apply within a few seconds.</p>
${prov && prov.providers ? (() => {
    const NAME = { cerebras: 'Cerebras', claude: 'Claude', openai: 'OpenAI', groq: 'Groq', huggingface: 'Hugging Face', gemini: 'Google Gemini', bulk: 'Bulk preparation', live: 'Live AI answers', archive: 'Archiving' };
    const DESC = { cerebras: 'main fast answer model', claude: 'backup answers and Fix Grammar', openai: 'backup answers and bulk preparation. Search still uses OpenAI embeddings.', groq: 'not in the live chain: switch it on only to try it in a test', huggingface: 'not in the live chain: switch it on only to try it in a test', gemini: 'not in the live chain: switch it on (and set a cap) only to try it in a test',
      bulk: 'the nightly job that writes ready answers in advance. OFF = no automatic spending on preparation.', live: 'OFF = visitors get only ready and approved answers; a new question gets a "paused" message. Admin tests still work.',
      archive: 'ON keeps the best 3,000 ready answers in search and archives the rest. OFF stops archiving and brings every archived answer back into search.' };
    const money = (v) => '$' + Number(v || 0).toFixed(2);
    const stat = (x) => { const bits = []; if (x.tripped_until) bits.push('<span style="color:#B42318;font-weight:700">paused automatically until ' + new Date(x.tripped_until * 1000).toISOString().slice(11, 16) + ' UTC after repeated failures</span>');
      if (x.nocap) bits.push(money(x.spent) + ' spent so far · no cap set'); else if (x.cap != null) bits.push(x.cap > 0 ? money(x.spent) + ' of ' + money(x.cap) + (x.unit === 'day' ? ' today' : ' in total') + ' · ' + money(x.left) + ' left' + (x.left <= 0.01 ? ' · <b style="color:#B42318">cap reached, skipped</b>' : '') : 'cap $0: never used');
      return bits.join(' · '); };
    const row = (x) => `<div style="display:flex;align-items:center;gap:14px;padding:10px 0;border-top:1px solid #EAF0F7"><button type="button" class="provsw" role="switch" aria-checked="${x.on}" data-prov="${esc(x.id)}" style="min-width:74px;padding:6px 14px;border-radius:999px;border:0;font-weight:700;cursor:pointer;color:#fff;background:${x.on ? '#12805C' : '#8A97A8'}">${x.on ? 'ON' : 'OFF'}</button><span><b>${esc(NAME[x.id] || x.id)}</b> <span class="muted" style="font-size:13px">${esc(DESC[x.id] || '')}</span><span class="muted" style="display:block;font-size:13px">${stat(x)}</span></span></div>`;
    const by = Object.fromEntries(prov.providers.map((x) => [x.id, x]));
    const caps = prov.caps || {};
    const ord = (prov.order || []).map((id, i, a) => `<div data-ord-row="${esc(id)}" style="display:flex;align-items:center;gap:8px;padding:4px 0"><b style="width:22px">${i + 1}.</b><span style="width:100px">${esc(NAME[id] || id)}</span><button type="button" class="ordb" data-ord="${esc(id)}" data-dir="-1" ${i === 0 ? 'disabled' : ''} aria-label="Move up">↑</button><button type="button" class="ordb" data-ord="${esc(id)}" data-dir="1" ${i === a.length - 1 ? 'disabled' : ''} aria-label="Move down">↓</button></div>`).join('');
    const cap = (id, label, hint) => (caps[id] == null ? '' : `<label style="display:flex;align-items:center;gap:8px;margin:6px 0;flex-wrap:wrap"><span style="width:170px">${label}</span><input type="number" min="0" max="1000" step="0.5" data-cap="${id}" data-orig="${Number(caps[id])}" value="${Number(caps[id])}" style="width:90px"><span class="muted" style="font-size:13px">${hint}</span></label>`);
    return ['cerebras', 'claude', 'openai', 'groq', 'huggingface', 'gemini'].map((id) => by[id] && row(by[id])).join('') +
      `<h3 class="h" style="font-size:16px;margin-top:16px">Which provider answers first</h3><p class="muted" style="margin:0 0 4px;font-size:13px">Falls through the list when one fails, is off or has used its cap.</p><div id="ordl">${ord}</div>
<h3 class="h" style="font-size:16px;margin-top:16px">Spending caps (US dollars)</h3>${cap('cerebras', 'Cerebras, in total', 'stops when spent')}${cap('openai', 'OpenAI, per day', 'resets each UTC day')}${cap('claude', 'Claude, in total', '0 = no limit')}${cap('groq', 'Groq, in total', 'trials only')}${cap('huggingface', 'Hugging Face, in total', 'trials only')}${cap('gemini', 'Gemini, in total', 'trials only')}<p style="margin:6px 0 0"><button type="button" class="btn" id="capsave">Save changed caps</button> <span class="muted" style="font-size:13px">only the boxes you edit are saved</span></p>
<h3 class="h" style="font-size:16px;margin-top:16px">Automatic work and answers</h3>` + ['bulk', 'live', 'archive'].map((id) => by[id] && row(by[id])).join('');
  })() : '<p class="muted">Could not load the switches.</p>'}
<p id="provmsg" class="muted" style="margin:8px 0 0"></p></div>
<div class="card" id="live" style="margin-top:14px"><h2 class="h" style="font-size:20px">Live statistics <span class="muted" style="font-size:13px;font-weight:400">${winLabel} · updates every minute · <span id="livet"></span></span></h2>
<p style="margin:0 0 10px">${[[0, 'Today'], [7, '7 days'], [30, '30 days']].map(([w, l]) => `<a class="btn" style="padding:6px 14px;${w === win ? 'font-weight:700;text-decoration:underline' : 'opacity:.75'}" href="?w=${w}#live">${l}</a>`).join(' ')}</p>${liveCard}</div>
<div class="card" style="margin-top:14px"><h2 class="h" style="font-size:20px">Use (last 30 days)</h2>${grid([
    stat('Searches', n(us.searches), `avg ${ms(us.avg_search_ms)}`), stat('Visitor answers', n(ins.answered), 'from the visitor log'), stat('Instant answers', n(ins.instant), 'visitors, from ready or approved answers'),
    stat('Answers by tests and admin', n(us.answers), `avg ${ms(us.avg_answer_ms)} · includes quality tests and bulk preparation`), stat('Chat questions', n(qs.total), `${n(qs.uncovered)} not covered`)])}
${aiTable}
<p class="muted" style="font-size:13px;margin-top:10px">Search indexes: ${idx} · Model: ${esc(cf.embedding_model || '')} (${n(cf.embedding_dims)} dimensions) · Chunks: about ${n(cf.chunk_tokens)} tokens, ${n(cf.overlap_tokens)} overlap</p></div>
<h2 class="h" style="font-size:22px;margin-top:28px">Ask the knowledge base</h2>
<form id="ask" class="card" style="margin-top:10px"><label>Question</label><input name="q" maxlength="500" required placeholder="e.g. How much is the content pack?">
<div class="two"><div><label>Search in</label><select name="scope"><option value="ai">Public website</option><option value="ai+internal">Public website + private company knowledge</option><option value="internal">Private company knowledge only</option></select></div>
<div><label>Content type</label><select name="type"><option value="">Everything</option><option value="website_page">Website pages</option><option value="product_page">Product pages</option><option value="blog_post">Blog posts</option></select></div></div>
<input type="hidden" name="tenant" value=""><p class="muted" id="askwho" style="font-size:14px;margin:6px 0 0"></p>
<p style="margin-top:12px"><button class="btn" type="submit" id="askb">Ask</button> <span id="amsg" class="muted"></span></p><div id="aout"></div></form>
<h2 class="h" style="font-size:22px;margin-top:28px">Research the web</h2>
<form id="rs" class="card" style="margin-top:10px"><label>Question</label><input name="q" maxlength="500" required placeholder="e.g. What changed in Google local search ranking this year?">
<div class="two"><div><label>Model</label><select name="model"><option value="gemini-3.8-flash">Gemini 3.8 Flash (best)</option><option value="gemini-3.5-flash-lite">Gemini 3.5 Flash-Lite</option><option value="gemini-3.1-flash-lite">Gemini 3.1 Flash-Lite (cheapest)</option></select></div></div>
<p class="muted" style="font-size:13px;margin:6px 0 0">Google Gemini searches Google and answers with links to the pages it used. Only admins see it: nothing is saved to the knowledge base or shown to visitors. ${(() => { const g = ((prov && prov.providers) || []).find((x) => x.id === 'gemini'); return g && g.on && g.cap > 0 ? 'Each question costs a few cents, counted against the Gemini spending cap.' : '<b>Switch Gemini on and give it a spending cap under AI providers to use this.</b>'; })()}</p>
<p style="margin-top:12px"><button class="btn" type="submit" id="rsb">Research</button> <span id="rsmsg" class="muted"></span></p><div id="rsout"></div></form>
<h2 class="h" style="font-size:22px;margin-top:28px">Sync history</h2>${table(['When', 'Type', 'Result', 'Pages', 'Errors', 'Time'], hist, 'No syncs yet.', 6)}
${insightsHtml}
<h2 class="h" style="font-size:22px;margin-top:28px">All recent questions (chat, search and API)</h2>
<p class="muted">Questions the knowledge base could not answer are ideas for new pages or posts. Emails and phone numbers are removed, and questions are deleted after 180 days.</p>
${table(['When', 'Question', 'Result', 'Best page'], qrows, 'No questions yet.', 4)}
<h2 class="h" style="font-size:22px;margin-top:32px">Private company knowledge</h2>
<p class="muted">Internal documents (processes, approved answers, technical notes). Only searchable here: never used by the website chat or the public API.</p>
<form id="inew" class="card" style="margin-top:10px"><label>Title</label><input name="title" maxlength="160" required placeholder="e.g. Onboarding checklist">
<label>Text</label><textarea name="text" rows="8" maxlength="200000" required placeholder="Paste the document text here"></textarea>
<p style="margin-top:12px"><button class="btn" type="submit">Add</button> <span id="imsg" class="muted"></span></p></form>
${table(['Document', 'Size', 'Added', ''], irows, 'No private documents yet.', 4)}
<h2 class="h" style="font-size:22px;margin-top:32px">Customer knowledge bases</h2>
<p class="muted">A private knowledge base per customer, built from their website and documents you add. Each one is kept separate: it never mixes with ours or with another customer's.</p>
<form id="tnew" class="card" style="margin-top:10px"><div class="two"><div><label>Customer name *</label><input name="name" required maxlength="120"></div><div><label>Website</label><input name="website" maxlength="200" placeholder="clinic.com"></div></div>
<p style="margin-top:12px"><button class="btn" type="submit">Create</button> <span id="tmsg" class="muted"></span></p></form>
${table(['Customer', 'Contents', ''], trows, 'No customers yet.', 3)}
<form id="tdoc" class="card" style="margin-top:14px;display:none"><h3 class="h" style="font-size:19px" id="tdoch">Add document</h3><label>Title</label><input name="title" maxlength="160" placeholder="e.g. Price list 2026">
<label>Text</label><textarea name="text" rows="10" maxlength="200000" required placeholder="Paste the document text here"></textarea><input type="hidden" name="tenant">
<p style="margin-top:12px"><button class="btn" type="submit">Add to knowledge base</button> <button type="button" id="tdocx">Close</button> <span id="dmsg" class="muted"></span></p></form>
<div id="temb" class="card" style="margin-top:14px;display:none"><h3 class="h" style="font-size:19px" id="tembh">Website widget</h3>
<p class="muted">Paste this line into the customer's website, just before <code>&lt;/body&gt;</code>. It adds an “Ask AI” button that answers from this customer's knowledge base only, with sources, ratings and an “email me” option. It works on the customer's own website (the one entered above) and on worlddigital.ai for previews. Limits: 30 questions a day per visitor.</p>
<textarea id="tembcode" rows="3" readonly style="font-family:ui-monospace,Menlo,monospace;font-size:13.5px"></textarea>
<p style="margin-top:12px"><button class="btn" type="button" id="tembcopy">Copy</button> <a id="tembprev" href="#" target="_blank" rel="noopener" style="margin-left:8px">Open a preview</a> <button type="button" id="tembrot" style="margin-left:8px">Replace the key</button> <button type="button" id="tembx">Close</button> <span id="embmsg" class="muted"></span></p>
<p class="muted" style="font-size:13px">Optional settings: <code>data-label="Ask us"</code>, <code>data-color="#0D5EC7"</code>, <code>data-side="left"</code>. Replacing the key turns off any copy of the old line. Email requests from this customer's visitors are stored with this knowledge base.</p></div></main>`;
  const script = `var CSRF=${JSON.stringify(ed.csrf)};function $(i){return document.getElementById(i)}
function post(u,b){return fetch(u,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF':CSRF},body:JSON.stringify(b||{})}).then(function(r){return r.json().catch(function(){return {}}).then(function(j){return {ok:r.ok,j:j}})}).catch(function(){return {ok:false,j:{error:'Network problem. Try again.'}}})}
function el(tag,txt,css){var e=document.createElement(tag);if(txt!=null)e.textContent=txt;if(css)e.style.cssText=css;return e}
function err(x,d){return (x.j&&(x.j.error||x.j.detail))||d}
function sync(full){var b1=$('quick'),b2=$('full');b1.disabled=b2.disabled=true;$('smsg').textContent='Starting…';
(function step(run){post('/blog-admin/kb/index',{full:full,run:run,batch:15}).then(function(x){if(!x.ok){b1.disabled=b2.disabled=false;$('smsg').textContent=err(x,'Sync failed.');return}var d=x.j;
$('smsg').textContent=(full?'Rebuilding: ':'Syncing: ')+d.done+' of '+d.total+' pages…';if(!d.finished)return step(d.run);
$('smsg').textContent='Done: '+d.updated+' updated, '+d.unchanged+' unchanged, '+d.removed+' removed'+(d.errors&&d.errors.length?', '+d.errors.length+' errors':'')+'.';setTimeout(function(){location.reload()},1800)})})(null)}
$('quick').onclick=function(){sync(false)};
$('full').onclick=function(){if(confirm('Re-read and re-embed every page? It takes a few minutes and costs a few cents of OpenAI usage.'))sync(true)};
(function(){var t=$('livet');function tick(){fetch(location.pathname+location.search,{credentials:'same-origin'}).then(function(r){return r.text()}).then(function(h){var d=new DOMParser().parseFromString(h,'text/html').getElementById('live');if(d&&$('live')){$('live').innerHTML=d.innerHTML;t=$('livet');}if(t)t.textContent='updated '+new Date().toLocaleTimeString();}).catch(function(){})}tick();setInterval(function(){if(!document.hidden)tick()},60000)})();
document.querySelectorAll('.provsw').forEach(function(b){b.onclick=function(){var on=b.getAttribute('aria-checked')!=='true';var msg={archive:'Turn archiving off? Every archived answer goes back into live search.',live:'Turn live AI answers off? Visitors will only get ready and approved answers.'};if(!on&&!confirm(msg[b.dataset.prov]||('Turn '+b.dataset.prov+' off? The site will stop calling it.')))return;b.disabled=true;post('/blog-admin/kb/providers',{provider:b.dataset.prov,on:on}).then(function(x){b.disabled=false;if(!x.ok){$('provmsg').textContent=err(x,'Could not change it.');return}(x.j.providers||[]).forEach(function(p){var e=document.querySelector('[data-prov="'+p.id+'"]');if(e){e.setAttribute('aria-checked',p.on);e.textContent=p.on?'ON':'OFF';e.style.background=p.on?'#12805C':'#8A97A8'}});$('provmsg').textContent='Saved.'})}});
if($('capsave'))$('capsave').onclick=function(){var caps={},zero=[];document.querySelectorAll('[data-cap]').forEach(function(i){if(i.value===''||Number(i.value)===Number(i.dataset.orig))return;caps[i.dataset.cap]=Number(i.value);if(Number(i.value)===0&&i.dataset.cap!=='claude')zero.push(i.dataset.cap)});if(!Object.keys(caps).length){$('provmsg').textContent='Nothing changed.';return}if(zero.some(function(p){return p==='cerebras'||p==='openai'})){$('provmsg').textContent='Use the OFF switch to disable Cerebras or OpenAI; their spending caps must be greater than zero.';return}if(zero.length&&!confirm('A cap of $0 stops Groq trials. Save anyway?'))return;post('/blog-admin/kb/providers',{action:'caps',caps:caps}).then(function(x){if(!x.ok){$('provmsg').textContent=err(x,'Could not save the caps.');return}$('provmsg').textContent='Caps saved.';setTimeout(function(){location.reload()},700)})};
document.querySelectorAll('.ordb').forEach(function(b){b.onclick=function(){var ids=[].map.call(document.querySelectorAll('[data-ord-row]'),function(r){return r.dataset.ordRow});var i=ids.indexOf(b.dataset.ord),k=i+Number(b.dataset.dir);if(k<0||k>=ids.length)return;var t=ids[i];ids[i]=ids[k];ids[k]=t;post('/blog-admin/kb/providers',{action:'order',order:ids}).then(function(x){if(!x.ok){$('provmsg').textContent=err(x,'Could not change the order.');return}location.reload()})}});
function runEval(body,label){$('emsg').textContent='Testing answers… one to two minutes.';post('/blog-admin/kb/eval',body).then(function(x){if(!x.ok){$('emsg').textContent=err(x,'Test failed.');return}$('emsg').textContent=label+x.j.passed+'/'+x.j.total+' passed ('+x.j.score+'%).';var o=$('evout');o.textContent='';(x.j.results||[]).filter(function(r){return !r.ok}).forEach(function(r){o.appendChild(el('div','✗ '+r.q+(r.why?' ('+r.why+')':r.missing&&r.missing.length?' (missing: '+r.missing.join(', ')+')':!r.source_ok?' (expected page not cited)':' (expected page not found)'),'font-size:14px;color:#B42318;margin-top:4px'))});setTimeout(function(){location.reload()},4000)})}
$('evalb').onclick=function(){runEval({},'')};$('evalh').onclick=function(){runEval({set:'holdout'},'Unseen questions: ')};
function showAnswer(x){var o=$('aout');o.textContent='';$('askb').disabled=false;if(!x.ok){$('amsg').textContent=err(x,'Could not answer.');return}$('amsg').textContent=x.j.covered===false?'Not covered by the knowledge base.':'';
o.appendChild(el('p',x.j.answer,'margin-top:12px;font-size:16.5px;line-height:1.6'));if(x.j.undocumented)o.appendChild(el('p','Not documented: '+x.j.undocumented,'font-size:14px;color:#92400E'));
o.appendChild(el('div','Search: '+(x.j.method||'–')+(x.j.ms!=null?' · '+(x.j.ms/1000).toFixed(1)+' s':''),'font-size:13px;color:#4A5B70'));
(x.j.sources||[]).forEach(function(s,i){var d=el('div',null,'font-size:14px;margin-top:4px');d.appendChild(el('b','['+(s.n||i+1)+'] '));if(/^https:/.test(s.url)){var a=el('a',s.title||s.url);a.href=s.url;a.target='_blank';a.rel='noopener';d.appendChild(a)}else d.appendChild(el('span',(s.title||s.url)+' (private document)'));o.appendChild(d)});
if((x.j.passages||[]).length){var det=el('details',null,'margin-top:10px');det.appendChild(el('summary','Passages found ('+x.j.passages.length+')'));x.j.passages.forEach(function(p){var b=el('div',null,'border-top:1px solid #DCE5EF;padding:8px 0;font-size:14px;white-space:pre-wrap');b.appendChild(el('b',(p.title||p.url)+(p.section&&p.section!==p.title?' › '+p.section:'')+(p.content_type?' · '+p.content_type:'')+(p.score!=null?' · '+Number(p.score).toFixed(3):'')+'\\n'));b.appendChild(document.createTextNode(p.text||''));det.appendChild(b)});o.appendChild(det)}}
$('ask').onsubmit=function(e){e.preventDefault();var f=e.target,t=f.tenant.value;$('askb').disabled=true;$('amsg').textContent='Thinking…';
var sc=f.scope.value==='ai+internal'?['ai','internal']:[f.scope.value];
(t?post('/blog-admin/kb/tenants',{action:'ask',tenant:t,q:f.q.value}):post('/blog-admin/kb/ask',{q:f.q.value,sources:sc,types:f.type.value?[f.type.value]:null})).then(showAnswer)};
$('rs').onsubmit=function(e){e.preventDefault();var f=e.target,o=$('rsout');o.textContent='';$('rsb').disabled=true;$('rsmsg').textContent='Searching the web… up to a minute.';
post('/blog-admin/kb/research',{q:f.q.value,model:f.model.value}).then(function(x){$('rsb').disabled=false;if(!x.ok){$('rsmsg').textContent=err(x,'Research failed.');return}var d=x.j;
$('rsmsg').textContent=(d.ms/1000).toFixed(1)+' s · '+d.searches+(d.searches===1?' search':' searches')+' · about $'+Number(d.cost_usd||0).toFixed(3)+' · '+d.left_today+' left today';
o.appendChild(el('p',d.answer||'No answer came back. Try rewording the question.','margin-top:12px;font-size:16.5px;line-height:1.6;white-space:pre-wrap'));
(d.sources||[]).forEach(function(s){var r=el('div',null,'font-size:14px;margin-top:4px');r.appendChild(el('b','['+s.n+'] '));if(/^https:/.test(s.url)){var a=el('a',s.title||s.url);a.href=s.url;a.target='_blank';a.rel='noopener noreferrer';r.appendChild(a)}else r.appendChild(el('span',s.title||''));o.appendChild(r)});
if((d.queries||[]).length)o.appendChild(el('div','Google searches: '+d.queries.join(' · '),'font-size:13px;color:#4A5B70;margin-top:8px'));
if(d.search_suggestions_html){var fr=document.createElement('iframe');fr.setAttribute('sandbox','allow-popups allow-popups-to-escape-sandbox');fr.title='Google Search suggestions';fr.srcdoc='<base target="_blank">'+d.search_suggestions_html;fr.style.cssText='display:block;width:100%;height:72px;border:0;margin-top:8px';o.appendChild(fr)}})};
$('inew').onsubmit=function(e){e.preventDefault();var f=e.target;$('imsg').textContent='Adding…';post('/blog-admin/kb/internal',{action:'add-doc',title:f.title.value,text:f.text.value}).then(function(x){$('imsg').textContent=x.ok?'Added ('+x.j.chunks+' chunks).':err(x,'Could not add.');if(x.ok)setTimeout(function(){location.reload()},1200)})};
document.querySelectorAll('[data-i-del]').forEach(function(b){b.onclick=function(){if(!confirm('Remove "'+b.dataset.name+'" from private company knowledge?'))return;post('/blog-admin/kb/internal',{action:'remove-doc',url:b.dataset.iDel}).then(function(x){if(x.ok)location.reload();else alert(err(x,'Could not remove.'))})}});
$('tnew').onsubmit=function(e){e.preventDefault();var f=e.target;$('tmsg').textContent='Creating…';post('/blog-admin/kb/tenants',{action:'create',name:f.name.value,website:f.website.value}).then(function(x){if(!x.ok){$('tmsg').textContent=err(x,'Could not create.');return}
if(!f.website.value){location.reload();return}$('tmsg').textContent='Created. Reading the website…';post('/blog-admin/kb/tenants',{action:'index-site',tenant:x.j.id}).then(function(y){$('tmsg').textContent=y.ok?'Done: '+y.j.pages+' pages read.':err(y,'Created, but the website could not be read.');setTimeout(function(){location.reload()},1500)})})};
document.querySelectorAll('[data-t-ask]').forEach(function(b){b.onclick=function(){var f=$('ask');f.tenant.value=b.dataset.tAsk;f.scope.disabled=f.type.disabled=true;$('askwho').textContent='Searching: '+b.dataset.name+' (customer knowledge base) · ';var r=el('a','switch back');r.href='#';r.onclick=function(e){e.preventDefault();f.tenant.value='';f.scope.disabled=f.type.disabled=false;$('askwho').textContent=''};$('askwho').appendChild(r);f.scrollIntoView({behavior:'smooth'});f.q.focus()}});
document.querySelectorAll('[data-t-doc]').forEach(function(b){b.onclick=function(){var f=$('tdoc');f.style.display='block';f.tenant.value=b.dataset.tDoc;$('tdoch').textContent='Add document for '+b.dataset.name;f.scrollIntoView({behavior:'smooth'})}});
$('tdocx').onclick=function(){$('tdoc').style.display='none'};
document.querySelectorAll('[data-fix]').forEach(function(b){b.onclick=function(){var f=$('fix');f.question.value=b.dataset.fix;$('fixh').scrollIntoView({behavior:'smooth'});f.answer.focus()}});
${ANSWER_SOURCE_JS}
$('fix').onsubmit=function(e){e.preventDefault();var f=e.target;if(!srcOk())return;$('fmsg').textContent='Saving…';post('/blog-admin/kb/insights',{action:'correct',question:f.question.value,answer:f.answer.value,url:f.url.value}).then(function(x){$('fmsg').textContent=x.ok?'Saved.':err(x,'Could not save.');if(x.ok)setTimeout(function(){location.reload()},900)})};
document.querySelectorAll('[data-unfix]').forEach(function(b){b.onclick=function(){if(!confirm('Remove the approved answer for "'+b.dataset.name+'"? The AI will answer from the website again.'))return;post('/blog-admin/kb/insights',{action:'uncorrect',id:b.dataset.unfix}).then(function(x){if(x.ok)location.reload();else alert(err(x,'Could not remove.'))})}});
function embCode(k){return '<script src="https://worlddigital.ai/ask.js" data-key="'+k+'" async><\\/script>'}
var embId='';document.querySelectorAll('[data-t-embed]').forEach(function(b){b.onclick=function(){embId=b.dataset.id;$('temb').style.display='block';$('tembh').textContent='Website widget for '+b.dataset.name;$('tembcode').value=embCode(b.dataset.tEmbed);$('tembprev').href='/ask-preview?key='+b.dataset.tEmbed;$('embmsg').textContent='';$('temb').scrollIntoView({behavior:'smooth'})}});
$('tembx').onclick=function(){$('temb').style.display='none'};
$('tembcopy').onclick=function(){var t=$('tembcode');t.select();(navigator.clipboard?navigator.clipboard.writeText(t.value):Promise.reject()).then(function(){$('embmsg').textContent='Copied.'},function(){document.execCommand('copy');$('embmsg').textContent='Copied.'})};
$('tembrot').onclick=function(){if(!confirm('Replace the key? The widget stops working on any website that still uses the old line.'))return;post('/blog-admin/kb/tenants',{action:'embed-key',tenant:embId,rotate:true}).then(function(x){if(!x.ok){alert(err(x,'Could not replace the key.'));return}$('tembcode').value=embCode(x.j.embed_key);$('tembprev').href='/ask-preview?key='+x.j.embed_key;$('embmsg').textContent='New key saved. Paste the new line into the website.'})};
$('tdoc').onsubmit=function(e){e.preventDefault();var f=e.target;$('dmsg').textContent='Adding…';post('/blog-admin/kb/tenants',{action:'add-doc',tenant:f.tenant.value,title:f.title.value,text:f.text.value}).then(function(x){$('dmsg').textContent=x.ok?'Added ('+x.j.chunks+' chunks).':err(x,'Could not add.');if(x.ok)setTimeout(function(){location.reload()},1200)})};
document.querySelectorAll('[data-t-site]').forEach(function(b){b.onclick=function(){b.disabled=true;b.textContent='Reading…';post('/blog-admin/kb/tenants',{action:'index-site',tenant:b.dataset.tSite}).then(function(x){b.textContent=x.ok?'Done: '+x.j.pages+' pages':'Failed';if(!x.ok)alert(err(x,'Could not read the website.'));else setTimeout(function(){location.reload()},1200)})}});
document.querySelectorAll('[data-t-del]').forEach(function(b){b.onclick=function(){if(!confirm('Delete the knowledge base for '+b.dataset.name+'? Everything in it is removed. This cannot be undone.'))return;post('/blog-admin/kb/tenants',{action:'delete',tenant:b.dataset.tDel}).then(function(x){if(x.ok)location.reload();else alert(err(x,'Could not delete.'))})}});`;
  return new Response(shell('Knowledge base', body, nonce, script), { headers: headers(nonce) });
}

function leadsPage(nonce, ed, leads) {
  const rowsHtml = leads.map((l) => {
    let d = {}; try { d = JSON.parse(l.data); } catch {}
    const kv = Object.entries(d).map(([k, v]) => `<div><span class="muted">${esc(k)}:</span> ${esc(v)}</div>`).join('');
    return `<tr><td style="white-space:nowrap">${esc(fmt(l.created_at))}</td><td>${l.kind === 'waitlist' ? 'Autopilot early list' : l.kind === 'contact' ? 'Contact form' : l.kind === 'plan' ? 'SEO plan sign-up' : l.kind === 'question' ? 'AI question: email back' : 'Job application'}</td><td style="font-size:14.5px">${kv}</td></tr>`;
  }).join('');
  const body = `${topbar(ed.email, ed.csrf)}<main class="wrap" style="padding-top:36px;padding-bottom:60px"><h1 class="h" style="font-size:32px">Form entries</h1>
<p class="muted">Autopilot early-list sign-ups and job applications from the website. Each one is also emailed to you.</p>
<div style="overflow-x:auto;margin-top:16px;border:1px solid #DCE5EF;border-radius:14px"><table class="list"><thead><tr><th>When</th><th>Form</th><th>Details</th></tr></thead><tbody>${rowsHtml || '<tr><td colspan="3">Nothing yet.</td></tr>'}</tbody></table></div></main>`;
  return new Response(shell('Form entries', body, nonce), { headers: headers(nonce) });
}

// The report (history) changes slowly, so it is computed at most once per TTL per range; the live strip (last 30 minutes) is small and
// refreshed every 10 s. This keeps an open Analytics tab from using up the free plan's daily database-read allowance.
const REPORT_TTL = { today: 120e3, '7d': 900e3, '30d': 1800e3, '90d': 3600e3 };
const rtCache = { t: 0, v: null }, repCache = new Map(), freshAt = new Map();
// fresh = the Refresh button: skip the cache, but at most once per 15 s per range so it cannot be used to burn the database allowance.
export async function analyticsData(store, range, now = Date.now(), fresh = false) {
  let throttled = false;
  if (fresh) {
    if (now - (freshAt.get(range) || 0) >= 15e3) { freshAt.set(range, now); repCache.delete(range); rtCache.v = null; } else throttled = true;
  }
  if (!rtCache.v || now - rtCache.t > 10e3) { rtCache.v = await store.realtime(); rtCache.t = now; }
  let c = repCache.get(range);
  if (!c || now - c.t > REPORT_TTL[range]) { c = { t: now, v: await store.report(range) }; repCache.set(range, c); }
  return { ...c.v, rt: rtCache.v, cached_s: Math.round((now - c.t) / 1000), throttled };
}

// Live visitor analytics (counted by src/analytics.js, shaped by Store.analytics, drawn by analytics-client.txt).
export function analyticsPage(nonce, ed) {
  const css = `<style>
.an{--surface:#fff;--ink:#0b0b0b;--ink2:#52514e;--muted:#7a7873;--grid:#e6e9ee;--s1:#2a78d6;--s1w:#e3eefb}
.an h2{font-size:15px;margin:0 0 10px;color:var(--ink2);font-weight:700}.an .card{background:var(--surface);border:1px solid #DCE5EF;border-radius:14px;padding:16px 18px}
.an .row{display:grid;gap:14px;margin-top:14px}.an .r2{grid-template-columns:repeat(2,minmax(0,1fr))}.an .r3{grid-template-columns:repeat(3,minmax(0,1fr))}.an .rt{grid-template-columns:minmax(0,1.4fr) minmax(0,1fr) minmax(0,1fr)}
@media(max-width:900px){.an .r2,.an .r3,.an .rt{grid-template-columns:1fr}}
.an .filters{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:14px}.an .filters button{border:1px solid #B9C7D8;background:#fff;border-radius:999px;padding:7px 14px;font:inherit;font-weight:600;cursor:pointer;color:var(--ink)}
.an .filters button[aria-pressed=true]{background:var(--s1);border-color:var(--s1);color:#fff}
.an .live{display:inline-flex;align-items:center;gap:8px;color:var(--ink2);font-size:14px;margin-left:auto}.an .dot{width:9px;height:9px;border-radius:50%;background:#12805C;box-shadow:0 0 0 0 rgba(18,128,92,.5);animation:pulse 2s infinite}
@keyframes pulse{70%{box-shadow:0 0 0 9px rgba(18,128,92,0)}100%{box-shadow:0 0 0 0 rgba(18,128,92,0)}}@media(prefers-reduced-motion:reduce){.an .dot{animation:none}}
.an .big{font-size:44px;font-weight:800;line-height:1;color:var(--ink);font-variant-numeric:tabular-nums}.an .sub{color:var(--ink2);font-size:13.5px}
.an .tiles{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;margin-top:14px}@media(max-width:700px){.an .tiles{grid-template-columns:1fr}}
.an .tile{text-align:left;font:inherit;cursor:pointer;background:var(--surface);border:1px solid #DCE5EF;border-radius:14px;padding:14px 18px;border-top:3px solid transparent}.an .tile[aria-pressed=true]{border-top-color:var(--s1);background:#fbfdff}.an .tile.static{cursor:default}
.an .tile .v{font-size:30px;font-weight:800;color:var(--ink);font-variant-numeric:tabular-nums}.an .delta{font-size:13.5px;color:var(--ink2);font-weight:600}
.an .lst{display:grid;gap:7px}.an .li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 10px;font-size:14px}.an .li .k{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ink)}.an .li .n{font-weight:700;font-variant-numeric:tabular-nums;color:var(--ink)}
.an .li .b{grid-column:1/3;height:6px;background:var(--s1w);border-radius:3px}.an .li .b i{display:block;height:6px;background:var(--s1);border-radius:3px}
.an .chart{position:relative}.an svg text{font-size:12px;fill:var(--muted)}.an .tip{position:absolute;pointer-events:none;background:#fff;border:1px solid #CBD5E1;border-radius:10px;padding:8px 10px;font-size:13px;box-shadow:0 4px 14px rgba(14,26,43,.12);min-width:150px;z-index:5}
.an .tip b{font-size:15px;color:var(--ink);font-variant-numeric:tabular-nums}.an .tip .k{color:var(--ink2)}.an .key{display:inline-block;width:14px;height:0;border-top:3px solid var(--s1);vertical-align:middle;margin-right:6px}.an .key.p{border-top:2px dashed var(--muted)}
.an .legend{font-size:13px;color:var(--ink2);margin:0 0 6px}.an .feed{display:grid;gap:6px;font-size:13.5px;max-height:260px;overflow:auto}.an .feed div{display:flex;gap:8px;justify-content:space-between}
.an .svc{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;margin-top:8px}@media(max-width:900px){.an .svc{grid-template-columns:1fr}}.an .chip{display:inline-block;font-size:12px;font-weight:700;padding:2px 9px;border-radius:99px;background:#EEF2F7;color:var(--ink2)}.an .chip.ok{background:#DCFCE7;color:#14532D}.an .chip.bad{background:#FEE4E2;color:#912018}.an .gh{margin:18px 0 0;font-size:14px;color:var(--ink2);text-transform:uppercase;letter-spacing:.04em}.an .mt{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 16px;margin-top:10px}.an .mt .v{font-size:20px;font-weight:800;font-variant-numeric:tabular-nums;color:var(--ink)}
.an table{width:100%;border-collapse:collapse;font-size:13.5px}.an th,.an td{text-align:left;padding:5px 8px;border-bottom:1px solid var(--grid)}.an details{margin-top:8px;color:var(--ink2)}
.an.stale{opacity:.6;transition:opacity .2s}.an .empty{color:var(--ink2);font-size:14px;padding:6px 0}
</style>`;
  const body = `${topbar(ed.email, ed.csrf)}<main class="wrap an" style="padding-top:30px;padding-bottom:60px"><h1 class="h" style="font-size:30px;margin:0">Analytics</h1>
<p class="muted" id="since" style="margin:6px 0 0">Loading…</p>
<div class="filters" role="group" aria-label="Date range"><button type="button" data-r="today">Today</button><button type="button" data-r="7d">Last 7 days</button><button type="button" data-r="30d">Last 30 days</button><button type="button" data-r="90d">Last 90 days</button>
<button type="button" id="refresh" style="font-weight:700">⟳ Refresh now</button><span class="live" aria-live="polite"><span class="dot"></span><span id="upd">live</span></span></div>
<div class="row rt"><div class="card"><h2>Users in the last 30 minutes</h2><div class="big" id="rtnum">–</div><div class="sub"><span id="rt5">–</span> in the last 5 minutes · users per minute</div><div class="chart" id="rtbars"></div></div>
<div class="card"><h2>Top pages right now</h2><div class="lst" id="rtpages"></div><h2 style="margin-top:14px">Where from (30 min)</h2><div class="lst" id="rtch"></div></div>
<div class="card"><h2>Latest views</h2><div class="feed" id="rtlatest"></div></div></div>
<div class="tiles" id="tiles"></div>
<div class="card" style="margin-top:14px"><div class="legend" id="legend"></div><div class="chart" id="main"></div><details><summary>Table view</summary><div id="maint" style="max-height:300px;overflow:auto"></div></details></div>
<div class="row r2"><div class="card"><h2>Pages <span class="sub" style="font-weight:400">views · visitors</span></h2><div class="lst" id="pages"></div></div><div class="card"><h2>How people found you <span class="sub" style="font-weight:400">views · visitors</span></h2><div class="lst" id="channels"></div><h2 style="margin-top:14px">Sites sending visitors <span class="sub" style="font-weight:400">views · visitors</span></h2><div class="lst" id="referrers"></div></div></div>
<div class="row r3"><div class="card"><h2>Countries <span class="sub" style="font-weight:400">views · visitors</span></h2><div class="lst" id="countries"></div></div><div class="card"><h2>Devices <span class="sub" style="font-weight:400">views · visitors</span></h2><div class="lst" id="devices"></div></div><div class="card"><h2>Browsers <span class="sub" style="font-weight:400">views · visitors</span></h2><div class="lst" id="browsers"></div></div></div>
<div class="row"><div class="card"><h2>Devices by source <span class="sub" style="font-weight:400">share of visitors per source · bar = mobile share</span></h2><div class="lst" id="devch"></div></div></div>
<h2 style="margin:26px 0 4px;font-size:20px;color:var(--ink)">Connected services</h2>
<p class="muted" id="svcnote" style="margin:0 0 10px">Numbers pulled from each provider every 15 minutes. <button type="button" id="collectnow" style="margin-left:8px">Collect now</button> <span id="collectmsg"></span></p>
<div id="svc"></div>
<p class="muted" style="margin-top:16px;font-size:13px">Counted by the site itself: no cookies, no IP addresses stored. A visitor is one person per day. Bots, prefetches and your own signed-in visits are left out, so numbers differ from Google Analytics. Times are US Central.</p></main>`;
  return new Response(shell('Analytics', css + body, nonce, `var CSRF=${JSON.stringify(ed.csrf)};\n${analyticsClient}`), { headers: headers(nonce) });
}

// Consent page for the MCP server (backend app/mcp_server.py): an AI assistant asks for read-only access; a signed-in
// admin allows or refuses. The answer goes to the backend, which returns where to send the browser.
export function mcpConsentPage(nonce, ed, req, info) {
  const bad = !info || info.error;
  const body = `${topbar(ed.email, ed.csrf)}<main class="wrap" style="max-width:620px;padding-top:48px;padding-bottom:60px"><div class="card">
<h1 class="h" style="font-size:26px">Connect an AI assistant</h1>
${bad ? `<p class="err">${esc((info && info.error) || 'This sign-in request has expired. Start again from your assistant.')}</p>` : `
<p><b>${esc(info.client_name)}</b> is asking for access to WorldDigital.ai. After you allow it, your browser returns to <b>${esc(info.redirect_host)}</b>.</p>
<p style="margin-top:12px">It will be able to <b>read</b>:</p>
<ul style="margin:8px 0 0 20px;line-height:1.7"><li>answers from the website's knowledge base</li><li>what visitors asked, and what the site could not answer</li><li>answer quality and speed</li><li>recent leads, including names, emails and messages</li></ul>
<p class="muted" style="margin-top:12px">It cannot change, send or delete anything. You are signed in as ${esc(ed.email)}. Only allow this if you started it yourself, just now, from your own assistant.</p>
<p style="margin-top:18px;display:flex;gap:10px;flex-wrap:wrap"><button class="btn red" id="allow" type="button">Allow read-only access</button> <button id="deny" type="button">Don't allow</button></p>
<p id="msg" class="muted" role="status"></p>`}</div></main>`;
  const script = bad ? '' : `var CSRF=${JSON.stringify(ed.csrf)},REQ=${JSON.stringify(req)};
function go(allow){var m=document.getElementById('msg');m.textContent='One moment…';document.getElementById('allow').disabled=document.getElementById('deny').disabled=true;
fetch('/blog-admin/mcp',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF':CSRF},body:JSON.stringify({req:REQ,allow:allow})}).then(function(r){return r.json().then(function(j){return {ok:r.ok,j:j}})})
.then(function(x){if(x.ok&&x.j.redirect){location.href=x.j.redirect}else{m.textContent=(x.j&&x.j.error)||'Could not finish. Start again from your assistant.'}}).catch(function(){m.textContent='Network problem. Try again.';document.getElementById('allow').disabled=document.getElementById('deny').disabled=false})}
document.getElementById('allow').onclick=function(){go(true)};document.getElementById('deny').onclick=function(){go(false)};`;
  return new Response(shell('Connect an AI assistant', body, nonce, script), { headers: headers(nonce) });
}

export function readyPage(nonce, ed, data) {
  const rows = data.answers || [];
  const by = data.by_origin || {};
  const label = { page: 'Written from a page', visitor: 'Asked by a visitor', test: 'Quality-test question' };
  const rowsHtml = rows.map((r) => `<tr data-o="${esc(r.origin)}" data-t="${esc((r.q + ' ' + r.answer).toLowerCase())}"><td><b>${esc(r.q)}</b>${r.approved ? ' <span style="background:#E7F6EC;color:#14532D;font-size:12.5px;padding:2px 8px;border-radius:999px;white-space:nowrap">approved answer in use</span>' : ''}
<div style="font-size:14.5px;margin-top:4px;white-space:pre-line">${esc(r.answer)}</div>
<div class="muted" style="font-size:12.5px;margin-top:4px">${esc(label[r.origin] || r.origin)}${r.page ? ': ' + esc(r.page.replace('https://worlddigital.ai', '') || '/') : ''}${r.url ? ' · source: ' + esc(r.url.replace('https://worlddigital.ai', '') || '/') : ''}${r.covered ? '' : ' · says the site does not cover it'}</div></td>
<td style="white-space:nowrap"><button type="button" data-edit data-q="${esc(r.q)}" data-a="${esc(r.answer)}" data-u="${esc(r.url)}">Edit</button> <button type="button" data-rm="${esc(r.id)}" data-q="${esc(r.q)}">Remove</button></td></tr>`).join('');
  const body = `${topbar(ed.email, ed.csrf)}<main class="wrap" style="padding-top:36px;padding-bottom:60px"><p><a href="/blog-admin/kb">← Knowledge base</a></p>
<h1 class="h" style="font-size:32px">Ready answers</h1>
<p class="muted">Questions the site answers instantly, because the answer was prepared ahead. The AI writes ${esc(String(data.per_page || ''))} likely questions for every page; every question a visitor asks and gets an answer to is added too. They are refreshed whenever a page changes.</p>
${data.error ? `<p class="err">${esc(data.error)}</p>` : ''}
<div class="card" style="margin-top:10px"><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:14px">
<div><div class="muted" style="font-size:13px">Ready answers</div><div style="font-size:26px;font-weight:700">${rows.length}</div></div>
<div><div class="muted" style="font-size:13px">Written from pages</div><div style="font-size:26px;font-weight:700">${by.page || 0}</div></div>
<div><div class="muted" style="font-size:13px">Asked by visitors</div><div style="font-size:26px;font-weight:700">${by.visitor || 0}</div></div>
<div><div class="muted" style="font-size:13px">Quality-test questions</div><div style="font-size:26px;font-weight:700">${by.test || 0}</div></div></div></div>
<form id="fix" class="card" style="margin-top:14px;display:none"><h2 class="h" style="font-size:20px">Change this answer</h2>
<p class="muted" style="font-size:14px">Your wording is saved as an approved answer: the AI then gives it word for word for this question, also when it is worded a little differently.</p>
<label>Question</label><input name="question" maxlength="300" required>
${ANSWER_SOURCE_FIELDS}
<p style="margin-top:12px"><button class="btn" type="submit">Save approved answer</button> <button type="button" id="fixx">Cancel</button> <span id="fmsg" class="muted"></span></p></form>
<div class="two" style="margin-top:14px"><div><label for="flt">Find a question or answer</label><input id="flt" type="search" placeholder="e.g. keyword research"></div>
<div><label for="org">Show</label><select id="org"><option value="">All</option><option value="page">Written from pages</option><option value="visitor">Asked by visitors</option><option value="test">Quality-test questions</option></select></div></div>
<p class="muted" id="cnt" style="font-size:14px;margin-top:8px"></p>
<div style="overflow-x:auto;margin-top:8px;border:1px solid #DCE5EF;border-radius:14px"><table class="list"><thead><tr><th>Question and ready answer</th><th></th></tr></thead><tbody id="rows">${rowsHtml || '<tr><td colspan="2">No ready answers yet. They are prepared after the next sync.</td></tr>'}</tbody></table></div></main>`;
  const script = `var CSRF=${JSON.stringify(ed.csrf)};function $(i){return document.getElementById(i)}
function post(u,b){return fetch(u,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF':CSRF},body:JSON.stringify(b||{})}).then(function(r){return r.json().catch(function(){return {}}).then(function(j){return {ok:r.ok,j:j}})}).catch(function(){return {ok:false,j:{error:'Network problem. Try again.'}}})}
function el(tag,txt,css){var e=document.createElement(tag);if(txt!=null)e.textContent=txt;if(css)e.style.cssText=css;return e}
function err(x,d){return (x.j&&(x.j.error||x.j.detail))||d}
var trs=[].slice.call(document.querySelectorAll('#rows tr[data-o]'));
function show(){var t=$('flt').value.trim().toLowerCase(),o=$('org').value,n=0;trs.forEach(function(r){var ok=(!o||r.dataset.o===o)&&(!t||r.dataset.t.indexOf(t)>-1);r.style.display=ok?'':'none';if(ok)n++});$('cnt').textContent='Showing '+n+' of '+trs.length}
$('flt').oninput=show;$('org').onchange=show;show();
document.querySelectorAll('[data-edit]').forEach(function(b){b.onclick=function(){var f=$('fix');f.style.display='block';f.question.value=b.dataset.q;f.answer.value=b.dataset.a;setSrc(b.dataset.u||'');$('fmsg').textContent='';f.scrollIntoView({block:'center'});f.answer.focus()}});
$('fixx').onclick=function(){$('fix').style.display='none'};
${ANSWER_SOURCE_JS}
$('fix').onsubmit=function(e){e.preventDefault();var f=e.target;if(!srcOk())return;$('fmsg').textContent='Saving…';post('/blog-admin/kb/insights',{action:'correct',question:f.question.value,answer:f.answer.value,url:f.url.value}).then(function(x){if(x.ok){location.reload()}else{$('fmsg').textContent=(x.j&&x.j.error)||'Could not save.'}})};
document.querySelectorAll('[data-rm]').forEach(function(b){b.onclick=function(){if(!confirm('Remove the ready answer for "'+b.dataset.q+'"? It will not be prepared again; the AI still answers this question from the website when someone asks.'))return;b.disabled=true;post('/blog-admin/kb/insights',{action:'ready-remove',id:b.dataset.rm}).then(function(x){if(x.ok){var tr=b.closest('tr');trs=trs.filter(function(r){return r!==tr});tr.remove();show()}else{b.disabled=false;alert((x.j&&x.j.error)||'Could not remove.')}})}});`;
  return new Response(shell('Ready answers', body, nonce, script), { headers: headers(nonce) });
}

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const RESERVED = new Set(['feed', 'feed.xml', 'admin', 'editor', 'new', 'page', 'topic', 'rss']);

export function validate(d) {
  const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').slice(0, n);
  const out = {
    originalSlug: d.originalSlug ? clean(d.originalSlug, 90) : null, action: d.action, title: clean(d.title, 140).trim(), slug: clean(d.slug, 90).trim(),
    category: clean(d.category, 40).trim(), excerpt: clean(d.excerpt, 300).trim(), body: clean(d.body, 120000), seo_title: clean(d.seo_title, 90).trim(),
    description: clean(d.description, 200).trim(), cover_id: /^[a-f0-9]{20}$/.test(d.cover_id || '') ? d.cover_id : '', cover_alt: clean(d.cover_alt, 160).trim(),
  };
  if (!['save', 'publish', 'update', 'schedule', 'unpublish', 'autosave'].includes(out.action)) return { error: 'Unknown action.' };
  if (!out.title) return { error: 'Please add a title.' };
  if (!SLUG_RE.test(out.slug) || RESERVED.has(out.slug)) return { error: 'The page address can only use lowercase letters, numbers and single dashes.' };
  if (['publish', 'update', 'schedule'].includes(out.action)) {
    if (out.body.trim().length < 200) return { error: 'The post is very short. Add at least a few paragraphs before publishing.' };
    if (!out.description && !out.excerpt) return { error: 'Add a short summary or a Google description before publishing.' };
  }
  if (out.action === 'schedule') {
    const t = Date.parse(d.publish_at || '');
    if (!t || t < Date.now() + 5 * 60e3) return { error: 'Pick a time at least 5 minutes from now.' };
    if (t > Date.now() + 366 * 86400e3) return { error: 'Pick a date within the next year.' };
    out.publish_at = new Date(t).toISOString();
  }
  return out;
}

export async function handleAdmin(req, env, url, store, ctx, { pingNow, prod }) {
  const nonce = randomToken().slice(0, 22);
  const path = url.pathname.replace(/\/+$/, '') || '/blog-admin';
  const method = req.method;
  if (method === 'POST' && !sameOrigin(req, url)) return new Response('Forbidden', { status: 403 });

  // --- sign in ---
  if (path === '/blog-admin/login' && method === 'POST') {
    let f; try { f = await req.formData(); } catch { return loginPage(nonce, { error: 'Please enter your email and try again.' }); }
    const email = String(f.get('email') || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return loginPage(nonce, { error: 'Please enter a valid email address.' });
    if (!(await humanOk(env, String(f.get('cf-turnstile-response') || ''), req.headers.get('CF-Connecting-IP') || ''))) return loginPage(nonce, { error: 'Please complete the quick human check and try again.' });
    if (admins(env).includes(email)) {
      const token = randomToken();
      if (await store.addLoginToken(await sha256(token), email, LINK_MS)) {
        const link = `${url.origin}/blog-admin/verify?t=${token}`;
        const sent = await sendEmail(env, email, 'Your sign-in link for the WorldDigital.ai blog editor',
          `<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.6;color:#0E1A2B"><p>Click the button to sign in to the blog editor. The link works once and expires in 20 minutes.</p>
<p><a href="${link}" style="display:inline-block;background:#C13A2A;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:700">Open the blog editor</a></p>
<p style="color:#4A5B70;font-size:14px">If you didn't ask for this, you can ignore this email.</p><p style="font-size:14px;color:#33445A"><b>WorldDigital.ai</b><br>SEO &amp; AI search (GEO, AEO) &middot; Google Ads &amp; PPC &middot; Content &middot; Websites<br>worlddigital.ai</p></div>`);
        if (!sent && env.DEV_SHOW_LINK === '1') return loginPage(nonce, { notice: `Dev mode: ${link}` });
      }
    }
    return loginPage(nonce, { sent: true });
  }
  if (path === '/blog-admin/verify' && method === 'GET') {
    const t = url.searchParams.get('t') || '';
    const body = `<main class="wrap" style="max-width:480px;padding-top:70px"><div class="card"><h1 class="h" style="font-size:26px">Sign in to the blog editor</h1><p class="muted">Click below to open the editor on this device.</p>
<form method="post" action="/blog-admin/verify"><input type="hidden" name="t" value="${esc(t)}"><button class="btn red" type="submit" style="width:100%">Open the blog editor</button></form></div></main>`;
    return new Response(shell('Sign in', body, nonce), { headers: headers(nonce) });
  }
  if (path === '/blog-admin/verify' && method === 'POST') {
    let f; try { f = await req.formData(); } catch { return loginPage(nonce, { error: 'That sign-in link is not valid. Enter your email for a new one.' }); }
    const email = await store.useLoginToken(await sha256(String(f.get('t') || '')));
    if (!email || !admins(env).includes(email)) return loginPage(nonce, { error: 'That sign-in link has expired or was already used. Enter your email for a new one.' });
    const tok = randomToken();
    await store.addSession(await sha256(tok), email, SESSION_MS);
    // back to an assistant's sign-in request if that is what sent the person here (cookie set below, 15 minutes)
    const next = (/(?:^|;\s*)wd_next=([^;]+)/.exec(req.headers.get('Cookie') || '') || [])[1];
    let back = '/blog-admin';
    try { if (next && NEXT_RE.test(decodeURIComponent(next))) back = decodeURIComponent(next); } catch {}   // a broken cookie: the editor home
    const h = new Headers({ Location: back, 'Cache-Control': 'no-store' });
    h.append('Set-Cookie', `${COOKIE}=${tok}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_MS / 1000}`);
    if (next) h.append('Set-Cookie', 'wd_next=; Path=/blog-admin; HttpOnly; Secure; SameSite=Lax; Max-Age=0');
    return new Response(null, { status: 303, headers: h });
  }

  const ed = await currentEditor(env, store, req);
  if (!ed) {
    if (method === 'GET' && path === '/blog-admin/mcp' && NEXT_RE.test(path + url.search)) {
      const r = loginPage(nonce, { notice: 'Sign in to connect your AI assistant. Open the link from the email in this same browser within 15 minutes, and you will come back here to allow it.' });
      r.headers.append('Set-Cookie', `wd_next=${encodeURIComponent(path + url.search)}; Path=/blog-admin; HttpOnly; Secure; SameSite=Lax; Max-Age=900`);
      return r;
    }
    if (method === 'GET') return loginPage(nonce);
    return json({ error: 'Your session ended. Open the editor in a new tab, sign in, then save again. Your text is kept on this page.' }, 401);
  }
  // CSRF for everything that changes data
  if (method === 'POST') {
    const sent = req.headers.get('X-CSRF') || (req.headers.get('Content-Type') || '').includes('form') && (await req.clone().formData()).get('csrf');
    if (sent !== ed.csrf) return json({ error: 'Security check failed. Reload the page and try again.' }, 403);
  }

  const ai = /^\/blog-admin\/ai\/(research|draft|job|autopilot)$/.exec(path);
  if (ai && method === 'POST') {
    let d; try { d = await req.json(); } catch { return json({ error: 'Bad request.' }, 400); }
    if (!d || typeof d !== 'object' || JSON.stringify(d).length > 8000) return json({ error: 'Bad request.' }, 400);
    if (ai[1] === 'job') { const j = await store.aiJob(d.id); return j ? json(j) : json({ error: 'That job was not found.' }, 404); }
    if (ai[1] === 'autopilot') {
      if (d.action === 'save') return json({ ok: true, settings: await store.setAutopilot(d.settings || {}, ed.email) });
      if (d.action === 'run') { const r = await store.aiStart('autopilot', {}, ed.email); return json(r, r.error ? 429 : 200); }
      return json({ settings: await store.getAutopilot() });
    }
    if (!env.TOOLS_API_URL) return json({ error: 'The AI assistant is being set up. Please try again later.' }, 503);
    const r = await store.aiStart(ai[1], { ...d, publish: ai[1] === 'draft' && d.publish === true }, ed.email);
    return json(r, r.error ? 429 : 200);
  }
  if (path === '/blog-admin/logout' && method === 'POST') {
    await store.endSession(ed.hash);
    return new Response(null, { status: 303, headers: { Location: '/blog-admin', 'Set-Cookie': `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` } });
  }
  if (path === '/blog-admin' && method === 'GET') return dashboard(nonce, ed, await store.listPosts({ all: true }), url.searchParams.get('m') || '');
  if (path === '/blog-admin/leads' && method === 'GET') return leadsPage(nonce, ed, await store.listLeads());
  if (path === '/blog-admin/analytics' && method === 'GET') return analyticsPage(nonce, ed);
  if (path === '/blog-admin/analytics/providers' && method === 'GET') {
    const d = Math.min(90, Math.max(7, Number(url.searchParams.get('days')) || 30));
    const r = await backend(env, 'GET', `/api/admin/collect/summary?days=${d}`, null, 30000);
    return json(r.ok ? r.data : { error: (r.data && r.data.error) || 'Could not load the connected services.' }, r.ok ? 200 : 502);
  }
  if (path === '/blog-admin/analytics/collect' && method === 'POST') {
    let b = {}; try { b = await req.json(); } catch {}
    const r = await backend(env, 'POST', '/api/admin/collect', /^[a-z_]{1,30}$/.test(String(b.provider || '')) ? { provider: b.provider } : {}, 120000);
    return json(r.ok ? r.data : { error: (r.data && r.data.error) || 'Could not collect right now.' }, r.ok ? 200 : 502);
  }
  if (path === '/blog-admin/analytics/data' && method === 'GET') {
    const r = ['today', '7d', '30d', '90d'].includes(url.searchParams.get('range')) ? url.searchParams.get('range') : '7d';
    return json(await analyticsData(store, r, Date.now(), url.searchParams.get('fresh') === '1'));
  }
  if (path === '/blog-admin/kb' && method === 'GET') {
    const w = [0, 7, 30].includes(Number(url.searchParams.get('w'))) && url.searchParams.get('w') !== null ? Number(url.searchParams.get('w')) : 30;
    const [st, qs, tn, it, ins, lv, pv] = await Promise.all([backend(env, 'GET', '/api/admin/rag'), backend(env, 'GET', '/api/admin/rag/questions?days=30'),
      backend(env, 'POST', '/api/admin/rag/tenants', { action: 'list' }), backend(env, 'POST', '/api/admin/rag/internal', { action: 'list' }),
      backend(env, 'POST', '/api/admin/rag/insights', { action: 'report', source: 'ai', days: 30 }), backend(env, 'GET', `/api/admin/rag/live?days=${w}`), backend(env, 'GET', '/api/admin/rag/providers')]);
    return kbPage(nonce, ed, st.ok ? st.data : { error: st.data.error || 'Could not load the knowledge base.' }, qs.ok ? qs.data : {},
      tn.ok ? tn.data.tenants : [], it.ok ? it.data.docs : [], ins.ok ? ins.data : {}, lv.ok ? lv.data : null, w, pv.ok ? pv.data : null);
  }
  if (path === '/blog-admin/mcp') {
    if (method === 'GET') {
      const rid = (url.searchParams.get('req') || '').slice(0, 80);
      const r = rid ? await backend(env, 'POST', '/api/admin/mcp/consent', { req: rid }) : { ok: false, data: {} };
      return mcpConsentPage(nonce, ed, rid, r.ok ? r.data : { error: r.data && r.data.error });
    }
    let b; try { b = await req.json(); } catch { return json({ error: 'Bad request.' }, 400); }
    const r = await backend(env, 'POST', '/api/admin/mcp/consent', { req: String(b.req || '').slice(0, 80), email: ed.email, allow: b.allow === true });
    return json(r.ok ? { redirect: r.data.redirect } : { error: r.data.error || 'Could not finish. Start again from your assistant.' }, r.ok ? 200 : 400);
  }
  if (path === '/blog-admin/kb/answers' && method === 'GET') {
    const r = await backend(env, 'POST', '/api/admin/rag/insights', { action: 'ready' }, 60000);
    return readyPage(nonce, ed, r.ok ? r.data : { error: r.data.error || 'Could not load the ready answers.' });
  }
  const kb = /^\/blog-admin\/kb\/(index|ask|eval|tenants|internal|insights|providers|research)$/.exec(path);
  if (kb && method === 'POST') {
    let b = {}; try { b = await req.json(); } catch {}
    if (!b || typeof b !== 'object' || JSON.stringify(b).length > 210000) return json({ error: 'Bad request.' }, 400);
    const SCOPES = ['ai', 'internal'];
    const call = {
      index: () => backend(env, 'POST', '/api/admin/rag/index', { source: 'ai', full: b.full === true, run: typeof b.run === 'string' ? b.run.slice(0, 40) : null,
        batch: Math.max(1, Math.min(Number(b.batch) || 15, 40)), trigger: 'admin' }, 280000),
      eval: () => backend(env, 'POST', '/api/admin/rag/eval', b.set === 'holdout' ? { set: 'holdout' } : {}, 280000),
      providers: () => backend(env, 'POST', '/api/admin/rag/providers', { action: ['caps', 'order'].includes(b.action) ? b.action : 'switch', provider: String(b.provider || '').slice(0, 20), on: b.on === true,
        caps: b.caps && typeof b.caps === 'object' ? Object.fromEntries(['cerebras', 'openai', 'groq', 'huggingface', 'gemini', 'claude'].filter((k) => k in b.caps).map((k) => [k, Number(b.caps[k])])) : {},
        order: Array.isArray(b.order) ? b.order.slice(0, 3).map((x) => String(x).slice(0, 20)) : [] }, 20000),
      ask: () => backend(env, 'POST', '/api/admin/rag/ask', { q: String(b.q || '').slice(0, 500),
        sources: (Array.isArray(b.sources) ? b.sources : ['ai']).filter((x) => SCOPES.includes(x)), types: Array.isArray(b.types) ? b.types.slice(0, 3) : null }, 90000),
      internal: () => backend(env, 'POST', '/api/admin/rag/internal', { action: b.action, title: b.title, text: b.text, url: b.url }, 120000),
      research: () => backend(env, 'POST', '/api/admin/rag/research', { q: String(b.q || '').slice(0, 500), model: typeof b.model === 'string' ? b.model.slice(0, 40) : null }, 120000),
      tenants: () => backend(env, 'POST', '/api/admin/rag/tenants', b, b.action === 'index-site' ? 280000 : 90000),
      insights: () => backend(env, 'POST', '/api/admin/rag/insights', { action: ['correct', 'uncorrect', 'report', 'ready-remove', 'pages', 'fix-grammar'].includes(b.action) ? b.action : 'report',
        source: typeof b.source === 'string' && /^tenant:[a-z0-9-]{1,80}$/.test(b.source) ? b.source : 'ai', days: 30,
        question: String(b.question || '').slice(0, 300), answer: String(b.answer || '').slice(0, 1500), url: String(b.url || '').slice(0, 300), id: String(b.id || '').slice(0, 64),
        q: String(b.q || '').slice(0, 80), limit: Math.max(1, Math.min(Number(b.limit) || 40, 100)) }, 60000),
    }[kb[1]];
    const r = await call();
    const quiet = kb[1] === 'ask' || (kb[1] === 'index' && b.run) || (['tenants', 'internal'].includes(kb[1]) && ['ask', 'list', 'docs'].includes(b.action)) || (kb[1] === 'insights' && !['correct', 'uncorrect', 'ready-remove'].includes(b.action));
    if (!quiet) {
      await store.log(ed.email, `kb_${kb[1]}${b.action ? '_' + b.action : ''}${b.full ? '_full' : ''}${b.set === 'holdout' ? '_holdout' : ''}`, JSON.stringify({ tenant: b.tenant, name: b.name || b.title, status: r.status }).slice(0, 300));
    }
    return json(r.ok ? r.data : { error: r.data.error || 'Knowledge base request failed.' }, r.ok ? 200 : (r.status || 500));
  }
  if (path === '/blog-admin/new' && method === 'GET') {
    const cats = [...new Set((await store.listPosts({ all: true })).map((p) => p.category).filter(Boolean))];
    return editorPage(nonce, ed, null, cats);
  }
  const m = /^\/blog-admin\/(edit|preview)\/([a-z0-9-]+)$/.exec(path);
  if (m && method === 'GET') {
    const p = await store.getPost(m[2]);
    if (!p || p.redirect) return new Response('Post not found', { status: 404 });
    if (m[1] === 'preview') {
      const others = await store.listPosts();
      const r = blogPost(p, others, { prod: false, preview: !p.live });
      return new Response(r, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });
    }
    const cats = [...new Set((await store.listPosts({ all: true })).map((x) => x.category).filter(Boolean))];
    return editorPage(nonce, ed, p, cats);
  }
  if (path === '/blog-admin/save' && method === 'POST') {
    let d; try { d = await req.json(); } catch { return json({ error: 'Bad request.' }, 400); }
    const v = validate(d);
    if (v.error) return json({ error: v.error }, 400);
    if (v.action === 'autosave') return json({ ok: true });
    const r = await store.savePost(v, ed.email);
    if (r.error === 'slug_taken') return json({ error: 'Another post already uses this page address. Change it a little.' }, 409);
    const messages = { save: 'Draft saved.', unpublish: 'Saved as a draft. It is no longer on the blog.', publish: 'Published. It is live on the blog now.',
      update: 'Live post updated.', schedule: 'Scheduled. It will go live automatically at the time you picked.' };
    if (prod && (v.action === 'publish' || v.action === 'update')) ctx.waitUntil(pingNow());
    if (v.action === 'publish') ctx.waitUntil(store.queueShare(r.slug).catch((e) => console.log('queue share', e.message)));
    // keep the knowledge base current: re-read this post now (an unpublished post is removed from it)
    if (prod && ['publish', 'update', 'unpublish'].includes(v.action)) {
      const urls = [`${SITE}/blog/${r.slug}`, ...(v.originalSlug && v.originalSlug !== r.slug ? [`${SITE}/blog/${v.originalSlug}`] : [])];
      ctx.waitUntil(Promise.all(urls.map((u) => backend(env, 'POST', '/api/admin/rag/index-url', { url: u }, 120000)))
        .then((rs) => rs.forEach((x) => { if (!x.ok) console.log('kb re-index', x.status, JSON.stringify(x.data).slice(0, 200)); })));
    }
    return json({ ok: true, slug: r.slug, status: r.status, message: messages[v.action] });
  }
  if (path === '/blog-admin/upload' && method === 'POST') {
    let f; try { f = await req.formData(); } catch { return json({ error: 'No photo received.' }, 400); }
    const file = f.get('file');
    if (!file || typeof file === 'string') return json({ error: 'No photo received.' }, 400);
    if (!IMAGE_TYPES.includes(file.type)) return json({ error: 'Please upload a JPG, PNG, WebP or GIF photo.' }, 400);
    if (file.size > MAX_IMAGE) return json({ error: 'That photo is too large. Try a smaller one.' }, 400);
    const bytes = await file.arrayBuffer();
    const head = new Uint8Array(bytes.slice(0, 12));
    const isImg = (head[0] === 0xFF && head[1] === 0xD8) || (head[0] === 0x89 && head[1] === 0x50) || (head[0] === 0x47 && head[1] === 0x49) ||
      (head[0] === 0x52 && head[1] === 0x49 && head[8] === 0x57 && head[9] === 0x45);
    if (!isImg) return json({ error: 'That file is not a photo we can use.' }, 400);
    const id = await store.putMedia(bytes, file.type, String(f.get('alt') || '').slice(0, 160), ed.email);
    return json({ ok: true, id, url: `/media/${id}` });
  }
  return new Response('Not found', { status: 404 });
}

export { mdToHtml, SITE, kbPage };
