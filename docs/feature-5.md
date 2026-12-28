# Feature 5: downloads

**State:** built on 28 December 2026, not yet tried with real songs. The checks are Claude's own and not yet agreed with the user. The rules are X4, X10 and S2 in [`app.md`](app.md).

Songs are fetched one after another, with the same engine that plays them, into `downloads/` in the folder of [feature 4](feature-4.md). `downloads.json` beside it says which is which. The songs themselves have no copies: one that is gone or cut short is fetched again.

| No. | Check | How |
| --- | --- | --- |
| D1 | A downloaded song or album plays without internet, also after a restart, from any second | test |
| D2 | An album is downloaded with one press, and the button says how far it is | test |
| D3 | A song that can't be fetched says why, doesn't hold up the others, and can be tried again | tests |
| D4 | Without internet it waits and tries again. A download that breaks off leaves nothing behind | test |
| D5 | Without internet, the downloaded songs in the queue play, and the others wait in their order (X4) | test |
| D6 | Removing a download frees its room | test |
| D7 | A song that was corrected is downloaded anew | test |
| D8 | A real album, downloaded and played with the internet off | **open:** on the user's computer |

## Choices the mock-up doesn't show

These need the user's yes, with pictures:

- **Download** is a fifth button on the card of an album or song. The card is 500 pixels wide instead of 404, so that all five fit.
- **Download** and **Wrong song** (X7) come last among the buttons of the large player.
- **Downloads** is at the top beside Effects, and in the menu on a phone. It only shows once something was downloaded, so until then the top is the mock-up's. It opens a strip at the bottom like the one for sub-genres.
- A press on a download plays it, and its cross removes it without asking, as it can be fetched again.
- There is no limit to how much is kept. The strip says how much room it takes.

## Seen on the way

While an artist's albums are open, their photo sometimes gives way to the drawn face: when a neighbour nudged their circle a little off its place, `cloud.js` (`gone`) hides it like the others inside the ring. The mock-up has the same line, so it stays until the user says otherwise.
