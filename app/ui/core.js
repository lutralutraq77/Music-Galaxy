/* The way to the Rust side of the app, which finds songs, gets their sound and keeps what is yours. The screens never go to
   the internet themselves. app/contract/ has an example of everything asked and answered here.
   The window, or the server that gives out the page, sets START before this runs: what was kept, and how the app was started. */
(function () {
  'use strict';
  const start = window.START || {}, kept = { artists: null, look: null, server: null, speech: null, map: null, unchartedHidden: false, clusters: null, queue: null, volume: null, choices: {}, ...start.kept };
  /* what goes wrong comes as one word, such as offline */
  const own = window.__TAURI__ ? window.__TAURI__.core.invoke : async (name, input) => {
    /* opened in a browser: the server that gave this page answers */
    let reply; try { reply = await fetch('/api/' + name, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) }); } catch (e) { throw 'gone'; }
    const answer = await reply.json(); if (!reply.ok) throw answer; return answer;
  };
  const ask = (name, input) => own(name, input).catch(word => { throw Object.assign(new Error(String(word)), { word }); });
  /* one after another, so an older list can't replace a newer one */
  let last = Promise.resolve();
  window.CORE = {
    kept, damaged: !!start.damaged, copy: start.copy || null, part: !!start.part, speedTest: !!start.speedTest, taste: start.taste || { plays: 0, artists: [] }, agentsIn: !!start.agents,
    /* the map is too big to be part of the screens: it has an address of its own */
    mapAt: window.MAP_AT || 'map/',
    map(file) { document.write(`<script src="${this.mapAt}${file}"><\/script>`); },
    /* your artists as long as nothing was kept */
    first: null,
    /* what changed, together with all that stays, and what it was before: another page may have changed something else.
       When the server of the page is gone, it is kept as soon as that is back */
    keep(change) {
      const before = structuredClone(kept); if (change.artists) before.artists ||= this.first;
      Object.assign(kept, change); const input = { before, kept: structuredClone(kept) };
      const send = () => ask('keep', input).catch(e => { if (e.word !== 'gone') throw e; return new Promise(ok => setTimeout(ok, 3000)).then(send); });
      return last = last.catch(() => {}).then(send);
    },
    /* what to do when something can't be saved */
    unsaved() {},
    /* a song that was listened to: { artist, mbid, title, seconds, ended, skipped }. Gives what your listening says now */
    heard: song => ask('heard', { song }),
    /* songs to keep on this computer: { sought, track }. Each of the three gives the whole list: { songs, bytes } */
    download: songs => ask('download', { songs }),
    downloads: () => ask('downloads', {}),
    removeDownloads: songs => ask('remove_downloads', { songs }),
    /* where other agents come in: a page has it at its own address */
    door: start.door || location.origin + '/mcp',
    /* the days one can go back to, the newest first. 'before-' and a time in seconds: as it was before somebody went back then */
    days: () => ask('days', {}),
    /* the window starts again by itself. Until then nothing may be kept over what came back: it waits behind this for ever */
    goBack(day) {
      const back = last.catch(() => {}).then(() => ask('go_back', { day }));
      last = back.then(() => new Promise(() => {}));
      return back.then(() => { if (!window.__TAURI__) location.reload(); });
    },
    /* other agents: { do: 'door' | 'switch' | 'key' | 'remove' | 'work' | 'front' | 'answer', … } */
    agents: what => ask('agents', { ask: what }),
    /* Claude Code, which runs in the background: { do: 'state' | 'say' | 'follow' | 'answer' | 'stop', … } */
    claude: what => ask('claude', { ask: what }),
    /* who = { name, album, mbid }: { mbid, near } = who that is for certain, and who is heard by the same people */
    alike: who => ask('alike', { who }),
    /* who = [{ name, album, mbid, place }]. Gives { ids, who: [{ mbid, place }] } for the map that was made then: place is a number
       on it. Without ids, that map knows nobody's ID */
    onMap: (made, who) => ask('on_map', { made, who }),
    /* whether there is a speech model that answers */
    canHear: () => ask('can_hear', {}),
    /* spoken = { samples, names }: one channel, 16,000 a second, and names it may hear. Gives the words, or '' */
    words: spoken => ask('words', { spoken }),
    songs: who => ask('songs', { who }),
    /* the name of the picture on their YouTube channel, which is then at mapAt + 'face/' + name. null: not certain, or none */
    face: who => ask('face', { who }),
    /* the small ones for the galaxy, for who is in view and who may come next. { faces: [{ name, sure } or null], rest }, in that
       order. null: not known yet. Not sure: a better one may come. Only who is asked for is looked up, so ask again */
    portraits: (who, ahead) => ask('portraits', { who, ahead }),
    find: track => ask('find', { track }),
    /* wanted = { artist, title, year }, sought = { artist, title, album, seconds } */
    albums: wanted => ask('albums', { wanted }),
    album: wanted => ask('album', { wanted }),
    matching: sought => ask('matching', { sought }),
    /* wrong = the ids of what was heard */
    correct: (sought, wrong) => ask('correct', { sought, wrong })
  };
})();
