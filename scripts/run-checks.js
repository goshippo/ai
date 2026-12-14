#!/usr/bin/env node
'use strict';

// run-checks.js: the body of `npm test`. Runs every check even when an earlier
// one fails, then prints one line per check and exits 1 if any failed. A plain
// `a && b && c` chain stops at the first failure and hides the rest (after any
// canonical edit, check-drift fails until the regenerated files are staged, so
// the checks after it never ran locally).
//
// Order: the direct-edit guard reads the working tree as the contributor left
// it, so it runs before sync; sync rewrites the generated trees; every other
// check reads the synced tree. If sync itself fails, nothing after it means
// anything, so the run stops there.
//
// `--pr <base>` (npm run validate) adds what CI runs only on pull requests: the
// direct-edit guard against the base, both version guards, the CHANGELOG rule,
// and `claude plugin validate --strict` when the claude CLI is installed.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const testFiles = fs.readdirSync(path.join(ROOT, 'tests'))
  .filter((f) => f.endsWith('.test.js'))
  .sort()
  .map((f) => path.join('tests', f));

const BEFORE_SYNC = [['check-no-generated-edits', [npm, 'run', '-s', 'check-no-generated-edits']]];
const SYNC = ['sync', [npm, 'run', '-s', 'sync']];
// Every package.json script named check:<something> runs here, so a PR that
// adds a check adds one script line and never edits a shared "test" line (the
// open PRs #41, #42 and #43 all conflict on that one line today).
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const discovered = Object.keys(pkg.scripts || {}).filter((n) => n.startsWith('check:')).sort();
const CHECKS = [
  ['check-drift', [npm, 'run', '-s', 'check-drift']],
  ['validate-frontmatter', [npm, 'run', '-s', 'validate-frontmatter']],
  ['check-tool-references', [npm, 'run', '-s', 'check-tool-references']],
  ...discovered.map((n) => [n, [npm, 'run', '-s', n]]),
  // Every tests/*.test.js, so a new test file runs without editing package.json.
  ['unit tests', [process.execPath, '--test', ...testFiles]],
];

const prIdx = process.argv.indexOf('--pr');
if (prIdx !== -1) {
  const base = process.argv[prIdx + 1] || 'origin/main';
  CHECKS.push(
    ['generated-edits vs base', ['bash', 'scripts/check-no-generated-edits.sh', base]],
    ['clawhub-version-drift', ['bash', 'scripts/check-clawhub-version-drift.sh', base]],
    ['app-plugin-version-drift', ['bash', 'scripts/check-app-plugin-version-drift.sh', base]],
    ['changelog', [process.execPath, 'scripts/check-changelog.js', base]],
  );
  if (spawnSync('claude', ['--version'], { stdio: 'ignore' }).status === 0) {
    CHECKS.push(['claude plugin validate', ['claude', 'plugin', 'validate', '--strict', 'providers/claude/plugin']]);
  } else {
    console.log('note: claude CLI not found, skipping `claude plugin validate` (CI runs it).');
  }
}

function run([name, [cmd, ...args]]) {
  console.log(`\n=== ${name}`);
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit' });
  return { name, ok: r.status === 0 };
}

const results = BEFORE_SYNC.map(run);
const sync = run(SYNC);
results.push(sync);
if (sync.ok) results.push(...CHECKS.map(run));

console.log('\n=== summary');
for (const r of results) console.log(`  ${r.ok ? 'pass' : 'FAIL'}  ${r.name}`);
if (!sync.ok) console.log('  (sync failed, so the checks after it did not run)');
process.exit(results.every((r) => r.ok) ? 0 : 1);
