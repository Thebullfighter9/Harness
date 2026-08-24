import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const lockPath = new URL("../config/roblox-toolchain.lock.json", import.meta.url);
const lock = JSON.parse(await readFile(lockPath, "utf8"));
const SHA256 = /^[a-f0-9]{64}$/;
const OFFICIAL_SOURCES = new Map([
  [
    "rokit",
    "https://github.com/rojo-rbx/rokit/releases/download/v1.2.0/rokit-1.2.0-windows-x86_64.zip",
  ],
  [
    "rojo",
    "https://github.com/rojo-rbx/rojo/releases/download/v7.7.0/rojo-7.7.0-windows-x86_64.zip",
  ],
  ["wally", "https://github.com/UpliftGames/wally/releases/download/v0.3.2/wally-v0.3.2-win64.zip"],
  [
    "selene",
    "https://github.com/Kampfkarren/selene/releases/download/0.31.0/selene-0.31.0-windows.zip",
  ],
  [
    "stylua",
    "https://github.com/JohnnyMorganz/StyLua/releases/download/v2.5.2/stylua-windows-x86_64.zip",
  ],
  ["luau", "https://github.com/luau-lang/luau/releases/download/0.735/luau-windows.zip"],
  ["luau-analyze", "https://github.com/luau-lang/luau/releases/download/0.735/luau-windows.zip"],
  ["luau-ast", "https://github.com/luau-lang/luau/releases/download/0.735/luau-windows.zip"],
  ["luau-compile", "https://github.com/luau-lang/luau/releases/download/0.735/luau-windows.zip"],
]);

test("Roblox toolchain lock covers every required portable command", () => {
  assert.equal(lock.schemaVersion, 1);
  assert.equal(lock.pathBase, "repositoryParent");
  assert.equal(lock.toolsRoot, "Tools");
  assert.equal(lock.rokitRoot, "Tools/rokit-home");
  assert.equal(path.isAbsolute(lock.toolsRoot), false);
  assert.equal(path.isAbsolute(lock.rokitRoot), false);
  assert.deepEqual(
    lock.portableTools
      .filter(({ required }) => required)
      .map(({ id }) => id)
      .sort(),
    ["luau", "luau-analyze", "rojo", "rokit", "selene", "stylua", "wally"],
  );
  assert.equal(new Set(lock.portableTools.map(({ id }) => id)).size, lock.portableTools.length);
});

test("portable binaries are pinned to official HTTPS assets and SHA-256 values", () => {
  for (const tool of lock.portableTools) {
    const source = new URL(tool.sourceUrl);
    assert.equal(source.protocol, "https:");
    assert.equal(source.hostname, "github.com");
    assert.equal(tool.sourceUrl, OFFICIAL_SOURCES.get(tool.id));
    assert.equal(typeof tool.required, "boolean");
    assert.match(tool.archiveSha256, SHA256);
    assert.match(tool.executableSha256, SHA256);
    assert.equal(path.isAbsolute(tool.installDirectory), false);
    assert.equal(path.isAbsolute(tool.executable), false);
    assert.equal(tool.installDirectory.includes(".."), false);
    assert.equal(tool.executable.includes(".."), false);
    assert.equal(tool.versionArguments.length > 0, true);
    assert.equal(tool.outputContains.length > 0, true);
  }
});

test("Rojo plugin and Jest Roblox are pinned without claiming runtime success", () => {
  assert.equal(lock.rojoPlugin.installerTool, "rojo");
  assert.match(lock.rojoPlugin.installedSha256, SHA256);
  assert.equal(path.isAbsolute(lock.rojoPlugin.relativeToLocalAppData), false);
  assert.deepEqual(lock.jestRoblox.packages, {
    Jest: "roblox/jest@=3.20.0",
    JestGlobals: "roblox/jest-globals@=3.20.0",
  });
});
