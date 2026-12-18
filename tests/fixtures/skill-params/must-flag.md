<!--
Constructed cases the check must flag. Each line or example holds one or two
wrong names next to right ones.
-->

## Nested fields in prose

Call `CreateShipment` with `extra.is_returns` to make it a return label.

Call `CreateShipment` with `parcels[].lenght` and `parcels[].width`.

Call `CreateTransaction` with `rate.object_id`.

- **Signature confirmation**: set `signature_confirmations` on the shipment's `extra` field.

## Nested fields in examples

### Shipment example (for CreateShipment)

```json
{
  "address_from": {
    "name": "Jane Smith",
    "street_1": "731 Market St",
    "city": "San Francisco",
    "state": "CA",
    "zip": "94103",
    "country": "US"
  },
  "address_to": { ... },
  "parcels": [
    { "length": "10", "width": "8", "height": "4", "distance_unit": "in", "weight": "2", "mass_units": "lb" }
  ]
}
```

### Address example (for CreateShipment)

```json
{
  "name": "Jane Smith",
  "street1": "731 Market St",
  "city": "San Francisco",
  "state": "CA",
  "zipcode": "94103",
  "country": "US"
}
```

## Step 1: Build Customs Items

Build one inline item object per item. The fields are the same ones `CreateCustomsItem` takes.

### Example

```json
{
  "description": "Cotton t-shirt",
  "quantity": 3,
  "net_wieght": "0.9",
  "mass_unit": "lb",
  "value_amount": "45.00",
  "value_currency": "USD",
  "origin_country": "US"
}
```

## Response fields used as inputs

Call `CreateTransaction` with `rate` and `tracking_number`.

Call `GetShipment` with `ShipmentId` and `rates`.

## From goshippo/ai#56: paging a list that takes no parameters, and the two label-format names

Call `ListRefunds` with `page` and `results` to find the refund.

Call `CreateBatch` with `label_file_type`.

Call `CreateTransaction` with `label_filetype`.
