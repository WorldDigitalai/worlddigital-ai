// Sitemap <lastmod> for the static pages: each page's own change date (data/page-dates.json, kept by scripts/page-dates.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageHash, tracked, DATES_FILE } from '../scripts/page-dates.mjs';
import { PAGES } from '../src/pages.js';

const DATES = JSON.parse(readFileSync(DATES_FILE, 'utf8'));

test('every page in the sitemap has a date that moved with its content (after editing a page: npm run page-dates)', () => {
  for (const [path, o] of Object.entries(PAGES)) {
    if (!tracked(path, o)) continue;
    assert.ok(DATES[path], `${path} has no date yet: run npm run page-dates`);
    assert.equal(DATES[path].hash, pageHash(o), `${path} changed: run npm run page-dates to give it today's date`);
    assert.match(DATES[path].date, /^\d{4}-\d{2}-\d{2}$/);
  }
  for (const path of Object.keys(DATES)) assert.ok(PAGES[path] && tracked(path, PAGES[path]), `${path} is no longer in the sitemap: run npm run page-dates`);
});

test("the sitemap gives each page its own date, not one date for all", async () => {
  const worker = (await import('../src/index.js')).default;
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
  const env = { STORE: { idFromName: () => 'x', get: () => new Proxy({}, { get: () => async () => [] }) } };
  const map = await (await worker.fetch(new Request('https://worlddigital.ai/sitemap.xml'), env, { waitUntil() {} })).text();
  for (const [path, d] of Object.entries(DATES)) {
    assert.ok(map.includes(`<loc>https://worlddigital.ai${path}</loc><lastmod>${d.date}</lastmod>`), `${path} should be dated ${d.date}`);
  }
  assert.ok(new Set(Object.values(DATES).map((d) => d.date)).size > 3);
});
