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
 *            the daily run tries again. After WAIT_LIMIT_DAYS since
 *            server.json last changed on main, waiting becomes an error.
 *   publish  a new listing version whose npm packages are live.
 *   error    something a person has to fix: an unknown top-level field
 *            (mcp-publisher would drop it), the version is already on the
 *            registry with different content or was deleted there, a newer
 *            listing version is already there, npm `latest` is past the
 *            listed bridge version, the npm package is deprecated or names
 *            another server, or a wait has gone on too long.
 *
 * Usage:
 *   node scripts/mcp-registry-plan.js            plan; exit 1 on "error"
 *   node scripts/mcp-registry-plan.js --expect-published
 *                                                after a publish: exit 1
 *                                                unless the registry now
 *                                                holds this exact content
 *                                                as its active latest version
 *
 * When GITHUB_OUTPUT is set, writes `action`, `version` and `reason` to it.
 * When GITHUB_STEP_SUMMARY is set, adds one line to the run summary.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SERVER_JSON = 'server.json';
const REGISTRY_API = 'https://registry.modelcontextprotocol.io/v0.1';
const NPM_REGISTRY = 'https://registry.npmjs.org';
const OFFICIAL_META = 'io.modelcontextprotocol.registry/official';
const WAIT_LIMIT_DAYS = 7;

// Top-level fields of server.schema.json 2025-12-11 (ServerDetail). The
// schema allows other fields, but mcp-publisher drops them when it publishes,
// so the registry copy would never match server.json again.
const KNOWN_FIELDS = new Set([
  '$schema', '_meta', 'description', 'icons', 'name', 'packages', 'remotes',
  'repository', 'title', 'version', 'websiteUrl',
]);

/** Parses x.y.z or x.y.z-pre (build metadata is not allowed). Returns null for anything else. */
function parseVersion(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(String(v));
  if (!m) return null;
  return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : null };
}

/** Semantic Versioning 2.0.0 precedence of two prerelease identifier lists. */
function comparePrerelease(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] === undefined) return -1; // fewer identifiers sort first
    if (b[i] === undefined) return 1;
    const an = /^\d+$/.test(a[i]);
    const bn = /^\d+$/.test(b[i]);
    if (an && bn) {
      const d = Number(a[i]) - Number(b[i]);
      if (d !== 0) return d;
    } else if (an !== bn) {
      return an ? -1 : 1; // numeric identifiers sort before alphanumeric ones
    } else if (a[i] !== b[i]) {
      return a[i] < b[i] ? -1 : 1;
    }
  }
  return 0;
}

/** Negative when a < b, 0 when equal, positive when a > b. Throws on a non-semver value. */
function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) throw new Error(`not a semantic version: ${!pa ? a : b}`);
  for (let i = 0; i < 3; i++) {
    if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] - pb.nums[i];
  }
  if (!pa.pre && !pb.pre) return 0;
  if (!pa.pre) return 1; // a release sorts after its prereleases
  if (!pb.pre) return -1;
  return comparePrerelease(pa.pre, pb.pre);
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

function statusOf(entry) {
  return ((entry._meta || {})[OFFICIAL_META] || {}).status;
}

/**
 * Pure decision, so tests can feed it fixtures.
 *
 * @param {object}   input
 * @param {object}   input.server            parsed server.json
 * @param {object[]} input.registryVersions  entries from GET /v0.1/servers/{name}/versions,
 *                                           deleted ones included ({ server, _meta })
 * @param {object}   input.npmPackuments     npm packument per package identifier the listing
 *                                           names; a missing key means npm has no such package
 * @param {number}  [input.waitingSinceMs]   when server.json last changed on main (ms since
 *                                           epoch); without it a wait never becomes an error
 * @param {number}  [input.nowMs]            the current time (ms since epoch)
 * @returns {{action: 'skip'|'wait'|'publish'|'error', version: string, reason: string}}
 */
function planRegistryPublish({ server, registryVersions, npmPackuments, waitingSinceMs, nowMs = Date.now() }) {
  const version = server && server.version;
  const result = (action, reason) => ({ action, version: String(version), reason });

  if (!parseVersion(version)) {
    return result('error', `${SERVER_JSON} version "${version}" is not a semantic version`);
  }

  const unknown = Object.keys(server).filter(k => !KNOWN_FIELDS.has(k));
  if (unknown.length) {
    return result(
      'error',
      `${SERVER_JSON} has fields the registry schema does not define (${unknown.join(', ')}); mcp-publisher would drop them. Remove them.`
    );
  }

  const listed = (registryVersions || []).filter(e => e && e.server);

  const same = listed.find(e => e.server.version === version);
  if (same) {
    if (statusOf(same) === 'deleted') {
      return result(
        'error',
        `${server.name}@${version} was deleted on the registry. Bump "version" in ${SERVER_JSON}, or restore it by hand.`
      );
    }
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

  const wait = reason => {
    if (Number.isFinite(waitingSinceMs)) {
      const days = Math.floor((nowMs - waitingSinceMs) / 86400000);
      if (days >= WAIT_LIMIT_DAYS) {
        return result(
          'error',
          `${reason}, ${days} days after ${SERVER_JSON} changed on main. Release that bridge version to npm latest, or change ${SERVER_JSON}.`
        );
      }
    }
    return result('wait', reason);
  };

  const packages = Array.isArray(server.packages) ? server.packages : [];
  for (const pkg of packages) {
    if (!pkg || pkg.registryType !== 'npm') continue;
    const id = pkg.identifier;
    const want = pkg.version;
    const doc = (npmPackuments || {})[id];
    if (!doc || !doc.versions || !doc.versions[want]) {
      return wait(`npm does not have ${id}@${want} yet`);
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
      return wait(`${id}@${want} is on npm but npm latest is still ${latest}`);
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

async function getJson(url, { fetchImpl = fetch, allow404 = false, retryDelayMs = 2000 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    let res;
    try {
      res = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
    } catch (err) {
      lastError = err;
      if (attempt < 3) await new Promise(r => setTimeout(r, attempt * retryDelayMs));
      continue;
    }
    if (res.status === 404) {
      if (allow404) return null;
      throw new Error(`GET ${url}: HTTP 404`);
    }
    if (res.ok) return res.json();
    lastError = new Error(`GET ${url}: HTTP ${res.status}`);
    if (attempt < 3) await new Promise(r => setTimeout(r, attempt * retryDelayMs));
  }
  throw lastError;
}

/**
 * Reads the registry listing (deleted versions included) and the npm
 * packument of every npm package server.json names. A 404 from the registry
 * is an error: the server is already listed, so a 404 means the API moved,
 * not that there is nothing there. A 404 from npm means the package is not
 * published.
 */
async function fetchState(server, { fetchImpl = fetch, retryDelayMs = 2000 } = {}) {
  const listing = await getJson(
    `${REGISTRY_API}/servers/${encodeURIComponent(server.name)}/versions?include_deleted=true`,
    { fetchImpl, retryDelayMs }
  );
  const registryVersions = (listing && listing.servers) || [];

  const npmPackuments = {};
  for (const pkg of server.packages || []) {
    if (!pkg || pkg.registryType !== 'npm') continue;
    // npm's URL form for a scoped name keeps the leading @ and encodes the
    // rest: @scope%2Fname.
    const doc = await getJson(`${NPM_REGISTRY}/${encodeURIComponent(pkg.identifier).replace(/^%40/, '@')}`, {
      fetchImpl,
      retryDelayMs,
      allow404: true,
    });
    if (doc) npmPackuments[pkg.identifier] = doc;
  }
  return { registryVersions, npmPackuments };
}

/** When server.json last changed in this checkout's history (ms), or undefined. */
function serverJsonChangedAtMs() {
  try {
    const out = execFileSync('git', ['log', '-1', '--format=%ct', '--', SERVER_JSON], { cwd: ROOT, encoding: 'utf8' }).trim();
    return out ? Number(out) * 1000 : undefined;
  } catch {
    return undefined;
  }
}

const oneLine = s => String(s).replace(/[\r\n]+/g, ' ');

/**
 * Appends action, version and reason to the GitHub output file. Each value is
 * kept to one line, so text that came from npm or the registry can never add
 * an output line of its own.
 */
function writeOutputs(plan, file = process.env.GITHUB_OUTPUT) {
  if (!file) return;
  fs.appendFileSync(
    file,
    `action=${oneLine(plan.action)}\nversion=${oneLine(plan.version)}\nreason=${oneLine(plan.reason)}\n`
  );
}

/** Escapes a value for a GitHub workflow command, so it stays one annotation. */
function escapeCommandData(s) {
  return String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

function report(plan) {
  console.log(`${plan.action}: ${oneLine(plan.reason)}`);
  if (process.env.GITHUB_ACTIONS === 'true' && (plan.action === 'wait' || plan.action === 'error')) {
    const level = plan.action === 'wait' ? 'warning' : 'error';
    console.log(`::${level} title=MCP Registry::${escapeCommandData(plan.reason)}`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `MCP Registry plan: **${plan.action}**. ${oneLine(plan.reason)}\n`);
  }
}

async function main() {
  const server = JSON.parse(fs.readFileSync(path.join(ROOT, SERVER_JSON), 'utf8'));
  const state = await fetchState(server);

  if (process.argv.includes('--expect-published')) {
    if (!isPublishedAsLatest({ server, registryVersions: state.registryVersions })) {
      console.error(`the registry does not show ${server.name}@${server.version} with this content as its active latest version`);
      process.exit(1);
    }
    console.log(`${server.name}@${server.version} is live on the registry as the latest version`);
    return;
  }

  const plan = planRegistryPublish({ server, ...state, waitingSinceMs: serverJsonChangedAtMs() });
  writeOutputs(plan);
  report(plan);
  if (plan.action === 'error') process.exit(1);
}

module.exports = {
  planRegistryPublish,
  isPublishedAsLatest,
  compareVersions,
  sameContent,
  writeOutputs,
  fetchState,
  WAIT_LIMIT_DAYS,
};

if (require.main === module) {
  main().catch(err => {
    console.error(oneLine(err.message || err));
    process.exit(1);
  });
}
