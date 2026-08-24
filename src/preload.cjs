"use strict";

const { contextBridge, ipcRenderer } = require("electron");
const { createCodexPreloadApi } = require("./codex-preload-api.cjs");
const { createControlPreloadApi } = require("./control-preload-api.cjs");

contextBridge.exposeInMainWorld(
  "rbxControl",
  Object.freeze({
    codex: createCodexPreloadApi(ipcRenderer),
    control: createControlPreloadApi(ipcRenderer),
  }),
);
