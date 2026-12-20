#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
RATTLE_ROOT=${RATTLE_ROOT:-"$HOME/.cache/rattle-json/rattle"}
COMPILER="$RATTLE_ROOT/rattle/build/rattle"
now_ns() {
    node -e 'process.stdout.write(String(process.hrtime.bigint()))'
}

build_started=$(now_ns)

if [ ! -x "$COMPILER" ]; then
    printf 'Missing proved-toolchain compiler: %s\nRun scripts/bootstrap-rattle.sh first.\n' "$COMPILER" >&2
    exit 1
fi

mkdir -p "$ROOT/third_party" "$ROOT/dist" "$ROOT/artifacts"
if [ ! -L "$ROOT/third_party/rattle" ]; then
    ln -s /src/rattle "$ROOT/third_party/rattle"
fi

run_and_log() {
    log=$1
    shift
    if "$@" > "$log" 2>&1; then
        status=0
    else
        status=$?
    fi
    cat "$log"
    return "$status"
}

run_and_log "$ROOT/artifacts/build-image.log" \
    docker build --platform linux/amd64 -f "$ROOT/Dockerfile.build" -t rattle-json-build "$ROOT"
image_finished=$(now_ns)
printf 'build_image_seconds=%s\n' "$(((image_finished - build_started) / 1000000000))" | tee -a "$ROOT/artifacts/build-image.log"

run_and_log "$ROOT/artifacts/proved-build.log" \
    docker run --rm --platform linux/amd64 --cpus "${BUILD_CPUS:-12}" --memory "${BUILD_MEMORY:-16g}" \
        -v "$RATTLE_ROOT:/src/rattle:ro" \
        -v "$ROOT:/src/rattle-json" \
        -v rattle-json-bazelisk:/root/.cache/bazelisk \
        -v "${BAZEL_VOLUME:-rattle-json-bazel-final}:/root/.cache/bazel" \
        -w /src/rattle-json \
        rattle-json-build \
        bash -lc 'set -euo pipefail; started=$(python3 -c "import time; print(time.monotonic_ns())"); bazel build //:rattle_json; finished=$(python3 -c "import time; print(time.monotonic_ns())"); printf "proved_build_seconds=%s\n" "$(((finished - started) / 1000000000))"; mkdir -p dist; rm -f dist/rattle_json; cp bazel-bin/rattle_json dist/rattle_json; find bazel-bin -maxdepth 2 -type f -name "rattle_json.verdict*" -exec cp {} dist/ \;'

build_finished=$(now_ns)
{
    printf 'build_image_seconds=%s\n' "$(((image_finished - build_started) / 1000000000))"
    printf 'total_build_script_seconds=%s\n' "$(((build_finished - build_started) / 1000000000))"
} | tee "$ROOT/artifacts/build-summary.log"
printf 'Proved binary: %s\n' "$ROOT/dist/rattle_json"
