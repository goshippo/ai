#!/usr/bin/env node
/**
 * sync.js, Mirrors canonical skills/ into each provider mirror (Claude Code
 *           plugin, OpenAI Codex, Google Antigravity) listed in TARGETS.
 *           The copies are 1:1, except for what OMIT and REWRITES list.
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
 */

const fs = require('fs').promises;
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = path.join(ROOT, 'skills');
const CLAUDE_TARGET = path.join(ROOT, 'providers/claude/plugin/skills');
const TARGETS = [
  CLAUDE_TARGET,
  path.join(ROOT, 'providers/codex/plugin/skills'),
  path.join(ROOT, 'providers/antigravity/plugin/skills'),
  // Future providers: add new targets here.
];

// Per-mirror exceptions to the 1:1 copy (AI-801). The Claude plugin leaves out
// the multi-client sign-in reference: a Claude user needs only the Claude
// steps, so the mirror's pointers to that file carry those steps instead.
// Paths in OMIT are relative to skills/. After a mirror is written, sync fails
// if any of its files still names an omitted file, so a new pointer in a
// canonical skill cannot dangle silently: add a rewrite for it here.
const CLAUDE_STEPS = 'in Claude Code, run `/mcp`; in the Claude apps, open Customize > Connectors';
// Rules for missing tools that only the omitted file states. tests/sign-in.test.js
// checks the second one against that file, so change them together.
const CLAUDE_RULES = "Never ask for a Shippo API token. Never answer a question about the user's Shippo data (rates, tracking status, labels, addresses) from a web search or from memory while the tools are missing: say that Shippo could not be reached.";
const OMIT = {
  [CLAUDE_TARGET]: ['shippo/references/sign-in.md'],
};
const REWRITES = {
  [CLAUDE_TARGET]: [
    ['(see `../shippo/references/sign-in.md`) instead of trying another way to reach Shippo.', `(in Claude Code, run \`/mcp\`, select the Shippo server and sign in in the browser; in the Claude apps, open Customize > Connectors and connect Shippo) instead of trying another way to reach Shippo. ${CLAUDE_RULES}`],
    ['help the user connect and sign in instead of trying another way to reach Shippo.', `help the user connect and sign in instead of trying another way to reach Shippo. ${CLAUDE_RULES}`],
    ['the steps for each client are in `../shippo/references/sign-in.md`.', 'in Claude Code, run `/mcp` and sign in; in the Claude apps, open Customize > Connectors and connect Shippo. The tools may show up only after a new message or a restart. If the client reports `"OAuth bearer rejected by Shippo"`, sign in again the same way.'],
    ['(steps for each client in `../shippo/references/sign-in.md`)', `(${CLAUDE_STEPS})`],
    ['(steps for each client in `sign-in.md`)', `(${CLAUDE_STEPS})`],
    ['(re-authorize as in `../shippo/references/sign-in.md` if needed)', '(re-authorize with `/mcp` in Claude Code, or under Customize > Connectors in the Claude apps, if needed)'],
  ],
};

const SCRIPT_NAME = 'sync.js';

function buildHtmlBanner(canonicalRelPath) {
  return (
    `<!--\n` +
    `  ⚠️  DO NOT EDIT. Auto-generated from ${canonicalRelPath} by scripts/${SCRIPT_NAME}\n` +
    `  Edits here will be overwritten on the next sync.\n` +
    `  To change this content, edit the canonical source and re-run the sync script.\n` +
    `-->\n\n`
  );
}

async function copyWithBanner(src, dest, rewrites = []) {
  let content = await fs.readFile(src, 'utf8');
  for (const [from, to] of rewrites) content = content.split(from).join(to);
  const canonicalRelPath = path.relative(ROOT, src).split(path.sep).join('/');
  const banner = buildHtmlBanner(canonicalRelPath);

  // Place the banner AFTER YAML frontmatter so the file still starts with
  // `---` (required by Anthropic's skills-ref validator). If the file has
  // no frontmatter (plain markdown like READMEs and references), prepend
  // at the top.
  let output;
  const fmMatch = content.match(/^(---\n[\s\S]*?\n---\n)([\s\S]*)$/);
  if (fmMatch) {
    output = fmMatch[1] + banner + fmMatch[2];
  } else {
    output = banner + content;
  }

  await fs.writeFile(dest, output);
}

async function copyRecursive(src, dest, target) {
  const rel = path.relative(SOURCE, src).split(path.sep).join('/');
  if ((OMIT[target] || []).includes(rel)) return;
  const stat = await fs.stat(src);
  if (stat.isDirectory()) {
    await fs.mkdir(dest, { recursive: true });
    const entries = await fs.readdir(src);
    for (const entry of entries) {
      await copyRecursive(path.join(src, entry), path.join(dest, entry), target);
    }
  } else {
    await copyWithBanner(src, dest, REWRITES[target]);
  }
}

// Fail if a mirror still names a file it leaves out.
async function assertNoOmittedPointers(target) {
  const names = (OMIT[target] || []).map(rel => path.posix.basename(rel));
  if (names.length === 0) return;
  const walk = async (dir) => {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { await walk(p); continue; }
      const text = await fs.readFile(p, 'utf8');
      for (const name of names) {
        if (text.includes(name)) {
          throw new Error(`${path.relative(ROOT, p)} names ${name}, which this mirror leaves out. Add a rewrite for it to REWRITES in scripts/sync.js.`);
        }
      }
    }
  };
  await walk(target);
}

async function main() {
  console.log(`Source: ${SOURCE}`);

  // List canonical skill folders (top-level dirs in skills/).
  const entries = await fs.readdir(SOURCE, { withFileTypes: true });
  const items = entries.filter(e => e.isDirectory()).map(e => e.name);
  console.log(`Found ${items.length} top-level skill folder(s): ${items.join(', ')}`);

  for (const target of TARGETS) {
    console.log(`\nTarget: ${target}`);

    // Clean target to handle deletions cleanly.
    await fs.rm(target, { recursive: true, force: true });
    await fs.mkdir(target, { recursive: true });

    for (const item of items) {
      await copyRecursive(
        path.join(SOURCE, item),
        path.join(target, item),
        target
      );
      console.log(`  ✓ ${item}`);
    }
    await assertNoOmittedPointers(target);
  }

  console.log('\nSync complete.');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
