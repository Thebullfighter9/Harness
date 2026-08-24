<!-- context-document {"id":"context.current-architecture","title":"Current Architecture","scope":"project-architecture","status":"current","aliases":["architecture"],"routes":["project-architecture.current","harness"],"sourceIds":[],"codePaths":["src","crates/control-cli","apps/desktop/renderer","protocol","config"],"tests":["test","apps/desktop/renderer","crates/control-cli/tests"],"lastVerifiedCommit":null} -->

# Current Architecture

This audit describes the read-only architecture in the reviewed sanitized public tree, including the additive Host Protocol 1.1 context implementation. Planned mutation and unverified Studio/Rojo behavior are not presented as implemented. The generated [codebase map](../generated/codebase-map.json) records a deterministic digest of its authoritative inputs; working-tree additions still require a reviewed commit before they become repository history.

<!-- context-section {"id":"project-architecture.current","aliases":[],"routes":["project-architecture.current"]} -->

## Architecture summary

Electron main owns one exact `roblox-control host --stdio` child. The Rust host is the authoritative read-only observation and bounded context-planning service. A sandboxed preload exposes fixed runtime-validated operations to the renderer. Codex inspection is a separate restricted boundary, and prompt/model-turn paths remain blocked. The current host has no mutation authority, durable project-control database, Studio selection lease, Rojo controller, or accepted packaged runtime.

<!-- context-section {"id":"harness.electron-main","aliases":[],"routes":["harness.electron-main"]} -->

## Electron main

- **Status:** Implemented
- **Source location:** `src/main.js`, `src/window-lifecycle.js`, `src/window-options.js`
- **Owner:** Electron main process
- **Inputs:** application lifecycle and fixed controller dependencies
- **Outputs:** sandboxed windows and registered fixed IPC services
- **Dependencies:** Electron, control controller, Codex inspection controller
- **Security boundary:** owns privileged process and window operations; renderer has no direct authority
- **Lifecycle:** constructs services during app readiness and disposes them during shutdown
- **Implemented capabilities:** window creation, security policy, exact service wiring
- **Unavailable capabilities:** renderer-driven arbitrary process, filesystem, environment, or transport access
- **Tests:** `test/control-main-integration.test.js`, `test/window-lifecycle.test.js`, `test/window-options.test.js`
- **Canonical contracts:** repository AGENTS.md and fixed IPC contracts

<!-- context-section {"id":"harness.renderer","aliases":[],"routes":["harness.renderer"]} -->

## Renderer

- **Status:** Implemented read-only six-page interface in the current working phase
- **Source location:** `apps/desktop/renderer`
- **Owner:** sandboxed Electron renderer
- **Inputs:** sanitized control/Codex snapshots and bounded context-plan previews through preload
- **Outputs:** plain-text status, context, activity, settings, and disabled-agent presentation
- **Dependencies:** React, Vite, fixed preload APIs
- **Security boundary:** no Node integration, raw roots, raw PIDs, credentials, generic IPC, or process authority
- **Lifecycle:** mounts once per window and unsubscribes bounded listeners on unmount
- **Implemented capabilities:** Overview, Agent, Connections, Context, Activity, and Settings pages; context preview requires a validated selected project
- **Unavailable capabilities:** source mutation, Studio/Rojo control, model turns while blocker 0004 is open
- **Tests:** `apps/desktop/renderer/App.test.tsx`, `apps/desktop/renderer/ControlPages.test.tsx`, `apps/desktop/renderer/ContextPage.test.tsx`
- **Canonical contracts:** renderer control/codex types and preload contracts

<!-- context-section {"id":"harness.preload","aliases":[],"routes":["harness.preload"]} -->

## Preload

- **Status:** Implemented fixed boundary
- **Source location:** `src/preload.cjs`, `src/control-preload-api.cjs`, `src/codex-preload-api.cjs`
- **Owner:** sandboxed preload
- **Inputs:** fixed renderer method calls and Electron IPC responses
- **Outputs:** runtime-validated frozen APIs and bounded subscriptions
- **Dependencies:** desktop contract validators and Electron contextBridge
- **Security boundary:** no generic invoke, filesystem, shell, environment, credentials, named pipe, or MCP-call surface
- **Lifecycle:** created per renderer context; subscriptions detach when empty
- **Implemented capabilities:** named observation, refresh, activity, bounded context preview, and restricted Codex inspection operations
- **Unavailable capabilities:** raw host protocol and all mutation/control operations
- **Tests:** `test/control-preload.test.js`, `test/codex-preload.test.js`, `scripts/smoke-preload-electron.mjs`
- **Canonical contracts:** src/control-desktop-contract.cjs and src/codex-desktop-contract.cjs

<!-- context-section {"id":"harness.ipc","aliases":[],"routes":["harness.ipc"]} -->

## IPC handlers

- **Status:** Implemented fixed handlers
- **Source location:** `src/control-ipc.js`, `src/codex-ipc.js`
- **Owner:** Electron main
- **Inputs:** validated renderer session and operation inputs
- **Outputs:** sanitized bounded responses and snapshot notifications
- **Dependencies:** UI controllers and desktop contracts
- **Security boundary:** sender/session checks, allowlisted operations, bounded listeners, no arbitrary channel exposure
- **Lifecycle:** register once, detach handlers and listeners on dispose
- **Implemented capabilities:** fixed control observation, bounded context preview, and restricted Codex inspection routing
- **Unavailable capabilities:** generic host method, raw Studio MCP tool, shell, or mutation dispatch
- **Tests:** `test/control-ipc.test.js`, `test/codex-ipc.test.js`
- **Canonical contracts:** desktop operation/channel validators

<!-- context-section {"id":"harness.host-protocol","aliases":[],"routes":["harness.host-protocol"]} -->

## Read-only protocol

- **Status:** Host Protocol 1.0 remains supported; additive read-only Host Protocol 1.1 is implemented in the current working phase
- **Source location:** `protocol/rbx-control-host-v1.schema.json`, `protocol/rbx-control-host-v1.1.schema.json`, matching fixtures, and `crates/control-cli/src/host/protocol.rs`
- **Owner:** Rust host with exact Electron-main client
- **Inputs:** bounded JSON-RPC 2.0 UTF-8 JSONL requests after initialization
- **Outputs:** bounded responses and ordered notifications
- **Dependencies:** schema fingerprint negotiation and stdio transport
- **Security boundary:** private exact-child stdio, one in-flight request, bounded sizes, fail-closed version/fingerprint
- **Lifecycle:** initialize once, serve read-only requests, graceful shutdown, exact-tree cleanup by supervisor
- **Implemented capabilities:** v1.0 observation/lifecycle methods plus v1.1 context routes, resolve, search, document lookup, entity lookup, and source status
- **Unavailable capabilities:** Studio mutation, Rojo control, Play, publish, arbitrary filesystem or command execution
- **Tests:** `test/control-host-fixtures.test.js`, `crates/control-cli/tests/host_contract.rs`, `crates/control-cli/tests/context_contract.rs`, `scripts/smoke-host-protocol.mjs`
- **Canonical contracts:** separately fingerprinted v1.0 and v1.1 protocol schemas and fixtures plus the external v1.0 contract

<!-- context-section {"id":"harness.host-state","aliases":[],"routes":["harness.host-state"]} -->

## Host state

- **Status:** Implemented bounded snapshot state
- **Source location:** `crates/control-cli/src/host/model.rs`, `crates/control-cli/src/host/server.rs`
- **Owner:** single Rust host session
- **Inputs:** provider observations and refresh lifecycle events
- **Outputs:** coherent snapshots, health, warnings, activity, refresh state
- **Dependencies:** provider set, activity buffer, protocol serializer
- **Security boundary:** opaque tokens and sanitized structured failures
- **Lifecycle:** session-owned state begins unknown, refreshes atomically, and ends on shutdown
- **Implemented capabilities:** distinct ready, degraded, unavailable, unknown, evidence, and ownership fields
- **Unavailable capabilities:** durable mutable project-control state or database
- **Tests:** `crates/control-cli/tests/host_contract.rs`
- **Canonical contracts:** host schema state definitions and external state-model contract

<!-- context-section {"id":"harness.process-supervision","aliases":[],"routes":["harness.process-supervision"]} -->

## Host supervisor

- **Status:** Implemented exact-child ownership
- **Source location:** `src/control-host-supervisor.js`, `crates/control-cli/src/bounded_process.rs`
- **Owner:** Electron main
- **Inputs:** resolved packaged/development host path and protocol requests
- **Outputs:** one initialized host session or structured failure
- **Dependencies:** Node child_process and OS-specific exact-tree cleanup
- **Security boundary:** fixed executable discovery, fixed arguments, minimal environment, bounded stdio/stderr
- **Lifecycle:** start once, handshake, supervise, gracefully stop, then exact-tree cleanup on failure/timeout/shutdown
- **Implemented capabilities:** timeouts, backpressure rejection, cancellation, restart bounds, response validation
- **Unavailable capabilities:** arbitrary child commands and parallel authoritative daemons
- **Tests:** `test/control-host-supervisor.test.js`, `test/control-main-integration.test.js`
- **Canonical contracts:** Host Protocol schema and supervisor constants

<!-- context-section {"id":"harness.plugin-system","aliases":[],"routes":["harness.plugin-system"]} -->

## Plugin system

- **Status:** Unavailable as a dynamic runtime system
- **Source location:** `AGENTS.md`
- **Owner:** No runtime plugin owner
- **Inputs:** None
- **Outputs:** None
- **Dependencies:** None
- **Security boundary:** untrusted dynamic plugins must not be loaded
- **Lifecycle:** Not implemented
- **Implemented capabilities:** fixed built-in modules only
- **Unavailable capabilities:** dynamic third-party plugin loading or extension authority
- **Tests:**
- **Canonical contracts:** repository trust-boundary rules

<!-- context-section {"id":"harness.codex-app-server","aliases":[],"routes":["harness.codex-app-server"]} -->

## Codex inspection integration

- **Status:** Implemented bounded inspection with prompt path disabled
- **Source location:** `src/codex-app-server.js`, `src/codex-ui-controller.js`
- **Owner:** Electron main Codex controller
- **Inputs:** reviewed Codex executable discovery and fixed inspection requests
- **Outputs:** sanitized server/thread metadata
- **Dependencies:** Codex App Server protocol lock and exact child lifecycle
- **Security boundary:** no credentials/body exposure to renderer; thread creation/resumption/model turns rejected while blocker 0004 is open
- **Lifecycle:** bounded start, inspect, cancel, and dispose
- **Implemented capabilities:** read-only metadata/history inspection
- **Unavailable capabilities:** secure project-only model turn, inherited-surface isolation proof, prompt submission
- **Tests:** `test/codex-app-server.test.js`, `test/codex-ui-controller.test.js`
- **Canonical contracts:** config/codex-app-server-protocol.lock.json and codex desktop contract

<!-- context-section {"id":"harness.control-mcp","aliases":[],"routes":["harness.control-mcp"]} -->

## RBX Control MCP

- **Status:** Unavailable
- **Source location:** `AGENTS.md`
- **Owner:** Planned client of the authoritative daemon
- **Inputs:** TODO: Confirm recovered specification details
- **Outputs:** None implemented
- **Dependencies:** future versioned daemon mutation boundary
- **Security boundary:** must be the Codex mutation path; raw Studio MCP is not a second normal write server
- **Lifecycle:** Not implemented
- **Implemented capabilities:** No control MCP transport or mutation operation
- **Unavailable capabilities:** all control MCP capabilities
- **Tests:**
- **Canonical contracts:** repository architecture rule; missing prior MCP specification remains TODO: Confirm

<!-- context-section {"id":"harness.studio-mcp-client","aliases":[],"routes":["harness.studio-mcp-client"]} -->

## Studio MCP client

- **Status:** Unavailable as an established client transport
- **Source location:** `crates/control-cli/src/host/providers.rs`
- **Owner:** No implemented client owner
- **Inputs:** current provider observes only process evidence
- **Outputs:** Studio MCP summary with unknown connection/selection/probe fields
- **Dependencies:** future exact signed Studio MCP client gate
- **Security boundary:** must select only a phase-owned exact Studio and use allowed read-only tools for the gate
- **Lifecycle:** No transport lifecycle implemented
- **Implemented capabilities:** process-name observation and conservative unknown evidence
- **Unavailable capabilities:** initialize/list-tools transport, exact Studio selection, read probe, screenshot, mutation
- **Tests:** `crates/control-cli/tests/host_contract.rs`
- **Canonical contracts:** Host Protocol Studio MCP summary

<!-- context-section {"id":"harness.rojo-supervisor","aliases":[],"routes":["harness.rojo-supervisor"]} -->

## Rojo supervisor

- **Status:** Observation implemented; control unavailable
- **Source location:** `crates/control-cli/src/host/providers.rs`, `config/roblox-toolchain.lock.json`
- **Owner:** Rust host observation provider; no process-control owner yet
- **Inputs:** locked Rojo metadata, process inventory, fixed loopback endpoint
- **Outputs:** separate version/process/project/listener/plugin fields
- **Dependencies:** bounded process inspection and configured project
- **Security boundary:** presence/listener never implies sync; no arbitrary endpoints or commands
- **Lifecycle:** provider probe per refresh; no owned Rojo child lifecycle
- **Implemented capabilities:** read-only observation
- **Unavailable capabilities:** start, stop, restart, plugin connect, sync proof
- **Tests:** `crates/control-cli/tests/host_contract.rs`, `test/roblox-toolchain-doctor.test.js`
- **Canonical contracts:** Host Protocol Rojo summary and toolchain lock

<!-- context-section {"id":"harness.project-index","aliases":[],"routes":["harness.project-index"]} -->

## Project registry

- **Status:** Implemented fixed reviewed registry
- **Source location:** `config/rbx-control-projects.json`, `crates/control-cli/src/host/providers.rs`
- **Owner:** Rust project provider
- **Inputs:** bounded embedded registry entries and root-contained project files
- **Outputs:** opaque project summaries and fingerprint/validation evidence
- **Dependencies:** path-safety and SHA-256 helpers
- **Security boundary:** maximum eight projects; renderer never receives raw roots
- **Lifecycle:** embedded at build; observed on initialization and refresh
- **Implemented capabilities:** one reviewed development-only smoke project
- **Unavailable capabilities:** renderer-supplied roots or unreviewed dynamic discovery
- **Tests:** `crates/control-cli/tests/host_contract.rs`
- **Canonical contracts:** project registry JSON and Host Protocol project summary

<!-- context-section {"id":"harness.validation","aliases":[],"routes":["harness.validation"]} -->

## Validation

- **Status:** Implemented source-tree quality gate
- **Source location:** `scripts/test-all.ps1`, `package.json`, `Cargo.toml`
- **Owner:** developer/CI invocation
- **Inputs:** current source, lockfiles, toolchain
- **Outputs:** format, lint, type, test, build, smoke markers
- **Dependencies:** pinned project-local Node/npm and Rust/Cargo tools
- **Security boundary:** checks do not authorize publication or production mutation
- **Lifecycle:** explicit invocation only; failed steps stop the gate
- **Implemented capabilities:** current local multi-language gate
- **Unavailable capabilities:** automatic proof of Studio, Play, package acceptance, or absence of all defects
- **Tests:** `scripts/test-all.ps1`
- **Canonical contracts:** package scripts and workspace lint configuration

<!-- context-section {"id":"harness.test-orchestrator","aliases":[],"routes":["harness.test-orchestrator"]} -->

## Test orchestrator

- **Status:** Unavailable as a durable Studio state machine
- **Source location:** `project://roblox-toolchain-smoke/tests`
- **Owner:** No authoritative daemon test-state owner yet
- **Inputs:** smoke Luau test modules exist outside this repository
- **Outputs:** No phase-10B Play/Edit test result claimed
- **Dependencies:** future controlled Studio/Rojo selection and lease
- **Security boundary:** no loadstring, arbitrary source execution, localhost polling from Luau, or hidden production harness
- **Lifecycle:** Not implemented
- **Implemented capabilities:** source-tree JavaScript/Rust tests and a separate smoke project fixture
- **Unavailable capabilities:** durable Edit/Play orchestration and semantic Studio actions
- **Tests:** `test`, `apps/desktop/renderer`, `crates/control-cli/tests`
- **Canonical contracts:** future TEST_EXECUTION_POLICY.md

<!-- context-section {"id":"harness.recovery","aliases":[],"routes":["harness.recovery"]} -->

## Recovery

- **Status:** Partial host-process recovery implemented
- **Source location:** `src/control-host-supervisor.js`, `src/window-lifecycle.js`, `UPSTREAM.md`
- **Owner:** Electron main for owned children; operator for source recovery
- **Inputs:** owned process identity, shutdown deadlines, verified Git/archive provenance
- **Outputs:** cleaned exact child tree or structured stop failure
- **Dependencies:** OS process cleanup and preserved upstream history
- **Security boundary:** never close unknown/user-owned Studio or rewrite history automatically
- **Lifecycle:** graceful stop then bounded exact-tree cleanup
- **Implemented capabilities:** host cleanup and documented upstream recovery point
- **Unavailable capabilities:** Studio/Rojo mutation rollback, durable control leases, asset/publish rollback
- **Tests:** `test/control-host-supervisor.test.js`, `test/window-lifecycle.test.js`
- **Canonical contracts:** repository cleanup rules and UPSTREAM.md

<!-- context-section {"id":"harness.assets","aliases":[],"routes":["harness.assets"]} -->

## Desktop assets

- **Status:** Implemented local static product artwork
- **Source location:** `assets`, `scripts/generate-icons.mjs`
- **Owner:** desktop build
- **Inputs:** reviewed local icon sources
- **Outputs:** platform application and tray icons
- **Dependencies:** icon generator
- **Security boundary:** no remote asset fetching or credentials
- **Lifecycle:** generated explicitly; packaged as declared inputs
- **Implemented capabilities:** RBX Control desktop identity artwork
- **Unavailable capabilities:** Roblox asset upload or Creator Store operation
- **Tests:** `test/branding.test.js`
- **Canonical contracts:** package build files and branding gate

<!-- context-section {"id":"harness.releases","aliases":[],"routes":["harness.releases"]} -->

## Release workflow

- **Status:** Workflow present; release not authorized or accepted
- **Source location:** `.github/workflows/release.yml`, `package.json`
- **Owner:** repository release workflow
- **Inputs:** reviewed commit and explicit workflow conditions
- **Outputs:** potential platform build artifacts
- **Dependencies:** GitHub Actions and electron-builder
- **Security boundary:** no publication is authorized in Phase 10-B
- **Lifecycle:** not invoked by context planning
- **Implemented capabilities:** build configuration only
- **Unavailable capabilities:** accepted installer/portable release, signing, publishing
- **Tests:** `test/branding.test.js`
- **Canonical contracts:** package metadata and no-release requirement

<!-- context-section {"id":"harness.packaging","aliases":[],"routes":["harness.packaging"]} -->

## Packaging inputs

- **Status:** Configured but unaccepted
- **Source location:** `package.json`, `scripts/package-win.ps1`
- **Owner:** electron-builder invocation
- **Inputs:** declared src/config/protocol/renderer/assets/legal files and release host binary
- **Outputs:** source-configured NSIS/ZIP targets when explicitly built
- **Dependencies:** renderer/preload/host builds and electron-builder
- **Security boundary:** must exclude credentials, databases, logs, screenshots, caches, and tool archives
- **Lifecycle:** explicit packaging command only; no automatic publish
- **Implemented capabilities:** metadata, target, file, and extra-resource declarations
- **Unavailable capabilities:** packaged runtime acceptance, signing, verified host discovery in artifact
- **Tests:** `scripts/smoke-preload-electron.mjs`
- **Canonical contracts:** package.json build configuration

<!-- context-section {"id":"harness.security","aliases":[],"routes":["harness.security"]} -->

## Path safety and renderer security

- **Status:** Implemented for current read-only boundary
- **Source location:** `crates/control-cli/src/host/path_safety.rs`, `src/renderer-security.js`, `src/window-options.js`
- **Owner:** Rust host and Electron main
- **Inputs:** configured paths, navigation/permission events, renderer requests
- **Outputs:** root-contained reads or fail-closed errors; denied unsafe renderer actions
- **Dependencies:** canonical path checks and Electron security settings
- **Security boundary:** reject reparse escapes, oversized/untrusted paths, remote navigation, permissions, popups, and generic APIs
- **Lifecycle:** checks apply per read/event/window
- **Implemented capabilities:** bounded root containment and sandbox boundary
- **Unavailable capabilities:** proof against every future mutation path
- **Tests:** `test/renderer-security.test.js`, `test/window-options.test.js`, `crates/control-cli/tests/host_contract.rs`
- **Canonical contracts:** repository security rules and Host Protocol bounds

<!-- context-section {"id":"harness.diagnostics","aliases":[],"routes":["harness.diagnostics"]} -->

## Provider refresh and activity

- **Status:** Implemented bounded diagnostics
- **Source location:** `crates/control-cli/src/host/refresh.rs`, `crates/control-cli/src/host/activity.rs`, `crates/control-cli/src/host/providers.rs`
- **Owner:** Rust host session
- **Inputs:** provider observations and lifecycle events
- **Outputs:** bounded activity pages, provider transitions, warnings, refresh notifications
- **Dependencies:** five provider lanes and activity capacity 200
- **Security boundary:** sanitized messages, opaque tokens, bounded history
- **Lifecycle:** one refresh at a time with cancellation/timeout and terminal outcome
- **Implemented capabilities:** project/toolchain/Studio/Rojo/Studio-MCP isolation and evidence transitions
- **Unavailable capabilities:** raw command output, credentials, unbounded logs
- **Tests:** `crates/control-cli/tests/host_contract.rs`
- **Canonical contracts:** Host Protocol activity/refresh definitions

<!-- context-section {"id":"context.current-architecture.ui-controller","aliases":[],"routes":["harness.renderer","harness.ipc"]} -->

## UI controller

- **Status:** Implemented sanitization and opaque-token boundary
- **Source location:** `src/control-ui-controller.js`, `src/codex-ui-controller.js`
- **Owner:** Electron main
- **Inputs:** validated host/Codex observations, renderer-session tokens, and a bounded context question
- **Outputs:** bounded renderer-safe snapshots, operations, and token-sanitized context plans
- **Dependencies:** host supervisor, Codex App Server controller, desktop contracts
- **Security boundary:** maps raw host identifiers to per-renderer opaque tokens and sanitizes reasons/activity
- **Lifecycle:** session registration, bounded listeners, refresh ownership, disposal
- **Implemented capabilities:** read-only project selection, refresh/cancel, activity pagination, one fixed context-preview operation, and restricted Codex history metadata
- **Unavailable capabilities:** prompt/model turns, raw roots/PIDs, generic methods, Studio/Rojo mutation
- **Tests:** `test/control-ui-controller.test.js`, `test/codex-ui-controller.test.js`
- **Canonical contracts:** desktop contracts and blocker 0004

<!-- context-section {"id":"context.current-architecture.rust-host","aliases":[],"routes":["harness.host-state"]} -->

## Rust host

- **Status:** Implemented read-only stdio daemon
- **Source location:** `crates/control-cli/src/host`
- **Owner:** one host process/session
- **Inputs:** fixed CLI host --stdio and versioned protocol
- **Outputs:** read-only project/provider snapshots, lifecycle notifications, and bounded context results
- **Dependencies:** serde/serde_json plus internal bounded process/path/hash helpers
- **Security boundary:** unsafe Rust forbidden, bounded protocol, embedded reviewed config, no network listener
- **Lifecycle:** initialize, validate embedded context registries, observe or resolve bounded context, refresh/cancel, shutdown
- **Implemented capabilities:** read-only Host Protocol v1.0 observation and additive v1.1 context operations backed by embedded registries/documents
- **Unavailable capabilities:** mutation, database, asset queue, test orchestration
- **Tests:** `crates/control-cli/tests/host_contract.rs`
- **Canonical contracts:** protocol schema and state model

<!-- context-section {"id":"context.current-architecture.contracts","aliases":[],"routes":["harness.host-protocol"]} -->

## Existing contracts

Canonical machine-readable contracts are `protocol/rbx-control-host-v1.schema.json`, `protocol/rbx-control-host-v1.1.schema.json`, and their matching fixtures. Version 1.1 is additive; version 1.0 remains a separately fingerprinted supported contract. Separately supplied private contracts are local-only reference material and are not build inputs. Do not duplicate the canonical schema in prose or silently change v1.0 semantics.

<!-- context-section {"id":"context.current-architecture.smoke-project","aliases":[],"routes":["harness.project-index"]} -->

## Existing smoke project

The reviewed development-only project is configured by `config/rbx-control-projects.json`. Its root is relative to the repository parent by default (`TestProjects/RobloxToolchainSmoke`) and may be replaced by an absolute `RBX_CONTROL_PROJECT_ROOT` override. It has a Rojo project, strict Luau smoke source, generated SHA-256 source fingerprint, build artifact, and separate tests. It does not establish gameplay entities or production architecture.

<!-- context-section {"id":"tooling.roblox","aliases":[],"routes":["tooling.roblox"]} -->

## Roblox tooling

The repository locks Rojo 7.7.0 and five other primary tools in `config/roblox-toolchain.lock.json`. Observation verifies paths/versions/hashes/signature state where defined. Tool presence does not authorize installation, Studio control, plugin connection, or synchronization claims.

<!-- context-section {"id":"context.current-architecture.packaging-runtime","aliases":[],"routes":["harness.packaging"]} -->

## Missing package runtime

Package configuration declares the release Rust host as an extra resource, but no accepted packaged-host discovery/layout, installer/portable artifact smoke, code-signing proof, or complete owned-process cleanup evidence exists. Packaging remains pending.
