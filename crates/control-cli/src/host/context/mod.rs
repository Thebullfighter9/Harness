mod model;
mod registry;

use std::{
    cmp::Reverse,
    collections::{HashMap, HashSet},
    time::Instant,
};

use model::{
    ContextClassification, ContextDocumentGetParams, ContextDocumentResult, ContextEntityGetParams,
    ContextEntityResult, ContextPlan, ContextPlanConflict, ContextPlanDocument, ContextPlanEntity,
    ContextPlanRoute, ContextPlanSearch, ContextPlanSection, ContextPlanSource, ContextPlanUnknown,
    ContextQuestionScope, ContextResolveParams, ContextRouteCatalogItem, ContextRoutesParams,
    ContextRoutesResult, ContextSearchMatch, ContextSearchParams, ContextSearchResult,
    ContextSearchScope, ContextSourceStatus, ContextSourceStatusParams, ContextSourceStatusResult,
    ContextUnknownCode, ContextVerificationState, MAX_CONTEXT_CAPABILITIES,
    MAX_CONTEXT_CAPABILITY_TEXT_BYTES, MAX_CONTEXT_DOCUMENT_BYTES, MAX_CONTEXT_QUERY_BYTES,
    MAX_CONTEXT_ROUTE_PAGE_SIZE, MAX_CONTEXT_SEARCH_RESULTS, MAX_CONTEXT_SOURCE_PAGE_SIZE,
    is_context_safe_id,
};
use registry::{
    ContextRegistry, DocumentRecord, EntityRecord, RouteRecord, SectionRecord,
    source_verification_state,
};
use serde::Serialize;

use super::{
    protocol::{PublicError, bounded_public_text},
    providers::CancellationToken,
};

pub(crate) use model::{
    ContextDocumentGetParams as DocumentGetParams, ContextEntityGetParams as EntityGetParams,
    ContextResolveParams as ResolveParams, ContextRoutesParams as RoutesParams,
    ContextSearchParams as SearchParams, ContextSourceStatusParams as SourceStatusParams,
};

const SAFE_CAPABILITIES: &[&str] = &[
    "Bounded question classification",
    "Section-level canonical document routing",
    "Confirmed-entity lookup",
    "Bounded code and test search planning",
    "Official-source verification planning",
    "Read-only document retrieval",
];
const SAFE_LIMITATIONS: &[&str] = &[
    "Context planning cannot modify source, Studio, or external processes.",
    "Context planning cannot start a Codex model turn.",
    "Only confirmed registry entities can be returned.",
    "Official source records may require current online verification.",
    "The host exposes no filesystem path or generic search operation.",
];

pub(crate) struct ContextService {
    registry: ContextRegistry,
}

impl ContextService {
    pub fn new(session_seed: u64) -> Result<Self, String> {
        Ok(Self {
            registry: ContextRegistry::load(session_seed)?,
        })
    }

    pub fn routes(
        &self,
        params: ContextRoutesParams,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<ContextRoutesResult, PublicError> {
        check_request(cancellation, deadline)?;
        let limit = params.limit.unwrap_or(MAX_CONTEXT_ROUTE_PAGE_SIZE);
        if limit == 0
            || limit > MAX_CONTEXT_ROUTE_PAGE_SIZE
            || params.offset > self.registry.routes.len()
        {
            return Err(context_invalid_params(
                "Context route pagination exceeds the protocol bounds.",
            ));
        }
        let routes = self
            .registry
            .routes
            .iter()
            .skip(params.offset)
            .take(limit)
            .map(|route| ContextRouteCatalogItem {
                id: route.id.clone(),
                title: route.title.clone(),
                scope: route.scope.clone(),
                status: route.status.clone(),
            })
            .collect::<Vec<_>>();
        check_request(cancellation, deadline)?;
        let next = params.offset.saturating_add(routes.len());
        Ok(ContextRoutesResult {
            project_token: params.project_token,
            routes,
            offset: params.offset,
            limit,
            total: self.registry.routes.len(),
            next_offset: (next < self.registry.routes.len()).then_some(next),
        })
    }

    #[expect(
        clippy::too_many_lines,
        reason = "the bounded plan assembly keeps all result categories and final size checks visible"
    )]
    pub fn resolve(
        &self,
        params: ContextResolveParams,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<ContextPlan, PublicError> {
        validate_bounded_input(
            &params.question,
            self.registry.limits.max_question_bytes,
            "question",
        )?;
        check_request(cancellation, deadline)?;
        let normalized = normalize(&params.question);
        let question_type = classify_question_type(&normalized);
        let requested_entity_types =
            requested_specific_entity_types(&normalized, &self.registry.entity_types);
        let mut selection_truncations = HashSet::new();
        let (entities, ambiguous_entity_aliases) = self.select_entities(
            &normalized,
            &requested_entity_types,
            &mut selection_truncations,
        );
        let mut routing_entity_types = requested_entity_types.clone();
        for entity in &entities {
            if !routing_entity_types.contains(&entity.entity_type) {
                routing_entity_types.push(entity.entity_type.clone());
            }
        }
        let scored_routes = self.score_routes(
            &normalized,
            question_type,
            &routing_entity_types,
            &mut selection_truncations,
        );
        let route_not_confirmed = scored_routes.is_empty()
            || (scored_routes.len() == 1
                && scored_routes[0].score == 0
                && !scored_routes[0].direct
                && scored_routes[0].route.id == "documentation.context-system");
        check_request(cancellation, deadline)?;

        let routes = scored_routes
            .iter()
            .enumerate()
            .map(|(index, scored)| ContextPlanRoute {
                id: scored.route.id.clone(),
                title: scored.route.title.clone(),
                required: index == 0 || (scored.direct && scored.score >= 160),
                reason: bounded_public_text(&scored.reason, 512),
            })
            .collect::<Vec<_>>();
        let route_ids = routes
            .iter()
            .map(|route| route.id.as_str())
            .collect::<HashSet<_>>();
        let documents =
            self.select_documents(&scored_routes, &entities, &mut selection_truncations);
        let sections = self.select_sections(&scored_routes, &documents, &mut selection_truncations);
        let code_searches = self.select_searches(
            &scored_routes,
            &entities,
            false,
            self.registry.limits.code_search_results,
            &mut selection_truncations,
        );
        let tests = self.select_searches(
            &scored_routes,
            &entities,
            true,
            self.registry.limits.test_search_results,
            &mut selection_truncations,
        );
        let official_sources = self.select_sources(&scored_routes, &mut selection_truncations);
        let conflicts = self.select_conflicts(&route_ids, &mut selection_truncations);
        let mut unknowns = Vec::new();
        if route_not_confirmed {
            unknowns.push(ContextPlanUnknown {
                code: ContextUnknownCode::RouteNotConfirmed,
                message: "No active route matched the bounded question with enough evidence."
                    .to_owned(),
                next_verification_action:
                    "Clarify the target component, task, or packaging output.".to_owned(),
            });
        }
        for alias in ambiguous_entity_aliases {
            if unknowns.len() >= self.registry.limits.max_unknowns {
                selection_truncations.insert("unknowns");
                break;
            }
            unknowns.push(ContextPlanUnknown {
                code: ContextUnknownCode::EntityNotConfirmed,
                message: format!(
                    "TODO: Confirm ambiguous entity alias \"{alias}\" from project evidence."
                ),
                next_verification_action:
                    "Add a stable entity type or unique stable ID before loading exact entity context."
                        .to_owned(),
            });
        }
        let selected_entity_types = entities
            .iter()
            .map(|entity| entity.entity_type.as_str())
            .collect::<HashSet<_>>();
        for entity_type in requested_entity_types
            .iter()
            .filter(|entity_type| !selected_entity_types.contains(entity_type.as_str()))
        {
            if unknowns.len() >= self.registry.limits.max_unknowns {
                selection_truncations.insert("unknowns");
                break;
            }
            unknowns.push(ContextPlanUnknown {
                code: ContextUnknownCode::EntityNotConfirmed,
                message: format!(
                    "TODO: Confirm exact {entity_type} identity from project evidence."
                ),
                next_verification_action: format!(
                    "Confirm the exact {entity_type} in project source or configuration before creating an entity record."
                ),
            });
        }
        if official_sources
            .iter()
            .any(|source| source.verification_state != ContextVerificationState::Verified)
        {
            if unknowns.len() < self.registry.limits.max_unknowns {
                unknowns.push(ContextPlanUnknown {
                    code: ContextUnknownCode::OfficialSourceRequiresVerification,
                    message: "TODO: Verify selected platform claims on the focused current official pages.".to_owned(),
                    next_verification_action: "Review the exact current first-party page before relying on a version-sensitive platform claim.".to_owned(),
                });
            } else {
                selection_truncations.insert("unknowns");
            }
        }
        if !selection_truncations.is_empty() {
            let mut categories = selection_truncations.into_iter().collect::<Vec<_>>();
            categories.sort_unstable();
            if self.registry.limits.max_unknowns > 0 {
                unknowns.truncate(self.registry.limits.max_unknowns - 1);
                unknowns.push(ContextPlanUnknown {
                    code: ContextUnknownCode::SelectionTruncated,
                    message: format!(
                        "TODO: Confirm omitted bounded context categories: {}.",
                        categories.join(", ")
                    ),
                    next_verification_action:
                        "Narrow the question or load the omitted evidence category in a follow-up plan."
                            .to_owned(),
                });
            }
        }
        unknowns.truncate(self.registry.limits.max_unknowns);

        let classification = ContextClassification {
            top_level_class: classify_top_level(&scored_routes, &entities),
            question_type: question_type.to_owned(),
            scope: classify_scope(&routes),
        };
        let verification_state = if route_not_confirmed {
            ContextVerificationState::Unknown
        } else if !conflicts.is_empty()
            || unknowns.iter().any(|unknown| {
                unknown.code != ContextUnknownCode::OfficialSourceRequiresVerification
            })
        {
            ContextVerificationState::Partial
        } else if !official_sources.is_empty() {
            ContextVerificationState::RequiresVerification
        } else {
            ContextVerificationState::Verified
        };
        let estimated_context_bytes = estimate_context_bytes(&sections, &self.registry)
            .min(self.registry.limits.max_plan_bytes);
        let plan = ContextPlan {
            project_token: params.project_token,
            question: params.question,
            classification,
            routes,
            entities,
            documents,
            sections,
            code_searches,
            tests,
            official_sources,
            conflicts,
            unknowns,
            verification_state,
            estimated_context_bytes,
            current_capabilities: SAFE_CAPABILITIES
                .iter()
                .take(MAX_CONTEXT_CAPABILITIES)
                .map(|value| bounded_public_text(value, MAX_CONTEXT_CAPABILITY_TEXT_BYTES))
                .collect(),
            current_limitations: SAFE_LIMITATIONS
                .iter()
                .take(MAX_CONTEXT_CAPABILITIES)
                .map(|value| bounded_public_text(value, MAX_CONTEXT_CAPABILITY_TEXT_BYTES))
                .collect(),
        };
        ensure_serialized_bound(&plan, self.registry.limits.max_plan_bytes)?;
        check_request(cancellation, deadline)?;
        Ok(plan)
    }

    #[expect(
        clippy::too_many_lines,
        reason = "the closed search dispatcher keeps every permitted registry scope explicit"
    )]
    pub fn search(
        &self,
        params: ContextSearchParams,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<ContextSearchResult, PublicError> {
        validate_bounded_input(&params.query, MAX_CONTEXT_QUERY_BYTES, "query")?;
        let limit = params.limit.unwrap_or(MAX_CONTEXT_SEARCH_RESULTS);
        if limit == 0 || limit > MAX_CONTEXT_SEARCH_RESULTS {
            return Err(context_invalid_params(
                "Context search limit exceeds the protocol bounds.",
            ));
        }
        check_request(cancellation, deadline)?;
        let normalized = normalize(&params.query);
        let scope = params.scope.unwrap_or(ContextSearchScope::All);
        let mut scored = Vec::new();
        if matches!(scope, ContextSearchScope::All | ContextSearchScope::Routes) {
            for route in &self.registry.routes {
                if let Some((score, reason)) =
                    searchable_score(&normalized, &route.id, &route.title, &route.aliases)
                {
                    scored.push((
                        score,
                        ContextSearchMatch {
                            kind: "route".to_owned(),
                            id: route.id.clone(),
                            title: route.title.clone(),
                            token: None,
                            reason,
                        },
                    ));
                }
            }
        }
        if matches!(
            scope,
            ContextSearchScope::All | ContextSearchScope::Documents
        ) {
            for document in &self.registry.documents {
                if let Some((score, reason)) = searchable_score(
                    &normalized,
                    &document.id,
                    &document.title,
                    &document.aliases,
                ) {
                    scored.push((
                        score,
                        ContextSearchMatch {
                            kind: "document".to_owned(),
                            id: document.id.clone(),
                            title: document.title.clone(),
                            token: self
                                .registry
                                .document_token(&document.id)
                                .map(str::to_owned),
                            reason,
                        },
                    ));
                }
            }
        }
        if matches!(
            scope,
            ContextSearchScope::All | ContextSearchScope::Sections
        ) {
            for section in &self.registry.sections {
                if let Some((score, reason)) = searchable_score(
                    &normalized,
                    &section.section_id,
                    &section.heading,
                    &section.aliases,
                ) {
                    scored.push((
                        score,
                        ContextSearchMatch {
                            kind: "section".to_owned(),
                            id: section.section_id.clone(),
                            title: section.heading.clone(),
                            token: self
                                .registry
                                .document_token(&section.document_id)
                                .map(str::to_owned),
                            reason,
                        },
                    ));
                }
            }
        }
        if matches!(
            scope,
            ContextSearchScope::All | ContextSearchScope::Entities
        ) {
            for entity in self
                .registry
                .entities
                .iter()
                .filter(|entity| entity.status == "confirmed")
            {
                if let Some((score, reason)) = searchable_score(
                    &normalized,
                    &entity.id,
                    &entity.display_name,
                    &entity.aliases,
                ) {
                    scored.push((
                        score,
                        ContextSearchMatch {
                            kind: "entity".to_owned(),
                            id: entity.id.clone(),
                            title: entity.display_name.clone(),
                            token: self
                                .registry
                                .entity_token(&entity.entity_type, &entity.id)
                                .map(str::to_owned),
                            reason,
                        },
                    ));
                }
            }
        }
        if matches!(scope, ContextSearchScope::All | ContextSearchScope::Sources) {
            for source in &self.registry.sources {
                if let Some((score, reason)) =
                    searchable_score(&normalized, &source.id, &source.title, &source.topics)
                {
                    scored.push((
                        score,
                        ContextSearchMatch {
                            kind: "source".to_owned(),
                            id: source.id.clone(),
                            title: source.title.clone(),
                            token: None,
                            reason,
                        },
                    ));
                }
            }
        }
        scored.sort_by_key(|(score, item)| (Reverse(*score), item.kind.clone(), item.id.clone()));
        let total = scored.len();
        let matches = scored
            .into_iter()
            .take(limit)
            .map(|(_, item)| item)
            .collect();
        check_request(cancellation, deadline)?;
        Ok(ContextSearchResult {
            project_token: params.project_token,
            query: params.query,
            matches,
            truncated: total > limit,
        })
    }

    pub fn document(
        &self,
        params: ContextDocumentGetParams,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<ContextDocumentResult, PublicError> {
        check_request(cancellation, deadline)?;
        let Some(index) = self
            .registry
            .document_tokens
            .get(&params.document_token)
            .copied()
        else {
            return Err(context_token_invalid(
                "The document token is invalid for this host session.",
            ));
        };
        let document = &self.registry.documents[index];
        let content = self
            .registry
            .document_content(&document.file)
            .ok_or_else(context_internal)?;
        let normalized = normalize_lf(content);
        let (selected, content_hash) = if let Some(section_id) = &params.section_id {
            validate_safe_id(section_id, "sectionId")?;
            let section = self
                .registry
                .sections
                .iter()
                .find(|section| {
                    section.document_id == document.id && section.section_id == *section_id
                })
                .ok_or_else(|| {
                    context_not_found("The requested document section is not available.")
                })?;
            (
                normalized
                    .get(section.byte_start..section.byte_end)
                    .ok_or_else(context_internal)?
                    .to_owned(),
                section.content_hash.clone(),
            )
        } else {
            (normalized, document.content_hash.clone())
        };
        let sanitized = sanitize_public_document(&selected);
        let changed = sanitized != selected;
        let truncated = sanitized.len() > MAX_CONTEXT_DOCUMENT_BYTES;
        let content = bounded_public_text(&sanitized, MAX_CONTEXT_DOCUMENT_BYTES);
        check_request(cancellation, deadline)?;
        Ok(ContextDocumentResult {
            project_token: params.project_token,
            document_token: params.document_token,
            document_id: document.id.clone(),
            title: document.title.clone(),
            section_id: params.section_id,
            content,
            content_hash,
            truncated,
            sanitized: changed,
        })
    }

    pub fn entity(
        &self,
        params: ContextEntityGetParams,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<ContextEntityResult, PublicError> {
        check_request(cancellation, deadline)?;
        let Some(index) = self
            .registry
            .entity_tokens
            .get(&params.entity_token)
            .copied()
        else {
            return Err(context_token_invalid(
                "The entity token is invalid for this host session.",
            ));
        };
        let entity = &self.registry.entities[index];
        if entity.status != "confirmed" {
            return Err(context_not_found(
                "The requested entity is not confirmed by project evidence.",
            ));
        }
        let result = entity_result(params.project_token, params.entity_token, entity);
        check_request(cancellation, deadline)?;
        Ok(result)
    }

    pub fn source_status(
        &self,
        params: ContextSourceStatusParams,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<ContextSourceStatusResult, PublicError> {
        check_request(cancellation, deadline)?;
        let limit = params.limit.unwrap_or(MAX_CONTEXT_SOURCE_PAGE_SIZE);
        if limit == 0 || limit > MAX_CONTEXT_SOURCE_PAGE_SIZE {
            return Err(context_invalid_params(
                "Context source pagination exceeds the protocol bounds.",
            ));
        }
        let filtered = if let Some(source_id) = &params.source_id {
            validate_safe_id(source_id, "sourceId")?;
            let source = self
                .registry
                .sources
                .iter()
                .find(|source| source.id == *source_id)
                .ok_or_else(|| {
                    context_not_found("The requested official source is not registered.")
                })?;
            vec![source]
        } else {
            self.registry.sources.iter().collect::<Vec<_>>()
        };
        if params.offset > filtered.len() {
            return Err(context_invalid_params(
                "Context source offset exceeds the available result set.",
            ));
        }
        let sources = filtered
            .iter()
            .skip(params.offset)
            .take(limit)
            .map(|source| ContextSourceStatus {
                id: source.id.clone(),
                title: source.title.clone(),
                publisher: source.publisher.clone(),
                canonical_url: source.canonical_url.clone(),
                verification_state: source.verification_status.clone(),
                retrieved_at: source.retrieved_at.clone(),
                known_limitations: source.known_limitations.clone(),
            })
            .collect::<Vec<_>>();
        let next = params.offset.saturating_add(sources.len());
        check_request(cancellation, deadline)?;
        Ok(ContextSourceStatusResult {
            project_token: params.project_token,
            sources,
            offset: params.offset,
            limit,
            total: filtered.len(),
            next_offset: (next < filtered.len()).then_some(next),
            cache_available: false,
            online_available: false,
        })
    }

    fn score_routes<'a>(
        &'a self,
        normalized: &str,
        question_type: &str,
        requested_entity_types: &[String],
        truncations: &mut HashSet<&'static str>,
    ) -> Vec<ScoredRoute<'a>> {
        let mut routes = self
            .registry
            .routes
            .iter()
            .filter(|route| route.status == "active")
            .filter_map(|route| {
                let mut matched = route_score(normalized, question_type, route);
                let mapped_entity_route = requested_entity_types.iter().any(|entity_type| {
                    self.registry
                        .entity_type_routes
                        .get(entity_type)
                        .is_some_and(|route_id| route_id == &route.id)
                });
                if matched.is_none() && mapped_entity_route {
                    matched = Some((
                        30,
                        true,
                        "The registered entity type maps to this shared system route.".to_owned(),
                    ));
                }
                if matched.is_none()
                    && !requested_entity_types.is_empty()
                    && route.id == "game-entity.exact"
                {
                    matched = Some((
                        20,
                        true,
                        "The question requests one exact registered entity type.".to_owned(),
                    ));
                }
                matched.map(|(score, direct, reason)| ScoredRoute {
                    route,
                    score,
                    direct,
                    reason,
                })
            })
            .collect::<Vec<_>>();
        if routes.is_empty()
            && let Some(route) = self
                .registry
                .routes
                .iter()
                .find(|route| route.id == "documentation.context-system")
        {
            routes.push(ScoredRoute {
                route,
                score: 0,
                direct: false,
                reason:
                    "No authored route phrase matched; using the bounded documentation fallback."
                        .to_owned(),
            });
        }
        routes.sort_by_key(|item| (Reverse(item.score), item.route.id.clone()));
        if routes.len() > self.registry.limits.max_selected_routes {
            truncations.insert("routes");
        }
        routes.truncate(self.registry.limits.max_selected_routes);
        routes
    }

    fn select_entities(
        &self,
        normalized: &str,
        requested_entity_types: &[String],
        truncations: &mut HashSet<&'static str>,
    ) -> (Vec<ContextPlanEntity>, Vec<String>) {
        let mut matches_by_alias = HashMap::<String, Vec<&EntityRecord>>::new();
        for entity in self
            .registry
            .entities
            .iter()
            .filter(|entity| entity.status == "confirmed")
            .filter(|entity| {
                requested_entity_types.is_empty()
                    || requested_entity_types.iter().any(|kind| kind == "entity")
                    || requested_entity_types
                        .iter()
                        .any(|kind| kind == &entity.entity_type)
            })
        {
            let matched = entity_terms(entity)
                .into_iter()
                .map(normalize)
                .filter(|term| !term.is_empty() && contains_phrase(normalized, term))
                .max_by(|left, right| left.len().cmp(&right.len()).then_with(|| right.cmp(left)));
            if let Some(alias) = matched {
                matches_by_alias.entry(alias).or_default().push(entity);
            }
        }

        let mut aliases = matches_by_alias.keys().cloned().collect::<Vec<_>>();
        aliases.sort_unstable();
        let mut selected = Vec::new();
        let mut ambiguous = Vec::new();
        for alias in aliases {
            let Some(matches) = matches_by_alias.get(&alias) else {
                continue;
            };
            if matches.len() != 1 {
                ambiguous.push(alias);
                continue;
            }
            let entity = matches[0];
            if let Some(token) = self.registry.entity_token(&entity.entity_type, &entity.id) {
                selected.push(ContextPlanEntity {
                    token: token.to_owned(),
                    id: entity.id.clone(),
                    entity_type: entity.entity_type.clone(),
                    display_name: entity.display_name.clone(),
                    status: entity.status.clone(),
                    reason:
                        "A unique confirmed stable ID, display name, or alias matched the question."
                            .to_owned(),
                });
            }
        }
        selected.sort_by(|left, right| {
            left.entity_type
                .cmp(&right.entity_type)
                .then_with(|| left.id.cmp(&right.id))
        });
        if selected.len() > self.registry.limits.max_selected_entities {
            truncations.insert("entities");
        }
        selected.truncate(self.registry.limits.max_selected_entities);
        (selected, ambiguous)
    }

    fn select_documents(
        &self,
        routes: &[ScoredRoute<'_>],
        entities: &[ContextPlanEntity],
        truncations: &mut HashSet<&'static str>,
    ) -> Vec<ContextPlanDocument> {
        let limits = &self.registry.limits;
        let mut selected = Vec::<(&DocumentRecord, bool, String)>::new();
        self.add_mandatory_documents(&mut selected);
        let mut route_document_counts = HashMap::<String, usize>::new();
        self.add_required_route_documents(
            routes,
            &mut selected,
            &mut route_document_counts,
            truncations,
        );
        self.add_entity_documents(entities, &mut selected, truncations);
        self.add_optional_route_documents(
            routes,
            &mut selected,
            &mut route_document_counts,
            truncations,
        );
        selected.truncate(limits.max_selected_documents);
        selected
            .into_iter()
            .filter_map(|(document, required, reason)| {
                self.registry
                    .document_token(&document.id)
                    .map(|token| ContextPlanDocument {
                        token: token.to_owned(),
                        id: document.id.clone(),
                        title: document.title.clone(),
                        required,
                        reason,
                    })
            })
            .collect()
    }

    fn add_mandatory_documents<'a>(
        &'a self,
        selected: &mut Vec<(&'a DocumentRecord, bool, String)>,
    ) {
        let limits = &self.registry.limits;
        for (limit, id, reason) in [
            (
                limits.router_documents,
                "context.router",
                "The bounded routing policy is mandatory for every context plan.",
            ),
            (
                limits.source_of_truth_documents,
                "context.source-of-truth",
                "The source-of-truth policy is mandatory for every context plan.",
            ),
        ] {
            if limit > 0 {
                add_document(
                    selected,
                    &self.registry.documents,
                    id,
                    true,
                    reason,
                    limits.max_selected_documents,
                );
            }
        }
    }

    fn add_required_route_documents<'a>(
        &'a self,
        routes: &[ScoredRoute<'_>],
        selected: &mut Vec<(&'a DocumentRecord, bool, String)>,
        route_document_counts: &mut HashMap<String, usize>,
        truncations: &mut HashSet<&'static str>,
    ) {
        let limits = &self.registry.limits;
        let mut required_domain_documents = 0_usize;
        'routes: for scored in routes {
            let route_count = route_document_counts
                .entry(scored.route.id.clone())
                .or_default();
            for reference in scored
                .route
                .required_documents
                .iter()
                .chain(&scored.route.required_sections)
            {
                if selected_contains_document(selected, reference) {
                    add_document(
                        selected,
                        &self.registry.documents,
                        reference,
                        true,
                        &format!("Required by route {}.", scored.route.id),
                        limits.max_selected_documents,
                    );
                    continue;
                }
                if required_domain_documents >= limits.required_domain_documents
                    || selected.len() >= limits.max_selected_documents
                {
                    truncations.insert("required documents");
                    break 'routes;
                }
                if *route_count >= scored.route.max_documents {
                    truncations.insert("required documents");
                    break;
                }
                if add_document(
                    selected,
                    &self.registry.documents,
                    reference,
                    true,
                    &format!("Required by route {}.", scored.route.id),
                    limits.max_selected_documents,
                ) {
                    required_domain_documents += 1;
                    *route_count += 1;
                }
            }
        }
    }

    fn add_entity_documents<'a>(
        &'a self,
        entities: &[ContextPlanEntity],
        selected: &mut Vec<(&'a DocumentRecord, bool, String)>,
        truncations: &mut HashSet<&'static str>,
    ) {
        let limits = &self.registry.limits;
        let mut entity_documents = 0_usize;
        'entities: for selected_entity in entities {
            let Some(entity) = self.registry.entities.iter().find(|entity| {
                entity.entity_type == selected_entity.entity_type && entity.id == selected_entity.id
            }) else {
                continue;
            };
            for reference in &entity.documents {
                if selected_contains_document(selected, reference) {
                    continue;
                }
                if entity_documents >= limits.entity_documents
                    || selected.len() >= limits.max_selected_documents
                {
                    truncations.insert("entity documents");
                    break 'entities;
                }
                if add_document(
                    selected,
                    &self.registry.documents,
                    reference,
                    true,
                    &format!(
                        "Required by confirmed entity {}:{}.",
                        entity.entity_type, entity.id
                    ),
                    limits.max_selected_documents,
                ) {
                    entity_documents += 1;
                }
            }
        }
    }

    fn add_optional_route_documents<'a>(
        &'a self,
        routes: &[ScoredRoute<'_>],
        selected: &mut Vec<(&'a DocumentRecord, bool, String)>,
        route_document_counts: &mut HashMap<String, usize>,
        truncations: &mut HashSet<&'static str>,
    ) {
        let limits = &self.registry.limits;
        let mut optional_project_documents = 0_usize;
        'routes: for scored in routes {
            let route_count = route_document_counts
                .entry(scored.route.id.clone())
                .or_default();
            for reference in scored
                .route
                .optional_documents
                .iter()
                .chain(&scored.route.optional_sections)
            {
                if selected_contains_document(selected, reference) {
                    continue;
                }
                if optional_project_documents >= limits.optional_project_documents
                    || selected.len() >= limits.max_selected_documents
                {
                    truncations.insert("optional documents");
                    break 'routes;
                }
                if *route_count >= scored.route.max_documents {
                    truncations.insert("optional documents");
                    break;
                }
                if add_document(
                    selected,
                    &self.registry.documents,
                    reference,
                    false,
                    &format!(
                        "Optional supporting document for route {}.",
                        scored.route.id
                    ),
                    limits.max_selected_documents,
                ) {
                    optional_project_documents += 1;
                    *route_count += 1;
                }
            }
        }
    }

    fn select_sections(
        &self,
        routes: &[ScoredRoute<'_>],
        documents: &[ContextPlanDocument],
        truncations: &mut HashSet<&'static str>,
    ) -> Vec<ContextPlanSection> {
        let document_ids = documents
            .iter()
            .map(|document| document.id.as_str())
            .collect::<HashSet<_>>();
        let mut selected = Vec::<(&SectionRecord, String)>::new();
        for scored in routes {
            for reference in scored
                .route
                .required_sections
                .iter()
                .chain(&scored.route.optional_sections)
            {
                let document_id = document_reference_id(reference);
                let section_id = section_reference_id(reference);
                if !document_ids.contains(document_id) {
                    continue;
                }
                if let Some(section) = self.registry.sections.iter().find(|section| {
                    section.document_id == document_id && section.section_id == section_id
                }) && add_section(
                    &mut selected,
                    section,
                    format!("Selected by route {}.", scored.route.id),
                    self.registry.limits.max_selected_sections,
                ) {
                    truncations.insert("sections");
                }
            }
            for section in self.registry.sections.iter().filter(|section| {
                section
                    .related_routes
                    .iter()
                    .any(|route| route == &scored.route.id)
                    && document_ids.contains(section.document_id.as_str())
            }) {
                if add_section(
                    &mut selected,
                    section,
                    format!("Indexed for route {}.", scored.route.id),
                    self.registry.limits.max_selected_sections,
                ) {
                    truncations.insert("sections");
                }
                if selected.len() >= self.registry.limits.max_selected_sections {
                    break;
                }
            }
            if selected.len() >= self.registry.limits.max_selected_sections {
                break;
            }
        }
        selected.truncate(self.registry.limits.max_selected_sections);
        selected
            .into_iter()
            .filter_map(|(section, reason)| {
                self.registry
                    .document_token(&section.document_id)
                    .map(|token| ContextPlanSection {
                        document_token: token.to_owned(),
                        document_id: section.document_id.clone(),
                        section_id: section.section_id.clone(),
                        heading: section.heading.clone(),
                        reason,
                    })
            })
            .collect()
    }

    fn select_searches(
        &self,
        routes: &[ScoredRoute<'_>],
        entities: &[ContextPlanEntity],
        tests: bool,
        maximum: usize,
        truncations: &mut HashSet<&'static str>,
    ) -> Vec<ContextPlanSearch> {
        let mut selected = Vec::new();
        let mut seen = HashSet::new();
        for selected_entity in entities {
            let Some(entity) = self.registry.entities.iter().find(|entity| {
                entity.entity_type == selected_entity.entity_type && entity.id == selected_entity.id
            }) else {
                continue;
            };
            let queries = if tests {
                entity.tests.iter().collect::<Vec<_>>()
            } else {
                entity
                    .source_paths
                    .iter()
                    .chain(&entity.configuration_paths)
                    .collect::<Vec<_>>()
            };
            for query in queries {
                if add_search(
                    &mut selected,
                    &mut seen,
                    query,
                    format!(
                        "Selected from confirmed entity {}:{}.",
                        entity.entity_type, entity.id
                    ),
                    maximum,
                ) {
                    truncations.insert(if tests {
                        "test searches"
                    } else {
                        "code searches"
                    });
                }
            }
        }
        for scored in routes {
            let queries = if tests {
                &scored.route.test_search_hints
            } else {
                &scored.route.code_search_hints
            };
            for query in queries {
                if add_search(
                    &mut selected,
                    &mut seen,
                    query,
                    if tests {
                        "Selected by the matching route's bounded test-search hints.".to_owned()
                    } else {
                        "Selected by the matching route's bounded code-search hints.".to_owned()
                    },
                    maximum,
                ) {
                    truncations.insert(if tests {
                        "test searches"
                    } else {
                        "code searches"
                    });
                }
            }
        }
        selected
    }

    fn select_sources(
        &self,
        routes: &[ScoredRoute<'_>],
        truncations: &mut HashSet<&'static str>,
    ) -> Vec<ContextPlanSource> {
        let mut selected = Vec::new();
        let mut seen = HashSet::new();
        let mut omitted = HashSet::new();
        for scored in routes {
            let mut route_source_count = 0_usize;
            for area in &scored.route.official_source_areas {
                for source_id in source_ids_for_area(area) {
                    let Some(source) = self
                        .registry
                        .sources
                        .iter()
                        .find(|source| source.id == *source_id)
                    else {
                        continue;
                    };
                    if seen.contains(source.id.as_str()) {
                        continue;
                    }
                    if route_source_count >= scored.route.max_source_snippets
                        || selected.len() >= self.registry.limits.official_source_excerpts
                    {
                        omitted.insert(source.id.as_str());
                        continue;
                    }
                    seen.insert(source.id.as_str());
                    omitted.remove(source.id.as_str());
                    selected.push(source);
                    route_source_count += 1;
                }
            }
        }
        if !omitted.is_empty() {
            truncations.insert("official sources");
        }
        selected
            .into_iter()
            .map(|source| ContextPlanSource {
                id: source.id.clone(),
                title: source.title.clone(),
                verification_state: source_verification_state(&source.verification_status)
                    .unwrap_or(ContextVerificationState::Unknown),
                reason: "The selected route contains a Roblox or Luau platform claim requiring official-source review.".to_owned(),
            })
            .collect()
    }

    fn select_conflicts(
        &self,
        route_ids: &HashSet<&str>,
        truncations: &mut HashSet<&'static str>,
    ) -> Vec<ContextPlanConflict> {
        let mut selected = self
            .registry
            .conflicts
            .iter()
            .filter(|conflict| {
                conflict.status != "resolved"
                    && conflict
                        .affected_routes
                        .iter()
                        .any(|route| route_ids.contains(route.as_str()))
            })
            .map(|conflict| ContextPlanConflict {
                id: conflict.id.clone(),
                claim: conflict.claim.clone(),
                confidence: conflict.confidence,
                blocking_impact: conflict.blocking_impact,
                next_verification_action: conflict.next_verification_action.clone(),
            })
            .collect::<Vec<_>>();
        if selected.len() > self.registry.limits.max_conflicts {
            truncations.insert("conflicts");
        }
        selected.truncate(self.registry.limits.max_conflicts);
        selected
    }
}

struct ScoredRoute<'a> {
    route: &'a RouteRecord,
    score: usize,
    direct: bool,
    reason: String,
}

fn route_score(
    normalized: &str,
    question_type: &str,
    route: &RouteRecord,
) -> Option<(usize, bool, String)> {
    let route_phrase = normalize(&route.id.replace('.', " "));
    let title = normalize(&route.title);
    let mut score = 0_usize;
    let mut direct = false;
    let mut reason = "The route shares bounded topic terms with the question.".to_owned();
    if contains_phrase(normalized, &route_phrase) {
        score = 200;
        direct = true;
        "The question directly names the route.".clone_into(&mut reason);
    }
    if contains_phrase(normalized, &title) && score < 160 {
        score = 160;
        direct = true;
        "The question directly matches the route title.".clone_into(&mut reason);
    }
    for phrase in route.aliases.iter().chain(&route.keywords) {
        let phrase = normalize(phrase);
        if phrase.len() >= 3 && contains_phrase(normalized, &phrase) {
            let phrase_score =
                40 + phrase.split_whitespace().count().saturating_mul(10) + phrase.len().min(40);
            if phrase_score > score {
                score = phrase_score;
                "An authored route phrase matched the question.".clone_into(&mut reason);
            }
            direct = true;
        }
    }
    if score > 0
        && route
            .question_types
            .iter()
            .any(|kind| kind == question_type)
    {
        score += 8;
    }
    (score >= 20).then_some((score, direct, reason))
}

fn searchable_score(
    query: &str,
    id: &str,
    title: &str,
    aliases: &[String],
) -> Option<(usize, String)> {
    let id = normalize(&id.replace('.', " "));
    let title = normalize(title);
    if contains_phrase(query, &id) {
        return Some((
            100,
            "The stable identifier matched the bounded query.".to_owned(),
        ));
    }
    if contains_phrase(query, &title) {
        return Some((80, "The title matched the bounded query.".to_owned()));
    }
    if aliases
        .iter()
        .any(|alias| contains_phrase(query, &normalize(alias)))
    {
        return Some((60, "A reviewed alias matched the bounded query.".to_owned()));
    }
    let query_terms = query
        .split_whitespace()
        .filter(|term| !is_stop_word(term))
        .collect::<HashSet<_>>();
    let overlap = id
        .split_whitespace()
        .chain(title.split_whitespace())
        .filter(|term| term.len() >= 4 && query_terms.contains(term))
        .count();
    (overlap > 0).then(|| {
        (
            overlap * 10,
            "The indexed record shares bounded topic terms with the query.".to_owned(),
        )
    })
}

fn add_search(
    selected: &mut Vec<ContextPlanSearch>,
    seen: &mut HashSet<String>,
    query: &str,
    reason: String,
    maximum: usize,
) -> bool {
    if seen.contains(query) {
        return false;
    }
    if selected.len() >= maximum {
        return true;
    }
    seen.insert(query.to_owned());
    selected.push(ContextPlanSearch {
        query: bounded_public_text(query, MAX_CONTEXT_QUERY_BYTES),
        reason,
    });
    false
}

fn add_document<'a>(
    selected: &mut Vec<(&'a DocumentRecord, bool, String)>,
    documents: &'a [DocumentRecord],
    reference: &str,
    required: bool,
    reason: &str,
    maximum: usize,
) -> bool {
    let id = document_reference_id(reference);
    let Some(document) = documents.iter().find(|document| document.id == id) else {
        return false;
    };
    if let Some(existing) = selected
        .iter_mut()
        .find(|(existing, _, _)| existing.id == document.id)
    {
        existing.1 |= required;
        return false;
    }
    if selected.len() < maximum {
        selected.push((document, required, reason.to_owned()));
        return true;
    }
    false
}

fn selected_contains_document(
    selected: &[(&DocumentRecord, bool, String)],
    reference: &str,
) -> bool {
    let id = document_reference_id(reference);
    selected.iter().any(|(document, _, _)| document.id == id)
}

fn add_section<'a>(
    selected: &mut Vec<(&'a SectionRecord, String)>,
    section: &'a SectionRecord,
    reason: String,
    maximum: usize,
) -> bool {
    if selected.iter().any(|(existing, _)| {
        existing.document_id == section.document_id && existing.section_id == section.section_id
    }) {
        return false;
    }
    if selected.len() < maximum {
        selected.push((section, reason));
        return false;
    }
    true
}

fn entity_terms(entity: &EntityRecord) -> Vec<&str> {
    std::iter::once(entity.id.as_str())
        .chain(std::iter::once(entity.display_name.as_str()))
        .chain(entity.aliases.iter().map(String::as_str))
        .collect()
}

fn entity_result(
    project_token: String,
    entity_token: String,
    entity: &EntityRecord,
) -> ContextEntityResult {
    ContextEntityResult {
        project_token,
        entity_token,
        entity_type: entity.entity_type.clone(),
        id: entity.id.clone(),
        display_name: entity.display_name.clone(),
        aliases: entity.aliases.clone(),
        tags: entity.tags.clone(),
        source_paths: entity.source_paths.clone(),
        configuration_paths: entity.configuration_paths.clone(),
        data_model_paths: entity.data_model_paths.clone(),
        documents: entity.documents.clone(),
        tests: entity.tests.clone(),
        owner: entity.owner.clone(),
        status: entity.status.clone(),
        last_indexed_commit: entity.last_indexed_commit.clone(),
    }
}

fn source_ids_for_area(area: &str) -> &'static [&'static str] {
    match area {
        "luau" => &["luau.docs.home", "luau.repository"],
        "engine-api" => &["roblox.engine.api.agent-index"],
        "deprecations" => &[
            "roblox.engine.deprecated.inventory",
            "roblox.engine.api.agent-index",
        ],
        "open-cloud" => &["roblox.open-cloud.agent-index"],
        "release-notes" => &["roblox.release-notes.index"],
        _ => &["roblox.creator.docs.agent-index"],
    }
}

fn classify_question_type(question: &str) -> &'static str {
    if contains_any(
        question,
        &[
            "why", "diagnose", "debug", "broken", "error", "failed", "failing", "failure", "leak",
            "bouncing",
        ],
    ) {
        "debugging"
    } else if contains_any(
        question,
        &[
            "test",
            "tests",
            "testing",
            "validate",
            "validated",
            "validation",
            "verify coverage",
            "cover",
        ],
    ) {
        "testing"
    } else if contains_any(
        question,
        &[
            "deprecated",
            "deprecation",
            "review",
            "audit",
            "safe",
            "secure",
            "security",
        ],
    ) {
        "review"
    } else if contains_any(
        question,
        &[
            "context",
            "document",
            "documents",
            "documentation",
            "docs",
            "explain",
        ],
    ) {
        "documentation"
    } else {
        "implementation"
    }
}

fn classify_top_level(routes: &[ScoredRoute<'_>], entities: &[ContextPlanEntity]) -> String {
    if entities.is_empty() {
        routes.first().map_or_else(
            || "documentation".to_owned(),
            |route| route.route.scope.clone(),
        )
    } else {
        "game-entity".to_owned()
    }
}

fn classify_scope(routes: &[ContextPlanRoute]) -> ContextQuestionScope {
    let harness = routes.iter().any(|route| {
        route.id.starts_with("harness.")
            || route.id.starts_with("packaging.desktop")
            || route.id.starts_with("packaging.windows")
    });
    let roblox = routes.iter().any(|route| {
        route.id.starts_with("roblox.")
            || route.id.starts_with("game.")
            || route.id.starts_with("packaging.roblox")
            || route.id == "packaging.wally-library"
            || route.id == "packaging.rojo-project"
    });
    match (harness, roblox) {
        (true, true) => ContextQuestionScope::Mixed,
        (true, false) => ContextQuestionScope::Harness,
        _ => ContextQuestionScope::RobloxGame,
    }
}

fn requested_specific_entity_types(question: &str, entity_types: &[String]) -> Vec<String> {
    if !contains_any(
        question,
        &["specific", "one specific", "particular", "exact"],
    ) {
        return Vec::new();
    }
    let mut requested = entity_types
        .iter()
        .filter(|entity_type| contains_phrase(question, &normalize(entity_type)))
        .cloned()
        .collect::<Vec<_>>();
    if contains_phrase(question, "car") && !requested.iter().any(|kind| kind == "vehicle") {
        requested.push("vehicle".to_owned());
    }
    if requested.is_empty() && contains_phrase(question, "entity") {
        requested.push("entity".to_owned());
    }
    requested
}

fn estimate_context_bytes(sections: &[ContextPlanSection], registry: &ContextRegistry) -> usize {
    sections
        .iter()
        .filter_map(|selected| {
            registry.sections.iter().find(|section| {
                section.document_id == selected.document_id
                    && section.section_id == selected.section_id
            })
        })
        .map(|section| section.byte_end.saturating_sub(section.byte_start))
        .sum()
}

fn normalize_lf(value: &str) -> String {
    value.replace("\r\n", "\n")
}

fn sanitize_public_document(content: &str) -> String {
    let mut output = String::with_capacity(content.len());
    for fragment in content.split_inclusive(char::is_whitespace) {
        let boundary = fragment.trim_end_matches(char::is_whitespace).len();
        let (token, whitespace) = fragment.split_at(boundary);
        if contains_absolute_path(token) {
            output.push_str("[local path omitted]");
        } else {
            output.push_str(token);
        }
        output.push_str(whitespace);
    }
    if contains_absolute_path(&output) {
        "Document content contains host-private local paths and is available only by stable identifiers.".to_owned()
    } else {
        output
    }
}

fn contains_absolute_path(value: &str) -> bool {
    let bytes = value.as_bytes();
    if value.contains("\\\\") {
        return true;
    }
    for index in 0..bytes.len() {
        let boundary = index == 0
            || matches!(
                bytes[index - 1],
                b' ' | b'\t' | b'\r' | b'\n' | b'`' | b'\'' | b'"' | b'(' | b'[' | b'{'
            );
        if boundary && bytes[index] == b'/' {
            return true;
        }
    }
    for index in 0..bytes.len().saturating_sub(2) {
        let boundary = index == 0 || !bytes[index - 1].is_ascii_alphanumeric();
        if boundary
            && bytes[index].is_ascii_alphabetic()
            && bytes[index + 1] == b':'
            && matches!(bytes[index + 2], b'/' | b'\\')
        {
            return true;
        }
    }
    false
}

fn validate_bounded_input(value: &str, maximum: usize, label: &str) -> Result<(), PublicError> {
    if value.trim().is_empty()
        || value.len() > maximum
        || value
            .chars()
            .any(|character| character.is_control() && !matches!(character, '\n' | '\r' | '\t'))
    {
        return Err(context_invalid_params(format!(
            "Context {label} must be non-empty bounded UTF-8 text."
        )));
    }
    Ok(())
}

fn validate_safe_id(value: &str, label: &str) -> Result<(), PublicError> {
    if !is_context_safe_id(value) {
        return Err(context_invalid_params(format!(
            "Context {label} is invalid."
        )));
    }
    Ok(())
}

fn ensure_serialized_bound(value: &impl Serialize, maximum: usize) -> Result<(), PublicError> {
    let bytes = serde_json::to_vec(value).map_err(|_| context_internal())?;
    if bytes.len() > maximum {
        return Err(PublicError::new(
            -32021,
            "RBX_CONTEXT_RESULT_TOO_LARGE",
            "capacity",
            "The bounded context result exceeds the protocol limit.",
            false,
        ));
    }
    Ok(())
}

fn check_request(cancellation: &CancellationToken, deadline: Instant) -> Result<(), PublicError> {
    if cancellation.is_cancelled() {
        return Err(PublicError::new(
            -32014,
            "RBX_HOST_CANCELLED",
            "cancelled",
            "The host request was cancelled.",
            true,
        ));
    }
    if Instant::now() >= deadline {
        return Err(PublicError::new(
            -32005,
            "RBX_HOST_TIMEOUT",
            "timeout",
            "The host request exceeded its deadline.",
            true,
        ));
    }
    Ok(())
}

fn normalize(value: &str) -> String {
    let mut normalized = String::with_capacity(value.len());
    let mut space = true;
    for character in value.chars().flat_map(char::to_lowercase) {
        if character.is_alphanumeric() {
            normalized.push(character);
            space = false;
        } else if !space {
            normalized.push(' ');
            space = true;
        }
    }
    normalized.trim().to_owned()
}

fn contains_phrase(haystack: &str, needle: &str) -> bool {
    !needle.is_empty() && format!(" {haystack} ").contains(&format!(" {needle} "))
}

fn contains_any(value: &str, needles: &[&str]) -> bool {
    needles.iter().any(|needle| contains_phrase(value, needle))
}

fn is_stop_word(value: &str) -> bool {
    matches!(
        value,
        "a" | "an"
            | "and"
            | "how"
            | "i"
            | "is"
            | "of"
            | "one"
            | "should"
            | "the"
            | "this"
            | "to"
            | "what"
            | "why"
            | "with"
    )
}

fn document_reference_id(reference: &str) -> &str {
    reference
        .split_once('#')
        .map_or(reference, |(document, _)| document)
}

fn section_reference_id(reference: &str) -> &str {
    reference
        .split_once('#')
        .map_or(reference, |(_, section)| section)
}

fn context_invalid_params(message: impl Into<String>) -> PublicError {
    PublicError::new(
        -32602,
        "RBX_CONTEXT_INVALID_PARAMS",
        "validation",
        message,
        false,
    )
}

fn context_token_invalid(message: impl Into<String>) -> PublicError {
    PublicError::new(
        -32018,
        "RBX_CONTEXT_TOKEN_INVALID",
        "identity",
        message,
        false,
    )
}

fn context_not_found(message: impl Into<String>) -> PublicError {
    PublicError::new(
        -32019,
        "RBX_CONTEXT_NOT_FOUND",
        "availability",
        message,
        false,
    )
}

fn context_internal() -> PublicError {
    PublicError::new(
        -32603,
        "RBX_HOST_INTERNAL",
        "internal",
        "The host could not produce a bounded context result.",
        false,
    )
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use serde::Deserialize;

    use super::model::{MAX_CONTEXT_PLAN_BYTES, MAX_CONTEXT_QUESTION_BYTES, MAX_CONTEXT_ROUTES};
    use super::*;

    fn service() -> ContextService {
        ContextService::new(42).expect("context service should load")
    }

    fn deadline() -> Instant {
        Instant::now() + Duration::from_secs(1)
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct AcceptanceFixture {
        version: u32,
        project_token: String,
        cases: Vec<AcceptanceCase>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct AcceptanceCase {
        id: String,
        question: String,
        expected_top_level_class: String,
        expected_question_type: String,
        required_routes: Vec<String>,
        optional_routes: Vec<String>,
        expected_entity_count: usize,
        unknown_contains: Vec<String>,
        forbidden_routes: Vec<String>,
    }

    #[test]
    fn shared_acceptance_fixture_exercises_the_production_resolver() {
        let fixture: AcceptanceFixture = serde_json::from_str(include_str!(
            "../../../../../test/fixtures/context-router-acceptance.json"
        ))
        .expect("shared acceptance fixture should parse");
        assert_eq!(fixture.version, 1);
        assert_eq!(fixture.cases.len(), 20);
        let service = service();
        for acceptance in fixture.cases {
            let result = service
                .resolve(
                    ContextResolveParams {
                        project_token: fixture.project_token.clone(),
                        question: acceptance.question,
                    },
                    &CancellationToken::default(),
                    deadline(),
                )
                .unwrap_or_else(|error| panic!("{} failed: {}", acceptance.id, error.code));
            assert_eq!(
                result.classification.top_level_class, acceptance.expected_top_level_class,
                "{} top-level class",
                acceptance.id
            );
            assert_eq!(
                result.classification.question_type, acceptance.expected_question_type,
                "{} question type",
                acceptance.id
            );
            let route_ids = result
                .routes
                .iter()
                .map(|route| route.id.as_str())
                .collect::<HashSet<_>>();
            for route in acceptance
                .required_routes
                .iter()
                .chain(&acceptance.optional_routes)
            {
                assert!(
                    route_ids.contains(route.as_str()),
                    "{} missing {route}",
                    acceptance.id
                );
            }
            for route in acceptance.forbidden_routes {
                assert!(
                    !route_ids.contains(route.as_str()),
                    "{} selected forbidden {route}",
                    acceptance.id
                );
            }
            assert_eq!(result.entities.len(), acceptance.expected_entity_count);
            for expected in acceptance.unknown_contains {
                assert!(
                    result
                        .unknowns
                        .iter()
                        .any(|unknown| unknown.message.contains(&expected)),
                    "{} missing unknown {expected}",
                    acceptance.id
                );
            }
        }
    }

    #[test]
    fn every_declared_specific_entity_type_routes_without_invention() {
        let service = service();
        assert_eq!(service.registry.entity_types.len(), 19);
        for entity_type in &service.registry.entity_types {
            let result = service
                .resolve(
                    ContextResolveParams {
                        project_token: "prj_test".to_owned(),
                        question: format!(
                            "What context applies to one specific {}?",
                            entity_type.replace('-', " ")
                        ),
                    },
                    &CancellationToken::default(),
                    deadline(),
                )
                .expect("specific entity type should resolve safely");
            assert!(result.entities.is_empty());
            assert!(
                result
                    .routes
                    .iter()
                    .any(|route| route.id == "game-entity.exact")
            );
            let mapped_route = service
                .registry
                .entity_type_routes
                .get(entity_type)
                .expect("declared type should have a shared route");
            assert!(result.routes.iter().any(|route| &route.id == mapped_route));
            assert!(result.unknowns.iter().any(|unknown| {
                unknown.code == ContextUnknownCode::EntityNotConfirmed
                    && unknown.message.contains(entity_type)
            }));
        }
    }

    #[test]
    fn bounded_selection_reports_omitted_categories() {
        let service = service();
        let mut phrases = Vec::new();
        for route in service
            .registry
            .routes
            .iter()
            .filter(|route| route.status == "active")
        {
            let Some(phrase) = route.keywords.first() else {
                continue;
            };
            let candidate = format!("Review {}.", phrases.join("; "));
            if candidate.len().saturating_add(phrase.len()) > 900 {
                break;
            }
            phrases.push(phrase.clone());
        }
        let result = service
            .resolve(
                ContextResolveParams {
                    project_token: "prj_test".to_owned(),
                    question: format!("Review {}.", phrases.join("; ")),
                },
                &CancellationToken::default(),
                deadline(),
            )
            .expect("broad bounded route query should resolve");
        assert_eq!(
            result.routes.len(),
            service.registry.limits.max_selected_routes
        );
        assert!(result.unknowns.iter().any(|unknown| {
            unknown.code == ContextUnknownCode::SelectionTruncated
                && unknown.message.contains("routes")
        }));
        assert_eq!(result.verification_state, ContextVerificationState::Partial);

        let source_capped = service
            .resolve(
                ContextResolveParams {
                    project_token: "prj_test".to_owned(),
                    question: "Review roblox.platform.deprecations roblox.platform.luau roblox.platform.open-cloud roblox.platform.physics and roblox release notes now."
                        .to_owned(),
                },
                &CancellationToken::default(),
                deadline(),
            )
            .expect("source-capped query should resolve safely");
        assert_eq!(
            source_capped.official_sources.len(),
            service.registry.limits.official_source_excerpts
        );
        assert!(source_capped.unknowns.iter().any(|unknown| {
            unknown.code == ContextUnknownCode::SelectionTruncated
                && unknown.message.contains("official sources")
        }));

        let unknown_capped = service
            .resolve(
                ContextResolveParams {
                    project_token: "prj_test".to_owned(),
                    question: "Review roblox.platform.engine-api and one specific vehicle weapon ability item npc enemy boss quest remote."
                        .to_owned(),
                },
                &CancellationToken::default(),
                deadline(),
            )
            .expect("unknown-capped query should resolve safely");
        assert!(unknown_capped.unknowns.len() <= service.registry.limits.max_unknowns);
        assert!(
            unknown_capped
                .unknowns
                .iter()
                .any(|unknown| unknown.code == ContextUnknownCode::SelectionTruncated)
        );
    }

    #[test]
    fn unknown_capacity_reports_truncation_without_route_overflow() {
        let service = service();
        let result = service
            .resolve(
                ContextResolveParams {
                    project_token: "prj_test".to_owned(),
                    question: "Review one specific boss enemy map zone service controller module data schema currency system now."
                        .to_owned(),
                },
                &CancellationToken::default(),
                deadline(),
            )
            .expect("unknown-capped query should resolve safely");

        assert_eq!(
            result
                .routes
                .iter()
                .map(|route| route.id.as_str())
                .collect::<Vec<_>>(),
            vec![
                "game.economy",
                "game.enemy-ai",
                "game.world",
                "project-architecture.current",
                "game-entity.exact",
            ]
        );
        assert!(result.routes.len() < service.registry.limits.max_selected_routes);
        assert_eq!(result.unknowns.len(), service.registry.limits.max_unknowns);
        assert!(result.unknowns.iter().any(|unknown| {
            unknown.code == ContextUnknownCode::SelectionTruncated
                && unknown.message == "TODO: Confirm omitted bounded context categories: unknowns."
        }));
        assert_eq!(result.verification_state, ContextVerificationState::Partial);
    }

    fn service_with_composite_entities() -> ContextService {
        let mut service = service();
        for (entity_type, source_root, token) in [
            ("weapon", "weapon", "ent_0000000000000001"),
            ("ability", "ability", "ent_0000000000000002"),
        ] {
            let index = service.registry.entities.len();
            service.registry.entities.push(EntityRecord {
                entity_type: entity_type.to_owned(),
                id: "shared-alpha".to_owned(),
                display_name: "Shared Alpha".to_owned(),
                aliases: if entity_type == "ability" {
                    vec!["shared alpha".to_owned(), "alpha".to_owned()]
                } else {
                    vec!["shared alpha".to_owned()]
                },
                tags: Vec::new(),
                source_paths: vec![format!("src/{source_root}/shared-alpha.luau")],
                configuration_paths: vec![format!("config/{source_root}/shared-alpha.json")],
                data_model_paths: Vec::new(),
                documents: vec!["context.entity".to_owned()],
                tests: vec![format!("test/{source_root}/shared-alpha.test.luau")],
                owner: None,
                status: "confirmed".to_owned(),
                last_indexed_commit: None,
            });
            service
                .registry
                .entity_tokens
                .insert(token.to_owned(), index);
        }
        service
    }

    #[test]
    fn composite_entity_identity_scopes_searches_and_tests() {
        let service = service_with_composite_entities();
        let result = service
            .resolve(
                ContextResolveParams {
                    project_token: "prj_test".to_owned(),
                    question: "Review one specific weapon named shared alpha.".to_owned(),
                },
                &CancellationToken::default(),
                deadline(),
            )
            .expect("confirmed composite entity should resolve");
        assert_eq!(result.entities.len(), 1);
        assert_eq!(result.entities[0].entity_type, "weapon");
        let serialized = serde_json::to_string(&result).expect("plan should serialize");
        assert!(serialized.contains("src/weapon/shared-alpha.luau"));
        assert!(serialized.contains("config/weapon/shared-alpha.json"));
        assert!(serialized.contains("test/weapon/shared-alpha.test.luau"));
        assert!(!serialized.contains("/ability/"));

        let saturated = service
            .resolve(
                ContextResolveParams {
                    project_token: "prj_test".to_owned(),
                    question: "Review one specific ability named shared alpha plus harness.preload game.combat.damage game.combat.melee game.combat.ranged game.combat.projectiles game.combat.hit-detection game.combat.blocking game.combat.parrying."
                        .to_owned(),
                },
                &CancellationToken::default(),
                deadline(),
            )
            .expect("saturated confirmed entity should resolve");
        assert_eq!(saturated.entities.len(), 1);
        assert_eq!(saturated.entities[0].entity_type, "ability");
        assert_eq!(saturated.classification.top_level_class, "game-entity");
        let saturated_serialized =
            serde_json::to_string(&saturated).expect("saturated plan should serialize");
        assert!(saturated_serialized.contains("src/ability/shared-alpha.luau"));
        assert!(saturated_serialized.contains("config/ability/shared-alpha.json"));
        assert!(saturated_serialized.contains("test/ability/shared-alpha.test.luau"));
        assert_eq!(
            saturated.code_searches[0].query,
            "src/ability/shared-alpha.luau"
        );
        assert_eq!(
            saturated.code_searches[1].query,
            "config/ability/shared-alpha.json"
        );
        assert_eq!(
            saturated.tests[0].query,
            "test/ability/shared-alpha.test.luau"
        );
    }

    #[test]
    fn unique_entity_aliases_seed_routes_and_ambiguous_aliases_remain_unknown() {
        let service = service_with_composite_entities();
        let alias_result = service
            .resolve(
                ContextResolveParams {
                    project_token: "prj_test".to_owned(),
                    question: "Review alpha.".to_owned(),
                },
                &CancellationToken::default(),
                deadline(),
            )
            .expect("unique confirmed alias should resolve");
        assert_eq!(alias_result.entities.len(), 1);
        assert_eq!(alias_result.entities[0].entity_type, "ability");
        assert!(
            alias_result
                .routes
                .iter()
                .any(|route| route.id == "game.abilities")
        );
        assert!(
            alias_result
                .routes
                .iter()
                .any(|route| route.id == "game-entity.exact")
        );
        assert_eq!(
            alias_result.code_searches[0].query,
            "src/ability/shared-alpha.luau"
        );
        assert_eq!(
            alias_result.code_searches[1].query,
            "config/ability/shared-alpha.json"
        );
        assert_eq!(
            alias_result.tests[0].query,
            "test/ability/shared-alpha.test.luau"
        );
        assert_eq!(alias_result.classification.top_level_class, "game-entity");

        let ambiguous = service
            .resolve(
                ContextResolveParams {
                    project_token: "prj_test".to_owned(),
                    question: "Review shared alpha.".to_owned(),
                },
                &CancellationToken::default(),
                deadline(),
            )
            .expect("ambiguous alias should remain bounded");
        assert!(ambiguous.entities.is_empty());
        assert!(ambiguous.unknowns.iter().any(|unknown| {
            unknown.code == ContextUnknownCode::EntityNotConfirmed
                && unknown.message.contains("ambiguous entity alias")
        }));
    }

    #[test]
    fn resolve_is_bounded_and_does_not_invent_entities() {
        let service = service();
        let result = service
            .resolve(
                ContextResolveParams {
                    project_token: "prj_test".to_owned(),
                    question: "What context applies to one specific vehicle?".to_owned(),
                },
                &CancellationToken::default(),
                deadline(),
            )
            .expect("context should resolve");
        assert!(result.routes.len() <= MAX_CONTEXT_ROUTES);
        assert!(result.entities.is_empty());
        assert!(
            result
                .unknowns
                .iter()
                .any(|unknown| unknown.code == ContextUnknownCode::EntityNotConfirmed)
        );
        assert!(
            serde_json::to_vec(&result).expect("serialize plan").len() <= MAX_CONTEXT_PLAN_BYTES
        );
        assert!(
            result
                .current_capabilities
                .iter()
                .chain(&result.current_limitations)
                .all(|value| value.len() <= MAX_CONTEXT_CAPABILITY_TEXT_BYTES)
        );
    }

    #[test]
    fn resolve_enforces_loading_categories_and_route_limits() {
        let service = service();
        let result = service
            .resolve(
                ContextResolveParams {
                    project_token: "prj_test".to_owned(),
                    question: "How should melee hit detection be validated securely?".to_owned(),
                },
                &CancellationToken::default(),
                deadline(),
            )
            .expect("context should resolve");
        let limits = &service.registry.limits;

        assert!(
            result
                .documents
                .iter()
                .any(|document| document.id == "context.router")
        );
        assert!(
            result
                .documents
                .iter()
                .any(|document| document.id == "context.source-of-truth")
        );
        assert!(
            result
                .documents
                .iter()
                .filter(|document| document.reason.starts_with("Required by route "))
                .count()
                <= limits.required_domain_documents
        );
        assert!(
            result
                .documents
                .iter()
                .filter(|document| document.reason.starts_with("Required by confirmed entity "))
                .count()
                <= limits.entity_documents
        );
        assert!(
            result
                .documents
                .iter()
                .filter(|document| document.reason.starts_with("Optional supporting document "))
                .count()
                <= limits.optional_project_documents
        );
        let mut truncations = HashSet::new();
        for scored in service.score_routes(
            &normalize("How should melee hit detection be validated securely?"),
            "testing",
            &[],
            &mut truncations,
        ) {
            assert!(
                result
                    .documents
                    .iter()
                    .filter(|document| {
                        document
                            .reason
                            .contains(&format!("route {}.", scored.route.id))
                    })
                    .count()
                    <= scored.route.max_documents
            );
        }
        let selected_document_ids = result
            .documents
            .iter()
            .map(|document| document.id.as_str())
            .collect::<HashSet<_>>();
        assert!(
            result
                .sections
                .iter()
                .all(|section| selected_document_ids.contains(section.document_id.as_str()))
        );
        assert!(result.official_sources.len() <= limits.official_source_excerpts);
    }

    #[test]
    fn oversized_and_cancelled_requests_fail_closed() {
        let service = service();
        let oversized = service
            .resolve(
                ContextResolveParams {
                    project_token: "prj_test".to_owned(),
                    question: "x".repeat(MAX_CONTEXT_QUESTION_BYTES + 1),
                },
                &CancellationToken::default(),
                deadline(),
            )
            .expect_err("oversized question should fail");
        assert_eq!(oversized.code, "RBX_CONTEXT_INVALID_PARAMS");
        let cancellation = CancellationToken::default();
        cancellation.cancel();
        let cancelled = service
            .search(
                ContextSearchParams {
                    project_token: "prj_test".to_owned(),
                    query: "host".to_owned(),
                    scope: None,
                    limit: None,
                },
                &cancellation,
                deadline(),
            )
            .expect_err("cancelled search should fail");
        assert_eq!(cancelled.code, "RBX_HOST_CANCELLED");
    }

    #[test]
    fn document_content_redacts_absolute_windows_paths() {
        let redacted =
            sanitize_public_document("Use `C:\\private\\root\\file` and docs/context/README.md.");
        assert!(!redacted.contains("C:\\"));
        assert!(redacted.contains("[local path omitted]"));
        assert!(redacted.contains("docs/context/README.md"));
    }

    #[test]
    fn official_source_areas_map_to_the_bounded_canonical_indexes() {
        assert_eq!(
            source_ids_for_area("deprecations"),
            &[
                "roblox.engine.deprecated.inventory",
                "roblox.engine.api.agent-index"
            ]
        );
        assert_eq!(
            source_ids_for_area("luau"),
            &["luau.docs.home", "luau.repository"]
        );
        assert_eq!(
            source_ids_for_area("physics"),
            &["roblox.creator.docs.agent-index"]
        );
    }

    #[test]
    fn acceptance_routes_preserve_top_level_distinctions() {
        let service = service();
        for (question, top_level, question_type, required_route) in [
            (
                "How should I package the Windows desktop application?",
                "packaging",
                "implementation",
                "packaging.desktop-electron",
            ),
            (
                "Why is a car's rear suspension bouncing?",
                "game-system",
                "debugging",
                "game.vehicles.suspension",
            ),
            (
                "How should I diagnose a player lifecycle memory leak?",
                "performance",
                "debugging",
                "performance.memory-lifetime",
            ),
            (
                "What does the current host protocol support?",
                "harness",
                "implementation",
                "harness.host-protocol",
            ),
            (
                "Is this Roblox API deprecated?",
                "roblox-platform",
                "review",
                "roblox.platform.deprecations",
            ),
            (
                "What context applies to one specific vehicle?",
                "game-system",
                "documentation",
                "game.vehicles.architecture",
            ),
        ] {
            let result = service
                .resolve(
                    ContextResolveParams {
                        project_token: "prj_test".to_owned(),
                        question: question.to_owned(),
                    },
                    &CancellationToken::default(),
                    deadline(),
                )
                .expect("acceptance question should resolve");
            assert_eq!(
                result.classification.top_level_class, top_level,
                "{question}"
            );
            assert_eq!(
                result.classification.question_type, question_type,
                "{question}"
            );
            assert!(
                result.routes.iter().any(|route| route.id == required_route),
                "missing {required_route} for {question}: {:?}",
                result
                    .routes
                    .iter()
                    .map(|route| &route.id)
                    .collect::<Vec<_>>()
            );
        }
    }

    #[test]
    fn exact_unindexed_entities_return_an_actionable_unknown() {
        let result = service()
            .resolve(
                ContextResolveParams {
                    project_token: "prj_test".to_owned(),
                    question: "What documents apply to one specific weapon?".to_owned(),
                },
                &CancellationToken::default(),
                deadline(),
            )
            .expect("exact entity question should resolve");
        assert!(result.entities.is_empty());
        assert!(result.unknowns.iter().any(|unknown| {
            unknown.code == ContextUnknownCode::EntityNotConfirmed
                && unknown.message.contains("exact weapon identity")
        }));
    }

    #[test]
    fn unmatched_question_uses_fallback_without_claiming_verification() {
        let result = service()
            .resolve(
                ContextResolveParams {
                    project_token: "prj_test".to_owned(),
                    question: "nonsense zxqv blort".to_owned(),
                },
                &CancellationToken::default(),
                deadline(),
            )
            .expect("fallback question should resolve safely");
        assert_eq!(result.routes.len(), 1);
        assert_eq!(result.routes[0].id, "documentation.context-system");
        assert!(result.entities.is_empty());
        assert_eq!(result.classification.top_level_class, "documentation");
        assert!(
            result
                .unknowns
                .iter()
                .any(|unknown| unknown.code == ContextUnknownCode::RouteNotConfirmed)
        );
        assert_eq!(result.verification_state, ContextVerificationState::Unknown);
    }
}
