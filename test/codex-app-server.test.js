import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  CodexAppServerSupervisor,
  loadCodexProtocolLock,
  resolveCodexExecutable,
  verifyCodexExecutable,
} from "../src/codex-app-server.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const THREAD_ID = "019c-control-thread";
const TURN_ID = "019c-control-turn";

function makeProtocolLock(data = Buffer.from("test-codex-binary")) {
  return {
    schemaVersion: 1,
    cli: {
      version: "0.149.0-alpha.4.1",
      windowsX64: {
        standalonePath: "%LOCALAPPDATA%\\Programs\\OpenAI\\Codex\\bin\\codex.exe",
        bytes: data.length,
        sha256: createHash("sha256").update(data).digest("hex"),
      },
    },
    supportedMethods: [
      "initialize",
      "account/read",
      "model/list",
      "thread/list",
      "thread/start",
      "thread/resume",
      "turn/start",
      "turn/interrupt",
      "mcpServerStatus/list",
    ],
  };
}

class FakeChild extends EventEmitter {
  constructor(onRequest = () => {}, { exitOnInputEnd = true } = {}) {
    super();
    this.pid = 42_424;
    this.exitCode = null;
    this.killed = false;
    this.stdin = new PassThrough();
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    this.messages = [];
    this.inputBuffer = "";

    this.stdin.setEncoding("utf8");
    this.stdin.on("data", (chunk) => {
      this.inputBuffer += chunk;
      let newline = this.inputBuffer.indexOf("\n");
      while (newline >= 0) {
        const line = this.inputBuffer.slice(0, newline);
        this.inputBuffer = this.inputBuffer.slice(newline + 1);
        if (line.length > 0) {
          const message = JSON.parse(line);
          this.messages.push(message);
          setImmediate(() => onRequest(message, this));
        }
        newline = this.inputBuffer.indexOf("\n");
      }
    });
    this.stdin.once("finish", () => {
      if (exitOnInputEnd) setImmediate(() => this.exit(0, null));
    });
  }

  send(message) {
    this.stdout.write(`${JSON.stringify(message)}\n`);
  }

  exit(code, signal = null) {
    if (this.exitCode !== null) return;
    this.exitCode = code;
    setImmediate(() => this.emit("exit", code, signal));
  }

  kill(signal) {
    this.killed = true;
    this.exit(0, signal);
    return true;
  }
}

function initializeResponse(id) {
  return {
    id,
    result: {
      userAgent: "Codex Desktop/0.149.0-alpha.4.1 (Windows)",
      codexHome: "C:\\redacted",
      platformFamily: "windows",
      platformOs: "windows",
    },
  };
}

function createHarness({
  onRequest,
  childOptions,
  allowedWorkingDirectories = [ROOT],
  ...supervisorOptions
} = {}) {
  const child = new FakeChild((message, activeChild) => {
    if (message.method === "initialize") {
      activeChild.send(initializeResponse(message.id));
      return;
    }
    if (message.method === "initialized") return;
    onRequest?.(message, activeChild);
  }, childOptions);
  const spawnCalls = [];
  const supervisor = new CodexAppServerSupervisor({
    executablePath: "C:\\verified\\codex.exe",
    platform: "win32",
    protocolLock: makeProtocolLock(),
    allowedWorkingDirectories,
    resolveExecutable: async ({ explicitPath }) => ({ path: explicitPath, source: "explicit" }),
    verifyExecutable: async () => ({ bytes: 17, sha256: "a".repeat(64) }),
    spawnProcess: (...args) => {
      spawnCalls.push(args);
      return child;
    },
    ...supervisorOptions,
  });
  return { child, spawnCalls, supervisor };
}

function nextTask() {
  return new Promise((resolve) => setImmediate(resolve));
}

test("initializes over parameterless JSONL and pins the owned child process", async () => {
  const { child, spawnCalls, supervisor } = createHarness();
  const initialization = await supervisor.start();

  assert.match(initialization.userAgent, /0\.149\.0-alpha\.4\.1/);
  assert.equal(supervisor.diagnostics.state, "ready");
  assert.deepEqual(child.messages.slice(0, 2), [
    {
      id: 1,
      method: "initialize",
      params: {
        clientInfo: {
          name: "rbx-control-desktop",
          title: "RBX Control Desktop",
          version: "0.1.0",
        },
        capabilities: { experimentalApi: false, requestAttestation: false },
      },
    },
    { method: "initialized" },
  ]);
  assert.equal(
    child.messages.some((message) => "jsonrpc" in message),
    false,
  );
  assert.deepEqual(spawnCalls[0][1], ["app-server", "--stdio"]);
  assert.deepEqual(spawnCalls[0][2].stdio, ["pipe", "pipe", "pipe"]);
  assert.equal(spawnCalls[0][2].shell, false);
  assert.equal(spawnCalls[0][2].windowsHide, true);

  await supervisor.stop();
  assert.equal(supervisor.diagnostics.state, "stopped");
});

test("exposes only bounded read wrappers and removes account email", async () => {
  const { child, supervisor } = createHarness({
    onRequest(message, activeChild) {
      if (message.method === "account/read") {
        activeChild.send({
          id: message.id,
          result: {
            account: { type: "chatgpt", email: "private@example.com", planType: "pro" },
            requiresOpenaiAuth: true,
          },
        });
      } else {
        activeChild.send({ id: message.id, result: { data: [], nextCursor: null } });
      }
    },
  });
  await supervisor.start();

  assert.deepEqual(await supervisor.readAccount(), {
    account: { type: "chatgpt", planType: "pro" },
    requiresOpenaiAuth: true,
  });
  await supervisor.listModels({ limit: 7 });
  await supervisor.listThreads({ cwd: ROOT, limit: 8 });
  await supervisor.listMcpServers({ limit: 9 });

  const requests = child.messages.slice(2);
  assert.deepEqual(
    requests.map(({ method }) => method),
    ["account/read", "model/list", "thread/list", "mcpServerStatus/list"],
  );
  assert.deepEqual(requests[0].params, { refreshToken: false });
  assert.equal(requests[2].params.useStateDbOnly, true);
  assert.equal(requests[2].params.cwd, await realpath(ROOT));
  assert.equal(requests[3].params.detail, "full");
  assert.equal(
    JSON.stringify(await supervisor.readAccount()).includes("private@example.com"),
    false,
  );

  await supervisor.stop();
});

test("creates, resumes, streams, completes, and interrupts a safe read-only turn", async () => {
  const canonicalRoot = await realpath(ROOT);
  const notifications = [];
  const { child, supervisor } = createHarness({
    onRequest(message, activeChild) {
      if (message.method === "thread/start" || message.method === "thread/resume") {
        activeChild.send({
          id: message.id,
          result: {
            thread: { id: THREAD_ID },
            model: "gpt-test",
            modelProvider: "openai",
            cwd: canonicalRoot,
            approvalPolicy: "never",
            approvalsReviewer: "user",
            sandbox: { type: "readOnly", networkAccess: false },
          },
        });
      } else if (message.method === "turn/start") {
        activeChild.send({
          id: message.id,
          result: { turn: { id: TURN_ID, status: "inProgress" } },
        });
      } else if (message.method === "turn/interrupt") {
        activeChild.send({ id: message.id, result: {} });
      }
    },
  });
  supervisor.on("notification", (notification) => notifications.push(notification));
  await supervisor.start();

  const started = await supervisor.startThread({ cwd: ROOT, ephemeral: true });
  assert.equal(started.thread.id, THREAD_ID);
  const turn = await supervisor.startTurn({
    threadId: THREAD_ID,
    cwd: ROOT,
    text: "Reply with a fixed token.",
  });
  assert.equal(turn.turn.id, TURN_ID);
  child.send({
    method: "turn/completed",
    params: { threadId: THREAD_ID, turn: { id: TURN_ID, status: "completed" } },
  });
  const completion = await supervisor.waitForTurnCompletion({
    threadId: THREAD_ID,
    turnId: TURN_ID,
  });
  assert.equal(completion.turn.status, "completed");

  const resumed = await supervisor.resumeThread({ threadId: THREAD_ID, cwd: ROOT });
  assert.equal(resumed.thread.id, THREAD_ID);
  assert.deepEqual(await supervisor.interruptTurn({ threadId: THREAD_ID, turnId: TURN_ID }), {});
  assert.equal(notifications.at(-1).method, "turn/completed");

  const turnRequest = child.messages.find((message) => message.method === "turn/start");
  assert.deepEqual(turnRequest.params.input, [
    { type: "text", text: "Reply with a fixed token.", text_elements: [] },
  ]);
  assert.equal(turnRequest.params.approvalsReviewer, "user");
  assert.deepEqual(turnRequest.params.sandboxPolicy, {
    type: "readOnly",
    networkAccess: false,
  });

  await supervisor.stop();
});

test("declines known approval requests and rejects unknown requests when unhandled", async () => {
  const { child, supervisor } = createHarness();
  await supervisor.start();
  const declined = [];
  supervisor.on("serverRequestAutoDeclined", (event) => declined.push(event));

  child.send({
    id: "approval-1",
    method: "item/commandExecution/requestApproval",
    params: { threadId: THREAD_ID, turnId: TURN_ID },
  });
  child.send({ id: "unknown-1", method: "account/chatgptAuthTokens/refresh", params: {} });
  await nextTask();

  assert.deepEqual(child.messages.at(-2), {
    id: "approval-1",
    result: { decision: "decline" },
  });
  assert.deepEqual(child.messages.at(-1), {
    id: "unknown-1",
    error: { code: -32_601, message: "Client does not handle this server request." },
  });
  assert.deepEqual(declined, [
    {
      method: "item/commandExecution/requestApproval",
      params: { threadId: THREAD_ID, turnId: TURN_ID },
    },
  ]);
  await supervisor.stop();
});

test("does not report an automatic decline when the denial write fails", async () => {
  const { child, supervisor } = createHarness();
  await supervisor.start();
  const declined = [];
  supervisor.on("serverRequestAutoDeclined", (event) => declined.push(event));
  const crashed = new Promise((resolve) => supervisor.once("crash", resolve));
  child.stdin.write = () => {
    throw new Error("simulated transport write failure");
  };

  child.send({
    id: "approval-write-failure",
    method: "item/commandExecution/requestApproval",
    params: { threadId: THREAD_ID, turnId: TURN_ID },
  });
  await crashed;

  assert.deepEqual(declined, []);
  assert.equal(supervisor.diagnostics.state, "crashed");
  await supervisor.stop();
});

test("a handled server request is explicit and single-use", async () => {
  const { child, supervisor } = createHarness();
  await supervisor.start();
  let request;
  const declined = [];
  supervisor.on("serverRequestAutoDeclined", (event) => declined.push(event));
  supervisor.on("serverRequest", (incoming) => {
    request = incoming;
  });

  child.send({
    id: 99,
    method: "item/fileChange/requestApproval",
    params: { reason: "test" },
  });
  await nextTask();
  assert.equal(request.method, "item/fileChange/requestApproval");
  assert.throws(
    () => supervisor.respondToServerRequest(request.id, { result: { decision: "accept" } }),
    (error) => error.code === "CODEX_SERVER_RESPONSE_DENIED",
  );
  supervisor.respondToServerRequest(request.id, { result: { decision: "decline" } });
  assert.deepEqual(child.messages.at(-1), { id: 99, result: { decision: "decline" } });
  await nextTask();
  assert.deepEqual(declined, [
    { method: "item/fileChange/requestApproval", params: { reason: "test" } },
  ]);
  assert.throws(
    () => supervisor.respondToServerRequest(99, { result: { decision: "accept" } }),
    (error) => error.code === "CODEX_SERVER_REQUEST_NOT_FOUND",
  );
  await supervisor.stop();
});

test("fails closed on an oversized JSONL message", async () => {
  const { child, supervisor } = createHarness({ maxMessageBytes: 512 });
  await supervisor.start();
  const crashed = new Promise((resolve) => supervisor.once("crash", resolve));
  child.send({ method: "warning", params: { text: "x".repeat(700) } });

  const error = await crashed;
  assert.equal(error.code, "CODEX_PROTOCOL_MESSAGE_TOO_LARGE");
  assert.equal(supervisor.diagnostics.state, "crashed");
  await supervisor.stop();
});

test("request timeout clears the pending request", async () => {
  let accountRequest;
  const { child, supervisor } = createHarness({
    requestTimeoutMs: 20,
    onRequest(message) {
      if (message.method === "account/read") accountRequest = message;
    },
  });
  await supervisor.start();
  let lateResponseCount = 0;
  supervisor.on("lateResponse", () => {
    lateResponseCount += 1;
  });
  await assert.rejects(supervisor.readAccount(), (error) => error.code === "CODEX_REQUEST_TIMEOUT");
  assert.equal(supervisor.diagnostics.pendingRequests, 0);
  child.send({
    id: accountRequest.id,
    result: { account: null, requiresOpenaiAuth: true },
  });
  await nextTask();
  assert.equal(lateResponseCount, 1);
  assert.equal(supervisor.diagnostics.state, "ready");
  await supervisor.stop();
});

test("unexpected protocol EOF fails closed", async () => {
  const { child, supervisor } = createHarness();
  await supervisor.start();
  const crashed = new Promise((resolve) => supervisor.once("crash", resolve));
  child.stdout.end();

  const error = await crashed;
  assert.equal(error.code, "CODEX_PROTOCOL_EOF");
  assert.equal(supervisor.diagnostics.state, "crashed");
  await supervisor.stop();
});

test("stdin EPIPE is owned and converted into a transport failure", async () => {
  const { child, supervisor } = createHarness();
  await supervisor.start();
  const crashed = new Promise((resolve) => supervisor.once("crash", resolve));
  const epipe = Object.assign(new Error("simulated EPIPE"), { code: "EPIPE" });
  child.stdin.emit("error", epipe);

  const error = await crashed;
  assert.equal(error.code, "CODEX_PROTOCOL_INPUT_FAILED");
  assert.equal(supervisor.diagnostics.state, "crashed");
  await supervisor.stop();
});

test("stdout and stderr stream errors are owned transport failures", async () => {
  for (const [streamName, expectedCode] of [
    ["stdout", "CODEX_PROTOCOL_OUTPUT_FAILED"],
    ["stderr", "CODEX_DIAGNOSTIC_STREAM_FAILED"],
  ]) {
    const { child, supervisor } = createHarness();
    await supervisor.start();
    const crashed = new Promise((resolve) => supervisor.once("crash", resolve));
    child[streamName].emit("error", new Error(`simulated ${streamName} failure`));

    const error = await crashed;
    assert.equal(error.code, expectedCode);
    assert.equal(supervisor.diagnostics.state, "crashed");
    await supervisor.stop();
  }
});

test("shutdown drains late protocol output without converting it into a crash", async () => {
  let accountRequest;
  const { child, supervisor } = createHarness({
    childOptions: { exitOnInputEnd: false },
    stopTimeoutMs: 100,
    onRequest(message) {
      if (message.method === "account/read") accountRequest = message;
    },
  });
  await supervisor.start();
  let crashCount = 0;
  supervisor.on("crash", () => {
    crashCount += 1;
  });
  const originalWrite = child.stdin.write.bind(child.stdin);
  let delayedWriteCallback;
  child.stdin.write = (chunk, callback) => {
    if (String(chunk).includes('"account/read"')) {
      delayedWriteCallback = callback;
      return originalWrite(chunk);
    }
    return originalWrite(chunk, callback);
  };
  const pending = supervisor.readAccount();
  await nextTask();
  const pendingStopped = assert.rejects(
    pending,
    (error) => error.code === "CODEX_APP_SERVER_STOPPED",
  );
  const stopping = supervisor.stop();
  delayedWriteCallback(Object.assign(new Error("shutdown EPIPE"), { code: "EPIPE" }));
  child.send({
    id: accountRequest.id,
    result: { account: null, requiresOpenaiAuth: true },
  });
  child.exit(0, null);

  await pendingStopped;
  await stopping;
  assert.equal(crashCount, 0);
  assert.equal(supervisor.diagnostics.state, "stopped");
});

test("an unexpected crash rejects requests and completion waiters", async () => {
  const { child, supervisor } = createHarness();
  await supervisor.start();
  const pendingRequest = supervisor.readAccount();
  const pendingCompletion = supervisor.waitForTurnCompletion({
    threadId: THREAD_ID,
    turnId: TURN_ID,
  });
  child.exit(7, null);

  await assert.rejects(pendingRequest, (error) => error.code === "CODEX_APP_SERVER_CRASHED");
  await assert.rejects(pendingCompletion, (error) => error.code === "CODEX_APP_SERVER_CRASHED");
  assert.equal(supervisor.diagnostics.state, "crashed");
  await assert.rejects(
    supervisor.start(),
    (error) => error.code === "CODEX_APP_SERVER_REQUIRES_STOP",
  );
  await supervisor.stop();
});

test("rejects outside-root and junction-escaped working directories", async () => {
  const outside = await mkdtemp(path.join(os.tmpdir(), "rbx-control-outside-"));
  const allowed = await mkdtemp(path.join(os.tmpdir(), "rbx-control-allowed-"));
  const link = path.join(allowed, "escape");
  await symlink(outside, link, "junction");
  const { supervisor } = createHarness({ allowedWorkingDirectories: [allowed] });
  try {
    await supervisor.start();
    await assert.rejects(
      supervisor.startThread({ cwd: outside }),
      (error) => error.code === "CODEX_WORKING_DIRECTORY_DENIED",
    );
    await assert.rejects(
      supervisor.startThread({ cwd: link }),
      (error) => error.code === "CODEX_WORKING_DIRECTORY_DENIED",
    );
    await supervisor.stop();
  } finally {
    await rm(allowed, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("verifies the pinned executable hash and rejects WindowsApps", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "rbx-control-codex-"));
  const executable = path.join(temporary, "codex.exe");
  const bytes = Buffer.from("verified-test-executable");
  const lock = makeProtocolLock(bytes);
  await writeFile(executable, bytes);
  try {
    assert.deepEqual(await verifyCodexExecutable(executable, lock), {
      bytes: bytes.length,
      sha256: lock.cli.windowsX64.sha256,
    });
    await writeFile(executable, Buffer.from("mismatch"));
    await assert.rejects(
      verifyCodexExecutable(executable, lock),
      (error) => error.code === "CODEX_EXECUTABLE_MISMATCH",
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }

  await assert.rejects(
    resolveCodexExecutable({
      explicitPath:
        "C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.0_x64__test\\app\\resources\\codex.exe",
      platform: "win32",
      protocolLock: makeProtocolLock(),
    }),
    (error) => error.code === "CODEX_EXECUTABLE_WINDOWS_APPS_UNUSABLE",
  );
});

test("the checked-in protocol lock marks the volatile desktop copy explicit-only", async () => {
  const lock = await loadCodexProtocolLock();
  assert.equal(
    lock.cli.windowsX64.standalonePath,
    "%LOCALAPPDATA%\\Programs\\OpenAI\\Codex\\bin\\codex.exe",
  );
  assert.equal(lock.cli.windowsX64.verifiedDevelopmentFallback.implicitUseAllowed, false);
});

test("stop is idempotent and force-terminates only its owned child after the grace period", async () => {
  const { child, supervisor } = createHarness({
    childOptions: { exitOnInputEnd: false },
    stopTimeoutMs: 20,
  });
  await supervisor.start();
  await Promise.all([supervisor.stop(), supervisor.stop()]);
  assert.equal(child.killed, true);
  assert.equal(supervisor.diagnostics.state, "stopped");
});

test("stop cancels a start before spawning a child", async () => {
  let releaseResolution;
  let spawnCount = 0;
  const resolution = new Promise((resolve) => {
    releaseResolution = resolve;
  });
  const supervisor = new CodexAppServerSupervisor({
    executablePath: "C:\\verified\\codex.exe",
    platform: "win32",
    protocolLock: makeProtocolLock(),
    allowedWorkingDirectories: [ROOT],
    resolveExecutable: () => resolution,
    verifyExecutable: async () => ({}),
    spawnProcess: () => {
      spawnCount += 1;
      return new FakeChild();
    },
  });

  const starting = supervisor.start();
  await nextTask();
  await supervisor.stop();
  releaseResolution({ path: "C:\\verified\\codex.exe", source: "explicit" });
  await assert.rejects(starting, (error) => error.code === "CODEX_APP_SERVER_START_CANCELLED");
  assert.equal(spawnCount, 0);
  assert.equal(supervisor.diagnostics.state, "stopped");
});
