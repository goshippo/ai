'use strict';

// The knowledge pack (providers/knowledge-pack/shippo-knowledge-pack.md) is a
// single document for assistants that are not Claude Code: ChatGPT, Gemini and
// the like. scripts/build-knowledge-pack.js rewrites client-specific sign-in
// steps from the canonical skills into client-neutral wording. Rewrites keyed to
// exact phrases go dead when the canonical wording changes, so this test checks
// the property itself on a fresh build: the pack names no client-specific
// sign-in step.
// Run: node --test tests/knowledge-pack.test.js (part of npm test, after sync).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const INPUTS = [
  'scripts/build-knowledge-pack.js',
  'providers/clawhub/skills/shippo/SKILL.md', // the composed ClawHub digest the pack is cut from
];
const OUTPUT = 'providers/knowledge-pack/shippo-knowledge-pack.md';

// Builds the pack from this repo's generator and inputs in a temp copy, so the
// test reads a fresh build and never writes into the repo.
function buildPack() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-pack-'));
  try {
    for (const rel of INPUTS) {
      fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
      fs.copyFileSync(path.join(ROOT, rel), path.join(tmp, rel));
    }
    fs.cpSync(path.join(ROOT, 'skills', 'shippo', 'references'), path.join(tmp, 'skills', 'shippo', 'references'), { recursive: true });
    execFileSync(process.execPath, [path.join(tmp, INPUTS[0])], { cwd: tmp, stdio: 'pipe' });
    return fs.readFileSync(path.join(tmp, OUTPUT), 'utf8');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const pack = buildPack();

// Matches against whole lines; only the report is shortened around the hit.
function linesMatching(re) {
  const hits = [];
  pack.split('\n').forEach((line, i) => {
    const m = line.match(re);
    if (m) hits.push(`${i + 1}: ...${line.slice(Math.max(0, m.index - 60), m.index + 80)}...`);
  });
  return hits;
}

test('the pack never mentions Claude Code', () => {
  assert.deepEqual(linesMatching(/claude code/i), []);
});

test('the pack never mentions OpenClaw or its login command', () => {
  assert.deepEqual(linesMatching(/openclaw/i), []);
});

test('the pack never tells the reader to run /mcp', () => {
  // "/mcp" opens the MCP settings in Claude Code and some other CLIs; ChatGPT
  // and Gemini users have no such command. A neutral aside that some CLIs use
  // it is allowed; an instruction to run it is not.
  assert.deepEqual(linesMatching(/\b(run|running|type|enter|via)\s+`\/mcp`/i), []);
});

test('the build is a whole pack that still covers sign-in', () => {
  // Guards the three checks above against passing on an empty or truncated build.
  assert.match(pack, /^# Shippo Shipping Knowledge Pack$/m);
  assert.match(pack, /^# Reference Guides$/m);
  assert.match(pack, /sign in/i);
  assert.ok(pack.length > 50000, `pack is only ${pack.length} characters`);
});
