# Pinned Roblox Toolchain

RBX Control uses verified portable Roblox development tools from the configured tools root. By default this is the `Tools` directory under the repository parent; an absolute `RBX_CONTROL_TOOLS_ROOT` override is accepted. The repository does not add the tools to the user or machine `PATH` and does not rely on a global Rokit shim.

The machine-readable lock is `config/roblox-toolchain.lock.json`. It records the exact release asset, archive SHA-256, installed executable SHA-256, license declaration, version probe, Rojo managed-plugin hash, and Jest Roblox package pins used for the Phase 4 smoke project.

Run the read-only verification from the repository root:

```powershell
.\scripts\doctor-roblox-toolchain.ps1
.\scripts\doctor-roblox-toolchain.ps1 -Json
```

The doctor validates the lock's exact required tool set and allowlisted read-only probe contract, temporarily prepends only the pinned versioned directories to its own process `PATH`, sets its own process-scoped `ROKIT_ROOT`, rejects reparse-point paths, verifies every installed executable hash, runs bounded version/help probes, and exactly restores both environment values before exit. A malformed lock, missing required tool, hash mismatch, version mismatch, timeout, unsafe path, or missing managed plugin produces a non-zero exit code. Its `ready` value applies only to the `portable_roblox_toolchain` scope; `phase4Complete` remains false because Studio and smoke-project checks are separate gates.

The lock deliberately does not treat these observations as proof of end-to-end readiness:

- Roblox Studio is user-scoped and auto-updating, so its current version and Roblox Corporation signature must be verified and recorded separately.
- A managed Rojo plugin file does not prove that Studio loaded it or that it connected to the matching Rojo server.
- Jest Roblox is installed only in the configured smoke-project root. Its default is `TestProjects/RobloxToolchainSmoke` under the repository parent, and an absolute `RBX_CONTROL_PROJECT_ROOT` override is accepted. Its version-pinned dependency graph and reviewed local tree have separate validation there; Wally 0.3.2 has no strict locked mode or per-package checksums, and runtime execution still requires the real Studio gate.
- Luau does not expose a supported `--version` flag. Its version is established by the exact-tag archive and hashes; the doctor uses a bounded `--help` execution probe.

When a pin changes, re-query the official exact-tag release, download only the official asset to a bounded temporary directory outside the repository, inspect the archive paths before extraction, compare any upstream digest, calculate local archive and executable SHA-256 values, verify the tagged license declaration, run the doctor and smoke-project gates, update the private provenance record, and then remove the temporary archive unless it is intentionally retained as protected evidence.

These portable developer tools and smoke-project packages are not bundled in the desktop application. If a later packaging phase starts redistributing them, update the application third-party notice inventory and preserve all applicable licenses before building artifacts.
