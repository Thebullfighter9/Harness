import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, link, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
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
const doctorPath = path.resolve("scripts", "doctor-roblox-toolchain.ps1");
const canonicalLockPath = path.resolve("config", "roblox-toolchain.lock.json");
const canonicalLock = JSON.parse(await readFile(canonicalLockPath, "utf8"));
const harnessTempRoot = path.join(tmpdir(), "rbx-control-tests");
const repositoryRoot = path.resolve();
const configuredWorkspaceRoot = process.env.RBX_CONTROL_WORKSPACE_ROOT;
const workspaceRoot =
  typeof configuredWorkspaceRoot === "string" && path.isAbsolute(configuredWorkspaceRoot)
    ? path.resolve(configuredWorkspaceRoot)
    : path.dirname(repositoryRoot);
const configuredToolsRoot = process.env.RBX_CONTROL_TOOLS_ROOT;
const resolvedToolsRoot =
  typeof configuredToolsRoot === "string" && path.isAbsolute(configuredToolsRoot)
    ? path.resolve(configuredToolsRoot)
    : path.resolve(workspaceRoot, canonicalLock.toolsRoot);
const csharpCompiler = path.join(
  process.env.SystemRoot ?? "C:\\Windows",
  "Microsoft.NET",
  "Framework64",
  "v4.0.30319",
  "csc.exe",
);

function runDoctor(lockPath, extraArguments = [], environment = process.env) {
  return spawnSync(
    powershell,
    [
      "-NoLogo",
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      doctorPath,
      "-LockPath",
      lockPath,
      "-Json",
      ...extraArguments,
    ],
    { encoding: "utf8", timeout: 30_000, env: environment },
  );
}

async function withFixtureLock(update, action) {
  await mkdir(harnessTempRoot, { recursive: true });
  const fixtureDirectory = await mkdtemp(path.join(harnessTempRoot, "rbx-toolchain-doctor-"));
  const containmentPrefix = `${path.resolve(harnessTempRoot).toLowerCase()}${path.sep}`;
  const resolvedFixtureDirectory = path.resolve(fixtureDirectory).toLowerCase();
  assert.equal(resolvedFixtureDirectory.startsWith(containmentPrefix), true);
  try {
    const fixturePath = path.join(fixtureDirectory, "roblox-toolchain.lock.json");
    const fixture = structuredClone(canonicalLock);
    update(fixture);
    await writeFile(fixturePath, `${JSON.stringify(fixture, null, 2)}\n`, "utf8");
    await action(fixturePath, fixtureDirectory);
  } finally {
    assert.equal(path.resolve(fixtureDirectory).toLowerCase().startsWith(containmentPrefix), true);
    await rm(fixtureDirectory, { recursive: true, force: true });
  }
}

const localInstallReady =
  isWindows &&
  canonicalLock.portableTools.every((tool) =>
    existsSync(path.join(resolvedToolsRoot, tool.installDirectory, tool.executable)),
  ) &&
  existsSync(
    path.join(process.env.LOCALAPPDATA ?? "", canonicalLock.rojoPlugin.relativeToLocalAppData),
  );

async function linkOrCopyFile(source, destination) {
  try {
    await link(source, destination);
  } catch (error) {
    if (!new Set(["EACCES", "EPERM", "EXDEV", "ENOSYS"]).has(error.code)) throw error;
    await copyFile(source, destination);
  }
}

test("doctor rejects a partial required-tool contract before executing tools", {
  skip: !isWindows,
}, async () => {
  await withFixtureLock(
    (fixture) => {
      fixture.portableTools = [];
    },
    async (fixturePath) => {
      const result = runDoctor(fixturePath);
      assert.equal(result.error, undefined);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /must contain exactly 9 portable tool records/);
    },
  );
});

test("doctor rejects an unsupported relative-path base", { skip: !isWindows }, async () => {
  await withFixtureLock(
    (fixture) => {
      fixture.pathBase = "currentDirectory";
    },
    async (fixturePath) => {
      const result = runDoctor(fixturePath);
      assert.equal(result.error, undefined);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /unexpected toolchain path base/i);
    },
  );
});

test("doctor fails closed on a relative tools-root override", { skip: !isWindows }, async () => {
  await withFixtureLock(
    () => {},
    async (fixturePath) => {
      const result = runDoctor(fixturePath, [], {
        ...process.env,
        RBX_CONTROL_TOOLS_ROOT: "relative-tools",
      });
      assert.equal(result.error, undefined);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /tools-root override must be an absolute local path/i);
    },
  );
});

test("doctor exposes the resolved workspace Rokit root to child probes", {
  skip: !localInstallReady || !existsSync(csharpCompiler),
}, async () => {
  await withFixtureLock(
    () => {},
    async (fixturePath, fixtureDirectory) => {
      const fixtureToolsRoot = path.join(fixtureDirectory, "Tools");
      const expectedRokitRoot = path.join(fixtureToolsRoot, "rokit-home");
      const observationPath = path.join(fixtureDirectory, "child-rokit-root.txt");
      await mkdir(expectedRokitRoot, { recursive: true });

      for (const tool of canonicalLock.portableTools) {
        const targetDirectory = path.join(fixtureToolsRoot, tool.installDirectory);
        await mkdir(targetDirectory, { recursive: true });
        if (tool.id === "rokit") continue;
        await linkOrCopyFile(
          path.join(resolvedToolsRoot, tool.installDirectory, tool.executable),
          path.join(targetDirectory, tool.executable),
        );
      }

      const fakeRokitDirectory = path.join(
        fixtureToolsRoot,
        canonicalLock.portableTools.find((tool) => tool.id === "rokit").installDirectory,
      );
      const fakeRokitPath = path.join(fakeRokitDirectory, "rokit.exe");
      const fakeRokitSourcePath = path.join(fixtureDirectory, "ObserveRokitRoot.cs");
      const escapedObservationPath = observationPath.replaceAll('"', '""');
      await writeFile(
        fakeRokitSourcePath,
        [
          "using System;",
          "using System.IO;",
          "using System.Text;",
          "internal static class Program",
          "{",
          "    private static int Main()",
          "    {",
          `        File.WriteAllText(@"${escapedObservationPath}", Environment.GetEnvironmentVariable("ROKIT_ROOT") ?? "", new UTF8Encoding(false));`,
          '        Console.WriteLine("rokit 1.2.0");',
          "        return 0;",
          "    }",
          "}",
        ].join("\r\n"),
        "utf8",
      );
      const compileResult = spawnSync(
        csharpCompiler,
        ["/nologo", "/target:exe", `/out:${fakeRokitPath}`, fakeRokitSourcePath],
        { encoding: "utf8", timeout: 30_000 },
      );
      assert.equal(compileResult.error, undefined);
      assert.equal(compileResult.status, 0, compileResult.stderr || compileResult.stdout);

      const fixture = JSON.parse(await readFile(fixturePath, "utf8"));
      const rokit = fixture.portableTools.find((tool) => tool.id === "rokit");
      rokit.executableSha256 = createHash("sha256")
        .update(await readFile(fakeRokitPath))
        .digest("hex");
      await writeFile(fixturePath, `${JSON.stringify(fixture, null, 2)}\n`, "utf8");

      const result = runDoctor(fixturePath, [], {
        ...process.env,
        RBX_CONTROL_TOOLS_ROOT: fixtureToolsRoot,
        ROKIT_ROOT: "C:\\untrusted-rokit-root",
      });
      assert.equal(result.error, undefined);
      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.equal(await readFile(observationPath, "utf8"), expectedRokitRoot);
    },
  );
});

test("doctor rejects unsafe lock paths", { skip: !isWindows }, async () => {
  await withFixtureLock(
    (fixture) => {
      fixture.portableTools[0].installDirectory = "..";
    },
    async (fixturePath) => {
      const result = runDoctor(fixturePath);
      assert.equal(result.error, undefined);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /contains an unsafe path component/);
    },
  );
});

test("doctor rejects incorrect version metadata", { skip: !isWindows }, async () => {
  await withFixtureLock(
    (fixture) => {
      fixture.portableTools[0].version = "99.999";
    },
    async (fixturePath) => {
      const result = runDoctor(fixturePath);
      assert.equal(result.error, undefined);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /has an unexpected version/);
    },
  );
});

test("doctor clean JSON scope is explicit and environment restoration is exact", {
  skip: !localInstallReady,
}, async () => {
  const cleanResult = runDoctor(canonicalLockPath);
  assert.equal(cleanResult.error, undefined);
  assert.equal(cleanResult.status, 0);
  const report = JSON.parse(cleanResult.stdout);
  assert.equal(report.scope, "portable_roblox_toolchain");
  assert.equal(report.ready, true);
  assert.equal(report.phase4Complete, false);
  assert.equal(report.checks.length, 10);

  await withFixtureLock(
    () => {},
    async (fixturePath, fixtureDirectory) => {
      const wrapperPath = path.join(fixtureDirectory, "environment-restoration.ps1");
      const doctorLiteral = doctorPath.replaceAll("'", "''");
      const lockLiteral = fixturePath.replaceAll("'", "''");
      const wrapper = [
        "$ErrorActionPreference = 'Stop'",
        "$env:PATH = 'RBX_CONTROL_PATH_SENTINEL'",
        "Remove-Item Env:ROKIT_ROOT -ErrorAction SilentlyContinue",
        `& '${doctorLiteral}' -LockPath '${lockLiteral}' -Json *> $null`,
        "if ($LASTEXITCODE -ne 0) { exit 11 }",
        "if ($env:PATH -ne 'RBX_CONTROL_PATH_SENTINEL') { exit 12 }",
        "if (Test-Path Env:ROKIT_ROOT) { exit 13 }",
        "$env:ROKIT_ROOT = 'RBX_CONTROL_ROKIT_SENTINEL'",
        `& '${doctorLiteral}' -LockPath '${lockLiteral}' -Json *> $null`,
        "if ($LASTEXITCODE -ne 0) { exit 14 }",
        "if ($env:PATH -ne 'RBX_CONTROL_PATH_SENTINEL') { exit 15 }",
        "if ($env:ROKIT_ROOT -ne 'RBX_CONTROL_ROKIT_SENTINEL') { exit 16 }",
        "Write-Output 'RBX_CONTROL_ENV_RESTORED'",
      ].join("\r\n");
      await writeFile(wrapperPath, `${wrapper}\r\n`, "utf8");
      const wrapperResult = spawnSync(
        powershell,
        ["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", wrapperPath],
        { encoding: "utf8", timeout: 30_000 },
      );
      assert.equal(wrapperResult.error, undefined);
      assert.equal(wrapperResult.status, 0, wrapperResult.stderr);
      assert.match(wrapperResult.stdout, /RBX_CONTROL_ENV_RESTORED/);
    },
  );
});

test("doctor reports a hash mismatch as non-ready JSON", { skip: !localInstallReady }, async () => {
  await withFixtureLock(
    (fixture) => {
      fixture.portableTools[0].executableSha256 = "0".repeat(64);
    },
    async (fixturePath) => {
      const result = runDoctor(fixturePath);
      assert.equal(result.error, undefined);
      assert.equal(result.status, 1);
      const report = JSON.parse(result.stdout);
      assert.equal(report.ready, false);
      assert.equal(
        report.checks.some(({ id, status }) => id === "rokit" && status === "hash_mismatch"),
        true,
      );
    },
  );
});

test("doctor reports a missing pinned executable as non-ready JSON", {
  skip: !localInstallReady,
}, async () => {
  await withFixtureLock(
    (fixture) => {
      fixture.portableTools[0].installDirectory = "rbx-control-doctor-missing-fixture";
    },
    async (fixturePath) => {
      const result = runDoctor(fixturePath);
      assert.equal(result.error, undefined);
      assert.equal(result.status, 1);
      const report = JSON.parse(result.stdout);
      assert.equal(report.ready, false);
      assert.equal(
        report.checks.some(({ id, status }) => id === "rokit" && status === "missing"),
        true,
      );
    },
  );
});

test("doctor forced timeout path returns promptly with no success claim", {
  skip: !localInstallReady,
}, () => {
  const startedAt = Date.now();
  const result = runDoctor(canonicalLockPath, ["-TestOnlyForceRokitTimeout"]);
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.equal(Date.now() - startedAt < 30_000, true);
  const report = JSON.parse(result.stdout);
  assert.equal(report.ready, false);
  assert.equal(
    report.checks.some(
      ({ id, status, detail }) =>
        id === "rokit" &&
        status === "execution_failed" &&
        /timed out|descendant cleanup/i.test(detail),
    ),
    true,
  );
});
