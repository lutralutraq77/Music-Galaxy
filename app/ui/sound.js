/* The sound itself: one song at a time, from the address on this computer that the Rust side gave.
   Tells when it can be heard, when it is over, and when it broke, and how loud its low, middle and high notes are. */
(function () {
  'use strict';
  /* no sound for so long, while there should be, means that it broke */
  const PATIENCE = 8000, BANDS = [[40, 220], [220, 2200], [2200, 9000]];

  window.Sound = function (on) {
    const el = new Audio(); el.crossOrigin = 'anonymous'; el.preload = 'auto';
    let ears = null, room = null, loud = null, out = null, volume = 100, hushed = 1, notes = null, playing = false, heard = false, listened = 0, from = 0, moved = 0, was = -1;
    /* made at the first song: some systems show an app with an open sound channel as playing */
    function wire() {
      if (room) return;
      room = new AudioContext(); loud = room.createGain(); ears = room.createAnalyser(); ears.fftSize = 2048; ears.smoothingTimeConstant = 0.55;
      notes = new Uint8Array(ears.frequencyBinCount);
      room.createMediaElementSource(el).connect(loud); loud.connect(ears); ears.connect(out = room.createGain()); out.gain.value = volume / 100 * hushed; out.connect(room.destination);
    }
    /* while paused it stays quiet: going on asks for the sound again */
    const broke = () => { if (!el.src) return; const wanted = playing; api.stop(); if (wanted) on.broke(); };
    const go = () => { if (room.state === 'suspended') room.resume().catch(() => {}); el.play().catch(e => { if (e.name !== 'AbortError' && playing) broke(); }); };
    el.addEventListener('ended', () => { if (el.src) { playing = false; on.over(); } });
    el.addEventListener('error', broke);
    el.addEventListener('loadedmetadata', () => { if (from) el.currentTime = Math.min(from, Math.max(0, (el.duration || from) - 1)); from = 0; });
    setInterval(() => {
      const t = performance.now();
      if (!playing || el.currentTime !== was) { if (playing && !heard && was >= 0 && el.currentTime > was) { heard = true; on.heard(); } if (playing && was >= 0 && el.currentTime > was && el.currentTime - was < 3) listened += el.currentTime - was; was = el.currentTime; moved = t; } else if (t - moved > PATIENCE) broke();
    }, 50);

    const api = {
      /* louder songs are turned down to the usual level, never the other way */
      play(address, { at = 0, loudness = 0 } = {}) {
        wire(); loud.gain.value = 10 ** (-Math.max(0, loudness || 0) / 20);
        from = at; heard = false; was = -1; moved = performance.now(); playing = true; el.src = address; go();
      },
      stop() { playing = heard = false; from = 0; el.pause(); el.removeAttribute('src'); el.load(); },
      pause() { playing = false; el.pause(); },
      resume() { playing = true; moved = performance.now(); go(); },
      get ready() { return !!el.src; },
      /* whether something can be heard now */
      get sounding() { return playing && heard; },
      get at() { return from || el.currentTime; }, set at(s) { moved = performance.now(); if (el.readyState) el.currentTime = s; else from = s; },
      get length() { return Number.isFinite(el.duration) ? el.duration : 0; },
      /* 0..100, after the wave took its measure: a quiet song still moves it */
      get volume() { return volume; }, set volume(v) { volume = v; if (out) out.gain.value = v / 100 * hushed; },
      /* far down while you or the app speak. The volume you chose stays */
      hush(yes) { hushed = yes ? 0.15 : 1; if (out) out.gain.setTargetAtTime(volume / 100 * hushed, room.currentTime, 0.08); },
      get hushed() { return hushed < 1; },
      /* seconds of sound that were heard since the start, without what was jumped over */
      get listened() { return listened; },
      /* how loud the low, middle and high notes are now, 0..1 each */
      tone() {
        if (!api.sounding) return [0, 0, 0];
        ears.getByteFrequencyData(notes);
        const step = room.sampleRate / ears.fftSize;
        return BANDS.map(([lo, hi], i) => { let n = 0, sum = 0; for (let k = Math.ceil(lo / step); k * step < hi && k < notes.length; k++, n++) sum += notes[k]; return Math.min(1, (sum / n / 255 * [1, 1.15, 1.5][i]) ** 1.8 * 1.2); });
      }
    };
    return api;
  };
})();
