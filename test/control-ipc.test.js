import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import test from "node:test";
import { ControlDesktopIpc } from "../src/control-ipc.js";

const require = createRequire(import.meta.url);
const { CHANNELS, OPERATIONS, validateResponse } = require("../src/control-desktop-contract.cjs");
const RENDERER_URL = "file:///C:/rbx-control/apps/desktop/dist/index.html";
const UUID_ONE = "00000000-0000-4000-8000-000000000001";
const UUID_TWO = "00000000-0000-4000-8000-000000000002";

function status(availability = "ready") {
  return {
    availability,
    evidence: availability === "ready" ? "verified" : "unknown",
    checkedAt: availability === "ready" ? 1 : null,
    reasonCategory: availability === "ready" ? null : "observation_incomplete",
    reason: availability === "ready" ? "Verified locally." : "No local observation is available.",
    nextAction: availability === "ready" ? null : "Refresh the local observation.",
  };
}

function snapshot(sessionToken = UUID_ONE, revision = 1) {
  const unknown = status("unknown");
  return {
    revision,
    sessionToken,
    overall: status(),
    host: status(),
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
      state: "idle",
      refreshToken: null,
      progressPercent: null,
      progressMessage: null,
      startedAt: null,
      deadlineAt: null,
    },
    dataAgeMs: 0,
    providerTimedOut: false,
    refreshedAt: 1,
  };
}

function contextPlan(projectToken = UUID_ONE, question = "How should I package the desktop?") {
  return {
    projectToken,
    question,
    classification: { topLevelClass: "packaging", questionType: "packaging", scope: "harness" },
    routes: [
      {
        id: "harness.packaging",
        title: "Desktop packaging",
        required: true,
        reason: "The question targets the desktop package.",
      },
    ],
    entities: [],
    documents: [],
    sections: [],
    codeSearches: [],
    tests: [],
    officialSources: [],
    conflicts: [],
    unknowns: [],
    verificationState: "partial",
    estimatedContextBytes: 2_048,
    currentCapabilities: ["Bounded context planning"],
    currentLimitations: ["Codex prompts remain blocked"],
  };
}

test("the desktop contract requires categorized observation status", () => {
  const missingReasonCategory = snapshot();
  delete missingReasonCategory.overall.reasonCategory;
  assert.throws(
    () => validateResponse("getSnapshot", { ok: true, value: missingReasonCategory }),
    /unexpected or missing fields/u,
  );

  const uncategorizedDegraded = snapshot();
  uncategorizedDegraded.overall.availability = "degraded";
  uncategorizedDegraded.overall.reasonCategory = null;
  assert.throws(
    () => validateResponse("getSnapshot", { ok: true, value: uncategorizedDegraded }),
    /must include a reasonCategory/u,
  );
});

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
  }

  isDestroyed() {
    return this.destroyed;
  }

  getURL() {
    return this.url;
  }

  send(channel, value) {
    this.sent.push({ channel, value });
  }
}

function fakeController() {
  const sessions = [];
  const calls = [];
  const implementations = {};
  return {
    sessions,
    calls,
    implementations,
    createRendererSession() {
      const index = sessions.length;
      let listener;
      let closed = false;
      const token = index === 0 ? UUID_ONE : UUID_TWO;
      const session = {
        closed: false,
        emit(value) {
          listener?.(value);
        },
        subscribe(callback) {
          listener = callback;
          return () => {
            listener = undefined;
          };
        },
        close() {
          closed = true;
          session.closed = true;
          listener = undefined;
        },
      };
      for (const operation of OPERATIONS) {
        session[operation] = async (input) => {
          if (closed)
            throw Object.assign(new Error("stale"), { code: "RBX_RENDERER_SESSION_STALE" });
          calls.push({ index, operation, input });
          if (implementations[operation] !== undefined) {
            return implementations[operation]({ index, input });
          }
          if (operation === "previewContext") {
            return contextPlan(input.projectToken, input.question);
          }
          return snapshot(token);
        };
      }
      sessions.push(session);
      return session;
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

test("registers only the seven fixed control IPC operations and dispatches validated input", async () => {
  const ipcMain = new FakeIpcMain();
  const controller = fakeController();
  const ipc = new ControlDesktopIpc({ ipcMain, controller, allowedRendererUrls: [RENDERER_URL] });
  const renderer = new FakeWebContents(1);
  ipc.register();
  ipc.authorize(renderer);

  assert.deepEqual(
    [...ipcMain.handlers.keys()].sort(),
    OPERATIONS.map((operation) => CHANNELS[operation]).sort(),
  );
  assert.equal(
    [...ipcMain.handlers.keys()].some((channel) =>
      /raw|execute|command|tool|process|path|prompt/iu.test(channel),
    ),
    false,
  );
  const response = await ipcMain.handlers.get(CHANNELS.getSnapshot)(trustedEvent(renderer));
  assert.equal(response.ok, true);
  const context = await ipcMain.handlers.get(CHANNELS.previewContext)(trustedEvent(renderer), {
    projectToken: UUID_ONE,
    question: "How should I package the desktop?",
  });
  assert.equal(context.ok, true);
  assert.deepEqual(controller.calls, [
    { index: 0, operation: "getSnapshot", input: undefined },
    {
      index: 0,
      operation: "previewContext",
      input: { projectToken: UUID_ONE, question: "How should I package the desktop?" },
    },
  ]);
  ipc.dispose();
});

test("rejects unregistered renderers, subframes, URL queries, and injected path or PID fields", async () => {
  const ipcMain = new FakeIpcMain();
  const controller = fakeController();
  const ipc = new ControlDesktopIpc({ ipcMain, controller, allowedRendererUrls: [RENDERER_URL] });
  const trusted = new FakeWebContents(1);
  const foreign = new FakeWebContents(2, "https://create.roblox.com/docs");
  ipc.register();
  ipc.authorize(trusted);
  const select = ipcMain.handlers.get(CHANNELS.selectProject);

  assert.equal(
    (await select(trustedEvent(foreign), { projectToken: UUID_ONE })).error.code,
    "RBX_CONTROL_RENDERER_DENIED",
  );
  assert.equal(
    (
      await select(
        { sender: trusted, senderFrame: { url: RENDERER_URL } },
        { projectToken: UUID_ONE },
      )
    ).error.code,
    "RBX_CONTROL_RENDERER_DENIED",
  );
  trusted.mainFrame.url = `${RENDERER_URL}?path=C%3A%5Cprivate`;
  assert.equal(
    (await select(trustedEvent(trusted), { projectToken: UUID_ONE })).error.code,
    "RBX_CONTROL_RENDERER_DENIED",
  );
  trusted.mainFrame.url = RENDERER_URL;
  assert.equal(
    (
      await select(trustedEvent(trusted), {
        projectToken: UUID_ONE,
        path: "C:\\private",
        pid: 4242,
      })
    ).error.code,
    "RBX_CONTROL_ARGUMENT_INVALID",
  );
  assert.equal(controller.calls.length, 0);
  ipc.dispose();
});

test("ordinary admission is bounded while cancellation uses an independent lane", async () => {
  const ipcMain = new FakeIpcMain();
  const controller = fakeController();
  const gates = [];
  controller.implementations.getSnapshot = async ({ index }) => {
    const gate = deferred();
    gates.push(gate);
    await gate.promise;
    return snapshot(index === 0 ? UUID_ONE : UUID_TWO);
  };
  controller.implementations.cancelRefresh = async () => snapshot(UUID_ONE, 2);
  const ipc = new ControlDesktopIpc({ ipcMain, controller, allowedRendererUrls: [RENDERER_URL] });
  const first = new FakeWebContents(1);
  const second = new FakeWebContents(2);
  ipc.register();
  ipc.authorize(first);
  ipc.authorize(second);

  const getSnapshot = ipcMain.handlers.get(CHANNELS.getSnapshot);
  const pending = Array.from({ length: 4 }, () => getSnapshot(trustedEvent(first)));
  const busy = await ipcMain.handlers.get(CHANNELS.refresh)(trustedEvent(first));
  assert.equal(busy.error.code, "RBX_CONTROL_RENDERER_BUSY");
  const cancellation = await ipcMain.handlers.get(CHANNELS.cancelRefresh)(trustedEvent(first), {
    refreshToken: UUID_ONE,
  });
  assert.equal(cancellation.ok, true);
  const other = getSnapshot(trustedEvent(second));
  assert.equal(gates.length, 5);
  for (const gate of gates) gate.resolve();
  await Promise.all([...pending, other]);
  ipc.dispose();
});

test("applies independent rolling ordinary and cancellation limits per renderer", async () => {
  let now = 1_000;
  const ipcMain = new FakeIpcMain();
  const controller = fakeController();
  const ipc = new ControlDesktopIpc({
    ipcMain,
    controller,
    allowedRendererUrls: [RENDERER_URL],
    now: () => now,
  });
  const renderer = new FakeWebContents(1);
  ipc.register();
  ipc.authorize(renderer);
  const getSnapshot = ipcMain.handlers.get(CHANNELS.getSnapshot);
  const cancel = ipcMain.handlers.get(CHANNELS.cancelRefresh);
  for (let count = 0; count < 30; count += 1) {
    assert.equal((await getSnapshot(trustedEvent(renderer))).ok, true);
  }
  assert.equal(
    (await getSnapshot(trustedEvent(renderer))).error.code,
    "RBX_CONTROL_RENDERER_RATE_LIMITED",
  );
  for (let count = 0; count < 6; count += 1) {
    assert.equal((await cancel(trustedEvent(renderer), { refreshToken: UUID_ONE })).ok, true);
  }
  assert.equal(
    (await cancel(trustedEvent(renderer), { refreshToken: UUID_ONE })).error.code,
    "RBX_CONTROL_RENDERER_RATE_LIMITED",
  );
  now += 10_001;
  assert.equal((await getSnapshot(trustedEvent(renderer))).ok, true);
  assert.equal((await cancel(trustedEvent(renderer), { refreshToken: UUID_ONE })).ok, true);
  ipc.dispose();
});

test("sanitizes unknown controller errors and revokes throwing or destroyed renderer sessions", async () => {
  const ipcMain = new FakeIpcMain();
  const controller = fakeController();
  controller.implementations.getSnapshot = async () => {
    throw new Error("C:\\private\\stack-marker-7391 PID 4242");
  };
  const ipc = new ControlDesktopIpc({ ipcMain, controller, allowedRendererUrls: [RENDERER_URL] });
  const renderer = new FakeWebContents(1);
  ipc.register();
  ipc.authorize(renderer);
  const response = await ipcMain.handlers.get(CHANNELS.getSnapshot)(trustedEvent(renderer));
  assert.equal(response.error.code, "RBX_CONTROL_OPERATION_FAILED");
  assert.equal(JSON.stringify(response).includes("stack-marker-7391"), false);
  renderer.destroyed = true;
  controller.sessions[0].emit(snapshot(UUID_ONE, 2));
  assert.equal(controller.sessions[0].closed, true);
  assert.equal(renderer.listenerCount("destroyed"), 0);
  ipc.dispose();
});

test("maps only the stable context error codes to reviewed renderer messages", async () => {
  const expected = new Map([
    [
      "RBX_CONTEXT_INVALID_PARAMS",
      "The context preview request was rejected because its input was invalid.",
    ],
    [
      "RBX_CONTEXT_TOKEN_INVALID",
      "A context identifier is stale or belongs to another host session.",
    ],
    ["RBX_CONTEXT_NOT_FOUND", "The requested reviewed context is not available for this project."],
    [
      "RBX_CONTEXT_RESULT_TOO_LARGE",
      "The context plan exceeded the reviewed response limit and was rejected.",
    ],
    ["RBX_CONTEXT_UNAVAILABLE", "Read-only context planning is unavailable for this host session."],
  ]);
  let nextCode = "RBX_CONTEXT_INVALID_PARAMS";
  const ipcMain = new FakeIpcMain();
  const controller = fakeController();
  controller.implementations.previewContext = async () => {
    throw Object.assign(new Error("C:\\private\\context PID 4242"), { code: nextCode });
  };
  const ipc = new ControlDesktopIpc({ ipcMain, controller, allowedRendererUrls: [RENDERER_URL] });
  const renderer = new FakeWebContents(1);
  ipc.register();
  ipc.authorize(renderer);

  for (const [code, message] of expected) {
    nextCode = code;
    const response = await ipcMain.handlers.get(CHANNELS.previewContext)(trustedEvent(renderer), {
      projectToken: UUID_ONE,
      question: "Which reviewed context applies?",
    });
    assert.deepEqual(response, { ok: false, error: { code, message, retryable: false } });
  }
  ipc.dispose();
});

test("delivers only each renderer session's validated snapshot and disposes owned resources", () => {
  const ipcMain = new FakeIpcMain();
  const controller = fakeController();
  const ipc = new ControlDesktopIpc({ ipcMain, controller, allowedRendererUrls: [RENDERER_URL] });
  const first = new FakeWebContents(1);
  const second = new FakeWebContents(2);
  ipc.register();
  ipc.authorize(first);
  ipc.authorize(second);
  controller.sessions[0].emit(snapshot(UUID_ONE, 2));
  controller.sessions[1].emit(snapshot(UUID_TWO, 3));
  controller.sessions[0].emit({ rawPath: "C:\\private", pid: 4242 });

  assert.deepEqual(
    first.sent.map(({ value }) => value.sessionToken),
    [UUID_ONE],
  );
  assert.deepEqual(
    second.sent.map(({ value }) => value.sessionToken),
    [UUID_TWO],
  );
  ipc.dispose();
  ipc.dispose();
  assert.equal(ipcMain.handlers.size, 0);
  assert.equal(first.listenerCount("destroyed"), 0);
  assert.equal(second.listenerCount("destroyed"), 0);
  assert.equal(
    controller.sessions.every(({ closed }) => closed),
    true,
  );
});
