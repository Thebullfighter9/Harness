"use strict";

const MAX_PROMPT_CHARACTERS = 32_768;
const MAX_PROMPT_BYTES = 65_536;
const MAX_SNAPSHOT_BYTES = 524_288;
const MAX_TIMELINE_ENTRIES = 200;
const TOKEN_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/u;

const CHANNELS = Object.freeze({
  getSnapshot: "rbx-control:codex:get-snapshot",
  refresh: "rbx-control:codex:refresh",
  retryStart: "rbx-control:codex:retry-start",
  createThread: "rbx-control:codex:create-thread",
  openThread: "rbx-control:codex:open-thread",
  sendMessage: "rbx-control:codex:send-message",
  cancelActiveTurn: "rbx-control:codex:cancel-active-turn",
  snapshot: "rbx-control:codex:snapshot",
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

function boundedText(value, label, maximum, { empty = false } = {}) {
  if (typeof value !== "string" || (!empty && value.length === 0) || value.length > maximum) {
    fail(`${label} must be a bounded string.`);
  }
  if (value.includes("\0")) fail(`${label} contains a forbidden null character.`);
  if (/[\uD800-\uDFFF]/u.test(value.normalize("NFC"))) {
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
  }
  return value;
}

function nullableText(value, label, maximum) {
  if (value === null) return null;
  return boundedText(value, label, maximum, { empty: true });
}

function token(value, label) {
  if (typeof value !== "string" || !TOKEN_PATTERN.test(value)) {
    fail(`${label} must be a main-issued opaque token.`);
  }
  return value;
}

function optionalToken(value, label) {
  return value === undefined ? undefined : token(value, label);
}

function finiteNumber(value, label, { nullable = false } = {}) {
  if (nullable && value === null) return null;
  if (!Number.isFinite(value)) fail(`${label} must be a finite number.`);
  return value;
}

function integer(value, label, minimum = 0, maximum = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    fail(`${label} must be a bounded integer.`);
  }
  return value;
}

function boolean(value, label) {
  if (typeof value !== "boolean") fail(`${label} must be boolean.`);
  return value;
}

function enumeration(value, values, label) {
  if (!values.includes(value)) fail(`${label} is unsupported.`);
  return value;
}

function boundedArray(value, label, maximum, validator) {
  if (!Array.isArray(value) || value.length > maximum) {
    fail(`${label} must be a bounded array.`);
  }
  return value.map((item, index) => validator(item, `${label}[${index}]`));
}

function validatePrompt(value) {
  const text = boundedText(value, "text", MAX_PROMPT_CHARACTERS);
  if (text.trim().length === 0 || utf8Length(text) > MAX_PROMPT_BYTES) {
    fail("text must contain a non-whitespace prompt within the byte limit.");
  }
  return text;
}

function validateRequest(operation, input) {
  if (!OPERATIONS.includes(operation)) fail("Unknown Codex desktop operation.");
  if (["getSnapshot", "refresh", "retryStart", "cancelActiveTurn"].includes(operation)) {
    if (input !== undefined) fail(`${operation} does not accept arguments.`);
    return undefined;
  }

  if (operation === "createThread") {
    const value = objectWithOptionalKeys(input, ["modelToken"], "createThread request");
    const modelToken = optionalToken(value.modelToken, "modelToken");
    return modelToken === undefined ? {} : { modelToken };
  }

  if (operation === "openThread") {
    const value = objectWithOptionalKeys(
      input,
      ["threadToken", "modelToken"],
      "openThread request",
    );
    const result = { threadToken: token(value.threadToken, "threadToken") };
    const modelToken = optionalToken(value.modelToken, "modelToken");
    return modelToken === undefined ? result : { ...result, modelToken };
  }

  const value = objectWithOptionalKeys(
    input,
    ["text", "modelToken", "effortToken"],
    "sendMessage request",
  );
  const result = { text: validatePrompt(value.text) };
  const modelToken = optionalToken(value.modelToken, "modelToken");
  const effortToken = optionalToken(value.effortToken, "effortToken");
  return {
    ...result,
    ...(modelToken === undefined ? {} : { modelToken }),
    ...(effortToken === undefined ? {} : { effortToken }),
  };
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

function validateStatus(value, label = "status") {
  const status = exactObject(value, ["state", "projectName", "error"], label);
  return {
    state: enumeration(
      status.state,
      ["unavailable", "starting", "ready", "crashed", "stopping", "stopped"],
      `${label}.state`,
    ),
    projectName: boundedText(status.projectName, `${label}.projectName`, 128),
    error: status.error === null ? null : validateError(status.error, `${label}.error`),
  };
}

function validateAccount(value, label = "account") {
  const account = exactObject(value, ["requiresOpenaiAuth", "type", "planType"], label);
  return {
    requiresOpenaiAuth: boolean(account.requiresOpenaiAuth, `${label}.requiresOpenaiAuth`),
    type: enumeration(
      account.type,
      ["none", "chatgpt", "apiKey", "amazonBedrock"],
      `${label}.type`,
    ),
    planType: nullableText(account.planType, `${label}.planType`, 64),
  };
}

function validateEffort(value, label) {
  const effort = exactObject(value, ["token", "label", "description"], label);
  return {
    token: token(effort.token, `${label}.token`),
    label: boundedText(effort.label, `${label}.label`, 32),
    description: boundedText(effort.description, `${label}.description`, 256, { empty: true }),
  };
}

function validateModel(value, label) {
  const model = exactObject(
    value,
    ["token", "displayName", "description", "isDefault", "defaultEffort", "efforts"],
    label,
  );
  return {
    token: token(model.token, `${label}.token`),
    displayName: boundedText(model.displayName, `${label}.displayName`, 128),
    description: boundedText(model.description, `${label}.description`, 512, { empty: true }),
    isDefault: boolean(model.isDefault, `${label}.isDefault`),
    defaultEffort: boundedText(model.defaultEffort, `${label}.defaultEffort`, 32),
    efforts: boundedArray(model.efforts, `${label}.efforts`, 16, validateEffort),
  };
}

function validateThread(value, label) {
  const thread = exactObject(
    value,
    ["token", "status", "createdAt", "updatedAt", "ephemeral"],
    label,
  );
  return {
    token: token(thread.token, `${label}.token`),
    status: enumeration(
      thread.status,
      ["notLoaded", "idle", "active", "systemError"],
      `${label}.status`,
    ),
    createdAt: finiteNumber(thread.createdAt, `${label}.createdAt`),
    updatedAt: finiteNumber(thread.updatedAt, `${label}.updatedAt`),
    ephemeral: boolean(thread.ephemeral, `${label}.ephemeral`),
  };
}

function validateMcpTool(value, label) {
  const tool = exactObject(value, ["name", "title"], label);
  return {
    name: boundedText(tool.name, `${label}.name`, 256),
    title: nullableText(tool.title, `${label}.title`, 256),
  };
}

function validateMcpServer(value, label) {
  const server = exactObject(
    value,
    ["name", "title", "version", "authStatus", "toolCount", "tools", "toolsTruncated"],
    label,
  );
  return {
    name: boundedText(server.name, `${label}.name`, 256),
    title: nullableText(server.title, `${label}.title`, 256),
    version: nullableText(server.version, `${label}.version`, 128),
    authStatus: enumeration(
      server.authStatus,
      ["unknown", "unsupported", "notLoggedIn", "bearerToken", "oAuth"],
      `${label}.authStatus`,
    ),
    toolCount: integer(server.toolCount, `${label}.toolCount`, 0, 10_000),
    tools: boundedArray(server.tools, `${label}.tools`, 500, validateMcpTool),
    toolsTruncated: boolean(server.toolsTruncated, `${label}.toolsTruncated`),
  };
}

function validateActiveThread(value, label) {
  if (value === null) return null;
  const activeThread = exactObject(value, ["token"], label);
  return { token: token(activeThread.token, `${label}.token`) };
}

function validateActiveTurn(value, label) {
  if (value === null) return null;
  const turn = exactObject(value, ["status", "startedAt"], label);
  return {
    status: enumeration(
      turn.status,
      ["inProgress", "completed", "interrupted", "failed"],
      `${label}.status`,
    ),
    startedAt: finiteNumber(turn.startedAt, `${label}.startedAt`, { nullable: true }),
  };
}

function validateTimelineEntry(value, label) {
  const entry = exactObject(
    value,
    ["sequence", "kind", "phase", "title", "body", "status", "timestamp"],
    label,
  );
  return {
    sequence: integer(entry.sequence, `${label}.sequence`, 1),
    kind: enumeration(
      entry.kind,
      ["agent-message", "item", "command", "file-change", "mcp", "approval", "error", "notice"],
      `${label}.kind`,
    ),
    phase: enumeration(entry.phase, ["started", "updated", "completed"], `${label}.phase`),
    title: boundedText(entry.title, `${label}.title`, 256),
    body: nullableText(entry.body, `${label}.body`, 65_536),
    status: nullableText(entry.status, `${label}.status`, 64),
    timestamp: finiteNumber(entry.timestamp, `${label}.timestamp`),
  };
}

function validateSnapshot(value) {
  const snapshot = exactObject(
    value,
    [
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
    ],
    "snapshot",
  );
  const result = {
    revision: integer(snapshot.revision, "snapshot.revision", 0),
    status: validateStatus(snapshot.status, "snapshot.status"),
    account: validateAccount(snapshot.account, "snapshot.account"),
    models: boundedArray(snapshot.models, "snapshot.models", 100, validateModel),
    threads: boundedArray(snapshot.threads, "snapshot.threads", 100, validateThread),
    mcpServers: boundedArray(snapshot.mcpServers, "snapshot.mcpServers", 100, validateMcpServer),
    activeThread: validateActiveThread(snapshot.activeThread, "snapshot.activeThread"),
    activeTurn: validateActiveTurn(snapshot.activeTurn, "snapshot.activeTurn"),
    timeline: boundedArray(
      snapshot.timeline,
      "snapshot.timeline",
      MAX_TIMELINE_ENTRIES,
      validateTimelineEntry,
    ),
    streamTruncated: boolean(snapshot.streamTruncated, "snapshot.streamTruncated"),
    refreshedAt: finiteNumber(snapshot.refreshedAt, "snapshot.refreshedAt", { nullable: true }),
  };
  if (utf8Length(JSON.stringify(result)) > MAX_SNAPSHOT_BYTES) {
    fail("snapshot exceeds the renderer bridge byte limit.");
  }
  return result;
}

function validateResponse(operation, value) {
  if (!OPERATIONS.includes(operation)) fail("Unknown Codex desktop operation.");
  if (!isObject(value) || typeof value.ok !== "boolean") fail("IPC response is invalid.");
  if (value.ok) {
    exactObject(value, ["ok", "value"], "successful IPC response");
    return { ok: true, value: validateSnapshot(value.value) };
  }
  exactObject(value, ["ok", "error"], "failed IPC response");
  return { ok: false, error: validateError(value.error) };
}

module.exports = Object.freeze({
  CHANNELS,
  OPERATIONS,
  MAX_PROMPT_CHARACTERS,
  MAX_PROMPT_BYTES,
  MAX_SNAPSHOT_BYTES,
  MAX_TIMELINE_ENTRIES,
  validateRequest,
  validateResponse,
  validateSnapshot,
});
