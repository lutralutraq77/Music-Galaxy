# Spec of the app

**State:** 28 December 2026, checked against the mock-up with fresh eyes (20 points, all worked in). Approved by the user on 28 December 2026. Feature 1 is being built. The engine server has its own spec, [`spec.md`](spec.md).

**Goal, in the user's words:** "build the full app to match the mock-up exactly using the spec".

**What counts as the mock-up:** the design from before the app, which was the folder `mockup/` until 29 December 2026. [Its last version](https://github.com/lutralutraq77/Music-Galaxy/tree/ffcc3d46213d21bcb982789131687f143c51af2b/mockup) is still in the repository's history. It decides how everything looks, moves and is worded. This page only says what the mock-up can't: what is real behind each part, and what happens when something goes wrong. Where the two differ about looks or wording, the mock-up is right.

## How it is built

- **A Rust app with a window that shows the mock-up's own screens** (Tauri). The user's choice, 28 December 2026. The same HTML, CSS and drawing code runs in both, so they can be compared pixel by pixel. The same screens and the same Rust code also run as a web page, for a browser on the same computer (`app/web`), as the user wished on 28 December 2026.
- `app/ui/` starts as a copy of `mockup/`, without the demo parts. Everything made up sits behind the functions listed under "Data" and is replaced there, feature by feature. The mock-up itself no longer changes: it is what the app was measured against.
- `app/core/` is the Rust side: playing, finding songs, saving, likeness, agents and voice. The screens never talk to the internet themselves. They ask the Rust side.
- `app/contract/` holds one description of the data that passes between the two, with examples that both sides are tested against.
- The font, the map and the pictures come with the app. Nothing is fetched from Google or claude.ai.

## Parts that go away

As the mock-up's own list says: the line that counts artists, the Speed test, the Spec button and its page, the made-up songs, the timer in place of sound, the made-up wave, and `window.SKY`, `THREADS` and `MOONS` outside tests.

**D1, settled on 28 December 2026:** the Artists / Whole sky button stays, though the mock-up's list says to remove it. The user missed it. "My artists" typed or said leads there too, and so does the button that shows the whole cloud when it is pressed again.

**D2, the first start.** Proposed: the app starts with the 12 artists of the mock-up as yours, since they come from your own listening. So the first start looks like the mock-up, there is always someone to pick next, and you can remove any of them. Their made-up songs and links go; their place, picture and rank stay.

## Screens and controls

The name in brackets is the part's id in `mockup/index.html`. Everything works by mouse, touch and keyboard as it does there.

| ID | Part | What is real behind it |
| --- | --- | --- |
| H1 | Header line: picture, what plays and why (`nowPic`, `says`) | the song and the reason from L1 to L4. Also every notice and error, in one line |
| H2 | Search field, list of matches, Send (`words`, `ideas`, `send`) | names from the map; clear requests are understood in the app, others go to the agent (A1) |
| H3 | Microphone (`mic`) | only shown when a speech model is there (V1) |
| H4 | Menu, Clusters, Effects, Dark mode, credit (`menuOpen`, `clustersOpen`, `effectsOpen`, `theme`) | choices are saved (S1) |
| G1 | The galaxy, with zoom, drag and whole-cloud buttons (`cloud`, `zoomIn`, `zoomOut`, `drag`, `zoomAll`) | the map that comes with the app |
| G2 | Your own artists as round portraits, with links | your artists (S1) and real likeness (L2) |
| G3 | The wave around the artist playing, and the small look at the song (`wave`, `glance`) | the loudness of the low, middle and high notes in the sound that plays |
| G4 | Arrow and portrait at the edge when they are out of view (`here`, `aim`) | as shown |
| G5 | Artist's card, after a tap: Play, Play next, Route there, Add to your artists, Add to cluster (`pop`) | songs from M1 |
| G6 | Sub-genres (`genres`) | the map |
| G7 | Albums and songs around an artist, and their card: Play, Play next, Queue, Cluster (`albums`, `songInfo`) | track lists, lengths and covers from M2 and M3 |
| G8 | Effects: Merge clouds, Gravity, Wormholes, Uncharted (`effects`) | the map; gravity follows L2 |
| G9 | Route, step by step, and Play route (`route`) | the map's list of who worked together; songs from M1 |
| P1 | Player: play, song, star, time, seek, fold (`card`) | the sound itself (P5) |
| P2 | Up next, Back and Skip (`next`, `back`, `skip`) | your queue, then the app's picks (Q1) |
| P3 | Large player, with or without the galaxy, and its list (`large`) | the same |
| P4 | Artist page: why, songs, more or less, facts (`peek`) | reasons from L4. Rank and plays come from the app's own history; until there is enough of it, only the rank of the mock-up's artists, and no plays |
| C1 | List of clusters, New cluster, Pick artists (`clusterAll`) | saved clusters |
| C2 | One open cluster and its menu (`clusterOpen`, `clusterMenu`, `clusterPick`) | real songs and albums; its next song by likeness |
| C3 | Add to cluster (`clusterInto`) | the same |

### What the mock-up doesn't show

Each gets a picture for the user before it is built, made only from parts the mock-up already has. Until the picture is approved, the plainest version stands: one line in the header, or, inside a cluster, where the header is hidden, the line the mock-up shows there (`warn`).

| ID | State | Plainest version |
| --- | --- | --- |
| X1 | Nothing plays yet: at the start, or after every artist was removed | the galaxy, no wave, and the header says "Tap an artist to play something." The app never plays by itself at the start |
| X2 | A song is being found or fetched | the wave rests as a plain circle until sound comes. After 1 second the header says "Looking for SONG." |
| X3 | A song can't be played | the header says which and why, and after 3 seconds the next one plays. After three in a row it stops. Nothing leaves the queue unplayed |
| X4 | No internet | the header says so once. Downloaded songs in the queue go on, the others keep their place and wait. It tries again by itself |
| X5 | Another upload plays than the one asked for | the header says so, as "This is another upload of SONG." |
| X6 | A song that can't be matched with certainty | it isn't played by itself. The next song of the artist that is certain plays instead. If none is, or you chose that very song, it plays the closest one and the header says "This may be another recording of SONG." |
| X7 | A wrong song, and choosing the right one (must-have 3) | on the song's card. Needs a place in the design |
| X8 | Volume | the computer's own, and a tool for agents and voice (A2). A control needs a place in the design |
| X9 | Settings: the server's address and key, Claude, keys for agents, the speech model, backups | in the menu. Needs a design |
| X10 | Downloads: the button, how far along, and the list of what is on the computer | needs a design |
| X11 | Deleting a cluster asks for a yes when an agent wants it | needs a design |
| X12 | The server refuses the app's key | the app plays by itself, and the header says that the server's key is wrong |
| X13 | The disk is full or can't be written to | the music goes on, and the header says that changes aren't being saved |

## Data

| ID | What | Rule |
| --- | --- | --- |
| M1 | Which song Play starts, and which recording belongs to a song | Play starts with the artist's best-known song on YouTube Music and goes down from there, never the same one twice in a row. Albums and their songs come from MusicBrainz. A recording on YouTube Music counts as right only if artist, title and length agree, by the rules tried in `spike/songs`. A match is remembered. The user's own correction always wins, and is never replaced |
| M2 | Albums and their tracks | the lists of albums that come with the map, for the 100,000 best-known artists. When an album is opened, MusicBrainz and YouTube Music are asked for its songs at the same time, and the first answer is shown. MusicBrainz knows the first edition, so when it was slower, its answer is looked up afterwards, at most one question a second as MusicBrainz asks, and kept for the next time. A question nobody waits for any more is dropped |
| M3 | Covers | from the Cover Art Archive when needed, and kept. Without one, the drawn cover of the mock-up |
| M4 | What saved things point to | artists, albums and recordings by their permanent MusicBrainz ID, with the name, title and length beside it; never by the map's own numbers. The artists' IDs come with the map (49 MB for all of them, tried in `spike/ids`). Until the map is rebuilt with them, an artist's ID is looked up when first used, and kept by name if that isn't certain |
| M5 | Pictures of artists | the one of their own YouTube channel, found by their best-known songs, and kept. Everyone who comes into view in the galaxy gets it by themselves, closest first, 32 artists at a time, and then those just outside the view, so that they have it before they come in; the faint ones further back only show this one. When YouTube doesn't answer, the galaxy asks again after a minute. Until it is there, or when it isn't certain who the artist is or which channel is theirs: those that come with the app, and for others the drawn portrait |
| M6 | Calm or heavy, for "calmer" and "heavier" | from the artist's genre, as the mock-up does for artists from the sky. The first 12 keep their own values |
| S1 | Your artists, clusters, Favorites, queue, corrections, listening history and choices | one folder on this computer. Written to a new file first and then put in its place, so a crash never leaves half a file. A copy is kept for each of the last 7 days it was used. A damaged file is set aside, the newest good copy is used, and the header says so |
| S2 | The sound of songs | not kept, except downloads (feature 5) |

Limits, as in the mock-up: 2 to 12 artists in a cluster and 30 in Favorites, 20 songs and 6 albums per artist in a cluster, 20 clusters, 24 added artists, 12 blocks in the queue, 8 songs from a cluster, ten albums around an artist, 40 songs to go back.

**Sent out:** song and artist names and YouTube ids, to MusicBrainz, the Cover Art Archive, ListenBrainz, YouTube and, if you filled one in, your own engine server. To Claude only what you type freely, together with what plays and comes next, the names of your artists and clusters, and what its tools answer, and only once you switched it on. Nothing else, and no usage statistics.

## Rules for playing

- **P5.** The Rust side finds and fetches a song with the engine and hands the sound to the window through a local address with a secret in it, which only the app knows. It works as Q2 in `spec.md` does. The window plays it and measures its loudness for the wave. This is tried first, in both kinds of window: sound, seeking, the wave, and a song that starts without a click
- **P6.** With a server filled in, rules A1 and A2 in `spec.md` apply: the server first, for at most 3 seconds, and otherwise the app's own engine. If the server disappears during a song, the app's own engine goes on, at the same byte or the same second.
- **P7.** While a song plays, the next one is found ahead, so it starts at once.
- **P8.** Loudness is evened out with the level YouTube gives, only ever downwards.
- **P9.** A surprise you asked for comes first, then the queue, then a route being played, then the app's picks, exactly as the mock-up's rules in `think()` work. What you do always wins over what an agent does at the same moment.

## What comes next

- **L1.** The picks work as in the mock-up: wander along the links between artists, prefer strong ones, avoid what just played, and follow "more" and "less".
- **L2.** Links come from ListenBrainz where it has them, then from records made together, then from the place on the map. Uncharted artists never count as similar to anyone.
- **L3.** Listening counts: a song played to the end makes an artist likelier, a skip in the first 30 seconds less likely. It fades over about a month.
- **L4.** The reason shown is the real one: the strongest thing that led to the pick, in the mock-up's wording.

## Agents and voice

- **A1.** The mock-up's list of tools (`ACTIONS` in `app.js`) is the one list for typing, talking and agents, with the ten tools its spec adds. A test fails when a button does something no tool can. Deliberate exceptions: the keys, the server's address, and the yes to deleting a cluster are only yours. Each later feature adds its own tools.
- **A2.** Tools to add: `seek`, `jump_to`, `look_around`, `whats_on_screen`, `about_artist`, `similar_artists`, `open_and_close`, `rename_cluster`, `set_look`, `set_volume`, `correct_song` and `download`. `save_playlist` waits, as there is no music account.
- **A3.** The MCP server listens only on this computer, turns away web pages, and needs a key for each agent, as in the mock-up's spec. It is off until it is switched on.
- **A4.** Free conversation goes to Claude Code, which runs in the background with the user's own sign-in, as in their Feature-stack (28 December 2026; before that, a key was planned). Without it, everything else works.
- **V1.** Voice follows the table in the mock-up's spec: no model, no microphone button, and nothing else changes. The model is a program you run yourself, at an address in the settings ([`feature-10.md`](feature-10.md)). That is Claude's choice, not yet confirmed by the user.

## Works on

Windows 10 and 11, and Linux with a desktop. The brief named only Linux; the user added Windows on 28 December 2026. Feature 1 holds the mock-up's speed test behind a start option, so the user can measure it on both computers. At least 60 frames a second is the limit on their laptop and at least 120 on their PC, as they asked. The galaxy aims for the screen's own speed, between those two. When a computer can't keep up, it draws fewer dots, and on a screen with small pixels less sharply, only while the view moves; a still picture is always whole.

Without a connection the galaxy, search, clusters and downloads work.

## Features, in building order

Each has its full detail and its checks written, and agreed with the user, before it is built. Every one ends with a comparison with the mock-up.

| No. | Feature | Parts | Done when, in short |
| --- | --- | --- | --- |
| 1 | The galaxy with one real song | H1, H2, H4, G1 to G6, P1, M1, M4 to M6, P5 to P8, X1 to X6, X8, X12, and the server's part of X9. A small store: your artists, dark or light, the server | Play works for at least 90 of 100 artists, well known and not. With a server, A1 and A2 of `spec.md` hold |
| 2 | Real songs, albums and covers | G7, P3 without its list, M2, M3, X7 | an album shows its real tracks, and a corrected song stays corrected, also after a restart |
| 3 | Queue and Up next. **Then the user decides whether to go on** | P2, P3, Q1, P9, L1 with the likeness the map gives | songs, albums, Back and Skip work for an evening without a wrong order |
| 4 | Saving and backup | S1 in full, X13 | everything is back after a restart, a crash and a damaged file |
| 5 | Downloads | X10 | a downloaded album plays without internet |
| 6 | Agent and MCP server | A1 to A4, X11, the rest of X9 | an agent can do everything a person can by then |
| 7 | Likely next | P4, L1 to L4 | picks and reasons come from real data |
| 8 | Clusters and Favorites | C1 to C3, and the star | real songs in clusters, all rules kept |
| 9 | Routes, wormholes, gravity, Uncharted | G8, G9 | a route plays from start to end |
| 10 | Voice | H3, V1 | every row of the voice table |
| 11 | Map updates | M4 | a new map keeps everything saved |

**Q1** stands for the queue's rules under "The queue" and "Up next" in the mock-up's spec.

Until a feature is built, its buttons are there but the header says that it doesn't work yet, so that the screens stay equal to the mock-up. What only draws and needs no music, such as Effects and sub-genres, works from the start.

## Rules for the comparison

- The mock-up is shown in the same kind of window as the app, since Windows and Linux draw letters differently.
- Only the parts of the feature that was built are compared.
- Same window size and scale, same map, same artists and songs, and the clock stopped. For the comparison the app gets the mock-up's sample artists.
- Every screen in the table above, in light and dark, at 1280 × 760, and at 390 × 660 for the phone layout.
- The parts that go away are hidden in the mock-up's picture too. Every other pixel that differs is listed and explained, or repaired.

## Risks

- On Linux the window uses WebKitGTK, whose 3D can be slow. That is measured with feature 1, before feature 2 starts.
- Songs may match the wrong recording. The app never guesses silently: it says when it isn't certain.
- YouTube can break playing, and its terms don't allow this use.
- MusicBrainz genres may not be used to make money, and the engine is GPL-3.0, so sharing the app means sharing its source.
