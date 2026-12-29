'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
/* the file belongs in a page: it puts what it makes on window */
const window = {};
vm.runInThisContext(`(window => {${fs.readFileSync(path.join(__dirname, '..', 'app', 'ui', 'cluster.js'), 'utf8')}\n})`)(window);
const C = window.Clusters, who = (id, songs) => ({ id, name: `Artist ${id}`, album: '', ...(songs ? { songs } : {}) });

test('what was saved comes back, without anything broken', () => {
  const saved = [
    { name: 'Good', tone: 2, list: [{ id: 5, name: 'Poppy', album: 'Zig', songs: ['new way out', '', 7] }, { name: 'Maphra', songs: [] }, null, { id: 3 }] },
    { name: 'No list' }, null, { name: 'Odd color', tone: 99, list: [] }
  ];
  const got = C.tidy(saved, 20);
  assert.deepEqual(got[0], { name: 'Good', tone: 2, list: [{ id: 5, name: 'Poppy', album: 'Zig', songs: ['new way out'] }, { id: undefined, name: 'Maphra', album: '' }] });
  assert.equal(got.length, 2);
  assert.ok(C.TONES[got[1].tone]);
  assert.equal(C.tidy(saved, 1).length, 1);
  for (const bad of [null, undefined, 'x', {}, 4]) assert.deepEqual(C.tidy(bad, 20), []);
});

test('clusters from before songs existed still load as any song', () => {
  assert.equal('songs' in C.tidy([{ name: 'Old', list: [{ id: 1, name: 'A', album: '' }] }], 20)[0].list[0], false);
});

test('a new cluster gets a color no other one has', () => {
  assert.equal(C.toneFor([]), 0);
  assert.equal(C.toneFor([{ tone: 0 }, { tone: 1 }, { tone: 3 }]), 2);
  assert.equal(C.toneFor(C.TONES.map((_, tone) => ({ tone })).concat({ tone: 0 })), 1);
});

test('artists, songs and both go in', () => {
  const list = [];
  assert.equal(C.put(list, who(1)), '');
  assert.equal(C.put(list, who(2, ['One'])), '');
  assert.equal(C.put(list, who(2, ['Two', 'one'])), '');
  assert.deepEqual(list.map(o => o.songs), [undefined, ['One', 'Two']]);
  assert.match(C.put(list, who(1)), /already in it/);
  assert.match(C.put(list, who(1, ['One'])), /Any song by Artist 1 can already play/);
  assert.match(C.put(list, who(2, ['TWO'])), /already in it/);
  assert.equal(C.put(list, who(2)), '');
  assert.equal('songs' in list[1], false);
});

test('a cluster stops at 12 artists and 20 songs each', () => {
  const list = [];
  for (let i = 0; i < C.MOST_IN; i++) assert.equal(C.put(list, who(i)), '');
  assert.match(C.put(list, who(99)), /No room/);
  assert.equal(list.length, 12);
  const songs = Array.from({ length: 20 }, (_, i) => `Song ${i}`), one = [who(1, songs)];
  assert.match(C.put(one, who(1, ['One more'])), /No room/);
  assert.equal(one[0].songs.length, 20);
});

test('taking out the last song takes out the artist', () => {
  const list = [who(1, ['A', 'B']), who(2)];
  assert.equal(C.take(list, who(1, ['a'])), '');
  assert.deepEqual(list[0].songs, ['B']);
  assert.match(C.take(list, who(1, ['A'])), /isn’t in it/);
  assert.equal(C.take(list, who(1, ['B'])), '');
  assert.deepEqual(list.map(o => o.id), [2]);
  assert.match(C.take(list, who(2, ['Any'])), /isn’t in it/);
  assert.equal(C.take(list, who(2)), '');
  assert.match(C.take(list, who(2)), /isn’t in it/);
});

test('song buttons: the first makes it only that song, the last off makes it any song', () => {
  const o = who(1);
  assert.deepEqual(C.flip(o, 'A').songs, ['A']);
  assert.deepEqual(C.flip(o, 'B').songs, ['A', 'B']);
  assert.deepEqual(C.flip(o, 'A').songs, ['B']);
  assert.equal('songs' in C.flip(o, 'B'), false);
});

test('two artists or two songs are enough to play', () => {
  assert.equal(C.ready([]), false);
  assert.equal(C.ready([who(1)]), false);
  assert.equal(C.ready([who(1, ['A'])]), false);
  assert.equal(C.ready([who(1, ['A', 'B'])]), true);
  assert.equal(C.ready([who(1), who(2)]), true);
});

test('the count says what is in it', () => {
  assert.equal(C.count([]), 'Empty');
  assert.equal(C.count([who(1)]), '1 artist');
  assert.equal(C.count([who(1), who(2, ['A'])]), '2 artists, 1 chosen song');
  assert.equal(C.count([who(1, ['A', 'B']), who(2, ['A'])]), '2 artists, 3 chosen songs');
  assert.deepEqual([who(1), who(1, ['A']), who(1, ['A', 'B'])].map(C.songsIn), ['', 'A', '2 songs']);
});

test('everything plays once before anything comes again', () => {
  const r = C.round(new Map([['a', ['1', '2']], ['b', null]]));
  assert.deepEqual([r.left('a'), r.left('b')], [2, 1]);
  r.played('a', '1'); r.played('b', 'x');
  assert.deepEqual([r.left('a'), r.left('b'), r.next('a'), r.next('b')], [1, 0, '2', null]);
  r.played('stranger', 'x');
  assert.equal(r.left('a'), 1);
  r.played('a', '2');
  assert.deepEqual([r.left('a'), r.left('b')], [2, 1]);
  /* someone out of turn starts a new round */
  r.played('b', 'x'); r.played('b', 'y');
  assert.deepEqual([r.left('a'), r.left('b')], [2, 0]);
});

test('chosen songs come in turn, and never twice in a row', () => {
  const r = C.round(new Map([['a', ['1', '2', '3']]])), heard = [];
  r.played('a', '3');
  for (let i = 0; i < 5; i++) { heard.push(r.next('a')); r.played('a', r.next('a')); }
  assert.deepEqual(heard, ['1', '2', '3', '1', '2']);
  assert.equal(r.next('a', ['3']), '1', 'what waits in the queue is left out');
});

test('changing a cluster while it plays keeps what was heard', () => {
  const r = C.round(new Map([['a', ['1', '2']], ['b', null], ['c', null]]));
  r.played('a', '1'); r.played('b', 'x');
  const s = C.round(new Map([['a', ['1', '2', '3']], ['b', null], ['d', null]]), r);
  assert.deepEqual(['a', 'b', 'd'].map(s.left), [2, 0, 1]);
  assert.equal(s.next('a'), '2');
  /* nothing left after the change: a new round */
  assert.deepEqual([C.round(new Map([['b', null]]), r).left('b')], [1]);
});

test('artists the map has no number for are told apart by name', () => {
  const list = [{ name: 'A', album: '' }, { name: 'B', album: '' }];
  assert.equal(C.put(list, { name: 'C' }), '');
  assert.equal(C.take(list, { name: 'B' }), '');
  assert.deepEqual(list.map(o => o.name), ['A', 'C']);
});

test('the web joins everyone to the most alike one already in it', () => {
  const got = C.web([who(1), who(2), who(3)], [[0, 0, 0], [9, 0, 0], [5, 0, 0]]);
  assert.deepEqual(got.map(o => [o.id, o.up]), [[1, undefined], [3, 0], [2, 1]]);
  assert.deepEqual(C.web([], []), []);
});

/* ---------- Where everyone goes ---------- */

const PHONE = { l: 4, r: 386, t: 68, b: 576 }, COMPUTER = { l: 214, r: 1066, t: 72, b: 660 };
const some = seed => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const web = (n, rnd) => Array.from({ length: n - 1 }, (_, i) => [i + 1, Math.floor(rnd() * (i + 1))]);
const clash = (boxes, at) => boxes.some((o, i) => boxes.some((p, j) => j < i && (o.w + p.w) / 2 - Math.abs(at[i][0] - at[j][0]) > 2 && Math.min(at[i][1] + o.down, at[j][1] + p.down) - Math.max(at[i][1] - o.up, at[j][1] - p.up) > 2));

test('nobody lies on anybody else or outside the screen, with 1 to 12 artists', () => {
  for (const [area, w, up, down] of [[PHONE, 88, 31, 68], [COMPUTER, 140, 40, 76]]) for (let n = 1; n <= 12; n++) for (const seed of [3, 71, 905]) {
    const rnd = some(seed), boxes = Array.from({ length: n }, () => ({ w: w - rnd() * 20, up, down: down - rnd() * 15 })), at = C.spread(boxes, web(n, rnd), area);
    assert.equal(at.length, n);
    assert.equal(clash(boxes, at), false, `${n} artists, seed ${seed}: ${JSON.stringify(at)}`);
    at.forEach(([x, y], i) => assert.ok(x - boxes[i].w / 2 >= area.l - 2 && x + boxes[i].w / 2 <= area.r + 2 && y - up >= area.t - 2 && y + boxes[i].down <= area.b + 2, `${n} artists, seed ${seed}: number ${i} is outside`));
  }
});

test('the same cluster is always drawn the same way', () => {
  const boxes = Array.from({ length: 8 }, () => ({ w: 88, up: 31, down: 60 })), ties = web(8, some(5));
  assert.deepEqual(C.spread(boxes, ties, PHONE), C.spread(boxes, ties, PHONE));
});

test('with eight artists, lines hardly ever cross each other or run over somebody', () => {
  let bad = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const rnd = some(seed * 97), boxes = Array.from({ length: 8 }, () => ({ w: 88, up: 31, down: 60 })), ties = web(8, rnd), at = C.spread(boxes, ties, PHONE);
    bad += C.crossings(at, ties) + C.covered(boxes, at, ties);
  }
  assert.ok(bad <= 30, `${bad} in 30 clusters`);
});

test('which part of a line lies in a box', () => {
  const box = { l: 0, r: 10, t: 0, b: 10 };
  assert.deepEqual(C.within([-10, 5], [10, 5], box), [0.5, 1]);
  assert.deepEqual(C.within([5, 5], [5, 20], box), [0, 1 / 3]);
  assert.equal(C.within([-10, 20], [10, 20], box), null);
  assert.equal(C.crossings([[0, 0], [2, 2], [0, 2], [2, 0]], [[0, 1], [2, 3]]), 1);
  assert.equal(C.crossings([[0, 0], [2, 2], [3, 0], [4, 0]], [[0, 1], [2, 3]]), 0);
});

test('someone whose place says nothing hangs on the first, whoever is nearby', () => {
  const got = C.web([who(1), who(2), who(3), who(4)], [[0, 0, 0], [0.5, 0, 0], null, [0.6, 0, 0]]);
  assert.deepEqual(got.map(o => [o.id, o.up]), [[1, undefined], [2, 0], [4, 1], [3, 0]]);
  assert.equal(got[3].d, 1);
  assert.equal(C.apart(null, null), 1);
  assert.equal(C.apart([0, 3, 0], [4, 0, 0]), 5);
});

/* ---------- Whole albums, and a cluster by itself ---------- */

const RUN = { title: 'Run', songs: ['Flames', 'Run, song 2'] }, SKY = { title: 'Sky', songs: ['Blue'] };

test('artists, albums and songs go in together, in any mix', () => {
  const list = [];
  for (const o of [who(1), { ...who(2), albums: [RUN] }, who(3, ['One']), { ...who(4, ['One']), albums: [SKY] }]) assert.equal(C.put(list, o), '');
  assert.deepEqual(list.map(C.playable), [null, RUN.songs, ['One'], ['One', 'Blue']]);
  assert.equal(C.count(list), '4 artists, 2 albums, 2 chosen songs');
  assert.deepEqual(list.map(C.songsIn), ['', 'Run', 'One', '1 album, 1 song']);
  assert.match(C.put(list, { ...who(2), albums: [RUN] }), /“Run” is already in it/);
  assert.match(C.put(list, who(2, ['flames'])), /already in it/, 'a song on an album that is in');
  assert.match(C.put(list, { ...who(1), albums: [RUN] }), /Any song by Artist 1/);
  assert.equal(C.put(list, { ...who(3), albums: [{ title: 'Ones', songs: ['One', 'Two'] }] }), '');
  assert.equal('songs' in list[2], false, 'the song is on the album now');
  assert.equal(C.put(list, who(2)), '');
  assert.equal(C.playable(list[1]), null);
});

test('taking albums and their songs out', () => {
  const list = [{ ...who(1, ['One']), albums: [{ ...RUN }, { ...SKY }] }];
  assert.equal(C.take(list, { ...who(1), albums: [{ title: 'sky' }] }), '');
  assert.match(C.take(list, { ...who(1), albums: [SKY] }), /“Sky” isn’t in it/);
  /* a song off an album leaves the others of it */
  assert.equal(C.take(list, who(1, ['Flames'])), '');
  assert.deepEqual([list[0].songs, list[0].albums], [['One', 'Run, song 2'], undefined]);
  assert.equal(C.take(list, who(1, ['One', 'Run, song 2'])), '');
  assert.equal(list.length, 0);
});

test('album buttons turn a whole album on and off, and one album is enough to play', () => {
  const o = who(1, ['Flames']);
  C.flipAlbum(o, RUN);
  assert.deepEqual([o.songs, o.albums], [undefined, [RUN]]);
  assert.equal(C.ready([o]), true);
  assert.equal(C.ready([{ ...who(1), albums: [SKY] }]), false);
  C.flipAlbum(o, RUN);
  assert.equal(C.chosen(o), false);
});

test('saved albums come back, without anything broken', () => {
  const [c] = C.tidy([{ name: 'A', list: [{ id: 1, name: 'X', albums: [RUN, { title: 'Empty', songs: [] }, null, { songs: ['a'] }] }] }], 20);
  assert.deepEqual(c.list, [{ id: 1, name: 'X', album: '', albums: [RUN] }]);
});

test('songs hang on the album they are on, and unknown albums share one', () => {
  const on = { a: 'Run', b: 'Sky', c: 'Sky', d: '', e: '' }, o = { ...who(1, ['a', 'b', 'c', 'd', 'e']), albums: [RUN] }, got = C.orbit(o, t => on[t]);
  assert.deepEqual(got.discs, [{ title: 'Run', whole: true }, { title: 'Sky', whole: false }, { title: '', whole: false }]);
  assert.deepEqual(got.songs.map(s => s.disc), [0, 1, 1, 2, 2]);
  const few = C.orbit(o, t => on[t], 3);
  assert.deepEqual([few.songs.length, few.more], [2, 3]);
  assert.equal(C.orbit(who(1, ['a', 'b', 'c']), () => '', 3).more, 0);
});

test('albums go around evenly, and come back after a full turn', () => {
  assert.ok(Math.abs(C.turnOf(1, 4, 0, 0) - Math.PI / 2) < 1e-9);
  assert.ok(Math.abs(C.turnOf(0, 1, 1, 2 * Math.PI / C.SPIN) - 1 - 2 * Math.PI) < 1e-9);
});

test('a cluster full of songs gets a taller area, and still nobody overlaps', () => {
  const boxes = [...Array.from({ length: 12 }, () => ({ w: 134, up: 66, down: 110 })), ...Array.from({ length: 40 }, () => ({ w: 90, up: 11, down: 56 }))];
  const ties = [...web(12, some(9)), ...Array.from({ length: 40 }, (_, i) => [12 + i, i % 12])], from = Date.now(), { at, b } = C.unroll(boxes, ties, PHONE);
  assert.ok(b > PHONE.b); assert.equal(C.clashing(boxes, at), false);
  assert.ok(Date.now() - from < 3000, `took ${Date.now() - from} ms`);
  assert.equal(C.clashing([boxes[0], boxes[1]], [[100, 100], [150, 100]]), true);
});

test('without room nothing is lost, and it says so', () => {
  const songs = (n, name) => Array.from({ length: n }, (_, i) => `${name} ${i}`), copy = o => JSON.parse(JSON.stringify(o));
  const full = { ...who(1, ['Hit']), albums: Array.from({ length: 6 }, (_, i) => ({ title: `Album ${i}`, songs: [`Song ${i}`] })) }, was = copy(full);
  assert.throws(() => C.flipAlbum(full, { title: 'Seventh', songs: ['Hit'] }), /holds 6 albums/); assert.deepEqual(full, was);
  const many = { ...who(1, songs(18, 'Single')), albums: [{ title: 'Long', songs: songs(8, 'Long') }] }, had = copy(many);
  assert.throws(() => C.flip(many, 'Long 3'), /No room/); assert.deepEqual(many, had);
  assert.match(C.take([many], who(1, ['Long 3'])), /No room/); assert.deepEqual(many, had);
  const twenty = who(1, songs(20, 'Single'));
  assert.throws(() => C.flip(twenty, 'One more'), /holds 20 songs/); assert.equal(twenty.songs.length, 20);
});

test('Favorites are always there, once, and hold more than other clusters', () => {
  const made = C.withFavorites([{ name: 'Mine', tone: 0, list: [] }]);
  assert.deepEqual(made.map(c => [c.name, !!c.fav]), [['Mine', false], ['Favorites', true]]);
  assert.equal(C.withFavorites(made), made);
  /* a cluster that already had that name becomes it, and keeps its place */
  assert.deepEqual(C.withFavorites([{ name: 'favorites', tone: 2, list: [who(1)] }, { name: 'Other', tone: 0, list: [] }]).map(c => [c.name, !!c.fav, c.list.length]), [['favorites', true, 1], ['Other', false, 0]]);
  const again = C.tidy([{ name: 'A', tone: 0, list: [] }, ...made, { name: 'Two', fav: true, list: [] }], 1);
  assert.deepEqual(again.map(c => [c.name, !!c.fav]), [['A', false], ['Favorites', true]]);
  const list = [], room = C.roomIn({ fav: true });
  for (let i = 0; i < room; i++) assert.equal(C.put(list, who(i), room), '');
  assert.match(C.put(list, who(99), room), /No room.*Favorites hold 30/);
});

test('a starred song is in Favorites only while it can play from there', () => {
  assert.equal(C.holds([], who(1), 'One'), false);
  assert.equal(C.holds([who(1, ['One'])], who(1), 'one'), true);
  assert.equal(C.holds([who(1, ['One'])], who(1), 'Two'), false);
  assert.equal(C.holds([who(1)], who(1), 'Two'), true);
  assert.equal(C.holds([who(2, ['One'])], who(1), 'One'), false);
});

test('clusters saved by the earlier version keep every artist, song and album', () => {
  const run = { album: 'Run', year: 2022, songs: ['Flames', 'Defeat'] }, many = Array.from({ length: 30 }, (_, i) => ({ id: i, name: `Artist ${i}` }));
  const got = C.tidy([
    { name: 'Favorites', star: true, mix: false, list: [{ id: 1, name: 'Future Palace', things: [{ song: 'Paradise', album: 'Escape' }, run, null] }, { id: 2, name: 'Poppy', song: 'new way out', album: 'Zig' }] },
    { name: 'Long', mix: true, list: many }
  ], 20);
  assert.deepEqual(got[0].list[0], { id: 1, name: 'Future Palace', album: '', songs: ['Paradise'], albums: [{ title: 'Run', songs: ['Flames', 'Defeat'] }] });
  assert.deepEqual(got[0].list[1].songs, ['new way out']);
  assert.deepEqual(got.map(c => [!!c.fav, c.list.length]), [[true, 2], [false, 30]]);
  assert.equal(C.withFavorites(got), got);
});

test('Favorites do not take the place of a cluster, and who the map does not know stays saved', () => {
  const saved = [{ name: 'Favorites', fav: true, list: [] }, ...Array.from({ length: 21 }, (_, i) => ({ name: `C${i}`, list: [], missing: i ? undefined : [{ name: 'Lost', songs: ['One'] }] }))];
  const got = C.tidy(saved, 20);
  assert.deepEqual([got.length, got[20].name], [21, 'C19']);
  assert.deepEqual(got[1].missing.map(o => [o.name, o.songs]), [['Lost', ['One']]]);
  assert.equal('missing' in got[2], false);
});
