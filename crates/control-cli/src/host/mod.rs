mod activity;
mod context;
mod model;
mod path_safety;
mod protocol;
mod providers;
mod refresh;
mod server;
mod sha256;

use std::process::ExitCode;

pub use model::{Availability, EvidenceLevel, OwnershipClass};
pub use protocol::{
    METHODS, METHODS_1_1, NOTIFICATIONS, PROTOCOL_VERSION, PROTOCOL_VERSION_1_1, ProtocolLimits,
    protocol_fingerprint,
};
pub use providers::{
    CancellationToken, ProjectProvider, ProviderContext, ProviderSet, RojoProvider,
    StudioMcpProvider, StudioProvider, ToolchainProvider,
};

pub const TEST_PROVIDER_SCENARIO_ENV: &str = "RBX_CONTROL_HOST_TEST_SCENARIO";
pub const DELAYED_CANCELLABLE_SCENARIO: &str = "delayed-cancellable";
pub const NONCOOPERATIVE_PROVIDER_SCENARIO: &str = "noncooperative-provider";
pub const NONCOOPERATIVE_REQUEST_SCENARIO: &str = "noncooperative-request";

#[must_use]
pub fn run_stdio() -> ExitCode {
    let session_seed =
        protocol::fnv1a64(format!("{}:{}", protocol::now_ms(), std::process::id()).as_bytes());
    let provider_result = match std::env::var(TEST_PROVIDER_SCENARIO_ENV) {
        Ok(value) if value == DELAYED_CANCELLABLE_SCENARIO => {
            Ok(ProviderSet::delayed_cancellable_smoke(session_seed))
        }
        Ok(value) if value == NONCOOPERATIVE_PROVIDER_SCENARIO => {
            Ok(ProviderSet::noncooperative_provider_smoke(session_seed))
        }
        Ok(value) if value == NONCOOPERATIVE_REQUEST_SCENARIO => {
            Ok(ProviderSet::noncooperative_request_smoke(session_seed))
        }
        Ok(_) => Err("The requested host test provider scenario is unsupported.".to_owned()),
        Err(std::env::VarError::NotPresent) => ProviderSet::real(session_seed),
        Err(std::env::VarError::NotUnicode(_)) => {
            Err("The host test provider scenario is not valid Unicode.".to_owned())
        }
    };
    let providers = match provider_result {
        Ok(providers) => providers,
        Err(error) => {
            eprintln!(
                "{}",
                protocol::bounded_public_text(
                    &format!("RBX Control host configuration failed: {error}"),
                    512,
                )
            );
            return ExitCode::from(2);
        }
    };
    server::run_stdio_with_providers(providers, session_seed)
}
