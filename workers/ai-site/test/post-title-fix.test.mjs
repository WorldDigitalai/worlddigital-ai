import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { TITLE_FIXES, applyTitleFixes, withPostFixes } from '../src/desc-fix.js';

const mdTitle = (slug) => {
  const url = new URL(`../content/blog/${slug}.md`, import.meta.url);
  assert.ok(existsSync(url), `missing post file for ${slug}`);
  return readFileSync(url, 'utf8').match(/^title: (.*)$/m)[1];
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
  db.exec('CREATE TABLE posts (slug TEXT PRIMARY KEY, title TEXT, seo_title TEXT, description TEXT, updated_at TEXT)');
  db.exec('CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
  return db;
};

const insert = (db, slug, title, seoTitle) =>
  db.prepare('INSERT INTO posts (slug, title, seo_title, description, updated_at) VALUES (?, ?, ?, ?, ?)').run(slug, title, seoTitle, 'd', 'old');

test('each new title matches the post file (when the post has one), fits a search result, and says why it changed', () => {
  assert.ok(TITLE_FIXES.length >= 1);
  for (const f of TITLE_FIXES) {
    // Posts seeded from content/blog keep their file in step; posts written in the editor have no file.
    if (existsSync(new URL(`../content/blog/${f.slug}.md`, import.meta.url))) assert.equal(f.to, mdTitle(f.slug), f.slug);
    else assert.ok(f.why, `${f.slug}: no post file, so the fix must say why it changed`);
    assert.ok(f.from.length > 60 || f.why, `${f.slug}: the old title was ${f.from.length} characters and no reason is given`);
    assert.ok(f.to.length <= 60, `${f.slug}: ${f.to.length} characters`);
    assert.notEqual(f.from, f.to);
  }
});

test('changes only rows that still hold the old title, and runs once', () => {
  const db = freshDb();
  const [a] = TITLE_FIXES;
  insert(db, a.slug, a.from, null);
  insert(db, 'written-by-owner', 'Edited by the owner in the editor', null);
  applyTitleFixes(adapter(db), 'test_title_flag', '2026-11-30T00:00:00.000Z');
  const get = (slug) => db.prepare('SELECT title, updated_at FROM posts WHERE slug = ?').get(slug);
  assert.equal(get(a.slug).title, a.to);
  assert.equal(get(a.slug).updated_at, '2026-11-30T00:00:00.000Z');
  assert.equal(get('written-by-owner').title, 'Edited by the owner in the editor');
  // the flag is stored, so a later start does not change the title again
  db.prepare('UPDATE posts SET title = ? WHERE slug = ?').run(a.from, a.slug);
  applyTitleFixes(adapter(db), 'test_title_flag', '2026-12-01T00:00:00.000Z');
  assert.equal(get(a.slug).title, a.from);
});

test('the SEO title changes too, but only when it still holds the old title', () => {
  const [a] = TITLE_FIXES;
  const db = freshDb();
  insert(db, a.slug, a.from, a.from);
  insert(db, 'other-post', 'Another title', 'Another SEO title');
  applyTitleFixes(adapter(db), 'test_seo_flag', '2026-11-30T00:00:00.000Z');
  const seo = (slug) => db.prepare('SELECT seo_title FROM posts WHERE slug = ?').get(slug).seo_title;
  assert.equal(seo(a.slug), a.to);
  assert.equal(seo('other-post'), 'Another SEO title');
});

test('a post still holding the old title is shown with the new one; anything else is left alone', () => {
  const [a] = TITLE_FIXES;
  assert.equal(withPostFixes({ slug: a.slug, title: a.from, seo_title: null, description: 'd' }).title, a.to);
  assert.equal(withPostFixes({ slug: a.slug, title: 'Edited by the owner' }).title, 'Edited by the owner');
  assert.equal(withPostFixes({ slug: 'not-a-seeded-post', title: a.from }).title, a.from);
  assert.equal(withPostFixes(null), null);
});
