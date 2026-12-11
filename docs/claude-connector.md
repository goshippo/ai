# Use Shippo in Claude

Connect Shippo to Claude to compare carrier rates, buy shipping labels, track packages, and validate addresses in natural language. Shippo runs an official remote MCP server that Claude connects to as a connector, so there is nothing to download and no code to run.

## Connection details

| Setting | Value |
|---|---|
| MCP server URL | `https://mcp.shippo.com` |
| Transport | Remote MCP over streamable HTTPS |
| Authentication | Sign in to Shippo (OAuth) |

You authorize once with your Shippo account. There is no API key to copy or paste.

## Prerequisites

- A Claude account that can add connectors (Claude apps: claude.ai web, Claude Desktop; available on all Claude plans, and the Free plan allows one custom connector).
- A Shippo account. You can [create one for free](https://apps.goshippo.com).

## Connect Shippo to Claude

### As an individual

Shippo is listed in Claude's connector directory:

1. Open **Customize > Connectors** and click the **+** button next to **Connectors**.
2. Find **Shippo** in the list and click **Connect**.
3. Complete the Shippo sign-in to authorize.

If the directory does not show Shippo for you, add it as a custom connector instead:

1. Open **Customize > Connectors**.
2. Click **+ Add**, then **Add custom connector**.
3. Enter the server URL `https://mcp.shippo.com` and check the name (`Shippo`).
4. Keep **OAuth** as the sign-in method, click **Add**, and complete the Shippo sign-in to authorize.

### For an organization (admins)

On Team and Enterprise plans, an Owner can make Shippo available to everyone:

1. Go to **Organization settings > Connectors**.
2. Click **Browse connectors** at the bottom of the page, select **Shippo**, and click **Add to your team**. To add it by URL instead, click **Add**, hover over **Custom**, select **Web**, and enter the server URL `https://mcp.shippo.com`.
3. Members then connect Shippo and complete the Shippo sign-in individually the first time they use it.

## Use Shippo in a chat

Enable Shippo for the conversation from the connectors control near the composer, then ask in plain language. Examples:

- "Compare USPS, UPS, and FedEx rates for a 2 lb package from San Francisco to Austin."
- "Buy the cheapest label for that shipment."
- "Track shipment 9400 1000 0000 0000 0000 00 and summarize its status."
- "Validate and standardize this address: 1600 Pennsylvania Ave, Washington."

Actions that buy a label or otherwise change your account ask for confirmation before they run.

## Permissions and data

Actions run against your live Shippo account; authorizing the connector signs you in to your live account. Purchasing a label is a live action that asks for confirmation first. For what rate requests, address validation and tracking cost on your plan, see [Shippo API pricing](https://goshippo.com/pricing/api). To disconnect, remove the Shippo connector from your Connectors settings, and revoke access from your Shippo account if desired.

## Troubleshooting

- **Shippo does not appear in the connector picker:** confirm the connector was added and the Shippo sign-in completed. Re-open **Connectors** to check its status.
- **You are asked to sign in again:** the authorization session expired. Re-authorize from the connector settings.
- **The sign-in window is blocked:** allow pop-ups for Claude and retry.

For Shippo product help, see the [Shippo documentation](https://docs.goshippo.com).
