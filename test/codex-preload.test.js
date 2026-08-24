import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { CHANNELS } = require("../src/codex-desktop-contract.cjs");
const { createCodexPreloadApi } = require("../src/codex-preload-api.cjs");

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

function fakeIpc() {
  const calls = [];
  const listeners = new Map();
  return {
    calls,
    listeners,
    async invoke(channel, input) {
      calls.push({ channel, input });
      return { ok: true, value: snapshot() };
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
      for (const listener of listeners.get(channel) ?? []) listener({ raw: true }, value);
    },
  };
}

test("preload exposes only fixed named Codex operations", async () => {
  const ipc = fakeIpc();
  const api = createCodexPreloadApi(ipc);

  assert.deepEqual(Object.keys(api), [
    "getSnapshot",
    "refresh",
    "retryStart",
    "createThread",
    "openThread",
    "sendMessage",
    "cancelActiveTurn",
    "onSnapshot",
  ]);
  assert.equal(Object.isFrozen(api), true);
  assert.equal("send" in api, false);
  assert.equal("invoke" in api, false);
  assert.equal("request" in api, false);

  const result = await api.getSnapshot();
  assert.equal(result.ok, true);
  assert.deepEqual(ipc.calls, [{ channel: CHANNELS.getSnapshot, input: undefined }]);
});

test("preload rejects injected fields and oversized prompts before IPC", async () => {
  const ipc = fakeIpc();
  const api = createCodexPreloadApi(ipc);

  await assert.rejects(
    api.createThread({ modelToken: "not-a-token", cwd: "C:\\secret" }),
    /unexpected/u,
  );
  await assert.rejects(api.sendMessage({ text: "x".repeat(32_769) }), /bounded/u);
  await assert.rejects(api.sendMessage({ text: "\0" }), /null/u);
  assert.equal(ipc.calls.length, 0);
});

test("preload validates every response and never returns an untrusted main payload", async () => {
  const ipc = fakeIpc();
  ipc.invoke = async () => ({
    ok: true,
    value: { ...snapshot(), executablePath: "C:\\private\\codex.exe" },
  });
  const api = createCodexPreloadApi(ipc);

  await assert.rejects(api.refresh(), /unexpected or missing fields/u);
});

test("snapshot subscriptions strip the Electron event and clean up exactly once", () => {
  const ipc = fakeIpc();
  const api = createCodexPreloadApi(ipc);
  const received = [];
  const unsubscribe = api.onSnapshot((value) => received.push(value));

  ipc.emit(CHANNELS.snapshot, snapshot(2));
  ipc.emit(CHANNELS.snapshot, { rawProtocol: true });
  assert.deepEqual(
    received.map(({ revision }) => revision),
    [2],
  );

  unsubscribe();
  unsubscribe();
  ipc.emit(CHANNELS.snapshot, snapshot(3));
  assert.deepEqual(
    received.map(({ revision }) => revision),
    [2],
  );
  assert.equal(ipc.listeners.get(CHANNELS.snapshot)?.size, 0);
});

test("snapshot subscriptions multiplex one IPC listener and enforce the callback bound", () => {
  const ipc = fakeIpc();
  const api = createCodexPreloadApi(ipc);
  const received = [];
  const unsubscribeFirst = api.onSnapshot((value) => received.push(["first", value.revision]));
  const unsubscribeSecond = api.onSnapshot((value) => received.push(["second", value.revision]));

  assert.equal(ipc.listeners.get(CHANNELS.snapshot)?.size, 1);
  ipc.emit(CHANNELS.snapshot, snapshot(2));
  assert.deepEqual(received, [
    ["first", 2],
    ["second", 2],
  ]);

  unsubscribeFirst();
  assert.equal(ipc.listeners.get(CHANNELS.snapshot)?.size, 1);
  unsubscribeSecond();
  assert.equal(ipc.listeners.get(CHANNELS.snapshot)?.size, 0);

  const unsubscribe = [];
  for (let index = 0; index < 32; index += 1) {
    unsubscribe.push(api.onSnapshot(() => undefined));
  }
  assert.throws(() => api.onSnapshot(() => undefined), /bounded snapshot listener limit/u);
  assert.equal(ipc.listeners.get(CHANNELS.snapshot)?.size, 1);
  for (const remove of unsubscribe) remove();
  assert.equal(ipc.listeners.get(CHANNELS.snapshot)?.size, 0);
});

test("a throwing snapshot callback is removed without affecting other callbacks", () => {
  const ipc = fakeIpc();
  const api = createCodexPreloadApi(ipc);
  let throwingCalls = 0;
  const received = [];
  api.onSnapshot(() => {
    throwingCalls += 1;
    throw new Error("renderer callback failed");
  });
  const unsubscribe = api.onSnapshot((value) => received.push(value.revision));

  ipc.emit(CHANNELS.snapshot, snapshot(2));
  ipc.emit(CHANNELS.snapshot, snapshot(3));

  assert.equal(throwingCalls, 1);
  assert.deepEqual(received, [2, 3]);
  assert.equal(ipc.listeners.get(CHANNELS.snapshot)?.size, 1);
  unsubscribe();
  assert.equal(ipc.listeners.get(CHANNELS.snapshot)?.size, 0);
});
