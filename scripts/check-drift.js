#!/usr/bin/env node
'use strict';

// check-drift.js: after `npm run sync`, fail if the generated trees differ from
// what is committed or staged, INCLUDING files sync created that git does not
// track yet. `git diff` alone ignores untracked files, so a new canonical file
// (a reference, a skill asset) whose mirrors were never committed used to pass.

const { execFileSync } = require('child_process');

const PATHSPEC = [
  'providers/',
  '.claude-plugin/',
  ':(exclude)providers/README.md',
  ':(exclude)providers/clawhub/skills/shippo/SKILL.md.template',
];

function lines(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).split('\n').filter(Boolean);
}

/** Returns { changed, added }: tracked files sync rewrote, and files sync created. */
function findDrift(cwd = process.cwd()) {
  return {
    changed: lines(['diff', '--name-only', '--', ...PATHSPEC], cwd),
    added: lines(['ls-files', '--others', '--exclude-standard', '--', ...PATHSPEC], cwd),
  };
}

function main() {
  const { changed, added } = findDrift();
  if (!changed.length && !added.length) {
    console.log('  ✓ generated trees match what is committed (no changed or new files).');
    return;
  }
  console.error('ERROR: npm run sync changed generated files. If you edited canonical (skills/ or package.json),');
  console.error('this is expected: commit these files with your change. Otherwise the committed mirrors were stale.');
  for (const f of changed) console.error(`  changed: ${f}`);
  for (const f of added) console.error(`  new (not committed): ${f}`);
  process.exit(1);
}

module.exports = { findDrift, PATHSPEC };

if (require.main === module) main();
