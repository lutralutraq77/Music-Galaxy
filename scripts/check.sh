#!/usr/bin/env bash
# The one check for this project. Exit 0 means everything passed.
# Used by: you, Claude's Stop hook (.claude/settings.json) and CI (.github/workflows/checks.yml).
set -euo pipefail
cd "$(dirname "$0")/.."

# Every script of the screens is valid JavaScript
for f in app/ui/*.js; do node --check "$f"; done

# Tests that need nothing but Node
node --test tests/*.test.js

# Tests in a real browser. They need Playwright, which this project doesn't install for you
if node -e "require('playwright')" 2>/dev/null; then
  node --test tests/browser/*.test.js
else
  echo "NOT RUN: the browser tests in tests/browser, because Playwright isn't installed here"
fi

# The playback engine's tests. They need Rust, but no internet once its packages are downloaded
if command -v cargo >/dev/null; then
  cargo test --locked --manifest-path engine/Cargo.toml
  cargo test --locked --manifest-path server/Cargo.toml
else
  echo "NOT RUN: the playback engine's tests in engine, because Rust isn't installed here"
fi

echo "All checks passed"
