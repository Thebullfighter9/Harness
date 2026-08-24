use std::{
    collections::HashSet,
    io::{self, BufRead, Write},
    process::ExitCode,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

use serde::Serialize;
use serde_json::{Value, json};

use crate::bounded_process::wait_for_bounded_processes;

use super::{
    activity::ActivityStore,
    context::{
        ContextService, DocumentGetParams, EntityGetParams, ResolveParams, RoutesParams,
        SearchParams, SourceStatusParams,
    },
    model::{
        ActiveRefresh, ActivityCategory, ActivitySeverity, Availability, EvidenceLevel, HostHealth,
        HostSnapshot, ObservationMeta, PublicWarning, RefreshOutcome, RefreshState,
        SnapshotTimestamps, TerminalRefresh,
    },
    protocol::{
        ACTIVITY_PAGE_SIZE, ActivityListParams, CancelRequestParams, EmptyParams, InitializeParams,
        MAX_IN_FLIGHT_REQUESTS, MAX_SAFE_REQUEST_ID, NOTIFICATION_LINE_BYTES, PROTOCOL_VERSION,
        ProtocolDefinition, ProtocolLimits, PublicError, REFRESH_TIMEOUT_MS, REQUEST_LINE_BYTES,
        REQUEST_TIMEOUT_MS, RESPONSE_LINE_BYTES, RefreshCancelParams, RefreshStartParams,
        RequestEnvelope, SERVER_NAME, SERVER_VERSION, StudioTokenParams, TokenParams,
        bounded_public_text, notification_params, now_ms, opaque_token, parse_params,
        parse_required_params, protocol_definition, protocol_fingerprint, protocol_fingerprint_for,
        success_response, validate_json_bounds,
    },
    providers::{
        CancellationToken, ObservationBundle, ProviderContext, ProviderSet,
        aggregate_project_availability,
    },
    refresh::RefreshLifecycle,
};

const PROVIDER_COUNT: usize = 5;
const REFRESH_JOIN_TIMEOUT: Duration = Duration::from_millis(1_000);
const PROCESS_SHUTDOWN_TIMEOUT: Duration = Duration::from_millis(2_500);

pub fn run_stdio_with_providers(providers: ProviderSet, session_seed: u64) -> ExitCode {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let reader = io::BufReader::new(stdin);
    let writer = io::BufWriter::new(stdout);
    let mut session = HostSession::new(providers, session_seed, writer);
    match session.serve(reader) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!(
                "{}",
                bounded_public_text(&format!("RBX Control host stopped: {error}"), 512)
            );
            ExitCode::from(1)
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ReadLine {
    Eof,
    Line,
    TooLarge,
}

enum InputEvent {
    Eof,
    Line(Vec<u8>),
    TooLarge,
    Failed(io::Error),
}

fn spawn_input_reader(mut reader: impl BufRead + Send + 'static) -> mpsc::Receiver<InputEvent> {
    let (sender, receiver) = mpsc::sync_channel(2);
    thread::spawn(move || {
        let mut line = Vec::with_capacity(8 * 1024);
        loop {
            let event = match read_bounded_line(&mut reader, &mut line, REQUEST_LINE_BYTES) {
                Ok(ReadLine::Eof) => InputEvent::Eof,
                Ok(ReadLine::Line) => InputEvent::Line(line.clone()),
                Ok(ReadLine::TooLarge) => InputEvent::TooLarge,
                Err(error) => InputEvent::Failed(error),
            };
            let terminal = matches!(event, InputEvent::Eof | InputEvent::Failed(_));
            if sender.send(event).is_err() || terminal {
                break;
            }
        }
    });
    receiver
}

fn read_bounded_line(
    reader: &mut impl BufRead,
    output: &mut Vec<u8>,
    maximum_bytes: usize,
) -> io::Result<ReadLine> {
    output.clear();
    let mut oversized = false;
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return Ok(if output.is_empty() && !oversized {
                ReadLine::Eof
            } else if oversized {
                ReadLine::TooLarge
            } else {
                ReadLine::Line
            });
        }
        let newline = available.iter().position(|byte| *byte == b'\n');
        let consumed = newline.map_or(available.len(), |index| index + 1);
        let payload = newline.map_or(available, |index| &available[..index]);
        if !oversized && output.len().saturating_add(payload.len()) <= maximum_bytes {
            output.extend_from_slice(payload);
        } else {
            oversized = true;
            output.clear();
        }
        reader.consume(consumed);
        if newline.is_some() {
            if output.last() == Some(&b'\r') {
                output.pop();
            }
            return Ok(if oversized {
                ReadLine::TooLarge
            } else {
                ReadLine::Line
            });
        }
    }
}

struct ProtocolWriter<W> {
    writer: Mutex<W>,
    session_nonce: String,
    sequence: AtomicU64,
    failed: AtomicBool,
}

impl<W> ProtocolWriter<W>
where
    W: Write,
{
    fn new(writer: W, session_nonce: String) -> Self {
        Self {
            writer: Mutex::new(writer),
            session_nonce,
            sequence: AtomicU64::new(1),
            failed: AtomicBool::new(false),
        }
    }

    fn response(&self, value: &Value) -> io::Result<()> {
        self.write_value(value, RESPONSE_LINE_BYTES)
    }

    fn notification(&self, method: &'static str, fields: Vec<(String, Value)>) {
        if self.write_notification(method, fields).is_err() {
            self.failed.store(true, Ordering::Release);
        }
    }

    fn write_notification(
        &self,
        method: &'static str,
        fields: Vec<(String, Value)>,
    ) -> io::Result<()> {
        let mut writer = self
            .writer
            .lock()
            .map_err(|_| io::Error::other("protocol writer lock was poisoned"))?;
        let sequence = self.sequence.fetch_add(1, Ordering::AcqRel);
        let params = notification_params(&self.session_nonce, sequence, now_ms(), fields);
        let value = json!({ "jsonrpc": "2.0", "method": method, "params": params });
        Self::write_value_locked(&mut *writer, &value, NOTIFICATION_LINE_BYTES)
    }

    fn write_value(&self, value: &Value, maximum_bytes: usize) -> io::Result<()> {
        let mut writer = self
            .writer
            .lock()
            .map_err(|_| io::Error::other("protocol writer lock was poisoned"))?;
        Self::write_value_locked(&mut *writer, value, maximum_bytes)
    }

    fn write_value_locked(writer: &mut W, value: &Value, maximum_bytes: usize) -> io::Result<()> {
        let bytes = serde_json::to_vec(value)
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
        if bytes.len().saturating_add(1) > maximum_bytes {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "protocol output exceeded its line limit",
            ));
        }
        writer.write_all(&bytes)?;
        writer.write_all(b"\n")?;
        writer.flush()
    }
}

struct Admission {
    active: Option<(u64, CancellationToken, Instant)>,
}

impl Admission {
    fn new() -> Self {
        Self { active: None }
    }

    fn admit(&mut self, request_id: u64) -> Result<CancellationToken, PublicError> {
        if self.active.is_some() || MAX_IN_FLIGHT_REQUESTS == 0 {
            return Err(PublicError::new(
                -32002,
                "RBX_HOST_TOO_MANY_REQUESTS",
                "capacity",
                "The host is already processing its maximum number of requests.",
                true,
            ));
        }
        let cancellation = CancellationToken::default();
        self.active = Some((request_id, cancellation.clone(), Instant::now()));
        Ok(cancellation)
    }

    fn cancel(&self, request_id: u64) -> bool {
        self.active
            .as_ref()
            .filter(|(id, _, _)| *id == request_id)
            .is_some_and(|(_, cancellation, _)| {
                cancellation.cancel();
                true
            })
    }

    fn complete(&mut self, request_id: u64) -> Option<Duration> {
        let (active_id, _, started) = self.active.take()?;
        if active_id != request_id {
            return None;
        }
        Some(started.elapsed())
    }

    fn active_id(&self) -> Option<u64> {
        self.active.as_ref().map(|(id, _, _)| *id)
    }

    fn elapsed(&self) -> Option<Duration> {
        self.active
            .as_ref()
            .map(|(_, _, started)| started.elapsed())
    }
}

struct RuntimeState {
    started: Instant,
    snapshot: HostSnapshot,
    activity: ActivityStore,
    refresh: Option<RefreshLifecycle>,
    last_refresh: Option<TerminalRefresh>,
    last_successful_refresh_at_ms: Option<u64>,
    last_failure_category: Option<String>,
    shutdown_pending: bool,
    next_snapshot_id: u64,
    next_operation_id: u64,
    session_seed: u64,
    protocol_version: String,
    protocol_fingerprint: String,
}

impl RuntimeState {
    fn new(initial: ObservationBundle, session_seed: u64) -> Self {
        let captured = now_ms();
        let mut activity = ActivityStore::new(session_seed);
        activity.push(
            captured,
            ActivityCategory::Host,
            ActivitySeverity::Info,
            "Roblox control service started in read-only mode.",
            None,
            None,
        );
        let host = placeholder_health(captured);
        let mut state = Self {
            started: Instant::now(),
            snapshot: HostSnapshot {
                snapshot_token: opaque_token("snp", session_seed, "1"),
                overall: Availability::Unknown,
                host,
                selected_project: initial.projects.first().cloned(),
                projects: initial.projects,
                toolchain: initial.toolchain,
                studio: initial.studio,
                rojo: initial.rojo,
                studio_mcp: initial.studio_mcp,
                warnings: Vec::new(),
                activity: activity.summary(),
                active_refresh: None,
                last_refresh: None,
                timestamps: SnapshotTimestamps {
                    captured_at_ms: captured,
                    data_age_ms: 0,
                },
                provider_timed_out: initial.timed_out,
            },
            activity,
            refresh: None,
            last_refresh: None,
            last_successful_refresh_at_ms: None,
            last_failure_category: None,
            shutdown_pending: false,
            next_snapshot_id: 2,
            next_operation_id: 1,
            session_seed,
            protocol_version: PROTOCOL_VERSION.to_owned(),
            protocol_fingerprint: protocol_fingerprint(),
        };
        state.reconcile_snapshot_metadata();
        state
    }

    fn health(&self) -> HostHealth {
        HostHealth {
            meta: ObservationMeta {
                availability: if self.shutdown_pending {
                    Availability::Degraded
                } else {
                    Availability::Ready
                },
                evidence: EvidenceLevel::Verified,
                checked_at_ms: now_ms(),
                reason_category: self.shutdown_pending.then(|| "shutdown_pending".to_owned()),
                reason: self
                    .shutdown_pending
                    .then(|| "The host is shutting down.".to_owned()),
            },
            status: if self.shutdown_pending {
                "shutting_down"
            } else {
                "ready"
            }
            .to_owned(),
            protocol_version: self.protocol_version.clone(),
            protocol_fingerprint: self.protocol_fingerprint.clone(),
            build_version: SERVER_VERSION.to_owned(),
            uptime_ms: self.started.elapsed().as_millis().min(86_400_000) as u64,
            last_successful_refresh_at_ms: self.last_successful_refresh_at_ms,
            last_failure_category: self.last_failure_category.clone(),
            refresh_active: self.refresh.is_some(),
            shutdown_pending: self.shutdown_pending,
        }
    }

    fn snapshot_view(&self) -> HostSnapshot {
        let now = now_ms();
        let mut snapshot = self.snapshot.clone();
        snapshot.host = self.health();
        snapshot.activity = self.activity.summary();
        snapshot.active_refresh = self
            .refresh
            .as_ref()
            .and_then(RefreshLifecycle::active_view);
        snapshot.last_refresh.clone_from(&self.last_refresh);
        snapshot.timestamps.data_age_ms = now
            .saturating_sub(snapshot.timestamps.captured_at_ms)
            .min(86_400_000);
        snapshot
    }

    fn set_protocol(&mut self, definition: &ProtocolDefinition) {
        definition.version.clone_into(&mut self.protocol_version);
        self.protocol_fingerprint = protocol_fingerprint_for(definition);
        self.snapshot.host = self.health();
    }

    fn allocate_operation(&mut self, deadline_ms: u64) -> ActiveRefresh {
        let started = now_ms();
        let token = opaque_token("op", self.session_seed, &self.next_operation_id.to_string());
        self.next_operation_id = self.next_operation_id.saturating_add(1);
        let lifecycle =
            RefreshLifecycle::queued(token, started, started.saturating_add(deadline_ms));
        let view = lifecycle.active_view().expect("a queued refresh is active");
        self.refresh = Some(lifecycle);
        view
    }

    fn replace_observations(&mut self, observations: ObservationBundle) -> String {
        let captured = now_ms();
        self.snapshot.projects = observations.projects;
        self.snapshot.selected_project = self.snapshot.projects.first().cloned();
        self.snapshot.toolchain = observations.toolchain;
        self.snapshot.studio = observations.studio;
        self.snapshot.rojo = observations.rojo;
        self.snapshot.studio_mcp = observations.studio_mcp;
        self.snapshot.provider_timed_out = observations.timed_out;
        self.snapshot.snapshot_token =
            opaque_token("snp", self.session_seed, &self.next_snapshot_id.to_string());
        self.next_snapshot_id = self.next_snapshot_id.saturating_add(1);
        self.snapshot.timestamps = SnapshotTimestamps {
            captured_at_ms: captured,
            data_age_ms: 0,
        };
        self.reconcile_snapshot_metadata();
        self.snapshot.snapshot_token.clone()
    }

    fn reconcile_snapshot_metadata(&mut self) {
        self.snapshot.overall = aggregate_overall(&self.snapshot);
        let mut warnings = Vec::new();
        push_warning(
            &mut warnings,
            "RBX_PROJECT_UNAVAILABLE",
            self.snapshot.selected_project.as_ref().and_then(|project| {
                (project.meta.availability != Availability::Ready)
                    .then(|| project.meta.reason.clone())
                    .flatten()
            }),
            self.snapshot
                .selected_project
                .as_ref()
                .map_or(EvidenceLevel::Unknown, |project| project.meta.evidence),
        );
        push_warning(
            &mut warnings,
            "RBX_TOOLCHAIN_UNAVAILABLE",
            (self.snapshot.toolchain.meta.availability != Availability::Ready)
                .then(|| self.snapshot.toolchain.meta.reason.clone())
                .flatten(),
            self.snapshot.toolchain.meta.evidence,
        );
        push_warning(
            &mut warnings,
            "RBX_STUDIO_OWNERSHIP_UNPROVEN",
            (self.snapshot.studio.meta.availability != Availability::Ready)
                .then(|| self.snapshot.studio.meta.reason.clone())
                .flatten(),
            self.snapshot.studio.meta.evidence,
        );
        push_warning(
            &mut warnings,
            "RBX_ROJO_UNAVAILABLE",
            (self.snapshot.rojo.meta.availability != Availability::Ready)
                .then(|| self.snapshot.rojo.meta.reason.clone())
                .flatten(),
            self.snapshot.rojo.meta.evidence,
        );
        push_warning(
            &mut warnings,
            "RBX_STUDIO_MCP_UNAVAILABLE",
            (self.snapshot.studio_mcp.meta.availability != Availability::Ready)
                .then(|| self.snapshot.studio_mcp.meta.reason.clone())
                .flatten(),
            self.snapshot.studio_mcp.meta.evidence,
        );
        if self.snapshot.provider_timed_out {
            push_warning(
                &mut warnings,
                "RBX_HOST_TIMEOUT",
                Some("One or more observation providers exceeded the refresh deadline.".to_owned()),
                EvidenceLevel::Verified,
            );
        }
        self.snapshot.warnings = warnings;
    }
}

fn placeholder_health(checked: u64) -> HostHealth {
    HostHealth {
        meta: ObservationMeta {
            availability: Availability::Ready,
            evidence: EvidenceLevel::Verified,
            checked_at_ms: checked,
            reason_category: None,
            reason: None,
        },
        status: "ready".to_owned(),
        protocol_version: PROTOCOL_VERSION.to_owned(),
        protocol_fingerprint: protocol_fingerprint(),
        build_version: SERVER_VERSION.to_owned(),
        uptime_ms: 0,
        last_successful_refresh_at_ms: None,
        last_failure_category: None,
        refresh_active: false,
        shutdown_pending: false,
    }
}

fn aggregate_overall(snapshot: &HostSnapshot) -> Availability {
    if snapshot.projects.is_empty() {
        return Availability::Unavailable;
    }
    let project = aggregate_project_availability(&snapshot.projects);
    if project == Availability::Ready
        && snapshot.toolchain.meta.availability == Availability::Ready
        && snapshot.studio.meta.availability == Availability::Ready
        && snapshot.rojo.meta.availability == Availability::Ready
        && snapshot.studio_mcp.meta.availability == Availability::Ready
    {
        Availability::Ready
    } else if project == Availability::Unavailable {
        Availability::Unavailable
    } else {
        Availability::Degraded
    }
}

struct ProviderStatusTransition {
    method: &'static str,
    provider: &'static str,
    previous: Availability,
    current: Availability,
    reason: Option<String>,
}

fn provider_status_transitions(
    snapshot: &HostSnapshot,
    observations: &ObservationBundle,
) -> Vec<ProviderStatusTransition> {
    let next_project = aggregate_project_availability(&observations.projects);
    let project_reason = observations
        .projects
        .iter()
        .find_map(|project| project.meta.reason.clone());
    [
        (
            "project",
            aggregate_project_availability(&snapshot.projects),
            next_project,
            project_reason,
        ),
        (
            "toolchain",
            snapshot.toolchain.meta.availability,
            observations.toolchain.meta.availability,
            observations.toolchain.meta.reason.clone(),
        ),
        (
            "studio",
            snapshot.studio.meta.availability,
            observations.studio.meta.availability,
            observations.studio.meta.reason.clone(),
        ),
        (
            "rojo",
            snapshot.rojo.meta.availability,
            observations.rojo.meta.availability,
            observations.rojo.meta.reason.clone(),
        ),
        (
            "studioMcp",
            snapshot.studio_mcp.meta.availability,
            observations.studio_mcp.meta.availability,
            observations.studio_mcp.meta.reason.clone(),
        ),
    ]
    .into_iter()
    .filter_map(|(provider, previous, current, reason)| {
        (previous != current).then_some(ProviderStatusTransition {
            method: if current == Availability::Ready {
                "provider/recovered"
            } else {
                "provider/degraded"
            },
            provider,
            previous,
            current,
            reason,
        })
    })
    .collect()
}

fn push_warning(
    warnings: &mut Vec<PublicWarning>,
    code: &str,
    message: Option<String>,
    evidence: EvidenceLevel,
) {
    if let Some(message) = message {
        warnings.push(PublicWarning {
            code: code.to_owned(),
            message: bounded_public_text(&message, 512),
            evidence,
        });
    }
}

enum PostAction {
    None,
    Initialized,
    StartRefresh { deadline_ms: u64 },
    CancelRefresh { operation_token: String },
    Shutdown,
}

struct DispatchResult {
    result: Value,
    action: PostAction,
}

struct CommittedDispatch {
    result: Value,
    after_response: Option<ActiveRefresh>,
}

struct RequestCompletion {
    request_id: u64,
    result: Result<DispatchResult, PublicError>,
}

pub(crate) struct HostSession<W>
where
    W: Write + Send + 'static,
{
    providers: ProviderSet,
    context: Option<Arc<ContextService>>,
    session_seed: u64,
    state: Arc<Mutex<RuntimeState>>,
    writer: Arc<ProtocolWriter<W>>,
    initialized: bool,
    protocol: Option<&'static ProtocolDefinition>,
    last_request_id: u64,
    admission: Admission,
    request_worker_id: Option<u64>,
    request_sender: mpsc::SyncSender<RequestCompletion>,
    request_receiver: mpsc::Receiver<RequestCompletion>,
    request_delay: Option<Duration>,
    refresh_handle: Option<JoinHandle<()>>,
    shutdown_requested: bool,
}

impl<W> HostSession<W>
where
    W: Write + Send + 'static,
{
    pub(crate) fn new(providers: ProviderSet, session_seed: u64, writer: W) -> Self {
        let session_nonce = opaque_token("ses", session_seed, "host-session");
        let initial = providers.initial();
        let request_delay = providers.request_delay();
        let (request_sender, request_receiver) = mpsc::sync_channel(1);
        Self {
            providers,
            context: None,
            session_seed,
            state: Arc::new(Mutex::new(RuntimeState::new(initial, session_seed))),
            writer: Arc::new(ProtocolWriter::new(writer, session_nonce)),
            initialized: false,
            protocol: None,
            last_request_id: 0,
            admission: Admission::new(),
            request_worker_id: None,
            request_sender,
            request_receiver,
            request_delay,
            refresh_handle: None,
            shutdown_requested: false,
        }
    }

    pub(crate) fn serve(&mut self, reader: impl BufRead + Send + 'static) -> io::Result<()> {
        let input = spawn_input_reader(reader);
        let mut input_closed = false;
        let mut input_error = None;
        loop {
            self.reap_refresh();
            self.drain_request_completions()?;
            self.enforce_request_deadline()?;
            if self.shutdown_requested || self.writer.failed.load(Ordering::Acquire) {
                break;
            }
            if input_closed && self.admission.active_id().is_none() {
                break;
            }
            match input.recv_timeout(Duration::from_millis(10)) {
                Ok(InputEvent::Eof) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                    input_closed = true;
                }
                Ok(InputEvent::TooLarge) => {
                    let error = PublicError::new(
                        -32003,
                        "RBX_HOST_REQUEST_TOO_LARGE",
                        "validation",
                        "The request line exceeds the host protocol limit.",
                        false,
                    );
                    self.writer.response(&error.response(Value::Null))?;
                }
                Ok(InputEvent::Line(line)) => self.handle_line(&line)?,
                Ok(InputEvent::Failed(error)) => {
                    input_error = Some(error);
                    input_closed = true;
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
        }
        self.cancel_active_request(false)?;
        self.cancel_refresh();
        self.join_refresh();
        if !wait_for_bounded_processes(PROCESS_SHUTDOWN_TIMEOUT) {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "bounded provider processes did not stop before host shutdown",
            ));
        }
        input_error.map_or(Ok(()), Err)
    }

    #[expect(
        clippy::too_many_lines,
        reason = "the trust-boundary parser keeps request validation and admission ordering explicit"
    )]
    fn handle_line(&mut self, line: &[u8]) -> io::Result<()> {
        let Ok(value) = serde_json::from_slice::<Value>(line) else {
            let error = PublicError::new(
                -32700,
                "RBX_HOST_PARSE_ERROR",
                "validation",
                "The host received malformed JSON.",
                false,
            );
            return self.writer.response(&error.response(Value::Null));
        };
        if let Err(error) = validate_json_bounds(&value) {
            return self.writer.response(&error.response(Value::Null));
        }
        if value.get("id").is_none() {
            return self.handle_client_notification(&value);
        }
        let raw_id = value.get("id").cloned().unwrap_or(Value::Null);
        let request: RequestEnvelope = match serde_json::from_value(value) {
            Ok(request) => request,
            Err(_) => {
                return self.writer.response(
                    &PublicError::invalid_request("The JSON-RPC request envelope is invalid.")
                        .response(raw_id),
                );
            }
        };
        let request_id = match request.request_id() {
            Ok(id) => id,
            Err(error) => return self.writer.response(&error.response(raw_id)),
        };
        if request.jsonrpc != "2.0" {
            return self.writer.response(
                &PublicError::invalid_request("jsonrpc must be exactly 2.0.")
                    .response(Value::from(request_id)),
            );
        }
        if request_id <= self.last_request_id {
            let error = PublicError::new(
                -32004,
                "RBX_HOST_DUPLICATE_REQUEST_ID",
                "validation",
                "Request IDs must be unique and strictly increasing within a host session.",
                false,
            );
            return self
                .writer
                .response(&error.response(Value::from(request_id)));
        }
        self.last_request_id = request_id;
        if request.method == "initialize" {
            return self.handle_initialize(request_id, request.params);
        }
        if !self.initialized {
            return self
                .writer
                .response(&PublicError::not_initialized().response(Value::from(request_id)));
        }
        if request.method == "shutdown" {
            let _: EmptyParams = match parse_params(request.params) {
                Ok(params) => params,
                Err(error) => {
                    return self
                        .writer
                        .response(&error.response(Value::from(request_id)));
                }
            };
            self.cancel_active_request(true)?;
            self.writer
                .response(&success_response(request_id, json!({ "accepted": true })))?;
            self.apply_action(&PostAction::Shutdown);
            return Ok(());
        }
        if self.request_worker_id.is_some() {
            let error = PublicError::new(
                -32002,
                "RBX_HOST_TOO_MANY_REQUESTS",
                "capacity",
                "The host is already processing its maximum number of requests.",
                true,
            );
            return self
                .writer
                .response(&error.response(Value::from(request_id)));
        }
        let request_cancellation = match self.admission.admit(request_id) {
            Ok(cancellation) => cancellation,
            Err(error) => {
                return self
                    .writer
                    .response(&error.response(Value::from(request_id)));
            }
        };
        self.request_worker_id = Some(request_id);
        let sender = self.request_sender.clone();
        let state = Arc::clone(&self.state);
        let context = self.context.clone();
        let protocol = self
            .protocol
            .expect("initialized sessions always have a negotiated protocol");
        let request_deadline = Instant::now() + Duration::from_millis(REQUEST_TIMEOUT_MS);
        let request_delay = self.request_delay;
        let delayed_test_request = request.method == "refresh/start";
        thread::spawn(move || {
            if delayed_test_request && let Some(delay) = request_delay {
                thread::sleep(delay);
            }
            let result = if request_cancellation.is_cancelled() {
                Err(cancelled_request())
            } else {
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    Self::dispatch_request(
                        &state,
                        context.as_deref(),
                        protocol,
                        request.method.as_str(),
                        request.params,
                        &request_cancellation,
                        request_deadline,
                    )
                }))
                .unwrap_or_else(|_| {
                    Err(PublicError::new(
                        -32603,
                        "RBX_HOST_INTERNAL",
                        "internal",
                        "The host request worker failed.",
                        false,
                    ))
                })
            };
            let _ = sender.send(RequestCompletion { request_id, result });
        });
        Ok(())
    }

    fn drain_request_completions(&mut self) -> io::Result<()> {
        while let Ok(completion) = self.request_receiver.try_recv() {
            if self.request_worker_id == Some(completion.request_id) {
                self.request_worker_id = None;
            }
            if self.admission.active_id() != Some(completion.request_id) {
                continue;
            }
            let elapsed = self
                .admission
                .complete(completion.request_id)
                .unwrap_or_default();
            if elapsed >= Duration::from_millis(REQUEST_TIMEOUT_MS) {
                self.writer
                    .response(&request_timeout().response(Value::from(completion.request_id)))?;
                continue;
            }
            match completion.result {
                Ok(dispatched) => match self.commit_dispatch(dispatched) {
                    Ok(committed) => {
                        self.writer
                            .response(&success_response(completion.request_id, committed.result))?;
                        if let Some(active) = committed.after_response {
                            self.spawn_refresh(active);
                        }
                    }
                    Err(error) => self
                        .writer
                        .response(&error.response(Value::from(completion.request_id)))?,
                },
                Err(error) => self
                    .writer
                    .response(&error.response(Value::from(completion.request_id)))?,
            }
        }
        Ok(())
    }

    fn enforce_request_deadline(&mut self) -> io::Result<()> {
        if self
            .admission
            .elapsed()
            .is_some_and(|elapsed| elapsed >= Duration::from_millis(REQUEST_TIMEOUT_MS))
            && let Some(request_id) = self.admission.active_id()
        {
            let _ = self.admission.cancel(request_id);
            let _ = self.admission.complete(request_id);
            self.writer
                .response(&request_timeout().response(Value::from(request_id)))?;
        }
        Ok(())
    }

    fn cancel_active_request(&mut self, emit_response: bool) -> io::Result<()> {
        if let Some(request_id) = self.admission.active_id() {
            let _ = self.admission.cancel(request_id);
            let _ = self.admission.complete(request_id);
            if emit_response {
                self.writer
                    .response(&cancelled_request().response(Value::from(request_id)))?;
            }
        }
        Ok(())
    }

    fn commit_dispatch(
        &mut self,
        dispatched: DispatchResult,
    ) -> Result<CommittedDispatch, PublicError> {
        match dispatched.action {
            PostAction::None => Ok(CommittedDispatch {
                result: dispatched.result,
                after_response: None,
            }),
            PostAction::StartRefresh { deadline_ms } => {
                self.reap_refresh();
                if self.refresh_handle.is_some() {
                    return Err(refresh_already_active());
                }
                let active = {
                    let mut state = self.lock_state()?;
                    if state.refresh.is_some() {
                        return Err(refresh_already_active());
                    }
                    state.allocate_operation(deadline_ms)
                };
                let result = serde_json::to_value(&active).map_err(internal_serialization)?;
                Ok(CommittedDispatch {
                    result,
                    after_response: Some(active),
                })
            }
            PostAction::CancelRefresh { operation_token } => {
                let mut state = self.lock_state()?;
                let Some(refresh) = state.refresh.as_mut() else {
                    return Err(invalid_refresh_token());
                };
                if refresh.operation_token() != operation_token {
                    return Err(invalid_refresh_token());
                }
                if refresh.state() != RefreshState::Cancelling {
                    refresh
                        .request_cancellation()
                        .map_err(|_| invalid_refresh_token())?;
                }
                Ok(CommittedDispatch {
                    result: json!({
                        "operationToken": operation_token,
                        "state": "Cancelling",
                        "cancellationRequested": true
                    }),
                    after_response: None,
                })
            }
            PostAction::Initialized | PostAction::Shutdown => Err(PublicError::new(
                -32603,
                "RBX_HOST_INTERNAL",
                "internal",
                "The host request produced an invalid deferred action.",
                false,
            )),
        }
    }

    #[expect(
        clippy::too_many_lines,
        reason = "initialization validates the complete fail-closed compatibility handshake"
    )]
    fn handle_initialize(&mut self, request_id: u64, params: Option<Value>) -> io::Result<()> {
        if self.initialized {
            let error = PublicError::new(
                -32006,
                "RBX_HOST_ALREADY_INITIALIZED",
                "lifecycle",
                "The host session is already initialized.",
                false,
            );
            return self
                .writer
                .response(&error.response(Value::from(request_id)));
        }
        let params: InitializeParams = match parse_required_params(params) {
            Ok(params) => params,
            Err(error) => {
                return self
                    .writer
                    .response(&error.response(Value::from(request_id)));
            }
        };
        let Some(definition) = protocol_definition(&params.protocol_version) else {
            let error = PublicError::new(
                -32007,
                "RBX_HOST_PROTOCOL_INCOMPATIBLE",
                "compatibility",
                "The requested host protocol version is incompatible.",
                false,
            );
            return self
                .writer
                .response(&error.response(Value::from(request_id)));
        };
        if params.client_name != "rbx-control-desktop"
            || params.client_version.is_empty()
            || params.client_version.len() > 128
        {
            let error = PublicError::new(
                -32008,
                "RBX_HOST_CLIENT_INVALID",
                "validation",
                "The host client identity is invalid.",
                false,
            );
            return self
                .writer
                .response(&error.response(Value::from(request_id)));
        }
        let unique_required = params
            .capabilities
            .required
            .iter()
            .map(String::as_str)
            .collect::<HashSet<_>>();
        if definition.version == PROTOCOL_VERSION && params.capabilities.context_read_only.is_some()
        {
            return self.writer.response(
                &PublicError::invalid_params(
                    "Request parameters do not match the method contract.",
                )
                .response(Value::from(request_id)),
            );
        }
        let capabilities_valid = if definition.version == PROTOCOL_VERSION {
            let supported = HashSet::from(["notifications", "cancellation"]);
            params.capabilities.required.len() <= 2
                && unique_required.len() == params.capabilities.required.len()
                && params
                    .capabilities
                    .required
                    .iter()
                    .all(|capability| supported.contains(capability.as_str()))
                && (!params
                    .capabilities
                    .required
                    .iter()
                    .any(|value| value == "notifications")
                    || params.capabilities.notifications)
                && (!params
                    .capabilities
                    .required
                    .iter()
                    .any(|value| value == "cancellation")
                    || params.capabilities.cancellation)
        } else {
            params.capabilities.notifications
                && params.capabilities.cancellation
                && params.capabilities.context_read_only == Some(true)
                && params.capabilities.required
                    == ["notifications", "cancellation", "context_read_only"]
        };
        if !capabilities_valid {
            let error = PublicError::new(
                -32009,
                "RBX_HOST_CAPABILITY_UNSUPPORTED",
                "compatibility",
                "The client requires an unsupported host capability.",
                false,
            );
            return self
                .writer
                .response(&error.response(Value::from(request_id)));
        }
        if definition.version != PROTOCOL_VERSION && self.context.is_none() {
            let Ok(context) = ContextService::new(self.session_seed) else {
                let error = PublicError::new(
                    -32603,
                    "RBX_HOST_INTERNAL",
                    "internal",
                    "The read-only context registry is unavailable.",
                    false,
                );
                return self
                    .writer
                    .response(&error.response(Value::from(request_id)));
            };
            self.context = Some(Arc::new(context));
        }
        if let Ok(mut state) = self.state.lock() {
            state.set_protocol(definition);
        } else {
            let error = PublicError::new(
                -32603,
                "RBX_HOST_INTERNAL",
                "internal",
                "The host state is unavailable.",
                false,
            );
            return self
                .writer
                .response(&error.response(Value::from(request_id)));
        }
        self.initialized = true;
        self.protocol = Some(definition);
        let result = json!({
            "protocolVersion": definition.version,
            "protocolFingerprint": protocol_fingerprint_for(definition),
            "serverName": SERVER_NAME,
            "serverVersion": SERVER_VERSION,
            "sessionNonce": self.writer.session_nonce,
            "implementedCapabilities": definition.implemented_capabilities,
            "limits": ProtocolLimits::current(),
            "initializedAtMs": now_ms()
        });
        self.writer
            .response(&success_response(request_id, result))?;
        self.apply_action(&PostAction::Initialized);
        Ok(())
    }

    fn handle_client_notification(&mut self, value: &Value) -> io::Result<()> {
        if value.get("jsonrpc").and_then(Value::as_str) != Some("2.0")
            || value.get("method").and_then(Value::as_str) != Some("$/cancelRequest")
        {
            return Ok(());
        }
        let params = value.get("params").cloned();
        if let Ok(params) = parse_required_params::<CancelRequestParams>(params)
            && (1..=MAX_SAFE_REQUEST_ID).contains(&params.id)
            && self.admission.cancel(params.id)
        {
            let _ = self.admission.complete(params.id);
            self.writer
                .response(&cancelled_request().response(Value::from(params.id)))?;
        }
        Ok(())
    }

    #[expect(
        clippy::too_many_lines,
        reason = "the protocol dispatcher keeps the small closed v1 method set in one exhaustive match"
    )]
    fn dispatch_request(
        state: &Arc<Mutex<RuntimeState>>,
        context: Option<&ContextService>,
        protocol: &ProtocolDefinition,
        method: &str,
        params: Option<Value>,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<DispatchResult, PublicError> {
        if cancellation.is_cancelled() {
            return Err(cancelled_request());
        }
        if !protocol.methods.contains(&method) {
            return Err(PublicError::new(
                -32601,
                "RBX_HOST_METHOD_NOT_FOUND",
                "validation",
                "The requested host method is not available.",
                false,
            ));
        }
        match method {
            "health/get" => {
                let _: EmptyParams = parse_params(params)?;
                let health = lock_runtime_state(state)?.health();
                Ok(result_value(health)?)
            }
            "snapshot/get" => {
                let _: EmptyParams = parse_params(params)?;
                let snapshot = lock_runtime_state(state)?.snapshot_view();
                Ok(result_value(snapshot)?)
            }
            "projects/list" => {
                let _: EmptyParams = parse_params(params)?;
                let state = lock_runtime_state(state)?;
                Ok(DispatchResult {
                    result: json!({
                        "projects": state.snapshot.projects,
                        "selectedProjectToken": state.snapshot.selected_project.as_ref().map(|project| &project.token)
                    }),
                    action: PostAction::None,
                })
            }
            "project/get" => {
                let params: TokenParams = parse_required_params(params)?;
                let state = lock_runtime_state(state)?;
                let project = state
                    .snapshot
                    .projects
                    .iter()
                    .find(|project| project.token == params.project_token)
                    .cloned()
                    .ok_or_else(|| {
                        PublicError::new(
                            -32010,
                            "RBX_PROJECT_TOKEN_INVALID",
                            "identity",
                            "The project token is invalid for this host session.",
                            false,
                        )
                    })?;
                Ok(result_value(project)?)
            }
            "toolchain/get" => {
                let _: EmptyParams = parse_params(params)?;
                let value = lock_runtime_state(state)?.snapshot.toolchain.clone();
                Ok(result_value(value)?)
            }
            "studio/list" => {
                let _: EmptyParams = parse_params(params)?;
                let value = lock_runtime_state(state)?.snapshot.studio.clone();
                Ok(result_value(value)?)
            }
            "studio/get" => {
                let params: StudioTokenParams = parse_required_params(params)?;
                let state = lock_runtime_state(state)?;
                let studio = state
                    .snapshot
                    .studio
                    .sessions
                    .iter()
                    .find(|studio| studio.token == params.studio_token)
                    .cloned()
                    .ok_or_else(|| {
                        PublicError::new(
                            -32011,
                            "RBX_STUDIO_TOKEN_INVALID",
                            "identity",
                            "The Studio token is invalid for this host session.",
                            false,
                        )
                    })?;
                Ok(result_value(studio)?)
            }
            "rojo/get" => {
                let _: EmptyParams = parse_params(params)?;
                let value = lock_runtime_state(state)?.snapshot.rojo.clone();
                Ok(result_value(value)?)
            }
            "studioMcp/get" => {
                let _: EmptyParams = parse_params(params)?;
                let value = lock_runtime_state(state)?.snapshot.studio_mcp.clone();
                Ok(result_value(value)?)
            }
            "activity/list" => {
                let params: ActivityListParams = parse_params(params)?;
                let limit = params.limit.unwrap_or(ACTIVITY_PAGE_SIZE);
                if limit == 0
                    || limit > ACTIVITY_PAGE_SIZE
                    || !valid_activity_category(params.category.as_deref())
                    || !valid_activity_severity(params.severity.as_deref())
                {
                    return Err(PublicError::invalid_params(
                        "Activity filters or pagination exceed the protocol contract.",
                    ));
                }
                let page = lock_runtime_state(state)?.activity.page(
                    params.offset,
                    limit,
                    params.category.as_deref(),
                    params.severity.as_deref(),
                );
                Ok(DispatchResult {
                    result: json!({
                        "events": page.events,
                        "offset": page.offset,
                        "limit": page.limit,
                        "total": page.total,
                        "nextOffset": page.next_offset
                    }),
                    action: PostAction::None,
                })
            }
            "refresh/start" => {
                let params: RefreshStartParams = parse_params(params)?;
                let deadline_ms = params.deadline_ms.unwrap_or(REFRESH_TIMEOUT_MS);
                if !(1_000..=REFRESH_TIMEOUT_MS).contains(&deadline_ms) {
                    return Err(PublicError::invalid_params(
                        "Refresh deadline must be between 1000 and 15000 milliseconds.",
                    ));
                }
                let state = lock_runtime_state(state)?;
                if state.refresh.is_some() {
                    return Err(PublicError::new(
                        -32012,
                        "RBX_REFRESH_ALREADY_ACTIVE",
                        "conflict",
                        "A bounded observation refresh is already active.",
                        true,
                    ));
                }
                Ok(DispatchResult {
                    result: Value::Null,
                    action: PostAction::StartRefresh { deadline_ms },
                })
            }
            "refresh/cancel" => {
                let params: RefreshCancelParams = parse_required_params(params)?;
                let state = lock_runtime_state(state)?;
                let Some(refresh) = state.refresh.as_ref() else {
                    return Err(invalid_refresh_token());
                };
                if refresh.operation_token() != params.operation_token {
                    return Err(invalid_refresh_token());
                }
                Ok(DispatchResult {
                    result: Value::Null,
                    action: PostAction::CancelRefresh {
                        operation_token: params.operation_token,
                    },
                })
            }
            "context/routes" => {
                let context = require_context_service(context)?;
                let params: RoutesParams = parse_required_params(params)?;
                validate_context_project_token(state, &params.project_token)?;
                result_value(context.routes(params, cancellation, deadline)?)
            }
            "context/resolve" => {
                let context = require_context_service(context)?;
                let params: ResolveParams = parse_required_params(params)?;
                validate_context_project_token(state, &params.project_token)?;
                result_value(context.resolve(params, cancellation, deadline)?)
            }
            "context/search" => {
                let context = require_context_service(context)?;
                let params: SearchParams = parse_required_params(params)?;
                validate_context_project_token(state, &params.project_token)?;
                result_value(context.search(params, cancellation, deadline)?)
            }
            "context/document/get" => {
                let context = require_context_service(context)?;
                let params: DocumentGetParams = parse_required_params(params)?;
                validate_context_project_token(state, &params.project_token)?;
                result_value(context.document(params, cancellation, deadline)?)
            }
            "context/entity/get" => {
                let context = require_context_service(context)?;
                let params: EntityGetParams = parse_required_params(params)?;
                validate_context_project_token(state, &params.project_token)?;
                result_value(context.entity(params, cancellation, deadline)?)
            }
            "context/source/status" => {
                let context = require_context_service(context)?;
                let params: SourceStatusParams = parse_required_params(params)?;
                validate_context_project_token(state, &params.project_token)?;
                result_value(context.source_status(params, cancellation, deadline)?)
            }
            "shutdown" => {
                let _: EmptyParams = parse_params(params)?;
                Err(PublicError::invalid_request(
                    "Shutdown is handled by the host lifecycle controller.",
                ))
            }
            "initialize" => unreachable!("initialize is handled before dispatch"),
            _ => Err(PublicError::invalid_request("Unsupported method.")),
        }
    }

    fn apply_action(&mut self, action: &PostAction) {
        match action {
            PostAction::None
            | PostAction::StartRefresh { .. }
            | PostAction::CancelRefresh { .. } => {}
            PostAction::Initialized => {
                let host = self.lock_state().ok().map(|state| state.health());
                if let Some(host) = host {
                    self.writer.notification(
                        "host/statusChanged",
                        vec![(
                            "host".to_owned(),
                            serde_json::to_value(host).unwrap_or(Value::Null),
                        )],
                    );
                }
            }
            PostAction::Shutdown => {
                if let Ok(mut state) = self.state.lock() {
                    state.shutdown_pending = true;
                    if let Some(refresh) = state.refresh.as_mut()
                        && refresh.state() != RefreshState::Cancelling
                    {
                        let _ = refresh.request_cancellation();
                    }
                }
                self.shutdown_requested = true;
                self.cancel_refresh();
                if let Ok(state) = self.state.lock() {
                    self.writer.notification(
                        "host/statusChanged",
                        vec![(
                            "host".to_owned(),
                            serde_json::to_value(state.health()).unwrap_or(Value::Null),
                        )],
                    );
                }
            }
        }
    }

    #[expect(
        clippy::too_many_lines,
        reason = "the refresh worker keeps lifecycle, notification, cancellation, and terminal ordering together"
    )]
    fn spawn_refresh(&mut self, active: ActiveRefresh) {
        self.reap_refresh();
        let providers = self.providers.clone();
        let state = Arc::clone(&self.state);
        let writer = Arc::clone(&self.writer);
        let operation_token = active.operation_token;
        let started_at_ms = active.started_at_ms;
        let deadline_at_ms = active.deadline_at_ms;
        let cancellation = {
            let Ok(mut state) = state.lock() else {
                return;
            };
            let Some(refresh) = state.refresh.as_mut() else {
                return;
            };
            if refresh.operation_token() != operation_token
                || refresh.transition(RefreshState::Acquiring).is_err()
            {
                return;
            }
            refresh.cancellation()
        };
        writer.notification(
            "refresh/started",
            vec![
                (
                    "operationToken".to_owned(),
                    Value::String(operation_token.clone()),
                ),
                ("state".to_owned(), Value::String("Acquiring".to_owned())),
                ("startedAtMs".to_owned(), Value::from(started_at_ms)),
                ("deadlineAtMs".to_owned(), Value::from(deadline_at_ms)),
            ],
        );
        self.refresh_handle = Some(thread::spawn(move || {
            if cancellation.is_cancelled() {
                complete_refresh(
                    &state,
                    &writer,
                    &operation_token,
                    RefreshOutcome::Cancelled,
                    None,
                );
                return;
            }
            let running = {
                let Ok(mut state) = state.lock() else {
                    return;
                };
                let Some(refresh) = state.refresh.as_mut() else {
                    return;
                };
                refresh.operation_token() == operation_token
                    && refresh.transition(RefreshState::Running).is_ok()
            };
            if !running {
                complete_refresh(
                    &state,
                    &writer,
                    &operation_token,
                    if cancellation.is_cancelled() {
                        RefreshOutcome::Cancelled
                    } else {
                        RefreshOutcome::Failed
                    },
                    None,
                );
                return;
            }
            let remaining_ms = deadline_at_ms.saturating_sub(now_ms());
            let context = ProviderContext {
                cancellation: cancellation.clone(),
                deadline: Instant::now() + Duration::from_millis(remaining_ms),
            };
            let mut completed = 0_usize;
            let observations = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                providers.observe_all(context, |provider, availability| {
                    completed = completed.saturating_add(1);
                    writer.notification(
                        "refresh/progress",
                        vec![
                            (
                                "operationToken".to_owned(),
                                Value::String(operation_token.clone()),
                            ),
                            ("state".to_owned(), Value::String("Running".to_owned())),
                            ("provider".to_owned(), Value::String(provider.to_owned())),
                            (
                                "availability".to_owned(),
                                serde_json::to_value(availability).unwrap_or(Value::Null),
                            ),
                            ("completedProviders".to_owned(), Value::from(completed)),
                            ("totalProviders".to_owned(), Value::from(PROVIDER_COUNT)),
                        ],
                    );
                })
            }));
            let Ok(observations) = observations else {
                complete_refresh(
                    &state,
                    &writer,
                    &operation_token,
                    RefreshOutcome::Failed,
                    None,
                );
                return;
            };
            let outcome = if cancellation.is_cancelled() {
                RefreshOutcome::Cancelled
            } else if observations.timed_out {
                RefreshOutcome::TimedOut
            } else if observations.failed {
                RefreshOutcome::Failed
            } else {
                RefreshOutcome::Succeeded
            };
            complete_refresh(
                &state,
                &writer,
                &operation_token,
                outcome,
                Some(observations),
            );
        }));
    }

    fn cancel_refresh(&self) {
        if let Ok(mut state) = self.state.lock()
            && let Some(refresh) = state.refresh.as_mut()
            && refresh.state() != RefreshState::Cancelling
        {
            let _ = refresh.request_cancellation();
        }
    }

    fn reap_refresh(&mut self) {
        if self
            .refresh_handle
            .as_ref()
            .is_some_and(JoinHandle::is_finished)
        {
            self.join_refresh();
        }
    }

    fn join_refresh(&mut self) {
        if let Some(handle) = self.refresh_handle.take() {
            let deadline = Instant::now() + REFRESH_JOIN_TIMEOUT;
            while !handle.is_finished() && Instant::now() < deadline {
                thread::sleep(Duration::from_millis(10));
            }
            if handle.is_finished() {
                let _ = handle.join();
            }
        }
    }

    fn lock_state(&self) -> Result<std::sync::MutexGuard<'_, RuntimeState>, PublicError> {
        self.state.lock().map_err(|_| {
            PublicError::new(
                -32603,
                "RBX_HOST_INTERNAL",
                "internal",
                "The host state is unavailable.",
                false,
            )
        })
    }
}

#[expect(
    clippy::too_many_lines,
    reason = "terminal persistence and exactly-once notifications are one atomic lifecycle operation"
)]
fn complete_refresh<W: Write + Send>(
    state: &Arc<Mutex<RuntimeState>>,
    writer: &Arc<ProtocolWriter<W>>,
    operation_token: &str,
    outcome: RefreshOutcome,
    observations: Option<ObservationBundle>,
) {
    let completed = now_ms();
    let (terminal, snapshot_update, event, provider_transitions) = {
        let Ok(mut state) = state.lock() else {
            return;
        };
        let Some(mut lifecycle) = state.refresh.take() else {
            return;
        };
        if lifecycle.operation_token() != operation_token {
            state.refresh = Some(lifecycle);
            return;
        }
        let outcome = if lifecycle.cancellation().is_cancelled() {
            RefreshOutcome::Cancelled
        } else {
            outcome
        };
        let observations = if outcome == RefreshOutcome::Cancelled {
            None
        } else {
            observations
        };
        let provider_transitions = observations.as_ref().map_or_else(Vec::new, |value| {
            provider_status_transitions(&state.snapshot, value)
        });
        let snapshot_update = observations.map(|value| {
            let snapshot_token = state.replace_observations(value);
            (
                snapshot_token,
                state.snapshot.overall,
                state.snapshot.timestamps.captured_at_ms,
            )
        });
        let Ok(terminal) = lifecycle.complete(outcome, completed) else {
            return;
        };
        if outcome == RefreshOutcome::Succeeded {
            state.last_successful_refresh_at_ms = Some(completed);
            state.last_failure_category = None;
        } else if outcome == RefreshOutcome::TimedOut {
            state.last_failure_category = Some("timeout".to_owned());
        } else if outcome == RefreshOutcome::Failed {
            state.last_failure_category = Some("provider_failure".to_owned());
        }
        state.last_refresh = Some(terminal.clone());
        let selected_project_token = state
            .snapshot
            .selected_project
            .as_ref()
            .map(|project| project.token.clone());
        let event = state.activity.push(
            completed,
            ActivityCategory::Refresh,
            match outcome {
                RefreshOutcome::Succeeded => ActivitySeverity::Info,
                RefreshOutcome::Cancelled | RefreshOutcome::Rejected => ActivitySeverity::Warning,
                RefreshOutcome::Failed | RefreshOutcome::TimedOut => ActivitySeverity::Error,
            },
            match outcome {
                RefreshOutcome::Succeeded => "Read-only controller refresh completed.",
                RefreshOutcome::Cancelled => "Read-only controller refresh was cancelled.",
                RefreshOutcome::TimedOut => "Read-only controller refresh timed out.",
                RefreshOutcome::Failed => "Read-only controller refresh failed.",
                RefreshOutcome::Rejected => "Read-only controller refresh was rejected.",
            },
            selected_project_token,
            None,
        );
        (terminal, snapshot_update, event, provider_transitions)
    };
    for transition in provider_transitions {
        writer.notification(
            transition.method,
            vec![
                (
                    "provider".to_owned(),
                    Value::String(transition.provider.to_owned()),
                ),
                (
                    "previousAvailability".to_owned(),
                    serde_json::to_value(transition.previous).unwrap_or(Value::Null),
                ),
                (
                    "availability".to_owned(),
                    serde_json::to_value(transition.current).unwrap_or(Value::Null),
                ),
                (
                    "reason".to_owned(),
                    transition.reason.map_or(Value::Null, Value::String),
                ),
            ],
        );
    }
    if let Some((snapshot_token, overall, captured_at_ms)) = snapshot_update {
        writer.notification(
            "snapshot/updated",
            vec![
                ("snapshotToken".to_owned(), Value::String(snapshot_token)),
                (
                    "overall".to_owned(),
                    serde_json::to_value(overall).unwrap_or(Value::Null),
                ),
                ("capturedAtMs".to_owned(), Value::from(captured_at_ms)),
            ],
        );
    }
    writer.notification(
        "refresh/completed",
        vec![
            (
                "operationToken".to_owned(),
                Value::String(operation_token.to_owned()),
            ),
            ("state".to_owned(), Value::String("Completed".to_owned())),
            (
                "outcome".to_owned(),
                serde_json::to_value(terminal.outcome).unwrap_or(Value::Null),
            ),
            (
                "startedAtMs".to_owned(),
                Value::from(terminal.started_at_ms),
            ),
            (
                "deadlineAtMs".to_owned(),
                Value::from(terminal.deadline_at_ms),
            ),
            (
                "completedAtMs".to_owned(),
                Value::from(terminal.completed_at_ms),
            ),
        ],
    );
    writer.notification(
        "activity/added",
        vec![(
            "event".to_owned(),
            serde_json::to_value(event).unwrap_or(Value::Null),
        )],
    );
}

fn result_value(value: impl Serialize) -> Result<DispatchResult, PublicError> {
    Ok(DispatchResult {
        result: serde_json::to_value(value).map_err(internal_serialization)?,
        action: PostAction::None,
    })
}

fn validate_context_project_token(
    state: &Arc<Mutex<RuntimeState>>,
    project_token: &str,
) -> Result<(), PublicError> {
    let valid = lock_runtime_state(state)?
        .snapshot
        .projects
        .iter()
        .any(|project| project.token == project_token);
    if valid {
        Ok(())
    } else {
        Err(PublicError::new(
            -32018,
            "RBX_CONTEXT_TOKEN_INVALID",
            "identity",
            "The project token is invalid for this host session.",
            false,
        ))
    }
}

fn require_context_service(
    context: Option<&ContextService>,
) -> Result<&ContextService, PublicError> {
    context.ok_or_else(|| {
        PublicError::new(
            -32603,
            "RBX_HOST_INTERNAL",
            "internal",
            "The read-only context service is unavailable.",
            false,
        )
    })
}

fn lock_runtime_state(
    state: &Arc<Mutex<RuntimeState>>,
) -> Result<std::sync::MutexGuard<'_, RuntimeState>, PublicError> {
    state.lock().map_err(|_| {
        PublicError::new(
            -32603,
            "RBX_HOST_INTERNAL",
            "internal",
            "The host state is unavailable.",
            false,
        )
    })
}

fn request_timeout() -> PublicError {
    PublicError::new(
        -32005,
        "RBX_HOST_TIMEOUT",
        "timeout",
        "The host request exceeded its deadline.",
        true,
    )
}

fn cancelled_request() -> PublicError {
    PublicError::new(
        -32014,
        "RBX_HOST_CANCELLED",
        "cancelled",
        "The host request was cancelled.",
        true,
    )
}

fn internal_serialization(_: serde_json::Error) -> PublicError {
    PublicError::new(
        -32603,
        "RBX_HOST_INTERNAL",
        "internal",
        "The host could not serialize a bounded response.",
        false,
    )
}

fn invalid_refresh_token() -> PublicError {
    PublicError::new(
        -32013,
        "RBX_REFRESH_TOKEN_INVALID",
        "identity",
        "The refresh token is not active in this host session.",
        false,
    )
}

fn refresh_already_active() -> PublicError {
    PublicError::new(
        -32012,
        "RBX_REFRESH_ALREADY_ACTIVE",
        "conflict",
        "A bounded observation refresh is already active.",
        true,
    )
}

fn valid_activity_category(value: Option<&str>) -> bool {
    value.is_none_or(|value| {
        [
            "host",
            "project",
            "toolchain",
            "studio",
            "rojo",
            "studio_mcp",
            "refresh",
            "security",
        ]
        .contains(&value)
    })
}

fn valid_activity_severity(value: Option<&str>) -> bool {
    value.is_none_or(|value| ["info", "warning", "error"].contains(&value))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::{
        model::{ProjectSummary, RojoSummary, StudioMcpSummary, StudioSummary, ToolchainSummary},
        providers::{
            ProjectProvider, RojoProvider, StudioMcpProvider, StudioProvider, ToolchainProvider,
        },
    };

    #[derive(Clone, Default)]
    struct SharedBuffer(Arc<Mutex<Vec<u8>>>);

    impl SharedBuffer {
        fn values(&self) -> Vec<Value> {
            let bytes = self.0.lock().expect("buffer lock").clone();
            String::from_utf8(bytes)
                .expect("protocol output must be UTF-8")
                .lines()
                .map(|line| serde_json::from_str(line).expect("protocol line must be JSON"))
                .collect()
        }
    }

    impl Write for SharedBuffer {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.0
                .lock()
                .map_err(|_| io::Error::other("test buffer lock poisoned"))?
                .extend_from_slice(bytes);
            Ok(bytes.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    struct SlowLines {
        lines: std::collections::VecDeque<Vec<u8>>,
        offset: usize,
    }

    impl SlowLines {
        fn new(input: &str) -> Self {
            Self {
                lines: input
                    .split_inclusive('\n')
                    .map(|line| line.as_bytes().to_vec())
                    .collect(),
                offset: 0,
            }
        }
    }

    impl std::io::Read for SlowLines {
        fn read(&mut self, output: &mut [u8]) -> io::Result<usize> {
            let available = self.fill_buf()?;
            let count = available.len().min(output.len());
            output[..count].copy_from_slice(&available[..count]);
            self.consume(count);
            Ok(count)
        }
    }

    impl BufRead for SlowLines {
        fn fill_buf(&mut self) -> io::Result<&[u8]> {
            Ok(self.lines.front().map_or(&[], |line| &line[self.offset..]))
        }

        fn consume(&mut self, amount: usize) {
            self.offset = self.offset.saturating_add(amount);
            if self
                .lines
                .front()
                .is_some_and(|line| self.offset >= line.len())
            {
                self.lines.pop_front();
                self.offset = 0;
                thread::sleep(Duration::from_millis(100));
            }
        }
    }

    fn test_meta(availability: Availability) -> ObservationMeta {
        ObservationMeta {
            availability,
            evidence: EvidenceLevel::Verified,
            checked_at_ms: 1,
            reason_category: (availability != Availability::Ready)
                .then(|| "synthetic_observation".to_owned()),
            reason: (availability != Availability::Ready)
                .then(|| "Synthetic bounded provider state.".to_owned()),
        }
    }

    struct TestProjectProvider;

    impl ProjectProvider for TestProjectProvider {
        fn observe(&self, _: &ProviderContext) -> Vec<ProjectSummary> {
            vec![ProjectSummary {
                meta: test_meta(Availability::Ready),
                token: "prj_0000000000000001".to_owned(),
                display_name: "Synthetic Fixture".to_owned(),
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
            vec![ProjectSummary {
                meta: ObservationMeta {
                    availability: Availability::Unknown,
                    evidence: EvidenceLevel::Unknown,
                    checked_at_ms: 1,
                    reason_category: Some("observation_incomplete".to_owned()),
                    reason: Some(reason.to_owned()),
                },
                token: "prj_0000000000000001".to_owned(),
                display_name: "Synthetic Fixture".to_owned(),
                project_type: "rojo".to_owned(),
                configuration_present: false,
                source_tree_available: false,
                fingerprint_state: "unknown".to_owned(),
                build_artifact_available: false,
                validation_state: "unknown".to_owned(),
                development_only: true,
            }]
        }
    }

    struct CancellableToolchainProvider;

    impl ToolchainProvider for CancellableToolchainProvider {
        fn observe(&self, context: &ProviderContext) -> ToolchainSummary {
            while !context.cancelled_or_expired() {
                thread::sleep(Duration::from_millis(1));
            }
            ToolchainSummary {
                meta: test_meta(Availability::Unknown),
                items: Vec::new(),
            }
        }
    }

    struct PanickingToolchainProvider;

    impl ToolchainProvider for PanickingToolchainProvider {
        fn observe(&self, _: &ProviderContext) -> ToolchainSummary {
            panic!("synthetic provider panic")
        }
    }

    struct TestStudioProvider;

    impl StudioProvider for TestStudioProvider {
        fn observe(&self, _: &ProviderContext) -> StudioSummary {
            StudioSummary {
                meta: test_meta(Availability::Unavailable),
                sessions: Vec::new(),
                selected: None,
            }
        }
    }

    struct TestRojoProvider;

    impl RojoProvider for TestRojoProvider {
        fn observe(&self, _: &ProviderContext) -> RojoSummary {
            RojoSummary {
                meta: test_meta(Availability::Unavailable),
                expected_version: "7.7.0".to_owned(),
                observed_version: None,
                process_present: false,
                project_match: "unknown".to_owned(),
                listener_state: "not_listening".to_owned(),
                plugin_connection: "unknown".to_owned(),
                endpoint_class: "unavailable".to_owned(),
            }
        }
    }

    struct TestStudioMcpProvider;

    impl StudioMcpProvider for TestStudioMcpProvider {
        fn observe(&self, _: &ProviderContext) -> StudioMcpSummary {
            StudioMcpSummary {
                meta: test_meta(Availability::Unavailable),
                executable_verification: "unavailable".to_owned(),
                process_present: false,
                client_connected: "unknown".to_owned(),
                selected_studio_match: "unknown".to_owned(),
                tool_inventory_count: None,
                read_only_probe_availability: "unavailable".to_owned(),
                last_probe: "not_run".to_owned(),
            }
        }
    }

    fn cancellable_providers() -> ProviderSet {
        ProviderSet::from_providers(
            Arc::new(TestProjectProvider),
            Arc::new(CancellableToolchainProvider),
            Arc::new(TestStudioProvider),
            Arc::new(TestRojoProvider),
            Arc::new(TestStudioMcpProvider),
        )
    }

    fn panicking_providers() -> ProviderSet {
        ProviderSet::from_providers(
            Arc::new(TestProjectProvider),
            Arc::new(PanickingToolchainProvider),
            Arc::new(TestStudioProvider),
            Arc::new(TestRojoProvider),
            Arc::new(TestStudioMcpProvider),
        )
    }

    fn initialize_line(id: u64) -> String {
        json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "initialize",
            "params": {
                "protocolVersion": "1.0",
                "clientName": "rbx-control-desktop",
                "clientVersion": "unit-test",
                "capabilities": {
                    "notifications": true,
                    "cancellation": true,
                    "required": ["notifications", "cancellation"]
                }
            }
        })
        .to_string()
    }

    #[test]
    fn line_reader_rejects_oversized_input_and_recovers_next_line() {
        let input = format!("{}\n{{}}\n", "x".repeat(32));
        let mut reader = io::BufReader::new(input.as_bytes());
        let mut output = Vec::new();
        assert_eq!(
            read_bounded_line(&mut reader, &mut output, 16).expect("first read"),
            ReadLine::TooLarge
        );
        assert_eq!(
            read_bounded_line(&mut reader, &mut output, 16).expect("second read"),
            ReadLine::Line
        );
        assert_eq!(output, b"{}");
    }

    #[test]
    fn concurrent_notification_writes_preserve_sequence_order() {
        let output = SharedBuffer::default();
        let writer = Arc::new(ProtocolWriter::new(
            output.clone(),
            "ses_0000000000000001".to_owned(),
        ));
        let workers = (0..8)
            .map(|_| {
                let writer = Arc::clone(&writer);
                thread::spawn(move || {
                    for _ in 0..64 {
                        writer.notification("activity/added", Vec::new());
                    }
                })
            })
            .collect::<Vec<_>>();
        for worker in workers {
            worker.join().expect("notification worker");
        }

        let values = output.values();
        assert_eq!(values.len(), 512);
        for (index, value) in values.iter().enumerate() {
            assert_eq!(
                value.pointer("/params/sequence").and_then(Value::as_u64),
                Some(u64::try_from(index).expect("sequence index") + 1)
            );
        }
    }

    #[test]
    fn admission_is_single_flight_and_cancellable() {
        let mut admission = Admission::new();
        let first = admission
            .admit(1)
            .expect("first request should be admitted");
        assert!(admission.admit(2).is_err());
        assert!(admission.cancel(1));
        assert!(first.is_cancelled());
        admission
            .complete(1)
            .expect("first request should complete");
        assert!(admission.admit(2).is_ok());
    }

    #[test]
    fn live_refresh_worker_handle_cannot_be_replaced() {
        let output = SharedBuffer::default();
        let mut session = HostSession::new(cancellable_providers(), 70, output);
        let (release, wait) = mpsc::sync_channel(0);
        session.refresh_handle = Some(thread::spawn(move || {
            wait.recv().expect("release refresh worker");
        }));

        let Err(error) = session.commit_dispatch(DispatchResult {
            result: Value::Null,
            action: PostAction::StartRefresh { deadline_ms: 5_000 },
        }) else {
            panic!("a live refresh worker handle must block replacement");
        };
        assert_eq!(
            error.response(Value::from(1))["error"]["data"]["code"],
            "RBX_REFRESH_ALREADY_ACTIVE"
        );
        assert!(session.state.lock().expect("state lock").refresh.is_none());

        release.send(()).expect("release refresh worker");
        session.join_refresh();
        assert!(session.refresh_handle.is_none());
    }

    #[test]
    fn initialization_rejects_duplicate_required_capabilities() {
        let seed = 71;
        let input = format!(
            "{}\n",
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "1.0",
                    "clientName": "rbx-control-desktop",
                    "clientVersion": "unit-test",
                    "capabilities": {
                        "notifications": true,
                        "cancellation": true,
                        "required": ["cancellation", "cancellation"]
                    }
                }
            })
        );
        let output = SharedBuffer::default();
        let captured = output.clone();
        let mut session = HostSession::new(cancellable_providers(), seed, output);
        session
            .serve(io::Cursor::new(input.into_bytes()))
            .expect("session should stop cleanly");
        let response = captured
            .values()
            .into_iter()
            .find(|value| value.get("id") == Some(&Value::from(1)))
            .expect("initialize response");
        assert_eq!(
            response["error"]["data"]["code"],
            "RBX_HOST_CAPABILITY_UNSUPPORTED"
        );
    }

    #[test]
    fn cancellation_notification_rejects_ids_outside_the_safe_integer_range() {
        let output = SharedBuffer::default();
        let mut session = HostSession::new(cancellable_providers(), 72, output);
        let token = session.admission.admit(1).expect("admit request");
        session
            .handle_client_notification(&json!({
                "jsonrpc": "2.0",
                "method": "$/cancelRequest",
                "params": { "id": MAX_SAFE_REQUEST_ID + 1 }
            }))
            .expect("invalid notification is ignored safely");
        assert!(!token.is_cancelled());
        assert_eq!(session.admission.active_id(), Some(1));
    }

    #[test]
    fn refresh_cancel_and_shutdown_emit_one_durable_terminal_result() {
        let seed = 77;
        let operation_token = opaque_token("op", seed, "1");
        let input = [
            initialize_line(1),
            json!({"jsonrpc":"2.0","id":2,"method":"refresh/start","params":{"deadlineMs":5000}}).to_string(),
            json!({"jsonrpc":"2.0","id":3,"method":"refresh/cancel","params":{"operationToken":operation_token}}).to_string(),
            json!({"jsonrpc":"2.0","id":4,"method":"shutdown"}).to_string(),
        ]
        .join("\n")
            + "\n";
        let output = SharedBuffer::default();
        let captured = output.clone();
        let mut session = HostSession::new(cancellable_providers(), seed, output);
        session
            .serve(SlowLines::new(&input))
            .expect("session should stop cleanly");
        assert!(
            session.refresh_handle.is_none(),
            "refresh task must be joined"
        );

        let values = captured.values();
        let start = values
            .iter()
            .find(|value| value.get("id") == Some(&Value::from(2)))
            .expect("refresh start response");
        assert_eq!(start["result"]["state"], "Queued");
        let cancel = values
            .iter()
            .find(|value| value.get("id") == Some(&Value::from(3)))
            .expect("refresh cancel response");
        assert_eq!(cancel["result"]["state"], "Cancelling");
        assert_eq!(cancel["result"]["cancellationRequested"], true);

        let completed = values
            .iter()
            .filter(|value| value.get("method") == Some(&Value::from("refresh/completed")))
            .collect::<Vec<_>>();
        assert_eq!(
            completed.len(),
            1,
            "terminal notification must be exactly once"
        );
        assert_eq!(completed[0]["params"]["state"], "Completed");
        assert_eq!(completed[0]["params"]["outcome"], "Cancelled");
        for field in ["startedAtMs", "deadlineAtMs", "completedAtMs"] {
            assert!(completed[0]["params"][field].is_u64());
        }
        let state = session.state.lock().expect("state lock");
        let terminal = state
            .last_refresh
            .as_ref()
            .expect("durable terminal refresh");
        assert_eq!(terminal.state, RefreshState::Completed);
        assert_eq!(terminal.outcome, RefreshOutcome::Cancelled);
        assert!(state.refresh.is_none());
    }

    #[test]
    fn provider_availability_changes_emit_degraded_and_recovered_notifications() {
        let providers = cancellable_providers();
        let mut runtime = RuntimeState::new(providers.initial(), 88);
        let active = runtime.allocate_operation(5_000);
        let lifecycle = runtime.refresh.as_mut().expect("active refresh");
        lifecycle
            .transition(RefreshState::Acquiring)
            .expect("acquire transition");
        lifecycle
            .transition(RefreshState::Running)
            .expect("running transition");
        let state = Arc::new(Mutex::new(runtime));
        let output = SharedBuffer::default();
        let captured = output.clone();
        let writer = Arc::new(ProtocolWriter::new(
            output,
            "ses_0000000000000001".to_owned(),
        ));
        complete_refresh(
            &state,
            &writer,
            &active.operation_token,
            RefreshOutcome::Succeeded,
            Some(ObservationBundle {
                projects: TestProjectProvider.observe(&ProviderContext {
                    cancellation: CancellationToken::default(),
                    deadline: Instant::now() + Duration::from_secs(1),
                }),
                toolchain: ToolchainSummary {
                    meta: test_meta(Availability::Ready),
                    items: Vec::new(),
                },
                studio: TestStudioProvider.observe(&ProviderContext {
                    cancellation: CancellationToken::default(),
                    deadline: Instant::now() + Duration::from_secs(1),
                }),
                rojo: TestRojoProvider.observe(&ProviderContext {
                    cancellation: CancellationToken::default(),
                    deadline: Instant::now() + Duration::from_secs(1),
                }),
                studio_mcp: TestStudioMcpProvider.observe(&ProviderContext {
                    cancellation: CancellationToken::default(),
                    deadline: Instant::now() + Duration::from_secs(1),
                }),
                timed_out: false,
                failed: false,
            }),
        );
        let values = captured.values();
        let provider_notifications = values
            .iter()
            .filter(|value| {
                matches!(
                    value.get("method").and_then(Value::as_str),
                    Some("provider/degraded" | "provider/recovered")
                )
            })
            .collect::<Vec<_>>();
        assert!(provider_notifications.iter().any(|value| {
            value["method"] == "provider/recovered" && value["params"]["provider"] == "toolchain"
        }));
        assert!(provider_notifications.iter().any(|value| {
            value["method"] == "provider/degraded" && value["params"]["provider"] == "studio"
        }));
        assert!(provider_notifications.iter().all(|notification| {
            let params = &notification["params"];
            params["previousAvailability"].is_string()
                && params["availability"].is_string()
                && params.get("reason").is_some()
        }));
    }

    #[test]
    fn provider_panic_is_terminal_failed_and_never_last_successful() {
        let seed = 91;
        let input = [
            initialize_line(1),
            json!({"jsonrpc":"2.0","id":2,"method":"refresh/start","params":{"deadlineMs":5000}})
                .to_string(),
            json!({"jsonrpc":"2.0","id":3,"method":"snapshot/get"}).to_string(),
            json!({"jsonrpc":"2.0","id":4,"method":"shutdown"}).to_string(),
        ]
        .join("\n")
            + "\n";
        let output = SharedBuffer::default();
        let captured = output.clone();
        let mut session = HostSession::new(panicking_providers(), seed, output);
        session
            .serve(SlowLines::new(&input))
            .expect("panic-isolated session should stop cleanly");
        let values = captured.values();
        let terminal = values
            .iter()
            .find(|value| value.get("method") == Some(&Value::from("refresh/completed")))
            .expect("terminal refresh notification");
        assert_eq!(terminal["params"]["outcome"], "Failed");
        let state = session.state.lock().expect("runtime state");
        assert_eq!(
            state.last_refresh.as_ref().map(|value| value.outcome),
            Some(RefreshOutcome::Failed)
        );
        assert!(
            state.last_successful_refresh_at_ms.is_none(),
            "provider panic cannot be recorded as a successful refresh"
        );
        assert_eq!(
            state.snapshot.toolchain.meta.availability,
            Availability::Unknown
        );
    }
}
