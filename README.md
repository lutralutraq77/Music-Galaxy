# Music Galaxy

A music player where an agent picks the songs, set in a 3D sky of every artist in MusicBrainz.

## Start it

You need a computer with Linux, or Windows with Ubuntu in WSL, and on it:

- **git**: `sudo apt install git`
- **Docker 28 or newer**: [how to install it](https://docs.docker.com/engine/install/ubuntu/). `docker --version` says which one you have. If Docker says "permission denied", run `sudo usermod -aG docker $USER` and sign in to the computer again.
- about 8 GB of free space. The first start takes about five minutes, as it builds the whole app, and later ones a few seconds.

This repository is private, so GitHub wants to know who you are. The simplest way is its own program: `sudo apt install gh`, then `gh auth login`, and yes to every question about git.

Then, in a terminal:

```
git clone https://github.com/lutralutraq77/Music-Galaxy.git
cd Music-Galaxy
docker compose up -d --build --wait
```

When the last command is done, open **http://localhost:7412** on that computer. Nobody else can reach it. Nothing has to be filled in: no key, no account, no settings file.

| To | Type, in the folder `Music-Galaxy` |
| --- | --- |
| Update it | `git pull`, then the last command above again |
| Stop it | `docker compose stop` |
| Start it again | `docker compose start`. After a restart of the computer it comes back with Docker |
| See what is wrong | `docker compose logs` |
| Remove it, and keep what is yours | `docker compose down` |

**To ask Claude in your own words**, which needs a Claude plan, type this once. The commands in the table then look after Claude too:

```
echo COMPOSE_PROFILES=claude >> .env
docker compose up -d --build --wait
```

Then open the app's settings, press "Use Claude" and "Sign in".

With WSL, keep an Ubuntu window open: Windows stops Ubuntu, and the app with it, soon after the last one closes.

More about the app, also as a window of its own: [`app/README.md`](app/README.md).

**The engine server** is a second, separate program, which you don't need for the above. It gives songs to other apps and devices of yours, and has its own three steps in [`server/README.md`](server/README.md).

## What is where

| Folder | What it is |
| --- | --- |
| [`app/`](app/README.md) | The app, in Rust, with the screens of the mockup |
| [`engine/`](engine/README.md) | Finds and fetches the audio of songs. Built into the app |
| [`server/`](server/README.md) | The engine as a program on your own server |
| `mockup/` | The design the app follows, and the map both use |
| [`build/`](build/README.md) | The scripts that make the map |
| `docs/` | [The brief](docs/brief.md), [progress](docs/progress.md), [the app's spec](docs/app.md), [the engine server's spec](docs/spec.md) and [decisions](docs/changes.md) |
| `spike/` | Throwaway tests of the riskiest parts |

## The mockup

`mockup/` started as an exact copy of the working mockup as it was on the afternoon of 24 December 2026, and is changed here from then on. Its **Spec** button opens the spec: what stays, what is demo only, and a proposal for building it for real.

To run it:

```
python3 -m http.server 8000 -d mockup
```

Then open http://localhost:8000. Spoken answers and the parts that ask Claude only work inside claude.ai.

`mockup/map/` is the prepared map with the album covers, about 98 MB. The scripts that build it are in [`build/`](build/README.md).

How far along the mockup is: [`docs/STATUS.md`](docs/STATUS.md).

## Data

Artists come from the MusicBrainz download of 23 December 2026. Names are free to use. MusicBrainz genres and tags are CC BY-NC-SA 3.0, so they need credit and can't be used commercially without a licence from MetaBrainz. Album covers come from the Cover Art Archive and belong to their labels and artists, so check what is allowed before making the app public.

The pictures of the sample artists, in `mockup/pictures/`, come from Wikimedia Commons. The list in `mockup/data.js` says who made each one and its licence, and the spec shows it under Data. Logos stay the trademarks of their bands.
