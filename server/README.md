# Engine server

The [playback engine](../engine/README.md) as a small program on your own Linux server. An app asks it for a song and gets the audio. What it does exactly, and why, is in [`docs/spec.md`](../docs/spec.md).

It is for one person, on their own computers. **Never put it on the open internet.** From outside the home, reach it through a VPN.

## Start it

It needs Docker 28 or newer, with Compose and Buildx, and a clone of this repository: [the first page](../README.md#start-it) says how to get both. In this folder:

```
docker compose up -d --build --wait
docker compose exec engine engine-server key add phone
```

The first takes a few minutes the first time. The second makes a key for one app or device, here named "phone", and shows it once. Give each device its own, so you can shut out a lost one by itself:

```
docker compose exec engine engine-server key list
docker compose exec engine engine-server key remove phone
```

**Update** it with `git pull` and then the first command again. **Stop** it with `docker compose stop`. The keys stay, also after an update; `docker compose down -v` deletes them.

## Settings

Put them in a file named `.env` in this folder, one per line, such as `MAX_LISTENERS=4`, and run the first command again.

| Name | Usually | What it does |
| --- | --- | --- |
| `LISTEN` | `127.0.0.1` | Who can reach it: only this computer. With this computer's own address at home, the home network can too |
| `MAX_FINDS` | 4 | Songs it looks for at the same time |
| `MAX_WAITING` | 20 | Songs that wait for their turn |
| `MAX_LISTENERS` | 16 | Songs it plays at the same time |
| `LOG` | `info` | With `debug`, the log also names the songs, by their YouTube id |

If it doesn't start, `docker compose logs` says why. With a wrong setting, Docker keeps trying, and the log repeats the same line.

## Ask it for a song

With the key in `KEY`:

```
curl -H "Authorization: Bearer $KEY" "http://localhost:7411/v1/songs/dQw4w9WgXcQ"
```

The answer's `audio` is a path. Put `http://localhost:7411` in front, and any player can play it for six hours, without the key. When playing fails for any reason, ask for the song again.

## Its tests

`cargo test` in this folder. They use a made-up engine and need no internet. The names C1 to C13 in them are the checks in the spec.
