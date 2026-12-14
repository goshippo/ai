'use strict';

// Tests for scripts/clawhub-plugin-verify.js, which compares what ClawHub lists
// for a published @shippo/shippo version with the plugin folder it came from.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const verify = require('../scripts/clawhub-plugin-verify.js');

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

// A plugin folder with three files, and the listing ClawHub prints for it: the
// header lines `clawhub package inspect --files` prints, then one line a file.
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-verify-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const files = { 'assets/icon.png': 'PNG', 'openclaw.plugin.json': '{"id":"shippo"}', 'skills/a/SKILL.md': '# a' };
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  const line = (rel, text) => `- ${rel}  ${text.length}B  ${sha(text)}`;
  const header = ['@shippo/shippo  Shippo', 'Latest: 1.5.12', `Artifact SHA-256: ${sha('zip')}`, 'Files:'];
  const listing = [...header, ...Object.entries(files).map(([rel, text]) => line(rel, text))].join('\n');
  return { dir, files, listing, line, header };
}

test('reads file lines only: a header line that ends in a hash is not a file', (t) => {
  const { listing } = fixture(t);
  assert.deepEqual(
    verify.parseListing(listing).map((f) => f.path),
    ['assets/icon.png', 'openclaw.plugin.json', 'skills/a/SKILL.md']
  );
});

test('passes when the count matches and every listed file has the folder\'s SHA-256', (t) => {
  const { dir, listing } = fixture(t);
  assert.deepEqual(verify.check({ listing, dir, expected: 3 }), []);
  assert.deepEqual(verify.check({ listing, dir }), []);
});

test('reports a file count that differs from the dry run', (t) => {
  const { dir, listing } = fixture(t);
  assert.deepEqual(verify.check({ listing, dir, expected: 4 }), ['the listing has 3 files, but the dry run counted 4.']);
});

test('reports a dropped icon or manifest', (t) => {
  const { dir, files, line, header } = fixture(t);
  const listing = [...header, line('skills/a/SKILL.md', files['skills/a/SKILL.md'])].join('\n');
  assert.deepEqual(verify.check({ listing, dir }), ['the listing has no assets/icon.png.', 'the listing has no openclaw.plugin.json.']);
});

test('reports a listed file the folder does not have, even when the count matches', (t) => {
  const { dir, listing } = fixture(t);
  fs.renameSync(path.join(dir, 'skills/a/SKILL.md'), path.join(dir, 'skills/a/RENAMED.md'));
  assert.deepEqual(verify.check({ listing, dir, expected: 3 }), ['skills/a/SKILL.md is listed, but the plugin folder has no such file.']);
});

test('reports a listed file whose content differs from the folder', (t) => {
  const { dir, listing } = fixture(t);
  fs.writeFileSync(path.join(dir, 'openclaw.plugin.json'), '{"id":"other"}');
  assert.deepEqual(verify.check({ listing, dir, expected: 3 }), ['openclaw.plugin.json differs from the file in the plugin folder.']);
});

test('reports a listed path that points outside the plugin folder', (t) => {
  const { dir, listing, line } = fixture(t);
  const errors = verify.check({ listing: `${listing}\n${line('../outside.txt', 'x')}`, dir });
  assert.deepEqual(errors, ['../outside.txt points outside the plugin folder.']);
});

test('reports a listing with no file lines', (t) => {
  const { dir, header } = fixture(t);
  assert.deepEqual(verify.check({ listing: header.join('\n'), dir }), ['the listing has no file lines.']);
});

test('the CLI exits 0 on a match and 1 on a mismatch, a bad count or a missing listing', (t) => {
  const { dir, listing } = fixture(t);
  const file = path.join(dir, '..', `${path.basename(dir)}-files.txt`);
  t.after(() => fs.rmSync(file, { force: true }));
  fs.writeFileSync(file, listing);
  const log = console.log;
  const error = console.error;
  console.log = () => {};
  console.error = () => {};
  t.after(() => {
    console.log = log;
    console.error = error;
  });
  assert.equal(verify.main(['--files', file, '--dir', dir, '--expect', '3']), 0);
  assert.equal(verify.main(['--files', file, '--dir', dir, '--expect', '2']), 1);
  assert.equal(verify.main(['--files', file, '--dir', dir, '--expect', 'many']), 1);
  assert.equal(verify.main(['--files', `${file}.missing`, '--dir', dir]), 1);
  assert.equal(verify.main(['--dir', dir]), 1);
});
