import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const isWindows = process.platform === "win32";
const powershell = path.join(
  process.env.SystemRoot ?? "C:\\Windows",
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);
const wrappers = [
  "setup.ps1",
  "dev.ps1",
  "package-win.ps1",
  "doctor.ps1",
  "doctor-roblox-toolchain.ps1",
  "test-all.ps1",
];
const pathHelper = path.resolve("scripts", "lib", "workspace-paths.ps1");
const invalidWindowsLocalPaths = [
  "relative-path",
  "C:drive-relative",
  String.raw`\root-relative`,
  String.raw`\\server\share`,
  String.raw`\\?\C:\device`,
  String.raw`C:\safe:ads`,
  String.raw`C:\safe\..\outside`,
];

test("Windows wrappers derive tools from the workspace and contain no workstation root", async () => {
  for (const name of wrappers) {
    const source = await readFile(path.resolve("scripts", name), "utf8");
    assert.doesNotMatch(source, /C:\\Codex\\Harness/iu, name);
    assert.match(source, /RBX_CONTROL_TOOLS_ROOT/u, name);
    assert.match(source, /RBX_CONTROL_WORKSPACE_ROOT/u, name);
    assert.match(source, /Join-Path \$workspaceRoot 'Tools'/u, name);
    assert.match(source, /lib\\workspace-paths\.ps1/u, name);
  }
});

test(
  "Windows wrappers fail closed on a relative tools-root override",
  { skip: !isWindows },
  () => {
    for (const name of wrappers) {
      const result = spawnSync(
        powershell,
        [
          "-NoLogo",
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          path.resolve("scripts", name),
          "-ToolsRoot",
          "relative-tools",
        ],
        { encoding: "utf8", timeout: 10_000 },
      );
      assert.equal(result.error, undefined, name);
      assert.equal(result.status, 1, name);
      assert.match(result.stderr, /tools-root override must be an absolute local path/i, name);
    }
  },
);

test(
  "shared Windows path contract rejects ambiguous, remote, device, ADS, and traversal forms",
  { skip: !isWindows },
  () => {
    for (const candidate of invalidWindowsLocalPaths) {
      const result = spawnSync(
        powershell,
        [
          "-NoLogo",
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-Command",
          ". $env:RBX_TEST_PATH_HELPER; Resolve-RbxControlAbsoluteLocalPath -Path $env:RBX_TEST_CANDIDATE -DisplayName 'candidate'",
        ],
        {
          encoding: "utf8",
          timeout: 10_000,
          env: {
            ...process.env,
            RBX_TEST_PATH_HELPER: pathHelper,
            RBX_TEST_CANDIDATE: candidate,
          },
        },
      );
      assert.equal(result.error, undefined);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /candidate must be an absolute local path/i);
    }
  },
);

test("Windows workspace override must also be absolute", { skip: !isWindows }, () => {
  const result = spawnSync(
    powershell,
    [
      "-NoLogo",
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      path.resolve("scripts", "setup.ps1"),
    ],
    {
      encoding: "utf8",
      timeout: 10_000,
      env: {
        ...process.env,
        RBX_CONTROL_TOOLS_ROOT: "",
        RBX_CONTROL_WORKSPACE_ROOT: "relative-workspace",
      },
    },
  );
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /RBX_CONTROL_WORKSPACE_ROOT must be an absolute local path/i);
});
