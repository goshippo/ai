# Shippo for OpenClaw

Ship packages with Shippo from your OpenClaw agent. This plugin includes Shippo's hosted MCP server, which gives the agent the tools to rate, buy, validate and track, and 9 agent skills that teach it which tool to use when. The skills cover rate shopping, label purchase with customs declarations, package tracking, address validation, batch shipping, shipping analysis, integration guidance, draft support tickets, and API version changes.

## Install

```bash
openclaw plugins install clawhub:@shippo/shippo
```

Installing applies to a running Gateway without a restart. The Shippo skills and tools are available from the next agent session.

## Sign in

The plugin declares one MCP server, `shippo-mcp`, at `https://mcp.shippo.com` (Streamable HTTP, OAuth). OpenClaw owns the sign-in: it registers itself with Shippo, opens Shippo's sign-in page, and keeps the credential on the Gateway. The plugin never sees a credential, and there is no API key to copy or environment variable to set.

To sign in, open the Shippo plugin's page under **Plugins**, select **Sign in** under **Accounts**, and sign in with your Shippo account. This needs an administrator connection. You can also run `openclaw mcp login shippo-mcp` on the machine that runs the Gateway, while the Gateway is running. You sign in once. To sign out, select **Sign out** under **Accounts**.

## What you can do

Ask in plain language, for example "find the cheapest way to ship this 2 lb box to Denver", "buy that label", or "where is my package?". The agent picks the right skill:

| Skill | What it does |
|---|---|
| `shippo-best-practices` | Decision-router for Shippo integrations, which API to use, live-purchase confirmation, response handling, critical rules |
| `address-validation` | Validate, parse, and standardize US and international addresses |
| `rate-shopping` | Compare rates across USPS, UPS, FedEx, DHL, and 30+ carriers |
| `label-purchase` | Purchase domestic and international shipping labels with customs handling |
| `tracking` | Track packages across carriers with status history, substatus codes, and webhooks |
| `batch-shipping` | Process CSV files of shipments and generate labels in bulk |
| `shipping-analysis` | Analyze costs, optimize package dimensions, compare carriers, review historical spend |
| `shippo-support-ticket` | Build an auto-classified, routing-tagged support ticket (human + JSON) for a single shipment or label; read-only, for customers and Shippo support agents |
| `upgrade-shippo` | Guide for Shippo API version changes, webhook payload versioning, and hosted MCP update and OAuth troubleshooting |

## Account and charges

Authorize with your Shippo account via OAuth. Purchasing a label charges your account at Shippo's discounted carrier rates. For what rate requests, tracking and address validation cost on your plan, see [Shippo API pricing](https://goshippo.com/pricing/api). Manage your account at the [Shippo Dashboard](https://apps.goshippo.com/).

## Details

- Package: `@shippo/shippo`
- Plugin ID: `shippo`; MCP server ID: `shippo-mcp`
- MCP server: `https://mcp.shippo.com` (Streamable HTTP, OAuth)
- Source: [goshippo/ai](https://github.com/goshippo/ai), folder `providers/openclaw/plugin`

## Privacy, terms and support

- [Privacy policy](https://goshippo.com/privacy)
- [Terms of service](https://goshippo.com/terms)
- [Support](https://support.goshippo.com)
- [Documentation](https://docs.goshippo.com/guides/mcp-server)

## License

[MIT](LICENSE)
