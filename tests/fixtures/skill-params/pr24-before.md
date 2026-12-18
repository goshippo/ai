<!--
Verbatim excerpt of skills/shippo/references/tool-reference.md as it was
before goshippo/ai#24 (AI-295). The hosted server rejected these snake_case
by-id names ("Missing required field(s)"); #24 corrected them to the exact
spellings (ShipmentId, CurrencyCode, Carrier, TrackingNumber,
CarrierAccountObjectId, redirect_uri, webhookId).
-->

### `GetShipment`
Retrieve a shipment by ID. Use to poll for rates after async creation.
- **Required:** `shipment_id` (string)

### `ListShipmentRatesByCurrencyCode`
Retrieve shipment rates filtered to a specific currency.
- **Required:** `shipment_id` (string), `currency_code` (string, ISO 4217 e.g., `USD`)
- **Optional:** `page` (integer), `results` (integer)

### `GetTrack`
Get current tracking status for a carrier + tracking number.
- **Required:** `carrier` (string, carrier token e.g., `usps`, `ups`, `fedex`, `dhl_express`), `tracking_number` (string)

### `InitiateOauth2Signin`
Connect a carrier account using OAuth 2.0.
- **Required:** `carrier_account_id` (string), `redirect_url` (string)

---

### `deleteWebhook`
Delete a webhook.
- **Required:** `webhook_id` (string)
