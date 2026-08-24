<!-- context-document {"id":"context.router","title":"Context Router","scope":"documentation","status":"current","aliases":["router","context planner"],"routes":["documentation.context-system"],"sourceIds":[],"codePaths":["context/context-routes.json","scripts/generate-context.mjs"],"tests":["test/context-router.test.js","test/context-generation.test.js"],"lastVerifiedCommit":null} -->

# Context Router

The router produces a bounded read-only context plan. It selects evidence; it does not answer by inventing missing project facts and does not modify source.

<!-- context-section {"id":"documentation.context-system","aliases":[],"routes":["documentation.context-system"]} -->

## Routing contract

Inputs are an opaque active-project token and a bounded question. Output fields are `projectToken`, `question`, `classification`, `routes`, `entities`, `documents`, `sections`, `codeSearches`, `tests`, `officialSources`, `conflicts`, `unknowns`, `verificationState`, `estimatedContextBytes`, `currentCapabilities`, and `currentLimitations`.

<!-- context-section {"id":"context.router.algorithm","aliases":[],"routes":["context.router.algorithm"]} -->

## Resolution algorithm

Identify the active project and harness/game scope; classify question type; score bounded routes; resolve confirmed entity IDs and aliases; include the source-of-truth policy; select the smallest mandatory sections; add bounded source and test searches; identify official verification areas; attach recorded conflicts and unknowns; estimate size; return without mutation.

<!-- context-section {"id":"context.router.classes","aliases":[],"routes":["context.router.classes"]} -->

## Context classes

Supported top-level classes are `harness`, `roblox-platform`, `game-system`, `game-entity`, `project-architecture`, `code-quality`, `security`, `performance`, `testing`, `debugging`, `tooling`, `packaging`, `assets`, `release`, `documentation`, and `historical`.

<!-- context-section {"id":"context.router.matching","aliases":[],"routes":["context.router.matching"]} -->

## Route and entity matching

Route matches use authored aliases and phrases; ties are deterministic. Entity resolution accepts only confirmed registry records. A phrase such as “specific vehicle” without a confirmed ID selects shared vehicle context and adds `TODO: Confirm`; it never manufactures an entity.

<!-- context-section {"id":"context.router.bounds","aliases":[],"routes":["context.router.bounds"]} -->

## Plan bounds

The registry caps a UTF-8 question at 1,024 bytes; routes at 8; entities at 4; documents at 8; sections at 12; code and test searches at 12 each; official excerpts at 5; conflicts and unknowns at 8 each; and the serialized plan at 65,536 bytes.

<!-- context-section {"id":"context.router.packaging","aliases":[],"routes":["context.router.packaging"]} -->

## Packaging disambiguation

Desktop Electron packaging, Windows installers, portable archives, bundled binaries, Rojo place builds, Roblox models/packages/assets/plugins, Wally libraries, test harnesses, release candidates, publishing, signing, and licenses use distinct route IDs.

<!-- context-section {"id":"context.router.platform-verification","aliases":[],"routes":["context.router.platform-verification"]} -->

## Platform verification

A platform route selects an official source area, not a pre-approved conclusion. The exact destination page or member still needs review. Use `TODO: Verify` for unresolved platform behavior and never treat a changed or reachable cache entry as current by itself.
