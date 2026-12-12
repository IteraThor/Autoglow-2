#!/usr/bin/env bash
# Opens AutoGlow's TV address (/tv) in old Chromium versions, the engines older smart TVs carry, each with
# that TV's user agent: shows which mode each screen gets (?debug=1) and whether it plays. Studio › Screens
# lists them with their numbers while they run.
#
# Each version is downloaded once from the Chromium project's snapshot archive (about 70-110 MB each) to
# ~/.cache/autoglow/old-chromium. Old builds are only pointed at this PC's own AutoGlow; they run without
# Chromium's sandbox because an unpacked snapshot has no sandbox helper.
#
#   tests/old-browsers.sh                 # 56 68 79
#   tests/old-browsers.sh 53 63 87        # known: 53 56 63 68 79 87
#   AUTOGLOW_URL=http://localhost:8080 tests/old-browsers.sh
set -euo pipefail

URL="${AUTOGLOW_URL:-http://localhost:8080}"
CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/autoglow/old-chromium"
SNAPSHOTS="https://storage.googleapis.com/chromium-browser-snapshots"
# Chromium's branch point (first revision) of each version
declare -A BASE=([53]=403382 [56]=433059 [63]=508578 [68]=561733 [79]=706915 [87]=812852)
# The TV each version stands for, and its user agent
declare -A TV=([53]="LG webOS 4 (2018)" [56]="Samsung Tizen 4 (2018)" [63]="Samsung Tizen 5 (2019)" [68]="LG webOS 5 (2020)" [79]="LG webOS 6 (2021)" [87]="LG webOS 22")
declare -A UA=(
    [53]="Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/53.0.2785.34 Safari/537.36 WebAppManager"
    [56]="Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0) AppleWebKit/537.36 (KHTML, like Gecko) 56.0.2924.0/4.0 TV Safari/537.36"
    [63]="Mozilla/5.0 (SMART-TV; LINUX; Tizen 5.0) AppleWebKit/537.36 (KHTML, like Gecko) 63.0.3239.0/5.0 TV Safari/537.36"
    [68]="Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/68.0.3440.106 Safari/537.36 WebAppManager"
    [79]="Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/79.0.3945.79 Safari/537.36 WebAppManager"
    [87]="Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/87.0.4280.88 Safari/537.36 WebAppManager"
)

VERSIONS=("$@")
[ ${#VERSIONS[@]} -eq 0 ] && VERSIONS=(56 68 79)
for v in "${VERSIONS[@]}"; do
    [ -n "${BASE[$v]:-}" ] || { echo "Unknown version $v (known: ${!BASE[*]})" >&2; exit 1; }
done
curl -fs -o /dev/null "$URL/api/status" || { echo "AutoGlow does not answer at $URL" >&2; exit 1; }
[ -n "${DISPLAY:-}" ] || { echo "Needs a desktop (DISPLAY)" >&2; exit 1; }

# The first snapshot at or after a revision (the archive does not have every one)
snapshot_after() {
    curl -fsS "https://www.googleapis.com/storage/v1/b/chromium-browser-snapshots/o?delimiter=/&prefix=Linux_x64/&fields=prefixes&maxResults=3&startOffset=Linux_x64/$1" |
        grep -o 'Linux_x64/[0-9]*' | head -1 | cut -d/ -f2
}

fetch() {
    local v=$1 dir="$CACHE/$1"
    [ -x "$dir/chrome-linux/chrome" ] && return 0
    local rev
    rev=$(snapshot_after "${BASE[$v]}")
    [ -n "$rev" ] || { echo "No snapshot found for Chrome $v" >&2; return 1; }
    echo "--> Chrome $v: downloading snapshot $rev..."
    mkdir -p "$dir"
    curl -fL --progress-bar -o "$dir/chrome-linux.zip" "$SNAPSHOTS/Linux_x64/$rev/chrome-linux.zip"
    (cd "$dir" && unzip -q chrome-linux.zip && rm chrome-linux.zip)
    echo "$rev" > "$dir/revision"
}

PIDS=()
TMP=$(mktemp -d)
cleanup() {
    for p in "${PIDS[@]}"; do kill "$p" 2>/dev/null || true; done
    rm -rf "$TMP"
}
trap cleanup EXIT

x=0
for v in "${VERSIONS[@]}"; do
    fetch "$v" || continue
    chrome="$CACHE/$v/chrome-linux/chrome"
    missing=$(ldd "$chrome" 2>/dev/null | awk '/not found/ {print $1}' | tr '\n' ' ')
    if [ -n "$missing" ]; then
        echo "⚠️  Chrome $v needs libraries this PC lacks: $missing" >&2
        continue
    fi
    echo "--> Chrome $v as ${TV[$v]}"
    # Each its own profile: /tv remembers per screen, so each starts like a TV seen for the first time
    "$chrome" --no-sandbox --no-first-run --no-default-browser-check --disable-gpu-sandbox \
        --user-data-dir="$TMP/profile-$v" --user-agent="${UA[$v]}" \
        --window-position="$x,40" --window-size=960,540 \
        --app="$URL/tv?debug=1" >"$TMP/chrome-$v.log" 2>&1 &
    PIDS+=($!)
    x=$((x + 60))
done
[ ${#PIDS[@]} -gt 0 ] || { echo "Nothing started" >&2; exit 1; }
echo ""
echo "Watch the windows (bottom left: what plays) and Studio › Screens. Press Enter to close them."
read -r _
