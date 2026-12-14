#!/usr/bin/env node
'use strict';

// Checks what ClawHub lists for a published @shippo/shippo version against the
// plugin folder it was published from. Used by the Publish OpenClaw plugin
// workflow after a publish, and on a re-run that finds the version already live.
//
// The listing is the text of
//   clawhub package inspect @shippo/shippo --version <v> --files
// whose file lines read "- <path>  <size>B  <sha256>". A listing passes when:
//   - it has as many files as the dry run counted (when a count is given);
//   - it has the files the ClawHub page needs (the icon and the manifest);
//   - every listed file exists in the folder with the same SHA-256, so a
//     renamed, dropped or altered file cannot hide behind a matching count.
//
// Usage (CI):
//   node scripts/clawhub-plugin-verify.js --files files.txt \
//     --dir providers/openclaw/plugin [--expect <count>]
// Prints one line per problem and exits 1 if there is any.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const FILE_LINE = /^- (.+?)\s{2,}\d+B\s{2,}([0-9a-f]{64})$/;
const REQUIRED = ['assets/icon.png', 'openclaw.plugin.json'];

// Header lines such as "Artifact SHA-256: <hash>" also end in a hash; only
// lines in the file-line shape count.
function parseListing(text) {
  const files = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = FILE_LINE.exec(line);
    if (m) files.push({ path: m[1], sha256: m[2] });
  }
  return files;
}

/**
 * @param {object} input
 * @param {string} input.listing        text of `package inspect --files`
 * @param {string} input.dir            the plugin folder that was published
 * @param {number|null} [input.expected] the dry run's file count, when known
 * @returns {string[]} one message per problem; empty when the listing is right
 */
function check({ listing, dir, expected = null }) {
  const errors = [];
  const files = parseListing(listing);
  if (files.length === 0) return ['the listing has no file lines.'];
  if (expected !== null && files.length !== expected) {
    errors.push(`the listing has ${files.length} files, but the dry run counted ${expected}.`);
  }
  const listed = new Set(files.map((f) => f.path));
  for (const name of REQUIRED) {
    if (!listed.has(name)) errors.push(`the listing has no ${name}.`);
  }
  const root = path.resolve(dir);
  for (const f of files) {
    const local = path.resolve(root, f.path);
    if (local !== root && !local.startsWith(root + path.sep)) {
      errors.push(`${f.path} points outside the plugin folder.`);
    } else if (!fs.existsSync(local) || !fs.statSync(local).isFile()) {
      errors.push(`${f.path} is listed, but the plugin folder has no such file.`);
    } else if (crypto.createHash('sha256').update(fs.readFileSync(local)).digest('hex') !== f.sha256) {
      errors.push(`${f.path} differs from the file in the plugin folder.`);
    }
  }
  return errors;
}

function main(argv) {
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : null;
  };
  const filesArg = arg('--files');
  const dir = arg('--dir');
  const expectArg = arg('--expect');
  if (!filesArg || !dir) {
    console.error('usage: clawhub-plugin-verify.js --files <listing.txt> --dir <plugin folder> [--expect <count>]');
    return 1;
  }
  let expected = null;
  if (expectArg !== null) {
    if (!/^[1-9]\d*$/.test(expectArg)) {
      console.error(`--expect must be a positive whole number, got '${expectArg}'.`);
      return 1;
    }
    expected = Number(expectArg);
  }
  let listing;
  try {
    listing = fs.readFileSync(filesArg, 'utf8');
  } catch {
    console.error(`cannot read the listing at ${filesArg}.`);
    return 1;
  }
  const errors = check({ listing, dir, expected });
  if (errors.length > 0) {
    for (const e of errors) console.error(e);
    return 1;
  }
  console.log(`The listing matches the plugin folder: ${parseListing(listing).length} files, each with the same SHA-256.`);
  return 0;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { parseListing, check, main };
