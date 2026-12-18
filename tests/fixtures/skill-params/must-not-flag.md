<!--
Text the check must not flag: response fields, values, descriptions, other
operations' fields and examples it cannot tie to one operation. Most lines
follow phrasings used in skills/ on main.
-->

### `CreateTransaction`
Purchase a shipping label from an existing rate. **Async:** returns immediately with status `QUEUED`; poll via `GetTransaction` until status is `SUCCESS` or `ERROR`.
- **Required:** `rate` (string, rate object_id)
- **Optional:** `label_file_type` (string, e.g., `PDF_4x6`, `PNG`, `ZPLII`), `async` (boolean, default true), `order` (string, order object_id: if tracking emails are on, Shippo emails the shipment's `address_to`)
- **Response includes:** `label_url`, `tracking_number`, `tracking_url_provider` when status is `SUCCESS`

### `GetBatch`
- **Required:** `BatchId` (string)
- **Optional:** `object_results` (string) filters `batch_shipments` by per-shipment result -- e.g. `creation_failed`, `purchase_failed` -- to pull just the failed shipments. `page` (integer) and `results` (integer) page through `batch_shipments`.

### `CreateServiceGroup`
- **Required:** `name` (string), `description` (string), `type` (string: `LIVE_RATE`, `FLAT_RATE`, `FREE_SHIPPING`), `service_levels` (array)
- **Conditionally required:** `flat_rate` and `flat_rate_currency` for `FLAT_RATE` and `LIVE_RATE`
- **Each `service_levels` entry:** `service_level_token` and `account_object_id`, taken from `ListCarrierAccounts` with `service_levels` set to true.

### `CreateParcel`
- **Required:** `weight` (string), `mass_unit` (string: `lb`, `kg`, `g`, `oz`), plus EITHER `length`, `width`, `height` (strings) with `distance_unit` (string: `in`, `cm`) OR a carrier `template` (string, carrier parcel template token)

## Prose

- `GetTransaction`: label creation time (`object_created`), `tracking_number`, `status`, `eta`
- Call `GetRate` (`RateId`) for the carrier, and `GetShipment` (`ShipmentId` set to the rate's `shipment`) for the addresses.
- Check with `ListTransactions` with `rate` set to the rate you tried to buy (a failed `CreateTransaction` returns no transaction ID), `GetTransaction` for `CreateRefund`.
- Call `CreateShipment` with `address_from`, `address_to` (as inline address objects using v1 field names -- `street1`, `city`, `state`, `zip`, `country` -- not object IDs), and `parcels`.
- Poll `GetBatch` with the batch object_id and read `batch_shipments[].status`.
- Call `GetTransaction` again (`REFUNDPENDING` or `REFUNDED` means it does).
- Remove: `RemoveShipmentsFromBatch` with the failed batch-shipment `object_id`s.
- Call `CreateCarrierAccount` with `parameters.any_carrier_specific_key` (the carrier's own fields).
- Call `GetBatch` with `object_results=purchase_failed`, then `ListTransactions` with `object_status: SUCCESS`.
- Set `saturday_delivery` to `true` in the shipment's `extra` field.

## Examples

Example `ParseAddress` response:

```json
{ "address_line_1": "731 Market St", "country_code": "US", "confidence": "high" }
```

Pass the same address to `ValidateAddress` or `CreateAddress`:

```json
{ "address_line_1": "731 Market St", "bogus_field": "x" }
```

When calling `CreateShipment`, map the columns like this:

```
sender_street -> address_from.street1
```
