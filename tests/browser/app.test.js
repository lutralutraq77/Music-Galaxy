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
    Object.defineProperty(P, 'src', { ...Object.getOwnPropertyDescriptor(P, 'src'), set(v) { this.addEventListener('ended', () => { ended = performance.now(); }, { once: true }); window.EL = this; set.call(this, v); } });
    setInterval(() => { if (ended && window.EL.currentTime > 0 && !window.EL.ended) { window.GAPS.push(performance.now() - ended); ended = 0; } }, 5); });
  await o.play('Spiritbox');
  const gaps = await o.until(() => o.page.evaluate(() => window.GAPS), g => g.length >= 2, 'two songs should have followed', 20000);
  assert.ok(Math.max(...gaps) < 500, `silence between songs: ${gaps.map(Math.round)} ms`);
}));

test('F4: several artists pressed quickly play only the last one', () => on({ rust: { wait: 300 } }, async o => {
  await o.page.evaluate(() => { for (const artist of ['Spiritbox', 'Poppy', 'Bad Omens', 'Maphra']) window.MUSIC.do('play_artist', { artist }); });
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
  assert.match(await o.says(), /^Playing Spiritbox/, 'the header should not go on about the internet');
}));

test('in a browser the server of the page finds, plays and keeps, and the music goes on after that server was gone', () => on({ web: true, rust: { songs: { Blurred: 'nobody' } } }, async o => {
  await o.play('Spiritbox'); await o.hears('Spiritbox'); for (const name of ['songs', 'find']) assert.ok(o.asked.some(a => a.name === name), name);
  await o.page.evaluate(() => window.MUSIC.do('your_artists', { remove: ['Ad Infinitum'] }));
  await o.until(() => o.state.kept, k => k && k.artists && k.artists.length === 11, 'the change should be kept');
  await o.play('Blurred'); await o.saying(/^I can’t find any songs by Blurred\./);
  o.rust.gone = true; await o.play('Poppy'); await o.saying(/^Music Galaxy isn’t running\. The music goes on when it’s back\.$/);
  await o.page.evaluate(() => { window.MUSIC.do('your_artists', { remove: ['Blurred'] }); }); await o.page.waitForTimeout(300); assert.equal(o.state.kept.artists.length, 11);
  o.rust.gone = false; await o.hears('Poppy', 9000);
  await o.until(() => o.state.kept, k => k.artists.length === 10, 'what was changed meanwhile should be kept too');
}));

test('the albums’ covers come although their list could not be fetched the first time', () => on({ web: true, rust: { missing: 'covers.js' } }, async o => {
  await o.play('Spiritbox'); await o.hears('Spiritbox'); assert.ok(o.rust.missed, 'the list should have been asked for');
  o.rust.missing = ''; await o.play('Poppy'); await o.hears('Poppy'); await o.until(() => o.rust.came, Boolean, 'the list should be asked for again');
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
    assert.deepEqual(o.state.kept.artists.map(({ place, ...a }) => a), [artists[1]]); assert.equal(o.state.kept.look, 'dark');
    /* the last one may go too (X1) */
    await o.page.evaluate(() => window.MUSIC.do('your_artists', { remove: ['Radiohead'] })); await o.until(() => o.state.kept, k => k.artists.length === 0, 'the last artist should go');
  });
  await on({ start: { kept: { artists: [] } } }, async o => { assert.equal(await o.says(), 'Tap an artist to play something.'); await o.play('Spiritbox'); await o.hears('Spiritbox'); });
  await on({ start: { damaged: true } }, async o => { assert.match(await o.says(), /couldn’t be read, so this is a fresh start\. The old file is still there\. Tap an artist to play something\.$/); });
});

test('X13: a change that can’t be saved is said, and the app goes on', () => on({ rust: { keep: 'notSaved' } }, async o => {
  await o.page.evaluate(() => window.MUSIC.do('your_artists', { remove: ['Poppy'] })); await o.saying(/can’t be saved on your computer right now/); await o.play('Spiritbox'); await o.hears('Spiritbox');
}));

/* ---------- Step 2: albums, covers and corrections ---------- */

const albumsBy = (o, artist, album) => o.page.evaluate(([a, b]) => window.MUSIC.do('albums', { artist: a, ...(b ? { album: b } : {}) }), [artist, album]);
const strip = o => o.page.evaluate(() => [...document.querySelectorAll('#albumList li')].map(li => li.textContent));
const card = o => o.page.evaluate(() => (document.querySelector('#songInfo').hidden ? null : ['#infoTitle', '#infoBy', '#infoMore'].map(q => document.querySelector(q).textContent)));

test('G7: an album opens with its real songs, and one of them plays as the recording of that length', () => on({}, async o => {
  await albumsBy(o, 'Spiritbox'); await o.page.click('#albumList li:has-text("Eternal Blue") button');
  await o.until(() => strip(o), l => l.join() === 'Sun Killer,Hurt You,Yellowjacket', 'the real songs should be listed');
  /* one length isn't known, so the whole album's isn't either */
  await o.page.mouse.move(5, 300); /* the pointer may be on a song by now, and then the card is about that one */
  const [, by, more] = await o.until(() => card(o), c => c && c[0] === 'Eternal Blue', 'the card should be about the album'); assert.match(by, /^Spiritbox, 2021, album$/); assert.match(more, /^3 songs, (?!.*\d:\d)/);
  await o.page.hover('#albumList li:nth-child(2)'); await o.until(() => card(o), c => c && c[0] === 'Hurt You', 'the card should be about the song');
  assert.match((await card(o))[2], /^3:50, song 2 of 3, /);
  await o.page.click('#albumList li:nth-child(2) button'); await o.hears('Spiritbox'); assert.equal((await o.now()).title, 'Hurt You');
  assert.deepEqual(o.asked.find(a => a.name === 'matching').sought, { artist: 'Spiritbox', title: 'Hurt You', album: 'Eternal Blue', seconds: 230 });
  assert.ok(o.found().includes('matching-Hurt You'));
}));

test('G7: an album plays from its first song to its last', () => on({ rust: { seconds: 2 } }, async o => {
  await o.page.evaluate(() => window.MUSIC.do('queue', { action: 'play', artist: 'Spiritbox', album: 'Eternal Blue' }));
  for (const title of ['Sun Killer', 'Hurt You', 'Yellowjacket']) await o.until(o.now, n => n.title === title && n.by === 'Spiritbox', `${title} should play`);
}));

for (const [why, NO] of [['offline', 'No internet, so I can’t look up the songs.'], ['notNow', 'MusicBrainz, which knows the songs, doesn’t answer right now. Try again in a minute.']]) test(`G7: when an album’s songs can’t be looked up it says so (${why}), and a second try works`, () => on({ rust: { album: { 'Eternal Blue': why } } }, async o => {
  await albumsBy(o, 'Spiritbox'); const open = () => o.page.click('#albumList li:has-text("Eternal Blue") button');
  await open(); await o.until(o.says, t => t === NO, 'it should say why'); assert.deepEqual(await strip(o), [NO]);
  o.rust.album = {}; await o.page.click('#albumBack'); await open(); await o.until(() => strip(o), l => l.length === 3, 'the songs should come');
}));

test('M1: a recording that isn’t certain is not passed off as the song', () => on({ rust: { matching: { 'Hurt You': { sure: false } } } }, async o => {
  await albumsBy(o, 'Spiritbox', 'Eternal Blue'); await o.page.click('#albumList li:nth-child(2) button'); await o.saying(/This may be another recording of “Hurt You”\./);
}));

test('X7: “wrong song” plays the next best recording and keeps to it', () => on({}, async o => {
  await o.play('Spiritbox'); await o.hears('Spiritbox'); const { title } = await o.now();
  await o.page.fill('#words', 'wrong song'); await o.page.press('#words', 'Enter');
  await o.until(o.found, l => l.includes(`correct-${title}`), 'another recording should be asked for'); await o.hears('Spiritbox'); assert.equal((await o.now()).title, title);
  const { wrong } = o.asked.find(a => a.name === 'correct'); assert.deepEqual(wrong, ['Spiritbox-1']);
  o.rust.correct = 'nobody'; await o.page.fill('#words', 'that’s the wrong version'); await o.page.press('#words', 'Enter'); await o.saying(/^I don’t know another recording of “/);
}));

test('X7: before the new song is found there is nothing to correct', () => on({}, async o => {
  await o.play('Spiritbox'); await o.hears('Spiritbox'); o.rust.wait = 1500;
  await o.play('Poppy'); await o.until(o.now, n => n.by === 'Poppy', 'Poppy should be next'); await o.page.fill('#words', 'wrong song'); await o.page.press('#words', 'Enter');
  await o.saying(/^I’m still looking for “/); assert.ok(!o.asked.some(a => a.name === 'correct'), 'the song before must not count');
}));

test('G7: two albums in the queue with a song of the same name each play their own', () => on({ rust: { seconds: 2, album: Object.fromEntries([['Eternal Blue', 200], ['The Fear of Fear', 300]].map(([t, n]) => [t, { mbid: '', songs: [{ title: 'Same', artist: 'Spiritbox', seconds: n }] }])) } }, async o => {
  for (const album of ['Eternal Blue', 'The Fear of Fear']) await o.page.evaluate(x => window.MUSIC.do('queue', { action: 'add', artist: 'Spiritbox', album: x }), album);
  await o.page.evaluate(() => window.MUSIC.do('control', { action: 'resume' }));
  const asked = () => [...new Set(o.asked.filter(a => a.name === 'matching').map(a => `${a.sought.album} ${a.sought.seconds}`))];
  await o.until(asked, l => l.length === 2, 'both should be looked for'); assert.deepEqual(asked(), ['Eternal Blue 200', 'The Fear of Fear 300']);
}));

test('M3: a cover that didn’t come with the map is fetched, and the drawn one stays without it', () => on({ rust: { cover: { 'Eternal Blue': '1' } } }, async o => {
  const background = () => o.page.evaluate(() => document.querySelector('#infoArt').style.background);
  await o.page.route('**/covers.js', r => r.fulfill({ contentType: 'text/javascript', body: 'skyCovers({});' }));
  await albumsBy(o, 'Spiritbox', 'Eternal Blue'); await o.until(background, b => /cover\/cover-1/.test(b), 'the cover should show');
  await o.page.click('#albumBack'); await o.page.click('#albumList li:not(:has-text("Eternal Blue")) button'); await o.until(background, b => /^url\("data:image/.test(b), 'the drawn cover should show');
}));

/* ---------- Step 3: the queue and Up next ---------- */

/* An evening in short: 150 things in a fixed but mixed order, each compared with the rules in the design */
for (const seed of [1, 2, 3]) test(`Q1: songs, albums, Back, Skip and moving things keep the right order (evening ${seed})`, () => on({ rust: { album: { 'Eternal Blue': { mbid: '', songs: ['E1', 'E2', 'E3'].map(title => ({ title, artist: 'Spiritbox', seconds: 60 })) }, Flux: { mbid: '', songs: ['F1', 'F2', 'F3'].map(title => ({ title, artist: 'Poppy', seconds: 60 })) } } } }, async o => {
  const wrong = await o.page.evaluate(async seed => {
    let n = seed; const roll = k => { n = (n * 1103515245 + 12345) % 2147483648; return Math.floor(n / 65536) % k; };
    const act = (name, input = {}) => window.MUSIC.do(name, input), unknown = s => [s.playing.title, ...s.queue.map(b => b.title)].includes('A song of theirs');
    /* once every title is known */
    const state = async () => { for (let i = 0; ; i++) { const s = await act('queue', { action: 'show' }); document.querySelector('#large').close(); if (!unknown(s) || i > 100) return s; await new Promise(ok => setTimeout(ok, 30)); } };
    const albums = [['Spiritbox', 'Eternal Blue', ['E1', 'E2', 'E3']], ['Poppy', 'Flux', ['F1', 'F2', 'F3']]], names = ['Radiohead', 'Metallica', 'Björk', 'Coldplay'];
    await act('play_artist', { artist: 'Spiritbox' });
    /* what should be: the queue as [title, songs still to come], the song playing, and the songs before it */
    let queue = [], past = [], now = (await state()).playing.title; const told = [];
    const leave = () => { queue = queue.filter(b => !b.started && !b.left); }, start = b => { past.push(now); now = b.songs.shift(); b.started = true; if (!b.songs.length) queue.splice(queue.indexOf(b), 1); };
    for (let step = 0; step < 150; step++) {
      const what = ['add', 'album', 'next', 'skip', 'skip', 'skip', 'back', 'move', 'remove', 'play', 'album now'][roll(11)], full = queue.length >= 12; let expected = true;
      const [artist, album, songs] = albums[roll(2)], name = names[roll(4)];
      if ((what === 'add' || what === 'next') && !full) { await act('queue', { action: what === 'add' ? 'add' : 'play_next', artist: name }); const b = { any: name, songs: [null] }; if (what === 'add') queue.push(b); else queue.unshift(b); }
      else if (what === 'album' && !full) { await act('queue', { action: 'add', artist, album }); queue.push({ title: album, songs: [...songs] }); }
      else if (what === 'album now') { await act('queue', { action: 'play', artist, album }); queue = queue.filter(b => !b.started); const b = { title: album, songs: [...songs] }; queue.unshift(b); start(b); }
      else if (what === 'play') { await act('play_artist', { artist: name }); leave(); past.push(now); now = null; expected = false; }
      else if (what === 'skip') { await act('control', { action: 'skip' }); if (queue.length) { start(queue[0]); } else { past.push(now); now = null; expected = false; } }
      else if (what === 'back' && past.length) { await act('control', { action: 'back' }); queue.unshift({ title: now, songs: [now], left: true }); now = past.pop(); }
      else if (what === 'move' && queue.length > 1) { const from = roll(queue.length), to = roll(queue.length); await act('queue', { action: 'move', position: from + 1, to: to + 1 }); queue.splice(to, 0, queue.splice(from, 1)[0]); }
      else if (what === 'remove' && queue.length) { const at = roll(queue.length); await act('queue', { action: 'remove', position: at + 1 }); queue.splice(at, 1); }
      else continue;
      const s = await state(); told.push(what);
      if (now === null) now = s.playing.title; if (expected && s.playing.title !== now) return { step, what, playing: s.playing.title, expected: now, told: told.slice(-6) };
      const seen = s.queue.map(b => [b.artist, b.songs_left]).join(), want = queue.map((b, i) => [b.any || s.queue[i]?.artist, b.songs.length]).join();
      if (seen !== want || queue.some((b, i) => b.title && s.queue[i].title !== b.title)) return { step, what, seen: s.queue.map(b => `${b.title} ${b.songs_left}`), want: queue.map(b => `${b.title || b.any} ${b.songs.length}`), told: told.slice(-6) };
      /* what a queued artist's song is called is known once it is there */
      queue.forEach((b, i) => { if (b.any && b.songs[0] === null) { b.songs = [s.queue[i].title]; b.title = s.queue[i].title; } });
    }
    return told.length > 100 ? null : { told: told.length };
  }, seed);
  assert.equal(wrong, null);
}));

test('Q1: an artist who waits in the queue gets the real title of their song', () => on({ rust: { wait: 600 } }, async o => {
  await o.page.evaluate(() => window.MUSIC.do('queue', { action: 'add', artist: 'Radiohead' }));
  const waits = () => o.page.evaluate(() => document.querySelector('#next [data-key] b').textContent);
  assert.equal(await waits(), 'A song of theirs'); await o.until(waits, t => t === 'One by Radiohead', 'the real title should come');
}));

/* ---------- What the code review found ---------- */

const doubtful = name => ({ sure: false, songs: [{ videoId: `doubt-${name}`, title: `Maybe by ${name}`, artist: name, album: null, seconds: 60 }] });
const tool = (o, name, input) => o.page.evaluate(([n, i]) => window.MUSIC.do(n, i), [name, input]);

test('X6: when nobody is certain, the music still plays, with the warning', () => on({ rust: { songs: new Proxy({}, { get: (_, k) => typeof k === 'string' ? doubtful(k) : undefined }) } }, async o => {
  await o.page.waitForTimeout(800); await tool(o, 'control', { action: 'resume' });
  await o.saying(/This may be another artist called /); await o.until(o.now, n => n.at >= 1, 'something should play');
}));

test('X6: a doubtful song from your queue plays, with the warning', () => on({ rust: { songs: { Poppy: doubtful('Poppy') } } }, async o => {
  await o.play('Spiritbox'); await o.hears('Spiritbox');
  await tool(o, 'play_artist', { artist: 'Poppy', when: 'next' }); await tool(o, 'control', { action: 'skip' });
  await o.hears('Poppy'); assert.match(await o.says(), /This may be another artist called Poppy\.$/);
}));

test('X3: sound that never starts is given up, not asked for without end', () => on({ rust: { dead: true } }, async o => {
  await o.play('Spiritbox'); await o.saying(/^“One by Spiritbox” can’t be played right now\.$/);
  assert.ok(o.sounds.length < 10, `${o.sounds.length} questions for one song`);
}));

test('titles in another alphabet play the song they name', () => {
  const songs = ['夜に駆ける', '群青', '怪物'].map((title, i) => ({ videoId: `yoasobi-${i}`, title, artist: 'Poppy', album: null, seconds: 60 }));
  return on({ rust: { songs: { Poppy: { sure: true, songs } } } }, async o => {
    await o.play('Poppy'); await o.hears('Poppy'); assert.equal((await o.now()).title, '夜に駆ける'); assert.equal(o.sounds[0].id, 'yoasobi-0');
  });
});

test('a paused song stays paused when its sound breaks, and goes on when asked', () => on({}, async o => {
  await o.page.evaluate(() => { const P = HTMLMediaElement.prototype, play = P.play; P.play = function () { window.PLAYER = this; return play.call(this); }; });
  await o.play('Spiritbox'); await o.hears('Spiritbox'); await tool(o, 'control', { action: 'pause' });
  await o.page.evaluate(() => window.PLAYER.dispatchEvent(new Event('error'))); await o.page.waitForTimeout(1200);
  const n = await o.now(); assert.equal(n.button, 'Play'); assert.ok(n.at >= 1);
  await tool(o, 'control', { action: 'resume' }); await o.until(o.now, x => x.by === 'Spiritbox' && x.at > n.at, 'it should go on');
}));

test('Pause while the agent’s pick is looked up holds', () => on({ rust: { wait: 700, songs: { 'Ad Infinitum': doubtful('Ad Infinitum') } } }, async o => {
  await tool(o, 'control', { action: 'resume' }); await tool(o, 'control', { action: 'pause' }); await o.page.waitForTimeout(3500);
  assert.equal((await o.now()).button, 'Play'); assert.deepEqual(o.sounds, []);
}));

test('a song asked for by name plays, also before that artist was looked up', () => on({ rust: { wait: 400 } }, async o => {
  await o.play('Two by Poppy'); await o.hears('Poppy'); assert.equal((await o.now()).title, 'Two by Poppy');
}));

test('F8: an artist is found again by their place on the map, and never taken for another of the same name', async () => {
  let place;
  await on({}, async o => { await tool(o, 'your_artists', { add: ['Radiohead'] }); const k = await o.until(() => o.state.kept, x => x && x.artists.find(a => a.name === 'Radiohead'), 'they should be kept'); place = k.artists.find(a => a.name === 'Radiohead').place; assert.ok(Number.isInteger(place)); });
  const names = async (o, n) => { const all = () => tool(o, 'whats_playing', {}).then(s => s.up_next); return n ? o.until(all, l => l.includes('Radiohead'), 'they should be back') : (await o.page.waitForTimeout(2500), all()); };
  const spiritbox = { name: 'Spiritbox', album: 'Eternal Blue', mbid: null, place: null }, other = { name: 'Radiohead', album: 'An Album Of Somebody Else', mbid: null };
  await on({ start: { kept: { artists: [spiritbox, { ...other, place }] } } }, o => names(o, true));
  await on({ start: { kept: { artists: [spiritbox, { ...other, place: 5 }] } } }, async o => {
    assert.ok(!(await names(o, false)).includes('Radiohead'));
    /* but they stay kept, for a later map */
    await tool(o, 'your_artists', { add: ['Poppy'] }); const k = await o.until(() => o.state.kept, x => !!x, 'kept'); assert.ok(k.artists.some(a => a.name === 'Radiohead'));
  });
});

test('one of the first artists can be removed while playing, added again and removed again', () => on({}, async o => {
  await o.play('Spiritbox'); await o.hears('Spiritbox');
  const count = () => o.state.kept.artists.filter(a => a.name === 'Spiritbox').length;
  for (const [what, n] of [['remove', 0], ['add', 1], ['remove', 0]]) { await tool(o, 'your_artists', { [what]: ['Spiritbox'] }); await o.until(async () => o.state.kept && count(), c => c === n, `after ${what}`); }
}));

/* ---------- Step 4: saving and backup ---------- */

/* Ends the app and starts it again with what was kept */
const restart = (o, rest, run, more = {}) => on({ ...rest, start: { kept: structuredClone(o.state.kept), ...more } }, run);
/* closing the large player moves the focus a moment later, so wait for that before typing */
const inQueue = async o => { const { queue } = await tool(o, 'queue', { action: 'show' }); await o.page.evaluate(() => new Promise(ok => { const l = document.querySelector('#large'); l.addEventListener('close', () => ok(), { once: true }); l.close(); })); return queue.map(b => [b.title, b.songs_left]); };
const TWO = { rust: { album: { 'Eternal Blue': { mbid: '', songs: ['E1', 'E2', 'E3'].map(title => ({ title, artist: 'Spiritbox', seconds: 60 })) } } } };

test('S1: the queue is back after a restart, with the song that was playing first, and Back still works', () => on(TWO, async o => {
  await o.play('Poppy'); await o.hears('Poppy'); await tool(o, 'queue', { action: 'play', artist: 'Spiritbox', album: 'Eternal Blue' }); await tool(o, 'control', { action: 'skip' });
  await tool(o, 'queue', { action: 'add', artist: 'Radiohead' }); await tool(o, 'queue', { action: 'add', artist: 'Tool' });
  await o.until(() => o.state.kept && o.state.kept.queue, q => q && q.list.length === 3 && q.list.every(b => b.title !== 'A song of theirs'), 'the queue should be kept');
  assert.deepEqual(o.state.kept.queue.list.map(b => [b.who.name, b.at]), [['Spiritbox', 1], ['Radiohead', 0], ['Tool', 0]]);
  await restart(o, TWO, async p => {
    await p.until(() => inQueue(p), q => q.length === 3, 'the queue should be back');
    assert.deepEqual(await inQueue(p), [['Eternal Blue', 2], ['One by Radiohead', 1], ['One by Tool', 1]]); assert.equal(p.sounds.length, 0, 'nothing plays by itself');
    await p.page.click('#skip'); await p.until(p.now, n => n.title === 'E2' && n.at > 0, 'the song from before should play');
    for (const song of ['E3', 'One by Radiohead', 'One by Tool']) { await tool(p, 'control', { action: 'skip' }); await p.until(p.now, n => n.title === song, song); }
    for (const song of ['One by Radiohead', 'E3', 'E2', 'E1', 'One by Poppy']) { await tool(p, 'control', { action: 'back' }); await p.until(p.now, n => n.title === song, `back to ${song}`); }
  });
}));

test('S1: after a restart, choosing something else leaves the song from before, and the queue stays', () => on({}, async o => {
  await o.play('Poppy'); await o.hears('Poppy'); await tool(o, 'queue', { action: 'add', artist: 'Radiohead' });
  await o.until(() => o.state.kept && o.state.kept.queue, q => q && q.list.length === 2, 'the queue should be kept');
  await restart(o, {}, async p => {
    await p.until(() => inQueue(p), q => q.length === 2, 'the queue should be back'); await p.play('Spiritbox'); await p.hears('Spiritbox');
    assert.deepEqual(await inQueue(p), [['One by Radiohead', 1]]);
  });
}));

test('S1: Play pressed before the queue is back still starts with it', () => on({}, async o => {
  await o.play('Poppy'); await o.hears('Poppy'); await o.until(() => o.state.kept && o.state.kept.queue, q => q && q.list.length === 1, 'the queue should be kept');
  await restart(o, {}, async p => { await p.page.evaluate(() => document.querySelector('#toggle').click()); await p.hears('Poppy'); });
}));

test('S1: the switches are back after a restart', () => on({}, async o => {
  await tool(o, 'set_effects', { gravity: false }); await o.page.evaluate(() => document.querySelector('#tunnels').click());
  await o.until(() => o.state.kept, k => k && k.choices.gravity === false && k.choices.wormholes === false, 'both should be kept');
  await restart(o, {}, async p => { const { gravity, wormholes, uncharted } = await tool(p, 'set_effects', {}); assert.deepEqual([gravity, wormholes, uncharted], [false, false, true]); });
}));

/* earlier versions of these screens could have left clusters in the browser */
test('S1: clusters that only the browser remembered are kept from now on, unless there are newer ones', () => on({}, async o => {
  await o.page.evaluate(() => { localStorage.setItem('clusters', JSON.stringify([{ name: 'Rain', tone: 1, list: [{ id: 5, name: 'Someone', album: '' }] }])); }); await o.page.reload();
  await o.until(() => o.state.kept, k => k && k.clusters && k.clusters.some(c => c.name === 'Rain'), 'the browser’s clusters should be kept');
  await on({ start: { kept: { clusters: [{ name: 'Sun', tone: 1, list: [] }] } } }, async p => {
    await p.page.evaluate(() => localStorage.setItem('clusters', JSON.stringify([{ name: 'Rain', tone: 1, list: [{ id: 5, name: 'Someone', album: '' }] }]))); await p.page.reload(); await p.page.waitForTimeout(600); assert.equal(p.state.kept, null);
  });
}));

const waiting = names => ({ kept: { queue: { list: names.map(name => ({ kind: 'song', title: `One by ${name}`, album: '', year: null, songs: [`One by ${name}`], wants: [null], at: 0, started: false, left: false, who: { name, album: '', place: null } })), past: [] } } });
test('S1: however often Play is pressed while the queue is on its way, one song starts, and whoever isn’t on the map any more is left out', () => on({ start: waiting(['Nobody On This Map', 'Poppy', 'Radiohead']) }, async o => {
  await o.page.evaluate(() => { for (let i = 0; i < 3; i++) document.querySelector('#toggle').click(); }); await o.hears('Poppy');
  await o.until(() => o.state.kept, k => k && k.queue, 'the queue should be kept'); assert.deepEqual(o.state.kept.queue.list.map(b => b.who.name), ['Poppy', 'Radiohead']);
}));
test('S1: a queue that can’t come back is not replaced by an empty one, and the music doesn’t wait for it', () => on({ start: waiting(['Nobody On This Map', 'Radiohead']), rust: { missing: '2/find.js' } }, async o => {
  await o.page.evaluate(() => document.querySelector('#toggle').click()); await o.until(o.now, n => n.by, 'someone should be chosen'); await o.page.waitForTimeout(800); assert.equal(o.state.kept, null);
}));

test('S1: a damaged file is replaced by the newest copy, and the header says of which day', () => on({ start: { damaged: true, copy: '2026-12-27' } }, async o => {
  assert.equal(await o.says(), 'What was kept on this computer couldn’t be read, so this is the copy from December 27. Tap an artist to play something.');
}));

test('L3: what you listened to is remembered, with whether it was heard to its end', () => on({ rust: { seconds: 3 } }, async o => {
  await o.play('Poppy'); await o.hears('Poppy'); await o.until(() => o.asked.filter(a => a.name === 'heard'), l => l.length === 1, 'the first song should end');
  await o.until(async () => (await o.now()).at, at => at > 0, 'the next one plays'); await o.play('Spiritbox'); await o.hears('Spiritbox');
  const heard = o.asked.filter(a => a.name === 'heard').map(a => a.song);
  assert.deepEqual(heard.map(h => [h.ended, h.skipped]), [[true, false], [false, true]]); assert.deepEqual([heard[0].artist, heard[0].title, heard[0].seconds], ['Poppy', 'One by Poppy', 3]);
  /* what was jumped over doesn’t count */
  o.rust.seconds = 60; await o.play('Radiohead'); await o.hears('Radiohead'); await o.page.evaluate(() => { const s = document.querySelector('#seek'); s.value = 800; s.dispatchEvent(new Event('input')); s.dispatchEvent(new Event('change')); });
  await o.until(o.now, n => n.at >= 49, 'it should jump'); await tool(o, 'control', { action: 'skip' });
  const last = (await o.until(() => o.asked.filter(a => a.name === 'heard').map(a => a.song), l => l.at(-1).artist === 'Radiohead', 'it should be remembered')).at(-1); assert.ok(last.seconds < 10, `${last.seconds} seconds`);
}));

const like = (o, artist) => tool(o, 'similar_artists', { artist }).then(r => Object.fromEntries(r.similar.map(x => [x.artist, x.how.split(' ')[0]])));
const page1 = (o, name) => o.page.evaluate(async n => { await window.MUSIC.do('show_map', { view: 'mine' }); [...document.querySelectorAll('#cloud button')].find(b => b.getAttribute('aria-label')?.startsWith(n)).click(); const s = q => document.querySelector(q); return { why: s('#peekWhy').textContent, facts: Object.fromEntries([...document.querySelectorAll('#peekFacts div')].map(d => [...d.children].map(c => c.textContent))) }; }, name);
test('L2, L4: who is heard by the same people is a close match, and who isn’t only a loose one', () => on({ rust: { alike: { Poppy: [{ name: 'Cannons', mbid: 'id of Cannons', like: 0.9 }, { name: 'Blurred', mbid: 'somebody else', like: 0.8 }] } } }, async o => {
  await o.play('Poppy'); await o.hears('Poppy');
  const all = await o.until(() => like(o, 'Poppy'), l => l.Cannons === 'a', 'Cannons should be linked', 40000);
  const { similar } = await tool(o, 'similar_artists', { artist: 'Poppy' });
  assert.deepEqual(similar.filter(x => x.how.startsWith('a close match')).map(x => x.artist), ['Cannons'], JSON.stringify(all));
  assert.ok(o.asked.find(a => a.name === 'alike' && a.who.name === 'Poppy').who.album, 'an album tells who is meant');
  await o.until(() => page1(o, 'Cannons'), p => / A close match for Poppy\.$/.test(p.why) && p.facts['Closest to'].startsWith('Poppy'), 'the page should say why', 30000);
}));
test('L2: nobody loses their last link, and without internet it is asked again later', () => on({ rust: { alike: { Poppy: 'offline' } } }, async o => {
  await o.play('Poppy'); await o.until(async () => o.asked.filter(a => a.name === 'alike').length, n => n === 1, 'it should ask');
  await o.page.waitForTimeout(2500); assert.equal(o.asked.filter(a => a.name === 'alike').length, 1); assert.ok(Object.keys(await like(o, 'Poppy')).length);
}));
test('L2: one artist who can’t be looked up doesn’t hold up the others', () => on({ rust: { alike: { Poppy: 'notNow' } } }, async o => {
  await o.play('Poppy'); await o.until(async () => o.asked.filter(a => a.name === 'alike').map(a => a.who.name), l => l[0] === 'Poppy' && l.length > 2 && new Set(l).size === l.length, 'it should go on with the others');
}));
const listened = (...artists) => ({ plays: artists.reduce((n, o) => n + o[1], 0), artists: artists.map(([name, plays, lean]) => ({ names: [name], plays, lean })) });
test('L4: someone you play a lot, and who is only loosely linked, is there for that reason', () => on({ start: { taste: listened(['Maphra', 60, 0.9]) } }, async o => {
  await o.play('Poppy'); await o.hears('Poppy'); assert.equal((await like(o, 'Poppy')).Maphra, 'loosely');
  assert.match((await page1(o, 'Maphra')).why, / They're your number 1 artist\.$/);
}));
test('P4: rank and plays come from your own listening once there is enough of it', () => on({ start: { taste: listened(['Cannons', 45, 0.9], ['Poppy', 15, 0]) } }, async o => {
  const { facts } = await page1(o, 'Cannons'); assert.deepEqual([facts.Rank, facts.Streams, facts['Share of your year'], facts['Featured in']], ['#1 artist', '45', '75.0%', undefined]);
  await o.page.click('#peekClose'); const none = await page1(o, 'Future Palace'); assert.deepEqual(Object.keys(none.facts), ['Closest to']); assert.match(none.why, /They’re one of your artists\.$/);
}));
test('P4: until then the first artists have a rank, and no plays', () => on({ start: { taste: listened(['Cannons', 49, 0]) } }, async o => {
  const { facts } = await page1(o, 'Future Palace'); assert.equal(facts.Rank, '#2 artist'); assert.deepEqual(['Streams', 'Share of your year', 'Featured in'].filter(k => k in facts), []);
}));
test('L3: a song that breaks off, or that you go back from, isn’t skipped', () => on({ rust: { seconds: 60 } }, async o => {
  const last = () => o.asked.filter(a => a.name === 'heard').at(-1)?.song;
  await o.play('Poppy'); await o.hears('Poppy'); await o.play('Spiritbox'); await o.hears('Spiritbox'); assert.equal(last().skipped, true);
  await tool(o, 'control', { action: 'back' }); await o.until(async () => last(), s => s.artist === 'Spiritbox', 'it should be remembered'); assert.equal(last().skipped, false);
  await o.hears('Poppy'); o.rust.dead = true;
  await o.page.evaluate(() => { const s = document.querySelector('#seek'); s.value = 900; s.dispatchEvent(new Event('input')); s.dispatchEvent(new Event('change')); });
  await o.until(async () => last(), s => s.artist === 'Poppy' && s.title && !s.skipped, 'a broken song should be remembered as one', 40000);
}));
test('L3: what you just heard changes Up next at once', () => on({}, async o => {
  await o.play('Poppy'); await o.hears('Poppy'); const first = (await tool(o, 'whats_playing', {})).up_next;
  o.rust.taste = listened(...first.slice(0, 2).map((name, i) => [name, 3, i ? 1 : -1])); await o.play('Poppy'); await o.until(async () => (await tool(o, 'whats_playing', {})).up_next[0], a => a !== first[0], 'whoever is skipped should no longer come first');
}));
test('L3: whoever you skip comes less, and whoever you play to the end more', async () => {
  let first, second; const start = lean => ({ start: { taste: listened(...lean) } }), next = async o => { await o.play('Poppy'); await o.hears('Poppy'); return (await tool(o, 'whats_playing', {})).up_next; };
  await on({}, async o => { [first, second] = await next(o); });
  await on(start([[first, 3, -1], [second, 3, 1]]), async o => assert.notEqual((await next(o))[0], first));
});

test('X13: when the disk is full it is said once, and tried again until it works', () => on({ rust: { keep: 'notSaved' } }, async o => {
  await o.page.clock.install(); await o.play('Poppy'); const keeps = () => o.asked.filter(a => a.name === 'keep').length;
  await o.page.clock.runFor(400); await o.saying(/^Changes can’t be saved on your computer right now\.$/);
  const before = keeps(); o.rust.keep = null; await o.page.clock.runFor(21000); await o.until(async () => keeps(), n => n > before, 'it should try again');
  const after = keeps(); await o.page.clock.runFor(60000); assert.ok(keeps() <= after + 1, 'once it worked, it stops');
}));

/* ---------- Step 5: downloads ---------- */

const downloads = async o => (await tool(o, 'download', { action: 'show' })).downloads;
const chips = o => o.page.evaluate(() => [...document.querySelectorAll('#downloadList li')].map(li => li.textContent));
const text = (o, q) => o.page.evaluate(q => document.querySelector(q).textContent, q);

test('X10: an album is downloaded with one press, the button says how far it is, and the list plays it', () => on({}, async o => {
  assert.equal(await o.page.isVisible('#downloadsOpen'), false, 'without downloads the top looks as in the design');
  await albumsBy(o, 'Spiritbox', 'Eternal Blue'); assert.equal(await text(o, '#albumGet'), 'Download'); await o.page.click('#albumGet'); await o.saying(/^Downloading “Eternal Blue”\.$/);
  assert.deepEqual(o.asked.find(a => a.name === 'download').songs[1], { sought: { artist: 'Spiritbox', title: 'Hurt You', album: 'Eternal Blue', seconds: 230 }, track: null });
  await o.until(() => text(o, '#albumGet'), t => t === '1 of 3', 'the button should count'); await o.until(() => text(o, '#albumGet'), t => t === 'Downloaded', 'all should be here');
  await o.page.click('#downloadsOpen'); assert.deepEqual(await chips(o), ['Eternal BlueSpiritbox']); assert.match(await text(o, '#downloadsTitle'), /3 songs, 12 MB$/);
  assert.equal(await o.page.isVisible('#albums'), false, 'one panel at a time');
  await o.page.click('#downloadList button'); await o.until(o.now, n => n.title === 'Sun Killer' && n.at > 0, 'the album should play');
  await tool(o, 'control', { action: 'skip' }); await o.until(o.now, n => n.title === 'Hurt You', 'its second song');
  await o.page.click('#downloadList .out'); await o.saying(/^“Eternal Blue” is no longer on this computer\.$/); assert.equal(await o.page.isVisible('#downloads'), false); assert.equal(await o.page.isVisible('#downloadsOpen'), false);
  assert.equal(o.asked.find(a => a.name === 'remove_downloads').songs.length, 3);
}));

test('X10: the song that plays is downloaded from the large player, as the recording that plays', () => on({}, async o => {
  await o.play('Spiritbox'); await o.hears('Spiritbox'); await o.page.evaluate(() => document.querySelector('#enlarge').click()); await o.page.click('#bigGet');
  await o.until(() => text(o, '#bigGet'), t => t === 'Downloaded', 'it should be here'); const [{ sought, track }] = o.asked.find(a => a.name === 'download').songs;
  assert.deepEqual([sought.title, sought.album, track.videoId], ['One by Spiritbox', 'Album of Spiritbox', 'Spiritbox-1']);
  await o.page.click('#bigGet'); await o.saying(/already on this computer/); assert.equal(o.asked.filter(a => a.name === 'download').length, 1);
}));

test('X10: a download that fails says why, and a press tries it again', () => on({ rust: { stored: { 'One by Poppy': 'unavailable' } } }, async o => {
  await tool(o, 'download', { artist: 'Poppy', song: 'One by Poppy' }); await downloads(o); await o.until(() => chips(o), l => l.join() === 'One by Poppynot offered here', 'the list should say why');
  o.rust.stored = {}; await o.page.click('#downloadList button'); await o.until(() => chips(o), l => l.join() === 'One by PoppyPoppy', 'it should be here now');
}));

test('X4: without internet the downloaded songs in the queue play, and the others wait in their order', () => on({}, async o => {
  await o.play('Spiritbox'); await o.hears('Spiritbox');
  for (const artist of ['Radiohead', 'Poppy', 'Björk']) await tool(o, 'queue', { action: 'add', artist }); await o.until(() => inQueue(o), q => q.length === 3 && q.every(([t]) => /^One by/.test(t)), 'the titles should be known');
  await tool(o, 'download', { artist: 'Poppy', song: 'One by Poppy' }); await o.until(() => tool(o, 'download', { action: 'show' }), d => d.downloads[0].state === 'here', 'Poppy should be here');
  o.rust.offline = true; await tool(o, 'control', { action: 'skip' }); await o.hears('Poppy'); await o.saying(/No internet, so I play what is on this computer/);
  assert.deepEqual((await inQueue(o)).map(([t]) => t), ['One by Radiohead', 'One by Björk']);
  /* nothing else is here: it waits, and goes on when the internet is back */
  await tool(o, 'control', { action: 'skip' }); await o.saying(/The music goes on when it’s back/); o.rust.offline = false; await o.hears('Radiohead', 15000);
  assert.deepEqual((await inQueue(o)).map(([t]) => t), ['One by Björk']);
}));

test('X7: “Wrong song” is in the large player', () => on({}, async o => {
  await o.play('Spiritbox'); await o.hears('Spiritbox'); await o.page.evaluate(() => document.querySelector('#enlarge').click()); await o.page.click('#bigWrong'); await o.until(async () => o.asked.some(a => a.name === 'correct'), Boolean, 'another recording should be asked for');
}));

test('X7, X10: a downloaded song that is corrected counts as on its way again', () => on({}, async o => {
  await o.play('Spiritbox'); await o.hears('Spiritbox'); await o.page.evaluate(() => document.querySelector('#enlarge').click()); await o.page.click('#bigGet');
  await o.until(() => text(o, '#bigGet'), t => t === 'Downloaded', 'it should be here'); const was = o.asked.filter(a => a.name === 'downloads').length;
  await o.page.click('#bigWrong'); await o.until(async () => o.asked.filter(a => a.name === 'downloads').length, n => n > was, 'it should look how far the new recording is');
}));

test('X10: songs in another alphabet are told apart', () => {
  const songs = ['夜に駆ける', '群青'].map((title, i) => ({ title, disc: 1, number: i + 1, seconds: 200 }));
  return on({ rust: { album: { 'Eternal Blue': { songs } } } }, async o => {
    await tool(o, 'download', { artist: 'Spiritbox', album: 'Eternal Blue', song: '夜に駆ける' }); await tool(o, 'download', { artist: 'Spiritbox', album: 'Eternal Blue', song: '群青' });
    assert.deepEqual((await downloads(o)).map(s => s.title), ['夜に駆ける', '群青']);
    assert.deepEqual((await tool(o, 'download', { action: 'remove', song: '群青' })).downloads.map(s => s.title), ['夜に駆ける']);
  });
});

test('X4: an artist first looked up without internet is looked up again', () => on({ rust: { songs: { Spiritbox: { sure: true, part: true, songs: [{ videoId: 'here-1', title: 'Blessed Be', artist: 'Spiritbox', album: null, seconds: 60 }] } } } }, async o => {
  await o.play('Spiritbox'); await o.until(o.now, n => n.title === 'Blessed Be', 'the song that is here should play'); delete o.rust.songs.Spiritbox;
  const again = async () => { await tool(o, 'control', { action: 'skip' }); await o.until(o.now, n => n.by !== 'Spiritbox' && n.at > 0, 'somebody else should play'); await o.play('Spiritbox'); return o.until(o.now, n => n.by === 'Spiritbox' && n.at > 0, 'Spiritbox should play'); };
  /* the song chosen from the short list still plays, and the next is from the whole one */
  await again(); assert.match((await again()).title, /by Spiritbox$/);
}));

for (const phone of [false, true]) test(`${phone ? 'phone' : 'computer'}: Artists shows your own artists, and Whole sky goes back`, () => on({ phone }, async o => {
  const p = o.page, sky = () => p.evaluate(() => document.querySelector('#cloud').classList.contains('sky')), press = async id => { if (phone && !await p.isVisible(id)) await p.click('#menuOpen'); await p.click(id); }, word = () => p.textContent('#view');
  assert.equal(await word(), 'Artists'); assert.equal(await sky(), true);
  await press('#view'); await o.until(sky, s => !s, 'your own artists should show'); assert.equal(await word(), 'Whole sky');
  await press('#view'); await o.until(sky, s => s, 'the whole sky should show'); assert.equal(await word(), 'Artists');
}));

/* ---------- Step 6: agents ---------- */

/* what each button does, as a tool with what it is asked. In words: why no tool does it */
const ALONE = 'is for you alone: an agent doesn’t decide who comes in, or see keys';
const DOES = {
  view: ['show_map', { view: 'mine' }],
  clustersOpen: ['open_and_close', { what: 'clusters' }], effectsOpen: ['open_and_close', { what: 'effects' }], downloadsOpen: ['download', { action: 'show' }], theme: ['set_look', { dark: true }],
  toggle: ['control', { action: 'pause' }], enlarge: ['open_and_close', { what: 'large_player' }], star: ['play_cluster', { action: 'add', cluster: 'Favorites' }], seek: ['seek', { seconds: 3 }], fold: ['open_and_close', { what: 'player', open: false }], wave: ['open_and_close', { what: 'player' }],
  popClose: ['open_and_close', { what: 'artist_card', open: false }], pick: ['play_artist', { artist: 'Poppy' }], pickNext: ['play_artist', { artist: 'Poppy', when: 'next' }], routeTo: ['show_route', { to: 'Poppy' }], keep: ['your_artists', { add: ['Poppy'] }], toCluster: ['play_cluster', { action: 'add' }],
  playRoute: ['show_route', { to: 'Poppy', play: true }], routeClose: ['open_and_close', { what: 'route', open: false }], albumBack: ['albums', { artist: 'Poppy' }], albumsClose: ['open_and_close', { what: 'albums', open: false }], albumPlay: ['queue', { action: 'play', artist: 'Poppy', album: 'I Disagree' }],
  albumNext: ['queue', { action: 'play_next' }], albumQueue: ['queue', { action: 'add' }], albumInto: ['play_cluster', { action: 'add' }], albumGet: ['download', { action: 'get' }], alike: ['set_effects', { how_alike: 40 }], gravity: ['set_effects', { gravity: true }], tunnels: ['set_effects', { wormholes: true }],
  uncharted: ['set_effects', { uncharted: true }], effectsClose: ['open_and_close', { what: 'effects', open: false }], downloadsClose: ['open_and_close', { what: 'downloads', open: false }], genreBack: ['show_genre', { genre: 'Metal' }], genresClose: ['open_and_close', { what: 'genres', open: false }],
  zoomIn: ['look_around', { zoom: 'in' }], zoomOut: ['look_around', { zoom: 'out' }], drag: ['look_around', { move: 'left' }], zoomAll: ['show_map', { view: 'everyone' }], clusterBack: ['open_and_close', { what: 'clusters' }], clusterName: ['rename_cluster', { name: 'x' }],
  clusterPlay: ['play_cluster', { action: 'play' }], clusterAdd: ['play_cluster', { action: 'add' }], clusterOnly: ['play_cluster', { action: 'show', view: 'alone' }], clusterQueue: ['queue', { action: 'add', cluster: 'x' }], clusterStop: ['play_cluster', { action: 'stop' }], clusterDelete: ['play_cluster', { action: 'delete' }],
  clusterNext: ['play_artist', { artist: 'Poppy', when: 'next' }], clusterDrop: ['play_cluster', { action: 'remove' }], clustersClose: ['open_and_close', { what: 'clusters', open: false }], clusterNew: ['play_cluster', { action: 'make', around: 'Poppy' }], clusterFresh: ['play_cluster', { action: 'make' }],
  nextOpen: ['queue', { action: 'show' }], back: ['control', { action: 'back' }], skip: ['control', { action: 'skip' }], backdrop: ['open_and_close', { what: 'large_player', galaxy_behind: true }], largeClose: ['open_and_close', { what: 'large_player', open: false }], bigSeek: ['seek', { by: 10 }],
  bigBack: ['control', { action: 'back' }], bigToggle: ['control', { action: 'resume' }], bigSkip: ['control', { action: 'skip' }], bigStar: ['play_cluster', { action: 'add', cluster: 'Favorites' }], bigLess: ['steer', { less: ['Poppy'] }], bigMore: ['steer', { more: ['Poppy'] }], bigKeep: ['your_artists', { remove: ['Poppy'] }],
  bigInto: ['play_cluster', { action: 'add' }], bigGet: ['download', { action: 'get' }], bigWrong: ['correct_song', {}], queueClear: ['queue', { action: 'clear' }], peekClose: ['open_and_close', { what: 'artist_page', open: false }], less: ['steer', { less: ['Poppy'] }], more: ['steer', { more: ['Poppy'] }], peekKeep: ['your_artists', { remove: ['Poppy'] }],
  claudeSwitch: 'is for you alone: an agent doesn’t decide who gets what you type', claudeCopy: 'is for you alone, to sign in', thoughtsClose: 'goes by itself, and is for you to close', thoughtsSwitch: ALONE, claudeSetUp: ALONE, claudeSignIn: ALONE, claudeCodeIs: ALONE, claudeFinish: ALONE, settingsOpen: ALONE, settingsClose: ALONE, doorSwitch: ALONE, doorAtCopy: ALONE, doorName: ALONE, doorMake: ALONE, doorKeyCopy: ALONE, serverAt: ALONE, serverKey: ALONE, serverSave: ALONE, serverDrop: ALONE, speechAt: ALONE, speechSave: ALONE, speechDrop: ALONE, volume: ['set_volume', { percent: 5 }],
  menuOpen: 'only holds other buttons', clusterMore: 'only holds other buttons', words: 'is how a person asks, MUSIC.ask for an agent', send: 'is how a person asks, MUSIC.ask for an agent', mic: 'is how a person asks, MUSIC.ask for an agent'
};
test('T1: whatever a button does, an agent can do', () => on({}, async o => {
  const { buttons, tools } = await o.page.evaluate(() => ({ buttons: [...document.querySelectorAll('button, input, select, textarea')].map(b => b.id).filter(Boolean), tools: MUSIC.tools.map(t => ({ name: t.name, description: t.description, input: t.inputSchema })) }));
  assert.ok(buttons.length > 60); assert.deepEqual(buttons.filter(b => !DOES[b]), [], 'these need a tool, or a reason why not'); assert.deepEqual(Object.keys(DOES).filter(b => !buttons.includes(b)), []);
  for (const [button, does] of Object.entries(DOES)) if (typeof does !== 'string') {
    const t = tools.find(t => t.name === does[0]); assert.ok(t, `${button}: no tool ${does[0]}`);
    for (const [k, v] of Object.entries(does[1])) { const p = t.input.properties[k]; assert.ok(p, `${button}: ${t.name} knows no ${k}`); if (p.enum) assert.ok(p.enum.includes(v), `${button}: ${t.name} knows no ${v}`); }
  }
  for (const t of tools) { assert.match(t.name, /^[a-z_]+$/); assert.ok(t.description.length > 5 && t.input.type === 'object', t.name); }
}));

const no = async (o, name, input, why) => { const e = await tool(o, name, input).then(() => null, e => e); assert.ok(e, `${name} should refuse`); assert.match(e.message, why); };

test('T2: an agent sees what plays, what is next and what is open', () => on({}, async o => {
  let s = await tool(o, 'whats_on_screen'); assert.deepEqual([s.open, s.picked, s.dark, s.volume], [[], null, false, 100]);
  await o.play('Spiritbox'); await o.hears('Spiritbox'); await tool(o, 'queue', { action: 'add', artist: 'Radiohead' });
  const w = await tool(o, 'whats_playing'); assert.equal(w.length, 60); assert.ok(w.seconds < 10); assert.equal(w.why, 'You asked for them.');
  assert.deepEqual([w.in_order[0].position, w.in_order[0].artist, w.in_order[0].from], [1, 'Radiohead', 'the queue']); assert.equal(w.in_order[1].from, 'the app'); assert.match(w.in_order[1].why, /\.$/);
  await tool(o, 'open_and_close', { what: 'large_player', galaxy_behind: true }); s = await tool(o, 'whats_on_screen'); assert.deepEqual([s.open.includes('large_player'), s.galaxy_behind_large_player], [true, true]); assert.ok(await o.page.isVisible('#bigToggle'));
  await tool(o, 'open_and_close', { what: 'large_player', open: false }); await o.page.waitForTimeout(100);
  await tool(o, 'open_and_close', { what: 'artist_page', artist: 'Poppy' }); s = await tool(o, 'whats_on_screen'); assert.equal(s.artist_page, 'Poppy'); await tool(o, 'open_and_close', { what: 'artist_page', open: false });
  await tool(o, 'albums', { artist: 'Spiritbox', album: 'Eternal Blue' }); s = await tool(o, 'whats_on_screen'); assert.deepEqual(s.albums, { artist: 'Spiritbox', album: 'Eternal Blue' });
  assert.ok(!(await tool(o, 'open_and_close', { what: 'albums', open: false })).open.includes('albums')); assert.equal(await o.page.isVisible('#albums'), false);
}));

test('T2: an agent can go through the song, choose from Up next and set the volume', () => on({}, async o => {
  await no(o, 'seek', { seconds: 5 }, /Nothing is playing yet/);
  await o.play('Spiritbox'); await o.hears('Spiritbox'); await tool(o, 'seek', { seconds: 40 }); let n = await o.now(); assert.ok(n.at >= 40 && n.at < 44, JSON.stringify(n));
  await tool(o, 'seek', { by: -20 }); n = await o.now(); assert.ok(n.at >= 20 && n.at < 26, JSON.stringify(n)); await tool(o, 'seek', { by: 900 }); assert.equal((await o.now()).by, 'Spiritbox');
  const third = (await tool(o, 'whats_playing')).in_order[2]; await tool(o, 'jump_to', { position: 3, to: 1 }); assert.deepEqual([(await tool(o, 'whats_playing')).in_order[0].artist, (await tool(o, 'whats_playing')).in_order[0].from], [third.artist, 'the queue']);
  const second = (await tool(o, 'whats_playing')).in_order[1]; await tool(o, 'jump_to', { position: 2 }); await o.hears(second.artist);
  await no(o, 'jump_to', { position: 99 }, /Up next has/);
  assert.equal((await tool(o, 'set_volume', { percent: 30 })).percent, 30); assert.equal((await tool(o, 'set_volume', { by: -50 })).percent, 0); await o.page.fill('#words', 'volume 60%'); await o.page.press('#words', 'Enter'); await o.saying(/^Volume 60 percent\.$/);
  await o.until(async () => (o.state.kept || {}).volume, v => v === 60, 'it should be kept');
}));

test('the volume is as you left it after a restart', () => on({ start: { kept: { volume: 25 } } }, async o => { assert.equal((await tool(o, 'whats_on_screen')).volume, 25); }));

test('T2: an agent can ask about anyone, and who is like them', () => on({}, async o => {
  const a = await tool(o, 'about_artist', { artist: 'Radiohead' }); assert.deepEqual([a.artist, a.kind, a.genre_known, a.playing], ['Radiohead', 'band', true, false]); assert.ok(a.albums.some(x => /OK Computer/.test(x.title)), JSON.stringify(a.albums)); assert.equal(a.songs[0], 'One by Radiohead');
  const l = await tool(o, 'similar_artists', { artist: 'Spiritbox' }); assert.ok(l.similar.length > 5 && l.similar.every(x => x.artist !== 'Spiritbox' && x.how)); await no(o, 'about_artist', { artist: 'Zzyzxq' }, /No well-known artist/);
  assert.deepEqual((await tool(o, 'whats_on_screen')).open, [], 'asking changes nothing on screen');
}));

test('T3: looking around moves the view, and what makes no sense is refused', () => on({}, async o => {
  const view = async () => (await o.page.screenshot({ clip: { x: 200, y: 220, width: 600, height: 250 } })).toString('base64'); await tool(o, 'show_map', { view: 'everyone' }); await o.page.waitForTimeout(1500);
  const seen = new Set([await view()]); for (const how of [{ turn: 'left', steps: 3 }, { zoom: 'in', steps: 2 }, { move: 'up' }]) { await tool(o, 'look_around', how); await o.page.waitForTimeout(900); seen.add(await view()); }
  assert.equal(seen.size, 4); await no(o, 'look_around', {}, /Say how/); await no(o, 'look_around', { turn: 'constructor' }, /Ways are/); await no(o, 'open_and_close', { what: 'constructor' }, /Parts are/); await no(o, 'open_and_close', { what: 'large_player' }, /Nothing is playing/);
  assert.equal((await tool(o, 'set_look', { dark: true })).dark, true); assert.equal((await tool(o, 'set_look', { dark: true })).dark, true); await o.until(async () => (o.state.kept || {}).look, l => l === 'dark', 'it should be kept');
}));

test('E1: other agents are only let in once they are switched on', () => on({}, async o => { await o.page.waitForTimeout(300); assert.ok(!o.asked.some(a => a.name === 'agents')); }));

test('an agent from outside gets the tools, and what they give or why not', () => on({ start: { agents: true } }, async o => {
  await o.until(async () => o.agents.tools, Boolean, 'the page should bring its tools'); const names = await o.page.evaluate(() => MUSIC.tools.map(t => t.name)); assert.deepEqual(o.agents.tools.map(t => t.name), names);
  assert.ok(o.agents.tools.every(t => t.description && t.inputSchema.type === 'object')); assert.deepEqual(o.agents.tools.find(t => t.name === 'whats_playing').annotations, { readOnlyHint: true });
  assert.equal((await o.callTool('play_artist', { artist: 'Radiohead' })).done.playing.artist, 'Radiohead'); await o.hears('Radiohead'); assert.ok(o.asked.some(a => a.name === 'agents' && a.ask.do === 'front'));
  assert.match((await o.callTool('jump_to', { position: 99 })).sorry, /Up next has/); assert.match((await o.callTool('play_artist', { artist: 7 })).sorry, /Check what was asked/);
  const both = await Promise.all([o.callTool('control', { action: 'pause' }), o.callTool('whats_playing')]); assert.equal(both[1].done.playing.paused, true, 'one after the other');
}));

test('E5: what you do wins over an agent at the same moment', () => on({ start: { agents: true } }, async o => {
  await o.play('Spiritbox'); await o.hears('Spiritbox');
  o.rust.wait = 1500; const theirs = o.callTool('queue', { action: 'play', artist: 'Radiohead', album: 'OK Computer' });
  await o.until(async () => o.asked.some(a => a.name === 'album'), Boolean, 'the album should be looked up'); await o.page.keyboard.press('Shift'); const got = await theirs;
  assert.match(got.sorry || '', /did something else meanwhile/, JSON.stringify(got).slice(0, 200)); assert.equal((await o.now()).by, 'Spiritbox');
}));

test('E5: a route or a second request doesn’t start over what you do either', () => on({ start: { agents: true } }, async o => {
  await o.play('Spiritbox'); await o.hears('Spiritbox'); o.rust.wait = 1200; const press = async () => { await o.until(async () => o.asked.filter(a => a.name === 'songs' || a.name === 'album').length, n => n > before, 'something should be looked up'); await o.page.keyboard.press('Shift'); };
  let before = o.asked.filter(a => a.name === 'songs' || a.name === 'album').length; const both = [o.callTool('queue', { action: 'play', artist: 'Radiohead', album: 'OK Computer' }), o.callTool('play_artist', { artist: 'Muse' })]; await press();
  for (const got of await Promise.all(both)) assert.match(got.sorry || '', /did something else meanwhile/, JSON.stringify(got).slice(0, 200));
  const route = o.callTool('show_route', { from: 'Radiohead', to: 'Björk', play: true }); await o.saying(/Looking for a way/); await o.page.keyboard.press('Shift'); assert.match((await route).sorry || '', /did something else meanwhile/); await o.page.waitForTimeout(300); assert.equal((await o.now()).by, 'Spiritbox');
}));

test('E1: what is still being looked up isn’t played once agents are shut out', () => on({ start: { agents: true } }, async o => {
  await o.play('Spiritbox'); await o.hears('Spiritbox'); o.rust.wait = 1200; o.callTool('queue', { action: 'play', artist: 'Radiohead', album: 'OK Computer' }); o.callTool('your_artists', { add: ['Muse'] });
  await o.until(async () => o.asked.some(a => a.name === 'album'), Boolean, 'the album should be looked up'); o.agents.on = false; await o.page.waitForTimeout(3500);
  assert.equal((await o.now()).by, 'Spiritbox'); assert.ok(!((o.state.kept || {}).artists || []).some(a => a.name === 'Muse'));
}));

test('of several open pages only the one that plays works for agents, and the next one once it is closed', () => on({}, async o => {
  const other = await o.page.context().newPage(); await other.goto(o.page.url()); await other.waitForFunction(() => window.MUSIC);
  /* let in on one page, the other knows it too */
  await o.page.click('#settingsOpen'); await o.page.click('#doorSwitch'); await o.until(async () => o.agents.tools, Boolean, 'a page should bring its tools'); assert.equal(await other.evaluate(() => document.querySelector('#doorSwitch').textContent), 'Shut them out');
  const askers = async () => { await o.page.waitForTimeout(1500); const from = o.asked.length; await o.page.waitForTimeout(2300); return new Set(o.asked.slice(from).filter(a => a.name === 'agents' && a.ask.do === 'work').map(a => a.ask.page)); };
  const first = await askers(); assert.equal(first.size, 1);
  await other.evaluate(() => MUSIC.do('play_artist', { artist: 'Radiohead' })); await o.until(async () => o.asked.some(a => a.name === 'agents' && a.ask.do === 'front'), Boolean, 'it should say that it plays'); const second = await askers(); assert.equal(second.size, 1); assert.notDeepEqual(second, first);
  assert.equal((await o.callTool('whats_playing')).done.playing.artist, 'Radiohead'); await other.close(); assert.deepEqual(await askers(), first);
}));

test('E1, E7: agents are let in, and get and lose their keys, in the settings', () => on({}, async o => {
  const p = o.page, says = () => p.textContent('#settingsSay'); await p.click('#settingsOpen'); await o.until(says, t => t === '', 'nothing to say yet'); assert.equal(await p.textContent('#doorSwitch'), 'Let them in'); assert.match(await p.textContent('#doorAt'), /\/mcp$/);
  await p.click('#doorSwitch'); await o.until(async () => o.agents.on && o.agents.tools, Boolean, 'the page should bring its tools'); await o.until(() => p.textContent('#doorSwitch'), t => t === 'Shut them out', 'the button should shut them out next');
  await p.fill('#doorName', 'Claude Code'); await p.click('#doorMake'); await p.waitForSelector('#doorShown', { state: 'visible' }); assert.equal(await p.textContent('#doorKey'), 'mg_a-made-up-key'); assert.match(await p.textContent('#doorKeys'), /Claude Code28 December 2026Remove/);
  await p.click('#settingsClose'); await o.until(() => p.textContent('#doorKey'), t => t === '', 'only once'); await p.click('#settingsOpen'); await p.waitForSelector('#doorKeys button'); assert.equal(await p.isVisible('#doorShown'), false);
  await p.click('#doorKeys button'); await o.until(says, t => /The key of Claude Code no longer works/.test(t), 'it should say so'); assert.deepEqual(o.agents.keys, []);
  await p.click('#doorSwitch'); await o.until(says, t => /No agent can use the app now/.test(t), 'it should say so'); assert.equal(o.agents.on, false);
  o.rust.agents = 'notSaved'; await p.click('#doorMake'); await o.until(says, t => /can’t be saved/.test(t), 'it should say why');
}));

test('E7: a new key stays in sight when another is removed, and a taken address is told', () => on({}, async o => {
  const p = o.page; o.agents.keys.push('Old'); await p.click('#settingsOpen'); await p.waitForSelector('#doorKeys button'); await p.fill('#doorName', 'New'); await p.click('#doorMake'); await p.waitForSelector('#doorShown', { state: 'visible' });
  await p.click('#doorKeys li:first-child button'); await o.until(() => p.textContent('#settingsSay'), t => /The key of Old/.test(t), 'it should say so'); assert.ok(await p.isVisible('#doorShown')); await p.click('#doorKeys button'); await p.waitForSelector('#doorShown', { state: 'hidden' });
  assert.equal(await p.isVisible('#doorTaken'), false); o.rust.taken = true; await p.click('#doorSwitch'); await p.waitForSelector('#doorTaken', { state: 'visible' });
}));

test('E1: the button for agents does what it says, also after it failed', () => on({ start: { agents: true } }, async o => {
  const p = o.page; await p.click('#settingsOpen'); o.rust.agents = 'gone'; await p.click('#doorSwitch'); await o.until(() => p.textContent('#settingsSay'), t => /doesn’t answer/.test(t), 'it should say why'); o.rust.agents = null;
  assert.equal(await p.textContent('#doorSwitch'), 'Shut them out'); await p.click('#doorSwitch'); await o.until(async () => o.agents.on, on => on === false, 'they should be shut out');
}));

test('X9: your server is set, changed and removed, and its key isn’t shown', () => on({}, async o => {
  const p = o.page, says = () => p.textContent('#settingsSay'), kept = () => (o.state.kept || {}).server; await p.click('#settingsOpen');
  await p.fill('#serverAt', ' http://10.0.0.2:7411 '); await p.fill('#serverKey', 'secret'); await p.click('#serverSave'); await o.until(says, t => /^Saved/.test(t), 'it should say so'); assert.deepEqual(kept(), { address: 'http://10.0.0.2:7411', key: 'secret' });
  assert.equal(await p.inputValue('#serverKey'), ''); assert.equal(await p.evaluate(() => CORE.kept.server.key), '');
  o.rust.keep = 'notAnAddress'; await p.fill('#serverAt', 'nonsense'); await p.click('#serverSave'); await o.until(says, t => /whole address, starting with http/.test(t), 'it should say why'); assert.equal(await p.evaluate(() => CORE.kept.server.address), 'http://10.0.0.2:7411');
  o.rust.keep = null; await p.click('#serverDrop'); await o.until(says, t => /^Removed/.test(t), 'it should say so'); assert.equal(kept(), null); assert.equal(await p.isVisible('#serverDrop'), false);
}));

test('X8, X9: the volume and an earlier day are in the settings', () => on({ rust: { days: ['before-1798454400', '2026-12-27'] } }, async o => {
  const p = o.page; await p.click('#settingsOpen'); await p.waitForSelector('#days button'); assert.match(await p.textContent('#days'), /Undo going back28 December at \d\d:\d\dGo backSunday 27 DecemberGo back/);
  await p.fill('#volume', '40'); await o.until(async () => (o.state.kept || {}).volume, v => v === 40, 'it should be kept'); assert.equal((await tool(o, 'whats_on_screen')).volume, 40);
  await p.click('#days li:last-child button'); await o.until(async () => o.rust.went, d => d === '2026-12-27', 'it should go back to that day');
  /* until the app starts again, nothing may be kept over what came back */
  o.state.kept = null; await p.evaluate(() => { CORE.keep({ look: 'dark' }); }); await p.waitForTimeout(200); assert.equal(o.state.kept, null);
}));

test('F8: changes right after each other are kept in their order', () => on({ rust: { keepWait: 500 } }, async o => {
  await tool(o, 'your_artists', { remove: ['Poppy', 'Maphra', 'Cannons'] });
  await o.until(async () => o.asked.filter(a => a.name === 'keep').length, n => n === 3, 'three changes'); await o.page.waitForTimeout(800);
  assert.ok(!o.state.kept.artists.some(a => ['Poppy', 'Maphra', 'Cannons'].includes(a.name)), 'an older list came last');
}));

/* ---------- Clusters and Favorites: the checks in docs/feature-8.md ---------- */

const evening = { name: 'Evening', tone: 1, list: [{ name: 'Poppy', album: '' }, { name: 'Spiritbox', album: '', songs: ['Holy Roller'], from: { 'Holy Roller': { album: 'Eternal Blue', seconds: 173 } } }] };
const withClusters = (...clusters) => ({ start: { kept: { clusters } } });
const playing1 = o => tool(o, 'whats_playing', {});
const looked = o => o.asked.filter(a => a.name === 'matching').map(a => a.sought);
test('R1: a cluster plays its artists’ real songs, and of a chosen song the recording that was meant', () => on({ ...withClusters(evening), rust: { seconds: 3 } }, async o => {
  await o.page.click('#clustersOpen'); await o.page.click('#clusterList button:has-text("Evening")'); await o.page.click('#clusterPlay');
  await o.hears('Poppy'); assert.equal((await o.now()).title, 'One by Poppy');
  await o.until(o.now, n => n.by === 'Spiritbox' && n.at >= 1, 'Spiritbox comes next'); assert.equal((await o.now()).title, 'Holy Roller');
  assert.deepEqual(looked(o)[0], { artist: 'Spiritbox', title: 'Holy Roller', album: 'Eternal Blue', seconds: 173 });
  await o.until(o.now, n => n.by === 'Poppy' && n.at >= 1, 'then Poppy again'); assert.equal((await o.now()).title, 'Two by Poppy'); assert.equal((await playing1(o)).playing_cluster, 'Evening');
}));
test('R1: the next song of a cluster is looked up while one plays', () => on(withClusters(evening), async o => {
  await tool(o, 'play_cluster', { action: 'play', cluster: 'Evening' }); await o.hears('Poppy'); await o.until(async () => o.found(), l => l.includes('matching-Holy Roller'), 'it should be looked up ahead');
}));
test('R2: a whole album goes in with its real songs, which are looked up first', () => on({ ...withClusters(evening), rust: { album: { 'Eternal Blue': { mbid: null, songs: [{ title: 'Sun Killer', seconds: 198 }, { title: 'Hurt You', seconds: 180 }] } } } }, async o => {
  await tool(o, 'play_cluster', { action: 'add', cluster: 'Evening', albums: [{ title: 'Eternal Blue', artist: 'Spiritbox' }] });
  const { list } = (await o.until(() => o.state.kept, k => k && k.clusters && k.clusters[0].list[1].albums, 'it should be kept')).clusters[0];
  assert.deepEqual(list[1].albums, [{ title: 'Eternal Blue', songs: ['Sun Killer', 'Hurt You'], seconds: [198, 180] }]);
}));
test('R2: in the picker an album’s songs are looked up when it is pressed, and nothing changes when they can’t be', () => on({ ...withClusters(evening), rust: { album: { 'I Disagree': 'offline' } } }, async o => {
  await tool(o, 'play_cluster', { action: 'show', cluster: 'Evening' }); await o.page.click('.star .face[aria-label^="Poppy"]');
  await o.page.locator('#clusterTracks button:has-text("Two by Poppy")').waitFor(); const disc = o.page.locator('#clusterTracks button', { hasText: /^I Disagree$/ }).first();
  await disc.click(); await o.saying(/No internet/); assert.equal(await disc.getAttribute('aria-pressed'), 'false');
  o.rust.album['I Disagree'] = { mbid: null, songs: [{ title: 'Concrete', seconds: 198 }] }; await disc.click(); await o.until(() => o.page.textContent('#clusterCount'), t => /1 album/.test(t), 'the album should be in it');
}));
test('R3: a title an agent gives goes in as it is really called, and one that nobody knows doesn’t', () => on({ ...withClusters(evening), rust: { matching: { 'holy roler': { track: { videoId: 'x', title: 'Holy Roller', artist: 'Spiritbox', album: 'Eternal Blue', seconds: 173 } }, Nonsense: 'nobody' } } }, async o => {
  const add = title => tool(o, 'play_cluster', { action: 'add', cluster: 'Evening', songs: [{ title, artist: 'Bad Omens' }] });
  await assert.rejects(add('Nonsense'), /can’t find a song called “Nonsense” by Bad Omens/);
  assert.deepEqual((await add('holy roler')).artists[2].songs, ['Holy Roller']);
}));
test('R4: the star puts the song in Favorites, with which recording it is, and takes it out again', () => on({}, async o => {
  await o.play('Poppy'); await o.hears('Poppy'); await o.page.evaluate(() => document.querySelector('#star').click());
  const fav = k => k && k.clusters && k.clusters.find(c => c.fav); const kept = await o.until(() => fav(o.state.kept), c => c && c.list.length === 1, 'it should be kept');
  assert.deepEqual([kept.list[0].songs, kept.list[0].from], [['One by Poppy'], { 'One by Poppy': { album: 'Album of Poppy', seconds: 234 } }]);
  assert.equal(await o.page.getAttribute('#star', 'aria-pressed'), 'true'); await o.page.evaluate(() => document.querySelector('#star').click()); await o.until(() => fav(o.state.kept), c => c.list.length === 0, 'it should be out again');
}));
test('R5: clusters are back after a restart, also one that waits in the queue', () => on(withClusters(evening), async o => {
  await tool(o, 'queue', { action: 'add', cluster: 'Evening' }); const kept = await o.until(() => o.state.kept, k => k && k.queue && k.queue.list.length, 'the queue should be kept');
  assert.deepEqual([kept.queue.list[0].kind, kept.queue.list[0].togo, kept.queue.list[0].list], ['cluster', 8, null], 'once is enough');
  await on({ start: { kept } }, async p => { await p.until(() => playing1(p), s => s.queue.length === 1 && s.queue[0].kind === 'cluster' && s.queue[0].songs_left === 8, 'it should wait again'); await p.page.evaluate(() => document.querySelector('#toggle').click()); await p.until(p.now, n => n.at >= 1 && ['Poppy', 'Spiritbox'].includes(n.by), 'and play'); });
}));
test('X11: an agent can’t delete a cluster by itself: you say yes or no in the app', () => on({ start: { agents: true, kept: { clusters: [evening] } } }, async o => {
  const names = async () => (await playing1(o)).clusters, ask = () => o.callTool('play_cluster', { action: 'delete', cluster: 'Evening' });
  assert.match((await ask()).done.asked, /say yes in the app/); assert.ok((await names()).includes('Evening'));
  await o.page.click('#clusterInto button:has-text("Keep it")'); assert.ok((await names()).includes('Evening'));
  await ask(); await o.page.click('#clusterInto button:has-text("Delete it")'); await o.until(names, l => !l.includes('Evening'), 'it should be gone');
}));
test('A2: a cluster can be given another name, also while it plays', () => on(withClusters(evening), async o => {
  await tool(o, 'play_cluster', { action: 'play', cluster: 'Evening' }); await tool(o, 'rename_cluster', { cluster: 'Evening', name: 'Late night' });
  const s = await playing1(o); assert.ok(s.clusters.includes('Late night') && !s.clusters.includes('Evening')); assert.equal(s.playing_cluster, 'Late night'); assert.equal(await o.page.inputValue('#clusterName'), 'Late night');
}));
for (const phone of [false, true]) test(`${phone ? 'phone' : 'computer'}: the buttons make, open, fill and close a cluster (C1 to C3)`, () => on({ phone }, async o => {
  if (phone) await o.page.click('#menuOpen'); await o.page.click('#clustersOpen'); await o.page.click('#clusterFresh'); await o.page.locator('#clusterEmpty').waitFor();
  await o.page.fill('#words', 'Poppy'); await o.page.press('#words', 'Enter'); await o.until(() => o.page.textContent('#clusterCount'), t => t === '1 artist', 'Poppy should be in it');
  await o.page.click('#clusterBack'); assert.equal(await o.page.locator('#clusterList button').count(), 2); await o.page.click('#clustersClose'); assert.equal(await o.page.isVisible('#clusters'), false);
}));
test('clusters and Favorites are understood when typed', () => on(withClusters(evening), async o => {
  const type = t => o.page.evaluate(t => window.MUSIC.ask(t), t);
  await type('play cluster evening'); await o.hears('Poppy'); await type('add this song to my favorites'); await o.until(() => o.page.getAttribute('#star', 'aria-pressed'), v => v === 'true', 'it should have its star');
  await type('delete cluster evening'); await o.until(async () => (await playing1(o)).clusters, l => !l.includes('Evening'), 'you asked for it yourself, so it is gone');
}));
const picker = async (o, name) => { await tool(o, 'play_cluster', { action: 'show', cluster: 'Evening' }); await o.page.click(`.star .face[aria-label^="${name}"]`); await o.page.locator('#clusterTracks button:has-text("Two by")').first().waitFor(); };
const theirs = (o, i) => (((o.state.kept || {}).clusters || [])[0] || { list: [] }).list[i] || {};
test('R2: songs pressed while an album’s songs are looked up stay chosen, and pressed twice it still goes in', () => on({ ...withClusters(evening), rust: { album: { 'I Disagree': { mbid: null, songs: [{ title: 'Concrete', seconds: 198 }] } } } }, async o => {
  await picker(o, 'Poppy'); o.rust.wait = 1500; const album = o.page.locator('#clusterTracks button', { hasText: /^I Disagree$/ }).first();
  await album.click(); await album.click(); await o.page.locator('#clusterTracks button:has-text("Two by Poppy")').click();
  const got = await o.until(async () => theirs(o, 0), x => x.albums && x.songs, 'both should be in it'); assert.deepEqual([got.songs, got.albums[0].title], [['Two by Poppy'], 'I Disagree']);
}));
test('R1: titles in another alphabet are told apart', () => on(withClusters({ ...evening, list: [{ name: 'Poppy', album: '', songs: ['夜に駆ける', '群青'] }, { name: 'Spiritbox', album: '' }] }), async o => {
  await picker(o, 'Poppy'); for (const t of ['夜に駆ける', '群青']) assert.equal(await o.page.locator(`#clusterTracks button:has-text("${t}")`).getAttribute('aria-pressed'), 'true');
}));
test('R1: a song picked by a cluster that waits in the queue is looked for as that cluster means it', () => on(withClusters({ ...evening, list: [evening.list[1], { name: 'Poppy', album: '' }] }), async o => {
  await tool(o, 'queue', { action: 'add', cluster: 'Evening' }); await o.page.waitForTimeout(700);
  await tool(o, 'play_artist', { artist: 'Spiritbox' }); await o.hears('Spiritbox'); assert.equal((await o.now()).title, 'Holy Roller'); assert.equal(looked(o)[0].album, 'Eternal Blue');
}));
test('X11: the question of an agent waits until nothing else is open, and can’t be pressed at once', () => on({ start: { agents: true, kept: { clusters: [evening] } } }, async o => {
  const title = () => o.page.textContent('#clusterIntoTitle'); await o.page.click('#settingsOpen'); await o.callTool('play_cluster', { action: 'delete', cluster: 'Evening' }); assert.equal(await o.page.isVisible('#clusterInto'), false);
  await o.page.click('#settingsClose'); await o.page.locator('#clusterInto').waitFor(); assert.match(await title(), /wants to delete/); assert.equal(await o.page.locator('#clusterInto button:has-text("Delete it")').isDisabled(), true);
  await o.page.click('#clusterInto button:has-text("Keep it")'); assert.ok((await playing1(o)).clusters.includes('Evening'));
}));
/* their numbers lie in parts of the map that still have to load */
test('X11: a cluster an agent asked for doesn’t start over what you do meanwhile', () => on({ start: { agents: true, kept: { clusters: [{ name: 'Far', tone: 1, list: ['Muse', 'Miles Davis'].map((name, i) => ({ id: 900000 + i * 90000, name, album: '' })) }] } } }, async o => {
  await o.play('Radiohead'); await o.hears('Radiohead'); await o.page.route('**/*.js', async r => { await new Promise(ok => setTimeout(ok, 1500)); await r.continue(); });
  const asked = o.callTool('play_cluster', { action: 'play', cluster: 'Far' }); await o.page.waitForTimeout(700); await o.page.keyboard.press('Shift'); const got = await asked;
  assert.match(got.sorry || '', /did something else meanwhile/); assert.equal((await o.now()).by, 'Radiohead'); assert.equal((await playing1(o)).playing_cluster ?? null, null);
}));
test('stopping a cluster that plays from the queue takes it off the queue', () => on(withClusters(evening), async o => {
  await tool(o, 'queue', { action: 'play', cluster: 'Evening' }); await o.until(() => playing1(o), s => s.playing_cluster === 'Evening', 'it should play'); await tool(o, 'play_cluster', { action: 'stop' });
  const s = await playing1(o); assert.deepEqual([s.playing_cluster ?? null, s.queue.length], [null, 0]);
}));
test('Favorites typed with the name of a song change Favorites, not what plays', () => on({}, async o => {
  const type = t => o.page.evaluate(t => window.MUSIC.ask(t), t), fav = () => ((o.state.kept || {}).clusters || []).find(c => c.fav) || { list: [] };
  await o.play('Radiohead'); await o.hears('Radiohead'); await tool(o, 'play_cluster', { action: 'show', cluster: 'Favorites' });
  await type('add One by Poppy to my favorites'); await o.until(async () => fav().list, l => l.length === 1, 'it should be in it'); await type('remove One by Poppy from my favorites'); await o.until(async () => fav().list, l => !l.length, 'it should be out');
  await type('shuffle my favorites backwards'); await o.saying(/You can play Favorites/); assert.equal((await o.now()).by, 'Radiohead');
}));
test('R1: a cluster starts right after the app does, also with the artist who is ready first in it', () => on(withClusters({ ...evening, list: ['Poppy', 'Ad Infinitum'].map(name => ({ name, album: '' })) }), async o => {
  assert.equal(await o.page.isVisible('#toggle'), false); await tool(o, 'play_cluster', { action: 'play', cluster: 'Evening' }); await o.hears('Poppy'); assert.equal(await o.page.isVisible('#toggle'), true);
}));

/* ---------- Routes, wormholes, gravity and Uncharted: the checks in docs/feature-9.md ---------- */

const onRoute = o => o.page.evaluate(() => { const l = [...document.querySelectorAll('#steps button')]; return { names: l.map(b => b.textContent), at: l.findIndex(b => b.hasAttribute('aria-current')) }; });
/* everyone whose song was heard, in order */
const heardBy = async (o, enough, ms = 45000) => { const all = []; await o.until(o.now, n => { if (n.at >= 1 && all[all.length - 1] !== n.by) all.push(n.by); return all.length >= enough; }, `${enough} artists should be heard, not ${all}`, ms); return all; };
for (const phone of [false, true]) test(`W1: ${phone ? 'phone' : 'computer'}: a route plays from start to end, each with a real song and the real reason, and then the music goes on`, () => on({ phone, rust: { seconds: 3 } }, async o => {
  await tool(o, 'show_route', { from: 'Metallica', to: 'Miles Davis' }); const { names } = await onRoute(o); assert.ok(names.length >= 4, String(names)); assert.deepEqual(o.sounds, [], 'only shown');
  await o.page.click('#playRoute'); const said = [], all = []; await o.until(async () => ({ ...await o.now(), says: await o.says(), at1: (await onRoute(o)).at }), n => { if (n.at >= 1 && all[all.length - 1] !== n.by) { all.push(n.by); said.push(n.says); if (all.length <= names.length) assert.equal(n.at1, all.length - 1, 'the strip should show where you are'); } return all.length > names.length; }, 'the route should play', 45000);
  assert.deepEqual(all.slice(0, names.length), names); assert.match(said[0], /First stop on the way to Miles Davis\./); assert.match(said[1], /^Playing Lou Reed\. Metallica and Lou Reed: both on “Lulu” \(2011\)\.$/);
  assert.ok(await o.page.isVisible('#playRoute'), 'it can be played again');
}));
test('W2: a stop that can’t be played is named and passed, and the route goes on to its end', () => on({ phone: true, rust: { seconds: 3, songs: { 'Lou Reed': 'nobody' } } }, async o => {
  await tool(o, 'show_route', { from: 'Metallica', to: 'Miles Davis', play: true }); const { names } = await onRoute(o); await o.saying(/^Playing Don Cherry\. I can’t find any songs by Lou Reed\.$/, 15000);
  assert.ok(await o.page.evaluate(() => { const e = document.querySelector('#says'); return e.scrollHeight <= e.clientHeight + 1; }), 'it should fit on a phone');
  assert.deepEqual(await heardBy(o, names.length - 2), names.slice(2));
}));
test('W2: that somebody was passed is also said beside another remark, and when it only shows at their turn', () => {
  const doubt = { sure: false, songs: [{ videoId: 'doubt', title: 'Walk', artist: 'x', album: null, seconds: 60 }] };
  return on({ phone: true, rust: { songs: { 'Lou Reed': doubt }, find: { 'Don Cherry-1': { instead: { title: 'x', artist: 'y', same: false } } } } }, async o => {
    await tool(o, 'show_route', { from: 'Metallica', to: 'Miles Davis', play: true }); await tool(o, 'control', { action: 'skip' }); await o.hears('Don Cherry'); assert.ok(!o.sounds.some(s => s.id === 'doubt'));
    assert.equal(await o.says(), 'Playing Don Cherry. I’m not sure which songs are by Lou Reed. This is another upload of “One by Don Cherry”.');
  });
});
test('W3: the next stop is found ahead, so it starts at once', () => on({}, async o => {
  await tool(o, 'show_route', { from: 'Metallica', to: 'Miles Davis', play: true }); await o.hears('Metallica'); await o.until(async () => o.found(), l => l.includes('Lou Reed-1'), 'it should be looked up while the first plays');
}));
test('W4: a song you put in the queue comes first, and then the route goes on', () => on({ rust: { seconds: 4 } }, async o => {
  await tool(o, 'show_route', { from: 'Metallica', to: 'Miles Davis', play: true }); await o.hears('Metallica'); await tool(o, 'queue', { action: 'add', artist: 'Radiohead' });
  assert.deepEqual(await heardBy(o, 4), ['Metallica', 'Radiohead', 'Lou Reed', 'Don Cherry']);
}));
test('W5: without people who worked together there is no route, and it says so', () => on({}, async o => {
  assert.equal((await tool(o, 'show_route', { from: 'Maphra', to: 'Poppy', play: true })).found, false); assert.match(await o.says(), /^I can’t find a way from Maphra to Poppy/); assert.equal(await o.page.isVisible('#route'), false); assert.deepEqual(o.sounds, []);
}));
const away = (o, a, b) => o.page.evaluate(([a, b]) => { const at = n => { const r = [...document.querySelectorAll('#cloud button')].find(e => (e.getAttribute('aria-label') || '').startsWith(n)).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }, [p, q] = [at(a), at(b)]; return Math.hypot(p[0] - q[0], p[1] - q[1]); }, [a, b]);
test('W6: gravity pulls whoever is really alike closer to the artist playing, and can be turned off', () => on({ rust: { alike: { Poppy: [{ name: 'Cannons', mbid: 'id of Cannons', like: 0.9 }] } } }, async o => {
  await o.play('Poppy'); await o.hears('Poppy'); await o.page.click('#zoomAll'); await o.page.waitForTimeout(1500); const before = await away(o, 'Cannons', 'Poppy');
  await o.until(() => like(o, 'Poppy'), l => l.Cannons === 'a', 'Cannons should be linked', 40000);
  await o.until(() => away(o, 'Cannons', 'Poppy'), d => d < before * 0.85, `closer than ${before}`);
  await tool(o, 'set_effects', { gravity: false }); await o.until(() => away(o, 'Cannons', 'Poppy'), d => d > before * 0.95, 'back where they belong');
}));
test('W7: a wormhole takes you to somebody else and leaves the music alone', () => on({}, async o => {
  await o.play('Radiohead'); await o.hears('Radiohead'); const got = await tool(o, 'wormhole', { artist: 'Poppy' }); assert.equal(got.arrived, true); assert.match(got.message, /^From Poppy to .+: .+\.$/); assert.equal((await o.now()).by, 'Radiohead');
}));
test('W8: Uncharted artists play, but nobody counts as like them, and the switch hides them', () => on({}, async o => {
  await o.play('Clon'); await o.hears('Clon'); assert.deepEqual((await tool(o, 'similar_artists', { artist: 'Clon' })).similar, []);
  for (const x of (await tool(o, 'whats_playing')).in_order) assert.doesNotMatch(x.why || '', /Clon/, 'nobody is there for being like them');
  assert.ok(!(await tool(o, 'similar_artists', { artist: 'Santana' })).similar.some(x => x.artist === 'Clon'), 'though they are side by side on the map');
  await tool(o, 'open_and_close', { what: 'effects' }); await o.page.click('#uncharted'); assert.equal((await tool(o, 'whats_on_screen')).uncharted, false); await tool(o, 'show_artist', { artist: 'Clon' }); await o.saying(/^Here’s Clon\.$/);
}));

/* ---------- Step 10: voice ---------- */

/* a microphone whose sound a test turns on and off: `o.talk(true)` is somebody talking. It is real sound, on its real way through the page */
const talking = (options, run) => on({ ...options, start: { ...(options.start || {}), kept: { speech: 'http://127.0.0.1:8080/', ...((options.start || {}).kept || {}) } }, rust: { model: true, ...options.rust } }, async o => {
  await o.page.evaluate(() => {
    const room = new AudioContext(), voice = room.createOscillator(), loud = room.createGain(), out = room.createMediaStreamDestination(); loud.gain.value = 0; voice.connect(loud); loud.connect(out); voice.start();
    window.TALK = yes => { loud.gain.value = yes ? 0.4 : 0; }; window.ASKED = 0; window.TRACK = null;
    navigator.mediaDevices.getUserMedia = async () => { window.ASKED++; if (window.REFUSE) throw new DOMException('no', window.REFUSE); const s = new MediaStream(out.stream.getTracks().map(t => t.clone())); window.TRACK = s.getTracks()[0]; return s; };
  });
  o.talk = yes => o.page.evaluate(y => window.TALK(y), yes); o.field = () => o.page.inputValue('#words'); o.listening = () => o.page.getAttribute('#mic', 'aria-pressed').then(a => a === 'true');
  o.words = () => o.asked.filter(a => a.name === 'words'); o.press = async () => { await o.page.waitForSelector('#mic', { state: 'visible' }); await o.page.click('#mic'); };
  o.say = async ms => { await o.press(); await o.page.waitForTimeout(300); await o.talk(true); await o.page.waitForTimeout(ms); await o.talk(false); };
  await run(o);
});

for (const phone of [false, true]) test(`V1: ${phone ? 'phone' : 'computer'}: what you say is shown while you talk, and a short silence ends it`, () => talking({ phone, rust: { words: ['play spirit', 'play Spiritbox'] } }, async o => {
  await o.press(); assert.equal(await o.page.getAttribute('#words', 'placeholder'), 'Listening…'); await o.page.waitForTimeout(300); await o.talk(true);
  await o.until(o.field, t => t === 'play spirit', 'the words so far should show'); assert.equal(await o.listening(), true); await o.talk(false);
  await o.hears('Spiritbox'); assert.equal(await o.field(), ''); assert.equal(await o.listening(), false); assert.equal(await o.page.evaluate(() => TRACK.readyState), 'ended', 'the microphone should be off');
  /* the tone is there, at 16,000 samples a second: 440 a second go up and down */
  const { samples, names } = o.words().at(-1).spoken; assert.ok(names.includes('Poppy')); assert.ok(samples.length > 16000 && samples.every(Number.isInteger));
  const part = samples.slice(8000, 16000), ups = part.filter((v, i) => i && part[i - 1] < 0 && v >= 0).length; assert.ok(ups >= 215 && ups <= 225, `${ups * 2} a second`);
}));

test('V1: a spoken name goes into the open cluster while you are adding', () => talking({ rust: { words: 'Poppy' } }, async o => {
  const p = o.page; await p.click('#clustersOpen'); await p.click('#clusterFresh'); assert.equal(await p.getAttribute('#words', 'placeholder'), 'Song or artist to add'); await o.say(1200);
  await o.until(() => p.textContent('#clusterCount'), t => t === '1 artist', 'who was named should be in it');
  assert.deepEqual(await p.locator('.star:not(.ghost) .face').evaluateAll(l => l.map(b => b.getAttribute('aria-label').split(',')[0])), ['Poppy']);
  assert.equal(await p.getAttribute('#words', 'placeholder'), 'Song or artist to add');
}));

test('V1: without a speech model there is no microphone, and it shows once there is one', () => talking({ rust: { model: false } }, async o => {
  await o.play('Spiritbox'); await o.hears('Spiritbox'); assert.equal(await o.page.isVisible('#mic'), false); o.rust.model = true; await o.page.waitForSelector('#mic', { state: 'visible', timeout: 12000 });
}));

test('V1: without an address nothing is asked, and it is set and removed in the settings', () => on({ rust: { model: true } }, async o => {
  const p = o.page, says = () => p.textContent('#settingsSay'), kept = () => (o.state.kept || {}).speech; assert.equal(o.asked.some(a => a.name === 'can_hear'), false); await p.click('#settingsOpen');
  await p.fill('#speechAt', ' http://localhost:8080 '); await p.click('#speechSave'); await o.until(says, t => /beside the search field/.test(t), 'it should say so'); assert.equal(kept(), 'http://localhost:8080'); assert.equal(await p.locator('#mic').getAttribute('hidden'), null);
  o.rust.model = false; await p.click('#speechSave'); await o.until(says, t => /nothing answers there yet/.test(t), 'it should say so'); assert.notEqual(await p.locator('#mic').getAttribute('hidden'), null);
  o.rust.keep = 'notAnAddress'; await p.fill('#speechAt', 'nonsense'); await p.click('#speechSave'); await o.until(says, t => /whole address of the speech model/.test(t), 'it should say why'); assert.equal(await p.evaluate(() => CORE.kept.speech), 'http://localhost:8080');
  o.rust.keep = null; await p.click('#speechDrop'); await o.until(says, t => /^Removed/.test(t), 'it should say so'); assert.equal(kept(), null); assert.equal(await p.isVisible('#speechDrop'), false);
}));

test('V1: a model that fails leaves what it heard in the field, and the music goes on', () => talking({ rust: { words: ['play spirit', null] } }, async o => {
  await o.play('Radiohead'); await o.hears('Radiohead'); await o.press(); await o.page.waitForTimeout(300); await o.talk(true); await o.until(o.field, t => t === 'play spirit', 'the words so far should show');
  await o.saying(/^I can’t make out words right now\. You can still type\.$/); assert.equal(await o.listening(), false); assert.equal(await o.field(), 'play spirit'); const n = await o.now(); assert.equal(n.by, 'Radiohead'); await o.until(o.now, m => m.at > n.at, 'the music should go on');
  assert.ok(await o.page.isVisible('#mic')); o.rust.model = false; await o.talk(false); await o.say(600); await o.page.waitForSelector('#mic', { state: 'hidden' });
}));

test('V1: when nothing is heard the header says so, and nothing changes', () => talking({}, async o => {
  await o.page.fill('#words', 'half a word'); await o.press(); await o.saying(/^I didn’t hear anything/, 12000); assert.deepEqual([await o.field(), await o.listening(), o.words().length, o.found().length], ['half a word', false, 0, 0]);
  /* a noise that isn't words */
  await o.say(500); await o.until(o.listening, l => !l, 'it should end'); assert.equal(o.words().length > 0, true); assert.equal(await o.field(), 'half a word'); assert.equal(o.found().length, 0);
}));

test('V1: without your yes to the microphone it says you can type, and doesn’t ask again', () => talking({}, async o => {
  await o.page.evaluate(() => { window.REFUSE = 'NotAllowedError'; }); await o.press(); await o.saying(/^No microphone, then\. You can still type\.$/); assert.equal(await o.page.isVisible('#mic'), false);
  await o.page.waitForTimeout(10500); assert.equal(await o.page.isVisible('#mic'), false); assert.equal(await o.page.evaluate(() => ASKED), 1); await o.play('Spiritbox'); await o.hears('Spiritbox');
}));

test('V1: pressing again takes what was said, pressing once more lets go of it, and typing wins', () => talking({ rust: { words: 'play Spiritbox', modelWait: 1500 } }, async o => {
  await o.press(); await o.page.waitForTimeout(200); await o.talk(true); await o.page.waitForTimeout(500); await o.press(); await o.press(); assert.equal(await o.listening(), false); await o.page.waitForTimeout(2000); assert.equal(o.found().length, 0);
  o.rust.modelWait = 0; await o.press(); await o.page.waitForTimeout(500); await o.press(); await o.hears('Spiritbox');
  o.rust.modelWait = 1500; await o.press(); await o.page.waitForTimeout(500); await o.press(); await o.play('Radiohead'); assert.equal(await o.listening(), false); await o.hears('Radiohead'); await o.page.waitForTimeout(1500); assert.equal((await o.now()).by, 'Radiohead');
}));

test('V1: the music goes down while you talk and while the answer is spoken, and only then', () => talking({ rust: { words: 'what is this' } }, async o => {
  const spoken = () => o.page.evaluate(() => window.SPOKEN);
  await o.page.evaluate(() => {
    window.SPOKEN = []; window.VOICES = [{ lang: 'en-GB', localService: false }]; window.SpeechSynthesisUtterance = function (text) { this.text = text; };
    for (const [k, value] of Object.entries({ getVoices: () => window.VOICES, cancel() {}, speak(u) { window.SPOKEN.push([u.text, u.voice.name]); window.DONE = u.onend; } })) Object.defineProperty(speechSynthesis, k, { value });
    const real = AudioParam.prototype.setTargetAtTime; window.LEVELS = []; AudioParam.prototype.setTargetAtTime = function (v, ...rest) { window.LEVELS.push(v); return real.call(this, v, ...rest); };
  });
  const levels = () => o.page.evaluate(() => window.LEVELS.splice(0));
  await o.play('Spiritbox'); await o.hears('Spiritbox'); await o.say(600); await o.until(o.listening, l => !l, 'it should end'); await o.page.waitForTimeout(300);
  /* a voice that isn't on this computer stays silent */
  assert.deepEqual(await spoken(), []); const first = await levels(); assert.equal(first[0], 0.15); assert.equal(first.at(-1), 1);
  await o.page.evaluate(() => { window.VOICES = [{ name: 'here', lang: 'en-GB', localService: true }]; }); await o.say(600); const [[text, voice]] = await o.until(spoken, s => s.length === 1, 'the answer should be spoken');
  assert.equal(voice, 'here'); assert.equal(text, await o.says()); assert.equal((await levels()).at(-1), 0.15); await o.page.evaluate(() => window.DONE()); await o.until(levels, l => l.at(-1) === 1, 'the music should come back'); assert.equal((await tool(o, 'whats_on_screen')).volume, 100);
  /* what is typed is answered in writing */
  await o.page.fill('#words', 'what is this'); await o.page.press('#words', 'Enter'); await o.page.waitForTimeout(300); assert.equal((await spoken()).length, 1);
}));

test('V1: typing or choosing a name while it listens ends the listening, and what you typed stays', () => talking({ rust: { words: 'play Poppy' } }, async o => {
  await o.press(); await o.page.waitForTimeout(300); await o.page.type('#words', 'radiohe'); assert.equal(await o.listening(), false); await o.talk(true); await o.page.waitForTimeout(6500); await o.talk(false);
  assert.equal(await o.field(), 'radiohe'); assert.equal(await o.says(), 'Tap an artist to play something.'); assert.equal(o.words().length, 0);
  await o.press(); await o.page.waitForTimeout(300); await o.page.click('#words'); await o.page.click('#ideas li'); assert.equal(await o.listening(), false); assert.equal(o.words().length, 0);
}));

test('V1: a slow model gets one question at a time', () => talking({ rust: { words: 'play Spiritbox', modelWait: 1200 } }, async o => {
  await o.say(1400); await o.hears('Spiritbox'); assert.ok(o.words().length >= 2); assert.equal(o.rust.atOnce, 1);
}));

test('V1: a headset with fewer samples a second still sounds the same', () => talking({ rust: { words: 'play Spiritbox' } }, async o => {
  await o.page.evaluate(() => { const Real = AudioContext; window.AudioContext = function (how) { return new Real({ sampleRate: 8000, ...how }); }; });
  await o.say(1500); await o.hears('Spiritbox'); const part = o.words().at(-1).spoken.samples.slice(8000, 16000), ups = part.filter((v, i) => i && part[i - 1] < 0 && v >= 0).length; assert.ok(ups >= 215 && ups <= 225, `${ups * 2} a second`);
}));

test('V1: every answer is spoken, also the first one, and the music comes back when the voice never says it is done', () => talking({ rust: { words: 'something with a brighter vibe' } }, async o => {
  /* as in Chrome: the list of voices is empty until it was asked for once */
  await o.page.addInitScript(() => {
    let asked = 0; window.SPOKEN = []; window.SpeechSynthesisUtterance = function (text) { this.text = text; };
    for (const [k, value] of Object.entries({ getVoices: () => (asked++ ? [{ name: 'here', lang: 'en-GB', localService: true }] : []), cancel() {}, speak(u) { window.SPOKEN.push(u.text); } })) Object.defineProperty(speechSynthesis, k, { value });
    const room = () => { const c = new AudioContext(), v = c.createOscillator(), out = c.createMediaStreamDestination(); v.connect(out); v.start(); return out.stream; };
    window.LEVELS = []; const real = AudioParam.prototype.setTargetAtTime; AudioParam.prototype.setTargetAtTime = function (v, ...rest) { window.LEVELS.push(v); return real.call(this, v, ...rest); };
    navigator.mediaDevices.getUserMedia = async () => room();
  });
  await o.page.reload(); await o.saying(/./); await o.play('Spiritbox'); await o.hears('Spiritbox'); await o.press(); await o.page.waitForTimeout(700); await o.press();
  const [text] = await o.until(() => o.page.evaluate(() => window.SPOKEN), s => s.length, 'the answer should be spoken'); assert.equal(text, await o.says());
  const levels = () => o.page.evaluate(() => window.LEVELS.at(-1)); assert.equal(await levels(), 0.15); await o.until(levels, l => l === 1, 'the music should come back', 25000);
}));

/* ---------- Step 11: a new map ---------- */

/* everybody in the list of names: [number, album] by name */
const book = () => { const lines = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, '../../app/map/2/find.js'), 'utf8').replace(/^skyFind\(|\)$/g, '')).split('\n').map(l => l.split('\t')); return new Map(lines.reverse().map(([n, id, album]) => [n, [parseInt(id, 36), album]])); };
const oldMap = (more = {}) => ({ map: '2026-11-25 00:19', clusters: [{ name: 'Rain', tone: 0, list: [{ id: 5, name: 'Radiohead', album: '' }, { id: 6, name: 'Nobody Here', album: 'Nothing' }, { id: 7, name: 'An Older Name', album: '', mbid: 'id-of-bjork' }], missing: [{ name: 'Portishead', album: '' }] }], ...more });

test('N1: on a new map everyone saved is found again, by their ID or their name, and who isn’t on it stays saved', () => on({ start: { kept: oldMap({ artists: [{ name: 'Muse', album: '', mbid: null, place: 9 }, { name: 'Lost One', album: '', mbid: 'id-of-lost', place: 8 }] }) }, rust: { ids: {}, on: { 'id-of-bjork': book().get('Björk')[0] } } }, async o => {
  const all = book(), kept = () => o.state.kept || {}; await o.until(kept, k => k.map && k.map !== '2026-11-25 00:19', 'the new map should be kept');
  assert.deepEqual(kept().clusters[0].list.map(x => [x.name, x.id]), [['Radiohead', all.get('Radiohead')[0]], ['Nobody Here', undefined], ['An Older Name', all.get('Björk')[0]], ['Portishead', all.get('Portishead')[0]]]); assert.equal(kept().clusters[0].missing, undefined);
  assert.deepEqual(kept().artists.map(a => [a.name, a.place]), [['Muse', all.get('Muse')[0]], ['Lost One', 8]]); await o.saying(/^The map was made again, and Nobody Here, Lost One could not be found on it\. They stay saved\.$/);
  await tool(o, 'play_cluster', { action: 'play', cluster: 'Rain' }); await o.until(o.now, n => n.at > 0, 'the cluster should play');
}));

test('N2: when it can’t look somebody up, the next start looks again', () => on({ start: { kept: oldMap() }, rust: { ids: 'offline' } }, async o => {
  await o.saying(/^The map was made again, and Nobody Here, An Older Name could not/); await o.page.waitForTimeout(400); assert.equal(o.state.kept.map, '2026-11-25 00:19'); assert.equal(o.state.kept.clusters[0].list[2].mbid, 'id-of-bjork');
}));

test('N3: on the same map nothing is said, and everyone you keep gets their permanent ID once', () => on({ start: { kept: oldMap({ map: '2026-12-25 00:19', artists: [{ name: 'Poppy', album: '', mbid: null, place: null }], clusters: [{ name: 'Rain', tone: 0, list: [{ id: book().get('Radiohead')[0], name: 'Radiohead', album: '' }], missing: [{ name: 'Nobody Here', album: '' }] }] }) }, rust: { ids: { Radiohead: 'id-of-radiohead', Poppy: 'id-of-poppy' } } }, async o => {
  await o.until(() => o.state.kept, k => k && k.clusters && k.clusters[0].list[0].mbid === 'id-of-radiohead' && k.artists[0].mbid === 'id-of-poppy', 'they should get their IDs'); assert.equal(o.state.kept.clusters[0].missing.length, 1); assert.equal(await o.says(), 'Tap an artist to play something.');
  await o.page.waitForTimeout(2500); assert.equal(o.asked.filter(a => a.name === 'on_map').length, 1);
}));

test('N3: a map without IDs is asked once, and a cluster in the queue is kept without its artists all the same', () => on({ rust: {} }, async o => {
  await tool(o, 'play_cluster', { action: 'make', around: 'Poppy' }); await o.page.waitForTimeout(1500); await tool(o, 'play_cluster', { action: 'add', cluster: 'Favorites', artist: 'Radiohead' }).catch(() => {}); await o.page.waitForTimeout(1500); assert.equal(o.asked.filter(a => a.name === 'on_map').length, 1);
}));

test('N1: what was saved before the app noted the map is from the first one, and is found again on the next', () => on({ start: { kept: oldMap({ map: null, artists: [{ name: 'Muse', album: '', mbid: null, place: 9 }] }) } }, async o => {
  await o.page.waitForTimeout(1000); assert.equal(o.state.kept, null, 'on the first map there is nothing to do');
  await o.page.route('**/2/index.js', async r => { const got = await r.fetch(); await r.fulfill({ response: got, body: (await got.text()).replace('"made":"2026-12-25 00:19"', '"made":"2027-01-25 00:19"') }); }); await o.page.reload();
  await o.until(() => o.state.kept || {}, k => k.map === '2027-01-25 00:19', 'the new map should be kept'); assert.equal(o.state.kept.clusters[0].list[0].id, book().get('Radiohead')[0]); await o.saying(/^The map was made again, and Nobody Here/);
}));

test('N2: Favorites that are full keep those who come back waiting, and nobody comes in twice', () => {
  const full = [...book().keys()].slice(-30).map((name, i) => ({ id: i, name, album: '' }));
  return on({ start: { kept: oldMap({ clusters: [{ fav: true, name: 'Favorites', tone: 1, list: full, missing: [{ name: 'Portishead', album: '' }] }, { name: 'Two', tone: 0, list: [{ id: 5, name: 'Portishead', album: '' }], missing: [{ name: 'Portishead', album: '' }, { name: 'Nobody Here', album: '' }] }] }) } }, async o => {
    await o.until(() => o.state.kept || {}, k => k.map && k.map !== '2026-11-25 00:19', 'the new map should be kept'); const [fav, two] = ['Favorites', 'Two'].map(n => o.state.kept.clusters.find(c => c.name === n));
    assert.equal(fav.list.length, 30); assert.deepEqual(fav.missing.map(x => x.name), ['Portishead']); assert.deepEqual(two.list.map(x => x.name), ['Portishead']); assert.deepEqual(two.missing.map(x => x.name), ['Nobody Here']);
  });
});

test('N1: whose ID isn’t on the new map isn’t replaced by somebody of the same name, and is looked up once', () => on({ start: { kept: oldMap({ clusters: [{ name: 'Rain', tone: 0, list: [{ id: 5, name: 'Radiohead', album: '', mbid: 'id-of-another' }] }] }) }, rust: { ids: {} } }, async o => {
  await o.saying(/Radiohead could not be found on it/); assert.equal(o.state.kept.clusters[0].list[0].id, undefined); const asked = () => o.asked.filter(a => a.name === 'on_map' && a.who[0].place === null).length, before = asked(); assert.equal(before, 1);
  await o.page.evaluate(() => document.querySelector('#clustersOpen').click()); await o.page.waitForTimeout(1500); assert.equal(asked(), before);
}));

test('N2: a queued song whose artist can’t be looked up now waits for the next start, and keeps their ID', () => on({ start: { kept: oldMap({ clusters: null, queue: { list: [['Nobody Here', 'Nothing', null], ['Björk', '', 'id-of-bjork']].map(([name, album, mbid]) => ({ kind: 'song', title: `One by ${name}`, album: '', year: null, songs: [`One by ${name}`], wants: [null], at: 0, started: false, left: false, who: { name, album, mbid, place: 3 } })), past: [] } }) }, rust: { ids: 'offline' } }, async o => {
  await o.page.waitForTimeout(1500); o.rust.ids = {}; await tool(o, 'queue', { action: 'add', artist: 'Radiohead' }); await o.until(() => o.state.kept, k => k && k.queue && k.queue.list.length === 3, 'all three should be kept');
  assert.deepEqual(o.state.kept.queue.list.map(b => b.who.name).sort(), ['Björk', 'Nobody Here', 'Radiohead']); assert.equal(o.state.kept.queue.list.find(b => b.who.name === 'Björk').who.mbid, 'id-of-bjork');
}));

/* ---------- K1: what you type freely goes to Claude Code (docs/feature-6.md) ---------- */

const withClaude = (options, run) => on({ ...options, start: { kept: { choices: { claude: true } } }, rust: { claude: 'ready', replies: () => 'Done.', ...options.rust } }, async o => {
  o.type = async words => { await o.page.fill('#words', words); await o.page.press('#words', 'Enter'); };
  o.said = () => o.asked.filter(a => a.name === 'claude' && a.ask.do === 'say').map(a => a.ask);
  await o.until(() => o.page.getAttribute('#words', 'placeholder'), t => t === 'Search, or ask the agent', 'the field should offer the agent'); await run(o);
});
const WISH = 'rain against windows, please';

test('K1: what the app doesn’t understand goes to Claude, who uses its tools and answers', () => withClaude({ rust: { replies: async ({ use }) => { const got = await use('play_artist', { artist: 'Portishead' }); return got.done ? 'Portishead,\nslow and dark.' : 'No.'; } } }, async o => {
  await o.type(WISH); await o.saying(/^Portishead, slow and dark\.$/); await o.hears('Portishead');
  const [ask] = o.said(); assert.match(ask.brief, /agent inside a music player/); assert.match(ask.talk.at(-1).content, /rain against windows/); assert.ok(ask.tools.length > 20 && ask.tools.every(t => t.name && t.description && t.inputSchema));
  /* the next question knows this one */
  await o.type(WISH); await o.until(async () => o.said(), a => a.length === 2, 'it should ask again'); assert.deepEqual(o.said()[1].talk.slice(0, 2), [{ role: 'user', content: WISH }, { role: 'assistant', content: 'Portishead, slow and dark.' }]);
}));

test('K1: what the app understands by itself doesn’t go to Claude', () => withClaude({}, async o => {
  await o.play('Spiritbox'); await o.hears('Spiritbox'); await o.type('pause'); await o.saying(/^Paused/); assert.deepEqual(o.said(), []);
}));

test('K1: without your yes nothing is asked and nothing is sent', () => on({ rust: { claude: 'ready', replies: () => 'Hello.' } }, async o => {
  await o.page.fill('#words', WISH); await o.page.press('#words', 'Enter'); await o.saying(/don’t know|can’t find|Did you mean/); assert.equal(o.asked.some(a => a.name === 'claude'), false);
}));

test('K1: a new request ends the one before, and the old one can’t play any more', () => withClaude({ rust: { replies: async ({ use, talk, turn }) => { if (!/other/.test(talk.at(-1).content)) { while (!turn.stopped) await new Promise(ok => setTimeout(ok, 20)); return 'Too late.'; } return 'The other one.'; } } }, async o => {
  await o.type(WISH); await o.until(async () => o.said().length, n => n === 1, 'it should ask'); await o.type('no wait, tell me the other thing you know'); await o.saying(/^The other one\.$/); assert.equal(await o.page.evaluate(() => document.querySelector('#says').textContent), 'The other one.');
}));

test('K1: a song you choose while Claude thinks stays', () => { let go; const wait = new Promise(ok => { go = ok; }); let got; return withClaude({ rust: { replies: async ({ use }) => { await wait; got = await use('play_artist', { artist: 'Portishead' }); return 'I left it as it is.'; } } }, async o => {
  await o.play('Spiritbox'); await o.hears('Spiritbox'); await o.type(WISH); await o.until(async () => o.said().length, n => n === 1, 'it should ask'); await o.page.click('#skip'); await o.until(o.now, n => n.title !== 'One by Spiritbox', 'the next song should play'); const { by } = await o.now(); go();
  await o.saying(/^I left it as it is\.$/); assert.match(got.sorry, /chose another song/); assert.equal((await o.now()).by, by);
}); });

test('K1: Claude doesn’t skip a song you chose meanwhile either', () => { let go; const wait = new Promise(ok => { go = ok; }), got = []; return withClaude({ rust: { replies: async ({ use }) => { await wait; for (const [name, input] of [['control', { action: 'skip' }], ['control', { action: 'back' }], ['jump_to', { position: 1 }], ['correct_song', {}]]) got.push(await use(name, input)); return 'I left it as it is.'; } } }, async o => {
  await o.play('Spiritbox'); await o.hears('Spiritbox'); await o.type(WISH); await o.until(async () => o.said().length, n => n === 1, 'it should ask'); await o.page.click('#skip'); await o.until(o.now, n => n.title !== 'One by Spiritbox', 'the next song should play'); const { by } = await o.now(); go();
  await o.saying(/^I left it as it is\.$/); assert.equal(got.length, 4); for (const g of got) assert.match(g.sorry || '', /chose another song/); assert.equal((await o.now()).by, by);
}); });

test('K1: a key pressed while Claude plays something doesn’t stop what it does next', () => { const got = []; let press; return withClaude({ rust: { replies: async ({ use }) => { const using = use('play_cluster', { action: 'make', around: 'Portishead', play: true }); await press(using); got.push(await using, await use('play_artist', { artist: 'Björk' })); return 'There.'; } } }, async o => {
  /* its songs are looked up first, and the keys come in the middle of that */
  press = async using => { let busy = true, n = 0; using.then(() => { busy = false; }); while (busy) { await o.page.keyboard.press('Shift'); n++; await new Promise(ok => setTimeout(ok, 50)); } assert.ok(n > 3, 'it was too quick for a key'); };
  await o.play('Spiritbox'); await o.hears('Spiritbox'); o.rust.wait = 800; await o.type(WISH); await o.saying(/^There\.$/, 15000); assert.deepEqual(got.map(g => g.sorry), [undefined, undefined]); await o.hears('Björk');
}); });

test('K1: nothing plays any more once Claude has answered', () => withClaude({ rust: { replies: async ({ use }) => { use('about_artist', { artist: 'Portishead' }); use('play_artist', { artist: 'Portishead' }); await new Promise(ok => setTimeout(ok, 500)); return 'It took too long.'; } } }, async o => {
  await o.play('Spiritbox'); await o.hears('Spiritbox'); o.rust.wait = 2500; await o.type(WISH); await o.saying(/^It took too long\.$/); await o.page.waitForTimeout(3500); assert.equal((await o.now()).by, 'Spiritbox');
}));

test('K1: what didn’t work isn’t asked a second time by itself', () => withClaude({ rust: { replies: () => ({ sorry: 'notNow' }) } }, async o => {
  await o.page.evaluate(wish => MUSIC.ask(wish, false, true), WISH); await o.saying(/^Claude doesn’t answer right now/); assert.equal(o.said().length, 1);
}));

test('K1: Claude can’t delete a cluster without your yes', () => { let got; return withClaude({ rust: { replies: async ({ use }) => { got = await use('play_cluster', { action: 'delete' }); return 'Asked.'; } } }, async o => {
  await tool(o, 'play_cluster', { action: 'make', around: 'Poppy' }); const all = () => o.page.evaluate(async () => (await MUSIC.do('whats_playing')).clusters), before = await all();
  await o.page.evaluate(wish => MUSIC.ask(wish), WISH); assert.match(got.done.asked, /has to say yes/); assert.deepEqual(await all(), before);
}); });

test('K1: when Claude can’t answer it says why, and what the app knows itself still works', () => withClaude({ rust: { replies: () => ({ sorry: 'limit' }) } }, async o => {
  await o.type(WISH); await o.saying(/^Your Claude plan has nothing left for now/); await o.play('Spiritbox'); await o.hears('Spiritbox');
  o.rust.replies = () => ({ sorry: 'signedOut' }); o.rust.claude = 'signedOut'; await o.type(WISH); await o.saying(/^Claude Code isn’t signed in\. The settings say how\.$/); assert.equal(await o.page.getAttribute('#words', 'placeholder'), 'Find an artist, song or genre');
}));

test('K1: who asks for something that needs Claude gets to where it is set up, and signs in there', () => on({ rust: { claude: 'signedOut', code: 'right' } }, async o => {
  const p = o.page, shown = q => p.isVisible(q), type = async words => { await p.fill('#words', words); await p.press('#words', 'Enter'); };
  await type(WISH); await o.saying(/set up Claude to ask in your own words/); await p.click('#claudeSetUp'); assert.equal(await shown('#settings'), true);
  assert.equal(o.asked.some(a => a.name === 'claude'), false, 'nothing is started before the yes'); assert.equal(await shown('#claudeSignIn'), false);
  await p.click('#claudeSwitch'); await p.waitForSelector('#claudeSignIn', { state: 'visible' }); await p.click('#claudeSignIn'); await p.waitForSelector('#claudeSigning', { state: 'visible' });
  assert.deepEqual(await p.evaluate(() => { const a = document.querySelector('#claudePage'); return [a.href, a.target, a.rel]; }), ['https://claude.ai/oauth/authorize?made=up', '_blank', 'noopener noreferrer']);
  /* it looks again every few seconds, which must not take the code away */
  await p.fill('#claudeCodeIs', 'wrong'); o.rust.claude = 'away'; await o.until(() => p.textContent('#claudeSays'), t => t === 'Signing in…', 'it should be patient'); assert.equal(await p.inputValue('#claudeCodeIs'), 'wrong'); o.rust.claude = 'signedOut';
  await p.click('#claudeFinish'); await o.until(() => p.textContent('#settingsSay'), t => /That code didn’t work/.test(t), 'it should say so'); assert.equal(await shown('#claudeSigning'), false);
  await p.click('#claudeSignIn'); await p.waitForSelector('#claudeSigning', { state: 'visible' }); assert.equal(await p.inputValue('#claudeCodeIs'), ''); await p.fill('#claudeCodeIs', ' right '); await p.click('#claudeFinish');
  await o.until(() => p.textContent('#claudeSays'), t => /^Claude is ready/.test(t), 'it should be ready'); assert.equal(await shown('#claudeSigning') || await shown('#claudeSignIn'), false);
  await p.click('#settingsClose'); assert.equal(await shown('#claudeSetUp'), false);
}));

test('without Claude the app still knows who is alike, a genre, what plays and what to ask for', () => on({}, async o => {
  const type = async words => { await o.page.fill('#words', words); await o.page.press('#words', 'Enter'); };
  await type('what’s playing?'); await o.saying(/^Nothing is playing yet\.$/);
  await type('I want to hear something like Radiohead'); await o.saying(/^Playing .+ They’re close to Radiohead on the map\.$/); assert.doesNotMatch(await o.says(), /^Playing Radiohead/);
  await type('play some trip hop'); await o.saying(/^Playing .+ They’re among the best known in trip hop\.$/); const who = (await o.says()).match(/^Playing (.+?)\. They/)[1]; await o.hears(who);
  await type('who is this?'); await o.until(o.says, t => t === `This is “One by ${who}” by ${who}.`, 'it should name the song');
  await type('more like this'); await o.saying(new RegExp(`They’re close to ${who.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} on the map`));
  await type('help'); await o.saying(/^Ask for an artist, a song or a genre/);
  assert.equal(await o.page.isVisible('#claudeSetUp'), false);
}));

test('K1: with Claude, wishes for someone alike or a genre go to Claude', () => withClaude({}, async o => {
  for (const [i, wish] of ['something like Radiohead', 'play some trip hop', 'recommend something', 'tell me about Björk'].entries()) { await o.type(wish); await o.until(async () => o.said().length, n => n === i + 1, `${wish} should go to Claude`); }
}));

/* the second one quietly takes the place of the first, everywhere */
test('no function of the page has the name of another', () => {
  for (const file of ['app.js', 'cloud.js']) { const names = [...require('node:fs').readFileSync(require('node:path').join(__dirname, '../../app/ui', file), 'utf8').matchAll(/^ {2,4}(?:async )?function (\w+)\(/gm)].map(m => m[1]); assert.ok(names.length > 0, file); assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), [], file); }
});

test('a small see-through box shows what Claude thinks and suggests, and a suggestion plays', () => { let go; const wait = new Promise(ok => { go = ok; }); let got; return withClaude({ rust: { replies: async ({ use }) => {
  await wait; await use('find_artists', { name: 'Porti' }); got = await use('think_aloud', { thought: 'You want something wet and slow.', suggestions: [{ artist: 'Massive Attack', why: 'just as dark' }, { artist: 'Nobody Knows This Name At All' }] }); await use('play_artist', { artist: 'Portishead' }); return 'Portishead, slow and dark.'; } } }, async o => {
  const { page } = o, box = '#thoughts'; assert.equal(await page.isVisible(box), false);
  await o.type(WISH); await o.until(() => page.isVisible(box), yes => yes, 'the box should appear'); assert.equal(await page.textContent('#thought'), `Thinking about “${WISH}”`); go();
  await o.saying(/^Portishead, slow and dark\.$/); assert.deepEqual(got.done.not_found, ['Nobody Knows This Name At All']); assert.deepEqual(await page.$$eval('#thoughtList button', b => b.map(x => x.innerText)), ['Massive Attack\njust as dark']); assert.equal(await page.textContent('#thought'), 'You want something wet and slow.');
  /* see-through, small, and clear of the field, the player and the buttons */
  const look = await page.evaluate(() => { const r = q => document.querySelector(q).getBoundingClientRect(), t = r('#thoughts'), apart = q => { const o = r(q); return !o.width || o.right <= t.left || o.left >= t.right || o.bottom <= t.top || o.top >= t.bottom; }; return { ink: getComputedStyle(document.querySelector('#thoughts')).backgroundColor, share: t.width * t.height / innerWidth / innerHeight, apart: ['#ask', '#says', '.zoom', '#next', '#card', '.top .menu, .top nav, #settingsOpen'].filter(q => !apart(q)) }; });
  assert.ok(+look.ink.match(/, ([\d.]+)\)$/)[1] < 0.8, look.ink); assert.ok(look.share < 0.12, `it takes ${look.share} of the page`); assert.deepEqual(look.apart, []);
  await page.click('#thoughtList button'); await o.hears('Massive Attack'); await o.saying(/^Playing Massive Attack\.$/); assert.equal(await page.isVisible(box), false);
}); });

test('the box goes by itself, or when you close it, and never comes once it is switched off', () => withClaude({ rust: { replies: async ({ use }) => ((await use('think_aloud', { thought: 'Hm.' })).sorry ? 'It is off.' : 'Done.') } }, async o => {
  const { page } = o, seen = () => page.isVisible('#thoughts');
  await o.type(WISH); await o.saying(/^Done\.$/); assert.equal(await seen(), true); await o.until(seen, yes => !yes, 'it should go by itself', 12000);
  await o.type(WISH + ' again'); await o.until(seen, yes => yes, 'it should come again'); await page.click('#thoughtsClose'); assert.equal(await seen(), false);
  assert.ok(o.said()[0].tools.some(t => t.name === 'think_aloud') && /think_aloud/.test(o.said()[0].brief));
  await page.click('#settingsOpen'); await page.click('#thoughtsSwitch'); await o.until(() => page.textContent('#thoughtsSwitch'), t => t === 'Show it', 'the switch should say it is off'); assert.equal(o.state.kept.choices.thoughts, false); await page.click('#settingsClose');
  await o.type(WISH + ' once more'); await o.saying(/^It is off\.$/); assert.equal(await seen(), false); assert.ok(!o.said()[2].tools.some(t => t.name === 'think_aloud') && !/think_aloud/.test(o.said()[2].brief));
}));

test('the box stays closed for the rest of a request, and doesn’t linger when you choose someone else meanwhile', () => { let go; const wait = new Promise(ok => { go = ok; }); return withClaude({ rust: { replies: async ({ use }) => { await wait; await use('think_aloud', { thought: 'Hm.' }); return 'Done.'; } } }, async o => {
  const seen = () => o.page.isVisible('#thoughts');
  await o.type(WISH); await o.until(seen, yes => yes, 'the box should come'); await o.page.click('#thoughtsClose'); go(); await o.saying(/^Done\.$/); assert.equal(await seen(), false);
  await o.page.evaluate(() => { MUSIC.ask('pause'); }); await o.type(WISH + ' again'); await o.until(seen, yes => yes, 'it should come for the next one');
}); });

test('without Claude the box shows who else would fit', () => on({}, async o => {
  await o.page.evaluate(() => MUSIC.ask('something like Radiohead')); await o.saying(/^Playing .*Radiohead on the map/); const names = await o.page.$$eval('#thoughtList b', b => b.map(x => x.textContent)); assert.equal(names.length, 3);
  assert.ok(!names.includes((await o.now()).by)); await o.page.click('#thoughtList button'); await o.hears(names[0]);
  /* chosen while it still looks */
  await o.page.mouse.move(5, 300); await o.page.evaluate(() => { new MutationObserver((_, me) => { if (/^Looking at/.test(document.querySelector('#thought').textContent)) { me.disconnect(); MUSIC.do('play_artist', { artist: 'Poppy' }); } }).observe(document.querySelector('#thought'), { childList: true }); return MUSIC.ask('something like Björk'); }); assert.equal((await o.now()).by, 'Poppy'); assert.match(await o.page.textContent('#thought'), /^Looking at/);
  await o.until(() => o.page.isVisible('#thoughts'), yes => !yes, 'the box shouldn’t linger', 12000);
}));

test('what you ask for or choose meanwhile counts, not what is still looked for', () => on({}, async o => {
  await o.page.evaluate(() => { MUSIC.ask('play some jazz'); return MUSIC.ask('play Radiohead'); }); await o.hears('Radiohead'); await o.page.waitForTimeout(1500);
  assert.equal((await o.now()).by, 'Radiohead'); assert.match(await o.says(), /^Playing Radiohead/);
}));

test('Queen Latifah isn’t Queen', () => on({ start: { kept: { artists: [{ name: 'Queen', album: 'A Night at the Opera' }] } } }, async o => {
  await o.play('Queen'); await o.hears('Queen'); await o.page.evaluate(() => MUSIC.do('play_artist', { artist: 'Queen Latifah' })); await o.hears('Queen Latifah');
  await o.page.evaluate(() => MUSIC.ask('something like Queen Latifah')); await o.saying(/They’re close to Queen Latifah on the map/);
}));

test('while a cluster takes songs, a request is still a request', () => on({}, async o => {
  const type = async words => { await o.page.fill('#words', words); await o.page.press('#words', 'Enter'); };
  await o.page.click('#clustersOpen'); await o.page.click('#clusterFresh'); await o.until(() => o.page.getAttribute('#words', 'placeholder'), t => t === 'Song or artist to add', 'it should take songs');
  await type('what’s playing?'); await o.saying(/^Nothing is playing yet\.$/); await o.until(() => o.page.isVisible('#says'), yes => yes, 'the answer should be seen');
  await type('What Is Love by Poppy'); await o.until(() => o.state.kept, k => k && k.clusters.some(c => c.list.some(a => a.name === 'Poppy' && JSON.stringify(a.songs).includes('What Is Love'))), 'a song is still added', 15000);
  await type('Poppy'); await o.until(() => o.state.kept, k => k && k.clusters.some(c => c.list.some(a => a.name === 'Poppy')), 'a name is still added');
}));

test('the songs of whoever you stay with are looked up before you play them', () => on({}, async o => {
  await o.page.evaluate(() => MUSIC.do('show_artist', { artist: 'Portishead' })); const asked = () => o.asked.filter(a => a.name === 'songs' && a.who.name === 'Portishead');
  await o.until(async () => asked(), a => a.length === 1, 'they should be looked up'); assert.equal(o.sounds.length, 0);
  await o.page.evaluate(() => MUSIC.do('play_artist', { artist: 'Portishead' })); await o.hears('Portishead'); assert.deepEqual(asked().at(-1).who, asked()[0].who, 'the same question, so the answer is remembered');
}));

test('K1: Claude is switched on and off in the settings, which say what is missing', () => on({ rust: { claude: 'signedOut' } }, async o => {
  const p = o.page, says = () => p.textContent('#claudeSays'), kept = () => o.state.kept && o.state.kept.choices.claude; await p.click('#settingsOpen'); assert.equal(await p.textContent('#claudeSwitch'), 'Use Claude'); assert.equal(await p.isVisible('#claudeSays'), false);
  await p.click('#claudeSwitch'); await o.until(says, t => /isn’t signed in yet/.test(t), 'it should say what is missing'); assert.equal(kept(), true); assert.equal(await p.textContent('#claudeCode'), 'claude auth login'); assert.equal(await p.textContent('#claudeSwitch'), 'Stop using Claude');
  o.rust.claude = 'missing'; await o.until(says, t => /isn’t on this computer/.test(t), 'it should look again'); assert.equal(await p.isVisible('#claudeType'), false);
  o.rust.claude = 'looking'; await o.until(says, t => /^Looking for Claude Code/.test(t), 'it should say that it looks'); assert.equal(await p.isVisible('#claudeType'), false);
  o.rust.claude = 'away'; await o.until(says, t => /isn’t running/.test(t), 'it should look again'); assert.match(await p.textContent('#claudeCode'), /--profile claude/);
  o.rust.claude = 'ready'; await o.until(says, t => /^Claude is ready/.test(t), 'it should notice'); assert.equal(await p.getAttribute('#words', 'placeholder'), 'Search, or ask the agent');
  await p.click('#claudeSwitch'); await o.until(async () => kept(), k => k === false, 'it should be switched off'); assert.equal(await p.isVisible('#claudeSays'), false); await o.until(() => p.getAttribute('#words', 'placeholder'), t => t === 'Find an artist, song or genre', 'the field should be as before');
}));

for (const phone of [false, true]) test(`${phone ? 'phone' : 'computer'}: M5: artists show the picture of their YouTube channel, and keep their own without one`, () => on({ phone, rust: { face: { Spiritbox: 'face-1', Radiohead: 'face-2', Poppy: { sorry: 'offline' } } } }, async o => {
  const all = () => o.page.evaluate(() => [...document.querySelectorAll('#cloud button img')].map(i => i.src)), before = await all();
  const theirs = async () => (await all()).filter(s => s.endsWith('/map/face/face-1')).length;
  await o.until(theirs, n => n === 1, 'Spiritbox should show their channel’s picture');
  await o.until(() => o.asked.filter(a => a.name === 'face').length, n => n === 12, 'everyone of yours should be asked for once');
  assert.deepEqual((await all()).filter((s, i) => s !== before[i]).length, 1, 'the others keep theirs');
  const asked = o.asked.find(a => a.name === 'face' && a.who.name === 'Spiritbox').who; assert.ok(asked.albums.includes('Eternal Blue'), JSON.stringify(asked));
  await o.play('Spiritbox'); await o.hears('Spiritbox'); assert.match(await o.page.evaluate(() => document.querySelector('#nowPic').src), /face-1$/);
  /* somebody who joins starts with a drawn one */
  await o.play('Radiohead'); await o.hears('Radiohead'); await o.until(() => o.page.evaluate(() => [document.querySelector('#nowPic').src, document.querySelector('#bigPic').src]), l => l.every(s => s.endsWith('face-2')), 'the player should show Radiohead’s picture');
}));

/* How much of the galaxy is as red as the made-up picture, in pixels */
const reds = o => o.page.evaluate(() => { const c = document.querySelector('#skyNames'), px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < px.length; i += 4) if (px[i] > 250 && px[i + 1] < 5 && px[i + 2] < 5 && px[i + 3] > 250) n++; return n; });
async function closeUp(o) {
  await o.page.fill('#words', 'show metalcore'); await o.page.press('#words', 'Enter'); await o.saying(/metalcore/i); await o.page.waitForTimeout(500);
  await o.page.mouse.move(640, 420); for (let i = 0; i < 4; i++) { await o.page.mouse.wheel(0, -600); await o.page.waitForTimeout(400); }
}
const gazes = o => o.asked.filter(a => a.name === 'portraits'), viewed = o => gazes(o).flatMap(a => a.who.map(w => w.name)), ahead = o => gazes(o).flatMap(a => a.ahead.map(w => w.name));

test('M5: everyone in view in the galaxy gets the picture of their channel, each asked for once, and so does who may come next', () => on({ rust: { face: new Proxy({}, { get: () => 'face-1' }) } }, async o => {
  await closeUp(o); await o.until(() => viewed(o).length, n => n > 10, 'those in view should be asked for'); await o.until(() => reds(o), n => n > 2000, 'their pictures should be drawn');
  await o.until(() => ahead(o).length, n => n > 10, 'who is just outside should be asked for');
  const names = [...viewed(o), ...ahead(o)]; assert.equal(new Set(names).size, names.length, 'somebody was asked for twice');
}));

test('M5: when YouTube doesn’t answer, the galaxy asks for pictures only now and then, and keeps the drawn ones', () => on({ rust: { face: new Proxy({}, { get: () => ({ sorry: 'notNow' }) }) } }, async o => {
  await closeUp(o); await o.until(() => gazes(o).length, n => n > 0, 'somebody should be asked for'); const before = gazes(o).length; await o.page.waitForTimeout(2500);
  assert.ok(gazes(o).length <= before + 1, `asked ${gazes(o).length - before} times`); assert.equal(await reds(o), 0);
}));

test('M5: a picture for the time being is shown at once, and stays when the better one can’t be shown', () => on({ rust: { first: 'face-1', face: new Proxy({}, { get: () => 'nowhere' }) } }, async o => {
  await closeUp(o); await o.until(() => reds(o), n => n > 2000, 'the first pictures should be drawn');
  await o.until(() => { const n = {}; viewed(o).forEach(w => { n[w] = (n[w] || 0) + 1; }); return Math.max(...Object.values(n)); }, most => most === 2, 'they should be asked for once more, and not again');
  await o.page.waitForTimeout(500); assert.ok(await reds(o) > 2000);
}));

test('M5: a picture for the time being goes when it turns out not to be theirs', () => on({ rust: { first: 'face-1' } }, async o => {
  await closeUp(o); await o.until(() => o.page.evaluate(() => performance.getEntriesByType('resource').some(r => r.name.endsWith('/face/face-1'))), came => came, 'the first pictures should come');
  await o.until(() => reds(o), n => n === 0, 'they should go again');
}));

/* 20 ms: a screen of 50 a second. 33 ms: a screen that shows no more than 30 a second, which drawing less can't help. `least`: how many pixels are still
   drawn for one of the page. A big screen's 1 stays 1, however slow it goes */
for (const [ms, screen, least] of [[16, 1, 1], [30, 1, 1], [33, 1, 1], [16, 2, 2], [20, 2, 2], [30, 2, 1.25]]) test(`a frame every ${ms} ms on a screen of ${screen}: the moving galaxy is drawn at ${least}, and a still one always at ${screen}`, () => on({ motion: 'no-preference', screen }, async o => {
  const { page } = o, wide = () => page.evaluate(() => document.querySelector('#skyDots').width / document.querySelector('#skyDots').offsetWidth);
  await page.clock.install({ time: Date.now() }); await page.clock.pauseAt(Date.now() + 60000);
  /* the made-up clock only knows frames of 16 ms */
  await page.evaluate(ms => { window.requestAnimationFrame = f => setTimeout(() => f(performance.now()), ms); }, ms);
  const run = async n => { for (let i = 0; i < n; i++) await page.clock.runFor(ms); };
  /* long enough to come to rest: the screen's own speed shows only then */
  await run(ms === 20 ? 500 : 200); assert.equal(await wide(), screen);
  await page.mouse.move(420, 420); await page.mouse.down(); for (let i = 1; i <= 90; i++) { await page.mouse.move(420 + i * 4, 420 + i); await run(1); }
  assert.equal(await wide(), least);
  await page.mouse.up(); await run(150); assert.equal(await wide(), screen, 'sharp again once it is still');
}));

test('the moving galaxy gets sharp again after every stutter, not only the first', () => on({ motion: 'no-preference', screen: 1.5 }, async o => {
  const { page } = o, wide = () => page.evaluate(() => document.querySelector('#skyDots').width / document.querySelector('#skyDots').offsetWidth);
  await page.setViewportSize({ width: 700, height: 500 }); await page.clock.install({ time: Date.now() }); await page.clock.pauseAt(Date.now() + 60000);
  await page.evaluate(() => { window.MS = 16; window.requestAnimationFrame = f => setTimeout(() => f(performance.now()), window.MS); });
  let i = 0; const run = async (ms, n) => { await page.evaluate(ms => { window.MS = ms; }, ms); for (let k = 0; k < n; k += 6) { i++; await page.mouse.move(300 + i % 20 * 10, 300 + i % 9 * 10); await page.clock.runFor(ms * 6); } };
  await page.mouse.move(300, 300); await page.mouse.down();
  for (let k = 0; k < 2; k++) { await run(30, 60); assert.ok(await wide() < 1.5, `stutter ${k + 1} should make it lighter`); await run(16, 900); assert.equal(await wide(), 1.5, `sharp again after stutter ${k + 1}`); }
}));

test('behind the large player the galaxy is as sharp while it moves', () => on({ motion: 'no-preference', screen: 1.5 }, async o => {
  const { page } = o, wide = () => page.evaluate(() => document.querySelector('#skyDots').width / document.querySelector('#skyDots').offsetWidth);
  await page.setViewportSize({ width: 700, height: 500 }); await o.play('Spiritbox'); await o.hears('Spiritbox'); await page.evaluate(() => MUSIC.do('open_and_close', { what: 'large_player', galaxy_behind: true })); await page.waitForTimeout(500); await page.clock.install({ time: Date.now() }); await page.clock.pauseAt(Date.now() + 60000);
  await page.evaluate(() => { window.MS = 16; window.requestAnimationFrame = f => setTimeout(() => f(performance.now()), window.MS); });
  let i = 0; const run = async (ms, n) => { await page.evaluate(ms => { window.MS = ms; }, ms); for (let k = 0; k < n; k += 6) { i++; await page.mouse.move(300 + i % 20 * 10, 150 + i % 9 * 10); await page.clock.runFor(ms * 6); } };
  const turned = () => page.evaluate(() => JSON.stringify(document.querySelector('.panel').className)); assert.match(await turned(), /behind/);
  /* getting there took real, slow frames */
  await page.mouse.move(300, 150); await page.mouse.down(); await run(16, 900); assert.equal(await wide(), 1.5); await run(30, 60); assert.ok(await wide() < 1.5, 'it should be moving'); await run(16, 900); assert.equal(await wide(), 1.5, 'sharp again after a stutter');
}));

test('a fast screen may miss a frame now and then, and the moving galaxy stays sharp', () => on({ motion: 'no-preference', screen: 1.5 }, async o => {
  const { page } = o, wide = () => page.evaluate(() => document.querySelector('#skyDots').width / document.querySelector('#skyDots').offsetWidth);
  await page.setViewportSize({ width: 700, height: 500 }); await page.clock.install({ time: Date.now() }); await page.clock.pauseAt(Date.now() + 60000);
  /* 143 a second, and every seventh is left out: 122 are left */
  await page.evaluate(() => { const start = performance.now(); window.moves = false; window.requestAnimationFrame = f => { const t = performance.now(), n = Math.floor((t - start) / 7 + 0.5) + 1; setTimeout(() => f(performance.now()), start + (window.moves && n % 7 === 0 ? n + 1 : n) * 7 - t); }; });
  await page.clock.runFor(7 * 1000); await page.evaluate(() => { window.moves = true; });
  await page.mouse.move(300, 300); await page.mouse.down(); for (let i = 1; i <= 100; i++) { await page.mouse.move(300 + i % 20 * 10, 300 + i % 9 * 10); await page.clock.runFor(42); }
  assert.equal(await wide(), 1.5);
}));

test('the page has an icon', () => on({}, async o => {
  const at = await o.page.evaluate(() => document.querySelector('link[rel=icon]').href), got = await o.page.request.get(at);
  assert.equal(got.status(), 200); assert.equal((await got.body()).subarray(1, 4).toString(), 'PNG');
}));
