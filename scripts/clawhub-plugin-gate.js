#!/usr/bin/env node
'use strict';

// Decides whether the Publish OpenClaw plugin workflow publishes @shippo/shippo
// to ClawHub. Publishing is outward-facing, so every unclear case fails closed:
//   - publish only when the plugin version is ABOVE the registry's latest;
//   - skip when the registry already has this version (a merge with no bump),
//     and say so in already_latest, so a re-run can check the listed files;
//   - refuse a version below the registry's latest (never a downgrade);
//   - refuse when the registry did not answer, or answered without a latest;
//   - refuse when the plugin's package.json, openclaw.plugin.json and the repo's
//     package.json disagree (ClawHub's dry run does not check this);
//   - skip when providers/openclaw/plugin does not exist yet.
//
// Usage (CI):
//   node scripts/clawhub-plugin-gate.js --plugin providers/openclaw/plugin \
//     --root-package package.json --inspect "$RUNNER_TEMP/inspect.json"
// Prints the reason, writes publish=true|false, already_latest=true|false and
// version=<v> to $GITHUB_OUTPUT when set, and exits 1 on a refusal.
//
//   node scripts/clawhub-plugin-gate.js --latest-of "$RUNNER_TEMP/inspect.json"
// Prints the registry's latest version from a saved answer, or an empty line.

const fs = require('fs');
const path = require('path');

// Exactly x.y.z: no leading zeros and no surrounding space, so two different
// strings never compare as the same version.
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function parseVersion(v) {
  const m = typeof v === 'string' ? SEMVER.exec(v) : null;
  return m ? m.slice(1, 4).map(Number) : null;
}

function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

// The registry's latest from `clawhub package inspect @shippo/shippo --json`:
// package.tags.latest, falling back to package.latestVersion.
function registryLatest(inspect) {
  const pkg = inspect && typeof inspect === 'object' ? inspect.package : null;
  if (!pkg || typeof pkg !== 'object') return null;
  const tagged = pkg.tags && typeof pkg.tags === 'object' ? pkg.tags.latest : null;
  return typeof tagged === 'string' ? tagged : typeof pkg.latestVersion === 'string' ? pkg.latestVersion : null;
}

/**
 * @param {object} input
 * @param {boolean} input.pluginExists        providers/openclaw/plugin is present
 * @param {string|null} input.pluginVersion   its package.json version
 * @param {string|null} input.manifestVersion its openclaw.plugin.json version
 * @param {string|null} input.rootVersion     the repo's package.json version
 * @param {object|null} input.inspect         parsed registry answer, or null if none
 * @returns {{action: 'publish'|'skip'|'refuse', version: string|null, reason: string, alreadyLatest?: boolean}}
 */
function decide({ pluginExists, pluginVersion, manifestVersion, rootVersion, inspect }) {
  if (!pluginExists) {
    return { action: 'skip', version: null, reason: 'providers/openclaw/plugin does not exist on this commit; nothing to publish.' };
  }
  const v = parseVersion(pluginVersion);
  if (!v) return { action: 'refuse', version: null, reason: `plugin package.json version '${pluginVersion}' is not x.y.z.` };
  if (manifestVersion !== pluginVersion) {
    return { action: 'refuse', version: pluginVersion, reason: `openclaw.plugin.json says '${manifestVersion}' but the plugin's package.json says '${pluginVersion}'. Run npm run sync and commit.` };
  }
  if (rootVersion !== pluginVersion) {
    return { action: 'refuse', version: pluginVersion, reason: `the repo's package.json says '${rootVersion}' but the plugin says '${pluginVersion}'. Run npm run sync and commit.` };
  }
  if (!inspect) {
    return { action: 'refuse', version: pluginVersion, reason: 'ClawHub did not answer for @shippo/shippo, so this will not publish blind. Re-run the workflow.' };
  }
  const latestText = registryLatest(inspect);
  const latest = parseVersion(latestText);
  if (!latest) {
    return { action: 'refuse', version: pluginVersion, reason: `ClawHub's answer for @shippo/shippo has no usable latest version ('${latestText}').` };
  }
  const order = compareVersions(v, latest);
  if (order === 0) {
    return { action: 'skip', version: pluginVersion, alreadyLatest: true, reason: `ClawHub already serves @shippo/shippo ${pluginVersion} as latest; nothing to publish.` };
  }
  if (order < 0) {
    return { action: 'refuse', version: pluginVersion, reason: `the plugin version ${pluginVersion} is lower than ClawHub's latest ${latestText}; publishing it would be a downgrade.` };
  }
  return { action: 'publish', version: pluginVersion, reason: `will publish @shippo/shippo ${pluginVersion} (ClawHub latest ${latestText}).` };
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function main(argv) {
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : null;
  };
  // --latest-of <inspect.json>: print the registry's latest version (or nothing).
  const latestOf = arg('--latest-of');
  if (latestOf) {
    process.stdout.write(`${registryLatest(readJson(latestOf)) || ''}\n`);
    return 0;
  }
  const pluginDir = arg('--plugin') || 'providers/openclaw/plugin';
  const rootPackage = arg('--root-package') || 'package.json';
  const inspectFile = arg('--inspect');
  const pluginExists = fs.existsSync(path.join(pluginDir, 'openclaw.plugin.json'));
  const pkg = pluginExists ? readJson(path.join(pluginDir, 'package.json')) : null;
  const manifest = pluginExists ? readJson(path.join(pluginDir, 'openclaw.plugin.json')) : null;
  const root = readJson(rootPackage);
  const inspect = inspectFile ? readJson(inspectFile) : null;
  const result = decide({
    pluginExists,
    pluginVersion: pkg ? pkg.version : null,
    manifestVersion: manifest ? manifest.version : null,
    rootVersion: root ? root.version : null,
    inspect,
  });
  console.log(result.reason);
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(
      process.env.GITHUB_OUTPUT,
      `publish=${result.action === 'publish'}\nalready_latest=${result.alreadyLatest === true}\nversion=${result.version || ''}\n`
    );
  }
  return result.action === 'refuse' ? 1 : 0;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { decide, parseVersion, compareVersions, registryLatest, main };
