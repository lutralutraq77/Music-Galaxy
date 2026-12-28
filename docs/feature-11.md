# Feature 11: map updates

**State:** built on 28 December 2026, not yet tried by the user, and no new map has been made yet. The checks are Claude's own and not yet agreed with the user. The part is M4 in [`app.md`](app.md).

A new map gives every artist another number. So what is saved must not depend on those.

| No. | Check | How |
| --- | --- | --- |
| N1 | On a new map, your artists and everybody in your clusters are found again: by permanent ID, or else by name and best-known album. The queue uses the same way | test, and tried with a map of 30,000 made-up artists |
| N2 | Whoever isn't on the new map stays saved, the header says who, and the next map is searched for them again. Without internet it says so for now and looks again at the next start | tests |
| N3 | Everyone you keep gets their permanent ID while the map still knows them, once | test |
| N4 | IDs that belong to another map than the page has are never used | test |

Corrections, downloads, what you listened to and Favorites' songs go by names and titles, so a new map doesn't touch them.

## Making a new map

[`build/README.md`](../build/README.md) says how. The result replaces the files in `mockup/map/`, and then the app is built again (`docker compose up -d --build`). It needs the download from MusicBrainz, several GB, so it is not done yet. Two things to know:

- Today's map came without the IDs of everybody. Until there is a new one, the app looks up your own artists' IDs at MusicBrainz one by one, and those in clusters are found by name.
- The first new map is therefore the only one where somebody could be missed: an artist in a cluster who shares a name with somebody better known, and whose best-known album changed.

## Choice the mock-up doesn't show

- The mock-up's sentence "The map was made again, and … could not be found on it. They stay saved with your clusters." ends after "saved" when one of your artists is among them.
