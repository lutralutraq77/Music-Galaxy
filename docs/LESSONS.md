# Lessons for this project

- Testing movement frame by frame: `page.clock.install()` alone lets real time leak in, so frames are uneven and smooth movement looks jerky. Also call `page.clock.pauseAt()` and then `page.clock.runFor(16)` for each frame. See `tests/browser/names.test.js`. (2026-12)
- Looking for a word on the page's canvas by its font breaks when the font changes. Look at the text itself. See `tests/browser/names.test.js`. (2026-12)
- The player is hidden when the page opens, so a browser test waits for `#wave`, not for the song in `.card`. (2026-12)
- A new map moves everyone: check the place of the name "Uncharted" in `mockup/sky.js` and the artists named in `tests/browser/uncharted.test.js`. (2026-12)
- Wikimedia Commons refuses most picture downloads (error 429, "robot policy") from a script that doesn't say who runs it; waiting between downloads hardly helps. Its ordinary web pages do load, so read authors and licences there, and ask the user before giving a contact. (2026-12)
