#!/bin/sh
# Installs the Blob-1 CLI from a GitHub Release archive. Needs only sh, tar,
# sha256sum or shasum, and curl or wget (plus gh if the repository is private).
#
#   curl -fsSL https://raw.githubusercontent.com/chanyeinthaw/blob-1/main/scripts/install.sh | sh
#
# Environment:
#   BLOB_1_VERSION           exact version to install (e.g. 0.0.0 or v0.0.0; default: newest on the channel)
#   BLOB_1_CHANNEL           release channel: latest (default) or stable
#   BLOB_1_HOME              Blob-1 home directory (default: ~/.blob-1)
#   BLOB_1_INSTALL_BIN_DIR   where the `blob-1` symlink goes (default: ~/.local/bin)
#   BLOB_1_RELEASE_BASE_URL  mirror for releases/download (default: GitHub)
#   BLOB_1_INSTALL_BROWSER   set to 1 to also install the browser companion into <version>/browser
#
# The archive is unpacked into $BLOB_1_HOME/runtime/versions/<version>.
set -eu

repo="chanyeinthaw/blob-1"
base_url="${BLOB_1_RELEASE_BASE_URL:-https://github.com/${repo}/releases/download}"
blob_home="${BLOB_1_HOME:-$HOME/.blob-1}"
bin_dir="${BLOB_1_INSTALL_BIN_DIR:-$HOME/.local/bin}"

fail() {
  printf '\nblob-1 install: %s\n' "$1" >&2
  exit 1
}

# ANSI stays on stderr, so `curl ... | sh` still gets progress.
interactive=false
if [ -t 2 ] && [ "${TERM:-}" != dumb ]; then interactive=true; fi
reset= bold= muted= accent= green=
if "$interactive" && [ -z "${NO_COLOR:-}" ]; then
  reset="$(printf '\033[0m')"; bold="$(printf '\033[1m')"
  muted="$(printf '\033[2m')"; accent="$(printf '\033[94m')"; green="$(printf '\033[32m')"
fi
step() {
  if "$interactive"; then printf '\r\033[2K  %s%s%s' "$muted" "$1" "$reset" >&2
  else printf '  %s\n' "$1" >&2; fi
}
if "$interactive"; then
  printf '\n  %sBlob-1%s %sCLI installer%s\n\n' "$bold" "$reset" "$muted" "$reset" >&2
fi
step "Finding your release..."

# Exit 44 on a 404 so callers can tell "no such asset" from a network failure.
fetch() {
  if command -v curl >/dev/null 2>&1; then
    status="$(curl -sSL -H "Accept: ${3:-*/*}" -w '%{http_code}' "$1" -o "$2")" || return 1
    case "$status" in
      2??) return 0 ;;
      404) return 44 ;;
      *) printf 'GET %s returned HTTP %s\n' "$1" "$status" >&2; return 1 ;;
    esac
  elif command -v wget >/dev/null 2>&1; then
    wget -q --server-response --header="Accept: ${3:-*/*}" "$1" -O "$2" 2>"$2.headers" && rm -f "$2.headers" && return 0
    if grep -q ' 404 ' "$2.headers" 2>/dev/null; then rm -f "$2.headers"; return 44; fi
    cat "$2.headers" >&2; rm -f "$2.headers"; return 1
  else
    fail "curl or wget is required"
  fi
}

mb() {
  tenths=$((($1 * 10 + 524288) / 1048576))
  printf '%s.%s' "$((tenths / 10))" "$((tenths % 10))"
}

# Poll the file written by the downloader; no progress-output parsing or extra request.
download() {
  if ! "$interactive"; then fetch "$1" "$2"; return; fi
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL -D "$2.headers" "$1" -o "$2" 2>"$2.errors" &
  else
    wget -q --server-response "$1" -O "$2" 2>"$2.headers" &
  fi
  download_pid=$!
  previous=-1
  cr="$(printf '\r')"
  while kill -0 "$download_pid" 2>/dev/null; do
    bytes=0; total=0
    if [ -f "$2" ]; then bytes="$(wc -c < "$2")"; fi
    if [ -f "$2.headers" ]; then
      while read -r key value; do
        case "$key" in
          HTTP/*) total=0 ;;
          [Cc]ontent-[Ll]ength:) total="${value%"$cr"}" ;;
        esac
      done < "$2.headers"
    fi
    case "$total" in ''|*[!0-9]*) total=0 ;; esac
    if [ "$bytes" -ne "$previous" ]; then
      if [ "$total" -gt 0 ]; then
        percent=$((bytes * 100 / total)); [ "$percent" -le 100 ] || percent=100
        filled=$((percent * 32 / 100)); bar=; rest=; n=0
        while [ "$n" -lt 32 ]; do
          if [ "$n" -lt "$filled" ]; then bar="${bar}■"; else rest="${rest}·"; fi
          n=$((n + 1))
        done
        printf '\r\033[2K  %s%s%s%s%s %3d%%  %s%s / %s MB%s' "$accent" "$bar" "$reset$muted" "$rest" "$reset" "$percent" "$muted" "$(mb "$bytes")" "$(mb "$total")" "$reset" >&2
      else
        printf '\r\033[2K  %sDownloading%s  %s MB' "$muted" "$reset" "$(mb "$bytes")" >&2
      fi
      previous="$bytes"
    fi
    sleep 0.1
  done
  result=0; wait "$download_pid" || result=$?
  download_pid=
  if [ "$result" -ne 0 ]; then
    printf '\n' >&2
    if [ -f "$2.errors" ]; then cat "$2.errors" >&2; else cat "$2.headers" >&2; fi
    return "$result"
  fi
  size="$(mb "$(wc -c < "$2")")"
  printf '\r\033[2K  %s■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■%s 100%%  %s%s / %s MB%s\n' "$accent" "$reset" "$muted" "$size" "$size" "$reset" >&2
  rm -f "$2.headers" "$2.errors"
}

case "$(uname -s)" in
  Darwin) platform="darwin" ;;
  Linux) platform="linux" ;;
  *) fail "unsupported operating system $(uname -s) (supported: linux-x64, darwin-arm64)" ;;
esac
case "$(uname -m)" in
  arm64 | aarch64) arch="arm64" ;;
  x86_64 | amd64) arch="x64" ;;
  *) fail "unsupported architecture $(uname -m) (supported: linux-x64, darwin-arm64)" ;;
esac
case "${platform}-${arch}" in
  linux-x64 | darwin-arm64) ;;
  *) fail "unsupported platform ${platform}-${arch} (supported: linux-x64, darwin-arm64)" ;;
esac

command -v tar >/dev/null 2>&1 || fail "tar is required"
if command -v sha256sum >/dev/null 2>&1; then
  checksum() { sha256sum "$1" | cut -d' ' -f1; }
elif command -v shasum >/dev/null 2>&1; then
  checksum() { shasum -a 256 "$1" | cut -d' ' -f1; }
else
  fail "sha256sum or shasum is required"
fi

channel="${BLOB_1_CHANNEL:-latest}"
case "$channel" in
  latest | stable) ;;
  *) fail "BLOB_1_CHANNEL must be latest or stable" ;;
esac

# Print the tag names of every non-draft release (up to 10 pages of 100).
release_tags() {
  if command -v gh >/dev/null 2>&1; then
    gh api "repos/${repo}/releases?per_page=100" --paginate \
      --jq '.[] | select(.draft | not) | .tag_name' 2>/dev/null && return
  fi
  page=1
  while [ "$page" -le 10 ]; do
    tmp_page="$(mktemp)"
    if ! fetch "https://api.github.com/repos/${repo}/releases?per_page=100&page=${page}" "$tmp_page" application/json; then
      rm -f "$tmp_page"
      return
    fi
    # draft comes after tag_name in each release object; pair them up.
    grep -oE '"tag_name": *"[^"]+"|"draft": *(true|false)' "$tmp_page" | awk '
      /"tag_name"/ { tag = $0; sub(/.*"tag_name": *"/, "", tag); sub(/".*/, "", tag); pending = tag }
      /"draft"/ { if (pending != "" && $0 ~ /false/) print pending; pending = "" }
    '
    count="$(grep -oE '"tag_name": *"[^"]+"' "$tmp_page" | wc -l | tr -d ' ')"
    rm -f "$tmp_page"
    [ "$count" -ge 100 ] || return
    page=$((page + 1))
  done
}

# Sort key for vX.Y.Z-latest.YYYYMMDD.HHMM style tags: zero-padded numeric
# core plus the prerelease suffix (fixed-width digits compare lexically).
semver_key() {
  while IFS= read -r tag; do
    v="${tag#v}"
    core="${v%%-*}"
    pre=""
    case "$v" in *-*) pre="${v#*-}" ;; esac
    IFS=. read -r maj min patch <<EOF
$core
EOF
    printf '%012d%012d%012d%s %s\n' "$maj" "$min" "$patch" "$pre" "$v"
  done
}

version="${BLOB_1_VERSION:-}"
version="${version#v}"
if [ -z "$version" ]; then
  if [ "$channel" = stable ]; then
    version="$(release_tags \
      | grep -E '^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$' \
      | semver_key | sort -r | head -n 1 | cut -d' ' -f2)"
    [ -n "$version" ] || fail "could not find a stable release; set BLOB_1_VERSION or authenticate with gh"
  else
    version="$(release_tags \
      | grep -E '^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)-latest\.[0-9]{8}\.[0-9]{4}$' \
      | semver_key | sort -r | head -n 1 | cut -d' ' -f2)"
    [ -n "$version" ] || fail "could not find a latest-channel release; set BLOB_1_VERSION or authenticate with gh"
  fi
fi

case "$version" in
  '' | *[!0-9A-Za-z.-]* | .* | */* | *..*) fail "invalid version '${version}'" ;;
esac
printf '%s\n' "$version" | grep -qE '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$' \
  || fail "invalid version '${version}'"

archive="blob-1-${version}-${platform}-${arch}.tar.gz"
browser_archive=
if [ "${BLOB_1_INSTALL_BROWSER:-}" = 1 ]; then browser_archive="blob-1-browser-${version}-${platform}-${arch}.tar.gz"; fi
versions_dir="${blob_home}/runtime/versions"
target_dir="${versions_dir}/${version}"

state_file="${blob_home}/runtime/service-state.json"
if [ -f "$state_file" ]; then
  fail "Blob-1 is managed by a launcher (${state_file}); use \`blob-1 update ${version}\` to change versions safely"
fi

staging=
if [ -f "${target_dir}/.install-complete" ] && [ "$(cat "${target_dir}/.install-complete")" = "$version" ]; then
  step "Version ${version} is already downloaded."
else
  mkdir -p "$versions_dir"
  staging="$(mktemp -d "${versions_dir}/.staging-XXXXXX")"
  download_pid=
  trap '[ -z "$download_pid" ] || { kill "$download_pid" 2>/dev/null || true; wait "$download_pid" 2>/dev/null || true; }; rm -rf "$staging"' EXIT
  trap 'printf "\n" >&2; exit 130' INT
  trap 'printf "\n" >&2; exit 143' TERM

  if "$interactive"; then printf '\r\033[2K' >&2; fi
  printf '  %sInstalling%s Blob-1 %s%s%s\n\n' "$muted" "$reset" "$bold" "$version" "$reset" >&2
  step "Downloading..."
  fetch_status=0
  fetch "${base_url}/v${version}/SHA256SUMS" "${staging}/SHA256SUMS" || fetch_status=$?
  if [ "$fetch_status" -eq 0 ]; then
    download "${base_url}/v${version}/${archive}" "${staging}/${archive}"
    [ -z "$browser_archive" ] || download "${base_url}/v${version}/${browser_archive}" "${staging}/${browser_archive}"
  elif [ "$fetch_status" -eq 44 ] && [ -z "${BLOB_1_RELEASE_BASE_URL:-}" ] && command -v gh >/dev/null 2>&1; then
    gh release download "v${version}" --repo "$repo" --dir "$staging" \
      --pattern "SHA256SUMS" --pattern "$archive" ${browser_archive:+--pattern "$browser_archive"} \
      || fail "could not download Blob-1 ${version} (${platform}-${arch}) via gh"
  elif [ "$fetch_status" -eq 44 ]; then
    fail "blob-1 ${version} has no release archive for ${platform}-${arch}"
  else
    fail "could not download the release checksums"
  fi

  step "Verifying the download..."
  expected="$(grep " \*\{0,1\}${archive}\$" "${staging}/SHA256SUMS" | cut -d' ' -f1)"
  [ -n "$expected" ] || fail "${archive} is not listed in SHA256SUMS"
  actual="$(checksum "${staging}/${archive}")"
  [ "$actual" = "$expected" ] || fail "checksum mismatch for ${archive}"
  if [ -n "$browser_archive" ]; then
    expected="$(grep " \*\{0,1\}${browser_archive}\$" "${staging}/SHA256SUMS" | cut -d' ' -f1)"
    [ -n "$expected" ] || fail "${browser_archive} is not listed in SHA256SUMS"
    [ "$(checksum "${staging}/${browser_archive}")" = "$expected" ] || fail "checksum mismatch for ${browser_archive}"
  fi

  step "Extracting Blob-1..."
  tar -xzf "${staging}/${archive}" -C "$staging"
  if [ -n "$browser_archive" ]; then
    mkdir -p "${staging}/browser"
    tar -xzf "${staging}/${browser_archive}" -C "${staging}/browser"
    rm -f "${staging}/${browser_archive}"
  fi
  rm -f "${staging}/${archive}" "${staging}/SHA256SUMS"
  chmod +x "${staging}/blob-1"
  "${staging}/blob-1" --help >/dev/null || fail "the downloaded executable does not run"
  printf '%s\n' "$version" > "${staging}/.install-complete"
fi

step "Setting up the blob-1 command..."
mkdir -p "$bin_dir" "$versions_dir"
lock_file="${versions_dir}/.lock"
# Publish staged version and register/repoint launcher under one exclusive
# kernel flock across concurrent installers on Linux and macOS.
publish_and_activate_cmd='
set -eu
if [ -f "$6" ]; then
  [ -z "$1" ] || rm -rf "$1"
  printf "\nblob-1 install: Blob-1 is managed by a launcher (%s); use \`blob-1 update %s\` instead\n" "$6" "$3" >&2
  exit 1
fi
if [ -n "$1" ]; then
  if [ -f "$2/.install-complete" ] && [ "$(cat "$2/.install-complete")" = "$3" ]; then
    rm -rf "$1"
  else
    rm -rf "$2"
    mv "$1" "$2"
  fi
else
  if [ ! -f "$2/.install-complete" ] || [ "$(cat "$2/.install-complete")" != "$3" ] || [ ! -x "$2/blob-1" ]; then
    printf "\nblob-1 install: cached version %s was removed concurrently; re-run the installer\n" "$3" >&2
    exit 1
  fi
fi
ln -sfn "$2/blob-1" "$4/blob-1"
launcher="$(CDPATH="" cd -P -- "$4" && pwd)/blob-1"
grep -qxF "$launcher" "$5" 2>/dev/null || printf "%s\n" "$launcher" >> "$5"
'
launchers="${blob_home}/runtime/launchers"
if command -v flock >/dev/null 2>&1; then
  (
    flock -x 9
    sh -c "$publish_and_activate_cmd" -- "$staging" "$target_dir" "$version" "$bin_dir" "$launchers" "$state_file"
  ) 9>"$lock_file"
elif command -v python3 >/dev/null 2>&1; then
  python3 -c '
import fcntl, subprocess, sys
with open(sys.argv[1], "a+") as f:
    fcntl.flock(f, fcntl.LOCK_EX)
    sys.exit(subprocess.call(["sh", "-c", sys.argv[2], "--", *sys.argv[3:]]))
' "$lock_file" "$publish_and_activate_cmd" "$staging" "$target_dir" "$version" "$bin_dir" "$launchers" "$state_file"
else
  fail "flock or python3 is required to safely publish and activate Blob-1"
fi
trap - EXIT
if "$interactive"; then printf '\r\033[2K' >&2; fi
printf '  %sInstalled Blob-1 %s%s\n\n' "$green" "$version" "$reset" >&2
case ":${PATH}:" in
  *":${bin_dir}:"*) printf '  Run %sblob-1%s to get started.\n\n' "$bold" "$reset" ;;
  *) printf '  Add %s to your PATH, then run %sblob-1%s.\n\n' "$bin_dir" "$bold" "$reset" ;;
esac
