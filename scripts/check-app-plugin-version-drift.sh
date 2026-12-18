#!/bin/bash
# check-app-plugin-version-drift.sh
#
# Fail when package.json:version would not ship the Claude app-plugin zip that
# this change builds, or would give it a version number it shares with other
# content. release.yml is version-gated: it cuts a v<version> GitHub Release
# ONLY when one does not already exist (it reads package.json:version and does
# `gh release view "v$VERSION"`). A content change under a version that is
# already released, or that another merged change already took, is a SILENT
# no-op: the regenerated shippo-plugin.zip strands behind the published one.
#
# Checks, in order:
#   1. package.json:version is X.Y.Z and is not lower than the base's.
#   2. When the version changes, CHANGELOG.md gains a line that names it.
#   3. When the app-plugin content changes, the version is higher than the
#      base's. This reads the base commit only, so it cannot race release.yml:
#      when two PRs both raise 1.5.14 to 1.5.15, branch protection makes the
#      second one merge main first, its base becomes 1.5.15, and it fails here
#      until it takes 1.5.16.
#   4. (PR only) No release exists yet for the version. Mirrors release.yml's
#      own gate. Skipped on a push to main, where release.yml may be cutting
#      that release at the same moment.
#
# Sibling of check-clawhub-version-drift.sh, same pattern for the GitHub
# Release channel instead of the ClawHub registry.
#
# Usage:
#   scripts/check-app-plugin-version-drift.sh <base-ref>          # PR: the PR base SHA
#   scripts/check-app-plugin-version-drift.sh <base-ref> --push   # push to main: the previous main commit
#   scripts/check-app-plugin-version-drift.sh                     # local: vs origin/main
set -euo pipefail

# Footprint = everything build-app-plugin.js packages into shippo-plugin.zip: the
# assembled plugin dir (its .claude-plugin/plugin.json, .mcp.json, LICENSE,
# README, skills/) plus the build script itself, whose output the zip is.
FOOTPRINT=(providers/claude/plugin scripts/build-app-plugin.js)

BASE="${1:-}"
MODE="${2:-}"
if [ -n "$MODE" ] && [ "$MODE" != "--push" ]; then
  echo "::error::Unknown option '$MODE' (expected --push or nothing)."
  exit 2
fi
if [ -z "$BASE" ]; then
  BASE="$(git rev-parse --verify --quiet origin/main || git rev-parse --verify --quiet main || true)"
  if [ -z "$BASE" ]; then
    echo "  No base ref (origin/main or main) available; skipping app-plugin version-drift check."
    exit 0
  fi
fi
if ! git cat-file -e "${BASE}^{commit}" 2>/dev/null; then
  echo "  Base '$BASE' is not a commit in this checkout (first push of a branch?); skipping app-plugin version-drift check."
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

# The version that WOULD publish (release.yml reads package.json:version).
VER="$(jq -r .version package.json)"
if ! is_semver "$VER"; then
  echo "::error::package.json:version is '$VER'; it must be X.Y.Z (numbers only)."
  exit 1
fi
TAG="v${VER}"

BASE_VER="$(git show "${BASE}:package.json" 2>/dev/null | jq -r .version 2>/dev/null || true)"
if ! is_semver "$BASE_VER"; then
  BASE_VER=""
fi

if [ -n "$BASE_VER" ] && [ "$(semver_cmp "$VER" "$BASE_VER")" = "-1" ]; then
  echo "::error::package.json:version goes down from $BASE_VER (base) to $VER. A version never goes down: set it higher than $BASE_VER."
  exit 1
fi

if [ -n "$BASE_VER" ] && [ "$VER" != "$BASE_VER" ]; then
  VER_RE="$(printf '%s' "$VER" | sed 's/\./\\./g')"
  if ! git diff "$BASE"...HEAD -- CHANGELOG.md | grep -E '^\+' | grep -v '^+++' | grep -Eq "(^|[^0-9.])${VER_RE}([^0-9]|\$)"; then
    echo "::error::package.json:version changes from $BASE_VER to $VER, but this change adds no CHANGELOG.md line that names $VER."
    echo "Fix: name $VER in this change's CHANGELOG.md entry (for example its heading). If another change took the version you"
    echo "had, update the entry to the new version too."
    exit 1
  fi
fi

# Any change under the footprint changes what would publish.
CONTENT_CHANGED="$(git diff --name-only "$BASE"...HEAD -- "${FOOTPRINT[@]}" || true)"
if [ -z "$CONTENT_CHANGED" ]; then
  echo "  App-plugin content unchanged since base; nothing to check."
  exit 0
fi

if [ -n "$BASE_VER" ] && [ "$(semver_cmp "$VER" "$BASE_VER")" != "1" ]; then
  echo "::error::App-plugin content changed, but package.json:version ($VER) is not higher than the base's ($BASE_VER), so this content would ship under a version that already names other content."
  echo ""
  echo "Changed app-plugin files:"
  echo "$CONTENT_CHANGED" | sed 's/^/  /'
  echo ""
  echo "Fix: merge the latest main, set package.json:version higher than $BASE_VER, run 'npm test' (propagates the"
  echo "version into the manifests), name the new version in CHANGELOG.md, and commit the result."
  echo "See CONTRIBUTING.md -> Version discipline."
  exit 1
fi

if [ "$MODE" = "--push" ]; then
  echo "  OK: app-plugin content changed and package.json:version rises from ${BASE_VER:-none} to $VER."
  exit 0
fi

# gh CLI drives the same check release.yml's gate uses. If gh is unavailable
# (e.g. a local run without it), skip rather than block; CI always has it.
if ! command -v gh >/dev/null 2>&1; then
  echo "::warning::gh CLI not available; skipping the release lookup for $TAG (CI is the backstop)."
  exit 0
fi

# Mirror release.yml's gate exactly: a zero exit from `gh release view` means the
# release for this version already exists (so release.yml would skip), a non-zero
# exit means it does not yet exist (so release.yml would create it). Same
# interpretation release.yml itself uses, so this check can never disagree with
# the workflow it guards.
if gh release view "$TAG" >/dev/null 2>&1; then
  echo "::error::App-plugin content changed but a release for $TAG already exists, so release.yml will NOT cut a new release and the published shippo-plugin.zip will strand behind main."
  echo ""
  echo "Changed app-plugin files:"
  echo "$CONTENT_CHANGED" | sed 's/^/  /'
  echo ""
  echo "Fix: bump package.json:version, run 'npm run sync' (propagates the version into"
  echo "marketplace.json + the claude/codex plugin.json), and commit the regenerated"
  echo "files so release.yml re-cuts shippo-plugin.zip."
  echo "See CONTRIBUTING.md -> Version discipline."
  exit 1
fi

echo "  OK: app-plugin content changed, package.json:version rises from ${BASE_VER:-none} to $VER, and no release for $TAG exists yet; release.yml will cut it."
exit 0
