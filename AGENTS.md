# RBX Control Desktop Repository Instructions

## Scope and identity

- Repository: the directory containing this file
- Workspace root: the repository parent by default, or the absolute `RBX_CONTROL_WORKSPACE_ROOT` override
- Development branch: `rbx-control-development`
- Upstream remote: `https://github.com/steven-kid/deepseek-harness-desktop.git`
- Product name: **RBX Control**
- Backend binary: `roblox-control`
- Keep local tools, test projects, caches, backups, and private evidence outside Git under workspace-scoped directories or explicit absolute overrides.

Read current source, tests, repository decisions, and any separately supplied private continuation material relevant to the task. Private continuation material and evidence remain local-only and are not public repository inputs. The prior Roblox Project Control MCP specification referenced by earlier work is currently missing. Mark omitted contract details `TODO: Confirm`; do not invent them.

## Architecture and trust boundaries

- One authoritative daemon owns mutable control state for each canonical project.
- Electron and the MCP adapter are clients of that daemon. They must not start parallel Rojo servers, Studio controllers, test orchestrators, databases, or asset queues.
- Codex mutations flow through Roblox Control MCP. Raw Studio MCP is not a second normal write-capable Codex server.
- The Electron renderer may call only explicitly named, runtime-validated preload operations. Never expose a generic shell, filesystem, environment, child-process, named-pipe, or credential API.
- Use a user-restricted Windows named pipe, typed messages, explicit identity, bounded input/output/history, timeouts, cancellation, cleanup, and fail-closed version checks.
- Detect ambiguity, wrong project, wrong Studio, wrong place, and fingerprint mismatch before mutation.
- Preserve the upstream application startup until its replacement is implemented and validated.

## Safety and provenance

- Preserve upstream provenance, the MIT license, required notices, and the separately retained private recovery history. The public development branch intentionally starts from a sanitized root; never push or rewrite the private recovery history.
- Do not tag, publish a desktop release, publish a Roblox experience, or upload a real asset during initial implementation.
- Never read or store credentials, browser cookies, `.ROBLOSECURITY`, Codex tokens, or environment secrets. Redact sensitive values from diagnostics.
- Detect tools before installation. Prefer verified official portable tools under the configured tools root (the workspace `Tools` directory by default); record source, version, path, hash, license, and any unavoidable external writes.
- Do not execute downloaded scripts blindly, weaken Electron sandboxing, or dynamically load untrusted plugins.
- Use bounded retries: no more than two automatic retries for the same root cause.

## Implementation and validation

- Make additive, phase-gated changes; avoid big-bang moves and empty scaffolding.
- Do not add fake success states, placeholder core implementations, `todo!()`, `unimplemented!()`, or silent failure paths.
- Every task, listener, timer, stream, child process, lease, window, and temporary file needs an owner and cleanup on success, failure, cancellation, replacement, and shutdown.
- Run relevant format, lint, type, unit, integration, security, lifecycle, build, and manual checks. Report unavailable or skipped checks honestly.
- Update separately supplied private phase records only at phase gates, meaningful decisions, blockers, evidence captures, real Studio tests, packaged tests, and final completion. Never add their raw evidence to this repository.
- Never claim Studio, Rojo, MCP, a validator, packaging, security, performance, or cleanup succeeded without direct applicable evidence.
