#!/bin/sh
# Installs the pinned Blood compiler into blood/.toolchain, so nothing is written outside the repo.
set -eu
cd "$(dirname "$0")/.."
version=0.0.19
case "$(uname -sm)" in
  "Darwin arm64") host=macos-arm64 ;;
  "Linux x86_64") host=linux-x86_64 ;;
  "Linux aarch64") host=linux-arm64 ;;
  *) echo "Blood has no prebuilt compiler for $(uname -sm)" >&2; exit 1 ;;
esac
dir=.toolchain/$version
[ -x "$dir/blood" ] && exit 0
archive=blood-$version-$host.tar.gz
base=https://github.com/anomalyco/blood/releases/download/v$version
mkdir -p "$dir"
curl -fsSL "$base/$archive" -o "$dir/$archive"
curl -fsSL "$base/SHA256SUMS.txt" -o "$dir/SHA256SUMS.txt"
(cd "$dir" && grep "  $archive\$" SHA256SUMS.txt > sum &&
  if command -v sha256sum >/dev/null; then sha256sum -c sum; else shasum -a 256 -c sum; fi &&
  tar xzf "$archive" && rm "$archive" sum)
