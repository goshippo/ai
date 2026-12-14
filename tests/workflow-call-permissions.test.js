'use strict';

// Tests for scripts/check-workflow-call-permissions.js: a job that calls a
// reusable workflow in this repo must grant every permission that workflow
// declares, or GitHub refuses to start the run.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { check, readWorkflow } = require('../scripts/check-workflow-call-permissions.js');

const called = `
name: Validate
on:
  workflow_call:
permissions:
  contents: read
  pull-requests: write # comment on the PR
jobs:
  validate:
    runs-on: ubuntu-latest
    steps:
      - run: echo ok
`;

const caller = (top, job) => `
name: Publish
on:
  push:
    branches: [main]
${top}
jobs:
  gate:
    runs-on: ubuntu-latest
    steps:
      - run: echo gate
  validate:
    needs: gate
${job}
    uses: ./.github/workflows/validate.yml
    secrets: inherit
`;

const TOP_READ = 'permissions:\n  contents: read';
const JOB_WRITE = '    permissions:\n      contents: read\n      pull-requests: write';

test('reads top-level and job-level permissions and the workflow each job calls', () => {
  const wf = readWorkflow(caller(TOP_READ, JOB_WRITE));
  assert.deepEqual(wf.top, { contents: 'read' });
  assert.deepEqual(
    wf.jobs.map((j) => [j.id, j.uses, j.permissions]),
    [
      ['gate', null, null],
      ['validate', './.github/workflows/validate.yml', { contents: 'read', 'pull-requests': 'write' }],
    ]
  );
});

test('reports a caller whose top-level grant is below what the called workflow declares', () => {
  const errors = check({ 'publish.yml': caller(TOP_READ, ''), 'validate.yml': called });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^publish\.yml: job 'validate' calls validate\.yml, which declares 'pull-requests: write', but the job is granted 'pull-requests: none'/);
});

test('accepts a grant on the calling job', () => {
  assert.deepEqual(check({ 'publish.yml': caller(TOP_READ, JOB_WRITE), 'validate.yml': called }), []);
});

test('accepts a grant at the top of the calling workflow', () => {
  const top = 'permissions:\n  contents: read\n  pull-requests: write';
  assert.deepEqual(check({ 'publish.yml': caller(top, ''), 'validate.yml': called }), []);
});

test('a job-level grant replaces the top-level one, so a narrower job is reported', () => {
  const top = 'permissions:\n  contents: read\n  pull-requests: write';
  const job = '    permissions:\n      contents: read';
  assert.equal(check({ 'publish.yml': caller(top, job), 'validate.yml': called }).length, 1);
});

test('read-all is below a declared write, and write-all covers it', () => {
  assert.equal(check({ 'publish.yml': caller('permissions: read-all', ''), 'validate.yml': called }).length, 1);
  assert.deepEqual(check({ 'publish.yml': caller('permissions: write-all', ''), 'validate.yml': called }), []);
});

test('counts permissions a job of the called workflow declares', () => {
  const calledWithJobPerms = `${called.replace('    runs-on: ubuntu-latest', '    permissions:\n      id-token: write\n    runs-on: ubuntu-latest')}`;
  const errors = check({ 'publish.yml': caller(TOP_READ, JOB_WRITE), 'validate.yml': calledWithJobPerms });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /'id-token: write'/);
});

test('a caller with no permissions anywhere is not checked: its grant depends on repository settings', () => {
  assert.deepEqual(check({ 'publish.yml': caller('', ''), 'validate.yml': called }), []);
});

test('reports a call to a workflow file that does not exist', () => {
  const errors = check({ 'publish.yml': caller(TOP_READ, JOB_WRITE) });
  assert.deepEqual(errors, ["publish.yml: job 'validate' calls validate.yml, which is not in .github/workflows."]);
});

test('every workflow in this repo grants what the workflows it calls declare', () => {
  const dir = path.join(__dirname, '..', '.github', 'workflows');
  const workflows = {};
  for (const f of fs.readdirSync(dir)) {
    if (/\.ya?ml$/.test(f)) workflows[f] = fs.readFileSync(path.join(dir, f), 'utf8');
  }
  assert.deepEqual(check(workflows), []);
});
