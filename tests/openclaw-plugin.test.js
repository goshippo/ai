'use strict';

// The OpenClaw plugin (providers/openclaw/plugin) is what ClawHub publishes as
// @shippo/shippo. ClawHub lists its MCP server and category from
// openclaw.plugin.json, lists its skills from .claude-plugin/plugin.json, and
// shows its README. OpenClaw itself loads the folder as a Claude bundle and
// reads the MCP server from .mcp.json. These tests keep all of those correct
// and in step with the Claude plugin, which stays the source for the shared
// README text.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { render, extract } = require('../scripts/build-openclaw-readme.js');
const { citedReferences, referenceClosure, toSelfContained, withBanner } = require('../scripts/sync.js');

const ROOT = path.resolve(__dirname, '..');
const PLUGIN = path.join(ROOT, 'providers', 'openclaw', 'plugin');
const CLAUDE_PLUGIN = path.join(ROOT, 'providers', 'claude', 'plugin');
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const read = p => fs.readFileSync(p, 'utf8');

// GET https://clawhub.ai/api/v1/plugins/categories, 2026-12-13.
const CLAWHUB_CATEGORIES = new Set([
  'channels', 'models', 'agent-runtimes', 'memory', 'context', 'voice', 'web', 'themes',
  'computer-use', 'media', 'security', 'integrations', 'developer-tools', 'infrastructure',
  'documents-files', 'inbox-collaboration', 'productivity', 'scheduling', 'finance-payments',
  'sales-marketing', 'data-analytics', 'agent-orchestration', 'research', 'other',
]);

const manifest = readJson(path.join(PLUGIN, 'openclaw.plugin.json'));
const bundleManifest = readJson(path.join(PLUGIN, '.claude-plugin', 'plugin.json'));
const bundleMcp = readJson(path.join(PLUGIN, '.mcp.json'));
const pluginPackage = readJson(path.join(PLUGIN, 'package.json'));
const claudeMcp = readJson(path.join(CLAUDE_PLUGIN, '.mcp.json'));
const version = readJson(path.join(ROOT, 'package.json')).version;

test('openclaw.plugin.json declares the plugin and one category ClawHub accepts', () => {
  assert.equal(manifest.id, 'shippo');
  assert.equal(manifest.name, 'Shippo');
  assert.equal(manifest.version, version);
  assert.equal(bundleManifest.version, version);
  assert.equal(bundleManifest.name, 'shippo');
  // ClawHub's validator wants package.json, with a version that matches the manifest.
  assert.equal(pluginPackage.name, '@shippo/shippo');
  assert.equal(pluginPackage.version, version);
  assert.ok(manifest.description && !/claude/i.test(manifest.description), 'description must be set and not Claude-specific');
  assert.ok(!/claude/i.test(bundleManifest.description), 'bundle manifest description must not be Claude-specific');
  assert.equal(manifest.categories.length, 1);
  assert.ok(CLAWHUB_CATEGORIES.has(manifest.categories[0]), `unknown ClawHub category ${manifest.categories[0]}`);
  // ClawHub defines `integrations` as general-purpose connectors where the user picks the service,
  // and says a plugin for one fixed service does not belong there. No other category covers
  // shipping, which is what `other` is for. Change this on purpose, not by accident.
  assert.deepEqual(manifest.categories, ['other']);
  assert.equal(manifest.configSchema.type, 'object');
});

test('the skills are declared where ClawHub and OpenClaw look for them', () => {
  // ClawHub builds the plugin page's skill list from the `skills` folders named in the bundle
  // manifest (.claude-plugin/plugin.json). With none named, the page lists no skills. The Claude
  // plugin manifest schema this file declares wants each path to start with "./". OpenClaw also
  // loads skills/ by default; it then shows the folder under both spellings and loads each skill
  // once (checked on OpenClaw 2026.12.11).
  assert.deepEqual(bundleManifest.skills, ['./skills']);
  // OpenClaw's docs say a native manifest wins over a bundle manifest; OpenClaw 2026.12.11 does
  // the opposite. A native load reads skills only from this field, so it is declared here too,
  // written the way OpenClaw's own plugins write it.
  assert.deepEqual(manifest.skills, ['./skills']);
  for (const declared of [...bundleManifest.skills, ...manifest.skills]) {
    assert.ok(fs.statSync(path.join(PLUGIN, declared)).isDirectory(), `${declared} is not a folder in the plugin`);
  }
  // ClawHub lists each skills/<name>/SKILL.md under a declared folder: the same skills the repo
  // has. (skills/shippo holds the shared references and has no SKILL.md.)
  const withSkillMd = dir => fs.readdirSync(dir, { withFileTypes: true })
    .filter(e => e.isDirectory() && fs.existsSync(path.join(dir, e.name, 'SKILL.md'))).map(e => e.name).sort();
  const listed = withSkillMd(path.join(PLUGIN, 'skills'));
  assert.deepEqual(listed, withSkillMd(path.join(ROOT, 'skills')));
  assert.ok(listed.length > 0);
});

test('package.json has no OpenClaw code-plugin metadata', () => {
  // An `openclaw` block in package.json marks a native code plugin. ClawHub's validator then asks
  // for a runtime entrypoint and a plugin API range (two warnings with clawhub 0.28.0), and
  // `openclaw.extensions` would stop OpenClaw from loading the folder as a bundle. This package is
  // skills plus an MCP server, with no code.
  assert.equal(pluginPackage.openclaw, undefined);
});

test('the MCP server ClawHub lists is the hosted Shippo server, with OAuth', () => {
  const servers = Object.entries(manifest.mcpServers);
  assert.equal(servers.length, 1);
  const [name, server] = servers[0];
  const claudeUrl = Object.values(claudeMcp.mcpServers)[0].url;
  assert.equal(server.url, claudeUrl, 'must match the Claude plugin .mcp.json');
  assert.equal(server.auth, 'oauth');
  assert.equal(server.transport, 'streamable-http');
  assert.ok(server.description);
  // ClawHub shows this note next to the server. A plugin's server signs in from the plugin page's
  // Accounts section or with `openclaw mcp login <server>` (OpenClaw docs/cli/mcp/control-ui.md).
  assert.match(server.description, /Accounts section/);
  assert.ok(server.description.includes(`openclaw mcp login ${name}`), `the note must name the declared server, ${name}`);
  assert.deepEqual(Object.keys(bundleMcp.mcpServers), [name], '.mcp.json must use the same server ID');
  assert.equal(bundleMcp.mcpServers[name].url, claudeUrl);
  // OpenClaw loads this folder as a Claude bundle and reads the MCP server from .mcp.json, not
  // from openclaw.plugin.json. Without auth "oauth" there it offers no sign-in: on OpenClaw
  // 2026.12.11, `openclaw mcp login shippo-mcp` answers "no shared OAuth sign-in".
  assert.equal(bundleMcp.mcpServers[name].auth, 'oauth', '.mcp.json must set auth "oauth" for OpenClaw sign-in');
});

test('the committed README is the rendered template', () => {
  const rendered = render(read(path.join(PLUGIN, 'README.md.template')), read(path.join(CLAUDE_PLUGIN, 'README.md')));
  assert.equal(read(path.join(PLUGIN, 'README.md')), rendered, 'run npm run sync');
  assert.ok(!rendered.includes('{{claude-readme:'), 'a placeholder was left in the README');
  assert.ok(!rendered.includes('<!--'), 'the template banner was left in the README');
});

test('the README gives OpenClaw steps and no Claude Code steps', () => {
  const readme = read(path.join(PLUGIN, 'README.md'));
  assert.match(readme, /openclaw plugins install clawhub:@shippo\/shippo/);
  // Sign-in steps for a plugin's server, from OpenClaw v2026.12.11: docs/cli/mcp/control-ui.md (the
  // plugin page's Accounts section; Settings > MCP lists only servers under mcp.servers) and
  // docs/tools/mcp.md (`openclaw mcp login <server>` covers plugin-declared servers while the
  // Gateway runs).
  const [server] = Object.keys(manifest.mcpServers);
  assert.match(readme, /\*\*Sign in\*\* under \*\*Accounts\*\*/);
  assert.match(readme, /\*\*Sign out\*\* under \*\*Accounts\*\*/);
  assert.ok(readme.includes(`openclaw mcp login ${server}`), `the login command must name the declared server, ${server}`);
  assert.match(readme, /while the Gateway is running/);
  assert.doesNotMatch(readme, /\*\*Settings\*\* → \*\*MCP\*\*/);
  assert.doesNotMatch(readme, /covers only servers in `mcp\.servers`/);
  for (const claudeOnly of [/claude plugin install/i, /\/plugin install/, /Claude Code/, /run `\/mcp`/, /claude-plugins-official/]) {
    assert.doesNotMatch(readme, claudeOnly);
  }
});

test('render copies the named parts of the Claude README and leaves other lines alone', () => {
  const claude = [
    '# Shippo', '', 'Intro.', '', '## Skills', '', '| a | b |', '|---|---|', '| x | y |', '', '## Setup',
    '', '### 3. Account and charges', '', 'Pay here.', 'Second line.', '', 'Next paragraph.',
    '', '## Links', '', '- [One](https://one)', '- [Two](https://two)', '', 'After.',
  ].join('\n');
  const template = [
    '<!-- banner -->', '# For OpenClaw', '{{claude-readme:table:Skills}}', 'own text',
    '{{claude-readme:paragraph:3. Account and charges}}', '{{claude-readme:list:Links}}',
  ].join('\n');
  const expected = [
    '# For OpenClaw', '| a | b |\n|---|---|\n| x | y |', 'own text',
    'Pay here.\nSecond line.', '- [One](https://one)\n- [Two](https://two)',
  ].join('\n');
  assert.equal(render(template, claude), expected);
  // Spaces at the end of a placeholder line and Windows line endings change nothing.
  assert.equal(render(template.replace('{{claude-readme:list:Links}}', '{{claude-readme:list:Links}}  '), claude), expected);
  assert.equal(render(template.replace(/\n/g, '\r\n'), claude.replace(/\n/g, '\r\n')), expected);
});

test('render fails on a template line that is not exactly a placeholder', () => {
  const claude = '## Skills\n\n| a |\n\n- one\n';
  for (const line of [
    '{{claude-readme:tabel:Skills}}', // typo in the kind
    '{{claude-readme:lists:Skills}}',
    '  {{claude-readme:table:Skills}}', // indented
    'See {{claude-readme:table:Skills}}', // other text on the line
    '{{claude-readme:table:Skills}} and more',
    '{{claude-readme:table}}', // no heading
  ]) {
    assert.throws(() => render(`# Title\n${line}\n`, claude), /is not a placeholder/, line);
  }
});

test('render copies a whole list and a real paragraph, and never reads code as markdown', () => {
  // Wrapped and nested lines belong to the list.
  assert.equal(
    extract('## A\n\n- one\n  wrapped\n  - nested\n- two\n\nAfter.\n', 'list', 'A'),
    '- one\n  wrapped\n  - nested\n- two',
  );
  assert.equal(extract('## A\n\n* one\n* two\n', 'list', 'A'), '* one\n* two');
  // Blank lines between items would drop the later items, so that is an error.
  assert.throws(() => extract('## A\n\n- one\n\n- two\n', 'list', 'A'), /blank lines between its items/);
  // A paragraph is not a sub-heading, a comment, a quote or a numbered list.
  assert.equal(extract('## A\n\n### Sub\n\n<!-- note -->\n> quote\n\n1. step\n\nText.\nMore.\n', 'paragraph', 'A'), 'Text.\nMore.');
  // A "#" or "|" line inside a code block is code.
  const fenced = '## A\n\n```bash\n# not a heading\n| not a table |\n```\n\n| t |\n\n## B\n\nB text.\n';
  assert.equal(extract(fenced, 'table', 'A'), '| t |');
  assert.throws(() => extract(fenced, 'paragraph', 'A'), /has no paragraph/);
  assert.throws(() => extract('```\n## A\n```\n', 'table', 'A'), /no heading "A"/);
});

test('render fails when the Claude README loses a section it needs', () => {
  assert.throws(() => render('{{claude-readme:table:Skills}}', '# Shippo\n\nNo skills here.\n'), /no heading "Skills"/);
  assert.throws(() => render('{{claude-readme:list:Skills}}', '## Skills\n\n| a |\n'), /has no list/);
});

test('ClawHub does not publish the README template or validator reports', () => {
  const ignored = read(path.join(PLUGIN, '.clawhubignore')).split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  assert.ok(ignored.includes('README.md.template'));
  assert.ok(ignored.includes('reports/'));
});

test('the icon is a square PNG large enough for the catalog', () => {
  const png = fs.readFileSync(path.join(PLUGIN, 'assets', 'icon.png'));
  assert.ok(png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'not a PNG');
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  assert.equal(width, height);
  assert.ok(width >= 256, `icon is ${width} px`);
});

test('the plugin ships every canonical skill, and only skills', () => {
  // skills/shippo holds the shared guides and has no SKILL.md. OpenClaw publishes skills only, so
  // that folder is not shipped here; each skill carries the guides it cites instead.
  const canonical = fs.readdirSync(path.join(ROOT, 'skills'), { withFileTypes: true })
    .filter(e => e.isDirectory() && fs.existsSync(path.join(ROOT, 'skills', e.name, 'SKILL.md'))).map(e => e.name).sort();
  const shipped = fs.readdirSync(path.join(PLUGIN, 'skills'), { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort();
  assert.deepEqual(shipped, canonical);
  assert.ok(shipped.length > 0);
});

// OpenClaw publishes each plugin skill on its own (a link to that skill's folder) and tells the agent
// to resolve a skill's relative paths inside that folder. A path that climbs out with ../ lands in
// the folder of links, where the shared guides are not, so every skill must hold what it cites.
const SKILLS = path.join(PLUGIN, 'skills');
const GUIDES = path.join(ROOT, 'skills', 'shippo', 'references');
const filesUnder = dir => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap(e => (e.isDirectory() ? filesUnder(path.join(dir, e.name)) : [path.join(dir, e.name)]));

test('no path in a shipped skill climbs out of the skill, except to a sibling skill', () => {
  const skillNames = new Set(fs.readdirSync(SKILLS));
  const problems = [];
  for (const file of filesUnder(SKILLS)) {
    for (const m of read(file).matchAll(/\.\.\/([\w.-]+)/g)) {
      // A link to another skill resolves, because every skill is published beside this one.
      if (!skillNames.has(m[1])) problems.push(`${path.relative(PLUGIN, file)}: ../${m[1]}`);
    }
  }
  assert.deepEqual(problems, []);
});

test('each skill carries exactly the guides it cites, unchanged', () => {
  const guideNames = fs.readdirSync(GUIDES).filter(n => n.endsWith('.md'));
  let cited = 0;
  for (const skill of fs.readdirSync(SKILLS)) {
    const dir = path.join(SKILLS, skill);
    const refs = path.join(dir, 'references');
    const carried = fs.existsSync(refs) ? fs.readdirSync(refs).sort() : [];
    // What the canonical skill cites, and what those guides name in turn.
    const canonicalText = filesUnder(path.join(ROOT, 'skills', skill)).map(read).join('\n');
    const wanted = [...referenceClosure(citedReferences(canonicalText), n => read(path.join(GUIDES, n)), guideNames)].sort();
    assert.deepEqual(carried, wanted, `skills/${skill}/references`);
    cited += wanted.length;
    // A guide copy is the canonical guide under the generated-file banner, and nothing else.
    for (const name of carried) {
      const expected = withBanner(read(path.join(GUIDES, name)), `skills/shippo/references/${name}`);
      assert.equal(read(path.join(refs, name)), expected, `skills/${skill}/references/${name} differs from the canonical guide`);
    }
    // The skill's own files differ from canonical only in where the citations point.
    for (const file of ['SKILL.md', 'README.md']) {
      const shipped = path.join(dir, file);
      if (!fs.existsSync(shipped)) continue;
      const expected = withBanner(toSelfContained(read(path.join(ROOT, 'skills', skill, file))), `skills/${skill}/${file}`);
      assert.equal(read(shipped), expected, `skills/${skill}/${file}`);
    }
  }
  assert.ok(cited > 0, 'no skill cites a guide: the check is not looking at anything');
});

test('the sync finds cited guides, follows the guides they name, and repoints the citations', () => {
  const skill = 'See `../shippo/references/a.md` and ../shippo/references/b.md.\nNot these: ../../shippo/references/x.md, x../shippo/references/y.md.';
  assert.deepEqual([...citedReferences(skill)].sort(), ['a.md', 'b.md']);
  // a names c, c names a again (a circle), b names nothing, d is never reached.
  const guides = { 'a.md': 'see c.md', 'b.md': 'plain', 'c.md': 'back to a.md and `references/b.md`', 'd.md': 'unused' };
  assert.deepEqual([...referenceClosure(['a.md'], n => guides[n], Object.keys(guides))].sort(), ['a.md', 'b.md', 'c.md']);
  assert.deepEqual([...referenceClosure([], n => guides[n], Object.keys(guides))], []);
  assert.throws(() => referenceClosure(['missing.md'], n => guides[n], Object.keys(guides)), /cited reference does not exist/);
  assert.equal(
    toSelfContained(skill),
    'See `references/a.md` and references/b.md.\nNot these: ../../shippo/references/x.md, x../shippo/references/y.md.',
  );
  assert.equal(toSelfContained('[`../shippo/references/`](../shippo/references/)'), '[`references/`](references/)');
});
