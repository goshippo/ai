---
name: upgrade-shippo
description: >-
  Guide for Shippo API version changes, webhook payload versioning, and how the
  hosted MCP server handles updates. Use when reasoning about backward
  compatibility or which Shippo API version applies, handling new fields in
  webhook payloads or API responses, troubleshooting OAuth, 403 ownership, or
  missing-tool errors against the hosted MCP, or auditing an existing Shippo
  integration before a change.
---
<!--
  ⚠️  DO NOT EDIT. Auto-generated from skills/upgrade-shippo/SKILL.md by scripts/sync.js
  Edits here will be overwritten on the next sync.
  To change this content, edit the canonical source and re-run the sync script.
-->


The Shippo MCP is hosted at `https://mcp.shippo.com`. It is OAuth-only and auto-updates server-side, so there is nothing to install or upgrade on your side. This skill covers what stays your responsibility: API version awareness, webhook payload versioning, and troubleshooting the hosted session.

## API version handling

The current Shippo API version is **2018-02-08**. Through the hosted MCP you do not set a version: its operations take no version parameter. Integration code that calls the Shippo REST API directly (code the user runs, not calls you make) sends it in the `Shippo-API-Version` header; without the header the API uses the account's default version.

What backward-compatibility means in practice:

- Most changes are backward-compatible: new optional fields, new resources, additional webhook events. Existing calls keep working.
- Breaking changes are rare and announced via release notes.
- Through the hosted MCP there is nothing to pin. Your job there is to handle new fields gracefully (see webhook versioning below) rather than to manage versions.

Shippo API changes are tracked in the [API release notes](https://docs.goshippo.com/api-concepts/api-change-log), listed by date under each API version. Read the entries added since your last integration change; this skill does not restate them.

## Webhook event versioning

Webhook events can include new fields without bumping the API version. To handle them gracefully:

- Default to ignoring unknown fields in your webhook handler, never fail-closed on a field you don't recognize.
- Subscribe only to the specific event types you need (`track_updated`, `transaction_created`, `transaction_updated`, etc.).
- Secure the endpoint per the [webhook security docs](https://docs.goshippo.com/tracking/webhook-security): an IP allowlist, a self-generated token in the webhook URL, HMAC, or a combination. Adding a token changes the webhook's URL, so it goes through the Webhook Confirmation Gate in Tracking. HMAC is not on by default: request it from your Shippo account manager or Shippo sales (setup can take up to 10 business days). Once it is enabled, verify the `Shippo-Auth-Signature` header (`t=<timestamp>,v1=<signature>`, a hex HMAC-SHA256 of `<timestamp>.<raw body>` with the secret Shippo gives you).

## Troubleshooting the hosted MCP

### `401` errors

The OAuth session is not authorized, or it is no longer valid (for example, its token was revoked). Re-authorize the Shippo OAuth session from your client's MCP server settings, then sign in again (in Claude Code, run `/mcp`; in the Claude apps, open Customize > Connectors).

### `403` errors

A 403 means the object belongs to another account or a platform sub-account, so it is not a session problem. Do not retry the identical call. Verify the ID with the matching `List*` operation and confirm you are signed in to the owning account.

### Tools changed or missing after a server update

The hosted server auto-updates, so the tool catalog can shift without any action on your side. Re-list the current tools via `shippo_list_tools` (with no arguments, so nothing is filtered out) to see what is available now.

### "Not found" errors for objects you expect to exist

Most likely the object does not exist on the authorized account, or it belongs to a different account. Confirm you are signed in to the account that owns the object (re-authorize with `/mcp` in Claude Code, or under Customize > Connectors in the Claude apps, if needed).

## Auditing an existing integration

Before making a change to a production integration:

1. Check how the integration sets the API version. Calls through the hosted MCP take no version, so there is nothing to pin there. Code that calls the Shippo REST API directly should keep sending its `Shippo-API-Version` header, as Shippo's docs recommend: a version set in code takes precedence over the account's default, and without the header the API uses the account's default version.
2. Verify webhook handlers ignore unknown fields.
3. Review the [API release notes](https://docs.goshippo.com/api-concepts/api-change-log) for any breaking changes.
4. Re-list tools via `shippo_list_tools` with no arguments after an update to catch renamed or added operations.
