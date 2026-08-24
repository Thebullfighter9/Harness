"use strict";

const MAX_SNAPSHOT_BYTES = 512 * 1024;
const MAX_CONTEXT_PLAN_BYTES = 65_536;
const TOKEN_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/u;
const REASON_CATEGORY_PATTERN = /^[a-z][a-z0-9_]{2,63}$/u;
const CONTEXT_SAFE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/u;
const CONTEXT_UNKNOWN_CODE_PATTERN = /^[A-Z][A-Z0-9_]*$/u;
const OPAQUE_CONTEXT_TOKEN_PATTERN = /^[a-z]+_[a-f0-9]{16}$/iu;
const OPAQUE_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const AVAILABILITIES = Object.freeze(["ready", "degraded", "unavailable", "unknown"]);
const EVIDENCE_LEVELS = Object.freeze(["verified", "observed", "inferred", "unknown"]);
const OWNERSHIP_CLASSES = Object.freeze([
  "appOwned",
  "phaseOwned",
  "previousTaskOwned",
  "userOwned",
  "unknown",
]);
const PROJECT_TYPES = Object.freeze(["development", "smoke", "unknown"]);
const VALIDATION_STATES = Object.freeze(["valid", "invalid", "unavailable", "unknown"]);
const FINGERPRINT_STATES = Object.freeze(["match", "mismatch", "missing", "unknown"]);
const MATCH_STATES = Object.freeze(["match", "mismatch", "notChecked", "unknown"]);
const STUDIO_MODES = Object.freeze(["edit", "play", "unknown"]);
const LISTENER_STATES = Object.freeze(["listening", "notListening", "unknown"]);
const PLUGIN_CONNECTIONS = Object.freeze(["connected", "disconnected", "unknown"]);
const PROBE_STATES = Object.freeze(["available", "passed", "failed", "notRun", "unknown"]);
const SEVERITIES = Object.freeze(["info", "warning", "error"]);
const CATEGORIES = Object.freeze([
  "host",
  "project",
  "toolchain",
  "studio",
  "rojo",
  "studioMcp",
  "refresh",
  "security",
  "application",
]);
const REFRESH_STATES = Object.freeze([
  "idle",
  "queued",
  "acquiring",
  "running",
  "cancelling",
  "succeeded",
  "failed",
  "cancelled",
  "timedOut",
  "rejected",
]);
const CONTEXT_TOP_LEVEL_CLASSES = Object.freeze([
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
]);
const CONTEXT_QUESTION_TYPES = Object.freeze([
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
]);
const CONTEXT_SCOPES = Object.freeze(["harness", "roblox-game", "mixed"]);
const CONTEXT_VERIFICATION_STATES = Object.freeze([
  "verified",
  "partial",
  "requires_verification",
  "unknown",
]);
const CONTEXT_CONFIDENCE = Object.freeze(["high", "medium", "low", "unknown"]);
const CONTEXT_BLOCKING_IMPACT = Object.freeze(["blocking", "non_blocking", "unknown"]);

const CHANNELS = Object.freeze({
  getSnapshot: "rbx-control:control:get-snapshot",
  listProjects: "rbx-control:control:list-projects",
  selectProject: "rbx-control:control:select-project",
  refresh: "rbx-control:control:refresh",
  cancelRefresh: "rbx-control:control:cancel-refresh",
  getActivityPage: "rbx-control:control:get-activity-page",
  previewContext: "rbx-control:control:preview-context",
  snapshot: "rbx-control:control:snapshot",
});
const OPERATIONS = Object.freeze(
  Object.keys(CHANNELS).filter((operation) => operation !== "snapshot"),
);

function fail(message) {
  throw new TypeError(message);
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactObject(value, keys, label) {
  if (!isObject(value)) fail(`${label} must be an object.`);
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    fail(`${label} contains unexpected or missing fields.`);
  }
  return value;
}

function objectWithOptionalKeys(value, keys, label) {
  if (value === undefined) return {};
  if (!isObject(value)) fail(`${label} must be an object.`);
  const allowed = new Set(keys);
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    fail(`${label} contains an unexpected field.`);
  }
  return value;
}

function utf8Length(value) {
  if (typeof Buffer !== "undefined") return Buffer.byteLength(value, "utf8");
  return new TextEncoder().encode(value).byteLength;
}

function boundedText(value, label, maximum, { empty = false, nullable = false } = {}) {
  if (nullable && value === null) return null;
  if (typeof value !== "string" || (!empty && value.length === 0) || value.length > maximum) {
    fail(`${label} must be a bounded string.`);
  }
  if (value.includes("\0")) fail(`${label} contains a forbidden null character.`);
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0xd800 || code > 0xdfff) continue;
    if (code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        index += 1;
        continue;
      }
    }
    fail(`${label} contains an invalid Unicode surrogate.`);
  }
  return value;
}

function boundedUtf8Text(value, label, maximum, options) {
  const text = boundedText(value, label, maximum, options);
  if (text !== null && utf8Length(text) > maximum) {
    fail(`${label} exceeds its UTF-8 byte limit.`);
  }
  return text;
}

function contextSafeId(value, label) {
  const id = boundedText(value, label, 128);
  if (
    !CONTEXT_SAFE_ID_PATTERN.test(id) ||
    OPAQUE_CONTEXT_TOKEN_PATTERN.test(id) ||
    OPAQUE_UUID_PATTERN.test(id)
  ) {
    fail(`${label} is not a safe context ID.`);
  }
  return id;
}

function contextUnknownCode(value, label) {
  const code = boundedText(value, label, 128);
  if (!CONTEXT_UNKNOWN_CODE_PATTERN.test(code) || OPAQUE_CONTEXT_TOKEN_PATTERN.test(code)) {
    fail(`${label} is not a context unknown code.`);
  }
  return code;
}

function enumeration(value, allowed, label) {
  if (!allowed.includes(value)) fail(`${label} is unsupported.`);
  return value;
}

function boolean(value, label) {
  if (typeof value !== "boolean") fail(`${label} must be boolean.`);
  return value;
}

function integer(value, label, minimum = 0, maximum = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    fail(`${label} must be a bounded integer.`);
  }
  return value;
}

function timestamp(value, label, { nullable = false } = {}) {
  if (nullable && value === null) return null;
  if (!Number.isFinite(value) || value < 0) fail(`${label} must be a finite timestamp.`);
  return value;
}

function token(value, label) {
  if (typeof value !== "string" || !TOKEN_PATTERN.test(value)) {
    fail(`${label} must be a main-issued opaque token.`);
  }
  return value;
}

function boundedArray(value, label, maximum, validator) {
  if (!Array.isArray(value) || value.length > maximum) fail(`${label} must be a bounded array.`);
  return value.map((item, index) => validator(item, `${label}[${index}]`));
}

function validatePublicStatusFields(value, label) {
  const availability = enumeration(value.availability, AVAILABILITIES, `${label}.availability`);
  const reasonCategory = boundedText(value.reasonCategory, `${label}.reasonCategory`, 64, {
    nullable: true,
  });
  const reason = boundedText(value.reason, `${label}.reason`, 256);
  if (reasonCategory !== null && !REASON_CATEGORY_PATTERN.test(reasonCategory)) {
    fail(`${label}.reasonCategory must be a stable bounded category.`);
  }
  if ((availability === "degraded" || availability === "unavailable") && reasonCategory === null) {
    fail(`${label} must include a reasonCategory when it is degraded or unavailable.`);
  }
  return {
    availability,
    evidence: enumeration(value.evidence, EVIDENCE_LEVELS, `${label}.evidence`),
    checkedAt: timestamp(value.checkedAt, `${label}.checkedAt`, { nullable: true }),
    reasonCategory,
    reason,
    nextAction: boundedText(value.nextAction, `${label}.nextAction`, 256, { nullable: true }),
  };
}

function validatePublicStatus(value, label) {
  const status = exactObject(
    value,
    ["availability", "evidence", "checkedAt", "reasonCategory", "reason", "nextAction"],
    label,
  );
  return validatePublicStatusFields(status, label);
}

function validateProject(value, label) {
  if (value === null) return null;
  const project = exactObject(
    value,
    [
      "projectToken",
      "displayName",
      "projectType",
      "validation",
      "fingerprintState",
      "availability",
      "evidence",
      "checkedAt",
      "reasonCategory",
      "reason",
      "nextAction",
    ],
    label,
  );
  return {
    projectToken: token(project.projectToken, `${label}.projectToken`),
    displayName: boundedText(project.displayName, `${label}.displayName`, 128),
    projectType: enumeration(project.projectType, PROJECT_TYPES, `${label}.projectType`),
    validation: enumeration(project.validation, VALIDATION_STATES, `${label}.validation`),
    fingerprintState: enumeration(
      project.fingerprintState,
      FINGERPRINT_STATES,
      `${label}.fingerprintState`,
    ),
    ...validatePublicStatusFields(project, label),
  };
}

function validateToolItem(value, label) {
  const item = exactObject(
    value,
    [
      "name",
      "expectedVersion",
      "observedVersion",
      "availability",
      "evidence",
      "checkedAt",
      "reasonCategory",
      "reason",
      "nextAction",
    ],
    label,
  );
  return {
    name: boundedText(item.name, `${label}.name`, 64),
    expectedVersion: boundedText(item.expectedVersion, `${label}.expectedVersion`, 64, {
      nullable: true,
    }),
    observedVersion: boundedText(item.observedVersion, `${label}.observedVersion`, 64, {
      nullable: true,
    }),
    ...validatePublicStatusFields(item, label),
  };
}

function validateToolchain(value, label) {
  const toolchain = exactObject(
    value,
    [
      "readyCount",
      "totalCount",
      "items",
      "availability",
      "evidence",
      "checkedAt",
      "reasonCategory",
      "reason",
      "nextAction",
    ],
    label,
  );
  const totalCount = integer(toolchain.totalCount, `${label}.totalCount`, 0, 16);
  const readyCount = integer(toolchain.readyCount, `${label}.readyCount`, 0, totalCount);
  const items = boundedArray(toolchain.items, `${label}.items`, 16, validateToolItem);
  if (items.length !== totalCount) fail(`${label}.totalCount must equal the item count.`);
  return { readyCount, totalCount, items, ...validatePublicStatusFields(toolchain, label) };
}

function validateStudio(value, label) {
  const studio = exactObject(
    value,
    [
      "version",
      "processPresent",
      "ownership",
      "mode",
      "placeName",
      "projectMatch",
      "controlEligible",
      "availability",
      "evidence",
      "checkedAt",
      "reasonCategory",
      "reason",
      "nextAction",
    ],
    label,
  );
  return {
    version: boundedText(studio.version, `${label}.version`, 64, { nullable: true }),
    processPresent: boolean(studio.processPresent, `${label}.processPresent`),
    ownership: enumeration(studio.ownership, OWNERSHIP_CLASSES, `${label}.ownership`),
    mode: enumeration(studio.mode, STUDIO_MODES, `${label}.mode`),
    placeName: boundedText(studio.placeName, `${label}.placeName`, 128, { nullable: true }),
    projectMatch: enumeration(studio.projectMatch, MATCH_STATES, `${label}.projectMatch`),
    controlEligible: boolean(studio.controlEligible, `${label}.controlEligible`),
    ...validatePublicStatusFields(studio, label),
  };
}

function validateRojo(value, label) {
  const rojo = exactObject(
    value,
    [
      "expectedVersion",
      "processPresent",
      "observedVersion",
      "projectMatch",
      "listenerState",
      "pluginConnection",
      "availability",
      "evidence",
      "checkedAt",
      "reasonCategory",
      "reason",
      "nextAction",
    ],
    label,
  );
  return {
    expectedVersion: boundedText(rojo.expectedVersion, `${label}.expectedVersion`, 64, {
      nullable: true,
    }),
    processPresent: boolean(rojo.processPresent, `${label}.processPresent`),
    observedVersion: boundedText(rojo.observedVersion, `${label}.observedVersion`, 64, {
      nullable: true,
    }),
    projectMatch: enumeration(rojo.projectMatch, MATCH_STATES, `${label}.projectMatch`),
    listenerState: enumeration(rojo.listenerState, LISTENER_STATES, `${label}.listenerState`),
    pluginConnection: enumeration(
      rojo.pluginConnection,
      PLUGIN_CONNECTIONS,
      `${label}.pluginConnection`,
    ),
    ...validatePublicStatusFields(rojo, label),
  };
}

function validateStudioMcp(value, label) {
  const studioMcp = exactObject(
    value,
    [
      "clientConnected",
      "processPresent",
      "selectedStudioMatch",
      "toolCount",
      "probe",
      "availability",
      "evidence",
      "checkedAt",
      "reasonCategory",
      "reason",
      "nextAction",
    ],
    label,
  );
  if (studioMcp.clientConnected !== null && typeof studioMcp.clientConnected !== "boolean") {
    fail(`${label}.clientConnected must be boolean or null.`);
  }
  const toolCount =
    studioMcp.toolCount === null
      ? null
      : integer(studioMcp.toolCount, `${label}.toolCount`, 0, 1_000);
  return {
    processPresent: boolean(studioMcp.processPresent, `${label}.processPresent`),
    clientConnected: studioMcp.clientConnected,
    selectedStudioMatch: enumeration(
      studioMcp.selectedStudioMatch,
      MATCH_STATES,
      `${label}.selectedStudioMatch`,
    ),
    toolCount,
    probe: enumeration(studioMcp.probe, PROBE_STATES, `${label}.probe`),
    ...validatePublicStatusFields(studioMcp, label),
  };
}

function validateWarning(value, label) {
  const warning = exactObject(value, ["warningToken", "severity", "message", "evidence"], label);
  return {
    warningToken: token(warning.warningToken, `${label}.warningToken`),
    severity: enumeration(warning.severity, SEVERITIES, `${label}.severity`),
    message: boundedText(warning.message, `${label}.message`, 256),
    evidence: enumeration(warning.evidence, EVIDENCE_LEVELS, `${label}.evidence`),
  };
}

function validateActivityDetail(value, label) {
  const detail = exactObject(value, ["label", "value"], label);
  return {
    label: boundedText(detail.label, `${label}.label`, 64),
    value: boundedText(detail.value, `${label}.value`, 256, { empty: true }),
  };
}

function validateActivityEvent(value, label) {
  const event = exactObject(
    value,
    ["eventToken", "timestamp", "category", "severity", "message", "details"],
    label,
  );
  return {
    eventToken: token(event.eventToken, `${label}.eventToken`),
    timestamp: timestamp(event.timestamp, `${label}.timestamp`),
    category: enumeration(event.category, CATEGORIES, `${label}.category`),
    severity: enumeration(event.severity, SEVERITIES, `${label}.severity`),
    message: boundedText(event.message, `${label}.message`, 256),
    details: boundedArray(event.details, `${label}.details`, 8, validateActivityDetail),
  };
}

function validateActivity(value, label) {
  const activity = exactObject(value, ["items", "nextCursorToken", "truncated"], label);
  return {
    items: boundedArray(activity.items, `${label}.items`, 50, validateActivityEvent),
    nextCursorToken:
      activity.nextCursorToken === null
        ? null
        : token(activity.nextCursorToken, `${label}.nextCursorToken`),
    truncated: boolean(activity.truncated, `${label}.truncated`),
  };
}

function validateRefresh(value, label) {
  const refresh = exactObject(
    value,
    ["state", "refreshToken", "progressPercent", "progressMessage", "startedAt", "deadlineAt"],
    label,
  );
  return {
    state: enumeration(refresh.state, REFRESH_STATES, `${label}.state`),
    refreshToken:
      refresh.refreshToken === null ? null : token(refresh.refreshToken, `${label}.refreshToken`),
    progressPercent:
      refresh.progressPercent === null
        ? null
        : integer(refresh.progressPercent, `${label}.progressPercent`, 0, 100),
    progressMessage: boundedText(refresh.progressMessage, `${label}.progressMessage`, 160, {
      nullable: true,
    }),
    startedAt: timestamp(refresh.startedAt, `${label}.startedAt`, { nullable: true }),
    deadlineAt: timestamp(refresh.deadlineAt, `${label}.deadlineAt`, { nullable: true }),
  };
}

function validateContextClassification(value, label) {
  const classification = exactObject(value, ["topLevelClass", "questionType", "scope"], label);
  return {
    topLevelClass: enumeration(
      classification.topLevelClass,
      CONTEXT_TOP_LEVEL_CLASSES,
      `${label}.topLevelClass`,
    ),
    questionType: enumeration(
      classification.questionType,
      CONTEXT_QUESTION_TYPES,
      `${label}.questionType`,
    ),
    scope: enumeration(classification.scope, CONTEXT_SCOPES, `${label}.scope`),
  };
}

function validateContextRoute(value, label) {
  const route = exactObject(value, ["id", "title", "required", "reason"], label);
  return {
    id: contextSafeId(route.id, `${label}.id`),
    title: boundedText(route.title, `${label}.title`, 256),
    required: boolean(route.required, `${label}.required`),
    reason: boundedText(route.reason, `${label}.reason`, 512),
  };
}

function validateContextEntity(value, label) {
  const entity = exactObject(
    value,
    ["token", "id", "entityType", "displayName", "status", "reason"],
    label,
  );
  if (entity.status !== "confirmed") fail(`${label}.status must be confirmed.`);
  return {
    token: token(entity.token, `${label}.token`),
    id: contextSafeId(entity.id, `${label}.id`),
    entityType: boundedText(entity.entityType, `${label}.entityType`, 64),
    displayName: boundedText(entity.displayName, `${label}.displayName`, 256),
    status: "confirmed",
    reason: boundedText(entity.reason, `${label}.reason`, 512),
  };
}

function validateContextDocument(value, label) {
  const document = exactObject(value, ["token", "id", "title", "required", "reason"], label);
  return {
    token: token(document.token, `${label}.token`),
    id: contextSafeId(document.id, `${label}.id`),
    title: boundedText(document.title, `${label}.title`, 256),
    required: boolean(document.required, `${label}.required`),
    reason: boundedText(document.reason, `${label}.reason`, 512),
  };
}

function validateContextSection(value, label) {
  const section = exactObject(
    value,
    ["documentToken", "documentId", "sectionId", "heading", "reason"],
    label,
  );
  return {
    documentToken: token(section.documentToken, `${label}.documentToken`),
    documentId: contextSafeId(section.documentId, `${label}.documentId`),
    sectionId: contextSafeId(section.sectionId, `${label}.sectionId`),
    heading: boundedText(section.heading, `${label}.heading`, 256),
    reason: boundedText(section.reason, `${label}.reason`, 512),
  };
}

function validateContextSearch(value, label) {
  const search = exactObject(value, ["query", "reason"], label);
  return {
    query: boundedText(search.query, `${label}.query`, 512),
    reason: boundedText(search.reason, `${label}.reason`, 512),
  };
}

function validateContextOfficialSource(value, label) {
  const source = exactObject(value, ["id", "title", "verificationState", "reason"], label);
  return {
    id: contextSafeId(source.id, `${label}.id`),
    title: boundedText(source.title, `${label}.title`, 256),
    verificationState: enumeration(
      source.verificationState,
      CONTEXT_VERIFICATION_STATES,
      `${label}.verificationState`,
    ),
    reason: boundedText(source.reason, `${label}.reason`, 512),
  };
}

function validateContextConflict(value, label) {
  const conflict = exactObject(
    value,
    ["id", "claim", "confidence", "blockingImpact", "nextVerificationAction"],
    label,
  );
  return {
    id: contextSafeId(conflict.id, `${label}.id`),
    claim: boundedText(conflict.claim, `${label}.claim`, 512),
    confidence: enumeration(conflict.confidence, CONTEXT_CONFIDENCE, `${label}.confidence`),
    blockingImpact: enumeration(
      conflict.blockingImpact,
      CONTEXT_BLOCKING_IMPACT,
      `${label}.blockingImpact`,
    ),
    nextVerificationAction: boundedText(
      conflict.nextVerificationAction,
      `${label}.nextVerificationAction`,
      512,
    ),
  };
}

function validateContextUnknown(value, label) {
  const unknown = exactObject(value, ["code", "message", "nextVerificationAction"], label);
  return {
    code: contextUnknownCode(unknown.code, `${label}.code`),
    message: boundedText(unknown.message, `${label}.message`, 512),
    nextVerificationAction: boundedText(
      unknown.nextVerificationAction,
      `${label}.nextVerificationAction`,
      512,
    ),
  };
}

function validateContextPlan(value) {
  const plan = exactObject(
    value,
    [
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
    ],
    "context preview plan",
  );
  const result = {
    projectToken: token(plan.projectToken, "context preview plan.projectToken"),
    question: boundedUtf8Text(plan.question, "context preview plan.question", 1_024),
    classification: validateContextClassification(
      plan.classification,
      "context preview plan.classification",
    ),
    routes: boundedArray(plan.routes, "context preview plan.routes", 8, validateContextRoute),
    entities: boundedArray(
      plan.entities,
      "context preview plan.entities",
      4,
      validateContextEntity,
    ),
    documents: boundedArray(
      plan.documents,
      "context preview plan.documents",
      8,
      validateContextDocument,
    ),
    sections: boundedArray(
      plan.sections,
      "context preview plan.sections",
      12,
      validateContextSection,
    ),
    codeSearches: boundedArray(
      plan.codeSearches,
      "context preview plan.codeSearches",
      12,
      validateContextSearch,
    ),
    tests: boundedArray(plan.tests, "context preview plan.tests", 12, validateContextSearch),
    officialSources: boundedArray(
      plan.officialSources,
      "context preview plan.officialSources",
      5,
      validateContextOfficialSource,
    ),
    conflicts: boundedArray(
      plan.conflicts,
      "context preview plan.conflicts",
      8,
      validateContextConflict,
    ),
    unknowns: boundedArray(
      plan.unknowns,
      "context preview plan.unknowns",
      8,
      validateContextUnknown,
    ),
    verificationState: enumeration(
      plan.verificationState,
      CONTEXT_VERIFICATION_STATES,
      "context preview plan.verificationState",
    ),
    estimatedContextBytes: integer(
      plan.estimatedContextBytes,
      "context preview plan.estimatedContextBytes",
      0,
      65_536,
    ),
    currentCapabilities: boundedArray(
      plan.currentCapabilities,
      "context preview plan.currentCapabilities",
      16,
      (item, label) => boundedText(item, label, 256),
    ),
    currentLimitations: boundedArray(
      plan.currentLimitations,
      "context preview plan.currentLimitations",
      16,
      (item, label) => boundedText(item, label, 256),
    ),
  };
  const documentTokens = new Set(result.documents.map((document) => document.token));
  if (result.sections.some((section) => !documentTokens.has(section.documentToken))) {
    fail("context preview plan contains a section for an unselected document.");
  }
  if (utf8Length(JSON.stringify(result)) > MAX_CONTEXT_PLAN_BYTES) {
    fail("context preview plan exceeds the renderer bridge byte limit.");
  }
  return result;
}

function validateSnapshot(value) {
  const snapshot = exactObject(
    value,
    [
      "revision",
      "sessionToken",
      "overall",
      "host",
      "selectedProject",
      "toolchain",
      "studio",
      "rojo",
      "studioMcp",
      "warnings",
      "activity",
      "refresh",
      "dataAgeMs",
      "providerTimedOut",
      "refreshedAt",
    ],
    "control snapshot",
  );
  const result = {
    revision: integer(snapshot.revision, "control snapshot.revision"),
    sessionToken: token(snapshot.sessionToken, "control snapshot.sessionToken"),
    overall: validatePublicStatus(snapshot.overall, "control snapshot.overall"),
    host: validatePublicStatus(snapshot.host, "control snapshot.host"),
    selectedProject: validateProject(snapshot.selectedProject, "control snapshot.selectedProject"),
    toolchain: validateToolchain(snapshot.toolchain, "control snapshot.toolchain"),
    studio: validateStudio(snapshot.studio, "control snapshot.studio"),
    rojo: validateRojo(snapshot.rojo, "control snapshot.rojo"),
    studioMcp: validateStudioMcp(snapshot.studioMcp, "control snapshot.studioMcp"),
    warnings: boundedArray(snapshot.warnings, "control snapshot.warnings", 20, validateWarning),
    activity: validateActivity(snapshot.activity, "control snapshot.activity"),
    refresh: validateRefresh(snapshot.refresh, "control snapshot.refresh"),
    dataAgeMs: integer(snapshot.dataAgeMs, "control snapshot.dataAgeMs", 0, 604_800_000),
    providerTimedOut: boolean(snapshot.providerTimedOut, "control snapshot.providerTimedOut"),
    refreshedAt: timestamp(snapshot.refreshedAt, "control snapshot.refreshedAt", {
      nullable: true,
    }),
  };
  if (utf8Length(JSON.stringify(result)) > MAX_SNAPSHOT_BYTES) {
    fail("control snapshot exceeds the renderer bridge byte limit.");
  }
  return result;
}

function validateError(value, label = "error") {
  const error = exactObject(value, ["code", "message", "retryable"], label);
  if (typeof error.code !== "string" || !ERROR_CODE_PATTERN.test(error.code)) {
    fail(`${label}.code is invalid.`);
  }
  return {
    code: error.code,
    message: boundedText(error.message, `${label}.message`, 512),
    retryable: boolean(error.retryable, `${label}.retryable`),
  };
}

function validateRequest(operation, input) {
  if (!OPERATIONS.includes(operation)) fail("Unknown control desktop operation.");
  if (["getSnapshot", "listProjects", "refresh"].includes(operation)) {
    if (input !== undefined) fail(`${operation} does not accept arguments.`);
    return undefined;
  }
  if (operation === "selectProject") {
    const request = exactObject(input, ["projectToken"], "selectProject request");
    return { projectToken: token(request.projectToken, "projectToken") };
  }
  if (operation === "cancelRefresh") {
    const request = exactObject(input, ["refreshToken"], "cancelRefresh request");
    return { refreshToken: token(request.refreshToken, "refreshToken") };
  }
  if (operation === "previewContext") {
    const request = exactObject(input, ["projectToken", "question"], "previewContext request");
    return {
      projectToken: token(request.projectToken, "projectToken"),
      question: boundedUtf8Text(request.question, "question", 1_024),
    };
  }
  const request = objectWithOptionalKeys(input, ["cursorToken"], "getActivityPage request");
  return request.cursorToken === undefined
    ? {}
    : { cursorToken: token(request.cursorToken, "cursorToken") };
}

function validateResponse(operation, value) {
  if (!OPERATIONS.includes(operation)) fail("Unknown control desktop operation.");
  if (!isObject(value) || typeof value.ok !== "boolean") fail("Control IPC response is invalid.");
  if (value.ok) {
    exactObject(value, ["ok", "value"], "successful control IPC response");
    return {
      ok: true,
      value:
        operation === "previewContext"
          ? validateContextPlan(value.value)
          : validateSnapshot(value.value),
    };
  }
  exactObject(value, ["ok", "error"], "failed control IPC response");
  return { ok: false, error: validateError(value.error) };
}

module.exports = Object.freeze({
  CHANNELS,
  OPERATIONS,
  MAX_SNAPSHOT_BYTES,
  MAX_CONTEXT_PLAN_BYTES,
  validateError,
  validateRequest,
  validateResponse,
  validateContextPlan,
  validateSnapshot,
});
