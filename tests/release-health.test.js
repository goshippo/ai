'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { evaluate, registryLatest, frontmatterVersion } = require('../scripts/release-health.js');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'release-health.js');
const META = 'io.modelcontextprotocol.registry/official';
const NAME = 'com.shippo/shippo-mcp';

const asset = (name, digest = `sha256:${name}`) => ({ name, size: 1, digest });
const DXT = asset('shippo.dxt', 'sha256:43a0c3f5');

function inSync() {
  return {
    repo: { version: '1.5.8', bridgeVersion: '3.0.4', clawhubVersion: '1.4.7', serverName: NAME, serverVersion: '1.0.1' },
    data: {
      latestRelease: { tagName: 'v1.5.8', isDraft: false, assets: [asset('shippo-plugin.zip'), asset('shippo-knowledge-pack.md'), DXT] },
      releases: ['v1.5.8', 'v1.5.7', 'shippo-mcp-v3.0.4', 'shippo-mcp-v3.0.3'].map((tagName) => ({ tagName, isDraft: false, isPrerelease: false })),
      bridgeRelease: { tagName: 'shippo-mcp-v3.0.4', isDraft: false, assets: [DXT] },
      npmVersion: '3.0.4\n',
      clawhub: { skill: { slug: 'shippo', tags: { latest: '1.4.7' } }, latestVersion: { version: '1.4.7' } },
      registry: { servers: [{ server: { name: NAME, version: '1.0.1' }, _meta: { [META]: { isLatest: true } } }] },
    },
  };
}

const levels = (findings, level) => findings.filter((f) => f.level === level).map((f) => f.message);

test('every channel matching main gives no errors and no warnings', () => {
  const f = evaluate(inSync());
  assert.deepEqual(levels(f, 'error'), []);
  assert.deepEqual(levels(f, 'warning'), []);
});

test('an MCP Registry listing behind server.json is a warning, not a failure', () => {
  const s = inSync();
  s.data.registry.servers[0].server.version = '1.0.0';
  const f = evaluate(s);
  assert.deepEqual(levels(f, 'error'), []);
  assert.equal(levels(f, 'warning').length, 1);
  assert.match(levels(f, 'warning')[0], /lists com\.shippo\/shippo-mcp 1\.0\.0, but server\.json on main is 1\.0\.1/);
});

test('an unreadable registry answer, or no listing at all, is a warning', () => {
  const s = inSync();
  s.data.registry = undefined;
  assert.deepEqual(levels(evaluate(s), 'error'), []);
  assert.match(levels(evaluate(s), 'warning')[0], /Could not read the MCP Registry/);
  s.data.registry = { servers: [] };
  assert.match(levels(evaluate(s), 'warning')[0], /does not list/);
});

test('releases/latest that is not v<package.json> fails', () => {
  const s = inSync();
  s.data.latestRelease.tagName = 'shippo-mcp-v3.0.4'; // the 2026-07-17 takeover
  assert.match(levels(evaluate(s), 'error')[0], /releases\/latest is shippo-mcp-v3\.0\.4, but package\.json on main is 1\.5\.8/);
});

test('a latest release missing shippo.dxt fails', () => {
  const s = inSync();
  s.data.latestRelease.assets = s.data.latestRelease.assets.filter((a) => a.name !== 'shippo.dxt');
  assert.match(levels(evaluate(s), 'error').join('\n'), /v1\.5\.8 has no shippo\.dxt/);
});

test('a latest release whose shippo.dxt is not the newest bridge build fails', () => {
  const s = inSync();
  s.data.latestRelease.assets[2] = asset('shippo.dxt', 'sha256:168ae037');
  assert.match(levels(evaluate(s), 'error')[0], /is not shippo-mcp-v3\.0\.4's/);
});

test('npm behind tools/modelcontextprotocol fails', () => {
  const s = inSync();
  s.repo.bridgeVersion = '3.0.5';
  assert.match(levels(evaluate(s), 'error')[0], /npm serves @shippo\/shippo-mcp 3\.0\.4, but tools\/modelcontextprotocol on main is 3\.0\.5/);
});

test('ClawHub behind the bundle fails, and so does an answer with no latest', () => {
  const s = inSync();
  s.repo.clawhubVersion = '1.4.8';
  assert.match(levels(evaluate(s), 'error')[0], /ClawHub serves shippo\/shippo 1\.4\.7, but the bundle on main is 1\.4\.8/);
  s.data.clawhub = { skill: null };
  assert.match(levels(evaluate(s), 'error')[0], /no latest version/);
});

test('registryLatest prefers the entry the registry marks latest', () => {
  const reg = { servers: [
    { server: { name: NAME, version: '1.0.2' }, _meta: { [META]: { isLatest: false } } },
    { server: { name: NAME, version: '1.0.1' }, _meta: { [META]: { isLatest: true } } },
    { server: { name: 'com.other/server', version: '9.0.0' }, _meta: { [META]: { isLatest: true } } },
  ] };
  assert.equal(registryLatest(reg, NAME), '1.0.1');
  reg.servers[1]._meta[META].isLatest = false;
  assert.equal(registryLatest(reg, NAME), '1.0.2');
});

test('frontmatterVersion reads the ClawHub bundle version', () => {
  assert.equal(frontmatterVersion('---\nname: shippo\nversion: 1.4.7\n---\n# Shippo\n'), '1.4.7');
  assert.equal(frontmatterVersion('no frontmatter'), null);
});

function writeTree(root, tree) {
  for (const [rel, value] of Object.entries(tree)) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, typeof value === 'string' ? value : JSON.stringify(value));
  }
}

test('CLI: exits 0 with only a registry warning, and 1 once another channel drifts', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'release-health-'));
  const root = path.join(tmp, 'repo');
  const dir = path.join(tmp, 'data');
  const s = inSync();
  writeTree(root, {
    'package.json': { version: '1.5.8' },
    'tools/modelcontextprotocol/package.json': { version: '3.0.4' },
    'providers/clawhub/skills/shippo/SKILL.md': '---\nname: shippo\nversion: 1.4.7\n---\n',
    'server.json': { name: NAME, version: '1.0.1' },
  });
  s.data.registry.servers[0].server.version = '1.0.0';
  writeTree(dir, {
    'latest-release.json': s.data.latestRelease,
    'releases.json': s.data.releases,
    'bridge-release.json': s.data.bridgeRelease,
    'npm-version.txt': s.data.npmVersion,
    'clawhub.json': s.data.clawhub,
    'registry.json': s.data.registry,
  });
  const run = () => spawnSync(process.execPath, [SCRIPT, '--dir', dir, '--root', root], { encoding: 'utf8' });

  const warnOnly = run();
  assert.equal(warnOnly.status, 0, warnOnly.stdout + warnOnly.stderr);
  assert.match(warnOnly.stdout, /::warning::The MCP Registry lists com\.shippo\/shippo-mcp 1\.0\.0/);
  assert.doesNotMatch(warnOnly.stdout, /::error::/);

  fs.writeFileSync(path.join(dir, 'npm-version.txt'), '3.0.3\n');
  const drift = run();
  assert.equal(drift.status, 1);
  assert.match(drift.stdout, /::error::npm serves @shippo\/shippo-mcp 3\.0\.3/);
});

test('CLI: a channel file the collect step did not write counts as a mismatch', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'release-health-'));
  const root = path.join(tmp, 'repo');
  writeTree(root, {
    'package.json': { version: '1.5.8' },
    'tools/modelcontextprotocol/package.json': { version: '3.0.4' },
    'providers/clawhub/skills/shippo/SKILL.md': '---\nversion: 1.4.7\n---\n',
    'server.json': { name: NAME, version: '1.0.1' },
  });
  const empty = path.join(tmp, 'empty');
  fs.mkdirSync(empty);
  const r = spawnSync(process.execPath, [SCRIPT, '--dir', empty, '--root', root], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /Could not read the repo's latest GitHub release/);
});
