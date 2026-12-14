#!/usr/bin/env bash
# Checks that ClawHub serves @shippo/shippo <version> as latest, with the files
# of the given plugin folder. Publishes nothing and needs no token.
#
# Usage: scripts/clawhub-plugin-verify-live.sh <version> <plugin folder> [wait seconds]
#
# It counts the files ClawHub would publish from the folder (a dry run), waits up
# to the given time (default 900 s) for the registry to serve the version as
# latest, then compares the listed files with the folder: the same count, the
# icon and the manifest present, and the same SHA-256 for every listed file.
set -euo pipefail

VERSION="${1:?version}"
PLUGIN_DIR="${2:?plugin folder}"
WAIT="${3:-900}"
CLI="clawhub@0.28.0"
HERE="$(cd "$(dirname "$0")" && pwd)"
ABS_DIR="$(cd "$PLUGIN_DIR" && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# 0.28.0 needs an absolute folder path.
npx -y "$CLI" package publish "$ABS_DIR" --family bundle-plugin --name @shippo/shippo \
  --display-name Shippo --owner shippo --version "$VERSION" --dry-run --json > "$TMP/dry-run.json"
expected="$(node -e 'const d=require(process.argv[1]); if(!Number.isInteger(d.files)||d.files<1){console.error("the dry run gave no file count");process.exit(1)} process.stdout.write(String(d.files))' "$TMP/dry-run.json")"

deadline=$((SECONDS + WAIT))
while :; do
  if npx -y "$CLI" package inspect @shippo/shippo --json > "$TMP/latest.json" 2>/dev/null \
    && [ "$(node "$HERE/clawhub-plugin-gate.js" --latest-of "$TMP/latest.json")" = "$VERSION" ] \
    && npx -y "$CLI" package inspect @shippo/shippo --version "$VERSION" --files > "$TMP/files.txt" 2>/dev/null; then
    if node "$HERE/clawhub-plugin-verify.js" --files "$TMP/files.txt" --dir "$ABS_DIR" --expect "$expected"; then
      echo "ClawHub serves @shippo/shippo $VERSION as latest."
      exit 0
    fi
    echo "::error::ClawHub serves @shippo/shippo $VERSION, but its files do not match $PLUGIN_DIR (see above)."
    cat "$TMP/files.txt"
    exit 1
  fi
  if [ "$SECONDS" -ge "$deadline" ]; then
    break
  fi
  echo "Waiting for ClawHub to serve @shippo/shippo $VERSION as latest ($((deadline - SECONDS))s left)."
  sleep 30
done
echo "::error::ClawHub does not serve @shippo/shippo $VERSION as latest after ${WAIT}s. Check https://clawhub.ai/plugins/@shippo/shippo."
exit 1
