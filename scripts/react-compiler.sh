#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
commit=1b0219680d63876a5254cb44dea15bc566f69f43
dir=.bench/react-compiler
if [ ! -d "$dir/.git" ]; then
  mkdir -p .bench
  git init -q "$dir"
  git -C "$dir" remote add origin https://github.com/react/compiler.git
  git -C "$dir" fetch --depth=1 origin "$commit"
  git -C "$dir" checkout --detach FETCH_HEAD
fi
test "$(git -C "$dir" rev-parse HEAD)" = "$commit" || {
  echo "Expected react/compiler revision $commit" >&2
  exit 1
}
test -z "$(git -C "$dir" status --porcelain -- crates/oxc_react_compiler/fixtures crates/oxc_react_compiler/tests/snapshots)" || {
  echo "Expected clean compiler fixtures and snapshots" >&2
  exit 1
}
