# Playback engine

Gives a player the audio of a song on YouTube Music. It stands apart from Music Galaxy's own code, so another player, such as Timbre, could use it too.

YouTube can be asked for a song by several **routes**, each pretending to be a different app. YouTube closes them without notice, so the engine tries them in turn until one gives audio that really comes, from the start of the song to the end.

| Route | From | State on 26 December 2026 |
| --- | --- | --- |
| `vision-pro` | Timbre | gives addresses. Timbre's first choice |
| `rustypipe` | RustyPipe | gives addresses. Its iPhone route, the only one of its six that works |
| `vision-pro-new` | Timbre | gives addresses |
| `android-vr` | Timbre | gives addresses. Timbre's notes say the audio stops after a megabyte, which the engine's check would catch |
| `web-music` | Timbre, with a newer solver | gives addresses, after unscrambling them. The first song takes 6 to 10 seconds, later ones about 1. It may need a token that only a browser can make |

Whether the audio behind those addresses plays has **not been tested yet**: the cloud computer this was built on may not fetch it.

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

- `read` switches routes by itself when the audio breaks off, and carries on at the same byte.
- A player that fetches `stream.url` itself calls `engine.reject(&stream)` when that fails, and then `stream` again.
- For searching, take RustyPipe from `engine.rustypipe()`. Used on its own, version 0.11.4 crashes when there is no connection.
- An address holds the listener's IP address. Keep it out of logs.

## The song test

Compares plain RustyPipe, Timbre's engine and this one on the 100 songs in `songs.txt`, and times how long each takes until there is audio:

```
cargo run --release --bin song-test -- songs.txt
```

Add `--timbre FOLDER` for Timbre's engine (its source folder, after `bash scripts/setup-engine.sh` there), `--each-route` for every route by itself, `--whole` to download every song completely, and `--save results.tsv` for every single result.

Result from the cloud, 26 December 2026, 100 songs, **addresses only**:

| Engine | Found | Typical time | One in ten took longer than |
| --- | --- | --- | --- |
| Plain RustyPipe | 88 | 0.11 s | 0.20 s |
| Timbre's engine | 78 | 0.09 s | 0.46 s |
| Combined | 100 | 0.08 s | 0.15 s |

An earlier run on 99 of these songs gave 77, 83 and 99.

The cloud computer shares its internet addresses with others, and YouTube refused some of those for one app but not for another. That is why the first two lost songs, mostly several in a row. A home connection should see much less of it, so all three may score higher there. Timbre's engine ran without the token helper that the Timbre app adds.

## Work on it

`cargo test` needs no internet. When all routes fail, run the song test with `--each-route --save results.tsv` to see what YouTube answers to each.

The solver in `js/` is [yt-dlp's](https://github.com/yt-dlp/ejs), version 0.9.0, unchanged (package `yt-dlp-ejs`). It is free to use (Unlicense, with parts under ISC and MIT). Timbre's own copy is older and can't read YouTube's current player script. When `web-music` says "the solver failed", look for a newer version there.

RustyPipe and the engine in Timbre are both GPL-3.0, so this is too. That matters only if it is shared: then the source has to be shared with it.
