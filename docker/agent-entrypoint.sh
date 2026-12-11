#!/usr/bin/env bash
set -euo pipefail

if [[ "${1:-}" == "rekey" || "${1:-}" == "restore" || "${1:-}" == "import" ]]; then
  exec /usr/local/bin/blob-1 "$@"
fi

if [[ "${1:-}" == "serve" ]]; then
  shift
fi

args=(
  serve
  --data-dir "${BLOB_1_DATA_DIR:-/data}"
  --web "${BLOB_1_WEB:-0.0.0.0:7878}"
)

if [[ -n "${BLOB_1_DIST_DIR:-}" ]]; then
  args+=(--dist-dir "${BLOB_1_DIST_DIR}")
fi

if [[ -n "${BLOB_1_PUBLIC_URL:-}" ]]; then
  args+=(--public-url "${BLOB_1_PUBLIC_URL}")
fi

exec /usr/local/bin/blob-1 "${args[@]}" "$@"
