'use strict';

// Sign-in guidance (AI-754). Clients load the skills before the Shippo MCP server
// is connected, but offer its tools only once it is, so every workflow skill must
// point at the shared sign-in reference, and the reference must give a step for
// each client. Client-specific commands (such as Claude Code's `/mcp`) belong
// only in that reference, never as the generic instruction elsewhere, and never
// in the knowledge pack, which is for assistants that may have no Shippo tools.
// The Claude plugin mirror leaves the reference out (AI-801): its pointers give
// the Claude steps instead, and the other 1:1 mirrors keep the full file.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const SIGN_IN = 'skills/shippo/references/sign-in.md';
const PACK = 'providers/knowledge-pack/shippo-knowledge-pack.md';
const TOOLS = ['shippo_list_tools', 'shippo_describe_tool', 'shippo_read_execute_tool', 'shippo_write_execute_tool'];

// Every skill is a workflow skill unless it is one of the two that explain the
// connection in their own words. A new skill is covered without editing this list.
const OWN_WORDING = ['shippo-best-practices', 'upgrade-shippo'];
const WORKFLOW_SKILLS = fs
  .readdirSync(path.join(ROOT, 'skills'), { withFileTypes: true })
  .filter((e) => e.isDirectory() && fs.existsSync(path.join(ROOT, 'skills', e.name, 'SKILL.md')))
  .map((e) => e.name)
  .filter((name) => !OWN_WORDING.includes(name));

// The one line of a workflow skill that points at the sign-in reference.
const pointerOf = (name) => read(`skills/${name}/SKILL.md`).split('\n').find((line) => line.includes('references/sign-in.md'));

test('the sign-in reference says what to do when the Shippo tools are missing', () => {
  const s = read(SIGN_IN);
  assert.match(s, /^## If the Shippo tools are not available$/m);
  for (const tool of TOOLS) {
    assert.ok(s.includes(`\`${tool}\``), tool);
  }
  // No fallback that would hand a token around or call the API directly.
  assert.match(s, /never ask for a Shippo API token/);
  assert.match(s, /no REST calls/);
});

test('missing tools are not reported as signed out before the agent has looked for them', () => {
  const s = read(SIGN_IN);
  // Tools can be loaded on demand or still connecting, and a server can be
  // missing or turned off, so the reference says to look first and names the
  // other causes.
  assert.match(s, /search for the Shippo tools by name first/);
  assert.match(s, /still connecting, wait and look again/);
  assert.match(s, /is not connected in this session/);
  assert.match(s, /may also not be added, or may be turned off/);
  assert.ok(!/is not signed in yet/.test(s), 'the reference still equates missing tools with signed out');
  assert.match(s, /give the "Any other MCP client" step/);
});

test('the sign-in reference gives a step for each client', () => {
  const s = read(SIGN_IN);
  for (const client of ['Claude Code', 'Claude apps', 'ChatGPT and Codex', 'Google Antigravity', 'OpenClaw', 'Any other MCP client']) {
    assert.match(s, new RegExp(`^- \\*\\*${client}[^*]*:\\*\\*`, 'm'), client);
  }
  const step = (client) => s.split('\n').find((line) => line.startsWith(`- **${client}`));
  assert.ok(step('Claude Code').includes('`/mcp`'));
  assert.ok(step('Claude Code').includes('claude mcp login'));
  assert.ok(step('Claude apps').includes('**Customize > Connectors**'));
  assert.ok(step('Claude apps').includes('**Connect**'));
  assert.ok(step('ChatGPT and Codex').includes('codex mcp login shippo'));
  assert.ok(step('ChatGPT and Codex').includes('In the ChatGPT desktop app'));
  assert.ok(step('ChatGPT and Codex').includes('In ChatGPT on the web'));
  assert.ok(step('Google Antigravity').includes('**Customizations > Installed > MCP Servers**'));
  assert.ok(step('Google Antigravity').includes('[Auth Needed]'));
  // A plugin's server signs in from the plugin's page; Settings > MCP lists only
  // servers the user added.
  assert.ok(step('OpenClaw').includes('select **Sign in** under **Accounts**'));
  assert.ok(step('OpenClaw').includes('**Settings > MCP**'));
  assert.ok(step('OpenClaw').includes('openclaw mcp login'));
});

test('there are workflow skills to check', () => {
  assert.ok(WORKFLOW_SKILLS.length >= 7, WORKFLOW_SKILLS.join(', '));
});

test('every workflow skill points at the sign-in reference before its first section', () => {
  for (const name of WORKFLOW_SKILLS) {
    const body = read(`skills/${name}/SKILL.md`);
    const firstSection = body.indexOf('\n## ');
    const link = body.indexOf('../shippo/references/sign-in.md');
    assert.ok(link > 0, `${name} does not link the sign-in reference`);
    assert.ok(firstSection === -1 || link < firstSection, `${name} links it only after its first section`);
  }
});

test('every workflow skill uses the same pointer sentence, and it says to look for the tools first', () => {
  const first = pointerOf(WORKFLOW_SKILLS[0]);
  assert.match(first, /search for it first/);
  assert.match(first, /still connecting/);
  assert.match(first, /not connected in this session/);
  for (const name of WORKFLOW_SKILLS) {
    assert.equal(pointerOf(name), first, name);
  }
});

test('outside the sign-in reference, no skill gives /mcp as the sign-in step', () => {
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = path.join(dir, e.name);
      if (e.isDirectory()) walk(rel);
      else if (e.name.endsWith('.md')) files.push(rel);
    }
  };
  walk('skills');
  // The command with or without backticks, but not a path such as /mcp-server.
  const command = /(^|[\s`(])\/mcp(?![\w-])/m;
  const offenders = files.filter((f) => f !== SIGN_IN && command.test(read(f)));
  assert.deepEqual(offenders, []);
});

test('the ClawHub skill gives OpenClaw steps, not Claude Code ones', () => {
  const t = read('providers/clawhub/skills/shippo/SKILL.md.template');
  assert.ok(!/Claude Code/.test(t), 'the ClawHub template mentions Claude Code');
  // OpenClaw keeps servers under mcp.servers and needs auth set to oauth to sign in.
  assert.ok(t.includes(`openclaw mcp set shippo '{"url":"https://mcp.shippo.com","transport":"streamable-http","auth":"oauth"}'`));
  assert.ok(t.includes('openclaw mcp login shippo'));
});

test('the knowledge pack has no client-specific sign-in steps', () => {
  const pack = read(PACK);
  assert.ok(!/sign-in\.md/.test(pack), 'the pack points at sign-in.md, which it does not contain');
  assert.ok(!/claude code/i.test(pack), 'the pack mentions Claude Code');
  assert.ok(!/openclaw/i.test(pack), 'the pack mentions OpenClaw');
  assert.ok(!/`\/mcp`/.test(pack), 'the pack mentions the /mcp command');
});

test('in the knowledge pack, pointers to the sign-in reference lead to its own connector notes', () => {
  const pack = read(PACK);
  assert.match(pack, /^## Knowledge vs\. actions/m);
  const pointers = pack.split('\n').filter((line) => line.startsWith('If you need a Shippo tool and cannot find one'));
  assert.equal(pointers.length, WORKFLOW_SKILLS.length);
  for (const line of pointers) {
    assert.ok(line.includes('(see the "Knowledge vs. actions" section at the top of this document)'), line);
  }
});

const CLAUDE_SKILLS = 'providers/claude/plugin/skills';

test('the Claude plugin leaves out sign-in.md and names it nowhere', () => {
  assert.ok(!fs.existsSync(path.join(ROOT, CLAUDE_SKILLS, 'shippo/references/sign-in.md')));
  const offenders = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = path.join(dir, e.name);
      if (e.isDirectory()) walk(rel);
      else if (read(rel).includes('sign-in.md')) offenders.push(rel);
    }
  };
  walk(CLAUDE_SKILLS);
  assert.deepEqual(offenders, []);
});

test('every Claude skill that handles missing tools keeps the rules the left-out file carried', () => {
  // Taken from the canonical file, so the Claude copy cannot fall behind it.
  const rule = read(SIGN_IN).match(/Never answer a question about [^\n]* could not be reached\./);
  assert.ok(rule, 'sign-in.md no longer has the rule; update this test and scripts/sync.js together');
  for (const name of [...WORKFLOW_SKILLS, 'shippo-best-practices']) {
    const line = read(`${CLAUDE_SKILLS}/${name}/SKILL.md`).split('\n').find((l) => /cannot find (one|them) \(search for/.test(l));
    assert.ok(line, `${name} has no line about missing tools`);
    assert.ok(line.includes(rule[0]), `${name} may answer from the web or from memory`);
    assert.ok(line.includes('Never ask for a Shippo API token.'), `${name} may ask for an API token`);
  }
});

test('the Claude copy says what to do after sign-in, as the left-out file did', () => {
  const canonical = read(SIGN_IN);
  const text = read(`${CLAUDE_SKILLS}/shippo-best-practices/SKILL.md`);
  // The error a signed-out user gets from the hosted server, and why the tools may not show up at once.
  for (const phrase of ['"OAuth bearer rejected by Shippo"', 'only after a new message or a restart']) {
    assert.ok(canonical.includes(phrase), `sign-in.md no longer says: ${phrase}; update this test and scripts/sync.js together`);
    assert.ok(text.includes(phrase), `the Claude copy never says: ${phrase}`);
  }
});

test('every Claude workflow skill gives the Claude sign-in steps in its pointer', () => {
  for (const name of WORKFLOW_SKILLS) {
    const line = read(`${CLAUDE_SKILLS}/${name}/SKILL.md`).split('\n').find((l) => l.startsWith('If you need a Shippo tool and cannot find one'));
    assert.ok(line, `${name} has no pointer line`);
    assert.ok(line.includes('in Claude Code, run `/mcp`'), name);
    assert.ok(line.includes('Customize > Connectors'), name);
    assert.ok(!/codex|antigravity|openclaw|chatgpt/i.test(line), `${name} names another client`);
  }
});

test('the Codex and Antigravity plugins keep the full sign-in reference', () => {
  for (const mirror of ['providers/codex/plugin/skills', 'providers/antigravity/plugin/skills']) {
    const copy = read(`${mirror}/shippo/references/sign-in.md`);
    assert.ok(copy.includes('- **Google Antigravity:**'), mirror);
    assert.ok(read(`${mirror}/tracking/SKILL.md`).includes('../shippo/references/sign-in.md'), mirror);
  }
});
