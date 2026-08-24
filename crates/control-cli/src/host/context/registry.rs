use std::{
    collections::{HashMap, HashSet},
    io::Cursor,
};

use serde::Deserialize;
use serde_json::Value;

use super::model::{
    ContextBlockingImpact, ContextConflictConfidence, ContextVerificationState,
    MAX_CONTEXT_CONFLICTS, MAX_CONTEXT_DOCUMENTS, MAX_CONTEXT_ENTITIES, MAX_CONTEXT_PLAN_BYTES,
    MAX_CONTEXT_QUERY_BYTES, MAX_CONTEXT_QUESTION_BYTES, MAX_CONTEXT_ROUTES, MAX_CONTEXT_SEARCHES,
    MAX_CONTEXT_SECTIONS, MAX_CONTEXT_SOURCES, MAX_CONTEXT_UNKNOWNS, is_context_safe_id,
};
use crate::host::{protocol::opaque_token, sha256::digest_reader};

const ROUTES_JSON: &str = include_str!("../../../../../context/context-routes.json");
const ENTITIES_JSON: &str = include_str!("../../../../../context/context-entities.json");
const SECTIONS_JSON: &str = include_str!("../../../../../context/context-sections.json");
const SOURCES_JSON: &str = include_str!("../../../../../context/context-sources.json");
const CONFLICTS_JSON: &str = include_str!("../../../../../context/context-conflicts.json");
const QUESTION_TYPES: &[&str] = &[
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
    "historical",
];
const TOP_LEVEL_CLASSES: &[&str] = &[
    "harness",
    "roblox-platform",
    "game-system",
    "game-entity",
    "project-architecture",
    "code-quality",
    "security",
    "performance",
    "testing",
    "debugging",
    "tooling",
    "packaging",
    "assets",
    "release",
    "documentation",
    "historical",
];
const DOCUMENT_STATUSES: &[&str] = &[
    "current",
    "current-read-only",
    "planned-inactive",
    "planned-unaccepted",
    "template",
];
const DOCUMENT_SCOPES: &[&str] = &[
    "desktop-packaging",
    "documentation",
    "game-entity",
    "game-system",
    "harness",
    "host-errors",
    "packaging",
    "project-architecture",
    "roblox-platform",
    "rojo-control",
    "security-architecture",
    "studio-control",
    "test-orchestration",
];

struct EmbeddedDocument {
    file: &'static str,
    content: &'static str,
}

const EMBEDDED_DOCUMENTS: &[EmbeddedDocument] = &[
    EmbeddedDocument {
        file: "docs/context/README.md",
        content: include_str!("../../../../../docs/context/README.md"),
    },
    EmbeddedDocument {
        file: "docs/context/CONTEXT_ROUTER.md",
        content: include_str!("../../../../../docs/context/CONTEXT_ROUTER.md"),
    },
    EmbeddedDocument {
        file: "docs/context/SOURCE_OF_TRUTH.md",
        content: include_str!("../../../../../docs/context/SOURCE_OF_TRUTH.md"),
    },
    EmbeddedDocument {
        file: "docs/context/CURRENT_ARCHITECTURE.md",
        content: include_str!("../../../../../docs/context/CURRENT_ARCHITECTURE.md"),
    },
    EmbeddedDocument {
        file: "docs/context/IMPLEMENTATION_INVARIANTS.md",
        content: include_str!("../../../../../docs/context/IMPLEMENTATION_INVARIANTS.md"),
    },
    EmbeddedDocument {
        file: "docs/context/CONTEXT_LOADING_POLICY.md",
        content: include_str!("../../../../../docs/context/CONTEXT_LOADING_POLICY.md"),
    },
    EmbeddedDocument {
        file: "docs/context/STATUS_VOCABULARY.md",
        content: include_str!("../../../../../docs/context/STATUS_VOCABULARY.md"),
    },
    EmbeddedDocument {
        file: "docs/context/HOST_PROVIDER_EVIDENCE_MODEL.md",
        content: include_str!("../../../../../docs/context/HOST_PROVIDER_EVIDENCE_MODEL.md"),
    },
    EmbeddedDocument {
        file: "docs/context/PACKAGING_CONTEXT.md",
        content: include_str!("../../../../../docs/context/PACKAGING_CONTEXT.md"),
    },
    EmbeddedDocument {
        file: "docs/context/ROBLOX_PLATFORM_CONTEXT.md",
        content: include_str!("../../../../../docs/context/ROBLOX_PLATFORM_CONTEXT.md"),
    },
    EmbeddedDocument {
        file: "docs/context/GAME_SYSTEM_CONTEXT.md",
        content: include_str!("../../../../../docs/context/GAME_SYSTEM_CONTEXT.md"),
    },
    EmbeddedDocument {
        file: "docs/context/ENTITY_CONTEXT.md",
        content: include_str!("../../../../../docs/context/ENTITY_CONTEXT.md"),
    },
    EmbeddedDocument {
        file: "docs/context/ERROR_CATALOG.md",
        content: include_str!("../../../../../docs/context/ERROR_CATALOG.md"),
    },
    EmbeddedDocument {
        file: "docs/context/KNOWN_LIMITATIONS.md",
        content: include_str!("../../../../../docs/context/KNOWN_LIMITATIONS.md"),
    },
    EmbeddedDocument {
        file: "docs/context/MUTATION_AUTHORIZATION_MODEL.md",
        content: include_str!("../../../../../docs/context/MUTATION_AUTHORIZATION_MODEL.md"),
    },
    EmbeddedDocument {
        file: "docs/context/PACKAGING_RUNTIME_CONTRACT.md",
        content: include_str!("../../../../../docs/context/PACKAGING_RUNTIME_CONTRACT.md"),
    },
    EmbeddedDocument {
        file: "docs/context/ROJO_AUTHORITY_AND_SYNC.md",
        content: include_str!("../../../../../docs/context/ROJO_AUTHORITY_AND_SYNC.md"),
    },
    EmbeddedDocument {
        file: "docs/context/STUDIO_CONTROL_CONTRACT.md",
        content: include_str!("../../../../../docs/context/STUDIO_CONTROL_CONTRACT.md"),
    },
    EmbeddedDocument {
        file: "docs/context/TEST_EXECUTION_POLICY.md",
        content: include_str!("../../../../../docs/context/TEST_EXECUTION_POLICY.md"),
    },
    EmbeddedDocument {
        file: "docs/context/templates/TOPIC_CONTEXT_TEMPLATE.md",
        content: include_str!("../../../../../docs/context/templates/TOPIC_CONTEXT_TEMPLATE.md"),
    },
    EmbeddedDocument {
        file: "docs/context/templates/FEATURE_CONTEXT_TEMPLATE.md",
        content: include_str!("../../../../../docs/context/templates/FEATURE_CONTEXT_TEMPLATE.md"),
    },
    EmbeddedDocument {
        file: "docs/context/templates/ENTITY_CONTEXT_TEMPLATE.md",
        content: include_str!("../../../../../docs/context/templates/ENTITY_CONTEXT_TEMPLATE.md"),
    },
    EmbeddedDocument {
        file: "docs/context/templates/VEHICLE_CONTEXT_TEMPLATE.md",
        content: include_str!("../../../../../docs/context/templates/VEHICLE_CONTEXT_TEMPLATE.md"),
    },
    EmbeddedDocument {
        file: "docs/context/templates/WEAPON_CONTEXT_TEMPLATE.md",
        content: include_str!("../../../../../docs/context/templates/WEAPON_CONTEXT_TEMPLATE.md"),
    },
    EmbeddedDocument {
        file: "docs/context/templates/SYSTEM_CONTEXT_TEMPLATE.md",
        content: include_str!("../../../../../docs/context/templates/SYSTEM_CONTEXT_TEMPLATE.md"),
    },
    EmbeddedDocument {
        file: "docs/context/templates/SOURCE_RESEARCH_TEMPLATE.md",
        content: include_str!("../../../../../docs/context/templates/SOURCE_RESEARCH_TEMPLATE.md"),
    },
];

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RouteRegistryFile {
    version: u32,
    limits: RegistryLimits,
    routes: Vec<RouteRecord>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RegistryLimits {
    pub max_question_bytes: usize,
    pub max_selected_routes: usize,
    pub max_selected_entities: usize,
    pub max_selected_documents: usize,
    pub max_selected_sections: usize,
    pub router_documents: usize,
    pub source_of_truth_documents: usize,
    pub required_domain_documents: usize,
    pub entity_documents: usize,
    pub optional_project_documents: usize,
    pub official_source_excerpts: usize,
    pub code_search_results: usize,
    pub test_search_results: usize,
    pub max_conflicts: usize,
    pub max_unknowns: usize,
    pub max_plan_bytes: usize,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RouteRecord {
    pub id: String,
    pub title: String,
    pub aliases: Vec<String>,
    pub keywords: Vec<String>,
    pub question_types: Vec<String>,
    pub scope: String,
    pub required_documents: Vec<String>,
    pub optional_documents: Vec<String>,
    pub required_sections: Vec<String>,
    pub optional_sections: Vec<String>,
    pub code_search_hints: Vec<String>,
    pub test_search_hints: Vec<String>,
    pub entity_types: Vec<String>,
    pub official_source_areas: Vec<String>,
    pub max_documents: usize,
    pub max_source_snippets: usize,
    pub status: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EntityRegistryFile {
    version: u32,
    last_indexed_commit: Option<String>,
    entity_types: Vec<String>,
    entity_type_routes: HashMap<String, String>,
    entities: Vec<EntityRecord>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct EntityRecord {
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

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SectionRegistryFile {
    version: u32,
    generated_from: GeneratedFrom,
    documents: Vec<DocumentRecord>,
    sections: Vec<SectionRecord>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GeneratedFrom {
    source_digest: String,
    algorithm: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DocumentRecord {
    pub id: String,
    pub title: String,
    pub file: String,
    pub scope: String,
    pub status: String,
    pub aliases: Vec<String>,
    pub routes: Vec<String>,
    pub content_hash: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SectionRecord {
    pub document_id: String,
    pub section_id: String,
    pub heading: String,
    pub file: String,
    pub line_start: usize,
    pub line_end: usize,
    pub byte_start: usize,
    pub byte_end: usize,
    pub content_hash: String,
    pub aliases: Vec<String>,
    pub related_routes: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct SourceRegistryFile {
    version: u32,
    cache: SourceCache,
    sources: Vec<SourceRecord>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SourceCache {
    path_base: String,
    root: String,
    directories: Vec<String>,
    online_policy: Value,
    offline_policy: Value,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SourceRecord {
    pub id: String,
    pub title: String,
    pub publisher: String,
    pub source_type: String,
    pub topics: Vec<String>,
    pub canonical_url: String,
    pub allowed_host: String,
    pub cache_class: String,
    pub retrieved_at: Option<String>,
    pub published_or_updated_at: Option<String>,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    pub sha256: Option<String>,
    pub verification_status: String,
    pub known_limitations: Vec<String>,
    pub related_apis: Vec<String>,
    pub related_routes: Vec<String>,
    pub related_project_files: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct ConflictRegistryFile {
    version: u32,
    conflicts: Vec<ConflictRecord>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ConflictRecord {
    pub id: String,
    pub claim: String,
    pub conflicting_sources: Vec<String>,
    pub affected_routes: Vec<String>,
    pub current_behavior: String,
    pub intended_behavior: String,
    pub confidence: ContextConflictConfidence,
    pub blocking_impact: ContextBlockingImpact,
    pub next_verification_action: String,
    pub status: String,
}

pub(super) struct ContextRegistry {
    pub limits: RegistryLimits,
    pub routes: Vec<RouteRecord>,
    pub entity_types: Vec<String>,
    pub entity_type_routes: HashMap<String, String>,
    pub entities: Vec<EntityRecord>,
    pub documents: Vec<DocumentRecord>,
    pub sections: Vec<SectionRecord>,
    pub sources: Vec<SourceRecord>,
    pub conflicts: Vec<ConflictRecord>,
    pub document_tokens: HashMap<String, usize>,
    pub entity_tokens: HashMap<String, usize>,
    document_contents: HashMap<String, &'static str>,
}

impl ContextRegistry {
    pub fn load(session_seed: u64) -> Result<Self, String> {
        let routes: RouteRegistryFile = parse_registry(ROUTES_JSON, "route")?;
        let entities: EntityRegistryFile = parse_registry(ENTITIES_JSON, "entity")?;
        let sections: SectionRegistryFile = parse_registry(SECTIONS_JSON, "section")?;
        let sources: SourceRegistryFile = parse_registry(SOURCES_JSON, "source")?;
        let conflicts: ConflictRegistryFile = parse_registry(CONFLICTS_JSON, "conflict")?;
        if [
            routes.version,
            entities.version,
            sections.version,
            sources.version,
            conflicts.version,
        ]
        .iter()
        .any(|version| *version != 1)
        {
            return Err("An embedded context registry version is unsupported.".to_owned());
        }
        validate_limits(&routes.limits)?;
        validate_registry_counts(
            routes.routes.len(),
            entities.entities.len(),
            sections.documents.len(),
            sections.sections.len(),
            sources.sources.len(),
            conflicts.conflicts.len(),
        )?;

        let embedded = EMBEDDED_DOCUMENTS
            .iter()
            .map(|document| (document.file.to_owned(), document.content))
            .collect::<HashMap<_, _>>();
        validate_generated_from(&sections.generated_from)?;
        validate_documents(&sections.documents, &embedded)?;
        validate_sections(&sections.sections, &sections.documents, &embedded)?;
        validate_routes(
            &routes.routes,
            &sections.documents,
            &sections.sections,
            &entities.entity_types,
        )?;
        validate_entity_registry(&entities, &sections.documents, &routes.routes)?;
        validate_source_cache(&sources.cache)?;
        validate_sources(&sources.sources, &sources.cache.directories, &routes.routes)?;
        validate_conflicts(&conflicts.conflicts, &routes.routes)?;

        let document_tokens = sections
            .documents
            .iter()
            .enumerate()
            .map(|(index, document)| (opaque_token("doc", session_seed, &document.id), index))
            .collect();
        let entity_tokens = entities
            .entities
            .iter()
            .enumerate()
            .filter(|(_, entity)| entity.status == "confirmed")
            .map(|(index, entity)| {
                (
                    opaque_token(
                        "ent",
                        session_seed,
                        &format!("{}:{}", entity.entity_type, entity.id),
                    ),
                    index,
                )
            })
            .collect();

        Ok(Self {
            limits: routes.limits,
            routes: routes.routes,
            entity_types: entities.entity_types,
            entity_type_routes: entities.entity_type_routes,
            entities: entities.entities,
            documents: sections.documents,
            sections: sections.sections,
            sources: sources.sources,
            conflicts: conflicts.conflicts,
            document_tokens,
            entity_tokens,
            document_contents: embedded,
        })
    }

    pub fn document_content(&self, file: &str) -> Option<&'static str> {
        self.document_contents.get(file).copied()
    }

    pub fn document_token(&self, document_id: &str) -> Option<&str> {
        self.document_tokens.iter().find_map(|(token, index)| {
            (self.documents[*index].id == document_id).then_some(token.as_str())
        })
    }

    pub fn entity_token(&self, entity_type: &str, entity_id: &str) -> Option<&str> {
        self.entity_tokens.iter().find_map(|(token, index)| {
            let entity = &self.entities[*index];
            (entity.entity_type == entity_type && entity.id == entity_id).then_some(token.as_str())
        })
    }
}

pub(super) fn source_verification_state(status: &str) -> Option<ContextVerificationState> {
    match status {
        "verified-current" => Some(ContextVerificationState::Verified),
        "verified-with-limitations" => Some(ContextVerificationState::Partial),
        "needs-review" | "conflicted" | "superseded" | "removed" | "unavailable" | "unverified"
        | "project-specific" => Some(ContextVerificationState::RequiresVerification),
        "not-applicable" => Some(ContextVerificationState::Unknown),
        _ => None,
    }
}

fn parse_registry<T: for<'de> Deserialize<'de>>(content: &str, label: &str) -> Result<T, String> {
    serde_json::from_str(content)
        .map_err(|_| format!("The embedded {label} context registry is invalid."))
}

fn validate_limits(limits: &RegistryLimits) -> Result<(), String> {
    if limits.max_question_bytes != MAX_CONTEXT_QUESTION_BYTES
        || limits.max_selected_routes != MAX_CONTEXT_ROUTES
        || limits.max_selected_entities != MAX_CONTEXT_ENTITIES
        || limits.max_selected_documents != MAX_CONTEXT_DOCUMENTS
        || limits.max_selected_sections != MAX_CONTEXT_SECTIONS
        || limits.router_documents != 1
        || limits.source_of_truth_documents != 1
        || limits.required_domain_documents != 3
        || limits.entity_documents != 2
        || limits.optional_project_documents != 2
        || limits.official_source_excerpts != MAX_CONTEXT_SOURCES
        || limits.code_search_results != MAX_CONTEXT_SEARCHES
        || limits.test_search_results != MAX_CONTEXT_SEARCHES
        || limits.max_conflicts != MAX_CONTEXT_CONFLICTS
        || limits.max_unknowns != MAX_CONTEXT_UNKNOWNS
        || limits.max_plan_bytes != MAX_CONTEXT_PLAN_BYTES
    {
        return Err("The embedded context loading limits are incompatible.".to_owned());
    }
    Ok(())
}

fn validate_generated_from(generated: &GeneratedFrom) -> Result<(), String> {
    if !valid_sha256(&generated.source_digest)
        || generated.algorithm != "sha256-path-content-manifest-v1"
    {
        return Err("The embedded context section provenance is invalid.".to_owned());
    }
    Ok(())
}

fn validate_registry_counts(
    routes: usize,
    entities: usize,
    documents: usize,
    sections: usize,
    sources: usize,
    conflicts: usize,
) -> Result<(), String> {
    if routes == 0
        || routes > 512
        || entities > 128
        || documents == 0
        || documents > 64
        || sections == 0
        || sections > 1_024
        || sources == 0
        || sources > 64
        || conflicts > 64
    {
        return Err("An embedded context registry exceeds its internal bounds.".to_owned());
    }
    Ok(())
}

fn validate_routes(
    routes: &[RouteRecord],
    documents: &[DocumentRecord],
    sections: &[SectionRecord],
    entity_types: &[String],
) -> Result<(), String> {
    let document_ids = documents
        .iter()
        .map(|document| document.id.as_str())
        .collect::<HashSet<_>>();
    let section_refs = sections
        .iter()
        .map(|section| format!("{}#{}", section.document_id, section.section_id))
        .collect::<HashSet<_>>();
    let entity_types = entity_types
        .iter()
        .map(String::as_str)
        .collect::<HashSet<_>>();
    let mut route_ids = HashSet::new();
    for route in routes {
        if !valid_id(&route.id)
            || !bounded_text(&route.title, 256)
            || !TOP_LEVEL_CLASSES.contains(&route.scope.as_str())
            || !["active", "planned", "disabled"].contains(&route.status.as_str())
            || !route_ids.insert(route.id.as_str())
            || route.max_documents == 0
            || route.max_documents > MAX_CONTEXT_DOCUMENTS
            || route.max_source_snippets > MAX_CONTEXT_SOURCES
            || !bounded_list(&route.aliases, 32, MAX_CONTEXT_QUERY_BYTES)
            || !bounded_list(&route.keywords, 32, MAX_CONTEXT_QUERY_BYTES)
            || !bounded_enum_list(&route.question_types, QUESTION_TYPES, QUESTION_TYPES.len())
            || !bounded_list(
                &route.code_search_hints,
                MAX_CONTEXT_SEARCHES,
                MAX_CONTEXT_QUERY_BYTES,
            )
            || !bounded_list(
                &route.test_search_hints,
                MAX_CONTEXT_SEARCHES,
                MAX_CONTEXT_QUERY_BYTES,
            )
            || !bounded_list(&route.entity_types, 128, 64)
            || route
                .entity_types
                .iter()
                .any(|entity_type| !entity_types.contains(entity_type.as_str()))
            || !bounded_list(&route.official_source_areas, 16, 128)
            || route
                .required_documents
                .iter()
                .chain(&route.optional_documents)
                .any(|reference| !document_ids.contains(document_reference_id(reference)))
            || route
                .required_sections
                .iter()
                .chain(&route.optional_sections)
                .any(|reference| !section_refs.contains(reference))
        {
            return Err("An embedded context route violates the registry contract.".to_owned());
        }
    }
    Ok(())
}

fn validate_documents(
    documents: &[DocumentRecord],
    embedded: &HashMap<String, &'static str>,
) -> Result<(), String> {
    let mut ids = HashSet::new();
    let mut files = HashSet::new();
    for document in documents {
        let Some(content) = embedded.get(&document.file) else {
            return Err("A context document is not embedded in the host.".to_owned());
        };
        let normalized = normalize_lf(content);
        let digest = sha256_text(&normalized)?;
        if !valid_id(&document.id)
            || !bounded_text(&document.title, 256)
            || !safe_repo_relative_path(&document.file)
            || !DOCUMENT_SCOPES.contains(&document.scope.as_str())
            || !DOCUMENT_STATUSES.contains(&document.status.as_str())
            || !bounded_list(&document.aliases, 32, 256)
            || !bounded_list(&document.routes, 256, 128)
            || document.content_hash != digest
            || !ids.insert(document.id.as_str())
            || !files.insert(document.file.as_str())
        {
            return Err("An embedded context document violates the registry contract.".to_owned());
        }
    }
    Ok(())
}

fn validate_sections(
    sections: &[SectionRecord],
    documents: &[DocumentRecord],
    embedded: &HashMap<String, &'static str>,
) -> Result<(), String> {
    let document_ids = documents
        .iter()
        .map(|document| document.id.as_str())
        .collect::<HashSet<_>>();
    let mut ids = HashSet::new();
    for section in sections {
        let Some(content) = embedded.get(&section.file) else {
            return Err("A context section references a non-embedded document.".to_owned());
        };
        let normalized = normalize_lf(content);
        let lines = normalized.split('\n').collect::<Vec<_>>();
        let matching_document = documents
            .iter()
            .find(|document| document.id == section.document_id && document.file == section.file);
        if !valid_id(&section.document_id)
            || !valid_id(&section.section_id)
            || !bounded_text(&section.heading, 256)
            || !safe_repo_relative_path(&section.file)
            || !document_ids.contains(section.document_id.as_str())
            || matching_document.is_none()
            || section.line_start == 0
            || section.line_start > section.line_end
            || section.line_end > lines.len()
            || section.byte_start > section.byte_end
            || section.byte_end > normalized.len()
            || !valid_sha256(&section.content_hash)
            || !bounded_list(&section.aliases, 32, 256)
            || !bounded_list(&section.related_routes, 64, 128)
            || !ids.insert((section.document_id.as_str(), section.section_id.as_str()))
        {
            return Err("An embedded context section violates the registry contract.".to_owned());
        }
        let start = section.line_start - 1;
        let end = section.line_end;
        let prefix = if start == 0 {
            String::new()
        } else {
            format!("{}\n", lines[..start].join("\n"))
        };
        let section_content = lines[start..end].join("\n");
        let expected_start = prefix.len();
        let expected_end = expected_start.saturating_add(section_content.len());
        if section.byte_start != expected_start
            || section.byte_end != expected_end
            || section.content_hash != sha256_text(&section_content)?
        {
            return Err("An embedded context section hash or byte range is invalid.".to_owned());
        }
    }
    Ok(())
}

fn validate_entity_registry(
    registry: &EntityRegistryFile,
    documents: &[DocumentRecord],
    routes: &[RouteRecord],
) -> Result<(), String> {
    if registry
        .last_indexed_commit
        .as_ref()
        .is_some_and(|commit| !valid_commit(commit))
        || registry.entity_types.is_empty()
        || registry.entity_types.len() > 128
        || !registry.entity_types.iter().all(|kind| valid_id(kind))
        || !all_unique(&registry.entity_types)
        || registry.entity_type_routes.len() != registry.entity_types.len()
    {
        return Err("The embedded context entity registry metadata is invalid.".to_owned());
    }
    let document_ids = documents
        .iter()
        .map(|document| document.id.as_str())
        .collect::<HashSet<_>>();
    let entity_types = registry
        .entity_types
        .iter()
        .map(String::as_str)
        .collect::<HashSet<_>>();
    let route_ids = routes
        .iter()
        .filter(|route| route.status == "active")
        .map(|route| route.id.as_str())
        .collect::<HashSet<_>>();
    if registry
        .entity_type_routes
        .iter()
        .any(|(entity_type, route)| {
            !entity_types.contains(entity_type.as_str()) || !route_ids.contains(route.as_str())
        })
        || entity_types
            .iter()
            .any(|entity_type| !registry.entity_type_routes.contains_key(*entity_type))
    {
        return Err("The embedded context entity routing map is invalid.".to_owned());
    }
    let mut identities = HashSet::new();
    for entity in &registry.entities {
        if !valid_id(&entity.id)
            || !entity_types.contains(entity.entity_type.as_str())
            || !bounded_text(&entity.display_name, 256)
            || !["confirmed", "unavailable", "needs-review"].contains(&entity.status.as_str())
            || !bounded_list(&entity.aliases, 32, 256)
            || !bounded_list(&entity.tags, 32, 128)
            || !bounded_list(&entity.source_paths, 32, 256)
            || !bounded_list(&entity.configuration_paths, 32, 256)
            || !bounded_list(&entity.data_model_paths, 32, 256)
            || !bounded_list(&entity.documents, 16, 128)
            || !bounded_list(&entity.tests, 32, 256)
            || entity
                .source_paths
                .iter()
                .chain(&entity.configuration_paths)
                .chain(&entity.tests)
                .any(|path| !safe_repo_relative_path(path))
            || entity
                .data_model_paths
                .iter()
                .any(|path| contains_absolute_path(path))
            || entity
                .documents
                .iter()
                .any(|document| !document_ids.contains(document.as_str()))
            || entity
                .owner
                .as_ref()
                .is_some_and(|owner| !bounded_text(owner, 128))
            || entity
                .last_indexed_commit
                .as_ref()
                .is_some_and(|commit| !valid_commit(commit))
            || !identities.insert((entity.entity_type.as_str(), entity.id.as_str()))
        {
            return Err("An embedded context entity violates the registry contract.".to_owned());
        }
    }
    Ok(())
}

fn validate_source_cache(cache: &SourceCache) -> Result<(), String> {
    if cache.path_base != "repositoryParent"
        || !safe_repo_relative_path(&cache.root)
        || !bounded_text(&cache.root, 512)
        || cache.root.chars().any(char::is_control)
        || cache.directories.is_empty()
        || cache.directories.len() > 16
        || cache
            .directories
            .iter()
            .any(|directory| !safe_repo_relative_path(directory))
        || !all_unique(&cache.directories)
        || !cache.online_policy.is_object()
        || !cache.offline_policy.is_object()
        || serde_json::to_vec(&cache.online_policy).map_or(true, |value| value.len() > 16_384)
        || serde_json::to_vec(&cache.offline_policy).map_or(true, |value| value.len() > 16_384)
    {
        return Err("The embedded context source cache policy is invalid.".to_owned());
    }
    Ok(())
}

fn validate_sources(
    sources: &[SourceRecord],
    cache_directories: &[String],
    routes: &[RouteRecord],
) -> Result<(), String> {
    let route_ids = routes
        .iter()
        .map(|route| route.id.as_str())
        .collect::<HashSet<_>>();
    let mut ids = HashSet::new();
    for source in sources {
        let expected_prefix = format!("https://{}/", source.allowed_host);
        if !valid_id(&source.id)
            || !bounded_text(&source.title, 256)
            || !bounded_text(&source.publisher, 128)
            || !bounded_text(&source.source_type, 128)
            || !valid_host(&source.allowed_host)
            || !source.canonical_url.starts_with(&expected_prefix)
            || source.canonical_url.len() > 2_048
            || !cache_directories.contains(&source.cache_class)
            || !valid_optional_text(source.retrieved_at.as_deref(), 64)
            || !valid_optional_text(source.published_or_updated_at.as_deref(), 128)
            || !valid_optional_text(source.etag.as_deref(), 512)
            || !valid_optional_text(source.last_modified.as_deref(), 128)
            || source
                .sha256
                .as_ref()
                .is_some_and(|value| !valid_sha256(value))
            || source_verification_state(&source.verification_status).is_none()
            || !bounded_list(&source.topics, 32, 128)
            || !bounded_list(&source.related_apis, 64, 256)
            || !bounded_list(&source.related_routes, 64, 128)
            || source.related_routes.iter().any(|route| {
                !valid_id(route)
                    || (!route_ids.contains(route.as_str())
                        && !routes.iter().any(|known| known.id.starts_with(route)))
            })
            || !bounded_list(&source.known_limitations, 16, 512)
            || !bounded_list(&source.related_project_files, 64, 256)
            || source
                .related_project_files
                .iter()
                .any(|path| !safe_repo_relative_path(path))
            || !ids.insert(source.id.as_str())
        {
            return Err("An embedded context source violates the registry contract.".to_owned());
        }
    }
    Ok(())
}

fn validate_conflicts(conflicts: &[ConflictRecord], routes: &[RouteRecord]) -> Result<(), String> {
    let route_ids = routes
        .iter()
        .map(|route| route.id.as_str())
        .collect::<HashSet<_>>();
    let mut ids = HashSet::new();
    for conflict in conflicts {
        if !valid_id(&conflict.id)
            || !bounded_text(&conflict.claim, 512)
            || conflict.conflicting_sources.is_empty()
            || !bounded_list(&conflict.conflicting_sources, 16, 128)
            || conflict
                .conflicting_sources
                .iter()
                .any(|source| !valid_id(source))
            || !bounded_text(&conflict.current_behavior, 512)
            || !bounded_text(&conflict.intended_behavior, 512)
            || !bounded_text(&conflict.next_verification_action, 512)
            || !["open", "resolved"].contains(&conflict.status.as_str())
            || conflict.affected_routes.len() > 64
            || conflict
                .affected_routes
                .iter()
                .any(|route| !route_ids.contains(route.as_str()))
            || !ids.insert(conflict.id.as_str())
        {
            return Err("An embedded context conflict violates the registry contract.".to_owned());
        }
    }
    Ok(())
}

fn bounded_text(value: &str, maximum: usize) -> bool {
    !value.trim().is_empty() && value.len() <= maximum && !value.chars().any(char::is_control)
}

fn bounded_list(values: &[String], maximum_items: usize, maximum_bytes: usize) -> bool {
    values.len() <= maximum_items
        && all_unique(values)
        && values
            .iter()
            .all(|value| bounded_text(value, maximum_bytes))
}

fn bounded_enum_list(values: &[String], allowed: &[&str], maximum_items: usize) -> bool {
    !values.is_empty()
        && values.len() <= maximum_items
        && all_unique(values)
        && values.iter().all(|value| allowed.contains(&value.as_str()))
}

fn all_unique(values: &[String]) -> bool {
    values.iter().collect::<HashSet<_>>().len() == values.len()
}

fn valid_optional_text(value: Option<&str>, maximum: usize) -> bool {
    value.is_none_or(|value| bounded_text(value, maximum))
}

fn valid_host(value: &str) -> bool {
    bounded_text(value, 128)
        && value.bytes().all(|byte| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'.' | b'-')
        })
        && !value.starts_with('.')
        && !value.ends_with('.')
        && !value.contains("..")
}

fn valid_id(value: &str) -> bool {
    is_context_safe_id(value)
}

fn valid_sha256(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn valid_commit(value: &str) -> bool {
    (7..=64).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn normalize_lf(value: &str) -> String {
    value.replace("\r\n", "\n")
}

fn sha256_text(value: &str) -> Result<String, String> {
    digest_reader(Cursor::new(value.as_bytes()))
        .map_err(|_| "An embedded context content hash could not be calculated.".to_owned())
}

fn contains_absolute_path(value: &str) -> bool {
    value.starts_with(['/', '\\'])
        || value.contains("\\\\")
        || value.as_bytes().windows(3).any(|window| {
            window[0].is_ascii_alphabetic()
                && window[1] == b':'
                && matches!(window[2], b'/' | b'\\')
        })
}

fn safe_repo_relative_path(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 256
        && !value.chars().any(char::is_control)
        && !value.starts_with(['/', '\\'])
        && !value.contains(':')
        && !value
            .split(['/', '\\'])
            .any(|part| part.is_empty() || matches!(part, "." | ".."))
}

fn document_reference_id(reference: &str) -> &str {
    reference
        .split_once('#')
        .map_or(reference, |(document, _)| document)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn confirmed_entity(entity_type: &str, id: &str) -> EntityRecord {
        EntityRecord {
            entity_type: entity_type.to_owned(),
            id: id.to_owned(),
            display_name: format!("{entity_type} {id}"),
            aliases: Vec::new(),
            tags: Vec::new(),
            source_paths: vec![format!("src/{entity_type}/{id}.luau")],
            configuration_paths: Vec::new(),
            data_model_paths: Vec::new(),
            documents: Vec::new(),
            tests: Vec::new(),
            owner: None,
            status: "confirmed".to_owned(),
            last_indexed_commit: None,
        }
    }

    #[test]
    fn source_retrieved_at_bound_matches_the_public_protocol() {
        let maximum = "x".repeat(64);
        let oversized = "x".repeat(65);
        assert!(valid_optional_text(Some(&maximum), 64));
        assert!(!valid_optional_text(Some(&oversized), 64));
    }

    #[test]
    fn registry_ids_cannot_collide_with_opaque_tokens() {
        assert!(!valid_id("project_0123456789abcdef"));
        assert!(!valid_id("01234567-89ab-cdef-0123-456789abcdef"));
    }

    #[test]
    fn embedded_registries_are_bounded_and_cross_referenced() {
        let registry = ContextRegistry::load(7).expect("embedded context registries should load");
        assert!(!registry.routes.is_empty());
        assert!(!registry.documents.is_empty());
        assert!(!registry.sections.is_empty());
        assert!(!registry.sources.is_empty());
        assert!(
            registry
                .entities
                .iter()
                .all(|entity| entity.status != "confirmed")
                || !registry.entity_tokens.is_empty()
        );
        assert_eq!(registry.limits.router_documents, 1);
        assert_eq!(registry.limits.source_of_truth_documents, 1);
        assert_eq!(registry.limits.required_domain_documents, 3);
        assert_eq!(registry.limits.entity_documents, 2);
        assert_eq!(registry.limits.optional_project_documents, 2);
    }

    #[test]
    fn source_cache_requires_the_bounded_repository_parent_layout() {
        let mut cache = SourceCache {
            path_base: "repositoryParent".to_owned(),
            root: "KnowledgeCache/Roblox".to_owned(),
            directories: vec!["pages".to_owned()],
            online_policy: serde_json::json!({}),
            offline_policy: serde_json::json!({}),
        };
        assert!(validate_source_cache(&cache).is_ok());
        cache.root = "../outside".to_owned();
        assert!(validate_source_cache(&cache).is_err());
        cache.root = "KnowledgeCache/Roblox".to_owned();
        cache.path_base = "currentDirectory".to_owned();
        assert!(validate_source_cache(&cache).is_err());
    }

    #[test]
    fn entity_tokens_use_the_full_composite_identity() {
        let mut registry =
            ContextRegistry::load(7).expect("embedded context registries should load");
        registry.entities = vec![
            confirmed_entity("vehicle", "shared-id"),
            confirmed_entity("weapon", "shared-id"),
        ];
        registry.entity_tokens = HashMap::from([
            ("ent_vehicle".to_owned(), 0_usize),
            ("ent_weapon".to_owned(), 1_usize),
        ]);

        assert_eq!(
            registry.entity_token("vehicle", "shared-id"),
            Some("ent_vehicle")
        );
        assert_eq!(
            registry.entity_token("weapon", "shared-id"),
            Some("ent_weapon")
        );
        assert_eq!(registry.entity_token("service", "shared-id"), None);
    }

    #[test]
    fn source_verification_statuses_are_closed_and_exhaustively_mapped() {
        for status in [
            "verified-current",
            "verified-with-limitations",
            "needs-review",
            "conflicted",
            "superseded",
            "removed",
            "unavailable",
            "unverified",
            "project-specific",
            "not-applicable",
        ] {
            assert!(
                source_verification_state(status).is_some(),
                "missing canonical status {status}"
            );
        }
        assert_eq!(source_verification_state("current"), None);
        assert_eq!(source_verification_state("arbitrary"), None);
    }

    #[test]
    fn unsafe_paths_and_broad_urls_are_rejected() {
        assert!(safe_repo_relative_path("src/server/Service.luau"));
        assert!(!safe_repo_relative_path("C:\\private\\file"));
        assert!(!safe_repo_relative_path("../private"));
        assert!(!safe_repo_relative_path("//server/share"));
    }
}
