import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { ControlUiController, sanitizeControlText } from "../src/control-ui-controller.js";

const FINGERPRINT = "fnv1a64:0123456789abcdef";
const RAW = Object.freeze({
  session: "session_0123456789abcdef",
  snapshot: "snapshot_0123456789abcdef",
  project: "project_0123456789abcdef",
  studio: "studio_0123456789abcdef",
  refresh: "refresh_0123456789abcdef",
  document: "document_0123456789abcdef",
  entity: "entity_0123456789abcdef",
});

function observation(overrides = {}) {
  const availability = overrides.availability ?? "ready";
  return {
    availability,
    evidence: "verified",
    checkedAtMs: 1_800_000_000_000,
    reasonCategory: availability === "ready" ? null : "synthetic_observation",
    reason: "Verified through the bounded local provider.",
    ...overrides,
  };
}

function project(overrides = {}) {
  return {
    ...observation(),
    token: RAW.project,
    displayName: "Roblox Toolchain Smoke",
    projectType: "rojo",
    configurationPresent: true,
    sourceTreeAvailable: true,
    fingerprintState: "match",
    buildArtifactAvailable: true,
    validationState: "validated",
    developmentOnly: true,
    ...overrides,
  };
}

function hostSnapshot(overrides = {}) {
  const selectedProject = project();
  return {
    snapshotToken: RAW.snapshot,
    overall: "ready",
    host: {
      ...observation({ reason: "Host checked C:\\private\\host.json with PID 4242." }),
      status: "ready",
      protocolVersion: "1.1",
      protocolFingerprint: FINGERPRINT,
      buildVersion: "0.1.0",
      uptimeMs: 100,
      lastSuccessfulRefreshAtMs: 1_800_000_000_000,
      lastFailureCategory: null,
      refreshActive: false,
      shutdownPending: false,
      processId: 4242,
      executablePath: "C:\\private\\roblox-control.exe",
    },
    projects: [selectedProject],
    selectedProject,
    toolchain: {
      ...observation(),
      items: [
        {
          ...observation(),
          id: "rojo",
          displayName: "Rojo",
          expectedVersion: "7.7.0",
          observedVersion: "7.7.0",
          hashState: "match",
          signatureState: "not_applicable",
          executablePath: "C:\\private\\rojo.exe",
        },
      ],
    },
    studio: {
      ...observation(),
      sessions: [
        {
          ...observation(),
          token: RAW.studio,
          version: "0.690.0",
          signatureState: "valid",
          ownership: "phaseOwned",
          mode: "edit",
          placeDisplayName: "Roblox Toolchain Smoke",
          projectMatch: "match",
          controlEligible: false,
          pid: 4242,
          commandLine: "RobloxStudioBeta.exe C:\\private\\place.rbxlx",
        },
      ],
      selected: {
        ...observation(),
        token: RAW.studio,
        version: "0.690.0",
        signatureState: "valid",
        ownership: "phaseOwned",
        mode: "edit",
        placeDisplayName: "Roblox Toolchain Smoke",
        projectMatch: "match",
        controlEligible: false,
      },
    },
    rojo: {
      ...observation(),
      expectedVersion: "7.7.0",
      observedVersion: "7.7.0",
      processPresent: true,
      projectMatch: "match",
      listenerState: "loopback",
      pluginConnection: "connected",
      endpointClass: "expected_loopback",
    },
    studioMcp: {
      ...observation(),
      executableVerification: "verified",
      processPresent: true,
      clientConnected: "yes",
      selectedStudioMatch: "match",
      toolInventoryCount: 24,
      readOnlyProbeAvailability: "available",
      lastProbe: "succeeded",
      tools: ["raw_tool_must_not_escape"],
    },
    warnings: [
      {
        code: "RBX_TEST_WARNING",
        message: "Provider at C:\\private\\provider.exe reported PID 4242.",
        evidence: "observed",
      },
    ],
    activity: { retainedCount: 2, capacity: 200, lastEventAtMs: 1_800_000_000_010 },
    activeRefresh: null,
    lastRefresh: null,
    timestamps: { capturedAtMs: 1_800_000_000_020, dataAgeMs: 20 },
    providerTimedOut: false,
    rawCommandLine: "must not escape",
    ...overrides,
  };
}

function activityEvent(index) {
  return {
    token: `event_${index.toString(16).padStart(16, "0")}`,
    timestampMs: 1_800_000_000_000 + index,
    category: index % 2 === 0 ? "studio_mcp" : "host",
    severity: "info",
    message:
      index === 0
        ? "Observed C:\\private\\place.rbxlx from process ID 4242."
        : `Bounded activity ${index}.`,
    projectToken: index === 0 ? RAW.project : null,
    studioToken: index === 0 ? RAW.studio : null,
  };
}

function contextPlan(
  question = "How should I package the Windows desktop application?",
  overrides = {},
) {
  return {
    projectToken: RAW.project,
    question,
    classification: { topLevelClass: "packaging", questionType: "packaging", scope: "harness" },
    routes: [
      {
        id: "harness.packaging",
        title: "Desktop packaging",
        required: true,
        reason: "The question targets the desktop package.",
      },
    ],
    entities: [
      {
        token: RAW.entity,
        id: "smoke-vehicle",
        entityType: "vehicle",
        displayName: "Smoke Vehicle",
        status: "confirmed",
        reason: "Confirmed project evidence matched this entity.",
      },
    ],
    documents: [
      {
        token: RAW.document,
        id: "packaging-context",
        title: "Packaging Context",
        required: true,
        reason: "The current packaging policy applies.",
      },
    ],
    sections: [
      {
        documentToken: RAW.document,
        documentId: "packaging-context",
        sectionId: "windows",
        heading: "Windows packaging",
        reason: "Only the Windows section applies.",
      },
    ],
    codeSearches: [
      {
        query: "electron-builder C:\\private\\package.json",
        reason: "Inspect process ID 4242 before packaging.",
      },
    ],
    tests: [],
    officialSources: [
      {
        id: "roblox-creator-docs-agent-index",
        title: "Roblox Creator documentation agent index",
        verificationState: "partial",
        reason: "Review the exact official source area.",
      },
    ],
    conflicts: [],
    unknowns: [
      {
        code: "PACKAGED_RUNTIME_NOT_ACCEPTED",
        message: "The packaged runtime gate is unknown.",
        nextVerificationAction: "Run the packaged-runtime smoke gate.",
      },
    ],
    verificationState: "partial",
    estimatedContextBytes: 4_096,
    currentCapabilities: ["Bounded read-only context planning"],
    currentLimitations: ["Codex prompts remain blocked"],
    ...overrides,
  };
}

function nearBridgeLimitContextPlan(question, projectToken) {
  const adjustable = [];
  const fill = (object, key, length, character) => {
    object[key] = character.repeat(length);
    adjustable.push({ object, key });
    return object;
  };
  const token = (prefix, index) => `${prefix}_${index.toString(16).padStart(16, "0")}`;
  const plan = contextPlan(question, { projectToken });

  plan.routes = Array.from({ length: 8 }, (_, index) =>
    fill(
      fill(
        { id: `route-${index}`, title: "", required: index === 0, reason: "" },
        "title",
        256,
        "t",
      ),
      "reason",
      512,
      "r",
    ),
  );
  plan.entities = Array.from({ length: 4 }, (_, index) =>
    fill(
      fill(
        {
          token: token("entity", index),
          id: `entity-${index}`,
          entityType: "vehicle",
          displayName: "",
          status: "confirmed",
          reason: "",
        },
        "displayName",
        256,
        "e",
      ),
      "reason",
      512,
      "r",
    ),
  );
  plan.documents = Array.from({ length: 8 }, (_, index) =>
    fill(
      fill(
        {
          token: token("document", index),
          id: `document-${index}`,
          title: "",
          required: index === 0,
          reason: "",
        },
        "title",
        256,
        "d",
      ),
      "reason",
      512,
      "r",
    ),
  );
  plan.sections = Array.from({ length: 12 }, (_, index) => {
    const document = plan.documents[index % plan.documents.length];
    return fill(
      fill(
        {
          documentToken: document.token,
          documentId: document.id,
          sectionId: `section-${index}`,
          heading: "",
          reason: "",
        },
        "heading",
        256,
        "h",
      ),
      "reason",
      512,
      "r",
    );
  });
  const searches = (prefix) =>
    Array.from({ length: 12 }, () =>
      fill(fill({ query: "", reason: "" }, "query", 512, prefix), "reason", 512, "r"),
    );
  plan.codeSearches = searches("c");
  plan.tests = searches("s");
  plan.officialSources = Array.from({ length: 5 }, (_, index) =>
    fill(
      fill(
        {
          id: `source-${index}`,
          title: "",
          verificationState: "partial",
          reason: "",
        },
        "title",
        256,
        "o",
      ),
      "reason",
      512,
      "r",
    ),
  );
  plan.conflicts = Array.from({ length: 8 }, (_, index) =>
    fill(
      fill(
        {
          id: `conflict-${index}`,
          claim: "",
          confidence: "medium",
          blockingImpact: "non_blocking",
          nextVerificationAction: "",
        },
        "claim",
        512,
        "f",
      ),
      "nextVerificationAction",
      512,
      "v",
    ),
  );
  plan.unknowns = Array.from({ length: 8 }, (_, index) =>
    fill(
      fill(
        { code: `UNKNOWN_${index}`, message: "", nextVerificationAction: "" },
        "message",
        512,
        "u",
      ),
      "nextVerificationAction",
      512,
      "v",
    ),
  );
  plan.currentCapabilities = Array.from({ length: 16 }, () => "a".repeat(256));
  plan.currentLimitations = Array.from({ length: 16 }, () => "l".repeat(256));
  for (const values of [plan.currentCapabilities, plan.currentLimitations]) {
    for (let index = 0; index < values.length; index += 1) {
      adjustable.push({ object: values, key: index });
    }
  }

  const targetBytes = 65_500;
  let excess = Buffer.byteLength(JSON.stringify(plan), "utf8") - targetBytes;
  assert.ok(excess > 0, "near-limit fixture must begin above its target");
  for (const { object, key } of adjustable) {
    if (excess === 0) break;
    const reduction = Math.min(excess, object[key].length - 1);
    object[key] = object[key].slice(0, object[key].length - reduction);
    excess -= reduction;
  }
  assert.equal(excess, 0, "near-limit fixture must retain valid non-empty bounded fields");
  assert.equal(Buffer.byteLength(JSON.stringify(plan), "utf8"), targetBytes);
  return plan;
}

class FakeSupervisor extends EventEmitter {
  constructor({
    snapshot = hostSnapshot(),
    activities = [activityEvent(0), activityEvent(1)],
  } = {}) {
    super();
    this.snapshot = snapshot;
    this.activities = activities;
    this.state = "idle";
    this.calls = [];
    this.stopCount = 0;
    this.startRefreshImplementation = null;
  }

  get diagnostics() {
    return { state: this.state };
  }

  async start() {
    this.calls.push(["start"]);
    this.state = "ready";
    return {
      protocolVersion: "1.1",
      protocolFingerprint: FINGERPRINT,
      implementedCapabilities: [
        "notifications",
        "cancellation",
        "read_only_observation",
        "context_read_only",
      ],
      sessionNonce: RAW.session,
    };
  }

  async stop() {
    this.calls.push(["stop"]);
    this.stopCount += 1;
    this.state = "stopped";
  }

  async getSnapshot() {
    this.calls.push(["getSnapshot"]);
    return structuredClone(this.snapshot);
  }

  async listProjects() {
    this.calls.push(["listProjects"]);
    return { projects: structuredClone(this.snapshot.projects), selectedProjectToken: RAW.project };
  }

  async getProject(token) {
    this.calls.push(["getProject", token]);
    return structuredClone(this.snapshot.projects.find((item) => item.token === token));
  }

  async listActivity({ offset, limit }) {
    this.calls.push(["listActivity", offset, limit]);
    const events = this.activities.slice(offset, offset + limit);
    const nextOffset =
      offset + events.length < this.activities.length ? offset + events.length : null;
    return {
      events: structuredClone(events),
      offset,
      limit,
      total: this.activities.length,
      nextOffset,
    };
  }

  async startRefresh() {
    this.calls.push(["startRefresh"]);
    if (this.startRefreshImplementation !== null) return this.startRefreshImplementation();
    return {
      operationToken: RAW.refresh,
      state: "Queued",
      startedAtMs: 1_800_000_000_100,
      deadlineAtMs: 1_800_000_015_100,
    };
  }

  async cancelRefresh(operationToken) {
    this.calls.push(["cancelRefresh", operationToken]);
    return { operationToken, state: "Cancelling", cancellationRequested: true };
  }

  async resolveContext(projectToken, question) {
    this.calls.push(["resolveContext", projectToken, question]);
    return structuredClone(contextPlan(question, { projectToken }));
  }
}

function uuidFactory() {
  let next = 1;
  return () => `00000000-0000-4000-8000-${String(next++).padStart(12, "0")}`;
}

function createController(supervisor = new FakeSupervisor(), options = {}) {
  return {
    supervisor,
    controller: new ControlUiController({
      supervisor,
      randomUuid: uuidFactory(),
      notificationCoalesceMs: 5,
      ...options,
    }),
  };
}

test("returns a valid unavailable model before the host is ready", async () => {
  const { controller } = createController();
  const session = controller.createRendererSession();
  const snapshot = await session.getSnapshot();
  assert.equal(snapshot.overall.availability, "unavailable");
  assert.equal(snapshot.selectedProject, null);
  assert.equal(snapshot.studio.processPresent, false);
  assert.equal(snapshot.rojo.processPresent, false);
  assert.equal(snapshot.studioMcp.processPresent, false);
  assert.equal(snapshot.sessionToken, "00000000-0000-4000-8000-000000000001");
  await controller.dispose();
});

test("redacts complete local paths and fails closed on ambiguous unquoted suffixes", () => {
  const cases = [
    "Opened C:\\Users\\operator\\My Project\\secret.lua before refresh.",
    "Opened \\\\server\\share\\My Project\\secret.lua before refresh.",
    "Opened file:///C:/Users/operator/My Project/secret.lua before refresh.",
    "Opened /Users/operator/My Project/secret.lua before refresh.",
    "Opened C:\\Users\\operator\\My Project\\secret file.lua before refresh.",
    "Opened \\\\server\\share\\My Project\\secret file.lua before refresh.",
    "Opened file:///C:/Users/operator/My Project/secret file.lua before refresh.",
    "Opened /Users/operator/My Project/secret file.lua before refresh.",
  ];
  for (const value of cases) {
    assert.equal(sanitizeControlText(value, "fallback", 256), "Opened [local path]");
  }

  const ambiguousSuffixCases = [
    "Located C:\\Users\\operator\\My Project\\Build Output; retry.",
    "Located \\\\server\\share\\My Project\\Build Output; retry.",
    "Located file:///C:/Users/operator/My Project/Build Output; retry.",
    "Located /Users/operator/My Project/Build Output; retry.",
    "Located C:\\Users\\operator\\My Project\\secret.lua backup before refresh.",
    "Located C:\\Users\\operator\\My Project\\secret.lua (backup) before refresh.",
    "Located C:\\Users\\operator\\My Project\\secret, file.lua before refresh.",
    "Located C:\\Users\\operator\\My Project\\secret; file.lua before refresh.",
  ];
  for (const value of ambiguousSuffixCases) {
    assert.equal(sanitizeControlText(value, "fallback", 256), "Located [local path]");
  }

  assert.equal(
    sanitizeControlText(
      'Opened "C:\\Users\\operator\\My Project\\secret file.lua" before refresh.',
      "fallback",
      256,
    ),
    'Opened "[local path]" before refresh.',
  );

  const posixBoundaryCases = [
    "Opened /秘密/operator/secret.lua before refresh.",
    "Opened /@private/operator/secret.lua before refresh.",
    "Opened / Users/operator/secret.lua before refresh.",
    'Opened /Users/operator/secret"file.lua before refresh.',
    "Source:/Users/operator/secret.lua",
    "source=/Users/operator/secret.lua",
    "cwd:/home/operator/secret file.lua",
  ];
  for (const value of posixBoundaryCases) {
    assert.equal(
      sanitizeControlText(value, "fallback", 256).includes("secret"),
      false,
      `path suffix survived sanitization: ${value}`,
    );
  }

  assert.equal(
    sanitizeControlText("Use /foo/bar is enabled for the probe.", "fallback", 256),
    "Use [local path]",
  );

  const ordinaryProse = "Studio is ready; C: is a label, and slash is a separator.";
  assert.equal(sanitizeControlText(ordinaryProse, "fallback", 256), ordinaryProse);

  assert.equal(
    sanitizeControlText(
      "Use document_0123456789abcdef from 01234567-89ab-4cde-8fab-0123456789ab.",
      "fallback",
      256,
    ),
    "Use [opaque token] from [opaque token].",
  );
});

test("sanitizes coherent host state and issues renderer-scoped opaque tokens", async () => {
  const { controller } = createController();
  const first = controller.createRendererSession();
  const second = controller.createRendererSession();
  await controller.start();
  const firstSnapshot = await first.getSnapshot();
  const secondSnapshot = await second.getSnapshot();

  assert.equal(firstSnapshot.overall.availability, "ready");
  assert.equal(firstSnapshot.selectedProject.projectType, "smoke");
  assert.equal(firstSnapshot.selectedProject.fingerprintState, "match");
  assert.equal(firstSnapshot.toolchain.readyCount, 1);
  assert.equal(firstSnapshot.studio.processPresent, true);
  assert.equal(firstSnapshot.rojo.processPresent, true);
  assert.equal(firstSnapshot.rojo.listenerState, "listening");
  assert.equal(firstSnapshot.studioMcp.processPresent, true);
  assert.equal(firstSnapshot.studioMcp.probe, "passed");
  assert.notEqual(firstSnapshot.sessionToken, secondSnapshot.sessionToken);
  assert.notEqual(
    firstSnapshot.selectedProject.projectToken,
    secondSnapshot.selectedProject.projectToken,
  );
  const serialized = JSON.stringify(firstSnapshot);
  for (const forbidden of [
    "C:\\private",
    "4242",
    RAW.project,
    RAW.studio,
    "raw_tool_must_not_escape",
    "rawCommandLine",
    "executablePath",
  ]) {
    assert.equal(serialized.includes(forbidden), false, `renderer snapshot leaked ${forbidden}`);
  }
  await controller.dispose();
});

test("maps context plans to renderer-scoped tokens and strips raw paths and process identifiers", async () => {
  const { controller, supervisor } = createController();
  const first = controller.createRendererSession();
  const second = controller.createRendererSession();
  await controller.start();
  const firstProjectToken = (await first.getSnapshot()).selectedProject.projectToken;
  const secondProjectToken = (await second.getSnapshot()).selectedProject.projectToken;
  const question = "How should I package the Windows desktop application?";

  const firstPlan = await first.previewContext({ projectToken: firstProjectToken, question });
  const secondPlan = await second.previewContext({ projectToken: secondProjectToken, question });
  assert.deepEqual(
    supervisor.calls.filter(([operation]) => operation === "resolveContext"),
    [
      ["resolveContext", RAW.project, question],
      ["resolveContext", RAW.project, question],
    ],
  );
  assert.equal(firstPlan.projectToken, firstProjectToken);
  assert.equal(secondPlan.projectToken, secondProjectToken);
  assert.notEqual(firstPlan.documents[0].token, secondPlan.documents[0].token);
  assert.notEqual(firstPlan.entities[0].token, secondPlan.entities[0].token);
  assert.equal(firstPlan.sections[0].documentToken, firstPlan.documents[0].token);
  assert.equal(firstPlan.codeSearches[0].query, "electron-builder [local path]");
  assert.equal(
    firstPlan.codeSearches[0].reason,
    "Inspect process identifier [redacted] before packaging.",
  );
  const serialized = JSON.stringify(firstPlan);
  for (const forbidden of [RAW.project, RAW.document, RAW.entity, "C:\\private", "4242"]) {
    assert.equal(serialized.includes(forbidden), false, `renderer context leaked ${forbidden}`);
  }
  await controller.dispose();
});

test("redacts opaque tokens embedded in free-form context text before renderer projection", async () => {
  const { controller, supervisor } = createController();
  const session = controller.createRendererSession();
  await controller.start();
  const publicProjectToken = (await session.getSnapshot()).selectedProject.projectToken;
  supervisor.resolveContext = async (projectToken, question) => {
    const plan = contextPlan(question, { projectToken });
    plan.routes[0].reason =
      "Inspect document_0123456789abcdef with 01234567-89ab-4cde-8fab-0123456789ab.";
    return plan;
  };

  const result = await session.previewContext({
    projectToken: publicProjectToken,
    question: "Review project_0123456789abcdef",
  });
  assert.equal(result.question, "Review project_0123456789abcdef");
  assert.equal(result.routes[0].reason, "Inspect [opaque token] with [opaque token].");
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes("document_0123456789abcdef"), false);
  assert.equal(serialized.includes("01234567-89ab-4cde-8fab-0123456789ab"), false);
  await controller.dispose();
});

test("returns the reviewed size error when renderer token projection crosses the bridge limit", async () => {
  const { controller, supervisor } = createController();
  const session = controller.createRendererSession();
  await controller.start();
  const publicProjectToken = (await session.getSnapshot()).selectedProject.projectToken;
  supervisor.resolveContext = async (projectToken, question) =>
    nearBridgeLimitContextPlan(question, projectToken);

  await assert.rejects(
    session.previewContext({
      projectToken: publicProjectToken,
      question: "Review the bounded context plan",
    }),
    (error) => error.code === "RBX_CONTEXT_RESULT_TOO_LARGE",
  );
  assert.equal(supervisor.stopCount, 0);
  assert.notEqual((await session.getSnapshot()).selectedProject, null);
  await controller.dispose();
});

test("rejects cross-renderer context tokens and invalidates malformed host context", async () => {
  const { controller, supervisor } = createController();
  const first = controller.createRendererSession();
  const second = controller.createRendererSession();
  await controller.start();
  const firstProjectToken = (await first.getSnapshot()).selectedProject.projectToken;
  await assert.rejects(
    second.previewContext({ projectToken: firstProjectToken, question: "Package the desktop" }),
    (error) => error.code === "RBX_PROJECT_TOKEN_INVALID",
  );

  supervisor.resolveContext = async (projectToken, question) => ({
    ...contextPlan(question, { projectToken }),
    rawRoot: "C:\\private",
  });
  await assert.rejects(
    first.previewContext({ projectToken: firstProjectToken, question: "Package the desktop" }),
    (error) => error.code === "RBX_HOST_PROTOCOL_ERROR",
  );
  assert.equal(supervisor.stopCount, 1);
  assert.equal((await first.getSnapshot()).selectedProject, null);
  await controller.dispose();
});

test("keeps a compatible v1.0 observation session usable when context is unavailable", async () => {
  const legacySnapshot = hostSnapshot();
  legacySnapshot.host.protocolVersion = "1.0";
  legacySnapshot.host.protocolFingerprint = "fnv1a64:2dd35780c66d37a6";
  const supervisor = new FakeSupervisor({ snapshot: legacySnapshot });
  supervisor.start = async function startLegacyHost() {
    this.calls.push(["start"]);
    this.state = "ready";
    return {
      protocolVersion: "1.0",
      protocolFingerprint: "fnv1a64:2dd35780c66d37a6",
      implementedCapabilities: ["notifications", "cancellation"],
      sessionNonce: RAW.session,
    };
  };
  const { controller } = createController(supervisor);
  const session = controller.createRendererSession();
  await controller.start();
  const before = await session.getSnapshot();

  await assert.rejects(
    session.previewContext({
      projectToken: before.selectedProject.projectToken,
      question: "Which context applies?",
    }),
    (error) => error.code === "RBX_CONTEXT_UNAVAILABLE",
  );

  const after = await session.getSnapshot();
  assert.equal(after.host.availability, before.host.availability);
  assert.notEqual(after.selectedProject, null);
  assert.equal(supervisor.stopCount, 0);
  assert.equal(
    supervisor.calls.some(([operation]) => operation === "resolveContext"),
    false,
  );
  await controller.dispose();
});

test("rejects schema-invalid context IDs and unknown codes before renderer projection", async (t) => {
  const cases = [
    {
      name: "URL route ID",
      mutate: (plan) => {
        plan.routes[0].id = "https://example.invalid/route";
      },
    },
    {
      name: "absolute document ID",
      mutate: (plan) => {
        plan.documents[0].id = "C:\\private\\document";
      },
    },
    {
      name: "raw-token-shaped route ID",
      mutate: (plan) => {
        plan.routes[0].id = "project_0123456789abcdef";
      },
    },
    {
      name: "UUID-shaped route ID",
      mutate: (plan) => {
        plan.routes[0].id = "01234567-89ab-4cde-8fab-0123456789ab";
      },
    },
    {
      name: "lowercase unknown code",
      mutate: (plan) => {
        plan.unknowns[0].code = "not_a_protocol_code";
      },
    },
    {
      name: "opaque-token-shaped unknown code",
      mutate: (plan) => {
        plan.unknowns[0].code = "PROJECT_0123456789ABCDEF";
      },
    },
  ];

  for (const { name, mutate } of cases) {
    await t.test(name, async () => {
      const { controller, supervisor } = createController();
      const session = controller.createRendererSession();
      await controller.start();
      const publicProjectToken = (await session.getSnapshot()).selectedProject.projectToken;
      supervisor.resolveContext = async (projectToken, question) => {
        const plan = structuredClone(contextPlan(question, { projectToken }));
        mutate(plan);
        return plan;
      };

      await assert.rejects(
        session.previewContext({ projectToken: publicProjectToken, question: "Review context" }),
        (error) => error.code === "RBX_HOST_PROTOCOL_ERROR",
      );
      assert.equal(supervisor.stopCount, 1);
      await controller.dispose();
    });
  }
});

test("rejects cross-renderer and stale project tokens", async () => {
  const { controller, supervisor } = createController();
  const first = controller.createRendererSession();
  const second = controller.createRendererSession();
  await controller.start();
  const token = (await first.getSnapshot()).selectedProject.projectToken;
  await assert.rejects(
    second.selectProject({ projectToken: token }),
    (error) => error.code === "RBX_PROJECT_TOKEN_INVALID",
  );
  supervisor.emit("crash", Object.assign(new Error("test crash"), { code: "RBX_HOST_CRASHED" }));
  await assert.rejects(
    first.selectProject({ projectToken: token }),
    (error) => error.code === "RBX_PROJECT_TOKEN_INVALID",
  );
  await controller.dispose();
});

test("maps refresh acquisition, cancellation, terminal outcome, single-flight, and cooldown", async () => {
  let releaseRefresh;
  const pendingRefresh = new Promise((resolve) => {
    releaseRefresh = resolve;
  });
  let clock = 10_000;
  const { controller, supervisor } = createController(new FakeSupervisor(), {
    now: () => clock,
    refreshCooldownMs: 1_000,
  });
  const owner = controller.createRendererSession();
  const other = controller.createRendererSession();
  await controller.start();
  supervisor.startRefreshImplementation = () => pendingRefresh;
  const starting = owner.refresh();
  assert.equal((await owner.getSnapshot()).refresh.state, "acquiring");
  releaseRefresh({
    operationToken: RAW.refresh,
    state: "Queued",
    startedAtMs: 10_000,
    deadlineAtMs: 25_000,
  });
  const started = await starting;
  assert.equal(started.refresh.state, "queued");
  assert.match(started.refresh.refreshToken, /^[0-9a-f-]{36}$/u);
  await assert.rejects(other.refresh(), (error) => error.code === "RBX_REFRESH_ALREADY_ACTIVE");
  await assert.rejects(
    other.cancelRefresh({ refreshToken: started.refresh.refreshToken }),
    (error) => error.code === "RBX_REFRESH_TOKEN_INVALID",
  );
  const cancelling = await owner.cancelRefresh({ refreshToken: started.refresh.refreshToken });
  assert.equal(cancelling.refresh.state, "cancelling");
  supervisor.emit("notification", {
    method: "refresh/completed",
    params: {
      sessionNonce: RAW.session,
      sequence: 1,
      atMs: 10_100,
      operationToken: RAW.refresh,
      state: "Completed",
      outcome: "Cancelled",
      startedAtMs: 10_000,
      deadlineAtMs: 25_000,
      completedAtMs: 10_100,
    },
  });
  assert.equal((await owner.getSnapshot()).refresh.state, "cancelled");
  await assert.rejects(owner.refresh(), (error) => error.code === "RBX_REFRESH_COOLDOWN");
  clock += 1_001;
  supervisor.startRefreshImplementation = async () => {
    throw Object.assign(new Error("rejected"), { code: "RBX_HOST_REQUEST_FAILED" });
  };
  await assert.rejects(owner.refresh());
  assert.equal((await owner.getSnapshot()).refresh.state, "rejected");
  await controller.dispose();
});

test("keeps renderer refresh ownership bounded across repeated terminal operations", async () => {
  let clock = 10_000;
  let operationIndex = 0;
  const { controller, supervisor } = createController(new FakeSupervisor(), {
    now: () => clock,
    refreshCooldownMs: 1,
    notificationCoalesceMs: 1_000,
  });
  const session = controller.createRendererSession();
  await controller.start();
  const internalSession = [...controller.sessions][0];

  for (operationIndex = 0; operationIndex < 8; operationIndex += 1) {
    const operationToken = `refresh_${operationIndex.toString(16).padStart(16, "0")}`;
    supervisor.startRefreshImplementation = async () => {
      const activeRefresh = {
        operationToken,
        state: "Queued",
        startedAtMs: clock,
        deadlineAtMs: clock + 15_000,
      };
      supervisor.snapshot.activeRefresh = structuredClone(activeRefresh);
      supervisor.snapshot.lastRefresh = null;
      return activeRefresh;
    };

    await session.refresh();
    assert.equal(internalSession.ownedRefreshTokens.size, 1);
    assert.equal(internalSession.ownedRefreshTokens.has(operationToken), true);
    if (operationIndex > 0) {
      const priorToken = `refresh_${(operationIndex - 1).toString(16).padStart(16, "0")}`;
      assert.equal(internalSession.ownedRefreshTokens.has(priorToken), false);
    }

    const completedRefresh = {
      operationToken,
      state: "Completed",
      outcome: "Succeeded",
      startedAtMs: clock,
      deadlineAtMs: clock + 15_000,
      completedAtMs: clock + 1,
    };
    supervisor.snapshot.activeRefresh = null;
    supervisor.snapshot.lastRefresh = structuredClone(completedRefresh);
    supervisor.emit("notification", {
      method: "refresh/completed",
      params: {
        sessionNonce: RAW.session,
        sequence: operationIndex + 1,
        atMs: clock + 1,
        ...completedRefresh,
      },
    });
    assert.equal(
      controller.globalRefresh.state,
      "succeeded",
      `operation ${operationIndex} notification should update the canonical refresh state`,
    );
    assert.equal(
      (await session.getSnapshot()).refresh.state,
      "succeeded",
      `operation ${operationIndex} should reach its terminal state`,
    );
    clock += 2;
  }

  assert.equal(internalSession.ownedRefreshTokens.size, 1);
  await controller.dispose();
});

test("does not let a queued refresh response overwrite canonical notifications from the same stdout turn", async () => {
  const { controller, supervisor } = createController();
  const session = controller.createRendererSession();
  await controller.start();
  supervisor.startRefreshImplementation = async () => {
    supervisor.emit("notification", {
      method: "refresh/started",
      params: {
        sessionNonce: RAW.session,
        sequence: 1,
        atMs: 10_000,
        operationToken: RAW.refresh,
        state: "Acquiring",
        startedAtMs: 10_000,
        deadlineAtMs: 25_000,
      },
    });
    supervisor.emit("notification", {
      method: "refresh/progress",
      params: {
        sessionNonce: RAW.session,
        sequence: 2,
        atMs: 10_001,
        operationToken: RAW.refresh,
        state: "Running",
        provider: "project",
        availability: "ready",
        completedProviders: 1,
        totalProviders: 5,
      },
    });
    supervisor.emit("notification", {
      method: "refresh/completed",
      params: {
        sessionNonce: RAW.session,
        sequence: 3,
        atMs: 10_002,
        operationToken: RAW.refresh,
        state: "Completed",
        outcome: "Succeeded",
        startedAtMs: 10_000,
        deadlineAtMs: 25_000,
        completedAtMs: 10_002,
      },
    });
    return {
      operationToken: RAW.refresh,
      state: "Queued",
      startedAtMs: 10_000,
      deadlineAtMs: 25_000,
    };
  };
  const result = await session.refresh();
  assert.equal(result.refresh.state, "succeeded");
  assert.equal(result.refresh.progressPercent, 100);
  await controller.dispose();
});

test("paginates activity with renderer-scoped cursors and bounded sanitized events", async () => {
  const activities = Array.from({ length: 55 }, (_, index) => activityEvent(index));
  const { controller } = createController(new FakeSupervisor({ activities }));
  const first = controller.createRendererSession();
  const second = controller.createRendererSession();
  await controller.start();
  const firstPage = await first.getSnapshot();
  assert.equal(firstPage.activity.items.length, 50);
  assert.equal(firstPage.activity.truncated, true);
  assert.notEqual(firstPage.activity.nextCursorToken, null);
  assert.equal(JSON.stringify(firstPage.activity).includes("C:\\private"), false);
  assert.equal(JSON.stringify(firstPage.activity).includes("4242"), false);
  await assert.rejects(
    second.getActivityPage({ cursorToken: firstPage.activity.nextCursorToken }),
    (error) => error.code === "RBX_ACTIVITY_CURSOR_INVALID",
  );
  const subscriptions = [];
  const unsubscribe = first.subscribe((snapshot) => subscriptions.push(snapshot));
  const secondPage = await first.getActivityPage({
    cursorToken: firstPage.activity.nextCursorToken,
  });
  assert.equal(secondPage.activity.items.length, 5);
  assert.equal(secondPage.activity.truncated, false);
  assert.equal(subscriptions.length, 0, "pagination must not broadcast an older page first");
  controller.supervisor.emit("notification", {
    method: "snapshot/updated",
    params: {
      sessionNonce: RAW.session,
      sequence: 1,
      atMs: 1,
      snapshotToken: RAW.snapshot,
      overall: "ready",
      capturedAtMs: 1,
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(subscriptions.at(-1).activity.items.length, 50);
  assert.equal(subscriptions.at(-1).activity.items[0].message.includes("activity 50"), false);
  unsubscribe();
  await controller.dispose();
});

test("coalesces noisy state notifications into one bounded snapshot refresh", async () => {
  const { controller, supervisor } = createController();
  controller.createRendererSession();
  await controller.start();
  const before = supervisor.calls.filter(([name]) => name === "getSnapshot").length;
  for (let sequence = 1; sequence <= 4; sequence += 1) {
    supervisor.emit("notification", {
      method: "snapshot/updated",
      params: {
        sessionNonce: RAW.session,
        sequence,
        atMs: sequence,
        snapshotToken: RAW.snapshot,
        overall: "ready",
        capturedAtMs: sequence,
      },
    });
  }
  await new Promise((resolve) => setTimeout(resolve, 25));
  const after = supervisor.calls.filter(([name]) => name === "getSnapshot").length;
  assert.equal(after - before, 1);
  await controller.dispose();
});

test("coalesces notification gaps into one fresh recovery and removes the listener on dispose", async () => {
  const { controller, supervisor } = createController();
  const session = controller.createRendererSession();
  await controller.start();
  const beforeSnapshots = supervisor.calls.filter(([name]) => name === "getSnapshot").length;
  const beforeActivity = supervisor.calls.filter(([name]) => name === "listActivity").length;
  supervisor.snapshot = hostSnapshot({
    timestamps: { capturedAtMs: 1_800_000_000_999, dataAgeMs: 0 },
  });
  supervisor.activities.unshift(activityEvent(99));

  for (let index = 0; index < 3; index += 1) {
    supervisor.emit("notificationGap", {
      expected: index + 1,
      received: index + 3,
      rawDiagnostic: "C:\\private\\gap.log",
    });
  }
  await new Promise((resolve) => setTimeout(resolve, 25));

  const afterSnapshots = supervisor.calls.filter(([name]) => name === "getSnapshot").length;
  const afterActivity = supervisor.calls.filter(([name]) => name === "listActivity").length;
  assert.equal(afterSnapshots - beforeSnapshots, 1);
  assert.equal(afterActivity - beforeActivity, 1);
  const recovered = await session.getSnapshot();
  assert.equal(recovered.refreshedAt, 1_800_000_000_999);
  assert.equal(recovered.activity.items[0].message, "Bounded activity 99.");
  assert.equal(JSON.stringify(recovered).includes("gap.log"), false);

  await controller.dispose();
  assert.equal(supervisor.listenerCount("notificationGap"), 0);
  const callsAfterDispose = supervisor.calls.length;
  supervisor.emit("notificationGap", { expected: 7, received: 9 });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(supervisor.calls.length, callsAfterDispose);
});

test("enforces the bounded host restart-attempt limit", async () => {
  const { controller, supervisor } = createController(undefined, { maximumStartAttempts: 2 });
  controller.createRendererSession();
  await controller.start();
  await controller.retryStart();

  await assert.rejects(controller.retryStart(), (error) => error.code === "RBX_HOST_RESTART_LIMIT");
  assert.equal(supervisor.calls.filter(([name]) => name === "start").length, 2);
  assert.equal(supervisor.diagnostics.state, "stopped");
  await controller.dispose();
});

test("fails closed and stops the host when a semantic snapshot is malformed", async () => {
  const malformed = hostSnapshot({ projects: Array.from({ length: 9 }, () => project()) });
  const { controller, supervisor } = createController(new FakeSupervisor({ snapshot: malformed }));
  controller.createRendererSession();
  await assert.rejects(controller.start(), (error) => error.code === "RBX_HOST_PROTOCOL_ERROR");
  assert.equal(supervisor.stopCount, 1);
  await controller.dispose();
});

test("requires reasonCategory on raw observations and categorizes degraded states", async (t) => {
  await t.test("missing field", async () => {
    const malformed = hostSnapshot();
    delete malformed.host.reasonCategory;
    const { controller, supervisor } = createController(
      new FakeSupervisor({ snapshot: malformed }),
    );
    controller.createRendererSession();
    await assert.rejects(controller.start(), (error) => error.code === "RBX_HOST_PROTOCOL_ERROR");
    assert.equal(supervisor.stopCount, 1);
    await controller.dispose();
  });

  await t.test("uncategorized degraded observation", async () => {
    const malformed = hostSnapshot();
    malformed.host.availability = "degraded";
    malformed.host.reasonCategory = null;
    const { controller, supervisor } = createController(
      new FakeSupervisor({ snapshot: malformed }),
    );
    controller.createRendererSession();
    await assert.rejects(controller.start(), (error) => error.code === "RBX_HOST_PROTOCOL_ERROR");
    assert.equal(supervisor.stopCount, 1);
    await controller.dispose();
  });
});

test("exposes no generic protocol, process, path, command, MCP, or prompt operation", async () => {
  const { controller } = createController();
  const session = controller.createRendererSession();
  for (const forbidden of [
    "request",
    "invoke",
    "callTool",
    "runCommand",
    "readPath",
    "getProcess",
    "sendMessage",
  ]) {
    assert.equal(forbidden in session, false);
  }
  await controller.dispose();
});
