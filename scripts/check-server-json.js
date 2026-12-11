#!/usr/bin/env node
'use strict';

/**
 * check-server-json.js, keeps the MCP Registry listing source (server.json)
 * in step with what this repo ships.
 *
 * Rules:
 *   1. server.json lists the local bridge package, and the version it lists
 *      equals tools/modelcontextprotocol/package.json:version.
 *   2. The remotes server.json lists and the remote URLs the Claude plugin
 *      connects to (providers/claude/plugin/.mcp.json) are the same set: no
 *      plugin URL missing from the listing, and no listed remote the plugin
 *      does not use. The plugin is remote-only today, so a .mcp.json with no
 *      remote URL at all (for example stdio only) fails this check on purpose.
 *
 * A failure means the registry listing would advertise something other than
 * what is published. Fix server.json, bump its own `version` (the registry
 * rejects a re-publish under a version it already has), then re-publish. See
 * CONTRIBUTING.md, "MCP Registry server.json version".
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SERVER_JSON = 'server.json';
const BRIDGE_PACKAGE_JSON = 'tools/modelcontextprotocol/package.json';
const CLAUDE_MCP_JSON = 'providers/claude/plugin/.mcp.json';

function normalizeUrl(url) {
  let value = String(url);
  try {
    // Canonical form: lower-case host, default port dropped.
    value = new URL(value).href;
  } catch {
    // Not a parseable URL; compare it as written.
  }
  return value.replace(/\/+$/, '');
}

/**
 * Pure check, so tests can feed it fixtures.
 *
 * @param {object} input
 * @param {object} input.server     parsed server.json
 * @param {object} input.bridgePkg  parsed tools/modelcontextprotocol/package.json
 * @param {object} input.claudeMcp  parsed providers/claude/plugin/.mcp.json
 * @returns {string[]} one message per broken rule; empty when consistent
 */
function checkServerJson({ server, bridgePkg, claudeMcp }) {
  const errors = [];

  // Rule 1: the bridge package entry matches the bridge's own package.json.
  const packages = Array.isArray(server.packages) ? server.packages : [];
  const entry = packages.find(p => p && p.registryType === 'npm' && p.identifier === bridgePkg.name);
  if (!entry) {
    errors.push(`${SERVER_JSON}: no npm package entry for ${bridgePkg.name} (the bridge in ${BRIDGE_PACKAGE_JSON})`);
  } else if (entry.version !== bridgePkg.version) {
    errors.push(
      `${SERVER_JSON}: lists ${bridgePkg.name} at ${entry.version}, but ${BRIDGE_PACKAGE_JSON} is at ${bridgePkg.version}`
    );
  }

  // Rule 2: the listed remotes and the plugin's remote URLs are the same set.
  const remotes = (Array.isArray(server.remotes) ? server.remotes : [])
    .filter(r => r && r.url)
    .map(r => normalizeUrl(r.url));
  const pluginServers = Object.values((claudeMcp && claudeMcp.mcpServers) || {});
  const pluginUrls = pluginServers.filter(s => s && s.url).map(s => normalizeUrl(s.url));
  if (pluginUrls.length === 0) {
    errors.push(`${CLAUDE_MCP_JSON}: no remote MCP server URL found to compare against`);
  }
  for (const url of pluginUrls) {
    if (!remotes.includes(url)) {
      errors.push(`${SERVER_JSON}: remotes do not include ${url}, the URL in ${CLAUDE_MCP_JSON}`);
    }
  }
  if (pluginUrls.length > 0) {
    for (const url of remotes) {
      if (!pluginUrls.includes(url)) {
        errors.push(`${SERVER_JSON}: lists remote ${url}, which ${CLAUDE_MCP_JSON} does not use`);
      }
    }
  }

  return errors;
}

function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
}

function main() {
  const server = readJson(SERVER_JSON);
  const bridgePkg = readJson(BRIDGE_PACKAGE_JSON);
  const claudeMcp = readJson(CLAUDE_MCP_JSON);

  const errors = checkServerJson({ server, bridgePkg, claudeMcp });
  if (errors.length) {
    console.error('server.json check failed:');
    for (const e of errors) console.error(`  ✗ ${e}`);
    console.error('\nFix server.json, bump its "version", and re-publish the registry listing (see CONTRIBUTING.md).');
    process.exit(1);
  }
  console.log(`  ✓ ${SERVER_JSON}: ${bridgePkg.name}@${bridgePkg.version} and the hosted remote match what the repo ships.`);
}

module.exports = { checkServerJson };

if (require.main === module) main();
