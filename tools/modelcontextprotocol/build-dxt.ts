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
// (https://github.com/modelcontextprotocol/mcpb/issues/308). checkManifest runs
// the JSON schema those packers use, plus their rule that the manifest names
// its version, and checks that the files the manifest points at are packed.
import esbuild from 'esbuild';
import { Ajv } from 'ajv';
import addFormatsModule from 'ajv-formats';
import { zipSync, type Zippable } from 'fflate';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
const SCHEMA_VERSION = '0.1';
// How manifest.json's launch arguments refer to the unpacked extension folder.
const DIRNAME = '${__dirname}/';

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

// ajv-formats is CommonJS. Under NodeNext, TypeScript types its default import
// as the module object, so take .default when it is there; at run time the
// import is already the plugin function.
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
  // The packers pick the schema from this key and refuse a manifest without it;
  // the JSON schema itself does not require it.
  const declared = manifest.manifest_version ?? manifest.dxt_version;
  if (declared !== SCHEMA_VERSION) {
    errors.push(
      `manifest.json must set dxt_version (or manifest_version) to "${SCHEMA_VERSION}", the version schemas/ covers; found ${JSON.stringify(declared)}`,
    );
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
  // Claude Desktop launches server.mcp_config, not entry_point.
  for (const arg of manifest.server?.mcp_config?.args ?? []) {
    if (typeof arg === 'string' && arg.startsWith(DIRNAME) && !files.includes(arg.slice(DIRNAME.length))) {
      errors.push(`manifest.json server.mcp_config.args launches ${arg.slice(DIRNAME.length)}, which is not in the files the .dxt holds`);
    }
  }
  return errors;
}

/**
 * Zips the listed files (paths relative to root) and returns the zip bytes.
 * `sources` maps a listed path to the file to read for it instead (the build
 * uses it for a bundle written elsewhere). Throws if a file is missing. Each
 * entry records its Unix mode as a regular file (S_IFREG plus the permission
 * bits), the way zip tools on Unix do.
 */
export function packDxt(root: string, files: string[] = DXT_FILES, sources: Record<string, string> = {}): Uint8Array {
  const entries: Zippable = {};
  for (const rel of files) {
    const full = sources[rel] ?? join(root, rel);
    if (!existsSync(full)) throw new Error(`cannot pack ${rel}: ${full} does not exist`);
    const mode = statSync(full).mode & 0o777;
    // >>> 0 keeps the value unsigned: S_IFREG << 16 overflows a signed 32-bit int.
    entries[rel] = [readFileSync(full), { os: 3, attrs: ((S_IFREG | mode) << 16) >>> 0 }];
  }
  return zipSync(entries, { level: 9 });
}

const readJson = (rel: string): Json => JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));

export interface BuildOptions {
  /** Where to write the .dxt. */
  out?: string;
  /** The folder that receives dxt-dist/index.js, the bundle. */
  bundleDir?: string;
  /** The manifest and package.json to check; read from this folder when absent. */
  manifest?: Json;
  pkg?: Json;
}

/**
 * Builds the .dxt: checks the manifest, bundles the bridge into
 * <bundleDir>/dxt-dist/index.js, and writes the zip to `out`. Throws, before
 * bundling or writing anything, if the manifest cannot be packed.
 */
export async function buildDxt({
  out = join(ROOT, 'shippo.dxt'),
  bundleDir = ROOT,
  manifest = readJson('manifest.json'),
  pkg = readJson('package.json'),
}: BuildOptions = {}): Promise<void> {
  const errors = checkManifest(manifest, pkg, JSON.parse(readFileSync(MANIFEST_SCHEMA_PATH, 'utf8')));
  if (errors.length > 0) {
    throw new Error(`manifest.json cannot be packed:\n  ${errors.join('\n  ')}`);
  }

  const bundle = join(bundleDir, 'dxt-dist', 'index.js');
  mkdirSync(dirname(bundle), { recursive: true });
  await esbuild.build({
    absWorkingDir: ROOT,
    entryPoints: ['src/index.ts'],
    bundle: true,
    outfile: bundle,
    platform: 'node',
    target: 'node18',
    // ESM (not CJS): the package is "type": "module", so a .js entry is loaded as
    // ESM, and the bridge's version.ts reads package.json via import.meta.url,
    // which esbuild only populates under the esm format.
    format: 'esm',
    minify: true,
    logLevel: 'warning',
  });
  chmodSync(bundle, 0o755);

  writeFileSync(out, packDxt(ROOT, DXT_FILES, { 'dxt-dist/index.js': bundle }));
}

// Run only when executed directly. realpath on both sides, so a symlinked
// checkout or path still builds instead of exiting silently.
const invokedDirectly = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  try {
    await buildDxt();
    console.log(`packed shippo.dxt (${DXT_FILES.length} files)`);
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
