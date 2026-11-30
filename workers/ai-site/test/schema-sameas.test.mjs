import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ORG } from '../src/layout.js';

// worlddigital.us is the same business and founder, so the schema on both sites points at the other.
test('the company and the founder list worlddigital.us in sameAs', () => {
  assert.ok(ORG.sameAs.includes('https://worlddigital.us/'));
  assert.ok(ORG.founder.sameAs.includes('https://worlddigital.us/'));
});
