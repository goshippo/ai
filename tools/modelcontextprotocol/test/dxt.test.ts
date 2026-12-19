import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { unzipSync } from 'fflate';
import { DXT_FILES, MANIFEST_SCHEMA_PATH, buildDxt, checkManifest, packDxt } from '../build-dxt.ts';

type Json = Record<string, any>;

const readJson = (rel: string): Json => JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'));
const manifest = readJson('../manifest.json');
const pkg = readJson('../package.json');
const schema = JSON.parse(readFileSync(MANIFEST_SCHEMA_PATH, 'utf8'));

function withTempDir(fn: (dir: string) => void | Promise<void>): () => Promise<void> {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shippo-dxt-'));
    try {
      await fn(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

// Reads each entry's name, host OS and Unix mode (file type and permission
// bits) from the zip's central directory (fflate's unzip does not expose
// external attributes).
function zipEntryModes(zip: Uint8Array): Map<string, { os: number; mode: number }> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let eocd = zip.length - 22;
  while (eocd >= 0 && view.getUint32(eocd, true) !== 0x06054b50) eocd--;
  assert.ok(eocd >= 0, 'zip has an end of central directory record');
  const count = view.getUint16(eocd + 10, true);
  let at = view.getUint32(eocd + 16, true);
  const entries = new Map<string, { os: number; mode: number }>();
  for (let i = 0; i < count; i++) {
    assert.equal(view.getUint32(at, true), 0x02014b50, 'central directory header');
    const os = view.getUint8(at + 5);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const mode = view.getUint32(at + 38, true) >>> 16;
    const name = Buffer.from(zip.subarray(at + 46, at + 46 + nameLength)).toString('utf8');
    entries.set(name, { os, mode });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

test('manifest.json passes the official MCP Bundle manifest schema and matches package.json', () => {
  assert.deepEqual(checkManifest(manifest, pkg, schema), []);
});

test('a manifest key the schema does not define is refused', () => {
  const errors = checkManifest({ ...structuredClone(manifest), bogus_key: true }, pkg, schema);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /bogus_key/);
});

test('a manifest without a required field is refused', () => {
  const m = structuredClone(manifest);
  delete m.author;
  assert.match(checkManifest(m, pkg, schema).join('\n'), /author/);
});

test('format rules are checked: a documentation value that is not a URL is refused', () => {
  const m = structuredClone(manifest);
  m.documentation = 'not a url';
  assert.match(checkManifest(m, pkg, schema).join('\n'), /\/documentation: must match format "uri"/);
});

test('a manifest that does not name its manifest version is refused, as the official packer does', () => {
  const m = structuredClone(manifest);
  delete m.dxt_version;
  assert.deepEqual(checkManifest(m, pkg, schema), [
    'manifest.json must set dxt_version (or manifest_version) to "0.1", the version schemas/ covers; found undefined',
  ]);
});

test('a manifest version that differs from package.json is refused', () => {
  assert.deepEqual(checkManifest(manifest, { ...pkg, version: '9.9.9' }, schema), [
    `manifest.json version ${manifest.version} does not match package.json version 9.9.9`,
  ]);
});

test('an entry point or icon that is not on the .dxt file list is refused', () => {
  const m = structuredClone(manifest);
  m.server.entry_point = 'dist/index.js';
  m.icon = 'icon.png';
  assert.deepEqual(checkManifest(m, pkg, schema), [
    'manifest.json server.entry_point dist/index.js is not in the files the .dxt holds',
    'manifest.json icon icon.png is not in the files the .dxt holds',
  ]);
});

test('a launch argument that points at a file the .dxt would not hold is refused', () => {
  const m = structuredClone(manifest);
  m.server.mcp_config.args = ['${__dirname}/dist/index.js'];
  assert.deepEqual(checkManifest(m, pkg, schema), [
    'manifest.json server.mcp_config.args launches dist/index.js, which is not in the files the .dxt holds',
  ]);
});

test(
  'packDxt zips exactly the listed files with their contents and Unix modes',
  withTempDir((dir) => {
    for (const rel of DXT_FILES) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), `content of ${rel}`);
    }
    chmodSync(join(dir, 'dxt-dist/index.js'), 0o755);
    chmodSync(join(dir, 'manifest.json'), 0o644);
    // Files that are not listed stay out.
    writeFileSync(join(dir, 'not-listed.txt'), 'x');
    mkdirSync(join(dir, 'node_modules'));
    writeFileSync(join(dir, 'node_modules/dep.js'), 'x');

    const zip = packDxt(dir);
    const files = unzipSync(zip);
    assert.deepEqual(Object.keys(files).sort(), [...DXT_FILES].sort());
    for (const rel of DXT_FILES) {
      assert.equal(Buffer.from(files[rel]).toString('utf8'), `content of ${rel}`);
    }
    // Windows has no Unix permission bits for chmod to set.
    if (process.platform !== 'win32') {
      const modes = zipEntryModes(zip);
      assert.deepEqual(modes.get('dxt-dist/index.js'), { os: 3, mode: 0o100755 });
      assert.deepEqual(modes.get('manifest.json'), { os: 3, mode: 0o100644 });
    }
  }),
);

test(
  'packDxt refuses to pack when a listed file is missing',
  withTempDir((dir) => {
    writeFileSync(join(dir, 'manifest.json'), '{}');
    assert.throws(() => packDxt(dir, ['manifest.json', 'dxt-dist/index.js']), /cannot pack dxt-dist\/index\.js/);
  }),
);

test(
  'buildDxt refuses a manifest that cannot be packed, before bundling or writing anything',
  withTempDir(async (dir) => {
    const out = join(dir, 'shippo.dxt');
    const bad = { ...structuredClone(manifest), bogus_key: true };
    await assert.rejects(buildDxt({ out, bundleDir: dir, manifest: bad }), /manifest\.json cannot be packed:[\s\S]*bogus_key/);
    assert.equal(existsSync(out), false);
    assert.equal(existsSync(join(dir, 'dxt-dist')), false);
  }),
);

test(
  'the built .dxt holds the listed files and its bundled bridge runs with no node_modules',
  withTempDir(async (dir) => {
    const out = join(dir, 'shippo.dxt');
    // The bundle goes to the temp folder too, so the test writes nothing into the package.
    await buildDxt({ out, bundleDir: join(dir, 'bundle') });
    const files = unzipSync(readFileSync(out));
    assert.deepEqual(Object.keys(files).sort(), [...DXT_FILES].sort());
    assert.deepEqual(JSON.parse(Buffer.from(files['manifest.json']).toString('utf8')), manifest);

    // Unpack the way Claude Desktop does and run the entry point it launches.
    const unpacked = join(dir, 'unpacked');
    for (const [rel, data] of Object.entries(files)) {
      mkdirSync(dirname(join(unpacked, rel)), { recursive: true });
      writeFileSync(join(unpacked, rel), data);
    }
    const entry = join(unpacked, manifest.server.entry_point);
    const version = execFileSync(process.execPath, [entry, '--version'], { cwd: unpacked, encoding: 'utf8' });
    assert.equal(version.trim(), pkg.version);
  }),
);
