'use strict';

// The Claude directory reads the plugin's privacy policy link from
// plugin.json's privacyPolicyUrl (without it, validation adds a "No privacy
// policy URL" note). The README shows the same link to people, so the two
// must not drift apart.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PLUGIN = path.resolve(__dirname, '..', 'providers', 'claude', 'plugin');
const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN, '.claude-plugin', 'plugin.json'), 'utf8'));
const readme = fs.readFileSync(path.join(PLUGIN, 'README.md'), 'utf8');

test('plugin.json names an https privacy policy URL', () => {
  assert.equal(typeof manifest.privacyPolicyUrl, 'string', 'privacyPolicyUrl is missing from plugin.json');
  assert.equal(new URL(manifest.privacyPolicyUrl).protocol, 'https:');
});

test('plugin.json and the README link the same privacy policy', () => {
  const link = readme.match(/\[Privacy policy\]\((https:\/\/[^)\s]+)\)/);
  assert.ok(link, 'the README has no "Privacy policy" link');
  assert.equal(manifest.privacyPolicyUrl, link[1]);
});
