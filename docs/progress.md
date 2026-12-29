# Progress of the real app

Follows the user's nine-step **project build workflow** (the `project-build-workflow` skill). The full plan, with reasons: https://claude.ai/artifact/C2V1vc9y2okCziG4BxMHce

**Size: Full**, because the app has many features. Only the user will use it and it holds no sensitive data, so one Final check replaces steps 7 and 8. Choose again if that changes.

**Finished means:** every must-have in `docs/brief.md` works in the user's own daily use, and they approved the release.

## Steps

| Step | State |
| --- | --- |
| 1. Brief and risk test | open: brief approved, risk test under way |
| 2. Mock-up | open: the screens are there, the sample data isn't behind one set of functions yet |
| 3. Refine the front end | design approved, 28 December 2026. The states it doesn't show are listed in [`app.md`](app.md); each gets a picture before it is built |
| 4. Spec outline | the engine server's is approved ([`spec.md`](spec.md)). The app's ([`app.md`](app.md)) was approved on 28 December 2026 |
| 5. Check the spec against the front end | done with fresh eyes, 28 December 2026: 20 points, worked into `app.md` |
| 6. Build one feature at a time | open: 0 of 12 done |
| Final check | open |
| 9. Learn and plan the next round | open |

## Risk test

All four must pass before step 2. The code is in `spike/`, and is thrown away afterwards.

1. The galaxy runs well in a Rust app: open. The app itself ran at 144 frames a second on the user's PC; the throwaway test was removed with the mock-up
2. Rust can find and play the right song, at least 90 of 100: **not reached yet**. Finding: 73 of 99 for certain (43 of 50 by well-known artists, 30 of 49 by lesser-known ones), none of them wrong by title, artist and length, the other 26 all flagged. The list holds any song by an artist, not their best known; repeat it with songs from the user's own library. Playing: open, it has to be tried on the user's computer. Code and list in `spike/songs`
3. Data survives a map update: passed on made-up data with `spike/ids`. Saved artists were found again by permanent ID in 1,975 of 1,975 cases, by name in 1,771. IDs for all artists add 49 MB to the map
4. There is usable likeness data: passed on coverage with `spike/likeness`. ListenBrainz has neighbours for 9 of the 12 sample artists, and for 49 of 50 well-known and 29 of 49 lesser-known ones. Its terms still have to be read. It is an experimental service, so keep a copy of what the app needs

## Playback engine

Asked for by the user on 26 December 2026: after the song test, write the needed parts of Timbre's engine in Rust and combine them with RustyPipe. It stays separate from the app's code, in [`engine/`](../engine/README.md).

Built. On the user's computer, with real audio, it played every song that YouTube offers there: 93 of 100, against 83 for Timbre's engine and 2 for plain RustyPipe, and 90 of 100 well-known songs, against 81 and 0. Four routes play. With both Vision Pro routes switched off, it still played all of those songs. On a second computer it played all 200 songs, 17 of them from another upload because YouTube refuses the listed one there; typically in 0.20 s, and 33 took over 0.3 s. Compared there with five other engines, it was level with the quickest and used the least memory, and a player can tell it the next song so that it starts at once. It also plays live streams (five of five there), and runs as a program that a player such as Timbre can start. The numbers and what they don't show are in its README.

## Features, in building order

0 of 12 done: the engine server, and the 11 features of the app.

**S. The engine on the user's own server**, in Docker. Asked for on 28 December 2026. It doesn't depend on the design, so it can be built first, after the current speed work on the engine:

- Spec with its checks, [`spec.md`](spec.md): approved
- Song test in Docker on the server, which is WSL on the user's Windows PC: passed on 28 December 2026, 200 of 200 songs
- Building: written, in [`server/`](../server/README.md), and it runs in Docker. Its checks C1 to C13 are tests in `scripts/check.sh`, against a made-up engine and, since the engine can do both, with the real engine against a made-up YouTube (G2). Parts of a song are handed over as they arrive, and nothing more is fetched (G1)
- Checks on the server, 28 December 2026, with commit 6d30749: 200 of 200 songs played, 15 of 15 whole songs came complete, two devices played ten minutes without a gap, 8.8 MB of memory after ten songs, 0.03% of a core while idle, and keys work after a restart. The first audio of a new song typically took 0.37 s, over the limit of 0.3 s (N5), because that version waited for a whole part of the song before passing it on
- Measured again the same day with commit 5daea27, which doesn't wait: **every limit met**. 200 of 200 songs, a new song typically starts in 0.25 s (one in ten over 0.32 s, the slowest 1.3 s), a known one in 0.02 s (N6), 15 of 15 whole songs, 8.3 MB of memory after ten songs (N1) and 25.4 MB with eight listeners (N2, limit 60). One run of each version, so part of the difference can be the connection. Still open: C17, C19 to C21, and the user's yes

1. Galaxy with one real song: built, checks F1 to F10 pass on Linux with stand-in sound. Open: real sound (F2) and speed (F11) on the user's computers, the window on Windows, and the user's yes. It also runs as a web page, from Docker, in the browser of the same computer (`app/web`). See [`feature-1.md`](feature-1.md)
2. Real songs, albums and covers: built. Real covers arrive on the user's computer. Open: a place in the design for "wrong song", and the user's yes. See [`feature-2.md`](feature-2.md)
3. Queue and Up next: built, see [`feature-3.md`](feature-3.md). Open: the user's yes. The stop after this feature was lifted by the user's "make the full version" (28 December 2026), as Claude read it
4. Saving and backup: built, see [`feature-4.md`](feature-4.md). Open: the user's yes
5. Downloads: built, see [`feature-5.md`](feature-5.md). Open: a real album on the user's computer, and their yes to how it looks
6. Agent and MCP server: built, with typing freely to Claude Code in the background. See [`feature-6.md`](feature-6.md). Open: a real sign-in, and the user's yes
7. Likely next: built, see [`feature-7.md`](feature-7.md). Open: the user's yes
8. Clusters and Favorites: built, see [`feature-8.md`](feature-8.md). Open: the user's yes
9. Routes, wormholes, gravity and Uncharted: built, see [`feature-9.md`](feature-9.md). Open: the user's yes
10. Voice: built, see [`feature-10.md`](feature-10.md). Open: a real voice and speech model, and the user's yes
11. Map updates: built, see [`feature-11.md`](feature-11.md). Open: a real new map, and the user's yes

## Approvals

- The brief: 26 December 2026, with a stop to decide after feature 3. Approved again the same day with downloads added
- The design: 28 December 2026, "match the mock-up exactly"
- The checked spec: the engine server's and the app's, both 28 December 2026
- Feature 1's checks: 28 December 2026
- Each feature: open
- The release: open
