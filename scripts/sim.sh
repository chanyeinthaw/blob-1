#!/bin/sh
# Random moves against the real code, with rules checked after each. SIM_NAME picks one simulation, SIM_RUNS (100) and
# SIM_STEPS (40) set the size, and SIM_SEED replays one run. A failure prints the command that replays it.
set -eu
cd "$(dirname "$0")/.."
out=$(mktemp)
trap 'rm -f "$out"' EXIT
status=0
scripts/blood.sh test --release --show-output --timeout 3600 packages/simulation -k "${SIM_NAME:-}: " > "$out" 2>&1 || status=$?
# The test runner prints a failed test's output twice. Faults make SQLite complain, which only matters in a replay.
awk '/^blood failure:/ { skip = 1 } /^listed=/ { skip = 0 } !skip' "$out" | { [ -n "${SIM_SEED:-}" ] && cat || grep -v '^sqlite:'; }
exit "$status"
