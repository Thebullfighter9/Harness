# Upstream Provenance and Recovery

## Baseline

| Field | Value |
| --- | --- |
| Repository | `https://github.com/steven-kid/deepseek-harness-desktop.git` |
| Git remote | `upstream` |
| Package version | `0.3.5` |
| Baseline commit | `f24e2c1b687e7fe0e4cefa7beee800fe4e8ea218` |
| Imported inventory | 53 files |
| License | MIT |
| Private recovery copy | Verified separately outside the public repository; its location and digest are intentionally not published |

The imported filesystem exactly matched the baseline commit before local product work began. Import steps and the complete pre-sanitization lineage remain available only in separately retained private recovery history; they are not reachable from the sanitized public branch.

## Migration status

| Category | Current status |
| --- | --- |
| Upstream source | Selected desktop-shell code retained or rewritten under MIT |
| DeepSeek packages | Removed from the active manifest and regenerated lock in Phase 9-B |
| Upstream Electron startup | Removed; recovery remains the verified baseline commit/archive, not an active fallback |
| RBX Control foundation | Active Electron/React renderer on `rbx-control-development` |
| Modified upstream files | Product metadata, renderer, main/preload integration, tests, scripts, workflow, legal notices, and package lock |
| Updated upstream dependencies | Electron `43.4.0` to `43.4.1`; electron-builder `26.0.12` to `26.15.3` |
| Added foundation | Rust workspace, Setup/Overview renderer preview, Windows scripts, policy, tests, and documentation |
| Removed upstream files or runtime packages | Old product runtime graph, web-service wrapper, marketing website, generated launcher/runtime files, artwork, and obsolete tests/scripts |

DeepSeek runtime code, artwork, fonts, packages, and active product identity were removed only after the local renderer replaced the old runtime path. Required copyright and license notices remain in the legal/provenance files and Git history.

The Electron package manifest now points at the local RBX Control renderer and original local artwork. Packaging is still unaccepted until the separate artifact, discovery, metadata, smoke, and cleanup gates pass.

## Reviewed update procedure

1. Fetch `upstream` without changing the working tree.
2. Compare commits, dependency changes, licenses, install scripts, security advisories, and behavior.
3. Integrate only reviewed changes needed by the retained migration path.
4. Run applicable baseline and replacement tests.
5. Never force-push, rewrite upstream history, or silently replace notices.

## Recovery

The upstream filesystem can be reconstructed from baseline commit `f24e2c1b687e7fe0e4cefa7beee800fe4e8ea218`. A separately retained and verified private recovery copy provides an independent recovery point. Recovery must occur in a separate verified directory or through a reviewed Git operation; do not overwrite uncommitted work or publish private recovery refs.
