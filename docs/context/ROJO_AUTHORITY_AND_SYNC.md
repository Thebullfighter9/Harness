<!-- context-document {"id":"context.rojo-authority-and-sync","title":"Rojo Authority and Synchronization","scope":"rojo-control","status":"planned-inactive","aliases":["rojo authority","rojo sync proof"],"routes":["harness.rojo-supervisor","harness.control-mcp"],"sourceIds":[],"codePaths":["config/roblox-toolchain.lock.json","crates/control-cli/src/host/providers.rs"],"tests":["crates/control-cli/tests","test/roblox-toolchain-doctor.test.js"],"lastVerifiedCommit":null} -->

# Rojo Authority and Synchronization

The current host reports Rojo observations only. It does not own a Rojo child, connect a Studio plugin, or prove synchronization. This contract limits a future daemon-owned implementation and does not enable it.

<!-- context-section {"id":"context.rojo-authority-and-sync.owner","aliases":[],"routes":["harness.rojo-supervisor","harness.security"]} -->

## Single owner

Only the authoritative daemon may start, stop, restart, or lease the project Rojo server. The renderer, preload, Codex adapter, Studio plugin, and validation scripts are clients or evidence sources, never parallel lifecycle owners. A future start must use the exact locked executable, canonical reviewed project file, fixed loopback address, fixed bounded port, `shell: false`, and a minimal environment.

The owner must retain the exact process handle, PID/start time, command digest, project identity, endpoint, and listener ownership. It must never stop a pre-existing or user-owned Rojo process.

<!-- context-section {"id":"context.rojo-authority-and-sync.connection","aliases":[],"routes":["harness.rojo-supervisor","harness.studio-mcp-client"]} -->

## Connection is not sync proof

A running process, open loopback listener, visible plugin, connected status, matching project name, or successful Studio read proves only the corresponding observation. Synchronization requires source-backed evidence tied to the exact project, process, plugin, Studio lease, and fingerprint.

Phase 10-B may observe a connection while disk and built-place hashes remain unchanged. Because it intentionally performs no source mutation, it must not claim a round trip, applied delta, write direction, conflict resolution, or restart recovery.

<!-- context-section {"id":"context.rojo-authority-and-sync.future-proof","aliases":[],"routes":["harness.rojo-supervisor","harness.validation"]} -->

## Future synchronization proof

A later mutation-authorized proof must define the authoritative direction and use a reversible fixture change. It must capture pre-state, exact source fingerprint, expected mapped instance, bounded delta, plugin acknowledgement, post-state, and restoration. Unexpected filesystem or DataModel changes, wrong root, endpoint drift, duplicate listener, fingerprint mismatch, or ambiguous Studio identity must abort and trigger bounded recovery.

Generated fingerprint scripts must be updated only by the explicit fingerprint workflow. A convenience serve wrapper that changes source before launch cannot be used as neutral connection evidence.

<!-- context-section {"id":"context.rojo-authority-and-sync.cleanup","aliases":[],"routes":["harness.rojo-supervisor","harness.recovery"]} -->

## Cleanup and restart

Disconnect the exact plugin session before stopping the owned Rojo child. Attempt graceful termination, then bounded exact-tree cleanup if required. Verify the process and listener are gone, revoke the lease, and preserve user-owned Studio sessions. Restart recovery is successful only when the same canonical project and expected fingerprint are re-established without hidden source changes.

<!-- context-section {"id":"context.rojo-authority-and-sync.unknowns","aliases":[],"routes":["harness.rojo-supervisor"]} -->

## Unresolved decisions

- `TODO: Confirm:` the accepted plugin/version handshake fields and exact connection-state evidence for the target Studio version.
- `TODO: Confirm:` Rojo project ownership, sync direction, collision/conflict policy, write filtering, and restart semantics.
- `TODO: Confirm:` how multiple places, packages, sourcemaps, binary assets, and unsaved Studio state affect synchronization eligibility.
- `TODO: Confirm:` the final bounded port-allocation and stale-listener recovery policy.
