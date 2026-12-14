#!/usr/bin/env node
/**
 * build-openai-plugin.js, Packages Shippo's plugin for OpenAI's plugin
 * directory (one listing serves ChatGPT and Codex) as a single upload-ready
 * ZIP. The directory only updates a listing's bundled skills from a new
 * package ZIP, so this script builds that ZIP from the canonical skills.
 *
 * Output: dist/openai-plugin/shippo-openai-plugin.zip, with the package at the
 * archive root (no top folder, like the release ZIP OpenAI serves for the
 * current listing), plus the same tree unpacked in dist/openai-plugin/package/
 * for inspection:
 *
 *   .codex-plugin/plugin.json                  manifest (Codex format)
 *   assets/icon.png                            listing icon (logo and composerIcon)
 *   skills/<skill>/SKILL.md                    canonical skills/<skill>/SKILL.md
 *   skills/<skill>/agents/openai.yaml          per-skill interface metadata
 *   skills/<skill>/shippo/references/*.md      canonical skills/shippo/references/,
 *                                              only in skills that cite them
 *
 * Sources:
 *   providers/openai/plugin/.codex-plugin/plugin.json          hand-edited manifest
 *   providers/openai/plugin/assets/icon.png                    the listing icon
 *                                                              (Shippo's logo, as
 *                                                              the listing shows it)
 *   providers/openai/plugin/skills/<skill>/agents/openai.yaml  hand-edited
 *   skills/<skill>/ (every file but README.md) and skills/shippo/references/*.md
 *
 * The manifest `version` is the listing's package version. It is independent
 * of package.json:version, and every upload must use a version OpenAI has not
 * seen for this plugin, so bump it before each upload.
 *
 * The package declares the listing's existing MCP connection in .mcp.json, as
 * OpenAI requires: it rejects a package that omits it, and an upload cannot
 * change its URL. Reviewer test credentials stay in OpenAI's dashboard; the
 * package never carries hooks, app references or credentials, and the check
 * below fails if it would.
 *
 * Rules enforced (OpenAI: developers.openai.com/plugins/deploy/submission and
 * /plugins/build/plugins; skill metadata limits from the Codex client, which
 * ignores longer values):
 *   manifest   name is the listing's existing identifier (lowercase letters,
 *              digits, single hyphens, at most 64); semantic version;
 *              description (at most 4000) and author.name present; skills is
 *              "./skills/"; interface has displayName and shortDescription (at
 *              most 30 each), longDescription (at most 4000), developerName (at
 *              most 80), category, capabilities (an array), four HTTPS listing
 *              URLs with no embedded credentials, at most 3 unique default
 *              prompts of at most 128 characters, and logo + composerIcon that
 *              resolve to a square PNG, JPEG, WebP or SVG in the package, at
 *              least 48x48 (raster at most 4096 a side) and at most 5 MiB;
 *              mcpServers is "./.mcp.json". No hooks, apps, $schema,
 *              test_credentials, reviewer_instructions, or credential-like
 *              keys anywhere.
 *   mcp        .mcp.json declares exactly one server, named "shippo", at the
 *              listing's exact URL, with only url and extensions (no headers,
 *              API keys or bearer tokens), and OAuth with Dynamic Client
 *              Registration against the endpoints Shippo publishes.
 *   skills     the canonical skill set, each with an openai.yaml; SKILL.md
 *              frontmatter name (matching its folder, kebab-case, at most 64)
 *              and description (1 to 1024); openai.yaml holds only
 *              interface.display_name (at most 64), short_description and
 *              default_prompt (at most 1024 each); every
 *              references/<file>.md path and every relative Markdown link
 *              resolves from the citing file's folder inside the package.
 *   package    files at the archive root only; no README.md, portable
 *              mcp.json, .app.json, hooks, or root plugin.json; nothing that
 *              looks like a live secret; no unexpected files in
 *              providers/openai/plugin/ (assets must be referenced by the
 *              manifest).
 *
 * Zero dependencies: the ZIP writer (deflate via Node's zlib + a small CRC-32)
 * mirrors scripts/build-app-plugin.js, duplicated so this build does not touch
 * the Claude app-plugin footprint. Builds are deterministic (sorted entries,
 * fixed timestamps).
 *
 * Usage:
 *   node scripts/build-openai-plugin.js              # build the ZIP
 *   node scripts/build-openai-plugin.js --check      # validate only, write nothing
 *   node scripts/build-openai-plugin.js --out <dir>  # build into another directory
 *
 * Exports checkPlugin(), collectPackage(), buildPlugin() and run() for
 * tests/openai-plugin.test.js.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const { readFrontmatter } = require('./check-antigravity-plugin.js');

const ROOT = path.resolve(__dirname, '..');
const DEFAULTS = {
  sourceDir: path.join(ROOT, 'providers', 'openai', 'plugin'),
  skillsDir: path.join(ROOT, 'skills'),
  outDir: path.join(ROOT, 'dist', 'openai-plugin'),
};
const ZIP_NAME = 'shippo-openai-plugin.zip';
const STAGE_NAME = 'package';

// The existing listing's stable identifier. Changing it would not update the
// Shippo listing.
const PLUGIN_NAME = 'app-6a3be8ce7d0c81918cb8bcc8f6d0008e';
const MANIFEST_REL = '.codex-plugin/plugin.json';
const MCP_REL = '.mcp.json';
const MCP_FIELD = './.mcp.json';
// The listing's existing MCP connection. OpenAI rejects a package that omits it
// ("Removing the MCP isn't supported"), and an upload cannot change its URL (only
// OpenAI support can). The OAuth endpoints are the ones Shippo publishes at
// https://goshippo.com/.well-known/oauth-authorization-server.
const LISTING_MCP = {
  name: 'shippo',
  url: 'https://mcp.shippo.com/',
  auth: {
    type: 'oauth',
    authorizationUrl: 'https://goshippo.com/oauth/authorize',
    tokenUrl: 'https://goshippo.com/oauth/access_token',
    registrationUrl: 'https://goshippo.com/oauth/clients',
    client: { mode: 'dcr' },
    // The live connection's settings. An upload that leaves one out clears or
    // resets it when the version goes live; Shippo accepts only the scope "*".
    authorizationServerBase: 'https://goshippo.com',
    resource: 'https://mcp.shippo.com',
    baseScopes: [],
    defaultScopes: ['*'],
    oidcEnabled: false,
    // Not in OpenAI's auth field reference. OpenAI stores them with the uploaded
    // settings, but its "Review your MCP configuration" table lists both as Removed
    // whether or not the ZIP declares them (checked with 2.1.2 and 2.1.3 on
    // 2026-12-14): it reads the live values from the server's published metadata.
    // They stay here so the repo matches the uploaded 2.1.3 package. Values from
    // https://goshippo.com/.well-known/oauth-authorization-server.
    scopesSupported: ['*'],
    tokenEndpointAuthMethodsSupported: ['none'],
  },
};
// OAuth field names in the MCP auth block that are not credentials.
const MCP_NON_CREDENTIAL_KEYS = new Set(['authorizationUrl', 'tokenUrl', 'registrationUrl', 'tokenEndpointAuthMethod', 'tokenEndpointAuthMethodsSupported', 'authorizationServerBase']);
const SKILLS_FIELD = './skills/';
const OPENAI_YAML_REL = 'agents/openai.yaml';
const REFS_REL = 'shippo/references';

const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
// semver.org's recommended pattern.
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;
const COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

const ROOT_KEYS = new Set([
  'name', 'version', 'description', 'author', 'homepage', 'repository', 'license',
  'keywords', 'skills', 'mcpServers', 'interface', 'extensions', 'id',
]);
const INTERFACE_KEYS = new Set([
  'displayName', 'shortDescription', 'longDescription', 'developerName', 'category',
  'capabilities', 'websiteURL', 'supportURL', 'privacyPolicyURL', 'termsOfServiceURL',
  'defaultPrompt', 'brandColor', 'brandColorDark', 'composerIcon', 'composerIconDark',
  'logo', 'logoDark',
]);
const LISTING_URLS = ['websiteURL', 'supportURL', 'privacyPolicyURL', 'termsOfServiceURL'];
const ICON_FIELDS = { logo: true, composerIcon: true, logoDark: false, composerIconDark: false };
const ICON_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg']);
const MAX_ICON_BYTES = 5 * 1024 * 1024;

// Keys that must not appear at any depth of the manifest or an openai.yaml.
const FORBIDDEN_KEYS = {
  hooks: 'plugins with lifecycle hooks are not eligible for the public directory',
  apps: 'packages with app references (apps / .app.json) cannot be submitted',
  test_credentials: 'OpenAI rejects it in ZIP metadata; reviewer credentials go in the dashboard\'s Review details',
  reviewer_instructions: 'OpenAI rejects it in ZIP metadata; reviewer access goes in the dashboard\'s Review details',
  $schema: 'omit $schema from a Codex-format manifest',
};
const CREDENTIAL_KEY_RE = /(secret|passw(or)?d|credential|api[_-]?key|token|bearer|authorization|private[_-]?key)/i;

// Files that must never be packaged (matched on the file name at any depth).
const FORBIDDEN_FILES = {
  'mcp.json': 'a Codex-format package declares its MCP server in the root .mcp.json; a portable mcp.json is not read',
  '.app.json': 'packages with app references (apps / .app.json) cannot be submitted',
  'hooks.json': 'plugins with lifecycle hooks are not eligible for the public directory',
  'README.md': 'READMEs are not part of the package',
};

// Live-secret shapes (same families as the repo's pre-commit hook).
const SECRET_PATTERNS = [
  ['a Shippo API token', /shippo_(?:live|test)_[a-f0-9]{40}/],
  ['an API secret key', /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/],
  ['an AWS access key id', /\bAKIA[0-9A-Z]{16}\b/],
  ['a GitHub token', /\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{20,})/],
  ['a Slack token', /\bxox[baprs]-[A-Za-z0-9-]{10,}/],
  ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
];
const TEXT_EXTENSIONS = new Set(['.md', '.json', '.yaml', '.yml', '.txt']);

// Codex ignores skill interface values past these lengths (codex-rs skills interface.rs).
const YAML_INTERFACE_LIMITS = { display_name: 64, short_description: 1024, default_prompt: 1024 };

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// Length in characters (code points), as OpenAI and Codex count them.
function charLength(s) {
  return [...s].length;
}

function byName(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function walk(dir, baseRel = '') {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => byName(a.name, b.name));
  for (const entry of entries) {
    if (entry.name === '.DS_Store') continue;
    const abs = path.join(dir, entry.name);
    const rel = baseRel ? `${baseRel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walk(abs, rel));
    else out.push({ abs, rel });
  }
  return out;
}

function canonicalSkillNames(skillsDir) {
  if (!fs.existsSync(skillsDir)) return [];
  return fs.readdirSync(skillsDir, { withFileTypes: true })
    .filter(e => e.isDirectory() && fs.existsSync(path.join(skillsDir, e.name, 'SKILL.md')))
    .map(e => e.name)
    .sort(byName);
}

function checkText(errors, where, value, { max, min = 1 }) {
  if (typeof value !== 'string' || charLength(value.trim()) < min) {
    errors.push(`${where} is required (a non-empty string)`);
    return false;
  }
  if (charLength(value) > max) {
    errors.push(`${where} must be at most ${max} characters (got ${charLength(value)})`);
    return false;
  }
  return true;
}

function checkHttpsUrl(errors, where, value, max) {
  if (typeof value !== 'string' || !value) {
    errors.push(`${where} is required (an https:// URL)`);
    return;
  }
  let u;
  try {
    u = new URL(value);
  } catch {
    errors.push(`${where} is not a valid URL: ${JSON.stringify(value)}`);
    return;
  }
  if (u.protocol !== 'https:') errors.push(`${where} must use https:// (got ${JSON.stringify(value)})`);
  if (u.username || u.password) errors.push(`${where} must not embed credentials`);
  if (charLength(value) > max) errors.push(`${where} must be at most ${max} characters`);
}

// Walk an object and report forbidden or credential-like keys at any depth.
function scanKeys(errors, label, value, trail = [], allowed = new Set()) {
  if (Array.isArray(value)) {
    value.forEach((v, i) => scanKeys(errors, label, v, [...trail, String(i)], allowed));
    return;
  }
  if (!isObject(value)) return;
  for (const [key, child] of Object.entries(value)) {
    const where = `${label}: ${[...trail, key].join('.')}`;
    if (Object.prototype.hasOwnProperty.call(FORBIDDEN_KEYS, key)) {
      errors.push(`${where} is not allowed: ${FORBIDDEN_KEYS[key]}`);
    } else if (CREDENTIAL_KEY_RE.test(key) && !allowed.has(key)) {
      errors.push(`${where} looks like a credential; credentials never go in the package`);
    }
    scanKeys(errors, label, child, [...trail, key], allowed);
  }
}

// ---------------------------------------------------------------------------
// openai.yaml: a flat `interface:` map of quoted strings. Anything richer is
// rejected loudly rather than half-read.
// ---------------------------------------------------------------------------

function parseScalar(raw) {
  if (raw.startsWith('"')) {
    if (!/^"(?:[^"\\]|\\.)*"$/.test(raw)) return { error: `unterminated or malformed double-quoted string: ${raw}` };
    try {
      return { value: JSON.parse(raw) };
    } catch {
      return { error: `unsupported escape in double-quoted string: ${raw}` };
    }
  }
  if (raw.startsWith('\'')) {
    if (!/^'(?:[^']|'')*'$/.test(raw)) return { error: `malformed single-quoted string: ${raw}` };
    return { value: raw.slice(1, -1).replace(/''/g, '\'') };
  }
  if (/^[>|&*!%@`{[\-]/.test(raw) || / #/.test(raw)) {
    return { error: `unsupported YAML value (quote it): ${raw}` };
  }
  return { value: raw };
}

function parseOpenAIYaml(text) {
  const doc = {};
  let current = null;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, '');
    const n = i + 1;
    if (!line.trim() || /^\s*#/.test(line)) continue;
    if (/\t/.test(line)) return { error: `line ${n}: tabs are not allowed` };
    let m = line.match(/^([A-Za-z_][\w-]*):\s*$/);
    if (m) {
      if (Object.prototype.hasOwnProperty.call(doc, m[1])) return { error: `line ${n}: duplicate key "${m[1]}"` };
      current = doc[m[1]] = {};
      continue;
    }
    m = line.match(/^ {2}([A-Za-z_][\w-]*):\s*(\S.*)$/);
    if (m && current) {
      if (Object.prototype.hasOwnProperty.call(current, m[1])) return { error: `line ${n}: duplicate key "${m[1]}"` };
      const scalar = parseScalar(m[2].trim());
      if (scalar.error) return { error: `line ${n}: ${scalar.error}` };
      current[m[1]] = scalar.value;
      continue;
    }
    return { error: `line ${n}: unsupported YAML (expected "interface:" followed by two-space-indented "key: \\"value\\"" lines)` };
  }
  return { value: doc };
}

function checkOpenAIYaml(errors, where, text) {
  const parsed = parseOpenAIYaml(text);
  if (parsed.error) {
    errors.push(`${where}: ${parsed.error}`);
    return;
  }
  const doc = parsed.value;
  scanKeys(errors, where, doc);
  for (const key of Object.keys(doc)) {
    if (key === 'dependencies') {
      errors.push(`${where}: dependencies is not allowed: the package declares its one MCP server in .mcp.json, not per skill`);
    } else if (key !== 'interface') {
      errors.push(`${where}: unexpected top-level key "${key}" (only interface is packaged)`);
    }
  }
  const iface = doc.interface;
  if (!isObject(iface)) {
    errors.push(`${where}: interface is required`);
    return;
  }
  for (const key of Object.keys(iface)) {
    if (!Object.prototype.hasOwnProperty.call(YAML_INTERFACE_LIMITS, key)) {
      errors.push(`${where}: unexpected interface key "${key}" (expected ${Object.keys(YAML_INTERFACE_LIMITS).join(', ')})`);
    }
  }
  for (const [key, max] of Object.entries(YAML_INTERFACE_LIMITS)) {
    checkText(errors, `${where}: interface.${key}`, iface[key], { max });
  }
}

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

function checkManifest(errors, m) {
  const where = MANIFEST_REL;
  if (!isObject(m)) {
    errors.push(`${where}: must be a JSON object`);
    return;
  }
  scanKeys(errors, where, m);
  for (const key of Object.keys(m)) {
    if (!ROOT_KEYS.has(key) && !Object.prototype.hasOwnProperty.call(FORBIDDEN_KEYS, key)) {
      errors.push(`${where}: unknown top-level key "${key}"`);
    }
  }

  if (typeof m.name !== 'string' || !NAME_RE.test(m.name) || m.name.length > 64) {
    errors.push(`${where}: name must be lowercase letters, digits and single hyphens, at most 64 characters (got ${JSON.stringify(m.name)})`);
  } else if (m.name !== PLUGIN_NAME) {
    errors.push(`${where}: name must stay "${PLUGIN_NAME}", the existing listing's identifier (got ${JSON.stringify(m.name)})`);
  }
  if (typeof m.version !== 'string' || !SEMVER_RE.test(m.version)) {
    errors.push(`${where}: version must be a semantic version such as 2.1.0 (got ${JSON.stringify(m.version)})`);
  }
  checkText(errors, `${where}: description`, m.description, { max: 4000 });
  if (!isObject(m.author)) {
    errors.push(`${where}: author is required (an object with name)`);
  } else {
    checkText(errors, `${where}: author.name`, m.author.name, { max: 120 });
    if ('email' in m.author) checkText(errors, `${where}: author.email`, m.author.email, { max: 320 });
    if ('url' in m.author) checkHttpsUrl(errors, `${where}: author.url`, m.author.url, 2048);
  }
  if ('homepage' in m) checkHttpsUrl(errors, `${where}: homepage`, m.homepage, 2048);
  if (m.mcpServers !== MCP_FIELD) {
    errors.push(`${where}: mcpServers must be "${MCP_FIELD}" (the listing's existing MCP connection; OpenAI rejects a package that omits it; got ${JSON.stringify(m.mcpServers)})`);
  }
  if (m.skills !== SKILLS_FIELD) {
    errors.push(`${where}: skills must be "${SKILLS_FIELD}" (a Codex-format package names its skills directory here; got ${JSON.stringify(m.skills)})`);
  }
  if ('keywords' in m && (!Array.isArray(m.keywords) || m.keywords.length > 25 || m.keywords.some(k => typeof k !== 'string'))) {
    errors.push(`${where}: keywords must be an array of at most 25 strings`);
  }

  const i = m.interface;
  if (!isObject(i)) {
    errors.push(`${where}: interface is required`);
    return;
  }
  for (const key of Object.keys(i)) {
    if (!INTERFACE_KEYS.has(key)) errors.push(`${where}: unknown interface key "${key}"`);
  }
  checkText(errors, `${where}: interface.displayName`, i.displayName, { max: 30 });
  checkText(errors, `${where}: interface.shortDescription`, i.shortDescription, { max: 30 });
  checkText(errors, `${where}: interface.longDescription`, i.longDescription, { max: 4000 });
  checkText(errors, `${where}: interface.developerName`, i.developerName, { max: 80 });
  checkText(errors, `${where}: interface.category`, i.category, { max: Infinity });
  if (!Array.isArray(i.capabilities)) {
    errors.push(`${where}: interface.capabilities is required (an array; [] if there are none)`);
  } else if (i.capabilities.length > 20) {
    errors.push(`${where}: interface.capabilities must have at most 20 entries`);
  } else {
    i.capabilities.forEach((c, n) => checkText(errors, `${where}: interface.capabilities[${n}]`, c, { max: 120 }));
  }
  for (const key of LISTING_URLS) checkHttpsUrl(errors, `${where}: interface.${key}`, i[key], 1024);

  if ('defaultPrompt' in i) {
    const prompts = typeof i.defaultPrompt === 'string' ? [i.defaultPrompt] : i.defaultPrompt;
    if (!Array.isArray(prompts)) {
      errors.push(`${where}: interface.defaultPrompt must be a string or an array of strings`);
    } else {
      if (prompts.length > 3) errors.push(`${where}: interface.defaultPrompt allows at most 3 prompts (got ${prompts.length})`);
      const seen = new Set();
      prompts.forEach((p, n) => {
        const at = `${where}: interface.defaultPrompt[${n}]`;
        if (!checkText(errors, at, p, { max: 128 })) return;
        if (seen.has(p.trim().toLowerCase())) errors.push(`${at} repeats an earlier prompt; prompts must be unique`);
        seen.add(p.trim().toLowerCase());
        if (/(^|\s)@[A-Za-z0-9]/.test(p)) errors.push(`${at} must not @mention an app`);
      });
    }
  }
  for (const key of ['brandColor', 'brandColorDark']) {
    if (key in i && (typeof i[key] !== 'string' || !COLOR_RE.test(i[key]))) {
      errors.push(`${where}: interface.${key} must be #RRGGBB`);
    }
  }
  for (const [key, required] of Object.entries(ICON_FIELDS)) {
    if (required && !(key in i)) errors.push(`${where}: interface.${key} is required (a ./-relative path to an icon in the package)`);
  }
}

// ---------------------------------------------------------------------------
// Icons
// ---------------------------------------------------------------------------

function imageSize(name, data) {
  const ext = path.extname(name).toLowerCase();
  if (ext === '.png') {
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (data.length < 24 || !data.subarray(0, 8).equals(sig)) return null;
    return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  }
  if (ext === '.svg') {
    const tag = data.toString('utf8').match(/<svg\b[^>]*>/);
    if (!tag) return null;
    const attr = a => {
      const m = tag[0].match(new RegExp(`\\s${a}\\s*=\\s*["']([^"']*)["']`));
      return m ? m[1].trim() : null;
    };
    const num = v => (v !== null && /^\d+(\.\d+)?(px)?$/.test(v) ? parseFloat(v) : null);
    const w = num(attr('width'));
    const h = num(attr('height'));
    if (w !== null && h !== null) return { width: w, height: h };
    const vb = (attr('viewBox') || '').split(/[\s,]+/).map(Number);
    if (vb.length === 4 && vb.every(Number.isFinite)) return { width: vb[2], height: vb[3] };
    return null;
  }
  if (ext === '.jpg' || ext === '.jpeg') {
    if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return null;
    let p = 2;
    while (p + 9 < data.length) {
      if (data[p] !== 0xff) return null;
      const marker = data[p + 1];
      if (marker === 0xff) {
        p += 1; // fill byte
        continue;
      }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
        p += 2; // standalone marker, no length
        continue;
      }
      // Start-of-frame markers (C0 to CF, except DHT C4, JPG C8, DAC CC) carry the size.
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { width: data.readUInt16BE(p + 7), height: data.readUInt16BE(p + 5) };
      }
      p += 2 + data.readUInt16BE(p + 2);
    }
    return null;
  }
  if (ext === '.webp') {
    if (data.length < 30 || data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WEBP') return null;
    const chunk = data.toString('ascii', 12, 16);
    if (chunk === 'VP8 ') return { width: data.readUInt16LE(26) & 0x3fff, height: data.readUInt16LE(28) & 0x3fff };
    if (chunk === 'VP8L') {
      const bits = data.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (chunk === 'VP8X') return { width: data.readUIntLE(24, 3) + 1, height: data.readUIntLE(27, 3) + 1 };
    return null;
  }
  return null;
}

function checkIcons(errors, manifest, files) {
  const i = isObject(manifest) && isObject(manifest.interface) ? manifest.interface : {};
  for (const key of Object.keys(ICON_FIELDS)) {
    if (!(key in i)) continue;
    const where = `${MANIFEST_REL}: interface.${key}`;
    const v = i[key];
    if (typeof v !== 'string' || !v.startsWith('./') || v.split('/').includes('..')) {
      errors.push(`${where} must be a ./-relative path inside the package (got ${JSON.stringify(v)})`);
      continue;
    }
    const rel = v.slice(2);
    if (!ICON_EXTENSIONS.has(path.extname(rel).toLowerCase())) {
      errors.push(`${where} must be a PNG, JPEG, WebP or SVG file (got ${JSON.stringify(v)})`);
      continue;
    }
    const data = files.get(rel);
    if (!data) {
      errors.push(`${where} points at ${v}, which is not in the package`);
      continue;
    }
    if (data.length > MAX_ICON_BYTES) errors.push(`${where}: ${v} is larger than 5 MiB`);
    const size = imageSize(rel, data);
    if (!size) {
      errors.push(`${where}: ${v} is not a readable ${path.extname(rel).slice(1).toUpperCase()} image (could not read its dimensions)`);
    } else {
      if (size.width !== size.height) errors.push(`${where}: ${v} must be square (got ${size.width}x${size.height})`);
      if (Math.min(size.width, size.height) < 48) errors.push(`${where}: ${v} must be at least 48x48 (got ${size.width}x${size.height})`);
      if (path.extname(rel).toLowerCase() !== '.svg' && Math.max(size.width, size.height) > 4096) {
        errors.push(`${where}: ${v} must be at most 4096 px on each side`);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Package assembly + checks
// ---------------------------------------------------------------------------

function citesReferences(skillMd) {
  return skillMd.includes(`${REFS_REL}/`);
}

// Canonical skills cite a shared reference as `../shippo/references/<file>.md`,
// relative to skills/<skill>/ in this repo. The package gives each skill its own
// copy at skills/<skill>/shippo/references/, so the citation must drop the `../`
// to resolve from the skill's folder (compose-clawhub-digest.js does the same for
// the ClawHub bundle).
function rewriteReferencePaths(text) {
  return text.replace(/(^|[^\w./-])\.\.\/shippo\/references\//g, `$1${REFS_REL}/`);
}

// Any path that ends in references/<file>.md, whatever prefix it carries, so a
// wrong prefix is resolved and reported rather than substring-matched.
const REFERENCE_PATH_RE = /(?<![\w./-])(?:\.{1,2}\/)*(?:[\w-]+\/)*references\/[\w.-]+\.md/g;

// Relative Markdown link targets ([text](target)), minus URLs and anchors.
function relativeLinks(text) {
  const out = [];
  const re = /\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
  let m;
  while ((m = re.exec(text))) {
    const target = m[1];
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(target) || target.startsWith('#') || target.startsWith('//')) continue;
    out.push(target.split('#')[0]);
  }
  return out.filter(Boolean);
}

function checkSource(errors, sourceDir, canonical) {
  if (!fs.existsSync(sourceDir)) {
    errors.push(`${sourceDir}: source directory not found`);
    return [];
  }
  const yamls = [];
  const assets = [];
  for (const { rel } of walk(sourceDir)) {
    const where = `providers/openai/plugin/${rel}`;
    const base = path.posix.basename(rel);
    if (Object.prototype.hasOwnProperty.call(FORBIDDEN_FILES, base)) {
      errors.push(`${where} is not allowed: ${FORBIDDEN_FILES[base]}`);
      continue;
    }
    if (rel === MANIFEST_REL || rel === MCP_REL) continue;
    const m = rel.match(/^skills\/([^/]+)\/agents\/openai\.yaml$/);
    if (m) {
      if (canonical.includes(m[1])) yamls.push(m[1]);
      else errors.push(`${where}: no canonical skill "${m[1]}" in skills/ (remove the file or add the skill)`);
    } else if (rel.startsWith('assets/')) {
      assets.push(rel);
    } else if (rel === 'plugin.json') {
      errors.push(`${where} is not allowed: a root plugin.json turns the package into the portable format, and OpenAI then ignores .codex-plugin/plugin.json`);
    } else {
      errors.push(`${where}: unexpected file (only ${MANIFEST_REL}, ${MCP_REL}, the icons the manifest names under assets/, and skills/<skill>/${OPENAI_YAML_REL} live here; skill content comes from skills/)`);
    }
  }
  return { yamls, assets };
}

/**
 * Assemble the package in memory and check it. Returns
 * { errors: string[], entries: [{ name, data }], manifest }.
 * Nothing is written.
 */
function collectPackage(opts = {}) {
  const { sourceDir, skillsDir } = { ...DEFAULTS, ...opts };
  const errors = [];
  const files = new Map();
  const add = (name, data) => {
    if (files.has(name)) errors.push(`${name}: produced twice (a canonical skill file collides with a provider file)`);
    files.set(name, data);
  };

  const canonical = canonicalSkillNames(skillsDir);
  if (canonical.length === 0) errors.push('skills/: no canonical skills found (expected skills/<name>/SKILL.md)');
  const { yamls, assets } = checkSource(errors, sourceDir, canonical);

  // Manifest.
  let manifest = null;
  const manifestPath = path.join(sourceDir, ...MANIFEST_REL.split('/'));
  if (!fs.existsSync(manifestPath)) {
    errors.push(`${MANIFEST_REL}: file not found in providers/openai/plugin/`);
  } else {
    const raw = fs.readFileSync(manifestPath);
    try {
      manifest = JSON.parse(raw.toString('utf8'));
      checkManifest(errors, manifest);
    } catch (e) {
      errors.push(`${MANIFEST_REL}: invalid JSON (${e.message})`);
    }
    add(MANIFEST_REL, raw);
  }

  // The listing's MCP connection.
  const mcpPath = path.join(sourceDir, MCP_REL);
  if (fs.existsSync(mcpPath)) add(MCP_REL, fs.readFileSync(mcpPath));

  // Icons: every file under assets/ must be one the manifest names.
  const named = new Set();
  const iface = isObject(manifest) && isObject(manifest.interface) ? manifest.interface : {};
  for (const key of Object.keys(ICON_FIELDS)) {
    if (typeof iface[key] === 'string' && iface[key].startsWith('./')) named.add(path.posix.normalize(iface[key].slice(2)));
  }
  for (const rel of assets) {
    if (manifest && !named.has(rel)) errors.push(`providers/openai/plugin/${rel}: not named by any icon field in the manifest (remove it)`);
    add(rel, fs.readFileSync(path.join(sourceDir, ...rel.split('/'))));
  }

  // Skills.
  const refFiles = walk(path.join(skillsDir, ...REFS_REL.split('/'))).filter(f => f.rel.endsWith('.md'));
  for (const skill of canonical) {
    const dir = path.join(skillsDir, skill);
    for (const f of walk(dir)) {
      if (path.posix.basename(f.rel) === 'README.md') continue;
      const data = fs.readFileSync(f.abs);
      add(`skills/${skill}/${f.rel}`, f.rel.endsWith('.md') ? Buffer.from(rewriteReferencePaths(data.toString('utf8')), 'utf8') : data);
    }
    if (!yamls.includes(skill)) {
      errors.push(`skills/${skill}: missing providers/openai/plugin/skills/${skill}/${OPENAI_YAML_REL}`);
    } else {
      add(`skills/${skill}/${OPENAI_YAML_REL}`, fs.readFileSync(path.join(sourceDir, 'skills', skill, ...OPENAI_YAML_REL.split('/'))));
    }
    const skillMd = files.get(`skills/${skill}/SKILL.md`).toString('utf8');
    if (citesReferences(skillMd)) {
      for (const f of refFiles) add(`skills/${skill}/${REFS_REL}/${f.rel}`, fs.readFileSync(f.abs));
    }
  }

  checkPackageEntries(errors, files, manifest, canonical);
  const entries = [...files.keys()].sort(byName).map(name => ({ name, data: files.get(name) }));
  return { errors, entries, manifest };
}

function checkPackageEntries(errors, files, manifest, canonical) {
  for (const [name, data] of files) {
    const segments = name.split('/');
    const base = segments[segments.length - 1];
    if (name !== MCP_REL && !['.codex-plugin', 'assets', 'skills'].includes(segments[0])) {
      errors.push(`${name}: unexpected path at the package root`);
    }
    if (Object.prototype.hasOwnProperty.call(FORBIDDEN_FILES, base)) errors.push(`${name} is not allowed: ${FORBIDDEN_FILES[base]}`);
    if (segments.slice(0, -1).includes('hooks')) errors.push(`${name} is not allowed: ${FORBIDDEN_KEYS.hooks}`);
    if (TEXT_EXTENSIONS.has(path.posix.extname(name).toLowerCase())) {
      const text = data.toString('utf8');
      for (const [label, re] of SECRET_PATTERNS) {
        if (re.test(text)) errors.push(`${name}: contains what looks like ${label}; credentials never go in the package`);
      }
    }
  }

  for (const skill of canonical) {
    const prefix = `skills/${skill}/`;
    const rel = `${prefix}SKILL.md`;
    const text = files.get(rel).toString('utf8');
    const fm = readFrontmatter(text);
    if (!fm) {
      errors.push(`${rel}: missing YAML frontmatter (name and description)`);
    } else {
      if (fm.name !== skill) errors.push(`${rel}: frontmatter name ${JSON.stringify(fm.name)} must match its folder "${skill}"`);
      if (typeof fm.name !== 'string' || !NAME_RE.test(fm.name) || fm.name.length > 64) {
        errors.push(`${rel}: frontmatter name must be kebab-case, 1 to 64 characters`);
      }
      if (typeof fm.description !== 'string' || !fm.description.trim() || charLength(fm.description) > 1024) {
        errors.push(`${rel}: frontmatter description must be 1 to 1024 characters (got ${typeof fm.description === 'string' ? charLength(fm.description) : 'none'})`);
      }
    }
    const yaml = files.get(`${prefix}${OPENAI_YAML_REL}`);
    if (yaml) checkOpenAIYaml(errors, `providers/openai/plugin/${prefix}${OPENAI_YAML_REL}`, yaml.toString('utf8'));

    // Every cited shared reference must be in this skill's bundle.
    const cited = new Set(text.match(new RegExp(`${REFS_REL}/[A-Za-z0-9_.-]+`, 'g')) || []);
    for (const ref of cited) {
      if (!files.has(`${prefix}${ref}`)) errors.push(`${rel}: cites ${ref}, which does not exist in skills/${REFS_REL}/`);
    }
  }

  // Every reference path in a bundled Markdown file must resolve from that file's folder.
  for (const [name, data] of files) {
    if (!name.endsWith('.md')) continue;
    for (const ref of data.toString('utf8').match(REFERENCE_PATH_RE) || []) {
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(name), ref));
      if (!files.has(resolved)) errors.push(`${name}: cites ${ref}, which does not resolve inside the package`);
    }
  }

  // Relative Markdown links must resolve inside the package.
  for (const [name, data] of files) {
    if (!name.endsWith('.md')) continue;
    for (const target of relativeLinks(data.toString('utf8'))) {
      let decoded = target;
      try {
        decoded = decodeURI(target);
      } catch {
        // Keep the raw target; it will not resolve and is reported below.
      }
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(name), decoded));
      if (!files.has(resolved)) errors.push(`${name}: link to ${target} does not resolve inside the package`);
    }
  }

  checkIcons(errors, manifest, files);
  checkMcp(errors, files);
}

// JSON with object keys sorted at every depth, so key order does not matter.
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}

// The root .mcp.json must declare the listing's existing MCP connection, exactly.
function checkMcp(errors, files) {
  const where = MCP_REL;
  const raw = files.get(MCP_REL);
  if (!raw) {
    errors.push(`${where}: missing; it declares the listing's existing MCP connection, and OpenAI rejects a package that omits it`);
    return;
  }
  let doc;
  try {
    doc = JSON.parse(raw.toString('utf8'));
  } catch (e) {
    errors.push(`${where}: invalid JSON (${e.message})`);
    return;
  }
  scanKeys(errors, where, doc, [], MCP_NON_CREDENTIAL_KEYS);
  if (!isObject(doc) || Object.keys(doc).length !== 1 || !isObject(doc.mcpServers)) {
    errors.push(`${where}: must be {"mcpServers": {...}} and nothing else`);
    return;
  }
  const servers = Object.entries(doc.mcpServers);
  if (servers.length !== 1) {
    errors.push(`${where}: must declare exactly one remote MCP server (got ${servers.length})`);
    return;
  }
  const [name, server] = servers[0];
  if (name !== LISTING_MCP.name) errors.push(`${where}: the server must be named "${LISTING_MCP.name}" (got ${JSON.stringify(name)})`);
  if (!isObject(server)) {
    errors.push(`${where}: mcpServers.${name} must be an object`);
    return;
  }
  const extra = Object.keys(server).filter(k => k !== 'url' && k !== 'extensions');
  if (extra.length) {
    errors.push(`${where}: mcpServers.${name} may only have url and extensions (found ${extra.join(', ')}); OpenAI does not support headers, API keys or fixed bearer tokens for public remote MCP servers`);
  }
  if (server.url !== LISTING_MCP.url) {
    errors.push(`${where}: url must be ${LISTING_MCP.url}, the listing's existing MCP URL exactly; an upload cannot change it (OpenAI support can) (got ${JSON.stringify(server.url)})`);
  }
  const ext = isObject(server.extensions) ? server.extensions : {};
  const extKeys = Object.keys(ext);
  if (extKeys.length !== 1 || extKeys[0] !== 'com.openai' || !isObject(ext['com.openai']) || Object.keys(ext['com.openai']).join() !== 'auth') {
    errors.push(`${where}: extensions must be {"com.openai": {"auth": {...}}} and nothing else`);
    return;
  }
  const auth = ext['com.openai'].auth;
  if (canonicalJson(auth) !== canonicalJson(LISTING_MCP.auth)) {
    errors.push(`${where}: extensions["com.openai"].auth must be exactly ${JSON.stringify(LISTING_MCP.auth)} (OAuth with Dynamic Client Registration against the endpoints Shippo publishes; got ${JSON.stringify(auth)})`);
  }
}

/** Check a plugin source (copies welcome). Returns a list of error strings. */
function checkPlugin(opts = {}) {
  return collectPackage(opts).errors;
}

// ---------------------------------------------------------------------------
// Minimal ZIP writer (deflate, method 8). Same format as build-app-plugin.js.
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const DOS_TIME = 0;
const DOS_DATE = ((2021 - 1980) << 9) | (1 << 5) | 1; // fixed: 2021-01-01

function buildZip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const compressed = zlib.deflateRawSync(data, { level: 9 });

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);
    locals.push(local, compressed);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt16LE(DOS_TIME, 12);
    cd.writeUInt16LE(DOS_DATE, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);
    central.push(cd);

    offset += local.length + compressed.length;
  }

  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...locals, centralBuf, eocd]);
}

// ---------------------------------------------------------------------------
// Build + CLI
// ---------------------------------------------------------------------------

/**
 * Check, then write <outDir>/package/ and <outDir>/shippo-openai-plugin.zip.
 * Writes nothing when the check fails. Returns { errors, zipPath, bytes, entries, version }.
 */
function buildPlugin(opts = {}) {
  const outDir = opts.outDir || DEFAULTS.outDir;
  const { errors, entries, manifest } = collectPackage(opts);
  if (errors.length) return { errors };

  const zip = buildZip(entries);
  fs.rmSync(outDir, { recursive: true, force: true });
  const stage = path.join(outDir, STAGE_NAME);
  for (const { name, data } of entries) {
    const abs = path.join(stage, ...name.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, data);
  }
  const zipPath = path.join(outDir, ZIP_NAME);
  fs.writeFileSync(zipPath, zip);
  return { errors: [], zipPath, bytes: zip.length, entries: entries.map(e => e.name), version: manifest.version };
}

function run(opts = {}) {
  const log = opts.log || console.log;
  const error = opts.error || console.error;
  if (opts.check) {
    const { errors, entries, manifest } = collectPackage(opts);
    if (errors.length) {
      error('OpenAI plugin check failed:');
      for (const e of errors) error(`  ✗ ${e}`);
      return 1;
    }
    log(`  ✓ OpenAI plugin package v${manifest.version}: ${entries.length} files meet OpenAI's directory rules (nothing written).`);
    return 0;
  }
  const result = buildPlugin(opts);
  if (result.errors.length) {
    error('OpenAI plugin build failed; nothing was written:');
    for (const e of result.errors) error(`  ✗ ${e}`);
    return 1;
  }
  log(`  ✓ ${path.relative(ROOT, result.zipPath) || result.zipPath} (v${result.version}, ${result.entries.length} files, ${result.bytes} bytes)`);
  log(`Upload it with "Create draft from ZIP" on the existing Shippo plugin in OpenAI's plugin dashboard. Every upload needs a manifest version OpenAI has not seen for this plugin.`);
  return 0;
}

function parseArgs(argv) {
  const opts = { check: argv.includes('--check') };
  const out = argv.indexOf('--out');
  if (out !== -1) {
    if (!argv[out + 1]) throw new Error('--out needs a directory');
    opts.outDir = path.resolve(argv[out + 1]);
  }
  return opts;
}

if (require.main === module) {
  process.exit(run(parseArgs(process.argv.slice(2))));
}

module.exports = {
  rewriteReferencePaths,
  checkPlugin,
  collectPackage,
  buildPlugin,
  buildZip,
  run,
  parseOpenAIYaml,
  DEFAULTS,
  PLUGIN_NAME,
  ZIP_NAME,
};
