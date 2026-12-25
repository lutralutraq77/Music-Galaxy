/* Threads: what ties the sky together, drawn on its own see-through layer over the dots.
   - Wormholes: people who worked together but sit in clouds far apart. Tap one to fly through it.
   - Routes: the shortest chain of people who worked together, from one artist to another.
   - Islands: styles join up, most alike first, as you loosen how alike they must be.
   - Gravity: rings that show where the sky bends (the bending itself is in sky.js).
   Who worked with whom comes from MusicBrainz: bands and their members, collaborations and shared records. */
(function () {
  'use strict';
  const D = window.SKY_DATA, calm = matchMedia('(prefers-reduced-motion: reduce)');
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v)), smooth = t => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); }, lerp = (a, b, k) => a + (b - a) * k;
  const add = (src, failed) => { const s = document.createElement('script'); s.src = 'map/2/' + src; s.onload = () => s.remove(); s.onerror = () => { s.remove(); setTimeout(failed, 4000); }; document.head.append(s); };

  /* How two artists are tied, in words */
  const HOW = { m: 'band and member', c: 'worked together', s: 'played live together', g: 'a side project', f: 'founder', d: 'conductor or director', i: 'the same person' };
  const words = (how, what) => { if (how) return HOW[how]; let [title, year] = what.split('|'); if (title.length > 42) title = title.trim() + '…'; return `both on “${title}”${year ? ` (${year})` : ''}`; };

  window.Threads = function ({ canvas, sky, box }, on) {
    const pen = canvas.getContext('2d');
    let holes = [], joins = [], show = true, showing = new Map(), looked = 0, lit = null, mouse = null, tunnel = null, trail = null, list = null, strands = [], clock = 0, stale = true;
    const me = { canvas, boxes: [], tap, draw, solo: false, alone: 0, at: (x, y) => (trail && trail.pos ? trail.pos.findIndex((p, i) => Math.hypot(p[0] - x, p[1] - y) < Math.max(24, (trail.size && trail.size[i] || 0) + 4)) : -1),
      find(id) { const i = trail && trail.pos ? trail.steps.findIndex(o => o.id === id) : -1; return i < 0 ? null : { id, x: trail.pos[i][0], y: trail.pos[i][1], r: trail.size ? trail.size[i] : 20 }; } };
    const byArtist = new Map();

    window.skyHoles = o => {
      joins = o.joins;
      holes = o.holes.map(([an, ai, as, ax, ay, az, bn, bi, bs, bx, by, bz, how, what], i) => {
        const a = { name: an, id: ai, style: as, p: [ax, ay, az] }, b = { name: bn, id: bi, style: bs, p: [bx, by, bz] }, h = { i, a, b, why: words(how, what), glow: 0 };
        [a, b].forEach(e => { if (!byArtist.has(e.id)) byArtist.set(e.id, []); byArtist.get(e.id).push(h); });
        return h;
      });
      ready(); stale = true; sky.redraw();
    };
    let ready; const loaded = new Promise(ok => { ready = ok; });
    const fetchHoles = () => add('holes.js', fetchHoles);
    fetchHoles();

    /* ---------- Wormholes ---------- */

    /* An arc between two spots that swings out, away from the middle of the sky */
    function arc(h) {
      const a = sky.warp(h.a.p), b = sky.warp(h.b.p), m = a.map((v, i) => (v + b[i]) / 2 - 0.5), d = Math.hypot(...a.map((v, i) => v - b[i])), n = Math.hypot(...m) || 1, out = m.map((v, i) => 0.5 + v + (n > 0.02 ? v / n : [0, -1, 0][i]) * d * 0.42);
      return k => { const q = 1 - k; return [0, 1, 2].map(i => q * q * a[i] + 2 * q * k * out[i] + k * k * b[i]); };
    }
    /* Far out, only the strongest. Closer, more of those that start or end in view. An artist you picked shows all of theirs. */
    function choose(f) {
      const next = new Set(), near = sky.zoom, most = near < 1.6 ? (f.w < 600 ? 9 : 20) : f.chosen !== null && byArtist.has(f.chosen) ? 5 : f.w < 600 ? 7 : 13, seen = p => { const [x, y, s] = sky.px(...p); return s && Math.abs(x) < f.w / 2 && Math.abs(y) < f.h / 2; };
      if (show && !f.islands && !trail) {
        if (f.chosen !== null && byArtist.has(f.chosen)) byArtist.get(f.chosen).slice(0, 12).forEach(h => next.add(h));
        if (near < 1.6) holes.slice(0, most).forEach(h => next.add(h));
        else for (const h of holes) { if (next.size >= most) break; if (seen(sky.warp(h.a.p)) || seen(sky.warp(h.b.p))) next.add(h); }
      }
      if (lit) next.add(lit);
      next.forEach(h => { if (!showing.has(h)) showing.set(h, { glow: 0 }); });
      showing.forEach((v, h) => { v.to = next.has(h) ? 1 : 0; });
    }
    const tone = (style, a) => { const c = D.styles[style].rgb, n = THEME.dark ? 1.25 : 0.86; return `rgba(${c.map(v => Math.min(255, Math.round(v * n + (THEME.dark ? 30 : 0))))},${a})`; };

    function hole(h, v, f, t) {
      const near = sky.zoom > 1.6;
      const at = arc(h), pts = [];
      for (let i = 0; i <= 22; i++) { const p = sky.px(...at(i / 22)); if (p[2]) pts.push(p); else pts.push(null); }
      v.pts = pts;
      const A = pts[0], B = pts[22], strong = h === lit || (f.chosen !== null && (h.a.id === f.chosen || h.b.id === f.chosen)), a = v.glow * (strong ? 1 : near ? 0.5 : 0.78);
      const from = A || pts.find(Boolean), to = B || [...pts].reverse().find(Boolean);
      if (!from) return;
      const g = pen.createLinearGradient(from[0], from[1], to[0] + 0.01, to[1]);
      g.addColorStop(0, tone(h.a.style, 1)); g.addColorStop(1, tone(h.b.style, 1));
      const line = () => { pen.beginPath(); let up = true; pts.forEach(p => { if (!p) { up = true; return; } if (up) pen.moveTo(p[0], p[1]); else pen.lineTo(p[0], p[1]); up = false; }); pen.stroke(); };
      pen.strokeStyle = g;
      pen.globalAlpha = a * 0.16; pen.lineWidth = strong ? 12 : 7; line();
      pen.globalAlpha = a * 0.9; pen.lineWidth = strong ? 2.6 : 1.5; line();
      /* a spark runs along it */
      if (!calm.matches) {
        const k = (t * 0.16 + h.i * 0.37) % 1, p = sky.px(...at(k));
        if (p[2]) { pen.globalAlpha = a * Math.sin(Math.PI * k); pen.fillStyle = THEME.dark ? '#fff' : tone(k < 0.5 ? h.a.style : h.b.style, 1); pen.beginPath(); pen.arc(p[0], p[1], strong ? 4 : 2.6, 0, 7); pen.fill(); }
      }
      /* the two mouths */
      [[A, h.a], [B, h.b]].forEach(([p, e]) => {
        if (!p || Math.abs(p[0]) > f.w / 2 + 20 || Math.abs(p[1]) > f.h / 2 + 200) return;
        const r = strong ? 10 : 6.5;
        pen.globalAlpha = a; pen.strokeStyle = tone(e.style, 1); pen.lineWidth = 2;
        for (let i = 0; i < 2; i++) { pen.beginPath(); pen.ellipse(p[0], p[1], r - i * 3, (r - i * 3) * 0.62, t * (i ? -0.9 : 0.6) + h.i, 0, 7); pen.stroke(); }
      });
      pen.globalAlpha = 1;
    }
    const font = size => `500 ${size}px 'Radio Canada Big', 'Helvetica Neue', Arial, sans-serif`;
    /* A name in clear space, on the page's own ground so it reads over anything */
    function tag(text, x, y, f, size = 14) {
      pen.font = font(size);
      const half = pen.measureText(text).width / 2 + 8, X = clamp(x, half + 4 - f.w / 2, f.w / 2 - half - 4), b = [X - half, y - size * 0.85, X + half, y + size * 0.85];
      if (Math.abs(x) > f.w / 2 + 40 || b[1] < -f.h / 2 || b[3] > f.h / 2 || me.boxes.some(o => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1])) return;
      me.boxes.push(b);
      pen.fillStyle = THEME.dark ? 'rgba(11,12,16,.86)' : 'rgba(250,250,250,.9)'; pen.beginPath(); pen.roundRect(b[0], b[1], half * 2, size * 1.7, size); pen.fill();
      pen.fillStyle = THEME.dark ? '#fff' : '#000'; pen.textAlign = 'center'; pen.textBaseline = 'middle'; pen.fillText(text, X, y + 0.5);
    }

    /* Where a line leaves the view, or ends */
    function leaving(l, X, Y) {
      const seen = q => q && Math.abs(q[0]) < X && Math.abs(q[1]) < Y;
      for (let i = l.length - 1; i >= 0; i--) if (seen(l[i])) {
        const p = l[i], q = l[i + 1]; if (!q) return p;
        const dx = q[0] - p[0], dy = q[1] - p[1], k = Math.min(1, (X - p[0] * Math.sign(dx)) / Math.abs(dx || 1e-9), (Y - p[1] * Math.sign(dy)) / Math.abs(dy || 1e-9));
        return [p[0] + dx * k, p[1] + dy * k];
      }
    }

    /* ---------- Flying through ---------- */

    const other = (h, e) => (h.a === e ? h.b : h.a);
    /* Into one mouth, along the thread, and out of the other */
    async function through(h, e) {
      if (tunnel) return false;
      const to = other(h, e), there = sky.placeOf(to.id);
      lit = h; stale = true; on.riding(!calm.matches);
      if (!calm.matches) {
        if (!await sky.flyTo(sky.warp(e.p), 1 / 16000, 1.2)) { lit = null; stale = true; on.riding(false); return false; }
        const at = arc(h), way = e === h.a ? at : k => at(1 - k);
        tunnel = { from: e, to, t: 0, time: 1.7 };
        const ok = await sky.ride(way, k => 1 / lerp(16000, 3000, Math.sin(Math.PI * k)), tunnel.time);
        tunnel = null; on.riding(false);
        if (!ok) { lit = null; stale = true; sky.redraw(); return false; }
      }
      on.riding(false); await there; lit = null; stale = true;
      await sky.meet(to.id);
      on.through(e, to, h.why);
      return true;
    }
    function rush(f, dt) {
      const T = tunnel, H = f.h + f.up + f.down; T.t += dt;
      const k = clamp(T.t / T.time, 0, 1), a = Math.sin(Math.PI * k), far = Math.hypot(f.w, H) / 2, cy = (f.down - f.up) / 2, night = THEME.dark;
      const g = pen.createRadialGradient(0, cy, 0, 0, cy, far);
      g.addColorStop(0, tone(T.to.style, 0.95 * a)); g.addColorStop(0.16, tone(T.to.style, 0.5 * a)); g.addColorStop(0.55, night ? `rgba(11,12,16,${0.75 * a})` : `rgba(250,250,250,${0.75 * a})`); g.addColorStop(1, tone(T.from.style, 0.55 * a));
      pen.fillStyle = g; pen.fillRect(-f.w / 2, -f.h / 2 - f.up, f.w, H);
      pen.lineCap = 'round';
      for (let i = 0; i < 90; i++) {
        const q = (i * 0.618034 + T.t * (0.7 + (i % 7) * 0.12)) % 1, w = i * 2.39996 + T.t * 0.7, r = q * q * far * 1.1 + 12, l = 8 + q * q * 150;
        pen.globalAlpha = a * smooth(q * 3) * 0.8; pen.strokeStyle = tone(i % 3 ? T.to.style : T.from.style, 1); pen.lineWidth = 1 + q * 3.5;
        pen.beginPath(); pen.moveTo(Math.cos(w) * r, cy + Math.sin(w) * r); pen.lineTo(Math.cos(w) * (r + l), cy + Math.sin(w) * (r + l)); pen.stroke();
      }
      pen.globalAlpha = 1;
    }

    /* ---------- Routes ---------- */

    let net = null, asking = null, got = null;
    window.skyLinks = text => {
      const lines = text.split('\n'), to = lines.map(() => []), ties = [];
      lines.forEach((l, a) => { if (l) l.split('\t').forEach(o => { const i = o.indexOf('|'), b = a + parseInt(o.slice(0, i), 36); to[a].push(b, ties.length); to[b].push(a, ties.length); ties.push(o.slice(i + 1)); }); });
      net = { to, ties }; got();
    };
    function openNet() {
      if (!asking) { asking = new Promise(ok => { got = ok; }); const go = () => add('links.js', go); go(); }
      return asking;
    }
    /* The fewest steps, but rather through well-known people, and rather not through orchestras that played with everybody */
    function path(from, to) {
      const cost = new Float32Array(net.to.length).fill(Infinity), back = new Map(), heap = [[0, from]];
      cost[from] = 0;
      const push = o => { let i = heap.length; heap.push(o); while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= o[0]) break; heap[i] = heap[p]; i = p; } heap[i] = o; };
      const pop = () => { const top = heap[0], o = heap.pop(); if (heap.length) { let i = 0; for (;;) { let c = 2 * i + 1; if (c >= heap.length) break; if (c + 1 < heap.length && heap[c + 1][0] < heap[c][0]) c++; if (heap[c][0] >= o[0]) break; heap[i] = heap[c]; i = c; } heap[i] = o; } return top; };
      while (heap.length) {
        const [c, a] = pop();
        if (a === to) break;
        if (c > cost[a] + 1e-6) continue;
        const l = net.to[a];
        for (let i = 0; i < l.length; i += 2) {
          const b = l[i], d = c + 1 + 0.09 * Math.log2(1 + b / 100) + (b === to ? 0 : 0.07 * Math.max(0, Math.log2(net.to[b].length / 60)));
          if (d < cost[b] - 1e-6) { cost[b] = d; back.set(b, [a, l[i + 1]]); push([d, b]); }
        }
      }
      if (!back.has(to)) return null;
      const steps = [];
      for (let b = to; b !== from; b = back.get(b)[0]) { const [how, what = ''] = net.ties[back.get(b)[1]].split(/\|(.*)/s); steps.unshift({ rank: b, why: words(how, what.replace('\u001f', '|')) }); }
      return [{ rank: from, why: '' }, ...steps];
    }
    /* from and to are entries of the book of names. Resolves with the artists on the way, or null */
    async function route(from, to) {
      await Promise.all([sky.openBook(), openNet()]);
      const found = path(from.rank, to.rank);
      return found && found.map(o => ({ ...sky.book[o.rank], why: o.why }));
    }
    async function light(steps, room) {
      if (!steps) { if (trail) sky.tighten(); trail = me.pos = null; me.solo = false; me.alone = 0; stale = true; sky.quiet = list ? 0.95 : 1; return sky.redraw(); }
      const spots = await Promise.all(steps.map(o => sky.placeOf(o.id)));
      trail = { steps: steps.map((o, i) => ({ ...o, p: spots[i], style: sky.styleOf(o.id) })), t: 0, room, spots };
      stale = true; sky.quiet = 0.25; sky.frameAll(spots, room);
    }
    /* A cluster on its own: the same web, spread over the whole view and turned with the sky, but always the same size */
    function spread(f, T) {
      const p = T.spots, n = p.length, { top, bottom, left = 0 } = T.room, tight = f.w < 600, W = f.w - left - (tight ? 20 : left || f.w < 1000 ? 80 : 440), H = Math.max(110, f.h - top - bottom), mid = (top - bottom) / 2, over = left ? left / 2 - 20 : f.w < 1000 ? 0 : 150, side = tight ? 34 : 80;
      const c = [0, 1, 2].map(j => p.reduce((s, q) => s + q[j], 0) / n), wide = Math.max(1e-6, ...p.map(q => Math.hypot(q[0] - c[0], q[1] - c[1], q[2] - c[2]))), eye = { x: c[0], y: c[1], z: c[2], u: wide / 200 };
      const out = p.map(q => sky.px(...q, eye).slice(0, 2)), bx = Math.max(1, W / 2 - side), by = Math.max(12, H / 2 - (tight ? 34 : 66));
      const room = Math.min(190, Math.sqrt(W * H / n) * 0.8), size = clamp(room * 0.24, 15, 40);
      const kx = bx / Math.max(1, ...out.map(q => Math.abs(q[0]))), ky = by / Math.max(1, ...out.map(q => Math.abs(q[1]))), k = Math.min(kx, ky) * 1.7;
      out.forEach(q => { q[0] *= Math.min(kx, k); q[1] *= Math.min(ky, k); });
      for (let r = 0; r < 60; r++) {
        for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) { const dx = out[i][0] - out[j][0], dy = out[i][1] - out[j][1] || 0.1 * (i - j), d = Math.hypot(dx, dy), o = (room - d) / 2; if (o > 0) { out[i][0] += dx / d * o; out[i][1] += dy / d * o; out[j][0] -= dx / d * o; out[j][1] -= dy / d * o; } }
        out.forEach(q => { q[0] = clamp(q[0], -bx, bx); q[1] = clamp(q[1], -by, by); });
      }
      out.forEach((q, i) => { q[0] += over; q[1] += mid; if (!calm.matches) { q[0] += 4 * Math.sin(clock * 0.5 + i * 1.9); q[1] += 4 * Math.cos(clock * 0.43 + i * 2.6); } });
      out.size = size;
      return out;
    }
    function drawTrail(f, dt) {
      const T = trail, ink = THEME.dark ? '255,255,255' : '0,0,0'; T.t += calm.matches ? 99 : dt;
      const at = T.steps.map(o => sky.px(...sky.warp(o.p))), grown = Math.max(0, T.t - 0.7) / 0.45;
      /* a route is a chain; in a cluster each artist hangs on the one most like them (up) */
      const up = i => T.steps[i].up ?? i - 1;
      /* close neighbors are nudged apart so each keeps its own face */
      const pos = at.map(p => [p[0], p[1]]);
      for (let k = 0; k < 24; k++) for (let i = 0; i < pos.length; i++) for (let j = 0; j < i; j++) { const dx = pos[i][0] - pos[j][0], dy = pos[i][1] - pos[j][1] || 0.1 * (i - j), d = Math.hypot(dx, dy), o = (56 - d) / 2; if (o > 0) { pos[i][0] += dx / d * o; pos[i][1] += dy / d * o; pos[j][0] -= dx / d * o; pos[j][1] -= dy / d * o; } }
      const to = me.solo && pos.length > 1 ? 1 : 0; me.alone = calm.matches ? to : clamp(me.alone + (to ? dt : -dt) / 0.7, 0, 1);
      const own = smooth(me.alone), flat = own ? spread(f, T) : null;
      if (flat) pos.forEach((p, i) => { p[0] = at[i][2] ? lerp(p[0], flat[i][0], own) : flat[i][0]; p[1] = at[i][2] ? lerp(p[1], flat[i][1], own) : flat[i][1]; at[i][2] = 1; });
      T.pos = me.pos = pos;
      pen.lineCap = 'round';
      for (let i = 1; i < pos.length; i++) {
        const j = up(i), k = clamp(grown - i + 1, 0, 1), [x, y] = pos[j], [X, Y] = pos[i];
        if (!k || !at[i][2] || !at[j][2]) continue;
        const ex = lerp(x, X, k), ey = lerp(y, Y, k);
        [[11, 0.14], [3.5, 0.92]].forEach(([wide, a]) => { pen.lineWidth = wide; pen.strokeStyle = `rgba(${ink},${a})`; pen.beginPath(); pen.moveTo(x, y); pen.lineTo(ex, ey); pen.stroke(); });
      }
      if (!calm.matches && pos.length > 1 && grown > pos.length) {
        const all = pos.length - 1, q = (T.t * 0.55) % all, i = Math.floor(q), k = q - i, j = up(i + 1), X = lerp(pos[j][0], pos[i + 1][0], k), Y = lerp(pos[j][1], pos[i + 1][1], k);
        pen.fillStyle = `rgb(${ink})`; pen.beginPath(); pen.arc(X, Y, 6, 0, 7); pen.fill();
      }
      T.steps.forEach((o, i) => {
        if (!at[i][2] || grown < i) return;
        const [x, y] = pos[i], r = lerp(i === 0 || i === pos.length - 1 ? 19 : 15, flat ? flat.size * (i === me.playing ? 1.25 : 1) : 0, own) * smooth((grown - i) * 2 + 0.3), picked = own && f.chosen === o.id;
        T.size = T.size || []; T.size[i] = r;
        pen.fillStyle = `rgb(${ink})`; pen.beginPath(); pen.arc(x, y, r + (picked ? 5 : 2.5), 0, 7); pen.fill();
        if (i === me.playing) { pen.strokeStyle = `rgb(${ink})`; pen.lineWidth = 2.5; pen.beginPath(); pen.arc(x, y, r + 8, 0, 7); pen.stroke(); }
        pen.drawImage(sky.face(o.style, o.id), x - r, y - r, r * 2, r * 2);
      });
      const half = i => Math.max(20, (T.size && T.size[i]) || 0), box = i => [pos[i][0] - half(i), pos[i][1] - half(i), pos[i][0] + half(i), pos[i][1] + half(i)];
      me.boxes.push(...pos.map((_, i) => box(i)));
      T.steps.map((o, i) => i).sort((a, b) => (b === 0 || b === pos.length - 1) - (a === 0 || a === pos.length - 1)).forEach(i => {
        if (at[i][2] && grown >= i) { const n = me.boxes.length; [half(i) + 14, -half(i) - 14].some(y => { tag(T.steps[i].name, pos[i][0], pos[i][1] + y, f, own ? 15 : 14); return me.boxes.length > n; }); }
      });
    }

    /* ---------- Islands ---------- */

    const spots = sky.styleSpots, listed = l => (l.length < 3 ? l.join(' and ') : `${l[0]}, ${l[1]} and ${l.length - 2} more`);
    /* loose: 0 = every style on its own, 1 = one continent */
    async function merge(loose) {
      await loaded;
      if (loose === null) { list = null; strands = []; stale = true; sky.quiet = trail ? 0.25 : 1; sky.merge(null); return null; }
      const n = Math.round(clamp(loose, 0, 1) * joins.length);
      if (list && list.n === n) return list;
      const root = D.styles.map((_, i) => i), find = i => { while (root[i] !== i) i = root[i]; return i; };
      strands = joins.slice(0, n); strands.forEach(([a, b]) => { root[find(a)] = find(b); });
      const groups = new Map();
      D.styles.forEach((s, i) => { if (spots[i]) { const k = find(i); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); } });
      list = [...groups.values()].map(styles => {
        styles.sort((a, b) => D.styles[b].count - D.styles[a].count);
        const count = styles.reduce((t, i) => t + D.styles[i].count, 0), by = new Map(), at = [0, 1, 2].map(j => styles.reduce((t, i) => t + spots[i][j] * D.styles[i].count, 0) / count);
        styles.forEach(i => { const g = D.styles[i].g; by.set(g, (by.get(g) || 0) + D.styles[i].count); });
        const genres = [...by].sort((x, y) => y[1] - x[1]).filter(([, c]) => c > count * 0.04);
        const one = genres.length === 1, whole = one && count > D.genres[genres[0][0]].count * 0.6;
        return { styles, count, at, rgb: D.styles[styles[0]].rgb, short: one && !whole && styles.length > 2 ? `${D.styles[styles[0]].name} +${styles.length - 1}` : !one && genres.length > 2 && groups.size > 1 ? `${D.genres[genres[0][0]].name} +${genres.length - 1}` : '', name: styles.length === 1 ? D.styles[styles[0]].name : groups.size === 1 ? 'All music' : one ? (whole ? D.genres[genres[0][0]].name : listed(styles.map(i => D.styles[i].name))) : listed(genres.map(([g]) => D.genres[g].name)) };
      }).sort((a, b) => b.count - a.count);
      list.n = n;
      list.forEach(o => o.styles.forEach(i => { list.of = list.of || {}; list.of[i] = o; }));
      stale = true; sky.quiet = 1; sky.merge(list);
      return list;
    }
    function drawIslands(f) {
      const fade = 1 - smooth((f.s - 12000) / 20000);
      if (!fade) return;
      pen.lineCap = 'round';
      const wide = clamp(f.s * 0.011, 5, 60);
      [[1, 0.2], [0.42, 0.42]].forEach(([k, a]) => strands.forEach(([p, q], i) => {
        const A = sky.px(...spots[p]), B = sky.px(...spots[q]);
        if (!A[2] || !B[2]) return;
        const c = list.of[p].rgb, last = i === strands.length - 1 ? 1.8 : 1;
        pen.globalAlpha = Math.min(1, a * fade * last); pen.lineWidth = wide * k; pen.strokeStyle = `rgb(${c.map(v => Math.round(THEME.dark ? v * 0.8 + 50 : v))})`;
        pen.beginPath(); pen.moveTo(A[0], A[1]); pen.lineTo(B[0], B[1]); pen.stroke();
      }));
      pen.globalAlpha = 1;
    }

    /* ---------- Gravity ---------- */

    /* Rings fall in toward whoever is playing */
    function rings(f, t) {
      const g = f.well;
      if (!g.k || !g.at || trail || list) return;
      const [x, y, s] = sky.px(...g.at), R = f.reach * 1.25 * s;
      if (!s || R < 26 || Math.abs(x) > f.w / 2 + R || Math.abs(y) > f.h / 2 + R) return;
      const far = 1 - smooth((R - 500) / 900), ink = THEME.dark ? '255,255,255' : '0,0,0';
      for (let i = 0; i < 4; i++) {
        const q = calm.matches ? (i + 1) / 4.5 : 1 - ((t * 0.09 + i / 4) % 1), r = R * q * q + 14;
        pen.strokeStyle = `rgba(${ink},${0.34 * g.k * far * Math.sin(Math.PI * clamp(q, 0, 1))})`; pen.lineWidth = 1.4;
        pen.beginPath(); pen.arc(x, y, r, 0, 7); pen.stroke();
      }
    }

    /* ---------- Every frame ---------- */

    function draw(now, dt) {
      const f = sky.frame, dpr = Math.min(1.5, f.dpr), H = f.h + f.up + f.down, W1 = Math.round(f.w * dpr), H1 = Math.round(H * dpr), moved = canvas.width !== W1 || canvas.height !== H1;
      if (moved) { canvas.width = W1; canvas.height = H1; }
      clock += dt;
      if (stale || calm.matches || now - looked > 180) { choose(f); looked = now; stale = false; }
      pen.setTransform(dpr, 0, 0, dpr, f.w / 2 * dpr, (f.up + f.h / 2) * dpr); pen.clearRect(-f.w / 2, -f.h / 2 - f.up, f.w, H);
      me.boxes = [...f.shut];
      if (tunnel) return rush(f, dt);
      if (list) drawIslands(f);
      rings(f, clock);
      showing.forEach((v, h) => {
        v.glow = calm.matches ? v.to : v.to ? Math.min(1, v.glow + dt / 0.5) : Math.max(0, v.glow - dt / 0.35);
        if (!v.glow && !v.to) showing.delete(h); else if (v.glow) hole(h, v, f, clock);
      });
      if (trail) drawTrail(f, dt);
      else if (!f.islands) {
        const over = hover();
        if (over && over.h !== lit) { [over.h.a, over.h.b].forEach(e => { const p = sky.px(...sky.warp(e.p)); if (p[2]) tag(e.name, p[0], p[1] - 24, f); }); }
        /* where the picked artist's wormholes lead */
        if (f.chosen !== null && byArtist.has(f.chosen)) showing.forEach((v, h) => {
          const e = h.a.id === f.chosen ? h.b : h.b.id === f.chosen ? h.a : null; if (!e || v.glow < 0.5 || !v.pts) return;
          const p = sky.px(...sky.warp(e.p)), l = h.a === e ? [...v.pts].reverse() : v.pts, inside = leaving(l, f.w / 2 - 50, f.h / 2 - 34);
          v.label = null;
          if (inside) { const n = me.boxes.length; tag('to ' + e.name, inside[0], inside[1] - 14, f, 13); if (me.boxes.length > n) v.label = me.boxes[n]; }
        });
      }
    }

    /* ---------- Pointing ---------- */

    const from = e => { const r = box.getBoundingClientRect(), f = sky.frame; return [e.clientX - r.left - f.w / 2, e.clientY - r.top - f.h / 2]; };
    box.addEventListener('pointermove', e => { if (e.pointerType !== 'touch') mouse = e.target === box ? from(e) : null; });
    box.addEventListener('pointerleave', () => { mouse = null; box.style.cursor = ''; });
    /* The thread closest to a spot, and which of its ends is nearer */
    function hit(x, y, wide) {
      let best = null, least = wide;
      showing.forEach((v, h) => {
        if (v.glow < 0.4 || !v.pts) return;
        const b = v.label; if (b && x > b[0] && x < b[2] && y > b[1] && y < b[3]) { best = { h, k: h.a.id === sky.frame.chosen ? 0 : 1 }; least = -1; }
        for (let i = 1; i < v.pts.length; i++) {
          const p = v.pts[i - 1], q = v.pts[i]; if (!p || !q) continue;
          const dx = q[0] - p[0], dy = q[1] - p[1], k = clamp(((x - p[0]) * dx + (y - p[1]) * dy) / (dx * dx + dy * dy || 1), 0, 1), d = Math.hypot(p[0] + dx * k - x, p[1] + dy * k - y);
          if (d < least) { least = d; best = { h, k: (i - 1 + k) / (v.pts.length - 1) }; }
        }
      });
      return best;
    }
    function hover() { if (!mouse) sky.unpoint(); const at = mouse && sky.over(...mouse), o = mouse && !at && hit(...mouse, 9); box.style.cursor = o || at ? 'pointer' : ''; return o; }
    function tap(x, y) {
      if (trail && trail.pos) { const i = me.at(x, y); if (i >= 0) { on.step(trail.steps[i], i); return true; } }
      const o = hit(x, y, 13);
      if (!o) return false;
      through(o.h, o.k < 0.5 ? o.h.a : o.h.b);
      return true;
    }

    /* Through a wormhole from this artist if they have one, or else from the nearest or one of the strongest */
    async function jump(id) {
      await loaded;
      const theirs = id !== undefined && byArtist.get(id);
      if (theirs) { const h = theirs[Math.floor(Math.random() * Math.min(3, theirs.length))]; return through(h, h.a.id === id ? h.a : h.b); }
      if (id !== undefined) return null;
      const list1 = [...showing.keys()].filter(h => showing.get(h).to), pool = list1.length ? list1 : holes.slice(0, 40), h = pool[Math.floor(Math.random() * pool.length)];
      return through(h, Math.random() < 0.5 ? h.a : h.b);
    }
    sky.extra = me;
    /* From one artist of the cluster to the closest one that way */
    function step(id, dx, dy) {
      const a = me.find(id); if (!a) return null;
      let go = null, least = Infinity;
      trail.pos.forEach((p, i) => { const x = p[0] - a.x, y = p[1] - a.y, d = Math.hypot(x, y), c = (x * dx + y * dy) / (d || 1); if (d > 1 && c > 0.4 && d * (2 - c) < least) { least = d * (2 - c); go = trail.steps[i].id; } });
      return go;
    }
    return { route, light, step, refit() { if (trail && !me.solo) sky.frameAll(trail.spots, trail.room); }, set room(r) { if (trail) trail.room = r; }, get solo() { return me.solo; }, set solo(yes) { if (me.solo === yes) return; me.solo = yes; if (!yes && trail) sky.frameAll(trail.spots, trail.room); sky.redraw(); }, set playing(i) { me.playing = i; }, merge, jump, get holes() { return holes; }, get lit() { return trail; }, get islands() { return list; }, get showing() { return [...showing.keys()]; }, get tunnel() { return !!tunnel; }, get wormholes() { return show; }, set wormholes(yes) { show = yes; stale = true; sky.redraw(); } };
  };
})();
