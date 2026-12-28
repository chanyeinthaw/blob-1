#!/bin/sh
# Renders the film about Blob-1 with Bloodshot, on Linux x86-64.
#
#   film/render.sh                  the whole film, to film/blob-1.mp4
#   film/render.sh still 21.8s out.png    one picture
#
# The first run downloads Bloodshot, its Blood compiler and wgpu into .toolchain/bloodshot. It needs clang,
# glslc, FFmpeg 8.1 with its headers, and what docs/setup.md in Bloodshot lists.
set -eu
film=$(cd "$(dirname "$0")" && pwd)
studio=$film/../.toolchain/bloodshot
version=v0.1.1
commit=ff7732d4d40683674059ffa9d87e336167136947
wgpu_url=https://github.com/gfx-rs/wgpu-native/releases/download/v29.0.1.1/wgpu-linux-x86_64-release.zip
wgpu_sum=95a4d90c071005a98d03eab348beaa6b07e16eb00d1dcdb9f8348f75eb97ec5a

[ "$(uname -sm)" = "Linux x86_64" ] || { echo "film/render.sh runs on Linux x86-64" >&2; exit 1; }
[ -d "$studio" ] || git -c advice.detachedHead=false clone -q --depth 1 --branch $version https://github.com/anomalyco/bloodshot "$studio"
studio=$(cd "$studio" && pwd)
[ "$(git -C "$studio" rev-parse HEAD)" = $commit ] || { echo "$studio is not Bloodshot $version" >&2; exit 1; }
cd "$studio"
[ -d pkg ] || ./scripts/bloodshot setup

export WGPU_HOME="$studio/.toolchain/wgpu"
if [ ! -d "$WGPU_HOME" ]; then
  curl -fsSL "$wgpu_url" -o .toolchain/wgpu.zip
  echo "$wgpu_sum  .toolchain/wgpu.zip" | sha256sum -c - >/dev/null
  mkdir "$WGPU_HOME"
  unzip -q .toolchain/wgpu.zip -d "$WGPU_HOME"
fi

# Blood drops CPATH before it calls the compiler, so clang is told here where wgpu is.
export BLOOD_CC="$studio/.toolchain/cc"
cat >"$BLOOD_CC" <<EOF
#!/bin/sh
case " \$* " in
  *" -c "*) exec clang -I"$WGPU_HOME/include" "\$@" ;;
  *) exec clang -I"$WGPU_HOME/include" "\$@" -L"$studio/target/wgpu-link" -L"$WGPU_HOME/lib" -Wl,-rpath,"$WGPU_HOME/lib" ;;
esac
EOF
chmod +x "$BLOOD_CC"

mkdir -p assets/fonts/geist
cp "$film"/fonts/* assets/fonts/geist/
cp "$film/blob1.blood" src/examples/flagship/blob1.blood
./scripts/bloodshot build blob1

if [ "${1:-}" = still ]; then
  ./target/blob1 --still target/still.png --match-render --at "$2"
  cd "$OLDPWD"
  cp "$studio/target/still.png" "$3"
  exit
fi

# Motion blur takes most of the time, so scenes at rest get 2 samples a frame and moving ones 10.
# Each line is a part: its first frame, the frame after its last, and its samples. Times are in blob1.blood.
parts=target/parts
rm -rf $parts
mkdir $parts
cat >$parts/list <<'EOF'
0 480 10
480 540 10
540 780 2
780 900 10
900 1146 2
1146 1240 10
1240 1434 2
1434 1480 10
1480 1616 2
1616 1690 10
1690 1884 2
1884 1960 10
1960 2064 2
2064 2160 10
2160 2364 2
2364 2460 10
2460 2640 2
EOF
# The checker is skipped: it takes cards that fall in from above and text that fades for mistakes.
xargs -P2 -L1 sh -c './target/blob1 -o target/parts/$0.mp4 --no-verify --no-audio --from f$0 --to f$1 --shutter-samples $2 >target/parts/$0.log 2>&1 || { cat target/parts/$0.log >&2; exit 255; }' <$parts/list
while read -r first _; do echo "file '$first.mp4'"; done <$parts/list >$parts/files
ffmpeg -v error -y -f concat -safe 0 -i $parts/files -i target/blob1.wav -map 0:v -map 1:a -c:v copy -c:a aac -b:a 256k -movflags +faststart "$film/blob-1.mp4"
echo "film/blob-1.mp4"
