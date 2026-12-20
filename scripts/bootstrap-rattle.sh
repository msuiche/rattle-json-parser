#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
RATTLE_ROOT=${RATTLE_ROOT:-"$HOME/.cache/rattle-json/rattle"}
RATTLE_COMMIT=${RATTLE_COMMIT:-3237c1496bb7566637d2bacf51c67d8c984d4e56}

if [ ! -d "$RATTLE_ROOT/.git" ]; then
    mkdir -p "$(dirname "$RATTLE_ROOT")"
    git clone https://github.com/anthropics/rattle.git "$RATTLE_ROOT"
fi
git -C "$RATTLE_ROOT" checkout "$RATTLE_COMMIT"
if [ -n "$(git -C "$RATTLE_ROOT" status --porcelain)" ]; then
    printf 'Rattle checkout has local changes; refusing to call it pinned: %s\n' "$RATTLE_ROOT" >&2
    git -C "$RATTLE_ROOT" status --short >&2
    exit 1
fi
printf 'Bootstrapping Rattle commit: '
git -C "$RATTLE_ROOT" rev-parse HEAD

docker build --platform linux/amd64 -f "$ROOT/Dockerfile.build" -t rattle-json-build "$ROOT"
docker run --rm --platform linux/amd64 --cpus "${BOOTSTRAP_CPUS:-12}" --memory "${BOOTSTRAP_MEMORY:-30g}" \
    -v "$RATTLE_ROOT:/src/rattle" \
    -v rattle-json-cargo:/usr/local/cargo \
    -v rattle-json-bazel:/root/.cache/bazel \
    -w /src/rattle/rattle \
    rattle-json-build \
    bash -lc 'set -euo pipefail; rustup toolchain install nightly-2026-08-15 --profile minimal; rustup target add x86_64-unknown-linux-musl --toolchain nightly-2026-08-15; ./bootstrap.sh'
