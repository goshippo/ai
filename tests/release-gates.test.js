'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const {
  releaseDecision, releaseState, changelogSection, clawhubDecision,
} = require('../scripts/release-gates.js');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'release-gates.js');

function cli(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
}

/** Writes each value as a JSON (or raw string) file in a fresh temp dir; returns the paths. */
function files(entries) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-gates-'));
  const out = {};
  for (const [name, value] of Object.entries(entries)) {
    out[name] = path.join(dir, name);
    fs.writeFileSync(out[name], typeof value === 'string' ? value : JSON.stringify(value));
  }
  return out;
}

const asset = (name) => ({ name, size: 1, digest: `sha256:${name}` });
const ALL_ASSETS = ['shippo-plugin.zip', 'shippo-knowledge-pack.md', 'shippo.dxt'].map(asset);
const published = (assets = ALL_ASSETS) => ({ isDraft: false, assets });
const list = (...tags) => tags.map((tagName) => ({ tagName, isDraft: false, isPrerelease: false }));
const RELEASES = list('v1.5.8', 'v1.5.7', 'shippo-mcp-v3.0.4', 'v1.5.6');

// The shape `clawhub inspect shippo --json` prints (clawhub 0.19.0).
function inspect(latest) {
  return {
    skill: { slug: 'shippo', displayName: 'Shippo', tags: latest ? { latest } : {} },
    latestVersion: latest ? { version: latest } : null,
    owner: { handle: 'shippo' },
    moderation: null,
    version: null,
    versions: null,
    file: null,
  };
}

// release.yml gate: completeness

test('a version with no release yet is released', () => {
  const d = releaseDecision({ version: '1.5.9', release: null, releases: RELEASES });
  assert.equal(d.error, undefined);
  assert.equal(d.tag, 'v1.5.9');
  assert.equal(d.release, true);
});

test('a published release with all three assets is not released again', () => {
  const d = releaseDecision({ version: '1.5.8', release: published(), releases: RELEASES });
  assert.equal(d.release, false);
});

test('force re-releases a complete release', () => {
  const d = releaseDecision({ version: '1.5.8', force: true, release: published(), releases: RELEASES });
  assert.equal(d.release, true);
});

test('a published release missing shippo.dxt is completed, not skipped', () => {
  const d = releaseDecision({ version: '1.5.8', release: published(ALL_ASSETS.slice(0, 2)), releases: RELEASES });
  assert.equal(d.release, true);
  assert.ok(d.notes.some((n) => n.level === 'warning' && n.message.includes('shippo.dxt')));
});

test('a release with no assets at all (create succeeded, upload failed) is completed', () => {
  const d = releaseDecision({ version: '1.5.8', release: published([]), releases: RELEASES });
  assert.equal(d.release, true);
});

test('a draft release is completed, not skipped', () => {
  const d = releaseDecision({ version: '1.5.8', release: { isDraft: true, assets: ALL_ASSETS }, releases: RELEASES });
  assert.equal(d.release, true);
});

test('releaseState names what is missing', () => {
  assert.deepEqual(releaseState(published(ALL_ASSETS.slice(0, 1))).missing, ['shippo-knowledge-pack.md', 'shippo.dxt']);
  assert.equal(releaseState(null).state, 'missing');
  assert.equal(releaseState(published()).state, 'complete');
});

// release.yml gate: downgrade refusal

test('a version lower than the newest release is refused, not released', () => {
  const d = releaseDecision({ version: '1.5.7.1', release: null, releases: RELEASES });
  assert.match(d.error, /lower than the newest release v1\.5\.8/);
  assert.equal(d.release, undefined);
});

test('force on a version lower than the newest release is refused', () => {
  const d = releaseDecision({ version: '1.5.7', force: true, release: published(), releases: RELEASES });
  assert.match(d.error, /lower than the newest release v1\.5\.8/);
});

test('a lowered version whose release is already complete publishes nothing and warns', () => {
  const d = releaseDecision({ version: '1.5.7', release: published(), releases: RELEASES });
  assert.equal(d.error, undefined);
  assert.equal(d.release, false);
  assert.ok(d.notes.some((n) => n.level === 'warning' && /lower than the newest release/.test(n.message)));
});

test('versions compare numerically: 1.5.10 is above 1.5.9', () => {
  const d = releaseDecision({ version: '1.5.10', release: null, releases: list('v1.5.9') });
  assert.equal(d.error, undefined);
  assert.equal(d.release, true);
});

test('bridge releases do not count as plugin versions', () => {
  // shippo-mcp-v3.0.4 is higher than 1.5.9 but is a different product line.
  const d = releaseDecision({ version: '1.5.9', release: null, releases: RELEASES });
  assert.equal(d.error, undefined);
});

test('a package.json version that is not a plain version is refused', () => {
  assert.match(releaseDecision({ version: 'v1.5.9', release: null, releases: RELEASES }).error, /not a plain dotted version/);
});

test('CLI release-decision prints the outputs release.yml reads', () => {
  const f = files({ release: 'null', releases: RELEASES });
  const r = cli(['release-decision', '--version', '1.5.9', '--release', f.release, '--releases', f.releases]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'tag=v1.5.9\nversion=1.5.9\nrelease=true\n');
});

test('CLI release-decision exits 1 on a downgrade and prints no outputs', () => {
  const f = files({ release: 'null', releases: RELEASES });
  const r = cli(['release-decision', '--version', '1.5.7.1', '--release', f.release, '--releases', f.releases, '--force', 'false']);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /::error::package\.json version 1\.5\.7\.1 is lower/);
});

// release.yml post-publish check

test('CLI release-complete passes a published release with all assets', () => {
  const f = files({ release: { tagName: 'v1.5.8', ...published() } });
  assert.equal(cli(['release-complete', '--release', f.release]).status, 0);
});

test('CLI release-complete fails when an asset is missing, and names it', () => {
  const f = files({ release: { tagName: 'v1.5.8', ...published(ALL_ASSETS.slice(0, 2)) } });
  const r = cli(['release-complete', '--release', f.release]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /v1\.5\.8 is missing shippo\.dxt/);
});

test('CLI release-complete fails on a draft', () => {
  const f = files({ release: { tagName: 'v1.5.8', isDraft: true, assets: ALL_ASSETS } });
  assert.equal(cli(['release-complete', '--release', f.release]).status, 1);
});

// CHANGELOG.md section extraction (release notes)

const CHANGELOG = [
  '# Changelog',
  '',
  '## [Unreleased]',
  '',
  'Notes waiting for the next bump.',
  '',
  '## 1.5.70',
  '',
  'Not this one.',
  '',
  '## 1.5.7',
  '',
  '`package.json:version` 1.5.6 -> 1.5.7.',
  '',
  '### Added',
  '- A thing.',
  '',
  '## [1.5.6] - 2026-12-11',
  '',
  '### Fixed',
  '- Another thing.',
  '',
].join('\n');

test('extracts the body under "## <version>" up to the next "## " heading', () => {
  assert.equal(changelogSection(CHANGELOG, '1.5.7'), '`package.json:version` 1.5.6 -> 1.5.7.\n\n### Added\n- A thing.');
});

test('accepts the "## [<version>] - <date>" heading form', () => {
  assert.equal(changelogSection(CHANGELOG, '1.5.6'), '### Fixed\n- Another thing.');
});

test('asking for 1.5.7 does not match "## 1.5.70"', () => {
  assert.doesNotMatch(changelogSection(CHANGELOG, '1.5.7'), /Not this one/);
  assert.equal(changelogSection(CHANGELOG, '1.5.70'), 'Not this one.');
});

test('a version whose notes are still under [Unreleased] has no section', () => {
  assert.equal(changelogSection(CHANGELOG, '1.5.8'), '');
});

test('CLI changelog-section prints the section, and nothing for a missing version', () => {
  const f = files({ 'CHANGELOG.md': CHANGELOG });
  const r = cli(['changelog-section', '--version', '1.5.7', '--file', f['CHANGELOG.md']]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '`package.json:version` 1.5.6 -> 1.5.7.\n\n### Added\n- A thing.\n');
  const none = cli(['changelog-section', '--version', '9.9.9', '--file', f['CHANGELOG.md']]);
  assert.equal(none.status, 0);
  assert.equal(none.stdout, '');
});

// publish-clawhub.yml gate

test('ClawHub: a bundle version above the registry latest is published', () => {
  const d = clawhubDecision({ version: '1.4.8', inspect: inspect('1.4.7') });
  assert.equal(d.publish, true);
});

test('ClawHub: the version the registry already serves is not published again', () => {
  const d = clawhubDecision({ version: '1.4.7', inspect: inspect('1.4.7') });
  assert.equal(d.publish, false);
});

test('ClawHub: a bundle version below the registry latest is refused, not published', () => {
  const d = clawhubDecision({ version: '1.4.6', inspect: inspect('1.4.7') });
  assert.match(d.error, /lower than the registry's latest 1\.4\.7/);
  assert.equal(d.publish, undefined);
});

test('ClawHub: an answer with no latest version fails closed', () => {
  const hidden = { ...inspect(null), skill: null, moderation: { verdict: 'hidden' } };
  assert.match(clawhubDecision({ version: '1.4.8', inspect: hidden }).error, /no latest version/);
});

test('CLI clawhub-decision fails closed on an empty registry answer', () => {
  const f = files({ inspect: '' });
  const r = cli(['clawhub-decision', '--version', '1.4.8', '--inspect', f.inspect]);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /Could not read the registry answer/);
});

test('CLI clawhub-decision prints the outputs publish-clawhub.yml reads', () => {
  const f = files({ inspect: inspect('1.4.7') });
  const r = cli(['clawhub-decision', '--version', '1.4.8', '--inspect', f.inspect]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'version=1.4.8\npublish=true\n');
});

// publish-clawhub.yml verify step: latest equals version

test('CLI clawhub-is-latest passes once the registry serves the version as latest', () => {
  const f = files({ inspect: inspect('1.4.7') });
  assert.equal(cli(['clawhub-is-latest', '--version', '1.4.7', '--inspect', f.inspect]).status, 0);
});

test('CLI clawhub-is-latest fails while the registry still serves the old version (the 2026-12-11 run)', () => {
  const f = files({ inspect: inspect('1.4.6') });
  const r = cli(['clawhub-is-latest', '--version', '1.4.7', '--inspect', f.inspect]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /registry latest is 1\.4\.6, not 1\.4\.7/);
});

test('CLI clawhub-is-latest fails on an unreadable registry answer', () => {
  const f = files({ inspect: 'Fetching skill' });
  assert.equal(cli(['clawhub-is-latest', '--version', '1.4.7', '--inspect', f.inspect]).status, 1);
});
