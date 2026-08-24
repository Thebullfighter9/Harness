import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { loadControlHostProtocolDefinition } from "../src/control-host-supervisor.js";
import {
  ControlUiController,
  validateActivityList,
  validateHostSnapshot,
} from "../src/control-ui-controller.js";

const fixtures = JSON.parse(
  await readFile(
    new URL("../protocol/fixtures/rbx-control-host-v1.fixtures.json", import.meta.url),
    "utf8",
  ),
);
const contextFixtures = JSON.parse(
  await readFile(
    new URL("../protocol/fixtures/rbx-control-host-v1.1.fixtures.json", import.meta.url),
    "utf8",
  ),
);

function clone(value) {
  return structuredClone(value);
}

function uuidFactory() {
  let next = 1;
  return () => `00000000-0000-4000-8000-${String(next++).padStart(12, "0")}`;
}

class FixtureSupervisor extends EventEmitter {
  constructor({ refreshStart = fixtures.valid.refreshStartResponse.result } = {}) {
    super();
    this.refreshStart = refreshStart;
    this.stopCount = 0;
    this.state = "idle";
  }

  get diagnostics() {
    return { state: this.state };
  }

  async start() {
    this.state = "ready";
    return clone(fixtures.valid.initializeResponse.result);
  }

  async stop() {
    this.state = "stopped";
    this.stopCount += 1;
  }

  async getSnapshot() {
    return clone(fixtures.valid.snapshotResponse.result);
  }

  async listActivity() {
    return clone(fixtures.valid.activityListResponse.result);
  }

  async listProjects() {
    return clone(fixtures.valid.projectsListResponse.result);
  }

  async getProject(projectToken) {
    const project = fixtures.valid.projectsListResponse.result.projects.find(
      (candidate) => candidate.token === projectToken,
    );
    return clone(project);
  }

  async startRefresh() {
    return clone(this.refreshStart);
  }

  async cancelRefresh() {
    return clone(fixtures.valid.refreshCancelResponse.result);
  }

  async resolveContext(projectToken, question) {
    return {
      ...clone(contextFixtures.valid.contextResolveResponse.result),
      projectToken,
      question,
    };
  }
}

function createFixtureController(supervisor) {
  return new ControlUiController({
    supervisor,
    randomUuid: uuidFactory(),
    refreshCooldownMs: 1,
    notificationCoalesceMs: 1,
  });
}

test("desktop retains the canonical v1.0 schema fingerprint and shared valid fixtures", async () => {
  const protocol = await loadControlHostProtocolDefinition(
    new URL("../protocol/rbx-control-host-v1.schema.json", import.meta.url),
  );
  assert.equal(protocol.protocolVersion, fixtures.protocolVersion);
  assert.equal(protocol.protocolFingerprint, fixtures.protocolFingerprint);

  const snapshot = validateHostSnapshot(fixtures.valid.snapshotResponse.result);
  const activity = validateActivityList(fixtures.valid.activityListResponse.result, 0);
  assert.equal(snapshot.host.protocolFingerprint, fixtures.protocolFingerprint);
  assert.equal(snapshot.activeRefresh, null);
  assert.equal(activity.items.length, 1);

  const supervisor = new FixtureSupervisor();
  const controller = createFixtureController(supervisor);
  const session = controller.createRendererSession();
  await controller.start();
  const started = await session.refresh();
  assert.equal(started.refresh.state, "queued");

  supervisor.emit("notification", {
    method: fixtures.valid.refreshCompletedNotification.method,
    params: clone(fixtures.valid.refreshCompletedNotification.params),
  });
  assert.equal((await session.getSnapshot()).refresh.state, "cancelled");
  assert.equal(supervisor.stopCount, 0);
  await controller.dispose();
});

test("desktop consumes the additive v1.1 schema fingerprint and bounded context fixture", async () => {
  const protocol = await loadControlHostProtocolDefinition();
  assert.equal(protocol.protocolVersion, contextFixtures.protocolVersion);
  assert.equal(protocol.protocolFingerprint, contextFixtures.protocolFingerprint);

  const plan = contextFixtures.valid.contextResolveResponse.result;
  assert.deepEqual(Object.keys(plan), [
    "projectToken",
    "question",
    "classification",
    "routes",
    "entities",
    "documents",
    "sections",
    "codeSearches",
    "tests",
    "officialSources",
    "conflicts",
    "unknowns",
    "verificationState",
    "estimatedContextBytes",
    "currentCapabilities",
    "currentLimitations",
  ]);
  assert.equal(plan.projectToken, contextFixtures.valid.contextResolveRequest.params.projectToken);
  assert.equal(plan.question, contextFixtures.valid.contextResolveRequest.params.question);
  assert.ok(plan.routes.length <= 8);
  assert.ok(plan.documents.length <= 8);
  assert.ok(plan.estimatedContextBytes <= 65_536);
  assert.equal(JSON.stringify(plan).includes("C:\\private"), false);
});

test("shared lowercase refresh state fixture fails closed and stops the exact host", async () => {
  const supervisor = new FixtureSupervisor({
    refreshStart: fixtures.invalid.lowercaseRefreshStateResponse.result,
  });
  const controller = createFixtureController(supervisor);
  const session = controller.createRendererSession();
  await controller.start();

  await assert.rejects(session.refresh(), (error) => error.code === "RBX_HOST_PROTOCOL_ERROR");
  assert.equal(supervisor.stopCount, 1);
  const unavailable = await session.getSnapshot();
  assert.equal(unavailable.host.availability, "unavailable");
  assert.equal(unavailable.refresh.state, "failed");
  await controller.dispose();
});

test("shared lowercase completion outcome fixture invalidates the host session", async () => {
  const supervisor = new FixtureSupervisor();
  const controller = createFixtureController(supervisor);
  const session = controller.createRendererSession();
  await controller.start();
  await session.refresh();

  supervisor.emit("notification", {
    method: fixtures.invalid.lowercaseRefreshOutcomeNotification.method,
    params: clone(fixtures.invalid.lowercaseRefreshOutcomeNotification.params),
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(supervisor.stopCount, 1);
  assert.equal((await session.getSnapshot()).host.availability, "unavailable");
  await controller.dispose();
});
