# Feature 2: real songs, albums and covers

**State:** built on 28 December 2026. The user asked for the full version without a stop after each step, so the checks below are Claude's own and not yet agreed. The parts are in [`app.md`](app.md): G7, M1 to M3 and X7.

## What you get

Open an album and see its real songs, with their lengths. Press one and that recording plays, or play the whole album in order. Albums whose cover didn't come with the map get theirs from the Cover Art Archive. When the wrong recording plays, type "wrong song": the next best one plays, now and from then on.

## Checks

| No. | Check | How |
| --- | --- | --- |
| A1 | An album shows its real songs and lengths, from its first edition | tests, and eight real albums |
| A2 | A song from an album plays only if artist, title and length agree. Otherwise the header says that it may be another recording | tests |
| A3 | An album plays from its first song to its last | test |
| A4 | A corrected song stays corrected, also after a restart | test |
| A5 | MusicBrainz gets at most one question a second, and none for an artist who was only passed by. When it is busy it is asked again, four times at most | tests |
| A6 | A cover is fetched once and kept. Without one, the drawn cover stays | tests. **Open:** seeing a real one arrive, on the user's computer |
| A7 | When songs can't be looked up, the strip and the header say why, and a second try works | test |
| A8 | It looks like the mock-up | pictures of both side by side, wide and phone-sized |

Tried on 28 December 2026 with real albums: Radiohead, Spiritbox, Björk, Bad Omens, Weezer, Miles Davis, Radwimps and Fela Kuti. All eight opened. Of the first songs on each, 25 of 30 were certain, and all 30 had a recording. The doubtful ones are Radwimps, whose titles YouTube gives in English, and one by Fela Kuti.

## Differences from the mock-up

- Real titles, counts and lengths stand where the mock-up has "Song 1" and "(sample)". When a length isn't known, it is left out.
- Pointing at an album that wasn't opened yet shows its kind of music, but not how many songs it has: they are only looked up when it is opened, so MusicBrainz isn't asked too much.

Chosen, because the mock-up doesn't show it: "Looking up the songs…" and the reason when it fails, in the grey of "Looking up their albums…"; and "wrong song" as something to type or to ask the agent. A button for it needs a place in the design.
