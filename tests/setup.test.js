'use strict';
/* What a newcomer needs after cloning: the files the instructions and the builds name are in the repository */
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const root = path.join(__dirname, '..'), read = f => fs.readFileSync(path.join(root, f), 'utf8'), there = f => fs.existsSync(path.join(root, f));

test('every page and folder the instructions link to exists', () => {
  for (const page of ['README.md', 'app/README.md', 'server/README.md']) {
    const links = [...read(page).matchAll(/\]\((?!https?:)([^)]+)\)/g)].map(m => m[1].split('#')); assert.ok(links.length > 2, page);
    for (const [to, part] of links) {
      const at = to ? path.join(path.dirname(page), to) : page; assert.ok(there(at), `${page} links to ${to}`);
      if (part) assert.ok(read(at).split('\n').some(l => /^#+ /.test(l) && l.replace(/^#+ /, '').toLowerCase().replace(/[^\w\- ]/g, '').replaceAll(' ', '-') === part), `${page} links to #${part}`);
    }
  }
});

test('the command in the main folder starts the app itself', () => {
  const [, included] = read('compose.yaml').match(/^include:\n  - (\S+)$/m); assert.equal(included, 'app/web/compose.yaml');
  /* the same name, or it would start beside the one from app/web, with other data */
  const name = f => read(f).match(/^name: (\S+)$/m)[1]; assert.equal(name('compose.yaml'), name(included));
});

test('everything the builds copy is in the repository, and let through to Docker', () => {
  for (const build of ['app/web/Dockerfile', 'server/Dockerfile']) {
    const from = [...read(build).matchAll(/^COPY (?!--from)(?:--\S+ )*(.+) \S+$/gm)].flatMap(m => m[1].split(' ')); assert.ok(from.length > 0, build);
    const let1 = read(`${build}.dockerignore`).split('\n').filter(l => l.startsWith('!')).map(l => l.slice(1));
    for (const f of from) { assert.ok(there(f), `${build} copies ${f}`); assert.ok(let1.some(l => l === f || l.startsWith(f + '/') || f.startsWith(l + '/')), `${build}.dockerignore keeps ${f} out`); }
    for (const f of let1) assert.ok(there(f), `${build}.dockerignore names ${f}`);
  }
});

test('your own settings can’t be committed by accident', () => assert.ok(read('.gitignore').split('\n').includes('.env')));

test('the pictures on the first page are there', () => {
  const pictures = [...read('README.md').matchAll(/<img src="([^"]+)"/g)].map(m => m[1]); assert.ok(pictures.length > 2);
  for (const f of pictures) assert.ok(there(f), f);
});

test('nobody’s play counts are in the sample artists', () => { assert.doesNotMatch(read('app/ui/data.js'), /streams|months:/i); });

test('everything the window takes along is there, and the map is among it', () => {
  const { bundle } = JSON.parse(read('app/window/tauri.conf.json')), along = Object.entries(bundle.resources); assert.ok(along.length > 1);
  for (const [from] of along) assert.ok(there(path.join('app/window', from)), from);
  const [map] = along.find(([, to]) => to === 'map'); assert.ok(there(path.join('app/window', map, '2', 'index.js')), 'the map is not in it');
});

test('nothing the program is built or tested with still looks in the mock-up’s old folder', () => {
  const files = ['app/web/Dockerfile', 'app/web/Dockerfile.dockerignore', 'app/window/tauri.conf.json', 'app/web/tests/site.rs', 'scripts/check.sh', 'README.md', 'build/README.md', ...fs.readdirSync(path.join(root, 'tests/browser')).map(f => `tests/browser/${f}`)];
  assert.equal(there('mockup'), false);
  for (const f of files) assert.doesNotMatch(read(f), /mockup\//, f);
});
