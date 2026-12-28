/* The way to the Rust side of the app, which finds songs, gets their sound and keeps what is yours. The screens never go to
   the internet themselves. app/contract/ has an example of everything asked and answered here.
   The window sets START before this runs: what was kept, and how the app was started. */
(function () {
  'use strict';
  const start = window.START || {}, kept = { artists: null, look: null, server: null, unchartedHidden: false, ...start.kept };
  /* what goes wrong comes as one word, such as offline */
  const ask = (name, input) => window.__TAURI__.core.invoke(name, input).catch(word => { throw Object.assign(new Error(String(word)), { word }); });
  /* one after another, so an older list can't replace a newer one */
  let last = Promise.resolve();
  window.CORE = {
    kept, damaged: !!start.damaged, speedTest: !!start.speedTest,
    /* the map is too big to be part of the screens: it has an address of its own */
    mapAt: window.MAP_AT || 'map/',
    map(file) { document.write(`<script src="${this.mapAt}${file}"><\/script>`); },
    /* what changed, together with all that stays */
    keep(change) { Object.assign(kept, change); const now = structuredClone(kept); return last = last.catch(() => {}).then(() => ask('keep', { kept: now })); },
    songs: who => ask('songs', { who }),
    find: track => ask('find', { track })
  };
})();
