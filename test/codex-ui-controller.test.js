import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CodexUiController } from "../src/codex-ui-controller.js";

const TOKEN_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const THREAD_ID = "019c-project-thread";
const CREATED_THREAD_ID = "019c-created-thread";
const TURN_ID = "019c-project-turn";

function modelResponse() {
  return {
    data: [
      {
        id: "raw-model-catalog-id",
        model: "raw-model-selection-id",
        displayName: "Reviewed model",
        description: "A bounded model description.",
        isDefault: true,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: [
          { reasoningEffort: "low", description: "Faster." },
          { reasoningEffort: "medium", description: "Balanced." },
        ],
      },
    ],
    nextCursor: null,
  };
}

function threadValue(id = THREAD_ID, overrides = {}) {
  return {
    id,
    status: { type: "idle" },
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_100,
    ephemeral: false,
    cwd: "C:\\private\\raw-project-path",
    path: "C:\\private\\raw-thread-file.jsonl",
    preview: "raw private preview",
    ...overrides,
  };
}

function threadResponse(id = THREAD_ID, overrides = {}) {
  return { data: [threadValue(id, overrides)], nextCursor: null, backwardsCursor: null };
}

function mcpResponse() {
  return {
    data: [
      {
        name: "roblox-control",
        serverInfo: {
          name: "roblox-control",
          title: "Roblox Control",
          version: "1.0.0",
          description: "not exposed",
          icons: null,
          websiteUrl: null,
        },
        authStatus: "unsupported",
        tools: {
          inspect_project: {
            name: "inspect_project",
            title: "Inspect project",
            description: "not exposed",
            inputSchema: { secret: "not exposed" },
          },
        },
        resources: [],
        resourceTemplates: [],
      },
    ],
    nextCursor: null,
  };
}

class FakeSupervisor extends EventEmitter {
  constructor() {
    super();
    this.state = "ready";
    this.calls = [];
    this.account = {
      account: {
        type: "chatgpt",
        planType: "plus",
        email: "private@example.test",
      },
      requiresOpenaiAuth: false,
      accessToken: "raw-auth-secret",
    };
    this.models = modelResponse();
    this.threads = threadResponse();
    this.mcpServers = mcpResponse();
    this.startThreadResult = { thread: threadValue(CREATED_THREAD_ID) };
    this.resumeThreadResult = undefined;
    this.startTurnResult = {
      turn: {
        id: TURN_ID,
        status: "inProgress",
        startedAt: 1_700_000_200,
      },
    };
    this.startTurnImplementation = undefined;
  }

  get diagnostics() {
    return {
      state: this.state,
      pid: 99_999,
      executableSource: "C:\\private\\codex.exe",
    };
  }

  async start() {
    this.calls.push(["start"]);
    this.state = "ready";
    this.emit("ready", {
      userAgent: "raw user agent that must not cross the snapshot",
      codexHome: "C:\\private\\codex-home",
    });
    return { userAgent: "raw user agent" };
  }

  async stop() {
    this.calls.push(["stop"]);
    this.state = "stopped";
  }

  async readAccount() {
    this.calls.push(["readAccount"]);
    return this.account;
  }

  async listModels(options) {
    this.calls.push(["listModels", options]);
    return this.models;
  }

  async listThreads(options) {
    this.calls.push(["listThreads", options]);
    return this.threads;
  }

  async listMcpServers(options) {
    this.calls.push(["listMcpServers", options]);
    return this.mcpServers;
  }

  async startThread(options) {
    this.calls.push(["startThread", options]);
    return this.startThreadResult;
  }

  async resumeThread(options) {
    this.calls.push(["resumeThread", options]);
    return this.resumeThreadResult ?? { thread: threadValue(options.threadId) };
  }

  startTurn(options) {
    this.calls.push(["startTurn", options]);
    if (this.startTurnImplementation !== undefined) return this.startTurnImplementation(options);
    return Promise.resolve(this.startTurnResult);
  }

  async interruptTurn(options) {
    this.calls.push(["interruptTurn", options]);
    return {};
  }
}

async function createFixture(t, configure = () => {}) {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "rbx-codex-controller-"));
  const canonicalRoot = await realpath(projectRoot);
  const supervisor = new FakeSupervisor();
  configure(supervisor);
  const controller = new CodexUiController({
    supervisor,
    projectRoot,
    projectName: "Controller Test Project",
  });
  t.after(async () => {
    controller.dispose();
    await rm(projectRoot, { recursive: true, force: true });
  });
  return { canonicalRoot, controller, supervisor };
}

async function openDefaultThread(controller) {
  const refreshed = await controller.refresh();
  return controller.openThread({ threadToken: refreshed.threads[0].token });
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

test("refresh publishes a validated snapshot with opaque stable tokens and no private fields", async (t) => {
  const { canonicalRoot, controller, supervisor } = await createFixture(t);
  const first = await controller.refresh();
  const second = await controller.refresh();

  assert.equal(first.status.state, "ready");
  assert.equal(first.status.projectName, "Controller Test Project");
  assert.deepEqual(first.account, {
    requiresOpenaiAuth: false,
    type: "chatgpt",
    planType: "plus",
  });
  assert.match(first.models[0].token, TOKEN_PATTERN);
  assert.match(first.models[0].efforts[0].token, TOKEN_PATTERN);
  assert.match(first.threads[0].token, TOKEN_PATTERN);
  assert.equal(first.threads[0].createdAt, 1_700_000_000_000);
  assert.equal(first.threads[0].updatedAt, 1_700_000_100_000);
  assert.equal(second.models[0].token, first.models[0].token);
  assert.equal(second.models[0].efforts[0].token, first.models[0].efforts[0].token);
  assert.equal(second.threads[0].token, first.threads[0].token);
  assert.ok(second.revision > first.revision);
  assert.equal(Object.isFrozen(second), true);
  assert.equal(Object.isFrozen(second.models[0]), true);

  const serialized = JSON.stringify(second);
  for (const forbidden of [
    "private@example.test",
    "raw-auth-secret",
    "raw-model-selection-id",
    THREAD_ID,
    "raw-project-path",
    "raw-thread-file",
    "raw private preview",
    "99999",
    "raw user agent",
  ]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }

  const listThreadCall = supervisor.calls.find(([name]) => name === "listThreads");
  assert.deepEqual(listThreadCall[1], {
    cwd: canonicalRoot,
    cursor: null,
    limit: 100,
    archived: false,
  });
  assert.deepEqual(supervisor.calls.find(([name]) => name === "listModels")[1], {
    cursor: null,
    limit: 100,
    includeHidden: false,
  });
});

test("removed and forged model, effort, and thread tokens fail closed", async (t) => {
  const { controller, supervisor } = await createFixture(t);
  const first = await controller.refresh();
  const modelToken = first.models[0].token;
  const effortToken = first.models[0].efforts[0].token;
  const threadToken = first.threads[0].token;

  supervisor.models = { data: [], nextCursor: null };
  supervisor.threads = { data: [], nextCursor: null, backwardsCursor: null };
  await controller.refresh();

  await assert.rejects(controller.createThread({ modelToken }), {
    code: "CODEX_MODEL_TOKEN_INVALID",
  });
  await assert.rejects(controller.openThread({ threadToken }), {
    code: "CODEX_THREAD_TOKEN_INVALID",
  });
  await assert.rejects(
    controller.openThread({ threadToken: "01234567-89ab-4cde-8fab-0123456789ab" }),
    { code: "CODEX_THREAD_TOKEN_INVALID" },
  );

  supervisor.models = modelResponse();
  supervisor.threads = threadResponse();
  const refreshed = await controller.refresh();
  await controller.openThread({ threadToken: refreshed.threads[0].token });
  await assert.rejects(
    controller.sendMessage({
      text: "Safe prompt",
      modelToken: refreshed.models[0].token,
      effortToken,
    }),
    { code: "CODEX_EFFORT_TOKEN_INVALID" },
  );
});

test("thread and turn operations hard-code the canonical safe policy", async (t) => {
  const { canonicalRoot, controller, supervisor } = await createFixture(t);
  const refreshed = await controller.refresh();
  const modelToken = refreshed.models[0].token;
  const effortToken = refreshed.models[0].efforts[1].token;

  const created = await controller.createThread({ modelToken });
  assert.match(created.activeThread.token, TOKEN_PATTERN);
  const startThreadCall = supervisor.calls.find(([name]) => name === "startThread")[1];
  assert.deepEqual(startThreadCall, {
    cwd: canonicalRoot,
    model: "raw-model-selection-id",
    approvalPolicy: "never",
    sandbox: "read-only",
    ephemeral: false,
  });

  await assert.rejects(controller.cancelActiveTurn(), {
    code: "CODEX_ACTIVE_TURN_REQUIRED",
  });

  await controller.sendMessage({
    text: "This is a safe, read-only request.",
    modelToken,
    effortToken,
  });
  const startTurnCall = supervisor.calls.find(([name]) => name === "startTurn")[1];
  assert.deepEqual(startTurnCall, {
    threadId: CREATED_THREAD_ID,
    cwd: canonicalRoot,
    text: "This is a safe, read-only request.",
    model: "raw-model-selection-id",
    effort: "medium",
    approvalPolicy: "never",
    networkAccess: false,
  });

  await controller.cancelActiveTurn();
  assert.deepEqual(supervisor.calls.find(([name]) => name === "interruptTurn")[1], {
    threadId: CREATED_THREAD_ID,
    turnId: TURN_ID,
  });

  supervisor.emit("notification", {
    method: "turn/completed",
    params: {
      threadId: CREATED_THREAD_ID,
      turn: { id: TURN_ID, status: "interrupted", startedAt: 1_700_000_200 },
    },
  });
  const originalThread = refreshed.threads[0].token;
  await controller.openThread({ threadToken: originalThread, modelToken });
  assert.deepEqual(supervisor.calls.findLast(([name]) => name === "resumeThread")[1], {
    threadId: THREAD_ID,
    cwd: canonicalRoot,
    model: "raw-model-selection-id",
    approvalPolicy: "never",
    sandbox: "read-only",
  });
});

test("a pending turn start rejects a concurrent turn", async (t) => {
  let resolveTurn;
  const { controller, supervisor } = await createFixture(t, (fake) => {
    fake.startTurnImplementation = () =>
      new Promise((resolve) => {
        resolveTurn = resolve;
      });
  });
  await openDefaultThread(controller);

  const first = controller.sendMessage({ text: "First safe prompt" });
  await assert.rejects(controller.sendMessage({ text: "Second safe prompt" }), {
    code: "CODEX_TURN_ALREADY_ACTIVE",
  });
  assert.equal(supervisor.calls.filter(([name]) => name === "startTurn").length, 1);
  resolveTurn(supervisor.startTurnResult);
  await first;
});

test("terminal turn identity transitions safely across consecutive turns and early notifications", async (t) => {
  const secondTurnId = "019c-second-project-turn";
  const { controller, supervisor } = await createFixture(t);
  await openDefaultThread(controller);

  await controller.sendMessage({ text: "First bounded prompt" });
  supervisor.emit("notification", {
    method: "turn/completed",
    params: {
      threadId: THREAD_ID,
      turn: { id: TURN_ID, status: "completed", startedAt: 1_700_000_200 },
    },
  });

  supervisor.startTurnImplementation = () => {
    const response = {
      turn: { id: secondTurnId, status: "inProgress", startedAt: 1_700_000_300 },
    };
    supervisor.emit("notification", {
      method: "turn/started",
      params: { threadId: THREAD_ID, turn: response.turn },
    });
    return Promise.resolve(response);
  };
  const second = await controller.sendMessage({ text: "Second bounded prompt" });

  assert.equal(second.activeTurn.status, "inProgress");
  assert.equal(second.activeTurn.startedAt, 1_700_000_300_000);
  assert.equal(supervisor.calls.filter(([name]) => name === "startTurn").length, 2);
  supervisor.emit("notification", {
    method: "turn/completed",
    params: {
      threadId: THREAD_ID,
      turn: { id: secondTurnId, status: "completed", startedAt: 1_700_000_300 },
    },
  });
  assert.equal(controller.getSnapshot().activeTurn.status, "completed");
});

test("refresh is rejected during an active turn without orphaning cancellation state", async (t) => {
  const { controller, supervisor } = await createFixture(t);
  await openDefaultThread(controller);
  await controller.sendMessage({ text: "Keep this turn active" });
  const before = controller.getSnapshot();

  await assert.rejects(controller.refresh(), { code: "CODEX_TURN_ALREADY_ACTIVE" });
  const after = controller.getSnapshot();
  assert.deepEqual(after.activeThread, before.activeThread);
  assert.deepEqual(after.activeTurn, before.activeTurn);
  await controller.cancelActiveTurn();
  assert.equal(supervisor.calls.filter(([name]) => name === "interruptTurn").length, 1);
});

test("thread mutations are serialized and invalid tokens do not wedge the operation lock", async (t) => {
  const start = deferred();
  const { controller, supervisor } = await createFixture(t, (fake) => {
    fake.startThread = async (options) => {
      fake.calls.push(["startThread", options]);
      return start.promise;
    };
  });
  const refreshed = await controller.refresh();
  await assert.rejects(
    controller.openThread({ threadToken: "01234567-89ab-4cde-8fab-0123456789ab" }),
    { code: "CODEX_THREAD_TOKEN_INVALID" },
  );

  const creating = controller.createThread();
  await assert.rejects(controller.openThread({ threadToken: refreshed.threads[0].token }), {
    code: "CODEX_OPERATION_IN_PROGRESS",
  });
  start.resolve(supervisor.startThreadResult);
  await creating;
  await controller.openThread({ threadToken: refreshed.threads[0].token });
});

test("persistent project-thread creation has a rolling bound", async (t) => {
  const { controller, supervisor } = await createFixture(t);
  await controller.refresh();

  for (let index = 0; index < 10; index += 1) await controller.createThread();
  await assert.rejects(controller.createThread(), { code: "CODEX_THREAD_CREATE_RATE_LIMITED" });
  assert.equal(supervisor.calls.filter(([name]) => name === "startThread").length, 10);
});

test("persistent project-thread creation has a session bound", async (t) => {
  let now = 1_700_000_000_000;
  t.mock.method(Date, "now", () => now);
  const { controller, supervisor } = await createFixture(t);
  await controller.refresh();

  for (let index = 0; index < 25; index += 1) {
    await controller.createThread();
    if ((index + 1) % 10 === 0) now += 60_001;
  }
  await assert.rejects(controller.createThread(), { code: "CODEX_THREAD_CREATE_LIMIT_REACHED" });
  assert.equal(supervisor.calls.filter(([name]) => name === "startThread").length, 25);
});

test("notifications expose only agent deltas, safe item summaries, lifecycle, and decline audit", async (t) => {
  const { controller, supervisor } = await createFixture(t);
  await openDefaultThread(controller);
  await controller.sendMessage({ text: "Summarize safely." });

  supervisor.emit("notification", {
    method: "item/agentMessage/delta",
    params: {
      threadId: THREAD_ID,
      turnId: TURN_ID,
      itemId: "agent-item",
      delta: "Hello ",
    },
  });
  supervisor.emit("notification", {
    method: "item/agentMessage/delta",
    params: {
      threadId: THREAD_ID,
      turnId: TURN_ID,
      itemId: "agent-item",
      delta: "world.",
    },
  });
  supervisor.emit("notification", {
    method: "item/started",
    params: {
      threadId: THREAD_ID,
      turnId: TURN_ID,
      startedAtMs: 1_700_000_300_000,
      item: {
        type: "commandExecution",
        id: "command-item",
        status: "inProgress",
        command: "print-command-secret",
        cwd: "C:\\private\\command-cwd",
        processId: "raw-process-id",
        aggregatedOutput: "raw-output-secret",
      },
    },
  });
  supervisor.emit("notification", {
    method: "item/completed",
    params: {
      threadId: THREAD_ID,
      turnId: TURN_ID,
      completedAtMs: 1_700_000_301_000,
      item: {
        type: "fileChange",
        id: "file-item",
        status: "completed",
        changes: [
          {
            path: "C:\\private\\changed-file.lua",
            diff: "raw-diff-secret",
          },
        ],
      },
    },
  });
  supervisor.emit("notification", {
    method: "item/completed",
    params: {
      threadId: THREAD_ID,
      turnId: TURN_ID,
      completedAtMs: 1_700_000_302_000,
      item: {
        type: "agentMessage",
        id: "agent-item",
        status: "completed",
        text: "raw-completed-message-secret",
      },
    },
  });
  for (const method of [
    "item/commandExecution/outputDelta",
    "item/fileChange/patchUpdated",
    "item/reasoning/textDelta",
    "account/updated",
    "unknown/private-notification",
  ]) {
    supervisor.emit("notification", { method, params: { secret: "ignored-notification-secret" } });
  }
  supervisor.emit("serverRequestAutoDeclined", {
    id: "stale-approval-id",
    method: "item/fileChange/requestApproval",
    params: { threadId: "different-thread", turnId: TURN_ID },
  });
  supervisor.emit("notification", {
    method: "turn/completed",
    params: {
      threadId: THREAD_ID,
      turn: {
        id: TURN_ID,
        status: "completed",
        error: { message: "raw-turn-error-secret" },
      },
    },
  });
  supervisor.emit("serverRequestAutoDeclined", {
    id: "raw-approval-id",
    method: "item/commandExecution/requestApproval",
    params: {
      threadId: THREAD_ID,
      turnId: TURN_ID,
      command: "raw-approval-command-secret",
      cwd: "C:\\private\\approval-cwd",
    },
  });

  const snapshot = controller.getSnapshot();
  const agent = snapshot.timeline.find((entry) => entry.kind === "agent-message");
  const command = snapshot.timeline.find((entry) => entry.kind === "command");
  const file = snapshot.timeline.find((entry) => entry.kind === "file-change");
  const approval = snapshot.timeline.find((entry) => entry.kind === "approval");
  assert.equal(agent.body, "Hello world.");
  assert.equal(agent.phase, "completed");
  assert.equal(command.title, "Command execution");
  assert.equal(command.body, null);
  assert.equal(file.title, "File change");
  assert.equal(file.body, null);
  assert.equal(approval.status, "declined");
  assert.equal(snapshot.timeline.filter((entry) => entry.kind === "approval").length, 1);
  assert.equal(snapshot.activeTurn.status, "completed");
  assert.equal(snapshot.activeTurn.startedAt, 1_700_000_200_000);
  assert.equal(supervisor.listenerCount("serverRequest"), 0);

  const serialized = JSON.stringify(snapshot);
  for (const forbidden of [
    "print-command-secret",
    "command-cwd",
    "raw-process-id",
    "raw-output-secret",
    "changed-file.lua",
    "raw-diff-secret",
    "raw-completed-message-secret",
    "ignored-notification-secret",
    "raw-approval-id",
    "raw-approval-command-secret",
    "approval-cwd",
    "raw-turn-error-secret",
    TURN_ID,
  ]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
});

test("timeline count, message bodies, and the serialized snapshot remain bounded", async (t) => {
  const { controller, supervisor } = await createFixture(t);
  await openDefaultThread(controller);
  await controller.sendMessage({ text: "Stream a bounded response." });

  supervisor.emit("notification", {
    method: "item/agentMessage/delta",
    params: {
      threadId: THREAD_ID,
      turnId: TURN_ID,
      itemId: "large-agent-item",
      delta: "x".repeat(100_000),
    },
  });
  for (let index = 0; index < 210; index += 1) {
    supervisor.emit("serverRequestAutoDeclined", {
      id: `approval-${index}`,
      method: "item/permissions/requestApproval",
      params: {
        threadId: THREAD_ID,
        turnId: TURN_ID,
        privateValue: `private-${index}`,
      },
    });
  }

  const snapshot = controller.getSnapshot();
  assert.equal(snapshot.timeline.length, 200);
  assert.equal(snapshot.streamTruncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(snapshot), "utf8") <= 524_288);
  assert.equal(JSON.stringify(snapshot).includes("private-209"), false);
});

test("stream deltas coalesce onto one bounded publish timer and disposal cancels it", async (t) => {
  const { controller, supervisor } = await createFixture(t);
  await openDefaultThread(controller);
  await controller.sendMessage({ text: "Stream a coalesced response" });
  let deliveries = 0;
  controller.subscribe(() => {
    deliveries += 1;
  });

  for (let index = 0; index < 20; index += 1) {
    supervisor.emit("notification", {
      method: "item/agentMessage/delta",
      params: {
        threadId: THREAD_ID,
        turnId: TURN_ID,
        itemId: "coalesced-agent-item",
        delta: String(index % 10),
      },
    });
  }
  assert.equal(deliveries, 0);
  await delay(35);
  assert.equal(deliveries, 1);
  assert.equal(
    controller.getSnapshot().timeline.find((entry) => entry.kind === "agent-message").body,
    "01234567890123456789",
  );

  supervisor.emit("notification", {
    method: "item/agentMessage/delta",
    params: {
      threadId: THREAD_ID,
      turnId: TURN_ID,
      itemId: "coalesced-agent-item",
      delta: "late",
    },
  });
  controller.dispose();
  await delay(35);
  assert.equal(deliveries, 1);
});

test("a malformed late refresh response rolls back all staged state atomically", async (t) => {
  const { controller, supervisor } = await createFixture(t);
  const initial = await openDefaultThread(controller);
  const activeToken = initial.activeThread.token;
  const modelToken = initial.models[0].token;
  supervisor.account = { account: null, requiresOpenaiAuth: true };
  supervisor.models = { data: [], nextCursor: null };
  supervisor.threads = { data: [], nextCursor: null, backwardsCursor: null };
  supervisor.mcpServers = { data: [{ name: "invalid", tools: null }], nextCursor: null };

  await assert.rejects(controller.refresh(), { code: "CODEX_PROTOCOL_ERROR" });
  const after = controller.getSnapshot();
  assert.equal(after.activeThread.token, activeToken);
  assert.equal(after.models[0].token, modelToken);
  assert.equal(after.threads.length, 1);
  assert.equal(after.account.type, "chatgpt");
  assert.equal(after.status.error.code, "CODEX_PROTOCOL_ERROR");
});

test("a bounded refresh page preserves the selected idle thread and its timeline", async (t) => {
  const { controller, supervisor } = await createFixture(t);
  const opened = await openDefaultThread(controller);
  await controller.sendMessage({ text: "Preserve this completed turn." });
  supervisor.emit("notification", {
    method: "turn/completed",
    params: { threadId: THREAD_ID, turn: { id: TURN_ID, status: "completed" } },
  });
  const before = controller.getSnapshot();
  supervisor.threads = {
    data: Array.from({ length: 100 }, (_, index) => threadValue(`019c-other-${index}`)),
    nextCursor: "next-page",
    backwardsCursor: null,
  };

  const refreshed = await controller.refresh();
  assert.equal(refreshed.activeThread.token, opened.activeThread.token);
  assert.equal(
    refreshed.threads.some((thread) => thread.token === opened.activeThread.token),
    true,
  );
  assert.deepEqual(refreshed.timeline, before.timeline);
  assert.deepEqual(refreshed.activeTurn, before.activeTurn);
  assert.equal(refreshed.threads.length, 100);
});

test("a complete refresh page clears a selected thread that no longer exists", async (t) => {
  const { controller, supervisor } = await createFixture(t);
  await openDefaultThread(controller);
  await controller.sendMessage({ text: "Complete before the thread disappears." });
  supervisor.emit("notification", {
    method: "turn/completed",
    params: { threadId: THREAD_ID, turn: { id: TURN_ID, status: "completed" } },
  });
  supervisor.threads = { data: [], nextCursor: null, backwardsCursor: null };

  const refreshed = await controller.refresh();
  assert.equal(refreshed.activeThread, null);
  assert.equal(refreshed.activeTurn, null);
  assert.deepEqual(refreshed.timeline, []);
  assert.deepEqual(refreshed.threads, []);
});

test("crash and operation failures expose only local allowlisted errors", async (t) => {
  const { controller, supervisor } = await createFixture(t);
  supervisor.models = undefined;
  const rawFailure = new Error(
    "C:\\Users\\private\\codex.exe failed for private@example.test with token raw-token",
  );
  supervisor.listModels = async () => {
    throw rawFailure;
  };

  await assert.rejects(controller.refresh(), (error) => {
    assert.equal(error.code, "CODEX_OPERATION_FAILED");
    assert.equal(error.message.includes("private"), false);
    return true;
  });
  let serialized = JSON.stringify(controller.getSnapshot());
  assert.equal(serialized.includes("private@example.test"), false);
  assert.equal(serialized.includes("raw-token"), false);

  supervisor.state = "crashed";
  const crash = new Error("raw crash path C:\\private\\child.exe");
  crash.code = "CODEX_APP_SERVER_CRASHED";
  supervisor.emit("crash", crash);
  const snapshot = controller.getSnapshot();
  assert.equal(snapshot.status.state, "crashed");
  assert.equal(snapshot.status.error.code, "CODEX_APP_SERVER_CRASHED");
  serialized = JSON.stringify(snapshot);
  assert.equal(serialized.includes("raw crash path"), false);
  assert.equal(serialized.includes("child.exe"), false);
});

test("retryStart performs bounded cleanup, refreshes, and revisions stay monotonic", async (t) => {
  const { controller, supervisor } = await createFixture(t, (fake) => {
    fake.state = "crashed";
  });
  const revisions = [];
  const unsubscribe = controller.subscribe((snapshot) => revisions.push(snapshot.revision));

  const snapshot = await controller.retryStart();
  assert.equal(snapshot.status.state, "ready");
  assert.deepEqual(
    supervisor.calls.filter(([name]) => name === "stop" || name === "start").map(([name]) => name),
    ["stop", "start"],
  );
  assert.ok(revisions.length >= 3);
  assert.deepEqual(
    revisions,
    [...revisions].sort((left, right) => left - right),
  );
  assert.equal(new Set(revisions).size, revisions.length);
  unsubscribe();
  unsubscribe();
});

test("subscriptions are isolated and dispose removes every owned listener", async (t) => {
  const { controller, supervisor } = await createFixture(t);
  let delivered = 0;
  const removeThrowing = controller.subscribe(() => {
    throw new Error("private listener failure");
  });
  const removeCounting = controller.subscribe(() => {
    delivered += 1;
  });

  await controller.refresh();
  await controller.refresh();
  assert.equal(delivered, 2);
  removeThrowing();
  removeThrowing();
  removeCounting();
  removeCounting();

  assert.equal(supervisor.listenerCount("ready"), 1);
  assert.equal(supervisor.listenerCount("crash"), 1);
  assert.equal(supervisor.listenerCount("notification"), 1);
  assert.equal(supervisor.listenerCount("serverRequestAutoDeclined"), 1);
  assert.equal(supervisor.listenerCount("serverRequest"), 0);
  controller.dispose();
  controller.dispose();
  assert.equal(supervisor.listenerCount("ready"), 0);
  assert.equal(supervisor.listenerCount("crash"), 0);
  assert.equal(supervisor.listenerCount("notification"), 0);
  assert.equal(supervisor.listenerCount("serverRequestAutoDeclined"), 0);
  assert.throws(() => controller.getSnapshot(), { code: "CODEX_APP_SERVER_NOT_READY" });
});
