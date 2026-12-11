# Use Shippo in ChatGPT

Connect Shippo to ChatGPT to compare carrier rates, buy shipping labels, track packages, and validate addresses in natural language. Shippo runs an official remote MCP server that ChatGPT connects to as an app (connector), so there is nothing to download and no code to run.

## Connection details

| Setting | Value |
|---|---|
| MCP server URL | `https://mcp.shippo.com` |
| Transport | Remote MCP over streamable HTTPS |
| Authentication | Sign in to Shippo (OAuth) |

You authorize once with your Shippo account. There is no API key to copy or paste.

## Prerequisites

- A ChatGPT account that can add apps / connectors.
- A Shippo account. You can [create one for free](https://apps.goshippo.com).

## Connect Shippo to ChatGPT

Shippo is listed in the ChatGPT directory: open **Settings > Plugins** (very old versions of the iOS and Android apps show **Apps** instead), select **Shippo**, choose **Install plugin** or **Connect** if shown, and complete the Shippo sign-in. Use the custom MCP server steps below only if your workspace does not show Shippo. The connection model is the same.

To add Shippo as a custom MCP server:

1. Open ChatGPT **Plugins**.
2. Select the **+** button, then **Add custom MCP server**.
3. Give it a name (`Shippo`) and a short description, and enter the server URL `https://mcp.shippo.com`.
4. Configure authentication (Shippo uses OAuth), review the risk warning, select **I understand and want to continue**, then select **Create as a plugin**.
5. Install the resulting plugin and complete the Shippo sign-in when prompted.

OpenAI offers custom MCP servers on ChatGPT web for Business and Enterprise/Edu workspaces, where admins and owners (or members they allow) add them.

## Use Shippo in a chat

Start a conversation, click the **+** near the composer, choose **More**, and select **Shippo** from your connectors. Then ask in plain language. Examples:

- "Compare USPS, UPS, and FedEx rates for a 2 lb package from San Francisco to Austin."
- "Buy the cheapest label for that shipment."
- "Track shipment 9400 1000 0000 0000 0000 00 and summarize its status."
- "Validate and standardize this address: 1600 Pennsylvania Ave, Washington."

## Permissions and data

Actions run against your live Shippo account; authorizing the connector signs you in to your live account. Purchasing a label is a live action that asks for confirmation first. For what rate requests, address validation and tracking cost on your plan, see [Shippo API pricing](https://goshippo.com/pricing/api). To disconnect, remove Shippo under ChatGPT **Settings > Plugins**, and revoke access from your Shippo account if desired.

## Troubleshooting

- **Shippo does not appear in the app picker:** confirm the connector was added and the OAuth sign-in completed. Re-open **Settings > Plugins** to check its status.
- **You are asked to sign in again:** the OAuth session expired. Re-authorize from the connector settings.
- **The sign-in popup is blocked:** allow popups for ChatGPT and retry.

For Shippo product help, see the [Shippo documentation](https://docs.goshippo.com).
