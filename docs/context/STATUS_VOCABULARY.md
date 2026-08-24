<!-- context-document {"id":"context.status-vocabulary","title":"Status Vocabulary","scope":"documentation","status":"current","aliases":["status meanings"],"routes":["harness.host-state"],"sourceIds":[],"codePaths":["protocol/rbx-control-host-v1.schema.json","crates/control-cli/src/host/model.rs"],"tests":["crates/control-cli/tests/host_contract.rs"],"lastVerifiedCommit":null} -->

# Status Vocabulary

Use status and evidence as separate dimensions. Never display absent validation as passed.

<!-- context-section {"id":"context.status-vocabulary.availability","aliases":[],"routes":["harness.host-state"]} -->

## Availability

`ready` means the provider met its current read-only contract; `degraded` means partial evidence or a known mismatch; `unavailable` means the capability could not be used; `unknown` means evidence is insufficient. The host can also be `shutting_down` during owned cleanup.

<!-- context-section {"id":"context.status-vocabulary.evidence","aliases":[],"routes":["context.status-vocabulary.evidence"]} -->

## Evidence

`verified` satisfies the defined check; `observed` records a direct but incomplete observation; `inferred` is derived from stronger facts without direct proof; `unknown` lacks sufficient evidence. Evidence never upgrades availability automatically.

<!-- context-section {"id":"context.status-vocabulary.ownership","aliases":[],"routes":["context.status-vocabulary.ownership"]} -->

## Ownership

`appOwned`, `phaseOwned`, `previousTaskOwned`, `userOwned`, and `unknown` are distinct. Detection alone does not grant control eligibility. Unknown or user-owned Studio processes are not controlled by this phase.

<!-- context-section {"id":"context.status-vocabulary.verification","aliases":[],"routes":["context.status-vocabulary.verification"]} -->

## Documentation verification

Use `verified-current`, `verified-with-limitations`, `needs-review`, `conflicted`, `superseded`, `removed`, `unavailable`, `unverified`, `project-specific`, or `not-applicable` for researched claims. A cached source normally begins as `needs-review`, not current.
