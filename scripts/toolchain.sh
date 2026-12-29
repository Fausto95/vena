#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
if [ "$(uname -s)-$(uname -m)" != Darwin-arm64 ]; then
  echo 'Install Blood 0.0.26 for this host and put blood on PATH.' >&2
  exit 1
fi
mkdir -p .tools
archive=.tools/blood.tar.gz
curl -fsSL --retry 2 -o "$archive" https://github.com/anomalyco/blood/releases/download/v0.0.26/blood-0.0.26-macos-arm64.tar.gz
echo "d057a989731a975d68da322a5cee546b72dff5a0553ae9a7df0bf3cdbe2bf028  $archive" | shasum -a 256 -c -
tar -xzf "$archive" -C .tools
.tools/blood --version
