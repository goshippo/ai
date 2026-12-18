'use strict';

// Runs the two version guards (scripts/check-app-plugin-version-drift.sh and
// scripts/check-clawhub-version-drift.sh) against throwaway git repos, with fake
// `gh` and `npx` on PATH so no test reaches GitHub or the ClawHub registry.

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const APP_SCRIPT = path.join(ROOT, 'scripts/check-app-plugin-version-drift.sh');
const CLAWHUB_SCRIPT = path.join(ROOT, 'scripts/check-clawhub-version-drift.sh');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'version-drift-test-'));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

// Fake gh: `gh release view <tag>` exits 0 only for tags listed in FAKE_RELEASES.
// Fake npx: `npx ... clawhub inspect` prints FAKE_CLAWHUB_LATEST as the registry latest.
const BIN = path.join(TMP, 'bin');
fs.mkdirSync(BIN);
fs.writeFileSync(
  path.join(BIN, 'gh'),
  '#!/bin/sh\n[ "$1 $2" = "release view" ] || exit 1\ncase " $FAKE_RELEASES " in *" $3 "*) exit 0;; esac\nexit 1\n',
  { mode: 0o755 },
);
fs.writeFileSync(
  path.join(BIN, 'npx'),
  '#!/bin/sh\nprintf \'{"skill":{"tags":{"latest":"%s"}}}\' "$FAKE_CLAWHUB_LATEST"\n',
  { mode: 0o755 },
);

let repoCount = 0;

function git(dir, ...args) {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
}

function write(dir, rel, content) {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function setVersion(dir, version) {
  write(dir, 'package.json', `${JSON.stringify({ name: 'fixture', version }, null, 2)}\n`);
}

function setBundleVersion(dir, version) {
  write(dir, 'providers/clawhub/skills/shippo/SKILL.md', `---\nname: shippo\nversion: ${version}\n---\n\nBundle body.\n`);
}

// CHANGELOG with far-apart slots, so two branches that each fill a different
// slot merge without a conflict.
const SLOTS = ['top', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'bottom'];
function changelog(entries = {}) {
  return `# Changelog\n\n${SLOTS.map((s) => `<!-- ${s} -->\n${entries[s] ? `${entries[s]}\n` : ''}`).join('\n')}`;
}

function commit(dir, message) {
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', message);
  return git(dir, 'rev-parse', 'HEAD');
}

// A repo whose first commit is "main" at plugin 1.5.14 and bundle 1.4.15.
function repo() {
  repoCount += 1;
  const dir = path.join(TMP, `repo-${repoCount}`);
  fs.mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'user.name', 'test');
  git(dir, 'config', 'commit.gpgsign', 'false');
  setVersion(dir, '1.5.14');
  setBundleVersion(dir, '1.4.15');
  write(dir, 'CHANGELOG.md', changelog());
  write(dir, 'providers/claude/plugin/README.md', 'Plugin readme.\n');
  const base = commit(dir, 'main at 1.5.14');
  return { dir, base };
}

function run(script, dir, args, env = {}) {
  const r = spawnSync('bash', [script, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${BIN}${path.delimiter}${process.env.PATH}`, FAKE_RELEASES: 'v1.5.14', FAKE_CLAWHUB_LATEST: '1.4.15', ...env },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

// --- app plugin (package.json:version) ---

test('plugin change with a higher version and a CHANGELOG line passes', () => {
  const { dir, base } = repo();
  setVersion(dir, '1.5.15');
  write(dir, 'CHANGELOG.md', changelog({ top: '### Changed (1.5.15)' }));
  write(dir, 'providers/claude/plugin/README.md', 'New readme.\n');
  commit(dir, 'change');
  const r = run(APP_SCRIPT, dir, [base]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /rises from 1\.5\.14 to 1\.5\.15/);
});

test('two PRs that both take 1.5.15: the second fails after it merges main', () => {
  const { dir, base } = repo();
  git(dir, 'checkout', '-q', '-b', 'second');
  setVersion(dir, '1.5.15');
  write(dir, 'CHANGELOG.md', changelog({ bottom: '### Changed (1.5.15) second' }));
  write(dir, 'providers/claude/plugin/second.md', 'Second PR.\n');
  commit(dir, 'second PR');
  // Before the first PR merges, the second PR passes against the old main.
  assert.equal(run(APP_SCRIPT, dir, [base]).code, 0);

  git(dir, 'checkout', '-q', 'main');
  setVersion(dir, '1.5.15');
  write(dir, 'CHANGELOG.md', changelog({ top: '### Changed (1.5.15) first' }));
  write(dir, 'providers/claude/plugin/first.md', 'First PR.\n');
  const mainAfterFirst = commit(dir, 'first PR merged');

  // Branch protection makes the second PR merge main; package.json merges cleanly (same edit on both sides).
  git(dir, 'checkout', '-q', 'second');
  git(dir, 'merge', '-q', '--no-edit', 'main');
  // Release v1.5.15 is not cut yet, so only the base comparison can catch this.
  const r = run(APP_SCRIPT, dir, [mainAfterFirst], { FAKE_RELEASES: 'v1.5.14' });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /not higher than the base's \(1\.5\.15\)/);
  assert.match(r.out, /providers\/claude\/plugin\/second\.md/);

  // Taking 1.5.16 and naming it in CHANGELOG.md fixes it.
  setVersion(dir, '1.5.16');
  write(dir, 'CHANGELOG.md', changelog({ top: '### Changed (1.5.15) first', bottom: '### Changed (1.5.16) second' }));
  commit(dir, 'take 1.5.16');
  assert.equal(run(APP_SCRIPT, dir, [mainAfterFirst], { FAKE_RELEASES: 'v1.5.14' }).code, 0);
});

test('plugin change without a version change fails', () => {
  const { dir, base } = repo();
  write(dir, 'providers/claude/plugin/README.md', 'New readme.\n');
  commit(dir, 'change');
  const r = run(APP_SCRIPT, dir, [base], { FAKE_RELEASES: '' });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /not higher than the base's \(1\.5\.14\)/);
});

test('a lower version fails even with no plugin change', () => {
  const { dir, base } = repo();
  setVersion(dir, '1.5.13');
  write(dir, 'CHANGELOG.md', changelog({ top: '1.5.13' }));
  commit(dir, 'lower');
  const r = run(APP_SCRIPT, dir, [base]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /goes down from 1\.5\.14 \(base\) to 1\.5\.13/);
});

test('versions compare as numbers: 1.5.9 to 1.5.10 is higher', () => {
  const { dir } = repo();
  setVersion(dir, '1.5.9');
  const base = commit(dir, 'main at 1.5.9');
  setVersion(dir, '1.5.10');
  write(dir, 'CHANGELOG.md', changelog({ top: '## 1.5.10' }));
  write(dir, 'providers/claude/plugin/README.md', 'New readme.\n');
  commit(dir, 'change');
  const r = run(APP_SCRIPT, dir, [base]);
  assert.equal(r.code, 0, r.out);
});

test('a new version that CHANGELOG.md does not name fails', () => {
  const { dir, base } = repo();
  setVersion(dir, '1.5.15');
  write(dir, 'CHANGELOG.md', changelog({ top: '### Changed (1.5.150) and v21.5.15' }));
  write(dir, 'providers/claude/plugin/README.md', 'New readme.\n');
  commit(dir, 'change');
  const r = run(APP_SCRIPT, dir, [base]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /adds no CHANGELOG\.md line that names 1\.5\.15/);
});

test('a version that is not X.Y.Z fails', () => {
  const { dir, base } = repo();
  setVersion(dir, '1.5.15-beta');
  commit(dir, 'prerelease');
  const r = run(APP_SCRIPT, dir, [base]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /must be X\.Y\.Z/);
});

test('an existing release fails a PR, but not a push to main', () => {
  const { dir, base } = repo();
  setVersion(dir, '1.5.15');
  write(dir, 'CHANGELOG.md', changelog({ top: '1.5.15' }));
  write(dir, 'providers/claude/plugin/README.md', 'New readme.\n');
  commit(dir, 'change');
  const pr = run(APP_SCRIPT, dir, [base], { FAKE_RELEASES: 'v1.5.14 v1.5.15' });
  assert.equal(pr.code, 1, pr.out);
  assert.match(pr.out, /a release for v1\.5\.15 already exists/);
  // On a push to main, release.yml may be cutting v1.5.15 right now; that is not an error.
  const push = run(APP_SCRIPT, dir, [base, '--push'], { FAKE_RELEASES: 'v1.5.14 v1.5.15' });
  assert.equal(push.code, 0, push.out);
});

test('a push to main with a plugin change and no version change fails', () => {
  const { dir, base } = repo();
  write(dir, 'providers/claude/plugin/README.md', 'New readme.\n');
  commit(dir, 'change on main');
  const r = run(APP_SCRIPT, dir, [base, '--push']);
  assert.equal(r.code, 1, r.out);
});

test('no plugin change and no version change passes', () => {
  const { dir, base } = repo();
  write(dir, 'docs.md', 'Docs only.\n');
  commit(dir, 'docs');
  const r = run(APP_SCRIPT, dir, [base]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /content unchanged since base/);
});

test('a base that is not a commit skips the check', () => {
  const { dir } = repo();
  const r = run(APP_SCRIPT, dir, ['0000000000000000000000000000000000000000', '--push']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /not a commit/);
});

// --- ClawHub bundle (SKILL.md version) ---

test('bundle change with a higher bundle version passes', () => {
  const { dir, base } = repo();
  setBundleVersion(dir, '1.4.16');
  commit(dir, 'bundle change');
  const r = run(CLAWHUB_SCRIPT, dir, [base]);
  assert.equal(r.code, 0, r.out);
});

test('bundle change at the base version fails, even when the registry is behind', () => {
  const { dir, base } = repo();
  write(dir, 'providers/clawhub/skills/shippo/SKILL.md', '---\nname: shippo\nversion: 1.4.15\n---\n\nNew body.\n');
  commit(dir, 'bundle change');
  const r = run(CLAWHUB_SCRIPT, dir, [base], { FAKE_CLAWHUB_LATEST: '1.4.14' });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /not higher than the base's \(1\.4\.15\)/);
});

test('a lower bundle version fails', () => {
  const { dir, base } = repo();
  setBundleVersion(dir, '1.4.9');
  commit(dir, 'lower');
  const r = run(CLAWHUB_SCRIPT, dir, [base]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /goes down from 1\.4\.15 \(base\) to 1\.4\.9/);
});

test('a bundle version the registry already serves fails a PR, but not a push to main', () => {
  const { dir, base } = repo();
  setBundleVersion(dir, '1.4.16');
  commit(dir, 'bundle change');
  const pr = run(CLAWHUB_SCRIPT, dir, [base], { FAKE_CLAWHUB_LATEST: '1.4.16' });
  assert.equal(pr.code, 1, pr.out);
  assert.match(pr.out, /equals the registry latest \(1\.4\.16\)/);
  const push = run(CLAWHUB_SCRIPT, dir, [base, '--push'], { FAKE_CLAWHUB_LATEST: '1.4.16' });
  assert.equal(push.code, 0, push.out);
});

test('no bundle change passes', () => {
  const { dir, base } = repo();
  write(dir, 'docs.md', 'Docs only.\n');
  commit(dir, 'docs');
  const r = run(CLAWHUB_SCRIPT, dir, [base]);
  assert.equal(r.code, 0, r.out);
});

