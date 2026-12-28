/* The sky: every artist in one 3D space, drawn like an online street map with depth.
   - Far out, soft puffs whose thickness is a real count of the artists there. They cost the same for a thousand artists or ten million.
   - Closer, dots. Space is cut into cubes. Each cube holds its best-known artists and leaves the rest to eight smaller
     cubes, so going closer only ever adds dots. Only cubes in view are fetched, the biggest on screen first, up to a fixed
     number of dots, and each is drawn in one go by the graphics chip.
   - Closest, a few dozen artists get a picture, a name and links to the artists nearest them.
   The artists come from MusicBrainz (see map/); the drawing doesn't know that. Nothing is redrawn while nothing moves. */
(function () {
  'use strict';
  const D = window.SKY_DATA, calm = matchMedia('(prefers-reduced-motion: reduce)');
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v)), smooth = t => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
  const FILES = CORE.mapAt + '2/', NAMED = 9, SOON = 6, BIGGEST = 24, MAX_NAMED = 140, MAX_FAR = 200, FAINT = 0.3, LINKED = 60, KEEP = 700, MOST_DOTS = 60000, FINEST = 90;

  /* ---------- Cubes ---------- */

  const tiles = D.tiles.map(([z, x, y, k, own, total, file], i) => ({ i, z, x, y, k, own, total, file, size: 2 ** -z, X: x * 2 ** -z, Y: y * 2 ** -z, Z: k * 2 ** -z, kids: [], data: null, styles: null, buf: null, used: 0, glow: 0, first: 0 }));
  const byKey = new Map(tiles.map(t => [[t.z, t.x, t.y, t.k].join(), t])), files = [];
  let n = 0;
  tiles.forEach(t => {
    t.first = n; n += t.own;
    (files[t.file] = files[t.file] || { tiles: [], state: 0 }).tiles.push(t);
    if (t.z) byKey.get([t.z - 1, t.x >> 1, t.y >> 1, t.k >> 1].join()).kids.push(t);
  });
  const root = tiles[0], rgb = D.styles.map(s => s.rgb);
  /* Uncharted: artists with no genre, and no language either. They are spread around the clouds, so their place says nothing
     about how they sound. Its name stands where there are many of them and nobody else, clear of the other names on a phone
     and on a computer. A new map needs a new look at this place */
  const LOST = D.styles.map(s => s.g < 0), uncharted = D.styles.find(s => s.g < 0 && !s.lang);
  if (uncharted) Object.assign(uncharted, { name: 'Uncharted', at: [0.57, 0.61, 0.75], lost: true });
  let changed = () => {}, loads = 0;
  function fetchFile(i) {
    const f = files[i];
    if (f.state) return;
    f.state = 1;
    const s = document.createElement('script');
    s.src = FILES + 't' + i + '.js';
    s.onerror = () => { s.remove(); setTimeout(() => { f.state = 0; changed(); }, 4000); };
    s.onload = () => s.remove();
    document.head.append(s);
  }
  window.skyTile = (i, text) => {
    const raw = atob(text), f = files[i];
    let p = 0;
    f.tiles.forEach(t => {
      const at = new Uint16Array(t.own * 3), st = new Uint8Array(t.own);
      for (let k = 0; k < t.own; k++, p += 5) {
        /* 11 bits each for x and y inside the cube, 10 for z, then 8 for the style */
        const low = (raw.charCodeAt(p) | raw.charCodeAt(p + 1) << 8 | raw.charCodeAt(p + 2) << 16 | raw.charCodeAt(p + 3) << 24) >>> 0, high = raw.charCodeAt(p + 4);
        at[k * 3] = (low & 2047) * 32; at[k * 3 + 1] = (low >>> 11 & 2047) * 32; at[k * 3 + 2] = (low >>> 22) * 64; st[k] = high;
      }
      t.data = at; t.styles = st; t.known = st.reduce((n, s) => n + !LOST[s], 0);
    });
    f.state = 2; loads++;
    changed();
  };
  const trueSpot = (t, k) => { const b = t.data, j = k * 3, s = t.size / 65536; return [t.X + b[j] * s, t.Y + b[j + 1] * s, t.Z + b[j + 2] * s]; };
  const tileOf = id => { let lo = 0, hi = tiles.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (tiles[m].first <= id) lo = m; else hi = m - 1; } return tiles[lo]; };
  /* How many in a cube and everything inside it have a genre. Where that hasn't loaded, the share in the cube around it stands in */
  let sums = null, summed = -1;
  function charted(t) {
    if (summed !== loads) {
      sums = new Float64Array(tiles.length); summed = loads;
      const sum = (o, share) => { const part = o.data && o.own ? o.known / o.own : share; return (sums[o.i] = o.own * part + o.kids.reduce((n, k) => n + sum(k, part), 0)); };
      sum(root, D.known / D.total);
    }
    return sums[t.i];
  }
  /* Better-known artists sit in bigger cubes, so they grow first as you get closer */
  const reach = t => t.size * 0.0021;

  /* ---------- Names ---------- */

  /* Names come in their own files, fetched only for the part of the sky you're close to. The first character says
     what the artist is (1 a person, 2 a group, 0 not known) and, from 256 up, which sub-genre of their style too. */
  const called = [], asked4 = new Set();
  function add(src, failed) {
    const s = document.createElement('script');
    s.src = FILES + src; s.onerror = () => { s.remove(); setTimeout(failed, 4000); }; s.onload = () => s.remove();
    document.head.append(s);
  }
  function fetchNames(i) { if (asked4.has(i)) return; asked4.add(i); add('n' + i + '.js', () => { asked4.delete(i); changed(); }); }
  window.skyNames = (i, text) => { const l = text.split('\n'); let p = 0; files[i].tiles.forEach(t => { called[t.i] = l.slice(p, p + t.own); p += t.own; }); changed(); };
  function entry(id) { const t = tileOf(id), l = called[t.i]; if (!l) { fetchNames(t.file); return ''; } return l[id - t.first]; }
  const nameOf = id => entry(id).slice(1), mark = id => { const c = entry(id).charCodeAt(0) || 48; return c < 256 ? [c - 48, -1] : [(c - 256) % 3, Math.floor((c - 256) / 3)]; }, kindOf = id => mark(id)[0];
  /* The finest level: sub-genres, each with its own spot inside its style */
  const kinds = D.styles.filter(o => o.at && !o.lang && !o.lost), tongues = D.styles.filter(o => o.at && o.lang);
  const subs = D.subs.map(([name, s, x, y, z, count]) => ({ name, s, g: D.styles[s].g, at: [x, y, z], count, sub: true })), subsOf = D.styles.map((_, i) => subs.filter(o => o.s === i));

  /* The best-known artists by name, for asking. One bigger file, fetched the first time it's needed. */
  const flat = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, ' and ').replace(/['’.]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  let book = null, opening = null, opened = null;
  window.skyFind = text => {
    book = text.split('\n').map((l, rank) => { const [name, id, album] = l.split('\t'); return { name, id: parseInt(id, 36), album, rank, flat: flat(name) }; });
    book.exact = new Map(); book.forEach(o => { if (!book.exact.has(o.flat)) book.exact.set(o.flat, o); });
    book.byId = new Map(); book.forEach(o => { if (!book.byId.has(o.id)) book.byId.set(o.id, o); });
    const once = new Set(); book.twice = new Set(); book.forEach(o => (once.has(o.flat) ? book.twice : once).add(o.flat));
    opened(book);
  };
  function openBook() {
    if (!opening) { opening = new Promise(ok => { opened = ok; }); const go = () => add('find.js', go); go(); }
    return opening;
  }
  /* Best matches first: the whole name, then names starting with it, then names holding it; the better known first */
  function lookUp(text, most = 5) {
    const t = flat(text);
    if (!book || !t) return [];
    const hit = book.exact.get(t), out = hit ? [hit] : [], later = [];
    for (const o of book) { if (o === hit) continue; if (o.flat.startsWith(t)) out.push(o); else if (later.length < most && o.flat.includes(' ' + t)) later.push(o); if (out.length >= most) break; }
    return [...out, ...later].slice(0, most);
  }

  window.Sky = function ({ canvas, over }) {
    /* w and h are the clear part of the screen; the sky also runs up above and down below it, behind the controls */
    let w = 1, h = 1, up = 0, down = 0, dpr = 1, tall = false, F = 1000;
    let dirty = true, on = false, test = null, flight = null, chosen = null, shut = [], intro = calm.matches ? 0 : 1;
    /* Looking at the spot x, y, z from a distance; there, u = size of one pixel. yaw and pitch turn the sky around that spot */
    const cam = { x: 0.5, y: 0.5, z: 0.5, u: 1, yaw: 0.22, pitch: -0.12 }, goal = { ...cam }, KEYS = ['x', 'y', 'z', 'u', 'yaw', 'pitch'];
    const pen = over.getContext('2d');
    /* Gravity: the sky bends toward one spot (the artist playing). at = where, next = where it's moving to, k = how much of it there is now */
    const WELL = 0.09, DEEP = 0.5, well = { at: null, next: null, k: 0, on: true };
    function warp(p) {
      if (!well.k) return p;
      const s = well.at, x = p[0] - s[0], y = p[1] - s[1], z = p[2] - s[2], f = 1 - well.k * DEEP * Math.exp(-(x * x + y * y + z * z) / (WELL * WELL));
      return [s[0] + x * f, s[1] + y * f, s[2] + z * f];
    }
    const spotOf = (t, k) => warp(trueSpot(t, k));
    function bendMore(dt) {
      const same = !well.next || (well.at && well.next.every((v, i) => v === well.at[i])), to = well.on && same && well.next ? 1 : 0;
      if (well.k === to && same) return;
      well.k = calm.matches ? to : to ? Math.min(1, well.k + dt / 0.9) : Math.max(0, well.k - dt / 0.35);
      if (!well.k && !same) { well.at = well.next; if (calm.matches) well.k = well.on ? 1 : 0; }
      picked = null; dirty = true;
    }
    /* Uncharted artists are faint from afar and as clear as anyone once you are among them. k: 1 = shown, 0 = hidden */
    const fog = { on: true, k: 1 }, FAINT = 0.32, NEAR = 1.2, CLEAR = 7;
    const clear = s => fog.k * (FAINT + (1 - FAINT) * smooth(Math.log(Math.max(s * whole(), 1e-9) / NEAR) / Math.log(CLEAR / NEAR)));
    function clearUp(dt) { const to = fog.on ? 1 : 0; if (fog.k === to) return; fog.k = calm.matches ? to : to ? Math.min(1, fog.k + dt / 0.5) : Math.max(0, fog.k - dt / 0.5); picked = null; aimed = ''; dirty = true; }
    const unseen = (t, k) => !fog.on && LOST[t.styles[k]];
    /* Merged clouds: islands = groups of styles drawn as one, hue = the color each style has meanwhile */
    let islands = null, hue = rgb, quiet = 1;
    let extra = null;
    const whole = () => (tall ? Math.max(0.60 / w, 0.90 / (h + (up + down) * 0.5)) : Math.max(0.94 / w, 0.62 / (h + (up + down) * 0.4))), farthest = () => whole() * 1.6, closest = 1 / 4e5;
    let api = null;
    let asked = false;
    /* With animations off there is no frame loop, so redraw once however many things changed */
    const wake = () => { dirty = true; if (calm.matches && !asked) { asked = true; requestAnimationFrame(() => { asked = false; if (api && api.changed) api.changed(); }); } };
    changed = wake;

    /* ---------- The camera ---------- */

    /* M turns map directions into screen directions: right, down, toward you. On tall screens the map stands on its side. */
    let M = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    function face3(c = cam) {
      const a = Math.cos(c.yaw), b = Math.sin(c.yaw), p = Math.cos(c.pitch), q = Math.sin(c.pitch);
      const m = [a, 0, b, b * q, p, -a * q, -b * p, q, a * p];
      return tall ? [-m[1], m[0], m[2], -m[4], m[3], m[5], -m[7], m[6], m[8]] : m;
    }
    const turn = (x, y, z) => [M[0] * x + M[1] * y + M[2] * z, M[3] * x + M[4] * y + M[5] * z, M[6] * x + M[7] * y + M[8] * z];
    const back = (x, y, z) => [M[0] * x + M[3] * y + M[6] * z, M[1] * x + M[4] * y + M[7] * z, M[2] * x + M[5] * y + M[8] * z];
    /* Where a spot lands, in pixels from the middle; then pixels per unit there (0 = behind you), and how far off it is (1 = the spot looked at) */
    function px(x, y, z, c = cam) {
      const v = turn(x - c.x, y - c.y, z - c.z), d = c.u * F, away = d - v[2];
      if (away < d * 0.04) return [1e5, 1e5, 0, 0];
      const s = F / away;
      return [v[0] * s, v[1] * s, s, away / d];
    }
    /* The same for one artist, straight from their cube's numbers, for going through tens of thousands at once: leaves the
       answer in X1, Y1, S1 and OFF1 instead of making a list. Gravity is too weak to matter past 7 times its size */
    let X1 = 0, Y1 = 0, S1 = 0, OFF1 = 0;
    function land(t, k) {
      const b = t.data, j = k * 3, e = t.size / 65536;
      let x = t.X + b[j] * e, y = t.Y + b[j + 1] * e, z = t.Z + b[j + 2] * e;
      if (well.k) {
        const s = well.at, p = x - s[0], q = y - s[1], r = z - s[2], g = (p * p + q * q + r * r) / (WELL * WELL);
        if (g < 49) { const f = 1 - well.k * DEEP * Math.exp(-g); x = s[0] + p * f; y = s[1] + q * f; z = s[2] + r * f; }
      }
      x -= cam.x; y -= cam.y; z -= cam.z;
      const d = cam.u * F, away = d - (M[6] * x + M[7] * y + M[8] * z);
      if (away < d * 0.04) { X1 = Y1 = 1e5; S1 = OFF1 = 0; return; }
      S1 = F / away; OFF1 = away / d; X1 = (M[0] * x + M[1] * y + M[2] * z) * S1; Y1 = (M[3] * x + M[4] * y + M[5] * z) * S1;
    }
    /* Things very close fade as you pass them, and things far off pale into the distance */
    const air = off => smooth((off - 0.05) / 0.3) * (1 - 0.86 * smooth((off - 1.05) / 2.2));

    /* ---------- Drawing with the graphics chip ---------- */

    let gl = null, dots, haze, copy, quad, puffAt, puffOrder, held = 0, mist = null, mistW = 0, mistH = 0;
    const P = D.puffs, PUFFS = P.length / 7, HAZE = D.haze ?? PUFFS, PUFF_SIZE = 0.056, order = new Uint32Array(PUFFS), depth = new Float64Array(PUFFS), corners = new Uint16Array(PUFFS * 6);
    const SPACE = `precision highp float; uniform mat3 M; uniform vec4 lens; uniform vec4 view;   /* lens: focal, distance, dot limits; view: size, middle */
      vec4 put(vec3 v, vec2 shift){ float away = lens.y - v.z; return vec4((v.xy * lens.x / max(away, 1e-9) + shift + view.zw) / view.xy * vec2(2., -2.), 0., away < lens.y * .04 ? -1. : 1.); }
      float air(float off){ return smoothstep(.05, .35, off) * (1. - .86 * smoothstep(1.05, 3.25, off)); }`;
    const DOT_V = SPACE + `attribute vec3 p; attribute vec4 q; uniform vec4 at; uniform vec4 star; uniform float big; uniform float a0; uniform vec2 fog; varying mediump vec4 c; varying mediump float r;
      void main(){ vec3 o = at.xyz + p * at.w, g = o - star.xyz; vec3 v = M * (o - g * star.w * exp(-dot(g, g) / ${(WELL * WELL).toFixed(6)})); float away = lens.y - v.z; gl_Position = put(v, vec2(0.)); if (gl_Position.w < 0.) gl_Position = vec4(9., 9., 9., 1.);
      r = clamp(big * lens.x / max(away, 1e-9), lens.z, lens.w); gl_PointSize = 2. * r + 1.; c = vec4(q.rgb, air(away / lens.y));
      if (q.a > .5) c.a *= fog.x * mix(${FAINT.toFixed(2)}, 1., smoothstep(0., 1., log(max(lens.x / max(away, 1e-9) * fog.y, 1e-9)) / ${Math.log(CLEAR / NEAR).toFixed(4)}));   /* the same as clear() */
      if (c.a * a0 < .002) gl_Position = vec4(9., 9., 9., 1.); }`;
    const DOT_F = `precision mediump float; varying vec4 c; varying float r; uniform float a; uniform float night;
      void main(){ float d = length(gl_PointCoord - .5) * (2. * r + 1.); gl_FragColor = vec4(mix(c.rgb, vec3(1.), night * .28), c.a * a * clamp(r + .5 - d, 0., 1.)); }`;
    const HAZE_V = SPACE + `attribute vec3 p; attribute vec4 q; attribute vec3 k; uniform vec3 eye; uniform float size; varying mediump vec3 c; varying mediump vec3 t;
      void main(){ vec3 v = M * (p - eye); float away = lens.y - v.z, s = size * (.62 + .85 * fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5)) * lens.x / max(away, 1e-9); gl_Position = put(v, k.xy * s); if (gl_Position.w < 0.) gl_Position = vec4(9., 9., 9., 1.);
      c = q.rgb; t = vec3(k.xy, q.a * 2.55 * air(away / lens.y) * (1. - smoothstep(.3, 1., s / view.y))); if (t.z < .002) gl_Position = vec4(9., 9., 9., 1.); }`;
    const HAZE_F = `precision mediump float; varying vec3 c; varying vec3 t; uniform float a; uniform float night;
      void main(){ float d = dot(t.xy, t.xy); if (d > 1.) discard; float f = (1. - d) * (1. - d) * t.z * a;
      vec3 l = clamp(mix(mix(c, vec3(1.), .26), c * .8, night) - t.y * .13 + .03, 0., 1.);   /* lit from above; deeper colors at night */
      gl_FragColor = vec4(l * f, f); }`;
    const COPY_V = `attribute vec3 p; varying vec2 t; void main(){ t = p.xy; gl_Position = vec4(p.xy * 2. - 1., 0., 1.); }`;
    const COPY_F = `precision mediump float; varying vec2 t; uniform sampler2D m; void main(){ gl_FragColor = texture2D(m, t); }`;
    function program(v, f) {
      const p = gl.createProgram();
      [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]].forEach(([type, text]) => { const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); gl.attachShader(p, s); });
      gl.bindAttribLocation(p, 0, 'p'); gl.bindAttribLocation(p, 1, 'q'); gl.bindAttribLocation(p, 2, 'k');
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || gl.getAttachedShaders(p).map(s => gl.getShaderInfoLog(s)).join(' ') || 'shader');
      const u = {};
      for (let i = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i--;) { const name = gl.getActiveUniform(p, i).name; u[name] = gl.getUniformLocation(p, name); }
      return { p, u };
    }
    /* a puff's own color, or that of the island it belongs to */
    let puffRgb = P;
    const puffTone = (i, j) => (puffRgb === P ? P[i * 7 + 3 + j] : puffRgb[i * 3 + j]);
    function fillPuffs() {
      const b = new ArrayBuffer(PUFFS * 4 * 12), a = new DataView(b);
      for (let i = 0, o = 0; i < PUFFS; i++) for (let k = 0; k < 4; k++, o += 12) {
        for (let j = 0; j < 3; j++) { a.setUint16(o + j * 2, P[i * 7 + j] * 16, true); a.setUint8(o + 6 + j, puffTone(i, j)); }
        a.setUint8(o + 9, P[i * 7 + 6]); a.setInt8(o + 10, k & 1 ? 127 : -127); a.setInt8(o + 11, k & 2 ? 127 : -127);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, puffAt); gl.bufferData(gl.ARRAY_BUFFER, b, gl.STATIC_DRAW);
    }
    const fill = (type, data, use) => { const b = gl.createBuffer(); gl.bindBuffer(type, b); gl.bufferData(type, data, use || gl.STATIC_DRAW); return b; };
    for (let i = 0; i < PUFFS; i++) order[i] = i;
    function start() {
      try {
        gl = /nogl/.test(location.hash) ? null : canvas.getContext('webgl', { powerPreference: 'high-performance', antialias: false, alpha: true, premultipliedAlpha: true });
        if (gl) {
          dots = program(DOT_V, DOT_F); haze = program(HAZE_V, HAZE_F); copy = program(COPY_V, COPY_F); mist = null;
          quad = fill(gl.ARRAY_BUFFER, new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]));
          puffAt = gl.createBuffer(); fillPuffs(); puffOrder = gl.createBuffer();
          gl.enable(gl.BLEND);
          tiles.forEach(t => { t.buf = null; }); held = 0;
        }
      } catch (e) {
        /* a canvas that has been used for the graphics chip can't be used any other way */
        console.warn('Drawing without the graphics chip: ' + e.message); gl = null;
        const c = canvas.cloneNode(); canvas.replaceWith(c); canvas = c; if (api) api.layers[0] = c;
      }
      wake();
    }
    canvas.addEventListener('webglcontextlost', e => e.preventDefault());
    canvas.addEventListener('webglcontextrestored', start);
    start();

    /* ---------- What's in view ---------- */

    let shown = [], drawn = 0, moving = false, riding = null, edge = 0;
    /* If frames come slowly, ease off: fewer dots first. Only a screen with small pixels loses some sharpness after that */
    /* Only while the view moves: a still view always gets every dot and full sharpness. If frames turn out quick
       again (a stutter while files load is no reason to stay easy), it goes back up. After three times it waits longer for that */
    let power = 1, slow = 0, quick = 0, again = 3, easy = false;
    /* One frame, in ms, as it should be: as fast as the screen shows them, but at least 60 and at most 120 a second is aimed
       for. The screen's own speed shows while nothing moves */
    let frame = 1000 / 60, most = frame * 1.1, beats = [];
    function beat(ms) {
      if (!ms || ms > 40) return;
      beats.push(ms); if (beats.length < 60) return;
      beats.sort((a, b) => a - b);
      /* a screen of 40 or 50 a second, or held at 30 to save the battery, gets no faster with less to draw */
      const its = beats[30], held = its > 31 && beats[6] > 31 && beats[54] < 36, before = most;
      frame = held ? its : clamp(its, 1000 / 120, 1000 / 60);
      /* a frame may take this long on the whole: a screen of 144 a second may miss some, as long as 120 are left */
      most = Math.max(frame, its < 26 ? its * 1.1 : frame * 1.1); beats = [];
      /* what was judged by a faster screen doesn't count */
      if (most > before * 1.05) { power = 1; slow = 0; dpr = sharp(); }
    }
    const sharp = () => Math.min(!easy || power > 0.5 ? 2 : power > 0.3 ? 1.5 : 1.25, devicePixelRatio || 1);
    function ease(yes) { yes = yes && power < 1; if (yes !== easy) { easy = yes; dpr = sharp(); dirty = true; } }
    function pace(ms) {
      if (!ms || ms > 400 || calm.matches) return;
      /* on the whole, not each one: a hitch now and then has other reasons, which drawing less doesn't help */
      slow = clamp(slow + Math.min(1, (ms - most) / frame), 0, 10);
      quick = ms < frame * 1.3 ? quick + 1 : Math.max(0, quick - 10);
      if (slow >= 10 && power > 0.25) { power *= 0.6; slow = quick = 0; dpr = sharp(); dirty = true; }
      else if (quick > (again ? 90 : 240) && power < 1) { power = Math.min(1, power / 0.6); if (power > 0.99) power = 1; quick = 0; again = Math.max(0, again - 1); dpr = sharp(); dirty = true; }
    }
    /* the edges of the view, worked out once per look around instead of once per cube */
    let eX = 0, eT = 0, eB = 0, hX = 1, hT = 1, hB = 1;
    function aim() { eX = w / 2 / F; eT = (h / 2 + up) / F; eB = (h / 2 + down) / F; hX = Math.hypot(1, eX); hT = Math.hypot(1, eT); hB = Math.hypot(1, eB); }
    let SIZE1 = 0, FAR1 = 0;
    /* 0 = out of view, 1 = partly, 2 = wholly in view; and how big the cube looks, in SIZE1, and how far off it is, in FAR1 */
    function view(t) {
      const half = t.size / 2, ball = half * (well.k ? 2.12 : 1.733), m = warp([t.X + half, t.Y + half, t.Z + half]), x = m[0] - cam.x, y = m[1] - cam.y, z = m[2] - cam.z, d = cam.u * F, away = d - (M[6] * x + M[7] * y + M[8] * z);
      if (away + ball < d * 0.05) return 0;
      const a = M[0] * x + M[1] * y + M[2] * z, b = M[3] * x + M[4] * y + M[5] * z, near = Math.min((away * eX - Math.abs(a)) / hX, (away * eB - b) / hB, (away * eT + b) / hT);
      if (near < -ball) return 0;
      SIZE1 = t.size * F / Math.max(away, ball * 0.8, d * 0.05); FAR1 = away / d;
      return near > ball && away - ball > d * 0.05 ? 2 : 1;
    }
    /* The biggest-looking cubes first, until there are enough dots */
    function look(now, dt) {
      const heap = [], next = new Set(), limit = (gl ? MOST_DOTS : 14000) * (easy ? power : 1);
      let total = 0;
      aim();
      const push = t => { if (view(t)) { const size = SIZE1, off = FAR1; t.s = size * (off > 1 ? 1 / (1 + (off - 1) * 0.6) : 1); t.off = off; let i = heap.length; heap.push(t); while (i) { const p = (i - 1) >> 1; if (heap[p].s >= t.s) break; heap[i] = heap[p]; i = p; } heap[i] = t; } };
      const pop = () => { const top = heap[0], t = heap.pop(); if (heap.length) { let i = 0; for (;;) { let c = 2 * i + 1; if (c >= heap.length) break; if (c + 1 < heap.length && heap[c + 1].s > heap[c].s) c++; if (heap[c].s <= t.s) break; heap[i] = heap[c]; i = c; } heap[i] = t; } return top; };
      push(root);
      let least = FINEST / 2;
      while (heap.length) {
        const t = pop();
        if (t.z && t.s < FINEST / 2) break;
        if (total + t.own > limit * 1.25) { least = t.s; break; }
        t.used = now;
        if (!t.data) { if (!riding) fetchFile(t.file); continue; }
        next.add(t); total += t.own;
        t.kids.forEach(push);
      }
      let fading = false;
      /* The cubes that only just made it show just their best-known artists, so the detail runs out gradually and not at a cube's edge */
      edge = calm.matches || !edge ? least : edge * (least / edge) ** (1 - Math.exp(-6 * dt));
      if (Math.abs(edge / least - 1) > 0.02) fading = true; else edge = least;
      next.forEach(t => { t.show = t.z ? Math.ceil(t.own * clamp((t.s / edge - 1) / 0.8, 0.02, 1)) : t.own; });
      /* fade cubes in and out instead of popping */
      const step = calm.matches ? 1 : dt / 0.3;
      new Set([...shown, ...next]).forEach(t => { const to = next.has(t) ? 1 : 0; if (t.glow !== to) { t.glow = to ? Math.min(1, t.glow + step) : Math.max(0, t.glow - step); if (t.glow !== to) fading = true; } });
      let spare = limit * 1.4 - total;
      shown = [...new Set([...next, ...shown])].filter(t => { if (!next.has(t) && (spare -= t.own) < 0) t.glow = 0; return t.glow > 0 && t.data; });
      drawn = shown.reduce((s, t) => s + t.show, 0);
      return fading;
    }

    function upload(t) {
      const b = new ArrayBuffer(t.own * 10), a = new Uint16Array(b), c = new Uint8Array(b);
      for (let k = 0; k < t.own; k++) { a[k * 5] = t.data[k * 3]; a[k * 5 + 1] = t.data[k * 3 + 1]; a[k * 5 + 2] = t.data[k * 3 + 2]; const q = hue[t.styles[k]]; c[k * 10 + 6] = q[0]; c[k * 10 + 7] = q[1]; c[k * 10 + 8] = q[2]; c[k * 10 + 9] = LOST[t.styles[k]] ? 255 : 0; }
      t.buf = fill(gl.ARRAY_BUFFER, b); held++;
    }
    /* Puffs are see-through, so they are drawn from the back to the front */
    function sortPuffs() {
      /* depth and number in one figure, so plain sorting does it. Places run to 4096 */
      for (let i = 0; i < PUFFS; i++) depth[i] = Math.round((M[6] * P[i * 7] + M[7] * P[i * 7 + 1] + M[8] * P[i * 7 + 2] + 16384) * 1024) * 65536 + i;
      depth.sort();
      for (let i = 0; i < PUFFS; i++) order[i] = depth[i] % 65536;
    }
    let facing = '';
    function paint(now) {
      const night = THEME.dark ? 1 : 0, H0 = h + up + down, W = Math.round(w * dpr), H = Math.round(H0 * dpr), d = cam.u * F, near = whole() / cam.u, dim = 0.62 + 0.3 * smooth(Math.log(near) / Math.log(10)), thick = 0.40 - 0.16 * smooth(Math.log(near) / Math.log(12));
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
      const key = M.map(v => v.toFixed(2)).join(), resort = key !== facing;
      if (resort) { facing = key; sortPuffs(); }
      if (gl) {
        if (gl.isContextLost()) return;
        const turnBy = new Float32Array([M[0], M[3], M[6], M[1], M[4], M[7], M[2], M[5], M[8]]);
        const lens = (p, k) => { gl.useProgram(p.p); gl.uniformMatrix3fv(p.u.M, false, turnBy); gl.uniform4f(p.u.lens, F * k, d, 0.8 * k, BIGGEST * k); gl.uniform4f(p.u.view, w * k, H0 * k, 0, (up - down) / 2 * k); };
        /* the haze is soft, so it is worked out small and stretched */
        const mw = Math.ceil(w / 5), mh = Math.ceil(H0 / 5);
        if (!mist || mistW !== mw || mistH !== mh) {
          if (mist) { gl.deleteTexture(mist.t); gl.deleteFramebuffer(mist.f); }
          mist = { t: gl.createTexture(), f: gl.createFramebuffer() }; mistW = mw; mistH = mh;
          gl.bindTexture(gl.TEXTURE_2D, mist.t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, mw, mh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
          [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]].forEach(([k, v]) => gl.texParameteri(gl.TEXTURE_2D, k, v));
          gl.bindFramebuffer(gl.FRAMEBUFFER, mist.f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, mist.t, 0);
        }
        gl.clearColor(0, 0, 0, 0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, mist.f); gl.viewport(0, 0, mw, mh); gl.clear(gl.COLOR_BUFFER_BIT);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        [0, 1, 2].forEach(i => gl.enableVertexAttribArray(i));
        lens(haze, 1 / 5);
        gl.uniform3f(haze.u.eye, cam.x, cam.y, cam.z); gl.uniform1f(haze.u.size, PUFF_SIZE); gl.uniform1f(haze.u.a, thick * (night ? 0.8 : 1)); gl.uniform1f(haze.u.night, night);
        gl.bindBuffer(gl.ARRAY_BUFFER, puffAt);
        gl.vertexAttribPointer(0, 3, gl.UNSIGNED_SHORT, true, 12, 0); gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 12, 6); gl.vertexAttribPointer(2, 2, gl.BYTE, true, 12, 10);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, puffOrder);
        if (resort || puffOrder.fresh !== true) {
          for (let i = 0, o = 0; i < PUFFS; i++) { const v = order[i] * 4; corners[o++] = v; corners[o++] = v + 1; corners[o++] = v + 2; corners[o++] = v + 2; corners[o++] = v + 1; corners[o++] = v + 3; }
          gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, corners, gl.DYNAMIC_DRAW); puffOrder.fresh = true;
        }
        gl.drawElements(gl.TRIANGLES, PUFFS * 6, gl.UNSIGNED_SHORT, 0);
        gl.disableVertexAttribArray(2);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H); gl.clear(gl.COLOR_BUFFER_BIT);
        gl.disableVertexAttribArray(1);
        gl.useProgram(copy.p); gl.bindTexture(gl.TEXTURE_2D, mist.t); gl.bindBuffer(gl.ARRAY_BUFFER, quad); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0); gl.disable(gl.BLEND); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); gl.enable(gl.BLEND);
        gl.enableVertexAttribArray(1);
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        lens(dots, dpr); gl.uniform1f(dots.u.night, night); gl.uniform2f(dots.u.fog, fog.k, whole() / NEAR / dpr);
        if (well.at) gl.uniform4f(dots.u.star, well.at[0] - cam.x, well.at[1] - cam.y, well.at[2] - cam.z, well.k * DEEP); else gl.uniform4f(dots.u.star, 0, 0, 0, 0);
        shown.sort((a, b) => b.off - a.off || b.z - a.z).forEach(t => {
          if (!t.buf) upload(t); else gl.bindBuffer(gl.ARRAY_BUFFER, t.buf);
          gl.vertexAttribPointer(0, 3, gl.UNSIGNED_SHORT, true, 10, 0); gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 10, 6);
          gl.uniform4f(dots.u.at, t.X - cam.x, t.Y - cam.y, t.Z - cam.z, t.size); gl.uniform1f(dots.u.big, reach(t)); gl.uniform1f(dots.u.a, t.glow * dim); gl.uniform1f(dots.u.a0, t.glow * dim);
          gl.drawArrays(gl.POINTS, 0, t.show);
        });
        if (held > KEEP) tiles.filter(t => t.buf).sort((a, b) => a.used - b.used).slice(0, held - KEEP + 100).forEach(t => { if (!t.glow) { gl.deleteBuffer(t.buf); t.buf = null; held--; } });
      } else {
        /* no graphics chip: the same picture with fewer dots */
        const c = canvas.getContext('2d');
        c.setTransform(dpr, 0, 0, dpr, w / 2 * dpr, (up + h / 2) * dpr); c.clearRect(-w / 2, -h / 2 - up, w, H0);
        for (let i = 0; i < PUFFS; i += 2) {
          const j = order[i] * 7, [x, y, s, off] = px(P[j] / 4096, P[j + 1] / 4096, P[j + 2] / 4096), r = PUFF_SIZE * s;
          if (!s || Math.abs(x) > w / 2 + r || Math.abs(y) > H0 / 2 + r || r > H0) continue;
          c.globalAlpha = clamp(P[j + 6] / 100 * air(off) * thick * 1.7, 0, 1); c.drawImage(puff(puffTone(order[i], 0), puffTone(order[i], 1), puffTone(order[i], 2)), x - r, y - r, r * 2, r * 2);
        }
        shown.forEach(t => {
          for (let k = 0; k < t.show; k++) { const [x, y, s, off] = px(...spotOf(t, k)); if (s && Math.abs(x) < w / 2 && y > -h / 2 - up && y < h / 2 + down) { const r = clamp(reach(t) * s, 0.8, BIGGEST); c.globalAlpha = t.glow * dim * air(off) * (LOST[t.styles[k]] ? clear(s) : 1); c.fillStyle = `rgb(${hue[t.styles[k]].map(v => (night ? v * 0.72 + 71 : v))})`; c.fillRect(x - r, y - r, r * 2, r * 2); } }
        });
        c.globalAlpha = 1;
      }
    }
    const softs = new Map();
    function puff(r, g, b) {
      const night = THEME.dark, key = (night ? 512 : 0) | (r >> 5) << 6 | (g >> 5) << 3 | b >> 5;
      if (!softs.has(key)) {
        const c = document.createElement('canvas'), x = c.getContext('2d'), l = v => Math.round(night ? v * 0.8 : v * 0.74 + 66), s = x.createRadialGradient(32, 32, 0, 32, 32, 32);
        c.width = c.height = 64;
        for (let i = 0; i <= 8; i++) { const q = i / 8; s.addColorStop(q, `rgba(${l(r)},${l(g)},${l(b)},${(1 - q * q) ** 2})`); }
        x.fillStyle = s; x.fillRect(0, 0, 64, 64); softs.set(key, c);
      }
      return softs.get(key);
    }

    /* ---------- Names, pictures and links ---------- */

    const faces = new Map();
    /* real pictures by artist, round and ready to draw. Whoever has none gets a drawn one */
    const photos = new Map();
    function face(style, id) {
      if (photos.has(id)) return photos.get(id);
      const kind = kindOf(id), v = kind === 1 ? 0 : kind === 2 ? 1 + id % 2 : 3, key = style * 4 + v;
      if (!faces.has(key)) {
        const c = document.createElement('canvas'), x = c.getContext('2d'), [r, g, b] = rgb[style], tone = f => `rgb(${[r, g, b].map(k => Math.round(f > 1 ? 255 - (255 - k) * (2 - f) : k * f))})`;
        c.width = c.height = 96;
        x.beginPath(); x.arc(48, 48, 48, 0, 7); x.clip();
        const s = x.createLinearGradient(0, 0, 60, 96); s.addColorStop(0, tone(1.65)); s.addColorStop(1, tone(0.95)); x.fillStyle = s; x.fillRect(0, 0, 96, 96);
        x.fillStyle = tone(0.32);
        (v === 0 ? [[48, 1]] : v === 1 ? [[32, .82], [64, .82]] : v === 2 ? [[24, .7], [72, .7], [48, .85]] : []).forEach(([X, k]) => {
          x.beginPath(); x.ellipse(X, 46, 13 * k, 16 * k, 0, 0, 7); x.fill();
          x.beginPath(); x.ellipse(X, 98, 27 * k, 32 * k, 0, 0, 7); x.fill();
        });
        faces.set(key, c);
      }
      return faces.get(key);
    }
    /* The artists closest to one spot, out of everyone in the sky */
    const nearby = new Map();
    /* only: just these. With all, uncharted artists count too, as a next stop, but never as someone alike */
    function nearest(id, p, want, only, all) {
      const key = only ? `known${want}${all ? 'all' : ''}/${id}` : id;
      if (nearby.has(key)) return nearby.get(key);
      const best = [], todo = [[0, root]], out = (lo, v, s) => Math.max(lo - v, 0, v - lo - s), gap = t => Math.hypot(out(t.X, p[0], t.size), out(t.Y, p[1], t.size), out(t.Z, p[2], t.size));
      while (todo.length) {
        todo.sort((a, b) => b[0] - a[0]);
        const [d, t] = todo.pop();
        if (best.length === want && d > best[want - 1].d) break;
        if (!t.data) { fetchFile(t.file); return null; }
        const at = t.data, step = t.size / 65536, X = t.X - p[0], Y = t.Y - p[1], Z = t.Z - p[2];
        let most = best.length < want ? Infinity : best[want - 1].d ** 2 * (1 + 1e-9);
        for (let k = 0, j = 0; k < t.own; k++, j += 3) {
          const x = X + at[j] * step, y = Y + at[j + 1] * step, z = Z + at[j + 2] * step, e2 = x * x + y * y + z * z;
          if (e2 > most || t.first + k === id || (!all && LOST[t.styles[k]]) || (only && !only.has(t.first + k))) continue;
          const e = Math.sqrt(e2);
          if (best.length === want && e >= best[want - 1].d) continue;
          let i = best.length; while (i && best[i - 1].d > e) i--;
          best.splice(i, 0, { d: e, id: t.first + k }); if (best.length > want) best.pop();
          if (best.length === want) most = best[want - 1].d ** 2 * (1 + 1e-9);
        }
        t.kids.forEach(o => todo.push([gap(o), o]));
      }
      if (nearby.size > 4000) nearby.clear();
      nearby.set(key, best);
      return best;
    }
    /* the middle of every style; a genre's catch-all style sits at the middle of the genre */
    const styleSpots = D.styles.map(s => (s.count && s.g >= 0 ? s.at || D.genres[s.g].at : null));
    let puffStyle = null;
    let moons = null;
    let near = [], far = [], soon = [], signs = [], late = false;
    /* Measuring text is slow, so each width is remembered */
    const lettering = size => `500 ${size}px 'Radio Canada Big', 'Helvetica Neue', Arial, sans-serif`, widths = new Map();
    function wide(text, size) {
      const key = size + text;
      let v = widths.get(key);
      if (v === undefined) { if (widths.size > 5000) widths.clear(); pen.font = lettering(size); widths.set(key, v = pen.measureText(text).width); }
      return v;
    }
    /* The light edge around a name is by far the slowest thing to draw. While the picture changes from frame to frame, each
       edge comes from a drawing made once for that text and size; the letters themselves are always written afresh. The
       last picture, once everything is still, has every edge drawn for real. grow = how much bigger than its font a name
       is; the edge stays 4 pixels wide, so there is a drawing for every step of 10%, which is less than a quarter of a pixel off */
    let rushed = false, streak = false, cover = '';
    const edges = new Map(), edgeTone = () => (THEME.dark ? 'rgba(11,12,16,.8)' : 'rgba(250,250,250,.85)');
    function edged(text, font, size, x, y, grow = 1) {
      if (!rushed) return pen.strokeText(text, x, y);
      const g = Math.round(Math.log(grow) / 0.1), key = [text, font, g, dpr, THEME.dark].join('|'), sized = Math.exp(g * 0.1), scale = dpr * sized;
      let e = edges.get(key);
      if (!e) {
        if (edges.size > 500) edges.clear();
        pen.font = font;
        const c = document.createElement('canvas'), q = c.getContext('2d'), W = pen.measureText(text).width / 2 + size * 0.3 + 5, H = size * 0.9 + 5;
        c.width = Math.ceil(W * 2 * scale); c.height = Math.ceil(H * 2 * scale);
        q.setTransform(scale, 0, 0, scale, c.width / 2, c.height / 2); q.font = font; q.textAlign = 'center'; q.textBaseline = 'middle'; q.lineJoin = 'round'; q.lineWidth = 4 / sized; q.strokeStyle = edgeTone();
        q.strokeText(text, 0, 0); edges.set(key, e = { c, w: c.width / scale, h: c.height / scale });
      }
      pen.drawImage(e.c, x - e.w / 2, y - e.h / 2, e.w, e.h);
    }
    /* Where the names of genres are written. A name that has to step aside keeps the spot it found for as long as that is
       free, and glides there; one with no room left fades out. For each name: at, its step aside; dx, dy and a,
       how far it has got and how clear it is; vx, vy and va, how fast those change */
    const SPOTS = [[0, 0], [0, -22], [0, 22], [0, -42], [0, 42], [34, -30], [-34, 30], [0, -64], [0, 64]], TILT = 0.001;
    let written = new Map();
    const styleOf = id => { const t = tileOf(id); return t.data ? t.styles[id - t.first] : null; };
    const place = id => { const t = tileOf(id); return t.data && spotOf(t, id - t.first); };
    function wipe() {
      const H0 = h + up + down, W = Math.round(w * dpr), H = Math.round(H0 * dpr);
      if (over.width !== W || over.height !== H) { over.width = W; over.height = H; }
      pen.setTransform(dpr, 0, 0, dpr, w / 2 * dpr, (up + h / 2) * dpr); pen.clearRect(-w / 2, -h / 2 - up, w, H0);
    }
    function write(dt) {
      const night = THEME.dark, ink = night ? '255,255,255' : '0,0,0', d = cam.u * F;
      pen.lineJoin = 'round'; pen.textAlign = 'center'; pen.textBaseline = 'middle';
      near = []; soon = [];
      const add = (t, k, always) => {
        const p = spotOf(t, k), [x, y, s, off] = px(...p), r = reach(t) * s;
        if (always ? !s : r < NAMED || Math.abs(x) > w / 2 + 30 || y < -h / 2 - up - 30 || y > h / 2 + down + 30) return;
        near.push({ id: t.first + k, p: trueSpot(t, k), x, y, off, r: always ? clamp(r, 12, BIGGEST) : Math.min(r, BIGGEST), style: t.styles[k], a: always ? 1 : t.glow * smooth((r - NAMED) / 4) * air(off) * (LOST[t.styles[k]] ? clear(s) : 1) });
      };
      for (const t of shown) if (reach(t) * F / Math.max(d * 0.05, (t.off * d - t.size * 0.87)) >= NAMED) {
        const big = reach(t), X = w / 2 + 30, top = -h / 2 - up - 30, low = h / 2 + down + 30, W = w * 0.8, H = h * 0.8;
        for (let k = 0; k < t.show; k++) {
          land(t, k); if (big * S1 < SOON) continue;
          if (big * S1 >= NAMED && Math.abs(X1) <= X && Y1 >= top && Y1 <= low) add(t, k);
          else if (Math.abs(X1) <= W && Math.abs(Y1) <= H) soon.push({ id: t.first + k, far: Math.max(Math.abs(X1) / W, Math.abs(Y1) / H) - big * S1 / NAMED });
        }
      }
      near.sort((a, b) => a.off - b.off);
      /* the faint ones further back only show a real picture: no drawn one, name or links */
      far = near.filter(c => c.a <= 0.2 && c.a > 0.03 && c.id !== chosen && c.id !== pointed).slice(0, MAX_FAR);
      near = near.filter(c => c.a > 0.2).slice(0, MAX_NAMED);
      if (chosen !== null && place(chosen)) { near = near.filter(c => c.id !== chosen); const t = tileOf(chosen); add(t, chosen - t.first, true); }
      /* nobody else's face on top of a route or a cluster */
      if (extra && extra.pos) [near, far] = [near, far].map(l => l.filter(c => c.id === chosen || !extra.pos.some(p => Math.hypot(p[0] - c.x, p[1] - c.y) < 48)));
      /* nor among someone's albums */
      const ring = moons && moons.ring;
      if (ring) [near, far] = [near, far].map(l => l.filter(c => c.id === chosen || Math.hypot((c.x - ring.x) / ring.rx, (c.y - ring.y) / ring.ry) > 1));
      near.sort((a, b) => a.off - b.off);
      const hurry = !calm.matches && (flight || moving) ? performance.now() + 1.5 : 0; late = false;
      for (let i = far.length; i--;) { const c = far[i], photo = photos.get(c.id); if (photo) { pen.globalAlpha = Math.max(c.a, FAINT); pen.drawImage(photo, c.x - c.r, c.y - c.r, c.r * 2, c.r * 2); } }
      pen.globalAlpha = 1;
      const strands = new Map();
      near.slice(0, LINKED).concat(chosen === null ? [] : near.slice(LINKED).filter(c => c.id === chosen)).forEach(c => {
        /* finding who is closest takes a moment the first time: while things move, a few milliseconds of it a frame */
        const mine = c.id === chosen, links = LOST[c.style] ? null : !hurry || nearby.has(c.id) || performance.now() < hurry ? nearest(c.id, c.p, 3) : (late = true, null);
        if (links) links.forEach(o => {
          /* two who are each other's closest share one strand, as strong as the two would be on top of each other */
          const key = c.id < o.id ? c.id * 4e6 + o.id : o.id * 4e6 + c.id, a = mine ? 0.8 : 0.38 * c.a, was = strands.get(key);
          if (was) { was.a = 1 - (1 - was.a) * (1 - a); was.mine = was.mine || mine; return; }
          const [x, y, s] = px(...place(o.id));
          if (s) strands.set(key, { c, x, y, a, mine, k: c.id < o.id ? 0.09 : -0.09 });
        });
      });
      strands.forEach(({ c, x, y, a, mine, k }) => {
        pen.strokeStyle = `rgba(${mine ? ink : night ? '150,165,190' : '110,125,145'},${a})`; pen.lineWidth = mine ? 2.5 : 3;
        pen.beginPath(); pen.moveTo(c.x, c.y); pen.quadraticCurveTo((c.x + x) / 2 - (y - c.y) * k, (c.y + y) / 2 + (x - c.x) * k, x, y); pen.stroke();
      });
      const boxes = [...shut, ...(extra ? extra.boxes : [])], free = (b, room = 0) => !boxes.some(o => b[0] - room < o[2] && b[2] + room > o[0] && b[1] - room < o[3] && b[3] + room > o[1]);
      near.forEach(c => { boxes.push([c.x - c.r, c.y - c.r, c.x + c.r, c.y + c.r]); });
      [...near].reverse().forEach(c => {
        pen.globalAlpha = c.a;
        if (c.id === chosen) { pen.fillStyle = `rgb(${ink})`; pen.beginPath(); pen.arc(c.x, c.y, c.r + 4, 0, 7); pen.fill(); }
        pen.drawImage(face(c.style, c.id), c.x - c.r, c.y - c.r, c.r * 2, c.r * 2);
      });
      pen.globalAlpha = 1;
      signs = [];
      const outline = () => { pen.strokeStyle = edgeTone(); pen.lineWidth = 4; pen.fillStyle = `rgb(${ink})`; };
      const inside = b => b[0] >= -w / 2 && b[2] <= w / 2 && b[1] >= -h / 2 && b[3] <= h / 2;
      const label = (text, x, y, size, a) => {
        if (!text || a <= 0.05) return false;
        const half = wide(text, size) / 2 + 3, b = [x - half, y - size * 0.6, x + half, y + size * 0.6];
        if (!inside(b) || !free(b)) return false;
        boxes.push(b);
        pen.font = lettering(size); pen.globalAlpha = a; outline();
        edged(text, lettering(size), size, x, y); pen.fillText(text, x, y);
        pen.globalAlpha = 1;
        return true;
      };
      /* whoever is under the pointer always shows their face and name */
      if (pointed !== null && pointed !== chosen && place(pointed)) {
        const c = near.find(o => o.id === pointed), t = tileOf(pointed), [x, y, s] = px(...place(pointed)), r = c ? c.r : clamp(reach(t) * s, 12, BIGGEST), name = nameOf(pointed), half = wide(name, 15) / 2 + 8;
        if (s) {
          pen.fillStyle = `rgb(${ink})`; pen.beginPath(); pen.arc(x, y, r + 2.5, 0, 7); pen.fill(); pen.drawImage(face(styleOf(pointed), pointed), x - r, y - r, r * 2, r * 2);
          if (name) {
            const X = clamp(x, half - w / 2 + 4, w / 2 - half - 4), Y = y + r + 17 > h / 2 - 12 ? y - r - 17 : y + r + 17, b = [X - half, Y - 12, X + half, Y + 12];
            pen.fillStyle = night ? 'rgba(30,32,40,.95)' : 'rgba(255,255,255,.95)'; pen.beginPath(); pen.roundRect(...[b[0], b[1], half * 2, 24], 12); pen.fill();
            pen.font = lettering(15); pen.fillStyle = `rgb(${ink})`; pen.fillText(name, X, Y); boxes.push(b);
          }
        }
      }
      if (chosen !== null) { const c = near.find(o => o.id === chosen); if (c) label(nameOf(c.id), c.x, c.y + c.r + 15, 16, 1); }
      const tight = w < 600, before = written, count = g => (tight ? '' : g.said || (g.said = g.count.toLocaleString('en-US')));
      written = new Map();
      /* a spring that starts and stops softly and never overshoots */
      const pull = (m, k, v, to) => { const e = Math.exp(-9 * Math.min(0.05, dt)), off = m[k] - to, c = m[v] + 9 * off, t = Math.min(0.05, dt); m[k] = to + (off + c * t) * e; m[v] = (m[v] - 9 * c * t) * e; };
      /* names that are already there go first, unless another is clearly closer: two at the same distance don't take turns */
      const turnOf = o => o.q[3] * (before.has(o.g) && before.get(o.g).at ? 0.9 : 1);
      const sky = (list, size, a) => list.map(g => ({ g, q: px(...g.at) })).filter(o => o.q[2]).sort((x, y) => turnOf(x) - turnOf(y)).forEach(({ g, q }) => {
        const [x, y, s, off] = q, k = clamp(1 / off, 0.75, 1.3), was = before.get(g), aim1 = a(s, g) * clamp(1.5 - off * 0.45, 0, 1) * quiet;
        /* however fast you zoom, a name takes a few frames to go */
        const step = 14 * Math.min(0.05, dt), strong = was && !calm.matches ? Math.max(aim1, was.strong - step) : aim1;
        if (strong !== aim1) late = true;
        if (strong <= 0.05) return;
        const text = (tight && g.short) || g.name, small = count(g), half = (wide(text, size) / 2 + 3) * k, high = size * k * 0.6, low = small ? size * k * 1.15 : high;
        const box = ([dx, dy]) => [x + dx - half, y + dy - high, x + dx + half, y + dy + low], fits = (p, room) => { const b = box(p); return inside(b) && free(b, room); };
        /* step aside if something is in the way, and back only once there is room to spare */
        const kept = was && was.at, gap = p => Math.hypot(p[0] - was.dx, p[1] - was.dy);
        const at = fits(SPOTS[0], kept && kept !== SPOTS[0] ? 8 : 0) ? SPOTS[0] : kept && fits(kept) ? kept : (was ? [...SPOTS].sort((p, q) => gap(p) - gap(q)) : SPOTS).find(p => fits(p)) || null;
        if (at) boxes.push(box(at));
        if (!at && (!was || was.a < 0.02)) return;
        const m = was && (was.a >= 0.02 || was.at) ? was : { dx: at[0], dy: at[1], a: 0, vx: 0, vy: 0, va: 0 }, to = at || [m.dx, m.dy], clear = at ? 1 : 0;
        m.at = at; m.strong = strong; written.set(g, m);
        if (calm.matches || Math.abs(to[0] - m.dx) + Math.abs(to[1] - m.dy) + Math.abs(clear - m.a) + (Math.abs(m.vx) + Math.abs(m.vy) + Math.abs(m.va)) / 60 < 0.02) { [m.dx, m.dy] = to; m.a = clear; m.vx = m.vy = m.va = 0; }
        else { pull(m, 'dx', 'vx', to[0]); pull(m, 'dy', 'vy', to[1]); pull(m, 'a', 'va', clear); late = true; }
        if (m.a <= 0.02) return;
        /* browsers put level text on whole pixels, which shows as trembling when it moves slowly. A tilt too small to see
           (a tenth of a pixel over a whole name) stops that */
        const X = x + m.dx, Y = y + m.dy, alpha = strong * m.a;
        /* well outside the picture: nothing to write */
        if (Math.abs(X) > w * 1.5 || Math.abs(Y) > h * 1.5 + up + down) return;
        pen.save(); pen.transform(k, TILT, -TILT, k, X, Y); pen.font = lettering(size); pen.globalAlpha = alpha; outline(); pen.lineWidth = 4 / k;
        edged(text, lettering(size), size, 0, 0, k); pen.fillText(text, 0, 0);
        if (small) { const font = pen.font = `400 ${Math.round(size * 0.72)}px 'Radio Canada Big', sans-serif`; pen.fillStyle = night ? '#c4c7cf' : '#444'; edged(small, font, size * 0.72, 0, size * 0.85, k); pen.fillText(small, 0, size * 0.85); }
        pen.restore();
        if (at && alpha > 0.4) signs.push({ b: [X - half, Y - high, X + half, Y + low], go: g });
      });
      if (islands) {
        if (uncharted && fog.on) sky([uncharted], tight ? 13 : 16, s => 0.8 * (1 - smooth((s - 9000) / 9000)));
        sky(islands.filter(g => g.styles.length > 1), tight ? 15 : 20, s => 1 - smooth((s - 9000) / 9000));
        sky(islands.filter(g => g.styles.length === 1), tight ? 12 : 14, (s, g) => (g.count > 20000 ? 1 : smooth((s - 1700) / 1200)) * (1 - smooth((s - 60000) / 60000)));
      } else {
        sky(D.genres, tight ? 14 : 19, s => 1 - smooth((s - 2300) / 1300));
        /* artists without a genre, by language: the biggest can be read from far away */
        if (fog.on) sky(tongues, tight ? 11 : 13, (s, g) => 0.85 * (g.count > 14000 ? 1 : smooth((s - 1500) / 900)) * (1 - smooth((s - 30000) / 30000)));
        if (uncharted && fog.on) sky([uncharted], tight ? 13 : 16, s => 0.8 * (1 - smooth((s - 9000) / 9000)));
        sky(kinds, tight ? 13 : 16, s => smooth((s - 2000) / 1300) * (1 - smooth((s - 60000) / 60000)));
        if (1 / cam.u > 6000) sky(subs, tight ? 12 : 13, (s, g) => 0.92 * smooth((s - 9000 + Math.min(3000, g.count * 1.5)) / 5000) * (1 - smooth((s - 260000) / 200000)));
      }
      near.forEach(c => { if (c.id !== chosen && c.id !== pointed) [c.y + c.r + 11, c.y - c.r - 11].some(y => label(nameOf(c.id), c.x, y, 13, c.a)); });
    }

    /* How many artists are in view, near and far, counted from the cubes. While things move it is done a little every
       frame, so it never holds one up; once they are still it is exact, and remembered */
    let counted = {}, tally = null, wanted = null;
    /* called while nothing moves */
    function exact() { if (wanted === null) return; const was = counted; tallyUp(30000); if (counted !== was) { counted.key = wanted; wanted = null; } }
    function tallyUp(most) {
      if (!tally) tally = { todo: [root], n: 0 };
      aim();
      const top = -h / 2 - up, low = h / 2 + down;
      while (tally.todo.length) {
        if (most <= 0) return;
        const t = tally.todo.pop(), seen = view(t);
        most -= 20;
        if (!seen) continue;
        if (seen === 2) { tally.n += fog.on ? t.total : charted(t); continue; }
        let own = (fog.on ? t.own : t.own * D.known / D.total) / 2;
        if (t.data) { own = 0; const each = t.own > 200 ? 4 : 1; most -= t.own / each; for (let k = 0; k < t.own; k += each) { if (unseen(t, k)) continue; land(t, k); if (S1 && Math.abs(X1) < w / 2 && Y1 > top && Y1 < low) own += each; } }
        tally.n += own; tally.todo.push(...t.kids);
      }
      counted = { n: Math.round(tally.n) }; tally = null;
    }
    function count() {
      if (api.out) return fog.on ? D.total : D.known;
      if (api.busy && !calm.matches && counted.n !== undefined) return counted.n;
      const key = [...M, cam.x, cam.y, cam.z, cam.u, w, h, up, down, well.k, well.at, loads, fog.on].join();
      if (key === counted.key) return counted.n;
      /* after moving, the exact number is worked out over a few frames, and the last one stands until then */
      if (counted.n === undefined || calm.matches) { tally = null; tallyUp(Infinity); counted.key = key; }
      else if (key !== wanted) { wanted = key; tally = null; }
      return counted.n;
    }

    /* ---------- Moving about ---------- */

    /* aside: pixels on the right that something else covers. The galaxy then sits, and turns, in the middle of what is left */
    let aside = 0;
    const settle = c => { c.u = clamp(c.u, closest, farthest()); ['x', 'y', 'z'].forEach(k => { c[k] = clamp(c[k], aside ? -1 : 0, aside ? 2 : 1); }); c.pitch = clamp(c.pitch, -1.4, 1.4); };
    /* Gravity moves everyone a little when someone else starts playing: stay on the artist you flew to */
    let onto = null;
    function track() {
      const n = warp(onto.p), by = n.map((v, i) => v - onto.at[i]);
      if (!by.some(v => Math.abs(v) > 1e-9)) return;
      onto.at = n; dirty = true;
      if (flight && flight.move) by.forEach((v, i) => { flight.move[i] += v; }); else ['x', 'y', 'z'].forEach((k, i) => { goal[k] += by[i]; cam[k] += by[i]; });
    }
    /* lift: how far above the middle they end up, to stay clear of a strip at the bottom */
    let lift = 0;
    function toArtist(p, u, time) { const at = warp(p), low = back(0, lift * u, 0); fly(...at.map((v, i) => v + low[i]), u, time); onto = { p, at }; }
    function jump(keep) { intro = 0; onto = null; if (!keep) picked = null; if (calm.matches) { Object.assign(cam, goal); M = face3(); wake(); } else dirty = true; }
    /* Smooth zooming and travelling between two places (van Wijk and Nuij): pulls back, travels, goes in */
    function fly(x, y, z, u, time) {
      const to = { x, y, z, u, yaw: goal.yaw, pitch: goal.pitch }; settle(to); intro = 0; picked = null; onto = null;
      if (calm.matches) { Object.assign(goal, to); flight = null; return jump(); }
      const rho = 1.3, r2 = rho * rho, w0 = cam.u * w, w1 = to.u * w, move = ['x', 'y', 'z'].map(k => to[k] - cam[k]), d = Math.hypot(...move), from = { ...cam };
      let S, at;
      if (d < w0 * 1e-3) { const g = Math.log(w1 / w0); S = Math.abs(g) / rho; at = s => [S ? s / S : 1, w0 * Math.exp((g < 0 ? -1 : 1) * rho * s)]; }
      else {
        const b0 = (w1 * w1 - w0 * w0 + r2 * r2 * d * d) / (2 * w0 * r2 * d), b1 = (w1 * w1 - w0 * w0 - r2 * r2 * d * d) / (2 * w1 * r2 * d), r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0), r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1);
        S = (r1 - r0) / rho; at = s => [w0 * (Math.cosh(r0) * Math.tanh(rho * s + r0) - Math.sinh(r0)) / (r2 * d), w0 * Math.cosh(r0) / Math.cosh(rho * s + r0)];
      }
      /* swing round a little on the way, which shows the depth */
      const swing = clamp(S, 0, 4) * 0.07 * (move[0] < 0 ? -1 : 1);
      goal.yaw += swing;
      flight = { move, t: 0, time: time || clamp(S * 0.42, 0.5, 3.2), step(k) { const e = smooth(k), [p, z1] = k >= 1 ? [1, w1] : at(e * S); Object.assign(cam, { x: from.x + move[0] * p, y: from.y + move[1] * p, z: from.z + move[2] * p, u: z1 / w, yaw: from.yaw + (goal.yaw - from.yaw) * e, pitch: from.pitch + (goal.pitch - from.pitch) * e }); ['x', 'y', 'z', 'u'].forEach(n => { goal[n] = cam[n]; }); } };
      dirty = true;
    }
    /* What's under the pointer: the nearest big dot, so zooming goes to it rather than past it */
    let picked = null, last = null;
    /* Go to an artist, no further out than you already are */
    let hopping = 1 / 26000, known = null;
    async function hopTo(id) {
      const was = chosen, p = await api.placeOf(id);
      if (chosen !== was) return null;
      if (!flight) hopping = Math.min(goal.u, 1 / 26000);
      chosen = id; toArtist(p, hopping, 0.6);
      return id;
    }
    function pick(x, y, wide = 30) {
      const now = performance.now();
      if (picked && Math.hypot(picked.x - x, picked.y - y) < 4) { picked.t = now; return picked.p; }
      let best = null, score = -1, bestT = null, bestK = 0;
      shown.forEach(t => { for (let k = 0; k < t.show; k++) { if (unseen(t, k)) continue; land(t, k); const a = X1 - x, b = Y1 - y, e2 = a * a + b * b; if (S1 && e2 < wide * wide && OFF1 > 0.3) { const v = (1 - Math.sqrt(e2) / wide / 2) / OFF1 * (1 + Math.min(3, reach(t) * S1 / 4)); if (v > score) { score = v; bestT = t; bestK = k; } } } });
      if (bestT) best = spotOf(bestT, bestK);
      picked = { x, y, t: now, p: best };
      return best;
    }

    /* Every dot is an artist. The one under a pointer or finger, if it is big enough to aim at */
    let pointed = null, aimed = '';
    const LEAST = 4;
    function dotAt(x, y, slack) {
      let id = null, least = Infinity; aim();
      for (const t of shown) {
        const big = reach(t); if (t.glow < 0.1 || big * F / Math.max(cam.u * F * 0.05, t.off * cam.u * F - t.size * 0.87) < LEAST) continue;
        for (let k = 0; k < t.show; k++) {
          if (unseen(t, k)) continue; land(t, k); const r = Math.min(big * S1, BIGGEST); if (r < LEAST) continue;
          const d = Math.hypot(X1 - x, Y1 - y) - r; if (d < slack && t.glow * air(OFF1) > 0.1 && Math.max(d, 0) + OFF1 < least) { least = Math.max(d, 0) + OFF1; id = t.first + k; }
        }
      }
      return id;
    }
    const faceAt = (x, y) => near.filter(c => Math.hypot(c.x - x, c.y - y) < c.r + 6).sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y))[0];
    /* the artist at a point, for a right-click. Inside the ring of albums it is the one they circle */
    const artistAt = (x, y) => { const r = moons && moons.ring, c = !r && faceAt(x, y); return r && ((x - r.x) / r.rx) ** 2 + ((y - r.y) / r.ry) ** 2 < 1 ? chosen : c ? c.id : (faceAt(x, y) || { id: dotAt(x, y, 0) ?? dotAt(x, y, 8) }).id; };
    const signAt = (x, y) => signs.find(o => x > o.b[0] - 6 && x < o.b[2] + 6 && y > o.b[1] - 8 && y < o.b[3] + 8);
    function point(id) { if (pointed !== id) { pointed = id; wake(); } return id !== null; }
    /* the same place in a still sky gives the same answer */
    function pointAt(x, y) {
      const c = faceAt(x, y); if (c) { aimed = ''; return point(c.id); }
      if (flight || moving) { aimed = ''; return point(null); }
      if (signAt(x, y)) { aimed = ''; point(null); return true; }
      const key = [x, y, cam.x, cam.y, cam.z, cam.u, cam.yaw, cam.pitch, shown.length].join(); if (key !== aimed) { aimed = key; point(dotAt(x, y, 3)); }
      return pointed !== null;
    }

    api = {
      /* the layer to draw on while things move, or null: then everything has its own */
      shared: null,
      changed: null, went: null, layers: [canvas, over], px, count, nameOf, pick, openBook, lookUp, flat, get book() { return book; }, bookOf: id => book && book.byId.get(id), /* somebody else in the book has the same name */ namesake: (id, name) => { const f = flat(name), o = book && book.exact.get(f); return !!o && (o.id !== id || book.twice.has(f)); },
      rgbOf: id => { const s = styleOf(id); return s === null ? [150, 156, 166] : rgb[s]; }, subs, subsOf, subOf: id => { const s = styleOf(id), k = mark(id)[1]; return s === null || k < 0 ? null : subsOf[s][k] || null; }, styleNameOf: id => { const s = styleOf(id); return s === null ? '' : D.styles[s].name; },
      /* only known once their part of the sky has loaded: after placeOf */
      isUncharted: id => !!LOST[styleOf(id)], get uncharted() { return fog.on; }, set uncharted(yes) { fog.on = yes; if (!yes && pointed !== null && !!LOST[styleOf(pointed)]) pointed = null; if (calm.matches) clearUp(0); wake(); },
      /* Resolves with an artist's place once their part of the sky has loaded */
      placeOf(id) { return new Promise(ok => { const t = tileOf(id), look = () => { const p = t.data && trueSpot(t, id - t.first); if (p) return ok(p); fetchFile(t.file); fetchNames(t.file); setTimeout(look, 60); }; look(); }); }, kindOf,
      /* From the picked artist to the closest one in a direction on screen; straight back returns the way you came */
      async hop(dx, dy) {
        const id = chosen; if (id === null) return null;
        const p = await api.placeOf(id), here = near.find(c => c.id === id); let list = null, go = null, least = Infinity;
        if (last && last.to === id && last.dx === -dx && last.dy === -dy) go = last.from;
        /* someone you can see, clear of where you are */
        else if (here) near.forEach(o => { const x = o.x - here.x, y = o.y - here.y, d = Math.hypot(x, y), c = (x * dx + y * dy) / (d || 1); if (d > 40 && c > 0.6 && Math.abs(o.x) < w / 2 && Math.abs(o.y) < h / 2 && d * (2 - c) < least) { least = d * (2 - c); go = o.id; } });
        /* or else the closest well-known one that way */
        if (go === null) {
          await openBook(); known = known || new Set(book.map(o => o.id));
          for (let i = 0; i < 60 && !(list = nearest(id, p, 40, known, fog.on)); i++) { await new Promise(ok => setTimeout(ok, 50)); if (chosen !== id) return null; }
          const m = face3(goal), a = warp(p);
          (list || []).forEach(o => {
            const t = tileOf(o.id), v = warp(trueSpot(t, o.id - t.first)).map((n, i) => n - a[i]), x = m[0] * v[0] + m[1] * v[1] + m[2] * v[2], y = m[3] * v[0] + m[4] * v[1] + m[5] * v[2], c = (x * dx + y * dy) / (Math.hypot(x, y) || 1), d = Math.hypot(...v) * (2 - c);
            if (c > 0.6 && d < least && Math.hypot(x, y) > 40 * goal.u) { least = d; go = o.id; }
          });
        }
        if (go === null || chosen !== id || await hopTo(go) === null) return null;
        last = { from: id, to: go, dx, dy };
        return go;
      },
      /* The best-known artists around someone, out of the book of names. Nobody for an uncharted artist: who is near them means nothing */
      async around(id, want) {
        await openBook();
        const p = await api.placeOf(id); if (api.isUncharted(id)) return [];
        const who = new Map(book.map(o => [o.id, o])); known = known || new Set(who.keys()); let list = null;
        for (let i = 0; i < 200 && !(list = nearest(id, p, want * 5, known)); i++) await new Promise(ok => setTimeout(ok, 50));
        return (list || []).map(o => who.get(o.id)).sort((a, b) => a.rank - b.rank).slice(0, want);
      },
      /* The best-known artists of a genre, a style or a sub-genre */
      async famous(place, want) {
        await openBook(); if (!place.at) return [];
        const who = new Map(book.map(o => [o.id, o])), g = D.genres.indexOf(place), s = D.styles.indexOf(place), fits = id => (place.sub ? api.subOf(id) === place : g >= 0 ? D.styles[styleOf(id)].g === g : styleOf(id) === s); known = known || new Set(who.keys()); let list = null;
        for (let i = 0; i < 200 && !(list = nearest('in ' + place.name, place.at, want * 150, known)); i++) await new Promise(ok => setTimeout(ok, 50));
        return (list || []).filter(o => fits(o.id)).map(o => who.get(o.id)).sort((a, b) => a.rank - b.rank).slice(0, want);
      },
      over: (x, y) => on && (moons && moons.over(x, y) || pointAt(x, y)), unpoint() { aimed = ''; point(null); }, dotAt, signAt, artistAt, get pointed() { return pointed === null ? '' : nameOf(pointed); },
      async meet(id) { const p = await api.placeOf(id); chosen = id; toArtist(p, 1 / 26000); return p; },
      /* ---- for the threads drawn over the sky, and for gravity and islands ---- */
      spotted: id => near.find(o => o.id === id),
      /* which way on screen a spot lies, even one behind you */
      toward(p) { const v = turn(p[0] - cam.x, p[1] - cam.y, p[2] - cam.z); return [v[0], v[1]]; },
      warp, face, get frame() { return { w, h, up, down, s: 1 / cam.u, chosen, on, dpr, power, frame, well, islands, shut, reach: WELL }; }, set extra(o) { extra = o; api.layers.push(o.canvas); }, set moons(o) { moons = o; api.layers.push(o.canvas); }, styleOf,
      set quiet(v) { if (v !== quiet) { quiet = v; dirty = true; } }, redraw: wake,
      get lift() { return lift; }, set lift(v) { lift = v; }, star(p) { well.next = p; wake(); }, get gravity() { return well.on; }, set gravity(yes) { well.on = yes; wake(); },
      choose(id) { chosen = id; wake(); },
      /* where you are looking, to come back to later */
      get pose() { return { goal: { ...goal }, chosen }; },
      set pose(p) { const { x, y, z, u, yaw, pitch } = p.goal; flight = null; fly(x, y, z, u, 1.2); goal.yaw = yaw; goal.pitch = pitch; chosen = p.chosen; jump(); },
      follow: toArtist,
      flyTo(p, u, time) { fly(...p, u, time); return api.landed(); },
      /* Resolves true on arrival, false if someone took over on the way */
      landed() { const f = flight; if (!f) return Promise.resolve(true); return new Promise(ok => { const look = () => (f.done ? ok(true) : flight !== f ? ok(false) : setTimeout(look, 30)); look(); }); },
      /* Along a curve: at(k) gives the spot and u(k) how close, for k from 0 to 1 */
      ride(at, u, time) {
        const from = goal.yaw;
        onto = null; const f = flight = riding = { t: 0, time, step(k) { const e = smooth(k), [x, y, z] = at(e); Object.assign(cam, { x, y, z, u: u(e), yaw: from + e * 0.5 }); KEYS.forEach(n => { if (n !== 'pitch') goal[n] = cam[n]; }); } };
        dirty = true; return api.landed().then(ok => { if (riding === f) riding = null; dirty = true; return ok; });
      },
      /* So that all these spots are in view */
      frameAll(list, { top, bottom }, time) {
        const m = face3(goal), all = list.map(warp).map(p => [0, 3, 6].map(r => m[r] * p[0] + m[r + 1] * p[1] + m[r + 2] * p[2])), lo = [0, 1, 2].map(i => Math.min(...all.map(p => p[i]))), hi = [0, 1, 2].map(i => Math.max(...all.map(p => p[i]))), c = lo.map((v, i) => (v + hi[i]) / 2);
        const u = Math.max((hi[0] - lo[0]) / (w * 0.68), (hi[1] - lo[1]) / Math.max(60, h - top - bottom - 110), 1 / 9000);
        c[1] += (bottom - top) / 2 * u;
        chosen = null; fly(...[0, 1, 2].map(i => m[i] * c[0] + m[i + 3] * c[1] + m[i + 6] * c[2]), u, time);
      },
      /* Draw groups of styles as islands of one color; null puts everything back */
      merge(list) {
        islands = list; hue = list ? rgb.slice() : rgb;
        if (list) list.forEach(o => o.styles.forEach(i => { hue[i] = o.rgb; }));
        puffRgb = P;
        if (list) {
          if (!puffStyle) puffStyle = Array.from({ length: PUFFS }, (_, i) => { let b = 0, d = 9; styleSpots.forEach((q, s) => { const e = q ? Math.hypot(P[i * 7] / 4096 - q[0], P[i * 7 + 1] / 4096 - q[1], P[i * 7 + 2] / 4096 - q[2]) : 9; if (e < d) { d = e; b = s; } }); return b; });
          puffRgb = new Uint8Array(PUFFS * 3);
          for (let i = 0; i < PUFFS; i++) for (let j = 0; j < 3; j++) puffRgb[i * 3 + j] = i < HAZE ? hue[puffStyle[i]][j] * 0.85 + P[i * 7 + 3 + j] * 0.15 : P[i * 7 + 3 + j]; /* the languages keep their own color */
        }
        if (gl) { fillPuffs(); tiles.forEach(t => { if (t.buf) { gl.deleteBuffer(t.buf); t.buf = null; } }); held = 0; }
        wake();
      },
      styleSpots,
      photos,
      /* whose faces are in the picture, the closest first */
      get inView() { return [...near, ...far].map(c => c.id); },
      /* who comes into the picture when you go a little closer or aside, the likeliest first */
      get ahead() { return soon.sort((a, b) => a.far - b.far).slice(0, MAX_FAR).map(c => c.id); },
      get dots() { return drawn; }, get zoom() { return whole() / cam.u; }, get s() { return 1 / cam.u; }, get busy() { return dirty || !!flight || moving; }, get yaw() { return cam.yaw; },
      get out() { return goal.u >= whole() * 0.98; }, get outmost() { return goal.u >= farthest() * 0.999; }, get inmost() { return goal.u <= closest * 1.001; },
      get home() { return Math.abs(goal.u / whole() - 1) < 0.01 && Math.hypot(goal.x - 0.5, goal.y - 0.5, goal.z - 0.5) < 0.002; },
      get chosen() { if (chosen === null || styleOf(chosen) === null) return null; return { id: chosen, name: nameOf(chosen), style: (api.subOf(chosen) || D.styles[styleOf(chosen)]).name }; },
      show(yes) { on = yes; dirty = true; },
      /* what lies over the sky: '' for nothing, 'dots' when only the dots can be seen, 'all' when none of it can */
      get cover() { return cover; }, set cover(v) { if (v !== cover) { cover = v; wake(); } },
      resize(W, H, above, below) {
        const was = goal.u >= 1 || api.home;
        w = W; h = H; up = above; down = below; dpr = sharp();
        if (tall !== w < (h + up + down) * 0.85) { tall = !tall; facing = ''; }
        F = Math.max(w, h + up + down) * 1.05;
        if (was) { Object.assign(goal, { x: 0.5, y: 0.5, z: 0.5, u: whole() }); if (!flight) { Object.assign(cam, goal); if (intro === 1) { cam.yaw = goal.yaw - 1.1; cam.pitch = goal.pitch - 0.35; cam.u = goal.u * 1.25; } } }
        settle(goal); M = face3(); dirty = true;
      },
      /* places the names must keep clear of: [left, top, right, bottom] from the middle */
      avoid(list) { const same = list.length === shut.length && list.every((b, i) => b.every((v, k) => Math.abs(v - shut[i][k]) < 2)); if (!same) { shut = list; dirty = true; } },
      zoomAt(f, x = 0, y = 0, middle) {
        flight = null;
        const u = clamp(goal.u / f, closest, farthest()), p = f > 1 && !middle ? pick(x, y) : null, keep = M;
        M = face3(goal);
        /* p stays under the pointer while the camera's distance closes in on it */
        const v = p ? turn(p[0] - goal.x, p[1] - goal.y, p[2] - goal.z) : [x * goal.u, y * goal.u, 0], spot = p || back(...v).map((n, i) => n + [goal.x, goal.y, goal.z][i]);
        const z = v[2] * u / goal.u, off = back(p ? v[0] * u / goal.u : x * u, p ? v[1] * u / goal.u : y * u, z);
        M = keep;
        Object.assign(goal, { x: spot[0] - off[0], y: spot[1] - off[1], z: spot[2] - off[2], u }); settle(goal); jump(true);
      },
      pan(dx, dy) { flight = null; const o = back(dx * goal.u, dy * goal.u, 0); [goal, cam].forEach(c => { c.x -= o[0]; c.y -= o[1]; c.z -= o[2]; settle(c); }); jump(); },
      turn(dx, dy) {
        flight = null;
        const k = 3.4 / Math.max(500, Math.min(w, h + up + down)), off = aside / 2 * goal.u, was = face3(goal);
        goal.yaw += dx * k; goal.pitch = clamp(goal.pitch - dy * k, -1.4, 1.4);
        if (off) { const now = face3(goal); ['x', 'y', 'z'].forEach((n, i) => { goal[n] += (now[i] - was[i]) * off; }); settle(goal); }
        jump();
      },
      set aside(v) { aside = v; },
      fit(time, snug) { chosen = null; if (Math.abs(goal.yaw) > Math.PI) { const spare = Math.round(goal.yaw / 2 / Math.PI) * 2 * Math.PI; goal.yaw -= spare; cam.yaw -= spare; } const u = snug ? Math.max((tall ? 0.60 : 0.94) / (w - aside), (tall ? 0.90 : 0.62) / h) : whole(), m = face3({ yaw: 0.22, pitch: -0.12 }), x = aside / 2 * u; fly(0.5 + m[0] * x, 0.5 + m[1] * x, 0.5 + m[2] * x, u, time); goal.yaw = 0.22; goal.pitch = -0.12; jump(); },
      fly,
      /* to a genre, style or sub-genre: the thing itself, or its name */
      go(name, time) {
        const it = typeof name === 'string' ? null : name, find = l => (it ? l.includes(it) && it.at && it : l.find(o => o.at && o.name.toLowerCase() === name.toLowerCase())), g = find(D.genres), s = g || find(D.styles) || find(subs) || (it && it.at ? it : null);
        if (!s) return false;
        chosen = null; fly(...warp(s.at), 1 / (Math.max(h, Math.min(w, h * 1.4)) * (g ? 4 : s.sub ? 27 : s.lang ? 9 : 13)), time);
        return s;
      },
      /* Tap a name to go there, an artist to pick them, a cloud to get closer */
      tap(x, y) {
        if (moons && moons.tap(x, y)) return;
        const sign = signAt(x, y);
        const hit = faceAt(x, y);
        if (hit) { if (chosen === hit.id) chosen = null; else hopTo(hit.id); return wake(); }
        if (sign) { if (sign.go.styles && sign.go.styles.length > 1) return fly(...sign.go.at, cam.u / 2.5); if (api.went) api.went(sign.go); return void api.go(sign.go); }
        const dot = (slack, id = dotAt(x, y, slack)) => { if (id === null || id === chosen) return false; hopTo(id); wake(); return true; };
        if (dot(0) || (extra && extra.tap(x, y)) || dot(8)) return;
        if (chosen !== null) { chosen = null; return wake(); }
        const p = pick(x, y, 50);
        if (p) fly(...p, cam.u / 4);
      },
      /* Fly somewhere and back, timing every frame */
      speed(done) {
        if (test) return;
        chosen = null;
        const stops = [() => api.fit(0.4), ...['Metalcore', 'Techno', 'Jazz'].map(p => () => api.go(p, 2.2)), () => { const p = pick(0, 0, 200) || [cam.x, cam.y, cam.z]; fly(...p, cam.u / 40, 1.6); }, () => api.fit(1.8)];
        test = { stops, times: [], most: 0, done };
      },
      get testing() { return !!test; },
      tick(now, dt, raw) {
        api.shared = null;
        if (!on || w < 2) return;
        if (test) {
          if (raw && test.times.running) { test.times.push(raw); test.most = Math.max(test.most, drawn); }
          test.times.running = true;
          if (!flight) {
            const next = test.stops.shift();
            if (next) next(); else { const t = [...test.times].sort((a, b) => a - b), done = test.done, r = { fps: 1000 / (t.reduce((a, b) => a + b, 0) / t.length), slow: t[Math.floor(t.length * 0.99)], mid: t[t.length >> 1], most: t[Math.floor(t.length * 0.9)], dots: test.most }; test = null; done(r); }
          }
        }
        if (flight) { flight.t += dt; const f = flight, k = f.t / f.time; f.step(k); if (k >= 1) { f.done = true; if (flight === f) flight = null; } dirty = true; }
        else {
          /* the first time, the sky swings slowly into place */
          const k = calm.matches ? 1 : 1 - Math.exp(-(intro ? 2 : 14) * dt), off = Math.hypot(goal.x - cam.x, goal.y - cam.y, goal.z - cam.z) > goal.u * 0.05 || Math.abs(goal.u / cam.u - 1) > 1e-3 || Math.abs(goal.yaw - cam.yaw) + Math.abs(goal.pitch - cam.pitch) > 1e-3;
          if (moving && !off) { Object.assign(cam, goal); dirty = true; intro = 0; }
          moving = off && !calm.matches;
          /* moving the spot and the distance together keeps what's under the pointer still */
          if (off) { KEYS.forEach(n => { cam[n] += (goal[n] - cam[n]) * k; }); dirty = true; }
        }
        bendMore(dt); clearUp(dt);
        if (onto) track();
        ease(!!flight || moving);
        /* a picture that follows right on another is drawn the quick way, and the last one again with care */
        if (!dirty && rushed) { rushed = streak = false; dirty = true; } else { rushed = dirty && streak && !calm.matches; streak = dirty; }
        /* covered: the view still flies to where it is going, but what nobody can see isn't drawn */
        if (cover === 'all') { late = false; return; }
        if (cover === 'dots') { if (!dirty) return exact(); if (flight || moving) { pace(raw); ease(true); } M = face3(); dirty = look(now, Math.min(0.05, dt)); paint(now); api.frames++; return; }
        if (!dirty) { beat(raw); exact(); if (extra) extra.draw(now, dt); if (moons) moons.draw(now, dt); return; }
        if (flight || moving) { pace(raw); ease(true); }
        M = face3();
        dirty = look(now, Math.min(0.05, dt));
        /* every see-through layer over the dots costs time, however little is on it. So while things move the threads, the
           names and the links between your own artists (cloud.js) share one; in a still picture each has its own */
        const share = rushed && !(extra && extra.apart);
        paint(now); wipe();
        if (share) { api.shared = pen; if (extra) { pen.save(); extra.draw(now, dt, pen); pen.restore(); } }
        write(dt); if (late) dirty = true;
        if ((flight || moving) && !test && !api.out) { wanted = null; tallyUp(12000); }
        if (extra && !share) extra.draw(now, dt);
        if (moons) moons.draw(now, dt);
        api.frames++;
      },
      /* true if the browser draws 3D without the graphics chip, which is many times slower */
      get unaided() { return !gl || /swiftshader|llvmpipe|software|basic render/i.test(api.chip); },
      /* what draws the dots, in the browser's words */
      get chip() { if (!gl) return ''; const x = gl.getExtension('WEBGL_debug_renderer_info'); return String(gl.getParameter(x ? x.UNMASKED_RENDERER_WEBGL : gl.RENDERER)); },
      frames: 0, get faces() { return near; }
    };
    if (document.fonts) document.fonts.ready.then(() => { widths.clear(); edges.clear(); wake(); });
    addEventListener('theme', wake);
    return api;
  };
})();
