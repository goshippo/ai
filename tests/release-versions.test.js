'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { compareVersions, isAtLeast, newestTag, parseVersion } = require('../scripts/release-versions.js');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'release-versions.js');

function cli(args, input = '') {
  return spawnSync(process.execPath, [SCRIPT, ...args], { input, encoding: 'utf8' });
}

// The repo's releases on 2026-12-13, newest first, as `gh release list` orders them.
const RELEASES_2026_12_13 = [
  'v1.5.8', 'v1.5.7', 'v1.5.6', 'v1.5.5', 'shippo-mcp-v3.0.4', 'v1.5.4',
  'shippo-mcp-v3.0.3', 'v1.5.3', 'v1.5.2', 'v1.5.1', 'v1.5.0', 'v1.4.0',
].map((tagName) => ({ tagName, isDraft: false, isPrerelease: false }));

test('versions compare numerically, not as strings', () => {
  assert.equal(compareVersions('3.0.10', '3.0.9'), 1);
  assert.equal(compareVersions('1.5.9', '1.5.10'), -1);
  assert.equal(compareVersions('2.0.0', '1.99.99'), 1);
  assert.equal(compareVersions('1.5.8', '1.5.8'), 0);
  assert.equal(compareVersions('1.5', '1.5.0'), 0);
});

test('anything but a plain dotted version is rejected', () => {
  assert.equal(parseVersion('v1.5.8'), null);
  assert.equal(parseVersion('1.5.8-beta.1'), null);
  assert.equal(parseVersion(''), null);
  assert.throws(() => compareVersions('1.5.8', 'latest'), /not a version/);
});

test('isAtLeast: the npm versions that can and cannot run npm stage publish', () => {
  assert.equal(isAtLeast('10.9.2', '11.15.0'), false);
  assert.equal(isAtLeast('11.5.1', '11.15.0'), false);
  assert.equal(isAtLeast('11.15.0', '11.15.0'), true);
  assert.equal(isAtLeast('11.16.0', '11.15.0'), true);
  assert.equal(isAtLeast('12.2.0', '11.15.0'), true);
});

test('newestTag picks the highest bridge version, not the first listed or the newest by date', () => {
  const releases = [
    { tagName: 'shippo-mcp-v2.0.20' }, // a maintenance release: newest by date, older by version
    { tagName: 'shippo-mcp-v3.0.9' },
    { tagName: 'shippo-mcp-v3.0.10' },
    { tagName: 'v1.5.8' },
  ];
  assert.equal(newestTag(releases, 'shippo-mcp-v'), 'shippo-mcp-v3.0.10');
});

test('newestTag skips drafts, prereleases and tags that are not prefix plus version', () => {
  const releases = [
    { tagName: 'shippo-mcp-v3.0.6', isDraft: true },
    { tagName: 'shippo-mcp-v3.0.5', isPrerelease: true },
    { tagName: 'shippo-mcp-v3.0.5-rc.1' },
    { tagName: 'shippo-mcp-vnext' },
    { tagName: 'shippo-mcp-v3.0.4' },
  ];
  assert.equal(newestTag(releases, 'shippo-mcp-v'), 'shippo-mcp-v3.0.4');
});

test('the "v" prefix selects plugin releases only, never bridge releases', () => {
  assert.equal(newestTag(RELEASES_2026_12_13, 'v'), 'v1.5.8');
  assert.equal(newestTag(RELEASES_2026_12_13, 'shippo-mcp-v'), 'shippo-mcp-v3.0.4');
});

test('newestTag returns null when nothing qualifies', () => {
  assert.equal(newestTag([{ tagName: 'v1.5.8' }], 'shippo-mcp-v'), null);
  assert.equal(newestTag([], 'v'), null);
  assert.equal(newestTag(null, 'v'), null);
});

test('CLI newest-tag prints the tag, and fails when there is none', () => {
  const ok = cli(['newest-tag', '--prefix', 'shippo-mcp-v'], JSON.stringify(RELEASES_2026_12_13));
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout, 'shippo-mcp-v3.0.4\n');

  const none = cli(['newest-tag', '--prefix', 'shippo-mcp-v'], JSON.stringify([{ tagName: 'v1.5.8' }]));
  assert.equal(none.status, 1);
  assert.match(none.stderr, /no published shippo-mcp-v<version> release found/);
  assert.equal(none.stdout, '');
});

test('CLI newest-tag fails on input that is not JSON', () => {
  const r = cli(['newest-tag', '--prefix', 'v'], 'release not found');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /::error::/);
});

test('CLI at-least exits 0 at or above the minimum and 1 below it', () => {
  assert.equal(cli(['at-least', '11.16.0', '11.15.0']).status, 0);
  assert.equal(cli(['at-least', '11.15.0', '11.15.0']).status, 0);
  assert.equal(cli(['at-least', '10.9.2', '11.15.0']).status, 1);
  assert.equal(cli(['at-least', 'not-a-version', '11.15.0']).status, 1);
});
