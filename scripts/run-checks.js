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
//
// What runs is a pure function of the package.json scripts and the test files
// (plan() below). tests/run-checks.test.js uses it to fail when a check or test
// script would drop out of npm test without anyone deciding it should.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

// Scripts the npm test chain ran before this runner that do not follow the
// check:<name> convention. Every script named check:<name> is added on top, so
// a PR that adds a check adds one script line and never edits a shared "test"
// line (the open PRs #41, #42 and #43 all conflict on that one line today).
const CORE_CHECKS = ['check-drift', 'validate-frontmatter', 'check-tool-references'];

/**
 * What `npm test` runs, as data. Pure: everything comes from the arguments.
 *
 * @param {object} input
 * @param {Object<string, string>} input.scripts  package.json "scripts"
 * @param {string[]} input.testFiles  test files, repo-relative (tests/x.test.js)
 * @param {string|null} [input.pr]    base ref for --pr mode, null otherwise
 * @param {boolean} [input.claude]    whether the claude CLI is installed (--pr mode)
 * @param {string} [input.npm]        npm executable
 * @param {string} [input.node]       node executable
 * @returns {{ beforeSync: object[], sync: object, checks: object[] }} steps of
 *   the form { name, cmd: [program, ...args], script?: npm script it runs,
 *   files?: test files it runs }
 */
function plan({ scripts, testFiles, pr = null, claude = false, npm = 'npm', node = 'node' }) {
  const npmStep = (script, ...args) => ({
    name: script,
    script,
    cmd: [npm, 'run', '-s', script, ...(args.length ? ['--', ...args] : [])],
  });
  const discovered = Object.keys(scripts || {}).filter((name) => name.startsWith('check:')).sort();
  const checks = [
    ...CORE_CHECKS.map((name) => npmStep(name)),
    ...discovered.map((name) => npmStep(name)),
    // Every tests/*.test.js, so a new test file runs without editing package.json.
    { name: 'unit tests', cmd: [node, '--test', ...testFiles], files: [...testFiles] },
  ];
  if (pr) {
    checks.push(
      { ...npmStep('check-no-generated-edits', pr), name: 'generated-edits vs base' },
      { ...npmStep('check-clawhub-version-drift', pr), name: 'clawhub-version-drift' },
      { ...npmStep('check-app-plugin-version-drift', pr), name: 'app-plugin-version-drift' },
      { name: 'changelog', cmd: [node, 'scripts/check-changelog.js', pr] },
    );
    if (claude) {
      checks.push({ name: 'claude plugin validate', cmd: ['claude', 'plugin', 'validate', '--strict', 'providers/claude/plugin'] });
    }
  }
  return { beforeSync: [npmStep('check-no-generated-edits')], sync: npmStep('sync'), checks };
}

/** The inputs plan() takes, read from a checkout. */
function readInputs(root = ROOT) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const testFiles = fs.readdirSync(path.join(root, 'tests'))
    .filter((f) => f.endsWith('.test.js'))
    .sort()
    .map((f) => `tests/${f}`);
  return { scripts: pkg.scripts || {}, testFiles };
}

function main(argv) {
  const prIdx = argv.indexOf('--pr');
  const pr = prIdx === -1 ? null : argv[prIdx + 1] || 'origin/main';
  const claude = pr !== null && spawnSync('claude', ['--version'], { stdio: 'ignore' }).status === 0;
  if (pr !== null && !claude) console.log('note: claude CLI not found, skipping `claude plugin validate` (CI runs it).');

  const steps = plan({
    ...readInputs(),
    pr,
    claude,
    npm: process.platform === 'win32' ? 'npm.cmd' : 'npm',
    node: process.execPath,
  });

  const run = (step) => {
    console.log(`\n=== ${step.name}`);
    const r = spawnSync(step.cmd[0], step.cmd.slice(1), { cwd: ROOT, stdio: 'inherit' });
    return { name: step.name, ok: r.status === 0 };
  };

  const results = steps.beforeSync.map(run);
  const sync = run(steps.sync);
  results.push(sync);
  if (sync.ok) results.push(...steps.checks.map(run));

  console.log('\n=== summary');
  for (const r of results) console.log(`  ${r.ok ? 'pass' : 'FAIL'}  ${r.name}`);
  if (!sync.ok) console.log('  (sync failed, so the checks after it did not run)');
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}

module.exports = { plan, readInputs, CORE_CHECKS };

if (require.main === module) main(process.argv.slice(2));
