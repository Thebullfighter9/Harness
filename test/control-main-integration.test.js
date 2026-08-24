import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("Electron main owns one exact control host and binds it to the existing local renderer lifecycle", async () => {
  const source = await readFile(new URL("../src/main.js", import.meta.url), "utf8");
  assert.match(source, /new ControlHostSupervisor\(\{/u);
  assert.doesNotMatch(source, /RBX_CONTROL_HOST_EXECUTABLE/u);
  assert.match(source, /applicationRoot: APPLICATION_ROOT/u);
  assert.match(source, /resourcesPath: process\.resourcesPath/u);
  assert.match(source, /isPackaged: app\.isPackaged/u);
  assert.equal((source.match(/new ControlHostSupervisor/gu) ?? []).length, 1);
  assert.match(source, /controlDesktopIpc\?\.authorize\(mainWindow\.webContents\)/u);
  assert.match(source, /controlDesktopIpc\?\.revoke\(mainWindow\?\.webContents\)/u);
  assert.match(source, /void controlUiController\.start\(\)/u);
  assert.match(source, /controlHost\?\.stop\(\)/u);
  assert.doesNotMatch(source, /ControlHostSupervisor[\s\S]*shell:\s*true/u);
});

test("the Codex conversation fail-closed gate remains byte-for-byte present", async () => {
  const source = await readFile(new URL("../src/codex-ipc.js", import.meta.url), "utf8");
  assert.match(
    source,
    /if \(\["createThread", "openThread", "sendMessage"\]\.includes\(operation\)\)/u,
  );
  assert.match(source, /CODEX_RESTRICTED_READ_UNAVAILABLE/u);
  assert.match(
    source,
    /Conversation changes are disabled because this verified Codex protocol cannot restrict readable filesystem roots or isolate inherited tools\./u,
  );
});

test("packaging inputs include the schema and only the exact platform host executable names", async () => {
  const packageJson = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );
  assert.equal(packageJson.scripts.build.includes("build:host"), true);
  assert.equal(packageJson.scripts.build.startsWith("npm run check:context"), true);
  assert.equal(packageJson.scripts["build:host"], "cargo build --release --package roblox-control");
  assert.equal(
    packageJson.scripts["smoke:host-protocol"].includes("smoke-host-protocol.mjs"),
    true,
  );
  assert.equal(packageJson.build.files.includes("protocol/**/*"), true);
  for (const input of ["context/**/*", "docs/context/**/*", "docs/generated/**/*"]) {
    assert.equal(packageJson.build.files.includes(input), true);
  }
  assert.deepEqual(packageJson.build.extraResources, [
    {
      from: "target/release",
      to: "bin",
      filter: ["roblox-control.exe", "roblox-control"],
    },
  ]);
});

test("the generated preload contains both fixed bridges and no generic IPC facade", async () => {
  const [source, bundle] = await Promise.all([
    readFile(new URL("../src/preload.cjs", import.meta.url), "utf8"),
    readFile(new URL("../src/preload.bundle.cjs", import.meta.url), "utf8"),
  ]);
  for (const content of [source, bundle]) {
    assert.match(content, /codex: createCodexPreloadApi/u);
    assert.match(content, /control: createControlPreloadApi/u);
    assert.doesNotMatch(content, /\bipcRenderer\s*:/u);
  }
});
