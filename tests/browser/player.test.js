'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), open = require('./open.js');

/* Opens the page, does the test, and checks that the page threw nothing */
async function on(phone, run, saved = {}) {
  const o = await open({ phone, saved }), { page } = o;
  o.until = async (what, want, note) => { let got; for (let i = 0; i < 60; i++) { got = await what(); if (JSON.stringify(got) === JSON.stringify(want)) return; await page.waitForTimeout(100); } assert.deepEqual(got, want, note); };
  o.do = (tool, input) => page.evaluate(([t, i]) => window.MUSIC.do(t, i), [tool, input]);
  o.ask = text => page.evaluate(t => window.MUSIC.ask(t), text);
  o.heard = async () => { const { playing } = await o.do('whats_playing'); return `${playing.title} / ${playing.artist}`; };
  o.says = () => page.textContent('#says');
  o.favorites = async () => { const c = JSON.parse(await page.evaluate(() => localStorage.getItem('clusters')) || '[]').find(k => k.fav); return c ? [...c.list, ...(c.missing || [])].map(a => [a.name, a.songs]) : null; };
  o.box = async sel => page.locator(sel).boundingBox();
  try { await page.locator('#wave').waitFor(); await run(o); assert.deepEqual(o.errors, []); } finally { await o.close(); }
}
const apart = (a, b) => a.x + a.width <= b.x + 0.5 || b.x + b.width <= a.x + 0.5 || a.y + a.height <= b.y + 0.5 || b.y + b.height <= a.y + 0.5;

for (const phone of [true, false]) {
  const where = phone ? 'phone' : 'computer';

  test(`${where}: the player is hidden until the artist is pressed, and the little line hides it again`, () => on(phone, async o => {
    const { page } = o;
    assert.equal(await page.isVisible('.card .song'), false);
    await page.click('#wave');
    for (const q of ['#toggle', '.card .song', '#star', '#back', '#skip']) assert.ok(await page.isVisible(q), `${q} is not there`);
    /* nothing lies on anything else */
    const all = ['#toggle', '.card .song', '#star', '#back', '#skip'], boxes = await Promise.all(all.map(o.box));
    boxes.forEach((a, i) => boxes.slice(0, i).forEach((b, j) => assert.ok(apart(a, b), `${all[i]} lies on ${all[j]}`)));
    if (phone) assert.equal(await page.isVisible('#next'), false, 'the queue shows through the player');
    await page.click('#fold');
    assert.equal(await page.isVisible('.card .song'), false); assert.ok(await page.isVisible('#wave'));
  }));

  test(`${where}: the star puts the song in Favorites and takes it out, also after a reload`, () => on(phone, async o => {
    const { page } = o, { playing } = await o.do('whats_playing'), lit = q => page.getAttribute(q, 'aria-pressed');
    await page.click('#wave'); assert.equal(await lit('#star'), 'false');
    await page.click('#star'); await o.until(() => lit('#star'), 'true');
    assert.deepEqual(await o.favorites(), [[playing.artist, [playing.title]]]); assert.match(await o.says(), /added to “Favorites”/);
    await page.reload(); await page.locator('#wave').click(); await o.until(() => lit('#star'), 'true');
    await page.click('.card .song'); assert.equal(await lit('#bigStar'), 'true');
    await page.click('#bigStar'); await o.until(() => lit('#bigStar'), 'false'); assert.equal(await lit('#star'), 'false');
    assert.deepEqual(await o.favorites(), []);
  }));
}

test('the star follows the song, not only the artist', () => on(false, async o => {
  const { page } = o, lit = () => page.getAttribute('#star', 'aria-pressed');
  await page.click('#wave'); await page.click('#star'); await o.until(lit, 'true');
  await o.do('control', { action: 'skip' }); await o.until(lit, 'false');
}));

test('Favorites can not be deleted, and typing reaches them', () => on(false, async o => {
  const { page } = o, song = (await o.heard()).split(' / ')[0];
  await o.ask('star this song'); await o.until(async () => ((await o.favorites()) || []).length, 1);
  await o.ask('add this to favorites'); await o.until(async () => /already in Favorites/.test(await o.says()), true, song);
  assert.match(await page.evaluate(() => window.MUSIC.do('play_cluster', { action: 'delete', cluster: 'Favorites' }).then(() => 'deleted', e => e.message)), /Favorites/);
  await o.ask('show favorites'); await page.locator('#clusterMore').click();
  assert.ok(await page.isVisible('#clusterMenu')); assert.equal(await page.isVisible('#clusterDelete'), false);
  assert.equal((await o.favorites()).length, 1);
}));

test('stars and clusters saved by the earlier version come back', () => on(false, async o => {
  await o.page.click('#clustersOpen');
  assert.deepEqual(await o.page.locator('#clusterList b').allTextContents(), ['Favorites', 'Evening']);
  await o.page.click('#clusterList button:has-text("Favorites")'); await o.page.locator('.star:not(.ghost)').first().waitFor();
  await o.page.waitForTimeout(1500);
  assert.deepEqual(await o.favorites(), [['Poppy', ['new way out']], ['Someone The New Map Does Not Know', undefined]]);
  /* and opening it and changing it loses nobody either */
  await o.do('play_cluster', { action: 'add', cluster: 'Favorites', artists: ['Maphra'] });
  assert.deepEqual((await o.favorites()).map(a => a[0]).sort(), ['Maphra', 'Poppy', 'Someone The New Map Does Not Know']);
}, { clusters: [{ name: 'Favorites', star: true, mix: false, list: [{ id: 3, name: 'Poppy', things: [{ song: 'new way out', album: 'Zig' }] }, { id: 4, name: 'Someone The New Map Does Not Know' }] }, { name: 'Evening', mix: true, list: [{ name: 'Maphra' }, { name: 'Spiritbox' }] }] }));

test('Back plays the songs before, and forward comes back again', () => on(false, async o => {
  const { page } = o, first = await o.heard();
  await page.click('#skip'); await o.until(async () => (await o.heard()) !== first, true); const second = await o.heard();
  await page.click('#back'); await o.until(o.heard, first);
  await page.click('#back'); await o.until(async () => /This is the first song/.test(await o.says()), true); assert.equal(await o.heard(), first);
  await page.click('#skip'); await o.until(o.heard, second);
}));

test('pointing at the artist shows the song and how far along it is', () => on(false, async o => {
  const { page } = o, song = (await o.heard()).split(' / ')[0];
  assert.equal(await page.isVisible('#glance'), false);
  await page.hover('#wave'); await page.locator('#glance').waitFor();
  assert.equal(await page.textContent('#glance b'), song); assert.match(await page.textContent('#glance span'), /0:003:30/);
}));

test('pointing at a song on an album opens its card, with the buttons on it', () => on(false, async o => {
  const { page } = o;
  await o.ask('albums by Radiohead');
  await page.locator('#albumList button').first().waitFor(); await page.locator('#albumList button').first().click();
  await page.locator('#albumList button').nth(1).hover(); await page.locator('#songInfo').waitFor();
  for (const word of ['Play next', 'Add to queue', 'Add to cluster']) assert.ok((await page.locator('#songInfo .info-do button:visible').allTextContents()).some(t => t.includes(word)), `${word} is not on the card`);
  assert.equal(await page.locator('#albumPlay').isVisible(), false, 'a press on the song plays it, so its card has no Play');
}));

for (const phone of [true, false]) test(`${phone ? 'phone' : 'computer'}: a press on a song of an album plays it, and the song hangs on its album in the galaxy`, () => on(phone, async o => {
  const { page } = o, hangs = () => page.evaluate(() => window.MOONS.song);
  await o.ask('albums by Sick of It All');
  await page.locator('#albumList button').first().waitFor(); await page.locator('#albumList button').last().click();
  if (!phone) { await page.mouse.move(5, 400); await page.waitForTimeout(500); }
  assert.equal(await page.locator('#albumPlay').isVisible(), true, 'a whole album can still be played');
  assert.equal(await hangs(), null);
  const song = page.locator('#albumList button').nth(1), name = await song.textContent();
  if (!phone) {
    await song.hover(); await page.waitForFunction(n => (window.MOONS.song || {}).text === n, name);
    const h = await hangs(), at = await page.evaluate(() => window.MOONS.ring);
    assert.equal(h.text, name);
    const field = await o.box('.agent'), cloud = await o.box('#cloud'), x = cloud.x + cloud.width / 2 + at.x + h.x;
    const y = await page.evaluate(k => { const c = document.querySelector('#moons').getBoundingClientRect(); return c.top + c.height / 2 + k; }, h.y);
    assert.ok(y - 6 > field.y + field.height, `the song is behind the field: ${y} against ${field.y + field.height}`);
    assert.ok(x > 0 && x < page.viewportSize().width);
    assert.doesNotMatch((await o.do('whats_playing')).playing.artist, /Sick of It All/, 'pointing alone plays nothing');
  }
  await song.click();
  await page.waitForFunction(() => /Playing Sick of It All/.test(document.querySelector('#says').textContent));
  assert.match((await o.do('whats_playing')).playing.title, /song 2$/);
  if (!phone) {
    await page.mouse.move(5, 400); await page.waitForFunction(() => !window.MOONS.song);
    /* a computer with a touch screen */
    await page.locator('#albumList button').nth(2).evaluate(b => b.dispatchEvent(new PointerEvent('click', { bubbles: true, pointerType: 'touch' })));
    assert.equal(await page.textContent('#infoTitle'), `${await page.textContent('#albumTitle i').then(t => t.replace('from ', ''))}, song 3`, 'a finger gets the card too');
  } else assert.equal((await hangs()).text, name);
}));

test('what is said names the artist, not what comes next, and the demo buttons are under the field', () => on(false, async o => {
  const { page } = o, { playing } = await o.do('whats_playing');
  assert.equal((await o.says()).trim(), `Playing ${playing.artist}.`);
  const field = await o.box('#ask'), title = await o.box('.top h2'), count = await o.box('#count');
  for (const q of ['#specOpen', '#speed']) { const b = await o.box(q); assert.ok(b.y >= field.y + field.height, `${q} is not under the field`); assert.match(await page.textContent(q), /Demo/); }
  assert.ok(count.x >= title.x + title.width && count.y < title.y + title.height, 'the count is not beside the title');
  const [clusters, effects] = [await o.box('#clustersOpen'), await o.box('#effectsOpen')]; assert.ok(clusters.x + clusters.width <= effects.x);
}));

test('the whole route fits its panel, or fades and scrolls', () => on(true, async o => {
  await o.do('show_route', { from: 'Radiohead', to: 'Metallica' }); await o.page.locator('#route').waitFor();
  const panel = await o.box('#route'), size = o.page.viewportSize();
  assert.ok(panel.x >= 0 && panel.x + panel.width <= size.width && panel.y + panel.height <= size.height);
  for (const q of ['#playRoute', '#routeClose']) { const b = await o.box(q); assert.ok(b.x >= panel.x && b.x + b.width <= panel.x + panel.width && b.y + b.height <= panel.y + panel.height, `${q} is cut off`); }
}));

test('an artist who goes out of view waits at the edge, and pressing them goes back', () => on(false, async o => {
  const { page } = o;
  await o.do('show_artist', { artist: 'Miles Davis' }); await page.locator('#aim').waitFor();
  const face = await o.box('#wave'), size = page.viewportSize();
  assert.ok(face.x >= 0 && face.y >= 0 && face.x + face.width <= size.width && face.y + face.height <= size.height);
  await page.click('#wave'); await page.locator('#aim').waitFor({ state: 'hidden' });
}));

test('without a name, the one cluster of your own is meant, never Favorites', () => on(false, async o => {
  const add = who => o.page.evaluate(w => window.MUSIC.do('play_cluster', { action: 'add', artists: [w] }).then(c => c.cluster, e => e.message), who);
  assert.match(await add('Poppy'), /no clusters yet/);
  await o.do('play_cluster', { action: 'make', cluster: 'Mine', artists: ['Spiritbox', 'Maphra'] }); await o.page.click('#clusterBack'); await o.page.click('#clustersClose');
  assert.equal(await add('Poppy'), 'Mine');
}));

test('going to a place by language shows hidden artists again', () => on(false, async o => {
  const { page } = o;
  await o.ask('hide uncharted'); await page.waitForFunction(() => !window.SKY.uncharted);
  await o.do('show_genre', { genre: 'Japanese music' }); assert.equal(await page.evaluate(() => window.SKY.uncharted), true);
}));

for (const phone of [true, false]) {
  test(`${phone ? 'phone' : 'computer'}: a card in Up next reads song, artist, album, and both names are easy to read`, () => on(phone, async o => {
    const { page } = o;
    await o.do('queue', { action: 'add', artist: 'Spiritbox', song: 'Holy Roller' });
    await page.evaluate(() => document.querySelector('#nextOpen').click());
    for (const theme of ['light', 'dark']) {
      await page.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
      const cards = await page.evaluate(() => {
        const px = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        /* what a color looks like on top of the ones below it */
        const mix = list => { px.clearRect(0, 0, 1, 1); list.forEach(c => { px.fillStyle = c; px.fillRect(0, 0, 1, 1); }); return [...px.getImageData(0, 0, 1, 1).data].slice(0, 3); };
        const light = c => c.map(v => v / 255).map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0);
        return [...document.querySelectorAll('#bigNext > * > button:first-child')].map(b => {
          const under = []; for (let e = b; e; e = e.parentElement) under.unshift(getComputedStyle(e).backgroundColor);
          const back = light(mix(under)), lines = ['b', '.by', '.album'].map(q => b.querySelector(q));
          return {
            name: b.textContent, tops: lines.map(e => e.getBoundingClientRect().top),
            worst: Math.min(...lines.map(e => { const c = light(mix([...under, getComputedStyle(e).color])); return (Math.max(c, back) + 0.05) / (Math.min(c, back) + 0.05); })),
            plain: getComputedStyle(lines[1]).color === getComputedStyle(lines[0]).color && getComputedStyle(lines[1]).backgroundColor === 'rgba(0, 0, 0, 0)'
          };
        });
      });
      assert.ok(cards.length >= 5, `only ${cards.length} cards`);
      for (const c of cards) {
        assert.ok(c.tops[0] < c.tops[1] && c.tops[1] < c.tops[2], `${c.name}: not song, artist, album`);
        assert.ok(c.worst >= 4.5, `${theme}: ${c.name} is hard to read (${c.worst.toFixed(2)})`);
        assert.ok(c.plain, `${c.name}: the artist is not plain text`);
      }
    }
  }));
}
