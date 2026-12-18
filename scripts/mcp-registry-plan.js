#!/usr/bin/env node
'use strict';

/**
 * mcp-registry-plan.js, decides what the MCP Registry publish workflow
 * (.github/workflows/publish-mcp-registry.yml) does with the root server.json.
 *
 * It reads only public data (the official MCP Registry and the npm registry)
 * and needs no secret, so the workflow runs it before the job that holds the
 * signing key, and only starts that job when the answer is "publish".
 *
 * Actions:
 *   skip     this server.json version is already on the registry with the
 *            same content: nothing to do.
 *   wait     a bridge version server.json lists is not npm's `latest` yet
 *            (the bridge is published to npm by hand after its release):
 *            the daily run tries again.
 *   publish  a new listing version whose npm packages are live.
 *   error    something a person has to fix: the version is already on the
 *            registry with different content, a newer listing version is
 *            already there, npm `latest` is past the listed bridge version,
 *            or the npm package is deprecated or names another server.
 *
 * Usage:
 *   node scripts/mcp-registry-plan.js            plan; exit 1 on "error"
 *   node scripts/mcp-registry-plan.js --expect-published
 *                                                after a publish: exit 1
 *                                                unless the registry now
 *                                                holds this exact content
 *                                                as its latest version
 *
 * When GITHUB_OUTPUT is set, writes `action`, `version` and `reason` to it.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SERVER_JSON = 'server.json';
const REGISTRY = 'https://registry.modelcontextprotocol.io';
const NPM_REGISTRY = 'https://registry.npmjs.org';
const OFFICIAL_META = 'io.modelcontextprotocol.registry/official';

/** Parses x.y.z or x.y.z-pre. Returns null for anything else. */
function parseVersion(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(v));
  if (!m) return null;
  return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] || null };
}

/** Negative when a < b, 0 when equal, positive when a > b. Throws on a non-semver value. */
function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) throw new Error(`not a semantic version: ${!pa ? a : b}`);
  for (let i = 0; i < 3; i++) {
    if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] - pb.nums[i];
  }
  if (pa.pre === pb.pre) return 0;
  if (pa.pre === null) return 1; // a release sorts after its prereleases
  if (pb.pre === null) return -1;
  return pa.pre < pb.pre ? -1 : 1;
}

/** JSON with object keys sorted, so key order never counts as a content change. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function sameContent(a, b) {
  return canonical(a) === canonical(b);
}

/**
 * Pure decision, so tests can feed it fixtures.
 *
 * @param {object}   input
 * @param {object}   input.server            parsed server.json
 * @param {object[]} input.registryVersions  entries from GET /v0.1/servers/{name}/versions
 *                                           ({ server, _meta }); [] when the server is not listed
 * @param {object}   input.npmPackuments     npm packument per package identifier the listing
 *                                           names; a missing key means npm has no such package
 * @returns {{action: 'skip'|'wait'|'publish'|'error', version: string, reason: string}}
 */
function planRegistryPublish({ server, registryVersions, npmPackuments }) {
  const version = server && server.version;
  const result = (action, reason) => ({ action, version: String(version), reason });

  if (!parseVersion(version)) {
    return result('error', `${SERVER_JSON} version "${version}" is not a semantic version`);
  }

  const listed = (registryVersions || []).filter(e => e && e.server);

  const same = listed.find(e => e.server.version === version);
  if (same) {
    if (sameContent(same.server, server)) {
      return result('skip', `${server.name}@${version} is already on the registry with this content`);
    }
    return result(
      'error',
      `${server.name}@${version} is already on the registry with different content. ` +
        `Bump "version" in ${SERVER_JSON}: the registry never replaces a published version.`
    );
  }

  for (const e of listed) {
    if (!parseVersion(e.server.version)) continue;
    if (compareVersions(e.server.version, version) > 0) {
      return result(
        'error',
        `the registry already has ${server.name}@${e.server.version}, newer than ${SERVER_JSON}'s ${version}. ` +
          `Bump "version" in ${SERVER_JSON} past it.`
      );
    }
  }

  const packages = Array.isArray(server.packages) ? server.packages : [];
  for (const pkg of packages) {
    if (!pkg || pkg.registryType !== 'npm') continue;
    const id = pkg.identifier;
    const want = pkg.version;
    const doc = (npmPackuments || {})[id];
    if (!doc || !doc.versions || !doc.versions[want]) {
      return result('wait', `npm does not have ${id}@${want} yet`);
    }
    const manifest = doc.versions[want];
    if (manifest.deprecated) {
      return result('error', `${id}@${want} is deprecated on npm; list a supported bridge version`);
    }
    if (manifest.mcpName !== server.name) {
      return result(
        'error',
        `${id}@${want} has mcpName "${manifest.mcpName}" in its package.json; the registry needs "${server.name}"`
      );
    }
    const latest = doc['dist-tags'] && doc['dist-tags'].latest;
    if (latest !== want) {
      if (latest && parseVersion(latest) && compareVersions(latest, want) > 0) {
        return result(
          'error',
          `npm latest for ${id} is ${latest}, past the ${want} that ${SERVER_JSON} lists. Update ${SERVER_JSON}.`
        );
      }
      return result('wait', `${id}@${want} is on npm but npm latest is still ${latest}`);
    }
  }

  return result('publish', `${server.name}@${version} is new and every npm package it lists is live`);
}

/**
 * After a publish: true only when the registry holds this content under this
 * version, active and marked latest.
 */
function isPublishedAsLatest({ server, registryVersions }) {
  const entry = (registryVersions || []).find(e => e && e.server && e.server.version === server.version);
  if (!entry || !sameContent(entry.server, server)) return false;
  const meta = (entry._meta || {})[OFFICIAL_META] || {};
  return meta.isLatest === true && meta.status === 'active';
}

async function getJson(url, { allow404 = false } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
      if (allow404 && res.status === 404) return null;
      if (!res.ok) throw new Error(`GET ${url}: HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      lastError = err;
      if (attempt < 3) await new Promise(r => setTimeout(r, attempt * 2000));
    }
  }
  throw lastError;
}

async function fetchState(server) {
  const listing = await getJson(`${REGISTRY}/v0.1/servers/${encodeURIComponent(server.name)}/versions`, {
    allow404: true,
  });
  const registryVersions = (listing && listing.servers) || [];

  const npmPackuments = {};
  for (const pkg of server.packages || []) {
    if (!pkg || pkg.registryType !== 'npm') continue;
    // Scoped names keep the @ and encode the slash: @scope%2fname.
    const doc = await getJson(`${NPM_REGISTRY}/${pkg.identifier.replace('/', '%2f')}`, { allow404: true });
    if (doc) npmPackuments[pkg.identifier] = doc;
  }
  return { registryVersions, npmPackuments };
}

/**
 * Appends action, version and reason to the GitHub output file. Each value is
 * kept to one line, so text that came from npm or the registry can never add
 * an output line of its own.
 */
function writeOutputs(plan, file = process.env.GITHUB_OUTPUT) {
  if (!file) return;
  const oneLine = s => String(s).replace(/[\r\n]+/g, ' ');
  fs.appendFileSync(
    file,
    `action=${oneLine(plan.action)}\nversion=${oneLine(plan.version)}\nreason=${oneLine(plan.reason)}\n`
  );
}

async function main() {
  const server = JSON.parse(fs.readFileSync(path.join(ROOT, SERVER_JSON), 'utf8'));
  const state = await fetchState(server);

  if (process.argv.includes('--expect-published')) {
    if (!isPublishedAsLatest({ server, registryVersions: state.registryVersions })) {
      console.error(`✗ the registry does not show ${server.name}@${server.version} with this content as its active latest version`);
      process.exit(1);
    }
    console.log(`✓ ${server.name}@${server.version} is live on the registry as the latest version`);
    return;
  }

  const plan = planRegistryPublish({ server, ...state });
  writeOutputs(plan);
  console.log(`${plan.action}: ${plan.reason}`);
  if (plan.action === 'error') process.exit(1);
}

module.exports = { planRegistryPublish, isPublishedAsLatest, compareVersions, sameContent, writeOutputs };

if (require.main === module) {
  main().catch(err => {
    console.error(err.message || err);
    process.exit(1);
  });
}
