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
