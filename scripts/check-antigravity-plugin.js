#!/usr/bin/env node
/**
 * check-antigravity-plugin.js, Validates the Google Antigravity plugin at
 * providers/antigravity/plugin/ against the Marketplace rules Google documents
 * at https://antigravity.google/docs/build-plugins and
 * https://antigravity.google/docs/mcp.
 *
 * Google's own validator (`agy plugin validate`) is not a dependency of this
 * repo, so this is a zero-dependency stand-in that enforces the documented
 * rules plus a few repo rules:
 *
 *   plugin.json      Documented top-level keys only (the published schema sets
 *                    additionalProperties: false). Marketplace-required fields
 *                    present (name, displayName, description, version, logo,
 *                    suggestedPrompts, author). Kebab-case name, no "Plugin" /
 *                    "MCP" suffix and no other-product prefix on displayName,
 *                    1-2 sentence description of 120-160 characters, version
 *                    equal to package.json:version, at most 3 suggested
 *                    prompts (none that buys a label), https URLs, lowercase
 *                    keywords.
 *   logo             Relative path to a bundled .svg/.png/.jpg/.jpeg/.webp
 *                    inside the plugin; SVG and PNG must be square and at
 *                    least 128x128.
 *   mcp_config.json  Exactly one remote server, "shippo", whose serverUrl is
 *                    exactly https://mcp.shippo.com (it must match the OAuth
 *                    protected-resource "resource" value). No static auth
 *                    (headers, variables, client secrets), no stdio fields, no
 *                    unsupported transports (httpUrl, sseUrl).
 *   skills/          Same skill set as canonical skills/; each SKILL.md has a
 *                    kebab-case name (1-64 chars) matching its folder and a
 *                    1-1024 character description.
 *   other            README.md present; no files the Antigravity loader
 *                    ignores (.mcp.json, mcp.json, AGENTS.md) and no
 *                    .antigravity-plugin/plugin.json shadowing the root
 *                    manifest.
 *
 * Usage:
 *   node scripts/check-antigravity-plugin.js
 *
 * Exports validatePlugin() for tests/antigravity-plugin.test.js.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_PLUGIN_DIR = path.join(ROOT, 'providers', 'antigravity', 'plugin');

const MCP_URL = 'https://mcp.shippo.com';
const MCP_SERVER_KEY = 'shippo';

// Top-level keys of the documented manifest schema (build-plugins, "Full JSON schema").
const MANIFEST_KEYS = new Set([
  '$schema', 'name', 'displayName', 'description', 'version', 'disabled', 'logo',
  'suggestedPrompts', 'skills', 'author', 'homepage', 'repository', 'license',
  'keywords', 'extensions',
]);
// Fields the docs require for a Marketplace submission.
const MARKETPLACE_REQUIRED = [
  'name', 'displayName', 'description', 'version', 'logo', 'suggestedPrompts', 'author',
];
const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const LOGO_EXTENSIONS = new Set(['.svg', '.png', '.jpg', '.jpeg', '.webp']);
const MIN_LOGO_PX = 128;
// Server-entry fields that must never ship in this plugin.
const FORBIDDEN_SERVER_FIELDS = {
  headers: 'static auth headers (the hosted MCP authorizes per user over OAuth)',
  variables: 'credential variables (they install the plugin disabled and imply an API key)',
  command: 'a local stdio command (the plugin uses the hosted remote server)',
  args: 'stdio args', env: 'stdio env', cwd: 'stdio cwd',
  httpUrl: 'httpUrl (not supported by Antigravity; use serverUrl)',
  sseUrl: 'sseUrl (legacy SSE is not supported by Antigravity; use serverUrl)',
  authProviderType: 'authProviderType (Google credentials do not apply to Shippo)',
};
// Files the Antigravity loader ignores and `agy plugin validate` warns about.
const IGNORED_FILES = ['.mcp.json', 'mcp.json', 'AGENTS.md'];

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isHttpsUrl(v) {
  if (typeof v !== 'string') return false;
  try {
    return new URL(v).protocol === 'https:';
  } catch {
    return false;
  }
}

function readJson(file, errors, label) {
  if (!fs.existsSync(file)) {
    errors.push(`${label}: file not found`);
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    errors.push(`${label}: invalid JSON (${e.message})`);
    return null;
  }
}

// --- Logo dimensions --------------------------------------------------------

function pngSize(buf) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(sig)) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function svgSize(text) {
  const tag = text.match(/<svg\b[^>]*>/);
  if (!tag) return null;
  const attr = name => {
    const m = tag[0].match(new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`));
    return m ? m[1].trim() : null;
  };
  const num = v => (v !== null && /^\d+(\.\d+)?(px)?$/.test(v) ? parseFloat(v) : null);
  const width = num(attr('width'));
  const height = num(attr('height'));
  const vb = attr('viewBox');
  let vbSize = null;
  if (vb) {
    const parts = vb.split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts.every(Number.isFinite)) vbSize = { width: parts[2], height: parts[3] };
  }
  if (width !== null && height !== null) return { width, height, viewBox: vbSize };
  if (vbSize) return { width: vbSize.width, height: vbSize.height, viewBox: vbSize };
  return null;
}

function checkLogo(pluginDir, logo, errors) {
  if (typeof logo !== 'string' || !logo.trim()) {
    errors.push('plugin.json: logo must be a non-empty string');
    return;
  }
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(logo) || logo.startsWith('/') || logo.split(/[\\/]/).includes('..')) {
    errors.push(`plugin.json: logo must be a relative path to a file bundled inside the plugin (got ${JSON.stringify(logo)})`);
    return;
  }
  const ext = path.extname(logo).toLowerCase();
  if (!LOGO_EXTENSIONS.has(ext)) {
    errors.push(`plugin.json: logo must be .svg, .png, .jpg, .jpeg, or .webp (got ${JSON.stringify(logo)})`);
    return;
  }
  const abs = path.join(pluginDir, logo);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    errors.push(`plugin.json: logo file not found in the plugin: ${logo}`);
    return;
  }
  let size = null;
  if (ext === '.png') size = pngSize(fs.readFileSync(abs));
  else if (ext === '.svg') size = svgSize(fs.readFileSync(abs, 'utf8'));
  else return; // JPEG/WebP: existence only.
  if (!size) {
    errors.push(`plugin.json: could not read the dimensions of ${logo}`);
    return;
  }
  const square = s => Math.abs(s.width - s.height) < 0.01;
  if (!square(size) || (size.viewBox && !square(size.viewBox))) {
    errors.push(`plugin.json: logo must be a 1:1 square (got ${size.width}x${size.height})`);
  }
  if (Math.min(size.width, size.height) < MIN_LOGO_PX) {
    errors.push(`plugin.json: logo must be at least ${MIN_LOGO_PX}x${MIN_LOGO_PX}px (got ${size.width}x${size.height})`);
  }
}

// --- plugin.json ------------------------------------------------------------

function checkManifest(pluginDir, m, opts, errors) {
  if (!isObject(m)) {
    errors.push('plugin.json: must be a JSON object');
    return;
  }
  for (const key of Object.keys(m)) {
    if (!MANIFEST_KEYS.has(key)) errors.push(`plugin.json: unknown top-level key "${key}" (the manifest schema allows no extra keys)`);
  }
  for (const key of MARKETPLACE_REQUIRED) {
    if (!(key in m)) errors.push(`plugin.json: missing "${key}" (required for the Antigravity Marketplace)`);
  }

  if ('name' in m && (typeof m.name !== 'string' || !KEBAB.test(m.name))) {
    errors.push(`plugin.json: name must be lowercase kebab-case (got ${JSON.stringify(m.name)})`);
  }
  const brandPrefix = /^(antigravity|gemini|claude|cursor)\b/i;
  if (typeof m.name === 'string' && brandPrefix.test(m.name)) {
    errors.push('plugin.json: name must not lead with Antigravity, Gemini, Claude, or Cursor');
  }
  if ('displayName' in m) {
    if (typeof m.displayName !== 'string' || !m.displayName.trim()) {
      errors.push('plugin.json: displayName must be a non-empty string');
    } else {
      if (/\b(plugin|mcp)\s*$/i.test(m.displayName)) errors.push('plugin.json: displayName must not end with "Plugin" or "MCP"');
      if (brandPrefix.test(m.displayName)) errors.push('plugin.json: displayName must not lead with Antigravity, Gemini, Claude, or Cursor');
    }
  }
  if ('description' in m) {
    const d = m.description;
    if (typeof d !== 'string') {
      errors.push('plugin.json: description must be a string');
    } else {
      if (d.length < 120 || d.length > 160) errors.push(`plugin.json: description should be 120-160 characters (got ${d.length})`);
      const sentences = (d.match(/[.!?](\s|$)/g) || []).length;
      if (sentences < 1 || sentences > 2) errors.push(`plugin.json: description should be 1-2 sentences (got ${sentences})`);
    }
  }
  if ('version' in m) {
    if (typeof m.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(m.version)) {
      errors.push(`plugin.json: version must be MAJOR.MINOR.PATCH (got ${JSON.stringify(m.version)})`);
    } else if (opts.expectedVersion && m.version !== opts.expectedVersion) {
      errors.push(`plugin.json: version ${m.version} does not match package.json:version ${opts.expectedVersion} (run npm run sync)`);
    }
  }
  if ('logo' in m) checkLogo(pluginDir, m.logo, errors);
  if ('suggestedPrompts' in m) {
    const p = m.suggestedPrompts;
    if (!Array.isArray(p) || p.length < 1 || p.length > 3) {
      errors.push('plugin.json: suggestedPrompts must be an array of 1 to 3 prompts');
    } else {
      for (const s of p) {
        if (typeof s !== 'string' || !/\S/.test(s)) {
          errors.push('plugin.json: every suggested prompt must be a non-empty string');
        } else if (/\b(buy|purchase|print)\b[^.]*\blabels?\b/i.test(s)) {
          // A starter chip runs on one click; buying a label charges the account.
          errors.push(`plugin.json: suggested prompt must not buy a label: ${JSON.stringify(s)}`);
        }
      }
    }
  }
  if ('author' in m) {
    const a = m.author;
    if (typeof a === 'string') {
      if (!a.trim()) errors.push('plugin.json: author must not be empty');
    } else if (isObject(a)) {
      for (const k of Object.keys(a)) {
        if (!['name', 'email', 'url'].includes(k)) errors.push(`plugin.json: unknown author key "${k}"`);
      }
      if (typeof a.name !== 'string' || !a.name.trim()) errors.push('plugin.json: author.name is required');
      if ('url' in a && !isHttpsUrl(a.url)) errors.push('plugin.json: author.url must use https://');
    } else {
      errors.push('plugin.json: author must be a string or an object');
    }
  }
  for (const key of ['homepage', 'repository']) {
    if (key in m && !isHttpsUrl(m[key])) errors.push(`plugin.json: ${key} must be a public https:// URL`);
  }
  if ('license' in m && (typeof m.license !== 'string' || !m.license.trim())) {
    errors.push('plugin.json: license must be an SPDX identifier string');
  }
  if ('keywords' in m) {
    if (!Array.isArray(m.keywords) || m.keywords.some(k => typeof k !== 'string' || k !== k.toLowerCase())) {
      errors.push('plugin.json: keywords must be an array of lowercase strings');
    }
  }
  if ('disabled' in m && typeof m.disabled !== 'boolean') errors.push('plugin.json: disabled must be a boolean');
}

// --- mcp_config.json --------------------------------------------------------

function checkMcpConfig(cfg, errors) {
  if (!isObject(cfg)) {
    errors.push('mcp_config.json: must be a JSON object');
    return;
  }
  for (const key of Object.keys(cfg)) {
    if (key !== 'mcpServers') errors.push(`mcp_config.json: unexpected root key "${key}" (servers go under mcpServers)`);
  }
  const servers = cfg.mcpServers;
  if (!isObject(servers)) {
    errors.push('mcp_config.json: mcpServers must be an object');
    return;
  }
  const keys = Object.keys(servers);
  if (keys.length !== 1 || keys[0] !== MCP_SERVER_KEY) {
    errors.push(`mcp_config.json: mcpServers must hold exactly one server, "${MCP_SERVER_KEY}" (got ${JSON.stringify(keys)})`);
  }
  for (const [key, entry] of Object.entries(servers)) {
    const where = `mcp_config.json: mcpServers.${key}`;
    if (!isObject(entry)) {
      errors.push(`${where} must be an object`);
      continue;
    }
    for (const [field, why] of Object.entries(FORBIDDEN_SERVER_FIELDS)) {
      if (field in entry) errors.push(`${where} must not set ${why}`);
    }
    if (isObject(entry.oauth) && 'clientSecret' in entry.oauth) {
      errors.push(`${where}.oauth must not carry a clientSecret (never commit one to a published plugin)`);
    }
    if ('url' in entry && 'serverUrl' in entry) errors.push(`${where} must set serverUrl or url, not both`);
    const url = entry.serverUrl !== undefined ? entry.serverUrl : entry.url;
    if (url !== MCP_URL) {
      errors.push(`${where}.serverUrl must be exactly ${MCP_URL} (got ${JSON.stringify(url)})`);
    }
  }
}

// --- skills/ ----------------------------------------------------------------

// Minimal YAML frontmatter reader: top-level "key: value" pairs, quoted
// scalars, and folded/literal block scalars (">-", "|"). Enough for SKILL.md.
function readFrontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---(\n|$)/);
  if (!m) return null;
  const lines = m[1].split('\n');
  const out = {};
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([A-Za-z_][A-Za-z0-9_-]*):\s*(.*)$/);
    if (!kv) continue;
    let value = kv[2].trim();
    if (/^[>|][+-]?$/.test(value)) {
      const block = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || lines[i + 1] === '')) {
        block.push(lines[++i].trim());
      }
      value = value.startsWith('>') ? block.join(' ').replace(/\s+/g, ' ').trim() : block.join('\n').trim();
    } else if (/^(["']).*\1$/.test(value)) {
      value = value.slice(1, -1);
    }
    out[kv[1]] = value;
  }
  return out;
}

function skillDirs(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(e => e.isDirectory() && fs.existsSync(path.join(dir, e.name, 'SKILL.md')))
    .map(e => e.name)
    .sort();
}

function checkSkills(pluginDir, opts, errors) {
  const dir = path.join(pluginDir, 'skills');
  const names = skillDirs(dir);
  if (names.length === 0) {
    errors.push('skills/: no skills found (expected skills/<name>/SKILL.md; run npm run sync)');
    return;
  }
  if (opts.canonicalSkills) {
    const want = [...opts.canonicalSkills].sort();
    if (JSON.stringify(want) !== JSON.stringify(names)) {
      errors.push(`skills/: skill set ${JSON.stringify(names)} does not match canonical ${JSON.stringify(want)} (run npm run sync)`);
    }
  }
  for (const name of names) {
    const rel = `skills/${name}/SKILL.md`;
    const fm = readFrontmatter(fs.readFileSync(path.join(dir, name, 'SKILL.md'), 'utf8'));
    if (!fm) {
      errors.push(`${rel}: missing YAML frontmatter`);
      continue;
    }
    if (fm.name !== name) errors.push(`${rel}: frontmatter name ${JSON.stringify(fm.name)} must match its folder "${name}"`);
    if (typeof fm.name === 'string' && (!KEBAB.test(fm.name) || fm.name.length > 64)) {
      errors.push(`${rel}: name must be kebab-case, 1-64 characters`);
    }
    const d = fm.description;
    if (typeof d !== 'string' || d.length < 1 || d.length > 1024) {
      errors.push(`${rel}: description must be 1-1024 characters (got ${typeof d === 'string' ? d.length : 'none'})`);
    }
  }
}

// --- entry point ------------------------------------------------------------

/**
 * Validate an Antigravity plugin directory. Returns a list of error strings
 * (empty when the plugin is valid).
 *
 * opts.expectedVersion  version plugin.json must carry (package.json:version)
 * opts.canonicalSkills  skill folder names the plugin must bundle
 */
function validatePlugin(pluginDir, opts = {}) {
  const errors = [];
  if (fs.existsSync(path.join(pluginDir, '.antigravity-plugin', 'plugin.json'))) {
    errors.push('.antigravity-plugin/plugin.json would shadow the root plugin.json; keep one manifest at the plugin root');
  }
  const manifest = readJson(path.join(pluginDir, 'plugin.json'), errors, 'plugin.json');
  if (manifest !== null) checkManifest(pluginDir, manifest, opts, errors);
  const mcp = readJson(path.join(pluginDir, 'mcp_config.json'), errors, 'mcp_config.json');
  if (mcp !== null) checkMcpConfig(mcp, errors);
  checkSkills(pluginDir, opts, errors);
  const readme = path.join(pluginDir, 'README.md');
  if (!fs.existsSync(readme) || !fs.readFileSync(readme, 'utf8').trim()) {
    errors.push('README.md: missing or empty (the Marketplace shows it before install)');
  }
  for (const f of IGNORED_FILES) {
    if (fs.existsSync(path.join(pluginDir, f))) errors.push(`${f}: Antigravity ignores this file; remove it from the plugin`);
  }
  return errors;
}

function main() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const errors = validatePlugin(DEFAULT_PLUGIN_DIR, {
    expectedVersion: pkg.version,
    canonicalSkills: skillDirs(path.join(ROOT, 'skills')),
  });
  const rel = path.relative(ROOT, DEFAULT_PLUGIN_DIR);
  if (errors.length) {
    console.error(`Antigravity plugin check failed for ${rel}:`);
    for (const e of errors) console.error(`  ✗ ${e}`);
    process.exit(1);
  }
  console.log(`  ✓ ${rel}: manifest, MCP config, logo, and skills meet the documented Antigravity Marketplace rules.`);
}

if (require.main === module) main();

module.exports = { validatePlugin, readFrontmatter, svgSize, pngSize, skillDirs };
