<!-- context-document {"id":"context.index","title":"Context Documentation Index","scope":"documentation","status":"current","aliases":["context index","knowledge index"],"routes":["documentation.context-system"],"sourceIds":[],"codePaths":["context","scripts/generate-context.mjs"],"tests":["test/context-router.test.js","test/context-generation.test.js"],"lastVerifiedCommit":null} -->

# Context Documentation Index

This directory is the canonical human-readable context layer for RBX Control. The machine-readable registries live in `context/`; generated evidence inventories live in `docs/generated/`. Routing is read-only and never authorizes source, Studio, project, publishing, or external-system mutation.

<!-- context-section {"id":"context.index.reading-order","aliases":[],"routes":["documentation.context-system"]} -->

## Reading order

Start with [Source of truth](SOURCE_OF_TRUTH.md), then [Context router](CONTEXT_ROUTER.md), then the smallest domain section selected by `context/context-routes.json`. Use [Current architecture](CURRENT_ARCHITECTURE.md) for implemented harness behavior and [Known limitations](KNOWN_LIMITATIONS.md) before claiming a capability.

<!-- context-section {"id":"context.index.artifacts","aliases":[],"routes":["documentation.context-system"]} -->

## Artifact map

Authored policies and domain context are under this directory. Reusable records are under `templates/`. The route, entity, source, conflict, and section registries are versioned JSON. Run `node scripts/generate-context.mjs --check` to detect drift without writing.

<!-- context-section {"id":"context.index.boundary","aliases":[],"routes":["security.trust-boundaries"]} -->

## Authority boundary

These documents describe and route evidence. They do not change Host Protocol authority, enable Codex turns, select Studio, start Rojo, run tests in Studio, publish assets, or accept packages.
