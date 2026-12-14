#!/usr/bin/env node
'use strict';

// check-dashes.js: CODE_REVIEW.md's house rule, "No em dashes anywhere ... every
// file including docs and comments", enforced instead of left to a checkbox.
// Flags U+2014 (em dash) and U+2013 (en dash) in every tracked text file.
// Written with escapes so this file does not match itself.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DASH = /[\u2013\u2014]/g;
const NAMES = { '\u2013': 'en dash (U+2013)', '\u2014': 'em dash (U+2014)' };

/** Returns [{ line, col, name }] for every em or en dash in text. */
function findDashes(text) {
  const hits = [];
  text.split('\n').forEach((s, i) => {
    for (const m of s.matchAll(DASH)) hits.push({ line: i + 1, col: m.index + 1, name: NAMES[m[0]] });
  });
  return hits;
}

function trackedTextFiles() {
  return execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean)
    .filter((f) => {
      const buf = fs.readFileSync(path.join(ROOT, f));
      return !buf.subarray(0, 8000).includes(0); // skip binaries (PNG and the like)
    });
}

function main() {
  const problems = [];
  for (const f of trackedTextFiles()) {
    for (const h of findDashes(fs.readFileSync(path.join(ROOT, f), 'utf8'))) {
      problems.push(`${f}:${h.line}:${h.col}: ${h.name}`);
    }
  }
  if (problems.length) {
    console.error('No em or en dashes (CODE_REVIEW.md, Repo-specific). Use a comma, period, colon or parentheses:');
    for (const p of problems) console.error(`  ${p}`);
    process.exit(1);
  }
  console.log('  ✓ no em or en dashes in tracked files.');
}

module.exports = { findDashes };

if (require.main === module) main();
