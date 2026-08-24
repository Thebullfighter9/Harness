import path from "node:path";

export function createWindowOptions({
  platform = process.platform,
  useDarkColors = false,
  preload,
} = {}) {
  const isMac = platform === "darwin";

  if (typeof preload !== "string" || !path.isAbsolute(preload)) {
    throw new TypeError("An absolute preload script path is required.");
  }

  return {
    width: 1280,
    height: 800,
    minWidth: 640,
    minHeight: 420,
    show: false,
    title: "RBX Control",
    backgroundColor: useDarkColors ? "#0c1017" : "#f4f6f9",
    titleBarStyle: isMac ? "hiddenInset" : "default",
    titleBarOverlay: isMac,
    autoHideMenuBar: platform === "win32",
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  };
}
