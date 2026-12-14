#!/usr/bin/env node
/**
 * build-openclaw-readme.js, Renders providers/openclaw/plugin/README.md from
 * providers/openclaw/plugin/README.md.template.
 *
 * The OpenClaw README is what ClawHub shows on the @shippo/shippo plugin page.
 * Its install and sign-in steps are OpenClaw-only and live in the template.
 * The parts that are the same for every host (the skills table, account and
 * charges, privacy and support links) come from the Claude plugin README,
 * which stays the single source for them. The Claude README is read, never
 * written: the Claude directory and Claude Code keep using it as it is.
 *
 * A template line that is exactly {{claude-readme:<kind>:<heading>}} is
 * replaced with part of the Claude README section under <heading>:
 *   table      the first markdown table in the section
 *   paragraph  the first paragraph in the section
 *   list       the first bulleted list in the section
 * A missing heading or part is an error, so a change to the Claude README
 * cannot silently drop text from the OpenClaw README.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CLAUDE_README = path.join(ROOT, 'providers/claude/plugin/README.md');
const TEMPLATE = path.join(ROOT, 'providers/openclaw/plugin/README.md.template');
const OUTPUT = path.join(ROOT, 'providers/openclaw/plugin/README.md');

const PLACEHOLDER = /^\{\{claude-readme:(table|paragraph|list):(.+)\}\}$/;
const HEADING = /^(#{1,6}) (.+)$/;

function sectionLines(markdown, heading) {
  const lines = markdown.split('\n');
  const start = lines.findIndex(line => {
    const m = line.match(HEADING);
    return m && m[2].trim() === heading;
  });
  if (start === -1) throw new Error(`Claude README has no heading "${heading}"`);
  const level = lines[start].match(HEADING)[1].length;
  const body = [];
  for (const line of lines.slice(start + 1)) {
    const m = line.match(HEADING);
    if (m && m[1].length <= level) break;
    body.push(line);
  }
  return body;
}

function firstBlock(lines, test) {
  const start = lines.findIndex(test);
  if (start === -1) return null;
  const block = [];
  for (const line of lines.slice(start)) {
    if (!test(line)) break;
    block.push(line);
  }
  return block.join('\n');
}

function extract(markdown, kind, heading) {
  const lines = sectionLines(markdown, heading);
  const tests = {
    table: line => line.startsWith('|'),
    paragraph: line => line.trim() !== '' && !line.startsWith('|') && !line.startsWith('- ') && !line.startsWith('```'),
    list: line => line.startsWith('- '),
  };
  const block = firstBlock(lines, tests[kind]);
  if (!block) throw new Error(`Claude README section "${heading}" has no ${kind}`);
  return block;
}

function render(template, claudeReadme) {
  const body = template.replace(/^<!--[\s\S]*?-->\n/, '');
  return body
    .split('\n')
    .map(line => {
      const m = line.match(PLACEHOLDER);
      return m ? extract(claudeReadme, m[1], m[2].trim()) : line;
    })
    .join('\n');
}

function main() {
  const output = render(fs.readFileSync(TEMPLATE, 'utf8'), fs.readFileSync(CLAUDE_README, 'utf8'));
  fs.writeFileSync(OUTPUT, output);
  console.log(`Wrote ${path.relative(ROOT, OUTPUT)}`);
}

module.exports = { render, extract };

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(err.message || err);
    process.exit(1);
  }
}
