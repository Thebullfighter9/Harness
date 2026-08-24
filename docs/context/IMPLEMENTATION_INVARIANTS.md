<!-- context-document {"id":"context.implementation-invariants","title":"Implementation Invariants","scope":"harness","status":"current","aliases":["non-negotiable rules"],"routes":["project-architecture.current","code-quality.general","security.trust-boundaries","testing.general"],"sourceIds":[],"codePaths":["AGENTS.md"],"tests":["test","crates/control-cli/tests"],"lastVerifiedCommit":null} -->

# Implementation Invariants

These invariants apply unless an accepted requirement deliberately changes a public contract with migration, tests, and rollback.

<!-- context-section {"id":"project-architecture.current","aliases":[],"routes":["project-architecture.current"]} -->

## Authoritative architecture

One authoritative daemon owns mutable control state for a canonical project. Electron and future adapters are clients; they must not start parallel Studio controllers, Rojo supervisors, databases, test orchestrators, or asset queues.

<!-- context-section {"id":"code-quality.general","aliases":[],"routes":["code-quality.general"]} -->

## Complete focused changes

Preserve public APIs unless intentionally versioned. Reuse existing utilities, handle failures and cleanup, avoid placeholder core implementations, and keep work focused. Every child, task, timer, listener, stream, lease, and temporary file needs a named owner and terminal cleanup.

<!-- context-section {"id":"security.trust-boundaries","aliases":[],"routes":["security.trust-boundaries"]} -->

## Trust boundaries

The renderer receives only named runtime-validated preload operations and opaque tokens. It receives no raw roots, PIDs, arbitrary commands, shell, filesystem, environment, credentials, cookies, or generic transport. Client-provided Roblox gameplay values are never authoritative.

<!-- context-section {"id":"testing.general","aliases":[],"routes":["testing.general"]} -->

## Validation honesty

Report only commands that actually ran. A mock is not Studio evidence; Edit is not Play; a build is not package acceptance; and process detection is not control eligibility. Missing validators remain unavailable or unknown.

<!-- context-section {"id":"context.implementation-invariants.fail-closed","aliases":[],"routes":["context.implementation-invariants.fail-closed"]} -->

## Fail closed

Protocol version/fingerprint mismatch, ambiguous project or Studio identity, wrong place, fingerprint mismatch, stale renderer tokens, oversized input, and missing authorization block the operation. Prompt and model-turn operations remain disabled while blocker 0004 is open.

<!-- context-section {"id":"context.implementation-invariants.roblox","aliases":[],"routes":["context.implementation-invariants.roblox"]} -->

## Roblox authority

Server code owns currency, inventory, damage, rewards, progression, purchases, permissions, and persistent data. Validate remote type, size, range, ownership, state, cooldown, distance, replay, and rate where relevant. `TODO: Confirm` the target project's actual contracts before implementation.
