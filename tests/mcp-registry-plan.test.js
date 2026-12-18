'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  planRegistryPublish,
  isPublishedAsLatest,
  compareVersions,
  sameContent,
  writeOutputs,
} = require('../scripts/mcp-registry-plan.js');

const NAME = 'com.example/example-mcp';
const PKG = '@example/example-mcp';
const META = 'io.modelcontextprotocol.registry/official';

function server(overrides = {}) {
  return {
    $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
    name: NAME,
    title: 'Example',
    description: 'Example listing',
    version: '1.0.2',
    remotes: [{ type: 'streamable-http', url: 'https://mcp.example.com' }],
    packages: [{ registryType: 'npm', identifier: PKG, version: '3.0.5', runtimeHint: 'npx', transport: { type: 'stdio' } }],
    ...overrides,
  };
}

function entry(srv, { isLatest = true, status = 'active' } = {}) {
  return { server: srv, _meta: { [META]: { status, isLatest, publishedAt: '2026-12-18T21:15:32Z' } } };
}

function packument({ latest = '3.0.5', versions = ['3.0.4', '3.0.5'], mcpName = NAME, deprecated = {} } = {}) {
  const v = {};
  for (const ver of versions) {
    v[ver] = { name: PKG, version: ver, mcpName, ...(deprecated[ver] ? { deprecated: deprecated[ver] } : {}) };
  }
  return { name: PKG, 'dist-tags': { latest }, versions: v };
}

function published101() {
  const s = server({ version: '1.0.1' });
  s.packages = [{ ...s.packages[0], version: '3.0.4' }];
  return s;
}

function plan({ srv = server(), registry = [entry(published101())], npm = { [PKG]: packument() } } = {}) {
  return planRegistryPublish({ server: srv, registryVersions: registry, npmPackuments: npm });
}

test('a new listing version whose bridge version is npm latest is published', () => {
  const p = plan();
  assert.equal(p.action, 'publish');
  assert.equal(p.version, '1.0.2');
});

test('a server the registry does not list yet is published', () => {
  assert.equal(plan({ registry: [] }).action, 'publish');
});

test('a version already on the registry with the same content is skipped', () => {
  const s = published101();
  const p = plan({ srv: s, npm: { [PKG]: packument({ latest: '3.0.4', versions: ['3.0.4'] }) } });
  assert.equal(p.action, 'skip');
});

test('key order in the registry response is not a content change', () => {
  const s = published101();
  const reordered = {};
  for (const k of Object.keys(s).reverse()) reordered[k] = s[k];
  reordered.remotes = [{ url: 'https://mcp.example.com', type: 'streamable-http' }];
  const [pkg] = s.packages;
  reordered.packages = [{ transport: pkg.transport, version: pkg.version, runtimeHint: pkg.runtimeHint, identifier: pkg.identifier, registryType: pkg.registryType }];
  assert.notEqual(JSON.stringify(reordered), JSON.stringify(s));
  const p = planRegistryPublish({ server: s, registryVersions: [entry(reordered)], npmPackuments: {} });
  assert.equal(p.action, 'skip');
});

test('a version already on the registry with different content is an error that says to bump', () => {
  const s = published101();
  s.packages = [{ ...s.packages[0], version: '3.0.5' }];
  const p = plan({ srv: s });
  assert.equal(p.action, 'error');
  assert.match(p.reason, /already on the registry with different content/);
  assert.match(p.reason, /Bump "version"/);
});

test('a listing version older than one the registry has is an error', () => {
  const p = plan({ srv: server({ version: '1.0.0' }) });
  assert.equal(p.action, 'error');
  assert.match(p.reason, /1\.0\.1, newer than/);
});

test('a bridge version npm does not have yet waits', () => {
  const p = plan({ npm: { [PKG]: packument({ latest: '3.0.4', versions: ['3.0.4'] }) } });
  assert.equal(p.action, 'wait');
  assert.match(p.reason, /npm does not have @example\/example-mcp@3\.0\.5/);
});

test('a bridge package npm has never seen waits', () => {
  assert.equal(plan({ npm: {} }).action, 'wait');
});

test('a bridge version on npm but not yet latest (staged) waits', () => {
  const p = plan({ npm: { [PKG]: packument({ latest: '3.0.4' }) } });
  assert.equal(p.action, 'wait');
  assert.match(p.reason, /npm latest is still 3\.0\.4/);
});

test('npm latest past the listed bridge version is an error', () => {
  const p = plan({ npm: { [PKG]: packument({ latest: '3.0.6', versions: ['3.0.5', '3.0.6'] }) } });
  assert.equal(p.action, 'error');
  assert.match(p.reason, /npm latest .* is 3\.0\.6, past the 3\.0\.5/);
});

test('a deprecated bridge version is an error', () => {
  const p = plan({ npm: { [PKG]: packument({ deprecated: { '3.0.5': 'do not use' } }) } });
  assert.equal(p.action, 'error');
  assert.match(p.reason, /deprecated/);
});

test('a bridge whose mcpName names another server is an error', () => {
  const p = plan({ npm: { [PKG]: packument({ mcpName: 'io.github.someone/other' }) } });
  assert.equal(p.action, 'error');
  assert.match(p.reason, /mcpName/);
});

test('a bridge with no mcpName is an error', () => {
  const doc = packument();
  delete doc.versions['3.0.5'].mcpName;
  const p = plan({ npm: { [PKG]: doc } });
  assert.equal(p.action, 'error');
  assert.match(p.reason, /mcpName/);
});

test('a remote-only listing is published without any npm check', () => {
  const s = server();
  delete s.packages;
  assert.equal(plan({ srv: s, npm: {} }).action, 'publish');
});

test('a listing version that is not semantic is an error', () => {
  assert.equal(plan({ srv: server({ version: 'latest' }) }).action, 'error');
});

test('text from npm cannot add a GitHub output line', () => {
  const p = plan({ npm: { [PKG]: packument({ mcpName: 'x\naction=publish\r\nversion=9.9.9' }) } });
  assert.equal(p.action, 'error');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-registry-plan-'));
  const file = path.join(dir, 'output');
  try {
    writeOutputs(p, file);
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    assert.deepEqual(lines.map(l => l.split('=')[0]), ['action', 'version', 'reason']);
    assert.equal(lines[0], 'action=error');
    assert.equal(lines[1], 'version=1.0.2');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('compareVersions orders releases, prereleases and multi-digit parts', () => {
  assert.ok(compareVersions('1.0.10', '1.0.9') > 0);
  assert.ok(compareVersions('2.0.0', '10.0.0') < 0);
  assert.ok(compareVersions('3.0.5-rc.1', '3.0.5') < 0);
  assert.ok(compareVersions('3.0.5', '3.0.5-rc.1') > 0);
  assert.ok(compareVersions('3.0.5-rc.1', '3.0.5-rc.2') < 0);
  assert.equal(compareVersions('1.0.1', '1.0.1'), 0);
  assert.throws(() => compareVersions('1.0', '1.0.0'));
});

test('sameContent ignores key order but not values', () => {
  assert.ok(sameContent({ a: 1, b: [{ x: 1, y: 2 }] }, { b: [{ y: 2, x: 1 }], a: 1 }));
  assert.ok(!sameContent({ a: [1, 2] }, { a: [2, 1] }));
});

test('isPublishedAsLatest needs the same content, active, and marked latest', () => {
  const s = server();
  assert.ok(isPublishedAsLatest({ server: s, registryVersions: [entry(s)] }));
  assert.ok(!isPublishedAsLatest({ server: s, registryVersions: [entry(s, { isLatest: false })] }));
  assert.ok(!isPublishedAsLatest({ server: s, registryVersions: [entry(s, { status: 'deprecated' })] }));
  assert.ok(!isPublishedAsLatest({ server: s, registryVersions: [entry({ ...s, title: 'Other' })] }));
  assert.ok(!isPublishedAsLatest({ server: s, registryVersions: [] }));
});
