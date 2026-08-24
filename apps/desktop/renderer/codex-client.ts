import type {
  CodexAccount,
  CodexActiveThread,
  CodexActiveTurn,
  CodexBridge,
  CodexEffort,
  CodexError,
  CodexMcpServer,
  CodexMcpTool,
  CodexModel,
  CodexResult,
  CodexSnapshot,
  CodexStatus,
  CodexThread,
  CodexTimelineEntry,
} from "./codex-types";

const MAX_SNAPSHOT_BYTES = 524_288;
const TOKEN_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

const bridgeMethods = [
  "getSnapshot",
  "refresh",
  "retryStart",
  "createThread",
  "openThread",
  "sendMessage",
  "cancelActiveTurn",
  "onSnapshot",
] as const;

const bridgeUnavailableError: CodexError = Object.freeze({
  code: "CODEX_BRIDGE_UNAVAILABLE",
  message: "The secure Codex bridge is unavailable in this renderer.",
  retryable: false,
});

const invalidResponseError: CodexError = Object.freeze({
  code: "CODEX_RENDERER_RESPONSE_INVALID",
  message: "Codex returned data outside the renderer contract.",
  retryable: false,
});

const bridgeFailureError: CodexError = Object.freeze({
  code: "CODEX_BRIDGE_OPERATION_FAILED",
  message: "The secure Codex bridge could not complete the operation.",
  retryable: true,
});

interface UnknownCodexRecord {
  readonly [key: string]: unknown;
  readonly account?: unknown;
  readonly activeThread?: unknown;
  readonly activeTurn?: unknown;
  readonly authStatus?: unknown;
  readonly body?: unknown;
  readonly code?: unknown;
  readonly createdAt?: unknown;
  readonly defaultEffort?: unknown;
  readonly description?: unknown;
  readonly displayName?: unknown;
  readonly ephemeral?: unknown;
  readonly efforts?: unknown;
  readonly error?: unknown;
  readonly isDefault?: unknown;
  readonly kind?: unknown;
  readonly label?: unknown;
  readonly mcpServers?: unknown;
  readonly message?: unknown;
  readonly models?: unknown;
  readonly name?: unknown;
  readonly ok?: unknown;
  readonly phase?: unknown;
  readonly planType?: unknown;
  readonly projectName?: unknown;
  readonly refreshedAt?: unknown;
  readonly requiresOpenaiAuth?: unknown;
  readonly retryable?: unknown;
  readonly revision?: unknown;
  readonly sequence?: unknown;
  readonly startedAt?: unknown;
  readonly state?: unknown;
  readonly status?: unknown;
  readonly streamTruncated?: unknown;
  readonly threadToken?: unknown;
  readonly threads?: unknown;
  readonly timeline?: unknown;
  readonly timestamp?: unknown;
  readonly title?: unknown;
  readonly token?: unknown;
  readonly toolCount?: unknown;
  readonly tools?: unknown;
  readonly toolsTruncated?: unknown;
  readonly type?: unknown;
  readonly updatedAt?: unknown;
  readonly value?: unknown;
  readonly version?: unknown;
}

function isRecord(value: unknown): value is UnknownCodexRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value: UnknownCodexRecord, keys: readonly string[]): boolean {
  const expected = new Set(keys);
  const actual = Object.keys(value);
  return actual.length === expected.size && actual.every((key) => expected.has(key));
}

function isBoundedText(value: unknown, maximum: number, allowEmpty = true): value is string {
  return (
    typeof value === "string" &&
    value.length <= maximum &&
    (allowEmpty || value.length > 0) &&
    !value.includes("\0")
  );
}

function isNullableText(value: unknown, maximum: number): value is string | null {
  return value === null || isBoundedText(value, maximum);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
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

export function isCodexError(value: unknown): value is CodexError {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["code", "message", "retryable"]) &&
    isBoundedText(value.code, 64, false) &&
    isBoundedText(value.message, 512, false) &&
    typeof value.retryable === "boolean"
  );
}

function isCodexStatus(value: unknown): value is CodexStatus {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["state", "projectName", "error"]) &&
    isOneOf(value.state, ["unavailable", "starting", "ready", "crashed", "stopping", "stopped"]) &&
    isBoundedText(value.projectName, 128, false) &&
    (value.error === null || isCodexError(value.error))
  );
}

function isCodexAccount(value: unknown): value is CodexAccount {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["requiresOpenaiAuth", "type", "planType"]) &&
    typeof value.requiresOpenaiAuth === "boolean" &&
    isOneOf(value.type, ["none", "chatgpt", "apiKey", "amazonBedrock"]) &&
    isNullableText(value.planType, 64)
  );
}

function isCodexEffort(value: unknown): value is CodexEffort {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["token", "label", "description"]) &&
    isToken(value.token) &&
    isBoundedText(value.label, 32, false) &&
    isBoundedText(value.description, 256)
  );
}

function isCodexModel(value: unknown): value is CodexModel {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
      "token",
      "displayName",
      "description",
      "isDefault",
      "defaultEffort",
      "efforts",
    ]) &&
    isToken(value.token) &&
    isBoundedText(value.displayName, 128, false) &&
    isBoundedText(value.description, 512) &&
    typeof value.isDefault === "boolean" &&
    isBoundedText(value.defaultEffort, 32, false) &&
    Array.isArray(value.efforts) &&
    value.efforts.length <= 16 &&
    value.efforts.every(isCodexEffort)
  );
}

function isCodexThread(value: unknown): value is CodexThread {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["token", "status", "createdAt", "updatedAt", "ephemeral"]) &&
    isToken(value.token) &&
    isOneOf(value.status, ["notLoaded", "idle", "active", "systemError"]) &&
    isFiniteNumber(value.createdAt) &&
    isFiniteNumber(value.updatedAt) &&
    typeof value.ephemeral === "boolean"
  );
}

function isCodexMcpTool(value: unknown): value is CodexMcpTool {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["name", "title"]) &&
    isBoundedText(value.name, 256, false) &&
    isNullableText(value.title, 256)
  );
}

function isCodexMcpServer(value: unknown): value is CodexMcpServer {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
      "name",
      "title",
      "version",
      "authStatus",
      "toolCount",
      "tools",
      "toolsTruncated",
    ]) &&
    isBoundedText(value.name, 256, false) &&
    isNullableText(value.title, 256) &&
    isNullableText(value.version, 128) &&
    isOneOf(value.authStatus, ["unknown", "unsupported", "notLoggedIn", "bearerToken", "oAuth"]) &&
    isInteger(value.toolCount, 0, 10_000) &&
    Array.isArray(value.tools) &&
    value.tools.length <= 500 &&
    value.tools.every(isCodexMcpTool) &&
    typeof value.toolsTruncated === "boolean"
  );
}

function isCodexActiveThread(value: unknown): value is CodexActiveThread | null {
  return (
    value === null || (isRecord(value) && hasExactKeys(value, ["token"]) && isToken(value.token))
  );
}

function isCodexActiveTurn(value: unknown): value is CodexActiveTurn | null {
  return (
    value === null ||
    (isRecord(value) &&
      hasExactKeys(value, ["status", "startedAt"]) &&
      isOneOf(value.status, ["inProgress", "completed", "interrupted", "failed"]) &&
      (value.startedAt === null || isFiniteNumber(value.startedAt)))
  );
}

function isCodexTimelineEntry(value: unknown): value is CodexTimelineEntry {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["sequence", "kind", "phase", "title", "body", "status", "timestamp"]) &&
    isInteger(value.sequence, 1) &&
    isOneOf(value.kind, [
      "agent-message",
      "item",
      "command",
      "file-change",
      "mcp",
      "approval",
      "error",
      "notice",
    ]) &&
    isOneOf(value.phase, ["started", "updated", "completed"]) &&
    isBoundedText(value.title, 256, false) &&
    isNullableText(value.body, 65_536) &&
    isNullableText(value.status, 64) &&
    isFiniteNumber(value.timestamp)
  );
}

export function isCodexSnapshot(value: unknown): value is CodexSnapshot {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [
      "revision",
      "status",
      "account",
      "models",
      "threads",
      "mcpServers",
      "activeThread",
      "activeTurn",
      "timeline",
      "streamTruncated",
      "refreshedAt",
    ]) ||
    !isInteger(value.revision, 0) ||
    !isCodexStatus(value.status) ||
    !isCodexAccount(value.account) ||
    !Array.isArray(value.models) ||
    value.models.length > 100 ||
    !value.models.every(isCodexModel) ||
    !Array.isArray(value.threads) ||
    value.threads.length > 100 ||
    !value.threads.every(isCodexThread) ||
    !Array.isArray(value.mcpServers) ||
    value.mcpServers.length > 100 ||
    !value.mcpServers.every(isCodexMcpServer) ||
    !isCodexActiveThread(value.activeThread) ||
    !isCodexActiveTurn(value.activeTurn) ||
    !Array.isArray(value.timeline) ||
    value.timeline.length > 200 ||
    !value.timeline.every(isCodexTimelineEntry) ||
    typeof value.streamTruncated !== "boolean" ||
    !(value.refreshedAt === null || isFiniteNumber(value.refreshedAt))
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

export function resolveCodexBridge(): CodexBridge | null {
  try {
    const candidate: unknown = window.rbxControl?.codex;
    if (!isRecord(candidate)) return null;
    if (bridgeMethods.some((method) => typeof candidate[method] !== "function")) return null;
    return candidate as unknown as CodexBridge;
  } catch {
    return null;
  }
}

export function normalizeCodexResult(value: unknown): CodexResult {
  if (!isRecord(value) || typeof value.ok !== "boolean") {
    return { ok: false, error: invalidResponseError };
  }
  if (value.ok) {
    return hasExactKeys(value, ["ok", "value"]) && isCodexSnapshot(value.value)
      ? { ok: true, value: value.value }
      : { ok: false, error: invalidResponseError };
  }
  return hasExactKeys(value, ["ok", "error"]) && isCodexError(value.error)
    ? { ok: false, error: value.error }
    : { ok: false, error: invalidResponseError };
}

export async function invokeCodexBridge(operation: () => Promise<unknown>): Promise<CodexResult> {
  try {
    return normalizeCodexResult(await operation());
  } catch {
    return { ok: false, error: bridgeFailureError };
  }
}

export function createUnavailableSnapshot(): CodexSnapshot {
  return {
    revision: 0,
    status: {
      state: "unavailable",
      projectName: "No Codex project",
      error: bridgeUnavailableError,
    },
    account: { requiresOpenaiAuth: false, type: "none", planType: null },
    models: [],
    threads: [],
    mcpServers: [],
    activeThread: null,
    activeTurn: null,
    timeline: [],
    streamTruncated: false,
    refreshedAt: null,
  };
}

export const codexClientErrors = Object.freeze({
  bridgeUnavailable: bridgeUnavailableError,
  invalidResponse: invalidResponseError,
});
