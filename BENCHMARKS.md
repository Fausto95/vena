# Vena 0.10 benchmarks

Measurements on an Apple M3 Pro running macOS arm64 with eight workers. Cold means a new process and a fresh output directory with no prior graph, transform cache or Vena snapshot. Operating system file caches were left enabled. The timer includes startup, input reads, resolution, transforms, linking, writing unminified production JavaScript and indexed source maps, and hashing. Hermes bytecode compilation runs separately.

## Bluesky

[Bluesky source](https://github.com/bluesky-social/social-app/tree/f48f479098a5b3d0c9d038343a30c838c7feedcd) · `index.ts` · Node 24.22.1 · React Native 0.89.1 · Expo 59.0.7 · Metro 0.88.2

### CLI builds

The [CLI runner](bench/cold-cli.js) alternated iOS and Android, waited one second before each invocation and passed `--reset-cache`. It verified every written bundle and source map against the independent audit hashes after timing all 60 invocations.

| Platform | Under 1 s | Median | p95 | Slowest |
| :--- | ---: | ---: | ---: | ---: |
| iOS | 30/30 | 657.96 ms | 802.01 ms | 915.74 ms |
| Android | 29/30 | 631.74 ms | 722.74 ms | 1874.84 ms |

[All 60 CLI samples](bench/results/cold-cli.json) · [Version 0.9 results](bench/results/v0.9/BENCHMARKS.md)

An [earlier series](bench/results/v0.10-intermediate/cold-cli.json) before the final ordering and resolver changes had 30/30 iOS and 29/30 Android builds under one second. The slowest Android build took 1.546 s, including 1.308 s in the graph phase. Both series include every sample.

### Stock Metro comparison

Both engines write a graph audit here. The [runner](bench/run.js) reused three previously measured stock Metro builds per platform after checking the revision, settings and bundle hashes. The Vena child processes receive no reference graph or build output. The [guard](test/no-babel.ts) blocks Babel and SWC in Vena workers. Metro and the independent reference tests run in separate processes.

| Platform | Stock Metro median | Vena, three cold builds | Vena median |
| :--- | ---: | ---: | ---: |
| iOS | 31.619 s | 0.869, 1.480, 1.370 s | 1.370 s |
| Android | 31.988 s | 1.823, 0.667, 1.499 s | 1.499 s |

Stock Metro took about 23 times as long on iOS and 21 times as long on Android by median build time. Two of six audited Vena samples finished under one second. The timing difference between the two runs includes host variability as well as audit work. The results do not establish a one-second upper bound.

The [profile](bench/results/profile-after.json) places most of the wall time in the graph phase, with 1,184 ms on iOS and 1,211 ms on Android at the median. Resolution took 670 and 665 ms inside that phase. General syntax lowering and Blood's module and React pass used the most cumulative worker time. Workers overlap, so their times cannot be added to wall time.

The [snapshot test](bench/results/warm.json) restored unchanged outputs in 62–66 ms across ten launches. These samples are excluded from both cold series. Independent [compiler checks](bench/results/verify.json) compared dependencies on 507 scripts and found no differences.

[Stock controls](bench/results/expo.json) · [Audited samples](bench/results/recheck.json) · [Registry, hashes and source maps](bench/results/validation.json)

### What matched Metro

| Check | iOS | Android |
| :--- | ---: | ---: |
| First-party scripts in common | 2,700 | 2,701 |
| Shared normalized sources | 6,792 | 6,777 |
| Different targets or repeat counts | 0 | 0 |
| Sources with different dependency order | 272 | 269 |
| Identical asset records | 311 | 317 |
| Native view registrations matched | 75 | 73 |
| Generated Worklets, both engines | 1,012 | 1,019 |
| Message IDs counted with equal frequencies | 6,322 | 6,326 |
| Compiler-runtime importers, same set | 1,175 | 1,178 |
| Importers with identical cache-size sequences | 149 | 150 |
| Cache calls, Metro / Vena | 2,487 / 2,480 | 2,487 / 2,481 |
| Cache slots, Metro / Vena | 62,744 / 46,467 | 62,811 / 46,557 |

Additional builds with `VENA_VERIFY_RESOLVER=1` matched the audited JavaScript and source maps byte for byte. The [comparison](bench/results/summary.json) excludes generated Worklet paths and Babel/Oxc helper modules from the normalized dependency check. It compares Worklet counts and ownership separately. Raw module totals differ by six and raw dependency slots by eleven per platform. Module ordering, bundle bytes, maps and bytecode differ. Registry checks and Hermes compilation do not establish runtime parity.

Compared with [0.9](bench/results/v0.9/owners.json), ordering differences fell from 444 to 272 on iOS and from 442 to 269 on Android. The [file-by-file report](bench/results/order-delta.json) lists 172 fixes on iOS and 173 on Android. No previously matching source gained an order difference on either platform.

Exact cache-size sequences rose from 132 per platform to 149 and 150. The overall slot deficit grew by 810 on iOS and 801 on Android. The [cache analysis](bench/results/owners.json) counts calls and slots. [Lexical validation](bench/results/scopes.json) found no out-of-scope bindings in 25,886 generated reads on iOS and 25,940 on Android. The [React Compiler notes](docs/compiler.md) describe the separate upstream snapshot comparison.

## Expensify

[Public app source](https://github.com/Expensify/App/tree/c06878ee70c941a110061b1dc746dfd8b2a8b00a) · `index.js` · React Native 0.88.1 · Worklets 0.14.1

The [full build](bench/expensify-full.js) follows the actual entry through packages, generated Worklets and assets. These are Vena-only timings. Expensify normally uses Re.Pack.

| Platform | Three cold builds | Median | Factories | Dependency slots | Hermes bytecode |
| :--- | ---: | ---: | ---: | ---: | ---: |
| iOS | 1.484, 1.102, 1.151 s | 1.151 s | 15,252 | 96,410 | 58,146,312 B |
| Android | 1.150, 1.133, 1.113 s | 1.133 s | 15,202 | 96,220 | 58,125,136 B |

The runner checks repeated JS and map hashes, module registrations, target IDs and source map offsets. It compiles each platform's output with `hermesc -O` outside the timer. Hermes warned about unresolved runtime globals and some dependency code. The [full report](bench/results/expensify-full.json) includes bytecode hashes and timings. The [isolated source benchmark](bench/results/expensify.json) parsed 10,009 tracked scripts per platform. Additional CLI builds matched both timed bundles and source maps byte for byte. A lexical check of 79,229 generated cache reads on iOS and 79,043 on Android found no out-of-scope bindings.

Expensify requested Node 26.12.1, which was unavailable on this host. These runs used Node 24.16.0, npm 11.9.0 and Bun 1.4.2 with engine enforcement and installation scripts disabled. The app's patch step ran separately. Private hybrid features, full app launches and signed native builds were outside this test.

## Reproduce

The [Bluesky](bench/apps/bluesky.json) and [Expensify](bench/apps/expensify.json) setup files contain the app-specific resolver and compiler settings. The engine does not inspect the package name to select these settings.

After [building Vena](README.md#build-from-source), use pnpm for Bluesky and npm plus Bun for Expensify. Keep the two Bluesky run directories printed by the runner. Replace the sample directory names below with those paths. Run one benchmark at a time because they share the disposable app checkouts and reports.

```sh
npm run setup:bluesky
npm run bench
node bench/run.js .bench/run-BASELINE
node bench/validate.js
node bench/owners.js .bench/run-BASELINE .bench/run-RECHECK --details
node bench/summary.js recheck
node bench/profile.js recheck
npm run bench:scopes
npm run bench:series
npm run test:react
npm run bench:react
npm run bench:verify
npm run bench:warm

npm run setup:expensify:full
npm run bench:expensify:full
npm run bench:expensify
```

`--details` writes `.bench/bluesky-differences.json` with the first differing target for each source and both cache-size sequences for each differing importer. The owner check verifies that these differences agree across rounds. The CLI series holds all outputs until verification completes, so allow several gigabytes of free space.

If you kept a previous Vena run of the same app revision, compare the first audit of each run against the same Metro reference.

```sh
node build/bench/order-delta.js .bench/run-BASELINE .bench/run-PREVIOUS .bench/run-RECHECK
```

The [comparison](bench/order-delta.ts) reports fixed, remaining and newly misordered sources on both platforms. It exits with an error on a new ordering regression, even when the total improves. A changed graph or repeat count fails the check separately.
