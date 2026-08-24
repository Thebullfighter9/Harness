<!-- context-document {"id":"context.error-catalog","title":"Error Catalog","scope":"host-errors","status":"current-read-only","aliases":["error codes","host failures"],"routes":["harness.host-protocol","harness.diagnostics"],"sourceIds":[],"codePaths":["protocol","crates/control-cli/src/host","src/control-desktop-contract.cjs"],"tests":["test/control-host-fixtures.test.js","test/control-host-supervisor.test.js","test/control-ui-controller.test.js","crates/control-cli/tests"],"lastVerifiedCommit":null} -->

# Error Catalog

The machine-readable Host Protocol schemas and implementations are authoritative. This catalog groups the currently defined read-only codes and reserves design rules for future mutation errors; it does not add protocol members.

<!-- context-section {"id":"context.error-catalog.protocol","aliases":[],"routes":["harness.host-protocol"]} -->

## Protocol and lifecycle

Current protocol/lifecycle codes are `RBX_HOST_PARSE_ERROR`, `RBX_HOST_INVALID_REQUEST`, `RBX_HOST_METHOD_NOT_FOUND`, `RBX_HOST_INVALID_PARAMS`, `RBX_HOST_INTERNAL`, `RBX_HOST_NOT_INITIALIZED`, `RBX_HOST_ALREADY_INITIALIZED`, `RBX_HOST_PROTOCOL_INCOMPATIBLE`, `RBX_HOST_CLIENT_INVALID`, `RBX_HOST_REQUEST_TOO_LARGE`, `RBX_HOST_TOO_MANY_REQUESTS`, `RBX_HOST_DUPLICATE_REQUEST_ID`, `RBX_HOST_TIMEOUT`, `RBX_HOST_CANCELLED`, and `RBX_HOST_CAPABILITY_UNSUPPORTED`.

These codes distinguish framing, contract, lifecycle, admission, timeout, cancellation, and capability failures. A protocol violation may invalidate the session; renderer text remains an allowlisted safe projection rather than raw host/provider output.

<!-- context-section {"id":"context.error-catalog.project-provider","aliases":[],"routes":["harness.host-state","harness.diagnostics"]} -->

## Project and provider state

Current project/provider codes are `RBX_PROJECT_TOKEN_INVALID`, `RBX_PROJECT_UNAVAILABLE`, `RBX_REFRESH_ALREADY_ACTIVE`, `RBX_REFRESH_TOKEN_INVALID`, `RBX_TOOLCHAIN_UNAVAILABLE`, `RBX_STUDIO_OWNERSHIP_UNPROVEN`, `RBX_STUDIO_TOKEN_INVALID`, `RBX_ROJO_UNAVAILABLE`, and `RBX_STUDIO_MCP_UNAVAILABLE`.

Unavailable, unknown, degraded, unsupported, ownership-unproven, and invalid-token states must remain distinct. Presence is not readiness, and an unknown observation cannot be converted into success by the renderer.

<!-- context-section {"id":"context.error-catalog.context","aliases":[],"routes":["harness.host-protocol","harness.renderer"]} -->

## Context planning

Host Protocol 1.1 defines `RBX_CONTEXT_INVALID_PARAMS`, `RBX_CONTEXT_NOT_FOUND`, `RBX_CONTEXT_RESULT_TOO_LARGE`, and `RBX_CONTEXT_TOKEN_INVALID`. The desktop may additionally project context as unavailable when it negotiated a compatible v1.0 observation session. Opaque renderer tokens and host document/entity tokens are different scopes and must not be accepted across boundaries.

<!-- context-section {"id":"context.error-catalog.future","aliases":[],"routes":["harness.control-mcp","harness.recovery"]} -->

## Future mutation error rules

Future codes must separate authorization, stale lease, wrong project/place/Studio, fingerprint mismatch, invalid state, conflict, validation, partial apply, rollback, cleanup, external provider, and publication failures. They must be stable, documented, tested at every boundary, and paired with safe recovery guidance. Do not reuse a read-only unavailable code to hide a partial mutation.

Error payloads must never contain credentials, raw authorization values, environment variables, unrestricted paths, process command lines, source bodies, provider dumps, or unbounded logs. Unknown internal failures map to one safe internal category while retaining local bounded diagnostics outside the renderer.

<!-- context-section {"id":"context.error-catalog.unknowns","aliases":[],"routes":["harness.control-mcp"]} -->

## Unresolved decisions

- `TODO: Confirm:` exact future RBX Control MCP error codes and compatibility rules from the recovered specification.
- `TODO: Confirm:` which failures invalidate only a request, a renderer session, a project lease, a Studio/Rojo lease, or the daemon session.
- `TODO: Confirm:` durable partial-apply and rollback evidence formats before mutation work begins.
