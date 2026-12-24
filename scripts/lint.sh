#!/bin/sh
# Lints our Blood code. The files are named because the linter would otherwise check downloaded packages too.
set -eu
cd "$(dirname "$0")/.."
exec scripts/blood.sh lint $(git ls-files --cached --others --exclude-standard 'apps/*/src/*.blood' 'packages/*/src/*.blood' ':(exclude)apps/desktop-blood/*')
