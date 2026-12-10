// robots.txt holds only lines that Lighthouse (and so PageSpeed Insights) accepts: one unknown line marks the
// whole file invalid and costs every page 8 SEO points. Content-Signal did that on 2026-12-10.
// Same rules as Lighthouse's robots-txt audit, with a shorter list of directives (only the ones this site uses).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROBOTS } from '../src/crawl-text.js';

test('robots.txt has only directives Lighthouse accepts', () => {
  let agent = false;
  for (const [i, raw] of ROBOTS.split('\n').entries()) {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) continue;
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    assert.ok(m, `line ${i + 1} is not "directive: value": ${raw}`);
    const d = m[1].toLowerCase(), value = m[2];
    assert.ok(['user-agent', 'allow', 'disallow', 'sitemap'].includes(d), `line ${i + 1}: unknown directive ${m[1]}`);
    if (d === 'user-agent') { assert.ok(value, `line ${i + 1}: empty user-agent`); agent = true; }
    if (d === 'allow' || d === 'disallow') {
      assert.ok(agent, `line ${i + 1}: a rule before any user-agent`);
      assert.match(value, /^($|[/*])/, `line ${i + 1}: a rule starts with / or *`);
      assert.ok(!value.includes('$') || value.indexOf('$') === value.length - 1, `line ${i + 1}: "$" only at the end of a rule`);
    }
    if (d === 'sitemap') assert.match(value, /^https:\/\/worlddigital\.ai\/\S+$/, `line ${i + 1}: the sitemap is a full address`);
  }
  assert.ok(agent, 'no user-agent group');
});
