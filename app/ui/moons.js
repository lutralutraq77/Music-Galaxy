/* Albums as moons: whoever is picked in the sky is circled by their albums, up to ten. Tap one to open it.
   Drawn on a small canvas of its own that travels with the artist, so the rest of the sky needn't be drawn again. */
(function () {
  'use strict';
  const calm = matchMedia('(prefers-reduced-motion: reduce)'), MOST = 10, W = 460, H = 370, FLAT = 0.78;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  window.Moons = function ({ canvas, sky, hidden }, on) {
    const pen = canvas.getContext('2d');
    let id = null, all = [], shown = 0, clock = 0, hot = null, open = null, look = null, met = null, hangs = null, swing = [0, 0], swung = [0, 0], spots = [], ring = null, at = '', covers = new Map();

    /* Covers come on sheets: ten artists, a row each. Others are a picture of their own (o.art.whole). The last ones are kept */
    const strips = new Map();
    function strip(src) {
      if (strips.has(src)) return strips.get(src);
      const im = new Image(); im.onload = () => { im.ok = true; sky.redraw(); if (calm.matches) draw(0, 0); }; im.src = src;
      if (strips.size > 24) strips.delete(strips.keys().next().value);
      strips.set(src, im); return im;
    }
    /* The album's sleeve, as a round picture. Real art goes in o.art (the sheet, and its place there); it is used as
       soon as it has loaded. Until then, or without one, a made-up sleeve in the artist's own color: the same album
       always gets the same one */
    function cover(o, who = id) {
      const key = who + o.title + (o.year || '');
      if (o.art) {
        if (covers.has(key) && covers.get(key).real) return covers.get(key);
        const im = strip(o.art.src);
        if (im.ok) {
          const c = document.createElement('canvas'), x = c.getContext('2d'), n = o.art.whole ? Math.min(im.width, im.height) : im.width / 10; c.width = c.height = 120; c.real = true;
          x.beginPath(); x.arc(60, 60, 60, 0, 7); x.clip(); x.drawImage(im, (o.art.x || 0) * n, (o.art.y || 0) * n, n, n, 0, 0, 120, 120);
          x.beginPath(); x.arc(60, 60, 58.5, 0, 7); x.lineWidth = 3; x.strokeStyle = 'rgba(128,128,128,.7)'; x.stroke();
          if (covers.size > 300) covers.clear();
          covers.set(key, c); return c;
        }
      }
      if (covers.has(key)) return covers.get(key);
      let n = 7; for (const c of key) n = (n * 31 + c.codePointAt(0)) >>> 0;
      const c = document.createElement('canvas'), x = c.getContext('2d'), rgb = sky.rgbOf(who), roll = k => { n = (n * 1103515245 + 12345) >>> 0; return (n >>> 8) % 1000 / 1000 * k; };
      const tone = f => `rgb(${rgb.map(v => Math.round(f > 1 ? 255 - (255 - v) * (2 - f) : v * f))})`;
      c.width = c.height = 80;
      x.beginPath(); x.arc(40, 40, 40, 0, 7); x.clip();
      x.fillStyle = tone([0.3, 0.5, 0.75, 1.25, 1.6][Math.floor(roll(5))]); x.fillRect(0, 0, 80, 80);
      x.translate(40, 40); x.rotate(roll(6.3));
      const kind = Math.floor(roll(4)); x.fillStyle = tone(1.8); x.globalAlpha = 0.85;
      if (kind === 0) { x.beginPath(); x.arc(roll(14), 0, 13 + roll(9), 0, 7); x.fill(); }
      if (kind === 1) for (let i = -2; i < 3; i++) x.fillRect(-60, i * 17, 120, 5 + roll(4));
      if (kind === 2) x.fillRect(-60, roll(10), 120, 60);
      if (kind === 3) { x.lineWidth = 5; x.strokeStyle = tone(1.8); for (const r of [10, 21, 32]) { x.beginPath(); x.arc(0, 0, r, 0, 7); x.stroke(); } }
      if (covers.size > 300) covers.clear();
      covers.set(key, c);
      return c;
    }
    const short = t => (t.length > 20 ? t.slice(0, 19).trim() + '…' : t);

    function draw(now, dt) {
      const f = sky.frame, me = id !== null && f.chosen === id && f.on && all.length && !hidden() ? sky.faces.find(c => c.id === id) : null, was = !!ring;
      shown = calm.matches || !dt ? (me ? 1 : 0) : clamp(shown + (me ? dt : -dt) / 0.45, 0, 1);
      if (!me) {
        ring = hangs = null; spots = [];
        if (canvas.style.visibility !== 'hidden') canvas.style.visibility = 'hidden';
        shown = 0;
        if (was) { on.show(null); sky.redraw(); }
        return;
      }
      if (!hot && !calm.matches) clock += dt;
      /* the album of the song pointed at always gets a place, also when it is past the first ten */
      const list = look && !all.includes(look.o) && look.o.who.id === id ? [...all.slice(0, MOST - 1), look.o] : all;
      const dpr = Math.min(2, f.dpr), tight = f.w < 600, wide = Math.min(W, f.w), k = shown * shown * (3 - 2 * shown);
      if (canvas.width !== Math.round(wide * dpr)) { canvas.width = Math.round(wide * dpr); canvas.height = Math.round(H * dpr); canvas.style.width = wide + 'px'; canvas.style.height = H + 'px'; }
      const place = `translate(${me.x - wide / 2}px,${me.y - H / 2}px)`;
      if (place !== at) canvas.style.transform = at = place;
      if (canvas.style.visibility !== 'visible') canvas.style.visibility = 'visible';
      const inner = list.length > 5 ? 4 : list.length, far = tight ? [74, 122] : [96, 156];
      const next = { x: me.x, y: me.y, rx: far[list.length > 5 ? 1 : 0] + 34, ry: far[list.length > 5 ? 1 : 0] * FLAT + 34 };
      ring = next; on.show(ring);
      if (!was) sky.redraw();
      pen.setTransform(dpr, 0, 0, dpr, wide / 2 * dpr, H / 2 * dpr); pen.clearRect(-wide / 2, -H / 2, wide, H);
      const night = THEME.dark, ink = night ? '255,255,255' : '0,0,0';
      pen.globalAlpha = k;
      /* a calm patch of ground, so they stand out from the dots */
      pen.save(); pen.scale(1, next.ry / next.rx);
      const g = pen.createRadialGradient(0, 0, 0, 0, 0, next.rx), paper = night ? '11,12,16' : '250,250,250';
      g.addColorStop(0, `rgba(${paper},.86)`); g.addColorStop(0.72, `rgba(${paper},.74)`); g.addColorStop(1, `rgba(${paper},0)`);
      pen.fillStyle = g; pen.beginPath(); pen.arc(0, 0, next.rx, 0, 7); pen.fill(); pen.restore();
      /* the paths they follow */
      pen.lineWidth = 1.2; pen.strokeStyle = `rgba(${ink},.2)`;
      far.slice(0, list.length > 5 ? 2 : 1).forEach(r => { pen.beginPath(); pen.ellipse(0, 0, r * k, r * FLAT * k, 0, 0, 7); pen.stroke(); });
      const angle = i => { const out = i >= inner ? 1 : 0, n = out ? list.length - inner : inner; return swing[out] + (i - out * inner) / n * Math.PI * 2 + (out ? 0.5 - clock * 0.045 : -0.9 + clock * 0.07); };
      /* the bars above and below hide the top and the foot of the ring. So its ring swings the album of a song pointed at to the
         left, and goes on turning from there */
      if (look !== met) {
        met = look;
        const i = look && look.song ? list.indexOf(look.o) : -1, out = i >= inner ? 1 : 0;
        if (i >= 0) { const a = angle(i) - swing[out] + swung[out], off = Math.atan2(Math.sin(Math.PI - a), Math.cos(Math.PI - a)); if (Math.abs(off) > 0.5) swung[out] += off; }
      }
      swing = swing.map((v, i) => v + (swung[i] - v) * (calm.matches || !dt ? 1 : 1 - Math.exp(-7 * dt)));
      spots = list.map((o, i) => {
        const out = i >= inner, r = far[out ? 1 : 0] * (0.4 + 0.6 * k), a = angle(i);
        const y = Math.sin(a);
        return { o, x: Math.cos(a) * r, y: y * r * FLAT, r: (tight ? 15 : 20) * (0.92 + 0.14 * y) * (o === hot || o === open || (look && o === look.o) ? 1.18 : 1) };
      });
      pen.fillStyle = `rgb(${ink})`; pen.beginPath(); pen.arc(0, 0, me.r + 4, 0, 7); pen.fill();
      pen.drawImage(sky.face(me.style, id), -me.r, -me.r, me.r * 2, me.r * 2);
      /* the song pointed at hangs on its album by a loose line, on the side away from the artist */
      const from = look && look.song && spots.find(s => s.o === look.o);
      let tail = null;
      if (from) {
        const far = Math.hypot(from.x, from.y) || 1, ux = from.x / far, uy = from.y / far, sway = Math.sin(clock * 1.7), long = from.r + 30;
        const y = from.y + uy * long + 6 + ux * sway * 4, x = clamp(from.x + ux * long - uy * sway * 4, 12 - wide / 2, wide / 2 - 12);
        tail = { x, y: clamp(y, 26 - H / 2, H / 2 - 12), r: 6 };
        pen.lineWidth = 1.8; pen.strokeStyle = `rgba(${ink},.6)`; pen.beginPath(); pen.moveTo(from.x, from.y);
        pen.quadraticCurveTo((from.x + tail.x) / 2 - uy * (9 + sway * 5), (from.y + tail.y) / 2 + ux * (9 + sway * 5) + 7, tail.x, tail.y); pen.stroke();
        pen.fillStyle = `rgb(${ink})`; pen.beginPath(); pen.arc(tail.x, tail.y, tail.r, 0, 7); pen.fill();
      }
      [...spots].sort((a, b) => a.y - b.y).forEach(s => {
        if (s.o === open) { pen.fillStyle = `rgb(${ink})`; pen.beginPath(); pen.arc(s.x, s.y, s.r + 4, 0, 7); pen.fill(); }
        pen.fillStyle = night ? '#0b0c10' : '#fafafa'; pen.beginPath(); pen.arc(s.x, s.y, s.r + 1.8, 0, 7); pen.fill();
        pen.drawImage(cover(s.o), s.x - s.r, s.y - s.r, s.r * 2, s.r * 2);
      });
      /* names where there is room, the one pointed at or open first */
      const write = (text, x, y) => { pen.lineWidth = 4; pen.strokeStyle = night ? 'rgba(11,12,16,.85)' : 'rgba(250,250,250,.9)'; pen.fillStyle = `rgb(${ink})`; pen.strokeText(text, x, y); pen.fillText(text, x, y); };
      const lettering = size => { pen.font = `500 ${size}px 'Radio Canada Big', 'Helvetica Neue', Arial, sans-serif`; };
      pen.textAlign = 'center'; pen.textBaseline = 'middle'; pen.lineJoin = 'round'; lettering(16);
      /* whoever is playing has their portrait over the dot: the name goes under that */
      const low = sky.frame.shut.reduce((y, b) => (b[2] - b[0] < 90 && Math.abs((b[0] + b[2]) / 2 - next.x) < 16 && b[1] < next.y && b[3] > next.y ? Math.max(y, b[3] - next.y) : y), me.r);
      const name = sky.nameOf(id), broad = pen.measureText(name).width / 2 + 3; write(name, 0, low + 15); lettering(13);
      const boxes = [[-me.r - 4, -me.r - 4, me.r + 4, me.r + 4], [-broad, low + 5, broad, low + 25], ...spots.map(s => [s.x - s.r, s.y - s.r, s.x + s.r, s.y + s.r])];
      if (tail) {
        const text = look.song.length < 40 ? look.song : look.song.slice(0, 38).trim() + '…', half = pen.measureText(text).width / 2 + 3, x = clamp(tail.x, half - wide / 2, wide / 2 - half), y = tail.y - 17;
        boxes.unshift([x - half, y - 8, x + half, y + 8]); write(text, x, y); hangs = { x: tail.x, y: tail.y, text };
      } else hangs = null;
      [...spots].sort((a, b) => (b.o === hot) - (a.o === hot) || (b.o === open) - (a.o === open)).forEach(s => {
        const strong = s.o === hot || s.o === open || (look && s.o === look.o), text = strong && s.o.title.length < 40 ? s.o.title : short(s.o.title), half = pen.measureText(text).width / 2 + 3, x = clamp(s.x, half - wide / 2, wide / 2 - half), y = s.y + s.r + 11, b = [x - half, y - 8, x + half, y + 8];
        const clear = strong || !boxes.some(o => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);
        /* fades rather than flickers as they pass each other */
        s.o.a = calm.matches || !dt ? +clear : clamp((s.o.a || 0) + (clear ? dt : -dt) / 0.3, 0, 1);
        if (clear) boxes.push(b);
        if (!s.o.a) return;
        pen.globalAlpha = k * s.o.a; write(text, x, y);
      });
      pen.globalAlpha = 1; hot = null;
    }
    /* x and y from the middle of the sky */
    const hit = (x, y) => { if (!ring || shown < 0.5) return null; const s = spots.map(o => ({ o: o.o, d: Math.hypot(ring.x + o.x - x, ring.y + o.y - y) })).sort((a, b) => a.d - b.d)[0]; return s && s.d < 24 ? s.o : null; };
    const me = {
      canvas, draw, get ring() { return ring; },
      over(x, y) { hot = hit(x, y); return !!hot; },
      tap(x, y) { const o = hit(x, y); if (o) on.open(o); return !!o; },
      set(who, albums) { if (who === id && albums === all) return; id = who; all = (albums || []).slice(0, MOST); shown = 0; hot = null; sky.redraw(); },
      /* what is pointed at in the strip with songs: { o: the album, song: its name, or '' for the album alone } */
      set look(o) { if (o !== look) { look = o; sky.redraw(); } },
      /* where the song hangs, from the artist, or null */
      get song() { return hangs; },
      set open(o) { if (o !== open) { open = o; sky.redraw(); } },
      /* a sleeve with real art on it may not be readable; its picture then comes from the art itself */
      sleeve(o, who) { try { return cover(o, who).toDataURL(); } catch (e) { return ''; } },
      get spots() { return spots; }
    };
    sky.moons = me;
    return me;
  };
})();
