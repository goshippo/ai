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

test('skips a version the registry already serves as latest', () => {
  const r = gate.decide(ok('1.5.9', '1.5.9'));
  assert.equal(r.action, 'skip');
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

test('refuses when the manifest, the plugin package.json and the repo disagree', () => {
  assert.equal(gate.decide({ ...ok('1.5.12', '1.5.9'), manifestVersion: '1.5.11' }).action, 'refuse');
  assert.equal(gate.decide({ ...ok('1.5.12', '1.5.9'), rootVersion: '1.5.11' }).action, 'refuse');
});

test('refuses a version that is not x.y.z', () => {
  for (const v of ['1.5', '1.5.12-beta', '', null, 'v1.5.12']) {
    assert.equal(gate.decide({ ...ok('1.5.12', '1.5.9'), pluginVersion: v, manifestVersion: v, rootVersion: v }).action, 'refuse', String(v));
  }
});

test('skips cleanly when the plugin folder does not exist yet', () => {
  const r = gate.decide({ pluginExists: false, pluginVersion: null, manifestVersion: null, rootVersion: '1.5.10', inspect: null });
  assert.equal(r.action, 'skip');
});

test('the CLI reads the files, writes the outputs and exits 1 on a refusal', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-gate-'));
  const plugin = path.join(dir, 'plugin');
  fs.mkdirSync(plugin);
  const write = (f, o) => fs.writeFileSync(f, JSON.stringify(o));
  write(path.join(plugin, 'package.json'), { name: '@shippo/shippo', version: '1.5.12' });
  write(path.join(plugin, 'openclaw.plugin.json'), { id: 'shippo', version: '1.5.12' });
  write(path.join(dir, 'root.json'), { version: '1.5.12' });
  write(path.join(dir, 'inspect.json'), registry('1.5.9'));
  const out = path.join(dir, 'out.txt');
  const before = process.env.GITHUB_OUTPUT;
  const log = console.log;
  console.log = () => {};
  try {
    process.env.GITHUB_OUTPUT = out;
    const args = ['--plugin', plugin, '--root-package', path.join(dir, 'root.json'), '--inspect', path.join(dir, 'inspect.json')];
    assert.equal(gate.main(args), 0);
    assert.match(fs.readFileSync(out, 'utf8'), /publish=true\nversion=1\.5\.12\n/);
    fs.writeFileSync(out, '');
    assert.equal(gate.main([...args.slice(0, 4), '--inspect', path.join(dir, 'missing.json')]), 1);
    assert.match(fs.readFileSync(out, 'utf8'), /publish=false/);
  } finally {
    console.log = log;
    if (before === undefined) delete process.env.GITHUB_OUTPUT;
    else process.env.GITHUB_OUTPUT = before;
  }
});
