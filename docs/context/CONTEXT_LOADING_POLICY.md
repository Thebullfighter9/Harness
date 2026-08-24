<!-- context-document {"id":"context.loading-policy","title":"Context Loading Policy","scope":"documentation","status":"current","aliases":["loading limits"],"routes":["documentation.context-system","debugging.root-cause"],"sourceIds":[],"codePaths":["scripts/generate-context.mjs"],"tests":["test/context-router.test.js"],"lastVerifiedCommit":null} -->

# Context Loading Policy

Load the smallest evidence set that can support the decision. Bounds are security and reliability controls, not merely token optimizations.

<!-- context-section {"id":"context.loading-policy.minimum","aliases":[],"routes":["context.loading-policy.minimum"]} -->

## Minimum sufficient loading

Load one router document, one source-of-truth document, up to three required domain documents, up to two entity documents, and up to two optional project documents, subject to the overall eight-document cap. Prefer a stable section reference over a whole large document.

<!-- context-section {"id":"context.loading-policy.search","aliases":[],"routes":["context.loading-policy.search"]} -->

## Search selection

Search current source and tests only with bounded hints. Treat a search hit as a candidate until its symbol and surrounding ownership are inspected. Do not load the complete Roblox documentation snapshot for an ordinary question.

<!-- context-section {"id":"debugging.root-cause","aliases":[],"routes":["debugging.root-cause"]} -->

## Root-cause debugging

Start with a reproducible symptom and current project evidence. Separate observation, hypothesis, and confirmed cause. A large allocation, connection, task, table, or heuristic match is not a confirmed leak or defect. Require a retention path or repeatable non-stabilizing growth before calling a memory leak.

<!-- context-section {"id":"context.loading-policy.failure","aliases":[],"routes":["context.loading-policy.failure"]} -->

## Failure and truncation

If selection would exceed a cap, return the highest-ranked safe subset and an explicit unknown. Reject oversized questions and plans. Do not silently truncate identifiers, paths, errors, or evidence in a way that changes meaning.
