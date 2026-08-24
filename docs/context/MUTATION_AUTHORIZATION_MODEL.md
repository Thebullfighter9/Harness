<!-- context-document {"id":"context.mutation-authorization-model","title":"Mutation Authorization Model","scope":"security-architecture","status":"planned-inactive","aliases":["mutation authorization","write authority"],"routes":["harness.control-mcp","harness.security"],"sourceIds":[],"codePaths":["AGENTS.md","src","crates/control-cli"],"tests":["test","crates/control-cli/tests"],"lastVerifiedCommit":null} -->

# Mutation Authorization Model

This is a design contract for a future phase. It does not authorize or expose mutation. The current renderer, preload, IPC surface, Host Protocol 1.0/1.1, and Rust host remain read-only. Blocker 0004 continues to prohibit Codex model-turn submission, and no RBX Control MCP mutation transport exists.

<!-- context-section {"id":"context.mutation-authorization-model.current-posture","aliases":[],"routes":["harness.control-mcp","harness.security"]} -->

## Current posture

- Every source, Studio, Rojo, place, asset, test-state, persistence, packaging, release, and publish mutation is unavailable.
- A selected project token proves only a renderer-scoped read selection. It is not a write grant.
- A context plan is advisory routing output. It is not authorization, executable code, or a Studio/Rojo command.
- Raw Studio MCP must not become a second normal Codex write server.
- A UI button, prompt phrase, process presence, plugin connection, or successful read probe cannot imply mutation consent.

<!-- context-section {"id":"context.mutation-authorization-model.future-grant","aliases":[],"routes":["harness.control-mcp"]} -->

## Future grant requirements

Any future mutation must be mediated by the single authoritative daemon and satisfy all of these controls before dispatch:

1. An explicit user action names one bounded operation and its visible target.
2. The daemon resolves one canonical project, place, Studio, and source fingerprint without ambiguity.
3. An opaque, single-use authorization is bound to the project identity, place identity, expected fingerprint, operation class, request digest, issuing renderer/session, and a short expiry.
4. Server-owned validation checks arguments, scope, current state, ownership, rate limits, and operation-specific preconditions.
5. The operation uses a fixed typed implementation. No generic shell, filesystem, protocol, Studio tool, or Luau execution escape hatch is permitted.
6. The daemon records a bounded audit entry and a recovery point before committing any durable or externally visible change.
7. Cancellation, timeout, disconnect, renderer replacement, project replacement, and shutdown revoke unused authority and clean up owned resources.

Authorizations must not be reusable, transferable across renderers, widened after issue, or inferred from earlier approvals. Read-only refresh and context operations must never mint them.

<!-- context-section {"id":"context.mutation-authorization-model.operation-classes","aliases":[],"routes":["harness.control-mcp","harness.recovery"]} -->

## Operation classes

The future design must keep separate authorization classes for local source edits, Studio DataModel edits, Rojo lifecycle/sync actions, bounded test-state transitions, persistent data changes, asset operations, packaging, release creation, and publication. Approval for one class cannot authorize another. Irreversible or externally visible actions require a separate final confirmation after validation and preview.

No operation class is implemented by this document.

<!-- context-section {"id":"context.mutation-authorization-model.failure","aliases":[],"routes":["harness.security","harness.diagnostics"]} -->

## Failure behavior

Missing, expired, duplicated, cross-session, wrong-project, wrong-place, fingerprint-mismatched, or ambiguous authorization must fail closed before side effects. A failure response must expose a stable category and safe recovery guidance without raw paths, process IDs, tokens, credentials, source bodies, or provider output. Unknown state is not approval.

<!-- context-section {"id":"context.mutation-authorization-model.unknowns","aliases":[],"routes":["harness.control-mcp"]} -->

## Unresolved decisions

- `TODO: Confirm:` the recovered Roblox Project Control MCP specification, version negotiation, identity model, and exact mutation methods.
- `TODO: Confirm:` which operation classes require an additional native confirmation surface and which are categorically prohibited.
- `TODO: Confirm:` authorization lifetime, replay storage, crash recovery, audit retention, and multi-window semantics.
- `TODO: Confirm:` rollback guarantees for source, Studio, persistence, assets, releases, and publication before any matching operation is implemented.
