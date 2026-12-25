# Lessons for this project

- Testing movement frame by frame: `page.clock.install()` alone lets real time leak in, so frames are uneven and smooth movement looks jerky. Also call `page.clock.pauseAt()` and then `page.clock.runFor(16)` for each frame. See `tests/browser/names.test.js`. (2026-12)
