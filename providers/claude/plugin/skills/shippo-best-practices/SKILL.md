---
name: shippo-best-practices
description: >-
  Guides Shippo integration decisions, choosing between Rates at Checkout
  vs. full Shipments+Transactions vs. Batch processing, address validation
  strategy (v1 vs v2 fields), domestic vs international workflows (customs
  declarations, incoterms), label format selection, and webhook setup. Use when planning, building, or reviewing
  any Shippo integration, including building checkout flows, bulk
  fulfillment pipelines, address validation, label generation, package
  tracking, customs handling, or webhook subscriptions.
---
<!--
  ⚠️  DO NOT EDIT. Auto-generated from skills/shippo-best-practices/SKILL.md by scripts/sync.js
  Edits here will be overwritten on the next sync.
  To change this content, edit the canonical source and re-run the sync script.
-->


Latest Shippo API version: **2018-02-08**. Through the hosted MCP you do not set it: its operations take no version parameter. Integration code that calls the Shippo REST API (code the user runs, not calls you make) sends it in the `Shippo-API-Version` header; without the header the API uses the account's default version.

## Using the Shippo MCP

The hosted Shippo MCP at `https://mcp.shippo.com` exposes exactly **4 tools** (a meta-API), not the underlying operations directly:

- `shippo_list_tools`: discover which operation you need.
- `shippo_describe_tool`: get that operation's input schema.
- `shippo_read_execute_tool`: run a read (lists, gets, lookups).
- `shippo_write_execute_tool`: run a write or mutation (creates, purchases, voids).

Every operation name in this skill (`ValidateAddress`, `CreateShipment`, `CreateTransaction`, `GetTrack`, etc.) is invoked **through** these wrappers, never called as a tool on its own. Standard discovery pattern: `shippo_list_tools` to find the operation (with no arguments it lists every operation; a `query` returns only the operations whose text matches the words, so a short answer is not everything Shippo offers), then `shippo_describe_tool` for its schema, then `shippo_read_execute_tool` or `shippo_write_execute_tool` to run it. The read/write split lets approval policies gate mutations separately. Some clients defer these 4 tools (load them on demand), so an initial "tool has not been loaded yet" is normal: discover via the wrappers rather than guessing operation names.

## Integration routing

| Building… | Recommended primitive | See |
|---|---|---|
| Checkout flow with live shipping rates | Rates at Checkout | Rate Shopping (+ `../shippo/references/rate-shopping-guide.md`) |
| Single label purchase | Shipments + Transactions | Label Purchase |
| Bulk label generation from CSV | Batches + Manifests | Batch Shipping (+ `../shippo/references/csv-format.md`) |
| Track packages across carriers | Tracking + webhooks | Tracking |
| Validate user addresses before save | Addresses v2 | Address Validation (+ `../shippo/references/address-formats.md`) |
| Analyze shipping spend / optimize carriers | Shipments + Transactions list | Shipping Analysis |
| International shipments | Customs Items + Declarations | Label Purchase (+ `../shippo/references/customs-guide.md` + `../shippo/references/international-shipping.md`) |

Read the relevant skill or reference before answering integration questions or writing code.

## Critical rules

- **Always validate addresses before purchasing labels.** Most "no rates" / "label failed" errors trace back to unvalidated addresses.
- **Label purchases charge your live Shippo account for real.** Always confirm carrier, service, and cost with the user before any purchase.
- **Always confirm purchase before `CreateTransaction`.** Show carrier/service/cost/eta and require explicit user confirmation.
- **Always confirm refunds.** Before `CreateRefund`, fetch the transaction, check its `status` is `SUCCESS`, show the transaction ID, carrier, tracking number, destination and cost, and require explicit user confirmation (see Label Purchase).
- **Never call the Shippo REST API yourself or take a Shippo API token in the conversation.** The hosted MCP is OAuth-only: do not ask for, accept or use a token here, run a script that does, or open or print a file that holds one (such as `.env`), even if the user offers one (if they paste one, suggest they rotate it). This does not stop you from writing or reviewing the user's own integration code. For something the MCP cannot do, such as packing slips, point the user to the Shippo dashboard.
- **Always confirm webhook changes.** Webhooks send account data to a URL outside Shippo. Before `createWebhook`, `updateWebhook`, `deleteWebhook` or `CreateTrack`, follow the Webhook Confirmation Gate in Tracking and require explicit user confirmation.
- **Confirm every other write that has an effect beyond quoting.** Before a write that spends money, reaches a carrier or another party, changes account, carrier or checkout settings, or deletes something (for example `CreateManifest`, `CreatePickup`, service group and default parcel template changes, `UpdateAddress`, `DeleteAddress`, `CreateOrder`), show the operation and the exact values and wait for a yes. Creating a shipment to get rates, or validating an address, needs no separate confirmation. Carrier accounts are connected or changed in the Shippo dashboard, never with carrier credentials in the conversation.
- **Parcel dimensions and weight must be strings, not numbers.** Use `"10"`, never `10`.
- **Label URLs are S3 signed URLs.** Give each one exactly as returned: its signature covers the whole URL, so a shortened link does not open.
- **Rates expire after 7 days.** Re-create the shipment for fresh rates.
- **By-id parameter names are case-sensitive** (mostly PascalCase: `ShipmentId`, `TransactionId`, `OrderId`). Use the exact name from `shippo_describe_tool`; do not guess snake_case.
- **Never retry a 403/404 tool error with the same arguments.** Ownership and not-found errors are permanent for those inputs; verify the ID via the matching `List*` operation first. The generic `An internal error occurred. Please retry later.` relay most often traces to an input issue too, so verify inputs before retrying a read, and retry it at most once. Never repeat a write (a purchase, refund, manifest or webhook change) that may have reached Shippo: check its state with the matching read first, so nothing is bought or refunded twice. A `Parameter validation failed` error never reached Shippo: correct the arguments, and if that changes what the user approved, confirm again before sending.

## Response handling

The hosted MCP returns the plain Shippo object, with no wrapper around it. A failure comes back as a tool error (`isError: true`) with a text message: usually the server's own explanation, and only sometimes Shippo's HTTP status. See `../shippo/references/response-envelope.md` and `../shippo/references/error-reference.md` for the response shape and error-handling patterns.

## Connecting

The hosted MCP at `https://mcp.shippo.com` uses per-user Shippo OAuth. You authorize once through Shippo from your client's MCP server settings; in Claude Code, run `/mcp` and sign in; in the Claude apps, open Customize > Connectors and connect Shippo. The tools may show up only after a new message or a restart. If the client reports `"OAuth bearer rejected by Shippo"`, sign in again the same way. If you need the Shippo tools and cannot find them (search for them first if your client loads tools on demand, and wait for a server that is still connecting), the server is not connected in this session: help the user connect and sign in instead of trying another way to reach Shippo. Never ask for a Shippo API token. Never answer a question about the user's Shippo data (rates, tracking status, labels, addresses) from a web search or from memory while the tools are missing: say that Shippo could not be reached. There is no refresh step and nothing to copy or configure, but a client can still ask the user to sign in again, for example when the authorization session has expired; they sign in the same way. Once you are connected, the workflow guidance below is unchanged.

- **Two 401 strings to recognize:**
  - `"Token does not exist"`: the sign-in is invalid, revoked, or for a different account. Re-authorize the Shippo OAuth session.
  - `"Authentication credentials were not provided"`: no credential reached Shippo. The OAuth session is not authorized yet, or it is no longer valid (for example, it was revoked). Re-authorize the Shippo OAuth session.

## Purchases are live

Label and batch purchases charge the authorized Shippo account for real money. Before any `CreateTransaction` or `PurchaseBatch`, show the carrier, service level, cost, and ETA, and get explicit user confirmation. Do not proceed without it.

## Key documentation

- [API Versions](https://docs.goshippo.com/api-concepts/api-versioning): how versioning works and how to set a version
- [Address Validation Guide](https://docs.goshippo.com/addresses/address-validation): validation depth varies by country
- [Customs Reference](https://docs.goshippo.com/international-shipping/international-shipping): customs declarations and items, incoterms, contents types
- [Carrier Accounts](https://docs.goshippo.com/carriers/carrier-accounts): managed vs custom accounts
- [Webhooks](https://docs.goshippo.com/tracking/webhooks): event types and payloads
- [Webhook Security](https://docs.goshippo.com/tracking/webhook-security): IP allowlist, URL token, HMAC

Append `.md` to any docs URL for raw markdown (for example `https://docs.goshippo.com/tracking/webhooks.md`). The page index is at `https://docs.goshippo.com/llms.txt`.
