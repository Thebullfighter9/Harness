import { fileURLToPath, pathToFileURL } from "node:url";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  Tray,
} from "electron";
import { CodexAppServerSupervisor } from "./codex-app-server.js";
import { CodexDesktopIpc } from "./codex-ipc.js";
import { CodexUiController } from "./codex-ui-controller.js";
import { ControlHostSupervisor } from "./control-host-supervisor.js";
import { ControlDesktopIpc } from "./control-ipc.js";
import { ControlUiController } from "./control-ui-controller.js";
import { applyMacTitleBarStyle } from "./mac-titlebar.js";
import { isExactRendererUrl } from "./renderer-security.js";
import { createTrayMenuTemplate, shouldHideWindowOnClose } from "./window-lifecycle.js";
import { createWindowOptions } from "./window-options.js";

const APP_NAME = "RBX Control";
const STARTUP_PAGE = fileURLToPath(new URL("./startup.html", import.meta.url));
const PRELOAD_SCRIPT = fileURLToPath(new URL("./preload.bundle.cjs", import.meta.url));
const RENDERER_PAGE = fileURLToPath(new URL("../apps/desktop/dist/index.html", import.meta.url));
const RENDERER_URL = pathToFileURL(RENDERER_PAGE).href;
const TRAY_ICON = fileURLToPath(new URL("../assets/tray.png", import.meta.url));
const TRAY_TEMPLATE_ICON = fileURLToPath(new URL("../assets/trayTemplate.png", import.meta.url));
const APPLICATION_ROOT = fileURLToPath(new URL("..", import.meta.url));
const WORKSPACE_LABEL = "RBX Control workspace";

let mainWindow;
let codexAppServer;
let codexUiController;
let codexDesktopIpc;
let controlHost;
let controlUiController;
let controlDesktopIpc;
let tray;
let trayAvailable = false;
let isQuitting = false;
let quitCleanupStarted = false;
let quitCleanupFinished = false;

app.setName(APP_NAME);

async function loadRenderer(window) {
  await window.loadFile(RENDERER_PAGE);
}

async function showMainWindow() {
  if (!mainWindow) {
    await createWindow();
    if (mainWindow) await loadRenderer(mainWindow);
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createWindow() {
  if (process.platform === "win32") Menu.setApplicationMenu(null);

  mainWindow = new BrowserWindow(
    createWindowOptions({
      platform: process.platform,
      useDarkColors: nativeTheme.shouldUseDarkColors,
      preload: PRELOAD_SCRIPT,
    }),
  );
  codexDesktopIpc?.authorize(mainWindow.webContents);
  controlDesktopIpc?.authorize(mainWindow.webContents);

  if (process.platform === "win32") {
    mainWindow.setMenu(null);
    mainWindow.setMenuBarVisibility(false);
  }

  mainWindow.webContents.session.setPermissionCheckHandler(() => false);
  mainWindow.webContents.session.setPermissionRequestHandler(
    (_webContents, _permission, callback) => {
      callback(false);
    },
  );

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  const guardNavigation = (event, url) => {
    if (isExactRendererUrl(url, RENDERER_URL)) return;
    event.preventDefault();
  };
  mainWindow.webContents.on("will-navigate", guardNavigation);
  mainWindow.webContents.on("will-redirect", guardNavigation);

  mainWindow.webContents.on("did-finish-load", () => {
    if (isExactRendererUrl(mainWindow.webContents.getURL(), RENDERER_URL)) {
      codexDesktopIpc?.authorize(mainWindow.webContents);
      controlDesktopIpc?.authorize(mainWindow.webContents);
    }
    if (process.platform === "darwin") void applyMacTitleBarStyle(mainWindow.webContents);
  });
  mainWindow.webContents.on("render-process-gone", () => {
    codexDesktopIpc?.revoke(mainWindow?.webContents);
    controlDesktopIpc?.revoke(mainWindow?.webContents);
  });

  mainWindow.once("ready-to-show", () => mainWindow?.show());
  mainWindow.on("close", (event) => {
    if (!shouldHideWindowOnClose(isQuitting, trayAvailable)) return;
    event.preventDefault();
    mainWindow?.hide();
  });
  mainWindow.on("closed", () => {
    codexDesktopIpc?.revoke(mainWindow?.webContents);
    controlDesktopIpc?.revoke(mainWindow?.webContents);
    mainWindow = undefined;
  });

  return mainWindow.loadFile(STARTUP_PAGE);
}

function createTray() {
  const trayIcon = nativeImage.createFromPath(
    process.platform === "darwin" ? TRAY_TEMPLATE_ICON : TRAY_ICON,
  );
  if (process.platform === "darwin") trayIcon.setTemplateImage(true);
  tray = new Tray(trayIcon);
  tray.setToolTip(APP_NAME);
  tray.setContextMenu(
    Menu.buildFromTemplate(
      createTrayMenuTemplate({
        locale: app.getLocale(),
        appName: APP_NAME,
        showWindow: () => void showMainWindow(),
        hideWindow: () => mainWindow?.hide(),
        quit: () => {
          isQuitting = true;
          app.quit();
        },
      }),
    ),
  );
  tray.on("click", () => void showMainWindow());
  trayAvailable = true;
}

function initializeCodexBridge() {
  codexAppServer = new CodexAppServerSupervisor({
    executablePath: process.env.RBX_CONTROL_CODEX_EXECUTABLE || undefined,
    allowedWorkingDirectories: [APPLICATION_ROOT],
  });
  codexUiController = new CodexUiController({
    supervisor: codexAppServer,
    projectRoot: APPLICATION_ROOT,
    projectName: WORKSPACE_LABEL,
  });
  codexDesktopIpc = new CodexDesktopIpc({
    ipcMain,
    controller: codexUiController,
    allowedRendererUrls: [RENDERER_URL],
  });
  codexDesktopIpc.register();
}

function initializeControlBridge() {
  controlHost = new ControlHostSupervisor({
    applicationRoot: APPLICATION_ROOT,
    resourcesPath: process.resourcesPath,
    isPackaged: app.isPackaged,
  });
  controlUiController = new ControlUiController({ supervisor: controlHost });
  controlDesktopIpc = new ControlDesktopIpc({
    ipcMain,
    controller: controlUiController,
    allowedRendererUrls: [RENDERER_URL],
  });
  controlDesktopIpc.register();
}

async function launch() {
  initializeCodexBridge();
  initializeControlBridge();
  const startupReady = createWindow();
  try {
    createTray();
  } catch (error) {
    console.warn(
      `System tray is unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  void codexUiController.retryStart().catch((error) => {
    const code = typeof error?.code === "string" ? error.code : "CODEX_APP_SERVER_START_FAILED";
    console.warn(`Codex App Server is unavailable (${code}).`);
  });
  void controlUiController.start().catch((error) => {
    const code = typeof error?.code === "string" ? error.code : "RBX_HOST_START_FAILED";
    console.warn(`RBX Control host is unavailable (${code}).`);
  });

  try {
    await startupReady;
    await loadRenderer(mainWindow);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await dialog.showMessageBox({
      type: "error",
      title: `${APP_NAME} failed to start`,
      message: "The local RBX Control renderer could not load.",
      detail: message,
    });
    app.quit();
  }
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    void showMainWindow();
  });

  app
    .whenReady()
    .then(launch)
    .catch((error) => {
      const code = typeof error?.code === "string" ? error.code : "RBX_DESKTOP_START_FAILED";
      console.error(`RBX Control Desktop startup failed (${code}).`);
      isQuitting = true;
      app.quit();
    });
}

app.on("activate", () => {
  void showMainWindow();
});

app.on("window-all-closed", () => {
  if (isQuitting || (!trayAvailable && process.platform !== "darwin")) app.quit();
});

app.on("before-quit", (event) => {
  isQuitting = true;
  if ((!codexAppServer && !controlHost) || quitCleanupFinished) return;
  if (quitCleanupStarted) {
    event.preventDefault();
    return;
  }

  event.preventDefault();
  quitCleanupStarted = true;
  codexDesktopIpc?.dispose();
  controlDesktopIpc?.dispose();
  codexUiController?.dispose();
  void Promise.all([
    Promise.resolve(controlUiController?.dispose()),
    codexAppServer?.stop().catch((error) => {
      const code = typeof error?.code === "string" ? error.code : "CODEX_APP_SERVER_STOP_FAILED";
      console.warn(`Codex App Server cleanup was incomplete (${code}).`);
    }),
    controlHost?.stop().catch((error) => {
      const code = typeof error?.code === "string" ? error.code : "RBX_HOST_STOP_FAILED";
      console.warn(`RBX Control host cleanup was incomplete (${code}).`);
    }),
  ]).finally(() => {
    quitCleanupFinished = true;
    app.quit();
  });
});
