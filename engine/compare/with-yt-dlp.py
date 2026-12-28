"""Lets song-test ask yt-dlp for songs. It stays running, so its start isn't counted.

python with-yt-dlp.py        yt-dlp as it comes
python with-yt-dlp.py light  only its quickest route, Vision Pro, and no video lists
"""
import json
import sys
import time

from yt_dlp import YoutubeDL


class Silent:
    def debug(self, message):
        pass

    info = warning = error = debug


light = {"youtube": {"player_client": ["visionos"], "player_skip": ["configs"], "skip": ["hls", "dash"]}}
options = {"format": "bestaudio", "logger": Silent(), "extractor_args": light if "light" in sys.argv else {}}
player = YoutubeDL(options)
print(json.dumps({"ready": True}), flush=True)
for line in sys.stdin:
    question = json.loads(line)
    answer = {"id": question["id"]}
    try:
        found = player.extract_info("https://music.youtube.com/watch?v=" + question["videoId"], download=False)
        # yt-dlp says when YouTube will give the audio, and waits until then itself
        time.sleep(max(0, (found.get("available_at") or 0) - time.time()))
        answer |= {"url": found["url"], "size": found.get("filesize"), "userAgent": found["http_headers"].get("User-Agent")}
    except Exception as problem:
        answer["error"] = str(problem).replace("\n", " ")[:200]
    print(json.dumps(answer), flush=True)
