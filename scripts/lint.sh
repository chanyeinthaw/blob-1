#!/bin/sh
# Lints our Blood code. The files are named because the linter would otherwise check downloaded packages too.
set -eu
cd "$(dirname "$0")/.."
# The server and its apps have to speak the same protocol.
spoken=$(sed -n 's/.*PROTOCOL: i64 = \([0-9]*\)$/\1/p' apps/server/src/replies.blood; sed -n 's/^export const PROTOCOL = \([0-9]*\)$/\1/p' packages/contracts/src/protocol.ts; sed -n 's/.*static let speaks = \([0-9]*\)$/\1/p' apps/ios/Sources/Server.swift)
[ "$(echo "$spoken" | wc -l)" = 3 ] && [ "$(echo "$spoken" | sort -u | wc -l)" = 1 ] || { echo "PROTOCOL differs between the server, packages/contracts and the iPhone app:" $spoken >&2; exit 1; }
exec scripts/blood.sh lint $(git ls-files --cached --others --exclude-standard 'apps/*/src/*.blood' 'packages/*/src/*.blood' ':(exclude)apps/desktop/*')
