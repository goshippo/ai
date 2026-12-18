#!/usr/bin/env node
/**
 * vendor-mcp-tool-schemas.js
 *
 * Writes tools/mcp-tool-schemas.json, the input schema of every operation in
 * tools/mcp-catalog.json, from the responses of the live server's
 * `shippo_describe_tool` (production hosted MCP, https://mcp.shippo.com).
 * scripts/check-skill-params.js checks the field names the skills give for
 * each operation against this file.
 *
 * Usage:
 *   node scripts/vendor-mcp-tool-schemas.js <describe-responses.json>
 *
 * The input file holds one `shippo_describe_tool` response per operation,
 * either as a JSON object keyed by operation name or as a JSON array. Each
 * response is the tool's JSON text: { name, category, kind, description,
 * inputSchema }.
 *
 * Only the structure the check uses is kept: `type`, `properties`, `items`,
 * `required` and `additionalProperties`. Descriptions, examples (some are
 * object IDs), enums, formats and length limits are dropped. Property names
 * are sorted and operations follow the catalog order, so a refresh diff shows
 * only real schema changes.
 *
 * Exit codes:
 *   0  file written
 *   1  input missing an operation, holding an extra one, or malformed
 */

'use strict';

const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..');
const CATALOG_PATH = path.join(REPO_ROOT, 'tools', 'mcp-catalog.json');
const SCHEMAS_PATH = path.join(REPO_ROOT, 'tools', 'mcp-tool-schemas.json');

const KEPT_KEYS = ['type', 'properties', 'items', 'required', 'additionalProperties'];

// Reduce a JSON-Schema node to the keys in KEPT_KEYS, recursively.
function stripSchema(node) {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) return node;
  const out = {};
  for (const key of KEPT_KEYS) {
    if (!(key in node)) continue;
    const value = node[key];
    if (key === 'properties') {
      out.properties = {};
      for (const name of Object.keys(value).sort()) {
        out.properties[name] = stripSchema(value[name]);
      }
    } else if (key === 'items' || key === 'additionalProperties') {
      out[key] = typeof value === 'object' ? stripSchema(value) : value;
    } else if (key === 'required') {
      out.required = [...value].sort();
    } else {
      out[key] = value;
    }
  }
  return out;
}

// Map of operation name -> describe response, from an object or an array.
function indexResponses(input) {
  const byName = new Map();
  const entries = Array.isArray(input)
    ? input.map((r) => [r && r.name, r])
    : Object.entries(input);
  for (const [key, response] of entries) {
    if (!response || typeof response !== 'object' || !response.inputSchema) {
      throw new Error(`response for "${key}" has no inputSchema`);
    }
    if (response.name !== undefined && response.name !== key) {
      throw new Error(`response keyed "${key}" names "${response.name}"`);
    }
    if (byName.has(key)) throw new Error(`duplicate response for "${key}"`);
    byName.set(key, response);
  }
  return byName;
}

// Build the vendored object, in catalog order. Throws when the responses and
// the catalog do not name the same operations.
function buildVendoredSchemas(catalog, input) {
  const byName = indexResponses(input);
  const missing = catalog.filter((name) => !byName.has(name));
  const extra = [...byName.keys()].filter((name) => !catalog.includes(name));
  if (missing.length || extra.length) {
    throw new Error(
      'responses and tools/mcp-catalog.json differ' +
      (missing.length ? `; missing: ${missing.join(', ')}` : '') +
      (extra.length ? `; not in the catalog: ${extra.join(', ')}` : '')
    );
  }
  const out = {};
  for (const name of catalog) out[name] = stripSchema(byName.get(name).inputSchema);
  return out;
}

// JSON text with each leaf schema (a node with no `properties` and no object
// `items` below it) on one line, so the file stays short and a refresh diff
// shows one line per changed field.
function formatSchemas(schemas) {
  const isLeaf = (node) =>
    node === null || typeof node !== 'object' || Array.isArray(node) ||
    (!node.properties && !(node.items && typeof node.items === 'object' && !isLeaf(node.items)));
  const fmt = (node, pad) => {
    if (isLeaf(node)) return JSON.stringify(node);
    const inner = pad + '  ';
    const parts = Object.keys(node).map((key) => {
      const value = node[key];
      let text;
      if (key === 'properties') {
        const names = Object.keys(value);
        text = names.length === 0
          ? '{}'
          : '{\n' + names.map((n) => `${inner}  ${JSON.stringify(n)}: ${fmt(value[n], inner + '  ')}`).join(',\n') + `\n${inner}}`;
      } else {
        text = fmt(value, inner);
      }
      return `${inner}${JSON.stringify(key)}: ${text}`;
    });
    return '{\n' + parts.join(',\n') + `\n${pad}}`;
  };
  const ops = Object.keys(schemas).map((name) => `  ${JSON.stringify(name)}: ${fmt(schemas[name], '  ')}`);
  return '{\n' + ops.join(',\n') + '\n}\n';
}

function main(argv) {
  const inputPath = argv[0];
  if (!inputPath) {
    console.error('usage: node scripts/vendor-mcp-tool-schemas.js <describe-responses.json>');
    process.exit(1);
  }
  const catalog = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));
  const input = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  let schemas;
  try {
    schemas = buildVendoredSchemas(catalog, input);
  } catch (err) {
    console.error(`vendor-mcp-tool-schemas: ${err.message}`);
    process.exit(1);
  }
  fs.writeFileSync(SCHEMAS_PATH, formatSchemas(schemas));
  console.log(
    `vendor-mcp-tool-schemas: wrote ${Object.keys(schemas).length} operation schemas ` +
    `to ${path.relative(REPO_ROOT, SCHEMAS_PATH)}.`
  );
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { stripSchema, buildVendoredSchemas, formatSchemas };
