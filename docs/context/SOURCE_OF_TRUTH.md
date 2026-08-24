<!-- context-document {"id":"context.source-of-truth","title":"Source of Truth","scope":"documentation","status":"current","aliases":["truth policy","evidence precedence"],"routes":["documentation.context-system","historical.milestones"],"sourceIds":[],"codePaths":[],"tests":[],"lastVerifiedCommit":null} -->

# Source of Truth

Use the precedence for the kind of question being answered. Record a conflict instead of silently selecting the more convenient statement. A source's existence or reachability is not verification.

<!-- context-section {"id":"context.source-of-truth.implementation","aliases":[],"routes":["context.source-of-truth.implementation"]} -->

## Current implementation precedence

For current implementation questions use: (1) generated schemas and machine-readable contracts, (2) current source, (3) current automated tests, (4) current runtime evidence, (5) canonical current project documentation, (6) accepted architecture decisions, (7) current official external documentation, (8) historical milestones, (9) verified community findings, (10) unverified community discussion, and (11) assumptions.

<!-- context-section {"id":"context.source-of-truth.intent","aliases":[],"routes":["context.source-of-truth.intent"]} -->

## Intended behavior precedence

For intended behavior use: (1) accepted product requirements, (2) accepted feature specifications, (3) accepted architecture and security decisions, (4) current implementation, and (5) historical plans. Intended behavior is not evidence that a capability exists.

<!-- context-section {"id":"context.source-of-truth.interpretation","aliases":[],"routes":["context.source-of-truth.interpretation"]} -->

## Evidence interpretation

Source code describes implementation. Requirements describe intent. Tests establish only the cases and environments exercised. A passing mock does not prove real Studio integration; an Edit-mode check does not prove Play behavior. A historical milestone can be stale. Community popularity is not proof. Official documentation can still require version, member-level, security-tag, and rollout review.

<!-- context-section {"id":"historical.milestones","aliases":[],"routes":["historical.milestones"]} -->

## Historical evidence

Milestones and evidence captures preserve what was observed at a point in time. They do not override a current contract or source file. Use them to reconstruct decisions and regressions, and label any unverified carry-forward claim.

<!-- context-section {"id":"context.source-of-truth.local-corpus","aliases":["Roblox documentation corpus","house standards"],"routes":["roblox.platform.engine-api","documentation.context-system"]} -->

## Local Roblox documentation corpus

A separately supplied local Roblox documentation corpus may provide secondary generic guidance and house standards, including curated guides, PDF extracts, source manifests, and a platform verification register. Do not copy or mirror that private corpus into this repository or its bounded cache. Project contracts, source, tests, and runtime evidence remain authoritative for this project; current focused first-party pages remain authoritative for volatile API members, limits, security, deprecation, rollout, and status. PDF-derived material is a house standard, not proof that a platform fact is current.

<!-- context-section {"id":"context.source-of-truth.conflicts","aliases":[],"routes":["context.source-of-truth.conflicts"]} -->

## Conflict handling

Put structured conflicts in `context/context-conflicts.json` with both sources, current behavior, intended behavior, impact, confidence, and next verification action. Do not rewrite either side merely to remove the disagreement.
