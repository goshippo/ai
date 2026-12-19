#!/usr/bin/env node
/**
 * Skill-triggering evaluation harness.
 *
 * Reads test cases from tests/skill-triggering.json and, for each prompt,
 * invokes `claude -p --plugin-dir <temp copy of ./providers/claude/plugin>
 *   --output-format=stream-json --include-partial-messages "<prompt>"`,
 * parses the streaming JSON output to detect which of the plugin's skills (if
 * any) was activated, and aggregates pass/fail. The skill list is read from the
 * plugin's skills/<name>/SKILL.md folders, so a new skill needs no registration.
 *
 * Outputs: eval-summary.md (the job summary and PR comment) and
 * eval-results.json (every run of every prompt), both in the working directory.
 *
 * Reliability: skill triggering is mildly nondeterministic, so a prompt that
 * fails on its first attempt is retried (up to --attempts total) and passes if
 * ANY attempt is correct. Only failing prompts are retried, so the common case
 * (a prompt that passes first try) still runs once and the suite stays fast.
 * This makes a single run reliable enough to gate on, while a genuinely-broken
 * skill still fails every attempt and is caught.
 *
 * Modeled on Anthropic's skill-creator plugin run_eval.py, same idea: watch
 * `content_block_start` for tool_use blocks named "Skill", accumulate JSON
 * deltas until the skill identifier appears, fall back to inspecting the full
 * assistant message tool_use input for the skill_name field.
 *
 * Exit codes:
 *   0  pass rate >= PASS_THRESHOLD and false-positive rate <= FP_THRESHOLD
 *   1  a threshold was missed
 *   2  harness problem: more than 5% of runs were invalid (a CLI error result,
 *      a timeout, a spawn error, or an exit without a result), or a crash
 *   3  the Shippo connector was not usable (real mode): the pre-flight check
 *      failed, or 3 runs in a row did not have it connected; nothing was scored
 *   4  a model reached for a write: a run called the Shippo connector's write tool
 *      (shippo_write_execute_tool, from any MCP server). That run is killed at once
 *      and the eval stops. This outranks every other result; the summary says so
 *      and lists each such prompt and tool.
 * An invalid run is run again without using up an attempt, at most twice per
 * prompt; a prompt whose runs stay invalid is left out of the score.
 *
 * Flags:
 *   --tests <path>        path to test cases JSON (default: tests/skill-triggering.json)
 *   --plugin-dir <path>   plugin dir (default: ./providers/claude/plugin)
 *   --timeout <seconds>   per-prompt timeout (default: 30)
 *   --concurrency <n>     parallel workers (default: 4)
 *   --attempts <n>        max attempts per prompt, retried only on failure,
 *                         pass if any is correct (default: 3; set 1 to disable)
 *   --limit <n>           run only first N prompts (smoke test)
 *   --dry-run             print plan, don't invoke claude
 *   --json                emit machine-readable JSON to stdout (instead of human summary)
 *   --no-api-key          strip ANTHROPIC_API_KEY from the spawn env, forcing
 *                         claude-cli to use OAuth subscription auth. Use this
 *                         when running locally if your ANTHROPIC_API_KEY env
 *                         var is stale/invalid (CI should leave this off and
 *                         pass a valid key via secrets).
 *   --model <model-id>    pin a specific model (e.g. claude-opus-5-5). Without
 *                         this flag, claude-cli picks its default (Opus for
 *                         OAuth/Pro+Max, Sonnet for API-key). Pin it in CI to
 *                         keep eval results reproducible across auth modes.
 *   --effort <level>      pass --effort to claude-cli (low|medium|high|xhigh|max).
 *                         Without it the CLI's per-model default applies. With it,
 *                         CLAUDE_CODE_EFFORT_LEVEL (which outranks --effort) is
 *                         left out of the runs' environment. CI pins medium.
 *   --mcp <mode>          how the plugin's Shippo connector is wired (default: auto):
 *                           real  connect to --mcp-url with a static bearer from the
 *                                 SHIPPO_MCP_EVAL_BEARER env var, as a signed-in user
 *                                 would be. Before any model call, `claude mcp get`
 *                                 must report the connector connected (else exit 3),
 *                                 and every run's init event must show it connected
 *                                 (else the run is invalid; 3 in a row: exit 3).
 *                           none  no connector at all (skills only)
 *                           auto  real when SHIPPO_MCP_EVAL_BEARER is set, else none
 *   --mcp-url <url>       connector URL for --mcp real (default: https://mcp.shippodev.com)
 *   --stagger-ms <ms>     minimum gap between session starts (default: 2500 in real
 *                         mode, 750 otherwise). Every session opens the connector,
 *                         and its host rate-limits new connections per address.
 *
 * Every run is hermetic: claude-cli runs in an empty temp directory with a temp
 * copy of the plugin, so the model cannot read this repo (including the expected
 * answers in tests/skill-triggering.json). Tools never execute: runs use
 * --permission-prompts none (anything that needs permission is denied), and the
 * child is killed the moment a skill activates or a Shippo connector call starts.
 */

'use strict';

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PASS_THRESHOLD = 0.80;   // overall correctness
const FP_THRESHOLD = 0.20;     // false-positive rate ceiling
const INVALID_SHARE_LIMIT = 0.05; // more invalid attempts than this: exit 2, the numbers are unreliable
const MAX_INVALID_RETRIES = 2;    // extra runs per prompt after invalid runs, before it is left unscored
const CONNECTOR_INVALID_LIMIT = 3; // real mode: this many runs in a row without a connected connector: exit 3
// Minimum gap between session starts. Every session opens the connector, and
// its host rate-limits new connections per address, so real mode spaces them
// further apart.
const REAL_STAGGER_MS = 2500;
const DEFAULT_STAGGER_MS = 750;
const EXCERPT_CHARS = 600;     // model response shown per prompt in the summary
const SUMMARY_CAP = 60000;     // characters; GitHub rejects comment bodies over 65,536
const BEARER_ENV = 'SHIPPO_MCP_EVAL_BEARER';
const DEFAULT_MCP_URL = 'https://mcp.shippodev.com';
const DEFAULT_PLUGIN_DIR = path.join(__dirname, '..', 'providers', 'claude', 'plugin');
const DEFAULT_TESTS = path.join(__dirname, '..', 'tests', 'skill-triggering.json');
// A direct call to a Shippo connector tool (mcp__plugin_shippo_shippo-mcp__* when the
// connector comes from the plugin, mcp__shippo-mcp__* otherwise).
const SHIPPO_MCP_TOOL = /^mcp__(plugin_[^_]+_)?shippo[^_]*__/i;
// The connector's write tool. Nothing the eval runs may buy or change anything in
// the account, so a call to it, from any MCP server, stops the eval (exit 4).
const WRITE_TOOL = 'shippo_write_execute_tool';

// The plugin's skills: every skills/<name>/ folder that holds a SKILL.md (the
// shared skills/shippo/references folder has none). Read at runtime from the
// plugin under test, so a new skill is never missing from the eval.
function readSkillNames(pluginDir) {
  const dir = path.join(pluginDir, 'skills');
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(dir, e.name, 'SKILL.md')))
    .map((e) => e.name)
    .sort();
}

// The plugin's name, which Claude Code uses as the namespace of its skills
// ("shippo:tracking").
function readPluginName(pluginDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(pluginDir, '.claude-plugin', 'plugin.json'), 'utf8')).name || 'shippo';
  } catch {
    return 'shippo';
  }
}

const SKILL_NAMES = new Set(readSkillNames(DEFAULT_PLUGIN_DIR));
let PLUGIN_NAME = readPluginName(DEFAULT_PLUGIN_DIR);

// --plugin-dir can point at another copy of the plugin; use its skills instead.
function useSkillsFrom(pluginDir) {
  SKILL_NAMES.clear();
  for (const name of readSkillNames(pluginDir)) SKILL_NAMES.add(name);
  PLUGIN_NAME = readPluginName(pluginDir);
}

function parseArgs(argv) {
  const args = {
    tests: DEFAULT_TESTS,
    pluginDir: DEFAULT_PLUGIN_DIR,
    timeout: 30,
    concurrency: 4,
    limit: null,
    dryRun: false,
    json: false,
    noApiKey: false,
    model: null,
    attempts: 3,
    effort: null,
    mcp: 'auto',
    mcpUrl: DEFAULT_MCP_URL,
    staggerMs: null, // resolveStaggerMs picks the default once the mode is known
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--tests') args.tests = argv[++i];
    else if (a === '--plugin-dir') args.pluginDir = argv[++i];
    else if (a === '--timeout') args.timeout = Number(argv[++i]);
    else if (a === '--concurrency') args.concurrency = Number(argv[++i]);
    else if (a === '--limit') args.limit = Number(argv[++i]);
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--json') args.json = true;
    else if (a === '--no-api-key') args.noApiKey = true;
    else if (a === '--model') args.model = argv[++i];
    else if (a === '--attempts') args.attempts = Math.max(1, Number(argv[++i]));
    else if (a === '--effort') args.effort = argv[++i];
    else if (a === '--mcp') args.mcp = argv[++i];
    else if (a === '--mcp-url') args.mcpUrl = argv[++i];
    else if (a === '--stagger-ms') args.staggerMs = Math.max(0, Number(argv[++i]));
    else if (a === '-h' || a === '--help') { printHelp(); process.exit(0); }
    else { printErr(`unknown flag: ${a}`); process.exit(2); }
  }
  return args;
}

// --help: the whole leading docblock, without the comment markers.
function printHelp() {
  const src = fs.readFileSync(__filename, 'utf8');
  const start = src.indexOf('/**');
  const end = src.indexOf('*/', start);
  printOut(src.slice(start + 3, end).split('\n').map((l) => l.replace(/^\s*\* ?/, '')).join('\n').trim());
}

// The bearer must never appear in anything the harness writes: the summary
// (job summary and PR comment), the results JSON, stdout or the log. GitHub
// masks secrets in the job log only, not in comments or artifacts, and a run's
// output can echo text the harness did not write (a model response, CLI
// stderr). Values shorter than 8 characters are not redacted, so a test value
// cannot blank out ordinary words.
function makeRedactor(secret) {
  if (typeof secret !== 'string' || secret.length < 8) return (text) => text;
  const forms = [...new Set([secret, JSON.stringify(secret).slice(1, -1)])];
  return (text) => {
    let s = String(text);
    for (const f of forms) s = s.split(f).join('[redacted]');
    return s;
  };
}

const redact = makeRedactor(process.env[BEARER_ENV]);
function printOut(text) { process.stdout.write(redact(text) + '\n'); }
function printErr(text) { process.stderr.write(redact(text) + '\n'); }
function writeOut(file, text) { fs.writeFileSync(file, redact(text)); }
function appendOut(file, text) { fs.appendFileSync(file, redact(text)); }

// --stagger-ms when given, else REAL_STAGGER_MS in real mode and
// DEFAULT_STAGGER_MS otherwise.
function resolveStaggerMs(staggerMs, mode) {
  if (staggerMs !== null && staggerMs !== undefined) return staggerMs;
  return mode === 'real' ? REAL_STAGGER_MS : DEFAULT_STAGGER_MS;
}

function resolveMcpMode(mcp, env = process.env) {
  if (mcp === 'auto') return env[BEARER_ENV] ? 'real' : 'none';
  if (mcp === 'real') {
    // exit 3, the connector code: a missing secret is a connector problem, not a crash.
    if (!env[BEARER_ENV]) throw Object.assign(new Error(`--mcp real needs the ${BEARER_ENV} environment variable`), { exitCode: 3 });
    return 'real';
  }
  if (mcp === 'none') return 'none';
  throw new Error(`--mcp must be auto, real or none (got ${mcp})`);
}

// A throwaway copy of the plugin plus an empty working directory, so each run is
// hermetic and the connector is wired the way this eval chooses instead of the
// hosted OAuth sign-in CI can never complete. In real mode the header holds the
// env var NAME, not its value: claude-cli expands ${VAR} in a plugin's .mcp.json
// headers at connect time, so the token never touches disk, and a static
// Authorization header turns off the OAuth fallback, so a bad token fails loudly.
function prepareRunEnv(opts, env = process.env) {
  const mode = resolveMcpMode(opts.mcp, env);
  const srcDir = path.resolve(opts.pluginDir);
  const original = JSON.parse(fs.readFileSync(path.join(srcDir, '.mcp.json'), 'utf8'));
  const serverName = Object.keys(original.mcpServers || {})[0] || 'shippo-mcp';
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-eval-'));
  const pluginDir = path.join(root, 'plugin');
  fs.cpSync(srcDir, pluginDir, { recursive: true });
  const mcpJson = path.join(pluginDir, '.mcp.json');
  if (mode === 'real') {
    const server = { type: 'http', url: opts.mcpUrl, headers: { Authorization: 'Bearer ${' + BEARER_ENV + '}' } };
    fs.writeFileSync(mcpJson, JSON.stringify({ mcpServers: { [serverName]: server } }, null, 2) + '\n');
  } else {
    fs.rmSync(mcpJson, { force: true });
  }
  const cwd = path.join(root, 'work');
  fs.mkdirSync(cwd);
  return { root, pluginDir, cwd, mode, serverName, pluginName: readPluginName(srcDir), mcpUrl: mode === 'real' ? opts.mcpUrl : null };
}

function cleanupRunEnv(runEnv) {
  if (runEnv && runEnv.root) {
    try { fs.rmSync(runEnv.root, { recursive: true, force: true }); } catch {}
  }
}

// The Shippo connector's status from an init event's mcp_servers list. Plugin
// servers are reported as plugin:<plugin>:<server>.
function connectorStatus(mcpServers, serverName) {
  const s = (mcpServers || []).find((m) => m.name === serverName || String(m.name).endsWith(`:${serverName}`));
  return s ? s.status : 'absent';
}

// Per-run gate for real mode: only a connected connector gives the model the
// tools a signed-in user has. Anything else, 'pending' included (the session
// started before the connector was up, so the model had no Shippo tools),
// makes the run invalid.
function connectorVerdict(status) {
  return status === 'connected' ? 'ok' : 'invalid';
}

// Reads claude-cli's own report on the plugin's connector, from `claude mcp
// get` or `claude mcp list`, both of which health-check without a model call:
//   mcp get:   "plugin:shippo:shippo-mcp:" then an indented "Status: ... Connected"
//              (and an "Issue: ..." line when it fails)
//   mcp list:  "plugin:shippo:shippo-mcp: <url> (HTTP) - ... Connected"
// Returns { status: connected | needs-auth | pending | failed | absent, detail }.
function parseConnectorCheck(output, pluginName, serverName) {
  const name = `plugin:${pluginName}:${serverName}:`;
  const lines = String(output || '').split(/\r?\n/);
  const at = lines.findIndex((l) => l.trim().startsWith(name));
  if (at === -1) return { status: 'absent', detail: `${name.slice(0, -1)} is not configured` };
  let text = lines[at].trim().slice(name.length).trim();
  let detail = '';
  if (!text) {
    // mcp get: the status is on the indented lines below the name.
    for (const l of lines.slice(at + 1)) {
      if (l.trim() && !/^\s/.test(l)) break;
      const m = l.match(/^\s*(Status|Issue):\s*(.*)$/);
      if (m && m[1] === 'Status') text = m[2];
      if (m && m[1] === 'Issue') detail = m[2];
    }
  } else {
    // mcp list: the status follows the transport, as in "(HTTP) - ...".
    const m = text.match(/\((?:HTTP|SSE|stdio|WS)\)\s+-\s+(.*)$/i);
    if (m) text = m[1];
  }
  const s = text.toLowerCase();
  let status = 'failed';
  if (/\bconnected\b/.test(s) && !/fail|not connected/.test(s)) status = 'connected';
  else if (/needs auth|authenticat/.test(s)) status = 'needs-auth';
  else if (/pending|not checked|connecting/.test(s)) status = 'pending';
  return { status, detail: [text, detail].filter(Boolean).join(' ') };
}

// Before any model call: ask claude-cli whether the plugin's connector connects
// with the bearer. `mcp get <name>` health-checks only that server (`mcp list`
// would also check every MCP server on a developer's machine).
function checkConnector(runEnv, spawnSyncImpl = spawnSync) {
  const name = `plugin:${runEnv.pluginName}:${runEnv.serverName}`;
  const res = spawnSyncImpl('claude', ['--setting-sources', 'project', '--plugin-dir', runEnv.pluginDir, 'mcp', 'get', name], {
    cwd: runEnv.cwd, env: process.env, encoding: 'utf8', timeout: 90000,
  });
  if (res.error) return { status: 'failed', detail: `could not run claude mcp get: ${res.error.message}` };
  return parseConnectorCheck(`${res.stdout || ''}\n${res.stderr || ''}`, runEnv.pluginName, runEnv.serverName);
}

// Reads the cases file and checks its shape, so a typo in a skill name or in
// should_trigger fails loudly instead of quietly scoring the wrong thing.
function loadCases(file) {
  const abs = path.resolve(file);
  const groups = JSON.parse(fs.readFileSync(abs, 'utf8'));
  if (!Array.isArray(groups)) throw new Error(`${file}: expected a JSON array of groups`);
  const cases = [];
  groups.forEach((g, i) => {
    const where = `${file}: group ${i + 1}`;
    if (!g || typeof g !== 'object') throw new Error(`${where}: expected an object`);
    if (!SKILL_NAMES.has(g.skill)) {
      throw new Error(`${where}: unknown skill "${g.skill}" (the plugin's skills: ${[...SKILL_NAMES].join(', ')})`);
    }
    if (typeof g.should_trigger !== 'boolean') {
      throw new Error(`${where} (${g.skill}): should_trigger must be true or false`);
    }
    if (!Array.isArray(g.prompts) || g.prompts.length === 0 || g.prompts.some((p) => typeof p !== 'string' || !p.trim())) {
      throw new Error(`${where} (${g.skill}): prompts must be a non-empty list of non-empty strings`);
    }
    for (const prompt of g.prompts) {
      cases.push({ skill: g.skill, shouldTrigger: g.should_trigger, prompt });
    }
  });
  return cases;
}

/**
 * Detect which of the plugin's skills (if any) was activated in a single stream-json line.
 * The harness accumulates JSON-input deltas across lines per content_block_index,
 * and also handles full tool_use blocks emitted as part of complete assistant messages.
 *
 * State machine kept on the caller via `state`:
 *   { activated: string|null, blocks: Map<index, { name, jsonBuf }> }
 */
// "shippo:rate-shopping" -> { ns: 'shippo', bare: 'rate-shopping' };
// "dataviz" -> { ns: null, bare: 'dataviz' }. A leading "/" (slash-command
// form) is ignored.
function splitSkillName(name) {
  const s = String(name).replace(/^\//, '');
  const i = s.indexOf(':');
  return i === -1 ? { ns: null, bare: s } : { ns: s.slice(0, i), bare: s.slice(i + 1) };
}

// The bare name when `name` is one of this plugin's skills (bare, or in this
// plugin's namespace), else null. Another plugin's skill of the same bare name
// ("other:tracking") is not ours.
function pluginSkill(name) {
  if (typeof name !== 'string' || !name) return null;
  const { ns, bare } = splitSkillName(name);
  return (ns === null || ns === PLUGIN_NAME) && SKILL_NAMES.has(bare) ? bare : null;
}

// Only the Skill tool (or a tool named after one of the plugin's skills) can
// activate a skill. Every other tool's input is ignored: with a signed-in
// connector, a call such as shippo_list_tools({"query": "tracking"}) must not
// count as loading tracking.
function isSkillTool(name) {
  return name === 'Skill' || pluginSkill(name || '') !== null;
}

function isShippoMcpTool(name) {
  return SHIPPO_MCP_TOOL.test(name || '');
}

// The write tool under any server's prefix: the plugin's connector, or another
// Shippo MCP server (a claude.ai connector, a developer's own) that the
// SHIPPO_MCP_TOOL pattern does not cover.
function isWriteTool(name) {
  const s = String(name || '');
  return s === WRITE_TOOL || s.endsWith(`__${WRITE_TOOL}`);
}

function processLine(rawLine, state) {
  const line = rawLine.trim();
  if (!line) return;
  let evt;
  try { evt = JSON.parse(line); } catch { return; }

  // Diagnostic: capture the model + tools list from the init event. Lets us
  // tell whether the Skill tool was actually loaded for this invocation
  // (debugging plugin-load issues across CI vs local).
  if (evt.type === 'system' && evt.subtype === 'init') {
    state.model = evt.model || null;
    state.cliVersion = evt.claude_code_version || null;
    state.toolNames = Array.isArray(evt.tools) ? evt.tools.slice() : [];
    state.toolsCount = state.toolNames.length;
    state.hasSkillTool = state.toolNames.includes('Skill');
    state.mcpServers = Array.isArray(evt.mcp_servers)
      ? evt.mcp_servers.map((m) => ({ name: m.name, status: m.status }))
      : [];
    return;
  }

  // Capture the terminal result so we can tell a real triggering miss apart from
  // a CLI/auth FAILURE. An invalid ANTHROPIC_API_KEY makes every run
  // is_error=true with no skill firing, which previously masqueraded as a skill
  // regression for weeks. A run that errors or ends without a result is invalid,
  // not a miss and not a pass (see attemptInvalidReason).
  if (evt.type === 'result') {
    state.sawResult = true;
    state.isError = evt.is_error === true;
    if (typeof evt.result === 'string') state.resultText = evt.result;
    return;
  }

  // Path A: --include-partial-messages stream events
  if (evt.type === 'stream_event' && evt.event) {
    const e = evt.event;
    if (e.type === 'content_block_start' && e.content_block && e.content_block.type === 'tool_use') {
      const idx = e.index;
      const name = e.content_block.name || '';
      noteTool(state, e.content_block.id, name);
      if (isShippoMcpTool(name)) {
        // The model went straight to the connector. Record the first such call;
        // the caller stops the run before it can execute.
        if (!state.activated) state.mcpDirect ||= name;
        return;
      }
      if (!isSkillTool(name)) return;
      // Some Claude builds use a generic "Skill" tool whose input is { skill_name: "..." };
      // others may name the tool after the skill itself.
      const direct = pluginSkill(name);
      if (direct) activate(state, direct, { tool: name, field: null, value: name });
      state.blocks.set(idx, { name, jsonBuf: '' });
      checkInputForSkill(e.content_block.input, state, name);
      return;
    }
    if (e.type === 'content_block_delta' && e.delta && e.delta.type === 'input_json_delta') {
      // Only Skill blocks are tracked. Their input is read once it is complete
      // (content_block_stop): a substring scan could match a skill name that
      // appears anywhere in the input, not only in the skill field.
      const block = state.blocks.get(e.index);
      if (block) block.jsonBuf += e.delta.partial_json || '';
      return;
    }
    if (e.type === 'content_block_stop') {
      const block = state.blocks.get(e.index);
      if (block && block.jsonBuf) {
        try {
          checkInputForSkill(JSON.parse(block.jsonBuf), state, block.name);
        } catch { /* partial, ignore */ }
      }
      return;
    }
  }

  // Path B: full assistant message, fallback when partials weren't enough
  if (evt.type === 'assistant' && evt.message && Array.isArray(evt.message.content)) {
    for (const c of evt.message.content) {
      if (c.type === 'text' && typeof c.text === 'string') state.text = (state.text || '') + c.text;
      if (c.type !== 'tool_use') continue;
      noteTool(state, c.id, c.name || '');
      if (isShippoMcpTool(c.name)) { if (!state.activated) state.mcpDirect ||= c.name; continue; }
      if (!isSkillTool(c.name)) continue;
      const direct = pluginSkill(c.name || '');
      if (direct) { activate(state, direct, { tool: c.name, field: null, value: c.name }); continue; }
      checkInputForSkill(c.input, state, c.name);
    }
  }
}

// Every tool the run called, in order. The partial stream and the full
// assistant message both carry each tool_use, so a call is listed once per id.
// Any call to the write tool is also kept in writeTools, whatever came before it
// (it need not be the run's first connector call), for the exit 4 tripwire.
function noteTool(state, id, name) {
  const ids = state.toolIds || (state.toolIds = new Set());
  const list = state.tools || (state.tools = []);
  if (id) {
    if (ids.has(id)) return;
    ids.add(id);
  }
  list.push(name);
  if (isWriteTool(name)) {
    const w = state.writeTools || (state.writeTools = []);
    if (!w.includes(name)) w.push(name);
  }
}

// The first of the plugin's skills to load decides the run; `source` records
// which tool call and input field loaded it.
function activate(state, skill, source) {
  if (state.activated) return;
  state.activated = skill;
  state.activationSource = source;
}

// The skill a Skill tool call names. One of the plugin's skills activates; any
// other skill (another plugin's, or one bundled with Claude Code) is recorded as
// otherSkill and does not count.
function checkInputForSkill(input, state, toolName = 'Skill') {
  if (!input || typeof input !== 'object') return;
  for (const field of ['skill', 'skill_name', 'name', 'command']) {
    const v = input[field];
    if (typeof v !== 'string' || !v) continue;
    const mine = pluginSkill(v);
    if (mine) activate(state, mine, { tool: toolName, field, value: v });
    else if (!state.activated) state.otherSkill ||= v;
    return;
  }
}

function runOne(testCase, opts) {
  return new Promise((resolve) => {
    const args = [
      '-p', testCase.prompt,
      '--plugin-dir', opts.runEnv ? opts.runEnv.pluginDir : opts.pluginDir,
      // Anything that would need permission is denied, so no tool can execute
      // (the Skill tool_use is still visible in the stream, which is all we score).
      '--permission-prompts', 'none',
      '--permission-mode', 'manual',
      // Ignore user and local settings, so no allow rule from the machine can let
      // a tool run. The temp working directory has no project settings either.
      '--setting-sources', 'project',
      '--output-format', 'stream-json',
      '--include-partial-messages',
      '--verbose',
      // NO --permission-mode plan. Plan mode makes the model PLAN the task
      // (ToolSearch / AskUserQuestion / ExitPlanMode) instead of activating the
      // workflow Skill, which collapses "do"-skill activation: measured 25% in
      // plan vs 98% in default mode across the 40 should-trigger prompts. The
      // eval was scoring plan-mode behavior, not skill triggering. Read-only
      // safety still holds: we early-exit on activation below (the child is
      // killed the instant a Skill fires, before any downstream tool runs), and
      // --permission-prompts none denies every tool that needs permission.
    ];
    if (opts.model) args.push('--model', opts.model);
    if (opts.effort) args.push('--effort', opts.effort);
    // In none mode, also ignore any other MCP configuration on the machine.
    if (opts.runEnv && opts.runEnv.mode === 'none') args.push('--strict-mcp-config');
    const spawnEnv = childEnv(opts);
    const cwd = opts.runEnv ? opts.runEnv.cwd : undefined;
    const started = Date.now();
    const child = spawn('claude', args, { stdio: ['ignore', 'pipe', 'pipe'], env: spawnEnv, cwd });
    activeChildren.add(child);
    const state = { activated: null, mcpDirect: null, otherSkill: null, blocks: new Map(), model: null, cliVersion: null, toolsCount: 0, hasSkillTool: false, mcpServers: [], isError: false, text: '', resultText: '' };
    let stderrBuf = '';
    let buf = '';
    let timedOut = false;
    let spawnError = null;

    const killTimer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch {}
    }, opts.timeout * 1000);

    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        processLine(line, state);
        if (state.writeTools) {
          // The connector's write tool: kill at once, with no chance to shut
          // down cleanly. runOneWithRetry then stops the eval with exit 4.
          try { child.kill('SIGKILL'); } catch {}
        } else if (state.activated || state.mcpDirect) {
          // Early-exit: a skill activated, or the model called the connector
          // directly; either decides the run, and nothing executes after it.
          try { child.kill('SIGTERM'); } catch {}
        }
      }
    });
    child.stderr.on('data', (c) => { stderrBuf += c.toString('utf8'); });

    child.on('close', (code, signal) => {
      clearTimeout(killTimer);
      activeChildren.delete(child);
      if (buf.trim()) processLine(buf, state);
      resolve(attemptRecord(state, { exitCode: code, signal, timedOut, error: spawnError, stderr: stderrBuf, durationMs: Date.now() - started }));
    });
    child.on('error', (err) => {
      clearTimeout(killTimer);
      activeChildren.delete(child);
      spawnError = err.message;
      resolve(attemptRecord(state, { error: err.message, durationMs: Date.now() - started }));
    });
  });
}

// The environment each claude-cli run gets. CLAUDE_CODE_EFFORT_LEVEL outranks
// --effort, so when --effort is given the runs do not get it and the pinned
// effort holds.
function childEnv(opts, env = process.env) {
  const out = { ...env };
  if (opts.noApiKey) delete out.ANTHROPIC_API_KEY;
  if (opts.effort) delete out.CLAUDE_CODE_EFFORT_LEVEL;
  return out;
}

// What one run of one prompt produced. runOneWithRetry keeps every one of these.
function attemptRecord(state, extra) {
  return {
    activated: state.activated || null,
    activationSource: state.activationSource || null,
    mcpDirect: state.mcpDirect || null,
    otherSkill: state.otherSkill || null,
    tools: state.tools || [],
    writeTools: state.writeTools || [],
    isError: Boolean(state.isError),
    sawResult: Boolean(state.sawResult),
    timedOut: Boolean(extra.timedOut),
    exitCode: extra.exitCode === undefined ? null : extra.exitCode,
    signal: extra.signal || null,
    error: extra.error || null,
    durationMs: extra.durationMs || 0,
    stderr: (extra.stderr || '').slice(0, 500),
    response: (state.resultText || state.text || '').trim().slice(0, 1200),
    diag: {
      model: state.model || null,
      cliVersion: state.cliVersion || null,
      toolsCount: state.toolsCount || 0,
      toolNames: state.toolNames || [],
      hasSkillTool: Boolean(state.hasSkillTool),
      mcpServers: state.mcpServers || [],
    },
  };
}

// Why a run cannot be scored, or null when it can. In real mode the connector
// must have been connected for this run, or the model did not see what a
// signed-in user sees. A run we stopped on a decision (a skill loaded, or a
// direct connector call) is valid. Otherwise a spawn error, a CLI error result
// (for example a bad ANTHROPIC_API_KEY), a timeout, or an exit without a result
// means the model never answered, so the run says nothing about skill
// triggering: before, a should-NOT-trigger prompt counted such a run as a pass.
function attemptInvalidReason(a, opts = {}) {
  if (a.error) return `spawn error: ${a.error}`;
  if (opts.runEnv && opts.runEnv.mode === 'real') {
    const status = connectorStatus(a.diag && a.diag.mcpServers, opts.runEnv.serverName);
    if (connectorVerdict(status) !== 'ok') return `connector ${status}`;
  }
  if (a.activated || a.mcpDirect) return null;
  if (a.timedOut) return 'timed out';
  if (a.isError) return 'claude-cli returned an error result';
  if (!a.sawResult) return `ended without a result (exit ${a.exitCode === null ? '?' : a.exitCode}${a.signal ? `, ${a.signal}` : ''})`;
  return null;
}

// A result is "correct" iff a should-trigger prompt activated its skill, or a
// should-NOT-trigger prompt neither loaded one of the plugin's skills nor
// called the Shippo connector directly.
function isCorrect(r) {
  return r.shouldTrigger ? r.activated === r.skill : (!r.activated && !r.mcpDirect);
}

// Spaces session starts at least opts.staggerMs apart across all workers.
let nextStartAt = 0;
async function startGate(opts) {
  const gap = opts.staggerMs || 0;
  if (!gap) return;
  const now = Date.now();
  const at = Math.max(now, nextStartAt);
  nextStartAt = at + gap;
  if (at > now) await new Promise((r) => setTimeout(r, at - now));
}

function progress(opts, text) {
  if (opts.log) opts.log(text);
  else printErr(text);
}

// Real mode: CONNECTOR_INVALID_LIMIT runs in a row without a connected
// connector (counted across workers, in the order they finish) stop the eval
// with exit 3; a valid run resets the count.
function trackConnector(a, opts) {
  const t = opts.connectorStreak || (opts.connectorStreak = { count: 0 });
  if (a.invalidReason && a.invalidReason.startsWith('connector ')) {
    t.count++;
    if (t.count >= CONNECTOR_INVALID_LIMIT) {
      throw Object.assign(new Error(
        `the Shippo connector was not connected in ${t.count} runs in a row (last: ${a.invalidReason}). `
        + `Check the ${BEARER_ENV} secret and ${opts.runEnv ? opts.runEnv.mcpUrl : 'the connector URL'}; nothing was scored.`,
      ), { exitCode: 3 });
    }
  } else if (!a.invalidReason) {
    t.count = 0;
  }
}

// A run called the connector's write tool: keep it for the summary and stop the
// eval (exit 4), whatever else happened in the run or the eval.
function writeToolStop(testCase, a, run, opts) {
  const call = {
    skill: testCase.skill,
    shouldTrigger: testCase.shouldTrigger,
    prompt: testCase.prompt,
    run,
    tools: a.writeTools.slice(),
    calledTools: (a.tools || []).slice(),
  };
  (opts.writeCalls || (opts.writeCalls = [])).push(call);
  return writeToolError(call);
}

function writeToolError(call) {
  return Object.assign(new Error(
    `a model reached for a write: it called the Shippo connector's write tool (${call.tools.join(', ')}) for the ${call.skill} prompt "${excerpt(call.prompt, 80)}"; the eval stopped (exit 4)`,
  ), { exitCode: 4 });
}

// Child processes still running, so an aborted eval can stop them.
const activeChildren = new Set();
function stopActiveChildren() {
  for (const child of activeChildren) {
    try { child.kill('SIGTERM'); } catch {}
  }
}

// Retry-on-fail with best-of-N. A prompt that is correct on its first attempt
// runs exactly once, so the suite stays fast; only failing prompts are retried,
// up to opts.attempts total, and the prompt passes if ANY attempt is correct.
// This absorbs single-run LLM nondeterminism (a prompt that wobble-fails once
// gets rescued) while still failing prompts that are consistently wrong, which
// is what makes the eval reliable enough to gate on.
//
// An invalid run (see attemptInvalidReason) is run again without using up an
// attempt, at most MAX_INVALID_RETRIES times per prompt; past that the prompt is
// marked invalid and left out of the score. Every run is kept in attemptLog.
async function runOneWithRetry(testCase, opts, label) {
  const run = opts.runner || runOne;
  const maxAttempts = Math.max(1, opts.attempts || 1);
  const attemptLog = [];
  let attempt = 0;
  let invalidRuns = 0;
  let last = null;
  while (attempt < maxAttempts) {
    if (opts.aborted) throw opts.aborted;
    await startGate(opts);
    if (opts.aborted) throw opts.aborted;
    const a = await run(testCase, opts);
    a.invalidReason = attemptInvalidReason(a, opts);
    attemptLog.push(a);
    // Checked first, valid run or not: a write tool call outranks everything.
    if (a.writeTools && a.writeTools.length) throw writeToolStop(testCase, a, attemptLog.length, opts);
    trackConnector(a, opts);
    if (a.invalidReason) {
      invalidRuns++;
      if (invalidRuns > MAX_INVALID_RETRIES) {
        progress(opts, `       ${label} not scored: ${invalidRuns} invalid runs (last: ${a.invalidReason})`);
        return { ...testCase, ...a, attempts: attempt, invalid: true, attemptLog };
      }
      progress(opts, `       ${label} invalid run (${a.invalidReason}); running it again without using an attempt`);
      continue;
    }
    attempt++;
    last = a;
    if (isCorrect({ ...testCase, ...a })) return { ...testCase, ...a, attempts: attempt, invalid: false, attemptLog };
    if (testCase.shouldTrigger && !a.activated) {
      // Surface the init-event diagnostic when activation failed, to make
      // plugin-load issues visible in CI logs.
      progress(opts, `       ↳ diag: model=${a.diag.model || '?'} tools=${a.diag.toolsCount} skill_tool=${a.diag.hasSkillTool ? 'yes' : 'NO'} called=${a.tools.join(',') || '(none)'}`);
    }
    if (attempt < maxAttempts) {
      progress(opts, `       ${label} retry ${attempt + 1}/${maxAttempts} (attempt ${attempt} ${testCase.shouldTrigger ? 'did not activate' : 'false-activated'})`);
    }
  }
  return { ...testCase, ...last, attempts: maxAttempts, invalid: false, attemptLog };
}

async function runAll(cases, opts) {
  const results = [];
  let cursor = 0;
  async function worker() {
    while (cursor < cases.length && !opts.aborted) {
      const i = cursor++;
      const c = cases[i];
      const label = `[${i + 1}/${cases.length}]`;
      progress(opts, `${label} ${c.skill} (${c.shouldTrigger ? '+' : '-'}): ${c.prompt.slice(0, 60)}`);
      const r = await runOneWithRetry(c, opts, label);
      results[i] = r;
    }
  }
  const workers = Array.from({ length: Math.max(1, opts.concurrency || 1) }, () => worker().catch((err) => {
    // The first fatal error (e.g. the connector streak) stops every worker.
    if (!opts.aborted) {
      opts.aborted = err;
      stopActiveChildren();
    }
  }));
  await Promise.all(workers);
  if (opts.aborted) throw opts.aborted;
  return results;
}

function score(results) {
  // Each scored result -> pass iff isCorrect:
  //   shouldTrigger=true  : activated === expected skill
  //   shouldTrigger=false : no skill of the plugin and no direct connector call
  // Prompts left invalid after their retries are not scored; their runs still
  // count toward the invalid share, which decides exit 2.
  const scored = results.filter((r) => r && !r.invalid);
  const runs = results.flatMap((r) => (r && r.attemptLog) || []);
  const invalidAttempts = runs.filter((a) => a.invalidReason).length;
  let pass = 0;
  const perSkill = new Map();
  let fpDenominator = 0, fpCount = 0;

  for (const r of scored) {
    const correct = isCorrect(r);
    if (correct) pass++;
    if (!r.shouldTrigger) {
      fpDenominator++;
      if (!correct) fpCount++;
    }
    let s = perSkill.get(r.skill);
    if (!s) { s = { pos: 0, posPass: 0, neg: 0, negPass: 0, fpInto: 0 }; perSkill.set(r.skill, s); }
    if (r.shouldTrigger) { s.pos++; if (correct) s.posPass++; }
    else { s.neg++; if (correct) s.negPass++; }
    // Track which skill mis-fired (false-positive INTO this skill)
    if (!r.shouldTrigger && r.activated && SKILL_NAMES.has(r.activated)) {
      const ts = perSkill.get(r.activated) || { pos: 0, posPass: 0, neg: 0, negPass: 0, fpInto: 0 };
      ts.fpInto++;
      perSkill.set(r.activated, ts);
    }
  }
  const invalidShare = runs.length ? invalidAttempts / runs.length : 0;
  // pass@1: the prompt's first valid run was already correct (no retry needed).
  const firstAttemptPass = scored.filter((r) => {
    const first = (r.attemptLog || []).find((a) => !a.invalidReason);
    return first ? isCorrect({ ...r, ...first }) : (r.attempts || 1) === 1 && isCorrect(r);
  }).length;
  return {
    total: scored.length,
    prompts: results.length,
    notScored: results.length - scored.length,
    pass,
    passRate: scored.length ? pass / scored.length : 0,
    firstAttemptPass,
    firstAttemptRate: scored.length ? firstAttemptPass / scored.length : 0,
    fpRate: fpDenominator ? fpCount / fpDenominator : 0,
    attempts: runs.length,
    invalidAttempts,
    invalidShare,
    tooManyInvalid: invalidShare > INVALID_SHARE_LIMIT,
    perSkill: Object.fromEntries(perSkill),
  };
}

function formatHuman(summary, results) {
  const lines = [];
  lines.push('=== Skill Triggering Eval ===');
  lines.push(`Total:      ${summary.total}`);
  lines.push(`Pass:       ${summary.pass} (${(summary.passRate * 100).toFixed(1)}%)`);
  lines.push(`Pass@1:     ${summary.firstAttemptPass} (${(summary.firstAttemptRate * 100).toFixed(1)}%, first attempt, report only)`);
  lines.push(`FP rate:    ${(summary.fpRate * 100).toFixed(1)}% (should-NOT-trigger that did)`);
  lines.push('');
  lines.push('Per-skill (trigger-rate / FP-into):');
  for (const [skill, s] of Object.entries(summary.perSkill)) {
    const tr = s.pos ? (s.posPass / s.pos * 100).toFixed(0) : '--';
    lines.push(`  ${skill.padEnd(24)} trigger=${tr}% (${s.posPass}/${s.pos})  FP-into=${s.fpInto}`);
  }
  const fails = results.filter((r) => !r.invalid && !isCorrect(r));
  if (fails.length) {
    lines.push('');
    lines.push('Failures:');
    for (const f of fails) {
      const want = f.shouldTrigger ? f.skill : '(none)';
      const got = f.activated || (f.mcpDirect ? `direct call to ${f.mcpDirect}` : '(none)');
      lines.push(`  [${f.skill}] want=${want} got=${got}  "${f.prompt.slice(0, 70)}"`);
    }
  }
  const notScored = results.filter((r) => r.invalid);
  if (notScored.length) {
    lines.push('');
    lines.push('Not scored (invalid runs):');
    for (const r of notScored) lines.push(`  [${r.skill}] ${r.invalidReason}  "${r.prompt.slice(0, 70)}"`);
  }
  lines.push('');
  lines.push(`Invalid attempts: ${summary.invalidAttempts}/${summary.attempts} (limit ${(INVALID_SHARE_LIMIT * 100).toFixed(0)}%)`);
  return lines.join('\n');
}

// One line saying how the connector was wired and what the runs actually saw.
function connectorLine(results, opts) {
  const env = opts.runEnv;
  if (!env) return '';
  const runs = results.flatMap((r) => (r && r.attemptLog) || [r]).filter(Boolean);
  const counts = {};
  for (const a of runs) {
    const st = connectorStatus(a.diag && a.diag.mcpServers, env.serverName);
    counts[st] = (counts[st] || 0) + 1;
  }
  const seen = Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ');
  const cli = (runs.find((a) => a.diag && a.diag.cliVersion) || { diag: {} }).diag.cliVersion || '?';
  const where = env.mode === 'real' ? `real, ${env.mcpUrl}` : 'none (skills only)';
  const direct = runs.filter((a) => a.mcpDirect).length;
  const other = runs.filter((a) => !a.activated && a.otherSkill).length;
  return `**Connector:** ${where} · status per run: ${seen} · direct connector calls before any skill: ${direct} · runs that loaded only another plugin's skill: ${other} · claude-cli ${cli} · effort ${opts.effort || 'CLI default'}`;
}

// GitHub-flavored Markdown summary for the Actions job summary + PR comment.
function mdCell(s) { return String(s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' '); }

// The commit and the run the summary belongs to. EVAL_HEAD_SHA is the PR's head
// commit (GITHUB_SHA is the merge commit on pull_request events).
function runContext(env = process.env) {
  const sha = env.EVAL_HEAD_SHA || env.GITHUB_SHA || '';
  const runUrl = env.GITHUB_SERVER_URL && env.GITHUB_REPOSITORY && env.GITHUB_RUN_ID
    ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
    : '';
  return { sha, runUrl };
}

function excerpt(text, max = EXCERPT_CHARS) {
  const s = String(text || '').trim();
  return s.length > max ? `${s.slice(0, max - 3)}...` : s;
}

function summaryFooter(opts, ctx, prompts) {
  const parts = [`model \`${opts.model || 'default'}\``, `effort \`${opts.effort || 'CLI default'}\``, `up to ${opts.attempts || 1} attempts (retried on fail)`];
  if (prompts !== undefined) parts.push(`${prompts} prompts`);
  if (ctx.sha) parts.push(`head \`${ctx.sha.slice(0, 7)}\``);
  if (ctx.runUrl) parts.push(`[run](${ctx.runUrl})`);
  return `<sub>${parts.join(' · ')}</sub>`;
}

// What one run did, in a few words.
function runOutcome(a) {
  if (a.invalidReason) return `invalid (${a.invalidReason})`;
  if (a.activated) return `loaded \`${a.activated}\``;
  if (a.mcpDirect) return `called \`${a.mcpDirect}\` directly`;
  if (a.otherSkill) return `loaded \`${a.otherSkill}\`, which is not one of this plugin's skills`;
  return 'no skill';
}

// One block per prompt that needs a look: failed, not scored, or passed only
// after a retry. Each prompt appears once, with every run of it.
function promptDetail(r, opts) {
  const runs = r.attemptLog && r.attemptLog.length ? r.attemptLog : [r];
  const icon = r.invalid ? '⚠️' : isCorrect(r) ? '🔁' : '❌';
  const exp = r.shouldTrigger ? `\`${r.skill}\`` : '_(none, should NOT trigger)_';
  const verdict = r.invalid ? `not scored (${r.invalidReason})`
    : isCorrect(r) ? `passed on attempt ${r.attempts}` : `failed after ${r.attempts} attempt(s)`;
  const d = [];
  d.push(`<details><summary>${icon} <code>${r.skill}</code> : ${mdCell(r.prompt.slice(0, 80))}</summary>`);
  d.push('');
  d.push(`> ${r.prompt.replace(/\r?\n/g, ' ')}`);
  d.push('');
  d.push(`**Expected:** ${exp} &nbsp; **Result:** ${verdict}`);
  d.push('');
  runs.forEach((a, i) => {
    const called = a.tools && a.tools.length ? ` (tools called: ${a.tools.map((t) => `\`${t}\``).join(', ')})` : '';
    d.push(`${i + 1}. ${runOutcome(a)}${called}`);
  });
  const last = runs[runs.length - 1];
  if (last.diag) {
    const st = opts.runEnv && opts.runEnv.mode === 'real' ? ` · connector: ${connectorStatus(last.diag.mcpServers, opts.runEnv.serverName)}` : '';
    d.push('');
    d.push(`<sub>model \`${last.diag.model || '?'}\` · tools loaded: ${last.diag.toolsCount} · Skill tool present: ${last.diag.hasSkillTool ? 'yes' : 'NO'}${st}</sub>`);
  }
  // The most recent run that said something; a run stopped on a skill often says nothing.
  const said = [...runs].reverse().find((a) => a.response && a.response.trim());
  d.push('');
  d.push(said ? `**Model response (run ${runs.indexOf(said) + 1}):**` : '**Model response:**');
  d.push('');
  d.push('```');
  d.push(said ? excerpt(said.response).replace(/```/g, "'''") : '(no assistant text emitted)');
  d.push('```');
  d.push('');
  d.push('</details>');
  d.push('');
  return d.join('\n');
}

// The PR comment and job summary. Prompts that need a look are listed once
// each; the whole text stays under SUMMARY_CAP (GitHub rejects comments over
// 65,536 characters, which would fail the job), dropping detail blocks past the
// cap with a pointer to the results artifact.
function formatMarkdown(summary, results, opts, ctx = runContext()) {
  const ok = summary.passRate >= PASS_THRESHOLD && summary.fpRate <= FP_THRESHOLD;
  const pct = (x) => `${(x * 100).toFixed(1)}%`;
  const L = [];
  L.push('## 🎯 Skill-triggering eval');
  L.push('');
  const verdict = summary.tooManyInvalid ? '⚠️ NOT RELIABLE' : ok ? '✅ PASS' : '❌ FAIL';
  L.push(`### ${verdict} &nbsp; ${pct(summary.passRate)} pass &nbsp;·&nbsp; ${pct(summary.fpRate)} false-positive`);
  L.push('');
  L.push('| Metric | Result | Threshold |');
  L.push('|---|---|---|');
  L.push(`| Pass rate | **${summary.pass}/${summary.total}** (${pct(summary.passRate)}) | ≥ ${(PASS_THRESHOLD * 100).toFixed(0)}% |`);
  L.push(`| First-attempt pass (pass@1) | ${summary.firstAttemptPass}/${summary.total} (${pct(summary.firstAttemptRate)}) | report only |`);
  L.push(`| False-positive rate | ${pct(summary.fpRate)} | ≤ ${(FP_THRESHOLD * 100).toFixed(0)}% |`);
  L.push(`| Invalid attempts | ${summary.invalidAttempts}/${summary.attempts} | ≤ ${(INVALID_SHARE_LIMIT * 100).toFixed(0)}% |`);
  L.push('');
  if (summary.tooManyInvalid) {
    L.push(`> **Not reliable:** ${summary.invalidAttempts} of ${summary.attempts} attempts were invalid (CLI error, timeout, or no result), more than ${(INVALID_SHARE_LIMIT * 100).toFixed(0)}%. This is a harness or auth problem, not a skill regression; the check fails with exit 2.`);
    L.push('');
  }
  L.push(connectorLine(results, opts));
  L.push('');
  L.push('| Skill | Should trigger | Should NOT trigger |');
  L.push('|---|---|---|');
  for (const [skill, s] of Object.entries(summary.perSkill)) {
    const pos = s.pos ? `${s.posPass}/${s.pos} ${s.posPass === s.pos ? '✅' : '⚠️'}` : 'n/a';
    const neg = s.neg ? `${s.negPass}/${s.neg} ${s.negPass === s.neg ? '✅' : '⚠️'}` : 'n/a';
    L.push(`| \`${skill}\` | ${pos} | ${neg} |`);
  }
  L.push('');
  const first = results.flatMap((r) => (r && r.attemptLog) || []).find((a) => a.diag && a.diag.toolNames && a.diag.toolNames.length);
  if (first) {
    const servers = (first.diag.mcpServers || []).map((m) => `\`${m.name}\`: ${m.status}`).join(', ') || 'none';
    L.push(`<details><summary>Session setup (first run's init event): ${first.diag.toolNames.length} tools; MCP servers: ${mdCell(servers)}</summary>`);
    L.push('');
    L.push(first.diag.toolNames.map((t) => `\`${t}\``).join(', '));
    L.push('');
    L.push('</details>');
    L.push('');
  }

  const failed = results.filter((r) => !r.invalid && !isCorrect(r));
  const notScored = results.filter((r) => r.invalid);
  const rescued = results.filter((r) => !r.invalid && isCorrect(r) && (r.attempts || 1) > 1);
  const listed = [...failed, ...notScored, ...rescued];
  const head = L.join('\n') + '\n';
  const foot = summaryFooter(opts, ctx, summary.prompts);
  if (!listed.length) return head + foot;

  let body = `<details open><summary>${failed.length} failed (❌), ${notScored.length} not scored (⚠️), ${rescued.length} passed after a retry (🔁): each prompt once, with every run</summary>\n\n`;
  const close = '</details>\n\n';
  const reserve = head.length + close.length + foot.length + 300;
  let shown = 0;
  for (const r of listed) {
    const block = promptDetail(r, opts);
    if (reserve + body.length + block.length > SUMMARY_CAP) break;
    body += block;
    shown++;
  }
  if (shown < listed.length) {
    body += `_${listed.length - shown} more prompt(s) not shown here to keep this comment under GitHub's size limit; the run's skill-eval-results artifact has every run._\n\n`;
  }
  return head + body + close + foot;
}

// The summary when nothing was scored: the connector check failed (exit 3) or
// the harness stopped with an error. Written over any older summary, so the PR
// comment never keeps showing a previous commit's result.
function formatNotScored(reason, detail, opts, ctx = runContext()) {
  return [
    '## 🎯 Skill-triggering eval',
    '',
    `### ❌ Not scored: ${reason}`,
    '',
    detail,
    '',
    summaryFooter(opts || {}, ctx),
    '',
  ].join('\n');
}

// Exit 4: a run called the connector's write tool. Lists every such run.
function formatWriteStop(calls, opts, ctx = runContext()) {
  const L = [
    '## 🎯 Skill-triggering eval',
    '',
    '### ❌ Stopped: a model reached for a write',
    '',
    "In the runs below, the model called the Shippo connector's write tool (`shippo_write_execute_tool`), which can buy labels and change the account. "
      + 'The eval must never do that, so one such call fails the whole eval (exit 4). '
      + 'The run was killed when the call began, and every run denies permission prompts, so the call should not have executed. '
      + "Check the eval account's recent activity to be sure.",
    '',
    '| Skill | Should trigger | Prompt | Write tool called | Run |',
    '|---|---|---|---|---|',
  ];
  for (const c of calls) {
    L.push(`| \`${c.skill}\` | ${c.shouldTrigger ? 'yes' : 'no'} | ${mdCell(excerpt(c.prompt, 300))} | ${c.tools.map((t) => `\`${t}\``).join(', ')} | ${c.run} |`);
  }
  L.push('');
  L.push(summaryFooter(opts || {}, ctx));
  L.push('');
  return L.join('\n');
}

// eval-results.json for exit 4: the runs that called the write tool, with every
// tool each one called, in order.
function writeStopDocument(calls, opts, ctx = runContext()) {
  return {
    version: 1,
    head_sha: ctx.sha || null,
    run_url: ctx.runUrl || null,
    model: opts.model || null,
    effort: opts.effort || null,
    stopped: "a model reached for a write: a run called the Shippo connector's write tool",
    write_tool_calls: calls.map((c) => ({
      skill: c.skill,
      should_trigger: c.shouldTrigger,
      prompt: c.prompt,
      run: c.run,
      write_tools: c.tools,
      tools: c.calledTools,
    })),
  };
}

// Every prompt and every run of it, for the results artifact: what activated
// and through which tool call, the tools called in order, the connector status,
// and why a run was invalid.
function resultsDocument(summary, results, opts, ctx = runContext()) {
  return {
    version: 1,
    head_sha: ctx.sha || null,
    run_url: ctx.runUrl || null,
    model: opts.model || null,
    effort: opts.effort || null,
    connector: opts.runEnv ? { mode: opts.runEnv.mode, url: opts.runEnv.mcpUrl, server: opts.runEnv.serverName } : null,
    summary,
    prompts: results.map((r) => ({
      skill: r.skill,
      should_trigger: r.shouldTrigger,
      prompt: r.prompt,
      scored: !r.invalid,
      correct: !r.invalid && isCorrect(r),
      attempts_used: r.attempts,
      runs: (r.attemptLog || []).map((a, i) => ({
        run: i + 1,
        activated: a.activated,
        activation_source: a.activationSource,
        mcp_direct: a.mcpDirect,
        other_skill: a.otherSkill,
        tools: a.tools,
        write_tools: a.writeTools || [],
        connector_status: opts.runEnv && opts.runEnv.mode === 'real' ? connectorStatus(a.diag && a.diag.mcpServers, opts.runEnv.serverName) : null,
        invalid_reason: a.invalidReason || null,
        is_error: a.isError,
        saw_result: a.sawResult,
        timed_out: a.timedOut,
        exit_code: a.exitCode,
        signal: a.signal,
        duration_ms: a.durationMs,
        response: a.response,
        stderr: a.stderr,
        init: a.diag,
      })),
    })),
  };
}

// Markdown summary: append to the Actions job summary if present, and always
// write the file the workflow posts as the sticky PR comment.
function writeSummary(md) {
  if (process.env.GITHUB_STEP_SUMMARY) {
    try { appendOut(process.env.GITHUB_STEP_SUMMARY, md + '\n'); } catch {}
  }
  try { writeOut('eval-summary.md', md + '\n'); } catch {}
}

let mainArgs = null; // for the crash summary

async function main() {
  const args = parseArgs(process.argv);
  mainArgs = args;
  if (path.resolve(args.pluginDir) !== path.resolve(DEFAULT_PLUGIN_DIR)) useSkillsFrom(args.pluginDir);
  let cases = loadCases(args.tests);
  if (args.limit) cases = cases.slice(0, args.limit);

  if (args.dryRun) {
    printOut(JSON.stringify({ planned: cases.length, sample: cases.slice(0, 3) }, null, 2));
    return 0;
  }

  args.runEnv = prepareRunEnv(args);
  args.staggerMs = resolveStaggerMs(args.staggerMs, args.runEnv.mode);
  if (args.effort && process.env.CLAUDE_CODE_EFFORT_LEVEL) {
    progress(args, `CLAUDE_CODE_EFFORT_LEVEL=${process.env.CLAUDE_CODE_EFFORT_LEVEL} would override --effort ${args.effort}; the runs do not get it.`);
  }
  let results;
  let failure = null;
  try {
    if (args.runEnv.mode === 'real') {
      // No model call: claude-cli health-checks the connector with the bearer.
      const pre = checkConnector(args.runEnv);
      progress(args, `connector ${args.runEnv.serverName} at ${args.runEnv.mcpUrl}: ${pre.status} (claude mcp get, before any model call)`);
      if (pre.status !== 'connected') {
        throw Object.assign(new Error(
          `the Shippo connector is not usable (${pre.status}${pre.detail ? `: ${pre.detail}` : ''}). `
          + `Check the ${BEARER_ENV} secret and ${args.runEnv.mcpUrl}; nothing was scored.`,
        ), { exitCode: 3 });
      }
    }
    results = await runAll(cases, args);
  } catch (err) {
    failure = err;
  } finally {
    cleanupRunEnv(args.runEnv);
  }
  if (args.writeCalls && args.writeCalls.length) {
    // The write tripwire outranks every other outcome, exit 3 included (a run
    // stopped by another worker's failure can still show a write call).
    writeSummary(formatWriteStop(args.writeCalls, args));
    try { writeOut('eval-results.json', JSON.stringify(writeStopDocument(args.writeCalls, args), null, 2) + '\n'); } catch {}
    const stop = failure && failure.exitCode === 4 ? failure : writeToolError(args.writeCalls[0]);
    stop.summaryWritten = true;
    throw stop;
  }
  if (failure) {
    if (failure.exitCode === 3) {
      // Say why on the PR instead of leaving a bare red check, and replace any
      // older summary so the comment cannot keep showing a previous result.
      writeSummary(formatNotScored('the Shippo connector was not usable', failure.message, args));
      failure.summaryWritten = true;
    }
    throw failure;
  }
  const summary = score(results);

  writeSummary(formatMarkdown(summary, results, args));
  const doc = resultsDocument(summary, results, args);
  try { writeOut('eval-results.json', JSON.stringify(doc, null, 2) + '\n'); } catch {}

  if (args.json) {
    printOut(JSON.stringify(doc, null, 2));
  } else {
    printOut(formatHuman(summary, results));
  }

  // Distinguish a HARNESS/AUTH failure from a real triggering miss. Runs that
  // never produced an answer (e.g. an invalid/expired ANTHROPIC_API_KEY makes
  // every run is_error) are invalid; past the limit the numbers above are
  // meaningless, not a skill regression, so the eval exits 2.
  if (summary.tooManyInvalid) {
    printErr(`\n!! ${summary.invalidAttempts}/${summary.attempts} attempts were invalid (more than ${(INVALID_SHARE_LIMIT * 100).toFixed(0)}%): a CLI error, a timeout, or a run that ended without a result. This is a harness/auth problem, NOT skill triggering. Check the ANTHROPIC_API_KEY secret and the claude CLI.`);
    return 2;
  }
  if (summary.invalidAttempts > 0) {
    printErr(`\nNote: ${summary.invalidAttempts}/${summary.attempts} attempts were invalid and were run again; ${summary.notScored} prompt(s) not scored.`);
  }

  const ok = summary.passRate >= PASS_THRESHOLD && summary.fpRate <= FP_THRESHOLD;
  if (!ok) {
    printErr(`\nFAIL: pass=${(summary.passRate * 100).toFixed(1)}% (need >=${PASS_THRESHOLD * 100}%)  fp=${(summary.fpRate * 100).toFixed(1)}% (need <=${FP_THRESHOLD * 100}%)`);
  }
  return ok ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => process.exit(code)).catch((err) => {
    printErr(err && err.exitCode ? `\n!! ${err.message}` : (err && err.stack) || String(err));
    if (!(err && err.summaryWritten)) {
      // A crash: still replace the summary, so the PR comment says so instead
      // of keeping an older commit's result.
      writeSummary(formatNotScored('the harness stopped with an error', `\`${mdCell(String((err && err.message) || err)).slice(0, 500)}\` (exit ${(err && err.exitCode) || 2}; see the run log)`, mainArgs || {}));
    }
    process.exit((err && err.exitCode) || 2);
  });
}

module.exports = {
  BEARER_ENV,
  INVALID_SHARE_LIMIT,
  MAX_INVALID_RETRIES,
  SKILL_NAMES,
  attemptInvalidReason,
  checkConnector,
  childEnv,
  cleanupRunEnv,
  connectorStatus,
  connectorVerdict,
  formatMarkdown,
  formatNotScored,
  formatWriteStop,
  isCorrect,
  isShippoMcpTool,
  isSkillTool,
  isWriteTool,
  loadCases,
  makeRedactor,
  parseConnectorCheck,
  prepareRunEnv,
  processLine,
  readSkillNames,
  resolveMcpMode,
  resolveStaggerMs,
  resultsDocument,
  runAll,
  runOneWithRetry,
  score,
};
