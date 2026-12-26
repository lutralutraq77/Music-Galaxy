# Lessons for this project

- Testing movement frame by frame: `page.clock.install()` alone lets real time leak in, so frames are uneven and smooth movement looks jerky. Also call `page.clock.pauseAt()` and then `page.clock.runFor(16)` for each frame. See `tests/browser/names.test.js`. (2026-12)
- Looking for a word on the page's canvas by its font breaks when the font changes. Look at the text itself. See `tests/browser/names.test.js`. (2026-12)
- The player is hidden when the page opens, so a browser test waits for `#wave`, not for the song in `.card`. (2026-12)
- A new map moves everyone: check the place of the name "Uncharted" in `mockup/sky.js` and the artists named in `tests/browser/uncharted.test.js`. (2026-12)
- Wikimedia Commons refuses most picture downloads (error 429, "robot policy") from a shared cloud address, with or without a contact in the script's name. What works: only its standard sizes (250, 330, 500, 960 pixels wide), one file every 20 seconds, trying again for some minutes. Authors and licences are on its ordinary web pages. Ask the user before giving a contact. (2026-12)
- Pushing overlapping things apart afresh for every frame makes them swap sides in one go when the galaxy turns. Carry on from the last frame's push instead. See `pins()` in `mockup/cloud.js`; `tests/browser/pictures.test.js` catches it. (2026-12)
- YouTube tests from the cloud: requests leave from several shared addresses, and YouTube refuses some of them for one app and not for another ("not a bot"). One run can score 0 of 99 and the next 6 of 6. Start every engine afresh each ten songs, as `engine/src/bin/song-test.rs` does, and don't trust a score of nearly all or nearly nothing from one start. (2026-12)
- Only one version of `rquickjs` fits in a Rust program that uses RustyPipe: a second one fails to link with "duplicate symbol". Stay on RustyPipe's version (0.9) in `engine/Cargo.toml`. (2026-12)
