---
name: tracking
description: Track packages across carriers, view tracking history, and set up tracking webhooks via the Shippo API
---
<!--
  ⚠️  DO NOT EDIT. Auto-generated from skills/tracking/SKILL.md by scripts/sync.js
  Edits here will be overwritten on the next sync.
  To change this content, edit the canonical source and re-run the sync script.
-->


# Package Tracking

## Track by Number

1. Determine carrier and tracking number. Carrier must be a lowercase Shippo token (e.g., `usps`, `ups`, `fedex`, `dhl_express`). See `shippo/references/carrier-guide.md` for tracking number format hints per carrier. If uncertain, ask the user.
2. Call `GetTrack` with `Carrier` and `TrackingNumber` (exact casing; both are required).
3. Key response fields: `tracking_status` (status, status_details, status_date, location), `tracking_history`, `eta`.
4. A tracking event may include a `substatus` object with `code`, `text`, and `action_required` (boolean); `substatus` can be null. When it is present, include substatus details when presenting tracking history.
5. Present: current status, location, ETA, substatus details, and chronological event history (most recent first).

---

## Status Values

See `shippo/references/carrier-guide.md` for carrier-specific status nuances. Standard values:

| Status | Meaning |
|---|---|
| PRE_TRANSIT | Label created, carrier has not received the package |
| TRANSIT | Package is in transit |
| DELIVERED | Delivered |
| RETURNED | Being returned or returned to sender |
| FAILURE | Delivery failed |
| UNKNOWN | No tracking information from carrier |

The `eta` field is provided by most major carriers (USPS, UPS, FedEx, DHL Express) but availability is carrier-dependent, it may be `null` for regional carriers or for shipments before the carrier has finalized routing. Treat absence as informational, not as an error condition.

---

## Find Trackable Packages

Call `ListTransactions` with `object_status: SUCCESS` and a lower date bound such as `object_created_gte` (a request with no date bound can time out on accounts with a large history). Each result has a `tracking_number` but no carrier field: get the carrier from its `rate` (call `GetRate` if `rate` is only an ID) and map the rate's `provider` display name to the lowercase carrier token. Then call `GetTrack` for selected items.

---

## Register a Tracking Webhook

1. Get the user's HTTPS webhook URL.
2. Call `createWebhook` with `url` and `event: track_updated`.
3. For a tracking number not bought through Shippo, call `CreateTrack` with `carrier` and `tracking_number` to register it for push updates. Labels bought through Shippo already send tracking events to the webhook, so they need no registration. Register each number only once: duplicate registrations can send duplicate notifications. Tracking numbers not created on Shippo carry a per-number cost.

---

## Quick Reference

**Track a package:**
`GetTrack` with `Carrier` + `TrackingNumber`

**Find past shipment tracking:**
`ListTransactions` (SUCCESS, lower date bound) -> carrier from the rate -> `GetTrack`
