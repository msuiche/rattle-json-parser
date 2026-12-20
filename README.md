# Rattle JSON Parser

A synchronous Node.js `JSON.parse(text, reviver)` implementation backed by an isolated, iterative parser written in Anthropic Rattle. The parser never calls V8's native `JSON.parse`, never shares a heap with Node.js, and is built by a Bazel target that does not permit proofs to be skipped.

The immediate motivation is **CVE-2026-143945**, a use-after-free in V8's iterative JSON parser. This repository tests the exact public malformed-input trigger on vulnerable and patched Node.js releases and checks process state after the expected `SyntaxError`.

> **Status:** research implementation, not a reason to delay security updates. Upgrade Node.js 26.0.0–26.15.0 to **26.15.1 or later**. Node.js 27 alpha releases through `27.0.0-alpha.0.3.0` are also affected; upgrade to `27.0.0-alpha.0.4.0` or later. Node.js 22 and 24 are not affected by this CVE. Replacing one parse call does not protect frameworks, dependencies, or application code that still call native `JSON.parse`.

![Architecture: untrusted JSON crosses a process boundary into the Rattle parser and returns as a binary AST without native JSON.parse](docs/architecture.svg)

## What is implemented

- A whole-document JSON parser in `src/main.rs`, written in Rattle's Rust dialect.
- An explicit heap-allocated continuation stack. JSON nesting does not control the native call stack.
- Input and output strings represented as exact UTF-16 code units, including lone surrogates.
- JSON number grammar checked by the Rattle parser; ECMAScript `Number` conversion performed by JavaScript, preserving binary64 rounding and negative zero.
- A flat, length-prefixed binary value protocol instead of serializing the result back to JSON.
- A synchronous Node.js API with `ToString`, ordinary objects and arrays, duplicate-key handling, safe `__proto__` properties, revivers, and reviver `context.source`.
- Iterative JavaScript value materialization for deeply nested input without a reviver.
- No production npm dependencies and no native-parser fallback, including when the sidecar is missing, crashes, or returns malformed output.
- Official Test262, JSONTestSuite, deterministic differential, deep-nesting, protocol, and CVE regression tests.

## The CVE and the regression test

The public trigger is:

```js
const depth = 10000;
const malformed = '[1,\n'.repeat(depth) + '1]';
```

The document is malformed because it leaves 9,999 arrays unclosed. Vulnerable V8 versions throw the expected `SyntaxError` but tear down parser continuation handle scopes incorrectly. Later operations can then observe corrupted memory. The public demonstration uses `split()` on the same string; on vulnerable Node.js it can return a string instead of an array.

This repository uses four controls:

| Runtime | Parse operation | Required post-error state | Result on this checkout |
| --- | --- | --- | --- |
| Node.js 26.15.0 | Native V8 `JSON.parse` | Detect the public type confusion | `VULNERABLE`: `split()` returned a string of length 3 |
| Node.js 26.15.1 | Native V8 `JSON.parse` | Array of 10,001 strings | Clean |
| Node.js 26.15.0 | Rattle-backed `parse` | Array of 10,001 strings; 2,000 heap allocations survive | Clean |
| Node.js 26.15.1 | Rattle-backed `parse` | Array of 10,001 strings; 2,000 heap allocations survive | Clean |

Running the replacement on **26.15.0** is important: the clean result comes from replacing the parsing path, not from receiving the V8 security patch.

The regression also replaces `JSON.parse` with a throwing trap **before loading the wrapper**. A captured native fallback would fail the test rather than pass silently.

### Why this addresses the vulnerability class

The V8 bug involved manual continuation lifetime management on early syntax-error returns. This implementation uses a different structure:

1. `Vec<Frame>` owns every continuation until it is popped or the whole parser is dropped.
2. Arrays, objects, strings, and output buffers use linear storage rather than V8 handles.
3. A malformed document discards partial output and returns a one-byte syntax status.
4. Node.js throws before decoding partial output or invoking a reviver.
5. The parser executes in another process, so a parser-native memory error would not directly corrupt the Node.js heap.
6. The release target is configured to require Rattle's memory-safety proof rather than `proved = False`.

The process boundary and the formal memory-safety claim address different risks. Neither is reduced to “the fuzzer did not crash.”

## Verification coverage

All checks in the final `scripts/verify.sh` run were executed against the Rattle-built `dist/rattle_json`. Larger explicitly labeled differential stress runs used the same parser state machine through a temporary host-I/O shim; that shim is not part of the repository and is not presented as proof evidence. The final clean Rattle build completed **59 actions successfully**, with no axiom diagnostics in the proof log, and produced a static x86-64 ELF PIE executable.

| Check | Coverage |
| --- | --- |
| Clean Rattle proof build | Passed: 59 actions; `dist/rattle_json` SHA-256 `c516df5c28c6faecf7ccba15d4f55def8681431f82a6a9c414827e783190f6e5` |
| Incremental Rattle proof build | Passed: 58 action-cache hits, one internal action, 29 seconds |
| Node integration tests | 13/13 passed against the Rattle-built binary |
| Test262 | 154 successful executions over all 77 files in `test/built-ins/JSON/parse`, in default and strict modes |
| JSONTestSuite | 95 required-accept, 188 required-reject, and 35 implementation-defined cases |
| Differential testing, standard run | 100 valid documents, 450 replacement/insertion/deletion/truncation/deep cases, and 15 numeric edge cases |
| Differential testing, extended run | 1,000 valid documents and 4,438 mutated/deep cases, plus numeric edges |
| Differential testing, stress run | 10,000 valid documents and 44,222 mutated/deep cases, plus numeric edges |
| CVE-shaped stress | Depths 7,000, 7,200, 10,000, 20,000, and 100,000, each followed by string reuse and heap churn |
| Protocol robustness | Truncation, missing values, invalid numbers, invalid spans, odd UTF-16 lengths, and trailing syntax-status data |
| Dependency audit | Zero npm production dependencies; zero advisories in the final dependency tree |
| Independent review | Three read-only security reviews, with reported findings fixed and one deletion-semantics false positive disproved against native V8 and Test262 |

Formal verification and test verification answer different questions:

- **Rattle's proof:** memory safety and absence of undefined behavior for the verified executable, subject to Rattle's documented trusted base.
- **Conformance and differential tests:** evidence that the implementation accepts, rejects, and constructs values like ECMAScript `JSON.parse`.
- **CVE regression:** evidence that the exact malformed input does not reproduce the public post-error corruption symptom through the replacement path.

This repository does **not** claim a complete functional-correctness proof of the JSON grammar, JavaScript object materialization, or arbitrary reviver execution.

## Practical cost and scope

### Implementation size

Measured on this checkout:

| Component | Lines |
| --- | ---: |
| Rattle parser and sidecar I/O | 412 |
| Node.js protocol, materialization, API, and reviver | 260 |
| Tests and official-corpus runners, including protocol fixtures | 520 |
| Build and verification scripts/configuration | 206 |
| Architecture SVG | 83 |
| **Total** | **1,481** |

There are no handwritten `unsafe` blocks in the parser and no runtime npm packages. The test corpus is fetched separately rather than vendored.

### Build and verification effort

Rattle currently supports x86-64 Linux and its compiler must be bootstrapped before an external project can build. Upstream documents a four-to-six-hour full bootstrap on a 12-core x86-64 machine with 32 GiB RAM. This checkout was built in an amd64 Linux container on an Arm64 macOS host, so emulation affects the timings.

The observed bootstrap expands its `MIR: 2679 batches` phase into more than 60,000 per-function artifacts, so the top-level log is not a percentage indicator. The default 30 GiB container setting allows approximately seven concurrent jobs at the bootstrap's 4 GiB-per-job budget. On a machine with enough memory, increasing `BOOTSTRAP_MEMORY` permits more parallelism; increasing CPUs alone does not change that calculation.

Measured on the Arm64 macOS host with an amd64 Linux container:

| Operation | Measured time |
| --- | ---: |
| Full five-stage Rattle bootstrap | 21,759 seconds (**6h 2m 39s**) |
| Stage-zero Cargo build within bootstrap | 731 seconds (**12m 11s**) |
| Clean project proof build | 3,635 seconds (**60m 35s**) |
| Repeat proof build using cache | 29 seconds |
| Final integration suite | 5 seconds |
| Final Test262 suite | 91 seconds |
| Final JSONTestSuite | 17 seconds |
| Final standard differential suite | 30 seconds |
| Entire final verification script | 150 seconds (**2m 30s**) |

The clean project build completed 59 actions; the repeat build had 58 action-cache hits and one internal action. Full compiler stages 4 and 5 were byte-identical, as required by Rattle's self-hosting check. The compiler's SHA-256 is `f33002fbf311d44a0c1d4df229dbcbed5bdb06e401a992fb12f615fdc35747e0`.

Build and verification timings use monotonic clocks so host wall-clock adjustments cannot inflate execution time. These measurements are evidence about practicality, not universal estimates. Native x86-64 hardware, cache state, CPU allocation, and AnTT/Bazel cache cleanliness can change them substantially. Build logs and machine-readable summaries are included under `artifacts/`.

### Parse-time overhead

A microbenchmark using a 1,589-byte representative document and 30 iterations measured the **Rattle-built binary** on Node.js 26.15.1 in the same emulated environment:

| Path | Mean time per parse |
| --- | ---: |
| Native `JSON.parse` | 0.00974 ms |
| Rattle-built isolated parser | 61.09 ms |
| Ratio | approximately **6,269× slower** |

For comparison, the earlier native host-shim measurement was 2.790 ms per parse. The Rattle-built measurement includes process creation, emulation, IPC, parsing, and JavaScript materialization; it is not a measurement of the parser loop alone. Native x86-64 performance was not measured.

This implementation favors a clear security boundary over throughput. `spawnSync` starts a process for every call and blocks the JavaScript thread. A persistent sidecar with a synchronous shared-memory/worker bridge would be needed for production throughput, but that additional concurrency is deliberately not hidden inside this research implementation. At the measured cost, this implementation is a research proof of concept, not a practical high-throughput replacement.

Run the benchmark with:

```sh
RATTLE_JSON_BIN="$PWD/dist/rattle_json" node tests/benchmark.js
```

## Requirements

For building:

- Docker with amd64 emulation on a non-amd64 host.
- x86-64 Linux with AVX2 for native execution.
- At least 16 GiB RAM for project builds; upstream recommends 32 GiB and about 10 GB disk for compiler bootstrapping.
- Network access for the initial toolchain and corpus downloads.

For use after building:

- Node.js 22 or later.
- The `dist/rattle_json` x86-64 Linux executable, or set `RATTLE_JSON_BIN` to another build of the same parser.
- An amd64 Linux environment or compatible emulation.

## Build

Clone the repository, then bootstrap the pinned Rattle compiler once:

```sh
git clone https://github.com/msuiche/rattle-json-parser.git
cd rattle-json-parser
./scripts/bootstrap-rattle.sh
```

By default the toolchain is stored at `$HOME/.cache/rattle-json/rattle`. Override locations and resources if needed:

```sh
export RATTLE_ROOT=/path/to/rattle
BOOTSTRAP_CPUS=12 \
BOOTSTRAP_MEMORY=30g \
./scripts/bootstrap-rattle.sh
```

Build the parser with proofs enabled:

```sh
./scripts/build.sh
```

The output is:

```text
dist/rattle_json
```

The build rule has no `proved = False` release path. `scripts/build.sh` also copies any `rattle_json.verdict*` evidence produced by Bazel into `dist/`.

## Node.js API

```js
const { parse } = require('./node');

const value = parse('{"nested":[1,true,null,"text"]}');
console.log(value.nested[1]); // true

const revived = parse('{"amount":1e2}', (key, value, context) => {
  if (key === 'amount') return context.source;
  return value;
});
console.log(revived.amount); // "1e2"
```

The function has the same name and arity as native `JSON.parse`, is not constructible, throws `SyntaxError` for malformed JSON, throws `TypeError` for direct `Symbol` input, and preserves lone UTF-16 surrogates and negative zero.

Set an explicit parser path when needed:

```sh
RATTLE_JSON_BIN=/path/to/rattle_json node application.js
```

No fallback to native `JSON.parse` occurs if this path is invalid.

## Run test verification after a proved build

`scripts/verify.sh` runs tests only; it does not build the parser or establish proof provenance. Run `./scripts/build.sh` successfully first so `dist/rattle_json` is the Rattle-built executable. The verification script includes the dependency audit and all listed CVE stress depths. Extended differential runs are separate commands shown below.

Fetch the two independent suites once:

```sh
mkdir -p "$HOME/.cache/rattle-json"

git clone --depth 1 --filter=blob:none --sparse \
  https://github.com/tc39/test262.git \
  "$HOME/.cache/rattle-json/test262"
git -C "$HOME/.cache/rattle-json/test262" sparse-checkout set \
  test/built-ins/JSON/parse harness
git -C "$HOME/.cache/rattle-json/test262" fetch --depth 1 origin \
  2d7b22ad527737bf5017469aacffb5fa7ba19c60
git -C "$HOME/.cache/rattle-json/test262" checkout --detach FETCH_HEAD

git clone --depth 1 \
  https://github.com/nst/JSONTestSuite.git \
  "$HOME/.cache/rattle-json/JSONTestSuite"
git -C "$HOME/.cache/rattle-json/JSONTestSuite" fetch --depth 1 origin \
  1ef36fa01286573e846ac449e8683f8833c5b26a
git -C "$HOME/.cache/rattle-json/JSONTestSuite" checkout --detach FETCH_HEAD
```

Then run:

```sh
./scripts/verify.sh
```

The script uses network-isolated containers for all test execution and writes logs under `artifacts/`:

```text
artifacts/bootstrap-summary.log
artifacts/build-image.log
artifacts/proved-build.log
artifacts/proved-build-clean.log
artifacts/proved-build-incremental.log
artifacts/build-summary.log
artifacts/build-summary-incremental.log
artifacts/benchmark.log
artifacts/parser-tests.log
artifacts/test262.log
artifacts/json-test-suite.log
artifacts/differential-fuzz.log
artifacts/npm-audit.log
artifacts/cve-native-vulnerable.log
artifacts/cve-native-patched.log
artifacts/cve-rattle-on-vulnerable-node.log
artifacts/cve-rattle-on-patched-node.log
artifacts/cve-stress-*.log
artifacts/verification-summary.log
```

The vulnerable native control is expected to exit with status 2 after printing `VULNERABLE`. Every other check must pass. A failing command cannot be hidden by a successful `tee` pipeline.

Individual checks are also available:

```sh
npm test
npm run test:fuzz
./scripts/test262.sh
./scripts/json-test-suite.sh

# The exact replacement regression on vulnerable Node.js:
docker run --rm --platform linux/amd64 --network none \
  -v "$PWD:/work:ro" -w /work \
  node:26.15.0-bookworm-slim \
  node tests/cve-regression.js 10000

# Increase deterministic differential coverage:
FUZZ_ITERATIONS=1000 node tests/differential-fuzz.js
```

## Binary protocol

The sidecar consumes one complete stdin stream containing little-endian UTF-16 code units. Odd byte lengths are rejected.

A successful response starts with status `0`, followed by a binary value stream. A syntax error is exactly one byte with value `1`. Process/I/O failure exits nonzero. The Node wrapper rejects unknown statuses, trailing syntax-status bytes, truncated fields, invalid spans, malformed number payloads, odd UTF-16 lengths, missing object values, extra roots, and unclosed containers.

| Tag | Meaning | Payload after tag |
| ---: | --- | --- |
| 0 | `null` | `u32 start`, `u32 end` |
| 1 | `false` | `u32 start`, `u32 end` |
| 2 | `true` | `u32 start`, `u32 end` |
| 3 | Number | Span, `u32 sourceByteLength`, ASCII JSON number source |
| 4 | String | Span, `u32 utf16ByteLength`, UTF-16LE code units |
| 5 | Array start | None; values follow until tag 7 |
| 6 | Object start | None; key/value pairs follow until tag 7 |
| 7 | Container end | None |
| 8 | Object key | `u32 utf16ByteLength`, UTF-16LE code units |

Source offsets refer to UTF-16 code-unit indices in the original JavaScript string. They provide `context.source` for unmodified primitive values during reviver calls.

## Additional defects found during this work

The CVE review did not find a second memory-corruption vulnerability in this parser. It did find implementation and test defects that a happy-path demonstration would have missed:

| Area | Defect | Resolution |
| --- | --- | --- |
| Parser states | Opening a container incorrectly cleared “value expected,” rejecting nonempty containers and objects | Continue immediately after pushing the frame; nested-container tests added |
| Rattle frontend | `.rs` already selects the Rust dialect, so the explicit dialect attribute was rejected | Removed the redundant attribute and rebuilt with the real compiler |
| Build tooling | Mixed compiler-stage caches failed; read-only binaries could not be replaced; Bazel downloads were not persistent | Isolated the final cache volume, replaced generated binaries safely, and persisted Bazelisk downloads |
| Reviver arrays | Live array length could add or suppress callbacks | Snapshot and convert length once before traversal |
| Reviver root | Root wrapper property was deleted when the root reviver returned `undefined` | Perform property updates only in the parent traversal |
| Reviver properties | Non-configurable property behavior threw where native semantics return normally | Use `Reflect.defineProperty` and `Reflect.deleteProperty`, with native/Test262 regression coverage |
| Reviver calls | A mutable own `.call` property could break or redirect dispatch | Use `Reflect.apply` |
| Reviver lengths | `Number(1n)` accepted a BigInt proxy length where abstract `ToNumber` throws | Use unary `+` |
| Public API | The wrapper function was constructible and direct Symbols had the wrong error class | Non-constructible arrow API and explicit `TypeError` |
| Protocol | Object end with a pending key, arbitrary number payloads, odd UTF-16, and trailing syntax data were accepted | Strict validation and malformed-response fixtures |
| CVE tests | Native trap initially loaded too late; native control did not require its expected `SyntaxError` | Install trap before module load and validate the control trigger |
| Fuzzing | Exceptions of the wrong class could compare equal; mutations were too narrow | Require `SyntaxError`, add insertion/deletion/truncation/deep/long-number cases |
| Test tooling | The external Test262 harness brought development-only dependency advisories | Replace it with a dependency-free runner for the official sources |
| Verification scripts | A test piped to `tee` could hide failure | Capture status explicitly and time every suite |

One review suggested that a false `Reflect.deleteProperty` result should throw. Direct native V8 execution and the official non-configurable-property tests showed that this was a false positive; the implementation retains the specified behavior and has a regression for it.

## Security boundary and limitations

### What is inside the formal claim

The intended verified artifact is the standalone Rattle parser executable. Rattle's verified-build guarantee is absence of undefined behavior for every input and thread schedule, assuming its trusted base. The build contains no FFI declarations and no `proved = False` target.

### What is outside that claim

- Rattle's AnTT kernel, elaborator, caches, source-to-MIR frontend, compiler bootstrap, standard-library contracts, build driver, and x86/Linux model.
- Node.js, V8, JavaScript value materialization, `Number` conversion, IPC, `spawnSync`, and the reviver implementation.
- Conformance of the implementation to ECMAScript; this is tested, not completely proved.
- Termination, panic freedom, execution time, memory usage, and side channels. Rattle explicitly permits resource-exhaustion aborts even for verified programs.
- Other application calls to native `JSON.parse` or other native parsers.

### Practical limitations

- **Research toolchain:** Rattle describes itself as an unmaintained research preview that has not been security audited and documents known holes.
- **Platform:** the parser currently builds only for x86-64 Linux. macOS and Windows require a Linux environment or emulation.
- **Throughput:** one process is spawned per parse, synchronously.
- **Resources:** whole input and output are buffered. There is no input-size, output-size, timeout, or nesting quota.
- **Deep revivers:** parsing and ordinary materialization are iterative, but reviver traversal is recursive and can hit JavaScript's call-stack limit.
- **Error messages:** the wrapper guarantees error classes and ECMAScript behavior, not V8's exact `SyntaxError` message text.
- **Deployment:** this package does not monkey-patch the global `JSON` object. Applications must explicitly route untrusted input through this API.

These constraints mean the evidence supports “safer against this parser-memory-corruption path under stated assumptions,” not “unconditionally secure” or “a drop-in production replacement for patched Node.js.”

## Repository layout

```text
.
├── src/main.rs                 # Iterative Rattle parser and sidecar I/O
├── node/index.js               # Synchronous Node API, protocol, materialization, reviver
├── tests/
│   ├── parser.test.js          # Integration and malformed-protocol regressions
│   ├── cve-native-control.js   # Native vulnerable/patched control
│   ├── cve-regression.js       # Exact replacement CVE regression
│   ├── differential-fuzz.js    # Deterministic valid/malformed differential tests
│   ├── json-test-suite.js      # Independent corpus runner
│   ├── test262-runner.js       # Official-suite parent runner
│   ├── test262-child.js        # Fresh normal-realm test execution
│   └── benchmark.js            # Small parse-overhead benchmark
├── scripts/
│   ├── bootstrap-rattle.sh     # Pinned full compiler bootstrap
│   ├── build.sh                # Proved parser build with timings
│   ├── verify.sh               # End-to-end evidence with per-suite timings
│   ├── test262.sh              # Network-isolated Test262 run
│   └── json-test-suite.sh      # Network-isolated independent corpus run
├── docs/architecture.svg       # Architecture and trust boundary diagram
├── BUILD.bazel                 # Proved release target
├── MODULE.bazel                # Rattle dependency override
└── Dockerfile.build            # Reproducible Bazel build image
```

## Pinned inputs

The verification run records these source revisions:

| Input | Revision |
| --- | --- |
| Anthropic Rattle | `3237c1496bb7566637d2bacf51c67d8c984d4e56` |
| Public CVE reproducer | `f71fa2b67253e91334182bae2e5568616d7c3f49` |
| Test262 | `2d7b22ad527737bf5017469aacffb5fa7ba19c60` |
| JSONTestSuite | `1ef36fa01286573e846ac449e8683f8833c5b26a` |
| Bazel | `9.3.1` |
| Bazelisk | `v1.31.0`, SHA-256 `37c6c243a5a0d2cb6a16a74012c108c47ae9eb5c0455251881e66e7f393a4ce1` |
| Rust build image | `rust:1-bookworm@sha256:ee8a3230f0354f37138a93947f3e75893448215e160623e125340aa2da114b1d` |
| Node.js vulnerable control | `26.15.0` |
| Node.js patched control | `26.15.1` |

## References

- [Node.js security advisory for CVE-2026-143945](https://nodejs.org/en/blog/vulnerability/december-2026-json-parse-vulnerability)
- [CVE record](https://www.cve.org/CVERecord?id=CVE-2026-143945)
- [Upstream V8 fix](https://github.com/v8/v8/commit/c00d450dc6098c50b94569ec8ae8a5c0ca77cb7f)
- [Public non-RCE reproduction](https://github.com/badrelhouari/cve-2026-143945)
- [Anthropic Rattle](https://github.com/anthropics/rattle)
- [Rattle threat model](https://github.com/anthropics/rattle/blob/main/rattle/docs/THREAT_MODEL.md)
- [Bob's external Rattle project structure](https://github.com/Bndrwe/bob)
- [ECMAScript `JSON.parse`](https://tc39.es/ecma262/#sec-json.parse)
- [Test262 JSON.parse tests](https://github.com/tc39/test262/tree/main/test/built-ins/JSON/parse)
- [JSONTestSuite](https://github.com/nst/JSONTestSuite)

The public CVE artifact demonstrates memory corruption and denial of service, not remote code execution. The Node.js advisory describes a separate, non-public RCE demonstration. This repository does not contain or claim an RCE exploit.
