import path from "node:path";
import { fileURLToPath } from "node:url";
import { CodexAppServerSupervisor } from "../src/codex-app-server.js";

const EXPECTED_TOKEN = "RBX_CONTROL_CODEX_APP_SERVER_OK";
const APPLICATION_ROOT = fileURLToPath(new URL("..", import.meta.url));

function parseArguments(argv) {
  const result = { executablePath: process.env.RBX_CONTROL_CODEX_EXECUTABLE || undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument !== "--codex-executable") {
      throw new Error(`Unknown argument: ${argument}`);
    }
    const value = argv[index + 1];
    if (!value || !path.isAbsolute(value)) {
      throw new Error("--codex-executable requires an absolute path");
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
    code: typeof error?.code === "string" ? error.code : "CODEX_APP_SERVER_SMOKE_FAILED",
    ...(typeof error?.method === "string" ? { method: error.method } : {}),
    ...(Number.isSafeInteger(error?.rpcCode) ? { rpcCode: error.rpcCode } : {}),
  };
}

const options = parseArguments(process.argv.slice(2));
const supervisor = new CodexAppServerSupervisor({
  executablePath: options.executablePath,
  allowedWorkingDirectories: [APPLICATION_ROOT],
});
const notificationMethods = new Set();
const serverRequestMethods = new Set();
const completedAgentMessages = new Map();
const itemTypesByTurn = new Map();
const commandStartedTurns = new Set();
const commandStartWaiters = new Map();

function waitForCommandStart(turnId, timeoutMs) {
  if (commandStartedTurns.has(turnId)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      commandStartWaiters.delete(turnId);
      reject(new Error("Interrupt turn did not start its harmless delay command in time"));
    }, timeoutMs);
    commandStartWaiters.set(turnId, () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

supervisor.on("notification", ({ method, params }) => {
  notificationMethods.add(method);
  if (method === "item/started" || method === "item/completed") {
    const turnId = params?.turnId;
    const itemType = params?.item?.type;
    if (typeof turnId === "string" && typeof itemType === "string") {
      const types = itemTypesByTurn.get(turnId) ?? new Set();
      types.add(itemType);
      itemTypesByTurn.set(turnId, types);
      if (method === "item/started" && itemType === "commandExecution") {
        commandStartedTurns.add(turnId);
        const resolveCommandStart = commandStartWaiters.get(turnId);
        commandStartWaiters.delete(turnId);
        resolveCommandStart?.();
      }
      if (method === "item/completed" && itemType === "agentMessage") {
        completedAgentMessages.set(turnId, params.item.text);
      }
    }
  }
});
supervisor.on("serverRequestObserved", ({ method }) => serverRequestMethods.add(method));

let summary;
let smokeError;
try {
  const initialization = await supervisor.start();
  const account = requireObject(await supervisor.readAccount(), "account/read response");
  const models = requireObject(await supervisor.listModels({ limit: 20 }), "model/list response");
  const threads = requireObject(
    await supervisor.listThreads({ cwd: APPLICATION_ROOT, limit: 20 }),
    "thread/list response",
  );
  const mcp = requireObject(
    await supervisor.listMcpServers({ limit: 100 }),
    "mcpServerStatus/list response",
  );

  const startedThread = requireObject(
    await supervisor.startThread({ cwd: APPLICATION_ROOT, ephemeral: false }),
    "thread/start response",
  );
  const threadId = startedThread.thread.id;
  const firstTurn = requireObject(
    await supervisor.startTurn({
      threadId,
      cwd: APPLICATION_ROOT,
      text: `Reply with the exact token ${EXPECTED_TOKEN}. Do not use tools or modify files.`,
    }),
    "first turn/start response",
  );
  const firstTurnId = firstTurn.turn.id;
  const firstCompletion = requireObject(
    await supervisor.waitForTurnCompletion({
      threadId,
      turnId: firstTurnId,
      timeoutMs: 180_000,
    }),
    "first turn completion",
  );
  const firstMessage = completedAgentMessages.get(firstTurnId);
  if (firstCompletion.turn.status !== "completed") {
    throw new Error(`Safe turn ended with ${String(firstCompletion.turn.status)}`);
  }
  if (typeof firstMessage !== "string" || firstMessage.trim() !== EXPECTED_TOKEN) {
    throw new Error("Safe turn did not return the expected exact token");
  }
  const firstTurnItemTypes = [...(itemTypesByTurn.get(firstTurnId) ?? [])];
  const unexpectedFirstTurnItems = firstTurnItemTypes.filter(
    (type) => !new Set(["userMessage", "reasoning", "agentMessage"]).has(type),
  );
  if (unexpectedFirstTurnItems.length > 0) {
    throw new Error("Safe turn emitted an unexpected tool or mutation item");
  }

  const resumedThread = requireObject(
    await supervisor.resumeThread({ threadId, cwd: APPLICATION_ROOT }),
    "thread/resume response",
  );
  if (resumedThread.thread.id !== threadId) throw new Error("Resumed the wrong thread");

  const interruptTurn = requireObject(
    await supervisor.startTurn({
      threadId,
      cwd: APPLICATION_ROOT,
      text: "Run exactly this harmless delay command and do nothing else: powershell -NoLogo -NoProfile -Command Start-Sleep -Seconds 30. Do not modify files.",
    }),
    "interrupt turn/start response",
  );
  const interruptTurnId = interruptTurn.turn.id;
  await waitForCommandStart(interruptTurnId, 60_000);
  await supervisor.interruptTurn({ threadId, turnId: interruptTurnId });
  const interruptCompletion = requireObject(
    await supervisor.waitForTurnCompletion({
      threadId,
      turnId: interruptTurnId,
      timeoutMs: 60_000,
    }),
    "interrupt turn completion",
  );
  if (interruptCompletion.turn.status !== "interrupted") {
    throw new Error(`Interrupt turn ended with ${String(interruptCompletion.turn.status)}`);
  }

  const modelData = requireArray(models.data, "model/list data");
  const threadData = requireArray(threads.data, "thread/list data");
  const mcpData = requireArray(mcp.data, "mcpServerStatus/list data");
  summary = {
    initialized: initialization.userAgent.includes("0.149.0-alpha.4.1"),
    accountType: account.account?.type ?? null,
    requiresOpenaiAuth: account.requiresOpenaiAuth,
    modelCount: modelData.length,
    projectThreadCount: threadData.length,
    mcpServerCount: mcpData.length,
    mcpToolCount: mcpData.reduce(
      (count, server) => count + Object.keys(server.tools ?? {}).length,
      0,
    ),
    threadCreated: true,
    threadResumed: true,
    safeTurnCompleted: true,
    exactTokenMatched: true,
    safeTurnItemTypes: firstTurnItemTypes.sort(),
    turnInterrupted: true,
    notificationMethods: [...notificationMethods].sort(),
    serverRequestMethods: [...serverRequestMethods].sort(),
    stderrBytes: supervisor.diagnostics.stderrBytes,
    stderrDiscardedBytes: supervisor.diagnostics.stderrDiscardedBytes,
  };
} catch (error) {
  smokeError = error;
} finally {
  try {
    await supervisor.stop();
  } catch (error) {
    smokeError ??= error;
  }
}

if (smokeError) {
  console.error(`RBX_PHASE8_SMOKE_FAILED ${JSON.stringify(summarizeError(smokeError))}`);
  process.exitCode = 1;
} else {
  console.log(
    `RBX_PHASE8_SMOKE_PASSED ${JSON.stringify({
      ...summary,
      stoppedCleanly: supervisor.diagnostics.state === "stopped",
    })}`,
  );
}
