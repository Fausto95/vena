#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
commit=c06878ee70c941a110061b1dc746dfd8b2a8b00a
dir=.bench/expensify
if [ ! -d "$dir/.git" ]; then
  mkdir -p .bench
  if [ -e "$dir" ]; then echo "Choose an empty benchmark directory" >&2; exit 1; fi
  git init -q "$dir"
  git -C "$dir" remote add origin https://github.com/Expensify/App.git
fi
if ! git -C "$dir" rev-parse --verify HEAD >/dev/null 2>&1; then
  git -C "$dir" fetch --depth=1 origin "$commit"
  git -C "$dir" checkout --detach FETCH_HEAD
fi
if [ "$(git -C "$dir" rev-parse HEAD)" != "$commit" ]; then
  echo "Benchmark checkout has a different revision" >&2
  exit 1
fi
if [ ! -e "$dir/vena.config.json" ]; then cp bench/apps/expensify.json "$dir/vena.config.json"; fi
# Only the native Worklets plugin is needed for an isolated source test.
# Use the app's locked tarball and verify it before extracting the binding.
node - <<'JS'
const fs = require('node:fs')
const {hash} = require('node:crypto')
const {execFileSync} = require('node:child_process')
const pkg = require('./.bench/expensify/package-lock.json').packages['node_modules/react-native-worklets']
const dir = '.bench/expensify-tools/node_modules/react-native-worklets'
fs.mkdirSync(dir,{recursive:true})
const archive = '.bench/expensify-tools/worklets-'+pkg.version+'.tgz'
if (!fs.existsSync(archive)) execFileSync('curl',['-fsSL',pkg.resolved,'-o',archive])
if ('sha512-'+hash('sha512',fs.readFileSync(archive),'base64') !== pkg.integrity)
  throw Error('Worklets integrity mismatch in '+archive)
execFileSync('tar',['-xzf',archive,'-C',dir,'--strip-components=1','package/plugin-oxc','package/package.json'])
JS
if [ "${1:-}" = "--full" ]; then
  cd "$dir"
  # Install public dependencies only. The full postinstall also configures
  # developer tools that are unrelated to the native JS bundle.
  GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=url.https://github.com/.insteadOf \
    GIT_CONFIG_VALUE_0=ssh://git@github.com/ npm ci --prefer-offline \
    --engine-strict=false --ignore-scripts --no-audit --no-fund
  bun scripts/applyPatches.ts
fi
