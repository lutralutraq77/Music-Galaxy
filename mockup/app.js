/* The mockup's agent. What to play next comes from the simple rules in this file, and nothing really plays.
   Everything an agent can do is in ACTIONS below, one list with names, descriptions and inputs. Typing, talking,
   Claude (when the page runs in claude.ai) and any other agent all go through it: see window.MUSIC at the end. */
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
  /* Your queue: songs, albums and clusters you lined up. Each is one block, and plays before the agent's own picks */
  let queue = [], byQueue = false;
  /* A run is what one artist has in a cluster when that is more than a song: an album, or a few songs. It plays inside the cluster */
  const front = () => queue.find(b => !b.run);
  const active = () => { const b = front(); return b ? b.all || null : pool; };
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
    const block = front(), running = block && block.all ? block : null, inside = active();
    const want = running ? Math.min(3, running.left, running.all.filter(a => a !== now).length) : Math.min(3, inside ? inside.length - (inside.includes(now) ? 1 : 0) : 3);
    const likely = wander(now, [now]), most = Math.max(...likely.values()) || 1;
    artists.forEach(a => { a.lean = a === now ? 1 : Math.sqrt((likely.get(a) || 0) / most); });
    plan = []; route = []; goal = null; heads = [];
    if (!running) for (const b of queue) { if (b.kind === 'cluster') break; heads.push(b.a); }
    const line = inside && inside.order ? inside : null;
    let from = now;
    const first = [...(surprise ? [surprise] : []), ...heads, ...trip, ...steady].filter((a, i, l) => a !== now && l.indexOf(a) === i);
    first.slice(0, 3).forEach(a => { plan.push(a); route.push([from, a]); from = a; });
    goal = plan[0] || null;
    while (plan.length < want) {
      const been = [now, ...plan], into = inside && !inside.includes(from);
      if (line) {
        const best = running && !running.started && from === now ? line.find(a => a !== now) : follower(line, from, been);
        if (!best) break;
        goal = goal || best; route.push([from, best]); plan.push(best); from = best; continue;
      }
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
      const been = [now, ...plan, ...later], last = been[been.length - 1], next = line ? (a => a && [a])(follower(line, last, been)) : (inside && !inside.includes(last) ? [] : [...wander(last, been)]).filter(([a]) => !been.includes(a)).sort((x, y) => y[1] - x[1])[0];
      if (!next) break;
      later.push(next[0]);
    }
    if (plan.length) route = route.slice(0, 1 + route.findIndex(([, a]) => a === plan[plan.length - 1]));
    plan.forEach((a, i) => { a.lean = Math.max(a.lean, [1, 0.8, 0.65][i]); });
  }
  /* What the agent has picked itself, to come after your queue */
  const picks = () => (front() && front().all ? [] : [...plan, ...later].filter(a => a !== surprise && !heads.includes(a)).slice(0, Math.max(3, LISTED - queue.length - (surprise ? 1 : 0))));
  /* In a cluster that plays in order: the one after this one. Coming from outside, it goes on where it left off */
  const follower = (line, from, been) => {
    const at1 = line.includes(from) ? line.indexOf(from) : line.at ?? -1;
    for (let i = 1; i <= line.length; i++) { const a = line[(at1 + i) % line.length]; if (!been.includes(a)) return a; }
    return null;
  };

  /* the song a cluster holds for this artist, while that cluster plays */
  const listed1 = a => { const l = active(); return (l && l.songs && l.songs.get(a) || [])[0] || null; };
  const albumOf = (a, title) => { const s = listed1(a); return s && s.title === title && s.album || albumAt(a, title); };
  const albumAt = (a, title) => (a.albums && a.albums[a.songs.indexOf(title)]) || a.album || 'Album not known';
  const upcoming = a => { const s = listed1(a); return s ? s.title : inTurn(a); };
  const inTurn = a => a.songs[(turn.get(a) || 0) % a.songs.length];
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
    cloud.update(now, route, far && far !== now && !links.get(now).has(far) && !trip.includes(far) ? far : null);
    const lead = front(); if (lead && lead.kind === 'cluster' && !lead.all) ready(lead);
    drawStar();
    markStep();
    letGo(false);
    const first = $('#next').getAttribute('data-first'), list = lined = [...(surprise ? [surprise] : []), ...queue, ...picks()];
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
    const start = list[0].kind ? list[0].key + '' : list[0].name;
    if (first !== start) { $('#next').setAttribute('data-first', start); $('#next').scrollLeft = 0; }
    $('#queueClear').hidden = !queue.length;
    edges();
    const word = keepWord(byId(idOf(now)) || now), b = $('#bigKeep'), mine = !/^Add/.test(word);
    b.lastElementChild.textContent = mine ? 'In your artists' : word; b.setAttribute('aria-pressed', mine); b.style.setProperty('--tone', toneOf(now).join());
    b.querySelector('path').setAttribute('d', mine ? 'M1.5 6.5l3 3 6-7' : 'M6 1.5v9M1.5 6h9');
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
    if (drop && g.to !== g.from) (g.box.id === 'clusterList' ? sortCluster : reorder)(g.from, g.to);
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
  ['#next', '#bigNext', '#clusterList'].forEach(q => {
    const box = $(q), wide = q === '#next', mine = q === '#clusterList';
    box.addEventListener('pointerdown', e => {
      const el = [...box.children].find(x => x.contains(e.target)); letGo(false); justHeld = 0;
      if (!el || e.button || !e.isPrimary || e.target.closest('.small, .out') || box.children.length < 2 || (mine && !shown)) return;
      carried = { box, el, wide, id: e.pointerId, touch: e.pointerType === 'touch', x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, from: [...box.children].indexOf(el), to: 0, roll: mine && $('#clusters').classList.contains('short') ? $('#clusters') : wide || mine ? box : $('#large'), side: wide ? 'scrollLeft' : 'scrollTop' };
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
      e.preventDefault(); e.stopPropagation(); const i = [...box.children].findIndex(x => x.contains(e.target)); if (mine) { if (shown && i >= 0 && sortCluster(i, i + by)) { const x = box.children[i + by].querySelector('.to'); x.focus({ preventScroll: true }); x.scrollIntoView({ block: 'nearest' }); } } else if (i >= 0 && reorder(i, i + by)) refocus(q, i + by);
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
    if (!now || !$('#cloud').classList.contains('sky') || steps || shown) return;
    const id = idOf(a);
    if (id !== undefined) sky.meet(id); else { sky.choose(null); sky.follow(cloud.placeOf(a), 1 / 26000); }
  }
  /* idle: the song simply ended, so leave the view alone if someone is looking around */
  function play(a, title, idle, block) {
    const from = (block && block.all) || active(), tunes = ((!block || block === 'surprise' || block.all) && from && from.songs && from.songs.get(a)) || null;
    if (title === undefined) title = tunes ? tunes[0].title : inTurn(a);
    /* choosing something else leaves the album or cluster you were in. What is still waiting in the queue stays */
    if (!block) queue = queue.filter(b => !b.started && !b.left1);
    byQueue = !!block;
    if (shown && !block && !shown.list.some(o => o.id === idOf(a))) shutCluster();
    if (now && now !== a && !(idle && performance.now() - touched < 20000)) travel(a);
    const because = now ? reason(a) : '';
    if (now !== a) {
      artists.forEach(o => { o.tired *= 0.6; o.want *= 0.6; });
      if (now) why.delete(now);
    }
    a.tired = 1; a.want = Math.min(0, a.want);
    if (surprise === a) surprise = null;
    /* playing someone on the route carries on from there; playing anyone else leaves it */
    trip = trip.includes(a) ? trip.slice(trip.indexOf(a) + 1) : block ? trip : [];
    if (a.songs.includes(title)) turn.set(a, a.songs.indexOf(title) + 1);
    if (now && block !== 'back') { past.push({ a: now, title: song, album: onAlbum }); past.splice(0, past.length - 40); }
    now = a; song = title; at = 0;
    onAlbum = block && block.kind === 'album' ? block.title : block && block.kind === 'songs' ? block.albums[block.at - 1] : block && block.kind === 'song' ? block.album : ((tunes || []).find(t => t.title === title) || {}).album || albumAt(a, title);
    if (tunes && tunes.length > 1 && title === tunes[0].title) { queue = queue.filter(b => !b.run); queue.unshift({ ...runOf(a, tunes, from.title || poolName), at: 1, started: true, run: true }); }
    const line = active(); if (line && line.includes(a)) line.at = line.indexOf(a);
    $('#nowPic').src = a.pic; $('#nowPic').style.setProperty('--tone', toneOf(a).join()); $('#glance b').textContent = song;
    $('#songName').textContent = $('#bigSong').textContent = $('#hereSong').textContent = song;
    $('#songBy').textContent = $('#bigBy').textContent = a.name;
    $('#bigPic').src = a.pic;
    refresh(); wakeWave();
    say(because ? `Playing ${a.name}. ${because}` : `Playing ${a.name}.`);
    draw();
  }
  const skip = () => nextUp();
  /* The song before this one. The one you leave waits at the front of the queue, so going on brings it back */
  let past = [], going = false, onAlbum = '';
  async function goBack() {
    if (going) return;
    const p = past.pop();
    if (!p) { at = 0; draw(); return say(`This is the first song. ${song} starts again.`); }
    going = true;
    try {
      const left = { ...songBlock(now, song, onAlbum), left1: true };
      /* someone who has left the map since is asked back */
      const a = artists.includes(p.a) ? p.a : await invite(p.a.id, p.a.name, p.a.album);
      queue.unshift(left); why.set(a, 'The song before.');
      play(a, p.title, false, 'back'); onAlbum = p.album;
    } catch (e) { past.push(p); say('I couldn’t go back to that song.'); } finally { going = false; }
  }
  /* The next song: a surprise you asked for, then your queue, then the agent's pick */
  function nextUp(idle) {
    if (surprise) return play(surprise, undefined, idle, 'surprise');
    return queue.length ? playBlock(queue[0], idle) : play(plan[0], undefined, idle);
  }

  /* ---------- The queue ---------- */

  const MOST_QUEUED = 12, FROM_CLUSTER = 8;
  let keys = 0;
  const waits = a => queue.some(b => b.a === a || (b.got && b.got.includes(a)));
  const songBlock = (a, title, album) => {
    if (!title) { title = upcoming(a); turn.set(a, a.songs.indexOf(title) + 1); }
    return { key: ++keys, kind: 'song', title, album: album || albumOf(a, title), a, songs: [title], at: 0 };
  };
  const albumBlock = (a, o) => ({ key: ++keys, kind: 'album', title: o.title, year: o.year, art: o.art, a, songs: songsOf(o).map(s => s.full), at: 0 });
  /* An album, or a few songs, by one artist in a cluster */
  function runOf(a, tunes, title) {
    const one = tunes[0].whole && tunes.every(t => t.whole && t.album === tunes[0].album), b = { key: ++keys, kind: one ? 'album' : 'songs', title: one ? tunes[0].album : title, year: tunes[0].year, a, songs: tunes.map(t => t.title), albums: tunes.map(t => t.album), at: 0 };
    /* its real cover, when there is one */
    if (one) albumsOf({ id: idOf(a), name: a.name }).then(l => { const x = sameAlbum(l, b.title); queue.forEach(q => { if (q.key === b.key && x && x.art) { q.art = x.art; refresh(); } }); }, () => {});
    return b;
  }
  async function clusterBlock(c) {
    if (!canPlay(c)) throw new Error('A cluster needs two artists, or some songs, before it can play.');
    if (c.list.length === 1) { const o = c.list[0]; return runOf(own(o.name) || await invite(o.id, o.name, o.album), tunesOf(o), c.name); }
    return { key: ++keys, kind: 'cluster', title: c.name, list: c.list.map(o => ({ ...o })), mix: !!c.mix, left: c.mix ? FROM_CLUSTER : c.list.length, songs: [], got: [] };
  }
  const songsLeft = n => `${n} ${n === 1 ? 'song' : 'songs'}`;
  const about = b => (b.kind === 'song' ? b.album : b.kind === 'album' ? `Album, ${songsLeft(b.songs.length - b.at)}${b.at ? ' left' : ''}` : b.kind === 'songs' ? `${songsLeft(b.songs.length - b.at)}${b.at ? ' left' : ''}` : `Cluster, ${inCluster(b)}${b.started ? ' left' : ''}`);
  /* with albums in it, a cluster is counted in artists */
  const inCluster = b => (b.list.some(o => tunesOf(o).length > 1) ? people(b.left) : songsLeft(b.left));
  function enqueue(b, soon) {
    if (queue.length >= MOST_QUEUED) throw new Error(`Your queue holds ${MOST_QUEUED} things. Take one out first.`);
    if (soon) { queue.unshift(b); surprise = null; } else queue.push(b);
    refresh();
    say(soon ? `“${b.title}” is up next.` : `Added “${b.title}” to your queue.`);
  }
  const unqueue = b => { queue = queue.filter(x => x !== b); };
  function move(b, to) { unqueue(b); queue.splice(clamp(to, 0, queue.length), 0, b); refresh(); }
  /* Its artists join the map shortly before a cluster's turn */
  function ready(b) {
    if (!b.busy) b.busy = (async () => {
      try {
        const ids = await Promise.all(b.list.map(numberOf)), all = await gather(b.list.map((o, i) => ({ ...o, id: ids[i] })).filter(o => o.id !== null), a => b.got.push(a), b.mix);
        if (all.length < 2) throw new Error();
        b.all = all; all.title = b.title;
      } catch (e) { unqueue(b); say(`I couldn’t play the cluster “${b.title}”.`); }
      if (queue.includes(b) || !b.all) refresh();
    })();
    return b.busy;
  }
  async function playBlock(b, idle) {
    if (b.kind === 'cluster') {
      if (!b.all) { await ready(b); if (!b.all || queue[0] !== b) return; }
      const a = plan[0]; b.left--; b.started = true;
      why.set(a, `From “${b.title}”, ${b.left ? inCluster(b) + ' to go' : 'the last song'}.`);
      if (!b.left) unqueue(b);
      return play(a, undefined, idle, b);
    }
    const title = b.songs[b.at++]; b.started = true;
    if (b.at >= b.songs.length) unqueue(b);
    why.set(b.a, b.kind === 'album' ? `Song ${b.at} of ${b.songs.length} on “${b.title}”.` : b.kind === 'songs' ? `Song ${b.at} of ${b.songs.length} from “${b.title}”.` : 'From your queue.');
    play(b.a, title, idle, b);
  }
  function playNow(b) { queue = queue.filter(x => x !== b && !x.started); surprise = null; trip = []; queue.unshift(b); refresh(); return playBlock(b); }
  /* A block in Up next. In the large player it has buttons to move it, too */
  function blockItem(b, large1) {
    const who = b.a || (b.all && plan[0]) || (b.got || [])[0], el = make('div', { className: 'block' });
    const main = songCard({ title: (b.kind === 'album' || b.kind === 'songs') && b.at ? b.songs[b.at] : b.title, album: about(b), artist: b.a ? b.a.name : b.started ? `${plan[0].name} next` : `${b.list.length} artists`, picture: b.kind === 'album' && who ? (b.art ? 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7' : moons.sleeve({ title: b.title, year: b.year }, who.id)) : who && who.pic, ...(b.quiet && who ? { color: toneOf(who) } : {}) }, `In your queue: ${b.title}. ${about(b)}${b.a ? ', by ' + b.a.name : ''}. Play now`);
    /* the cover's place on its sheet */
    if (b.art) { const im = main.querySelector('img'); im.style.background = `url(${b.art.src}) ${b.art.x / 9 * 100}% ${b.art.y / 9 * 100}% / 1000% 1000%`; }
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
    if (a === now) say(by > 0 ? `I'll come back to ${a.name} soon.` : `I'll move on from ${a.name} after this song.`);
    else say(`${by > 0 ? 'More' : 'Less'} ${a.name}.`);
  }
  function setMood(value, words) {
    mood = value;
    /* a mood can only choose if the cluster isn't playing in order */
    if (pool && pool.order) { pool.order = false; const c = clusters.find(k => k.name === poolName); if (c) { c.mix = true; saveClusters(); if (shown === c) drawClusters(); } }
    surprise = null; trip = [];
    why.clear();
    artists.forEach(a => { a.want *= 0.3; });
    refresh();
    say(`${words}`);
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
  const HEAVY = ['heavy', 'heavier', 'loud', 'louder', 'hard', 'harder', 'metal', 'energy', 'energetic', 'angry', 'fast', 'faster', 'workout', 'gym', 'party', 'upbeat', 'intense'];
  const SOFT = ['calm', 'calmer', 'soft', 'softer', 'quiet', 'quieter', 'chill', 'relax', 'relaxing', 'gentle', 'slow', 'slower', 'sleep', 'sleepy', 'mellow', 'focus', 'study', 'peaceful', 'sad'];
  const FILLER = 'a an the me my to so some something please can could you i im id would and for of music song songs artist artists band bit little by now on up in with just really very hear listen us it this that hey ok okay thanks'.split(' ');
  const DOING = 'next another pause resume surprise random different new bored anything everything everyone whole sky out all your dark light mode'.split(' ');
  const KNOWN = new Set([...LESS, ...MORE, ...GO, ...HEAVY, ...SOFT, ...FILLER, ...DOING]);

  const places = () => [...SKY_DATA.styles.filter(s => s.at), ...SKY_DATA.genres], findPlace = n => [...places(), ...sky.subs].find(s => plain(s.name) === plain(n));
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
    if (a === now || trip.includes(a) || (pool && pool.includes(a)) || waits(a)) guests.push(a);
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
    /* a newer map numbers everyone afresh: find the artists in saved clusters again by name */
    let made = null; try { made = localStorage.getItem('map'); } catch (e) {}
    if (clusters.length && made !== SKY_DATA.made) {
      const gone = [];
      for (const c of clusters) { const list = []; for (const o of c.list) { const id = await numberOf(o); if (id === null) gone.push(o.name); else list.push({ ...o, id }); } c.list = list; }
      saveClusters(); if (!$('#clusters').hidden) drawClusters();
      if (gone.length) say(`The map was made again, and ${gone.slice(0, 3).join(', ')}${gone.length > 3 ? ` and ${gone.length - 3} more` : ''} could not be found again for your clusters.`);
    }
    try { localStorage.setItem('map', SKY_DATA.made); } catch (e) {}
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
    const side = own[0].a.home, a = { id, guest: true, name, album: album || '', pin, style: styleName === 'No genre yet' ? 'the edge of the sky' : lower(styleName), home: [clamp(side[0] + (side[0] > 0 ? -0.3 : 0.3), -1, 1), clamp(side[1] + (side[1] > 0 ? -0.3 : 0.3), -1, 1)], heavy: from ? WEIGHT[from.name] ?? 0.4 : 0.4, songs: ['A song of theirs'], want: 0, tired: 0, lean: 0,
      pic: portrait(id, name) };
    const olds = guests.filter(g => g !== now && !trip.includes(g) && !(pool && pool.includes(g)) && !waits(g)).slice(0, Math.max(0, guests.length - 1));
    olds.forEach(leave);
    guests.push(a); artists.push(a); links.set(a, new Map());
    const theirs = own.map(o => [a.name, o.a.name, clamp(Math.exp(-7 * o.d), 0.15, 0.9)]);
    own.forEach((o, i) => { links.get(a).set(o.a, theirs[i][2]); links.get(o.a).set(a, theirs[i][2]); });
    cloud.invite(a, theirs, olds);
    return a;
  }
  function soonPlay(a) { enqueue(songBlock(a), true); say(`${a.name} is up next.`); }
  async function bring(found, soon) {
    if (shown && !shown.list.some(o => o.id === found.id)) shutCluster();
    const a = await invite(found.id, found.name, found.album);
    if (!soon) { why.set(a, a.guest ? `${a.style[0].toUpperCase() + a.style.slice(1)}, as you asked.` : 'You asked for them.'); play(a); }
    else soonPlay(a);
    if (steps && !steps.some(o => o.id === a.id)) clearRoute();
    if (soon) travel(a);
    return a;
  }

  /* ---------- What an agent can do ---------- */

  const NAME = { type: 'string', description: 'Name as people write it' };
  const state = () => ({ playing: { artist: now.name, title: song, paused: !on, in_favorites: inFavorites() }, up_next: [...(surprise ? [surprise] : []), ...queue, ...picks()].map(a => (a.kind ? (a.a ? a.a.name : a.title) : a.name)), queue: queue.map((b, i) => ({ position: i + 1, kind: b.kind, title: b.title, ...(b.a ? { artist: b.a.name } : {}), songs_left: b.kind === 'cluster' ? b.left : b.songs.length - b.at })), message: $('#says').textContent, your_artists: artists.filter(a => !a.guest).map(a => a.name), clusters: clusters.map(c => c.name), playing_cluster: front() && front().kind === 'cluster' && front().started ? front().title : pool ? poolName : null });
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
        for (const n of remove) { const a = own(n); if (a && a.added) { unkeep(a); done.push(`${a.name} is no longer one of your artists.`); } else not.push(a && !a.guest ? `${a.name} is one of the sample artists, so they stay.` : `${a ? a.name : n} isn’t one of your artists.`); }
        say([...done, ...not].join(' ')); return { ...state(), not_done: not };
      } },
    { name: 'play_cluster', description: 'Clusters are like playlists, but a small galaxy: up to 30 artists, each with a usual song, or with the songs and whole albums you add. “Favorites” always exists: the listener’s star button puts the song playing in it. It plays in the listed order, or mixed by likeness. make = a new one, either from the artists you name or grown around one artist; add and remove change its artists; show opens it on the map; play plays it; stop goes back to everyone; delete only when the listener asks. Leave cluster out for the one open or playing.', inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['make', 'add', 'remove', 'show', 'play', 'stop', 'delete'] }, cluster: { type: 'string', description: 'Name of the cluster' }, artists: { type: 'array', items: NAME }, song: { type: 'string', description: 'For add or remove: one song by the one artist named (default: whoever is playing)' }, album: { type: 'string', description: 'For add or remove: a whole album, or with song, the album it is on' }, around: { type: 'string', description: 'For make: grow it around this artist' }, play: { type: 'boolean', description: 'For make: also play it' }, mix: { type: 'boolean', description: 'For play or show: true = the next song is picked by likeness, false = in the listed order' }, view: { type: 'string', enum: ['alone', 'galaxy'], description: 'For show: only this cluster, or its place in the galaxy' } }, required: ['action'] }, execute: clusterDo },
    { name: 'albums', description: 'Show an artist’s albums: they circle the artist on the map like moons, and are listed below. Name an album to open its songs. Returns the albums with their years.', inputSchema: { type: 'object', properties: { artist: NAME, album: { type: 'string' } }, required: ['artist'] },
      async execute({ artist, album }) { const o = card1(await anyone(artist)), list = await openAlbums(o, album); return { artist: o.name, albums: list.map(x => ({ title: x.title, year: x.year || null, kind: KIND[x.kind] })) }; } },
    { name: 'queue', description: 'The listener’s queue plays before your own picks. An item is one song, one album (played in order) or one cluster (8 songs picked by likeness). play_next = right after this song; add = at the end; play = now. Give an artist for a song of theirs, with album for the album or with song for that song, or give a cluster. move, remove and clear change the queue, by position from 1. Only when asked.', inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['play_next', 'add', 'play', 'move', 'remove', 'clear', 'show'] }, artist: NAME, album: { type: 'string' }, song: { type: 'string' }, cluster: { type: 'string' }, position: { type: 'integer' }, to: { type: 'integer' } }, required: ['action'] }, execute: queueDo },
    { name: 'set_mood', description: 'Change the mood of what plays next. surprise picks someone unexpected.', inputSchema: { type: 'object', properties: { mood: { type: 'string', enum: ['calmer', 'heavier', 'surprise'] } }, required: ['mood'] }, execute({ mood: m }) { if (!Object.hasOwn(moods, m)) throw new Error('Moods: calmer, heavier, surprise.'); moods[m](); return state(); } },
    { name: 'find_artists', description: 'Look up well-known artists by the start of their name. Changes nothing on screen.', inputSchema: { type: 'object', properties: { name: NAME }, required: ['name'] }, async execute({ name }) { await sky.openBook(); return sky.lookUp(name, 8).map(o => ({ artist: o.name, album: o.album || null })); } },
    { name: 'show_genre', description: 'Fly the map to a genre. Allowed: ' + places().map(s => s.name).join(', ') + '. Finer sub-genres work too, such as Djent, Deathcore, Britpop, Acid house or Bachata.', inputSchema: { type: 'object', properties: { genre: { type: 'string' } }, required: ['genre'] },
      execute({ genre }) { const p = findPlace(genre); if (!p) throw new Error('Not on the map. Pick a close one from the list.'); visit(p); return { shown: p.name, artists: p.count, inside_it: inside(p).map(o => o.name) }; } },
    { name: 'show_artist', description: 'Fly the map to an artist without playing them.', inputSchema: { type: 'object', properties: { artist: NAME }, required: ['artist'] },
      async execute({ artist }) { const { mine, found } = await anyone(artist), id = found ? found.id : (SKY_DATA.mine[mine.name] || [])[3] ?? mine.id; if (id === undefined) throw new Error('They are not on the map.'); if (steps && !steps.some(o => o.id === id)) clearRoute(); cloud.go(true); shutGenres(); await goIn(id); const name = found ? found.name : mine.name; say(`Here’s ${name}.`); return { shown: name, style: sky.styleNameOf(id) }; } },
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
    { name: 'control', description: 'Pause, resume, skip to the next song, or go back to the one before.', inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['pause', 'resume', 'skip', 'back'] } }, required: ['action'] }, async execute({ action }) { if (action === 'skip') await skip(); else if (action === 'back') await goBack(); else { if (on !== (action === 'resume')) toggle(); say(on ? `Playing ${now.name}.` : 'Paused.'); } return state(); } },
    { name: 'whats_playing', description: 'What is playing, what is next and who the listener’s artists are.', inputSchema: { type: 'object', properties: {} }, execute: state }
  ];
  const act = (name, input = {}) => Promise.resolve().then(() => ACTIONS.find(o => o.name === name).execute(input));

  /* ---------- Clusters: playlists shaped like the galaxy. This browser remembers them ---------- */

  const MOST_IN = 30, MOST_CLUSTERS = 20, MOST_THINGS = 12;
  let clusters = [], shown = null, held = null, making = 0, adding = false, choosing = null, undo = null, asked = 0;
  /* What an artist is in a cluster for: nothing in particular, or songs { song, album } and whole albums { album, year, songs: [titles] } */
  const thingsOf = o => o.things || [];
  const tunesOf = o => thingsOf(o).flatMap(t => (t.songs ? t.songs.map(title => ({ title, album: t.album, year: t.year, whole: true })) : [{ title: t.song, album: t.album }]));
  const flat1 = t => plain(t) || t.toLowerCase();
  const thingName = t => (t.songs ? t.album : t.song), sameThing = (a, b) => !a.songs === !b.songs && flat1(thingName(a)) === flat1(thingName(b));
  const canPlay = c => c.list.length > 1 || (c.list.length === 1 && tunesOf(c.list[0]).length > 0);
  const text1 = t => (typeof t === 'string' ? t.slice(0, 200) : '');
  const cleanThing = t => (t && Array.isArray(t.songs) ? { album: text1(t.album), year: +t.year || 0, songs: t.songs.map(text1).filter(Boolean).slice(0, 60) } : t && { song: text1(t.song), album: text1(t.album) });
  const cleanOne = o => { const l = (Array.isArray(o.things) ? o.things : typeof o.song === 'string' ? [{ song: o.song, album: o.album }] : []).map(cleanThing).filter(t => t && thingName(t) && (!t.songs || t.songs.length)).slice(0, MOST_THINGS); return { id: o.id, name: o.name, album: text1(o.album), ...(l.length ? { things: l } : {}) }; };
  try { const l = JSON.parse(localStorage.getItem('clusters')); if (Array.isArray(l)) clusters = l.filter(c => c && typeof c.name === 'string' && Array.isArray(c.list)).slice(0, MOST_CLUSTERS + 1).map(c => ({ name: c.name.slice(0, 40), mix: c.mix === true, ...(c.star === true ? { star: true } : {}), list: c.list.filter(o => o && typeof o.name === 'string').slice(0, MOST_IN).map(cleanOne) })); } catch (e) {}
  /* Favorites is always there. The star on the player fills it */
  if (!clusters.some(c => c.star)) { const c = clusters.find(k => plain(k.name) === 'favorites') || { name: 'Favorites', mix: false, list: [] }; c.star = true; clusters = [c, ...clusters.filter(k => k !== c)]; }
  const favorites = () => clusters.find(c => c.star), ownClusters = () => clusters.filter(c => !c.star);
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
    shutAlbums();
    effects(false); cloud.go(true);
    if (threads.islands) { $('#alike').value = 0; await loosen(); }
    /* the numbers can change when the map is made again */
    const were = c.list, ids = await Promise.all(were.map(numberOf));
    if (turnNo !== making) return false;
    /* someone added in the meantime keeps their number */
    c.list = c.list.map(o => { const i = were.indexOf(o); return i < 0 ? o : { ...o, id: ids[i] }; }).filter((o, i, l) => o.id !== null && l.findIndex(x => x.id === o.id) === i);
    shown = c; choosing = null; cloud.routing = true; drawClusters();
    if (c.list.length) { const w = await web(c.list); if (turnNo !== making || shown !== c) return false; await threads.light(w, clusterRoom()); }
    else threads.light(null);
    markStep();
    return true;
  }
  /* Close the cluster on the map. It goes on playing */
  const clusterRoom = (yes = threads.solo) => (cloud.side ? { top: yes ? ($('#cloud').offsetHeight < 340 ? 50 : 100) : 60, bottom: 40, left: cloud.side } : { top: yes ? ($('#cloud').offsetWidth < 600 ? 118 : 20) : $('#cloud').offsetWidth < 760 ? $('#card').offsetHeight + 14 : 60, bottom: $('#clusters').offsetHeight + 50, left: 0 });
  /* beside the panel when there is width for it, above it when there isn't */
  /* One cluster on its own, or in its place in the galaxy */
  function alone(yes) {
    yes = !!yes && !!shown && shown.list.length > 1;
    const b = $('#clusterView'); b.textContent = yes ? 'Show in galaxy' : 'Only this cluster'; b.hidden = !shown || shown.list.length < 2;
    $('#cloud').classList.toggle('solo', yes); told = '';
    if (shown) { shelve(); threads.room = clusterRoom(yes); }
    if (threads.solo !== yes) { if (yes) sky.choose(null); threads.solo = yes; }
  }
  const inShown = id => !!shown && shown.list.some(o => o.id === id);
  /* Go to someone: while a cluster is on its own, that only picks them */
  function goIn(id) { if (threads.solo && inShown(id)) return sky.choose(id); alone(false); return sky.meet(id); }
  function shutCluster() { making++; if (shown) alone(false); const was = shown; shown = null; held = null; adding = false; choosing = null; $('#cloud').classList.remove('choosing'); $('#cloud').classList.remove('clustered'); if (was) { threads.light(null); cloud.routing = false; } $('#clusters').hidden = true; $('#clustersOpen').setAttribute('aria-expanded', false); shelve(); }
  function listClusters(who = null) {
    const was = sky.chosen || held; shutCluster(); shutAlbums(); held = was; choosing = who;
    if (steps) clearRoute();
    effects(false); cloud.go(true); $('#clusters').hidden = false; drawClusters();
  }
  /* Up to four of its artists as one little cover */
  const picOf = o => { const a = artists.find(x => idOf(x) === o.id); return a ? a.pic : sky.styleOf(o.id) === null ? '' : portrait(o.id, o.name); };
  function mosaic(c, el = make('span', { className: 'mosaic' })) {
    const l = c.list.slice(0, c.list.length < 4 ? 1 : 4); el.classList.toggle('one', l.length < 2); el.classList.toggle('star', !!c.star);
    el.replaceChildren(...l.map(o => { const src = picOf(o); return src ? make('img', { alt: '', src }) : make('i'); }));
    /* faces further away need their part of the map first */
    l.filter(o => sky.styleOf(o.id) === null).forEach(o => sky.placeOf(o.id).then(() => { const k = l.indexOf(o), src = picOf(o); if (src && el.children[k]) el.children[k].replaceWith(make('img', { alt: '', src })); }, () => {}));
    return el;
  }
  const people = n => (n === 1 ? '1 artist' : `${n} artists`), playing1 = c => !!pool && poolName === c.name;
  /* What this artist is in it for: the song you added, a sample artist's own song, or what they are known for */
  const lineOf = o => { const l = thingsOf(o); if (l.length) return l.length > 1 ? songsLeft(tunesOf(o).length) : l[0].songs ? `Album “${l[0].album}”` : l[0].song; const a = artists.find(x => !x.guest && !x.added && idOf(x) === o.id); return a ? a.songs[0] : o.album || ''; };
  const PLAY1 = `<svg viewBox="0 0 12 12" aria-hidden="true"><path d="${PLAY}"/></svg>`, PAUSE1 = `<svg viewBox="0 0 12 12" aria-hidden="true"><path d="${PAUSE}"/></svg>`;
  const playButton = (label, face, run, going) => { const b = make('button', { type: 'button', className: 'go' }, face); b.insertAdjacentHTML('beforeend', going ? PAUSE1 : PLAY1); b.setAttribute('aria-label', label); b.addEventListener('click', run); return b; };
  function drawClusters() {
    const c = shown, who = sky.chosen || held || { name: now.name }, box = $('#clusterList'), at = box.scrollTop, of = c ? c.name : '', same = box.dataset.of === of;
    shutGenres(); letGo(false); $('#clusters').hidden = false; $('#clustersOpen').setAttribute('aria-expanded', true);
    ['#clusterHead', '#clusterDo', '#clusterEnd', '#clusterBack'].forEach(q => { $(q).hidden = !c; }); $('#clusterStart').hidden = !!c;
    $('#clusters').classList.toggle('open', !!c); $('#cloud').classList.toggle('clustered', !!c); $('#cloud').classList.toggle('choosing', !!choosing);
    $('#clusterTitle').textContent = c ? 'Cluster' : choosing ? `Add ${choosing.thing ? `“${thingName(choosing.thing)}”` : choosing.name} to` : 'Clusters';
    $('#clusterFresh').hidden = !!choosing; $('#clusterNew').classList.toggle('dark', !!choosing); $('#clusterNew').textContent = choosing ? 'New cluster' : `Start from ${who.name}`;
    alone(threads.solo);
    if (c) {
      mosaic(c, $('#clusterArt')); $('#clusterName').value = c.name;
      $('#clusterMeta').textContent = c.list.length ? `${people(c.list.length)}, ${c.list.some(o => tunesOf(o).length > 1) ? songsLeft(c.list.reduce((n, o) => n + (tunesOf(o).length || 1), 0)) + ', ' : ''}${c.mix ? 'mixed by likeness' : 'in this order'}` : 'Empty so far';
      $('#clusterPlay').textContent = playing1(c) ? 'Stop' : 'Play'; $('#clusterPlay').disabled = $('#clusterQueue').disabled = !canPlay(c); $('#clusterDelete').hidden = !!c.star;
      $('#clusterMix').setAttribute('aria-pressed', !!c.mix); $('#clusterMix').hidden = c.list.length < 3;
      $('#clusterMore button').setAttribute('aria-expanded', adding);
    }
    const back = undo && (undo.c === c || (undo.whole && !c && !choosing));
    if (back) { const b = make('button', { type: 'button', className: 'pill', textContent: 'Undo' }); b.setAttribute('aria-label', `Put back ${undo.name}`); b.addEventListener('click', () => { const u = undo; undo = null; attempt(u.run()); }); $('#clusterNote').replaceChildren(make('span', { textContent: `${undo.name} ${undo.whole ? 'deleted' : 'taken out'}` }), Object.assign(make('span', {}, b), { id: 'clusterUndo' })); } else $('#clusterNote').replaceChildren();
    box.dataset.of = of; box.setAttribute('aria-label', c ? `Artists in ${c.name}. Alt and an arrow key moves one` : 'Your clusters');
    const none = text => [make('li', { className: 'none', textContent: text })];
    box.replaceChildren(...(c ? (c.list.length ? c.list.map((o, i) => row1(c, o, i)) : none(c.star ? 'Nothing here yet. The star on the player saves the song that is playing.' : 'Nobody in it yet. Type a name above, or tap an artist on the map.'))
      : [...clusters.map(card2), ...(choosing || ownClusters().length ? [] : none('A cluster is a playlist you can see on the map. Start an empty one and add who you like, or start from an artist to fill it with others like them.'))]));
    box.scrollTop = same ? at : 0;
    $('#clusterAdd').hidden = !c || !adding; $('#clusters').classList.toggle('adding', !!c && adding);
    if (c && adding) offerAdds();
    editWord(); shelve(); if (threads.lit) threads.room = clusterRoom();
    if (c) markStep();
  }
  /* One of your clusters: its cover plays it, the rest opens it */
  function card2(k) {
    const li = make('li', { className: 'k' }), to = make('button', { type: 'button', className: 'to' }, make('b', { textContent: k.name }), make('i', { textContent: choosing && k.list.some(o => o.id === choosing.id && (!choosing.thing || thingsOf(o).some(t => sameThing(t, choosing.thing)))) ? 'already in' : k.list.length ? people(k.list.length) : 'Empty so far' }));
    if (choosing) { to.prepend(mosaic(k)); to.setAttribute('aria-label', `Add ${choosing.thing ? thingName(choosing.thing) : choosing.name} to ${k.name}`); to.addEventListener('click', () => putIn(k)); li.append(to); return li; }
    to.setAttribute('aria-label', `${k.name}, ${people(k.list.length)}. Open`); to.addEventListener('click', () => attempt(showCluster(k).then(ok => ok && say(k.list.length ? `${k.name}: ${people(k.list.length)}.` : `${k.name} is empty so far.`))));
    const go = playButton(`${playing1(k) ? 'Stop' : 'Play'} ${k.name}`, mosaic(k), () => { if (playing1(k)) { endCluster(); refresh(); say('Back to everyone.'); } else attempt(playCluster(k).then(() => { if (!shown && !$('#clusters').hidden) drawClusters(); })); }, playing1(k));
    go.disabled = !canPlay(k); li.classList.toggle('star', !!k.star); li.classList.toggle('on', playing1(k)); li.append(go, to); return li;
  }
  /* One artist in the open cluster: the portrait plays from here, the name goes to them, and the row can be dragged */
  const CROSS = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 2l8 8M10 2 2 10"/></svg>';
  function row1(c, o, i) {
    const li = make('li', { className: 'in' }), src = picOf(o), im = src ? make('img', { alt: '', src }) : make('i'), text = lineOf(o); li.dataset.id = o.id;
    if (!src) sky.placeOf(o.id).then(() => { const s = picOf(o); if (s) im.replaceWith(make('img', { alt: '', src: s })); }, () => {});
    const to = make('button', { type: 'button', className: 'to' }, make('b', { textContent: o.name }), ...(text ? [make('i', { textContent: text })] : [])); to.setAttribute('aria-label', `Go to ${o.name}`); to.addEventListener('click', () => goIn(o.id));
    const go = playButton(`Play ${c.name} from ${o.name}`, im, () => attempt(playCluster(c, false, o.id))); go.disabled = !canPlay(c);
    const grip = make('span', { className: 'grip' }); grip.innerHTML = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M4 2v.01M8 2v.01M4 6v.01M8 6v.01M4 10v.01M8 10v.01"/></svg>';
    li.append(go, to, cross(c, o), ...(c.list.length > 1 ? [grip] : []));
    /* more than one thing by them: each on a line of its own, with its own cross */
    if (thingsOf(o).length > 1) li.append(make('ul', { className: 'things' }, ...thingsOf(o).map(t => {
      const x = make('button', { type: 'button', className: 'out', innerHTML: CROSS }); x.setAttribute('aria-label', `Take “${thingName(t)}” out`);
      x.addEventListener('click', () => attempt((async () => { const before = c.list; c.list = c.list.map(y => (y.id === o.id ? { ...y, things: thingsOf(y).filter(z => !sameThing(z, t)) } : y)); undo = { c, name: `“${thingName(t)}”`, run: async () => { c.list = before; await settle(c); say(`“${thingName(t)}” is back in “${c.name}”.`); } }; await settle(c); say(`“${thingName(t)}” taken out of “${c.name}”.`); if ($('#clusterUndo')) $('#clusterUndo button').focus({ preventScroll: true }); })()));
      return make('li', {}, make('span', { textContent: thingName(t) }), ...(t.songs ? [make('i', { textContent: `Album, ${songsLeft(t.songs.length)}` })] : []), x);
    })));
    return li;
  }
  /* A row dropped somewhere else */
  function sortCluster(from, to) {
    const c = shown; if (!c) return null; to = clamp(to, 0, c.list.length - 1); if (from === to || !c.list[from]) return null;
    const [o] = c.list.splice(from, 1); c.list.splice(to, 0, o); undo = null; saveClusters();
    if (playing1(c)) attempt(playCluster(c, true)); drawClusters(); say(`${o.name} is now number ${to + 1} in “${c.name}”.`); return o;
  }
  /* In order, or by likeness */
  function mixCluster(c, yes) { c.mix = yes; saveClusters(); if (playing1(c)) { pool.order = !yes; refresh(); } drawClusters(); say(yes ? `“${c.name}” picks each next song by likeness.` : `“${c.name}” plays in order.`); }
  /* The cross on a name takes them out, and it can be undone */
  function cross(c, o) {
    const b = make('button', { type: 'button', className: 'out' }); b.innerHTML = CROSS; b.setAttribute('aria-label', `Take ${o.name} out`);
    b.addEventListener('click', () => attempt((async () => { await change(c, [], [o]); say(`${o.name} taken out of “${c.name}”.`); if (shown === c && document.activeElement === document.body && $('#clusterUndo')) $('#clusterUndo button').focus({ preventScroll: true }); })()));
    return b;
  }
  /* The box to add artists: type a name, or tap someone like the ones already in it. It stays open to add more */
  function openAdd(yes) {
    adding = yes; $('#clusterFind').value = ''; $('#clusterIdeas').replaceChildren(); drawClusters();
    if (yes) $('#clusterFind').focus({ preventScroll: true }); else $('#clusterMore button').focus({ preventScroll: true });
  }
  async function offerAdds() {
    const c = shown, turnNo = ++asked, text = $('#clusterFind').value.trim(), free = o => o.id !== undefined && !c.list.some(x => x.id === o.id), put = (l, note) => {
      if (turnNo !== asked || shown !== c) return;
      const seen = new Set();
      $('#clusterIdeas').replaceChildren(...(l.length ? l.filter(o => !seen.has(o.id) && seen.add(o.id)).slice(0, 8).map(o => { const b = make('button', { type: 'button' }, make('b', { textContent: `+ ${o.name}` })); b.setAttribute('aria-label', `Add ${o.name}`); b.addEventListener('click', () => addOne(o)); return make('li', {}, b); }) : [make('li', { className: 'none', textContent: note })]));
      $('#clusterIdeas').scrollLeft = 0; shelve();
    };
    if (c.list.length >= MOST_IN) return put([], `Full: a cluster holds ${MOST_IN} artists.`);
    await sky.openBook();
    if (turnNo !== asked) return;
    if (text) return put([...artists.filter(a => !a.guest && plain(a.name).startsWith(plain(text))).map(a => ({ id: idOf(a), name: a.name, album: a.album || '' })), ...sky.lookUp(text, 12)].filter(free), 'No one by that name, or they are already in it.');
    if (!c.list.length) return put([now, ...artists.filter(a => !a.guest && a !== now)].map(a => ({ id: idOf(a), name: a.name, album: a.album || '' })).filter(free), 'Type a name.');
    /* a few like each of the last three to join, taking turns */
    const near = await Promise.all(c.list.slice(-3).reverse().map(o => sky.around(o.id, 12))), mixed = [];
    for (let i = 0; i < 12; i++) near.forEach(l => { if (l[i]) mixed.push(l[i]); });
    put(mixed.filter(free), 'Type a name.');
  }
  async function addOne(o) {
    const c = shown; if (!c) return;
    $('#clusterFind').value = ''; $('#clusterFind').focus({ preventScroll: true });
    await attempt((async () => { const not = await change(c, [{ id: o.id, name: o.name, album: o.album || '' }], []); say(not.join(' ') || `${o.name} added to “${c.name}”.`); })());
  }
  /* From an artist's pop-up into any cluster, without leaving where you are */
  function putIn(c) {
    if (!choosing) return;
    const { thing, ...o } = choosing, done1 = addThing(c, o, thing);
    if (!done1.ok) return say(done1.text);
    undo = null; shutCluster(); attempt(settle(c)); say(done1.text); $(thing ? '#albumsOpen' : '#toCluster').focus({ preventScroll: true });
  }
  /* Adds an artist, or a song or album by them. Someone who is already in it gets the song or album added to theirs */
  function addThing(c, o, thing) {
    const has = c.list.find(x => x.id === o.id), had = has ? thingsOf(has) : [], what = thing ? `“${thingName(thing)}”` : o.name, no = text => ({ ok: false, text });
    if (has && (!thing || had.some(t => sameThing(t, thing) || (t.songs && thing.song && t.songs.some(n => flat1(n) === flat1(thing.song)))))) return no(`${what} is already in “${c.name}”.`);
    if (!has && c.list.length >= MOST_IN) return no(`No room for ${o.name}: a cluster holds ${MOST_IN} artists.`);
    if (had.length >= MOST_THINGS) return no(`No room for ${what}: a cluster holds ${MOST_THINGS} songs or albums by one artist.`);
    /* an album takes the place of the songs from it that were in already */
    const rest = thing && thing.songs ? had.filter(t => t.songs || !thing.songs.some(n => flat1(n) === flat1(t.song))) : had, one = { ...(has || o), ...(thing ? { things: [...rest, thing] } : {}) };
    c.list = has ? c.list.map(x => (x === has ? one : x)) : [...c.list, one];
    return { ok: true, text: `${what} added to “${c.name}”.` };
  }
  const albumThing = x => (x.kind === 'S' ? { song: x.title, album: x.title } : { album: x.title, year: x.year || 0, songs: songsOf(x).map(n => n.full) });
  /* After a change: remember it, and bring what plays and what shows up to date */
  async function settle(c) {
    saveClusters();
    if (playing1(c)) { if (c.list.length > 1) await playCluster(c, true); else endCluster(); }
    if (shown === c) await showCluster(c); else if (!shown && !$('#clusters').hidden) drawClusters();
    refresh();
  }

  /* ---------- Favorites: the star saves the song that is playing ---------- */

  const inFavorites = () => { const id = idOf(now), o = id !== undefined && favorites().list.find(x => x.id === id); return !!o && tunesOf(o).some(t => t.title === song); };
  function drawStar() {
    const yes = inFavorites(), c = favorites().name;
    document.querySelectorAll('.fav').forEach(b => { b.setAttribute('aria-pressed', yes); b.setAttribute('aria-label', yes ? `Take ${song} out of ${c}` : `Add ${song} to ${c}`); b.title = yes ? `In ${c}` : `Add to ${c}`; });
  }
  async function favorite(yes = !inFavorites()) {
    const c = favorites(), id = idOf(now), title = song;
    if (id === undefined) throw new Error(`${now.name} isn’t on the map, so their songs can’t join a cluster.`);
    if (yes === inFavorites()) return say(yes ? `“${title}” is already in “${c.name}”.` : `“${title}” isn’t in “${c.name}”.`);
    undo = null;
    if (yes) {
      const added = addThing(c, { id, name: now.name, album: now.album || '' }, { song: title, album: /^Album not known$/.test(onAlbum) ? '' : onAlbum });
      if (!added.ok) return say(added.text);
      await settle(c); return say(added.text);
    }
    /* out of an album: the rest of the album stays, song by song */
    c.list = c.list.map(o => (o.id !== id ? o : { ...o, things: thingsOf(o).flatMap(t => (t.songs ? (t.songs.includes(title) ? t.songs.filter(n => n !== title).map(n => ({ song: n, album: t.album })) : [t]) : t.song === title ? [] : [t])) })).filter(o => o.id !== id || o.things.length);
    /* taking out the last song by the artist playing doesn't cut the song off */
    if (playing1(c) && !c.list.some(o => o.id === id)) {
      if (c.list.length < 2) endCluster();
      else { const l = pool, k = l.indexOf(now); pool = Object.assign(l.filter(a => a !== now), { order: l.order, songs: l.songs, at: k - 1 }); byQueue = true; }
      saveClusters(); if (shown === c) await showCluster(c); refresh();
    } else await settle(c);
    say(`“${title}” taken out of “${c.name}”.`);
  }
  /* The one button that adds whoever is picked to the open cluster, or takes them out */
  const target = () => { const c = sky.chosen; return c && c.name ? c : held && held.name ? held : null; };
  function editWord() {
    const b = $('#clusterEdit'), t = shown && target(), word = !t ? '' : shown.list.some(o => o.id === t.id) ? `Remove ${t.name}` : `Add ${t.name}`;
    /* the pop-up has its own button for whoever it is about */
    const pop = $('#toCluster'), its = shown && sky.chosen && word ? (word.startsWith('Add') ? 'Add to cluster' : 'Take out') : 'Add to cluster';
    if (pop.textContent !== its) { pop.textContent = its; pop.setAttribute('aria-label', its === 'Take out' ? 'Take out of the cluster' : its); }
    b.hidden = !word || (viewed !== null && t.id === viewed); if (b.textContent !== word) b.textContent = word;
  }
  async function change(c, add, drop) {
    const not = [], before = c.list.slice(), gone = drop.filter(o => c.list.some(x => x.id === o.id));
    add.forEach(({ thing, ...o }) => { if (thing) { const did = addThing(c, o, thing); if (!did.ok) not.push(did.text); } else if (c.list.some(x => x.id === o.id)) not.push(`${o.name} is already in it.`); else if (c.list.length >= MOST_IN) not.push(`No room for ${o.name}: a cluster holds ${MOST_IN}.`); else c.list.push(o); });
    drop.forEach(o => { if (!c.list.some(x => x.id === o.id)) not.push(`${o.name} isn’t in it.`); c.list = c.list.filter(x => x.id !== o.id); });
    undo = gone.length ? { c, name: gone.length > 1 ? `${gone.length} artists` : gone[0].name, run: async () => { const back = before.filter(o => gone.some(x => x.id === o.id)), not = await change(c, back, []), place = o => { const i = before.findIndex(x => x.id === o.id); return i < 0 ? 999 : i; }; c.list.sort((x, y) => place(x) - place(y)); saveClusters(); if (playing1(c)) await playCluster(c, true); if (shown === c) drawClusters(); say(not.join(' ') || `${inWords(back.map(o => o.name))} ${back.length > 1 ? 'are' : 'is'} back in “${c.name}”.`); } } : null;
    saveClusters(); held = null;
    if (pool && poolName === c.name) { if (c.list.length > 1) await playCluster(c, true); else endCluster(); }
    await showCluster(c); refresh();
    return not;
  }
  async function newCluster(list, name) {
    if (ownClusters().length >= MOST_CLUSTERS) throw new Error(`That’s ${MOST_CLUSTERS} clusters, the most this mockup keeps. Delete one first.`);
    const c = { name: freshName(name), list: list.filter((o, i) => list.findIndex(x => x.id === o.id) === i).slice(0, MOST_IN).map(({ thing, ...o }) => (thing ? { ...o, things: [thing] } : o)) };
    undo = null; adding = c.list.length < 2; clusters.push(c); saveClusters(); await showCluster(c); held = null; editWord();
    return c;
  }
  async function growCluster(o, name) {
    say(`Finding artists like ${o.name}…`);
    const alike = await sky.around(o.id, 7);
    return newCluster([o, ...alike.map(x => ({ id: x.id, name: x.name, album: x.album || '' }))], name || `Around ${o.name}`);
  }
  /* Its artists join your map, linked by likeness, and the next song is always picked among them */
  async function gather(list, hold, mix) {
    const w = await web(list), all = [];
    for (const o of w) { const a = await invite(o.id, o.name, o.album); all.push(a); hold(a); }
    w.forEach((o, i) => { if (i) { const a = all[i], b = all[o.up], like = clamp(Math.exp(-7 * o.d), 0.15, 0.9); if (!links.get(a).has(b)) { links.get(a).set(b, like); links.get(b).set(a, like); cloud.tie([[a.name, b.name, like]]); } } });
    all.forEach(a => join(a, all));
    /* in the order of the list, with the song each one is in it for */
    const line = list.map(o => all[w.findIndex(x => x.id === o.id)]);
    line.order = !mix; line.songs = new Map(list.map((o, i) => [line[i], tunesOf(o)]).filter(e => e[1].length));
    return line;
  }
  async function playCluster(c, quietly, from) {
    if (!canPlay(c)) throw new Error('A cluster needs two artists, or some songs, before it can play.');
    if (c.list.length === 1) { await playNow(await clusterBlock(c)); return say(`Playing “${c.name}”.`); }
    pool = [...(pool || [])];
    const hold = pool, all = await gather(c.list, a => hold.push(a), c.mix);
    trip = []; if (!quietly) queue = queue.filter(b => !b.started); surprise = null; poolName = c.name;
    if (all.includes(now)) all.at = all.indexOf(now);
    if (quietly && all.includes(now)) { pool = all; return refresh(); }
    const first = from !== undefined ? all[c.list.findIndex(o => o.id === from)] : c.mix && all.includes(now) ? now : all[0];
    const its = all.songs.get(first); pool = all; if (first === now && (!its || (its.length === 1 && its[0].title === song))) refresh(); else { why.set(first, `First from “${c.name}”.`); play(first); }
    if (shown) drawClusters(); markStep();
    /* the sky bends toward whoever plays: bring the whole cluster back into view after that, unless you moved it yourself */
    const t0 = performance.now(); setTimeout(() => { if (shown === c && touched < t0 && !sky.chosen) threads.refit(); }, 1300);
    say(`Playing the cluster “${c.name}”.`);
  }
  function endCluster() { if (pool) queue = queue.filter(b => !b.run); pool = null; poolName = ''; if (!$('#clusters').hidden) drawClusters(); }
  function deleteCluster(c) { if (c.star) throw new Error(`“${c.name}” always stays. You can take things out of it.`); if (pool && poolName === c.name) { endCluster(); refresh(); } const at = clusters.indexOf(c); clusters = clusters.filter(x => x !== c); saveClusters(); undo = { whole: true, name: `“${c.name}”`, run: async () => { if (ownClusters().length >= MOST_CLUSTERS) throw new Error(`There’s no room: ${MOST_CLUSTERS} clusters is the most.`); c.name = freshName(c.name); clusters.splice(at, 0, c); saveClusters(); await showCluster(c); say(`“${c.name}” is back.`); } }; listClusters(); say(`Deleted “${c.name}”.`); }
  async function clusterDo({ action, cluster, artists: names = [], around, play: go, view, mix, song: title, album }) {
    const tell1 = c => ({ cluster: c.name, artists: c.list.map(o => o.name), songs: c.list.filter(o => thingsOf(o).length).map(o => ({ artist: o.name, songs: tunesOf(o).map(t => t.title) })), in_order: !c.mix, playing: !!pool && poolName === c.name });
    if (action === 'make') {
      if (!around && !names.length) around = now.name;
      if (!around && names.length === 1) { around = names[0]; names = []; }
      const c = around && !names.length ? await growCluster(card1(await anyone(around)), cluster) : await newCluster(await Promise.all([...(around ? [around] : []), ...names].map(async n => card1(await anyone(n)))), cluster || `${names[0]} and others`);
      say(`“${c.name}”: ${c.list.length} artists.`);
      if (go) await playCluster(c);
      return tell1(c);
    }
    if (action === 'stop') { endCluster(); refresh(); say(`Back to everyone.`); return state(); }
    const c = cluster ? findCluster(cluster) : shown || clusters.find(k => pool && k.name === poolName) || (ownClusters().length === 1 ? ownClusters()[0] : null);
    if (!c) throw new Error(cluster ? `No cluster called “${cluster}”.` : clusters.length ? `Which cluster? There’s ${inWords(clusters.map(k => k.name))}.` : 'There are no clusters yet.');
    if (typeof mix === 'boolean' && mix !== !!c.mix) { c.mix = mix; saveClusters(); if (playing1(c)) { pool.order = !mix; refresh(); } if (shown === c) drawClusters(); }
    if (action === 'delete') { deleteCluster(c); return { deleted: c.name }; }
    if (action === 'show') { await showCluster(c); if (view) alone(view === 'alone'); say(`${c.name}: ${c.list.length} artists.`); }
    if (action === 'play') { await showCluster(c); await playCluster(c); }
    if (action === 'add' || action === 'remove') {
      /* one song, or one album. Without an artist: by whoever is playing, or whoever made the album */
      if (title || album) {
        const o = card1(await anyone(names[0] || (album && !title && whoMade(album)) || now.name));
        let thing = title ? { song: title, album: album || '' } : null;
        if (!title) { const x = sameAlbum(await albumsOf(o), album); if (!x) throw new Error(`I can’t find an album called “${album}” by ${o.name}.`); thing = albumThing(x); }
        if (action === 'add') { const did = addThing(c, o, thing); if (did.ok) { undo = null; await settle(c); } say(did.text); return tell1(c); }
        const has = c.list.find(x => x.id === o.id);
        if (!has || !thingsOf(has).some(t => sameThing(t, thing))) throw new Error(`“${thingName(thing)}” isn’t in “${c.name}”.`);
        c.list = c.list.map(x => (x === has ? { ...x, things: thingsOf(x).filter(t => !sameThing(t, thing)) } : x)).filter(x => x.id !== has.id || x.things.length);
        undo = null; await settle(c); say(`“${thingName(thing)}” taken out of “${c.name}”.`); return tell1(c);
      }
      const list = await Promise.all(names.map(async n => card1(action === 'remove' && c.list.some(o => plain(o.name) === plain(n)) ? { found: c.list.find(o => plain(o.name) === plain(n)) } : await anyone(n))));
      const not = await change(c, action === 'add' ? list : [], action === 'remove' ? list : []);
      say(not.join(' ') || `${inWords(list.map(o => o.name))} ${action === 'add' ? 'added to' : 'taken out of'} “${c.name}”.`);
    }
    return tell1(c);
  }

  /* ---------- Albums: moons around whoever is picked, and a strip with their songs ---------- */

  /* The albums of the best-known artists, a thousand artists a file, best known first. One line an artist: kind, year, title */
  const KIND = { A: 'album', E: 'EP', S: 'single', L: 'live', C: 'compilation', O: 'release' }, shelves = new Map();
  window.skyAlbums = (i, text) => shelves.get(i).got(text.split('\n'));
  function shelf(i) {
    if (!shelves.has(i)) {
      const s = {}; shelves.set(i, s); s.lines = new Promise(ok => { s.got = ok; });
      const load = () => { const el = make('script', { src: `map/a${i}.js`, onload: () => el.remove(), onerror: () => { el.remove(); setTimeout(load, 4000); } }); document.head.append(el); };
      load();
    }
    return shelves.get(i).lines;
  }
  const listsOf = new Map();
  /* who = { id, name }. Always the same list for the same artist */
  /* Which albums have a real cover: { rank: [23, '0135'] } means row 23 of the sheets, ten rows to a sheet, holds the 1st, 2nd, 4th and 6th of that artist's albums */
  let arts1 = null;
  const artOf = () => arts1 || (arts1 = new Promise(ok => { window.skyCovers = ok; document.head.append(make('script', { src: 'map/covers.js', onerror: () => ok({}) })); }));
  function albumsOf(who) {
    if (!listsOf.has(who.name)) listsOf.set(who.name, (async () => {
      await sky.openBook();
      const b = sky.book.find(o => o.id === who.id), line = b ? (await shelf(Math.floor(b.rank / 1000)))[b.rank % 1000] : '', mine = artists.find(a => !a.guest && !a.added && a.name === who.name);
      const arts = b ? (await artOf())[b.rank] || [0, ''] : [0, ''];
      const list = (line || '').split('\t').filter(Boolean).map((t, i) => ({ kind: t[0], year: +t.slice(1, 5), title: t.slice(5), who, ...(arts[1].includes(i) ? { art: { src: `map/c/${Math.floor(arts[0] / 10)}.webp`, x: arts[1].indexOf(i), y: arts[0] % 10 } } : {}) }));
      /* the sample artists' own albums, if the list doesn't have them */
      (mine && mine.albums || []).filter((t, i, l) => l.indexOf(t) === i && !/^(Single|Album not known)$/.test(t) && !list.some(o => plain(o.title) === plain(t))).forEach(t => list.push({ kind: 'A', year: 0, title: t, who }));
      return list;
    })());
    return listsOf.get(who.name);
  }
  /* The mockup knows few songs. The rest are stand-ins, numbered */
  function songsOf(o) {
    const mine = artists.find(a => !a.guest && a.name === o.who.name && a.albums), real = mine ? mine.songs.filter((t, i) => plain(mine.albums[i]) === plain(o.title)) : [];
    if (o.kind === 'S') return [{ name: o.title, full: o.title }];
    return Array.from({ length: o.kind === 'E' ? 4 : 8 }, (_, i) => (real[i] ? { name: real[i], full: real[i] } : { name: `Song ${i + 1}`, full: `${o.title}, song ${i + 1}` }));
  }
  let disc = null, eyed = null, peeking = 0;
  /* The card about one song, or a whole album: whatever you point at, or else what you chose */
  const subject = () => eyed || (disc && disc.open ? { o: disc.open, i: disc.song } : null);
  function drawInfo() {
    const s = disc && subject(), box = $('#songInfo'); box.hidden = !s; if (!s) return;
    const { o, i } = s, songs = songsOf(o), one = i !== null || o.kind === 'S', n = i || 0, kindly = `${o.year ? o.year + ', ' : ''}${KIND[o.kind].toLowerCase()}`, style = sky.styleNameOf(disc.who.id), art = $('#infoArt');
    $('#infoTitle').textContent = one ? songs[n].full : o.title;
    $('#infoBy').textContent = one && o.kind !== 'S' ? `${o.who.name}, on “${o.title}”${o.year ? `, ${o.year}` : ''}` : `${o.who.name}, ${kindly}`;
    const time = clock(length * (one ? 1 : songs.length)), kind = style && style !== 'No genre yet' ? ', ' + lower(style) : '';
    $('#infoMore').textContent = one ? `${time} (sample)${o.kind === 'S' ? '' : `, song ${n + 1} of ${songs.length}`}${kind}` : `${songs.length} songs, ${time} (sample)${kind}`;
    art.style.background = o.art ? `url(${o.art.src}) ${o.art.x / 9 * 100}% ${o.art.y / 9 * 100}% / 1000% 1000%` : `url(${moons.sleeve(o, disc.who.id)}) center / cover`;
    /* above the song it is about */
    const at = [...$('#albumList').children].find(li => li.about && li.about.o === o && li.about.i === i), strip = $('#albums').getBoundingClientRect(), r = at && eyed ? at.getBoundingClientRect() : null;
    box.style.setProperty('--x', (r ? clamp(r.left + r.width / 2 - strip.left - box.offsetWidth / 2, 0, Math.max(0, strip.width - box.offsetWidth)) : 0) + 'px');
  }
  const lookAt = (about, wait) => { clearTimeout(peeking); peeking = setTimeout(() => { if (eyed === about) return; eyed = about; drawInfo(); }, wait); };
  const sameAlbum = (list, title) => { const t = plain(title), all = list.map(o => ({ o, n: plain(o.title) })); return (all.find(x => x.n === t) || all.find(x => t.length > 2 && x.n.startsWith(t)) || all.find(x => t.length > 4 && x.n.includes(t)) || {}).o; };
  async function openAlbums(who, album) {
    if (steps) clearRoute();
    if (shown || !$('#clusters').hidden) shutCluster();
    effects(false); cloud.go(true);
    const fresh = !disc, d = disc = { who: { id: who.id, name: who.name }, list: null, open: null, song: null };
    drawAlbums();
    if (fresh || !sky.chosen || sky.chosen.id !== who.id) sky.meet(who.id);
    const list = await albumsOf(d.who);
    if (disc !== d) return list;
    d.list = list;
    if (album) { d.open = typeof album === 'string' ? sameAlbum(list, album) : album; if (!d.open) { drawAlbums(); throw new Error(`I can’t find an album called “${album}” by ${who.name}.`); } }
    drawAlbums();
    say(d.open ? `“${d.open.title}” by ${who.name}${d.open.year ? `, ${d.open.year}` : ''}.` : list.length ? `${who.name}: ${list.length} ${list.length > 1 ? 'albums' : 'album'}.` : `I don’t know any albums by ${who.name}.`);
    return list;
  }
  function shutAlbums() { disc = eyed = null; clearTimeout(peeking); $('#songInfo').hidden = true; $('#albums').hidden = true; $('#cloud').classList.remove('discs'); $('#albumsOpen').setAttribute('aria-expanded', false); moons.open = null; shelve(); }
  function drawAlbums() {
    const d = disc, o = d.open, songs = o && songsOf(o);
    shutGenres(); $('#albums').hidden = false; $('#albumsOpen').setAttribute('aria-expanded', true);
    moons.open = o;
    $('#albumTitle').replaceChildren(make('b', { textContent: o ? (d.song === null ? o.title : songs[d.song].name) : d.who.name }), make('i', { textContent: o ? (d.song === null ? [o.year || '', KIND[o.kind]].filter(Boolean).join(', ') : `from ${o.title}`) : 'Albums' }));
    $('#albumBack').hidden = !o; clearTimeout(peeking); eyed = null;
    $('#albums').classList.toggle('open', !!o); $('#cloud').classList.add('discs');
    const chip = (text, note, run, label) => { const b = make('button', { type: 'button' }, make('b', { textContent: text }), ...(note ? [make('i', { textContent: note })] : [])); b.setAttribute('aria-label', label); b.addEventListener('click', run); return make('li', {}, b); };
    $('#albumList').replaceChildren(...(o ? songs.map((s, i) => { const li = chip(s.name, '', () => { d.song = d.song === i ? null : i; drawAlbums(); $('#albumList').children[i].firstChild.focus({ preventScroll: true }); }, `${s.name}. Choose this song`); li.firstChild.setAttribute('aria-pressed', d.song === i); return li; })
      : d.list ? (d.list.length ? d.list.map(x => chip(x.title, x.year ? String(x.year) : '', () => { d.open = x; d.song = null; drawAlbums(); $('#albumPlay').focus({ preventScroll: true }); }, `${x.title}${x.year ? ', ' + x.year : ''}. Open`)) : [make('li', { className: 'none', textContent: 'No albums known for this artist.' })])
      : [make('li', { className: 'none', textContent: 'Looking up their albums…' })]));
    if (o || d.list) [...$('#albumList').children].forEach((li, i) => { if (li.className !== 'none') li.about = o ? { o, i } : { o: d.list[i], i: null }; });
    drawInfo(); shelve(); fade($('#albumList'));
  }
  /* What the buttons in the strip act on: the song you chose, or else the whole album */
  async function albumDo(how) {
    const { who } = disc, { o, i } = subject(), s = i === null ? null : songsOf(o)[i], known = o.who.id === undefined ? null : sky.book.find(x => x.id === who.id);
    const a = own(who.name) || await invite(who.id, who.name, known ? known.album : '');
    const b = s ? songBlock(a, s.full, o.title) : albumBlock(a, o);
    if (how === 'play') await playNow(b); else enqueue(b, how === 'next');
  }
  /* For agents and typed requests */
  async function queueDo({ action, artist, album, song: title, cluster, position, to }) {
    if (action === 'show') { largeOpen(true); return state(); }
    if (action === 'clear') { queue = []; refresh(); say(`Your queue is empty.`); return state(); }
    if (action === 'remove' || action === 'move') {
      const b = position ? queue[position - 1] : queue.find(x => [album, title, cluster].some(n => n && plain(n) === plain(x.title)) || (!album && !title && artist && x.a && plain(x.a.name) === plain(artist)));
      if (!b) throw new Error('That isn’t in your queue.');
      if (action === 'move') { move(b, (to || 1) - 1); say(`Moved “${b.title}”.`); } else { unqueue(b); refresh(); say(`Took “${b.title}” out of your queue.`); }
      return state();
    }
    let b;
    if (cluster) { const c = findCluster(cluster); if (!c) throw new Error(`No cluster called “${cluster}”.`); b = await clusterBlock(c); }
    else {
      await sky.openBook();
      if (!artist && title) { const a = artists.find(x => !x.guest && x.songs.some(t => plain(t) === plain(title))); if (a) artist = a.name; else throw new Error(`I don’t know the song “${title}”. Say who it’s by.`); }
      if (!artist && album) artist = whoMade(album);
      if (!artist) throw new Error(album ? `I don’t know who made “${album}”. Say who it’s by.` : 'Say what to queue: a song, an album, an artist or a cluster.');
      const o = await anyone(artist), who = o.found || { id: idOf(o.mine), name: o.mine.name, album: o.mine.album };
      let x = null;
      if (album) { x = sameAlbum(await albumsOf(who), album); if (!x) throw new Error(`I can’t find an album called “${album}” by ${who.name}.`); }
      const a = o.mine || await invite(who.id, who.name, who.album), t = title && a.songs.find(n => plain(n) === plain(title));
      b = title ? songBlock(a, t || title, t || !x ? undefined : x.title) : x ? albumBlock(a, x) : songBlock(a);
    }
    if (action === 'play') await playNow(b); else { enqueue(b, action === 'play_next'); if (b.kind === 'song' && !title) say(action === 'play_next' ? `${b.a.name} is up next.` : `Added ${b.a.name} to your queue.`); }
    return state();
  }
  /* Whose album this is, going by the open strip, the sample artists and everyone's best-known album */
  function whoMade(album) {
    const t = plain(album), here = disc && disc.list && disc.list.find(o => plain(o.title) === t), mine = artists.find(a => !a.guest && (a.albums || []).some(n => plain(n) === t && t !== 'single')), known = !here && !mine && sky.book && sky.book.find(o => o.album && plain(o.album) === t);
    return here ? here.who.name : mine ? mine.name : known ? known.name : null;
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
    shutAlbums(); cloud.go(true); effects(false); if (threads.islands) { $('#alike').value = 0; await loosen(); }
    steps = got; drawRoute();
    await threads.light(got, { top: $('#cloud').offsetWidth < 700 ? 175 : 60, bottom: $('#route').offsetHeight + 50 });
    const n = got.length - 2;
    say(n ? `${a.name} to ${b.name}: ${n} ${n > 1 ? 'artists' : 'artist'} in between.` : `${a.name} and ${b.name}: ${got[1].why}.`);
    if (go) await playRoute();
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
    if (shown) { const id = idOf(now), l = threads.lit; if (l) threads.playing = l.steps.findIndex(o => o.id === id); [...$('#clusterList').children].forEach(li => { if (li.dataset.id) li.querySelector('.to').toggleAttribute('aria-current', +li.dataset.id === id); }); return; }
    if (!steps) return;
    const i = steps.findIndex(o => o.id === ((SKY_DATA.mine[now.name] || [])[3] ?? now.id));
    [...$('#steps').children].forEach((li, k) => { li.lastChild.toggleAttribute('aria-current', k === i); if (k === i) { const l = $('#steps'); l.scrollTo({ left: li.lastChild.offsetLeft - l.offsetLeft - 60, behavior: calm1.matches ? 'auto' : 'smooth' }); } });
    $('#playRoute').hidden = trip.length > 0;
    threads.playing = i;
  }
  function toStep(o, i) { if (shown) { say(`Here’s ${o.name}.`); return void goIn(o.id); } say(i ? `${steps[i - 1].name} and ${o.name}: ${o.why}.` : `The route starts at ${o.name}.`); sky.meet(o.id); }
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
    if (yes) { shutCluster(); shutAlbums(); shutGenres(); cloud.go(true); }
    shelve();
  }
  /* The player and the names keep clear of the strip at the bottom */
  const shelve = () => { const box = $('#clusters'), wide = $('#cloud').offsetWidth >= 760; box.classList.toggle('side', wide);
    /* on a wide screen the clusters stand on the left, up beside the agent when there is space next to it */
    if (wide && !box.hidden) { const c = $('#cloud').getBoundingClientRect(), a = $('.agent').getBoundingClientRect(), t = $('.top').getBoundingClientRect(), up = a.left > c.left + 350 ? Math.min(8, t.bottom - c.top + 8) : 8, tall = c.height - up - 8;
      box.style.top = up + 'px'; box.style.maxHeight = tall + 'px'; box.classList.toggle('short', tall < 400); } else { box.style.top = box.style.maxHeight = ''; box.classList.add('short'); }
    cloud.side = wide && !box.hidden ? box.offsetWidth + 12 : 0;
    const info = $('#songInfo'), above = disc && disc.open && getComputedStyle(info).position === 'absolute' ? info.offsetHeight + 8 : 0, was = sky.lift;
    const f = cloud.foot = Math.max(...['#route', '#effects', ...(wide ? [] : ['#clusters']), '#albums', '#genres'].map(q => $(q).offsetHeight + (q === '#albums' ? above : 0))); $('#cloud').style.setProperty('--foot', f ? f + 8 + 'px' : '0px'); const small = $('#cloud').offsetWidth < 600; sky.lift = small ? Math.max(f, 150) / 2 - 20 : f ? (f + 40) / 2 : 0;
    /* the card about an album takes room: move the artist and their albums up out of its way */
    if (disc && disc.list && Math.abs(sky.lift - was) > 12 && sky.chosen && sky.chosen.id === disc.who.id) sky.meet(disc.who.id); };

  /* The finer genres inside a genre or style, with the biggest first. A genre's own catch-all style counts as the genre */
  const isStyle = p => SKY_DATA.styles.includes(p), isGenre = p => SKY_DATA.genres.includes(p);
  const inside = p => (isGenre(p) ? SKY_DATA.styles.flatMap((s, i) => (SKY_DATA.genres[s.g] !== p ? [] : s.at ? [s] : sky.subsOf[i])) : isStyle(p) ? sky.subsOf[SKY_DATA.styles.indexOf(p)] : []).slice().sort((a, b) => b.count - a.count);
  const wider = p => (p.sub ? (SKY_DATA.styles[p.s].at ? SKY_DATA.styles[p.s] : SKY_DATA.genres[p.g]) : isStyle(p) ? SKY_DATA.genres[p.g] : null);
  let level = null;
  function showGenres(p) {
    const at = inside(p).length ? p : wider(p); if (!at) return shutGenres();
    level = at;
    const up = wider(at);
    if (disc) shutAlbums(); $('#effects').hidden = true; $('#effectsOpen').setAttribute('aria-expanded', false);
    if (!$('#clusters').hidden) shutCluster();
    $('#genres').hidden = false; $('#genreBack').hidden = !up; if (up) $('#genreBack').setAttribute('aria-label', `Back to ${up.name}`);
    $('#genreTitle').children[0].textContent = at.name; $('#genreTitle').children[1].textContent = `${inside(at).length} ${isGenre(at) ? 'styles' : 'sub-genres'}`;
    $('#genreList').replaceChildren(...inside(at).map(o => { const b = make('button', { type: 'button' }, make('b', { textContent: o.name }), make('i', { textContent: many(o.count) })); b.setAttribute('aria-label', `${o.name}, ${many(o.count)} artists`); b.toggleAttribute('aria-current', o === p); b.addEventListener('click', () => visit(o)); return make('li', {}, b); }));
    $('#genreList').scrollLeft = 0; const lit = $('#genreList [aria-current]'); if (lit) $('#genreList').scrollLeft = lit.parentNode.offsetLeft - $('#genreList').offsetLeft - 40;
    shelve();
  }
  function shutGenres() { if (!level) return; level = null; $('#genres').hidden = true; shelve(); }
  function visit(p) { if (steps) clearRoute(); if (shown) shutCluster(); cloud.go(true); sky.go(p); sky.went(p); }
  function steer(list) {
    if (list.length === 1) return nudge(list[0].a, list[0].no ? -0.9 : 0.9);
    list.forEach(({ a, no }) => { a.want = clamp(a.want + (no ? -0.9 : 0.9), -1, 1); if (no && surprise === a) surprise = null; why.set(a, no ? 'You asked for less of them.' : 'You asked for more of them.'); });
    refresh();
    say(`${list.map(({ a, no }, i) => (i ? (no ? 'less ' : 'more ') : no ? 'Less ' : 'More ') + a.name).join(', ')}.`);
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
    if (/^(star|favou?rite|save) (this|this song|it|the song)$|^add (this|this song|it) to (my |the )?favou?rites$/i.test(wayText)) return { sure: true, run: () => attempt(favorite(true)) };
    if (/^(play|show|open)\s+(my\s+|the\s+)?favou?rites$/i.test(wayText)) return { sure: true, run: () => attempt(clusterDo({ action: /^play/i.test(wayText) ? 'play' : 'show', cluster: favorites().name })) };
    if (/\bclusters?\b/i.test(wayText)) {
      const s = wayText.replace(/^(please|can you|could you|i want to|let['’]s)\s+/i, '').replace(/\bplay ?clusters?\b/i, m => (/^\s*play ?clusters?\s*$/i.test(wayText) || /^play cluster\b/i.test(wayText) ? m : 'cluster')), q = n => n && n.trim().replace(/^["“']|["”']$/g, ''), run = o => ({ sure: true, run: () => act('play_cluster', o).catch(e => say(e.message.replace(/ Try find_artists.*/, ''))) });
      /* "Mumford and Sons" is one artist, "Queen and Björk" two */
      const know = n => own(n) || (sky.book && sky.book.exact.get(sky.flat(n)));
      const pairs = l => { const out = []; for (let i = 0; i < l.length;) { let n = l.length; while (n > i + 1 && !know(l.slice(i, n).join(' and '))) n--; out.push(l.slice(i, n).join(' and ')); i = n; } return out; };
      const split = t => (know(t) ? [t] : t.split(/\s*,\s*(?:and\s+)?/i).flatMap(n => (know(n) ? [n] : pairs(n.split(/\s+and\s+/i))))).map(n => (/^(this|them|this artist|this band)$/i.test(n) ? now.name : n)).filter(Boolean);
      let m = s.match(/^(?:make|create|build|start|new)\s+(?:me\s+)?(?:a\s+|an\s+)?(?:new\s+)?cluster\b(.*)$/i);
      if (m) { const called = m[1].match(/\s(?:called|named)\s+(.+?)(?=\s+(?:around|like|near|from|with|of|for)\s|$)/i), from = m[1].replace(called ? called[0] : '', '').match(/\s(?:around|like|near|from|with|of|for)\s+(.+)$/i), list = from ? split(from[1]) : []; if (list.every(know) || !claude) return run({ action: 'make', ...(called ? { cluster: q(called[1]) } : {}), ...(list.length > 1 ? { artists: list } : list.length ? { around: list[0] } : {}) }); return null; }
      m = s.match(/^(add|put|remove|take|drop)\s+(.+?)\s+(?:to|in|into|from|out of)\s+(?:the\s+|my\s+|this\s+)?(?:(.*?)\s*cluster|cluster\s+(.+))$/i);
      if (m) {
        const to = { action: /add|put/i.test(m[1]) ? 'add' : 'remove', ...(q(m[3] || m[4]) ? { cluster: q(m[3] || m[4]) } : {}) }, one = m[2].match(/^(?:the\s+)?(album|song)\s+(.+?)(?:\s+by\s+(.+))?$/i);
        if (/^(this|the) song$/i.test(m[2])) return run({ ...to, song, album: onAlbum, artists: [now.name] });
        if (one) return run({ ...to, [one[1].toLowerCase()]: q(one[2]), ...(one[3] ? { artists: [one[3]] } : {}) });
      }
      if (m) return run({ action: /add|put/i.test(m[1]) ? 'add' : 'remove', artists: split(m[2]), ...(q(m[3] || m[4]) ? { cluster: q(m[3] || m[4]) } : {}) });
      if (shown && /^(show\s+)?(me\s+)?(only|just)\s+(this|the)\s+cluster$/i.test(s)) return run({ action: 'show', view: 'alone' });
      if (shown && /^(show\s+)?(this |the )?cluster (in|on) the (galaxy|sky|map)$/i.test(s)) return run({ action: 'show', view: 'galaxy' });
      m = s.match(/^(play|show|open|go to|stop|delete)\s+(?:the\s+|my\s+|this\s+)?(?:cluster\s+(.+)|(.*?)\s*cluster)$/i);
      if (m) return run({ action: /play/i.test(m[1]) ? 'play' : /stop|delete/i.test(m[1]) ? m[1].toLowerCase() : 'show', ...(q(m[2] || m[3]) ? { cluster: q(m[2] || m[3]) } : {}) });
      if (/^(show |open )?(my |the |your )?clusters$/i.test(s)) return { sure: true, run() { listClusters(); say('Here are your clusters.'); } };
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
    const finer = findPlace(wayText.replace(/^(?:(?:please|show me|show|go to|find|explore|zoom to|where is)\s+)+/i, ''));
    if (finer && finer.sub && !(sky.book && !any(GO) && sky.book.exact.has(sky.flat(wayText)))) return { sure: true, run: () => visit(finer) };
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
    if (has('previous', 'go back', 'back a song', 'last song', 'song before') || (words.length === 1 && has('back'))) return got(goBack);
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
  const hint = () => (claude ? 'Search, or ask the agent' : 'Find an artist, song or genre');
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
      ...places().map(p => ({ name: p.name, kind: 'genre', run: () => visit(p) })),
      ...sky.subs.map(p => ({ name: p.name, kind: 'sub-genre', run: () => visit(p) }))
    ];
    const out = all.map(o => ({ o, v: starts(o.name) - (o.kind === 'sub-genre' ? 1.5 : 0) })).filter(x => x.v > 0).sort((x, y) => y.v - x.v).slice(0, 4).map(x => x.o);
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
    const place = [...plan, ...later].indexOf(a);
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
  /* Scrolls only the large player, never the panel around it */
  const inLarge = (el, top) => { const a = el.getBoundingClientRect(), b = large.getBoundingClientRect(); if (top || a.top < b.top || a.bottom > b.bottom) large.scrollTop += a.top - b.top - (top ? 12 : b.height / 2); };
  let largeFrom = '#enlarge';
  /* list: straight to Up next, where the queue can be put in order */
  function largeOpen(list) {
    largeFrom = list ? '#nextOpen' : '#enlarge';
    if (!large.open) { cover(true); large.show(); backdrop(large.classList.contains('galaxy')); }
    large.scrollTop = 0; $('#bigToggle').focus({ preventScroll: true });
    if (list) { inLarge($('#bigNextTitle').parentNode, true); ($('#bigNext button') || $('#bigToggle')).focus({ preventScroll: true }); }
  }
  $('#enlarge').addEventListener('click', () => largeOpen(false));
  $('#nextOpen').addEventListener('click', () => largeOpen(true));
  $('#queueClear').addEventListener('click', () => { queue = []; refresh(); say(`Your queue is empty.`); $('#bigToggle').focus({ preventScroll: true }); });
  /* The galaxy or a plain background behind the large player. This browser remembers which */
  /* Behind the large player it is always the whole galaxy. Closing the player brings back the view you had, or goes to
     whoever started playing meanwhile */
  let behind = null;
  function panorama(yes) {
    if (yes === !!behind) return;
    if (yes) { const own1 = !$('#cloud').classList.contains('sky'), was = { own1, pose: sky.pose, solo: threads.solo }; if (was.solo) alone(false); behind = was; cloud.go(true);
      const box = $('#cloud').getBoundingClientRect(), pic = $('#bigPic').getBoundingClientRect(), wide = box.width >= 800;
      cloud.scene = { room: wide ? 480 : 0 };
      if (wide) sky.fit(1.4, 480); else sky.fit(1.4, 0, [pic.top + large.scrollTop + pic.height / 2 - box.top - box.height / 2, pic.height]);
      return;
    }
    const was = behind; behind = null; cloud.scene = null;
    if (was.own1) cloud.go(false); else if (was.gone && !steps && !shown) travel(now); else { sky.pose = was.pose; if (was.solo && shown) alone(true); }
  }
  function backdrop(yes) { large.classList.toggle('galaxy', yes); if (large.open || behind) panorama(yes && large.open); $('#backdrop').setAttribute('aria-pressed', yes); $('#panel').classList.toggle('behind', yes && large.open); }
  $('#backdrop').addEventListener('click', () => { const yes = !large.classList.contains('galaxy'); backdrop(yes); try { localStorage.setItem('music-backdrop', yes ? 'galaxy' : 'plain'); } catch (e) { /* not kept */ } });
  try { if (localStorage.getItem('music-backdrop') === 'galaxy') backdrop(true); } catch (e) { /* plain */ }
  $('#largeClose').addEventListener('click', () => large.close());
  large.addEventListener('close', () => { backdrop(large.classList.contains('galaxy')); cover(false); $(largeFrom).focus({ preventScroll: true }); });
  large.addEventListener('keydown', e => { if (e.key === 'Escape') large.close(); });
  $('#bigKeep').addEventListener('click', () => !keepWord(byId(idOf(now)) || now) ? say(`${now.name} is one of the sample artists, so they stay in your artists.`) : flip({ id: idOf(now), name: now.name, album: now.album || '' }));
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
    $('#timeNow').textContent = $('#bigNow').textContent = $('#glance i').textContent = clock(at);
    $('#glance em').style.setProperty('--at', part * 100 + '%');
  }
  /* ---------- The player put away: a wave under the artist, moving with the song ---------- */

  /* How loud the low, middle and high notes are at a moment in the song, 0..1 each. Made up for the mockup, which has no
     sound: with a real player, read them from an AnalyserNode instead. Nothing else has to change */
  function toneAt(s) {
    let n = 7; for (const c of song + now.name) n = (n * 31 + c.charCodeAt(0)) % 9973;
    const heavy = now.heavy ?? 0.5, beat = s * (70 + 80 * heavy + n % 25) / 60, hit = k => Math.exp(-3.2 * ((beat * k) % 1)), slow = (k, o) => 0.5 + 0.5 * Math.sin(s * k + n * o);
    return [(0.35 + 0.65 * heavy) * (0.35 + 0.65 * hit(1)), 0.25 + 0.55 * slow(0.9, 1) * (0.5 + 0.5 * slow(2.3, 2)), (0.2 + 0.6 * heavy) * (0.3 + 0.7 * hit(2)) * slow(0.6, 3)];
  }
  const wave = $('#wave'), pen = wave.firstElementChild.getContext('2d'), stillness = matchMedia('(prefers-reduced-motion: reduce)');
  let folded = false, away = false, level3 = [0, 0, 0], waving = 0, waved = 0;
  function drawWave(t) {
    waving = 0;
    const W = wave.offsetWidth, H = wave.offsetHeight, dpr = Math.min(2, devicePixelRatio || 1);
    if (!folded) return;
    if (W) {
      const c = pen.canvas, gone = Math.min(0.1, Math.max(0, t - waved) / 1000), to = !on ? [0, 0, 0] : stillness.matches ? [0.6, 0.5, 0.4] : toneAt(at), k = stillness.matches ? 1 : 1 - Math.exp(-gone * 14);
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
    if (!folded) return;
    const to = away ? 'Go back to the artist' : 'Show the player'; wave.setAttribute('aria-label', `${to}: ${song}, by ${now.name}, ${on ? 'playing' : 'paused'}`); wave.title = to;
    if (!waving) waving = requestAnimationFrame(drawWave);
  }
  function fold(yes) {
    if (yes === folded) return;
    const held = $('#card').contains(document.activeElement);
    folded = yes; $('#card').classList.toggle('mini', yes); cloud.mini = yes; level3 = [0, 0, 0]; wakeWave();
    if (held || !yes) $(yes ? '#wave' : '#toggle').focus({ preventScroll: true });
  }
  $('#fold').addEventListener('click', () => fold(true));
  wave.addEventListener('click', () => { if (away && $('#card').classList.contains('round')) cloud.back(); else fold(false); });
  addEventListener('theme', wakeWave); new ResizeObserver(wakeWave).observe(wave);

  let changing = false;
  function tick(t) {
    if (!on) return;
    if (!holding) at += Math.max(0, t - before) / 1000;
    before = t;
    if (at < length) draw(); else if (!changing) { changing = true; Promise.resolve(nextUp(true)).finally(() => { changing = false; }); }
    requestAnimationFrame(tick);
  }
  function toggle() {
    on = !on;
    ['#toggle', '#bigToggle'].forEach(q => $(q).setAttribute('aria-label', on ? 'Pause' : 'Play'));
    ['#toggleIcon', '#bigIcon'].forEach(q => $(q).setAttribute('d', on ? PAUSE : PLAY));
    before = performance.now();
    if (on) requestAnimationFrame(tick);
    wakeWave();
  }
  ['#toggle', '#bigToggle'].forEach(q => $(q).addEventListener('click', toggle));
  ['#skip', '#bigSkip'].forEach(q => $(q).addEventListener('click', skip));
  ['#back', '#bigBack'].forEach(q => $(q).addEventListener('click', goBack));
  seeks.forEach(el => {
    el.addEventListener('input', () => { holding = true; at = Math.min(el.value / 1000, 0.999) * length; draw(); });
    el.addEventListener('change', () => { holding = false; draw(); });
  });
  $('#timeAll').textContent = $('#bigAll').textContent = $('#glance i:last-child').textContent = clock(length);

  /* ---------- Start ---------- */

  const sky = window.Sky({ canvas: $('#skyDots'), over: $('#skyNames') });
  const cloud = window.Cloud({ sky, box: $('#cloud'), wisps: $('#wisps'), who: $('#who'), card: $('#card'), artists, links: D.links, zoomIn: $('#zoomIn'), zoomOut: $('#zoomOut'), zoomAll: $('#zoomAll') }, {
    open, unfold: () => fold(false), fold: () => fold(true),
    /* the one playing went out of view, or came back into it */
    away(yes) { away = yes; wakeWave(); },
    under(yes) { large.classList.toggle('under', yes); },
    back() { const id = idOf(now); if (id !== undefined) sky.meet(id); else sky.follow(cloud.placeOf(now), 1 / 26000); say(`Back to ${now.name}.`); },
    steer: nudge,
    /* your own artists in the sky: the first press goes to them, the next opens their details */
    visit(a) { const id = idOf(a); if (id === undefined || (sky.chosen && sky.chosen.id === id)) return false; sky.meet(id); return true; },
    async enter() { const c = sky.chosen; if (!c && threads.solo) return sky.choose(inShown(idOf(now)) ? idOf(now) : shown.list[0].id); if (!c) { const id = idOf(now); if (id !== undefined) { await sky.meet(id); say(`Here’s ${now.name}. Arrow keys go on to artists nearby.`); } } else if (c.id === idOf(now)) say(`${now.name} is already playing.`); else $('#pick').click(); },
    whole() { alone(false); },
    async hop(a, x, y) {
      if (threads.solo) { const c = sky.chosen, id = c && threads.step(c.id, x, y); if (id) { sky.choose(id); say(`Here’s ${sky.nameOf(id)}.`); } return; }
      if (a && idOf(a) !== undefined) { await sky.placeOf(idOf(a)); sky.choose(idOf(a)); }
      const id = await sky.hop(x, y); if (id === null) return;
      for (let i = 0; i < 60 && !sky.nameOf(id); i++) await new Promise(ok => setTimeout(ok, 50));
      if (sky.chosen && sky.chosen.id === id && sky.nameOf(id)) say(`Here’s ${sky.nameOf(id)}.`);
    },
    view(yes) { $('#view').textContent = yes ? 'Artists' : 'Whole sky'; told = ''; }
  });
  const threads = window.Threads({ canvas: $('#skyWorms'), sky, box: $('#cloud') }, { through(a, b, how) { say(`From ${a.name} to ${b.name}: ${how}.`); }, step: toStep, riding(yes) { $('#cloud').classList.toggle('riding', yes); } });
  const moons = window.Moons({ canvas: $('#moons'), sky, hidden: () => !!(threads.lit || threads.islands || threads.tunnel || sky.testing) }, { open(o) { attempt(openAlbums(o.who, o)); }, show(ring) { cloud.ring = ring; } });
  ['pointerdown', 'wheel', 'keydown'].forEach(n => $('#cloud').addEventListener(n, () => { touched = performance.now(); }, { passive: true }));
  /* the keys work before anything has been clicked, too */
  addEventListener('keydown', e => { if (e.target === document.body && /^(Arrow|Enter|Escape|[-+=_]$)/.test(e.key)) { const c = $('#cloud'); if (c.inert) return; e.preventDefault(); c.focus({ preventScroll: true }); c.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, shiftKey: e.shiftKey, bubbles: true, cancelable: true })); } });
  const attempt = p => Promise.resolve(p).catch(e => say(e.message));
  $('#albumsOpen').addEventListener('click', () => {
    if (disc) return shutAlbums();
    const c = sky.chosen, who = c && c.name ? c : { id: idOf(now), name: now.name };
    if (who.id === undefined) return say(`${who.name} isn’t on the map. Pick another artist first.`);
    attempt(openAlbums(who));
  });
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
  $('#albumsClose').addEventListener('click', () => { shutAlbums(); $('#albumsOpen').focus({ preventScroll: true }); });
  $('#albumBack').addEventListener('click', () => { disc.open = disc.song = null; drawAlbums(); ($('#albumList button') || $('#albumsClose')).focus({ preventScroll: true }); });
  [['#albumPlay', 'play'], ['#albumNext', 'next'], ['#albumQueue', 'queue']].forEach(([q, how]) => $(q).addEventListener('click', () => attempt(albumDo(how))));
  $('#clusterQueue').addEventListener('click', () => attempt((async () => enqueue(await clusterBlock(shown)))()));
  $('#clustersOpen').addEventListener('click', () => { if ($('#clusters').hidden || choosing) listClusters(); else shutCluster(); });
  $('#clustersClose').addEventListener('click', () => { shutCluster(); $('#clustersOpen').focus({ preventScroll: true }); });
  $('#clusterBack').addEventListener('click', () => { listClusters(); $('#clusterFresh').focus({ preventScroll: true }); });
  $('#clusterNew').addEventListener('click', () => { if (choosing) { const o = choosing; return void attempt((async () => { const c = await newCluster([o], `${o.name.slice(0, 24)} and others`); say(`“${c.name}”: add who else belongs in it.`); $('#clusterFind').focus({ preventScroll: true }); })()); } const t = target() || { id: idOf(now), name: now.name, album: now.album || '' }; attempt((async () => { if (t.id === undefined) throw new Error(`${t.name} isn’t on the map. Pick another artist first.`); await sky.openBook(); const o = sky.book.find(x => x.id === t.id), c = await growCluster({ id: t.id, name: t.name, album: o ? o.album || '' : t.album || '' }); say(`“${c.name}”: ${c.list.length} artists.`); })()); });
  /* the panel changes height by itself, for example when an artist's card opens on a phone */
  new ResizeObserver(() => { if (!$('#clusters').hidden) { shelve(); if (threads.lit) threads.room = clusterRoom(); } }).observe($('#clusters'), { box: 'border-box' });
  $('#clusterMore button').addEventListener('click', () => openAdd(!adding));
  $('#clusterDelete button').addEventListener('click', () => { deleteCluster(shown); $('#clusterFresh').focus({ preventScroll: true }); });
  $('#clusterMix').addEventListener('click', () => mixCluster(shown, !shown.mix));
  $('#albumCluster').addEventListener('click', () => { const { who } = disc, { o, i } = subject(), s = i === null ? null : songsOf(o)[i]; listClusters({ id: who.id, name: who.name, album: o.title, thing: s ? { song: s.full, album: o.title } : albumThing(o) }); $('#clusterList button, #clusterNew').focus({ preventScroll: true }); });
  document.querySelectorAll('.fav').forEach(b => b.addEventListener('click', () => attempt(favorite())));
  $('#clusterView').addEventListener('click', () => { alone(!threads.solo); say(threads.solo ? `Only “${shown.name}”.` : `“${shown.name}” in the galaxy.`); });
  $('#clusterFresh').addEventListener('click', () => attempt((async () => { await newCluster([], 'My cluster'); say('Type a name, or tap an artist, then press Add.'); $('#clusterFind').focus({ preventScroll: true }); })()));
  $('#clusterFind').addEventListener('input', () => offerAdds());
  $('#clusterFind').addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); return openAdd(false); }
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault(); const text = e.target.value.trim(); if (!text) return;
    attempt((async () => { const o = card1(await anyone(text)); if (shown) await addOne(o); })());
  });
  $('#toCluster').addEventListener('click', () => {
    const t = sky.chosen; if (!t || !t.name) return;
    if (shown) return void $('#clusterEdit').click();
    attempt((async () => { await sky.openBook(); const o = sky.book.find(x => x.id === t.id); listClusters({ id: t.id, name: t.name, album: o ? o.album || '' : '' }); $('#clusterList button, #clusterNew').focus({ preventScroll: true }); })());
  });
  $('#clusterPlay').addEventListener('click', () => { if (pool && poolName === shown.name) { endCluster(); refresh(); say(`Back to everyone.`); } else attempt(playCluster(shown)); });
  $('#clusterName').addEventListener('change', () => { const c = shown, box1 = $('#clusterName'); if (!c) return; if (box1.value.trim()) { const was = c.name; c.name = freshName(box1.value, c); if (poolName === was) poolName = c.name; saveClusters(); } box1.value = c.name; });
  $('#clusterEdit').addEventListener('click', () => { const t = target(), c = shown; if (!t || !c) return; adding = false; attempt((async () => { await sky.openBook(); const o = sky.book.find(x => x.id === t.id), gone = c.list.some(x => x.id === t.id), one = { id: t.id, name: t.name, album: o ? o.album || '' : '' }, not = await change(c, gone ? [] : [one], gone ? [one] : []); say(not.join(' ') || `${t.name} ${gone ? 'taken out of' : 'added to'} “${c.name}”.`); })()); });
  sky.went = p => { showGenres(p); say(p.lang ? `${p.name}: ${many(p.count)} artists MusicBrainz has no genre for.` : `Here’s ${lower(p.name)}: ${many(p.count)} artists.`); };
  $('#genreBack').addEventListener('click', () => { visit(wider(level)); $('#genresClose').focus({ preventScroll: true }); });
  $('#genresClose').addEventListener('click', () => { shutGenres(); $('#cloud').focus({ preventScroll: true }); });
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
  $('#drag').addEventListener('click', e => {
    const b = e.currentTarget, yes = cloud.moves = !cloud.moves, text = yes ? 'Dragging moves the galaxy. Press to turn it instead' : 'Dragging turns the galaxy. Press to move it instead';
    b.classList.toggle('moves', yes); b.title = text; b.setAttribute('aria-label', text); say(yes ? 'Dragging now moves the galaxy.' : 'Dragging now turns the galaxy.');
  });
  $('#pick').addEventListener('click', async () => { const c = sky.chosen; if (!c) return; await sky.openBook(); const o = sky.book.find(x => x.id === c.id); bring({ id: c.id, name: c.name, album: o && o.album }); });
  $('#keep').addEventListener('click', async () => { const c = sky.chosen; if (!c) return; await sky.openBook(); const o = sky.book.find(x => x.id === c.id); await flip({ id: c.id, name: c.name, album: o ? o.album : '' }); });
  $('#view').addEventListener('click', () => cloud.go(!$('#cloud').classList.contains('sky')));

  /* What part of the sky this is. Checked now and then, not every frame. */
  let told = '';
  function tell() {
    if (!$('#cloud').classList.contains('sky') || !$('#cloud').offsetWidth) return;
    if (behind) return;
    if (level && (sky.chosen || (sky.out && !sky.busy) || sky.testing)) shutGenres();
    const c = sky.chosen, n = c || sky.testing ? 0 : sky.count();
    const text = c ? (c.name ? `${c.name}: ${c.style === c.style.toUpperCase() || SKY_DATA.styles.some(s => s.lang && s.name === c.style) ? c.style : c.style.toLowerCase()}` : '…') : sky.testing ? 'Testing…' : threads.solo && shown ? `${shown.name}: ${shown.list.length} artists` : (sky.out ? `${many(n)} artists from MusicBrainz` : `${n > 5000 ? 'About ' + many(Math.round(n / 100) * 100) : many(n)} artists in view`);
    overview(c && c.name && now.name !== c.name && !steps ? c : null);
    $('#cloud').classList.toggle('picked', !!c); editWord();
    $('#routeTo').hidden = !!shown;
    const word = c && c.name ? keepWord(byId(c.id)) : ''; $('#keep').hidden = !word;
    const brief = $('#cloud').offsetWidth < 600 ? word.split(' ')[0] : word; if (word && $('#keep').textContent !== brief) { $('#keep').textContent = brief; $('#keep').setAttribute('aria-label', word); }
    if (text !== told) $('#count').textContent = told = text;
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
    $('#popPic').src = a ? a.pic : portrait(id, c.name);
    $('#popName').textContent = c.name;
    $('#popKind').textContent = `${band ? 'Band' : 'Artist'}, ${c.style === c.style.toUpperCase() || SKY_DATA.styles.some(s => s.lang && s.name === c.style) ? c.style : c.style.toLowerCase()}`;
    $('#popFacts').textContent = '';
    ['#pick', '#pickNext'].forEach(q => $(q).setAttribute('aria-label', `${$(q).textContent}: ${c.name}`));
    const list = await albumsOf({ id, name: c.name }), b = sky.book && sky.book.find(o => o.id === id);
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
    if (circled === id) moons.set(id, list);
  }, 120);
  /* frames can't come faster than the screen shows them: steady times that fit a usual screen mean it is the limit */
  const atLimit = r => (r.most < r.mid * 1.15 && [60, 75, 90, 100, 120, 144, 165, 180, 240].find(n => Math.abs(1000 / r.mid / n - 1) < 0.03)) || 0;
  $('#speed').addEventListener('click', () => {
    if (sky.testing) return;
    const result = $('#result'); result.hidden = true;
    sky.speed(r => { result.hidden = false; result.textContent = `${Math.round(r.fps)} frames a second on this device. Slowest: ${Math.round(r.slow)} ms. Up to ${many(r.dots)} dots at once.${atLimit(r) ? ` That looks like your screen’s limit: it shows ${atLimit(r)} a second.` : ''}${sky.unaided ? ' This browser draws without your graphics chip: turn on hardware acceleration in its settings.' : ''}`; setTimeout(() => { result.hidden = true; }, 20000); });
  });

  if (location.hash === '#spec') openSpec();
  /* For any agent: MUSIC.tools is the list above, ready to hand to a model; MUSIC.do('play_artist', { artist: 'Radiohead' })
     runs one; MUSIC.ask('something calmer') does what typing it would. */
  window.MUSIC = { tools: ACTIONS, do: act, ask: hear };
  window.SKY = sky; window.THREADS = threads; window.MOONS = moons; /* for checks */
  play(artists[0]);
  fold(true); /* the player stays out of the way until the artist is clicked */
  comeBack();
})();
