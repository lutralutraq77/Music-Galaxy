'use strict';
/* The app's own screens (app/ui), with made-up answers from the Rust side. F1 to F10 are the checks in docs/feature-1.md */
const test = require('node:test'), assert = require('node:assert/strict'), openApp = require('./open-app.js');

async function on(options, run) {
  const o = await openApp(options), { page } = o;
  o.until = async (what, ok, note, ms = 10000) => { const end = Date.now() + ms; let got; do { got = await what(); if (ok(got)) return got; await page.waitForTimeout(40); } while (Date.now() < end); assert.fail(`${note}: ${JSON.stringify(got)}`); };
  o.says = () => page.evaluate(() => document.querySelector('#says').textContent.trim());
  o.saying = (re, ms) => o.until(o.says, t => re.test(t), `the header should say ${re}`, ms);
  o.play = async name => { await page.fill('#words', `play ${name}`); await page.press('#words', 'Enter'); };
  o.now = () => page.evaluate(() => { const s = q => document.querySelector(q), sec = t => { const [m, n] = t.split(':'); return m * 60 + +n; }; return { title: s('#songName').textContent, by: s('#songBy').textContent, at: sec(s('#timeNow').textContent), all: s('#timeAll').textContent, button: s('#toggle').getAttribute('aria-label') }; });
  o.hears = (by, ms) => o.until(o.now, n => n.by === by && n.at >= 1, `${by} should be playing`, ms);
  o.found = () => o.asked.filter(a => a.name === 'find').map(a => a.track.videoId);
  /* how far the drawn ring is from a circle: the difference between its nearest and farthest point from the middle, in pixels */
  o.bumps = () => page.evaluate(() => {
    const c = document.querySelector('#wave canvas'), { width: w, height: h } = c, px = c.getContext('2d').getImageData(0, 0, w, h).data, far = Array(72).fill(0);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (px[(y * w + x) * 4 + 3] > 200) { const i = Math.floor((Math.atan2(y - h / 2, x - w / 2) / Math.PI + 1) * 36) % 72; far[i] = Math.max(far[i], Math.hypot(x - w / 2, y - h / 2)); }
    return Math.max(...far) - Math.min(...far);
  });
  try { await page.locator('#says').waitFor(); await o.saying(/./); await run(o); assert.deepEqual(o.errors, []); assert.deepEqual(o.outside, [], 'the screens went to the internet'); } finally { await o.close(); }
}

for (const phone of [false, true]) {
  test(`${phone ? 'phone' : 'computer'}: nothing plays at the start, and the artist in the middle starts the music (X1)`, () => on({ phone }, async o => {
    assert.equal(await o.says(), 'Tap an artist to play something.');
    await o.page.waitForTimeout(1500);
    assert.deepEqual([o.found(), o.sounds], [[], []], 'sound was fetched before anything was played');
    assert.equal(await o.page.isVisible('#wave'), false, 'a wave without a song');
    await o.play('Spiritbox'); await o.hears('Spiritbox');
    assert.ok(await o.page.isVisible('#wave'));
  }));
}

test('F3: time, pause and seeking follow the sound, and the wave rests when it does', () => on({ motion: 'no-preference' }, async o => {
  const { page } = o;
  await o.play('Spiritbox'); const n = await o.hears('Spiritbox');
  assert.deepEqual([n.title, n.all, n.button], ['One by Spiritbox', '1:00', 'Pause']);
  await o.until(o.bumps, b => b > 3, 'the wave should move with the sound');
  await page.evaluate(() => window.MUSIC.do('control', { action: 'pause' }));
  const at = (await o.now()).at; await page.waitForTimeout(1500);
  assert.ok((await o.now()).at - at <= 1, 'the time ran on while paused'); assert.equal((await o.now()).button, 'Play');
  await o.until(o.bumps, b => b < 2, 'a paused song should have a plain circle');
  await page.click('#wave');
  await page.evaluate(() => { const s = document.querySelector('#seek'); s.value = 500; s.dispatchEvent(new Event('input', { bubbles: true })); s.dispatchEvent(new Event('change', { bubbles: true })); });
  assert.equal((await o.now()).at, 30);
  await page.click('#toggle'); await o.until(o.now, x => x.at >= 31 && x.at < 36, 'the song should go on from the middle');
}));

test('F4: the next song starts within half a second, without a click', () => on({ rust: { seconds: 4 } }, async o => {
  await o.page.evaluate(() => { window.GAPS = []; const P = HTMLMediaElement.prototype, set = Object.getOwnPropertyDescriptor(P, 'src').set; let ended = 0;
    Object.defineProperty(P, 'src', { ...Object.getOwnPropertyDescriptor(P, 'src'), set(v) { this.addEventListener('ended', () => { ended = performance.now(); }, { once: true }); this.addEventListener('timeupdate', () => { if (ended && this.currentTime > 0) { window.GAPS.push(performance.now() - ended); ended = 0; } }); set.call(this, v); } }); });
  await o.play('Spiritbox');
  const gaps = await o.until(() => o.page.evaluate(() => window.GAPS), g => g.length >= 2, 'two songs should have followed', 20000);
  /* timeupdate itself comes up to a quarter of a second late */
  assert.ok(Math.max(...gaps) < 500, `silence between songs: ${gaps.map(Math.round)} ms`);
}));

test('F4: several artists pressed quickly play only the last one', () => on({ rust: { wait: 300 } }, async o => {
  for (const a of ['Spiritbox', 'Poppy', 'Bad Omens', 'Maphra']) await o.play(a);
  await o.hears('Maphra');
  assert.deepEqual([...new Set(o.sounds.map(s => s.id))], ['Maphra-1']);
}));

test('X2: after a second of silence the header says what it is looking for', () => on({ rust: { wait: 1500 } }, async o => {
  await o.play('Spiritbox'); await o.saying(/^Looking for (a song by Spiritbox|“One by Spiritbox”)\.$/); await o.saying(/^Playing Spiritbox/); await o.hears('Spiritbox');
}));

test('X3: a song that can’t be played is named, and another follows by itself after three seconds', () => on({ rust: { find: { 'Spiritbox-1': 'unavailable' } } }, async o => {
  await o.play('Spiritbox'); await o.saying(/^YouTube doesn’t offer “One by Spiritbox” here\.$/);
  const t = Date.now(); await o.until(o.now, n => n.by !== 'Spiritbox' || n.title !== 'One by Spiritbox', 'another song should come'); assert.ok(Date.now() - t > 2500, 'too soon to read it');
  await o.until(o.now, n => n.at >= 1, 'another song should play'); assert.ok(!o.sounds.some(s => s.id === 'Spiritbox-1'));
}));

test('X3: after three in a row it stops', () => on({ rust: { find: new Proxy({}, { get: (_, k) => typeof k === 'string' ? 'notNow' : undefined }) } }, async o => {
  await o.play('Spiritbox'); await o.saying(/three in a row, so I’ve stopped\.$/, 15000);
  /* looking ahead may still be going on */
  await o.page.waitForTimeout(1500); const n = o.found().length; assert.equal((await o.now()).button, 'Play'); await o.page.waitForTimeout(3500); assert.equal(o.found().length, n); assert.deepEqual(o.sounds, []);
}));

test('X5: another upload is not passed off as the song itself', () => on({ rust: { find: { 'Spiritbox-1': { instead: { title: 'One', artist: 'Someone', same: false } }, 'Poppy-1': { instead: { title: 'One by Poppy', artist: 'Poppy', same: true } } } } }, async o => {
  await o.play('Spiritbox'); await o.saying(/This is another upload of “One by Spiritbox”\.$/);
  await o.play('Poppy'); await o.hears('Poppy'); assert.doesNotMatch(await o.says(), /another upload/);
}));

test('X6: an artist who may be somebody else plays only when chosen, and the header says so', () => {
  const doubt = { sure: false, songs: [{ videoId: 'doubt', title: 'Tiny Dancer', artist: 'x', album: null, seconds: 60 }] }, names = ['Future Palace', 'Bring Me The Horizon', 'Ad Infinitum', 'Bad Omens'];
  return on({ rust: { seconds: 3, songs: Object.fromEntries(names.map(n => [n, doubt])) } }, async o => {
    await o.play('Spiritbox'); await o.hears('Spiritbox');
    await o.until(() => new Set(o.sounds.map(s => s.id)).size, n => n >= 3, 'songs should follow', 20000);
    assert.ok(!o.sounds.some(s => s.id === 'doubt'), 'a doubtful song played by itself');
    await o.play('Bad Omens'); await o.saying(/This may be another artist called Bad Omens\.$/);
  });
});

test('F6, X4: without internet it says so once, keeps its place, and goes on by itself', () => on({ rust: { offline: true } }, async o => {
  await o.play('Spiritbox'); await o.saying(/^No internet\. The music goes on when it’s back\.$/);
  assert.equal((await o.now()).by, 'Spiritbox');
  await o.page.fill('#words', 'Poppy'); await o.page.waitForTimeout(300); assert.equal((await o.now()).by, 'Spiritbox');
  o.rust.offline = false; await o.hears('Spiritbox', 9000);
}));

test('F7: a wrong key is said once, and the music plays anyway (X12)', () => on({ rust: { find: { 'Spiritbox-1': { wrongKey: true }, 'Poppy-1': { wrongKey: true } } } }, async o => {
  await o.play('Spiritbox'); await o.saying(/Your server doesn’t know the app’s key, so I play without it\.$/); await o.hears('Spiritbox');
  await o.play('Poppy'); await o.hears('Poppy'); assert.doesNotMatch(await o.says(), /key/);
}));

test('F7: sound that breaks off goes on at the same second', () => on({}, async o => {
  await o.play('Spiritbox'); await o.hears('Spiritbox');
  /* the server goes away: whatever isn't fetched yet fails, as after seeking */
  o.rust.dead = true;
  await o.page.evaluate(() => { const s = document.querySelector('#seek'); s.value = 500; s.dispatchEvent(new Event('input', { bubbles: true })); s.dispatchEvent(new Event('change', { bubbles: true })); });
  await o.page.waitForTimeout(500); o.rust.dead = false;
  await o.until(o.now, n => n.by === 'Spiritbox' && n.at >= 31 && n.at < 45, 'the same song should go on from there', 15000);
}));

test('F8: your artists and dark or light are back after a restart, and a damaged file only starts afresh', async () => {
  const artists = [{ name: 'Spiritbox', album: 'Eternal Blue', mbid: null }, { name: 'Radiohead', album: 'OK Computer', mbid: 'a74b1b7f-71a5-4011-9441-d0b5e4122711' }];
  await on({ start: { kept: { artists, look: 'dark' } } }, async o => {
    assert.equal(await o.page.evaluate(() => document.documentElement.dataset.theme), 'dark');
    await o.play('Radiohead'); await o.hears('Radiohead');
    await o.page.evaluate(() => window.MUSIC.do('your_artists', { remove: ['Spiritbox'] }));
    await o.until(() => o.state.kept, k => k && k.artists.length === 1, 'the change should be kept');
    assert.deepEqual(o.state.kept.artists, [artists[1]]); assert.equal(o.state.kept.look, 'dark');
    /* the last one may go too (X1) */
    await o.page.evaluate(() => window.MUSIC.do('your_artists', { remove: ['Radiohead'] })); await o.until(() => o.state.kept, k => k.artists.length === 0, 'the last artist should go');
  });
  await on({ start: { kept: { artists: [] } } }, async o => { assert.equal(await o.says(), 'Tap an artist to play something.'); await o.play('Spiritbox'); await o.hears('Spiritbox'); });
  await on({ start: { damaged: true } }, async o => { assert.match(await o.says(), /couldn’t be read, so this is a fresh start\. The old file is still there\. Tap an artist to play something\.$/); });
});

test('X13: a change that can’t be saved is said, and the app goes on', () => on({ rust: { keep: 'notSaved' } }, async o => {
  await o.page.evaluate(() => window.MUSIC.do('your_artists', { remove: ['Poppy'] })); await o.saying(/can’t be saved on your computer right now/); await o.play('Spiritbox'); await o.hears('Spiritbox');
}));
