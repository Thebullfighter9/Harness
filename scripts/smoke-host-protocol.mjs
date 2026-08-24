import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { ControlHostSupervisor } from "../src/control-host-supervisor.js";
import { ControlUiController } from "../src/control-ui-controller.js";

const APPLICATION_ROOT = fileURLToPath(new URL("..", import.meta.url));
const TERMINAL_OUTCOMES = new Set(["Succeeded", "Failed", "Cancelled", "TimedOut", "Rejected"]);
const execFileAsync = promisify(execFile);

function parseArguments(arguments_) {
  const result = { executablePath: undefined };
  for (let index = 0; index < arguments_.length; index += 1) {
    if (arguments_[index] !== "--host-executable") {
      throw new Error(`Unknown argument: ${arguments_[index]}`);
    }
    const value = arguments_[index + 1];
    if (typeof value !== "string" || !path.isAbsolute(value)) {
      throw new Error("--host-executable requires an absolute path");
    }
    result.executablePath = value;
    index += 1;
  }
  return result;
}

function requireObject(value, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} was not an object`);
  }
  return value;
}

function requireArray(value, label) {
  if (!Array.isArray(value)) throw new Error(`${label} was not an array`);
  return value;
}

function summarizeError(error) {
  return {
    code: typeof error?.code === "string" ? error.code : "RBX_HOST_PROTOCOL_SMOKE_FAILED",
    ...(typeof error?.method === "string" ? { method: error.method } : {}),
    ...(Number.isSafeInteger(error?.rpcCode) ? { rpcCode: error.rpcCode } : {}),
  };
}

function createTerminalWaiter(results, waiters, operationToken, timeoutMs = 20_000) {
  const completed = results.get(operationToken);
  if (completed !== undefined) return Promise.resolve(completed);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waiters.delete(operationToken);
      reject(new Error("Refresh completion notification timed out"));
    }, timeoutMs);
    waiters.set(operationToken, (params) => {
      clearTimeout(timer);
      resolve(params);
    });
  });
}

async function assertOwnedProcessTreeStopped(child, label) {
  if (!Number.isSafeInteger(child?.pid) || child.pid < 1 || child.exitCode === null) {
    throw new Error(`${label} exact owned host process did not exit`);
  }
  if (process.platform !== "win32") return;
  const systemRoot = process.env.SystemRoot;
  if (typeof systemRoot !== "string" || !path.isAbsolute(systemRoot)) {
    throw new Error("SystemRoot is unavailable for descendant cleanup verification");
  }
  const powershell = path.join(
    systemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const script = [
    `$rootPid = [uint32]${child.pid}`,
    "$all = @(Get-CimInstance -ClassName Win32_Process | Select-Object ProcessId, ParentProcessId)",
    "$owned = New-Object 'System.Collections.Generic.HashSet[uint32]'",
    "$frontier = @($rootPid)",
    "do {",
    "  $next = @()",
    "  foreach ($candidate in $all) {",
    "    if (($frontier -contains [uint32]$candidate.ParentProcessId) -and $owned.Add([uint32]$candidate.ProcessId)) {",
    "      $next += [uint32]$candidate.ProcessId",
    "    }",
    "  }",
    "  $frontier = $next",
    "} while ($frontier.Count -gt 0)",
    "[Console]::Out.Write((@($owned) | Sort-Object) -join ',')",
  ].join("; ");
  const { stdout } = await execFileAsync(
    powershell,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
    { windowsHide: true, timeout: 10_000, maxBuffer: 65_536 },
  );
  if (stdout.trim().length > 0) {
    throw new Error(`${label} left an owned descendant process running`);
  }
}

const options = parseArguments(process.argv.slice(2));
const createSupervisor = (testScenario) =>
  new ControlHostSupervisor({
    executablePath: options.executablePath,
    applicationRoot: APPLICATION_ROOT,
    ...(testScenario === undefined ? {} : { testScenario }),
  });
const notificationMethods = new Set();
const completionCounts = new Map();
const terminalResults = new Map();
const terminalWaiters = new Map();
let progressCount = 0;

function observeNotifications(supervisor) {
  supervisor.on("notification", ({ method, params }) => {
    notificationMethods.add(method);
    if (method === "refresh/progress") progressCount += 1;
    if (method !== "refresh/completed") return;
    const operationToken = params?.operationToken;
    if (typeof operationToken !== "string") return;
    completionCounts.set(operationToken, (completionCounts.get(operationToken) ?? 0) + 1);
    terminalResults.set(operationToken, params);
    const resolve = terminalWaiters.get(operationToken);
    terminalWaiters.delete(operationToken);
    resolve?.(params);
  });
}

let summary;
let smokeError;
let rendererRefreshState;
let rendererSnapshotSanitized = false;
const activeSupervisors = new Set();
try {
  const supervisor = createSupervisor();
  observeNotifications(supervisor);
  activeSupervisors.add(supervisor);
  const initialization = requireObject(await supervisor.start(), "initialize response");
  const realChild = supervisor.child;
  const health = requireObject(await supervisor.getHealth(), "health/get response");
  const projectList = requireObject(await supervisor.listProjects(), "projects/list response");
  const projects = requireArray(projectList.projects, "projects/list projects");
  if (projects.length === 0) throw new Error("No reviewed project is registered");
  const project = requireObject(
    await supervisor.getProject(projects[0].token),
    "project/get response",
  );
  const toolchain = requireObject(await supervisor.getToolchain(), "toolchain/get response");
  const studios = requireObject(await supervisor.listStudios(), "studio/list response");
  const rojo = requireObject(await supervisor.getRojo(), "rojo/get response");
  const studioMcp = requireObject(await supervisor.getStudioMcp(), "studioMcp/get response");

  const firstRefresh = requireObject(
    await supervisor.startRefresh(),
    "first refresh/start response",
  );
  const firstCompletion = await createTerminalWaiter(
    terminalResults,
    terminalWaiters,
    firstRefresh.operationToken,
  );
  if (!TERMINAL_OUTCOMES.has(firstCompletion.outcome) || firstCompletion.outcome !== "Succeeded") {
    throw new Error("The first refresh returned an invalid terminal outcome");
  }
  const activity = requireObject(
    await supervisor.listActivity({ offset: 0, limit: 50 }),
    "activity/list response",
  );
  requireArray(activity.events, "activity/list events");

  const controller = new ControlUiController({ supervisor });
  const rendererSession = controller.createRendererSession();
  await controller.start();
  const rendererSnapshot = await rendererSession.getSnapshot();
  rendererRefreshState = rendererSnapshot.refresh.state;
  if (rendererRefreshState !== "succeeded") {
    throw new Error("The desktop controller did not map the real host terminal outcome");
  }
  const rendererJson = JSON.stringify(rendererSnapshot);
  const forbiddenRendererDetails = [
    ...projects.map(({ token }) => token),
    "processId",
    "commandLine",
    "executablePath",
    "rawCommandLine",
  ];
  if (forbiddenRendererDetails.some((value) => rendererJson.includes(value))) {
    throw new Error("The desktop controller exposed a raw host detail to the renderer");
  }
  rendererSnapshotSanitized = true;
  await controller.dispose();
  await supervisor.stop();
  activeSupervisors.delete(supervisor);
  await assertOwnedProcessTreeStopped(realChild, "real-provider smoke");

  const cancellationSupervisor = createSupervisor("delayed-cancellable");
  observeNotifications(cancellationSupervisor);
  activeSupervisors.add(cancellationSupervisor);
  await cancellationSupervisor.start();
  const cancellationChild = cancellationSupervisor.child;
  const cancellationRefresh = requireObject(
    await cancellationSupervisor.startRefresh(),
    "delayed cancellation refresh/start response",
  );
  const cancellationCompletion = createTerminalWaiter(
    terminalResults,
    terminalWaiters,
    cancellationRefresh.operationToken,
  );
  const cancellation = requireObject(
    await cancellationSupervisor.cancelRefresh(cancellationRefresh.operationToken),
    "refresh/cancel response",
  );
  const cancelled = await cancellationCompletion;
  if (cancellation.cancellationRequested !== true || cancelled.outcome !== "Cancelled") {
    throw new Error("The deliberately cancelled refresh did not terminate as Cancelled");
  }
  const cancellationSnapshot = requireObject(
    await cancellationSupervisor.getSnapshot(),
    "cancelled snapshot/get response",
  );
  if (
    cancellationSnapshot.activeRefresh !== null ||
    cancellationSnapshot.lastRefresh?.outcome !== "Cancelled"
  ) {
    throw new Error("The cancelled refresh was not durable and terminal in the next snapshot");
  }
  const cancellationActivity = requireObject(
    await cancellationSupervisor.listActivity({ offset: 0, limit: 50 }),
    "cancelled activity/list response",
  );
  requireArray(cancellationActivity.events, "cancelled activity/list events");
  await cancellationSupervisor.stop();
  activeSupervisors.delete(cancellationSupervisor);
  await assertOwnedProcessTreeStopped(cancellationChild, "delayed-cancellation smoke");

  for (const [operationToken, count] of completionCounts) {
    if (count !== 1)
      throw new Error(`Refresh ${operationToken.slice(0, 8)} completed more than once`);
  }
  summary = {
    protocolVersion: initialization.protocolVersion,
    protocolFingerprint: initialization.protocolFingerprint,
    hostStatus: health.status,
    projectCount: projects.length,
    selectedProjectObserved: typeof project.displayName === "string",
    toolCount: requireArray(toolchain.items, "toolchain/get items").length,
    studioCount: requireArray(studios.sessions, "studio/list sessions").length,
    rojoAvailability: rojo.availability,
    studioMcpAvailability: studioMcp.availability,
    firstRefreshOutcome: firstCompletion.outcome,
    cancelledRefreshOutcome: cancelled.outcome,
    rendererRefreshState,
    rendererSnapshotSanitized,
    progressCount,
    activityCount: activity.events.length + cancellationActivity.events.length,
    notificationMethods: [...notificationMethods].sort(),
    exactOwnedChildrenExited: true,
    ownedDescendantsRemaining: 0,
  };
} catch (error) {
  smokeError = error;
} finally {
  for (const resolve of terminalWaiters.values()) resolve({ outcome: "Rejected" });
  terminalWaiters.clear();
  for (const supervisor of activeSupervisors) {
    const child = supervisor.child;
    try {
      await supervisor.stop();
      await assertOwnedProcessTreeStopped(child, "failure cleanup");
    } catch (error) {
      smokeError ??= error;
    }
  }
  activeSupervisors.clear();
}

if (smokeError !== undefined) {
  console.error(
    `RBX_PHASE10A_HOST_PROTOCOL_GATE_FAILED ${JSON.stringify(summarizeError(smokeError))}`,
  );
  process.exitCode = 1;
} else {
  console.log(
    `RBX_PHASE10A_HOST_PROTOCOL_GATE_PASSED ${JSON.stringify({
      ...summary,
      stoppedCleanly: true,
    })}`,
  );
}
