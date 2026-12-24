#!/usr/bin/env bash
# The one check for this project. Exit 0 means everything passed.
# Used by: you, Claude's Stop hook (.claude/settings.json) and CI (.github/workflows/checks.yml).
set -euo pipefail
cd "$(dirname "$0")/.."

# Every script of the mockup is valid JavaScript
for f in mockup/*.js; do node --check "$f"; done

# Tests that need nothing but Node
node --test tests/*.test.js

# Tests in a real browser. They need Playwright, which this project doesn't install for you
if node -e "require('playwright')" 2>/dev/null; then
  node --test tests/browser/*.test.js
else
  echo "NOT RUN: the browser tests in tests/browser, because Playwright isn't installed here"
fi

echo "All checks passed"
