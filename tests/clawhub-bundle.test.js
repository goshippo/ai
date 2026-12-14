'use strict';

// Checks on the published ClawHub bundle (providers/clawhub/skills/shippo),
// from the findings of ClawHub's security audit of v1.4.7:
// - every reference path the bundle points at must exist inside the bundle
// - the bundle ships every shared reference
// - no shipped skill offers the account administration operations
// - the Data Handling section names every folder a workflow writes to

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { rewriteReferencePaths } = require('../scripts/compose-clawhub-digest.js');

const ROOT = path.resolve(__dirname, '..');
const BUNDLE = path.join(ROOT, 'providers', 'clawhub', 'skills', 'shippo');
const CANONICAL_REFS = path.join(ROOT, 'skills', 'shippo', 'references');
const read = p => fs.readFileSync(p, 'utf8');

function bundleMarkdownFiles() {
  const refs = fs.readdirSync(path.join(BUNDLE, 'references'))
    .filter(n => n.endsWith('.md'))
    .map(n => path.join(BUNDLE, 'references', n));
  return [path.join(BUNDLE, 'SKILL.md'), ...refs];
}

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (entry.name.endsWith('.md')) out.push(p);
  }
  return out;
}

test('both canonical spellings of a reference path become bundle paths', () => {
  assert.equal(rewriteReferencePaths('See `shippo/references/csv-format.md`.'), 'See `references/csv-format.md`.');
  assert.equal(rewriteReferencePaths('See `../shippo/references/csv-format.md`.'), 'See `references/csv-format.md`.');
  assert.equal(rewriteReferencePaths('[spec](../shippo/references/csv-format.md)'), '[spec](references/csv-format.md)');
  // A repo path for contributors is not a bundle path and stays as it is.
  assert.equal(rewriteReferencePaths('`skills/shippo/references/csv-format.md`'), '`skills/shippo/references/csv-format.md`');
});

test('every reference path in the bundle resolves inside the bundle', () => {
  const dangling = [];
  for (const file of bundleMarkdownFiles()) {
    const text = read(file);
    const rel = path.relative(BUNDLE, file);
    for (const m of text.matchAll(/[`(](?:\.\.\/)?shippo\/references\/[^`)\s]+/g)) {
      dangling.push(`${rel}: canonical path ${m[0].slice(1)}`);
    }
    for (const m of text.matchAll(/[`(](references\/[A-Za-z0-9_.-]+\.md)/g)) {
      if (!fs.existsSync(path.join(BUNDLE, m[1]))) dangling.push(`${rel}: ${m[1]} is not in the bundle`);
    }
  }
  assert.deepEqual(dangling, []);
});

test('the bundle ships every shared reference', () => {
  const canonical = fs.readdirSync(CANONICAL_REFS).filter(n => n.endsWith('.md')).sort();
  const bundled = fs.readdirSync(path.join(BUNDLE, 'references')).filter(n => n.endsWith('.md')).sort();
  assert.deepEqual(bundled, canonical);
});

test('no shipped skill offers the account administration operations', () => {
  const ops = /\b(CreateShippoAccount|UpdateShippoAccount|GetShippoAccount|ListShippoAccounts)\b/;
  const hits = [];
  for (const dir of ['skills', 'providers']) {
    for (const file of walk(path.join(ROOT, dir))) {
      const m = read(file).match(ops);
      if (m) hits.push(`${path.relative(ROOT, file)}: ${m[1]}`);
    }
  }
  assert.deepEqual(hits, []);
});

test('Data Handling names every folder a workflow writes files to', () => {
  const folders = new Set();
  for (const file of walk(path.join(ROOT, 'skills'))) {
    if (path.basename(file) !== 'SKILL.md') continue;
    for (const sentence of read(file).split(/(?<=[.!?])\s+/)) {
      if (!/\bwrite\b/i.test(sentence)) continue;
      for (const m of sentence.matchAll(/`([A-Za-z0-9_.-]+\/)`/g)) folders.add(m[1]);
    }
  }
  assert.ok(folders.has('analysis/'), 'expected the shipping-analysis report folder to be found');
  const skill = read(path.join(BUNDLE, 'SKILL.md'));
  const section = skill.split(/^## Data Handling\s*$/m)[1];
  assert.ok(section, 'the bundle has no Data Handling section');
  const dataHandling = section.split(/^## /m)[0];
  for (const folder of folders) {
    assert.ok(dataHandling.includes(`\`${folder}\``), `Data Handling does not mention ${folder}`);
  }
});
