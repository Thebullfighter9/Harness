use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Availability {
    Ready,
    Degraded,
    Unavailable,
    Unknown,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EvidenceLevel {
    Verified,
    Observed,
    Inferred,
    Unknown,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum OwnershipClass {
    AppOwned,
    PhaseOwned,
    PreviousTaskOwned,
    UserOwned,
    Unknown,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObservationMeta {
    pub availability: Availability,
    pub evidence: EvidenceLevel,
    pub checked_at_ms: u64,
    pub reason_category: Option<String>,
    pub reason: Option<String>,
}

impl ObservationMeta {
    pub fn unknown(checked_at_ms: u64, reason: impl Into<String>) -> Self {
        Self {
            availability: Availability::Unknown,
            evidence: EvidenceLevel::Unknown,
            checked_at_ms,
            reason_category: Some("observation_incomplete".to_owned()),
            reason: Some(reason.into()),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "these independent booleans are canonical Host Protocol v1 evidence fields"
)]
pub struct ProjectSummary {
    #[serde(flatten)]
    pub meta: ObservationMeta,
    pub token: String,
    pub display_name: String,
    pub project_type: String,
    pub configuration_present: bool,
    pub source_tree_available: bool,
    pub fingerprint_state: String,
    pub build_artifact_available: bool,
    pub validation_state: String,
    pub development_only: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolchainItem {
    #[serde(flatten)]
    pub meta: ObservationMeta,
    pub id: String,
    pub display_name: String,
    pub expected_version: String,
    pub observed_version: Option<String>,
    pub hash_state: String,
    pub signature_state: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolchainSummary {
    #[serde(flatten)]
    pub meta: ObservationMeta,
    pub items: Vec<ToolchainItem>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioSession {
    #[serde(flatten)]
    pub meta: ObservationMeta,
    pub token: String,
    pub version: Option<String>,
    pub signature_state: String,
    pub ownership: OwnershipClass,
    pub mode: String,
    pub place_display_name: Option<String>,
    pub project_match: String,
    pub control_eligible: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioSummary {
    #[serde(flatten)]
    pub meta: ObservationMeta,
    pub sessions: Vec<StudioSession>,
    pub selected: Option<StudioSession>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RojoSummary {
    #[serde(flatten)]
    pub meta: ObservationMeta,
    pub expected_version: String,
    pub observed_version: Option<String>,
    pub process_present: bool,
    pub project_match: String,
    pub listener_state: String,
    pub plugin_connection: String,
    pub endpoint_class: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioMcpSummary {
    #[serde(flatten)]
    pub meta: ObservationMeta,
    pub executable_verification: String,
    pub process_present: bool,
    pub client_connected: String,
    pub selected_studio_match: String,
    pub tool_inventory_count: Option<u16>,
    pub read_only_probe_availability: String,
    pub last_probe: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostHealth {
    #[serde(flatten)]
    pub meta: ObservationMeta,
    pub status: String,
    pub protocol_version: String,
    pub protocol_fingerprint: String,
    pub build_version: String,
    pub uptime_ms: u64,
    pub last_successful_refresh_at_ms: Option<u64>,
    pub last_failure_category: Option<String>,
    pub refresh_active: bool,
    pub shutdown_pending: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicWarning {
    pub code: String,
    pub message: String,
    pub evidence: EvidenceLevel,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivitySummary {
    pub retained_count: usize,
    pub capacity: usize,
    pub last_event_at_ms: Option<u64>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveRefresh {
    pub operation_token: String,
    pub state: RefreshState,
    pub started_at_ms: u64,
    pub deadline_at_ms: u64,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub enum RefreshState {
    Queued,
    Acquiring,
    Running,
    Cancelling,
    Completed,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub enum RefreshOutcome {
    Succeeded,
    Failed,
    Cancelled,
    TimedOut,
    Rejected,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalRefresh {
    pub operation_token: String,
    pub state: RefreshState,
    pub outcome: RefreshOutcome,
    pub started_at_ms: u64,
    pub deadline_at_ms: u64,
    pub completed_at_ms: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotTimestamps {
    pub captured_at_ms: u64,
    pub data_age_ms: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostSnapshot {
    pub snapshot_token: String,
    pub overall: Availability,
    pub host: HostHealth,
    pub projects: Vec<ProjectSummary>,
    pub selected_project: Option<ProjectSummary>,
    pub toolchain: ToolchainSummary,
    pub studio: StudioSummary,
    pub rojo: RojoSummary,
    pub studio_mcp: StudioMcpSummary,
    pub warnings: Vec<PublicWarning>,
    pub activity: ActivitySummary,
    pub active_refresh: Option<ActiveRefresh>,
    pub last_refresh: Option<TerminalRefresh>,
    pub timestamps: SnapshotTimestamps,
    pub provider_timed_out: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ActivityCategory {
    Host,
    Project,
    Toolchain,
    Studio,
    Rojo,
    StudioMcp,
    Refresh,
    Security,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ActivitySeverity {
    Info,
    Warning,
    Error,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityEvent {
    pub token: String,
    pub timestamp_ms: u64,
    pub category: ActivityCategory,
    pub severity: ActivitySeverity,
    pub message: String,
    pub project_token: Option<String>,
    pub studio_token: Option<String>,
}
