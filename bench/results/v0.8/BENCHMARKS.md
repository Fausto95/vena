# Vena 0.8 benchmarks

Vena built production JavaScript and indexed source maps for Bluesky and Expensify on iOS and Android. The Bluesky comparison matches the normalized dependency targets and their multiplicities. Dependency order and React cache layout still differ. The six audited Bluesky builds exceeded one second.

## Bluesky

| Platform | Vena 1 | Vena 2 | Vena 3 | Vena median | Metro median |
| --- | ---: | ---: | ---: | ---: | ---: |
| iOS | 1,014.92 ms | 1,347.40 ms | 1,124.04 ms | 1,124.04 ms | 31,618.92 ms |
| Android | 1,336.42 ms | 1,228.81 ms | 1,302.45 ms | 1,302.45 ms | 31,988.47 ms |

[Summary](summary.json) · [Raw samples](recheck.json) · [Stock measurements](../expo.json) · [Previous release](../v0.7/summary.json)

The pinned [Bluesky checkout](https://github.com/bluesky-social/social-app/tree/f48f479098a5b3d0c9d038343a30c838c7feedcd) uses `index.ts`, Expo 59.0.7, React Native 0.89.1 and Metro 0.88.2. Both engines used eight workers, production mode, the Hermes profile, source maps and no requested minification on an Apple M3 Pro running macOS arm64 with Node 24.22.1.

Each measurement starts a new process with a fresh temporary directory, an empty generated Worklets directory and no Vena snapshots or prior graph. The timer includes startup, input reads, resolution, transforms, linking, writing JavaScript, the map and an audit file, and hashing. OS filesystem caches remained enabled. The [load guard](../../../test/no-babel.ts) blocks Babel, SWC and previous preprocessing packages in the Vena process and workers. Metro and differential tests run separately.

The [runner](../../run.js) reused the three previously recorded Metro controls per platform after checking benchmark settings, revisions and bundle hashes. The compiler receives no reference data. Comparisons, registry checks, scope analysis and optimized Hermes bytecode generation take place outside the timed interval. The [inspector replay](../../reaudit.js) repeated all six comparisons after adding support for destructured native registry imports. It verified all bundle hashes and all Vena map hashes. For the archived Metro maps only their recorded digests were available.

### Ordinary CLI builds

The [CLI series](cold-cli.json) launches the command with no audit file and a two-second gap between samples. Each invocation uses a fresh process, no snapshot and a separate output directory. All six JS and map files matched their audited counterparts by SHA-256. Five finished under a second.

| Platform | Build 1 | Build 2 | Build 3 | Median |
| --- | ---: | ---: | ---: | ---: |
| iOS | 1,117.62 ms | 830.34 ms | 704.29 ms | 830.34 ms |
| Android | 732.71 ms | 757.14 ms | 829.30 ms | 757.14 ms |

The different spacing and separate runs prevent attributing the entire timing difference to audit overhead. [Snapshot restarts](warm.json) are a separate measurement. They reuse validated output and are excluded from both cold series.

### Where time went

| Median ms | iOS | Android |
| --- | ---: | ---: |
| Graph discovery and transforms | 935.76 | 1,030.43 |
| Resolution and collection within graph time | 487.12 | 542.41 |
| Ordering and worker cleanup | 14.28 | 19.90 |
| Serialization | 33.31 | 59.00 |
| Writes and hashing | 73.07 | 82.01 |

[Worker profiles](profile-after.json) show syntax and production transforms taking the largest share of cumulative worker time, then module rewriting and React memoization. These stages overlap across workers and with main-thread resolution. Each row has its own median. The linker accepts transferred bytes from workers, and indexed maps are written and hashed in parts to avoid large intermediate copies.

Timings vary across runs. Earlier 0.8 series are preserved [before linker changes](../v0.8-before-link/recheck.json), [with comparisons interleaved](../v0.8-inline-audits/recheck.json) and [before the native registry and hook changes](../v0.8-before-runtime/recheck.json). The [0.7 series](../v0.7/summary.json) had six sub-second builds. This release has a timing regression in the audited series. These measurements do not isolate its cause.

### Graph and React comparisons

| Check | iOS | Android |
| --- | ---: | ---: |
| Shared normalized files | 6,792 | 6,777 |
| Files with different target sets or multiplicities | 0 | 0 |
| Files with identical ordered targets | 6,335 | 6,323 |
| Files with different order in 0.7 → 0.8 | 2,642 → 457 | 2,641 → 454 |
| Shared first-party files | 2,700 | 2,701 |
| Matching asset records | 311 | 317 |
| Matching native view configs | 75 | 73 |
| Lingui message occurrences with matching frequencies | 6,322 | 6,326 |
| Generated Worklets in each graph | 1,012 | 1,019 |
| Modules importing the compiler runtime in both builds | 1,175 | 1,178 |
| Modules with the same cache call count | 1,125 | 1,129 |
| Modules with the same sequence of cache sizes | 115 | 115 |
| Cache calls, Metro → Vena | 2,487 → 2,480 | 2,487 → 2,481 |
| Cache slots, Metro → Vena | 62,744 → 48,419 | 62,811 → 48,527 |
| Missing / additional calls by module | 33 / 26 | 32 / 26 |

The [per-module comparison](owners.json) verifies the exact files importing the compiler runtime. To recover the stock module for each cache call, it matches a serialized factory to the original body hash. A match in slot count alone does not establish that the same expression is cached. The [0.7 measurements](../v0.7/owners.json) had 46,809 and 46,893 Vena slots. Blood now tracks nested prop, callback and child identities and uses the React initialization symbol when checking a cached value. The optimizer still covers a subset of React Compiler.

Normalized edges exclude optional nulls, generated Worklet paths and Babel/Oxc runtime helper paths. Worklet counts per owner and transitive counts are checked separately. Raw module totals were 7,810 → 7,816 on iOS and 7,802 → 7,808 on Android. Both platforms had 31,126 → 31,137 raw slots, including four optional Vena slots. Module order, JavaScript, source maps and bytecode differ.

The [artifact checks](validation.json) verified stable hashes across all three builds of each platform, executed registration statements, checked every non-null target, and compiled both bundles with Hermes `-O`. Of 7,505 iOS and 7,491 Android map sections, 7,483 and 7,469 traced to source. The remaining 22 per platform were empty or synthetic markers. [Scope checks](scopes.json) found no unbound or prematurely evaluated cache inputs in 27,810 and 27,882 reads. [React renderer checks](react.json) covered six updates. [Differential tests](verify.json) compared 507 dependency lists, 50 exports and 11 calls.

## Expensify

The [full benchmark](expensify-full.json) uses the public [Expensify App checkout](https://github.com/Expensify/App/tree/c06878ee70c941a110061b1dc746dfd8b2a8b00a) at version 9.5.69-3, React Native 0.88.1, Expo 58.0.14 and Worklets 0.14.1. The entry is `index.js`. Eight workers followed the production dependency graph from a fresh process for each sample. The same guard, audit, map, hashing and no-snapshot settings apply. The app uses Re.Pack. The measurements cover Vena only.

| Platform | Build 1 | Build 2 | Build 3 | Median | Modules | Dependency slots |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| iOS | 1,736.73 ms | 1,475.90 ms | 1,347.51 ms | 1,475.90 ms | 15,252 | 96,404 |
| Android | 1,330.82 ms | 1,382.59 ms | 1,406.27 ms | 1,382.59 ms | 15,202 | 96,214 |

iOS included 7,288 first-party scripts, 1,661 Worklets, 821 assets and 14,431 source map sections. Android included 7,281 scripts, 1,647 Worklets, 821 assets and 14,381 sections. Both sets of three builds had identical JS and map hashes per platform. A separate CLI build reproduced each pair. The scope audit found no errors in 85,495 iOS and 85,293 Android cache input reads.

Optimized Hermes compilation took 57.95 seconds on iOS and 51.61 seconds on Android outside the JS bundle timer. The resulting bytecode files were 58,505,505 and 58,480,203 bytes. Hermes reported warnings across the two apps about undeclared names and direct eval. Expensify also had duplicate object property warnings. Some names are runtime globals. Others appear in installed dependencies, including `logger` and `hasHexBuiltin`. Device behavior on these paths is unverified.

The app requests Node 26.12.1. That binary was unavailable here. The run used Node 24.16.0, npm 11.9.0 and Bun 1.4.2 with engine enforcement and lifecycle scripts disabled. The project's patch step ran separately. The [isolated source benchmark](expensify.json) exercises 10,009 tracked scripts independently of the full dependency graph.

## Coverage and reproduction

Run the setup and build commands in the [README](../../../README.md) first. Use a disposable checkout under `.bench` for each target. Keep the run directories until verification finishes. Substitute the run directory names printed by each command.

```sh
npm run bench
node bench/run.js .bench/run-STOCK
node bench/validate.js
node bench/owners.js .bench/run-STOCK .bench/run-VENA
node bench/summary.js recheck
node bench/profile.js recheck
npm run bench:scopes
npm run bench:cli
npm run test:react
npm run bench:verify
npm run bench:expensify:full
```

The [fixture suite](../../../test/projects.integration.ts) builds five apps on both platforms, covering bare React Native with React 18 and 19, Expo, standard Expo Router and a custom route directory with static Expo configuration and public environment values. This covers selected public dependency graphs, asset export and module registration. No native device launch, signed application, private Expensify feature or arbitrary project-specific loader was tested.
