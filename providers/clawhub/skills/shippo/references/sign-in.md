<!--
  ⚠️  DO NOT EDIT, auto-generated from skills/shippo/references/sign-in.md by scripts/build-clawhub-bundle.js
  Edits here will be overwritten on the next sync.
  To change this content, edit the canonical source and re-run the sync script.
-->

# Sign-in

How a user signs in to Shippo's hosted MCP server, and what to do when the Shippo tools are missing.

---

## If the Shippo tools are not available

The four Shippo tools (`shippo_list_tools`, `shippo_describe_tool`, `shippo_read_execute_tool`, `shippo_write_execute_tool`) come from Shippo's hosted MCP server at `https://mcp.shippo.com`. Most clients load these skills before the user signs in, but show the tools only after sign-in.

If none of the four tools is available in this session:

1. Tell the user that the Shippo MCP server is not signed in yet, so you cannot reach Shippo.
2. Give them the sign-in step for their client from the list below. If you cannot tell which client this is, give the general step.
3. Ask them to ask again once they have signed in.

Do not try to reach Shippo another way: no REST calls, no `curl`, no scripts, and never ask for a Shippo API token.

---

## Sign in, by client

The server uses per-user Shippo OAuth. The user signs in once with their own Shippo account in the browser; there is no API key to copy.

- **Claude Code:** run `/mcp`, select the Shippo server, and complete the sign-in in the browser. From a shell: `claude mcp login <server name>`.
- **Claude apps (claude.ai, Desktop, Cowork):** open the Shippo connector in the app's connector settings and select **Connect**. On Team and Enterprise plans an Owner adds the connector first; each member then connects their own account.
- **Codex:** in the CLI, run `codex mcp login shippo`. In the Codex app, open **Settings > MCP servers** and select **Authenticate** next to the Shippo server; in the IDE extension, open the gear menu, then **MCP servers**, then **Authenticate**.
- **Google Antigravity:** in the Antigravity App, open **Customizations > Installed > MCP Servers** and select **Authenticate** next to the Shippo server, then paste the authorization code shown after sign-in into **Enter authorization code**. In the Antigravity CLI, run `/mcp`, select the Shippo server marked `[Auth Needed]` and choose **Authenticate** (or open `/plugin`, expand the Shippo plugin under **Installed** and choose **Sign in**), then paste the code.
- **OpenClaw:** open **Settings > MCP** and select **Sign in** for the Shippo server (`shippo-mcp` from the Shippo plugin, or the name it was added under), or run `openclaw mcp login <server name>` on the machine that runs the Gateway.
- **Any other MCP client:** open the client's MCP server settings and sign in to the Shippo server.

After sign-in the client reconnects and the four tools appear. The sign-in does not expire. If a tool call later fails with `"Token does not exist"` or `"Authentication credentials were not provided"`, sign in again the same way.
