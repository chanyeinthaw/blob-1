#!/bin/bash
# Builds the Blood tool and compares it with the TypeScript packages. SEEDS sets how many random runs.
set -euo pipefail
cd "$(dirname "$0")/.."
scripts/blood.sh build verify_app.main -o apps/verify/bin/verify
mkdir -p apps/server/bin
scripts/blood.sh build server.main -o apps/server/bin/blob-1
status=0
bun verify/catalog.ts --check || status=1
bun verify/upgrade.ts & upgrade=$!
bun verify/vault.ts & vault=$!
seeds=${SEEDS:-24}
# Usage: many NAME SCRIPT [OPTION...]: one run per seed, showing only what differs.
many() {
  local name=$1 out="/tmp/blob-1-$1.txt"
  shift
  seq 1 "$seeds" | xargs -P 5 -I{} bun "$@" --seed={} > "$out" || status=1
  grep -v ' 0 differences' "$out" || true
  echo "$name: $(grep -c ' 0 differences' "$out" || true) of $seeds random runs match"
}
(scripts/blood.sh test --release packages/native && scripts/blood.sh test --release packages/harness) | grep "^ok" || status=1
(many storage verify/storage.ts --count=6000; many memory verify/memory.ts; many engine verify/engine.ts; many parallel verify/engine.ts --parallel=1; exit $status) & stores=$!
(many backup verify/backup.ts; many llm verify/llm.ts; many environment verify/environment.ts; many skills verify/skills.ts; many mcp verify/mcp.ts; many messenger verify/messenger.ts; many automation verify/automation.ts; exit $status) & services=$!
(many agent verify/agent.ts; many server verify/server.ts; many features verify/features.ts; exit $status) & agent=$!
wait $agent || status=1
wait $stores || status=1
wait $services || status=1
wait $upgrade || status=1
wait $vault || status=1
exit $status
