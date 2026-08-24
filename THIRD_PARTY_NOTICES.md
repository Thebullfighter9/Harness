# Third-Party Notice Status

This file records known direct redistribution and development inputs. It is not an exhaustive legal opinion. Any packaged artifact requires a fresh inventory of the exact files it contains.

## Upstream history

The baseline desktop shell came from `steven-kid/deepseek-harness-desktop` under the MIT License. The old DeepSeek Harness runtime packages, generated Node executable, hidden-console helper, marketing site, fonts, screenshots, and whale artwork are no longer active package inputs. The historical runtime license remains preserved in [third-party-licenses/deepseek-harness-LICENSE](third-party-licenses/deepseek-harness-LICENSE); preservation does not mean that runtime is still bundled.

## Desktop build and runtime tooling

| Component | Locked version | Purpose | Declared license |
| --- | --- | --- | --- |
| Electron | 43.4.1 | Desktop runtime | MIT |
| electron-builder | 26.15.3 | Build-only packaging | MIT |
| Biome | 2.5.10 | Formatting and linting | MIT OR Apache-2.0 |
| Node.js | 24.19.0 | Development tooling | MIT plus bundled third-party notices |
| Rust toolchain | 1.98.0 | Backend build toolchain | Apache-2.0 OR MIT plus bundled components |
| llvm-dlltool | 22.1.8 from llvm-mingw 20260616 | Development-only GNU Rust import-library helper | Apache-2.0 WITH LLVM-exception |

The development-only `llvm-dlltool` files remain under `llvm-dlltool-22.1.8` in the configured tools root. Their local provenance record contains the source, checksum, selected-file inventory, and license. Neither the tool files nor that workstation-local provenance record is included by the Electron package manifest.

## Renderer packages

React and React DOM are the only direct renderer runtime packages. The remaining packages are build- or test-only unless a later artifact inventory proves otherwise.

| Package | Version | Role | Declared license |
| --- | --- | --- | --- |
| `react` | 18.3.1 | Renderer runtime | MIT |
| `react-dom` | 18.3.1 | Renderer runtime | MIT |
| `@testing-library/dom` | 10.4.1 | Test-only | MIT |
| `@testing-library/jest-dom` | 7.0.1 | Test-only | MIT |
| `@testing-library/react` | 16.3.2 | Test-only | MIT |
| `@testing-library/user-event` | 14.6.6 | Test-only | MIT |
| `@types/node` | 24.13.3 | Build-only | MIT |
| `@types/react` | 18.3.31 | Build-only | MIT |
| `@types/react-dom` | 18.3.7 | Build-only | MIT |
| `@vitejs/plugin-react` | 6.1.0 | Build-only | MIT |
| `jsdom` | 30.0.1 | Test-only | MIT |
| `typescript` | 7.0.2 | Build-only | Apache-2.0 |
| `vite` | 8.2.2 | Build-only | MIT |
| `vitest` | 4.1.11 | Test-only | MIT |

## Rust packages

The `roblox-control` foundation binary directly depends on:

| Crate | Version | Declared license |
| --- | --- | --- |
| `clap` | 4.6.6 | MIT OR Apache-2.0 |
| `serde` | 1.0.229 | MIT OR Apache-2.0 |
| `serde_json` | 1.0.151 | MIT OR Apache-2.0 |

Cargo currently resolves additional transitive crates. Direct declarations are not a substitute for a generated license inventory of a final binary.

## Remaining packaging notice work

- Generate npm and Cargo transitive notice appendices from the exact final shipped artifacts.
- Inventory Electron, Chromium, and bundled Node notices from the final package rather than from development `node_modules` alone.
- Confirm which legal files electron-builder includes in each target and inspect the resulting installer metadata.
- Do not redistribute a package until this artifact-level review and the separate packaged smoke are complete.
