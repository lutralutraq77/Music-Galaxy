/* The mockup's agent. What to play next comes from the simple rules in this file, and nothing really plays.
   Everything an agent can do is in ACTIONS below, one list with names, descriptions and inputs. Typing, talking,
   Claude (when the page runs in claude.ai) and any other agent all go through it: see window.MUSIC at the end. */
(function () {
  'use strict';
  const D = window.CLOUD, $ = q => document.querySelector(q), artists = D.artists;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const make = (tag, props = {}, ...kids) => { const el = Object.assign(document.createElement(tag), props); el.append(...kids); return el; };
  const say = text => { $('#says').textContent = $('#bigSays').textContent = text; };
  const PLAY = 'M2 0l10 6-10 6z', PAUSE = 'M1 0h3.5v12H1zM7.5 0H11v12H7.5z';

  let now = null, song = '', mood = null, on = false, at = 0, before = 0, holding = false;
  const turn = new Map(), why = new Map();
  /* want = your steering (-1 less .. 1 more), tired = 1 just played, lean = how likely to play next (worked out below) */
  artists.forEach(a => { a.want = 0; a.tired = 0; a.lean = 0; });
  const named = n => artists.find(a => a.name === n);
  const links = new Map(artists.map(a => [a, new Map()]));
  D.links.forEach(([a, b, like]) => { links.get(named(a)).set(named(b), like); links.get(named(b)).set(named(a), like); });

  /* ---------- Choosing ---------- */

  let plan = [], route = [], goal = null, surprise = null;
  const fit = a => (mood === null ? 0.5 + 0.5 * (a.streams || 0) / 1042 : Math.exp(-4 * Math.abs(a.heavy - mood)));
  const worth = a => fit(a) * Math.exp(2.2 * a.want) * (1 - 0.95 * a.tired);

  /* While a cluster plays, only its artists are in the running */
  let pool = null, poolName = '';
  const free = a => !pool || pool.includes(a);

  /* Wander along the links from one artist, preferring strong links and artists worth playing.
     Where the wandering ends up most often is what's likely. */
  function wander(from, been) {
    const home = mood === null ? 0.35 : 0.15;
    let at = new Map([[from, 1]]);
    for (let i = 0; i < 40; i++) {
      const next = new Map([[from, home]]);
      at.forEach((p, a) => {
        const out = [...links.get(a)].filter(([b]) => free(b)).map(([b, like]) => [b, like * (0.05 + worth(b))]), all = out.reduce((n, o) => n + o[1], 0);
        out.forEach(([b, v]) => next.set(b, (next.get(b) || 0) + (1 - home) * p * v / all));
      });
      at = next;
    }
    return new Map(artists.filter(a => !been.includes(a) && free(a)).map(a => [a, (at.get(a) || 0) * worth(a)]));
  }
  /* The easiest way from one artist to another, link by link */
  function path(from, to) {
    const cost = new Map([[from, 0]]), back = new Map(), open = new Set([from]);
    while (open.size) {
      const a = [...open].sort((x, y) => cost.get(x) - cost.get(y))[0];
      open.delete(a);
      links.get(a).forEach((like, b) => {
        if (!free(b)) return;
        const c = cost.get(a) + 1 / like + (b === to ? 0 : 2 * b.tired + 4 * Math.max(0, -b.want));
        if (c < (cost.get(b) ?? Infinity)) { cost.set(b, c); back.set(b, a); open.add(b); }
      });
    }
    const steps = [];
    for (let a = to; a !== from; a = back.get(a)) steps.unshift(a);
    return steps;
  }
  /* Head for the likeliest artist, playing whoever is on the way, then carry on from there */
  /* How many songs Up next lists */
  const LISTED = 8;
  let later = [];
  function think() {
    /* asking for someone else, or for a route, ends the cluster */
    if (pool && (!pool.includes(now) || trip.length || (surprise && !pool.includes(surprise)))) endCluster();
    const want = Math.min(3, pool ? pool.length - 1 : 3);
    const likely = wander(now, [now]), most = Math.max(...likely.values());
    artists.forEach(a => { a.lean = a === now ? 1 : Math.sqrt((likely.get(a) || 0) / most); });
    plan = []; route = []; goal = null;
    let from = now;
    /* a route being played comes first, one artist after another */
    trip.slice(0, 3).forEach(a => { plan.push(a); route.push([from, a]); from = a; });
    if (trip.length) goal = trip[0];
    if (surprise && !trip.length) { plan.push(surprise); route.push([now, surprise]); goal = from = surprise; }
    while (plan.length < want) {
      const been = [now, ...plan], best = [...wander(from, been)].sort((x, y) => y[1] - x[1])[0][0];
      goal = goal || best;
      path(from, best).forEach(a => { route.push([from, a]); from = a; if (!been.includes(a)) plan.push(a); });
    }
    /* the songs after those, by the same rules: only for the list, not for the trail in the sky */
    later = [...plan.slice(want), ...trip.slice(3)].filter((a, i, l) => a !== now && l.indexOf(a) === i);
    plan = plan.slice(0, want);
    later = later.filter(a => !plan.includes(a)).slice(0, LISTED - want);
    while (plan.length + later.length < LISTED) {
      const been = [now, ...plan, ...later], next = [...wander(been[been.length - 1], been)].filter(([a]) => !been.includes(a)).sort((x, y) => y[1] - x[1])[0];
      if (!next) break;
      later.push(next[0]);
    }
    route = route.slice(0, 1 + route.findIndex(([, a]) => a === plan[want - 1]));
    plan.forEach((a, i) => { a.lean = Math.max(a.lean, [1, 0.8, 0.65][i]); });
  }
  const heading = () => (goal === plan[0] ? `${goal.name} next.` : `${plan[0].name} next, on the way to ${goal.name}.`);

  const albumOf = (a, title) => (a.albums && a.albums[a.songs.indexOf(title)]) || a.album || 'Album not known';
  const upcoming = a => a.songs[(turn.get(a) || 0) % a.songs.length];
  function reason(a) {
    if (why.has(a)) return why.get(a);
    const like = links.get(now).get(a);
    if (a !== now && like) return like >= 0.6 ? `A close match for ${now.name}.` : `Loosely linked to ${now.name}.`;
    if (a !== now && plan.includes(a) && a !== goal) return `On the way to ${goal.name}.`;
    if (a.added) return 'You added them to your artists.';
    if (a.guest) return `From ${a.style}, close to ${[...links.get(a)].sort((x, y) => y[1] - x[1])[0][0].name}.`;
    return a.rank ? `They're your number ${a.rank} artist.` : 'They’re in your top songs this year.';
  }

  /* The color of the cloud an artist lives in */
  const toneOf = a => (a.sky ? SKY_DATA.styles.find(s => s.name === a.sky[0]).rgb : sky.rgbOf(a.id));

  /* Up next scrolls sideways when it is longer than the bar. It fades out on the sides that have more */
  function edges() {
    const l = $('#next'), more = l.scrollWidth - l.clientWidth;
    l.classList.toggle('before', l.scrollLeft > 2); l.classList.toggle('after', l.scrollLeft < more - 2);
  }
  $('#next').addEventListener('scroll', edges, { passive: true });
  new ResizeObserver(edges).observe($('#next'));
  /* a plain mouse wheel scrolls it too */
  $('#next').addEventListener('wheel', e => {
    const l = e.currentTarget;
    if (e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY) || l.scrollWidth <= l.clientWidth) return;
    e.preventDefault(); l.scrollLeft += e.deltaY * (e.deltaMode ? 30 : 1);
  }, { passive: false });

  function refresh() {
    think();
    cloud.update(now, route, trip.length ? null : surprise);
    markStep();
    const first = $('#next').getAttribute('data-first');
    [['#next', [...plan, ...later]], ['#bigNext', plan]].forEach(([q, list]) => $(q).replaceChildren(...list.map(a => {
      const im = make('img', { src: a.pic, alt: '' });
      const b = make('button', { type: 'button' }, im, make('span', {}, make('b', { textContent: upcoming(a) }), make('i', { className: 'album', textContent: albumOf(a, upcoming(a)) }), make('i', { className: 'by', textContent: a.name })));
      b.style.setProperty('--tone', toneOf(a).join());
      b.setAttribute('aria-label', `Up next: ${upcoming(a)}, from ${albumOf(a, upcoming(a))}, by ${a.name}. Play now`);
      /* the list is rebuilt, so in the large player the focus moves to the play button */
      b.addEventListener('click', () => { play(a); if (large.open) $('#bigToggle').focus({ preventScroll: true }); });
      return b;
    })));
    /* someone new comes first: show the start of the row again */
    if (first !== plan[0].name) { $('#next').setAttribute('data-first', plan[0].name); $('#next').scrollLeft = 0; }
    edges();
    const word = keepWord(byId(idOf(now)) || now), b = $('#bigKeep');
    b.textContent = word || 'In your artists'; b.disabled = !word;
  }
  /* Fly to whoever was picked, the same way whether a person or an agent picked them */
  let touched = -1e9;
  function travel(a) {
    if (!now || !$('#cloud').classList.contains('sky') || steps || shown) return;
    const id = idOf(a);
    if (id !== undefined) sky.meet(id); else { sky.choose(null); sky.follow(cloud.placeOf(a), 1 / 26000); }
  }
  /* idle: the song simply ended, so leave the view alone if someone is looking around */
  function play(a, title = upcoming(a), idle) {
    if (shown && !shown.list.some(o => o.id === idOf(a))) shutCluster();
    if (now && now !== a && !(idle && performance.now() - touched < 20000)) travel(a);
    const because = now ? reason(a) : '';
    if (now !== a) {
      artists.forEach(o => { o.tired *= 0.6; o.want *= 0.6; });
      if (now) why.delete(now);
    }
    a.tired = 1; a.want = Math.min(0, a.want);
    if (surprise === a) surprise = null;
    /* playing someone on the route carries on from there; playing anyone else leaves it */
    trip = trip.includes(a) ? trip.slice(trip.indexOf(a) + 1) : [];
    turn.set(a, a.songs.indexOf(title) + 1);
    now = a; song = title; at = 0;
    $('#songName').textContent = $('#bigSong').textContent = song;
    $('#songBy').textContent = $('#bigBy').textContent = a.name;
    $('#bigPic').src = a.pic;
    refresh();
    say(because ? `Playing ${a.name}. ${because}` : `Playing ${a.name}. ${heading()}`);
    draw();
  }
  const skip = () => play(plan[0]);

  /* ---------- Steering ---------- */

  function nudge(a, by) {
    a.want = clamp(a.want + by, -1, 1);
    if (by < 0 && surprise === a) surprise = null;
    why.set(a, by > 0 ? 'You asked for more of them.' : 'You asked for less of them.');
    if (a === now && by > 0) a.tired = 0.3;
    refresh();
    if (a === now) say(by > 0 ? `I'll come back to ${a.name} soon.` : `I'll move on from ${a.name} after this song.`);
    else say(`${by > 0 ? 'More' : 'Less'} ${a.name}. ${heading()}`);
  }
  function setMood(value, words) {
    mood = value;
    surprise = null; trip = [];
    why.clear();
    artists.forEach(a => { a.want *= 0.3; });
    refresh();
    say(`${words} ${heading()}`);
  }
  const moods = {
    calmer: () => setMood(0.12, 'Winding down.'),
    heavier: () => setMood(0.95, 'Turning it up.'),
    surprise() {
      /* someone with no link to what's playing */
      const far = artists.filter(o => o !== now && o !== surprise && !links.get(now).has(o)).sort((x, y) => x.lean - y.lean);
      trip = [];
      if (pool) far.splice(0, far.length, ...pool.filter(o => o !== now && o !== surprise));
      if (!far.length) return say('There’s no one else in this cluster.');
      surprise = far[Math.floor(Math.random() * Math.min(4, far.length))];
      why.set(surprise, 'You asked for a surprise.');
      refresh();
      say(`How about ${surprise.name}? They're up next.`);
    }
  };

  const plain = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, 'and').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  const nicknames = { 'Bring Me The Horizon': ['bmth', 'bring me'], 'Mumford & Sons': ['mumford'], 'Gracie Abrams': ['gracie'], 'Melissa Bonny': ['melissa'] };
  const lower = name => (name === name.toUpperCase() ? name : name.replace(/^[A-Z](?=[a-z])/, c => c.toLowerCase()));

  /* How many letters differ, giving up beyond `most`. Two letters swapped count as one slip. */
  function slips(a, b, most) {
    if (Math.abs(a.length - b.length) > most) return most + 1;
    let row = [...Array(b.length + 1).keys()], above = row;
    for (let i = 1; i <= a.length; i++) { const next = [i]; for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] !== b[j - 1]), i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1] ? above[j - 2] + 1 : 99); above = row; row = next; }
    return row[b.length];
  }
  /* Where a name is said in the request, forgiving small typing slips and missing spaces */
  function spot(words, name) {
    const want = plain(name).replace(/ /g, ''), most = want.length > 10 ? 2 : want.length > 4 ? 1 : 0, long = plain(name).split(' ').length;
    let best = null;
    words.forEach((_, i) => { for (let n = Math.max(1, long - 1); n <= long + 1 && i + n <= words.length; n++) { const d = slips(words.slice(i, i + n).join(''), want, most); if (d <= most && (!best || d < best.d)) best = { i, n, d }; } });
    return best;
  }
  const LESS = ['less', 'no', 'not', 'without', 'stop', 'skip', 'never', 'dont', 'fewer', 'hate', 'except'], MORE = ['more', 'play', 'but', 'love', 'like', 'want', 'then', 'put'];
  const GO = ['show', 'go', 'find', 'explore', 'zoom', 'see', 'where'];
  const HEAVY = ['heavy', 'heavier', 'loud', 'louder', 'hard', 'harder', 'metal', 'energy', 'energetic', 'angry', 'fast', 'faster', 'workout', 'gym', 'party', 'upbeat', 'intense'];
  const SOFT = ['calm', 'calmer', 'soft', 'softer', 'quiet', 'quieter', 'chill', 'relax', 'relaxing', 'gentle', 'slow', 'slower', 'sleep', 'sleepy', 'mellow', 'focus', 'study', 'peaceful', 'sad'];
  const FILLER = 'a an the me my to so some something please can could you i im id would and for of music song songs artist artists band bit little by now on up in with just really very hear listen us it this that hey ok okay thanks'.split(' ');
  const DOING = 'next another pause resume surprise random different new bored anything everything everyone whole sky out all your dark light mode'.split(' ');
  const KNOWN = new Set([...LESS, ...MORE, ...GO, ...HEAVY, ...SOFT, ...FILLER, ...DOING]);

  const places = () => [...SKY_DATA.styles.filter(s => s.at), ...SKY_DATA.genres];
  const many = n => n.toLocaleString('en-US');

  /* ---------- Artists from the sky ---------- */

  const WEIGHT = { Metal: 0.9, Punk: 0.85, Rock: 0.65, Electronic: 0.6, 'Hip hop': 0.55, Reggae: 0.35, Latin: 0.4, Pop: 0.4, Indie: 0.4, Blues: 0.4, 'Soul and R&B': 0.3, Global: 0.35, Jazz: 0.2, 'Folk and country': 0.2, Soundtracks: 0.2, Classical: 0.1, Ambient: 0.05 };
  let guests = [], trip = [];
  const idOf = a => (SKY_DATA.mine[a.name] || [])[3] ?? a.id, byId = id => artists.find(a => idOf(a) === id);
  function leave(a) { guests = guests.filter(g => g !== a); artists.splice(artists.indexOf(a), 1); links.delete(a); links.forEach(l => l.delete(a)); if (surprise === a) surprise = null; }

  /* ---------- Adding someone to your artists. This browser remembers them ---------- */

  const MOST_ADDED = 24;
  const store = () => { try { localStorage.setItem('added', JSON.stringify(artists.filter(a => a.added).map(a => ({ id: a.id, name: a.name, album: a.album })))); } catch (e) {} };
  /* Like invite, but they stay. Returns why not, if not */
  async function keep(o) {
    const had = byId(o.id);
    if (had && !had.guest) return `${o.name} is already one of your artists.`;
    if (artists.filter(a => a.added).length >= MOST_ADDED) return `That’s ${MOST_ADDED} artists added, the most this map has room for. Remove one first.`;
    const a = await invite(o.id, o.name, o.album);
    guests = guests.filter(g => g !== a); a.guest = false; a.added = true; a.album = o.album;
    store(); refresh();
    return null;
  }
  function unkeep(a) {
    a.added = false; a.guest = true; store();
    /* whoever is playing or still to come stays as a guest until then */
    if (a === now || trip.includes(a) || (pool && pool.includes(a))) guests.push(a);
    else {
      leave(a); cloud.leave(a);
      /* nobody may be left without a link */
      artists.filter(o => !links.get(o).size).forEach(o => join(o, artists.filter(x => x !== o && !x.guest)));
    }
    refresh();
  }
  /* Link someone to the three nearest of these */
  function join(a, list) {
    const pin = cloud.placeOf(a), theirs = list.filter(o => o !== a && !links.get(a).has(o)).map(o => { const p = cloud.placeOf(o); return { o, d: Math.hypot(p[0] - pin[0], p[1] - pin[1], p[2] - pin[2]) }; }).sort((x, y) => x.d - y.d).slice(0, 3).map(({ o, d }) => [a.name, o.name, clamp(Math.exp(-7 * d), 0.15, 0.9), o]);
    theirs.forEach(([, , like, o]) => { links.get(a).set(o, like); links.get(o).set(a, like); });
    cloud.tie(theirs);
  }
  /* Name shown on the button for this artist, or nothing if it has no use */
  const keepWord = a => (a && !a.guest && !a.added ? '' : a && a.added ? 'Remove from your artists' : 'Add to your artists');
  async function flip(o) {
    const a = byId(o.id);
    if (a && a.added) { unkeep(a); say(`${o.name} is no longer one of your artists.`); return; }
    say(await keep(o) || `${o.name} is now one of your artists.`);
  }
  async function numberOf(o) {
    if (Number.isInteger(o.id) && o.id >= 0 && o.id < SKY_DATA.total) { await sky.placeOf(o.id); for (let i = 0; i < 100 && !sky.nameOf(o.id); i++) await new Promise(ok => setTimeout(ok, 60)); if (sky.nameOf(o.id) === o.name) return o.id; }
    await sky.openBook(); const b = sky.book.exact.get(sky.flat(o.name));
    return b ? b.id : null;
  }
  async function comeBack() {
    let list = [];
    try { list = JSON.parse(localStorage.getItem('added')) || []; } catch (e) {}
    if (!Array.isArray(list)) return;
    for (const o of list.slice(0, MOST_ADDED)) {
      if (!o || typeof o.name !== 'string') continue;
      /* the numbers can change when the map is made again, so check the name */
      const id = await numberOf(o);
      if (id !== null) await keep({ id, name: o.name, album: typeof o.album === 'string' ? o.album : '' });
    }
  }
  /* Someone from the sky joins your map, linked to whoever of yours is nearest there. The last two stay, and everyone
     still to come on a route. */
  async function invite(id, name, album) {
    const here = artists.find(a => a.id === id) || artists.find(a => !a.guest && (SKY_DATA.mine[a.name] || [])[3] === id);
    if (here) return here;
    const pin = await sky.placeOf(id), styleName = sky.styleNameOf(id), style = SKY_DATA.styles.find(o => o.name === styleName), from = SKY_DATA.genres[style.g];
    const own = artists.filter(a => !a.guest).map(a => { const p = cloud.placeOf(a); return { a, d: Math.hypot(p[0] - pin[0], p[1] - pin[1], p[2] - pin[2]) }; }).sort((x, y) => x.d - y.d).slice(0, 3);
    const tone = f => '#' + sky.rgbOf(id).map(v => Math.round(f > 1 ? 255 - (255 - v) * (2 - f) : v * f).toString(16).padStart(2, '0')).join('');
    const side = own[0].a.home, a = { id, guest: true, name, album: album || '', pin, style: styleName === 'No genre yet' ? 'the edge of the sky' : lower(styleName), home: [clamp(side[0] + (side[0] > 0 ? -0.3 : 0.3), -1, 1), clamp(side[1] + (side[1] > 0 ? -0.3 : 0.3), -1, 1)], heavy: from ? WEIGHT[from.name] ?? 0.4 : 0.4, songs: ['A song of theirs'], want: 0, tired: 0, lean: 0,
      pic: window.cover(name, sky.kindOf(id) === 2 ? 'band' : 'solo', tone(0.12), tone(0.5), tone(1.5), tone(0.8)) };
    const olds = guests.filter(g => g !== now && !trip.includes(g) && !(pool && pool.includes(g))).slice(0, Math.max(0, guests.length - 1));
    olds.forEach(leave);
    guests.push(a); artists.push(a); links.set(a, new Map());
    const theirs = own.map(o => [a.name, o.a.name, clamp(Math.exp(-7 * o.d), 0.15, 0.9)]);
    own.forEach((o, i) => { links.get(a).set(o.a, theirs[i][2]); links.get(o.a).set(a, theirs[i][2]); });
    cloud.invite(a, theirs, olds);
    return a;
  }
  async function bring(found, soon) {
    if (shown && !shown.list.some(o => o.id === found.id)) shutCluster();
    const a = await invite(found.id, found.name, found.album);
    if (!soon) { why.set(a, a.guest ? `${a.style[0].toUpperCase() + a.style.slice(1)}, as you asked.` : 'You asked for them.'); play(a); }
    else { trip = []; surprise = a; why.set(a, 'You asked for them.'); refresh(); say(`${a.name} is up next.`); }
    if (steps && !steps.some(o => o.id === a.id)) clearRoute();
    if (soon) travel(a);
    return a;
  }

  /* ---------- What an agent can do ---------- */

  const NAME = { type: 'string', description: 'Name as people write it' };
  const state = () => ({ playing: { artist: now.name, title: song, paused: !on }, up_next: [...plan, ...later].map(a => a.name), message: $('#says').textContent, your_artists: artists.filter(a => !a.guest).map(a => a.name), clusters: clusters.map(c => c.name), playing_cluster: pool ? poolName : null });
  const own = name => { const w = plain(name).split(' '); return artists.find(a => [a.name, ...(nicknames[a.name] || [])].some(n => plain(n) === w.join(' '))) || artists.find(a => { const at = spot(w, a.name); return at && at.n >= w.length - 1; }); };
  async function anyone(name) {
    const a = own(name); if (a) return { mine: a };
    await sky.openBook();
    const list = sky.lookUp(name, 6), sure = list[0] && list[0].flat === sky.flat(name);
    if (!list.length) throw new Error(`No well-known artist called "${name}". Try find_artists with part of the name.`);
    if (!sure && list.length > 1) throw new Error(`No exact match for "${name}". Closest: ${list.map(o => o.name).join(', ')}.`);
    return { found: list[0] };
  }
  const ACTIONS = [
    { name: 'play_artist', description: 'Play an artist now, or next. Any well-known artist works, not only the listener’s own. Give a song title only if it is one of the listener’s own songs.', inputSchema: { type: 'object', properties: { artist: NAME, song: { type: 'string' }, when: { type: 'string', enum: ['now', 'next'] } }, required: ['artist'] },
      async execute({ artist, song: title, when }) {
        const { mine, found } = await anyone(artist);
        if (found) await bring(found, when === 'next');
        else if (when === 'next') { trip = []; surprise = mine === now ? null : mine; why.set(mine, 'You asked for them.'); refresh(); travel(mine); say(`${mine.name} is up next.`); }
        else { why.set(mine, 'You asked for them.'); const t = title && mine.songs.find(o => spot(plain(title).split(' '), o)); play(mine, t || undefined); }
        return state();
      } },
    { name: 'steer', description: 'Hear more or less of the listener’s own artists from now on.', inputSchema: { type: 'object', properties: { more: { type: 'array', items: NAME }, less: { type: 'array', items: NAME } } },
      execute({ more = [], less = [] }) {
        const list = [...more.map(n => ({ a: own(n), n, no: false })), ...less.map(n => ({ a: own(n), n, no: true }))], lost = list.filter(o => !o.a).map(o => o.n), ok = list.filter(o => o.a);
        if (ok.length) steer(ok);
        return { ...state(), not_among_their_artists: lost };
      } },
    { name: 'your_artists', description: 'Add well-known artists to the listener’s own, so they get picked like the rest, or remove ones that were added. Only when asked.', inputSchema: { type: 'object', properties: { add: { type: 'array', items: NAME }, remove: { type: 'array', items: NAME } } },
      async execute({ add = [], remove = [] }) {
        const done = [], not = [];
        for (const n of add) { const { mine, found } = await anyone(n), o = found || { id: idOf(mine), name: mine.name, album: mine.album || '' }, no = await keep(o); if (no) not.push(no); else done.push(`${o.name} is now one of your artists.`); }
        for (const n of remove) { const a = own(n); if (a && a.added) { unkeep(a); done.push(`${a.name} is no longer one of your artists.`); } else not.push(a && !a.guest ? `${a.name} is one of the sample artists, so they stay.` : `${a ? a.name : n} isn’t one of your artists.`); }
        say([...done, ...not].join(' ')); return { ...state(), not_done: not };
      } },
    { name: 'play_cluster', description: 'Clusters are like playlists, but a small galaxy: up to 12 artists joined by how alike they are, and the next song always comes from someone close by in the cluster. make = a new one, either from the artists you name or grown around one artist; add and remove change its artists; show opens it on the map; play plays it; stop goes back to everyone; delete only when the listener asks. Leave cluster out for the one open or playing.', inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['make', 'add', 'remove', 'show', 'play', 'stop', 'delete'] }, cluster: { type: 'string', description: 'Name of the cluster' }, artists: { type: 'array', items: NAME }, around: { type: 'string', description: 'For make: grow it around this artist' }, play: { type: 'boolean', description: 'For make: also play it' } }, required: ['action'] }, execute: clusterDo },
    { name: 'set_mood', description: 'Change the mood of what plays next. surprise picks someone unexpected.', inputSchema: { type: 'object', properties: { mood: { type: 'string', enum: ['calmer', 'heavier', 'surprise'] } }, required: ['mood'] }, execute({ mood: m }) { if (!Object.hasOwn(moods, m)) throw new Error('Moods: calmer, heavier, surprise.'); moods[m](); return state(); } },
    { name: 'find_artists', description: 'Look up well-known artists by the start of their name. Changes nothing on screen.', inputSchema: { type: 'object', properties: { name: NAME }, required: ['name'] }, async execute({ name }) { await sky.openBook(); return sky.lookUp(name, 8).map(o => ({ artist: o.name, album: o.album || null })); } },
    { name: 'show_genre', description: 'Fly the map to a genre. Allowed: ' + places().map(s => s.name).join(', '), inputSchema: { type: 'object', properties: { genre: { type: 'string' } }, required: ['genre'] },
      execute({ genre }) { const p = places().find(s => plain(s.name) === plain(genre)); if (!p) throw new Error('Not on the map. Pick a close one from the list.'); visit(p); return { shown: p.name, artists: p.count }; } },
    { name: 'show_artist', description: 'Fly the map to an artist without playing them.', inputSchema: { type: 'object', properties: { artist: NAME }, required: ['artist'] },
      async execute({ artist }) { const { mine, found } = await anyone(artist), id = found ? found.id : (SKY_DATA.mine[mine.name] || [])[3] ?? mine.id; if (id === undefined) throw new Error('They are not on the map.'); if (steps && !steps.some(o => o.id === id)) clearRoute(); cloud.go(true); await sky.meet(id); const name = found ? found.name : mine.name; say(`Here’s ${name}.`); return { shown: name, style: sky.styleNameOf(id) }; } },
    { name: 'show_route', description: 'Light up the way from one artist to another through people who worked together (shared records, bands and their members). Leave out from to start at the artist playing now. Set play to also play the way there, artist by artist.', inputSchema: { type: 'object', properties: { from: NAME, to: NAME, play: { type: 'boolean' } }, required: ['to'] }, execute: showRoute },
    { name: 'wormhole', description: 'Fly through a wormhole: a thread between two artists who worked together but belong to very different music. Name an artist to use one of theirs, or leave it out for a surprise. Nothing is played.', inputSchema: { type: 'object', properties: { artist: NAME } }, execute: goThrough },
    { name: 'set_effects', description: 'Change how the sky is drawn. how_alike: 100 = every style is its own cloud, lower joins similar styles into islands, 0 = one continent. gravity = the sky bends toward the artist playing. wormholes = show the threads.', inputSchema: { type: 'object', properties: { how_alike: { type: 'number', minimum: 0, maximum: 100 }, gravity: { type: 'boolean' }, wormholes: { type: 'boolean' } } },
      async execute({ how_alike: alike, gravity, wormholes }) {
        cloud.go(true);
        if (gravity !== undefined) { bend(gravity); say(gravity ? `The sky bends toward ${now.name}.` : 'Gravity is off.'); }
        if (wormholes !== undefined) { tunnels(wormholes); say(wormholes ? 'Tap a glowing thread to fly through it.' : 'Wormholes hidden.'); }
        if (alike !== undefined) { if (steps) clearRoute(); effects(true); sky.fit(); $('#alike').value = 100 - clamp(alike, 0, 100); await loosen(); say(threads.islands ? `Now it’s ${islandWords()}.` : 'Every style has its own cloud again.'); }
        return { how_alike: 100 - $('#alike').value, islands: threads.islands ? threads.islands.slice(0, 8).map(o => o.name) : null, gravity: sky.gravity, wormholes: threads.wormholes };
      } },
    { name: 'show_map', description: 'everyone = the whole sky of artists; mine = the closer map of the listener’s own artists.', inputSchema: { type: 'object', properties: { view: { type: 'string', enum: ['everyone', 'mine'] } }, required: ['view'] }, execute({ view }) { if (view === 'mine') { cloud.go(false); say('Here are your artists.'); } else { cloud.go(true); sky.fit(); say('Here’s everyone.'); } return { shown: view }; } },
    { name: 'control', description: 'Pause, resume or skip.', inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['pause', 'resume', 'skip'] } }, required: ['action'] }, execute({ action }) { if (action === 'skip') skip(); else { if (on !== (action === 'resume')) toggle(); say(on ? `Playing ${now.name}.` : 'Paused.'); } return state(); } },
    { name: 'whats_playing', description: 'What is playing, what is next and who the listener’s artists are.', inputSchema: { type: 'object', properties: {} }, execute: state }
  ];
  const act = (name, input = {}) => Promise.resolve().then(() => ACTIONS.find(o => o.name === name).execute(input));

  /* ---------- Clusters: playlists shaped like the galaxy. This browser remembers them ---------- */

  const MOST_IN = 12, MOST_CLUSTERS = 20;
  let clusters = [], shown = null, held = null, making = 0;
  try { const l = JSON.parse(localStorage.getItem('clusters')); if (Array.isArray(l)) clusters = l.filter(c => c && typeof c.name === 'string' && Array.isArray(c.list)).slice(0, MOST_CLUSTERS).map(c => ({ name: c.name.slice(0, 40), list: c.list.filter(o => o && typeof o.name === 'string').slice(0, MOST_IN).map(o => ({ id: o.id, name: o.name, album: typeof o.album === 'string' ? o.album : '' })) })); } catch (e) {}
  const saveClusters = () => { try { localStorage.setItem('clusters', JSON.stringify(clusters)); } catch (e) {} };
  const inWords = l => l.join(', ').replace(/, ([^,]*)$/, ' and $1');
  const freshName = (name, but) => { const used = clusters.filter(c => c !== but).map(c => plain(c.name)); let n = name = name.trim().slice(0, 36), i = 2; while (used.includes(plain(n))) n = `${name} ${i++}`; return n; };
  const findCluster = name => clusters.find(c => plain(c.name) === plain(name)) || clusters.find(c => ` ${plain(c.name)} `.includes(` ${plain(name)} `));
  const card1 = ({ mine, found }) => { const o = found || { id: idOf(mine), name: mine.name, album: mine.album || '' }; if (o.id === undefined) throw new Error(`${o.name} isn’t on the map, so they can’t join a cluster.`); return { id: o.id, name: o.name, album: o.album || '' }; };

  /* Everyone hangs on the one already in the web who is most like them, so a cluster is drawn and played along likeness */
  async function web(list) {
    const spots = new Map(await Promise.all(list.map(async o => [o, await sky.placeOf(o.id)]))), left = list.slice(1), out = [{ ...list[0] }], from = [list[0]];
    while (left.length) {
      let best = null;
      left.forEach(o => from.forEach((q, i) => { const a = spots.get(o), b = spots.get(q), d = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); if (!best || d < best.d) best = { o, i, d }; }));
      left.splice(left.indexOf(best.o), 1); from.push(best.o); out.push({ ...best.o, up: best.i, d: best.d });
    }
    return out;
  }
  async function showCluster(c) {
    const turnNo = ++making;
    if (!shown) held = sky.chosen;
    if (steps) clearRoute();
    effects(false); cloud.go(true);
    if (threads.islands) { $('#alike').value = 0; await loosen(); }
    /* the numbers can change when the map is made again */
    const ids = await Promise.all(c.list.map(numberOf));
    if (turnNo !== making) return false;
    c.list = c.list.map((o, i) => ({ ...o, id: ids[i] })).filter((o, i, l) => o.id !== null && l.findIndex(x => x.id === o.id) === i);
    shown = c; cloud.routing = true; drawClusters();
    if (c.list.length) { const w = await web(c.list); if (turnNo !== making || shown !== c) return false; await threads.light(w, { top: $('#cloud').offsetWidth < 700 ? 150 : 60, bottom: $('#clusters').offsetHeight + 50 }); }
    else threads.light(null);
    markStep();
    return true;
  }
  /* Close the cluster on the map. It goes on playing */
  function shutCluster() { making++; const was = shown; shown = null; held = null; $('#cloud').classList.remove('clustered'); if (was) { threads.light(null); cloud.routing = false; } $('#clusters').hidden = true; $('#clustersOpen').setAttribute('aria-expanded', false); shelve(); }
  function listClusters() {
    const was = sky.chosen || held; shutCluster(); held = was;
    if (steps) clearRoute();
    effects(false); cloud.go(true); $('#clusters').hidden = false; drawClusters();
  }
  function drawClusters() {
    const c = shown, who = sky.chosen || held || { name: now.name };
    $('#clusters').hidden = false; $('#clustersOpen').setAttribute('aria-expanded', true);
    $('#clusterName').hidden = $('#clusterPlay').hidden = $('#clusterBack').hidden = !c;
    $('#clusters').classList.toggle('open', !!c); $('#cloud').classList.toggle('clustered', !!c);
    $('#clusterNew').hidden = !!c; $('#clusterNew').textContent = `New around ${who.name}`;
    if (c) { $('#clusterName').value = c.name; $('#clusterPlay').textContent = pool && poolName === c.name ? 'Stop' : 'Play'; }
    const chip = (text, note, run, label) => { const b = make('button', { type: 'button' }, make('b', { textContent: text }), ...(note ? [make('i', { textContent: note })] : [])); b.setAttribute('aria-label', label); b.addEventListener('click', run); return make('li', {}, b); };
    $('#clusterList').replaceChildren(...(c ? c.list.map(o => { const li = chip(o.name, '', () => sky.meet(o.id), `Go to ${o.name}`); li.dataset.id = o.id; return li; }).concat([Object.assign(chip('Delete cluster', '', () => { deleteCluster(c); $('#clusterNew').focus({ preventScroll: true }); }, 'Delete this cluster'), { id: 'clusterDelete' })])
      : clusters.length ? clusters.map(k => chip(k.name, String(k.list.length), () => showCluster(k).then(ok => ok && say(`${k.name}: ${k.list.length} artists.`)), `${k.name}, ${k.list.length} artists. Open`))
      : [make('li', { className: 'none', textContent: 'No clusters yet. Make one around an artist, then add to it.' })]));
    editWord(); shelve();
  }
  /* The one button that adds whoever is picked to the open cluster, or takes them out */
  const target = () => { const c = sky.chosen; return c && c.name ? c : held && held.name ? held : null; };
  function editWord() {
    const b = $('#clusterEdit'), t = shown && target(), word = !t ? '' : shown.list.some(o => o.id === t.id) ? `Remove ${t.name}` : `Add ${t.name}`;
    b.hidden = !word; if (b.textContent !== word) b.textContent = word;
  }
  async function change(c, add, drop) {
    const not = [];
    add.forEach(o => { if (c.list.some(x => x.id === o.id)) not.push(`${o.name} is already in it.`); else if (c.list.length >= MOST_IN) not.push(`No room for ${o.name}: a cluster holds ${MOST_IN}.`); else c.list.push(o); });
    drop.forEach(o => { if (!c.list.some(x => x.id === o.id)) not.push(`${o.name} isn’t in it.`); c.list = c.list.filter(x => x.id !== o.id); });
    saveClusters(); held = null;
    if (pool && poolName === c.name) { if (c.list.length > 1) await playCluster(c, true); else endCluster(); }
    await showCluster(c); refresh();
    return not;
  }
  async function newCluster(list, name) {
    if (clusters.length >= MOST_CLUSTERS) throw new Error(`That’s ${MOST_CLUSTERS} clusters, the most this mockup keeps. Delete one first.`);
    const c = { name: freshName(name), list: list.filter((o, i) => list.findIndex(x => x.id === o.id) === i).slice(0, MOST_IN) };
    clusters.push(c); saveClusters(); await showCluster(c); held = null; editWord();
    return c;
  }
  async function growCluster(o, name) {
    say(`Finding artists like ${o.name}…`);
    const alike = await sky.around(o.id, 7);
    return newCluster([o, ...alike.map(x => ({ id: x.id, name: x.name, album: x.album || '' }))], name || `Around ${o.name}`);
  }
  /* Its artists join your map, linked by likeness, and the next song is always picked among them */
  async function playCluster(c, quietly) {
    if (c.list.length < 2) throw new Error('A cluster needs two artists before it can play.');
    const w = await web(c.list), all = [];
    const old = pool; pool = [...(old || [])];
    for (const o of w) { const a = await invite(o.id, o.name, o.album); all.push(a); pool.push(a); }
    w.forEach((o, i) => { if (i) { const a = all[i], b = all[o.up], like = clamp(Math.exp(-7 * o.d), 0.15, 0.9); if (!links.get(a).has(b)) { links.get(a).set(b, like); links.get(b).set(a, like); cloud.tie([[a.name, b.name, like]]); } } });
    all.forEach(a => join(a, all));
    trip = []; surprise = null; poolName = c.name;
    if (quietly && all.includes(now)) { pool = all; return refresh(); }
    const first = all.includes(now) ? now : all[0];
    pool = all; if (first === now) refresh(); else { why.set(first, `First from “${c.name}”.`); play(first); }
    if (shown) drawClusters(); markStep();
    say(`Playing the cluster “${c.name}”. ${heading()}`);
  }
  function endCluster() { pool = null; poolName = ''; if (shown) $('#clusterPlay').textContent = 'Play'; }
  function deleteCluster(c) { if (pool && poolName === c.name) { endCluster(); refresh(); } clusters = clusters.filter(x => x !== c); saveClusters(); listClusters(); say(`Deleted “${c.name}”.`); }
  async function clusterDo({ action, cluster, artists: names = [], around, play: go }) {
    const tell1 = c => ({ cluster: c.name, artists: c.list.map(o => o.name), playing: !!pool && poolName === c.name });
    if (action === 'make') {
      if (!around && !names.length) around = now.name;
      if (!around && names.length === 1) { around = names[0]; names = []; }
      const c = around && !names.length ? await growCluster(card1(await anyone(around)), cluster) : await newCluster(await Promise.all([...(around ? [around] : []), ...names].map(async n => card1(await anyone(n)))), cluster || `${names[0]} and others`);
      say(`“${c.name}”: ${c.list.length} artists.`);
      if (go) await playCluster(c);
      return tell1(c);
    }
    if (action === 'stop') { endCluster(); refresh(); say(`Back to everyone. ${heading()}`); return state(); }
    const c = cluster ? findCluster(cluster) : shown || clusters.find(k => pool && k.name === poolName) || (clusters.length === 1 ? clusters[0] : null);
    if (!c) throw new Error(cluster ? `No cluster called “${cluster}”.` : clusters.length ? `Which cluster? There’s ${inWords(clusters.map(k => k.name))}.` : 'There are no clusters yet.');
    if (action === 'delete') { deleteCluster(c); return { deleted: c.name }; }
    if (action === 'show') { await showCluster(c); say(`${c.name}: ${c.list.length} artists.`); }
    if (action === 'play') { await showCluster(c); await playCluster(c); }
    if (action === 'add' || action === 'remove') {
      const list = await Promise.all(names.map(async n => card1(action === 'remove' && c.list.some(o => plain(o.name) === plain(n)) ? { found: c.list.find(o => plain(o.name) === plain(n)) } : await anyone(n))));
      const not = await change(c, action === 'add' ? list : [], action === 'remove' ? list : []);
      say(not.join(' ') || `${inWords(list.map(o => o.name))} ${action === 'add' ? 'added to' : 'taken out of'} “${c.name}”.`);
    }
    return tell1(c);
  }

  /* ---------- Routes, wormholes and the other effects ---------- */

  let steps = null;
  const inBook = o => (o.found ? o.found : (id => id !== undefined && sky.book.find(b => b.id === id))((SKY_DATA.mine[o.mine.name] || [])[3] ?? o.mine.id));
  async function showRoute({ from, to, play: go }) {
    await sky.openBook();
    const [a, b] = [from ? await anyone(from) : { mine: now }, await anyone(to)].map(o => ({ name: (o.found || o.mine).name, at: inBook(o) }));
    if (a.at && a.at === b.at) throw new Error('That is the same artist twice.');
    say(`Looking for a way from ${a.name} to ${b.name}…`);
    const got = a.at && b.at ? await threads.route(a.at, b.at) : null;
    if (!got) { say(`I can’t find a way from ${a.name} to ${b.name} through people who worked together.`); return { found: false }; }
    if (shown || !$('#clusters').hidden) shutCluster();
    cloud.go(true); effects(false); if (threads.islands) { $('#alike').value = 0; await loosen(); }
    steps = got; drawRoute();
    await threads.light(got, { top: $('#cloud').offsetWidth < 700 ? 175 : 60, bottom: $('#route').offsetHeight + 50 });
    const n = got.length - 2;
    say(n ? `${a.name} to ${b.name}: ${n} ${n > 1 ? 'artists' : 'artist'} in between.` : `${a.name} and ${b.name}: ${got[1].why}.`);
    if (go) await playRoute();
    return { found: true, route: got.map((o, i) => (i ? { artist: o.name, link_to_the_one_before: o.why } : { artist: o.name })), playing: !!go };
  }
  function clearRoute() { steps = null; threads.light(null); drawRoute(); }
  function drawRoute() {
    $('#route').hidden = !steps; cloud.routing = !!steps;
    if (steps) {
      $('#steps').replaceChildren(...steps.map((o, i) => {
        const b = make('button', { type: 'button' }, make('b', { textContent: o.name })), li = make('li', {}, ...(i ? [make('i', { textContent: o.why })] : []), b);
        b.addEventListener('click', () => toStep(o, i));
        return li;
      }));
      $('#steps').scrollLeft = 0;
    }
    markStep(); shelve();
  }
  /* Which artist on the route is playing */
  function markStep() {
    if (shown) { const id = idOf(now), l = threads.lit; if (l) threads.playing = l.steps.findIndex(o => o.id === id); [...$('#clusterList').children].forEach(li => { if (li.firstChild.toggleAttribute) li.firstChild.toggleAttribute('aria-current', +li.dataset.id === id); }); return; }
    if (!steps) return;
    const i = steps.findIndex(o => o.id === ((SKY_DATA.mine[now.name] || [])[3] ?? now.id));
    [...$('#steps').children].forEach((li, k) => li.lastChild.toggleAttribute('aria-current', k === i));
    $('#playRoute').hidden = trip.length > 0;
    threads.playing = i;
  }
  function toStep(o, i) { if (shown) { say(`Here’s ${o.name}.`); return void sky.meet(o.id); } say(i ? `${steps[i - 1].name} and ${o.name}: ${o.why}.` : `The route starts at ${o.name}.`); sky.meet(o.id); }
  async function playRoute() {
    const mine = steps, all = [];
    if (!mine) return;
    for (const o of mine) { const a = await invite(o.id, o.name, o.album); if (steps !== mine) return; all.push(a); trip = all.slice(); }
    all.forEach((a, i) => { why.set(a, i ? `${all[i - 1].name} and ${a.name}: ${mine[i].why}.` : `First stop on the way to ${all[all.length - 1].name}.`); });
    all.forEach((a, i) => { if (i) { links.get(a).set(all[i - 1], 0.8); links.get(all[i - 1]).set(a, 0.8); } });
    /* already playing the first one? Then go on to the second when this song ends */
    if (all[0] === now) { surprise = null; trip = all.slice(1); refresh(); say(`On the way to ${all[all.length - 1].name}. ${trip[0].name} next.`); } else play(all[0]);
  }
  async function goThrough({ artist } = {}) {
    let id;
    if (artist) { await sky.openBook(); const o = await anyone(artist), at = inBook(o); id = at ? at.id : -1; }
    if (steps) clearRoute();
    if (shown) shutCluster();
    if (threads.islands) { $('#alike').value = 0; await loosen(); }
    cloud.go(true); tunnels(true);
    const r = await threads.jump(id);
    if (r === null) say(`No wormhole starts at ${artist}. Try another artist.`);
    return { arrived: !!r, message: $('#says').textContent };
  }
  const bend = yes => { sky.gravity = yes; $('#gravity').setAttribute('aria-pressed', yes); };
  const tunnels = yes => { threads.wormholes = yes; $('#tunnels').setAttribute('aria-pressed', yes); };
  const islandWords = () => { const n = threads.islands.length; return n === 1 ? 'one continent' : `${n} islands`; };
  async function loosen() {
    const v = +$('#alike').value;
    await threads.merge(v ? v / 100 : null);
    $('#alikeSays').textContent = threads.islands ? islandWords() : 'Every style';
    $('#alike').setAttribute('aria-valuetext', $('#alikeSays').textContent);
    $('#alike').style.setProperty('--at', v + '%');
  }
  function effects(yes) {
    $('#effects').hidden = !yes; $('#effectsOpen').setAttribute('aria-expanded', yes);
    if (yes && steps) clearRoute();
    if (yes) { shutCluster(); cloud.go(true); }
    shelve();
  }
  /* The player and the names keep clear of the strip at the bottom */
  const shelve = () => { cloud.foot = Math.max($('#route').offsetHeight, $('#effects').offsetHeight, $('#clusters').offsetHeight); };

  function visit(p) { if (steps) clearRoute(); if (shown) shutCluster(); cloud.go(true); sky.go(p.name); say(`Here’s ${lower(p.name)}: ${many(p.count)} artists.`); }
  function steer(list) {
    if (list.length === 1) return nudge(list[0].a, list[0].no ? -0.9 : 0.9);
    list.forEach(({ a, no }) => { a.want = clamp(a.want + (no ? -0.9 : 0.9), -1, 1); if (no && surprise === a) surprise = null; why.set(a, no ? 'You asked for less of them.' : 'You asked for more of them.'); });
    refresh();
    say(`${list.map(({ a, no }, i) => (i ? (no ? 'less ' : 'more ') : no ? 'Less ' : 'More ') + a.name).join(', ')}. ${heading()}`);
  }

  /* ---------- Plain requests, understood right here ---------- */

  /* Finds what to do, and whether every word was understood. Returns { run, sure } or nothing. */
  function understand(text) {
    const words = plain(text.replace(/n['’]t\b/g, 'nt')).split(' '), has = (...list) => list.some(x => ` ${words.join(' ')} `.includes(` ${x} `)), any = list => list.some(x => words.includes(x));
    /* "less" and "more" count for every name after them, until the other one is said: "less Poppy and Cannons, more Spiritbox" */
    const against = i => { for (let k = i - 1; k >= 0; k--) { if (LESS.includes(words[k])) return true; if (MORE.includes(words[k]) && !LESS.includes(words[k - 1])) return false; } return false; };
    const got = (run, ...spans) => ({ run, sure: words.every((x, i) => KNOWN.has(x) || spans.some(s => i >= s.i && i < s.i + s.n)) });
    const song = artists.filter(a => !a.guest).flatMap(a => a.songs.filter(t => !/^A song /.test(t)).map(t => ({ a, t, at: spot(words, t) }))).filter(o => o.at).sort((x, y) => y.at.n - x.at.n || x.at.d - y.at.d)[0];
    const named = artists.map(a => ({ a, at: [a.name, ...(nicknames[a.name] || [])].map(n => spot(words, n)).filter(Boolean).sort((x, y) => x.d - y.d)[0] })).filter(o => o.at).sort((x, y) => x.at.i - y.at.i).map(o => ({ a: o.a, at: o.at, no: against(o.at.i) }));
    const place = places().map(p => ({ p, at: spot(words, p.name) })).filter(o => o.at && !(o.p.name === 'Metal' && !any(GO) && words.length > 1)).sort((x, y) => y.at.n - x.at.n || x.at.d - y.at.d || y.p.name.length - x.p.name.length)[0];
    /* "how do I get from Metallica to Miles Davis", "Metallica to Miles Davis", "route to Björk", "connect Queen and Björk" */
    const trail = said => {
      const m = said.match(/^(?:.*\b(?:from|between)|connect|link)\s+(.+)$/i), only = said.match(/\b(?:route|path|way|get)\s+to\s+(.+)$/i), go = /^play\b/i.test(said);
      const know = n => own(n) || (sky.book && sky.book.exact.get(sky.flat(n)));
      const cut = (m ? m[1] : said).split(m ? /\s+(?:to|and|with)\s+/i : /\s+to\s+/i), glue = m ? (/^(connect|link)|between/i.test(said) ? ' and ' : ' to ') : ' to ';
      for (let i = 1; i < cut.length; i++) { const a = cut.slice(0, i).join(glue), b = cut.slice(i).join(glue); if (know(a) && know(b)) return { from: a, to: b, play: go }; }
      if (only && know(only[1])) return { to: only[1], play: go };
      return m && cut.length === 2 && !/^play\b/i.test(said) ? { from: cut[0], to: cut[1], guess: true } : null;
    };
    const yours = text.trim().replace(/[.!?]+$/, '').match(/^(?:please\s+)?(?:(add|save|keep)\s+(.+?)(?:\s+(?:to|in|as one of|among)\s+(?:my|your)\s+artists)?|(?:remove|delete|drop|take)\s+(.+?)\s+(?:from|off|out of)\s+(?:my|your)\s+artists)$/i);
    if (yours) {
      const n = yours[2] || yours[3], who = /^(this|them|it|this (artist|one|band))$/i.test(n) ? now.name : n, known = own(who) || (sky.book && sky.book.exact.get(sky.flat(who)));
      if (known || /\bartists$/i.test(text.trim())) return { sure: !!known, run: () => act('your_artists', yours[1] ? { add: [who] } : { remove: [who] }).catch(e => say(e.message.replace(/ Try find_artists.*/, ''))) };
    }
    const wayText = text.trim().replace(/[.!?]+$/, ''), way = /\b(to|and|with)\b/i.test(wayText) && trail(wayText);
    if (way && !(way.guess && !/^from\b|\b(get|route|path|way|connect|link)\b/i.test(wayText))) return { sure: !way.guess, run: () => act('show_route', { ...(way.from ? { from: way.from } : {}), to: way.to, play: way.play }).catch(e => say(/^No/.test(e.message) ? e.message.replace(/ Try find_artists.*/, '') : 'That is the same artist twice.')) };
    if (/\bclusters?\b/i.test(wayText)) {
      const s = wayText.replace(/^(please|can you|could you|i want to|let['’]s)\s+/i, '').replace(/\bplay ?clusters?\b/i, m => (/^\s*play ?clusters?\s*$/i.test(wayText) || /^play cluster\b/i.test(wayText) ? m : 'cluster')), q = n => n && n.trim().replace(/^["“']|["”']$/g, ''), run = o => ({ sure: true, run: () => act('play_cluster', o).catch(e => say(e.message.replace(/ Try find_artists.*/, ''))) });
      /* "Mumford and Sons" is one artist, "Queen and Björk" two */
      const know = n => own(n) || (sky.book && sky.book.exact.get(sky.flat(n)));
      const pairs = l => { const out = []; for (let i = 0; i < l.length;) { let n = l.length; while (n > i + 1 && !know(l.slice(i, n).join(' and '))) n--; out.push(l.slice(i, n).join(' and ')); i = n; } return out; };
      const split = t => (know(t) ? [t] : t.split(/\s*,\s*(?:and\s+)?/i).flatMap(n => (know(n) ? [n] : pairs(n.split(/\s+and\s+/i))))).map(n => (/^(this|them|this artist|this band)$/i.test(n) ? now.name : n)).filter(Boolean);
      let m = s.match(/^(?:make|create|build|start|new)\s+(?:me\s+)?(?:a\s+|an\s+)?(?:new\s+)?cluster\b(.*)$/i);
      if (m) { const called = m[1].match(/\s(?:called|named)\s+(.+?)(?=\s+(?:around|like|near|from|with|of|for)\s|$)/i), from = m[1].replace(called ? called[0] : '', '').match(/\s(?:around|like|near|from|with|of|for)\s+(.+)$/i), list = from ? split(from[1]) : []; if (list.every(know) || !claude) return run({ action: 'make', ...(called ? { cluster: q(called[1]) } : {}), ...(list.length > 1 ? { artists: list } : list.length ? { around: list[0] } : {}) }); return null; }
      m = s.match(/^(add|put|remove|take|drop)\s+(.+?)\s+(?:to|in|into|from|out of)\s+(?:the\s+|my\s+|this\s+)?(?:(.*?)\s*cluster|cluster\s+(.+))$/i);
      if (m) return run({ action: /add|put/i.test(m[1]) ? 'add' : 'remove', artists: split(m[2]), ...(q(m[3] || m[4]) ? { cluster: q(m[3] || m[4]) } : {}) });
      m = s.match(/^(play|show|open|go to|stop|delete)\s+(?:the\s+|my\s+|this\s+)?(?:cluster\s+(.+)|(.*?)\s*cluster)$/i);
      if (m) return run({ action: /play/i.test(m[1]) ? 'play' : /stop|delete/i.test(m[1]) ? m[1].toLowerCase() : 'show', ...(q(m[2] || m[3]) ? { cluster: q(m[2] || m[3]) } : {}) });
      if (/^(show |open )?(my |the |your )?clusters$/i.test(s)) return { sure: true, run() { listClusters(); say(clusters.length ? 'Here are your clusters.' : 'No clusters yet. Make one around any artist.'); } };
    }
    const off = any(['off', 'hide', 'no', 'without', 'remove', 'stop']);
    if (any(['wormhole', 'wormholes'])) {
      const who = wayText.match(/\b(?:from|of|by|for)\s+(.+)$/i);
      return { sure: true, run: () => (off ? act('set_effects', { wormholes: false }) : any(['show', 'on']) && !who ? act('set_effects', { wormholes: true }) : act('wormhole', who ? { artist: who[1] } : {}).catch(e => say(e.message.replace(/ Try find_artists.*/, '')))) };
    }
    if (any(['gravity'])) return { sure: true, run: () => act('set_effects', { gravity: !off }) };
    if (any(['merge', 'continent', 'islands', 'unmerge']) || has('split the clouds', 'separate the clouds')) { const n = words.map(Number).find(v => v >= 0 && v <= 100); return { sure: true, run: () => act('set_effects', { how_alike: off || has('split', 'separate', 'unmerge') ? 100 : n !== undefined && !Number.isNaN(n) ? n : any(['continent']) ? 0 : 45 }) }; }
    /* Someone from the sky, by their whole name: "play Radiohead" */
    const rest = text.trim().replace(/[.!?]+$/, '').replace(/^((please|can you|could you|i want to|i'd like to|let's|hey|ok)[ ,]+)*/i, '').match(/^(?:(play|put on|hear|listen to|find|show me|show|go to|queue|more)\s+)?(?:(?:some|something by|music by|songs by|a song by)\s+)?(.+?)(\s+(?:next|please|now))?$/i);
    const exact = sky.book && rest && (rest[1] || words.length > 1 || !KNOWN.has(words[0])) && !/^(something|some|anything|a|my|your)\b/i.test(rest[2]) && sky.book.exact.get(sky.flat(rest[2]));
    const close = [song, named[0], place].some(o => o && !o.at.d);
    if (exact && !close && !(named.length > 1)) return { sure: true, run: () => (!rest[1] && !rest[3] || /find|show|go to/i.test(rest[1] || '') ? act('show_artist', { artist: exact.name }) : bring(exact, /queue|more/i.test(rest[1] || '') || /next/i.test(rest[3] || ''))) };
    if (song && !against(song.at.i) && !(song.at.n < 2 && any(GO))) return got(() => { why.set(song.a, 'You asked for this one.'); play(song.a, song.t); }, song.at, ...named.map(o => o.at));
    /* just a name: go to them. "play", "more" or "less" with it does that instead */
    if (named.length === 1 && named[0].at.n === words.length) return got(() => act('show_artist', { artist: named[0].a.name }), named[0].at);
    if (named.length === 1) { const { a, no, at } = named[0]; return got(() => { if (!no && any(['play', 'now'])) { why.set(a, 'You asked for them.'); play(a); } else nudge(a, no ? -0.9 : 0.9); }, at); }
    if (named.length) return got(() => steer(named), ...named.map(o => o.at));
    if (place && !against(place.at.i)) return got(() => visit(place.p), place.at);
    if (has('everything', 'everyone', 'whole sky', 'zoom out', 'all artists')) return got(() => act('show_map', { view: 'everyone' }));
    if (has('my artists', 'your artists')) return got(() => act('show_map', { view: 'mine' }));
    if (has('dark', 'light') && (words.length === 1 || any(['mode', 'lights']))) return got(() => { if (has('dark') !== THEME.dark) THEME.flip(); say(THEME.dark ? 'Lights off.' : 'Lights on.'); });
    if (has('skip', 'next', 'another')) return got(skip);
    if (has('pause', 'stop')) return got(() => act('control', { action: 'pause' }));
    if (has('surprise', 'random', 'different', 'new', 'bored', 'anything')) return got(moods.surprise);
    const at = list => words.findIndex(x => list.includes(x)), h = at(HEAVY), s = at(SOFT);
    if (h >= 0 || s >= 0) { const heavy = h >= 0 && (s < 0 || against(s)); return { ...got(against(heavy ? h : s) !== heavy ? moods.heavier : moods.calmer), prompt: true }; }
    if (words.every(x => KNOWN.has(x)) && has('play', 'resume')) return got(() => act('control', { action: 'resume' }));
    return null;
  }

  /* ---------- Claude, for everything else ---------- */

  let claude = null, voice = null, ears = null, thinking = null;
  const talk = [];
  const use = name => (window.claude && window.claude.use ? window.claude.use(name).catch(() => null) : Promise.resolve(null));
  const BRIEF = `You are the agent inside a music player. The listener types or talks to you, and you act with the tools. It is a mockup: nothing really plays, but the screen changes as if it did.
Act first, then answer in one short sentence of at most 18 words, in the listener's language, as plain text. Don't list options or ask back unless you truly can't tell what they want.
When they describe music ("something heavier", "something with a brighter mood", "like Radiohead but sadder", "90s Bristol trip hop"), look for it: choose one well-known artist who fits, compared with what is playing if they compare, play them with play_artist, and say in a few words why they fit. When they give only an artist's name, or part of one, use show_artist and don't play. Use steer, and set_mood only when they want a lasting change to what comes next. Use show_genre when they want to look around, play_cluster to make, change or play a cluster (their word for a playlist shaped like the map), show_route for how two artists connect, wormhole for a leap into different music. If a tool says a name isn't found, try another fitting artist. Only say you did what a tool confirmed.`;
  async function consult(text) {
    if (thinking) thinking.abort();
    const mine = thinking = new AbortController();
    say('Looking…');
    try {
      const r = await claude([...talk, { role: 'user', content: `${BRIEF}\n\nNow: ${JSON.stringify(state())}\n\nThe listener says: ${text}` }], { signal: mine.signal, tools: ACTIONS.map(t => ({ ...t, execute: input => { if (mine.signal.aborted) throw new Error('The listener asked for something else.'); return t.execute(input || {}); } })) });
      if (mine.signal.aborted) return true;
      const reply = r.text.replace(/\s+/g, ' ').trim();
      if (reply) say(reply);
      talk.push({ role: 'user', content: text }, { role: 'assistant', content: reply || 'Done.' }); talk.splice(0, talk.length - 8);
      return true;
    } catch (e) {
      if (mine.signal.aborted) return true;
      if (e && e.code === 'not_granted') claude = null;
      return false;
    } finally { if (thinking === mine) thinking = null; }
  }

  /* Every request comes through here, typed or spoken */
  let latest = 0;
  async function hear(text, aloud, toAgent) {
    const turnNo = ++latest;
    if (thinking) thinking.abort();
    if (toAgent && claude && await consult(text)) return;
    if (turnNo !== latest) return;
    let plan1 = understand(text);
    if (!(plan1 && plan1.sure) && !sky.book) { say('One moment…'); await sky.openBook(); if (turnNo !== latest) return; plan1 = understand(text); }
    try {
      /* describing music is for the agent to look into; without one, the simple rules do what they can */
      if (plan1 && plan1.sure && !(plan1.prompt && claude)) await plan1.run();
      else if (!(claude && await consult(text))) {
        if (turnNo !== latest) return;
        if (plan1) await plan1.run();
        else {
          const near = sky.lookUp(text.replace(/^(play|find|show me|put on)\s+/i, ''), 3);
          /* no agent to ask: the closest name it is */
          if (near.length && near[0].flat.startsWith(sky.flat(text))) return void await act('show_artist', { artist: near[0].name });
          if (!near.length && /\b(something|anything|some|music|mood|vibe)\b/i.test(text)) return void say('Looking for that needs an agent. “Something calmer” or “something heavier” work without one.');
          say(near.length ? `I can’t find exactly that. Did you mean ${near.map(o => o.name).join(', ').replace(/, ([^,]*)$/, ' or $1')}?` : `I don’t know “${text.length > 40 ? text.slice(0, 39) + '…' : text}”. Try an artist, a genre or a mood.`);
        }
      }
    } catch (e) { say('That didn’t work. Try asking another way.'); }
    if (aloud && voice && turnNo === latest) voice.speak($('#says').textContent).catch(e => { if (e && e.code === 'not_granted') voice = null; });
  }

  /* ---------- Talking ---------- */

  const mic = $('#mic');
  const hint = () => (claude ? 'Search, or ask the agent' : 'Artist, song or genre');
  let listening = false, heard = '', quiet = 0;
  function finish() { clearTimeout(quiet); const text = heard.trim(); heard = ''; $('#words').value = ''; if (text) hear(text, true); }
  function ear(yes) {
    listening = yes;
    mic.setAttribute('aria-pressed', yes); mic.setAttribute('aria-label', yes ? 'Stop listening' : 'Talk to the agent');
    $('#words').placeholder = yes ? 'Listening…' : hint();
  }
  mic.addEventListener('click', () => {
    if (listening) { ears.stop().catch(() => {}); return; }
    heard = ''; if (voice) voice.stop();
    /* asked for straight from the press, as the browser needs */
    const go = ears.start();
    ear(true);
    go.catch(e => { ear(false); if (e && e.code === 'not_granted') { mic.hidden = true; say('No microphone, then. You can still type.'); } else say('I couldn’t hear anything. Try again, or type.'); });
  });
  Promise.all([use('sample'), use('tts')]).then(([a, b]) => { claude = a; voice = b; if (!listening) $('#words').placeholder = hint(); });
  use('dictation').then(d => {
    if (!d) return;
    ears = d; mic.hidden = false;
    d.onPartial(({ text }) => { clearTimeout(quiet); $('#words').value = (heard + ' ' + text).trim(); });
    /* a settled phrase, then a short silence: that's the request */
    d.onFinal(({ text }) => { heard = (heard + ' ' + text).trim(); $('#words').value = heard; clearTimeout(quiet); quiet = setTimeout(() => { ears.stop().catch(() => {}); }, 1000); });
    d.onState(({ state: s }) => { if (s === 'idle' && listening) { ear(false); finish(); } });
  });

  /* Under the box: only names that match what's typed. With an agent connected, the last line hands it the words as they are. */
  const box = $('#words'), ideas = $('#ideas');
  let offers = [], lit = -1;
  function suggest(text) {
    const t = plain(text);
    if (!t) return [];
    const starts = n => (plain(n).startsWith(t) ? 2 : ` ${plain(n)}`.includes(` ${t}`) ? 1 : 0);
    const all = [
      ...artists.map(a => ({ name: a.name, kind: a === now ? 'playing' : 'artist', run: () => act('show_artist', { artist: a.name }) })),
      ...artists.filter(a => !a.guest).flatMap(a => a.songs.filter(s => !/^A song /.test(s)).map(s => ({ name: s, kind: a.name, run() { why.set(a, 'You picked this one.'); play(a, s); } }))),
      ...places().map(p => ({ name: p.name, kind: 'genre', run: () => visit(p) }))
    ];
    const out = all.map(o => ({ o, v: starts(o.name) })).filter(x => x.v).sort((x, y) => y.v - x.v).slice(0, 4).map(x => x.o);
    /* then anyone in the sky */
    const more = sky.lookUp(text, 6).filter(o => !out.some(x => x.name === o.name)).map(o => ({ name: o.name, kind: 'in the sky', run: () => act('show_artist', { artist: o.name }) }));
    const found = [...out, ...more].slice(0, 6);
    return claude ? [...found.slice(0, 5), { name: text.trim(), kind: 'ask the agent', run: () => hear(text, false, true) }] : found;
  }
  function light(i) {
    lit = i;
    [...ideas.children].forEach((li, k) => li.setAttribute('aria-selected', k === i));
    if (i < 0) box.removeAttribute('aria-activedescendant'); else box.setAttribute('aria-activedescendant', 'idea' + i);
  }
  function offer(list) {
    offers = list;
    ideas.replaceChildren(...list.map((o, i) => {
      const li = make('li', { id: 'idea' + i }, make('b', { textContent: o.name }), make('i', { textContent: o.kind }));
      li.setAttribute('role', 'option');
      li.addEventListener('click', () => take(o));
      return li;
    }));
    ideas.hidden = !list.length;
    box.setAttribute('aria-expanded', !!list.length);
    light(-1);
  }
  function take(o) { box.value = ''; offer([]); o.run(); }
  box.addEventListener('focus', () => { offer(suggest(box.value)); sky.openBook().then(() => { if (document.activeElement === box && box.value && !ideas.hidden) offer(suggest(box.value)); }); });
  box.addEventListener('click', () => { if (ideas.hidden) offer(suggest(box.value)); });
  box.addEventListener('input', () => offer(suggest(box.value)));
  box.addEventListener('blur', () => offer([]));
  /* a press on a suggestion mustn't take the focus, or the list would close first */
  ideas.addEventListener('pointerdown', e => e.preventDefault());
  ideas.addEventListener('mousedown', e => e.preventDefault());
  box.addEventListener('keydown', e => {
    const n = offers.length;
    if (e.key === 'Escape' && n) { e.preventDefault(); offer([]); }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && n) { e.preventDefault(); light(e.key === 'ArrowDown' ? (lit + 1) % n : lit <= 0 ? n - 1 : lit - 1); }
  });
  $('#ask').addEventListener('submit', e => {
    e.preventDefault();
    if (lit >= 0) return take(offers[lit]);
    const text = box.value.trim();
    if (!text) return box.focus();
    box.value = ''; offer([]);
    hear(text);
  });

  /* ---------- Details ---------- */

  const peek = $('#peek');
  let opener = null;
  const cover = yes => ['.top', '.agent', '.cloud', '.next'].forEach(q => { $(q).inert = yes; });
  peek.addEventListener('close', () => { cover(false); if (opener && opener.isConnected) opener.focus({ preventScroll: true }); });
  peek.addEventListener('keydown', e => { if (e.key === 'Escape') peek.close(); });
  function open(a) {
    const facts = [];
    if (a.rank) facts.push(['Rank', '#' + a.rank + ' artist'], ['Streams', a.streams.toLocaleString('en-US')], ['Share of your year', (a.streams / D.totalStreams * 100).toFixed(1) + '%']);
    if (a.months) facts.push(['Featured in', a.months]);
    $('#peekPic').src = a.pic;
    $('#peekName').textContent = a.name;
    const place = plan.indexOf(a);
    const close = [...links.get(a)].sort((x, y) => y[1] - x[1]).slice(0, 3).map(([o]) => o.name);
    facts.unshift(['Closest to', close.join(', ')]);
    $('#peekWhy').textContent = (a === now ? 'Playing now. ' : place === 0 ? 'Up next. ' : place > 0 ? 'Coming up soon. ' : a.lean > 0.45 ? 'A possible pick. ' : 'A long shot right now. ') + reason(a);
    $('#peekFacts').replaceChildren(...facts.map(([k, v]) => make('div', {}, make('dt', { textContent: k }), make('dd', { textContent: v }))));
    $('#peekSongs').replaceChildren(...a.songs.map(s => {
      const b = make('button', { type: 'button', textContent: s });
      b.setAttribute('aria-label', 'Play ' + s);
      b.addEventListener('click', () => { peek.close(); why.set(a, 'You picked this one.'); play(a, s); });
      return make('li', {}, b);
    }));
    const word = keepWord(a); $('#peekKeep').hidden = !word; $('#peekKeep').textContent = word;
    $('#peekKeep').onclick = () => { peek.close(); flip({ id: idOf(a), name: a.name, album: a.album || '' }); };
    $('#more').onclick = () => { peek.close(); nudge(a, 0.7); };
    $('#less').onclick = () => { peek.close(); nudge(a, -0.7); };
    /* stays inside the panel; the rest of the app is still usable */
    cover(true);
    opener = document.activeElement;
    peek.show();
    $('#peekClose').focus();
    peek.scrollTop = 0;
  }
  $('#peekClose').addEventListener('click', () => peek.close());
  peek.addEventListener('click', e => { if (e.target === peek) peek.close(); });

  /* ---------- The spec (demo): the Spec button, or #spec in the address ---------- */

  const spec = $('#spec');
  const openSpec = () => { if (spec.open) return; if (large.open) large.close(); cover(true); spec.show(); spec.scrollTop = 0; $('#specClose').focus({ preventScroll: true }); };
  $('#specOpen').addEventListener('click', openSpec);
  $('#specClose').addEventListener('click', () => spec.close());
  spec.addEventListener('close', () => { cover(false); if (location.hash === '#spec') history.replaceState(null, '', location.pathname + location.search); $('#specOpen').focus({ preventScroll: true }); });
  spec.addEventListener('keydown', e => { if (e.key === 'Escape') spec.close(); });
  addEventListener('hashchange', () => { if (location.hash === '#spec') openSpec(); });

  /* ---------- Large player: opens from the song on the card ---------- */

  const large = $('#large');
  $('#enlarge').addEventListener('click', () => { cover(true); large.show(); large.scrollTop = 0; $('#bigToggle').focus({ preventScroll: true }); });
  $('#largeClose').addEventListener('click', () => large.close());
  large.addEventListener('close', () => { cover(false); $('#enlarge').focus({ preventScroll: true }); });
  large.addEventListener('keydown', e => { if (e.key === 'Escape') large.close(); });
  $('#bigKeep').addEventListener('click', () => flip({ id: idOf(now), name: now.name, album: now.album || '' }));
  $('#bigLess').addEventListener('click', () => nudge(now, -0.7));
  $('#bigMore').addEventListener('click', () => nudge(now, 0.7));

  /* ---------- Progress bar: a clock stands in for a real player ---------- */

  const seeks = [$('#seek'), $('#bigSeek')], length = D.sampleLength;
  const clock = s => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
  function draw() {
    const part = at / length;
    if (!holding) seeks.forEach(el => { el.value = part * 1000; });
    seeks.forEach(el => el.style.setProperty('--at', part * 100 + '%'));
    seeks.forEach(el => el.setAttribute('aria-valuetext', clock(at) + ' of ' + clock(length)));
    $('#timeNow').textContent = $('#bigNow').textContent = clock(at);
  }
  function tick(t) {
    if (!on) return;
    if (!holding) at += Math.max(0, t - before) / 1000;
    before = t;
    if (at >= length) play(plan[0], undefined, true); else draw();
    requestAnimationFrame(tick);
  }
  function toggle() {
    on = !on;
    ['#toggle', '#bigToggle'].forEach(q => $(q).setAttribute('aria-label', on ? 'Pause' : 'Play'));
    ['#toggleIcon', '#bigIcon'].forEach(q => $(q).setAttribute('d', on ? PAUSE : PLAY));
    before = performance.now();
    if (on) requestAnimationFrame(tick);
  }
  ['#toggle', '#bigToggle'].forEach(q => $(q).addEventListener('click', toggle));
  ['#skip', '#bigSkip'].forEach(q => $(q).addEventListener('click', skip));
  seeks.forEach(el => {
    el.addEventListener('input', () => { holding = true; at = Math.min(el.value / 1000, 0.999) * length; draw(); });
    el.addEventListener('change', () => { holding = false; draw(); });
  });
  $('#timeAll').textContent = $('#bigAll').textContent = clock(length);

  /* ---------- Start ---------- */

  const sky = window.Sky({ canvas: $('#skyDots'), over: $('#skyNames') });
  const cloud = window.Cloud({ sky, box: $('#cloud'), wisps: $('#wisps'), who: $('#who'), card: $('#card'), artists, links: D.links, zoomIn: $('#zoomIn'), zoomOut: $('#zoomOut'), zoomAll: $('#zoomAll') }, {
    open,
    steer: nudge,
    /* your own artists in the sky: the first press goes to them, the next opens their details */
    visit(a) { const id = idOf(a); if (id === undefined || (sky.chosen && sky.chosen.id === id)) return false; sky.meet(id); return true; },
    async enter() { const c = sky.chosen; if (!c) { const id = idOf(now); if (id !== undefined) { await sky.meet(id); say(`Here’s ${now.name}. Arrow keys go on to artists nearby.`); } } else if (c.id === idOf(now)) say(`${now.name} is already playing.`); else $('#pick').click(); },
    async hop(a, x, y) {
      if (a && idOf(a) !== undefined) { await sky.placeOf(idOf(a)); sky.choose(idOf(a)); }
      const id = await sky.hop(x, y); if (id === null) return;
      for (let i = 0; i < 60 && !sky.nameOf(id); i++) await new Promise(ok => setTimeout(ok, 50));
      if (sky.chosen && sky.chosen.id === id && sky.nameOf(id)) say(`Here’s ${sky.nameOf(id)}.`);
    },
    view(yes) { $('#view').textContent = yes ? 'Your artists' : 'Whole sky'; told = ''; }
  });
  const threads = window.Threads({ canvas: $('#skyWorms'), sky, box: $('#cloud') }, { through(a, b, how) { say(`From ${a.name} to ${b.name}: ${how}.`); }, step: toStep, riding(yes) { $('#cloud').classList.toggle('riding', yes); } });
  ['pointerdown', 'wheel', 'keydown'].forEach(n => $('#cloud').addEventListener(n, () => { touched = performance.now(); }, { passive: true }));
  /* the keys work before anything has been clicked, too */
  addEventListener('keydown', e => { if (e.target === document.body && /^(Arrow|Enter|Escape|[-+=_]$)/.test(e.key)) { const c = $('#cloud'); if (c.inert) return; e.preventDefault(); c.focus({ preventScroll: true }); c.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, shiftKey: e.shiftKey, bubbles: true, cancelable: true })); } });
  const attempt = p => Promise.resolve(p).catch(e => say(e.message));
  $('#clustersOpen').addEventListener('click', () => { if ($('#clusters').hidden) listClusters(); else shutCluster(); });
  $('#clustersClose').addEventListener('click', () => { shutCluster(); $('#clustersOpen').focus({ preventScroll: true }); });
  $('#clusterBack').addEventListener('click', () => { listClusters(); $('#clusterNew').focus({ preventScroll: true }); });
  $('#clusterNew').addEventListener('click', () => { const t = target() || { id: idOf(now), name: now.name, album: now.album || '' }; attempt((async () => { if (t.id === undefined) throw new Error(`${t.name} isn’t on the map. Pick another artist first.`); await sky.openBook(); const o = sky.book.find(x => x.id === t.id), c = await growCluster({ id: t.id, name: t.name, album: o ? o.album || '' : t.album || '' }); say(`“${c.name}”: ${c.list.length} artists.`); })()); });
  $('#clusterPlay').addEventListener('click', () => { if (pool && poolName === shown.name) { endCluster(); refresh(); say(`Back to everyone. ${heading()}`); } else attempt(playCluster(shown)); });
  $('#clusterName').addEventListener('change', () => { const c = shown, box1 = $('#clusterName'); if (!c) return; if (box1.value.trim()) { const was = c.name; c.name = freshName(box1.value, c); if (poolName === was) poolName = c.name; saveClusters(); } box1.value = c.name; });
  $('#clusterEdit').addEventListener('click', () => { const t = target(), c = shown; if (!t || !c) return; attempt((async () => { await sky.openBook(); const o = sky.book.find(x => x.id === t.id), gone = c.list.some(x => x.id === t.id), one = { id: t.id, name: t.name, album: o ? o.album || '' : '' }, not = await change(c, gone ? [] : [one], gone ? [one] : []); say(not.join(' ') || `${t.name} ${gone ? 'taken out of' : 'added to'} “${c.name}”.`); })()); });
  $('#effectsOpen').addEventListener('click', () => { effects($('#effects').hidden); if (!$('#effects').hidden) say('Drag the slider to join similar clouds.'); });
  $('#effectsClose').addEventListener('click', () => { effects(false); $('#effectsOpen').focus({ preventScroll: true }); });
  $('#alike').addEventListener('input', loosen);
  $('#alike').addEventListener('pointerdown', () => { if (!sky.out) sky.fit(); });
  $('#gravity').addEventListener('click', () => bend(!sky.gravity));
  $('#tunnels').addEventListener('click', () => tunnels(!threads.wormholes));
  $('#playRoute').addEventListener('click', () => { playRoute(); });
  $('#routeClose').addEventListener('click', () => { clearRoute(); say('Route cleared.'); $('#cloud').focus({ preventScroll: true }); });
  $('#routeTo').addEventListener('click', async () => { const c = sky.chosen; if (!c) return; await sky.openBook(); const to = sky.book.find(o => o.id === c.id); if (to) showRoute({ to: to.name }).catch(e => say(e.message)); else say(`${c.name} isn’t well known enough for me to find a route.`); });
  new ResizeObserver(shelve).observe($('#cloud'));
  $('#drag').addEventListener('click', e => { cloud.moves = !cloud.moves; e.currentTarget.textContent = cloud.moves ? 'Drag: move' : 'Drag: turn'; });
  $('#pick').addEventListener('click', async () => { const c = sky.chosen; if (!c) return; await sky.openBook(); const o = sky.book.find(x => x.id === c.id); bring({ id: c.id, name: c.name, album: o && o.album }); });
  $('#keep').addEventListener('click', async () => { const c = sky.chosen; if (!c) return; await sky.openBook(); const o = sky.book.find(x => x.id === c.id); await flip({ id: c.id, name: c.name, album: o ? o.album : '' }); });
  $('#view').addEventListener('click', () => cloud.go(!$('#cloud').classList.contains('sky')));

  /* What part of the sky this is. Checked now and then, not every frame. */
  let told = '', result = '';
  function tell() {
    if (!$('#cloud').classList.contains('sky') || !$('#cloud').offsetWidth) return;
    const c = sky.chosen, n = c || sky.testing ? 0 : sky.count();
    if (c || sky.testing) result = '';
    const text = c ? (c.name ? `${c.name}: ${c.style === c.style.toUpperCase() ? c.style : c.style.toLowerCase()}` : '…') : sky.testing ? 'Testing…' : result || (sky.out ? `${many(n)} artists from MusicBrainz` : `${n > 5000 ? 'About ' + many(Math.round(n / 100) * 100) : many(n)} artists in view`);
    const pick = $('#pick'); pick.hidden = !(c && c.name) || now.name === c.name; if (c && c.name) pick.textContent = 'Play ' + c.name;
    $('#cloud').classList.toggle('picked', !!c); editWord();
    $('#routeTo').hidden = pick.hidden || !!steps || !!shown;
    const word = c && c.name ? keepWord(byId(c.id)) : ''; $('#keep').hidden = !word; if (word && $('#keep').textContent !== word) $('#keep').textContent = word;
    if (text !== told) $('#count').textContent = told = text;
  }
  setInterval(tell, 250);
  $('#speed').addEventListener('click', () => {
    if (sky.testing) return;
    result = '';
    sky.speed(r => { result = `${Math.round(r.fps)} frames a second on this device. Slowest: ${Math.round(r.slow)} ms. Up to ${many(r.dots)} dots at once.`; setTimeout(() => { result = ''; }, 20000); });
  });

  if (location.hash === '#spec') openSpec();
  /* For any agent: MUSIC.tools is the list above, ready to hand to a model; MUSIC.do('play_artist', { artist: 'Radiohead' })
     runs one; MUSIC.ask('something calmer') does what typing it would. */
  window.MUSIC = { tools: ACTIONS, do: act, ask: hear };
  window.SKY = sky; window.THREADS = threads; /* for checks */
  play(artists[0]);
  comeBack();
})();
