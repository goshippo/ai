'use strict';

// Every shared-reference path a skill names must resolve, relative to that
// skill's own folder, to a file that ships in the same layout. Agents load a
// skill from its folder and open references relative to it, so a bare
// `shippo/references/x.md` (relative to nothing) or a path to a file that is
// not bundled leaves the agent without the reference.
//
// Checked layouts: the canonical skills/ tree and every plugin bundle under
// providers/*/plugin/skills/. The ClawHub digest bundles a curated subset of
// the references and is out of scope here.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const REF = /(?:\.\.\/)?shippo\/references\/[A-Za-z0-9_.-]+\.md/g;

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
  const label = path.relative(ROOT, skillsDir);
  test(`${label}: every shared-reference path resolves from the skill's folder`, () => {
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
        if (!ref.startsWith('../')) {
          problems.push(`${where} (bare path; write ../shippo/references/...)`);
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
