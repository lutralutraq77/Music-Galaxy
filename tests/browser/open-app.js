'use strict';
/* Opens the app's screens in a browser, with a made-up Rust side: the answers are the ones in app/contract/, for made-up songs
   that are real sound. `asked` is everything the screens asked for, `kept` what they last had kept. A test can change `rust` */
const http = require('node:http'), fs = require('node:fs'), path = require('node:path'), { chromium } = require('playwright');
const repo = path.join(__dirname, '..', '..'), ui = path.join(repo, 'app', 'ui'), TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.webp': 'image/webp' };
const contract = name => JSON.parse(fs.readFileSync(path.join(repo, 'app', 'contract', name + '.json')));
const examples = { songs: contract('songs').answers.certain, find: contract('find').answers['the song itself'], album: contract('album').answers['its songs'], start: contract('kept').answers['the first start'] };

/* One red dot */
const PICTURE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

/* So many seconds of a low note, as a WAV file */
function wav(seconds, rate = 8000) {
  const n = Math.round(seconds * rate), b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / rate * 2 * Math.PI * 110) * 24000), 44 + i * 2);
  return b;
}

/* rust: how each artist and each song answers, by name and by id. A word is an error.
   web: as a page in a browser, where the server that gave the page answers, instead of in the app's window. `rust.gone`: it stopped */
module.exports = async function openApp({ phone = false, start = {}, rust = {}, motion = 'reduce', dark = false, web = false, screen = 1, inside = false } = {}) {
  const claude = { last: 0, turns: {} }, agents = { on: !!(start && start.agents), keys: [], tools: null, calls: [], waiting: {}, last: 0 }, asked = [], sounds = [], stored = [], state = { kept: null }, outside = [];
  rust = { songs: {}, find: {}, album: {}, matching: {}, cover: {}, seconds: 60, wait: 0, ...rust };
  const server = http.createServer((q, r) => {
    const url = decodeURIComponent(q.url.split('?')[0]);
    if (url.startsWith('/sound/')) {
      const file = wav(rust.seconds), size = file.length, m = /bytes=(\d+)-(\d*)/.exec(q.headers.range || ''), from = m ? +m[1] : 0, to = m && m[2] ? +m[2] : size - 1;
      sounds.push({ id: url.slice(7), from }); if (rust.dead) { r.writeHead(409); return r.end(); }
      r.writeHead(m ? 206 : 200, { 'content-type': 'audio/wav', 'content-length': to - from + 1, 'accept-ranges': 'bytes', 'access-control-allow-origin': '*', ...(m ? { 'content-range': `bytes ${from}-${to}/${size}` } : {}) });
      return r.end(file.subarray(from, to + 1));
    }
    if (web && url.startsWith('/api/') && q.method === 'POST' && q.headers['content-type'] === 'application/json') {
      if (rust.gone) return q.socket.destroy();
      let text = ''; q.on('data', d => { text += d; });
      return void q.on('end', async () => { const { answer = null, sorry } = await rustSide(url.slice(5), JSON.parse(text)); r.writeHead(sorry ? 409 : 200, { 'content-type': 'application/json' }); r.end(JSON.stringify(sorry || answer)); });
    }
    if (rust.missing && url === '/map/' + rust.missing) { rust.missed = (rust.missed || 0) + 1; r.writeHead(503); return r.end(); }
    if (rust.missed && url === '/map/covers.js') rust.came = true;
    if (url.startsWith('/map/cover/cover-') || url.startsWith('/map/face/face-')) { r.writeHead(200, { 'content-type': 'image/png' }); return r.end(PICTURE); }
    const root = url.startsWith('/map/') ? path.join(repo, 'app') : ui, f = path.join(root, url.replace(/\/$/, '/index.html'));
    if (!f.startsWith(root + path.sep) || !fs.existsSync(f)) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
    /* `inside`: the test can look at the parts of the galaxy itself, which the app keeps to itself */
    if (inside && url === '/app.js') return r.end(fs.readFileSync(f, 'utf8').replace(/^  window\.MUSIC = /m, '  window.SKY = sky; window.THREADS = threads; window.MOONS = moons;\n$&'));
    fs.createReadStream(f).pipe(r);
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const at = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] }), context = await browser.newContext({ viewport: phone ? { width: 390, height: 660 } : { width: 1280, height: 760 }, deviceScaleFactor: screen, isMobile: phone, hasTouch: phone, reducedMotion: motion, colorScheme: dark ? 'dark' : 'light' });
  const met = new Set();
  const rustSide = async (name, input) => {
    asked.push({ name, ...input });
    if (name === 'keep') { if (rust.keepWait && !state.kept) { const slow = rust.keepWait; rust.keepWait = 0; await new Promise(ok => setTimeout(ok, slow)); } state.kept = structuredClone(input.kept); return rust.keep ? { sorry: rust.keep } : {}; }
    if (name === 'heard') return { answer: rust.taste || { plays: 0, artists: [] } };
    /* who is alike goes by the artist's name */
    if (name === 'alike') { const own = (rust.alike || {})[input.who.name] || []; return typeof own === 'string' ? { sorry: own } : { answer: { mbid: `id of ${input.who.name}`, near: own } }; }
    /* `rust.ids`: each artist's permanent ID by name, `rust.on`: their number on the map by that ID. Without ids it is an older map */
    if (name === 'on_map') return rust.ids ? (typeof rust.ids === 'string' ? { sorry: rust.ids } : { answer: { ids: true, who: input.who.map(w => { const mbid = w.mbid || rust.ids[w.name] || null; return { mbid, place: w.place ?? (rust.on || {})[mbid] ?? null }; }) } }) : { answer: { ids: false, who: [] } };
    /* the speech model: `rust.model` is there, and says `rust.words`. An array: one after the other, and the last again and again */
    if (name === 'can_hear') return { answer: !!rust.model };
    if (name === 'words') { rust.atOnce = Math.max(rust.atOnce || 0, rust.busy = (rust.busy || 0) + 1); if (rust.modelWait) await new Promise(ok => setTimeout(ok, rust.modelWait)); rust.busy--; const all = [].concat(rust.words === undefined ? '' : rust.words), t = all.length > 1 ? (rust.words = all.slice(1), all[0]) : all[0]; return t === null ? { sorry: 'notNow' } : { answer: t }; }
    if (name === 'days') return { answer: rust.days || [] };
    if (name === 'go_back') { rust.went = input.day; return { answer: null }; }
    /* other agents: `callTool` hands one in, and gives what the page answered */
    if (name === 'agents') {
      const { do: what, ...o } = input.ask, door = () => ({ on: agents.on, taken: !!rust.taken, keys: agents.keys.map(name => ({ name, made: 1798454400 })) });
      if (rust.agents) return { sorry: rust.agents };
      if (what === 'switch') agents.on = o.on; if (what === 'key') agents.keys.push(o.name); if (what === 'remove') agents.keys = agents.keys.filter(k => k !== o.name);
      if (what === 'work') { if (o.tools) agents.tools = o.tools; for (let i = 0; i < 20 && agents.on && !agents.calls.length; i++) await new Promise(ok => setTimeout(ok, 50)); return { answer: { on: agents.on, calls: agents.calls.splice(0) } }; }
      if (what === 'answer') { agents.waiting[o.id](o.outcome); return { answer: null }; }
      return { answer: what === 'key' ? { key: 'mg_a-made-up-key', door: door() } : what === 'front' ? null : door() };
    }
    /* Claude Code: `rust.claude` is its state, and `rust.replies(o)` plays the model: o = { talk, brief, tools, use(name, input) },
       and what it gives is the answer, or { sorry } */
    if (name === 'claude') {
      const { do: what, ...o } = input.ask;
      if (what === 'state') return { answer: { on: state.kept ? !!state.kept.choices.claude : !!(((start || {}).kept || {}).choices || {}).claude, state: rust.claude || 'away', signIn: 'claude auth login' } };
      if (what === 'say') {
        if (rust.claude !== 'ready') return { sorry: 'notNow' };
        const turn = ++claude.last, t = claude.turns[turn] = { calls: [], waiting: {}, end: null, stopped: false }; let id = 0;
        const use = (name, input) => new Promise(ok => { t.waiting[++id] = ok; t.calls.push({ id, name, input }); });
        Promise.resolve(rust.replies({ ...o, use, turn: t })).then(end => { t.end = typeof end === 'string' ? { reply: end } : end; }); return { answer: turn };
      }
      /* signing in: `rust.code` is the one that works */
      if (what === 'signIn') return rust.claude === 'signedOut' ? { answer: 'https://claude.ai/oauth/authorize?made=up' } : { sorry: 'notNow' };
      if (what === 'code') { if (o.code === rust.code) rust.claude = 'ready'; return { answer: o.code === rust.code }; }
      const t = claude.turns[o.turn];
      if (what === 'stop') { t.stopped = true; return { answer: null }; }
      if (what === 'answer') { t.waiting[o.id](o.outcome); return { answer: null }; }
      for (let i = 0; i < 40 && !t.calls.length && !t.end && !t.stopped; i++) await new Promise(ok => setTimeout(ok, 25));
      return { answer: t.stopped ? { calls: [], end: { sorry: 'notNow' } } : { calls: t.calls.splice(0), end: t.end } };
    }
    /* downloads: each asking brings the next song on the way, unless `rust.slowDownloads`. A word in `rust.stored` by title is why one fails */
    if (/download/.test(name)) {
      const same = (a, b) => ['artist', 'title', 'album'].every(k => a[k] === b[k]);
      if (name === 'download') for (const { sought } of input.songs) { const s = stored.find(s => same(s, sought)); if (s) s.state = s.state === 'here' ? 'here' : 'waiting'; else stored.push({ ...sought, state: 'waiting', part: 0, sorry: null }); }
      if (name === 'remove_downloads') stored.splice(0, stored.length, ...stored.filter(s => !input.songs.some(o => same(s, o))));
      const next = stored.find(s => s.state === 'waiting' || s.state === 'coming'), sorry = next && (rust.stored || {})[next.title];
      if (name === 'downloads' && next && !rust.slowDownloads) Object.assign(next, sorry ? { state: 'failed', sorry } : { state: 'here', part: 1 }); else if (next && rust.slowDownloads) Object.assign(next, { state: 'coming', part: 0.25 });
      return { answer: { songs: structuredClone(stored), bytes: stored.filter(s => s.state === 'here').length * 3870112 } };
    }
    const here = t => stored.some(s => s.state === 'here' && (s.title === t.title)); if (rust.offline && !(name === 'matching' && here(input.sought)) && !(name === 'find' && here(input.track))) return { sorry: 'offline' };
    if (rust.wait) await new Promise(ok => setTimeout(ok, rust.wait));
    if (name === 'songs') {
      const who = input.who.name, own = rust.songs[who]; if (typeof own === 'string') return { sorry: own };
      return { answer: own || { ...examples.songs, songs: ['One', 'Two', 'Three'].map((t, i) => ({ ...examples.songs.songs[0], videoId: `${who}-${i + 1}`, title: `${t} by ${who}`, artist: who, album: `Album of ${who}` })) } };
    }
    /* the picture on an artist's channel: `rust.face` by name */
    if (name === 'face') { const own = (rust.face || {})[input.who.name]; return own && own.sorry ? own : { answer: own || null }; }
    /* the same for the many in the galaxy. `rust.first`: what everyone gets the first time, for the time being */
    if (name === 'portraits') {
      const all = [...input.who, ...input.ahead].map(who => ({ who: who.name, own: (rust.face || {})[who.name] }));
      if (all.some(o => o.own && o.own.sorry)) return { answer: { faces: all.map(() => null), rest: true } };
      return { answer: { faces: all.map(({ who, own }) => { const again = met.has(who); met.add(who); return rust.first && !again ? { name: rust.first, sure: false } : { name: own || null, sure: true }; }), rest: false } };
    }
    /* covers and albums go by the album's title, recordings by the song's */
    if (name === 'albums') return { answer: input.wanted.map(o => (rust.cover[o.title] ? `cover-${rust.cover[o.title]}` : null)) };
    if (name === 'album') { const own = rust.album[input.wanted.title]; return typeof own === 'string' ? { sorry: own } : { answer: own || examples.album }; }
    if (name === 'matching' || name === 'correct') {
      const { title, artist, album, seconds } = input.sought, own = name === 'correct' ? undefined : rust.matching[title]; if (typeof own === 'string') return { sorry: own };
      if (name === 'correct' && rust.correct) return { sorry: rust.correct };
      return { answer: { track: { videoId: `${name}-${title}`, title, artist, album, seconds }, sure: true, ...own } };
    }
    const own = rust.find[input.track.videoId]; if (typeof own === 'string') return { sorry: own };
    return { answer: { ...examples.find, address: `${at}/sound/${input.track.videoId}`, videoId: input.track.videoId, seconds: rust.seconds, ...own } };
  };
  await context.exposeFunction('rustSide', rustSide);
  await context.addInitScript(({ web, ...o }) => {
    window.START = o;
    if (!web) window.__TAURI__ = { core: { invoke: async (name, input) => { const { answer, sorry } = await window.rustSide(name, input); if (sorry) throw sorry; return structuredClone(answer); } } };
  }, { web, ...examples.start, ...start, kept: { ...examples.start.kept, ...start.kept } });
  const page = await context.newPage(), errors = [];
  page.setDefaultTimeout(15000); page.on('pageerror', e => errors.push(e.stack || String(e)));
  page.on('request', q => { if (!q.url().startsWith(at) && !/^(data|blob):/.test(q.url())) outside.push(q.url()); });
  await page.goto(at + '/');
  const callTool = (name, input = {}) => new Promise(ok => { const id = ++agents.last; agents.waiting[id] = ok; agents.calls.push({ id, name, input }); });
  return { agents, callTool, page, errors, asked, sounds, state, rust, outside, close: async () => { await browser.close(); server.closeAllConnections(); await new Promise(done => server.close(done)); } };
};
