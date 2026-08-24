import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { CHANNELS } = require("../src/control-desktop-contract.cjs");
const { createControlPreloadApi } = require("../src/control-preload-api.cjs");

const UUID = "00000000-0000-4000-8000-000000000001";
const DOCUMENT_UUID = "00000000-0000-4000-8000-000000000002";

function status() {
  return {
    availability: "unknown",
    evidence: "unknown",
    checkedAt: null,
    reasonCategory: "observation_incomplete",
    reason: "No current local observation is available.",
    nextAction: "Refresh the local observation.",
  };
}

function snapshot(revision = 1) {
  const unknown = status();
  return {
    revision,
    sessionToken: UUID,
    overall: { ...unknown, availability: "unavailable" },
    host: { ...unknown, availability: "unavailable" },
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
    refreshedAt: null,
  };
}

function contextPlan(question = "How should I package the Windows desktop application?") {
  return {
    projectToken: UUID,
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
    documents: [
      {
        token: DOCUMENT_UUID,
        id: "packaging-context",
        title: "Packaging Context",
        required: true,
        reason: "The current packaging policy applies.",
      },
    ],
    sections: [
      {
        documentToken: DOCUMENT_UUID,
        documentId: "packaging-context",
        sectionId: "windows",
        heading: "Windows packaging",
        reason: "Only the Windows section applies.",
      },
    ],
    codeSearches: [],
    tests: [],
    officialSources: [],
    conflicts: [],
    unknowns: [],
    verificationState: "partial",
    estimatedContextBytes: 4_096,
    currentCapabilities: ["Bounded context planning"],
    currentLimitations: ["Codex prompts remain blocked"],
  };
}

function fakeIpc() {
  const calls = [];
  const listeners = new Map();
  return {
    calls,
    listeners,
    async invoke(channel, input) {
      calls.push({ channel, input });
      return {
        ok: true,
        value: channel === CHANNELS.previewContext ? contextPlan(input.question) : snapshot(),
      };
    },
    on(channel, listener) {
      const current = listeners.get(channel) ?? new Set();
      current.add(listener);
      listeners.set(channel, current);
    },
    removeListener(channel, listener) {
      listeners.get(channel)?.delete(listener);
    },
    emit(channel, value) {
      for (const listener of listeners.get(channel) ?? [])
        listener({ rawElectronEvent: true }, value);
    },
  };
}

test("exposes exactly the fixed eight-method renderer control surface", async () => {
  const ipc = fakeIpc();
  const api = createControlPreloadApi(ipc);
  assert.deepEqual(Object.keys(api), [
    "getSnapshot",
    "listProjects",
    "selectProject",
    "refresh",
    "cancelRefresh",
    "getActivityPage",
    "previewContext",
    "onSnapshot",
  ]);
  assert.equal(Object.isFrozen(api), true);
  for (const forbidden of [
    "send",
    "invoke",
    "request",
    "execute",
    "callTool",
    "runCommand",
    "readPath",
    "getProcess",
  ]) {
    assert.equal(forbidden in api, false);
  }
  assert.equal((await api.getSnapshot()).ok, true);
  assert.equal(
    (
      await api.previewContext({
        projectToken: UUID,
        question: "How should I package the Windows desktop application?",
      })
    ).ok,
    true,
  );
  assert.deepEqual(ipc.calls, [
    { channel: CHANNELS.getSnapshot, input: undefined },
    {
      channel: CHANNELS.previewContext,
      input: {
        projectToken: UUID,
        question: "How should I package the Windows desktop application?",
      },
    },
  ]);
});

test("rejects raw paths, PIDs, extra fields, and malformed opaque tokens before IPC", async () => {
  const ipc = fakeIpc();
  const api = createControlPreloadApi(ipc);
  await assert.rejects(
    api.selectProject({ projectToken: UUID, path: "C:\\private", pid: 4242 }),
    /unexpected or missing/u,
  );
  await assert.rejects(api.cancelRefresh({ refreshToken: "refresh_deadbeef" }), /opaque token/u);
  await assert.rejects(api.getActivityPage({ cursorToken: UUID, command: "raw" }), /unexpected/u);
  await assert.rejects(
    api.previewContext({ projectToken: UUID, question: "x", path: "C:\\private" }),
    /unexpected or missing/u,
  );
  await assert.rejects(
    api.previewContext({ projectToken: UUID, question: "🚗".repeat(300) }),
    /UTF-8 byte limit/u,
  );
  assert.equal(ipc.calls.length, 0);
});

test("validates operation responses and never returns an injected main-process payload", async () => {
  const ipc = fakeIpc();
  ipc.invoke = async () => ({
    ok: true,
    value: { ...snapshot(), executablePath: "C:\\private\\roblox-control.exe", pid: 4242 },
  });
  const api = createControlPreloadApi(ipc);
  await assert.rejects(api.refresh(), /unexpected or missing fields/u);
});

test("validates context responses by operation and rejects injected raw host details", async () => {
  const ipc = fakeIpc();
  ipc.invoke = async () => ({
    ok: true,
    value: { ...contextPlan(), rawRoot: "C:\\private", processId: 4242 },
  });
  const api = createControlPreloadApi(ipc);
  await assert.rejects(
    api.previewContext({
      projectToken: UUID,
      question: "How should I package the Windows desktop application?",
    }),
    /unexpected or missing fields/u,
  );
});

test("rejects schema-invalid context IDs and unknown codes at the preload boundary", async () => {
  const invalidPlans = [
    (() => {
      const plan = contextPlan();
      plan.routes[0].id = "https://example.invalid/route";
      return plan;
    })(),
    (() => {
      const plan = contextPlan();
      plan.documents[0].id = "C:\\private\\document";
      return plan;
    })(),
    (() => {
      const plan = contextPlan();
      plan.routes[0].id = "project_0123456789abcdef";
      return plan;
    })(),
    (() => {
      const plan = contextPlan();
      plan.routes[0].id = "01234567-89ab-4cde-8fab-0123456789ab";
      return plan;
    })(),
    (() => {
      const plan = contextPlan();
      plan.unknowns = [
        {
          code: "not_a_protocol_code",
          message: "A fact is unknown.",
          nextVerificationAction: "Gather current evidence.",
        },
      ];
      return plan;
    })(),
    (() => {
      const plan = contextPlan();
      plan.unknowns = [
        {
          code: "PROJECT_0123456789ABCDEF",
          message: "A fact is unknown.",
          nextVerificationAction: "Gather current evidence.",
        },
      ];
      return plan;
    })(),
  ];

  for (const value of invalidPlans) {
    const ipc = fakeIpc();
    ipc.invoke = async () => ({ ok: true, value });
    const api = createControlPreloadApi(ipc);
    await assert.rejects(
      api.previewContext({
        projectToken: UUID,
        question: "How should I package the Windows desktop application?",
      }),
      /safe context ID|context unknown code/u,
    );
  }
});

test("multiplexes bounded snapshot listeners, strips Electron events, and cleans up exactly", () => {
  const ipc = fakeIpc();
  const api = createControlPreloadApi(ipc);
  const received = [];
  const first = api.onSnapshot((value) => received.push(["first", value.revision]));
  const second = api.onSnapshot((value) => received.push(["second", value.revision]));
  assert.equal(ipc.listeners.get(CHANNELS.snapshot)?.size, 1);
  ipc.emit(CHANNELS.snapshot, snapshot(2));
  ipc.emit(CHANNELS.snapshot, { rawPath: "C:\\private", pid: 4242 });
  assert.deepEqual(received, [
    ["first", 2],
    ["second", 2],
  ]);
  first();
  first();
  second();
  assert.equal(ipc.listeners.get(CHANNELS.snapshot)?.size, 0);

  const removers = Array.from({ length: 32 }, () => api.onSnapshot(() => undefined));
  assert.throws(() => api.onSnapshot(() => undefined), /bounded control snapshot listener limit/u);
  for (const remove of removers) remove();
  assert.equal(ipc.listeners.get(CHANNELS.snapshot)?.size, 0);
});

test("removes a throwing snapshot callback without affecting other listeners", () => {
  const ipc = fakeIpc();
  const api = createControlPreloadApi(ipc);
  let throwingCalls = 0;
  const received = [];
  api.onSnapshot(() => {
    throwingCalls += 1;
    throw new Error("renderer listener failed");
  });
  const remove = api.onSnapshot((value) => received.push(value.revision));
  ipc.emit(CHANNELS.snapshot, snapshot(2));
  ipc.emit(CHANNELS.snapshot, snapshot(3));
  assert.equal(throwingCalls, 1);
  assert.deepEqual(received, [2, 3]);
  remove();
});
