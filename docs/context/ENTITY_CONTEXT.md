<!-- context-document {"id":"context.entity","title":"Entity Context","scope":"game-entity","status":"current","aliases":["exact entity routing"],"routes":["game-entity.exact"],"sourceIds":[],"codePaths":["context/context-entities.json"],"tests":["test/context-router.test.js"],"lastVerifiedCommit":null} -->

# Entity Context

Exact entity context is evidence-backed. The current smoke project confirms no gameplay vehicle, weapon, ability, item, NPC, enemy, boss, quest, map, zone, shop, currency, game mode, UI screen, service, controller, module, remote, or data-schema entity record.

<!-- context-section {"id":"game-entity.exact","aliases":[],"routes":["game-entity.exact"]} -->

## Exact entity resolution

Match only a confirmed stable ID, display name, or alias. Select at most four entities. When a question asks for “one specific vehicle” or “one specific weapon” without a confirmed match, select shared system routes and return `TODO: Confirm exact entity identity`; do not create a placeholder confirmed entity.

<!-- context-section {"id":"context.entity.record","aliases":[],"routes":["context.entity.record"]} -->

## Entity record

A confirmed record includes entity type, stable ID, display name, aliases, tags, source/configuration/DataModel paths, documents, tests, owner, status, and last indexed commit. Vehicle records additionally document chassis, engine, drivetrain, transmission, suspension, wheels/tires, steering, braking, seats, input, camera, ownership, damage, customization, data, assets, issues, and verification status.

<!-- context-section {"id":"context.entity.selection","aliases":[],"routes":["context.entity.selection"]} -->

## Selection behavior

A specific weapon selects the exact weapon, shared weapon system, relevant combat subsection, source files, tests, and current official APIs actually used. A specific vehicle selects its record plus only relevant component sections. It never loads every entity.

<!-- context-section {"id":"context.entity.lifecycle","aliases":[],"routes":["context.entity.lifecycle"]} -->

## Index lifecycle

Add a confirmed entity only after project evidence identifies it. Update aliases carefully, preserve stable IDs, invalidate stale source paths, and regenerate the section and generated context indexes after a documented implementation change.
