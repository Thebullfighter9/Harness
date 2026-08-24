<!-- context-document {"id":"context.provider-evidence","title":"Host Provider Evidence Model","scope":"harness","status":"current","aliases":["provider evidence"],"routes":["harness.diagnostics","harness.host-state"],"sourceIds":[],"codePaths":["crates/control-cli/src/host/providers.rs","crates/control-cli/src/host/refresh.rs","crates/control-cli/src/host/model.rs"],"tests":["crates/control-cli/tests/host_contract.rs"],"lastVerifiedCommit":null} -->

# Host Provider Evidence Model

The read-only host keeps project, toolchain, Studio, Rojo, and Studio MCP evidence separate and aggregates it without turning detection into authority.

<!-- context-section {"id":"context.provider-evidence.providers","aliases":[],"routes":["context.provider-evidence.providers"]} -->

## Provider inventory

The implemented provider set observes the configured project, six locked tools, Studio process candidates, Rojo process/listener evidence, and Studio MCP process evidence. Each provider has a bounded deadline and a single worker slot for non-cooperative work.

<!-- context-section {"id":"context.provider-evidence.project","aliases":[],"routes":["context.provider-evidence.project"]} -->

## Project evidence

Project evidence covers configuration presence, root-contained source availability, generated source fingerprint state, build artifact presence, validation state, and development-only status. A configured root is not proof that Studio has the matching place open.

<!-- context-section {"id":"context.provider-evidence.studio","aliases":[],"routes":["context.provider-evidence.studio"]} -->

## Studio evidence

Name-only process observation retains unknown ownership, mode, place identity, project match, and control eligibility. The current read-only provider never makes such a session control eligible.

<!-- context-section {"id":"context.provider-evidence.rojo","aliases":[],"routes":["context.provider-evidence.rojo"]} -->

## Rojo evidence

Rojo evidence separates expected/observed version, process presence, project match, loopback listener class, and plugin connection. A running process or open port is not proof of synchronization.

<!-- context-section {"id":"context.provider-evidence.studio-mcp","aliases":[],"routes":["context.provider-evidence.studio-mcp"]} -->

## Studio MCP evidence

Studio MCP evidence separates executable verification, process presence, client connection, selected-Studio match, tool count, read-only probe availability, and last probe. Current name-only observation cannot prove a client connection or selected Studio.

<!-- context-section {"id":"context.provider-evidence.refresh","aliases":[],"routes":["context.provider-evidence.refresh"]} -->

## Refresh lifecycle

Refresh is a bounded, cancellable observation with queued, acquiring, running, cancelling, and completed states. Terminal outcomes remain succeeded, failed, cancelled, timed out, or rejected. Provider failure is not recorded as a successful refresh.
