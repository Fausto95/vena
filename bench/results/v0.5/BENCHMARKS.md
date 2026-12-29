# Bluesky cold builds in Vena 0.5

The median cold build took **1.327 s on iOS** and **1.384 s on Android**. Both were roughly twice as fast as Vena 0.4. The one-second target remains open, as does full Metro parity.

| Production JavaScript and source map | Stock Metro | Vena 0.4 | Vena 0.5 | Speedup over Metro | Time over 1 s |
| --- | ---: | ---: | ---: | ---: | ---: |
| iOS | 31.619 s | 2.724 s | 1.327 s | 23.8× | 327 ms |
| Android | 31.988 s | 2.700 s | 1.384 s | 23.1× | 384 ms |

| Cold wall time in seconds | First | Second | Third |
| --- | ---: | ---: | ---: |
| iOS Metro | 32.528 | 31.619 | 31.471 |
| iOS Vena | 1.840 | 1.324 | 1.327 |
| Android Metro | 31.480 | 31.988 | 32.090 |
| Android Vena | 1.384 | 1.309 | 1.675 |

[Summary](summary.json) · [Raw samples and file differences](recheck.json) · [Validation](validation.json) · [Vena 0.4 results](../v0.4)

## Method

The app is [Bluesky at f48f479](https://github.com/bluesky-social/social-app/tree/f48f479098a5b3d0c9d038343a30c838c7feedcd), starting at `index.ts`. The host was an Apple M3 Pro running macOS arm64, Node 24.22.1, Expo 59.0.7, React Native 0.89.1 and Metro 0.88.2. Both engines used eight workers, production mode, the Hermes profile, source maps and no requested minification.

The six Vena runs started fresh processes with separate temporary directories, empty generated Worklets directories and snapshots disabled. Time covers startup, file reads, resolution, transforms, linking, writing JavaScript, an indexed map and a dependency audit, and hashing. The OS filesystem cache was left alone. Babel and SWC loads were blocked in Vena, including worker threads. No previous graph, worklet or transform output was supplied to the compiler.

The comparison reuses the saved Metro timings and reference bundles from the [alternating baseline](../expo.json). The harness checks the benchmark settings and verifies each stock bundle digest. Only the parent process reads the stock reference for comparisons. Registry inspection and optimized Hermes compilation run outside the JavaScript build timer.

## Profile

| Median elapsed time in milliseconds | iOS | Android |
| --- | ---: | ---: |
| Graph discovery and transforms | 1,097 | 1,113 |
| Resolution and result collection within graph time | 477 | 495 |
| Ordering and worker cleanup | 14 | 13 |
| Serialization | 58 | 84 |
| Writes and hashing | 83 | 86 |

| Median cumulative worker time in milliseconds | iOS 0.4 | iOS 0.5 | Android 0.4 | Android 0.5 |
| --- | ---: | ---: | ---: | ---: |
| Module pass | 3,484 | 868 | 3,467 | 864 |
| Map composition | 1,786 | 390 | 1,867 | 365 |
| Preprocessing | 2,285 | 1,785 | 2,393 | 1,801 |
| React Compiler | 2,226 | 2,143 | 2,247 | 2,170 |

[Current profile](profile-after.json) · [Prior profile](../v0.4/profile-after.json)

Worker times overlap with other workers and resolution. Each row has its own median. Graph time alone still exceeds one second. React Compiler and preprocessing now account for the most worker time. React Compiler ran on 2,650 iOS and 2,651 Android files. The direct Blood data compiler handled 50 files on each platform. The other script modules passed through Blood scope analysis and rewriting after the syntax transforms.

## What matched

| Check | iOS | Android |
| --- | ---: | ---: |
| First-party script paths | 2,700 / 2,700 | 2,701 / 2,701 |
| Identical asset records | 311 / 311 | 317 / 317 |
| Lingui message IDs including frequency | 6,319 / 6,319 | 6,323 / 6,323 |
| Generated Worklet count | 1,012 / 1,012 | 1,019 / 1,019 |
| Owners with matching direct and recursive Worklet counts | 254 / 254 | 254 / 254 |
| Generated native view configs compared | 75 / 75 | 73 / 73 |
| Traceable script map sections | 7,483 / 7,505 | 7,469 / 7,491 |

The Worklet check compares per-owner counts, including the two closure-free projection callbacks in TabBar. The [view check](../../views.js) reads static generated configurations and compares view names, attributes, processor names and event metadata without running factories. All configurations matched, including SVG mixed color values and the two Safe Area views.

Each platform produced identical JavaScript and map hashes across all three cold runs. Two additional builds with `VENA_VERIFY_RESOLVER=1` compared candidate paths to Metro and used Metro’s resolution. Their JavaScript and maps were byte-identical to the installed Vena outputs.

The [validator](../../validate.js) checked registration IDs, startup targets, every non-null dependency and the first mapped position in each traceable section. All traced sections embed source text. The remaining 22 sections per platform contain only comments, whitespace or an ESM marker. Asset factories have no script map. Hermes compiled both installed bundles with `-O`.

During the migration, the Blood module pass was replayed against 7,431 iOS and 7,417 Android inputs captured from Vena 0.4. Emitted JavaScript, dependency lists, ESM flags and optional flags matched, as did 237 iOS and 239 Android platform-specialization samples. These one-time checks compare the passes on identical inputs. The final pipeline also changes upstream transformations and preserves React initialization after hooks are erased. Separately, the [isolated direct-compiler check](verify.json) covered 507 files, 50 data exports and 11 function calls.

## Remaining differences

| Measure | iOS Metro | iOS Vena | Android Metro | Android Vena |
| --- | ---: | ---: | ---: | ---: |
| Registered factories | 7,810 | 7,816 | 7,802 | 7,808 |
| Dependency slots | 31,126 | 31,137 | 31,126 | 31,137 |
| JavaScript bytes | 58,026,225 | 47,914,564 | 58,063,672 | 47,929,570 |
| Optimized Hermes bytes | 41,237,339 | 41,340,511 | 41,255,159 | 41,280,086 |

Byte counts use round three. Only compiler helpers differ in the non-Worklet file sets. Metro includes six Babel runtime files and Vena includes twelve Oxc runtime files. Ignoring helpers and generated Worklet paths, 32 shared files on each platform have different sets of dependency targets. All first-party differences involve React Compiler runtime imports, across 24 iOS files and 23 Android files. The others are in React Native and Worklets. The raw report lists each difference under `targetDifferences`. The audit also retains unfiltered slot counts and order checks.

Vena has four unresolved optional slots on each platform. Module order, dependency tables, generated Worklet IDs, JavaScript, maps and bytecode differ. Neither factory registration nor successful Hermes compilation establishes equivalent runtime behavior. No device launch was tested.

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

The benchmark prints the directory containing the stock controls. To repeat Vena against those controls, pass that directory as the sole argument to `node bench/run.js`. This replaces the generated files in `dist` after Hermes compilation. Then run

```sh
node bench/summary.js recheck
node bench/profile.js recheck
node bench/validate.js
```

The separate [warm restart test](warm.json) measured five snapshot restores per platform. The medians were 61.33 ms on iOS and 63.56 ms on Android. Warm results are excluded from all cold comparisons.
