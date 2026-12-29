#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p build
if [ -x .tools/blood ]; then BLOOD="$PWD/.tools/blood"; fi
BLOOD="${BLOOD:-blood}"
(cd native && "$BLOOD" check && "$BLOOD" test && "$BLOOD" build --release --emit staticlib --emit-header ../build/vena.h -o ../build/libvena.a)
headers="${NODE_INCLUDE:-$(node -p "require('path').resolve(process.execPath,'../../include/node')")}"
case "$(uname)" in
  Darwin) set -- -bundle -undefined dynamic_lookup ;;
  Linux) set -- -shared -fPIC -lpthread -ldl -lm ;;
  *) echo "Unsupported platform" >&2; exit 1 ;;
esac
cc -std=c11 -O3 -Wall -I"$headers" -Ibuild native/bridge.c build/libvena.a "$@" -o build/vena.next.node
mv build/vena.next.node build/vena.node
npm run build:ts
