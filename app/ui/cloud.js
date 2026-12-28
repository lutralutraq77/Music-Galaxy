/* The cloud: one map that shows two things.
   Similarity is who is linked to whom, and each artist's home on the map. Neither ever changes.
   Likelihood (artist.lean, 0..1) stretches the map around the artist playing now: links to likely picks shorten,
   links to unlikely ones lengthen. The stretch is limited and fades with distance, so the map stays learnable.

   Each circle has a resting place on screen (x, y, r) and a depth z (-1 back .. 1 front). view() turns the whole
   thing in space and zooms; with no turn and no zoom it shows the resting layout exactly.

   Zooming out past the whole cloud leads to the sky (sky.js): everyone on one map. The same circles shrink to their
   own places in it. mix runs from 0, this cloud, to 1, the sky. */
(function () {
  'use strict';
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = t => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
  const MAX_ZOOM = 4;
  /* on a phone or a narrow window the player is a bar under the galaxy. Keep this the same as the query for phones in style.css */
  const phone = matchMedia('(max-width: 820px), (max-height: 500px)');

  window.Cloud = function ({ box, wisps, who, card, artists, links, sky, zoomIn, zoomOut, zoomAll }, on) {
    let docked = false, w = 0, h = 0, up = 0, down = 0, cw = 0, ch = 0, gap = 20, unit = 80, depth = 300, eye = 1200;
    let mouse = null, playing = null, grab = null, pinch = null;
    let yaw = 0, pitch = 0, spinX = 0, spinY = 0, left = -1e9, sway = 0, swayYaw = 0, swayPitch = 0, cardOver = false;
    let moves = false, faded = -1, inSky = true, mix = 1, tapped = null;
    let zoom = 1, panX = 0, panY = 0, goal = { zoom: 1, x: 0, y: 0 };

    const circles = [];
    function join(artist, i) {
      const el = document.createElement('button'), im = document.createElement('img');
      el.type = 'button';
      im.src = artist.pic; im.alt = ''; im.draggable = false;
      el.append(im);
      box.insertBefore(el, card);
      const a = i * 2.4;
      const c = { artist, el, im, i, tug: 0, x: Math.cos(a) * 60, y: Math.sin(a) * 60, z: 0, change: 0, vx: 0, vy: 0, r: 10, ox: 0, oy: 0, sx: 0, sy: 0, sr: 10, big: 1, shown: 0, over: false, pull: null, moved: false, from: null };
      el.addEventListener('pointerdown', e => { c.moved = false; if (e.button || pinch || inSky) return; el.setPointerCapture(e.pointerId); c.from = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: c.sx - e.clientX, dy: c.sy - e.clientY }; });
      el.addEventListener('pointermove', e => {
        if (!c.from || e.pointerId !== c.from.id) return;
        if (!c.pull && Math.hypot(e.clientX - c.from.x, e.clientY - c.from.y) < 6) return;
        if (!c.pull) { el.classList.add('held'); c.moved = true; c.start = gapTo(c); }
        c.pull = [e.clientX + c.from.dx, e.clientY + c.from.dy];
        follow(c);
        /* half as far away = +1, twice as far = -1 */
        c.change = artist === playing ? 0 : clamp(Math.log2(c.start / gapTo(c)), -1, 1);
        if (calm.matches) { step(0, 1 / 60); paint(1); }
      });
      const drop = e => {
        const pulled = c.pull;
        c.from = null; c.pull = null; el.classList.remove('held');
        if (!pulled) return;
        /* carry on from where it was let go, without a jump */
        const v = view(c);
        c.ox = c.sx - v.x; c.oy = c.sy - v.y;
        const by = c.change;
        c.change = 0;
        if (e.type === 'pointerup' && Math.abs(by) > 0.2) on.steer(artist, by);
        rest();
      };
      /* their real place in the sky if the catalog has them, or else near the middle of their style */
      const real = artist.pin || window.SKY_DATA.mine[artist.name], at = real || window.SKY_DATA.styles.find(s => s.name === artist.sky[0]).at;
      c.pin = real ? real.slice(0, 3) : [at[0] + artist.sky[1], at[1] + artist.sky[2], at[2] + artist.sky[3]]; c.px = c.py = 0; c.pr = 10;
      ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(n => el.addEventListener(n, drop));
      el.addEventListener('click', e => { if (artist === playing && gone1) return on.back(); if (mini && artist === playing && !(c.moved && e.detail)) return on.unfold(); if (inSky && artist === playing && !(c.moved && e.detail)) return on.fold(); if (!(c.moved && e.detail) && !(inSky && on.visit(artist))) on.open(artist); });
      el.addEventListener('focus', () => { if (inSky && artist !== playing && el.matches(':focus-visible') && (Math.abs(c.px) > w / 2 || Math.abs(c.py) > h / 2)) sky.fit(); });
      const point = yes => () => { c.over = yes; if (calm.matches) paint(1); };
      ['pointerenter', 'focus'].forEach(n => el.addEventListener(n, point(true)));
      ['pointerleave', 'blur'].forEach(n => el.addEventListener(n, point(false)));
      circles.push(c);
      return c;
    }
    artists.forEach(join);
    const star = () => circles.find(c => c.artist === playing);
    const gapTo = c => { const s = star(); return Math.max(20, Math.hypot(c.x - s.x, c.y - s.y)); };
    const tie = l => ({ a: circles.find(c => c.artist.name === l[0]), b: circles.find(c => c.artist.name === l[1]), like: l[2], bright: 0 });
    let ties = links.map(tie);
    function leave(a) {
      const old = circles.findIndex(c => c.artist === a);
      if (old >= 0) { circles[old].el.remove(); ties = ties.filter(t => t.a !== circles[old] && t.b !== circles[old]); circles.splice(old, 1); measured = ''; }
    }
    /* One artist from the sky can join the map: whoever was asked for last */
    function invite(artist, theirs, gone = []) {
      gone.forEach(leave);
      join(artist, artists.length); ties.push(...theirs.map(tie)); measured = '';
    }
    let route = [], bridge = null, puff = 0, foot = 0, routing = false, barred = false, ring = null, mini = false, ringed = 0, x0 = null, y0 = 0, lost = 0, gone1 = false, pinX = 0, pinY = 0, beat = 1, scene = false, under = false, leant = 0; const PIN = 24, aim = document.getElementById('aim'), here = document.getElementById('here');

    /* ---------- Resting layout ---------- */

    const rx = c => Math.max(1, w / 2 - c.r - 20), ry = c => Math.max(1, h / 2 - c.r - 12);
    /* The player card needs room under the artist who's playing */
    const low = c => (c.artist === playing ? Math.max(-ry(c), ry(c) - ch - 4) : ry(c));
    const home = c => [c.artist.home[0] * rx(c), clamp(c.artist.home[1] * ry(c), -ry(c), low(c))];
    /* Home, pulled toward or pushed from the artist playing now */
    function target(c, s) {
      const [x, y] = home(c);
      if (!s || c === s || c.artist === bridge) return [x, y];
      const [sx, sy] = home(s), d = Math.hypot(c.artist.home[0] - s.artist.home[0], c.artist.home[1] - s.artist.home[1]);
      const k = lerp(1, lerp(1.25, 0.5, c.artist.lean), Math.exp(-((d / 1.5) ** 2)));
      return [clamp(sx + (x - sx) * k, -rx(c), rx(c)), clamp(sy + (y - sy) * k, -ry(c), ry(c))];
    }
    const sizeOf = c => (c.artist === playing ? 1.6 : 0.65 + 0.55 * c.artist.lean);
    const depthOf = c => (c.artist === playing ? 0.85 : lerp(-0.9, 0.6, c.artist.lean));
    /* While pulled, a circle's resting place is wherever the pointer is */
    function follow(c) {
      c.x = clamp((c.pull[0] - panX) / zoom, -rx(c), rx(c));
      c.y = clamp((c.pull[1] - panY) / zoom, -ry(c), ry(c));
    }

    function measure() {
      if (!box.offsetWidth) return; /* minimised */
      /* the sky and the links also run behind the controls above and below */
      const above = box.offsetTop, below = box.parentNode.clientHeight - above - box.offsetHeight;
      if (w !== box.offsetWidth || h !== box.offsetHeight || up !== above || down !== below) {
        up = above; down = below;
        box.style.setProperty('--up', -up + 'px'); box.style.setProperty('--down', -down + 'px');
        sky.resize(box.offsetWidth, box.offsetHeight, up, down);
      }
      w = box.offsetWidth; h = box.offsetHeight; docked = phone.matches && !mini; cw = docked || mini ? 0 : card.offsetWidth; ch = docked || mini ? 0 : card.offsetHeight;
      gap = clamp(Math.min(w, h) * 0.035, 6, 30);
      depth = Math.min(w, h) * 0.6;
      eye = Math.max(3.2 * depth, Math.hypot(w, h) * 0.95);
      const area = circles.reduce((sum, c) => sum + sizeOf(c) ** 2, 0) * Math.PI / 4;
      unit = Math.min(Math.sqrt(0.25 * Math.max(w * h * 0.4, w * h - cw * ch * 1.4) / area), Math.min(w, h) * 0.2);
      const now = [w, h, cw, ch].join();
      if (now !== measured) { measured = now; settle(); }
    }
    /* Work out where everyone ends up, always starting from home, so the same moment always gives the same map
       and nobody gets stuck on the wrong side of a neighbour */
    let measured = '', onLeft = false;
    function settle() {
      if (!w || !star()) return;
      const was = circles.map(c => [c.x, c.y, c.r]);
      circles.forEach(c => { c.r = sizeOf(c) * unit / 2; c.vx = c.vy = 0; [c.x, c.y] = home(c); });
      for (let i = 0; i < 240; i++) arrange(1 / 60);
      circles.forEach((c, i) => {
        c.tx = c.x; c.ty = c.y; c.vx = c.vy = 0;
        if (c.placed) [c.x, c.y, c.r] = was[i];
        c.placed = true;
      });
    }
    /* With animations off, jump straight to where everything ends up */
    function rest() {
      measure();
      if (!calm.matches || !w) return;
      circles.forEach(c => { c.shown = 1; c.ox = c.oy = 0; });
      yaw = pitch = 0;
      circles.forEach(c => { if (!c.pull) { c.x = c.tx; c.y = c.ty; } c.r = sizeOf(c) * unit / 2; c.z = depthOf(c); });
      paint(1);
    }

    /* Glide to the settled place. Circles may pass in front of each other on the way. */
    function step(t, dt) {
      const slow = Math.exp(-4.5 * dt);
      circles.forEach(c => {
        c.r += (sizeOf(c) * unit / 2 - c.r) * (1 - Math.exp(-5 * dt));
        c.z += (depthOf(c) - c.z) * (1 - Math.exp(-3 * dt));
        if (c.pull) { follow(c); c.vx = c.vy = 0; return; }
        const fx = 10 * (c.tx - c.x), fy = 10 * (c.ty - c.y);
        c.vx = clamp((c.vx + (fx + 16 * Math.sin(t * 0.5 + c.i * 1.9)) * dt) * slow, -900, 900);
        c.vy = clamp((c.vy + (fy + 16 * Math.cos(t * 0.43 + c.i * 2.6)) * dt) * slow, -900, 900);
        c.x += c.vx * dt; c.y += c.vy * dt;
      });
    }
    /* One step of finding room: pull everyone toward their target, then push overlaps apart */
    function arrange(dt) {
      const s = star();
      circles.forEach(c => {
        const [hx, hy] = target(c, s), k = 1 - Math.exp(-4 * dt);
        c.x += (hx - c.x) * k; c.y += (hy - c.y) * k;
      });
      for (let pass = 0; pass < 6; pass++) {
        for (let i = 0; i < circles.length; i++) for (let j = i + 1; j < circles.length; j++) {
          const a = circles[i], b = circles[j], dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1, over = a.r + b.r + gap - d;
          if (over <= 0) continue;
          /* the bigger one moves less; the one playing hardly moves */
          const ma = b.r * b.r * (a === s ? 0.1 : 1), mb = a.r * a.r * (b === s ? 0.1 : 1), all = ma + mb || 1, nx = dx / d, ny = dy / d;
          a.x -= nx * over * ma / all; a.y -= ny * over * ma / all;
          b.x += nx * over * mb / all; b.y += ny * over * mb / all;
        }
        circles.forEach(c => {
          /* keep clear of the player card */
          if (s && c !== s) {
            const top = s.y + s.r + 6, room = c.r + gap * 0.6, nx = clamp(c.x, s.x - cw / 2, s.x + cw / 2), ny = clamp(c.y, top, top + ch);
            if (Math.hypot(c.x - nx, c.y - ny) < room) {
              /* leave by the shortest way that stays on the map: left, right or below */
              const out = [[s.x - cw / 2 - room, c.y], [s.x + cw / 2 + room, c.y], [c.x, top + ch + room]]
                .filter(([x, y]) => Math.abs(x) <= rx(c) + 1 && y <= ry(c) + 1)
                .sort((p, q) => Math.hypot(p[0] - c.x, p[1] - c.y) - Math.hypot(q[0] - c.x, q[1] - c.y))[0];
              if (out) { c.x += (out[0] - c.x) * 0.5; c.y += (out[1] - c.y) * 0.5; }
            }
          }
          c.x = clamp(c.x, -rx(c), rx(c)); c.y = clamp(c.y, -ry(c), low(c));
          /* and of the zoom buttons in the corner */
          if (c !== s && c.y + c.r > h / 2 - 150 && !docked) c.x = Math.min(c.x, w / 2 - 60 - c.r);
        });
      }
    }

    /* ---------- Looking at it: turn, then zoom ---------- */

    function view(c) {
      const near = c.z * depth, s0 = eye / (eye - near), X = c.x / s0, Y = c.y / s0;
      const a = yaw + swayYaw, b = pitch + swayPitch;
      const x1 = X * Math.cos(a) + near * Math.sin(a), z1 = near * Math.cos(a) - X * Math.sin(a);
      const y1 = Y * Math.cos(b) - z1 * Math.sin(b), z2 = Y * Math.sin(b) + z1 * Math.cos(b);
      const s = Math.min(2.5, eye / Math.max(1, eye - z2));
      return { x: x1 * s * zoom + panX, y: y1 * s * zoom + panY, r: c.r / s0 * s * zoom, z: z2 / depth };
    }
    function buttons() {
      zoomOut.disabled = inSky && sky.outmost;
      zoomIn.disabled = inSky ? sky.inmost : goal.zoom >= MAX_ZOOM - 0.001;
    }
    /* Between this cloud and the whole sky */
    function go(yes) {
      if (inSky === yes) return;
      inSky = yes; grab = pinch = null; spinX = spinY = 0;
      circles.forEach(c => { c.from = c.pull = null; c.change = 0; c.over = false; c.el.classList.remove('held'); });
      box.classList.toggle('sky', yes);
      if (yes) sky.fit(0.01); else zoomTo(1);
      sky.show(true);
      if (calm.matches) mix = yes ? 1 : 0;
      buttons(); on.view(yes); rest();
    }
    function zoomTo(z, x = 0, y = 0, middle = false) {
      if (inSky) { sky.zoomAt(z, x, y, middle); return buttons(); }
      if (z < 0.97 && goal.zoom <= 1.001) return go(true);
      z = clamp(z, 1, MAX_ZOOM);
      const k = z / goal.zoom;
      goal = { zoom: z, x: clamp(x - (x - goal.x) * k, -(z - 1) * w / 2, (z - 1) * w / 2), y: clamp(y - (y - goal.y) * k, -(z - 1) * h / 2, (z - 1) * h / 2) };
      buttons();
      if (calm.matches) paint(1);
    }
    function look(dt) {
      const k = calm.matches ? 1 : 1 - Math.exp(-12 * dt);
      zoom = lerp(zoom, goal.zoom, k); panX = lerp(panX, goal.x, k); panY = lerp(panY, goal.y, k);
      if (calm.matches) { swayYaw = swayPitch = 0; return; }
      if (cardOver && !grab) return;
      const pulled = circles.some(c => c.pull), still = pulled || cardOver || circles.some(c => c.over);
      if (!still) sway += dt;
      if (!grab) {
        yaw += spinX * dt; pitch = clamp(pitch + spinY * dt, -1.2, 1.2);
        spinX *= Math.exp(-1.6 * dt); spinY *= Math.exp(-1.6 * dt);
        /* turned by hand, it stays put for a moment, then comes back to face you */
        if (pulled || performance.now() - left > 3000) {
          yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
          const back = Math.exp(-(pulled ? 9 : 1.4) * dt);
          yaw *= back; pitch *= back;
        }
      }
      const e = 1 - Math.exp(-(pulled ? 9 : 2) * dt);
      swayYaw = lerp(swayYaw, pulled ? 0 : 0.09 * Math.sin(sway * 0.45), e);
      swayPitch = lerp(swayPitch, pulled ? 0 : 0.045 * Math.sin(sway * 0.33 + 1), e);
    }

    /* ---------- Pointer: turn, pinch, wheel ---------- */

    const spot = e => { const r = box.getBoundingClientRect(); return [e.clientX - r.left - w / 2, e.clientY - r.top - h / 2]; };
    const fingers = new Map(); let swiped = false;
    const spread = () => { const [a, b] = [...fingers.values()]; return { d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 }; };
    /* Right-click an artist, or press and hold on a touch screen: their albums circle them, and the same again ends it */
    const HOLD = 500; let holding = 0, byRight = false;
    /* the wave stands in for the artist playing */
    const circleAt = el => circles.find(c => c.el === el) || (mini && card.contains(el) ? circles.find(c => c.artist === playing) : undefined);
    const orbitAt = (el, at) => { const c = circleAt(el); if (c) on.orbit(c.artist); else if (inSky) on.orbit(null, sky.artistAt(...at)); };
    /* Behind the large player the sky only turns, moves and zooms: nobody can be picked there */
    let backdrop = false;
    box.addEventListener('pointerleave', () => { mouse = null; });
    box.addEventListener('pointerdown', e => {
      /* the first finger down: whatever was still held then was let go somewhere this page couldn't see */
      if (e.isPrimary && fingers.size) { fingers.clear(); pinch = grab = null; }
      swiped = false; clearTimeout(holding);
      /* on a Mac, Control and a click is a right-click too */
      const right = byRight = e.button === 2 || (e.button === 0 && e.ctrlKey), here1 = circleAt(e.target);
      if (!right && e.pointerType !== 'mouse' && e.isPrimary && !backdrop && (e.target === box || here1)) {
        const { target, pointerId } = e, at = spot(e);
        holding = setTimeout(() => {
          if (fingers.size !== 1 || !fingers.has(pointerId) || (inSky ? !grab || grab.far > grab.slack : !here1 || here1.pull)) return;
          tapped = null; swiped = true; if (here1) { here1.from = null; here1.moved = true; }
          orbitAt(target, inSky ? fingers.get(pointerId) : at);
        }, HOLD);
      }
      /* a drag may begin on the player, the wave or an artist's pop-up too: only a press without moving is a click there */
      const over = inSky && !e.target.closest('input') && e.target.closest('.card, .pop');
      if (e.button && !(inSky && e.button === 2) || (!over && e.target.closest('.card, .zoom, .pop, .strip, .thoughts'))) return;
      fingers.set(e.pointerId, spot(e));
      if (fingers.size === 2) {
        circles.forEach(c => { c.from = c.pull = null; c.change = 0; c.moved = true; c.el.classList.remove('held'); });
        grab = tapped = null;
        pinch = spread();
        return;
      }
      if (inSky) tapped = e.target === box && !backdrop && !right ? spot(e) : null;
      if (e.target !== box && !over && !(inSky && e.target.parentNode === box)) return;
      grab = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), far: 0, slack: e.pointerType === 'mouse' ? 6 : 10, el: e.target, right: right && !backdrop && (!over || !!here1), at: spot(e), move: (moves && !backdrop) !== (e.shiftKey || e.button === 2) };
      spinX = spinY = 0;
      if (e.target === box) box.setPointerCapture(e.pointerId);
      box.classList.add('held');
    });
    box.addEventListener('pointermove', e => {
      mouse = e.pointerType === 'touch' ? null : spot(e);
      if (fingers.has(e.pointerId)) fingers.set(e.pointerId, spot(e));
      if (pinch && fingers.size === 2) {
        const now = spread();
        if (!inSky) { goal.x += now.x - pinch.x; goal.y += now.y - pinch.y; }
        if (inSky) { sky.pan(now.x - pinch.x, now.y - pinch.y); sky.zoomAt(now.d / pinch.d, now.x, now.y); buttons(); }
        else zoomTo(goal.zoom * now.d / pinch.d, now.x, now.y);
        if (pinch) pinch = now;
        return;
      }
      if (!grab || e.pointerId !== grab.id) return;
      if (e.pointerType === 'mouse' && !e.buttons) return letGo(e);
      if (inSky) {
        const dx = e.clientX - grab.x, dy = e.clientY - grab.y;
        const [sx, sy] = spot(e);
        /* how far from where it began, so a finger that only trembles stays put */
        grab.far = Math.max(grab.far, Math.hypot(sx - grab.at[0], sy - grab.at[1])); Object.assign(grab, { x: e.clientX, y: e.clientY });
        if (grab.far > grab.slack) {
          tapped = null;
          const c = circles.find(o => o.el === grab.el);
          if (c && !c.moved) { c.moved = true; c.el.setPointerCapture(e.pointerId); }
          if (!swiped) { swiped = true; if (!c) box.setPointerCapture(e.pointerId); }
          /* dragging turns the sky or moves it; Shift or the right button does the other one */
          if (grab.move) sky.pan(dx, dy); else sky.turn(dx, dy);
          buttons();
        }
        return;
      }
      const k = 1 / (Math.min(w, h) * 0.55), dx = (e.clientX - grab.x) * k, dy = -(e.clientY - grab.y) * k, now = performance.now(), dt = Math.max(8, now - grab.t) / 1000;
      yaw += dx; pitch = clamp(pitch + dy, -1.2, 1.2);
      spinX = clamp(dx / dt, -4, 4); spinY = clamp(dy / dt, -4, 4);
      Object.assign(grab, { x: e.clientX, y: e.clientY, t: now });
      if (calm.matches) paint(1);
    });
    const letGo = e => {
      fingers.delete(e.pointerId);
      if (fingers.size < 2) pinch = null;
      if (e.isPrimary) clearTimeout(holding);
      if (!grab || e.pointerId !== grab.id) return;
      if (inSky && tapped && e.type === 'pointerup') { sky.tap(...tapped); buttons(); }
      if (inSky && grab.right && grab.far <= grab.slack && e.type === 'pointerup') orbitAt(grab.el, grab.at);
      tapped = null;
      if (performance.now() - grab.t > 90) spinX = spinY = 0;
      grab = null; left = performance.now();
      box.classList.remove('held');
    };
    ['pointerup', 'pointercancel'].forEach(n => addEventListener(n, letGo));
    box.addEventListener('click', e => { if (swiped && e.detail) { e.preventDefault(); e.stopPropagation(); } swiped = false; }, true);
    /* in the sky a right-click counts once the button is up, because dragging with it moves the sky */
    box.addEventListener('contextmenu', e => {
      const c = circleAt(e.target); if (!inSky && !c || (!c && e.target.closest('.card, .pop, .strip, .thoughts'))) return;
      e.preventDefault(); if (!inSky && byRight) orbitAt(e.target);
    });
    /* Arrow keys turn, Shift and arrows move, + and - zoom */
    box.addEventListener('keydown', e => {
      const c = circles.find(o => o.el === e.target), way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (e.target !== box && !c || e.altKey || e.ctrlKey || e.metaKey) return;
      if ((e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) && !backdrop) { e.preventDefault(); byRight = false; return void on.orbit(c && c.artist, sky.chosen && sky.chosen.id); }
      /* on your own map, arrows go from artist to artist */
      if (!inSky) {
        if (!way) return;
        const from = c || star();
        const next = !c ? from : circles.filter(o => o !== c).map(o => { const x = o.sx - c.sx, y = o.sy - c.sy, d = Math.hypot(x, y) || 1, k = (x * way[0] + y * way[1]) / d; return { o, k, d: d * (2 - k) }; }).filter(o => o.k > 0.5).sort((p, q) => p.d - q.d).map(o => o.o)[0];
        e.preventDefault(); if (next) next.el.focus({ preventScroll: true });
        return;
      }
      if (backdrop && e.key === 'Enter') return;
      /* in the sky too, once an artist is picked. Escape lets go, and the arrows turn the sky again */
      if (c && !way) return;
      if (e.key === 'Enter' || (e.key === 'Escape' && sky.chosen)) { e.preventDefault(); if (e.key === 'Enter') on.enter(); else sky.choose(null); return; }
      if (way && !e.shiftKey && (c || sky.chosen)) { e.preventDefault(); if (c) box.focus({ preventScroll: true }); on.hop(c && c.artist, ...way); return; }
      const by = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key], z = { '+': 1.6, '=': 1.6, '-': 1 / 1.6, _: 1 / 1.6 }[e.key];
      if (by) { if ((moves && !backdrop) !== e.shiftKey) sky.pan(by[0] * 60, by[1] * 60); else sky.turn(by[0] * 60, by[1] * 60); } else if (z) zoomTo(z); else return;
      e.preventDefault(); buttons();
    });
    box.addEventListener('wheel', e => {
      if (e.target.closest('.strip, .thoughts')) return;
      e.preventDefault();
      const by = e.deltaY * (e.deltaMode === 1 ? 16 : 1) * (e.ctrlKey ? 0.01 : 0.0018);
      const f = Math.exp(-clamp(by, -0.6, 0.6) * (inSky ? 1.4 : 1));
      zoomTo(inSky ? f : goal.zoom * f, ...spot(e));
    }, { passive: false });
    zoomIn.addEventListener('click', () => zoomTo(inSky ? 2 : goal.zoom * 1.5, 0, 0));
    zoomOut.addEventListener('click', () => zoomTo(inSky ? 0.5 : goal.zoom / 1.5));
    zoomAll.addEventListener('click', () => { if (inSky) { if (sky.out) go(false); else { sky.fit(); buttons(); } } else if (goal.zoom <= 1.001) go(true); else zoomTo(1); });
    card.addEventListener('pointerenter', () => { cardOver = true; });
    card.addEventListener('pointerleave', () => { cardOver = false; });

    /* ---------- Drawing ---------- */

    /* How far a circle leans from the mouse. The one right under it stays put, so it can be clicked. */
    function lean(c, v, ease) {
      let tx = 0, ty = 0;
      if (mouse && !grab && !inSky && !calm.matches && !cardOver && c.artist !== playing && !circles.some(o => o.pull)) {
        const dx = v.x - mouse[0], dy = v.y - mouse[1], d = Math.hypot(dx, dy) || 1, edge = d - v.r;
        const push = gap * 1.4 * smooth(1 - edge / 220) * smooth(edge / 30);
        tx = dx / d * push; ty = dy / d * push;
      }
      c.ox += (tx - c.ox) * ease; c.oy += (ty - c.oy) * ease;
    }

    /* Wisps: every link is a soft strand, thicker when it leads somewhere likely. The planned route is dark. */
    const own = wisps.getContext('2d'); let pen = own, blank = false, apart = true;
    const bend = (a, b, k) => { const x = (a.sx + b.sx) / 2, y = (a.sy + b.sy) / 2; return [w / 2 + x - (b.sy - a.sy) * k, h / 2 + y + (b.sx - a.sx) * k]; };
    function strand(a, b, k, wide, color) {
      pen.lineWidth = wide; pen.strokeStyle = color;
      pen.beginPath(); pen.moveTo(w / 2 + a.sx, h / 2 + a.sy);
      pen.quadraticCurveTo(...bend(a, b, k), w / 2 + b.sx, h / 2 + b.sy); pen.stroke();
    }
    function draw(ease) {
      const dpr = Math.min(2, devicePixelRatio || 1), W = Math.round(w * dpr), H = Math.round((h + up + down) * dpr);
      const empty = inSky && mix === 1 && (routing || circles.every(c => c.behind || Math.abs(c.sx) > w || Math.abs(c.sy) > h + up + down) && !bridge);
      if (empty && blank) return;
      /* while the sky moves, on the layer the sky is drawing its names on, unless albums lie in between */
      const onto = inSky && mix === 1 && !ring && !empty ? sky.shared : null, show = !empty && !onto;
      if (show !== apart) { apart = show; wisps.style.display = show ? '' : 'none'; }
      blank = empty;
      if (onto) { const k = sky.frame.dpr; pen = onto; pen.save(); pen.setTransform(k, 0, 0, k, 0, up * k); strands(ease); pen.restore(); pen = own; return; }
      if (wisps.width !== W || wisps.height !== H) { wisps.width = W; wisps.height = H; }
      pen.setTransform(dpr, 0, 0, dpr, 0, up * dpr);
      pen.clearRect(0, -up, w, h + up + down);
      if (!empty && !(routing && inSky)) strands(ease);
    }
    function strands(ease) {
      pen.lineCap = 'round';
      const ink = THEME.dark ? '255, 255, 255' : '0, 0, 0', mist = THEME.dark ? '150, 165, 190' : '110, 125, 145';
      const thick = lerp(clamp(unit / 60, 0.6, 1.6) * Math.sqrt(zoom), 0.55, mix), quiet = 1 - 0.55 * mix;
      const lit = c => (c.artist === playing ? 1 : c.artist.lean);
      /* a dotted line back to where a pulled artist belongs */
      if (mix > 0.5) {
        pen.strokeStyle = `rgba(${mist}, .8)`; pen.lineWidth = 1.5; pen.setLineDash([1, 5]);
        circles.forEach(c => { if (!c.home || c.behind || Math.hypot(c.home[0] - c.px, c.home[1] - c.py) < c.pr + 12) return; pen.beginPath(); pen.moveTo(w / 2 + c.home[0], h / 2 + c.home[1]); pen.lineTo(w / 2 + c.sx, h / 2 + c.sy); pen.stroke(); });
        pen.setLineDash([]);
      }
      ties.forEach(t => {
        const planned = route.some(([p, q]) => (t.a.artist === p && t.b.artist === q) || (t.a.artist === q && t.b.artist === p));
        t.bright += ((planned ? 1 : 0) - t.bright) * ease * 0.5;
        const flow = t.like * Math.min(lit(t.a), lit(t.b)), k = 0.09 * (t.a.i % 2 ? 1 : -1), shown = Math.min(t.a.shown, t.b.shown);
        strand(t.a, t.b, k, thick * (5 + 20 * flow), `rgba(${mist}, ${0.13 * shown * quiet})`);
        strand(t.a, t.b, k, thick * (1.5 + 7 * flow), `rgba(${mist}, ${(0.2 + 0.2 * flow) * shown * quiet})`);
        if (t.bright > 0.02) strand(t.a, t.b, k, thick * 3.5, `rgba(${ink}, ${0.85 * t.bright * shown})`);
        t.k = k;
      });
      /* A pick with no link to follow gets a temporary bridge */
      const s = star(), far = bridge && circles.find(c => c.artist === bridge);
      if (far && s) { pen.setLineDash([2, 10]); strand(s, far, 0.16, 4, `rgba(${ink}, .85)`); pen.setLineDash([]); }
      if (calm.matches || !route.length || !s) return;
      /* A small puff drifts along the next step */
      const to = circles.find(c => c.artist === route[0][1]), t = ties.find(o => (o.a === s && o.b === to) || (o.a === to && o.b === s));
      const [mx, my] = bend(s, to, t ? (t.a === s ? t.k : -t.k) : 0.16), u = puff % 1, q = 1 - u;
      pen.fillStyle = `rgba(${ink}, ${Math.sin(Math.PI * u)})`;
      pen.beginPath();
      pen.arc(q * q * (w / 2 + s.sx) + 2 * q * u * mx + u * u * (w / 2 + to.sx), q * q * (h / 2 + s.sy) + 2 * q * u * my + u * u * (h / 2 + to.sy), 5 * thick, 0, 7);
      pen.fill();
      puff += beat / 200;
    }

    /* Behind the large player: a ring and the song's name where the artist playing is */
    function mark(s) {
      const r = s.sr, x = w / 2 + s.sx, y = h / 2 + s.sy;
      here.style.transform = `translate(${x}px,${y}px)`;
      /* the name goes on whichever side has room */
      const left = x + r + 14 + here.lastElementChild.offsetWidth > w - scene.room;
      if (here.classList.contains('left') !== left) here.classList.toggle('left', left);
      const n = here.lastElementChild.offsetWidth, a = left ? s.sx - r - 14 - n : s.sx - r - 10;
      sky.avoid([[a, s.sy - r - 10, a + n + 2 * r + 24, s.sy + r + 10]]);
      /* the big portrait makes way if it would cover the spot */
      const wide = Math.min(w * 0.14, 170), covers = x < 28 + wide + 32 && y + up < 80 + wide + 26;
      if (covers !== under) { under = covers; on.under(covers); }
    }

    /* Where the circles sit in the sky: their own spot, nudged apart so they can all be tapped. Each keeps the nudge it had
       (nx, ny) and changes it little by little, so while the galaxy turns two that cross slide around each other. Worked out
       afresh for every picture, they would swap sides in one go and knock their neighbours along */
    function pins() {
      const s0 = star(), well = sky.frame.well, near = 1 - smooth((Math.log2(Math.max(1, sky.s / 1100)) - 1) / 3);
      circles.forEach(c => {
        /* gravity: likely picks are pulled toward whoever is playing, unlikely ones pushed off. Close up, everyone is where they belong */
        const to = c === s0 || !well.on ? 0 : lerp(-0.22, 0.55, c.artist.lean) * near;
        c.tug = calm.matches ? to : c.tug + (to - c.tug) * (1 - 0.94 ** beat);
        const home = sky.warp(c.pin), at = home.map((v, i) => v + (s0.pin[i] - v) * c.tug);
        const [hx, hy, hs] = sky.px(...home); c.home = hs ? [hx, hy] : null;
        const [x, y, s, off] = sky.px(...at), close = smooth(Math.log2(Math.max(1, s / 1100)) / 5);
        c.px = x; c.py = y; c.behind = s ? 0 : 1; c.far = off;
        c.pr = (c.artist === playing ? lerp(17, 30, close) : lerp(9, 22, close)) * clamp(1.15 / Math.sqrt(off || 1), 0.7, 1.4);
      });
      if (scene) { s0.pr = 17; return; }
      const seen = circles.filter(c => !c.behind), fresh = c => c.nx === undefined;
      circles.forEach(c => { if (c.behind) c.nx = undefined; });
      /* with animations off there is no next picture to go on in, so it is all done in this one */
      for (let turns = calm.matches ? 80 : 1; turns; turns--) {
        const keep = Math.exp(-0.05 * beat), most = calm.matches ? Infinity : 2 * beat;
        seen.forEach(c => { c.qx = c.px + (fresh(c) ? 0 : c.nx * keep); c.qy = c.py + (fresh(c) ? 0 : c.ny * keep); });
        for (let pass = 0, moved = true; pass < 10 && moved; pass++) { moved = false; for (let i = 0; i < seen.length; i++) for (let j = i + 1; j < seen.length; j++) {
          const a = seen[i], b = seen[j], dx = b.qx - a.qx, dy = b.qy - a.qy || 0.01, d = Math.hypot(dx, dy), over = (a.pr + b.pr + 2 - d) / 2;
          if (over > 0) { moved = true; a.qx -= dx / d * over; a.qy -= dy / d * over; b.qx += dx / d * over; b.qy += dy / d * over; }
        } }
        seen.forEach(c => {
          const x = c.qx - c.px, y = c.qy - c.py;
          if (fresh(c)) { c.nx = x; c.ny = y; return; }
          const by = Math.hypot(x - c.nx, y - c.ny), k = by > most ? most / by : 1; c.nx += (x - c.nx) * k; c.ny += (y - c.ny) * k;
        });
      }
      seen.forEach(c => { c.px += c.nx; c.py += c.ny; });
    }
    function paint(ease) {
      look(calm.matches ? 0 : 1 / 60);
      const m = smooth(mix);
      if (m) pins();
      if (m !== faded) { faded = m; sky.layers.forEach(l => { l.style.opacity = m; }); }
      let named = null;
      circles.forEach(c => {
        c.big += ((c.over && !c.pull ? 1.05 : 1) - c.big) * ease;
        const v = view(c), s = c.el.style;
        if (c.pull) [c.sx, c.sy] = c.pull;
        else { lean(c, v, ease * 0.5); c.sx = v.x + c.ox; c.sy = v.y + c.oy; }
        if (m) { c.sx = lerp(c.sx, c.px, m); c.sy = lerp(c.sy, c.py, m); v.r = lerp(v.r, c.pr, m); v.z = lerp(v.z, clamp(1.4 - (c.far || 1), -0.9, 0.9), m); }
        c.sr = v.r;
        /* the one playing never leaves: out of view, their portrait waits at the edge, on the side where they are */
        let X = c.sx, Y = c.sy, kept = false;
        if (c.artist === playing) {
          const away = !scene && inSky && m === 1 && !routing && !!(c.behind || Math.abs(c.px) > w / 2 || Math.abs(c.py) > h / 2);
          if (away !== gone1) { gone1 = away; on.away(away); }
          lost = calm.matches ? +away : clamp(lost + (away ? ease : -ease) * 0.8, 0, 1); kept = away || (lost > 0 && !routing);
          if (kept) {
            const pad = PIN + 46, l = pad - w / 2, r = w / 2 - pad - 58, t = pad - h / 2, b = Math.max(t + 1, h / 2 - pad - (foot ? foot + 8 : 0) - (w < 600 && pop.classList.contains('on') ? ph + 8 : 0)), mx = (l + r) / 2, my = (t + b) / 2, k = smooth(lost);
            let [dx, dy] = c.behind ? sky.toward(sky.warp(c.pin)) : [c.px - mx, c.py - my]; if (!dx && !dy) dy = 1;
            const q = Math.min((r - l) / 2 / Math.max(1e-9, Math.abs(dx)), Math.max(20, b - t) / 2 / Math.max(1e-9, Math.abs(dy))), far = Math.hypot(dx, dy), rim = c.behind ? q : Math.min(1, q);
            const x1 = c.behind ? mx + dx * q : clamp(c.px, -w / 2 - 40, w / 2 + 40), y1 = c.behind ? my + dy * q : clamp(c.py, -h / 2 - 40, h / 2 + 40);
            /* on a phone, someone else's albums take up the middle, so it waits beside the player */
            const aside = ring && w < 600; let goX = mx + dx * rim;
            /* with more room it goes to the left of the albums: their card is on the right */
            if (ring && !aside && Math.abs(goX - ring.x) < ring.rx + PIN + 8 && Math.abs(my + dy * rim - ring.y) < ring.ry + PIN + 8) goX = Math.max(l, ring.x - ring.rx - PIN - 34);
            X = lerp(x1, aside ? w / 2 - 48 : goX, k); Y = lerp(y1, aside ? 54 - h / 2 : my + dy * rim, k); v.r = lerp(v.r, PIN, k); v.z = 0.9;
            const ux = dx / far, uy = dy / far, out = v.r + (mini ? 35 : 15);
            aim.hidden = false; aim.style.opacity = k * c.shown; aim.style.transform = `translate(${w / 2 + X + ux * out}px,${h / 2 + Y + uy * out}px) rotate(${Math.atan2(uy, ux)}rad)`;
          } else if (!aim.hidden) aim.hidden = true;
          pinX = X; pinY = Y; c.pinR = v.r;
        }
        /* the browser redoes its layout for every style that is set, so set only what is new */
        const put = (o, key, name, value) => { if (c[key] !== value) { c[key] = value; o[name] = value; } };
        const size = v.r * 2 + 'px'; if (c.wasSize !== size) { c.wasSize = size; s.width = s.height = size; }
        put(s, 'wasAt', 'transform', `translate(${w / 2 + X - v.r}px,${h / 2 + Y - v.r}px) scale(${c.big * (0.7 + 0.3 * c.shown)})`);
        const gone = !kept && m > 0.5 && (c.behind || routing || (ring && (e => e < 1 && e > 0.03)(((c.px - ring.x) / ring.rx) ** 2 + ((c.py - ring.y) / ring.ry) ** 2)));
        put(s, 'wasSeen', 'opacity', c.shown * (gone ? 0 : 1)); put(s, 'wasHid', 'visibility', gone ? 'hidden' : '');
        put(s, 'wasZ', 'zIndex', c.pull ? 900 : Math.round(400 + 200 * v.z));
        /* further away is paler */
        put(c.im.style, 'wasPale', 'opacity', c.pull ? 1 : lerp(0.5, 1, smooth((v.z + 1.1) / 1.5)));
        if (c.pull || (c.over && !(named && named.pull))) named = c;
      });
      draw(ease);
      const s = star();
      if (scene) { if (s) mark(s); } else if (s) {
        /* in the sky, keep clear of the buttons at the top, the count at the bottom and the zoom buttons */
        /* beside a route or someone's albums, the player waits in the corner */
        const r = s.pinR * s.big;
        /* put away, the player is a wave around its artist, or a flat one at the edge when they are out of view */
        let bw = cw, bh = ch;
        if (mini) {
          const round = !(m > 0.5 && (s.behind || routing)) || (mini && gone1);
          bw = round ? 2 * Math.round(r + 24) : 136; bh = round ? bw : 44;
          if (bw !== ringed) { ringed = bw; card.style.width = bw + 'px'; card.style.height = bh + 'px'; }
          if (card.classList.contains('round') !== round) card.classList.toggle('round', round);
          if (round) { x0 = w / 2 + pinX - bw / 2; y0 = h / 2 + pinY - bh / 2; } else x0 = null;
        }
        const corner = (routing || (ring && !mini)) && m, edge = w - 66; const high = Math.max(4, h - bh - 4 - (foot ? foot + 8 : 4) * m);
        let x = clamp(w / 2 + pinX - bw / 2, 4, Math.max(4, w - bw - 4 - 60 * m)), y = clamp(h / 2 + pinY + r + 6, 4, high);
        /* in the galaxy it sits right beside its artist: on the right, or on the left if there is no room */
        if (w >= 600 && m && !corner && !mini) {
          const off = r + (gone1 ? 34 : 10), right = w / 2 + pinX + off, left = w / 2 + pinX - off - bw;
          onLeft = left > 4 && right + bw > edge - (onLeft ? 30 : 0);
          x = lerp(x, clamp(onLeft ? left : right, 4, Math.max(4, edge - bw)), m); y = lerp(y, clamp(h / 2 + pinY - bh / 2, 4, high), m);
        }
        /* on a phone, with their portrait low at the edge, it goes above it */
        if (gone1 && w < 600 && pinY > 0) y = clamp(h / 2 + pinY - r - 34 - bh, 4, high);
        /* and it stays off the card about whoever was tapped */
        if (gone1 && w < 600 && pop.classList.contains('on')) { const low = h - ph - 16 - (foot ? foot + 8 : 0) - bh, p = h / 2 + pinY; if (y > low) y = p + r + 30 > low && p - r - 30 < low + bh ? 4 : Math.max(4, low); if (p + r + 30 > y && p - r - 30 < y + bh) x = pinX < 0 ? w - bw - 4 : 4; }
        if (mini && x0 !== null) { x = x0; y = y0; } else if (corner) {
          x = 8; y = 4;
          /* the portrait waiting at the edge may be in that corner */
          if (gone1 && w / 2 + pinX - r - 30 < x + bw && h / 2 + pinY - r - 30 < y + bh) { if (w >= 600) y = high; else if (!ring) x = w - bw - 4; }
        }
        if (mini) {
          /* the small look at the song goes under the artist, or above them low down, and stays on screen */
          const high1 = y + bh + 74 > h - (foot ? foot + 8 : 0), aside = Math.round(clamp(x + bw / 2, 113, Math.max(113, w - 113)) - x - bw / 2);
          if (card.classList.contains('high') !== high1) card.classList.toggle('high', high1);
          if (aside !== leant) { leant = aside; card.style.setProperty('--aside', aside + 'px'); }
        }
        if (docked) { x = 8; y = h + 6; }
        /* in a cluster it is a bar at the bottom, and the galaxy runs behind it. Skip lies on its end: see style.css */
        if (barred) { x = docked ? 8 : (w - cw) / 2; y = h - (docked ? 72 : 84); }
        card.style.transform = `translate(${x}px,${y}px)`;
        card.style.opacity = s.shown;
        const over = place(w, h, x, y, bw, bh);
        if (m) sky.avoid([[x - w / 2, y - h / 2, x - w / 2 + bw, y - h / 2 + bh], [w / 2 - 62, h / 2 - (phone.matches ? 60 + foot : 146), w / 2, h / 2], [-w / 2, h / 2 - foot - 30, w / 2, foot ? h / 2 : -h], ...(over ? [over] : []), ...(gone1 ? [[pinX - r - 30, pinY - r - 30, pinX + r + 30, pinY + r + 30]] : []),
          ...(routing ? [] : circles).map(c => [c.sx - c.sr, c.sy - c.sr, c.sx + c.sr, c.sy + c.sr])]);
      }
      if (calm.matches) sky.tick(performance.now(), 0);
      who.style.opacity = named && (named !== s || named.pull) ? 1 : 0;
      if (!named) return;
      const change = named.change, text = named.artist.name + (change > 0.2 ? ': more' : change < -0.2 ? ': less' : '');
      if (who.textContent !== text) who.textContent = text;
      const half = who.offsetWidth / 2, y = Math.min(h / 2 + named.sy + named.sr * 1.05 + 4, h - who.offsetHeight - 2);
      who.style.transform = `translate(${clamp(w / 2 + named.sx, half + 4, w - half - 4) - half}px,${y}px)`;
    }

    /* The card about whoever was tapped goes beside them and their albums. On a phone it sits at the bottom */
    const pop = document.getElementById('pop'); let popAt = '', pw = 0, ph = 0;
    new ResizeObserver(() => { pw = pop.offsetWidth; ph = pop.offsetHeight; if (calm.matches) rest(); }).observe(pop, { box: 'border-box' });
    function place(w, h, cx, cy, cw, ch) {
      const c = !pop.hidden && sky.chosen, f = c && sky.spotted(c.id);
      if (pop.classList.contains('on') !== !!f) pop.classList.toggle('on', !!f);
      if (!f) return null;
      let x = 8, y = h - ph - 8 - (foot ? foot + 8 : 0);
      if (w >= 600) {
        const r = ring && Math.abs(ring.x - f.x) < 2 ? ring.rx - 6 : f.r + 14, right = w / 2 + f.x + r, left = w / 2 + f.x - r - pw;
        x = right + pw < w - 70 || left < 8 ? Math.min(right, w - pw - 70) : left;
        y = clamp(h / 2 + f.y - ph / 2, 4, Math.max(4, h - ph - 12 - (foot ? foot + 12 : 0)));
        /* on the left it goes under the player */
        if (x < cx + cw && x + pw > cx && y < cy + ch) {
          const under = cy + ch + 8, low = h - ph - 12 - (foot ? foot + 12 : 0);
          /* no room there: then beside the player, on the side that has some */
          if (under <= low || !foot) y = Math.min(under, Math.max(4, h - ph - 8)); else if (cx + cw + 8 + pw < w - 70) x = cx + cw + 8; else if (cx - pw - 8 > 4) x = cx - pw - 8; else y = Math.max(4, low);
        }
      }
      const at = w < 600 ? '' : `translate(${Math.round(x)}px,${Math.round(y)}px)`;
      if (at !== popAt) pop.style.transform = popAt = at;
      return [x - w / 2, y - h / 2, x - w / 2 + pw, y - h / 2 + ph];
    }

    let before = performance.now(), born = before;
    function frame(now) {
      if (calm.matches) return rest();
      if (!box.offsetWidth) { before = now; cardOver = false; circles.forEach(c => { c.over = false; }); return requestAnimationFrame(frame); }
      const gone = Math.max(0, now - before) / 1000; beat = Math.min(4, gone * 60);
      before = now;
      const way = inSky ? 1 : 0;
      if (mix !== way) { mix = clamp(mix + (inSky ? 1 : -1) * gone / 0.8, 0, 1); if (!mix) sky.show(false); }
      sky.tick(now, Math.min(0.05, gone), gone * 1000);
      if (inSky) buttons();
      /* as many equal steps as the time that passed needs, so it moves on every frame, however fast the screen is */
      const late = Math.min(0.1, gone), steps = Math.ceil(late * 60 - 0.05) || 1;
      /* everything holds still while the pointer is on the player card */
      if (!cardOver && mix < 1 && late) for (let i = 0; i < steps; i++) step(now / 1000, late / steps);
      circles.forEach(c => { c.shown = smooth((now - born - c.i * 60) / 700); });
      paint(1 - Math.exp(-14 * Math.min(0.05, gone)));
      requestAnimationFrame(frame);
    }
    calm.addEventListener('change', () => { before = performance.now(); if (calm.matches) rest(); else requestAnimationFrame(frame); });
    new ResizeObserver(rest).observe(box);
    new ResizeObserver(rest).observe(card);
    sky.changed = () => { if (calm.matches && inSky && w) { paint(1); buttons(); } };
    sky.show(true); box.classList.add('sky');
    requestAnimationFrame(frame);

    /* Call after changing who is playing or the agent's plan */
    return { set mini(yes) { if (mini === yes) return; mini = yes; cardOver = false; ringed = 0; if (!yes) { card.style.width = card.style.height = ''; card.classList.remove('round'); } measure(); rest(); }, back: () => on.back(), set scene(o) { scene = o; here.hidden = !o; if (!o && under) on.under(under = false); rest(); }, go, invite, leave, measure, set backdrop(yes) { backdrop = yes; grab = pinch = tapped = null; fingers.clear(); box.classList.remove('held'); }, tie(list) { ties.push(...list.map(tie)); }, untie(a, b) { ties = ties.filter(t => !(t.a.artist === a && t.b.artist === b) && !(t.a.artist === b && t.b.artist === a)); }, set barred(yes) { barred = yes; measure(); if (calm.matches) rest(); }, set foot(v) { foot = v; if (calm.matches) rest(); }, set ring(o) { const was = ring; ring = o; if (calm.matches && !was !== !o) setTimeout(rest); }, set routing(yes) { routing = yes; if (calm.matches) rest(); }, get docked() { return phone.matches; }, placeOf: a => circles.find(c => c.artist === a).pin, get moves() { return moves; }, set moves(yes) { moves = yes; }, update(nowPlaying, plannedRoute, temporaryBridge) {
      if (playing !== nowPlaying) puff = 0;
      playing = nowPlaying; route = plannedRoute; bridge = temporaryBridge;
      sky.star(star().pin);
      circles.forEach(c => { c.el.classList.toggle('now', c.artist === playing); c.el.setAttribute('aria-label', c.artist.name + (c.artist === playing ? ', playing now' : '')); });
      measured = '';
      rest();
    } };
  };
})();
