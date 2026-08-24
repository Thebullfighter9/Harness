import assert from "node:assert/strict";
import test from "node:test";
import { createWindowOptions } from "../src/window-options.js";

test("macOS extends themed web content into the native title bar", () => {
  const options = createWindowOptions({ platform: "darwin", preload: "C:\\app\\preload.cjs" });

  assert.equal(options.titleBarStyle, "hiddenInset");
  assert.equal(options.titleBarOverlay, true);
});

test("Windows keeps the menu bar hidden", () => {
  const options = createWindowOptions({ platform: "win32", preload: "C:\\app\\preload.cjs" });

  assert.equal(options.autoHideMenuBar, true);
  assert.equal(options.titleBarStyle, "default");
  assert.equal(options.titleBarOverlay, false);
});

test("window remains usable at the Phase 9-B compact validation size", () => {
  const options = createWindowOptions({ platform: "win32", preload: "C:\\app\\preload.cjs" });

  assert.equal(options.minWidth <= 690, true);
  assert.equal(options.minHeight <= 449, true);
  assert.equal(options.width, 1280);
  assert.equal(options.height, 800);
  assert.equal(options.title, "RBX Control");
});

test("window background follows the system appearance before content loads", () => {
  assert.equal(
    createWindowOptions({ platform: "darwin", useDarkColors: false, preload: "/app/preload.cjs" })
      .backgroundColor,
    "#f4f6f9",
  );
  assert.equal(
    createWindowOptions({ platform: "darwin", useDarkColors: true, preload: "/app/preload.cjs" })
      .backgroundColor,
    "#0c1017",
  );
});

test("window uses only the explicit sandboxed preload bridge", () => {
  const options = createWindowOptions({ platform: "win32", preload: "C:\\app\\preload.cjs" });

  assert.equal(options.webPreferences.preload, "C:\\app\\preload.cjs");
  assert.equal(options.webPreferences.contextIsolation, true);
  assert.equal(options.webPreferences.nodeIntegration, false);
  assert.equal(options.webPreferences.sandbox, true);
  assert.equal(options.webPreferences.webSecurity, true);
  assert.throws(() => createWindowOptions({ platform: "win32" }), /preload/u);
  assert.throws(
    () => createWindowOptions({ platform: "win32", preload: "preload.cjs" }),
    /preload/u,
  );
});
