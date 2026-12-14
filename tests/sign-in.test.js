'use strict';

// Sign-in guidance (AI-754). Clients load the skills before the user signs in to
// the Shippo MCP server, but show its tools only after sign-in, so every workflow
// skill must point at the shared sign-in reference, and the reference must give a
// step for each client. Client-specific commands (such as Claude Code's `/mcp`)
// belong only in that reference, never as the generic instruction elsewhere.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const SIGN_IN = 'skills/shippo/references/sign-in.md';
const WORKFLOW_SKILLS = [
  'address-validation',
  'batch-shipping',
  'label-purchase',
  'rate-shopping',
  'shipping-analysis',
  'shippo-support-ticket',
  'tracking',
];

test('the sign-in reference says what to do when the Shippo tools are missing', () => {
  const s = read(SIGN_IN);
  assert.match(s, /^## If the Shippo tools are not available$/m);
  for (const tool of ['shippo_list_tools', 'shippo_describe_tool', 'shippo_read_execute_tool', 'shippo_write_execute_tool']) {
    assert.ok(s.includes(`\`${tool}\``), tool);
  }
  // No fallback that would hand a token around or call the API directly.
  assert.match(s, /never ask for a Shippo API token/);
  assert.match(s, /no REST calls/);
});

test('the sign-in reference gives a step for each client', () => {
  const s = read(SIGN_IN);
  for (const client of ['Claude Code', 'Claude apps', 'Codex', 'Google Antigravity', 'OpenClaw', 'Any other MCP client']) {
    assert.match(s, new RegExp(`^- \\*\\*${client}[^*]*:\\*\\*`, 'm'), client);
  }
  assert.ok(s.includes('codex mcp login shippo'));
  assert.ok(s.includes('openclaw mcp login'));
  assert.ok(s.includes('[Auth Needed]'));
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

test('outside the sign-in reference, no skill gives `/mcp` as the sign-in step', () => {
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = path.join(dir, e.name);
      if (e.isDirectory()) walk(rel);
      else if (e.name.endsWith('.md')) files.push(rel);
    }
  };
  walk('skills');
  const offenders = files.filter((f) => f !== SIGN_IN && read(f).includes('`/mcp`'));
  assert.deepEqual(offenders, []);
});

test('the ClawHub skill gives OpenClaw sign-in steps, not Claude Code ones', () => {
  const t = read('providers/clawhub/skills/shippo/SKILL.md.template');
  assert.ok(!/Claude Code/.test(t), 'the ClawHub template mentions Claude Code');
  assert.ok(t.includes('openclaw mcp login shippo'));
});
