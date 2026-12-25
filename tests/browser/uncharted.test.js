'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), open = require('./open.js');
/* Pedrem is one of the few well-known artists without a genre */
const LOST = 'Pedrem', ALL = 3078367, KNOWN = 1514275;

async function on(phone, run, saved = {}) {
  const o = await open({ phone, saved }), { page } = o;
  o.do = (tool, input) => page.evaluate(([t, i]) => window.MUSIC.do(t, i), [tool, input]);
  o.count = text => page.waitForFunction(t => document.querySelector('#count').textContent === t, text);
  o.effects = async () => { if (phone) await page.click('#menuOpen'); await page.click('#effectsOpen'); };
  /* waits until everything in view has loaded and is drawn */
  o.still = async () => { for (let last = '', same = 0, i = 0; same < 4 && i < 80; i++) { const now = await page.evaluate(() => `${window.SKY.dots} ${window.SKY.frames} ${window.SKY.busy}`); same = now === last ? same + 1 : 0; last = now; await page.waitForTimeout(150); } };
  try { await page.locator('#wave').waitFor(); await run(o); assert.deepEqual(o.errors, []); } finally { await o.close(); }
}
const switched = (page, yes) => page.evaluate(v => { window.SKY.uncharted = v; }, yes);
/* How much the uncharted dots darken the sky they stand on, at their darkest: the same view with and without them */
async function ink(o, view) {
  await o.page.addStyleTag({ content: 'body *:not(:has(#skyDots)):not(#skyDots) { visibility: hidden !important; } #skyDots { visibility: visible !important; }' });
  await o.page.evaluate(view); await o.still();
  const shots = [];
  for (const yes of [true, false]) { await switched(o.page, yes); await o.still(); shots.push((await o.page.screenshot()).toString('base64')); }
  await switched(o.page, true);
  return o.page.evaluate(async two => {
    const [a, b] = await Promise.all(two.map(async s => { const i = new Image(); i.src = `data:image/png;base64,${s}`; await i.decode(); const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const x = c.getContext('2d'); x.drawImage(i, 0, 0); return x.getImageData(0, 0, c.width, c.height).data; }));
    const d = []; for (let i = 0; i < a.length; i += 4) { const v = Math.abs(a[i] - b[i]); if (v > 2) d.push(v); }
    d.sort((x, y) => x - y); return { dots: d.length, most: d[Math.floor(d.length * 0.95)] || 0 };
  }, shots);
}

for (const phone of [true, false]) {
  const where = phone ? 'phone' : 'computer';

  test(`${where}: uncharted dots are faint from afar and clear up close`, () => on(phone, async o => {
    const far = await ink(o, () => window.MUSIC.do('show_map', { view: 'everyone' })), near = await ink(o, () => window.SKY.go('Uncharted'));
    assert.ok(far.dots > 200, `they are still there from afar: ${far.dots}`);
    assert.ok(near.dots > 200, `they are there up close: ${near.dots}`);
    assert.ok(near.most > far.most * 1.6, `up close ${near.most}, from afar ${far.most}`);
  }));

  test(`${where}: the switch hides them, stays that way, and search still finds them`, () => on(phone, async o => {
    const { page } = o;
    await o.do('show_map', { view: 'everyone' }); await o.count(`${ALL.toLocaleString('en-US')} artists from MusicBrainz`);
    await o.effects();
    assert.equal(await page.getAttribute('#uncharted', 'aria-pressed'), 'true');
    await page.click('#uncharted');
    assert.equal(await page.getAttribute('#uncharted', 'aria-pressed'), 'false');
    await o.count(`${KNOWN.toLocaleString('en-US')} artists with a known genre`);
    await page.reload(); await page.locator('#wave').waitFor();
    assert.equal(await page.getAttribute('#uncharted', 'aria-pressed'), 'false'); assert.equal(await page.evaluate(() => window.SKY.uncharted), false);
    assert.equal((await o.do('show_artist', { artist: LOST })).shown, LOST);
    await page.locator('#pop').waitFor(); assert.match(await page.textContent('#popKind'), /^Artist, Portuguese music: no known genre$/);
    /* going there on purpose brings everyone back */
    await o.do('show_genre', { genre: 'Uncharted' });
    assert.equal(await page.getAttribute('#uncharted', 'aria-pressed'), 'true');
  }));
}

test('hidden artists can not be pointed at or counted', () => on(false, async o => {
  const { page } = o;
  await page.evaluate(() => window.SKY.fly(0.12, 0.5, 0.5, 1 / 30000)); await o.still();
  const found = () => page.evaluate(() => { const got = new Set(); for (let x = -600; x < 600; x += 12) for (let y = -300; y < 300; y += 12) { const id = window.SKY.dotAt(x, y, 6); if (id !== null) got.add(id); } return { lost: [...got].filter(window.SKY.isUncharted).length, n: window.SKY.count() }; });
  const was = await found(); assert.ok(was.lost > 5, `${was.lost} to point at`);
  await switched(page, false); await o.still(); await page.waitForTimeout(300);
  const now = await found(); assert.equal(now.lost, 0); assert.ok(now.n < was.n / 2, `${now.n} of ${was.n} counted`);
}));

test('they play and join clusters, but nobody is called similar to them', () => on(false, async o => {
  const { page } = o;
  const near = await page.evaluate(async n => { await window.SKY.openBook(); const id = window.SKY.book.find(b => b.name === n).id; return window.SKY.around(id, 7); }, LOST);
  assert.deepEqual(near, []);
  const made = await o.do('play_cluster', { action: 'make', around: LOST });
  assert.deepEqual([made.cluster, made.artists.map(a => a.name)], [`With ${LOST}`, [LOST]]);
  const more = await o.do('play_cluster', { action: 'add', artists: ['Metallica', 'Poppy'] });
  assert.equal(more.artists.length, 3);
  const { playing } = await o.do('play_artist', { artist: LOST });
  assert.equal(playing.artist, LOST);
  await o.do('your_artists', { add: [LOST] }); await o.do('play_artist', { artist: 'Poppy' });
  assert.ok((await o.do('whats_playing')).your_artists.includes(LOST));
  await o.do('show_map', { view: 'mine' });
  const page1 = async name => { await page.locator(`#cloud > button[aria-label*="${name}"]`).press('Enter'); await page.locator('#peek[open]').waitFor(); const t = await page.textContent('#peekFacts'); await page.click('#peekClose'); /* the page takes clicks and keys again */ await page.waitForFunction(() => !document.querySelector('#cloud').closest('[inert]') && !document.querySelector('#cloud').inert && document.activeElement.closest('#cloud')); return t; };
  assert.match(await page1(LOST), /Closest toNobody knows yet/);
  /* Enter on whoever is playing opens the player */
  await o.do('play_artist', { artist: 'Spiritbox' });
  assert.doesNotMatch(await page1('Poppy'), new RegExp(LOST));
}));

/* Clon, uncharted, sits right beside Santana on the map */
test('no uncharted artist is suggested to anyone else', () => on(false, async o => {
  const names = await o.page.evaluate(async list => { await window.SKY.openBook(); const out = []; for (const n of list) { const near = await window.SKY.around(window.SKY.book.find(b => b.name === n).id, 35); out.push([near.length, near.filter(b => window.SKY.isUncharted(b.id)).length]); } return out; }, ['Santana']);
  assert.deepEqual(names, [[35, 0]]);
}));

test('typing shows and hides them', () => on(false, async o => {
  const { page } = o, state = () => page.evaluate(() => window.SKY.uncharted);
  await page.evaluate(() => window.MUSIC.ask('hide uncharted')); await page.waitForFunction(() => !window.SKY.uncharted);
  await page.evaluate(() => window.MUSIC.ask('show uncharted')); await page.waitForFunction(() => window.SKY.uncharted);
  assert.match(await page.textContent('#says'), /no known genre/); assert.equal(await state(), true);
}));

test('someone linked only to an uncharted artist still gets their turn', () => on(false, async o => {
  const { page } = o, playing = () => page.evaluate(() => window.MUSIC.do('whats_playing').then(s => s.playing.artist));
  const near = await page.evaluate(async () => { await window.SKY.openBook(); return (await window.SKY.around(window.SKY.book.find(b => b.name === 'Santana').id, 3)).map(b => b.name); });
  assert.equal((await o.do('your_artists', { add: near })).not_done.length, 0);
  await o.do('play_cluster', { action: 'make', cluster: 'Two', artists: [LOST, 'Santana'], play: true });
  assert.equal(await playing(), LOST);
  await o.do('your_artists', { remove: near });
  await o.do('control', { action: 'skip' });
  assert.equal(await playing(), 'Santana');
}));
