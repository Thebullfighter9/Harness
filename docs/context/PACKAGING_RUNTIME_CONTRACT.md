<!-- context-document {"id":"context.packaging-runtime-contract","title":"Packaging Runtime Contract","scope":"desktop-packaging","status":"planned-unaccepted","aliases":["packaged runtime","desktop acceptance"],"routes":["harness.packaging","harness.releases"],"sourceIds":[],"codePaths":["package.json","scripts","src","target/release"],"tests":["test","scripts/smoke-preload-electron.mjs","scripts/smoke-ui-electron.mjs"],"lastVerifiedCommit":null} -->

# Packaging Runtime Contract

The source tree declares desktop package inputs and platform targets, but no installer or portable artifact is accepted for Phase 10-B. A successful source build, Electron smoke, or unpacked directory is not packaged-runtime acceptance. Publication remains unauthorized.

<!-- context-section {"id":"context.packaging-runtime-contract.inputs","aliases":[],"routes":["harness.packaging","harness.security"]} -->

## Allowed inputs

Packages may contain only declared application source/runtime files, compiled renderer assets, fixed preload bundle, versioned protocol/context registries and documentation, reviewed static assets, legal notices, and the exact platform `roblox-control` release binary. Package generation must exclude credentials, environment captures, databases, logs, screenshots, Studio/Rojo evidence, knowledge caches, tool archives, test results, temporary files, and private workstation paths.

The renderer must remain sandboxed and offline by default. Packaging cannot widen preload/IPC authority, add dynamic plugins, search arbitrary PATH entries, or download executable runtime components.

<!-- context-section {"id":"context.packaging-runtime-contract.host","aliases":[],"routes":["harness.packaging","harness.host-protocol"]} -->

## Host discovery and ownership

The packaged main process must resolve one exact platform host inside the application resources, verify its expected package-relative location and identity, and spawn it with fixed arguments, minimal environment, `shell: false`, bounded stdio, and exact-child cleanup. Development fallback paths, current working directory, user PATH, WindowsApps aliases, and renderer-supplied paths are forbidden in packaged mode.

Host Protocol negotiation, schema fingerprints, v1.0 fallback, v1.1 context capability checks, and safe renderer projection must behave the same in the accepted package as in source-tree tests.

<!-- context-section {"id":"context.packaging-runtime-contract.acceptance","aliases":[],"routes":["harness.packaging","harness.validation"]} -->

## Acceptance matrix

Each claimed artifact requires an explicit build plus inspection of its file manifest, hashes, legal files, icons/metadata, host location, protocol/context assets, and absence of forbidden content. Runtime acceptance must launch the actual portable or installed artifact, exercise preload and read-only host/context flows, verify renderer sandbox/navigation policy, terminate all exact owned children, and confirm uninstall or cleanup behavior where applicable.

Installer, portable archive, upgrade, downgrade, uninstall, code signing, SmartScreen/notarization, offline startup, corrupted/missing host, read-only install directory, non-ASCII user path, and rollback results must be reported separately. Passing one artifact or platform does not accept another.

<!-- context-section {"id":"context.packaging-runtime-contract.release","aliases":[],"routes":["harness.releases","harness.recovery"]} -->

## Release and rollback boundary

Packaging does not imply release authorization. A future release requires a reviewed clean commit, approved version, reproducible artifact provenance, checksums, security/quality evidence, rollback instructions, and an explicit publication decision. No installer, archive, tag, GitHub Release, auto-update, Roblox publication, or asset upload is authorized by this contract.

<!-- context-section {"id":"context.packaging-runtime-contract.unknowns","aliases":[],"routes":["harness.packaging"]} -->

## Unresolved decisions

- `TODO: Confirm:` the accepted packaged host layout and resolver behavior for installed and portable Windows artifacts.
- `TODO: Confirm:` code-signing identity, timestamping, update channel, upgrade/downgrade policy, and rollback mechanism.
- `TODO: Confirm:` platform-specific macOS/Linux hardening and acceptance before claiming those targets.
- `TODO: Confirm:` final artifact retention, checksum publication, SBOM/provenance, and release-monitoring requirements.
