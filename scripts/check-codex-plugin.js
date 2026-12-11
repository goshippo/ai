#!/usr/bin/env node
/**
 * check-codex-plugin.js, Validates the OpenAI Codex plugin at
 * providers/codex/plugin/ against the portable Agent Plugins layout that
 * OpenAI documents, plus the Codex compatibility files kept for older CLIs.
 *
 * Every documented rule below quotes the document it comes from. Rules marked
 * "Repo policy, not a documented requirement" are this repo's own choices.
 *   [build]  https://developers.openai.com/plugins/build/plugins
 *   [submit] https://developers.openai.com/plugins/deploy/submission
 *   [spec]   https://agent-plugins.org/specification (Agent Plugins 1.0.0)
 *
 * Layout this enforces:
 *   plugin.json               portable manifest (identity + extensions["com.openai"])
 *   mcp.json                  portable MCP config (Agent Plugins schema)
 *   .codex-plugin/plugin.json Codex compatibility manifest (older Codex CLIs)
 *   .mcp.json                 must exist; its shape is checked in validate.yml
 *
 * Usage:
 *   node scripts/check-codex-plugin.js
 *
 * Exports validatePlugin() for tests/codex-plugin.test.js.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_PLUGIN_DIR = path.join(ROOT, 'providers', 'codex', 'plugin');

const PLUGIN_SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json';
const MCP_SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json';

// [spec] 5: "Its schema is closed: the only permitted top-level fields are
// `$schema`, `name`, `version`, `description`, `author`, `homepage`,
// `repository`, `license`, `keywords`, and `extensions`."
const MANIFEST_FIELDS = new Set([
  '$schema', 'name', 'version', 'description', 'author', 'homepage',
  'repository', 'license', 'keywords', 'extensions',
]);

// [submit] Listing metadata: "Put the following fields in
// `extensions.com.openai.interface` for Agent Plugins". These five are
// marked "Required" in that table.
const REQUIRED_INTERFACE_FIELDS = [
  'displayName', 'shortDescription', 'longDescription', 'developerName', 'category',
];

// [spec] 7.2.1: "Each server configuration MUST contain a `type` field and
// match exactly one of the closed variants below. An unknown field, an
// unknown `type` value, or a field belonging to another variant makes that
// server entry invalid."
const SERVER_FIELDS = {
  stdio: new Set(['type', 'command', 'args', 'env', 'cwd']),
  'streamable-http': new Set(['type', 'url', 'headers']),
  sse: new Set(['type', 'url', 'headers']),
};

// Path-valued fields that the OpenAI extension or the compatibility manifest
// can carry ([build] "Path rules" and the [submit] field tables).
const EXTENSION_PATH_FIELDS = ['onboardingSkill', 'apps', 'hooks'];
const COMPAT_PATH_FIELDS = ['skills', 'mcpServers', 'apps', 'hooks', 'onboardingSkill'];
const INTERFACE_PATH_FIELDS = ['composerIcon', 'composerIconDark', 'logo', 'logoDark'];

// Fields the compatibility manifest must copy from plugin.json (repo policy,
// see checkCompat).
const COMPAT_MIRRORED_FIELDS = ['description', 'author', 'homepage', 'repository', 'license', 'keywords'];

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function readJson(file, label, errors) {
  if (!fs.existsSync(file)) {
    errors.push(`${label}: file not found`);
    return null;
  }
  if (!fs.statSync(file).isFile()) {
    errors.push(`${label}: must be a regular file`);
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    errors.push(`${label}: invalid JSON (${e.message})`);
    return null;
  }
}

// [build] Path rules: "Keep paths in `extensions.com.openai` or a
// compatibility manifest relative to the plugin root and start them with
// `./`." [submit] Icons: "Use ./-prefixed paths relative to the plugin root
// and include every referenced file."
function checkPath(pluginDir, value, label, errors) {
  const values = Array.isArray(value) ? value : [value];
  for (const v of values) {
    if (typeof v !== 'string') continue; // inline objects (for example hooks) are not paths
    if (!v.startsWith('./')) {
      errors.push(`${label}: path must start with "./" and be relative to the plugin root (got ${JSON.stringify(v)})`);
      continue;
    }
    const abs = path.resolve(pluginDir, v);
    if (abs !== pluginDir && !abs.startsWith(pluginDir + path.sep)) {
      errors.push(`${label}: path must stay inside the plugin root (got ${JSON.stringify(v)})`);
    } else if (!fs.existsSync(abs)) {
      errors.push(`${label}: referenced file not found in the plugin: ${v}`);
    }
  }
}

function checkInterfacePaths(pluginDir, iface, label, errors) {
  if (!isObject(iface)) return;
  for (const field of INTERFACE_PATH_FIELDS) {
    if (field in iface) checkPath(pluginDir, iface[field], `${label}.${field}`, errors);
  }
}

// --- plugin.json (portable manifest) -----------------------------------------

function checkManifest(pluginDir, m, errors) {
  if (!isObject(m)) {
    errors.push('plugin.json: must be a JSON object');
    return;
  }

  // [submit] `$schema`: "Required for the portable format:
  // https://agent-plugins.org/schemas/1.0.0/plugin.schema.json."
  if (m.$schema !== PLUGIN_SCHEMA) {
    errors.push(`plugin.json: $schema must be ${PLUGIN_SCHEMA} (got ${JSON.stringify(m.$schema)})`);
  }

  for (const key of Object.keys(m)) {
    if (!MANIFEST_FIELDS.has(key)) {
      errors.push(`plugin.json: unknown top-level field "${key}" (the Agent Plugins manifest is closed; OpenAI settings go under extensions["com.openai"])`);
    }
  }

  // [submit] `name`: "Required stable identifier, at most 64 characters. Use
  // lowercase letters, numbers, and single hyphens for packages you plan to
  // submit." [build] "Use a stable plugin `name` in kebab-case."
  if (typeof m.name !== 'string' || m.name.length > 64 || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(m.name)) {
    errors.push(`plugin.json: name must be kebab-case, at most 64 characters (got ${JSON.stringify(m.name)})`);
  }

  // [submit] `version`: "use an explicit semantic version for submission and
  // updates."
  if (typeof m.version !== 'string' || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/.test(m.version)) {
    errors.push(`plugin.json: version must be an explicit semantic version (got ${JSON.stringify(m.version)})`);
  }

  // [build] "Put OpenAI-specific presentation, registered MCP server mappings,
  // and hook settings under `extensions.com.openai` in root `plugin.json`."
  // [build] "When `extensions.com.openai` is an object, it replaces the entire
  // `.codex-plugin/plugin.json` overlay as the source of OpenAI-specific
  // settings; the two aren't merged."
  // Repo policy, not a documented requirement: ship the listing inline so
  // current CLIs never fall back to the overlay.
  const ext = isObject(m.extensions) ? m.extensions['com.openai'] : undefined;
  if (!isObject(ext)) {
    errors.push('plugin.json: extensions["com.openai"] must be an object holding the OpenAI listing settings');
    return;
  }
  if (!isObject(ext.interface)) {
    errors.push('plugin.json: extensions["com.openai"].interface must be an object (listing metadata)');
  } else {
    for (const field of REQUIRED_INTERFACE_FIELDS) {
      const v = ext.interface[field];
      if (typeof v !== 'string' || !v.trim()) {
        errors.push(`plugin.json: extensions["com.openai"].interface.${field} is required`);
      }
    }
    checkInterfacePaths(pluginDir, ext.interface, 'plugin.json: extensions["com.openai"].interface', errors);
  }

  // [submit] "A skills or `mcpServers` declaration in the inline extension or
  // compatibility overlay can't replace, disable, or add to those components."
  for (const field of ['skills', 'mcpServers']) {
    if (field in ext) {
      errors.push(`plugin.json: extensions["com.openai"].${field} has no effect (portable packages always use skills/ and mcp.json); remove it`);
    }
  }
  for (const field of EXTENSION_PATH_FIELDS) {
    if (field in ext) checkPath(pluginDir, ext[field], `plugin.json: extensions["com.openai"].${field}`, errors);
  }
}

// --- mcp.json (portable MCP config) ------------------------------------------

function checkUrl(url, where, errors) {
  // [spec] 7.2.1: "The `url` value MUST be an absolute HTTP or HTTPS URL and
  // MUST NOT contain user information or a fragment. Non-loopback endpoints
  // MUST use HTTPS."
  let u;
  try {
    u = new URL(url);
  } catch {
    errors.push(`${where}.url must be an absolute URL (got ${JSON.stringify(url)})`);
    return;
  }
  if (u.username || u.password || u.hash) {
    errors.push(`${where}.url must not contain user information or a fragment`);
  }
  const loopback = u.hostname === 'localhost' || /^127\./.test(u.hostname) || u.hostname === '[::1]';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) {
    errors.push(`${where}.url must use https:// (got ${JSON.stringify(url)})`);
  }
}

function checkMcpConfig(cfg, errors) {
  // [build] "Configure portable MCP servers in root `mcp.json`. Include the
  // Agent Plugins MCP schema and a named entry under `mcpServers`."
  // [spec] 7.2.1: "`mcp.json` MUST be a JSON object containing the required
  // `$schema` and `mcpServers` fields, with no other top-level fields."
  if (!isObject(cfg)) {
    errors.push('mcp.json: must be a JSON object');
    return;
  }
  if (cfg.$schema !== MCP_SCHEMA) {
    errors.push(`mcp.json: $schema must be ${MCP_SCHEMA} (got ${JSON.stringify(cfg.$schema)})`);
  }
  for (const key of Object.keys(cfg)) {
    if (key !== '$schema' && key !== 'mcpServers') {
      errors.push(`mcp.json: unexpected top-level field "${key}" (only $schema and mcpServers are allowed)`);
    }
  }
  if (!isObject(cfg.mcpServers) || Object.keys(cfg.mcpServers).length === 0) {
    errors.push('mcp.json: mcpServers must be an object with at least one named server');
    return;
  }
  for (const [name, server] of Object.entries(cfg.mcpServers)) {
    const where = `mcp.json: mcpServers.${name}`;
    if (!isObject(server)) {
      errors.push(`${where} must be an object`);
      continue;
    }
    // [build] "Don't just rename `.mcp.json`: the portable MCP format also
    // declares a transport `type` for each server."
    const allowed = SERVER_FIELDS[server.type];
    if (!allowed) {
      errors.push(`${where}.type must be "streamable-http", "stdio", or "sse" (got ${JSON.stringify(server.type)})`);
      continue;
    }
    for (const key of Object.keys(server)) {
      if (!allowed.has(key)) {
        // This also rejects a per-server extensions["com.openai"].auth block:
        // the Agent Plugins server variants are closed, and a current Codex
        // CLI drops a server entry that carries one.
        errors.push(`${where}: field "${key}" is not allowed for a ${server.type} server (Agent Plugins server entries are closed)`);
      }
    }
    if (server.type !== 'stdio') {
      checkUrl(server.url, where, errors);
      // [spec] 7.2.1: "Plugins MUST NOT embed credentials or other secrets in
      // `headers`." [submit] "Public remote MCP submissions don't support API
      // keys, fixed bearer tokens, or nonempty server `headers`."
      if (isObject(server.headers) && Object.keys(server.headers).length > 0) {
        errors.push(`${where} must not set headers (the hosted MCP authorizes each user over OAuth)`);
      }
    }
  }
}

// --- .codex-plugin/ compatibility manifest -----------------------------------

function checkCompat(pluginDir, manifest, errors) {
  const dir = path.join(pluginDir, '.codex-plugin');
  if (!fs.existsSync(dir)) return; // the compatibility overlay is optional

  // [build] "When you add a Codex overlay, keep only its `plugin.json` inside
  // `.codex-plugin/`; referenced hooks, `.app.json`, and other resources stay
  // at the plugin root."
  for (const entry of fs.readdirSync(dir)) {
    if (entry !== 'plugin.json') {
      errors.push(`.codex-plugin/${entry}: keep only plugin.json inside .codex-plugin/; other resources belong at the plugin root`);
    }
  }
  const errs = [];
  const compat = readJson(path.join(dir, 'plugin.json'), '.codex-plugin/plugin.json', errs);
  errors.push(...errs);
  if (!isObject(compat)) return;

  for (const field of COMPAT_PATH_FIELDS) {
    if (typeof compat[field] === 'string' || Array.isArray(compat[field])) {
      checkPath(pluginDir, compat[field], `.codex-plugin/plugin.json: ${field}`, errors);
    }
  }
  checkInterfacePaths(pluginDir, compat.interface, '.codex-plugin/plugin.json: interface', errors);

  // [build] "Use a stable plugin `name` in kebab-case. Plugin hosts use it as
  // the plugin identifier and component namespace." Older CLIs read the
  // compatibility name, current CLIs read the portable one; they must agree.
  if (isObject(manifest) && compat.name !== manifest.name) {
    errors.push(`.codex-plugin/plugin.json: name ${JSON.stringify(compat.name)} must equal plugin.json name ${JSON.stringify(manifest.name)}`);
  }

  // Repo policy, not a documented requirement: the README tells maintainers to
  // keep both manifests in step, so older and current CLIs show the same
  // listing. Version is left out here; inject-version.js and validate.yml own it.
  if (isObject(manifest)) {
    for (const field of COMPAT_MIRRORED_FIELDS) {
      if (JSON.stringify(compat[field]) !== JSON.stringify(manifest[field])) {
        errors.push(`.codex-plugin/plugin.json: ${field} must equal plugin.json ${field}`);
      }
    }
    const portableInterface = isObject(manifest.extensions) && isObject(manifest.extensions['com.openai'])
      ? manifest.extensions['com.openai'].interface
      : undefined;
    if (JSON.stringify(compat.interface) !== JSON.stringify(portableInterface)) {
      errors.push('.codex-plugin/plugin.json: interface must equal plugin.json extensions["com.openai"].interface');
    }
  }
}

// --- entry point -------------------------------------------------------------

/**
 * Validate a Codex plugin directory. Returns a list of error strings (empty
 * when the plugin is valid).
 */
function validatePlugin(pluginDir) {
  const dir = path.resolve(pluginDir);
  const errors = [];
  // [build] "For a portable Agent Plugins package, add `plugin.json` at the
  // plugin root and declare the Agent Plugins schema."
  const manifest = readJson(path.join(dir, 'plugin.json'), 'plugin.json', errors);
  if (manifest !== null) checkManifest(dir, manifest, errors);
  const mcp = readJson(path.join(dir, 'mcp.json'), 'mcp.json', errors);
  if (mcp !== null) checkMcpConfig(mcp, errors);
  checkCompat(dir, manifest, errors);
  return errors;
}

function main() {
  const errors = validatePlugin(DEFAULT_PLUGIN_DIR);
  const rel = path.relative(ROOT, DEFAULT_PLUGIN_DIR);
  if (errors.length) {
    console.error(`Codex plugin check failed for ${rel}:`);
    for (const e of errors) console.error(`  ✗ ${e}`);
    process.exit(1);
  }
  console.log(`  ✓ ${rel}: portable plugin.json, mcp.json, and the .codex-plugin compatibility manifest meet the documented rules and the repo's manifest parity policy.`);
}

if (require.main === module) main();

module.exports = { validatePlugin };
