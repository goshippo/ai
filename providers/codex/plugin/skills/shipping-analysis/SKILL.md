---
name: shipping-analysis
description: Analyze shipping costs, compare carriers, optimize package dimensions, and review historical shipping spend via the Shippo API
---
<!--
  ⚠️  DO NOT EDIT. Auto-generated from skills/shipping-analysis/SKILL.md by scripts/sync.js
  Edits here will be overwritten on the next sync.
  To change this content, edit the canonical source and re-run the sync script.
-->


# Shipping Analysis and Optimization

If you need a Shippo tool and cannot find one (search for it first if your client loads tools on demand, and wait for a server that is still connecting), the Shippo MCP server is not connected in this session: help the user connect and sign in (see `../shippo/references/sign-in.md`) instead of trying another way to reach Shippo.

## Geographic Cost Analysis

1. Confirm origin address, destination list (or use representative cities), and parcel details.
2. Call `ListCarrierAccounts` to see configured carriers.
3. Call `CreateShipment` per destination to collect rates. Creating a shipment does not buy a label; labels are bought with `CreateTransaction` (or `PurchaseBatch` for a batch). Check [Shippo API pricing](https://goshippo.com/pricing/api) for what rate requests cost on the user's plan, and keep the destination list deliberate.
4. Show the results in the conversation with these columns: Route, Destination, Carrier, Service, Cost, Currency, EstimatedDays, Zone. Save them to files only if the user asks (see Output Conventions).

---

## Package Optimization

1. Confirm the route.
2. Define dimension profiles to test (or use user-provided ones).
3. Check `ListCarrierParcelTemplates` and `ListUserParcelTemplates` for flat-rate and saved templates. See `../shippo/references/rate-shopping-guide.md` for dimensional weight and flat-rate guidance.
4. Call `CreateShipment` per profile on the same route.
5. Compare: cheapest rate, carrier options, fastest option per profile. Note where flat-rate templates beat custom dimensions and where dimensional weight causes price jumps. See `../shippo/references/carrier-guide.md` for carrier-specific weight limits and surcharges.

---

## Carrier Comparison

1. Call `CreateShipment` for the route.
2. Group the `rates` array by `provider`.
3. Per carrier: cheapest service, fastest service, number of service levels, price range.

---

## Historical Cost Optimization

1. Call `ListShipments` and `ListTransactions` to get past activity.
2. Cross-reference: what the user paid vs. what alternatives were available.
3. Identify patterns: carrier concentration, service-level mismatch, consistent overpayment.
4. For a sample of shipments with tracking numbers, call `GetTrack` to check actual vs. estimated delivery times.
5. If fewer than 5 successful transactions exist (not just shipments -- shipments are rate quotes, transactions represent actual spend), redirect to forward-looking analysis.

---

## Output Conventions

Show results in the conversation. Write files only when the user asks to save the report. Then write a markdown report and a CSV to an `analysis/` folder in the working directory (create it if it does not exist). The CSV must have a header row; the markdown must include a timestamp and the input parameters. Tell the user the file paths, and that the files hold their shipping data (destinations and costs, and for a historical analysis, details of past shipments) and stay on their machine.

---

## Quick Reference

**Cost analysis:**
`ListCarrierAccounts` -> `CreateShipment` (per destination) -> read `rates` arrays -> write report

**Carrier comparison:**
`CreateShipment` -> group `rates` by `provider` -> summarize

**Historical review:**
`ListShipments` + `ListTransactions` -> cross-reference -> `GetTrack` (sample) -> write report
