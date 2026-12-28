# Feature 4: saving and backup

**State:** built on 28 December 2026. The checks are Claude's own and not yet agreed with the user. The rules are S1 and X13 in [`app.md`](app.md).

Everything of yours is in one folder: `yours.json` (artists, clusters, queue and switches), `corrections.json` and `heard.json` (what you listened to). `copies/` has each of them as it was at the end of the last 7 days it changed. To go back to an earlier day, stop the app and put that day's copy in place of the file.

| No. | Check | How |
| --- | --- | --- |
| B1 | After a restart the queue is back, with the song that was playing first. Nothing plays by itself, and Back still knows the songs before | tests |
| B2 | Choosing something else after a restart leaves the song from before, as it does while listening | test |
| B3 | Your artists, corrections, dark or light, and the switches under Effects are back | tests |
| B4 | A crash at any moment loses nothing that was saved | test, and on 28 December 2026 the server was stopped by force 40 times while it saved 1,835 changes: none was lost |
| B5 | A damaged or missing file is replaced by the newest good copy, and the header says of which day | tests |
| B6 | With a full disk the music goes on, the header says once that changes can't be saved, and they are saved as soon as there is room | test, and tried with a disk that was really full |
| B7 | Two open pages don't undo each other's changes | tests |

## Choices the mock-up doesn't show

- The song that was playing waits in front of the queue. It starts from its beginning, not where you left it.
- What you listened to is only kept so far. The picks use it from feature 7 on. It holds the last 5,000 songs and never leaves the computer.
- If the page closes within a third of a second after a change to the queue, that change can be missing.
- Clusters and Favorites have their place in the file, but can't be made in the app before feature 8.
- The switch for the galaxy behind the large player was remembered by the browser. It has to be set once more.
