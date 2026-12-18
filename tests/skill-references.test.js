'use strict';

// Shared references must be reachable from wherever an agent reads them.
// - In skills/ and the plugin bundles that install as real folders
//   (providers/*/plugin/skills/ for Claude Code, Codex and Antigravity), a
//   skill names a shared reference as `../shippo/references/<file>.md`,
//   relative to its own folder, and that file must exist in the same layout.
// - OpenClaw publishes each plugin skill on its own and resolves a skill's
//   relative paths inside that skill's folder, so its mirror is
//   self-contained: a skill names a reference as `references/<file>.md`, the
//   file sits inside the skill, and so does every guide that file names.
// - The knowledge pack is a single uploaded file: it must carry no file paths,
//   only pointers to its own Reference Guides sections.
// - The ClawHub digest is the shippo skill itself, so it names its bundled
//   references as `references/<file>.md`. The bundle ships every shared
//   reference, so every name must resolve inside it.
// Files under shippo/references/ link to each other by bare file name and are
// not scanned here.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
// Mirrors whose skills carry their own copies of the guides they cite.
const SELF_CONTAINED = new Set(['providers/openclaw/plugin/skills']);
const GUIDE_NAMES = fs.readdirSync(path.join(ROOT, 'skills/shippo/references')).filter((n) => n.endsWith('.md'));
// Any path that ends in references/<file>.md, whatever prefix it carries, so a
// wrong prefix (`../../shippo/...`, a missing `shippo/`) is seen and judged.
const REF = /(?<![\w./-])(?:\.{1,2}\/)*(?:[\w-]+\/)*references\/[\w.-]+\.md/g;

function skillFiles(skillsDir) {
  if (!fs.existsSync(skillsDir)) return [];
  const out = [];
  for (const name of fs.readdirSync(skillsDir)) {
    if (name === 'shippo') continue; // the shared references folder, not a skill
    for (const file of ['SKILL.md', 'README.md']) {
      const p = path.join(skillsDir, name, file);
      if (fs.existsSync(p)) out.push(p);
    }
  }
  return out;
}

function layouts() {
  const dirs = [path.join(ROOT, 'skills')];
  const providers = path.join(ROOT, 'providers');
  for (const name of fs.readdirSync(providers)) {
    const d = path.join(providers, name, 'plugin', 'skills');
    if (fs.existsSync(d)) dirs.push(d);
  }
  return dirs;
}

for (const skillsDir of layouts()) {
  const label = path.relative(ROOT, skillsDir).split(path.sep).join('/');
  if (SELF_CONTAINED.has(label)) {
    test(`${label}: every reference path is references/<file>.md and resolves inside the skill`, () => {
      const files = skillFiles(skillsDir);
      assert.ok(files.length > 0, `no skills found under ${label}`);
      assert.ok(!fs.existsSync(path.join(skillsDir, 'shippo')), `${label}/shippo must not be shipped: it is not a skill`);
      const problems = [];
      let count = 0;
      for (const file of files) {
        const text = fs.readFileSync(file, 'utf8');
        for (const m of text.matchAll(REF)) {
          count += 1;
          const ref = m[0];
          const where = `${path.relative(ROOT, file)}: ${ref}`;
          const want = `references/${path.basename(ref)}`;
          if (ref !== want) {
            problems.push(`${where} (write ${want})`);
            continue;
          }
          if (!fs.existsSync(path.join(path.dirname(file), ref))) problems.push(`${where} (not inside this skill)`);
        }
      }
      // A guide that names another guide needs that one beside it too.
      for (const name of fs.readdirSync(skillsDir)) {
        const refs = path.join(skillsDir, name, 'references');
        if (!fs.existsSync(refs)) continue;
        for (const guide of fs.readdirSync(refs)) {
          const text = fs.readFileSync(path.join(refs, guide), 'utf8');
          for (const other of GUIDE_NAMES) {
            if (other !== guide && text.includes(other) && !fs.existsSync(path.join(refs, other))) {
              problems.push(`${label}/${name}/references/${guide} names ${other}, which is not inside this skill`);
            }
          }
        }
      }
      assert.ok(count > 0, `no reference paths found under ${label}`);
      assert.deepStrictEqual(problems, []);
    });
    continue;
  }
  test(`${label}: every shared-reference path is ../shippo/references/<file>.md and resolves`, () => {
    const files = skillFiles(skillsDir);
    assert.ok(files.length > 0, `no skills found under ${label}`);
    const problems = [];
    let count = 0;
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      for (const m of text.matchAll(REF)) {
        count += 1;
        const ref = m[0];
        const where = `${path.relative(ROOT, file)}: ${ref}`;
        const want = `../shippo/references/${path.basename(ref)}`;
        if (ref !== want) {
          problems.push(`${where} (write ${want})`);
          continue;
        }
        const target = path.resolve(path.dirname(file), ref);
        if (!fs.existsSync(target)) problems.push(`${where} (no such file in this layout)`);
      }
    }
    assert.ok(count > 0, `no shared-reference paths found under ${label}`);
    assert.deepStrictEqual(problems, []);
  });
}

test('knowledge pack: no file paths, only Reference Guides pointers', () => {
  const text = fs.readFileSync(path.join(ROOT, 'providers/knowledge-pack/shippo-knowledge-pack.md'), 'utf8');
  const paths = [...text.matchAll(REF)].map((m) => m[0]);
  assert.deepStrictEqual(paths, []);
  assert.match(text, /section in the Reference Guides below/);
});

test('ClawHub digest: reference paths are bundle-relative and resolve inside the bundle', () => {
  const dir = path.join(ROOT, 'providers/clawhub/skills/shippo');
  const text = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
  const problems = [];
  let count = 0;
  for (const m of text.matchAll(REF)) {
    count += 1;
    const ref = m[0];
    const want = `references/${path.basename(ref)}`;
    if (ref !== want) {
      problems.push(`${ref} (write ${want})`);
      continue;
    }
    if (!fs.existsSync(path.join(dir, ref))) problems.push(`${ref} (not in the ClawHub bundle)`);
  }
  assert.ok(count > 0, 'no reference paths found in the digest');
  assert.deepStrictEqual(problems, []);
});
