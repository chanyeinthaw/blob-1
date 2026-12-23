#!/bin/sh
# Builds the Rust library and copies it into packages/native, because Blood only links files inside a package.
set -eu
cd "$(dirname "$0")/.."
# mise's cargo shim ignores rust-toolchain.toml, so name the version.
if command -v mise >/dev/null; then cargo="mise x rust@1.98.1 -- cargo"; else cargo=cargo; fi
(cd native && $cargo build --release)
mkdir -p packages/native/lib
cmp -s native/target/release/libblob_native.a packages/native/lib/libblob_native.a ||
  cp native/target/release/libblob_native.a packages/native/lib/libblob_native.a
