# Music Galaxy

A music player where an agent picks the songs, set in a 3D sky of every artist in MusicBrainz.

## The mockup

`mockup/` started as an exact copy of the working mockup as it was on the afternoon of 24 December 2026, and is changed here from then on. Its **Spec** button opens the spec: what stays, what is demo only, and a proposal for building it for real.

To run it:

```
python3 -m http.server 8000 -d mockup
```

Then open http://localhost:8000. Spoken answers and the parts that ask Claude only work inside claude.ai.

`mockup/map/` is the prepared map with the album covers, about 98 MB. The scripts that build it are in [`build/`](build/README.md).

How far along the mockup is: [`docs/STATUS.md`](docs/STATUS.md).

## The real app

Being built in Rust. [`app/`](app/README.md) is the app, so far with its first feature: the galaxy playing real songs. See [the brief](docs/brief.md), [progress](docs/progress.md), [the app's spec](docs/app.md), [the engine server's spec](docs/spec.md) and [decisions](docs/changes.md). `spike/` holds throwaway tests of the riskiest parts. [`engine/`](engine/README.md) finds and fetches the audio of songs, and [`server/`](server/README.md) puts that on your own server.

## Data

Artists come from the MusicBrainz download of 23 December 2026. Names are free to use. MusicBrainz genres and tags are CC BY-NC-SA 3.0, so they need credit and can't be used commercially without a licence from MetaBrainz. Album covers come from the Cover Art Archive and belong to their labels and artists, so check what is allowed before making the app public.

The pictures of the sample artists, in `mockup/pictures/`, come from Wikimedia Commons. The list in `mockup/data.js` says who made each one and its licence, and the spec shows it under Data. Logos stay the trademarks of their bands.
