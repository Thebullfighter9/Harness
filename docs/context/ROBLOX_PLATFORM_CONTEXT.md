<!-- context-document {"id":"context.roblox-platform","title":"Roblox Platform Context","scope":"roblox-platform","status":"current","aliases":["Roblox platform routing"],"routes":["roblox.platform.luau","roblox.platform.engine-api","roblox.platform.studio","roblox.platform.studio-mcp","roblox.platform.rojo","roblox.platform.client-server","roblox.platform.remotes","roblox.platform.security","roblox.platform.data-store","roblox.platform.memory-store","roblox.platform.messaging","roblox.platform.teleport","roblox.platform.matchmaking","roblox.platform.streaming","roblox.platform.physics","roblox.platform.network-ownership","roblox.platform.characters","roblox.platform.humanoid","roblox.platform.ui","roblox.platform.input","roblox.platform.mobile","roblox.platform.gamepad","roblox.platform.accessibility","roblox.platform.audio","roblox.platform.animation","roblox.platform.camera","roblox.platform.assets","roblox.platform.packages","roblox.platform.creator-store","roblox.platform.monetization","roblox.platform.receipts","roblox.platform.chat","roblox.platform.text-filtering","roblox.platform.localization","roblox.platform.analytics","roblox.platform.performance","roblox.platform.memory","roblox.platform.parallel-luau","roblox.platform.open-cloud","roblox.platform.release-notes","roblox.platform.deprecations"],"sourceIds":["roblox.creator.docs.agent-index","roblox.engine.api.agent-index","roblox.open-cloud.agent-index","roblox.engine.deprecated.inventory","roblox.release-notes.index","luau.docs.home"],"codePaths":["context/context-sources.json"],"tests":["test/roblox-docs-cache.test.js"],"lastVerifiedCommit":null} -->

# Roblox Platform Context

This document routes platform questions to focused evidence. It is original project guidance, not a mirror of Creator Hub. Any separately supplied local documentation corpus is secondary house guidance; volatile facts still require current focused first-party verification.

<!-- context-section {"id":"roblox.platform.luau","aliases":[],"routes":["roblox.platform.luau"]} -->

## Roblox Luau

Use current Luau documentation for syntax, typing, libraries, scheduling semantics, and implemented RFCs; use the official repository only when documentation needs implementation clarification. Prefer Luau over generic Lua assumptions. The smoke source is strict, but that does not define a future project's lint or type policy.

<!-- context-section {"id":"roblox.platform.engine-api","aliases":[],"routes":["roblox.platform.engine-api"]} -->

## Roblox Engine Api

Resolve the exact current class and member page. Record parameters, returns, execution context, security/capability tags, yielding, thread safety, replication, maturity, and limitations. An index hit is routing evidence only. `TODO: Verify` every member before generating code.

<!-- context-section {"id":"roblox.platform.studio","aliases":[],"routes":["roblox.platform.studio"]} -->

## Roblox Studio

Separate installed signed Studio version, process ownership, place identity, Edit/Play state, settings, and runtime reproduction. Documentation cannot prove local control eligibility. Do not select, move, close, save, or mutate a user-owned or unknown Studio.

<!-- context-section {"id":"roblox.platform.studio-mcp","aliases":[],"routes":["roblox.platform.studio-mcp"]} -->

## Roblox Studio Mcp

Separate Studio's built-in MCP executable identity, transport, tool inventory, selected Studio, read-only probe, and cleanup. Current platform/tool availability and exact tool restrictions are `TODO: Verify`; never use a generic wrapper or treat process presence as a client connection.

<!-- context-section {"id":"roblox.platform.rojo","aliases":[],"routes":["roblox.platform.rojo"]} -->

## Roblox Rojo

Use the exact project mapping and locked Rojo version as project evidence. Roblox Creator documentation can route platform integration questions, but Rojo version/CLI/plugin behavior also requires its reviewed upstream source. A server process or port is not synchronization proof.

<!-- context-section {"id":"roblox.platform.client-server","aliases":[],"routes":["roblox.platform.client-server"]} -->

## Roblox Client Server

Map each decision to its authoritative side. The server owns persistent and security-sensitive outcomes; client input is untrusted. Verify the exact runtime API and replication behavior used by the implementation.

<!-- context-section {"id":"roblox.platform.remotes","aliases":[],"routes":["roblox.platform.remotes"]} -->

## Roblox Remotes

Document every RemoteEvent/RemoteFunction contract, direction, types, bounds, permissions, ownership, state, cooldown, distance, replay behavior, rate limit, failure, and observability. `TODO: Confirm` actual remotes; verify exact Engine members before use.

<!-- context-section {"id":"roblox.platform.security","aliases":[],"routes":["roblox.platform.security"]} -->

## Roblox Security

Start with project trust boundaries and abuse cases, then current official security/capability documentation. Never weaken authorization or sandboxing for a test. `TODO: Verify` script-capabilities beta status and any execution/security restriction before depending on it.

<!-- context-section {"id":"roblox.platform.data-store","aliases":[],"routes":["roblox.platform.data-store"]} -->

## Roblox Data Store

Before implementation, `TODO: Verify` every request-budget formula, capacity or allocation claim, per-key throughput, partition throttling, name/key/scope limit, serialized-value unit, traffic sharing, caching, version retention/selection, snapshot cadence/API, rollback workflow, and Open Cloud restriction. `TODO: Confirm` the project's persistence/profile library and schema.

<!-- context-section {"id":"roblox.platform.memory-store","aliases":[],"routes":["roblox.platform.memory-store"]} -->

## Roblox Memory Store

Before implementation, `TODO: Verify` current quotas, item/data-structure limits, eviction behavior, expiration rules, and target-experience availability. Do not infer the complete current contract from one documented maximum expiration value.

<!-- context-section {"id":"roblox.platform.messaging","aliases":[],"routes":["roblox.platform.messaging"]} -->

## Roblox Messaging

`TODO: Verify` current MessagingService publish/subscribe limits, delivery semantics, payload bounds, failure behavior, and execution restrictions at implementation time. `TODO: Confirm` the project's cross-server use and idempotency strategy.

<!-- context-section {"id":"roblox.platform.teleport","aliases":[],"routes":["roblox.platform.teleport"]} -->

## Roblox Teleport

`TODO: Verify` current teleport APIs, reserved/private server behavior, retry/failure semantics, data size/security rules, and Studio limitations. `TODO: Confirm` destination places and rollback/rejoin policy.

<!-- context-section {"id":"roblox.platform.matchmaking","aliases":[],"routes":["roblox.platform.matchmaking"]} -->

## Roblox Matchmaking

Distinguish in-experience matchmaking design, MemoryStore coordination, Teleport routing, and any current platform matchmaking product. `TODO: Verify` feature availability and restrictions; `TODO: Confirm` the project's queue/team/skill rules.

<!-- context-section {"id":"roblox.platform.streaming","aliases":[],"routes":["roblox.platform.streaming"]} -->

## Roblox Streaming

`TODO: Verify` current streaming settings, model behavior, persistent content, additional-foci constraints, target-place settings, and lifecycle behavior. `TODO: Confirm` which systems tolerate missing or late instances.

<!-- context-section {"id":"roblox.platform.physics","aliases":[],"routes":["roblox.platform.physics"]} -->

## Roblox Physics

Resolve exact constraints, assemblies, state, timestep-sensitive code, collision groups, and server/client ownership. `TODO: Verify` supported physics/state behavior and every Engine member used; measure before calling a change an optimization.

<!-- context-section {"id":"roblox.platform.network-ownership","aliases":[],"routes":["roblox.platform.network-ownership"]} -->

## Roblox Network Ownership

Document who assigns ownership, eligibility, transitions, fallback, anti-abuse, replication, and test conditions. `TODO: Verify` current APIs, automatic ownership behavior, specialized server-authority settings, and Simulation Access for the target place.

<!-- context-section {"id":"roblox.platform.characters","aliases":[],"routes":["roblox.platform.characters"]} -->

## Roblox Characters

Cover player join/leave, CharacterAdded/removal, respawn, replacement, references, connections, tasks, tools, and cleanup. `TODO: Confirm` project lifecycle; verify exact helpers and avatar APIs before use.

<!-- context-section {"id":"roblox.platform.humanoid","aliases":[],"routes":["roblox.platform.humanoid"]} -->

## Roblox Humanoid

Resolve the exact Humanoid members/states, server/client behavior, replication, thread safety, and lifecycle. `TODO: Verify` any legacy state/helper claim or proposed replacement at member level.

<!-- context-section {"id":"roblox.platform.ui","aliases":[],"routes":["roblox.platform.ui"]} -->

## Roblox Ui

Resolve ScreenGui ownership, navigation, input modality, accessibility, localization, safe areas, lifecycle, and tests from project evidence. Verify exact UI members and rollout-sensitive features.

<!-- context-section {"id":"roblox.platform.input","aliases":[],"routes":["roblox.platform.input"]} -->

## Roblox Input

Separate UserInputService, ContextActionService, and the Input Action System. `TODO: Verify` current Input Action requirements, availability, contexts, binding behavior, and execution restrictions before choosing one.

<!-- context-section {"id":"roblox.platform.mobile","aliases":[],"routes":["roblox.platform.mobile"]} -->

## Roblox Mobile

Confirm target devices, touch layouts, safe areas, performance, orientation, and test coverage. `TODO: Verify` exact current mobile/input APIs and platform constraints.

<!-- context-section {"id":"roblox.platform.gamepad","aliases":[],"routes":["roblox.platform.gamepad"]} -->

## Roblox Gamepad

Confirm supported controllers, focus/navigation, remapping, prompts, disconnect/reconnect, accessibility, and tests. `TODO: Verify` exact current input members.

<!-- context-section {"id":"roblox.platform.accessibility","aliases":[],"routes":["roblox.platform.accessibility"]} -->

## Roblox Accessibility

Document keyboard/gamepad/touch navigation, contrast, text scaling, non-color state, motion, captions, and screen-reader-relevant behavior where supported. `TODO: Verify` current Roblox accessibility APIs and platform support.

<!-- context-section {"id":"roblox.platform.audio","aliases":[],"routes":["roblox.platform.audio"]} -->

## Roblox Audio

Resolve exact audio architecture, ownership, assets, permissions, replication, spatial behavior, cleanup, and limits. `TODO: Verify` current audio APIs and any legacy replacement before code.

<!-- context-section {"id":"roblox.platform.animation","aliases":[],"routes":["roblox.platform.animation"]} -->

## Roblox Animation

Resolve Animator ownership, track lifecycle, replication, priorities, assets, markers, cleanup, and tests. `TODO: Verify` exact animation/avatar helpers and current security restrictions.

<!-- context-section {"id":"roblox.platform.camera","aliases":[],"routes":["roblox.platform.camera"]} -->

## Roblox Camera

Keep camera work client-side unless a documented design requires coordination. Resolve camera subject/type, transitions, respawn, accessibility/motion, and cleanup. `TODO: Verify` exact camera members and legacy claims.

<!-- context-section {"id":"roblox.platform.assets","aliases":[],"routes":["roblox.platform.assets"]} -->

## Roblox Assets

Confirm asset IDs, ownership, permissions, provenance, licenses, moderation status, consumers, preload behavior, and rollback. `TODO: Verify` current asset-delivery/creation APIs and restrictions. Context planning never uploads.

<!-- context-section {"id":"roblox.platform.packages","aliases":[],"routes":["roblox.platform.packages"]} -->

## Roblox Packages

Distinguish Roblox packages from models, place builds, Wally libraries, and desktop packages. `TODO: Verify` current linked-source, ownership, update, permission, and version behavior; `TODO: Confirm` consumers.

<!-- context-section {"id":"roblox.platform.creator-store","aliases":[],"routes":["roblox.platform.creator-store"]} -->

## Roblox Creator Store

`TODO: Verify` current Creator Store distribution, permissions, package/model behavior, moderation, and security guidance. Review provenance, license, code, dependencies, and project fit before importing anything.

<!-- context-section {"id":"roblox.platform.monetization","aliases":[],"routes":["roblox.platform.monetization"]} -->

## Roblox Monetization

The server owns grants and entitlement-dependent outcomes. `TODO: Verify` current product/pass/subscription APIs, regional/pricing behavior, test restrictions, and policy; `TODO: Confirm` the project's products and economy.

<!-- context-section {"id":"roblox.platform.receipts","aliases":[],"routes":["roblox.platform.receipts"]} -->

## Roblox Receipts

Use a single server-authoritative receipt decision path with durable idempotency appropriate to the project. `TODO: Verify` current purchase-receipt behavior and DataStore interaction at implementation time; never accept a client-provided purchase result.

<!-- context-section {"id":"roblox.platform.chat","aliases":[],"routes":["roblox.platform.chat"]} -->

## Roblox Chat

`TODO: Verify` current TextChatService behavior, legacy chat status, configuration, permissions, filtering responsibilities, moderation, and migration details. `TODO: Confirm` project chat UX and channels.

<!-- context-section {"id":"roblox.platform.text-filtering","aliases":[],"routes":["roblox.platform.text-filtering"]} -->

## Roblox Text Filtering

`TODO: Verify` current filtering APIs, caller/security context, per-user display rules, failure handling, and storage restrictions. Never bypass filtering or treat a community snippet as policy.

<!-- context-section {"id":"roblox.platform.localization","aliases":[],"routes":["roblox.platform.localization"]} -->

## Roblox Localization

Confirm source strings, locales, fallbacks, dynamic content, UI layout, numbers/dates, and test devices. `TODO: Verify` exact localization APIs and current automatic-translation behavior.

<!-- context-section {"id":"roblox.platform.analytics","aliases":[],"routes":["roblox.platform.analytics"]} -->

## Roblox Analytics

Confirm approved events, schema, ownership, sampling, privacy, retention, error handling, and environment separation. `TODO: Verify` current Roblox analytics APIs, quotas, and policy before emitting data.

<!-- context-section {"id":"roblox.platform.performance","aliases":[],"routes":["roblox.platform.performance"]} -->

## Roblox Performance

Require a measured symptom, controlled reproduction, correct client/server/Studio profiler, dominant-cost evidence, comparable before/after measurements, and correctness validation. `TODO: Verify` current profiler/tool behavior when material.

<!-- context-section {"id":"roblox.platform.memory","aliases":[],"routes":["roblox.platform.memory"]} -->

## Roblox Memory

A static pattern is an investigation lead. Require a retention path or repeatable non-stabilizing growth, lifecycle reproduction, and expected-cleanup comparison. Verify current memory tooling before interpreting measurements.

<!-- context-section {"id":"roblox.platform.parallel-luau","aliases":[],"routes":["roblox.platform.parallel-luau"]} -->

## Roblox Parallel Luau

`TODO: Verify` exact current thread-safety for every member called from a desynchronized phase, Actor constraints, synchronization boundaries, error behavior, and supported environments. Do not infer safety from unrelated examples.

<!-- context-section {"id":"roblox.platform.open-cloud","aliases":[],"routes":["roblox.platform.open-cloud"]} -->

## Roblox Open Cloud

Keep Open Cloud HTTP authentication/scopes separate from in-experience Engine security tags. `TODO: Verify` the current endpoint, method, schema, scopes, quotas, maturity, and restrictions. No authenticated call is authorized by context planning.

<!-- context-section {"id":"roblox.platform.release-notes","aliases":[],"routes":["roblox.platform.release-notes"]} -->

## Roblox Release Notes

Use current release notes to investigate rollout timing or change history, then confirm the current feature/member page and eligible environment. An announcement does not prove universal availability.

<!-- context-section {"id":"roblox.platform.deprecations","aliases":[],"routes":["roblox.platform.deprecations"]} -->

## Roblox Deprecations

A deprecation claim requires both the current official deprecated inventory and the exact current class/member reference. Record status separately from legacy, not recommended, beta, removed, project-prohibited, and contextually discouraged. Never invent a replacement. `TODO: Verify` BodyMover, collision, avatar, VR, audio, camera, FunctionalTest, mesh, and legacy-chat details not in the reviewed subset.

<!-- context-section {"id":"context.roblox-platform.unresolved-inventory","aliases":["platform verification backlog"],"routes":["roblox.platform.engine-api","roblox.platform.release-notes","roblox.platform.security"]} -->

## Unresolved platform inventory

`TODO: Verify` ReflectionService, StudioTestService, GenerationService, verification-level features, speech, avatar/procedural/video features, restart scheduling, scoped IDs, friends-who-played availability, exact product maturity, eligible environments, security/capability tags, and execution restrictions. `TODO: Verify` the exact current Config and secret product names, access APIs, read-only or permanence semantics, and execution restrictions before generating code. `TODO: Verify` prediction Attribute constraints and supported physics/state behavior before using prediction as a dependency. These labels are an investigation inventory, not claims that any named surface is current, generally available, deprecated, or suitable.
