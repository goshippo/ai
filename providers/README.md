# Provider distributions

This directory contains the per-channel distributions of Shippo's skills.

## Skills

**Do not edit skill files in provider directories manually.**

Skill content under `providers/` (the per-channel skill mirrors, the ClawHub `SKILL.md` and `references/`, and the knowledge pack) is auto-generated from canonical sources by `scripts/inject-version.js`, `scripts/sync.js`, `scripts/compose-clawhub-digest.js`, `scripts/build-clawhub-bundle.js`, and `scripts/build-knowledge-pack.js`: all run by `npm test`. Edits made directly to derived files will be overwritten on the next sync.

**Hand-edited files:** `providers/clawhub/skills/shippo/SKILL.md.template` is hand-curated. It holds the digest's framing sections (Setup, Error Handling, Security & Data Transparency) and `{{skill:<name>}}` placeholders that get auto-replaced with canonical workflow bodies during compose. Edit the template to change framing or section ordering; edit canonical `skills/<name>/SKILL.md` to change workflow body content. The per-channel plugin manifests, MCP configs, READMEs, LICENSE files and listing assets are also hand-edited (`scripts/inject-version.js` writes only the manifests' `version` fields). `ALLOWED_PATTERNS` in `scripts/check-no-generated-edits.sh` lists every hand-editable path.

## Channels

- **`claude/plugin/`**: Claude Code plugin distribution. 9 skills under `skills/` are 1:1 mirrors of canonical, produced by `scripts/sync.js`.
- **`codex/plugin/`**: OpenAI Codex plugin. `skills/` is a 1:1 mirror of canonical, produced by the same `scripts/sync.js` target list. `plugin.json` + `mcp.json` (portable Agent Plugins format, read by current Codex CLIs), `.codex-plugin/plugin.json` + `.mcp.json` (compatibility copy for older Codex CLIs), and `README.md` (all hand-written, editable) carry the manifest, the OAuth MCP wiring, and install instructions. Both manifests get their `version` from `package.json` via `scripts/inject-version.js`, and `scripts/check-codex-plugin.js` (run by `npm test`) checks them against OpenAI's documented portable-format rules. The Codex marketplace catalog is `.agents/plugins/marketplace.json` at the repo root.
- **`antigravity/plugin/`**: Google Antigravity plugin. `skills/` is a 1:1 mirror of canonical, produced by the same `scripts/sync.js` target list. `plugin.json` (its `version` is injected from `package.json` by `scripts/inject-version.js`), `mcp_config.json`, `assets/logo.svg`, and `README.md` (hand-written, editable) carry the manifest, the OAuth MCP wiring, the Marketplace logo, and install instructions. `scripts/check-antigravity-plugin.js` (run by `npm test`) checks them against Antigravity's documented Marketplace rules.
- **`openai/plugin/`**: Sources for the package uploaded to OpenAI's plugin directory (one listing for ChatGPT and Codex). Only `.codex-plugin/plugin.json` (the listing manifest, with its own version), `.mcp.json` (the listing's existing MCP connection, which OpenAI requires in every package), `assets/icon.png` (the listing icon) and `skills/<skill>/agents/openai.yaml` (per-skill display metadata) live here, all hand-edited. `scripts/build-openai-plugin.js` adds the canonical skills and the shared references at build time and writes `dist/openai-plugin/shippo-openai-plugin.zip`; `npm run sync` does not touch this folder. See "Updating the OpenAI plugin directory listing" in CONTRIBUTING.md.
- **`clawhub/skills/shippo/`**: ClawHub bundle distribution. Single consolidated skill:
  - `SKILL.md.template` (editable) → hand-curated framing + workflow placeholders.
  - `SKILL.md` (auto-generated) → composed by `scripts/compose-clawhub-digest.js` from template + canonical bodies.
  - `references/` (auto-synced) → every canonical reference, copied by `scripts/build-clawhub-bundle.js`.

## Editing flow

```bash
# Workflow body changes → edit canonical
vim ../skills/rate-shopping/SKILL.md

# Digest framing changes → edit the template
vim clawhub/skills/shippo/SKILL.md.template

# Either way, propagate + verify
cd ..; npm test
```

`npm test` runs every sync step (`inject-version.js`, `sync.js` for the Claude Code, Codex, and Antigravity mirrors, `compose-clawhub-digest.js`, `build-clawhub-bundle.js`, and `build-knowledge-pack.js`) and fails if anything's out of sync. CI runs the same command on every PR.
