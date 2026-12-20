#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
mkdir -p "$ROOT/artifacts"

now_ns() {
    node -e 'process.stdout.write(String(process.hrtime.bigint()))'
}

run_node() {
    version=$1
    command=$2
    docker run --rm --platform linux/amd64 --network none \
        -v "$ROOT:/src/rattle-json:ro" \
        -w /src/rattle-json \
        "node:$version-bookworm-slim" \
        bash -lc "$command"
}

run_and_log() {
    log=$1
    shift
    started=$(now_ns)
    if "$@" > "$log" 2>&1; then
        status=0
    else
        status=$?
    fi
    cat "$log"
    finished=$(now_ns)
    printf 'duration_seconds=%s\n' "$(((finished - started) / 1000000000))" | tee -a "$log"
    return "$status"
}

verification_started=$(now_ns)
run_and_log "$ROOT/artifacts/parser-tests.log" run_node 26.15.1 'node --test tests/*.test.js'
run_and_log "$ROOT/artifacts/test262.log" "$ROOT/scripts/test262.sh"
run_and_log "$ROOT/artifacts/json-test-suite.log" "$ROOT/scripts/json-test-suite.sh"
run_and_log "$ROOT/artifacts/differential-fuzz.log" run_node 26.15.1 'node tests/differential-fuzz.js'
run_and_log "$ROOT/artifacts/npm-audit.log" npm --prefix "$ROOT" audit

control_started=$(now_ns)
set +e
run_node 26.15.0 'node tests/cve-native-control.js' > "$ROOT/artifacts/cve-native-vulnerable.log" 2>&1
vulnerable_status=$?
set -e
control_finished=$(now_ns)
printf 'duration_seconds=%s\n' "$(((control_finished - control_started) / 1000000000))" | tee -a "$ROOT/artifacts/cve-native-vulnerable.log"
if [ "$vulnerable_status" -ne 2 ]; then
    cat "$ROOT/artifacts/cve-native-vulnerable.log"
    printf 'Expected vulnerable native control to exit 2, got %s\n' "$vulnerable_status" >&2
    exit 1
fi
cat "$ROOT/artifacts/cve-native-vulnerable.log"

run_and_log "$ROOT/artifacts/cve-native-patched.log" run_node 26.15.1 'node tests/cve-native-control.js'
run_and_log "$ROOT/artifacts/cve-rattle-on-vulnerable-node.log" run_node 26.15.0 'node tests/cve-regression.js'
run_and_log "$ROOT/artifacts/cve-rattle-on-patched-node.log" run_node 26.15.1 'node tests/cve-regression.js'
for depth in 7000 7200 20000 100000; do
    run_and_log "$ROOT/artifacts/cve-stress-$depth.log" run_node 26.15.1 "node tests/cve-regression.js $depth"
done

verification_finished=$(now_ns)
{
    printf 'All parser, differential, dependency, native-control, and replacement CVE checks passed.\n'
    printf 'total_verification_seconds=%s\n' "$(((verification_finished - verification_started) / 1000000000))"
} | tee "$ROOT/artifacts/verification-summary.log"
