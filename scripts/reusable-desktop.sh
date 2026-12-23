#!/bin/sh
# Prints the tag of the release whose Mac app still matches this code, or nothing. The app loads its pages from
# the server, so only its own code, its contract, its icon and the Electron versions count.
set -eu
cd "$(dirname "$0")/.."
dmg=$(gh release list --limit 30 --json tagName --jq '.[].tagName' | while read -r tag; do
  gh release view "$tag" --json assets --jq '.assets[].name | select(endswith(".dmg"))'
done | sed -n 1p)
[ -n "$dmg" ] || exit 0
tag="v$(printf %s "$dmg" | sed 's/^Blob-1-//; s/-arm64\.dmg$//')"
git rev-parse -q --verify "$tag^{commit}" >/dev/null || exit 0
versions() { git show "$1:pnpm-workspace.yaml" | grep -E '^ +electron(-builder)?: [0-9]'; }
if git diff --quiet "$tag" HEAD -- apps/desktop packages/contracts/src/desktop.ts apps/web/public/pwa-512.png \
  && [ "$(versions "$tag")" = "$(versions HEAD)" ]; then echo "$tag"; fi
