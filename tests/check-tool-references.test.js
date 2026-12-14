'use strict';

// Behavior tests for scripts/check-tool-references.js, the check behind the
// "tool names are real" rule (CODE_REVIEW.md). Each case feeds findViolations
// a small fixture instead of the real skills and catalog.
// Run: node --test tests/check-tool-references.test.js (part of npm test).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'check-tool-references.js');

// Loading the script must not run the check. Before the export seam it ran
// main() on require and called process.exit(), which would end this test run;
// trap that so each test below reports on its own.
function load() {
  const exit = process.exit;
  process.exit = (code) => {
    throw new Error(`loading ${path.basename(SCRIPT)} called process.exit(${code}); it must only run its check when executed directly`);
  };
  try {
    return { mod: require(SCRIPT), loadError: null };
  } catch (err) {
    return { mod: {}, loadError: err };
  } finally {
    process.exit = exit;
  }
}
const { mod, loadError } = load();

const CATALOG = new Set(['CreateShipment', 'GetTrack', 'createWebhook', 'listWebhooks']);
const SLUGS = new Set(['rate-shopping', 'label-purchase', 'tracking']);

function violations(text, slugs = SLUGS) {
  const { violationsByFile } = mod.findViolations([{ rel: 'skills/x/SKILL.md', text }], CATALOG, slugs);
  return violationsByFile.get('skills/x/SKILL.md') || [];
}

test('loading the script runs no check and exports its functions', () => {
  assert.equal(loadError, null);
  for (const name of ['extractCandidates', 'extractKebabTokens', 'findViolations', 'loadSkillSlugs']) {
    assert.equal(typeof mod[name], 'function', `${name} is not exported`);
  }
});

test('an unknown PascalCase operation is flagged', () => {
  assert.deepEqual(violations('Call `CreateShipmnt` with the parcel.'), ['CreateShipmnt']);
});

test('a PascalCase operation in the catalog passes', () => {
  assert.deepEqual(violations('Call `CreateShipment`, then `GetTrack`.'), []);
});

test('a camelCase Webhooks operation in the catalog is checked and accepted', () => {
  assert.ok(mod.extractCandidates('`createWebhook`').has('createWebhook'), 'createWebhook was not treated as a tool name');
  assert.deepEqual(violations('Register it with `createWebhook`.'), []);
});

test('a camelCase operation missing from the catalog is flagged', () => {
  assert.deepEqual(violations('Register it with `createWebhooks`.'), ['createWebhooks']);
});

test('response types and status constants are not tool names', () => {
  for (const ident of ['ParsedAddress', 'ValidationResult', 'AddressPaginatedList', 'PURCHASED']) {
    assert.equal(mod.extractCandidates(`\`${ident}\``).size, 0, `${ident} was treated as a tool name`);
  }
  assert.deepEqual(violations('Read `ParsedAddress` and `ValidationResult`.'), []);
});

test('stale kebab-case operation names are flagged', () => {
  assert.deepEqual(violations('Old names: `shipments-get`, `addresses-create-v1`.'), ['addresses-create-v1', 'shipments-get']);
});

test('sibling skill names are exempt from the kebab rule', () => {
  // `label-purchase` contains the verb "purchase", so only the exemption keeps it from being flagged.
  assert.deepEqual(violations('See `rate-shopping` and `label-purchase`.'), []);
  assert.deepEqual(violations('See `label-purchase`.', new Set()), ['label-purchase']);
});

test('snake_case identifiers are ignored', () => {
  // `GetTrack_status` starts like a tool name, so only the snake_case rule keeps it out.
  assert.deepEqual(violations('Set `address_line_1`, `Create_Shipment`, `GetTrack_status` and `get_rates`.'), []);
});

test('counts every tool reference it checked', () => {
  const { totalReferences } = mod.findViolations(
    [{ rel: 'a.md', text: '`CreateShipment` `GetTrack`' }, { rel: 'b.md', text: '`createWebhook` `GetTrack`' }],
    CATALOG,
    SLUGS,
  );
  assert.equal(totalReferences, 4);
});
