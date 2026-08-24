# Decision 0001: One Project Daemon and One Normal Write Path

Status: Accepted for the ownership invariant; protocol details need review

Date: 2026-08-22

## Context

The desktop UI, Codex MCP adapter, Studio MCP client, Rojo, tests, recovery, assets, and release preparation all need a consistent project and Studio identity. Independent controllers would race, duplicate child processes and state, and bypass a common approval/recovery boundary. The earlier Project Control MCP specification referenced by the master prompt is currently unavailable, so exact wire details cannot yet be finalized.

## Decision

- Exactly one project-scoped Roblox Control Daemon owns mutable control state, SQLite, process supervision, Studio selection, Rojo, tests, recovery, asset queues, and release preparation.
- Electron and `roblox-control mcp` are clients of that same daemon.
- Only the daemon communicates with Studio MCP.
- Normal Codex mutations flow through Roblox Control MCP. Raw Studio MCP is not exposed as a second normal write-capable server.
- Canonical project identity and a single-instance lease prevent duplicate ownership. Version or identity mismatch fails closed.
- Mutations require typed validation, explicit project and Studio identity, the applicable approval, a correlation identifier, timeout, cancellation, bounded output, and an observable terminal result.
- Reconnection uses an authoritative snapshot plus sequenced bounded events; clients do not own hidden parallel state.

## Rejected alternatives

- One daemon per client: duplicates ownership, processes, state, and recovery.
- Desktop-only ownership: makes control depend on window lifetime and leaves MCP without a stable owner.
- Raw Studio MCP and control MCP both writing: bypasses centralized identity, policy, approval, and recovery.
- An unauthenticated local HTTP command server: adds an unnecessary browser/network attack surface.

## Deferred details

`TODO: Confirm` the named-pipe name and ACL, discovery and instance-lock algorithm, wire envelopes, schema negotiation, identity derivation, exact MCP tools, error taxonomy, lease/idempotency rules, retention limits, and asset/release authorization semantics against the missing prior specification.

## Rollback

The verified upstream baseline commit and archive remain the recovery path. Do not restore the retired product runtime inside the active RBX Control tree or create a second write-capable control path.
