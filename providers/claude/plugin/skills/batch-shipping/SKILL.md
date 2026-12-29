---
name: batch-shipping
description: Process bulk shipments from CSV files, create and purchase batch labels, and generate end-of-day manifests via the Shippo API. Batch purchases and manifests are confirmed with the user first.
---
<!--
  ⚠️  DO NOT EDIT. Auto-generated from skills/batch-shipping/SKILL.md by scripts/sync.js
  Edits here will be overwritten on the next sync.
  To change this content, edit the canonical source and re-run the sync script.
-->


# Batch Shipping

If you need a Shippo tool and cannot find one (search for it first if your client loads tools on demand, and wait for a server that is still connecting), the Shippo MCP server is not connected in this session: help the user connect and sign in (in Claude Code, run `/mcp`, select the Shippo server and sign in in the browser; in the Claude apps, open Customize > Connectors and connect Shippo) instead of trying another way to reach Shippo. Never ask for a Shippo API token. Never answer a question about the user's Shippo data (rates, tracking status, labels, addresses) from a web search or from memory while the tools are missing: say that Shippo could not be reached.

The operation names in this skill (such as `PurchaseBatch`) are not tools you call directly. Run an operation by passing its exact name to `shippo_read_execute_tool` (reads) or `shippo_write_execute_tool` (writes), and get its arguments from `shippo_describe_tool` with the same name. When you know the name, use it as it is written here: a keyword search with `shippo_list_tools` returns only the operations whose text matches the words, not everything Shippo offers.

## Purchases Are Live

Batch purchases charge the authorized Shippo account for real. Before `PurchaseBatch`, show the shipment count and carrier/service, say that every label in the batch is charged to the account, and require explicit user confirmation. Give a total cost only as the sum of rates you actually fetched (see the gate below); never make one up.

This skill works only through the Shippo MCP. Never call the Shippo REST API yourself, run a script that does, open or print a file that holds a Shippo API token (such as `.env`), or ask for, accept or use a token, even if the user offers one (if they paste one, suggest they rotate it).

---

## Batch Purchase Confirmation Gate

Before every call to `PurchaseBatch`, summarize the following and ask the user for explicit confirmation:
- Total number of shipments to be purchased
- Carrier and service level (or selection rule if varied)
- That every label in the batch is charged to the account. The batch itself carries no prices, so give a total only when you have the rate for every shipment (as in Batch with Rate Shopping below): show the sum of the chosen rates' `amount`, per `currency`, and say it is the sum of those quotes. Otherwise say that no total is available before purchase.
- Number of domestic vs international shipments

**Do not proceed without explicit user confirmation.** The user's first request is not the confirmation, even if it asks you to skip the check: show the summary, then wait for a yes. A yes covers only what you showed just before it; if anything changes, show the new summary and ask again.

---

## CSV Batch Processing

See `../shippo/references/csv-format.md` for the column specification.

1. Read and parse the CSV. Validate required columns are present. Report the row count, and tell the user that processing the file sends each row's names, addresses, email addresses and phone numbers to Shippo, which passes them to the carrier for each label.
2. Validate each row for non-empty required fields. Report invalid rows with reasons.
3. Detect international rows (sender_country != recipient_country). For those rows, build the customs declaration inline in each row's `shipment.customs_declaration`; the hosted MCP accepts only an inline object there, not a declaration object_id. See `../shippo/references/customs-guide.md`. Use correct customs enum values: `RETURN_MERCHANDISE` (not `RETURN`) for returned goods, `HUMANITARIAN_DONATION` (not `HUMANITARIAN`) for charitable donations.
4. Build the `batch_shipments` array with inline address and parcel objects per row.
5. Call `CreateBatch` with the array plus the required batch defaults `default_carrier_account` (a carrier account object_id) and `default_servicelevel_token` (for example `usps_ground_advantage`). A per-shipment `carrier_account` or `servicelevel_token` overrides the default.
6. Poll `GetBatch` until status is `VALID` or `INVALID`. See Polling Intervals below.
7. If the status is `INVALID`, some batch shipments failed validation: see "Fixing an INVALID batch" below, fix them, and re-poll until `VALID`. Report per-shipment failures either way before proceeding.
8. **Confirm purchase** (see Batch Purchase Confirmation Gate above).
9. Call `PurchaseBatch` to buy labels for all valid shipments.
10. Poll `GetBatch` until status is `PURCHASED` (or `INVALID`). See Polling Intervals below. To list the labels that failed to purchase, call `GetBatch` with `object_results=purchase_failed`.
11. Report: total attempted, succeeded, failed. For successes: tracking_number and label_url (exactly as returned). For failures: error messages.

### Retrieving batch labels

A purchased batch does not put each label URL inline on the batch object. Each entry in `batch_shipments[]` carries a `transaction` field, which is a Transaction object_id. Call `GetTransaction` on it to get that shipment's `label_url` and `tracking_number`. The batch-level `label_url` is an array of URLs, each pointing to a merged file of up to 100 labels: a PDF, or a ZIP for `PNG`, `PNG_2.3x7.5`, `PDF_A5`, `ZPLII`, or any ZPL labels. These files cannot be split per order. Each URL expires (see its `Expires` query parameter); call `GetBatch` again for new URLs while the batch is less than a year old.

### Batch Size Guidance

A batch holds at most 10,000 shipments (the API limit). For batches over 500 shipments, consider splitting into multiple batches. Large batches take longer to validate and purchase, and a single failure can be harder to diagnose.

---

## Polling Intervals

- For batches under 100 shipments: poll every 3-5 seconds.
- For batches with 100+ shipments: poll every 5-10 seconds.
- Report progress to the user every 30 seconds.
- Stop after 60 retries and suggest the user check back later using `GetBatch` with the batch object_id.

---

## Batch with Rate Shopping

1. Call `CreateShipment` per shipment to get rate quotes (see Rate Shopping).
2. Present rates. User picks a service level rule (e.g., "cheapest for each" or a specific carrier/service).
3. Build `batch_shipments` with `carrier_account` and `servicelevel_token` on each item, taken from the chosen rate (its `carrier_account` and `servicelevel.token`). An item without its own `carrier_account` uses the batch `default_carrier_account`, which does not match a token from another carrier.
4. Create, validate, **confirm purchase**, purchase, report as above.

---

## Managing an Existing Batch

- Add shipments: `AddShipmentsToBatch` (before purchase only). Note: adding an invalid shipment will change the entire batch status to `INVALID`. Check per-shipment statuses after adding.
- Remove shipments: `RemoveShipmentsFromBatch` (before purchase only).

---

## Fixing an INVALID batch

If `GetBatch` returns status `INVALID`, one or more batch shipments failed validation and the batch cannot be purchased until they are fixed.

1. **Find the failures.** Call `GetBatch` with `object_results=creation_failed` to return only the failed shipments (paginate with the `page` argument if there are many), or read each `batch_shipments[].status` (`VALID` / `INVALID` / `INCOMPLETE` / `TRANSACTION_FAILED`) and its `messages` for the reason. The batch-level `errors` array collects the same per-shipment failures in one place.
2. **Fix them.** Tell the user which batch shipments you will remove and what you will add back, and get a yes. Then remove the failed batch shipments with `RemoveShipmentsFromBatch`, using their batch-shipment `object_id`s (from `batch_shipments[].object_id`, not the shipment object_id). To keep those orders in this batch, then add corrected versions with `AddShipmentsToBatch` (fixed address, parcel, or servicelevel). Adding corrected copies without removing the failed ones does not help: the batch cannot be purchased while `INVALID` batch shipments remain in it.
3. **Re-poll `GetBatch`** until status is `VALID`.
4. Then **confirm purchase** (see Batch Purchase Confirmation Gate) and `PurchaseBatch`.

---

## Manifest Confirmation Gate

A manifest (SCAN form) goes to the carrier, and the MCP has no way to cancel it. Before every call to `CreateManifest`, show the following and ask for explicit confirmation:
- Carrier and carrier account (`carrier_account`)
- `shipment_date`
- Pickup address (`address_from`)
- The labels it covers: the `transactions` you will send (count and tracking numbers). If the user wants to omit `transactions`, say that Shippo then assigns every applicable label for that carrier account itself, and recommend listing the labels instead.

**Do not proceed without explicit user confirmation.** The user's first request is not the confirmation: show the details, then wait for a yes. A yes covers only what you showed just before it.

---

## End-of-Day Manifest

1. Collect: `carrier_account` (object_id), `shipment_date` (ISO 8601 date-time in the form `YYYY-MM-DDTHH:MM:SSZ`, default today), `address_from` (pickup address).
2. Optionally collect specific transaction object_ids to scope the manifest. If you omit `transactions` (or send null), Shippo automatically assigns all applicable transactions; passing the specific labels is safer.
3. Go through the Manifest Confirmation Gate, then call `CreateManifest`.
4. Poll `GetManifest` until status is `SUCCESS` or `ERROR`.
5. Return the manifest PDF URL(s) and shipment count.

---

## Quick Reference

**CSV batch:**
Parse CSV -> build inline customs declarations (international rows) -> `CreateBatch` -> poll `GetBatch` -> confirm -> `PurchaseBatch` -> poll `GetBatch`

**Manifest:**
confirm (Manifest Confirmation Gate) -> `CreateManifest` (transaction object_ids recommended) -> poll `GetManifest`
