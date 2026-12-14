// Builds the Desktop Extension (.dxt) for one-click install into Claude Desktop.
// The .dxt must be self-contained (no node_modules on the user's machine), so
// unlike the npm build (tsup, deps external) this bundles everything into a
// single ESM file with esbuild, checks manifest.json against the official MCP
// Bundle manifest schema, then zips the files in DXT_FILES.
//
// A .dxt is a zip with manifest.json at its root. This script writes the zip
// itself rather than using a packer package: @anthropic-ai/dxt is deprecated,
// and its successor @anthropic-ai/mcpb (2.1.2) still pins zod 3 and tmp 0.0.33,
// which have open advisories with no fixed version in range
// (https://github.com/modelcontextprotocol/mcpb/issues/308). The schema check
// below is the same one those packers run before packing.
import esbuild from 'esbuild';
import { Ajv } from 'ajv';
import addFormatsModule from 'ajv-formats';
import { zipSync, type Zippable } from 'fflate';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// API-KEY-AUTH (hidden until the hosted key door ships): manifest.json is pure
// OAuth today. JSON has no comments, so the optional API-key config lives here.
// When the key door ships, add this back to manifest.json as a top-level
// "user_config" and set server.mcp_config.env accordingly:
//
//   "user_config": {
//     "shippo_api_key": {
//       "type": "string",
//       "title": "Shippo API key (optional)",
//       "description": "Leave blank to sign in with OAuth in your browser (recommended). Or paste a Shippo API key (shippo_test_... or shippo_live_...) for headless / API-key use once the hosted key door is enabled.",
//       "sensitive": true,
//       "required": false,
//       "multiple": false
//     }
//   },
//   ... and inside server.mcp_config:
//   "env": { "SHIPPO_API_KEY": "${user_config.shippo_api_key}" }

const ROOT = dirname(fileURLToPath(import.meta.url));
const S_IFREG = 0o100000;

// The schema for manifests that declare "dxt_version": "0.1" (see its $comment).
export const MANIFEST_SCHEMA_PATH = join(ROOT, 'schemas', 'mcpb-manifest-v0.1.schema.json');

// Everything the .dxt holds, relative to this folder. An allowlist, so a build
// can neither drop the entry point (3.0.3's ignore file did) nor sweep in
// node_modules, sources or tests.
export const DXT_FILES = [
  'manifest.json',
  // src/version.ts reads the version from ../package.json at run time.
  'package.json',
  // The bundled entry point (manifest.json server.entry_point).
  'dxt-dist/index.js',
  // The extension icon (manifest.json icon).
  'shippo_icon.png',
  'README.md',
  // The README shows this logo.
  'assets/shippo-logo.png',
  'LICENSE',
  '.node-version',
];

type Json = Record<string, any>;

// ajv-formats is CommonJS; under NodeNext its default import is the module
// object, with the plugin function on .default.
const addFormats = ((addFormatsModule as any).default ?? addFormatsModule) as (ajv: Ajv) => Ajv;

/**
 * Checks a manifest before it is packed. Returns one message per problem, or
 * an empty list when the manifest can be packed.
 */
export function checkManifest(manifest: Json, pkg: Json, schema: Json, files: string[] = DXT_FILES): string[] {
  const errors: string[] = [];
  const ajv = new Ajv({ allErrors: true });
  addFormats(ajv);
  const validate = ajv.compile(schema);
  if (!validate(manifest)) {
    for (const e of validate.errors ?? []) {
      const where = e.instancePath || '(top level)';
      const extra = e.keyword === 'additionalProperties' ? ` (${(e.params as Json).additionalProperty})` : '';
      errors.push(`manifest.json ${where}: ${e.message}${extra}`);
    }
  }
  if (manifest.version !== pkg.version) {
    errors.push(`manifest.json version ${manifest.version} does not match package.json version ${pkg.version}`);
  }
  const entry = manifest.server?.entry_point;
  if (entry && !files.includes(entry)) {
    errors.push(`manifest.json server.entry_point ${entry} is not in the files the .dxt holds`);
  }
  if (manifest.icon && !files.includes(manifest.icon)) {
    errors.push(`manifest.json icon ${manifest.icon} is not in the files the .dxt holds`);
  }
  return errors;
}

/**
 * Zips the listed files (paths relative to root) and returns the zip bytes.
 * Throws if a file is missing. Each entry records its Unix mode as a regular
 * file (S_IFREG plus the permission bits), the way zip tools on Unix do.
 */
export function packDxt(root: string, files: string[] = DXT_FILES): Uint8Array {
  const entries: Zippable = {};
  for (const rel of files) {
    const full = join(root, rel);
    if (!existsSync(full)) throw new Error(`cannot pack ${rel}: ${full} does not exist`);
    const mode = statSync(full).mode & 0o777;
    // >>> 0 keeps the value unsigned: S_IFREG << 16 overflows a signed 32-bit int.
    entries[rel] = [readFileSync(full), { os: 3, attrs: ((S_IFREG | mode) << 16) >>> 0 }];
  }
  return zipSync(entries, { level: 9 });
}

const readJson = (rel: string): Json => JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));

/**
 * Builds the .dxt: checks the manifest, bundles the bridge into
 * dxt-dist/index.js, and writes the zip to `out`. Throws if the manifest
 * cannot be packed.
 */
export async function buildDxt(out: string = join(ROOT, 'shippo.dxt')): Promise<void> {
  const errors = checkManifest(readJson('manifest.json'), readJson('package.json'), JSON.parse(readFileSync(MANIFEST_SCHEMA_PATH, 'utf8')));
  if (errors.length > 0) {
    throw new Error(`manifest.json cannot be packed:\n  ${errors.join('\n  ')}`);
  }

  mkdirSync(join(ROOT, 'dxt-dist'), { recursive: true });
  await esbuild.build({
    absWorkingDir: ROOT,
    entryPoints: ['src/index.ts'],
    bundle: true,
    outfile: 'dxt-dist/index.js',
    platform: 'node',
    target: 'node18',
    // ESM (not CJS): the package is "type": "module", so a .js entry is loaded as
    // ESM, and the bridge's version.ts reads package.json via import.meta.url,
    // which esbuild only populates under the esm format.
    format: 'esm',
    minify: true,
    logLevel: 'warning',
  });
  chmodSync(join(ROOT, 'dxt-dist/index.js'), 0o755);

  writeFileSync(out, packDxt(ROOT));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await buildDxt();
    console.log(`packed shippo.dxt (${DXT_FILES.length} files)`);
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
