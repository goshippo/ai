#!/usr/bin/env node
'use strict';

// release-versions.js: version comparison and release-tag selection shared by
// the release workflows (release.yml, publish-clawhub.yml, publish-shippo-mcp.yml
// and release-health.yml). Versions are dotted numbers such as 1.5.8 or 3.0.10.
// They are compared numerically, never as strings (3.0.10 is newer than 3.0.9)
// and never by release date (a maintenance release of an older line is newer by
// date but not by version).
//
// CLI:
//   node scripts/release-versions.js newest-tag --prefix <prefix>
//       stdin: the JSON array from `gh release list --json tagName,isDraft,isPrerelease`.
//       Prints the tag "<prefix><version>" with the highest version among
//       published releases (drafts and prereleases skipped). Exits 1 if none.
//   node scripts/release-versions.js at-least <version> <minimum>
//       Exits 0 when version >= minimum, 1 when it is lower.

const fs = require('fs');

const VERSION_RE = /^\d+(\.\d+)*$/;

/** "1.5.8" -> [1, 5, 8]; null for anything that is not a plain dotted version. */
function parseVersion(v) {
  const s = String(v === undefined || v === null ? '' : v).trim();
  return VERSION_RE.test(s) ? s.split('.').map(Number) : null;
}

/** -1, 0 or 1. Missing segments count as 0 (1.5 equals 1.5.0). Throws on a non-version. */
function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa) throw new Error(`not a version: ${JSON.stringify(a)}`);
  if (!pb) throw new Error(`not a version: ${JSON.stringify(b)}`);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** True when version is the same as or newer than minimum. */
function isAtLeast(version, minimum) {
  return compareVersions(version, minimum) >= 0;
}

/**
 * The tag "<prefix><version>" with the highest version among published releases.
 * releases: [{ tagName, isDraft, isPrerelease }] as `gh release list --json` prints them.
 * Skips drafts, prereleases and tags whose remainder is not a plain version.
 * Returns null when nothing qualifies.
 */
function newestTag(releases, prefix) {
  let best = null;
  for (const r of Array.isArray(releases) ? releases : []) {
    if (!r || r.isDraft || r.isPrerelease || typeof r.tagName !== 'string') continue;
    if (!r.tagName.startsWith(prefix)) continue;
    const version = r.tagName.slice(prefix.length);
    if (!parseVersion(version)) continue;
    if (!best || compareVersions(version, best.version) > 0) best = { tag: r.tagName, version };
  }
  return best ? best.tag : null;
}

function main(argv) {
  const [cmd, ...rest] = argv;
  try {
    if (cmd === 'newest-tag') {
      const i = rest.indexOf('--prefix');
      const prefix = i === -1 ? '' : rest[i + 1];
      if (!prefix) throw new Error('usage: newest-tag --prefix <prefix> < releases.json');
      const tag = newestTag(JSON.parse(fs.readFileSync(0, 'utf8')), prefix);
      if (!tag) throw new Error(`no published ${prefix}<version> release found`);
      process.stdout.write(`${tag}\n`);
      return 0;
    }
    if (cmd === 'at-least') {
      const [version, minimum] = rest;
      if (!version || !minimum) throw new Error('usage: at-least <version> <minimum>');
      if (isAtLeast(version, minimum)) return 0;
      console.error(`${version} is lower than ${minimum}`);
      return 1;
    }
    throw new Error('usage: release-versions.js newest-tag --prefix <prefix> | at-least <version> <minimum>');
  } catch (e) {
    console.error(`::error::${e.message}`);
    return 1;
  }
}

module.exports = { parseVersion, compareVersions, isAtLeast, newestTag };

if (require.main === module) process.exitCode = main(process.argv.slice(2));
