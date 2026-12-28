# Feature 7: what comes next

**State:** built on 28 December 2026, not yet tried by the user. The checks are Claude's own and not yet agreed with the user. The rules are P4 and L1 to L4 in [`app.md`](app.md).

| No. | Check | How |
| --- | --- | --- |
| L2a | Two artists heard by the same people are a close match. Two that ListenBrainz knows but doesn't name together are never more than loosely linked | test |
| L2b | Where ListenBrainz knows neither, records made together count, and else the place on the map. Nobody loses their last link | tests |
| L2c | Without internet the map's links stay, and it is asked again later. One artist who can't be looked up doesn't hold up the others | tests |
| L3a | A song played to the end makes an artist likelier, a skip in the first 30 seconds less likely (not a song that broke off, or one you went back from), and after a month about a third of it is left | tests |
| L3b | It counts at once, and still after a restart | test |
| L4 | The reason shown is the strongest one: a close match first, and how much you play someone before a loose link when that weighs more | tests |
| P4 | Rank, streams and share of your year come from your own listening after 50 songs. Until then only the rank of the mock-up's first artists shows, without numbers | tests |

## How it works

- ListenBrainz is asked for one artist after another, at most one question a second, beginning with whoever plays. Each answer is kept for a month in `alike.json`. It is sent the artist's MusicBrainz ID, nothing about you. MusicBrainz finds that ID from the name and an album.
- Its scores are far higher for famous artists, so they count beside the best one: the best is 0.9, and the last not much above 0.3. A close match starts at 0.6, as in the mock-up.
- A new link takes the place of the weakest one that only came from the map, so the map stays as easy to read.
- What you listened to never leaves your computer. Only the last 5,000 songs are kept, so "your year" is shorter for somebody who plays more than that.

## Tried for real

On 28 December 2026, with the 12 artists of the mock-up and the real ListenBrainz: it knew 10 of them, and "Blurred" and Maphra not. Bad Omens became a close match of Spiritbox and Future Palace. Bring Me The Horizon and Bad Omens, which the map puts close together, are now loosely linked, because ListenBrainz doesn't have them among each other's 100 nearest.

ListenBrainz's own terms couldn't be opened from the cloud. Others describe its data as free to use (CC0). Read them before the app is shared.
