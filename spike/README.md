# Risk tests

Throwaway code for step 1 of `docs/progress.md`. Nothing here goes into the app. Delete the folder once the risk test is settled.

## `galaxy`: is the galaxy smooth in a Rust window?

Opens the mock-up in a Rust window and then in Chromium or Chrome, runs the mock-up's own speed test in both, and prints frames a second and memory. It uses the web window Tauri is built on.

On Arch Linux:

```
sudo pacman -S --needed rust webkit2gtk-4.1 base-devel
cargo run --release --manifest-path spike/galaxy/Cargo.toml
```

Leave both windows in front, and compare the dots as well as the frames: a slow window draws fewer dots to keep up. If the browser isn't found, set `BROWSER_FOR_TEST` to its path. Numbers from a computer without a graphics chip mean nothing.

## `ids`: does a saved artist survive a map update?

`python3 spike/ids/try.py`, with numpy, scipy and orjson. It builds the map twice from made-up data. Not covered: artists MusicBrainz merges into one, whose old ID then points to another.

## `songs`: can Rust find the right song, and play it?

`cargo run --release --manifest-path spike/songs/Cargo.toml` looks up the songs of `songs.tsv` on YouTube Music with RustyPipe. Add `-- play` to also fetch the first part of the sound of 12 of them. `sure` means title, artist and length agree; `sure*` took a second search; `unsure` would be shown to the user, not played. The columns of `songs.tsv`: range (0 famous to 3 obscure), artist, song, album, seconds, MusicBrainz artist ID. `list.py` makes a new list. The result of 26 December 2026 is in `results-2026-12-26.tsv`; YouTube's answers differ a little from run to run.

## `likeness`: is there data on who is similar?

`python3 spike/likeness/try.py` asks ListenBrainz.

## `server-test`: does YouTube let the user's server play songs?

`sh spike/server-test/run.sh` plays 200 songs in Docker, check C0 of `docs/spec.md`. It passes when at least 195 play. It keeps no music and prints no audio addresses.
