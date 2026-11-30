import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { DESCRIPTION_FIXES, applyDescriptionFixes, withDescriptionFix } from '../src/desc-fix.js';

const mdDescription = (slug) => {
  const url = new URL(`../content/blog/${slug}.md`, import.meta.url);
  assert.ok(existsSync(url), `missing post file for ${slug}`);
  return readFileSync(url, 'utf8').match(/^description: (.*)$/m)[1];
};

// Same call shape as the Durable Object's storage.sql.exec: returns something with toArray().
const adapter = (db) => (sql, ...values) => {
  if (/^\s*select/i.test(sql)) {
    const rows = db.prepare(sql).all(...values);
    return { toArray: () => rows };
  }
  db.prepare(sql).run(...values);
  return { toArray: () => [] };
};

const freshDb = () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE posts (slug TEXT PRIMARY KEY, description TEXT, updated_at TEXT)');
  db.exec('CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
  return db;
};

test('one fix per seeded post, and each new text is the post file description', () => {
  assert.equal(DESCRIPTION_FIXES.length, 8);
  assert.equal(new Set(DESCRIPTION_FIXES.map((f) => f.slug)).size, 8);
  for (const f of DESCRIPTION_FIXES) assert.equal(f.to, mdDescription(f.slug), f.slug);
});

test('new descriptions fit a search result and differ from the old ones', () => {
  for (const f of DESCRIPTION_FIXES) {
    assert.ok(f.to.length >= 70 && f.to.length <= 158, `${f.slug}: ${f.to.length} characters`);
    assert.notEqual(f.from, f.to);
  }
});

test('changes only rows that still hold the exact old text, and runs once', () => {
  const db = freshDb();
  const [a, b] = DESCRIPTION_FIXES;
  db.prepare('INSERT INTO posts (slug, description, updated_at) VALUES (?, ?, ?)').run(a.slug, a.from, 'old');
  db.prepare('INSERT INTO posts (slug, description, updated_at) VALUES (?, ?, ?)').run(b.slug, 'Written by the owner in the editor.', 'old');
  applyDescriptionFixes(adapter(db), 'test_flag', '2026-11-30T00:00:00.000Z');
  const get = (slug) => db.prepare('SELECT description, updated_at FROM posts WHERE slug = ?').get(slug);
  assert.equal(get(a.slug).description, a.to);
  assert.equal(get(a.slug).updated_at, '2026-11-30T00:00:00.000Z');
  assert.equal(get(b.slug).description, 'Written by the owner in the editor.');
  // the flag is stored, so a later start does not change the text again
  db.prepare('UPDATE posts SET description = ? WHERE slug = ?').run(a.from, a.slug);
  applyDescriptionFixes(adapter(db), 'test_flag', '2026-12-01T00:00:00.000Z');
  assert.equal(get(a.slug).description, a.from);
});

test('a post still holding the old text is shown with the new text; anything else is left alone', () => {
  const [a] = DESCRIPTION_FIXES;
  assert.equal(withDescriptionFix({ slug: a.slug, title: 'T', description: a.from }).description, a.to);
  assert.equal(withDescriptionFix({ slug: a.slug, description: 'Edited by the owner.' }).description, 'Edited by the owner.');
  assert.equal(withDescriptionFix({ slug: 'not-a-seeded-post', description: a.from }).description, a.from);
  assert.equal(withDescriptionFix(null), null);
  const done = { slug: a.slug, description: a.to };
  assert.equal(withDescriptionFix(done), done);
});
