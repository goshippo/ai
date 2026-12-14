'use strict';

// Behavior tests for scripts/build-openai-plugin.js: the shipped sources pass
// and build a root-level ZIP of the canonical skills, and each OpenAI plugin
// directory rule rejects a package that breaks it. Each failure case mutates a
// throwaway copy of the real sources.
// Run: node --test tests/openai-plugin.test.js (part of npm test).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawnSync } = require('child_process');

const {
  checkPlugin, buildPlugin, run, parseOpenAIYaml, rewriteReferencePaths, DEFAULTS, PLUGIN_NAME, ZIP_NAME,
} = require('../scripts/build-openai-plugin.js');

const SCRIPT = path.resolve(__dirname, '..', 'scripts', 'build-openai-plugin.js');
const CANONICAL_SKILLS = fs.readdirSync(DEFAULTS.skillsDir, { withFileTypes: true })
  .filter(e => e.isDirectory() && fs.existsSync(path.join(DEFAULTS.skillsDir, e.name, 'SKILL.md')))
  .map(e => e.name)
  .sort();
const REFERENCES = fs.readdirSync(path.join(DEFAULTS.skillsDir, 'shippo', 'references'))
  .filter(f => f.endsWith('.md'))
  .sort();
const SILENT = { log: () => {}, error: () => {} };

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// Copy the plugin source and canonical skills, apply `mutate`, and return the
// check's errors.
function withCopy(mutate) {
  const dir = tmpDir('openai-plugin-');
  const opts = {
    sourceDir: path.join(dir, 'plugin'),
    skillsDir: path.join(dir, 'skills'),
  };
  fs.cpSync(DEFAULTS.sourceDir, opts.sourceDir, { recursive: true });
  fs.cpSync(DEFAULTS.skillsDir, opts.skillsDir, { recursive: true });
  try {
    mutate(opts);
    return checkPlugin(opts);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function editManifest(opts, fn) {
  const p = path.join(opts.sourceDir, '.codex-plugin', 'plugin.json');
  const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
  fn(doc);
  fs.writeFileSync(p, JSON.stringify(doc, null, 2) + '\n');
}

function writeFile(root, rel, content) {
  const p = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

function editFile(root, rel, fn) {
  const p = path.join(root, ...rel.split('/'));
  fs.writeFileSync(p, fn(fs.readFileSync(p, 'utf8')));
}

function assertRejects(errors, pattern) {
  assert.ok(errors.some(e => pattern.test(e)), `expected an error matching ${pattern}, got: ${JSON.stringify(errors, null, 2)}`);
}

// Minimal ZIP reader: central directory -> { name: Buffer }.
function readZip(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(eocd >= 0, 'end of central directory record not found');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50, 'bad central directory signature');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    assert.equal(buf.readUInt32LE(off), 0x04034b50, `bad local header for ${name}`);
    const start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    const raw = buf.subarray(start, start + csize);
    const data = method === 8 ? zlib.inflateRawSync(raw) : raw;
    assert.equal(data.length, size, `size mismatch for ${name}`);
    out.set(name, data);
    p += 46 + nlen + elen + clen;
  }
  return out;
}

function expectedEntries() {
  const names = ['.codex-plugin/plugin.json', '.mcp.json', 'assets/icon.png'];
  for (const skill of CANONICAL_SKILLS) {
    names.push(`skills/${skill}/SKILL.md`, `skills/${skill}/agents/openai.yaml`);
    if (fs.readFileSync(path.join(DEFAULTS.skillsDir, skill, 'SKILL.md'), 'utf8').includes('shippo/references/')) {
      for (const ref of REFERENCES) names.push(`skills/${skill}/shippo/references/${ref}`);
    }
  }
  return names.sort();
}

// --- Happy path --------------------------------------------------------------

test('the shipped OpenAI plugin sources pass every check', () => {
  assert.deepEqual(checkPlugin(), []);
});

test('builds a deterministic root-level ZIP of the canonical skills and the listing MCP declaration, without READMEs', () => {
  const out = tmpDir('openai-plugin-out-');
  try {
    const first = buildPlugin({ outDir: out });
    assert.deepEqual(first.errors, []);
    assert.equal(first.zipPath, path.join(out, ZIP_NAME));
    const zipBytes = fs.readFileSync(first.zipPath);
    const files = readZip(zipBytes);
    assert.deepEqual([...files.keys()].sort(), expectedEntries());

    const manifestSrc = fs.readFileSync(path.join(DEFAULTS.sourceDir, '.codex-plugin', 'plugin.json'));
    assert.ok(files.get('.codex-plugin/plugin.json').equals(manifestSrc), 'manifest must be packaged byte for byte at the archive root');
    assert.ok(files.get('assets/icon.png').equals(fs.readFileSync(path.join(DEFAULTS.sourceDir, 'assets', 'icon.png'))), 'icon must be the committed listing icon');
    assert.equal(JSON.parse(manifestSrc).name, PLUGIN_NAME);
    for (const skill of CANONICAL_SKILLS) {
      const canonical = fs.readFileSync(path.join(DEFAULTS.skillsDir, skill, 'SKILL.md'), 'utf8');
      // The only change from canonical: ../shippo/references/ citations point at the skill's own copy.
      assert.equal(files.get(`skills/${skill}/SKILL.md`).toString('utf8'), rewriteReferencePaths(canonical), `${skill}/SKILL.md must equal canonical after the reference-path rewrite`);
    }
    assert.ok(files.get('.mcp.json').equals(fs.readFileSync(path.join(DEFAULTS.sourceDir, '.mcp.json'))), '.mcp.json must be packaged byte for byte at the archive root');
    for (const name of files.keys()) {
      assert.doesNotMatch(name, /(^|\/)(README\.md|mcp\.json|\.app\.json|hooks\.json)$/);
    }

    // The unpacked copy matches the archive.
    for (const [name, data] of files) {
      assert.ok(fs.readFileSync(path.join(out, 'package', ...name.split('/'))).equals(data), `staged ${name} differs`);
    }

    // A second build produces the same bytes.
    const second = buildPlugin({ outDir: out });
    assert.ok(fs.readFileSync(second.zipPath).equals(zipBytes), 'build is not deterministic');
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('--check validates without writing anything', () => {
  const parent = tmpDir('openai-plugin-check-');
  const out = path.join(parent, 'out');
  try {
    const r = spawnSync(process.execPath, [SCRIPT, '--check', '--out', out], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.existsSync(out), false);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test('a failing build exits non-zero and writes nothing', () => {
  const dir = tmpDir('openai-plugin-fail-');
  const out = path.join(dir, 'out');
  const opts = { sourceDir: path.join(dir, 'plugin'), outDir: out, ...SILENT };
  try {
    fs.cpSync(DEFAULTS.sourceDir, opts.sourceDir, { recursive: true });
    writeFile(opts.sourceDir, '.mcp.json', '{"mcpServers":{}}\n');
    assert.equal(run(opts), 1);
    assert.equal(run({ ...opts, check: true }), 1);
    assert.equal(fs.existsSync(out), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- Manifest rules ----------------------------------------------------------

test('rejects a displayName or shortDescription over 30 characters', () => {
  assertRejects(withCopy(o => editManifest(o, m => { m.interface.displayName = 'Shippo Multi-Carrier Shipping Tools'; })), /displayName must be at most 30/);
  assertRejects(withCopy(o => editManifest(o, m => { m.interface.shortDescription = 'Multi-carrier shipping: rates, labels, tracking.'; })), /shortDescription must be at most 30/);
});

test('rejects a missing or over-long longDescription', () => {
  assertRejects(withCopy(o => editManifest(o, m => { delete m.interface.longDescription; })), /longDescription is required/);
  assertRejects(withCopy(o => editManifest(o, m => { m.interface.longDescription = 'x'.repeat(4001); })), /longDescription must be at most 4000/);
});

test('rejects a missing category or capabilities', () => {
  assertRejects(withCopy(o => editManifest(o, m => { delete m.interface.category; })), /category is required/);
  assertRejects(withCopy(o => editManifest(o, m => { delete m.interface.capabilities; })), /capabilities is required/);
});

test('rejects listing URLs that are missing, not HTTPS, or carry credentials', () => {
  assertRejects(withCopy(o => editManifest(o, m => { m.interface.websiteURL = 'http://goshippo.com'; })), /websiteURL must use https/);
  assertRejects(withCopy(o => editManifest(o, m => { delete m.interface.supportURL; })), /supportURL is required/);
  assertRejects(withCopy(o => editManifest(o, m => { m.interface.privacyPolicyURL = 'https://user:pass@goshippo.com/privacy'; })), /privacyPolicyURL must not embed credentials/);
});

test('rejects a version that is not a semantic version', () => {
  for (const v of ['2.1', 'v2.1.0', '2.1.0.1']) {
    assertRejects(withCopy(o => editManifest(o, m => { m.version = v; })), /version must be a semantic version/);
  }
});

test('rejects a malformed name and a rename of the listing identifier', () => {
  assertRejects(withCopy(o => editManifest(o, m => { m.name = 'Shippo_Plugin'; })), /lowercase letters, digits and single hyphens/);
  assertRejects(withCopy(o => editManifest(o, m => { m.name = 'shippo--plugin'; })), /lowercase letters, digits and single hyphens/);
  assertRejects(withCopy(o => editManifest(o, m => { m.name = 'shippo'; })), /must stay "app-/);
});

test('rejects more than 3, over-long, or repeated default prompts', () => {
  assertRejects(withCopy(o => editManifest(o, m => { m.interface.defaultPrompt.push('Validate this address'); })), /at most 3 prompts/);
  assertRejects(withCopy(o => editManifest(o, m => { m.interface.defaultPrompt[0] = 'Track '.repeat(30); })), /defaultPrompt\[0\] must be at most 128/);
  assertRejects(withCopy(o => editManifest(o, m => { m.interface.defaultPrompt[1] = m.interface.defaultPrompt[0]; })), /must be unique/);
});

test('rejects a manifest that does not name the skills directory', () => {
  assertRejects(withCopy(o => editManifest(o, m => { delete m.skills; })), /skills must be "\.\/skills\/"/);
});

function iconPath(o) {
  return path.join(o.sourceDir, 'assets', 'icon.png');
}

// Rewrite the committed PNG's IHDR width and height.
function resizePng(o, width, height) {
  const png = Buffer.from(fs.readFileSync(iconPath(o)));
  png.writeUInt32BE(width, 16);
  png.writeUInt32BE(height, 20);
  fs.writeFileSync(iconPath(o), png);
}

test('rejects a missing or unresolved listing icon', () => {
  assertRejects(withCopy(o => editManifest(o, m => { delete m.interface.logo; })), /interface\.logo is required/);
  assertRejects(withCopy(o => editManifest(o, m => { delete m.interface.composerIcon; })), /interface\.composerIcon is required/);
  assertRejects(withCopy(o => fs.rmSync(iconPath(o))), /logo points at \.\/assets\/icon\.png, which is not in the package/);
  assertRejects(withCopy(o => editManifest(o, m => { m.interface.composerIcon = './assets/missing.png'; })), /composerIcon points at \.\/assets\/missing\.png, which is not in the package/);
});

test('rejects an icon that is not square, under 48x48, over 5 MiB, or not an image type OpenAI accepts', () => {
  assertRejects(withCopy(o => resizePng(o, 256, 128)), /must be square \(got 256x128\)/);
  assertRejects(withCopy(o => resizePng(o, 32, 32)), /must be at least 48x48/);
  assertRejects(withCopy(o => fs.appendFileSync(iconPath(o), Buffer.alloc(5 * 1024 * 1024))), /larger than 5 MiB/);
  assertRejects(withCopy(o => {
    fs.renameSync(iconPath(o), path.join(o.sourceDir, 'assets', 'icon.gif'));
    editManifest(o, m => { m.interface.logo = './assets/icon.gif'; m.interface.composerIcon = './assets/icon.gif'; });
  }), /must be a PNG, JPEG, WebP or SVG/);
  assertRejects(withCopy(o => fs.writeFileSync(iconPath(o), 'not an image')), /not a readable PNG image/);
});

test('measures JPEG and WebP icons', () => {
  // Minimal headers: JPEG SOI + SOF0 (height, width); WebP RIFF + VP8X canvas (width-1, height-1).
  const jpeg = (w, h) => Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 0xff, w >> 8, w & 0xff, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const webp = (w, h) => {
    const b = Buffer.alloc(30);
    b.write('RIFF', 0, 'ascii');
    b.writeUInt32LE(22, 4);
    b.write('WEBPVP8X', 8, 'ascii');
    b.writeUInt32LE(10, 16);
    b.writeUIntLE(w - 1, 24, 3);
    b.writeUIntLE(h - 1, 27, 3);
    return b;
  };
  const useIcon = (o, name, data) => {
    fs.rmSync(iconPath(o));
    fs.writeFileSync(path.join(o.sourceDir, 'assets', name), data);
    editManifest(o, m => { m.interface.logo = `./assets/${name}`; m.interface.composerIcon = `./assets/${name}`; });
  };
  assert.deepEqual(withCopy(o => useIcon(o, 'icon.jpg', jpeg(256, 256))), []);
  assertRejects(withCopy(o => useIcon(o, 'icon.jpg', jpeg(300, 200))), /icon\.jpg must be square \(got 300x200\)/);
  assert.deepEqual(withCopy(o => useIcon(o, 'icon.webp', webp(512, 512))), []);
  assertRejects(withCopy(o => useIcon(o, 'icon.webp', webp(40, 40))), /icon\.webp must be at least 48x48/);
});

test('rejects an asset the manifest does not name', () => {
  assertRejects(withCopy(o => fs.copyFileSync(iconPath(o), path.join(o.sourceDir, 'assets', 'old-icon.png'))), /assets\/old-icon\.png: not named by any icon field/);
});

function editMcp(opts, fn) {
  const p = path.join(opts.sourceDir, '.mcp.json');
  const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
  fn(doc, doc.mcpServers.shippo);
  fs.writeFileSync(p, JSON.stringify(doc, null, 2) + '\n');
}

test('the package declares the listing MCP server: one server, exact URL, OAuth with DCR', () => {
  const doc = JSON.parse(fs.readFileSync(path.join(DEFAULTS.sourceDir, '.mcp.json'), 'utf8'));
  assert.deepEqual(Object.keys(doc.mcpServers), ['shippo']);
  const server = doc.mcpServers.shippo;
  assert.equal(server.url, 'https://mcp.shippo.com/', 'the URL OpenAI has on file, trailing slash included; an upload cannot change it');
  assert.deepEqual(server.extensions['com.openai'].auth, {
    type: 'oauth',
    authorizationUrl: 'https://goshippo.com/oauth/authorize',
    tokenUrl: 'https://goshippo.com/oauth/access_token',
    registrationUrl: 'https://goshippo.com/oauth/clients',
    client: { mode: 'dcr' },
    authorizationServerBase: 'https://goshippo.com',
    resource: 'https://mcp.shippo.com',
    baseScopes: [],
    defaultScopes: ['*'],
    oidcEnabled: false,
    scopesSupported: ['*'],
    tokenEndpointAuthMethodsSupported: ['none'],
  });
  const manifest = JSON.parse(fs.readFileSync(path.join(DEFAULTS.sourceDir, '.codex-plugin', 'plugin.json'), 'utf8'));
  assert.equal(manifest.mcpServers, './.mcp.json');
});

test('the MCP auth check ignores key order', () => {
  assert.deepEqual(withCopy(o => editMcp(o, (d, srv) => {
    const a = srv.extensions['com.openai'].auth;
    srv.extensions['com.openai'].auth = Object.fromEntries(Object.entries(a).reverse());
  })), []);
});

test('rejects a package without the listing MCP declaration, or with a changed one', () => {
  assertRejects(withCopy(o => fs.rmSync(path.join(o.sourceDir, '.mcp.json'))), /\.mcp\.json: missing; it declares the listing's existing MCP connection/);
  assertRejects(withCopy(o => editManifest(o, m => { delete m.mcpServers; })), /mcpServers must be "\.\/\.mcp\.json"/);
  assertRejects(withCopy(o => editMcp(o, d => { d.mcpServers.other = { url: 'https://example.com/mcp' }; })), /exactly one remote MCP server \(got 2\)/);
  assertRejects(withCopy(o => editMcp(o, (d, srv) => { srv.url = 'https://mcp.shippo.com'; })), /url must be https:\/\/mcp\.shippo\.com\/, the listing's existing MCP URL exactly/);
  assertRejects(withCopy(o => editMcp(o, (d, srv) => { srv.headers = { 'X-Shippo': '1' }; })), /may only have url and extensions \(found headers\)/);
  assertRejects(withCopy(o => editMcp(o, (d, srv) => { srv.apiKey = 'x'; })), /apiKey looks like a credential/);
  assertRejects(withCopy(o => editMcp(o, (d, srv) => { srv.extensions['com.openai'].auth.client = { mode: 'provided', clientSecret: 'x' }; })), /clientSecret looks like a credential/);
  assertRejects(withCopy(o => editMcp(o, (d, srv) => { srv.extensions['com.openai'].auth.type = 'none'; })), /auth must be exactly/);
  assertRejects(withCopy(o => editMcp(o, (d, srv) => { delete srv.extensions['com.openai'].auth.registrationUrl; })), /auth must be exactly/);
  // Leaving out a live setting clears it when the version goes live; without "*" Shippo refuses the sign-in.
  assertRejects(withCopy(o => editMcp(o, (d, srv) => { delete srv.extensions['com.openai'].auth.defaultScopes; })), /auth must be exactly/);
  assertRejects(withCopy(o => editMcp(o, (d, srv) => { srv.extensions['com.openai'].auth.resource = 'https://mcp.shippo.com/'; })), /auth must be exactly/);
  assertRejects(withCopy(o => editMcp(o, (d, srv) => { delete srv.extensions['com.openai'].auth.scopesSupported; })), /auth must be exactly/);
  assertRejects(withCopy(o => editMcp(o, (d, srv) => { srv.extensions['com.openai'].auth.tokenEndpointAuthMethodsSupported = ['client_secret_basic']; })), /auth must be exactly/);
  assertRejects(withCopy(o => writeFile(o.sourceDir, 'mcp.json', '{"mcpServers":{}}\n')), /mcp\.json is not allowed: a Codex-format package declares its MCP server in the root \.mcp\.json/);
});

test('rejects lifecycle hooks and app references', () => {
  assertRejects(withCopy(o => editManifest(o, m => { m.hooks = './hooks/hooks.json'; })), /hooks is not allowed: plugins with lifecycle hooks/);
  assertRejects(withCopy(o => writeFile(o.sourceDir, 'hooks/hooks.json', '{}\n')), /hooks\.json is not allowed/);
  assertRejects(withCopy(o => editManifest(o, m => { m.apps = './.app.json'; })), /apps is not allowed/);
  assertRejects(withCopy(o => writeFile(o.sourceDir, '.app.json', '{"apps":{}}\n')), /\.app\.json is not allowed/);
});

test('rejects test_credentials and reviewer_instructions in ZIP metadata', () => {
  assertRejects(withCopy(o => editManifest(o, m => {
    m.extensions = { 'com.openai': { review: { test_credentials: { username: 'reviewer' } } } };
  })), /review\.test_credentials is not allowed/);
  assertRejects(withCopy(o => editManifest(o, m => {
    m.extensions = { 'com.openai': { review: { reviewer_instructions: 'Sign in with the test account' } } };
  })), /review\.reviewer_instructions is not allowed/);
});

test('rejects credential-like keys and secret-shaped values', () => {
  assertRejects(withCopy(o => editManifest(o, m => {
    m.extensions = { 'com.openai': { auth: { clientSecret: 'x' } } };
  })), /auth\.clientSecret looks like a credential/);
  // Built at runtime so this file never holds a token-shaped literal.
  const fakeToken = 'shippo_' + 'live_' + 'a'.repeat(40);
  assertRejects(withCopy(o => editFile(o.skillsDir, 'tracking/SKILL.md', s => `${s}\nExample key: ${fakeToken}\n`)), /tracking\/SKILL\.md: contains what looks like a Shippo API token/);
});

test('rejects unexpected files in providers/openai/plugin/', () => {
  assertRejects(withCopy(o => writeFile(o.sourceDir, 'README.md', '# notes\n')), /README\.md is not allowed/);
  assertRejects(withCopy(o => writeFile(o.sourceDir, 'plugin.json', '{}\n')), /root plugin\.json turns the package into the portable format/);
  assertRejects(withCopy(o => writeFile(o.sourceDir, 'skills/tracking/SKILL.md', '---\nname: tracking\n---\n')), /unexpected file/);
});

// --- Skill rules -------------------------------------------------------------

test('rejects a skill without name and description frontmatter', () => {
  assertRejects(withCopy(o => editFile(o.skillsDir, 'tracking/SKILL.md', s => s.replace(/^description:.*\n/m, ''))), /tracking\/SKILL\.md: frontmatter description must be 1 to 1024/);
  assertRejects(withCopy(o => editFile(o.skillsDir, 'tracking/SKILL.md', s => s.replace(/^name: tracking$/m, 'name: package-tracking'))), /must match its folder "tracking"/);
  assertRejects(withCopy(o => editFile(o.skillsDir, 'tracking/SKILL.md', s => s.replace(/^---\n[\s\S]*?\n---\n/, ''))), /tracking\/SKILL\.md: missing YAML frontmatter/);
});

test('reference citations resolve from each packaged skill to its own copy', () => {
  const out = tmpDir('openai-plugin-refs-');
  try {
    const { errors, zipPath } = buildPlugin({ outDir: out });
    assert.deepEqual(errors, []);
    const files = readZip(fs.readFileSync(zipPath));
    let cited = 0;
    for (const [name, data] of files) {
      if (!name.startsWith('skills/') || !name.endsWith('.md')) continue;
      const text = data.toString('utf8');
      assert.doesNotMatch(text, /(^|[^\w./-])\.\.\/shippo\/references\//, `${name} still cites ../shippo/references/, which points outside the skill`);
      for (const ref of text.match(/(?<![\w./-])(?:\.{1,2}\/)*(?:[\w-]+\/)*references\/[\w.-]+\.md/g) || []) {
        cited += 1;
        const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(name), ref));
        assert.ok(files.has(resolved), `${name}: ${ref} does not resolve inside the ZIP`);
      }
    }
    assert.ok(cited > 0, 'expected the packaged skills to cite shared references');
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('rewrites ../shippo/references/ citations and leaves other paths alone', () => {
  assert.equal(rewriteReferencePaths('See `../shippo/references/a.md` and [b](../shippo/references/b.md).'),
    'See `shippo/references/a.md` and [b](shippo/references/b.md).');
  assert.equal(rewriteReferencePaths('Repo path skills/shippo/references/a.md stays.'), 'Repo path skills/shippo/references/a.md stays.');
});

test('rejects a reference path that does not resolve from the citing file', () => {
  assertRejects(withCopy(o => editFile(o.skillsDir, 'shippo/references/carrier-guide.md', s => `${s}\nSee \`../shippo/references/customs-guide.md\`.\n`)),
    /carrier-guide\.md: cites \.\.\/shippo\/references\/customs-guide\.md, which does not resolve inside the package/);
});

test('rejects a cited shared reference that does not exist', () => {
  assertRejects(withCopy(o => editFile(o.skillsDir, 'tracking/SKILL.md', s => `${s}\nSee \`shippo/references/missing-guide.md\`.\n`)), /cites shippo\/references\/missing-guide\.md, which does not exist/);
});

test('rejects a relative Markdown link that does not resolve inside the package', () => {
  assertRejects(withCopy(o => editFile(o.skillsDir, 'shippo/references/carrier-guide.md', s => `${s}\nSee [the guide](no-such-guide.md).\n`)), /carrier-guide\.md: link to no-such-guide\.md does not resolve/);
});

test('rejects a canonical skill without openai.yaml, and an openai.yaml without a skill', () => {
  assertRejects(withCopy(o => fs.rmSync(path.join(o.sourceDir, 'skills', 'tracking'), { recursive: true })), /skills\/tracking: missing providers\/openai\/plugin\/skills\/tracking\/agents\/openai\.yaml/);
  assertRejects(withCopy(o => writeFile(o.sourceDir, 'skills/no-such-skill/agents/openai.yaml', 'interface:\n  display_name: "X"\n')), /no canonical skill "no-such-skill"/);
});

test('rejects openai.yaml that is over the limits, wires an MCP dependency, or is not a flat map', () => {
  const yaml = 'skills/tracking/agents/openai.yaml';
  assertRejects(withCopy(o => editFile(o.sourceDir, yaml, s => s.replace(/display_name: ".*"/, `display_name: "${'Shippo '.repeat(10)}"`))), /interface\.display_name must be at most 64/);
  assertRejects(withCopy(o => editFile(o.sourceDir, yaml, s => s.replace(/^ {2}short_description:.*\n/m, ''))), /interface\.short_description is required/);
  assertRejects(withCopy(o => editFile(o.sourceDir, yaml, s => `${s}dependencies:\n  tools: "shippo"\n`)), /dependencies is not allowed/);
  assertRejects(withCopy(o => editFile(o.sourceDir, yaml, s => `${s}  icons:\n    - "./a.png"\n`)), /unsupported YAML/);
});

test('reads quoted openai.yaml values', () => {
  const parsed = parseOpenAIYaml('interface:\n  display_name: "Shippo \\"Tracking\\""\n  short_description: \'It\'\'s fast\'\n');
  assert.deepEqual(parsed.value, { interface: { display_name: 'Shippo "Tracking"', short_description: 'It\'s fast' } });
});
