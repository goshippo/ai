#!/usr/bin/env node
'use strict';

// check-changelog.js <base-ref>: when a PR changes shipped skill content
// (skills/ or the ClawHub template), CHANGELOG.md must gain an entry (PR template:
// "Updated CHANGELOG.md under Unreleased").

const { execFileSync } = require('child_process');

const SHIPPED = /^(skills\/|providers\/clawhub\/skills\/shippo\/SKILL\.md\.template$)/;

/** True when a unified diff adds at least one line with text in it. */
function addsText(diff) {
  return diff.split('\n').some((l) => l.startsWith('+') && !l.startsWith('+++') && l.slice(1).trim() !== '');
}

// Past PRs add their notes under "## [Unreleased]" or under a new "## <version>"
// heading, so the rule is only "the PR adds a CHANGELOG line", not "under Unreleased".
function check({ changedFiles, changelogDiff }) {
  if (!changedFiles.some((f) => SHIPPED.test(f))) return [];
  return addsText(changelogDiff) ? [] : ['skills/ or the ClawHub template changed, but CHANGELOG.md gained no entry'];
}

function main() {
  const base = process.argv[2] || 'origin/main';
  const git = (...a) => execFileSync('git', a, { encoding: 'utf8' });
  const errors = check({
    changedFiles: git('diff', '--name-only', `${base}...HEAD`).split('\n').filter(Boolean),
    changelogDiff: git('diff', '-U0', `${base}...HEAD`, '--', 'CHANGELOG.md'),
  });
  if (errors.length) {
    for (const e of errors) console.error(`::error file=CHANGELOG.md::${e}`);
    process.exit(1);
  }
  console.log('  ✓ CHANGELOG.md: entry present (or no shipped content changed).');
}

module.exports = { addsText, check };

if (require.main === module) main();
