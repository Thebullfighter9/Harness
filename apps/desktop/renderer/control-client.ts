import type {
  ContextBlockingImpact,
  ContextConfidence,
  ContextPreviewPlan,
  ContextPreviewResult,
  ContextQuestionType,
  ContextScope,
  ContextTopLevelClass,
  ContextVerificationState,
  ControlActivityDetail,
  ControlActivityEvent,
  ControlActivityPage,
  ControlBridge,
  ControlError,
  ControlProjectSummary,
  ControlPublicStatus,
  ControlRefreshSummary,
  ControlResult,
  ControlRojoSummary,
  ControlSnapshot,
  ControlStudioMcpSummary,
  ControlStudioSummary,
  ControlToolchainItem,
  ControlToolchainSummary,
  ControlWarning,
} from "./control-types";

const MAX_SNAPSHOT_BYTES = 524_288;
const MAX_CONTEXT_PLAN_BYTES = 65_536;
const TOKEN_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/u;
const REASON_CATEGORY_PATTERN = /^[a-z][a-z0-9_]{2,63}$/u;
const CONTEXT_SAFE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/u;
const CONTEXT_UNKNOWN_CODE_PATTERN = /^[A-Z][A-Z0-9_]*$/u;
const OPAQUE_CONTEXT_TOKEN_PATTERN = /^[a-z]+_[a-f0-9]{16}$/iu;
const OPAQUE_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const FALLBACK_SESSION_TOKEN = "00000000-0000-4000-8000-000000000010";

const bridgeMethods = [
  "getSnapshot",
  "listProjects",
  "selectProject",
  "refresh",
  "cancelRefresh",
  "getActivityPage",
  "previewContext",
  "onSnapshot",
] as const;

const availabilityValues = ["ready", "degraded", "unavailable", "unknown"] as const;
const evidenceValues = ["verified", "observed", "inferred", "unknown"] as const;
const ownershipValues = [
  "appOwned",
  "phaseOwned",
  "previousTaskOwned",
  "userOwned",
  "unknown",
] as const;
const projectTypeValues = ["development", "smoke", "unknown"] as const;
const validationValues = ["valid", "invalid", "unavailable", "unknown"] as const;
const fingerprintValues = ["match", "mismatch", "missing", "unknown"] as const;
const matchValues = ["match", "mismatch", "notChecked", "unknown"] as const;
const studioModeValues = ["edit", "play", "unknown"] as const;
const listenerValues = ["listening", "notListening", "unknown"] as const;
const pluginConnectionValues = ["connected", "disconnected", "unknown"] as const;
const probeValues = ["available", "passed", "failed", "notRun", "unknown"] as const;
const severityValues = ["info", "warning", "error"] as const;
const categoryValues = [
  "host",
  "project",
  "toolchain",
  "studio",
  "rojo",
  "studioMcp",
  "refresh",
  "security",
  "application",
] as const;
const refreshStateValues = [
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
] as const;
const contextTopLevelClassValues = [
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
] as const satisfies readonly ContextTopLevelClass[];
const contextQuestionTypeValues = [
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
] as const satisfies readonly ContextQuestionType[];
const contextScopeValues = [
  "harness",
  "roblox-game",
  "mixed",
] as const satisfies readonly ContextScope[];
const contextVerificationValues = [
  "verified",
  "partial",
  "requires_verification",
  "unknown",
] as const satisfies readonly ContextVerificationState[];
const contextConfidenceValues = [
  "high",
  "medium",
  "low",
  "unknown",
] as const satisfies readonly ContextConfidence[];
const contextBlockingImpactValues = [
  "blocking",
  "non_blocking",
  "unknown",
] as const satisfies readonly ContextBlockingImpact[];

const bridgeUnavailableError: ControlError = Object.freeze({
  code: "RBX_CONTROL_BRIDGE_UNAVAILABLE",
  message: "The Roblox control bridge is unavailable in this renderer.",
  retryable: false,
});

const invalidResponseError: ControlError = Object.freeze({
  code: "RBX_CONTROL_RENDERER_RESPONSE_INVALID",
  message: "The Roblox control service returned data outside the renderer contract.",
  retryable: false,
});

const bridgeFailureError: ControlError = Object.freeze({
  code: "RBX_CONTROL_BRIDGE_OPERATION_FAILED",
  message: "The Roblox control bridge could not complete the observation request.",
  retryable: true,
});

const contextFailureError: ControlError = Object.freeze({
  code: "RBX_CONTEXT_BRIDGE_OPERATION_FAILED",
  message: "The context bridge could not complete the bounded route preview.",
  retryable: true,
});

const subscriptionFailureError: ControlError = Object.freeze({
  code: "RBX_CONTROL_RENDERER_SUBSCRIPTION_FAILED",
  message: "Live Roblox control updates are unavailable; the displayed snapshot may become stale.",
  retryable: true,
});

interface UnknownRecord {
  readonly [key: string]: unknown;
  readonly activity?: unknown;
  readonly availability?: unknown;
  readonly blockingImpact?: unknown;
  readonly category?: unknown;
  readonly checkedAt?: unknown;
  readonly claim?: unknown;
  readonly clientConnected?: unknown;
  readonly code?: unknown;
  readonly codeSearches?: unknown;
  readonly classification?: unknown;
  readonly confidence?: unknown;
  readonly conflicts?: unknown;
  readonly controlEligible?: unknown;
  readonly currentCapabilities?: unknown;
  readonly currentLimitations?: unknown;
  readonly dataAgeMs?: unknown;
  readonly deadlineAt?: unknown;
  readonly details?: unknown;
  readonly displayName?: unknown;
  readonly documentId?: unknown;
  readonly documentToken?: unknown;
  readonly documents?: unknown;
  readonly entities?: unknown;
  readonly entityType?: unknown;
  readonly error?: unknown;
  readonly estimatedContextBytes?: unknown;
  readonly eventToken?: unknown;
  readonly evidence?: unknown;
  readonly expectedVersion?: unknown;
  readonly fingerprintState?: unknown;
  readonly host?: unknown;
  readonly heading?: unknown;
  readonly id?: unknown;
  readonly items?: unknown;
  readonly label?: unknown;
  readonly listenerState?: unknown;
  readonly message?: unknown;
  readonly mode?: unknown;
  readonly name?: unknown;
  readonly nextAction?: unknown;
  readonly nextVerificationAction?: unknown;
  readonly nextCursorToken?: unknown;
  readonly observedVersion?: unknown;
  readonly officialSources?: unknown;
  readonly ok?: unknown;
  readonly overall?: unknown;
  readonly ownership?: unknown;
  readonly placeName?: unknown;
  readonly pluginConnection?: unknown;
  readonly probe?: unknown;
  readonly progressMessage?: unknown;
  readonly progressPercent?: unknown;
  readonly processPresent?: unknown;
  readonly projectMatch?: unknown;
  readonly projectToken?: unknown;
  readonly projectType?: unknown;
  readonly providerTimedOut?: unknown;
  readonly readyCount?: unknown;
  readonly reason?: unknown;
  readonly reasonCategory?: unknown;
  readonly question?: unknown;
  readonly questionType?: unknown;
  readonly query?: unknown;
  readonly required?: unknown;
  readonly refresh?: unknown;
  readonly refreshedAt?: unknown;
  readonly refreshToken?: unknown;
  readonly retryable?: unknown;
  readonly routes?: unknown;
  readonly revision?: unknown;
  readonly rojo?: unknown;
  readonly selectedProject?: unknown;
  readonly selectedStudioMatch?: unknown;
  readonly sessionToken?: unknown;
  readonly severity?: unknown;
  readonly scope?: unknown;
  readonly sectionId?: unknown;
  readonly sections?: unknown;
  readonly startedAt?: unknown;
  readonly state?: unknown;
  readonly studio?: unknown;
  readonly studioMcp?: unknown;
  readonly status?: unknown;
  readonly tests?: unknown;
  readonly timestamp?: unknown;
  readonly title?: unknown;
  readonly toolchain?: unknown;
  readonly toolCount?: unknown;
  readonly token?: unknown;
  readonly topLevelClass?: unknown;
  readonly totalCount?: unknown;
  readonly truncated?: unknown;
  readonly unknowns?: unknown;
  readonly validation?: unknown;
  readonly value?: unknown;
  readonly verificationState?: unknown;
  readonly version?: unknown;
  readonly warningToken?: unknown;
  readonly warnings?: unknown;
}

function isRecord(value: unknown): value is UnknownRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value: UnknownRecord, keys: readonly string[]): boolean {
  const expected = new Set(keys);
  const actual = Object.keys(value);
  return actual.length === expected.size && actual.every((key) => expected.has(key));
}

function isBoundedText(value: unknown, maximum: number, allowEmpty = false): value is string {
  return (
    typeof value === "string" &&
    value.length <= maximum &&
    (allowEmpty || value.length > 0) &&
    !value.includes("\0") &&
    hasValidUnicode(value)
  );
}

function isContextSafeId(value: unknown): value is string {
  return (
    isBoundedText(value, 128) &&
    CONTEXT_SAFE_ID_PATTERN.test(value) &&
    !OPAQUE_CONTEXT_TOKEN_PATTERN.test(value) &&
    !OPAQUE_UUID_PATTERN.test(value)
  );
}

function isContextUnknownCode(value: unknown): value is string {
  return (
    isBoundedText(value, 128) &&
    CONTEXT_UNKNOWN_CODE_PATTERN.test(value) &&
    !OPAQUE_CONTEXT_TOKEN_PATTERN.test(value)
  );
}

function hasValidUnicode(value: string): boolean {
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

function isNullableText(value: unknown, maximum: number): value is string | null {
  return value === null || isBoundedText(value, maximum);
}

function isTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isInteger(value: unknown, minimum: number, maximum = Number.MAX_SAFE_INTEGER): boolean {
  return (
    Number.isSafeInteger(value) && (value as number) >= minimum && (value as number) <= maximum
  );
}

function isOneOf<const Value extends string>(
  value: unknown,
  allowed: readonly Value[],
): value is Value {
  return typeof value === "string" && allowed.includes(value as Value);
}

function isToken(value: unknown): value is string {
  return typeof value === "string" && TOKEN_PATTERN.test(value);
}

function isNullableToken(value: unknown): value is string | null {
  return value === null || isToken(value);
}

function isBoundedUtf8Text(value: unknown, maximum: number): value is string {
  return (
    isBoundedText(value, maximum, false) && new TextEncoder().encode(value).byteLength <= maximum
  );
}

function isBoundedArray(
  value: unknown,
  maximum: number,
  predicate: (item: unknown) => boolean,
): value is readonly unknown[] {
  return Array.isArray(value) && value.length <= maximum && value.every(predicate);
}

export function isControlError(value: unknown): value is ControlError {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["code", "message", "retryable"]) &&
    typeof value.code === "string" &&
    ERROR_CODE_PATTERN.test(value.code) &&
    isBoundedText(value.message, 512, false) &&
    typeof value.retryable === "boolean"
  );
}

function isPublicStatus(value: unknown): value is ControlPublicStatus {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
      "availability",
      "evidence",
      "checkedAt",
      "reasonCategory",
      "reason",
      "nextAction",
    ]) &&
    isOneOf(value.availability, availabilityValues) &&
    isOneOf(value.evidence, evidenceValues) &&
    (value.checkedAt === null || isTimestamp(value.checkedAt)) &&
    (value.reasonCategory === null ||
      (typeof value.reasonCategory === "string" &&
        REASON_CATEGORY_PATTERN.test(value.reasonCategory))) &&
    !(
      (value.availability === "degraded" || value.availability === "unavailable") &&
      value.reasonCategory === null
    ) &&
    isBoundedText(value.reason, 256, false) &&
    isNullableText(value.nextAction, 256)
  );
}

function hasPublicStatusFields(value: UnknownRecord): boolean {
  return (
    isOneOf(value.availability, availabilityValues) &&
    isOneOf(value.evidence, evidenceValues) &&
    (value.checkedAt === null || isTimestamp(value.checkedAt)) &&
    (value.reasonCategory === null ||
      (typeof value.reasonCategory === "string" &&
        REASON_CATEGORY_PATTERN.test(value.reasonCategory))) &&
    !(
      (value.availability === "degraded" || value.availability === "unavailable") &&
      value.reasonCategory === null
    ) &&
    isBoundedText(value.reason, 256, false) &&
    isNullableText(value.nextAction, 256)
  );
}

function isProject(value: unknown): value is ControlProjectSummary {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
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
    ]) &&
    hasPublicStatusFields(value) &&
    isToken(value.projectToken) &&
    isBoundedText(value.displayName, 128, false) &&
    isOneOf(value.projectType, projectTypeValues) &&
    isOneOf(value.validation, validationValues) &&
    isOneOf(value.fingerprintState, fingerprintValues)
  );
}

function isToolchainItem(value: unknown): value is ControlToolchainItem {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
      "name",
      "expectedVersion",
      "observedVersion",
      "availability",
      "evidence",
      "checkedAt",
      "reasonCategory",
      "reason",
      "nextAction",
    ]) &&
    hasPublicStatusFields(value) &&
    isBoundedText(value.name, 64, false) &&
    isNullableText(value.expectedVersion, 64) &&
    isNullableText(value.observedVersion, 64)
  );
}

function isToolchain(value: unknown): value is ControlToolchainSummary {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
      "readyCount",
      "totalCount",
      "items",
      "availability",
      "evidence",
      "checkedAt",
      "reasonCategory",
      "reason",
      "nextAction",
    ]) &&
    hasPublicStatusFields(value) &&
    isInteger(value.readyCount, 0, 16) &&
    isInteger(value.totalCount, 0, 16) &&
    (value.readyCount as number) <= (value.totalCount as number) &&
    Array.isArray(value.items) &&
    value.items.length <= 16 &&
    value.items.length === value.totalCount &&
    value.items.every(isToolchainItem)
  );
}

function isStudio(value: unknown): value is ControlStudioSummary {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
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
    ]) &&
    hasPublicStatusFields(value) &&
    isNullableText(value.version, 64) &&
    typeof value.processPresent === "boolean" &&
    isOneOf(value.ownership, ownershipValues) &&
    isOneOf(value.mode, studioModeValues) &&
    isNullableText(value.placeName, 128) &&
    isOneOf(value.projectMatch, matchValues) &&
    typeof value.controlEligible === "boolean"
  );
}

function isRojo(value: unknown): value is ControlRojoSummary {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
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
    ]) &&
    hasPublicStatusFields(value) &&
    isNullableText(value.expectedVersion, 64) &&
    typeof value.processPresent === "boolean" &&
    isNullableText(value.observedVersion, 64) &&
    isOneOf(value.projectMatch, matchValues) &&
    isOneOf(value.listenerState, listenerValues) &&
    isOneOf(value.pluginConnection, pluginConnectionValues)
  );
}

function isStudioMcp(value: unknown): value is ControlStudioMcpSummary {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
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
    ]) &&
    hasPublicStatusFields(value) &&
    typeof value.processPresent === "boolean" &&
    (value.clientConnected === null || typeof value.clientConnected === "boolean") &&
    isOneOf(value.selectedStudioMatch, matchValues) &&
    (value.toolCount === null || isInteger(value.toolCount, 0, 1_000)) &&
    isOneOf(value.probe, probeValues)
  );
}

function isWarning(value: unknown): value is ControlWarning {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["warningToken", "severity", "message", "evidence"]) &&
    isToken(value.warningToken) &&
    isOneOf(value.severity, severityValues) &&
    isBoundedText(value.message, 256, false) &&
    isOneOf(value.evidence, evidenceValues)
  );
}

function isActivityDetail(value: unknown): value is ControlActivityDetail {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["label", "value"]) &&
    isBoundedText(value.label, 64, false) &&
    isBoundedText(value.value, 256, true)
  );
}

function isActivityEvent(value: unknown): value is ControlActivityEvent {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
      "eventToken",
      "timestamp",
      "category",
      "severity",
      "message",
      "details",
    ]) &&
    isToken(value.eventToken) &&
    isTimestamp(value.timestamp) &&
    isOneOf(value.category, categoryValues) &&
    isOneOf(value.severity, severityValues) &&
    isBoundedText(value.message, 256, false) &&
    Array.isArray(value.details) &&
    value.details.length <= 8 &&
    value.details.every(isActivityDetail)
  );
}

function isActivityPage(value: unknown): value is ControlActivityPage {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["items", "nextCursorToken", "truncated"]) &&
    Array.isArray(value.items) &&
    value.items.length <= 50 &&
    value.items.every(isActivityEvent) &&
    isNullableToken(value.nextCursorToken) &&
    typeof value.truncated === "boolean"
  );
}

function isRefresh(value: unknown): value is ControlRefreshSummary {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
      "state",
      "refreshToken",
      "progressPercent",
      "progressMessage",
      "startedAt",
      "deadlineAt",
    ]) &&
    isOneOf(value.state, refreshStateValues) &&
    isNullableToken(value.refreshToken) &&
    (value.progressPercent === null || isInteger(value.progressPercent, 0, 100)) &&
    isNullableText(value.progressMessage, 160) &&
    (value.startedAt === null || isTimestamp(value.startedAt)) &&
    (value.deadlineAt === null || isTimestamp(value.deadlineAt))
  );
}

function isControlSnapshotValue(value: unknown): value is ControlSnapshot {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [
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
    ]) ||
    !isInteger(value.revision, 0) ||
    !isToken(value.sessionToken) ||
    !isPublicStatus(value.overall) ||
    !isPublicStatus(value.host) ||
    !(value.selectedProject === null || isProject(value.selectedProject)) ||
    !isToolchain(value.toolchain) ||
    !isStudio(value.studio) ||
    !isRojo(value.rojo) ||
    !isStudioMcp(value.studioMcp) ||
    !Array.isArray(value.warnings) ||
    value.warnings.length > 20 ||
    !value.warnings.every(isWarning) ||
    !isActivityPage(value.activity) ||
    !isRefresh(value.refresh) ||
    !isInteger(value.dataAgeMs, 0, 604_800_000) ||
    typeof value.providerTimedOut !== "boolean" ||
    !(value.refreshedAt === null || isTimestamp(value.refreshedAt))
  ) {
    return false;
  }

  try {
    const serialized = JSON.stringify(value);
    return (
      typeof serialized === "string" &&
      new TextEncoder().encode(serialized).byteLength <= MAX_SNAPSHOT_BYTES
    );
  } catch {
    return false;
  }
}

export function isControlSnapshot(value: unknown): value is ControlSnapshot {
  try {
    return isControlSnapshotValue(value);
  } catch {
    return false;
  }
}

function isContextClassification(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["topLevelClass", "questionType", "scope"]) &&
    isOneOf(value.topLevelClass, contextTopLevelClassValues) &&
    isOneOf(value.questionType, contextQuestionTypeValues) &&
    isOneOf(value.scope, contextScopeValues)
  );
}

function isContextRoute(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["id", "title", "required", "reason"]) &&
    isContextSafeId(value.id) &&
    isBoundedText(value.title, 256) &&
    typeof value.required === "boolean" &&
    isBoundedText(value.reason, 512)
  );
}

function isContextEntity(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["token", "id", "entityType", "displayName", "status", "reason"]) &&
    isToken(value.token) &&
    isContextSafeId(value.id) &&
    isBoundedText(value.entityType, 64) &&
    isBoundedText(value.displayName, 256) &&
    value.status === "confirmed" &&
    isBoundedText(value.reason, 512)
  );
}

function isContextDocument(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["token", "id", "title", "required", "reason"]) &&
    isToken(value.token) &&
    isContextSafeId(value.id) &&
    isBoundedText(value.title, 256) &&
    typeof value.required === "boolean" &&
    isBoundedText(value.reason, 512)
  );
}

function isContextSection(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["documentToken", "documentId", "sectionId", "heading", "reason"]) &&
    isToken(value.documentToken) &&
    isContextSafeId(value.documentId) &&
    isContextSafeId(value.sectionId) &&
    isBoundedText(value.heading, 256) &&
    isBoundedText(value.reason, 512)
  );
}

function isContextSearch(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["query", "reason"]) &&
    isBoundedText(value.query, 512) &&
    isBoundedText(value.reason, 512)
  );
}

function isContextOfficialSource(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["id", "title", "verificationState", "reason"]) &&
    isContextSafeId(value.id) &&
    isBoundedText(value.title, 256) &&
    isOneOf(value.verificationState, contextVerificationValues) &&
    isBoundedText(value.reason, 512)
  );
}

function isContextConflict(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
      "id",
      "claim",
      "confidence",
      "blockingImpact",
      "nextVerificationAction",
    ]) &&
    isContextSafeId(value.id) &&
    isBoundedText(value.claim, 512) &&
    isOneOf(value.confidence, contextConfidenceValues) &&
    isOneOf(value.blockingImpact, contextBlockingImpactValues) &&
    isBoundedText(value.nextVerificationAction, 512)
  );
}

function isContextUnknown(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["code", "message", "nextVerificationAction"]) &&
    isContextUnknownCode(value.code) &&
    isBoundedText(value.message, 512) &&
    isBoundedText(value.nextVerificationAction, 512)
  );
}

function isContextPreviewPlanValue(value: unknown): value is ContextPreviewPlan {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [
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
    ]) ||
    !isToken(value.projectToken) ||
    !isBoundedUtf8Text(value.question, 1_024) ||
    !isContextClassification(value.classification) ||
    !isBoundedArray(value.routes, 8, isContextRoute) ||
    !isBoundedArray(value.entities, 4, isContextEntity) ||
    !isBoundedArray(value.documents, 8, isContextDocument) ||
    !isBoundedArray(value.sections, 12, isContextSection) ||
    !isBoundedArray(value.codeSearches, 12, isContextSearch) ||
    !isBoundedArray(value.tests, 12, isContextSearch) ||
    !isBoundedArray(value.officialSources, 5, isContextOfficialSource) ||
    !isBoundedArray(value.conflicts, 8, isContextConflict) ||
    !isBoundedArray(value.unknowns, 8, isContextUnknown) ||
    !isOneOf(value.verificationState, contextVerificationValues) ||
    !isInteger(value.estimatedContextBytes, 0, 65_536) ||
    !isBoundedArray(value.currentCapabilities, 16, (item) => isBoundedText(item, 256)) ||
    !isBoundedArray(value.currentLimitations, 16, (item) => isBoundedText(item, 256))
  ) {
    return false;
  }

  const documents = value.documents as readonly { readonly token: string }[];
  const documentTokens = new Set(documents.map((document) => document.token));
  const sections = value.sections as readonly { readonly documentToken: string }[];
  if (sections.some((section) => !documentTokens.has(section.documentToken))) return false;

  try {
    const serialized = JSON.stringify(value);
    return (
      typeof serialized === "string" &&
      new TextEncoder().encode(serialized).byteLength <= MAX_CONTEXT_PLAN_BYTES
    );
  } catch {
    return false;
  }
}

export function isContextPreviewPlan(value: unknown): value is ContextPreviewPlan {
  try {
    return isContextPreviewPlanValue(value);
  } catch {
    return false;
  }
}

export function resolveControlBridge(): ControlBridge | null {
  try {
    const candidate: unknown = window.rbxControl?.control;
    if (!isRecord(candidate)) return null;
    if (!hasExactKeys(candidate, bridgeMethods)) return null;
    if (bridgeMethods.some((method) => typeof candidate[method] !== "function")) return null;
    return candidate as unknown as ControlBridge;
  } catch {
    return null;
  }
}

export function normalizeControlResult(value: unknown): ControlResult {
  if (!isRecord(value) || typeof value.ok !== "boolean") {
    return { ok: false, error: invalidResponseError };
  }
  if (value.ok) {
    return hasExactKeys(value, ["ok", "value"]) && isControlSnapshot(value.value)
      ? { ok: true, value: value.value }
      : { ok: false, error: invalidResponseError };
  }
  return hasExactKeys(value, ["ok", "error"]) && isControlError(value.error)
    ? { ok: false, error: value.error }
    : { ok: false, error: invalidResponseError };
}

export function normalizeContextPreviewResult(value: unknown): ContextPreviewResult {
  if (!isRecord(value) || typeof value.ok !== "boolean") {
    return { ok: false, error: invalidResponseError };
  }
  if (value.ok) {
    return hasExactKeys(value, ["ok", "value"]) && isContextPreviewPlan(value.value)
      ? { ok: true, value: value.value }
      : { ok: false, error: invalidResponseError };
  }
  return hasExactKeys(value, ["ok", "error"]) && isControlError(value.error)
    ? { ok: false, error: value.error }
    : { ok: false, error: invalidResponseError };
}

export async function invokeControlBridge(
  operation: () => Promise<unknown>,
): Promise<ControlResult> {
  try {
    return normalizeControlResult(await operation());
  } catch {
    return { ok: false, error: bridgeFailureError };
  }
}

export async function invokeContextPreviewBridge(
  operation: () => Promise<unknown>,
): Promise<ContextPreviewResult> {
  try {
    return normalizeContextPreviewResult(await operation());
  } catch {
    return { ok: false, error: contextFailureError };
  }
}

const unknownStatus: ControlPublicStatus = Object.freeze({
  availability: "unknown",
  evidence: "unknown",
  checkedAt: null,
  reasonCategory: "observation_incomplete",
  reason: "No validated control-service snapshot has been received.",
  nextAction: "Wait for the local control service or retry the observation.",
});

export function createUnavailableControlSnapshot(): ControlSnapshot {
  return {
    revision: 0,
    sessionToken: FALLBACK_SESSION_TOKEN,
    overall: {
      availability: "unavailable",
      evidence: "unknown",
      checkedAt: null,
      reasonCategory: "resource_unavailable",
      reason: bridgeUnavailableError.message,
      nextAction: "Start RBX Control again after the host integration is available.",
    },
    host: {
      availability: "unavailable",
      evidence: "unknown",
      checkedAt: null,
      reasonCategory: "resource_unavailable",
      reason: bridgeUnavailableError.message,
      nextAction: "Start RBX Control again after the host integration is available.",
    },
    selectedProject: null,
    toolchain: { ...unknownStatus, readyCount: 0, totalCount: 0, items: [] },
    studio: {
      ...unknownStatus,
      version: null,
      processPresent: false,
      ownership: "unknown",
      mode: "unknown",
      placeName: null,
      projectMatch: "unknown",
      controlEligible: false,
    },
    rojo: {
      ...unknownStatus,
      expectedVersion: null,
      processPresent: false,
      observedVersion: null,
      projectMatch: "unknown",
      listenerState: "unknown",
      pluginConnection: "unknown",
    },
    studioMcp: {
      ...unknownStatus,
      processPresent: false,
      clientConnected: null,
      selectedStudioMatch: "unknown",
      toolCount: null,
      probe: "unknown",
    },
    warnings: [],
    activity: { items: [], nextCursorToken: null, truncated: false },
    refresh: {
      state: "idle",
      refreshToken: null,
      progressPercent: null,
      progressMessage: null,
      startedAt: null,
      deadlineAt: null,
    },
    dataAgeMs: 0,
    providerTimedOut: false,
    refreshedAt: null,
  };
}

export const controlClientErrors = Object.freeze({
  bridgeUnavailable: bridgeUnavailableError,
  invalidResponse: invalidResponseError,
  subscriptionFailure: subscriptionFailureError,
});
