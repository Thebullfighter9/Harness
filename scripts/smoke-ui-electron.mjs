import { strict as assert } from "node:assert";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { app, BrowserWindow, ipcMain } from "electron";
import { CodexDesktopIpc } from "../src/codex-ipc.js";
import { ControlDesktopIpc } from "../src/control-ipc.js";
import { createWindowOptions } from "../src/window-options.js";
import { requireAbsoluteLocalPath } from "./lib/workspace-paths.mjs";

const APPLICATION_ROOT = fileURLToPath(new URL("..", import.meta.url));
const PRELOAD_SCRIPT = fileURLToPath(new URL("../src/preload.bundle.cjs", import.meta.url));
const RENDERER_PAGE = fileURLToPath(new URL("../apps/desktop/dist/index.html", import.meta.url));
const RENDERER_URL = pathToFileURL(RENDERER_PAGE).href;
const EVIDENCE_ROOT = requireAbsoluteLocalPath(
  process.env.RBX_CONTROL_EVIDENCE_ROOT ?? path.resolve(APPLICATION_ROOT, "..", "Evidence"),
  "RBX_CONTROL_EVIDENCE_ROOT",
);
const EVIDENCE_DIRECTORY = path.join(EVIDENCE_ROOT, "phase10b-ui-final");

const CONTROL_SESSION_TOKEN = "00000000-0000-4000-8000-000000000010";
const PROJECT_TOKEN = "00000000-0000-4000-8000-000000000011";
const WARNING_TOKEN = "00000000-0000-4000-8000-000000000012";
const CONTEXT_DOCUMENT_TOKEN = "00000000-0000-4000-8000-000000000018";
const ACTIVITY_TOKENS = [
  "00000000-0000-4000-8000-000000000013",
  "00000000-0000-4000-8000-000000000014",
  "00000000-0000-4000-8000-000000000015",
  "00000000-0000-4000-8000-000000000016",
];
const ACTIVITY_CURSOR_TOKEN = "00000000-0000-4000-8000-000000000017";

const PAGES = ["overview", "agent", "connections", "context", "activity", "settings"];
const PAGE_LABELS = ["Overview", "Agent", "Connections", "Context", "Activity", "Settings"];
const VIEWPORTS = [
  { width: 690, height: 449 },
  { width: 1024, height: 700 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
];
const CONNECTIONS_EVIDENCE_VIEWPORT = { width: 1440, height: 1200 };

let stage = "waiting-for-ready";

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function bounded(promise, timeoutMs, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out.`)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function waitForRenderer(window, expression, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await window.webContents.executeJavaScript(expression)) return;
    await delay(50);
  }
  throw new Error(`Renderer condition timed out during ${stage}.`);
}

function readySnapshot(revision = 1) {
  return {
    revision,
    status: { state: "ready", projectName: "RBX Control workspace", error: null },
    account: { requiresOpenaiAuth: true, type: "chatgpt", planType: "sanitized" },
    models: [
      {
        token: "00000000-0000-4000-8000-000000000001",
        displayName: "Reviewed model inventory",
        description: "Sanitized synthetic evidence data.",
        isDefault: true,
        defaultEffort: "Medium",
        efforts: [
          {
            token: "00000000-0000-4000-8000-000000000002",
            label: "Medium",
            description: "Sanitized synthetic effort metadata.",
          },
        ],
      },
    ],
    threads: [
      {
        token: "00000000-0000-4000-8000-000000000003",
        status: "idle",
        createdAt: 1_700_000_000,
        updatedAt: 1_700_000_100,
        ephemeral: false,
      },
    ],
    mcpServers: [
      {
        name: "sanitized-inventory-item",
        title: "Observed MCP inventory",
        version: "not-attested",
        authStatus: "unsupported",
        toolCount: 1,
        tools: [{ name: "sanitized-tool", title: "Sanitized tool" }],
        toolsTruncated: false,
      },
    ],
    activeThread: null,
    activeTurn: null,
    timeline: [
      {
        sequence: 1,
        kind: "notice",
        phase: "completed",
        title: "Sanitized snapshot received",
        body: "Inspection data is bounded and conversation changes remain blocked.",
        status: "complete",
        timestamp: 1_700_000_200,
      },
      {
        sequence: 2,
        kind: "approval",
        phase: "completed",
        title: "Approval path remains deny-only",
        body: "No approval action is exposed to this renderer.",
        status: "declined",
        timestamp: 1_700_000_201,
      },
    ],
    streamTruncated: false,
    refreshedAt: 1_700_000_202,
  };
}

function controlStatus({
  availability = "ready",
  evidence = "verified",
  checkedAt = 1_700_000_300_000,
  reasonCategory = availability === "ready" ? null : "synthetic_observation",
  reason = "The reviewed local identity was verified.",
  nextAction = null,
} = {}) {
  return { availability, evidence, checkedAt, reasonCategory, reason, nextAction };
}

function readyControlSnapshot(revision = 1) {
  const activity = [
    {
      eventToken: ACTIVITY_TOKENS[0],
      timestamp: 1_700_000_300_040,
      category: "refresh",
      severity: "info",
      message: "Bounded observation refresh completed",
      details: [{ label: "Result", value: "Synthetic providers returned reviewed public state" }],
    },
    {
      eventToken: ACTIVITY_TOKENS[1],
      timestamp: 1_700_000_300_030,
      category: "studioMcp",
      severity: "info",
      message: "Read-only Studio MCP probe passed",
      details: [{ label: "Scope", value: "Selected isolated smoke place" }],
    },
    {
      eventToken: ACTIVITY_TOKENS[2],
      timestamp: 1_700_000_300_020,
      category: "project",
      severity: "info",
      message: "Registered smoke project fingerprint matched",
      details: [{ label: "Evidence", value: "Exact synthetic fixture identity" }],
    },
  ];
  const toolItems = [
    ["Rokit", "1.2.0"],
    ["Rojo", "7.7.0"],
    ["Wally", "0.3.2"],
    ["Selene", "0.31.0"],
    ["StyLua", "2.5.2"],
    ["Luau", "0.735"],
  ].map(([name, version]) => ({
    ...controlStatus({ reason: `${name} matched the reviewed portable tool lock.` }),
    name,
    expectedVersion: version,
    observedVersion: version,
  }));

  return {
    revision,
    sessionToken: CONTROL_SESSION_TOKEN,
    overall: controlStatus({ reason: "Roblox control service is ready." }),
    host: controlStatus({ reason: "The local control host completed its reviewed handshake." }),
    selectedProject: {
      ...controlStatus({ reason: "The isolated smoke project fingerprint matched." }),
      projectToken: PROJECT_TOKEN,
      displayName: "Roblox Toolchain Smoke",
      projectType: "smoke",
      validation: "valid",
      fingerprintState: "match",
    },
    toolchain: {
      ...controlStatus({ reason: "Every required portable tool matched its reviewed lock." }),
      readyCount: toolItems.length,
      totalCount: toolItems.length,
      items: toolItems,
    },
    studio: {
      ...controlStatus({
        reason: "A synthetic phase-owned Studio observation matched the smoke place.",
      }),
      version: "synthetic fixture",
      processPresent: true,
      ownership: "phaseOwned",
      mode: "edit",
      placeName: "RBX Control Isolated Smoke",
      projectMatch: "match",
      controlEligible: false,
    },
    rojo: {
      ...controlStatus({
        reason: "Pinned Rojo matched the registered project and loopback listener.",
      }),
      expectedVersion: "7.7.0",
      observedVersion: "7.7.0",
      processPresent: true,
      projectMatch: "match",
      listenerState: "listening",
      pluginConnection: "connected",
    },
    studioMcp: {
      ...controlStatus({ reason: "The bounded read-only Studio MCP probe passed." }),
      processPresent: true,
      clientConnected: true,
      selectedStudioMatch: "match",
      toolCount: 8,
      probe: "passed",
    },
    warnings: [],
    activity: {
      items: activity,
      nextCursorToken: ACTIVITY_CURSOR_TOKEN,
      truncated: true,
    },
    refresh: {
      state: "idle",
      refreshToken: null,
      progressPercent: null,
      progressMessage: null,
      startedAt: null,
      deadlineAt: null,
    },
    dataAgeMs: 1_500,
    providerTimedOut: false,
    refreshedAt: 1_700_000_300_050,
  };
}

function readyContextPlan(question) {
  return {
    projectToken: PROJECT_TOKEN,
    question,
    classification: {
      topLevelClass: "packaging",
      questionType: "packaging",
      scope: "harness",
    },
    routes: [
      {
        id: "harness.packaging",
        title: "Desktop packaging",
        required: true,
        reason: "The question targets the bounded Windows desktop package inputs.",
      },
    ],
    entities: [],
    documents: [
      {
        token: CONTEXT_DOCUMENT_TOKEN,
        id: "packaging-context",
        title: "Packaging Context",
        required: true,
        reason: "The reviewed packaging contract is required for this question.",
      },
    ],
    sections: [
      {
        documentToken: CONTEXT_DOCUMENT_TOKEN,
        documentId: "packaging-context",
        sectionId: "windows-desktop",
        heading: "Windows desktop packaging",
        reason: "Only the Windows desktop subsection applies.",
      },
    ],
    codeSearches: [
      {
        query: "electron-builder build.files extraResources",
        reason: "Inspect the current package allowlist before proposing changes.",
      },
    ],
    tests: [
      {
        query: "control-main-integration packaging inputs",
        reason: "Find the current packaging contract tests.",
      },
    ],
    officialSources: [],
    conflicts: [],
    unknowns: [
      {
        code: "PACKAGED_RUNTIME_NOT_ACCEPTED",
        message: "The packaged runtime gate has not been accepted.",
        nextVerificationAction: "Run the packaged-runtime smoke gate before acceptance.",
      },
    ],
    verificationState: "partial",
    estimatedContextBytes: 8_192,
    currentCapabilities: ["Read-only host observation", "Bounded context route previews"],
    currentLimitations: ["Codex prompts remain blocked", "Packaging is not accepted"],
  };
}

function degradedStudioSnapshot(revision = 2) {
  const snapshot = readyControlSnapshot(revision);
  return {
    ...snapshot,
    overall: controlStatus({
      availability: "degraded",
      evidence: "observed",
      reason: "Studio ownership needs verification; other reviewed providers remain ready.",
      nextAction: "Use only a phase-owned isolated Studio session for future control work.",
    }),
    studio: {
      ...snapshot.studio,
      ...controlStatus({
        availability: "degraded",
        evidence: "observed",
        reason: "Studio was detected, but ownership could not be verified.",
        nextAction: "Keep this Studio observation-only and do not control the session.",
      }),
      ownership: "unknown",
      controlEligible: false,
    },
    warnings: [
      {
        warningToken: WARNING_TOKEN,
        severity: "warning",
        message: "Studio ownership remains unverified; control eligibility is disabled.",
        evidence: "observed",
      },
    ],
  };
}

function olderActivityPage(snapshot, revision) {
  return {
    ...snapshot,
    revision,
    activity: {
      items: [
        {
          eventToken: ACTIVITY_TOKENS[3],
          timestamp: 1_700_000_299_000,
          category: "host",
          severity: "warning",
          message: "Older bounded synthetic host event",
          details: [{ label: "Retention", value: "Earlier records remain outside the local view" }],
        },
      ],
      nextCursorToken: null,
      truncated: true,
    },
  };
}

class FixtureController {
  constructor(snapshot) {
    this.snapshot = snapshot;
    this.listener = undefined;
    this.calls = [];
  }

  subscribe(listener) {
    this.listener = listener;
    return () => {
      if (this.listener === listener) this.listener = undefined;
    };
  }

  publish(snapshot) {
    this.snapshot = snapshot;
    this.listener?.(snapshot);
  }

  async getSnapshot() {
    this.calls.push("getSnapshot");
    return this.snapshot;
  }

  async refresh() {
    this.calls.push("refresh");
    return this.snapshot;
  }

  async retryStart() {
    this.calls.push("retryStart");
    return this.snapshot;
  }

  async createThread() {
    this.calls.push("createThread");
    return this.snapshot;
  }

  async openThread() {
    this.calls.push("openThread");
    return this.snapshot;
  }

  async sendMessage() {
    this.calls.push("sendMessage");
    return this.snapshot;
  }

  async cancelActiveTurn() {
    this.calls.push("cancelActiveTurn");
    return this.snapshot;
  }
}

class ControlFixtureController {
  constructor(snapshot) {
    this.snapshot = snapshot;
    this.calls = [];
    this.sessions = new Set();
    this.nextRevision = snapshot.revision;
    this.nextErrorCode = null;
  }

  createRendererSession() {
    let listener;
    let closed = false;
    const record = {
      emit: (snapshot) => listener?.(snapshot),
    };
    const run = async (operation, input) => {
      if (closed) {
        throw Object.assign(new Error("The synthetic renderer session is closed."), {
          code: "RBX_RENDERER_SESSION_STALE",
        });
      }
      this.calls.push({ operation, input });
      if (this.nextErrorCode !== null) {
        const code = this.nextErrorCode;
        this.nextErrorCode = null;
        throw Object.assign(new Error("Synthetic bounded failure."), { code });
      }
      if (operation === "getActivityPage") {
        this.nextRevision += 1;
        return olderActivityPage(this.snapshot, this.nextRevision);
      }
      if (operation === "previewContext") {
        return readyContextPlan(input.question);
      }
      if (operation === "refresh") {
        this.nextRevision += 1;
        this.snapshot = {
          ...this.snapshot,
          revision: this.nextRevision,
          refreshedAt: this.snapshot.refreshedAt + 1,
        };
      }
      return this.snapshot;
    };
    const session = {
      getSnapshot: (input) => run("getSnapshot", input),
      listProjects: (input) => run("listProjects", input),
      selectProject: (input) => run("selectProject", input),
      refresh: (input) => run("refresh", input),
      cancelRefresh: (input) => run("cancelRefresh", input),
      getActivityPage: (input) => run("getActivityPage", input),
      previewContext: (input) => run("previewContext", input),
      subscribe: (nextListener) => {
        listener = nextListener;
        return () => {
          if (listener === nextListener) listener = undefined;
        };
      },
      close: () => {
        closed = true;
        listener = undefined;
        this.sessions.delete(record);
      },
    };
    this.sessions.add(record);
    return session;
  }

  publish(snapshot) {
    this.snapshot = snapshot;
    this.nextRevision = Math.max(this.nextRevision, snapshot.revision);
    for (const session of this.sessions) session.emit(snapshot);
  }

  failNext(errorCode) {
    this.nextErrorCode = errorCode;
  }
}

async function selectPage(window, page) {
  await window.webContents.executeJavaScript(`(() => {
    document.querySelector('[data-page-nav="${page}"]')?.click();
  })()`);
  await waitForRenderer(
    window,
    `(() => document.querySelector('#workspace[data-page="${page}"]') !== null &&
      document.querySelector('[data-page-view="${page}"]') !== null)()`,
  );
  await window.webContents.executeJavaScript(
    `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))`,
  );
  await delay(50);
}

async function assertLayout(window, page, viewport) {
  const result = await window.webContents.executeJavaScript(`(() => {
    const visible = (element) => {
      if (!(element instanceof HTMLElement) || element.hidden) return false;
      const style = getComputedStyle(element);
      const bounds = element.getBoundingClientRect();
      return style.display !== "none" && style.visibility !== "hidden" && bounds.width > 0 && bounds.height > 0;
    };
    const headings = [...document.querySelectorAll('[data-page-view="${page}"] h1')].filter(visible);
    const labels = [...document.querySelectorAll('[data-page-nav]')].map(
      (element) => element.querySelector('span:last-child')?.textContent?.trim() ?? "",
    );
    const visibleControls = [...document.querySelectorAll('[data-page-view="${page}"] button, [data-page-view="${page}"] input, [data-page-view="${page}"] select, [data-page-view="${page}"] textarea')]
      .filter(visible)
      .map((element) => {
        const bounds = element.getBoundingClientRect();
        return { left: bounds.left, right: bounds.right, width: bounds.width };
      });
    return {
      title: document.title,
      projectName: document.querySelector('.project-context strong')?.textContent?.trim() ?? "",
      width: window.innerWidth,
      height: window.innerHeight,
      headings: headings.map((heading) => heading.textContent?.trim() ?? ""),
      labels,
      horizontalOverflow: document.documentElement.scrollWidth - window.innerWidth,
      controlsInsideViewport: visibleControls.every(
        (bounds) => bounds.left >= -1 && bounds.right <= window.innerWidth + 1 && bounds.width > 0,
      ),
    };
  })()`);

  assert.equal(result.title, "RBX Control");
  assert.equal(result.projectName, "Roblox Toolchain Smoke");
  assert.equal(result.width, viewport.width);
  assert.equal(result.height, viewport.height);
  assert.deepEqual(result.labels, PAGE_LABELS);
  assert.deepEqual(result.headings, [PAGE_LABELS[PAGES.indexOf(page)]]);
  assert.ok(
    result.horizontalOverflow <= 0,
    `${page} overflowed at ${viewport.width}x${viewport.height}`,
  );
  assert.equal(
    result.controlsInsideViewport,
    true,
    `${page} clipped an interactive control at ${viewport.width}x${viewport.height}`,
  );
}

async function assertSanitizedRenderer(window) {
  const result = await window.webContents.executeJavaScript(`(() => {
    const text = document.body.innerText;
    const connectionHeadings = [...document.querySelectorAll('[data-page-view="connections"] .connection-card h2')]
      .map((heading) => heading.textContent?.trim() ?? "");
    return {
      text,
      connectionHeadings,
      hasAbsoluteWindowsPath: new RegExp(
        ${JSON.stringify("[A-Za-z]:[\\\\/][^\\n]+")},
        "u",
      ).test(text),
      hasFileUrl: text.toLocaleLowerCase().includes("file://"),
      hasRawPidValue: new RegExp(
        ${JSON.stringify("(?:pid|process id)\\s*[:=#]\\s*\\d+")},
        "iu",
      ).test(text),
      hasRawControlToken: ${JSON.stringify([
        CONTROL_SESSION_TOKEN,
        PROJECT_TOKEN,
        WARNING_TOKEN,
        ACTIVITY_CURSOR_TOKEN,
        CONTEXT_DOCUMENT_TOKEN,
        ...ACTIVITY_TOKENS,
      ])}.some((token) => text.includes(token)),
      hasUnsafeAction: [...document.querySelectorAll('button')].some((button) => {
        const label = (button.textContent?.trim() ?? "").toLocaleLowerCase();
        return ["connect", "disconnect", "install", "restart", "execute", "run command"]
          .some((action) => label === action || label.startsWith(action + " "));
      }),
    };
  })()`);

  assert.equal(result.hasAbsoluteWindowsPath, false, "Renderer exposed an absolute Windows path.");
  assert.equal(result.hasFileUrl, false, "Renderer exposed a local file URL.");
  assert.equal(result.hasRawPidValue, false, "Renderer exposed a raw process identifier.");
  assert.equal(result.hasRawControlToken, false, "Renderer exposed an opaque control token.");
  assert.equal(result.hasUnsafeAction, false, "Renderer exposed a forbidden control action.");
  if (result.connectionHeadings.length > 0) {
    assert.deepEqual(result.connectionHeadings, [
      "Desktop bridge",
      "Roblox control host",
      "Registered project",
      "Portable toolchain",
      "Roblox Studio",
      "Rojo",
      "Studio MCP",
      "Codex App Server",
    ]);
  }
}

async function setViewport(window, viewport) {
  window.setContentSize(viewport.width, viewport.height);
  await waitForRenderer(
    window,
    `window.innerWidth === ${viewport.width} && window.innerHeight === ${viewport.height}`,
  );
  await delay(60);
}

async function capture(window, filename) {
  await assertSanitizedRenderer(window);
  await window.webContents.executeJavaScript(
    `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))`,
  );
  await delay(50);
  const image = await window.webContents.capturePage();
  assert.equal(image.isEmpty(), false);
  await writeFile(new URL(filename, pathToFileURL(`${EVIDENCE_DIRECTORY}/`)), image.toPNG());
}

async function destroyOwnedWindow(window) {
  if (window === undefined || window.isDestroyed()) return;

  const closed = new Promise((resolve) => window.once("closed", resolve));
  window.destroy();
  await bounded(closed, 5_000, "Owned smoke window teardown");
}

async function run() {
  let window;
  let desktopIpc;
  let controlDesktopIpc;
  let smokeError;
  try {
    stage = "creating-sanitized-controller";
    await mkdir(EVIDENCE_DIRECTORY, { recursive: true });
    const controller = new FixtureController(readySnapshot());
    const controlController = new ControlFixtureController(readyControlSnapshot());
    desktopIpc = new CodexDesktopIpc({
      ipcMain,
      controller,
      allowedRendererUrls: [RENDERER_URL],
    });
    desktopIpc.register();
    controlDesktopIpc = new ControlDesktopIpc({
      ipcMain,
      controller: controlController,
      allowedRendererUrls: [RENDERER_URL],
    });
    controlDesktopIpc.register();

    window = new BrowserWindow({
      ...createWindowOptions({
        platform: process.platform,
        useDarkColors: true,
        preload: PRELOAD_SCRIPT,
      }),
      width: 1280,
      height: 800,
      useContentSize: true,
      show: false,
    });
    desktopIpc.authorize(window.webContents);
    controlDesktopIpc.authorize(window.webContents);
    window.webContents.setBackgroundThrottling(false);
    window.webContents.session.setPermissionCheckHandler(() => false);
    window.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) =>
      callback(false),
    );
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

    stage = "loading-local-renderer";
    await bounded(window.loadFile(RENDERER_PAGE), 20_000, "Renderer load");
    await waitForRenderer(
      window,
      `(() => document.querySelector('[data-rbx-control-shell]') !== null &&
        document.querySelector('#workspace[data-page="overview"]') !== null &&
        document.querySelector('.project-context strong')?.textContent?.trim() === "Roblox Toolchain Smoke")()`,
    );

    stage = "verifying-main-process-conversation-gate";
    const gateResults = await window.webContents.executeJavaScript(`Promise.all([
      window.rbxControl.codex.createThread({}),
      window.rbxControl.codex.openThread({ threadToken: "00000000-0000-4000-8000-000000000003" }),
      window.rbxControl.codex.sendMessage({ text: "This synthetic prompt must not reach a controller." }),
    ])`);
    for (const result of gateResults) {
      assert.deepEqual(result, {
        ok: false,
        error: {
          code: "CODEX_RESTRICTED_READ_UNAVAILABLE",
          message:
            "Conversation changes are disabled because this verified Codex protocol cannot restrict readable filesystem roots or isolate inherited tools.",
          retryable: false,
        },
      });
    }
    assert.equal(controller.calls.includes("createThread"), false);
    assert.equal(controller.calls.includes("openThread"), false);
    assert.equal(controller.calls.includes("sendMessage"), false);

    for (const viewport of VIEWPORTS) {
      stage = `validating-${viewport.width}x${viewport.height}`;
      await setViewport(window, viewport);
      for (const page of PAGES) {
        await selectPage(window, page);
        await assertLayout(window, page, viewport);
        await assertSanitizedRenderer(window);
      }
    }

    stage = "verifying-plan-only-context-preview";
    await setViewport(window, VIEWPORTS[2]);
    await selectPage(window, "context");
    const contextQuestion = "How should I package the Windows desktop application?";
    const codexCallsBeforeContext = controller.calls.length;
    await window.webContents.executeJavaScript(`(() => {
      const textarea = document.querySelector('#context-question');
      const valueSetter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        'value',
      )?.set;
      if (!(textarea instanceof HTMLTextAreaElement) || valueSetter === undefined) return false;
      valueSetter.call(textarea, ${JSON.stringify(contextQuestion)});
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await waitForRenderer(
      window,
      `document.querySelector('#context-question')?.value === ${JSON.stringify(contextQuestion)}`,
    );
    await window.webContents.executeJavaScript(`(() => {
      const button = [...document.querySelectorAll('[data-page-view="context"] button')]
        .find((candidate) => candidate.textContent?.trim() === "Preview context plan");
      button?.click();
    })()`);
    await waitForRenderer(
      window,
      `(() => {
        const page = document.querySelector('[data-page-view="context"]');
        return page?.innerText.includes("Context plan") === true &&
          page?.innerText.includes("Desktop packaging") === true &&
          page?.innerText.includes("PACKAGED_RUNTIME_NOT_ACCEPTED") === true;
      })()`,
    );
    const contextState = await window.webContents.executeJavaScript(`(() => {
      const page = document.querySelector('[data-page-view="context"]');
      const text = page?.innerText ?? "";
      return {
        planOnly: text.includes("Plan only"),
        blockedAgent: text.includes("Context planning cannot execute an agent"),
        boundedEstimate: text.includes("8,192 bytes"),
        clearAvailable: [...(page?.querySelectorAll('button') ?? [])]
          .some((button) => button.textContent?.trim() === "Clear local preview" && !button.disabled),
        rawProjectTokenVisible: text.includes(${JSON.stringify(PROJECT_TOKEN)}),
        rawDocumentTokenVisible: text.includes(${JSON.stringify(CONTEXT_DOCUMENT_TOKEN)}),
      };
    })()`);
    assert.deepEqual(contextState, {
      planOnly: true,
      blockedAgent: true,
      boundedEstimate: true,
      clearAvailable: true,
      rawProjectTokenVisible: false,
      rawDocumentTokenVisible: false,
    });
    assert.deepEqual(
      controlController.calls.findLast(({ operation }) => operation === "previewContext"),
      {
        operation: "previewContext",
        input: { projectToken: PROJECT_TOKEN, question: contextQuestion },
      },
    );
    assert.equal(controller.calls.length, codexCallsBeforeContext);
    await assertSanitizedRenderer(window);
    await capture(window, "phase10b-context-plan-1280x800.png");

    stage = "verifying-mobile-drawer-focus";
    await setViewport(window, VIEWPORTS[0]);
    await window.webContents.executeJavaScript(
      `document.querySelector('button[aria-controls="primary-navigation-panel"]')?.click()`,
    );
    await waitForRenderer(
      window,
      `(() => {
        const drawer = document.querySelector('[data-mobile-drawer]');
        return drawer !== null && drawer.hidden === false &&
          getComputedStyle(drawer).display !== "none" &&
          document.activeElement?.hasAttribute('data-page-nav') === true;
      })()`,
    );
    window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
    await waitForRenderer(
      window,
      `(() => {
        const drawer = document.querySelector('[data-mobile-drawer]');
        const trigger = document.querySelector('button[aria-controls="primary-navigation-panel"]');
        return drawer?.hidden === true && getComputedStyle(drawer).display === "none" &&
          document.activeElement === trigger;
      })()`,
    );

    stage = "verifying-mobile-agent-primary-layout";
    await selectPage(window, "agent");
    const mobileAgentDefault = await window.webContents.executeJavaScript(`(() => {
      const visible = (element) => {
        if (!(element instanceof HTMLElement) || element.hidden) return false;
        const style = getComputedStyle(element);
        const bounds = element.getBoundingClientRect();
        return style.display !== "none" && style.visibility !== "hidden" && bounds.width > 0 && bounds.height > 0;
      };
      const threads = document.querySelector('[data-mobile-sheet]');
      return {
        threadsClosed: threads?.hidden === true && getComputedStyle(threads).display === "none",
        contextClosed: document.querySelector('#agent-context') === null,
        conversationVisible: visible(document.querySelector('.agent-conversation')),
        composerVisible: visible(document.querySelector('.composer')),
      };
    })()`);
    assert.deepEqual(mobileAgentDefault, {
      threadsClosed: true,
      contextClosed: true,
      conversationVisible: true,
      composerVisible: true,
    });
    stage = "verifying-mobile-agent-thread-sheet";
    await window.webContents.executeJavaScript(
      `document.querySelector('[data-agent-threads-toggle]')?.click()`,
    );
    await waitForRenderer(
      window,
      `(() => {
        const sheet = document.querySelector('[data-mobile-sheet]');
        const close = sheet?.querySelector('button[aria-label="Close thread list"]');
        return sheet?.hidden === false && sheet?.getAttribute('role') === 'dialog' &&
          getComputedStyle(sheet).display !== "none" && document.activeElement === close;
      })()`,
    );
    window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
    await waitForRenderer(
      window,
      `(() => {
        const sheet = document.querySelector('[data-mobile-sheet]');
        const trigger = document.querySelector('[data-agent-threads-toggle]');
        return sheet?.hidden === true && getComputedStyle(sheet).display === "none" &&
          document.activeElement === trigger;
      })()`,
    );

    stage = "capturing-verified-overview";
    await setViewport(window, VIEWPORTS[2]);
    await selectPage(window, "overview");
    const readyOverview = await window.webContents.executeJavaScript(`(() => {
      const text = document.querySelector('[data-page-view="overview"]')?.innerText ?? "";
      return {
        project: text.includes("Roblox Toolchain Smoke"),
        toolchain: text.includes("6 / 6"),
        host: text.includes("The local control host completed its reviewed handshake."),
        failClosed: text.includes("CODEX_RESTRICTED_READ_UNAVAILABLE"),
        verifiedLabels: document.querySelectorAll('[data-page-view="overview"] [aria-label="Evidence level: Verified"]').length,
      };
    })()`);
    assert.deepEqual(readyOverview, {
      project: true,
      toolchain: true,
      host: true,
      failClosed: true,
      verifiedLabels: 6,
    });
    await capture(window, "phase10b-overview-verified-1280x800.png");

    stage = "capturing-degraded-studio-overview";
    controlController.publish(degradedStudioSnapshot(2));
    await waitForRenderer(
      window,
      `document.body.innerText.includes("Studio was detected, but ownership could not be verified.")`,
    );
    const degradedStudio = await window.webContents.executeJavaScript(`(() => {
      const heading = [...document.querySelectorAll('[data-page-view="overview"] .status-card h3')]
        .find((item) => item.textContent?.trim() === "Roblox Studio");
      const card = heading?.closest('.status-card');
      card?.scrollIntoView({ block: "center" });
      return {
        pending: card?.querySelector('.status-badge--pending') !== null,
        observed: card?.querySelector('[aria-label="Evidence level: Observed"]') !== null,
        unknownOwnership: card?.innerText.includes("Ownership: unknown") === true,
        eligible: card?.innerText.includes("eligible") === true,
      };
    })()`);
    assert.deepEqual(degradedStudio, {
      pending: true,
      observed: true,
      unknownOwnership: true,
      eligible: false,
    });
    await capture(window, "phase10b-overview-degraded-studio-1280x800.png");

    stage = "capturing-required-connections";
    controlController.publish(readyControlSnapshot(3));
    await waitForRenderer(
      window,
      `document.body.innerText.includes("A synthetic phase-owned Studio observation matched the smoke place.")`,
    );
    await setViewport(window, CONNECTIONS_EVIDENCE_VIEWPORT);
    await selectPage(window, "connections");
    await window.webContents.executeJavaScript("window.scrollTo(0, 0)");
    await assertLayout(window, "connections", CONNECTIONS_EVIDENCE_VIEWPORT);
    await capture(window, "phase10b-connections-required-1440x1200.png");

    stage = "capturing-bounded-activity";
    await selectPage(window, "activity");
    await window.webContents.executeJavaScript(`(() => {
      const load = [...document.querySelectorAll('button')]
        .find((button) => button.textContent?.trim() === "Load older activity");
      load?.click();
    })()`);
    await waitForRenderer(
      window,
      `document.body.innerText.includes("Older bounded synthetic host event")`,
    );
    const activityState = await window.webContents.executeJavaScript(`(() => ({
      bounded: document.body.innerText.includes("History bounded"),
      recent: document.body.innerText.includes("Bounded observation refresh completed"),
      older: document.body.innerText.includes("Older bounded synthetic host event"),
      cursorExposed: document.body.innerText.includes(${JSON.stringify(ACTIVITY_CURSOR_TOKEN)}),
    }))()`);
    assert.deepEqual(activityState, {
      bounded: true,
      recent: true,
      older: true,
      cursorExposed: false,
    });
    await capture(window, "phase10b-activity-bounded-1440x900.png");

    stage = "capturing-agent-fail-closed";
    await setViewport(window, VIEWPORTS[2]);
    await selectPage(window, "agent");
    const agentGate = await window.webContents.executeJavaScript(`(() => {
      const page = document.querySelector('[data-page-view="agent"]');
      const composer = page?.querySelector('.composer');
      composer?.scrollIntoView({ block: "center" });
      return {
        textareaDisabled: page?.querySelector('textarea')?.disabled === true,
        sendDisabled: [...(page?.querySelectorAll('button') ?? [])]
          .some((button) => button.textContent?.trim().startsWith("Send") === true && button.disabled),
        codeVisible: page?.innerText.includes("CODEX_RESTRICTED_READ_UNAVAILABLE") === true,
        reasonVisible: page?.innerText.includes(
          "Restricted readable roots and complete inherited-capability isolation are not proven for the verified Codex runtime. Prompt submission stays disabled.",
        ) === true,
      };
    })()`);
    assert.deepEqual(agentGate, {
      textareaDisabled: true,
      sendDisabled: true,
      codeVisible: true,
      reasonVisible: true,
    });
    await capture(window, "phase10b-agent-fail-closed-1280x800.png");

    stage = "capturing-small-connections";
    await setViewport(window, VIEWPORTS[0]);
    await selectPage(window, "connections");
    await window.webContents.executeJavaScript("window.scrollTo(0, 0)");
    await assertLayout(window, "connections", VIEWPORTS[0]);
    await capture(window, "phase10b-connections-small-690x449.png");

    stage = "capturing-normal-layout";
    await setViewport(window, VIEWPORTS[2]);
    await selectPage(window, "connections");
    await window.webContents.executeJavaScript("window.scrollTo(0, 0)");
    await assertLayout(window, "connections", VIEWPORTS[2]);
    await capture(window, "phase10b-normal-layout-1280x800.png");

    stage = "capturing-large-layout";
    await setViewport(window, VIEWPORTS[3]);
    await selectPage(window, "overview");
    await window.webContents.executeJavaScript("window.scrollTo(0, 0)");
    await assertLayout(window, "overview", VIEWPORTS[3]);
    await capture(window, "phase10b-large-layout-1440x900.png");

    stage = "verifying-control-error-announcement";
    await selectPage(window, "connections");
    controlController.failNext("RBX_HOST_TIMEOUT");
    await window.webContents.executeJavaScript(`(() => {
      const refresh = [...document.querySelectorAll('button')]
        .find((button) => button.textContent?.trim() === "Refresh observations");
      refresh?.click();
    })()`);
    await waitForRenderer(
      window,
      `document.querySelector('[data-page-view="connections"] [role="alert"]')?.innerText.includes(
        "The local Roblox control service did not answer before its deadline."
      ) === true`,
    );
    assert.equal(
      controlController.calls.some(({ operation }) => operation === "refresh"),
      true,
    );
    stage = "completed";
  } catch (error) {
    smokeError = error;
  } finally {
    try {
      controlDesktopIpc?.dispose();
    } catch (error) {
      smokeError ??= error;
    }
    try {
      desktopIpc?.dispose();
    } catch (error) {
      smokeError ??= error;
    }
    try {
      await destroyOwnedWindow(window);
    } catch (error) {
      smokeError ??= error;
    }
  }

  if (smokeError !== undefined) throw smokeError;
  console.log(
    `RBX_PHASE10B_UI_VALIDATION_PASSED pages=${PAGES.length} viewports=${VIEWPORTS.length} captures=9 evidence=${EVIDENCE_DIRECTORY}`,
  );
}

app
  .whenReady()
  .then(run)
  .then(() => app.exit(0))
  .catch((error) => {
    console.error(`RBX Phase 10-B UI smoke failed during ${stage}: ${error.message}`);
    app.exit(1);
  });
