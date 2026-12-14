'use strict';

// Every icon this repo ships is the navy hippo on a white background, the same
// mark as the ChatGPT/Codex listing. These tests read the pixels (PNG) and the
// paint (SVG), so an icon that goes back to the old green tile, or to a
// transparent background, fails here.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.resolve(__dirname, '..');
const NAVY = [0x0e, 0x24, 0x2d];
const OLD_GREEN = [0x26, 0xd9, 0x90];

const PNG_ICONS = [
  // The Claude plugin icon; the Claude directory takes square images of 512 to 2048 px.
  { file: 'providers/claude/plugin/.claude-plugin/icon.png', minSize: 512, maxSize: 2048 },
  { file: 'tools/modelcontextprotocol/shippo_icon.png' },
  { file: 'tools/modelcontextprotocol/assets/shippo-logo.png' },
  // The ClawHub skill icon; the bundle's agents/openai.yaml points at it.
  { file: 'providers/clawhub/skills/shippo/assets/icon.png' },
  // The OpenAI plugin directory listing icon (logo and composerIcon in its manifest).
  { file: 'providers/openai/plugin/assets/icon.png' },
];
const SVG_ICONS = ['providers/antigravity/plugin/assets/logo.svg'];

// Minimal PNG reader: 8-bit, non-interlaced grey, grey+alpha, RGB or RGBA.
function readPng(buf) {
  assert.ok(buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'not a PNG file');
  let off = 8;
  let header = null;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('latin1', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      header = { width: data.readUInt32BE(0), height: data.readUInt32BE(4), depth: data[8], colorType: data[9], interlace: data[12] };
    } else if (type === 'IDAT') {
      idat.push(data);
    }
    off += 12 + len;
  }
  assert.ok(header, 'PNG has no IHDR');
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[header.colorType];
  assert.ok(channels && header.depth === 8 && header.interlace === 0,
    `unsupported PNG layout (color type ${header.colorType}, depth ${header.depth}, interlace ${header.interlace})`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = header.width * channels;
  const out = Buffer.alloc(stride * header.height);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < header.height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? line[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      line[x] = (line[x] + add) & 0xff;
    }
    line.copy(out, y * stride);
    prev = line;
  }
  const pixel = (x, y) => {
    const i = (y * header.width + x) * channels;
    if (channels === 1) return [out[i], out[i], out[i], 255];
    if (channels === 2) return [out[i], out[i], out[i], out[i + 1]];
    if (channels === 3) return [out[i], out[i + 1], out[i + 2], 255];
    return [out[i], out[i + 1], out[i + 2], out[i + 3]];
  };
  return { width: header.width, height: header.height, pixel };
}

const distance = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
const isWhite = p => p[0] >= 250 && p[1] >= 250 && p[2] >= 250;

for (const icon of PNG_ICONS) {
  test(`${icon.file} is the navy hippo on white`, () => {
    const img = readPng(fs.readFileSync(path.join(ROOT, icon.file)));
    assert.equal(img.width, img.height, 'icon must be square');
    if (icon.minSize) assert.ok(img.width >= icon.minSize && img.width <= icon.maxSize, `size ${img.width} px is outside ${icon.minSize} to ${icon.maxSize}`);

    let navy = 0;
    let green = 0;
    let seeThrough = 0;
    for (let y = 0; y < img.height; y++) {
      for (let x = 0; x < img.width; x++) {
        const p = img.pixel(x, y);
        if (p[3] < 255) seeThrough++;
        if (distance(p, NAVY) < 30) navy++;
        if (distance(p, OLD_GREEN) < 60) green++;
      }
    }
    const total = img.width * img.height;
    assert.equal(seeThrough, 0, 'background must be solid, not transparent');
    for (const [x, y] of [[0, 0], [img.width - 1, 0], [0, img.height - 1], [img.width - 1, img.height - 1]]) {
      assert.ok(isWhite(img.pixel(x, y)), `corner (${x}, ${y}) is not white`);
    }
    assert.ok(navy / total > 0.1, `navy covers ${(100 * navy / total).toFixed(1)}% of the icon, expected the hippo mark`);
    assert.equal(green, 0, 'icon still has the old green');
  });
}

for (const file of SVG_ICONS) {
  test(`${file} paints only navy and white`, () => {
    const svg = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const norm = c => c.toLowerCase().replace(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/, '#$1$1$2$2$3$3');
    const paints = [...svg.matchAll(/(?:fill|stroke)\s*[:=]\s*"?\s*(#[0-9a-fA-F]{3,6}|[a-z]+)/g)]
      .map(m => norm(m[1])).filter(c => c !== 'none');
    assert.ok(paints.length >= 2, 'expected a background and a mark');
    assert.deepEqual([...new Set(paints)].sort(), ['#0e242d', '#ffffff']);
    assert.ok(!/<image\b/.test(svg), 'logo must be vector paths, not an embedded image');
  });
}

// Every image under providers/ and tools/ ships in a plugin, the ClawHub bundle
// or the MCP bridge, so each one must be in the lists above.
test('every image under providers/ and tools/ is checked here', () => {
  const found = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(rel);
      else if (/\.(png|svg|jpe?g|gif|webp|ico)$/i.test(entry.name)) found.push(rel);
    }
  };
  walk('providers');
  walk('tools');
  assert.deepEqual(found.sort(), [...PNG_ICONS.map(i => i.file), ...SVG_ICONS].sort());
});
