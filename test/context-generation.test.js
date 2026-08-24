import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildRobloxApiUsage,
  buildSectionIndex,
  loadRegistries,
  resolveRegisteredProjectRoot,
  stableJson,
  validateRegistries,
} from "../scripts/generate-context.mjs";

const REPO_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const CONTEXT_DIR = path.join(REPO_ROOT, "context");
const invalidAbsoluteLocalPaths =
  process.platform === "win32"
    ? [
        "relative-path",
        "C:drive-relative",
        String.raw`\root-relative`,
        String.raw`\\server\share`,
        String.raw`\\?\C:\device`,
        String.raw`C:\safe:ads`,
        String.raw`C:\safe\..\outside`,
      ]
    : ["relative-path", "../outside", "/tmp/cache:ads", "/tmp/cache/../outside", "\\\\server"];
const GENERATED_DIR = path.join(REPO_ROOT, "docs", "generated");

const REQUIRED_HARNESS_ROUTES = [
  "harness.electron-main",
  "harness.renderer",
  "harness.preload",
  "harness.ipc",
  "harness.host-protocol",
  "harness.host-state",
  "harness.process-supervision",
  "harness.plugin-system",
  "harness.codex-app-server",
  "harness.control-mcp",
  "harness.studio-mcp-client",
  "harness.rojo-supervisor",
  "harness.project-index",
  "harness.validation",
  "harness.test-orchestrator",
  "harness.recovery",
  "harness.assets",
  "harness.releases",
  "harness.packaging",
  "harness.security",
  "harness.diagnostics",
];
const REQUIRED_PACKAGING_ROUTES = [
  "packaging.desktop-electron",
  "packaging.windows-installer",
  "packaging.windows-portable",
  "packaging.desktop-bundled-binary",
  "packaging.roblox-place-build",
  "packaging.roblox-model",
  "packaging.roblox-package",
  "packaging.roblox-asset",
  "packaging.roblox-studio-plugin",
  "packaging.wally-library",
  "packaging.rojo-project",
  "packaging.test-harness",
  "packaging.release-candidate",
  "packaging.publishing",
  "packaging.signing",
  "packaging.licenses",
];
const REQUIRED_COMBAT_ROUTES = [
  "architecture",
  "server-authority",
  "health",
  "damage",
  "melee",
  "ranged",
  "projectiles",
  "hit-detection",
  "hitboxes",
  "raycasting",
  "cooldowns",
  "combos",
  "blocking",
  "parrying",
  "abilities",
  "status-effects",
  "team-rules",
  "kill-credit",
  "rewards",
  "animation",
  "effects",
  "camera",
  "networking",
  "anti-abuse",
  "performance",
  "testing",
].map((suffix) => `game.combat.${suffix}`);
const REQUIRED_VEHICLE_ROUTES = [
  "architecture",
  "chassis",
  "body",
  "engine",
  "motor",
  "transmission",
  "drivetrain",
  "differential",
  "axles",
  "suspension",
  "spring-damper",
  "wheels",
  "tires",
  "traction",
  "steering",
  "brakes",
  "handbrake",
  "seats",
  "input",
  "mobile-input",
  "gamepad-input",
  "camera",
  "physics",
  "network-ownership",
  "replication",
  "damage",
  "repair",
  "fuel",
  "customization",
  "paint",
  "upgrades",
  "audio",
  "effects",
  "spawn",
  "despawn",
  "persistence",
  "shop",
  "performance",
  "testing",
].map((suffix) => `game.vehicles.${suffix}`);

test("authored context registries and every section reference validate", async () => {
  const registries = await loadRegistries();
  const sectionIndex = await buildSectionIndex();
  assert.deepEqual(validateRegistries(registries, sectionIndex), []);

  const routeIds = new Set(registries.routes.routes.map((route) => route.id));
  for (const routeId of [
    ...REQUIRED_HARNESS_ROUTES,
    ...REQUIRED_PACKAGING_ROUTES,
    ...REQUIRED_COMBAT_ROUTES,
    ...REQUIRED_VEHICLE_ROUTES,
    "game-entity.exact",
    "roblox.platform.engine-api",
    "roblox.platform.deprecations",
    "performance.memory-lifetime",
  ]) {
    assert.ok(routeIds.has(routeId), `missing route ${routeId}`);
  }
  assert.ok(registries.routes.routes.length >= 180);
  assert.deepEqual(registries.entities.entities, []);
  assert.equal(registries.entities.entityTypes.length, 19);
  assert.equal(registries.sources.sources.length, 8);
  assert.deepEqual(registries.conflicts.conflicts, []);
  assert.ok(registries.schema.$defs.routeRegistry);
  assert.ok(registries.schema.$defs.entityRegistry);
  assert.ok(registries.schema.$defs.sectionRegistry);
  assert.ok(registries.schema.$defs.sourceRegistry);
  assert.ok(registries.schema.$defs.conflictRegistry);
});

test("saved section index is deterministic and its ranges and hashes match content", async () => {
  const expected = await buildSectionIndex();
  const saved = JSON.parse(await readFile(path.join(CONTEXT_DIR, "context-sections.json"), "utf8"));
  assert.equal(stableJson(saved), stableJson(expected));
  assert.equal(saved.documents.length, 26);
  assert.ok(saved.sections.length >= 180);

  for (const section of saved.sections) {
    assert.ok(section.lineStart >= 1);
    assert.ok(section.lineEnd >= section.lineStart);
    assert.ok(section.byteStart >= 0);
    assert.ok(section.byteEnd >= section.byteStart);
    const content = (await readFile(path.join(REPO_ROOT, section.file), "utf8")).replaceAll(
      "\r\n",
      "\n",
    );
    const bytes = Buffer.from(content, "utf8").subarray(section.byteStart, section.byteEnd);
    assert.equal(
      createHash("sha256").update(bytes).digest("hex"),
      section.contentHash,
      `hash mismatch for ${section.documentId}#${section.sectionId}`,
    );
  }
});

test("all canonical documents and reusable templates are indexed", async () => {
  const saved = JSON.parse(await readFile(path.join(CONTEXT_DIR, "context-sections.json"), "utf8"));
  const files = new Set(saved.documents.map((document) => document.file));
  for (const file of [
    "docs/context/README.md",
    "docs/context/CONTEXT_ROUTER.md",
    "docs/context/SOURCE_OF_TRUTH.md",
    "docs/context/CURRENT_ARCHITECTURE.md",
    "docs/context/IMPLEMENTATION_INVARIANTS.md",
    "docs/context/CONTEXT_LOADING_POLICY.md",
    "docs/context/STATUS_VOCABULARY.md",
    "docs/context/HOST_PROVIDER_EVIDENCE_MODEL.md",
    "docs/context/PACKAGING_CONTEXT.md",
    "docs/context/ROBLOX_PLATFORM_CONTEXT.md",
    "docs/context/GAME_SYSTEM_CONTEXT.md",
    "docs/context/ENTITY_CONTEXT.md",
    "docs/context/KNOWN_LIMITATIONS.md",
    "docs/context/templates/TOPIC_CONTEXT_TEMPLATE.md",
    "docs/context/templates/FEATURE_CONTEXT_TEMPLATE.md",
    "docs/context/templates/ENTITY_CONTEXT_TEMPLATE.md",
    "docs/context/templates/VEHICLE_CONTEXT_TEMPLATE.md",
    "docs/context/templates/WEAPON_CONTEXT_TEMPLATE.md",
    "docs/context/templates/SYSTEM_CONTEXT_TEMPLATE.md",
    "docs/context/templates/SOURCE_RESEARCH_TEMPLATE.md",
  ]) {
    assert.ok(files.has(file), `missing indexed document ${file}`);
  }
});

test("all eight generated context inventories contain current evidence fields", async () => {
  const capabilities = JSON.parse(
    await readFile(path.join(GENERATED_DIR, "current-capabilities.json"), "utf8"),
  );
  const codebase = JSON.parse(
    await readFile(path.join(GENERATED_DIR, "codebase-map.json"), "utf8"),
  );
  const providers = JSON.parse(
    await readFile(path.join(GENERATED_DIR, "provider-evidence.json"), "utf8"),
  );
  const errors = JSON.parse(await readFile(path.join(GENERATED_DIR, "error-codes.json"), "utf8"));
  const statuses = JSON.parse(
    await readFile(path.join(GENERATED_DIR, "ui-status-catalog.json"), "utf8"),
  );
  const tests = JSON.parse(await readFile(path.join(GENERATED_DIR, "test-inventory.json"), "utf8"));
  const apiUsage = JSON.parse(
    await readFile(path.join(GENERATED_DIR, "roblox-api-usage.json"), "utf8"),
  );
  const inputs = JSON.parse(await readFile(path.join(GENERATED_DIR, "build-inputs.json"), "utf8"));

  assert.deepEqual(Object.keys(capabilities.generatedFrom).sort(), ["algorithm", "sourceDigest"]);
  assert.match(capabilities.generatedFrom.sourceDigest, /^[a-f0-9]{64}$/);
  assert.equal(capabilities.generatedFrom.algorithm, "sha256-path-content-manifest-v1");
  for (const artifact of [codebase, providers, errors, statuses, tests, apiUsage, inputs]) {
    assert.deepEqual(artifact.generatedFrom, capabilities.generatedFrom);
  }
  assert.equal(capabilities.hostProtocolVersion, "1.1");
  assert.deepEqual(
    capabilities.hostProtocolSchemas.map(({ version }) => version),
    ["1.0", "1.1"],
  );
  assert.equal(capabilities.contextRouting.hostOperations.status, "implemented");
  assert.deepEqual(capabilities.contextRouting.hostOperations.methods, [
    "context/routes",
    "context/resolve",
    "context/search",
    "context/document/get",
    "context/entity/get",
    "context/source/status",
  ]);
  assert.equal(capabilities.mutationSupport, "unavailable");
  assert.equal(capabilities.codexPromptSupport, "disabled_blocker_0004");
  assert.equal(capabilities.packagingAcceptance, "pending");
  assert.ok(codebase.rustCrates.includes("crates/control-cli"));
  assert.ok(codebase.rendererPages.includes("apps/desktop/renderer/ContextPage.tsx"));
  assert.deepEqual(codebase.preloadOperations.control, [
    "getSnapshot",
    "listProjects",
    "selectProject",
    "refresh",
    "cancelRefresh",
    "getActivityPage",
    "previewContext",
  ]);
  assert.deepEqual(codebase.preloadOperations.codex, [
    "getSnapshot",
    "refresh",
    "retryStart",
    "createThread",
    "openThread",
    "sendMessage",
    "cancelActiveTurn",
  ]);
  assert.deepEqual(codebase.sqliteTables, []);
  assert.equal(providers.providers.length, 5);
  assert.ok(errors.codes.some((entry) => entry.code === "RBX_HOST_PROTOCOL_ERROR"));
  const generatedErrorCodes = new Set(errors.codes.map((entry) => entry.code));
  for (const environmentVariable of [
    "RBX_CONTROL_CODEX_EXECUTABLE",
    "RBX_CONTROL_DOCS_CACHE_ROOT",
    "RBX_CONTROL_HOST_TEST_SCENARIO",
    "RBX_CONTROL_PROJECT_ROOT",
    "RBX_CONTROL_TOOLS_ROOT",
    "RBX_CONTROL_WORKSPACE_ROOT",
  ]) {
    assert.equal(generatedErrorCodes.has(environmentVariable), false, environmentVariable);
  }
  assert.ok(statuses.availability.includes("unknown"));
  assert.ok(tests.entries.length > 0);
  assert.ok(apiUsage.symbols.some((entry) => entry.symbol === "DataModel.GetService"));
  assert.ok(apiUsage.symbols.some((entry) => entry.symbol === "ReplicatedStorage"));
  assert.ok(apiUsage.symbols.every((entry) => entry.status === "unknown"));
  assert.equal(inputs.desktop.acceptance, "pending");
  assert.equal(inputs.context.checkCommand, "node scripts/generate-context.mjs --check");
});

test("generated provenance depends on authoritative inputs rather than mutable Git metadata", async () => {
  const generator = await readFile(path.join(REPO_ROOT, "scripts", "generate-context.mjs"), "utf8");
  assert.doesNotMatch(generator, /rev-parse|branch --show-current|gitValue/u);
});

test("Roblox API inventory uses canonical project identity and configured source directory", async (t) => {
  const projectRoot = await mkdtemp(path.join(tmpdir(), "rbx-context-project-"));
  t.after(async () => {
    await rm(projectRoot, { recursive: true, force: true });
  });
  const sourceRoot = path.join(projectRoot, "game", "server");
  await mkdir(sourceRoot, { recursive: true });
  await writeFile(
    path.join(sourceRoot, "Inventory.server.luau"),
    'local ReplicatedStorage = game:GetService("ReplicatedStorage")\nreturn ReplicatedStorage\n',
  );

  const inventory = await buildRobloxApiUsage({
    registryOverride: {
      pathBase: "repositoryParent",
      projects: [
        {
          stableId: "stable-project",
          displayName: "Display Project",
          root: "TestProjects/Synthetic",
          sourceDirectory: "game",
        },
      ],
    },
    projectRootOverride: projectRoot,
  });
  assert.deepEqual(inventory.projects, [
    {
      id: "stable-project",
      displayName: "Display Project",
      status: "scanned_authored_luau",
      sourceFilesScanned: 1,
    },
  ]);
  const serialized = JSON.stringify(inventory);
  assert.match(serialized, /project:\/\/stable-project\/game\/server\/Inventory\.server\.luau/);
  assert.doesNotMatch(serialized, /project:\/\/Display Project/);
});

test("registered project roots use a bounded repository-parent base and absolute overrides", () => {
  const workspaceRoot = path.join(tmpdir(), "rbx-control-workspace");
  assert.equal(
    resolveRegisteredProjectRoot(
      { pathBase: "repositoryParent" },
      "TestProjects/RobloxToolchainSmoke",
      { workspaceRootOverride: workspaceRoot },
    ),
    path.join(workspaceRoot, "TestProjects", "RobloxToolchainSmoke"),
  );
  const explicitProjectRoot = path.join(tmpdir(), "rbx-control-project");
  assert.equal(
    resolveRegisteredProjectRoot(
      { pathBase: "repositoryParent" },
      "TestProjects/RobloxToolchainSmoke",
      { projectRootOverride: explicitProjectRoot },
    ),
    explicitProjectRoot,
  );
  assert.throws(
    () =>
      resolveRegisteredProjectRoot({ pathBase: "repositoryParent" }, "../outside", {
        workspaceRootOverride: workspaceRoot,
      }),
    /safe workspace-relative path/,
  );
  assert.throws(
    () =>
      resolveRegisteredProjectRoot(
        { pathBase: "currentDirectory" },
        "TestProjects/RobloxToolchainSmoke",
        { workspaceRootOverride: workspaceRoot },
      ),
    /pathBase repositoryParent/,
  );
  assert.throws(
    () =>
      resolveRegisteredProjectRoot(
        { pathBase: "repositoryParent" },
        "TestProjects/RobloxToolchainSmoke",
        { projectRootOverride: "relative-project" },
      ),
    /must be an absolute local path/,
  );
  assert.throws(
    () =>
      resolveRegisteredProjectRoot({ pathBase: "repositoryParent" }, explicitProjectRoot, {
        projectRootOverride: explicitProjectRoot,
      }),
    /safe workspace-relative path/,
  );
  for (const candidate of invalidAbsoluteLocalPaths) {
    assert.throws(
      () =>
        resolveRegisteredProjectRoot(
          { pathBase: "repositoryParent" },
          "TestProjects/RobloxToolchainSmoke",
          { projectRootOverride: candidate },
        ),
      /must be an absolute local path/,
    );
  }
});

test("generator check mode detects no authored/generated drift", () => {
  const output = execFileSync(
    process.execPath,
    [path.join(REPO_ROOT, "scripts", "generate-context.mjs"), "--check"],
    {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  assert.match(output, /Verified 9 deterministic context artifacts/);
});
