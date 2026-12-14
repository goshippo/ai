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

const ev = (event) => JSON.stringify({ type: 'stream_event', event });

test('a connector call naming a skill in its input is not an activation, but is recorded', () => {
  const state = { blocks: new Map(), activated: null, mcpDirect: null };
  const tool = 'mcp__plugin_shippo_shippo-mcp__shippo_list_tools';
  h.processLine(ev({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', name: tool, input: {} } }), state);
  h.processLine(ev({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"query": "tracking"}' } }), state);
  h.processLine(ev({ type: 'content_block_stop', index: 0 }), state);
  assert.equal(state.activated, null);
  assert.equal(state.mcpDirect, tool);
});

test('other tools that mention a skill name do not count either', () => {
  const state = { blocks: new Map(), activated: null, mcpDirect: null };
  h.processLine(ev({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', name: 'ToolSearch', input: {} } }), state);
  h.processLine(ev({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"query": "rate-shopping", "name": "rate-shopping"}' } }), state);
  h.processLine(ev({ type: 'content_block_stop', index: 1 }), state);
  assert.equal(state.activated, null);
  assert.equal(state.mcpDirect, null);
});

test('full assistant messages: connector calls are recorded, Skill calls activate', () => {
  const msg = (content) => JSON.stringify({ type: 'assistant', message: { content } });
  const a = { blocks: new Map(), activated: null, mcpDirect: null, text: '' };
  h.processLine(msg([{ type: 'tool_use', name: 'mcp__plugin_shippo_shippo-mcp__shippo_read_execute_tool', input: { name: 'tracking' } }]), a);
  assert.equal(a.activated, null);
  assert.equal(a.mcpDirect, 'mcp__plugin_shippo_shippo-mcp__shippo_read_execute_tool');
  const b = { blocks: new Map(), activated: null, mcpDirect: null, text: '' };
  h.processLine(msg([{ type: 'tool_use', name: 'Skill', input: { skill: 'shippo:rate-shopping' } }]), b);
  assert.equal(b.activated, 'rate-shopping');
  assert.equal(b.mcpDirect, null);
});

test('connector tool names are recognised with or without the plugin prefix', () => {
  assert.equal(h.isShippoMcpTool('mcp__plugin_shippo_shippo-mcp__shippo_list_tools'), true);
  assert.equal(h.isShippoMcpTool('mcp__shippo-mcp__shippo_write_execute_tool'), true);
  assert.equal(h.isShippoMcpTool('mcp__plugin_atlassian_atlassian__search'), false);
  assert.equal(h.isShippoMcpTool('Skill'), false);
  assert.equal(h.isSkillTool('Skill'), true);
  assert.equal(h.isSkillTool('shippo:tracking'), true);
  assert.equal(h.isSkillTool('ToolSearch'), false);
});

// A Skill tool call naming `skill`, streamed the way claude-cli emits it.
function skillCall(state, skill, index = 0) {
  h.processLine(ev({ type: 'content_block_start', index, content_block: { type: 'tool_use', name: 'Skill', input: {} } }), state);
  h.processLine(ev({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ skill }) } }), state);
  h.processLine(ev({ type: 'content_block_stop', index }), state);
}

test('only bare or shippo: skill names activate one of the plugin skills', () => {
  for (const name of ['shippo:tracking', 'tracking']) {
    const state = { blocks: new Map(), activated: null, mcpDirect: null, otherSkill: null };
    skillCall(state, name);
    assert.equal(state.activated, 'tracking', name);
    assert.equal(state.otherSkill, null, name);
  }
});

test("another plugin's skill of the same name is recorded as other-skill, not activation", () => {
  const state = { blocks: new Map(), activated: null, mcpDirect: null, otherSkill: null };
  skillCall(state, 'other-plugin:tracking');
  assert.equal(state.activated, null);
  assert.equal(state.otherSkill, 'other-plugin:tracking');
  assert.equal(h.isSkillTool('other-plugin:tracking'), false);
});

test('a skill outside the plugin (for example one bundled with Claude Code) is recorded as other-skill', () => {
  const state = { blocks: new Map(), activated: null, mcpDirect: null, otherSkill: null };
  skillCall(state, 'dataviz');
  assert.equal(state.activated, null);
  assert.equal(state.otherSkill, 'dataviz');
  // A later Skill call for one of the plugin's skills still activates it.
  skillCall(state, 'shippo:rate-shopping', 1);
  assert.equal(state.activated, 'rate-shopping');
});
