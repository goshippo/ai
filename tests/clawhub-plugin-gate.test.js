'use strict';

// Tests for scripts/clawhub-plugin-gate.js, which decides whether the Publish
// OpenClaw plugin workflow publishes @shippo/shippo. Every unclear case must
// fail closed: no publish without a registry answer, never a downgrade.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const gate = require('../scripts/clawhub-plugin-gate.js');

// The shape `clawhub@0.28.0 package inspect @shippo/shippo --json` returns.
const registry = (latest) => ({ package: { name: '@shippo/shippo', latestVersion: latest, tags: { latest } } });
const ok = (v, latest) => ({ pluginExists: true, pluginVersion: v, manifestVersion: v, rootVersion: v, inspect: registry(latest) });

test('publishes a version above the registry latest', () => {
  const r = gate.decide(ok('1.5.12', '1.5.9'));
  assert.equal(r.action, 'publish');
  assert.equal(r.version, '1.5.12');
});

test('compares numerically, not as text (1.5.10 is above 1.5.9)', () => {
  assert.equal(gate.decide(ok('1.5.10', '1.5.9')).action, 'publish');
  assert.equal(gate.decide(ok('1.10.0', '1.9.9')).action, 'publish');
});

test('skips a version the registry already serves as latest, and says it is already latest', () => {
  const r = gate.decide(ok('1.5.9', '1.5.9'));
  assert.equal(r.action, 'skip');
  assert.equal(r.alreadyLatest, true);
});

test('refuses a downgrade', () => {
  const r = gate.decide(ok('1.5.8', '1.5.9'));
  assert.equal(r.action, 'refuse');
  assert.match(r.reason, /downgrade/);
});

test('refuses when the registry did not answer', () => {
  const r = gate.decide({ ...ok('1.5.12', '1.5.9'), inspect: null });
  assert.equal(r.action, 'refuse');
  assert.match(r.reason, /did not answer/);
});

test('refuses a registry answer with no usable latest', () => {
  for (const inspect of [{}, { package: {} }, { package: { tags: { latest: 'soon' } } }, registry('')]) {
    assert.equal(gate.decide({ ...ok('1.5.12', '1.5.9'), inspect }).action, 'refuse', JSON.stringify(inspect));
  }
});

test('falls back to latestVersion when the tag is missing', () => {
  const inspect = { package: { latestVersion: '1.5.9' } };
  assert.equal(gate.decide({ ...ok('1.5.12', '1.5.9'), inspect }).action, 'publish');
});

test('the latest tag wins over latestVersion when they differ', () => {
  // The tag says 1.5.12 is live, so this is a skip, not a publish over 1.5.9.
  const inspect = { package: { latestVersion: '1.5.9', tags: { latest: '1.5.12' } } };
  assert.equal(gate.registryLatest(inspect), '1.5.12');
  assert.equal(gate.decide({ ...ok('1.5.12', '1.5.9'), inspect }).action, 'skip');
});

test('refuses when the manifest, the plugin package.json and the repo disagree', () => {
  assert.equal(gate.decide({ ...ok('1.5.12', '1.5.9'), manifestVersion: '1.5.11' }).action, 'refuse');
  assert.equal(gate.decide({ ...ok('1.5.12', '1.5.9'), rootVersion: '1.5.11' }).action, 'refuse');
});

test('refuses a version that is not x.y.z', () => {
  for (const v of ['1.5', '1.5.12-beta', '', null, 'v1.5.12', '01.5.12', '1.05.12', '1.5.012', '1.5.12 ', ' 1.5.12']) {
    assert.equal(gate.decide({ ...ok('1.5.12', '1.5.9'), pluginVersion: v, manifestVersion: v, rootVersion: v }).action, 'refuse', String(v));
  }
});

test('a registry latest with a leading zero or a space is not a usable version', () => {
  for (const latest of ['1.05.9', '1.5.9 ', '01.5.9']) {
    assert.equal(gate.decide(ok('1.5.12', latest)).action, 'refuse', JSON.stringify(latest));
  }
});

test('skips cleanly when the plugin folder does not exist yet', () => {
  const r = gate.decide({ pluginExists: false, pluginVersion: null, manifestVersion: null, rootVersion: '1.5.10', inspect: null });
  assert.equal(r.action, 'skip');
  assert.equal(r.version, null);
  assert.notEqual(r.alreadyLatest, true);
});

// Runs the CLI against a temp repo layout and returns its exit code and the
// exact text it wrote to $GITHUB_OUTPUT.
function runCli({ plugin, root = '1.5.12', latest = '1.5.9' }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-gate-'));
  const write = (f, o) => fs.writeFileSync(f, JSON.stringify(o));
  const pluginDir = path.join(dir, 'plugin');
  if (plugin) {
    fs.mkdirSync(pluginDir);
    write(path.join(pluginDir, 'package.json'), { name: '@shippo/shippo', version: plugin });
    write(path.join(pluginDir, 'openclaw.plugin.json'), { id: 'shippo', version: plugin });
  }
  write(path.join(dir, 'root.json'), { version: root });
  if (latest !== null) write(path.join(dir, 'inspect.json'), registry(latest));
  const out = path.join(dir, 'out.txt');
  const before = process.env.GITHUB_OUTPUT;
  const log = console.log;
  console.log = () => {};
  try {
    process.env.GITHUB_OUTPUT = out;
    const args = ['--plugin', pluginDir, '--root-package', path.join(dir, 'root.json'), '--inspect', path.join(dir, 'inspect.json')];
    const code = gate.main(args);
    return { code, output: fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '' };
  } finally {
    console.log = log;
    if (before === undefined) delete process.env.GITHUB_OUTPUT;
    else process.env.GITHUB_OUTPUT = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('the CLI writes publish=true and the version for a version above the latest', () => {
  const r = runCli({ plugin: '1.5.12' });
  assert.equal(r.code, 0);
  assert.equal(r.output, 'publish=true\nalready_latest=false\nversion=1.5.12\n');
});

test('the CLI skips with exit 0 and writes no version when there is no plugin folder', () => {
  const r = runCli({ plugin: null, latest: null });
  assert.equal(r.code, 0);
  assert.equal(r.output, 'publish=false\nalready_latest=false\nversion=\n');
});

test('a plugin folder without openclaw.plugin.json counts as no plugin: skip, exit 0', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-gate-'));
  const out = path.join(dir, 'out.txt');
  const before = process.env.GITHUB_OUTPUT;
  const log = console.log;
  console.log = () => {};
  try {
    fs.mkdirSync(path.join(dir, 'plugin'));
    fs.writeFileSync(path.join(dir, 'plugin', 'package.json'), JSON.stringify({ version: '1.5.12' }));
    fs.writeFileSync(path.join(dir, 'root.json'), JSON.stringify({ version: '1.5.12' }));
    process.env.GITHUB_OUTPUT = out;
    assert.equal(gate.main(['--plugin', path.join(dir, 'plugin'), '--root-package', path.join(dir, 'root.json')]), 0);
    assert.equal(fs.readFileSync(out, 'utf8'), 'publish=false\nalready_latest=false\nversion=\n');
  } finally {
    console.log = log;
    if (before === undefined) delete process.env.GITHUB_OUTPUT;
    else process.env.GITHUB_OUTPUT = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the CLI skips with exit 0 and marks already_latest when the registry has the version', () => {
  const r = runCli({ plugin: '1.5.9', root: '1.5.9', latest: '1.5.9' });
  assert.equal(r.code, 0);
  assert.equal(r.output, 'publish=false\nalready_latest=true\nversion=1.5.9\n');
});

test('the CLI exits 1 and writes publish=false when the registry did not answer', () => {
  const r = runCli({ plugin: '1.5.12', latest: null });
  assert.equal(r.code, 1);
  assert.equal(r.output, 'publish=false\nalready_latest=false\nversion=1.5.12\n');
});

test('--latest-of prints the latest version of a saved registry answer, or an empty line', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-gate-'));
  const write = process.stdout.write;
  let printed = '';
  process.stdout.write = (chunk) => {
    printed += chunk;
    return true;
  };
  try {
    fs.writeFileSync(path.join(dir, 'a.json'), JSON.stringify(registry('1.5.9')));
    assert.equal(gate.main(['--latest-of', path.join(dir, 'a.json')]), 0);
    assert.equal(gate.main(['--latest-of', path.join(dir, 'missing.json')]), 0);
  } finally {
    process.stdout.write = write;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(printed, '1.5.9\n\n');
});
