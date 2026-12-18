#!/usr/bin/env node
/**
 * build-openclaw-readme.js, Renders providers/openclaw/plugin/README.md from
 * providers/openclaw/plugin/README.md.template.
 *
 * The OpenClaw README is what ClawHub shows on the @shippo/shippo plugin page.
 * Its install and sign-in steps are OpenClaw-only and live in the template.
 * The parts that are the same for every host (the skills table, account and
 * charges, privacy and support links) come from the Claude plugin README,
 * which stays the single source for them. This script only reads the Claude
 * README; it never writes it.
 *
 * A template line that is exactly {{claude-readme:<kind>:<heading>}} is
 * replaced with part of the Claude README section under <heading>:
 *   table      the first markdown table in the section
 *   paragraph  the first paragraph in the section
 *   list       the first bulleted list in the section, up to the first blank
 *              line or heading, so wrapped and nested lines come along
 *
 * The render fails, instead of writing a README with missing or stray text,
 * when:
 *   - the Claude README has no such heading, or the section has no such part
 *   - a template line mentions {{claude-readme: without being exactly a
 *     placeholder (a typo in the kind, an indent, other text on the line)
 *   - the list has blank lines between its items, because only the items
 *     before the first blank line would be copied
 * Spaces at the end of a placeholder line and Windows line endings are
 * ignored. Text inside a fenced code block is never read as a heading, a
 * table, a list or a paragraph.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CLAUDE_README = path.join(ROOT, 'providers/claude/plugin/README.md');
const TEMPLATE = path.join(ROOT, 'providers/openclaw/plugin/README.md.template');
const OUTPUT = path.join(ROOT, 'providers/openclaw/plugin/README.md');

const PLACEHOLDER = /^\{\{claude-readme:(table|paragraph|list):(.+)\}\}$/;
const PLACEHOLDER_MARK = '{{claude-readme:';
const HEADING = /^(#{1,6}) (.+)$/;
const FENCE = /^ {0,3}(```|~~~)/;
const BULLET = /^[-*+] /;
// Lines that start a block other than a paragraph.
const OTHER_BLOCK = /^(#{1,6} |>|<!--)/;
const NUMBERED = /^\d+[.)] /;

// A file checked out with Windows line endings would keep a "\r" on every
// line, and neither the banner nor a placeholder would match.
const toLf = text => text.replace(/\r\n?/g, '\n');

// Every line of the markdown, with `code` set on the lines of a fenced code
// block (the fence lines included).
function markCode(markdown) {
  const lines = [];
  let fence = null;
  for (const text of markdown.split('\n')) {
    const m = text.match(FENCE);
    if (fence) {
      lines.push({ text, code: true });
      if (m && m[1] === fence) fence = null;
    } else {
      if (m) fence = m[1];
      lines.push({ text, code: Boolean(m) });
    }
  }
  return lines;
}

const headingOf = line => (line.code ? null : line.text.match(HEADING));

function sectionLines(markdown, heading) {
  const lines = markCode(markdown);
  const start = lines.findIndex(line => {
    const m = headingOf(line);
    return m && m[2].trim() === heading;
  });
  if (start === -1) throw new Error(`Claude README has no heading "${heading}"`);
  const level = headingOf(lines[start])[1].length;
  const body = [];
  for (const line of lines.slice(start + 1)) {
    const m = headingOf(line);
    if (m && m[1].length <= level) break;
    body.push(line);
  }
  return body;
}

// The first run of lines that starts where `starts` is true and goes on while
// `continues` is true. Returns the run and the lines after it.
function firstRun(lines, starts, continues) {
  const from = lines.findIndex(starts);
  if (from === -1) return null;
  let to = from + 1;
  while (to < lines.length && continues(lines[to])) to += 1;
  return { block: lines.slice(from, to).map(line => line.text).join('\n'), rest: lines.slice(to) };
}

function extract(markdown, kind, heading) {
  const lines = sectionLines(markdown, heading);
  const blank = line => line.text.trim() === '';
  const tableRow = line => !line.code && line.text.startsWith('|');
  const bullet = line => !line.code && BULLET.test(line.text);
  const interruptsParagraph = line => line.code || tableRow(line) || bullet(line) || OTHER_BLOCK.test(line.text);

  let found;
  if (kind === 'table') {
    found = firstRun(lines, tableRow, tableRow);
  } else if (kind === 'paragraph') {
    found = firstRun(
      lines,
      line => !blank(line) && !interruptsParagraph(line) && !NUMBERED.test(line.text),
      line => !blank(line) && !interruptsParagraph(line),
    );
  } else {
    found = firstRun(lines, bullet, line => !blank(line) && !headingOf(line));
    const next = found && found.rest.find(line => !blank(line));
    if (next && bullet(next)) {
      throw new Error(
        `Claude README section "${heading}": the list has blank lines between its items, so only the first items would be copied. Remove the blank lines.`,
      );
    }
  }
  if (!found) throw new Error(`Claude README section "${heading}" has no ${kind}`);
  return found.block;
}

function render(template, claudeReadme) {
  const claude = toLf(claudeReadme);
  const body = toLf(template).replace(/^<!--[\s\S]*?-->\n/, '');
  return body
    .split('\n')
    .map(line => {
      const m = line.replace(/\s+$/, '').match(PLACEHOLDER);
      if (m) return extract(claude, m[1], m[2].trim());
      if (line.includes(PLACEHOLDER_MARK)) {
        throw new Error(
          `README template line is not a placeholder: "${line}". Write it alone on its line, with no indent, as {{claude-readme:<table|paragraph|list>:<heading>}}.`,
        );
      }
      return line;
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
