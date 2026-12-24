'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const mockup = path.join(__dirname, '..', 'mockup'), page = fs.readFileSync(path.join(mockup, 'index.html'), 'utf8');

test('every script and style sheet the page names is there', () => {
  const named = [...page.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="([^"]+)"/g)].map(m => m[1]).filter(f => !/^(https?:|data:|\/\/)/.test(f));
  assert.ok(named.includes('app.js') && named.includes('style.css'), `found only: ${named}`);
  for (const f of named) assert.ok(fs.existsSync(path.join(mockup, f.split('?')[0])), `${f} is missing`);
});

test('no id is used twice in the page', () => {
  const ids = [...page.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
  assert.ok(ids.length > 20);
  assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), []);
});
