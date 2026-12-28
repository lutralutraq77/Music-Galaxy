# Feature 1: the galaxy with one real song

**State:** being built since 28 December 2026. The user agreed to the checks below the same day. The parts and rules are in [`app.md`](app.md); this page adds only what building needs.

## What you get

A window with the mock-up's own galaxy, on Windows and Linux. Tap any artist, press Play, and their best-known song really plays: with its time, seeking, pause, and a wave that follows the sound. When it ends, the next artist's song starts.

## Checks

| No. | Check | How |
| --- | --- | --- |
| F1 | Every screen of this feature looks like the mock-up, pixel by pixel, light and dark, wide and phone-sized. Differences are listed | pictures of both, laid over each other |
| F2 | Play works for at least 90 of 100 artists, 50 well known and 50 lesser known, and none plays a song by somebody else | on the user's computer, with real sound |
| F3 | Play, pause, seeking and the time follow the real song. The wave moves with the sound, and is a plain circle when nothing sounds | tests in a browser, and in the app's own window |
| F4 | When a song ends the next one starts, in under half a second, as it was found ahead. Pressing quickly on several artists plays only the last one | tests |
| F5 | A song that can't be played, isn't certain, or comes from another upload is never passed off as the right one: X2, X3, X5 and X6 | tests with made-up answers |
| F6 | Without internet the galaxy, search and your artists work. The app says it once and goes on by itself when the connection is back: X4 | tests, and once by hand |
| F7 | With the server filled in, songs come from there. Switched off before a song or during one, the music goes on. With a wrong key the header says so: A1, A2, X12 | tests, and once by hand |
| F8 | After a restart your artists, dark or light and the server are still there. A damaged file doesn't keep the app from starting | tests |
| F9 | Other programs' web pages can't get at the sound or the app, and no address or key shows up on the screen, in a file others can read, or in an error | tests |
| F10 | The screens load nothing from the internet themselves | a test, and the window's own rules |
| F11 | At least 60 frames a second in the galaxy | the speed test behind the start option `--speed-test`, by the user |

## How it is built

- `app/ui/`: the mock-up's screens. `mockup/map/` isn't copied into it, as it is 98 MB: the app brings that folder along and hands it to the window under an address of its own.
- `app/core/`: `songs.rs` finds an artist's best-known songs and judges them, `listen.rs` is the local address, `server.rs` asks the user's own server first, `store.rs` keeps what is yours.
- `app/contract/`: examples of every question and answer between the two, read by the tests of both sides.
- The local address uses the engine server's own code for parts of a song and for finding ahead. It listens on this computer only, under a path with 32 random characters, new at every start.
- Tried first, on 28 December 2026, in a window like the app's on Linux (WebKitGTK 2.52): sound starts without a click, seeking and measuring the sound work, for both kinds of audio file. The same still has to be seen on Windows.

## Differences from the mock-up

Compared on 28 December 2026 with the mock-up in the same browser, at 1280×760 and 390×660, light and dark: the galaxy, the player, the large player, the menu, Effects and the search. Every button, text, colour and size is the same, apart from:

- The demo parts are gone, as `app.md` says: Spec, Speed test, the count of artists, and Artists / Whole sky. So the galaxy starts 52 pixels higher on a computer, and the phone's menu is one line shorter.
- Your twelve artists stand up to about 60 pixels from where they stood, because their links now come from the map instead of the mock-up's guesses. The dots, names and colours of the galaxy are the same.
- Nothing plays at the start, so there is no wave yet, and the header says "Tap an artist to play something." The times are blank until a song's length is known.
- "Calmer" and the like go by the same values as before, but Up next can be in another order, also because of the links.
- Three things are there but say that they don't work yet: Clusters, the star, and the songs on an album. They come with features 2 and 8.

Chosen, because the mock-up doesn't show it: the app's icon (the wave around a playing artist), the smallest size of the window (360×560), and the words of the messages in `app.md` X1 to X13.
