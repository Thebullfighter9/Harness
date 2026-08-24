import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { access, readFile, realpath, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";

const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_SERVER_REQUEST_TIMEOUT_MS = 60_000;
const DEFAULT_STOP_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_MESSAGE_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_STDERR_BYTES = 64 * 1024;
const DEFAULT_MAX_PENDING_REQUESTS = 128;
const DEFAULT_MAX_SERVER_REQUESTS = 64;
const DEFAULT_MAX_COMPLETIONS = 128;
const MAX_CURSOR_LENGTH = 4_096;
const MAX_TEXT_LENGTH = 128 * 1024;
const MAX_IDENTIFIER_LENGTH = 256;
const PROTOCOL_LOCK_PATH = fileURLToPath(
  new URL("../config/codex-app-server-protocol.lock.json", import.meta.url),
);
const WINDOWS_APPS_CODEX_PATTERN = /\\WindowsApps\\.*\\app\\resources\\codex\.exe$/i;
const REQUIRED_METHODS = new Set([
  "initialize",
  "account/read",
  "model/list",
  "thread/list",
  "thread/start",
  "thread/resume",
  "turn/start",
  "turn/interrupt",
  "mcpServerStatus/list",
]);

export class CodexAppServerError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = "CodexAppServerError";
    this.code = code;
  }
}

export class CodexAppServerRpcError extends CodexAppServerError {
  constructor(method, rpcCode) {
    super(
      "CODEX_APP_SERVER_RPC_ERROR",
      `Codex App Server rejected ${method} (RPC code ${String(rpcCode)}).`,
    );
    this.name = "CodexAppServerRpcError";
    this.method = method;
    this.rpcCode = rpcCode;
  }
}

function fail(code, message, options) {
  return new CodexAppServerError(code, message, options);
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function getEnvironmentValue(environment, name) {
  const match = Object.keys(environment).find((key) => key.toLowerCase() === name.toLowerCase());
  return match ? environment[match] : undefined;
}

function expandWindowsEnvironmentPath(template, environment) {
  return template.replace(/%([^%]+)%/g, (placeholder, name) => {
    const value = getEnvironmentValue(environment, name);
    if (!value) {
      throw fail(
        "CODEX_EXECUTABLE_ENVIRONMENT_MISSING",
        `Cannot resolve the Codex executable because ${placeholder} is unavailable.`,
      );
    }
    return value;
  });
}

async function isRegularFile(candidate) {
  try {
    await access(candidate);
    return (await stat(candidate)).isFile();
  } catch {
    return false;
  }
}

async function canonicalExecutable(candidate, label) {
  const canonical = await realpath(candidate);
  assertAbsoluteExecutablePath(canonical, label);
  return canonical;
}

function assertAbsoluteExecutablePath(candidate, label) {
  if (!path.isAbsolute(candidate)) {
    throw fail("CODEX_EXECUTABLE_PATH_INVALID", `${label} must be an absolute path.`);
  }
  if (WINDOWS_APPS_CODEX_PATTERN.test(candidate)) {
    throw fail(
      "CODEX_EXECUTABLE_WINDOWS_APPS_UNUSABLE",
      "The packaged WindowsApps Codex executable cannot be launched by this desktop process. Install the official standalone Codex CLI or configure an explicitly verified development executable.",
    );
  }
}

function validateProtocolLock(lock) {
  if (!isObject(lock) || lock.schemaVersion !== 1) {
    throw fail("CODEX_PROTOCOL_LOCK_INVALID", "The Codex App Server protocol lock is invalid.");
  }

  const windows = lock.cli?.windowsX64;
  if (
    typeof lock.cli?.version !== "string" ||
    !isObject(windows) ||
    typeof windows.standalonePath !== "string" ||
    !Number.isSafeInteger(windows.bytes) ||
    windows.bytes <= 0 ||
    typeof windows.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/i.test(windows.sha256)
  ) {
    throw fail("CODEX_PROTOCOL_LOCK_INVALID", "The Codex CLI compatibility lock is incomplete.");
  }

  const supported = new Set(lock.supportedMethods);
  for (const method of REQUIRED_METHODS) {
    if (!supported.has(method)) {
      throw fail(
        "CODEX_PROTOCOL_LOCK_INVALID",
        `The Codex protocol lock does not include required method ${method}.`,
      );
    }
  }

  return lock;
}

export async function loadCodexProtocolLock(lockPath = PROTOCOL_LOCK_PATH) {
  let parsed;
  try {
    parsed = JSON.parse(await readFile(lockPath, "utf8"));
  } catch (error) {
    throw fail(
      "CODEX_PROTOCOL_LOCK_UNREADABLE",
      "The Codex App Server protocol lock could not be read.",
      { cause: error },
    );
  }
  return validateProtocolLock(parsed);
}

export async function resolveCodexExecutable({
  explicitPath,
  environment = process.env,
  platform = process.platform,
  protocolLock,
} = {}) {
  const lock = validateProtocolLock(protocolLock);
  if (platform !== "win32") {
    throw fail(
      "CODEX_EXECUTABLE_PLATFORM_UNSUPPORTED",
      "This pinned Codex App Server integration currently supports Windows x64 only.",
    );
  }

  if (explicitPath) {
    assertAbsoluteExecutablePath(explicitPath, "The configured Codex executable");
    if (!(await isRegularFile(explicitPath))) {
      throw fail(
        "CODEX_EXECUTABLE_NOT_FOUND",
        "The explicitly configured Codex executable does not exist or is inaccessible.",
      );
    }
    return {
      path: await canonicalExecutable(explicitPath, "The configured Codex executable"),
      source: "explicit",
    };
  }

  const standalonePath = expandWindowsEnvironmentPath(
    lock.cli.windowsX64.standalonePath,
    environment,
  );
  assertAbsoluteExecutablePath(standalonePath, "The standalone Codex executable");
  if (await isRegularFile(standalonePath)) {
    return {
      path: await canonicalExecutable(standalonePath, "The standalone Codex executable"),
      source: "standalone",
    };
  }

  const pathValue = getEnvironmentValue(environment, "PATH") ?? "";
  let sawWindowsAppsCandidate = false;
  for (const directory of pathValue.split(path.delimiter)) {
    if (!directory) continue;
    const candidate = path.join(directory.replace(/^"|"$/g, ""), "codex.exe");
    if (!(await isRegularFile(candidate))) continue;
    if (WINDOWS_APPS_CODEX_PATTERN.test(candidate)) {
      sawWindowsAppsCandidate = true;
      continue;
    }
    return {
      path: await canonicalExecutable(candidate, "The PATH Codex executable"),
      source: "path",
    };
  }

  if (sawWindowsAppsCandidate) {
    throw fail(
      "CODEX_EXECUTABLE_WINDOWS_APPS_UNUSABLE",
      "Only the inaccessible WindowsApps Codex executable was found. Install the official standalone Codex CLI or configure an explicitly verified development executable.",
    );
  }

  throw fail(
    "CODEX_EXECUTABLE_NOT_FOUND",
    "No supported Codex executable was found. Install the official standalone Codex CLI.",
  );
}

export async function hashFileSha256(filePath) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

export async function verifyCodexExecutable(executablePath, protocolLock) {
  const lock = validateProtocolLock(protocolLock);
  const expected = lock.cli.windowsX64;
  let metadata;
  try {
    metadata = await stat(executablePath);
  } catch (error) {
    throw fail("CODEX_EXECUTABLE_UNREADABLE", "The Codex executable could not be inspected.", {
      cause: error,
    });
  }

  if (!metadata.isFile() || metadata.size !== expected.bytes) {
    throw fail(
      "CODEX_EXECUTABLE_MISMATCH",
      "The Codex executable does not match the pinned byte length.",
    );
  }

  let actualHash;
  try {
    actualHash = await hashFileSha256(executablePath);
  } catch (error) {
    throw fail("CODEX_EXECUTABLE_UNREADABLE", "The Codex executable could not be hashed.", {
      cause: error,
    });
  }
  if (actualHash.toLowerCase() !== expected.sha256.toLowerCase()) {
    throw fail(
      "CODEX_EXECUTABLE_MISMATCH",
      "The Codex executable does not match the pinned SHA-256 digest.",
    );
  }

  return { bytes: metadata.size, sha256: actualHash.toLowerCase() };
}

export function isPathWithinRoot(candidate, root, platform = process.platform) {
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const relative = pathApi.relative(pathApi.resolve(root), pathApi.resolve(candidate));
  return relative === "" || (!relative.startsWith(`..${pathApi.sep}`) && relative !== "..");
}

function assertBoundedString(value, name, maxLength = MAX_IDENTIFIER_LENGTH) {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength) {
    throw fail("CODEX_ARGUMENT_INVALID", `${name} must be a non-empty bounded string.`);
  }
  return value;
}

function assertIdentifier(value, name) {
  assertBoundedString(value, name);
  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    throw fail("CODEX_ARGUMENT_INVALID", `${name} contains unsupported characters.`);
  }
  return value;
}

function assertCursor(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.length > MAX_CURSOR_LENGTH) {
    throw fail("CODEX_ARGUMENT_INVALID", "cursor must be a bounded string or null.");
  }
  return value;
}

function assertPageLimit(value) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 100) {
    throw fail("CODEX_ARGUMENT_INVALID", "limit must be an integer from 1 through 100.");
  }
  return value;
}

function requestKey(id) {
  if (typeof id !== "string" && typeof id !== "number") {
    throw fail("CODEX_PROTOCOL_ERROR", "A protocol message contained an invalid request id.");
  }
  return `${typeof id}:${String(id)}`;
}

function isSafeServerDenial(method, result) {
  if (!isObject(result)) return false;
  if (
    method === "item/commandExecution/requestApproval" ||
    method === "item/fileChange/requestApproval"
  ) {
    return Object.keys(result).length === 1 && ["decline", "cancel"].includes(result.decision);
  }
  if (method === "item/permissions/requestApproval") {
    return (
      Object.keys(result).length === 3 &&
      isObject(result.permissions) &&
      Object.keys(result.permissions).length === 0 &&
      result.scope === "turn" &&
      result.strictAutoReview === false
    );
  }
  if (method === "mcpServer/elicitation/request") {
    return (
      Object.keys(result).length === 3 &&
      result.action === "decline" &&
      result.content === null &&
      result._meta === null
    );
  }
  if (method === "applyPatchApproval" || method === "execCommandApproval") {
    return (
      Object.keys(result).length === 1 &&
      isObject(result.decision) &&
      Object.keys(result.decision).length === 1 &&
      isObject(result.decision.denied) &&
      Object.keys(result.decision.denied).length === 1 &&
      typeof result.decision.denied.rejection === "string" &&
      result.decision.denied.rejection.length <= 512
    );
  }
  return false;
}

function safeTimer(callback, timeoutMs) {
  return setTimeout(callback, timeoutMs);
}

async function settlesWithin(promise, timeoutMs) {
  let timer;
  try {
    return await Promise.race([
      promise.then(() => true),
      new Promise((resolve) => {
        timer = safeTimer(() => resolve(false), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export class CodexAppServerSupervisor extends EventEmitter {
  constructor({
    executablePath,
    environment = process.env,
    platform = process.platform,
    protocolLock,
    protocolLockPath = PROTOCOL_LOCK_PATH,
    allowedWorkingDirectories = [],
    allowedSandboxModes = ["read-only"],
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    serverRequestTimeoutMs = DEFAULT_SERVER_REQUEST_TIMEOUT_MS,
    stopTimeoutMs = DEFAULT_STOP_TIMEOUT_MS,
    maxMessageBytes = DEFAULT_MAX_MESSAGE_BYTES,
    maxStderrBytes = DEFAULT_MAX_STDERR_BYTES,
    maxPendingRequests = DEFAULT_MAX_PENDING_REQUESTS,
    maxServerRequests = DEFAULT_MAX_SERVER_REQUESTS,
    spawnProcess = spawn,
    resolveExecutable = resolveCodexExecutable,
    verifyExecutable = verifyCodexExecutable,
  } = {}) {
    super();
    if (!Array.isArray(allowedWorkingDirectories)) {
      throw fail("CODEX_CONFIGURATION_INVALID", "allowedWorkingDirectories must be an array.");
    }
    if (
      !Number.isSafeInteger(requestTimeoutMs) ||
      requestTimeoutMs < 1 ||
      !Number.isSafeInteger(serverRequestTimeoutMs) ||
      serverRequestTimeoutMs < 1 ||
      !Number.isSafeInteger(stopTimeoutMs) ||
      stopTimeoutMs < 1 ||
      !Number.isSafeInteger(maxMessageBytes) ||
      maxMessageBytes < 1 ||
      !Number.isSafeInteger(maxStderrBytes) ||
      maxStderrBytes < 0 ||
      !Number.isSafeInteger(maxPendingRequests) ||
      maxPendingRequests < 1 ||
      !Number.isSafeInteger(maxServerRequests) ||
      maxServerRequests < 1
    ) {
      throw fail(
        "CODEX_CONFIGURATION_INVALID",
        "Codex App Server limits must be positive integers.",
      );
    }

    const sandboxModes = new Set(allowedSandboxModes);
    for (const mode of sandboxModes) {
      if (mode !== "read-only" && mode !== "workspace-write") {
        throw fail("CODEX_CONFIGURATION_INVALID", `Unsupported sandbox mode ${String(mode)}.`);
      }
    }

    this.executablePath = executablePath;
    this.environment = environment;
    this.platform = platform;
    this.protocolLock = protocolLock;
    this.protocolLockPath = protocolLockPath;
    for (const root of allowedWorkingDirectories) {
      if (typeof root !== "string" || !path.isAbsolute(root)) {
        throw fail(
          "CODEX_CONFIGURATION_INVALID",
          "Every allowed working directory must be an absolute path.",
        );
      }
    }
    this.allowedWorkingDirectories = allowedWorkingDirectories.map((root) => path.resolve(root));
    this.allowedSandboxModes = sandboxModes;
    this.requestTimeoutMs = requestTimeoutMs;
    this.serverRequestTimeoutMs = serverRequestTimeoutMs;
    this.stopTimeoutMs = stopTimeoutMs;
    this.maxMessageBytes = maxMessageBytes;
    this.maxStderrBytes = maxStderrBytes;
    this.maxPendingRequests = maxPendingRequests;
    this.maxServerRequests = maxServerRequests;
    this.spawnProcess = spawnProcess;
    this.resolveExecutable = resolveExecutable;
    this.verifyExecutable = verifyExecutable;

    this.state = "idle";
    this.child = undefined;
    this.executableSource = undefined;
    this.initialization = undefined;
    this.startPromise = undefined;
    this.stopPromise = undefined;
    this.exitPromise = undefined;
    this.resolveExit = undefined;
    this.nextRequestId = 1;
    this.stdoutBuffer = "";
    this.stdoutDecoder = new StringDecoder("utf8");
    this.stderrBytes = 0;
    this.stderrDiscardedBytes = 0;
    this.pendingRequests = new Map();
    this.serverRequests = new Map();
    this.completions = new Map();
    this.completionWaiters = new Map();
    this.lifecycleGeneration = 0;
    this.exitSettled = false;
    this.inputBackpressured = false;
  }

  get diagnostics() {
    return Object.freeze({
      state: this.state,
      executableSource: this.executableSource ?? null,
      pid: Number.isSafeInteger(this.child?.pid) ? this.child.pid : null,
      initialized: Boolean(this.initialization),
      pendingRequests: this.pendingRequests.size,
      pendingServerRequests: this.serverRequests.size,
      stderrBytes: this.stderrBytes,
      stderrDiscardedBytes: this.stderrDiscardedBytes,
    });
  }

  start() {
    if (this.state === "ready") return Promise.resolve(this.initialization);
    if (this.state === "starting") return this.startPromise;
    if (this.state === "stopping") {
      return Promise.reject(
        fail("CODEX_APP_SERVER_STOPPING", "Codex App Server is currently stopping."),
      );
    }
    if (this.state !== "idle" && this.state !== "stopped") {
      return Promise.reject(
        fail(
          "CODEX_APP_SERVER_REQUIRES_STOP",
          "A crashed Codex App Server must be stopped before it can be started again.",
        ),
      );
    }

    this.state = "starting";
    this.stderrBytes = 0;
    this.stderrDiscardedBytes = 0;
    this.stdoutBuffer = "";
    this.stdoutDecoder = new StringDecoder("utf8");
    this.completions.clear();
    this.inputBackpressured = false;
    const generation = this.lifecycleGeneration + 1;
    this.lifecycleGeneration = generation;
    this.startPromise = this.startInternal(generation);
    return this.startPromise;
  }

  assertStartActive(generation) {
    if (this.state !== "starting" || generation !== this.lifecycleGeneration) {
      throw fail("CODEX_APP_SERVER_START_CANCELLED", "Codex App Server start was cancelled.");
    }
  }

  async startInternal(generation) {
    try {
      const lock = validateProtocolLock(
        this.protocolLock ?? (await loadCodexProtocolLock(this.protocolLockPath)),
      );
      this.assertStartActive(generation);
      this.protocolLock = lock;
      const executable = await this.resolveExecutable({
        explicitPath: this.executablePath,
        environment: this.environment,
        platform: this.platform,
        protocolLock: lock,
      });
      this.assertStartActive(generation);
      await this.verifyExecutable(executable.path, lock);
      this.assertStartActive(generation);
      this.executableSource = executable.source;
      const spawnCwd =
        this.allowedWorkingDirectories.length === 0
          ? undefined
          : await realpath(this.allowedWorkingDirectories[0]);
      this.assertStartActive(generation);
      this.attachChild(
        this.spawnProcess(executable.path, ["app-server", "--stdio"], {
          cwd: spawnCwd,
          windowsHide: true,
          shell: false,
          stdio: ["pipe", "pipe", "pipe"],
        }),
      );

      const initialization = await this.#sendRequest(
        "initialize",
        {
          clientInfo: {
            name: "rbx-control-desktop",
            title: "RBX Control Desktop",
            version: "0.1.0",
          },
          capabilities: {
            experimentalApi: false,
            requestAttestation: false,
          },
        },
        true,
      );
      if (!isObject(initialization) || typeof initialization.userAgent !== "string") {
        throw fail(
          "CODEX_PROTOCOL_ERROR",
          "Codex App Server returned an invalid initialize response.",
        );
      }
      if (!initialization.userAgent.includes(lock.cli.version)) {
        throw fail(
          "CODEX_PROTOCOL_VERSION_MISMATCH",
          "Codex App Server reported a version that does not match the protocol lock.",
        );
      }
      if (initialization.platformFamily !== "windows" || initialization.platformOs !== "windows") {
        throw fail(
          "CODEX_PROTOCOL_PLATFORM_MISMATCH",
          "Codex App Server did not report the pinned Windows platform.",
        );
      }

      this.#writeMessage({ method: "initialized" });
      this.initialization = Object.freeze({ userAgent: initialization.userAgent });
      this.state = "ready";
      this.emit("ready", this.initialization);
      return this.initialization;
    } catch (error) {
      const normalized =
        error instanceof CodexAppServerError
          ? error
          : fail("CODEX_APP_SERVER_START_FAILED", "Codex App Server failed to start.", {
              cause: error,
            });
      await this.stopAfterFailure(normalized);
      throw normalized;
    }
  }

  attachChild(child) {
    if (!child?.stdin || !child?.stdout || !child?.stderr) {
      throw fail(
        "CODEX_APP_SERVER_SPAWN_FAILED",
        "Codex App Server did not expose the required standard streams.",
      );
    }
    this.child = child;
    this.exitPromise = new Promise((resolve) => {
      this.resolveExit = resolve;
    });
    this.exitSettled = false;

    child.stdout.on("data", (chunk) => {
      if (this.child === child) this.handleStdout(chunk);
    });
    child.stdout.on("error", (error) => {
      if (this.child === child && this.state !== "stopping" && this.state !== "stopped") {
        this.handleProtocolFailure(
          fail("CODEX_PROTOCOL_OUTPUT_FAILED", "Codex App Server output failed.", {
            cause: error,
          }),
        );
      }
    });
    child.stdout.once("end", () => {
      if (this.child === child) this.handleStdoutEnd();
    });
    child.stderr.on("data", (chunk) => {
      if (this.child === child) this.handleStderr(chunk);
    });
    child.stderr.on("error", (error) => {
      if (this.child === child && this.state !== "stopping" && this.state !== "stopped") {
        this.handleProtocolFailure(
          fail("CODEX_DIAGNOSTIC_STREAM_FAILED", "Codex App Server diagnostics failed.", {
            cause: error,
          }),
        );
      }
    });
    child.stdin.on("error", (error) => {
      if (this.child === child && this.state !== "stopping" && this.state !== "stopped") {
        this.handleProtocolFailure(
          fail("CODEX_PROTOCOL_INPUT_FAILED", "Codex App Server input failed.", {
            cause: error,
          }),
        );
      }
    });
    child.once("error", (error) => {
      if (this.child !== child) return;
      this.settleExit({ code: null, signal: null, error });
      this.handleUnexpectedExit("CODEX_APP_SERVER_SPAWN_FAILED");
    });
    child.once("exit", (code, signal) => {
      if (this.child !== child) return;
      this.settleExit({ code, signal, error: null });
      if (this.state !== "stopping" && this.state !== "stopped") {
        this.handleUnexpectedExit("CODEX_APP_SERVER_CRASHED");
      }
    });
  }

  settleExit(result) {
    if (this.exitSettled) return;
    this.exitSettled = true;
    this.resolveExit?.(result);
    this.resolveExit = undefined;
  }

  handleUnexpectedExit(code) {
    if (this.state === "crashed" || this.state === "stopped") return;
    const error = fail(code, "Codex App Server stopped unexpectedly.");
    this.state = "crashed";
    this.initialization = undefined;
    this.rejectOutstanding(error);
    this.emit("crash", error);
  }

  handleStderr(chunk) {
    const bytes = Buffer.byteLength(chunk);
    const remaining = Math.max(0, this.maxStderrBytes - this.stderrBytes);
    const retained = Math.min(bytes, remaining);
    this.stderrBytes += retained;
    this.stderrDiscardedBytes += bytes - retained;
  }

  handleStdout(chunk) {
    if (this.state === "crashed" || this.state === "stopped" || this.state === "stopping") {
      return;
    }
    try {
      this.stdoutBuffer += this.stdoutDecoder.write(chunk);
      let newlineIndex = this.stdoutBuffer.indexOf("\n");
      while (newlineIndex >= 0) {
        let line = this.stdoutBuffer.slice(0, newlineIndex);
        this.stdoutBuffer = this.stdoutBuffer.slice(newlineIndex + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        this.handleLine(line);
        newlineIndex = this.stdoutBuffer.indexOf("\n");
      }
      if (Buffer.byteLength(this.stdoutBuffer, "utf8") > this.maxMessageBytes) {
        throw fail(
          "CODEX_PROTOCOL_MESSAGE_TOO_LARGE",
          "Codex App Server sent a message larger than the configured limit.",
        );
      }
    } catch (error) {
      this.handleProtocolFailure(error);
    }
  }

  handleStdoutEnd() {
    if (this.state === "crashed" || this.state === "stopped" || this.state === "stopping") {
      return;
    }
    const remainder = this.stdoutBuffer + this.stdoutDecoder.end();
    if (remainder.length > 0) {
      this.handleProtocolFailure(
        fail("CODEX_PROTOCOL_ERROR", "Codex App Server ended with an incomplete JSONL message."),
      );
      return;
    }
    this.handleProtocolFailure(
      fail("CODEX_PROTOCOL_EOF", "Codex App Server closed its protocol output unexpectedly."),
    );
  }

  handleLine(line) {
    if (line.length === 0) return;
    if (Buffer.byteLength(line, "utf8") > this.maxMessageBytes) {
      throw fail(
        "CODEX_PROTOCOL_MESSAGE_TOO_LARGE",
        "Codex App Server sent a message larger than the configured limit.",
      );
    }

    let message;
    try {
      message = JSON.parse(line);
    } catch (error) {
      throw fail("CODEX_PROTOCOL_ERROR", "Codex App Server sent invalid JSONL.", {
        cause: error,
      });
    }
    if (!isObject(message) || "jsonrpc" in message) {
      throw fail("CODEX_PROTOCOL_ERROR", "Codex App Server sent an invalid protocol message.");
    }

    if ("method" in message) {
      if (typeof message.method !== "string" || message.method.length > MAX_IDENTIFIER_LENGTH) {
        throw fail("CODEX_PROTOCOL_ERROR", "Codex App Server sent an invalid method name.");
      }
      if ("id" in message) this.handleServerRequest(message);
      else this.handleNotification(message);
      return;
    }

    if (
      "id" in message &&
      (("result" in message && !("error" in message)) ||
        ("error" in message && !("result" in message)))
    ) {
      this.handleResponse(message);
      return;
    }

    throw fail("CODEX_PROTOCOL_ERROR", "Codex App Server sent an unrecognized message.");
  }

  handleResponse(message) {
    const key = requestKey(message.id);
    const pending = this.pendingRequests.get(key);
    if (!pending) {
      if (Number.isSafeInteger(message.id) && message.id >= 1 && message.id < this.nextRequestId) {
        this.emit("lateResponse", Object.freeze({ id: message.id }));
        return;
      }
      throw fail("CODEX_PROTOCOL_ERROR", "Codex App Server responded to an unknown request.");
    }
    this.pendingRequests.delete(key);
    clearTimeout(pending.timer);

    if ("error" in message) {
      const rpcCode = isObject(message.error) ? message.error.code : "unknown";
      pending.reject(new CodexAppServerRpcError(pending.method, rpcCode));
      return;
    }
    pending.resolve(message.result);
  }

  handleNotification(message) {
    if (message.method === "turn/completed") this.recordTurnCompletion(message.params);
    this.emit("notification", Object.freeze({ method: message.method, params: message.params }));
  }

  handleServerRequest(message) {
    const key = requestKey(message.id);
    if (this.serverRequests.has(key)) {
      throw fail("CODEX_PROTOCOL_ERROR", "Codex App Server reused an active request id.");
    }
    if (this.serverRequests.size >= this.maxServerRequests) {
      this.#writeMessage({
        id: message.id,
        error: { code: -32_000, message: "Too many pending server requests." },
      });
      return;
    }
    this.emit(
      "serverRequestObserved",
      Object.freeze({ id: message.id, method: message.method, params: message.params }),
    );
    if (this.listenerCount("serverRequest") === 0) {
      const response = this.defaultServerRequestResponse(message);
      this.#writeMessage(response, () => this.emitAutoDeclinedServerRequest(message, response));
      return;
    }

    const timer = safeTimer(() => {
      if (!this.serverRequests.delete(key)) return;
      try {
        const response = this.defaultServerRequestResponse(message);
        this.#writeMessage(response, () => this.emitAutoDeclinedServerRequest(message, response));
      } catch (error) {
        this.handleProtocolFailure(error);
      }
    }, this.serverRequestTimeoutMs);
    this.serverRequests.set(key, {
      id: message.id,
      method: message.method,
      params: message.params,
      timer,
    });
    this.emit(
      "serverRequest",
      Object.freeze({ id: message.id, method: message.method, params: message.params }),
    );
  }

  respondToServerRequest(id, response) {
    const key = requestKey(id);
    const pending = this.serverRequests.get(key);
    if (!pending) {
      throw fail("CODEX_SERVER_REQUEST_NOT_FOUND", "The server request is no longer pending.");
    }
    if (!isObject(response) || "result" in response === "error" in response) {
      throw fail(
        "CODEX_ARGUMENT_INVALID",
        "A server response must contain exactly one of result or error.",
      );
    }
    if ("result" in response && response.result === undefined) {
      throw fail("CODEX_ARGUMENT_INVALID", "The server result response cannot be undefined.");
    }
    if ("result" in response && !isSafeServerDenial(pending.method, response.result)) {
      throw fail(
        "CODEX_SERVER_RESPONSE_DENIED",
        "Phase 8 permits only method-specific decline or cancel server responses.",
      );
    }

    let outbound;
    if ("error" in response) {
      if (
        !isObject(response.error) ||
        !Number.isSafeInteger(response.error.code) ||
        typeof response.error.message !== "string" ||
        response.error.message.length > 512
      ) {
        throw fail("CODEX_ARGUMENT_INVALID", "The server error response is invalid.");
      }
      outbound = { id: pending.id, error: response.error };
    } else {
      outbound = { id: pending.id, result: response.result };
    }

    this.#writeMessage(outbound, () => this.emitAutoDeclinedServerRequest(pending, outbound));
    this.serverRequests.delete(key);
    clearTimeout(pending.timer);
  }

  emitAutoDeclinedServerRequest(request, response) {
    if (!("result" in response) || !isSafeServerDenial(request.method, response.result)) return;
    this.emit(
      "serverRequestAutoDeclined",
      Object.freeze({ method: request.method, params: request.params }),
    );
  }

  defaultServerRequestResponse(message) {
    if (
      message.method === "item/commandExecution/requestApproval" ||
      message.method === "item/fileChange/requestApproval"
    ) {
      return { id: message.id, result: { decision: "decline" } };
    }
    if (message.method === "item/permissions/requestApproval") {
      return {
        id: message.id,
        result: { permissions: {}, scope: "turn", strictAutoReview: false },
      };
    }
    if (message.method === "mcpServer/elicitation/request") {
      return {
        id: message.id,
        result: { action: "decline", content: null, _meta: null },
      };
    }
    if (message.method === "applyPatchApproval" || message.method === "execCommandApproval") {
      return {
        id: message.id,
        result: {
          decision: { denied: { rejection: "Not approved by RBX Control Desktop" } },
        },
      };
    }
    return {
      id: message.id,
      error: { code: -32_601, message: "Client does not handle this server request." },
    };
  }

  handleProtocolFailure(error) {
    if (this.state === "crashed" || this.state === "stopped" || this.state === "stopping") {
      return;
    }
    const normalized =
      error instanceof CodexAppServerError
        ? error
        : fail("CODEX_PROTOCOL_ERROR", "Codex App Server protocol processing failed.", {
            cause: error,
          });
    this.state = "crashed";
    this.initialization = undefined;
    this.rejectOutstanding(normalized);
    if (this.child && this.child.exitCode === null && !this.child.killed) {
      this.child.kill("SIGTERM");
    }
    this.emit("crash", normalized);
  }

  #sendRequest(method, params, allowStarting = false) {
    if (this.state !== "ready" && !(allowStarting && this.state === "starting")) {
      return Promise.reject(fail("CODEX_APP_SERVER_NOT_READY", "Codex App Server is not ready."));
    }
    if (!this.protocolLock.supportedMethods.includes(method)) {
      return Promise.reject(
        fail("CODEX_METHOD_NOT_PINNED", `Method ${method} is not included in the protocol lock.`),
      );
    }
    if (this.pendingRequests.size >= this.maxPendingRequests) {
      return Promise.reject(
        fail("CODEX_REQUEST_LIMIT_REACHED", "Too many Codex App Server requests are pending."),
      );
    }

    const id = this.nextRequestId;
    this.nextRequestId += 1;
    const key = requestKey(id);
    return new Promise((resolve, reject) => {
      const timer = safeTimer(() => {
        if (!this.pendingRequests.delete(key)) return;
        reject(
          fail(
            "CODEX_REQUEST_TIMEOUT",
            `Codex App Server did not answer ${method} within the configured timeout.`,
          ),
        );
      }, this.requestTimeoutMs);
      this.pendingRequests.set(key, { method, resolve, reject, timer });
      try {
        this.#writeMessage({ id, method, params });
      } catch (error) {
        this.pendingRequests.delete(key);
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  #writeMessage(message, onWritten) {
    if (!this.child?.stdin || this.child.stdin.destroyed || !this.child.stdin.writable) {
      throw fail("CODEX_APP_SERVER_NOT_WRITABLE", "Codex App Server input is unavailable.");
    }
    if (this.inputBackpressured) {
      throw fail(
        "CODEX_APP_SERVER_BACKPRESSURE",
        "Codex App Server input is temporarily backpressured.",
      );
    }
    let serialized;
    try {
      serialized = JSON.stringify(message);
    } catch (error) {
      throw fail(
        "CODEX_PROTOCOL_SERIALIZATION_FAILED",
        "A protocol message could not be encoded.",
        {
          cause: error,
        },
      );
    }
    if (Buffer.byteLength(serialized, "utf8") > this.maxMessageBytes) {
      throw fail(
        "CODEX_PROTOCOL_MESSAGE_TOO_LARGE",
        "The outbound Codex App Server message exceeds the configured limit.",
      );
    }
    const child = this.child;
    const accepted = child.stdin.write(`${serialized}\n`, (error) => {
      if (error && this.child === child) {
        this.handleProtocolFailure(
          fail("CODEX_PROTOCOL_INPUT_FAILED", "Codex App Server input failed.", {
            cause: error,
          }),
        );
      } else if (this.child === child) onWritten?.();
    });
    if (!accepted) {
      this.inputBackpressured = true;
      child.stdin.once("drain", () => {
        if (this.child === child) this.inputBackpressured = false;
      });
    }
  }

  async ensureAllowedWorkingDirectory(cwd) {
    if (typeof cwd !== "string" || !path.isAbsolute(cwd)) {
      throw fail("CODEX_WORKING_DIRECTORY_INVALID", "cwd must be an absolute path.");
    }
    let canonicalCwd;
    try {
      canonicalCwd = await realpath(cwd);
      if (!(await stat(canonicalCwd)).isDirectory()) throw new Error("not a directory");
    } catch (error) {
      throw fail("CODEX_WORKING_DIRECTORY_INVALID", "cwd must identify an existing directory.", {
        cause: error,
      });
    }

    for (const root of this.allowedWorkingDirectories) {
      let canonicalRoot;
      try {
        canonicalRoot = await realpath(root);
      } catch {
        continue;
      }
      if (isPathWithinRoot(canonicalCwd, canonicalRoot, this.platform)) return canonicalCwd;
    }
    throw fail(
      "CODEX_WORKING_DIRECTORY_DENIED",
      "cwd is outside the configured working-directory roots.",
    );
  }

  assertApprovalPolicy(approvalPolicy) {
    if (!new Set(["never", "on-request", "untrusted"]).has(approvalPolicy)) {
      throw fail("CODEX_ARGUMENT_INVALID", "The approval policy is not supported.");
    }
    return approvalPolicy;
  }

  assertSandboxMode(sandbox) {
    if (!this.allowedSandboxModes.has(sandbox)) {
      throw fail("CODEX_SANDBOX_DENIED", `Sandbox mode ${String(sandbox)} is not enabled.`);
    }
    return sandbox;
  }

  async readAccount() {
    const response = await this.#sendRequest("account/read", { refreshToken: false });
    if (!isObject(response) || typeof response.requiresOpenaiAuth !== "boolean") {
      throw fail("CODEX_PROTOCOL_ERROR", "account/read returned an invalid response.");
    }
    const account = response.account;
    if (account === null) return { account: null, requiresOpenaiAuth: response.requiresOpenaiAuth };
    if (!isObject(account) || typeof account.type !== "string") {
      throw fail("CODEX_PROTOCOL_ERROR", "account/read returned an invalid account.");
    }
    if (account.type === "chatgpt") {
      return {
        account: { type: "chatgpt", planType: account.planType ?? null },
        requiresOpenaiAuth: response.requiresOpenaiAuth,
      };
    }
    if (account.type === "amazonBedrock") {
      return {
        account: {
          type: "amazonBedrock",
          usesCodexManagedCredentials: account.usesCodexManagedCredentials === true,
        },
        requiresOpenaiAuth: response.requiresOpenaiAuth,
      };
    }
    if (account.type === "apiKey") {
      return { account: { type: "apiKey" }, requiresOpenaiAuth: response.requiresOpenaiAuth };
    }
    throw fail("CODEX_PROTOCOL_ERROR", "account/read returned an unsupported account type.");
  }

  listModels({ cursor = null, limit = 50, includeHidden = false } = {}) {
    if (typeof includeHidden !== "boolean") {
      return Promise.reject(fail("CODEX_ARGUMENT_INVALID", "includeHidden must be boolean."));
    }
    return this.#sendRequest("model/list", {
      cursor: assertCursor(cursor),
      limit: assertPageLimit(limit),
      includeHidden,
    });
  }

  async listThreads({ cwd, cursor = null, limit = 50, archived = false } = {}) {
    if (typeof archived !== "boolean") {
      throw fail("CODEX_ARGUMENT_INVALID", "archived must be boolean.");
    }
    const canonicalCwd = await this.ensureAllowedWorkingDirectory(cwd);
    return this.#sendRequest("thread/list", {
      cursor: assertCursor(cursor),
      limit: assertPageLimit(limit),
      archived,
      cwd: canonicalCwd,
      useStateDbOnly: true,
    });
  }

  listMcpServers({ cursor = null, limit = 50, threadId = null } = {}) {
    if (threadId !== null) assertIdentifier(threadId, "threadId");
    return this.#sendRequest("mcpServerStatus/list", {
      cursor: assertCursor(cursor),
      limit: assertPageLimit(limit),
      detail: "full",
      threadId,
    });
  }

  async startThread({
    cwd,
    model,
    approvalPolicy = "never",
    sandbox = "read-only",
    ephemeral = false,
  }) {
    const canonicalCwd = await this.ensureAllowedWorkingDirectory(cwd);
    this.assertApprovalPolicy(approvalPolicy);
    this.assertSandboxMode(sandbox);
    if (model !== undefined) assertBoundedString(model, "model", 128);
    if (typeof ephemeral !== "boolean") {
      throw fail("CODEX_ARGUMENT_INVALID", "ephemeral must be boolean.");
    }
    const response = await this.#sendRequest("thread/start", {
      cwd: canonicalCwd,
      approvalPolicy,
      approvalsReviewer: "user",
      sandbox,
      ephemeral,
      ...(model === undefined ? {} : { model }),
    });
    await this.validateThreadResponse(response, {
      canonicalCwd,
      approvalPolicy,
      sandbox,
    });
    return response;
  }

  async resumeThread({ threadId, cwd, model, approvalPolicy = "never", sandbox = "read-only" }) {
    assertIdentifier(threadId, "threadId");
    const canonicalCwd = await this.ensureAllowedWorkingDirectory(cwd);
    this.assertApprovalPolicy(approvalPolicy);
    this.assertSandboxMode(sandbox);
    if (model !== undefined) assertBoundedString(model, "model", 128);
    const response = await this.#sendRequest("thread/resume", {
      threadId,
      cwd: canonicalCwd,
      approvalPolicy,
      approvalsReviewer: "user",
      sandbox,
      ...(model === undefined ? {} : { model }),
    });
    await this.validateThreadResponse(response, {
      canonicalCwd,
      approvalPolicy,
      sandbox,
      expectedThreadId: threadId,
    });
    return response;
  }

  async validateThreadResponse(
    response,
    { canonicalCwd, approvalPolicy, sandbox, expectedThreadId },
  ) {
    if (!isObject(response) || !isObject(response.thread)) {
      throw fail("CODEX_PROTOCOL_ERROR", "The thread response is invalid.");
    }
    const threadId = assertIdentifier(response.thread.id, "response.thread.id");
    if (expectedThreadId !== undefined && threadId !== expectedThreadId) {
      throw fail("CODEX_PROTOCOL_ERROR", "The resumed thread id does not match the request.");
    }
    const responseCwd = await this.ensureAllowedWorkingDirectory(response.cwd);
    const caseSensitive = this.platform !== "win32";
    const cwdMatches = caseSensitive
      ? responseCwd === canonicalCwd
      : responseCwd.toLowerCase() === canonicalCwd.toLowerCase();
    const expectedSandboxType = sandbox === "read-only" ? "readOnly" : "workspaceWrite";
    if (
      !cwdMatches ||
      response.approvalPolicy !== approvalPolicy ||
      response.approvalsReviewer !== "user" ||
      !isObject(response.sandbox) ||
      response.sandbox.type !== expectedSandboxType
    ) {
      throw fail(
        "CODEX_PROTOCOL_SAFETY_MISMATCH",
        "Codex App Server did not preserve the requested thread safety settings.",
      );
    }
  }

  async startTurn({
    threadId,
    cwd,
    text,
    model,
    effort,
    approvalPolicy = "never",
    networkAccess = false,
  }) {
    assertIdentifier(threadId, "threadId");
    const canonicalCwd = await this.ensureAllowedWorkingDirectory(cwd);
    assertBoundedString(text, "text", MAX_TEXT_LENGTH);
    this.assertApprovalPolicy(approvalPolicy);
    this.assertSandboxMode("read-only");
    if (networkAccess !== false) {
      throw fail("CODEX_NETWORK_ACCESS_DENIED", "Network access is disabled for safe turns.");
    }
    if (model !== undefined) assertBoundedString(model, "model", 128);
    if (effort !== undefined) assertBoundedString(effort, "effort", 32);
    const response = await this.#sendRequest("turn/start", {
      threadId,
      input: [{ type: "text", text, text_elements: [] }],
      cwd: canonicalCwd,
      approvalPolicy,
      approvalsReviewer: "user",
      sandboxPolicy: { type: "readOnly", networkAccess: false },
      ...(model === undefined ? {} : { model }),
      ...(effort === undefined ? {} : { effort }),
    });
    if (
      !isObject(response) ||
      !isObject(response.turn) ||
      typeof response.turn.id !== "string" ||
      !["inProgress", "completed", "interrupted", "failed"].includes(response.turn.status)
    ) {
      throw fail("CODEX_PROTOCOL_ERROR", "turn/start returned an invalid response.");
    }
    assertIdentifier(response.turn.id, "response.turn.id");
    return response;
  }

  interruptTurn({ threadId, turnId }) {
    assertIdentifier(threadId, "threadId");
    assertIdentifier(turnId, "turnId");
    return this.#sendRequest("turn/interrupt", { threadId, turnId }).then((response) => {
      if (!isObject(response) || Object.keys(response).length !== 0) {
        throw fail("CODEX_PROTOCOL_ERROR", "turn/interrupt returned an invalid response.");
      }
      return response;
    });
  }

  waitForTurnCompletion({ threadId, turnId, timeoutMs = 120_000 }) {
    assertIdentifier(threadId, "threadId");
    assertIdentifier(turnId, "turnId");
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) {
      return Promise.reject(
        fail("CODEX_ARGUMENT_INVALID", "timeoutMs must be from 1 through 600000."),
      );
    }
    const key = `${threadId}:${turnId}`;
    if (this.completions.has(key)) {
      const completion = this.completions.get(key);
      this.completions.delete(key);
      return Promise.resolve(completion);
    }
    if (this.state !== "ready") {
      return Promise.reject(fail("CODEX_APP_SERVER_NOT_READY", "Codex App Server is not ready."));
    }

    return new Promise((resolve, reject) => {
      const timer = safeTimer(() => {
        const waiters = this.completionWaiters.get(key);
        waiters?.delete(waiter);
        if (waiters?.size === 0) this.completionWaiters.delete(key);
        reject(fail("CODEX_TURN_TIMEOUT", "The Codex turn did not complete in time."));
      }, timeoutMs);
      const waiter = { resolve, reject, timer };
      const waiters = this.completionWaiters.get(key) ?? new Set();
      waiters.add(waiter);
      this.completionWaiters.set(key, waiters);
    });
  }

  recordTurnCompletion(params) {
    if (!isObject(params) || typeof params.threadId !== "string" || !isObject(params.turn)) {
      throw fail("CODEX_PROTOCOL_ERROR", "turn/completed contained invalid parameters.");
    }
    const threadId = assertIdentifier(params.threadId, "turn/completed threadId");
    const turnId = assertIdentifier(params.turn.id, "turn/completed turnId");
    if (!new Set(["completed", "interrupted", "failed"]).has(params.turn.status)) {
      throw fail("CODEX_PROTOCOL_ERROR", "turn/completed contained a nonterminal status.");
    }
    const key = `${threadId}:${turnId}`;
    const completion = Object.freeze({
      threadId,
      turn: Object.freeze({
        id: turnId,
        status: params.turn.status,
        error:
          isObject(params.turn.error) && typeof params.turn.error.message === "string"
            ? Object.freeze({ message: params.turn.error.message.slice(0, 2_048) })
            : null,
        startedAt: Number.isFinite(params.turn.startedAt) ? params.turn.startedAt : null,
        completedAt: Number.isFinite(params.turn.completedAt) ? params.turn.completedAt : null,
        durationMs: Number.isFinite(params.turn.durationMs) ? params.turn.durationMs : null,
      }),
    });
    const waiters = this.completionWaiters.get(key);
    if (!waiters) {
      this.completions.set(key, completion);
      while (this.completions.size > DEFAULT_MAX_COMPLETIONS) {
        this.completions.delete(this.completions.keys().next().value);
      }
      return;
    }
    this.completionWaiters.delete(key);
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(completion);
    }
  }

  rejectOutstanding(error) {
    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pendingRequests.clear();
    for (const pending of this.serverRequests.values()) clearTimeout(pending.timer);
    this.serverRequests.clear();
    for (const waiters of this.completionWaiters.values()) {
      for (const waiter of waiters) {
        clearTimeout(waiter.timer);
        waiter.reject(error);
      }
    }
    this.completionWaiters.clear();
    this.completions.clear();
  }

  async stopAfterFailure(error) {
    this.rejectOutstanding(error);
    if (!this.child) {
      this.state = "stopped";
      return;
    }
    try {
      await this.stop();
    } catch {
      this.state = "crashed";
    }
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
    const stoppingError = fail("CODEX_APP_SERVER_STOPPED", "Codex App Server was stopped.");
    this.rejectOutstanding(stoppingError);
    const child = this.child;
    if (!child) {
      this.state = "stopped";
      return;
    }

    if (!child.stdin.destroyed && child.stdin.writable) child.stdin.end();
    let exited = child.exitCode !== null || this.exitSettled;
    if (!exited && this.exitPromise) {
      exited = await settlesWithin(this.exitPromise, this.stopTimeoutMs);
    }
    if (!exited && child.exitCode === null && !child.killed) {
      child.kill("SIGTERM");
      if (this.exitPromise) {
        exited = await settlesWithin(this.exitPromise, 1_000);
      }
    }

    if (!exited) {
      this.state = "crashed";
      throw fail(
        "CODEX_APP_SERVER_STOP_TIMEOUT",
        "Codex App Server did not exit after bounded shutdown.",
      );
    }
    this.state = "stopped";
    this.initialization = undefined;
    this.child = undefined;
    this.inputBackpressured = false;
    this.stdoutBuffer = "";
    this.stdoutDecoder = new StringDecoder("utf8");
  }
}
