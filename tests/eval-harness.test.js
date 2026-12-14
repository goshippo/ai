'use strict';

// Unit tests for the skill-triggering eval harness (scripts/eval-skill-triggering.js).
// No model calls: these cover how each run is wired, not what the model does.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const h = require('../scripts/eval-skill-triggering.js');

const PLUGIN = path.join(__dirname, '..', 'providers', 'claude', 'plugin');
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

test('auto mode is real only when the bearer env var is set', () => {
  assert.equal(h.resolveMcpMode('auto', {}), 'none');
  assert.equal(h.resolveMcpMode('auto', { [h.BEARER_ENV]: 'x' }), 'real');
  assert.equal(h.resolveMcpMode('none', { [h.BEARER_ENV]: 'x' }), 'none');
  assert.throws(() => h.resolveMcpMode('real', {}), /SHIPPO_MCP_EVAL_BEARER/);
  assert.throws(() => h.resolveMcpMode('bogus', {}), /auto, real or none/);
});

test('real mode writes the env var name, never its value, and keeps the server name', () => {
  const sentinel = 'sentinel-value-that-must-not-be-written';
  const original = readJson(path.join(PLUGIN, '.mcp.json'));
  const name = Object.keys(original.mcpServers)[0];
  const env = h.prepareRunEnv({ mcp: 'real', pluginDir: PLUGIN, mcpUrl: 'https://mcp.example.test' }, { [h.BEARER_ENV]: sentinel });
  try {
    const raw = fs.readFileSync(path.join(env.pluginDir, '.mcp.json'), 'utf8');
    assert.ok(!raw.includes(sentinel), 'the token value must never be written to disk');
    const cfg = JSON.parse(raw);
    assert.deepEqual(Object.keys(cfg.mcpServers), [name]);
    assert.equal(cfg.mcpServers[name].url, 'https://mcp.example.test');
    assert.equal(cfg.mcpServers[name].headers.Authorization, 'Bearer ${SHIPPO_MCP_EVAL_BEARER}');
    assert.deepEqual(fs.readdirSync(env.cwd), [], 'runs start in an empty working directory');
    assert.ok(fs.existsSync(path.join(env.pluginDir, 'skills')), 'the skills are copied');
    assert.deepEqual(readJson(path.join(PLUGIN, '.mcp.json')), original, 'the repo plugin is untouched');
  } finally {
    h.cleanupRunEnv(env);
  }
  assert.ok(!fs.existsSync(env.root), 'the temp copy is removed');
});

test('none mode removes the connector from the copy only', () => {
  const env = h.prepareRunEnv({ mcp: 'none', pluginDir: PLUGIN, mcpUrl: 'unused' }, {});
  try {
    assert.equal(env.mode, 'none');
    assert.equal(env.mcpUrl, null);
    assert.ok(!fs.existsSync(path.join(env.pluginDir, '.mcp.json')));
    assert.ok(fs.existsSync(path.join(PLUGIN, '.mcp.json')));
  } finally {
    h.cleanupRunEnv(env);
  }
});

test('init events record the connector status the smoke check reads', () => {
  const state = { blocks: new Map(), activated: null };
  h.processLine(JSON.stringify({
    type: 'system', subtype: 'init', model: 'claude-opus-5-5', claude_code_version: '2.1.346',
    tools: ['Skill', 'Read'], mcp_servers: [{ name: 'plugin:shippo:shippo-mcp', status: 'needs-auth' }],
  }), state);
  assert.equal(state.cliVersion, '2.1.346');
  assert.equal(state.hasSkillTool, true);
  assert.equal(h.connectorStatus(state.mcpServers, 'shippo-mcp'), 'needs-auth');
  assert.equal(h.connectorStatus([], 'shippo-mcp'), 'absent');
  assert.equal(h.connectorStatus([{ name: 'plugin:other:thing', status: 'connected' }], 'shippo-mcp'), 'absent');
});

test('the smoke check stops on an unusable connector and only warns on pending', () => {
  assert.equal(h.smokeVerdict('connected'), 'ok');
  for (const s of ['needs-auth', 'failed', 'absent']) assert.equal(h.smokeVerdict(s), 'fatal', s);
  assert.equal(h.smokeVerdict('pending'), 'warn');
});

test('a Skill tool_use in the stream counts as activation', () => {
  const state = { blocks: new Map(), activated: null };
  const ev = (event) => JSON.stringify({ type: 'stream_event', event });
  h.processLine(ev({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', name: 'Skill', input: {} } }), state);
  h.processLine(ev({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"skill": "shippo:tracking"}' } }), state);
  h.processLine(ev({ type: 'content_block_stop', index: 0 }), state);
  assert.equal(state.activated, 'tracking');
});

test('a should-not-trigger prompt is correct only when nothing activates', () => {
  assert.equal(h.isCorrect({ shouldTrigger: false, activated: null }), true);
  assert.equal(h.isCorrect({ shouldTrigger: false, activated: 'tracking' }), false);
  assert.equal(h.isCorrect({ shouldTrigger: true, skill: 'tracking', activated: 'tracking' }), true);
});
