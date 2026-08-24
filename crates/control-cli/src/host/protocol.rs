use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

fn deserialize_optional_non_null<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

pub const PROTOCOL_VERSION: &str = "1.0";
pub const PROTOCOL_VERSION_1_1: &str = "1.1";
pub const SERVER_NAME: &str = "roblox-control";
pub const SERVER_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const SCHEMA_BYTES: &[u8] =
    include_bytes!("../../../../protocol/rbx-control-host-v1.schema.json");
pub const SCHEMA_BYTES_1_1: &[u8] =
    include_bytes!("../../../../protocol/rbx-control-host-v1.1.schema.json");
#[cfg(test)]
pub const FIXTURE_BYTES: &[u8] =
    include_bytes!("../../../../protocol/fixtures/rbx-control-host-v1.fixtures.json");
#[cfg(test)]
pub const FIXTURE_BYTES_1_1: &[u8] =
    include_bytes!("../../../../protocol/fixtures/rbx-control-host-v1.1.fixtures.json");

pub const REQUEST_LINE_BYTES: usize = 65_536;
pub const RESPONSE_LINE_BYTES: usize = 262_144;
pub const NOTIFICATION_LINE_BYTES: usize = 32_768;
pub const MAX_NESTING_DEPTH: usize = 16;
pub const MAX_STRING_BYTES: usize = 4_096;
pub const MAX_ARRAY_ITEMS: usize = 128;
pub const MAX_IN_FLIGHT_REQUESTS: usize = 1;
pub const REQUEST_TIMEOUT_MS: u64 = 5_000;
pub const PROVIDER_TIMEOUT_MS: u64 = 3_000;
pub const REFRESH_TIMEOUT_MS: u64 = 15_000;
pub const ACTIVITY_CAPACITY: usize = 200;
pub const ACTIVITY_PAGE_SIZE: usize = 50;
pub const MAX_PROJECTS: usize = 8;
pub const MAX_STUDIOS: usize = 16;
pub const MAX_WARNINGS: usize = 32;
pub const STDERR_CAPTURE_BYTES: usize = 65_536;
pub const MAX_SAFE_REQUEST_ID: u64 = 9_007_199_254_740_991;

pub const METHODS: &[&str] = &[
    "initialize",
    "health/get",
    "snapshot/get",
    "projects/list",
    "project/get",
    "toolchain/get",
    "studio/list",
    "studio/get",
    "rojo/get",
    "studioMcp/get",
    "activity/list",
    "refresh/start",
    "refresh/cancel",
    "shutdown",
];

pub const METHODS_1_1: &[&str] = &[
    "initialize",
    "health/get",
    "snapshot/get",
    "projects/list",
    "project/get",
    "toolchain/get",
    "studio/list",
    "studio/get",
    "rojo/get",
    "studioMcp/get",
    "activity/list",
    "refresh/start",
    "refresh/cancel",
    "shutdown",
    "context/routes",
    "context/resolve",
    "context/search",
    "context/document/get",
    "context/entity/get",
    "context/source/status",
];

pub const NOTIFICATIONS: &[&str] = &[
    "host/statusChanged",
    "snapshot/updated",
    "refresh/started",
    "refresh/progress",
    "refresh/completed",
    "activity/added",
    "provider/degraded",
    "provider/recovered",
];

pub const IMPLEMENTED_CAPABILITIES: &[&str] =
    &["notifications", "cancellation", "read_only_observation"];
pub const IMPLEMENTED_CAPABILITIES_1_1: &[&str] = &[
    "notifications",
    "cancellation",
    "read_only_observation",
    "context_read_only",
];

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ProtocolDefinition {
    pub version: &'static str,
    pub schema_bytes: &'static [u8],
    pub methods: &'static [&'static str],
    pub notifications: &'static [&'static str],
    pub implemented_capabilities: &'static [&'static str],
}

pub const PROTOCOL_V1_0: ProtocolDefinition = ProtocolDefinition {
    version: PROTOCOL_VERSION,
    schema_bytes: SCHEMA_BYTES,
    methods: METHODS,
    notifications: NOTIFICATIONS,
    implemented_capabilities: IMPLEMENTED_CAPABILITIES,
};

pub const PROTOCOL_V1_1: ProtocolDefinition = ProtocolDefinition {
    version: PROTOCOL_VERSION_1_1,
    schema_bytes: SCHEMA_BYTES_1_1,
    methods: METHODS_1_1,
    notifications: NOTIFICATIONS,
    implemented_capabilities: IMPLEMENTED_CAPABILITIES_1_1,
};

#[must_use]
pub fn protocol_definition(version: &str) -> Option<&'static ProtocolDefinition> {
    match version {
        PROTOCOL_VERSION => Some(&PROTOCOL_V1_0),
        PROTOCOL_VERSION_1_1 => Some(&PROTOCOL_V1_1),
        _ => None,
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtocolLimits {
    pub request_line_bytes: usize,
    pub response_line_bytes: usize,
    pub notification_line_bytes: usize,
    pub max_nesting_depth: usize,
    pub max_string_bytes: usize,
    pub max_array_items: usize,
    pub max_in_flight_requests: usize,
    pub request_timeout_ms: u64,
    pub provider_timeout_ms: u64,
    pub refresh_timeout_ms: u64,
    pub activity_capacity: usize,
    pub activity_page_size: usize,
    pub max_projects: usize,
    pub max_studios: usize,
    pub max_warnings: usize,
    pub stderr_capture_bytes: usize,
}

impl ProtocolLimits {
    #[must_use]
    pub fn current() -> Self {
        Self {
            request_line_bytes: REQUEST_LINE_BYTES,
            response_line_bytes: RESPONSE_LINE_BYTES,
            notification_line_bytes: NOTIFICATION_LINE_BYTES,
            max_nesting_depth: MAX_NESTING_DEPTH,
            max_string_bytes: MAX_STRING_BYTES,
            max_array_items: MAX_ARRAY_ITEMS,
            max_in_flight_requests: MAX_IN_FLIGHT_REQUESTS,
            request_timeout_ms: REQUEST_TIMEOUT_MS,
            provider_timeout_ms: PROVIDER_TIMEOUT_MS,
            refresh_timeout_ms: REFRESH_TIMEOUT_MS,
            activity_capacity: ACTIVITY_CAPACITY,
            activity_page_size: ACTIVITY_PAGE_SIZE,
            max_projects: MAX_PROJECTS,
            max_studios: MAX_STUDIOS,
            max_warnings: MAX_WARNINGS,
            stderr_capture_bytes: STDERR_CAPTURE_BYTES,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RequestEnvelope {
    pub jsonrpc: String,
    pub id: Value,
    pub method: String,
    #[serde(default)]
    pub params: Option<Value>,
}

impl RequestEnvelope {
    pub fn request_id(&self) -> Result<u64, PublicError> {
        self.id
            .as_u64()
            .filter(|id| (1..=MAX_SAFE_REQUEST_ID).contains(id))
            .ok_or_else(|| {
                PublicError::invalid_request("Request ID must be a positive safe integer.")
            })
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct InitializeParams {
    pub protocol_version: String,
    pub client_name: String,
    pub client_version: String,
    pub capabilities: ClientCapabilities,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ClientCapabilities {
    pub notifications: bool,
    pub cancellation: bool,
    #[serde(
        default,
        rename = "contextReadOnly",
        deserialize_with = "deserialize_optional_non_null"
    )]
    pub context_read_only: Option<bool>,
    pub required: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TokenParams {
    pub project_token: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct StudioTokenParams {
    pub studio_token: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ActivityListParams {
    #[serde(default)]
    pub offset: usize,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub severity: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct RefreshStartParams {
    #[serde(default)]
    pub deadline_ms: Option<u64>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct RefreshCancelParams {
    pub operation_token: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CancelRequestParams {
    pub id: u64,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EmptyParams {}

#[derive(Clone, Debug)]
pub struct PublicError {
    pub rpc_code: i32,
    pub code: &'static str,
    pub category: &'static str,
    pub message: String,
    pub retryable: bool,
    pub operation_token: Option<String>,
}

impl PublicError {
    pub fn new(
        rpc_code: i32,
        code: &'static str,
        category: &'static str,
        message: impl Into<String>,
        retryable: bool,
    ) -> Self {
        Self {
            rpc_code,
            code,
            category,
            message: bounded_public_text(&message.into(), 512),
            retryable,
            operation_token: None,
        }
    }

    pub fn invalid_request(message: impl Into<String>) -> Self {
        Self::new(
            -32600,
            "RBX_HOST_INVALID_REQUEST",
            "validation",
            message,
            false,
        )
    }

    pub fn invalid_params(message: impl Into<String>) -> Self {
        Self::new(
            -32602,
            "RBX_HOST_INVALID_PARAMS",
            "validation",
            message,
            false,
        )
    }

    pub fn not_initialized() -> Self {
        Self::new(
            -32001,
            "RBX_HOST_NOT_INITIALIZED",
            "lifecycle",
            "Initialize the RBX Control host before requesting state.",
            false,
        )
    }

    #[expect(
        clippy::needless_pass_by_value,
        reason = "the response envelope takes ownership of the caller's JSON-RPC id"
    )]
    pub fn response(&self, id: Value) -> Value {
        json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {
                "code": self.rpc_code,
                "message": self.message,
                "data": {
                    "code": self.code,
                    "category": self.category,
                    "retryable": self.retryable,
                    "operationToken": self.operation_token
                }
            }
        })
    }
}

#[expect(
    clippy::needless_pass_by_value,
    reason = "the response envelope takes ownership of the bounded result value"
)]
pub fn success_response(id: u64, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

pub fn parse_params<T>(params: Option<Value>) -> Result<T, PublicError>
where
    T: for<'de> Deserialize<'de> + Default,
{
    match params {
        None | Some(Value::Null) => Ok(T::default()),
        Some(value) => serde_json::from_value(value).map_err(|_| {
            PublicError::invalid_params("Request parameters do not match the method contract.")
        }),
    }
}

pub fn parse_required_params<T>(params: Option<Value>) -> Result<T, PublicError>
where
    T: for<'de> Deserialize<'de>,
{
    serde_json::from_value(params.unwrap_or(Value::Null)).map_err(|_| {
        PublicError::invalid_params("Request parameters do not match the method contract.")
    })
}

pub fn validate_json_bounds(value: &Value) -> Result<(), PublicError> {
    fn visit(value: &Value, depth: usize) -> Result<(), PublicError> {
        if depth > MAX_NESTING_DEPTH {
            return Err(PublicError::invalid_request(
                "JSON nesting exceeds the protocol limit.",
            ));
        }
        match value {
            Value::String(text) if text.len() > MAX_STRING_BYTES => Err(
                PublicError::invalid_request("A JSON string exceeds the protocol limit."),
            ),
            Value::Array(items) => {
                if items.len() > MAX_ARRAY_ITEMS {
                    return Err(PublicError::invalid_request(
                        "A JSON array exceeds the protocol limit.",
                    ));
                }
                for item in items {
                    visit(item, depth + 1)?;
                }
                Ok(())
            }
            Value::Object(fields) => {
                if fields.len() > MAX_ARRAY_ITEMS {
                    return Err(PublicError::invalid_request(
                        "A JSON object exceeds the protocol limit.",
                    ));
                }
                for (key, item) in fields {
                    if key.len() > MAX_STRING_BYTES {
                        return Err(PublicError::invalid_request(
                            "A JSON property name exceeds the protocol limit.",
                        ));
                    }
                    visit(item, depth + 1)?;
                }
                Ok(())
            }
            _ => Ok(()),
        }
    }

    visit(value, 1)
}

pub fn bounded_public_text(text: &str, maximum_bytes: usize) -> String {
    if text.len() <= maximum_bytes {
        return text.to_owned();
    }
    let mut end = maximum_bytes.saturating_sub(3);
    while !text.is_char_boundary(end) {
        end = end.saturating_sub(1);
    }
    format!("{}...", &text[..end])
}

pub fn now_ms() -> u64 {
    u64::try_from(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis()
            .min(u128::from(MAX_SAFE_REQUEST_ID)),
    )
    .unwrap_or(MAX_SAFE_REQUEST_ID)
}

pub fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

#[must_use]
pub fn protocol_fingerprint() -> String {
    format!("fnv1a64:{:016x}", fnv1a64(SCHEMA_BYTES))
}

#[must_use]
pub fn protocol_fingerprint_for(definition: &ProtocolDefinition) -> String {
    format!("fnv1a64:{:016x}", fnv1a64(definition.schema_bytes))
}

pub fn opaque_token(prefix: &str, session_seed: u64, identity: &str) -> String {
    let mut source = session_seed.to_le_bytes().to_vec();
    source.extend_from_slice(identity.as_bytes());
    format!("{prefix}_{:016x}", fnv1a64(&source))
}

pub fn notification_params(
    session_nonce: &str,
    sequence: u64,
    at_ms: u64,
    fields: impl IntoIterator<Item = (String, Value)>,
) -> Map<String, Value> {
    let mut params = Map::from_iter([
        (
            "sessionNonce".to_owned(),
            Value::String(session_nonce.to_owned()),
        ),
        ("sequence".to_owned(), Value::from(sequence)),
        ("atMs".to_owned(), Value::from(at_ms)),
    ]);
    params.extend(fields);
    params
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fnv_matches_the_standard_test_vector() {
        assert_eq!(fnv1a64(b"hello"), 0xa430_d846_80aa_bd0b);
    }

    #[test]
    fn schema_fingerprint_is_stable_and_tagged() {
        assert!(protocol_fingerprint().starts_with("fnv1a64:"));
        assert_eq!(protocol_fingerprint().len(), 24);
    }

    #[test]
    fn canonical_schema_matches_runtime_methods_notifications_and_limits() {
        let schema: Value =
            serde_json::from_slice(SCHEMA_BYTES).expect("schema must be valid JSON");
        assert_eq!(
            schema.pointer("/properties/protocolVersion/const"),
            Some(&Value::String(PROTOCOL_VERSION.to_owned()))
        );
        assert_eq!(
            schema.pointer("/properties/transport/const"),
            Some(&Value::String("jsonrpc-2.0-utf8-jsonl-stdio".to_owned()))
        );
        let schema_methods = schema
            .pointer("/properties/methods/const")
            .and_then(Value::as_array)
            .expect("methods must be declared")
            .iter()
            .map(|value| value.as_str().expect("method must be a string"))
            .collect::<Vec<_>>();
        let schema_notifications = schema
            .pointer("/properties/notifications/const")
            .and_then(Value::as_array)
            .expect("notifications must be declared")
            .iter()
            .map(|value| value.as_str().expect("notification must be a string"))
            .collect::<Vec<_>>();
        assert_eq!(schema_methods, METHODS);
        assert_eq!(schema_notifications, NOTIFICATIONS);
        assert_eq!(
            schema.pointer("/$defs/protocolLimits/properties/requestLineBytes/const"),
            Some(&Value::from(REQUEST_LINE_BYTES))
        );
        assert_eq!(
            schema.pointer("/$defs/protocolLimits/properties/refreshTimeoutMs/const"),
            Some(&Value::from(REFRESH_TIMEOUT_MS))
        );
        for required_definition in [
            "jsonRpcRequest",
            "jsonRpcSuccessResponse",
            "jsonRpcErrorResponse",
            "serverNotification",
            "snapshot",
            "activeRefresh",
            "terminalRefresh",
        ] {
            assert!(
                schema
                    .pointer(&format!("/$defs/{required_definition}"))
                    .is_some(),
                "missing protocol definition: {required_definition}"
            );
        }
    }

    #[test]
    fn additive_schema_matches_the_exact_v1_1_surface() {
        let schema: Value =
            serde_json::from_slice(SCHEMA_BYTES_1_1).expect("v1.1 schema must be valid JSON");
        assert_eq!(
            schema.pointer("/properties/protocolVersion/const"),
            Some(&Value::String(PROTOCOL_VERSION_1_1.to_owned()))
        );
        let schema_methods = schema
            .pointer("/properties/methods/const")
            .and_then(Value::as_array)
            .expect("v1.1 methods must be declared")
            .iter()
            .map(|value| value.as_str().expect("method must be a string"))
            .collect::<Vec<_>>();
        let schema_notifications = schema
            .pointer("/properties/notifications/const")
            .and_then(Value::as_array)
            .expect("v1.1 notifications must be declared")
            .iter()
            .map(|value| value.as_str().expect("notification must be a string"))
            .collect::<Vec<_>>();
        assert_eq!(schema_methods, METHODS_1_1);
        assert_eq!(schema_notifications, NOTIFICATIONS);
        assert_eq!(
            schema.pointer(
                "/$defs/initializeParams/properties/capabilities/properties/required/const"
            ),
            Some(&json!([
                "notifications",
                "cancellation",
                "context_read_only"
            ]))
        );
        assert_eq!(
            IMPLEMENTED_CAPABILITIES_1_1,
            [
                "notifications",
                "cancellation",
                "read_only_observation",
                "context_read_only"
            ]
        );
        for required_definition in [
            "contextRoutesParams",
            "contextResolveParams",
            "contextSearchParams",
            "contextDocumentGetParams",
            "contextEntityGetParams",
            "contextSourceStatusParams",
            "contextPlan",
        ] {
            assert!(
                schema
                    .pointer(&format!("/$defs/{required_definition}"))
                    .is_some(),
                "missing v1.1 protocol definition: {required_definition}"
            );
        }
    }

    #[test]
    fn additive_context_schema_pins_enums_and_cross_boundary_limits() {
        let schema: Value =
            serde_json::from_slice(SCHEMA_BYTES_1_1).expect("v1.1 schema must be valid JSON");
        assert_eq!(
            schema.pointer("/$defs/safeId/allOf/0/not/pattern"),
            Some(&Value::from("^[a-z]+_[a-f0-9]{16}$"))
        );
        assert_eq!(
            schema.pointer("/$defs/safeId/allOf/1/not/pattern"),
            Some(&Value::from(
                "^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$"
            ))
        );
        assert_eq!(
            schema.pointer("/$defs/contextUnknownCode/not/pattern"),
            Some(&Value::from("^[A-Z]+_[A-F0-9]{16}$"))
        );
        assert_eq!(
            schema.pointer("/$defs/contextPlanUnknown/properties/code/$ref"),
            Some(&Value::from("#/$defs/contextUnknownCode"))
        );
        assert_eq!(
            schema.pointer("/$defs/contextPlanSource/properties/verificationState/enum"),
            Some(&json!([
                "verified",
                "partial",
                "requires_verification",
                "unknown"
            ]))
        );
        assert_eq!(
            schema.pointer("/$defs/contextClassification/properties/questionType/enum"),
            Some(&json!([
                "implementation",
                "debugging",
                "review",
                "testing",
                "documentation",
                "research",
                "packaging",
                "security",
                "performance",
                "tooling",
                "release",
                "historical"
            ]))
        );
        assert_eq!(
            schema.pointer("/$defs/contextPlanConflict/properties/confidence/enum"),
            Some(&json!(["high", "medium", "low", "unknown"]))
        );
        assert_eq!(
            schema.pointer("/$defs/contextPlanConflict/properties/blockingImpact/enum"),
            Some(&json!(["blocking", "non_blocking", "unknown"]))
        );
        assert_eq!(
            schema.pointer("/$defs/contextDocumentResult/properties/content/maxLength"),
            Some(&Value::from(MAX_STRING_BYTES))
        );
        for pointer in [
            "/$defs/contextPlan/properties/currentCapabilities/items/maxLength",
            "/$defs/contextPlan/properties/currentLimitations/items/maxLength",
        ] {
            assert_eq!(schema.pointer(pointer), Some(&Value::from(256)));
        }
        assert_eq!(
            schema.pointer("/$defs/contextPlan/properties/estimatedContextBytes/maximum"),
            Some(&Value::from(65_536))
        );
        assert_eq!(
            schema.pointer("/$defs/contextSourceStatus/properties/retrievedAt/maxLength"),
            Some(&Value::from(64))
        );
    }

    #[test]
    fn negotiation_is_closed_to_the_two_published_protocols() {
        assert_eq!(protocol_definition(PROTOCOL_VERSION), Some(&PROTOCOL_V1_0));
        assert_eq!(
            protocol_definition(PROTOCOL_VERSION_1_1),
            Some(&PROTOCOL_V1_1)
        );
        assert_eq!(protocol_definition("1.2"), None);
        assert_eq!(protocol_definition("2.0"), None);
    }

    #[test]
    fn shared_fixtures_pin_exact_schema_bytes_and_pascal_case_lifecycle() {
        let fixtures: Value =
            serde_json::from_slice(FIXTURE_BYTES).expect("fixtures must be valid JSON");
        assert_eq!(fixtures["protocolVersion"], PROTOCOL_VERSION);
        assert_eq!(fixtures["protocolFingerprint"], protocol_fingerprint());
        assert_eq!(
            fixtures["valid"]["initializeResponse"]["result"]["protocolFingerprint"],
            protocol_fingerprint()
        );
        assert!(
            fixtures["valid"]["snapshotResponse"]["result"]
                .get("lastRefresh")
                .is_some()
        );
        assert_eq!(
            fixtures["valid"]["refreshStartResponse"]["result"]["state"],
            "Queued"
        );
        assert_eq!(
            fixtures["valid"]["refreshCancelResponse"]["result"]["state"],
            "Cancelling"
        );
        assert_eq!(
            fixtures["valid"]["refreshCompletedNotification"]["params"]["state"],
            "Completed"
        );
        assert_eq!(
            fixtures["valid"]["refreshCompletedNotification"]["params"]["outcome"],
            "Cancelled"
        );
        assert_eq!(
            fixtures["invalid"]["lowercaseRefreshStateResponse"]["result"]["state"],
            "queued"
        );
        assert_eq!(
            fixtures["invalid"]["lowercaseRefreshOutcomeNotification"]["params"]["outcome"],
            "cancelled"
        );
    }

    #[test]
    fn additive_fixtures_pin_the_v1_1_schema_and_context_shape() {
        let fixtures: Value =
            serde_json::from_slice(FIXTURE_BYTES_1_1).expect("v1.1 fixtures must be valid JSON");
        let fingerprint = protocol_fingerprint_for(&PROTOCOL_V1_1);
        assert_eq!(fingerprint, "fnv1a64:b9db77ec85f8093a");
        assert_eq!(fixtures["protocolVersion"], PROTOCOL_VERSION_1_1);
        assert_eq!(fixtures["protocolFingerprint"], fingerprint);
        assert_eq!(
            fixtures["valid"]["initializeResponse"]["result"]["implementedCapabilities"],
            json!([
                "notifications",
                "cancellation",
                "read_only_observation",
                "context_read_only"
            ])
        );
        let plan = &fixtures["valid"]["contextResolveResponse"]["result"];
        let expected = [
            "projectToken",
            "question",
            "classification",
            "routes",
            "entities",
            "documents",
            "sections",
            "codeSearches",
            "tests",
            "officialSources",
            "conflicts",
            "unknowns",
            "verificationState",
            "estimatedContextBytes",
            "currentCapabilities",
            "currentLimitations",
        ];
        let object = plan
            .as_object()
            .expect("fixture context plan must be an object");
        assert_eq!(object.len(), expected.len());
        assert!(expected.iter().all(|field| object.contains_key(*field)));
    }

    #[test]
    fn bounds_reject_deep_and_large_values() {
        let mut deep = Value::Null;
        for _ in 0..=MAX_NESTING_DEPTH {
            deep = json!([deep]);
        }
        assert!(validate_json_bounds(&deep).is_err());
        assert!(validate_json_bounds(&Value::String("x".repeat(MAX_STRING_BYTES + 1))).is_err());
    }
}
