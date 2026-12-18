'use strict';

// Proves scripts/check-built-app-plugin.sh fails on a broken plugin ZIP, and
// passes on the real one. The good ZIP is built by the real
// scripts/build-app-plugin.js from a temp copy of the repo layout (this repo's
// dist/ is never touched). Each broken case extracts it, breaks one thing,
// zips it again with the system `zip`, and runs the check on that file. The
// check runs the real claude CLI on the extracted copy with a throwaway HOME and
// CLAUDE_CONFIG_DIR. Needs `claude`, `zip` and `unzip` on PATH: skipped without
// them locally, a failure in CI (Validate installs the pinned claude first).
// Run: node --test tests/check-built-app-plugin.test.js (run by Validate).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CHECK = path.join(ROOT, 'scripts', 'check-built-app-plugin.sh');
const BUILD = path.join(ROOT, 'scripts', 'build-app-plugin.js');
const PLUGIN = path.join(ROOT, 'providers', 'claude', 'plugin');
const CLAUDE = process.env.CLAUDE_BIN || 'claude';

const runs = (cmd, args) => spawnSync(cmd, args, { stdio: 'ignore' }).status === 0;
const missing = [
  [CLAUDE, ['--version']],
  ['zip', ['-v']],
  ['unzip', ['-v']],
].filter(([cmd, args]) => !runs(cmd, args)).map(([cmd]) => cmd);
const skip = missing.length > 0 ? `not on PATH: ${missing.join(', ')}` : false;

const temps = [];
test.after(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});
function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

let goodZip;
function buildGoodZip() {
  if (goodZip) return goodZip;
  const tmp = tempDir('built-app-plugin-src-');
  fs.mkdirSync(path.join(tmp, 'scripts'));
  fs.copyFileSync(BUILD, path.join(tmp, 'scripts', 'build-app-plugin.js'));
  fs.cpSync(PLUGIN, path.join(tmp, 'providers', 'claude', 'plugin'), { recursive: true });
  const r = spawnSync(process.execPath, [path.join(tmp, 'scripts', 'build-app-plugin.js')], { cwd: tmp, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  goodZip = path.join(tmp, 'dist', 'app-plugin', 'shippo-plugin.zip');
  return goodZip;
}

/**
 * Extracts the good ZIP, runs `breakIt(pluginDir)` on the extracted shippo/
 * folder, and zips it again: with shippo/ at the root, or with its contents at
 * the root when `flatten` is set.
 */
function brokenZip(breakIt, { flatten = false } = {}) {
  const dir = tempDir('built-app-plugin-broken-');
  const x = path.join(dir, 'x');
  assert.equal(spawnSync('unzip', ['-q', buildGoodZip(), '-d', x]).status, 0, 'unzip failed');
  breakIt(path.join(x, 'shippo'));
  const out = path.join(dir, 'broken.zip');
  const [cwd, what] = flatten ? [path.join(x, 'shippo'), '.'] : [x, 'shippo'];
  const r = spawnSync('zip', ['-qrX', out, what], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return out;
}

function check(zip) {
  const r = spawnSync('bash', [CHECK, zip], { encoding: 'utf8', env: { ...process.env, CLAUDE_BIN: CLAUDE } });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}

function assertFails(zip, expected) {
  const { status, out } = check(zip);
  assert.notEqual(status, 0, `the check passed a broken ZIP:\n${out}`);
  assert.match(out, expected, out);
}

const manifest = (dir) => path.join(dir, '.claude-plugin', 'plugin.json');
const editManifest = (dir, edit) => {
  const m = JSON.parse(fs.readFileSync(manifest(dir), 'utf8'));
  edit(m);
  fs.writeFileSync(manifest(dir), JSON.stringify(m, null, 2) + '\n');
};

test('the tools the check needs are installed (required in CI)', (t) => {
  if (skip && !process.env.CI) {
    t.skip(skip);
    return;
  }
  assert.equal(missing.length, 0, `not on PATH: ${missing.join(', ')}`);
});

test('the ZIP built from this checkout passes', { skip }, () => {
  const { status, out } = check(buildGoodZip());
  assert.equal(status, 0, out);
  assert.match(out, /OK: the built ZIP \(\d+ files\) validates with --strict, installs, and matches providers\/claude\/plugin\./);
});

test('an unknown plugin.json field fails claude plugin validate --strict', { skip }, () => {
  assertFails(brokenZip((dir) => editManifest(dir, (m) => { m.unknownField = true; })), /validate --strict rejected the plugin extracted/);
});

test('a plugin.json that is not valid JSON fails claude plugin validate', { skip }, () => {
  assertFails(brokenZip((dir) => fs.writeFileSync(manifest(dir), '{ "name": "shippo", ')), /validate --strict rejected the plugin extracted/);
});

test('an .mcp.json that is not valid JSON fails claude plugin validate', { skip }, () => {
  assertFails(brokenZip((dir) => fs.writeFileSync(path.join(dir, '.mcp.json'), '{ not json')), /validate --strict rejected the plugin extracted/);
});

test('a missing icon fails on the plugin directory warning', { skip }, () => {
  assertFails(brokenZip((dir) => fs.rmSync(path.join(dir, '.claude-plugin', 'icon.png'))), /plugin directory warnings/);
});

test('a missing SKILL.md, which the loader accepts, fails the source comparison', { skip }, () => {
  assertFails(brokenZip((dir) => fs.rmSync(path.join(dir, 'skills', 'tracking', 'SKILL.md'))), /does not match providers\/claude\/plugin/);
});

test('a missing plugin.json, which the loader accepts, fails the source comparison', { skip }, () => {
  assertFails(brokenZip((dir) => fs.rmSync(manifest(dir))), /does not match providers\/claude\/plugin/);
});

test('a file the source does not have fails the source comparison', { skip }, () => {
  assertFails(brokenZip((dir) => fs.writeFileSync(path.join(dir, 'skills', 'tracking', 'NOTES.md'), 'extra\n')), /does not match providers\/claude\/plugin/);
});

test('files at the ZIP root, with no shippo/ folder, fail', { skip }, () => {
  assertFails(brokenZip(() => {}, { flatten: true }), /expected one folder, shippo\/, at the ZIP root/);
});

test('a truncated ZIP fails to extract', { skip }, () => {
  const out = path.join(tempDir('built-app-plugin-cut-'), 'cut.zip');
  const bytes = fs.readFileSync(buildGoodZip());
  fs.writeFileSync(out, bytes.subarray(0, Math.floor(bytes.length / 2)));
  assertFails(out, /could not extract/);
});
