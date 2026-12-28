# Feature 8: clusters and Favorites

**State:** built on 28 December 2026, not yet tried by the user. The checks are Claude's own and not yet agreed with the user. The parts are C1 to C3, the star and X11 in [`app.md`](app.md), and "Clusters" in the mock-up's spec.

| No. | Check | How |
| --- | --- | --- |
| R1 | A cluster plays its artists' real songs, everybody once before anyone comes again. Of a chosen song it plays the recording that was meant: the one on that album, of that length. The next one is looked up ahead | tests |
| R2 | A whole album goes in with its real songs. Without internet nothing changes, and it says why | tests |
| R3 | A song somebody names goes in as it is really called. One that YouTube Music doesn't have is refused | test |
| R4 | The star puts the song that plays in Favorites and takes it out again | test |
| R5 | Clusters are back after a restart, also those that wait in the queue. What was made in an earlier version stays | tests |
| C1 to C3 | Every button of the mock-up works, on a computer and on a phone | tests |
| X11 | An agent can ask for a cluster to be deleted. Only you can say yes | test |
| A2 | `rename_cluster` gives a cluster another name | test |

## Compared with the mock-up

The list, an open cluster, the songs of an artist, the menu and "Only this cluster", at 1280 × 760 and 390 × 660, light, with the same clusters. Every pixel is the same, except:

- the player's bar is empty until something plays (X1)
- the songs and albums are real ones, so the names differ

## Choices the mock-up doesn't show

- The question whether an agent may delete a cluster looks like "Add to cluster": "Keep it" comes first, then "Delete it". It waits until nothing else is open, and its buttons work after a moment, so that it can't come under your finger. When you delete one yourself, it goes at once, as in the mock-up.
- A song that is still being looked for can't get a star yet. It says so.

After a restart the song that played is there again, but a cluster that was playing has to be started again, unless it was in the queue.
