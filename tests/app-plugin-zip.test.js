'use strict';

// Round-trip tests for the hand-written ZIP writer in scripts/build-app-plugin.js,
// which builds the shippo-plugin.zip that release.yml publishes. The script is
// run unchanged, as a subprocess, from a temp copy of the repo layout, so the
// test never writes into this repo's dist/. The ZIP is read back with a reader
// written here (not the writer's code): every entry must inflate to the exact
// source bytes, with matching CRC-32 and sizes in both the local and the
// central headers. When python3 is installed its zipfile module checks the
// archive too.
// Run: node --test tests/app-plugin-zip.test.js (part of npm test).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'build-app-plugin.js');
const REAL_PLUGIN = path.join(ROOT, 'providers', 'claude', 'plugin');
const ZIP_ROOT = 'shippo'; // folder name at the archive root

const temps = [];
test.after(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

// CRC-32 (IEEE), from zlib when this Node has it, else a local table.
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf);
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Reads every entry of a ZIP: { name, data, method, crc, csize, usize, time, date }. */
function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  assert.ok(eocd >= 0, 'no end-of-central-directory record');
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  assert.equal(buf.readUInt16LE(eocd + 8), count, 'entries on this disk != total entries');
  assert.equal(cdOffset + cdSize, eocd, 'central directory does not end where the EOCD record starts');

  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50, `bad central header signature for entry ${i}`);
    const cd = {
      flags: buf.readUInt16LE(p + 8),
      method: buf.readUInt16LE(p + 10),
      time: buf.readUInt16LE(p + 12),
      date: buf.readUInt16LE(p + 14),
      crc: buf.readUInt32LE(p + 16),
      csize: buf.readUInt32LE(p + 20),
      usize: buf.readUInt32LE(p + 24),
      offset: buf.readUInt32LE(p + 42),
    };
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commentLen;

    const l = cd.offset;
    assert.equal(buf.readUInt32LE(l), 0x04034b50, `bad local header signature for ${name}`);
    const local = {
      flags: buf.readUInt16LE(l + 6),
      method: buf.readUInt16LE(l + 8),
      time: buf.readUInt16LE(l + 10),
      date: buf.readUInt16LE(l + 12),
      crc: buf.readUInt32LE(l + 14),
      csize: buf.readUInt32LE(l + 18),
      usize: buf.readUInt32LE(l + 22),
    };
    const localNameLen = buf.readUInt16LE(l + 26);
    const localExtraLen = buf.readUInt16LE(l + 28);
    assert.equal(buf.subarray(l + 30, l + 30 + localNameLen).toString('utf8'), name, `local name differs for ${name}`);
    for (const k of Object.keys(local)) assert.equal(local[k], cd[k], `${name}: local ${k} ${local[k]} != central ${cd[k]}`);

    const start = l + 30 + localNameLen + localExtraLen;
    const raw = buf.subarray(start, start + cd.csize);
    assert.equal(raw.length, cd.csize, `${name}: compressed data runs past the archive`);
    const data = cd.method === 8 ? zlib.inflateRawSync(raw) : Buffer.from(raw);
    assert.equal(data.length, cd.usize, `${name}: inflated size ${data.length} != recorded ${cd.usize}`);
    assert.equal(crc32(data), cd.crc, `${name}: CRC-32 mismatch`);
    entries.push({ name, data, ...cd });
  }
  assert.equal(p, cdOffset + cdSize, 'central directory size does not match its entries');
  return entries;
}

function listFiles(dir, base = '') {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...listFiles(path.join(dir, e.name), rel));
    else if (e.isFile()) out.push(rel);
  }
  return out;
}

/** Runs the real build script against `pluginDir` in a temp layout; returns the ZIP bytes. */
function build(pluginDir) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'app-plugin-zip-'));
  temps.push(tmp);
  fs.mkdirSync(path.join(tmp, 'scripts'));
  fs.copyFileSync(SCRIPT, path.join(tmp, 'scripts', 'build-app-plugin.js'));
  fs.cpSync(pluginDir, path.join(tmp, 'providers', 'claude', 'plugin'), { recursive: true });
  execFileSync(process.execPath, [path.join(tmp, 'scripts', 'build-app-plugin.js')], { cwd: tmp, stdio: 'pipe' });
  const zip = path.join(tmp, 'dist', 'app-plugin', 'shippo-plugin.zip');
  return { bytes: fs.readFileSync(zip), zipPath: zip };
}

function fixturePlugin() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-plugin-src-'));
  temps.push(dir);
  const files = {
    '.claude-plugin/plugin.json': '{ "name": "shippo", "version": "9.9.9" }\n',
    '.mcp.json': '{ "mcpServers": {} }\n',
    'README.md': 'readme\n',
    'skills/alpha/SKILL.md': '---\nname: alpha\ndescription: a\n---\n\n' + 'Compressible line.\n'.repeat(4000),
    'skills/alpha/empty.md': '',
    'skills/beta/SKILL.md': '---\nname: beta\ndescription: b\n---\n',
  };
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  // Every byte value, so a text-mode or encoding slip shows up.
  fs.writeFileSync(path.join(dir, 'skills', 'beta', 'all-bytes.bin'), Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 31) % 256)));
  fs.writeFileSync(path.join(dir, 'skills', '.DS_Store'), 'finder junk');
  return dir;
}

function assertRoundTrip(pluginDir, entries) {
  const expected = listFiles(pluginDir).filter((rel) => path.basename(rel) !== '.DS_Store').sort((a, b) => a.localeCompare(b));
  assert.deepEqual(entries.map((e) => e.name), expected.map((rel) => `${ZIP_ROOT}/${rel}`), 'entries are not the plugin files, in sorted order');
  for (const e of entries) {
    const src = fs.readFileSync(path.join(pluginDir, e.name.slice(ZIP_ROOT.length + 1)));
    assert.ok(e.data.equals(src), `${e.name}: bytes differ from the source file`);
  }
}

test('every fixture file round-trips byte for byte, .DS_Store left out', () => {
  const src = fixturePlugin();
  const entries = readZip(build(src).bytes);
  assertRoundTrip(src, entries);
  const big = entries.find((e) => e.name === `${ZIP_ROOT}/skills/alpha/SKILL.md`);
  assert.equal(big.method, 8, 'expected deflate');
  assert.ok(big.csize < big.usize / 10, 'the repetitive file was not compressed');
  assert.equal(entries.find((e) => e.name.endsWith('empty.md')).usize, 0);
});

test('builds are deterministic: same input, same bytes, fixed 2021-01-01 timestamp', () => {
  const src = fixturePlugin();
  const first = build(src).bytes;
  const second = build(src).bytes;
  assert.ok(first.equals(second), 'two builds of the same input differ');
  const dosDate = ((2021 - 1980) << 9) | (1 << 5) | 1;
  for (const e of readZip(first)) {
    assert.equal(e.date, dosDate, `${e.name}: date is not 2021-01-01`);
    assert.equal(e.time, 0, `${e.name}: time is not 00:00`);
  }
});

test('the shipped plugin round-trips, and its file names are plain ASCII', () => {
  // The writer does not set the ZIP UTF-8 name flag, so names must stay ASCII.
  const entries = readZip(build(REAL_PLUGIN).bytes);
  assertRoundTrip(REAL_PLUGIN, entries);
  assert.ok(entries.length > 10, `only ${entries.length} entries`);
  for (const e of entries) {
    assert.match(e.name, /^[\x20-\x7e]+$/, `${e.name} is not plain ASCII`);
    assert.equal(e.flags & 0x0800, 0);
  }
});

test('python3 zipfile reads the archive and every CRC checks out', (t) => {
  if (spawnSync('python3', ['--version'], { stdio: 'ignore' }).status !== 0) {
    t.skip('python3 not installed');
    return;
  }
  const { zipPath } = build(REAL_PLUGIN);
  const r = spawnSync('python3', ['-I', '-c', 'import sys, zipfile\nz = zipfile.ZipFile(sys.argv[1])\nbad = z.testzip()\nprint(len(z.namelist()), bad)', zipPath], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const [count, bad] = r.stdout.trim().split(' ');
  assert.equal(bad, 'None', `zipfile reports a bad entry: ${bad}`);
  assert.equal(Number(count), listFiles(REAL_PLUGIN).filter((rel) => path.basename(rel) !== '.DS_Store').length);
});
