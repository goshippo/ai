---
name: rate-shopping
description: Compare multi-carrier shipping rates, find cheapest/fastest options, and get shipping recommendations via the Shippo API
---
<!--
  ⚠️  DO NOT EDIT. Auto-generated from skills/rate-shopping/SKILL.md by scripts/sync.js
  Edits here will be overwritten on the next sync.
  To change this content, edit the canonical source and re-run the sync script.
-->


# Rate Shopping and Comparison

If you need a Shippo tool and cannot find one (search for it first if your client loads tools on demand, and wait for a server that is still connecting), the Shippo MCP server is not connected in this session: help the user connect and sign in (in Claude Code, run `/mcp`, select the Shippo server and sign in in the browser; in the Claude apps, open Customize > Connectors and connect Shippo) instead of trying another way to reach Shippo. Never ask for a Shippo API token. Never answer a question about the user's Shippo data (rates, tracking status, labels, addresses) from a web search or from memory while the tools are missing: say that Shippo could not be reached.

The operation names in this skill (such as `CreateShipment`) are not tools you call directly. Run an operation by passing its exact name to `shippo_read_execute_tool` (reads) or `shippo_write_execute_tool` (writes), and get its arguments from `shippo_describe_tool` with the same name. When you know the name, use it as it is written here: a keyword search with `shippo_list_tools` returns only the operations whose text matches the words, not everything Shippo offers.

## Get Rates for a Shipment

To compare carrier rates for a package, always use `CreateShipment` as below. `CreateLiveRate` is a different feature: see Checkout Rates.

1. Collect: origin address, destination address, parcel (length, width, height, distance_unit, weight, mass_unit). All dimension and weight values must be **strings** (e.g., `"10"` not `10`).
2. Validate both addresses with `ValidateAddress` (see Address Validation). A quote only for comparison can skip this, but validate both before buying a label from these rates.
3. Call `CreateShipment` with `address_from`, `address_to` (as inline address objects using v1 field names -- `street1`, `city`, `state`, `zip`, `country` -- not object IDs), and `parcels`.
4. The response `rates` array contains available options. Present a table: carrier, service level, price, estimated days.
5. Note: the same carrier may return duplicate rates from multiple carrier accounts. Present the best rate per carrier/service combination.
6. Each rate carries an `object_id`. To buy a label, pass the chosen rate's `object_id` to the purchase flow (see Label Purchase); you do not re-send the address or parcel.

---

## Rate Expiration

Rates expire after 7 days. If a user tries to purchase a rate that was retrieved more than 7 days ago, create a new shipment to get fresh rates. The new price or service can differ from what the user approved, so show the new rate and confirm the purchase again (see Label Purchase).

---

## Filter by Speed

Map user requests: "overnight" = estimated_days 1, "2-day" = estimated_days <= 2, "within N days" = estimated_days <= N. Filter the rates array accordingly. If nothing matches, show the fastest available option.

---

## International Rates

For international shipments, a quote and a label need different things. To quote, call `CreateShipment` right away without a customs declaration: most carriers return rates, but if a carrier the user would expect is missing, it may need the customs details to quote, so say that its rates may follow once the customs details are confirmed. Never give a price from general knowledge instead of calling Shippo. Before buying, or to add that carrier's rates, create the shipment again with a customs declaration inline (see `../shippo/references/customs-guide.md`). The declaration must carry `certify: true` and `certify_signer`, the full name of the person certifying it: use the name the user gives, and never invent one or copy an example name. Shippo refuses a declaration with `certify: false`, and a declaration without `certify` is refused too. So before that call, confirm with the user that the customs details are accurate and whose name certifies them, then send `certify: true` with that name. Never send `certify: false`. Each item's `origin_country` is where the item was made, not the country it ships from: if the user has not said, ask, and do not assume the ship-from country. Some carriers also require a phone number on the destination address for international rate retrieval.

---

## Checkout Rates (Line Items)

Use `CreateLiveRate` only when the user is setting up or testing the shipping prices their own online store shows at checkout. Never use it to get, compare or quote rates for a package: that is `CreateShipment`. It returns one price per shipping option (service group) set up on the account, and nothing a label can be bought from. It fails on an account with no shipping option: check with `ListServiceGroups` first. Send `address_to`, at least one entry in `line_items` (each with `quantity`, `total_price`, `currency`, `weight` and `weight_unit`; price and weight as text such as `"1.5"`, quantity as a whole number), and a `parcel` with its dimensions and weight as text unless `GetDefaultParcelTemplate` shows a default. If the call fails with a generic error, do not retry it: check those three things.

---

## Rates in a Specific Currency

Call `ListShipmentRatesByCurrencyCode` with the preferred ISO currency code (USD, EUR, GBP, CAD, etc.).

---

## Recommendation

Read each rate's `attributes` array: it already marks the cheapest, fastest, and best-value options across the shipment (`CHEAPEST`, `FASTEST`, `BESTVALUE`). Sort the rates array by `amount` or `estimated_days` yourself only when the user's criteria differ, for example a delivery deadline or one rate per carrier. State the trade-off: "Option A is $X cheaper but takes Y more days than Option B."

---

## Troubleshooting: No Rates

- Verify both addresses passed validation (most common cause).
- Confirm parcel dimensions are reasonable (not zero, not exceeding carrier limits).
- Shippo provides managed carrier accounts by default for major carriers. If no rates are returned, the issue is more likely address validation, unsupported route, or parcel dimensions -- not missing carrier accounts. You can verify with `ListCarrierAccounts` if needed.
- Rates expire after 7 days. If stale, create a new shipment to get fresh rates, and confirm the new rate with the user before buying.

---

## Quick Reference

**Get rates:**
`ValidateAddress` (x2) -> `CreateShipment` (with inline addresses) -> read `rates` array
