# Vena

An experimental JavaScript bundler for React Native and Expo on iOS and Android. Vena builds a dependency graph, writes a bundle with an indexed source map and can serve local edits over Fast Refresh.

[Getting started](#build-from-source) · [Project configuration](docs/guide.md) · [React Compiler in Blood](docs/compiler.md) · [Benchmarks](BENCHMARKS.md)

## Build from source

The tested host is Apple Silicon with Xcode command line tools and Node 22.18 or newer. The toolchain script installs a checksum-pinned Blood compiler locally.

```sh
git clone https://github.com/Fausto95/vena.git
cd vena
npm ci --ignore-scripts
npm run toolchain
npm run build
npm test
```

## Bundle an app

Install the app's dependencies first. Run these commands from the Vena directory, replacing `/path/to/app` with the project root.

```sh
node build/src/cli.js bundle --root /path/to/app --platform ios -o dist/main.jsbundle
node build/src/cli.js bundle --root /path/to/app --platform android -o dist/index.android.bundle
```

Vena reads `package.json` and looks for platform entries. Use `--entry-file` to choose an entry, `--assets-dest` to copy resources, and `--config` to load a supported Metro configuration. Outputs are relative to the shell.

## Try the example

```sh
npm run setup:apps
node build/src/cli.js dev --root example/legacy --port 8139
```

Open `exp://127.0.0.1:8139` in Expo Go for SDK 52 on an iOS simulator. On an Android emulator, run `adb reverse tcp:8139 tcp:8139` first. [See the example running on both platforms](docs/guide.md#development-server).

## Cold builds

On an Apple M3 Pro, 59 of 60 ordinary Bluesky CLI builds in the latest series finished in under a second. Two of the six separate builds that also wrote graph audits finished under a second.

| Production JavaScript + source map | iOS median | Android median |
| :--- | ---: | ---: |
| Bluesky CLI, 30 builds per platform | 658 ms | 632 ms |
| Bluesky with graph audit, 3 builds per platform | 1.370 s | 1.499 s |
| Expensify with graph audit, 3 builds per platform | 1.151 s | 1.133 s |

These timings exclude Hermes bytecode generation. [See the setup and all samples](BENCHMARKS.md).

## How it works

The [Blood core](native/) scans modules, tracks lexical scope, rewrites imports and exports, plans React caches, orders dependencies and links factories. The [TypeScript host](src/) resolves packages, distributes work to threads and writes bundles. Oxc handles general syntax lowering, optimization and Fast Refresh. Standard builds run without Babel or SWC.

## Compatibility

Vena has built the full Bluesky and Expensify JavaScript graphs on both platforms. Tests cover bare React Native, Expo, Router, hoisted dependencies and selected Metro hooks. Dependency ordering and React cache allocation still differ from Metro. Custom Babel plugins, dynamic Expo configuration and arbitrary Metro transformers need separate support.

The [guide](docs/guide.md) covers native build flags, source adapters and test commands.
