<!--
Verbatim excerpts as they were before goshippo/ai#40 (AI-739): entries from
skills/shippo/references/tool-reference.md and step 2 of
skills/tracking/SKILL.md. Each names a field the live input schema does not
have; #40 corrected them against `shippo_describe_tool`.
-->

### `CreateAddress` (preferred)
Create and validate a new address using v2 field names. Returns validation results.
- **Required:** `name` (string), `address_line_1` (string), `city_locality` (string), `country_code` (string, ISO 3166-1 alpha-2)
- **Optional:** `address_line_2` (string), `address_line_3` (string), `state_province` (string), `postal_code` (string), `phone` (string), `email` (string), `company` (string), `is_residential` (boolean)

### `ParseAddress`
Parse a freeform address string into structured components. Returns v2 field names (no country).
- **Required:** `address_string` (string, freeform address text)

### `ListAddresses`
List all stored addresses. Supports pagination.
- **Optional:** `page` (integer), `results` (integer, page size)

### `CreateLiveRate`
Generate live rates for a checkout flow with line items and address.
- **Required:** `address_to` (object), `line_items` (array), `parcel` (object or template)
- **Optional:** `address_from` (object), `carrier_accounts` (array)

### `CreateBatch`
Create a new batch of shipments. **Async:** returns immediately with status `VALIDATING`; poll via `GetBatch` until status is `VALID` or `INVALID`.
- **Required:** `default_carrier_account` (string, carrier account ID), `default_servicelevel_token` (string), `batch_shipments` (array of batch shipment objects)
- **Optional:** `label_filetype` (string), `metadata` (string), `label_size` (string)
- **Each batch shipment object requires:** `shipment` (object with `address_from`, `address_to`, `parcels`, and optionally `customs_declaration`)

### `RemoveShipmentsFromBatch`
Remove shipments from an existing batch (before purchase only).
- **Required:** `BatchId` (string), `shipment_ids` (array of string IDs, in the request body)

### `CreateUserParcelTemplate`
Create a new user parcel template.
- **Required:** `name` (string), `length` (string), `width` (string), `height` (string), `distance_unit` (string), `weight` (string), `mass_unit` (string)
- **Optional:** `template` (string)

### `ListRefunds`
List all refunds. Supports pagination.
- **Optional:** `page` (integer), `results` (integer)

### `CreatePickup`
Schedule a carrier pickup.
- **Required:** `carrier_account` (string), `location` (object with address and building info), `transactions` (array of transaction IDs), `requested_start_time` (string, ISO 8601), `requested_end_time` (string, ISO 8601)
- **Optional:** `is_test` (boolean)

## Track a Shipment

1. Determine carrier and tracking number.
2. Call `GetTrack` with `carrier` and `tracking_number`.
