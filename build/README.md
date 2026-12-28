# Building the map

Scripts that turn the MusicBrainz download into the files in `mockup/map/`. They came from the chat the mockup was made in, on 25 December 2026, and are kept as they were. Only `real.py` has been changed since, to write `ids.bin`, and run once from here on made-up artists.

They need Python with numpy, scipy and orjson; `covers_4_pack.py` also needs Pillow. The note at the top of each script gives its exact use.

1. Download `artist.tar.xz` and `release-group.tar.xz` from MusicBrainz's JSON dumps. The map of today was made from the one of 23 December 2026.
2. `extract.py`, once for artists and once for release groups.
3. `duos.py`, for records credited to two to four artists.
4. `real.py <data folder> <output folder> ids.json` makes the map (`map/2/`), beside it `map/ids.bin` with everybody's MusicBrainz ID (49 MB), and in `ids.json` the IDs of the 100,000 best-known artists. The data folder holds `artist.jsonl`, `rg.jsonl` and `duos.jsonl`. It uses `lang.py` for the languages and `mine.json` for the sample artists. It takes about 4 minutes; never run two at once into the same folder.
5. `albums.py`, then `shelves.py albums.jsonl ids.json find.js <output folder>`, for the album files (`map/a*.js`).
6. The covers: `covers_1_want.py`, `covers_2_ids.py`, `covers_3_get.py`, `covers_4_pack.py`. The network must allow `coverartarchive.org` and `archive.org`.

Good to know:

- `covers_1_want.py` has fixed paths to the machine it was written on. Change those first.
- Redo steps 5 and 6 whenever the map is made again: they go by an artist's place among the best known.
- An artist's number changes with every new map. The mockup finds saved artists again by name. The app does it by their ID, with `ids.bin` ([`docs/feature-11.md`](../docs/feature-11.md)). The map of 23 December 2026 has no `ids.bin` yet.
- The language of an artist is an estimate, about two thirds of them from their country alone.
- The faint language clouds in `map/2/index.js` were thinned by hand after the last build. `real.py` now does that itself but has not been run since, so they will come out slightly different.
- The name "Uncharted" stands at a place chosen for this map, in `mockup/sky.js`. Choose it again for a new one.
