import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import test from "node:test";
import { CodexDesktopIpc } from "../src/codex-ipc.js";

const require = createRequire(import.meta.url);
const { CHANNELS, OPERATIONS } = require("../src/codex-desktop-contract.cjs");
const RENDERER_URL = "file:///C:/rbx-control/apps/desktop/dist/index.html";

function snapshot(revision = 1) {
  return {
    revision,
    status: { state: "ready", projectName: "project", error: null },
    account: { requiresOpenaiAuth: true, type: "chatgpt", planType: "plus" },
    models: [],
    threads: [],
    mcpServers: [],
    activeThread: null,
    activeTurn: null,
    timeline: [],
    streamTruncated: false,
    refreshedAt: 1,
  };
}

class FakeIpcMain {
  handlers = new Map();

  handle(channel, handler) {
    assert.equal(this.handlers.has(channel), false);
    this.handlers.set(channel, handler);
  }

  removeHandler(channel) {
    this.handlers.delete(channel);
  }
}

class FakeWebContents extends EventEmitter {
  constructor(id, url = RENDERER_URL) {
    super();
    this.id = id;
    this.url = url;
    this.mainFrame = { url };
    this.destroyed = false;
    this.sent = [];
    this.sendError = undefined;
  }

  isDestroyed() {
    return this.destroyed;
  }

  getURL() {
    return this.url;
  }

  send(channel, value) {
    if (this.sendError !== undefined) throw this.sendError;
    this.sent.push({ channel, value });
  }
}

function fakeController() {
  let listener;
  const calls = [];
  return {
    calls,
    subscribe(callback) {
      listener = callback;
      return () => {
        listener = undefined;
      };
    },
    emit(value) {
      listener?.(value);
    },
    async getSnapshot(input) {
      calls.push({ operation: "getSnapshot", input });
      return snapshot();
    },
    async refresh(input) {
      calls.push({ operation: "refresh", input });
      return snapshot(2);
    },
    async retryStart() {
      return snapshot();
    },
    async createThread() {
      return snapshot();
    },
    async openThread() {
      return snapshot();
    },
    async sendMessage(input) {
      calls.push({ operation: "sendMessage", input });
      return snapshot();
    },
    async cancelActiveTurn() {
      return snapshot();
    },
  };
}

function trustedEvent(webContents) {
  return { sender: webContents, senderFrame: webContents.mainFrame };
}

function deferred() {
  let resolve;
  const promise = new Promise((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

test("IPC registers only fixed named channels and dispatches a validated request", async () => {
  const ipcMain = new FakeIpcMain();
  const controller = fakeController();
  const bridge = new CodexDesktopIpc({
    ipcMain,
    controller,
    allowedRendererUrls: [RENDERER_URL],
  });
  const webContents = new FakeWebContents(1);
  bridge.register();
  bridge.authorize(webContents);

  assert.deepEqual(
    [...ipcMain.handlers.keys()].sort(),
    OPERATIONS.map((key) => CHANNELS[key]).sort(),
  );
  assert.equal(
    [...ipcMain.handlers.keys()].some((channel) => /raw|request|execute|respond/u.test(channel)),
    false,
  );

  const response = await ipcMain.handlers.get(CHANNELS.getSnapshot)(trustedEvent(webContents));
  assert.equal(response.ok, true);
  assert.deepEqual(controller.calls, [{ operation: "getSnapshot", input: undefined }]);
});

test("IPC rejects unregistered renderers, subframes, and injected request fields", async () => {
  const ipcMain = new FakeIpcMain();
  const controller = fakeController();
  const bridge = new CodexDesktopIpc({
    ipcMain,
    controller,
    allowedRendererUrls: [RENDERER_URL],
  });
  const trusted = new FakeWebContents(1);
  const foreign = new FakeWebContents(2, "http://127.0.0.1:3000/");
  bridge.register();
  bridge.authorize(trusted);

  const handler = ipcMain.handlers.get(CHANNELS.createThread);
  const foreignResponse = await handler(trustedEvent(foreign), {});
  assert.deepEqual(foreignResponse.error, {
    code: "CODEX_RENDERER_DENIED",
    message: "This renderer is not authorized to use the Codex bridge.",
    retryable: false,
  });

  const subframeResponse = await handler(
    { sender: trusted, senderFrame: { url: RENDERER_URL } },
    {},
  );
  assert.equal(subframeResponse.error.code, "CODEX_RENDERER_DENIED");

  const injectedResponse = await handler(trustedEvent(trusted), {
    cwd: "C:\\private",
    networkAccess: true,
  });
  assert.equal(injectedResponse.error.code, "CODEX_ARGUMENT_INVALID");
  assert.equal(controller.calls.length, 0);
});

test("IPC fails closed on every conversation-changing operation before controller dispatch", async () => {
  const ipcMain = new FakeIpcMain();
  const controller = fakeController();
  const bridge = new CodexDesktopIpc({
    ipcMain,
    controller,
    allowedRendererUrls: [RENDERER_URL],
  });
  const trusted = new FakeWebContents(1);
  bridge.register();
  bridge.authorize(trusted);

  const attempts = [
    ["createThread", {}],
    ["openThread", { threadToken: "01234567-89ab-4cde-8fab-0123456789ab" }],
    ["sendMessage", { text: "Attempt to read outside the project" }],
  ];

  for (const [operation, input] of attempts) {
    const response = await ipcMain.handlers.get(CHANNELS[operation])(trustedEvent(trusted), input);
    assert.deepEqual(response, {
      ok: false,
      error: {
        code: "CODEX_RESTRICTED_READ_UNAVAILABLE",
        message:
          "Conversation changes are disabled because this verified Codex protocol cannot restrict readable filesystem roots or isolate inherited tools.",
        retryable: false,
      },
    });
  }
  assert.deepEqual(controller.calls, []);
});

test("IPC bounds ordinary in-flight work per renderer without blocking cancellation", async () => {
  const ipcMain = new FakeIpcMain();
  const controller = fakeController();
  const pendingSnapshots = [];
  controller.getSnapshot = async (input) => {
    controller.calls.push({ operation: "getSnapshot", input });
    const pending = deferred();
    pendingSnapshots.push(pending);
    await pending.promise;
    return snapshot();
  };
  controller.cancelActiveTurn = async () => {
    controller.calls.push({ operation: "cancelActiveTurn", input: undefined });
    return snapshot();
  };
  const bridge = new CodexDesktopIpc({
    ipcMain,
    controller,
    allowedRendererUrls: [RENDERER_URL],
  });
  const trusted = new FakeWebContents(1);
  const other = new FakeWebContents(2);
  bridge.register();
  bridge.authorize(trusted);
  bridge.authorize(other);

  const getSnapshot = ipcMain.handlers.get(CHANNELS.getSnapshot);
  const pending = Array.from({ length: 4 }, () => getSnapshot(trustedEvent(trusted)));
  const busy = await ipcMain.handlers.get(CHANNELS.refresh)(trustedEvent(trusted));

  assert.deepEqual(busy, {
    ok: false,
    error: {
      code: "CODEX_RENDERER_BUSY",
      message: "Too many Codex requests are already in progress. Wait before retrying.",
      retryable: true,
    },
  });
  assert.equal(controller.calls.filter(({ operation }) => operation === "getSnapshot").length, 4);
  assert.equal(
    controller.calls.some(({ operation }) => operation === "refresh"),
    false,
  );

  const cancellation = await ipcMain.handlers.get(CHANNELS.cancelActiveTurn)(trustedEvent(trusted));
  assert.equal(cancellation.ok, true);

  const otherRenderer = getSnapshot(trustedEvent(other));
  assert.equal(pendingSnapshots.length, 5);
  for (const gate of pendingSnapshots) gate.resolve();
  await Promise.all([...pending, otherRenderer]);

  const refreshed = await ipcMain.handlers.get(CHANNELS.refresh)(trustedEvent(trusted));
  assert.equal(refreshed.ok, true);
});

test("IPC applies a per-renderer rolling request limit with window recovery", async () => {
  const ipcMain = new FakeIpcMain();
  const controller = fakeController();
  let now = 1_000;
  controller.retryStart = async () => {
    controller.calls.push({ operation: "retryStart", input: undefined });
    return snapshot();
  };
  controller.cancelActiveTurn = async () => {
    controller.calls.push({ operation: "cancelActiveTurn", input: undefined });
    return snapshot();
  };
  const bridge = new CodexDesktopIpc({
    ipcMain,
    controller,
    allowedRendererUrls: [RENDERER_URL],
    now: () => now,
  });
  const trusted = new FakeWebContents(1);
  const other = new FakeWebContents(2);
  bridge.register();
  bridge.authorize(trusted);
  bridge.authorize(other);

  const getSnapshot = ipcMain.handlers.get(CHANNELS.getSnapshot);
  for (let request = 0; request < 30; request += 1) {
    const response = await getSnapshot(trustedEvent(trusted));
    assert.equal(response.ok, true);
  }

  const limited = await ipcMain.handlers.get(CHANNELS.retryStart)(trustedEvent(trusted));
  assert.deepEqual(limited, {
    ok: false,
    error: {
      code: "CODEX_RENDERER_RATE_LIMITED",
      message: "Too many Codex requests were sent recently. Wait before retrying.",
      retryable: true,
    },
  });
  assert.equal(
    controller.calls.some(({ operation }) => operation === "retryStart"),
    false,
  );
  controller.emit(snapshot(9));
  assert.deepEqual(
    trusted.sent.map(({ value }) => value.revision),
    [9],
  );

  const cancellation = await ipcMain.handlers.get(CHANNELS.cancelActiveTurn)(trustedEvent(trusted));
  assert.equal(cancellation.ok, true);
  const independentRenderer = await ipcMain.handlers.get(CHANNELS.retryStart)(trustedEvent(other));
  assert.equal(independentRenderer.ok, true);

  now += 10_001;
  const recovered = await ipcMain.handlers.get(CHANNELS.retryStart)(trustedEvent(trusted));
  assert.equal(recovered.ok, true);
});

test("IPC bounds duplicate cancellation calls in their reserved lane", async () => {
  const ipcMain = new FakeIpcMain();
  const controller = fakeController();
  const cancellationGate = deferred();
  controller.cancelActiveTurn = async () => {
    controller.calls.push({ operation: "cancelActiveTurn", input: undefined });
    await cancellationGate.promise;
    return snapshot();
  };
  const bridge = new CodexDesktopIpc({
    ipcMain,
    controller,
    allowedRendererUrls: [RENDERER_URL],
  });
  const trusted = new FakeWebContents(1);
  bridge.register();
  bridge.authorize(trusted);

  const cancel = ipcMain.handlers.get(CHANNELS.cancelActiveTurn);
  const first = cancel(trustedEvent(trusted));
  const duplicate = await cancel(trustedEvent(trusted));
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.error.code, "CODEX_RENDERER_BUSY");
  assert.equal(
    controller.calls.filter(({ operation }) => operation === "cancelActiveTurn").length,
    1,
  );

  cancellationGate.resolve();
  assert.equal((await first).ok, true);
  assert.equal((await cancel(trustedEvent(trusted))).ok, true);
});

test("IPC applies an independent rolling limit to cancellation calls", async () => {
  const ipcMain = new FakeIpcMain();
  const controller = fakeController();
  let now = 1_000;
  controller.cancelActiveTurn = async () => snapshot();
  const bridge = new CodexDesktopIpc({
    ipcMain,
    controller,
    allowedRendererUrls: [RENDERER_URL],
    now: () => now,
  });
  const trusted = new FakeWebContents(1);
  const other = new FakeWebContents(2);
  bridge.register();
  bridge.authorize(trusted);
  bridge.authorize(other);

  const cancel = ipcMain.handlers.get(CHANNELS.cancelActiveTurn);
  for (let request = 0; request < 6; request += 1) {
    assert.equal((await cancel(trustedEvent(trusted))).ok, true);
  }
  const limited = await cancel(trustedEvent(trusted));
  assert.equal(limited.ok, false);
  assert.equal(limited.error.code, "CODEX_RENDERER_RATE_LIMITED");

  assert.equal((await ipcMain.handlers.get(CHANNELS.getSnapshot)(trustedEvent(trusted))).ok, true);
  assert.equal((await cancel(trustedEvent(other))).ok, true);

  now += 10_001;
  assert.equal((await cancel(trustedEvent(trusted))).ok, true);
});

test("IPC releases an in-flight admission slot when controller work fails", async () => {
  const ipcMain = new FakeIpcMain();
  const controller = fakeController();
  const gates = [];
  controller.getSnapshot = async () => {
    const gate = deferred();
    gates.push(gate);
    await gate.promise;
    const error = new Error("private-stack-marker-7391");
    error.code = "UNSAFE_PRIVATE_ERROR";
    throw error;
  };
  const bridge = new CodexDesktopIpc({
    ipcMain,
    controller,
    allowedRendererUrls: [RENDERER_URL],
  });
  const trusted = new FakeWebContents(1);
  bridge.register();
  bridge.authorize(trusted);

  const getSnapshot = ipcMain.handlers.get(CHANNELS.getSnapshot);
  const pending = Array.from({ length: 4 }, () => getSnapshot(trustedEvent(trusted)));
  for (const gate of gates) gate.resolve();
  const failures = await Promise.all(pending);
  assert.equal(
    failures.every((response) => response.error.code === "CODEX_OPERATION_FAILED"),
    true,
  );
  assert.equal(JSON.stringify(failures).includes("private-stack-marker-7391"), false);

  const afterFailure = getSnapshot(trustedEvent(trusted));
  assert.equal(gates.length, 5);
  gates.at(-1).resolve();
  assert.equal((await afterFailure).error.code, "CODEX_OPERATION_FAILED");
});

test("IPC broadcasts only validated snapshots to authorized local documents", () => {
  const ipcMain = new FakeIpcMain();
  const controller = fakeController();
  const bridge = new CodexDesktopIpc({
    ipcMain,
    controller,
    allowedRendererUrls: [RENDERER_URL],
  });
  const trusted = new FakeWebContents(1);
  const navigated = new FakeWebContents(2);
  bridge.register();
  bridge.authorize(trusted);
  bridge.authorize(navigated);
  navigated.url = "https://create.roblox.com/docs";

  controller.emit(snapshot(3));
  controller.emit({ rawProtocol: true, email: "private@example.com" });

  assert.deepEqual(
    trusted.sent.map(({ value }) => value.revision),
    [3],
  );
  assert.equal(navigated.sent.length, 0);
  assert.equal(JSON.stringify(trusted.sent).includes("private@example.com"), false);
});

test("IPC isolates a throwing or destroyed WebContents during snapshot broadcast", () => {
  const ipcMain = new FakeIpcMain();
  const controller = fakeController();
  const bridge = new CodexDesktopIpc({
    ipcMain,
    controller,
    allowedRendererUrls: [RENDERER_URL],
  });
  const throwing = new FakeWebContents(1);
  const healthy = new FakeWebContents(2);
  const destroyed = new FakeWebContents(3);
  throwing.sendError = new Error("renderer disappeared during send");
  destroyed.destroyed = true;
  bridge.register();
  bridge.authorize(throwing);
  bridge.authorize(healthy);
  bridge.authorize(destroyed);

  controller.emit(snapshot(3));
  throwing.sendError = undefined;
  controller.emit(snapshot(4));

  assert.deepEqual(
    healthy.sent.map(({ value }) => value.revision),
    [3, 4],
  );
  assert.equal(throwing.sent.length, 0);
  assert.equal(destroyed.sent.length, 0);
  assert.equal(throwing.listenerCount("destroyed"), 0);
  assert.equal(destroyed.listenerCount("destroyed"), 0);
});

test("IPC disposal removes only owned handlers, listeners, and WebContents registrations", () => {
  const ipcMain = new FakeIpcMain();
  const controller = fakeController();
  const bridge = new CodexDesktopIpc({
    ipcMain,
    controller,
    allowedRendererUrls: [RENDERER_URL],
  });
  const trusted = new FakeWebContents(1);
  bridge.register();
  bridge.authorize(trusted);
  bridge.dispose();
  bridge.dispose();

  assert.equal(ipcMain.handlers.size, 0);
  assert.equal(trusted.listenerCount("destroyed"), 0);
  controller.emit(snapshot(4));
  assert.equal(trusted.sent.length, 0);
});
