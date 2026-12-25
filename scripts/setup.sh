#!/bin/sh
# Installs the pinned Blood compiler and psychoscript's source into .toolchain, so nothing is written outside the repo.
set -eu
cd "$(dirname "$0")/.."
version=0.0.22

# The JavaScript interpreter for code mode. Its package sits in a subfolder of a larger repository, which `blood pkg`
# cannot fetch, so it is a workspace member instead. Its tests are left out, and `psychoscript.patch` is applied.
script_rev=430022e57b26604c9ea329e3c05abd0f8b3e83ba
script=.toolchain/psychoscript
script_mark="$script_rev $(cksum <scripts/psychoscript.patch)"
if [ "$(cat "$script/rev" 2>/dev/null)" != "$script_mark" ]; then
  rm -rf "$script" "$script.tmp"
  git init -q "$script.tmp"
  git -C "$script.tmp" fetch -q --depth 1 https://github.com/anomalyco/psychoscript.git "$script_rev"
  git -C "$script.tmp" checkout -q FETCH_HEAD -- blood/psychoscript/src blood/psychoscript/package.blood LICENSE
  git -C "$script.tmp" apply "$PWD/scripts/psychoscript.patch"
  mkdir -p "$script"
  mv "$script.tmp/blood/psychoscript/src" "$script.tmp/blood/psychoscript/package.blood" "$script.tmp/LICENSE" "$script/"
  find "$script/src" -name '*_tests.blood' -delete
  sed -i.saved 's/name: "regex", /name: "regex", source: .Blood, /' "$script/package.blood"
  rm -rf "$script/package.blood.saved" "$script.tmp"
  echo "$script_mark" >"$script/rev"
fi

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
