<!-- context-document {"id":"context.test-execution-policy","title":"Test Execution Policy","scope":"test-orchestration","status":"planned-inactive","aliases":["studio test policy","test execution"],"routes":["harness.test-orchestrator","harness.validation"],"sourceIds":[],"codePaths":["package.json","scripts","crates/control-cli/tests","apps/desktop/renderer"],"tests":["test","crates/control-cli/tests","apps/desktop/renderer"],"lastVerifiedCommit":null} -->

# Test Execution Policy

Current automated evidence covers source-tree JavaScript/TypeScript, renderer, Rust, schema, build, Electron preload/UI, and host-protocol checks. Phase 10-B Studio/Rojo work is read-only connection observation. It does not authorize Play, Jest-in-Studio, arbitrary Luau execution, source mutation, save, or publish.

<!-- context-section {"id":"context.test-execution-policy.tiers","aliases":[],"routes":["harness.test-orchestrator","harness.validation"]} -->

## Evidence tiers

1. **Static and generated checks:** format, lint, typecheck, schema/fixture fingerprints, deterministic context generation, source-fingerprint check, policy searches, and diff review.
2. **Local process tests:** JavaScript/Rust unit and integration tests, release builds, exact-child protocol smoke, Electron preload smoke, and bounded UI capture.
3. **Edit-state observation:** exact phase-owned Studio identity, typed Edit proof, read-only source fingerprint, bounded console query, screenshot privacy review, and graceful MCP cleanup.
4. **Rojo connection observation:** exact owned process/listener, correct project/plugin/Studio binding, unchanged source/build fingerprints, and cleanup. This is not synchronization proof.
5. **Future controlled Studio tests:** mutation-authorized fixture sync, Edit test execution, bounded Play transitions, client/server evidence, teardown, and restoration. This tier is unavailable.
6. **Packaging and release acceptance:** installed/portable runtime, host discovery, upgrade/uninstall, signing, rollback, and publication gates. This tier is unavailable.

Passing one tier cannot be reported as passing a later tier.

<!-- context-section {"id":"context.test-execution-policy.studio-state","aliases":[],"routes":["harness.test-orchestrator","harness.studio-mcp-client"]} -->

## Future Studio test state machine

A future test orchestrator must own one exact project/Studio/Rojo lease and declare the required state for every step. It must verify Edit before preparation, enter Play only through a fixed typed operation with explicit authorization, distinguish Client and Server evidence, stop Play in `finally`, wait for unambiguous Edit restoration, and revoke the lease on any mismatch.

No test may depend on generic `execute_luau`, hidden production scripts, credential access, localhost polling from experience code, unrestricted `loadstring`, or unbounded console scraping. Test fixtures and helpers must stay development-only and be excluded from production mapping where required.

<!-- context-section {"id":"context.test-execution-policy.cleanup","aliases":[],"routes":["harness.test-orchestrator","harness.recovery"]} -->

## Bounds and cleanup

Every test run needs fixed deadlines, output limits, suite/test counts, cancellation, exact child ownership, and cleanup for listeners, connections, tasks, temporary instances, Play state, Rojo, Studio MCP, and the task-owned Studio. A forced stop, lingering process/listener, ambiguous state, fingerprint drift, or failed restoration makes the run incomplete even if assertions passed.

<!-- context-section {"id":"context.test-execution-policy.reporting","aliases":[],"routes":["harness.validation","harness.diagnostics"]} -->

## Reporting

Record exact commands, versions, commit/tree state, counts, markers, timestamps, evidence paths, skipped tiers, failures, cleanup, and manual visual checks. Never call a check successful unless its exact command completed successfully. Keep automated evidence separate from live manual behavior.

<!-- context-section {"id":"context.test-execution-policy.unknowns","aliases":[],"routes":["harness.test-orchestrator"]} -->

## Unresolved decisions

- `TODO: Confirm:` the future test RPCs, lease schema, timeout/cancellation semantics, and accepted Studio/Jest harness.
- `TODO: Confirm:` which tests require Edit, Play Client, Play Server, multi-client, or a staging environment.
- `TODO: Confirm:` data-store, purchase, messaging, memory-store, HTTP, and external-service isolation for test runs.
- `TODO: Confirm:` CI availability for real Studio tests and how those results are separated from local manual evidence.
