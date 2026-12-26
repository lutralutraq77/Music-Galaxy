# Lessons for this project

- Testing movement frame by frame: `page.clock.install()` alone lets real time leak in, so frames are uneven and smooth movement looks jerky. Also call `page.clock.pauseAt()` and then `page.clock.runFor(16)` for each frame. See `tests/browser/names.test.js`. (2026-12)
- Looking for a word on the page's canvas by its font breaks when the font changes. Look at the text itself. See `tests/browser/names.test.js`. (2026-12)
- The player is hidden when the page opens, so a browser test waits for `#wave`, not for the song in `.card`. (2026-12)
- A new map moves everyone: check the place of the name "Uncharted" in `mockup/sky.js` and the artists named in `tests/browser/uncharted.test.js`. (2026-12)
- Wikimedia Commons refuses most picture downloads (error 429, "robot policy") from a shared cloud address, with or without a contact in the script's name. What works: only its standard sizes (250, 330, 500, 960 pixels wide), one file every 20 seconds, trying again for some minutes. Authors and licences are on its ordinary web pages. Ask the user before giving a contact. (2026-12)
- Pushing overlapping things apart afresh for every frame makes them swap sides in one go when the galaxy turns. Carry on from the last frame's push instead. See `pins()` in `mockup/cloud.js`; `tests/browser/pictures.test.js` catches it. (2026-12)
- Slow frames came from the see-through full-screen canvases over the dots (about 7 ms each at 1920×1080 without a graphics chip, even when nearly empty) and from `strokeText` around names, not from the dots or the page's own code. Before speeding something up, hide one layer at a time and time the frames. See `tick()` and `edged()` in `mockup/sky.js`. (2026-12)
