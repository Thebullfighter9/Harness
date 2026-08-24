import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const CONTROL_HOST_PROTOCOL_VERSION = "1.1";
export const CONTROL_HOST_COMPATIBILITY_VERSION = "1.0";
export const CONTROL_HOST_SERVER_NAME = "roblox-control";
export const CONTROL_HOST_SERVER_VERSION = "0.1.0";
export const CONTROL_HOST_CLIENT_NAME = "rbx-control-desktop";
export const CONTROL_HOST_CLIENT_VERSION = "0.1.0";
export const CONTROL_HOST_LIMITS = Object.freeze({
  requestLineBytes: 65_536,
  responseLineBytes: 262_144,
  notificationLineBytes: 32_768,
  maxNestingDepth: 16,
  maxStringBytes: 4_096,
  maxArrayItems: 128,
  maxInFlightRequests: 1,
  requestTimeoutMs: 5_000,
  providerTimeoutMs: 3_000,
  refreshTimeoutMs: 15_000,
  activityCapacity: 200,
  activityPageSize: 50,
  maxProjects: 8,
  maxStudios: 16,
  maxWarnings: 32,
  stderrCaptureBytes: 65_536,
});

const PROTOCOL_SCHEMA_PATH = fileURLToPath(
  new URL("../protocol/rbx-control-host-v1.1.schema.json", import.meta.url),
);
const V1_METHODS = Object.freeze([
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
]);
const V1_1_METHODS = Object.freeze([
  ...V1_METHODS,
  "context/routes",
  "context/resolve",
  "context/search",
  "context/document/get",
  "context/entity/get",
  "context/source/status",
]);
const SUPPORTED_NOTIFICATIONS = Object.freeze([
  "host/statusChanged",
  "snapshot/updated",
  "refresh/started",
  "refresh/progress",
  "refresh/completed",
  "activity/added",
  "provider/degraded",
  "provider/recovered",
]);
const IMPLEMENTED_CAPABILITIES = Object.freeze({
  "1.0": Object.freeze(["notifications", "cancellation", "read_only_observation"]),
  1.1: Object.freeze([
    "notifications",
    "cancellation",
    "read_only_observation",
    "context_read_only",
  ]),
});
const REQUIRED_CAPABILITIES = Object.freeze({
  "1.0": Object.freeze(["notifications", "cancellation"]),
  1.1: Object.freeze(["notifications", "cancellation", "context_read_only"]),
});
const MAX_TRACKED_SETTLED_RESPONSES = 128;
const MAX_JSON_NODES = 4_096;
const DELAYED_CANCELLABLE_TEST_SCENARIO = "delayed-cancellable";
const CONTROL_HOST_PATH_ENVIRONMENT_NAMES = Object.freeze([
  "RBX_CONTROL_WORKSPACE_ROOT",
  "RBX_CONTROL_TOOLS_ROOT",
  "RBX_CONTROL_PROJECT_ROOT",
  "RBX_CONTROL_DOCS_CACHE_ROOT",
]);
const MAX_CONTROL_HOST_PATH_BYTES = 4_096;

export class ControlHostError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = "ControlHostError";
    this.code = code;
  }
}

export class ControlHostRpcError extends ControlHostError {
  constructor(method, rpcCode, publicCode, retryable) {
    super(
      typeof publicCode === "string" ? publicCode : "RBX_HOST_REQUEST_FAILED",
      `RBX Control host rejected ${method}.`,
    );
    this.name = "ControlHostRpcError";
    this.method = method;
    this.rpcCode = rpcCode;
    this.retryable = retryable === true;
  }
}

function fail(code, message, options) {
  return new ControlHostError(code, message, options);
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function getEnvironmentValue(environment, name) {
  const key = Object.keys(environment).find(
    (candidate) => candidate.toLowerCase() === name.toLowerCase(),
  );
  return key === undefined ? undefined : environment[key];
}

function invalidControlHostPath(name) {
  throw fail(
    "RBX_HOST_CONFIGURATION_INVALID",
    `${name} must be a fully qualified local path without traversal or alternate-stream syntax.`,
  );
}

function containsControlCharacter(value) {
  return [...value].some((character) => {
    const codePoint = character.codePointAt(0);
    return codePoint <= 31 || codePoint === 127;
  });
}

function normalizeControlHostPath(value, name, platform) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.trim() !== value ||
    Buffer.byteLength(value, "utf8") > MAX_CONTROL_HOST_PATH_BYTES ||
    containsControlCharacter(value)
  ) {
    return invalidControlHostPath(name);
  }

  if (platform === "win32") {
    if (!/^[A-Za-z]:[\\/]/u.test(value) || value.slice(2).includes(":")) {
      return invalidControlHostPath(name);
    }
    const segments = value.slice(2).split(/[\\/]/u);
    if (segments.some((segment) => segment === "." || segment === "..")) {
      return invalidControlHostPath(name);
    }
    const normalized = path.win32.normalize(value);
    if (!/^[A-Za-z]:\\/u.test(normalized) || normalized.startsWith("\\\\")) {
      return invalidControlHostPath(name);
    }
    return normalized;
  }

  if (!path.posix.isAbsolute(value) || value.startsWith("//") || value.includes(":")) {
    return invalidControlHostPath(name);
  }
  const segments = value.split("/");
  if (segments.some((segment) => segment === "." || segment === "..")) {
    return invalidControlHostPath(name);
  }
  return path.posix.normalize(value);
}

function exactObject(value, keys, label) {
  if (!isObject(value)) throw fail("RBX_HOST_PROTOCOL_ERROR", `${label} must be an object.`);
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw fail("RBX_HOST_PROTOCOL_ERROR", `${label} contains unexpected or missing fields.`);
  }
  return value;
}

function exactOrderedStrings(value, expected, label) {
  if (
    !Array.isArray(value) ||
    value.length !== expected.length ||
    expected.some((item, index) => value[index] !== item)
  ) {
    throw fail("RBX_HOST_PROTOCOL_SCHEMA_INVALID", `${label} is not the reviewed ordered set.`);
  }
  return Object.freeze([...value]);
}

function methodsFor(protocolVersion) {
  if (protocolVersion === "1.0") return V1_METHODS;
  if (protocolVersion === "1.1") return V1_1_METHODS;
  throw fail("RBX_HOST_PROTOCOL_SCHEMA_INVALID", "The host protocol version is unsupported.");
}

function capabilitiesFor(protocolVersion) {
  const capabilities = IMPLEMENTED_CAPABILITIES[protocolVersion];
  if (capabilities === undefined) {
    throw fail("RBX_HOST_PROTOCOL_SCHEMA_INVALID", "The host protocol version is unsupported.");
  }
  return capabilities;
}

function objectWithRequiredKeys(value, keys, label) {
  if (!isObject(value)) throw fail("RBX_HOST_PROTOCOL_ERROR", `${label} must be an object.`);
  if (keys.some((key) => !Object.hasOwn(value, key))) {
    throw fail("RBX_HOST_PROTOCOL_ERROR", `${label} is missing a required field.`);
  }
  return value;
}

function boundedString(value, label, maximumBytes = CONTROL_HOST_LIMITS.maxStringBytes) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.includes("\0") ||
    Buffer.byteLength(value, "utf8") > maximumBytes
  ) {
    throw fail("RBX_HOST_PROTOCOL_ERROR", `${label} must be a bounded string.`);
  }
  return value;
}

function boundedToken(value, label) {
  const token = boundedString(value, label, 80);
  if (!/^[a-z]+_[a-f0-9]{16}$/u.test(token)) {
    throw fail("RBX_HOST_PROTOCOL_ERROR", `${label} is not a Host Protocol v1 token.`);
  }
  return token;
}

function positiveRequestId(value) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw fail("RBX_HOST_PROTOCOL_ERROR", "A protocol response contained an invalid request id.");
  }
  return value;
}

function finiteTimestamp(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw fail("RBX_HOST_PROTOCOL_ERROR", `${label} must be a finite timestamp.`);
  }
  return value;
}

function validateJsonBounds(value) {
  const stack = [{ value, depth: 1 }];
  let nodes = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    nodes += 1;
    if (nodes > MAX_JSON_NODES || current.depth > CONTROL_HOST_LIMITS.maxNestingDepth) {
      throw fail("RBX_HOST_PROTOCOL_ERROR", "A host message exceeds the structural bounds.");
    }
    if (typeof current.value === "string") {
      if (
        current.value.includes("\0") ||
        Buffer.byteLength(current.value, "utf8") > CONTROL_HOST_LIMITS.maxStringBytes
      ) {
        throw fail("RBX_HOST_PROTOCOL_ERROR", "A host message contains an oversized string.");
      }
      continue;
    }
    if (Array.isArray(current.value)) {
      if (current.value.length > CONTROL_HOST_LIMITS.maxArrayItems) {
        throw fail("RBX_HOST_PROTOCOL_ERROR", "A host message contains an oversized array.");
      }
      for (const child of current.value) stack.push({ value: child, depth: current.depth + 1 });
      continue;
    }
    if (isObject(current.value)) {
      const entries = Object.entries(current.value);
      if (entries.length > CONTROL_HOST_LIMITS.maxArrayItems) {
        throw fail("RBX_HOST_PROTOCOL_ERROR", "A host message contains too many object fields.");
      }
      for (const [key, child] of entries) {
        if (Buffer.byteLength(key, "utf8") > 128) {
          throw fail("RBX_HOST_PROTOCOL_ERROR", "A host message contains an oversized field name.");
        }
        stack.push({ value: child, depth: current.depth + 1 });
      }
    }
  }
}

function requestKey(id) {
  return String(positiveRequestId(id));
}

function fnv1a64(bytes) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return `fnv1a64:${hash.toString(16).padStart(16, "0")}`;
}

export async function loadControlHostProtocolDefinition(schemaPath = PROTOCOL_SCHEMA_PATH) {
  let bytes;
  let schema;
  try {
    bytes = await readFile(schemaPath);
    schema = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    throw fail(
      "RBX_HOST_PROTOCOL_SCHEMA_UNREADABLE",
      "The Host Protocol v1 schema is unavailable.",
      {
        cause: error,
      },
    );
  }
  if (!isObject(schema)) {
    throw fail("RBX_HOST_PROTOCOL_SCHEMA_INVALID", "The Host Protocol v1 schema is invalid.");
  }
  const protocolVersion = schema.properties?.protocolVersion?.const;
  const expectedMethods = methodsFor(protocolVersion);
  const expectedCapabilities = capabilitiesFor(protocolVersion);
  if (schema.properties?.transport?.const !== "jsonrpc-2.0-utf8-jsonl-stdio") {
    throw fail("RBX_HOST_PROTOCOL_SCHEMA_INVALID", "The host transport schema is invalid.");
  }
  exactOrderedStrings(schema.properties?.methods?.const, expectedMethods, "Host methods");
  exactOrderedStrings(
    schema.properties?.notifications?.const,
    SUPPORTED_NOTIFICATIONS,
    "Host notifications",
  );
  exactOrderedStrings(
    schema.$defs?.initializeResult?.properties?.implementedCapabilities?.const,
    expectedCapabilities,
    "Host capabilities",
  );
  return Object.freeze({
    protocolVersion,
    protocolFingerprint: fnv1a64(bytes),
    schemaPath,
  });
}

export async function resolveControlHostExecutable({
  explicitPath,
  applicationRoot,
  resourcesPath,
  isPackaged = false,
  platform = process.platform,
} = {}) {
  if (
    explicitPath !== undefined &&
    (typeof explicitPath !== "string" || !path.isAbsolute(explicitPath))
  ) {
    throw fail("RBX_HOST_EXECUTABLE_PATH_INVALID", "The explicit host executable path is invalid.");
  }
  const executableName = platform === "win32" ? "roblox-control.exe" : "roblox-control";
  let candidate = explicitPath;
  let source = "explicit";
  if (candidate === undefined) {
    if (isPackaged) {
      if (typeof resourcesPath !== "string" || !path.isAbsolute(resourcesPath)) {
        throw fail(
          "RBX_HOST_EXECUTABLE_PATH_INVALID",
          "The packaged resources path is unavailable.",
        );
      }
      candidate = path.join(resourcesPath, "bin", executableName);
      source = "packaged";
    } else {
      if (typeof applicationRoot !== "string" || !path.isAbsolute(applicationRoot)) {
        throw fail(
          "RBX_HOST_EXECUTABLE_PATH_INVALID",
          "The development application root is unavailable.",
        );
      }
      candidate = path.join(applicationRoot, "target", "release", executableName);
      source = "development";
    }
  }
  try {
    const canonical = await realpath(candidate);
    if (!(await stat(canonical)).isFile()) throw new Error("not a file");
    return Object.freeze({ path: canonical, source });
  } catch (error) {
    throw fail(
      "RBX_HOST_EXECUTABLE_NOT_FOUND",
      "The exact RBX Control host binary is unavailable.",
      {
        cause: error,
      },
    );
  }
}

export function createControlHostEnvironment(
  environment = process.env,
  { testScenario, platform = process.platform } = {},
) {
  if (testScenario !== undefined && testScenario !== DELAYED_CANCELLABLE_TEST_SCENARIO) {
    throw fail("RBX_HOST_CONFIGURATION_INVALID", "The host smoke scenario is unsupported.");
  }
  const result = { RUST_BACKTRACE: "0" };
  for (const name of ["SystemRoot", "WINDIR", "COMSPEC"]) {
    const value = getEnvironmentValue(environment, name);
    if (typeof value === "string" && value.length > 0 && !value.includes("\0"))
      result[name] = value;
  }
  for (const name of CONTROL_HOST_PATH_ENVIRONMENT_NAMES) {
    const value = getEnvironmentValue(environment, name);
    if (value === undefined || value === "") continue;
    result[name] = normalizeControlHostPath(value, name, platform);
  }
  if (testScenario !== undefined) result.RBX_CONTROL_HOST_TEST_SCENARIO = testScenario;
  return Object.freeze(result);
}

function waitForExit(child) {
  if (child.exitCode !== null) return Promise.resolve({ code: child.exitCode, signal: null });
  return new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
}

async function settlesWithin(promise, timeoutMs) {
  let timer;
  try {
    return await Promise.race([
      promise.then(() => true),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function terminateOwnedControlHostTree(
  child,
  {
    platform = process.platform,
    environment = process.env,
    spawnProcess = spawn,
    terminatorTimeoutMs = 2_000,
  } = {},
) {
  if (!child || !Number.isSafeInteger(child.pid) || child.pid < 1 || child.exitCode !== null)
    return;
  if (platform === "win32") {
    const systemRoot = getEnvironmentValue(environment, "SystemRoot");
    if (typeof systemRoot === "string" && path.isAbsolute(systemRoot)) {
      const taskkillCandidate = path.join(systemRoot, "System32", "taskkill.exe");
      try {
        const taskkill = await realpath(taskkillCandidate);
        if ((await stat(taskkill)).isFile()) {
          const terminator = spawnProcess(taskkill, ["/PID", String(child.pid), "/T", "/F"], {
            shell: false,
            windowsHide: true,
            stdio: "ignore",
          });
          const terminatorExit = waitForExit(terminator);
          const exited = await settlesWithin(terminatorExit, terminatorTimeoutMs);
          if (!exited && terminator.exitCode === null && !terminator.killed) {
            terminator.kill("SIGKILL");
            await settlesWithin(terminatorExit, terminatorTimeoutMs);
          }
        }
      } catch {
        // The exact child handle remains the safe fallback when taskkill is unavailable.
      }
    }
  }
  if (child.exitCode === null && !child.killed) child.kill("SIGKILL");
}

function validateLimits(value) {
  if (!isObject(value)) throw fail("RBX_HOST_PROTOCOL_ERROR", "Host limits are invalid.");
  const normalized = {};
  for (const [key, expected] of Object.entries(CONTROL_HOST_LIMITS)) {
    if (value[key] !== expected) {
      throw fail("RBX_HOST_PROTOCOL_INCOMPATIBLE", `Host limit ${key} is incompatible.`);
    }
    normalized[key] = expected;
  }
  return Object.freeze(normalized);
}

function validateInitialization(value, definition) {
  const response = objectWithRequiredKeys(
    value,
    [
      "protocolVersion",
      "protocolFingerprint",
      "serverName",
      "serverVersion",
      "sessionNonce",
      "implementedCapabilities",
      "limits",
      "initializedAtMs",
    ],
    "initialize response",
  );
  if (
    response.protocolVersion !== definition.protocolVersion ||
    response.protocolFingerprint !== definition.protocolFingerprint ||
    response.serverName !== CONTROL_HOST_SERVER_NAME ||
    response.serverVersion !== CONTROL_HOST_SERVER_VERSION
  ) {
    throw fail("RBX_HOST_PROTOCOL_INCOMPATIBLE", "The host identity or protocol is incompatible.");
  }
  boundedToken(response.sessionNonce, "initialize response.sessionNonce");
  const implementedCapabilities = capabilitiesFor(definition.protocolVersion);
  if (
    !Array.isArray(response.implementedCapabilities) ||
    response.implementedCapabilities.length !== implementedCapabilities.length ||
    implementedCapabilities.some(
      (capability, index) => response.implementedCapabilities[index] !== capability,
    )
  ) {
    throw fail("RBX_HOST_PROTOCOL_INCOMPATIBLE", "The host capability set is incompatible.");
  }
  finiteTimestamp(response.initializedAtMs, "initialize response.initializedAtMs");
  return Object.freeze({
    protocolVersion: response.protocolVersion,
    protocolFingerprint: response.protocolFingerprint,
    serverName: response.serverName,
    serverVersion: response.serverVersion,
    sessionNonce: response.sessionNonce,
    implementedCapabilities: Object.freeze([...response.implementedCapabilities]),
    limits: validateLimits(response.limits),
    initializedAtMs: response.initializedAtMs,
  });
}

function validateRpcError(value) {
  const rpcError = exactObject(value, ["code", "message", "data"], "JSON-RPC error");
  if (
    !Number.isSafeInteger(rpcError.code) ||
    rpcError.code < -32_768 ||
    rpcError.code > -32_000 ||
    typeof rpcError.message !== "string"
  ) {
    throw fail("RBX_HOST_PROTOCOL_ERROR", "The host returned an invalid JSON-RPC error.");
  }
  boundedString(rpcError.message, "JSON-RPC error.message", 512);
  const data = rpcError.data;
  if (!isObject(data)) throw fail("RBX_HOST_PROTOCOL_ERROR", "The host error data is invalid.");
  const allowed = new Set(["code", "category", "retryable", "publicDetails", "operationToken"]);
  if (Object.keys(data).some((key) => !allowed.has(key))) {
    throw fail("RBX_HOST_PROTOCOL_ERROR", "The host error data contains unexpected fields.");
  }
  if (
    typeof data.code !== "string" ||
    !/^RBX_[A-Z0-9_]+$/u.test(data.code) ||
    Buffer.byteLength(data.code, "utf8") > 64 ||
    typeof data.retryable !== "boolean"
  ) {
    throw fail("RBX_HOST_PROTOCOL_ERROR", "The host error data is invalid.");
  }
  boundedString(data.category, "JSON-RPC error.data.category", 64);
  if (data.operationToken !== undefined && data.operationToken !== null) {
    boundedToken(data.operationToken, "JSON-RPC error.data.operationToken");
  }
  if (data.publicDetails !== undefined) {
    if (!isObject(data.publicDetails) || Object.keys(data.publicDetails).length > 8) {
      throw fail("RBX_HOST_PROTOCOL_ERROR", "The host error public details are invalid.");
    }
  }
  return { rpcCode: rpcError.code, publicCode: data.code, retryable: data.retryable };
}

export class ControlHostSupervisor extends EventEmitter {
  constructor({
    executablePath,
    applicationRoot,
    resourcesPath,
    isPackaged = false,
    platform = process.platform,
    environment = process.env,
    schemaPath = PROTOCOL_SCHEMA_PATH,
    startupTimeoutMs = CONTROL_HOST_LIMITS.requestTimeoutMs,
    requestTimeoutMs = CONTROL_HOST_LIMITS.requestTimeoutMs,
    stopTimeoutMs = 3_000,
    spawnProcess = spawn,
    resolveExecutable = resolveControlHostExecutable,
    loadProtocolDefinition = loadControlHostProtocolDefinition,
    terminateProcessTree = terminateOwnedControlHostTree,
    testScenario,
  } = {}) {
    super();
    for (const [label, value] of Object.entries({
      startupTimeoutMs,
      requestTimeoutMs,
      stopTimeoutMs,
    })) {
      if (!Number.isSafeInteger(value) || value < 1 || value > 60_000) {
        throw fail(
          "RBX_HOST_CONFIGURATION_INVALID",
          `${label} must be a bounded positive integer.`,
        );
      }
    }
    this.executablePath = executablePath;
    this.applicationRoot = applicationRoot;
    this.resourcesPath = resourcesPath;
    this.isPackaged = isPackaged;
    this.platform = platform;
    this.environment = environment;
    this.schemaPath = schemaPath;
    this.startupTimeoutMs = startupTimeoutMs;
    this.requestTimeoutMs = requestTimeoutMs;
    this.stopTimeoutMs = stopTimeoutMs;
    this.spawnProcess = spawnProcess;
    this.resolveExecutable = resolveExecutable;
    this.loadProtocolDefinition = loadProtocolDefinition;
    this.terminateProcessTree = terminateProcessTree;
    if (testScenario !== undefined && testScenario !== DELAYED_CANCELLABLE_TEST_SCENARIO) {
      throw fail("RBX_HOST_CONFIGURATION_INVALID", "The host smoke scenario is unsupported.");
    }
    this.testScenario = testScenario;

    this.state = "idle";
    this.child = undefined;
    this.executableSource = undefined;
    this.definition = undefined;
    this.initialization = undefined;
    this.startPromise = undefined;
    this.stopPromise = undefined;
    this.exitPromise = undefined;
    this.resolveExit = undefined;
    this.nextRequestId = 1;
    this.pendingRequests = new Map();
    this.settledResponses = new Map();
    this.stdoutBuffer = Buffer.alloc(0);
    this.stderrBytes = 0;
    this.stderrDiscardedBytes = 0;
    this.inputBackpressured = false;
    this.lastNotificationSequence = 0;
    this.lifecycleGeneration = 0;
    this.disposed = false;
    this.childListeners = undefined;
    this.drainListener = undefined;
    this.forceTerminationPromise = undefined;
    this.disposePromise = undefined;
  }

  get diagnostics() {
    return Object.freeze({
      state: this.state,
      executableSource: this.executableSource ?? null,
      initialized: this.initialization !== undefined,
      pendingRequests: this.pendingRequests.size,
      stderrBytes: this.stderrBytes,
      stderrDiscardedBytes: this.stderrDiscardedBytes,
    });
  }

  start() {
    if (this.disposed) return Promise.reject(fail("RBX_HOST_SHUTTING_DOWN", "Host was disposed."));
    if (this.state === "ready") return Promise.resolve(this.initialization);
    if (this.state === "starting") return this.startPromise;
    if (this.state === "stopping") {
      return Promise.reject(fail("RBX_HOST_SHUTTING_DOWN", "Host is stopping."));
    }
    if (!["idle", "stopped"].includes(this.state)) {
      return Promise.reject(
        fail("RBX_HOST_REQUIRES_STOP", "A failed host must finish cleanup before restart."),
      );
    }
    this.state = "starting";
    this.resetConnectionState();
    const generation = this.lifecycleGeneration + 1;
    this.lifecycleGeneration = generation;
    this.startPromise = this.startInternal(generation);
    return this.startPromise;
  }

  resetConnectionState() {
    this.stdoutBuffer = Buffer.alloc(0);
    this.stderrBytes = 0;
    this.stderrDiscardedBytes = 0;
    this.inputBackpressured = false;
    this.lastNotificationSequence = 0;
    this.nextRequestId = 1;
    this.settledResponses.clear();
  }

  assertStartActive(generation) {
    if (this.state !== "starting" || generation !== this.lifecycleGeneration || this.disposed) {
      throw fail("RBX_HOST_START_CANCELLED", "Host start was cancelled.");
    }
  }

  async startInternal(generation) {
    try {
      this.definition = await this.loadProtocolDefinition(this.schemaPath);
      this.assertStartActive(generation);
      const executable = await this.resolveExecutable({
        explicitPath: this.executablePath,
        applicationRoot: this.applicationRoot,
        resourcesPath: this.resourcesPath,
        isPackaged: this.isPackaged,
        platform: this.platform,
      });
      this.assertStartActive(generation);
      this.executableSource = executable.source;
      const child = this.spawnProcess(executable.path, ["host", "--stdio"], {
        cwd: this.applicationRoot,
        env: createControlHostEnvironment(this.environment, {
          testScenario: this.testScenario,
          platform: this.platform,
        }),
        shell: false,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
      this.attachChild(child);
      const initialization = await this.sendRequest(
        "initialize",
        {
          protocolVersion: this.definition.protocolVersion,
          clientName: CONTROL_HOST_CLIENT_NAME,
          clientVersion: CONTROL_HOST_CLIENT_VERSION,
          capabilities: {
            notifications: true,
            cancellation: true,
            ...(this.definition.protocolVersion === "1.1" ? { contextReadOnly: true } : {}),
            required: REQUIRED_CAPABILITIES[this.definition.protocolVersion],
          },
        },
        { allowStarting: true, timeoutMs: this.startupTimeoutMs },
      );
      this.assertStartActive(generation);
      this.initialization = validateInitialization(initialization, this.definition);
      this.state = "ready";
      this.emit("ready", this.initialization);
      return this.initialization;
    } catch (error) {
      const normalized =
        error instanceof ControlHostError
          ? error
          : fail("RBX_HOST_START_FAILED", "The RBX Control host failed to start.", {
              cause: error,
            });
      await this.stopAfterFailure(normalized);
      throw normalized;
    }
  }

  attachChild(child) {
    if (!child?.stdin || !child?.stdout || !child?.stderr) {
      throw fail("RBX_HOST_SPAWN_FAILED", "The host did not expose required standard streams.");
    }
    this.child = child;
    this.exitPromise = new Promise((resolve) => {
      this.resolveExit = resolve;
    });
    const listeners = {
      stdoutData: (chunk) => this.child === child && this.handleStdout(chunk),
      stdoutError: (error) =>
        this.child === child &&
        this.handleProtocolFailure(
          fail("RBX_HOST_OUTPUT_FAILED", "The host protocol output failed.", { cause: error }),
        ),
      stdoutEnd: () => this.child === child && this.handleStdoutEnd(),
      stderrData: (chunk) => this.child === child && this.handleStderr(chunk),
      stderrError: (error) =>
        this.child === child &&
        this.handleProtocolFailure(
          fail("RBX_HOST_DIAGNOSTIC_FAILED", "The host diagnostic stream failed.", {
            cause: error,
          }),
        ),
      stdinError: (error) =>
        this.child === child &&
        this.handleProtocolFailure(
          fail("RBX_HOST_INPUT_FAILED", "The host protocol input failed.", { cause: error }),
        ),
      childError: () => {
        if (this.child !== child) return;
        this.handleUnexpectedExit("RBX_HOST_SPAWN_FAILED");
      },
      childExit: (code, signal) => {
        if (this.child !== child) return;
        this.settleExit({ code, signal, error: null });
        if (!["stopping", "stopped"].includes(this.state)) {
          this.handleUnexpectedExit("RBX_HOST_CRASHED");
        }
      },
    };
    this.childListeners = listeners;
    child.stdout.on("data", listeners.stdoutData);
    child.stdout.on("error", listeners.stdoutError);
    child.stdout.once("end", listeners.stdoutEnd);
    child.stderr.on("data", listeners.stderrData);
    child.stderr.on("error", listeners.stderrError);
    child.stdin.on("error", listeners.stdinError);
    child.on("error", listeners.childError);
    child.once("exit", listeners.childExit);
  }

  detachChild(child) {
    const listeners = this.childListeners;
    if (listeners !== undefined) {
      child.stdout.removeListener("data", listeners.stdoutData);
      child.stdout.removeListener("error", listeners.stdoutError);
      child.stdout.removeListener("end", listeners.stdoutEnd);
      child.stderr.removeListener("data", listeners.stderrData);
      child.stderr.removeListener("error", listeners.stderrError);
      child.stdin.removeListener("error", listeners.stdinError);
      child.removeListener("error", listeners.childError);
      child.removeListener("exit", listeners.childExit);
    }
    if (this.drainListener !== undefined) child.stdin.removeListener("drain", this.drainListener);
    this.childListeners = undefined;
    this.drainListener = undefined;
  }

  settleExit(result) {
    this.resolveExit?.(result);
    this.resolveExit = undefined;
  }

  handleUnexpectedExit(code) {
    if (["crashed", "stopped", "stopping"].includes(this.state)) return;
    const error = fail(code, "The RBX Control host stopped unexpectedly.");
    this.state = "crashed";
    this.initialization = undefined;
    this.rejectOutstanding(error, "cancelled");
    this.emit("crash", error);
  }

  handleStderr(chunk) {
    const bytes = Buffer.byteLength(chunk);
    const retained = Math.min(
      bytes,
      Math.max(0, CONTROL_HOST_LIMITS.stderrCaptureBytes - this.stderrBytes),
    );
    this.stderrBytes += retained;
    this.stderrDiscardedBytes += bytes - retained;
  }

  handleStdout(chunk) {
    if (["crashed", "stopped"].includes(this.state) || this.disposed) return;
    try {
      const incoming = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      this.stdoutBuffer = Buffer.concat([this.stdoutBuffer, incoming]);
      const absoluteMaximum = Math.max(
        CONTROL_HOST_LIMITS.responseLineBytes,
        CONTROL_HOST_LIMITS.notificationLineBytes,
      );
      let newline = this.stdoutBuffer.indexOf(0x0a);
      while (newline >= 0) {
        let line = this.stdoutBuffer.subarray(0, newline);
        this.stdoutBuffer = this.stdoutBuffer.subarray(newline + 1);
        if (line.at(-1) === 0x0d) line = line.subarray(0, -1);
        this.handleLine(line);
        newline = this.stdoutBuffer.indexOf(0x0a);
      }
      if (this.stdoutBuffer.length > absoluteMaximum) {
        throw fail("RBX_HOST_RESPONSE_TOO_LARGE", "The host sent an oversized protocol line.");
      }
    } catch (error) {
      this.handleProtocolFailure(error);
    }
  }

  handleStdoutEnd() {
    if (["crashed", "stopped", "stopping"].includes(this.state) || this.disposed) return;
    if (this.stdoutBuffer.length > 0) {
      this.handleProtocolFailure(
        fail("RBX_HOST_PROTOCOL_ERROR", "The host ended with an incomplete protocol line."),
      );
      return;
    }
    this.handleProtocolFailure(
      fail("RBX_HOST_EOF", "The host closed protocol output unexpectedly."),
    );
  }

  handleLine(lineBytes) {
    if (lineBytes.length === 0) {
      throw fail("RBX_HOST_PROTOCOL_ERROR", "The host emitted an empty protocol line.");
    }
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(lineBytes);
    } catch (error) {
      throw fail("RBX_HOST_PROTOCOL_ERROR", "The host emitted invalid UTF-8.", { cause: error });
    }
    let message;
    try {
      message = JSON.parse(text);
    } catch (error) {
      throw fail("RBX_HOST_PROTOCOL_ERROR", "The host emitted invalid JSON.", { cause: error });
    }
    validateJsonBounds(message);
    if (!isObject(message) || message.jsonrpc !== "2.0") {
      throw fail("RBX_HOST_PROTOCOL_ERROR", "The host emitted an invalid JSON-RPC message.");
    }
    if ("method" in message) {
      if (lineBytes.length > CONTROL_HOST_LIMITS.notificationLineBytes || "id" in message) {
        throw fail("RBX_HOST_PROTOCOL_ERROR", "The host emitted an invalid notification.");
      }
      this.handleNotification(message);
      return;
    }
    if (lineBytes.length > CONTROL_HOST_LIMITS.responseLineBytes) {
      throw fail("RBX_HOST_RESPONSE_TOO_LARGE", "The host emitted an oversized response.");
    }
    if (!("id" in message) || "result" in message === "error" in message) {
      throw fail("RBX_HOST_PROTOCOL_ERROR", "The host emitted an unrecognized response.");
    }
    this.handleResponse(message);
  }

  rememberSettled(key, reason) {
    this.settledResponses.set(key, reason);
    while (this.settledResponses.size > MAX_TRACKED_SETTLED_RESPONSES) {
      this.settledResponses.delete(this.settledResponses.keys().next().value);
    }
  }

  handleResponse(message) {
    const key = requestKey(message.id);
    const pending = this.pendingRequests.get(key);
    if (pending === undefined) {
      const settled = this.settledResponses.get(key);
      if (settled === "timedOut" || settled === "cancelled") {
        this.emit("lateResponse", Object.freeze({ id: message.id, reason: settled }));
        return;
      }
      if (settled === "completed") {
        throw fail("RBX_HOST_PROTOCOL_ERROR", "The host duplicated a completed response id.");
      }
      throw fail("RBX_HOST_PROTOCOL_ERROR", "The host responded to an unknown request id.");
    }
    if ("error" in message) {
      const error = validateRpcError(message.error);
      this.pendingRequests.delete(key);
      clearTimeout(pending.timer);
      this.rememberSettled(key, "completed");
      pending.reject(
        new ControlHostRpcError(pending.method, error.rpcCode, error.publicCode, error.retryable),
      );
      return;
    }
    if (pending.method === "initialize") {
      const initialization = validateInitialization(message.result, this.definition);
      this.pendingRequests.delete(key);
      clearTimeout(pending.timer);
      this.rememberSettled(key, "completed");
      this.initialization = initialization;
      pending.resolve(initialization);
      return;
    }
    this.pendingRequests.delete(key);
    clearTimeout(pending.timer);
    this.rememberSettled(key, "completed");
    pending.resolve(message.result);
  }

  handleNotification(message) {
    if (this.initialization === undefined || !["starting", "ready"].includes(this.state)) {
      throw fail("RBX_HOST_PROTOCOL_ERROR", "The host notified before initialization completed.");
    }
    if (!SUPPORTED_NOTIFICATIONS.includes(message.method) || !isObject(message.params)) {
      throw fail("RBX_HOST_PROTOCOL_ERROR", "The host emitted an unsupported notification.");
    }
    const { sessionNonce, sequence, atMs } = message.params;
    if (sessionNonce !== this.initialization.sessionNonce) {
      throw fail("RBX_HOST_PROTOCOL_ERROR", "The host notification session identity is stale.");
    }
    if (!Number.isSafeInteger(sequence) || sequence <= this.lastNotificationSequence) {
      throw fail("RBX_HOST_PROTOCOL_ERROR", "The host notification sequence is not monotonic.");
    }
    finiteTimestamp(atMs, "notification.atMs");
    if (sequence > this.lastNotificationSequence + 1) {
      this.emit(
        "notificationGap",
        Object.freeze({ expected: this.lastNotificationSequence + 1, received: sequence }),
      );
    }
    this.lastNotificationSequence = sequence;
    this.emit("notification", Object.freeze({ method: message.method, params: message.params }));
  }

  handleProtocolFailure(error) {
    if (["crashed", "stopped", "stopping"].includes(this.state) || this.disposed) return;
    const normalized =
      error instanceof ControlHostError
        ? error
        : fail("RBX_HOST_PROTOCOL_ERROR", "Host protocol processing failed.", { cause: error });
    this.state = "crashed";
    this.initialization = undefined;
    this.rejectOutstanding(normalized, "cancelled");
    const child = this.child;
    if (child !== undefined && child.exitCode === null) {
      this.beginForceTermination(child);
    }
    this.emit("crash", normalized);
  }

  beginForceTermination(child) {
    if (this.forceTerminationPromise === undefined) {
      const termination = Promise.resolve().then(() =>
        this.terminateProcessTree(child, {
          platform: this.platform,
          environment: this.environment,
        }),
      );
      termination.catch(() => undefined);
      this.forceTerminationPromise = termination;
    }
    return this.forceTerminationPromise;
  }

  sendRequest(method, params, { allowStarting = false, allowStopping = false, timeoutMs } = {}) {
    const stateAllowed =
      this.state === "ready" ||
      (allowStarting && this.state === "starting") ||
      (allowStopping && this.state === "stopping");
    if (!stateAllowed || this.disposed) {
      return Promise.reject(fail("RBX_HOST_NOT_INITIALIZED", "The host is not ready."));
    }
    if (!methodsFor(this.definition?.protocolVersion).includes(method)) {
      return Promise.reject(fail("RBX_HOST_METHOD_DENIED", "The host method is not allowlisted."));
    }
    if (this.pendingRequests.size >= CONTROL_HOST_LIMITS.maxInFlightRequests) {
      return Promise.reject(fail("RBX_HOST_TOO_MANY_REQUESTS", "The host request lane is busy."));
    }
    const id = this.nextRequestId;
    if (!Number.isSafeInteger(id) || id < 1) {
      return Promise.reject(fail("RBX_HOST_PROTOCOL_ERROR", "The request id space was exhausted."));
    }
    this.nextRequestId += 1;
    const key = requestKey(id);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pendingRequests.delete(key)) return;
        this.rememberSettled(key, "timedOut");
        try {
          this.writeMessage({ jsonrpc: "2.0", method: "$/cancelRequest", params: { id } });
        } catch {
          // The timeout remains authoritative even if the cancellation advisory cannot be written.
        }
        reject(fail("RBX_HOST_TIMEOUT", `The host did not answer ${method} before its deadline.`));
      }, timeoutMs ?? this.requestTimeoutMs);
      this.pendingRequests.set(key, { method, resolve, reject, timer });
      try {
        this.writeMessage({ jsonrpc: "2.0", id, method, params });
      } catch (error) {
        this.pendingRequests.delete(key);
        clearTimeout(timer);
        this.rememberSettled(key, "cancelled");
        reject(error);
      }
    });
  }

  writeMessage(message) {
    if (!this.child?.stdin || this.child.stdin.destroyed || !this.child.stdin.writable) {
      throw fail("RBX_HOST_INPUT_FAILED", "The host protocol input is unavailable.");
    }
    if (this.inputBackpressured) {
      throw fail("RBX_HOST_BACKPRESSURE", "The host protocol input is backpressured.");
    }
    validateJsonBounds(message);
    const serialized = JSON.stringify(message);
    if (Buffer.byteLength(serialized, "utf8") > CONTROL_HOST_LIMITS.requestLineBytes) {
      throw fail("RBX_HOST_REQUEST_TOO_LARGE", "The outbound host request is oversized.");
    }
    const child = this.child;
    const accepted = child.stdin.write(`${serialized}\n`, (error) => {
      if (error && this.child === child && !["stopping", "stopped"].includes(this.state)) {
        this.handleProtocolFailure(
          fail("RBX_HOST_INPUT_FAILED", "The host protocol input failed.", { cause: error }),
        );
      }
    });
    if (!accepted) {
      this.inputBackpressured = true;
      this.drainListener = () => {
        if (this.child === child) this.inputBackpressured = false;
        this.drainListener = undefined;
      };
      child.stdin.once("drain", this.drainListener);
    }
  }

  getHealth() {
    return this.sendRequest("health/get", {});
  }

  getSnapshot() {
    return this.sendRequest("snapshot/get", {});
  }

  listProjects() {
    return this.sendRequest("projects/list", {});
  }

  getProject(projectToken) {
    return this.sendRequest("project/get", {
      projectToken: boundedToken(projectToken, "projectToken"),
    });
  }

  getToolchain() {
    return this.sendRequest("toolchain/get", {});
  }

  listStudios() {
    return this.sendRequest("studio/list", {});
  }

  getStudio(studioToken) {
    return this.sendRequest("studio/get", {
      studioToken: boundedToken(studioToken, "studioToken"),
    });
  }

  getRojo() {
    return this.sendRequest("rojo/get", {});
  }

  getStudioMcp() {
    return this.sendRequest("studioMcp/get", {});
  }

  listActivity({
    offset = 0,
    limit = CONTROL_HOST_LIMITS.activityPageSize,
    category,
    severity,
  } = {}) {
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > CONTROL_HOST_LIMITS.activityCapacity
    ) {
      return Promise.reject(fail("RBX_HOST_ARGUMENT_INVALID", "Activity offset is invalid."));
    }
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > CONTROL_HOST_LIMITS.activityPageSize) {
      return Promise.reject(fail("RBX_HOST_ARGUMENT_INVALID", "Activity limit is invalid."));
    }
    return this.sendRequest("activity/list", {
      offset,
      limit,
      ...(category === undefined ? {} : { category: boundedString(category, "category", 32) }),
      ...(severity === undefined ? {} : { severity: boundedString(severity, "severity", 16) }),
    });
  }

  startRefresh() {
    return this.sendRequest("refresh/start", { deadlineMs: CONTROL_HOST_LIMITS.refreshTimeoutMs });
  }

  cancelRefresh(operationToken) {
    return this.sendRequest("refresh/cancel", {
      operationToken: boundedToken(operationToken, "operationToken"),
    });
  }

  resolveContext(projectToken, question) {
    if (
      this.initialization?.protocolVersion !== "1.1" ||
      !this.initialization.implementedCapabilities.includes("context_read_only")
    ) {
      return Promise.reject(
        fail("RBX_HOST_PROTOCOL_INCOMPATIBLE", "The host does not support read-only context."),
      );
    }
    return this.sendRequest("context/resolve", {
      projectToken: boundedToken(projectToken, "projectToken"),
      question: boundedString(question, "question", 1_024),
    });
  }

  rejectOutstanding(error, reason) {
    for (const [key, pending] of this.pendingRequests) {
      clearTimeout(pending.timer);
      this.rememberSettled(key, reason);
      pending.reject(error);
    }
    this.pendingRequests.clear();
  }

  async stopAfterFailure(error) {
    this.rejectOutstanding(error, "cancelled");
    const child = this.child;
    if (child === undefined) {
      this.state = "stopped";
      return;
    }
    await this.terminateAndDetach(child);
    this.state = "stopped";
  }

  stop() {
    if (this.state === "idle" || this.state === "stopped") {
      this.state = "stopped";
      return Promise.resolve();
    }
    if (this.state === "stopping") return this.stopPromise;
    this.lifecycleGeneration += 1;
    this.state = "stopping";
    this.stopPromise = this.stopInternal();
    return this.stopPromise;
  }

  async stopInternal() {
    const child = this.child;
    if (child === undefined) {
      this.rejectOutstanding(fail("RBX_HOST_SHUTTING_DOWN", "The host stopped."), "cancelled");
      this.state = "stopped";
      this.initialization = undefined;
      return;
    }
    if (this.forceTerminationPromise !== undefined) {
      const termination = this.forceTerminationPromise;
      try {
        await termination;
      } catch (error) {
        this.state = "crashed";
        this.initialization = undefined;
        throw fail("RBX_HOST_STOP_FAILED", "The exact host process tree could not be stopped.", {
          cause: error,
        });
      } finally {
        if (this.forceTerminationPromise === termination) {
          this.forceTerminationPromise = undefined;
        }
      }
    }
    this.rejectOutstanding(fail("RBX_HOST_SHUTTING_DOWN", "The host stopped."), "cancelled");
    if (this.initialization !== undefined && child.exitCode === null) {
      try {
        await this.sendRequest(
          "shutdown",
          {},
          {
            allowStopping: true,
            timeoutMs: Math.min(this.stopTimeoutMs, this.requestTimeoutMs),
          },
        );
      } catch {
        // Graceful shutdown is best-effort; exact tree termination remains the bounded fallback.
      }
    }
    if (!child.stdin.destroyed && child.stdin.writable) child.stdin.end();
    let exited = child.exitCode !== null;
    if (!exited && this.exitPromise !== undefined) {
      exited = await settlesWithin(this.exitPromise, this.stopTimeoutMs);
    }
    if (!exited) {
      try {
        await this.terminateProcessTree(child, {
          platform: this.platform,
          environment: this.environment,
        });
      } catch (error) {
        this.state = "crashed";
        this.initialization = undefined;
        throw fail("RBX_HOST_STOP_FAILED", "The exact host process tree could not be stopped.", {
          cause: error,
        });
      }
      if (this.exitPromise !== undefined) {
        exited = await settlesWithin(this.exitPromise, Math.min(2_000, this.stopTimeoutMs));
      }
    }
    if (!exited && child.exitCode === null) {
      this.state = "crashed";
      this.initialization = undefined;
      throw fail("RBX_HOST_STOP_TIMEOUT", "The exact host process tree did not exit in time.");
    }
    this.detachChild(child);
    this.child = undefined;
    this.exitPromise = undefined;
    this.resolveExit = undefined;
    this.initialization = undefined;
    this.stdoutBuffer = Buffer.alloc(0);
    this.inputBackpressured = false;
    this.state = "stopped";
  }

  async terminateAndDetach(child) {
    let exited = child.exitCode !== null;
    if (!exited) {
      const termination = this.beginForceTermination(child);
      try {
        await termination;
      } catch (error) {
        this.state = "crashed";
        this.initialization = undefined;
        throw fail("RBX_HOST_STOP_FAILED", "The exact host process tree could not be stopped.", {
          cause: error,
        });
      } finally {
        if (this.forceTerminationPromise === termination) {
          this.forceTerminationPromise = undefined;
        }
      }
      exited = child.exitCode !== null;
      if (!exited && this.exitPromise !== undefined) {
        exited = await settlesWithin(this.exitPromise, Math.min(2_000, this.stopTimeoutMs));
      }
    }
    if (!exited && child.exitCode === null) {
      this.state = "crashed";
      this.initialization = undefined;
      throw fail("RBX_HOST_STOP_TIMEOUT", "The exact host process tree did not exit in time.");
    }
    this.detachChild(child);
    this.child = undefined;
    this.exitPromise = undefined;
    this.resolveExit = undefined;
    this.initialization = undefined;
  }

  async dispose() {
    if (this.disposePromise !== undefined) return this.disposePromise;
    this.disposePromise = (async () => {
      await this.stop();
      this.disposed = true;
      this.removeAllListeners();
    })();
    return this.disposePromise;
  }
}
