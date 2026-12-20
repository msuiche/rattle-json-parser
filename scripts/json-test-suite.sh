#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
SUITE_ROOT=${JSON_TEST_SUITE:-"$HOME/.cache/rattle-json/JSONTestSuite"}
VERSION=${NODE_VERSION:-26.15.1}

docker run --rm --platform linux/amd64 --network none \
    -v "$ROOT:/src/rattle-json:ro" \
    -v "$SUITE_ROOT:/json-test-suite:ro" \
    -w /src/rattle-json \
    "node:$VERSION-bookworm-slim" \
    node tests/json-test-suite.js /json-test-suite
