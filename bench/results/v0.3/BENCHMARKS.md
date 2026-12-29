# Bluesky benchmark

Vena matched the ordered dependency graph on both platforms. Stock Metro finished sooner on this workload. Cold builds remain well above one second.

## Production bundle performance

Three cold samples per platform and implementation. Median elapsed time includes Node startup, Metro setup, graph construction, transforms, map generation, the module audit, disk output and shutdown. Each pair alternates which implementation goes first. Timings are local observations from an Apple M3 Pro.

| Platform | Stock Metro | Vena | Vena elapsed time | Modules | Matching edges |
| --- | ---: | ---: | ---: | ---: | ---: |
| iOS | 32.58 s | 34.97 s | +7.34% | 7,810 | 31,126 / 31,126 |
| Android | 32.76 s | 33.80 s | +3.18% | 7,802 | 31,126 / 31,126 |

[All timings, ordered graph comparisons, module differences and artifact hashes](expo.json)

The app is [Bluesky at f48f479](https://github.com/bluesky-social/social-app/tree/f48f479098a5b3d0c9d038343a30c838c7feedcd). The checkout uses Expo 59.0.7, React Native 0.89.1, Metro 0.88.2, Babel 7.29.7 and Node 24.22.1. Both paths use the same unmodified application entry, app Metro configuration, package resolver, eight-worker limit, production flags, Hermes-stable transform profile, React Compiler, Lingui, Worklets, source maps and serializer. Watchman and JS minification are off for both. Each sample has an empty temporary cache directory and regenerates the app's worklet files. OS filesystem caches remain warm. Generated app inputs, package installation and Hermes compilation are outside the timer.

Vena replaces Metro's application graph traversal with a bounded queue and a native Blood depth-first ordering pass. It directly compiles 50 first-party data modules per platform (10,496,619 source bytes). The remaining 7,760 iOS and 7,752 Android modules use the app's worker pipeline. This comparison measures a hybrid bundler with substantial shared infrastructure. Both pipelines hash every module and record its import names and ordered target paths before serialization.

### What matched

All paired runs had the same paths, order and dependency targets. On iOS, 7,758 to 7,760 transformed modules were byte-identical. On Android, 7,752 were identical. The 50 compact data modules produce different JS. Their exported data matched Babel's in a separate check. Two iOS worklet modules also varied across runs.

A separate single control run per platform disabled the Blood compiler while keeping the Vena traversal. On Android it reproduced the entire first stock JS bundle and map byte for byte. On iOS the control had two different transformed-module hashes. Inspecting the generated worklet files showed differences confined to their embedded source-map comments. The raw comparison retains these discrepancies. Source paths and app-generated Sentry metadata can also affect hashes across directories.

### Hermes

Hermes ran with `-O -emit-binary` on the last JS sample for each implementation and the separate control for each platform. Sizes in bytes are for that sample. The generated JS and source maps under `dist` were rebuilt in the destination directory, so their paths and hashes can differ from the timed checkout.

| Platform | Stock JS | Vena JS | Stock bytecode | Vena bytecode |
| --- | ---: | ---: | ---: | ---: |
| iOS | 58,031,637 | 58,019,339 | 41,233,020 | 41,229,870 |
| Android | 58,069,140 | 58,056,878 | 41,256,230 | 41,253,041 |

All six Hermes compilations succeeded. In a separate [module registration check](registry.json), the delivered JS and stock Metro registered identical ordered ID tables, dependency arrays and startup IDs. Of 31,126 import slots, 31,122 resolved to registered factories. Both tools left the same three optional Expo Router references and one optional Masked View reference empty. This check evaluated only the registration section. App startup, UI behavior and physical-device performance remain unverified.

[Destination build checks](validation.json) include both JS and map hashes, cache hits, and the [Node guard](../../../test/without-swc.ts) used to block SWC requests during these builds. Bluesky's independent development tree contains SWC transitively. Neither Vena build needed it.

## Restart and edit costs

[Raw samples](warm.json) include five new processes per case. The unchanged Expo snapshot shortcut validated and reused existing JS and map files in **73.16 ms on iOS** and **110.46 ms on Android** at the median. No bundle bytes were rewritten for these hits. These are exploratory measurements. Hermes compilation was active in the background, and copying the benchmark checkout also overlapped the Android samples.

A separate synthetic portable project had one entry and 1,000 tiny dependency files. Its one cold run took 116.60 ms. Unchanged process restarts took a median 73.06 ms and one-file edits 77.83 ms. Each edit recompiled one file, reused the other 1,000, resolved dependencies again, and rewrote JS and its indexed source map. These numbers apply only to that fixture.

## Standalone compiler

| Compiler | Median | Generated JS | Native Blood modules |
| --- | ---: | ---: | ---: |
| Babel + RN preset | 12.94 s | 18,611,440 bytes | 0 |
| Vena with Babel fallback | 12.09 s | 18,574,861 bytes | 507 |

The hybrid compiler took **6.58% less time** and emitted 0.20% fewer bytes. This modest advantage on the compiler corpus did not carry over to the full Expo builds.


[Raw compiler runs](compiler.json) · [2,700-file manifest](../corpus.json) · [Correctness checks](verify.json)

Both compilers processed every first-party JS, JSX, TS and TSX script reachable from Bluesky's iOS entry. The source corpus contained 20,547,630 bytes. Timers include startup, reading files, compilation, compact JS generation, hashing and a small audit write. They exclude source maps, dependency resolution, bundle linking and JS file output. The compiler runs use one process each. They alternate order for three rounds.

Babel uses the application's installed @babel/core and React Native preset. Standalone Babel needed the export-namespace transform to accept the app's `export * as` syntax. Both runners enable the same transform and apply the app's Worklets plugin on the same 132 files. This test isolates compiler work. The separate end-to-end Metro comparison above exercises the complete app configuration, including React Compiler, Lingui and Sentry.

The standalone compiler used Blood on 507 files (18.8% of modules, 53.6% of source bytes). Generated translation catalogs account for much of the byte coverage. All 2,193 fallback results were byte-identical to Babel. The 507 native outputs passed syntax and static dependency-set checks. Separate runtime checks compared the 50 data exports and 11 calls across five functions. Those checks leave full behavioral equivalence unproven.

The [preliminary run](compiler-pilot.json) overlapped a destination build during its first Babel sample. The main table uses a fresh three-round run after that build finished.
