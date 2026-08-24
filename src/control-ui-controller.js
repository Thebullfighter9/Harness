import { randomUUID } from "node:crypto";
import contract from "./control-desktop-contract.cjs";

const { MAX_CONTEXT_PLAN_BYTES, validateContextPlan, validateSnapshot } = contract;

const RAW_TOKEN = /^[a-z]+_[a-f0-9]{16}$/u;
const REASON_CATEGORY = /^[a-z][a-z0-9_]{2,63}$/u;
const AVAILABILITY = new Set(["ready", "degraded", "unavailable", "unknown"]);
const EVIDENCE = new Set(["verified", "observed", "inferred", "unknown"]);
const OWNERSHIP = new Set(["appOwned", "phaseOwned", "previousTaskOwned", "userOwned", "unknown"]);
const ACTIVITY_CATEGORIES = new Set([
  "host",
  "project",
  "toolchain",
  "studio",
  "rojo",
  "studio_mcp",
  "refresh",
  "security",
]);
const SEVERITIES = new Set(["info", "warning", "error"]);
const ACTIVE_REFRESH_STATES = new Set(["queued", "acquiring", "running", "cancelling"]);
const TERMINAL_REFRESH_STATES = new Set([
  "succeeded",
  "failed",
  "cancelled",
  "timedOut",
  "rejected",
]);
const CONTEXT_TOP_LEVEL_CLASSES = new Set([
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
const CONTEXT_QUESTION_TYPES = new Set([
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
const CONTEXT_SCOPES = new Set(["harness", "roblox-game", "mixed"]);
const CONTEXT_VERIFICATION_STATES = new Set([
  "verified",
  "partial",
  "requires_verification",
  "unknown",
]);
const CONTEXT_CONFIDENCE = new Set(["high", "medium", "low", "unknown"]);
const CONTEXT_BLOCKING_IMPACT = new Set(["blocking", "non_blocking", "unknown"]);
const CONTEXT_SAFE_ID = /^[a-z0-9][a-z0-9._-]*$/u;
const CONTEXT_UNKNOWN_CODE = /^[A-Z][A-Z0-9_]*$/u;
const OPAQUE_CONTEXT_TOKEN = /^[a-z]+_[a-f0-9]{16}$/iu;
const OPAQUE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const MAX_RENDERER_SESSIONS = 8;
const MAX_SESSION_SUBSCRIBERS = 8;
const MAX_CURSOR_TOKENS = 8;
const MAX_ACTIVITY_TOKENS = 200;
const DEFAULT_REFRESH_COOLDOWN_MS = 1_000;
const DEFAULT_NOTIFICATION_COALESCE_MS = 50;

function mapHostActiveRefreshState(value, label) {
  const mapped = {
    Queued: "queued",
    Acquiring: "acquiring",
    Running: "running",
    Cancelling: "cancelling",
  }[value];
  if (!ACTIVE_REFRESH_STATES.has(mapped)) {
    throw controllerError("RBX_HOST_PROTOCOL_ERROR", `${label} is not a supported refresh state.`);
  }
  return mapped;
}

function mapHostRefreshOutcome(value, label) {
  const mapped = {
    Succeeded: "succeeded",
    Failed: "failed",
    Cancelled: "cancelled",
    TimedOut: "timedOut",
    Rejected: "rejected",
  }[value];
  if (!TERMINAL_REFRESH_STATES.has(mapped)) {
    throw controllerError(
      "RBX_HOST_PROTOCOL_ERROR",
      `${label} is not a supported refresh outcome.`,
    );
  }
  return mapped;
}

export class ControlControllerError extends Error {
  constructor(code, message, { retryable = false, cause } = {}) {
    super(message, { cause });
    this.name = "ControlControllerError";
    this.code = code;
    this.retryable = retryable;
  }
}

function controllerError(code, message, options) {
  return new ControlControllerError(code, message, options);
}

function isProtocolBoundaryFailure(error) {
  return (
    error?.code === "RBX_HOST_PROTOCOL_ERROR" || error?.code === "RBX_HOST_PROTOCOL_INCOMPATIBLE"
  );
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requiredObject(value, keys, label) {
  if (!isObject(value) || keys.some((key) => !Object.hasOwn(value, key))) {
    throw controllerError("RBX_HOST_PROTOCOL_ERROR", `${label} is outside Host Protocol v1.`);
  }
  return value;
}

function exactRawObject(value, keys, label) {
  const object = requiredObject(value, keys, label);
  if (Object.keys(object).length !== keys.length) {
    throw controllerError("RBX_HOST_PROTOCOL_ERROR", `${label} contains unexpected fields.`);
  }
  return object;
}

function rawToken(value, label) {
  if (typeof value !== "string" || !RAW_TOKEN.test(value)) {
    throw controllerError("RBX_HOST_PROTOCOL_ERROR", `${label} is not a current host token.`);
  }
  return value;
}

function rawText(value, label, maximum, { nullable = false, empty = true } = {}) {
  if (nullable && value === null) return null;
  if (
    typeof value !== "string" ||
    (!empty && value.length === 0) ||
    value.includes("\0") ||
    !hasValidUnicode(value) ||
    Buffer.byteLength(value, "utf8") > maximum
  ) {
    throw controllerError("RBX_HOST_PROTOCOL_ERROR", `${label} is not a bounded host string.`);
  }
  return value;
}

function hasValidUnicode(value) {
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
    return false;
  }
  return true;
}

function rawInteger(value, label, minimum = 0, maximum = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw controllerError("RBX_HOST_PROTOCOL_ERROR", `${label} is not a bounded host integer.`);
  }
  return value;
}

function rawBoolean(value, label) {
  if (typeof value !== "boolean") {
    throw controllerError("RBX_HOST_PROTOCOL_ERROR", `${label} is not boolean.`);
  }
  return value;
}

function rawEnum(value, allowed, label) {
  if (!allowed.has(value)) {
    throw controllerError("RBX_HOST_PROTOCOL_ERROR", `${label} is not a supported enum value.`);
  }
  return value;
}

function rawArray(value, label, maximum, validator) {
  if (!Array.isArray(value) || value.length > maximum) {
    throw controllerError("RBX_HOST_PROTOCOL_ERROR", `${label} is not a bounded host array.`);
  }
  return value.map((item, index) => validator(item, `${label}[${index}]`));
}

function validateObservation(value, label) {
  const observation = requiredObject(
    value,
    ["availability", "evidence", "checkedAtMs", "reasonCategory", "reason"],
    label,
  );
  const availability = rawEnum(observation.availability, AVAILABILITY, `${label}.availability`);
  const reasonCategory = rawText(observation.reasonCategory, `${label}.reasonCategory`, 64, {
    nullable: true,
  });
  const reason = rawText(observation.reason, `${label}.reason`, 512, { nullable: true });
  if (
    (availability === "degraded" || availability === "unavailable") &&
    (reasonCategory === null || !REASON_CATEGORY.test(reasonCategory) || reason === null)
  ) {
    throw controllerError(
      "RBX_HOST_PROTOCOL_ERROR",
      `${label} lacks a stable failure category and explanation.`,
    );
  }
  if (reasonCategory !== null && !REASON_CATEGORY.test(reasonCategory)) {
    throw controllerError(
      "RBX_HOST_PROTOCOL_ERROR",
      `${label}.reasonCategory is not a stable bounded category.`,
    );
  }
  return {
    availability,
    evidence: rawEnum(observation.evidence, EVIDENCE, `${label}.evidence`),
    checkedAtMs: rawInteger(observation.checkedAtMs, `${label}.checkedAtMs`),
    reasonCategory,
    reason,
  };
}

function validateProject(value, label = "project") {
  const project = requiredObject(
    value,
    [
      "token",
      "displayName",
      "projectType",
      "configurationPresent",
      "sourceTreeAvailable",
      "fingerprintState",
      "buildArtifactAvailable",
      "validationState",
      "developmentOnly",
    ],
    label,
  );
  const observation = validateObservation(project, label);
  const fingerprintState = rawText(project.fingerprintState, `${label}.fingerprintState`, 16);
  if (!new Set(["match", "mismatch", "missing", "unknown"]).has(fingerprintState)) {
    throw controllerError("RBX_HOST_PROTOCOL_ERROR", `${label}.fingerprintState is unsupported.`);
  }
  const validationState = rawText(project.validationState, `${label}.validationState`, 16);
  if (!new Set(["validated", "stale", "unavailable", "unknown"]).has(validationState)) {
    throw controllerError("RBX_HOST_PROTOCOL_ERROR", `${label}.validationState is unsupported.`);
  }
  if (project.projectType !== "rojo") {
    throw controllerError("RBX_HOST_PROTOCOL_ERROR", `${label}.projectType is unsupported.`);
  }
  return {
    ...observation,
    token: rawToken(project.token, `${label}.token`),
    displayName: rawText(project.displayName, `${label}.displayName`, 128, { empty: false }),
    projectType: project.projectType,
    configurationPresent: rawBoolean(project.configurationPresent, `${label}.configurationPresent`),
    sourceTreeAvailable: rawBoolean(project.sourceTreeAvailable, `${label}.sourceTreeAvailable`),
    fingerprintState,
    buildArtifactAvailable: rawBoolean(
      project.buildArtifactAvailable,
      `${label}.buildArtifactAvailable`,
    ),
    validationState,
    developmentOnly: rawBoolean(project.developmentOnly, `${label}.developmentOnly`),
  };
}

function validateToolItem(value, label) {
  const item = requiredObject(
    value,
    ["id", "displayName", "expectedVersion", "observedVersion", "hashState", "signatureState"],
    label,
  );
  const observation = validateObservation(item, label);
  return {
    ...observation,
    id: rawText(item.id, `${label}.id`, 16, { empty: false }),
    displayName: rawText(item.displayName, `${label}.displayName`, 64),
    expectedVersion: rawText(item.expectedVersion, `${label}.expectedVersion`, 32),
    observedVersion: rawText(item.observedVersion, `${label}.observedVersion`, 512, {
      nullable: true,
    }),
    hashState: rawText(item.hashState, `${label}.hashState`, 16),
    signatureState: rawText(item.signatureState, `${label}.signatureState`, 16),
  };
}

function validateStudioSession(value, label) {
  const studio = requiredObject(
    value,
    [
      "token",
      "version",
      "signatureState",
      "ownership",
      "mode",
      "placeDisplayName",
      "projectMatch",
      "controlEligible",
    ],
    label,
  );
  const observation = validateObservation(studio, label);
  return {
    ...observation,
    token: rawToken(studio.token, `${label}.token`),
    version: rawText(studio.version, `${label}.version`, 64, { nullable: true }),
    signatureState: rawText(studio.signatureState, `${label}.signatureState`, 16),
    ownership: rawEnum(studio.ownership, OWNERSHIP, `${label}.ownership`),
    mode: rawEnum(studio.mode, new Set(["edit", "play", "unknown"]), `${label}.mode`),
    placeDisplayName: rawText(studio.placeDisplayName, `${label}.placeDisplayName`, 128, {
      nullable: true,
    }),
    projectMatch: rawEnum(
      studio.projectMatch,
      new Set(["match", "mismatch", "unknown"]),
      `${label}.projectMatch`,
    ),
    controlEligible: rawBoolean(studio.controlEligible, `${label}.controlEligible`),
  };
}

function validateHostHealth(value, label) {
  const host = requiredObject(
    value,
    [
      "status",
      "protocolVersion",
      "protocolFingerprint",
      "buildVersion",
      "uptimeMs",
      "lastSuccessfulRefreshAtMs",
      "lastFailureCategory",
      "refreshActive",
      "shutdownPending",
    ],
    label,
  );
  return {
    ...validateObservation(host, label),
    status: rawEnum(
      host.status,
      new Set(["ready", "degraded", "shutting_down"]),
      `${label}.status`,
    ),
    protocolVersion: rawText(host.protocolVersion, `${label}.protocolVersion`, 16),
    protocolFingerprint: rawText(host.protocolFingerprint, `${label}.protocolFingerprint`, 64),
    buildVersion: rawText(host.buildVersion, `${label}.buildVersion`, 64),
    uptimeMs: rawInteger(host.uptimeMs, `${label}.uptimeMs`, 0, 86_400_000),
    lastSuccessfulRefreshAtMs:
      host.lastSuccessfulRefreshAtMs === null
        ? null
        : rawInteger(host.lastSuccessfulRefreshAtMs, `${label}.lastSuccessfulRefreshAtMs`),
    lastFailureCategory: rawText(host.lastFailureCategory, `${label}.lastFailureCategory`, 64, {
      nullable: true,
    }),
    refreshActive: rawBoolean(host.refreshActive, `${label}.refreshActive`),
    shutdownPending: rawBoolean(host.shutdownPending, `${label}.shutdownPending`),
  };
}

function validateHostSnapshot(value) {
  const snapshot = requiredObject(
    value,
    [
      "snapshotToken",
      "overall",
      "host",
      "projects",
      "selectedProject",
      "toolchain",
      "studio",
      "rojo",
      "studioMcp",
      "warnings",
      "activity",
      "activeRefresh",
      "lastRefresh",
      "timestamps",
      "providerTimedOut",
    ],
    "host snapshot",
  );
  rawToken(snapshot.snapshotToken, "host snapshot.snapshotToken");
  rawEnum(snapshot.overall, AVAILABILITY, "host snapshot.overall");

  const validatedHost = validateHostHealth(snapshot.host, "host snapshot.host");

  const projects = rawArray(snapshot.projects, "host snapshot.projects", 8, validateProject);
  const selectedProject =
    snapshot.selectedProject === null
      ? null
      : validateProject(snapshot.selectedProject, "host snapshot.selectedProject");
  if (
    selectedProject !== null &&
    !projects.some((project) => project.token === selectedProject.token)
  ) {
    throw controllerError(
      "RBX_HOST_PROTOCOL_ERROR",
      "The selected host project is not in the current project registry.",
    );
  }

  const toolchain = requiredObject(snapshot.toolchain, ["items"], "host snapshot.toolchain");
  const validatedToolchain = {
    ...validateObservation(toolchain, "host snapshot.toolchain"),
    items: rawArray(toolchain.items, "host snapshot.toolchain.items", 16, validateToolItem),
  };

  const studio = requiredObject(snapshot.studio, ["sessions", "selected"], "host snapshot.studio");
  const sessions = rawArray(
    studio.sessions,
    "host snapshot.studio.sessions",
    16,
    validateStudioSession,
  );
  const selectedStudio =
    studio.selected === null
      ? null
      : validateStudioSession(studio.selected, "host snapshot.studio.selected");
  if (selectedStudio !== null && !sessions.some((item) => item.token === selectedStudio.token)) {
    throw controllerError(
      "RBX_HOST_PROTOCOL_ERROR",
      "The selected Studio session is not in the current Studio list.",
    );
  }
  const validatedStudio = {
    ...validateObservation(studio, "host snapshot.studio"),
    sessions,
    selected: selectedStudio,
  };

  const rojo = requiredObject(
    snapshot.rojo,
    [
      "expectedVersion",
      "observedVersion",
      "processPresent",
      "projectMatch",
      "listenerState",
      "pluginConnection",
      "endpointClass",
    ],
    "host snapshot.rojo",
  );
  const validatedRojo = {
    ...validateObservation(rojo, "host snapshot.rojo"),
    expectedVersion: rawText(rojo.expectedVersion, "host snapshot.rojo.expectedVersion", 64),
    observedVersion: rawText(rojo.observedVersion, "host snapshot.rojo.observedVersion", 64, {
      nullable: true,
    }),
    processPresent: rawBoolean(rojo.processPresent, "host snapshot.rojo.processPresent"),
    projectMatch: rawEnum(
      rojo.projectMatch,
      new Set(["match", "mismatch", "unknown"]),
      "host snapshot.rojo.projectMatch",
    ),
    listenerState: rawEnum(
      rojo.listenerState,
      new Set(["loopback", "not_listening", "unknown"]),
      "host snapshot.rojo.listenerState",
    ),
    pluginConnection: rawEnum(
      rojo.pluginConnection,
      new Set(["connected", "disconnected", "unknown"]),
      "host snapshot.rojo.pluginConnection",
    ),
    endpointClass: rawText(rojo.endpointClass, "host snapshot.rojo.endpointClass", 32),
  };

  const studioMcp = requiredObject(
    snapshot.studioMcp,
    [
      "executableVerification",
      "processPresent",
      "clientConnected",
      "selectedStudioMatch",
      "toolInventoryCount",
      "readOnlyProbeAvailability",
      "lastProbe",
    ],
    "host snapshot.studioMcp",
  );
  const validatedStudioMcp = {
    ...validateObservation(studioMcp, "host snapshot.studioMcp"),
    executableVerification: rawText(
      studioMcp.executableVerification,
      "host snapshot.studioMcp.executableVerification",
      16,
    ),
    processPresent: rawBoolean(studioMcp.processPresent, "host snapshot.studioMcp.processPresent"),
    clientConnected: rawEnum(
      studioMcp.clientConnected,
      new Set(["yes", "no", "unknown"]),
      "host snapshot.studioMcp.clientConnected",
    ),
    selectedStudioMatch: rawEnum(
      studioMcp.selectedStudioMatch,
      new Set(["match", "mismatch", "unknown"]),
      "host snapshot.studioMcp.selectedStudioMatch",
    ),
    toolInventoryCount:
      studioMcp.toolInventoryCount === null
        ? null
        : rawInteger(
            studioMcp.toolInventoryCount,
            "host snapshot.studioMcp.toolInventoryCount",
            0,
            128,
          ),
    readOnlyProbeAvailability: rawEnum(
      studioMcp.readOnlyProbeAvailability,
      new Set(["available", "unavailable", "unknown"]),
      "host snapshot.studioMcp.readOnlyProbeAvailability",
    ),
    lastProbe: rawEnum(
      studioMcp.lastProbe,
      new Set(["succeeded", "failed", "not_run", "unknown"]),
      "host snapshot.studioMcp.lastProbe",
    ),
  };

  const warnings = rawArray(snapshot.warnings, "host snapshot.warnings", 32, (value, label) => {
    const warning = requiredObject(value, ["code", "message", "evidence"], label);
    return {
      code: rawText(warning.code, `${label}.code`, 64, { empty: false }),
      message: rawText(warning.message, `${label}.message`, 512),
      evidence: rawEnum(warning.evidence, EVIDENCE, `${label}.evidence`),
    };
  });
  const activity = requiredObject(
    snapshot.activity,
    ["retainedCount", "capacity", "lastEventAtMs"],
    "host snapshot.activity",
  );
  const validatedActivity = {
    retainedCount: rawInteger(
      activity.retainedCount,
      "host snapshot.activity.retainedCount",
      0,
      200,
    ),
    capacity: rawInteger(activity.capacity, "host snapshot.activity.capacity", 200, 200),
    lastEventAtMs:
      activity.lastEventAtMs === null
        ? null
        : rawInteger(activity.lastEventAtMs, "host snapshot.activity.lastEventAtMs"),
  };
  let activeRefresh = null;
  if (snapshot.activeRefresh !== null) {
    const refresh = requiredObject(
      snapshot.activeRefresh,
      ["operationToken", "state", "startedAtMs", "deadlineAtMs"],
      "host snapshot.activeRefresh",
    );
    activeRefresh = {
      operationToken: rawToken(
        refresh.operationToken,
        "host snapshot.activeRefresh.operationToken",
      ),
      state: mapHostActiveRefreshState(refresh.state, "host snapshot.activeRefresh.state"),
      startedAtMs: rawInteger(refresh.startedAtMs, "host snapshot.activeRefresh.startedAtMs"),
      deadlineAtMs: rawInteger(refresh.deadlineAtMs, "host snapshot.activeRefresh.deadlineAtMs"),
    };
  }
  let lastRefresh = null;
  if (snapshot.lastRefresh !== null) {
    const refresh = requiredObject(
      snapshot.lastRefresh,
      ["operationToken", "state", "outcome", "startedAtMs", "deadlineAtMs", "completedAtMs"],
      "host snapshot.lastRefresh",
    );
    if (refresh.state !== "Completed") {
      throw controllerError(
        "RBX_HOST_PROTOCOL_ERROR",
        "host snapshot.lastRefresh.state is invalid.",
      );
    }
    lastRefresh = {
      operationToken: rawToken(refresh.operationToken, "host snapshot.lastRefresh.operationToken"),
      state: mapHostRefreshOutcome(refresh.outcome, "host snapshot.lastRefresh.outcome"),
      startedAtMs: rawInteger(refresh.startedAtMs, "host snapshot.lastRefresh.startedAtMs"),
      deadlineAtMs: rawInteger(refresh.deadlineAtMs, "host snapshot.lastRefresh.deadlineAtMs"),
      completedAtMs: rawInteger(refresh.completedAtMs, "host snapshot.lastRefresh.completedAtMs"),
    };
  }
  const timestamps = requiredObject(
    snapshot.timestamps,
    ["capturedAtMs", "dataAgeMs"],
    "host snapshot.timestamps",
  );

  return {
    snapshotToken: snapshot.snapshotToken,
    overall: snapshot.overall,
    host: validatedHost,
    projects,
    selectedProject,
    toolchain: validatedToolchain,
    studio: validatedStudio,
    rojo: validatedRojo,
    studioMcp: validatedStudioMcp,
    warnings,
    activity: validatedActivity,
    activeRefresh,
    lastRefresh,
    timestamps: {
      capturedAtMs: rawInteger(timestamps.capturedAtMs, "host snapshot.timestamps.capturedAtMs"),
      dataAgeMs: rawInteger(
        timestamps.dataAgeMs,
        "host snapshot.timestamps.dataAgeMs",
        0,
        86_400_000,
      ),
    },
    providerTimedOut: rawBoolean(snapshot.providerTimedOut, "host snapshot.providerTimedOut"),
  };
}

function validateActivityEvent(value, label) {
  const event = requiredObject(
    value,
    ["token", "timestampMs", "category", "severity", "message", "projectToken", "studioToken"],
    label,
  );
  return {
    token: rawToken(event.token, `${label}.token`),
    timestampMs: rawInteger(event.timestampMs, `${label}.timestampMs`),
    category: rawEnum(event.category, ACTIVITY_CATEGORIES, `${label}.category`),
    severity: rawEnum(event.severity, SEVERITIES, `${label}.severity`),
    message: rawText(event.message, `${label}.message`, 512, { empty: false }),
    projectToken:
      event.projectToken === null ? null : rawToken(event.projectToken, `${label}.projectToken`),
    studioToken:
      event.studioToken === null ? null : rawToken(event.studioToken, `${label}.studioToken`),
  };
}

function validateActivityList(value, requestedOffset) {
  const result = requiredObject(
    value,
    ["events", "offset", "limit", "total", "nextOffset"],
    "activity/list result",
  );
  const offset = rawInteger(result.offset, "activity/list result.offset", 0, 200);
  if (offset !== requestedOffset) {
    throw controllerError("RBX_HOST_PROTOCOL_ERROR", "activity/list returned a different offset.");
  }
  rawInteger(result.limit, "activity/list result.limit", 1, 50);
  const total = rawInteger(result.total, "activity/list result.total", 0, 200);
  const items = rawArray(result.events, "activity/list result.events", 50, validateActivityEvent);
  const nextOffset =
    result.nextOffset === null
      ? null
      : rawInteger(result.nextOffset, "activity/list result.nextOffset", 0, total);
  return {
    items,
    nextOffset,
    truncated: nextOffset !== null,
  };
}

function validateContextClassification(value, label) {
  const classification = exactRawObject(value, ["topLevelClass", "questionType", "scope"], label);
  return {
    topLevelClass: rawEnum(
      classification.topLevelClass,
      CONTEXT_TOP_LEVEL_CLASSES,
      `${label}.topLevelClass`,
    ),
    questionType: rawEnum(
      classification.questionType,
      CONTEXT_QUESTION_TYPES,
      `${label}.questionType`,
    ),
    scope: rawEnum(classification.scope, CONTEXT_SCOPES, `${label}.scope`),
  };
}

function rawContextId(value, label) {
  const id = rawText(value, label, 128, { empty: false });
  if (!CONTEXT_SAFE_ID.test(id) || OPAQUE_CONTEXT_TOKEN.test(id) || OPAQUE_UUID.test(id)) {
    throw controllerError("RBX_HOST_PROTOCOL_ERROR", `${label} is not a safe context ID.`);
  }
  return id;
}

function rawContextUnknownCode(value, label) {
  const code = rawText(value, label, 128, { empty: false });
  if (!CONTEXT_UNKNOWN_CODE.test(code) || OPAQUE_CONTEXT_TOKEN.test(code)) {
    throw controllerError("RBX_HOST_PROTOCOL_ERROR", `${label} is not a context unknown code.`);
  }
  return code;
}

function validateContextRoute(value, label) {
  const route = exactRawObject(value, ["id", "title", "required", "reason"], label);
  return {
    id: rawContextId(route.id, `${label}.id`),
    title: rawText(route.title, `${label}.title`, 256, { empty: false }),
    required: rawBoolean(route.required, `${label}.required`),
    reason: rawText(route.reason, `${label}.reason`, 512, { empty: false }),
  };
}

function validateContextEntity(value, label) {
  const entity = exactRawObject(
    value,
    ["token", "id", "entityType", "displayName", "status", "reason"],
    label,
  );
  if (entity.status !== "confirmed") {
    throw controllerError("RBX_HOST_PROTOCOL_ERROR", `${label}.status is unsupported.`);
  }
  return {
    token: rawToken(entity.token, `${label}.token`),
    id: rawContextId(entity.id, `${label}.id`),
    entityType: rawText(entity.entityType, `${label}.entityType`, 64, { empty: false }),
    displayName: rawText(entity.displayName, `${label}.displayName`, 256, { empty: false }),
    status: "confirmed",
    reason: rawText(entity.reason, `${label}.reason`, 512, { empty: false }),
  };
}

function validateContextDocument(value, label) {
  const document = exactRawObject(value, ["token", "id", "title", "required", "reason"], label);
  return {
    token: rawToken(document.token, `${label}.token`),
    id: rawContextId(document.id, `${label}.id`),
    title: rawText(document.title, `${label}.title`, 256, { empty: false }),
    required: rawBoolean(document.required, `${label}.required`),
    reason: rawText(document.reason, `${label}.reason`, 512, { empty: false }),
  };
}

function validateContextSection(value, label) {
  const section = exactRawObject(
    value,
    ["documentToken", "documentId", "sectionId", "heading", "reason"],
    label,
  );
  return {
    documentToken: rawToken(section.documentToken, `${label}.documentToken`),
    documentId: rawContextId(section.documentId, `${label}.documentId`),
    sectionId: rawContextId(section.sectionId, `${label}.sectionId`),
    heading: rawText(section.heading, `${label}.heading`, 256, { empty: false }),
    reason: rawText(section.reason, `${label}.reason`, 512, { empty: false }),
  };
}

function validateContextSearch(value, label) {
  const search = exactRawObject(value, ["query", "reason"], label);
  return {
    query: rawText(search.query, `${label}.query`, 512, { empty: false }),
    reason: rawText(search.reason, `${label}.reason`, 512, { empty: false }),
  };
}

function validateContextOfficialSource(value, label) {
  const source = exactRawObject(value, ["id", "title", "verificationState", "reason"], label);
  return {
    id: rawContextId(source.id, `${label}.id`),
    title: rawText(source.title, `${label}.title`, 256, { empty: false }),
    verificationState: rawEnum(
      source.verificationState,
      CONTEXT_VERIFICATION_STATES,
      `${label}.verificationState`,
    ),
    reason: rawText(source.reason, `${label}.reason`, 512, { empty: false }),
  };
}

function validateContextConflict(value, label) {
  const conflict = exactRawObject(
    value,
    ["id", "claim", "confidence", "blockingImpact", "nextVerificationAction"],
    label,
  );
  return {
    id: rawContextId(conflict.id, `${label}.id`),
    claim: rawText(conflict.claim, `${label}.claim`, 512, { empty: false }),
    confidence: rawEnum(conflict.confidence, CONTEXT_CONFIDENCE, `${label}.confidence`),
    blockingImpact: rawEnum(
      conflict.blockingImpact,
      CONTEXT_BLOCKING_IMPACT,
      `${label}.blockingImpact`,
    ),
    nextVerificationAction: rawText(
      conflict.nextVerificationAction,
      `${label}.nextVerificationAction`,
      512,
      { empty: false },
    ),
  };
}

function validateContextUnknown(value, label) {
  const unknown = exactRawObject(value, ["code", "message", "nextVerificationAction"], label);
  return {
    code: rawContextUnknownCode(unknown.code, `${label}.code`),
    message: rawText(unknown.message, `${label}.message`, 512, { empty: false }),
    nextVerificationAction: rawText(
      unknown.nextVerificationAction,
      `${label}.nextVerificationAction`,
      512,
      { empty: false },
    ),
  };
}

function validateHostContextPlan(value, expectedProjectToken, expectedQuestion) {
  const plan = exactRawObject(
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
    "context/resolve result",
  );
  const projectToken = rawToken(plan.projectToken, "context/resolve result.projectToken");
  const question = rawText(plan.question, "context/resolve result.question", 1_024, {
    empty: false,
  });
  if (projectToken !== expectedProjectToken || question !== expectedQuestion) {
    throw controllerError(
      "RBX_HOST_PROTOCOL_ERROR",
      "context/resolve returned a different project or question identity.",
    );
  }
  const documents = rawArray(
    plan.documents,
    "context/resolve result.documents",
    8,
    validateContextDocument,
  );
  const documentByToken = new Map(documents.map((document) => [document.token, document]));
  if (documentByToken.size !== documents.length) {
    throw controllerError(
      "RBX_HOST_PROTOCOL_ERROR",
      "context/resolve duplicated a document token.",
    );
  }
  const sections = rawArray(
    plan.sections,
    "context/resolve result.sections",
    12,
    validateContextSection,
  );
  if (
    sections.some(
      (section) => documentByToken.get(section.documentToken)?.id !== section.documentId,
    )
  ) {
    throw controllerError(
      "RBX_HOST_PROTOCOL_ERROR",
      "context/resolve selected a section outside its document result.",
    );
  }
  const entities = rawArray(
    plan.entities,
    "context/resolve result.entities",
    4,
    validateContextEntity,
  );
  if (new Set(entities.map((entity) => entity.token)).size !== entities.length) {
    throw controllerError("RBX_HOST_PROTOCOL_ERROR", "context/resolve duplicated an entity token.");
  }
  return {
    projectToken,
    question,
    classification: validateContextClassification(
      plan.classification,
      "context/resolve result.classification",
    ),
    routes: rawArray(plan.routes, "context/resolve result.routes", 8, validateContextRoute),
    entities,
    documents,
    sections,
    codeSearches: rawArray(
      plan.codeSearches,
      "context/resolve result.codeSearches",
      12,
      validateContextSearch,
    ),
    tests: rawArray(plan.tests, "context/resolve result.tests", 12, validateContextSearch),
    officialSources: rawArray(
      plan.officialSources,
      "context/resolve result.officialSources",
      5,
      validateContextOfficialSource,
    ),
    conflicts: rawArray(
      plan.conflicts,
      "context/resolve result.conflicts",
      8,
      validateContextConflict,
    ),
    unknowns: rawArray(plan.unknowns, "context/resolve result.unknowns", 8, validateContextUnknown),
    verificationState: rawEnum(
      plan.verificationState,
      CONTEXT_VERIFICATION_STATES,
      "context/resolve result.verificationState",
    ),
    estimatedContextBytes: rawInteger(
      plan.estimatedContextBytes,
      "context/resolve result.estimatedContextBytes",
      0,
      65_536,
    ),
    currentCapabilities: rawArray(
      plan.currentCapabilities,
      "context/resolve result.currentCapabilities",
      16,
      (item, label) => rawText(item, label, 256, { empty: false }),
    ),
    currentLimitations: rawArray(
      plan.currentLimitations,
      "context/resolve result.currentLimitations",
      16,
      (item, label) => rawText(item, label, 256, { empty: false }),
    ),
  };
}

export function sanitizeControlText(value, fallback, maximum) {
  const source = typeof value === "string" ? value : fallback;
  let text = source
    .replaceAll("\0", "")
    .replace(/\b[a-z]+_[a-f0-9]{16}\b/giu, "[opaque token]")
    .replace(
      /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu,
      "[opaque token]",
    )
    .replace(/\bfile:\/\/\/[^\r\n"]+/giu, "[local path]")
    .replace(/\\\\[^\s\\/]+[\\/][^\r\n"]+/gu, "[local path]")
    .replace(/\b[A-Za-z]:[\\/][^\r\n"]+/gu, "[local path]")
    .replace(/(^|[^A-Za-z0-9._~-])\/[^\r\n]+/gu, "$1[local path]")
    .replace(/\b(?:pid|process\s+id)\s*[:=#]?\s*\d+\b/giu, "process identifier [redacted]")
    .replace(/\s+/gu, " ")
    .trim();
  if (text.length === 0) text = fallback;
  if (text.length > maximum) text = `${text.slice(0, Math.max(0, maximum - 3))}...`;
  return text;
}

function nextActionFor(availability) {
  if (availability === "ready") return null;
  if (availability === "degraded") return "Review the evidence, then retry the observation.";
  if (availability === "unavailable") return "Restore the local dependency, then refresh.";
  return "Refresh the observation to gather current evidence.";
}

function publicStatus(observation, fallback) {
  const availability = AVAILABILITY.has(observation?.availability)
    ? observation.availability
    : "unknown";
  return {
    availability,
    evidence: EVIDENCE.has(observation?.evidence) ? observation.evidence : "unknown",
    checkedAt: Number.isSafeInteger(observation?.checkedAtMs) ? observation.checkedAtMs : null,
    reasonCategory:
      typeof observation?.reasonCategory === "string" &&
      REASON_CATEGORY.test(observation.reasonCategory)
        ? observation.reasonCategory
        : availability === "ready"
          ? null
          : "observation_incomplete",
    reason: sanitizeControlText(observation?.reason, fallback, 256),
    nextAction: nextActionFor(availability),
  };
}

function unavailableStatus(reason) {
  return {
    availability: "unavailable",
    evidence: "unknown",
    checkedAt: null,
    reasonCategory: "resource_unavailable",
    reason,
    nextAction: "Restart RBX Control after the local control service is available.",
  };
}

function unknownStatus(reason) {
  return {
    availability: "unknown",
    evidence: "unknown",
    checkedAt: null,
    reasonCategory: "observation_incomplete",
    reason,
    nextAction: "Refresh the observation to gather current evidence.",
  };
}

function tokenFor(session, kind, rawIdentity, maximum = 32) {
  const forward = session.tokens[kind];
  const existing = forward.get(rawIdentity);
  if (existing !== undefined) return existing;
  while (forward.size >= maximum) forward.delete(forward.keys().next().value);
  const token = session.randomUuid();
  forward.set(rawIdentity, token);
  session.reverseTokens[kind].set(token, rawIdentity);
  while (session.reverseTokens[kind].size > maximum) {
    session.reverseTokens[kind].delete(session.reverseTokens[kind].keys().next().value);
  }
  return token;
}

function publicProject(session, project) {
  const projectType =
    project.developmentOnly && /smoke/iu.test(project.displayName) ? "smoke" : "development";
  const validation = {
    validated: "valid",
    stale: "invalid",
    unavailable: "unavailable",
    unknown: "unknown",
  }[project.validationState];
  return {
    projectToken: tokenFor(session, "project", project.token, 8),
    displayName: sanitizeControlText(project.displayName, "Registered Roblox project", 128),
    projectType,
    validation,
    fingerprintState: project.fingerprintState,
    ...publicStatus(project, "The registered project has no current observation."),
  };
}

function publicActivity(session, event) {
  return {
    eventToken: tokenFor(session, "activity", event.token, MAX_ACTIVITY_TOKENS),
    timestamp: event.timestampMs,
    category: event.category === "studio_mcp" ? "studioMcp" : event.category,
    severity: event.severity,
    message: sanitizeControlText(event.message, "A local observation event occurred.", 256),
    details: [],
  };
}

function publicContextPlan(session, plan) {
  const documents = plan.documents.map((document) => ({
    token: tokenFor(session, "document", document.token, 32),
    id: sanitizeControlText(document.id, "context-document", 128),
    title: sanitizeControlText(document.title, "Context document", 256),
    required: document.required,
    reason: sanitizeControlText(document.reason, "Selected by the context router.", 512),
  }));
  const publicDocumentToken = new Map(
    plan.documents.map((document, index) => [document.token, documents[index].token]),
  );
  const result = {
    projectToken: tokenFor(session, "project", plan.projectToken, 8),
    question: plan.question,
    classification: plan.classification,
    routes: plan.routes.map((route) => ({
      id: sanitizeControlText(route.id, "context-route", 128),
      title: sanitizeControlText(route.title, "Context route", 256),
      required: route.required,
      reason: sanitizeControlText(route.reason, "Selected by the context router.", 512),
    })),
    entities: plan.entities.map((entity) => ({
      token: tokenFor(session, "entity", entity.token, 16),
      id: sanitizeControlText(entity.id, "context-entity", 128),
      entityType: sanitizeControlText(entity.entityType, "entity", 64),
      displayName: sanitizeControlText(entity.displayName, "Confirmed project entity", 256),
      status: "confirmed",
      reason: sanitizeControlText(entity.reason, "Matched confirmed project evidence.", 512),
    })),
    documents,
    sections: plan.sections.map((section) => ({
      documentToken: publicDocumentToken.get(section.documentToken),
      documentId: sanitizeControlText(section.documentId, "context-document", 128),
      sectionId: sanitizeControlText(section.sectionId, "context-section", 128),
      heading: sanitizeControlText(section.heading, "Context section", 256),
      reason: sanitizeControlText(section.reason, "Selected by the context router.", 512),
    })),
    codeSearches: plan.codeSearches.map((search) => ({
      query: sanitizeControlText(search.query, "Bounded source search", 512),
      reason: sanitizeControlText(search.reason, "Selected by the context router.", 512),
    })),
    tests: plan.tests.map((search) => ({
      query: sanitizeControlText(search.query, "Bounded test search", 512),
      reason: sanitizeControlText(search.reason, "Selected by the context router.", 512),
    })),
    officialSources: plan.officialSources.map((source) => ({
      id: sanitizeControlText(source.id, "official-source", 128),
      title: sanitizeControlText(source.title, "Official source", 256),
      verificationState: source.verificationState,
      reason: sanitizeControlText(source.reason, "Official verification is required.", 512),
    })),
    conflicts: plan.conflicts.map((conflict) => ({
      id: sanitizeControlText(conflict.id, "context-conflict", 128),
      claim: sanitizeControlText(conflict.claim, "A context conflict was recorded.", 512),
      confidence: conflict.confidence,
      blockingImpact: conflict.blockingImpact,
      nextVerificationAction: sanitizeControlText(
        conflict.nextVerificationAction,
        "Review the conflicting evidence.",
        512,
      ),
    })),
    unknowns: plan.unknowns.map((unknown) => ({
      code: sanitizeControlText(unknown.code, "context-unknown", 128),
      message: sanitizeControlText(unknown.message, "A project fact remains unknown.", 512),
      nextVerificationAction: sanitizeControlText(
        unknown.nextVerificationAction,
        "Gather project evidence before implementation.",
        512,
      ),
    })),
    verificationState: plan.verificationState,
    estimatedContextBytes: plan.estimatedContextBytes,
    currentCapabilities: plan.currentCapabilities.map((item) =>
      sanitizeControlText(item, "Current capability", 256),
    ),
    currentLimitations: plan.currentLimitations.map((item) =>
      sanitizeControlText(item, "Current limitation", 256),
    ),
  };
  if (Buffer.byteLength(JSON.stringify(result), "utf8") > MAX_CONTEXT_PLAN_BYTES) {
    throw controllerError(
      "RBX_CONTEXT_RESULT_TOO_LARGE",
      "The renderer-scoped context plan exceeds the reviewed bridge byte limit.",
    );
  }
  return validateContextPlan(result);
}

function createSession(randomUuid) {
  const tokens = {
    project: new Map(),
    warning: new Map(),
    activity: new Map(),
    refresh: new Map(),
    cursor: new Map(),
    document: new Map(),
    entity: new Map(),
  };
  return {
    randomUuid,
    sessionToken: randomUuid(),
    tokens,
    reverseTokens: Object.fromEntries(Object.keys(tokens).map((key) => [key, new Map()])),
    subscribers: new Set(),
    selectedRawProjectToken: null,
    selectedProjectOverride: null,
    activityPageOverride: null,
    ownedRefreshTokens: new Set(),
    acquiringRefresh: false,
    closed: false,
  };
}

function resetSession(session) {
  session.sessionToken = session.randomUuid();
  for (const map of Object.values(session.tokens)) map.clear();
  for (const map of Object.values(session.reverseTokens)) map.clear();
  session.selectedRawProjectToken = null;
  session.selectedProjectOverride = null;
  session.activityPageOverride = null;
  session.ownedRefreshTokens.clear();
  session.acquiringRefresh = false;
}

export class ControlUiController {
  constructor({
    supervisor,
    now = () => Date.now(),
    randomUuid: createUuid = randomUUID,
    refreshCooldownMs = DEFAULT_REFRESH_COOLDOWN_MS,
    notificationCoalesceMs = DEFAULT_NOTIFICATION_COALESCE_MS,
    maximumStartAttempts = 2,
  }) {
    if (
      typeof supervisor?.start !== "function" ||
      typeof supervisor?.stop !== "function" ||
      typeof supervisor?.getSnapshot !== "function" ||
      typeof supervisor?.listProjects !== "function" ||
      typeof supervisor?.getProject !== "function" ||
      typeof supervisor?.listActivity !== "function" ||
      typeof supervisor?.startRefresh !== "function" ||
      typeof supervisor?.cancelRefresh !== "function" ||
      typeof supervisor?.resolveContext !== "function" ||
      typeof supervisor?.on !== "function" ||
      typeof supervisor?.removeListener !== "function"
    ) {
      throw new TypeError("ControlUiController requires a compatible host supervisor.");
    }
    for (const [label, value] of Object.entries({
      refreshCooldownMs,
      notificationCoalesceMs,
      maximumStartAttempts,
    })) {
      if (!Number.isSafeInteger(value) || value < 1 || value > 60_000) {
        throw new TypeError(`${label} must be a bounded positive integer.`);
      }
    }
    if (typeof now !== "function" || typeof createUuid !== "function") {
      throw new TypeError("ControlUiController requires clock and token factories.");
    }
    this.supervisor = supervisor;
    this.now = now;
    this.randomUuid = createUuid;
    this.refreshCooldownMs = refreshCooldownMs;
    this.notificationCoalesceMs = notificationCoalesceMs;
    this.maximumStartAttempts = maximumStartAttempts;
    this.sessions = new Set();
    this.rawSnapshot = null;
    this.rawActivity = { items: [], nextOffset: null, truncated: false };
    this.hostInitialization = null;
    this.hostFailure = null;
    this.hostSessionNonce = null;
    this.revision = 0;
    this.globalRefresh = {
      rawToken: null,
      state: "idle",
      progressPercent: null,
      progressMessage: null,
      startedAt: null,
      deadlineAt: null,
    };
    this.lastRefreshStartAt = Number.NEGATIVE_INFINITY;
    this.startAttempts = 0;
    this.startPromise = null;
    this.hostRequestActive = false;
    this.pendingCancellation = null;
    this.hydratePromise = null;
    this.hydrateRequested = false;
    this.broadcastTimer = null;
    this.disposed = false;
    this.listeners = {
      notification: (notification) => this.handleHostNotification(notification),
      notificationGap: () => this.scheduleHydrate(),
      crash: (error) => this.handleHostCrash(error),
    };
    supervisor.on("notification", this.listeners.notification);
    supervisor.on("notificationGap", this.listeners.notificationGap);
    supervisor.on("crash", this.listeners.crash);
  }

  start() {
    if (this.disposed) {
      return Promise.reject(
        controllerError("RBX_CONTROLLER_DISPOSED", "The control service closed."),
      );
    }
    if (this.startPromise !== null) return this.startPromise;
    if (this.startAttempts >= this.maximumStartAttempts) {
      return Promise.reject(
        controllerError(
          "RBX_HOST_RESTART_LIMIT",
          "The bounded host start limit was reached for this app session.",
        ),
      );
    }
    this.startAttempts += 1;
    this.startPromise = (async () => {
      try {
        const initialization = await this.supervisor.start();
        this.acceptHostSession(initialization);
        await this.hydrate();
        return initialization;
      } catch (error) {
        this.setHostFailure(error);
        throw error;
      } finally {
        this.startPromise = null;
      }
    })();
    return this.startPromise;
  }

  async retryStart() {
    if (this.startPromise !== null) return this.startPromise;
    if (!["idle", "stopped"].includes(this.supervisor.diagnostics?.state)) {
      await this.supervisor.stop();
    }
    return this.start();
  }

  acceptHostSession(initialization) {
    const nonce = rawToken(initialization?.sessionNonce, "initialize result.sessionNonce");
    if (this.hostSessionNonce !== nonce) {
      this.hostSessionNonce = nonce;
      for (const session of this.sessions) resetSession(session);
    }
    this.hostInitialization = initialization;
    this.hostFailure = null;
    this.commit();
  }

  createRendererSession() {
    if (this.disposed) {
      throw controllerError("RBX_CONTROLLER_DISPOSED", "The control service closed.");
    }
    if (this.sessions.size >= MAX_RENDERER_SESSIONS) {
      throw controllerError("RBX_RENDERER_LIMIT_REACHED", "Too many renderer sessions are active.");
    }
    const session = createSession(this.randomUuid);
    this.sessions.add(session);
    const requireOpen = () => {
      if (session.closed || this.disposed || !this.sessions.has(session)) {
        throw controllerError(
          "RBX_RENDERER_SESSION_STALE",
          "The renderer session is no longer valid.",
        );
      }
    };
    return Object.freeze({
      getSnapshot: async () => {
        requireOpen();
        return this.snapshotFor(session);
      },
      listProjects: async () => {
        requireOpen();
        await this.listProjectsFor(session);
        return this.snapshotFor(session);
      },
      selectProject: async ({ projectToken }) => {
        requireOpen();
        await this.selectProjectFor(session, projectToken);
        return this.snapshotFor(session);
      },
      refresh: async () => {
        requireOpen();
        await this.startRefreshFor(session);
        return this.snapshotFor(session);
      },
      cancelRefresh: async ({ refreshToken }) => {
        requireOpen();
        await this.cancelRefreshFor(session, refreshToken);
        return this.snapshotFor(session);
      },
      getActivityPage: async ({ cursorToken } = {}) => {
        requireOpen();
        const page = await this.activityPageFor(session, cursorToken);
        this.revision += 1;
        session.activityPageOverride = page;
        try {
          return this.snapshotFor(session);
        } finally {
          session.activityPageOverride = null;
        }
      },
      previewContext: async ({ projectToken, question }) => {
        requireOpen();
        return this.previewContextFor(session, projectToken, question);
      },
      subscribe: (listener) => {
        requireOpen();
        if (typeof listener !== "function") throw new TypeError("A snapshot listener is required.");
        if (session.subscribers.size >= MAX_SESSION_SUBSCRIBERS) {
          throw controllerError(
            "RBX_RENDERER_LISTENER_LIMIT",
            "Too many snapshot listeners exist.",
          );
        }
        session.subscribers.add(listener);
        return () => session.subscribers.delete(listener);
      },
      close: () => this.closeRendererSession(session),
    });
  }

  closeRendererSession(session) {
    if (session.closed) return;
    session.closed = true;
    session.subscribers.clear();
    resetSession(session);
    this.sessions.delete(session);
  }

  async runHostExclusive(task, { cancellation = false } = {}) {
    if (this.disposed)
      throw controllerError("RBX_CONTROLLER_DISPOSED", "The control service closed.");
    if (this.hostRequestActive) {
      if (!cancellation || this.pendingCancellation !== null) {
        throw controllerError("RBX_HOST_BUSY", "The bounded host request lane is busy.", {
          retryable: true,
        });
      }
      return new Promise((resolve, reject) => {
        this.pendingCancellation = { task, resolve, reject };
      });
    }
    this.hostRequestActive = true;
    try {
      return await task();
    } finally {
      this.hostRequestActive = false;
      const cancellationRequest = this.pendingCancellation;
      this.pendingCancellation = null;
      if (cancellationRequest !== null) {
        queueMicrotask(() => {
          void this.runHostExclusive(cancellationRequest.task, { cancellation: true }).then(
            cancellationRequest.resolve,
            cancellationRequest.reject,
          );
        });
      } else if (this.hydrateRequested) {
        this.hydrateRequested = false;
        queueMicrotask(() => void this.hydrate().catch(() => undefined));
      }
    }
  }

  async runValidatedHostExclusive(task, options) {
    try {
      return await this.runHostExclusive(task, options);
    } catch (error) {
      await this.invalidateProtocolBoundary(error);
      throw error;
    }
  }

  clearValidatedObservation() {
    this.rawSnapshot = null;
    this.rawActivity = { items: [], nextOffset: null, truncated: false };
    for (const session of this.sessions) resetSession(session);
  }

  async invalidateProtocolBoundary(error) {
    if (!isProtocolBoundaryFailure(error)) return false;
    this.hostInitialization = null;
    this.hostSessionNonce = null;
    this.clearValidatedObservation();
    this.globalRefresh = {
      rawToken: null,
      state: "failed",
      progressPercent: null,
      progressMessage: "The local control protocol failed validation.",
      startedAt: this.globalRefresh.startedAt,
      deadlineAt: this.globalRefresh.deadlineAt,
    };
    this.setHostFailure(error);
    await this.supervisor.stop().catch(() => undefined);
    return true;
  }

  hydrate() {
    if (this.hydratePromise !== null) return this.hydratePromise;
    if (this.hostRequestActive) {
      this.hydrateRequested = true;
      return Promise.resolve(this.rawSnapshot);
    }
    this.hydratePromise = this.runHostExclusive(async () => {
      const snapshot = validateHostSnapshot(await this.supervisor.getSnapshot());
      if (
        this.hostInitialization !== null &&
        (snapshot.host.protocolVersion !== this.hostInitialization.protocolVersion ||
          snapshot.host.protocolFingerprint !== this.hostInitialization.protocolFingerprint)
      ) {
        throw controllerError(
          "RBX_HOST_PROTOCOL_INCOMPATIBLE",
          "The snapshot identity does not match the initialized host session.",
        );
      }
      const activity = validateActivityList(
        await this.supervisor.listActivity({ offset: 0, limit: 50 }),
        0,
      );
      this.rawSnapshot = snapshot;
      this.rawActivity = activity;
      this.hostFailure = null;
      this.syncRefreshFromSnapshot(snapshot.activeRefresh, snapshot.lastRefresh);
      this.commit();
      return snapshot;
    })
      .catch(async (error) => {
        if (!(await this.invalidateProtocolBoundary(error))) {
          this.clearValidatedObservation();
          this.setHostFailure(error);
        }
        throw error;
      })
      .finally(() => {
        this.hydratePromise = null;
      });
    return this.hydratePromise;
  }

  async listProjectsFor() {
    await this.runValidatedHostExclusive(async () => {
      const result = await this.supervisor.listProjects();
      const list = requiredObject(
        result,
        ["projects", "selectedProjectToken"],
        "projects/list result",
      );
      const projects = rawArray(list.projects, "projects/list result.projects", 8, validateProject);
      if (list.selectedProjectToken !== null) {
        const selectedToken = rawToken(
          list.selectedProjectToken,
          "projects/list result.selectedProjectToken",
        );
        if (!projects.some((project) => project.token === selectedToken)) {
          throw controllerError(
            "RBX_HOST_PROTOCOL_ERROR",
            "projects/list selected a token outside its project list.",
          );
        }
      }
      if (this.rawSnapshot !== null) this.rawSnapshot = { ...this.rawSnapshot, projects };
      this.commit();
    });
  }

  async selectProjectFor(session, publicToken) {
    const rawProjectToken = session.reverseTokens.project.get(publicToken);
    if (rawProjectToken === undefined) {
      throw controllerError(
        "RBX_PROJECT_TOKEN_INVALID",
        "The project token is stale or belongs to another renderer.",
      );
    }
    const project = await this.runValidatedHostExclusive(async () => {
      const result = validateProject(
        await this.supervisor.getProject(rawProjectToken),
        "project/get result",
      );
      if (result.token !== rawProjectToken) {
        throw controllerError(
          "RBX_HOST_PROTOCOL_ERROR",
          "The host returned a different project token.",
        );
      }
      return result;
    });
    session.selectedRawProjectToken = rawProjectToken;
    session.selectedProjectOverride = project;
    this.commit();
  }

  async startRefreshFor(session) {
    const now = this.now();
    if (
      this.globalRefresh.rawToken !== null &&
      ACTIVE_REFRESH_STATES.has(this.globalRefresh.state)
    ) {
      throw controllerError(
        "RBX_REFRESH_ALREADY_ACTIVE",
        "An observation refresh is already active.",
        {
          retryable: true,
        },
      );
    }
    if (now - this.lastRefreshStartAt < this.refreshCooldownMs) {
      throw controllerError(
        "RBX_REFRESH_COOLDOWN",
        "Wait before starting another observation refresh.",
        {
          retryable: true,
        },
      );
    }
    this.lastRefreshStartAt = now;
    session.acquiringRefresh = true;
    this.globalRefresh = {
      rawToken: null,
      state: "acquiring",
      progressPercent: null,
      progressMessage: "Requesting a bounded local observation refresh.",
      startedAt: now,
      deadlineAt: null,
    };
    this.commit();
    try {
      const refresh = await this.runValidatedHostExclusive(async () => {
        const result = requiredObject(
          await this.supervisor.startRefresh(),
          ["operationToken", "state", "startedAtMs", "deadlineAtMs"],
          "refresh/start result",
        );
        return {
          operationToken: rawToken(result.operationToken, "refresh/start result.operationToken"),
          state: mapHostActiveRefreshState(result.state, "refresh/start result.state"),
          startedAtMs: rawInteger(result.startedAtMs, "refresh/start result.startedAtMs"),
          deadlineAtMs: rawInteger(result.deadlineAtMs, "refresh/start result.deadlineAtMs"),
        };
      });
      const operationToken = refresh.operationToken;
      const state = refresh.state;
      session.acquiringRefresh = false;
      // Only the current refresh can be cancelled. Releasing the prior terminal identity keeps
      // renderer ownership state constant-size for a long-lived tray window.
      session.ownedRefreshTokens.clear();
      session.ownedRefreshTokens.add(operationToken);
      tokenFor(session, "refresh", operationToken, 4);
      if (this.globalRefresh.rawToken !== operationToken) {
        this.globalRefresh = {
          rawToken: operationToken,
          state,
          progressPercent: state === "queued" ? 0 : null,
          progressMessage: "The local observation refresh started.",
          startedAt: refresh.startedAtMs,
          deadlineAt: refresh.deadlineAtMs,
        };
      }
      this.commit();
    } catch (error) {
      session.acquiringRefresh = false;
      if (!isProtocolBoundaryFailure(error)) {
        this.globalRefresh = {
          rawToken: null,
          state: "rejected",
          progressPercent: null,
          progressMessage: "The local observation refresh was rejected.",
          startedAt: now,
          deadlineAt: null,
        };
        this.commit();
      }
      throw error;
    }
  }

  async cancelRefreshFor(session, publicToken) {
    const operationToken = session.reverseTokens.refresh.get(publicToken);
    if (operationToken === undefined || !session.ownedRefreshTokens.has(operationToken)) {
      throw controllerError(
        "RBX_REFRESH_TOKEN_INVALID",
        "The refresh token is stale or belongs to another renderer.",
      );
    }
    if (
      this.globalRefresh.rawToken !== operationToken ||
      !ACTIVE_REFRESH_STATES.has(this.globalRefresh.state)
    ) {
      throw controllerError("RBX_REFRESH_TOKEN_INVALID", "The refresh is no longer active.");
    }
    const previousRefresh = this.globalRefresh;
    this.globalRefresh = { ...previousRefresh, state: "cancelling" };
    this.commit();
    try {
      await this.runValidatedHostExclusive(
        async () => {
          const cancellation = requiredObject(
            await this.supervisor.cancelRefresh(operationToken),
            ["operationToken", "state", "cancellationRequested"],
            "refresh/cancel result",
          );
          if (
            rawToken(cancellation.operationToken, "refresh/cancel result.operationToken") !==
              operationToken ||
            mapHostActiveRefreshState(cancellation.state, "refresh/cancel result.state") !==
              "cancelling" ||
            cancellation.cancellationRequested !== true
          ) {
            throw controllerError(
              "RBX_HOST_PROTOCOL_ERROR",
              "refresh/cancel returned an invalid result.",
            );
          }
        },
        { cancellation: true },
      );
    } catch (error) {
      if (
        !isProtocolBoundaryFailure(error) &&
        this.globalRefresh.rawToken === operationToken &&
        this.globalRefresh.state === "cancelling"
      ) {
        this.globalRefresh = previousRefresh;
        this.commit();
      }
      throw error;
    }
  }

  async activityPageFor(session, cursorToken) {
    let offset = 0;
    if (cursorToken !== undefined) {
      const mapped = session.reverseTokens.cursor.get(cursorToken);
      if (!Number.isSafeInteger(mapped)) {
        throw controllerError(
          "RBX_ACTIVITY_CURSOR_INVALID",
          "The activity cursor is stale or belongs to another renderer.",
        );
      }
      offset = mapped;
    }
    const page = await this.runValidatedHostExclusive(async () =>
      validateActivityList(await this.supervisor.listActivity({ offset, limit: 50 }), offset),
    );
    return page;
  }

  async previewContextFor(session, publicProjectToken, question) {
    const rawProjectToken = session.reverseTokens.project.get(publicProjectToken);
    if (rawProjectToken === undefined) {
      throw controllerError(
        "RBX_PROJECT_TOKEN_INVALID",
        "The project token is stale or belongs to another renderer.",
      );
    }
    if (
      this.hostInitialization?.protocolVersion !== "1.1" ||
      !Array.isArray(this.hostInitialization.implementedCapabilities) ||
      !this.hostInitialization.implementedCapabilities.includes("context_read_only")
    ) {
      throw controllerError(
        "RBX_CONTEXT_UNAVAILABLE",
        "The negotiated host session does not provide read-only context planning.",
      );
    }
    const rawPlan = await this.runValidatedHostExclusive(async () =>
      validateHostContextPlan(
        await this.supervisor.resolveContext(rawProjectToken, question),
        rawProjectToken,
        question,
      ),
    );
    return publicContextPlan(session, rawPlan);
  }

  syncRefreshFromSnapshot(activeRefresh, lastRefresh) {
    if (activeRefresh === null) {
      if (ACTIVE_REFRESH_STATES.has(this.globalRefresh.state)) {
        if (lastRefresh === null) {
          this.globalRefresh = {
            rawToken: null,
            state: "idle",
            progressPercent: null,
            progressMessage: null,
            startedAt: null,
            deadlineAt: null,
          };
        } else {
          this.globalRefresh = {
            rawToken: lastRefresh.operationToken,
            state: lastRefresh.state,
            progressPercent:
              lastRefresh.state === "succeeded" ? 100 : this.globalRefresh.progressPercent,
            progressMessage: `The local observation refresh ${lastRefresh.state}.`,
            startedAt: lastRefresh.startedAtMs,
            deadlineAt: lastRefresh.deadlineAtMs,
          };
        }
      } else if (lastRefresh !== null && this.globalRefresh.state === "idle") {
        this.globalRefresh = {
          rawToken: lastRefresh.operationToken,
          state: lastRefresh.state,
          progressPercent: lastRefresh.state === "succeeded" ? 100 : null,
          progressMessage: `The local observation refresh ${lastRefresh.state}.`,
          startedAt: lastRefresh.startedAtMs,
          deadlineAt: lastRefresh.deadlineAtMs,
        };
      }
      return;
    }
    this.globalRefresh = {
      rawToken: activeRefresh.operationToken,
      state: activeRefresh.state,
      progressPercent:
        this.globalRefresh.rawToken === activeRefresh.operationToken
          ? this.globalRefresh.progressPercent
          : null,
      progressMessage:
        this.globalRefresh.rawToken === activeRefresh.operationToken
          ? this.globalRefresh.progressMessage
          : "A local observation refresh is active.",
      startedAt: activeRefresh.startedAtMs,
      deadlineAt: activeRefresh.deadlineAtMs,
    };
  }

  handleHostNotification({ method, params }) {
    if (this.disposed || !isObject(params)) return;
    try {
      if (method === "refresh/started") {
        const operationToken = rawToken(params.operationToken, "refresh/started.operationToken");
        const state = mapHostActiveRefreshState(params.state, "refresh/started.state");
        if (state !== "acquiring") {
          throw controllerError("RBX_HOST_PROTOCOL_ERROR", "refresh/started state is invalid.");
        }
        this.globalRefresh = {
          rawToken: operationToken,
          state,
          progressPercent: 0,
          progressMessage: "The local observation refresh started.",
          startedAt: rawInteger(params.startedAtMs ?? params.atMs, "refresh/started.startedAtMs"),
          deadlineAt: rawInteger(params.deadlineAtMs, "refresh/started.deadlineAtMs"),
        };
        this.scheduleBroadcast();
        return;
      }
      if (method === "refresh/progress") {
        const operationToken = rawToken(params.operationToken, "refresh/progress.operationToken");
        if (this.globalRefresh.rawToken !== operationToken) return;
        const state = mapHostActiveRefreshState(params.state, "refresh/progress.state");
        if (state !== "running") {
          throw controllerError("RBX_HOST_PROTOCOL_ERROR", "refresh/progress state is invalid.");
        }
        rawEnum(
          params.provider,
          new Set(["project", "toolchain", "studio", "rojo", "studioMcp"]),
          "refresh/progress.provider",
        );
        rawEnum(params.availability, AVAILABILITY, "refresh/progress.availability");
        const completedProviders = rawInteger(
          params.completedProviders,
          "refresh/progress.completedProviders",
          1,
          5,
        );
        const totalProviders = rawInteger(
          params.totalProviders,
          "refresh/progress.totalProviders",
          5,
          5,
        );
        const progressPercent = Math.floor((completedProviders * 100) / totalProviders);
        this.globalRefresh = {
          ...this.globalRefresh,
          state,
          progressPercent,
          progressMessage: sanitizeControlText(
            params.message ?? params.provider,
            "Refreshing bounded local observations.",
            160,
          ),
        };
        this.scheduleBroadcast();
        return;
      }
      if (method === "refresh/completed") {
        const operationToken = rawToken(params.operationToken, "refresh/completed.operationToken");
        if (this.globalRefresh.rawToken !== operationToken) return;
        if (params.state !== "Completed") {
          throw controllerError("RBX_HOST_PROTOCOL_ERROR", "refresh/completed state is invalid.");
        }
        const state = mapHostRefreshOutcome(params.outcome, "refresh/completed.outcome");
        rawInteger(params.startedAtMs, "refresh/completed.startedAtMs");
        rawInteger(params.deadlineAtMs, "refresh/completed.deadlineAtMs");
        rawInteger(params.completedAtMs, "refresh/completed.completedAtMs");
        this.globalRefresh = {
          ...this.globalRefresh,
          state,
          progressPercent: state === "succeeded" ? 100 : this.globalRefresh.progressPercent,
          progressMessage: sanitizeControlText(
            params.message,
            `The local observation refresh ${state === "timedOut" ? "timed out" : state}.`,
            160,
          ),
        };
        this.commit();
        this.scheduleHydrate();
        return;
      }
      if (method === "host/statusChanged") {
        validateHostHealth(params.host, "host/statusChanged.host");
        this.scheduleHydrate();
        return;
      }
      if (method === "snapshot/updated") {
        rawToken(params.snapshotToken, "snapshot/updated.snapshotToken");
        rawEnum(params.overall, AVAILABILITY, "snapshot/updated.overall");
        rawInteger(params.capturedAtMs, "snapshot/updated.capturedAtMs");
        this.scheduleHydrate();
        return;
      }
      if (method === "activity/added") {
        validateActivityEvent(params.event, "activity/added.event");
        this.scheduleHydrate();
        return;
      }
      if (method === "provider/degraded" || method === "provider/recovered") {
        rawEnum(
          params.provider,
          new Set(["project", "toolchain", "studio", "rojo", "studioMcp"]),
          `${method}.provider`,
        );
        rawEnum(params.previousAvailability, AVAILABILITY, `${method}.previousAvailability`);
        rawEnum(params.availability, AVAILABILITY, `${method}.availability`);
        rawText(params.reason, `${method}.reason`, 512, { nullable: true });
        this.scheduleHydrate();
      }
    } catch (error) {
      if (isProtocolBoundaryFailure(error)) {
        void this.invalidateProtocolBoundary(error);
      } else {
        this.setHostFailure(error);
      }
    }
  }

  scheduleHydrate() {
    this.hydrateRequested = true;
    if (this.broadcastTimer !== null) return;
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = null;
      if (!this.hydrateRequested) return;
      this.hydrateRequested = false;
      void this.hydrate().catch(() => undefined);
    }, this.notificationCoalesceMs);
  }

  scheduleBroadcast() {
    if (this.broadcastTimer !== null) return;
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = null;
      if (this.hydrateRequested) {
        this.hydrateRequested = false;
        void this.hydrate().catch(() => undefined);
        return;
      }
      this.commit();
    }, this.notificationCoalesceMs);
  }

  handleHostCrash(error) {
    if (this.disposed) return;
    this.hostInitialization = null;
    this.hostSessionNonce = null;
    this.clearValidatedObservation();
    this.globalRefresh = {
      rawToken: null,
      state: "failed",
      progressPercent: null,
      progressMessage: "The local control service stopped during observation.",
      startedAt: this.globalRefresh.startedAt,
      deadlineAt: this.globalRefresh.deadlineAt,
    };
    this.setHostFailure(error);
  }

  setHostFailure(error) {
    this.hostFailure = {
      code: typeof error?.code === "string" ? error.code : "RBX_HOST_UNAVAILABLE",
      message: "The local Roblox control service is unavailable.",
    };
    this.commit();
  }

  commit() {
    if (this.disposed) return;
    this.revision += 1;
    for (const session of this.sessions) {
      let snapshot;
      try {
        snapshot = this.snapshotFor(session);
      } catch {
        continue;
      }
      for (const listener of session.subscribers) {
        try {
          listener(snapshot);
        } catch {
          // Renderer listener failures do not change controller state.
        }
      }
    }
  }

  snapshotFor(session) {
    if (session.closed || !this.sessions.has(session)) {
      throw controllerError(
        "RBX_RENDERER_SESSION_STALE",
        "The renderer session is no longer valid.",
      );
    }
    const raw = this.rawSnapshot;
    if (raw === null) return validateSnapshot(this.unavailableSnapshotFor(session));

    let selected = session.selectedProjectOverride ?? raw.selectedProject;
    if (session.selectedRawProjectToken !== null) {
      selected =
        raw.projects.find((project) => project.token === session.selectedRawProjectToken) ??
        selected;
    }
    const toolItems = raw.toolchain.items.map((item) => ({
      name: sanitizeControlText(item.displayName || item.id, "Roblox development tool", 64),
      expectedVersion:
        item.expectedVersion.length === 0
          ? null
          : sanitizeControlText(item.expectedVersion, "", 64),
      observedVersion:
        item.observedVersion === null || item.observedVersion.length === 0
          ? null
          : sanitizeControlText(item.observedVersion, "", 64),
      ...publicStatus(item, "The tool has no current observation."),
    }));
    const readyCount = toolItems.filter((item) => item.availability === "ready").length;
    const studio = raw.studio.selected;
    const page = session.activityPageOverride ?? this.rawActivity;
    let nextCursorToken = null;
    if (page.nextOffset !== null && page.truncated) {
      nextCursorToken = tokenFor(session, "cursor", page.nextOffset, MAX_CURSOR_TOKENS);
      session.reverseTokens.cursor.set(nextCursorToken, page.nextOffset);
    }
    const refreshVisible =
      session.acquiringRefresh ||
      this.globalRefresh.rawToken === null ||
      TERMINAL_REFRESH_STATES.has(this.globalRefresh.state) ||
      session.ownedRefreshTokens.has(this.globalRefresh.rawToken);
    const refreshToken =
      refreshVisible &&
      this.globalRefresh.rawToken !== null &&
      session.ownedRefreshTokens.has(this.globalRefresh.rawToken)
        ? tokenFor(session, "refresh", this.globalRefresh.rawToken, 4)
        : null;

    const result = {
      revision: this.revision,
      sessionToken: session.sessionToken,
      overall: publicStatus(
        {
          availability: raw.overall,
          evidence: raw.host.evidence,
          checkedAtMs: raw.timestamps.capturedAtMs,
          reasonCategory: raw.overall === "ready" ? null : "observation_incomplete",
          reason: `The local Roblox control service is ${raw.overall}.`,
        },
        "The local Roblox control state is unknown.",
      ),
      host: publicStatus(raw.host, "The local Roblox control service has no current observation."),
      selectedProject: selected === null ? null : publicProject(session, selected),
      toolchain: {
        readyCount,
        totalCount: toolItems.length,
        items: toolItems,
        ...publicStatus(raw.toolchain, "The portable toolchain has no current observation."),
      },
      studio: {
        version:
          studio?.version === null || studio?.version === undefined || studio.version.length === 0
            ? null
            : sanitizeControlText(studio.version, "", 64),
        processPresent: raw.studio.sessions.length > 0,
        ownership: studio?.ownership ?? "unknown",
        mode: studio?.mode ?? "unknown",
        placeName:
          studio?.placeDisplayName === null || studio?.placeDisplayName === undefined
            ? null
            : sanitizeControlText(studio.placeDisplayName, "Roblox Studio place", 128),
        projectMatch: studio?.projectMatch ?? "unknown",
        controlEligible: studio?.controlEligible === true,
        ...publicStatus(studio ?? raw.studio, "No Roblox Studio session is safely selected."),
      },
      rojo: {
        expectedVersion:
          raw.rojo.expectedVersion.length === 0
            ? null
            : sanitizeControlText(raw.rojo.expectedVersion, "", 64),
        processPresent: raw.rojo.processPresent,
        observedVersion:
          raw.rojo.observedVersion === null || raw.rojo.observedVersion.length === 0
            ? null
            : sanitizeControlText(raw.rojo.observedVersion, "", 64),
        projectMatch: raw.rojo.projectMatch,
        listenerState:
          raw.rojo.listenerState === "loopback"
            ? "listening"
            : raw.rojo.listenerState === "not_listening"
              ? "notListening"
              : "unknown",
        pluginConnection: raw.rojo.pluginConnection,
        ...publicStatus(raw.rojo, "Rojo has no current observation."),
      },
      studioMcp: {
        processPresent: raw.studioMcp.processPresent,
        clientConnected:
          raw.studioMcp.clientConnected === "yes"
            ? true
            : raw.studioMcp.clientConnected === "no"
              ? false
              : null,
        selectedStudioMatch: raw.studioMcp.selectedStudioMatch,
        toolCount: raw.studioMcp.toolInventoryCount,
        probe:
          raw.studioMcp.lastProbe === "succeeded"
            ? "passed"
            : raw.studioMcp.lastProbe === "failed"
              ? "failed"
              : raw.studioMcp.lastProbe === "not_run"
                ? raw.studioMcp.readOnlyProbeAvailability === "available"
                  ? "available"
                  : "notRun"
                : "unknown",
        ...publicStatus(raw.studioMcp, "Roblox Studio MCP has no current observation."),
      },
      warnings: raw.warnings.slice(0, 20).map((warning, index) => ({
        warningToken: tokenFor(
          session,
          "warning",
          `${warning.code}:${index}:${warning.message}`,
          20,
        ),
        severity: "warning",
        message: sanitizeControlText(warning.message, "A local observation warning occurred.", 256),
        evidence: warning.evidence,
      })),
      activity: {
        items: page.items.slice(0, 50).map((event) => publicActivity(session, event)),
        nextCursorToken,
        truncated: page.truncated,
      },
      refresh: refreshVisible
        ? {
            state: this.globalRefresh.state,
            refreshToken,
            progressPercent: this.globalRefresh.progressPercent,
            progressMessage:
              this.globalRefresh.progressMessage === null
                ? null
                : sanitizeControlText(this.globalRefresh.progressMessage, "Refreshing.", 160),
            startedAt: this.globalRefresh.startedAt,
            deadlineAt: this.globalRefresh.deadlineAt,
          }
        : {
            state: ACTIVE_REFRESH_STATES.has(this.globalRefresh.state)
              ? this.globalRefresh.state
              : "idle",
            refreshToken: null,
            progressPercent: this.globalRefresh.progressPercent,
            progressMessage: this.globalRefresh.progressMessage,
            startedAt: this.globalRefresh.startedAt,
            deadlineAt: this.globalRefresh.deadlineAt,
          },
      dataAgeMs: Math.min(604_800_000, raw.timestamps.dataAgeMs),
      providerTimedOut: raw.providerTimedOut,
      refreshedAt: raw.timestamps.capturedAtMs,
    };
    return validateSnapshot(result);
  }

  unavailableSnapshotFor(session) {
    const reason = this.hostFailure?.message ?? "The local Roblox control service is starting.";
    const host = unavailableStatus(reason);
    const unknown = unknownStatus("No validated local observation has been received.");
    return {
      revision: this.revision,
      sessionToken: session.sessionToken,
      overall: host,
      host,
      selectedProject: null,
      toolchain: { ...unknown, readyCount: 0, totalCount: 0, items: [] },
      studio: {
        ...unknown,
        version: null,
        processPresent: false,
        ownership: "unknown",
        mode: "unknown",
        placeName: null,
        projectMatch: "unknown",
        controlEligible: false,
      },
      rojo: {
        ...unknown,
        expectedVersion: null,
        processPresent: false,
        observedVersion: null,
        projectMatch: "unknown",
        listenerState: "unknown",
        pluginConnection: "unknown",
      },
      studioMcp: {
        ...unknown,
        processPresent: false,
        clientConnected: null,
        selectedStudioMatch: "unknown",
        toolCount: null,
        probe: "unknown",
      },
      warnings: [],
      activity: { items: [], nextCursorToken: null, truncated: false },
      refresh: {
        state: TERMINAL_REFRESH_STATES.has(this.globalRefresh.state)
          ? this.globalRefresh.state
          : "idle",
        refreshToken: null,
        progressPercent: this.globalRefresh.progressPercent,
        progressMessage: this.globalRefresh.progressMessage,
        startedAt: this.globalRefresh.startedAt,
        deadlineAt: this.globalRefresh.deadlineAt,
      },
      dataAgeMs: 0,
      providerTimedOut: false,
      refreshedAt: null,
    };
  }

  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.broadcastTimer !== null) clearTimeout(this.broadcastTimer);
    this.broadcastTimer = null;
    this.supervisor.removeListener("notification", this.listeners.notification);
    this.supervisor.removeListener("notificationGap", this.listeners.notificationGap);
    this.supervisor.removeListener("crash", this.listeners.crash);
    const stale = controllerError("RBX_CONTROLLER_DISPOSED", "The control service closed.");
    this.pendingCancellation?.reject(stale);
    this.pendingCancellation = null;
    for (const session of [...this.sessions]) this.closeRendererSession(session);
  }
}

export { validateActivityList, validateHostSnapshot };
