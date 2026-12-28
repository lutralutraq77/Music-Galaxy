/* Draws the sample covers and portraits. Artifacts can't load pictures from other
   sites, so every image here is painted by this file. Same name in, same picture out. */
(function () {
  'use strict';
  const S = 560;

  function dice(name) {
    let a = 2166136261;
    for (const ch of name) a = Math.imul(a ^ ch.charCodeAt(0), 16777619);
    return (lo = 0, hi = 1) => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return lo + (hi - lo) * (((t ^ (t >>> 14)) >>> 0) / 4294967296);
    };
  }
  const canvas = size => Object.assign(document.createElement('canvas'), { width: size, height: size });

  const grain = (() => {
    const el = canvas(S), c = el.getContext('2d'), d = c.createImageData(S, S), r = dice('grain');
    for (let i = 0; i < d.data.length; i += 4) {
      d.data[i] = d.data[i + 1] = d.data[i + 2] = r(0, 255);
      d.data[i + 3] = 34;
    }
    c.putImageData(d, 0, 0);
    return el;
  })();

  /* ---- Building blocks ---- */
  const down = (c, ...stops) => {
    const g = c.createLinearGradient(0, 0, 0, S);
    stops.forEach((s, i) => g.addColorStop(i / (stops.length - 1), s));
    return g;
  };
  const glow = (c, x, y, size, color, strength = 1) => {
    const g = c.createRadialGradient(x, y, 0, x, y, size);
    g.addColorStop(0, color); g.addColorStop(1, color + '00');
    c.save(); c.globalAlpha = strength; c.fillStyle = g; c.fillRect(0, 0, S, S); c.restore();
  };
  const disc = (c, x, y, size, color) => { c.fillStyle = color; c.beginPath(); c.arc(x, y, size, 0, 7); c.fill(); };
  const ridge = (c, r, y, height, color) => {
    const a = r(0, 6), b = r(0, 6);
    c.fillStyle = color; c.beginPath(); c.moveTo(0, S);
    for (let x = 0; x <= S; x += 8) c.lineTo(x, y + Math.sin(x / 95 + a) * height + Math.sin(x / 31 + b) * height * .35);
    c.lineTo(S, S); c.fill();
  };
  /* One person from the chest up; s is the size of the head */
  function person(c, x, y, s, { coat, skin, hair, long, light }) {
    if (long) {
      c.fillStyle = hair; c.beginPath(); c.moveTo(x - s * .98, y + s * 2);
      c.bezierCurveTo(x - s * 1.15, y - s * .4, x - s * .8, y - s * 1.3, x, y - s * 1.3);
      c.bezierCurveTo(x + s * .8, y - s * 1.3, x + s * 1.15, y - s * .4, x + s * .98, y + s * 2); c.fill();
    }
    const face = c.createLinearGradient(x - s, 0, x + s, 0);
    face.addColorStop(0, light); face.addColorStop(.42, skin); face.addColorStop(1, coat);
    c.fillStyle = face;
    c.beginPath(); c.ellipse(x, y, s * .74, s, 0, 0, 7); c.fill();
    c.fillRect(x - s * .32, y + s * .7, s * .64, s * .8);
    const cloth = c.createLinearGradient(x - s * 2, 0, x + s, 0);
    cloth.addColorStop(0, skin); cloth.addColorStop(.4, coat); cloth.addColorStop(1, coat);
    c.fillStyle = cloth; c.beginPath(); c.moveTo(x - s * 2.1, S + 4);
    c.bezierCurveTo(x - s * 2, y + s * 1.7, x - s * 1.1, y + s * 1.45, x - s * .34, y + s * 1.2);
    c.quadraticCurveTo(x, y + s * 1.55, x + s * .34, y + s * 1.2);
    c.bezierCurveTo(x + s * 1.1, y + s * 1.45, x + s * 2, y + s * 1.7, x + s * 2.1, S + 4); c.fill();
    c.fillStyle = hair; c.beginPath(); c.moveTo(x - s * .78, y + s * (long ? .5 : 0));
    c.bezierCurveTo(x - s * .95, y - s * (long ? 1.62 : 1.4), x + s * .95, y - s * (long ? 1.62 : 1.4), x + s * .78, y + s * (long ? .5 : 0));
    c.bezierCurveTo(x + s * .62, y - s * .55, x + s * .1, y - s * .62, x - s * .2, y - s * .62);
    c.bezierCurveTo(x - s * .5, y - s * .55, x - s * .66, y - s * .3, x - s * .78, y + s * (long ? .5 : 0)); c.fill();
  }

  /* ---- Kinds of picture. p = [darkest, middle, light, accent] ---- */
  const kinds = {
    band(c, r, p, count = 4) {
      c.fillStyle = down(c, p[1], p[0]); c.fillRect(0, 0, S, S);
      glow(c, S * .4, S * .3, S * .62, p[2], .75);
      const s = [0, 118, 92, 80, 66][count], gap = S / (count + .35);
      const order = [...Array(count).keys()].sort((a, b) => Math.abs(b - (count - 1) / 2) - Math.abs(a - (count - 1) / 2));
      order.forEach(i => {
        const middle = 1 - Math.abs(i - (count - 1) / 2) / count;
        person(c, S / 2 + (i - (count - 1) / 2) * gap, S * (count === 1 ? .43 : .5 - middle * .08) + r(-14, 14), s * r(.94, 1.06),
          { coat: p[0], skin: p[1], light: p[2], hair: i % 2 ? p[3] : p[0], long: count === 1 || i % 2 === 1 });
      });
    },
    solo(c, r, p) { kinds.band(c, r, p, 1); },
    trio(c, r, p) { kinds.band(c, r, p, 3); },
    ghost(c, r, p) {
      c.fillStyle = down(c, p[1], p[0]); c.fillRect(0, 0, S, S);
      glow(c, S * .7, S * .2, S * .5, p[2], .5);
      const g = c.createLinearGradient(S * .25, 0, S * .8, 0);
      g.addColorStop(0, p[2]); g.addColorStop(1, p[1]);
      c.fillStyle = g; c.beginPath(); c.moveTo(S * .16, S);
      c.bezierCurveTo(S * .22, S * .1, S * .78, S * .1, S * .86, S); c.fill();
      c.strokeStyle = p[0]; c.globalAlpha = .28; c.lineWidth = 7;
      [.3, .42, .6, .72].forEach(x => { c.beginPath(); c.moveTo(S * (x * .5 + .25), S * .52); c.quadraticCurveTo(S * x, S * .72, S * (x + r(-.05, .05)), S); c.stroke(); });
      c.globalAlpha = 1; c.fillStyle = p[0];
      [.43, .57].forEach(x => { c.beginPath(); c.ellipse(S * x, S * .42, 19, 27, 0, 0, 7); c.fill(); });
    },
    dusk(c, r, p) {
      c.fillStyle = down(c, p[0], p[1], p[3]); c.fillRect(0, 0, S, S);
      const x = S * r(.4, .66), y = S * .33;
      glow(c, x, y, S * .5, p[2], .8);
      disc(c, x, y, S * .15, p[2]);
      for (let i = 0; i < 46; i++) disc(c, r(0, S), r(0, S * .55), r(.8, 2.6), p[2]);
      ridge(c, r, S * .6, 20, p[1]);
      c.fillStyle = down(c, p[3], p[1], p[0]); c.fillRect(0, S * .66, S, S);
      c.fillStyle = p[2];
      for (let i = 0; i < 26; i++) { c.globalAlpha = r(.25, .8); const w = r(10, 90) * (1 - i / 34); c.fillRect(x - w / 2 + r(-12, 12), S * .67 + i * 7, w, 3); }
      c.globalAlpha = 1; c.fillStyle = p[0];
      c.beginPath(); c.moveTo(S * .18, S * .74); c.quadraticCurveTo(S * .42, S * .92, S * .7, S * .72); c.quadraticCurveTo(S * .44, S * .83, S * .18, S * .74); c.fill();
      c.fillRect(S * .405, S * .6, 24, 104); disc(c, S * .426, S * .585, 15, p[0]);
    },
    tree(c, r, p) {
      c.fillStyle = down(c, p[2], p[1]); c.fillRect(0, 0, S, S);
      glow(c, S * .5, S * .42, S * .5, p[3], .55);
      ridge(c, r, S * .84, 9, p[0]);
      const tips = [];
      const grow = (x, y, angle, len, w) => {
        const nx = x + Math.cos(angle) * len, ny = y + Math.sin(angle) * len;
        c.strokeStyle = p[0]; c.lineWidth = w; c.lineCap = 'round';
        c.beginPath(); c.moveTo(x, y); c.lineTo(nx, ny); c.stroke();
        if (w < 1.6) { tips.push([nx, ny]); return; }
        grow(nx, ny, angle - r(.2, .62), len * r(.7, .86), w * .68);
        grow(nx, ny, angle + r(.2, .62), len * r(.7, .86), w * .68);
      };
      grow(S * .5, S * .88, -Math.PI / 2, S * .17, 21);
      tips.forEach(([x, y]) => { c.globalAlpha = r(.45, .95); disc(c, x, y, r(4, 13), p[3]); });
      c.globalAlpha = 1;
    },
    arches(c, r, p) {
      c.fillStyle = down(c, p[0], p[1]); c.fillRect(0, 0, S, S);
      for (let i = 0; i < 6; i++) {
        const w = S * (.94 - i * .145), top = S * (.05 + i * .085);
        c.fillStyle = i === 5 ? p[2] : i % 2 ? p[0] : p[1]; c.globalAlpha = i === 5 ? 1 : .88;
        c.beginPath(); c.moveTo(S / 2 - w / 2, S * .9); c.lineTo(S / 2 - w / 2, top + w / 2);
        c.arc(S / 2, top + w / 2, w / 2, Math.PI, 0); c.lineTo(S / 2 + w / 2, S * .9); c.fill();
      }
      c.globalAlpha = 1;
      glow(c, S / 2, S * .62, S * .42, p[3], .75);
      c.fillStyle = p[0]; c.fillRect(0, S * .9, S, S);
      c.beginPath(); c.moveTo(S * .455, S * .92); c.lineTo(S * .48, S * .72); c.lineTo(S * .52, S * .72); c.lineTo(S * .545, S * .92); c.fill();
      disc(c, S / 2, S * .695, 14, p[0]);
    },
    shards(c, r, p) {
      c.fillStyle = p[0]; c.fillRect(0, 0, S, S);
      const n = 7, at = [];
      for (let y = 0; y <= n; y++) for (let x = 0; x <= n; x++) at.push([x / n * S + (x % n ? r(-34, 34) : 0), y / n * S + (y % n ? r(-34, 34) : 0)]);
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        const i = y * (n + 1) + x, near = 1 - Math.hypot(x + .5 - n * .45, y + .5 - n * .42) / n;
        [[i, i + 1, i + n + 1], [i + 1, i + n + 2, i + n + 1]].forEach(t => {
          c.fillStyle = r() < .13 ? p[3] : r() < near * .75 ? p[2] : p[1]; c.globalAlpha = Math.max(.12, near * r(.3, 1.1));
          c.beginPath(); t.forEach((k, j) => c[j ? 'lineTo' : 'moveTo'](...at[k])); c.fill();
        });
      }
      c.globalAlpha = 1;
    },
    waves(c, r, p) {
      c.fillStyle = p[0]; c.fillRect(0, 0, S, S);
      const a = r(0, 6), b = r(26, 46), hues = [p[3], p[2], p[1]];
      for (let i = -9; i < 25; i++) {
        c.strokeStyle = hues[((i % 3) + 3) % 3]; c.lineWidth = 9 + 6 * Math.sin(i + a);
        c.beginPath();
        for (let x = -10; x <= S + 10; x += 8) c.lineTo(x, i * 25 + Math.sin(x / 78 + a + i * .1) * b * 1.5 + Math.sin(x / 33 - i * .24) * b * .55);
        c.stroke();
      }
    },
    rings(c, r, p) {
      c.fillStyle = down(c, p[1], p[0]); c.fillRect(0, 0, S, S);
      const x = S * r(.42, .58), y = S * r(.44, .56);
      for (let i = 15; i > 0; i--) disc(c, x + Math.sin(i * .7) * 7, y + i * 2.2, i * 16.5, [p[0], p[1], p[2], p[3]][i % 4]);
      glow(c, x - 60, y - 80, S * .4, p[2], .5);
    },
    tiles(c, r, p) {
      const n = 10, q = S / n;
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        const grass = y < 3 || (y === 3 && r() < .55);
        c.fillStyle = grass ? (r() < .5 ? p[3] : p[2]) : (r() < .5 ? p[1] : p[0]);
        c.fillRect(x * q, y * q, q + 1, q + 1);
      }
    },
    bloom(c, r, p) {
      c.fillStyle = down(c, p[1], p[0]); c.fillRect(0, 0, S, S);
      for (let i = 0; i < 9; i++) glow(c, r(0, S), r(0, S), S * r(.18, .46), i % 3 ? p[2] : p[3], r(.45, .9));
      c.strokeStyle = p[2]; c.lineWidth = 1.4; c.globalAlpha = .5;
      for (let i = 0; i < 22; i++) { c.beginPath(); c.moveTo(S / 2, S * 1.05); c.quadraticCurveTo(S * r(.2, .8), S * .5, S * r(-.1, 1.1), S * r(-.1, .5)); c.stroke(); }
      c.globalAlpha = 1;
    },
    cage(c, r, p) {
      c.fillStyle = p[1]; c.fillRect(0, 0, S, S);
      c.strokeStyle = p[3]; c.lineWidth = 9; c.lineCap = 'round';
      const top = S * .24, low = S * .76;
      for (let i = -3; i <= 3; i++) { c.beginPath(); c.moveTo(S / 2, top); c.bezierCurveTo(S / 2 + i * 48, top + 20, S / 2 + i * 48, top + 70, S / 2 + i * 48, low); c.stroke(); }
      [.45, .76].forEach(y => { c.beginPath(); c.moveTo(S / 2 - 148, S * y); c.lineTo(S / 2 + 148, S * y); c.stroke(); });
      c.beginPath(); c.arc(S / 2, top - 22, 20, 0, 7); c.stroke();
      disc(c, S * .5, S * .6, 34, p[2]);
    }
  };

  const drawn = new Map();
  function cover(name, kind, ...palette) {
    if (!drawn.has(name)) {
      const el = canvas(S), c = el.getContext('2d');
      kinds[kind](c, dice(name), palette);
      c.globalCompositeOperation = 'overlay';
      c.drawImage(grain, 0, 0);
      drawn.set(name, el.toDataURL('image/jpeg', .86));
    }
    return drawn.get(name);
  }
  window.cover = cover;
})();
