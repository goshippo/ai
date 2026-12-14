'use strict';

// Behavior tests for scripts/check-drift.js, each in a throwaway git repo.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { findDrift } = require('../scripts/check-drift.js');

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drift-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  git('init', '-q');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'user.name', 't');
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  write('providers/claude/plugin/skills/a/SKILL.md', 'a\n');
  write('providers/README.md', 'hand-edited\n');
  git('add', '-A');
  git('commit', '-qm', 'base');
  return { dir, write, git };
}

test('a clean tree has no drift', () => {
  const { dir } = repo();
  assert.deepEqual(findDrift(dir), { changed: [], added: [] });
});

test('a rewritten mirror is reported as changed', () => {
  const { dir, write } = repo();
  write('providers/claude/plugin/skills/a/SKILL.md', 'b\n');
  assert.deepEqual(findDrift(dir).changed, ['providers/claude/plugin/skills/a/SKILL.md']);
});

test('a mirror file sync created but nobody committed is reported as added', () => {
  const { dir, write } = repo();
  write('providers/claude/plugin/skills/shippo/references/new.md', 'x\n');
  assert.deepEqual(findDrift(dir).added, ['providers/claude/plugin/skills/shippo/references/new.md']);
});

test('a staged regeneration counts as committed (local flow)', () => {
  const { dir, write, git } = repo();
  write('providers/claude/plugin/skills/a/SKILL.md', 'b\n');
  git('add', '-A');
  assert.deepEqual(findDrift(dir), { changed: [], added: [] });
});

test('the hand-edited providers/README.md is outside the check', () => {
  const { dir, write } = repo();
  write('providers/README.md', 'edited again\n');
  assert.deepEqual(findDrift(dir), { changed: [], added: [] });
});
