# Shippo

Shippo connects you to USPS, UPS, FedEx, DHL, and 40+ carriers, so you can handle a shipment end to end right in Antigravity. Compare live rates and pick the cheapest or best option, buy and print labels (domestic and international, with customs declarations), validate and standardize addresses, and track packages across carriers. Just ask in plain language: rate-shop a parcel, buy the right label, check a delivery status, or confirm an address before you ship. Whether you run a store or just need to send a package, Shippo turns a pile of carrier accounts into one simple conversation.

## What's included

- **MCP server** (`mcp_config.json`): the hosted Shippo MCP server at `https://mcp.shippo.com` over Streamable HTTP, with per-user Shippo OAuth. There is no API key to copy and nothing to configure.
- **9 agent skills** (`skills/`): the workflow knowledge that tells the agent which Shippo operations to call, in what order, and when to stop and ask you.

| Skill | What it does |
|---|---|
| `shippo-best-practices` | Decision-router for Shippo integrations: which API to use, response handling, critical rules |
| `address-validation` | Validate, parse, and standardize US and international addresses |
| `rate-shopping` | Compare rates across USPS, UPS, FedEx, DHL, and more |
| `label-purchase` | Purchase domestic and international shipping labels with customs handling |
| `tracking` | Track packages across carriers with status history, substatus codes, and webhooks |
| `batch-shipping` | Process CSV files of shipments and generate labels in bulk |
| `shipping-analysis` | Analyze costs, optimize package dimensions, compare carriers, review historical spend |
| `shippo-support-ticket` | Build an auto-classified, routing-tagged support ticket (human + JSON) for a single shipment or label; read-only, for customers and Shippo support agents |
| `upgrade-shippo` | Guide for Shippo API version changes, webhook payload versioning, and hosted MCP updates |

## Setup

### 1. Install the plugin

Install from a local clone of this repository:

```bash
git clone https://github.com/goshippo/ai.git
agy plugin install ./ai/providers/antigravity/plugin
agy plugin list   # confirm "shippo" is installed and enabled
```

### 2. Sign in to Shippo

The plugin uses OAuth only (no API key, no setup dialog), so it installs enabled. The Shippo MCP server then waits for a one-time sign-in, which you start:

- **Antigravity App:** Customizations > Installed > MCP Servers, then click **Authenticate** next to the Shippo server. Complete the sign-in in your browser, copy the authorization code, paste it into the **Enter authorization code** field, and click **Submit**.
- **Antigravity CLI:** run `/mcp`, select the Shippo server (listed as `shippo_shippo`) marked `[Auth Needed]`, press Enter, and choose **Authenticate**. Or open `/plugin`, expand **shippo** under **Installed**, and choose **Sign in**. Complete the sign-in in your browser, then paste the authorization code into the terminal.

Antigravity stores the token and reconnects automatically. You authorize once.

### 3. Account and charges

Sign in with your Shippo account. Purchasing a label charges your account at Shippo's discounted carrier rates, and the skills ask you to confirm before any purchase. For what rate requests, tracking and address validation cost on your plan, see [Shippo API pricing](https://goshippo.com/pricing/api). Manage your account at the [Shippo Dashboard](https://apps.goshippo.com/).

## Usage

Describe what you're doing in plain language and the agent picks the right skill, or invoke a skill directly with `/<skill-name>`:

```
/rate-shopping
/address-validation
/tracking
```

Example requests:

- "Compare shipping rates for a 2 lb box from ZIP 78701 to ZIP 98101"
- "Validate and standardize this address before I ship"
- "Track this package and tell me when it will arrive"

## For contributors

Do not edit files under `skills/` here. They are auto-generated from the canonical `skills/` tree at the repo root by `scripts/sync.js` and carry a "DO NOT EDIT" banner; edit the canonical `skills/<name>/SKILL.md` and run `npm test`. The `version` in `plugin.json` is injected from the root `package.json` by `scripts/inject-version.js`. `plugin.json`, `mcp_config.json`, `assets/logo.svg`, and this README are hand-authored. `npm test` runs `scripts/check-antigravity-plugin.js`, which checks the manifest, MCP config, logo, and skills against Antigravity's documented Marketplace rules.

Source repo: https://github.com/goshippo/ai

## License

[MIT](LICENSE)
