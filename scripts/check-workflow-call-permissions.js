#!/usr/bin/env node
'use strict';

// A job that calls a reusable workflow in this repo (uses: ./.github/workflows/x.yml)
// must grant every permission that workflow declares: GitHub refuses to start a
// run whose called workflow asks for more than its caller grants, and nothing
// else catches that before the first run on main.
//
// For each such job, the caller's grant is the job's own `permissions:` when it
// has one, else the workflow's top-level `permissions:`. With neither, the grant
// depends on repository settings and the job is not checked. The called
// workflow's needs are its top-level permissions plus any job-level ones.
//
// Usage: node scripts/check-workflow-call-permissions.js   (exits 1 on a problem)
//
// The reader below covers the block style every workflow here uses: two-space
// indents, `permissions:` as a mapping, or one of read-all, write-all, {}.

const fs = require('fs');
const path = require('path');

const LEVEL = { none: 0, read: 1, write: 2 };
const WORKFLOW_DIR = '.github/workflows';

const stripComment = (line) => line.replace(/\s+#.*$/, '').replace(/^#.*$/, '');
const indentOf = (line) => line.length - line.trimStart().length;

// Reads a `permissions:` value starting at lines[i]. Returns a map of scope ->
// level, with '*' as the level for every scope not named (read-all, write-all).
function readPermissions(lines, i) {
  const base = indentOf(lines[i]);
  const inline = stripComment(lines[i]).split(':').slice(1).join(':').trim();
  if (inline === 'write-all') return { '*': 'write' };
  if (inline === 'read-all') return { '*': 'read' };
  if (inline === '{}') return {};
  const perms = {};
  for (let j = i + 1; j < lines.length; j++) {
    const line = stripComment(lines[j]);
    if (line.trim() === '') continue;
    if (indentOf(lines[j]) <= base) break;
    const m = /^\s*([a-z-]+):\s*(read|write|none)\s*$/.exec(line);
    if (m) perms[m[1]] = m[2];
  }
  return perms;
}

/**
 * @param {string} text a workflow file
 * @returns {{top: object|null, jobs: Array<{id: string, uses: string|null, permissions: object|null}>}}
 */
function readWorkflow(text) {
  const lines = String(text).split(/\r?\n/);
  let top = null;
  const jobs = [];
  let inJobs = false;
  let job = null;
  for (let i = 0; i < lines.length; i++) {
    const line = stripComment(lines[i]);
    if (line.trim() === '') continue;
    const indent = indentOf(lines[i]);
    if (indent === 0) {
      inJobs = /^jobs:\s*$/.test(line);
      job = null;
      if (/^permissions:/.test(line)) top = readPermissions(lines, i);
      continue;
    }
    if (!inJobs) continue;
    if (indent === 2) {
      const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
      job = m ? { id: m[1], uses: null, permissions: null } : null;
      if (job) jobs.push(job);
    } else if (job && indent === 4) {
      const uses = /^ {4}uses:\s*(\S+)\s*$/.exec(line);
      if (uses) job.uses = uses[1].replace(/^['"]|['"]$/g, '');
      if (/^ {4}permissions:/.test(line)) job.permissions = readPermissions(lines, i);
    }
  }
  return { top, jobs };
}

const levelOf = (perms, scope) => LEVEL[perms[scope] ?? perms['*'] ?? 'none'];

/**
 * @param {Record<string, string>} workflows path under .github/workflows -> text
 * @returns {string[]} one message per caller that grants too little
 */
function check(workflows) {
  const parsed = {};
  for (const [file, text] of Object.entries(workflows)) parsed[file] = readWorkflow(text);
  const errors = [];
  for (const [file, wf] of Object.entries(parsed)) {
    for (const job of wf.jobs) {
      const m = job.uses ? /^\.\/\.github\/workflows\/([^@]+)$/.exec(job.uses) : null;
      if (!m) continue;
      const called = parsed[m[1]];
      if (!called) {
        errors.push(`${file}: job '${job.id}' calls ${m[1]}, which is not in ${WORKFLOW_DIR}.`);
        continue;
      }
      const granted = job.permissions ?? wf.top;
      if (granted === null) continue;
      const needed = {};
      for (const perms of [called.top, ...called.jobs.map((j) => j.permissions)]) {
        for (const [scope, level] of Object.entries(perms || {})) {
          if (scope !== '*' && LEVEL[level] > LEVEL[needed[scope] ?? 'none']) needed[scope] = level;
        }
      }
      for (const [scope, level] of Object.entries(needed)) {
        if (levelOf(granted, scope) < LEVEL[level]) {
          errors.push(
            `${file}: job '${job.id}' calls ${m[1]}, which declares '${scope}: ${level}', but the job is granted ` +
              `'${scope}: ${granted[scope] ?? granted['*'] ?? 'none'}'. GitHub will refuse to start the run. ` +
              `Add '${scope}: ${level}' to the job's permissions.`
          );
        }
      }
    }
  }
  return errors;
}

function main() {
  const dir = path.resolve(__dirname, '..', WORKFLOW_DIR);
  const workflows = {};
  for (const f of fs.readdirSync(dir)) {
    if (/\.ya?ml$/.test(f)) workflows[f] = fs.readFileSync(path.join(dir, f), 'utf8');
  }
  const errors = check(workflows);
  if (errors.length > 0) {
    for (const e of errors) console.error(`  ✗ ${e}`);
    return 1;
  }
  console.log(`  ✓ Every job that calls a workflow in ${WORKFLOW_DIR} grants the permissions it declares.`);
  return 0;
}

if (require.main === module) process.exit(main());

module.exports = { readWorkflow, check };
