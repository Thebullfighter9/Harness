<!-- context-document {"id":"context.known-limitations","title":"Known Limitations","scope":"documentation","status":"current","aliases":["current blockers"],"routes":["performance.general","performance.memory-lifetime"],"sourceIds":[],"codePaths":[],"tests":[],"lastVerifiedCommit":null} -->

# Known Limitations

These limits prevent capability inflation. They are current at the documented source revision and must be rechecked after implementation changes.

<!-- context-section {"id":"context.known-limitations.host","aliases":[],"routes":["context.known-limitations.host"]} -->

## Read-only host boundary

Host Protocol 1.0 remains the implemented read-only observation baseline, and additive Host Protocol 1.1 provides bounded read-only context operations in the current working phase. Context operations require exact compatible 1.1 negotiation and do not authorize mutation. Studio mutation, Studio selection authority, Rojo control, Play control, asset upload, release publishing, and recovery mutation are unavailable.

<!-- context-section {"id":"context.known-limitations.codex","aliases":[],"routes":["context.known-limitations.codex"]} -->

## Codex restriction

Blocker 0004 remains open. Thread creation, thread resumption for a secure turn, prompt submission, and model turns are disabled. Context planning must not call a model turn.

<!-- context-section {"id":"context.known-limitations.integration","aliases":[],"routes":["context.known-limitations.integration"]} -->

## Real integration evidence

Current provider observations cannot by themselves prove a phase-owned signed Studio, selected place, Studio MCP client transport, plugin connection, Rojo synchronization, Edit DataModel fingerprint, Play behavior, or cleanup of a phase-owned connection gate.

The bounded Phase 10-B read-only Studio MCP retry did not pass: the returned `script_read` line numbering could not be parsed as an exact sequential source fingerprint. The task-owned Studio was closed without saving, the protected pre-existing Studio was left untouched, and no outer success marker was emitted. The retry allowance is exhausted, so a future explicitly authorized gate run must first capture and fixture the current read-only payload shape. The dependent Rojo observation was not run.

<!-- context-section {"id":"context.known-limitations.delivery","aliases":[],"routes":["context.known-limitations.delivery"]} -->

## Delivery boundary

The local Phase 10-B implementation may be committed, but public push remains blocked by the open remote-history privacy review. No push, release, package, publish, upload, or history rewrite is authorized by this phase.

<!-- context-section {"id":"context.known-limitations.packaging","aliases":[],"routes":["context.known-limitations.packaging"]} -->

## Packaging

Package metadata exists, but no packaged-runtime acceptance is claimed. Bundled-host discovery, installer/portable outputs, metadata inspection, packaged smoke, signing state, and owned-process cleanup still require direct evidence.

<!-- context-section {"id":"performance.general","aliases":[],"routes":["performance.general"]} -->

## Performance conclusions

No performance optimization is claimed by this context layer. Require a measurable symptom, controlled baseline, appropriate profiler, comparable before/after measurements, and correctness validation.

<!-- context-section {"id":"performance.memory-lifetime","aliases":[],"routes":["performance.memory-lifetime"]} -->

## Memory and lifecycle conclusions

A “player lifecycle memory leak” question is routed for investigation only. Require a retention path or repeatable non-stabilizing growth tied to join/leave, respawn, events, tasks, caches, or references. `TODO: Confirm` the target project and reproduction; `TODO: Verify` current platform tooling when it affects the method.

<!-- context-section {"id":"context.known-limitations.platform","aliases":[],"routes":["context.known-limitations.platform"]} -->

## Platform facts

The source registry is a routing manifest, not a verified mirror. API lifecycle, security, thread-safety, yielding, quotas, rollout, and exact behavior remain `TODO: Verify` until the focused current official page and, when needed, a versioned reproduction are reviewed.

<!-- context-section {"id":"context.known-limitations.project-onboarding","aliases":["project onboarding inventory"],"routes":["project-architecture.current","documentation.context-system"]} -->

## Per-project onboarding inventory

For every target project, `TODO: Confirm` repository roots, Rojo/source mapping, bootstrap and initialization order, module taxonomy, shared contracts, network abstraction and remote contracts, persistence/profile library and schemas, cleanup utility and ownership rules, strict-mode/lint/format policy, packages and generated code, test commands and environments, staging, deployment, monitoring, and rollback. The development-only smoke project does not establish those choices for another experience.
