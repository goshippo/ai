'use strict';

// The OpenClaw plugin (providers/openclaw/plugin) is what ClawHub publishes as
// @shippo/shippo. ClawHub lists its MCP server from openclaw.plugin.json and
// shows its README, so these tests keep both correct and in step with the
// Claude plugin, which stays the source for the shared README text.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { render } = require('../scripts/build-openclaw-readme.js');

const ROOT = path.resolve(__dirname, '..');
const PLUGIN = path.join(ROOT, 'providers', 'openclaw', 'plugin');
const CLAUDE_PLUGIN = path.join(ROOT, 'providers', 'claude', 'plugin');
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const read = p => fs.readFileSync(p, 'utf8');

// GET https://clawhub.ai/api/v1/plugins/categories, 2026-12-13.
const CLAWHUB_CATEGORIES = new Set([
  'channels', 'models', 'agent-runtimes', 'memory', 'context', 'voice', 'web', 'themes',
  'computer-use', 'media', 'security', 'integrations', 'developer-tools', 'infrastructure',
  'documents-files', 'inbox-collaboration', 'productivity', 'scheduling', 'finance-payments',
  'sales-marketing', 'data-analytics', 'agent-orchestration', 'research', 'other',
]);

const manifest = readJson(path.join(PLUGIN, 'openclaw.plugin.json'));
const bundleManifest = readJson(path.join(PLUGIN, '.claude-plugin', 'plugin.json'));
const bundleMcp = readJson(path.join(PLUGIN, '.mcp.json'));
const pluginPackage = readJson(path.join(PLUGIN, 'package.json'));
const claudeMcp = readJson(path.join(CLAUDE_PLUGIN, '.mcp.json'));
const version = readJson(path.join(ROOT, 'package.json')).version;

test('openclaw.plugin.json declares the plugin and one category ClawHub accepts', () => {
  assert.equal(manifest.id, 'shippo');
  assert.equal(manifest.name, 'Shippo');
  assert.equal(manifest.version, version);
  assert.equal(bundleManifest.version, version);
  assert.equal(bundleManifest.name, 'shippo');
  // ClawHub's validator wants package.json, with a version that matches the manifest.
  assert.equal(pluginPackage.name, '@shippo/shippo');
  assert.equal(pluginPackage.version, version);
  assert.ok(manifest.description && !/claude/i.test(manifest.description), 'description must be set and not Claude-specific');
  assert.ok(!/claude/i.test(bundleManifest.description), 'bundle manifest description must not be Claude-specific');
  assert.equal(manifest.categories.length, 1);
  assert.ok(CLAWHUB_CATEGORIES.has(manifest.categories[0]), `unknown ClawHub category ${manifest.categories[0]}`);
  assert.equal(manifest.configSchema.type, 'object');
});

test('the MCP server ClawHub lists is the hosted Shippo server, with OAuth', () => {
  const servers = Object.entries(manifest.mcpServers);
  assert.equal(servers.length, 1);
  const [name, server] = servers[0];
  const claudeUrl = Object.values(claudeMcp.mcpServers)[0].url;
  assert.equal(server.url, claudeUrl, 'must match the Claude plugin .mcp.json');
  assert.equal(server.auth, 'oauth');
  assert.equal(server.transport, 'streamable-http');
  assert.ok(server.description);
  assert.deepEqual(Object.keys(bundleMcp.mcpServers), [name], '.mcp.json must use the same server ID');
  assert.equal(bundleMcp.mcpServers[name].url, claudeUrl);
});

test('the committed README is the rendered template', () => {
  const rendered = render(read(path.join(PLUGIN, 'README.md.template')), read(path.join(CLAUDE_PLUGIN, 'README.md')));
  assert.equal(read(path.join(PLUGIN, 'README.md')), rendered, 'run npm run sync');
});

test('the README gives OpenClaw steps and no Claude Code steps', () => {
  const readme = read(path.join(PLUGIN, 'README.md'));
  assert.match(readme, /openclaw plugins install clawhub:@shippo\/shippo/);
  // Sign-in steps from OpenClaw's MCP docs (docs/tools/mcp.md, v2026.12.11): Settings → MCP → Sign in,
  // or `openclaw mcp login <server>`, which covers plugin-declared servers; sign-out is under the
  // plugin's Accounts.
  const [server] = Object.keys(manifest.mcpServers);
  assert.match(readme, /\*\*Settings\*\* → \*\*MCP\*\*/);
  assert.ok(readme.includes(`openclaw mcp login ${server}`), `the login command must name the declared server, ${server}`);
  assert.match(readme, /\*\*Accounts\*\* → \*\*Sign out\*\*/);
  assert.doesNotMatch(readme, /covers only servers in `mcp\.servers`/);
  for (const claudeOnly of [/claude plugin install/i, /\/plugin install/, /Claude Code/, /run `\/mcp`/, /claude-plugins-official/]) {
    assert.doesNotMatch(readme, claudeOnly);
  }
});

test('render copies the named parts of the Claude README and leaves other lines alone', () => {
  const claude = [
    '# Shippo', '', 'Intro.', '', '## Skills', '', '| a | b |', '|---|---|', '| x | y |', '', '## Setup',
    '', '### 3. Account and charges', '', 'Pay here.', 'Second line.', '', 'Next paragraph.',
    '', '## Links', '', '- [One](https://one)', '- [Two](https://two)', '', 'After.',
  ].join('\n');
  const template = [
    '<!-- banner -->', '# For OpenClaw', '{{claude-readme:table:Skills}}', 'own text {{claude-readme:table:Skills}}',
    '{{claude-readme:paragraph:3. Account and charges}}', '{{claude-readme:list:Links}}',
  ].join('\n');
  assert.equal(render(template, claude), [
    '# For OpenClaw', '| a | b |\n|---|---|\n| x | y |', 'own text {{claude-readme:table:Skills}}',
    'Pay here.\nSecond line.', '- [One](https://one)\n- [Two](https://two)',
  ].join('\n'));
});

test('render fails when the Claude README loses a section it needs', () => {
  assert.throws(() => render('{{claude-readme:table:Skills}}', '# Shippo\n\nNo skills here.\n'), /no heading "Skills"/);
  assert.throws(() => render('{{claude-readme:list:Skills}}', '## Skills\n\n| a |\n'), /has no list/);
});

test('ClawHub does not publish the README template or validator reports', () => {
  const ignored = read(path.join(PLUGIN, '.clawhubignore')).split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  assert.ok(ignored.includes('README.md.template'));
  assert.ok(ignored.includes('reports/'));
});

test('the icon is a square PNG large enough for the catalog', () => {
  const png = fs.readFileSync(path.join(PLUGIN, 'assets', 'icon.png'));
  assert.ok(png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'not a PNG');
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  assert.equal(width, height);
  assert.ok(width >= 256, `icon is ${width} px`);
});

test('the plugin ships every canonical skill', () => {
  const canonical = fs.readdirSync(path.join(ROOT, 'skills'), { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort();
  const shipped = fs.readdirSync(path.join(PLUGIN, 'skills'), { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort();
  assert.deepEqual(shipped, canonical);
});
