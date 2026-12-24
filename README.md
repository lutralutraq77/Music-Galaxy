# Music Galaxy

A music player where an agent picks the songs, set in a 3D sky of every artist in MusicBrainz.

## The mockup

`mockup/` started as an exact copy of the working mockup as it was on the afternoon of 24 December 2026, and is changed here from then on. Its **Spec** button opens the spec: what stays, what is demo only, and a proposal for building it for real.

To run it:

```
python3 -m http.server 8000 -d mockup
```

Then open http://localhost:8000. Spoken answers and the parts that ask Claude only work inside claude.ai.

`mockup/map/` is the prepared map, 382 data files and four index files, about 87 MB. The scripts that build it are not in this repository yet.

## Data

Artists come from the MusicBrainz download of 23 December 2026. Names are free to use. MusicBrainz genres and tags are CC BY-NC-SA 3.0, so they need credit and can't be used commercially without a licence from MetaBrainz.
