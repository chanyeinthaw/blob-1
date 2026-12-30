#!/bin/sh
# Builds the native app in apps/desktop into apps/desktop/bin/blob-1-app$suffix. Everything it needs is fetched
# into .toolchain, and the workspace is staged in .blood so the server's checks never see it.
#
#   scripts/native-app.sh            build
#   scripts/native-app.sh shot PNG   build, then draw the window into PNG without a display (Linux)
#
# A shot signs in to BLOB_1_SERVER with BLOB_1_PASSWORD and opens BLOB_1_PAGE.
set -eu
cd "$(dirname "$0")/.."
root=$PWD
scripts/setup.sh

blood_version=0.0.26
src=.toolchain/blood-src-$blood_version
if [ ! -d "$src" ]; then
  rm -rf "$src.tmp"
  git clone -q --depth 1 --branch "v$blood_version" https://github.com/anomalyco/blood.git "$src.tmp"
  mv "$src.tmp" "$src"
fi

# BLOB_1_STAGE names a separate stage, so several builds can run at once.
suffix=${BLOB_1_STAGE:+-$BLOB_1_STAGE}
stage=.blood/native-app$suffix
rm -rf "$stage/pkg" "$stage/app" "$stage/packages" "$stage/apps" "$stage/psychoscript"
mkdir -p "$stage/pkg"
for p in ui abi verify color gpu motion; do cp -r "$src/pkg/$p" "$stage/pkg/"; done
# BLOB_1_APP and BLOB_1_PATCH build other copies of the app and of the UI patch.
cp -r "${BLOB_1_APP:-apps/desktop/app}" "$stage/app"
# The server is part of the app, so that one program can also run Blob-1 on this Mac.
mkdir "$stage/apps"
cp -r packages "$stage/packages"
cp -r .toolchain/psychoscript "$stage/psychoscript"
mkdir "$stage/apps/server"
cp -r apps/server/src apps/server/package.blood "$stage/apps/server/"
sed "s/^pub const VERSION: str = .*/pub const VERSION: str = \"${BLOB_1_VERSION:-0.0.0}\"/" packages/shared/src/shared.blood >"$stage/packages/shared/src/shared.blood"
grants=$(sed -n '/grants: \[/,/^    \]/p' workspace.blood)
printf 'Workspace { members: ["packages/*", "apps/server", "psychoscript", "app", "pkg/verify", "pkg/abi", "pkg/color", "pkg/gpu", "pkg/motion", "pkg/ui", "pkg/ui/tokens", "pkg/ui/authority", "pkg/ui/doc", "pkg/ui/handoff", "pkg/ui/render_plan", "pkg/ui/app", "pkg/ui/desktop"]\n%s\n}\n' "$grants" >"$stage/workspace.blood"

if [ "$(uname -s)" = Linux ]; then
  # wgpu-native draws the window on Linux. The app loads it from beside itself.
  wgpu=.toolchain/wgpu-native-v29.0.1.1
  if [ ! -d "$wgpu" ]; then
    rm -rf "$wgpu.tmp"
    mkdir -p "$wgpu.tmp"
    curl -fsSL https://github.com/gfx-rs/wgpu-native/releases/download/v29.0.1.1/wgpu-linux-x86_64-release.zip -o "$wgpu.tmp/sdk.zip"
    echo "95a4d90c071005a98d03eab348beaa6b07e16eb00d1dcdb9f8348f75eb97ec5a  $wgpu.tmp/sdk.zip" | sha256sum -c -
    unzip -q "$wgpu.tmp/sdk.zip" -d "$wgpu.tmp"
    mv "$wgpu.tmp" "$wgpu"
  fi
  ui=$stage/pkg/ui
  cp -r "$wgpu/include/webgpu" "$ui/linux/third_party/"
  # Shared, not static: it carries its own Rust std, which would clash with blob_native's.
  mkdir -p "$stage/wgpu"
  cp "$wgpu/lib/libwgpu_native.so" "$stage/wgpu/"
  export LIBRARY_PATH="$root/$stage/wgpu${LIBRARY_PATH:+:$LIBRARY_PATH}"
  mkdir -p apps/desktop/bin
  # Left alone when unchanged: a running app may have it mapped.
  cmp -s "$wgpu/lib/libwgpu_native.so" apps/desktop/bin/libwgpu_native.so || cp "$wgpu/lib/libwgpu_native.so" apps/desktop/bin/
fi
# Our part of Blood's UI: files of our own, then what has to change in Blood's.
cp apps/desktop/ui/scene.blood "$stage/pkg/ui/blob.blood"
cp apps/desktop/ui/runner.blood "$stage/pkg/ui/app/blob.blood"
cp apps/desktop/ui/blob_mac.m "$stage/pkg/ui/mac/"
patch -s -p1 -d "$stage" <"${BLOB_1_PATCH:-apps/desktop/blood-ui.patch}"

# Networking is the server's Rust library, for its TLS.
scripts/native.sh
mkdir -p "$stage/app/lib" "$stage/packages/native/lib"
cp packages/native/lib/libblob_native.a "$stage/packages/native/lib/"
cp packages/native/lib/libblob_native.a "$stage/app/lib/"

# The dashboard's typefaces and icons, which the app loads from beside itself.
fonts=.toolchain/app-fonts-2
if [ ! -d "$fonts" ]; then
  rm -rf "$fonts.tmp"
  mkdir -p "$fonts.tmp/out"
  fetch() {
    curl -fsSL "$2" -o "$fonts.tmp/$1"
    echo "$3  $fonts.tmp/$1" | sha256sum -c -
  }
  fetch inter.zip https://github.com/rsms/inter/releases/download/v4.1/Inter-4.1.zip 9883fdd4a49d4fb66bd8177ba6625ef9a64aa45899767dde3d36aa425756b11e
  fetch mono.zip https://github.com/JetBrains/JetBrainsMono/releases/download/v2.304/JetBrainsMono-2.304.zip 6f6376c6ed2960ea8a963cd7387ec9d76e3f629125bc33d1fdcd7eb7012f7bbf
  fetch lucide.tgz https://registry.npmjs.org/lucide-static/-/lucide-static-0.468.0.tgz d87c47325f0b2ac3ad2d6f056889da32b8f1216eafe4ed6534bc02786effe8cc
  unzip -qj "$fonts.tmp/inter.zip" extras/ttf/Inter-Regular.ttf extras/ttf/Inter-Medium.ttf extras/ttf/Inter-SemiBold.ttf extras/ttf/Inter-Bold.ttf -d "$fonts.tmp/out"
  unzip -qj "$fonts.tmp/mono.zip" fonts/ttf/JetBrainsMono-Regular.ttf fonts/ttf/JetBrainsMono-Bold.ttf -d "$fonts.tmp/out"
  tar -xzf "$fonts.tmp/lucide.tgz" -C "$fonts.tmp/out" --strip-components=2 package/font/lucide.ttf
  unzip -p "$fonts.tmp/inter.zip" LICENSE.txt >"$fonts.tmp/out/Inter-LICENSE.txt"
  unzip -p "$fonts.tmp/mono.zip" OFL.txt >"$fonts.tmp/out/JetBrainsMono-OFL.txt"
  tar -xzOf "$fonts.tmp/lucide.tgz" package/LICENSE >"$fonts.tmp/out/Lucide-LICENSE.txt"
  mv "$fonts.tmp/out" "$fonts"
  rm -rf "$fonts.tmp"
fi
mkdir -p apps/desktop/bin/assets
for f in "$fonts"/* apps/desktop/icons.ttf; do cmp -s "$f" "apps/desktop/bin/assets/${f##*/}" || cp "$f" apps/desktop/bin/assets/; done
(cd "$stage" && "$root/.toolchain/$blood_version/blood" pkg lock >/dev/null && "$root/.toolchain/$blood_version/blood" build --release app.main -o "$root/apps/desktop/bin/blob-1-app$suffix")

# BLOB_1_PROFILE=dev makes "Blob-1 Dev", which shares nothing with the real app: neither its
# identifier nor its folder, and its own server uses another port, service and folder.
name=Blob-1 identifier=com.blob1.blood
if [ "${BLOB_1_PROFILE:-}" = dev ]; then name="Blob-1 Dev" identifier=com.blob1.dev; fi

# macOS only raises alerts for an app bundle, so wrap the program in one. Its identifier differs from
# the Electron app's once was, so one that is still installed is left alone.
if [ "$(uname -s)" = Darwin ]; then
  bundle="apps/desktop/bin/$name$suffix.app"
  rm -rf "$bundle"
  mkdir -p "$bundle/Contents/MacOS" "$bundle/Contents/Resources/assets"
  cp apps/desktop/bin/blob-1-app$suffix "$bundle/Contents/MacOS/blob-1-app"
  echo "${BLOB_1_PROFILE:-}" >"$bundle/Contents/Resources/profile"
  cp apps/desktop/bin/assets/* "$bundle/Contents/Resources/assets/"
  iconset=$(mktemp -d)/icon.iconset
  mkdir "$iconset"
  for side in 16 32 128 256 512; do
    sips -z $side $side apps/desktop/icon.png --out "$iconset/icon_${side}x$side.png" >/dev/null
    sips -z $((side * 2)) $((side * 2)) apps/desktop/icon.png --out "$iconset/icon_${side}x$side@2x.png" >/dev/null
  done
  iconutil -c icns "$iconset" -o "$bundle/Contents/Resources/icon.icns"
  cat >"$bundle/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>$identifier</string>
  <key>CFBundleName</key><string>$name</string>
  <key>CFBundleExecutable</key><string>blob-1-app</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${BLOB_1_VERSION:-0.0.0}</string>
  <key>CFBundleVersion</key><string>${BLOB_1_VERSION:-0.0.0}</string>
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
  codesign --force --sign - "$bundle"
fi

if [ "${1:-}" = shot ]; then
  # A window with no screen: the app signs in, waits for its data, saves the PNG and quits.
  env -u WAYLAND_DISPLAY -u DISPLAY LD_LIBRARY_PATH="$root/apps/desktop/bin" BLOB_1_SHOT="${2:?usage: scripts/native-app.sh shot PNG}" BLOB_1_APP_DIR="$stage/home" \
    timeout 30 apps/desktop/bin/blob-1-app$suffix --headless-daemon
fi
