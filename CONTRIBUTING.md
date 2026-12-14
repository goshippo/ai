# Contributing to `goshippo/ai`

This repo is the canonical source for Shippo's AI distribution surfaces. Edits flow from `skills/` (canonical) into `providers/<channel>/...` (derived) via scripts.

## Setup

No installation required. Node 18+ is the only prerequisite (`node --version` to check). The repo has no third-party dependencies, `package.json` only declares scripts, no `node_modules/`.

The single command you need to know:

```bash
npm test
```

This runs the sync scripts and verifies no drift between `skills/` (canonical) and `providers/` (derived). Run it before every push. CI runs the same command.

If you prefer running the scripts directly: `npm run sync` (sync only, no drift check) or `node scripts/sync.js` / `node scripts/build-clawhub-bundle.js`.

## Commit guardrails

This is a public repository. Enable the local commit guardrails once per clone:

```bash
bash scripts/setup-hooks.sh
```

This points `core.hooksPath` at `.githooks/`, adding a **pre-commit** hook that blocks secrets (API keys, tokens, private keys) in staged files, and a **commit-msg** hook that blocks AI-authorship trailers in the commit message. CI scans every PR for Shippo token shapes (`shippo_live_` / `shippo_test_`) only; the broader secret patterns (AWS, GitHub, Anthropic/OpenAI keys, private keys, Slack tokens) are checked only by the local pre-commit hook. If a hook flags something legitimate, override with `git commit --no-verify`.

## Editing a skill

1. Edit `skills/<skill-name>/SKILL.md` (or `skills/shippo/references/<name>.md`).
2. Run `npm test`: propagates changes into `providers/` and verifies the result is clean.
3. **Verify the change landed in the right places.** Quick `git diff --stat` after `npm test` should show your canonical edit PLUS the corresponding 1:1 mirrors under `providers/claude/plugin/skills/<name>/SKILL.md` (Claude Code), `providers/codex/plugin/skills/<name>/SKILL.md` (OpenAI Codex), and `providers/antigravity/plugin/skills/<name>/SKILL.md` (Google Antigravity) AND a regenerated `providers/clawhub/skills/shippo/SKILL.md` (ClawHub digest, if your edit was inside one of the workflow sections it inlines). Spot-check the regenerated digest with `grep "<your new text>" providers/clawhub/skills/shippo/SKILL.md` to confirm.
4. **Bump the plugin version if applicable.** If your edit affects Claude Code distribution (any change to `skills/<name>/SKILL.md`, `skills/shippo/references/`, `.mcp.json`, or the plugin manifest), bump `package.json:version`: `npm test` propagates it into `.claude-plugin/marketplace.json` and the Claude, Codex and Antigravity plugin manifests via `scripts/inject-version.js`. See [Version discipline](#version-discipline) below for the full rule. Skip this step for ClawHub-only changes (the ClawHub bundle has an independent version in its template frontmatter).
5. (Optional) Preview your change locally:
   - Claude Code: `claude --plugin-dir ./providers/claude/plugin` then invoke `/shippo:<skill-name>`
   - ClawHub digest: read `providers/clawhub/skills/shippo/SKILL.md` directly to see the regenerated output
6. Commit canonical edits AND synced output in the same commit so the repo stays internally consistent.

If `npm test` reports drift after a re-run, something's off, check `git status` for the unexpected diff.

### How the ClawHub bundle's SKILL.md is generated

The ClawHub bundle (`providers/clawhub/skills/shippo/SKILL.md`) is auto-generated from a hand-curated template + canonical skill bodies. Specifically:

- `providers/clawhub/skills/shippo/SKILL.md.template` is the **editable** source. It contains hand-curated framing sections (Setup, Error Handling, Security & Data Transparency) and `{{skill:<name>}}` placeholders for the 9 workflow/mode skills.
- `scripts/compose-clawhub-digest.js` (run by `npm run sync` and `npm test`) reads the template and substitutes each `{{skill:<name>}}` placeholder with the body of the corresponding canonical `skills/<name>/SKILL.md` (frontmatter stripped, leading H1 stripped, header levels demoted by one).
- The generated SKILL.md gets an AUTO-GENERATED banner; do NOT edit it directly.

**To change ClawHub-published content:**

| Change you want to make | Where to edit |
|---|---|
| A workflow body (steps, tables, examples for any of the 9 skills) | Canonical `skills/<name>/SKILL.md`. The change automatically lands in the digest on next `npm test`. |
| The Setup section, Error Handling, Security, or section ordering | The template at `providers/clawhub/skills/shippo/SKILL.md.template` |
| A reference doc (any file in `skills/shippo/references/`) | Canonical `skills/shippo/references/<name>.md`. `scripts/build-clawhub-bundle.js` (run by `npm run sync`) copies every reference into the bundle, and the compose step rewrites `shippo/references/` and `../shippo/references/` paths to the bundle's `references/`. |

### Cross-reference phrasing rule

When canonical SKILL.md files reference other skills, use sentence-case section names (no "skill" suffix). This makes the same prose read correctly in BOTH the per-skill context AND the consolidated digest context.

✅ Do: `(see Address Validation)`, `(see Rate Shopping above)`
❌ Don't: `(see address-validation skill)`, `(see [rate-shopping](../rate-shopping/SKILL.md) skill)`

The consolidated digest uses `## Address Validation` etc. as section headers, so a reference like "see Address Validation" reads as either "see the Address Validation skill" (per-skill context) or "see the Address Validation section above/below" (digest context): same words, both work.

### Auth and transport in canonical content

Canonical content in `skills/` targets the production hosted MCP: `https://mcp.shippo.com`, per-user OAuth, reached through the 4-tool meta-API (`shippo_list_tools` / `shippo_describe_tool` / `shippo_read_execute_tool` / `shippo_write_execute_tool`). The Claude Code, Codex, and Antigravity plugins all use this. So canonical prose should describe the hosted OAuth path: no API key, no `SHIPPO_API_KEY` env-var, no self-host or npm-package instructions.

Operation names in skills are the live server's names (PascalCase, e.g. `CreateShipment`, `ValidateAddress`; the Webhooks ops are camelCase). `scripts/check-tool-references.js` validates them against `tools/mcp-catalog.json`, which mirrors the live `shippo_list_tools` catalog. Regenerate the catalog from the live server, not from the OpenAPI spec, if operations change.

All channels, including the ClawHub digest, target the hosted OAuth MCP. Keep the auth/setup language consistent across canonical skills and the ClawHub `SKILL.md.template`: hosted OAuth at `https://mcp.shippo.com`, no API key, no env-var, no self-host. Do not re-introduce key-auth or self-host language.

## Version discipline

### Claude Code plugin version

**Single source of truth:** `package.json:version`. Edit it once; `npm test` propagates the value into `.claude-plugin/marketplace.json`, `providers/claude/plugin/.claude-plugin/plugin.json`, the Codex plugin's `plugin.json` and `.codex-plugin/plugin.json`, and `providers/antigravity/plugin/plugin.json` via `scripts/inject-version.js`. Don't edit the manifest version fields directly, they'll get overwritten on next sync.

Bump `package.json:version` when the change affects Claude Code distribution, i.e., anything that changes the published `shippo-plugin.zip`:

- A skill in `skills/<name>/SKILL.md`
- A reference in `skills/shippo/references/`
- The `.mcp.json` config
- The plugin manifest itself
- The plugin's own `README.md` / `LICENSE` under `providers/claude/plugin/`
- `scripts/build-app-plugin.js` (the build that produces the zip)

This is CI-enforced: `scripts/check-app-plugin-version-drift.sh` (the "Reject app-plugin content change without a version bump" step in `validate.yml`) fails a PR that changes any of the above without a version bump. Without it, `release.yml` (version-gated) would not re-cut the release and the published zip would silently strand behind `main`.

Don't bump the plugin version for ClawHub-only changes (edits to the digest's framing template, the bundle scripts, etc.). The ClawHub publish version is independent.

### ClawHub bundle version (decoupled)

The ClawHub bundle's version lives in `providers/clawhub/skills/shippo/SKILL.md.template`'s frontmatter (`version: x.y.z`) and intentionally is NOT linked to `package.json:version`. ClawHub publish cadence may differ from the Claude Code plugin's release cadence.

Bump it manually when the ClawHub-published content changes (whether the change came from canonical workflow content or the digest's framing).

### MCP Registry server.json version (decoupled)

The root `server.json` `version` is the **registry listing's** version on the official MCP Registry (registry.modelcontextprotocol.io), independent of `package.json:version` (same decoupling as the ClawHub bundle). Bump it only when the listing content itself changes (server name, description, icon, websiteUrl, remotes, or the `packages` entry for the local bridge), then re-publish with `mcp-publisher publish`. The registry rejects a re-publish under a version it already has, so every listing change needs a bump. Skill and plugin releases do not require a registry republish, and bumping `package.json:version` must not touch `server.json`.

The `packages` entry must name the bridge version that is on npm. `scripts/check-server-json.js` (part of `npm test`) fails when that version differs from `tools/modelcontextprotocol/package.json:version`, or when the listed remotes and the URL in the Claude plugin's `.mcp.json` are not the same set. The Validate workflow also checks `server.json` against the registry's published JSON-Schema. So a bridge release also means: set the `packages` version in `server.json`, bump the listing `version`, and re-publish once the npm release is live.

### OpenAI plugin directory package version (decoupled)

The `version` in `providers/openai/plugin/.codex-plugin/plugin.json` is the package version of Shippo's listing in OpenAI's plugin directory, independent of `package.json:version` (same decoupling as the ClawHub bundle). Bump it before every upload: each upload needs a version OpenAI has not seen for this plugin. See [Updating the OpenAI plugin directory listing](#updating-the-openai-plugin-directory-listing).

## Adding a new skill

1. Create `skills/<new-skill-name>/SKILL.md` with valid frontmatter (`name`, `description` at minimum).
2. Run `npm test` to propagate it to the Claude Code, Codex and Antigravity mirrors.
3. Decide whether the ClawHub bundle should reflect the new skill's content; if yes, edit `providers/clawhub/skills/shippo/SKILL.md.template` to add a `{{skill:<new-skill-name>}}` placeholder where the new skill's section should appear in the digest. `npm test` will substitute the canonical body during compose, and the knowledge pack (built from the digest) picks it up too.
4. Add should-trigger and should-NOT-trigger cases to `tests/skill-triggering.json` and register the skill in `SKILL_NAMES` in `scripts/eval-skill-triggering.js`. Without both, the eval cannot see the skill and reports a false pass.
5. Bump `package.json:version` (the single source of truth, `npm test` propagates it into the manifests; don't edit the manifest versions directly). This bump is also what triggers the app-plugin GitHub Release on merge.
6. Update `CHANGELOG.md` under "Unreleased".
7. Open a PR.

## Adding a new provider channel

1. Create `providers/<channel-name>/...` with the channel's required structure.
2. Add the channel's target path to `scripts/sync.js`'s `TARGETS` array.
3. Run `node scripts/sync.js` to populate.
4. Document the install path in `README.md`.

## Skill-triggering eval

`scripts/eval-skill-triggering.js` invokes `claude -p` against curated should-trigger and should-NOT-trigger prompts (in `tests/skill-triggering.json`) to detect when a skill description change causes the wrong skill to fire. Mirrors Anthropic's `skill-creator` plugin.

Run locally:

```bash
node scripts/eval-skill-triggering.js --dry-run    # prints the plan, no API calls
node scripts/eval-skill-triggering.js --limit 4    # smoke test on 4 prompts
node scripts/eval-skill-triggering.js              # full run (costs tokens)
```

Or trigger the GitHub Action manually: Actions → "Skill triggering eval" → Run workflow. Requires `ANTHROPIC_API_KEY` secret. The eval also runs on every pull request and is a required check (`eval`) on main; it does the model run only when skill-relevant files change, and skips with success for fork and Dependabot PRs.

Pass thresholds: ≥80% overall pass rate AND ≤20% false-positive rate.

## Division of labor: skills vs MCP tool descriptions

Workflow content lives **here** (skills). Per-tool semantics are maintained by Shippo and surfaced through the [MCP server docs](https://docs.goshippo.com/guides/mcp-server). The two surfaces are intentionally disjoint, raw MCP users (Cursor, Claude Desktop with no plugin) get terse but accurate per-tool truth; skill-installed users (ClawHub + Claude Code plugin) get the workflow narrative on skill activation.

Precedent: Stripe ships the same split. Tool descriptions on `mcp.stripe.com` are single verb phrases ("Create payment link"); workflow narrative lives in [`stripe/ai`](https://github.com/stripe/ai) skills.

### What lives in MCP tool descriptions

Per-tool semantics are maintained by Shippo and carry **per-tool semantics only**:

- Tool name and what it does (one verb phrase)
- Required and optional parameters
- Return shape
- Single-call constraints (idempotency, rate limits, mutually exclusive params)
- Response format quirks (pagination cursor shape, etc.)

Terse. One tool, one description.

### What lives in skills (here)

Cross-tool **workflow narrative** that spans more than one MCP call:

- UX gates ("ask the user before purchasing a live-mode label")
- Routing decisions (checkout flow vs single label vs batch)
- CSV ingestion and column mapping
- Sort/filter logic (e.g., MPS rate filtering)
- Reporting conventions, output formatting
- Validation sequencing ("validate addresses before creating a shipment")
- Response-handling rules ("S3 label URLs must not be truncated")

Rich. Multiple tools, one workflow.

### What does NOT live in MCP overlays anymore

Workflow guidance previously embedded in `<context>` / `<prerequisites>` blocks, "validate before create", S3-URL truncation warnings, MPS rate filtering, etc., has been moved out. Don't re-add it.

### The maintenance rule

When adding a cross-tool prerequisite to a skill, do **NOT** also add it to an MCP overlay description. Keep them disjoint. If you find yourself writing a multi-step procedure in an overlay, that procedure belongs in a skill, open a PR here instead.

## Releasing to ClawHub

```bash
npx clawhub@latest skill publish providers/clawhub/skills/shippo
```

The slug is `shippo` (set via `--slug shippo` in the publish workflow; the SKILL.md frontmatter `name` is also `shippo`). New versions are published as updates under the same slug.

## Releasing the app-plugin ZIP (Claude apps)

The Claude apps (claude.ai / Desktop / Cowork) load the plugin as a single ZIP, the same `.claude-plugin/plugin.json` + `skills/` format as the Claude Code plugin. `scripts/build-app-plugin.js` packages `providers/claude/plugin/` (manifest, `.mcp.json`, and all skills) into one `dist/app-plugin/shippo-plugin.zip`. An org admin uploads that single ZIP via Organization settings → Plugins and all skills deploy at once, so there is no per-skill upload.

```bash
npm run build:app-plugin    # build dist/app-plugin/shippo-plugin.zip
npm run check:app-plugin    # validate the plugin source only
```

`dist/` is gitignored, the ZIP is build output, never committed. The `check:app-plugin` validation also runs in the `Validate` workflow, so a malformed plugin source fails CI.

**Releases are automatic and tied to the version bump.** The `release.yml` workflow runs on every push to `main` that touches `skills/**`, `package.json`, `providers/claude/plugin/**`, `providers/knowledge-pack/**`, either build script (`scripts/build-app-plugin.js`, `scripts/build-knowledge-pack.js`), or the workflow itself. It reads `package.json:version`, and if no release exists for that version yet, it builds `shippo-plugin.zip` and `shippo-knowledge-pack.md` and publishes them as a GitHub Release `v<version>`, carrying `shippo.dxt` forward from the previous latest release. Because Version discipline already requires bumping `package.json:version` for any skill change, that bump is the release signal:

- Change a skill, bump `package.json:version`, merge to `main` → a new release `v<version>` is cut automatically with the updated plugin ZIP.
- A skill change merged WITHOUT a version bump produces no new release (the version's release already exists), this enforces the discipline. Bump and re-push to release.
- Manual dispatch with `force: true` re-publishes the current version's assets.

No manual tagging or asset upload is needed.

## Anthropic's plugin directory and marketplaces

Anthropic lists plugins in three places. They are not the same thing, and two of them are being wound down for third-party plugins:

- **Anthropic's directory** (the catalog at claude.ai/plugins; our public listing is [claude.com/marketplace/plugins/shippo](https://claude.com/marketplace/plugins/shippo)) is where third-party plugins are now submitted and served from. Listings are submitted and maintained in the developer portal at [claude.ai/directory/manage](https://claude.ai/directory/manage); see [Publish to the directory](https://claude.com/docs/directory/publish). The earlier submission forms are no longer supported. After the first submission, the directory checks the tracked branch about every 6 hours (within minutes once the Claude GitHub App is connected on the plugin's page), scans each new commit, and serves it once it is published. A plugin added from the directory on claude.ai loads in Claude Code as `shippo@synced`.
- **Official marketplace** (`anthropics/claude-plugins-official`, marketplace name `claude-plugins-official`). Its `shippo` entry points at `providers/claude/plugin` in this repo and pins a commit SHA, so its users get a change only after Anthropic moves the pin. It takes no submissions, and its README (December 2026) says the catalog "is being phased out for third-party plugins". The READMEs lead with this install command because Anthropic's Shippo listing shows it; if the entry is dropped, change the READMEs to the command the listing shows then.
- **Community marketplace** (`anthropics/claude-plugins-community`, marketplace name `claude-community`) still lists the plugin, but its README (December 2026) says the repository is deprecated and "will be archived and then deleted". Do not point users at it.

The listing's icon and links come from the plugin folder:

- **Icon:** `providers/claude/plugin/.claude-plugin/icon.png`, a square PNG, 512 to 2048 px on each side and under 2 MB. The directory finds it by its location. Per the validator, the file may become the listing icon only once: the first time the plugin is saved or submitted in the developer portal; adding or changing it later does not change the icon.
- **Privacy policy:** `privacyPolicyUrl` in `providers/claude/plugin/.claude-plugin/plugin.json`. Without it the directory's validation adds a "No privacy policy URL" note. Keep it equal to the README's "Privacy policy" link; `tests/claude-plugin-listing.test.js` fails when they differ.
- **Other links:** the terms of service, support and documentation links under "Privacy, terms and support" in `providers/claude/plugin/README.md`. The portal's Listing step is read-only: it shows each link marked "from README", and changing one means editing the README and validating again.
- **Validation notes:** a clean report has one note, "Images and fonts passed without a code check", for `icon.png`. It means the image was not read as code (its text is still screened). It cannot be removed while the plugin has an icon, and without one the validator reports a warning instead (`ICON_MISSING`).
- **History:** on 2026-12-11 the portal's validation reported `privacyPolicyUrl` and the other listing fields in `plugin.json` as unrecognized-field warnings, so they were removed. By 2026-12-13 the portal's validation asked for `privacyPolicyUrl`, and `claude plugin validate --strict --profile directory` (Claude Code 2.1.346) accepts it with no warning or note.

Before submitting: run `claude plugin validate --strict ./providers/claude/plugin` (CI runs the same command in the validate workflow, and fails on any plugin directory warning), make sure the change is merged to `main` (leave the portal's branch field empty so the directory tracks the default branch), and bump `package.json:version` for the release (users only get updates when the version bumps).

## Submitting to the Antigravity Marketplace

Google lists partner plugins in the `antigravity-plugins-partners` catalog (users install with `agy plugin install <name>@antigravity-plugins-partners`). Our plugin is `providers/antigravity/plugin/`; see [Build plugins](https://antigravity.google/docs/build-plugins) for the rules it follows.

Before submitting: run `agy plugin validate --strict ./providers/antigravity/plugin` with a current Antigravity CLI and resolve every finding (CI does not install the CLI; there, `scripts/check-antigravity-plugin.js` and Google's published JSON-Schema stand in for it). Confirm a fresh Shippo sign-in works from the Antigravity App or CLI; Antigravity registers its own OAuth client through Dynamic Client Registration with the redirect URIs `https://antigravity.google/oauth-callback` (local surfaces) and `https://antigravity.google.com/oauth/callback` (Remote Agents). Make sure the plugin is pushed public at the commit you intend to submit, and bump `package.json:version` for any change to the plugin so installed clients detect the update. Then submit through the [Antigravity Marketplace partner intake form](https://forms.gle/2EX5RFYPoJe1UgxR9).

## Updating the OpenAI plugin directory listing

OpenAI's plugin directory publishes one Shippo listing to both ChatGPT and Codex. The listing's metadata and bundled skills change only when a new package ZIP is uploaded; changes to the hosted MCP server's tools are picked up by OpenAI's scans and need no upload. See OpenAI's [Upload and submit your plugin](https://developers.openai.com/plugins/deploy/submission) and [Build plugins](https://developers.openai.com/plugins/build/plugins). This is separate from `providers/codex/plugin/`, which Codex users install from this repo's marketplace.

`scripts/build-openai-plugin.js` builds the ZIP from these sources:

- `providers/openai/plugin/.codex-plugin/plugin.json` (hand-edited): the Codex-format manifest with the listing text, links and starter prompts. Its `name` is the existing listing's identifier; keep it unchanged. It keeps the `.codex-plugin/` layout rather than the portable root `plugin.json` that `providers/codex/plugin/` moved to: OpenAI's directory accepts it, and the live 2.0.0 package uses it.
- `providers/openai/plugin/.mcp.json` (hand-edited): the listing's MCP connection, the one OpenAI already has: one server, `shippo`, at `https://mcp.shippo.com/` exactly (trailing slash included), with OAuth and Dynamic Client Registration against the endpoints Shippo publishes, plus the live connection's settings (`authorizationServerBase`, `resource` `https://mcp.shippo.com`, `baseScopes` `[]`, `defaultScopes` `["*"]`, `oidcEnabled` false, `scopesSupported` `["*"]`, `tokenEndpointAuthMethodsSupported` `["none"]`). OpenAI's "Review your MCP configuration" step marks a live setting the ZIP leaves out as Removed, and going live clears it; Shippo refuses a sign-in without the scope `*`. The last two settings are the exception: they are not in OpenAI's auth field reference, and the table lists them as Removed even when the ZIP declares them, because OpenAI reads them from the server's published metadata (checked 2026-12-14). OpenAI rejects a package that omits the declaration, and an upload cannot change the URL (contact OpenAI support for that). The manifest points at it with `"mcpServers": "./.mcp.json"`.
- `providers/openai/plugin/assets/icon.png`: the listing icon (`logo` and `composerIcon`), the 256 px navy-on-white Shippo mark the listing already shows, the same mark as the other icons in this repo. Replacing it changes the icon ChatGPT and Codex users see.
- `providers/openai/plugin/skills/<skill>/agents/openai.yaml` (hand-edited): each skill's display name, short description and default prompt.
- At build time: each canonical `skills/<skill>/SKILL.md` and the shared references from `skills/shippo/references/` (copied into every skill that cites them, as `skills/<skill>/shippo/references/`; the skill's `../shippo/references/` citations are rewritten to point at that copy, and the check fails on any citation that does not resolve). READMEs are left out.

To update the listing:

1. Bump `version` in `providers/openai/plugin/.codex-plugin/plugin.json` (see [Version discipline](#openai-plugin-directory-package-version-decoupled)).
2. Run `npm run build:openai-plugin`. It writes `dist/openai-plugin/shippo-openai-plugin.zip` (files at the archive root) and an unpacked copy in `dist/openai-plugin/package/`. `npm run check:openai-plugin` runs the same checks without writing anything, and `npm test` runs it too. The checks enforce OpenAI's listing limits (including a square PNG, JPEG, WebP or SVG icon of at least 48x48 and at most 5 MiB) and fail when `.mcp.json` is missing or differs from the listing's connection (another URL, other auth settings, headers, API keys or secrets), and on a portable `mcp.json`, hooks, app references, `test_credentials`, `reviewer_instructions`, or anything credential-like.
3. In OpenAI's plugin dashboard, open the existing Shippo plugin and select **Create draft from ZIP** in the version bar, next to the version picker (OpenAI's docs call this step **Upload plugin to make changes**). Do not use **Upload plugin** on the Plugins list page: that starts a new plugin, and OpenAI applies updates, including added or removed skills, through the existing one.
4. The upload becomes a draft package version with its own automated checks and review. Open the **MCPs** tab and confirm it still shows `https://mcp.shippo.com/`. If the tab shows **New configuration detected**, open **Review your MCP configuration** before you stage anything: only `scopesSupported` and `tokenEndpointAuthMethodsSupported` should be listed. Any other setting marked Removed means `.mcp.json` no longer matches the live connection, so fix the file and upload again instead of going live. Staging asks you to connect the server with a Shippo account, which OpenAI then uses for its tool scans and review, and runs a tool scan. Resolve the findings under **Metadata & Skills**, then submit the draft for review. Publishing the approved version replaces the previous package version.
5. A current tool scan of the MCP server is required before the final submission. On the plugin's **MCPs** tab, select **Rescan** (next to **Reconnect**) and wait for the scan to finish; OpenAI says a scan can take up to 2 hours.

The package carries the MCP declaration because OpenAI requires it: on 2026-12-14 it refused a ZIP without `.mcp.json` ("Removing the MCP isn't supported"), even though the live 2.0.0 package has no MCP file. The OAuth client comes from Dynamic Client Registration, so no client ID or secret goes in the package. The reviewer test credentials OpenAI asks for at submission are managed in the dashboard and never go in this repo or in the ZIP.
