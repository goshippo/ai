#!/usr/bin/env node
'use strict';

// release-health.js: compares every distribution channel with main and prints
// GitHub annotations. release-health.yml collects each channel's published state
// into --dir with read-only calls; this script only compares. Any mismatch fails
// the run, except the MCP Registry listing: it is published by hand and its next
// publish is an owner decision, so a registry mismatch is a warning.
//
//   node scripts/release-health.js --dir <dir> [--root <repo>]
//
// Files in --dir (a missing or unreadable file counts as a mismatch):
//   latest-release.json  gh release view --json tagName,isDraft,assets   (the repo's "latest")
//   releases.json        gh release list --json tagName,isDraft,isPrerelease
//   bridge-release.json  gh release view <newest shippo-mcp-v*> --json tagName,isDraft,assets
//   npm-version.txt      npm view @shippo/shippo-mcp version
//   clawhub.json         clawhub inspect shippo --json
//   registry.json        GET https://registry.modelcontextprotocol.io/v0/servers?search=<server.json name>
// Repo files under --root: package.json, tools/modelcontextprotocol/package.json,
// providers/clawhub/skills/shippo/SKILL.md, server.json.

const fs = require('fs');
const path = require('path');
const { compareVersions, newestTag, parseVersion } = require('./release-versions.js');
const { releaseState, clawhubLatest } = require('./release-gates.js');

const REGISTRY_META = 'io.modelcontextprotocol.registry/official';

/** The version the MCP Registry marks latest for name; else its highest listed version; else null. */
function registryLatest(registry, name) {
  const entries = (registry && Array.isArray(registry.servers) ? registry.servers : [])
    .filter((e) => e && e.server && e.server.name === name);
  const flagged = entries.find((e) => e._meta && e._meta[REGISTRY_META] && e._meta[REGISTRY_META].isLatest);
  if (flagged) return flagged.server.version;
  let best = null;
  for (const e of entries) {
    const v = e.server.version;
    if (parseVersion(v) && (!best || compareVersions(v, best) > 0)) best = v;
  }
  return best;
}

const dxtOf = (release) => ((release && Array.isArray(release.assets)) ? release.assets : []).find((a) => a && a.name === 'shippo.dxt');

/**
 * repo: { version, bridgeVersion, clawhubVersion, serverName, serverVersion }
 * data: { latestRelease, releases, bridgeRelease, npmVersion, clawhub, registry } (undefined = unreadable)
 * Returns [{ level: 'ok' | 'warning' | 'error', message }].
 */
function evaluate({ repo, data }) {
  const out = [];
  const ok = (message) => out.push({ level: 'ok', message });
  const error = (message) => out.push({ level: 'error', message });
  const warning = (message) => out.push({ level: 'warning', message });

  // GitHub Release: docs.goshippo.com links releases/latest/download/<asset>.
  const latest = data.latestRelease;
  const wantTag = `v${repo.version}`;
  if (!latest) {
    error('Could not read the repo\'s latest GitHub release.');
  } else {
    if (latest.tagName === wantTag) ok(`releases/latest is ${wantTag}, matching package.json.`);
    else error(`releases/latest is ${latest.tagName}, but package.json on main is ${repo.version} (expected ${wantTag}).`);
    const s = releaseState(latest);
    if (s.state === 'complete') ok(`${latest.tagName} is published with all three downloads.`);
    else {
      const what = [s.draft && 'is a draft', s.missing.length && `has no ${s.missing.join(', ')}`].filter(Boolean).join(' and ');
      error(`${latest.tagName} ${what}; docs.goshippo.com links releases/latest/download/ for these.`);
    }
  }

  // The Claude Desktop download must be the newest bridge build.
  const bridgeTag = newestTag(data.releases, 'shippo-mcp-v');
  if (!bridgeTag) {
    error('Found no published shippo-mcp-v<version> release.');
  } else if (!data.bridgeRelease || data.bridgeRelease.tagName !== bridgeTag) {
    error(`Could not read the newest bridge release ${bridgeTag}.`);
  } else {
    const fromLatest = dxtOf(latest);
    const fromBridge = dxtOf(data.bridgeRelease);
    if (!fromBridge || !fromBridge.digest) {
      error(`${bridgeTag} has no shippo.dxt digest to compare against.`);
    } else if (fromLatest && !fromLatest.digest) {
      error(`${latest.tagName}'s shippo.dxt has no digest to compare.`);
    } else if (fromLatest && fromLatest.digest !== fromBridge.digest) {
      error(`${latest.tagName}'s shippo.dxt (${fromLatest.digest}) is not ${bridgeTag}'s (${fromBridge.digest}): the Claude Desktop download serves another bridge build.`);
    } else if (fromLatest) {
      ok(`${latest.tagName}'s shippo.dxt is ${bridgeTag}'s build.`);
    }
  }

  // npm
  const npm = (data.npmVersion || '').trim();
  if (!npm) error('Could not read the npm version of @shippo/shippo-mcp.');
  else if (npm === repo.bridgeVersion) ok(`npm serves @shippo/shippo-mcp ${npm}, matching tools/modelcontextprotocol.`);
  else error(`npm serves @shippo/shippo-mcp ${npm}, but tools/modelcontextprotocol on main is ${repo.bridgeVersion}.`);

  // ClawHub
  const onClawhub = clawhubLatest(data.clawhub);
  if (!onClawhub) error('The ClawHub answer for shippo/shippo has no latest version.');
  else if (onClawhub === repo.clawhubVersion) ok(`ClawHub serves shippo/shippo ${onClawhub}, matching the bundle.`);
  else error(`ClawHub serves shippo/shippo ${onClawhub}, but the bundle on main is ${repo.clawhubVersion}.`);

  // MCP Registry: a warning, because its next publish is an owner decision.
  if (data.registry === undefined) {
    warning('Could not read the MCP Registry, so the listing was not checked.');
  } else {
    const listed = registryLatest(data.registry, repo.serverName);
    if (!listed) warning(`The MCP Registry does not list ${repo.serverName}.`);
    else if (listed === repo.serverVersion) ok(`The MCP Registry lists ${repo.serverName} ${listed}, matching server.json.`);
    else warning(`The MCP Registry lists ${repo.serverName} ${listed}, but server.json on main is ${repo.serverVersion}. It is published by hand (mcp-publisher publish).`);
  }
  return out;
}

function frontmatterVersion(text) {
  const m = /^version:[ \t]*(\S+)/m.exec(text);
  return m ? m[1] : null;
}

function loadRepo(root) {
  const json = (p) => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8'));
  const server = json('server.json');
  return {
    version: json('package.json').version,
    bridgeVersion: json('tools/modelcontextprotocol/package.json').version,
    clawhubVersion: frontmatterVersion(fs.readFileSync(path.join(root, 'providers/clawhub/skills/shippo/SKILL.md'), 'utf8')),
    serverName: server.name,
    serverVersion: server.version,
  };
}

function loadData(dir) {
  const read = (name, asJson) => {
    try {
      const text = fs.readFileSync(path.join(dir, name), 'utf8');
      return asJson ? JSON.parse(text) : text;
    } catch {
      return undefined;
    }
  };
  return {
    latestRelease: read('latest-release.json', true),
    releases: read('releases.json', true),
    bridgeRelease: read('bridge-release.json', true),
    npmVersion: read('npm-version.txt', false),
    clawhub: read('clawhub.json', true),
    registry: read('registry.json', true),
  };
}

function main(argv) {
  const opt = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i === -1 ? undefined : argv[i + 1];
  };
  const dir = opt('dir');
  if (!dir) {
    console.error('::error::usage: release-health.js --dir <dir> [--root <repo>]');
    return 1;
  }
  const findings = evaluate({ repo: loadRepo(opt('root') || path.resolve(__dirname, '..')), data: loadData(dir) });
  for (const f of findings) console.log(f.level === 'ok' ? `ok: ${f.message}` : `::${f.level}::${f.message}`);
  const errors = findings.filter((f) => f.level === 'error').length;
  const warnings = findings.filter((f) => f.level === 'warning').length;
  console.log(`${errors} mismatch(es) that fail the check, ${warnings} warning(s).`);
  return errors ? 1 : 0;
}

module.exports = { evaluate, registryLatest, frontmatterVersion, loadRepo, loadData };

if (require.main === module) process.exitCode = main(process.argv.slice(2));
