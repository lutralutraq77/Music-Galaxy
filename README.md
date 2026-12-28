<p align="center"><img src="docs/pictures/symbol.svg" width="120" alt=""></p>
<h1 align="center">Music Galaxy</h1>
<p align="center">A music player set in a 3D sky of every artist in MusicBrainz,<br>with an agent that picks the songs. Written in Rust, and run on your own computer.</p>

<p align="center"><img src="docs/pictures/galaxy.webp" alt="The whole galaxy: a cloud for each genre, with lines between artists who worked together, and the next songs along the bottom"></p>

## What it does

- **Fly through music.** Every dot is an artist, and artists of one genre share a cloud. Come closer for names, pictures, albums and songs.
- **Say what you want.** "Something like Radiohead" works by itself. For anything freer, the app can ask Claude, with your own Claude plan.
- **See why.** A small see-through box shows what the agent considered and whom else it would play. It can be switched off.
- **Hear whole songs.** The app finds each one on YouTube Music and plays only its sound, with a queue that goes on by itself.
- **Keep what you like.** Favorites, clusters (small galaxies of your own, with artists, albums and songs) and downloads for when there is no internet.
- **Travel.** Pick a far-off artist, and a route takes you there through artists who worked together.
- **Let it learn.** After 50 songs, the picks and the ranking follow your own listening, which stays on your computer.
- **Let other agents in.** They can use the whole app through MCP, a common way to give an agent tools, once you make a key for them in the settings.
- **Talk to it**, if you run a speech program of your own next to it.

<p align="center">
  <img src="docs/pictures/playing.webp" width="72%" alt="A song plays: the wave around its artist, their albums in orbit, and the box with the agent's thoughts">
  <img src="docs/pictures/phone.webp" width="22%" alt="The same on a screen the size of a phone, in the light look">
</p>

It is a personal project and still young. It has mostly been used as a web page, with Docker on Windows in WSL; the version in a window of its own has hardly been tried. The app has no user accounts, and it only answers on the computer it runs on.

## Start it

You need a computer with Linux, or Windows with Ubuntu in WSL, and on it:

- **git**: `sudo apt install git`
- **Docker 28 or newer**: [how to install it](https://docs.docker.com/engine/install/ubuntu/). `docker --version` says which one you have. If Docker says "permission denied", run `sudo usermod -aG docker $USER` and sign in to the computer again.
- about 8 GB of free space. The first start takes about five minutes, as it builds the whole app, and later ones a few seconds.

In a terminal:

```
git clone https://github.com/lutralutraq77/Music-Galaxy.git
cd Music-Galaxy
docker compose up -d --build --wait
```

If git asks for a name and password, the repository isn't public any more. Then sign in first: `sudo apt install gh`, then `gh auth login`.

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

`mockup/` is the design from before the app was built, to click through without installing anything else. Its songs are made up and make no sound. Its **Spec** button explains the ideas behind it.

```
python3 -m http.server 8000 -d mockup
```

Then open http://localhost:8000. The parts that ask Claude only work inside claude.ai.

## Whose work is in it

- **The map**, about 98 MB in `mockup/map/`, is made from the [MusicBrainz](https://musicbrainz.org) download of 23 December 2026 with the scripts in [`build/`](build/README.md). Names are free to use. Genres and tags are [CC BY-NC-SA 3.0](https://creativecommons.org/licenses/by-nc-sa/3.0/): name MusicBrainz, and don't make money with them.
- **Album covers** come from the [Cover Art Archive](https://coverartarchive.org) and belong to their labels and artists. That goes for the ones in the pictures above too.
- **The photos and logos** of the twelve sample artists come from Wikimedia Commons. [`app/CREDITS.md`](app/CREDITS.md) names who made each one and its licence.
- **The engine** combines [RustyPipe](https://codeberg.org/ThetaDev/rustypipe) with parts of [Timbre](https://github.com/lutralutraq77/Timbre)'s. Both are under GPL-3.0, so the app and the engine are too.

The project isn't connected to YouTube, MusicBrainz or Anthropic.
