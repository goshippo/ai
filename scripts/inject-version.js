#!/usr/bin/env node
/**
 * inject-version.js, Reads `package.json:version` and propagates it into
 * the plugin version fields:
 *   - .claude-plugin/marketplace.json (.plugins[0].version)
 *   - providers/claude/plugin/.claude-plugin/plugin.json (.version)
 *   - providers/codex/plugin/plugin.json (.version, portable Agent Plugins manifest)
 *   - providers/codex/plugin/.codex-plugin/plugin.json (.version, Codex
 *     compatibility manifest read by older Codex CLIs)
 *   - providers/antigravity/plugin/plugin.json (.version)
 *   - providers/openclaw/plugin/openclaw.plugin.json (.version)
 *   - providers/openclaw/plugin/.claude-plugin/plugin.json (.version)
 *   - providers/openclaw/plugin/package.json (.version, ClawHub checks it matches the manifest)
 *
 * Single source of truth: package.json:version. Edit it once; run
 * `npm test` (which calls this script via npm run sync); every manifest
 * above is propagated.
 *
 * The ClawHub bundle's frontmatter version
 * (providers/clawhub/skills/shippo/SKILL.md.template) is
 * INTENTIONALLY decoupled, ClawHub publish cadence is independent of
 * the Claude Code plugin's version. Bump it manually when releasing
 * to ClawHub.
 *
 * Idempotent. Run safely as many times as you want.
 */

const fs = require('fs').promises;
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PKG_PATH = path.join(ROOT, 'package.json');
const MARKETPLACE_PATH = path.join(ROOT, '.claude-plugin/marketplace.json');
const PLUGIN_PATH = path.join(ROOT, 'providers/claude/plugin/.claude-plugin/plugin.json');
const CODEX_PLUGIN_PATH = path.join(ROOT, 'providers/codex/plugin/plugin.json');
const CODEX_COMPAT_PLUGIN_PATH = path.join(ROOT, 'providers/codex/plugin/.codex-plugin/plugin.json');
const ANTIGRAVITY_PLUGIN_PATH = path.join(ROOT, 'providers/antigravity/plugin/plugin.json');
const OPENCLAW_MANIFEST_PATHS = [
  path.join(ROOT, 'providers/openclaw/plugin/openclaw.plugin.json'),
  path.join(ROOT, 'providers/openclaw/plugin/.claude-plugin/plugin.json'),
  path.join(ROOT, 'providers/openclaw/plugin/package.json'),
];

async function main() {
  const pkgRaw = await fs.readFile(PKG_PATH, 'utf8');
  const pkg = JSON.parse(pkgRaw);
  const version = pkg.version;

  if (typeof version !== 'string' || !version) {
    throw new Error('package.json:version is missing or not a string');
  }

  console.log(`Source of truth: package.json:version = ${version}`);

  // marketplace.json, .plugins[0].version
  const mpRaw = await fs.readFile(MARKETPLACE_PATH, 'utf8');
  const mp = JSON.parse(mpRaw);
  if (!Array.isArray(mp.plugins) || !mp.plugins[0]) {
    throw new Error('marketplace.json: .plugins[0] is missing');
  }
  mp.plugins[0].version = version;
  await fs.writeFile(MARKETPLACE_PATH, JSON.stringify(mp, null, 2) + '\n');
  console.log(`  ✓ ${path.relative(ROOT, MARKETPLACE_PATH)} → ${version}`);

  // plugin.json, .version
  const pnRaw = await fs.readFile(PLUGIN_PATH, 'utf8');
  const pn = JSON.parse(pnRaw);
  pn.version = version;
  await fs.writeFile(PLUGIN_PATH, JSON.stringify(pn, null, 2) + '\n');
  console.log(`  ✓ ${path.relative(ROOT, PLUGIN_PATH)} → ${version}`);

  // codex plugin.json (portable) and .codex-plugin/plugin.json (compatibility),
  // .version (ClawHub is intentionally left decoupled, see above)
  for (const codexPath of [CODEX_PLUGIN_PATH, CODEX_COMPAT_PLUGIN_PATH]) {
    const cpRaw = await fs.readFile(codexPath, 'utf8');
    const cp = JSON.parse(cpRaw);
    cp.version = version;
    await fs.writeFile(codexPath, JSON.stringify(cp, null, 2) + '\n');
    console.log(`  ✓ ${path.relative(ROOT, codexPath)} → ${version}`);
  }

  // antigravity plugin.json, .version (Antigravity detects updates by version)
  const agRaw = await fs.readFile(ANTIGRAVITY_PLUGIN_PATH, 'utf8');
  const ag = JSON.parse(agRaw);
  ag.version = version;
  await fs.writeFile(ANTIGRAVITY_PLUGIN_PATH, JSON.stringify(ag, null, 2) + '\n');
  console.log(`  ✓ ${path.relative(ROOT, ANTIGRAVITY_PLUGIN_PATH)} → ${version}`);

  // openclaw manifests, .version (the ClawHub plugin release takes this version)
  for (const manifestPath of OPENCLAW_MANIFEST_PATHS) {
    const raw = await fs.readFile(manifestPath, 'utf8');
    const manifest = JSON.parse(raw);
    manifest.version = version;
    await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    console.log(`  ✓ ${path.relative(ROOT, manifestPath)} → ${version}`);
  }

  console.log('Version injection complete.');
}

main().catch(err => {
  console.error(err.message || err);
  process.exit(1);
});
