---
name: address-validation
description: Validate, parse, and standardize shipping addresses via the Shippo API
---
<!--
  ⚠️  DO NOT EDIT. Auto-generated from skills/address-validation/SKILL.md by scripts/sync.js
  Edits here will be overwritten on the next sync.
  To change this content, edit the canonical source and re-run the sync script.
-->


# Address Validation

If you need a Shippo tool and cannot find one (search for it first if your client loads tools on demand, and wait for a server that is still connecting), the Shippo MCP server is not connected in this session: help the user connect and sign in (in Claude Code, run `/mcp`, select the Shippo server and sign in in the browser; in the Claude apps, open Customize > Connectors and connect Shippo) instead of trying another way to reach Shippo. Never ask for a Shippo API token. Never answer a question about the user's Shippo data (rates, tracking status, labels, addresses) from a web search or from memory while the tools are missing: say that Shippo could not be reached.

The operation names in this skill (such as `ValidateAddress`) are not tools you call directly. Run an operation by passing its exact name to `shippo_read_execute_tool` (reads) or `shippo_write_execute_tool` (writes), and get its arguments from `shippo_describe_tool` with the same name. When you know the name, use it as it is written here: a keyword search with `shippo_list_tools` returns only the operations whose text matches the words, not everything Shippo offers.

## Address Field Format

The Shippo API uses **v1 field names** for address components in most endpoints (including `CreateShipment`). Always use:

| Field | Description | Example |
|---|---|---|
| `name` | Full name | `Jane Smith` |
| `street1` | Street address line 1 | `731 Market St` |
| `street2` | Street address line 2 (optional) | `Suite 200` |
| `city` | City | `San Francisco` |
| `state` | State or province | `CA` |
| `zip` | Postal code | `94103` |
| `country` | ISO 3166-1 alpha-2 country code | `US` |
| `email` | Email (USPS requires it on the sender for label purchase) | `jane@example.com` |
| `phone` | Phone (USPS requires it on the sender; international shipments need it on sender and recipient) | `+1-555-123-4567` |

Note: `CreateAddress` and `ValidateAddress` take the v2 field names (`address_line_1`, `address_line_2`, `city_locality`, `state_province`, `postal_code`, `country_code`, and `organization` for company). `CreateAddress` also requires `name`. When passing addresses inline to `CreateShipment`, you must use the v1 names above.

---

## Validate a Structured Address

1. Collect at minimum: `address_line_1`, `city_locality`, `state_province`, `postal_code`, `country_code` (ISO 3166-1 alpha-2). These are the v2 names `ValidateAddress` and `CreateAddress` take.
2. Optional: call `CreateAddress` only if the user wants the address saved to their address book. It also requires `name`, and the address book holds at most 3,000 addresses. Validation does not need it.
3. Call `ValidateAddress` with the address fields to get validation results. Note: this endpoint takes address fields as query parameters, not an object ID.
4. Check `analysis.validation_result.value` in the response. Values: `"valid"`, `"invalid"`, or `"partially_valid"` (address found with corrections applied). Check `analysis.validation_result.reasons` for details.
5. Report the standardized address back. Highlight any corrected fields (listed in `changed_attributes`). Note `analysis.address_type` (`"residential"`, `"commercial"`, `"po_box"`, `"military"`, or `"unknown"`); residential classification affects carrier surcharges.
6. If invalid: relay the reason descriptions. If the API returns a `recommended_address`, present it to the user.
7. If `partially_valid`: show what was corrected and ask the user to confirm the corrections are acceptable.

---

## Parse a Freeform Address

1. Call `ParseAddress` with the raw string (e.g., "123 Main St, Springfield IL 62704").
2. Review the structured output for completeness. The parse response uses v2 field names: `address_line_1`, `city_locality`, `state_province`, `postal_code`, `country_code`.
3. Check `country_code` in the parse response. The parser fills it when the input string includes a country (for example `US`). If it is missing or null, ask the user for the country before proceeding; do not guess.
4. Validate the parsed fields with `ValidateAddress` (follow the structured address workflow above from step 3). To also save the address with `CreateAddress`, ask for the name first: `ParseAddress` does not return `name`, and `CreateAddress` requires it.

---

## International Addresses

- Always require the country (`country_code` for `CreateAddress` and `ValidateAddress`, `country` for inline shipment addresses). Do not guess.
- Pass non-Latin characters as-is; the API handles encoding.
- Validation depth varies by country. US, CA, GB, AU, and major EU countries have deep validation. Others may only confirm structural completeness. Inform the user of this limitation.

---

## Bulk Address Validation

There is no batch validation endpoint. Validation can carry a per-address cost at volume, so confirm the volume with the user first, then call `ValidateAddress` once per address. Track results (row number, `analysis.validation_result.value`, `analysis.changed_attributes`, errors, `analysis.address_type`) and report a summary when done. Do not use `CreateAddress` for this: it only stores the address, returns no validation result, and the address book holds at most 3,000 addresses. For 50+ addresses, set expectations about processing time and provide progress updates.

---

## Re-validate an Existing Address

Call `ValidateAddress` with the address fields. This endpoint validates by address fields, not by object ID.

---

## Duplicate Addresses

If `CreateAddress` returns a "Duplicate address" error, the address already exists in the account. Retrieve it via `ListAddresses` or proceed directly to validation.

---

## Quick Reference

**Validate an address:**
`ValidateAddress` (validates by fields); add `CreateAddress` only to save the address (needs `name`)

**Parse then validate:**
`ParseAddress` -> check `country_code` (ask if missing) -> `ValidateAddress` (add `CreateAddress` only to save, after asking for `name`)
