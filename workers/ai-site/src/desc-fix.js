// One-time updates for the blog posts: descriptions and titles. A post's text is stored in the database (it was seeded from
// content/blog once), so a new description in a markdown file does not reach a live post by itself.
// Each row changes only while it still holds the exact old text, so anything edited in the blog editor is kept.
// Every "to" is the description in content/blog/<slug>.md (a test checks this), so a fresh database matches too.
export const DESCRIPTION_FIXES = [
  { slug: "best-google-ads-automation-tool",
    from: "Comparing Google Ads automation tools for small businesses — Google's own Smart Campaigns, third-party tools, and fully managed AI services. Which approach actually saves time and improves results?",
    to: "Compare Google Ads automation tools for small businesses: Smart Campaigns, third-party software, and managed AI. Which saves the most time and boosts results?" },
  { slug: "essential-strategies-for-effective-digital-marketing-in-2026",
    from: "The digital marketing landscape has changed dramatically. Here are the five strategies that separate growing SMBs from those stuck in plateau — including AI content, multi-platform ads, and first-party data.",
    to: "Five digital marketing strategies that separate growing small businesses from stalled ones in 2026: AI content, multi-platform ads, and first-party data." },
  { slug: "google-ads-management-local-businesses",
    from: "How local businesses can use Google Ads to generate phone calls, form fills, and in-store visits. A practical guide to campaign types, budgets, and avoiding common mistakes.",
    to: "How local businesses use Google Ads to get calls, form fills, and store visits: campaign types, realistic budgets, and the common mistakes to avoid." },
  { slug: "how-ai-marketing-automation-works",
    from: "A plain-English explanation of how AI marketing automation works — from ad creative generation to campaign optimization and reporting. What it does, what it doesn't, and what to expect.",
    to: "A plain-English guide to AI marketing automation, from ad creative to campaign optimization and reporting. What it does, what it doesn't, what to expect." },
  { slug: "snapchat-marketing-strategies",
    from: "Discover the top Snapchat marketing strategies that help small businesses reach Gen Z and millennial customers. Learn which ad formats, targeting approaches, and content types drive real results.",
    to: "The best Snapchat marketing strategies for small businesses to reach Gen Z and millennials: which ad formats, targeting, and content drive real results." },
  { slug: "tiktok-vs-instagram-ads",
    from: "Comparing TikTok Ads and Instagram Ads for SMBs in 2026. We break down audience differences, ad formats, costs, and which platform delivers better ROI for your business type.",
    to: "TikTok Ads vs Instagram Ads for small businesses in 2026: audience, ad formats, costs, and which platform delivers better ROI for your business type." },
  { slug: "why-businesses-need-omnichannel-ads",
    from: "Why advertising on a single platform is no longer enough — and how running coordinated campaigns across Google, Meta, TikTok, and Snapchat drives compounding results for SMBs.",
    to: "Advertising on one platform is no longer enough. See how coordinated Google, Meta, TikTok, and Snapchat campaigns compound results for small businesses." },
  { slug: "youtube-shorts-marketing-guide",
    from: "A 2026 guide to YouTube Shorts marketing for businesses: how Shorts ads work, what content performs, budgets, and how to reach 2B+ viewers.",
    to: "A 2026 guide to YouTube Shorts advertising for businesses: how Shorts ads work, what content performs, budgets, and how to reach 2B+ viewers." },
];

const first = (cursor) => { const rows = cursor.toArray(); return rows.length ? rows[0] : null; };

// exec is storage.sql.exec of the Durable Object, bound. Runs once: the kv flag remembers it.
export function applyDescriptionFixes(exec, flag = 'desc_fix_2026_12_01', now = new Date().toISOString()) {
  if (first(exec(`SELECT v FROM kv WHERE k = ?`, flag))) return;
  for (const { slug, from, to } of DESCRIPTION_FIXES) {
    exec(`UPDATE posts SET description = ?, updated_at = ? WHERE slug = ? AND description = ?`, to, now, slug, from);
  }
  exec(`INSERT INTO kv (k,v) VALUES (?, ?)`, flag, now);
}

const FIX_BY_SLUG = new Map(DESCRIPTION_FIXES.map((f) => [f.slug, f]));

// The same rule, applied when a post is read: while the stored text is still the old one, the post is shown with the
// new one. Anything else, including an edit made in the blog editor, is shown as stored. This covers the time before
// the database has run the update above (it runs when the store next starts).
export function withDescriptionFix(post) {
  const fix = post && FIX_BY_SLUG.get(post.slug);
  return fix && post.description === fix.from ? { ...post, description: fix.to } : post;
}

// Titles, the same way: a post whose stored title (or SEO title) still holds the old text is shown with the new one, and the
// one-time update below changes the stored row. The new title is also the post's title in its markdown file.
export const TITLE_FIXES = [
  { slug: "tiktok-vs-instagram-ads",
    from: "TikTok Ads vs Instagram Ads: Which is Right for Your Business?",
    to: "TikTok Ads vs Instagram Ads: Which Fits Your Business?" },
  // 2026-12-20: leads with the words people search for; this post was written in the editor, so it has no file in content/blog.
  { slug: "google-ads-management-services-vs-google-ads-manager",
    from: "Google Ads Management Services vs Google Ads Manager",
    to: "Google Ads Manager vs Management Services: Which Fits You?",
    why: "search wording" },
  // 2026-12-20 (second batch): titles lead with the searched words for posts ranked about #14 to #18.
  { slug: "youtube-shorts-marketing-guide",
    from: "YouTube Shorts Marketing Guide for Businesses",
    to: "YouTube Shorts Ads & Marketing: A Guide for Businesses",
    why: "search wording" },
  { slug: "best-google-ads-automation-tool",
    from: "Best Google Ads Automation Tool for Small Businesses in 2026",
    to: "Best Google Ads Automation Tools & AI Software in 2026",
    why: "search wording" },
  // Only the SEO title of this editor post held this text; its on-page heading stays as it is.
  { slug: "worlddigital-ai-vs-profound-vs-peec-ai-for-ai-search-visibility",
    from: "Generative Engine Optimization Agency: Compare Options",
    to: "Profound vs Peec AI vs WorldDigital.ai: Pricing & Fit",
    why: "the SEO title did not name the tools the post compares" },
];

// Runs once per flag: the kv flag remembers it. A new fix gets a new flag; fixes already applied match no rows, so running them again changes nothing.
// The SEO title changes too, but only where it still holds the old title.
export function applyTitleFixes(exec, flag = 'title_fix_2026_12_20b', now = new Date().toISOString()) {
  if (first(exec(`SELECT v FROM kv WHERE k = ?`, flag))) return;
  for (const { slug, from, to } of TITLE_FIXES) {
    exec(`UPDATE posts SET title = ?, updated_at = ? WHERE slug = ? AND title = ?`, to, now, slug, from);
    exec(`UPDATE posts SET seo_title = ? WHERE slug = ? AND seo_title = ?`, to, slug, from);
  }
  exec(`INSERT INTO kv (k,v) VALUES (?, ?)`, flag, now);
}

const TITLE_BY_SLUG = new Map(TITLE_FIXES.map((f) => [f.slug, f]));

// The post as it is shown: a title that still holds the old text becomes the new one; anything else is left alone.
export function withTitleFix(post) {
  const fix = post && TITLE_BY_SLUG.get(post.slug);
  if (!fix) return post;
  return { ...post, ...(post.title === fix.from ? { title: fix.to } : {}), ...(post.seo_title === fix.from ? { seo_title: fix.to } : {}) };
}

// Everything applied to a post when it is read.
export const withPostFixes = (post) => withTitleFix(withDescriptionFix(post));
