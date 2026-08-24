import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import {
  CONTROL_HOST_LIMITS,
  ControlHostSupervisor,
  createControlHostEnvironment,
  resolveControlHostExecutable,
  terminateOwnedControlHostTree,
} from "../src/control-host-supervisor.js";

const FINGERPRINT = "fnv1a64:0123456789abcdef";
const SESSION_NONCE = "session_0123456789abcdef";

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
      if (exitOnInputEnd) setImmediate(() => this.exit(0));
    });
  }

  send(message) {
    this.stdout.write(`${JSON.stringify(message)}\n`);
  }

  sendBytes(bytes) {
    this.stdout.write(bytes);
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

function initializeResult(extra = {}) {
  const protocolVersion = extra.protocolVersion ?? "1.1";
  return {
    protocolVersion,
    protocolFingerprint: FINGERPRINT,
    serverName: "roblox-control",
    serverVersion: "0.1.0",
    sessionNonce: SESSION_NONCE,
    implementedCapabilities:
      protocolVersion === "1.0"
        ? ["notifications", "cancellation", "read_only_observation"]
        : ["notifications", "cancellation", "read_only_observation", "context_read_only"],
    limits: { ...CONTROL_HOST_LIMITS },
    initializedAtMs: 1_800_000_000_000,
    ...extra,
  };
}

function createHarness({
  onRequest,
  childOptions,
  protocolVersion = "1.1",
  initialize = initializeResult({ protocolVersion }),
  ...options
} = {}) {
  const child = new FakeChild((message, activeChild) => {
    if (message.method === "initialize") {
      if (initialize !== null) {
        activeChild.send({ jsonrpc: "2.0", id: message.id, result: initialize });
      }
      return;
    }
    onRequest?.(message, activeChild);
  }, childOptions);
  const spawnCalls = [];
  const terminated = [];
  const supervisor = new ControlHostSupervisor({
    executablePath: "C:\\verified\\roblox-control.exe",
    applicationRoot: "C:\\verified\\application",
    platform: "win32",
    resolveExecutable: async ({ explicitPath }) => ({ path: explicitPath, source: "explicit" }),
    loadProtocolDefinition: async () => ({
      protocolVersion,
      protocolFingerprint: FINGERPRINT,
    }),
    spawnProcess: (...args) => {
      spawnCalls.push(args);
      return child;
    },
    terminateProcessTree: async (ownedChild) => {
      terminated.push(ownedChild);
      ownedChild.kill("SIGKILL");
    },
    stopTimeoutMs: 30,
    ...options,
  });
  return { child, spawnCalls, supervisor, terminated };
}

const nextTask = () => new Promise((resolve) => setImmediate(resolve));

const CONTROL_HOST_PATH_ENVIRONMENT = Object.freeze({
  RBX_CONTROL_WORKSPACE_ROOT: "D:\\RBX Control Workspace",
  RBX_CONTROL_TOOLS_ROOT: "D:\\RBX Control Workspace\\Tools",
  RBX_CONTROL_PROJECT_ROOT: "E:\\Roblox Projects\\Smoke",
  RBX_CONTROL_DOCS_CACHE_ROOT: "F:\\RBX Docs Cache",
});

test("resolves only the exact explicit host binary and never searches PATH", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "rbx-control-host-"));
  const executable = path.join(directory, process.platform === "win32" ? "host.exe" : "host");
  await writeFile(executable, "test");
  try {
    assert.deepEqual(await resolveControlHostExecutable({ explicitPath: executable }), {
      path: await realpath(executable),
      source: "explicit",
    });
    await assert.rejects(
      resolveControlHostExecutable({ explicitPath: "roblox-control.exe" }),
      (error) => error.code === "RBX_HOST_EXECUTABLE_PATH_INVALID",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("spawns the exact owned binary with fixed arguments, narrow environment, and shell false", async () => {
  const { child, spawnCalls, supervisor } = createHarness({
    environment: {
      SystemRoot: "C:\\Windows",
      COMSPEC: "C:\\Windows\\System32\\cmd.exe",
      SECRET_VALUE: "must-not-propagate",
    },
  });
  const initialized = await supervisor.start();

  assert.equal(initialized.sessionNonce, SESSION_NONCE);
  assert.deepEqual(spawnCalls[0].slice(0, 2), [
    "C:\\verified\\roblox-control.exe",
    ["host", "--stdio"],
  ]);
  assert.equal(spawnCalls[0][2].shell, false);
  assert.equal(spawnCalls[0][2].windowsHide, true);
  assert.deepEqual(spawnCalls[0][2].stdio, ["pipe", "pipe", "pipe"]);
  assert.equal(spawnCalls[0][2].env.SECRET_VALUE, undefined);
  assert.deepEqual(child.messages[0], {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "1.1",
      clientName: "rbx-control-desktop",
      clientVersion: "0.1.0",
      capabilities: {
        notifications: true,
        cancellation: true,
        contextReadOnly: true,
        required: ["notifications", "cancellation", "context_read_only"],
      },
    },
  });
  await supervisor.stop();
});

test("forwards only validated path overrides in development and packaged layouts", async () => {
  for (const layout of [
    {
      name: "development",
      applicationRoot: "C:\\Workspace\\RBXControl",
      resourcesPath: "C:\\Workspace\\RBXControl\\resources",
      isPackaged: false,
      executable: "C:\\Workspace\\RBXControl\\target\\release\\roblox-control.exe",
    },
    {
      name: "packaged",
      applicationRoot: "C:\\Program Files\\RBX Control\\resources\\app",
      resourcesPath: "C:\\Program Files\\RBX Control\\resources",
      isPackaged: true,
      executable: "C:\\Program Files\\RBX Control\\resources\\bin\\roblox-control.exe",
    },
  ]) {
    const resolveCalls = [];
    const { spawnCalls, supervisor } = createHarness({
      executablePath: undefined,
      applicationRoot: layout.applicationRoot,
      resourcesPath: layout.resourcesPath,
      isPackaged: layout.isPackaged,
      environment: {
        SystemRoot: "C:\\Windows",
        PATH: "C:\\untrusted",
        TOKEN: "secret",
        RBX_CONTROL_UNREVIEWED_ROOT: "G:\\must-not-propagate",
        ...CONTROL_HOST_PATH_ENVIRONMENT,
      },
      resolveExecutable: async (options) => {
        resolveCalls.push(options);
        return { path: layout.executable, source: layout.name };
      },
    });

    try {
      await supervisor.start();
      assert.equal(resolveCalls.length, 1, layout.name);
      assert.equal(resolveCalls[0].applicationRoot, layout.applicationRoot, layout.name);
      assert.equal(resolveCalls[0].resourcesPath, layout.resourcesPath, layout.name);
      assert.equal(resolveCalls[0].isPackaged, layout.isPackaged, layout.name);
      assert.equal(spawnCalls[0][2].cwd, layout.applicationRoot, layout.name);
      assert.deepEqual(
        spawnCalls[0][2].env,
        {
          RUST_BACKTRACE: "0",
          SystemRoot: "C:\\Windows",
          ...CONTROL_HOST_PATH_ENVIRONMENT,
        },
        layout.name,
      );
      assert.equal(spawnCalls[0][2].env.PATH, undefined, layout.name);
      assert.equal(spawnCalls[0][2].env.TOKEN, undefined, layout.name);
      assert.equal(spawnCalls[0][2].env.RBX_CONTROL_UNREVIEWED_ROOT, undefined, layout.name);
    } finally {
      await supervisor.stop();
    }
  }
});

test("retains explicit Host Protocol v1.0 negotiation without exposing context methods", async () => {
  const { child, supervisor } = createHarness({ protocolVersion: "1.0" });
  const initialized = await supervisor.start();
  assert.equal(initialized.protocolVersion, "1.0");
  assert.deepEqual(child.messages[0].params, {
    protocolVersion: "1.0",
    clientName: "rbx-control-desktop",
    clientVersion: "0.1.0",
    capabilities: {
      notifications: true,
      cancellation: true,
      required: ["notifications", "cancellation"],
    },
  });
  await assert.rejects(
    supervisor.resolveContext(SESSION_NONCE, "What context applies?"),
    (error) => error.code === "RBX_HOST_PROTOCOL_INCOMPATIBLE",
  );
  await supervisor.stop();
});

test("sends only the reviewed bounded context resolve operation on Host Protocol v1.1", async () => {
  const question = "How should I package the Windows desktop application?";
  const projectToken = "project_0123456789abcdef";
  const expected = { projectToken, question, routes: [] };
  const { child, supervisor } = createHarness({
    onRequest(message, activeChild) {
      if (message.method === "context/resolve") {
        activeChild.send({ jsonrpc: "2.0", id: message.id, result: expected });
      }
    },
  });
  await supervisor.start();
  assert.deepEqual(await supervisor.resolveContext(projectToken, question), expected);
  assert.deepEqual(child.messages.at(-1), {
    jsonrpc: "2.0",
    id: 2,
    method: "context/resolve",
    params: { projectToken, question },
  });
  assert.throws(
    () => supervisor.resolveContext(projectToken, "🚗".repeat(300)),
    (error) => error.code === "RBX_HOST_PROTOCOL_ERROR",
  );
  await supervisor.stop();
});

test("bounds stderr accounting and records every discarded byte", async () => {
  const { child, supervisor } = createHarness();
  await supervisor.start();

  child.stderr.write(Buffer.alloc(CONTROL_HOST_LIMITS.stderrCaptureBytes - 10, 0x61));
  child.stderr.write(Buffer.alloc(25, 0x62));
  child.stderr.write(Buffer.alloc(10, 0x63));

  assert.equal(supervisor.diagnostics.stderrBytes, CONTROL_HOST_LIMITS.stderrCaptureBytes);
  assert.equal(supervisor.diagnostics.stderrDiscardedBytes, 25);
  await supervisor.stop();
});

test("accepts bounded unknown optional initialize fields and validates every required limit", async () => {
  const { supervisor } = createHarness({
    initialize: initializeResult({ optionalFeature: { enabled: false } }),
  });
  const initialization = await supervisor.start();
  assert.equal(initialization.optionalFeature, undefined);
  assert.deepEqual(initialization.limits, CONTROL_HOST_LIMITS);
  await supervisor.stop();
});

test("fails closed on protocol fingerprint and version mismatches", async () => {
  for (const initialize of [
    initializeResult({ protocolVersion: "2.0" }),
    initializeResult({ protocolFingerprint: "fnv1a64:ffffffffffffffff" }),
  ]) {
    const { supervisor, terminated } = createHarness({ initialize });
    await assert.rejects(
      supervisor.start(),
      (error) => error.code === "RBX_HOST_PROTOCOL_INCOMPATIBLE",
    );
    assert.equal(terminated.length, 1);
    assert.equal(supervisor.diagnostics.state, "stopped");
  }
});

test("retains a failed startup child when exact tree termination cannot confirm exit", async () => {
  const { child, supervisor } = createHarness({
    initialize: initializeResult({ protocolVersion: "2.0" }),
    childOptions: { exitOnInputEnd: false },
    stopTimeoutMs: 15,
    terminateProcessTree: async () => {},
  });

  await assert.rejects(supervisor.start(), (error) => error.code === "RBX_HOST_STOP_TIMEOUT");
  assert.equal(supervisor.diagnostics.state, "crashed");
  assert.equal(supervisor.child, child);
  assert.equal(child.exitCode, null);
  assert.equal(child.killed, false);
  await assert.rejects(supervisor.start(), (error) => error.code === "RBX_HOST_REQUIRES_STOP");

  child.exit(0);
  await supervisor.stop();
  assert.equal(supervisor.diagnostics.state, "stopped");
  assert.equal(supervisor.child, undefined);
});

test("does not treat a child error as confirmed process exit during startup cleanup", async () => {
  let child;
  const harness = createHarness({
    initialize: initializeResult({ protocolVersion: "2.0" }),
    childOptions: { exitOnInputEnd: false },
    stopTimeoutMs: 15,
    terminateProcessTree: async (ownedChild) => {
      child = ownedChild;
      ownedChild.emit("error", new Error("kill failed"));
    },
  });

  await assert.rejects(
    harness.supervisor.start(),
    (error) => error.code === "RBX_HOST_STOP_TIMEOUT",
  );
  assert.equal(child, harness.child);
  assert.equal(harness.supervisor.diagnostics.state, "crashed");
  assert.equal(harness.supervisor.child, harness.child);
  assert.equal(harness.child.exitCode, null);

  await assert.rejects(
    harness.supervisor.stop(),
    (error) => error.code === "RBX_HOST_STOP_TIMEOUT",
  );
  assert.equal(harness.supervisor.diagnostics.state, "crashed");
  assert.equal(harness.supervisor.child, harness.child);

  harness.child.exit(0);
  await harness.supervisor.stop();
});

test("a rejected startup termination retains ownership and allows a later cleanup retry", async () => {
  let terminationCalls = 0;
  const { child, supervisor } = createHarness({
    initialize: initializeResult({ protocolVersion: "2.0" }),
    childOptions: { exitOnInputEnd: false },
    stopTimeoutMs: 15,
    terminateProcessTree: async (ownedChild) => {
      terminationCalls += 1;
      if (terminationCalls === 1) throw new Error("kill denied");
      ownedChild.kill("SIGKILL");
    },
  });

  await assert.rejects(supervisor.start(), (error) => error.code === "RBX_HOST_STOP_FAILED");
  assert.equal(supervisor.diagnostics.state, "crashed");
  assert.equal(supervisor.child, child);
  assert.equal(terminationCalls, 1);

  await supervisor.stop();
  assert.equal(supervisor.diagnostics.state, "stopped");
  assert.equal(supervisor.child, undefined);
  assert.equal(terminationCalls, 2);
});

test("a rejected ready-host termination never wedges stop and can be retried", async () => {
  let terminationCalls = 0;
  const { child, supervisor } = createHarness({
    childOptions: { exitOnInputEnd: false },
    stopTimeoutMs: 15,
    terminateProcessTree: async (ownedChild) => {
      terminationCalls += 1;
      if (terminationCalls === 1) throw new Error("kill denied");
      ownedChild.kill("SIGKILL");
    },
  });
  await supervisor.start();

  await assert.rejects(supervisor.stop(), (error) => error.code === "RBX_HOST_STOP_FAILED");
  assert.equal(supervisor.diagnostics.state, "crashed");
  assert.equal(supervisor.child, child);
  assert.equal(terminationCalls, 1);

  await supervisor.stop();
  assert.equal(supervisor.diagnostics.state, "stopped");
  assert.equal(supervisor.child, undefined);
  assert.equal(terminationCalls, 2);
});

test("initialization timeout sends cancellation and cleans up the exact child", async () => {
  const { child, supervisor, terminated } = createHarness({
    initialize: null,
    startupTimeoutMs: 20,
  });
  await assert.rejects(supervisor.start(), (error) => error.code === "RBX_HOST_TIMEOUT");
  assert.equal(
    child.messages.some((message) => message.method === "$/cancelRequest"),
    true,
  );
  assert.deepEqual(terminated, [child]);
});

test("rejects notifications before initialization completes", async () => {
  const { child, supervisor } = createHarness({ initialize: null });
  const starting = supervisor.start();
  await nextTask();
  child.send({
    jsonrpc: "2.0",
    method: "host/statusChanged",
    params: { sessionNonce: SESSION_NONCE, sequence: 1, atMs: 1 },
  });
  await assert.rejects(starting, (error) => error.code === "RBX_HOST_PROTOCOL_ERROR");
});

test("malformed, oversized, duplicate, and unknown responses fail the protocol closed", async (t) => {
  await t.test("malformed JSON", async () => {
    const { child, supervisor } = createHarness();
    await supervisor.start();
    const crashed = new Promise((resolve) => supervisor.once("crash", resolve));
    child.sendBytes(Buffer.from("{not-json}\n"));
    assert.equal((await crashed).code, "RBX_HOST_PROTOCOL_ERROR");
    await supervisor.stop();
  });
  await t.test("oversized line", async () => {
    const { child, supervisor } = createHarness();
    await supervisor.start();
    const crashed = new Promise((resolve) => supervisor.once("crash", resolve));
    child.sendBytes(Buffer.alloc(CONTROL_HOST_LIMITS.responseLineBytes + 1, 0x78));
    assert.equal((await crashed).code, "RBX_HOST_RESPONSE_TOO_LARGE");
    await supervisor.stop();
  });
  await t.test("unknown response id", async () => {
    const { child, supervisor } = createHarness();
    await supervisor.start();
    const crashed = new Promise((resolve) => supervisor.once("crash", resolve));
    child.send({ jsonrpc: "2.0", id: 777, result: {} });
    assert.equal((await crashed).code, "RBX_HOST_PROTOCOL_ERROR");
    await supervisor.stop();
  });
  await t.test("duplicate response id", async () => {
    const { supervisor } = createHarness({
      onRequest(message, activeChild) {
        activeChild.send({ jsonrpc: "2.0", id: message.id, result: {} });
        activeChild.send({ jsonrpc: "2.0", id: message.id, result: {} });
      },
    });
    await supervisor.start();
    const crashed = new Promise((resolve) => supervisor.once("crash", resolve));
    await supervisor.getHealth();
    assert.equal((await crashed).code, "RBX_HOST_PROTOCOL_ERROR");
    await supervisor.stop();
  });
});

test("a late response after request timeout is bounded and does not revive the request", async () => {
  let request;
  const { child, supervisor } = createHarness({
    requestTimeoutMs: 20,
    onRequest(message) {
      if (message.method === "health/get") request = message;
    },
  });
  await supervisor.start();
  const late = new Promise((resolve) => supervisor.once("lateResponse", resolve));
  await assert.rejects(supervisor.getHealth(), (error) => error.code === "RBX_HOST_TIMEOUT");
  child.send({ jsonrpc: "2.0", id: request.id, result: {} });
  assert.equal((await late).reason, "timedOut");
  assert.equal(supervisor.diagnostics.state, "ready");
  await supervisor.stop();
});

test("unexpected exit rejects the active request and requires cleanup before restart", async () => {
  const { child, supervisor } = createHarness();
  await supervisor.start();
  const pending = supervisor.getHealth();
  child.exit(7);
  await assert.rejects(pending, (error) => error.code === "RBX_HOST_CRASHED");
  await assert.rejects(supervisor.start(), (error) => error.code === "RBX_HOST_REQUIRES_STOP");
  await supervisor.stop();
});

test("graceful shutdown is attempted and forced cleanup targets only the owned child", async () => {
  const graceful = createHarness({
    childOptions: { exitOnInputEnd: false },
    onRequest(message, child) {
      if (message.method === "shutdown") {
        child.send({ jsonrpc: "2.0", id: message.id, result: {} });
        child.exit(0);
      }
    },
  });
  await graceful.supervisor.start();
  await graceful.supervisor.dispose();
  assert.equal(graceful.child.messages.at(-1).method, "shutdown");
  assert.deepEqual(graceful.terminated, []);

  const forced = createHarness({ childOptions: { exitOnInputEnd: false }, stopTimeoutMs: 15 });
  await forced.supervisor.start();
  await forced.supervisor.stop();
  assert.deepEqual(forced.terminated, [forced.child]);
});

test("a stalled taskkill helper is killed and reaped without touching unrelated processes", async () => {
  const systemRoot = await mkdtemp(path.join(os.tmpdir(), "rbx-control-system-root-"));
  const system32 = path.join(systemRoot, "System32");
  const taskkill = path.join(system32, "taskkill.exe");
  await mkdir(system32);
  await writeFile(taskkill, "test");

  const ownedHost = new FakeChild(() => {}, { exitOnInputEnd: false });
  ownedHost.pid = 11_111;
  const terminator = new FakeChild(() => {}, { exitOnInputEnd: false });
  terminator.pid = 22_222;
  const unrelated = new FakeChild(() => {}, { exitOnInputEnd: false });
  unrelated.pid = 33_333;
  const spawnCalls = [];
  try {
    await terminateOwnedControlHostTree(ownedHost, {
      platform: "win32",
      environment: { SystemRoot: systemRoot },
      terminatorTimeoutMs: 5,
      spawnProcess: (...args) => {
        spawnCalls.push(args);
        return terminator;
      },
    });

    assert.equal(spawnCalls.length, 1);
    assert.equal(spawnCalls[0][0], await realpath(taskkill));
    assert.deepEqual(spawnCalls[0][1], ["/PID", String(ownedHost.pid), "/T", "/F"]);
    assert.deepEqual(spawnCalls[0][2], {
      shell: false,
      windowsHide: true,
      stdio: "ignore",
    });
    assert.equal(terminator.killed, true);
    assert.equal(terminator.exitCode, 0);
    assert.equal(terminator.listenerCount("exit"), 0);
    assert.equal(ownedHost.killed, true);
    assert.equal(unrelated.killed, false);
  } finally {
    await rm(systemRoot, { recursive: true, force: true });
  }
});

test("the narrowed environment excludes inherited secrets and user PATH", () => {
  assert.deepEqual(
    createControlHostEnvironment({
      SystemRoot: "C:\\Windows",
      PATH: "C:\\untrusted",
      TOKEN: "secret",
    }),
    { RUST_BACKTRACE: "0", SystemRoot: "C:\\Windows" },
  );
  assert.deepEqual(
    createControlHostEnvironment(
      { RBX_CONTROL_HOST_TEST_SCENARIO: "attacker-selected", PATH: "C:\\untrusted" },
      { testScenario: "delayed-cancellable" },
    ),
    {
      RUST_BACKTRACE: "0",
      RBX_CONTROL_HOST_TEST_SCENARIO: "delayed-cancellable",
    },
  );
  assert.throws(
    () => createControlHostEnvironment({}, { testScenario: "unsupported" }),
    (error) => error.code === "RBX_HOST_CONFIGURATION_INVALID",
  );
});

test("path overrides reject ambiguous and non-local Windows syntax", () => {
  for (const value of [
    "C:drive-relative",
    "\\root-relative",
    "\\\\server\\share",
    "\\\\?\\C:\\device",
    "C:\\workspace\\..\\outside",
    "C:\\workspace:alternate-stream",
  ]) {
    assert.throws(
      () =>
        createControlHostEnvironment({ RBX_CONTROL_WORKSPACE_ROOT: value }, { platform: "win32" }),
      (error) => error.code === "RBX_HOST_CONFIGURATION_INVALID",
      value,
    );
  }
});
