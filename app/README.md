# The app

Music Galaxy's own window, for Windows and Linux. What it should do is in [`docs/app.md`](../docs/app.md), and what is being built now in [`docs/feature-1.md`](../docs/feature-1.md).

| Folder | What it is |
| --- | --- |
| `ui/` | The screens: the mock-up's own, without its demo parts. They never go to the internet themselves |
| `core/` | Finds songs, passes their sound to the window, asks your own server first, and keeps what is yours. Has no window, so its tests run anywhere |
| `window/` | The window around the two, made with Tauri |
| `contract/` | An example of every question and answer between the screens and the core. The tests of both sides read them |
| `CREDITS.md` | Who made the pictures, the map's data and the font |

The map comes from `mockup/map`. Building copies it next to the program.

## Start it

Needs Rust. On Linux also the packages `libwebkit2gtk-4.1-dev` and `libayatana-appindicator3-dev`.

```
cd app/window
cargo run --release
```

`cargo run --release -- --speed-test` flies through the galaxy after five seconds and says how many frames a second it drew.

## Test it

```
cargo test --manifest-path app/core/Cargo.toml
node --test tests/app-screens.test.js tests/browser/app.test.js
```

`core/examples/artists.rs` looks up real artists on YouTube Music and says which songs it is certain of. On 28 December 2026 it was certain for 50 of 50 well-known artists and 41 of 50 lesser-known ones, found nobody for 5, and wasn't sure about 4.

## Where things are kept

`yours.json` holds your artists, dark or light, and your server with its key. `songs.json` holds songs that were looked up before. Both can be deleted while the app is closed. They are in `~/.local/share/app.music-galaxy` on Linux and `%APPDATA%\app.music-galaxy` on Windows, and only your own account can read them.
