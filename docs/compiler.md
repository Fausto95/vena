# React Compiler in Blood

Vena implements a subset of React Compiler in Blood. It uses the app's `react/compiler-runtime`. The [upstream React Compiler for Oxc](https://github.com/react/compiler/tree/1b0219680d63876a5254cb44dea15bc566f69f43) supplies reference fixtures and snapshots. Vena does not load that compiler to build apps.

## What runs during a build

1. The TypeScript host selects production, first-party modules when React exposes the compiler runtime. Set `"reactCompiler": false` in `vena.config.json` to disable this step.
2. [Blood's module pass](../native/modules.blood) tracks imports, shadowed names, block boundaries and edits on the token stream that follows syntax lowering. The [React pass](../native/react.blood) reuses that stream.
3. For each eligible function, Blood collects live bindings and candidate expressions. [Dependency analysis](../native/react_dependencies.blood) tracks individual prop reads, stable refs and dispatchers from named React imports, and selected immutable array projections.
4. The printer adds one unconditional cache hook per optimized function. A region stores its inputs and result in fixed slots. The result is evaluated before publishing new dependencies, so a thrown render can retry. A nested callback or element can retain its identity when only an unrelated sibling changes.

The default mode infers components and hooks. `"use memo"` opts a function in, subject to eligibility checks. `"use no memo"`, `"use no forget"` and `"worklet"` opt out. Directives stay ahead of the generated hook. Treat render inputs as immutable and render expressions as pure.

For a directly imported `useMemo` or `useCallback`, Blood can replace the call with a cache region when the arrow function's captured inputs match a literal list of dependency names. It keeps the original hook for unsupported shapes such as computed dependencies. A supported effect callback and its dependency array can share one guard with two outputs. The effect hook still runs at the original call site.

## Two ways to test the compiler

Run the structural comparison after building Vena. The [setup script](../scripts/react-compiler.sh) fetches a pinned checkout into `.bench` and checks the revision and fixture files. The [runner](../bench/upstream.ts) transforms each input and syntax-checks the factory without executing fixture code.

```sh
npm run bench:react
```

The upstream [snapshot harness](https://github.com/react/compiler/blob/1b0219680d63876a5254cb44dea15bc566f69f43/crates/oxc_react_compiler/tests/snapshot.rs) starts in `all` mode. The second comparison uses that default and follows first-line `@compilationMode:` overrides for `infer` and `annotation`. This mode is for the test corpus. Applying it to arbitrary application helpers could insert hooks outside React rendering.

| Of 2,196 snapshots | [App defaults](../bench/results/react-upstream.json) | [Fixture modes](../bench/results/react-fixtures.json) |
| --- | ---: | ---: |
| Identical nonempty cache-size sequence | 218 | 312 |
| Different nonempty sequence | 321 | 511 |
| Expected cache missing | 730 | 446 |
| Extra cache | 232 | 484 |
| Unsupported input | 43 | 43 |
| Invalid emitted syntax | 0 | 0 |

The runner looks for numeric allocations with known call shapes. It detected cache calls in 1,303 snapshots. Unsupported inputs are counted separately. Rows omit cases where neither side allocates. The runner writes individual differences to `.bench/react-differences.json` and `.bench/react-fixture-differences.json`. Matching sizes alone cannot establish that the same expression was cached.

For a behavior check, run the [renderer test](../bench/react.js) against the pinned Bluesky dependencies.

```sh
npm run setup:bluesky
npm run test:react
```

The test compares optimized and opted-out component trees through [15 renders per variant](../bench/results/react.json). It changes state, toggles an early exit, dispatches reducer actions and replaces an input array. It also checks callback and list identity and verifies that effects run when their inputs change. [Unit tests](../test/react.test.ts) cover shadowing, exceptions, sentinels, signed zero, destructuring and source maps.

## Remaining work

Upstream builds a control-flow graph and a static single assignment representation. It infers mutation, alias and escape effects across branches, validates hooks and forms reactive scopes. Vena currently recognizes a smaller set of expression patterns. It lacks equivalent interprocedural analysis, fixture-specific validation and diagnostics, and upstream's full runtime conformance suite. These differences affect which functions get optimized, cache size, invalidation and dependency order. The [Bluesky report](../BENCHMARKS.md) measures each app build separately.
