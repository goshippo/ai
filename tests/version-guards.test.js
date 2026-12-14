'use strict';

// Behavior tests for the two version guards CI runs on pull requests:
//   scripts/check-app-plugin-version-drift.sh  (GitHub Release channel, asks gh)
//   scripts/check-clawhub-version-drift.sh     (ClawHub registry, asks npx clawhub)
// Each case builds a throwaway git repo with a base commit and a PR commit,
// copies the real script in, and puts stub `gh` and `npx` scripts first on PATH,
// so nothing here touches the network. Needs bash, git, jq and python3, the same
// tools the scripts use in CI; without them the cases are skipped, not failed.
// Run: node --test tests/version-guards.test.js (part of npm test).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const APP_GUARD = 'scripts/check-app-plugin-version-drift.sh';
const CLAWHUB_GUARD = 'scripts/check-clawhub-version-drift.sh';
const BUNDLE = 'providers/clawhub/skills/shippo/SKILL.md';

const MISSING = ['bash', 'git', 'jq', 'python3'].filter(
  (cmd) => spawnSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' }).status !== 0,
);
const SKIP = MISSING.length ? `needs ${MISSING.join(', ')}` : false;

// Stub gh: answers `gh release view <tag>` the way the real CLI does.
const STUB_GH = [
  '#!/usr/bin/env bash',
  'echo "gh $*" >> "$STUB_LOG"',
  'case "$STUB_GH" in',
  '  exists) echo "tag: $3"; exit 0 ;;',
  '  missing) echo "release not found" >&2; exit 1 ;;',
  '  unauthorized) echo \'non-200 OK status code: 401 Unauthorized body: {"message": "Bad credentials"}\' >&2; exit 1 ;;',
  '  *) echo "stub gh: unexpected STUB_GH=$STUB_GH" >&2; exit 99 ;;',
  'esac',
  '',
].join('\n');

// Stub npx: answers `npx -y clawhub@<version> inspect <slug> --json`.
const STUB_NPX = [
  '#!/usr/bin/env bash',
  'echo "npx $*" >> "$STUB_LOG"',
  'case "$STUB_NPX" in',
  '  latest:*) printf \'{"skill":{"slug":"shippo","tags":{"latest":"%s"}}}\\n\' "${STUB_NPX#latest:}"; exit 0 ;;',
  '  network) echo "npm error code ENOTFOUND (registry unreachable)" >&2; exit 1 ;;',
  '  odd-json) echo \'{"error":"rate limited"}\'; exit 0 ;;',
  '  *) echo "stub npx: unexpected STUB_NPX=$STUB_NPX" >&2; exit 99 ;;',
  'esac',
  '',
].join('\n');

const temps = [];
test.after(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function writeFiles(dir, files) {
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    if (text === null) {
      fs.rmSync(abs, { force: true });
      continue;
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
}

// A repo with `base` committed, then `pr` committed on top. Returns the base SHA.
function makeRepo(script, base, pr) {
  const dir = tempDir('version-guard-');
  const git = (...args) => execFileSync('git', [
    '-c', 'user.email=test@example.invalid', '-c', 'user.name=test',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args,
  ], { cwd: dir, stdio: 'pipe' }).toString().trim();
  git('init', '-q');
  writeFiles(dir, { ...base, [script]: fs.readFileSync(path.join(ROOT, script), 'utf8') });
  git('add', '-A');
  git('commit', '-qm', 'base');
  const baseSha = git('rev-parse', 'HEAD');
  writeFiles(dir, pr);
  git('add', '-A');
  git('commit', '-qm', 'pr');
  return { dir, baseSha };
}

function runGuard(script, repo, stubEnv) {
  const stubs = tempDir('version-guard-stubs-');
  fs.writeFileSync(path.join(stubs, 'gh'), STUB_GH, { mode: 0o755 });
  fs.writeFileSync(path.join(stubs, 'npx'), STUB_NPX, { mode: 0o755 });
  const log = path.join(stubs, 'calls.log');
  fs.writeFileSync(log, '');
  const r = spawnSync('bash', [script, repo.baseSha], {
    cwd: repo.dir,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${stubs}${path.delimiter}${process.env.PATH}`, STUB_LOG: log, ...stubEnv },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}`, calls: fs.readFileSync(log, 'utf8') };
}

// --- app-plugin guard (scripts/check-app-plugin-version-drift.sh) ------------

const APP_BASE = {
  'package.json': '{ "version": "1.5.8" }\n',
  'providers/claude/plugin/README.md': 'base\n',
  'scripts/build-app-plugin.js': '// base\n',
  'other.md': 'base\n',
};
const APP_PLUGIN_CHANGE = { 'providers/claude/plugin/README.md': 'changed\n' };

test('app-plugin guard: no footprint change, no release lookup', { skip: SKIP }, () => {
  const r = runGuard(APP_GUARD, makeRepo(APP_GUARD, APP_BASE, { 'other.md': 'changed\n' }), { STUB_GH: 'exists' });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /App-plugin content unchanged since base/);
  assert.equal(r.calls, '');
});

test('app-plugin guard: a release for the version already exists, so it fails', { skip: SKIP }, () => {
  const r = runGuard(APP_GUARD, makeRepo(APP_GUARD, APP_BASE, APP_PLUGIN_CHANGE), { STUB_GH: 'exists' });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /::error::App-plugin content changed but a release for v1\.5\.8 already exists/);
  assert.match(r.out, /providers\/claude\/plugin\/README\.md/);
  assert.match(r.calls, /^gh release view v1\.5\.8$/m);
});

test('app-plugin guard: a change to the build script counts as a plugin change', { skip: SKIP }, () => {
  const r = runGuard(APP_GUARD, makeRepo(APP_GUARD, APP_BASE, { 'scripts/build-app-plugin.js': '// changed\n' }), { STUB_GH: 'exists' });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /scripts\/build-app-plugin\.js/);
});

test('app-plugin guard: gh says "release not found", so the release will be cut', { skip: SKIP }, () => {
  const r = runGuard(APP_GUARD, makeRepo(APP_GUARD, APP_BASE, APP_PLUGIN_CHANGE), { STUB_GH: 'missing' });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /OK: app-plugin content changed and no release for v1\.5\.8 exists yet/);
});

test('app-plugin guard: a gh error (401, bad token) is a warning, never an OK', { skip: SKIP }, () => {
  const r = runGuard(APP_GUARD, makeRepo(APP_GUARD, APP_BASE, APP_PLUGIN_CHANGE), { STUB_GH: 'unauthorized' });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /::warning::Could not tell whether release v1\.5\.8 exists/);
  assert.doesNotMatch(r.out, /OK: app-plugin content changed/);
});

// --- ClawHub guard (scripts/check-clawhub-version-drift.sh) ------------------

function bundle(version, body) {
  return `---\nname: shippo\n${version === null ? '' : `version: ${version}\n`}---\n\n${body}\n`;
}
const CLAWHUB_BASE = { [BUNDLE]: bundle('1.4.7', 'base body'), 'other.md': 'base\n' };

test('ClawHub guard: no bundle change, no registry lookup', { skip: SKIP }, () => {
  const r = runGuard(CLAWHUB_GUARD, makeRepo(CLAWHUB_GUARD, CLAWHUB_BASE, { 'other.md': 'changed\n' }), { STUB_NPX: 'latest:1.4.7' });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /ClawHub bundle unchanged since base/);
  assert.equal(r.calls, '');
});

test('ClawHub guard: content changed but the version equals the registry latest, so it fails', { skip: SKIP }, () => {
  const r = runGuard(CLAWHUB_GUARD, makeRepo(CLAWHUB_GUARD, CLAWHUB_BASE, { [BUNDLE]: bundle('1.4.7', 'new body') }), { STUB_NPX: 'latest:1.4.7' });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /::error::ClawHub bundle content changed but the bundle version \(1\.4\.7\) equals the registry latest \(1\.4\.7\)/);
  assert.match(r.calls, /^npx -y clawhub@[\d.]+ inspect shippo --json$/m);
});

test('ClawHub guard: content changed with a new version, so it will publish', { skip: SKIP }, () => {
  const r = runGuard(CLAWHUB_GUARD, makeRepo(CLAWHUB_GUARD, CLAWHUB_BASE, { [BUNDLE]: bundle('1.4.8', 'new body') }), { STUB_NPX: 'latest:1.4.7' });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /OK: ClawHub bundle content changed and the bundle version \(1\.4\.8\) differs from the registry latest \(1\.4\.7\)/);
});

test('ClawHub guard: a registry error (npx fails) warns and does not block', { skip: SKIP }, () => {
  const r = runGuard(CLAWHUB_GUARD, makeRepo(CLAWHUB_GUARD, CLAWHUB_BASE, { [BUNDLE]: bundle('1.4.7', 'new body') }), { STUB_NPX: 'network' });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /::warning::Could not read ClawHub registry latest for shippo/);
});

test('ClawHub guard: a registry answer without a latest tag warns and does not block', { skip: SKIP }, () => {
  const r = runGuard(CLAWHUB_GUARD, makeRepo(CLAWHUB_GUARD, CLAWHUB_BASE, { [BUNDLE]: bundle('1.4.7', 'new body') }), { STUB_NPX: 'odd-json' });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /::warning::Could not read ClawHub registry latest for shippo/);
});

test('ClawHub guard: a bundle without a version line fails', { skip: SKIP }, () => {
  // Today the script exits under `set -e` before its own "Could not read ClawHub
  // bundle version" message prints, so only the exit status is asserted.
  const r = runGuard(CLAWHUB_GUARD, makeRepo(CLAWHUB_GUARD, CLAWHUB_BASE, { [BUNDLE]: bundle(null, 'new body') }), { STUB_NPX: 'latest:1.4.7' });
  assert.notEqual(r.status, 0, r.out);
  assert.doesNotMatch(r.out, /OK: ClawHub bundle content changed/);
});
