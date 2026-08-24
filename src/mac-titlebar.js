export const MAC_TITLEBAR_HEIGHT = 38;

// hiddenInset paints page content over the native title bar, so the reserved
// inset needs an explicit CSS drag region or the window cannot be moved.
export const MAC_TITLEBAR_CSS = `
  :root {
    --native-titlebar-inset: env(titlebar-area-height, ${MAC_TITLEBAR_HEIGHT}px);
  }

  html {
    background-color: var(--surface-canvas, Canvas);
  }

  html::after {
    content: "";
    position: fixed;
    z-index: 2147483647;
    top: 0;
    left: env(titlebar-area-x, 0px);
    width: env(titlebar-area-width, 100%);
    height: env(titlebar-area-height, ${MAC_TITLEBAR_HEIGHT}px);
    -webkit-app-region: drag;
    app-region: drag;
  }

`;

export async function applyMacTitleBarStyle(webContents) {
  await webContents.insertCSS(MAC_TITLEBAR_CSS);
}
