// Lets song-test ask @distube/ytdl-core for songs. Run it as: node with-ytdl-core.mjs FOLDER
// FOLDER is where `npm install @distube/ytdl-core` was done.
import { createInterface } from 'node:readline';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';

const home = join(resolve(process.argv[2]), 'node_modules', '@distube', 'ytdl-core');
const about = JSON.parse(readFileSync(join(home, 'package.json'), 'utf8'));
const { DEFAULT_CLIENTS, Ytdl } = await import(pathToFileURL(join(home, about.exports['.'].default)));
const players = new Map();
// It can't leave a route out for one song, so every choice of routes gets a player of its own
const playerWithout = routes => {
  const clients = DEFAULT_CLIENTS.filter(client => !routes.includes(client));
  if (!players.has(clients.join())) players.set(clients.join(), new Ytdl({ clients }));
  return players.get(clients.join());
};
const say = answer => process.stdout.write(JSON.stringify(answer) + '\n');

say({ ready: true });
for await (const line of createInterface({ input: process.stdin })) {
  const { id, videoId, without } = JSON.parse(line);
  try {
    const found = await playerWithout(without).getInfo(videoId);
    const audio = found.formats.filter(format => format.hasAudio && !format.hasVideo && format.url && format.contentLength);
    // The same choice as the other engines make: Opus first, then the most data per second
    const best = audio.sort((a, b) => (b.codecs === 'opus') - (a.codecs === 'opus') || b.bitrate - a.bitrate)[0];
    if (!best) throw new Error('no audio with an address');
    const wait = (found.playableAt ? new Date(found.playableAt) - Date.now() : 0);
    if (wait > 0) await new Promise(done => setTimeout(done, wait));
    say({ id, url: best.url, size: best.contentLength, how: found.client });
  } catch (error) {
    say({ id, error: `${error.code ?? ''} ${error.message}`.trim().slice(0, 200) });
  }
}
process.exit();
