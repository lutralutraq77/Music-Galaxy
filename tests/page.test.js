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

test('every map file the page can ask for is there, and none is left over', () => {
  const map = path.join(mockup, 'map'), data = fs.readFileSync(path.join(map, '2', 'index.js'), 'utf8'), window = {};
  new Function('window', `${data}\nif (typeof SKY_DATA !== 'undefined') window.SKY_DATA = SKY_DATA;`)(window);
  const parts = Math.max(...window.SKY_DATA.tiles.map(t => t[6])) + 1, all = n => Array.from({ length: n }, (_, i) => i);
  assert.ok(parts > 100, `only ${parts} parts`);
  assert.deepEqual(fs.readdirSync(path.join(map, '2')).sort(), ['find.js', 'holes.js', 'index.js', 'links.js', ...all(parts).flatMap(i => [`n${i}.js`, `t${i}.js`])].sort());
  const covers = fs.readFileSync(path.join(map, 'covers.js'), 'utf8'), rows = [...covers.matchAll(/\[(\d+), ?"/g)].map(m => +m[1]);
  assert.ok(rows.length > 400, `only ${rows.length} artists with covers`);
  assert.deepEqual(fs.readdirSync(path.join(map, 'c')).sort(), all(Math.floor(Math.max(...rows) / 10) + 1).map(i => `${i}.webp`).sort());
  assert.equal(fs.readdirSync(map).filter(f => /^a\d+\.js$/.test(f)).length, 100);
});

test('every picture of a sample artist is there, is used, and says who made it and on what terms', () => {
  const window = { cover: () => 'drawn' };
  new Function('window', fs.readFileSync(path.join(mockup, 'data.js'), 'utf8'))(window);
  const { artists, pictures } = window.CLOUD;
  assert.ok(pictures.length > 0);
  for (const p of pictures) {
    assert.equal((artists.find(a => a.name === p.artist) || {}).pic, `pictures/${p.file}`, `${p.artist} does not show their picture`);
    assert.ok(p.by, `${p.file}: nobody is credited`);
    assert.match(p.source, /^https:\/\/commons\.wikimedia\.org\/wiki\/File:/);
    if (/^CC BY/.test(p.licence)) assert.match(p.terms, /^https:\/\/creativecommons\.org\/licenses\/by/, `${p.file}: no link to its licence`);
    else assert.equal(p.licence, 'public domain', p.file);
  }
  assert.deepEqual(artists.filter(a => !pictures.some(p => p.artist === a.name)).map(a => a.pic).filter(p => p !== 'drawn'), []);
  assert.deepEqual(fs.readdirSync(path.join(mockup, 'pictures')).sort(), pictures.map(p => p.file).sort());
});
