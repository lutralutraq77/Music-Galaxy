# Feature 3: the queue and Up next

**State:** built on 28 December 2026. The checks are Claude's own and not yet agreed with the user. The rules are those under "The queue" and "Up next" in the mock-up's spec, and P9 in [`app.md`](app.md).

The mock-up's own queue already followed the rules. With real songs, one thing had to change: an artist who waits in the queue gets the real title of their song as soon as it is known.

| No. | Check | How |
| --- | --- | --- |
| Q1 | Songs, albums, Play next, Back, Skip, moving and removing keep the right order over a whole evening | tests: three evenings of 150 mixed steps, each step compared with the rules |
| Q2 | An album plays in order by itself, and the next song starts within half a second | tests |
| Q3 | Two albums with a song of the same name each play their own | test |
| Q4 | An evening of listening without a wrong order | **open:** by the user |

Clusters can't go into the queue yet: they come with feature 8. The queue is not kept after a restart yet: that is feature 4.
