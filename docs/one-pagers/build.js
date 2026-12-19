// Generates one print-ready one-pager per industry (HTML + PDF). Run: node build.js
const fs = require('fs'), path = require('path');
const out = __dirname + '/out';
fs.mkdirSync(out, { recursive: true });

const BOOK = 'https://calendar.app.google/X5ghVrBxfR8jTBdA7';
const REPORT = 'https://worlddigital.ai/free-seo-report';

// Each industry: who they are, what buyers search for, 3 pains, 3 fixes mapped to real services.
const I = [
 ['healthcare','Healthcare Practices','Patients search "near me" and ask AI assistants before they ever call.',
  ['Phone calls and bookings depend on a few directory listings','Ad clicks that never become booked visits','Worry about patient data when marketing and EHR meet'],
  ['Local SEO and AI-search visibility so your practice is named in Google and AI answers','Google Ads managed for cost per booked visit, not clicks','EHR/EMR integration with BAA signing; patient data stays in the EHR']],
 ['dental','Dental & Orthodontics','New patients compare reviews, maps and AI answers in minutes.',
  ['Competing practices outrank you for "dentist near me"','Procedure pages (implants, aligners) are thin or missing','Inconsistent listings across locations'],
  ['Local SEO and listings consistency','Service pages for high-value procedures plus content marketing','Google Ads tied to booked consultations']],
 ['legal','Law Firms','Clients search the exact legal problem they have, at the moment they need help.',
  ['Practice-area pages that do not rank','High cost per lead from broad ad campaigns','No presence when AI tools recommend attorneys'],
  ['Keyword research and practice-area content','Google Ads managed by intent and case type','AI search visibility (AEO & GEO) so your firm is cited']],
 ['home-services','Home Services (HVAC, Plumbing, Roofing, Electrical)','Customers call the first trusted result when something breaks.',
  ['Missing from the map pack in your service area','Lead-service ads that burn budget on bad calls','A website that does not turn visits into calls'],
  ['Local SEO built around each city you serve','Google Ads managed for calls and booked jobs','Fast, mobile-first website design and management']],
 ['hospitality','Hotels & Hospitality','Travelers decide on search and AI answers long before they hit an OTA.',
  ['Paying OTA commissions for bookings you could win direct','Property pages that compete against your own brand','Scale problems across many properties'],
  ['Enterprise SEO for hospitality brands','Technical SEO at scale and location pages','Direct-booking focused Google, Meta and Snapchat ads']],
 ['restaurants','Restaurants & Cafes','Hungry customers search "open now" and pick whatever shows first.',
  ['Wrong hours or menus across Google and listings','Few reviews and weak local ranking','Social and ad spend with no tracking'],
  ['Local SEO and listings consistency','Menu and event content that ranks','Meta and Google ads for reservations and orders']],
 ['real-estate','Real Estate & Property','Buyers and sellers research neighborhoods and agents online first.',
  ['Portals own the leads for your listings','No local authority content for your areas','Slow, dated site'],
  ['Neighborhood and market content marketing','Local SEO for agent and brokerage brand','Website design and management built to capture leads']],
 ['retail-ecommerce','Retail & E-commerce','Shoppers compare products in search and AI assistants before buying.',
  ['Thin product and category pages','Paid traffic that does not return its cost','Invisible in AI shopping answers'],
  ['SEO and content generation for product and category pages','Google and Meta ads managed for return','AI search visibility (AEO & GEO)']],
 ['automotive','Automotive & Dealerships','Buyers search model, price and "near me" repeatedly before visiting.',
  ['Third-party listing sites capture your demand','Multiple stores with duplicate or weak pages','Service-department revenue left in search'],
  ['Multi-location SEO and location pages','Google Ads for sales and service appointments','Content on models, financing and service']],
 ['franchise','Franchises & Multi-location Brands','One brand, many locations, and each needs to win its own city.',
  ['Inconsistent listings and location pages','Local owners running unmanaged ads','No single view of what is working'],
  ['Technical SEO at scale and location pages','Listings consistency across every location','Central ad management with one reporting view']],
 ['professional-services','Accounting, Finance & Consulting','Business clients vet advisors online before they ever reach out.',
  ['Generic site that does not show expertise','Few ranking pages for your specialties','Referrals are your only pipeline'],
  ['Expertise content and keyword research','Local and AI search visibility','Website redesign focused on enquiries']],
 ['fitness-wellness','Fitness, Wellness & Salons','Members choose the studio that looks best and books easiest.',
  ['Competing studios dominate "near me" search','Trial offers that do not convert','Reviews and listings out of date'],
  ['Local SEO and listings management','Meta and Google ads for trials and first visits','Website with simple online booking']],
 ['education','Education & Training','Students and parents research programs and compare options online.',
  ['Program pages that do not rank','Ad spend without tracked enrolments','Not cited when AI answers "best program for..."'],
  ['Program content and keyword research','Google Ads managed for enquiries and enrolment','AI search visibility (AEO & GEO)']],
 ['b2b-industrial','B2B, Manufacturing & Construction','Buyers search specs, suppliers and "contractor near me" before RFQs.',
  ['Catalog and capability pages invisible in search','Long sales cycle with no nurturing content','Website that looks dated to procurement teams'],
  ['Technical SEO and capability content','Google Ads on high-intent supplier terms','Website design and management']],
 ['nonprofit','Nonprofits & Community Organizations','Donors and volunteers look for causes they can trust online.',
  ['Limited budget and no marketing staff','Mission stories that do not reach search','Donor and volunteer pages hard to find'],
  ['Affordable SEO with no long-term contract','Content that tells your mission and ranks','Website management so staff can focus on programs']],
];

const page = ([slug,name,hook,pains,fixes]) => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>WorldDigital.ai for ${name}</title>
<style>
@page{size:Letter;margin:0}
*{box-sizing:border-box}body{margin:0;font:14.5px/1.55 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#1c2430;background:#fff}
.p{width:8.5in;height:11in;padding:.5in .6in;display:flex;flex-direction:column;margin:0 auto}
header{display:flex;align-items:center;gap:10px;border-bottom:3px solid #1d4ed8;padding-bottom:12px}
header img{width:36px;height:36px}header b{font-size:18px}header span{margin-left:auto;color:#5b6675;font-size:12px}
h1{font-size:34px;line-height:1.15;margin:20px 0 6px;color:#0f1b3d}.hook{font-size:17px;color:#3a4658;margin:0 0 16px}
h2{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#1d4ed8;margin:0 0 6px}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:18px;margin-bottom:20px}
.box{background:#f4f7fc;border-radius:8px;padding:16px 18px}ul{margin:0;padding-left:17px}li{margin:3px 0}
.offer{border:2px solid #1d4ed8;border-radius:10px;padding:12px 16px;margin-bottom:20px;display:flex;gap:16px;align-items:center}
.price{font-size:26px;font-weight:700;color:#1d4ed8;white-space:nowrap}.price small{display:block;font-size:11px;font-weight:400;color:#5b6675}
.svc{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:20px}.svc div{border:1px solid #dbe3f0;border-radius:8px;padding:12px 13px;font-size:13px}.svc b{display:block;color:#0f1b3d}
.trust{font-size:13.5px;color:#3a4658;margin-bottom:20px}
.cta{margin-top:auto;background:#0f1b3d;color:#fff;border-radius:10px;padding:14px 18px;display:flex;align-items:center;gap:16px}
.cta div{flex:1}.cta b{font-size:15px}.cta a{color:#fff}.btn{background:#fff;color:#0f1b3d!important;font-weight:700;text-decoration:none;padding:9px 14px;border-radius:7px;white-space:nowrap}
footer{font-size:10.5px;color:#7a8594;margin-top:10px;text-align:center}
</style></head><body><div class="p">
<header><img src="https://worlddigital.ai/icon-192.png" alt=""><b>WorldDigital.ai</b><span>Prepared for ${name}</span></header>
<h1>Get found first, in Google and in AI answers.</h1>
<p class="hook">${hook}</p>
<div class="cols">
<div class="box"><h2>Where ${name.split(' (')[0].toLowerCase()} lose business</h2><ul>${pains.map(x=>`<li>${x}</li>`).join('')}</ul></div>
<div class="box"><h2>How we fix it</h2><ul>${fixes.map(x=>`<li>${x}</li>`).join('')}</ul></div>
</div>
<div class="offer"><div class="price">$199.99<small>per month, no long-term contract</small></div>
<div><b>SEO &amp; AI Search Visibility.</b> Local SEO, AI search visibility (AEO &amp; GEO), keyword research and content marketing, done hands-on by Ahmad.</div></div>
<div class="svc">
<div><b>Google Ads Management</b>Google, Meta and Snapchat campaigns. Quoted after a short conversation.</div>
<div><b>Website Design &amp; Management</b>Custom design and ongoing management. Quoted after a short conversation.</div>
<div><b>Multi-location Programs</b>Technical SEO at scale, location pages and listings consistency.</div></div>
<div class="trust"><b>Straight talk:</b> we never promise rankings. Your accounts stay in your name and our editor access can be removed any time.</div>
<div class="cta"><div><b>See where you stand today, free.</b><br>Get your free SEO report, or book a short call and we will walk through it with you.</div>
<a class="btn" href="${REPORT}">Free SEO report</a><a class="btn" href="${BOOK}">Book a call</a></div>
<footer>worlddigital.ai · support@worlddigital.ai · WorldDigital.ai Corporation LLC · Houston, TX &amp; Murfreesboro, TN</footer>
</div></body></html>`;

for (const r of I) fs.writeFileSync(`${out}/${r[0]}.html`, page(r));
fs.writeFileSync(`${out}/index.html`, `<!DOCTYPE html><meta charset=utf-8><title>One-pagers</title><h1>WorldDigital.ai industry one-pagers</h1><ul>${I.map(r=>`<li><a href="${r[0]}.html">${r[1]}</a> (<a href="${r[0]}.pdf">PDF</a>)</li>`).join('')}</ul>`);
console.log(I.length + ' pages written');
