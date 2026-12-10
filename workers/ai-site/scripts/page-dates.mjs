// Sitemap dates for the static pages. Each page's own content (title, description, body and structured data; not the shared
// header and footer) is hashed, and its date in data/page-dates.json moves only when that hash changes, so the sitemap's
// <lastmod> stays a real change date that search engines can trust. After editing a page, run:  npm run page-dates
// (test/page-dates.test.mjs fails until the file matches the pages).
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const DATES_FILE = fileURLToPath(new URL('../data/page-dates.json', import.meta.url));
export const pageHash = (o) => createHash('sha256').update(JSON.stringify([o.title || '', o.description || '', o.body || '', o.schema || null])).digest('hex').slice(0, 16);
// The pages the sitemap lists (same rule as sitemap() in src/index.js), except /social: it shows the Buffer feed that the
// nightly deploy downloads (data/social.json), so its date is the feed's (SOCIAL_UPDATED), not a content hash.
export const tracked = (path, o) => o.sitemap !== null && !o.noindex && path !== '/social';

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { PAGES } = await import('../src/pages.js');
  const old = JSON.parse(readFileSync(DATES_FILE, 'utf8'));
  const today = new Date().toISOString().slice(0, 10);
  const out = {}, changed = [];
  for (const [path, o] of Object.entries(PAGES)) {
    if (!tracked(path, o)) continue;
    const hash = pageHash(o);
    if (old[path]?.hash === hash) out[path] = old[path];
    else { out[path] = { date: today, hash }; changed.push(path); }
  }
  writeFileSync(DATES_FILE, JSON.stringify(out, null, 1) + '\n');
  console.log(changed.length ? `New date ${today} for: ${changed.join(', ')}` : 'No page changed.');
}
