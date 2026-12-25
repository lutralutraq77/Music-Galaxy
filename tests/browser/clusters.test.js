'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), open = require('./open.js');
const EVENING = ['Spiritbox', 'Melissa Bonny', 'Ad Infinitum', 'Future Palace', 'Poppy', 'Bad Omens', 'Bring Me The Horizon', 'Maphra'];
const clusters = [{ name: 'Heavy evenings', tone: 0, list: EVENING.map(name => ({ name })) }, { name: 'One and a half', tone: 1, list: [{ name: 'Poppy', songs: ['new way out'] }, { name: 'Maphra' }] }];

/* Opens the page with two clusters, does the test, and checks that the page threw nothing */
async function on(phone, run, saved = { clusters }, size) {
  const o = await open({ phone, saved }), { page } = o;
  if (size) await page.setViewportSize(size);
  o.list = async () => { if (phone) await page.click('#menuOpen'); await page.click('#clustersOpen'); };
  o.cluster = async name => { await o.list(); await page.click(`#clusterList button:has-text("${name}")`); await page.locator('.star:not(.ghost)').first().waitFor(); };
  o.state = () => page.evaluate(() => window.MUSIC.do('whats_playing'));
  o.tool = input => page.evaluate(i => window.MUSIC.do('play_cluster', i).catch(e => ({ error: e.message })), input);
  o.saved = async i => JSON.parse(await page.evaluate(() => localStorage.getItem('clusters')))[i];
  o.names = () => page.locator('.star:not(.ghost) .face').evaluateAll(l => l.map(b => b.getAttribute('aria-label').split(',')[0]).sort());
  o.pick = name => page.click(`.star:not(.ghost) .face[aria-label^="${name}"]`);
  o.until = async (what, want, note) => { let got; for (let i = 0; i < 50; i++) { got = await what(); if (JSON.stringify(got) === JSON.stringify(want)) return; await page.waitForTimeout(100); } assert.deepEqual(got, want, note); };
  try { await page.locator('#wave').waitFor(); await run(o); assert.deepEqual(o.errors, []); } finally { await o.close(); }
}

for (const phone of [true, false]) {
  const where = phone ? 'phone' : 'computer';

  test(`${where}: the list opens a cluster, with everyone apart and below the title`, () => on(phone, async o => {
    await o.list();
    assert.deepEqual(await o.page.locator('#clusterList b').allTextContents(), ['Heavy evenings', 'One and a half', 'Favorites']);
    assert.deepEqual(await o.page.locator('#clusterList i').allTextContents(), ['8 artists', '2 artists, 1 chosen song', 'Empty']);
    await o.page.click('#clusterList button');
    await o.page.locator('.star.ghost').nth(1).waitFor();
    assert.deepEqual(await o.names(), [...EVENING].sort());
    const boxes = await o.page.locator('.star').evaluateAll(l => l.map(el => { const f = el.children[0].getBoundingClientRect(), r = document.createRange(); r.selectNodeContents(el.children[1]); const t = r.getBoundingClientRect(); return { l: Math.min(f.left, t.left), r: Math.max(f.right, t.right), t: f.top, b: t.bottom, who: el.textContent }; }));
    const [top, bottom] = await o.page.evaluate(() => [document.querySelector('.cluster-top').getBoundingClientRect().bottom, document.querySelector('.card').getBoundingClientRect().top]);
    boxes.forEach((a, i) => {
      assert.ok(a.l >= 0 && a.t >= top && a.b <= bottom, `${a.who} is off the map`);
      boxes.slice(0, i).forEach(b => assert.ok(a.l >= b.r || b.l >= a.r || a.t >= b.b || b.t >= a.b, `${a.who} lies on ${b.who}`));
    });
  }));

  test(`${where}: Escape goes back one step at a time`, () => on(phone, async o => {
    await o.cluster('Heavy'); await o.pick('Poppy');
    await o.page.locator('#clusterPick').waitFor();
    await o.page.keyboard.press('Escape'); assert.equal(await o.page.isVisible('#clusterPick'), false); assert.ok(await o.page.isVisible('#clusterBack'));
    await o.page.click('#clusterAdd'); await o.page.keyboard.press('Escape'); assert.equal(await o.page.getAttribute('#clusterAdd', 'aria-pressed'), 'false');
    await o.page.keyboard.press('Escape'); assert.ok(await o.page.isVisible('#clusterAll'));
    await o.page.keyboard.press('Escape'); assert.equal(await o.page.isVisible('#clusters'), false);
  }));
}

test('playing a cluster plays everybody once before anyone again, and only chosen songs', () => on(false, async o => {
  await o.cluster('Heavy'); await o.page.click('#clusterPlay');
  await o.until(async () => (await o.state()).playing_cluster, 'Heavy evenings');
  const heard = [(await o.state()).playing.artist];
  for (let i = 1; i < 8; i++) { await o.page.click('#skip'); heard.push((await o.state()).playing.artist); }
  assert.deepEqual([...heard].sort(), [...EVENING].sort());
  await o.page.click('#clusterBack'); await o.page.click('#clusterList button:has-text("One and")'); await o.page.click('#clusterPlay');
  await o.until(async () => (await o.state()).playing_cluster, 'One and a half');
  const songs = new Set();
  for (let i = 0; i < 6; i++) { const { playing } = await o.state(); assert.ok(['Poppy', 'Maphra'].includes(playing.artist), playing.artist); if (playing.artist === 'Poppy') songs.add(playing.title); await o.page.click('#skip'); }
  assert.deepEqual([...songs], ['new way out']);
}));

test('play next, remove and a suggestion', () => on(true, async o => {
  await o.cluster('Heavy'); await o.page.click('#clusterPlay');
  await o.until(async () => (await o.state()).playing_cluster, 'Heavy evenings');
  const { up_next, playing } = await o.state(), other = EVENING.find(n => n !== up_next[0] && n !== playing.artist);
  await o.pick(other); await o.page.click('#clusterNext');
  await o.until(async () => (await o.state()).up_next[0], other);
  await o.until(() => o.page.locator('.star:has(em)').evaluateAll(l => l.map(el => el.children[0].getAttribute('aria-label').split(',')[0])), [other]);
  await o.page.click('#skip');
  assert.equal((await o.state()).playing.artist, other);
  assert.equal((await o.state()).playing_cluster, 'Heavy evenings');
  const gone = EVENING.find(n => n !== other);
  await o.pick(gone); await o.page.click('#clusterDrop');
  await o.until(() => o.page.textContent('#clusterCount'), '7 artists');
  assert.ok(!(await o.saved(0)).list.some(a => a.name === gone));
  const ghost = o.page.locator('.star.ghost').first(), name = await ghost.textContent();
  await ghost.locator('.face').click();
  await o.until(() => o.page.textContent('#clusterCount'), '8 artists');
  assert.ok((await o.names()).includes(name));
}));

for (const size of [{ width: 390, height: 660 }, { width: 740, height: 340 }]) test(`whoever is tapped is never behind the bars, at ${size.width} by ${size.height}`, () => on(true, async o => {
  await o.cluster('Heavy');
  for (const name of EVENING) {
    await o.pick(name); await o.page.waitForTimeout(400);
    const [star, bars] = await o.page.evaluate(() => [document.querySelector('.star.picked .face').getBoundingClientRect(), document.querySelector('#clusterPick').getBoundingClientRect()].map(r => ({ top: r.top, bottom: r.bottom })));
    assert.ok(star.bottom <= bars.top && star.top >= 40, `${name}: ${JSON.stringify([star, bars])}`);
    await o.page.keyboard.press('Escape'); await o.page.waitForTimeout(350);
  }
}, undefined, size));

test('songs: chosen from the row, added by search, and kept after a reload', () => on(true, async o => {
  await o.cluster('Heavy'); await o.pick('Poppy');
  await o.page.click('#clusterTracks button:has-text("new way out")');
  await o.until(() => o.page.textContent('#clusterCount'), '8 artists, 1 chosen song');
  assert.equal(await o.page.locator('#clusterTracks [aria-pressed=true]').textContent(), 'new way out');
  assert.ok(await o.page.locator('.star small').evaluate(el => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; }), 'the song under the name runs off the screen');
  await o.page.click('#clusterDrop'); await o.until(() => o.page.textContent('#clusterCount'), '7 artists');
  await o.page.click('#clusterAdd'); await o.page.fill('#words', 'new way'); await o.page.click('#ideas li');
  await o.until(() => o.page.textContent('#clusterCount'), '8 artists, 1 chosen song');
  assert.deepEqual((await o.saved(0)).list.find(a => a.name === 'Poppy').songs, ['new way out']);
  await o.page.reload(); await o.page.locator('#wave').waitFor(); await o.cluster('Heavy');
  assert.equal(await o.page.textContent('#clusterCount'), '8 artists, 1 chosen song');
}));

test('a new cluster can hold only songs of one artist, and plays them', () => on(false, async o => {
  await o.list(); await o.page.click('#clusterFresh');
  assert.ok(await o.page.isVisible('#clusterEmpty'));
  assert.equal(await o.page.isVisible('#clusterPlay'), false);
  await o.page.fill('#words', 'First Song by Spiritbox'); await o.page.keyboard.press('Enter');
  await o.until(() => o.page.textContent('#clusterCount'), '1 artist, 1 chosen song');
  await o.page.fill('#words', 'Second Song by Spiritbox'); await o.page.keyboard.press('Enter');
  await o.until(() => o.page.textContent('#clusterCount'), '1 artist, 2 chosen songs');
  await o.page.click('#clusterPlay');
  await o.until(async () => (await o.state()).playing_cluster, 'My cluster');
  const heard = [];
  for (let i = 0; i < 4; i++) { heard.push((await o.state()).playing.title); await o.page.click('#skip'); }
  assert.notEqual(heard[0], heard[1]); assert.deepEqual([...new Set(heard)].sort(), ['First Song', 'Second Song']);
}));

test('the song playing goes into a cluster from the large player', () => on(false, async o => {
  const { playing } = await o.state();
  await o.page.click('#wave'); await o.page.click('.card .song'); await o.page.click('#bigInto');
  await o.page.click('#clusterIntoList button:has-text("New cluster")');
  await o.until(async () => ((await o.saved(2)) || {}).name, 'My cluster');
  const [a] = (await o.saved(2)).list;
  assert.deepEqual([a.name, a.songs], [playing.artist, [playing.title]]);
}));

test('renaming, queueing, stopping and deleting', () => on(false, async o => {
  await o.cluster('Heavy'); await o.page.fill('#clusterName', 'Loud'); await o.page.keyboard.press('Enter');
  assert.equal((await o.saved(0)).name, 'Loud');
  await o.page.click('#clusterMore'); await o.page.click('#clusterQueue');
  assert.equal((await o.state()).queue[0].title, 'Loud');
  assert.match(await o.page.textContent('#says'), /Added “Loud”/); assert.ok(await o.page.isVisible('#says'));
  await o.page.click('#clusterPlay'); await o.until(async () => (await o.state()).playing_cluster, 'Loud');
  await o.page.click('#clusterMore'); await o.page.click('#clusterStop');
  assert.equal((await o.state()).playing_cluster, null);
  await o.page.click('#clusterMore'); await o.page.click('#clusterDelete');
  assert.deepEqual(await o.page.locator('#clusterList b').allTextContents(), ['One and a half', 'Favorites']);
}));

test('the agent makes, changes and plays clusters with songs', () => on(false, async o => {
  const made = await o.tool({ action: 'make', cluster: 'Mix', artists: ['Spiritbox'], songs: [{ title: 'new way out', artist: 'Poppy' }] });
  assert.deepEqual(made.artists, [{ name: 'Spiritbox', songs: 'any' }, { name: 'Poppy', songs: ['new way out'] }]);
  assert.deepEqual((await o.tool({ action: 'remove', cluster: 'Mix', songs: [{ title: 'new way out', artist: 'Poppy' }] })).artists.map(a => a.name), ['Spiritbox']);
  assert.match((await o.tool({ action: 'play', cluster: 'Mix' })).error, /two artists or two songs/);
  assert.equal((await o.tool({ action: 'add', cluster: 'Mix', artists: ['Maphra'] })).artists.length, 2);
  assert.equal((await o.tool({ action: 'play', cluster: 'Mix' })).playing, true);
  assert.match((await o.tool({ action: 'show', cluster: 'Nope' })).error, /No cluster called/);
}));

test('no clusters yet, and a new one grown around an artist', () => on(true, async o => {
  await o.list(); assert.match(await o.page.textContent('#clusterList'), /No clusters yet/);
  await o.page.click('#clusterNew'); await o.page.locator('.star:not(.ghost)').first().waitFor();
  assert.ok((await o.saved(0)).list.length >= 5);
}, {}));

/* Plays n songs from here and gives back what was heard, this one first */
const hear = async (o, n) => { const out = []; for (let i = 0; i < n; i++) { const { playing } = await o.state(); out.push(`${playing.title} / ${playing.artist}`); if (i < n - 1) await o.page.evaluate(() => window.MUSIC.do('control', { action: 'skip' })); } return out; };

test('showing an artist leaves the clusters and flies there', () => on(true, async o => {
  await o.list();
  const got = await o.page.evaluate(() => window.MUSIC.do('show_artist', { artist: 'Poppy' }));
  assert.equal(got.shown, 'Poppy');
  assert.equal(await o.page.isVisible('#clusters'), false);
  await o.list(); await o.page.evaluate(() => window.MUSIC.do('wormhole', {}));
  assert.equal(await o.page.isVisible('#clusters'), false);
}));

test('a cluster plays only its chosen songs, also while something waits in the queue', () => on(false, async o => {
  await o.page.evaluate(() => window.MUSIC.do('queue', { action: 'add', artist: 'Cannons' }));
  await o.tool({ action: 'play', cluster: 'Two' });
  const [first, queued, ...rest] = await hear(o, 6);
  assert.match(first, /^(Malphas|Circle With Me) /); assert.match(queued, /Cannons$/);
  rest.forEach(s => assert.match(s, /^(Malphas|Circle With Me) /));
}, { clusters: [{ name: 'Two', tone: 0, list: [{ name: 'Future Palace', songs: ['Malphas'] }, { name: 'Maphra', songs: ['Circle With Me'] }] }] }));

test('the song that is on counts as heard, and so does everything before a change', () => on(false, async o => {
  const { playing } = await o.state();
  await o.tool({ action: 'make', cluster: 'Songs', songs: [playing.title, 'Second', 'Third'].map(title => ({ title, artist: playing.artist })), play: true });
  assert.deepEqual(await hear(o, 2), [`${playing.title} / ${playing.artist}`, `Second / ${playing.artist}`]);
  await o.tool({ action: 'add', cluster: 'Songs', songs: [{ title: 'Fourth', artist: playing.artist }] });
  assert.deepEqual((await hear(o, 4)).map(s => s.split(' / ')[0]), ['Second', 'Third', 'Fourth', playing.title]);
}, {}));

test('typed requests keep songs and artists apart', () => on(false, async o => {
  const ask = text => o.page.evaluate(t => window.MUSIC.ask(t), text), poppy = { name: 'Poppy', songs: 'any' }, flames = { name: 'Future Palace', songs: ['Flames'] };
  const now1 = async cluster => (await o.tool({ action: 'show', cluster })).artists;
  await ask('make a cluster with Flames by Future Palace called Mix');
  assert.deepEqual(await now1('Mix'), [flames]);
  await ask('add Maphra, new way out by Poppy to my Mix cluster');
  assert.deepEqual(await now1('Mix'), [flames, { name: 'Maphra', songs: 'any' }, { name: 'Poppy', songs: ['new way out'] }]);
  await ask('make a cluster with Flames by Future Palace and Poppy called Both');
  assert.deepEqual(await now1('Both'), [flames, poppy]);
}, {}));

test('changing a cluster that was never opened', () => on(false, async o => {
  const names = async input => (await o.tool({ cluster: 'Heavy evenings', ...input })).artists.map(a => a.name);
  assert.deepEqual(await names({ action: 'add', artists: ['Bad Omens'] }), EVENING);
  assert.deepEqual(await names({ action: 'remove', artists: ['Bad Omens'] }), EVENING.filter(n => n !== 'Bad Omens'));
  /* somebody the book of names doesn't have can still be taken out */
  assert.deepEqual((await o.tool({ action: 'remove', cluster: 'Odd', artists: ['Nobody Knows Them 123'] })).artists.map(a => a.name), ['Poppy', 'Maphra']);
}, { clusters: [clusters[0], { name: 'Odd', tone: 1, list: [{ name: 'Poppy' }, { name: 'Nobody Knows Them 123' }, { name: 'Maphra' }] }] }));

test('an artist whose songs the mockup doesn’t know goes in without a made-up song', () => on(false, async o => {
  await o.page.evaluate(() => window.MUSIC.do('play_artist', { artist: 'Radiohead' }));
  await o.page.click('#wave'); await o.page.click('.card .song'); await o.page.click('#bigInto'); await o.page.click('#clusterIntoList button:has-text("New cluster")');
  await o.until(async () => ((await o.saved(0)) || { list: [] }).list.map(a => [a.name, a.songs || 'any']), [['Radiohead', 'any']]);
}, { clusters: [] }));

test('a spoken name goes into the open cluster while you are adding', () => on(false, async o => {
  /* dictation only exists inside claude.ai, so the test stands in for the microphone */
  await o.page.addInitScript(() => {
    const on1 = {}, ears = { onPartial(f) { on1.partial = f; }, onFinal(f) { on1.final = f; }, onState(f) { on1.state = f; }, start: async () => { on1.final({ text: 'Poppy' }); }, stop: async () => { on1.state({ state: 'idle' }); } };
    window.claude = { use: async name => (name === 'dictation' ? ears : null) };
  });
  await o.page.reload(); await o.list(); await o.page.click('#clusterFresh'); await o.page.click('#mic');
  await o.until(() => o.page.textContent('#clusterCount'), '1 artist');
  assert.deepEqual(await o.names(), ['Poppy']);
  assert.equal(await o.page.getAttribute('#words', 'placeholder'), 'Song or artist to add');
}, {}));

const MIXED = [{ name: 'Mixed', tone: 0, list: [{ name: 'Ad Infinitum', songs: ['Outer Space', 'Regicide'] }, { name: 'Future Palace', albums: [{ title: 'Run', songs: ['Flames', 'Run, song 2'] }] }, { name: 'Spiritbox' }] }];
const alone = async o => { await o.page.click('#clusterMore'); await o.page.click('#clusterOnly'); };

for (const phone of [true, false]) test(`only this cluster, on a ${phone ? 'phone' : 'computer'}: albums circle their artist, with a line to each song`, () => on(phone, async o => {
  await o.cluster('Mixed'); await o.page.locator('.star.ghost').first().waitFor();
  assert.equal(await o.page.locator('.disc').count(), 0);
  await alone(o);
  await o.until(() => o.page.locator('.star.song span').allTextContents().then(l => l.sort()), ['Outer Space', 'Regicide']);
  /* Outer Space is on Abyss, Regicide is a single, and Run is in as a whole album */
  assert.equal(await o.page.locator('.disc').count(), 3);
  assert.deepEqual(await o.page.locator('.disc span').allTextContents(), ['Run']);
  assert.equal(await o.page.locator('.star.ghost').count(), 0);
  assert.equal(await o.page.locator('#skyDots').evaluate(el => getComputedStyle(el).visibility), 'hidden');
  /* every line runs from an album to a song */
  const [lines, discs, songs] = await o.page.evaluate(() => { const mid = el => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }; return [document.querySelector('.spokes').getAttribute('d').split('M').slice(1).map(l => l.split('L').map(p => p.split(' ').map(Number))), [...document.querySelectorAll('.disc img')].map(mid), [...document.querySelectorAll('.star.song .face')].map(mid)]; });
  const near = (p, l) => l.some(q => Math.hypot(p[0] - q[0], p[1] - q[1]) < 2);
  assert.equal(lines.length, 2); lines.forEach(([a, b]) => { assert.ok(near(a, discs)); assert.ok(near(b, songs)); });
  await alone(o);
  assert.equal(await o.page.locator('.disc').count(), 0);
  assert.equal(await o.page.locator('#skyDots').evaluate(el => getComputedStyle(el).visibility), 'visible');
}, { clusters: MIXED }));

test('the albums really move, and stop for people who asked for less motion', () => on(false, async o => {
  const where = () => o.page.locator('.disc').first().evaluate(el => el.style.transform);
  await o.cluster('Mixed'); await alone(o);
  const calm = await where(); await o.page.waitForTimeout(400); assert.equal(await where(), calm);
  await o.page.emulateMedia({ reducedMotion: 'no-preference' }); await alone(o); await alone(o);
  const first = await where(); await o.page.waitForTimeout(600); assert.notEqual(await where(), first);
}, { clusters: MIXED }));

test('an album goes in from the album list, from its artist and by typing, and plays only its songs', () => on(false, async o => {
  await o.cluster('Mixed'); await o.pick('Ad Infinitum');
  await o.page.click('#clusterTracks button:has(img):has-text("Abyss")');
  await o.until(() => o.page.textContent('#clusterCount'), '3 artists, 2 albums, 1 chosen song');
  await o.page.keyboard.press('Escape'); await o.page.click('#clusterAdd'); await o.page.fill('#words', 'album Eternal Blue by Spiritbox'); await o.page.keyboard.press('Enter');
  await o.until(async () => /Any song by Spiritbox/.test(await o.page.textContent('#says')), true);
  await o.page.fill('#words', 'Sempiternal'); await o.page.click('#ideas li:has-text("album")');
  await o.until(async () => ((await o.saved(0)).list.find(a => a.name === 'Bring Me The Horizon') || { albums: [] }).albums.map(d => d.title), ['Sempiternal']);
  await o.page.keyboard.press('Escape'); await o.page.keyboard.press('Escape'); await o.page.keyboard.press('Escape'); await o.page.keyboard.press('Escape');
  await o.page.evaluate(() => window.MUSIC.do('albums', { artist: 'Poppy', album: 'Negative Spaces' })); await o.page.click('#albumInto'); await o.page.click('#clusterIntoList button:has-text("New cluster")');
  await o.until(async () => ((await o.saved(1)) || { list: [{ albums: [] }] }).list[0].albums.map(d => d.title), ['Negative Spaces']);
  await o.tool({ action: 'play', cluster: 'My cluster' });
  const heard = await hear(o, 8); assert.equal(new Set(heard).size, 8);
  heard.forEach(s => assert.match(s, /^(Negative Spaces, song \d|new way out) \/ Poppy$/));
}, { clusters: MIXED }));

test('the agent and typed requests handle albums and the view', () => on(false, async o => {
  const made = await o.tool({ action: 'make', cluster: 'Mix', artists: ['Spiritbox'], albums: [{ title: 'Abyss', artist: 'Ad Infinitum' }], songs: [{ title: 'new way out' }], view: 'alone' });
  assert.deepEqual(made.artists, [{ name: 'Spiritbox', songs: 'any' }, { name: 'Poppy', songs: ['new way out'] }, { name: 'Ad Infinitum', songs: [], albums: ['Abyss'] }]);
  assert.equal(await o.page.locator('.disc').count(), 2);
  await o.page.evaluate(() => window.MUSIC.ask('show the cluster in the galaxy')); assert.equal(await o.page.locator('.disc').count(), 0);
  await o.page.evaluate(() => window.MUSIC.ask('show only this cluster')); assert.equal(await o.page.locator('.disc').count(), 2);
  await o.page.evaluate(() => window.MUSIC.ask('remove the album Abyss from the Mix cluster'));
  await o.until(() => o.names(), ['Poppy', 'Spiritbox', 'new way out']);
  assert.match((await o.tool({ action: 'add', cluster: 'Mix', albums: [{ title: 'No Such Album Anywhere', artist: 'Poppy' }] })).error, /don’t know an album/);
}, { clusters: [] }));

test('a cluster with more songs than fit scrolls, and the last song can be reached', () => on(true, async o => {
  await o.cluster('Big'); await alone(o); await o.page.locator('.star.song').first().waitFor();
  const [tall, seen] = await o.page.locator('#clusterStage').evaluate(el => { el.scrollTop = 1e6; return [el.scrollHeight, el.clientHeight]; });
  assert.ok(tall > seen);
  const [low, card] = await o.page.evaluate(() => [Math.max(...[...document.querySelectorAll('.star p')].map(el => el.getBoundingClientRect().bottom)), document.querySelector('.card').getBoundingClientRect().top]);
  assert.ok(low <= card, `${low} is under the player at ${card}`);
}, { clusters: [{ name: 'Big', tone: 0, list: EVENING.map((name, i) => ({ name, songs: Array.from({ length: 5 }, (_, k) => `Song ${i}-${k}`) })) }] }));

test('a song stays a song and an album an album, whatever they are called', () => on(false, async o => {
  const add = async input => (await o.tool({ action: 'add', cluster: 'Mix', ...input }));
  await o.tool({ action: 'make', cluster: 'Mix', artists: ['Spiritbox', 'Maphra'] });
  await add({ songs: [{ title: 'Negative Spaces', artist: 'Poppy' }] });
  await add({ songs: [{ title: 'Album of the Year', artist: 'Bad Omens' }] });
  const { list } = await o.saved(0), of = n => { const { songs, albums } = list.find(x => x.name === n); return [songs, albums]; };
  assert.deepEqual(of('Poppy'), [['Negative Spaces'], undefined]); assert.deepEqual(of('Bad Omens'), [['Album of the Year'], undefined]);
  assert.match((await add({ albums: [{ title: 'Cannons' }] })).error || '', /album called “Cannons”/);
  assert.equal((await o.saved(0)).list.length, 4);
  const left = await o.tool({ action: 'remove', cluster: 'Mix', songs: [{ title: 'Album of the Year', artist: 'Bad Omens' }] });
  assert.deepEqual(left.artists.map(a => a.name), ['Spiritbox', 'Maphra', 'Poppy']);
}, { clusters: [] }));

test('song buttons answer at once while the albums are still on their way', () => on(false, async o => {
  await o.page.route('**/map/a*.js', () => {});
  await o.cluster('Heavy'); await o.pick('Ad Infinitum');
  const chip = o.page.locator('#clusterTracks button:has-text("Regicide")');
  await chip.click(); await o.until(() => chip.getAttribute('aria-pressed'), 'true');
  await chip.click(); await o.until(() => chip.getAttribute('aria-pressed'), 'false');
}));

for (const [name, size] of [['a phone on its side', { width: 740, height: 340 }], ['a phone', { width: 390, height: 660 }], ['a computer', { width: 1280, height: 640 }]]) test(`what scrolls in the view of only a cluster never covers the player: ${name}`, () => on(name !== 'a computer', async o => {
  await o.cluster('Big'); await alone(o); await o.page.locator('.star.song').first().waitFor();
  const { card, end } = await o.page.evaluate(() => { const s = document.querySelector('#clusterStage'), r = s.getBoundingClientRect(), under = parseFloat(getComputedStyle(s).getPropertyValue('--under')); return { card: document.querySelector('.card').getBoundingClientRect().top, end: r.bottom - under }; });
  assert.ok(end <= card, `it ends at ${end}, the player starts at ${card}`); assert.ok(card - end < 24);
}, { clusters: [{ name: 'Big', tone: 0, list: EVENING.map((name, i) => ({ name, songs: Array.from({ length: 5 }, (_, k) => `Song ${i}-${k}`) })) }] }, size));
