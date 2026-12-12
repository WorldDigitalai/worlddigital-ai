// Page templates are well-formed HTML: every block opened is closed (a stray </div> on /unsubscribe went live
// unnoticed), and table header cells say whether they label a column or a row, for screen readers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const dir = new URL('../src/pages/', import.meta.url);
const pages = readdirSync(dir).filter((f) => f.endsWith('.html'))
  .map((f) => [f, readFileSync(new URL(f, dir), 'utf8')]);
const BLOCKS = ['div', 'section', 'form', 'ul', 'ol', 'table', 'thead', 'tbody', 'nav', 'article', 'details', 'figure', 'main', 'aside'];

test('page templates found', () => assert.ok(pages.length >= 20, `only ${pages.length}`));

for (const [name, html] of pages) {
  test(`${name}: every block element is closed once`, () => {
    const markup = html.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<style\b[\s\S]*?<\/style>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '');
    for (const tag of BLOCKS) {
      const open = (markup.match(new RegExp(`<${tag}\\b`, 'gi')) || []).length;
      const close = (markup.match(new RegExp(`</${tag}>`, 'gi')) || []).length;
      assert.equal(close, open, `<${tag}> opened ${open} times, closed ${close}`);
    }
  });

  test(`${name}: table header cells have a scope`, () => {
    for (const head of html.match(/<thead>[\s\S]*?<\/thead>/gi) || []) {
      for (const th of head.match(/<th\b[^>]*>/gi) || []) assert.match(th, /\bscope=/, `no scope: ${th.slice(0, 60)}`);
    }
  });
}
