#!/usr/bin/env node
'use strict';

// release-gates.js: the publish decisions of release.yml and publish-clawhub.yml,
// kept here so tests/release-gates.test.js can cover them. The workflows fetch
// state with gh and the ClawHub CLI, save it to files, and ask this script.
// key=value lines on stdout are meant for $GITHUB_OUTPUT; notes go to stderr.
//
// CLI:
//   release-decision --version <v> --release <file> --releases <file> [--force true]
//       --release: `gh release view v<v> --json isDraft,assets`, or the word null
//       when there is no such release. --releases: `gh release list --json
//       tagName,isDraft,isPrerelease`. Prints tag=, version=, release=true|false.
//       A release only counts as done when it is published (not a draft) and
//       carries every asset in RELEASE_ASSETS, so a release that an earlier run
//       left half-uploaded is completed instead of skipped. Exits 1 instead of
//       publishing a version lower than the newest v<version> release.
//   release-complete --release <file>
//       Exits 1 unless the release is published and carries every asset.
//   changelog-section --version <v> [--file CHANGELOG.md]
//       Prints the body under "## <v>" (also "## [<v>]" and "## <v> <date>").
//       Prints nothing when CHANGELOG.md has no such heading.
//   clawhub-decision --version <v> --inspect <file>
//       --inspect: `clawhub inspect shippo --json`. Prints version=, publish=.
//       Fails closed: exits 1 when the answer carries no latest version, or when
//       <v> is lower than it (publishing with --tags latest would move latest back).
//   clawhub-is-latest --version <v> --inspect <file>
//       Exits 0 when the registry's latest tag is <v>, else 1.

const fs = require('fs');
const { compareVersions, newestTag, parseVersion } = require('./release-versions.js');

// What docs.goshippo.com links as releases/latest/download/<name>.
const RELEASE_ASSETS = ['shippo-plugin.zip', 'shippo-knowledge-pack.md', 'shippo.dxt'];

/**
 * release: `gh release view --json isDraft,assets` output, or null when there is none.
 * Returns { state: 'missing' | 'incomplete' | 'complete', draft, missing: [asset names] }.
 */
function releaseState(release, required = RELEASE_ASSETS) {
  if (!release) return { state: 'missing', draft: false, missing: required.slice() };
  const names = new Set((Array.isArray(release.assets) ? release.assets : []).map((a) => a && a.name));
  const missing = required.filter((n) => !names.has(n));
  const draft = Boolean(release.isDraft);
  return { state: draft || missing.length ? 'incomplete' : 'complete', draft, missing };
}

function describeIncomplete(tag, s) {
  const parts = [];
  if (s.draft) parts.push('is a draft');
  if (s.missing.length) parts.push(`is missing ${s.missing.join(', ')}`);
  return `${tag} ${parts.join(' and ')}`;
}

/**
 * Decides whether release.yml publishes. Returns
 * { tag, version, release: boolean, notes: [{ level, message }] } or { error }.
 */
function releaseDecision({ version, force = false, release, releases }) {
  if (!parseVersion(version)) return { error: `package.json version ${JSON.stringify(version)} is not a plain dotted version` };
  const tag = `v${version}`;
  const s = releaseState(release);
  const notes = [];
  let publish;
  if (s.state === 'complete') {
    publish = Boolean(force);
    notes.push({
      level: 'notice',
      message: force
        ? `${tag} is complete; force is set, so its assets are rebuilt and replaced.`
        : `${tag} is published with all assets; nothing to do. Bump package.json:version to cut a new release.`,
    });
  } else if (s.state === 'incomplete') {
    publish = true;
    notes.push({ level: 'warning', message: `${describeIncomplete(tag, s)}; completing it.` });
  } else {
    publish = true;
    notes.push({ level: 'notice', message: `No release for ${tag} yet; creating it.` });
  }

  const newest = newestTag(releases, 'v');
  if (newest && compareVersions(version, newest.slice(1)) < 0) {
    const message = `package.json version ${version} is lower than the newest release ${newest}`;
    if (publish) {
      return { error: `${message}. Clients update only when the version goes up, so this release would not reach anyone on ${newest}. Set package.json:version above ${newest.slice(1)}.` };
    }
    notes.push({ level: 'warning', message: `${message}; nothing is published, but the next bump must go above ${newest.slice(1)}.` });
  }
  return { tag, version, release: publish, notes };
}

/** Body of the CHANGELOG.md section for version, without its heading; '' when absent. */
function changelogSection(text, version) {
  const out = [];
  let on = false;
  for (const line of String(text).split(/\r?\n/)) {
    if (line.startsWith('## ')) {
      if (on) break;
      const m = /^\[?v?([^\]\s]+)\]?(?:\s|$)/.exec(line.slice(3).trim());
      on = Boolean(m) && m[1] === version;
      continue;
    }
    if (on) out.push(line);
  }
  while (out.length && !out[0].trim()) out.shift();
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return out.join('\n');
}

/** The registry's latest version from `clawhub inspect --json`, or null when there is none. */
function clawhubLatest(inspect) {
  const latest = inspect && inspect.skill && inspect.skill.tags && inspect.skill.tags.latest;
  return typeof latest === 'string' && latest.trim() ? latest.trim() : null;
}

/** Decides whether publish-clawhub.yml publishes. Returns { version, latest, publish, note } or { error }. */
function clawhubDecision({ version, inspect }) {
  if (!parseVersion(version)) return { error: `ClawHub bundle version ${JSON.stringify(version)} is not a plain dotted version` };
  const latest = clawhubLatest(inspect);
  if (!latest) {
    return { error: 'The registry answer for shippo/shippo has no latest version (not found, hidden by moderation, or an unexpected response). Not publishing without one.' };
  }
  if (!parseVersion(latest)) return { error: `The registry's latest version ${JSON.stringify(latest)} is not a plain dotted version` };
  const cmp = compareVersions(version, latest);
  if (cmp < 0) {
    return { error: `ClawHub bundle version ${version} is lower than the registry's latest ${latest}; publishing it with --tags latest would move latest backwards. Set the version in SKILL.md.template above ${latest}.` };
  }
  return {
    version,
    latest,
    publish: cmp > 0,
    note: cmp > 0
      ? `Will publish shippo/shippo@${version} (registry latest ${latest}).`
      : `ClawHub already serves shippo/shippo@${version}; nothing to publish.`,
  };
}

function readJson(file) {
  const text = fs.readFileSync(file, 'utf8');
  if (!text.trim()) throw new Error(`${file} is empty`);
  return JSON.parse(text);
}

function parseArgs(args) {
  const opts = {};
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith('--')) throw new Error(`unexpected argument ${args[i]}`);
    opts[args[i].slice(2)] = args[i + 1];
    i++;
  }
  return opts;
}

function need(opts, ...names) {
  for (const n of names) if (opts[n] === undefined) throw new Error(`--${n} is required`);
}

function annotate(level, message) {
  console.error(level === 'notice' ? message : `::${level}::${message}`);
}

function main(argv) {
  const [cmd, ...rest] = argv;
  try {
    const opts = parseArgs(rest);
    if (cmd === 'release-decision') {
      need(opts, 'version', 'release', 'releases');
      const d = releaseDecision({
        version: opts.version,
        force: opts.force === 'true',
        release: readJson(opts.release),
        releases: readJson(opts.releases),
      });
      if (d.error) throw new Error(d.error);
      for (const n of d.notes) annotate(n.level, n.message);
      process.stdout.write(`tag=${d.tag}\nversion=${d.version}\nrelease=${d.release}\n`);
      return 0;
    }
    if (cmd === 'release-complete') {
      need(opts, 'release');
      const release = readJson(opts.release);
      const s = releaseState(release);
      const tag = (release && release.tagName) || 'the release';
      if (s.state !== 'complete') throw new Error(s.state === 'missing' ? `${tag} does not exist` : describeIncomplete(tag, s));
      console.error(`${tag} is published with ${RELEASE_ASSETS.join(', ')}.`);
      return 0;
    }
    if (cmd === 'changelog-section') {
      need(opts, 'version');
      const body = changelogSection(fs.readFileSync(opts.file || 'CHANGELOG.md', 'utf8'), opts.version);
      if (body) process.stdout.write(`${body}\n`);
      return 0;
    }
    if (cmd === 'clawhub-decision') {
      need(opts, 'version', 'inspect');
      let inspect;
      try {
        inspect = readJson(opts.inspect);
      } catch (e) {
        throw new Error(`Could not read the registry answer for shippo/shippo (${e.message}). Not publishing without one.`);
      }
      const d = clawhubDecision({ version: opts.version, inspect });
      if (d.error) throw new Error(d.error);
      annotate('notice', d.note);
      process.stdout.write(`version=${d.version}\npublish=${d.publish}\n`);
      return 0;
    }
    if (cmd === 'clawhub-is-latest') {
      need(opts, 'version', 'inspect');
      let latest = null;
      try {
        latest = clawhubLatest(readJson(opts.inspect));
      } catch (e) {
        console.error(`could not read the registry answer: ${e.message}`);
      }
      if (latest === opts.version) {
        console.error(`clawhub.ai serves shippo/shippo@${opts.version} as latest.`);
        return 0;
      }
      console.error(`registry latest is ${latest || 'unknown'}, not ${opts.version}`);
      return 1;
    }
    throw new Error('usage: release-gates.js release-decision | release-complete | changelog-section | clawhub-decision | clawhub-is-latest');
  } catch (e) {
    console.error(`::error::${e.message}`);
    return 1;
  }
}

module.exports = { RELEASE_ASSETS, releaseState, releaseDecision, changelogSection, clawhubLatest, clawhubDecision };

if (require.main === module) process.exitCode = main(process.argv.slice(2));
