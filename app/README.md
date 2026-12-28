# The app

Music Galaxy, as a page in your browser or in a window of its own, for Windows and Linux. What it should do is in [`docs/app.md`](../docs/app.md), and what is being built now in [`docs/feature-1.md`](../docs/feature-1.md).

| Folder | What it is |
| --- | --- |
| `ui/` | The screens: the mock-up's own, without its demo parts. They never go to the internet themselves |
| `core/` | Finds songs, passes their sound to the window, asks your own server first, and keeps what is yours. Has no window, so its tests run anywhere |
| `window/` | The window around the two, made with Tauri |
| `web/` | Gives out the same screens as a page, for a browser on the same computer |
| `contract/` | An example of every question and answer between the screens and the core. The tests of both sides read them |
| `CREDITS.md` | Who made the pictures, the map's data and the font |

The map comes from `mockup/map`. Building copies it next to the program.

## Start it as a web page

Needs Docker 28 or newer, on Linux or in WSL. [The first page](../README.md#start-it) has every step from the start. In the repository's main folder:

```
docker compose up -d --build --wait
```

`cd app/web` first and the same command does the same.

Then open http://localhost:7412 in a browser on that computer. Nobody else can reach it: Docker opens the port to that computer only, and the program refuses every other address and every other page. It starts again by itself with Docker. It has the newest engine built in, so it doesn't use an engine server on the same computer, which a container can't reach. `docker compose down` stops it and keeps what is yours; the same command as above updates it.

http://localhost:7412/?speed-test flies through the galaxy after five seconds and says how many frames a second it drew.

## Talk to it

The microphone shows once a speech model answers. It is a program of its own that you start yourself. The app was tried with the server of [whisper.cpp](https://github.com/ggml-org/whisper.cpp):

```
whisper-server -m models/ggml-base.bin -l auto --host 127.0.0.1 --port 8080
```

Then fill in `http://localhost:8080` in the settings under "Talking to the app". Without `-l auto` it only knows English. When the app runs in Docker, the address is `http://host.docker.internal:8080`, and the model has to listen on Docker's own address too: `--host 172.17.0.1`, or whatever `ip -4 addr show docker0` says. Don't use `--host 0.0.0.0`, which lets everybody in your network use it.

Other programs work too if they take the same form and answer with `{"text": "…"}`, as OpenAI's `/v1/audio/transcriptions` does. Then fill in the whole address. A key can't be filled in, so services that need one don't work.

## Ask Claude

What the app doesn't understand by itself can go to Claude Code, which runs in the background with your own Claude plan. Switch it on in the settings under "Claude", which say what is missing.

With Docker, start its container once. Then press "Sign in" in the settings, or use the second command. Both give a link, and ask for the code you get there:

```
echo COMPOSE_PROFILES=claude >> .env
docker compose up -d --build --wait
docker compose exec claude claude auth login
```

Type these in the repository's main folder. The first line makes every later command there include Claude. Anywhere else, or without that line, add `--profile claude` after `docker compose` each time, also to update, stop and start: otherwise Claude loses its connection to the app.

It can't see your files. In the window, Claude Code has to be on the computer and signed in, in the settings or with `claude auth login`.

## Start it in a window

Needs Rust. On Linux also the packages `libwebkit2gtk-4.1-dev` and `libayatana-appindicator3-dev`.

```
cd app/window
cargo run --release
```

`cargo run --release -- --speed-test` flies through the galaxy after five seconds and says how many frames a second it drew.

## Test it

```
cargo test --manifest-path app/core/Cargo.toml
cargo test --manifest-path app/web/Cargo.toml
node --test tests/app-screens.test.js tests/browser/app.test.js
```

`core/examples/artists.rs` looks up real artists on YouTube Music and says which songs it is certain of. On 28 December 2026 it was certain for 50 of 50 well-known artists and 40 of 50 lesser-known ones, found nobody for 5, and wasn't sure about 5.

## Where things are kept

`yours.json` holds your artists, the queue, the switches, and your server with its key, `corrections.json` the songs you corrected, and `heard.json` what you listened to. `copies/` has each of these as it was on the last 7 days it changed ([`feature-4.md`](../docs/feature-4.md) says how to go back). To start afresh, delete the whole folder while the app is closed. The other files hold what was looked up before, and can be deleted any time it is closed. They are in `~/.local/share/app.music-galaxy` on Linux and `%APPDATA%\app.music-galaxy` on Windows, and only your own account can read them. The web page keeps its own two in Docker's volume `music-galaxy_data`.
