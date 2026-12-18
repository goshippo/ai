'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { checkBridgeTag } = require('../scripts/check-bridge-tag.js');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'check-bridge-tag.js');
const BRIDGE = path.join(__dirname, '..', 'tools', 'modelcontextprotocol');

function bridgeDir(packageVersion, manifestVersion) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-tag-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@shippo/shippo-mcp', version: packageVersion }));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ name: '@shippo/shippo-mcp', version: manifestVersion }));
  return dir;
}

test('a tag matching package.json and manifest.json passes', () => {
  assert.deepEqual(checkBridgeTag({ tag: 'shippo-mcp-v3.0.4', packageVersion: '3.0.4', manifestVersion: '3.0.4' }), []);
});

test('a tag ahead of package.json fails', () => {
  const p = checkBridgeTag({ tag: 'shippo-mcp-v3.0.5', packageVersion: '3.0.4', manifestVersion: '3.0.5' });
  assert.equal(p.length, 1);
  assert.match(p[0], /package\.json is 3\.0\.4/);
});

test('a .dxt manifest left behind fails', () => {
  const p = checkBridgeTag({ tag: 'shippo-mcp-v3.0.5', packageVersion: '3.0.5', manifestVersion: '3.0.4' });
  assert.equal(p.length, 1);
  assert.match(p[0], /manifest\.json \(the \.dxt manifest\) is 3\.0\.4/);
});

test('a tag that is not shippo-mcp-v<plain version> fails', () => {
  assert.match(checkBridgeTag({ tag: 'v3.0.5', packageVersion: '3.0.5', manifestVersion: '3.0.5' })[0], /not a shippo-mcp-v<version> tag/);
  assert.match(checkBridgeTag({ tag: 'shippo-mcp-v3.0.5-rc.1', packageVersion: '3.0.5-rc.1', manifestVersion: '3.0.5-rc.1' })[0], /plain dotted version/);
});

test('the bridge on this branch: package.json and manifest.json name the same version', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(BRIDGE, 'package.json'), 'utf8')).version;
  const manifest = JSON.parse(fs.readFileSync(path.join(BRIDGE, 'manifest.json'), 'utf8')).version;
  assert.deepEqual(checkBridgeTag({ tag: `shippo-mcp-v${pkg}`, packageVersion: pkg, manifestVersion: manifest }), []);
});

test('CLI exits 0 when everything agrees and 1 with an annotation when it does not', () => {
  const ok = spawnSync(process.execPath, [SCRIPT, 'shippo-mcp-v3.0.5', '--dir', bridgeDir('3.0.5', '3.0.5')], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  const bad = spawnSync(process.execPath, [SCRIPT, 'shippo-mcp-v3.0.5', '--dir', bridgeDir('3.0.4', '3.0.4')], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.equal((bad.stderr.match(/::error::/g) || []).length, 2);
});
