'use strict';

// Behavior tests for scripts/check-antigravity-plugin.js: the shipped plugin
// passes, and each documented Antigravity Marketplace rule rejects a plugin
// that breaks it. Each case mutates a throwaway copy of the real plugin.
// Run: node --test tests/antigravity-plugin.test.js (part of npm test).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { validatePlugin, readFrontmatter, svgSize } = require('../scripts/check-antigravity-plugin.js');

const ROOT = path.resolve(__dirname, '..');
const PLUGIN_DIR = path.join(ROOT, 'providers', 'antigravity', 'plugin');
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const CANONICAL_SKILLS = fs.readdirSync(path.join(ROOT, 'skills'), { withFileTypes: true })
  .filter(e => e.isDirectory() && fs.existsSync(path.join(ROOT, 'skills', e.name, 'SKILL.md')))
  .map(e => e.name);
const OPTS = { expectedVersion: PKG_VERSION, canonicalSkills: CANONICAL_SKILLS };
// The published Claude storefront blurb, which is far past the 160-char card guidance.
const LONG_BLURB = JSON.parse(fs.readFileSync(
  path.join(ROOT, 'providers', 'claude', 'plugin', '.claude-plugin', 'plugin.json'), 'utf8')).description;

function withCopy(mutate) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-plugin-'));
  fs.cpSync(PLUGIN_DIR, dir, { recursive: true });
  try {
    mutate(dir);
    return validatePlugin(dir, OPTS);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function editJson(dir, file, fn) {
  const p = path.join(dir, file);
  const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
  fn(doc);
  fs.writeFileSync(p, JSON.stringify(doc, null, 2) + '\n');
}

function assertRejects(errors, pattern) {
  assert.ok(errors.some(e => pattern.test(e)), `expected an error matching ${pattern}, got: ${JSON.stringify(errors)}`);
}

test('the shipped Antigravity plugin passes every check', () => {
  assert.deepEqual(validatePlugin(PLUGIN_DIR, OPTS), []);
});

test('rejects keys outside the manifest schema', () => {
  assertRejects(withCopy(d => editJson(d, 'plugin.json', m => { m.category = 'Business'; })), /unknown top-level key "category"/);
});

test('rejects a manifest missing a Marketplace-required field', () => {
  for (const field of ['displayName', 'logo', 'suggestedPrompts', 'author']) {
    assertRejects(withCopy(d => editJson(d, 'plugin.json', m => { delete m[field]; })), new RegExp(`missing "${field}"`));
  }
});

test('rejects a non-kebab-case name', () => {
  assertRejects(withCopy(d => editJson(d, 'plugin.json', m => { m.name = 'Shippo_MCP'; })), /kebab-case/);
});

test('rejects a displayName with a product suffix or another product prefix', () => {
  assertRejects(withCopy(d => editJson(d, 'plugin.json', m => { m.displayName = 'Shippo MCP'; })), /must not end with/);
  assertRejects(withCopy(d => editJson(d, 'plugin.json', m => { m.displayName = 'Antigravity Shippo'; })), /must not lead with/);
});

test('rejects a description outside 120-160 characters', () => {
  assertRejects(withCopy(d => editJson(d, 'plugin.json', m => { m.description = LONG_BLURB; })), /120-160 characters/);
});

test('rejects a version that differs from package.json', () => {
  assertRejects(withCopy(d => editJson(d, 'plugin.json', m => { m.version = '0.0.1'; })), /does not match package\.json/);
});

test('rejects more than 3 suggested prompts', () => {
  assertRejects(withCopy(d => editJson(d, 'plugin.json', m => { m.suggestedPrompts.push('Show my recent shipments'); })), /1 to 3 prompts/);
});

test('rejects a suggested prompt that buys a label', () => {
  assertRejects(withCopy(d => editJson(d, 'plugin.json', m => { m.suggestedPrompts[0] = 'Buy the cheapest USPS label for this order'; })), /must not buy a label/);
});

test('rejects a non-https author url', () => {
  assertRejects(withCopy(d => editJson(d, 'plugin.json', m => { m.author.url = 'http://goshippo.com'; })), /author\.url must use https/);
});

test('rejects a remote or missing logo', () => {
  assertRejects(withCopy(d => editJson(d, 'plugin.json', m => { m.logo = 'https://cdn.goshippo.com/bimi-logo/shippo.svg'; })), /relative path/);
  assertRejects(withCopy(d => editJson(d, 'plugin.json', m => { m.logo = 'assets/missing.svg'; })), /logo file not found/);
});

test('rejects a logo smaller than 128x128', () => {
  // The repo's existing 120x120 Shippo PNG is below Antigravity's minimum.
  const small = path.join(ROOT, 'tools', 'modelcontextprotocol', 'assets', 'shippo-logo.png');
  assertRejects(withCopy(d => {
    fs.copyFileSync(small, path.join(d, 'assets', 'small.png'));
    editJson(d, 'plugin.json', m => { m.logo = 'assets/small.png'; });
  }), /at least 128x128/);
});

test('rejects a non-square SVG logo', () => {
  assertRejects(withCopy(d => {
    fs.writeFileSync(path.join(d, 'assets', 'wide.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="128" viewBox="0 0 256 128"></svg>\n');
    editJson(d, 'plugin.json', m => { m.logo = 'assets/wide.svg'; });
  }), /1:1 square/);
});

test('rejects static auth, variables, or stdio fields on the MCP server', () => {
  assertRejects(withCopy(d => editJson(d, 'mcp_config.json', c => { c.mcpServers.shippo.headers = { Authorization: 'Bearer <token>' }; })), /static auth headers/);
  assertRejects(withCopy(d => editJson(d, 'mcp_config.json', c => { c.mcpServers.shippo.variables = [{ name: 'SHIPPO_TOKEN' }]; })), /credential variables/);
  assertRejects(withCopy(d => editJson(d, 'mcp_config.json', c => { c.mcpServers.shippo.command = 'npx'; })), /local stdio command/);
  assertRejects(withCopy(d => editJson(d, 'mcp_config.json', c => { c.mcpServers.shippo.oauth = { clientId: 'x', clientSecret: 'y' }; })), /clientSecret/);
});

test('rejects a server URL that is not exactly https://mcp.shippo.com', () => {
  assertRejects(withCopy(d => editJson(d, 'mcp_config.json', c => { c.mcpServers.shippo.serverUrl = 'https://mcp.shippo.com/'; })), /must be exactly https:\/\/mcp\.shippo\.com/);
  assertRejects(withCopy(d => editJson(d, 'mcp_config.json', c => { delete c.mcpServers.shippo.serverUrl; c.mcpServers.shippo.httpUrl = 'https://mcp.shippo.com'; })), /httpUrl/);
});

test('rejects a second MCP server or root-level variables', () => {
  assertRejects(withCopy(d => editJson(d, 'mcp_config.json', c => { c.mcpServers.other = { serverUrl: 'https://example.com/mcp' }; })), /exactly one server/);
  assertRejects(withCopy(d => editJson(d, 'mcp_config.json', c => { c.variables = []; })), /unexpected root key "variables"/);
});

test('rejects a skill whose frontmatter name does not match its folder', () => {
  assertRejects(withCopy(d => {
    const p = path.join(d, 'skills', 'tracking', 'SKILL.md');
    fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/^name: tracking$/m, 'name: package-tracking'));
  }), /must match its folder "tracking"/);
});

test('rejects a missing skill compared with canonical skills/', () => {
  assertRejects(withCopy(d => fs.rmSync(path.join(d, 'skills', 'tracking'), { recursive: true })), /does not match canonical/);
});

test('rejects files the Antigravity loader ignores', () => {
  assertRejects(withCopy(d => fs.writeFileSync(path.join(d, '.mcp.json'), '{}\n')), /\.mcp\.json: Antigravity ignores/);
});

test('reads folded block-scalar skill descriptions', () => {
  const fm = readFrontmatter('---\nname: x\ndescription: >-\n  first line\n  second line\n---\nbody\n');
  assert.equal(fm.description, 'first line second line');
});

test('prefers explicit SVG width and height over the viewBox', () => {
  assert.deepEqual(svgSize('<svg width="512" height="512" viewBox="-12 -12 120 120">'), { width: 512, height: 512, viewBox: { width: 120, height: 120 } });
});
