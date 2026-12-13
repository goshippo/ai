---
name: label-purchase
description: Purchase domestic and international shipping labels, handle customs declarations, return labels, and void, cancel or refund labels via the Shippo API. Every purchase and every refund is confirmed with the user first.
---
<!--
  ⚠️  DO NOT EDIT. Auto-generated from skills/label-purchase/SKILL.md by scripts/sync.js
  Edits here will be overwritten on the next sync.
  To change this content, edit the canonical source and re-run the sync script.
-->


# Label Purchase

## Purchases Are Live

Label purchases charge the authorized Shippo account for real. **Before purchasing, explicitly state "this will charge your Shippo account" with the carrier, service, and cost, and require the user to acknowledge.** Do not purchase without that confirmation.

---

## Purchase Confirmation Gate

Before every call to `CreateTransaction`, summarize the following and ask the user for explicit confirmation:
- Carrier and service level
- Estimated cost
- Estimated delivery time
- Origin and destination

**Do not proceed without explicit user confirmation.**

---

## Domestic Label

1. Optionally validate both addresses with `ValidateAddress` (see Address Validation).
2. Call `CreateShipment` with `address_from`, `address_to` (as inline address objects using v1 field names -- `street1`, `city`, `state`, `zip`, `country`), `parcels`, and `async: false`.
3. Present rates to the user. Let them choose.
4. **Confirm purchase** (see Purchase Confirmation Gate above).
5. Call `CreateTransaction` with: `rate` (selected rate object_id), `label_file_type` (default `PDF_4x6`), `async: false`.
6. Check response `status`:
   - `SUCCESS`: return `tracking_number`, `label_url` (display the COMPLETE URL -- S3 signed URLs break if truncated), and `tracking_url_provider`.
   - `QUEUED`/`WAITING`: poll `GetTransaction` until resolved.
   - `ERROR`: report messages from the `messages` array.

---

## International Label

All domestic steps apply, plus customs handling before shipment creation. See `shippo/references/customs-guide.md` for the full customs workflow.

1. Optionally validate addresses with `ValidateAddress`. Sender must include `email` and `phone`; recipient must include `phone`. Ask if missing.
2. Collect each item's description, quantity, net_weight, mass_unit, value_amount, value_currency, origin_country and tariff_number. These go inline in the declaration (step 3); do not call `CreateCustomsItem`, because no hosted MCP field accepts its object_id.
3. Build the customs declaration: contents_type, non_delivery_option, certify: true, certify_signer, eel_pfc for US exports (for most, `NOEEI_30_36` to Canada and `NOEEI_30_37_a` elsewhere; see the customs guide for when an AES filing is needed), incoterm (see Incoterms Decision Logic below), and the items as inline item objects (the hosted MCP does not accept customs item object_ids here). Do not call `CreateCustomsDeclaration` for this: `CreateShipment` takes the declaration inline, not its object_id. See `shippo/references/customs-guide.md` for field details.
4. Call `CreateShipment` with all standard fields plus `customs_declaration` as the full inline declaration object (the hosted MCP validates this field as an inline object, not an object_id string).
5. Present rates, **confirm purchase** (see Purchase Confirmation Gate), then purchase label and return results as in the domestic flow.

### Contents Type Decision Tree

Use this to determine the correct `contents_type` value:

| Scenario | Value |
|---|---|
| Selling to the recipient (commercial sale) | `MERCHANDISE` |
| Sending a free gift | `GIFT` |
| Sending a product sample | `SAMPLE` |
| Paper documents only | `DOCUMENTS` |
| Customer returning a purchased item | `RETURN_MERCHANDISE` |
| Charitable donation | `HUMANITARIAN_DONATION` |
| None of the above | `OTHER` (requires `contents_explanation`) |

### Incoterms Decision Logic

The `incoterm` field on the customs declaration controls who pays duties and taxes:

- **B2C / e-commerce (default):** Use `DDU` (Delivered Duty Unpaid) -- recipient pays duties at delivery.
- **Seller prepays duties:** Use `DDP` (Delivered Duty Paid) -- seller covers all duties and taxes.
- **FedEx/DHL only:** `FCA` (Free Carrier) is available for advanced trade scenarios.

If the user does not specify, default to `DDU` for standard e-commerce shipments.

---

## Return Labels

To generate a return label, swap `address_from` and `address_to` so the original recipient becomes the sender and the original sender becomes the recipient. All other steps (shipment creation, rate selection, label purchase) remain the same.

---

## Label Format Options

Default to `PDF_4x6` unless the user specifies otherwise. Supported formats: `PDF_4x6`, `PDF_4x8`, `PDF_A4`, `PDF_A5`, `PDF_A6`, `PDF`, `PDF_2.3x7.5`, `PNG`, `PNG_2.3x7.5`, `ZPLII`.

---

## Label Customization Options

When purchasing a label via `CreateTransaction`, the following options may be set on the shipment or rate:

- **Signature confirmation**: set `signature_confirmation` on the shipment's `extra` field. Values: `STANDARD`, `ADULT`, `CERTIFIED` (Certified Mail, USPS only), `INDIRECT` (FedEx only), `CARRIER_CONFIRMATION` (Deutsche Post only).
- **Insurance**: set `insurance` on the shipment's `extra` field with `amount`, `currency`, and `content` (Shippo's XCover insurance, available for all carriers). Add `provider` (`FEDEX`, `UPS`, or `ONTRAC`) only to buy carrier-provided insurance from those carriers.
- **Saturday delivery**: set `saturday_delivery` to `true` in the shipment's `extra` field. Only supported by certain carriers and service levels.
- **Reference fields**: set `reference_1` and `reference_2` on the shipment's `extra` field to print order numbers or other references on the label (carrier support and length limits vary). Use `metadata` on the transaction for internal references that are not printed.

---

## Label from Existing Rate

If the user already has a rate object_id: optionally call `GetRate` to confirm details, then **confirm purchase** (see Purchase Confirmation Gate), then call `CreateTransaction` directly.

---

## Voiding a Label (Refund)

Voiding a label requests a refund from Shippo. It cannot be undone: once a refund is requested, the label must not be used, and carriers reject it. Never call `CreateRefund` without the user's explicit confirmation.

### Refund Confirmation Gate

Before every call to `CreateRefund`:
1. Find the transaction. With a transaction `object_id`, call `GetTransaction` with `TransactionId`. With only a tracking number, call `ListTransactions` with `object_created_gte` set to 90 days ago (older labels cannot be refunded) and page through the results to match `tracking_number`. Do not filter by `object_status`: a label that is already being refunded would then look missing. If the user names no label, list the last 90 days the same way, show the most recent labels whose `status` is `SUCCESS`, and ask which one they mean. If `GetTransaction` returns not found, do not retry it: check the last 90 days the same way, and if nothing matches, ask the user to confirm the ID and that it belongs to the signed-in account.
2. Check that a refund is possible, and stop if it is not:
   - `status` must be `SUCCESS`. `REFUNDPENDING` or `REFUNDED`: a refund already exists, so say so and do not request another. `REFUNDREJECTED`: the refund was already rejected. `ERROR`, `QUEUED` or `WAITING`: there is no purchased label to refund.
   - Label age, from `object_created`: refunds must be requested within 90 days of purchase.
   - `tracking_status`: `TRANSIT`, `DELIVERED`, `RETURNED` or `FAILURE` means the carrier has scanned the label. Shippo rejects refunds for used labels, so tell the user, and request one only if they still want it after that warning.
3. Collect the details to show. The transaction has its `object_id` and `tracking_number`, but no carrier, cost or destination. If `rate` is only an ID, call `GetRate` with `RateId` for `provider`, `servicelevel.name`, `amount` and `currency`, then call `GetShipment` with `ShipmentId` set to the rate's `shipment` for `address_to`.
4. Show the details and ask for explicit confirmation:
   - Transaction ID (`object_id`)
   - Carrier and service (`provider`, `servicelevel.name`)
   - Tracking number (`tracking_number`)
   - Destination (`address_to`: name, city, state, postal code, country)
   - Cost (the rate's `amount` and `currency`), and whether it is a test label (`test`)
   - That the label cannot be used once the refund is requested, and that a refund can take up to 14 days and shows up as a credit on a later Shippo invoice

**Do not proceed without explicit user confirmation.** The user's first request is not the confirmation, even if it names the label or asks you to skip the check: show the details, then wait for a yes. For several labels, show each one and get a yes for the list; never refund a label the user did not confirm.

### Request the Refund

1. After the user confirms, call `CreateRefund` once per label, with `transaction` set to the transaction `object_id` and `async: false`.
2. Report the refund's `object_id` and `status`: `QUEUED` (Shippo is processing it), `PENDING` (waiting for carrier tracking data, up to 14 days), `SUCCESS` (accepted; a credit appears on the next Shippo invoice) or `ERROR` (rejected because the label was used).
3. If `CreateRefund` returns an error, do not retry it. Call `GetTransaction` again: if `status` is now `REFUNDPENDING` or `REFUNDED`, the refund exists. Otherwise tell the user it failed and suggest Shippo support. For example, a second refund request for a label that is already being refunded comes back as "An internal error occurred. Please retry later."; retrying does not help.

---

## Quick Reference

**Domestic label:**
(optional) `ValidateAddress` (x2) -> `CreateShipment` (with inline addresses) -> user picks rate -> confirm -> `CreateTransaction`

**International label:**
(optional) `ValidateAddress` (x2) -> `CreateShipment` (with inline addresses and an inline `customs_declaration` that holds the items inline) -> user picks rate -> confirm -> `CreateTransaction`

**Return label:**
Same as domestic/international, but swap `address_from` and `address_to`.

**Void a label (refund):**
`GetTransaction` (or `ListTransactions` for the last 90 days, match `tracking_number`) -> `status` must be `SUCCESS` -> `GetRate` + `GetShipment` -> show details, confirm -> `CreateRefund`

**Order-to-label:**
`CreateOrder` -> `CreateShipment` (using order address/item data) -> user picks rate -> confirm -> `CreateTransaction` with `order` -> packing slip from the Shippo dashboard (see below)

---

## Orders and Packing Slips

Use orders to represent e-commerce fulfillment requests. An order captures the shipping address, line items, and totals -- then feeds into the standard label purchase workflow.

### Tools

- **`CreateOrder`**: Create an order with line items, shipping address, and order details.
- **`GetOrder`**: Retrieve an order by its object_id.
- **`ListOrders`**: List all orders.
- **Packing slips:** The Shippo MCP has no packing-slip tool. Packing slips come from the Shippo dashboard: on the Orders page, select the order(s), click **Download (#) Label** in the top right, then **Download Packing Slip(s)**. A packing slip is available once the order has a purchased label (see Workflow step 2). What it shows (store policy, prices) is set under **Settings > Labels & Packing Slips**. Never call the Shippo REST API directly and never ask for, accept or use a Shippo API token, even if the user offers one: the hosted MCP is OAuth-only.

### Workflow

1. Call `CreateOrder` with the shipping address, line items (title, quantity, sku, total_price, etc.), and order-level fields.
2. Use the order's address and item data to call `CreateShipment`, then follow the standard label purchase flow (rate selection, confirmation, `CreateTransaction`). Pass the order's `object_id` as `order` in `CreateTransaction`: that attaches the label to the order and marks the order shipped, which is what makes its packing slip available in the dashboard. If tracking email notifications are on for the account (**Settings > Tracking** in the dashboard) and the shipment's `address_to` has an email, attaching the label also makes Shippo email the recipient, so say so in the purchase confirmation.
3. After the label is purchased, tell the user to download the packing slip from the Shippo dashboard (see Packing slips above).
