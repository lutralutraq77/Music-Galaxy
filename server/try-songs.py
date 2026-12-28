#!/usr/bin/env python3
"""Plays real songs through the engine server and measures it against the limits in docs/spec.md.

  python3 try-songs.py KEY songs     N1, N2, N5, N6, C15 and the 15 whole songs of C16 (some minutes)
  python3 try-songs.py KEY together  the ten minutes of C16: two devices at once, at playing speed
  python3 try-songs.py KEY idle      N3: ten minutes of doing nothing. Needs to run where Docker does

Keeps no music and shows no addresses.
"""
import http.client, json, re, socket, subprocess, sys, threading, time, urllib.parse
from pathlib import Path

HOST = ("127.0.0.1", 7411)
LISTS = Path(__file__).resolve().parent.parent / "engine"
key, what = sys.argv[1], sys.argv[2]


def ask(path, headers=None):
    connection = http.client.HTTPConnection(*HOST, timeout=60)
    connection.request("GET", path, headers=headers or {})
    return connection, connection.getresponse()


def with_key(path):
    connection, reply = ask(path, {"Authorization": f"Bearer {key}"})
    answer = json.loads(reply.read())
    connection.close()
    return reply.status, answer


def songs():
    for name in ("songs.txt", "songs-known.txt"):
        for line in (LISTS / name).read_text(encoding="utf-8").splitlines():
            found = re.fullmatch(r"(.+?) - (.+) \[.*\] (\d+)s (\S{11})", line.strip())
            if found and not line.startswith("#"):
                artist, title, seconds, video = found.groups()
                yield video, urllib.parse.urlencode({"title": title, "artist": artist, "durationMs": int(seconds) * 1000})


def find(song):
    return with_key(f"/v1/songs/{song[0]}?{song[1]}")


def first_audio(path, last):
    started = time.monotonic()
    connection, reply = ask(path, {"Range": f"bytes=0-{last}"})
    first = reply.read(1000)
    took = time.monotonic() - started
    rest = reply.read()
    connection.close()
    return reply.status, took, len(first) + len(rest)


def trickle(answer, stop):
    connection = http.client.HTTPConnection(*HOST, timeout=60)
    connection.connect()
    # Little room on this side, so that the song waits at the server
    connection.sock.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 16384)
    connection.request("GET", answer["audio"])
    reply = connection.getresponse()
    while not stop.is_set() and reply.read(8192):
        time.sleep(0.5)
    connection.close()


def spread(times):
    times = sorted(times)
    pick = lambda part: f"{times[int(part * (len(times) - 1))] * 1000:.0f} ms"
    return f"typically {pick(0.5)}, one in ten over {pick(0.9)}, slowest {pick(1)}"


def memory():
    return with_key("/v1/status")[1]["memoryBytes"] / 1e6


def try_songs():
    every = list(songs())
    print(f"{len(every)} songs in the lists")
    starts, found, refused = [], [], []
    for number, song in enumerate(every):
        started = time.monotonic()
        status, answer = find(song)
        finding = time.monotonic() - started
        if status == 200:
            status, took, size = first_audio(answer["audio"], 99_999)
            if status == 206 and size == min(100_000, answer["contentLength"]):
                starts.append(finding + took)
                found.append(answer)
                if number == 9:
                    print(f"N1 memory after ten songs: {memory():.1f} MB (limit 30)")
                continue
        refused.append(f"{song[0]} {status} {answer.get('error', '')}")
    print(f"C15 played: {len(found)} of {len(every)} (at least 195)")
    for line in refused:
        print("   not:", line)
    print("Other uploads:", sum("substitute" in answer for answer in found))
    print("N5 from asking to first audio:", spread(starts), "(limit 300 ms)")

    print("N6 when found before:", spread([first_audio(answer["audio"], 999)[1] for answer in found[::4]]), "(limit 200 ms)")

    whole, sizes = 0, 0
    for answer in found[:15]:
        connection, reply = ask(answer["audio"])
        size = 0
        while piece := reply.read(65536):
            size += len(piece)
        connection.close()
        whole += size == answer["contentLength"]
        sizes += size
    print(f"C16 whole songs that came complete: {whole} of 15, {sizes / 1e6:.0f} MB")

    # Eight long songs at the speed of the music. A short one would be sent at once and leave nobody listening
    stop, most, used = threading.Event(), 0, 0
    listening = [threading.Thread(target=trickle, args=(answer, stop)) for answer in sorted(found, key=lambda answer: -answer["contentLength"])[:8]]
    for listener in listening:
        listener.start()
    for _ in range(20):
        time.sleep(0.5)
        now = with_key("/v1/status")[1]["listeners"]
        if now >= most:
            most, used = now, max(used if now == most else 0, memory())
    stop.set()
    for listener in listening:
        listener.join()
    print(f"N2 memory with {most} listeners: {used:.1f} MB (limit 60)")
    time.sleep(1)
    print(f"Memory afterwards: {memory():.1f} MB")


def play(name, queue, until, gaps):
    """Takes audio as a player does: at the speed of the music, with ten seconds in hand."""
    while time.monotonic() < until:
        status, answer = find(queue.pop(0))
        if status != 200:
            continue
        rate = answer["contentLength"] / (answer["durationMs"] / 1000)
        connection, reply = ask(answer["audio"])
        started, size = time.monotonic(), 0
        while time.monotonic() < until:
            asked = time.monotonic()
            piece = reply.read(int(rate))
            if not piece:
                if size != answer["contentLength"]:
                    gaps.append(f"{name}: a song broke off")
                break
            size += len(piece)
            if time.monotonic() - asked > 1 and size / rate < time.monotonic() - started:
                gaps.append(f"{name}: silence")
            ahead = size / rate - (time.monotonic() - started)
            if ahead > 10:
                time.sleep(ahead - 10)
        connection.close()


def together():
    every, gaps, until = list(songs()), [], time.monotonic() + 600
    players = [threading.Thread(target=play, args=(name, every[at:], until, gaps)) for name, at in (("one", 40), ("two", 140))]
    for player in players:
        player.start()
    for player in players:
        player.join()
    print("C16 two devices for ten minutes:", "no gaps" if not gaps else gaps)


def idle():
    ask = ["docker", "inspect", "engine-server-engine-1", "--format", "{{.State.Pid}}"]
    pid = subprocess.run(ask, capture_output=True, text=True, check=True).stdout.strip()
    used = lambda: sum(map(int, Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[11:15]))
    before = used()
    time.sleep(600)
    print(f"N3 processor while idle, health checks included: {(used() - before) / 600:.3f}% of a core (limit 0.5)")


{"songs": try_songs, "together": together, "idle": idle}[what]()
