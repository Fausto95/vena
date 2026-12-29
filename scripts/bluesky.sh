#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
commit=f48f479098a5b3d0c9d038343a30c838c7feedcd
dir=.bench/bluesky
if [ ! -d "$dir/.git" ]; then
  mkdir -p .bench
  if [ -e "$dir" ]; then echo "Choose an empty benchmark directory" >&2; exit 1; fi
  git init -q "$dir"
  git -C "$dir" remote add origin https://github.com/bluesky-social/social-app.git
  git -C "$dir" fetch --depth=1 origin "$commit"
  git -C "$dir" checkout --detach FETCH_HEAD
fi
if [ ! -e "$dir/vena.config.json" ]; then cp bench/apps/bluesky.json "$dir/vena.config.json"; fi
cd "$dir"
if [ "$(git rev-parse HEAD)" != "$commit" ]; then
  echo "Benchmark checkout has a different revision" >&2
  exit 1
fi
pnpm install --frozen-lockfile --ignore-scripts
# The app's normal postinstall generates TypeScript lexicons and localization modules.
CI= pnpm run postinstall
test -f src/locale/locales/en/messages.ts || { echo 'Missing generated translations' >&2; exit 1; }
