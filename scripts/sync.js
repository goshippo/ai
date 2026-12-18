#!/usr/bin/env node
/**
 * sync.js, Mirrors canonical skills/ into each provider mirror (Claude Code
 *           plugin, OpenAI Codex, Google Antigravity, OpenClaw) listed in
 *           TARGETS.
 *
 * Idempotent. Run after editing any skill in skills/ to propagate changes
 * to every mirror.
 *
 * Strategy: rm -rf the target, then recursively copy from source.
 * skills/ is canonical; the target directory's contents are derived
 * and disposable.
 *
 * Each copied file gets an HTML-comment "DO NOT EDIT" banner so humans
 * opening derived files in an editor see the warning. For files with
 * YAML frontmatter (SKILL.md), the banner is placed AFTER the closing
 * `---` so the file still starts with `---` (required by the Anthropic
 * skills-ref spec validator). For plain markdown files (READMEs,
 * references), the banner sits at the top.
 *
 * Two layouts:
 *   - 1:1 (Claude Code, Codex, Antigravity): the whole skills/ tree, copied as
 *     it is. A skill cites a shared guide as ../shippo/references/<file>.md,
 *     and the shared skills/shippo/references/ folder sits beside the skills.
 *   - self-contained (OpenClaw): OpenClaw publishes each plugin skill on its
 *     own, as a link to that one skill's folder, and tells the agent to resolve
 *     a skill's relative paths inside that folder. A path that climbs out with
 *     ../ does not resolve there, because the shared folder is not a skill and
 *     is not published. So each skill carries a copy of the guides it cites,
 *     and of the guides those cite, in its own references/ folder; its
 *     citations read references/<file>.md; and the shared folder is left out.
 */

const fs = require('fs').promises;
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = path.join(ROOT, 'skills');
const SHARED_REFERENCES = path.join(SOURCE, 'shippo', 'references');
const TARGETS = [
  { dir: path.join(ROOT, 'providers/claude/plugin/skills') },
  { dir: path.join(ROOT, 'providers/codex/plugin/skills') },
  { dir: path.join(ROOT, 'providers/antigravity/plugin/skills') },
  { dir: path.join(ROOT, 'providers/openclaw/plugin/skills'), selfContained: true },
  // Future providers: add new targets here.
];

const SCRIPT_NAME = 'sync.js';

// How a skill cites a shared guide. The character before must not be part of
// a longer path, so ../../shippo/references/ or x../shippo/references/ is not
// taken for this form.
const SHARED_REFERENCE_PREFIX = /(^|[^\w./-])\.\.\/shippo\/references\//g;
const SHARED_REFERENCE = /(?:^|[^\w./-])\.\.\/shippo\/references\/([\w.-]+\.md)/g;
// Any file name ending in .md, with whatever path it carries, so a guide that
// names another guide (by bare name, as they do today, or by a path) is seen.
const MARKDOWN_FILE_NAME = /(?<![\w.-])([\w.-]+\.md)\b/g;

function buildHtmlBanner(canonicalRelPath) {
  return (
    `<!--\n` +
    `  ⚠️  DO NOT EDIT. Auto-generated from ${canonicalRelPath} by scripts/${SCRIPT_NAME}\n` +
    `  Edits here will be overwritten on the next sync.\n` +
    `  To change this content, edit the canonical source and re-run the sync script.\n` +
    `-->\n\n`
  );
}

// The shared guides a skill's text cites, as file names.
function citedReferences(text) {
  return new Set([...text.matchAll(SHARED_REFERENCE)].map(m => m[1]));
}

// `names` plus every guide those guides name, and so on. `readReference(name)`
// returns a guide's text; `allNames` is every guide that exists. Guides name
// each other in circles (error-reference.md and tool-reference.md), so a name
// is followed once.
function referenceClosure(names, readReference, allNames) {
  const known = new Set(allNames);
  const needed = new Set();
  const queue = [...names];
  while (queue.length > 0) {
    const name = queue.shift();
    if (needed.has(name)) continue;
    if (!known.has(name)) throw new Error(`cited reference does not exist: skills/shippo/references/${name}`);
    needed.add(name);
    for (const m of readReference(name).matchAll(MARKDOWN_FILE_NAME)) {
      if (known.has(m[1]) && !needed.has(m[1])) queue.push(m[1]);
    }
  }
  return needed;
}

// A skill's text with its shared-guide citations pointed at its own folder.
function toSelfContained(text) {
  return text.replace(SHARED_REFERENCE_PREFIX, '$1references/');
}

// What a mirror file holds: the canonical text with the DO NOT EDIT banner.
function withBanner(content, canonicalRelPath) {
  const banner = buildHtmlBanner(canonicalRelPath);

  // Place the banner AFTER YAML frontmatter so the file still starts with
  // `---` (required by Anthropic's skills-ref validator). If the file has
  // no frontmatter (plain markdown like READMEs and references), prepend
  // at the top.
  const fmMatch = content.match(/^(---\n[\s\S]*?\n---\n)([\s\S]*)$/);
  return fmMatch ? fmMatch[1] + banner + fmMatch[2] : banner + content;
}

async function copyWithBanner(src, dest, transform) {
  const original = await fs.readFile(src, 'utf8');
  const content = transform ? transform(original) : original;
  const canonicalRelPath = path.relative(ROOT, src).split(path.sep).join('/');
  await fs.writeFile(dest, withBanner(content, canonicalRelPath));
}

async function copyRecursive(src, dest, transform) {
  const stat = await fs.stat(src);
  if (stat.isDirectory()) {
    await fs.mkdir(dest, { recursive: true });
    const entries = await fs.readdir(src);
    for (const entry of entries) {
      await copyRecursive(path.join(src, entry), path.join(dest, entry), transform);
    }
  } else {
    await copyWithBanner(src, dest, transform);
  }
}

async function readTree(dir) {
  let text = '';
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    text += entry.isDirectory() ? await readTree(p) : `${await fs.readFile(p, 'utf8')}\n`;
  }
  return text;
}

// Copies one skill with the guides it needs inside it. Returns the guide names.
async function copySelfContainedSkill(skillDir, destDir, referencesDir) {
  const ownReferences = path.join(skillDir, 'references');
  if (await fs.stat(ownReferences).then(() => true, () => false)) {
    throw new Error(`${path.relative(ROOT, ownReferences)} exists: a self-contained mirror writes the cited shared guides there`);
  }
  const allNames = (await fs.readdir(referencesDir)).filter(name => name.endsWith('.md'));
  const texts = new Map();
  for (const name of allNames) texts.set(name, await fs.readFile(path.join(referencesDir, name), 'utf8'));
  const skillText = await readTree(skillDir);
  const needed = [...referenceClosure(citedReferences(skillText), name => texts.get(name), allNames)].sort();
  if (needed.length === 0 && toSelfContained(skillText) !== skillText) {
    throw new Error(`${path.relative(ROOT, skillDir)} points at ../shippo/references/ but cites no file in it, so its copy would link to an empty folder`);
  }

  await copyRecursive(skillDir, destDir, toSelfContained);
  if (needed.length > 0) await fs.mkdir(path.join(destDir, 'references'), { recursive: true });
  for (const name of needed) {
    await copyWithBanner(path.join(referencesDir, name), path.join(destDir, 'references', name));
  }
  return needed;
}

async function main() {
  console.log(`Source: ${SOURCE}`);

  // List canonical skill folders (top-level dirs in skills/).
  const entries = await fs.readdir(SOURCE, { withFileTypes: true });
  const items = entries.filter(e => e.isDirectory()).map(e => e.name);
  console.log(`Found ${items.length} top-level skill folder(s): ${items.join(', ')}`);

  for (const { dir: target, selfContained } of TARGETS) {
    console.log(`\nTarget: ${target}${selfContained ? ' (self-contained skills)' : ''}`);

    // Clean target to handle deletions cleanly.
    await fs.rm(target, { recursive: true, force: true });
    await fs.mkdir(target, { recursive: true });

    for (const item of items) {
      const src = path.join(SOURCE, item);
      if (!selfContained) {
        await copyRecursive(src, path.join(target, item));
        console.log(`  ✓ ${item}`);
        continue;
      }
      // Only skills are published there; skills/shippo holds the shared guides.
      const isSkill = await fs.stat(path.join(src, 'SKILL.md')).then(() => true, () => false);
      if (!isSkill) {
        console.log(`  - ${item} (not a skill; its guides are copied into the skills that cite them)`);
        continue;
      }
      const needed = await copySelfContainedSkill(src, path.join(target, item), SHARED_REFERENCES);
      console.log(`  ✓ ${item}${needed.length > 0 ? ` (+ references: ${needed.join(', ')})` : ''}`);
    }
  }

  console.log('\nSync complete.');
}

module.exports = { citedReferences, referenceClosure, toSelfContained, withBanner, copySelfContainedSkill };

if (require.main === module) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
