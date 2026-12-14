'use strict';

// npm test runs scripts/run-checks.js, which builds its list of checks from the
// package.json scripts and tests/*.test.js instead of a hand-kept && chain.
// These tests fail when a check or test script would drop out of npm test
// without anyone deciding it should:
//   - every check:* script runs;
//   - every test:* script's test files are among the files that run;
//   - any check:* or test:* script that does not run fails here unless it is in
//     ALLOWLIST with a reason (and an allowlisted script that does run fails too,
//     so the list cannot go stale).
// Run: node --test tests/run-checks.test.js (part of npm test).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'run-checks.js');

// Scripts npm test is allowed not to run, each with the reason. Empty today.
const ALLOWLIST = {};

// The npm test chain on main before the runner (f7976bc). None of it may drop out.
const CHAIN_BEFORE_RUNNER = [
  'check-no-generated-edits', 'sync', 'validate-frontmatter', 'check-drift', 'check-tool-references',
  'check:antigravity-plugin', 'test:antigravity-plugin', 'check:server-json', 'test:server-json',
];

// Loading the runner must not run it. Before the export seam it ran every check
// and called process.exit() at load time; trap that so the tests report it.
function load() {
  const exit = process.exit;
  process.exit = (code) => {
    throw new Error(`loading ${path.basename(SCRIPT)} called process.exit(${code}); it must only run when executed directly`);
  };
  try {
    return { mod: require(SCRIPT), loadError: null };
  } catch (err) {
    return { mod: {}, loadError: err };
  } finally {
    process.exit = exit;
  }
}
const { mod, loadError } = load();

const normalize = (file) => file.replace(/\\/g, '/').replace(/^\.\//, '');
const steps = (p) => [...p.beforeSync, p.sync, ...p.checks];
const scriptsRun = (p) => new Set(steps(p).map((s) => s.script).filter(Boolean));
const filesRun = (p) => new Set(steps(p).flatMap((s) => s.files || []).map(normalize));

/** Test files a test:* script names, e.g. "node --test tests/a.test.js" -> ["tests/a.test.js"]. */
function testFilesOf(command) {
  return command.split(/\s+/).map(normalize).filter((t) => /^tests\/.+\.js$/.test(t));
}

/** Names of check:* and test:* scripts a plan does not run. */
function uncovered(scripts, p) {
  const ran = scriptsRun(p);
  const files = filesRun(p);
  return Object.entries(scripts)
    .filter(([name, command]) => {
      if (name.startsWith('check:')) return !ran.has(name);
      if (name.startsWith('test:')) {
        const named = testFilesOf(command);
        return named.length === 0 || !named.every((f) => files.has(f));
      }
      return false;
    })
    .map(([name]) => name)
    .sort();
}

function inputs() {
  return mod.readInputs(ROOT);
}
function defaultPlan() {
  return mod.plan(inputs());
}

test('loading the runner runs nothing and exports plan()', () => {
  assert.equal(loadError, null);
  assert.equal(typeof mod.plan, 'function');
  assert.equal(typeof mod.readInputs, 'function');
});

test('every check:* script is in the plan', () => {
  const { scripts } = inputs();
  const ran = scriptsRun(defaultPlan());
  const checks = Object.keys(scripts).filter((n) => n.startsWith('check:'));
  assert.ok(checks.length > 0, 'no check:* scripts found');
  assert.deepEqual(checks.filter((n) => !ran.has(n)), []);
});

test("every test:* script's test files are among the files the plan runs", () => {
  const { scripts } = inputs();
  const files = filesRun(defaultPlan());
  const missing = Object.entries(scripts)
    .filter(([name]) => name.startsWith('test:'))
    .flatMap(([name, command]) => testFilesOf(command).filter((f) => !files.has(f)).map((f) => `${name}: ${f}`));
  assert.deepEqual(missing, []);
});

test('a check:* or test:* script the plan does not cover fails unless allowlisted', () => {
  const { scripts } = inputs();
  const gaps = uncovered(scripts, defaultPlan());
  assert.deepEqual(gaps.filter((n) => !(n in ALLOWLIST)), [], 'add the script to npm test, or to ALLOWLIST with a reason');
  const stale = Object.keys(ALLOWLIST).filter((n) => !(n in scripts) || !gaps.includes(n));
  assert.deepEqual(stale, [], 'these ALLOWLIST entries are missing or already run by npm test');
});

test('the uncovered-script check catches what it should', () => {
  // Fixture, so the rule is shown to fire even while the real repo has no gaps.
  const scripts = {
    'check:a': 'node scripts/a.js',
    'test:a': 'node --test tests/a.test.js',
    'test:missing': 'node --test tests/gone.test.js',
    'test:not-node-test': 'node scripts/something.js',
    lint: 'eslint .',
  };
  const p = mod.plan({ scripts, testFiles: ['tests/a.test.js'] });
  assert.deepEqual(uncovered(scripts, p), ['test:missing', 'test:not-node-test']);
});

test('every script of the old npm test chain is still in the plan', () => {
  const p = defaultPlan();
  const { scripts } = inputs();
  const ran = scriptsRun(p);
  const files = filesRun(p);
  const dropped = CHAIN_BEFORE_RUNNER.filter((name) => {
    if (!name.startsWith('test:')) return !ran.has(name);
    const named = testFilesOf(scripts[name] || '');
    return named.length === 0 || !named.every((f) => files.has(f));
  });
  assert.deepEqual(dropped, []);
});

test('every other check*, validate* or test* script runs in npm test or npm run validate, or is allowlisted', () => {
  // Catches a check named with a hyphen (check-foo), which the check:* rule cannot see.
  const { scripts, testFiles } = inputs();
  const ran = new Set([...scriptsRun(defaultPlan()), ...scriptsRun(mod.plan({ scripts, testFiles, pr: 'origin/main', claude: true }))]);
  const files = filesRun(defaultPlan());
  const loose = Object.entries(scripts)
    .filter(([name]) => /^(check|validate|test)([:-]|$)/.test(name) && !['test', 'validate'].includes(name))
    .filter(([name, command]) => {
      if (name.startsWith('test')) return !testFilesOf(command).length || !testFilesOf(command).every((f) => files.has(f));
      return !ran.has(name);
    })
    .map(([name]) => name)
    .filter((name) => !(name in ALLOWLIST));
  assert.deepEqual(loose, []);
});

test('the plan runs every tests/*.test.js file, after sync', () => {
  const p = defaultPlan();
  const unit = p.checks.find((s) => s.files);
  assert.ok(unit, 'no unit-test step');
  assert.deepEqual(unit.files, inputs().testFiles);
  assert.equal(p.sync.script, 'sync');
  assert.deepEqual(p.beforeSync.map((s) => s.script), ['check-no-generated-edits']);
});

test('--pr adds the pull-request checks against the base, and claude only when installed', () => {
  const base = mod.plan({ ...inputs(), pr: null });
  assert.deepEqual(base.checks.filter((s) => s.cmd.includes('origin/main')), []);
  const pr = mod.plan({ ...inputs(), pr: 'origin/main', claude: false });
  const names = pr.checks.map((s) => s.name);
  for (const n of ['generated-edits vs base', 'clawhub-version-drift', 'app-plugin-version-drift', 'changelog']) {
    assert.ok(names.includes(n), `missing ${n}`);
  }
  assert.ok(pr.checks.filter((s) => s.script).every((s) => s.cmd.at(-1) !== 'origin/main' || s.cmd.includes('--')), 'base must follow -- for npm scripts');
  assert.ok(!names.includes('claude plugin validate'));
  assert.ok(mod.plan({ ...inputs(), pr: 'origin/main', claude: true }).checks.some((s) => s.name === 'claude plugin validate'));
});
