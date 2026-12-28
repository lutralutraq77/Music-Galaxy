/* What to play next comes from the simple rules in this file. Finding songs and their sound is up to the Rust side: see core.js.
   Everything an agent can do is in ACTIONS below, one list with names, descriptions and inputs. Typing, and later
   talking and agents, all go through it. */
(function () {
  'use strict';
  const D = window.CLOUD, $ = q => document.querySelector(q), artists = D.artists;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const make = (tag, props = {}, ...kids) => { const el = Object.assign(document.createElement(tag), props); el.append(...kids); return el; };
  /* the first sentence leads, the rest is quieter */
  const say = text => {
    const [, lead, rest] = /^(.{6,}?[.?!…]”?)(\s.+)$/s.exec(text) || [0, text, ''], more = document.createElement('span');
    more.textContent = rest; $('#says').replaceChildren(lead, ...(rest ? [more] : [])); $('#bigSays').textContent = text;
  };
  const PLAY = 'M2 0l10 6-10 6z', PAUSE = 'M1 0h3.5v12H1zM7.5 0H11v12H7.5z';

  /* silent: nothing has been played since the app started */
  let silent = true;
  let now = null, song = '', mood = null, on = false, at = 0, holding = false;
  const turn = new Map(), why = new Map();
  /* want = your steering (-1 less .. 1 more), tired = 1 just played, lean = how likely to play next (worked out below) */
  /* a.found = their real songs by title, once looked up. Until then they have one stand-in. */
  const UNKNOWN = 'A song of theirs', nobody = () => ({ songs: [UNKNOWN], albums: [], found: new Map(), album: '', mbid: null });
  /* whoever was kept is yours. At the very first start that is everyone in data.js */
  const samples = artists.slice(), keptArtists = CORE.kept.artists;
  CORE.first = samples.map(a => ({ name: a.name, album: '', mbid: null, place: null }));
  if (keptArtists) artists.splice(0, artists.length, ...samples.filter(a => keptArtists.some(k => k.name === a.name)));
  artists.forEach(a => { Object.assign(a, nobody()); a.want = 0; a.tired = 0; a.lean = 0; const k = (keptArtists || []).find(o => o.name === a.name); if (k) { a.album = k.album; a.mbid = k.mbid; } });
  const links = new Map(artists.map(a => [a, new Map()]));

  /* ---------- Choosing ---------- */

  let plan = [], route = [], goal = null, surprise = null;
  /* What your listening says (the Rust side works it out). Until there is enough of it, the counts in data.js stand in */
  const ENOUGH = 50;
  let taste = CORE.taste, fans = new Map();
  const learnt = t => { taste = t; fans = new Map(t.artists.flatMap((o, i) => o.names.map(name => [name, { ...o, rank: o.plays ? i + 1 : null }]))); };
  learnt(taste);
  const byOwn = () => taste.plays >= ENOUGH, playsOf = a => (byOwn() ? fans.get(a.name)?.plays : a.streams) || 0, rankOf = a => (byOwn() ? fans.get(a.name)?.rank : a.rank) || null;
  /* a song played to the end makes someone likelier, a skip less likely */
  const habit = a => Math.exp(1.1 * (fans.get(a.name)?.lean || 0));
  const fit = a => (mood === null ? 0.5 + 0.5 * playsOf(a) / (byOwn() ? taste.artists[0].plays : 1042) : Math.exp(-4 * Math.abs(a.heavy - mood)));
  /* nothing of theirs can be played, or only something that may be by somebody else: never picked by itself */
  const worth = a => (a.mute ? 1e-6 : 1) * fit(a) * habit(a) * Math.exp(2.2 * a.want) * (1 - 0.95 * a.tired) * (circle() && circle().left(a) <= 0 ? 0.01 : 1);

  /* While a cluster plays, only its artists are in the running */
  let pool = null, poolName = '';
  /* What has played of it this time around, and which songs were chosen */
  let poolRound = null;
  /* Your queue: songs, albums and clusters you lined up. Each is one block, and plays before the agent's own picks */
  let queue = [], byQueue = false;
  const active = () => (queue.length ? queue[0].all || null : pool);
  const circle = () => (queue.length ? queue[0].round || null : poolRound);
  const roundNow = () => (queue[0] && queue[0].all ? queue[0].round : poolRound);
  const free = a => { const l = active(); return !l || l.includes(a); };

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
    /* two groups of artists may have nothing in common */
    if (!back.has(to)) return [to];
    for (let a = to; a !== from; a = back.get(a)) steps.unshift(a);
    return steps;
  }
  /* How many songs Up next lists */
  const LISTED = 8;
  /* steady: the picks to leave as they are, right after you moved a song in front of them */
  let later = [], heads = [], steady = [];
  /* Your queue comes first, then a route being played, then whoever is likeliest, playing those on the way there */
  function think() {
    /* asking for someone else, or for a route, ends the cluster. Songs from the queue only interrupt it */
    if (pool && ((!pool.includes(now) && !byQueue) || trip.length || (surprise && !pool.includes(surprise) && !queue.length))) endCluster();
    const block = queue[0], running = block && block.all ? block : null, inside = active();
    const want = running ? Math.min(3, running.left, running.all.filter(a => a !== now).length) : Math.min(3, (inside || artists).length - ((inside || artists).includes(now) ? 1 : 0));
    const likely = wander(now, [now]), most = Math.max(...likely.values()) || 1;
    artists.forEach(a => { a.lean = a === now ? 1 : Math.sqrt((likely.get(a) || 0) / most); });
    plan = []; route = []; goal = null; heads = [];
    if (!running) for (const b of queue) { if (b.kind === 'cluster') break; heads.push(b.a); }
    let from = now;
    const first = [...(surprise ? [surprise] : []), ...heads, ...trip, ...steady].filter((a, i, l) => a !== now && l.indexOf(a) === i);
    first.slice(0, 3).forEach(a => { plan.push(a); route.push([from, a]); from = a; });
    goal = plan[0] || null;
    while (plan.length < want) {
      const been = [now, ...plan], into = inside && !inside.includes(from);
      /* coming from outside a cluster, it opens with its first artist */
      const best = into ? (running && !running.started && !been.includes(running.all[0]) ? running.all[0] : inside.filter(a => !been.includes(a)).sort((x, y) => worth(y) - worth(x))[0]) : [...wander(from, been)].sort((x, y) => y[1] - x[1])[0][0];
      goal = goal || best;
      if (into) { route.push([from, best]); from = best; plan.push(best); continue; }
      path(from, best).forEach(a => { route.push([from, a]); from = a; if (!been.includes(a)) plan.push(a); });
    }
    const size = Math.max(want, Math.min(3, first.length));
    /* the songs after those, by the same rules: only for the list, not for the trail in the sky */
    later = [...plan.slice(size), ...first.slice(3)].filter((a, i, l) => a !== now && l.indexOf(a) === i);
    plan = plan.slice(0, size);
    later = later.filter(a => !plan.includes(a)).slice(0, LISTED);
    while (!running && plan.length + later.length < LISTED + heads.length) {
      const been = [now, ...plan, ...later], last = been[been.length - 1], next = (inside && !inside.includes(last) ? [] : [...wander(last, been)]).filter(([a]) => !been.includes(a)).sort((x, y) => y[1] - x[1])[0];
      if (!next) break;
      later.push(next[0]);
    }
    /* with one artist it goes on to another song of theirs */
    if (!plan.length) { plan = [now]; goal = now; }
    if (plan[0] !== now) route = route.slice(0, 1 + route.findIndex(([, a]) => a === plan[plan.length - 1]));
    plan.forEach((a, i) => { a.lean = Math.max(a.lean, [1, 0.8, 0.65][i]); });
  }
  /* What the agent has picked itself, to come after your queue */
  const picks = () => (queue[0] && queue[0].all ? [] : [...plan, ...later].filter(a => a !== surprise && !heads.includes(a) && !a.mute).slice(0, Math.max(3, LISTED - queue.length - (surprise ? 1 : 0))));

  const albumOf = (a, title) => (STAND_IN.test(title) ? '' : a.albums[a.songs.indexOf(title)]) || a.album || '';
  const upcoming = (a, round = roundNow()) => (round && round.next(a, queue.filter(b => b.kind === 'song' && b.a === a).map(b => b.title))) || a.songs[(turn.get(a) || 0) % a.songs.length];
  /* A song chosen for a cluster may not be among their best-known ones: then this is what to look for */
  function wantIn(round, a, title) {
    const o = round && round.who && round.who.get(a); if (!o || !(Clusters.playable(o) || []).includes(title)) return null;
    const from = Clusters.meant(o, title), t = a.found.get(title);
    return t && (!from || !from.album || letters(t.album || '') === letters(from.album)) ? null : seek(a, (from && from.album) || '', { full: title, seconds: from && from.seconds });
  }
  const turned = (a, title) => { if (a.songs.includes(title)) turn.set(a, a.songs.indexOf(title) + 1); };
  /* Whether someone was picked more for how you listen to them than for a loose link: each beside the others now is linked to */
  function byHabit(a, like) {
    if (!byOwn() || !rankOf(a) || a.guest) return false;
    const all = [...links.get(now)], own = o => (mood === null ? fit(o) : 1) * habit(o), mean = f => all.reduce((n, o) => n + f(o), 0) / all.length;
    return own(a) / mean(([o]) => own(o)) > like / mean(o => o[1]);
  }
  function reason(a) {
    if (why.has(a)) return why.get(a);
    if (a !== now && lost(a)) return a.added ? 'You added them to your artists. Uncharted, so nobody knows who sounds like them.' : 'Uncharted: no genre is known for them yet.';
    const like = silent || lost(now) ? 0 : links.get(now).get(a);
    if (a !== now && like && !(like < 0.6 && byHabit(a, like))) return like >= 0.6 ? `A close match for ${now.name}.` : `Loosely linked to ${now.name}.`;
    if (!silent && a !== now && plan.includes(a) && a !== goal) return `On the way to ${goal.name}.`;
    if (byOwn() && rankOf(a) && !a.guest) return `They're your number ${rankOf(a)} artist.`;
    if (a.added) return 'You added them to your artists.';
    if (a.guest) { const kin = [...links.get(a)].filter(([o]) => !lost(o)).sort((x, y) => y[1] - x[1])[0]; return kin ? `From ${a.style}, close to ${kin[0].name}.` : `From ${a.style}.`; }
    return rankOf(a) ? `They're your number ${rankOf(a)} artist.` : byOwn() ? 'They’re one of your artists.' : 'They’re in your top songs this year.';
  }

  /* The color of the cloud an artist lives in */
  const toneOf = a => (a.sky ? SKY_DATA.styles.find(s => s.name === a.sky[0]).rgb : sky.rgbOf(a.id));

  /* Up next scrolls sideways when it is longer than the bar. It fades out on the sides that have more */
  function edges() {
    const l = $('#next'), more = l.scrollWidth - l.clientWidth;
    l.classList.toggle('before', l.scrollLeft > 2); l.classList.toggle('after', l.scrollLeft < more - 2);
  }
  $('#next').addEventListener('scroll', edges, { passive: true });
  /* The small slider under the row. It shows while the row slides, and can be dragged itself */
  let sliding = 0, grabbed = null;
  function slider(e) {
    const l = $('#next'), s = $('#slide'), more = l.scrollWidth - l.clientWidth;
    if (more < 3) { s.classList.remove('on'); return; }
    const part = Math.max(0.12, l.clientWidth / l.scrollWidth);
    s.firstElementChild.style.width = part * 100 + '%'; s.firstElementChild.style.marginLeft = l.scrollLeft / more * (1 - part) * 100 + '%';
    s.classList.add('on'); clearTimeout(sliding);
    sliding = setTimeout(() => { if (!grabbed) s.classList.remove('on'); }, 1400);
  }
  ['scroll', 'wheel', 'pointerdown'].forEach(n => $('#next').addEventListener(n, slider, { passive: true }));
  $('#slide').addEventListener('pointerdown', e => {
    const l = $('#next'), s = e.currentTarget, r = s.getBoundingClientRect(), part = s.firstElementChild.offsetWidth / r.width, more = l.scrollWidth - l.clientWidth, at = l.scrollLeft / more * (1 - part), x = (e.clientX - r.left) / r.width;
    grabbed = { r, part, more, off: x > at && x < at + part ? x - at : part / 2 }; s.setPointerCapture(e.pointerId); slideTo(e);
  });
  const slideTo = e => { if (grabbed) $('#next').scrollLeft = clamp(((e.clientX - grabbed.r.left) / grabbed.r.width - grabbed.off) / (1 - grabbed.part), 0, 1) * grabbed.more; };
  $('#slide').addEventListener('pointermove', slideTo);
  ['pointerup', 'pointercancel'].forEach(n => $('#slide').addEventListener(n, () => { grabbed = null; slider(); }));
  new ResizeObserver(edges).observe($('#next'));
  /* a plain mouse wheel scrolls it too */
  $('#next').addEventListener('wheel', e => {
    const l = e.currentTarget;
    if (e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY) || l.scrollWidth <= l.clientWidth) return;
    e.preventDefault(); l.scrollLeft += e.deltaY * (e.deltaMode ? 30 : 1);
  }, { passive: false });

  /* A drawn portrait in the color of their cloud */
  function portrait(id, name) {
    const tone = f => '#' + sky.rgbOf(id).map(v => Math.round(f > 1 ? 255 - (255 - v) * (2 - f) : v * f).toString(16).padStart(2, '0')).join('');
    return window.cover(name, sky.kindOf(id) === 2 ? 'band' : 'solo', tone(0.12), tone(0.5), tone(1.5), tone(0.8));
  }
  /* The pictures on artists' own YouTube channels, by who they are. Until theirs is here, or when it isn't certain which channel
     is theirs, they keep the picture they had. One is looked up after another, and whoever you look at comes first */
  const faces = new Map(), tries = new Map(), faceless = [], whoKey = o => o.id ?? o.name;
  let facing = false;
  const picOf = (id, name) => faces.get(id) || portrait(id, name);
  function faceFor(o, first) {
    const key = whoKey(o); if (faces.has(key)) return;
    const i = faceless.findIndex(s => whoKey(s) === key); if (i >= 0) { if (first) faceless.unshift(...faceless.splice(i, 1)); return; }
    if (tries.has(key)) return;
    tries.set(key, 0); faceless[first ? 'unshift' : 'push'](o); findFaces();
  }
  async function findFaces() {
    if (facing) return; facing = true;
    while (faceless.length) {
      const o = faceless.shift(), key = whoKey(o);
      try {
        const name = await CORE.face(await knownBy(o)); if (!name) continue;
        const im = new Image(); im.src = `${CORE.mapAt}face/${name}`; await im.decode();
        const a = artists.find(a => (idOf(a) ?? a.name) === key), old = new Set([o.id !== undefined && portrait(o.id, o.name), a && a.pic].filter(Boolean).map(p => new URL(p, document.baseURI).href));
        faces.set(key, im.src); if (a) a.pic = im.src;
        document.querySelectorAll('img').forEach(i => { if (old.has(i.src)) i.src = im.src; });
      } catch (e) { /* without internet, for example: again in a while, but not for ever */
        tries.set(key, tries.get(key) + 1); if (tries.get(key) < 3) setTimeout(() => { faceless.push(o); findFaces(); }, 60000);
      }
    }
    facing = false;
  }
  /* Everyone whose face is in view in the galaxy, too, the closest first, and then who may come into view next. The Rust side
     looks up many at once and answers as soon as it has something new. Who has their picture isn't asked for again */
  const AT_ONCE = 300, MOST_PHOTOS = 1000, BREATH = 5000, certain = new Set(), hung = new Map(), introduced = new Map();
  let gazing = false, resting = 0;
  const inGalaxy = () => !document.hidden && !sky.testing && !sky.cover && $('#cloud').classList.contains('sky');
  async function gaze() {
    if (gazing || performance.now() < resting || !inGalaxy()) return;
    const open = list => list.filter(id => !certain.has(id) && sky.nameOf(id)), who = open(sky.inView).slice(0, AT_ONCE), ahead = open(sky.ahead).slice(0, AT_ONCE - who.length), all = [...who, ...ahead];
    if (!all.length) return;
    gazing = true; let news = false;
    try {
      const them = await Promise.all(all.map(introduce)), got = await CORE.portraits(them.slice(0, who.length), them.slice(who.length));
      got.faces.forEach((face, i) => { if (face) { news = news || face.sure; hang(all[i], face); } });
      if (got.rest) resting = performance.now() + BREATH;
    } catch (e) { resting = performance.now() + BREATH; } finally { gazing = false; }
    /* right after an answer, so nobody waits for the next look around */
    if (news) gaze();
  }
  const introduce = id => { if (!introduced.has(id)) { if (introduced.size > 5000) introduced.clear(); introduced.set(id, knownBy({ id, name: sky.nameOf(id) })); introduced.get(id).catch(() => introduced.delete(id)); } return introduced.get(id); };
  async function hang(id, { name, sure }) {
    if (sure) certain.add(id);
    /* it wasn't theirs after all */
    if (sure && !name && hung.delete(id) && sky.photos.delete(id)) sky.redraw();
    if (!name || hung.get(id) === name) return;
    hung.set(id, name);
    const im = new Image(); im.src = `${CORE.mapAt}face/${name}`;
    /* one that can't be shown: they keep what they have */
    try { await im.decode(); } catch (e) { return; }
    if (hung.get(id) !== name) return;
    const c = make('canvas', { width: 96, height: 96 }), x = c.getContext('2d'); x.beginPath(); x.arc(48, 48, 48, 0, 7); x.clip(); x.drawImage(im, 0, 0, 96, 96);
    /* the oldest out of view makes room, and is asked for again when it comes back */
    if (sky.photos.size >= MOST_PHOTOS) { const seen = new Set([...sky.inView, ...sky.ahead]), old = [...sky.photos.keys()].find(o => !seen.has(o)); sky.photos.delete(old); certain.delete(old); hung.delete(old); }
    sky.photos.set(id, c); if (sky.inView.includes(id)) sky.redraw();
  }
  /* What the Rust side needs to know them by: their name, and albums that tell them from others called the same */
  async function knownBy({ id, name, album }) {
    const list = id === undefined ? [] : await albumsOf({ id, name }), known = id !== undefined && sky.bookOf(id);
    return { name, albums: [...new Set([known && known.album, album, ...list.map(o => o.title)].filter(Boolean))], namesake: id !== undefined && sky.namesake(id, name) };
  }
  /* One song card, the same everywhere. It only needs a plain song: { title, album, artist, picture, color }.
     With real data, make that object from whatever the music service returns; nothing else has to change.
     album, picture and color may be missing */
  function songCard({ title, album, artist, picture, color }, label = `Up next: ${title}${album ? ', from ' + album : ''}, by ${artist}. Play now`) {
    const el = $('#songCard').content.firstElementChild.cloneNode(true), im = el.querySelector('img');
    if (picture) im.src = picture; else im.replaceWith(make('span', { className: 'dots' }));
    el.querySelector('b').textContent = title;
    el.querySelector('.album').textContent = album || ''; el.querySelector('.album').hidden = !album;
    el.querySelector('.by').textContent = artist;
    if (color) el.style.setProperty('--tone', color.join());
    el.setAttribute('aria-label', label);
    return el;
  }
  /* The sample artists' next song, in the shape a card needs */
  const songOf = a => ({ title: upcoming(a), album: albumOf(a, upcoming(a)), artist: a.name, picture: a.pic, color: toneOf(a) });

  function refresh() {
    think();
    const far = plan[0];
    /* nothing played yet: no trail, and whoever is in the middle only comes first */
    cloud.update(now, silent ? [] : route, !silent && far && far !== now && !links.get(now).has(far) && !trip.includes(far) ? far : null);
    if (queue[0] && queue[0].kind === 'cluster' && !queue[0].all) ready(queue[0]);
    markStep();
    letGo(false);
    const first = $('#next').getAttribute('data-first'), list = lined = [...(surprise ? [surprise] : []), ...queue, ...(silent && !now.mute ? [now] : []), ...picks()];
    ['#next', '#bigNext'].forEach(q => $(q).replaceChildren(...list.map(a => {
      if (a.kind) return blockItem(a, q === '#bigNext');
      const b = songCard(songOf(a));
      /* the list is rebuilt, so in the large player the focus moves to the play button */
      b.addEventListener('click', () => { play(a); if (large.open) $('#bigToggle').focus({ preventScroll: true }); });
      if (q === '#next') return b;
      const el = make('div', { className: 'block quiet' }); el.append(b, ...shifters(a, upcoming(a)));
      return el;
    })));
    /* someone new comes first: show the start of the row again */
    const start = !list.length ? '' : list[0].kind ? list[0].key + '' : list[0].name;
    if (first !== start) { $('#next').setAttribute('data-first', start); $('#next').scrollLeft = 0; }
    $('#queueClear').hidden = !queue.length;
    edges();
    const word = keepWord(byId(idOf(now)) || now), b = $('#bigKeep'), mine = /^Remove/.test(word);
    b.lastElementChild.textContent = mine ? 'In your artists' : word; b.setAttribute('aria-pressed', mine); b.style.setProperty('--tone', toneOf(now).join());
    b.querySelector('path').setAttribute('d', mine ? 'M1.5 6.5l3 3 6-7' : 'M6 1.5v9M1.5 6h9');
    ahead(); keepQueue();
  }
  /* ---------- Putting Up next in order ---------- */

  /* What Up next shows now. A song moved by hand, and everything in front of it, stops being the agent's guess: it goes
     into your queue, so the order you made stays */
  let lined = [];
  function reorder(from, to) {
    to = clamp(to, 0, lined.length - 1);
    if (from === to || !lined[from]) return null;
    const list = lined.slice(), front = list.slice(0, Math.max(from, to) + 1), extra = front.filter(x => !x.kind).length;
    if (queue.length + extra > MOST_QUEUED) { say(`Your queue holds ${MOST_QUEUED} things. Take one out first.`); return null; }
    const fixed = front.map(x => (x.kind ? x : Object.assign(songBlock(x), { quiet: true }))), rest = queue.filter(b => !fixed.includes(b)), [b] = fixed.splice(from, 1);
    fixed.splice(to, 0, b); surprise = null; queue = [...fixed, ...rest];
    steady = list.slice(front.length).filter(x => !x.kind); refresh(); steady = [];
    say(`Moved “${b.title}” to number ${to + 1}.`);
    return b;
  }
  /* The list is made again after every change, so the focus goes to the same thing on the new one */
  function refocus(q, i, name) {
    const el = $(q).children[i]; if (!el) return;
    const x = (name && (el.querySelector(`.${name}:not(:disabled)`) || el.querySelector('.small:not(:disabled)'))) || (el.matches('button') ? el : el.querySelector('button'));
    x.focus({ preventScroll: true }); if (q === '#bigNext') inLarge(x); else el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  const iconButton = (label, path, name, run) => { const x = make('button', { type: 'button', className: 'small ' + name, innerHTML: `<svg viewBox="0 0 12 12" aria-hidden="true"><path d="${path}"/></svg>` }); x.setAttribute('aria-label', label); x.addEventListener('click', run); return x; };
  function shifters(item, title) {
    const i = lined.indexOf(item), go = (by, name) => { if (reorder(i, i + by)) refocus('#bigNext', i + by, name); };
    const up = iconButton(`Move ${title} up`, 'M1 8l5-5 5 5', 'up', () => go(-1, 'up')), down = iconButton(`Move ${title} down`, 'M1 4l5 5 5-5', 'down', () => go(1, 'down'));
    up.disabled = !i; down.disabled = i === lined.length - 1;
    return [up, down];
  }
  /* Dragging: a mouse picks a song up at once, a finger after a short hold, so a quick swipe still scrolls */
  const HOLD = 320;
  let carried = null, justHeld = 0;
  function letGo(drop) {
    const g = carried; if (!g) return;
    carried = null; clearTimeout(g.timer); cancelAnimationFrame(g.frame);
    if (!g.live) return;
    justHeld = performance.now(); g.box.classList.remove('sorting'); g.el.classList.remove('lifted');
    [...g.box.children].forEach(x => { x.style.transform = ''; });
    if (drop && g.to !== g.from) reorder(g.from, g.to);
  }
  function lift() {
    const g = carried, long = g.wide ? ['left', 'width'] : ['top', 'height']; clearTimeout(g.timer);
    g.live = true; g.spots = [...g.box.children].map(x => { const r = x.getBoundingClientRect(); return { at: r[long[0]], size: r[long[1]] }; });
    g.gap = g.spots.length > 1 ? g.spots[1].at - g.spots[0].at - g.spots[0].size : 0; g.start = g.roll[g.side];
    g.box.classList.add('sorting'); g.el.classList.add('lifted');
    try { g.box.setPointerCapture(g.id); } catch (e) { /* already gone */ }
    if (g.touch && navigator.vibrate) navigator.vibrate(12);
    follow();
  }
  /* once a frame while something is carried: it stays under the pointer, the others make room, and the list rolls at its ends */
  function follow() {
    const g = carried; if (!g || !g.live) return;
    const r = g.roll.getBoundingClientRect(), lo = g.wide ? r.left : r.top, hi = g.wide ? r.right : r.bottom, p = g.wide ? g.x : g.y, near = 48;
    const push = p < lo + near ? -Math.min(1, (lo + near - p) / near) : p > hi - near ? Math.min(1, (p - hi + near) / near) : 0;
    if (push) g.roll[g.side] += push * 11;
    const rolled = g.roll[g.side] - g.start, by = p - (g.wide ? g.x0 : g.y0) + rolled, me = g.spots[g.from], last = g.spots[g.spots.length - 1], move = clamp(by, g.spots[0].at - me.at, last.at + last.size - me.at - me.size);
    g.to = g.from;
    g.spots.forEach((s, i) => { const mid = s.at + s.size / 2; if (i < g.from && me.at + move < mid) g.to = Math.min(g.to, i); if (i > g.from && me.at + me.size + move > mid) g.to = i; });
    const axis = g.wide ? 'X' : 'Y', room = me.size + g.gap;
    [...g.box.children].forEach((x, i) => { const o = i === g.from ? move : i >= g.to && i < g.from ? room : i <= g.to && i > g.from ? -room : 0; x.style.transform = o ? `translate${axis}(${o}px)` : ''; });
    g.frame = requestAnimationFrame(follow);
  }
  ['#next', '#bigNext'].forEach(q => {
    const box = $(q), wide = q === '#next';
    box.addEventListener('pointerdown', e => {
      const el = [...box.children].find(x => x.contains(e.target)); letGo(false); justHeld = 0;
      if (!el || e.button || !e.isPrimary || e.target.closest('.small') || box.children.length < 2) return;
      carried = { box, el, wide, id: e.pointerId, touch: e.pointerType === 'touch', x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, from: [...box.children].indexOf(el), to: 0, roll: wide ? box : page(), side: wide ? 'scrollLeft' : 'scrollTop' };
      if (carried.touch) carried.timer = setTimeout(() => { if (carried) lift(); }, HOLD);
    });
    box.addEventListener('dragstart', e => e.preventDefault());
    box.addEventListener('contextmenu', e => { if (carried && carried.touch) e.preventDefault(); });
    box.addEventListener('touchmove', e => { if (carried && carried.live) e.preventDefault(); }, { passive: false });
    /* letting go of a song is not a tap on it */
    box.addEventListener('click', e => { if (performance.now() - justHeld < 350) { justHeld = 0; e.preventDefault(); e.stopPropagation(); } }, true);
    /* with the keyboard: Alt and an arrow */
    box.addEventListener('keydown', e => {
      const by = e.altKey && { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[e.key]; if (!by) return;
      e.preventDefault(); e.stopPropagation(); const i = [...box.children].findIndex(x => x.contains(e.target)); if (i >= 0 && reorder(i, i + by)) refocus(q, i + by);
    });
  });
  addEventListener('pointermove', e => {
    const g = carried; if (!g || e.pointerId !== g.id) return;
    g.x = e.clientX; g.y = e.clientY;
    if (g.live) return;
    const far = Math.hypot(g.x - g.x0, g.y - g.y0);
    if (g.touch) { if (far > 9) letGo(false); } else if (far > 6) lift();
  });
  addEventListener('pointerup', e => { if (carried && e.pointerId === carried.id) letGo(true); });
  addEventListener('pointercancel', e => { if (carried && e.pointerId === carried.id) letGo(false); });
  addEventListener('keydown', e => { if (e.key === 'Escape' && carried && carried.live) { e.stopPropagation(); e.preventDefault(); letGo(false); } }, true);

  /* Fly to whoever was picked, the same way whether a person or an agent picked them */
  let touched = -1e9;
  function travel(a) {
    if (behind) { behind.gone = true; return; }
    if (!now || !$('#cloud').classList.contains('sky') || steps || inClusters()) return;
    const id = idOf(a);
    if (id !== undefined) sky.meet(id); else { sky.choose(null); sky.follow(cloud.placeOf(a), 1 / 26000); }
  }
  /* Who on the route was passed since the last song that was heard, and whether the one that is starting was a stop on it */
  /* how often a song was chosen, by you or an agent, instead of just coming next */
  let passed = [], aStop = false, chosen1 = 0;
  function whoPassed() {
    const names = l => inWords([...new Set(l.map(o => o.name))]), none = passed.filter(o => !o.unsure), doubt = passed.filter(o => o.unsure);
    return [none.length && `I can’t find any songs by ${names(none)}.`, doubt.length && `I’m not sure which songs are by ${names(doubt)}.`].filter(Boolean).join(' ');
  }
  /* idle: the song simply ended, so leave the view alone if someone is looking around */
  function play(a, title, idle, block, want = null) {
    /* a song chosen by a cluster is looked for the way that cluster means it, also when the cluster itself is left */
    if (title === undefined) { title = upcoming(a); want = want || wantIn(roundNow(), a, title); }
    /* choosing something else leaves the album or cluster you were in. What is still waiting in the queue stays */
    if (!block || block === 'pick') queue = queue.filter(b => !b.started && !b.left1);
    byQueue = !!block && block !== 'pick'; if (!idle) chosen1++;
    if (shown && (!block || block === 'pick') && !shown.list.some(o => o.id === idOf(a))) shutCluster();
    const first = silent; silent = false; $('#panel').classList.remove('silent');
    if (now && now !== a && !(idle && performance.now() - touched < 20000)) travel(a);
    const because = !first || why.has(a) ? reason(a) : '';
    if (now !== a) {
      artists.forEach(o => { o.tired *= 0.6; o.want *= 0.6; });
      if (now) why.delete(now);
    }
    a.tired = 1; a.want = Math.min(0, a.want);
    if (surprise === a) surprise = null;
    /* playing someone on the route carries on from there; playing anyone else leaves it */
    passed = block ? [...passed, ...(block === 'pick' ? (trip.includes(a) ? trip.slice(0, trip.indexOf(a)) : trip).filter(o => o.mute) : [])] : []; aStop = block === 'pick' && trip.includes(a);
    trip = trip.includes(a) ? trip.slice(trip.indexOf(a) + 1) : block && block !== 'pick' ? trip : [];
    const round = block && block.round ? block.round : poolRound; want = want || wantIn(round, a, title);
    turned(a, title);
    if (round) round.played(a, title);
    if (!first && sounded) CORE.heard({ artist: now.name, mbid: now.mbid || null, title: song, seconds: Math.round(sound.listened - listened1), ended: whole, skipped: !whole && !idle && !broke && block !== 'back' }).then(t => { learnt(t); listAgain(); }, () => {});
    sounded = whole = broke = false; listened1 = sound.listened;
    if (!first && block !== 'back') { past.push({ a: now, title: song, want: wanted1 }); past.splice(0, past.length - 40); }
    now = a; song = title; wanted1 = want; heardIds = []; at = 0; length = 0; breaks = 0;
    $('#nowPic').src = a.pic; $('#nowPic').style.setProperty('--tone', toneOf(a).join()); nameSong();
    $('#songBy').textContent = $('#bigBy').textContent = a.name;
    $('#bigPic').src = a.pic;
    refresh(); wakeWave(); drawStar();
    draw();
/* a phone has room for three lines, so then the reason is left to the strip */
    listen(`Playing ${a.name}. ${passed.length ? whoPassed() : because}`.trim(), block === 'pick' || (!!idle && !block));
  }
  /* sounded = it could be heard, whole = to its end */
  let sounded = false, whole = false, broke = false, listened1 = 0;
  const nameSong = () => { keepQueue(); drawGet(); $('#glance b').textContent = $('#songName').textContent = $('#bigSong').textContent = $('#hereSong').textContent = song; };
  const skip = () => { fails = 0; return nextUp(); };
  /* The song before this one. The one you leave waits at the front of the queue, so going on brings it back */
  let past = [], stepping = false;
  async function goBack() {
    if (stepping) return;
    const p = past.pop();
    if (!p) { at = 0; if (sound.ready) sound.at = 0; else if (!silent) listen(line, false); draw(); return say(`This is the first song. ${song} starts again.`); }
    stepping = true;
    try {
      const left = silent ? null : { ...songBlock(now, song, wanted1 ? wanted1.album : '', wanted1), left1: true };
      /* someone who has left the map since is asked back */
      const a = artists.includes(p.a) ? p.a : await again(whoIs(p.a));
      if (left) queue.unshift(left); why.set(a, 'The song before.');
      play(a, p.title, false, 'back', p.want);
    } catch (e) { past.push(p); say('I couldn’t go back to that song.'); } finally { stepping = false; }
  }
  /* The next song: a surprise you asked for, then your queue, then the agent's pick */
  function nextUp(idle, late) {
    if (surprise) return play(surprise, undefined, idle, 'surprise');
    /* right after the start, the queue from last time is still on its way. The music doesn't wait for it for long */
    if (silent && coming && !late) { if (!waiting) { waiting = true; Promise.race([coming, new Promise(ok => setTimeout(ok, 4000))]).then(() => { waiting = false; if (silent) return nextUp(idle, true); }).catch(e => warn(e.message)); } return; }
    if (queue.length) return playBlock(queue[0], idle);
    const a = silent && !now.mute ? now : picks()[0] || plan[0];
    return play(a, undefined, idle, 'pick');
  }

  /* ---------- The queue ---------- */

  const MOST_QUEUED = 12, FROM_CLUSTER = 8;
  let keys = 0;
  const waits = a => queue.some(b => b.a === a || (b.got && b.got.includes(a)));
  /* wants = for each song from an album, what to look for: { artist, title, album, seconds }. null = one of their best-known songs */
  const songBlock = (a, title, album, want = null) => {
    if (!want && title && album && a.found.get(title)?.album !== album) want = seek(a, album, { full: title });
    if (!title) { title = upcoming(a); want = wantIn(roundNow(), a, title); if (want) album = want.album; turned(a, title); }
    return { key: ++keys, kind: 'song', title, album: album || albumOf(a, title), a, songs: [title], wants: [want], at: 0 };
  };
  const seek = (a, album, s) => ({ artist: a.name, title: s.full, album, seconds: s.seconds || null });
  const albumBlock = (a, o) => ({ key: ++keys, kind: 'album', title: o.title, year: o.year, art: o.art, a, songs: songsOf(o).map(s => s.full), wants: songsOf(o).map(s => seek(a, o.title, s)), at: 0 });
  const clusterBlock = c => {
    if (!Clusters.ready(c.list)) throw new Error(TOO_FEW);
    return { key: ++keys, kind: 'cluster', title: c.name, list: c.list.map(o => ({ ...o })), left: FROM_CLUSTER, songs: [], got: [] };
  };
  const songsLeft = n => `${n} ${n === 1 ? 'song' : 'songs'}`;
  const about = b => (b.kind === 'song' ? b.album : b.kind === 'album' ? `Album, ${songsLeft(b.songs.length - b.at)}${b.at ? ' left' : ''}` : `Cluster, ${songsLeft(b.left)}${b.started ? ' left' : ''}`);
  function enqueue(b, soon) {
    if (queue.length >= MOST_QUEUED) throw new Error(`Your queue holds ${MOST_QUEUED} things. Take one out first.`);
    if (soon) { queue.unshift(b); surprise = null; } else queue.push(b);
    refresh();
    say(soon ? `“${b.title}” is up next.` : `Added “${b.title}” to your queue.`);
  }
  /* ---- what is back after a restart: the queue, with the song that was playing in front, and the songs before it ---- */
  const whoIs = a => ({ name: a.name, album: a.album || '', mbid: a.mbid || null, place: idOf(a) ?? null });
  /* Whoever it was, back on the map if they had left it */
  async function again(o) {
    const here = artists.find(a => a.name === o.name && (idOf(a) ?? null) === o.place) || artists.find(a => a.name === o.name && (!o.album || !a.album || a.album === o.album));
    if (here) return here;
    const id = await seek1({ ...o, id: o.place }); if (id === null) throw Object.assign(new Error(`${o.name} isn’t on the map.`), { nowhere: true });
    const a = await invite(id, o.name, o.album); a.mbid ||= o.mbid || null; return a;
  }
  /* A cluster that waits as it is in your clusters isn't kept a second time */
  const asSaved = b => { const c = clusters.find(c => c.name === b.title); const plain1 = l => JSON.stringify(l.map(({ mbid, ...o }) => o)); return !!c && plain1(c.list) === plain1(b.list); };
  function queueNow() {
    const kept1 = b => (b.kind === 'cluster' ? { kind: 'cluster', title: b.title, list: asSaved(b) ? null : b.list, togo: b.left, started: !!b.started } : { kind: b.kind, title: b.title, album: b.album || '', year: b.year || null, songs: b.songs, wants: b.wants, at: b.at, started: !!b.started, left: !!b.left1, who: whoIs(b.a) });
    const list = queue.map(kept1), b = queue[0];
    if (!silent && !STAND_IN.test(song)) {
      if (b && b.kind === 'album' && b.started && b.a === now && b.songs[b.at - 1] === song) list[0].at--;
      else list.unshift({ ...kept1({ kind: 'song', title: song, album: wanted1 ? wanted1.album : albumOf(now, song), songs: [song], wants: [wanted1], at: 0, a: now }), left: true });
    }
    return { list: [...list, ...lateBlocks], past: past.filter(p => !STAND_IN.test(p.title)).map(p => ({ title: p.title, want: p.want || null, who: whoIs(p.a) })) };
  }
  /* waiting = Play was pressed before it was back, lateBlocks = what couldn't come back this time. The next start tries again */
  let coming = null, waiting = false, queueSoon = 0, lateBlocks = [];
  function keepQueue() {
    if (coming) return;
    clearTimeout(queueSoon);
    queueSoon = setTimeout(() => { if (coming) return; const q = queueNow(); if (JSON.stringify(q) !== JSON.stringify(CORE.kept.queue || { list: [], past: [] })) save({ queue: JSON.parse(JSON.stringify(q)) }); }, 300);
  }
  async function queueBack() {
    const { list = [], past: before = [] } = CORE.kept.queue || {};
    past = [...before.map(p => ({ a: { name: p.who.name, album: p.who.album, mbid: p.who.mbid, id: p.who.place ?? undefined }, title: p.title, want: p.want })), ...past].slice(-40);
    for (const o of list) {
      if (o.kind === 'cluster') { const mine = clusters.find(c => c.name === o.title), list1 = o.list || (mine ? mine.list.map(x => ({ ...x })) : []); if (list1.length && (silent || !o.started)) { queue.push({ key: ++keys, kind: 'cluster', title: o.title, list: list1, left: o.togo, started: o.started, songs: [], got: [] }); refresh(); } continue; }
      const { who, left, ...b } = o;
      try {
        const a = await again(who), covers1 = b.kind === 'album' ? await albumsOf({ id: idOf(a), name: a.name }).catch(() => []) : [];
        /* something else was chosen in the meantime: that leaves the song and the album you were in */
        if (!silent && (left || b.started)) continue;
        queue.push({ ...b, key: ++keys, a, ...(left ? { left1: true } : {}), art: (covers1.find(o => o.title === b.title && (o.year || null) === b.year) || {}).art }); refresh();
      } catch (e) { if (!e.nowhere) lateBlocks.push(o); }
    }
  }
  const unqueue = b => { queue = queue.filter(x => x !== b); };
  function move(b, to) { unqueue(b); queue.splice(clamp(to, 0, queue.length), 0, b); refresh(); }
  /* Its artists join the map shortly before a cluster's turn */
  function ready(b) {
    if (!b.busy) b.busy = (async () => {
      try {
        const ids = await Promise.all(b.list.map(numberOf)), tracks = new Map(), who = new Map(), all = await gather(b.list.map((o, i) => ({ ...o, id: ids[i] })).filter(o => o.id !== null), (a, o) => { b.got.push(a); tracks.set(a, Clusters.playable(o)); who.set(a, o); });
        if (!all.length) throw new Error();
        b.round = Clusters.round(tracks); b.round.who = who;
        b.all = all;
      } catch (e) { unqueue(b); say(`I couldn’t play the cluster “${b.title}”.`); }
      if (queue.includes(b) || !b.all) refresh();
    })();
    return b.busy;
  }
  async function playBlock(b, idle) {
    if (b.kind === 'cluster') {
      if (!b.all) { await ready(b); if (!b.all || queue[0] !== b) return; }
      const a = plan[0], title = upcoming(a); b.left--; b.started = true;
      why.set(a, `From “${b.title}”, ${b.left ? songsLeft(b.left) + ' to go' : 'the last song'}.`);
      if (!b.left) unqueue(b);
      return play(a, title, idle, b);
    }
    const want = b.wants[b.at], title = b.songs[b.at++]; b.started = true;
    if (b.at >= b.songs.length) unqueue(b);
    why.set(b.a, b.kind === 'album' ? `Song ${b.at} of ${b.songs.length} on “${b.title}”.` : 'From your queue.');
    play(b.a, title, idle, b, want);
  }
  function playNow(b) { queue = queue.filter(x => x !== b && !x.started); surprise = null; trip = []; queue.unshift(b); refresh(); return playBlock(b); }
  /* A block in Up next. In the large player it has buttons to move it, too */
  function blockItem(b, large1) {
    const who = b.a || (b.all && plan[0]) || (b.got || [])[0], el = make('div', { className: 'block' });
    const main = songCard({ title: b.kind === 'album' && b.at ? b.songs[b.at] : b.title, album: about(b), artist: b.a ? b.a.name : b.started ? `${plan[0].name} next` : `${b.list.length} artists`, picture: b.kind === 'album' && who ? (b.art ? 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7' : moons.sleeve({ title: b.title, year: b.year }, who.id)) : who && who.pic, ...(b.quiet && who ? { color: toneOf(who) } : {}) }, `In your queue: ${b.title}. ${about(b)}${b.a ? ', by ' + b.a.name : ''}. Play now`);
    /* the cover's place on its sheet */
    if (b.art) { const im = main.querySelector('img'); im.style.background = artOn(b.art); }
    el.style.setProperty('--tone', who ? toneOf(who).join() : '128,128,128');
    main.addEventListener('click', () => { move(b, 0); surprise = null; playBlock(b); if (large.open) $('#bigToggle').focus({ preventScroll: true }); });
    const small = iconButton;
    /* the list is made again after every change, so the focus goes to the same button on the new one */
    const again = name => { const box1 = large1 ? '#bigNext' : '#next', x = document.querySelector(`${box1} [data-key="${b.key}"] .${name}:not(:disabled)`) || document.querySelector(`${box1} [data-key="${b.key}"] .small:not(:disabled)`) || $(box1 + ' button'); if (x) { x.focus({ preventScroll: true }); if (large1) inLarge(x); } };
    el.dataset.key = b.key; el.classList.toggle('quiet', !!b.quiet); el.append(main);
    if (b.quiet && !large1) return el;
    if (large1) el.append(...shifters(b, b.title));
    el.append(small(`Take ${b.title} out of the queue`, 'M1 1l10 10M11 1 1 11', 'out', () => { unqueue(b); refresh(); say(`Took “${b.title}” out of your queue.`); again('out'); }));
    return el;
  }

  /* ---------- Steering ---------- */

  function nudge(a, by) {
    a.want = clamp(a.want + by, -1, 1);
    if (by < 0 && surprise === a) surprise = null;
    why.set(a, by > 0 ? 'You asked for more of them.' : 'You asked for less of them.');
    if (a === now && by > 0) a.tired = 0.3;
    refresh();
    if (a === now && !silent) say(by > 0 ? `I'll come back to ${a.name} soon.` : `I'll move on from ${a.name} after this song.`);
    else say(`${by > 0 ? 'More' : 'Less'} ${a.name}.`);
  }
  function setMood(value, words) {
    mood = value;
    surprise = null; trip = [];
    why.clear();
    artists.forEach(a => { a.want *= 0.3; });
    refresh();
    say(words);
  }
  const moods = {
    calmer: () => setMood(0.12, 'Winding down.'),
    heavier: () => setMood(0.95, 'Turning it up.'),
    surprise() {
      /* someone with no link to what's playing */
      const far = artists.filter(o => o !== now && o !== surprise && !links.get(now).has(o)).sort((x, y) => x.lean - y.lean);
      trip = [];
      if (active()) far.splice(0, far.length, ...active().filter(o => o !== now && o !== surprise));
      if (!far.length) return say('There’s no one else in this cluster.');
      surprise = far[Math.floor(Math.random() * Math.min(4, far.length))];
      why.set(surprise, 'You asked for a surprise.');
      refresh();
      say(`How about ${surprise.name}? They're up next.`);
    }
  };

  const plain = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, 'and').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  const nicknames = { 'Bring Me The Horizon': ['bmth', 'bring me'], 'Mumford & Sons': ['mumford'], 'Gracie Abrams': ['gracie'], 'Melissa Bonny': ['melissa'] };
  const lower = name => (name === name.toUpperCase() || SKY_DATA.styles.some(s => s.lang && s.name === name) ? name : name.replace(/^[A-Z](?=[a-z])/, c => c.toLowerCase()));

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
  const HEAVY = ['heavy', 'heavier', 'heaviest', 'loud', 'louder', 'hard', 'harder', 'metal', 'energy', 'energetic', 'angry', 'fast', 'faster', 'workout', 'gym', 'party', 'upbeat', 'intense'];
  const SOFT = ['calm', 'calmer', 'soft', 'softer', 'quiet', 'quieter', 'chill', 'relax', 'relaxing', 'gentle', 'slow', 'slower', 'sleep', 'sleepy', 'mellow', 'focus', 'study', 'peaceful', 'sad', 'sadder', 'chilled', 'relaxed', 'studying', 'sleeping', 'mellower', 'gentler', 'background'];
  const FILLER = 'a an the me my to so some something please can could you i im id would and for of music song songs artist artists band bit little by now on up in with just really very hear listen us it this that hey ok okay thanks'.split(' ');
  const DOING = 'next another pause resume surprise random different new bored anything everything everyone whole sky out all your dark light mode'.split(' ');
  const KNOWN = new Set([...LESS, ...MORE, ...GO, ...HEAVY, ...SOFT, ...FILLER, ...DOING]);

  const places = () => [...SKY_DATA.styles.filter(s => s.at), ...SKY_DATA.genres], findPlace = n => [...places(), ...sky.subs].find(s => plain(s.name) === plain(n));
  const many = n => n.toLocaleString('en-US');

  /* ---------- Artists from the sky ---------- */

  const WEIGHT = { Metal: 0.9, Punk: 0.85, Rock: 0.65, Electronic: 0.6, 'Hip hop': 0.55, Reggae: 0.35, Latin: 0.4, Pop: 0.4, Indie: 0.4, Blues: 0.4, 'Soul and R&B': 0.3, Global: 0.35, Jazz: 0.2, 'Folk and country': 0.2, Soundtracks: 0.2, Classical: 0.1, Ambient: 0.05 };
  let guests = [], trip = [];
  const idOf = a => (SKY_DATA.mine[a.name] || [])[3] ?? a.id, byId = id => artists.find(a => idOf(a) === id);
  function leave(a) { guests = guests.filter(g => g !== a); artists.splice(artists.indexOf(a), 1); links.delete(a); links.forEach(l => l.delete(a)); alike.delete(a); told2.delete(a); if (surprise === a) surprise = null; }

  /* ---------- Adding someone to your artists. They are kept ---------- */

  const MOST_ADDED = 24;
  const store = () => { const mine = artists.filter(a => !a.guest).map(a => ({ name: a.name, album: a.album || '', mbid: a.mbid || null, place: idOf(a) ?? null })); save({ artists: [...mine, ...missing.filter(o => !mine.some(m => m.name === o.name))], ...mapNow() }); giveIds(); };
  /* kept artists that aren't on the map now, or weren't found yet. They stay kept */
  let missing = (keptArtists || []).filter(o => !artists.some(a => a.name === o.name)), told1 = false, saveSoon = 0;
  /* When the disk is full, for example, it is said once, and tried again until it works. The Rust side still has everything */
  const save = change => CORE.keep(change).then(() => { told1 = false; clearTimeout(saveSoon); }, notKept);
  const notKept = () => { if (!told1) say('Changes can’t be saved on your computer right now.'); told1 = true; clearTimeout(saveSoon); saveSoon = setTimeout(save, 20000, {}); };
  CORE.unsaved = notKept;
  /* Like invite, but they stay. Returns why not, if not */
  async function keep(o, quietly) {
    const had = byId(o.id);
    if (had && !had.guest) return `${o.name} is already one of your artists.`;
    if (artists.filter(a => a.added).length >= MOST_ADDED) return `That’s ${MOST_ADDED} artists added, the most this map has room for. Remove one first.`;
    const a = await invite(o.id, o.name, o.album);
    guests = guests.filter(g => g !== a); a.guest = false; a.added = true; a.album = o.album || a.album; if (o.mbid) a.mbid = o.mbid;
    if (!quietly) store(); refresh();
    return null;
  }
  function unkeep(a) {
    a.added = false; a.guest = true; store();
    /* whoever is playing or still to come stays as a guest until then, and so does the very last one */
    if (artists.length < 2 || (a === now && !silent) || trip.includes(a) || (pool && pool.includes(a)) || waits(a)) guests.push(a);
    else {
      leave(a); cloud.leave(a);
      /* nobody may be left without a link */
      artists.filter(o => !links.get(o).size).forEach(o => join(o, artists.filter(x => x !== o && !x.guest)));
      if (a === now) now = artists[0];
    }
    refresh();
  }
  /* How alike two artists are, from how far apart they are. An uncharted artist's place says nothing about how they sound, so
     they are only ever loosely linked: enough to be reached, never a match. Their part of the sky has to have loaded */
  const lost = a => { const id = idOf(a); return id !== undefined && sky.isUncharted(id); };
  const soundAt = a => (lost(a) ? null : cloud.placeOf(a)), likeness = d => clamp(Math.exp(-7 * d), 0.15, 0.9);
  const soundsOf = list => Promise.all(list.map(async o => { const p = await sky.placeOf(o.id); return sky.isUncharted(o.id) ? null : p; }));
  /* Link someone to the three nearest of these */
  function join(a, list) {
    const pin = soundAt(a), theirs = list.filter(o => o !== a && !links.get(a).has(o)).map(o => ({ o, d: Clusters.apart(soundAt(o), pin) })).sort((x, y) => x.d - y.d).slice(0, 3).map(({ o, d }) => [a.name, o.name, likeness(d), o]);
    theirs.forEach(([, , like, o]) => { links.get(a).set(o, like); links.get(o).set(a, like); guess(a, o, true); });
    cloud.tie(theirs);
    settle(a);
  }

  /* ---------- Who is like whom. ListenBrainz says who is heard by the same people. Where it doesn't know someone, it is
     records made together, and else the place on the map, as above ---------- */

  /* LOOSE: the most for two artists that only made records together, or that ListenBrainz knows but doesn't name together.
     A close match starts at 0.6 */
  const LOOSE = 0.55, NEW_LINKS = 3, alike = new Map(), guesses = new WeakMap();
  /* links that only come from the place on the map can make way for better ones */
  const guess = (a, o, yes) => [[a, o], [o, a]].forEach(([x, y]) => { if (!guesses.has(x)) guesses.set(x, new Set()); guesses.get(x)[yes ? 'add' : 'delete'](y); });
  /* 0 when it knows at least one of them, but not together. null when it knows neither. Only IDs count: others may have the
     same name */
  function heardTogether(a, o) {
    const [one, two] = [[a, o], [o, a]].map(([x, y]) => { const l = alike.get(x); return l && l.length && y.mbid ? l.find(near => near.mbid === y.mbid)?.like || 0 : null; });
    return one === null && two === null ? null : Math.max(one, two);
  }
  /* by way of your own artists, as guests leave again */
  const linked = (a, b) => { const seen = new Set([a]); for (const o of seen) if (o === a || !o.guest) links.get(o).forEach((like, n) => seen.add(n)); return seen.has(b); };
  function link(a, o, like) {
    const had = links.get(a).has(o);
    links.get(a).set(o, like); links.get(o).set(a, like); guess(a, o, false); cloud.untie(a, o); cloud.tie([[a.name, o.name, like]]);
    if (had) return;
    /* the map stays as easy to read as it was: the weakest guess goes, unless it is the only way to someone */
    const groups = [pool, ...queue.map(b => b.all || b.got)].filter(Boolean), weak = [...(guesses.get(a) || [])].filter(g => links.get(a).has(g) && !groups.some(l => l.includes(a) && l.includes(g))).sort((x, y) => links.get(a).get(x) - links.get(a).get(y))[0];
    if (!weak) return;
    const was = links.get(a).get(weak); links.get(a).delete(weak); links.get(weak).delete(a);
    if (linked(a, weak)) { guess(a, weak, false); cloud.untie(a, weak); } else { links.get(a).set(weak, was); links.get(weak).set(a, was); }
  }
  /* Bring the links of one artist in line with what ListenBrainz said so far */
  function settle(a) {
    if (lost(a)) return;
    const found = [];
    artists.filter(o => o !== a && !lost(o)).forEach(o => {
      const like = heardTogether(a, o), had = links.get(a).get(o);
      if (like && had !== like) found.push([o, like, had]);
      else if (like === 0 && had > LOOSE) { links.get(a).set(o, LOOSE); links.get(o).set(a, LOOSE); cloud.untie(a, o); cloud.tie([[a.name, o.name, LOOSE]]); }
    });
    found.filter(([, , had]) => had).forEach(([o, like]) => link(a, o, like));
    found.filter(([, , had]) => !had).sort((x, y) => y[1] - x[1]).slice(0, NEW_LINKS).forEach(([o, like]) => link(a, o, like));
  }
  async function records() {
    const ids = new Map(artists.filter(a => idOf(a) !== undefined && !lost(a)).map(a => [idOf(a), a]));
    await sky.openBook();
    for (const pair of await threads.together(sky.book.filter(o => ids.has(o.id)))) {
      const [a, o] = pair.map(id => ids.get(id));
      if (artists.includes(a) && artists.includes(o) && !heardTogether(a, o) && !(links.get(a).get(o) >= LOOSE)) link(a, o, LOOSE);
    }
  }
  /* One artist after another, slowly: whoever plays first, then whoever comes next. Later again when it doesn't work now */
  const PACE = 1500;
  let learning = false, told2 = new WeakSet(), again1 = 0, patience = 60000;
  async function askAround() {
    if (learning) return;
    learning = true; clearTimeout(again1); const failed = [];
    try {
      for (let any = false; ;) {
        const a = [now, ...plan, ...artists].find(o => artists.includes(o) && !told2.has(o));
        /* somebody may have come meanwhile */
        if (!a) { if (!any) break; any = false; await records(); continue; }
        any = true; told2.add(a);
        if (idOf(a) !== undefined) await sky.placeOf(idOf(a));
        if (lost(a)) continue;
        /* an album of theirs tells them apart from others of the same name */
        await sky.openBook(); const album = a.album || sky.book.find(o => o.id === idOf(a))?.album || '';
        try { const { mbid, near } = await CORE.alike({ name: a.name, album, mbid: a.mbid || null, place: idOf(a) ?? null }); a.mbid ||= mbid; alike.set(a, near); } catch (e) { failed.push(a); if (e.word === 'offline' || e.word === 'gone') throw e; }
        if (artists.includes(a)) { if (alike.has(a)) settle(a); } else alike.delete(a);
        await new Promise(ok => setTimeout(ok, PACE));
      }
    } catch (e) { /* no internet: the rest waits too */ }
    failed.forEach(a => told2.delete(a));
    if (failed.length) { again1 = setTimeout(askAround, patience); patience = Math.min(patience * 2, 3600000); } else patience = 60000;
    learning = false;
    listAgain();
  }
  /* Name shown on the button for this artist, or nothing if it has no use */
  const keepWord = a => (a && !a.guest ? 'Remove from your artists' : 'Add to your artists');
  async function flip(o) {
    const a = byId(o.id);
    if (a && !a.guest) { unkeep(a); return say(`${o.name} is no longer one of your artists.`); }
    say(await keep(o) || `${o.name} is now one of your artists.`);
  }
  /* Every map numbers everyone afresh. A saved number counts if the name there is the same. Otherwise the permanent ID says who
     it is, then the name with their best-known album, as somebody else can have the same name, and then any album of theirs */
  const spots1 = new Map();
  let noIds = false, unsure = false, renumbered = false;
  /* which map the saved numbers are from, once all of them are */
  const mapNow = () => (renumbered ? { map: SKY_DATA.made } : {});
  async function spotOf(o) {
    if (noIds) return null;
    const { ids, who } = await CORE.onMap(SKY_DATA.made, [{ name: o.name, album: o.album || '', mbid: o.mbid || null, place: null }]);
    noIds = !ids; return ids ? who[0].place : null;
  }
  /* Their number, or null when this map certainly doesn't have them. Throws when that can't be looked up now */
  async function seek1(o) {
    if (Number.isInteger(o.id) && o.id >= 0 && o.id < SKY_DATA.total) { await sky.placeOf(o.id); for (let i = 0; i < 100 && !sky.nameOf(o.id); i++) await new Promise(ok => setTimeout(ok, 60)); if (sky.nameOf(o.id) === o.name) return o.id; }
    const key = [o.mbid || '', o.name, o.album || ''].join('\n'); if (spots1.has(key)) return spots1.get(key);
    let id = null, failed = null;
    const ask = async o => { try { return await spotOf(o); } catch (e) { failed = e; return null; } };
    if (o.mbid) id = await ask(o);
    if (id === null) {
      /* whose ID isn't on this map isn't somebody else of the same name either */
      await sky.openBook(); const all = sky.book.filter(b => b.flat === sky.flat(o.name)), b = o.album ? all.find(b => b.album && sky.flat(b.album) === sky.flat(o.album)) : o.mbid && !noIds ? null : all[0];
      if (b) id = b.id;
    }
    if (id === null && o.album) id = await ask({ ...o, mbid: null });
    if (id === null && failed) throw failed;
    spots1.set(key, id); return id;
  }
  const numberOf = o => seek1(o).catch(() => { unsure = true; return null; });
  async function comeBack() {
    /* what was saved before the app noted which map it was from is from the first one */
    const fresh = (CORE.kept.map || '2026-12-25 00:19') !== SKY_DATA.made, gone = new Set();
    if (fresh) {
      for (const c of [...clusters]) {
        for (const o of [...c.list]) { const id = await numberOf(o); if (id === null) { delete o.id; gone.add(o.name); } else o.id = id; }
        /* whoever wasn't on the last map may be on this one, if there is still room */
        const waiting = c.missing || [], still = []; delete c.missing;
        for (const o of waiting) {
          const id = await numberOf(o); if (id === null) { gone.add(o.name); delete o.id; still.push(o); continue; }
          const not = Clusters.put(c.list, { ...o, id }, roomIn(c)); if (not && !/already/.test(not)) still.push(o);
        }
        if (still.length) c.missing = [...still, ...(c.missing || [])];
      }
      /* before anything says that the numbers are from this map */
      if (clusters.some(c => c.list.length)) saveClusters();
      if (shown) attempt(showCluster(shown)); else if (listing) drawList();
    }
    for (const o of missing.slice()) {
      const id = await numberOf({ ...o, id: o.place });
      if (id === null) gone.add(o.name); else if (await keep({ id, name: o.name, album: o.album, mbid: o.mbid }, true) === null) missing = missing.filter(x => x !== o);
    }
    /* without internet somebody may be there after all: then the next start looks again */
    renumbered = !fresh || !unsure;
    if (!fresh) return;
    if (CORE.kept.artists) store(); else if (renumbered) save(mapNow());
    const names = [...gone];
    if (names.length) warn(`The map was made again, and ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''} could not be found on it. They stay saved${missing.length ? '' : ' with your clusters'}.`);
  }
  /* The permanent IDs of whoever you keep, while the map still knows them by their numbers: the next one finds them by these */
  const given = new WeakSet();
  let giving = 0;
  function giveIds() {
    clearTimeout(giving);
    if (!noIds) giving = setTimeout(async () => {
      if (coming) return;
      const yours = artists.filter(a => !a.guest && !a.mbid && !given.has(a) && idOf(a) !== undefined), theirs = clusters.flatMap(c => c.list).filter(o => !o.mbid && !given.has(o) && Number.isInteger(o.id)), all = [...yours, ...theirs];
      if (!all.length) return;
      let got; try { got = await CORE.onMap(SKY_DATA.made, all.map(o => ({ name: o.name, album: o.album || '', mbid: null, place: yours.includes(o) ? idOf(o) : o.id }))); } catch (e) { return; }
      if (!got.ids) { noIds = true; return; }
      all.forEach((o, i) => { given.add(o); if (got.who[i].mbid) o.mbid = got.who[i].mbid; });
      if (yours.length && CORE.kept.artists) store(); if (theirs.length) saveClusters();
    }, 1000);
  }

  /* Someone from the sky joins your map, linked to whoever of yours is nearest there. The last two stay, and everyone
     still to come on a route. */
  async function invite(id, name, album) {
    const here = byId(id);
    if (here) return here;
    const pin = await sky.placeOf(id), styleName = sky.styleNameOf(id), style = SKY_DATA.styles.find(o => o.name === styleName), from = SKY_DATA.genres[style.g], heard = sky.isUncharted(id) ? null : pin;
    const own = artists.filter(a => !a.guest).map(a => ({ a, d: Clusters.apart(soundAt(a), heard) })).sort((x, y) => x.d - y.d).slice(0, 3);
    const side = own[0] ? own[0].a.home : [0, 0], old = samples.find(s => s.name === name && idOf(s) === id), a = { ...nobody(), id, guest: true, name, album: album || '', pin, style: lower(styleName), home: [clamp(side[0] + (side[0] > 0 ? -0.3 : 0.3), -1, 1), clamp(side[1] + (side[1] > 0 ? -0.3 : 0.3), -1, 1)], heavy: from ? WEIGHT[from.name] ?? 0.4 : 0.4, want: 0, tired: 0, lean: 0,
      pic: faces.get(id) || (old ? old.pic : portrait(id, name)) };
    const olds = guests.filter(g => g !== now && !trip.includes(g) && !(pool && pool.includes(g)) && !waits(g)).slice(0, Math.max(0, guests.length - 1));
    olds.forEach(leave);
    guests.push(a); artists.push(a); links.set(a, new Map());
    const theirs = own.map(o => [a.name, o.a.name, likeness(o.d)]);
    own.forEach((o, i) => { links.get(a).set(o.a, theirs[i][2]); links.get(o.a).set(a, theirs[i][2]); guess(a, o.a, true); });
    cloud.invite(a, theirs, olds); settle(a); askAround(); faceFor({ id, name, album: a.album });
    return a;
  }
  function soonPlay(a) { enqueue(songBlock(a), true); say(`${a.name} is up next.`); }
  async function bring(found, soon, still = () => {}) {
    if (shown && !shown.list.some(o => o.id === found.id)) shutCluster();
    /* one of yours needn't be on the map, and then has no number */
    const a = found.mine || await invite(found.id, found.name, found.album);
    if (!soon) { still(); why.set(a, a.guest ? `${a.style[0].toUpperCase() + a.style.slice(1)}, as you asked.` : 'You asked for them.'); play(a); }
    else soonPlay(a);
    if (steps && !steps.some(o => o.id === a.id)) clearRoute();
    if (soon) travel(a);
    return a;
  }

  /* ---------- What an agent can do ---------- */

  const NAME = { type: 'string', description: 'Name as people write it' };
  const state = () => ({ playing: silent ? null : { artist: now.name, title: song, paused: !on, in_favorites: starred() }, up_next: [...(surprise ? [surprise] : []), ...queue, ...picks()].map(a => (a.kind ? (a.a ? a.a.name : a.title) : a.name)), queue: queue.map((b, i) => ({ position: i + 1, kind: b.kind, title: b.title, ...(b.a ? { artist: b.a.name } : {}), songs_left: b.kind === 'cluster' ? b.left : b.songs.length - b.at })), message: $('#says').textContent, your_artists: artists.filter(a => !a.guest).map(a => a.name), clusters: clusters.map(c => c.name), playing_cluster: queue[0] && queue[0].kind === 'cluster' && queue[0].started ? queue[0].title : pool ? poolName : null });
  const own = name => { const w = plain(name).split(' '); return artists.find(a => [a.name, ...(nicknames[a.name] || [])].some(n => plain(n) === w.join(' '))) || artists.find(a => { const at = spot(w, a.name); return at && at.n >= w.length - 1; }); };
  const goesBy = (a, name) => [a.name, ...(nicknames[a.name] || [])].some(n => plain(n) === plain(name));
  async function anyone(name) {
    const a = own(name); if (a && goesBy(a, name)) return { mine: a };
    await sky.openBook();
    /* "Queen Latifah" isn't Queen */
    const exact = sky.book.exact.get(sky.flat(name)); if (a) return !exact || exact.id === idOf(a) ? { mine: a } : { found: exact };
    const list = sky.lookUp(name, 6), sure = list[0] && list[0].flat === sky.flat(name);
    if (!list.length) throw new Error(`No well-known artist called "${name}". Try find_artists with part of the name.`);
    if (!sure && list.length > 1) throw new Error(`No exact match for "${name}". Closest: ${list.map(o => o.name).join(', ')}.`);
    return { found: list[0] };
  }
  const WAYS = { left: [1, 0], right: [-1, 0], up: [0, 1], down: [0, -1] }, WAY = { type: 'string', enum: Object.keys(WAYS), description: 'Which way to look' };
  const playing1 = () => ({ ...state(), seconds: silent ? null : Math.round(at), length: length ? Math.round(length) : null, why: silent ? null : reason(now), volume: sound.volume, in_order: lined.map((x, i) => ({ position: i + 1, title: x.kind ? x.title : upcoming(x), artist: x.kind ? (x.a ? x.a.name : null) : x.name, from: x.kind ? 'the queue' : 'the app', why: x.kind ? null : reason(x) })) });
  const screen1 = () => ({
    view: listing ? 'the list of clusters' : shown ? `the cluster “${shown.name}”` : $('#cloud').classList.contains('sky') ? sky.out ? 'everyone' : 'part of the sky' : 'the listener’s own artists',
    picked: sky.chosen && sky.chosen.name ? { artist: sky.chosen.name, style: sky.chosen.style } : null,
    open: [['player', !silent && !mini], ['large_player', large.open], ['artist_page', peek.open], ['albums', !!disc], ['genres', !!level], ['route', !!steps], ['effects', !$('#effects').hidden], ['downloads', !$('#downloads').hidden], ['artist_card', !$('#pop').hidden]].filter(o => o[1]).map(o => o[0]),
    artist_page: peek.open ? $('#peekName').textContent : null, galaxy_behind_large_player: large.classList.contains('galaxy'),
    albums: disc ? { artist: disc.who.name, album: disc.open ? disc.open.title : null } : null, genre: level ? level.name : null, route: steps ? steps.map(o => o.name) : null,
    how_alike: 100 - $('#alike').value, gravity: sky.gravity, wormholes: threads.wormholes, uncharted: sky.uncharted, dark: THEME.dark, volume: sound.volume, message: $('#says').textContent
  });
  const whoever = async name => { const { mine, found } = await anyone(name); return found ? { ...found, mine: byId(found.id) || null } : { id: idOf(mine), name: mine.name, album: mine.album || '', mine }; };
  const only1 = (yes, how) => { if (yes) throw new Error(`${how} opens that.`); };
  const PARTS = {
    player(yes) { if (silent) throw new Error('Nothing is playing yet.'); fold(!yes); },
    large_player(yes, { galaxy_behind: sky1 }) {
      if (yes && silent) throw new Error('Nothing is playing yet.');
      if (sky1 !== undefined && sky1 !== large.classList.contains('galaxy')) $('#backdrop').click();
      if (yes !== large.open) { if (yes) largeOpen(false); else large.close(); }
    },
    artist_page(yes, { artist }) {
      if (!yes) return peek.open && peek.close();
      const a = artist ? own(artist) : silent ? null : now; if (!a) throw new Error(artist ? `${artist} isn’t one of the listener’s artists, so there is no page. Try about_artist.` : 'Say whose page.');
      open(a);
    },
    albums(yes) { only1(yes, 'The tool albums'); if (disc) shutAlbums(); },
    genres(yes) { only1(yes, 'show_genre'); shutGenres(); },
    route(yes) { only1(yes, 'show_route'); if (steps) { clearRoute(); say('Route cleared.'); } },
    artist_card(yes) { only1(yes, 'show_artist'); if (disc) shutAlbums(); sky.choose(null); tell(); },
    clusters(yes) { if (yes) listClusters(); else shutCluster(); },
    effects(yes) { effects(yes); },
    downloads(yes) { if (yes && !cellar.songs.length) throw new Error('Nothing is downloaded yet.'); showDownloads(yes); }
  };
  const THINK = 'think_aloud', thinksAloud = () => CORE.kept.choices.thoughts !== false;
  const ACTIONS = [
    { name: 'play_artist', description: 'Play an artist now, or next. Any well-known artist works, not only the listener’s own. Give a song title only if it is one of the listener’s own songs.', inputSchema: { type: 'object', properties: { artist: NAME, song: { type: 'string' }, when: { type: 'string', enum: ['now', 'next'] } }, required: ['artist'] },
      async execute({ artist, song: title, when }, still = () => {}) {
        const { mine, found } = await anyone(artist);
        /* a title can only be found once their songs are known */
        if (title && mine) await learn(mine).catch(() => {});
        if (when !== 'next') still();
        if (found) await bring(found, when === 'next', still);
        else if (when === 'next') { const t = title && mine.songs.find(o => spot(plain(title).split(' '), o)); enqueue(songBlock(mine, t), true); travel(mine); say(`${mine.name} is up next.`); }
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
        for (const n of remove) { const a = own(n); if (a && !a.guest) { unkeep(a); done.push(`${a.name} is no longer one of your artists.`); } else not.push(`${a ? a.name : n} isn’t one of your artists.`); }
        say([...done, ...not].join(' ')); return { ...state(), not_done: not };
      } },
    { name: 'play_cluster', description: 'Clusters are like playlists, but a small galaxy: up to 12 artists (30 in Favorites, which is always there and holds what the listener gave a star) joined by how alike they are, each with any of their songs or only the songs and albums chosen, and the next song always comes from someone close by in the cluster. make = a new one, either from the artists you name or grown around one artist; add and remove change its artists, single songs or whole albums, in any mix; show opens it, and view alone shows only the cluster, with albums circling their artist and a line from each to its songs, while view galaxy puts the galaxy behind it; play plays it; stop goes back to everyone; delete only when the listener asks, and then the app asks them for a yes. To give the song that plays a star, add it to Favorites. Leave cluster out for the one open or playing.', inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['make', 'add', 'remove', 'show', 'play', 'stop', 'delete'] }, cluster: { type: 'string', description: 'Name of the cluster' }, artists: { type: 'array', items: NAME }, songs: { type: 'array', description: 'Single songs to put in or take out', items: { type: 'object', properties: { title: { type: 'string' }, artist: NAME }, required: ['title'] } }, albums: { type: 'array', description: 'Whole albums to put in or take out', items: { type: 'object', properties: { title: { type: 'string' }, artist: NAME }, required: ['title'] } }, view: { type: 'string', enum: ['alone', 'galaxy'] }, around: { type: 'string', description: 'For make: grow it around this artist' }, play: { type: 'boolean', description: 'For make: also play it' } }, required: ['action'] }, execute: clusterDo },
    { name: 'rename_cluster', description: 'Give a cluster another name. Leave cluster out for the one that is open. Only when asked.', inputSchema: { type: 'object', properties: { cluster: { type: 'string', description: 'Its name now' }, name: { type: 'string', description: 'Its new name, at most 36 characters' } }, required: ['name'] },
      execute({ cluster, name }) { const c = cluster ? findCluster(cluster) : shown; if (!c) throw new Error(cluster ? `No cluster called “${cluster}”.` : 'No cluster is open. Say which.'); if (!name.trim()) throw new Error('A cluster needs a name.'); const was = c.name; rename(c, name); say(`“${was}” is now called “${c.name}”.`); return { cluster: c.name }; } },
    { name: 'albums', description: 'Show an artist’s albums: they circle the artist on the map like moons, and are listed below. Name an album to open its songs. Returns the albums with their years.', inputSchema: { type: 'object', properties: { artist: NAME, album: { type: 'string' } }, required: ['artist'] },
      async execute({ artist, album }) { const o = card1(await anyone(artist)), list = await openAlbums(o, album); return { artist: o.name, albums: list.map(x => ({ title: x.title, year: x.year || null, kind: KIND[x.kind] })) }; } },
    { name: 'queue', description: 'The listener’s queue plays before your own picks. An item is one song, one album (played in order) or one cluster (8 songs picked by likeness). play_next = right after this song; add = at the end; play = now. Give an artist for a song of theirs, with album for the album or with song for that song, or give a cluster. move, remove and clear change the queue, by position from 1. Only when asked.', inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['play_next', 'add', 'play', 'move', 'remove', 'clear', 'show'] }, artist: NAME, album: { type: 'string' }, song: { type: 'string' }, cluster: { type: 'string' }, position: { type: 'integer' }, to: { type: 'integer' } }, required: ['action'] }, execute: queueDo },
    { name: 'set_mood', description: 'Change the mood of what plays next. surprise picks someone unexpected.', inputSchema: { type: 'object', properties: { mood: { type: 'string', enum: ['calmer', 'heavier', 'surprise'] } }, required: ['mood'] }, execute({ mood: m }) { if (!Object.hasOwn(moods, m)) throw new Error('Moods: calmer, heavier, surprise.'); moods[m](); return state(); } },
    { name: 'find_artists', description: 'Look up well-known artists by the start of their name. Changes nothing on screen.', inputSchema: { type: 'object', properties: { name: NAME }, required: ['name'] }, async execute({ name }) { await sky.openBook(); return sky.lookUp(name, 8).map(o => ({ artist: o.name, album: o.album || null })); } },
    { name: 'show_genre', description: 'Fly the map to a genre. Allowed: ' + places().map(s => s.name).join(', ') + '. Finer sub-genres work too, such as Djent, Deathcore, Britpop, Acid house or Bachata.', inputSchema: { type: 'object', properties: { genre: { type: 'string' } }, required: ['genre'] },
      execute({ genre }) { const p = findPlace(genre); if (!p) throw new Error('Not on the map. Pick a close one from the list.'); visit(p); return { shown: p.name, artists: p.count, inside_it: inside(p).map(o => o.name) }; } },
    { name: 'show_artist', description: 'Fly the map to an artist without playing them.', inputSchema: { type: 'object', properties: { artist: NAME }, required: ['artist'] },
      async execute({ artist }) { const { mine, found } = await anyone(artist), id = found ? found.id : (SKY_DATA.mine[mine.name] || [])[3] ?? mine.id; if (id === undefined) throw new Error('They are not on the map.'); if (steps && !steps.some(o => o.id === id)) clearRoute(); if (inClusters()) shutCluster(); cloud.go(true); shutGenres(); await sky.meet(id); const name = found ? found.name : mine.name; say(`Here’s ${name}.`); return { shown: name, style: sky.styleNameOf(id) }; } },
    { name: 'show_route', description: 'Light up the way from one artist to another through people who worked together (shared records, bands and their members). Leave out from to start at the artist playing now. Set play to also play the way there, artist by artist.', inputSchema: { type: 'object', properties: { from: NAME, to: NAME, play: { type: 'boolean' } }, required: ['to'] }, execute: showRoute },
    { name: 'wormhole', description: 'Fly through a wormhole: a thread between two artists who worked together but belong to very different music. Name an artist to use one of theirs, or leave it out for a surprise. Nothing is played.', inputSchema: { type: 'object', properties: { artist: NAME } }, execute: goThrough },
    { name: 'set_effects', description: 'Change how the sky is drawn. how_alike: 100 = every style is its own cloud, lower joins similar styles into islands, 0 = one continent. gravity = the sky bends toward the artist playing. wormholes = show the threads. uncharted = show the artists whose genre nobody knows, as faint dots around the clouds.', inputSchema: { type: 'object', properties: { how_alike: { type: 'number', minimum: 0, maximum: 100 }, gravity: { type: 'boolean' }, wormholes: { type: 'boolean' }, uncharted: { type: 'boolean' } } },
      async execute({ how_alike: alike, gravity, wormholes, uncharted }) {
        if (inClusters()) shutCluster();
        cloud.go(true);
        if (gravity !== undefined) { bend(gravity); say(gravity ? `The sky bends toward ${now.name}.` : 'Gravity is off.'); }
        if (wormholes !== undefined) { tunnels(wormholes); say(wormholes ? 'Tap a glowing thread to fly through it.' : 'Wormholes hidden.'); }
        if (uncharted !== undefined) { unchart(uncharted); say(uncharted ? SHOWN_AGAIN : HIDDEN_NOW); }
        if (alike !== undefined) { if (steps) clearRoute(); effects(true); sky.fit(); $('#alike').value = 100 - clamp(alike, 0, 100); await loosen(); say(threads.islands ? `Now it’s ${islandWords()}.` : 'Every style has its own cloud again.'); }
        return { how_alike: 100 - $('#alike').value, islands: threads.islands ? threads.islands.slice(0, 8).map(o => o.name) : null, gravity: sky.gravity, wormholes: threads.wormholes, uncharted: sky.uncharted };
      } },
    { name: 'show_map', description: 'everyone = the whole sky of artists; mine = the closer map of the listener’s own artists.', inputSchema: { type: 'object', properties: { view: { type: 'string', enum: ['everyone', 'mine'] } }, required: ['view'] }, execute({ view }) { if (inClusters()) shutCluster(); if (view === 'mine') { cloud.go(false); say('Here are your artists.'); } else { cloud.go(true); sky.fit(); say('Here’s everyone.'); } return { shown: view }; } },
    { name: 'download', description: 'Songs kept on this computer, to play without internet. get = keep a song (artist and song) or an album (artist and album); with nothing named, the song playing. remove = take away what matches. show = open the list.', inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['get', 'remove', 'show'] }, artist: { type: 'string' }, album: { type: 'string' }, song: { type: 'string' } } }, execute: downloadDo },
    { name: 'correct_song', description: 'The recording that is playing is the wrong one, such as a live version or another band’s song: play the next best recording, now and from now on. Only when the listener says so.', inputSchema: { type: 'object', properties: {} }, async execute(_, still = () => {}) { still(false); await wrongSong(); return state(); } },
    { name: 'control', description: 'Pause, resume, skip to the next song, or go back to the one before.', inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['pause', 'resume', 'skip', 'back'] } }, required: ['action'] }, async execute({ action }, still = () => {}) { if (action === 'skip') { still(); await skip(); } else if (action === 'back') { still(); await goBack(); } else if (silent) { if (action === 'resume') { still(); toggle(); } } else { if (on !== (action === 'resume')) toggle(); say(on ? `Playing ${now.name}.` : 'Paused.'); } return state(); } },
    { name: 'seek', description: 'Go to a moment in the song playing: seconds from its start, or by = so many seconds on (negative: back).', inputSchema: { type: 'object', properties: { seconds: { type: 'number' }, by: { type: 'number' } } }, execute({ seconds, by }) {
      if (seconds === undefined && by === undefined) throw new Error('Say where to: seconds from the start, or by how many.');
      if (silent || !sound.ready || !length) throw new Error(silent ? 'Nothing is playing yet.' : `“${song}” hasn’t started yet.`);
      sound.at = at = clamp(by === undefined ? seconds : at + by, 0, Math.max(0, length - 1)); draw(); say(`“${song}”, from ${clock(at)}.`); return playing1();
    } },
    { name: 'jump_to', description: 'Up next, by position from 1 as in whats_playing: play that one right away, or with to, move it to another position. Works for the queue and for the app’s own picks.', inputSchema: { type: 'object', properties: { position: { type: 'integer' }, to: { type: 'integer' } }, required: ['position'] }, async execute({ position, to }, still = () => {}) {
      const x = lined[position - 1]; if (!x) throw new Error(`Up next has ${lined.length} things.`);
      if (to !== undefined) { if (to !== position && !reorder(position - 1, to - 1)) throw new Error($('#says').textContent); } else { still(); if (x.kind) await playNow(x); else play(x); }
      return playing1();
    } },
    { name: 'look_around', description: 'Turn, move or zoom the galaxy, as if dragging it. steps = how far, 1 to 10. To go to an artist or a genre, use show_artist or show_genre.', inputSchema: { type: 'object', properties: { turn: WAY, move: WAY, zoom: { type: 'string', enum: ['in', 'out'] }, steps: { type: 'integer' } } }, execute({ turn, move, zoom, steps: n = 1 }) {
      const by = way => WAYS[way].map(v => v * 120 * clamp(n, 1, 10));
      if ([turn, move].some(way => way !== undefined && !Object.hasOwn(WAYS, way))) throw new Error('Ways are left, right, up and down.');
      if (!turn && !move && !['in', 'out'].includes(zoom)) throw new Error('Say how: turn, move or zoom.');
      if (inClusters()) shutCluster(); touched = performance.now();
      if (turn || move) cloud.go(true);
      if (turn) sky.turn(...by(turn)); if (move) sky.pan(...by(move));
      if (zoom) for (let i = clamp(n, 1, 10); i > 0; i--) $(zoom === 'in' ? '#zoomIn' : '#zoomOut').click();
      return screen1();
    } },
    { name: 'whats_on_screen', description: 'What the listener sees now: the view, who is picked, what is open, and how the switches are set. Changes nothing.', inputSchema: { type: 'object', properties: {} }, execute: screen1 },
    { name: 'about_artist', description: 'What the app knows about an artist: style, albums, best-known songs, whether they are one of the listener’s own, and why they would be picked. Changes nothing on screen.', inputSchema: { type: 'object', properties: { artist: NAME }, required: ['artist'] }, async execute({ artist }) {
      const { id, name, album, mine } = await whoever(artist), list = id === undefined ? [] : await albumsOf({ id, name }), titles = list.map(o => o.title);
      /* what they are comes with their name, a moment after their place */
      if (id !== undefined) { await sky.placeOf(id); for (let i = 0; i < 60 && !sky.nameOf(id); i++) await new Promise(ok => setTimeout(ok, 50)); }
      const songs1 = mine ? await learn(mine).then(() => mine.songs, () => null) : await CORE.songs({ name, albums: [...new Set([album, ...titles].filter(Boolean))] }).then(r => r.songs.map(t => t.title), () => null);
      return { artist: name, kind: id !== undefined && sky.kindOf(id) === 2 ? 'band' : 'artist', style: id === undefined ? null : sky.styleNameOf(id), genre_known: id !== undefined && !sky.isUncharted(id), known_for: album || null, albums: list.map(x => ({ title: x.title, year: x.year || null, kind: KIND[x.kind] })), songs: songs1, one_of_their_artists: !!mine && !mine.guest, playing: mine === now && !silent, why: mine ? reason(mine) : null };
    } },
    { name: 'similar_artists', description: 'Who is most like an artist, and how the app knows. Nobody for an artist without a known genre. Changes nothing.', inputSchema: { type: 'object', properties: { artist: NAME }, required: ['artist'] }, async execute({ artist }) {
      const { id, name, mine } = await whoever(artist); if (id !== undefined) await sky.placeOf(id);
      if (id !== undefined && sky.isUncharted(id)) return { artist: name, similar: [], note: 'No genre is known for them, so nobody knows who sounds like them.' };
      const linked = mine ? [...links.get(mine)].filter(([o]) => !lost(o)).sort((x, y) => y[1] - x[1]).map(([o, like]) => ({ artist: o.name, how: like >= 0.6 ? 'a close match among the listener’s artists' : 'loosely linked among the listener’s artists' })) : [];
      const near = id === undefined ? [] : (await sky.around(id, 10)).filter(o => o.name !== name && !linked.some(x => x.artist === o.name)).map(o => ({ artist: o.name, how: 'close to them on the map' }));
      return { artist: name, similar: [...linked, ...near] };
    } },
    { name: 'open_and_close', description: 'Open or close a part of the screen. player = the small player, large_player = it fills the screen (galaxy_behind = with the galaxy behind it), artist_page = details of one of the listener’s artists (give artist). Albums, sub-genres, a route and an artist’s card can only be closed here: albums, show_genre, show_route and show_artist open them.', inputSchema: { type: 'object', properties: { what: { type: 'string', enum: Object.keys(PARTS) }, open: { type: 'boolean' }, artist: { type: 'string' }, galaxy_behind: { type: 'boolean' } }, required: ['what'] }, execute({ what, open: yes = true, ...o }) {
      if (!Object.hasOwn(PARTS, what)) throw new Error(`Parts are ${Object.keys(PARTS).join(', ')}.`);
      PARTS[what](yes, o); return screen1();
    } },
    { name: 'set_look', description: 'Dark or light.', inputSchema: { type: 'object', properties: { dark: { type: 'boolean' } }, required: ['dark'] }, execute({ dark }) { if (dark !== THEME.dark) THEME.flip(); say(THEME.dark ? 'Lights off.' : 'Lights on.'); return { dark: THEME.dark }; } },
    { name: 'set_volume', description: 'How loud the music is, from 0 to 100 percent, or by = so much louder (negative: quieter).', inputSchema: { type: 'object', properties: { percent: { type: 'number' }, by: { type: 'number' } } }, execute({ percent, by }) {
      if (percent === undefined && by === undefined) throw new Error('Say how loud, from 0 to 100.');
      const v = Math.round(clamp(by === undefined ? percent : sound.volume + by, 0, 100));
      if (v !== sound.volume) { sound.volume = v; save({ volume: v }); }
      say(v ? `Volume ${v} percent.` : 'No sound.'); return { percent: v };
    } },
    { name: 'whats_playing', description: 'What is playing, how far along and why, what is next in order, and who the listener’s artists are.', inputSchema: { type: 'object', properties: {} }, execute: playing1 }
  ];
  ACTIONS.push({ name: THINK, description: 'Say in a small box what you are considering, and suggest up to 3 artists the listener can press to play. Doesn’t play anything.', inputSchema: { type: 'object', properties: { thought: { type: 'string', description: 'One short plain sentence, in the listener’s language' }, suggestions: { type: 'array', maxItems: 3, items: { type: 'object', properties: { artist: NAME, why: { type: 'string', description: 'A few words' } }, required: ['artist'] } } }, required: ['thought'] }, async execute({ thought, suggestions = [] }, still = () => {}) {
    if (!thinksAloud()) throw new Error('The listener has switched this box off.');
    const found = [], unknown = [];
    for (const { artist, why: because = '' } of suggestions.slice(0, 3)) try { const { mine, found: other } = await anyone(artist), id = mine ? idOf(mine) : other.id, { name } = mine || other; if (!found.some(o => o.id === id && o.name === name)) found.push({ id, name, mine, why: because }); } catch (e) { unknown.push(artist); }
    still(false); saidSo = true; ponder(thought, found); if (!thinking) goSoon();
    return { shown: true, ...(unknown.length ? { not_found: unknown } : {}) };
  } });
  const act = (name, input = {}, still) => Promise.resolve().then(() => ACTIONS.find(o => o.name === name).execute(input, still));

  /* ---------- Other agents, who come in through the Rust side ---------- */

  const LOOKS = ['find_artists', 'whats_on_screen', 'about_artist', 'similar_artists', 'whats_playing'], toolList = () => ACTIONS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema, ...(LOOKS.includes(name) ? { annotations: { readOnlyHint: true } } : {}) }));
  const thisPage = [...crypto.getRandomValues(new Uint8Array(8))].map(n => n.toString(16).padStart(2, '0')).join('');
  let guests1 = CORE.agentsIn, presses = 0, inTurn = Promise.resolve();
  ['pointerdown', 'keydown'].forEach(n => addEventListener(n, e => { if (e.isTrusted) presses++; }, true));
  async function outcomeOf(name, input, still) {
    try { return { done: await act(name, input, still) ?? {} }; } catch (e) { return { sorry: e.name === 'Error' && e.message ? e.message : 'That didn’t work. Check what was asked against the tool’s description.' }; }
  }
  /* What you do wins: a song an agent asked for doesn't start when you did something since. `was` = what you had pressed when it was asked */
  async function serve1({ id, name, input }, was, came) {
    const still = () => { if (!guests1) throw new Error('Agents were switched off in Music Galaxy.'); if (presses !== was) throw new Error('The listener did something else meanwhile, so this was left.'); };
    /* behind a slow one it may have waited so long that the agent has given up */
    if (!guests1 || performance.now() - came > 55000) return;
    await CORE.agents({ do: 'answer', id, outcome: await outcomeOf(name, input, still) }).catch(() => {});
  }
  /* Of all open pages only one waits for agents: whichever played last, and when it is closed the next. A browser has few connections to spare */
  let door1 = 0, inLine = false;
  const TURN = 'agents', others = window.BroadcastChannel && new BroadcastChannel(TURN);
  function attend(first = false) {
    if (!guests1 || door1 || (inLine && !first)) return;
    if (!navigator.locks) return void waitForWork();
    inLine = true;
    navigator.locks.request(TURN, { steal: first }, () => { inLine = false; return door1 ? null : waitForWork(); }).catch(() => { door1 = 0; inLine = false; attend(); });
  }
  let doors = 0;
  async function waitForWork() {
    const mine = door1 = ++doors; let known = false;
    while (guests1 && door1 === mine) {
      try {
        const work = await CORE.agents({ do: 'work', page: thisPage, tools: known ? null : toolList() }), was = presses, came = performance.now();
        known = true; if (!work.on) letIn(false);
        work.calls.forEach(c => { inTurn = inTurn.then(() => serve1(c, was, came)); });
      } catch (e) { known = false; await new Promise(ok => setTimeout(ok, 3000)); }
    }
    if (door1 === mine) door1 = 0;
  }
  /* on = agents may come in. The other pages are told */
  function letIn(on, tell = true) {
    if (tell && others && on !== guests1) others.postMessage(on);
    guests1 = on; $('#doorSwitch').textContent = on ? 'Shut them out' : 'Let them in'; attend();
  }
  if (others) others.addEventListener('message', e => letIn(e.data, false));
  /* this page plays now, so what agents ask for goes here */
  const toFront = () => { if (!guests1) return; attend(true); CORE.agents({ do: 'front', page: thisPage }).catch(() => {}); };

  /* ---------- Clusters: playlists shaped like the galaxy. They are kept. What is in one, and where
     everyone goes on the screen, is worked out in cluster.js ---------- */

  const { MOST_IN, roomIn } = Clusters, MOST_CLUSTERS = 20, TOO_FEW = 'A cluster needs two artists or two songs before it can play.';
  /* shown = the open one, listing = the list is open, held = who was picked on the map before, scene = what is drawn of the open one */
  let clusters = [], shown = null, listing = false, held = null, making = 0, scene = null, picked = null, adding = false, only = false;
  /* the first versions had the browser remember them */
  const fromBrowser = name => { try { return JSON.parse(localStorage.getItem(name)); } catch (e) { return null; } };
  clusters = Clusters.tidy(CORE.kept.clusters || fromBrowser('clusters'), MOST_CLUSTERS);
  clusters = Clusters.withFavorites(clusters);
  const saveClusters = () => { save({ clusters: JSON.parse(JSON.stringify(clusters)), ...mapNow() }); drawStar(); keepQueue(); giveIds(); };
  if (!CORE.kept.clusters && clusters.some(c => c.list.length)) saveClusters();

  /* The star beside the song puts it in Favorites, and takes it out again */
  const favorites = () => clusters.find(c => c.fav), starred = () => { const id = idOf(now); return id !== undefined && Clusters.holds(favorites().list, { id, name: now.name }, song); };
  function drawStar() {
    if (!now) return;
    const yes = starred(); ['#star', '#bigStar'].forEach(q => { const b = $(q); b.setAttribute('aria-pressed', yes); b.title = yes ? 'Take out of Favorites' : 'Add to Favorites'; });
  }
  let starring = false;
  async function star() {
    if (starring) return;
    const id = idOf(now), c = favorites(), who = { id, name: now.name, album: now.album || '' }, at = c.list.find(o => o.id === id && o.name === now.name), known = !STAND_IN.test(song), { album, seconds } = soughtOf(now, song, wanted1);
    if (id === undefined) return say(`${now.name} isn’t on the map, so they can’t join Favorites.`);
    starring = true;
    try {
      /* with any song of theirs in it, one song can't be taken out by itself */
      if (starred()) await alter(c, [], [Clusters.chosen(at) ? { ...who, songs: [song] } : who]);
      else if (known) await alter(c, [{ ...who, songs: [song], from: { [song]: { album, seconds } } }], []);
      else say('This song is still being looked for. Give it a star once it plays.');
    } finally { starring = false; }
  }
  const STAR = '<svg class="fav" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.2l2.7 5.6 6.1.8-4.5 4.3 1.1 6.1-5.4-3-5.4 3 1.1-6.1L3.2 9.6l6.1-.8z"/></svg>';
  const inWords = l => l.join(', ').replace(/, ([^,]*)$/, ' and $1');
  const freshName = (name, but) => { const used = clusters.filter(c => c !== but).map(c => plain(c.name)); let n = name = name.trim().slice(0, 36), i = 2; while (used.includes(plain(n))) n = `${name} ${i++}`; return n; };
  const findCluster = name => clusters.find(c => plain(c.name) === plain(name)) || clusters.find(c => ` ${plain(c.name)} `.includes(` ${plain(name)} `));
  const card1 = ({ mine, found }) => { const o = found || { id: idOf(mine), name: mine.name, album: mine.album || '', mbid: mine.mbid }; if (o.id === undefined) throw new Error(`${o.name} isn’t on the map, so they can’t join a cluster.`); return { id: o.id, name: o.name, album: o.album || '', ...(o.mbid ? { mbid: o.mbid } : {}) }; };
  const inClusters = () => !!shown || listing;
  const playsNow = c => (!!pool && poolName === c.name) || (!!queue[0] && queue[0].kind === 'cluster' && !!queue[0].started && queue[0].title === c.name);
  const faceOf = o => { const a = byId(o.id); if (!a) faceFor(o); return a ? a.pic : picOf(o.id, o.name); };

  /* Some problems need to be seen in an open cluster, where the line the agent speaks on is hidden */
  let telling = 0;
  function warn(text) { say(text); if (!inClusters()) return; clearTimeout(telling); $('#panel').classList.add('telling'); telling = setTimeout(() => $('#panel').classList.remove('telling'), 4000); }

  /* only = the open cluster by itself, without the galaxy: albums circle their artist and lead to their songs. Otherwise the galaxy lies behind it */
  const byItself = () => !!shown && (only || shown.list.length > MOST_IN);
  /* a cluster hides most of the sky, or all of it: that part needn't be drawn */
  const shade = () => { sky.cover = !inClusters() || behind ? '' : listing || byItself() ? 'all' : 'dots'; };
  function clusterStage() {
    const yes = inClusters(), p = $('#panel');
    if (!shown) { scene = null; picked = null; adding = false; }
    if (yes) { menu(false); if (sky.chosen) sky.choose(null); } else p.classList.remove('telling');
    p.classList.toggle('clustered', yes); p.classList.toggle('listing', listing); p.classList.toggle('adding', adding); p.classList.toggle('only', byItself());
    $('#clusterDelete').hidden = !!shown && !!shown.fav; $('#clusterOnly').hidden = !!shown && shown.list.length > MOST_IN;
    $('#clusterOnly').textContent = only ? 'Show the galaxy' : 'Only this cluster';
    $('#clusters').hidden = !yes; $('#clusterOpen').hidden = !shown; $('#clusterAll').hidden = !listing; $('#clusterMenu').hidden = true; $('#clusterMore').setAttribute('aria-expanded', false);
    $('#clustersOpen').setAttribute('aria-expanded', yes); $('#clusterAdd').setAttribute('aria-pressed', adding);
    $('#cloud').tabIndex = yes ? -1 : 0; cloud.routing = yes || !!steps; drawFold(); cloud.barred = yes; shade();
    box.placeholder = hint();
  }
  async function showCluster(c) {
    const turnNo = ++making;
    if (!inClusters()) held = sky.chosen;
    if (steps) clearRoute();
    shutAlbums(); shutGenres(); effects(false); cloud.go(true);
    if (threads.islands) { $('#alike').value = 0; await loosen(); }
    /* the numbers can change when the map is made again */
    const ids = await Promise.all(c.list.map(numberOf));
    if (turnNo !== making) return false;
    /* whoever this map doesn't know has no place in the drawing. They are kept, for a map that does */
    const gone = c.list.filter((o, i) => ids[i] === null); if (gone.length) c.missing = [...(c.missing || []), ...gone];
    c.list = c.list.map((o, i) => ({ ...o, id: ids[i] })).filter((o, i, l) => o.id !== null && l.findIndex(x => x.id === o.id) === i);
    const spots = await Promise.all(c.list.map(o => sky.placeOf(o.id)));
    if (turnNo !== making) return false;
    const fresh = shown !== c, was = !fresh && scene ? scene.ghosts.filter(g => !c.list.some(o => o.id === g.id)) : [];
    if (fresh) { picked = null; adding = !c.list.length; $('#clusterStage').scrollTop = 0; }
    if (!c.list.some(o => o.id === picked)) picked = null;
    shown = c; listing = false; scene = { tree: Clusters.web(c.list, spots.map((p, i) => (sky.isUncharted(c.list[i].id) ? null : p))), ghosts: was };
    clusterStage(); drawOpen();
    if (fresh) (adding ? box : $('#clusterBack')).focus({ preventScroll: true });
    if (spots.length) sky.frameAll(spots, { top: 60, bottom: 90 });
    hintAt(c, turnNo);
    return true;
  }
  /* Up to two artists who would fit: one close to the first in the cluster, one close to the last */
  async function hintAt(c, turnNo) {
    const l = c.list, ghosts = scene.ghosts.slice(0, MOST_IN - l.length);
    if (!l.length || l.length >= MOST_IN) { scene.ghosts = []; return drawOpen(); }
    for (const from of [l[0], l[l.length - 1]]) {
      if (ghosts.length >= Math.min(2, MOST_IN - l.length)) break;
      const near = await sky.around(from.id, 16), o = near.find(x => !l.some(y => y.id === x.id) && !ghosts.some(y => y.id === x.id));
      if (turnNo !== making || shown !== c) return;
      if (o) ghosts.push({ id: o.id, name: o.name, album: o.album || '', near: from.id });
    }
    scene.ghosts = ghosts; drawOpen();
  }
  const stars = new Map();
  function star1(key) {
    if (!stars.has(key)) {
      const face = make('button', { type: 'button', className: 'face' }), el = make('div', { className: 'star' }, face, make('p'));
      stars.set(key, el); $('#clusterMap').append(el);
    }
    return stars.get(key);
  }
  function drawOpen() {
    const c = shown, s = scene;
    /* between a change and showCluster, the web is still that of the old list */
    if (!c || !s || s.tree.length !== c.list.length || s.tree.some(o => !c.list.some(x => x.id === o.id))) return;
    /* more than fit over the galaxy are always by themselves, where it scrolls */
    const lone = byItself(), W = $('#clusters').offsetWidth, H = $('#clusters').offsetHeight, low = H <= 500, small = W <= 600 || low, plays = playsNow(c), id = idOf(now), next = plays && plan[0] ? idOf(plan[0]) : null;
    const name = $('#clusterName'); if (document.activeElement !== name) name.value = c.name;
    name.size = Math.max(4, name.value.length);
    $('#clusterCount').textContent = Clusters.count(c.list);
    $('#clusterPlay').hidden = plays || !Clusters.ready(c.list); $('#clusterStop').hidden = !plays; $('#clusterEmpty').hidden = !!c.list.length;
    $('#clusterOpen').style.setProperty('--tone', Clusters.TONES[c.tone]);
    const stage1 = $('#clusterStage'), wide = small ? 92 : 170, tall = small ? 15 : 17.25, round = small ? 46 : 64, far = small ? 50 : 74, disc1 = small ? 24 : 36;
    /* by itself: what circles whom, and a place for every song */
    const single = c.list.reduce((n, o) => n + (o.songs ? o.songs.length : 0), 0), most = single <= 40 ? undefined : Math.max(3, Math.floor(40 / c.list.filter(o => o.songs).length));
    const orbits = c.list.map(o => (lone && Clusters.chosen(o) ? Clusters.orbit(o, t => discName(o, t), most) : null));
    const tunes = orbits.flatMap((b, up) => (b ? [...b.songs.map(t => ({ up, title: t.title, disc: t.disc, sub: plain(b.discs[t.disc].title) === plain(t.title) ? 'Single' : b.discs[t.disc].title })), ...(b.more ? [{ up, title: `${b.more} more`, disc: -1, sub: '' }] : [])] : []));
    const ghosts = lone ? [] : s.ghosts, all = [...c.list.map(o => ({ o })), ...ghosts.map(o => ({ o, ghost: true })), ...tunes.map(tune => ({ o: c.list[tune.up], tune }))];
    const wall = small ? 0 : Math.max(20, (W - 860) / 2);
    /* everyone gets room for their picture, name, songs and the word Next, so nobody moves when the song changes */
    const boxes = all.map(({ o, ghost, tune }, i) => {
      const text = tune ? tune.title : o.name, long = text.length * (small ? 7.2 : 8), lines = Math.ceil(long / wide), under = tune ? tune.sub || 'Album' : lone ? '' : Clusters.songsIn(o), broad = Math.min(wide, Math.max(long, under.length * (small ? 6.8 : 7.4)) + 8);
      if (tune) return { w: Math.max(30, broad), long: Math.min(wide, long), r: 9, up: 11, down: 13 + Math.min(2, lines) * tall + 15 };
      const ring = !ghost && orbits[i] ? far + disc1 / 2 : 0, r = ring ? ring + (orbits[i].discs.some(d => d.whole) ? 17 : 2) : ghost ? 22 : round / 2 + 4;
      return { w: Math.max(2 * (ring || r) + 8, broad), long: Math.min(wide, long), r, up: (ring || r) + 4, down: r + 8 + lines * tall + (under ? 15 : 0) + (ghost ? 0 : 18) };
    });
    const area = { l: wall + 4, r: W - wall - 4, t: (small ? 68 : 72), b: H - (small ? 84 : 100) }, place = id => c.list.findIndex(o => o.id === id);
    const ties = [...s.tree.slice(1).map(o => [place(o.id), place(s.tree[o.up].id)]), ...ghosts.map((g, i) => [c.list.length + i, Math.max(0, place(g.near))]), ...tunes.map((t, i) => [c.list.length + ghosts.length + i, t.up])];
    const key1 = JSON.stringify([boxes, area, ties]); if (s.key !== key1) { s.key = key1; const got = lone ? Clusters.unroll(boxes, ties, area) : { at: Clusters.spread(boxes, ties, area), b: area.b }; s.over = got.at.map((p, i) => !!all[i].tune && p[1] < got.at[all[i].tune.up][1]);
      /* a song above its artist has its title on top, out of the way of the line. It keeps the same room, upside down */
      s.at = got.at.map(([x, y], i) => [x, s.over[i] ? y + boxes[i].down - boxes[i].up : y]); s.tall = got.b + H - area.b; }
    const at = s.at, down1 = lone ? stage1.scrollTop : 0;
    /* with many songs it is taller than the screen, and scrolls */
    $('#clusterOpen').style.setProperty('--tall', s.tall + 'px');
    const spot = new Map(all.flatMap(({ o, tune }, i) => (tune ? [] : [[o.id, i]]))), keep = new Set();
    /* the bars for whoever you tapped cover the bottom: everyone moves up if that is where they are */
    const mine = place(picked), bars = H - (low ? 144 : small ? 212 : 228), lift = mine >= 0 && (small || Math.abs(at[mine][0] - W / 2) < 200 + boxes[mine].w / 2) ? Math.max(0, at[mine][1] - down1 + boxes[mine].down - bars) : 0;
    $('#clusterOpen').style.setProperty('--lift', -lift + 'px');
    all.forEach(({ o, ghost, tune }, i) => {
      const key = tune ? `s${o.id} ${tune.title}` : (ghost ? 'g' : 'a') + o.id, isNew = !stars.has(key), el = star1(key), [face, text] = el.children;
      keep.add(key);
      el.className = 'star' + (ghost ? ' ghost' : tune ? ' song' + (o.id === id && plain(song) === plain(tune.title) ? ' on' : '') + (s.over[i] ? ' over' : '') : o.id === id ? ' now' : '') + (o.id === picked && !ghost && !tune ? ' picked' : '') + (lift && !lone && at[i][1] - boxes[i].up - lift < 56 ? ' off' : '');
      el.style.left = at[i][0] + 'px'; el.style.top = at[i][1] + 'px';
      if (ghost) {
        if (isNew) { face.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>'; face.setAttribute('aria-label', `Add ${o.name}`); text.textContent = o.name; text.setAttribute('aria-hidden', true); }
        face.onclick = () => attempt(alter(c, [{ id: o.id, name: o.name, album: o.album }], []));
        return;
      }
      if (tune) {
        face.setAttribute('aria-label', `${tune.title}, ${o.name}`); face.onclick = () => { picked = picked === o.id ? null : o.id; drawOpen(); };
        text.setAttribute('aria-hidden', true); text.replaceChildren(make('span', { textContent: tune.title }), ...(tune.sub ? [make('small', { textContent: tune.sub })] : []));
        return;
      }
      if (isNew) face.append(make('img', { alt: '', src: faceOf(o) }));
      const songs = Clusters.songsIn(o);
      /* the name hangs below what circles them */
      text.style.marginTop = orbits[i] ? boxes[i].r + 4 - (o.id === id ? (small ? 31 : 46) : round / 2) + 'px' : '';
      face.setAttribute('aria-label', o.name + (songs ? `, ${songs}` : '') + (o.id === id ? ', playing' : o.id === next ? ', next' : '')); face.setAttribute('aria-expanded', o.id === picked);
      face.onclick = () => { picked = picked === o.id ? null : o.id; drawOpen(); };
      text.setAttribute('aria-hidden', true);
      text.replaceChildren(o.name, ...(songs && !lone ? [make('small', { textContent: songs })] : []), ...(o.id === next && next !== id ? [make('em', { textContent: 'Next' })] : []));
    });
    stars.forEach((el, key) => { if (!keep.has(key)) { el.remove(); stars.delete(key); } });
    const glow = $('#clusterGlow'); while (glow.children.length > c.list.length) glow.lastChild.remove(); while (glow.children.length < c.list.length) glow.append(make('i'));
    c.list.forEach((o, i) => { glow.children[i].style.left = at[i][0] + 'px'; glow.children[i].style.top = at[i][1] + 'px'; });
    /* the thick line to who comes next starts under a name instead of running through it, unless that leaves next to nothing */
    const from = (i, to) => { const [x, y] = at[i], o = boxes[i], cut = Clusters.within(at[i], to, { l: x - o.long / 2 - 3, r: x + o.long / 2 + 3, t: y + o.r, b: y + o.down - (all[i].o.id === next ? 2 : 20) }); return cut ? at[i].map((v, k) => Math.round(v + (to[k] - v) * cut[1])) : at[i]; };
    const line = (p, q) => `M${p.join(' ')}L${q.join(' ')}`, spotOf = o => at[spot.get(o)];
    $('#clusterWeb .ties').setAttribute('d', s.tree.map((o, i) => (i ? line(spotOf(o.id), spotOf(s.tree[o.up].id)) : '')).join(''));
    let hop = '';
    if (next !== null && next !== id && spot.has(next) && spot.has(id)) { const i = spot.get(id), j = spot.get(next), p = from(i, at[j]), q = from(j, at[i]); hop = Math.hypot(p[0] - q[0], p[1] - q[1]) > 30 && (p[0] - q[0]) * (at[i][0] - at[j][0]) + (p[1] - q[1]) * (at[i][1] - at[j][1]) > 0 ? line(p, q) : line(at[i], at[j]); }
    $('#clusterWeb .hop').setAttribute('d', hop);
    circling(orbits.flatMap((b, i) => (b ? [{ o: c.list[i], at: at[i], discs: b.discs, songs: tunes.flatMap((t, k) => (t.up === i && t.disc >= 0 ? [{ title: t.title, disc: t.disc, at: at[c.list.length + ghosts.length + k] }] : [])) }] : [])), far, disc1);
    drawPick(next);
  }
  /* The album a song in a cluster is on, as far as is known. A single is its own album */
  const listGot = new Map();
  function discName(o, title) {
    const from = Clusters.meant(o, title); if (from && from.album) return from.album;
    const a = artists.find(x => !x.guest && x.name === o.name && x.albums), k = a ? a.songs.findIndex(t => plain(t) === plain(title)) : -1, n = k < 0 ? '' : a.albums[k], m = title.match(/^(.+), song \d+$/);
    if (n && n !== 'Album not known') return n === 'Single' ? title : n;
    if (m) return m[1];
    if (!listGot.has(o.name)) { listGot.set(o.name, []); albumsOf({ id: o.id, name: o.name }).then(l => { listGot.set(o.name, l); if (byItself()) drawOpen(); }); }
    return (listGot.get(o.name).find(x => x.kind === 'S' && plain(x.title) === plain(title)) || { title: '' }).title;
  }
  /* The albums go around, and the line to each song follows its album */
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let rings = [], drawn1 = null, going = 0, clock1 = 0, last1 = 0;
  function circling(list, far, wide) {
    const was = new Map(rings.map(g => [g.id, g]));
    rings = list.map(({ o, at, discs, songs }) => {
      const had = was.get(o.id), key = JSON.stringify(discs), first = songs.find(t => t.disc === 0), old = had && had.key === key ? had : null; was.delete(o.id);
      if (had && !old) had.els.forEach(el => el.remove());
      const els = old ? old.els : discs.map(d => { const el = make('div', { className: 'disc' }, make('img', { alt: '', src: moons.sleeve({ title: d.title }, o.id) }), ...(d.whole ? [make('span', { textContent: d.title })] : [])); $('#clusterMap').prepend(el); return el; });
      return { id: o.id, key, els, far, wide, to: at, now: had ? had.now : [...at], start: old ? old.start : first ? Math.atan2(first.at[1] - at[1], first.at[0] - at[0]) - clock1 * Clusters.SPIN : -0.6, songs: songs.map(t => { const s = had && had.songs.find(x => x.title === t.title); return { ...t, now: s ? s.now : [...t.at] }; }) };
    });
    was.forEach(g => g.els.forEach(el => el.remove()));
    cancelAnimationFrame(going); last1 = 0; around(0);
  }
  function around(ms) {
    const dt = last1 && ms ? Math.min(0.1, (ms - last1) / 1000) : 0; last1 = ms;
    if (!still.matches) clock1 += dt;
    const slide = still.matches ? 1 : Math.min(1, dt * 7), near = (p, q) => p.forEach((v, k) => { p[k] = Math.abs(q[k] - v) < 0.3 ? q[k] : v + (q[k] - v) * slide; });
    let paths = '', lines = '';
    if (!behind) rings.forEach(g => {
      near(g.now, g.to); const [x, y] = g.now, R = g.far;
      paths += `M${x - R} ${y}a${R} ${R} 0 1 0 ${2 * R} 0a${R} ${R} 0 1 0 ${-2 * R} 0`;
      const spots = g.els.map((el, i) => { const w = Clusters.turnOf(i, g.els.length, g.start, clock1), p = [x + Math.cos(w) * R, y + Math.sin(w) * R]; el.style.transform = `translate(${(p[0] - g.wide / 2).toFixed(1)}px,${(p[1] - g.wide / 2).toFixed(1)}px)`; return p; });
      g.songs.forEach(t => { near(t.now, t.at); lines += `M${spots[t.disc].map(v => v.toFixed(1)).join(' ')}L${t.now.map(v => v.toFixed(1)).join(' ')}`; });
    });
    if (!behind) { if (paths !== drawn1) $('#clusterWeb .rings').setAttribute('d', drawn1 = paths); $('#clusterWeb .spokes').setAttribute('d', lines); }
    if (rings.length && !still.matches) going = requestAnimationFrame(around);
  }
  const titlesOf = async (o, a) => { if (a) { await learn(a); return a.songs.filter(t => !STAND_IN.test(t)); } const { songs, sure } = await CORE.songs({ name: o.name, albums: [...new Set([o.album, ...(await albumsOf({ id: o.id, name: o.name })).map(x => x.title)].filter(Boolean))] }); return sure ? songs.map(t => t.title) : []; };
  /* Whoever you tapped: which of their songs can play, and what to do with them */
  let chips = '', known1 = null;
  function drawPick(next) {
    const o = shown.list.find(x => x.id === picked), who = o; $('#clusterPick').hidden = !o; if (!o) { chips = ''; return; }
    $('#clusterPickName').textContent = o.name;
    $('#clusterNext').hidden = o.id === next || o.id === idOf(now);
    const c = shown, a = byId(o.id), known = [...(o.songs || []), ...(a ? a.songs : [])].filter((t, i, l) => !STAND_IN.test(t) && l.indexOf(t) === i);
    const draw1 = (more, discs) => {
      /* every change makes the cluster's list anew, so whoever this is gets looked up again each time */
      const live = () => c.list.find(x => x.id === who.id), o = live(); if (!o) return;
      const titles = [...known, ...(known1.top || []), ...more].filter((t, i, l) => l.findIndex(k => letters(k) === letters(t)) === i).slice(0, 30), chip = (text, on1, run, d) => { const b = make('button', { type: 'button' }, ...(d ? [make('img', { alt: 'Album: ', src: moons.sleeve({ title: d.title }, o.id) })] : []), text); b.setAttribute('aria-pressed', on1); b.addEventListener('click', run); return make('li', {}, b); };
      const had1 = o.albums || [], has = (at, d) => (at.albums || []).some(x => letters(x.title) === letters(d.title)), every = [...had1, ...discs.filter(d => !has(o, d))].sort((x, y) => (plain(x.title) < plain(y.title) ? -1 : 1));
      const key = JSON.stringify([c.name, o.id, o.songs, had1.map(d => d.title), titles, every.length]); if (key === chips) return; chips = key;
      const row = $('#clusterTracks'), had = [...row.querySelectorAll('button')].indexOf(document.activeElement), at = row.scrollLeft, sorted = titles.slice().sort(), can = (Clusters.playable(o) || []).map(letters);
      const set = change1 => { const o = live(); if (!o) return; try { change1(o); } catch (e) { return warn(e.message); } attempt(settled(c)); };
      row.replaceChildren(chip('Any song', !Clusters.chosen(o), () => set(o => { delete o.songs; delete o.albums; delete o.from; })), ...sorted.map(t => chip(t, can.includes(letters(t)), () => set(o => Clusters.flip(o, t)))), ...every.map(d => chip(d.title, has(o, d), () => { if (!d.of || has(o, d)) return set(o => Clusters.flipAlbum(o, d)); /* pressed twice while its songs load, it still goes in once */ attempt(openSongs(d.of).then(() => { const o = live(); if (o && !has(o, d)) set(o => Clusters.flipAlbum(o, discOf(d.of))); })); }, d)));
      row.scrollLeft = at; if (had >= 0 && row.children[had]) row.children[had].firstChild.focus({ preventScroll: true });
    };
    /* what was found for this artist before stays on the screen while a change is drawn */
    if (!known1 || known1.c !== c || known1.id !== o.id) known1 = { c, id: o.id, more: [], discs: [] };
    draw1(known1.more, known1.discs);
    /* the names of their singles are the names of songs. Up to ten of their albums can go in whole */
    albumsOf({ id: o.id, name: o.name }).then(l => { if (shown !== c || picked !== o.id) return; Object.assign(known1, { more: l.filter(x => x.kind === 'S').map(x => x.title), discs: l.filter(x => x.kind === 'A' || x.kind === 'E').slice(0, 10).map(x => ({ title: x.title, of: x })) }); draw1(known1.more, known1.discs); });
    /* and their best-known songs */
    if (known1.songs) return; known1.songs = true; const mine = known1;
    titlesOf(o, a).then(l => { mine.top = l; if (shown === c && picked === o.id && known1 === mine) draw1(mine.more, mine.discs); }, () => { mine.songs = false; });
  }
  function shutCluster() { if (!inClusters()) { making++; return; } making++; shown = null; listing = false; held = null; stars.forEach(el => el.remove()); stars.clear(); chips = ''; circling([]); clusterStage(); shelve(); }

  /* The list: every cluster as a small galaxy of its own */
  function listClusters() {
    const was = sky.chosen || held; making++; shown = null; listing = true;
    stars.forEach(el => el.remove()); stars.clear(); chips = ''; circling([]);
    shutAlbums(); shutGenres(); if (steps) clearRoute();
    effects(false); held = was; cloud.go(true); clusterStage(); drawList();
    $('#clustersClose').focus({ preventScroll: true });
  }
  function drawList() {
    const who = held && held.name ? held : { name: now.name };
    $('#clusterNew').textContent = `New ${held && held.name && sky.isUncharted(held.id) ? 'with' : 'around'} ${who.name}`;
    $('#clusterList').replaceChildren(...clusters.map(c => {
      const tiny = make('span', { className: 'tiny' }), note = (playsNow(c) ? 'Playing, ' : '') + Clusters.count(c.list), b = make('button', { type: 'button' }, tiny, make('b', { textContent: c.name }), make('i', { textContent: note }));
      b.style.setProperty('--tone', Clusters.TONES[c.tone]); b.setAttribute('aria-label', `${c.name}. ${note}. Open`);
      b.addEventListener('click', () => attempt(showCluster(c)));
      drawTiny(c, tiny);
      return make('li', {}, b);
    }), ...(clusters.length > 1 ? [] : [make('li', { className: 'none', textContent: 'No clusters yet. Make one around an artist, or pick them yourself.' })]));
  }
  async function drawTiny(c, el) {
    const list = (await Promise.all(c.list.map(async o => { const id = await numberOf(o); return id === null ? null : { ...o, id, p: await sky.placeOf(id) }; }))).filter(Boolean);
    if (!el.isConnected) return;
    if (!list.length) { if (c.fav) el.innerHTML = STAR; return; }
    const d = list.length > 5 ? 30 : 42, W = el.offsetWidth || 184, tree = Clusters.web(list, list.map(o => (sky.isUncharted(o.id) ? null : o.p))), place = id => list.findIndex(o => o.id === id);
    const at = Clusters.spread(list.map(() => ({ w: d + 6, up: d / 2 + 3, down: d / 2 + 3 })), tree.slice(1).map(o => [place(o.id), place(tree[o.up].id)]), { l: 14, t: 12, r: W - 14, b: 154 }), spot = id => at[place(id)].join(' ');
    el.innerHTML = `<svg aria-hidden="true"><path d="${tree.map((o, i) => (i ? `M${spot(o.id)}L${spot(tree[o.up].id)}` : '')).join('')}"/></svg>`;
    el.style.setProperty('--d', d + 'px');
    el.append(...list.map((o, i) => { const im = make('img', { alt: '', src: faceOf(o) }); im.style.left = at[i][0] + 'px'; im.style.top = at[i][1] + 'px'; return im; }));
  }

  /* After a change: save, carry on playing with what is in it now, and draw it */
  async function settled(c) {
    saveClusters();
    if (pool && poolName === c.name) { if (Clusters.ready(c.list)) await playCluster(c, true); else { endCluster(); refresh(); } }
    if (shown === c) await showCluster(c); else if (listing) drawList();
  }
  /* The map's numbers for everyone in it, which can have changed since it was saved */
  async function freshen(c) { const list = c.list, ids = await Promise.all(list.map(numberOf)); list.forEach((o, i) => { if (ids[i] !== null) o.id = ids[i]; }); }
  /* Puts in and takes out artists or songs. Gives back what couldn't be done */
  async function change(c, add, drop) {
    await freshen(c);
    const not = [...add.map(o => Clusters.put(c.list, o, roomIn(c))), ...drop.map(o => Clusters.take(c.list, o))].filter(Boolean);
    await settled(c);
    return not;
  }
  const called = o => (Clusters.chosen(o) ? inWords([...(o.albums || []).map(d => d.title), ...(o.songs || [])].map(t => `“${t}”`)) : o.name);
  /* A whole album, the way a cluster keeps it. o = one of albumsOf */
  const discOf = o => ({ title: o.title, songs: songsOf(o).map(s => s.full), seconds: songsOf(o).map(s => s.seconds || null) });
  /* some of an artist, for a cluster: a whole album, with its songs looked up first */
  const wholeDisc = async o => { await openSongs(o); return { albums: [discOf(o)] }; };
  async function alter(c, add, drop) {
    const not = await change(c, add, drop);
    if (not.length) warn(not.join(' ')); else say(`${inWords([...add, ...drop].map(called))} ${add.length ? 'added to' : 'taken out of'} “${c.name}”.`);
    return not;
  }
  /* what an artist's song is called until their songs are looked up */
  const STAND_IN = /^A song of theirs$/;
  const knownSong = n => { const a = artists.find(x => !x.guest && x.songs.some(t => plain(t) === plain(n))); return a ? { a, title: a.songs.find(t => plain(t) === plain(n)) } : null; };
  /* What someone means by a name: an artist, a song we know, an album, or "a song or album by an artist" */
  const ALBUM = /^(?:the\s+)?album\s+|\s+album$/i, bare = t => t.trim().replace(ALBUM, '').trim().replace(/^["“']|["”']$/g, '');
  /* q = what someone typed, or { kind: 'song' or 'album', title, artist } when that is known */
  async function meant(q) {
    await sky.openBook();
    const typed = typeof q === 'string', by = typed ? q.match(/^(.+)\s+by\s+(.+)$/i) : q.artist && [q, q.title, q.artist], n = typed ? q : q.title, says = typed && ALBUM.test((by ? by[1] : n).trim());
    const whole = typed && ((says ? artists.find(a => plain(a.name) === plain(n)) : own(n)) || sky.book.exact.get(sky.flat(n)));
    if (whole) return card1(await anyone(n));
    const said = by ? by[1] : n, t = typed ? bare(said) : said, song = q.kind === 'song', sure = says || q.kind === 'album', known = !by && !sure && knownSong(n), maker = !by && !known && whoMade(t);
    if (known) return { ...card1({ mine: known.a }), songs: [known.title] };
    if (!by && !maker) { if (sure) throw new Error(`I don’t know who made an album called “${t}”. Say who it is by.`); return card1(await anyone(n)); }
    const o = card1(await anyone(maker || by[2])), a = byId(o.id), titled = x => a && a.songs.find(s => plain(s) === plain(x)), song1 = titled(said) || (!sure && titled(t));
    if (song1 && q.kind !== 'album') return { ...o, songs: [song1] };
    if (song) return { ...o, ...await realSong(o, t) };
    /* a title can have the word album in it, so the whole of it comes first */
    const all = await albumsOf(o), list = all.filter(x => x.kind !== 'S'), named = (l, x) => l.find(k => plain(k.title) === plain(x)), d = named(list, said) || named(list, t) || (sure && sameAlbum(list, t)), single = typed && !d && named(all, said);
    if (d) return { ...o, album: d.title, ...await wholeDisc(d) };
    if (single) return { ...o, songs: [single.title] };
    if (sure) throw new Error(`I don’t know an album called “${t}” by ${o.name}.`);
    return { ...o, ...await realSong(o, t) };
  }
  /* A song by its title, as it is really called. Without internet it goes in as it was typed */
  async function realSong(o, title) {
    title = title.slice(0, 80);
    try {
      const { track, sure } = await CORE.matching({ artist: o.name, title, album: '', seconds: null });
      return sure ? { songs: [track.title], from: { [track.title]: { album: track.album || '', seconds: track.seconds || null } } } : { songs: [title] };
    } catch (e) { if (e.word === 'nobody') throw new Error(`I can’t find a song called “${title}” by ${o.name}.`); return { songs: [title] }; }
  }
  /* Whoever is meant that is in this cluster already: known by name, even when the book of names doesn't have them */
  function inIt(c, q) {
    const typed = typeof q === 'string', n = typed ? q : q.title, who = x => c.list.find(o => plain(o.name) === plain(x)), by = typed ? n.match(/^(.+)\s+by\s+(.+)$/i) : q.artist && [q, q.title, q.artist], said = by ? by[1] : n, t = typed ? bare(said) : said;
    const kind = q.kind || (ALBUM.test(said.trim()) ? 'album' : ''), one = (l, name = x => x) => l.find(x => plain(name(x)) === plain(said)) || l.find(x => plain(name(x)) === plain(t)), part = o => {
      const d = kind !== 'song' && one(o.albums || [], x => x.title), s = one(Clusters.playable(o) || []);
      return s && (kind !== 'album' || (typed && plain(s) === plain(said))) ? { id: o.id, name: o.name, songs: [s] } : d ? { id: o.id, name: o.name, albums: [d] } : null;
    };
    if (typed && who(n)) return { id: who(n).id, name: who(n).name };
    if (by && who(by[2])) return part(who(by[2])) || { id: who(by[2]).id, name: who(by[2]).name, ...(kind === 'album' ? { albums: [{ title: t, songs: [] }] } : { songs: [t] }) };
    return c.list.map(part).find(Boolean) || null;
  }
  async function addHere(text) { const c = shown; if (c) await alter(c, [await meant(text)], []); }
  async function newCluster(list, name) {
    if (clusters.length > MOST_CLUSTERS) throw new Error(`That’s ${MOST_CLUSTERS} clusters, the most there can be. Delete one first.`);
    const c = { name: freshName(name), tone: Clusters.toneFor(clusters), list: [] };
    list.forEach(o => Clusters.put(c.list, o));
    /* Favorites stay at the end */
    clusters.splice(clusters.findIndex(x => x.fav), 0, c); saveClusters();
    return c;
  }
  async function growCluster(o, name) {
    await sky.placeOf(o.id);
    if (sky.isUncharted(o.id)) return newCluster([o], name || `With ${o.name}`);
    say(`Finding artists like ${o.name}…`);
    const alike = await sky.around(o.id, 7);
    return newCluster([o, ...alike.map(x => ({ id: x.id, name: x.name, album: x.album || '' }))], name || `Around ${o.name}`);
  }
  /* A song or an album from somewhere else goes into a cluster you choose. o = an artist with songs */
  let intoFrom = null;
  function shutInto() { if ($('#clusterInto').hidden) return; $('#clusterInto').hidden = true; if (intoFrom && intoFrom.isConnected) intoFrom.focus({ preventScroll: true }); askNext(); }
  function chooseInto(o, title) {
    intoFrom = document.activeElement;
    const row = (text, note, run) => { const b = make('button', { type: 'button' }, make('span', { textContent: text }), ...(note ? [make('i', { textContent: note })] : [])); b.addEventListener('click', () => { shutInto(); attempt(run()); }); return make('li', {}, b); };
    $('#clusterIntoTitle').textContent = `Add ${title} to`;
    $('#clusterIntoList').replaceChildren(...clusters.map(c => row(c.name, Clusters.count(c.list), () => alter(c, [o], []))), row('New cluster', '', async () => { const c = await newCluster([o], 'My cluster'); say(`${title} is in a new cluster, “${c.name}”.`); }), row('Cancel', '', async () => {}));
    $('#clusterInto').hidden = false; $('#clusterIntoList button').focus({ preventScroll: true });
  }
  /* Its artists join your map, linked by likeness, and the next song is always picked among them */
  async function gather(list, hold) {
    const w = Clusters.web(list, await soundsOf(list)), all = [];
    for (const o of w) { const a = await invite(o.id, o.name, o.album); all.push(a); hold(a, o); }
    w.forEach((o, i) => { if (i) { const a = all[i], b = all[o.up], like = likeness(o.d); if (!links.get(a).has(b)) { links.get(a).set(b, like); links.get(b).set(a, like); cloud.tie([[a.name, b.name, like]]); } } });
    all.forEach(a => join(a, all));
    return all;
  }
  /* still: throws when an agent asked and you did something else meanwhile */
  async function playCluster(c, quietly, still = () => {}) {
    if (!Clusters.ready(c.list)) throw new Error(TOO_FEW);
    /* those who come in stay on the map until all are there */
    const was = pool, during = pool = [...(pool || [])];
    const tracks1 = new Map(), members = new Map(), before = quietly && poolName === c.name ? poolRound : null, after = plan[0];
    let all;
    try { all = await gather(c.list, (a, o) => { during.push(a); tracks1.set(a, Clusters.playable(o)); members.set(a, o); }); still(); } catch (e) { if (pool === during) pool = was; throw e; }
    trip = []; if (!quietly) queue = queue.filter(b => !b.started); surprise = null; poolName = c.name;
    poolRound = Clusters.round(tracks1, before); poolRound.who = members;
    pool = all;
    if (quietly && all.includes(now)) { if (!poolRound.heard(now, song)) poolRound.played(now, song); return refresh(); }
    /* before anything has played, someone is ready but not playing yet */
    const first = !silent && all.includes(now) ? now : quietly && all.includes(after) ? after : all[0], fits = !tracks1.get(first) || tracks1.get(first).includes(song);
    if (first === now && !silent && fits) { poolRound.played(now, song); refresh(); } else { why.set(first, `First from “${c.name}”.`); play(first, upcoming(first, poolRound)); }
    if (listing) drawList();
    say(`Playing the cluster “${c.name}”.`);
  }
  function endCluster() { pool = null; poolName = ''; poolRound = null; }
  /* also one that plays from the queue */
  function stopCluster() { if (queue[0] && queue[0].kind === 'cluster' && queue[0].started) queue.shift(); endCluster(); refresh(); say(`Back to everyone.`); }
  function deleteCluster(c) {
    if (c.fav) throw new Error(`“${c.name}” always stays. You can take things out of it.`);
    if (pool && poolName === c.name) { endCluster(); refresh(); } clusters = clusters.filter(x => x !== c); saveClusters(); listClusters(); say(`Deleted “${c.name}”.`);
  }
  /* An agent may ask for it, but the yes is yours (X11) */
  const asks = [];
  function mayDelete(c) { if (!asks.includes(c)) asks.push(c); askNext(); }
  /* It waits until nothing else is open, and its buttons work after a moment, so that it can't come under your finger */
  function askNext() {
    if (!asks.length || !$('#clusterInto').hidden || document.querySelector('dialog[open]')) return;
    const c = asks.shift(); if (!clusters.includes(c)) return askNext();
    intoFrom = document.activeElement;
    const b = (text, run) => { const el = make('button', { type: 'button', disabled: true }, make('span', { textContent: text })); el.addEventListener('click', () => { shutInto(); run(); }); return make('li', {}, el); };
    $('#clusterIntoTitle').textContent = `An agent wants to delete “${c.name}”`;
    $('#clusterIntoList').replaceChildren(b('Keep it', () => say(`“${c.name}” stays.`)), b('Delete it', () => { if (clusters.includes(c)) attempt(Promise.resolve().then(() => deleteCluster(c))); }));
    $('#clusterInto').hidden = false; const both = [...$('#clusterIntoList').querySelectorAll('button')];
    setTimeout(() => { both.forEach(el => { el.disabled = false; }); if (both[0].isConnected && !document.activeElement.matches('input, textarea')) both[0].focus({ preventScroll: true }); }, 700);
  }
  document.querySelectorAll('dialog').forEach(d => d.addEventListener('close', () => askNext()));
  function rename(c, name) {
    const was = c.name; c.name = freshName(name, c);
    if (poolName === was) poolName = c.name; queue.forEach(b => { if (b.kind === 'cluster' && b.title === was) b.title = c.name; });
    saveClusters(); refresh(); if (shown) drawOpen(); else if (listing) drawList();
  }
  /* still: only when an agent asks */
  async function clusterDo({ action, cluster, artists: names = [], songs = [], albums = [], around, play: go, view }, still) {
    const tell1 = c => ({ cluster: c.name, artists: c.list.map(o => ({ name: o.name, songs: o.songs || (o.albums ? [] : 'any'), ...(o.albums ? { albums: o.albums.map(d => d.title) } : {}) })), playing: playsNow(c) });
    names = [...names, ...songs.map(s => ({ ...s, kind: 'song' })), ...albums.map(s => ({ ...s, kind: 'album' }))];
    if (view) only = view === 'alone';
    if (action === 'make') {
      if (!around && !names.length) around = now.name;
      const first = !around && names.length === 1 ? await meant(names[0]) : null;
      if (first && !Clusters.chosen(first)) { around = first.name; names = []; }
      const c = around && !names.length ? await growCluster(card1(await anyone(around)), cluster) : await (async () => { const l = await Promise.all([...(around ? [around] : []), ...names].map(meant)), o = l[0], a = (o.albums || [])[0]; return newCluster(l, cluster || `${(o.songs || [])[0] || (a && a.title) || o.name}${l.length > 1 ? ' and others' : ''}`); })();
      await showCluster(c);
      say(`“${c.name}”: ${Clusters.count(c.list)}.`);
      if (go) await playCluster(c, false, still);
      return tell1(c);
    }
    if (action === 'stop') { stopCluster(); return state(); }
    const ownOnes = clusters.filter(k => !k.fav), c = cluster ? findCluster(cluster) : shown || clusters.find(k => pool && k.name === poolName) || (ownOnes.length === 1 ? ownOnes[0] : null);
    if (!c) throw new Error(cluster ? `No cluster called “${cluster}”.` : ownOnes.length ? `Which cluster? There’s ${inWords(clusters.map(k => k.name))}.` : 'There are no clusters yet.');
    if (action === 'delete') { if (c.fav || !still) deleteCluster(c); else { mayDelete(c); return { asked: `The listener has to say yes in the app before “${c.name}” is deleted.` }; } return { deleted: c.name }; }
    if (action === 'show') { await showCluster(c); say(`${c.name}: ${Clusters.count(c.list)}.`); }
    if (action === 'play') { if (still) still(); await showCluster(c); await playCluster(c, false, still); }
    if (action === 'add' || action === 'remove') { await freshen(c); const list = await Promise.all(names.map(n => (action === 'remove' && inIt(c, n)) || meant(n))); await alter(c, action === 'add' ? list : [], action === 'remove' ? list : []); }
    return tell1(c);
  }

  /* ---------- Albums: moons around whoever is picked, and a strip with their songs ---------- */

  /* The albums of the best-known artists, a thousand artists a file, best known first. One line an artist: kind, year, title */
  const KIND = { A: 'album', E: 'EP', S: 'single', L: 'live', C: 'compilation', O: 'release' }, shelves = new Map();
  window.skyAlbums = (i, text) => shelves.get(i).got(text.split('\n'));
  function shelf(i) {
    if (!shelves.has(i)) {
      const s = {}; shelves.set(i, s); s.lines = new Promise(ok => { s.got = ok; });
      const load = () => { const el = make('script', { src: `${CORE.mapAt}a${i}.js`, onload: () => el.remove(), onerror: () => { el.remove(); setTimeout(load, 4000); } }); document.head.append(el); };
      load();
    }
    return shelves.get(i).lines;
  }
  const listsOf = new Map();
  /* who = { id, name }. Always the same list for the same artist */
  /* Which albums have a real cover: { rank: [23, '0135'] } means row 23 of the sheets, ten rows to a sheet, holds the 1st, 2nd, 4th and 6th of that artist's albums */
  let arts1 = null;
  const artOf = () => arts1 || (arts1 = new Promise(ok => { window.skyCovers = ok; document.head.append(make('script', { src: CORE.mapAt + 'covers.js', onerror: () => { arts1 = null; ok(null); } })); }));
  function albumsOf(who) {
    const key = who.id ?? who.name;
    if (!listsOf.has(key)) listsOf.set(key, (async () => {
      await sky.openBook();
      const b = sky.bookOf(who.id), line = b ? (await shelf(Math.floor(b.rank / 1000)))[b.rank % 1000] : '', all = b ? await artOf() : {}, arts = all?.[b?.rank] || [0, ''];
      /* couldn't be fetched: the music doesn't wait for it, and the covers come when the albums are next asked for */
      if (!all) listsOf.delete(key);
      const list = (line || '').split('\t').filter(Boolean).map((t, i) => ({ kind: t[0], year: +t.slice(1, 5), title: t.slice(5), who, ...(arts[1].includes(i) ? { art: { src: `${CORE.mapAt}c/${Math.floor(arts[0] / 10)}.webp`, x: arts[1].indexOf(i), y: arts[0] % 10 } } : {}) }));
      return list;
    })());
    return listsOf.get(key);
  }
  /* The songs on an album, once it was opened. A single is one song */
  const songsOf = o => (o.kind === 'S' ? [{ name: o.title, full: o.title }] : o.songs || []);
  const NO_MB = () => 'MusicBrainz, which knows the songs, doesn’t answer right now. Try again in a minute.';
  const NO_SONGS = { nobody: o => `I don’t know which songs are on “${o.title}”.`, offline: () => 'No internet, so I can’t look up the songs.', notNow: NO_MB, gone: () => 'Music Galaxy isn’t running, so I can’t look up the songs.' };
  async function openSongs(o) {
    if (o.kind === 'S' || o.songs) return;
    o.missing = '';
    if (!o.asking) o.asking = CORE.album({ artist: o.who.name, title: o.title, year: o.year || null }).finally(() => { o.asking = null; });
    try { const { mbid, songs } = await o.asking; o.songs = songs.map(s => ({ name: s.title, full: s.title, seconds: s.seconds })); if (!o.art && mbid) showCover(o, mbid); }
    catch (e) { const what = (NO_SONGS[e.word] || (() => `I can’t look up the songs on “${o.title}” right now.`))(o); o.missing = what; throw new Error(what); }
    finally { if (disc && disc.open === o) { const held = $('#albumList').contains(document.activeElement); drawAlbums(); if (held) $('#albumBack').focus({ preventScroll: true }); } }
  }
  /* How a cover is drawn on an element: a picture of its own, or its place on a sheet */
  const artOn = art => (art.whole ? `url("${art.src}") center / cover` : `url(${art.src}) ${art.x / 9 * 100}% ${art.y / 9 * 100}% / 1000% 1000%`);
  function showCover(o, id) {
    const im = new Image(); im.onload = () => { o.art = { src: im.src, whole: true }; sky.redraw(); if (disc) drawInfo(); }; im.src = `${CORE.mapAt}cover/${id}`;
  }
  /* The covers that didn't come with the map, for the albums around an artist */
  async function findCovers(list) {
    const bare = list.slice(0, 10).filter(o => !o.art && !o.bare); if (!bare.length) return;
    try {
      const ids = await CORE.albums(bare.map(o => ({ artist: o.who.name, title: o.title, year: o.year || null })));
      bare.forEach((o, i) => { if (ids[i]) showCover(o, ids[i]); else o.bare = true; });
    } catch (e) { /* the drawn ones stay, and it is tried again next time */ }
  }
  /* a finger can't point, so its tap on a song also opens the card. Some browsers don't say what pressed: then it goes by the device */
  const hovers = matchMedia('(hover: hover)');
  let disc = null, eyed = null, peeking = 0;
  /* The card about one song, or a whole album: whatever you point at, or else what you chose */
  const subject = () => eyed || (disc && disc.open ? { o: disc.open, i: disc.song } : null);
  function drawInfo() {
    drawGet(); const s = disc && subject(), box = $('#songInfo'); moons.look = s && { o: s.o, song: s.i === null ? '' : songsOf(s.o)[s.i].name }; box.hidden = !s; if (!s) return;
    const { o, i } = s, songs = songsOf(o), one = i !== null || o.kind === 'S', n = i || 0, kindly = `${o.year ? o.year + ', ' : ''}${KIND[o.kind].toLowerCase()}`, style = sky.styleNameOf(disc.who.id), art = $('#infoArt');
    /* a press on the song itself plays it, so its card has no Play. A whole album has nothing else to press */
    $('#albumPlay').hidden = i !== null;
    $('#infoTitle').textContent = one ? songs[n].full : o.title;
    $('#infoBy').textContent = one && o.kind !== 'S' ? `${o.who.name}, on “${o.title}”${o.year ? `, ${o.year}` : ''}` : `${o.who.name}, ${kindly}`;
    const all = one ? [songs[n]] : songs, time = all.length && all.every(x => x.seconds) ? clock(all.reduce((t, x) => t + x.seconds, 0)) : '';
    $('#infoMore').textContent = [!one && songs.length && songsLeft(songs.length), time, one && o.kind !== 'S' && `song ${n + 1} of ${songs.length}`, style && lower(style)].filter(Boolean).join(', ').replace(/^./, c => c.toUpperCase());
    art.style.background = o.art ? artOn(o.art) : `url(${moons.sleeve(o, disc.who.id)}) center / cover`;
    /* above the song it is about */
    const at = [...$('#albumList').children].find(li => li.about && li.about.o === o && li.about.i === i), strip = $('#albums').getBoundingClientRect(), r = at && eyed ? at.getBoundingClientRect() : null;
    box.style.setProperty('--x', (r ? clamp(r.left + r.width / 2 - strip.left - box.offsetWidth / 2, 0, Math.max(0, strip.width - box.offsetWidth)) : 0) + 'px');
  }
  const lookAt = (about, wait) => { clearTimeout(peeking); peeking = setTimeout(() => { if (eyed === about) return; eyed = about; drawInfo(); }, wait); };
  const sameAlbum = (list, title) => { const t = plain(title), all = list.map(o => ({ o, n: plain(o.title) })); return (all.find(x => x.n === t) || all.find(x => t.length > 2 && x.n.startsWith(t)) || all.find(x => t.length > 4 && x.n.includes(t)) || {}).o; };
  async function openAlbums(who, album) {
    if (steps) clearRoute();
    if (inClusters()) shutCluster();
    effects(false); cloud.go(true);
    const fresh = !disc, d = disc = { who: { id: who.id, name: who.name }, list: null, open: null, song: null };
    drawAlbums();
    if (fresh || !sky.chosen || sky.chosen.id !== who.id) sky.meet(who.id);
    const list = await albumsOf(d.who);
    if (disc !== d) return list;
    d.list = list;
    if (album) { d.open = typeof album === 'string' ? sameAlbum(list, album) : album; if (!d.open) { drawAlbums(); throw new Error(`I can’t find an album called “${album}” by ${who.name}.`); } }
    drawAlbums();
    if (d.open) { await openSongs(d.open); if (disc !== d) return list; }
    say(d.open ? `“${d.open.title}” by ${who.name}${d.open.year ? `, ${d.open.year}` : ''}.` : list.length ? `${who.name}: ${list.length} ${list.length > 1 ? 'albums' : 'album'}.` : `I don’t know any albums by ${who.name}.`);
    return list;
  }
  function shutAlbums() { disc = eyed = null; clearTimeout(peeking); $('#songInfo').hidden = true; $('#albums').hidden = true; $('#cloud').classList.remove('discs'); moons.open = moons.look = null; shelve(); }
  function drawAlbums() {
    const d = disc, o = d.open, songs = o && songsOf(o);
    shutGenres(); $('#albums').hidden = false;
    moons.open = o;
    $('#albumTitle').replaceChildren(make('b', { textContent: o ? (d.song === null ? o.title : songs[d.song].name) : d.who.name }), make('i', { textContent: o ? (d.song === null ? [o.year || '', KIND[o.kind]].filter(Boolean).join(', ') : `from ${o.title}`) : 'Albums' }));
    $('#albumBack').hidden = !o; clearTimeout(peeking); eyed = null;
    $('#albums').classList.toggle('open', !!o); $('#cloud').classList.add('discs');
    const chip = (text, note, run, label) => { const b = make('button', { type: 'button' }, make('b', { textContent: text }), ...(note ? [make('i', { textContent: note })] : [])); b.setAttribute('aria-label', label); b.addEventListener('click', run); return make('li', {}, b); };
    $('#albumList').replaceChildren(...(o && !songs.length ? [make('li', { className: 'none', textContent: o.missing || 'Looking up the songs…' })] : o ? songs.map((s, i) => { const li = chip(s.name, '', e => { if (e.pointerType ? e.pointerType !== 'mouse' : !hovers.matches) { d.song = i; drawAlbums(); $('#albumList').children[i].firstChild.focus({ preventScroll: true }); } attempt(albumDo('play', { o, i })); }, `${s.name}. Play`); if (d.song === i) li.firstChild.setAttribute('aria-current', true); return li; })
      : d.list ? (d.list.length ? d.list.map(x => chip(x.title, x.year ? String(x.year) : '', () => { d.open = x; d.song = null; drawAlbums(); attempt(openSongs(x)); $('#albumPlay').focus({ preventScroll: true }); }, `${x.title}${x.year ? ', ' + x.year : ''}. Open`)) : [make('li', { className: 'none', textContent: 'No albums known for this artist.' })])
      : [make('li', { className: 'none', textContent: 'Looking up their albums…' })]));
    if (o || d.list) [...$('#albumList').children].forEach((li, i) => { if (li.className !== 'none') li.about = o ? { o, i } : { o: d.list[i], i: null }; });
    drawInfo(); shelve(); fade($('#albumList'));
  }
  /* What the buttons in the strip act on: the song the card is about, or else the whole album */
  async function albumDo(how, about = subject()) {
    const { who } = disc, { o, i } = about, s = i === null ? null : songsOf(o)[i], known = o.who.id === undefined ? null : sky.book.find(x => x.id === who.id);
    /* first, as whoever joins the map may leave again before anything of theirs is queued */
    if (!s) await openSongs(o);
    const a = own(who.name) || await invite(who.id, who.name, known ? known.album : '');
    const b = s ? songBlock(a, s.full, o.title, seek(a, o.title, s)) : albumBlock(a, o);
    if (how === 'get') await store1(b); else if (how === 'play') await playNow(b); else enqueue(b, how === 'next');
  }
  /* For agents and typed requests */
  async function queueDo({ action, artist, album, song: title, cluster, position, to }, still = () => {}) {
    if (action === 'show') { largeOpen(true); return state(); }
    if (action === 'clear') { queue = []; lateBlocks = []; refresh(); say('Your queue is empty.'); return state(); }
    if (action === 'remove' || action === 'move') {
      const b = position ? queue[position - 1] : queue.find(x => [album, title, cluster].some(n => n && plain(n) === plain(x.title)) || (!album && !title && artist && x.a && plain(x.a.name) === plain(artist)));
      if (!b) throw new Error('That isn’t in your queue.');
      if (action === 'move') { move(b, (to || 1) - 1); say(`Moved “${b.title}”.`); } else { unqueue(b); refresh(); say(`Took “${b.title}” out of your queue.`); }
      return state();
    }
    let b;
    if (cluster) { const c = findCluster(cluster); if (!c) throw new Error(`No cluster called “${cluster}”.`); b = clusterBlock(c); } else b = await blockFor({ artist, album, title }, 'queue');
    if (action === 'play') { still(); await playNow(b); } else { enqueue(b, action === 'play_next'); if (b.kind === 'song' && !title) say(action === 'play_next' ? `${b.a.name} is up next.` : `Added ${b.a.name} to your queue.`); }
    return state();
  }
  /* The song or the album somebody means, as a block for the queue */
  async function blockFor({ artist, album, title }, doing) {
    await sky.openBook();
    if (!artist && title) { const a = artists.find(x => !x.guest && x.songs.some(t => plain(t) === plain(title))); if (a) artist = a.name; else throw new Error(`I don’t know the song “${title}”. Say who it’s by.`); }
    if (!artist && album) artist = whoMade(album);
    if (!artist) throw new Error(album ? `I don’t know who made “${album}”. Say who it’s by.` : doing === 'queue' ? 'Say what to queue: a song, an album, an artist or a cluster.' : 'Say what to download: a song or an album.');
    const o = await anyone(artist), who = o.found || { id: idOf(o.mine), name: o.mine.name, album: o.mine.album };
    let x = null;
    if (album) { x = sameAlbum(await albumsOf(who), album); if (!x) throw new Error(`I can’t find an album called “${album}” by ${who.name}.`); if (!title) await openSongs(x); }
    const a = o.mine || await invite(who.id, who.name, who.album), t = title && a.songs.find(n => plain(n) === plain(title));
    return title ? songBlock(a, t || title, t || !x ? undefined : x.title) : x ? albumBlock(a, x) : songBlock(a);
  }

  /* ---------- Downloads: songs that stay on this computer (X10) ---------- */

  let cellar = { songs: [], bytes: 0 }, cellarOf = new Map(), looking = 0;
  const soughtOf = (a, title, want) => { const t = a.found && a.found.get(title); return want || { artist: a.name, title, album: (t && t.album) || '', seconds: (t && t.seconds) || null }; };
  /* plain() leaves nothing of a title in another alphabet */
  const letters = t => sky.flat(t) || t.toLowerCase().trim(), songKey = s => [s.artist, s.title, s.album].map(letters).join('|'), stored = s => cellarOf.get(songKey(s)), isHere = s => (stored(s) || {}).state === 'here';
  const plainSong = ({ artist, title, album, seconds }) => ({ artist, title, album, seconds }), megabytes = n => `${many(Math.round(n / 1e6))} MB`, busy = s => s.state === 'waiting' || s.state === 'coming';
  /* list = all of them again. While something is on its way, it is asked for every second */
  function gotDownloads(list) {
    cellar = list; cellarOf = new Map(list.songs.map(s => [songKey(s), s])); clearTimeout(looking);
    if (list.songs.some(busy)) looking = setTimeout(lookAgain, 1000);
    $('#downloadsOpen').hidden = !list.songs.length;
    if (!list.songs.length && !$('#downloads').hidden) showDownloads(false);
    drawDownloads(); drawGet();
  }
  const lookAgain = () => CORE.downloads().then(gotDownloads, () => { looking = setTimeout(lookAgain, 5000); });
  /* What the button says about these songs */
  function getWord(songs) {
    const all = songs.map(stored).filter(Boolean), ready = all.filter(s => s.state === 'here').length;
    return songs.length && ready === songs.length ? 'Downloaded' : all.some(busy) ? (songs.length > 1 ? `${ready} of ${songs.length}` : 'Downloading') : 'Download';
  }
  function drawGet() {
    const s = disc && subject();
    if (s) { const songs = songsOf(s.o); $('#albumGet').textContent = getWord((s.i === null ? songs : [songs[s.i]]).map(x => seek(s.o.who, s.o.title, x))); }
    $('#bigGet').textContent = silent ? 'Download' : getWord([soughtOf(now, song, wanted1)]);
  }
  /* The list, with the songs of one album together */
  function drawDownloads() {
    if ($('#downloads').hidden) return;
    const groups = new Map(); cellar.songs.forEach(s => { const k = s.album ? letters(s.artist) + '|' + letters(s.album) : songKey(s); groups.set(k, [...(groups.get(k) || []), s]); });
    $('#downloadsTitle i').textContent = `${songsLeft(cellar.songs.filter(s => s.state === 'here').length)}, ${megabytes(cellar.bytes)}`;
    const why = s => ({ unavailable: 'not offered here', ageRestricted: 'needs proof of age', nobody: 'not found', notSaved: 'no room' }[s.sorry] || 'didn’t work');
    const list = $('#downloadList'), focus = [...list.querySelectorAll('button')].indexOf(document.activeElement);
    list.replaceChildren(...[...groups.values()].map(l => {
      const one = l.length === 1, name = one ? l[0].title : l[0].album, ready = l.filter(s => s.state === 'here').length, bad = l.filter(s => s.state === 'failed'), coming1 = l.find(s => s.state === 'coming');
      const note = ready === l.length ? l[0].artist : one ? (bad.length ? why(bad[0]) : coming1 ? `${Math.round(coming1.part * 100)}%` : 'waiting') : `${ready} of ${l.length}${bad.length ? `, ${bad.length} ${why(bad[0])}` : ''}`, again1 = bad.length > 0 && !l.some(busy);
      const b = make('button', { type: 'button' }, make('b', { textContent: name }), make('i', { textContent: note })); b.setAttribute('aria-label', `${name}, by ${l[0].artist}, ${note}. ${again1 ? 'Try again' : 'Play'}`);
      b.addEventListener('click', () => attempt(again1 ? CORE.download(bad.map(s => ({ sought: plainSong(s), track: null }))).then(gotDownloads) : playStored(l)));
      return make('li', {}, b, iconButton(`Remove the download of ${name}`, 'M1 1l10 10M11 1 1 11', 'out', () => attempt(unstore(l, name))));
    }));
    fade(list);
    if (focus >= 0) { const l = list.querySelectorAll('button'); (l[Math.min(focus, l.length - 1)] || $('#downloadsClose')).focus({ preventScroll: true }); }
  }
  async function playStored(l) {
    const a = await again({ name: l[0].artist, album: '', place: null }), wants = l.map(plainSong), b = songBlock(a, l[0].title, l[0].album, wants[0]);
    if (l.length === 1) return playNow(b);
    const o = (await albumsOf({ id: idOf(a), name: a.name }).catch(() => [])).find(o => o.title === l[0].album) || {};
    return playNow({ ...b, kind: 'album', title: l[0].album, year: o.year || null, art: o.art, songs: wants.map(s => s.title), wants });
  }
  async function unstore(l, name) {
    try { gotDownloads(await CORE.removeDownloads(l.map(plainSong))); } catch (e) { throw new Error('That can’t be removed right now.'); }
    say(`“${name}” is no longer on this computer.`);
  }
  /* b = a song or an album, as a block for the queue */
  async function store1(b) {
    if (b.wants.includes(null)) { try { await learn(b.a); } catch (e) { throw new Error(`I can’t look up the songs of ${b.a.name} right now.`); } }
    const list = b.songs.map((t, i) => { const title = STAND_IN.test(t) ? upcoming(b.a) : t; return { sought: soughtOf(b.a, title, b.wants[i]), track: (!b.wants[i] && b.a.found.get(title)) || null }; }), name = b.kind === 'album' ? b.title : list[0].sought.title;
    if (list.every(w => isHere(w.sought))) return say(`“${name}” is already on this computer.`);
    try { gotDownloads(await CORE.download(list)); } catch (e) { throw new Error('Downloads can’t be saved on this computer right now.'); }
    say(`Downloading “${name}”.`);
  }
  const hideDownloads = () => { $('#downloads').hidden = true; $('#downloadsOpen').setAttribute('aria-expanded', false); };
  function showDownloads(yes) {
    /* effects() closes whatever else is open down there */
    if (yes) effects(true); effects(false);
    if (yes) { $('#downloads').hidden = false; $('#downloadsOpen').setAttribute('aria-expanded', true); drawDownloads(); shelve(); }
  }
  async function downloadDo({ action = 'get', artist, album, song: title }) {
    if (action === 'show') { if (!cellar.songs.length) throw new Error('Nothing is downloaded yet.'); showDownloads(true); }
    else if (action === 'remove') {
      const l = cellar.songs.filter(s => [[artist, s.artist], [album, s.album], [title, s.title]].every(([said, is]) => !said || letters(said) === letters(is)));
      if (!(artist || album || title) || !l.length) throw new Error('That isn’t among your downloads.');
      await unstore(l, title || album || artist);
    } else if (artist || album || title) await store1(await blockFor({ artist, album, title }, 'download'));
    else { if (silent) throw new Error('Nothing is playing yet.'); await store1({ a: now, kind: 'song', songs: [song], wants: [wanted1] }); }
    return { downloads: cellar.songs.map(({ artist, album, title, state }) => ({ artist, album, title, state })), megabytes: Math.round(cellar.bytes / 1e6) };
  }
  /* Whose album this is, going by the open strip, the sample artists and everyone's best-known album */
  function whoMade(album) {
    const t = plain(album), here = disc && disc.list && disc.list.find(o => plain(o.title) === t), mine = artists.find(a => !a.guest && (a.albums || []).some(n => plain(n) === t && t !== 'single')), known = !here && !mine && sky.book && sky.book.find(o => o.album && plain(o.album) === t);
    return here ? here.who.name : mine ? mine.name : known ? known.name : null;
  }

  /* ---------- Routes, wormholes and the other effects ---------- */

  let steps = null;
  const inBook = o => (o.found ? o.found : (id => id !== undefined && sky.book.find(b => b.id === id))((SKY_DATA.mine[o.mine.name] || [])[3] ?? o.mine.id));
  async function showRoute({ from, to, play: go }, still = () => {}) {
    await sky.openBook();
    const [a, b] = [from ? await anyone(from) : { mine: now }, await anyone(to)].map(o => ({ name: (o.found || o.mine).name, at: inBook(o) }));
    if (a.at && a.at === b.at) throw new Error('That is the same artist twice.');
    say(`Looking for a way from ${a.name} to ${b.name}…`);
    const got = a.at && b.at ? await threads.route(a.at, b.at) : null;
    if (!got) { say(`I can’t find a way from ${a.name} to ${b.name} through people who worked together.`); return { found: false }; }
    if (inClusters()) shutCluster();
    shutAlbums(); cloud.go(true); effects(false); if (threads.islands) { $('#alike').value = 0; await loosen(); }
    steps = got; drawRoute();
    await threads.light(got, { top: $('#cloud').offsetWidth < 700 ? 175 : 60, bottom: $('#route').offsetHeight + 50 });
    const n = got.length - 2;
    say(n ? `${a.name} to ${b.name}: ${n} ${n > 1 ? 'artists' : 'artist'} in between.` : `${a.name} and ${b.name}: ${got[1].why}.`);
    if (go) { still(); await playRoute(still); }
    return { found: true, route: got.map((o, i) => (i ? { artist: o.name, link_to_the_one_before: o.why } : { artist: o.name })), playing: !!go };
  }
  function fade(l) { const more = l.scrollWidth - l.clientWidth; l.classList.toggle('before', l.scrollLeft > 2); l.classList.toggle('after', l.scrollLeft < more - 2); }
  const calm1 = matchMedia('(prefers-reduced-motion: reduce)');
  function clearRoute() { steps = null; threads.light(null); drawRoute(); }
  function drawRoute() {
    if (steps) shutGenres(); $('#route').hidden = !steps; cloud.routing = !!steps;
    if (steps) {
      const n = steps.length - 2;
      $('#routeTitle').replaceChildren(make('b', { textContent: `${steps[0].name} to ${steps[n + 1].name}` }), make('i', { textContent: n > 1 ? `${n} artists in between` : n ? '1 artist in between' : 'They worked together' }));
      $('#steps').replaceChildren(...steps.map((o, i) => {
        const b = make('button', { type: 'button' }, make('b', { textContent: o.name })), li = make('li', {}, ...(i ? [make('i', { textContent: o.why })] : []), b);
        b.addEventListener('click', () => toStep(o, i));
        return li;
      }));
      $('#steps').scrollLeft = 0;
    }
    markStep(); shelve(); fade($('#steps'));
  }
  /* Which artist on the route is playing */
  function markStep() {
    if (shown) return drawOpen();
    if (!steps) return;
    const i = steps.findIndex(o => o.id === ((SKY_DATA.mine[now.name] || [])[3] ?? now.id));
    [...$('#steps').children].forEach((li, k) => { li.lastChild.toggleAttribute('aria-current', k === i); if (k === i) { const l = $('#steps'); l.scrollTo({ left: li.lastChild.offsetLeft - l.offsetLeft - 60, behavior: calm1.matches ? 'auto' : 'smooth' }); } });
    $('#playRoute').hidden = trip.length > 0;
    threads.playing = i;
  }
  function toStep(o, i) { say(i ? `${steps[i - 1].name} and ${o.name}: ${o.why}.` : `The route starts at ${o.name}.`); sky.meet(o.id); }
  async function playRoute(still = () => {}) {
    const mine = steps, all = [];
    if (!mine) return;
    for (const o of mine) { const a = await invite(o.id, o.name, o.album); if (steps !== mine) return; try { still(); } catch (e) { trip = []; refresh(); throw e; } all.push(a); trip = all.slice(); }
    all.forEach((a, i) => { why.set(a, i ? `${all[i - 1].name} and ${a.name}: ${mine[i].why}.` : `First stop on the way to ${all[all.length - 1].name}.`); });
    all.forEach((a, i) => { if (i) { const like = Math.max(LOOSE, links.get(a).get(all[i - 1]) || 0); links.get(a).set(all[i - 1], like); links.get(all[i - 1]).set(a, like); } });
    /* already playing the first one? Then go on to the second when this song ends */
    if (all[0] === now && !silent) { surprise = null; trip = all.slice(1); refresh(); say(`On the way to ${all[all.length - 1].name}. ${trip[0].name} next.`); } else play(all[0]);
  }
  async function goThrough({ artist } = {}) {
    let id;
    if (artist) { await sky.openBook(); const o = await anyone(artist), at = inBook(o); id = at ? at.id : -1; }
    if (steps) clearRoute();
    if (inClusters()) shutCluster();
    if (threads.islands) { $('#alike').value = 0; await loosen(); }
    cloud.go(true); tunnels(true);
    const r = await threads.jump(id);
    if (r === null) say(`No wormhole starts at ${artist}. Try another artist.`);
    return { arrived: !!r, message: $('#says').textContent };
  }
  /* a switch that is still as you left it after a restart */
  const choose = (name, yes) => { if ((CORE.kept.choices[name] ?? null) !== yes) save({ choices: { ...CORE.kept.choices, [name]: yes } }); };
  const bend = yes => { sky.gravity = yes; $('#gravity').setAttribute('aria-pressed', yes); choose('gravity', yes); };
  const unchart = yes => { sky.uncharted = yes; $('#uncharted').setAttribute('aria-pressed', yes); if (CORE.kept.unchartedHidden === yes) save({ unchartedHidden: !yes }); };
  const tunnels = yes => { threads.wormholes = yes; $('#tunnels').setAttribute('aria-pressed', yes); choose('wormholes', yes); };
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
    if (yes) { shutCluster(); shutAlbums(); shutGenres(); cloud.go(true); }
    hideDownloads(); shelve();
  }
  /* The player and the names keep clear of the strip at the bottom */
  const shelve = () => {
    const info = $('#songInfo'), above = disc && disc.open && getComputedStyle(info).position === 'absolute' ? info.offsetHeight + 8 : 0, was = sky.lift;
    const f = cloud.foot = Math.max(...['#route', '#effects', '#albums', '#genres', '#downloads'].map(q => $(q).offsetHeight + (q === '#albums' ? above : 0))); $('#cloud').style.setProperty('--foot', f ? f + 8 + 'px' : '0px'); const small = $('#cloud').offsetWidth < 600; sky.lift = small ? (f + $('#pop').offsetHeight) / 2 : f ? (f + (cloud.docked ? 0 : 40)) / 2 : 0;
    /* the card about an album takes room: move the artist and their albums up out of its way */
    if (disc && disc.list && Math.abs(sky.lift - was) > 12 && sky.chosen && sky.chosen.id === disc.who.id) sky.meet(disc.who.id);
  };

  /* The finer genres inside a genre or style, with the biggest first. A genre's own catch-all style counts as the genre */
  const isStyle = p => SKY_DATA.styles.includes(p), isGenre = p => SKY_DATA.genres.includes(p);
  const inside = p => (isGenre(p) ? SKY_DATA.styles.flatMap((s, i) => (SKY_DATA.genres[s.g] !== p ? [] : s.at ? [s] : sky.subsOf[i])) : isStyle(p) ? sky.subsOf[SKY_DATA.styles.indexOf(p)] : []).slice().sort((a, b) => b.count - a.count);
  const wider = p => (p.sub ? (SKY_DATA.styles[p.s].at ? SKY_DATA.styles[p.s] : SKY_DATA.genres[p.g]) : isStyle(p) ? SKY_DATA.genres[p.g] : null);
  let level = null;
  function showGenres(p) {
    const at = inside(p).length ? p : wider(p); if (!at) return shutGenres();
    level = at;
    const up = wider(at);
    if (disc) shutAlbums(); $('#effects').hidden = true; $('#effectsOpen').setAttribute('aria-expanded', false); hideDownloads();
    if (!$('#clusters').hidden) shutCluster();
    $('#genres').hidden = false; $('#genreBack').hidden = !up; if (up) $('#genreBack').setAttribute('aria-label', `Back to ${up.name}`);
    $('#genreTitle').children[0].textContent = at.name; $('#genreTitle').children[1].textContent = `${inside(at).length} ${isGenre(at) ? 'styles' : 'sub-genres'}`;
    $('#genreList').replaceChildren(...inside(at).map(o => { const b = make('button', { type: 'button' }, make('b', { textContent: o.name }), make('i', { textContent: many(o.count) })); b.setAttribute('aria-label', `${o.name}, ${many(o.count)} artists`); b.toggleAttribute('aria-current', o === p); b.addEventListener('click', () => visit(o)); return make('li', {}, b); }));
    $('#genreList').scrollLeft = 0; const lit = $('#genreList [aria-current]'); if (lit) $('#genreList').scrollLeft = lit.parentNode.offsetLeft - $('#genreList').offsetLeft - 40;
    shelve();
  }
  function shutGenres() { if (!level) return; level = null; $('#genres').hidden = true; shelve(); }
  const HIDDEN_NOW = 'Uncharted artists are hidden. Search still finds them.', SHOWN_AGAIN = 'Uncharted artists are back, faint until you get close.';
  const hereIs = p => (p.lang ? `Here’s ${p.name}: ${many(p.count)} artists with no known genre.` : p.lost ? `Here’s uncharted space: ${many(p.count)} artists with no known genre.` : `Here’s ${lower(p.name)}: ${many(p.count)} artists.`);
  function visit(p) { if (steps) clearRoute(); if (inClusters()) shutCluster(); if ((p.lost || p.lang) && !sky.uncharted) unchart(true); cloud.go(true); showGenres(p); sky.go(p); say(hereIs(p)); }
  function steer(list) {
    if (list.length === 1) return nudge(list[0].a, list[0].no ? -0.9 : 0.9);
    list.forEach(({ a, no }) => { a.want = clamp(a.want + (no ? -0.9 : 0.9), -1, 1); if (no && surprise === a) surprise = null; why.set(a, no ? 'You asked for less of them.' : 'You asked for more of them.'); });
    refresh();
    say(`${list.map(({ a, no }, i) => (i ? (no ? 'less ' : 'more ') : no ? 'Less ' : 'More ') + a.name).join(', ')}.`);
  }

  /* ---------- Plain requests, understood right here ---------- */

  /* Finds what to do, and whether every word was understood. Returns { run, sure } or nothing. */
  const sayPlaying = () => say(silent ? 'Nothing is playing yet.' : STAND_IN.test(song) ? `This is ${now.name}.` : `This is “${song}” by ${now.name}.`);
  function understand(text) {
    const words = plain(text.replace(/n['’]t\b/g, 'nt')).split(' '), has = (...list) => list.some(x => ` ${words.join(' ')} `.includes(` ${x} `)), any = list => list.some(x => words.includes(x));
    /* "less" and "more" count for every name after them, until the other one is said: "less Poppy and Cannons, more Spiritbox" */
    const against = i => { for (let k = i - 1; k >= 0; k--) { if (LESS.includes(words[k])) return true; if (MORE.includes(words[k]) && !LESS.includes(words[k - 1])) return false; } return false; };
    const got = (run, ...spans) => ({ run, sure: words.every((x, i) => KNOWN.has(x) || spans.some(s => i >= s.i && i < s.i + s.n)) });
    const song = artists.filter(a => !a.guest).flatMap(a => a.songs.filter(t => !STAND_IN.test(t)).map(t => ({ a, t, at: spot(words, t) }))).filter(o => o.at).sort((x, y) => y.at.n - x.at.n || x.at.d - y.at.d)[0];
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
    let told;
    const wayText = text.trim().replace(/[.!?]+$/, ''), way = /\b(to|and|with)\b/i.test(wayText) && trail(wayText);
    if (way && !(way.guess && !/^from\b|\b(get|route|path|way|connect|link)\b/i.test(wayText))) return { sure: !way.guess, run: () => act('show_route', { ...(way.from ? { from: way.from } : {}), to: way.to, play: way.play }).catch(e => say(/^No/.test(e.message) ? e.message.replace(/ Try find_artists.*/, '') : 'That is the same artist twice.')) };
    if (/^(?:(?:no|sorry),?\s+)?(?:(?:that|this)(?:['’]s| is)\s+)?(?:the\s+|a\s+)?wrong\s+(?:song|recording|version|one)$/i.test(wayText)) return { sure: true, run: () => attempt(wrongSong()) };
    /* the queue and albums: "queue OK Computer", "add Holy Roller to the queue", "play Radiohead next", "albums by Björk" */
    {
      const s = wayText.replace(/^(please|can you|could you|i want to|let['’]s)\s+/i, ''), sorry = e => say(e.message.replace(/ Try find_artists.*/, '')), run = (tool, o) => ({ sure: true, run: () => act(tool, o).catch(sorry) });
      let m;
      if (/^(clear|empty)\s+(the\s+|my\s+)?(queue|up next)$/i.test(s)) return run('queue', { action: 'clear' });
      if (/^(show\s+|open\s+)?(me\s+)?(the\s+|my\s+)?(queue|up next)$/i.test(s)) return run('queue', { action: 'show' });
      if (/^(show\s+|open\s+)?(me\s+)?(the\s+|their\s+)?albums$/i.test(s)) return run('albums', { artist: sky.chosen && sky.chosen.name ? sky.chosen.name : now.name });
      if ((m = s.match(/^(?:show\s+|open\s+|find\s+)?(?:me\s+)?(?:(?:the\s+|all\s+)?albums\s+(?:by|of|from)\s+(.+)|(.+?)['’]s?\s+albums|(.+?)\s+albums)$/i))) { const n = m[1] || m[2] || m[3], o = own(n) || (sky.book && sky.book.exact.get(sky.flat(n))); if (o) return run('albums', { artist: o.name }); }
      const how = (m = s.match(/^(?:add|put)\s+(.+?)\s+(?:to|in|on)\s+(?:the\s+|my\s+)?(?:queue|up next)$/i) || s.match(/^queue(?:\s+up)?\s+(.+)$/i)) ? 'add' : (m = s.match(/^play\s+(.+?)\s+next$/i)) ? 'play_next' : (m = s.match(/^play\s+((?:the\s+)?album\s+.+)$/i)) ? 'play' : '';
      if (how) {
        let n = m[1].replace(/^["“']|["”']$/g, '').trim(), c = n.match(/^(?:the\s+|my\s+)?(?:cluster\s+(.+)|(.+?)\s+cluster)$/i);
        const isAlbum = /^(the\s+)?album\s+|\s+album$/i.test(n); n = n.replace(/^(the\s+)?album\s+|\s+album$/ig, '');
        const know = x => own(x) || (sky.book && sky.book.exact.get(sky.flat(x))), by = n.match(/^(.+)\s+by\s+(.+)$/i), o = { action: how };
        if (c || (!isAlbum && !know(n) && findCluster(n) && plain(findCluster(n).name) === plain(n))) return run('queue', { ...o, cluster: (c ? c[1] || c[2] : n).replace(/^["“']|["”']$/g, '') });
        if (/^(this|this (one|artist|band)|them)$/i.test(n)) return run('queue', { ...o, artist: sky.chosen && sky.chosen.name ? sky.chosen.name : now.name });
        if (by && know(by[2])) return { sure: true, run: async () => { try { const k = know(by[2]), t = by[1].replace(/^(something|a song|some)$/i, ''); if (!t) return await act('queue', { ...o, artist: k.name }); const list = await albumsOf({ id: idOf(k), name: k.name }); await act('queue', { ...o, artist: k.name, ...(isAlbum || sameAlbum(list, t) ? { album: t } : { song: t }) }); } catch (e) { sorry(e); } } };
        if (!isAlbum && know(n)) return run('queue', { ...o, artist: know(n).name });
        if (!isAlbum && artists.some(a => !a.guest && a.songs.some(t => plain(t) === plain(n)))) return run('queue', { ...o, song: n });
        if (whoMade(n)) return run('queue', { ...o, album: n });
        return { sure: false, run: () => act('queue', { ...o, album: n }).catch(sorry) };
      }
    }
    if (/^(star|favou?rite) (this|this song|it|the song)$|^add (this|this song|it) to (my |the )?favou?rites$/i.test(wayText)) return { sure: true, run: () => { if (starred()) say(`“${song}” is already in Favorites.`); else attempt(star()); } };
    if (/^(play|show|open)\s+(my\s+|the\s+)?favou?rites$/i.test(wayText)) return { sure: true, run: () => attempt(clusterDo({ action: /^play/i.test(wayText) ? 'play' : 'show', cluster: favorites().name })) };
    if (/^(unstar|unfavou?rite) (this|this song|it|the song)$|^(remove|take|drop|delete) (this|this song|it) (from|off|out of) (my |the )?favou?rites$/i.test(wayText)) return { sure: true, run: () => { if (starred()) attempt(star()); else say(`“${song}” isn’t in Favorites.`); } };
    if (/\b(clusters?|favou?rites)\b/i.test(wayText)) {
      const s = wayText.replace(/^(please|can you|could you|i want to|let['’]s)\s+/i, '').replace(/\bplay ?clusters?\b/i, m => (/^\s*play ?clusters?\s*$/i.test(wayText) || /^play cluster\b/i.test(wayText) ? m : 'cluster')), q = n => n && n.trim().replace(/^["“']|["”']$/g, ''), run = o => ({ sure: true, run: () => act('play_cluster', o).catch(e => say(e.message.replace(/ Try find_artists.*/, ''))) });
      /* "Mumford and Sons" is one artist, "Queen and Björk" two */
      const artist1 = n => own(n) || (sky.book && sky.book.exact.get(sky.flat(n)));
      /* "Flames by Future Palace" is one thing. "Maphra and Flames by Future Palace" is two */
      const bySong = n => { const by = n.match(/^(.+)\s+by\s+(.+)$/i); if (!by || !artist1(by[2])) return false; const l = by[1].split(/\s+and\s+/i); return /^["“].*["”]$/.test(by[1]) || !!knownSong(by[1]) || (!by[1].includes(',') && !l.slice(1).some((_, i) => know(l.slice(0, i + 1).join(' and ')))); };
      const know = n => artist1(n) || knownSong(n) || bySong(n);
      const pairs = l => { const out = []; for (let i = 0; i < l.length;) { let n = l.length; while (n > i + 1 && !know(l.slice(i, n).join(' and '))) n--; out.push(l.slice(i, n).join(' and ')); i = n; } return out; };
      const split = t => (know(t) ? [t] : t.split(/\s*,\s*(?:and\s+)?/i).flatMap(n => (know(n) ? [n] : pairs(n.split(/\s+and\s+/i))))).map(n => (/^(this|them|this artist|this band)$/i.test(n) ? now.name : n)).filter(Boolean);
      let m = s.match(/^(?:make|create|build|start|new)\s+(?:me\s+)?(?:a\s+|an\s+)?(?:new\s+)?cluster\b(.*)$/i);
      if (m) { const called = m[1].match(/\s(?:called|named)\s+(.+?)(?=\s+(?:around|like|near|from|with|of|for)\s|$)/i), from = m[1].replace(called ? called[0] : '', '').match(/\s(?:around|like|near|from|with|of|for)\s+(.+)$/i), list = from ? split(from[1]) : []; if (list.every(know) || !claude) return run({ action: 'make', ...(called ? { cluster: q(called[1]) } : {}), ...(list.length ? { artists: list } : {}) }); return null; }
      m = s.match(/^(add|put|save|remove|take|drop|delete)\s+(.+?)\s+(?:to|in|into|from|off|out of)\s+(?:the\s+|my\s+|this\s+)?(?:favou?rites|(.*?)\s*cluster|cluster\s+(.+))$/i);
      if (m && /\bfavou?rites$/i.test(s)) return run({ action: /add|put|save/i.test(m[1]) ? 'add' : 'remove', artists: split(m[2]), cluster: favorites().name });
      if (m) return run({ action: /add|put/i.test(m[1]) ? 'add' : 'remove', artists: split(m[2]), ...(q(m[3] || m[4]) ? { cluster: q(m[3] || m[4]) } : {}) });
      if (shown && /^(show\s+)?(me\s+)?(only|just)\s+(this\s+|the\s+)?cluster$/i.test(s)) return run({ action: 'show', view: 'alone' });
      if (shown && /^(show\s+)?(this |the )?cluster (in|on) the (galaxy|sky|map)$/i.test(s)) return run({ action: 'show', view: 'galaxy' });
      m = s.match(/^(play|show|open|go to|stop|delete)\s+(?:the\s+|my\s+|this\s+)?(?:cluster\s+(.+)|(.*?)\s*cluster)$/i);
      if (m) return run({ action: /play/i.test(m[1]) ? 'play' : /stop|delete/i.test(m[1]) ? m[1].toLowerCase() : 'show', ...(q(m[2] || m[3]) ? { cluster: q(m[2] || m[3]) } : {}) });
      if (/^(show |open )?(my |the |your )?clusters$/i.test(s)) return { sure: true, run() { listClusters(); say(clusters.length > 1 ? 'Here are your clusters.' : 'No clusters yet. Make one around any artist.'); } };
      const about1 = /\bfavou?rites\b/i.test(s) && !/\bcluster/i.test(s);
      if (about1 && !claude) return { sure: true, run: () => say('You can play Favorites, open them, and put songs in or take them out.') };
      if (about1) return null;
    }
    const off = any(['off', 'hide', 'no', 'without', 'remove', 'stop']);
    if (any(['wormhole', 'wormholes'])) {
      const who = wayText.match(/\b(?:from|of|by|for)\s+(.+)$/i);
      return { sure: true, run: () => (off ? act('set_effects', { wormholes: false }) : any(['show', 'on']) && !who ? act('set_effects', { wormholes: true }) : act('wormhole', who ? { artist: who[1] } : {}).catch(e => say(e.message.replace(/ Try find_artists.*/, '')))) };
    }
    if (any(['uncharted'])) { const back = any(['on', 'unhide']), away = off && !back; if (away || back) return { sure: true, run: () => act('set_effects', { uncharted: !away }) }; }
    if (any(['gravity'])) return { sure: true, run: () => act('set_effects', { gravity: !off }) };
    if (any(['merge', 'continent', 'islands', 'unmerge']) || has('split the clouds', 'separate the clouds')) { const n = words.map(Number).find(v => v >= 0 && v <= 100); return { sure: true, run: () => act('set_effects', { how_alike: off || has('split', 'separate', 'unmerge') ? 100 : n !== undefined && !Number.isNaN(n) ? n : any(['continent']) ? 0 : 45 }) }; }
    /* What the app can answer or look for by itself. Where Claude is there, it does that better: `prompt` */
    const asked = wayText.replace(/[?]+$/, '').replace(/^(?:(?:please|can you|could you|would you|i want(?: to)?|i['’]d like(?: to)?|let['’]s|hey|ok)[ ,]+)*/i, '').trim(), plainly = plain(asked), known2 = n => { const a = own(n), exact = sky.book && sky.book.exact.get(sky.flat(n)); return a && (goesBy(a, n) || !exact) ? a : exact; };
    if (/^(what s|what is|whats|which song is|what song is) (this|that|playing|on)( song| track| artist| band)?( playing)?( right)?( now)?$|^(who s|who is|whos|who) (this|that|playing|singing|sings|sings this|sings that|plays this|made this)( song)?( right)?( now)?$/.test(plainly)) return { sure: true, run: sayPlaying };
    if (/^(help|help me|hi|hello|what can (you|i) (do|say|ask|type)( here)?|how does this work)$/.test(plainly)) return { sure: true, prompt: true, run: () => say('Ask for an artist, a song or a genre. Or try “something like Björk”, “something calmer”, “play some jazz” or “what’s playing”.') };
    if (/^(recommend|suggest)( me)?( something| someone| an artist| a band| a song| some music| music)?( new| else| different)?$/.test(plainly)) return { sure: true, prompt: true, run: () => moods.surprise() };
    {
      const like = asked.match(/^(?:(?:play|find|show|hear|listen to|put on|give me|me|some|something|anything|someone|music|artists?|bands?|songs?|more|else|other|that|which|sounds?|is|are)\s+)+(?:like|similar to)\s+(.+?)(?:,?\s+but\s+(?:(?:a\s+(?:bit|little)|much|more|way)\s+)*(\S+))?$/i) || asked.match(/^like\s+(.+?),?\s+but\s+(?:(?:a\s+(?:bit|little)|much|more|way)\s+)*(\S+)$/i), to = like && (/^(this|that|it|them|this (song|one|artist|band))$/i.test(like[1]) ? (silent ? '' : now) : known2(like[1]));
      const lean1 = like && like[2] ? (HEAVY.includes(plain(like[2])) ? 1 : SOFT.includes(plain(like[2])) ? -1 : 0) : 0;
      if (like && to && (!like[2] || lean1)) return { sure: true, prompt: true, run: () => playLike(to, lean1) };
      if (like && to === '') return { sure: true, run: () => say('Nothing is playing yet. Say like whom.') };
      const kind = asked.match(/^(?:play|put on|hear|listen to|give me)\s+(?:me\s+)?(?:some\s+|a\s+(?:bit|little)\s+of\s+|something\s+)?(.+?)(?:\s+(?:music|songs?|please|now))*$/i), genre = kind && !own(kind[1]) && findPlace(kind[1]);
      if (genre && !genre.lost && !(sky.book && !/\bsome\b|\bmusic$|\bsongs?$/i.test(asked) && sky.book.exact.has(sky.flat(kind[1])))) return { sure: true, prompt: true, run: () => playFrom(genre) };
      const about2 = asked.match(/^(?:tell me (?:more )?about|who(?:['’]s| is| are| were| was))\s+(.+)$/i), whom = about2 && known2(about2[1]);
      if (whom) return { sure: true, prompt: true, run: () => (own(whom.name) && !own(whom.name).guest ? act('open_and_close', { what: 'artist_page', artist: whom.name }) : act('show_artist', { artist: whom.name })) };
    }
    /* Someone from the sky, by their whole name: "play Radiohead" */
    const rest = text.trim().replace(/[.!?]+$/, '').replace(/^((please|can you|could you|i want to|i'd like to|let's|hey|ok)[ ,]+)*/i, '').match(/^(?:(play|put on|hear|listen to|find|show me|show|go to|queue|more)\s+)?(?:(?:some|something by|music by|songs by|a song by)\s+)?(.+?)(\s+(?:next|please|now))?$/i);
    const finer = findPlace(wayText.replace(/^(?:(?:please|show me|show|go to|find|explore|zoom to|where is)\s+)+/i, ''));
    if (finer && finer.sub && !(sky.book && !any(GO) && sky.book.exact.has(sky.flat(wayText)))) return { sure: true, run: () => visit(finer) };
    const exact = sky.book && rest && (rest[1] || words.length > 1 || !KNOWN.has(words[0])) && !/^(something|some|anything|a|my|your)\b/i.test(rest[2]) && sky.book.exact.get(sky.flat(rest[2]));
    const close = [song, named[0], place].some(o => o && !o.at.d);
    if (exact && !close && !(named.length > 1)) return { sure: true, run: () => (!rest[1] && !rest[3] || /find|show|go to/i.test(rest[1] || '') ? act('show_artist', { artist: exact.name }) : bring(exact, /queue|more/i.test(rest[1] || '') || /next/i.test(rest[3] || ''))) };
    if (song && !against(song.at.i) && !(song.at.n < 2 && any(GO))) return got(() => { why.set(song.a, 'You asked for this one.'); play(song.a, song.t); }, song.at, ...named.map(o => o.at));
    /* just a name: go to them. "play", "more" or "less" with it does that instead */
    if (named.length === 1 && named[0].at.n === words.length) return got(() => act('show_artist', { artist: named[0].a.name }), named[0].at);
    if (named.length === 1) { const { a, no, at } = named[0], wanted = words.filter((w, i) => (i < at.i || i >= at.i + at.n) && w !== 'by' && !KNOWN.has(w)).length; return got(async () => {
      if (!no && any(['play', 'now'])) {
        /* a title can only be understood once their songs are known */
        if (wanted && !a.found.size) { await learn(a).catch(() => {}); if (a.found.size) return understand(text).run(); }
        why.set(a, wanted ? 'I can’t find that song, so here’s another of theirs.' : 'You asked for them.'); play(a);
      } else nudge(a, no ? -0.9 : 0.9); }, at); }
    if (named.length) return got(() => steer(named), ...named.map(o => o.at));
    if (place && !against(place.at.i)) return got(() => visit(place.p), place.at);
    if (has('everything', 'everyone', 'whole sky', 'zoom out', 'all artists')) return got(() => act('show_map', { view: 'everyone' }));
    if (has('my artists', 'your artists')) return got(() => act('show_map', { view: 'mine' }));
    /* how loud, and where in the song */
    if ((told = wayText.match(/^(?:set\s+|turn\s+)?(?:the\s+)?volume\s+(?:to\s+|at\s+)?(\d{1,3})\s*(?:%|percent)?$/i))) return { sure: true, run: () => act('set_volume', { percent: +told[1] }) };
    if ((told = wayText.match(/^(?:turn\s+(?:it|the\s+(?:music|volume))\s+(up|down)|(?:the\s+)?volume\s+(up|down))$/i))) return { sure: true, run: () => act('set_volume', { by: /up/i.test(told[1] || told[2]) ? 10 : -10 }) };
    if ((told = wayText.match(/^(?:go|jump|skip|seek)\s+to\s+(\d+):([0-5]\d)$/i))) return { sure: true, run: () => act('seek', { seconds: told[1] * 60 + +told[2] }).catch(e => say(e.message)) };
    if (has('dark', 'light') && (words.length === 1 || any(['mode', 'lights']))) return got(() => { if (has('dark') !== THEME.dark) THEME.flip(); say(THEME.dark ? 'Lights off.' : 'Lights on.'); });
    if (has('previous', 'go back', 'back a song', 'last song', 'song before') || (words.length === 1 && has('back'))) return got(goBack);
    if (has('skip', 'next', 'another')) return got(skip);
    if (has('pause', 'stop')) return got(() => act('control', { action: 'pause' }));
    if (has('surprise', 'random', 'different', 'new', 'bored', 'anything')) return got(moods.surprise);
    const at = list => words.findIndex(x => list.includes(x)), h = at(HEAVY), s = at(SOFT);
    if (h >= 0 || s >= 0) { const heavy = h >= 0 && (s < 0 || against(s)); return { ...got(against(heavy ? h : s) !== heavy ? moods.heavier : moods.calmer), prompt: true }; }
    if (words.every(x => KNOWN.has(x)) && has('play', 'resume')) return got(() => act('control', { action: 'resume' }));
    return null;
  }

  /* One of the few that fit, and not the same one each time. lean1: heavier than most of them (1), or calmer (-1) */
  const lately1 = [];
  async function playOne(list, words, still, lean1 = 0) {
    if (!still()) return true;
    const left = list.filter(o => silent || o.name !== now.name), fresh = left.filter(o => !lately1.includes(o.name)), from = fresh.length ? fresh : left;
    if (!from.length) return false;
    const weight = o => { const a = own(o.name), s = SKY_DATA.styles.find(s => s.name === sky.styleNameOf(o.id)); return a ? a.heavy : s && SKY_DATA.genres[s.g] ? WEIGHT[SKY_DATA.genres[s.g].name] ?? 0.4 : 0.4; };
    const few = lean1 ? [...from].sort((a, b) => (weight(b) - weight(a)) * lean1).slice(0, 3) : from.slice(0, 5), one = few[Math.floor(Math.random() * few.length)];
    const others = few.filter(o => o !== one).slice(0, 3).map(o => ({ ...o, why: o.id === undefined ? '' : sky.styleNameOf(o.id) || '' }));
    ponder(others.length ? `${words} ${one.name} it is, though these would fit too.` : words, others); goSoon();
    lately1.push(one.name); lately1.splice(0, lately1.length - 12);
    /* by their number on the map, as others can have the same name */
    const here = () => { if (!still()) throw new Error('left'); };
    try { await bring(one, false, here); } catch (e) { if (e.message === 'left') return true; throw e; }
    say(`Playing ${one.name}. ${words}`); return true;
  }
  /* Looking around the map can take a moment. Whoever is asked for or chosen meanwhile counts */
  const asLong = () => { const turn1 = latest, was = chosen1; return () => latest === turn1 && chosen1 === was; };
  async function playLike(who, lean1) {
    const still = asLong(), o = { id: idOf(who), name: who.name, mine: artists.includes(who) ? who : byId(idOf(who)) }; say('One moment…'); ponder(`Looking at who is close to ${o.name} on the map`); if (o.id !== undefined) await sky.placeOf(o.id);
    const theirs = o.mine ? [...links.get(o.mine)].filter(([a, like]) => like >= 0.6 && !lost(a)).sort((x, y) => y[1] - x[1]).map(([a]) => ({ id: idOf(a), name: a.name, mine: a })) : [];
    const list = [...theirs, ...(o.id === undefined ? [] : await sky.around(o.id, 12))].filter((x, i, l) => x.name !== o.name && l.findIndex(y => y.name === x.name) === i);
    if (!await playOne(list, `They’re close to ${o.name} on the map.`, still, lean1)) { forget(); say(`Nobody knows who sounds like ${o.name} yet.`); }
  }
  async function playFrom(place) {
    const still = asLong(); say('One moment…'); ponder(`Looking at who is best known in ${lower(place.name)}`);
    if (!await playOne(await sky.famous(place, 12), `They’re among the best known in ${lower(place.name)}.`, still)) { forget(); visit(place); }
  }

  /* ---------- Claude, for everything else ---------- */

  let claude = null, voice = null, ears = null, thinking = null, whyNot = '', looking1 = 0, look2 = 0;
  const WHY_NOT = { signedOut: 'Claude Code isn’t signed in. The settings say how.', limit: 'Your Claude plan has nothing left for now. Try again later.', notNow: 'Claude doesn’t answer right now. Artists, genres and moods work without it.' };
  const talk = [];
  /* Claude Code runs in the background, on the Rust side. It is handed the words and the tools, and the tools run here */
  async function toClaude(messages, { signal, brief, tools }) {
    const turn = await CORE.claude({ do: 'say', brief, talk: messages, tools }), stop = () => { CORE.claude({ do: 'stop', turn }).catch(() => {}); };
    let inTurn = Promise.resolve(), known = chosen1, over = false; if (signal.aborted) stop(); else signal.addEventListener('abort', stop);
    try {
      while (!signal.aborted) {
        const { calls, end } = await CORE.claude({ do: 'follow', turn }), came = performance.now();
        calls.forEach(({ id, name, input }) => { inTurn = inTurn.then(async () => {
          /* A song you chose meanwhile stays. Every tool asks this right before it chooses one, so of the songs chosen since, one is its own */
          let own1 = false;
          const still = (plays = true) => { own1 = false; if (signal.aborted) throw new Error('The listener asked for something else.'); if (over || performance.now() - came > 55000) throw new Error('That took too long.'); if (chosen1 !== known) throw new Error('The listener chose another song meanwhile, so this was left.'); own1 = plays; };
          /* nobody waits for it any more */
          if (signal.aborted || over || performance.now() - came > 55000) return;
          /* what it said itself says more */
          if (DOES[name] && !saidSo) ponder(DOES[name](input));
          const outcome = await outcomeOf(name, input, still); if (own1 && chosen1 > known) known++;
          await CORE.claude({ do: 'answer', turn, id, outcome }).catch(() => {});
        }); });
        if (end && end.sorry) throw Object.assign(new Error(end.sorry), { why: end.sorry });
        if (end) return { text: end.reply };
      }
    } finally { over = true; signal.removeEventListener('abort', stop); }
    throw new Error('stopped');
  }
  /* ---------- What the agent is thinking ---------- */

  /* A small box on the galaxy: one thought at a time, and whom it suggests. It goes by itself once the agent is done */
  let fading1 = 0, saidSo = false, closedAt = -1, pointedAt = -1e9;
  const forget = () => { clearTimeout(fading1); $('#thoughts').hidden = true; $('#thoughtList').replaceChildren(); };
  function ponder(thought, who = null) {
    /* once you close it, it stays closed until you ask for something else */
    if (!thinksAloud() || closedAt === latest) return;
    clearTimeout(fading1); thought = String(thought).replace(/\s+/g, ' ').trim(); if (thought) $('#thought').textContent = thought.length > 180 ? thought.slice(0, 179) + '…' : thought;
    if (who) $('#thoughtList').replaceChildren(...who.map(o => { const b = make('button', { type: 'button' }, make('b', { textContent: o.name }), ...(o.why ? [make('i', { textContent: o.why })] : [])); b.setAttribute('aria-label', `Play ${o.name}`); b.addEventListener('click', () => suggested(o)); return make('li', {}, b); }));
    $('#thoughts').hidden = false;
  }
  function goSoon() {
    clearTimeout(fading1); const box = $('#thoughts');
    if (!box.hidden) fading1 = setTimeout(() => (performance.now() - pointedAt < 5000 || box.contains(document.activeElement) ? goSoon() : forget()), $('#thoughtList').childElementCount ? 25000 : 6000);
  }
  async function suggested(o) {
    if (thinking) thinking.abort(); latest++; forget(); const still = asLong();
    try { await bring(o, false, () => { if (!still()) throw new Error('left'); }); say(`Playing ${o.name}.`); } catch (e) { if (e.message !== 'left') say('That didn’t work. Try again in a moment.'); }
  }
  /* what a tool is for, in the listener's words. The rest of them show on the galaxy itself */
  const DOES = { find_artists: o => `Looking up “${o.name}”`, about_artist: o => `Reading up on ${o.artist}`, similar_artists: o => `Looking at who is like ${o.artist}`, whats_playing: () => 'Looking at what plays', whats_on_screen: () => 'Looking at what is on the screen', play_artist: o => `Going for ${o.artist}`, show_genre: o => `Looking around in ${o.genre}` };
  const ALOUD = `\nThe listener sees a small box with your thinking. Call think_aloud together with your first other tool call, not in a turn of its own: one short sentence on how you read the request, and two or three other artists who would fit too, each with a few words on why. Leave it out for plain orders such as pause or volume.`;
  const BRIEF = `You are the agent inside a music player. The listener types or talks to you, and you act with the tools.
Act first, then answer in one short sentence of at most 18 words, in the listener's language, as plain text. Don't list options or ask back unless you truly can't tell what they want.
When they describe music ("something heavier", "something with a brighter mood", "like Radiohead but sadder", "90s Bristol trip hop"), look for it: choose one well-known artist who fits, compared with what is playing if they compare, play them with play_artist, and say in a few words why they fit. When they give only an artist's name, or part of one, use show_artist and don't play. Use steer, and set_mood only when they want a lasting change to what comes next. Use show_genre when they want to look around, play_cluster to make, change or play a cluster (their word for a playlist shaped like the map), show_route for how two artists connect, wormhole for a leap into different music. If a tool says a name isn't found, try another fitting artist. Only say you did what a tool confirmed.`;
  async function consult(text) {
    if (thinking) thinking.abort();
    const mine = thinking = new AbortController();
    say('Looking…'); whyNot = ''; saidSo = false; ponder(`Thinking about “${text.length > 60 ? text.slice(0, 59) + '…' : text}”`);
    try {
      const r = await claude([...talk, { role: 'user', content: `Now: ${JSON.stringify(state())}\n\nThe listener says: ${text}` }], { signal: mine.signal, brief: BRIEF + (thinksAloud() ? ALOUD : ''), tools: toolList().filter(t => t.name !== THINK || thinksAloud()) });
      if (mine.signal.aborted) return true;
      const reply = r.text.replace(/\s+/g, ' ').trim();
      if (reply) say(reply);
      talk.push({ role: 'user', content: text }, { role: 'assistant', content: reply || 'Done.' }); talk.splice(0, talk.length - 8);
      return true;
    } catch (e) {
      if (mine.signal.aborted) return true;
      whyNot = WHY_NOT[e.why] || WHY_NOT.notNow;
      forget();
      if (e.why !== 'limit') { claude = null; const how = await lookForClaude(); if (how && how.state === 'signedOut') whyNot = WHY_NOT.signedOut; }
      return false;
    } finally { if (thinking === mine) { thinking = null; goSoon(); } }
  }

  /* Every request comes through here, typed or spoken */
  let latest = 0, spoken = 0;
  async function hear(text, aloud, toAgent) {
    const turnNo = ++latest; await answer(text, toAgent, turnNo); if (turnNo === latest) goSoon();
    if (aloud && voice && turnNo === latest && !listening) { const mine = ++spoken; sound.hush(true); voice.speak($('#says').textContent).finally(() => { if (!listening && mine === spoken) sound.hush(false); }); }
  }
  async function answer(text, toAgent, turnNo) {
    if (thinking) thinking.abort(); forget(); whyNot = ''; $('#claudeSetUp').hidden = true;
    /* asked once, it isn't asked again when that didn't work */
    const asked1 = !!(toAgent && claude); if (asked1 && await consult(text)) return;
    if (turnNo !== latest) return;
    let plan1 = understand(text);
    if (!(plan1 && plan1.sure) && !sky.book) { say('One moment…'); await sky.openBook(); if (turnNo !== latest) return; plan1 = understand(text); }
    try {
      /* describing music is for the agent to look into; without one, the simple rules do what they can */
      if (plan1 && plan1.sure && !(plan1.prompt && claude && !asked1)) await plan1.run();
      else if (!(claude && !asked1 && await consult(text))) {
        if (turnNo !== latest) return;
        if (plan1) return void await plan1.run();
        /* this is what Claude is for. Who hasn't got it finds it here */
        $('#claudeSetUp').hidden = !!claude || whyNot === WHY_NOT.limit;
        if (whyNot) say(whyNot);
        else {
          const near = sky.lookUp(text.replace(/^(play|find|show me|put on)\s+/i, ''), 3);
          /* no agent to ask: the closest name it is */
          if (near.length && near[0].flat.startsWith(sky.flat(text))) return void await act('show_artist', { artist: near[0].name });
          if (!near.length && /\b(something|anything|some|music|mood|vibe)\b/i.test(text)) return void say('Looking for that needs Claude. “Something calmer”, “something like Björk” or “play some jazz” work without it.');
          say(near.length ? `I can’t find exactly that. Did you mean ${near.map(o => o.name).join(', ').replace(/, ([^,]*)$/, ' or $1')}?` : `I don’t know “${text.length > 40 ? text.slice(0, 39) + '…' : text}”. Try an artist, a genre or a mood${claude ? '' : ', or set up Claude to ask in your own words'}.`);
        }
      }
    } catch (e) { say('That didn’t work. Try asking another way.'); }
  }

  /* ---------- Talking ---------- */

  /* While a cluster takes songs and artists, "play Poppy" and "what's playing" still mean what they say */
  const isAsked = text => { if (!/^(play|pause|stop|skip|next|show|what|who|tell|recommend|suggest|turn)\b/i.test(text) || !plain(text).includes(' ') || (/\sby\s/i.test(text) && !/^play\b/i.test(text)) || own(text) || knownSong(text) || (sky.book && sky.book.exact.has(sky.flat(text)))) return false; const plan1 = understand(text); return !!plan1 && plan1.sure; };
  const mic = $('#mic');
  const hint = () => (adding ? 'Song or artist to add' : claude ? 'Search, or ask the agent' : 'Find an artist, song or genre');
  let listening = false, heard = '', typed = '', refusedMic = false, looked = 0, look1 = 0;
  function finish() { const text = heard.trim(); heard = ''; $('#words').value = ''; if (text && adding) attempt(addHere(text)); else if (text) hear(text, true); }
  function ear(yes) {
    listening = yes; sound.hush(yes);
    mic.setAttribute('aria-pressed', yes); mic.setAttribute('aria-label', yes ? 'Stop listening' : 'Talk to the agent');
    $('#words').placeholder = yes ? 'Listening…' : hint();
  }
  mic.addEventListener('click', () => {
    if (listening) { ears.stop().catch(() => {}); return; }
    heard = ''; typed = $('#words').value; if (voice) voice.stop();
    /* asked for straight from the press, as the browser needs */
    const go = ears.start();
    ear(true);
    go.catch(e => { ear(false); if (e && e.code === 'not_granted') { refusedMic = mic.hidden = true; say('No microphone, then. You can still type.'); } else say('I couldn’t hear anything. Try again, or type.'); });
  });
  voice = window.Mouth();
  /* Claude is there as long as you use it and Claude Code is signed in. Nothing waits for this */
  async function lookForClaude() {
    const mine = ++looking1; clearTimeout(look2);
    const use = CORE.kept.choices.claude === true, how = use ? await CORE.claude({ do: 'state' }).catch(() => null) : null;
    if (mine !== looking1) return how;
    claude = how && how.on && how.state === 'ready' ? toClaude : null;
    if (!listening) $('#words').placeholder = hint();
    if (use && !claude) look2 = setTimeout(lookForClaude, how && how.state === 'looking' ? 1000 : 10000);
    return how;
  }
  lookForClaude();
  if (navigator.mediaDevices && window.AudioWorkletNode) {
    ears = window.Ears(samples => CORE.words({ samples, names: [...new Set([now.name, ...artists.filter(a => !a.guest).map(a => a.name)])] }));
    ears.onPartial(({ text }) => { $('#words').value = text; });
    ears.onFinal(({ text }) => { heard = $('#words').value = text; });
    ears.onState(({ why }) => {
      if (!listening) return;
      ear(false);
      if (!why) return finish();
      if (why === 'nothing') { $('#words').value = typed; say('I didn’t hear anything. Try again, or type.'); }
      /* what was heard so far stays, to finish by typing */
      if (why === 'failed') { say('I can’t make out words right now. You can still type.'); lookForModel(); }
    });
  }
  /* The microphone is there as long as a speech model is. Nothing waits for this */
  async function lookForModel() {
    const mine = ++looked; clearTimeout(look1);
    const there = !!(ears && !refusedMic && CORE.kept.speech) && await CORE.canHear().catch(() => false);
    if (mine !== looked) return there;
    if (!listening) mic.hidden = !there;
    if (!there && ears && !refusedMic && CORE.kept.speech) look1 = setTimeout(lookForModel, 10000);
    return there;
  }
  lookForModel();

  /* Under the box: only names that match what's typed. With an agent connected, the last line hands it the words as they are. */
  const box = $('#words'), ideas = $('#ideas');
  let offers = [], lit = -1;
  function suggest(text) {
    const t = plain(text);
    if (!t) return [];
    const starts = n => (plain(n).startsWith(t) ? 2 : ` ${plain(n)}`.includes(` ${t}`) ? 1 : 0);
    const all = [
      ...artists.map(a => ({ name: a.name, kind: a === now && !silent ? 'playing' : 'artist', who: a.name, run: () => act('show_artist', { artist: a.name }) })),
      ...artists.filter(a => !a.guest).flatMap(a => a.songs.filter(s => !STAND_IN.test(s)).map(s => ({ name: s, kind: a.name, who: a.name, song: s, run() { why.set(a, 'You picked this one.'); play(a, s); } }))),
      ...(adding ? artists.filter(a => !a.guest).flatMap(a => (a.albums || []).filter((t, i, l) => l.indexOf(t) === i && !/^(Single|Album not known)$/.test(t)).map(t => ({ name: t, kind: `album, ${a.name}`, who: a.name, disc: t }))) : []),
      ...places().map(p => ({ name: p.name, kind: p.lost ? 'no known genre' : 'genre', run: () => visit(p) })),
      ...sky.subs.map(p => ({ name: p.name, kind: 'sub-genre', run: () => visit(p) }))
    ];
    const out = all.filter(o => !adding || o.who).map(o => ({ o, v: starts(o.name) - (o.kind === 'sub-genre' ? 1.5 : 0) })).filter(x => x.v > 0).sort((x, y) => y.v - x.v).slice(0, 4).map(x => x.o);
    /* then anyone in the sky */
    const more = sky.lookUp(text, 6).filter(o => !out.some(x => x.name === o.name)).map(o => ({ name: o.name, kind: 'in the sky', who: o.name, run: () => act('show_artist', { artist: o.name }) }));
    const found = [...out, ...more].slice(0, 6);
    if (adding) return found.map(o => ({ ...o, run: () => attempt(addHere(o.disc ? `album ${o.disc} by ${o.who}` : o.song ? `${o.song} by ${o.who}` : o.who)) }));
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
  function take(o) { if (listening) ears.stop(true); box.value = ''; offer([]); o.run(); }
  box.addEventListener('focus', () => { offer(suggest(box.value)); sky.openBook().then(() => { if (document.activeElement === box && box.value && !ideas.hidden) offer(suggest(box.value)); }); });
  box.addEventListener('click', () => { if (ideas.hidden) offer(suggest(box.value)); });
  /* who types while it listens changed their mind */
  box.addEventListener('input', () => { if (listening) ears.stop(true); });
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
    if (listening) ears.stop(true);
    e.preventDefault();
    if (lit >= 0) return take(offers[lit]);
    const text = box.value.trim();
    if (!text) return box.focus();
    box.value = ''; offer([]);
    if (adding && !isAsked(text)) return void attempt(addHere(text));
    /* the answer has no place of its own there */
    const inside1 = adding; hear(text).then(() => { if (inside1 && adding) warn($('#says').textContent); });
  });

  /* ---------- Details ---------- */

  const peek = $('#peek');
  let opener = null;
  const cover = yes => ['.top', '.agent', '.cloud', '.next', '#clusters'].forEach(q => { $(q).inert = yes; });
  peek.addEventListener('close', () => { cover(false); if (opener && opener.isConnected) opener.focus({ preventScroll: true }); });
  peek.addEventListener('keydown', e => { if (e.key === 'Escape') peek.close(); });
  function open(a) {
    const facts = [];
    if (rankOf(a)) facts.push(['Rank', '#' + rankOf(a) + ' artist'], ['Streams', playsOf(a).toLocaleString('en-US')], ['Share of your year', (playsOf(a) / (byOwn() ? taste.plays : D.totalStreams) * 100).toFixed(1) + '%']);
    if (a.months && !byOwn()) facts.push(['Featured in', a.months]);
    $('#peekPic').src = a.pic;
    $('#peekName').textContent = a.name;
    const place = [...plan, ...later].indexOf(a);
    const close = lost(a) ? [] : [...links.get(a)].filter(([o]) => !lost(o)).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([o]) => o.name);
    facts.unshift(['Closest to', close.join(', ') || 'Nobody knows yet']);
    $('#peekWhy').textContent = (a === now && !silent ? 'Playing now. ' : place === 0 ? 'Up next. ' : place > 0 ? 'Coming up soon. ' : a.lean > 0.45 ? 'A possible pick. ' : 'A long shot right now. ') + reason(a);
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

  /* ---------- The menu: on a phone it holds the buttons that are in a row on a wider screen ---------- */

  const menu = yes => { $('.top').classList.toggle('open', yes); $('#menuOpen').setAttribute('aria-expanded', yes); };
  /* focus goes back to the button that opened something, or to the menu it is in */
  const backTo = q => $($('#menuOpen').offsetWidth ? '#menuOpen' : q).focus({ preventScroll: true });
  $('#menuOpen').addEventListener('click', () => menu(!$('.top').classList.contains('open')));
  $('#menu').addEventListener('click', e => { if (e.target.closest('button')) menu(false); });
  addEventListener('pointerdown', e => { if (!e.target.closest('.top')) menu(false); }, true);
  $('.top').addEventListener('keydown', e => { if (e.key === 'Escape' && $('.top').classList.contains('open')) { menu(false); $('#menuOpen').focus(); } });

  /* ---------- Large player: opens from the song on the card ---------- */

  const large = $('#large');
  /* What scrolls in it: with the galaxy behind, only the panel, so the rest is free for turning the galaxy */
  const page = () => (large.classList.contains('galaxy') ? $('.large-side') : large);
  /* Scrolls only the large player, never the panel around it */
  const inLarge = (el, top) => { const p = page(), a = el.getBoundingClientRect(), b = p.getBoundingClientRect(); if (top || a.top < b.top || a.bottom > b.bottom) p.scrollTop += a.top - b.top - (top ? 12 : b.height / 2); };
  let largeFrom = '#enlarge';
  /* list: straight to Up next, where the queue can be put in order */
  function largeOpen(list) {
    largeFrom = list ? '#nextOpen' : '#enlarge';
    if (!large.open) { cover(true); large.show(); backdrop(large.classList.contains('galaxy')); }
    page().scrollTop = 0; $('#bigToggle').focus({ preventScroll: true });
    if (list) { inLarge($('#bigNextTitle').parentNode, true); ($('#bigNext button') || $('#bigToggle')).focus({ preventScroll: true }); }
  }
  $('#enlarge').addEventListener('click', () => largeOpen(false));
  $('#nextOpen').addEventListener('click', () => largeOpen(true));
  $('#queueClear').addEventListener('click', () => { queue = []; lateBlocks = []; refresh(); say('Your queue is empty.'); $('#bigToggle').focus({ preventScroll: true }); });
  /* The galaxy or a plain background behind the large player. This browser remembers which */
  /* Behind the large player it is always the whole galaxy, in the space the player leaves free, where it can be turned.
     Closing the player brings back the view you had, or goes to whoever started playing meanwhile */
  let behind = null;
  function panorama(yes) {
    if (yes === !!behind) return;
    if (yes) { const own1 = !$('#cloud').classList.contains('sky'), was = { own1, pose: sky.pose }; behind = was; stage(true); cloud.go(true); sky.fit(1.4, true); return; }
    const was = behind; behind = null; stage(false);
    if (was.own1) cloud.go(false); else if (was.gone && !steps && !shown) travel(now); else sky.pose = was.pose;
  }
  /* Makes the sky fill what the player leaves free: above its panel on a phone, left of it on a wider screen */
  function room() {
    const all = large.getBoundingClientRect(), side = $('.large-side').getBoundingClientRect();
    sky.aside = side.left - all.left > all.width * 0.3 ? all.right - side.left : 0;
    cloud.scene = { room: sky.aside };
    cloud.measure();
  }
  function stage(yes) {
    $('#panel').classList.toggle('behind', yes); $('#cloud').inert = large.open && !yes; cloud.backdrop = yes; shade();
    if (yes) room(); else { sky.aside = 0; cloud.scene = null; cloud.measure(); }
  }
  new ResizeObserver(() => { if (behind) { room(); sky.fit(0.4, true); } }).observe(large);
  function backdrop(yes) { large.classList.toggle('galaxy', yes); $('#backdrop').setAttribute('aria-pressed', yes); if (large.open || behind) panorama(yes && large.open); }
  $('#backdrop').addEventListener('click', () => { const yes = !large.classList.contains('galaxy'); backdrop(yes); choose('backdrop', yes); });
  if (CORE.kept.choices.backdrop) backdrop(true);
  $('#largeClose').addEventListener('click', () => large.close());
  large.addEventListener('close', () => { backdrop(large.classList.contains('galaxy')); cover(false); $(largeFrom).focus({ preventScroll: true }); });
  large.addEventListener('keydown', e => { if (e.key === 'Escape') large.close(); });
  $('#cloud').addEventListener('keydown', e => { if (behind && e.key === 'Escape') large.close(); });
  $('#bigKeep').addEventListener('click', () => flip({ id: idOf(now), name: now.name, album: now.album || '' }));
  $('#bigLess').addEventListener('click', () => nudge(now, -0.7));
  $('#bigMore').addEventListener('click', () => nudge(now, 0.7));

  /* ---------- Playing: from an artist and a title to sound ---------- */

  /* An artist's real songs, looked up once. Without internet it is tried again */
  function learn(a) {
    if (!a.learning) a.learning = (async () => {
      const who = await knownBy({ id: idOf(a), name: a.name, album: a.album });
      try {
        const { songs, sure, part } = await CORE.songs(who);
        /* the stand-in had its turn, not their best-known song */
        if (STAND_IN.test(a.songs[0])) turn.delete(a);
        a.songs = songs.map(t => t.title); a.albums = songs.map(t => t.album || ''); a.found = new Map([...(a.part || []), ...songs.map(t => [t.title, t])]); a.mute = a.unsure = !sure;
        /* without internet these are only the downloads. The rest is asked for later, and until then one of these may have been chosen */
        if (part) { a.part = a.found; a.learning = null; }
        /* what waits in the queue gets its real title, too */
        queue.filter(b => b.kind === 'song' && b.a === a && STAND_IN.test(b.title)).forEach(b => { const t = upcoming(a); turned(a, t); b.title = t; b.songs = [t]; b.album = albumOf(a, t); });
      } catch (e) { if (e.word === 'nobody') a.mute = true; else a.learning = null; throw e; } finally { a.asked = performance.now(); }
    })();
    return a.learning;
  }
  /* The recording that belongs to a title of theirs: { track, sure }. A song from an album is looked for by its length, too */
  async function trackOf(a, title, want) {
    if (!want) { await learn(a); const track = a.found.get(title); if (!track) throw Object.assign(new Error(), { word: 'noSuchSong' }); return { track, sure: true }; }
    try { return await CORE.matching(want); } catch (e) { throw e.word === 'nobody' ? Object.assign(new Error(), { word: 'noSuchSong' }) : e; }
  }
  /* Looks up the songs of everyone in Up next, and the sound of the very next one, so it starts at once */
  let aheadSoon = 0, listSoon = 0, foundAhead = '';
  function ahead() {
    clearTimeout(aheadSoon);
    aheadSoon = setTimeout(async () => {
      const whose = x => (!x ? null : x.kind === 'cluster' ? (x.all && x === queue[0] ? plan[0] : null) : x.kind ? x.a : x);
      const wanted = [...new Set(lined.map(whose).filter(Boolean))].filter(a => !a.learning && !(performance.now() - a.asked < 20000));
      wanted.forEach(a => learn(a).then(listAgain, listAgain));
      const x = lined[0], a = whose(x), one = x && x.kind && x.kind !== 'cluster'; if (!a || silent) return;
      try {
        if (!one) await learn(a).catch(e => { if (!wantIn(roundNow(), a, upcoming(a))) throw e; }); if (x !== lined[0]) return;
        const title = one ? x.songs[x.at] : upcoming(a), { track } = await trackOf(a, title, one ? x.wants[x.at] : wantIn(roundNow(), a, title)); if (x !== lined[0] || foundAhead === track.videoId) return;
        foundAhead = track.videoId; await CORE.find(track);
      } catch (e) { foundAhead = ''; }
    }, 300);
  }
  /* Up next again, now with the real titles. Not while a song is being dragged, and the focus stays where it is */
  function listAgain() {
    clearTimeout(listSoon);
    listSoon = setTimeout(() => {
      if (carried) return listAgain();
      const f = document.activeElement, q = ['#next', '#bigNext'].find(b => $(b).contains(f)), i = q && [...$(q).children].findIndex(x => x.contains(f)), name = f && ['up', 'down', 'out'].find(n => f.classList.contains(n));
      refresh(); if (q) refocus(q, i, name);
    }, 150);
  }

  let wanted1 = null, heardIds = [], line = '', going1 = 0, fails = 0, breaks = 0, slow = 0, later1 = 0, cut = false, extras = [], refused = false, saidLate = false, noNet = false;
  const sound = window.Sound({
    heard() {
      sounded = true; toFront();
      if (extras.length) say([`Playing ${now.name}.`, ...(passed.length ? [whoPassed()] : []), ...extras].join(' ')); else if (saidLate || cut) say(line);
      clearTimeout(slow); fails = 0; cut = false;
      saidLate = false; extras = []; passed = []; wakeWave();
    },
    over() { whole = true; Promise.resolve(nextUp(true)).catch(e => warn(e.message)); },
    /* the server or the connection went away: ask again, and go on at the same second */
    broke() { if (++breaks > 3) { breaks = 0; failed('notNow'); } else listen(line, false, at); }
  });
  if (CORE.kept.volume !== null) sound.volume = CORE.kept.volume;
  const drawToggle = () => { ['#toggle', '#bigToggle'].forEach(q => $(q).setAttribute('aria-label', on ? 'Pause' : 'Play')); ['#toggleIcon', '#bigIcon'].forEach(q => $(q).setAttribute('d', on ? PAUSE : PLAY)); wakeWave(); };
  /* Starts the sound of what play() put on the screen. byItself: nobody asked for this very song */
  async function listen(text, byItself, from = 0) {
    const mine = ++going1, a = now; line = text; clearTimeout(slow); clearTimeout(later1); sound.stop(); extras = [];
    if (!on) { on = true; requestAnimationFrame(tick); } drawToggle();
    if (!from && !cut) say(text);
    if (!cut) slow = setTimeout(() => { if (!on) return; saidLate = true; say(STAND_IN.test(song) ? `Looking for a song by ${a.name}.` : `Looking for “${song}”.`); }, 1000);
    try {
      const chosen = wanted1;
      if (chosen) learn(a).catch(() => {}); else await learn(a);
      if (mine !== going1) return;
      /* paused meanwhile: whatever comes next waits too */
      if (!on) return void clearTimeout(slow);
      /* somebody certain instead, as long as there may be one */
      if (a.unsure && !chosen && byItself && (surprise || queue.length || picks().length)) { if (aStop) passed.push(a); return void nextUp(true); }
      if (STAND_IN.test(song)) { song = upcoming(a); turned(a, song); nameSong(); drawStar(); drawToggle(); }
      const { track, sure } = await trackOf(a, song, chosen); if (mine !== going1) return;
      const got = await CORE.find(track); if (mine !== going1) return;
      heardIds = [...new Set([track.videoId, got.videoId])];
      if (got.wrongKey && !refused) extras.push('Your server doesn’t know the app’s key, so I play without it.'); refused = got.wrongKey;
      if (!sure) extras.push(`This may be another recording of “${song}”.`); else if (a.unsure && !chosen) extras.push(`This may be another artist called ${a.name}.`); else if (got.instead && !got.instead.same) extras.push(`This is another upload of “${song}”.`);
      length = got.seconds || track.seconds || 0; draw(); if (!isHere(soughtOf(a, song, chosen))) noNet = false;
      /* paused while it was being looked for */
      if (!on) { clearTimeout(slow); at = from; return; }
      sound.play(got.address, { at: from, loudness: got.loudness });
    } catch (e) { if (mine === going1) failed(e.word, from); }
  }
  function failed(word, from = 0) {
    clearTimeout(slow); sound.stop(); saidLate = false; broke = true;
    if (word === 'offline' || word === 'gone') {
      if (word === 'offline' && playHere()) return;
      if (!cut) say(`${word === 'gone' ? 'Music Galaxy isn’t running' : 'No internet'}. The music goes on when it’s back.`); cut = true;
      later1 = setTimeout(retry, 5000, from); return;
    }
    const t = `“${song}”`, what = { nobody: `I can’t find any songs by ${now.name}.`, noSuchSong: `I can’t find ${t} by ${now.name}.`, unavailable: `YouTube doesn’t offer ${t} here.`, ageRestricted: `YouTube wants proof of age for ${t}.` }[word] || `${t} can’t be played right now.`;
    if (now.songs.length > 1 && now.songs.includes(song)) { const i = now.songs.indexOf(song); now.songs.splice(i, 1); now.albums.splice(i, 1); }
    if (++fails >= 3) { fails = 0; on = false; drawToggle(); return say(`${what} That’s three in a row, so I’ve stopped.`); }
    say(what); later1 = setTimeout(() => { if (on) nextUp(true); }, 3000);
  }
  /* Without internet, the next song in the queue that is on this computer plays. The others keep their place and wait (X4) */
  function playHere() {
    const b = queue.find(b => b.kind !== 'cluster' && isHere(soughtOf(b.a, b.songs[b.at], b.wants[b.at]))); if (!b) return false;
    const f = queue[0], left = STAND_IN.test(song) ? null : { ...songBlock(now, song, wanted1 ? wanted1.album : '', wanted1), ...(byQueue ? {} : { left1: true }) };
    /* an album goes on with this song */
    if (f !== b && f.kind === 'album' && f.started && f.a === now && f.songs[f.at - 1] === song) f.at--; else if (left) queue.unshift(left);
    cut = false; playBlock(b, true); past.pop(); keepQueue();
    if (!noNet) extras.push('No internet, so I play what is on this computer.'); noNet = true;
    return true;
  }
  /* The recording that plays is the wrong one: the next best takes its place, from now on */
  async function wrongSong() {
    if (silent || STAND_IN.test(song)) throw new Error('Nothing is playing yet.');
    const a = now, title = song, track = a.found.get(title), was = heardIds, want = wanted1;
    if (!was.length) throw new Error(`I’m still looking for “${title}”.`);
    say(`Looking for another recording of “${title}”.`);
    let got; try { got = await CORE.correct(want || { artist: a.name, title, album: albumOf(a, title), seconds: (track && track.seconds) || null }, was); }
    catch (e) { throw new Error(e.word === 'nobody' ? `I don’t know another recording of “${title}”.` : e.word === 'notSaved' ? 'That can’t be saved on your computer right now.' : `I can’t look for another recording of “${title}” right now.`); }
    if (!want && a.found.has(title)) a.found.set(title, got.track);
    /* a download of it is fetched anew */
    lookAgain();
    if (now === a && song === title) { at = 0; listen(`Playing another recording of “${title}”, from now on.`, false); }
  }
  const retry = from => { if (on && cut) listen(line, false, from); };
  addEventListener('online', () => { if (cut) { clearTimeout(later1); retry(at); } });

  /* ---------- Progress bar ---------- */

  const seeks = [$('#seek'), $('#bigSeek')];
  let length = 0;
  const clock = s => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
  function draw() {
    const part = length ? Math.min(1, at / length) : 0;
    if (!holding) seeks.forEach(el => { el.value = part * 1000; });
    seeks.forEach(el => el.style.setProperty('--at', part * 100 + '%'));
    seeks.forEach(el => el.setAttribute('aria-valuetext', clock(at) + ' of ' + clock(length)));
    $('#timeNow').textContent = $('#bigNow').textContent = $('#glance i').textContent = clock(at);
    $('#glance em').style.setProperty('--at', part * 100 + '%');
    $('#timeAll').textContent = $('#bigAll').textContent = $('#glance i:last-child').textContent = length ? clock(length) : '';
  }
  /* ---------- The player put away: a wave under the artist, moving with the song ---------- */

  const wave = $('#wave'), pen = wave.firstElementChild.getContext('2d'), stillness = matchMedia('(prefers-reduced-motion: reduce)');
  /* put away until you ask for it, except in a cluster, where it is a bar at the bottom */
  let folded = true, mini = false, away = false, level3 = [0, 0, 0], waving = 0, waved = 0;
  function drawWave(t) {
    waving = 0;
    const W = wave.offsetWidth, H = wave.offsetHeight, dpr = Math.min(2, devicePixelRatio || 1);
    if (!mini) return;
    if (W) {
      const c = pen.canvas, gone = Math.min(0.1, Math.max(0, t - waved) / 1000), to = !sound.sounding ? [0, 0, 0] : stillness.matches ? [0.6, 0.5, 0.4] : sound.tone(), k = stillness.matches ? 1 : 1 - Math.exp(-gone * 14);
      waved = t; level3 = level3.map((v, i) => v + (to[i] - v) * k);
      if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
      pen.setTransform(dpr, 0, 0, dpr, 0, 0); pen.clearRect(0, 0, W, H);
      const night = document.documentElement.dataset.theme === 'dark', tint = toneOf(now).map(v => Math.round(night ? v * 0.7 + 76 : v * 0.8)), time = stillness.matches ? 0 : at;
      pen.lineCap = pen.lineJoin = 'round';
      const round = H > 60, R = W / 2 - 14, put = night ? 'rgba(11,12,16,.7)' : 'rgba(250,250,250,.75)';
      if (round) { pen.strokeStyle = put; pen.lineWidth = 22; pen.beginPath(); pen.arc(W / 2, H / 2, R, 0, 7); pen.stroke(); }
      /* the echoes first, each later, wider and fainter, then the wave itself */
      for (let e = 3; e >= 0; e--) {
        const s = time - e * 0.09, tall = (H / 2 - 5) * (1 + e * 0.12);
        pen.beginPath();
        /* around the artist: whole numbers of waves, so the ends meet. The echoes spread outward */
        if (round) for (let i = 0; i <= 180; i++) {
          const a = i / 90 * Math.PI, y = (level3[0] * Math.sin(a * 5 - s * 5) * 0.55 + level3[1] * Math.sin(a * 9 + s * 8 + 1) * 0.35 + level3[2] * Math.sin(a * 19 - s * 13 + 2) * 0.25) * 1.5, d = R + Math.max(-1, Math.min(1, y)) * 7 + e * 1.6 * Math.max(...level3);
          pen.lineTo(W / 2 + Math.sin(a) * d, H / 2 - Math.cos(a) * d);
        }
        else for (let x = 14; x <= W - 14; x += 2) {
          const u = (x - 14) / (W - 28), hush = Math.sin(Math.PI * u) ** 1.5, y = (level3[0] * Math.sin(u * 9 - s * 5) * 0.55 + level3[1] * Math.sin(u * 19 - s * 8 + 1) * 0.35 + level3[2] * Math.sin(u * 41 - s * 13 + 2) * 0.25) * 1.5;
          pen.lineTo(x, H / 2 + Math.max(-1, Math.min(1, y)) * hush * Math.min(tall, H / 2 - 3));
        }
        pen.strokeStyle = e ? `rgb(${tint})` : night ? '#fff' : '#000'; pen.globalAlpha = e ? 0.62 - e * 0.15 : 1; pen.lineWidth = e ? 2 + e * 0.6 : 2.2; pen.stroke();
      }
      pen.globalAlpha = 1;
    }
    /* flat and paused: nothing to draw until the song goes on */
    if (!stillness.matches && (on || Math.max(...level3) > 0.004)) waving = requestAnimationFrame(drawWave);
  }
  function wakeWave() {
    if (!mini) return;
    const to = away ? 'Go back to the artist' : 'Show the player'; wave.setAttribute('aria-label', `${to}: ${song}, by ${now.name}, ${on ? 'playing' : 'paused'}`); wave.title = to;
    if (!waving) waving = requestAnimationFrame(drawWave);
  }
  function drawFold() {
    const yes = folded && !inClusters(); if (yes === mini) return;
    mini = yes; $('#card').classList.toggle('mini', yes); cloud.mini = yes; level3 = [0, 0, 0]; wakeWave();
  }
  function fold(yes) {
    if (yes === folded) return;
    const held = $('#card').contains(document.activeElement);
    folded = yes; drawFold();
    if (held || !yes) $(yes ? '#wave' : '#toggle').focus({ preventScroll: true });
  }
  $('#fold').addEventListener('click', () => fold(true));
  wave.addEventListener('click', () => { if (away && $('#card').classList.contains('round')) cloud.back(); else fold(false); });
  addEventListener('theme', wakeWave); new ResizeObserver(wakeWave).observe(wave);

  function tick() {
    if (!on) return;
    if (sound.ready) { length = sound.length || length; if (!holding) at = sound.at; draw(); if (at > 0 && sound.sounding && !waving) wakeWave(); }
    requestAnimationFrame(tick);
  }
  function toggle() {
    if (silent) return void nextUp();
    if (!on) { fails = breaks = 0; if (!sound.ready) return void listen(line, false, at); }
    on = !on; clearTimeout(later1); drawToggle();
    if (on) { sound.resume(); requestAnimationFrame(tick); } else { sound.pause(); if (cut) { cut = false; clearTimeout(slow); } }
  }
  ['#toggle', '#bigToggle'].forEach(q => $(q).addEventListener('click', toggle));
  ['#skip', '#bigSkip'].forEach(q => $(q).addEventListener('click', skip));
  ['#back', '#bigBack'].forEach(q => $(q).addEventListener('click', goBack));
  ['#star', '#bigStar'].forEach(q => $(q).addEventListener('click', () => attempt(star())));
  seeks.forEach(el => {
    el.addEventListener('input', () => { holding = true; at = Math.min(el.value / 1000, 0.999) * length; draw(); });
    el.addEventListener('change', () => { holding = false; if (sound.ready) sound.at = at; draw(); });
  });

  /* ---------- Start ---------- */

  const sky = window.Sky({ canvas: $('#skyDots'), over: $('#skyNames') });
  let asked = 0;
  const cloud = window.Cloud({ sky, box: $('#cloud'), wisps: $('#wisps'), who: $('#who'), card: $('#card'), artists, links: [], zoomIn: $('#zoomIn'), zoomOut: $('#zoomOut'), zoomAll: $('#zoomAll') }, {
    open,
    /* a right-click, or press and hold: a = one of your artists, or the number of anyone in the sky, or nobody. The keys give nobody when none is picked */
    async orbit(a, id) {
      if (a) id = idOf(a);
      if (disc && (id === null || id === undefined || id === disc.who.id)) { shutAlbums(); sky.choose(null); return say(silent ? START_LINE : `Playing ${now.name}.`); }
      if (id === null) return;
      if (id === undefined) return say(`${a ? a.name : 'This artist'} isn’t on the map, so their albums can’t be shown.`);
      /* their name can still be on its way. Whatever you do in the meantime comes first */
      const at = () => [asked, making, disc && disc.who.id, sky.chosen && sky.chosen.id].join(), turn = (asked++, at()), name = () => (a ? a.name : sky.nameOf(id));
      for (let i = 0; i < 60 && !name(); i++) { await new Promise(ok => setTimeout(ok, 50)); if (at() !== turn) return; }
      if (!name()) return warn('Their name hasn’t loaded yet. Try again in a moment.');
      attempt(openAlbums({ id, name: name() }));
    },
    /* before the first song, whoever is in the middle is an artist like the others */
    unfold() { if (silent) meetFirst(); else fold(false); }, fold() { if (silent) meetFirst(); else fold(true); },
    /* the one playing went out of view, or came back into it */
    away(yes) { away = yes; wakeWave(); },
    under(yes) { large.classList.toggle('under', yes); },
    back() { if (silent) return meetFirst(); const id = idOf(now); if (id !== undefined) sky.meet(id); else sky.follow(cloud.placeOf(now), 1 / 26000); say(`Back to ${now.name}.`); },
    steer: nudge,
    /* your own artists in the sky: the first press goes to them, the next opens their details */
    visit(a) { const id = idOf(a); if (id === undefined || (sky.chosen && sky.chosen.id === id)) return false; sky.meet(id); return true; },
    async enter() { const c = sky.chosen; if (!c) { const id = idOf(now); if (id !== undefined) { await sky.meet(id); say(`Here’s ${now.name}. Arrow keys go on to artists nearby.`); } } else if (c.id === idOf(now) && !silent) say(`${now.name} is already playing.`); else $('#pick').click(); },
    async hop(a, x, y) {
      if (a && idOf(a) !== undefined) { await sky.placeOf(idOf(a)); sky.choose(idOf(a)); }
      const id = await sky.hop(x, y); if (id === null) return;
      for (let i = 0; i < 60 && !sky.nameOf(id); i++) await new Promise(ok => setTimeout(ok, 50));
      if (sky.chosen && sky.chosen.id === id && sky.nameOf(id)) say(`Here’s ${sky.nameOf(id)}.`);
    },
    view(yes) { $('#view').textContent = yes ? 'Artists' : 'Whole sky'; }
  });
  const threads = window.Threads({ canvas: $('#skyWorms'), sky, box: $('#cloud') }, { through(a, b, how) { say(`From ${a.name} to ${b.name}: ${how}.`); }, step: toStep, riding(yes) { $('#cloud').classList.toggle('riding', yes); } });
  const moons = window.Moons({ canvas: $('#moons'), sky, hidden: () => !!(threads.lit || threads.islands || threads.tunnel || sky.testing) }, { open(o) { attempt(openAlbums(o.who, o)); }, show(ring) { cloud.ring = ring; } });
  ['pointerdown', 'wheel', 'keydown'].forEach(n => $('#cloud').addEventListener(n, () => { touched = performance.now(); }, { passive: true }));
  /* the keys work before anything has been clicked, too */
  addEventListener('keydown', e => { if (e.target === document.body && /^(Arrow|Enter|Escape|[-+=_]$)/.test(e.key)) { const c = $('#cloud'); if (c.inert || (inClusters() && !behind)) return; e.preventDefault(); c.focus({ preventScroll: true }); c.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, shiftKey: e.shiftKey, bubbles: true, cancelable: true })); } });
  const START_LINE = 'Tap an artist to play something.';
  const meetFirst = () => { const id = idOf(now); if (id === undefined || (sky.chosen && sky.chosen.id === id)) open(now); else sky.meet(id); };
  const attempt = p => Promise.resolve(p).catch(e => warn(e.message.replace(/ Try find_artists.*/, '')));
  $('#albumsClose').addEventListener('click', () => { shutAlbums(); $('#cloud').focus({ preventScroll: true }); });
  /* point at a song, or go to it with the keyboard, to see its card. It stays while the pointer is on the card */
  $('#albumList').addEventListener('pointerover', e => { const li = e.target.closest('li'); if (e.pointerType === 'mouse' && li && li.about) lookAt(li.about, eyed ? 110 : 60); });
  $('#songInfo').addEventListener('pointerenter', () => clearTimeout(peeking));
  $('#albums').addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') lookAt(null, 300); });
  $('#albumList').addEventListener('focusin', e => { const li = e.target.closest('li'); if (li && li.about && e.target.matches(':focus-visible')) lookAt(li.about, 0); });
  $('#albums').addEventListener('focusout', e => { if (eyed && e.relatedTarget && !$('#albums').contains(e.relatedTarget)) lookAt(null, 0); });
  /* rows that go on past their edge fade out there, and the mouse wheel moves them */
  document.querySelectorAll('.fades').forEach(l => {
    l.addEventListener('scroll', () => fade(l), { passive: true }); new ResizeObserver(() => fade(l)).observe(l);
    l.addEventListener('wheel', e => { if (l.scrollWidth <= l.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return; e.preventDefault(); e.stopPropagation(); l.scrollLeft += e.deltaY; }, { passive: false });
  });
  $('#albumBack').addEventListener('click', () => { disc.open = disc.song = null; drawAlbums(); ($('#albumList button') || $('#albumsClose')).focus({ preventScroll: true }); });
  [['#albumPlay', 'play'], ['#albumNext', 'next'], ['#albumQueue', 'queue'], ['#albumGet', 'get']].forEach(([q, how]) => $(q).addEventListener('click', () => attempt(albumDo(how))));
  $('#clustersOpen').addEventListener('click', listClusters);
  $('#clustersClose').addEventListener('click', () => { shutCluster(); backTo('#clustersOpen'); });
  $('#clusterBack').addEventListener('click', listClusters);
  $('#clusterNew').addEventListener('click', () => { const t = held && held.name ? held : { id: idOf(now), name: now.name, album: now.album || '' }; attempt((async () => { if (t.id === undefined) throw new Error(`${t.name} isn’t on the map. Pick another artist first.`); await sky.openBook(); const o = sky.book.find(x => x.id === t.id), c = await growCluster({ id: t.id, name: t.name, album: o ? o.album || '' : t.album || '' }); await showCluster(c); say(`“${c.name}”: ${Clusters.count(c.list)}.`); })()); });
  $('#clusterFresh').addEventListener('click', () => attempt((async () => { await showCluster(await newCluster([], 'My cluster')); say('Type a song or an artist to add.'); })()));
  $('#clusterPlay').addEventListener('click', () => { attempt(playCluster(shown)); });
  $('#clusterStop').addEventListener('click', () => { clusterMenu(false); stopCluster(); });
  $('#clusterQueue').addEventListener('click', () => { clusterMenu(false); attempt((async () => { enqueue(clusterBlock(shown)); warn(`Added “${shown.name}” to your queue.`); })()); });
  $('#clusterOnly').addEventListener('click', () => { only = !only; picked = null; $('#clusterStage').scrollTop = 0; clusterStage(); drawOpen(); $('#clusterMore').focus({ preventScroll: true }); });
  $('#clusterDelete').addEventListener('click', () => { if (!shown.fav) deleteCluster(shown); });
  $('#clusterName').addEventListener('change', () => { const c = shown, box1 = $('#clusterName'); if (!c) return; if (box1.value.trim()) rename(c, box1.value); box1.value = c.name; });
  $('#clusterName').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
  const clusterMenu = yes => { $('#clusterMenu').hidden = !yes; $('#clusterMore').setAttribute('aria-expanded', yes); };
  const addMore = yes => { adding = yes; if (yes) picked = null; box.value = ''; offer([]); clusterStage(); drawOpen(); (yes ? box : $('#clusterAdd')).focus({ preventScroll: true }); };
  $('#clusterMore').addEventListener('click', () => clusterMenu($('#clusterMenu').hidden));
  $('#clusterAdd').addEventListener('click', () => addMore(!adding));
  addEventListener('pointerdown', e => { if (!e.target.closest('#clusterMenu, #clusterMore')) clusterMenu(false); if (!e.target.closest('#clusterInto')) shutInto(); }, true);
  /* Escape takes one step back at a time */
  addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    if (!$('#clusterInto').hidden) { e.preventDefault(); e.stopPropagation(); return shutInto(); }
    if (!inClusters() || large.open || peek.open) return;
    if (adding && offers.length) return;
    e.preventDefault(); e.stopPropagation();
    if (!$('#clusterMenu').hidden) { clusterMenu(false); return $('#clusterMore').focus(); }
    if (picked !== null) { picked = null; return drawOpen(); }
    if (adding && shown.list.length) return addMore(false);
    if (shown) return listClusters();
    shutCluster(); backTo('#clustersOpen');
  }, true);
  const pickedOne = () => { const o = shown.list.find(x => x.id === picked); return { id: o.id, name: o.name, album: o.album }; };
  $('#clusterNext').addEventListener('click', () => { const o = pickedOne(); picked = null; attempt(bring(o, true)); });
  $('#clusterDrop').addEventListener('click', () => { const o = pickedOne(); picked = null; attempt(alter(shown, [], [o])); $('#clusterBack').focus({ preventScroll: true }); });
  $('#bigInto').addEventListener('click', () => { const id = idOf(now); if (id === undefined) return say(`${now.name} isn’t on the map, so they can’t join a cluster.`); const real = !STAND_IN.test(song); chooseInto({ id, name: now.name, album: now.album || '', ...(real ? { songs: [song], from: { [song]: (({ album, seconds }) => ({ album, seconds }))(soughtOf(now, song, wanted1)) } } : {}) }, real ? `“${song}”` : now.name); });
  $('#albumInto').addEventListener('click', () => { const { who } = disc, { o, i } = subject(), whole = i === null && o.kind !== 'S', one = songsOf(o)[i || 0], title = whole ? o.title : one.full, album1 = { id: who.id, name: who.name, album: o.title }; attempt((async () => chooseInto({ ...album1, ...(whole ? await wholeDisc(o) : { songs: [title], from: { [title]: { album: o.kind === 'S' ? '' : o.title, seconds: one.seconds || null } } }) }, `“${title}”`))()); });
  $('#toCluster').addEventListener('click', () => {
    const t = sky.chosen; if (!t || !t.name) return;
    attempt((async () => { await sky.openBook(); const o = sky.book.find(x => x.id === t.id); chooseInto({ id: t.id, name: t.name, album: o ? o.album || '' : '' }, t.name); })());
  });
  new ResizeObserver(() => { if (shown) drawOpen(); }).observe($('#clusters'));
  sky.went = p => { showGenres(p); say(hereIs(p)); };
  $('#genreBack').addEventListener('click', () => { visit(wider(level)); $('#genresClose').focus({ preventScroll: true }); });
  $('#genresClose').addEventListener('click', () => { shutGenres(); $('#cloud').focus({ preventScroll: true }); });
  $('#effectsOpen').addEventListener('click', () => { effects($('#effects').hidden); if (!$('#effects').hidden) say('Drag the slider to join similar clouds.'); });
  /* ---------- Settings ---------- */

  const settings = $('#settings'), note1 = text => { $('#settingsSay').textContent = text; }, tellVolume = () => { $('#volume').value = sound.volume; $('#volume').style.setProperty('--at', sound.volume + '%'); $('#volumeSays').textContent = sound.volume + ' percent'; };
  const wentAt = s => new Date(s * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  const dayName = d => new Date(d + 'T12:00').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }), madeOn = s => new Date(s * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  /* what goes wrong is said here, as the settings cover everything else */
  const setting = (work, sorry = 'That didn’t work. Try again in a moment.') => Promise.resolve().then(() => { note1(''); return work(); }).catch(e => note1(e.word === 'gone' ? 'The app’s server doesn’t answer.' : e.word === 'notSaved' ? 'That can’t be saved on this computer right now.' : sorry));
  const row = (name, note, word, press) => { const b = make('button', { type: 'button', className: 'pill', textContent: word }); b.setAttribute('aria-label', `${word}: ${name}`); b.addEventListener('click', press); return make('li', {}, make('b', { textContent: name }), make('i', { textContent: note }), b); };
  const copy = (from, b) => navigator.clipboard.writeText($(from).textContent).then(() => { b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy'; }, 2000); }, () => { getSelection().selectAllChildren($(from)); note1('Press Ctrl and C to copy it.'); });
  let newKey = '';
  const showKey = (key, name = '') => { newKey = name; $('#doorKey').textContent = key; $('#doorShown').hidden = $('#doorOnce').hidden = !key; };
  function drawDoor({ on, taken, keys }) {
    letIn(on); $('#doorTaken').hidden = !taken;
    $('#doorKeys').replaceChildren(...keys.map(k => row(k.name, madeOn(k.made), 'Remove', () => setting(async () => { drawDoor(await CORE.agents({ do: 'remove', name: k.name })); if (k.name === newKey) showKey(''); note1(`The key of ${k.name} no longer works.`); $('#doorName').focus({ preventScroll: true }); }))));
  }
  const drawServer = () => { const s = CORE.kept.server; $('#serverAt').value = s ? s.address : ''; $('#serverKey').value = ''; $('#serverKey').placeholder = s ? 'Key (kept, not shown)' : 'Key'; $('#serverDrop').hidden = !s; };
  const drawSpeech = () => { $('#speechAt').value = CORE.kept.speech || ''; $('#speechDrop').hidden = !CORE.kept.speech; };
  /* While the settings are open, it looks again until Claude is ready */
  let askedClaude = 0, signing = '';
  /* '' = nothing to do, offered = a button starts it, open = the address is there, and the code is waited for */
  function signIn(step) { if (signing !== step && step !== 'open') { $('#claudeCodeIs').value = ''; $('#claudePage').removeAttribute('href'); } signing = step; $('#claudeSignIn').hidden = step !== 'offered'; $('#claudeSigning').hidden = step !== 'open'; }
  async function drawClaude() {
    const mine = ++askedClaude, use = CORE.kept.choices.claude === true, show = (says, code = '') => { $('#claudeSays').textContent = says; $('#claudeSays').hidden = !says; $('#claudeCode').textContent = code; $('#claudeType').hidden = !code; };
    $('#claudeSwitch').textContent = use ? 'Stop using Claude' : 'Use Claude'; if (!use) { signIn(''); return show(''); }
    show($('#claudeSays').textContent || 'Looking for Claude Code…', $('#claudeCode').textContent);
    const how = await lookForClaude(); if (mine !== askedClaude || !settings.open) return;
    if (how && !how.on) { CORE.kept.choices.claude = false; return drawClaude(); }
    if (claude) { signIn(''); $('#claudeSetUp').hidden = true; return show('Claude is ready. Type what you feel like hearing.'); }
    /* it can be busy with the sign-in itself, or miss one question */
    if (signing === 'open' && (!how || how.state === 'away')) show('Signing in…'); else if (!how || how.state !== 'looking') signIn(how && how.state === 'signedOut' ? signing || 'offered' : '');
    if (signing === 'open' && (!how || how.state === 'away')) { /* said above */ }
    else if (how && how.state === 'signedOut') show('Claude Code isn’t signed in yet. Sign in here, or type this in a terminal.', how.signIn);
    else if (how && how.state === 'missing') show('Claude Code isn’t on this computer. code.claude.com/docs/en/setup says how to install it.');
    else if (how && how.state === 'looking') show('Looking for Claude Code…');
    else if (!how) show('The app’s server doesn’t answer.');
    else show('The part that starts Claude Code isn’t running. Type this in the app’s folder app/web.', 'docker compose --profile claude up -d --build');
    setTimeout(() => { if (mine === askedClaude && settings.open) drawClaude(); }, 3000);
  }
  function drawDays(days) {
    $('#daysSay').textContent = days.length ? 'This brings back your artists, queue and choices as they were at the end of that day. You can undo it here.' : 'There is no earlier day yet. One copy is kept for each of the last seven days you use the app.';
    $('#days').replaceChildren(...days.map(d => row(d.startsWith('before-') ? 'Undo going back' : dayName(d), d.startsWith('before-') ? wentAt(+d.slice(7)) : '', 'Go back', () => setting(() => CORE.goBack(d)))));
  }
  function openSettings() {
    if (peek.open) peek.close();
    note1(''); showKey(''); tellVolume(); drawServer(); drawSpeech(); drawThoughts(); $('#doorAt').textContent = CORE.door; $('#claudeSays').textContent = $('#claudeCode').textContent = ''; settings.showModal(); settings.scrollTop = 0; drawClaude();
    setting(async () => { drawDoor(await CORE.agents({ do: 'door' })); drawDays(await CORE.days()); });
  }
  $('#settingsOpen').addEventListener('click', openSettings);
  $('#settingsClose').addEventListener('click', () => settings.close());
  settings.addEventListener('click', e => { if (e.target === settings) settings.close(); });
  settings.addEventListener('close', () => { showKey(''); $('#serverKey').value = ''; backTo('#settingsOpen'); });
  $('#volume').addEventListener('input', () => { sound.volume = +$('#volume').value; tellVolume(); });
  $('#volume').addEventListener('change', () => save({ volume: sound.volume }));
  $('#claudeSwitch').addEventListener('click', () => setting(async () => {
    const before = CORE.kept.choices, use = before.claude !== true;
    try { await CORE.keep({ choices: { ...before, claude: use } }); } catch (e) { CORE.kept.choices = before; throw e; }
    if (!use && thinking) thinking.abort(); lookForClaude(); drawClaude();
  }));
  $('#claudeCopy').addEventListener('click', e => copy('#claudeCode', e.currentTarget));
  const waitOn = async (b, word, work) => { const was = b.textContent; b.textContent = word; b.disabled = true; try { return await work(); } finally { b.textContent = was; b.disabled = false; } };
  $('#claudeSignIn').addEventListener('click', e => { const b = e.currentTarget; setting(() => waitOn(b, 'One moment…', async () => { $('#claudePage').href = await CORE.claude({ do: 'signIn' }); signIn('open'); $('#claudePage').focus({ preventScroll: true }); $('#claudeSigning').scrollIntoView({ block: 'nearest' }); }), 'The sign-in didn’t start. Try again in a moment.'); });
  $('#claudeSigning').addEventListener('submit', e => { e.preventDefault(); const code = $('#claudeCodeIs').value.trim(); if (!code) return void $('#claudeCodeIs').focus(); setting(() => waitOn($('#claudeFinish'), 'One moment…', async () => {
    if (await CORE.claude({ do: 'code', code })) { signIn(''); return drawClaude(); }
    /* a code works once, so it takes a new page too */
    signIn('offered'); note1('That code didn’t work. Sign in again to get a new one.'); $('#claudeSignIn').focus({ preventScroll: true });
  })); });
  $('#claudeSetUp').addEventListener('click', () => { openSettings(); $('#claudeTitle').parentElement.scrollIntoView({ block: 'start' }); $('#claudeSwitch').focus({ preventScroll: true }); });
  const drawThoughts = () => { $('#thoughtsSwitch').textContent = thinksAloud() ? 'Don’t show it' : 'Show it'; };
  /* not :hover, which stays on a box that was hidden under the pointer */
  $('#thoughts').addEventListener('pointermove', () => { pointedAt = performance.now(); }, { passive: true });
  $('#thoughtsClose').addEventListener('click', () => { closedAt = latest; forget(); $('#words').focus({ preventScroll: true }); });
  $('#thoughtsSwitch').addEventListener('click', () => setting(async () => {
    const before = CORE.kept.choices;
    try { await CORE.keep({ choices: { ...before, thoughts: !thinksAloud() } }); } catch (e) { CORE.kept.choices = before; throw e; }
    if (!thinksAloud()) forget(); drawThoughts();
  }));
  $('#doorSwitch').addEventListener('click', () => setting(async () => { const on = !guests1; try { drawDoor(await CORE.agents({ do: 'switch', on })); } catch (e) { drawDoor(await CORE.agents({ do: 'door' })); throw e; } note1(!$('#doorTaken').hidden ? '' : on ? 'Agents with a key can now use the app.' : 'No agent can use the app now.'); }));
  $('#doorNew').addEventListener('submit', e => { e.preventDefault(); setting(async () => { const { key, door } = await CORE.agents({ do: 'key', name: $('#doorName').value }); drawDoor(door); $('#doorName').value = ''; showKey(key, door.keys.at(-1).name); $('#doorShown').scrollIntoView({ block: 'nearest' }); }, 'There are twenty keys already. Remove one first.'); });
  $('#doorAtCopy').addEventListener('click', e => copy('#doorAt', e.currentTarget));
  $('#doorKeyCopy').addEventListener('click', e => copy('#doorKey', e.currentTarget));
  const useServer = async server => { const before = CORE.kept.server; try { await CORE.keep({ server }); } catch (e) { CORE.kept.server = before; throw e; } if (server) server.key = ''; drawServer(); };
  $('#serverForm').addEventListener('submit', e => { e.preventDefault(); setting(async () => { await useServer({ address: $('#serverAt').value.trim(), key: $('#serverKey').value.trim() }); note1('Saved. The next song comes through your server.'); }, 'That needs the server’s whole address, starting with http, and its key.'); });
  $('#serverDrop').addEventListener('click', () => setting(async () => { await useServer(null); note1('Removed. The app finds songs itself.'); $('#serverAt').focus({ preventScroll: true }); }));
  const useSpeech = async speech => { const before = CORE.kept.speech; try { await CORE.keep({ speech }); } catch (e) { CORE.kept.speech = before; throw e; } drawSpeech(); return lookForModel(); };
  $('#speechForm').addEventListener('submit', e => { e.preventDefault(); setting(async () => {
    const there = await useSpeech($('#speechAt').value.trim());
    note1(!ears ? 'Saved, but there is no way to a microphone here.' : refusedMic ? 'Saved. Allow the microphone for this page, and open it again.' : there ? 'Saved. The microphone is beside the search field.' : 'Saved, but nothing answers there yet. The microphone shows once it does.');
  }, 'That needs the whole address of the speech model, starting with http.'); });
  $('#speechDrop').addEventListener('click', () => setting(async () => { await useSpeech(null); note1('Removed. The microphone is gone.'); $('#speechAt').focus({ preventScroll: true }); }));
  $('#downloadsOpen').addEventListener('click', () => showDownloads($('#downloads').hidden));
  $('#downloadsClose').addEventListener('click', () => { showDownloads(false); backTo('#downloadsOpen'); });
  $('#bigGet').addEventListener('click', () => attempt(downloadDo({})));
  $('#bigWrong').addEventListener('click', () => attempt(wrongSong()));
  $('#effectsClose').addEventListener('click', () => { effects(false); backTo('#effectsOpen'); });
  $('#alike').addEventListener('input', loosen);
  $('#alike').addEventListener('pointerdown', () => { if (!sky.out) sky.fit(); });
  $('#gravity').addEventListener('click', () => bend(!sky.gravity));
  $('#uncharted').addEventListener('click', () => { unchart(!sky.uncharted); say(sky.uncharted ? SHOWN_AGAIN : HIDDEN_NOW); });
  if (CORE.kept.unchartedHidden) unchart(false);
  if (CORE.kept.choices.gravity === false) bend(false);
  if (CORE.kept.choices.wormholes === false) tunnels(false);
  $('#tunnels').addEventListener('click', () => tunnels(!threads.wormholes));
  $('#playRoute').addEventListener('click', () => { playRoute(); });
  $('#routeClose').addEventListener('click', () => { clearRoute(); say('Route cleared.'); $('#cloud').focus({ preventScroll: true }); });
  $('#routeTo').addEventListener('click', async () => { const c = sky.chosen; if (!c) return; await sky.openBook(); const to = sky.book.find(o => o.id === c.id); if (to) showRoute({ to: to.name }).catch(e => say(e.message)); else say(`${c.name} isn’t well known enough for me to find a route.`); });
  new ResizeObserver(shelve).observe($('#cloud'));
  $('#drag').addEventListener('click', e => {
    const b = e.currentTarget, yes = cloud.moves = !cloud.moves, text = yes ? 'Dragging moves the galaxy. Press to turn it instead' : 'Dragging turns the galaxy. Press to move it instead';
    b.classList.toggle('moves', yes); b.title = text; b.setAttribute('aria-label', text); say(yes ? 'Dragging now moves the galaxy.' : 'Dragging now turns the galaxy.');
  });
  $('#pick').addEventListener('click', async () => { const c = sky.chosen; if (!c) return; await sky.openBook(); const o = sky.book.find(x => x.id === c.id); bring({ id: c.id, name: c.name, album: o && o.album }); });
  $('#view').addEventListener('click', () => cloud.go(!$('#cloud').classList.contains('sky')));
  $('#keep').addEventListener('click', async () => { const c = sky.chosen; if (!c) return; await sky.openBook(); const o = sky.book.find(x => x.id === c.id); await flip({ id: c.id, name: c.name, album: o ? o.album : '' }); });

  /* Who is picked in the sky. Checked now and then, not every frame. */
  function tell() {
    if (!$('#cloud').classList.contains('sky') || !$('#cloud').offsetWidth) return;
    if (behind) return;
    if (level && (sky.chosen || (sky.out && !sky.busy) || sky.testing)) shutGenres();
    const c = sky.chosen;
    overview(c && c.name && (silent || now.name !== c.name) && !steps ? c : null);
    $('#cloud').classList.toggle('picked', !!c);
    const word = c && c.name ? keepWord(byId(c.id)) : ''; $('#keep').hidden = !word;
    const brief = $('#cloud').offsetWidth < 600 ? word.split(' ')[0] : word; if (word && $('#keep').textContent !== brief) { $('#keep').textContent = brief; $('#keep').setAttribute('aria-label', word); }
  }
  setInterval(tell, 250);
  /* The card about whoever was tapped, unless they are the one playing */
  let viewed = null;
  async function overview(c) {
    const id = c ? c.id : null;
    if (id === viewed) return;
    viewed = id;
    $('#pop').hidden = !c; shelve();
    if (!c) return;
    const a = byId(id), band = sky.kindOf(id) === 2;
    $('#popPic').src = a ? a.pic : picOf(id, c.name); faceFor({ id, name: c.name, album: a && a.album }, true);
    $('#popName').textContent = c.name;
    $('#popKind').textContent = `${band ? 'Band' : 'Artist'}, ${lower(c.style)}${sky.isUncharted(id) ? ': no known genre' : ''}`;
    $('#popFacts').textContent = '';
    ['#pick', '#pickNext'].forEach(q => $(q).setAttribute('aria-label', `${$(q).textContent}: ${c.name}`));
    const list = await albumsOf({ id, name: c.name }), b = sky.book && sky.book.find(o => o.id === id);
    /* who stays with someone may well play them. Their songs are looked up by then */
    if (!a) setTimeout(() => { if (viewed === id) sky.openBook().then(() => { const o = sky.bookOf(id); return knownBy({ id, name: c.name, album: o && o.album }); }).then(who => CORE.songs(who)).catch(() => {}); }, 300);
    if (viewed !== id) return;
    const years = list.map(o => o.year).filter(Boolean), from = Math.min(...years), to = Math.max(...years);
    $('#popFacts').textContent = [b && b.album ? `Known for “${b.album}”.` : '', list.length ? `${list.length >= 10 ? '10 albums' : list.length === 1 ? 'One album' : list.length + ' albums'} here${years.length ? from === to ? `, ${from}` : `, ${from} to ${to}` : ''}.` : ''].filter(Boolean).join(' ');
    shelve();
  }
  $('#popClose').addEventListener('click', () => { if (disc) shutAlbums(); sky.choose(null); tell(); $('#cloud').focus({ preventScroll: true }); });
  $('#pickNext').addEventListener('click', async () => { const c = sky.chosen; if (!c) return; await sky.openBook(); const o = sky.book.find(x => x.id === c.id); attempt(bring({ id: c.id, name: c.name, album: o && o.album }, true)); });
  /* Whoever is picked gets their albums around them */
  let circled = null;
  setInterval(async () => {
    const c = $('#cloud').classList.contains('sky') ? sky.chosen : null, id = c && c.name ? c.id : null;
    if (id === circled) return;
    circled = id;
    if (id === null) return moons.set(null);
    const who = { id, name: c.name };
    if (disc && disc.who.id !== id) attempt(openAlbums(who));
    const list = await albumsOf(who);
    if (circled === id) { moons.set(id, list); findCovers(list); }
  }, 120);
  /* frames can't come faster than the screen shows them: steady times that fit a usual screen mean it is the limit */
  const atLimit = r => (r.most < r.mid * 1.15 && [60, 75, 90, 100, 120, 144, 165, 180, 240].find(n => Math.abs(1000 / r.mid / n - 1) < 0.03)) || 0;
  /* Started with --speed-test: fly somewhere and back, and say how smooth it was */
  function speedTest() {
    say('Testing the speed…');
    sky.speed(r => say(`${Math.round(r.fps)} frames a second on this device. Slowest: ${Math.round(r.slow)} ms. Up to ${many(r.dots)} dots at once.${atLimit(r) ? ` That looks like your screen’s limit: it shows ${atLimit(r)} a second.` : ''}${sky.unaided ? ' This window draws without your graphics chip.' : ` Drawn by: ${sky.chip}.`}`));
  }

  /* For any agent: MUSIC.tools is the list above, ready to hand to a model; MUSIC.do('play_artist', { artist: 'Radiohead' })
     runs one; MUSIC.ask('something calmer') does what typing it would. */
  window.MUSIC = { tools: ACTIONS, do: act, ask: hear };
  /* Nothing plays by itself. Whoever comes first is only where the agent's picks start from */
  if (!artists.length) { const a = Object.assign(samples[0], nobody(), { guest: true, want: 0, tired: 0, lean: 0 }); artists.push(a); guests.push(a); links.set(a, new Map()); cloud.invite(a, []); }
  now = artists[0]; $('#panel').classList.add('silent');
  artists.forEach(a => join(a, artists));
  refresh(); drawFold(); draw(); /* the player stays out of the way until the artist is clicked */
  say(CORE.damaged ? `What was kept on this computer couldn’t be read, so this is ${CORE.copy ? `the copy from ${new Date(CORE.copy + 'T12:00').toLocaleDateString('en-US', { day: 'numeric', month: 'long' })}.` : 'a fresh start. The old file is still there.'} ${START_LINE}` : CORE.part ? `Your corrections or what you listened to couldn’t be read. The old file is still there. ${START_LINE}` : START_LINE);
  lookAgain(); attend(); setTimeout(askAround, 3000); setInterval(gaze, 100); setTimeout(() => artists.forEach(a => faceFor({ id: idOf(a), name: a.name, album: a.album })), 1000);
  coming = comeBack().catch(e => warn(e.message)).then(queueBack).finally(() => { coming = null; keepQueue(); giveIds(); });
  if (CORE.speedTest) setTimeout(speedTest, 5000);
})();
