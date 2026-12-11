'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { checkServerJson } = require('../scripts/check-server-json.js');

const ROOT = path.resolve(__dirname, '..');

function fixture() {
  return {
    server: {
      name: 'com.example/example-mcp',
      version: '1.0.0',
      remotes: [{ type: 'streamable-http', url: 'https://mcp.example.com' }],
      packages: [{ registryType: 'npm', identifier: '@example/example-mcp', version: '2.3.4', transport: { type: 'stdio' } }],
    },
    bridgePkg: { name: '@example/example-mcp', version: '2.3.4' },
    claudeMcp: { mcpServers: { example: { type: 'http', url: 'https://mcp.example.com' } } },
  };
}

test('a consistent listing passes', () => {
  assert.deepEqual(checkServerJson(fixture()), []);
});

test('a trailing slash on the listed remote is not a mismatch', () => {
  const f = fixture();
  f.server.remotes[0].url = 'https://mcp.example.com/';
  assert.deepEqual(checkServerJson(f), []);
});

test('a trailing slash on the plugin URL is not a mismatch', () => {
  const f = fixture();
  f.claudeMcp.mcpServers.example.url = 'https://mcp.example.com/';
  assert.deepEqual(checkServerJson(f), []);
});

test('host case and an explicit default port are not a mismatch', () => {
  const f = fixture();
  f.server.remotes[0].url = 'https://MCP.Example.com:443';
  assert.deepEqual(checkServerJson(f), []);
});

test('a stale bridge version is rejected and both versions are named', () => {
  const f = fixture();
  f.bridgePkg.version = '2.3.5';
  const errors = checkServerJson(f);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /2\.3\.4/);
  assert.match(errors[0], /2\.3\.5/);
});

test('a listing without the bridge package is rejected', () => {
  const f = fixture();
  f.server.packages = [];
  const errors = checkServerJson(f);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /no npm package entry for @example\/example-mcp/);
});

test('a package entry under another identifier does not count', () => {
  const f = fixture();
  f.server.packages[0].identifier = '@example/other';
  const errors = checkServerJson(f);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /no npm package entry for @example\/example-mcp/);
});

test('a package entry in another registry does not count', () => {
  const f = fixture();
  f.server.packages[0].registryType = 'pypi';
  const errors = checkServerJson(f);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /no npm package entry for @example\/example-mcp/);
});

test('a package entry with no version is rejected', () => {
  const f = fixture();
  delete f.server.packages[0].version;
  const errors = checkServerJson(f);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /lists @example\/example-mcp at undefined, but .* is at 2\.3\.4/);
});

test('a remote that differs from the plugin URL is rejected, both ways', () => {
  const f = fixture();
  f.server.remotes[0].url = 'https://old.example.com';
  const errors = checkServerJson(f);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /remotes do not include https:\/\/mcp\.example\.com/);
  assert.match(errors[1], /lists remote https:\/\/old\.example\.com, which .* does not use/);
});

test('a stale extra remote next to the right one is rejected', () => {
  const f = fixture();
  f.server.remotes.push({ type: 'sse', url: 'https://old.example.com/sse' });
  const errors = checkServerJson(f);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /lists remote https:\/\/old\.example\.com\/sse, which .* does not use/);
});

test('a listing with no remotes is rejected', () => {
  const f = fixture();
  delete f.server.remotes;
  const errors = checkServerJson(f);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /remotes do not include https:\/\/mcp\.example\.com/);
});

test('a stdio-only plugin config is reported, not silently passed', () => {
  const f = fixture();
  f.claudeMcp = { mcpServers: { example: { command: 'npx', args: ['-y', '@example/example-mcp'] } } };
  const errors = checkServerJson(f);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /no remote MCP server URL/);
});

test('a plugin config with no remote URL is reported, not silently passed', () => {
  const f = fixture();
  f.claudeMcp = { mcpServers: {} };
  const errors = checkServerJson(f);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /no remote MCP server URL/);
});

test('the files in this repo are consistent', () => {
  const read = rel => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
  const errors = checkServerJson({
    server: read('server.json'),
    bridgePkg: read('tools/modelcontextprotocol/package.json'),
    claudeMcp: read('providers/claude/plugin/.mcp.json'),
  });
  assert.deepEqual(errors, []);
});
