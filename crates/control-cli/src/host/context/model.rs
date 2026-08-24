use serde::{Deserialize, Serialize};

fn deserialize_optional_non_null<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

pub const MAX_CONTEXT_QUESTION_BYTES: usize = 1_024;
pub const MAX_CONTEXT_QUERY_BYTES: usize = 512;
pub const MAX_CONTEXT_PLAN_BYTES: usize = 65_536;
pub const MAX_CONTEXT_ROUTES: usize = 8;
pub const MAX_CONTEXT_ENTITIES: usize = 4;
pub const MAX_CONTEXT_DOCUMENTS: usize = 8;
pub const MAX_CONTEXT_SECTIONS: usize = 12;
pub const MAX_CONTEXT_SEARCHES: usize = 12;
pub const MAX_CONTEXT_SOURCES: usize = 5;
pub const MAX_CONTEXT_CONFLICTS: usize = 8;
pub const MAX_CONTEXT_UNKNOWNS: usize = 8;
pub const MAX_CONTEXT_CAPABILITIES: usize = 16;
pub const MAX_CONTEXT_CAPABILITY_TEXT_BYTES: usize = 256;
pub const MAX_CONTEXT_ROUTE_PAGE_SIZE: usize = 50;
pub const MAX_CONTEXT_SEARCH_RESULTS: usize = 20;
pub const MAX_CONTEXT_SOURCE_PAGE_SIZE: usize = 20;
pub const MAX_CONTEXT_DOCUMENT_BYTES: usize = 4_096;

pub(super) fn is_context_safe_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .as_bytes()
            .first()
            .is_some_and(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
        && value.bytes().all(|byte| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'.' | b'_' | b'-')
        })
        && !is_opaque_context_token_shape(value)
        && !is_opaque_uuid_shape(value)
}

fn is_context_unknown_code(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value.as_bytes().first().is_some_and(u8::is_ascii_uppercase)
        && value
            .bytes()
            .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit() || byte == b'_')
        && !is_opaque_context_token_shape(value)
}

fn is_opaque_context_token_shape(value: &str) -> bool {
    value.split_once('_').is_some_and(|(prefix, suffix)| {
        !prefix.is_empty()
            && prefix.bytes().all(|byte| byte.is_ascii_alphabetic())
            && suffix.len() == 16
            && suffix.bytes().all(|byte| byte.is_ascii_hexdigit())
    })
}

fn is_opaque_uuid_shape(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                *byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ContextRoutesParams {
    pub project_token: String,
    #[serde(default)]
    pub offset: usize,
    #[serde(default, deserialize_with = "deserialize_optional_non_null")]
    pub limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ContextResolveParams {
    pub project_token: String,
    pub question: String,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ContextSearchScope {
    All,
    Routes,
    Documents,
    Sections,
    Entities,
    Sources,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ContextSearchParams {
    pub project_token: String,
    pub query: String,
    #[serde(default, deserialize_with = "deserialize_optional_non_null")]
    pub scope: Option<ContextSearchScope>,
    #[serde(default, deserialize_with = "deserialize_optional_non_null")]
    pub limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ContextDocumentGetParams {
    pub project_token: String,
    pub document_token: String,
    #[serde(default, deserialize_with = "deserialize_optional_non_null")]
    pub section_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ContextEntityGetParams {
    pub project_token: String,
    pub entity_token: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ContextSourceStatusParams {
    pub project_token: String,
    #[serde(default, deserialize_with = "deserialize_optional_non_null")]
    pub source_id: Option<String>,
    #[serde(default)]
    pub offset: usize,
    #[serde(default, deserialize_with = "deserialize_optional_non_null")]
    pub limit: Option<usize>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextRoutesResult {
    pub project_token: String,
    pub routes: Vec<ContextRouteCatalogItem>,
    pub offset: usize,
    pub limit: usize,
    pub total: usize,
    pub next_offset: Option<usize>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextRouteCatalogItem {
    pub id: String,
    pub title: String,
    pub scope: String,
    pub status: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextPlan {
    pub project_token: String,
    pub question: String,
    pub classification: ContextClassification,
    pub routes: Vec<ContextPlanRoute>,
    pub entities: Vec<ContextPlanEntity>,
    pub documents: Vec<ContextPlanDocument>,
    pub sections: Vec<ContextPlanSection>,
    pub code_searches: Vec<ContextPlanSearch>,
    pub tests: Vec<ContextPlanSearch>,
    pub official_sources: Vec<ContextPlanSource>,
    pub conflicts: Vec<ContextPlanConflict>,
    pub unknowns: Vec<ContextPlanUnknown>,
    pub verification_state: ContextVerificationState,
    pub estimated_context_bytes: usize,
    pub current_capabilities: Vec<String>,
    pub current_limitations: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextClassification {
    pub top_level_class: String,
    pub question_type: String,
    pub scope: ContextQuestionScope,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ContextQuestionScope {
    Harness,
    RobloxGame,
    Mixed,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextPlanRoute {
    pub id: String,
    pub title: String,
    pub required: bool,
    pub reason: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextPlanEntity {
    pub token: String,
    pub id: String,
    pub entity_type: String,
    pub display_name: String,
    pub status: String,
    pub reason: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextPlanDocument {
    pub token: String,
    pub id: String,
    pub title: String,
    pub required: bool,
    pub reason: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextPlanSection {
    pub document_token: String,
    pub document_id: String,
    pub section_id: String,
    pub heading: String,
    pub reason: String,
}

#[derive(Debug, Serialize)]
pub struct ContextPlanSearch {
    pub query: String,
    pub reason: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextPlanSource {
    pub id: String,
    pub title: String,
    pub verification_state: ContextVerificationState,
    pub reason: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextPlanConflict {
    pub id: String,
    pub claim: String,
    pub confidence: ContextConflictConfidence,
    pub blocking_impact: ContextBlockingImpact,
    pub next_verification_action: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ContextConflictConfidence {
    High,
    Medium,
    Low,
    Unknown,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ContextBlockingImpact {
    Blocking,
    NonBlocking,
    Unknown,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextPlanUnknown {
    pub code: ContextUnknownCode,
    pub message: String,
    pub next_verification_action: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ContextUnknownCode {
    RouteNotConfirmed,
    EntityNotConfirmed,
    OfficialSourceRequiresVerification,
    SelectionTruncated,
}

impl ContextUnknownCode {
    fn as_str(self) -> &'static str {
        match self {
            Self::RouteNotConfirmed => "CONTEXT_ROUTE_NOT_CONFIRMED",
            Self::EntityNotConfirmed => "CONTEXT_ENTITY_NOT_CONFIRMED",
            Self::OfficialSourceRequiresVerification => {
                "CONTEXT_OFFICIAL_SOURCE_REQUIRES_VERIFICATION"
            }
            Self::SelectionTruncated => "CONTEXT_SELECTION_TRUNCATED",
        }
    }
}

impl Serialize for ContextUnknownCode {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        let code = self.as_str();
        debug_assert!(is_context_unknown_code(code));
        serializer.serialize_str(code)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ContextVerificationState {
    Verified,
    Partial,
    RequiresVerification,
    Unknown,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextSearchResult {
    pub project_token: String,
    pub query: String,
    pub matches: Vec<ContextSearchMatch>,
    pub truncated: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextSearchMatch {
    pub kind: String,
    pub id: String,
    pub title: String,
    pub token: Option<String>,
    pub reason: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextDocumentResult {
    pub project_token: String,
    pub document_token: String,
    pub document_id: String,
    pub title: String,
    pub section_id: Option<String>,
    pub content: String,
    pub content_hash: String,
    pub truncated: bool,
    pub sanitized: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextEntityResult {
    pub project_token: String,
    pub entity_token: String,
    pub entity_type: String,
    pub id: String,
    pub display_name: String,
    pub aliases: Vec<String>,
    pub tags: Vec<String>,
    pub source_paths: Vec<String>,
    pub configuration_paths: Vec<String>,
    pub data_model_paths: Vec<String>,
    pub documents: Vec<String>,
    pub tests: Vec<String>,
    pub owner: Option<String>,
    pub status: String,
    pub last_indexed_commit: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextSourceStatusResult {
    pub project_token: String,
    pub sources: Vec<ContextSourceStatus>,
    pub offset: usize,
    pub limit: usize,
    pub total: usize,
    pub next_offset: Option<usize>,
    pub cache_available: bool,
    pub online_available: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextSourceStatus {
    pub id: String,
    pub title: String,
    pub publisher: String,
    pub canonical_url: String,
    pub verification_state: String,
    pub retrieved_at: Option<String>,
    pub known_limitations: Vec<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_identifier_domains_do_not_overlap_opaque_tokens() {
        assert!(is_context_safe_id("project.architecture"));
        assert!(!is_context_safe_id("project_0123456789abcdef"));
        assert!(!is_context_safe_id("01234567-89ab-cdef-0123-456789abcdef"));
        assert!(is_context_unknown_code("CONTEXT_ENTITY_NOT_CONFIRMED"));
        assert!(!is_context_unknown_code("PROJECT_0123456789ABCDEF"));
        assert_eq!(
            serde_json::to_value(ContextUnknownCode::EntityNotConfirmed)
                .expect("unknown code should serialize"),
            "CONTEXT_ENTITY_NOT_CONFIRMED"
        );
    }
}
