"use strict";

const {
  CHANNELS,
  OPERATIONS,
  validateRequest,
  validateResponse,
  validateSnapshot,
} = require("./codex-desktop-contract.cjs");

const MAX_SNAPSHOT_LISTENERS = 32;

function createCodexPreloadApi(ipcRenderer) {
  if (
    ipcRenderer === null ||
    typeof ipcRenderer !== "object" ||
    typeof ipcRenderer.invoke !== "function" ||
    typeof ipcRenderer.on !== "function" ||
    typeof ipcRenderer.removeListener !== "function"
  ) {
    throw new TypeError("A compatible Electron ipcRenderer is required.");
  }

  const invoke = async (operation, input) => {
    if (!OPERATIONS.includes(operation)) throw new TypeError("Unknown preload operation.");
    const request = validateRequest(operation, input);
    const response = await ipcRenderer.invoke(CHANNELS[operation], request);
    return validateResponse(operation, response);
  };

  const snapshotListeners = new Map();
  let snapshotChannelAttached = false;
  const detachSnapshotChannel = () => {
    if (!snapshotChannelAttached || snapshotListeners.size > 0) return;
    snapshotChannelAttached = false;
    ipcRenderer.removeListener(CHANNELS.snapshot, dispatchSnapshot);
  };
  const dispatchSnapshot = (_event, candidate) => {
    let snapshot;
    try {
      snapshot = validateSnapshot(candidate);
    } catch {
      return;
    }
    for (const [key, listener] of [...snapshotListeners]) {
      try {
        listener(snapshot);
      } catch {
        snapshotListeners.delete(key);
      }
    }
    detachSnapshotChannel();
  };

  return Object.freeze({
    getSnapshot: () => invoke("getSnapshot"),
    refresh: () => invoke("refresh"),
    retryStart: () => invoke("retryStart"),
    createThread: (input) => invoke("createThread", input),
    openThread: (input) => invoke("openThread", input),
    sendMessage: (input) => invoke("sendMessage", input),
    cancelActiveTurn: () => invoke("cancelActiveTurn"),
    onSnapshot(listener) {
      if (typeof listener !== "function") {
        throw new TypeError("onSnapshot requires a callback.");
      }
      if (snapshotListeners.size >= MAX_SNAPSHOT_LISTENERS) {
        throw new TypeError("The bounded snapshot listener limit was reached.");
      }
      const key = Symbol("snapshot-listener");
      let subscribed = true;
      snapshotListeners.set(key, listener);
      if (!snapshotChannelAttached) {
        snapshotChannelAttached = true;
        ipcRenderer.on(CHANNELS.snapshot, dispatchSnapshot);
      }
      return () => {
        if (!subscribed) return;
        subscribed = false;
        snapshotListeners.delete(key);
        detachSnapshotChannel();
      };
    },
  });
}

module.exports = Object.freeze({ createCodexPreloadApi });
