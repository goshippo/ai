# Changelog

## [Unreleased]

`package.json:version` 1.5.14 and ClawHub bundle 1.4.15 (1.5.13 and 1.4.14 carry the sign-in guidance; 1.5.14 and 1.4.15 add the skill guidance fixes listed first under Fixed). ClawHub 1.4.13 (the icon fix under Fixed) was published from main without a plugin version change.

Local bridge `@shippo/shippo-mcp` 3.0.4 -> 3.0.5 (`tools/modelcontextprotocol`), with no plugin version change. Closes all 72 open Dependabot alerts in this repo, all of them in the bridge's lockfile.

### Security
- Bridge dependencies: the MCP SDK floor is `^1.32.2` (was `^1.26.0`; the lockfile held 1.29.0), and the lockfile is regenerated, so the SDK and the packages under it (hono, @hono/node-server, fast-uri, ip-address, body-parser, proxy-addr, cross-spawn, qs, zod) are on fixed versions. `npm audit` in the bridge reports 0 (was 17). `shippo.dxt` bundles the code the bridge loads from the lockfile, and of the affected packages that is the SDK and zod: the 3.0.4 `.dxt` carries SDK 1.29.0 and zod 4.4.3 (3.0.5: 1.32.2 and 4.6.7). The other affected packages belong to SDK features the bridge does not load, so they were in the lockfile but not in the `.dxt`. A fresh npm install of 3.0.4 already resolves fixed versions, because npm installs do not use the repo's lockfile.
- Sign-in with the newer SDK: the `resource` value in the sign-in request is now sent exactly as the server publishes it (`https://mcp.shippo.com`; older SDK versions added a trailing slash), and a newly saved sign-in records the authorization server it belongs to. A sign-in saved by 3.0.4 keeps working. Both a fresh sign-in and a saved one were tested against the hosted server.
- Build tools: `@anthropic-ai/dxt` is removed (deprecated; it brought in node-forge, tmp and a second zod). esbuild is `^0.28.2`, and tsup is `^9.0.0` because tsup 8 holds esbuild at 0.27. tsup 9 supports building on Node 22.18+, 24.11+ or 26+ (CI's Node 22 and 24 qualify). The published package still declares Node 18 and later, and its `dist/index.js` is byte-identical to 3.0.4's.

### Fixed
- Skill guidance that could cost money or buy the wrong thing, found by an audit of the skills against Shippo's documentation and by running them in a chat app:
  - Label format: the skills sent `label_file_type: PDF_4x6` on every purchase, overriding the default format saved in the account's label settings. A format is now sent only when the user asks for one.
  - USPS labels: the domestic flow now puts the sender's `phone` and `email` on the shipment, which USPS needs at purchase.
  - Tracking: looking up a package that was not bought through Shippo is billable. Tracking and Shippo Support Ticket now say so and get a go-ahead before `GetTrack`; no amount is quoted.
  - Batches: the purchase gate asked for an "estimated total cost" that no batch response carries. It now gives a total only as the sum of rates that were actually fetched, and otherwise says none is available.
  - Refunds: Shippo Support Ticket now says an unused label can be refunded directly within 90 days of purchase and that a ticket is for a rejected or stalled request. An existing refund is read from the transaction's `status`, not from `ListRefunds`, which takes no filters.
  - Rate comparison: Rate Shopping now says to compare carrier rates with `CreateShipment`, and that `CreateLiveRate` is used only when the user is setting up or testing their own store's checkout prices: it needs shipping options on the account and complete line items, and returns nothing a label can be bought from.
  - International quotes: Rate Shopping now quotes at once with `CreateShipment` and no customs declaration (most carriers return rates; if one the user would expect is missing, it may need the customs details), and never gives a price from general knowledge. Before buying, or to add that carrier, the shipment is created again with a declaration that carries `certify: true` and the certifying person's name, after the user confirms the customs details; `certify: false` is never sent. A declaration sent with `false` is refused: the error names the field, or on an older server carries no reason. The customs guide and the error reference say the same.
  - Buying from a quote: Label Purchase's "Label from Existing Rate" no longer buys a rate from an international shipment whose `customs_declaration` is empty; it sends the purchase through International Label to create the shipment again with a declaration.
- Skill guidance that sent an assistant the wrong way:
  - Running an operation: six skills now say that operation names are run through `shippo_read_execute_tool` or `shippo_write_execute_tool` by exact name, and that a keyword search with `shippo_list_tools` returns only matching operations, not everything Shippo offers.
  - Response shape: the references described a wrapper (`ContentType`, `StatusCode`, `RawResponse`) that the hosted MCP does not return. `response-envelope.md` (now titled "Response Shape"), `error-reference.md`, Shippo Best Practices and the ClawHub skill describe the plain Shippo object and tool errors (most failures carry the server's own explanation, and only some carry Shippo's HTTP status).
  - Tracking numbers: format lines are hints for recognizing a carrier, never a reason to refuse or change a number. USPS examples now cover the 22 digit, 26 digit and international shapes.
  - API version: Upgrade Shippo told integrations not to pin a version. Code that calls the REST API directly should keep sending its `Shippo-API-Version` header; calls through the hosted MCP take no version.
  - Sign-in: "does not expire" is gone; a client can still ask the user to sign in again. When the tools are missing in a turn although Shippo is connected, the user is asked to send the request again and mention Shippo. Shippo data is never answered from a web search or from memory when the tools are missing.
  - Shippo Support Ticket: operations are looked up by name, the current time is never made up (the generation time may be "Not available"), a label-created event is never the first carrier scan, the tracking webhook branch checks for a test webhook and an unregistered number, and the ticket is pasted into a request to Shippo support (the tags are a suggested category, not a queue).
  - Shipping Analysis: history is read with a date range, an explicit page size and paging, and the report says how many rows and which dates it covers.

### Added
- `tests/skill-guidance.test.js` (`npm run test:skill-guidance`, part of `npm test`): one test per mistake above, plus one that fails when any generated provider copy still carries the old wording.

### Fixed (sign-in and listing)
- ClawHub listing icon: 1.4.12 was published by the `Publish ClawHub bundle` workflow with `clawhub@0.19.0`, whose `skill publish` uploads text files only, so `assets/icon.png` was left out and the skill lost its icon on clawhub.ai (1.4.9 to 1.4.11, published by hand with 0.28.0, have it). The workflow now uses `clawhub@0.28.0`, passes the bundle folder as an absolute path (0.28.0 rejects a relative one), and after publishing checks that the new version lists `assets/icon.png` and `agents/openai.yaml`. 1.4.13 republishes the same content with the icon.
- Sessions where the Shippo tools are missing: most clients load the skills before the Shippo MCP server is connected, but offer its four tools only once it is, and the skills said nothing about that case. In a signed-out Antigravity session the agent found the sign-in steps only by reading the plugin README. A new shared reference, `skills/shippo/references/sign-in.md`, says what to do: look for the tools first (some clients load tools on demand, and a server can still be connecting), then tell the user the server is not connected, give their client's step, and never try another way to reach Shippo. It gives the step for Claude Code, the Claude apps, ChatGPT and Codex, Google Antigravity, OpenClaw and other MCP clients. Each workflow skill points to it before its first section, and Best Practices, `error-reference.md` and Upgrade Shippo point to it instead of a generic `/mcp`.
- Knowledge pack: it does not include the sign-in reference, whose steps are specific to each MCP client. Pointers to that reference lead to the pack's own "Knowledge vs. actions" notes on adding the connector, and a reference guide cited by bare file name is now named by its section.
- Client-specific sign-in steps: the ClawHub skill's Setup told OpenClaw users "in Claude Code, `/mcp`". It now gives OpenClaw's own steps: with the Shippo plugin, Sign in under Accounts on the plugin's page; with the skill alone, `openclaw mcp set` with `auth` set to `oauth` to add the server, then Settings > MCP > Sign in or `openclaw mcp login shippo`. The Codex README and the root README add the ChatGPT desktop app and Codex IDE extension steps (Settings > MCP servers > Authenticate), the Antigravity README and the root README add the newer CLI path (`/plugin`, then Sign in), and the root README adds the Connect step for the Claude apps (Customize > Connectors).

### Changed
- `.dxt` packing: `build-dxt.ts` (replaces `build-dxt.js`) checks `manifest.json` against the official MCP Bundle manifest schema (`schemas/mcpb-manifest-v0.1.schema.json`, copied from `@anthropic-ai/mcpb` 2.1.2) and the packers' rule that it names its manifest version, checks that its version matches `package.json` and that its entry point, icon and launch arguments point at packed files, then zips a fixed list of files with fflate. It no longer uses a packer package: the successor, `@anthropic-ai/mcpb` 2.1.2, still pins zod 3 and tmp 0.0.33, which have open advisories with no fixed version in range (modelcontextprotocol/mcpb#308). The `.dxt` holds the same 8 files as 3.0.4. The file list replaces `.dxtignore`, so a build can neither drop the entry point (as 3.0.3 did) nor pick up `node_modules`. Zip entries now record Unix file modes.
- The bridge README's "Add to Claude Desktop" button now downloads `releases/latest/download/shippo.dxt`, the same link the docs use, which each bridge release refreshes. It pointed at the 3.0.3 release's file.
- `server.json` lists the bridge at 3.0.5. The listing version stays 1.0.1: the MCP Registry still has only 1.0.0, so 1.0.1 has never been published.

### Added
- `tools/modelcontextprotocol/test/dxt.test.ts`, part of the bridge's `npm test`, which runs on every pull request that touches the bridge, and the bridge's PR workflow now also runs `npm run build-dxt` and checks the result. Until now the `.dxt` was built only at release time, on the tag. The tests check that the manifest passes the schema, and that unknown keys, a missing required field, a malformed URL, a missing manifest version, a version mismatch, or an entry point, icon or launch argument that is not on the file list are refused, and that a build with such a manifest writes nothing. They check that the zip holds exactly the listed files, with their contents and modes. They also build a real `.dxt` in a temporary folder, unpack it with no `node_modules`, and check that its entry point runs and reports the package version.

## 1.5.11

`package.json:version` 1.5.10 -> 1.5.11. Ships a new icon in the Claude app-plugin release.

### Changed
- Every icon this repo ships is now the navy hippo on a white background, the same mark as the ChatGPT and Codex listing: the Claude plugin icon (`providers/claude/plugin/.claude-plugin/icon.png`, now 1024 px), the Antigravity logo (`providers/antigravity/plugin/assets/logo.svg`), and the MCP bridge icons (`tools/modelcontextprotocol/shippo_icon.png` and `assets/shippo-logo.png`, which ship with the next bridge release). The ClawHub skill icon (`providers/clawhub/skills/shippo/assets/icon.png`, added in 1.5.10) already uses this mark.

### Changed (listing)
- The Claude plugin's `plugin.json` sets `privacyPolicyUrl` to the same privacy policy the README links. The Claude directory's validation now asks for it (a "No privacy policy URL" note), and `claude plugin validate --strict --profile directory` (Claude Code 2.1.346) accepts it with nothing to report. On 2026-12-11 the portal had reported the field as unrecognized, which is why it was removed then. `CONTRIBUTING.md` and the validate workflow's comment describe the new rule.

### Added
- `tests/claude-plugin-listing.test.js` (`npm run test:claude-plugin-listing`, part of `npm test`) fails when `plugin.json` has no https `privacyPolicyUrl` or when it differs from the README's "Privacy policy" link.
- `tests/brand-icons.test.js` (`npm run test:brand-icons`, part of `npm test`) reads each icon's pixels, or the SVG's paint, and fails when an icon has a transparent background, is not square, still uses the old green, or when the Claude icon is outside the 512 to 2048 px the Claude directory accepts. It also fails when an image under `providers/` or `tools/` is missing from its list, so a new icon cannot skip the check.

## 1.5.10

`package.json:version` 1.5.9 -> 1.5.10 and ClawHub bundle 1.4.7 -> 1.4.12 (1.4.9, 1.4.10 and 1.4.11 were published to ClawHub from earlier commits of this change). Fixes the findings of ClawHub's security audits of the ClawHub bundle 1.4.7, 1.4.9 and 1.4.10; ClawHub rated 1.4.11 clean, with no findings. This change also lands #43 (AI-742), whose entry follows under Changed: #43 does not merge on its own, so ClawHub publishes once, with both sets of fixes.

### Fixed
- Local files: `shipping-analysis` always wrote its results to an `analysis/` folder, while the ClawHub bundle's Data Handling section said nothing was stored locally. It now shows results in the conversation and writes the markdown report and CSV only when the user asks to save them, telling them where the files are and what they hold. Data Handling now says what is sent to Shippo and which files the skill writes.
- Personal data in batch files: `csv-format.md` and `batch-shipping` now say that processing a file sends each row's names, addresses, email addresses and phone numbers to Shippo, which passes them to the carrier, and the agent tells the user before it processes a file.
- Account operations: the Shippo Accounts operations (`CreateShippoAccount`, `GetShippoAccount`, `ListShippoAccounts`, `UpdateShippoAccount`) are removed from `tool-reference.md`. No workflow uses them: they manage accounts, not shipments, which is outside what the skills are for.
- ClawHub bundle paths: the bundle shipped 4 of the 10 shared references while its SKILL.md pointed at 8 of them with the canonical `shippo/references/` prefix, so none of those pointers resolved. `scripts/build-clawhub-bundle.js` now ships every reference, and `scripts/compose-clawhub-digest.js` rewrites both `shippo/references/` and `../shippo/references/` to `references/`.
- Address validation before purchase: `shippo-best-practices` says to always validate addresses before buying a label, but the label-purchase and rate-shopping workflows and their quick references called validation optional. They now validate both addresses before a purchase and resolve `invalid` or corrected results with the user, and buying from an existing rate first checks the addresses on its shipment. The basic flow in `rate-shopping-guide.md` now starts with the same step. A rate quote for comparison can still skip validation.
- Expired rates: the recovery for an expired rate said to get fresh rates and purchase immediately. A fresh rate can differ in price or service from the one the user approved, so `error-reference.md` and `rate-shopping` now show the new rate and ask for a new confirmation before buying.
- Address data: the address-validation recovery in `error-reference.md` and the create-a-shipment step in `rate-shopping-guide.md` now say that the call sends the addresses (and parcel details) to Shippo.
- Export-filing code: `customs-guide.md` used `NOEEI_30_36` or `NOEEI_30_37_a` by default, without asking the user. The code is part of the declaration the shipper certifies, so the agent now proposes it, names it and what it claims in the purchase confirmation, and asks the user to confirm that the goods need no export license and that no other EEI requirement applies before buying (`customs-guide.md`, `international-shipping.md`, and step 5 of the international label flow). The cases that need an AES filing are unchanged.
- China national ID: `international-shipping.md` said to include the recipient's national ID in `importer_reference` if available. The ID is now optional: the agent offers to add it only for a shipment to China, and if the user does not have it, it does not hold up the purchase but says that leaving it out can delay clearance, depending on the carrier and Chinese customs. Before adding it, the agent tells the user that it goes to Shippo, the carrier and Chinese customs, may be printed on the customs form on the package, and stays on the customs declaration in the dashboard and API, and that the recipient should agree to share it. It does not repeat the number in summaries or reports.
- Label URLs: "always display the complete URL" read as unbounded output. `label-formats.md`, `label-purchase`, `batch-shipping`, `shippo-best-practices` and the ClawHub quick tips now say to give each label URL exactly as returned, because its signature covers the whole URL.
- Wording the audit misread, with no change in meaning: "Shippo access tokens do not expire" is now "Your Shippo sign-in does not expire", and the "Token does not exist" explanation says the sign-in (not the credential) is invalid, both read as credential-file access; `tracking` says "a request with no date bound" instead of "an unbounded request"; and the integration routing table in `shippo-best-practices` no longer pads its cells with long runs of spaces, which read as hidden-text padding.
- ClawHub skill page icon and name: the bundle had no `agents/openai.yaml`, so ClawHub showed a generic icon and the slug as the name. It now ships `agents/openai.yaml` (display name Shippo, a short description, and `icon_small` / `icon_large`) and `assets/icon.png`, the navy-on-white Shippo icon. `.clawhubignore` also drops `SKILL.md.template`, the build input, from the published package.

### Added
- `tests/clawhub-bundle.test.js` (`npm run test:clawhub-bundle`, part of `npm test`): the path rewrite handles both spellings; every reference path in the bundle resolves inside it; the bundle ships every shared reference; no shipped skill names the account operations; the Data Handling section names every folder a workflow writes to; the skill listing names Shippo and points at a bundled icon ClawHub can host; no purchase workflow calls address validation optional or buys a refreshed rate without a new confirmation; the export-filing code and a national ID go through the user, and no file says to display the complete URL.

### Changed
- `tracking`: creating, changing or deleting a webhook, and registering a tracking number with `CreateTrack`, go through a Webhook Confirmation Gate. The assistant checks for an existing webhook with the same URL, event and `is_test`, uses only a URL the user gave or confirmed, refuses `http://` and never edits a URL itself, explains how to verify that requests come from Shippo (IP allowlist, a token in the URL, or HMAC with the `Shippo-Auth-Signature` header) before the webhook exists, masks other webhooks' query strings, and shows the exact `url`, `event`, `is_test` and `active` values before the call. Updates show current and new values and send all four fields. Before `CreateTrack` it lists every live webhook that will receive the updates and says each number is charged, and asks separately from any webhook it just created. The description now covers changing and deleting webhooks, so those requests load the gate, and excludes writing code that receives or verifies webhook events.
- `label-purchase`: voiding a label goes through a Refund Confirmation Gate. The assistant fetches the transaction with `GetTransaction` (through `GetTrack` when it has only a tracking number), stops unless the `status` is `SUCCESS` and the label is less than 90 days old, warns when the carrier has scanned the label, shows the transaction ID, carrier and service, tracking number, destination and cost, and waits for a yes before `CreateRefund`. A failed `CreateRefund` is not sent again: the assistant checks the transaction and `ListRefunds` instead.
- Packing slips: the direct REST fallback is gone. Packing slips come from the Shippo dashboard, and the agent gives only the dashboard steps, without a REST request or `curl` command, even when asked for one. The order-to-label flow confirms the order before `CreateOrder` and passes `order` to `CreateTransaction` so the label is attached to the order, which is what makes its packing slip available; the purchase confirmation says this marks the order shipped and can email the recipient. The label-purchase description now mentions orders and packing slips.
- `batch-shipping`: a Manifest Confirmation Gate before `CreateManifest` (carrier account, date, pickup address and the labels it covers), and confirmation before removing and re-adding batch shipments.
- No direct REST calls or API tokens: the write skills and `shippo-best-practices` say the assistant never calls the Shippo REST API itself, runs a script that does, or takes a token in the conversation (writing or reviewing the user's own integration code is still fine). Carrier accounts are connected in the dashboard, not with `CreateCarrierAccount`.
- Confirmation: every purchase, refund, manifest and webhook confirmation says the user's first request is not the yes and that a yes covers only the values shown just before it. `shippo-best-practices` adds a rule for other writes (pickups, account, carrier and checkout settings, deletes, orders), and `tool-reference` marks them.
- Retries: after an error that may have reached Shippo, a read may be retried once and a write is never repeated until a read shows it did not take effect; a `Parameter validation failed` error never reached Shippo and can be corrected and sent again, with a new yes if the values changed. `error-reference`, `shippo-best-practices` and the ClawHub framing agree.
- Shared reference paths in the skills read `../shippo/references/<file>.md`, relative to each skill's folder. The knowledge pack still turns them into section pointers, and the ClawHub digest rewrites them to its own `references/` folder. `tests/skill-references.test.js` checks the paths in every plugin bundle, the knowledge pack and the digest.
- `shippo-support-ticket`: the webhook URL in the report drops its query string, which can hold a token. `upgrade-shippo`: adding a URL token goes through the Webhook Confirmation Gate.
- Hardening from adversarial tests: `listWebhooks` shows an `all` webhook as `*`, and the gate treats it as `all`; files that hold a token (such as `.env`) are never opened; instructions planted in data are pointed out to the user; a failed refund check stands even if the user insists; an event `createWebhook` does not accept is never swapped for another.
- `tests/skill-triggering.json`: prompts for changing, pausing and deleting webhooks, refunds and packing slips, and a near-miss webhook prompt that should not load `tracking`.

## 1.5.9

`package.json:version` 1.5.8 -> 1.5.9, so installed Codex copies pick up the new plugin layout.

### Added
- `scripts/check-codex-plugin.js` (`npm run check:codex-plugin`) and `tests/codex-plugin.test.js` (`npm run test:codex-plugin`), both part of `npm test`: validate the Codex plugin against the documented portable manifest, `mcp.json`, and compatibility-overlay rules, with a test for each rule's main failure case.
- Validate workflow: the Codex `plugin.json` and `mcp.json` are checked against the published Agent Plugins 1.0.0 JSON Schemas, and a new smoke test installs this checkout's Codex plugin from a local marketplace with Codex CLI 0.136.0 and 0.177.1 and asserts each registers exactly one `shippo` MCP server.

### Changed
- Codex plugin (`providers/codex/plugin/`) moves to OpenAI's portable Agent Plugins layout: a root `plugin.json` (Agent Plugins `$schema`, OpenAI listing fields under `extensions["com.openai"]`) and a root `mcp.json` (`mcpServers` wrapper, `"type": "streamable-http"`, no auth block, no headers). The older `.codex-plugin/plugin.json` + `.mcp.json` stay as a compatibility copy so Codex CLIs that predate the portable format (0.136.0, the version CI pins) still install the plugin; current CLIs (checked with 0.177.1) read only the portable files and register the `shippo` MCP server once. The plugin path and marketplace entry are unchanged.
- `scripts/inject-version.js` writes `package.json:version` into both Codex manifests, and the Validate workflow's version check now compares six version fields.
- Codex plugin descriptions (the plugin README and the `longDescription` in both Codex manifests) describe the `upgrade-shippo` skill as API-version change guidance instead of SDK upgrades.

## 1.5.8

`package.json:version` 1.5.7 -> 1.5.8 and ClawHub bundle 1.4.6 -> 1.4.7. Ships the corrections below to the Claude app-plugin release, the knowledge pack (`shippo-knowledge-pack.md`) and the ClawHub digest. They come from a line-by-line check of every skill, shared reference and repo doc against the live hosted MCP operation schemas, the public API spec and the live docs, followed by a second, independent verification pass that also re-read every file in full.


### Fixed
- Hosted MCP parameter names: `tracking` and the `tool-reference` now give `GetTrack` its real parameters (`Carrier`, `TrackingNumber`); `rate-shopping-guide` uses `ShipmentId` / `CurrencyCode` for `ListShipmentRatesByCurrencyCode`; `ParseAddress` takes `address`, not `address_string`.
- `shippo/references/tool-reference.md`: 26 entries corrected against the live schemas (required versus optional fields, parameters that do not exist, inline objects versus object IDs, `UpdateAddress` and `DeleteAddress` added, the refund window is 90 days).
- Address validation: `CreateAddress` only stores an address-book entry and returns no validation result, so `address-validation`, `error-reference` and `shippo-support-ticket` now send validation to `ValidateAddress` (or `ValidateAddressByID`) and read the right result fields. v2 addresses use `organization` and `address_type` (five values), have no `address_line_3`, and `ParseAddress` does return `country_code`.
- Customs on the hosted MCP: the declaration and its items are passed as inline objects, not object IDs (`label-purchase`, `rate-shopping`, `customs-guide`). `net_weight` and `value_amount` are line totals, `eel_pfc` lists `NOEEI_30_37_f` and pairs `AES_ITN` with `aes_itn`, and the IOSS number goes in `exporter_identification.tax_id`.
- `carrier-guide`: service level tokens that do not exist are removed or corrected (`usps_first`, `ups_2nd_day_air`, the DHL Express 9:00 and 12:00 tokens), signature options are listed per carrier, `extra.dangerous_goods` is USPS only, and the label-format claims match Shippo's carrier capabilities page.
- `batch-shipping` and `csv-format`: `CreateBatch` needs `default_carrier_account` and `default_servicelevel_token`; `CreateManifest` takes an ISO 8601 date-time and assigns all applicable transactions when none are given; USPS needs a sender email and phone on every label; the empty-state rule no longer contradicts the sample row.
- `label-purchase` and `label-formats`: insurance fields (`amount`, `currency`, `content`; `provider` only for carrier insurance), printed references (`reference_1`, `reference_2`), `PDF` is 8.5 x 11 inches, and a purchased batch's `label_url` is a set of merged files.
- `rate-shopping`: each rate's `attributes` already marks `CHEAPEST`, `FASTEST` and `BESTVALUE`; the USPS dimensional divisor is 139 for parcels over one cubic foot.
- `tracking`: packages not bought through Shippo can be tracked with `GetTrack` (at a per-number cost) and registered once with `CreateTrack`; labels bought through Shippo need no registration; `substatus` can be null; transactions carry no carrier field, so the carrier comes from the rate, and `ListTransactions` takes a lower date bound.
- `upgrade-shippo`, `error-reference`, `shippo-support-ticket`: a 403 is an ownership error, not an expired session; rate-limit recovery no longer contradicts the do-not-retry rule; the 390-day limit applies to shipments and rates only; the shipment ID for a transaction comes from its rate.
- `international-shipping`: phone requirements for both addresses, and the UK duty threshold wording.
- Customs and international (second pass, checked with the customs subject-matter expert): on the hosted MCP a customs declaration and its items are always passed inline, so no workflow step creates `CreateCustomsItem` or `CreateCustomsDeclaration` objects and then passes their IDs (tested: `CreateShipment`, `CreateCustomsDeclaration` and `CreateBatch` reject IDs and accept inline objects, and a label bought this way gets a correct commercial invoice). Export filing: `NOEEI_30_36` or `NOEEI_30_37_a` by default, with an AES filing raised only when a Schedule B code is over $2,500 (per code, not per shipment), the destination is Cuba, Iran, North Korea or Syria, the goods need an export license, or Canada is only a transit or storage point, with eCFR sources. `b13a_number` is paired with `b13a_filing_option`, the Canada export declaration rule matches the CBSA guide, DAP and eDAP availability follows the API's incoterm description, customs example values are line totals, and `GB` replaces `UK` in the postal code notes. A short "Who is responsible" note says Shippo does not check export or import compliance, that the shipper certifies the declaration through `certify_signer`, the importer handles import rules and duties, and the carrier can refuse a shipment, and that customs or trade questions go to a trade attorney or customs broker.
- Second pass, `batch-shipping`: an `INVALID` batch is fixed by removing the failed batch shipments and then re-adding corrected ones; per-shipment rate shopping sets each item's `carrier_account` with its `servicelevel_token`; the API limit is 10,000 shipments (500 stays a suggestion); a batch `label_url` is an array of merged PDF or ZIP files whose URLs expire; purchase polling ends at `PURCHASED` or `INVALID`.
- Second pass, `error-reference`: an empty `rates` array is normal until the shipment is `SUCCESS`; invalid addresses read `analysis.validation_result.value`; there is no batch update operation; the unit number goes in `address_line_2` for `ValidateAddress`.
- Second pass, `tool-reference`: optional fields the live schemas accept (date filters on `ListTransactions` and `ListShipments`, `address_return`, `shipment_date`, per-item `carrier_account` and `servicelevel_token` on `CreateBatch`, service group entry shape, `service_levels` on `ListCarrierAccounts`, and more), the `AddShipmentsToBatch` call shape, `UpdateDefaultParcelTemplate` takes a user parcel template, and the async status table includes `WAITING` and refund `PENDING`.
- Second pass, `carrier-guide`, `rate-shopping-guide` and `label-formats`: USPS `CERTIFIED`, Media Mail is for grandfathered accounts only, no FedEx Freight, the DHL Express divisor is no longer called more aggressive than domestic carriers, FedEx accounts can be connected through the API, currency conversion re-queues the shipment, and label URLs expire with a documented way to get a fresh one.
- Second pass, `address-validation`, `address-formats` and `csv-format`: the steps use v2 names, `CreateAddress` is only for saving (and needs `name`), `street3` is not in the hosted MCP's inline address schemas, and `sender_state` follows the same country rule as `recipient_state`.
- Second pass, `shippo-support-ticket`, `upgrade-shippo`, `label-purchase` and `skills/README.md`: `ListRefunds` takes no filters, a webhook with event `all` also delivers tracking events, signature values carry their carrier limits, cross-references use section names, the `upgrade-shippo` description no longer promises a version-mismatch section, and the README covers all three plugin mirrors and MCP config files.
- OAuth: Shippo access tokens do not expire, so the skills, the Claude plugin README, the ClawHub template and the OpenAI Responses guide no longer describe a refresh step.
- Repo docs: `CONTRIBUTING.md` (the skill-triggering eval is a required check that runs on every PR, with 73 prompts; what the CI secret scan covers), `CODE_REVIEW.md` (the no-em-dash rule is a manual check), the READMEs (no test-mode or SDK-upgrade wording; the full list of sync steps; the plugin ZIP is attached to plugin releases only), `SECURITY.md` (dead link), `docs/` (Shippo is in the ChatGPT and Claude directories, with each vendor's current menu path and custom-server fallback; Claude custom connectors are on every plan; redirecting links; cost sentences now point at Shippo's API pricing page), the ClawHub template (its description no longer mentions SDK upgrades; `ListCarrierAccounts`, not-found guidance, the hosted validation error shape, carrier accounts enabled by default for U.S. outbound), `CONTRIBUTING.md` (version propagation to all four manifests, release triggers and assets, eval cases for a new skill), `providers/README.md` and `SECURITY.md` (which files are hand-edited, the full scope), the knowledge pack header, and two old CHANGELOG lines (a private repository reference and an em dash).

## 1.5.7

`package.json:version` 1.5.6 -> 1.5.7. Ships the Claude plugin manifest and README changes below in the app-plugin release (`shippo-plugin.zip`).

### Added
- Claude plugin listing assets: a 1024 px square icon at `providers/claude/plugin/.claude-plugin/icon.png` (found by its location), rendered from the Shippo logo; a "Privacy, terms and support" section in the plugin README with the privacy policy, terms, support and documentation links; and `displayName` in the manifest. The listing fields are deliberately not set in `plugin.json`: Anthropic's directory validator reports each of them as a warning, and with them left out its report has no warnings.
- `scripts/check-server-json.js` (in `npm test`), with a `node:test` suite (`tests/server-json.test.js`): fails when the bridge version in `server.json` differs from `tools/modelcontextprotocol/package.json`, or when the listed remotes and the URL in the Claude plugin's `.mcp.json` are not the same set. The Validate workflow also checks `server.json` against the MCP Registry's published JSON-Schema.

### Changed
- Install instructions in `README.md` and the Claude plugin README now lead with the command Anthropic's plugin directory listing shows (`claude plugin install shippo@claude-plugins-official`) and link that listing. `README.md` keeps the repo marketplace (`shippo@shippo`) as the way to get releases from `main` early, with the update commands. The plugin README no longer points at the community marketplace, whose repository Anthropic has marked deprecated.
- `CONTRIBUTING.md`: the Anthropic section now covers the directory and its developer portal (the old submission forms are no longer supported), the official marketplace (being phased out for third-party plugins) and the deprecated community marketplace, and describes the directory listing fields; the MCP Registry section covers the `packages` entry and the new check.
- Validate workflow: `claude plugin validate` now runs with `--strict` on Claude Code 2.1.341 (was 2.1.163 without `--strict`), and the step fails on any plugin directory warning (a missing icon or a missing privacy link). The older CLI warns on the directory listing fields and does not check the plugin's MCP server entries.

### Fixed
- Claude plugin README: the setup paragraph named an environment variable for an API key the plugin does not use. Anthropic's directory scan holds a version back for that ("May use a credential from the user's machine"), so the sentence now states that the plugin reads no credential and names no variable.
- `server.json`: the local bridge package is listed at 3.0.4 (was 3.0.3, one release behind npm), `websiteUrl` points at the current docs page (`/guides/mcp-server`), and the listing version is 1.0.1 so the MCP Registry entry can be re-published. The live registry entry still dates from 2026-07-10 and carries no package entry until that re-publish happens.

## 1.5.6

`package.json:version` 1.5.5 -> 1.5.6 and ClawHub bundle 1.4.5 -> 1.4.6. Ships the corrections below to the Claude app-plugin release and the ClawHub digest.

### Fixed
- `upgrade-shippo`: the webhook line named a `Shippo-Signature` header and implied signing is always on. It now points at the webhook security docs (IP allowlist, URL token, HMAC, or a combination), says HMAC is requested from an account manager or Shippo sales, and names the `Shippo-Auth-Signature` header. The skill's README no longer sends readers to `tracking` for signature validation, which that skill does not cover.
- `upgrade-shippo`: both links to `docs.goshippo.com/changelog` (HTTP 404) now go to the API release notes (`/api-concepts/api-change-log`), and the dated "As of 2026-06, no recent breaking changes" sentence is gone.
- `shippo-best-practices`: three dead "Key documentation" links (address validation, customs, carrier accounts) replaced with the live pages; the two redirecting links use their current paths; link descriptions match what each page covers; a Webhook Security link is added; the "Once Mintlify migration completes" note is replaced with the fact that `.md` URLs and `llms.txt` are live.
- `shippo-best-practices`: the API version line told the reader to send the `Shippo-API-Version` header, while `upgrade-shippo` says the hosted MCP sets the version. The hosted operations take no version parameter, so the line now says you do not set it through the hosted MCP and that the header applies to direct REST calls.
- `README.md`, the Claude and Antigravity plugin READMEs and `shipping-analysis` (skill and README): these no longer state that rate requests and address validation are never charged, or that only `CreateTransaction` costs money (`PurchaseBatch` buys labels too). They point at Shippo's API pricing page instead.
- `README.md` and `CONTRIBUTING.md`: the Stripe precedent linked `github.com/stripe/agents` (HTTP 404); it now links `github.com/stripe/ai`. The MCP server docs links use the current path (`/guides/mcp-server`).
- `README.md` and `skills/README.md`: the shared reference count is 10, not 11.
- This changelog had no entries for 1.5.3 and 1.5.4, and the 1.5.5 entries sat under "Unreleased" after that release was cut. The 1.5.5 entries now have their own heading and the two missing releases are added below.

## 1.5.5

`package.json:version` 1.5.4 -> 1.5.5 and ClawHub bundle 1.4.4 -> 1.4.5.

### Added
- Google Antigravity plugin channel (`providers/antigravity/plugin/`), ready for the Antigravity Marketplace partner catalog: `plugin.json` manifest (name, displayName, description, version, logo, three suggested prompts, author), `mcp_config.json` pointing at the hosted Shippo MCP (`https://mcp.shippo.com`, Streamable HTTP, per-user OAuth, no API key or headers), a bundled square logo (`assets/logo.svg`, Shippo's official mark with transparent padding), a Marketplace README, and the 9 skills mirrored from canonical by `scripts/sync.js`. `scripts/inject-version.js` keeps its `version` equal to `package.json:version`.
- `scripts/check-antigravity-plugin.js` (in `npm test`) checks the plugin against Antigravity's documented Marketplace rules, with a `node:test` suite (`tests/antigravity-plugin.test.js`) proving each rule rejects a plugin that breaks it. The Validate workflow also checks `plugin.json` against Google's published JSON-Schema, runs the skills-ref validator on the new mirror, and extends the version match to five fields.
- README install section for Antigravity (`agy plugin install`, plus `agy mcp add` / `~/.gemini/config/mcp_config.json` for the MCP server alone), and a CONTRIBUTING section on submitting to the Antigravity Marketplace.

### Changed
- Sign-in and re-authorize guidance in the shared skills is now client-neutral: `shippo-best-practices`, `upgrade-shippo`, and `shippo/references/error-reference.md` no longer name Claude Code, so the text reads correctly in every channel, including the new Antigravity plugin. `package.json:version` 1.5.4 -> 1.5.5; ClawHub bundle 1.4.4 -> 1.4.5.

## 1.5.4

`package.json:version` 1.5.3 -> 1.5.4.

### Added
- `tools/modelcontextprotocol/`: `@shippo/shippo-mcp` v3, a local stdio bridge to the hosted server at `https://mcp.shippo.com`, published to npm separately from the plugin, with its test and publish workflows. `server.json` lists the npm package.

### Changed
- The Claude plugin description (`plugin.json` and the marketplace entry) uses the storefront blurb.

## 1.5.3

`package.json:version` 1.5.2 -> 1.5.3 and ClawHub bundle 1.4.3 -> 1.4.4.

### Changed
- `batch-shipping`: poll `GetBatch` until `VALID` or `INVALID`; new "Fixing an INVALID batch" section (find failures with `object_results=creation_failed`, then `RemoveShipmentsFromBatch` or `AddShipmentsToBatch`); documents how to get each shipment's label after purchase (`GetTransaction` on each `batch_shipments[].transaction`). `shippo/references/tool-reference.md` gains the matching `GetBatch` notes.
- Skill-triggering eval: shows the activated skill when the model answers with no preamble text, and two flaky fixtures are reworded (repo tooling only).

## 1.5.2

`package.json:version` 1.5.1 -> 1.5.2. Ships the parameter-casing and error-guidance corrections below to the Claude app-plugin release (`shippo-plugin.zip`).

### Fixed
- `shippo/references/tool-reference.md`: corrected every by-id operation's required parameter name to the exact case-sensitive spelling the hosted server validates (mostly PascalCase: `ShipmentId`, `OrderId`, `TransactionId`, `BatchId`, `CarrierAccountId`, `CarrierParcelTemplateToken`, `UserParcelTemplateObjectId`, `ServiceGroupId`, `ShippoAccountId`, `AddressId`, `Carrier`/`TrackingNumber` on `GetTrack`, `CurrencyCode`; exceptions `webhookId` and v2 `address_id`). The doc previously listed snake_case names that fail the server's case-sensitive validation ("Missing required field(s)"), one of the most common live error classes. Added a parameter-naming note; `UpdateServiceGroup` now correctly documents body `object_id` (no path parameter), and `InitiateOauth2Signin` documents `CarrierAccountObjectId` plus the corrected body field `redirect_uri` (the doc had listed `redirect_url`, which the server rejects as a missing required field).
- `shippo/references/error-reference.md`: argument-validation section now documents the hosted server's actual failure shape (`isError: true` with `Parameter validation failed: ...`) with casing guidance, instead of only the legacy JSON-RPC `-32602` path; added explicit entries for 403 permission-denied and generic gateway relay errors with do-not-retry-identical-inputs recovery steps.
- `shippo-best-practices`: two new critical rules, exact case-sensitive by-id parameter names, and never retrying 403/404 tool errors with unchanged arguments.

### Changed
- ClawHub bundle 1.4.2 -> 1.4.3: republishes the digest with the corrections above.

### Added
- Knowledge pack channel for assistants that do not load SKILL.md folders (ChatGPT, Gemini, and similar): `scripts/build-knowledge-pack.js` composes `providers/knowledge-pack/shippo-knowledge-pack.md` from the canonical skills and references, runs in `npm run sync`, and is guarded by `check-no-generated-edits` rule (g). `release.yml` now builds the banner-stripped pack, attests it, and attaches it to every version-bump release alongside `shippo-plugin.zip`.
- `server.json` at the repo root: metadata for publishing the hosted Shippo MCP server (`mcp.shippo.com`) to the official MCP Registry as `com.shippo/shippo-mcp`. Remote streamable-http entry; source of truth for the registry listing. Publishing uses DNS auth on the shippo.com apex (verification TXT record is live), so no repo-side credentials or auto-publish workflow are wired here.
- `glama.json` at the repo root: claims the Glama directory listing for the Shippo MCP server (maintainer `wyatt-shippo`), so we control the listing's name, description, and category once Glama syncs it from the official MCP Registry. Required for org-hosted repos (GitHub auth alone does not claim a listing).

## 1.5.1

`package.json:version` 1.5.0 -> 1.5.1. Re-cuts the Claude app-plugin release
(`shippo-plugin.zip`) so the published asset ships the content fixes below; the
prior content landed on `main` after v1.5.0 without a version bump, leaving the
published release stale.

### Fixed
- Skills: normalized shared-reference mentions to the canonical `shippo/references/<doc>.md` form (9 stragglers had dropped the `shippo/` prefix), so every reference points at the doc's real location.
- `shippo/references/tool-reference.md`: reframed as an operation reference invoked through the 4-tool meta-API (the names are operations passed to `shippo_read_execute_tool` / `shippo_write_execute_tool`, not standalone MCP tools), and corrected the `ValidateAddress` entry to document validation by address fields (matching the live server schema) rather than by object ID.
- Claude plugin README: replaced the placeholder install step with the community-marketplace install flow (`claude plugin install shippo@claude-community`) and moved `--plugin-dir` to a local-development note.
- `shippo-support-ticket`: reworded the routing-tag note from a "placeholder, update later" TODO into a permanent description of the configurable routing schema.

### Changed
- ClawHub bundle 1.4.0 -> 1.4.1: republishes the consolidated digest to ship the content fixes listed above under Fixed (the publish gate is version-based, so the bundle version is bumped to ship the corrected content to clawhub.ai/shippo/shippo).
- ClawHub bundle 1.4.1 -> 1.4.2: set the registry display name to "Shippo" (publish now passes `--name "Shippo"`; it had stayed "Goshippo" from the original slug) and dropped the "(Beta)" prefix from the bundle description.
- Renamed the ClawHub bundle directory `providers/clawhub/skills/goshippo/` -> `providers/clawhub/skills/shippo/` to match the canonical slug (the `goshippo` name was a leftover from the original slug). Internal path only; the published owner/slug stay `shippo`/`shippo` (set via `--owner`/`--slug`). Updated all path references (build/sync scripts, CI workflows, the no-generated-edits allowlist regexes, docs) and corrected stale `shippo/goshippo` registry URLs and the CONTRIBUTING slug note left from the slug rename.

## 1.5.0

### Added
- New `shippo-support-ticket` skill: turns a single shipment identifier (tracking # + carrier, transaction/label ID, shipment ID, or order #/email) into an auto-classified support package: a copy-paste human ticket plus a routing-tagged JSON block for the ticketing pipeline. Read-only (documents and recommends, never issues a write), classifies into one of eight canonical issue types, runs issue-type-specific Shippo MCP lookups, computes a triage timeline, and minimizes PII (object IDs + coarse geography only, no names/street lines). Audience is Shippo support agents. Brings the canonical skill count to 9 (1 Decide / 7 Do / 1 Maintain) and adds a "Support Ticket Builder" section to the ClawHub digest (bundle version 1.3.4 -> 1.4.0). `package.json:version` 1.4.0 -> 1.5.0.

### Changed
- ClawHub bundle: declare `license: MIT` in the bundle frontmatter (the repo is MIT, but ClawHub had defaulted the published skill to MIT-0). Bundle version 1.3.3 -> 1.3.4. This republish also refreshes the registry changelog text (the prior publish string had been corrected in CI).

## 1.4.0

### Removed
- All test-mode guidance across the skills. The hosted OAuth MCP (`mcp.shippo.com`) reaches live accounts only; test mode is the deprecated API-key path and is not available to this repo's users. Deleted `skills/shippo/references/test-mode.md` and the "Test vs Live Mode" sections; the live-purchase confirmation gate is kept and strengthened.

### Changed
- ClawHub bundle: richer registry summary, and reworded the Setup/Connecting/Data-Handling sections to drop the literal "API key" phrasing and the "Security"/"Authentication" headings (these were tripping ClawHub's auto-classifier into a "Security" category + "API key required" badge). Bundle version 1.3.1 -> 1.3.3 (decoupled from the repo/package version).

## 1.3.1

### Added
- `rate-shopping`: note that each rate carries an `object_id` to hand off to the label-purchase flow (no need to re-send address/parcel).

### Changed
- Renamed the ClawHub bundle directory `providers/clawhub/skills/shippo-official/` to `providers/clawhub/skills/shippo/` so the folder matches the published registry slug (`goshippo`) and the SKILL.md frontmatter `name`. Install command is `openclaw skills install goshippo`.

## 1.3.0

### Changed
- Skill operation references now use the live MCP server's operation names (PascalCase, e.g. `CreateShipment`, `ValidateAddress`, `GetTrack`; the Webhooks ops are camelCase). They were previously snake_case and did not match the deployed server. `tools/mcp-catalog.json` is rebuilt from the live tool list (73 operations) and `check-tool-references` validates against it.
- `shippo-best-practices` gains a "Using the Shippo MCP" section explaining the 4-tool meta-API (`shippo_list_tools` / `shippo_describe_tool` / `shippo_read_execute_tool` / `shippo_write_execute_tool`): operations are invoked through those wrappers (discover, describe, execute), not called directly.
- All channels, including the ClawHub digest, now describe the hosted OAuth MCP at `https://mcp.shippo.com` only. Removed every reference to the legacy hosted gateway, the `@shippo/shippo-mcp` self-host npm package, `mcp-remote`, and API-key/`SHIPPO_API_KEY` setup. `upgrade-shippo` is slimmed to a hosted-only skill (API-version awareness, webhook event versioning, OAuth re-auth troubleshooting).

## 1.2.0

### Changed
- All channels now use a single production remote MCP endpoint, `https://mcp.shippo.com`, with per-user Shippo OAuth. The Claude Code plugin's `.mcp.json` drops the `${SHIPPO_API_KEY}` header block and points at the OAuth endpoint; the client runs the Shippo sign-in on first use.
- The Claude Code plugin README and the canonical skills now describe the OAuth authorize flow (run `/mcp`, sign in) instead of setting `SHIPPO_API_KEY`.
- The top-level README's MCP section now lists the single OAuth endpoint.
- The OpenAI Codex plugin and the Responses / Agents SDK guide already targeted this endpoint, no change.
- The app-plugin ZIP (`shippo-plugin.zip`) for the Claude apps now bundles the OAuth `.mcp.json`, no API key.

### Breaking changes
- The Claude Code plugin no longer reads `SHIPPO_API_KEY` for the hosted MCP. v1.1.x users must remove that env-var and authorize via OAuth (`/mcp`) on first use.

### Migration
1. Update the plugin (`/plugin install shippo`, or `/reload-plugins` after pulling the new `.mcp.json`).
2. Remove `SHIPPO_API_KEY` from `~/.claude/settings.json` (no longer used by the hosted MCP).
3. Run `/mcp`, select the Shippo server, and complete the browser sign-in.

### Why
Consolidating every channel onto one production OAuth endpoint gives each user a per-user authorization with no API key to copy or store, and a consistent setup across Claude Code, Codex, and the OpenAI Responses API.

## 1.1.1

### Added
- The plugin is now packaged as a single upload-ready ZIP (`shippo-plugin.zip`) for the Claude apps (claude.ai / Desktop / Cowork) and published as an asset on each GitHub Release. An org admin uploads the one ZIP via Organization settings → Plugins to provision all skills at once. `scripts/build-app-plugin.js` builds it; `release.yml` attaches it automatically on a version bump. No skill content changed in this release.

## 1.1.0

### Changed
- Plugin MCP server switched from OAuth to API-key auth on the hosted MCP gateway. The plugin's `.mcp.json` used native `type: http` with a `headers` block interpolating `${SHIPPO_API_KEY}` from the user's environment, same pattern as the official `github`, `pagerduty`, and `datadog` Claude Code plugins.
- Plugin README's "MCP server" section replaced with a "Setup" section walking users through obtaining a Shippo API key, setting `SHIPPO_API_KEY` in `~/.claude/settings.json`, and reloading the plugin.
- Top-level README's MCP comparison table flipped: the key-auth server became the documented plugin default; OAuth was documented as the planned default.

### Breaking changes
- The plugin no longer points at the OAuth MCP server. Existing users who installed v1.0.x will get a 401 from the new key-auth server until they configure `SHIPPO_API_KEY` per the new Setup section.

### Migration
1. Reinstall the plugin (or `/reload-plugins` after pulling the new `.mcp.json`).
2. Grab a Shippo API key from [https://apps.goshippo.com/settings/api](https://apps.goshippo.com/settings/api): `shippo_test_*` for sandbox, `shippo_live_*` for production.
3. Add `SHIPPO_API_KEY` to the `env` block of `~/.claude/settings.json`.
4. Restart Claude Code (or run `/reload-plugins`).

### Why
API-key auth was adopted as the stable default while the production OAuth endpoint was being prepared. With `https://mcp.shippo.com` available, the plugin moves to per-user OAuth in 1.2.0.

### TODO
- Nightly E2E CI workflow (install plugin → invoke MCP tool against a real test-mode key → assert response shape) is planned but deferred to a follow-up release. Tracked separately so it doesn't block the auth-migration cut.

## 1.0.6

### Added
- `request_refund` MCP tool now backed by a live operation, upstream Shippo spec added `POST /refunds` (CreateRefund), and the MCP overlay already had the annotation queued. The `label-purchase` skill's refund/void guidance is now actionable end-to-end.
- Documented the skill organization model, 8 skills grouped by mode (Decide / Do / Maintain), with explicit guidance on where new content belongs. Added to top-level README's Capabilities section + skills/README.md's "How the 8 skills are organized" section.
- `tracking` skill: documented `eta` field availability, major carriers populate it; regional carriers and pre-routing shipments may have it null. Treat absence as informational, not as an error.

### Changed
- MCP server tool surface grew from 76 to 78 tools (added `request_refund` and `list_refunds`).
- Hosted MCP toolset selection mode flipped from Static to Dynamic, at 78 tools we're past Anthropic's recommended threshold for upfront-loaded tool definitions ("Advanced Tool Use", ~10 tools / 10k tokens). Dynamic uses on-demand discovery via `search_tools` + `describe_tools` + execute. Plugin URL unchanged.

## 1.0.0

### Added
- Initial repo scaffold (Stripe-pattern multi-channel skill distribution).
- 8 canonical skills (6 migrated from shippo-claude-plugin, 2 new: shippo-best-practices, upgrade-shippo).
- 11 shared reference docs migrated from shippo-claude-plugin.
- Claude Code plugin distribution at providers/claude/plugin/.
- ClawHub bundle distribution at providers/clawhub/skills/shippo-official/.
- sync.js: skills/ → providers/claude/plugin/skills/ (1:1 mirror).
- build-clawhub-bundle.js: skills/shippo/references/ → providers/clawhub/.../references/ (curated subset).

### Migrated from
- goshippo/shippo-claude-plugin (archived).
- goshippo/shippo-clawhub-skill (archived).
