#!/usr/bin/env node
/**
 * check-skill-params.js
 *
 * Checks the field names the skills give for a specific hosted MCP operation
 * against that operation's input schema in tools/mcp-tool-schemas.json
 * (vendored from the live server's `shippo_describe_tool`, see
 * scripts/vendor-mcp-tool-schemas.js). Nested paths are followed, for example
 * `address_from.street1`, `parcels[].length`, `extra.is_return`.
 *
 * check-tool-references.js checks operation NAMES; this checks the field names
 * passed TO an operation. It reads only places where a field is clearly tied
 * to one operation, because a check that guesses gets ignored:
 *
 *   1. Reference entries: under a heading that starts with a backticked
 *      operation (### `CreateShipment`), the backticked names in a
 *      "- **Required:**" / "**Optional:**" / "**Parameter:**" /
 *      "**Conditionally required:**" / "**Or ...:**" / "**US needs:**" /
 *      "**International needs:**" bullet, and in "**Each `field` entry:**"
 *      (as field[].name). Text inside parentheses is a description, not a
 *      field, and the list stops at the first other operation name.
 *   2. Prose: "`Operation` with `a`, `b` and `c`" and "`Operation` (`a`)".
 *      Only a run of backticked names right after "with" or "(" counts;
 *      "with the rate's `shipment`" does not.
 *      Also "set `a` [to `v`] on the shipment's `extra` field", read as
 *      CreateShipment `extra.a`.
 *   3. JSON examples: a fenced block that parses as a JSON object, tied to
 *      exactly one operation by the paragraph just above it, else by the
 *      section heading, else by a section paragraph saying its fields are
 *      "the same ones `Operation` takes". A block whose lead-in or heading
 *      talks about a response is skipped. An example of part of the input (an
 *      address for CreateShipment) is matched to the sub-object that holds all
 *      its keys.
 *
 * What an operation returns is not an input, so response text ("Response
 * includes:", "`GetTransaction`: label creation time (`object_created`)", a
 * "parse response" example) is never read as one. Field tables are not read:
 * which operation a table describes is not stated precisely enough.
 *
 * Every ALLOWLIST entry carries a reason, and the check fails on an entry that
 * no longer suppresses anything, so the list cannot go stale.
 *
 * Exit codes:
 *   0  every checked field exists in its operation's input schema
 *   1  a field is unknown, the schema file and the catalog disagree, or an
 *      allowlist entry is malformed or stale
 */

'use strict';

const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..');
const CATALOG_PATH = path.join(REPO_ROOT, 'tools', 'mcp-catalog.json');
const SCHEMAS_PATH = path.join(REPO_ROOT, 'tools', 'mcp-tool-schemas.json');
const SKILLS_DIR = path.join(REPO_ROOT, 'skills');
// Hand-edited ClawHub framing, canonical like skills/.
const EXTRA_SOURCES = [
  path.join(REPO_ROOT, 'providers', 'clawhub', 'skills', 'shippo', 'SKILL.md.template'),
];

const BATCH_CALL_CONVENTION =
  "The live schema nests BatchId and body under a stray `items` node; the operation's own " +
  'description says to call it as {"BatchId": "...", "body": [...]} and that schema-shaped ' +
  'calls fail. The skills follow the description.';

// A field the check flags that is nonetheless right. Each entry needs a
// reason. { operation, field, reason, file? }  (file limits it to one file)
// Add an entry only when the text is right and the check misread it, or the
// live schema is wrong; a field the skill gets wrong is fixed in the skill.
const ALLOWLIST = [
  { operation: 'AddShipmentsToBatch', field: 'BatchId', reason: BATCH_CALL_CONVENTION },
  { operation: 'AddShipmentsToBatch', field: 'body', reason: BATCH_CALL_CONVENTION },
  { operation: 'RemoveShipmentsFromBatch', field: 'BatchId', reason: BATCH_CALL_CONVENTION },
  { operation: 'RemoveShipmentsFromBatch', field: 'body', reason: BATCH_CALL_CONVENTION },
];

// ---------------------------------------------------------------------------
// Field-name tokens

// A field path: name, name.name, name[].name, ...
const FIELD_PATH_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\[\])?(?:\.[A-Za-z_][A-Za-z0-9_]*(?:\[\])?)*$/;

// The field name in a code span: `async: false` -> async,
// `object_results=creation_failed` -> object_results. Null when the span is
// not a field name (a value, an ALL_CAPS constant, a sentence).
function fieldFromCodeSpan(raw) {
  const name = raw.trim().split(/\s*[:=]\s*|\s+/)[0];
  if (!FIELD_PATH_RE.test(name)) return null;
  // Constants, not fields: SUCCESS, FLAT_RATE, PDF_4x6, NOEEI_30_37_a.
  const first = name.split(/[.[]/)[0];
  if (!/[a-z]/.test(first) || /^[A-Z0-9]+_/.test(first)) return null;
  return name;
}

// ---------------------------------------------------------------------------
// Markdown scanning

function lineAt(text, offset, firstLine) {
  let line = firstLine;
  for (let i = 0; i < offset && i < text.length; i += 1) if (text[i] === '\n') line += 1;
  return line;
}

// Index just past the backtick that closes the code span opening at `start`.
function codeSpanEnd(text, start) {
  const close = text.indexOf('`', start + 1);
  return close === -1 ? -1 : close + 1;
}

// Index just past the ")" that closes the "(" at `start`, skipping code spans.
function skipParens(text, start) {
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '`') {
      const end = codeSpanEnd(text, i);
      if (end === -1) return text.length;
      i = end - 1;
    } else if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return text.length;
}

const LIST_SEPARATOR_RE = /^(?:\s*,\s*(?:and\s+|or\s+)?|\s+(?:and|or)\s+|\s*\+\s*|\s*\/\s*)(?=`)/;

// A run of backticked field names starting at `pos`:
//   `a`, `b` (a description) and `c: value`
//   `a` set to the rate's `x`        (the words after "set to" are a value)
// Stops at anything else, at an operation name, or at a closing ")".
function scanFieldList(text, pos, ops) {
  const items = [];
  items.end = pos;
  while (pos < text.length && text[pos] === '`') {
    const end = codeSpanEnd(text, pos);
    if (end === -1) break;
    const raw = text.slice(pos + 1, end - 1);
    if (ops.has(raw.trim())) break;
    const field = fieldFromCodeSpan(raw);
    if (!field) break;
    items.push({ field, offset: pos });
    pos = end;
    const ws = /^\s*/.exec(text.slice(pos))[0].length;
    if (text[pos + ws] === '(') pos = skipParens(text, pos + ws);
    items.end = pos;
    let sep = LIST_SEPARATOR_RE.exec(text.slice(pos));
    if (!sep && /^\s*set to\b/.test(text.slice(pos))) {
      // Skip the value; continue only if a separator and a backtick follow
      // before the clause ends.
      let i = pos;
      for (; i < text.length; i += 1) {
        const ch = text[i];
        if (ch === '`') { const e = codeSpanEnd(text, i); if (e === -1) { i = text.length; break; } i = e - 1; continue; }
        if (ch === '(') { i = skipParens(text, i) - 1; continue; }
        if (ch === ')' || ch === ';' || ch === ':' || (ch === '.' && /\s|$/.test(text[i + 1] || ''))) break;
        sep = LIST_SEPARATOR_RE.exec(text.slice(i));
        if (sep) break;
      }
      pos = i;
    }
    if (!sep) break;
    pos += sep[0].length;
  }
  return items;
}

// The field lists of a reference-entry bullet: the list right after the
// label, and a list at the start of any later sentence or "or"/"plus" clause.
// Descriptions between lists ("filters `batch_shipments` by ...") are skipped,
// and nothing after another operation's name is read.
function scanEntryLists(text, ops) {
  const items = [];
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '(') { i = skipParens(text, i) - 1; continue; }
    if (ch === '`') {
      const end = codeSpanEnd(text, i);
      if (end === -1) break;
      if (ops.has(text.slice(i + 1, end - 1).trim())) break;
      i = end - 1;
      continue;
    }
    const m = /^(?:[.;]\s+|,?\s+(?:plus\s+)?(?:either|or)\s+(?:a\s+carrier\s+)?)(?=`)/i.exec(text.slice(i));
    // "e.g. `x`" lists example values, not a new list of fields.
    if (m && !(ch === '.' && /\b(?:e\.g|i\.e|etc|vs)$/i.test(text.slice(0, i)))) starts.push(i + m[0].length);
  }
  for (const s of starts) items.push(...scanFieldList(text, s, ops));
  return dedupe(items, (x) => x.offset);
}

const ENTRY_LABEL_RE = /^(?:required|optional|parameters?|conditionally required|or|us needs|international needs)\b/i;
const EACH_LABEL_RE = /^each `([A-Za-z_][A-Za-z0-9_.[\]]*)` (?:entry|entries|object|objects|item|items)\b/i;
const RESPONSE_WORDS_RE = /\b(?:response|responses|returns?|returned|output)\b/i;

function opsNamedIn(text, ops) {
  const found = new Set();
  for (const m of text.matchAll(/[A-Za-z][A-Za-z0-9]*/g)) if (ops.has(m[0])) found.add(m[0]);
  return [...found];
}

// JSON text of a fenced example, with "..." placeholders made valid.
function parseExample(body) {
  const text = body
    .replace(/\{\s*(?:\.\.\.|…)\s*\}/g, '{}')
    .replace(/\[\s*(?:\.\.\.|…)\s*\]/g, '[]')
    .replace(/^\s*(?:\.\.\.|…)\s*,?\s*$/gm, '')
    .replace(/,(\s*[}\]])/g, '$1');
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

// Field paths of a parsed example: { path: 'a.b[].c', key: 'c' }.
function examplePaths(value, prefix = '') {
  const out = [];
  for (const [key, child] of Object.entries(value)) {
    const p = prefix ? `${prefix}.${key}` : key;
    out.push({ path: p, key });
    if (Array.isArray(child)) {
      for (const el of child) {
        if (el && typeof el === 'object' && !Array.isArray(el)) out.push(...examplePaths(el, `${p}[]`));
      }
    } else if (child && typeof child === 'object') {
      out.push(...examplePaths(child, p));
    }
  }
  return dedupe(out, (x) => x.path);
}

function dedupe(list, keyOf) {
  const seen = new Set();
  return list.filter((x) => { const k = keyOf(x); if (seen.has(k)) return false; seen.add(k); return true; });
}

/**
 * Field references in one markdown file.
 * Returns [{ file, line, operation, field, source, exampleKeys? }]; an
 * example's `exampleKeys` (its top-level keys) let runCheck find which part
 * of the input it shows.
 */
function extractReferences(text, file, ops) {
  const lines = text.split('\n');
  const refs = [];
  let heading = null;       // { text, line, level }
  let section = null;       // { op, level, text }: "the same ones `Op` takes"
  let entryOp = null;       // operation of the current reference entry
  let lastBlock = null;     // last prose block since the heading
  let block = null;         // prose block being collected
  let fence = null;         // { marker, startLine, body: [] }

  const flushBlock = () => {
    if (!block) return;
    scanBlock(block);
    lastBlock = block;
    block = null;
  };

  const scanBlock = (b) => {
    const t = b.text;
    // Reference entry bullets.
    if (entryOp) {
      const m = /^\s*[-*]\s+\*\*(.+?)\*\*:?\s*/.exec(t);
      if (m) {
        const label = m[1].replace(/:\s*$/, '').trim();
        const each = EACH_LABEL_RE.exec(label);
        if (each || ENTRY_LABEL_RE.test(label)) {
          const prefix = each ? `${each[1].replace(/\[\]$/, '')}[].` : '';
          const rest = m.index + m[0].length;
          for (const item of scanEntryLists(t.slice(rest), ops)) {
            refs.push({ file, line: lineAt(t, rest + item.offset, b.line), operation: entryOp, field: prefix + item.field, source: 'reference entry' });
          }
        }
      }
    }
    // Prose: `Op` with `a`, ... and `Op` (`a`).
    for (const m of t.matchAll(/`([A-Za-z][A-Za-z0-9]*)`(\s+with:?\s+|\s*\(\s*)(?=`)/g)) {
      const op = m[1];
      if (!ops.has(op)) continue;
      const start = m.index + m[0].length;
      for (const item of scanFieldList(t, start, ops)) {
        refs.push({ file, line: lineAt(t, item.offset, b.line), operation: op, field: item.field, source: 'prose' });
      }
    }
    // Prose: "set `a` (and `b`) [to `v`] on|in the shipment's `extra` field"
    // names fields of CreateShipment's `extra` object.
    if (ops.has('CreateShipment')) {
      for (const m of t.matchAll(/\bset\s+(?=`)/gi)) {
        const items = scanFieldList(t, m.index + m[0].length, ops);
        if (!items.length) continue;
        if (!/^\s*(?:to\s+`[^`]*`\s+)?(?:on|in)\s+the shipment's\s+`extra`/i.test(t.slice(items.end))) continue;
        for (const item of items) {
          refs.push({ file, line: lineAt(t, item.offset, b.line), operation: 'CreateShipment', field: `extra.${item.field}`, source: 'prose' });
        }
      }
    }
    // A paragraph that says the section's fields are "the same ones `Op`
    // takes" ties the section's examples to Op.
    const same = /\bthe same ones `([A-Za-z][A-Za-z0-9]*)` takes\b/.exec(t);
    if (same && ops.has(same[1]) && heading) section = { op: same[1], level: heading.level, text: t };
  };

  const handleFence = (f) => {
    const leadIn = lastBlock ? lastBlock.text : '';
    let named = leadIn ? opsNamedIn(leadIn, ops) : [];
    let context = leadIn;
    if (named.length === 0 && heading) {
      named = opsNamedIn(heading.text, ops);
      context = `${leadIn}\n${heading.text}`;
    }
    if (named.length === 0 && section) {
      named = [section.op];
      context = `${leadIn}\n${heading ? heading.text : ''}\n${section.text}`;
    }
    if (named.length !== 1) return;
    if (RESPONSE_WORDS_RE.test(context)) return;
    const value = parseExample(f.body.join('\n'));
    if (!value) return;
    for (const { path: p, key } of examplePaths(value)) {
      const idx = f.body.findIndex((l) => l.includes(`"${key}"`));
      refs.push({
        file, line: f.startLine + 1 + Math.max(idx, 0), operation: named[0], field: p,
        source: 'example', exampleKeys: Object.keys(value),
      });
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const lineNo = i + 1;
    if (fence) {
      if (raw.trim().startsWith(fence.marker)) { handleFence(fence); fence = null; lastBlock = null; }
      else fence.body.push(raw);
      continue;
    }
    const fm = /^\s*(```+|~~~+)/.exec(raw);
    if (fm) { flushBlock(); fence = { marker: fm[1], startLine: lineNo, body: [] }; continue; }
    const hm = /^(#{1,6})\s+(.*)$/.exec(raw);
    if (hm) {
      flushBlock();
      const level = hm[1].length;
      if (section && level <= section.level) section = null;
      heading = { text: hm[2], line: lineNo, level };
      const em = /^`([A-Za-z][A-Za-z0-9]*)`/.exec(hm[2].trim());
      entryOp = em && ops.has(em[1]) ? em[1] : null;
      lastBlock = null;
      continue;
    }
    if (raw.trim() === '') { flushBlock(); continue; }
    const content = raw.replace(/^\s*>\s?/, '');
    const startsItem = /^\s*(?:[-*+]|\d+\.)\s/.test(content) || /^\s*\|/.test(content);
    if (startsItem) flushBlock();
    if (!block) block = { text: content, line: lineNo };
    else block.text += '\n' + content;
  }
  flushBlock();
  return refs;
}

// ---------------------------------------------------------------------------
// Schema resolution

function isFreeForm(node, isRoot) {
  if (!node || typeof node !== 'object') return false;
  if (node.additionalProperties && node.additionalProperties !== false) return true;
  return !isRoot && node.type === 'object' && node.properties === undefined;
}

function unwrapArrays(node) {
  while (node && node.type === 'array' && node.items && typeof node.items === 'object') node = node.items;
  return node;
}

/**
 * Resolve a field path in an operation's input schema.
 * { ok: true } or { ok: false, parent, missing, known, notObject }.
 */
function resolveField(schema, fieldPath) {
  let node = schema;
  let walked = '';
  const segments = fieldPath.split('.');
  for (let i = 0; i < segments.length; i += 1) {
    const name = segments[i].replace(/\[\]$/, '');
    node = unwrapArrays(node);
    if (isFreeForm(node, i === 0)) return { ok: true };
    if (!node || node.type !== 'object' || !node.properties) {
      return { ok: false, parent: walked, missing: name, known: [], notObject: node ? node.type : 'unknown' };
    }
    if (!Object.prototype.hasOwnProperty.call(node.properties, name)) {
      return { ok: false, parent: walked, missing: name, known: Object.keys(node.properties) };
    }
    node = node.properties[name];
    walked = walked ? `${walked}.${segments[i]}` : segments[i];
  }
  return { ok: true };
}

// Object sub-schemas of an operation, shallowest first: [{ path, node }].
function objectNodes(schema) {
  const out = [];
  const queue = [{ path: '', node: schema }];
  while (queue.length) {
    const { path: p, node } = queue.shift();
    const obj = unwrapArrays(node);
    if (!obj || !obj.properties) continue;
    out.push({ path: p, node: obj });
    for (const [name, child] of Object.entries(obj.properties)) {
      const childPath = p ? `${p}.${name}` : name;
      const isArray = child && child.type === 'array';
      queue.push({ path: isArray ? `${childPath}[]` : childPath, node: child });
    }
  }
  return out;
}

// For an example of part of the input, the path of the sub-object that holds
// all its top-level keys (or the most of them).
function exampleBase(schema, keys) {
  let best = { path: '', score: -1 };
  for (const { path: p, node } of objectNodes(schema)) {
    const score = keys.filter((k) => Object.prototype.hasOwnProperty.call(node.properties, k)).length;
    if (score === keys.length) return p;
    if (score > best.score) best = { path: p, score };
  }
  return best.score > 0 ? best.path : '';
}

const squash = (s) => s.toLowerCase().replace(/_/g, '');

// Edit distance, for "did you mean" on a misspelled name.
function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cur = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length];
}

function suggestion(missing, known) {
  const same = known.find((k) => squash(k) === squash(missing));
  if (same) return same;
  if (missing.length < 4) return null;
  const close = known.filter((k) => distance(squash(k), squash(missing)) <= 2);
  return close.length === 1 ? close[0] : null;
}

// ---------------------------------------------------------------------------
// The check

function validateAllowlist(allowlist) {
  const problems = [];
  for (const e of allowlist) {
    const id = `ALLOWLIST: ${e.operation} ${e.field}${e.file ? ` (${e.file})` : ''}`;
    if (!e.operation || !e.field) problems.push(`${id}: needs operation and field`);
    if (!e.reason || !String(e.reason).trim()) problems.push(`${id}: needs a reason`);
  }
  return problems;
}

function compareCatalog(catalog, schemas) {
  const names = Object.keys(schemas);
  const missing = catalog.filter((n) => !names.includes(n));
  const extra = names.filter((n) => !catalog.includes(n));
  const problems = [];
  if (missing.length) problems.push(`operations in tools/mcp-catalog.json with no schema: ${missing.join(', ')}`);
  if (extra.length) problems.push(`schemas for operations not in tools/mcp-catalog.json: ${extra.join(', ')}`);
  return problems;
}

/**
 * Check field references against the schemas.
 * files: [{ file (repo-relative), text }]
 */
function runCheck({ files, catalog, schemas, allowlist = ALLOWLIST }) {
  const ops = new Set(catalog);
  const setup = [...compareCatalog(catalog, schemas), ...validateAllowlist(allowlist)];
  const refs = [];
  for (const { file, text } of files) refs.push(...extractReferences(text, file, ops));

  const findings = [];
  const checked = [];
  for (const ref of refs) {
    const schema = schemas[ref.operation];
    if (!schema) continue; // unknown operation: check-tool-references reports it
    let field = ref.field;
    if (ref.source === 'example') {
      const base = exampleBase(schema, ref.exampleKeys);
      if (base) field = `${base}.${field}`;
    }
    const result = resolveField(schema, field);
    checked.push({ ...ref, field });
    if (!result.ok) findings.push({ ...ref, field, ...result });
  }

  const matches = (e, f) => e.operation === f.operation && e.field === f.field && (!e.file || e.file === f.file);
  const used = new Set();
  const violations = [];
  const allowlisted = [];
  for (const f of findings) {
    const a = allowlist.find((e) => matches(e, f));
    if (a) { used.add(a); allowlisted.push(f); continue; }
    // Name the top-level fields the allowlist accepts too, so the message
    // does not point only at a schema quirk.
    if (!f.parent && !f.notObject) {
      const extra = allowlist.filter((e) => e.operation === f.operation && !/[.[]/.test(e.field) && (!e.file || e.file === f.file)).map((e) => e.field);
      f.known = [...new Set([...f.known, ...extra])];
    }
    violations.push(f);
  }
  const stale = allowlist.filter((e) => !used.has(e));

  return { setup, refs: checked, violations, allowlisted, stale };
}

function describeFinding(f) {
  const where = f.parent ? `\`${f.parent}\`` : `\`${f.operation}\``;
  if (f.notObject) return `${where} is a ${f.notObject}, so it has no field \`${f.missing}\``;
  const hint = suggestion(f.missing, f.known);
  const known = f.known.length
    ? `${where} takes: ${f.known.slice(0, 12).join(', ')}${f.known.length > 12 ? ', ...' : ''}`
    : `${where} takes no input fields`;
  return `no input field \`${f.missing}\`${hint ? ` (did you mean \`${hint}\`?)` : ''}; ${known}`;
}

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.isFile() && entry.name.endsWith('.md')) out.push(full);
  }
  return out;
}

function main() {
  const catalog = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));
  if (!fs.existsSync(SCHEMAS_PATH)) {
    console.error(`check-skill-params: FAIL, ${path.relative(REPO_ROOT, SCHEMAS_PATH)} is missing.`);
    process.exit(1);
  }
  const schemas = JSON.parse(fs.readFileSync(SCHEMAS_PATH, 'utf8'));
  const paths = [...walk(SKILLS_DIR), ...EXTRA_SOURCES.filter((p) => fs.existsSync(p))];
  const files = paths.map((p) => ({ file: path.relative(REPO_ROOT, p), text: fs.readFileSync(p, 'utf8') }));
  const r = runCheck({ files, catalog, schemas });

  const ops = new Set(r.refs.map((x) => x.operation));
  const pairs = new Set(r.refs.map((x) => `${x.operation} ${x.field}`));
  const summary =
    `${r.refs.length} field reference(s) (${pairs.size} distinct operation/field pairs, ` +
    `${ops.size} operations) across ${files.length} file(s), against ` +
    `${Object.keys(schemas).length} input schemas in tools/mcp-tool-schemas.json`;

  const failed = r.setup.length || r.violations.length || r.stale.length;
  if (!failed) {
    console.log(`check-skill-params: OK, ${summary}; ${r.allowlisted.length} allowlisted.`);
    process.exit(0);
  }

  console.error('check-skill-params: FAIL');
  for (const p of r.setup) console.error(`  ${p}`);
  if (r.violations.length) {
    console.error('');
    console.error('Field names the skills give for an operation that its input schema does not have:');
    for (const f of r.violations) {
      console.error(`  ${f.file}:${f.line}  ${f.operation}  ${f.field} (${f.source}): ${describeFinding(f)}`);
    }
  }
  if (r.stale.length) {
    console.error('');
    console.error('Allowlist entries that no longer match a finding (remove them from scripts/check-skill-params.js):');
    for (const e of r.stale) console.error(`  ${e.operation} ${e.field}${e.file ? ` (${e.file})` : ''}`);
  }
  console.error('');
  console.error('Fix one of:');
  console.error('  1. The skill names the field wrong: correct it (a skill edit needs a version bump; see CONTRIBUTING.md)');
  console.error('  2. The server changed: refresh tools/mcp-tool-schemas.json (CONTRIBUTING.md, "Operation input schemas")');
  console.error('  3. The check misread the text: add an ALLOWLIST entry with a reason in scripts/check-skill-params.js');
  process.exit(1);
}

if (require.main === module) main();

module.exports = {
  ALLOWLIST,
  compareCatalog,
  extractReferences,
  resolveField,
  runCheck,
  describeFinding,
};
