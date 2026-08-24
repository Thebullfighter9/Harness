<!-- context-document {"id":"context.packaging","title":"Packaging Context","scope":"packaging","status":"current","aliases":["package disambiguation"],"routes":["packaging.desktop-electron","packaging.windows-installer","packaging.windows-portable","packaging.desktop-bundled-binary","packaging.roblox-place-build","packaging.roblox-model","packaging.roblox-package","packaging.roblox-asset","packaging.roblox-studio-plugin","packaging.wally-library","packaging.rojo-project","packaging.test-harness","packaging.release-candidate","packaging.publishing","packaging.signing","packaging.licenses"],"sourceIds":[],"codePaths":["package.json","scripts/package-win.ps1","config/rbx-control-projects.json"],"tests":["test/branding.test.js"],"lastVerifiedCommit":null} -->

# Packaging Context

“Package” is ambiguous. Select exactly the artifact family and its authority, inputs, verification, cleanup, and publication state. This document describes routing and current evidence; it does not authorize a build or publish action.

<!-- context-section {"id":"packaging.desktop-electron","aliases":[],"routes":["packaging.desktop-electron"]} -->

## Desktop Electron

Use Electron main/preload/renderer build inputs, fixed sandbox boundaries, the bundled Rust host, legal files, cleanup, and packaged smoke evidence. Current configuration exists; packaged runtime acceptance does not.

<!-- context-section {"id":"packaging.windows-installer","aliases":[],"routes":["packaging.windows-installer"]} -->

## Windows Installer

The configured Windows installer target is NSIS x64. Verify produced artifact metadata, installation/uninstallation, host discovery, no credential inclusion, owned-process cleanup, and rollback before acceptance. No accepted installer exists.

<!-- context-section {"id":"packaging.windows-portable","aliases":[],"routes":["packaging.windows-portable"]} -->

## Windows Portable

The configured portable target is a Windows x64 ZIP. Verify extraction, relocatable host discovery, startup, smoke behavior, cleanup, and legal notices. A source-tree build does not prove these.

<!-- context-section {"id":"packaging.desktop-bundled-binary","aliases":[],"routes":["packaging.desktop-bundled-binary"]} -->

## Desktop Bundled Binary

The Rust `roblox-control` release binary is declared as an Electron extra resource. Verify exact packaged path, hash/build provenance, executable identity, startup handshake, and cleanup inside each artifact.

<!-- context-section {"id":"packaging.roblox-place-build","aliases":[],"routes":["packaging.roblox-place-build"]} -->

## Roblox Place Build

Route to the selected Rojo project, source fingerprint, dependencies, generated inputs, development-only harness exclusion, validation, artifact hash, and rollback metadata. The current smoke place is development-only and not a production release.

<!-- context-section {"id":"packaging.roblox-model","aliases":[],"routes":["packaging.roblox-model"]} -->

## Roblox Model

Resolve the exact confirmed model, source mapping, hierarchy, scripts, dependencies, permissions, ownership, versioning, consumer compatibility, tests, and security review. `TODO: Confirm` the model; do not turn a generic question into an invented asset.

<!-- context-section {"id":"packaging.roblox-package","aliases":[],"routes":["packaging.roblox-package"]} -->

## Roblox Package

Resolve linked-source rules, package ownership, update behavior, permissions, source authority, versioning, consumers, migration, and rollback. `TODO: Verify` current Roblox package behavior before implementation.

<!-- context-section {"id":"packaging.roblox-asset","aliases":[],"routes":["packaging.roblox-asset"]} -->

## Roblox Asset

Resolve the exact asset type, owner, permissions, source, upload authorization, moderation/review state, consumers, and rollback. Context planning never uploads. `TODO: Verify` current asset APIs and product rules.

<!-- context-section {"id":"packaging.roblox-studio-plugin","aliases":[],"routes":["packaging.roblox-studio-plugin"]} -->

## Roblox Studio Plugin

Separate plugin source/package identity, permissions, installation target, Studio version, settings, network behavior, update route, signing/provenance, and cleanup. The Phase 10-B connection gate may use only the already reviewed matching Rojo plugin.

<!-- context-section {"id":"packaging.wally-library","aliases":[],"routes":["packaging.wally-library"]} -->

## Wally Library

Route to `wally.toml`, semantic version, dependencies/lock, exports, license, tests, compatibility, and registry publication. `TODO: Confirm` a target library and publication authority; the smoke project's development dependencies are not a publishable RBX Control package.

<!-- context-section {"id":"packaging.rojo-project","aliases":[],"routes":["packaging.rojo-project"]} -->

## Rojo Project

Route to `default.project.json`, exact project root, DataModel mapping, serve endpoint, generated/package inputs, fingerprint, build command, and release exclusions. Do not infer plugin synchronization from a Rojo process or listener.

<!-- context-section {"id":"packaging.test-harness","aliases":[],"routes":["packaging.test-harness"]} -->

## Test Harness

Keep development-only test source, packages, generated runners, release exclusion, semantic actions, strict validation, and cleanup explicit. A hidden production harness, arbitrary source execution, or localhost polling from Luau is prohibited.

<!-- context-section {"id":"packaging.release-candidate","aliases":[],"routes":["packaging.release-candidate"]} -->

## Release Candidate

A candidate requires an immutable source revision, generated-context check, full validation, artifact hashes, legal inputs, package smoke, rollback metadata, and unresolved-blocker review. Building an artifact alone does not accept it.

<!-- context-section {"id":"packaging.publishing","aliases":[],"routes":["packaging.publishing"]} -->

## Publishing

Publishing is a separate authorized mutation with identity, destination, approval, checkpoint, timeout, cancellation, evidence, and rollback. This phase authorizes no Roblox experience, asset, package, installer, or release publication.

<!-- context-section {"id":"packaging.signing","aliases":[],"routes":["packaging.signing"]} -->

## Signing

Record whether code signing applies, signer identity without secrets, verification method, timestamp state, artifact hash, and failure behavior. The desktop signing state is not accepted and remains `TODO: Confirm`.

<!-- context-section {"id":"packaging.licenses","aliases":[],"routes":["packaging.licenses"]} -->

## Licenses

Include MIT license, NOTICE, third-party notices, upstream attribution, and dependency/tool licenses required by the actual artifact. Verify packaged presence and dependency inventory; never treat a notice file alone as a complete license audit.

<!-- context-section {"id":"assets.general","aliases":[],"routes":["assets.general"]} -->

## Asset handling

Treat local desktop artwork, Roblox assets, models, packages, and Creator Store dependencies as different trust and lifecycle domains. Resolve provenance, license, owner, permissions, consumers, and mutation authorization before use.
<!-- context-section {"id":"release.gates","aliases":[],"routes":["release.gates"]} -->

## Release gates

Release preparation and release publishing are distinct. Phase 10-B forbids publication. Package acceptance requires direct artifact/runtime evidence and complete owned-child cleanup; a CI or local build alone is insufficient.
