#!/bin/bash
# check-clawhub-version-drift.sh
#
# Fail when the ClawHub bundle version would not ship the bundle content this
# change builds, or would give it a version number it shares with other content.
# publish-clawhub.yml is version-gated: it publishes ONLY when the bundle
# frontmatter version differs from the registry latest. So a content change that
# leaves the version equal to what is already published is a SILENT no-op, the
# regenerated content strands behind the published version on
# clawhub.ai/shippo/shippo.
#
# Checks, in order:
#   1. The bundle version is not lower than the base's.
#   2. When the bundle content changes, the bundle version is higher than the
#      base's. This reads the base commit only, so it cannot race the publish:
#      when two PRs both take the same next version, branch protection makes the
#      second one merge main first, and it fails here until it takes a new one.
#   3. (PR only) The bundle version differs from the registry's latest. Mirrors
#      the publish gate's own condition. Skipped on a push to main, where the
#      publish may be running at the same moment.
#
# Usage:
#   scripts/check-clawhub-version-drift.sh <base-ref>          # PR: the PR base SHA
#   scripts/check-clawhub-version-drift.sh <base-ref> --push   # push to main: the previous main commit
#   scripts/check-clawhub-version-drift.sh                     # local: vs origin/main
set -euo pipefail

BUNDLE_DIR="providers/clawhub/skills/shippo"
BUNDLE_SKILL="$BUNDLE_DIR/SKILL.md"   # generated; carries the published version (matches the publish gate)
SLUG="shippo"   # canonical ClawHub registry slug (clawhub.ai/shippo/shippo)

BASE="${1:-}"
MODE="${2:-}"
if [ -n "$MODE" ] && [ "$MODE" != "--push" ]; then
  echo "::error::Unknown option '$MODE' (expected --push or nothing)."
  exit 2
fi
if [ -z "$BASE" ]; then
  BASE="$(git rev-parse --verify --quiet origin/main || git rev-parse --verify --quiet main || true)"
  if [ -z "$BASE" ]; then
    echo "  No base ref (origin/main or main) available; skipping ClawHub version-drift check."
    exit 0
  fi
fi
if ! git cat-file -e "${BASE}^{commit}" 2>/dev/null; then
  echo "  Base '$BASE' is not a commit in this checkout (first push of a branch?); skipping ClawHub version-drift check."
  exit 0
fi

is_semver() { [[ "$1" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; }
# Prints -1, 0 or 1 when $1 is lower than, equal to or higher than $2 (both X.Y.Z).
semver_cmp() {
  local IFS=.
  local -a a=($1) b=($2)
  local i
  for i in 0 1 2; do
    if ((10#${a[i]} > 10#${b[i]})); then echo 1; return; fi
    if ((10#${a[i]} < 10#${b[i]})); then echo -1; return; fi
  done
  echo 0
}

# The version that WOULD publish (publish gate reads the generated SKILL.md).
VER="$(grep -E '^version:' "$BUNDLE_SKILL" 2>/dev/null | head -1 | sed -E 's/^version:[[:space:]]*//' || true)"
if [ -z "$VER" ]; then
  echo "::error::Could not read ClawHub bundle version from $BUNDLE_SKILL."
  exit 1
fi
BASE_VER="$(git show "${BASE}:${BUNDLE_SKILL}" 2>/dev/null | grep -E '^version:' | head -1 | sed -E 's/^version:[[:space:]]*//' || true)"
if ! is_semver "$VER"; then
  echo "::error::The ClawHub bundle version is '$VER'; it must be X.Y.Z (numbers only)."
  exit 1
fi
if ! is_semver "$BASE_VER"; then
  BASE_VER=""
fi

if [ -n "$BASE_VER" ] && [ "$(semver_cmp "$VER" "$BASE_VER")" = "-1" ]; then
  echo "::error::The ClawHub bundle version goes down from $BASE_VER (base) to $VER. A version never goes down: set 'version:' in $BUNDLE_DIR/SKILL.md.template higher than $BASE_VER."
  exit 1
fi

# Any change under the bundle dir changes what would publish.
CONTENT_CHANGED="$(git diff --name-only "$BASE"...HEAD -- "$BUNDLE_DIR/" || true)"
if [ -z "$CONTENT_CHANGED" ]; then
  echo "  ClawHub bundle unchanged since base; nothing to check."
  exit 0
fi

if [ -n "$BASE_VER" ] && [ "$(semver_cmp "$VER" "$BASE_VER")" != "1" ]; then
  echo "::error::ClawHub bundle content changed, but the bundle version ($VER) is not higher than the base's ($BASE_VER), so this content would publish under a version that already names other content."
  echo ""
  echo "Changed bundle files:"
  echo "$CONTENT_CHANGED" | sed 's/^/  /'
  echo ""
  echo "Fix: merge the latest main, set 'version:' in $BUNDLE_DIR/SKILL.md.template higher than $BASE_VER,"
  echo "run 'npm test', and commit the regenerated bundle."
  exit 1
fi

if [ "$MODE" = "--push" ]; then
  echo "  OK: ClawHub bundle content changed and the bundle version rises from $BASE_VER to $VER."
  exit 0
fi

# Registry latest (clawhub inspect is public, no auth). Fail OPEN on a registry
# /network error so a transient blip cannot block all PRs; publish-clawhub.yml
# is the backstop that ultimately gates the real publish.
LATEST="$(npx -y clawhub@0.19.0 inspect "$SLUG" --json 2>/dev/null \
  | python3 -c "import json,sys; print((json.load(sys.stdin).get('skill',{}).get('tags',{}) or {}).get('latest',''))" 2>/dev/null || true)"
if [ -z "$LATEST" ]; then
  echo "::warning::Could not read ClawHub registry latest for $SLUG (network/registry). Skipping version-drift check; publish-clawhub.yml remains the backstop."
  exit 0
fi

if [ "$VER" != "$LATEST" ]; then
  echo "  OK: ClawHub bundle content changed and the bundle version ($VER) differs from the registry latest ($LATEST); it will publish."
  exit 0
fi

echo "::error::ClawHub bundle content changed but the bundle version ($VER) equals the registry latest ($LATEST), so publish-clawhub.yml will NOT publish it."
echo ""
echo "Changed bundle files:"
echo "$CONTENT_CHANGED" | sed 's/^/  /'
echo ""
echo "These changes would silently strand behind shippo/$SLUG@$LATEST on clawhub.ai."
echo "Fix: bump 'version:' in $BUNDLE_DIR/SKILL.md.template to a new version, run"
echo "'npm test', and commit the regenerated bundle so the change actually ships."
exit 1
