import { strict as assert } from "node:assert";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow } from "electron";

const PRELOAD_SCRIPT = fileURLToPath(new URL("../src/preload.bundle.cjs", import.meta.url));
const STARTUP_PAGE = fileURLToPath(new URL("../src/startup.html", import.meta.url));
const EXPECTED_CODEX_METHODS = [
  "getSnapshot",
  "refresh",
  "retryStart",
  "createThread",
  "openThread",
  "sendMessage",
  "cancelActiveTurn",
  "onSnapshot",
];
const EXPECTED_CONTROL_METHODS = [
  "getSnapshot",
  "listProjects",
  "selectProject",
  "refresh",
  "cancelRefresh",
  "getActivityPage",
  "previewContext",
  "onSnapshot",
];

let stage = "waiting-for-ready";

async function bounded(promise, timeoutMs, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out.`)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function run() {
  let window;
  let smokeError;
  try {
    stage = "creating-window";
    window = new BrowserWindow({
      show: false,
      webPreferences: {
        preload: PRELOAD_SCRIPT,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });
    stage = "loading-startup-page";
    await bounded(window.loadFile(STARTUP_PAGE), 15_000, "Preload smoke renderer load");
    stage = "inspecting-renderer";
    const observation = await window.webContents.executeJavaScript(`(() => ({
      codexMethods: Object.keys(window.rbxControl?.codex ?? {}),
      controlMethods: Object.keys(window.rbxControl?.control ?? {}),
      codexFrozen: Object.isFrozen(window.rbxControl?.codex),
      controlFrozen: Object.isFrozen(window.rbxControl?.control),
      processType: typeof window.process,
      requireType: typeof window.require,
      ipcRendererExposed:
        "ipcRenderer" in (window.rbxControl?.codex ?? {}) ||
        "ipcRenderer" in (window.rbxControl?.control ?? {}),
      genericSendExposed:
        "send" in (window.rbxControl?.codex ?? {}) ||
        "send" in (window.rbxControl?.control ?? {}),
      genericInvokeExposed:
        "invoke" in (window.rbxControl?.codex ?? {}) ||
        "invoke" in (window.rbxControl?.control ?? {}),
      rawContextMethodExposed: [
        "contextRoutes",
        "contextResolve",
        "contextSearch",
        "getContextDocument",
        "getContextEntity",
        "getContextSourceStatus",
      ].some((method) => method in (window.rbxControl?.control ?? {})),
    }))()`);

    assert.deepEqual(observation.codexMethods, EXPECTED_CODEX_METHODS);
    assert.deepEqual(observation.controlMethods, EXPECTED_CONTROL_METHODS);
    assert.equal(observation.codexFrozen, true);
    assert.equal(observation.controlFrozen, true);
    assert.equal(observation.processType, "undefined");
    assert.equal(observation.requireType, "undefined");
    assert.equal(observation.ipcRendererExposed, false);
    assert.equal(observation.genericSendExposed, false);
    assert.equal(observation.genericInvokeExposed, false);
    assert.equal(observation.rawContextMethodExposed, false);
    stage = "completed";
  } catch (error) {
    smokeError = error;
  } finally {
    try {
      if (window !== undefined && !window.isDestroyed()) window.destroy();
    } catch (error) {
      smokeError ??= error;
    }
  }

  if (smokeError !== undefined) throw smokeError;
  console.log("RBX_PHASE9_PRELOAD_SMOKE_PASSED");
}

app
  .whenReady()
  .then(run)
  .then(() => app.quit())
  .catch((error) => {
    console.error(
      `RBX preload smoke failed during ${stage}: ${error instanceof Error ? error.message : String(error)}`,
    );
    app.exit(1);
  });
