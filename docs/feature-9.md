# Feature 9: routes, wormholes, gravity and Uncharted

**State:** built on 28 December 2026, not yet tried by the user. The checks are Claude's own and not yet agreed with the user. The parts are G8 and G9 in [`app.md`](app.md), and "The sky" in the mock-up's spec. Most of the drawing came with feature 1. New is that it works with real songs and real likeness.

| No. | Check | How |
| --- | --- | --- |
| W1 | A route plays from start to end, each artist with a real song and the real reason. The strip shows where you are, and after the end the music goes on | tests, computer and phone |
| W2 | Somebody on the route without songs is passed, the header says who, and the route goes on | test |
| W3 | The next one on the route is found ahead | test |
| W4 | What you put in the queue comes first, and then the route goes on | test |
| W5 | Without a way between two artists it says so, and nothing changes | test |
| W6 | Gravity pulls in whoever is really alike (L2), and can be turned off | test |
| W7 | A wormhole takes you to somebody else and leaves the music alone | test |
| W8 | Uncharted artists play, nobody counts as like them, and the switch hides them | test |

## Compared with the mock-up

The route, the effects, merged clouds and Uncharted hidden, at 1280 × 760 and 390 × 660, light. The route on a phone is the same to the pixel. Elsewhere the differences are:

- your artists stand a little differently around the one playing, because gravity goes by who is really alike
- on a computer, "Spec" and "Speed test" are gone, so the map has a bit more room, and "Artists" and the number of artists are gone too, as decided in feature 1

On a phone, the words in the effects strip run into each other ("Every style" under the close button, "Wormholes" cut off). The mock-up has that too, so it is built as shown.

## Choices the mock-up doesn't show

- After somebody on the route was passed, the header says "I can’t find any songs by" or "I’m not sure which songs are by" with their name, instead of the reason. Both would not fit on a phone. If the recording needs a remark too, that comes last, and on a phone its end can be cut off.

A route that is playing isn't kept over a restart. The song that played is.
