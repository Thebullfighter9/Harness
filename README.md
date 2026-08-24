# RBX Control

![RBX Control icon](assets/icon.png)

RBX Control is a local Roblox development control center with one authoritative read-only project-observation service and bounded Codex inspection. The desktop application uses a Rust host over local stdio, an Electron-main supervisor and sanitizer, a sandboxed preload, and a local React/Vite renderer with fixed runtime-validated IPC operations.

This repository is an in-progress development build. It does not imply affiliation with Roblox, OpenAI, Codex, or Rojo.

## Current interface

The application has five primary destinations:

- Overview — coherent host, project, toolchain, Studio, Rojo, and Studio MCP evidence.
- Agent — bounded Codex inspection, history-only thread metadata, and an explicitly disabled composer.
- Connections — separate desktop, host, project, toolchain, Studio, Rojo, Studio MCP, and Codex state.
- Activity — bounded sanitized host and application records with filters and pagination.
- Settings — working session-only appearance and presentation preferences.

Prompt submission remains disabled with `CODEX_RESTRICTED_READ_UNAVAILABLE`. The currently reviewed stable App Server protocol and configuration layers cannot jointly prove project-only readable roots and complete isolation from inherited MCP servers, skills, plugins, apps/connectors, hooks, and related capabilities. Existing threads are metadata/history only and are not resumed for a secure turn.

## Requirements

- Windows for the currently validated desktop workflow.
- The project-local Node.js, npm, Rust, and Cargo tools under the configured tools root. The default is the workspace-sibling `Tools` directory; `RBX_CONTROL_TOOLS_ROOT` may supply an absolute override.
- The reviewed isolated project under the configured project root. The default is the workspace-sibling `TestProjects/RobloxToolchainSmoke` directory; `RBX_CONTROL_PROJECT_ROOT` may supply an absolute override.
- An official supported Codex executable is optional for inspection development and is not bundled.

No credential belongs in this repository. Codex owns its authentication state; the renderer receives only bounded sanitized metadata.

## Setup and development

From the repository root:

```powershell
.\scripts\setup.ps1
.\scripts\doctor.ps1
.\scripts\dev.ps1
```

`setup.ps1` installs the lockfile-pinned npm graph with lifecycle scripts disabled, runs the reviewed Electron installer, and regenerates the local product icons. It does not install or modify Codex user configuration, Roblox Studio settings, credentials, plugins, skills, apps, connectors, or hooks.

## Validation

```powershell
.\scripts\test-all.ps1
```

Focused npm commands include:

```powershell
npm run format:check
npm run lint
npm run typecheck
npm test
npm run test:electron
npm run test:ui
npm run smoke:host-protocol
npm run build
npm audit --audit-level=low
```

The normal test workflow includes the active-product branding gate. Passing checks establish only their recorded scope; they do not prove that the application has no defects or that secure conversations or packaging are accepted.

## Security boundary

- Electron renderer sandboxing, context isolation, disabled Node integration, web security, local-document navigation, denied permissions, and denied new windows remain mandatory.
- Electron main owns one exact `roblox-control host --stdio` child. Host Protocol v1 is JSON-RPC 2.0 JSONL over private child stdio with a mandatory version/fingerprint handshake, bounded messages and work, cancellable read-only refresh, and graceful then exact-tree cleanup.
- The control preload exposes only snapshot, registered-project selection, refresh/cancel, bounded activity pagination, and subscription operations. It exposes no raw protocol, path, PID, command, endpoint, Studio MCP tool, external listener, process-control, install, Play, test, save, publish, or mutation operation.
- Host project roots and process observations remain in Rust/Electron main. Electron replaces host identifiers with renderer- and session-scoped opaque tokens and sanitizes public reasons and activity.
- The Codex preload remains a separate fixed inspection boundary and exposes no generic shell, filesystem, process, environment, credential, transport, MCP-call, skill-call, or approval-response API.
- Timeline data is normalized in Electron main and rendered as plain text. Raw HTML, remote images, and external navigation are not supported.
- Thread creation, thread resumption, and prompt text are rejected in Electron main before they reach the controller while blocker 0004 remains open.
- The renderer offers only safe observation refresh and cancellation. It does not offer install, connect, disconnect, restart, process control, or project mutation.

The canonical source for the original RBX Control Host Protocol `1.0` is [`protocol/rbx-control-host-v1.schema.json`](protocol/rbx-control-host-v1.schema.json). It defines the complete read-only method and notification surface, transport/admission limits, evidence levels, ownership classes, and deterministic compatibility fingerprint. It is not represented as a recovered copy of the unavailable earlier Roblox control specification.

See [AGENTS.md](AGENTS.md) for repository rules and [docs/decisions](docs/decisions) for architecture decisions.

## Packaging status

Package metadata and local artwork use the RBX Control identity, but packaged acceptance is pending. The source-tree host can be built for later inclusion; no installer or accepted packaged-host layout is produced here. Do not treat an installer build as accepted until a root artifact is produced, the supported standalone Codex prerequisite and bundled `roblox-control` discovery are resolved, an RBX Control packaged smoke passes, metadata is inspected, and every owned process cleans up.

No release is published by this work.

## License

The desktop shell remains MIT licensed. See [LICENSE](LICENSE), [NOTICE.md](NOTICE.md), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), and [UPSTREAM.md](UPSTREAM.md).

## Upstream attribution

RBX Control was derived from the MIT-licensed [`steven-kid/deepseek-harness-desktop`](https://github.com/steven-kid/deepseek-harness-desktop) repository. That project bundled the MIT-licensed DeepSeek Harness runtime during the original baseline. The active runtime, marketing site, artwork, dependency graph, and product identity have been removed; required copyright and license notices remain in the legal/provenance files. The public branch begins at a sanitized checkpoint, while full recovery history is retained separately and is not published.
