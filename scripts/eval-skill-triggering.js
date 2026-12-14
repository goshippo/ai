#!/usr/bin/env node
/**
 * Skill-triggering evaluation harness.
 *
 * Reads test cases from tests/skill-triggering.json and, for each prompt,
 * invokes `claude -p --plugin-dir ./providers/claude/plugin
 *   --output-format=stream-json --include-partial-messages "<prompt>"`,
 * parses the streaming JSON output to detect which (if any) of our 9 skills
 * was activated, and aggregates pass/fail.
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
 * Exit code: 0 if pass rate >= PASS_THRESHOLD AND false-positive rate <= FP_THRESHOLD,
 * else 1.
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
 *                         Without it the CLI's per-model default applies.
 *   --mcp <mode>          how the plugin's Shippo connector is wired (default: auto):
 *                           real  connect to --mcp-url with a static bearer from the
 *                                 SHIPPO_MCP_EVAL_BEARER env var, as a signed-in user
 *                                 would be. The first run is a smoke check: the eval
 *                                 stops (exit 3) if the connector is not usable.
 *                           none  no connector at all (skills only)
 *                           auto  real when SHIPPO_MCP_EVAL_BEARER is set, else none
 *   --mcp-url <url>       connector URL for --mcp real (default: https://mcp.shippodev.com)
 *   --stagger-ms <ms>     minimum gap between session starts (default: 750), so the
 *                         connector's rate limits are not hit
 *
 * Every run is hermetic: claude-cli runs in an empty temp directory with a temp
 * copy of the plugin, so the model cannot read this repo (including the expected
 * answers in tests/skill-triggering.json). Tools never execute: runs use
 * --permission-prompts none (anything that needs permission is denied) and the
 * child is killed the moment a skill activates.
 */

'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PASS_THRESHOLD = 0.80;   // overall correctness
const FP_THRESHOLD = 0.20;     // false-positive rate ceiling
const BEARER_ENV = 'SHIPPO_MCP_EVAL_BEARER';
const DEFAULT_MCP_URL = 'https://mcp.shippodev.com';
const DEFAULT_PLUGIN_DIR = path.join(__dirname, '..', 'providers', 'claude', 'plugin');
const DEFAULT_TESTS = path.join(__dirname, '..', 'tests', 'skill-triggering.json');
// A direct call to a Shippo connector tool (mcp__plugin_shippo_shippo-mcp__* when the
// connector comes from the plugin, mcp__shippo-mcp__* otherwise).
const SHIPPO_MCP_TOOL = /^mcp__(plugin_[^_]+_)?shippo[^_]*__/i;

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
    staggerMs: 750,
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
    else { console.error(`unknown flag: ${a}`); process.exit(2); }
  }
  return args;
}

function printHelp() {
  console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 30).join('\n').replace(/^\/\*\*?|\s*\*\/?$/gm, ''));
}

function resolveMcpMode(mcp, env = process.env) {
  if (mcp === 'auto') return env[BEARER_ENV] ? 'real' : 'none';
  if (mcp === 'real') {
    if (!env[BEARER_ENV]) throw new Error(`--mcp real needs the ${BEARER_ENV} environment variable`);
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
  return { root, pluginDir, cwd, mode, serverName, mcpUrl: mode === 'real' ? opts.mcpUrl : null };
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

// Smoke-check verdict for real mode: 'connected' is usable; 'needs-auth',
// 'failed' and 'absent' mean the eval would measure a broken connector, so it
// stops; anything else (e.g. 'pending') is reported and the run continues.
function smokeVerdict(status) {
  if (status === 'connected') return 'ok';
  if (status === 'needs-auth' || status === 'failed' || status === 'absent') return 'fatal';
  return 'warn';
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
 * Detect which of our 9 skills (if any) was activated in a single stream-json line.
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
    state.toolsCount = Array.isArray(evt.tools) ? evt.tools.length : 0;
    state.hasSkillTool = Array.isArray(evt.tools) && evt.tools.includes('Skill');
    state.mcpServers = Array.isArray(evt.mcp_servers)
      ? evt.mcp_servers.map((m) => ({ name: m.name, status: m.status }))
      : [];
    return;
  }

  // Capture the terminal result so we can tell a real triggering miss apart from
  // a CLI/auth FAILURE. An invalid ANTHROPIC_API_KEY makes every run
  // is_error=true with no skill firing, which previously masqueraded as a skill
  // regression for weeks. score()/main() surface this loudly.
  if (evt.type === 'result') {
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
      if (direct) state.activated ||= direct;
      state.blocks.set(idx, { name, jsonBuf: '' });
      checkInputForSkill(e.content_block.input, state);
      return;
    }
    if (e.type === 'content_block_delta' && e.delta && e.delta.type === 'input_json_delta') {
      const idx = e.index;
      const block = state.blocks.get(idx);
      if (!block) return;
      block.jsonBuf += e.delta.partial_json || '';
      // Cheap substring scan, definitive parse happens on stop.
      for (const s of SKILL_NAMES) {
        if (block.jsonBuf.includes(`"${s}"`)) { state.activated ||= s; return; }
      }
      return;
    }
    if (e.type === 'content_block_stop') {
      const idx = e.index;
      const block = state.blocks.get(idx);
      if (block && block.jsonBuf) {
        try {
          const input = JSON.parse(block.jsonBuf);
          checkInputForSkill(input, state);
        } catch { /* partial, ignore */ }
      }
      return;
    }
  }

  // Path B: full assistant message, fallback when partials weren't enough
  if (evt.type === 'assistant' && evt.message && Array.isArray(evt.message.content)) {
    for (const c of evt.message.content) {
      if (c.type === 'text' && typeof c.text === 'string') state.text += c.text;
      if (c.type !== 'tool_use') continue;
      if (isShippoMcpTool(c.name)) { if (!state.activated) state.mcpDirect ||= c.name; continue; }
      if (!isSkillTool(c.name)) continue;
      const direct = pluginSkill(c.name || '');
      if (direct) { state.activated ||= direct; continue; }
      checkInputForSkill(c.input, state);
    }
  }
}

// The skill a Skill tool call names. One of the plugin's skills activates; any
// other skill (another plugin's, or one bundled with Claude Code) is recorded as
// otherSkill and does not count.
function checkInputForSkill(input, state) {
  if (!input || typeof input !== 'object') return;
  for (const field of ['skill', 'skill_name', 'name', 'command']) {
    const v = input[field];
    if (typeof v !== 'string' || !v) continue;
    const mine = pluginSkill(v);
    if (mine) state.activated ||= mine;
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
    const spawnEnv = opts.noApiKey
      ? Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'ANTHROPIC_API_KEY'))
      : process.env;
    const cwd = opts.runEnv ? opts.runEnv.cwd : undefined;
    const child = spawn('claude', args, { stdio: ['ignore', 'pipe', 'pipe'], env: spawnEnv, cwd });
    const state = { activated: null, mcpDirect: null, otherSkill: null, blocks: new Map(), model: null, cliVersion: null, toolsCount: 0, hasSkillTool: false, mcpServers: [], isError: false, text: '', resultText: '' };
    let stderrBuf = '';
    let buf = '';

    const killTimer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
    }, opts.timeout * 1000);

    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        processLine(line, state);
        if (state.activated || state.mcpDirect) {
          // Early-exit: a skill activated, or the model called the connector
          // directly; either decides the run, and nothing executes after it.
          try { child.kill('SIGTERM'); } catch {}
        }
      }
    });
    child.stderr.on('data', (c) => { stderrBuf += c.toString('utf8'); });

    child.on('close', (code, signal) => {
      clearTimeout(killTimer);
      if (buf.trim()) processLine(buf, state);
      // Surface the init-event diagnostic when activation failed unexpectedly,
      // to make plugin-load issues visible in CI logs.
      const expectedToTrigger = testCase.shouldTrigger;
      if (expectedToTrigger && !state.activated) {
        process.stderr.write(
          `       ↳ diag: model=${state.model || '?'} tools=${state.toolsCount} skill_tool=${state.hasSkillTool ? 'yes' : 'NO'}\n`
        );
      }
      resolve({
        ...testCase,
        activated: state.activated,
        mcpDirect: state.mcpDirect,
        otherSkill: state.otherSkill,
        isError: state.isError,
        exitCode: code,
        signal,
        stderr: stderrBuf.slice(0, 500),
        response: (state.resultText || state.text || '').trim().slice(0, 1200),
        diag: { model: state.model, cliVersion: state.cliVersion, toolsCount: state.toolsCount, hasSkillTool: state.hasSkillTool, mcpServers: state.mcpServers },
      });
    });
    child.on('error', (err) => {
      clearTimeout(killTimer);
      resolve({ ...testCase, activated: null, error: err.message });
    });
  });
}

// A result is "correct" iff a should-trigger prompt activated its skill, or a
// should-NOT-trigger prompt activated nothing.
function isCorrect(r) {
  return r.shouldTrigger ? r.activated === r.skill : r.activated === null;
}

// Retry-on-fail with best-of-N. A prompt that is correct on its first attempt
// runs exactly once, so the suite stays fast; only failing prompts are retried,
// up to opts.attempts total, and the prompt passes if ANY attempt is correct.
// This absorbs single-run LLM nondeterminism (a prompt that wobble-fails once
// gets rescued) while still failing prompts that are consistently wrong, which
// is what makes the eval reliable enough to gate on.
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

async function runOneWithRetry(testCase, opts, label) {
  const maxAttempts = Math.max(1, opts.attempts || 1);
  let last = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    await startGate(opts);
    const r = await runOne(testCase, opts);
    if (isCorrect(r)) return { ...r, attempts: attempt };
    last = r;
    if (attempt < maxAttempts) {
      process.stderr.write(`       ${label} retry ${attempt + 1}/${maxAttempts} (attempt ${attempt} ${testCase.shouldTrigger ? 'did not activate' : 'false-activated'})\n`);
    }
  }
  return { ...last, attempts: maxAttempts };
}

async function runAll(cases, opts) {
  const results = [];
  let cursor = 0;
  // Smoke check: in real mode, run the first prompt alone and stop if the
  // connector is unusable, before spending the rest of the budget.
  if (opts.runEnv && opts.runEnv.mode === 'real' && cases.length) {
    const label = `[1/${cases.length}]`;
    process.stderr.write(`${label} ${cases[0].skill} (smoke check): ${cases[0].prompt.slice(0, 60)}\n`);
    results[0] = await runOneWithRetry(cases[0], opts, label);
    const status = connectorStatus(results[0].diag && results[0].diag.mcpServers, opts.runEnv.serverName);
    const verdict = smokeVerdict(status);
    process.stderr.write(`       connector ${opts.runEnv.serverName} at ${opts.runEnv.mcpUrl}: ${status}\n`);
    if (verdict === 'fatal') {
      const err = new Error(`Shippo connector not usable (status: ${status}). Check the ${BEARER_ENV} secret and ${opts.runEnv.mcpUrl}; nothing was scored.`);
      err.exitCode = 3;
      throw err;
    }
    cursor = 1;
  }
  async function worker() {
    while (cursor < cases.length) {
      const i = cursor++;
      const c = cases[i];
      const label = `[${i + 1}/${cases.length}]`;
      process.stderr.write(`${label} ${c.skill} (${c.shouldTrigger ? '+' : '-'}): ${c.prompt.slice(0, 60)}\n`);
      const r = await runOneWithRetry(c, opts, label);
      results[i] = r;
    }
  }
  const workers = Array.from({ length: opts.concurrency }, worker);
  await Promise.all(workers);
  return results;
}

function score(results) {
  // Each result -> pass iff:
  //   shouldTrigger=true  : activated === expected skill
  //   shouldTrigger=false : activated === null
  let pass = 0;
  const perSkill = new Map();
  let fpDenominator = 0, fpCount = 0;

  for (const r of results) {
    const correct = isCorrect(r);
    if (correct) pass++;
    if (!r.shouldTrigger) {
      fpDenominator++;
      if (r.activated !== null) fpCount++;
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
  return {
    total: results.length,
    pass,
    passRate: results.length ? pass / results.length : 0,
    fpRate: fpDenominator ? fpCount / fpDenominator : 0,
    perSkill: Object.fromEntries(perSkill),
  };
}

function formatHuman(summary, results) {
  const lines = [];
  lines.push('=== Skill Triggering Eval ===');
  lines.push(`Total:      ${summary.total}`);
  lines.push(`Pass:       ${summary.pass} (${(summary.passRate * 100).toFixed(1)}%)`);
  lines.push(`FP rate:    ${(summary.fpRate * 100).toFixed(1)}% (should-NOT-trigger that did)`);
  lines.push('');
  lines.push('Per-skill (trigger-rate / FP-into):');
  for (const [skill, s] of Object.entries(summary.perSkill)) {
    const tr = s.pos ? (s.posPass / s.pos * 100).toFixed(0) : '--';
    lines.push(`  ${skill.padEnd(24)} trigger=${tr}% (${s.posPass}/${s.pos})  FP-into=${s.fpInto}`);
  }
  const fails = results.filter((r) => (r.shouldTrigger ? r.activated !== r.skill : r.activated !== null));
  if (fails.length) {
    lines.push('');
    lines.push('Failures:');
    for (const f of fails) {
      const want = f.shouldTrigger ? f.skill : '(none)';
      lines.push(`  [${f.skill}] want=${want} got=${f.activated || '(none)'}  "${f.prompt.slice(0, 70)}"`);
    }
  }
  return lines.join('\n');
}

// One line saying how the connector was wired and what the runs actually saw.
function connectorLine(results, opts) {
  const env = opts.runEnv;
  if (!env) return '';
  const counts = {};
  for (const r of results) {
    const st = connectorStatus(r && r.diag && r.diag.mcpServers, env.serverName);
    counts[st] = (counts[st] || 0) + 1;
  }
  const seen = Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ');
  const cli = (results.find((r) => r && r.diag && r.diag.cliVersion) || { diag: {} }).diag.cliVersion || '?';
  const where = env.mode === 'real' ? `real, ${env.mcpUrl}` : 'none (skills only)';
  const direct = results.filter((r) => r && r.mcpDirect).length;
  return `**Connector:** ${where} · status per run: ${seen} · direct connector calls before any skill: ${direct} · claude-cli ${cli} · effort ${opts.effort || 'CLI default'}`;
}

// GitHub-flavored Markdown summary for the Actions job summary + PR comment.
function mdCell(s) { return String(s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' '); }

function formatMarkdown(summary, results, opts) {
  const ok = summary.passRate >= PASS_THRESHOLD && summary.fpRate <= FP_THRESHOLD;
  const L = [];
  L.push('## 🎯 Skill-triggering eval');
  L.push('');
  L.push(`### ${ok ? '✅ PASS' : '❌ FAIL'} &nbsp; ${(summary.passRate * 100).toFixed(1)}% pass &nbsp;·&nbsp; ${(summary.fpRate * 100).toFixed(1)}% false-positive`);
  L.push('');
  L.push(`| Metric | Result | Threshold |`);
  L.push(`|---|---|---|`);
  L.push(`| Pass rate | **${summary.pass}/${summary.total}** (${(summary.passRate * 100).toFixed(1)}%) | ≥ ${(PASS_THRESHOLD * 100).toFixed(0)}% |`);
  L.push(`| False-positive rate | ${(summary.fpRate * 100).toFixed(1)}% | ≤ ${(FP_THRESHOLD * 100).toFixed(0)}% |`);
  L.push('');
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

  // Per-prompt detail block: full prompt + the model's actual response, so a
  // miss can be diagnosed (why didn't the skill fire?). Used for failures and
  // for retried prompts.
  const detail = (r) => {
    const d = [];
    const got = r.activated ? `\`${r.activated}\``
      : r.mcpDirect ? `_(none: called \`${r.mcpDirect}\` directly)_`
        : r.otherSkill ? `_(none: loaded \`${r.otherSkill}\`, which is not one of this plugin's skills)_`
          : '_(none, no skill activated)_';
    const exp = r.shouldTrigger ? `\`${r.skill}\`` : '_(none, should NOT trigger)_';
    d.push(`> ${r.prompt.replace(/\r?\n/g, ' ')}`);
    d.push('');
    d.push(`**Expected:** ${exp} &nbsp; **Activated:** ${got} &nbsp; **Attempts:** ${r.attempts || 1}`);
    if (r.diag) d.push(`<sub>model \`${r.diag.model || '?'}\` · tools loaded: ${r.diag.toolsCount} · Skill tool present: ${r.diag.hasSkillTool ? 'yes' : 'NO'}</sub>`);
    d.push('');
    d.push('**Model response:**');
    d.push('');
    d.push('```');
    d.push(
      r.response && r.response.length
        ? r.response
        : r.activated
          ? `(activated ${r.activated}; the model called the skill with no preamble text)`
          : '(no assistant text emitted)',
    );
    d.push('```');
    return d.join('\n');
  };

  const retried = results.filter((r) => (r.attempts || 1) > 1);
  if (retried.length) {
    L.push(`<details><summary>🔁 ${retried.length} prompt(s) needed a retry (single-run wobble), expand for prompts + responses</summary>`);
    L.push('');
    for (const r of retried) {
      L.push(`<details><summary>${isCorrect(r) ? '✅' : '❌'} <code>${r.skill}</code> : ${mdCell(r.prompt.slice(0, 80))}</summary>`);
      L.push('');
      L.push(detail(r));
      L.push('');
      L.push('</details>');
    }
    L.push('');
    L.push('</details>');
    L.push('');
  }

  const failures = results.filter((r) => !isCorrect(r));
  if (failures.length) {
    L.push(`<details open><summary>❌ ${failures.length} failing prompt(s), expand for prompts + responses</summary>`);
    L.push('');
    for (const r of failures) {
      L.push(`<details><summary><code>${r.skill}</code> : ${mdCell(r.prompt.slice(0, 80))}</summary>`);
      L.push('');
      L.push(detail(r));
      L.push('');
      L.push('</details>');
    }
    L.push('');
    L.push('</details>');
    L.push('');
  }

  L.push(`<sub>model \`${opts.model || 'default'}\` · up to ${opts.attempts || 1} attempts (retried on fail) · ${summary.total} prompts</sub>`);
  return L.join('\n');
}

async function main() {
  const args = parseArgs(process.argv);
  if (path.resolve(args.pluginDir) !== path.resolve(DEFAULT_PLUGIN_DIR)) useSkillsFrom(args.pluginDir);
  let cases = loadCases(args.tests);
  if (args.limit) cases = cases.slice(0, args.limit);

  if (args.dryRun) {
    console.log(JSON.stringify({ planned: cases.length, sample: cases.slice(0, 3) }, null, 2));
    return 0;
  }

  args.runEnv = prepareRunEnv(args);
  let results;
  try {
    results = await runAll(cases, args);
  } catch (err) {
    if (err && err.exitCode === 3) {
      // Say why on the PR instead of leaving a bare red check.
      const md = `## 🎯 Skill-triggering eval\n\n### ❌ Not scored: the Shippo connector was not usable\n\n${err.message}\n`;
      if (process.env.GITHUB_STEP_SUMMARY) {
        try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n'); } catch {}
      }
      try { fs.writeFileSync('eval-summary.md', md + '\n'); } catch {}
    }
    throw err;
  } finally {
    cleanupRunEnv(args.runEnv);
  }
  const summary = score(results);

  // Markdown summary: append to the Actions job summary if present, and always
  // write a file the workflow can post as a sticky PR comment.
  const md = formatMarkdown(summary, results, args);
  if (process.env.GITHUB_STEP_SUMMARY) {
    try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n'); } catch {}
  }
  try { fs.writeFileSync('eval-summary.md', md + '\n'); } catch {}

  if (args.json) {
    console.log(JSON.stringify({ summary, results }, null, 2));
  } else {
    console.log(formatHuman(summary, results));
  }

  // Distinguish a HARNESS/AUTH failure from a real triggering miss. If runs
  // came back is_error (e.g. an invalid/expired ANTHROPIC_API_KEY), the
  // skill-trigger numbers above are meaningless, not a skill regression.
  const cliErrors = results.filter((r) => r.isError || r.error).length;
  if (cliErrors > 0) {
    console.error(`\n!! ${cliErrors}/${results.length} runs failed to EXECUTE (is_error / spawn error). This is a harness/auth problem, NOT skill triggering. Check the ANTHROPIC_API_KEY secret and the claude CLI; the numbers above are unreliable while these fail.`);
  }

  const ok = summary.passRate >= PASS_THRESHOLD && summary.fpRate <= FP_THRESHOLD;
  if (!ok) {
    console.error(`\nFAIL: pass=${(summary.passRate * 100).toFixed(1)}% (need >=${PASS_THRESHOLD * 100}%)  fp=${(summary.fpRate * 100).toFixed(1)}% (need <=${FP_THRESHOLD * 100}%)`);
  }
  return ok ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => process.exit(code)).catch((err) => {
    console.error(err && err.exitCode ? `\n!! ${err.message}` : err);
    process.exit((err && err.exitCode) || 2);
  });
}

module.exports = {
  BEARER_ENV,
  SKILL_NAMES,
  cleanupRunEnv,
  connectorStatus,
  isCorrect,
  isShippoMcpTool,
  isSkillTool,
  loadCases,
  prepareRunEnv,
  processLine,
  readSkillNames,
  resolveMcpMode,
  smokeVerdict,
};
