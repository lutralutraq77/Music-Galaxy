# Playback engine

Gives a player the audio of a song on YouTube Music. It stands apart from Music Galaxy's own code, so another player, such as Timbre, could use it too.

YouTube can be asked for a song by several **routes**, each pretending to be a different app. YouTube closes them without notice, so the engine tries them in turn until one gives audio that really comes, from the start of the song to the end.

| Route | From | State on 26 December 2026 |
| --- | --- | --- |
| `vision-pro` | Timbre | plays. Timbre's first choice. Some starts get only "status 400" |
| `vision-pro-new` | Timbre | plays. Some starts get their audio refused (403) at first |
| `youtube-create` | yt-dlp's `ios_producer` | plays. AAC only, 131 kbit/s, so it can start a song but not take over an Opus one halfway |
| `samsung-tv` | yt-dlp's `tv_samsung` | plays, after 5 to 6.5 seconds. YouTube holds the audio back for as long as an advert would run, and the engine waits for that. The first song takes 8 to 10 seconds more, to read the player script |
| `rustypipe` | RustyPipe | gives addresses, but the audio is nearly always refused (status 403). Its iPhone route, the only one of its six that gives addresses |
| `android-vr` | Timbre | gives addresses, but the audio is refused (403) |
| `web-music` | Timbre, with a newer solver | gives addresses after unscrambling them, but the audio is refused (403). The first song takes 6 to 10 seconds, later ones about 1. It may need a token that only a browser can make |

So four routes play. The two Vision Pro ones are alike and may close together; the other two pose as different apps.

## Use

```rust
let engine = Engine::new(Options::default())?;
engine.prepare().await; // optional: the first song starts sooner
let mut stream = engine.stream("dQw4w9WgXcQ").await?;
let mut position = 0;
while position < stream.size {
    let piece = engine.read(&mut stream, position).await?;
    position += piece.len() as u64;
}
```

- `engine.expect(&song, &[])` finds a song before its turn, with the first piece of its audio. Call it for the next song while one plays: `stream_song` and `read` then have it at once. If the turn comes sooner, `stream_song` waits for that search. The engine keeps up to five such songs, and tries an address again that is older than ten minutes.
- `engine.read_part(&mut stream, from..to)` reads any part of a song and hands it over as it arrives: call `next()` on it until `None`. The first bytes come sooner than with `read`, which waits for a whole piece of 512 KB, and nothing outside the part is fetched. A listener may pause in between.
- `read` switches routes by itself when the audio breaks off, and carries on at the same byte.
- `read` gives `Error::OtherVersion` when the audio breaks off and only another version of the song still plays, for example AAC instead of Opus. It holds a stream that works: start that one at the same second.
- A live stream has no size (`stream.is_live()`). Fetch it with `read_live`, which gives one small MP4 file with AAC of about 5 seconds at a time, waits for the next, and ends with `None` when the broadcast is over.
- When a quick route takes longer than 0.6 seconds, the next one starts too, and the first that works is used. When all of them stay silent, the first starts once more over new connections.
- One song gets at most 30 seconds, all routes together (`Options::total_patience`). Without any answer from the three quick routes it stops after them: at most about 12 seconds when YouTube hangs, and about a second when the connection is refused.
- YouTube doesn't offer every song in every country. `engine.stream_song(&song, &[])` also gets the title, artist and length, and then plays another upload when YouTube refuses the one asked for. It says which: the one that YouTube Music itself says the song has moved to (`Moved`), the artist's own with the same length (`Official`), the artist's video (`OfficialVideo`), a listener's upload with the same length (`Listener`), or else another version by the artist (`OtherVersion`): a shorter or longer one, then a concert, and a remix only if there is nothing else. It goes by names and length and hasn't listened, so show the listener what is playing. It asks where the song has moved to and searches by name at the same time. The search takes about a third of a second extra. It searches in two or three ways at once, and waits for the slower ones, for at most a second, only when the first has no upload of the artist's own with the same length. Keep `stream.video_id` and ask for that one next time, or ask for a song a little before its turn.
- When an answer takes more than 0.2 seconds, the engine asks once more and takes the first that comes. A lost packet while connecting would otherwise cost a second. When YouTube blocks a question, it goes on with a new visitor name over new connections.
- A player that fetches `stream.url` itself calls `engine.reject(&stream)` when that fails, and then `stream` again.
- For searching, take RustyPipe from `engine.rustypipe()`. Used on its own, version 0.11.4 crashes when there is no connection.
- An address holds the listener's IP address. Keep it out of logs.

## As a program

For a player that isn't written in Rust, such as Timbre, there is a program that reads questions and gives answers as lines of JSON:

```
cargo run --release --bin engine-service
```

It starts with `{"type":"ready","engine":"playback-engine",...}` and stops when its input closes. The words are those between Timbre and its present engine, so Timbre could switch with few changes: it has to accept that name in the first line, and it can leave out the tokens.

| Question | Meaning |
| --- | --- |
| `{"type":"prepare","id":"1"}` | get ready, so the first song starts sooner |
| `{"type":"extract","id":"2","videoId":"dQw4w9WgXcQ"}` | find the audio of a song or live stream |
| `... ,"excludedClients":["vision-pro"]` | without these routes, by the `profile` of earlier answers |
| `... ,"playing":{"itag":251,"contentLength":3433514}` | the audio broke off while playing this file |
| `... ,"song":{"title":"Go","artist":"The Chemical Brothers","durationMs":261000}` | if YouTube refuses this one, another upload will do |
| `{"type":"expect","id":"3","videoId":"...","song":{...}}` | the next song: find it before its turn. The answer is only `true`. `extract` with the same `videoId` and `song` then has the address at once; the audio itself isn't fetched yet |
| `{"type":"cancel","id":"2"}` | not needed any more. There is no answer |

An answer is `{"type":"result","id":"2","value":{...}}` or has an `error` instead, which ends in `(AGE_RESTRICTED)`, `(UNAVAILABLE)`, `(NETWORK)` or `(NO_PLAYABLE_STREAM)`.

- The value has `url`, `headers` to send along, `expires` in milliseconds, `contentLength`, `itag`, `mimeType`, `profile` (the route), `live`, `durationMs` and `loudnessDb`. Fetch a song in pieces of at most `rangeChunkSizeBytes`.
- For a live stream `live` is true and `contentLength` null. Its segments are at `url` with `&sq=` and a number, as Timbre already fetches them.
- After a question with `playing`, `sameFile` says whether to go on at the same byte (true) or to start the new address at the same second (false).
- After a question with `song`, `videoId` is the upload that plays. If that is another one, `substitute` has its `title`, `artist` and `same`: `moved`, `official`, `official-video`, `listener` or `other-version`.
- Questions for the same song at the same time share one search, which stops when the last of them is cancelled.

## Testing a program that uses it

With the feature `made-up-youtube`, `Engine::with_youtube(options, "http://127.0.0.1:8000")` asks a made-up YouTube on the same computer. Put the feature under `[dev-dependencies]` only. `src/reading_tests.rs` has a small made-up YouTube to start from. RustyPipe's route and the search for other uploads don't work there.

## The song test

Compares plain RustyPipe, Timbre's engine and this one on the 100 songs in `songs.txt`, and times how long each takes until there is audio:

```
cargo run --release --bin song-test -- songs.txt
```

`songs-known.txt` is a second list, with 100 well-known songs. `songs-known-2.txt` and `songs-2.txt` hold 200 more, by other artists, and `songs-known-3.txt` and `songs-3.txt` another 200. Live streams work too, in a list of your own: their ids don't last. Of those it reads the first three segments.

Add `--timbre FOLDER` for Timbre's engine (its source folder, after `bash scripts/setup-engine.sh` there), `--tokens ELECTRON` with an Electron 44 program to give Timbre's engine the tokens the Timbre app makes for it (through `timbre-tokens.cjs`), `--engine` for others (see [`compare/`](compare/README.md)), `--ahead` for this engine when it is told each song before its turn, `--each-route` for every route by itself, `--no-rustypipe` to compare only with Timbre, `--exact` to allow no other uploads, `--without ROUTE` to see what is left when YouTube closes one, `--whole` to download every song completely, and `--save results.tsv` for every single result.

Result on a home connection, 26 December 2026, **with the start and end of the audio fetched**, and Timbre's engine given its tokens:

| Songs | Engine | Played, of 100 | Typical time | One in ten took at least |
| --- | --- | --- | --- | --- |
| `songs.txt` | Plain RustyPipe | 2 | too few to say | too few to say |
| | Timbre's engine | 83 | 0.16 s | 0.31 s |
| | Combined | 93 | 0.12 s | 0.18 s |
| `songs-known.txt` | Plain RustyPipe | 0 | | |
| | Timbre's engine | 81 | 0.17 s | 0.43 s |
| | Combined | 90 | 0.12 s | 0.35 s |

- No engine could play the other 7 and 10 songs. YouTube called them unavailable, perhaps because of the country, and wanted a sign-in for one.
- **Bad starts.** Now and then YouTube refuses everything that one start of an engine asks for. Timbre's other misses are one such group of ten songs in each run, a different one each time, tokens or not. This engine takes a new visitor name instead, and lost no song to it. By itself, `vision-pro-new` then recovered after one or two songs.
- All but one of these songs came by `vision-pro`, the other by `vision-pro-new`. `rustypipe`, `android-vr` and `web-music`, each by itself, played none of the well-known songs.
- 15 whole songs were downloaded, all complete.
- Two earlier runs on `songs.txt`, without tokens, gave 2, 83 and 93, and 2, 84 and 93.
- **Without the Vision Pro routes**, as if YouTube had closed them, the engine still played every available song: 93 of `songs.txt` (typically 0.58 s, slowest 1.2 s) and 90 of `songs-known.txt` (0.30 s, 1.0 s), all by `youtube-create`. With only `samsung-tv` left that works, it played 29 of the 29 available among 30 songs (typically 5.5 s, slowest 15.2 s).
- When both Vision Pro routes failed at once, a song took 11 seconds. Since then the quick routes get their second chance before the others are tried. In the next 200 songs the slowest took 0.41 s.

Result on a second computer (Windows, on Wi-Fi and a VPN), 27 December 2026, with other uploads allowed. The times count until the first bytes from either end; the other end was checked afterwards.

| Songs | Played | Typical time | One in ten took at least | Slowest | Over 0.3 s |
| --- | --- | --- | --- | --- | --- |
| Both lists | 200 of 200 | 0.20 s | 0.58 s | 1.36 s | 33 |
| Of those, the upload in the list | 183 | 0.20 s | 0.29 s | 0.82 s | 16 |
| Of those, another upload | 17 | 0.67 s | 1.20 s | 1.36 s | 17 |

- The three runs before it, on slightly earlier versions, also played all 200, with 28, 27 and 22 songs over 0.3 s; the one before those played 199.
- **Other uploads.** YouTube refuses 17 of these songs there. For 15 it played the artist's own upload of the same length, for Ulcerate's "Failure" a listener's, and for John Tejada's "In a Free Lane" a version that is 26 seconds longer. That goes by names and length; nobody has listened. All of them downloaded completely.
- Asked for again, such a song took 0.09 to 0.21 s, because the engine remembers the other upload until it stops.
- The John Tejada song is the least certain: 29 of 30 extra tries. The one failure found no other upload. From the cloud the same search found it 80 times out of 80, so the cause isn't known.
- **Where the time goes:** in new connections. There, one to an audio server took about 0.1 s, of which every message there and back took 0.02 s, mostly the VPN's. The first computer was on another network, so their times can't be compared.
- **Live streams**, three segments of each of five: all five played, in 0.19 to 0.37 s. On an earlier version, by itself, `vision-pro`, `vision-pro-new`, `android-vr` and `samsung-tv` each played all five, `web-music` one, `youtube-create` and `rustypipe` none.
- **The program** answered a song, the same song twice at once, a live stream, both kinds of `playing` question and one with `song` as described above, and stayed silent after a cancel. It hasn't been tried with the Timbre app.

**Against Timbre's engine** on that same computer, 28 December 2026: both lists twice, taking turns, both timed until the first bytes from either end. Timbre's engine ran without the tokens that the Timbre app makes for it; on the first computer they made no difference.

| Engine | Played | Typical time | One in ten took at least | Slowest | Over 0.3 s |
| --- | --- | --- | --- | --- | --- |
| Timbre's | 339 of 400 | 0.17 s | 0.26 s | 0.47 s | 16 |
| This one | 400 of 400 | 0.19 s | 0.43 s | 0.84 s | 57 |
| The 339 that both played: Timbre's | 339 | 0.17 s | 0.26 s | 0.47 s | 16 |
| The 339 that both played: this one | 339 | 0.19 s | 0.24 s | 0.53 s | 21 |

- Of the 61 plays that Timbre's engine missed, 34 were the 17 songs that YouTube refuses there. The other 27 were bad starts: 3 of its 40 starts played nothing.
- Memory after ten songs: about 300 MB for Timbre's engine, without its token helper, and 16 MB for `engine-service`. Ready after about 6 seconds and 0.2 to 0.4 seconds.

The same comparison with 200 other songs, `songs-known-2.txt` and `songs-2.txt`, also twice:

| Engine | Played | Typical time | One in ten took at least | Slowest | Over 0.3 s |
| --- | --- | --- | --- | --- | --- |
| Timbre's | 317 of 400 | 0.17 s | 0.31 s | 1.26 s | 32 |
| This one | 400 of 400 | 0.19 s | 0.54 s | 1.03 s | 67 |
| The 317 that both played: Timbre's | 317 | 0.17 s | 0.31 s | 1.26 s | 32 |
| The 317 that both played: this one | 317 | 0.18 s | 0.30 s | 0.94 s | 29 |

- Of the 83 plays that Timbre's engine missed, 36 were 18 songs that YouTube refuses there, and 47 came from 6 bad starts out of 40.
- 3 of this engine's 36 replacements were clearly another recording: a remix twice, and once a listener's upload with a changed pitch. Since then a remix goes last, a changed pitch no longer counts as the same recording, and the engine searches in several ways at once.
- With those changes it played all 200 once more: typically 0.20 s, one in ten at least 0.40 s, slowest 0.81 s, 24 over 0.3 s. The 18 replacements typically took 0.66 s. Over four rounds of those 18 songs, all 72 replacements had the right name and a length within 4 s: 68 were the artist's own upload, 4 a listener's.

**Against other engines** on that same computer, 28 December 2026: `songs-known-2.txt` and `songs-2.txt` once, taking turns.

| Engine | Played, of 200 | Typical time | One in ten took at least | Slowest | Memory after ten songs |
| --- | --- | --- | --- | --- | --- |
| This one | 200 | 0.17 s | 0.31 s | 0.74 s | 17 MB |
| InnerTubeX, version of 28 December | 200 | 0.17 s | 0.30 s | 3.78 s | 152 MB |
| Timbre's (InnerTubeX 0.6.0) | 182 | 0.11 s | 0.21 s | 0.67 s | 302 MB |
| yt-dlp 2026.12.12 | 182 | 6.7 s | 7.8 s | 8.5 s | 67 MB |
| yt-dlp, only its quickest route | 100 | 0.88 s | 1.1 s | 1.5 s | 63 MB |
| ytdl-core 5.2.3 | 151 | 0.72 s | 6.2 s | 7.4 s | 76 MB |

- In this run an engine profited from the connection that was opened for the one before it, all but this one. Counting only the songs for which an engine went first, about 30 each, Timbre's took 0.186 s, this one 0.189 s and InnerTubeX 0.245 s. Since then each has its own connections.
- YouTube refuses 18 of these songs there. InnerTubeX played them in 1.5 to 3.8 s and this engine in 0.50 to 0.74 s; the others don't look for them elsewhere.
- ytdl-core ran without the part that solves YouTube's bot check, so with three of its six routes. Timbre's ran without the tokens that its app makes.

The 200 songs of `songs-known-3.txt` and `songs-3.txt`, by other artists again, with the engine's changes of 28 December and each engine on its own connections:

| Engine | Played, of 200 | Typical time | One in ten took at least | Slowest | Over 0.3 s |
| --- | --- | --- | --- | --- | --- |
| This one | 198 | 0.18 s | 0.41 s | 3.6 s | 46 |
| InnerTubeX | 199 | 0.23 s | 0.55 s | 10.6 s | 69 |
| Timbre's | 181 | 0.19 s | 0.37 s | 3.5 s | 40 |
| The 179 that all three played: this one | 179 | 0.18 s | 0.35 s | 3.6 s | 32 |
| The 179 that all three played: InnerTubeX | 179 | 0.23 s | 0.45 s | 5.0 s | 53 |
| The 179 that all three played: Timbre's | 179 | 0.18 s | 0.37 s | 3.5 s | 38 |

- An hour earlier, a slightly older version played all 200 of these, InnerTubeX 199, Timbre's 152 and ytdl-core 161.
- **The 2 misses** came while the connection was very slow for about eight songs, for every engine. This one gave up after 6.2 s; the others needed 2 to 5 s for those two. Afterwards the eight songs played 24 times out of 24. Since then the quick routes get ten seconds instead of five, and the first starts once more while all stay silent.
- **The finished version** then played all 600 songs of the six lists: typically 0.18 s, one in ten at least 0.23 s, slowest 0.68 s, 38 over 0.3 s, of which 35 were refused songs. The connection was good, so the fix for slow ones has only been tried in the engine's own tests.
- **Where a song has moved to**, an idea from InnerTubeX: 46 of the 600 songs are refused there. Three times without and three times with this question, all 138 plays worked each time. Typically 0.53 s without and 0.29 s with it. YouTube Music knew a new place for 42 of the 46, nearly all within a second of the same length, and for three of them that is a better match than the search by name found.
- **Told ahead**, a song starts at once: `engine-service` answered in under a millisecond after 0.18 s of getting ready, or 0.36 s for a refused song. Asked for straight after it was announced, they took 0.17 and 0.30 s.
- **Tried and left out**, because they saved no time there: asking for a shorter answer (68 and 71 ms against 68 and 73), using an open connection to another audio server (another place refused 98 of 102 times; the same place was no quicker), and the spare server that every address names (4 ms).

Result from the cloud, 26 December 2026, **addresses only**:

| Engine | Found | Typical time | One in ten took longer than |
| --- | --- | --- | --- |
| Plain RustyPipe | 88 | 0.11 s | 0.20 s |
| Timbre's engine | 78 | 0.09 s | 0.46 s |
| Combined | 100 | 0.08 s | 0.15 s |

An earlier run on 99 of these songs gave 77, 83 and 99.

The cloud computer shares its internet addresses with others, and YouTube refused some of those for one app but not for another. That is why the first two lost songs, mostly several in a row. An address says little by itself: compare plain RustyPipe in both tables. In the cloud, Timbre's engine ran without the token helper that the Timbre app adds.

## Listen for yourself

`cargo run --release --example listen` opens a small player page at http://127.0.0.1:8750, for this computer only. Search for any song there, or play some that YouTube refuses in some countries, to hear whether the engine found the right recording.

## Work on it

`cargo test` needs no internet. When all routes fail, run the song test with `--each-route --save results.tsv` to see what YouTube answers to each.

The solver in `js/` is [yt-dlp's](https://github.com/yt-dlp/ejs), version 0.9.0, unchanged (package `yt-dlp-ejs`). It is free to use (Unlicense, with parts under ISC and MIT). Timbre's own copy is older and can't read YouTube's current player script. When `web-music` says "the solver failed", look for a newer version there.

RustyPipe and the engine in Timbre are both GPL-3.0, so this is too. That matters only if it is shared: then the source has to be shared with it.
