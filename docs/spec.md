# Spec of the real app

The first part is approved: the engine server. The screens and features of Music Galaxy follow in step 4 of the plan ([`progress.md`](progress.md)); until then, the mock-up's own spec describes them.

# The engine server

**State:** approved by the user on 28 December 2026. A change to it needs their yes again. The program is in [`server/`](../server/README.md); how far it is stands in [`progress.md`](progress.md).

The playback engine in [`engine/`](../engine/README.md) as one small program on the user's own Linux server. Any app of theirs asks it for a song and gets the audio.

**Goal, in the user's words:** "a small efficent program that works and functions as the spec suggests".

**Decided by the user:** it runs on their own server, is written in Rust, and runs in Docker, so that it works on other setups too. The rest was proposed and then approved with this spec.

**Finished means:** every check from C0 to C21 passes on their server, and they approved it.

## What it does and doesn't do

- It finds a song's audio and passes it on. When YouTube refuses a song, it plays another upload of it, as the engine does.
- YouTube's addresses mostly work only from the connection that asked for them. So the audio goes through the server, and apps never see a YouTube address.
- It holds no music, playlists, favourites or listening history, and has no web page. It isn't made to be used from web pages either.
- It serves one person, on several devices. Other users would need a new look at this spec.
- **Later, not now:** live streams, searching for songs, and keeping audio on the server. Downloads stay in the app (feature 5).
- The brief stays as it is. The server doesn't bring the phone app or sharing between devices into the first release.

## Words

- **Key:** a long random password for one app or device.
- **File:** one exact audio file of a song, written as YouTube's number for its kind, a dash and its size in bytes: `251-3433514`. The same file always has the same bytes.
- **Find:** ask the engine for a song's audio.

## Requests

HTTP, port 7411. Answers are JSON, except for audio. `ID` is the 11 characters of a YouTube address. In Q2 it is the `videoId` that Q1 gave.

| ID | Request | Gives |
| --- | --- | --- |
| Q1 | `GET /v1/songs/ID` | finds a song, see below |
| Q2 | `GET /v1/songs/ID/audio/FILE?ticket=...` | the audio, whole or in part |
| Q3 | `GET /v1/status` | how the server is doing, see below |
| Q4 | `GET /health` | `{"ok":true}` while the program answers. The only request without a key. It says nothing else |

### Q1: find a song

Input, after `?`:

| Name | Needed | Meaning |
| --- | --- | --- |
| `title`, `artist` | no, but only together | with these, another upload will do when YouTube refuses this one |
| `durationMs` | no | the song's length, to choose the right upload |

Output:

| Name | Meaning |
| --- | --- |
| `videoId` | the upload that plays. The app keeps it and asks for this one next time, which is quicker |
| `substitute` | only when that isn't the one asked for: its `title`, `artist` and `same` (`official`, `official-video`, `listener` or `other-version`), so the app can show it |
| `file`, `mimeType`, `contentLength` | which file it is |
| `durationMs`, `loudnessDb` | length and loudness, or `null` |
| `audio` | the path for Q2, with a ticket in it. The app puts the server's address in front, since the server can't know how it is reached |
| `ticketExpires` | when that address stops working, in milliseconds since 1970 |

An app asks for the next song before its turn, so that it starts at once. That is the same request.

### Q2: the audio

- Follows HTTP's rules for parts of a file (`Range`): 200 for the whole, 206 for a part, 416 for a part that doesn't exist. `HEAD` gives the headers only. `ETag` is the file. So seeking works in any ordinary player.
- When a route to YouTube fails halfway, the server switches to another one that has the same file, and the listener notices nothing.
- When only another file is left, the server ends the connection early, and asking again gives `FILE_CHANGED`.
- An ordinary audio player only says that playing failed, not why. So the app has one rule for every failure: send Q1 again, go on at the same byte if `file` is still the same, and otherwise at the same second.
- It works after a restart of the server too, because the address says which song and file it is.

### Q3: status

`version`, `upSince`, `memoryBytes`, `finds` and `listeners` at this moment, and since the start `found`, `replaced`, and each error word with how often it was given. No songs and no addresses.

### Errors

`{"error":"WORD","message":"one plain sentence"}`. Three have no word and an empty answer: 404 for an address that doesn't exist, 405 for a wrong method, 416 as above. Each comes with the header HTTP asks for (`WWW-Authenticate` with 401, `Allow` with 405, `Content-Range` with 416).

| ID | Word | HTTP | When |
| --- | --- | --- | --- |
| E1 | `INVALID` | 400 | the request isn't as described here |
| E2 | `NOT_ALLOWED` | 401 | no key, a wrong or removed one, or a ticket that was changed or is for something else |
| E3 | `TICKET_EXPIRED` | 401 | the ticket was good, but is too old |
| E4 | `AGE_RESTRICTED` | 403 | YouTube wants a sign-in |
| E5 | `UNAVAILABLE` | 404 | YouTube doesn't offer the song here, and no other upload was found or allowed |
| E6 | `FILE_CHANGED` | 409 | the song plays, but not as this file |
| E7 | `LIVE` | 422 | it is a live stream |
| E8 | `BUSY` | 429 | over a limit in R8. `Retry-After` says when to try again |
| E9 | `NO_PLAYABLE_STREAM` | 502 | YouTube has the song, but no route gets it now |
| E10 | `NETWORK` | 503 | the server can't reach YouTube |

## Commands

| ID | Command | Does |
| --- | --- | --- |
| K1 | `engine-server` | runs the server until it is told to stop |
| K2 | `engine-server key add NAME` | makes a key, shows it once, and fails if the name is taken |
| K3 | `engine-server key list` | names of the keys and when they were made, never the keys |
| K4 | `engine-server key remove NAME` | the key and its tickets stop working within 5 seconds, without a restart. Audio already playing with it stops |
| K5 | `engine-server health` | asks Q4 from inside, for Docker's own check: exit 0 or 1 |

In Docker, K2 to K4 go through `docker compose exec engine engine-server ...`.

## Shared rules

**Access**

- **R1.** Every request but Q4 needs a key, in the header `Authorization: Bearer KEY`. Q2 takes a ticket instead, because an ordinary audio player can't send that header.
- **R2.** A ticket is signed, works for 6 hours, only for its own song and file, and only while the key it was given to exists.
- **R3.** Without any key, the server starts, answers only Q4, and says in its log how to make one.
- **R4.** One key per device, so that a lost phone can be shut out by itself. The server keeps only a fingerprint of a key, from which the key can't be worked out.
- **R5.** It is never put on the open internet. Out of the box only the server itself can reach it; opening it to the home network means filling in one address. From outside the home it is reached through a VPN. It has no encryption of its own, so on the home network others could read a key along the way. An encrypting proxy or the VPN prevents that.

**Data**

- **R6.** On disk, only in the folder `/data` and readable only by the program: the fingerprints of the keys, and the secret that signs tickets, made at the first start. Writing never leaves half a file. If the keys file is damaged, the server lets nobody in and says so. If the secret is damaged, it makes a new one, and apps have to send Q1 again.
- **R7.** The log has time, request, answer, route and how long it took. Never a key, a ticket, an address at YouTube, an IP address, or the engine's own error text, which can hold such an address. Song ids appear only with `LOG=debug`.

**Limits**

- **R8.** At most 4 finds at once with 20 waiting, and 16 listeners. More gets `BUSY`. At most 200 connections, and one that hasn't sent its whole request after 10 seconds is closed. The first three numbers are settings.
- **R9.** One find takes at most 30 seconds, the engine's own limit. If an app hangs up and nobody else waits for that song, its search stops.
- **R10.** Equal questions at the same time share one search. Equal means the same song, `title`, `artist` and `durationMs`, so an app that leaves out the title always gets exactly the upload it asked for. A found song is kept in memory until shortly before YouTube's address runs out, at most 200 songs.
- **R11.** For each listener the server holds at most two pieces of audio, 1 MB together, and fetches more only as the listener takes it. A listener that takes nothing for 5 minutes is let go; the player goes on with a `Range` request.
- **R12.** The engine's route `web-music` stays off here. It starts a script program that may take hundreds of megabytes, and its audio is refused anyway.

**Running**

- **R13.** One program, one container, no database and no helper programs. When told to stop, it refuses new requests and is gone within 5 seconds.
- **R14.** A crash on one song gives that request `NO_PLAYABLE_STREAM`, and the rest goes on. If the program itself crashes, Docker starts it again.
- **R15.** It starts without internet, and works once the connection is there.

## In Docker

- A `Dockerfile` and a `compose.yaml` in the folder `server/`, which build with the whole repository at hand, since they need `engine/` too. A `.dockerignore` keeps everything else out. In `server/`, `docker compose up -d --build` builds and starts it on any Linux server with Docker, on Intel/AMD (amd64) and ARM (arm64).
- The image holds the program and the certificates it needs to check YouTube's identity, and nothing else that isn't needed to run it. Its limit is in the table below.
- It runs as an ordinary user without extra rights, with a read-only file system apart from `/data`, which is a volume and survives an update.
- Inside the container the program always listens on port 7411. Docker decides who reaches it, and opens ports past many Linux firewalls. So `compose.yaml` opens the port only to the server itself, unless `LISTEN` in the file `.env` holds another address, such as the server's own on the home network. It needs Docker 28 or newer: with older ones, other devices nearby could sometimes reach such a port.
- The program's settings are environment variables, all with a sensible value already: `MAX_FINDS`, `MAX_WAITING`, `MAX_LISTENERS`, `LOG`. A wrong value stops the start with one clear line.
- It starts again by itself after a crash or a restart of the server, unless the user stopped it.
- The log goes to Docker, with a limit on its size.
- Updating: get the new version, run the same command again. When YouTube changes something, this is the one place to update.
- The image isn't published. Publishing it would mean sharing the source too (GPL-3.0), and needs the user's yes.

**On the user's own server, WSL.** Decided by the user on 28 December 2026: it runs on their Windows PC, in WSL's Ubuntu (amd64). Nothing in the program changes for that. What it means:

- It works only while that PC is on and Ubuntu is running. Windows may stop Ubuntu when nothing uses it, so what keeps it running is part of setting it up, and C18 is also checked after a restart of Windows.
- Apps on the same PC reach it at `localhost`. For other devices, `LISTEN` alone isn't enough: Windows has to pass the port on from the home network to WSL, and its firewall has to allow it. Those are changes to the user's Windows settings, so they are made only with their yes, when a second device needs the server. Until then, the second half of C17 is checked and the first half waits.
- Its requests leave over the PC's connection, VPN included.

## How apps use it

- **A1. Music Galaxy** has the engine inside as well. With a server filled in, it asks the server first. If there is no answer within 3 seconds, or an error comes back, it uses its own engine for that song. After no answer, `NETWORK` or `NOT_ALLOWED` it leaves the server alone for a minute. So a server that is off never stops the music. After `NOT_ALLOWED` it also says that the key is wrong.
- **A2.** If the server disappears during a song, the app's own engine goes on at the same byte if it gets the same file, and otherwise at the same second.
- **A3.** The app needs a place for the server's address and key. The design has none yet, so it joins the gaps in step 3 of the plan.
- **A4.** If Music Galaxy's window turns out to be a web page (Tauri), its Rust side talks to the server, not the page. So the server needs no rules for web pages.
- **A5. Timbre** can use Q1 and Q2 without being rewritten in Rust, but needs a change of its own, which is decided in the Timbre project. The same goes for its phone app.

## Small and efficient, in numbers

Measured on the user's server, in Docker, with the 200 songs of `engine/songs.txt` and `engine/songs-known.txt`. What the limits rest on: the engine as a program used 16 MB after ten songs and typically took 0.20 s to the first audio, both on the user's Windows computer.

| ID | What | Limit |
| --- | --- | --- |
| N1 | Memory of the program after ten songs, nobody listening | 30 MB |
| N2 | Memory with 8 listeners | 60 MB |
| N3 | Processor while nobody listens, over 10 minutes | under 0.5% of one core |
| N4 | Image size | 50 MB |
| N5 | From the start of Q1 to the first audio at an app on the home network, typically | 0.3 s |
| N6 | The same, but from the start of Q2, for a song found before its turn | 0.2 s |
| N7 | From starting the program to answering Q4 | 1 s |

## Checks

First, before anything is built:

- **C0.** The engine's own song test, in Docker on the user's server, plays at least 195 of those 200 songs. It played all 200 on their computer. This shows whether YouTube blocks the server, which is much likelier at a rented one. **If it fails, stop:** the server then has to stand at home, or the plan changes. **Passed on 28 December 2026:** 200 of 200, in Docker in the user's WSL, typically 0.20 to 0.22 s per song. 17 came from another upload.

Then, against a made-up YouTube and without internet, in the project's own check:

- **C1.** Q1 gives every field above, for a song, a replaced song, and one without length or loudness. Q3 gives its fields with the right numbers, and Q4 nothing more than it should.
- **C2.** The audio that arrives is byte for byte the same: whole, from the middle, the last byte, and in many small parts. A small part doesn't fetch a whole piece from YouTube. `HEAD` gives the same headers without audio.
- **C3.** A route that fails halfway doesn't change a byte. When only another file is left, the connection ends early and the next request gives `FILE_CHANGED`.
- **C4.** Every error E1 to E10 comes with its word and number, and 404, 405 and 416 with their headers.
- **C5.** Refused: no key, a wrong key, a removed key, and a ticket for another song, for another file, too old, or changed by one character. After K4, new requests and playing audio both stop within 5 seconds.
- **C6.** K2 to K5 do what the table says, also for a name that is taken or doesn't exist. Without any key, only Q4 answers. A wrong setting stops the start with one line.
- **C7.** Ten equal questions make one search. It stops when all ten hang up, and not before. The same song without `title` never gets another upload, also right after a question with it.
- **C8.** One request too many gives `BUSY`, for finds and for listeners, and there is room again afterwards.
- **C9.** A slow listener, one that stops taking audio, and one that hangs up never make the server hold more than R11 says.
- **C10.** Damaged files in `/data`, a full disk and a read-only `/data` don't crash it. A damaged keys file lets nobody in.
- **C11.** After requests of every kind, failed ones too and with an address in the engine's error text, neither the log nor any answer holds a key, an address at YouTube or an IP address, and the log holds no ticket. K2 is the only place that shows a key.
- **C12.** Hostile input: very long addresses and headers, odd characters, `..` in the path, and hundreds of connections that send nothing. Ten seconds later it answers others again.
- **C13.** A crash inside one search doesn't disturb another song that is playing. When told to stop, it is gone within 5 seconds, also while songs play.

Last, on the user's server, with real songs:

- **C14.** One command starts it from a fresh copy of the repository and an empty `/data`, and it runs as an ordinary user with a read-only file system.
- **C15.** N1 to N7 hold, and at least 195 of the 200 songs play through it.
- **C16.** 15 whole songs come through complete, and two devices play different songs at once for ten minutes without a gap.
- **C17.** With its port opened to the home network it can be reached there with a key. Out of the box it can't be reached from another device.
- **C18.** After `docker compose restart` and after an update, the keys still work, and a song that was playing goes on.
- **C19.** Without internet it starts, says `NETWORK`, and plays again within a minute after the connection returns.
- **C20.** It builds and starts on amd64 and on arm64.
- **C21.** After a week of the user's own use, it uses no more memory than N1 and N2 allow and hasn't restarted by itself.

A1 and A2 are checked with feature 1 of Music Galaxy: switch the server off before a song and during one, and the music goes on.

## How it is built

- In a folder of its own, `server/`, which uses `engine/` as it is. The engine keeps knowing nothing about the server.
- **Allowed by the user with this spec:**
  - Packages the server uses directly: `hyper` with its helpers `hyper-util` and `http-body-util` for HTTP, `ring` for signing, `tokio` and `serde_json`. The engine already brings all of them in. One small new one comes along with `hyper`: `httpdate`.
  - One more line in `scripts/check.sh`, which runs the server's tests.
- Two things the engine lacks today, to be added there after its current speed work:
  - **G1.** Reading from one byte to another, and handing the bytes over as they arrive. It now always fetches 512 KB and gives it only when complete, which costs time at the start of a song. C2, N5 and N6 depend on it.
  - **G2.** A way to run it against a made-up YouTube from another folder. C2 and C3 depend on it.

Building order, each step working by itself: C0; then Q1, Q2 and Q4 with keys; then limits, sharing searches and status; then Docker; then the checks on the server.

## Still open

1. **Which other devices should reach it, and from where?** It decides whether Windows has to pass the port on, and whether a VPN into the home is needed. Not needed for building.

## Risks

- YouTube can change and break it, and this use goes against its terms, as with the engine itself. More devices behind one connection also means more requests from one address, which R8 and R10 keep down.
- When the server and an app are on different connections, YouTube may offer them different songs. A1 covers that: the app tries its own engine too.
