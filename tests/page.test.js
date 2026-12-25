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

test('the spec lists every tool the app has, and as still to add only tools it does not have', () => {
  const app = fs.readFileSync(path.join(mockup, 'app.js'), 'utf8'), list = app.slice(app.indexOf('const ACTIONS = ['), app.indexOf('const act = '));
  const tools = [...list.matchAll(/^    \{ name: '(\w+)', description:/gm)].map(m => m[1]);
  const rows = [...page.matchAll(/<tr( data-planned)?><td>((?:<code>\w+<\/code>(?:, )?)+)<\/td>/g)].map(m => ({ planned: !!m[1], names: [...m[2].matchAll(/<code>(\w+)<\/code>/g)].map(n => n[1]) }));
  const planned = rows.filter(r => r.planned).flatMap(r => r.names), described = rows.filter(r => !r.planned).flatMap(r => r.names);
  assert.ok(tools.length > 10, `found only: ${tools}`);
  assert.deepEqual(tools.filter(n => !described.includes(n)), [], 'in the app, but not in the spec');
  assert.ok(planned.length > 0);
  assert.deepEqual(planned.filter(n => tools.includes(n)), [], 'in the app already, but the spec says still to add');
});
