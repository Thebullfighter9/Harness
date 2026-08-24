<!-- context-document {"id":"context.studio-control-contract","title":"Studio Control Contract","scope":"studio-control","status":"planned-inactive","aliases":["studio authority","studio control"],"routes":["harness.studio-mcp-client","harness.control-mcp"],"sourceIds":[],"codePaths":["crates/control-cli/src/host","scripts/phase10b-studio-readonly-gate.mjs"],"tests":["crates/control-cli/tests","test/phase10b-studio-readonly-gate.test.js"],"lastVerifiedCommit":null} -->

# Studio Control Contract

This contract defines constraints for a future daemon-owned Studio client. It does not make the Phase 10-B validation script a product control path. The current host only observes Studio process evidence; no integrated Studio MCP transport or mutation authority exists.

<!-- context-section {"id":"context.studio-control-contract.identity","aliases":[],"routes":["harness.studio-mcp-client","harness.security"]} -->

## Exact ownership and identity

Before any Studio-specific request, the future owner must bind one phase-owned launch to one Studio process identity and one Studio MCP ID. Evidence must include the exact executable, verified provenance, process handle or PID plus start time, parent/launch record, place path or place identity, unique top-level window, registration delta, exact Studio MCP ID, and expected project fingerprint. Display name alone is never identity.

Pre-existing, user-owned, stale, duplicate, same-name, null-name, wrong-place, or otherwise ambiguous Studio instances must remain untouched. Losing any binding invalidates the lease and blocks further requests.

<!-- context-section {"id":"context.studio-control-contract.state","aliases":[],"routes":["harness.studio-mcp-client","harness.test-orchestrator"]} -->

## DataModel state

State must be read from reviewed typed fields and reduced to one unambiguous current mode. Whole-object text search, available-mode lists, window titles, or console text cannot prove Edit, Client, Server, or Play state. An operation must declare its allowed state before dispatch and recheck state after any transition.

Phase 10-B permits only Edit-state read evidence. It does not enter Play, execute Luau, save, publish, or mutate the DataModel.

<!-- context-section {"id":"context.studio-control-contract.tools","aliases":[],"routes":["harness.studio-mcp-client","harness.control-mcp"]} -->

## Tool and request boundary

- Inventory the exact signed Studio MCP server and negotiate a supported protocol before use.
- Maintain per-operation fixed tool allowlists and exact input schemas.
- Treat tool annotations as evidence, not sole authorization; destructive or open-world tools remain blocked unless a later contract explicitly implements and authorizes one bounded use.
- Never expose generic Studio tool dispatch, `execute_luau`, mouse/keyboard automation, raw provider output, or Studio IDs to the renderer.
- Bind every request to the active project/Studio lease and reject stale or cross-project tokens.
- Bound request/response sizes, pending calls, stderr, timeouts, retries, screenshots, and console output.

<!-- context-section {"id":"context.studio-control-contract.lifecycle","aliases":[],"routes":["harness.studio-mcp-client","harness.recovery"]} -->

## Lifecycle and cleanup

One daemon owner may initialize one exact Studio MCP child for the selected Studio lease. Normal completion, failure, cancellation, timeout, process exit, renderer loss, project replacement, and daemon shutdown must close stdio, reject pending requests once, stop only the owned child tree, revoke tokens, and verify no listener or child remains. Forced cleanup is a degraded outcome, not a successful gate.

Screenshots and diagnostic evidence require visual privacy review before retention. They must stay outside packaged inputs and repository history unless intentionally reviewed for inclusion.

<!-- context-section {"id":"context.studio-control-contract.unknowns","aliases":[],"routes":["harness.studio-mcp-client"]} -->

## Unresolved decisions

- `TODO: Confirm:` the current official Studio MCP response shapes, protocol versions, tool annotations, security restrictions, and registration semantics at implementation time.
- `TODO: Confirm:` the durable process-to-Studio-ID binding mechanism when the official list response exposes no process ID.
- `TODO: Confirm:` the exact safe subset, if any, of future Studio mutations and their rollback behavior.
- `TODO: Confirm:` how place publication state, collaboration sessions, Team Create, unsaved changes, and modal UI affect control eligibility.
