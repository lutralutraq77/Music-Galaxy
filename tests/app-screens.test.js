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

/* ---------- The app's own clusters: which recording of a song is meant (docs/feature-8.md, R1 and R5) ---------- */

const page = {};
vm.runInThisContext(`(window => {${read('ui/cluster.js')}\n})`)(page);
const C = page.Clusters, disc = (title, seconds) => ({ title, songs: ['One', 'Two'], seconds: [seconds, seconds + 1] });

test('an album in a cluster keeps its own recordings when another with the same songs comes and goes', () => {
  const list = [], who = { id: 1, name: 'Poppy', album: '' }; C.put(list, { ...who, albums: [disc('Studio', 200)] }); C.put(list, { ...who, albums: [disc('Live', 300)] }); C.take(list, { ...who, albums: [{ title: 'Live', songs: [] }] });
  assert.deepEqual(C.meant(list[0], 'Two'), { album: 'Studio', seconds: 201 }); assert.equal(C.meant(list[0], 'Three'), null);
  /* a song taken off leaves the rest as single songs, of the same recording */
  C.take(list, { ...who, songs: ['One'] }); assert.deepEqual(list[0].songs, ['Two']); assert.deepEqual(C.meant(list[0], 'Two'), { album: 'Studio', seconds: 201 });
  assert.deepEqual(C.tidy(JSON.parse(JSON.stringify([{ name: 'A', tone: 0, list }])), 20)[0].list, list);
});

test('clusters as full as they can be still fit in what the app can keep', () => {
  const long = (what, i) => `A title of some length, ${what} ${i}`, artist = i => {
    const list = []; C.put(list, { id: i, name: long('artist', i), album: long('album', i), songs: Array.from({ length: 20 }, (_, k) => long('single', k)), from: Object.fromEntries(Array.from({ length: 20 }, (_, k) => [long('single', k), { album: long('album', k), seconds: 200 }])), albums: Array.from({ length: 6 }, (_, d) => ({ title: long('album', d), songs: Array.from({ length: 12 }, (_, k) => long(`song of ${d}`, k)), seconds: Array(12).fill(200) })) });
    return list[0];
  };
  const clusters = Array.from({ length: 21 }, (_, n) => ({ name: long('cluster', n), tone: 1, list: Array.from({ length: n ? 12 : 30 }, (_, i) => artist(i)) }));
  const [, a, b, c] = read('web/src/lib.rs').match(/const LARGEST: usize = (\d+) \* (\d+) \* (\d+);/), kept = JSON.stringify({ clusters }).length;
  assert.ok(kept * 2 < a * b * c, `${kept * 2} of ${a * b * c}`);
});
