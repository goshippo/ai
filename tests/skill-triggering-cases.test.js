'use strict';

// Checks on the eval's test cases (tests/skill-triggering.json) and on how the
// harness reads the plugin's skills. No model calls.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const h = require('../scripts/eval-skill-triggering.js');

const CASES = path.join(__dirname, 'skill-triggering.json');
const PLUGIN = path.join(__dirname, '..', 'providers', 'claude', 'plugin');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'skill-cases-test-'));
}

function withCasesFile(groups, fn) {
  const dir = tempDir();
  const file = path.join(dir, 'cases.json');
  fs.writeFileSync(file, JSON.stringify(groups));
  try {
    return fn(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('skill names come from the plugin folders that hold a SKILL.md', () => {
  const dir = tempDir();
  try {
    for (const name of ['beta', 'alpha']) {
      fs.mkdirSync(path.join(dir, 'skills', name), { recursive: true });
      fs.writeFileSync(path.join(dir, 'skills', name, 'SKILL.md'), `---\nname: ${name}\n---\n`);
    }
    fs.mkdirSync(path.join(dir, 'skills', 'shared', 'references'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'skills', 'shared', 'references', 'notes.md'), 'not a skill');
    assert.deepEqual(h.readSkillNames(dir), ['alpha', 'beta']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the eval knows every skill the Claude plugin ships', () => {
  const shipped = fs.readdirSync(path.join(PLUGIN, 'skills'))
    .filter((name) => fs.existsSync(path.join(PLUGIN, 'skills', name, 'SKILL.md')))
    .sort();
  assert.ok(shipped.length > 0);
  assert.deepEqual([...h.SKILL_NAMES].sort(), shipped);
});

test('every skill has should-trigger and should-NOT-trigger cases', () => {
  const cases = h.loadCases(CASES);
  for (const skill of h.SKILL_NAMES) {
    assert.ok(cases.some((c) => c.skill === skill && c.shouldTrigger), `${skill} has no should-trigger prompt`);
    assert.ok(cases.some((c) => c.skill === skill && !c.shouldTrigger), `${skill} has no should-NOT-trigger prompt`);
  }
});

test('no prompt appears twice', () => {
  const seen = new Set();
  for (const c of h.loadCases(CASES)) {
    const key = c.prompt.trim().toLowerCase();
    assert.ok(!seen.has(key), `duplicate prompt: ${c.prompt}`);
    seen.add(key);
  }
});

test('a group for a skill the plugin does not have is rejected', () => {
  withCasesFile([{ skill: 'no-such-skill', should_trigger: true, prompts: ['Track my package'] }], (file) => {
    assert.throws(() => h.loadCases(file), /unknown skill "no-such-skill"/);
  });
});

test('should_trigger must be a boolean', () => {
  withCasesFile([{ skill: 'tracking', should_trigger: 'true', prompts: ['Track my package'] }], (file) => {
    assert.throws(() => h.loadCases(file), /should_trigger must be true or false/);
  });
});

test('prompts must be a non-empty list of non-empty strings', () => {
  for (const prompts of [[], [''], ['ok', 42], 'Track my package']) {
    withCasesFile([{ skill: 'tracking', should_trigger: true, prompts }], (file) => {
      assert.throws(() => h.loadCases(file), /prompts must be a non-empty list/, JSON.stringify(prompts));
    });
  }
});
