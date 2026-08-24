use std::{
    collections::HashSet,
    env,
    ffi::OsString,
    fs::{self, File, OpenOptions},
    io::{Cursor, Read, Write},
    net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

use serde::Deserialize;

#[cfg(windows)]
use std::os::windows::fs::OpenOptionsExt;

use crate::bounded_process::{ProcessLimits, ProcessOutcome, run_bounded_process};

use super::{
    model::{
        Availability, EvidenceLevel, ObservationMeta, OwnershipClass, ProjectSummary, RojoSummary,
        StudioMcpSummary, StudioSession, StudioSummary, ToolchainItem, ToolchainSummary,
    },
    path_safety::{
        PathSafetyError, bounded_file_count, canonical_existing_beneath, canonical_root,
        metadata_is_reparse_point, validate_absolute_local, validate_relative,
    },
    protocol::{MAX_PROJECTS, MAX_STUDIOS, PROVIDER_TIMEOUT_MS, now_ms, opaque_token},
    sha256::digest_reader,
};

const PROJECT_REGISTRY: &str = include_str!("../../../../config/rbx-control-projects.json");
const TOOLCHAIN_LOCK: &str = include_str!("../../../../config/roblox-toolchain.lock.json");
const REPOSITORY_PARENT_PATH_BASE: &str = "repositoryParent";
const WORKSPACE_ROOT_ENV: &str = "RBX_CONTROL_WORKSPACE_ROOT";
const PROJECT_ROOT_ENV: &str = "RBX_CONTROL_PROJECT_ROOT";
const TOOLS_ROOT_ENV: &str = "RBX_CONTROL_TOOLS_ROOT";
const REPOSITORY_ROOT_SEARCH_DEPTH: usize = 8;
const PRIMARY_TOOL_IDS: [&str; 6] = ["rokit", "rojo", "wally", "selene", "stylua", "luau"];
const FINGERPRINT_FIXED_INPUTS: [&str; 7] = [
    ".luaurc",
    "config/luau-analyze.json",
    "config/wally-package-tree.json",
    "default.project.json",
    "selene.toml",
    "stylua.toml",
    "wally.toml",
];
const FINGERPRINT_MAX_FILE_BYTES: usize = 1_048_576;
const FINGERPRINT_MAX_TOTAL_BYTES: usize = 8 * 1_048_576;
const FINGERPRINT_MAX_ENTRIES: usize = 1_024;
const PACKAGE_TREE_MAX_DIRECTORIES: usize = 512;
const PACKAGE_TREE_MAX_FILES: usize = 1_024;
const PACKAGE_TREE_MAX_TOTAL_BYTES: u64 = 8 * 1_048_576;
const PACKAGE_TREE_MAX_DEPTH: usize = 16;
const TOOL_EXECUTABLE_MAX_BYTES: u64 = 64 * 1_048_576;
const VERIFIED_PROBE_ROOT_COMPONENTS: [&str; 3] = ["RBX Control", "VerifiedToolProbes", "v1"];
#[cfg(windows)]
const FILE_SHARE_READ_ONLY: u32 = 0x0000_0001;
const REQUEST_TIMEOUT_TEST_DELAY_MS: u64 = 5_500;

#[derive(Clone, Default)]
pub struct CancellationToken(Arc<AtomicBool>);

impl CancellationToken {
    pub fn cancel(&self) {
        self.0.store(true, Ordering::Release);
    }

    #[must_use]
    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::Acquire)
    }

    #[must_use]
    pub(crate) fn signal(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.0)
    }
}

#[derive(Clone)]
pub struct ProviderContext {
    pub cancellation: CancellationToken,
    pub deadline: Instant,
}

impl ProviderContext {
    #[must_use]
    pub fn remaining(&self) -> Duration {
        self.deadline.saturating_duration_since(Instant::now())
    }

    #[must_use]
    pub fn cancelled_or_expired(&self) -> bool {
        self.cancellation.is_cancelled() || Instant::now() >= self.deadline
    }
}

pub trait ProjectProvider: Send + Sync {
    fn observe(&self, context: &ProviderContext) -> Vec<ProjectSummary>;
    fn unknown_observation(&self, reason: &str) -> Vec<ProjectSummary>;
}

pub trait ToolchainProvider: Send + Sync {
    fn observe(&self, context: &ProviderContext) -> ToolchainSummary;

    fn observe_with_failure(&self, context: &ProviderContext) -> (ToolchainSummary, bool) {
        (self.observe(context), false)
    }
}

pub trait StudioProvider: Send + Sync {
    fn observe(&self, context: &ProviderContext) -> StudioSummary;
}

pub trait RojoProvider: Send + Sync {
    fn observe(&self, context: &ProviderContext) -> RojoSummary;
}

pub trait StudioMcpProvider: Send + Sync {
    fn observe(&self, context: &ProviderContext) -> StudioMcpSummary;
}

#[derive(Clone)]
pub struct ProviderSet {
    project: Arc<dyn ProjectProvider>,
    toolchain: Arc<dyn ToolchainProvider>,
    studio: Arc<dyn StudioProvider>,
    rojo: Arc<dyn RojoProvider>,
    studio_mcp: Arc<dyn StudioMcpProvider>,
    slots: Arc<ProviderSlots>,
    request_delay: Option<Duration>,
}

pub struct ObservationBundle {
    pub projects: Vec<ProjectSummary>,
    pub toolchain: ToolchainSummary,
    pub studio: StudioSummary,
    pub rojo: RojoSummary,
    pub studio_mcp: StudioMcpSummary,
    pub timed_out: bool,
    pub failed: bool,
}

#[derive(Default)]
struct ProviderSlots {
    project: Arc<AtomicBool>,
    toolchain: Arc<AtomicBool>,
    studio: Arc<AtomicBool>,
    rojo: Arc<AtomicBool>,
    studio_mcp: Arc<AtomicBool>,
}

enum ProviderResult {
    Projects(Vec<ProjectSummary>),
    Toolchain(ToolchainSummary),
    Studio(StudioSummary),
    Rojo(RojoSummary),
    StudioMcp(StudioMcpSummary),
}

struct ProviderMessage {
    name: &'static str,
    result: ProviderResult,
    failed: bool,
}

struct ProviderSlotGuard(Arc<AtomicBool>);

impl Drop for ProviderSlotGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

fn claim_provider_slot(slot: &Arc<AtomicBool>) -> Option<ProviderSlotGuard> {
    slot.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .ok()
        .map(|_| ProviderSlotGuard(Arc::clone(slot)))
}

impl ProviderSet {
    #[must_use]
    pub fn from_providers(
        project: Arc<dyn ProjectProvider>,
        toolchain: Arc<dyn ToolchainProvider>,
        studio: Arc<dyn StudioProvider>,
        rojo: Arc<dyn RojoProvider>,
        studio_mcp: Arc<dyn StudioMcpProvider>,
    ) -> Self {
        Self {
            project,
            toolchain,
            studio,
            rojo,
            studio_mcp,
            slots: Arc::new(ProviderSlots::default()),
            request_delay: None,
        }
    }

    /// Builds providers from the reviewed local registry and portable tool lock.
    ///
    /// # Errors
    ///
    /// Returns an error when an embedded configuration violates Host Protocol v1 bounds.
    pub fn real(session_seed: u64) -> Result<Self, String> {
        Ok(Self::from_providers(
            Arc::new(RegisteredProjectProvider::new(session_seed)?),
            Arc::new(LockedToolchainProvider::new()?),
            Arc::new(LocalStudioProvider { session_seed }),
            Arc::new(LocalRojoProvider),
            Arc::new(LocalStudioMcpProvider),
        ))
    }

    #[must_use]
    pub fn delayed_cancellable_smoke(session_seed: u64) -> Self {
        Self::from_providers(
            Arc::new(DelayedSmokeProjectProvider { session_seed }),
            Arc::new(DelayedSmokeToolchainProvider),
            Arc::new(DelayedSmokeStudioProvider),
            Arc::new(DelayedSmokeRojoProvider),
            Arc::new(DelayedSmokeStudioMcpProvider),
        )
    }

    #[must_use]
    pub fn noncooperative_provider_smoke(session_seed: u64) -> Self {
        Self::from_providers(
            Arc::new(NoncooperativeProjectProvider { session_seed }),
            Arc::new(ImmediateSmokeToolchainProvider),
            Arc::new(DelayedSmokeStudioProvider),
            Arc::new(DelayedSmokeRojoProvider),
            Arc::new(DelayedSmokeStudioMcpProvider),
        )
    }

    #[must_use]
    pub fn noncooperative_request_smoke(session_seed: u64) -> Self {
        let mut providers = Self::from_providers(
            Arc::new(DelayedSmokeProjectProvider { session_seed }),
            Arc::new(DelayedSmokeToolchainProvider),
            Arc::new(DelayedSmokeStudioProvider),
            Arc::new(DelayedSmokeRojoProvider),
            Arc::new(DelayedSmokeStudioMcpProvider),
        );
        providers.request_delay = Some(Duration::from_millis(REQUEST_TIMEOUT_TEST_DELAY_MS));
        providers
    }

    #[must_use]
    pub(crate) fn request_delay(&self) -> Option<Duration> {
        self.request_delay
    }

    #[must_use]
    pub fn initial(&self) -> ObservationBundle {
        let cancellation = CancellationToken::default();
        let deadline = Instant::now() + Duration::from_millis(PROVIDER_TIMEOUT_MS);
        let context = ProviderContext {
            cancellation: cancellation.clone(),
            deadline,
        };
        let (sender, receiver) = mpsc::sync_channel(1);
        let launched = claim_provider_slot(&self.slots.project).is_some_and(|guard| {
            let project = Arc::clone(&self.project);
            thread::spawn(move || {
                let _guard = guard;
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    project.observe(&context)
                }));
                let message = match result {
                    Ok(value) => ProviderMessage {
                        name: "project",
                        result: ProviderResult::Projects(value),
                        failed: false,
                    },
                    Err(_) => ProviderMessage {
                        name: "project",
                        result: ProviderResult::Projects(
                            project.unknown_observation("The project provider failed."),
                        ),
                        failed: true,
                    },
                };
                let _ = sender.send(message);
            });
            true
        });
        let message = launched
            .then(|| receiver.recv_timeout(deadline.saturating_duration_since(Instant::now())))
            .and_then(Result::ok);
        let timed_out = message.is_none();
        if timed_out {
            cancellation.cancel();
        }
        let (projects, failed) = match message {
            Some(ProviderMessage {
                result: ProviderResult::Projects(projects),
                failed,
                ..
            }) => (projects, failed),
            _ => (
                self.project
                    .unknown_observation("The project provider exceeded its enforced deadline."),
                false,
            ),
        };
        let checked = now_ms();
        ObservationBundle {
            projects,
            toolchain: unknown_toolchain(
                checked,
                "Run a bounded refresh to verify the portable toolchain.",
            ),
            studio: unknown_studio(checked, "Run a bounded refresh to observe Studio sessions."),
            rojo: unknown_rojo(checked, "Run a bounded refresh to observe Rojo."),
            studio_mcp: unknown_studio_mcp(
                checked,
                "Run a bounded refresh to observe built-in Studio MCP.",
            ),
            timed_out,
            failed,
        }
    }

    #[expect(
        clippy::needless_pass_by_value,
        clippy::too_many_lines,
        reason = "each refresh owns one context and the five isolated provider joins stay symmetric"
    )]
    pub fn observe_all(
        &self,
        context: ProviderContext,
        mut progress: impl FnMut(&'static str, Availability),
    ) -> ObservationBundle {
        let collection_deadline = context
            .deadline
            .min(Instant::now() + Duration::from_millis(PROVIDER_TIMEOUT_MS));
        let bounded_context = || ProviderContext {
            cancellation: context.cancellation.clone(),
            deadline: collection_deadline,
        };
        let (sender, receiver) = mpsc::sync_channel::<ProviderMessage>(5);
        let mut pending = 0_usize;
        let mut busy = HashSet::new();

        if let Some(guard) = claim_provider_slot(&self.slots.project) {
            pending += 1;
            let provider = Arc::clone(&self.project);
            let sender = sender.clone();
            let provider_context = bounded_context();
            thread::spawn(move || {
                let _guard = guard;
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    provider.observe(&provider_context)
                }));
                let (result, failed) = match result {
                    Ok(value) => (ProviderResult::Projects(value), false),
                    Err(_) => (
                        ProviderResult::Projects(
                            provider.unknown_observation("The project provider failed."),
                        ),
                        true,
                    ),
                };
                let _ = sender.send(ProviderMessage {
                    name: "project",
                    result,
                    failed,
                });
            });
        } else {
            busy.insert("project");
        }
        if let Some(guard) = claim_provider_slot(&self.slots.toolchain) {
            pending += 1;
            let provider = Arc::clone(&self.toolchain);
            let sender = sender.clone();
            let provider_context = bounded_context();
            thread::spawn(move || {
                let _guard = guard;
                let checked = now_ms();
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    provider.observe_with_failure(&provider_context)
                }));
                let (result, failed) = match result {
                    Ok((value, failed)) => (ProviderResult::Toolchain(value), failed),
                    Err(_) => (
                        ProviderResult::Toolchain(unknown_toolchain(
                            checked,
                            "The toolchain provider failed.",
                        )),
                        true,
                    ),
                };
                let _ = sender.send(ProviderMessage {
                    name: "toolchain",
                    result,
                    failed,
                });
            });
        } else {
            busy.insert("toolchain");
        }
        if let Some(guard) = claim_provider_slot(&self.slots.studio) {
            pending += 1;
            let provider = Arc::clone(&self.studio);
            let sender = sender.clone();
            let provider_context = bounded_context();
            thread::spawn(move || {
                let _guard = guard;
                let checked = now_ms();
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    provider.observe(&provider_context)
                }));
                let (result, failed) = match result {
                    Ok(value) => (ProviderResult::Studio(value), false),
                    Err(_) => (
                        ProviderResult::Studio(unknown_studio(
                            checked,
                            "The Studio provider failed.",
                        )),
                        true,
                    ),
                };
                let _ = sender.send(ProviderMessage {
                    name: "studio",
                    result,
                    failed,
                });
            });
        } else {
            busy.insert("studio");
        }
        if let Some(guard) = claim_provider_slot(&self.slots.rojo) {
            pending += 1;
            let provider = Arc::clone(&self.rojo);
            let sender = sender.clone();
            let provider_context = bounded_context();
            thread::spawn(move || {
                let _guard = guard;
                let checked = now_ms();
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    provider.observe(&provider_context)
                }));
                let (result, failed) = match result {
                    Ok(value) => (ProviderResult::Rojo(value), false),
                    Err(_) => (
                        ProviderResult::Rojo(unknown_rojo(checked, "The Rojo provider failed.")),
                        true,
                    ),
                };
                let _ = sender.send(ProviderMessage {
                    name: "rojo",
                    result,
                    failed,
                });
            });
        } else {
            busy.insert("rojo");
        }
        if let Some(guard) = claim_provider_slot(&self.slots.studio_mcp) {
            pending += 1;
            let provider = Arc::clone(&self.studio_mcp);
            let sender = sender.clone();
            let provider_context = bounded_context();
            thread::spawn(move || {
                let _guard = guard;
                let checked = now_ms();
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    provider.observe(&provider_context)
                }));
                let (result, failed) = match result {
                    Ok(value) => (ProviderResult::StudioMcp(value), false),
                    Err(_) => (
                        ProviderResult::StudioMcp(unknown_studio_mcp(
                            checked,
                            "The Studio MCP provider failed.",
                        )),
                        true,
                    ),
                };
                let _ = sender.send(ProviderMessage {
                    name: "studioMcp",
                    result,
                    failed,
                });
            });
        } else {
            busy.insert("studioMcp");
        }
        drop(sender);

        let checked = now_ms();
        let mut projects = None;
        let mut toolchain = None;
        let mut studio = None;
        let mut rojo = None;
        let mut studio_mcp = None;
        let mut provider_failed = false;
        let mut completed = HashSet::new();
        while pending > 0 && !context.cancellation.is_cancelled() {
            let remaining = collection_deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            let Ok(message) = receiver.recv_timeout(remaining) else {
                break;
            };
            if !context.cancellation.is_cancelled() && Instant::now() >= collection_deadline {
                break;
            }
            pending = pending.saturating_sub(1);
            let ProviderMessage {
                name,
                result,
                failed,
            } = message;
            provider_failed |= failed;
            completed.insert(name);
            let availability = match &result {
                ProviderResult::Projects(items) => aggregate_project_availability(items),
                ProviderResult::Toolchain(value) => value.meta.availability,
                ProviderResult::Studio(value) => value.meta.availability,
                ProviderResult::Rojo(value) => value.meta.availability,
                ProviderResult::StudioMcp(value) => value.meta.availability,
            };
            progress(name, availability);
            match result {
                ProviderResult::Projects(value) => projects = Some(value),
                ProviderResult::Toolchain(value) => toolchain = Some(value),
                ProviderResult::Studio(value) => studio = Some(value),
                ProviderResult::Rojo(value) => rojo = Some(value),
                ProviderResult::StudioMcp(value) => studio_mcp = Some(value),
            }
        }
        let cancelled = context.cancellation.is_cancelled();
        let timed_out = !cancelled && (!busy.is_empty() || pending > 0);
        for name in ["project", "toolchain", "studio", "rojo", "studioMcp"] {
            if !completed.contains(name) {
                progress(name, Availability::Unknown);
            }
        }
        let missing_reason = if cancelled {
            "The provider observation was cancelled."
        } else if timed_out {
            "The provider observation exceeded its enforced deadline."
        } else {
            "The provider did not return a result."
        };
        ObservationBundle {
            projects: projects.unwrap_or_else(|| self.project.unknown_observation(missing_reason)),
            toolchain: toolchain.unwrap_or_else(|| unknown_toolchain(checked, missing_reason)),
            studio: studio.unwrap_or_else(|| unknown_studio(checked, missing_reason)),
            rojo: rojo.unwrap_or_else(|| unknown_rojo(checked, missing_reason)),
            studio_mcp: studio_mcp.unwrap_or_else(|| unknown_studio_mcp(checked, missing_reason)),
            timed_out,
            failed: provider_failed,
        }
    }
}

struct DelayedSmokeProjectProvider {
    session_seed: u64,
}

struct NoncooperativeProjectProvider {
    session_seed: u64,
}

fn unknown_smoke_project(
    session_seed: u64,
    stable_id: &str,
    display_name: &str,
    reason: &str,
) -> Vec<ProjectSummary> {
    vec![ProjectSummary {
        meta: ObservationMeta::unknown(now_ms(), reason),
        token: opaque_token("prj", session_seed, stable_id),
        display_name: display_name.to_owned(),
        project_type: "rojo".to_owned(),
        configuration_present: false,
        source_tree_available: false,
        fingerprint_state: "unknown".to_owned(),
        build_artifact_available: false,
        validation_state: "unknown".to_owned(),
        development_only: true,
    }]
}

impl ProjectProvider for NoncooperativeProjectProvider {
    fn observe(&self, _: &ProviderContext) -> Vec<ProjectSummary> {
        thread::sleep(Duration::from_secs(60));
        vec![ProjectSummary {
            meta: ObservationMeta {
                availability: Availability::Ready,
                evidence: EvidenceLevel::Verified,
                checked_at_ms: now_ms(),
                reason_category: None,
                reason: None,
            },
            token: opaque_token("prj", self.session_seed, "noncooperative-smoke"),
            display_name: "Noncooperative Provider Smoke".to_owned(),
            project_type: "rojo".to_owned(),
            configuration_present: true,
            source_tree_available: true,
            fingerprint_state: "match".to_owned(),
            build_artifact_available: true,
            validation_state: "validated".to_owned(),
            development_only: true,
        }]
    }

    fn unknown_observation(&self, reason: &str) -> Vec<ProjectSummary> {
        unknown_smoke_project(
            self.session_seed,
            "noncooperative-smoke",
            "Noncooperative Provider Smoke",
            reason,
        )
    }
}

impl ProjectProvider for DelayedSmokeProjectProvider {
    fn observe(&self, context: &ProviderContext) -> Vec<ProjectSummary> {
        let checked = now_ms();
        if context.cancelled_or_expired() {
            return vec![ProjectSummary {
                meta: ObservationMeta::unknown(checked, "Smoke project observation was cancelled."),
                token: opaque_token("prj", self.session_seed, "delayed-smoke"),
                display_name: "Deterministic Delayed Smoke".to_owned(),
                project_type: "rojo".to_owned(),
                configuration_present: false,
                source_tree_available: false,
                fingerprint_state: "unknown".to_owned(),
                build_artifact_available: false,
                validation_state: "unknown".to_owned(),
                development_only: true,
            }];
        }
        vec![ProjectSummary {
            meta: ObservationMeta {
                availability: Availability::Ready,
                evidence: EvidenceLevel::Verified,
                checked_at_ms: checked,
                reason_category: None,
                reason: None,
            },
            token: opaque_token("prj", self.session_seed, "delayed-smoke"),
            display_name: "Deterministic Delayed Smoke".to_owned(),
            project_type: "rojo".to_owned(),
            configuration_present: true,
            source_tree_available: true,
            fingerprint_state: "match".to_owned(),
            build_artifact_available: true,
            validation_state: "validated".to_owned(),
            development_only: true,
        }]
    }

    fn unknown_observation(&self, reason: &str) -> Vec<ProjectSummary> {
        unknown_smoke_project(
            self.session_seed,
            "delayed-smoke",
            "Deterministic Delayed Smoke",
            reason,
        )
    }
}

struct DelayedSmokeToolchainProvider;

struct ImmediateSmokeToolchainProvider;

impl ToolchainProvider for ImmediateSmokeToolchainProvider {
    fn observe(&self, _: &ProviderContext) -> ToolchainSummary {
        unknown_toolchain(now_ms(), "Synthetic smoke toolchain is unavailable.")
    }
}

impl ToolchainProvider for DelayedSmokeToolchainProvider {
    fn observe(&self, context: &ProviderContext) -> ToolchainSummary {
        while !context.cancelled_or_expired() {
            thread::sleep(Duration::from_millis(2));
        }
        unknown_toolchain(
            now_ms(),
            if context.cancellation.is_cancelled() {
                "Deterministic smoke delay was cancelled."
            } else {
                "Deterministic smoke delay reached its deadline."
            },
        )
    }
}

struct DelayedSmokeStudioProvider;

impl StudioProvider for DelayedSmokeStudioProvider {
    fn observe(&self, context: &ProviderContext) -> StudioSummary {
        unknown_studio(
            now_ms(),
            if context.cancellation.is_cancelled() {
                "Deterministic smoke Studio observation was cancelled."
            } else {
                "Deterministic smoke has no Studio session."
            },
        )
    }
}

struct DelayedSmokeRojoProvider;

impl RojoProvider for DelayedSmokeRojoProvider {
    fn observe(&self, context: &ProviderContext) -> RojoSummary {
        unknown_rojo(
            now_ms(),
            if context.cancellation.is_cancelled() {
                "Deterministic smoke Rojo observation was cancelled."
            } else {
                "Deterministic smoke has no Rojo process."
            },
        )
    }
}

struct DelayedSmokeStudioMcpProvider;

impl StudioMcpProvider for DelayedSmokeStudioMcpProvider {
    fn observe(&self, context: &ProviderContext) -> StudioMcpSummary {
        unknown_studio_mcp(
            now_ms(),
            if context.cancellation.is_cancelled() {
                "Deterministic smoke Studio MCP observation was cancelled."
            } else {
                "Deterministic smoke has no Studio MCP process."
            },
        )
    }
}

fn non_empty_environment_path(name: &str) -> Option<PathBuf> {
    env::var_os(name)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

fn resolve_beneath_workspace(
    workspace_root: &Path,
    configured_relative: &Path,
) -> Result<PathBuf, PathSafetyError> {
    validate_absolute_local(workspace_root)?;
    validate_relative(configured_relative)?;
    let resolved = workspace_root.join(configured_relative);
    validate_absolute_local(&resolved)?;
    Ok(resolved)
}

fn discover_repository_root() -> Result<PathBuf, PathSafetyError> {
    let mut candidate = env::current_dir().map_err(|_| PathSafetyError::Missing)?;
    for _ in 0..=REPOSITORY_ROOT_SEARCH_DEPTH {
        if candidate.join("config/rbx-control-projects.json").is_file()
            && candidate
                .join("config/roblox-toolchain.lock.json")
                .is_file()
        {
            validate_absolute_local(&candidate)?;
            return Ok(candidate);
        }
        if !candidate.pop() {
            break;
        }
    }
    Err(PathSafetyError::Missing)
}

fn resolve_workspace_path(
    configured_relative: &str,
    specific_override: &str,
) -> Result<PathBuf, PathSafetyError> {
    let configured_relative = Path::new(configured_relative);
    validate_relative(configured_relative)?;
    if let Some(root_override) = non_empty_environment_path(specific_override) {
        validate_absolute_local(&root_override)?;
        return Ok(root_override);
    }
    let workspace_root =
        if let Some(workspace_override) = non_empty_environment_path(WORKSPACE_ROOT_ENV) {
            validate_absolute_local(&workspace_override)?;
            workspace_override
        } else {
            let repository_root = discover_repository_root()?;
            repository_root
                .parent()
                .ok_or(PathSafetyError::NotAbsoluteLocal)?
                .to_path_buf()
        };
    resolve_beneath_workspace(&workspace_root, configured_relative)
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ProjectRegistry {
    schema_version: u32,
    path_base: String,
    projects: Vec<ProjectRecord>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ProjectRecord {
    stable_id: String,
    display_name: String,
    project_type: String,
    root: String,
    project_file: String,
    source_directory: String,
    fingerprint_file: String,
    expected_fingerprint: String,
    expected_source_file_count: usize,
    build_artifact: String,
    rojo_port: u16,
    allowed_providers: Vec<String>,
    development_only: bool,
    creation_source: String,
    last_validated_at: String,
}

struct RegisteredProjectProvider {
    session_seed: u64,
    records: Vec<ProjectRecord>,
}

impl RegisteredProjectProvider {
    fn new(session_seed: u64) -> Result<Self, String> {
        let mut registry: ProjectRegistry = serde_json::from_str(PROJECT_REGISTRY)
            .map_err(|_| "The embedded project registry is invalid.".to_owned())?;
        if registry.schema_version != 1
            || registry.path_base != REPOSITORY_PARENT_PATH_BASE
            || registry.projects.is_empty()
            || registry.projects.len() > MAX_PROJECTS
        {
            return Err("The embedded project registry has unsupported bounds.".to_owned());
        }
        let mut ids = HashSet::new();
        for record in &mut registry.projects {
            if record.stable_id.len() > 64
                || record.display_name.is_empty()
                || record.display_name.len() > 128
                || record.project_type != "rojo"
                || record.expected_fingerprint.len() != 64
                || !record
                    .expected_fingerprint
                    .bytes()
                    .all(|byte| byte.is_ascii_hexdigit())
                || record.expected_source_file_count > 256
                || record.rojo_port != 34_872
                || record.creation_source != "phase4_isolated_fixture"
                || record.last_validated_at.len() > 64
                || !record.allowed_providers.iter().all(|provider| {
                    ["project", "toolchain", "studio", "rojo", "studioMcp"]
                        .contains(&provider.as_str())
                })
                || !ids.insert(record.stable_id.clone())
            {
                return Err("The embedded project registry violates the v1 contract.".to_owned());
            }
            let resolved_root = resolve_workspace_path(&record.root, PROJECT_ROOT_ENV)
                .map_err(|_| "A registered project root is not a safe local path.".to_owned())?;
            record.root = resolved_root
                .into_os_string()
                .into_string()
                .map_err(|_| "A registered project root is not valid Unicode.".to_owned())?;
            for relative in [
                &record.project_file,
                &record.source_directory,
                &record.fingerprint_file,
                &record.build_artifact,
            ] {
                validate_relative(Path::new(relative))
                    .map_err(|_| "A registered project path is unsafe.".to_owned())?;
            }
        }
        Ok(Self {
            session_seed,
            records: registry.projects,
        })
    }
}

impl ProjectProvider for RegisteredProjectProvider {
    fn observe(&self, context: &ProviderContext) -> Vec<ProjectSummary> {
        self.records
            .iter()
            .take(MAX_PROJECTS)
            .map(|record| observe_project(record, self.session_seed, context))
            .collect()
    }

    fn unknown_observation(&self, reason: &str) -> Vec<ProjectSummary> {
        let checked = now_ms();
        self.records
            .iter()
            .take(MAX_PROJECTS)
            .map(|record| {
                project_without_observation(
                    record,
                    self.session_seed,
                    checked,
                    Availability::Unknown,
                    EvidenceLevel::Unknown,
                    reason,
                )
            })
            .collect()
    }
}

fn project_without_observation(
    record: &ProjectRecord,
    session_seed: u64,
    checked: u64,
    availability: Availability,
    evidence: EvidenceLevel,
    reason: &str,
) -> ProjectSummary {
    ProjectSummary {
        meta: ObservationMeta {
            availability,
            evidence,
            checked_at_ms: checked,
            reason_category: Some(
                if availability == Availability::Unavailable {
                    "resource_unavailable"
                } else {
                    "observation_incomplete"
                }
                .to_owned(),
            ),
            reason: Some(reason.to_owned()),
        },
        token: opaque_token("prj", session_seed, &record.stable_id),
        display_name: record.display_name.clone(),
        project_type: record.project_type.clone(),
        configuration_present: false,
        source_tree_available: false,
        fingerprint_state: "unknown".to_owned(),
        build_artifact_available: false,
        validation_state: "unknown".to_owned(),
        development_only: record.development_only,
    }
}

fn observe_project(
    record: &ProjectRecord,
    session_seed: u64,
    context: &ProviderContext,
) -> ProjectSummary {
    let checked = now_ms();
    let token = opaque_token("prj", session_seed, &record.stable_id);
    if context.cancelled_or_expired() {
        return project_without_observation(
            record,
            session_seed,
            checked,
            Availability::Unknown,
            EvidenceLevel::Unknown,
            "Project inspection was cancelled or timed out.",
        );
    }
    let Ok(root) = canonical_root(Path::new(&record.root)) else {
        return project_without_observation(
            record,
            session_seed,
            checked,
            Availability::Unavailable,
            EvidenceLevel::Verified,
            "The registered project root is unavailable or unsafe.",
        );
    };
    let project_file = canonical_existing_beneath(&root, Path::new(&record.project_file));
    let source_directory = canonical_existing_beneath(&root, Path::new(&record.source_directory));
    let fingerprint_file = canonical_existing_beneath(&root, Path::new(&record.fingerprint_file));
    let build_artifact = canonical_existing_beneath(&root, Path::new(&record.build_artifact));
    let configuration_present = project_file.as_ref().is_ok_and(|path| path.is_file());
    let source_tree_available = source_directory.as_ref().is_ok_and(|path| path.is_dir());
    let generated_fingerprint_matches = fingerprint_file
        .as_ref()
        .ok()
        .and_then(|path| read_small_file(path, 4_096).ok())
        .is_some_and(|content| generated_fingerprint_matches(&content, record));
    let computed_fingerprint = compute_source_fingerprint(&root, context);
    let computed_fingerprint_matches = computed_fingerprint.as_ref().is_ok_and(|value| {
        value.digest == record.expected_fingerprint
            && value.source_file_count == record.expected_source_file_count
    });
    let package_tree_matches = verify_package_tree_evidence(&root, context).is_ok();
    let fingerprint_state =
        if generated_fingerprint_matches && computed_fingerprint_matches && package_tree_matches {
            "match"
        } else if fingerprint_file.is_err() {
            "missing"
        } else {
            "mismatch"
        };
    let ready = configuration_present && source_tree_available && fingerprint_state == "match";
    ProjectSummary {
        meta: ObservationMeta {
            availability: if ready {
                Availability::Ready
            } else {
                Availability::Degraded
            },
            evidence: EvidenceLevel::Verified,
            checked_at_ms: checked,
            reason_category: (!ready).then(|| "integrity_mismatch".to_owned()),
            reason: (!ready).then(|| {
                "Project files or the reviewed source fingerprint do not match the registry."
                    .to_owned()
            }),
        },
        token,
        display_name: record.display_name.clone(),
        project_type: record.project_type.clone(),
        configuration_present,
        source_tree_available,
        fingerprint_state: fingerprint_state.to_owned(),
        build_artifact_available: build_artifact.as_ref().is_ok_and(|path| path.is_file()),
        validation_state: if ready { "validated" } else { "stale" }.to_owned(),
        development_only: record.development_only,
    }
}

#[derive(Debug, Eq, PartialEq)]
struct SourceFingerprint {
    digest: String,
    source_file_count: usize,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum FingerprintError {
    CancelledOrExpired,
    UnsafeOrMissing,
    InvalidText,
    Limit,
    Mismatch,
}

fn expected_generated_fingerprint(record: &ProjectRecord) -> String {
    format!(
        "--!strict\n-- Generated by scripts/Update-SourceFingerprint.ps1. Do not edit by hand.\n\nreturn {{\n\talgorithm = \"SHA-256\",\n\tdigest = \"{}\",\n\tschemaVersion = 1,\n\tsourceFileCount = {},\n}}\n",
        record.expected_fingerprint, record.expected_source_file_count
    )
}

fn generated_fingerprint_matches(content: &str, record: &ProjectRecord) -> bool {
    content == expected_generated_fingerprint(record)
}

fn compute_source_fingerprint(
    root: &Path,
    context: &ProviderContext,
) -> Result<SourceFingerprint, FingerprintError> {
    if context.cancelled_or_expired() {
        return Err(FingerprintError::CancelledOrExpired);
    }
    let mut relative_files = FINGERPRINT_FIXED_INPUTS
        .iter()
        .map(|path| (*path).to_owned())
        .collect::<Vec<_>>();
    if root.join("wally.lock").is_file() {
        relative_files.push("wally.lock".to_owned());
    }
    let mut visited_directories = HashSet::new();
    let mut visited_entries = 0_usize;
    for source_directory in ["src", "tests"] {
        let source_root = canonical_existing_beneath(root, Path::new(source_directory))
            .map_err(|_| FingerprintError::UnsafeOrMissing)?;
        bounded_file_count(&source_root, 8, 256).map_err(|_| FingerprintError::Limit)?;
        collect_luau_inputs(
            root,
            Path::new(source_directory),
            0,
            context,
            &mut visited_directories,
            &mut visited_entries,
            &mut relative_files,
        )?;
    }
    relative_files.sort_by_cached_key(|path| path.to_ascii_lowercase());
    relative_files.dedup();
    if relative_files.len() > 256 {
        return Err(FingerprintError::Limit);
    }

    let mut manifest = String::new();
    let mut total_bytes = 0_usize;
    for relative in &relative_files {
        if context.cancelled_or_expired() {
            return Err(FingerprintError::CancelledOrExpired);
        }
        let relative_path = Path::new(relative);
        let file = canonical_existing_beneath(root, relative_path)
            .map_err(|_| FingerprintError::UnsafeOrMissing)?;
        let (hash, bytes) = normalized_text_hash(&file, context)?;
        total_bytes = total_bytes.saturating_add(bytes);
        if total_bytes > FINGERPRINT_MAX_TOTAL_BYTES {
            return Err(FingerprintError::Limit);
        }
        manifest.push_str(&relative.replace('\\', "/"));
        manifest.push('\n');
        manifest.push_str(&hash);
        manifest.push('\n');
    }
    let digest = digest_reader(Cursor::new(manifest.into_bytes()))
        .map_err(|_| FingerprintError::UnsafeOrMissing)?;
    Ok(SourceFingerprint {
        digest,
        source_file_count: relative_files.len(),
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PackageTreeEvidence {
    schema_version: u32,
    wally_version: String,
    lock_sha256: String,
    file_count: usize,
    directory_count: usize,
    total_bytes: u64,
    tree_sha256: String,
}

#[derive(Debug, Eq, PartialEq)]
struct PackageTreeFingerprint {
    file_count: usize,
    directory_count: usize,
    total_bytes: u64,
    tree_sha256: String,
}

fn verify_package_tree_evidence(
    root: &Path,
    context: &ProviderContext,
) -> Result<(), FingerprintError> {
    let evidence_path =
        canonical_existing_beneath(root, Path::new("config/wally-package-tree.json"))
            .map_err(|_| FingerprintError::UnsafeOrMissing)?;
    let evidence_content =
        read_small_file(&evidence_path, 16_384).map_err(|()| FingerprintError::Limit)?;
    let evidence: PackageTreeEvidence =
        serde_json::from_str(&evidence_content).map_err(|_| FingerprintError::InvalidText)?;
    if evidence.schema_version != 1
        || evidence.wally_version != "0.3.2"
        || !is_lowercase_sha256(&evidence.lock_sha256)
        || !is_lowercase_sha256(&evidence.tree_sha256)
        || evidence.file_count > PACKAGE_TREE_MAX_FILES
        || evidence.directory_count > PACKAGE_TREE_MAX_DIRECTORIES
        || evidence.total_bytes > PACKAGE_TREE_MAX_TOTAL_BYTES
    {
        return Err(FingerprintError::Limit);
    }

    let lock_path = canonical_existing_beneath(root, Path::new("wally.lock"))
        .map_err(|_| FingerprintError::UnsafeOrMissing)?;
    let (lock_sha256, _) = raw_file_hash(&lock_path, FINGERPRINT_MAX_FILE_BYTES, context)?;
    if lock_sha256 != evidence.lock_sha256 {
        return Err(FingerprintError::Mismatch);
    }

    let actual = compute_package_tree_fingerprint(root, context)?;
    if actual.file_count != evidence.file_count
        || actual.directory_count != evidence.directory_count
        || actual.total_bytes != evidence.total_bytes
        || actual.tree_sha256 != evidence.tree_sha256
    {
        return Err(FingerprintError::Mismatch);
    }
    Ok(())
}

fn is_lowercase_sha256(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn compute_package_tree_fingerprint(
    root: &Path,
    context: &ProviderContext,
) -> Result<PackageTreeFingerprint, FingerprintError> {
    if context.cancelled_or_expired() {
        return Err(FingerprintError::CancelledOrExpired);
    }
    let relative_root = Path::new("DevPackages");
    let unresolved_root = root.join(relative_root);
    let root_metadata =
        fs::symlink_metadata(&unresolved_root).map_err(|_| FingerprintError::UnsafeOrMissing)?;
    if !root_metadata.is_dir()
        || root_metadata.file_type().is_symlink()
        || metadata_is_reparse_point(&root_metadata)
    {
        return Err(FingerprintError::UnsafeOrMissing);
    }
    let package_root = canonical_existing_beneath(root, relative_root)
        .map_err(|_| FingerprintError::UnsafeOrMissing)?;
    let mut pending = vec![(package_root.clone(), 0_usize)];
    let mut visited_directories = HashSet::new();
    let mut directory_count = 0_usize;
    let mut file_records = Vec::new();
    let mut total_bytes = 0_u64;

    while let Some((directory, depth)) = pending.pop() {
        if context.cancelled_or_expired() {
            return Err(FingerprintError::CancelledOrExpired);
        }
        if depth > PACKAGE_TREE_MAX_DEPTH || !visited_directories.insert(directory.clone()) {
            return Err(FingerprintError::Limit);
        }
        for entry in fs::read_dir(&directory).map_err(|_| FingerprintError::UnsafeOrMissing)? {
            if context.cancelled_or_expired() {
                return Err(FingerprintError::CancelledOrExpired);
            }
            let entry = entry.map_err(|_| FingerprintError::UnsafeOrMissing)?;
            let entry_path = entry.path();
            let metadata =
                fs::symlink_metadata(&entry_path).map_err(|_| FingerprintError::UnsafeOrMissing)?;
            if metadata.file_type().is_symlink() || metadata_is_reparse_point(&metadata) {
                return Err(FingerprintError::UnsafeOrMissing);
            }
            let canonical =
                fs::canonicalize(&entry_path).map_err(|_| FingerprintError::UnsafeOrMissing)?;
            if !canonical.starts_with(&package_root) {
                return Err(FingerprintError::UnsafeOrMissing);
            }
            if metadata.is_dir() {
                directory_count = directory_count.saturating_add(1);
                if directory_count > PACKAGE_TREE_MAX_DIRECTORIES {
                    return Err(FingerprintError::Limit);
                }
                pending.push((canonical, depth.saturating_add(1)));
            } else if metadata.is_file() {
                if file_records.len() >= PACKAGE_TREE_MAX_FILES {
                    return Err(FingerprintError::Limit);
                }
                let relative = canonical
                    .strip_prefix(&package_root)
                    .map_err(|_| FingerprintError::UnsafeOrMissing)?
                    .to_str()
                    .ok_or(FingerprintError::InvalidText)?
                    .replace('\\', "/");
                let (sha256, length) =
                    raw_file_hash(&canonical, FINGERPRINT_MAX_FILE_BYTES, context)?;
                total_bytes = total_bytes.saturating_add(length);
                if total_bytes > PACKAGE_TREE_MAX_TOTAL_BYTES {
                    return Err(FingerprintError::Limit);
                }
                file_records.push((relative, length, sha256));
            } else {
                return Err(FingerprintError::UnsafeOrMissing);
            }
        }
    }

    file_records.sort_by(|left, right| left.0.encode_utf16().cmp(right.0.encode_utf16()));
    let mut manifest = String::new();
    for (relative, length, sha256) in &file_records {
        use std::fmt::Write as _;
        writeln!(manifest, "{relative}\t{length}\t{sha256}")
            .map_err(|_| FingerprintError::Limit)?;
    }
    let tree_sha256 = digest_reader(Cursor::new(manifest.into_bytes()))
        .map_err(|_| FingerprintError::UnsafeOrMissing)?;
    Ok(PackageTreeFingerprint {
        file_count: file_records.len(),
        directory_count,
        total_bytes,
        tree_sha256,
    })
}

fn raw_file_hash(
    path: &Path,
    maximum_bytes: usize,
    context: &ProviderContext,
) -> Result<(String, u64), FingerprintError> {
    if context.cancelled_or_expired() {
        return Err(FingerprintError::CancelledOrExpired);
    }
    let metadata = fs::symlink_metadata(path).map_err(|_| FingerprintError::UnsafeOrMissing)?;
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata_is_reparse_point(&metadata)
        || metadata.len() > maximum_bytes as u64
    {
        return Err(FingerprintError::Limit);
    }
    let capacity = usize::try_from(metadata.len()).map_err(|_| FingerprintError::Limit)?;
    let mut bytes = Vec::with_capacity(capacity);
    File::open(path)
        .map_err(|_| FingerprintError::UnsafeOrMissing)?
        .take(maximum_bytes.saturating_add(1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| FingerprintError::UnsafeOrMissing)?;
    if bytes.len() > maximum_bytes || bytes.len() as u64 != metadata.len() {
        return Err(FingerprintError::Limit);
    }
    let digest =
        digest_reader(Cursor::new(bytes)).map_err(|_| FingerprintError::UnsafeOrMissing)?;
    if context.cancelled_or_expired() {
        return Err(FingerprintError::CancelledOrExpired);
    }
    Ok((digest, metadata.len()))
}

fn collect_luau_inputs(
    root: &Path,
    relative_directory: &Path,
    depth: usize,
    context: &ProviderContext,
    visited_directories: &mut HashSet<PathBuf>,
    visited_entries: &mut usize,
    relative_files: &mut Vec<String>,
) -> Result<(), FingerprintError> {
    if context.cancelled_or_expired() {
        return Err(FingerprintError::CancelledOrExpired);
    }
    if depth > 8 {
        return Err(FingerprintError::Limit);
    }
    let directory = canonical_existing_beneath(root, relative_directory)
        .map_err(|_| FingerprintError::UnsafeOrMissing)?;
    if !directory.is_dir() || !visited_directories.insert(directory.clone()) {
        return Ok(());
    }
    let entries = fs::read_dir(&directory).map_err(|_| FingerprintError::UnsafeOrMissing)?;
    for entry in entries {
        if context.cancelled_or_expired() {
            return Err(FingerprintError::CancelledOrExpired);
        }
        *visited_entries = visited_entries.saturating_add(1);
        if *visited_entries > FINGERPRINT_MAX_ENTRIES {
            return Err(FingerprintError::Limit);
        }
        let entry = entry.map_err(|_| FingerprintError::UnsafeOrMissing)?;
        let entry_path = entry.path();
        let relative = entry_path
            .strip_prefix(root)
            .map_err(|_| FingerprintError::UnsafeOrMissing)?;
        let canonical = canonical_existing_beneath(root, relative)
            .map_err(|_| FingerprintError::UnsafeOrMissing)?;
        if canonical.is_dir() {
            let next_relative = canonical
                .strip_prefix(root)
                .map_err(|_| FingerprintError::UnsafeOrMissing)?;
            collect_luau_inputs(
                root,
                next_relative,
                depth + 1,
                context,
                visited_directories,
                visited_entries,
                relative_files,
            )?;
        } else if canonical.is_file()
            && canonical
                .extension()
                .and_then(|extension| extension.to_str())
                .is_some_and(|extension| {
                    extension.eq_ignore_ascii_case("lua") || extension.eq_ignore_ascii_case("luau")
                })
        {
            relative_files.push(
                relative
                    .to_str()
                    .ok_or(FingerprintError::InvalidText)?
                    .replace('\\', "/"),
            );
        }
    }
    Ok(())
}

fn normalized_text_hash(
    path: &Path,
    context: &ProviderContext,
) -> Result<(String, usize), FingerprintError> {
    if context.cancelled_or_expired() {
        return Err(FingerprintError::CancelledOrExpired);
    }
    let metadata = path
        .metadata()
        .map_err(|_| FingerprintError::UnsafeOrMissing)?;
    if !metadata.is_file() || metadata.len() > FINGERPRINT_MAX_FILE_BYTES as u64 {
        return Err(FingerprintError::Limit);
    }
    let capacity = usize::try_from(metadata.len()).map_err(|_| FingerprintError::Limit)?;
    let mut bytes = Vec::with_capacity(capacity);
    File::open(path)
        .map_err(|_| FingerprintError::UnsafeOrMissing)?
        .take(FINGERPRINT_MAX_FILE_BYTES.saturating_add(1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| FingerprintError::UnsafeOrMissing)?;
    if bytes.len() > FINGERPRINT_MAX_FILE_BYTES {
        return Err(FingerprintError::Limit);
    }
    let text = String::from_utf8(bytes).map_err(|_| FingerprintError::InvalidText)?;
    let normalized = text
        .strip_prefix('\u{feff}')
        .unwrap_or(&text)
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    let normalized_bytes = normalized.into_bytes();
    let length = normalized_bytes.len();
    let digest = digest_reader(Cursor::new(normalized_bytes))
        .map_err(|_| FingerprintError::UnsafeOrMissing)?;
    Ok((digest, length))
}

fn read_small_file(path: &Path, maximum_bytes: usize) -> Result<String, ()> {
    let file = File::open(path).map_err(|_| ())?;
    let metadata = file.metadata().map_err(|_| ())?;
    if !metadata.is_file() || metadata.len() > maximum_bytes as u64 {
        return Err(());
    }
    let mut bytes = Vec::with_capacity(maximum_bytes.min(4_096).saturating_add(1));
    file.take(maximum_bytes.saturating_add(1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| ())?;
    if bytes.len() > maximum_bytes {
        return Err(());
    }
    String::from_utf8(bytes).map_err(|_| ())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToolchainLock {
    schema_version: u32,
    path_base: String,
    tools_root: String,
    rokit_root: String,
    portable_tools: Vec<PortableTool>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PortableTool {
    id: String,
    required: bool,
    version: String,
    install_directory: String,
    executable: String,
    executable_sha256: String,
    version_arguments: Vec<String>,
    output_contains: String,
}

struct LockedToolchainProvider {
    root: PathBuf,
    tools: Vec<PortableTool>,
    tool_slots: Vec<Arc<AtomicBool>>,
}

impl LockedToolchainProvider {
    fn new() -> Result<Self, String> {
        let lock: ToolchainLock = serde_json::from_str(TOOLCHAIN_LOCK)
            .map_err(|_| "The embedded Roblox toolchain lock is invalid.".to_owned())?;
        if lock.path_base != REPOSITORY_PARENT_PATH_BASE
            || Path::new(&lock.tools_root).join("rokit-home") != Path::new(&lock.rokit_root)
        {
            return Err("The embedded Roblox toolchain path layout is invalid.".to_owned());
        }
        let root = resolve_workspace_path(&lock.tools_root, TOOLS_ROOT_ENV)
            .map_err(|_| "The toolchain root is not a safe local path.".to_owned())?;
        let tools = PRIMARY_TOOL_IDS
            .iter()
            .map(|id| {
                lock.portable_tools
                    .iter()
                    .find(|tool| tool.id == *id)
                    .cloned()
                    .ok_or_else(|| "The toolchain lock is missing a primary tool.".to_owned())
            })
            .collect::<Result<Vec<_>, _>>()?;
        if lock.schema_version != 1
            || tools.iter().any(|tool| {
                !tool.required
                    || tool.version.is_empty()
                    || tool.version.len() > 32
                    || tool.executable_sha256.len() != 64
                    || tool.version_arguments.is_empty()
                    || tool.version_arguments.len() > 4
                    || tool.output_contains.is_empty()
                    || validate_relative(Path::new(&tool.install_directory)).is_err()
                    || validate_relative(Path::new(&tool.executable)).is_err()
            })
        {
            return Err("The embedded Roblox toolchain lock violates the v1 contract.".to_owned());
        }
        Ok(Self {
            root,
            tool_slots: tools
                .iter()
                .map(|_| Arc::new(AtomicBool::new(false)))
                .collect(),
            tools,
        })
    }
}

impl ToolchainProvider for LockedToolchainProvider {
    fn observe(&self, context: &ProviderContext) -> ToolchainSummary {
        self.observe_bounded(context).0
    }

    fn observe_with_failure(&self, context: &ProviderContext) -> (ToolchainSummary, bool) {
        self.observe_bounded(context)
    }
}

impl LockedToolchainProvider {
    fn observe_bounded(&self, context: &ProviderContext) -> (ToolchainSummary, bool) {
        let now = Instant::now();
        let collection_deadline = context
            .deadline
            .checked_sub(Duration::from_millis(100))
            .filter(|deadline| *deadline > now)
            .unwrap_or(context.deadline);
        let (sender, receiver) = mpsc::sync_channel(self.tools.len());
        let mut items = (0..self.tools.len()).map(|_| None).collect::<Vec<_>>();
        let mut pending = 0_usize;
        for (index, (tool, slot)) in self.tools.iter().zip(&self.tool_slots).enumerate() {
            let Some(guard) = claim_provider_slot(slot) else {
                items[index] = Some(unknown_tool_item(
                    tool,
                    "A previous bounded verification of this tool is still finishing.",
                ));
                continue;
            };
            pending += 1;
            let root = self.root.clone();
            let tool = tool.clone();
            let sender = sender.clone();
            let tool_context = ProviderContext {
                cancellation: context.cancellation.clone(),
                deadline: collection_deadline,
            };
            thread::spawn(move || {
                let _guard = guard;
                let (item, failed) =
                    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        observe_tool(&root, &tool, &tool_context)
                    })) {
                        Ok(item) => (item, false),
                        Err(_) => (
                            unknown_tool_item(&tool, "The tool verification failed."),
                            true,
                        ),
                    };
                let _ = sender.send((index, item, failed));
            });
        }
        drop(sender);
        let mut worker_failed = false;
        while pending > 0 && !context.cancellation.is_cancelled() {
            let remaining = collection_deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            let Ok((index, item, failed)) = receiver.recv_timeout(remaining) else {
                break;
            };
            if context.cancellation.is_cancelled() || Instant::now() >= collection_deadline {
                break;
            }
            pending = pending.saturating_sub(1);
            worker_failed |= failed;
            items[index] = Some(item);
        }
        let missing_reason = if context.cancellation.is_cancelled() {
            "Tool verification was cancelled."
        } else {
            "Tool verification exceeded its enforced deadline."
        };
        let items = items
            .into_iter()
            .zip(&self.tools)
            .map(|(item, tool)| item.unwrap_or_else(|| unknown_tool_item(tool, missing_reason)))
            .collect::<Vec<_>>();
        let ready = items
            .iter()
            .all(|item| item.meta.availability == Availability::Ready);
        let summary = ToolchainSummary {
            meta: ObservationMeta {
                availability: if ready {
                    Availability::Ready
                } else {
                    Availability::Degraded
                },
                evidence: if ready {
                    EvidenceLevel::Verified
                } else {
                    EvidenceLevel::Unknown
                },
                checked_at_ms: now_ms(),
                reason_category: (!ready).then(|| "observation_incomplete".to_owned()),
                reason: (!ready)
                    .then(|| "One or more pinned portable tools could not be verified.".to_owned()),
            },
            items,
        };
        (summary, worker_failed)
    }
}

fn tool_display_name(tool_id: &str) -> &'static str {
    match tool_id {
        "rokit" => "Rokit",
        "rojo" => "Rojo",
        "wally" => "Wally",
        "selene" => "Selene",
        "stylua" => "StyLua",
        "luau" => "Luau",
        _ => "Unknown tool",
    }
}

fn unknown_tool_item(tool: &PortableTool, reason: &str) -> ToolchainItem {
    ToolchainItem {
        meta: ObservationMeta::unknown(now_ms(), reason),
        id: tool.id.clone(),
        display_name: tool_display_name(&tool.id).to_owned(),
        expected_version: tool.version.clone(),
        observed_version: None,
        hash_state: "unknown".to_owned(),
        signature_state: "not_signed".to_owned(),
    }
}

struct CancellationReader<'a, R> {
    reader: R,
    context: &'a ProviderContext,
}

impl<R: Read> Read for CancellationReader<'_, R> {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        if self.context.cancelled_or_expired() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::Interrupted,
                "tool hash cancelled",
            ));
        }
        self.reader.read(buffer)
    }
}

struct VerifiedProbeExecutable {
    path: PathBuf,
    retained_file: Option<File>,
}

impl VerifiedProbeExecutable {
    fn path(&self) -> &Path {
        &self.path
    }

    fn cleanup(mut self) -> Result<(), ()> {
        drop(self.retained_file.take());
        fs::remove_file(&self.path).map_err(|_| ())
    }
}

impl Drop for VerifiedProbeExecutable {
    fn drop(&mut self) {
        drop(self.retained_file.take());
        let _ = fs::remove_file(&self.path);
    }
}

fn verified_probe_root() -> Result<PathBuf, &'static str> {
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .ok_or("unavailable")?;
    let canonical_base = canonical_root(&base).map_err(|_| "unsafe")?;
    let mut current = canonical_base.clone();
    for component in VERIFIED_PROBE_ROOT_COMPONENTS {
        current.push(component);
        match fs::create_dir(&current) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(_) => return Err("unavailable"),
        }
        let metadata = fs::symlink_metadata(&current).map_err(|_| "unavailable")?;
        if !metadata.is_dir()
            || metadata.file_type().is_symlink()
            || metadata_is_reparse_point(&metadata)
        {
            return Err("unsafe");
        }
        current = fs::canonicalize(&current).map_err(|_| "unavailable")?;
        if !current.starts_with(&canonical_base) {
            return Err("unsafe");
        }
    }
    Ok(current)
}

fn open_retained_probe(path: &Path) -> std::io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    options.share_mode(FILE_SHARE_READ_ONLY);
    options.open(path)
}

fn create_exclusive_probe_writer(path: &Path) -> std::io::Result<File> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(windows)]
    options.share_mode(0);
    options.open(path)
}

fn stage_verified_tool_executable(
    executable: &Path,
    stage_root: &Path,
    stage_name: &str,
    expected_hash: &str,
    context: &ProviderContext,
) -> Result<VerifiedProbeExecutable, &'static str> {
    let stage_root = canonical_root(stage_root).map_err(|_| "unsafe")?;
    validate_relative(Path::new(stage_name)).map_err(|_| "unsafe")?;
    let metadata = fs::symlink_metadata(executable).map_err(|_| "unavailable")?;
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata_is_reparse_point(&metadata)
    {
        return Err("unsafe");
    }
    if metadata.len() > TOOL_EXECUTABLE_MAX_BYTES {
        return Err("oversized");
    }
    let stage_path = stage_root.join(stage_name);
    match fs::symlink_metadata(&stage_path) {
        Ok(stale) => {
            if !stale.is_file()
                || stale.file_type().is_symlink()
                || metadata_is_reparse_point(&stale)
            {
                return Err("unsafe");
            }
            fs::remove_file(&stage_path).map_err(|_| "unavailable")?;
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("unavailable"),
    }
    let source = File::open(executable).map_err(|_| "unavailable")?;
    let source_metadata = source.metadata().map_err(|_| "unavailable")?;
    if !source_metadata.is_file() || source_metadata.len() > TOOL_EXECUTABLE_MAX_BYTES {
        return Err("oversized");
    }
    let mut writer = create_exclusive_probe_writer(&stage_path).map_err(|_| "unavailable")?;
    let mut staged = VerifiedProbeExecutable {
        path: stage_path,
        retained_file: None,
    };
    let mut reader = CancellationReader {
        reader: source,
        context,
    };
    let copy_result = (|| -> Result<u64, &'static str> {
        let mut buffer = [0_u8; 16 * 1024];
        let mut copied = 0_u64;
        loop {
            let count = reader.read(&mut buffer).map_err(|_| {
                if context.cancelled_or_expired() {
                    "cancelled"
                } else {
                    "unavailable"
                }
            })?;
            if count == 0 {
                break;
            }
            copied = copied.saturating_add(count as u64);
            if copied > TOOL_EXECUTABLE_MAX_BYTES {
                return Err("oversized");
            }
            writer
                .write_all(&buffer[..count])
                .map_err(|_| "unavailable")?;
        }
        writer.flush().map_err(|_| "unavailable")?;
        Ok(copied)
    })();
    drop(writer);
    let copied = copy_result?;
    let staged_metadata = fs::symlink_metadata(staged.path()).map_err(|_| "unavailable")?;
    if !staged_metadata.is_file()
        || staged_metadata.file_type().is_symlink()
        || metadata_is_reparse_point(&staged_metadata)
        || staged_metadata.len() != copied
    {
        return Err("unsafe");
    }
    let mut retained = open_retained_probe(staged.path()).map_err(|_| "unavailable")?;
    let hash = digest_reader(CancellationReader {
        reader: &mut retained,
        context,
    })
    .map_err(|_| {
        if context.cancelled_or_expired() {
            "cancelled"
        } else {
            "unavailable"
        }
    })?;
    if hash != expected_hash.to_ascii_lowercase() {
        return Err("mismatch");
    }
    staged.retained_file = Some(retained);
    Ok(staged)
}

#[expect(
    clippy::too_many_lines,
    reason = "the linear fail-closed verification keeps each tool outcome adjacent"
)]
fn observe_tool(root: &Path, tool: &PortableTool, context: &ProviderContext) -> ToolchainItem {
    let checked = now_ms();
    let mut result = unknown_tool_item(tool, "The tool was not inspected.");
    result.meta.checked_at_ms = checked;
    if context.cancelled_or_expired() {
        result.meta.reason_category = Some(
            if context.cancellation.is_cancelled() {
                "observation_cancelled"
            } else {
                "observation_timed_out"
            }
            .to_owned(),
        );
        result.meta.reason = Some("Tool verification was cancelled or timed out.".to_owned());
        return result;
    }
    let Ok(root) = canonical_root(root) else {
        result.meta.availability = Availability::Unavailable;
        result.meta.evidence = EvidenceLevel::Verified;
        result.meta.reason_category = Some("resource_unavailable".to_owned());
        result.meta.reason = Some("The pinned tool root is unavailable or unsafe.".to_owned());
        "missing".clone_into(&mut result.hash_state);
        return result;
    };
    let relative = Path::new(&tool.install_directory).join(&tool.executable);
    let Ok(executable) = canonical_existing_beneath(&root, &relative) else {
        result.meta.availability = Availability::Unavailable;
        result.meta.evidence = EvidenceLevel::Verified;
        result.meta.reason_category = Some("resource_unavailable".to_owned());
        result.meta.reason =
            Some("The pinned executable is unavailable or outside the tool root.".to_owned());
        "missing".clone_into(&mut result.hash_state);
        return result;
    };
    let Ok(stage_root) = verified_probe_root() else {
        result.meta.availability = Availability::Unavailable;
        result.meta.evidence = EvidenceLevel::Verified;
        result.meta.reason_category = Some("resource_unavailable".to_owned());
        result.meta.reason =
            Some("The user-scoped verified probe directory is unavailable or unsafe.".to_owned());
        return result;
    };
    let stage_name = format!("{}-probe.exe", tool.id);
    let staged = match stage_verified_tool_executable(
        &executable,
        &stage_root,
        &stage_name,
        &tool.executable_sha256,
        context,
    ) {
        Ok(staged) => staged,
        Err("cancelled") => {
            result.meta.reason_category = Some(
                if context.cancellation.is_cancelled() {
                    "observation_cancelled"
                } else {
                    "observation_timed_out"
                }
                .to_owned(),
            );
            result.meta.reason = Some("Tool verification was cancelled or timed out.".to_owned());
            return result;
        }
        Err("oversized") => {
            result.meta.availability = Availability::Degraded;
            result.meta.evidence = EvidenceLevel::Verified;
            result.meta.reason_category = Some("resource_limit".to_owned());
            result.meta.reason = Some("The pinned executable exceeds the hash limit.".to_owned());
            return result;
        }
        Err("mismatch") => {
            result.meta.availability = Availability::Degraded;
            result.meta.evidence = EvidenceLevel::Verified;
            result.meta.reason_category = Some("integrity_mismatch".to_owned());
            result.meta.reason =
                Some("The staged executable hash does not match the lock.".to_owned());
            "mismatch".clone_into(&mut result.hash_state);
            return result;
        }
        Err(_) => {
            result.meta.availability = Availability::Unavailable;
            result.meta.evidence = EvidenceLevel::Verified;
            result.meta.reason_category = Some("resource_unavailable".to_owned());
            result.meta.reason =
                Some("The pinned executable could not be staged and locked safely.".to_owned());
            return result;
        }
    };
    "match".clone_into(&mut result.hash_state);
    if context.cancelled_or_expired() {
        result.meta.reason_category = Some(
            if context.cancellation.is_cancelled() {
                "observation_cancelled"
            } else {
                "observation_timed_out"
            }
            .to_owned(),
        );
        result.meta.reason = Some("Tool verification was cancelled or timed out.".to_owned());
        return result;
    }
    let arguments = tool
        .version_arguments
        .iter()
        .map(OsString::from)
        .collect::<Vec<_>>();
    let timeout = context
        .remaining()
        .min(Duration::from_millis(PROVIDER_TIMEOUT_MS));
    let outcome = run_bounded_process(
        staged.path(),
        &arguments,
        &ProcessLimits {
            timeout,
            maximum_output_bytes: 16 * 1024,
            cancellation: Some(context.cancellation.signal()),
        },
    );
    if staged.cleanup().is_err() {
        result.meta.availability = Availability::Unavailable;
        result.meta.evidence = EvidenceLevel::Verified;
        result.meta.reason_category = Some("resource_unavailable".to_owned());
        result.meta.reason =
            Some("The locked staged executable could not be removed safely.".to_owned());
        return result;
    }
    match outcome {
        ProcessOutcome::Completed {
            success,
            stdout,
            stderr,
        } => {
            let selected = if stdout.bytes.iter().all(u8::is_ascii_whitespace) {
                stderr
            } else {
                stdout
            };
            let output = String::from_utf8_lossy(&selected.bytes);
            let first_line = output
                .lines()
                .find(|line| !line.trim().is_empty())
                .unwrap_or("No version output.");
            result.observed_version = Some(first_line.chars().take(512).collect());
            if success && !selected.truncated && output.contains(&tool.output_contains) {
                result.meta = ObservationMeta {
                    availability: Availability::Ready,
                    evidence: EvidenceLevel::Verified,
                    checked_at_ms: checked,
                    reason_category: None,
                    reason: None,
                };
            } else {
                result.meta = ObservationMeta {
                    availability: Availability::Degraded,
                    evidence: EvidenceLevel::Verified,
                    checked_at_ms: checked,
                    reason_category: Some(
                        if selected.truncated {
                            "output_limit"
                        } else {
                            "version_mismatch"
                        }
                        .to_owned(),
                    ),
                    reason: Some(if selected.truncated {
                        "The bounded version probe exceeded its output limit.".to_owned()
                    } else {
                        "The bounded version probe did not match the lock.".to_owned()
                    }),
                };
            }
        }
        ProcessOutcome::SpawnFailed(_) => {
            result.meta.availability = Availability::Unavailable;
            result.meta.evidence = EvidenceLevel::Verified;
            result.meta.reason_category = Some("resource_unavailable".to_owned());
            result.meta.reason = Some("The bounded version probe could not start.".to_owned());
        }
        ProcessOutcome::TimedOut => {
            result.meta.availability = Availability::Degraded;
            result.meta.evidence = EvidenceLevel::Verified;
            result.meta.reason_category = Some("observation_timed_out".to_owned());
            result.meta.reason = Some("The bounded version probe timed out.".to_owned());
        }
        ProcessOutcome::Cancelled => {
            result.meta.reason_category = Some("observation_cancelled".to_owned());
            result.meta.reason = Some("The bounded version probe was cancelled.".to_owned());
        }
    }
    result
}

struct LocalStudioProvider {
    session_seed: u64,
}

impl StudioProvider for LocalStudioProvider {
    fn observe(&self, context: &ProviderContext) -> StudioSummary {
        let checked = now_ms();
        if context.cancelled_or_expired() {
            return unknown_studio(checked, "Studio observation was cancelled or timed out.");
        }
        match filtered_process_ids("RobloxStudioBeta.exe", context) {
            Ok(ids) => studio_summary_from_ids(ids, checked, self.session_seed),
            Err(reason) => unknown_studio(checked, reason),
        }
    }
}

fn studio_summary_from_ids(ids: Vec<u32>, checked: u64, session_seed: u64) -> StudioSummary {
    if ids.is_empty() {
        return StudioSummary {
            meta: ObservationMeta {
                availability: Availability::Unavailable,
                evidence: EvidenceLevel::Observed,
                checked_at_ms: checked,
                reason_category: Some("no_matching_process".to_owned()),
                reason: Some("No Roblox Studio process was observed.".to_owned()),
            },
            sessions: Vec::new(),
            selected: None,
        };
    }
    let sessions = ids
        .into_iter()
        .take(MAX_STUDIOS)
        .map(|id| StudioSession {
            meta: ObservationMeta {
                availability: Availability::Degraded,
                evidence: EvidenceLevel::Observed,
                checked_at_ms: checked,
                reason_category: Some("ownership_unverified".to_owned()),
                reason: Some(
                    "Studio was detected, but executable identity and ownership were not verified."
                        .to_owned(),
                ),
            },
            token: opaque_token("stu", session_seed, &id.to_string()),
            version: None,
            signature_state: "unknown".to_owned(),
            ownership: OwnershipClass::Unknown,
            mode: "unknown".to_owned(),
            place_display_name: None,
            project_match: "unknown".to_owned(),
            control_eligible: false,
        })
        .collect::<Vec<_>>();
    StudioSummary {
        meta: ObservationMeta {
            availability: Availability::Degraded,
            evidence: EvidenceLevel::Observed,
            checked_at_ms: checked,
            reason_category: Some("ownership_unverified".to_owned()),
            reason: Some(
                "Studio sessions were observed without a safe task-owned selection.".to_owned(),
            ),
        },
        sessions,
        selected: None,
    }
}

struct LocalRojoProvider;

impl RojoProvider for LocalRojoProvider {
    fn observe(&self, context: &ProviderContext) -> RojoSummary {
        let checked = now_ms();
        if context.cancelled_or_expired() {
            return unknown_rojo(checked, "Rojo observation was cancelled or timed out.");
        }
        let process_present = match filtered_process_ids("rojo.exe", context) {
            Ok(ids) => !ids.is_empty(),
            Err(reason) => return unknown_rojo(checked, reason),
        };
        let endpoint = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 34_872);
        let listener = TcpStream::connect_timeout(&endpoint, Duration::from_millis(150)).is_ok();
        let availability = if process_present || listener {
            Availability::Degraded
        } else {
            Availability::Unavailable
        };
        RojoSummary {
            meta: ObservationMeta {
                availability,
                evidence: EvidenceLevel::Observed,
                checked_at_ms: checked,
                reason_category: Some(if availability == Availability::Degraded {
                    "ownership_unverified"
                } else {
                    "no_matching_endpoint"
                }
                .to_owned()),
                reason: Some(if process_present || listener {
                    "Rojo evidence was observed, but exact process and project ownership were not verified."
                } else {
                    "No pinned-project Rojo evidence was observed."
                }
                .to_owned()),
            },
            expected_version: "7.7.0".to_owned(),
            observed_version: None,
            process_present,
            project_match: "unknown".to_owned(),
            listener_state: if listener { "loopback" } else { "not_listening" }.to_owned(),
            plugin_connection: "unknown".to_owned(),
            endpoint_class: if listener {
                "expected_loopback"
            } else {
                "unavailable"
            }
            .to_owned(),
        }
    }
}

struct LocalStudioMcpProvider;

impl StudioMcpProvider for LocalStudioMcpProvider {
    fn observe(&self, context: &ProviderContext) -> StudioMcpSummary {
        let checked = now_ms();
        if context.cancelled_or_expired() {
            return unknown_studio_mcp(
                checked,
                "Studio MCP observation was cancelled or timed out.",
            );
        }
        match filtered_process_ids("StudioMCP.exe", context) {
            Ok(ids) => StudioMcpSummary {
                meta: ObservationMeta {
                    availability: if ids.is_empty() {
                        Availability::Unavailable
                    } else {
                        Availability::Degraded
                    },
                    evidence: EvidenceLevel::Observed,
                    checked_at_ms: checked,
                    reason_category: Some(if ids.is_empty() {
                        "no_matching_process"
                    } else {
                        "ownership_unverified"
                    }
                    .to_owned()),
                    reason: Some(if ids.is_empty() {
                        "No active built-in Studio MCP process was observed."
                    } else {
                        "Studio MCP was observed, but no safe task-owned Studio session is selected."
                    }
                    .to_owned()),
                },
                executable_verification: "unknown".to_owned(),
                process_present: !ids.is_empty(),
                client_connected: "unknown".to_owned(),
                selected_studio_match: "unknown".to_owned(),
                tool_inventory_count: None,
                read_only_probe_availability: "unavailable".to_owned(),
                last_probe: "not_run".to_owned(),
            },
            Err(reason) => unknown_studio_mcp(checked, reason),
        }
    }
}

fn filtered_process_ids(
    executable_name: &str,
    context: &ProviderContext,
) -> Result<Vec<u32>, String> {
    #[cfg(not(windows))]
    {
        let _ = (executable_name, context);
        return Err("Process observation is available only on Windows.".to_owned());
    }
    #[cfg(windows)]
    {
        let system_root = std::env::var_os("SystemRoot")
            .ok_or_else(|| "The Windows system root is unavailable.".to_owned())?;
        let tasklist = PathBuf::from(system_root)
            .join("System32")
            .join("tasklist.exe");
        if !tasklist.is_file() {
            return Err("The signed Windows process inventory tool is unavailable.".to_owned());
        }
        let args = [
            OsString::from("/FI"),
            OsString::from(format!("IMAGENAME eq {executable_name}")),
            OsString::from("/FO"),
            OsString::from("CSV"),
            OsString::from("/NH"),
        ];
        let outcome = run_bounded_process(
            &tasklist,
            &args,
            &ProcessLimits {
                timeout: context
                    .remaining()
                    .min(Duration::from_millis(PROVIDER_TIMEOUT_MS)),
                maximum_output_bytes: 16 * 1024,
                cancellation: Some(context.cancellation.signal()),
            },
        );
        let ProcessOutcome::Completed {
            success: true,
            stdout,
            ..
        } = outcome
        else {
            return Err("The bounded process observation did not complete.".to_owned());
        };
        let output = String::from_utf8_lossy(&stdout.bytes);
        let mut ids = Vec::new();
        for line in output.lines().take(MAX_STUDIOS) {
            if !line.starts_with('"') {
                continue;
            }
            let columns = line
                .split("\",\"")
                .map(|column| column.trim_matches('"'))
                .collect::<Vec<_>>();
            if columns
                .first()
                .is_some_and(|name| name.eq_ignore_ascii_case(executable_name))
                && let Some(id) = columns.get(1).and_then(|value| value.parse::<u32>().ok())
            {
                ids.push(id);
            }
        }
        Ok(ids)
    }
}

fn unknown_toolchain(checked: u64, reason: impl Into<String>) -> ToolchainSummary {
    let reason = reason.into();
    ToolchainSummary {
        meta: ObservationMeta::unknown(checked, reason.clone()),
        items: PRIMARY_TOOL_IDS
            .iter()
            .map(|id| ToolchainItem {
                meta: ObservationMeta::unknown(checked, reason.clone()),
                id: (*id).to_owned(),
                display_name: (*id).to_owned(),
                expected_version: match *id {
                    "rokit" => "1.2.0",
                    "rojo" => "7.7.0",
                    "wally" => "0.3.2",
                    "selene" => "0.31.0",
                    "stylua" => "2.5.2",
                    "luau" => "0.735",
                    _ => "unknown",
                }
                .to_owned(),
                observed_version: None,
                hash_state: "unknown".to_owned(),
                signature_state: "unknown".to_owned(),
            })
            .collect(),
    }
}

fn unknown_studio(checked: u64, reason: impl Into<String>) -> StudioSummary {
    StudioSummary {
        meta: ObservationMeta::unknown(checked, reason),
        sessions: Vec::new(),
        selected: None,
    }
}

fn unknown_rojo(checked: u64, reason: impl Into<String>) -> RojoSummary {
    RojoSummary {
        meta: ObservationMeta::unknown(checked, reason),
        expected_version: "7.7.0".to_owned(),
        observed_version: None,
        process_present: false,
        project_match: "unknown".to_owned(),
        listener_state: "unknown".to_owned(),
        plugin_connection: "unknown".to_owned(),
        endpoint_class: "unknown".to_owned(),
    }
}

fn unknown_studio_mcp(checked: u64, reason: impl Into<String>) -> StudioMcpSummary {
    StudioMcpSummary {
        meta: ObservationMeta::unknown(checked, reason),
        executable_verification: "unknown".to_owned(),
        process_present: false,
        client_connected: "unknown".to_owned(),
        selected_studio_match: "unknown".to_owned(),
        tool_inventory_count: None,
        read_only_probe_availability: "unknown".to_owned(),
        last_probe: "not_run".to_owned(),
    }
}

pub fn aggregate_project_availability(projects: &[ProjectSummary]) -> Availability {
    if projects.is_empty() {
        Availability::Unavailable
    } else if projects
        .iter()
        .all(|project| project.meta.availability == Availability::Ready)
    {
        Availability::Ready
    } else {
        Availability::Degraded
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Clone, Copy, Debug)]
    enum MatrixScenario {
        Ready,
        MissingProject,
        InvalidProject,
        ToolVersionMismatch,
        NoStudio,
        UserOwnedStudio,
        PhaseOwnedStudio,
        PlayStudio,
        MismatchedStudio,
        RojoUnavailable,
        RojoWrongProject,
        StudioMcpUnavailable,
        StudioMcpDelayed,
        StudioMcpReadFailure,
        Cancelled,
        ToolProviderPanic,
        ToolWorkerFailure,
    }

    fn matrix_meta(
        availability: Availability,
        evidence: EvidenceLevel,
        reason: Option<&str>,
    ) -> ObservationMeta {
        ObservationMeta {
            availability,
            evidence,
            checked_at_ms: 1,
            reason_category: (availability != Availability::Ready)
                .then(|| "synthetic_observation".to_owned()),
            reason: reason.map(str::to_owned),
        }
    }

    fn matrix_project(availability: Availability, fingerprint_state: &str) -> ProjectSummary {
        ProjectSummary {
            meta: matrix_meta(
                availability,
                EvidenceLevel::Verified,
                (availability != Availability::Ready).then_some("Project evidence is invalid."),
            ),
            token: "prj_0000000000000001".to_owned(),
            display_name: "Matrix Project".to_owned(),
            project_type: "rojo".to_owned(),
            configuration_present: availability != Availability::Unavailable,
            source_tree_available: availability != Availability::Unavailable,
            fingerprint_state: fingerprint_state.to_owned(),
            build_artifact_available: availability != Availability::Unavailable,
            validation_state: if availability == Availability::Ready {
                "validated"
            } else {
                "stale"
            }
            .to_owned(),
            development_only: true,
        }
    }

    fn matrix_unknown_project(reason: &str) -> ProjectSummary {
        let mut project = matrix_project(Availability::Unknown, "unknown");
        project.meta = ObservationMeta::unknown(1, reason);
        project.configuration_present = false;
        project.source_tree_available = false;
        project.build_artifact_available = false;
        project.validation_state = "unknown".to_owned();
        project
    }

    fn matrix_toolchain(availability: Availability, version_mismatch: bool) -> ToolchainSummary {
        let reason = (availability != Availability::Ready).then_some("Tool version mismatch.");
        ToolchainSummary {
            meta: matrix_meta(availability, EvidenceLevel::Verified, reason),
            items: PRIMARY_TOOL_IDS
                .iter()
                .map(|id| ToolchainItem {
                    meta: matrix_meta(availability, EvidenceLevel::Verified, reason),
                    id: (*id).to_owned(),
                    display_name: (*id).to_owned(),
                    expected_version: "1.0".to_owned(),
                    observed_version: Some(if version_mismatch { "2.0" } else { "1.0" }.to_owned()),
                    hash_state: "match".to_owned(),
                    signature_state: "not_applicable".to_owned(),
                })
                .collect(),
        }
    }

    fn matrix_studio(
        availability: Availability,
        ownership: Option<OwnershipClass>,
        mode: &str,
        project_match: &str,
    ) -> StudioSummary {
        let reason = (availability != Availability::Ready)
            .then_some("Studio is not a verified matching Edit session.");
        let sessions = ownership
            .map(|ownership| StudioSession {
                meta: matrix_meta(availability, EvidenceLevel::Observed, reason),
                token: "stu_0000000000000001".to_owned(),
                version: Some("0.700".to_owned()),
                signature_state: "valid".to_owned(),
                ownership,
                mode: mode.to_owned(),
                place_display_name: Some("Matrix Place".to_owned()),
                project_match: project_match.to_owned(),
                control_eligible: false,
            })
            .into_iter()
            .collect::<Vec<_>>();
        StudioSummary {
            meta: matrix_meta(availability, EvidenceLevel::Observed, reason),
            selected: sessions.first().cloned(),
            sessions,
        }
    }

    fn matrix_rojo(availability: Availability, project_match: &str) -> RojoSummary {
        RojoSummary {
            meta: matrix_meta(
                availability,
                EvidenceLevel::Observed,
                (availability != Availability::Ready).then_some("Rojo does not match the project."),
            ),
            expected_version: "7.7.0".to_owned(),
            observed_version: (availability != Availability::Unavailable)
                .then(|| "7.7.0".to_owned()),
            process_present: availability != Availability::Unavailable,
            project_match: project_match.to_owned(),
            listener_state: if availability == Availability::Unavailable {
                "not_listening"
            } else {
                "loopback"
            }
            .to_owned(),
            plugin_connection: if availability == Availability::Ready {
                "connected"
            } else {
                "unknown"
            }
            .to_owned(),
            endpoint_class: if availability == Availability::Unavailable {
                "unavailable"
            } else {
                "expected_loopback"
            }
            .to_owned(),
        }
    }

    fn matrix_studio_mcp(
        availability: Availability,
        evidence: EvidenceLevel,
        reason: Option<&str>,
    ) -> StudioMcpSummary {
        StudioMcpSummary {
            meta: matrix_meta(availability, evidence, reason),
            executable_verification: if availability == Availability::Ready {
                "verified"
            } else {
                "unavailable"
            }
            .to_owned(),
            process_present: availability == Availability::Ready,
            client_connected: if availability == Availability::Ready {
                "yes"
            } else {
                "unknown"
            }
            .to_owned(),
            selected_studio_match: if availability == Availability::Ready {
                "match"
            } else {
                "unknown"
            }
            .to_owned(),
            tool_inventory_count: (availability == Availability::Ready).then_some(12),
            read_only_probe_availability: if availability == Availability::Ready {
                "available"
            } else {
                "unavailable"
            }
            .to_owned(),
            last_probe: if availability == Availability::Ready {
                "succeeded"
            } else {
                "failed"
            }
            .to_owned(),
        }
    }

    struct MatrixProjectProvider(MatrixScenario);

    impl ProjectProvider for MatrixProjectProvider {
        fn observe(&self, context: &ProviderContext) -> Vec<ProjectSummary> {
            if context.cancellation.is_cancelled() || matches!(self.0, MatrixScenario::Cancelled) {
                return self.unknown_observation("Project observation was cancelled.");
            }
            match self.0 {
                MatrixScenario::MissingProject => Vec::new(),
                MatrixScenario::InvalidProject => {
                    vec![matrix_project(Availability::Degraded, "mismatch")]
                }
                _ => vec![matrix_project(Availability::Ready, "match")],
            }
        }

        fn unknown_observation(&self, reason: &str) -> Vec<ProjectSummary> {
            vec![matrix_unknown_project(reason)]
        }
    }

    struct MatrixToolchainProvider(MatrixScenario);

    impl ToolchainProvider for MatrixToolchainProvider {
        fn observe(&self, context: &ProviderContext) -> ToolchainSummary {
            assert!(
                !matches!(self.0, MatrixScenario::ToolProviderPanic),
                "synthetic panic"
            );
            if context.cancellation.is_cancelled() || matches!(self.0, MatrixScenario::Cancelled) {
                return unknown_toolchain(1, "Toolchain observation was cancelled.");
            }
            if matches!(self.0, MatrixScenario::ToolVersionMismatch) {
                matrix_toolchain(Availability::Degraded, true)
            } else {
                matrix_toolchain(Availability::Ready, false)
            }
        }

        fn observe_with_failure(&self, context: &ProviderContext) -> (ToolchainSummary, bool) {
            (
                self.observe(context),
                matches!(self.0, MatrixScenario::ToolWorkerFailure),
            )
        }
    }

    struct MatrixStudioProvider(MatrixScenario);

    impl StudioProvider for MatrixStudioProvider {
        fn observe(&self, context: &ProviderContext) -> StudioSummary {
            if context.cancellation.is_cancelled() || matches!(self.0, MatrixScenario::Cancelled) {
                return unknown_studio(1, "Studio observation was cancelled.");
            }
            match self.0 {
                MatrixScenario::NoStudio => {
                    matrix_studio(Availability::Unavailable, None, "unknown", "unknown")
                }
                MatrixScenario::UserOwnedStudio => matrix_studio(
                    Availability::Degraded,
                    Some(OwnershipClass::UserOwned),
                    "edit",
                    "match",
                ),
                MatrixScenario::PlayStudio => matrix_studio(
                    Availability::Degraded,
                    Some(OwnershipClass::PhaseOwned),
                    "play",
                    "match",
                ),
                MatrixScenario::MismatchedStudio => matrix_studio(
                    Availability::Degraded,
                    Some(OwnershipClass::PhaseOwned),
                    "edit",
                    "mismatch",
                ),
                _ => matrix_studio(
                    Availability::Ready,
                    Some(OwnershipClass::PhaseOwned),
                    "edit",
                    "match",
                ),
            }
        }
    }

    struct MatrixRojoProvider(MatrixScenario);

    impl RojoProvider for MatrixRojoProvider {
        fn observe(&self, context: &ProviderContext) -> RojoSummary {
            if context.cancellation.is_cancelled() || matches!(self.0, MatrixScenario::Cancelled) {
                return unknown_rojo(1, "Rojo observation was cancelled.");
            }
            match self.0 {
                MatrixScenario::RojoUnavailable => {
                    matrix_rojo(Availability::Unavailable, "unknown")
                }
                MatrixScenario::RojoWrongProject => matrix_rojo(Availability::Degraded, "mismatch"),
                _ => matrix_rojo(Availability::Ready, "match"),
            }
        }
    }

    struct MatrixStudioMcpProvider(MatrixScenario);

    impl StudioMcpProvider for MatrixStudioMcpProvider {
        fn observe(&self, context: &ProviderContext) -> StudioMcpSummary {
            if matches!(self.0, MatrixScenario::StudioMcpDelayed) {
                thread::sleep(context.remaining() + Duration::from_millis(2));
                return unknown_studio_mcp(1, "Studio MCP observation timed out.");
            }
            if context.cancellation.is_cancelled() || matches!(self.0, MatrixScenario::Cancelled) {
                return unknown_studio_mcp(1, "Studio MCP observation was cancelled.");
            }
            match self.0 {
                MatrixScenario::StudioMcpUnavailable => matrix_studio_mcp(
                    Availability::Unavailable,
                    EvidenceLevel::Observed,
                    Some("Studio MCP is unavailable."),
                ),
                MatrixScenario::StudioMcpReadFailure => matrix_studio_mcp(
                    Availability::Unavailable,
                    EvidenceLevel::Verified,
                    Some("The read-only probe failed."),
                ),
                _ => matrix_studio_mcp(Availability::Ready, EvidenceLevel::Verified, None),
            }
        }
    }

    fn matrix_providers(scenario: MatrixScenario) -> ProviderSet {
        ProviderSet::from_providers(
            Arc::new(MatrixProjectProvider(scenario)),
            Arc::new(MatrixToolchainProvider(scenario)),
            Arc::new(MatrixStudioProvider(scenario)),
            Arc::new(MatrixRojoProvider(scenario)),
            Arc::new(MatrixStudioMcpProvider(scenario)),
        )
    }

    #[test]
    fn workspace_relative_roots_are_bounded_without_workstation_literals() {
        let repository_root = discover_repository_root().expect("discover repository root");
        let workspace_root = repository_root.parent().expect("repository parent");
        assert_eq!(
            resolve_beneath_workspace(workspace_root, Path::new("Tools")),
            Ok(workspace_root.join("Tools"))
        );
        assert_eq!(
            resolve_beneath_workspace(workspace_root, Path::new("../outside")),
            Err(PathSafetyError::UnsafeSyntax)
        );
        assert_eq!(
            resolve_beneath_workspace(workspace_root, Path::new("C:\\other")),
            Err(PathSafetyError::UnsafeSyntax)
        );
    }

    #[test]
    fn embedded_registry_contains_only_the_isolated_smoke_project() {
        let provider = RegisteredProjectProvider::new(7).expect("registry should parse");
        assert_eq!(provider.records.len(), 1);
        assert_eq!(provider.records[0].stable_id, "roblox-toolchain-smoke");
        assert_eq!(provider.records[0].expected_source_file_count, 14);
        assert_eq!(
            provider.records[0].expected_fingerprint,
            "6a271135c58e42df0f513eb73d704e39b42d799debc64b73475a2ae36bf5f9ce"
        );
        let unknown = provider.unknown_observation("Synthetic provider deadline.");
        assert_eq!(unknown.len(), 1);
        assert_eq!(unknown[0].meta.availability, Availability::Unknown);
        assert_eq!(unknown[0].meta.evidence, EvidenceLevel::Unknown);
        assert_eq!(
            unknown[0].meta.reason_category.as_deref(),
            Some("observation_incomplete")
        );
        assert_eq!(unknown[0].validation_state, "unknown");
    }

    #[test]
    fn registered_project_recomputes_the_exact_reviewed_manifest() {
        let provider = RegisteredProjectProvider::new(7).expect("registry should parse");
        let record = &provider.records[0];
        let root = canonical_root(Path::new(&record.root)).expect("reviewed root");
        let context = ProviderContext {
            cancellation: CancellationToken::default(),
            deadline: Instant::now() + Duration::from_secs(2),
        };
        let fingerprint =
            compute_source_fingerprint(&root, &context).expect("fingerprint should recompute");
        assert_eq!(fingerprint.digest, record.expected_fingerprint);
        assert_eq!(
            fingerprint.source_file_count,
            record.expected_source_file_count
        );
        let generated = read_small_file(&root.join(&record.fingerprint_file), 4_096)
            .expect("generated fingerprint should be readable");
        assert!(generated_fingerprint_matches(&generated, record));
        assert!(!generated_fingerprint_matches(
            &format!("{generated}return require(script.Parent.Unreviewed)\n"),
            record
        ));
        verify_package_tree_evidence(&root, &context)
            .expect("reviewed package tree should recompute");
        let observed = observe_project(record, 7, &context);
        assert_eq!(observed.meta.availability, Availability::Ready);
        assert_eq!(observed.meta.evidence, EvidenceLevel::Verified);
        assert_eq!(observed.fingerprint_state, "match");
    }

    #[test]
    fn package_tree_evidence_detects_content_drift() {
        let directory = std::env::temp_dir().join(format!(
            "rbx-control-package-tree-{}-{}",
            std::process::id(),
            now_ms()
        ));
        std::fs::create_dir_all(directory.join("config")).expect("create config directory");
        std::fs::create_dir_all(directory.join("DevPackages/Nested"))
            .expect("create package directory");
        std::fs::write(directory.join("wally.lock"), b"reviewed lock\n").expect("write lock");
        std::fs::write(directory.join("DevPackages/Entry.lua"), b"return 1\n")
            .expect("write package entry");
        std::fs::write(
            directory.join("DevPackages/Nested/Dependency.lua"),
            b"return 2\n",
        )
        .expect("write nested package entry");
        let root = std::fs::canonicalize(&directory).expect("canonical fixture");
        let context = ProviderContext {
            cancellation: CancellationToken::default(),
            deadline: Instant::now() + Duration::from_secs(2),
        };
        let (lock_sha256, _) =
            raw_file_hash(&root.join("wally.lock"), 1_024, &context).expect("hash lock");
        let tree = compute_package_tree_fingerprint(&root, &context).expect("hash package tree");
        std::fs::write(
            root.join("config/wally-package-tree.json"),
            serde_json::to_vec(&serde_json::json!({
                "schemaVersion": 1,
                "wallyVersion": "0.3.2",
                "lockSha256": lock_sha256,
                "fileCount": tree.file_count,
                "directoryCount": tree.directory_count,
                "totalBytes": tree.total_bytes,
                "treeSha256": tree.tree_sha256,
            }))
            .expect("serialize evidence"),
        )
        .expect("write evidence");
        assert_eq!(verify_package_tree_evidence(&root, &context), Ok(()));

        std::fs::write(directory.join("DevPackages/Entry.lua"), b"return 3\n")
            .expect("mutate package entry");
        assert_eq!(
            verify_package_tree_evidence(&root, &context),
            Err(FingerprintError::Mismatch)
        );
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn source_manifest_detects_content_mutation_and_required_file_removal() {
        let directory = std::env::temp_dir().join(format!(
            "rbx-control-fingerprint-{}-{}",
            std::process::id(),
            now_ms()
        ));
        for relative in FINGERPRINT_FIXED_INPUTS {
            let path = directory.join(relative);
            std::fs::create_dir_all(path.parent().expect("fixture parent"))
                .expect("create fixture parent");
            std::fs::write(path, format!("fixture:{relative}\r\n")).expect("write fixed input");
        }
        for (relative, content) in [
            ("src/main.luau", "return 1\r\n"),
            ("tests/main.spec.luau", "return true\n"),
        ] {
            let path = directory.join(relative);
            std::fs::create_dir_all(path.parent().expect("source parent"))
                .expect("create source parent");
            std::fs::write(path, content).expect("write source input");
        }
        let root = std::fs::canonicalize(&directory).expect("canonical fixture");
        let context = ProviderContext {
            cancellation: CancellationToken::default(),
            deadline: Instant::now() + Duration::from_secs(2),
        };
        let baseline = compute_source_fingerprint(&root, &context).expect("baseline fingerprint");
        assert_eq!(baseline.source_file_count, 9);

        std::fs::write(directory.join("src/main.luau"), "return 2\n").expect("mutate source input");
        let mutated = compute_source_fingerprint(&root, &context).expect("mutated fingerprint");
        assert_ne!(mutated.digest, baseline.digest);

        std::fs::remove_file(directory.join("selene.toml")).expect("remove required input");
        assert_eq!(
            compute_source_fingerprint(&root, &context),
            Err(FingerprintError::UnsafeOrMissing)
        );
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn toolchain_lock_selects_only_the_six_primary_tools() {
        let provider = LockedToolchainProvider::new().expect("toolchain lock should parse");
        assert_eq!(provider.tools.len(), 6);
        assert_eq!(
            provider
                .tools
                .iter()
                .map(|tool| tool.id.as_str())
                .collect::<Vec<_>>(),
            PRIMARY_TOOL_IDS
        );
    }

    #[test]
    fn bounded_file_reader_rejects_oversize_and_non_utf8_content() {
        let directory = std::env::temp_dir().join(format!(
            "rbx-control-small-file-{}-{}",
            std::process::id(),
            now_ms()
        ));
        std::fs::create_dir_all(&directory).expect("create test directory");
        let oversized = directory.join("oversized.txt");
        std::fs::write(&oversized, vec![b'x'; 33]).expect("write oversized file");
        assert!(read_small_file(&oversized, 32).is_err());
        let invalid_utf8 = directory.join("invalid.txt");
        std::fs::write(&invalid_utf8, [0xff, 0xfe]).expect("write invalid UTF-8");
        assert!(read_small_file(&invalid_utf8, 32).is_err());
        let valid = directory.join("valid.txt");
        std::fs::write(&valid, b"reviewed").expect("write valid file");
        assert_eq!(read_small_file(&valid, 32), Ok("reviewed".to_owned()));
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn name_only_studio_observations_are_unknown_and_never_control_eligible() {
        let summary = studio_summary_from_ids(vec![1234], 5, 7);
        assert_eq!(summary.sessions.len(), 1);
        assert_eq!(summary.sessions[0].ownership, OwnershipClass::Unknown);
        assert!(!summary.sessions[0].control_eligible);
        assert!(summary.selected.is_none());
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "the explicit table makes every acceptance scenario auditable"
    )]
    fn deterministic_provider_matrix_preserves_coherent_evidence_and_isolation() {
        let cases = [
            (
                MatrixScenario::Ready,
                Availability::Ready,
                Availability::Ready,
                Availability::Ready,
                Availability::Ready,
                Availability::Ready,
                false,
            ),
            (
                MatrixScenario::MissingProject,
                Availability::Unavailable,
                Availability::Ready,
                Availability::Ready,
                Availability::Ready,
                Availability::Ready,
                false,
            ),
            (
                MatrixScenario::InvalidProject,
                Availability::Degraded,
                Availability::Ready,
                Availability::Ready,
                Availability::Ready,
                Availability::Ready,
                false,
            ),
            (
                MatrixScenario::ToolVersionMismatch,
                Availability::Ready,
                Availability::Degraded,
                Availability::Ready,
                Availability::Ready,
                Availability::Ready,
                false,
            ),
            (
                MatrixScenario::NoStudio,
                Availability::Ready,
                Availability::Ready,
                Availability::Unavailable,
                Availability::Ready,
                Availability::Ready,
                false,
            ),
            (
                MatrixScenario::UserOwnedStudio,
                Availability::Ready,
                Availability::Ready,
                Availability::Degraded,
                Availability::Ready,
                Availability::Ready,
                false,
            ),
            (
                MatrixScenario::PhaseOwnedStudio,
                Availability::Ready,
                Availability::Ready,
                Availability::Ready,
                Availability::Ready,
                Availability::Ready,
                false,
            ),
            (
                MatrixScenario::PlayStudio,
                Availability::Ready,
                Availability::Ready,
                Availability::Degraded,
                Availability::Ready,
                Availability::Ready,
                false,
            ),
            (
                MatrixScenario::MismatchedStudio,
                Availability::Ready,
                Availability::Ready,
                Availability::Degraded,
                Availability::Ready,
                Availability::Ready,
                false,
            ),
            (
                MatrixScenario::RojoUnavailable,
                Availability::Ready,
                Availability::Ready,
                Availability::Ready,
                Availability::Unavailable,
                Availability::Ready,
                false,
            ),
            (
                MatrixScenario::RojoWrongProject,
                Availability::Ready,
                Availability::Ready,
                Availability::Ready,
                Availability::Degraded,
                Availability::Ready,
                false,
            ),
            (
                MatrixScenario::StudioMcpUnavailable,
                Availability::Ready,
                Availability::Ready,
                Availability::Ready,
                Availability::Ready,
                Availability::Unavailable,
                false,
            ),
            (
                MatrixScenario::StudioMcpDelayed,
                Availability::Ready,
                Availability::Ready,
                Availability::Ready,
                Availability::Ready,
                Availability::Unknown,
                true,
            ),
            (
                MatrixScenario::StudioMcpReadFailure,
                Availability::Ready,
                Availability::Ready,
                Availability::Ready,
                Availability::Ready,
                Availability::Unavailable,
                false,
            ),
            (
                MatrixScenario::ToolProviderPanic,
                Availability::Ready,
                Availability::Unknown,
                Availability::Ready,
                Availability::Ready,
                Availability::Ready,
                false,
            ),
            (
                MatrixScenario::ToolWorkerFailure,
                Availability::Ready,
                Availability::Ready,
                Availability::Ready,
                Availability::Ready,
                Availability::Ready,
                false,
            ),
        ];
        for (scenario, project, toolchain, studio, rojo, studio_mcp, timed_out) in cases {
            let providers = matrix_providers(scenario);
            let context = ProviderContext {
                cancellation: CancellationToken::default(),
                deadline: Instant::now()
                    + if matches!(scenario, MatrixScenario::StudioMcpDelayed) {
                        Duration::from_millis(5)
                    } else {
                        Duration::from_secs(1)
                    },
            };
            let mut progress = Vec::new();
            let bundle = providers.observe_all(context, |name, availability| {
                progress.push((name, availability));
            });
            assert_eq!(progress.len(), 5, "{scenario:?} must isolate all providers");
            assert_eq!(
                aggregate_project_availability(&bundle.projects),
                project,
                "{scenario:?}"
            );
            assert_eq!(
                bundle.toolchain.meta.availability, toolchain,
                "{scenario:?}"
            );
            assert_eq!(bundle.studio.meta.availability, studio, "{scenario:?}");
            assert_eq!(bundle.rojo.meta.availability, rojo, "{scenario:?}");
            assert_eq!(
                bundle.studio_mcp.meta.availability, studio_mcp,
                "{scenario:?}"
            );
            assert_eq!(bundle.timed_out, timed_out, "{scenario:?}");
            assert_eq!(
                bundle.failed,
                matches!(
                    scenario,
                    MatrixScenario::ToolProviderPanic | MatrixScenario::ToolWorkerFailure
                ),
                "{scenario:?} provider failure signal"
            );
            for evidence in [
                bundle.toolchain.meta.evidence,
                bundle.studio.meta.evidence,
                bundle.rojo.meta.evidence,
                bundle.studio_mcp.meta.evidence,
            ] {
                assert!(
                    evidence != EvidenceLevel::Unknown
                        || matches!(
                            scenario,
                            MatrixScenario::StudioMcpDelayed | MatrixScenario::ToolProviderPanic
                        ),
                    "{scenario:?} unexpectedly discarded evidence"
                );
            }
        }
    }

    #[test]
    fn deterministic_provider_cancellation_is_not_misreported_as_timeout() {
        let providers = matrix_providers(MatrixScenario::Cancelled);
        let cancellation = CancellationToken::default();
        cancellation.cancel();
        let context = ProviderContext {
            cancellation,
            deadline: Instant::now() + Duration::from_secs(1),
        };
        let bundle = providers.observe_all(context, |_, _| {});
        assert!(!bundle.timed_out);
        assert_eq!(bundle.projects.len(), 1);
        assert_eq!(bundle.projects[0].meta.availability, Availability::Unknown);
        assert_eq!(bundle.projects[0].validation_state, "unknown");
        assert_eq!(bundle.toolchain.meta.availability, Availability::Unknown);
        assert_eq!(bundle.studio.meta.availability, Availability::Unknown);
        assert_eq!(bundle.rojo.meta.availability, Availability::Unknown);
        assert_eq!(bundle.studio_mcp.meta.availability, Availability::Unknown);
    }

    #[test]
    fn initial_project_panic_is_caught_and_reported_as_provider_failure() {
        struct PanickingInitialProject;

        impl ProjectProvider for PanickingInitialProject {
            fn observe(&self, _: &ProviderContext) -> Vec<ProjectSummary> {
                panic!("synthetic initial project panic")
            }

            fn unknown_observation(&self, reason: &str) -> Vec<ProjectSummary> {
                vec![matrix_unknown_project(reason)]
            }
        }

        let providers = ProviderSet::from_providers(
            Arc::new(PanickingInitialProject),
            Arc::new(MatrixToolchainProvider(MatrixScenario::Ready)),
            Arc::new(MatrixStudioProvider(MatrixScenario::Ready)),
            Arc::new(MatrixRojoProvider(MatrixScenario::Ready)),
            Arc::new(MatrixStudioMcpProvider(MatrixScenario::Ready)),
        );
        let started = Instant::now();
        let bundle = providers.initial();
        assert!(started.elapsed() < Duration::from_secs(1));
        assert!(bundle.failed);
        assert!(!bundle.timed_out);
        assert_eq!(bundle.projects.len(), 1);
        assert_eq!(bundle.projects[0].meta.availability, Availability::Unknown);
    }

    #[test]
    fn noncooperative_provider_is_time_bounded_and_has_one_worker_slot() {
        use std::sync::atomic::AtomicUsize;

        struct CountingNoncooperativeProject(Arc<AtomicUsize>);

        impl ProjectProvider for CountingNoncooperativeProject {
            fn observe(&self, _: &ProviderContext) -> Vec<ProjectSummary> {
                self.0.fetch_add(1, Ordering::AcqRel);
                thread::sleep(Duration::from_millis(250));
                vec![matrix_project(Availability::Ready, "match")]
            }

            fn unknown_observation(&self, reason: &str) -> Vec<ProjectSummary> {
                vec![matrix_unknown_project(reason)]
            }
        }

        let calls = Arc::new(AtomicUsize::new(0));
        let providers = ProviderSet::from_providers(
            Arc::new(CountingNoncooperativeProject(Arc::clone(&calls))),
            Arc::new(MatrixToolchainProvider(MatrixScenario::Ready)),
            Arc::new(MatrixStudioProvider(MatrixScenario::Ready)),
            Arc::new(MatrixRojoProvider(MatrixScenario::Ready)),
            Arc::new(MatrixStudioMcpProvider(MatrixScenario::Ready)),
        );
        for _ in 0..3 {
            let started = Instant::now();
            let bundle = providers.observe_all(
                ProviderContext {
                    cancellation: CancellationToken::default(),
                    deadline: Instant::now() + Duration::from_millis(15),
                },
                |_, _| {},
            );
            assert!(bundle.timed_out);
            assert_eq!(bundle.projects.len(), 1);
            assert_eq!(bundle.projects[0].meta.availability, Availability::Unknown);
            assert!(started.elapsed() < Duration::from_millis(100));
        }
        assert_eq!(
            calls.load(Ordering::Acquire),
            1,
            "later refreshes must not spawn more workers while the provider is stuck"
        );
    }

    #[cfg(windows)]
    fn probe_test_context() -> ProviderContext {
        ProviderContext {
            cancellation: CancellationToken::default(),
            deadline: Instant::now() + Duration::from_secs(5),
        }
    }

    #[cfg(windows)]
    fn unique_probe_test_root(label: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "rbx-control-verified-probe-{label}-{}-{}",
            std::process::id(),
            now_ms()
        ));
        fs::create_dir(&root).expect("create unique probe test directory");
        root
    }

    #[cfg(windows)]
    #[test]
    fn verified_probe_stage_rejects_mismatch_and_cancellation_without_residue() {
        let root = unique_probe_test_root("rejection");
        let source = root.join("source.exe");
        fs::write(&source, b"synthetic executable bytes").expect("write synthetic source");
        let stage_path = root.join("rojo-probe.exe");

        let mismatch = stage_verified_tool_executable(
            &source,
            &root,
            "rojo-probe.exe",
            &"0".repeat(64),
            &probe_test_context(),
        );
        assert!(matches!(mismatch, Err("mismatch")));
        assert!(!stage_path.exists());

        let cancellation = CancellationToken::default();
        cancellation.cancel();
        let cancelled = stage_verified_tool_executable(
            &source,
            &root,
            "rojo-probe.exe",
            &"0".repeat(64),
            &ProviderContext {
                cancellation,
                deadline: Instant::now() + Duration::from_secs(5),
            },
        );
        assert!(matches!(cancelled, Err("cancelled")));
        assert!(!stage_path.exists());

        let oversized_source = root.join("oversized.exe");
        let oversized_file =
            File::create(&oversized_source).expect("create sparse oversized source");
        oversized_file
            .set_len(TOOL_EXECUTABLE_MAX_BYTES + 1)
            .expect("size sparse oversized source");
        drop(oversized_file);
        let oversized = stage_verified_tool_executable(
            &oversized_source,
            &root,
            "rojo-probe.exe",
            &"0".repeat(64),
            &probe_test_context(),
        );
        assert!(matches!(oversized, Err("oversized")));
        assert!(!stage_path.exists());

        fs::remove_file(&oversized_source).expect("remove sparse oversized source");
        fs::remove_file(&source).expect("remove synthetic source");
        fs::remove_dir(&root).expect("remove empty probe test directory");
    }

    #[cfg(windows)]
    #[test]
    fn verified_probe_copy_writer_denies_competing_opens() {
        let root = unique_probe_test_root("exclusive-writer");
        let stage_path = root.join("stylua-probe.exe");
        let writer = create_exclusive_probe_writer(&stage_path).expect("create exclusive writer");

        assert!(File::open(&stage_path).is_err());
        assert!(OpenOptions::new().write(true).open(&stage_path).is_err());
        assert!(fs::remove_file(&stage_path).is_err());
        assert!(fs::rename(&stage_path, root.join("moved.exe")).is_err());

        drop(writer);
        fs::remove_file(&stage_path).expect("remove unlocked staged file");
        fs::remove_dir(&root).expect("remove empty probe test directory");
    }

    #[cfg(windows)]
    #[test]
    fn verified_probe_stage_replaces_stale_file_and_isolated_bytes_are_immutable() {
        let root = unique_probe_test_root("isolation");
        let source = root.join("source.exe");
        let original = b"reviewed executable bytes";
        fs::write(&source, original).expect("write synthetic source");
        let stage_path = root.join("wally-probe.exe");
        fs::write(&stage_path, b"stale bytes").expect("write stale staged file");
        let expected_hash = digest_reader(Cursor::new(original)).expect("hash source bytes");

        let staged = stage_verified_tool_executable(
            &source,
            &root,
            "wally-probe.exe",
            &expected_hash,
            &probe_test_context(),
        )
        .expect("stage reviewed bytes");
        assert_eq!(
            fs::read(staged.path()).expect("read staged bytes"),
            original
        );

        fs::write(&source, b"mutated original after staging").expect("mutate original source");
        assert_eq!(
            fs::read(staged.path()).expect("read locked staged bytes"),
            original,
            "later source changes must not affect the executable selected for launch"
        );
        drop(staged);
        assert!(!stage_path.exists());

        fs::remove_file(&source).expect("remove synthetic source");
        fs::remove_dir(&root).expect("remove empty probe test directory");
    }

    #[cfg(windows)]
    #[test]
    fn verified_probe_lock_blocks_replacement_and_still_allows_process_launch() {
        let root = unique_probe_test_root("launch");
        let command = std::env::var_os("ComSpec")
            .map(PathBuf::from)
            .expect("ComSpec is available on Windows");
        let command = fs::canonicalize(command).expect("canonicalize command processor");
        let mut command_file = File::open(&command).expect("open command processor");
        let expected_hash = digest_reader(&mut command_file).expect("hash command processor");
        let staged = stage_verified_tool_executable(
            &command,
            &root,
            "command-probe.exe",
            &expected_hash,
            &probe_test_context(),
        )
        .expect("stage and lock command processor");
        let stage_path = staged.path().to_path_buf();

        assert!(OpenOptions::new().write(true).open(&stage_path).is_err());
        assert!(fs::remove_file(&stage_path).is_err());
        assert!(fs::rename(&stage_path, root.join("moved.exe")).is_err());

        let arguments = ["/d", "/c", "exit", "0"]
            .into_iter()
            .map(OsString::from)
            .collect::<Vec<_>>();
        let outcome = run_bounded_process(
            staged.path(),
            &arguments,
            &ProcessLimits {
                timeout: Duration::from_secs(2),
                maximum_output_bytes: 4_096,
                cancellation: None,
            },
        );
        assert!(matches!(
            outcome,
            ProcessOutcome::Completed { success: true, .. }
        ));

        drop(staged);
        assert!(!stage_path.exists());
        fs::remove_dir(&root).expect("remove empty probe test directory");
    }

    #[cfg(windows)]
    #[test]
    fn verified_probe_stage_fails_closed_when_stale_path_is_locked() {
        let root = unique_probe_test_root("locked-stale");
        let source = root.join("source.exe");
        fs::write(&source, b"reviewed executable bytes").expect("write synthetic source");
        let expected_hash =
            digest_reader(Cursor::new(b"reviewed executable bytes")).expect("hash source bytes");
        let stage_path = root.join("selene-probe.exe");
        fs::write(&stage_path, b"locked stale bytes").expect("write stale staged file");
        let retained = open_retained_probe(&stage_path).expect("lock stale staged file");

        let result = stage_verified_tool_executable(
            &source,
            &root,
            "selene-probe.exe",
            &expected_hash,
            &probe_test_context(),
        );
        assert!(matches!(result, Err("unavailable")));
        assert_eq!(
            fs::read(&stage_path).expect("read locked stale bytes"),
            b"locked stale bytes"
        );

        drop(retained);
        fs::remove_file(&stage_path).expect("remove unlocked stale stage");
        fs::remove_file(&source).expect("remove synthetic source");
        fs::remove_dir(&root).expect("remove empty probe test directory");
    }

    #[cfg(windows)]
    #[test]
    fn verified_probe_cleanup_failure_is_reported_and_retains_residue() {
        let root = unique_probe_test_root("cleanup-failure");
        let source = root.join("source.exe");
        let original = b"reviewed executable bytes";
        fs::write(&source, original).expect("write synthetic source");
        let expected_hash = digest_reader(Cursor::new(original)).expect("hash source bytes");
        let stage_path = root.join("luau-probe.exe");
        let staged = stage_verified_tool_executable(
            &source,
            &root,
            "luau-probe.exe",
            &expected_hash,
            &probe_test_context(),
        )
        .expect("stage reviewed bytes");
        let blocker = open_retained_probe(staged.path()).expect("open cleanup blocker");

        assert_eq!(staged.cleanup(), Err(()));
        assert!(stage_path.exists());

        drop(blocker);
        fs::remove_file(&stage_path).expect("remove residue after releasing blocker");
        fs::remove_file(&source).expect("remove synthetic source");
        fs::remove_dir(&root).expect("remove empty probe test directory");
    }

    #[cfg(windows)]
    #[test]
    fn verified_probe_root_is_canonical_user_local_app_data_without_reparse_components() {
        let root = verified_probe_root().expect("resolve verified probe root");
        let local_app_data = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .expect("LOCALAPPDATA is available");
        let canonical_local_app_data = canonical_root(&local_app_data).expect("canonical app data");
        assert!(root.starts_with(&canonical_local_app_data));

        let mut current = canonical_local_app_data;
        for component in VERIFIED_PROBE_ROOT_COMPONENTS {
            current.push(component);
            let metadata = fs::symlink_metadata(&current).expect("inspect probe root component");
            assert!(metadata.is_dir());
            assert!(!metadata.file_type().is_symlink());
            assert!(!metadata_is_reparse_point(&metadata));
            current = fs::canonicalize(&current).expect("canonicalize probe root component");
        }
        assert_eq!(current, root);
    }
}
