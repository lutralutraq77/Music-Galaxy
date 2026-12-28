/* Talking to the app. `Ears` listens to the microphone after a press and has the speech model turn it into words, `Mouth`
   says answers out loud. Neither has to be there: nothing else waits for them. */
(function () {
  'use strict';
  /* in pieces of a twentieth of a second: a silence that ends it, how long nothing at all may be heard, and the longest request */
  const PIECE = 800, SILENCE = 18, NOTHING = 120, LONGEST = 300, BEFORE = 6;
  const failed = code => Object.assign(new Error(code), { code });

  /* words(samples) asks the model. onPartial({ text }) is what was heard so far, onFinal({ text }) all of it.
     onState({ state: 'idle', why }) is the end: why is undefined, 'nothing', 'failed' or 'stopped' */
  window.Ears = function (words) {
    const tell = { partial() {}, final() {}, state() {} };
    let now = null;
    function end(turn, why) { if (now !== turn) return; now = null; close(turn); tell.state({ state: 'idle', why }); }
    function close(turn) { if (turn.stream) turn.stream.getTracks().forEach(t => t.stop()); if (turn.room) turn.room.close().catch(() => {}); turn.stream = turn.room = null; }
    const all = turn => { const samples = []; for (const p of turn.pieces) for (const v of p) samples.push(v); return samples; };

    /* everything that was said, to the model */
    async function finish(turn) {
      if (now !== turn || turn.done) return;
      turn.done = true; close(turn);
      if (!turn.spoke) return end(turn, 'nothing');
      /* models answer one question at a time, so the time for the last one starts when the one before is answered */
      await turn.asking; if (now !== turn) return;
      let text; try { text = await words(all(turn)); } catch (e) { return end(turn, 'failed'); }
      if (now !== turn) return;
      if (!text) return end(turn, 'nothing');
      tell.final({ text }); end(turn);
    }
    /* what was said so far, so you see what it hears. One question at a time: a slow model just shows less often */
    async function soFar(turn) {
      const upTo = turn.pieces.length;
      try { const text = await words(all(turn)); if (now === turn && !turn.done && text) tell.partial({ text }); }
      catch (e) { if (now === turn && !turn.done) end(turn, 'failed'); }
      turn.asking = null; turn.shown = upTo;
    }
    function take(turn, piece) {
      if (now !== turn || turn.done) return;
      const loud = Math.sqrt(piece.reduce((sum, v) => sum + v * v, 0) / PIECE) / 32768;
      /* louder than the room is somebody talking. The room is the quietest of the last seconds */
      if (loud) turn.levels.push(loud); if (turn.levels.length > 60) turn.levels.shift();
      const talking = loud > Math.max(0.008, Math.min(0.05, Math.min(...turn.levels) * 3));
      turn.pieces.push(piece);
      if (talking) { turn.run++; turn.quiet = 0; if (turn.run > 1) turn.spoke = true; } else { turn.run = 0; turn.quiet++; }
      if (!turn.spoke) { if (turn.pieces.length > BEFORE) turn.pieces.shift(); if (++turn.waited >= NOTHING) finish(turn); return; }
      if (turn.quiet >= SILENCE || turn.pieces.length >= LONGEST) return void finish(turn);
      if (!turn.asking && turn.pieces.length - turn.shown >= 20) turn.asking = soFar(turn);
    }

    return {
      async start() {
        const turn = now = { pieces: [], levels: [], run: 0, quiet: 0, waited: 0, shown: 0, spoke: false, done: false, asking: null, stream: null, room: null };
        try {
          turn.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
          if (now !== turn) return close(turn);
          turn.room = new AudioContext(); await turn.room.audioWorklet.addModule('ears-work.js');
          if (now !== turn) return close(turn);
          const hear = new AudioWorkletNode(turn.room, 'hear', { numberOfOutputs: 0 }); hear.port.onmessage = e => take(turn, e.data);
          turn.room.createMediaStreamSource(turn.stream).connect(hear); if (turn.room.state === 'suspended') await turn.room.resume();
          /* a microphone that is pulled out ends it like a silence */
          turn.stream.getTracks()[0].addEventListener('ended', () => finish(turn));
        } catch (e) { if (now !== turn) return close(turn); now = null; close(turn); throw failed(e.name === 'NotAllowedError' ? 'not_granted' : 'no_microphone'); }
      },
      /* the first time it takes what was said. The second time, or when told to, it lets go of that */
      async stop(leave) { if (!now) return; if (leave || now.done || !now.room) end(now, 'stopped'); else await finish(now); },
      onPartial(f) { tell.partial = f; }, onFinal(f) { tell.final = f; }, onState(f) { tell.state = f; }
    };
  };

  /* Only voices that are on this computer: others send every answer to a company. Without one there is no Mouth */
  window.Mouth = function () {
    const out = window.speechSynthesis;
    if (!out) return null;
    /* browsers load the voices after the first time somebody asks for them */
    out.getVoices();
    let said = null, over = 0;
    const voices = () => out.getVoices().filter(v => v.localService), pick = () => { const all = voices(), en = all.filter(v => /^en\b/i.test(v.lang)); return en.find(v => v.default) || en[0] || all.find(v => v.default) || all[0]; };
    return {
      speak: text => new Promise(done => {
        const voice = pick(); if (!voice || !text) return done(false);
        out.cancel(); const u = said = new SpeechSynthesisUtterance(text); u.voice = voice; u.lang = voice.lang;
        /* some browsers forget to say that it is over */
        const end = () => { if (said === u) { clearTimeout(over); said = null; } done(true); }; u.onend = u.onerror = end; clearTimeout(over); over = setTimeout(end, 4000 + text.length * 120); out.speak(u);
      }),
      stop: () => out.cancel()
    };
  };
})();
