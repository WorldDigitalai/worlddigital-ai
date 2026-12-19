// Generates one print-ready one-pager per industry (HTML + PDF). Run: node build.js
const fs = require('fs'), path = require('path');
const out = __dirname + '/out';
fs.mkdirSync(out, { recursive: true });

const C = require('./company.json');
const I = require('./industries.json');
const e = x => String(x||'').replace(/&/g,'&amp;').replace(/</g,'&lt;');
const lc = n => n.split(' (')[0].toLowerCase();

const page = r => {
  const results = [...(C.results||[]), ...(r.results||[])].filter(Boolean);
  const t = (r.testimonial && r.testimonial.quote) ? r.testimonial : C.testimonial;
  const sd = C.sender||{}; const sender = [sd.name,sd.title,sd.phone,sd.email].filter(Boolean).map(e).join(' · ');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${e(C.company)} for ${e(r.name)}</title>
<style>
@page{size:Letter;margin:0}
*{box-sizing:border-box}body{margin:0;font:14px/1.5 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#1c2430;background:#fff}
.p{width:8.5in;height:11in;padding:.45in .6in;display:flex;flex-direction:column;margin:0 auto}
header{display:flex;align-items:center;gap:10px;border-bottom:3px solid #1d4ed8;padding-bottom:12px}
header img{width:36px;height:36px}header b{font-size:18px}header span{margin-left:auto;color:#5b6675;font-size:12px}
h1{font-size:32px;line-height:1.15;margin:18px 0 6px;color:#0f1b3d}.hook{font-size:16px;color:#3a4658;margin:0 0 14px}
h2{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#1d4ed8;margin:0 0 6px}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:18px;margin-bottom:16px}
.box{background:#f4f7fc;border-radius:8px;padding:14px 16px}ul{margin:0;padding-left:17px}li{margin:3px 0}
.offer{border:2px solid #1d4ed8;border-radius:10px;padding:12px 16px;margin-bottom:16px;display:flex;gap:16px;align-items:center}
.price{font-size:26px;font-weight:700;color:#1d4ed8;white-space:nowrap}.price small{display:block;font-size:11px;font-weight:400;color:#5b6675}
.svc{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:16px}.svc div{border:1px solid #dbe3f0;border-radius:8px;padding:11px 12px;font-size:12.5px}.svc b{display:block;color:#0f1b3d}
.res{background:#eef6ee;border-radius:8px;padding:12px 16px;margin-bottom:16px}
blockquote{margin:0 0 16px;padding:10px 16px;border-left:4px solid #1d4ed8;background:#f4f7fc;font-style:italic}blockquote small{display:block;font-style:normal;color:#5b6675;margin-top:4px}
.trust{font-size:13px;color:#3a4658;margin-bottom:12px}
.cta{margin-top:auto;background:#0f1b3d;color:#fff;border-radius:10px;padding:14px 18px;display:flex;align-items:center;gap:12px}
.cta div{flex:1}.cta b{font-size:15px}.btn{background:#fff;color:#0f1b3d!important;font-weight:700;text-decoration:none;padding:9px 14px;border-radius:7px;white-space:nowrap}
.sig{font-size:12px;color:#3a4658;margin-top:10px}
footer{font-size:10.5px;color:#7a8594;margin-top:8px;text-align:center}
</style></head><body><div class="p">
<header>${C.logoUrl?`<img src="${e(C.logoUrl)}" alt="">`:''}<b>${e(C.company)}</b><span>Prepared for ${e(r.name)}</span></header>
<h1>${e(C.headline)}</h1>
<p class="hook">${e(r.hook)}</p>
<div class="cols">
<div class="box"><h2>Where ${e(lc(r.name))} lose business</h2><ul>${r.pains.map(x=>`<li>${e(x)}</li>`).join('')}</ul></div>
<div class="box"><h2>How we fix it</h2><ul>${r.fixes.map(x=>`<li>${e(x)}</li>`).join('')}</ul></div>
</div>
${C.offer&&C.offer.price?`<div class="offer"><div class="price">${e(C.offer.price)}<small>${e(C.offer.priceNote)}</small></div><div><b>${e(C.offer.title)}.</b> ${e(C.offer.description)}</div></div>`:''}
${(C.services||[]).length?`<div class="svc">${C.services.map(s=>`<div><b>${e(s.title)}</b>${e(s.text)}</div>`).join('')}</div>`:''}
${results.length?`<div class="res"><h2>Results</h2><ul>${results.map(x=>`<li>${e(x)}</li>`).join('')}</ul></div>`:''}
${t&&t.quote?`<blockquote>“${e(t.quote)}”<small>${e(t.name)}${t.role?', '+e(t.role):''}</small></blockquote>`:''}
${C.extraNote?`<div class="trust">${e(C.extraNote)}</div>`:''}
${C.guarantee?`<div class="trust"><b>Straight talk:</b> ${e(C.guarantee)}</div>`:''}
<div class="cta"><div><b>${e(C.ctaTitle)}</b><br>${e(C.ctaText)}</div>${(C.buttons||[]).filter(b=>b.url).map(b=>`<a class="btn" href="${e(b.url)}">${e(b.label)}</a>`).join('')}</div>
${sender?`<div class="sig">${sender}</div>`:''}
<footer>${e(C.footer)}</footer>
</div></body></html>`;
};

for (const r of I) fs.writeFileSync(`${out}/${r.slug}.html`, page(r));
fs.writeFileSync(`${out}/index.html`, `<!DOCTYPE html><meta charset=utf-8><title>One-pagers</title><h1>${e(C.company)} industry one-pagers</h1><ul>${I.map(r=>`<li><a href="${r.slug}.html">${e(r.name)}</a> (<a href="${r.slug}.pdf">PDF</a>)</li>`).join('')}</ul>`);
console.log(I.length + ' pages written');
