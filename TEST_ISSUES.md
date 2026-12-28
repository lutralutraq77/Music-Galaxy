# Tests that may be wrong

## One blocked route is enough not to call a song gone

- **Test:** `says_what_is_wrong_when_nothing_works` in `engine/src/engine.rs`, the part under "One blocked route is enough not to call the song gone".
- **What happened:** in the song test of 27 December 2026, song 97 of `songs-known.txt` was unavailable. Six routes said so, and `rustypipe` was refused with "not a bot". The engine then reported that no route works right now, instead of that YouTube no longer offers the song.
- **Why the test may be wrong:** it asks for exactly that. `rustypipe` is nearly always refused at home, so its refusal says little about the song.
- **Expected instead:** when `vision-pro`, `vision-pro-new` and `youtube-create` all say that the song is unavailable, that is enough, whatever the slower routes answer. A refusal by one of those three would still count.
- **State:** nothing changed. Waiting for the user's decision.

## The app's first save isn't always the artists

- **Test:** `in a browser the server of the page finds, plays and keeps, and the music goes on after that server was gone` in `tests/browser/app.test.js`, the line with "the change should be kept".
- **What happened:** on 28 December 2026 it failed in 2 of 7 runs, with "Cannot read properties of null (reading 'length')". The other runs passed.
- **Why the test may be wrong:** it waits for the first thing that is kept, and expects the list of artists in it. Since step 4 the app also keeps the queue. That is sometimes kept a moment earlier, and then there is no list of artists yet.
- **Expected instead:** it goes on waiting until the list of artists is there (`k && k.artists && k.artists.length === 11`). It still asks for the same 11 artists.
- **State:** repaired on 28 December 2026 as described here, after the user's yes.
