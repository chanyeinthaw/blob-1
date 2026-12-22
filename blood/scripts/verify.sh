#!/bin/bash
# Builds the Blood tool and compares it with the TypeScript packages. SEEDS sets how many random runs.
set -euo pipefail
cd "$(dirname "$0")/.."
scripts/blood.sh build verify_app.main -o apps/verify/bin/verify
status=0
bun verify/upgrade.ts & upgrade=$!
bun verify/vault.ts & vault=$!
seq 1 "${SEEDS:-24}" | xargs -P 4 -I{} bun verify/storage.ts --seed={} --count=6000 > /tmp/blob-1-storage.txt || status=1
grep -v ' 0 differences' /tmp/blob-1-storage.txt || true
echo "storage: $(grep -c ' 0 differences' /tmp/blob-1-storage.txt || true) of ${SEEDS:-24} random runs match"
seq 1 "${SEEDS:-24}" | xargs -P 4 -I{} bun verify/memory.ts --seed={} > /tmp/blob-1-memory.txt || status=1
grep -v ' 0 differences' /tmp/blob-1-memory.txt || true
echo "memory: $(grep -c ' 0 differences' /tmp/blob-1-memory.txt || true) of ${SEEDS:-24} random runs match"
wait $upgrade || status=1
wait $vault || status=1
exit $status
