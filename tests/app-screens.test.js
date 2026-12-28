'use strict';
/* The app's screens (app/ui) and its window's rules, as far as they can be checked without opening them */
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const app = path.join(__dirname, '..', 'app'), read = f => fs.readFileSync(path.join(app, f), 'utf8'), files = fs.readdirSync(path.join(app, 'ui')).filter(f => /\.(js|css|html)$/.test(f));

test('every script of the screens is valid JavaScript', () => {
  const scripts = files.filter(f => f.endsWith('.js')); assert.ok(scripts.length > 8);
  for (const f of scripts) assert.doesNotThrow(() => new vm.Script(read(`ui/${f}`), { filename: f }));
});

test('F10: the screens name no address on the internet, and the window would not let them use one', () => {
  for (const f of files) {
    /* where the pictures came from, which nothing loads; and the name of a kind of drawing, which isn't an address */
    const text = read(`ui/${f}`).split('\n').filter(l => !(f === 'data.js' && /licence: /.test(l))).join('\n').replaceAll('http://www.w3.org/2000/svg', '');
    assert.doesNotMatch(text, /https?:\/\/|["'(]\/\//, `${f} names an address`);
  }
  const rules = JSON.parse(read('window/tauri.conf.json')).app.security.csp;
  assert.equal(rules['default-src'], "'none'");
  const here = new Set(["'none'", "'self'", "'unsafe-inline'", 'data:', 'blob:', 'map:', 'http://map.localhost', 'ipc:', 'http://ipc.localhost', 'http://127.0.0.1:*']);
  for (const [what, from] of Object.entries(rules)) for (const place of from.split(' ')) assert.ok(here.has(place), `${what} allows ${place}`);
  assert.ok(!rules['script-src'].includes('unsafe'));
});

test('every picture of an artist is credited', () => {
  const credits = read('CREDITS.md'), pictures = fs.readdirSync(path.join(app, 'ui', 'pictures')), data = read('ui/data.js'); assert.ok(pictures.length > 5);
  for (const p of pictures) {
    const [, by, licence] = new RegExp(`file: '${p.replaceAll('.', '\\.')}', by: '([^']+)', licence: '([^']+)'`).exec(data) || assert.fail(`${p} has no maker`);
    assert.ok(credits.split('\n').some(l => l.includes(by) && l.includes(licence)), `${p} is not credited`);
  }
});
