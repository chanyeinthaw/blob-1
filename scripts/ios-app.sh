#!/bin/sh
# Builds the iPhone app in apps/ios on a Mac with Xcode.
#
#   scripts/ios-app.sh        apps/ios/bin/Blob-1.ipa, unsigned: the sideloading app signs it
#   scripts/ios-app.sh sim    apps/ios/bin/sim/Blob-1.app, for the simulator
set -eu
cd "$(dirname "$0")/.."
min=26.0
if [ "${1:-}" = sim ]; then
  sdk=iphonesimulator target=arm64-apple-ios$min-simulator out=apps/ios/bin/sim
else
  sdk=iphoneos target=arm64-apple-ios$min out=apps/ios/bin/Payload
fi
app=$out/Blob-1.app
rm -rf "$out"
mkdir -p "$app"

# The simulator reads the app's identity, which the keychain needs, from the program itself. On an
# iPhone it comes from the signature.
work=$(mktemp -d)
printf '<?xml version="1.0"?><plist version="1.0"><dict><key>application-identifier</key><string>BLOB1.com.blob1.ios</string></dict></plist>' >"$work/identity"
[ $sdk = iphoneos ] || set -- sim -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __entitlements -Xlinker "$work/identity"
mode=${1:-}
[ $# = 0 ] || shift

xcrun --sdk $sdk swiftc -swift-version 5 -enable-bare-slash-regex -default-isolation MainActor -O -whole-module-optimization -parse-as-library -module-name Blob \
  -target $target apps/ios/Sources/*.swift "$@" -o "$app/Blob-1"

# One 1024 pixel icon, from which the system makes the rest.
assets=$work/Assets.xcassets
mkdir -p "$assets/AppIcon.appiconset" "$assets/Logo.imageset"
cp apps/ios/icon.png "$assets/AppIcon.appiconset/icon.png"
cp apps/ios/icon.png "$assets/Logo.imageset/icon.png"
echo '{"info":{"author":"xcode","version":1}}' >"$assets/Contents.json"
# Drawn in the text's colour.
for logo in ChatGPT:chatgpt OpenCode:opencode; do
  mkdir -p "$assets/${logo%%:*}.imageset"
  cp "apps/ios/${logo#*:}.svg" "$assets/${logo%%:*}.imageset/logo.svg"
  echo '{"images":[{"filename":"logo.svg","idiom":"universal"}],"info":{"author":"xcode","version":1},"properties":{"preserves-vector-representation":true,"template-rendering-intent":"template"}}' >"$assets/${logo%%:*}.imageset/Contents.json"
done
# The icons that all apps share: `color-tasks` as it is, and `line-tasks` in the text's colour.
for icon in icons/color/*.svg icons/line/*.svg; do
  set=$assets/$(basename "$(dirname "$icon")")-$(basename "$icon" .svg).imageset
  intent=original
  [ "$(dirname "$icon")" = icons/color ] || intent=template
  mkdir -p "$set"
  cp "$icon" "$set/icon.svg"
  echo '{"images":[{"filename":"icon.svg","idiom":"universal"}],"info":{"author":"xcode","version":1},"properties":{"preserves-vector-representation":true,"template-rendering-intent":"'$intent'"}}' >"$set/Contents.json"
done
echo '{"images":[{"filename":"icon.png","idiom":"universal","platform":"ios","size":"1024x1024"}],"info":{"author":"xcode","version":1}}' >"$assets/AppIcon.appiconset/Contents.json"
echo '{"images":[{"filename":"icon.png","idiom":"universal"}],"info":{"author":"xcode","version":1}}' >"$assets/Logo.imageset/Contents.json"
xcrun actool "$assets" --compile "$app" --platform $sdk --minimum-deployment-target $min --target-device iphone \
  --app-icon AppIcon --output-partial-info-plist "$work/icon.plist" >/dev/null

# iOS wants plain numbers here; the full version is shown in the app's settings.
version=${BLOB_1_VERSION:-0.0.0}
sed -e "s/@VERSION@/$version/" -e "s/@SHORT@/${version%%-*}/" -e "s/@BUILD@/$(echo "$version" | sed 's/^[^-]*$/1/; s/.*-[a-z]*\.//')/" -e "s/@MIN@/$min/" \
  apps/ios/Info.plist >"$app/Info.plist"
/usr/libexec/PlistBuddy -c "Merge $work/icon.plist" "$app/Info.plist"
plutil -lint -s "$app/Info.plist"

if [ "$mode" = sim ]; then
  codesign --force --sign - "$app"
else
  rm -f apps/ios/bin/Blob-1.ipa
  (cd apps/ios/bin && zip -qr Blob-1.ipa Payload)
fi
