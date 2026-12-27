#!/bin/sh
# Replaces the Mac app with a release of it, then opens the new one once the old one has quit.
# The app runs it (`local update`); its last line of output is why it failed.
#
#   update-app.sh VERSION /Applications/Blob-1.app
set -eu
version=$1 app=$2
base="${BLOB_1_RELEASE_BASE_URL:-https://github.com/chanyeinthaw/blob-1/releases/download}/v$version"
zip="Blob-1-$version-arm64.zip"
fail() { echo "$1" >&2; exit 1; }
plist() { /usr/libexec/PlistBuddy -c "Print $2" "$1/Contents/Info.plist"; }

# macOS runs an app that still carries its download mark from a copy it cannot change.
case "$app" in */AppTranslocation/*) fail "Move Blob-1 to the Applications folder first" ;; esac
[ -d "$app" ] || fail "The app is not at $app"
# Beside the app, so that swapping the two is only a rename.
work="$(mktemp -d "$(dirname "$app")/.blob-1-update.XXXXXX" 2>/dev/null)" || fail "Cannot write to $(dirname "$app")"
trap 'rm -rf "$work"' EXIT

curl -fsSL --retry 3 "$base/SHA256SUMS" -o "$work/SHA256SUMS" 2>/dev/null || fail "Cannot download the update"
curl -fsSL --retry 3 "$base/$zip" -o "$work/$zip" 2>/dev/null || fail "Cannot download the update"
expected="$(grep " \*\{0,1\}$zip\$" "$work/SHA256SUMS" | cut -d' ' -f1)"
[ -n "$expected" ] && [ "$(shasum -a 256 "$work/$zip" | cut -d' ' -f1)" = "$expected" ] || fail "The download is damaged"
ditto -x -k "$work/$zip" "$work/new" || fail "Cannot unpack the update"
new="$(find "$work/new" -maxdepth 1 -name '*.app')"
[ -d "$new" ] || fail "The update holds no app"
xattr -dr com.apple.quarantine "$new" 2>/dev/null || true
codesign --verify "$new" 2>/dev/null || fail "The update is damaged"
[ "$(plist "$new" CFBundleIdentifier)" = "$(plist "$app" CFBundleIdentifier)" ] || fail "The update is another app"
[ "$("$new/Contents/MacOS/blob-1-app" --version 2>/dev/null)" = "blob-1 v$version" ] || fail "The update does not run on this Mac"

# The app started the program that started this.
running="$(ps -o ppid= -p "$PPID" | tr -d ' ')"
mv "$app" "$work/old.app" || fail "macOS did not let Blob-1 replace itself"
mv "$new" "$app" || { mv "$work/old.app" "$app"; fail "macOS did not let Blob-1 replace itself"; }

# Goes on by itself, in a process group of its own, when this script and the app have ended.
trap - EXIT
set -m
(
  n=0
  while kill -0 "$running" 2>/dev/null && [ $n -lt 200 ]; do sleep 0.1; n=$((n + 1)); done
  open "$app"
  # A version that does not stay up is taken back.
  sleep 8
  if ! pgrep -fx "$app/Contents/MacOS/blob-1-app" >/dev/null; then
    mv "$app" "$work/bad.app" && mv "$work/old.app" "$app" && open "$app"
  fi
  rm -rf "$work"
) </dev/null >/dev/null 2>&1 &
echo true
