# Shippo AI

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE) [![Validate](https://github.com/goshippo/ai/actions/workflows/validate.yml/badge.svg)](https://github.com/goshippo/ai/actions/workflows/validate.yml) [![Latest release](https://img.shields.io/github/v/release/goshippo/ai)](https://github.com/goshippo/ai/releases)

This repo is the one-stop shop for building AI-powered shipping integrations with Shippo.

It contains:

* **9 Agent Skills**: Workflow knowledge for AI assistants covering rate shopping, address validation, label purchase (with customs), package tracking, batch shipping, shipping cost analysis, support-ticket drafting, integration best practices, and API-version change guidance. Authored once and distributed across multiple AI surfaces.
* **Claude Code Plugin** ([`providers/claude/plugin/`](/providers/claude/plugin)): Install from Anthropic's plugin directory (`claude plugin install shippo@claude-plugins-official`).
* **OpenAI Codex Plugin** ([`providers/codex/plugin/`](/providers/codex/plugin)): Install via the Codex plugin marketplace; bundles the skills plus the OAuth MCP server.
* **Google Antigravity Plugin** ([`providers/antigravity/plugin/`](/providers/antigravity/plugin)): Install with `agy plugin install`; bundles the skills plus the OAuth MCP server.
* **ClawHub Skill** ([`providers/clawhub/skills/shippo/`](/providers/clawhub/skills/shippo)): Install via `openclaw skills install @shippo/shippo`.
* **Claude apps (claude.ai / Desktop / Cowork)**: The whole plugin is packaged as a single upload-ready ZIP (`shippo-plugin.zip`), attached to every plugin release (`v<version>`; the latest is at https://github.com/goshippo/ai/releases/latest/download/shippo-plugin.zip). One upload provisions all the skills.
* **Knowledge Pack (ChatGPT and other chat assistants)** ([`providers/knowledge-pack/shippo-knowledge-pack.md`](/providers/knowledge-pack/shippo-knowledge-pack.md)): A single consolidated markdown for assistants that do **not** load `SKILL.md` folders. A user drops it into a chat, a Custom GPT's Knowledge, or a Project as context. It provides the shipping knowledge; live actions still use the hosted MCP connector.

## What is a skill?

A skill is a folder containing a [`SKILL.md`](https://agentskills.io/specification) file, YAML frontmatter (at minimum: `name` and `description`) plus markdown instructions that tell an AI assistant how to perform a specific task. Skills can also bundle reference docs, scripts, and templates.

```
rate-shopping/
├── SKILL.md           # required: metadata + instructions
└── README.md          # optional: human-facing orientation
```

Agents load skills by **progressive disclosure** in three stages:

1. **Discovery**: at startup, the agent loads only each skill's `name` and `description`, just enough to know when it might be relevant.
2. **Activation**: when a user prompt matches a skill's description, the agent loads the full `SKILL.md` body into context.
3. **Execution**: the agent follows the instructions, optionally loading referenced files (`shippo/references/*.md`) as it works.

[Agent Skills](https://agentskills.io) is an open standard originally developed by Anthropic. The same `SKILL.md` works in Claude Code, Cursor, OpenAI Codex, GitHub Copilot, VS Code, and 30+ other agents.

In this repo, the 9 skills under `skills/` are the **canonical source**. They're propagated into `providers/claude/plugin/skills/`, `providers/codex/plugin/skills/`, and `providers/antigravity/plugin/skills/` (1:1 mirrors), `providers/openclaw/plugin/skills/` (the same skills, each carrying its own copy of the reference guides it cites), `providers/clawhub/skills/shippo/` (consolidated digest), and `providers/knowledge-pack/shippo-knowledge-pack.md` (a single upload-ready knowledge pack for ChatGPT and other non-skill-loading assistants) automatically by the sync scripts.

## Model Context Protocol (MCP)

Shippo hosts a remote MCP server with per-user OAuth. Each user authorizes once through Shippo, there is no API key to copy. The Claude Code, OpenAI Codex, and Google Antigravity plugins point at this endpoint and trigger the sign-in on first use.

| URL | Transport | Auth |
|---|---|---|
| `https://mcp.shippo.com` | Streamable HTTP | Per-user Shippo OAuth |

For per-tool semantics and usage, see the [Shippo MCP server docs](https://docs.goshippo.com/guides/mcp-server).

Building on OpenAI? See [Using the Shippo MCP from the OpenAI Responses API / Agents SDK](docs/openai-responses-mcp.md) for the developer config (no submission required).

## Capabilities

The 9 skills in this repo are organized by **mode of engagement**: what the user is doing, not by product surface. The AI assistant matches the user's intent to one of three modes, then loads the right skill.

### Decide, "where do I start?"

| Skill | What it does |
|---|---|
| `shippo-best-practices` | Decision-router for Shippo integrations, which API to use, live-purchase confirmation, response handling, critical rules |

### Do, "execute this workflow"

| Skill | What it does |
|---|---|
| `address-validation` | Validate, parse, and standardize US and international addresses |
| `rate-shopping` | Compare rates across USPS, UPS, FedEx, DHL, and 30+ carriers |
| `label-purchase` | Purchase domestic and international shipping labels with customs handling |
| `tracking` | Track packages across carriers with status history, substatus codes, and webhooks |
| `batch-shipping` | Process CSV files of shipments and generate labels in bulk |
| `shipping-analysis` | Analyze costs, optimize package dimensions, compare carriers, review historical spend |
| `shippo-support-ticket` | Build an auto-classified, routing-tagged support ticket (human + JSON) for a single shipment or label; read-only, for customers and Shippo support agents |

### Maintain, "upgrade or migrate"

| Skill | What it does |
|---|---|
| `upgrade-shippo` | Guide for Shippo API version changes, webhook payload versioning, and hosted MCP update and OAuth troubleshooting |

A user who already knows the workflow they need ("buy a label", "track this package") jumps straight to a Do skill. A user starting fresh ("I'm building a checkout flow with shipping, where do I start?") hits the Decide skill, which routes them to the right Do skill. Maintenance gets its own skill so production-readiness questions don't compete with workflow content.

The 9 skills lean on **10 shared reference docs** under `skills/shippo/references/` (carriers, customs, CSV format, error reference, etc.). Skills load references on demand, the AI doesn't pull all 10 into context, just the ones a given workflow needs.

## Install

### Claude Code

Shippo is listed in [Anthropic's plugin directory](https://claude.com/marketplace/plugins/shippo). Install it with the command that listing shows:

```bash
claude plugin install shippo@claude-plugins-official
```

(Inside a session, `/plugin install shippo@claude-plugins-official` does the same. Claude Code registers that marketplace the first time you start an interactive session; in a setup script on a fresh machine, run `claude plugin marketplace add anthropics/claude-plugins-official` first.)

To get releases from this repo's `main` before the directory copy updates, add the repo as a marketplace instead. Install from one source only, so two copies of the plugin are not enabled at once:

```bash
claude plugin marketplace add goshippo/ai
claude plugin install shippo@shippo
```

Auto-update is off by default for a marketplace you add yourself. To update, run `claude plugin marketplace update shippo`, then `claude plugin update shippo@shippo`.

For local development against a checkout, load the plugin for one session: `claude --plugin-dir ./providers/claude/plugin`.

On first use, run `/mcp`, select the Shippo server, and sign in to authorize the MCP over OAuth (no API key to copy).

Skills are namespaced under `/shippo:`: invoke directly with `/shippo:rate-shopping`, `/shippo:label-purchase`, `/shippo:tracking`, etc., or just describe what you're doing in natural language.

### OpenAI Codex

Codex installs the Shippo plugin (skills + OAuth MCP) from this repo's plugin marketplace:

```bash
codex plugin marketplace add goshippo/ai
codex plugin add shippo@shippo   # install the "shippo" plugin
codex mcp login shippo           # authorize the remote MCP over OAuth
```

In the ChatGPT desktop app, sign in from **Settings > MCP servers** (select **Authenticate** next to the Shippo server); in the Codex IDE extension, from the gear menu > **MCP servers** > **Authenticate**.

See [`providers/codex/plugin/`](/providers/codex/plugin) for details. (To pull just the skill content without the plugin, Codex's `skill-installer` can also install a single `providers/codex/plugin/skills/<name>` directory.)

### Google Antigravity

Antigravity installs the Shippo plugin (skills + OAuth MCP) from a local clone:

```bash
git clone https://github.com/goshippo/ai.git
agy plugin install ./ai/providers/antigravity/plugin   # install the "shippo" plugin
agy plugin list                                         # confirm it is installed and enabled
```

The Shippo server then waits for a one-time sign-in, which you start: in the App, click Authenticate next to the Shippo server under Customizations > Installed > MCP Servers; in the CLI, run `/mcp`, select the Shippo server marked `[Auth Needed]`, and choose Authenticate (or open `/plugin`, expand shippo under Installed, and choose Sign in). Complete the sign-in in your browser, then paste the authorization code back into Antigravity. No API key to copy.

To add only the MCP server without the skills, run `agy mcp add --type http shippo https://mcp.shippo.com`, or add it to `~/.gemini/config/mcp_config.json` (or a workspace's `.agents/mcp_config.json`):

```json
{
  "mcpServers": {
    "shippo": {
      "serverUrl": "https://mcp.shippo.com"
    }
  }
}
```

See [`providers/antigravity/plugin/`](/providers/antigravity/plugin) for details.

### ClawHub

```bash
openclaw skills install @shippo/shippo
```

(Published as `@shippo/shippo` on the [ClawHub registry](https://clawhub.ai/shippo/skills/shippo).)

### Claude apps (claude.ai / Desktop / Cowork)

The Claude apps load the plugin as a single ZIP. `shippo-plugin.zip` (the whole plugin: manifest, OAuth MCP config, and all skills) is attached to every plugin release (`v<version>`) on [GitHub Releases](https://github.com/goshippo/ai/releases). Download it and add it via the app's Plugins UI. A Team/Enterprise admin can provision it org-wide in one step: Organization settings → Plugins → upload `shippo-plugin.zip` → set "Installed by default" (or assign to a group), and all skills become available to members. (Code execution must be enabled in Organization settings.)

After adding the plugin, connect Shippo once: open **Customize > Connectors**, find the Shippo connector and select **Connect**, then sign in with your Shippo account. On Team and Enterprise plans an Owner adds the connector first; each member then connects their own account.

To build the ZIP locally: `npm run build:app-plugin` (output in `dist/app-plugin/`).

### Shippo account

You'll need a [Shippo account][api-keys]. Purchasing a label uses Shippo's discounted carrier rates and charges your account. For what rate requests, tracking and address validation cost on your plan, see [Shippo API pricing](https://goshippo.com/pricing/api). The Claude Code, Codex, and Antigravity plugins authorize per-user via OAuth on first use, so there's no API key to copy.

## How it works

This plugin bundles two things, with a deliberate division of labor between them:

- **Skills** (this repo): Cross-tool **workflow narrative**: routing decisions (checkout vs single label vs batch), UX gates ("ask before purchasing a live-mode label"), CSV ingestion, validation sequencing, response-handling rules. Loaded on activation when the user's request matches a skill's description.
- **MCP server** ([docs](https://docs.goshippo.com/guides/mcp-server)): Per-tool **semantics**: tool name, parameters, return shape, single-call constraints. Each tool description is terse, one verb phrase, one tool. Workflow guidance is intentionally NOT duplicated here.

The skills teach the assistant *how* to ship across multiple API calls. The MCP server gives the assistant the *per-call* truth about each tool. The two surfaces are disjoint by design, same precedent Stripe uses (terse `mcp.stripe.com` tool descriptions, rich [`stripe/ai`](https://github.com/stripe/ai) skills): so raw MCP users get accurate per-tool semantics and skill-installed users additionally get the workflow narrative, without contradiction.

## Repo layout

- `skills/`: canonical skill content (9 skills + 10 shared references). **Edit here; everything else flows from here.**
- `providers/claude/plugin/`: Claude Code plugin distribution. 1:1 mirror of canonical via `scripts/sync.js`.
- `providers/codex/plugin/`: OpenAI Codex plugin in the portable [Agent Plugins](https://agent-plugins.org) layout. `skills/` is a 1:1 mirror of canonical via `scripts/sync.js`; `plugin.json` + `mcp.json` (hand-authored; both manifests' `version` is injected from `package.json`) carry the manifest and the OAuth MCP wiring, and `.codex-plugin/plugin.json` + `.mcp.json` stay as the compatibility copy for older Codex CLIs. Cataloged from `.agents/plugins/marketplace.json` at the repo root. `scripts/check-codex-plugin.js` checks it against OpenAI's documented portable-format rules.
- `providers/antigravity/plugin/`: Google Antigravity plugin. `skills/` is a 1:1 mirror of canonical via `scripts/sync.js`; `plugin.json` (version injected from `package.json`), `mcp_config.json`, `assets/logo.svg`, and `README.md` are hand-authored. `scripts/check-antigravity-plugin.js` checks it against Antigravity's documented Marketplace rules.
- `providers/clawhub/skills/shippo/`: ClawHub bundle distribution. The `SKILL.md` is auto-generated from `SKILL.md.template` (hand-curated framing) + canonical skill bodies via `scripts/compose-clawhub-digest.js`. References are auto-synced via `scripts/build-clawhub-bundle.js`.
- `dist/app-plugin/`: the single `shippo-plugin.zip` for the Claude apps, built from `providers/claude/plugin/` by `scripts/build-app-plugin.js` (not committed; produced on demand and on release).
- `scripts/`: sync, compose, and build helpers.

## Authoring

```bash
# 1. Edit canonical content
vim skills/<skill-name>/SKILL.md
# (or skills/shippo/references/<name>.md, or providers/clawhub/skills/shippo/SKILL.md.template
#  if you're changing ClawHub-only framing)

# 2. Sync + verify (one command)
npm test

# 3. Commit canonical edits AND synced output together
git add -A && git commit -m "..."
```

`npm test` runs all the sync steps (version injection, Claude Code + Codex + Antigravity + OpenClaw mirrors, the OpenClaw README render, ClawHub digest compose, ClawHub references sync, knowledge pack build) and verifies the result is internally consistent. CI runs the same command. No `npm install` needed, the repo has no third-party dependencies, just scripts.

### Preview your edit

- **Claude Code:** run `claude --plugin-dir ./providers/claude/plugin` from the repo root to launch Claude Code with the local plugin loaded. Edits to `skills/<name>/SKILL.md` are reflected immediately. Skills are namespaced under `/shippo:` (e.g., `/shippo:rate-shopping`).
- **ClawHub digest:** after `npm test` runs, the rendered output lives at `providers/clawhub/skills/shippo/SKILL.md`: read it directly to see what ClawHub-installed users will get. There's no local-server preview today.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the full authoring discipline, including the version-bump rules and the cross-reference phrasing rule for skill content.

## License

[MIT](LICENSE)

[api-keys]: https://apps.goshippo.com/settings/api
