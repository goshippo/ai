<!--
The same entries as pr24-before.md and pr40-before.md, as corrected by
goshippo/ai#24 and #40 and current on main (copied from
skills/shippo/references/tool-reference.md and skills/tracking/SKILL.md).
The check must find nothing here.
-->

### `CreateAddress`
Store a new address in the address book using v2 field names. The response is the stored record (`id`, `address`, `created_at`, `updated_at`), not validation results; call `ValidateAddress` to validate.
- **Required:** `name` (string), `address_line_1` (string), `country_code` (string, ISO 3166-1 alpha-2)
- **Optional:** `address_line_2` (string), `city_locality` (string), `state_province` (string), `postal_code` (string), `phone` (string), `email` (string), `organization` (string), `address_type` (string: `unknown`, `residential`, `commercial`, `po_box`, `military`)

### `ParseAddress`
Parse a freeform address string into structured components. Returns v2 field names (`address_line_1`, `address_line_2`, `city_locality`, `state_province`, `postal_code`, `country_code`, plus `phone` and `email`).
- **Required:** `address` (string, freeform address text)

### `ListAddresses`
List all stored addresses. Supports pagination.
- **Optional:** `search` (string), `offset` (integer, default 0), `limit` (integer, default 30)

### `GetShipment`
Retrieve a shipment by ID. Use to poll for rates after async creation.
- **Required:** `ShipmentId` (string)

### `ListShipmentRatesByCurrencyCode`
Retrieve shipment rates filtered to a specific currency.
- **Required:** `ShipmentId` (string), `CurrencyCode` (string, ISO 4217 e.g., `USD`)
- **Optional:** `page` (integer), `results` (integer)

### `CreateLiveRate`
Generate live rates for a checkout flow with line items and address.
- **Required:** `address_to` (object), `line_items` (array)
- **Optional:** `address_from` (object), `parcel` (inline parcel object)

### `GetTrack`
Get current tracking status for a carrier + tracking number.
- **Required:** `Carrier` (string, carrier token e.g., `usps`, `ups`, `fedex`, `dhl_express`), `TrackingNumber` (string)

### `CreateBatch`
Create a new batch of shipments. **Async:** returns immediately with status `VALIDATING`; poll via `GetBatch` until status is `VALID` or `INVALID`.
- **Required:** `default_carrier_account` (string, carrier account ID), `default_servicelevel_token` (string), `batch_shipments` (array of batch shipment objects)
- **Optional:** `label_filetype` (string), `metadata` (string)
- **Each batch shipment object requires:** `shipment` (object with `address_from`, `address_to`, `parcels`, and optionally `customs_declaration`)
- **Each batch shipment object optionally takes:** `carrier_account` (string) and `servicelevel_token` (string), which override the batch defaults, and `metadata` (string; set it to map each label back to its order)

### `RemoveShipmentsFromBatch`
Remove shipments from an existing batch (before purchase only). Write: confirm with the user first.
- **Required:** `BatchId` (string), `body` (raw JSON array of batch-shipment object_id strings from `batch_shipments[].object_id`, not shipment object_ids)

### `CreateUserParcelTemplate`
Create a new user parcel template.
- **Required (custom template):** `name` (string), `length` (string), `width` (string), `height` (string), `distance_unit` (string: `cm`, `in`, `ft`, `m`, `mm`, `yd`)
- **Or (carrier template):** `template` (string, carrier parcel template token) in place of `name`, the dimensions and `distance_unit`
- **Optional:** `weight` (string), `weight_unit` (string: `g`, `kg`, `lb`, `oz`)

### `InitiateOauth2Signin`
Connect a carrier account using OAuth 2.0.
- **Required:** `CarrierAccountObjectId` (string), `redirect_uri` (string)
- **Optional:** `state` (string, a random value echoed back to guard against CSRF)

### `ListRefunds`
List all refunds. No parameters.

### `CreatePickup`
Schedule a carrier pickup. Write: confirm the details with the user first.
- **Required:** `carrier_account` (string), `location` (object with address and building info), `transactions` (array of transaction IDs), `requested_start_time` (string, ISO 8601), `requested_end_time` (string, ISO 8601)
- **Optional:** `metadata` (string)

### `deleteWebhook`
Delete a webhook. Write: confirm with the user first; notifications from this webhook stop.
- **Required:** `webhookId` (string)

## Track a Shipment

2. Tracking a label bought through Shippo is free, but tracking a package bought outside Shippo is billable. Unless the number is from a label bought through Shippo (for example from `ListTransactions`, or the user says so), tell the user this (do not quote an amount) and get their go-ahead first. Then call `GetTrack` with `Carrier` and `TrackingNumber` (exact casing; both are required).
