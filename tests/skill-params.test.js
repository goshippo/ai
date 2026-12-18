'use strict';

// The parameter-name check (scripts/check-skill-params.js) and the vendored
// input schemas it reads (tools/mcp-tool-schemas.json, written by
// scripts/vendor-mcp-tool-schemas.js). Fixtures under
// tests/fixtures/skill-params/ hold the real mistakes goshippo/ai#24 and #40
// fixed, the corrected text from main, and constructed cases.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const FIXTURES = path.join(__dirname, 'fixtures', 'skill-params');
const check = require('../scripts/check-skill-params.js');
const vendor = require('../scripts/vendor-mcp-tool-schemas.js');

const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/mcp-catalog.json'), 'utf8'));
const schemasText = fs.readFileSync(path.join(ROOT, 'tools/mcp-tool-schemas.json'), 'utf8');
const schemas = JSON.parse(schemasText);

function runOn(name, text, options = {}) {
  return check.runCheck({ files: [{ file: name, text }], catalog, schemas, allowlist: [], ...options });
}

function runFixture(name, options) {
  return runOn(name, fs.readFileSync(path.join(FIXTURES, name), 'utf8'), options);
}

const flagged = (r) => r.violations.map((v) => `${v.operation} ${v.field}`).sort();

// ---------------------------------------------------------------------------
// Vendored schemas

test('vendored schemas: one per catalog operation, no more, no fewer', () => {
  assert.deepStrictEqual(check.compareCatalog(catalog, schemas), []);
  assert.deepStrictEqual(Object.keys(schemas), catalog);
});

test('vendored schemas: a catalog operation without a schema, or a schema without one, is reported', () => {
  const { GetTrack, ...withoutGetTrack } = schemas;
  assert.ok(GetTrack);
  assert.match(check.compareCatalog(catalog, withoutGetTrack).join('\n'), /no schema: GetTrack/);
  assert.match(check.compareCatalog(catalog, { ...schemas, MadeUpOp: {} }).join('\n'), /not in tools\/mcp-catalog\.json: MadeUpOp/);
});

test('vendored schemas: hold only structure and match the vendoring script output', () => {
  for (const name of catalog) assert.deepStrictEqual(vendor.stripSchema(schemas[name]), schemas[name], name);
  assert.strictEqual(vendor.formatSchemas(schemas), schemasText);
});

test('vendoring: drops descriptions, examples and enums; keeps names, nesting and required', () => {
  const response = {
    name: 'GetTrack', kind: 'read', description: 'Returns tracking.',
    inputSchema: {
      type: 'object',
      properties: {
        TrackingNumber: { type: 'string', description: 'Tracking number', examples: ['9400'] },
        Carrier: { type: 'string', enum: ['usps', 'ups'] },
        extra: { type: 'object', properties: { a: { type: 'array', items: { type: 'string', maxLength: 5 } } } },
      },
      required: ['TrackingNumber', 'Carrier'],
    },
  };
  const out = vendor.buildVendoredSchemas(['GetTrack'], { GetTrack: response });
  assert.deepStrictEqual(out, {
    GetTrack: {
      type: 'object',
      properties: {
        Carrier: { type: 'string' },
        TrackingNumber: { type: 'string' },
        extra: { type: 'object', properties: { a: { type: 'array', items: { type: 'string' } } } },
      },
      required: ['Carrier', 'TrackingNumber'],
    },
  });
  assert.deepStrictEqual(JSON.parse(vendor.formatSchemas(out)), out);
  // An array of responses works the same as an object keyed by name.
  assert.deepStrictEqual(vendor.buildVendoredSchemas(['GetTrack'], [response]), out);
});

test('vendoring: refuses responses that do not match the catalog', () => {
  const r = { name: 'GetTrack', inputSchema: { type: 'object', properties: {} } };
  assert.throws(() => vendor.buildVendoredSchemas(['GetTrack', 'GetRate'], { GetTrack: r }), /missing: GetRate/);
  assert.throws(() => vendor.buildVendoredSchemas(['GetTrack'], { GetTrack: r, Extra: { ...r, name: 'Extra' } }), /not in the catalog: Extra/);
  assert.throws(() => vendor.buildVendoredSchemas(['GetRate'], { GetRate: r }), /keyed "GetRate" names "GetTrack"/);
});

// ---------------------------------------------------------------------------
// Real mistakes from goshippo/ai#24 and #40

test('PR #24 fixture: snake_case by-id names are flagged, with the right spelling suggested', () => {
  const r = runFixture('pr24-before.md');
  assert.deepStrictEqual(flagged(r), [
    'GetShipment shipment_id',
    'GetTrack carrier',
    'GetTrack tracking_number',
    'InitiateOauth2Signin carrier_account_id',
    'InitiateOauth2Signin redirect_url',
    'ListShipmentRatesByCurrencyCode currency_code',
    'ListShipmentRatesByCurrencyCode shipment_id',
    'deleteWebhook webhook_id',
  ]);
  const byField = Object.fromEntries(r.violations.map((v) => [`${v.operation} ${v.field}`, v]));
  assert.match(check.describeFinding(byField['GetShipment shipment_id']), /did you mean `ShipmentId`/);
  assert.match(check.describeFinding(byField['InitiateOauth2Signin redirect_url']), /did you mean `redirect_uri`/);
  assert.match(check.describeFinding(byField['deleteWebhook webhook_id']), /did you mean `webhookId`/);
  assert.strictEqual(byField['GetShipment shipment_id'].line, 11);
});

test('PR #40 fixture: wrong names in reference entries and in tracking prose are flagged', () => {
  const r = runFixture('pr40-before.md', { allowlist: check.ALLOWLIST });
  assert.deepStrictEqual(flagged(r), [
    'CreateAddress address_line_3',
    'CreateAddress company',
    'CreateAddress is_residential',
    'CreateBatch label_size',
    'CreateLiveRate carrier_accounts',
    'CreatePickup is_test',
    'CreateUserParcelTemplate mass_unit',
    'GetTrack carrier',
    'GetTrack tracking_number',
    'ListAddresses page',
    'ListAddresses results',
    'ListRefunds page',
    'ListRefunds results',
    'ParseAddress address_string',
    'RemoveShipmentsFromBatch shipment_ids',
  ]);
  const prose = r.violations.filter((v) => v.source === 'prose').map((v) => v.line);
  assert.deepStrictEqual(prose, [53, 53]);
  const removal = r.violations.find((v) => v.field === 'shipment_ids');
  assert.match(check.describeFinding(removal), /BatchId, body/);
});

test('the same entries as fixed on main pass', () => {
  const r = runFixture('fixed-on-main.md', { allowlist: check.ALLOWLIST });
  assert.deepStrictEqual(r.violations, []);
  assert.ok(r.refs.length >= 40, `only ${r.refs.length} references read`);
  // RemoveShipmentsFromBatch's BatchId and body pass only through the allowlist.
  assert.deepStrictEqual(r.allowlisted.map((v) => v.field).sort(), ['BatchId', 'body']);
});

// ---------------------------------------------------------------------------
// Nested paths, examples, response fields, and the #56 usage mistakes

test('nested paths, examples and response fields used as inputs are flagged', () => {
  const r = runFixture('must-flag.md');
  assert.deepStrictEqual(flagged(r), [
    'CreateBatch label_file_type',
    'CreateCustomsItem net_wieght',
    'CreateShipment address_from.street_1',
    'CreateShipment address_from.zipcode',
    'CreateShipment extra.is_returns',
    'CreateShipment extra.signature_confirmations',
    'CreateShipment parcels[].lenght',
    'CreateShipment parcels[].mass_units',
    'CreateTransaction label_filetype',
    'CreateTransaction rate.object_id',
    'CreateTransaction tracking_number',
    'GetShipment rates',
    'ListRefunds page',
    'ListRefunds results',
  ]);
  const notObject = r.violations.find((v) => v.field === 'rate.object_id');
  assert.match(check.describeFinding(notObject), /`rate` is a string/);
  const noParams = r.violations.find((v) => v.operation === 'ListRefunds');
  assert.match(check.describeFinding(noParams), /takes no input fields/);
  const typo = r.violations.find((v) => v.field === 'extra.is_returns');
  assert.match(check.describeFinding(typo), /did you mean `is_return`/);
});

test('valid nested paths pass', () => {
  const text = [
    'Call `CreateShipment` with `extra.is_return`, `parcels[].length` and `address_from.street1`.',
    'Call `CreateCustomsDeclaration` with `items[].origin_country` and `exporter_identification.tax_id.type`.',
    'Call `CreateBatch` with `batch_shipments[].shipment.address_to.zip`.',
  ].join('\n\n');
  const r = runOn('nested.md', text);
  assert.deepStrictEqual(r.violations, []);
  assert.strictEqual(r.refs.length, 6);
});

// ---------------------------------------------------------------------------
// Precision

test('responses, values, descriptions and other operations\' fields are not flagged', () => {
  const r = runFixture('must-not-flag.md');
  assert.deepStrictEqual(r.violations, []);
  const read = new Set(r.refs.map((x) => `${x.operation} ${x.field}`));
  // It still reads the inputs on those lines.
  for (const want of [
    'CreateTransaction rate', 'CreateTransaction label_file_type', 'CreateTransaction order',
    'GetBatch object_results', 'GetBatch page', 'GetBatch results',
    'CreateServiceGroup service_levels[].service_level_token', 'ListCarrierAccounts service_levels',
    'CreateParcel length', 'CreateParcel template',
    'GetShipment ShipmentId', 'ListTransactions rate', 'CreateShipment parcels',
    'CreateShipment extra.saturday_delivery', 'ListTransactions object_status',
  ]) assert.ok(read.has(want), `did not read ${want}`);
  // And none of the response fields, values or unbound examples.
  for (const never of [
    'CreateTransaction label_url', 'CreateTransaction tracking_number', 'GetBatch batch_shipments',
    'GetBatch creation_failed', 'GetTransaction object_created', 'GetShipment shipment',
    'CreateShipment street1', 'RemoveShipmentsFromBatch object_id', 'ParseAddress confidence',
    'ValidateAddress bogus_field', 'CreateAddress bogus_field', 'CreateServiceGroup FLAT_RATE',
  ]) assert.ok(!read.has(never), `read ${never}`);
});

test('a free-form object accepts any nested name; an operation with no inputs accepts none', () => {
  assert.deepStrictEqual(check.resolveField(schemas.CreateCarrierAccount, 'parameters.anything'), { ok: true });
  assert.deepStrictEqual(check.resolveField(schemas.listWebhooks, 'request.anything'), { ok: true });
  assert.strictEqual(check.resolveField(schemas.ListRefunds, 'page').ok, false);
});

// ---------------------------------------------------------------------------
// Allowlist

test('allowlist: an entry needs a reason', () => {
  const r = runOn('x.md', 'Call `GetShipment` with `shipment_id`.', {
    allowlist: [{ operation: 'GetShipment', field: 'shipment_id', reason: ' ' }],
  });
  assert.match(r.setup.join('\n'), /GetShipment shipment_id: needs a reason/);
});

test('allowlist: an entry suppresses only its own finding, only in its file when it names one', () => {
  const entry = { operation: 'GetShipment', field: 'shipment_id', reason: 'test', file: 'a.md' };
  const text = 'Call `GetShipment` with `shipment_id`.';
  const files = [{ file: 'a.md', text }, { file: 'b.md', text }];
  const r = check.runCheck({ files, catalog, schemas, allowlist: [entry] });
  assert.deepStrictEqual(r.allowlisted.map((v) => v.file), ['a.md']);
  assert.deepStrictEqual(r.violations.map((v) => v.file), ['b.md']);
  assert.deepStrictEqual(r.stale, []);
});

test('allowlist: an entry that suppresses nothing is reported as stale', () => {
  const entry = { operation: 'GetShipment', field: 'shipment_id', reason: 'fixed since' };
  const r = runOn('x.md', 'Call `GetShipment` with `ShipmentId`.', { allowlist: [entry] });
  assert.deepStrictEqual(r.violations, []);
  assert.deepStrictEqual(r.stale, [entry]);
});
