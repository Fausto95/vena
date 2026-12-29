# Using Vena

Vena builds React Native and Expo JavaScript bundles for iOS and Android. Its compiler core is written in Blood. The Node host and tests are strict TypeScript. See the [benchmark report](../BENCHMARKS.md) for measured cold times, validation coverage and remaining differences from Metro.

## Build and run

Use Node 22.18 or newer, its Node-API headers, a C compiler and Blood 0.0.26. On macOS arm64 with the Xcode command line tools, run these commands from the Vena directory.

```sh
npm ci --ignore-scripts
npm run toolchain
npm run build
npm test
```

The [toolchain installer](../scripts/toolchain.sh) verifies the archive digest before extracting Blood to `.tools`. Elsewhere, install a matching Blood release on PATH. Set `NODE_INCLUDE` if Node headers are outside the installation prefix. Only macOS arm64 was tested. The [build script](../scripts/build.sh) runs Blood checks and tests, builds the native module, and emits the CLI, workers and tests under `build/`.

Use an app with its dependencies already installed. Vena selects the first available entry in this order. A command-line entry overrides `vena.config.json`, which overrides `package.json` main. Without those settings it looks for `index` with native platform extensions, then Expo's AppEntry for projects with an App component. A missing explicit entry raises an error.

```sh
node build/src/cli.js bundle --root /path/to/app --platform ios -o dist/main.js
node build/src/cli.js bundle --root /path/to/app --platform android -o dist/index.android.bundle
node build/src/cli.js dev --root /path/to/app --port 8081
```

Inputs are relative to the app root. Output paths are relative to the shell. Vena writes an indexed source map next to each bundle. The CLI accepts these common React Native build flags.

```sh
node build/src/cli.js bundle --root /path/to/app --entry-file index.js \
  --platform android --dev false --minify false --max-workers 8 \
  --bundle-output dist/index.android.bundle --sourcemap-output dist/index.android.map \
  --assets-dest dist/res
```

Android resource export uses the app's `@react-native/asset-utils` or the older community CLI's asset utilities. iOS uses scaled filenames under the asset directory. Use separate output folders for the platforms. The bundle command produces JS and maps. Recompile Hermes bytecode after changing the JS. The full benchmark commands run Hermes separately.

## Project settings

[Project discovery](../src/project.ts) looks for app-local, nested and hoisted framework dependencies. The [resolver](../src/resolver.ts) uses native platform extensions, package exports, React Native and browser redirects, and TypeScript or JavaScript config paths. Expo Router uses the app's installed entry, a [static context](../src/context.ts) generated from the route files, and synchronous route loading. Vena reads static Expo settings from `app.config.json` or `app.json`, including the Expo Router plugin's `root` and `experiments.reactCompiler`. The default route folder is `src/app` when present, otherwise `app`. Vena configuration takes precedence over Expo settings.

Vena inlines direct `process.env.EXPO_PUBLIC_*` reads. It takes public values from `.env`, the mode-specific file, `.env.local`, the mode-specific local file, then the shell. Later values take priority. Mode is development for the dev server and production for release bundles. Use `EXPO_NO_DOTENV=1` to skip the files or `EXPO_NO_CLIENT_ENV_VARS=1` to disable public substitution. Values use Node's dotenv parser without variable expansion. Only put public data in those variables.

Use an optional `vena.config.json` in the app root for overrides. For example, a project with a custom entry, a local alias and an extra asset extension can use

```json
{
  "entry": "src/main.tsx",
  "aliases": { "@ui": "./src/components" },
  "assetExts": ["model"],
  "reactCompiler": false
}
```

For bare imports, the longest matching `aliases` key wins. Relative targets start at the app root. For first-party imports without an alias, Vena checks `tsconfig.json` or `jsconfig.json`, including inherited paths, wildcard patterns, fallback targets and `baseUrl`. It selects the platform variant after expanding the path, even if `moduleSuffixes` lists both platforms.

Additional settings include `expo`, `routerRoot` and `sourceExts`. Extra extensions require syntax the compiler understands. React memoization is enabled for production first-party code when the installed React exposes `react/compiler-runtime`. The per-function opt-out is `"use no memo"`.

| Setting | Behavior |
| --- | --- |
| `emptyModules` | Each rule has a `request` regex and an optional `from` regex for the importer path. Matching requests resolve to an empty module before alias expansion. |
| `publicEnvDefaults` | Supplies fallback strings for `EXPO_PUBLIC_*` keys. Files and shell variables take priority. |
| `importForwarding` | Passes `moduleNames` and `relativePaths` to a compatible native Worklets Oxc plugin. |

The benchmark setup scripts copy the [Bluesky](../bench/apps/bluesky.json) and [Expensify](../bench/apps/expensify.json) settings into each checkout as `vena.config.json` only if that file is absent. Existing checkouts can rerun setup or copy the corresponding file. Package names have no effect on the resolver.

## Native build scripts

Vena accepts `bundle` and Expo's `export:embed` spelling. For a React Native Xcode bundle phase, set `CLI_PATH` to the absolute path of `build/src/cli.js` and `BUNDLE_COMMAND` to `bundle` before invoking the React Native script. For a Gradle project, the equivalent settings in the app module are

```groovy
react {
    cliFile = file("/absolute/path/to/vena/build/src/cli.js")
    bundleCommand = "bundle"
}
```

These settings assume the bundling process starts in the app root. Xcode and Gradle still handle native configuration, Hermes, packaging and signing. Vena accepts `--config-cmd` and `--load-config` as metadata and never runs those commands. The integration suite exercises CLI invocations. It does not produce signed archives.

## Metro configuration and source transforms

Use `--config metro.config.cjs` or set `"metroConfig": "./metro.config.cjs"` in `vena.config.json`. This runs project code, so use a trusted config. The export can be an object, promise or function receiving `{ projectRoot }`. The [supported resolver settings](../src/metro.ts) include module search paths, main fields, extensions, package conditions, exports and `resolveRequest`. Delegate other requests to `context.resolveRequest(context, name, platform)`.

For a synchronous source transform, set `"transformer": "./adapter.cjs"` in `vena.config.json` or set Metro's `transformer.venaTransformerPath` to `require.resolve('./adapter.cjs')`. Add the extension to `sourceExts` and ensure it is absent from `assetExts`. A minimal adapter for importing text from `.note` files looks like this.

```js
exports.transform = ({ src, filename }) => {
  if (!filename.endsWith('.note')) return { code: src }

  return { code: 'export default ' + JSON.stringify(src) }
}
```

The worker invokes the adapter on real source files before the normal compiler. Return JavaScript or TypeScript in `code` and optionally a source `map`. A Metro Babel transformer that returns an AST needs a separate adapter.

## Development server

The development server binds to loopback. It accepts `/index.bundle?platform=ios`, explicit local entries and Expo's virtual entry. It serves registered assets, maps and WebSocket updates for local edits. `--snapshot` opts into checking previous outputs and input stamps for single-root apps. Builds with exported assets, callbacks or virtual inputs may bypass snapshot reuse. All cold measurements disable snapshots.

HTTP requests and WebSocket upgrades require a loopback `Host` (`localhost`, `127.0.0.1` or `[::1]`). If a port is included it must match the server. An `Origin` header must also identify a loopback address. Vena returns 403 for blocked requests, 400 for malformed requests and 500 with a JSON error for build failures. If a stream fails after output starts, Vena closes that response. Subsequent requests can retry.

Within a live session, Vena checks the inode, change time, modification time and size of each source before reusing a transform. It resolves graph edges again and rebuilds virtual modules and assets. Custom Metro configurations and source adapters disable this cache. The `X-Vena-Reused` response header reports the number of transforms reused.

The [counter example](../example/legacy/index.tsx) ran in Expo Go for SDK 52 on an iOS simulator and Android emulator. A tap changed the counter from zero to one on each. The server reads a static SDK version or derives it from the installed Expo package.

<p>
  <img src="screens/ios.png" width="220" alt="iOS simulator showing the Vena counter at one">
  <img src="screens/android.png" width="220" alt="Android emulator showing the Vena counter at one">
</p>

To reproduce, run `npm run setup:apps`, then `node build/src/cli.js dev --root example/legacy --port 8139`. For Android, run `adb reverse tcp:8139 tcp:8139`. Open `exp://127.0.0.1:8139` in the matching Expo Go build.

## Compiler and validation

- [Scope analysis](../native/scope.blood), [module lowering](../native/modules.blood), [dependency numbering](../native/slots.blood) and [React cache planning](../native/react.blood) use Blood's scanner and printer. The compiler avoids a second JavaScript AST for module rewriting.
- Blood also handles Flow erasure, native view metadata, Lingui macros, platform selection, dependency graph ordering, factory linking and single-source map composition. The [transform host](../src/compiler.ts) uses Oxc for the wider syntax grammar, optimizations, async-generator lowering and Refresh. For legacy React Native runtimes, TypeScript also lowers classes for older Hermes parsers. Multi-source maps use the general remapping library.
- The [load guard](../test/no-babel.ts) blocks Babel, SWC and several previous JavaScript preprocessing packages in the Vena tests and timed builds. The independent stock Metro and Babel checks run separately using Bluesky's dependencies.
- `npm run format`, `npm run format:check` and `npm run typecheck` cover source and tests. The standalone compiler and portable bundle mode remain available.

```sh
node build/src/cli.js compile example/Badge.tsx --native-only -o dist/Badge.js
node build/src/cli.js portable example/index.ts --native-only --platform ios -o dist/main.js
npm run setup:apps
npm run test:apps
```

The [mobile integration suite](../test/projects.integration.ts) builds six temporary apps for each platform. The [current fixture](../example/mobile/package-lock.json) provides React Native 0.89, Expo 59 and Expo Router. The [older fixture](../example/legacy/package-lock.json) provides React Native 0.76 with React 18 and no Expo. These builds exercise platform variants, hoisted dependencies, native view registration, aliases, route inclusion and exclusion, source maps and resource export. React 18 skips memoization and uses the installed framework's individual native view helpers.

## App benchmarks

```sh
npm run setup:bluesky
npm run test:dev
npm run test:react
npm run bench
npm run setup:expensify:full
npm run bench:expensify:full
npm run bench:expensify
```

Bluesky setup uses pnpm. Expensify setup installs the pinned public checkout's dependencies with lifecycle scripts disabled and uses Bun for the app's patch step. Run `npm run setup:expensify` for the smaller isolated source test. The [full benchmark](../bench/expensify-full.js) follows the actual entry through packages, assets and generated Worklets. It checks hashes across repeated builds, module registrations, dependency targets, map offsets and optimized Hermes compilation.

## Limits

Only the Metro options described above are supported. Dynamic Expo configuration, arbitrary Babel plugins and Re.Pack loaders are unsupported. Web builds, server routes, signed releases and physical devices remain unverified. The Blood transforms cover subsets of Flow, Lingui, codegen and [React Compiler](compiler.md). React optimization assumes pure rendering and immutable inputs. Slot order, cache placement, emitted code, maps and bytecode differ from stock Metro. The Bluesky and Expensify checks validate bundles and bytecode. Full app launches remain unverified.
