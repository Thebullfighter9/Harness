<!-- context-document {"id":"context.game-system","title":"Game System Context","scope":"game-system","status":"current","aliases":["game systems"],"routes":["game.character","game.movement","game.camera","game.inventory","game.equipment","game.items","game.economy","game.shops","game.rewards","game.progression","game.quests","game.match","game.round","game.lobby","game.matchmaking","game.world","game.interactions","game.npc","game.enemy-ai","game.combat","game.vehicles","game.weapons","game.abilities","game.status-effects","game.building","game.admin","game.analytics","game.ui","game.input","game.audio","game.animation","game.combat.architecture","game.combat.server-authority","game.combat.health","game.combat.damage","game.combat.melee","game.combat.ranged","game.combat.projectiles","game.combat.hit-detection","game.combat.hitboxes","game.combat.raycasting","game.combat.cooldowns","game.combat.combos","game.combat.blocking","game.combat.parrying","game.combat.abilities","game.combat.status-effects","game.combat.team-rules","game.combat.kill-credit","game.combat.rewards","game.combat.animation","game.combat.effects","game.combat.camera","game.combat.networking","game.combat.anti-abuse","game.combat.performance","game.combat.testing","game.vehicles.architecture","game.vehicles.chassis","game.vehicles.body","game.vehicles.engine","game.vehicles.motor","game.vehicles.transmission","game.vehicles.drivetrain","game.vehicles.differential","game.vehicles.axles","game.vehicles.suspension","game.vehicles.spring-damper","game.vehicles.wheels","game.vehicles.tires","game.vehicles.traction","game.vehicles.steering","game.vehicles.brakes","game.vehicles.handbrake","game.vehicles.seats","game.vehicles.input","game.vehicles.mobile-input","game.vehicles.gamepad-input","game.vehicles.camera","game.vehicles.physics","game.vehicles.network-ownership","game.vehicles.replication","game.vehicles.damage","game.vehicles.repair","game.vehicles.fuel","game.vehicles.customization","game.vehicles.paint","game.vehicles.upgrades","game.vehicles.audio","game.vehicles.effects","game.vehicles.spawn","game.vehicles.despawn","game.vehicles.persistence","game.vehicles.shop","game.vehicles.performance","game.vehicles.testing"],"sourceIds":[],"codePaths":["context/context-entities.json"],"tests":[],"lastVerifiedCommit":null} -->

# Game System Context

These sections are routing guidance for a future confirmed Roblox project, not claims that the development-only toolchain smoke project contains these systems. Resolve exact project evidence before implementation and load only the smallest relevant subsection.

<!-- context-section {"id":"game.character","aliases":[],"routes":["game.character"]} -->

## Game Character

Resolve player/character ownership, join/leave, respawn/replacement, bootstrap, tools, references, connections, tasks, cleanup, and tests. The smoke project only proves a minimal client/server fingerprint flow; it is not a character-system design.

<!-- context-section {"id":"game.movement","aliases":[],"routes":["game.movement"]} -->

## Game Movement

Resolve input, client prediction, server validation, character state, physics, mobile/gamepad/accessibility, animation, networking, cleanup, and measurable performance. Do not invent movement values or controllers.

<!-- context-section {"id":"game.camera","aliases":[],"routes":["game.camera"]} -->

## Game Camera

Camera presentation is normally client-owned. Resolve modes, target/subject, transitions, respawn, input, accessibility/motion, effects, cleanup, and tests. Do not couple it to persistent data unless the product requirement does.

<!-- context-section {"id":"game.inventory","aliases":[],"routes":["game.inventory"]} -->

## Game Inventory

The server owns inventory truth. Resolve schema, item IDs, grants/removals, capacity, equip/use rules, remotes, persistence/migration, transactions, reconciliation, UI, abuse cases, and tests.

<!-- context-section {"id":"game.equipment","aliases":[],"routes":["game.equipment"]} -->

## Game Equipment

Resolve equip authority, allowed slots, ownership, prerequisites, character replacement, replication, animations/effects, cleanup, persistence, and tests. Never accept client-provided ownership or stats.

<!-- context-section {"id":"game.items","aliases":[],"routes":["game.items"]} -->

## Game Items

Use stable confirmed IDs and server-owned effects. Resolve catalog/source, stackability, lifecycle, validation, persistence, UI, assets, localization, analytics, and tests. Do not create items from question wording.

<!-- context-section {"id":"game.economy","aliases":[],"routes":["game.economy"]} -->

## Game Economy

The server owns currency, prices, rewards, sinks, purchases, and durable reconciliation. Resolve schema/migrations, idempotency, limits, abuse, receipts, analytics, rollback, and tests.

<!-- context-section {"id":"game.shops","aliases":[],"routes":["game.shops"]} -->

## Game Shops

The server determines catalog availability, price, ownership, and grants. Resolve shop entity, currency/product type, prerequisites, transaction idempotency, failures, persistence, UI, and tests.

<!-- context-section {"id":"game.rewards","aliases":[],"routes":["game.rewards"]} -->

## Game Rewards

The server calculates and grants rewards. Resolve event source, eligibility, amount source, caps, duplicates, persistence, rollback, analytics, and abuse tests. Never accept a client-provided reward.

<!-- context-section {"id":"game.progression","aliases":[],"routes":["game.progression"]} -->

## Game Progression

Resolve authoritative progression schema, calculations, unlocks, migrations, save failure, reconciliation, rollback, UI, analytics, and tests. `TODO: Confirm` the project's data library and versioning.

<!-- context-section {"id":"game.quests","aliases":[],"routes":["game.quests"]} -->

## Game Quests

Resolve stable quest IDs, authoritative state machine, objectives, event validation, rewards, persistence, reset schedule, localization, UI, and tests. Do not invent quests.

<!-- context-section {"id":"game.match","aliases":[],"routes":["game.match"]} -->

## Game Match

Resolve match state machine, ownership, participants, teams, transitions, timeouts, disconnect/rejoin, cleanup, rewards, analytics, and deterministic tests.

<!-- context-section {"id":"game.round","aliases":[],"routes":["game.round"]} -->

## Game Round

Resolve round lifecycle separately from the broader match, including start criteria, timers, terminal conditions, cancellation, respawn, rewards, cleanup, and tests.

<!-- context-section {"id":"game.lobby","aliases":[],"routes":["game.lobby"]} -->

## Game Lobby

Resolve lobby state, readiness, team/party rules, matchmaking handoff, teleport failures, UI, rejoin, cleanup, and tests.

<!-- context-section {"id":"game.matchmaking","aliases":[],"routes":["game.matchmaking"]} -->

## Game Matchmaking

Resolve queue, party/team/skill constraints, authority, cross-server coordination, teleport, idempotency, timeouts, cancellation, rejoin, observability, and tests. Verify current platform services before implementation.

<!-- context-section {"id":"game.world","aliases":[],"routes":["game.world"]} -->

## Game World

Resolve place/zone structure, streaming, spawn ownership, interactions, lifecycle, persistence, assets, performance, and tests from an actual project mapping.

<!-- context-section {"id":"game.interactions","aliases":[],"routes":["game.interactions"]} -->

## Game Interactions

Resolve interaction target, distance/line-of-sight, ownership, permissions, state, cooldown, rate, cancellation, prompt/UI, server validation, and tests.

<!-- context-section {"id":"game.npc","aliases":[],"routes":["game.npc"]} -->

## Game Npc

Use a confirmed NPC entity. Resolve spawn/despawn, authority, state/AI, navigation, combat, animation, ownership, cleanup, streaming, persistence, and tests.

<!-- context-section {"id":"game.enemy-ai","aliases":[],"routes":["game.enemy-ai"]} -->

## Game Enemy Ai

Use a confirmed enemy entity. Resolve decision/state model, perception, navigation, combat authority, targeting, network ownership, lifecycle, performance measurements, and tests.

<!-- context-section {"id":"game.combat","aliases":[],"routes":["game.combat"]} -->

## Game Combat

Load only the relevant combat subsections. A melee hit-registration question should not load projectile design; an animation question should not load persistence unless saved loadouts/progression are affected.

<!-- context-section {"id":"game.vehicles","aliases":[],"routes":["game.vehicles"]} -->

## Game Vehicles

Load shared vehicle architecture plus only relevant components and an exact confirmed vehicle when available. A suspension question should not load every vehicle, shop, paint, or persistence section.

<!-- context-section {"id":"game.weapons","aliases":[],"routes":["game.weapons"]} -->

## Game Weapons

Resolve a confirmed weapon entity, shared weapon system, relevant melee/ranged/projectile subsection, source, tests, and actual Engine APIs. Without a confirmed entity, return `TODO: Confirm`.

<!-- context-section {"id":"game.abilities","aliases":[],"routes":["game.abilities"]} -->

## Game Abilities

Resolve a confirmed ability ID, server authority, activation preconditions, cooldown/resource, targeting, effects, replication, cancellation, persistence, UI/input, and tests.

<!-- context-section {"id":"game.status-effects","aliases":[],"routes":["game.status-effects"]} -->

## Game Status Effects

Resolve stable effect IDs, authoritative application/removal, stacking/refresh rules, duration/time source, character lifecycle, replication, cleanup, persistence, UI, and tests.

<!-- context-section {"id":"game.building","aliases":[],"routes":["game.building"]} -->

## Game Building

Resolve placement authority, grid/surface validation, bounds, ownership, cost, collision, streaming, persistence, undo/rollback, remotes, and abuse tests.

<!-- context-section {"id":"game.admin","aliases":[],"routes":["game.admin"]} -->

## Game Admin

Resolve identities, roles, explicit permission checks, audit evidence, bounded commands, target validation, irreversible actions, rollback, privacy, and tests. Client UI never grants authority.

<!-- context-section {"id":"game.analytics","aliases":[],"routes":["game.analytics"]} -->

## Game Analytics

Resolve approved event schema, authoritative emitters, sampling, privacy, retention, environment separation, failure behavior, and tests. Do not log secrets or unnecessary personal data.

<!-- context-section {"id":"game.ui","aliases":[],"routes":["game.ui"]} -->

## Game Ui

Resolve screen entities, navigation/state, ownership, loading/error/empty states, input modes, safe areas, accessibility, localization, lifecycle, and tests.

<!-- context-section {"id":"game.input","aliases":[],"routes":["game.input"]} -->

## Game Input

Resolve action semantics before device bindings. Cover keyboard/mouse, touch, gamepad, remapping, contexts, focus, accessibility, disconnect, and tests. Verify current Input Action requirements if used.

<!-- context-section {"id":"game.audio","aliases":[],"routes":["game.audio"]} -->

## Game Audio

Resolve sound purpose, ownership, assets/permissions, spatial behavior, replication, volume/accessibility, lifecycle, pooling/cleanup, and tests. Verify exact current audio APIs.

<!-- context-section {"id":"game.animation","aliases":[],"routes":["game.animation"]} -->

## Game Animation

Resolve assets, Animator owner, priorities, blending, markers, replication, character replacement, cancellation, cleanup, and tests. Verify current members before code.

<!-- context-section {"id":"game.combat.architecture","aliases":[],"routes":["game.combat.architecture"]} -->

## Combat Architecture

Define a server-authoritative combat state model, shared typed contracts, client presentation/prediction boundary, entity data, remote validation, lifecycle, observability, and focused tests. Separate melee, ranged, projectile, and ability paths where their evidence differs.

<!-- context-section {"id":"game.combat.server-authority","aliases":[],"routes":["game.combat.server-authority"]} -->

## Combat Server Authority

The server decides valid targets, damage, health, cooldown completion, team rules, kill credit, rewards, and persistent outcomes. Clients may request actions and show reversible prediction, never provide authoritative amounts/results.

<!-- context-section {"id":"game.combat.health","aliases":[],"routes":["game.combat.health"]} -->

## Combat Health

Resolve the authoritative health model, spawn/respawn defaults, maximum changes, invulnerability, death transition, healing, replication, UI, persistence implications, and tests. Confirm whether Humanoid health or a custom model is actually used.

<!-- context-section {"id":"game.combat.damage","aliases":[],"routes":["game.combat.damage"]} -->

## Combat Damage

Resolve server-calculated damage inputs, target validity, ownership/team rules, distance/line-of-sight, cooldown/state, modifiers, deduplication, kill credit, observability, and tests. Never trust a client-provided damage amount.

<!-- context-section {"id":"game.combat.melee","aliases":[],"routes":["game.combat.melee"]} -->

## Combat Melee

Resolve exact melee weapon/ability, swing state, server validation, hit window, range, facing, target set, duplicate-hit policy, latency behavior, animation/effects, and tests. Do not load projectile guidance unless the weapon uses it.

<!-- context-section {"id":"game.combat.ranged","aliases":[],"routes":["game.combat.ranged"]} -->

## Combat Ranged

Resolve exact ranged weapon, firing state, ammunition, aim input validation, server authority, hit path, spread/recoil source, replication, anti-abuse, effects, and tests.

<!-- context-section {"id":"game.combat.projectiles","aliases":[],"routes":["game.combat.projectiles"]} -->

## Combat Projectiles

Resolve projectile authority, spawn transform validation, simulation owner, lifetime, collision/hit rules, reconciliation, interest/replication, cleanup, bandwidth, and tests. Verify exact physics/raycast APIs used.

<!-- context-section {"id":"game.combat.hit-detection","aliases":[],"routes":["game.combat.hit-detection"]} -->

## Combat Hit Detection

Define authoritative hit candidates, geometry, time window, target filters, range, line-of-sight, lag policy, duplicate suppression, and evidence. Test valid, invalid, boundary, replay, high-latency, respawn, and cleanup cases.

<!-- context-section {"id":"game.combat.hitboxes","aliases":[],"routes":["game.combat.hitboxes"]} -->

## Combat Hitboxes

Resolve hitbox shapes, attachment/source transforms, active windows, filters, ownership, debug visibility, reuse/cleanup, and tests. Do not infer hitboxes from animation alone.

<!-- context-section {"id":"game.combat.raycasting","aliases":[],"routes":["game.combat.raycasting"]} -->

## Combat Raycasting

Resolve exact ray origin/direction/range, RaycastParams filters, collision groups, authoritative caller, result validation, water/material behavior, rate, and tests. `TODO: Verify` current member signatures/thread safety where used.

<!-- context-section {"id":"game.combat.cooldowns","aliases":[],"routes":["game.combat.cooldowns"]} -->

## Combat Cooldowns

Use a server-authoritative monotonic time source and action identity. Resolve start/commit/cancel semantics, stacking, respawn, persistence, client display, replay resistance, and tests.

<!-- context-section {"id":"game.combat.combos","aliases":[],"routes":["game.combat.combos"]} -->

## Combat Combos

Resolve authoritative sequence state, timing windows, valid transitions, interruptions, reset conditions, movement/status interactions, animation/effects, replication, and tests.

<!-- context-section {"id":"game.combat.blocking","aliases":[],"routes":["game.combat.blocking"]} -->

## Combat Blocking

Resolve server-owned block state, activation prerequisites, direction/angle, stamina/resource, timing, damage response, cancellation, replication, abuse limits, and tests. Do not merge with parry timing unless designed together.

<!-- context-section {"id":"game.combat.parrying","aliases":[],"routes":["game.combat.parrying"]} -->

## Combat Parrying

Resolve the narrower authoritative parry window, valid attacks, latency policy, result effects, cooldown/resource, duplicate/replay behavior, feedback, and tests. Client animation timing alone is not proof.

<!-- context-section {"id":"game.combat.abilities","aliases":[],"routes":["game.combat.abilities"]} -->

## Combat Abilities

Resolve exact ability entities and load only their targeting, cooldown, cost, damage/effect, replication, cancellation, cleanup, and tests.

<!-- context-section {"id":"game.combat.status-effects","aliases":[],"routes":["game.combat.status-effects"]} -->

## Combat Status Effects

Resolve authoritative application, duration, stacking, immunity, cleanse, respawn, replication, cleanup, UI, and tests for combat effects.

<!-- context-section {"id":"game.combat.team-rules","aliases":[],"routes":["game.combat.team-rules"]} -->

## Combat Team Rules

Resolve authoritative team/faction identity, friendly-fire rules, neutral cases, transitions, summoned entities, ownership, and tests at the moment of action.

<!-- context-section {"id":"game.combat.kill-credit","aliases":[],"routes":["game.combat.kill-credit"]} -->

## Combat Kill Credit

Resolve damage attribution lifetime, assists, environment damage, disconnect, respawn, duplicate death events, ownership, and reward handoff. The server owns the decision.

<!-- context-section {"id":"game.combat.rewards","aliases":[],"routes":["game.combat.rewards"]} -->

## Combat Rewards

The server derives reward eligibility and amount from authoritative terminal combat state, applies idempotency/caps, persists safely, and records failures. Never accept client kill/reward results.

<!-- context-section {"id":"game.combat.animation","aliases":[],"routes":["game.combat.animation"]} -->

## Combat Animation

Keep animation presentation scoped to relevant combat actions. Resolve asset/Animator ownership, markers as signals rather than sole authority, interruption, respawn, replication, cleanup, and tests.

<!-- context-section {"id":"game.combat.effects","aliases":[],"routes":["game.combat.effects"]} -->

## Combat Effects

Resolve local versus replicated effects, authoritative trigger, asset permissions, visibility, pooling/lifetime, cleanup, accessibility, performance measurement, and tests.

<!-- context-section {"id":"game.combat.camera","aliases":[],"routes":["game.combat.camera"]} -->

## Combat Camera

Keep combat camera client-side; resolve target/mode, recoil/shake accessibility, action lifecycle, respawn, cancellation, and cleanup. It must not decide hits or damage.

<!-- context-section {"id":"game.combat.networking","aliases":[],"routes":["game.combat.networking"]} -->

## Combat Networking

Define compact typed messages, server validation, sequence/deduplication, rate limits, interest, prediction/reconciliation, bounded payloads, observability, and adversarial tests.

<!-- context-section {"id":"game.combat.anti-abuse","aliases":[],"routes":["game.combat.anti-abuse"]} -->

## Combat Anti Abuse

Threat-model client-controlled timing, targets, transforms, amounts, ownership claims, replay, spam, impossible state, distance, and collusion. Enforce authority and bounds on the server; do not rely on obscurity.

<!-- context-section {"id":"game.combat.performance","aliases":[],"routes":["game.combat.performance"]} -->

## Combat Performance

Measure frame time, server time, physics, allocations, network volume/rate, and long-session behavior under representative combat. Optimize only dominant measured costs and revalidate correctness.

<!-- context-section {"id":"game.combat.testing","aliases":[],"routes":["game.combat.testing"]} -->

## Combat Testing

Cover unit contracts, server validation, malformed/boundary input, replay/rate, lifecycle, multiplayer/team cases, latency where practical, cleanup, and Edit/Play differences. A mock never proves real multiplayer behavior.

<!-- context-section {"id":"game.vehicles.architecture","aliases":[],"routes":["game.vehicles.architecture"]} -->

## Vehicle Architecture

Define shared typed vehicle configuration, component ownership, server/client boundary, exact entity overrides, spawn/despawn lifecycle, networking, persistence, assets, observability, and tests. Do not invent a chassis or car model.

<!-- context-section {"id":"game.vehicles.chassis","aliases":[],"routes":["game.vehicles.chassis"]} -->

## Vehicle Chassis

Resolve the exact chassis hierarchy, constraints, assemblies, mass distribution, attachment naming, configuration authority, spawn/despawn, ownership, and tests from a confirmed vehicle.

<!-- context-section {"id":"game.vehicles.body","aliases":[],"routes":["game.vehicles.body"]} -->

## Vehicle Body

Resolve visual/collision body separation, welds/constraints, mass/collision settings, damage/customization integration, streaming, assets, and lifecycle. Verify actual DataModel paths.

<!-- context-section {"id":"game.vehicles.engine","aliases":[],"routes":["game.vehicles.engine"]} -->

## Vehicle Engine

Resolve power/torque source, RPM model, throttle state, limits, authority, replication, audio/effects, upgrades, damage, and tests. Do not invent curves or units.

<!-- context-section {"id":"game.vehicles.motor","aliases":[],"routes":["game.vehicles.motor"]} -->

## Vehicle Motor

Resolve exact constraint/motor members, driven assemblies, torque/speed commands, authority, timestep behavior, cleanup, and tests. Verify current Engine API/thread-safety.

<!-- context-section {"id":"game.vehicles.transmission","aliases":[],"routes":["game.vehicles.transmission"]} -->

## Vehicle Transmission

Resolve gears/ratios, shift state machine, automatic/manual policy, clutch coupling, engine/drivetrain interfaces, authoritative inputs, replication, persistence of options, failure states, and tests. Do not invent ratios.

<!-- context-section {"id":"game.vehicles.drivetrain","aliases":[],"routes":["game.vehicles.drivetrain"]} -->

## Vehicle Drivetrain

Resolve driven axles/wheels, torque distribution, front/rear/all-wheel behavior, differentials, traction interactions, authority, replication, and tests from exact configuration.

<!-- context-section {"id":"game.vehicles.differential","aliases":[],"routes":["game.vehicles.differential"]} -->

## Vehicle Differential

Resolve open/locked/limited-slip model, torque distribution inputs, wheel-speed feedback, state/upgrade configuration, authority, performance measurement, and tests. Do not invent a differential type.

<!-- context-section {"id":"game.vehicles.axles","aliases":[],"routes":["game.vehicles.axles"]} -->

## Vehicle Axles

Resolve axle/wheel mapping, attachments/constraints, driven/steered roles, suspension linkage, breakage, ownership, and tests from exact hierarchy.

<!-- context-section {"id":"game.vehicles.suspension","aliases":[],"routes":["game.vehicles.suspension"]} -->

## Vehicle Suspension

For bounce, load the exact vehicle configuration, suspension module, spring/damping values, wheel constraints, mass, timestep, ownership assignment, reproduction, and tests. Do not apply generic numeric tuning without measurements.

<!-- context-section {"id":"game.vehicles.spring-damper","aliases":[],"routes":["game.vehicles.spring-damper"]} -->

## Vehicle Spring Damper

Resolve units/model, rest/travel limits, spring and damping computation, mass/frequency relationship, timestep, nonlinear stops, configuration authority, and controlled measurements. `TODO: Verify` exact constraint semantics used.

<!-- context-section {"id":"game.vehicles.wheels","aliases":[],"routes":["game.vehicles.wheels"]} -->

## Vehicle Wheels

Resolve wheel IDs, radius/mass, constraints, axle mapping, visual/physical separation, ownership, damage, replacement, and tests.

<!-- context-section {"id":"game.vehicles.tires","aliases":[],"routes":["game.vehicles.tires"]} -->

## Vehicle Tires

Resolve tire radius/contact assumptions, grip model, surface/material inputs, temperature/wear only if confirmed, configuration, replication, and tests. Do not invent tire simulation.

<!-- context-section {"id":"game.vehicles.traction","aliases":[],"routes":["game.vehicles.traction"]} -->

## Vehicle Traction

Resolve slip measurement, traction limits/control, surface inputs, drivetrain/brake integration, authority, timestep, tuning evidence, and tests.

<!-- context-section {"id":"game.vehicles.steering","aliases":[],"routes":["game.vehicles.steering"]} -->

## Vehicle Steering

Resolve input normalization, speed-dependent mapping, steering geometry, constraint targets, authority, mobile/gamepad behavior, replication, and tests.

<!-- context-section {"id":"game.vehicles.brakes","aliases":[],"routes":["game.vehicles.brakes"]} -->

## Vehicle Brakes

Resolve service brake input, per-wheel torque/force, ABS only if confirmed, server validation, replication, effects, failure/damage, and tests.

<!-- context-section {"id":"game.vehicles.handbrake","aliases":[],"routes":["game.vehicles.handbrake"]} -->

## Vehicle Handbrake

Resolve activation semantics, affected wheels, state/cooldown, authority, input devices, replication, animation/effects, and tests.

<!-- context-section {"id":"game.vehicles.seats","aliases":[],"routes":["game.vehicles.seats"]} -->

## Vehicle Seats

Resolve seat/occupant identity, enter/exit, driver permission, character lifecycle, ownership transitions, input handoff, cleanup, and tests. Never trust a client claim of driver authority.

<!-- context-section {"id":"game.vehicles.input","aliases":[],"routes":["game.vehicles.input"]} -->

## Vehicle Input

Define semantic actions before device bindings. Validate driver identity/state server-side; clients handle local controls and reversible prediction. Cover focus, enter/exit, disconnect, and tests.

<!-- context-section {"id":"game.vehicles.mobile-input","aliases":[],"routes":["game.vehicles.mobile-input"]} -->

## Vehicle Mobile Input

Map touch controls to the same semantic throttle, brake, steering, handbrake, and exit actions. Resolve safe areas, orientation, multitouch, accessibility, driver state, cancellation, and device tests; server validates authority.

<!-- context-section {"id":"game.vehicles.gamepad-input","aliases":[],"routes":["game.vehicles.gamepad-input"]} -->

## Vehicle Gamepad Input

Map gamepad controls to semantic actions with dead zones, curves, prompts, remapping, focus, disconnect/reconnect, accessibility, and tests. Confirm target controllers.

<!-- context-section {"id":"game.vehicles.camera","aliases":[],"routes":["game.vehicles.camera"]} -->

## Vehicle Camera

Keep vehicle camera client-side. Resolve seat/vehicle target, modes, occlusion, speed effects, motion accessibility, enter/exit, respawn/despawn, and cleanup.

<!-- context-section {"id":"game.vehicles.physics","aliases":[],"routes":["game.vehicles.physics"]} -->

## Vehicle Physics

Resolve assemblies, constraints, collision groups, solver-sensitive code, mass, timestep, ownership, streaming, and measurements. `TODO: Verify` current physics/state behavior for the target place.

<!-- context-section {"id":"game.vehicles.network-ownership","aliases":[],"routes":["game.vehicles.network-ownership"]} -->

## Vehicle Network Ownership

Resolve who assigns ownership, eligible driver/session, transitions on seat/respawn/stream/despawn, server validation, fallback, anti-abuse, and tests. `TODO: Verify` current API/settings and Simulation Access.

<!-- context-section {"id":"game.vehicles.replication","aliases":[],"routes":["game.vehicles.replication"]} -->

## Vehicle Replication

Define authoritative state, owner-simulated state, client prediction, reconciliation, interest, bounded rates/payloads, late join, handoff, and tests. A smooth local view is not sync proof.

<!-- context-section {"id":"game.vehicles.damage","aliases":[],"routes":["game.vehicles.damage"]} -->

## Vehicle Damage

Resolve server-authoritative damage sources, component health/state, collision validation, ownership, repair/despawn, replication, persistence, effects, and tests.

<!-- context-section {"id":"game.vehicles.repair","aliases":[],"routes":["game.vehicles.repair"]} -->

## Vehicle Repair

Resolve eligibility, authoritative cost/material, state transition, location/time/cooldown, interruption, persistence, rollback, UI, and tests.

<!-- context-section {"id":"game.vehicles.fuel","aliases":[],"routes":["game.vehicles.fuel"]} -->

## Vehicle Fuel

Resolve whether fuel exists. If confirmed, define authoritative capacity/consumption/refill, time/distance model, persistence, economy, UI, failure, and tests. Otherwise keep `TODO: Confirm`.

<!-- context-section {"id":"game.vehicles.customization","aliases":[],"routes":["game.vehicles.customization"]} -->

## Vehicle Customization

Resolve confirmed options, ownership/unlocks, server validation, allowed combinations, assets, preview/apply boundary, persistence/migration, rollback, and tests.

<!-- context-section {"id":"game.vehicles.paint","aliases":[],"routes":["game.vehicles.paint"]} -->

## Vehicle Paint

Resolve color/material/pattern schema, allowed values, asset permissions, preview versus authoritative save, replication, persistence, moderation, and tests.

<!-- context-section {"id":"game.vehicles.upgrades","aliases":[],"routes":["game.vehicles.upgrades"]} -->

## Vehicle Upgrades

Resolve stable upgrade IDs, prerequisites, authoritative cost/grant, stat application, compatibility, migration, rollback, replication, persistence, and tests.

<!-- context-section {"id":"game.vehicles.audio","aliases":[],"routes":["game.vehicles.audio"]} -->

## Vehicle Audio

Resolve exact engine/tire/impact sounds, assets/permissions, local/replicated ownership, parameters, spatial behavior, lifecycle, pooling, and tests.

<!-- context-section {"id":"game.vehicles.effects","aliases":[],"routes":["game.vehicles.effects"]} -->

## Vehicle Effects

Resolve smoke/skid/light/particle effects, authoritative triggers versus client presentation, asset permissions, visibility, lifecycle, pooling, accessibility, and tests.

<!-- context-section {"id":"game.vehicles.spawn","aliases":[],"routes":["game.vehicles.spawn"]} -->

## Vehicle Spawn

Resolve authoritative spawn request, vehicle/entity ID, ownership, limits, location clearance, cooldown/cost, source fingerprint, lifecycle, and abuse tests.

<!-- context-section {"id":"game.vehicles.despawn","aliases":[],"routes":["game.vehicles.despawn"]} -->

## Vehicle Despawn

Resolve authority, occupant handling, combat/movement restrictions, persistence checkpoint, child/task/connection cleanup, ownership release, and tests.

<!-- context-section {"id":"game.vehicles.persistence","aliases":[],"routes":["game.vehicles.persistence"]} -->

## Vehicle Persistence

Resolve stable vehicle/entity schema, ownership, configuration/upgrades/customization fields, migrations, save/load failures, duplication prevention, rollback, and tests. `TODO: Confirm` actual library.

<!-- context-section {"id":"game.vehicles.shop","aliases":[],"routes":["game.vehicles.shop"]} -->

## Vehicle Shop

Resolve confirmed vehicle catalog, server-owned price/eligibility/ownership/grant, purchase idempotency, persistence, preview UI, rollback, and tests.

<!-- context-section {"id":"game.vehicles.performance","aliases":[],"routes":["game.vehicles.performance"]} -->

## Vehicle Performance

Measure physics step/server frame, client frame, assemblies/constraints, network rate, streaming, allocation, and long-session cleanup across representative vehicle counts. Do not claim optimization without before/after evidence.

<!-- context-section {"id":"game.vehicles.testing","aliases":[],"routes":["game.vehicles.testing"]} -->

## Vehicle Testing

Cover component unit logic, exact configuration validation, spawn/seat/ownership lifecycle, input devices, replication/multiplayer, network abuse, streaming, cleanup, persistence, and controlled physics measurements.
