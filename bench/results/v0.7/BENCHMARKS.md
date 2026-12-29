# Vena 0.7 benchmarks

All six final Bluesky builds finished under one second. The slowest took **989.93 ms**. Vena matched the normalized dependency targets and their multiplicities on both platforms. There are still differences in slot order, React memoization and generated output.

## Bluesky cold builds

| Platform | Vena 1 | Vena 2 | Vena 3 | Vena median | Metro median |
| --- | ---: | ---: | ---: | ---: | ---: |
| iOS | 905.32 ms | 816.82 ms | 989.93 ms | 905.32 ms | 31,618.92 ms |
| Android | 674.80 ms | 665.25 ms | 677.69 ms | 674.80 ms | 31,988.47 ms |

[Summary](summary.json) · [Raw samples](recheck.json) · [Stock controls](../expo.json) · [Vena 0.6](../v0.6/summary.json)

The pinned [Bluesky checkout](https://github.com/bluesky-social/social-app/tree/f48f479098a5b3d0c9d038343a30c838c7feedcd) uses `index.ts`, Expo 59.0.7, React Native 0.89.1 and Metro 0.88.2. Both engines used eight workers, production mode, the Hermes profile, source maps and no requested minification on an Apple M3 Pro running macOS arm64 with Node 24.22.1.

Each Vena sample used a new process and temporary directory, empty generated Worklets directory, no snapshot and no previous graph or transform data. The timer includes startup, input reads, resolution, transforms, linking, writing JavaScript, an indexed source map and a dependency audit, and hashing. OS filesystem caches remained enabled. The [load guard](../../../test/no-babel.ts) rejects Babel, SWC, the former Oxc React compiler and JS parsing dependencies in the main process and workers.

The benchmark parent verified six saved Metro bundle digests and the configuration before reusing the original alternating run's controls. The measured compiler never receives the controls. Comparisons, registry checks, scope analysis of the emitted artifacts and Hermes `-O` bytecode compilation are outside the timer.

The [earlier 0.7 run](../v0.7-before-io/recheck.json) included a 1,324.12 ms first iOS build. Moving asset reads, dimensions and hashing to workers, reducing extension probes, writing tables into a single link buffer and starting writes before checksums reduced that cost. The final sample set has little headroom on iOS. It cannot guarantee a one-second limit on other runs or machines.

## Time profile

| Median ms | iOS | Android |
| --- | ---: | ---: |
| Graph discovery and transforms | 647.66 | 487.01 |
| Resolution and result collection within graph time | 390.64 | 299.10 |
| Ordering and worker cleanup | 14.77 | 13.15 |
| Serialization | 67.72 | 46.50 |
| Writes and hashing | 43.51 | 55.18 |

| Median cumulative worker ms | iOS | Android |
| --- | ---: | ---: |
| Preprocessing | 161.93 | 136.18 |
| Worklets | 177.02 | 149.78 |
| Syntax and production transforms | 1,047.11 | 870.21 |
| Blood module rewriting and React memoization | 603.87 | 503.27 |
| Map composition | 286.11 | 230.18 |

Worker times overlap with each other and resolution. Each row has its own median. In the [previous profile](../v0.6/profile-after.json) React compilation alone used 1,828 ms on iOS and 1,793 ms on Android across workers. The [new profile](profile-after.json) times React and module rewriting together because they share tokens, scope information and mapped output. Oxc handles general syntax and JSX lowering, production transforms and the Worklets plugin.

## Verified matches

| Check | iOS | Android |
| --- | ---: | ---: |
| Shared sources with matching normalized target counts | 6,792 / 6,792 | 6,777 / 6,777 |
| First-party script paths | 2,700 / 2,700 | 2,701 / 2,701 |
| First-party paths importing the React compiler runtime | 1,175 / 1,175 | 1,178 / 1,178 |
| Identical asset records | 311 / 311 | 317 / 317 |
| Lingui ID occurrences including lifted values | 6,322 / 6,322 | 6,326 / 6,326 |
| Generated Worklet count | 1,012 / 1,012 | 1,019 / 1,019 |
| Worklet owners with matching direct and recursive counts | 254 / 254 | 254 / 254 |
| Native view configurations | 75 / 75 | 73 / 73 |
| Traceable Vena script map sections | 7,483 / 7,505 | 7,469 / 7,491 |

[Module rewriting](../../../native/modules.blood) distinguishes an inlined module-scope alias read under CommonJS conditions from an ordinary ESM read. This closes the 16 repeated-slot discrepancies on each platform. The [validator](../../validate.js) and [independent audit](../../owners.js) now fail if any normalized target or multiplicity differs. The comparison excludes compiler helper package paths, generated Worklet identifiers and null targets. React compiler runtime imports remain in the comparison. The four unresolved optional slots on each platform are tracked separately.

The [message audit](../../compare.js) now follows an ID assigned to a temporary and then used in a descriptor, including a matching cache restore. This finds three additional occurrences on each platform in the Metro controls. Blood emits these inline. The ID frequencies agree after accounting for both representations.

All three Vena script and map digests match per platform. Two further builds cross-checked resolver candidates against Metro and used Metro resolution. Their script and map bytes matched Vena's installed artifacts. The [registry and map checks](validation.json) verify startup IDs, every non-null target and a mapped location in each traceable section. The remaining 22 sections per platform contain only comments, whitespace or an ESM marker.

[React 19.3.0](react.json) produced matching output for an optimized component and its opt-out control over six renders, including state changes, prop updates and an early return. The [independent scope check](scopes.json) used the app's TypeScript checker after bundling to verify the lexical bindings of 19,205 generated cache comparisons on iOS and 19,227 on Android. The [standalone differential check](verify.json) covered 507 dependency lists, 50 data exports and 11 function calls.

## Remaining differences

| Measure | iOS Metro | iOS Vena | Android Metro | Android Vena |
| --- | ---: | ---: | ---: | ---: |
| Registered factories | 7,810 | 7,816 | 7,802 | 7,808 |
| Raw dependency slots | 31,126 | 31,137 | 31,126 | 31,137 |
| Static React cache calls | 2,487 | 2,477 | 2,487 | 2,478 |
| Static React cache slots | 62,744 | 46,809 | 62,811 | 46,893 |
| JavaScript bytes | 58,026,225 | 46,289,521 | 58,063,672 | 46,302,504 |
| Optimized Hermes bytes | 41,237,339 | 41,378,448 | 41,255,159 | 41,354,819 |

The [audit](owners.json) found a different normalized target order in 2,642 iOS modules and 2,641 Android modules. Six Babel helper files are unique to Metro and twelve Oxc helper files are unique to Vena. The [Blood optimizer](../../../native/react.blood) implements a subset of React Compiler and emits its own memoization regions. Cache call and slot counts measure emitted code, independent of how often components render. Worklet IDs, module order, script bytes, source maps and Hermes bytecode differ. The checks do not prove complete behavioral parity. Native devices were not tested.

## Expensify

The [pinned public App checkout](https://github.com/Expensify/App/tree/c06878ee70c941a110061b1dc746dfd8b2a8b00a) uses Re.Pack for its native build. The [Expensify test](../../expensify.js) compiles tracked JS and TS sources in `src`, `modules` and `assets`, plus the entry and its two supporting files. It checks generated factory syntax, source content and mappings. It then resolves local imports from `index.js` with the app's TS aliases and platform extensions and orders the resulting graph in Blood.

| Check | iOS | Android |
| --- | ---: | ---: |
| Source factories parsed | 10,009 | 10,009 |
| Generated Worklets factories parsed | 427 | 427 |
| Reachable modules including generated factories | 7,671 | 7,650 |
| Local dependency slots | 62,167 | 62,072 |
| External package specifiers | 219 | 215 |
| Resource paths | 817 | 817 |
| Transform, syntax, map or local resolution errors | 0 | 0 |

The [report](expensify.json) includes 8,243 traceable sources and 1,766 empty or marker-only files per platform. It covers the public app graph up to external dependencies and resources. The native hybrid application, third-party packages, FullStory annotations and Re.Pack output are outside this test. Its elapsed times include validation and are separate from the Bluesky cold build measurements.

## Reproduce

After [setup](../../../README.md), run

```sh
npm run build
npm test
npm run test:dev
npm run test:react
npm run bench:verify
npm run setup:expensify
npm run bench:expensify
```

For a new alternating Metro and Vena baseline, run `npm run bench`. Save its printed run directory. To repeat Vena against those controls, pass the directory as the sole argument to `node bench/run.js`. This replaces the generated files in `dist` after Hermes compilation. The retained results in this folder can be inspected with

```sh
node bench/summary.js recheck
node bench/profile.js recheck
node bench/validate.js
node bench/owners.js .bench/run-G9QTcn .bench/run-ruOiX2
npm run bench:scopes
```

The [snapshot test](warm.json) measured five restores per platform. Warm restores are excluded from cold results.
