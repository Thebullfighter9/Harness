import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import path from "node:path";
import contract from "./codex-desktop-contract.cjs";

const { MAX_SNAPSHOT_BYTES, MAX_TIMELINE_ENTRIES, validateRequest, validateSnapshot } = contract;

const MAX_MODELS = 100;
const MAX_THREADS = 100;
const MAX_MCP_SERVERS = 100;
const MAX_MCP_TOOLS_PER_SERVER = 500;
const MAX_TOTAL_MCP_TOOLS = 500;
const MAX_EFFORTS_PER_MODEL = 16;
const MAX_SUBSCRIBERS = 64;
const MAX_TIMELINE_BODY_BYTES = 16 * 1024;
const STREAM_PUBLISH_INTERVAL_MS = 16;
const MAX_THREAD_CREATIONS_PER_MINUTE = 10;
const MAX_THREAD_CREATIONS_PER_SESSION = 25;
const THREAD_CREATION_WINDOW_MS = 60_000;
const MAX_CURSOR_LENGTH = 4_096;

const TOKEN_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const RAW_IDENTIFIER_PATTERN = /^[A-Za-z0-9_-]+$/u;

const SAFE_ERRORS = Object.freeze({
  CODEX_APP_SERVER_NOT_READY: Object.freeze({
    message: "Codex is not ready. Retry the connection, then try again.",
    retryable: true,
  }),
  CODEX_APP_SERVER_STOPPING: Object.freeze({
    message: "Codex is stopping. Wait for cleanup before retrying.",
    retryable: true,
  }),
  CODEX_APP_SERVER_REQUIRES_STOP: Object.freeze({
    message: "Codex must finish cleanup before it can restart.",
    retryable: true,
  }),
  CODEX_EXECUTABLE_NOT_FOUND: Object.freeze({
    message: "A supported, verified Codex executable is unavailable.",
    retryable: true,
  }),
  CODEX_EXECUTABLE_MISMATCH: Object.freeze({
    message: "The Codex executable does not match the reviewed protocol lock.",
    retryable: false,
  }),
  CODEX_MODEL_TOKEN_INVALID: Object.freeze({
    message: "The selected model is no longer available. Refresh the Codex state.",
    retryable: true,
  }),
  CODEX_EFFORT_TOKEN_INVALID: Object.freeze({
    message: "The selected reasoning effort is no longer available. Refresh the Codex state.",
    retryable: true,
  }),
  CODEX_THREAD_TOKEN_INVALID: Object.freeze({
    message: "The selected project thread is no longer available. Refresh the Codex state.",
    retryable: true,
  }),
  CODEX_ACTIVE_THREAD_REQUIRED: Object.freeze({
    message: "Create or open a project thread before sending a message.",
    retryable: false,
  }),
  CODEX_ACTIVE_TURN_REQUIRED: Object.freeze({
    message: "There is no active Codex turn to cancel.",
    retryable: false,
  }),
  CODEX_TURN_ALREADY_ACTIVE: Object.freeze({
    message: "Wait for or cancel the active Codex turn before starting another.",
    retryable: false,
  }),
  CODEX_OPERATION_IN_PROGRESS: Object.freeze({
    message: "Another Codex state-changing operation is already in progress.",
    retryable: true,
  }),
  CODEX_THREAD_CREATE_RATE_LIMITED: Object.freeze({
    message: "Too many project threads were created recently. Wait before creating another.",
    retryable: true,
  }),
  CODEX_THREAD_CREATE_LIMIT_REACHED: Object.freeze({
    message: "The bounded project-thread creation limit was reached for this app session.",
    retryable: false,
  }),
  CODEX_ARGUMENT_INVALID: Object.freeze({
    message: "The Codex request was rejected because its input was invalid.",
    retryable: false,
  }),
  CODEX_WORKING_DIRECTORY_DENIED: Object.freeze({
    message: "The Codex project scope did not match the configured application root.",
    retryable: false,
  }),
  CODEX_PROTOCOL_ERROR: Object.freeze({
    message: "Codex returned data outside the reviewed protocol contract.",
    retryable: false,
  }),
  CODEX_APP_SERVER_CRASHED: Object.freeze({
    message: "Codex stopped unexpectedly. Retry the connection after cleanup.",
    retryable: true,
  }),
  CODEX_OPERATION_FAILED: Object.freeze({
    message: "The Codex operation failed without exposing internal details.",
    retryable: true,
  }),
});

const AVAILABILITY_ERROR_CODES = new Set([
  "CODEX_EXECUTABLE_ENVIRONMENT_MISSING",
  "CODEX_EXECUTABLE_NOT_FOUND",
  "CODEX_EXECUTABLE_PATH_INVALID",
  "CODEX_EXECUTABLE_PLATFORM_UNSUPPORTED",
  "CODEX_EXECUTABLE_UNREADABLE",
  "CODEX_EXECUTABLE_WINDOWS_APPS_UNUSABLE",
]);

const EXECUTABLE_MISMATCH_CODES = new Set([
  "CODEX_EXECUTABLE_MISMATCH",
  "CODEX_PROTOCOL_LOCK_INVALID",
  "CODEX_PROTOCOL_LOCK_UNREADABLE",
  "CODEX_PROTOCOL_PLATFORM_MISMATCH",
  "CODEX_PROTOCOL_VERSION_MISMATCH",
]);

const PROTOCOL_ERROR_CODES = new Set([
  "CODEX_DIAGNOSTIC_STREAM_FAILED",
  "CODEX_PROTOCOL_ERROR",
  "CODEX_PROTOCOL_INPUT_FAILED",
  "CODEX_PROTOCOL_MESSAGE_TOO_LARGE",
  "CODEX_PROTOCOL_OUTPUT_FAILED",
  "CODEX_PROTOCOL_SAFETY_MISMATCH",
]);

const APPROVAL_TITLES = Object.freeze({
  "item/commandExecution/requestApproval": "Command approval automatically declined",
  "item/fileChange/requestApproval": "File-change approval automatically declined",
  "item/permissions/requestApproval": "Permission request automatically declined",
  "mcpServer/elicitation/request": "MCP request automatically declined",
  applyPatchApproval: "File-change approval automatically declined",
  execCommandApproval: "Command approval automatically declined",
});

const EFFORT_LABELS = Object.freeze({
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Maximum",
});

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function utf8Length(value) {
  return Buffer.byteLength(value, "utf8");
}

function clipText(value, maximumCharacters, maximumBytes = Number.MAX_SAFE_INTEGER) {
  let output = "";
  let bytes = 0;
  let truncated = false;
  for (const character of String(value).replaceAll("\0", "\uFFFD")) {
    const characterBytes = utf8Length(character);
    if (
      output.length + character.length > maximumCharacters ||
      bytes + characterBytes > maximumBytes
    ) {
      truncated = true;
      break;
    }
    output += character;
    bytes += characterBytes;
  }
  return { text: output, truncated };
}

function boundedProtocolText(value, _label, maximum, { empty = false, nullable = false } = {}) {
  if (nullable && value === null) return null;
  if (typeof value !== "string" || (!empty && value.length === 0)) {
    throw safeFailure("CODEX_PROTOCOL_ERROR");
  }
  const clipped = clipText(value, maximum);
  if (!empty && clipped.text.length === 0) throw safeFailure("CODEX_PROTOCOL_ERROR");
  return clipped.text;
}

function boundedConfigurationText(value, maximum) {
  if (typeof value !== "string" || value.trim().length === 0 || value.includes("\0")) {
    throw new TypeError("A bounded project display name is required.");
  }
  const clipped = clipText(value.trim(), maximum);
  if (clipped.truncated) throw new TypeError("The project display name is too long.");
  return clipped.text;
}

function rawIdentifier(value) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 256 ||
    !RAW_IDENTIFIER_PATTERN.test(value)
  ) {
    throw safeFailure("CODEX_PROTOCOL_ERROR");
  }
  return value;
}

function rawModelName(value) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 128 ||
    value.includes("\0")
  ) {
    throw safeFailure("CODEX_PROTOCOL_ERROR");
  }
  return value;
}

function rawEffortName(value) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 32 ||
    value.includes("\0")
  ) {
    throw safeFailure("CODEX_PROTOCOL_ERROR");
  }
  return value;
}

function finiteProtocolNumber(value) {
  if (!Number.isFinite(value)) throw safeFailure("CODEX_PROTOCOL_ERROR");
  return value;
}

function epochMilliseconds(value) {
  const finite = finiteProtocolNumber(value);
  if (finite < 0) throw safeFailure("CODEX_PROTOCOL_ERROR");
  return finite < 100_000_000_000 ? finite * 1_000 : finite;
}

function safeFailure(code) {
  const definition = SAFE_ERRORS[code] ?? SAFE_ERRORS.CODEX_OPERATION_FAILED;
  const error = new Error(definition.message);
  error.name = "CodexUiError";
  error.code = SAFE_ERRORS[code] === undefined ? "CODEX_OPERATION_FAILED" : code;
  error.retryable = definition.retryable;
  return error;
}

function normalizeFailure(error, fallbackCode = "CODEX_OPERATION_FAILED") {
  const code = typeof error?.code === "string" ? error.code : undefined;
  if (code !== undefined && SAFE_ERRORS[code] !== undefined) return safeFailure(code);
  if (code !== undefined && AVAILABILITY_ERROR_CODES.has(code)) {
    return safeFailure("CODEX_EXECUTABLE_NOT_FOUND");
  }
  if (code !== undefined && EXECUTABLE_MISMATCH_CODES.has(code)) {
    return safeFailure("CODEX_EXECUTABLE_MISMATCH");
  }
  if (code !== undefined && PROTOCOL_ERROR_CODES.has(code)) {
    return safeFailure("CODEX_PROTOCOL_ERROR");
  }
  return safeFailure(fallbackCode);
}

function safeErrorRecord(error) {
  const normalized = normalizeFailure(error);
  return Object.freeze({
    code: normalized.code,
    message: normalized.message,
    retryable: normalized.retryable,
  });
}

function canonicalDirectory(projectRoot) {
  if (typeof projectRoot !== "string" || !path.isAbsolute(projectRoot)) {
    throw new TypeError("projectRoot must be an absolute existing directory.");
  }
  let canonical;
  try {
    canonical = realpathSync.native(projectRoot);
    if (!statSync(canonical).isDirectory()) throw new Error("not a directory");
  } catch {
    throw new TypeError("projectRoot must be an absolute existing directory.");
  }
  return canonical;
}

function requireSupervisor(supervisor) {
  const methods = [
    "on",
    "removeListener",
    "start",
    "stop",
    "readAccount",
    "listModels",
    "listThreads",
    "listMcpServers",
    "startThread",
    "resumeThread",
    "startTurn",
    "interruptTurn",
  ];
  if (!isObject(supervisor) || methods.some((method) => typeof supervisor[method] !== "function")) {
    throw new TypeError("CodexUiController requires a compatible main-process supervisor.");
  }
  return supervisor;
}

function supervisorState(supervisor) {
  const state = supervisor.diagnostics?.state;
  if (["starting", "ready", "crashed", "stopping", "stopped"].includes(state)) return state;
  return "unavailable";
}

function deepFreeze(value) {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function effortLabel(effort) {
  const known = EFFORT_LABELS[effort.toLowerCase()];
  if (known !== undefined) return known;
  const words = effort.replaceAll(/[_-]+/gu, " ").trim();
  const label = words.replace(/(^|\s)\S/gu, (character) => character.toUpperCase());
  const clipped = clipText(label || "Custom", 32);
  return clipped.text || "Custom";
}

function threadStatus(value) {
  const status = isObject(value) ? value.type : value;
  if (!["notLoaded", "idle", "active", "systemError"].includes(status)) {
    throw safeFailure("CODEX_PROTOCOL_ERROR");
  }
  return status;
}

function itemStatus(item, phase) {
  const allowed = new Set(["inProgress", "completed", "failed", "declined"]);
  if (allowed.has(item.status)) return item.status;
  return phase === "completed" ? "completed" : "inProgress";
}

function statusFromDiagnostics(supervisor) {
  const state = supervisorState(supervisor);
  return state === "unavailable" ? "unavailable" : state;
}

function validatedDirectRequest(operation, value) {
  try {
    return validateRequest(operation, value);
  } catch {
    throw safeFailure("CODEX_ARGUMENT_INVALID");
  }
}

function tokenValue(value, map, errorCode) {
  if (typeof value !== "string" || !TOKEN_PATTERN.test(value) || !map.has(value)) {
    throw safeFailure(errorCode);
  }
  return map.get(value);
}

export class CodexUiController {
  constructor({ supervisor, projectRoot, projectName }) {
    this.supervisor = requireSupervisor(supervisor);
    this.projectRoot = canonicalDirectory(projectRoot);
    this.projectName = boundedConfigurationText(projectName, 128);

    this.revision = 0;
    this.statusState = statusFromDiagnostics(supervisor);
    this.statusError = null;
    this.account = Object.freeze({ requiresOpenaiAuth: true, type: "none", planType: null });
    this.models = [];
    this.threads = [];
    this.mcpServers = [];
    this.activeThreadRawId = null;
    this.activeTurnRawId = null;
    this.activeTurnView = null;
    this.timeline = [];
    this.nextTimelineSequence = 1;
    this.streamTruncated = false;
    this.refreshedAt = null;
    this.disposed = false;
    this.refreshPromise = undefined;
    this.startPromise = undefined;
    this.turnStartPending = false;
    this.threadOperationPending = false;
    this.cancelPending = false;
    this.pendingPublishTimer = undefined;
    this.threadCreationTimestamps = [];
    this.threadCreationsThisSession = 0;

    this.modelRawByToken = new Map();
    this.modelTokenByRaw = new Map();
    this.effortRawByToken = new Map();
    this.effortTokenByKey = new Map();
    this.threadRawByToken = new Map();
    this.threadTokenByRaw = new Map();
    this.itemTimelineSequence = new Map();
    this.turnTimelineState = new Map();
    this.subscribers = new Set();

    this.onReady = () => {
      if (this.disposed) return;
      this.statusState = "ready";
      this.statusError = null;
      this.#publish();
    };
    this.onCrash = (error) => {
      if (this.disposed) return;
      const safe = normalizeFailure(error, "CODEX_APP_SERVER_CRASHED");
      this.statusState = "crashed";
      this.statusError = safeErrorRecord(safe);
      this.activeThreadRawId = null;
      if (this.activeTurnView?.status === "inProgress") {
        this.activeTurnView = Object.freeze({
          status: "failed",
          startedAt: this.activeTurnView.startedAt,
        });
      }
      this.activeTurnRawId = null;
      this.#appendTimeline({
        kind: "error",
        phase: "completed",
        title: "Codex connection lost",
        body: null,
        status: "failed",
        timestamp: Date.now(),
      });
      this.#publish();
    };
    this.onNotification = (event) => this.#handleNotification(event);
    this.onServerRequestAutoDeclined = (event) => this.#handleServerRequestAutoDeclined(event);

    this.supervisor.on("ready", this.onReady);
    this.supervisor.on("crash", this.onCrash);
    this.supervisor.on("notification", this.onNotification);
    this.supervisor.on("serverRequestAutoDeclined", this.onServerRequestAutoDeclined);
  }

  #assertUsable() {
    if (this.disposed) throw safeFailure("CODEX_APP_SERVER_NOT_READY");
  }

  #assertReady() {
    this.#assertUsable();
    if (supervisorState(this.supervisor) !== "ready") {
      throw safeFailure("CODEX_APP_SERVER_NOT_READY");
    }
  }

  #opaqueToken(tokenByRaw, rawByToken, raw) {
    const existing = tokenByRaw.get(raw);
    if (existing !== undefined) return existing;
    const issued = randomUUID();
    tokenByRaw.set(raw, issued);
    rawByToken.set(issued, raw);
    return issued;
  }

  #reconcileTokens(tokenByRaw, rawByToken, activeRawValues) {
    const active = new Set(activeRawValues);
    for (const [raw, token] of tokenByRaw) {
      if (active.has(raw)) continue;
      tokenByRaw.delete(raw);
      rawByToken.delete(token);
    }
  }

  getSnapshot() {
    this.#assertUsable();
    const activeThreadToken =
      this.activeThreadRawId === null
        ? undefined
        : this.threadTokenByRaw.get(this.activeThreadRawId);
    let truncated = this.streamTruncated;
    const candidate = {
      revision: this.revision,
      status: {
        state: this.statusState,
        projectName: this.projectName,
        error: this.statusError,
      },
      account: this.account,
      models: this.models.map((model) => ({
        ...model,
        efforts: model.efforts.map((effort) => ({ ...effort })),
      })),
      threads: this.threads.map((thread) => ({ ...thread })),
      mcpServers: this.mcpServers.map((server) => ({
        ...server,
        tools: server.tools.map((tool) => ({ ...tool })),
      })),
      activeThread:
        activeThreadToken === undefined || activeThreadToken === null
          ? null
          : { token: activeThreadToken },
      activeTurn: this.activeTurnView === null ? null : { ...this.activeTurnView },
      timeline: this.timeline.map((entry) => ({ ...entry })),
      streamTruncated: truncated,
      refreshedAt: this.refreshedAt,
    };

    while (utf8Length(JSON.stringify(candidate)) > MAX_SNAPSHOT_BYTES) {
      truncated = true;
      candidate.streamTruncated = true;
      if (candidate.timeline.length > 0) {
        candidate.timeline.shift();
        continue;
      }
      const serverWithTools = candidate.mcpServers.findLast((server) => server.tools.length > 0);
      if (serverWithTools !== undefined) {
        serverWithTools.tools.pop();
        serverWithTools.toolsTruncated = true;
        continue;
      }
      if (candidate.mcpServers.length > 0) {
        candidate.mcpServers.pop();
        continue;
      }
      if (candidate.models.length > 0) {
        candidate.models.pop();
        continue;
      }
      if (candidate.threads.length > 0) {
        candidate.threads.pop();
        continue;
      }
      throw safeFailure("CODEX_PROTOCOL_ERROR");
    }

    try {
      return deepFreeze(validateSnapshot(candidate));
    } catch (error) {
      throw normalizeFailure(error, "CODEX_PROTOCOL_ERROR");
    }
  }

  #publish() {
    if (this.disposed) return;
    if (this.pendingPublishTimer !== undefined) {
      clearTimeout(this.pendingPublishTimer);
      this.pendingPublishTimer = undefined;
    }
    this.revision += 1;
    const snapshot = this.getSnapshot();
    for (const listener of [...this.subscribers]) {
      try {
        listener(snapshot);
      } catch {
        this.subscribers.delete(listener);
      }
    }
  }

  #schedulePublish() {
    if (this.disposed || this.pendingPublishTimer !== undefined) return;
    this.pendingPublishTimer = setTimeout(() => {
      this.pendingPublishTimer = undefined;
      this.#publish();
    }, STREAM_PUBLISH_INTERVAL_MS);
    this.pendingPublishTimer.unref?.();
  }

  subscribe(listener) {
    this.#assertUsable();
    if (typeof listener !== "function" || this.subscribers.size >= MAX_SUBSCRIBERS) {
      throw safeFailure("CODEX_ARGUMENT_INVALID");
    }
    this.subscribers.add(listener);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      this.subscribers.delete(listener);
    };
  }

  async refresh() {
    this.#assertUsable();
    if (this.refreshPromise !== undefined) return this.refreshPromise;
    if (this.startPromise !== undefined) throw safeFailure("CODEX_OPERATION_IN_PROGRESS");
    this.#assertNoActiveTurn();
    this.#assertNoThreadOperation();
    const operation = this.#refreshInternal();
    this.refreshPromise = operation;
    try {
      return await operation;
    } finally {
      if (this.refreshPromise === operation) this.refreshPromise = undefined;
    }
  }

  async #refreshInternal() {
    this.#assertReady();
    let rollbackState;
    try {
      const [account, models, threads, mcpServers] = await Promise.all([
        this.supervisor.readAccount(),
        this.supervisor.listModels({ cursor: null, limit: MAX_MODELS, includeHidden: false }),
        this.supervisor.listThreads({
          cwd: this.projectRoot,
          cursor: null,
          limit: MAX_THREADS,
          archived: false,
        }),
        this.supervisor.listMcpServers({ cursor: null, limit: MAX_MCP_SERVERS, threadId: null }),
      ]);

      rollbackState = this.#captureRefreshState();
      this.account = this.#reduceAccount(account);
      this.models = this.#reduceModels(models);
      this.threads = this.#reduceThreads(threads);
      this.mcpServers = this.#reduceMcpServers(mcpServers);
      this.refreshedAt = Date.now();
      this.statusState = "ready";
      this.statusError = null;
      this.#publish();
      return this.getSnapshot();
    } catch (error) {
      if (rollbackState !== undefined) this.#restoreRefreshState(rollbackState);
      const safe = normalizeFailure(error);
      this.statusState = statusFromDiagnostics(this.supervisor);
      this.statusError = safeErrorRecord(safe);
      this.#publish();
      throw safe;
    }
  }

  async retryStart() {
    this.#assertUsable();
    if (this.startPromise !== undefined) return this.startPromise;
    this.#assertNoActiveTurn();
    this.#assertNoThreadOperation();
    if (this.refreshPromise !== undefined) throw safeFailure("CODEX_OPERATION_IN_PROGRESS");
    const operation = this.#retryStartInternal();
    this.startPromise = operation;
    try {
      return await operation;
    } finally {
      if (this.startPromise === operation) this.startPromise = undefined;
    }
  }

  async #retryStartInternal() {
    this.statusState = "starting";
    this.statusError = null;
    this.#publish();
    try {
      const state = supervisorState(this.supervisor);
      if (state === "crashed" || state === "stopping") await this.supervisor.stop();
      await this.supervisor.start();
      return await this.#refreshInternal();
    } catch (error) {
      const safe = normalizeFailure(error);
      this.statusState =
        safe.code === "CODEX_EXECUTABLE_NOT_FOUND" || safe.code === "CODEX_EXECUTABLE_MISMATCH"
          ? "unavailable"
          : statusFromDiagnostics(this.supervisor);
      this.statusError = safeErrorRecord(safe);
      this.#publish();
      throw safe;
    }
  }

  async createThread(request = {}) {
    const validated = validatedDirectRequest("createThread", request);
    this.#assertReady();
    this.#assertNoActiveTurn();
    this.#assertNoConnectionOperation();
    const model = this.#resolveModel(validated.modelToken);
    this.#beginThreadOperation();
    try {
      this.#consumeThreadCreationBudget();
      const response = await this.supervisor.startThread({
        cwd: this.projectRoot,
        ...(model === undefined ? {} : { model }),
        approvalPolicy: "never",
        sandbox: "read-only",
        ephemeral: false,
      });
      const thread = this.#reduceThreadResponse(response);
      this.#upsertThread(thread);
      this.#activateThread(thread.rawId);
      this.statusError = null;
      this.#publish();
      return this.getSnapshot();
    } catch (error) {
      throw this.#recordOperationFailure(error);
    } finally {
      this.threadOperationPending = false;
    }
  }

  async openThread(request) {
    const validated = validatedDirectRequest("openThread", request);
    this.#assertReady();
    this.#assertNoActiveTurn();
    this.#assertNoConnectionOperation();
    const threadId = tokenValue(
      validated.threadToken,
      this.threadRawByToken,
      "CODEX_THREAD_TOKEN_INVALID",
    );
    const model = this.#resolveModel(validated.modelToken);
    this.#beginThreadOperation();
    try {
      const response = await this.supervisor.resumeThread({
        threadId,
        cwd: this.projectRoot,
        ...(model === undefined ? {} : { model }),
        approvalPolicy: "never",
        sandbox: "read-only",
      });
      const thread = this.#reduceThreadResponse(response, threadId);
      this.#upsertThread(thread);
      this.#activateThread(threadId);
      this.statusError = null;
      this.#publish();
      return this.getSnapshot();
    } catch (error) {
      throw this.#recordOperationFailure(error);
    } finally {
      this.threadOperationPending = false;
    }
  }

  async sendMessage(request) {
    const validated = validatedDirectRequest("sendMessage", request);
    this.#assertReady();
    if (this.activeThreadRawId === null) throw safeFailure("CODEX_ACTIVE_THREAD_REQUIRED");
    this.#assertNoActiveTurn();
    this.#assertNoThreadOperation();
    this.#assertNoConnectionOperation();
    let model = this.#resolveModel(validated.modelToken);
    const effortSelection = this.#resolveEffort(validated.effortToken, model);
    if (model === undefined && effortSelection !== undefined) model = effortSelection.model;
    const effort = effortSelection?.effort;
    const previousTerminalTurnRawId = this.activeTurnRawId;
    const previousTerminalTurnView = this.activeTurnView;
    if (this.activeTurnView !== null && this.activeTurnView.status !== "inProgress") {
      this.activeTurnRawId = null;
      this.activeTurnView = null;
    }
    this.turnStartPending = true;
    try {
      const response = await this.supervisor.startTurn({
        threadId: this.activeThreadRawId,
        cwd: this.projectRoot,
        text: validated.text,
        ...(model === undefined ? {} : { model }),
        ...(effort === undefined ? {} : { effort }),
        approvalPolicy: "never",
        networkAccess: false,
      });
      if (!isObject(response) || !isObject(response.turn)) {
        throw safeFailure("CODEX_PROTOCOL_ERROR");
      }
      const turnId = rawIdentifier(response.turn.id);
      const status = response.turn.status;
      if (!["inProgress", "completed", "interrupted", "failed"].includes(status)) {
        throw safeFailure("CODEX_PROTOCOL_ERROR");
      }
      if (this.activeTurnRawId !== null && this.activeTurnRawId !== turnId) {
        throw safeFailure("CODEX_PROTOCOL_ERROR");
      }
      this.activeTurnRawId = turnId;
      const startedAt = Number.isFinite(response.turn.startedAt)
        ? epochMilliseconds(response.turn.startedAt)
        : null;
      if (this.activeTurnView === null || this.activeTurnView.status === "inProgress") {
        this.activeTurnView = Object.freeze({ status, startedAt });
      }
      this.#ensureTurnStarted(turnId, startedAt);
      if (status !== "inProgress") this.#ensureTurnCompleted(turnId, status);
      this.statusError = null;
      this.#publish();
      return this.getSnapshot();
    } catch (error) {
      if (this.activeTurnRawId === null && this.activeTurnView === null) {
        this.activeTurnRawId = previousTerminalTurnRawId;
        this.activeTurnView = previousTerminalTurnView;
      }
      throw this.#recordOperationFailure(error);
    } finally {
      this.turnStartPending = false;
    }
  }

  async cancelActiveTurn() {
    this.#assertReady();
    if (
      this.activeThreadRawId === null ||
      this.activeTurnRawId === null ||
      this.activeTurnView?.status !== "inProgress"
    ) {
      throw safeFailure("CODEX_ACTIVE_TURN_REQUIRED");
    }
    if (this.cancelPending) throw safeFailure("CODEX_OPERATION_IN_PROGRESS");
    this.cancelPending = true;
    try {
      await this.supervisor.interruptTurn({
        threadId: this.activeThreadRawId,
        turnId: this.activeTurnRawId,
      });
      this.#appendTimeline({
        kind: "notice",
        phase: "updated",
        title: "Turn cancellation requested",
        body: null,
        status: "inProgress",
        timestamp: Date.now(),
      });
      this.statusError = null;
      this.#publish();
      return this.getSnapshot();
    } catch (error) {
      throw this.#recordOperationFailure(error);
    } finally {
      this.cancelPending = false;
    }
  }

  #assertNoActiveTurn() {
    if (this.cancelPending) throw safeFailure("CODEX_OPERATION_IN_PROGRESS");
    if (this.turnStartPending || this.activeTurnView?.status === "inProgress") {
      throw safeFailure("CODEX_TURN_ALREADY_ACTIVE");
    }
  }

  #assertNoThreadOperation() {
    if (this.threadOperationPending) throw safeFailure("CODEX_OPERATION_IN_PROGRESS");
  }

  #assertNoConnectionOperation() {
    if (this.refreshPromise !== undefined || this.startPromise !== undefined) {
      throw safeFailure("CODEX_OPERATION_IN_PROGRESS");
    }
  }

  #beginThreadOperation() {
    this.#assertNoThreadOperation();
    this.threadOperationPending = true;
  }

  #consumeThreadCreationBudget() {
    if (this.threadCreationsThisSession >= MAX_THREAD_CREATIONS_PER_SESSION) {
      throw safeFailure("CODEX_THREAD_CREATE_LIMIT_REACHED");
    }
    const cutoff = Date.now() - THREAD_CREATION_WINDOW_MS;
    this.threadCreationTimestamps = this.threadCreationTimestamps.filter(
      (timestamp) => timestamp > cutoff,
    );
    if (this.threadCreationTimestamps.length >= MAX_THREAD_CREATIONS_PER_MINUTE) {
      throw safeFailure("CODEX_THREAD_CREATE_RATE_LIMITED");
    }
    this.threadCreationTimestamps.push(Date.now());
    this.threadCreationsThisSession += 1;
  }

  #captureRefreshState() {
    return {
      revision: this.revision,
      account: this.account,
      models: this.models,
      threads: this.threads,
      mcpServers: this.mcpServers,
      activeThreadRawId: this.activeThreadRawId,
      activeTurnRawId: this.activeTurnRawId,
      activeTurnView: this.activeTurnView,
      timeline: this.timeline.map((entry) => ({ ...entry })),
      nextTimelineSequence: this.nextTimelineSequence,
      streamTruncated: this.streamTruncated,
      refreshedAt: this.refreshedAt,
      modelRawByToken: new Map(this.modelRawByToken),
      modelTokenByRaw: new Map(this.modelTokenByRaw),
      effortRawByToken: new Map(this.effortRawByToken),
      effortTokenByKey: new Map(this.effortTokenByKey),
      threadRawByToken: new Map(this.threadRawByToken),
      threadTokenByRaw: new Map(this.threadTokenByRaw),
      itemTimelineSequence: new Map(this.itemTimelineSequence),
      turnTimelineState: new Map(
        [...this.turnTimelineState].map(([key, value]) => [key, { ...value }]),
      ),
    };
  }

  #restoreRefreshState(state) {
    this.revision = state.revision;
    this.account = state.account;
    this.models = state.models;
    this.threads = state.threads;
    this.mcpServers = state.mcpServers;
    this.activeThreadRawId = state.activeThreadRawId;
    this.activeTurnRawId = state.activeTurnRawId;
    this.activeTurnView = state.activeTurnView;
    this.timeline = state.timeline;
    this.nextTimelineSequence = state.nextTimelineSequence;
    this.streamTruncated = state.streamTruncated;
    this.refreshedAt = state.refreshedAt;
    this.modelRawByToken = state.modelRawByToken;
    this.modelTokenByRaw = state.modelTokenByRaw;
    this.effortRawByToken = state.effortRawByToken;
    this.effortTokenByKey = state.effortTokenByKey;
    this.threadRawByToken = state.threadRawByToken;
    this.threadTokenByRaw = state.threadTokenByRaw;
    this.itemTimelineSequence = state.itemTimelineSequence;
    this.turnTimelineState = state.turnTimelineState;
  }

  #resolveModel(modelToken) {
    if (modelToken === undefined) return undefined;
    return tokenValue(modelToken, this.modelRawByToken, "CODEX_MODEL_TOKEN_INVALID");
  }

  #resolveEffort(effortToken, model) {
    if (effortToken === undefined) return undefined;
    const selection = tokenValue(effortToken, this.effortRawByToken, "CODEX_EFFORT_TOKEN_INVALID");
    if (model !== undefined && selection.model !== model) {
      throw safeFailure("CODEX_EFFORT_TOKEN_INVALID");
    }
    return selection;
  }

  #recordOperationFailure(error) {
    const safe = normalizeFailure(error);
    this.statusError = safeErrorRecord(safe);
    this.#publish();
    return safe;
  }

  #reduceAccount(response) {
    if (!isObject(response) || typeof response.requiresOpenaiAuth !== "boolean") {
      throw safeFailure("CODEX_PROTOCOL_ERROR");
    }
    if (response.account === null) {
      return Object.freeze({
        requiresOpenaiAuth: response.requiresOpenaiAuth,
        type: "none",
        planType: null,
      });
    }
    if (!isObject(response.account)) throw safeFailure("CODEX_PROTOCOL_ERROR");
    const type = response.account.type;
    if (!["chatgpt", "apiKey", "amazonBedrock"].includes(type)) {
      throw safeFailure("CODEX_PROTOCOL_ERROR");
    }
    const planType =
      type === "chatgpt" && response.account.planType !== null
        ? boundedProtocolText(response.account.planType, "planType", 64, {
            empty: true,
            nullable: true,
          })
        : null;
    return Object.freeze({
      requiresOpenaiAuth: response.requiresOpenaiAuth,
      type,
      planType,
    });
  }

  #reduceModels(response) {
    if (!isObject(response) || !Array.isArray(response.data) || response.data.length > MAX_MODELS) {
      throw safeFailure("CODEX_PROTOCOL_ERROR");
    }
    const models = [];
    const activeModels = [];
    const activeEffortKeys = [];
    const seen = new Set();
    for (const value of response.data) {
      if (!isObject(value) || typeof value.isDefault !== "boolean") {
        throw safeFailure("CODEX_PROTOCOL_ERROR");
      }
      const raw = rawModelName(value.model);
      if (seen.has(raw)) throw safeFailure("CODEX_PROTOCOL_ERROR");
      seen.add(raw);
      activeModels.push(raw);
      const token = this.#opaqueToken(this.modelTokenByRaw, this.modelRawByToken, raw);
      if (
        !Array.isArray(value.supportedReasoningEfforts) ||
        value.supportedReasoningEfforts.length > MAX_EFFORTS_PER_MODEL
      ) {
        throw safeFailure("CODEX_PROTOCOL_ERROR");
      }
      const efforts = [];
      const effortLabels = new Map();
      const seenEfforts = new Set();
      for (const option of value.supportedReasoningEfforts) {
        if (!isObject(option)) throw safeFailure("CODEX_PROTOCOL_ERROR");
        const rawEffort = rawEffortName(option.reasoningEffort);
        if (seenEfforts.has(rawEffort)) throw safeFailure("CODEX_PROTOCOL_ERROR");
        seenEfforts.add(rawEffort);
        const key = JSON.stringify([raw, rawEffort]);
        activeEffortKeys.push(key);
        const effortToken = this.#opaqueToken(this.effortTokenByKey, this.effortRawByToken, key);
        this.effortRawByToken.set(effortToken, { model: raw, effort: rawEffort });
        const label = effortLabel(rawEffort);
        effortLabels.set(rawEffort, label);
        efforts.push({
          token: effortToken,
          label,
          description: boundedProtocolText(option.description, "description", 256, {
            empty: true,
          }),
        });
      }
      const rawDefault = rawEffortName(value.defaultReasoningEffort);
      models.push({
        token,
        displayName: boundedProtocolText(value.displayName, "displayName", 128),
        description: boundedProtocolText(value.description, "description", 512, { empty: true }),
        isDefault: value.isDefault,
        defaultEffort: effortLabels.get(rawDefault) ?? effortLabel(rawDefault),
        efforts,
      });
    }
    this.#reconcileTokens(this.modelTokenByRaw, this.modelRawByToken, activeModels);
    this.#reconcileTokens(this.effortTokenByKey, this.effortRawByToken, activeEffortKeys);
    return models;
  }

  #reduceThreads(response) {
    if (
      !isObject(response) ||
      !Array.isArray(response.data) ||
      response.data.length > MAX_THREADS ||
      (response.nextCursor !== null &&
        (typeof response.nextCursor !== "string" || response.nextCursor.length > MAX_CURSOR_LENGTH))
    ) {
      throw safeFailure("CODEX_PROTOCOL_ERROR");
    }
    const preservedActiveThread =
      this.activeThreadRawId === null
        ? undefined
        : this.threads.find(
            (thread) => this.threadRawByToken.get(thread.token) === this.activeThreadRawId,
          );
    const threads = [];
    const activeThreads = [];
    const seen = new Set();
    for (const value of response.data) {
      const reduced = this.#reduceThread(value);
      if (seen.has(reduced.rawId)) throw safeFailure("CODEX_PROTOCOL_ERROR");
      seen.add(reduced.rawId);
      activeThreads.push(reduced.rawId);
      threads.push(reduced.view);
    }
    if (
      this.activeThreadRawId !== null &&
      !seen.has(this.activeThreadRawId) &&
      response.nextCursor !== null &&
      preservedActiveThread !== undefined
    ) {
      threads.unshift(preservedActiveThread);
      activeThreads.unshift(this.activeThreadRawId);
      if (threads.length > MAX_THREADS) {
        threads.pop();
        activeThreads.pop();
      }
    }
    this.#reconcileTokens(this.threadTokenByRaw, this.threadRawByToken, activeThreads);
    if (this.activeThreadRawId !== null && !this.threadTokenByRaw.has(this.activeThreadRawId)) {
      this.activeThreadRawId = null;
      this.activeTurnRawId = null;
      this.activeTurnView = null;
      this.#resetTimeline();
    }
    return threads;
  }

  #reduceThread(value) {
    if (!isObject(value) || typeof value.ephemeral !== "boolean") {
      throw safeFailure("CODEX_PROTOCOL_ERROR");
    }
    const rawId = rawIdentifier(value.id);
    return {
      rawId,
      view: {
        token: this.#opaqueToken(this.threadTokenByRaw, this.threadRawByToken, rawId),
        status: threadStatus(value.status),
        createdAt: epochMilliseconds(value.createdAt),
        updatedAt: epochMilliseconds(value.updatedAt),
        ephemeral: value.ephemeral,
      },
    };
  }

  #reduceThreadResponse(response, expectedRawId) {
    if (!isObject(response) || !isObject(response.thread)) {
      throw safeFailure("CODEX_PROTOCOL_ERROR");
    }
    const reduced = this.#reduceThread(response.thread);
    if (expectedRawId !== undefined && reduced.rawId !== expectedRawId) {
      throw safeFailure("CODEX_PROTOCOL_ERROR");
    }
    return reduced;
  }

  #upsertThread(thread) {
    const existingIndex = this.threads.findIndex((value) => value.token === thread.view.token);
    if (existingIndex >= 0) this.threads[existingIndex] = thread.view;
    else this.threads = [thread.view, ...this.threads].slice(0, MAX_THREADS);
    const activeRawIds = this.threads.map((value) => this.threadRawByToken.get(value.token));
    this.#reconcileTokens(this.threadTokenByRaw, this.threadRawByToken, activeRawIds);
  }

  #activateThread(rawId) {
    this.activeThreadRawId = rawId;
    this.activeTurnRawId = null;
    this.activeTurnView = null;
    this.#resetTimeline();
  }

  #reduceMcpServers(response) {
    if (
      !isObject(response) ||
      !Array.isArray(response.data) ||
      response.data.length > MAX_MCP_SERVERS
    ) {
      throw safeFailure("CODEX_PROTOCOL_ERROR");
    }
    const servers = [];
    let remainingTools = MAX_TOTAL_MCP_TOOLS;
    for (const value of response.data) {
      if (!isObject(value) || !isObject(value.tools)) {
        throw safeFailure("CODEX_PROTOCOL_ERROR");
      }
      const entries = Object.entries(value.tools);
      const allowedCount = Math.min(entries.length, MAX_MCP_TOOLS_PER_SERVER, remainingTools);
      const tools = entries.slice(0, allowedCount).map(([key, tool]) => {
        if (!isObject(tool)) throw safeFailure("CODEX_PROTOCOL_ERROR");
        const name = boundedProtocolText(tool.name ?? key, "tool.name", 256);
        const title =
          tool.title === undefined || tool.title === null
            ? null
            : boundedProtocolText(tool.title, "tool.title", 256, { empty: true });
        return { name, title };
      });
      remainingTools -= tools.length;
      const serverInfo = value.serverInfo;
      if (serverInfo !== null && !isObject(serverInfo)) {
        throw safeFailure("CODEX_PROTOCOL_ERROR");
      }
      const authStatus = ["unknown", "unsupported", "notLoggedIn", "bearerToken", "oAuth"].includes(
        value.authStatus,
      )
        ? value.authStatus
        : "unknown";
      const toolsTruncated = entries.length > tools.length;
      if (toolsTruncated) this.streamTruncated = true;
      servers.push({
        name: boundedProtocolText(value.name, "server.name", 256),
        title:
          serverInfo?.title === undefined || serverInfo.title === null
            ? null
            : boundedProtocolText(serverInfo.title, "server.title", 256, { empty: true }),
        version:
          serverInfo?.version === undefined || serverInfo.version === null
            ? null
            : boundedProtocolText(serverInfo.version, "server.version", 128, { empty: true }),
        authStatus,
        toolCount: Math.min(entries.length, 10_000),
        tools,
        toolsTruncated,
      });
    }
    return servers;
  }

  #resetTimeline() {
    this.timeline = [];
    this.nextTimelineSequence = 1;
    this.streamTruncated = false;
    this.itemTimelineSequence.clear();
    this.turnTimelineState.clear();
  }

  #appendTimeline({ kind, phase, title, body, status, timestamp }) {
    let bodyValue = null;
    if (body !== null) {
      const clipped = clipText(body, 65_536, MAX_TIMELINE_BODY_BYTES);
      bodyValue = clipped.text;
      if (clipped.truncated) this.streamTruncated = true;
    }
    const entry = {
      sequence: this.nextTimelineSequence,
      kind,
      phase,
      title,
      body: bodyValue,
      status,
      timestamp: Number.isFinite(timestamp) ? epochMilliseconds(timestamp) : Date.now(),
    };
    this.nextTimelineSequence += 1;
    this.timeline.push(entry);
    while (this.timeline.length > MAX_TIMELINE_ENTRIES) {
      const removed = this.timeline.shift();
      this.streamTruncated = true;
      for (const [key, sequence] of this.itemTimelineSequence) {
        if (sequence === removed.sequence) this.itemTimelineSequence.delete(key);
      }
      for (const [key, lifecycle] of this.turnTimelineState) {
        if (
          lifecycle.startedSequence === removed.sequence ||
          lifecycle.completedSequence === removed.sequence
        ) {
          this.turnTimelineState.delete(key);
        }
      }
    }
    return entry.sequence;
  }

  #updateTimeline(sequence, patch) {
    const index = this.timeline.findIndex((entry) => entry.sequence === sequence);
    if (index < 0) return false;
    const current = this.timeline[index];
    let body = patch.body === undefined ? current.body : patch.body;
    if (body !== null) {
      const clipped = clipText(body, 65_536, MAX_TIMELINE_BODY_BYTES);
      body = clipped.text;
      if (clipped.truncated) this.streamTruncated = true;
    }
    this.timeline[index] = { ...current, ...patch, body };
    return true;
  }

  #ensureTurnStarted(turnId, startedAt) {
    const current = this.turnTimelineState.get(turnId);
    if (current?.startedSequence !== undefined) return;
    const sequence = this.#appendTimeline({
      kind: "notice",
      phase: "started",
      title: "Turn started",
      body: null,
      status: "inProgress",
      timestamp: Number.isFinite(startedAt) ? epochMilliseconds(startedAt) : Date.now(),
    });
    this.turnTimelineState.set(turnId, { startedSequence: sequence });
  }

  #ensureTurnCompleted(turnId, status) {
    const current = this.turnTimelineState.get(turnId) ?? {};
    if (current.completedSequence !== undefined) return;
    const title =
      status === "completed"
        ? "Turn completed"
        : status === "interrupted"
          ? "Turn interrupted"
          : "Turn failed";
    const sequence = this.#appendTimeline({
      kind: status === "failed" ? "error" : "notice",
      phase: "completed",
      title,
      body: null,
      status,
      timestamp: Date.now(),
    });
    this.turnTimelineState.set(turnId, { ...current, completedSequence: sequence });
  }

  #matchesActiveTurn(params) {
    if (!isObject(params)) return false;
    const threadId = rawIdentifier(params.threadId);
    const turnId = rawIdentifier(params.turnId ?? params.turn?.id);
    return threadId === this.activeThreadRawId && turnId === this.activeTurnRawId;
  }

  #handleNotification(event) {
    if (this.disposed || !isObject(event) || typeof event.method !== "string") return;
    try {
      let changed = false;
      if (event.method === "turn/started") changed = this.#reduceTurnStarted(event.params);
      else if (event.method === "turn/completed") changed = this.#reduceTurnCompleted(event.params);
      else if (event.method === "item/agentMessage/delta") {
        changed = this.#reduceAgentMessageDelta(event.params);
      } else if (event.method === "item/started") {
        changed = this.#reduceItem(event.params, "started");
      } else if (event.method === "item/completed") {
        changed = this.#reduceItem(event.params, "completed");
      }
      if (changed) {
        if (event.method === "turn/started" || event.method === "turn/completed") this.#publish();
        else this.#schedulePublish();
      }
    } catch (error) {
      this.statusError = safeErrorRecord(normalizeFailure(error, "CODEX_PROTOCOL_ERROR"));
      this.#publish();
    }
  }

  #reduceTurnStarted(params) {
    if (!isObject(params) || !isObject(params.turn)) throw safeFailure("CODEX_PROTOCOL_ERROR");
    const threadId = rawIdentifier(params.threadId);
    const turnId = rawIdentifier(params.turn.id);
    if (threadId !== this.activeThreadRawId) return false;
    if (!this.turnStartPending && this.activeTurnRawId !== turnId) return false;
    if (this.activeTurnRawId !== null && this.activeTurnRawId !== turnId) return false;
    const startedAt = Number.isFinite(params.turn.startedAt)
      ? epochMilliseconds(params.turn.startedAt)
      : null;
    this.activeTurnRawId = turnId;
    this.activeTurnView = Object.freeze({ status: "inProgress", startedAt });
    this.#ensureTurnStarted(turnId, startedAt);
    return true;
  }

  #reduceTurnCompleted(params) {
    if (!isObject(params) || !isObject(params.turn)) throw safeFailure("CODEX_PROTOCOL_ERROR");
    const threadId = rawIdentifier(params.threadId);
    const turnId = rawIdentifier(params.turn.id);
    if (threadId !== this.activeThreadRawId || turnId !== this.activeTurnRawId) return false;
    const status = params.turn.status;
    if (!["completed", "interrupted", "failed"].includes(status)) {
      throw safeFailure("CODEX_PROTOCOL_ERROR");
    }
    const startedAt =
      this.activeTurnView?.startedAt ??
      (Number.isFinite(params.turn.startedAt) ? epochMilliseconds(params.turn.startedAt) : null);
    this.activeTurnView = Object.freeze({ status, startedAt });
    this.#ensureTurnCompleted(turnId, status);
    return true;
  }

  #reduceAgentMessageDelta(params) {
    if (!this.#matchesActiveTurn(params)) return false;
    if (typeof params.delta !== "string" || params.delta.length === 0) return false;
    const itemId = rawIdentifier(params.itemId);
    const existingSequence = this.itemTimelineSequence.get(itemId);
    if (existingSequence === undefined) {
      const sequence = this.#appendTimeline({
        kind: "agent-message",
        phase: "updated",
        title: "Codex response",
        body: params.delta,
        status: "streaming",
        timestamp: Date.now(),
      });
      this.itemTimelineSequence.set(itemId, sequence);
      return true;
    }
    const existing = this.timeline.find((entry) => entry.sequence === existingSequence);
    if (existing === undefined) return false;
    return this.#updateTimeline(existingSequence, {
      body: `${existing.body ?? ""}${params.delta}`,
      phase: "updated",
      status: "streaming",
      timestamp: Date.now(),
    });
  }

  #reduceItem(params, phase) {
    if (!this.#matchesActiveTurn(params) || !isObject(params.item)) return false;
    const item = params.item;
    if (typeof item.type !== "string") throw safeFailure("CODEX_PROTOCOL_ERROR");
    if (!["agentMessage", "commandExecution", "fileChange", "mcpToolCall"].includes(item.type)) {
      return false;
    }
    const itemId = rawIdentifier(item.id);
    let sequence = this.itemTimelineSequence.get(itemId);
    if (item.type === "agentMessage") {
      if (phase !== "completed") return false;
      if (sequence === undefined) {
        sequence = this.#appendTimeline({
          kind: "agent-message",
          phase: "completed",
          title: "Codex response",
          body: null,
          status: "completed",
          timestamp: Number.isFinite(params.completedAtMs) ? params.completedAtMs : Date.now(),
        });
        this.itemTimelineSequence.set(itemId, sequence);
        return true;
      }
      return this.#updateTimeline(sequence, {
        phase: "completed",
        status: "completed",
        timestamp: Number.isFinite(params.completedAtMs) ? params.completedAtMs : Date.now(),
      });
    }

    const presentation = {
      commandExecution: { kind: "command", title: "Command execution" },
      fileChange: { kind: "file-change", title: "File change" },
      mcpToolCall: { kind: "mcp", title: "MCP tool call" },
    }[item.type];
    const timestamp = Number.isFinite(
      phase === "completed" ? params.completedAtMs : params.startedAtMs,
    )
      ? phase === "completed"
        ? params.completedAtMs
        : params.startedAtMs
      : Date.now();
    if (sequence === undefined) {
      sequence = this.#appendTimeline({
        ...presentation,
        phase,
        body: null,
        status: itemStatus(item, phase),
        timestamp,
      });
      this.itemTimelineSequence.set(itemId, sequence);
      return true;
    }
    return this.#updateTimeline(sequence, {
      phase,
      status: itemStatus(item, phase),
      timestamp,
    });
  }

  #handleServerRequestAutoDeclined(event) {
    if (this.disposed || !isObject(event)) return;
    try {
      if (!Object.hasOwn(APPROVAL_TITLES, event.method)) return;
      if (!this.#matchesActiveTurn(event.params)) return;
      const title = APPROVAL_TITLES[event.method];
      this.#appendTimeline({
        kind: "approval",
        phase: "completed",
        title,
        body: null,
        status: "declined",
        timestamp: Date.now(),
      });
      this.#schedulePublish();
    } catch (error) {
      this.statusError = safeErrorRecord(normalizeFailure(error, "CODEX_PROTOCOL_ERROR"));
      this.#publish();
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.supervisor.removeListener("ready", this.onReady);
    this.supervisor.removeListener("crash", this.onCrash);
    this.supervisor.removeListener("notification", this.onNotification);
    this.supervisor.removeListener("serverRequestAutoDeclined", this.onServerRequestAutoDeclined);
    this.subscribers.clear();
    this.modelRawByToken.clear();
    this.modelTokenByRaw.clear();
    this.effortRawByToken.clear();
    this.effortTokenByKey.clear();
    this.threadRawByToken.clear();
    this.threadTokenByRaw.clear();
    this.itemTimelineSequence.clear();
    this.turnTimelineState.clear();
    if (this.pendingPublishTimer !== undefined) {
      clearTimeout(this.pendingPublishTimer);
      this.pendingPublishTimer = undefined;
    }
    this.threadCreationTimestamps = [];
    this.threadCreationsThisSession = 0;
    this.timeline = [];
    this.activeThreadRawId = null;
    this.activeTurnRawId = null;
    this.activeTurnView = null;
  }
}
