import { strict as assert } from "node:assert";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { app, BrowserWindow, ipcMain } from "electron";
import { CodexAppServerSupervisor } from "../src/codex-app-server.js";
import { CodexDesktopIpc } from "../src/codex-ipc.js";
import { CodexUiController } from "../src/codex-ui-controller.js";
import { createWindowOptions } from "../src/window-options.js";
import { requireAbsoluteLocalPath } from "./lib/workspace-paths.mjs";

const APPLICATION_ROOT = fileURLToPath(new URL("..", import.meta.url));
const PRELOAD_SCRIPT = fileURLToPath(new URL("../src/preload.bundle.cjs", import.meta.url));
const RENDERER_PAGE = fileURLToPath(new URL("../apps/desktop/dist/index.html", import.meta.url));
const RENDERER_URL = pathToFileURL(RENDERER_PAGE).href;
const EVIDENCE_ROOT = requireAbsoluteLocalPath(
  process.env.RBX_CONTROL_EVIDENCE_ROOT ?? path.resolve(APPLICATION_ROOT, "..", "Evidence"),
  "RBX_CONTROL_EVIDENCE_ROOT",
);
const EVIDENCE_PATH = path.join(EVIDENCE_ROOT, "phase9b-agent-fail-closed-gate.png");

let stage = "waiting-for-ready";

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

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

async function waitForRenderer(window, expression, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await window.webContents.executeJavaScript(expression)) return;
    await delay(100);
  }
  throw new Error("Renderer state did not reach the expected bounded smoke-test condition.");
}

async function run() {
  const executablePath = process.env.RBX_CONTROL_CODEX_EXECUTABLE;
  assert.equal(typeof executablePath, "string", "RBX_CONTROL_CODEX_EXECUTABLE is required.");
  assert.ok(path.isAbsolute(executablePath), "RBX_CONTROL_CODEX_EXECUTABLE must be absolute.");

  let window;
  let supervisor;
  let controller;
  let desktopIpc;
  let smokeError;
  try {
    stage = "building-main-bridge";
    supervisor = new CodexAppServerSupervisor({
      executablePath,
      allowedWorkingDirectories: [APPLICATION_ROOT],
    });
    controller = new CodexUiController({
      supervisor,
      projectRoot: APPLICATION_ROOT,
      projectName: "RBX Control workspace",
    });
    desktopIpc = new CodexDesktopIpc({
      ipcMain,
      controller,
      allowedRendererUrls: [RENDERER_URL],
    });
    desktopIpc.register();

    window = new BrowserWindow({
      ...createWindowOptions({
        platform: process.platform,
        useDarkColors: true,
        preload: PRELOAD_SCRIPT,
      }),
      width: 1440,
      height: 1000,
      show: false,
    });
    desktopIpc.authorize(window.webContents);
    window.webContents.session.setPermissionCheckHandler(() => false);
    window.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) =>
      callback(false),
    );
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

    stage = "loading-local-renderer";
    await bounded(window.loadFile(RENDERER_PAGE), 20_000, "Renderer load");
    stage = "connecting-codex";
    await bounded(controller.retryStart(), 60_000, "Codex connection");

    stage = "opening-agent-page";
    await window.webContents.executeJavaScript(`(() => {
      document.querySelector('[data-page-nav="agent"]')?.click();
    })()`);
    await waitForRenderer(
      window,
      `(() => document.querySelector('[data-page-view="agent"] h1')?.textContent === "Agent" &&
        document.querySelector('[data-page-view="agent"]')?.textContent?.includes("Ready") === true &&
        document.querySelector('#agent-prompt-code')?.textContent === "CODEX_RESTRICTED_READ_UNAVAILABLE" &&
        document.querySelector('[data-page-view="agent"]')?.textContent?.includes("History only") === true &&
        document.body.textContent?.includes("Prompt submission is intentionally disabled") === true &&
        [...document.querySelectorAll("button")].some(
          (button) => button.textContent?.includes("Send unavailable") && button.disabled,
        ) && document.querySelector("#agent-prompt")?.disabled === true)()`,
      20_000,
    );

    stage = "verifying-main-process-conversation-gate";
    assert.equal(controller.getSnapshot().status.state, "ready");
    const ipcResults = await window.webContents.executeJavaScript(`Promise.all([
      window.rbxControl.codex.createThread({}),
      window.rbxControl.codex.openThread({ threadToken: "00000000-0000-4000-8000-000000000003" }),
      window.rbxControl.codex.sendMessage({ text: "This prompt must never reach Codex." }),
    ])`);
    for (const ipcResult of ipcResults) {
      assert.deepEqual(ipcResult, {
        ok: false,
        error: {
          code: "CODEX_RESTRICTED_READ_UNAVAILABLE",
          message:
            "Conversation changes are disabled because this verified Codex protocol cannot restrict readable filesystem roots or isolate inherited tools.",
          retryable: false,
        },
      });
    }

    stage = "capturing-security-boundary";
    const rectangle = await window.webContents.executeJavaScript(`(() => {
      const panel = document.querySelector('[aria-labelledby="composer-title"]');
      panel?.scrollIntoView({ block: "center" });
      const bounds = panel?.getBoundingClientRect();
      if (!bounds) return null;
      return {
        x: Math.max(0, Math.floor(bounds.x)),
        y: Math.max(0, Math.floor(bounds.y)),
        width: Math.max(1, Math.floor(Math.min(bounds.width, window.innerWidth - bounds.x))),
        height: Math.max(1, Math.floor(Math.min(bounds.height, window.innerHeight - bounds.y))),
      };
    })()`);
    assert.ok(rectangle !== null && rectangle.width > 0 && rectangle.height > 0);
    await delay(100);
    const screenshot = await window.webContents.capturePage(rectangle);
    await mkdir(EVIDENCE_ROOT, { recursive: true });
    await writeFile(EVIDENCE_PATH, screenshot.toPNG());
    stage = "completed";
  } catch (error) {
    smokeError = error;
  } finally {
    try {
      desktopIpc?.dispose();
    } catch (error) {
      smokeError ??= error;
    }
    try {
      controller?.dispose();
    } catch (error) {
      smokeError ??= error;
    }
    try {
      if (supervisor !== undefined) await supervisor.stop();
    } catch (error) {
      smokeError ??= error;
    }
    try {
      if (window !== undefined && !window.isDestroyed()) window.destroy();
    } catch (error) {
      smokeError ??= error;
    }
  }

  if (smokeError !== undefined) throw smokeError;
  console.log(`RBX_PHASE9B_DESKTOP_FAIL_CLOSED_GATE_PASSED evidence=${EVIDENCE_PATH}`);
}

app
  .whenReady()
  .then(run)
  .then(() => app.quit())
  .catch((error) => {
    const code = typeof error?.code === "string" ? error.code : "RBX_DESKTOP_SMOKE_FAILED";
    console.error(`RBX desktop smoke failed during ${stage} (${code}).`);
    app.exit(1);
  });
