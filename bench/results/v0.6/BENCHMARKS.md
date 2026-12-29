# Bluesky cold builds in Vena 0.6

**Median cold builds reached 965.87 ms on iOS and 949.57 ms on Android.** Four of six Vena builds finished under a second. Both first runs exceeded it. All 32 previous differences in normalized dependency targets are closed on each platform. Repeated slots, compiler helpers, generated IDs and output bytes still differ.

| Production JavaScript and source map | Stock Metro | Vena 0.5 | Vena 0.6 | Speedup over Metro |
| --- | ---: | ---: | ---: | ---: |
| iOS | 31.619 s | 1.327 s | 0.966 s | 32.7× |
| Android | 31.988 s | 1.384 s | 0.950 s | 33.7× |

| Wall time in ms | First | Second | Third |
| --- | ---: | ---: | ---: |
| iOS Metro | 32,528.27 | 31,618.92 | 31,470.78 |
| iOS Vena | 1,189.63 | 950.65 | 965.87 |
| Android Metro | 31,480.25 | 31,988.47 | 32,089.99 |
| Android Vena | 1,047.60 | 942.66 | 949.57 |

[Summary](summary.json) · [Raw samples and file differences](recheck.json) · [Validation](validation.json) · [Vena 0.5](../v0.5/summary.json)

## Method

The app is [Bluesky at f48f479](https://github.com/bluesky-social/social-app/tree/f48f479098a5b3d0c9d038343a30c838c7feedcd), starting at `index.ts`. Both engines used eight workers, production mode, the Hermes profile, source maps and no requested minification on an Apple M3 Pro running macOS arm64, Node 24.22.1, Expo 59.0.7, React Native 0.89.1 and Metro 0.88.2.

The six Vena builds ran in fresh processes with separate temporary directories, empty generated Worklets directories and snapshots disabled. Time covers process startup, file reads, resolution, transforms, linking, writing JavaScript, an indexed map and a dependency audit, and hashing. OS filesystem caches remained enabled. A [load guard](../../../test/no-babel.ts) blocked Babel, SWC and the former JavaScript preprocessing packages in the main process and all workers. The compiler received no prior graph, Worklet or transform output.

The harness reused the six stock Metro timings and reference bundles from the [alternating baseline](../expo.json), checked the settings and verified each stock bundle digest. Only the parent process reads the controls. Comparisons, registry inspection and optimized Hermes compilation run outside the JavaScript build timer.

## What changed

Blood now reads the typed source for Flow erasure, Flow dialect constructs, native view metadata, Lingui IDs and macro expansion. It uses the same token offsets and mapping printer as module rewriting. The release path no longer needs `flow-parser`, `magic-string` or `oxc-parser`. The latter remains a development dependency for the offline view audit.

Oxc still runs React Compiler. The React 19 configuration enables Reanimated type information and disables the additional exhaustive manual memo dependency check. Blood handles conditional values inside try blocks, memoizes already extracted Worklet callback factories with the original dependency list, and introduces a local for a captured, reassigned arrow parameter on a targeted retry. These compatibility rules model the pinned application. Compiler decisions for arbitrary components can differ.

The graph uses a shared work queue now that Flow has no separate parser startup. The workers transfer code and maps in one allocation. Larger native output buffers avoid redundant transforms, and the linker writes factories directly between the prelude and startup calls. The serializer overlaps the map checksum with JavaScript hashing and filesystem writes.

## Profile

| Median elapsed time in ms | iOS | Android |
| --- | ---: | ---: |
| Graph discovery and transforms | 753.55 | 752.47 |
| Resolution and result collection within graph time | 392.32 | 386.55 |
| Ordering and worker cleanup | 13.40 | 13.37 |
| Serialization and starting the map checksum | 78.18 | 84.07 |
| Writes and remaining hashing | 44.31 | 49.98 |

| Median cumulative worker time in ms | iOS 0.5 | iOS 0.6 | Android 0.5 | Android 0.6 |
| --- | ---: | ---: | ---: | ---: |
| Preprocessing | 1,785 | 142 | 1,801 | 141 |
| React Compiler | 2,143 | 1,828 | 2,170 | 1,793 |
| Syntax and production transforms | 928 | 729 | 876 | 732 |
| Module pass | 868 | 555 | 864 | 541 |
| Map composition | 390 | 297 | 365 | 291 |

[Current profile](profile-after.json) · [Previous profile](../v0.5/profile-after.json)

Worker time overlaps other workers and resolution. Each row has its own median. React Compiler was the largest remaining worker cost. It processed 2,650 iOS and 2,651 Android files, with one additional retry per build. The direct Blood data compiler handled 50 files on each platform. In round one, aggregate worker reads took 1,325 ms on iOS, compared with about 363 ms in subsequent rounds. A sub-second median does not guarantee a sub-second first launch.

## Parity checks

| Check | iOS | Android |
| --- | ---: | ---: |
| Shared paths with matching normalized dependency sets | 6,792 / 6,792 | 6,777 / 6,777 |
| First-party script paths | 2,700 / 2,700 | 2,701 / 2,701 |
| First-party paths importing React Compiler runtime | 1,175 / 1,175 | 1,178 / 1,178 |
| Identical asset records | 311 / 311 | 317 / 317 |
| Lingui message IDs including frequency | 6,319 / 6,319 | 6,323 / 6,323 |
| Generated Worklet count | 1,012 / 1,012 | 1,019 / 1,019 |
| Owners with matching direct and recursive Worklet counts | 254 / 254 | 254 / 254 |
| Generated native view configs compared | 75 / 75 | 73 / 73 |
| Traceable Vena script map sections | 7,483 / 7,505 | 7,469 / 7,491 |

The [comparison](../../compare.js) uses the same normalized target sets as 0.5. It compares unique resolved paths per shared source, excluding compiler runtime helper packages and generated Worklet paths. It includes React Compiler runtime imports. The [independent audit](owners.json) verifies the exact first-party path list for those imports across all three rounds. This check cannot establish identical per-function memoization.

The [view audit](../../views.js) reads static generated configurations and compares names, attributes, processor names and event metadata. The [validator](../../validate.js) checks registration IDs, startup targets, every non-null dependency and the first mapped position in each traceable section. All traced sections embed source text. The 22 other sections on each platform contain only comments, whitespace or an ESM marker.

Each platform produced identical JavaScript and map hashes across all three builds. Two more builds with `VENA_VERIFY_RESOLVER=1` compared candidate paths to Metro and used Metro’s resolution. Both JavaScript and maps were byte-identical to the installed Vena outputs. The [isolated compiler check](verify.json) covered 507 files with matching dependency lists, 50 data exports and 11 function calls.

## Remaining differences

| Measure | iOS Metro | iOS Vena | Android Metro | Android Vena |
| --- | ---: | ---: | ---: | ---: |
| Registered factories | 7,810 | 7,816 | 7,802 | 7,808 |
| Dependency slots | 31,126 | 31,121 | 31,126 | 31,121 |
| JavaScript bytes | 58,026,225 | 47,924,542 | 58,063,672 | 47,937,609 |
| Optimized Hermes bytes | 41,237,339 | 41,301,850 | 41,255,159 | 41,361,286 |

Byte counts use round three. Only compiler helpers differ in the non-Worklet file sets. Metro includes six Babel runtime files and Vena includes twelve Oxc runtime files. The stricter `slotDifferences` check in the raw report records 16 cases per platform where Metro assigns two slots to a target that Vena references through one. No target is missing in those cases. Four optional slots are unresolved on each platform.

Module order, dependency tables, generated Worklet IDs, JavaScript, source maps and bytecode differ. Successful registry checks and Hermes compilation do not establish equivalent runtime behavior. No device launch was tested.

## Reproduce

After [setup](../../../README.md), run

```sh
npm run build
npm test
npm run test:dev
npm run bench:verify
npm run bench
npm run bench:summary
```

The benchmark prints the directory containing the stock controls. To repeat Vena against those controls, pass that directory as the sole argument to `node bench/run.js`. This replaces the generated files in `dist` after Hermes compilation. For the saved runs in this folder, these commands read the final reports and audit the paired samples.

```sh
node bench/summary.js recheck
node bench/profile.js recheck
node bench/validate.js
node bench/owners.js .bench/run-G9QTcn .bench/run-YCGwWT
```

The separate [snapshot test](warm.json) measured five warm restores per platform. Medians were 65.31 ms on iOS and 59.53 ms on Android. Warm restores are excluded from all cold comparisons.
