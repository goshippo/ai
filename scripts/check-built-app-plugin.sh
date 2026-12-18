#!/usr/bin/env bash
# check-built-app-plugin.sh
#
# Checks the Claude app plugin ZIP that users download (shippo-plugin.zip, which
# release.yml builds with scripts/build-app-plugin.js and attaches to each GitHub
# Release), not only the providers/claude/plugin source folder that the other
# Validate steps check:
#
#   1. Build the ZIP with `npm run build:app-plugin`, the command release.yml
#      runs, or take an existing ZIP as the first argument.
#   2. Extract it into a temp dir. It must hold one top-level folder, shippo/.
#   3. Run `claude plugin validate --strict` on the extracted plugin and fail on
#      any plugin directory warning, the same gate the source check uses.
#   4. Install it through a throwaway marketplace whose only entry points at the
#      extracted copy, then require `claude plugin list` to show shippo@shippo
#      enabled, read from that copy, with every file installed.
#   5. Require the extracted files to match providers/claude/plugin byte for byte
#      (.DS_Store aside: the build leaves it out), so a build that drops or
#      changes a file fails even when the loader accepts the result.
#
# Every claude command runs with HOME and CLAUDE_CONFIG_DIR set to temp dirs, so
# it never reads or changes your own Claude config. No API key or network needed.
# Uses the `claude` on PATH (CI installs the pinned CLI in an earlier step); set
# CLAUDE_BIN to use another one. The output wording checked in step 3 belongs to
# that pinned version: re-check it when the pin moves.
#
# Usage:
#   scripts/check-built-app-plugin.sh          # build from this checkout, then check
#   scripts/check-built-app-plugin.sh <zip>    # check that ZIP against this checkout
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NAME=shippo   # the folder at the ZIP root, the plugin name and the marketplace name

fail() {
  echo "::error::$*" >&2
  exit 1
}

# Absolute, because the claude commands below run from a temp dir.
CLAUDE="$(command -v "${CLAUDE_BIN:-claude}")" \
  || fail "claude CLI not found: install @anthropic-ai/claude-code or set CLAUDE_BIN"
case "$CLAUDE" in /*) ;; *) CLAUDE="$PWD/$CLAUDE" ;; esac
command -v unzip >/dev/null 2>&1 || fail "unzip not found"

if [ $# -gt 0 ]; then
  [ -f "$1" ] || fail "no such file: $1"
  ZIP="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
else
  (cd "$ROOT" && npm run build:app-plugin)
  ZIP="$ROOT/dist/app-plugin/shippo-plugin.zip"
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
MKT="$WORK/marketplace"
PLUGIN="$MKT/$NAME"
mkdir -p "$MKT" "$WORK/home" "$WORK/config"

echo "== Extract $ZIP"
unzip -q "$ZIP" -d "$MKT" || fail "could not extract $ZIP"
TOP="$(ls -A "$MKT")"
[ "$TOP" = "$NAME" ] || fail "expected one folder, $NAME/, at the ZIP root; found: $(echo "$TOP" | tr '\n' ' ')"

# From here on, claude sees only the temp dirs.
export HOME="$WORK/home" CLAUDE_CONFIG_DIR="$WORK/config"
cd "$WORK"
"$CLAUDE" --version

echo "== claude plugin validate --strict on the extracted plugin"
if ! "$CLAUDE" plugin validate --strict "$PLUGIN" | tee "$WORK/validate.txt"; then
  fail "claude plugin validate --strict rejected the plugin extracted from $ZIP (see above)"
fi
# --strict exits 0 on plugin directory warnings (missing icon, missing privacy
# policy link, ...), so fail on them here, as the source check does.
if grep -q 'plugin directory warning' "$WORK/validate.txt"; then
  fail "claude plugin validate reported plugin directory warnings for the plugin extracted from $ZIP (see above)"
fi
grep -q 'Plugin directory checks' "$WORK/validate.txt" \
  || fail "claude plugin validate did not run its plugin directory checks; the gate above cannot be trusted"

echo "== Install through a marketplace that points at the extracted copy"
mkdir "$MKT/.claude-plugin"
# This repo's catalog entry, unchanged except that its source is the extracted copy.
# shellcheck disable=SC2016 # ${...} below is JavaScript, not shell
node -e '
  const fs = require("fs");
  const [src, dest, name] = process.argv.slice(1);
  const m = JSON.parse(fs.readFileSync(src, "utf8"));
  const entry = (m.plugins || []).find((p) => p.name === name);
  if (!entry) { console.error(`${src} has no plugin named ${name}`); process.exit(1); }
  m.plugins = [{ ...entry, source: `./${name}` }];
  fs.writeFileSync(dest, JSON.stringify(m, null, 2) + "\n");
' "$ROOT/.claude-plugin/marketplace.json" "$MKT/.claude-plugin/marketplace.json" "$NAME"
"$CLAUDE" plugin validate --strict "$MKT/.claude-plugin/marketplace.json" \
  || fail "claude plugin validate --strict rejected the temp marketplace (see above)"
"$CLAUDE" plugin marketplace add "$MKT" || fail "claude plugin marketplace add failed for the temp marketplace"
"$CLAUDE" plugin install "$NAME@$NAME" || fail "claude plugin install $NAME@$NAME failed from the extracted ZIP"
"$CLAUDE" plugin list --json > "$WORK/list.json" || fail "claude plugin list --json failed"
# shellcheck disable=SC2016 # ${...} below is JavaScript, not shell
INSTALLED="$(node -e '
  const fs = require("fs");
  const [list, plugin, id] = process.argv.slice(1);
  const e = JSON.parse(fs.readFileSync(list, "utf8")).find((p) => p.id === id);
  const bad = (msg) => { console.error(msg); process.exit(1); };
  if (!e) bad(`${id} is not in claude plugin list after the install`);
  if (e.enabled !== true) bad(`${id} is installed but not enabled`);
  if (!e.readFromFolder || fs.realpathSync(e.readFromFolder) !== fs.realpathSync(plugin)) {
    bad(`${id} was read from ${e.readFromFolder}, not from the extracted ZIP at ${plugin}`);
  }
  if (!e.installPath || !fs.existsSync(e.installPath)) bad(`${id} has no installed copy (installPath ${e.installPath})`);
  console.log(e.installPath);
' "$WORK/list.json" "$PLUGIN" "$NAME@$NAME")" || fail "the install did not come from the extracted ZIP (see above)"
diff -r "$PLUGIN" "$INSTALLED" || fail "the installed copy of $NAME@$NAME differs from the extracted ZIP (see above)"
echo "$NAME@$NAME installed and enabled from the extracted ZIP; every file was installed."

echo "== Compare the extracted ZIP with providers/claude/plugin"
diff -r -x .DS_Store "$ROOT/providers/claude/plugin" "$PLUGIN" \
  || fail "the ZIP does not match providers/claude/plugin (see above): the build dropped, added or changed a file"
COUNT="$(find "$PLUGIN" -type f | wc -l | tr -d ' ')"
echo "OK: the built ZIP ($COUNT files) validates with --strict, installs, and matches providers/claude/plugin."
