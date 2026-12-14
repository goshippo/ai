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

test('the skill listing names Shippo and points at an icon ClawHub can host', () => {
  // ClawHub reads agents/openai.yaml (interface.display_name, short_description,
  // icon_small, icon_large) for the skill page; icons must be PNG or SVG in the
  // bundle, at most 512 KB and 2048 x 2048 px.
  const yaml = read(path.join(BUNDLE, 'agents', 'openai.yaml'));
  const field = name => (yaml.match(new RegExp(`^  ${name}: "([^"]*)"$`, 'm')) || [])[1];
  assert.equal(field('display_name'), 'Shippo');
  assert.ok(field('short_description') && field('short_description').length <= 300);
  const ignored = read(path.join(BUNDLE, '.clawhubignore')).split('\n').map(l => l.trim()).filter(Boolean);
  assert.ok(ignored.includes('SKILL.md.template'), 'the build template must not ship to ClawHub');
  for (const key of ['icon_small', 'icon_large']) {
    const rel = field(key);
    assert.ok(rel && !rel.startsWith('/') && !rel.split('/').includes('..'), `${key} must be a relative path in the bundle`);
    assert.ok(!ignored.some(pattern => rel === pattern || rel.startsWith(pattern.replace(/\/$/, '') + '/')), `${key} is excluded by .clawhubignore`);
    const png = fs.readFileSync(path.join(BUNDLE, rel));
    assert.ok(png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), `${key} is not a PNG`);
    assert.ok(png.length <= 512 * 1024, `${key} is over 512 KB`);
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    assert.equal(width, height, `${key} must be square`);
    assert.ok(width >= 256 && width <= 2048, `${key} is ${width} px`);
  }
});

test('every label purchase validates its addresses and a refreshed rate is confirmed again', () => {
  // shippo-best-practices requires address validation before every label
  // purchase; the purchase workflows must not call it optional, and buying from
  // an existing rate must check that rate's addresses. A refreshed rate can
  // differ from the one the user approved, so it is never bought without a new yes.
  const hits = [];
  for (const dir of ['skills', 'providers']) {
    for (const file of walk(path.join(ROOT, dir))) {
      const m = read(file).match(/optionally validate|\(optional\) `ValidateAddress`|purchase immediately/i);
      if (m) hits.push(`${path.relative(ROOT, file)}: ${m[0]}`);
    }
  }
  assert.deepEqual(hits, []);
  const section = (text, heading) => (text.split(new RegExp(`^#+ ${heading}\\s*$`, 'm'))[1] || '').split(/^#+ /m)[0];
  const existingRate = section(read(path.join(ROOT, 'skills', 'label-purchase', 'SKILL.md')), 'Label from Existing Rate');
  assert.match(existingRate, /validate/i, 'buying from an existing rate must validate its addresses');
  const expired = section(read(path.join(BUNDLE, 'references', 'error-reference.md')), 'Rate expired');
  assert.match(expired, /confirmation/i, 'the expired-rate recovery must ask the user again');
});

test('the export-filing code and a national ID need the user, and label URLs are given as returned', () => {
  // The eel_pfc code goes into the declaration the shipper certifies, so it is
  // proposed and confirmed, never set silently; a recipient's national ID is
  // optional, offered only for China, and the user is told who receives it and
  // that it can be printed on the customs form on the package.
  const ref = name => read(path.join(BUNDLE, 'references', name));
  const section = (text, heading) => (text.split(new RegExp(`^#+ ${heading}\\s*$`, 'm'))[1] || '').split(/^#+ /m)[0];
  const eel = section(ref('customs-guide.md'), 'EEL/PFC for US Exports');
  assert.ok(eel, 'customs-guide.md has no EEL/PFC section');
  assert.doesNotMatch(eel, /without asking/i);
  assert.match(eel, /purchase confirmation/i);
  const intl = ref('international-shipping.md');
  const id = intl.split('\n').find(l => /national ID/i.test(l)) || '';
  assert.doesNotMatch(id, /if available/i);
  assert.match(id, /Shippo, the carrier/);
  assert.match(id, /optional/i);
  assert.match(id, /do not hold up the purchase/i);
  assert.match(id, /customs form on the package/i);
  assert.doesNotMatch(intl, /NOEEI_30_3[67][^\n]*by default/);
  for (const file of bundleMarkdownFiles()) {
    assert.doesNotMatch(read(file), /complete URL|without truncation/i, `${path.relative(ROOT, file)} still says to display the complete URL`);
  }
});
