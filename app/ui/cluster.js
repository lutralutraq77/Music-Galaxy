/* Clusters: playlists shaped like the galaxy. This file holds what doesn't need the page: what is in a cluster,
   which song of it comes next, and where everyone goes on the screen. app.js draws it.
   In a cluster, an artist is { id, name, album, songs, albums }. songs: single songs of theirs. albums: whole albums, each
   { title, songs, seconds }, seconds being how long each of those songs is, where that is known. With neither, any song of theirs
   can play. Otherwise only those songs and what is on those albums.
   mbid: their permanent ID, once it is known. A new map has new numbers.
   from: which recording of a single song is meant, where that is known: { title: { album, seconds } } */
(function () {
  'use strict';
  const MOST_IN = 12, MOST_FAVORITES = 30, MOST_SONGS = 20, MOST_ALBUMS = 6, TONES = ['244, 185, 138', '160, 205, 168', '160, 184, 236', '235, 160, 180', '196, 172, 234', '228, 206, 120'];
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v)), flat = s => s.toLowerCase().trim();
  const same = (list, title) => list.find(t => flat(t) === flat(title));

  /* ---------- What is in it ---------- */

  const texts = l => (Array.isArray(l) ? l.filter(t => typeof t === 'string' && t.trim()) : []);
  const discs = l => (Array.isArray(l) ? l.filter(d => d && typeof d.title === 'string' && d.title.trim()).map(d => disc(d.title, texts(d.songs), d.seconds)).filter(d => d.songs.length) : []);
  const disc = (title, songs, seconds) => ({ title, songs, ...(Array.isArray(seconds) && seconds.length === songs.length ? { seconds: seconds.map(s => (Number.isFinite(s) ? s : null)) } : {}) });
  /* Favorites hold more artists than other clusters */
  const roomIn = c => (c.fav === true ? MOST_FAVORITES : MOST_IN);
  /* An earlier version kept what was chosen of an artist in one list (things), or as one song, and called Favorites star */
  const older = o => (Array.isArray(o.things) ? o.things : typeof o.song === 'string' ? [{ song: o.song }] : []).filter(t => t && typeof t === 'object');
  const songsOf = o => texts([...(Array.isArray(o.songs) ? o.songs : []), ...older(o).filter(t => !t.songs).map(t => t.song)]);
  const albumsOf = o => discs([...(Array.isArray(o.albums) ? o.albums : []), ...older(o).filter(t => t.songs).map(t => ({ title: t.album, songs: t.songs }))]);
  /* What was saved, with anything broken left out. That version also let every cluster hold as many as Favorites, and nobody is dropped */
  const those = l => (Array.isArray(l) ? l.filter(o => o && typeof o.name === 'string').slice(0, MOST_FAVORITES).map(o => parts({ id: o.id, name: o.name, album: typeof o.album === 'string' ? o.album : '', ...(typeof o.mbid === 'string' ? { mbid: o.mbid } : {}) }, songsOf(o).slice(0, MOST_SONGS), albumsOf(o).slice(0, MOST_IN), froms(o.from))) : []);
  const froms = from => (from && typeof from === 'object' ? Object.fromEntries(Object.entries(from).filter(([, f]) => f && typeof f.album === 'string').map(([t, f]) => [t, { album: f.album, seconds: Number.isFinite(f.seconds) ? f.seconds : null }])) : {});
  function tidy(saved, most) {
    if (!Array.isArray(saved)) return [];
    let own = 0;
    const whole = saved.filter(c => c && typeof c.name === 'string' && Array.isArray(c.list)), fav = whole.find(c => c.fav === true || c.star === true);
    return whole.filter(c => c === fav || !(c.fav === true || c.star === true)).filter(c => c === fav || own++ < most).map((c, i) => ({
      ...(c === fav ? { fav: true } : {}), name: c.name.slice(0, 40), tone: Number.isInteger(c.tone) ? Math.abs(c.tone) % TONES.length : i % TONES.length,
      list: those(c.list), ...(those(c.missing).length ? { missing: those(c.missing) } : {})
    }));
  }
  /* Sets which songs and albums of an artist are in. None of either: any song */
  function parts(o, songs, albums, from = {}) {
    if (songs.length) o.songs = songs; else delete o.songs;
    if (albums.length) o.albums = albums.map(d => disc(d.title, d.songs, d.seconds)); else delete o.albums;
    /* only for what is still in it */
    const known = Object.entries({ ...o.from, ...from }).filter(([t]) => songs.includes(t));
    if (known.length) o.from = Object.fromEntries(known); else delete o.from;
    return o;
  }
  const chosen = o => !!(o.songs || o.albums);
  /* Every song of an artist that can play here, or null for any */
  const playable = o => (chosen(o) ? [...(o.songs || []), ...(o.albums || []).flatMap(d => d.songs)].filter((t, i, l) => l.findIndex(x => flat(x) === flat(t)) === i) : null);
  /* Which recording of a song is meant: { album, seconds }, or null if that isn't known */
  function meant(o, title) {
    if (same(o.songs || [], title)) return (o.from || {})[title] || null;
    const d = (o.albums || []).find(d => same(d.songs, title));
    return d ? { album: d.title, seconds: d.seconds ? d.seconds[d.songs.indexOf(same(d.songs, title))] : null } : null;
  }
  /* The color fewest clusters have */
  const toneFor = clusters => { const used = TONES.map((_, i) => clusters.filter(c => c.tone === i).length); return used.indexOf(Math.min(...used)); };
  /* Someone the map doesn't know has no number, so then the name counts */
  const whose = o => x => x.id === o.id && (Number.isInteger(o.id) || x.name === o.name);
  /* Puts an artist, or some of their songs or albums, in the list. Gives back what to say if nothing changed */
  function put(list, o, most = MOST_IN) {
    const at = list.find(whose(o)), songs = o.songs || [], albums = o.albums || [];
    if (!at) {
      if (list.length >= most) return `No room for ${o.name}: ${most === MOST_IN ? 'a cluster holds' : 'Favorites hold'} ${most} artists.`;
      list.push(parts({ id: o.id, name: o.name, album: o.album || '', ...(o.mbid ? { mbid: o.mbid } : {}) }, songs.slice(0, MOST_SONGS), albums.slice(0, MOST_ALBUMS), o.from));
      return '';
    }
    if (!chosen(o)) { if (!chosen(at)) return `${o.name} is already in it.`; parts(at, [], []); return ''; }
    if (!chosen(at)) return `Any song by ${o.name} can already play.`;
    const can = playable(at), fresh = songs.filter(t => !same(can, t)), had = at.albums || [], more = albums.filter(d => !had.some(x => flat(x.title) === flat(d.title)));
    if (!fresh.length && !more.length) return songs.length + albums.length > 1 ? 'Those are already in it.' : `“${songs[0] || albums[0].title}” is already in it.`;
    if ((at.songs || []).length + fresh.length > MOST_SONGS) return `No room: a cluster holds ${MOST_SONGS} songs by one artist.`;
    if (had.length + more.length > MOST_ALBUMS) return `No room: a cluster holds ${MOST_ALBUMS} albums by one artist.`;
    /* a song that comes in again with its album is no longer a song by itself */
    parts(at, [...(at.songs || []), ...fresh].filter(t => !more.some(d => same(d.songs, t))), [...had, ...more], Object.fromEntries(Object.entries(o.from || {}).filter(([t]) => fresh.includes(t))));
    return '';
  }
  /* Takes out an artist, or only some of their songs or albums. The last of those takes the artist with it.
     A song taken off an album leaves the rest of that album as single songs */
  function take(list, o) {
    const i = list.findIndex(whose(o)), songs = o.songs || [], albums = o.albums || [];
    if (i < 0) return `${o.name} isn’t in it.`;
    if (!chosen(o)) { list.splice(i, 1); return ''; }
    const at = list[i], can = playable(at) || [], gone = (at.albums || []).filter(d => albums.some(x => flat(x.title) === flat(d.title)));
    if (!gone.length && !songs.some(t => same(can, t))) return `“${songs[0] || albums[0].title}” isn’t in it.`;
    if (!without(at, songs, gone)) return tooMany(at);
    if (!chosen(at)) list.splice(i, 1);
    return '';
  }
  const tooMany = o => `No room: the rest of that album would make more than ${MOST_SONGS} single songs by ${o.name}.`;
  /* Gives back nothing, and changes nothing, if the songs left of an album don't fit */
  function without(o, songs, gone) {
    const stay = (o.albums || []).filter(d => !gone.includes(d)), torn = stay.filter(d => d.songs.some(t => same(songs, t)));
    const left = [...(o.songs || []), ...torn.flatMap(d => d.songs)].filter((t, i, l) => !same(songs, t) && l.findIndex(x => flat(x) === flat(t)) === i);
    if (left.length > MOST_SONGS) return null;
    const from = Object.fromEntries(left.map(t => [t, meant(o, t)]).filter(([, f]) => f));
    return parts(o, left, stay.filter(d => !torn.includes(d)), from);
  }
  /* The favorites come with the app. An older cluster with that name becomes them; otherwise they start empty */
  function withFavorites(clusters) {
    if (clusters.some(c => c.fav)) return clusters;
    const old = clusters.find(c => flat(c.name) === 'favorites');
    return old ? clusters.map(c => (c === old ? { ...c, fav: true } : c)) : [...clusters, { fav: true, name: 'Favorites', tone: 5, list: [] }];
  }
  /* Whether this song of an artist can play in this list */
  const holds = (list, o, title) => { const at = list.find(whose(o)); return !!at && (!chosen(at) || !!same(playable(at), title)); };
  /* One song on or off, from the row of songs. Turning on the first makes it only that song; turning off the last, any song.
     Throws what to say when there is no room, and then changes nothing */
  function flip(o, title) {
    if (same(playable(o) || [], title)) { if (!without(o, [title], [])) throw new Error(tooMany(o)); return o; }
    if ((o.songs || []).length >= MOST_SONGS) throw new Error(`No room: a cluster holds ${MOST_SONGS} songs by one artist.`);
    return parts(o, [...(o.songs || []), title], o.albums || []);
  }
  /* The same for a whole album */
  function flipAlbum(o, d) {
    const had = (o.albums || []).find(x => flat(x.title) === flat(d.title));
    if (had) return without(o, [], [had]);
    if ((o.albums || []).length >= MOST_ALBUMS) throw new Error(`No room: a cluster holds ${MOST_ALBUMS} albums by one artist.`);
    return parts(o, (o.songs || []).filter(t => !same(d.songs, t)), [...(o.albums || []), d]);
  }
  const some = (n, one) => `${n} ${n === 1 ? one : one + 's'}`;
  function songsIn(o) {
    const s = o.songs || [], d = o.albums || [];
    if (s.length + d.length === 1) return s[0] || d[0].title;
    return [d.length && some(d.length, 'album'), s.length && some(s.length, 'song')].filter(Boolean).join(', ');
  }
  /* Two artists, or two songs, make something to play */
  const ready = list => list.length > 1 || (list.length === 1 && (playable(list[0]) || []).length > 1);
  function count(list) {
    const all = k => list.reduce((n, o) => n + (o[k] ? o[k].length : 0), 0), songs = all('songs'), albums = all('albums');
    return !list.length ? 'Empty' : [some(list.length, 'artist'), albums && some(albums, 'album'), songs && some(songs, 'chosen song')].filter(Boolean).join(', ');
  }

  /* ---------- A round: everything plays once before anything comes again ---------- */

  /* lists: artist -> their songs in the cluster, or null for any song. was: the round before the cluster changed, to carry on from */
  function round(lists, was) {
    let heard = new Map(), last = new Map();
    if (was) { const old = was.sofar(); lists.forEach((_, a) => { if (old.heard.has(a)) heard.set(a, new Set(old.heard.get(a))); if (old.last.has(a)) last.set(a, old.last.get(a)); }); }
    const had = a => heard.get(a) || new Set(), left = a => { const l = lists.get(a); return l ? l.filter(t => !had(a).has(t)).length : had(a).size ? 0 : 1; };
    const over = () => { if ([...lists.keys()].every(a => left(a) <= 0)) heard = new Map(); };
    if (was) over();
    return {
      left, sofar: () => ({ heard, last }), heard: (a, title) => had(a).has(title),
      /* The chosen song that comes next for an artist, or null if any song will do. but: titles that already wait in the queue */
      next(a, but = []) {
        const l = lists.get(a); if (!l) return null;
        const from = l.indexOf(last.get(a)) + 1, order = [...l.slice(from), ...l.slice(0, from)], free = order.filter(t => !but.includes(t));
        return free.find(t => !had(a).has(t)) || free[0] || order[0];
      },
      played(a, title) {
        if (!lists.has(a)) return;
        if (left(a) <= 0) heard = new Map();
        heard.set(a, new Set([...had(a), title])); last.set(a, title);
        over();
      }
    };
  }

  /* ---------- Where everyone goes ---------- */

  const FAR = 1;
  /* Everyone hangs on the one already in the web who is most like them, so a cluster is drawn and played along likeness.
     A spot is null for someone whose place says nothing about how they sound: they hang on the first, at arm's length */
  const apart = (a, b) => (a && b ? Math.hypot(...a.map((v, k) => v - b[k])) : FAR);
  function web(list, spots) {
    if (!list.length) return [];
    const left = list.map((_, i) => i).slice(1), from = [0], out = [{ ...list[0] }];
    while (left.length) {
      let best = null;
      left.forEach(o => from.forEach((q, i) => { const d = apart(spots[o], spots[q]); if (!best || d < best.d) best = { o, i, d }; }));
      left.splice(left.indexOf(best.o), 1); from.push(best.o); out.push({ ...list[best.o], up: best.i, d: best.d });
    }
    return out;
  }
  /* Flat places for a web, from -1 to 1 each way: the middle of the web in the middle, and every branch in a slice of its own,
     so lines rarely cross. ties: [a, b] pairs that join all n into one tree */
  function fan(n, ties, turned = 0) {
    const to = Array.from({ length: n }, () => []); ties.forEach(([a, b]) => { to[a].push(b); to[b].push(a); });
    const far = from => { const d = Array(n).fill(-1), l = [from]; d[from] = 0; l.forEach(a => to[a].forEach(b => { if (d[b] < 0) { d[b] = d[a] + 1; l.push(b); } })); return Math.max(...d); };
    const reach = to.map((_, i) => far(i)), root = reach.indexOf(Math.min(...reach)), deep = Math.max(1, reach[root]), out = [];
    const ends = (a, up) => { const l = to[a].filter(b => b !== up); return l.length ? l.reduce((s, b) => s + ends(b, a), 0) : 1; };
    (function put(a, up, lo, hi, d) {
      const w = (lo + hi) / 2; out[a] = [Math.cos(w) * d / deep, Math.sin(w) * d / deep];
      const l = to[a].filter(b => b !== up), all = l.reduce((s, b) => s + ends(b, a), 0); let at = lo;
      l.forEach(b => { const k = (hi - lo) * ends(b, a) / all; put(b, a, at, at + k, d + 1); at += k; });
    })(root, -1, turned, turned + 2 * Math.PI, 0);
    return out;
  }
  /* Ties pull, everyone pushes everyone else away, until the web is about evenly spread. at = where each starts */
  function loosen(at, ties, { l, t, r, b }) {
    const n = at.length, want = clamp(Math.sqrt((r - l) * (b - t) / n) * 0.8, 20, 200), pos = at.map(p => [...p]);
    for (let k = 0; k < 160; k++) {
      const go = pos.map(() => [0, 0]), pull = (i, j, f) => { const dx = pos[i][0] - pos[j][0], dy = pos[i][1] - pos[j][1] || 0.01, d = Math.hypot(dx, dy), v = f(d) / d; go[i][0] += dx * v; go[i][1] += dy * v; go[j][0] -= dx * v; go[j][1] -= dy * v; };
      for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) pull(i, j, d => want * want / d);
      ties.forEach(([i, j]) => pull(i, j, d => -d * d / want));
      const most = want * 0.4 * (1 - k / 160);
      pos.forEach((q, i) => { const s = Math.min(1, most / (Math.hypot(...go[i]) || 1)); q[0] = clamp(q[0] + go[i][0] * s, l, r); q[1] = clamp(q[1] + go[i][1] * s, t, b); });
    }
    return pos;
  }
  /* boxes: { w, up, down }: how much room each needs beside, above and below its middle. at = the middles they would like.
     Gives everyone's middle inside the area { l, t, r, b }, with no two boxes on top of each other while there is room */
  function layout(boxes, at, { l, t, r, b }) {
    const n = boxes.length, mid = o => (o.down - o.up) / 2, high = o => o.up + o.down;
    /* pos = middle of the box, not of the picture */
    const pos = boxes.map((o, i) => [at[i][0], at[i][1] + mid(o)]);
    const inside = () => pos.forEach((q, i) => { const o = boxes[i]; q[0] = clamp(q[0], l + o.w / 2, Math.max(l + o.w / 2, r - o.w / 2)); q[1] = clamp(q[1], t + high(o) / 2, Math.max(t + high(o) / 2, b - high(o) / 2)); });
    const over = (i, j) => [(boxes[i].w + boxes[j].w) / 2 - Math.abs(pos[i][0] - pos[j][0]), (high(boxes[i]) + high(boxes[j])) / 2 - Math.abs(pos[i][1] - pos[j][1])];
    const clash = () => { for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) { const [x, y] = over(i, j); if (x > 1 && y > 1) return true; } return false; };
    inside();
    for (let k = 0; k < 400 && clash(); k++) {
      for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) {
        const [x, y] = over(i, j); if (x <= 0 || y <= 0) continue;
        const a = x < y ? 0 : 1, by = (a ? y : x) / 2 + 0.5, way = pos[i][a] >= pos[j][a] ? 1 : -1;
        pos[i][a] += by * way; pos[j][a] -= by * way;
      }
      inside();
    }
    /* too tight to push apart: rows and columns, everyone in the free place closest to them */
    if (clash()) {
      const cols = clamp(Math.floor((r - l) / Math.max(...boxes.map(o => o.w))), 1, n), rows = Math.ceil(n / cols), free = [];
      for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) free.push([l + (x + 0.5) * (r - l) / cols, t + (y + 0.5) * (b - t) / rows]);
      boxes.map((_, i) => i).sort((i, j) => pos[i][1] - pos[j][1] || pos[i][0] - pos[j][0]).forEach(i => {
        const k = free.reduce((best, q, m) => (Math.hypot(q[0] - pos[i][0], q[1] - pos[i][1]) < Math.hypot(free[best][0] - pos[i][0], free[best][1] - pos[i][1]) ? m : best), 0);
        pos[i] = free.splice(k, 1)[0];
      });
    }
    return pos.map((q, i) => [Math.round(q[0]), Math.round(q[1] - mid(boxes[i]))]);
  }

  const crossing = ([a, b], [c, d]) => { const side = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])); return side(a, b, c) !== side(a, b, d) && side(c, d, a) !== side(c, d, b); };
  const crossings = (at, ties) => ties.reduce((n, [a, b], i) => n + ties.slice(0, i).filter(([c, d]) => new Set([a, b, c, d]).size === 4 && crossing([at[a], at[b]], [at[c], at[d]])).length, 0);
  /* Which part of the line from p to q lies in a box, as [from, to] between 0 and 1, or null */
  function within(p, q, { l, t, r, b }) {
    let lo = 0, hi = 1;
    for (const [at, by, min, max] of [[p[0], q[0] - p[0], l, r], [p[1], q[1] - p[1], t, b]]) {
      if (!by) { if (at < min || at > max) return null; continue; }
      const x = (min - at) / by, y = (max - at) / by; lo = Math.max(lo, Math.min(x, y)); hi = Math.min(hi, Math.max(x, y));
    }
    return lo < hi ? [lo, hi] : null;
  }
  const edges = (o, [x, y]) => ({ l: x - o.w / 2, r: x + o.w / 2, t: y - o.up, b: y + o.down });
  /* How often a line runs over someone it doesn't belong to */
  const covered = (boxes, at, ties) => ties.reduce((n, [a, b]) => n + boxes.filter((o, i) => i !== a && i !== b && within(at[a], at[b], edges(o, at[i]))).length, 0);
  /* The web turned a few ways, each laid out for real: the one with the fewest lines over each other or over someone, and then the shortest, wins */
  function spread(boxes, ties, area) {
    if (!boxes.length) return [];
    let best = null; const ways = boxes.length > 30 ? 4 : 16;
    for (let i = 0; i < ways; i++) {
      const start = fan(boxes.length, ties, i * 2 * Math.PI / ways).map(([x, y]) => [(area.l + area.r) / 2 + x * (area.r - area.l) / 2.4, (area.t + area.b) / 2 + y * (area.b - area.t) / 2.4]), at = layout(boxes, loosen(start, ties, area), area);
      const cost = (crossings(at, ties) + covered(boxes, at, ties)) * 1e5 + ties.reduce((n, [a, b]) => n + Math.hypot(at[a][0] - at[b][0], at[a][1] - at[b][1]), 0);
      if (!best || cost < best.cost) best = { at, cost };
    }
    return best.at;
  }
  const clashing = (boxes, at) => boxes.some((o, i) => { const a = edges(o, at[i]); return boxes.some((p, j) => { if (j >= i) return false; const b = edges(p, at[j]); return Math.min(a.r, b.r) - Math.max(a.l, b.l) > 2 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 2; }); });
  /* The same, in an area that gets taller until everyone has room. Gives { at, b }: where they go and where the area ends */
  function unroll(boxes, ties, area) {
    const need = boxes.reduce((n, o) => n + o.w * (o.up + o.down), 0) / (area.r - area.l) * 1.5; let high = Math.max(area.b - area.t, need), at;
    for (let i = 0; i < 6; i++, high *= 1.25) { at = spread(boxes, ties, { ...area, b: area.t + high }); if (!clashing(boxes, at)) break; }
    return { at, b: area.t + high };
  }

  /* ---------- One cluster by itself: albums circle their artist, and a line runs from each to its songs ---------- */

  /* What circles an artist. albumOf(title) = the album a song is on, or '' if nobody knows. most: how many songs get a place.
     Gives { discs: [{ title, whole }], songs: [{ title, disc }], more }: more = songs left out. Songs nobody knows the album of share one disc */
  function orbit(o, albumOf, most = MOST_SONGS) {
    const discs = (o.albums || []).map(d => ({ title: d.title, whole: true })), all = o.songs || [];
    const songs = all.slice(0, all.length > most ? most - 1 : most).map(title => {
      const name = albumOf(title); let i = discs.findIndex(d => flat(d.title) === flat(name));
      if (i < 0) i = discs.push({ title: name, whole: false }) - 1;
      return { title, disc: i };
    });
    return { discs, songs, more: all.length - songs.length };
  }
  /* How far around each disc is, in radians, t seconds in. The first starts toward its first song */
  const SPIN = 0.16, turnOf = (i, n, start, t) => start + i / n * 2 * Math.PI + t * SPIN;

  window.Clusters = { MOST_IN, MOST_FAVORITES, roomIn, withFavorites, holds, MOST_SONGS, MOST_ALBUMS, TONES, tidy, toneFor, chosen, playable, meant, put, take, flip, flipAlbum, songsIn, ready, count, round, apart, web, fan, layout, crossings, covered, within, spread, clashing, unroll, orbit, turnOf, SPIN };
})();
