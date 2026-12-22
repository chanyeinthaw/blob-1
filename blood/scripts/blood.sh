#!/bin/sh
# Runs the pinned compiler from blood/, e.g. `scripts/blood.sh check`.
set -eu
cd "$(dirname "$0")/.."
exec .toolchain/0.0.19/blood "$@"
