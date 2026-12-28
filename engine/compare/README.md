# Other engines, for the song test

Each helper lets `song-test` ask another engine for the same songs. None of them is part of the engine. Get what they need into a folder of its own, called FOLDER here:

- **yt-dlp**: Python with `pip install yt-dlp yt-dlp-ejs`, and Deno on the `PATH`.
- **@distube/ytdl-core**: Node.js 22.22.2 or newer, and `npm install --ignore-scripts @distube/ytdl-core` in FOLDER.
- **InnerTubeX**: Java 21, Gradle 9.7 or newer and [its source](https://github.com/MetrolistGroup/innertubex) in FOLDER/innertubex-source. In a copy of `innertubex/` run `gradle install -Pinnertubex=FOLDER/innertubex-source`.

Then, with `|` between a program and its arguments:

```
song-test --no-rustypipe \
  --engine "yt-dlp=python|compare/with-yt-dlp.py" \
  --engine "yt-dlp light=python|compare/with-yt-dlp.py|light" \
  --engine "ytdl-core=node|compare/with-ytdl-core.mjs|FOLDER" \
  --engine "InnerTubeX=java|-cp|FOLDER/innertubex/build/install/*|MainKt" \
  songs.txt
```

Every engine stays running, may prepare first where it can, and is started afresh every ten songs. A helper reads `{"id":1,"videoId":"...","without":[]}` and answers with `url`, `size`, `userAgent` and `how`, or with `error`. `without` names the routes whose audio was refused.
