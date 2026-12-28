# Tests that may be wrong

## One blocked route is enough not to call a song gone

- **Test:** `says_what_is_wrong_when_nothing_works` in `engine/src/engine.rs`, the part under "One blocked route is enough not to call the song gone".
- **What happened:** in the song test of 27 December 2026, song 97 of `songs-known.txt` was unavailable. Six routes said so, and `rustypipe` was refused with "not a bot". The engine then reported that no route works right now, instead of that YouTube no longer offers the song.
- **Why the test may be wrong:** it asks for exactly that. `rustypipe` is nearly always refused at home, so its refusal says little about the song.
- **Expected instead:** when `vision-pro`, `vision-pro-new` and `youtube-create` all say that the song is unavailable, that is enough, whatever the slower routes answer. A refusal by one of those three would still count.
- **State:** nothing changed. Waiting for the user's decision.
