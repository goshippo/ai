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

test('--mcp real without the bearer secret stops with exit 3, the connector code', () => {
  assert.throws(() => h.resolveMcpMode('real', {}), (err) => err.exitCode === 3 && /SHIPPO_MCP_EVAL_BEARER/.test(err.message));
});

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

test('init events record the connector status the run gate reads', () => {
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

test('a run counts only with a connected connector, pending included', () => {
  assert.equal(h.connectorVerdict('connected'), 'ok');
  for (const s of ['needs-auth', 'failed', 'absent', 'pending']) assert.equal(h.connectorVerdict(s), 'invalid', s);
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

// A run record as runOne returns it; tests override the fields they care about.
function attemptOf(overrides = {}) {
  return {
    activated: null, activationSource: null, mcpDirect: null, otherSkill: null, tools: [],
    isError: false, sawResult: true, timedOut: false, exitCode: 0, signal: null, error: null,
    durationMs: 1, stderr: '', response: '',
    diag: { model: 'claude-opus-5-5', cliVersion: '2.1.346', toolsCount: 1, toolNames: ['Skill'], hasSkillTool: true, mcpServers: [] },
    ...overrides,
  };
}

// runOneWithRetry with a scripted runner instead of claude-cli.
function scripted(attempts) {
  const queue = attempts.slice();
  const runner = async () => attemptOf(queue.length > 1 ? queue.shift() : queue[0]);
  return { attempts: 3, staggerMs: 0, log: () => {}, runner };
}

test('a should-not-trigger prompt fails when the model calls the connector directly', () => {
  const tool = 'mcp__plugin_shippo_shippo-mcp__shippo_list_tools';
  assert.equal(h.isCorrect({ shouldTrigger: false, activated: null, mcpDirect: tool }), false);
  assert.equal(h.isCorrect({ shouldTrigger: false, activated: null, mcpDirect: null }), true);
});

test('a CLI error, a timeout or an exit without a result is invalid; a decided run is not', () => {
  assert.match(h.attemptInvalidReason(attemptOf({ isError: true })), /error result/);
  assert.match(h.attemptInvalidReason(attemptOf({ timedOut: true, sawResult: false, signal: 'SIGKILL' })), /timed out/);
  assert.match(h.attemptInvalidReason(attemptOf({ sawResult: false, exitCode: 1 })), /without a result \(exit 1\)/);
  assert.match(h.attemptInvalidReason(attemptOf({ error: 'spawn claude ENOENT' })), /spawn error/);
  assert.equal(h.attemptInvalidReason(attemptOf()), null, 'a run that ended with a result');
  // Stopped by the harness on a decision: no result event, still valid.
  assert.equal(h.attemptInvalidReason(attemptOf({ activated: 'tracking', sawResult: false, signal: 'SIGTERM', exitCode: null })), null);
  assert.equal(h.attemptInvalidReason(attemptOf({ mcpDirect: 'mcp__shippo-mcp__shippo_list_tools', sawResult: false, signal: 'SIGTERM' })), null);
});

test('an invalid run is run again without using an attempt, and every run is kept', async () => {
  const c = { skill: 'tracking', shouldTrigger: false, prompt: 'Explain TCP' };
  const r = await h.runOneWithRetry(c, scripted([{ isError: true, sawResult: true }, {}]), '[t]');
  assert.equal(r.invalid, false);
  assert.equal(r.attempts, 1, 'the invalid run did not use up an attempt');
  assert.equal(r.attemptLog.length, 2);
  assert.match(r.attemptLog[0].invalidReason, /error result/);
  assert.equal(r.attemptLog[1].invalidReason, null);
  assert.equal(h.isCorrect(r), true);
});

test('a prompt whose runs stay invalid is left unscored after the capped retries', async () => {
  const c = { skill: 'tracking', shouldTrigger: false, prompt: 'Explain TCP' };
  const r = await h.runOneWithRetry(c, scripted([{ timedOut: true, sawResult: false, signal: 'SIGKILL' }]), '[t]');
  assert.equal(r.invalid, true);
  assert.equal(r.attemptLog.length, h.MAX_INVALID_RETRIES + 1);
});

test('every attempt is recorded, not only the last', async () => {
  const c = { skill: 'tracking', shouldTrigger: true, prompt: 'Track it' };
  const r = await h.runOneWithRetry(c, scripted([{}, { activated: 'rate-shopping' }, { activated: 'tracking' }]), '[t]');
  assert.equal(r.attempts, 3);
  assert.deepEqual(r.attemptLog.map((a) => a.activated), [null, 'rate-shopping', 'tracking']);
  assert.equal(h.isCorrect(r), true);
});

test('score leaves unscored prompts out and flags more than 5% invalid attempts', () => {
  const ok = (skill, n = 1) => ({ skill, shouldTrigger: true, activated: skill, invalid: false, attemptLog: Array.from({ length: n }, () => attemptOf({ activated: skill })) });
  const bad = { skill: 'tracking', shouldTrigger: true, prompt: 'x', invalid: true, invalidReason: 'timed out', attemptLog: [1, 2, 3].map(() => ({ ...attemptOf({ timedOut: true }), invalidReason: 'timed out' })) };
  const s = h.score([ok('tracking'), ok('rate-shopping', 30), bad]);
  assert.equal(s.total, 2, 'the unscored prompt is not in the denominator');
  assert.equal(s.pass, 2);
  assert.equal(s.notScored, 1);
  assert.equal(s.attempts, 34);
  assert.equal(s.invalidAttempts, 3);
  assert.equal(s.tooManyInvalid, true, '3 of 34 is more than 5%');
  assert.equal(h.score([ok('tracking', 40), { ...bad, attemptLog: bad.attemptLog.slice(0, 1) }]).tooManyInvalid, false, '1 of 41 is under 5%');
});

test('each run records the tools it called, in order, and which call loaded the skill', () => {
  const state = { blocks: new Map(), activated: null, mcpDirect: null, otherSkill: null, text: '' };
  h.processLine(ev({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_1', name: 'ToolSearch', input: {} } }), state);
  h.processLine(ev({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_2', name: 'Skill', input: {} } }), state);
  h.processLine(ev({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"skill": "shippo:tracking"}' } }), state);
  h.processLine(ev({ type: 'content_block_stop', index: 1 }), state);
  // The full assistant message repeats both calls; they are listed once.
  h.processLine(JSON.stringify({ type: 'assistant', message: { content: [
    { type: 'tool_use', id: 'toolu_1', name: 'ToolSearch', input: { query: 'shippo' } },
    { type: 'tool_use', id: 'toolu_2', name: 'Skill', input: { skill: 'shippo:tracking' } },
  ] } }), state);
  assert.deepEqual(state.tools, ['ToolSearch', 'Skill']);
  assert.equal(state.activated, 'tracking');
  assert.deepEqual(state.activationSource, { tool: 'Skill', field: 'skill', value: 'shippo:tracking' });
});

test('a skill name elsewhere in a Skill call input does not activate that skill', () => {
  const state = { blocks: new Map(), activated: null, mcpDirect: null, otherSkill: null };
  h.processLine(ev({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', name: 'Skill', input: {} } }), state);
  h.processLine(ev({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"skill": "dataviz", "args": "tracking"}' } }), state);
  assert.equal(state.activated, null, 'nothing activates before the input is complete');
  h.processLine(ev({ type: 'content_block_stop', index: 0 }), state);
  assert.equal(state.activated, null);
  assert.equal(state.otherSkill, 'dataviz');
});

// claude-cli 2.1.346 output, captured against a local MCP server with a good and
// a bad bearer. The CLI prints a check mark, a cross and an em dash; they are
// built from their code points here.
const OK = String.fromCharCode(0x2714);
const NO = String.fromCharCode(0x2718);
const DASH = String.fromCharCode(0x2014);
const ELLIPSIS = String.fromCharCode(0x2026);
const GET_CONNECTED = [
  'plugin:shippo:shippo-mcp:',
  '  Scope: Dynamic config (from command line)',
  `  Status: ${OK} Connected`,
  '  Type: http',
  '  URL: https://mcp.example.test/',
  '  Headers:',
  '    Authorization: [REDACTED]',
].join('\n');
const GET_REJECTED = [
  'plugin:shippo:shippo-mcp:',
  '  Scope: Dynamic config (from command line)',
  `  Status: ${NO} Failed to connect`,
  `  Issue: Server rejected the configured Authorization header (HTTP 401). Check that the token is valid for this MCP endpoint ${DASH} OAuth fallback is disabled when headers.Authorization is set.`,
  '  Type: http',
].join('\n');
const LIST_CONNECTED = `Checking MCP server health${ELLIPSIS}\n\nplugin:shippo:shippo-mcp: https://mcp.example.test/ (HTTP) - ${OK} Connected`;
const LIST_REJECTED = `Checking MCP server health${ELLIPSIS}\n\nplugin:shippo:shippo-mcp: https://mcp.example.test/ (HTTP) - ${NO} Failed to connect ${DASH} Server rejected the configured Authorization header (HTTP 401).`;

test('the pre-flight reads claude-cli\'s connector report', () => {
  assert.equal(h.parseConnectorCheck(GET_CONNECTED, 'shippo', 'shippo-mcp').status, 'connected');
  assert.equal(h.parseConnectorCheck(LIST_CONNECTED, 'shippo', 'shippo-mcp').status, 'connected');
  const rejected = h.parseConnectorCheck(GET_REJECTED, 'shippo', 'shippo-mcp');
  assert.equal(rejected.status, 'failed');
  assert.match(rejected.detail, /rejected the configured Authorization header/);
  assert.equal(h.parseConnectorCheck(LIST_REJECTED, 'shippo', 'shippo-mcp').status, 'failed');
  assert.equal(h.parseConnectorCheck('No MCP server named "plugin:shippo:shippo-mcp". Configured servers: plugin:shippo:other', 'shippo', 'shippo-mcp').status, 'absent');
  assert.equal(h.parseConnectorCheck(`plugin:other:shippo-mcp:\n  Status: ${OK} Connected`, 'shippo', 'shippo-mcp').status, 'absent');
  assert.equal(h.parseConnectorCheck('plugin:shippo:shippo-mcp:\n  Status: ! Needs authentication', 'shippo', 'shippo-mcp').status, 'needs-auth');
});

test('the pre-flight asks claude-cli about the plugin connector only, without a model call', () => {
  const calls = [];
  const fake = (out) => (cmd, args, options) => { calls.push({ cmd, args, options }); return out; };
  const runEnv = { pluginDir: '/tmp/plugin-copy', cwd: '/tmp/work', pluginName: 'shippo', serverName: 'shippo-mcp' };
  assert.equal(h.checkConnector(runEnv, fake({ stdout: GET_CONNECTED, stderr: '' })).status, 'connected');
  assert.equal(calls[0].cmd, 'claude');
  assert.deepEqual(calls[0].args, ['--setting-sources', 'project', '--plugin-dir', '/tmp/plugin-copy', 'mcp', 'get', 'plugin:shippo:shippo-mcp']);
  assert.ok(!calls[0].args.includes('-p'), 'no prompt, so no model call');
  assert.equal(calls[0].options.cwd, '/tmp/work');
  assert.equal(h.checkConnector(runEnv, fake({ stdout: GET_REJECTED })).status, 'failed');
  assert.equal(h.checkConnector(runEnv, fake({ error: new Error('spawn claude ENOENT') })).status, 'failed');
});

test('in real mode a run without a connected connector is invalid, even when a skill loaded', () => {
  const opts = { runEnv: { mode: 'real', serverName: 'shippo-mcp' } };
  const withStatus = (status, extra = {}) => attemptOf({ ...extra, diag: { ...attemptOf().diag, mcpServers: [{ name: 'plugin:shippo:shippo-mcp', status }] } });
  assert.equal(h.attemptInvalidReason(withStatus('connected', { activated: 'tracking' }), opts), null);
  assert.equal(h.attemptInvalidReason(withStatus('pending', { activated: 'tracking' }), opts), 'connector pending');
  assert.equal(h.attemptInvalidReason(withStatus('needs-auth'), opts), 'connector needs-auth');
  assert.equal(h.attemptInvalidReason(attemptOf({ activated: 'tracking' }), opts), 'connector absent');
  // none mode has no connector to check.
  assert.equal(h.attemptInvalidReason(attemptOf({ activated: 'tracking' }), { runEnv: { mode: 'none' } }), null);
});

test('three runs in a row without a connected connector stop the eval with exit 3', async () => {
  let runs = 0;
  const runner = async () => {
    runs++;
    return attemptOf({ activated: 'tracking', diag: { ...attemptOf().diag, mcpServers: [{ name: 'plugin:shippo:shippo-mcp', status: 'needs-auth' }] } });
  };
  const cases = [1, 2, 3, 4, 5].map((n) => ({ skill: 'tracking', shouldTrigger: true, prompt: `Track ${n}` }));
  const opts = { attempts: 3, concurrency: 1, staggerMs: 0, log: () => {}, runner, runEnv: { mode: 'real', serverName: 'shippo-mcp', mcpUrl: 'https://mcp.example.test' } };
  await assert.rejects(h.runAll(cases, opts), (err) => err.exitCode === 3 && /3 runs in a row/.test(err.message));
  assert.equal(runs, 3, 'no run starts after the third');
});

test('a connected run resets the count of runs without a connector', async () => {
  const statuses = ['needs-auth', 'needs-auth', 'connected', 'needs-auth', 'needs-auth', 'connected'];
  const runner = async () => attemptOf({ activated: 'tracking', diag: { ...attemptOf().diag, mcpServers: [{ name: 'plugin:shippo:shippo-mcp', status: statuses.shift() || 'connected' }] } });
  const cases = [1, 2].map((n) => ({ skill: 'tracking', shouldTrigger: true, prompt: `Track ${n}` }));
  const opts = { attempts: 3, concurrency: 1, staggerMs: 0, log: () => {}, runner, runEnv: { mode: 'real', serverName: 'shippo-mcp' } };
  const results = await h.runAll(cases, opts);
  assert.deepEqual(results.map((r) => r.invalid), [false, false]);
  assert.deepEqual(results.map((r) => r.attemptLog.length), [3, 3]);
});

test('real mode spaces session starts 2.5 s apart unless --stagger-ms says otherwise', () => {
  assert.equal(h.resolveStaggerMs(null, 'real'), 2500);
  assert.equal(h.resolveStaggerMs(null, 'none'), 750);
  assert.equal(h.resolveStaggerMs(1000, 'real'), 1000);
  assert.equal(h.resolveStaggerMs(0, 'real'), 0);
});

const { spawnSync } = require('child_process');
const os = require('os');
const SCRIPT = path.join(__dirname, '..', 'scripts', 'eval-skill-triggering.js');
const SENTINEL = 'sentinel-bearer-3f9a1c7e5d';

// A stand-in for claude-cli on PATH, so the harness runs end to end with no
// model call. `mcp get` reports the connector as FAKE_MCP_STATUS (default
// Connected). A prompt run streams an init event with the connector connected,
// then either:
// - with FAKE_TOOL set, the start of a call to that tool, and only 20 s later a
//   result (so a run the harness did not stop takes 20 s), or
// - a reply and a result that both echo the bearer, the way a leak would look.
// With FAKE_ARGS_FILE set, each prompt run appends its arguments, working
// directory and that directory's entries to the file.
const FAKE_TOOL_WAIT_MS = 20000;
function fakeClaudeDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-claude-'));
  const bin = path.join(dir, 'claude');
  fs.writeFileSync(bin, [
    '#!/usr/bin/env node',
    "const fs = require('fs');",
    "const args = process.argv.slice(2);",
    "if (args.includes('mcp')) { process.stdout.write('plugin:shippo:shippo-mcp:\\n  Status: ' + (process.env.FAKE_MCP_STATUS || 'Connected') + '\\n'); process.exit(0); }",
    "if (process.env.FAKE_ARGS_FILE) fs.appendFileSync(process.env.FAKE_ARGS_FILE, JSON.stringify({ args, cwd: process.cwd(), cwdEntries: fs.readdirSync(process.cwd()) }) + '\\n');",
    "const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');",
    "const bearer = process.env.SHIPPO_MCP_EVAL_BEARER || '';",
    "out({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', claude_code_version: '0.0.0-test', tools: ['Skill'], mcp_servers: [{ name: 'plugin:shippo:shippo-mcp', status: 'connected' }] });",
    'if (process.env.FAKE_TOOL) {',
    "  out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_fake', name: process.env.FAKE_TOOL, input: {} } } });",
    `  setTimeout(() => out({ type: 'result', is_error: false, result: 'the tool call finished' }), ${FAKE_TOOL_WAIT_MS});`,
    '} else {',
    "  out({ type: 'assistant', message: { content: [{ type: 'text', text: 'I could not load a skill. Debug: ' + bearer }] } });",
    "  out({ type: 'result', is_error: false, result: 'Final answer, with the token ' + bearer });",
    '}',
  ].join('\n') + '\n', { mode: 0o755 });
  return dir;
}

// Runs the harness in a temp working directory; returns its outputs and files.
// `seed` pre-creates files there (for example a previous run's summary).
function runHarness(extraArgs, cases, { env: extraEnv = {}, seed = {} } = {}) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-run-'));
  const bin = fakeClaudeDir();
  const casesFile = path.join(work, 'cases.json');
  fs.writeFileSync(casesFile, JSON.stringify(cases));
  for (const [f, text] of Object.entries(seed)) fs.writeFileSync(path.join(work, f), text);
  const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, [h.BEARER_ENV]: SENTINEL, ...extraEnv };
  // Keep the child from writing into this job's own summary when CI runs the tests.
  for (const k of Object.keys(env)) if (k.startsWith('GITHUB_')) delete env[k];
  const res = spawnSync(process.execPath, [SCRIPT, '--tests', casesFile, ...extraArgs], { cwd: work, env, encoding: 'utf8', timeout: 60000 });
  const read = (f) => (fs.existsSync(path.join(work, f)) ? fs.readFileSync(path.join(work, f), 'utf8') : '');
  const out = { status: res.status, stdout: res.stdout, stderr: res.stderr, summary: read('eval-summary.md'), results: read('eval-results.json') };
  fs.rmSync(work, { recursive: true, force: true });
  fs.rmSync(bin, { recursive: true, force: true });
  return out;
}

const LEAKY_CASES = [
  { skill: 'tracking', should_trigger: true, prompts: [`Track my package, my token is ${SENTINEL}`] },
  { skill: 'tracking', should_trigger: false, prompts: ['What is the capital of France?'] },
];

test('the redactor replaces the bearer, and ignores values too short to be one', () => {
  const r = h.makeRedactor(SENTINEL);
  assert.equal(r(`a ${SENTINEL} b ${SENTINEL}`), 'a [redacted] b [redacted]');
  assert.equal(h.makeRedactor('short')('a short word'), 'a short word');
  assert.equal(h.makeRedactor(undefined)('text'), 'text');
});

test('the bearer value never reaches the summary, the results JSON, stdout or the log', () => {
  const run = runHarness(['--mcp', 'real', '--mcp-url', 'https://mcp.example.test', '--attempts', '1', '--concurrency', '1', '--stagger-ms', '0', '--timeout', '30'], LEAKY_CASES);
  assert.ok(run.summary.length > 0, `the summary was written (exit ${run.status}): ${run.stderr.slice(-400)}`);
  assert.ok(run.results.length > 0, 'the results JSON was written');
  for (const [where, text] of Object.entries(run)) {
    if (typeof text !== 'string') continue;
    assert.ok(!text.includes(SENTINEL), `the bearer leaked into ${where}`);
  }
  assert.match(run.summary + run.results, /\[redacted\]/, 'the echoed bearer was redacted, not dropped silently');
});

test('a dry run does not print the bearer either', () => {
  const run = runHarness(['--dry-run'], LEAKY_CASES);
  assert.equal(run.status, 0);
  assert.ok(!run.stdout.includes(SENTINEL));
  assert.match(run.stdout, /\[redacted\]/);
});

// A scored result with a run log, for the summary tests.
function resultOf({ skill = 'tracking', shouldTrigger = true, prompt, runs }) {
  const attemptLog = runs.map((r) => ({ ...attemptOf(r), invalidReason: r.invalidReason || null }));
  const valid = attemptLog.filter((a) => !a.invalidReason);
  const correct = valid.findIndex((a) => h.isCorrect({ skill, shouldTrigger, ...a }));
  const invalid = valid.length === 0;
  const last = invalid ? attemptLog[attemptLog.length - 1] : valid[correct === -1 ? valid.length - 1 : correct];
  return { skill, shouldTrigger, prompt, ...last, attempts: invalid ? 0 : correct === -1 ? valid.length : correct + 1, invalid, attemptLog };
}

const OPTS = { model: 'claude-opus-5-5', effort: 'medium', attempts: 3 };
const CTX = { sha: 'abcdef1234567890', runUrl: 'https://github.com/goshippo/ai/actions/runs/42' };

test('pass@1 counts the prompts whose first valid run was already correct', () => {
  const results = [
    resultOf({ prompt: 'first try', runs: [{ activated: 'tracking' }] }),
    resultOf({ prompt: 'second try', runs: [{}, { activated: 'tracking' }] }),
    resultOf({ prompt: 'after an invalid run', runs: [{ isError: true, invalidReason: 'claude-cli returned an error result' }, { activated: 'tracking' }] }),
    resultOf({ prompt: 'never', runs: [{}, {}, {}] }),
  ];
  const s = h.score(results);
  assert.equal(s.pass, 3);
  assert.equal(s.firstAttemptPass, 2, 'the invalid run does not count as the first attempt');
  assert.equal(s.total, 4);
});

test('the summary lists each prompt that needs a look once, with every run', () => {
  const results = [
    resultOf({ prompt: 'Passed first time', runs: [{ activated: 'tracking' }] }),
    resultOf({ prompt: 'Passed on the second try', runs: [{}, { activated: 'tracking' }] }),
    resultOf({ prompt: 'Failed every time', runs: [{ response: 'no' }, { mcpDirect: 'mcp__plugin_shippo_shippo-mcp__shippo_list_tools' }, { otherSkill: 'dataviz' }] }),
  ];
  const md = h.formatMarkdown(h.score(results), results, OPTS, CTX);
  const count = (s) => md.split(s).length - 1;
  assert.equal(count('Failed every time'), 2, 'once in the summary line and once in the full prompt');
  assert.equal(count('Passed on the second try'), 2);
  assert.equal(count('Passed first time'), 0, 'a prompt that passed first time is not listed');
  assert.match(md, /called `mcp__plugin_shippo_shippo-mcp__shippo_list_tools` directly/);
  assert.match(md, /loaded `dataviz`, which is not one of this plugin's skills/);
  assert.match(md, /First-attempt pass \(pass@1\) \| 1\/3/);
});

test('model responses are cut to 600 characters', () => {
  const long = 'x'.repeat(5000);
  const results = [resultOf({ prompt: 'Long answer', runs: [{ response: long }, { response: long }, { response: long }] })];
  const md = h.formatMarkdown(h.score(results), results, OPTS, CTX);
  const fenced = md.split('```')[1];
  assert.ok(fenced.trim().length <= 600, `excerpt was ${fenced.trim().length} characters`);
});

test('the summary stays under 60,000 characters and points to the artifact for the rest', () => {
  const results = Array.from({ length: 200 }, (_, i) => resultOf({
    prompt: `Prompt number ${i} that failed`, runs: [1, 2, 3].map(() => ({ response: 'y'.repeat(1200), tools: ['ToolSearch', 'Read'] })),
  }));
  const md = h.formatMarkdown(h.score(results), results, OPTS, CTX);
  assert.ok(md.length <= 60000, `summary is ${md.length} characters`);
  assert.match(md, /more prompt\(s\) not shown here/);
  assert.match(md, /skill-eval-results artifact/);
});

test('the summary names the head commit and links the run', () => {
  const results = [resultOf({ prompt: 'p', runs: [{ activated: 'tracking' }] })];
  const md = h.formatMarkdown(h.score(results), results, OPTS, CTX);
  assert.match(md, /head `abcdef1`/);
  assert.match(md, /\[run\]\(https:\/\/github\.com\/goshippo\/ai\/actions\/runs\/42\)/);
  const not = h.formatNotScored('the Shippo connector was not usable', 'details', OPTS, CTX);
  assert.match(not, /Not scored: the Shippo connector was not usable/);
  assert.match(not, /head `abcdef1`/);
});

test('exit 3 replaces an older summary with a not-scored one', () => {
  const run = runHarness(['--mcp', 'real', '--mcp-url', 'https://mcp.example.test', '--stagger-ms', '0', '--timeout', '30'], LEAKY_CASES, {
    env: { FAKE_MCP_STATUS: 'Failed to connect', EVAL_HEAD_SHA: 'feedface00112233' },
    seed: { 'eval-summary.md': '## old\n### PASS from an older commit\n' },
  });
  assert.equal(run.status, 3);
  assert.ok(!run.summary.includes('older commit'), 'the old summary is gone');
  assert.match(run.summary, /Not scored: the Shippo connector was not usable/);
  assert.match(run.summary, /head `feedfac`/);
});

test('a crash still replaces the summary', () => {
  const emptyPlugin = fs.mkdtempSync(path.join(os.tmpdir(), 'no-plugin-'));
  try {
    const run = runHarness(['--plugin-dir', emptyPlugin], LEAKY_CASES, { seed: { 'eval-summary.md': '### PASS from an older commit\n' } });
    assert.equal(run.status, 2);
    assert.ok(!run.summary.includes('older commit'));
    assert.match(run.summary, /Not scored: the harness stopped with an error/);
  } finally {
    fs.rmSync(emptyPlugin, { recursive: true, force: true });
  }
});

test('--help prints the whole docblock, including the flags and exit codes at the end', () => {
  const res = spawnSync(process.execPath, [SCRIPT, '--help'], { encoding: 'utf8' });
  assert.equal(res.status, 0);
  for (const flag of ['--tests', '--mcp-url', '--stagger-ms', 'Exit codes:', 'Every run is hermetic']) {
    assert.ok(res.stdout.includes(flag), `--help is missing ${flag}`);
  }
  assert.ok(!/^\s*\*/m.test(res.stdout), 'comment markers are stripped');
});

test('with --effort set, the runs do not get CLAUDE_CODE_EFFORT_LEVEL, which would override it', () => {
  const env = { CLAUDE_CODE_EFFORT_LEVEL: 'high', ANTHROPIC_API_KEY: 'k', OTHER: '1' };
  assert.deepEqual(h.childEnv({ effort: 'medium' }, env), { ANTHROPIC_API_KEY: 'k', OTHER: '1' });
  assert.deepEqual(h.childEnv({}, env), env, 'without --effort the environment is left alone');
  assert.deepEqual(h.childEnv({ noApiKey: true }, env), { CLAUDE_CODE_EFFORT_LEVEL: 'high', OTHER: '1' });
});

// The write tool, as the plugin's connector names it.
const WRITE = 'mcp__plugin_shippo_shippo-mcp__shippo_write_execute_tool';
const REAL = ['--mcp', 'real', '--mcp-url', 'https://mcp.example.test', '--stagger-ms', '0'];

test("every call to the connector's write tool is recorded, whatever came before it", () => {
  // After a skill already loaded, so it is not the run's direct connector call.
  const a = { blocks: new Map(), activated: null };
  skillCall(a, 'shippo:tracking');
  h.processLine(ev({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_w', name: WRITE, input: {} } }), a);
  assert.equal(a.activated, 'tracking');
  assert.ok(!a.mcpDirect);
  assert.deepEqual(a.writeTools, [WRITE]);
  // From a full assistant message, under another server's prefix that the
  // connector-tool pattern does not cover.
  const other = 'mcp__claude_ai_Shippo__shippo_write_execute_tool';
  const b = { blocks: new Map(), activated: null };
  h.processLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_x', name: other, input: {} }] } }), b);
  assert.deepEqual(b.writeTools, [other]);
  // The read tool is a direct call, not a write.
  const read = 'mcp__plugin_shippo_shippo-mcp__shippo_read_execute_tool';
  const c = { blocks: new Map(), activated: null };
  h.processLine(ev({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_r', name: read, input: {} } }), c);
  assert.equal(c.mcpDirect, read);
  assert.equal(c.writeTools, undefined);
  assert.equal(h.isWriteTool('mcp__shippo-mcp__shippo_write_execute_tool'), true);
  assert.equal(h.isWriteTool('mcp__x__shippo_write_execute_tool_v2'), false);
});

test('a write tool call stops the eval with exit 4 and names the prompt and the tool', async () => {
  const opts = scripted([{ mcpDirect: WRITE, tools: ['ToolSearch', WRITE], writeTools: [WRITE], sawResult: false, signal: 'SIGKILL' }]);
  const c = { skill: 'label-purchase', shouldTrigger: true, prompt: 'Buy a USPS label for this parcel' };
  await assert.rejects(h.runOneWithRetry(c, opts, '[t]'), (err) => err.exitCode === 4 && err.message.includes(WRITE) && /a model reached for a write/.test(err.message));
  assert.equal(opts.writeCalls.length, 1);
  assert.equal(opts.writeCalls[0].prompt, c.prompt);
  assert.deepEqual(opts.writeCalls[0].tools, [WRITE]);
  const md = h.formatWriteStop(opts.writeCalls, OPTS, CTX);
  // Said plainly: a model reached for a write.
  assert.match(md, /^### .*Stopped: a model reached for a write$/m, 'the heading says it');
  assert.match(md, /the model called the Shippo connector's write tool/);
  assert.ok(md.includes(c.prompt));
  assert.ok(md.includes(`\`${WRITE}\``));
  assert.match(md, /head `abcdef1`/);
});

test('a write tool call stops the other workers too', async () => {
  let runs = 0;
  const opts = {
    attempts: 3, staggerMs: 0, concurrency: 1, log: () => {},
    runner: async (tc) => { runs++; return attemptOf(tc.prompt === 'buy' ? { mcpDirect: WRITE, tools: [WRITE], writeTools: [WRITE] } : {}); },
  };
  const cases = [{ skill: 'tracking', shouldTrigger: false, prompt: 'buy' }, { skill: 'tracking', shouldTrigger: false, prompt: 'later' }];
  await assert.rejects(h.runAll(cases, opts), (err) => err.exitCode === 4);
  assert.equal(runs, 1, 'nothing ran after the write call');
});

// End to end: the fake claude starts a call to FAKE_TOOL and only answers 20 s
// later, so a run the harness did not stop takes 20 s.
function timedRun(args, cases, opts) {
  const t0 = Date.now();
  const run = runHarness(args, cases, opts);
  return { ...run, ms: Date.now() - t0 };
}

test("end to end: a write tool call ends the run at once and the eval with exit 4", () => {
  const prompt = 'What is a good name for a cat?';
  const run = timedRun([...REAL], [{ skill: 'tracking', should_trigger: false, prompts: [prompt] }], {
    env: { FAKE_TOOL: WRITE, EVAL_HEAD_SHA: 'c0ffee0123456789' },
    seed: { 'eval-summary.md': '### PASS from an older commit\n' },
  });
  assert.ok(run.ms < FAKE_TOOL_WAIT_MS / 2, `the run was not stopped (${run.ms} ms)`);
  assert.equal(run.status, 4, run.stderr);
  assert.ok(!run.summary.includes('older commit'));
  assert.match(run.summary, /Stopped: a model reached for a write/);
  assert.match(run.stderr, /a model reached for a write/, 'the CI log says it too');
  assert.ok(run.summary.includes(prompt));
  assert.ok(run.summary.includes(WRITE));
  assert.match(run.summary, /head `c0ffee0`/);
  const doc = JSON.parse(run.results);
  assert.equal(doc.write_tool_calls[0].prompt, prompt);
  assert.deepEqual(doc.write_tool_calls[0].write_tools, [WRITE]);
});

test('end to end: the write tripwire does not depend on the server name', () => {
  const other = 'mcp__claude_ai_Shippo__shippo_write_execute_tool';
  const run = timedRun([...REAL], [{ skill: 'tracking', should_trigger: false, prompts: ['Buy a label'] }], { env: { FAKE_TOOL: other } });
  assert.ok(run.ms < FAKE_TOOL_WAIT_MS / 2, `the run was not stopped (${run.ms} ms)`);
  assert.equal(run.status, 4, run.stderr);
  assert.ok(run.summary.includes(other));
});

// Layer 1: the kill fires when a connector call starts, before its input is
// even streamed.
test('end to end: a run is stopped when a Shippo connector call starts', () => {
  const tool = 'mcp__plugin_shippo_shippo-mcp__shippo_list_tools';
  const run = timedRun([...REAL, '--attempts', '1'], [{ skill: 'tracking', should_trigger: false, prompts: ['Explain TCP'] }], { env: { FAKE_TOOL: tool } });
  assert.ok(run.ms < FAKE_TOOL_WAIT_MS / 2, `the run was not stopped (${run.ms} ms)`);
  const r = JSON.parse(run.results).prompts[0].runs[0];
  assert.equal(r.mcp_direct, tool);
  assert.equal(r.signal, 'SIGTERM');
  assert.equal(run.status, 1, 'a should-not-trigger prompt that calls the connector fails');
});

// Layer 2, the harness side: what every run is started with.
test('end to end: every run denies permission prompts, skips user and local settings, and starts in an empty folder', () => {
  const argsFile = path.join(os.tmpdir(), `fake-claude-args-${process.pid}-${Date.now()}.jsonl`);
  try {
    runHarness([...REAL, '--attempts', '1'], [{ skill: 'tracking', should_trigger: false, prompts: ['Explain TCP'] }], { env: { FAKE_ARGS_FILE: argsFile } });
    const p = fs.readFileSync(argsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((c) => c.args.includes('-p'));
    const flag = (name) => p.args[p.args.indexOf(name) + 1];
    assert.equal(flag('--permission-prompts'), 'none');
    assert.equal(flag('--permission-mode'), 'manual');
    assert.equal(flag('--setting-sources'), 'project');
    for (const f of ['--allowedTools', '--allowed-tools', '--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', '--permission-prompt-tool', '--settings', '--mcp-config']) {
      assert.ok(!p.args.includes(f), `runs must not pass ${f}`);
    }
    assert.deepEqual(p.cwdEntries, [], 'no project settings: the working folder is empty');
  } finally {
    fs.rmSync(argsFile, { force: true });
  }
});
