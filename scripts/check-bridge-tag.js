#!/usr/bin/env node
'use strict';

// check-bridge-tag.js: the guard publish-shippo-mcp.yml runs on a shippo-mcp-v*
// tag before it builds anything. The tag, tools/modelcontextprotocol/package.json
// (the npm package) and tools/modelcontextprotocol/manifest.json (the .dxt) must
// name the same version, so a GitHub release, its shippo.dxt and the npm package
// can never disagree. Whether the tagged commit is on main is checked in the
// workflow with git merge-base.
//
//   node scripts/check-bridge-tag.js <tag> [--dir <bridge dir>]
//
// Exits 1 with ::error:: annotations when anything differs.

const fs = require('fs');
const path = require('path');
const { parseVersion } = require('./release-versions.js');

const TAG_PREFIX = 'shippo-mcp-v';
const BRIDGE_DIR = path.join(__dirname, '..', 'tools', 'modelcontextprotocol');

/** Returns a list of problems; empty when the tag and both manifests agree. */
function checkBridgeTag({ tag, packageVersion, manifestVersion }) {
  if (typeof tag !== 'string' || !tag.startsWith(TAG_PREFIX)) return [`${JSON.stringify(tag)} is not a ${TAG_PREFIX}<version> tag`];
  const version = tag.slice(TAG_PREFIX.length);
  if (!parseVersion(version)) return [`${tag} does not end in a plain dotted version`];
  const problems = [];
  if (packageVersion !== version) problems.push(`${tag} is version ${version}, but tools/modelcontextprotocol/package.json is ${packageVersion}`);
  if (manifestVersion !== version) problems.push(`${tag} is version ${version}, but tools/modelcontextprotocol/manifest.json (the .dxt manifest) is ${manifestVersion}`);
  return problems;
}

function main(argv) {
  const tag = argv[0];
  const i = argv.indexOf('--dir');
  const dir = i === -1 ? BRIDGE_DIR : argv[i + 1];
  if (!tag || tag.startsWith('--')) {
    console.error('::error::usage: check-bridge-tag.js <tag> [--dir <bridge dir>]');
    return 1;
  }
  const read = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).version;
  const problems = checkBridgeTag({ tag, packageVersion: read('package.json'), manifestVersion: read('manifest.json') });
  for (const p of problems) console.error(`::error::${p}`);
  if (problems.length) return 1;
  console.log(`${tag}: package.json and manifest.json both say ${tag.slice(TAG_PREFIX.length)}.`);
  return 0;
}

module.exports = { TAG_PREFIX, checkBridgeTag };

if (require.main === module) process.exitCode = main(process.argv.slice(2));
