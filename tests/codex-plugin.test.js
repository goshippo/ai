'use strict';

// Behavior tests for scripts/check-codex-plugin.js: the shipped Codex plugin
// passes, and each documented rule rejects a plugin that breaks it. Each case
// mutates a throwaway copy of the real plugin and checks the validator output.
// Run: node --test tests/codex-plugin.test.js (part of npm test).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { validatePlugin } = require('../scripts/check-codex-plugin.js');

const ROOT = path.resolve(__dirname, '..');
const PLUGIN_DIR = path.join(ROOT, 'providers', 'codex', 'plugin');

function withCopy(mutate) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-plugin-'));
  // Skill contents are not inspected by the validator; copy only the skills/
  // folder itself (the compatibility manifest points at it) to keep copies small.
  fs.cpSync(PLUGIN_DIR, dir, {
    recursive: true,
    filter: src => {
      const parts = path.relative(PLUGIN_DIR, src).split(path.sep);
      return !(parts[0] === 'skills' && parts.length > 1);
    },
  });
  try {
    mutate(dir);
    return validatePlugin(dir);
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

const openai = m => m.extensions['com.openai'];

test('the shipped Codex plugin passes every check', () => {
  assert.deepEqual(validatePlugin(PLUGIN_DIR), []);
});

// --- plugin.json --------------------------------------------------------------

test('rejects a plugin with no root plugin.json', () => {
  assertRejects(withCopy(d => fs.rmSync(path.join(d, 'plugin.json'))), /^plugin\.json: file not found/);
});

test('rejects a manifest without the Agent Plugins $schema', () => {
  assertRejects(withCopy(d => editJson(d, 'plugin.json', m => { delete m.$schema; })), /plugin\.json: \$schema must be https:\/\/agent-plugins\.org\/schemas\/1\.0\.0\/plugin\.schema\.json/);
});

test('rejects Codex-format fields at the top level of the portable manifest', () => {
  for (const field of ['interface', 'skills', 'mcpServers']) {
    assertRejects(withCopy(d => editJson(d, 'plugin.json', m => { m[field] = field === 'interface' ? {} : './x'; })), new RegExp(`unknown top-level field "${field}"`));
  }
});

test('rejects a name that is not kebab-case', () => {
  assertRejects(withCopy(d => editJson(d, 'plugin.json', m => { m.name = 'Shippo_Plugin'; })), /name must be kebab-case/);
  assertRejects(withCopy(d => editJson(d, 'plugin.json', m => { m.name = 'a'.repeat(65); })), /at most 64 characters/);
});

test('rejects a missing or non-semver version', () => {
  assertRejects(withCopy(d => editJson(d, 'plugin.json', m => { delete m.version; })), /explicit semantic version/);
  assertRejects(withCopy(d => editJson(d, 'plugin.json', m => { m.version = 'v1.5'; })), /explicit semantic version/);
});

test('rejects a manifest without the extensions["com.openai"] object', () => {
  assertRejects(withCopy(d => editJson(d, 'plugin.json', m => { delete m.extensions; })), /extensions\["com\.openai"\] must be an object/);
});

test('rejects listing metadata missing a required interface field', () => {
  for (const field of ['displayName', 'shortDescription', 'longDescription', 'developerName', 'category']) {
    assertRejects(withCopy(d => editJson(d, 'plugin.json', m => { delete openai(m).interface[field]; })), new RegExp(`interface\\.${field} is required`));
  }
});

test('rejects skills or mcpServers declared in the OpenAI extension', () => {
  assertRejects(withCopy(d => editJson(d, 'plugin.json', m => { openai(m).mcpServers = './.mcp.json'; })), /mcpServers has no effect/);
  assertRejects(withCopy(d => editJson(d, 'plugin.json', m => { openai(m).skills = './skills/'; })), /skills has no effect/);
});

test('rejects extension paths that are not ./-relative, escape the root, or are missing', () => {
  assertRejects(withCopy(d => editJson(d, 'plugin.json', m => { openai(m).interface.logo = 'assets/logo.png'; })), /interface\.logo: path must start with "\.\/"/);
  assertRejects(withCopy(d => editJson(d, 'plugin.json', m => { openai(m).onboardingSkill = './../outside/SKILL.md'; })), /onboardingSkill: path must stay inside the plugin root/);
  assertRejects(withCopy(d => editJson(d, 'plugin.json', m => { openai(m).interface.composerIcon = './assets/missing.png'; })), /referenced file not found in the plugin: \.\/assets\/missing\.png/);
});

// --- mcp.json -----------------------------------------------------------------

test('rejects a plugin with no root mcp.json', () => {
  assertRejects(withCopy(d => fs.rmSync(path.join(d, 'mcp.json'))), /^mcp\.json: file not found/);
});

test('rejects an mcp.json without the Agent Plugins MCP $schema', () => {
  assertRejects(withCopy(d => editJson(d, 'mcp.json', c => { delete c.$schema; })), /mcp\.json: \$schema must be https:\/\/agent-plugins\.org\/schemas\/1\.0\.0\/mcp\.schema\.json/);
});

test('rejects the legacy bare-map shape copied into mcp.json', () => {
  const legacy = fs.readFileSync(path.join(PLUGIN_DIR, '.mcp.json'), 'utf8');
  const errors = withCopy(d => fs.writeFileSync(path.join(d, 'mcp.json'), legacy));
  assertRejects(errors, /unexpected top-level field "shippo"/);
  assertRejects(errors, /mcpServers must be an object with at least one named server/);
});

test('rejects a server entry without a transport type', () => {
  assertRejects(withCopy(d => editJson(d, 'mcp.json', c => { delete c.mcpServers.shippo.type; })), /mcpServers\.shippo\.type must be "streamable-http"/);
  assertRejects(withCopy(d => editJson(d, 'mcp.json', c => { c.mcpServers.shippo.type = 'http'; })), /mcpServers\.shippo\.type must be/);
});

test('rejects fields outside the closed server variant, including a per-server auth extension', () => {
  assertRejects(withCopy(d => editJson(d, 'mcp.json', c => {
    c.mcpServers.shippo.extensions = { 'com.openai': { auth: { type: 'oauth', client: { mode: 'dcr' } } } };
  })), /field "extensions" is not allowed for a streamable-http server/);
  assertRejects(withCopy(d => editJson(d, 'mcp.json', c => { c.mcpServers.shippo.command = 'npx'; })), /field "command" is not allowed/);
});

test('rejects a non-https, credentialed, or fragment server URL', () => {
  assertRejects(withCopy(d => editJson(d, 'mcp.json', c => { c.mcpServers.shippo.url = 'http://mcp.example.com'; })), /url must use https:\/\//);
  assertRejects(withCopy(d => editJson(d, 'mcp.json', c => { c.mcpServers.shippo.url = 'https://user:pw@mcp.example.com'; })), /user information or a fragment/);
  assertRejects(withCopy(d => editJson(d, 'mcp.json', c => { c.mcpServers.shippo.url = 'https://mcp.example.com/#x'; })), /user information or a fragment/);
  assertRejects(withCopy(d => editJson(d, 'mcp.json', c => { c.mcpServers.shippo.url = 'mcp.example.com'; })), /url must be an absolute URL/);
});

test('rejects static headers on the server entry', () => {
  assertRejects(withCopy(d => editJson(d, 'mcp.json', c => { c.mcpServers.shippo.headers = { Authorization: 'Bearer <token>' }; })), /must not set headers/);
});

// --- .codex-plugin/ compatibility manifest --------------------------------------

test('rejects extra files inside .codex-plugin/', () => {
  assertRejects(withCopy(d => fs.writeFileSync(path.join(d, '.codex-plugin', '.app.json'), '{}\n')), /\.codex-plugin\/\.app\.json: keep only plugin\.json/);
});

test('rejects a compatibility path that is not ./-relative or points at a missing file', () => {
  assertRejects(withCopy(d => editJson(d, '.codex-plugin/plugin.json', m => { m.mcpServers = '.mcp.json'; })), /\.codex-plugin\/plugin\.json: mcpServers: path must start with "\.\/"/);
  assertRejects(withCopy(d => fs.rmSync(path.join(d, '.mcp.json'))), /mcpServers: referenced file not found in the plugin: \.\/\.mcp\.json/);
});

test('rejects a compatibility manifest whose name differs from plugin.json', () => {
  assertRejects(withCopy(d => editJson(d, '.codex-plugin/plugin.json', m => { m.name = 'shippo-legacy'; })), /must equal plugin\.json name "shippo"/);
});

test('rejects a compatibility interface that differs from the portable listing', () => {
  assertRejects(withCopy(d => editJson(d, '.codex-plugin/plugin.json', m => { m.interface.longDescription += ' Extra sentence.'; })),
    /\.codex-plugin\/plugin\.json: interface must equal plugin\.json extensions\["com\.openai"\]\.interface/);
  assertRejects(withCopy(d => editJson(d, 'plugin.json', m => { openai(m).interface.displayName = 'Shippo Shipping'; })),
    /interface must equal plugin\.json extensions\["com\.openai"\]\.interface/);
});

test('rejects a compatibility manifest whose mirrored metadata differs from plugin.json', () => {
  assertRejects(withCopy(d => editJson(d, '.codex-plugin/plugin.json', m => { m.keywords.push('freight'); })),
    /\.codex-plugin\/plugin\.json: keywords must equal plugin\.json keywords/);
  const changes = {
    description: m => { m.description = 'Ship packages.'; },
    author: m => { m.author.email = 'help@example.com'; },
    homepage: m => { m.homepage = 'https://example.com'; },
    repository: m => { m.repository = 'https://github.com/example/fork'; },
    license: m => { m.license = 'Apache-2.0'; },
  };
  for (const [field, change] of Object.entries(changes)) {
    assertRejects(withCopy(d => editJson(d, '.codex-plugin/plugin.json', change)), new RegExp(`${field} must equal plugin\\.json ${field}`));
  }
});

test('rejects an unparseable compatibility manifest', () => {
  assertRejects(withCopy(d => fs.writeFileSync(path.join(d, '.codex-plugin', 'plugin.json'), '{ not json')), /\.codex-plugin\/plugin\.json: invalid JSON/);
});

test('accepts a plugin without the optional compatibility overlay', () => {
  assert.deepEqual(withCopy(d => {
    fs.rmSync(path.join(d, '.codex-plugin'), { recursive: true });
    fs.rmSync(path.join(d, '.mcp.json'));
  }), []);
});
