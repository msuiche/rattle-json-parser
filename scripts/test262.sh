#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
TEST262_ROOT=${TEST262_ROOT:-"$HOME/.cache/rattle-json/test262"}
VERSION=${NODE_VERSION:-26.15.1}

docker run --rm --platform linux/amd64 --network none \
    -v "$ROOT:/src/rattle-json:ro" \
    -v "$TEST262_ROOT:/test262:ro" \
    -w /src/rattle-json \
    "node:$VERSION-bookworm-slim" \
    node tests/test262-runner.js /test262
