# Bluesky cold builds in Vena 0.4

The final Vena build took **2.724 s on iOS** and **2.700 s on Android** at the median. Both beat the stock Metro controls on this checkout. The sub-second goal and full parity are still open.

| Production JavaScript plus source map | Metro median | Vena median | Speedup | Wall time saved |
| --- | ---: | ---: | ---: | ---: |
| iOS | 31.619 s | 2.724 s | 11.6× | 91.39% |
| Android | 31.988 s | 2.700 s | 11.8× | 91.56% |

| Cold samples in seconds | First | Second | Third |
| --- | ---: | ---: | ---: |
| iOS Metro | 32.528 | 31.619 | 31.471 |
| iOS Vena | 2.947 | 2.724 | 2.666 |
| Android Metro | 31.480 | 31.988 | 32.090 |
| Android Vena | 2.681 | 2.700 | 2.822 |

[Final measurements and differences](recheck.json) · [Initial alternating runs](../expo.json) · [Output validation](validation.json) · [Earlier 0.3 measurements](../v0.3)

## Method

The app is [Bluesky at f48f479](https://github.com/bluesky-social/social-app/tree/f48f479098a5b3d0c9d038343a30c838c7feedcd), starting at `index.ts`. The test machine is an Apple M3 Pro running macOS arm64 with Node 24.22.1, Expo 59.0.7, React Native 0.89.1, Metro 0.88.2 and eight workers. Builds use production mode, the Hermes profile, source maps and no requested minification.

Each sample launches a fresh process with a separate temporary directory, empty generated Worklets directory and snapshots disabled. It includes startup, graph discovery, compilation, linking, writing the bundle and source map, a per-module audit and hashing. OS filesystem caches may be warm. Installing packages, generating app catalogs and lexicons, moving pre-existing Worklets aside, comparing outputs and compiling Hermes bytecode are outside the timer.

The initial benchmark alternated engine order for three rounds per platform. After platform, translation and Worklets fixes, the final check repeated **all six Vena samples** against those unchanged stock measurements. It verified the stored Metro bundle hashes. Vena built from the entry point with no input from any baseline graph. The [intermediate report](../with-worklet-writes.json) records the version that still wrote Worklet side files. The final run checks for unexpected side files as well as blocking Babel and SWC loads.

Stock Metro uses Bluesky's actual configuration and transforms. Vena implements the native configuration it needs, with a different compiler and optimizer. Sentry debug IDs and component annotations, among other plugin behavior, differ. These timings compare the two pipelines as implemented. They cannot establish a speedup for an equivalent production release.

## What matched

| Check | iOS | Android |
| --- | ---: | ---: |
| First-party script paths in both graphs | 2,700 / 2,700 | 2,701 / 2,701 |
| Identical asset metadata records, including scale hashes | 311 / 311 | 317 / 317 |
| Recognized Lingui ID occurrences with identical frequencies | 6,319 | 6,323 |
| Generated Worklet modules in each build | 1,012 | 1,019 |
| Vena factories successfully registered | 7,800 | 7,792 |
| Vena resolved dependency targets | 30,900 | 30,899 |

The registration check runs factory declarations in an isolated JS context. It verifies unique IDs, all non-null targets and startup IDs. Each platform has four optional dependency slots. Nested Worklet counts per shared owner agree. In `TabBar.tsx`, Metro links 15 callbacks directly and two through nested Worklets. Vena links 13 directly and four through nested Worklets.

[Standalone differential checks](../verify.json) compared dependencies on 507 Blood-accepted first-party files, JSON values on 50 data modules and 11 explicit function calls against the reference compiler. The test suite also covers cyclic imports, shadowed names, native views, Flow, maps, Worklet closures and a local Refresh WebSocket update.

## What differs

| Graph | Metro iOS | Vena iOS | Metro Android | Vena Android |
| --- | ---: | ---: | ---: | ---: |
| Modules | 7,810 | 7,800 | 7,802 | 7,792 |
| Dependency slots | 31,126 | 30,904 | 31,126 | 30,903 |

Outside generated Worklets, 22 files occur only in Metro and 12 only in Vena on each platform. Six Metro files are Babel runtime helpers. The remaining 16 are an HMR client and its dependencies, dropped by Vena's production optimization. Vena brings in 12 Oxc runtime helpers. The final report lists every differing path. Worklet IDs, module order and dependency order differ. Comparing source and target paths irrespective of order finds 29,718 shared edges on iOS and 29,713 on Android.

All three Vena runs per platform produced identical JavaScript and map hashes. Stock and Vena JavaScript, maps and optimized bytecode differ. The indexed-map check validates section offsets and traces a position where original segments exist. The check traced 6,994 of 7,489 iOS sections and 6,980 of 7,475 Android sections. The remaining 495 per platform have no original segment to trace. Generated Worklet mappings can point to virtual source. Native app launch, UI behavior, translations in context, Worklet execution on a physical device and release readiness remain unverified.

## Bottlenecks

The [before profile](../profile-before.json) sampled the previous iOS build with V8 at a 2 ms interval. Out of 90,696 non-idle worker samples, Babel traversal accounted for 31,562 (34.8%), the Babel React Compiler plugin for 20,922 (23.1%) and Babel parsing for 7,878 (8.7%). The control and new production path are separate modules.

[Final stage timings](profile-after.json) use elapsed timers. The median graph phase takes 2.245 s on iOS and 2.213 s on Android. Resolution overlaps the workers and takes about 0.84 s inside that phase. Serialization takes about 0.26 s, followed by roughly 0.11 s for writes and hashing.

| Cumulative worker stage | iOS | Android |
| --- | ---: | ---: |
| Scope analysis, dependency collection and module rewriting | 3.48 s | 3.47 s |
| Preprocessing including Flow and Lingui | 2.29 s | 2.39 s |
| Oxc React Compiler | 2.23 s | 2.25 s |
| Source map composition | 1.79 s | 1.87 s |
| Syntax transforms and production optimization | 1.16 s | 1.23 s |
| Worklets | 0.23 s | 0.23 s |

Worker times overlap. Adding them does not give wall time. The largest remaining opportunity is to avoid building and traversing a second JavaScript AST for dependency collection and live import reads. Blood currently receives normalized rewrite records from JavaScript. Only 50 modules use its direct data compiler on the full production path.

## Reproduce

After setup, run the following from the project directory.

```sh
npm run build
npm test
npm run test:dev
npm run bench:verify
npm run bench
npm run bench:summary
```

The benchmark prints its run directory and writes `bench/results/expo.json`. To reproduce the additional cold Vena check, pass that run directory as the sole argument to `node bench/run.js`. This replaces the generated files in `dist` after Hermes compilation. Then run

```sh
node bench/summary.js recheck
node bench/profile.js recheck
node bench/validate.js
```

The optional `npm run bench:warm` measures unchanged-output snapshot restores separately. [Five warm restarts](warm.json) had medians of 60.54 ms on iOS and 61.08 ms on Android. These reuse previously written files and are excluded from the cold results.
