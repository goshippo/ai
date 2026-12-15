<!--
  ⚠️  DO NOT EDIT, auto-generated from skills/shippo/references/response-envelope.md by scripts/build-clawhub-bundle.js
  Edits here will be overwritten on the next sync.
  To change this content, edit the canonical source and re-run the sync script.
-->

# Response Shape

What the hosted Shippo MCP at https://mcp.shippo.com returns from `shippo_read_execute_tool` and `shippo_write_execute_tool`. There is no wrapper around the answer: no `ContentType`, `StatusCode` or `RawResponse` keys, and no payload key to look for.

## Success

The result is the Shippo API response for the operation you ran, the plain Shippo object (for example a shipment, a transaction or a list page). Read its fields directly. If the payload is not a JSON object (for example a bare list or value), the structured result wraps it as `{"result": <payload>}`.

## Failure

A failed call comes back as a tool error: the tool result has `isError: true` and a text message instead of a Shippo object. When Shippo answered with an HTTP error, the text names the status, for example `API request failed with status: 404 - {"detail":"Not found."}`. Other failures have their own text, such as `An internal error occurred. Please retry later.` or `Parameter validation failed: ...`, and the server may add a `[shippo-mcp] ...` guidance block. See [error-reference.md](error-reference.md#tool-errors-on-the-hosted-mcp) for what each one means and what to do.
