import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isSafeRelativeWorkspacePath, requireAbsoluteLocalPath } from "./lib/workspace-paths.mjs";

const REPO_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const REPOSITORY_PARENT_PATH_BASE = "repositoryParent";
const GENERATED_DIR = path.join(REPO_ROOT, "docs", "generated");
const CONTEXT_DIR = path.join(REPO_ROOT, "context");
const DOCUMENT_DIR = path.join(REPO_ROOT, "docs", "context");
const SECTION_INDEX_PATH = path.join(CONTEXT_DIR, "context-sections.json");
const GENERATED_FILE_NAMES = Object.freeze([
  "current-capabilities.json",
  "codebase-map.json",
  "provider-evidence.json",
  "error-codes.json",
  "ui-status-catalog.json",
  "test-inventory.json",
  "roblox-api-usage.json",
  "build-inputs.json",
]);
const RBX_ENVIRONMENT_VARIABLES = new Set([
  "RBX_CONTROL_CODEX_EXECUTABLE",
  "RBX_CONTROL_DOCS_CACHE_ROOT",
  "RBX_CONTROL_EVIDENCE_ROOT",
  "RBX_CONTROL_HOST_TEST_SCENARIO",
  "RBX_CONTROL_PROJECT_ROOT",
  "RBX_CONTROL_TOOLS_ROOT",
  "RBX_CONTROL_WORKSPACE_ROOT",
]);
const SKIPPED_DIRECTORIES = new Set([
  ".git",
  "node_modules",
  "target",
  "dist",
  "build",
  "coverage",
  "artifacts",
  "output",
  "logs",
  "tmp",
  "temp",
]);
const TOP_LEVEL_CLASSES = Object.freeze([
  "harness",
  "roblox-platform",
  "game-system",
  "game-entity",
  "project-architecture",
  "code-quality",
  "security",
  "performance",
  "testing",
  "debugging",
  "tooling",
  "packaging",
  "assets",
  "release",
  "documentation",
  "historical",
]);
const DOCUMENTATION_VERIFICATION_STATUSES = Object.freeze([
  "verified-current",
  "verified-with-limitations",
  "needs-review",
  "conflicted",
  "superseded",
  "removed",
  "unavailable",
  "unverified",
  "project-specific",
  "not-applicable",
]);
const CONTEXT_VERIFICATION_STATES = Object.freeze([
  "verified",
  "partial",
  "requires_verification",
  "unknown",
]);
const REQUIRED_REGISTRY_FILES = Object.freeze([
  "context-router.schema.json",
  "context-routes.json",
  "context-entities.json",
  "context-sources.json",
  "context-conflicts.json",
]);
const CURRENT_LIMITATIONS = Object.freeze([
  "Codex thread creation, secure thread resumption, prompt submission, and model turns remain disabled while blocker 0004 is open.",
  "Context planning is read-only and does not authorize project, Studio, Rojo, asset, package, release, or publishing mutation.",
  "Studio process detection does not prove task ownership, selected place, Edit state, or control eligibility.",
  "Rojo process or listener detection does not prove plugin connection or source synchronization.",
  "Studio MCP process detection does not prove a client connection, selected Studio, or a successful read-only probe.",
  "Packaged runtime, installer, portable artifact, signing, and release acceptance remain unavailable until their direct gates pass.",
]);
let cachedGeneratedFrom = null;

function normalizeLf(value) {
  return value.replaceAll("\r\n", "\n");
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function stableJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function toPosix(value) {
  return value.split(path.sep).join("/");
}

function relativeToRepo(value) {
  return toPosix(path.relative(REPO_ROOT, value));
}

async function readText(filePath) {
  return normalizeLf(await readFile(filePath, "utf8"));
}

async function readJson(filePath) {
  return JSON.parse(await readText(filePath));
}

async function ensureGeneratedFrom() {
  if (cachedGeneratedFrom !== null) return cachedGeneratedFrom;
  const generatedPaths = new Set([
    relativeToRepo(SECTION_INDEX_PATH),
    ...GENERATED_FILE_NAMES.map((fileName) => `docs/generated/${fileName}`),
  ]);
  const files = (
    await walkFiles(REPO_ROOT, {
      maximumFiles: 10_000,
      include: (filePath) => !generatedPaths.has(relativeToRepo(filePath)),
    })
  ).sort((left, right) => relativeToRepo(left).localeCompare(relativeToRepo(right)));
  const digest = createHash("sha256");
  let totalBytes = 0;
  for (const filePath of files) {
    const content = await readFile(filePath);
    totalBytes += content.length;
    if (totalBytes > 256 * 1024 * 1024) {
      throw new RangeError("context generation inputs exceed 256 MiB.");
    }
    digest.update(relativeToRepo(filePath));
    digest.update("\0");
    digest.update(content);
    digest.update("\0");
  }
  cachedGeneratedFrom = Object.freeze({
    sourceDigest: digest.digest("hex"),
    algorithm: "sha256-path-content-manifest-v1",
  });
  return cachedGeneratedFrom;
}

function generatedFrom() {
  if (cachedGeneratedFrom === null) {
    throw new Error("context generation provenance was not initialized.");
  }
  return { ...cachedGeneratedFrom };
}

async function pathExists(filePath) {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function walkFiles(root, options = {}) {
  const maximumFiles = options.maximumFiles ?? 20_000;
  const output = [];
  const pending = [root];
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined) break;
    const entries = await readdir(current, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index];
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) pending.push(path.join(current, entry.name));
        continue;
      }
      if (!entry.isFile()) continue;
      const absolute = path.join(current, entry.name);
      if (options.include === undefined || options.include(absolute)) output.push(absolute);
      if (output.length > maximumFiles) {
        throw new Error(`File inventory exceeded the ${maximumFiles} entry bound.`);
      }
    }
  }
  return output.sort((left, right) => left.localeCompare(right));
}

function parseMetadata(line, marker, filePath, lineNumber) {
  const prefix = `<!-- ${marker} `;
  if (!line.startsWith(prefix) || !line.endsWith(" -->")) return null;
  try {
    return JSON.parse(line.slice(prefix.length, -4));
  } catch (error) {
    throw new Error(
      `${relativeToRepo(filePath)}:${lineNumber} contains invalid ${marker} JSON: ${error.message}`,
    );
  }
}

async function parseContextDocument(filePath) {
  const content = await readText(filePath);
  const lines = content.split("\n");
  const metadataLine = lines.findIndex((line) => line.startsWith("<!-- context-document "));
  if (metadataLine < 0) {
    throw new Error(`${relativeToRepo(filePath)} is missing context-document metadata.`);
  }
  const metadata = parseMetadata(
    lines[metadataLine],
    "context-document",
    filePath,
    metadataLine + 1,
  );
  const markers = [];
  for (let index = 0; index < lines.length; index += 1) {
    const sectionMetadata = parseMetadata(lines[index], "context-section", filePath, index + 1);
    if (sectionMetadata === null) continue;
    let headingIndex = index + 1;
    while (headingIndex < lines.length && lines[headingIndex].trim() === "") headingIndex += 1;
    if (headingIndex >= lines.length || !/^#{2,6}\s+/.test(lines[headingIndex])) {
      throw new Error(
        `${relativeToRepo(filePath)}:${index + 1} section metadata is not followed by a heading.`,
      );
    }
    markers.push({ markerIndex: index, headingIndex, metadata: sectionMetadata });
  }
  const sections = markers.map((marker, index) => {
    const next = markers[index + 1];
    const endIndex = next === undefined ? lines.length - 1 : next.markerIndex - 1;
    const sectionLines = lines.slice(marker.headingIndex, endIndex + 1);
    const sectionContent = sectionLines.join("\n");
    const prefix =
      marker.headingIndex === 0 ? "" : `${lines.slice(0, marker.headingIndex).join("\n")}\n`;
    const byteStart = Buffer.byteLength(prefix, "utf8");
    const byteEnd = byteStart + Buffer.byteLength(sectionContent, "utf8");
    return {
      documentId: metadata.id,
      sectionId: marker.metadata.id,
      heading: lines[marker.headingIndex].replace(/^#{2,6}\s+/, "").trim(),
      file: relativeToRepo(filePath),
      lineStart: marker.headingIndex + 1,
      lineEnd: endIndex + 1,
      byteStart,
      byteEnd,
      contentHash: sha256(sectionContent),
      aliases: marker.metadata.aliases ?? [],
      relatedRoutes: marker.metadata.routes ?? [],
    };
  });
  return {
    document: {
      id: metadata.id,
      title: metadata.title,
      file: relativeToRepo(filePath),
      scope: metadata.scope,
      status: metadata.status,
      aliases: metadata.aliases ?? [],
      routes: metadata.routes ?? [],
      contentHash: sha256(content),
    },
    sections,
  };
}

async function buildSectionIndex() {
  await ensureGeneratedFrom();
  const files = await walkFiles(DOCUMENT_DIR, {
    maximumFiles: 128,
    include: (filePath) => filePath.endsWith(".md"),
  });
  const parsed = await Promise.all(files.map((filePath) => parseContextDocument(filePath)));
  const documents = parsed
    .map((entry) => entry.document)
    .sort((left, right) => left.id.localeCompare(right.id));
  const sections = parsed
    .flatMap((entry) => entry.sections)
    .sort((left, right) => {
      const documentOrder = left.documentId.localeCompare(right.documentId);
      return documentOrder === 0 ? left.sectionId.localeCompare(right.sectionId) : documentOrder;
    });
  return {
    version: 1,
    generatedFrom: generatedFrom(),
    documents,
    sections,
  };
}

function requireArray(value, label, errors) {
  if (!Array.isArray(value)) errors.push(`${label} must be an array.`);
}

function requireString(value, label, errors) {
  if (typeof value !== "string" || value.length === 0) {
    errors.push(`${label} must be a non-empty string.`);
  }
}

function uniqueValues(values, label, errors) {
  if (!Array.isArray(values)) return;
  const seen = new Set();
  for (const value of values) {
    if (seen.has(value)) errors.push(`${label} contains duplicate ${JSON.stringify(value)}.`);
    seen.add(value);
  }
}

function isAllowedOfficialUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return false;
  if (url.hostname === "create.roblox.com") return true;
  if (url.hostname === "luau.org") return true;
  if (url.hostname !== "github.com") return false;
  return (
    url.pathname === "/Roblox" ||
    url.pathname.startsWith("/Roblox/") ||
    url.pathname === "/luau-lang" ||
    url.pathname.startsWith("/luau-lang/")
  );
}

function validateRegistries(registries, sectionIndex) {
  const errors = [];
  const { routes, entities, sources, conflicts, schema } = registries;
  if (routes.version !== 1) errors.push("context-routes.json version must be 1.");
  if (entities.version !== 1) errors.push("context-entities.json version must be 1.");
  if (sources.version !== 1) errors.push("context-sources.json version must be 1.");
  if (conflicts.version !== 1) errors.push("context-conflicts.json version must be 1.");
  if (schema.$schema !== "https://json-schema.org/draft/2020-12/schema") {
    errors.push("context-router.schema.json must use JSON Schema draft 2020-12.");
  }
  requireArray(routes.routes, "routes", errors);
  requireArray(entities.entities, "entities", errors);
  requireArray(entities.entityTypes, "entityTypes", errors);
  requireArray(sources.sources, "sources", errors);
  requireArray(conflicts.conflicts, "conflicts", errors);

  const limitFields = [
    ["maxQuestionBytes", 1_024],
    ["maxSelectedRoutes", 8],
    ["maxSelectedEntities", 4],
    ["maxSelectedDocuments", 8],
    ["maxSelectedSections", 12],
    ["codeSearchResults", 12],
    ["testSearchResults", 12],
    ["officialSourceExcerpts", 5],
    ["maxConflicts", 8],
    ["maxUnknowns", 8],
    ["maxPlanBytes", 65_536],
    ["routerDocuments", 1],
    ["sourceOfTruthDocuments", 1],
    ["requiredDomainDocuments", 3],
    ["entityDocuments", 2],
    ["optionalProjectDocuments", 2],
  ];
  for (const [name, expected] of limitFields) {
    if (routes.limits?.[name] !== expected) {
      errors.push(`routes.limits.${name} must equal ${expected}.`);
    }
  }

  const routeIds = new Set();
  const routeScopes = new Set();
  for (const [index, route] of (routes.routes ?? []).entries()) {
    const label = `routes[${index}]`;
    requireString(route.id, `${label}.id`, errors);
    requireString(route.title, `${label}.title`, errors);
    for (const field of [
      "aliases",
      "keywords",
      "questionTypes",
      "requiredDocuments",
      "optionalDocuments",
      "requiredSections",
      "optionalSections",
      "codeSearchHints",
      "testSearchHints",
      "entityTypes",
      "officialSourceAreas",
    ]) {
      requireArray(route[field], `${label}.${field}`, errors);
      uniqueValues(route[field], `${label}.${field}`, errors);
    }
    if (routeIds.has(route.id)) errors.push(`Duplicate route id ${route.id}.`);
    routeIds.add(route.id);
    routeScopes.add(route.scope);
    if (!TOP_LEVEL_CLASSES.includes(route.scope)) {
      errors.push(`${label}.scope is unsupported: ${route.scope}.`);
    }
    if (!Number.isInteger(route.maxDocuments) || route.maxDocuments < 1 || route.maxDocuments > 8) {
      errors.push(`${label}.maxDocuments is outside 1..8.`);
    }
    if (
      !Number.isInteger(route.maxSourceSnippets) ||
      route.maxSourceSnippets < 0 ||
      route.maxSourceSnippets > 5
    ) {
      errors.push(`${label}.maxSourceSnippets is outside 0..5.`);
    }
  }
  for (const scope of TOP_LEVEL_CLASSES) {
    if (!routeScopes.has(scope)) errors.push(`No route covers top-level class ${scope}.`);
  }

  uniqueValues(entities.entityTypes, "entityTypes", errors);
  if (
    entities.entityTypeRoutes === null ||
    typeof entities.entityTypeRoutes !== "object" ||
    Array.isArray(entities.entityTypeRoutes)
  ) {
    errors.push("entityTypeRoutes must be an object.");
  } else {
    const routedTypes = Object.keys(entities.entityTypeRoutes).sort();
    const declaredTypes = [...entities.entityTypes].sort();
    if (JSON.stringify(routedTypes) !== JSON.stringify(declaredTypes)) {
      errors.push("entityTypeRoutes must map every declared entity type exactly once.");
    }
    for (const [entityType, routeId] of Object.entries(entities.entityTypeRoutes)) {
      if (!routeIds.has(routeId)) {
        errors.push(`entityTypeRoutes.${entityType} references missing route ${routeId}.`);
      }
    }
  }
  for (const [index, entity] of (entities.entities ?? []).entries()) {
    const label = `entities[${index}]`;
    requireString(entity.entityType, `${label}.entityType`, errors);
    requireString(entity.id, `${label}.id`, errors);
    requireString(entity.displayName, `${label}.displayName`, errors);
    if (entity.status === "confirmed" && (entity.sourcePaths?.length ?? 0) === 0) {
      errors.push(`${label} is confirmed without a source path.`);
    }
    if (!entities.entityTypes.includes(entity.entityType)) {
      errors.push(`${label}.entityType is not in entityTypes.`);
    }
  }

  const sourceIds = new Set();
  for (const [index, source] of (sources.sources ?? []).entries()) {
    const label = `sources[${index}]`;
    requireString(source.id, `${label}.id`, errors);
    if (sourceIds.has(source.id)) errors.push(`Duplicate source id ${source.id}.`);
    sourceIds.add(source.id);
    if (!isAllowedOfficialUrl(source.canonicalUrl)) {
      errors.push(`${label}.canonicalUrl is outside the official allowlist.`);
    }
    if (new URL(source.canonicalUrl).hostname !== source.allowedHost) {
      errors.push(`${label}.allowedHost does not match canonicalUrl.`);
    }
    if (!DOCUMENTATION_VERIFICATION_STATUSES.includes(source.verificationStatus)) {
      errors.push(`${label}.verificationStatus is outside the canonical vocabulary.`);
    }
  }

  if (sectionIndex !== undefined) {
    const documentIds = new Set(sectionIndex.documents.map((document) => document.id));
    uniqueValues([...documentIds], "sectionIndex.documents", errors);
    const sectionRefs = new Set(
      sectionIndex.sections.map((section) => `${section.documentId}#${section.sectionId}`),
    );
    for (const route of routes.routes ?? []) {
      for (const documentId of [...route.requiredDocuments, ...route.optionalDocuments]) {
        if (!documentIds.has(documentId)) {
          errors.push(`Route ${route.id} references missing document ${documentId}.`);
        }
      }
      for (const sectionRef of [...route.requiredSections, ...route.optionalSections]) {
        if (!sectionRefs.has(sectionRef)) {
          errors.push(`Route ${route.id} references missing section ${sectionRef}.`);
        }
      }
    }
  }

  return errors;
}

async function loadRegistries() {
  const [schema, routes, entities, sources, conflicts] = await Promise.all(
    REQUIRED_REGISTRY_FILES.map((fileName) => readJson(path.join(CONTEXT_DIR, fileName))),
  );
  return { schema, routes, entities, sources, conflicts };
}

function protocolVersionSort(left, right) {
  return left.localeCompare(right, undefined, { numeric: true });
}

async function loadProtocolInventory() {
  const protocolFiles = await walkFiles(path.join(REPO_ROOT, "protocol"), {
    maximumFiles: 128,
    include: (filePath) => /rbx-control-host-v[^/\\]+\.schema\.json$/.test(filePath),
  });
  const schemas = [];
  for (const filePath of protocolFiles) {
    const schema = await readJson(filePath);
    const version = schema.properties?.protocolVersion?.const;
    if (typeof version !== "string") continue;
    schemas.push({
      version,
      file: relativeToRepo(filePath),
      methods: schema.properties?.methods?.const ?? [],
      notifications: schema.properties?.notifications?.const ?? [],
      definitions: schema.$defs ?? {},
    });
  }
  schemas.sort((left, right) => protocolVersionSort(left.version, right.version));
  const supervisor = await readText(path.join(REPO_ROOT, "src", "control-host-supervisor.js"));
  const activeMatch = supervisor.match(/CONTROL_HOST_PROTOCOL_VERSION\s*=\s*["']([^"']+)["']/);
  const activeVersion = activeMatch?.[1] ?? schemas.at(-1)?.version ?? "unknown";
  const active = schemas.find((schema) => schema.version === activeVersion) ?? schemas.at(-1);
  return { activeVersion, active, schemas };
}

async function listRepositoryFiles() {
  return walkFiles(REPO_ROOT, {
    maximumFiles: 10_000,
    include: (filePath) => !filePath.includes(`${path.sep}.git${path.sep}`),
  });
}

async function buildCurrentCapabilities(protocolInventory) {
  const contextMethods =
    protocolInventory.active?.methods.filter((method) => method.startsWith("context/")) ?? [];
  const preload = await readText(path.join(REPO_ROOT, "src", "control-preload-api.cjs"));
  return {
    generatedFrom: generatedFrom(),
    hostProtocolVersion: protocolInventory.activeVersion,
    hostProtocolSchemas: protocolInventory.schemas.map(({ version, file }) => ({ version, file })),
    readOnlyHostStatus: "implemented",
    contextRouting: {
      registries: "implemented",
      sectionIndex: "implemented",
      hostOperations:
        contextMethods.length > 0
          ? { status: "implemented", methods: contextMethods }
          : {
              status: "unavailable",
              methods: [],
            },
      rendererPreview: preload.includes("previewContext") ? "implemented" : "unavailable",
    },
    mutationSupport: "unavailable",
    codexPromptSupport: "disabled_blocker_0004",
    studioReadOnlySupport: "observation_only_not_connection_gate",
    studioMutationSupport: "unavailable",
    rojoObservationSupport: "implemented_without_sync_proof",
    rojoControlSupport: "unavailable",
    playTestingSupport: "unavailable",
    packagingAcceptance: "pending",
    publishingSupport: "unavailable",
  };
}

function extractFrozenObjectKeys(source, name) {
  const expression = new RegExp(`${name}\\s*=\\s*Object\\.freeze\\(\\{([\\s\\S]*?)\\}\\)`);
  const match = source.match(expression);
  if (match === null) return [];
  return [...match[1].matchAll(/^\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*:/gm)].map((entry) => entry[1]);
}

async function buildCodebaseMap(files, protocolInventory) {
  const packageJson = await readJson(path.join(REPO_ROOT, "package.json"));
  const controlContract = await readText(
    path.join(REPO_ROOT, "src", "control-desktop-contract.cjs"),
  );
  const codexContract = await readText(path.join(REPO_ROOT, "src", "codex-desktop-contract.cjs"));
  const sourceTexts = await Promise.all(
    files
      .filter((filePath) => /\.(?:js|cjs|mjs|rs|ts|tsx)$/.test(filePath))
      .map(async (filePath) => ({
        file: relativeToRepo(filePath),
        text: await readText(filePath),
      })),
  );
  const sqliteTables = [];
  for (const entry of sourceTexts) {
    for (const match of entry.text.matchAll(
      /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["'`]?([A-Za-z0-9_]+)/gi,
    )) {
      sqliteTables.push({ table: match[1], source: entry.file });
    }
  }
  return {
    generatedFrom: generatedFrom(),
    rustCrates: files
      .filter((filePath) => /crates[/\\][^/\\]+[/\\]Cargo\.toml$/.test(filePath))
      .map((filePath) => toPosix(path.dirname(relativeToRepo(filePath)))),
    javascriptModules: files
      .filter((filePath) => /^src[/\\].*\.(?:js|cjs|mjs)$/.test(relativeToRepo(filePath)))
      .map(relativeToRepo),
    typescriptModules: files
      .filter((filePath) => /^apps[/\\].*\.(?:ts|tsx)$/.test(relativeToRepo(filePath)))
      .map(relativeToRepo),
    electronEntryPoints: [packageJson.main, "src/preload.cjs", "apps/desktop/renderer/main.tsx"],
    preloadOperations: {
      control: extractFrozenObjectKeys(controlContract, "CHANNELS").filter(
        (operation) => operation !== "snapshot",
      ),
      codex: extractFrozenObjectKeys(codexContract, "CHANNELS").filter(
        (operation) => operation !== "snapshot",
      ),
    },
    ipcHandlers: [
      { owner: "control", source: "src/control-ipc.js" },
      { owner: "codex", source: "src/codex-ipc.js" },
    ],
    protocol: {
      activeVersion: protocolInventory.activeVersion,
      methods: protocolInventory.active?.methods ?? [],
      notifications: protocolInventory.active?.notifications ?? [],
    },
    providerImplementations: [
      { id: "project", source: "crates/control-cli/src/host/providers.rs" },
      { id: "toolchain", source: "crates/control-cli/src/host/providers.rs" },
      { id: "studio", source: "crates/control-cli/src/host/providers.rs" },
      { id: "rojo", source: "crates/control-cli/src/host/providers.rs" },
      { id: "studioMcp", source: "crates/control-cli/src/host/providers.rs" },
      ...(files.some((filePath) =>
        relativeToRepo(filePath).startsWith("crates/control-cli/src/host/context/"),
      )
        ? [{ id: "context", source: "crates/control-cli/src/host/context" }]
        : []),
    ],
    rendererPages: files
      .filter((filePath) => /apps[/\\]desktop[/\\]renderer[/\\].+Page\.tsx$/.test(filePath))
      .map(relativeToRepo),
    sqliteTables: sqliteTables.sort((left, right) => left.table.localeCompare(right.table)),
    childProcesses: [
      {
        owner: "Electron main host supervisor",
        identity: "resolved roblox-control executable",
        arguments: ["host", "--stdio"],
        source: "src/control-host-supervisor.js",
      },
      {
        owner: "Electron main Codex inspection controller",
        identity: "reviewed Codex executable",
        arguments: ["app-server", "--listen", "stdio://"],
        source: "src/codex-app-server.js",
      },
      {
        owner: "Rust bounded provider probes",
        identity: "lockfile-selected tool executable",
        arguments: ["version/help probes only"],
        source: "crates/control-cli/src/bounded_process.rs",
      },
    ],
    tests: files
      .filter((filePath) => {
        const relative = relativeToRepo(filePath);
        return (
          relative.startsWith("test/") ||
          relative.includes("/tests/") ||
          /\.test\.(?:js|ts|tsx)$/.test(relative)
        );
      })
      .map(relativeToRepo),
    packagingInputs: {
      files: packageJson.build?.files ?? [],
      extraResources: packageJson.build?.extraResources ?? [],
    },
  };
}

function buildProviderEvidence() {
  const common = {
    evidenceLevels: ["verified", "observed", "inferred", "unknown"],
    availability: ["ready", "degraded", "unavailable", "unknown"],
    source: "crates/control-cli/src/host/providers.rs",
    tests: ["crates/control-cli/tests/host_contract.rs"],
  };
  return {
    generatedFrom: generatedFrom(),
    aggregationRule:
      "Providers remain separate; presence does not imply ownership, selection, synchronization, or control eligibility.",
    providers: [
      {
        id: "project",
        proves: [
          "reviewed configuration presence",
          "root-contained source availability",
          "source fingerprint state",
          "build artifact presence",
          "validation state",
        ],
        doesNotProve: ["selected Studio", "Rojo synchronization", "production readiness"],
        ...common,
      },
      {
        id: "toolchain",
        proves: ["locked path/version/hash/signature observations for six primary tools"],
        doesNotProve: ["tool correctness for every project", "installation authorization"],
        ...common,
      },
      {
        id: "studio",
        proves: ["bounded process candidate observation"],
        doesNotProve: [
          "task ownership",
          "place identity",
          "Edit or Play state",
          "project match",
          "control eligibility",
        ],
        ...common,
      },
      {
        id: "rojo",
        proves: [
          "bounded process, version, listener, and project-match observations when available",
        ],
        doesNotProve: ["plugin connection", "source synchronization"],
        ...common,
      },
      {
        id: "studioMcp",
        proves: ["bounded executable/process observations when available"],
        doesNotProve: [
          "client connection",
          "selected Studio",
          "read-only probe",
          "mutation authority",
        ],
        ...common,
      },
    ],
  };
}

async function buildErrorCodes(files) {
  const records = new Map();
  const candidates = files.filter((filePath) =>
    /^(?:src|crates|protocol)[/\\]/.test(relativeToRepo(filePath)),
  );
  for (const filePath of candidates) {
    if (!/\.(?:js|cjs|mjs|rs|json|ts|tsx)$/.test(filePath)) continue;
    const content = await readText(filePath);
    for (const match of content.matchAll(/\bRBX_[A-Z0-9_]{3,64}\b/g)) {
      const code = match[0];
      if (RBX_ENVIRONMENT_VARIABLES.has(code)) continue;
      if (!records.has(code)) records.set(code, new Set());
      records.get(code).add(relativeToRepo(filePath));
    }
  }
  return {
    generatedFrom: generatedFrom(),
    note: "Static source inventory; a listed token is not proof that every path was exercised.",
    codes: [...records.entries()]
      .map(([code, sourceFiles]) => ({
        code,
        sourceFiles: [...sourceFiles].sort(),
      }))
      .sort((left, right) => left.code.localeCompare(right.code)),
  };
}

function enumAt(definitions, name, fallback) {
  const value = definitions?.[name]?.enum;
  return Array.isArray(value) ? value : fallback;
}

function buildUiStatusCatalog(protocolInventory) {
  const definitions = protocolInventory.active?.definitions ?? {};
  return {
    generatedFrom: generatedFrom(),
    availability: enumAt(definitions, "availability", [
      "ready",
      "degraded",
      "unavailable",
      "unknown",
    ]),
    evidence: enumAt(definitions, "evidenceLevel", ["verified", "observed", "inferred", "unknown"]),
    ownership: enumAt(definitions, "ownershipClass", [
      "appOwned",
      "phaseOwned",
      "previousTaskOwned",
      "userOwned",
      "unknown",
    ]),
    refreshStates: ["Queued", "Acquiring", "Running", "Cancelling", "Completed"],
    refreshOutcomes: ["Succeeded", "Failed", "Cancelled", "TimedOut", "Rejected"],
    documentationVerification: [
      "verified-current",
      "verified-with-limitations",
      "needs-review",
      "conflicted",
      "superseded",
      "removed",
      "unavailable",
      "unverified",
      "project-specific",
      "not-applicable",
    ],
    rules: [
      "Use text and icons in addition to color.",
      "Unknown, unavailable, degraded, and ready are distinct.",
      "Missing validation never displays as passed.",
      "Process presence never implies ownership, connection, synchronization, or control eligibility.",
    ],
  };
}

async function buildTestInventory(files) {
  const entries = files
    .filter((filePath) => {
      const relative = relativeToRepo(filePath);
      return (
        /^test[/\\].+\.test\.js$/.test(relative) ||
        /apps[/\\]desktop[/\\]renderer[/\\].+\.test\.(?:ts|tsx)$/.test(relative) ||
        /crates[/\\].+[/\\]tests[/\\].+\.rs$/.test(relative) ||
        /scripts[/\\]smoke-.+\.(?:mjs|js)$/.test(relative)
      );
    })
    .map((filePath) => {
      const relative = relativeToRepo(filePath);
      let kind = "node";
      if (relative.endsWith(".rs")) kind = "rust-integration";
      else if (relative.includes("apps/desktop/renderer")) kind = "renderer";
      else if (relative.startsWith("scripts/smoke-")) kind = "electron-smoke";
      return { file: relative, kind };
    })
    .sort((left, right) => left.file.localeCompare(right.file));
  return {
    generatedFrom: generatedFrom(),
    resultClaim: "inventory_only",
    entries,
    counts: entries.reduce((counts, entry) => {
      counts[entry.kind] = (counts[entry.kind] ?? 0) + 1;
      return counts;
    }, {}),
  };
}

function projectEnvironment(relative) {
  if (relative.includes("/client/") || relative.includes(".client.")) return "client";
  if (relative.includes("/server/") || relative.includes(".server.")) return "server";
  if (relative.startsWith("tests/")) return "test";
  if (relative.includes("/shared/")) return "shared";
  return "unknown";
}

function resolveProjectDirectory(projectRoot, relativeDirectory) {
  if (
    typeof relativeDirectory !== "string" ||
    relativeDirectory.trim() === "" ||
    path.isAbsolute(relativeDirectory)
  ) {
    throw new TypeError("project sourceDirectory must be a non-empty relative path.");
  }
  const resolvedRoot = path.resolve(projectRoot);
  const resolvedDirectory = path.resolve(resolvedRoot, relativeDirectory);
  const relative = path.relative(resolvedRoot, resolvedDirectory);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new TypeError("project sourceDirectory must remain beneath the project root.");
  }
  return resolvedDirectory;
}

const ROBLOX_SYMBOL_PATTERNS = Object.freeze([
  ["DataModel.GetService", /\bgame\s*:\s*GetService\s*\(/],
  ["Instance.WaitForChild", /:\s*WaitForChild\s*\(/],
  ["Instance.GetFullName", /:\s*GetFullName\s*\(/],
  ["Instance.GetAttribute", /:\s*GetAttribute\s*\(/],
  ["Instance.SetAttribute", /:\s*SetAttribute\s*\(/],
  ["task.wait", /\btask\.wait\s*\(/],
  ["os.clock", /\bos\.clock\s*\(/],
  ["debug.traceback", /\bdebug\.traceback\b/],
  ["require", /\brequire\s*\(/],
  ["error", /\berror\s*\(/],
  ["warn", /\bwarn\s*\(/],
  ["print", /\bprint\s*\(/],
  ["xpcall", /\bxpcall\s*\(/],
  ["type", /\btype\s*\(/],
  ["tostring", /\btostring\s*\(/],
  ["assert", /\bassert\s*\(/],
]);

export function resolveRegisteredProjectRoot(registry, configuredRoot, options = {}) {
  if (typeof configuredRoot !== "string" || configuredRoot.trim() === "") return null;
  if (registry.pathBase !== REPOSITORY_PARENT_PATH_BASE) {
    throw new TypeError("relative project roots require pathBase repositoryParent.");
  }
  if (!isSafeRelativeWorkspacePath(configuredRoot)) {
    throw new TypeError("project root must be a safe workspace-relative path.");
  }

  const projectOverride = options.projectRootOverride ?? process.env.RBX_CONTROL_PROJECT_ROOT ?? "";
  if (projectOverride.trim() !== "") {
    return requireAbsoluteLocalPath(projectOverride, "RBX_CONTROL_PROJECT_ROOT");
  }
  const workspaceOverride =
    options.workspaceRootOverride ?? process.env.RBX_CONTROL_WORKSPACE_ROOT ?? "";
  const workspaceRoot =
    workspaceOverride.trim() !== ""
      ? requireAbsoluteLocalPath(workspaceOverride, "RBX_CONTROL_WORKSPACE_ROOT")
      : path.resolve(REPO_ROOT, "..");
  return path.resolve(workspaceRoot, configuredRoot);
}

export async function buildRobloxApiUsage(options = {}) {
  await ensureGeneratedFrom();
  const registryPath = path.join(REPO_ROOT, "config", "rbx-control-projects.json");
  if (options.registryOverride === undefined && !(await pathExists(registryPath))) {
    return {
      generatedFrom: generatedFrom(),
      projects: [],
      symbols: [],
      limitations: ["No project registry was available."],
    };
  }
  const registry = options.registryOverride ?? (await readJson(registryPath));
  const projects = Array.isArray(registry.projects) ? registry.projects : [];
  const symbolRecords = new Map();
  const projectRecords = [];
  for (const project of projects.slice(0, 8)) {
    const stableId = project.stableId;
    if (
      typeof stableId !== "string" ||
      stableId.length === 0 ||
      stableId.length > 64 ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(stableId)
    ) {
      throw new TypeError("project stableId must be a bounded lowercase hyphenated identifier.");
    }
    const displayName =
      typeof project.displayName === "string" && project.displayName.trim() !== ""
        ? project.displayName
        : stableId;
    const root = resolveRegisteredProjectRoot(registry, project.root, {
      projectRootOverride: options.projectRootOverride,
      workspaceRootOverride: options.workspaceRootOverride,
    });
    if (root === null || !(await pathExists(root))) {
      projectRecords.push({
        id: stableId,
        displayName,
        status: "unavailable",
        sourceFilesScanned: 0,
      });
      continue;
    }
    const resolvedRoot = path.resolve(root);
    const canonicalRoot = await realpath(resolvedRoot);
    const sourceRoots = [
      resolveProjectDirectory(resolvedRoot, project.sourceDirectory),
      resolveProjectDirectory(resolvedRoot, "tests"),
      resolveProjectDirectory(resolvedRoot, "generated"),
    ];
    const projectFileSet = new Set();
    for (const sourceRoot of sourceRoots) {
      if (!(await pathExists(sourceRoot))) continue;
      const canonicalSourceRoot = await realpath(sourceRoot);
      const canonicalRelative = path.relative(canonicalRoot, canonicalSourceRoot);
      if (
        canonicalRelative === ".." ||
        canonicalRelative.startsWith(`..${path.sep}`) ||
        path.isAbsolute(canonicalRelative)
      ) {
        throw new TypeError(
          "project source roots must remain canonically beneath the project root.",
        );
      }
      for (const filePath of await walkFiles(canonicalSourceRoot, {
        maximumFiles: 512,
        include: (candidate) => candidate.endsWith(".luau") || candidate.endsWith(".lua"),
      })) {
        projectFileSet.add(filePath);
      }
    }
    const projectFiles = [...projectFileSet].sort((left, right) => left.localeCompare(right));
    for (const filePath of projectFiles) {
      const content = await readText(filePath);
      const relative = toPosix(path.relative(canonicalRoot, filePath));
      const publicPath = `project://${stableId}/${relative}`;
      for (const [symbol, pattern] of ROBLOX_SYMBOL_PATTERNS) {
        if (!pattern.test(content)) continue;
        if (!symbolRecords.has(symbol)) {
          symbolRecords.set(symbol, { sourceFiles: new Set(), environments: new Set() });
        }
        symbolRecords.get(symbol).sourceFiles.add(publicPath);
        symbolRecords.get(symbol).environments.add(projectEnvironment(relative));
      }
      for (const match of content.matchAll(
        /\bgame\s*:\s*GetService\s*\(\s*["']([A-Za-z0-9_]+)["']\s*\)/g,
      )) {
        const symbol = match[1];
        if (!symbolRecords.has(symbol)) {
          symbolRecords.set(symbol, { sourceFiles: new Set(), environments: new Set() });
        }
        symbolRecords.get(symbol).sourceFiles.add(publicPath);
        symbolRecords.get(symbol).environments.add(projectEnvironment(relative));
      }
    }
    projectRecords.push({
      id: stableId,
      displayName,
      status: "scanned_authored_luau",
      sourceFilesScanned: projectFiles.length,
    });
  }
  return {
    generatedFrom: generatedFrom(),
    projects: projectRecords,
    symbols: [...symbolRecords.entries()]
      .map(([symbol, record]) => {
        const engineSymbol =
          symbol.includes("Instance.") ||
          symbol === "DataModel.GetService" ||
          /^[A-Z]/.test(symbol);
        return {
          symbol,
          environment: [...record.environments].sort(),
          sourceFiles: [...record.sourceFiles].sort(),
          officialSourceId: engineSymbol ? "roblox.engine.api.agent-index" : "luau.docs.home",
          status: "unknown",
          deprecatedState: "unknown",
          yieldBehavior: "TODO: Verify",
          security: "TODO: Verify",
          threadSafety: "TODO: Verify",
          replicationNotes: "TODO: Verify when material",
          knownLimitations: [
            "Static authored-source match only; exact current member/global documentation has not been reviewed by this generator.",
          ],
          lastVerifiedTime: null,
        };
      })
      .sort((left, right) => left.symbol.localeCompare(right.symbol)),
    limitations: [
      "The inventory covers bounded authored Luau under each configured source directory plus explicit tests and generated directories.",
      "Dynamic member access, package internals, and APIs hidden behind wrappers require project-specific review.",
      "No lifecycle, deprecation, security, yielding, thread-safety, or replication claim is verified by static matching.",
    ],
  };
}

async function buildInputs() {
  const packageJson = await readJson(path.join(REPO_ROOT, "package.json"));
  const cargo = await readText(path.join(REPO_ROOT, "Cargo.toml"));
  return {
    generatedFrom: generatedFrom(),
    desktop: {
      productName: packageJson.build?.productName ?? null,
      applicationFiles: packageJson.build?.files ?? [],
      extraResources: packageJson.build?.extraResources ?? [],
      targets: {
        windows: packageJson.build?.win?.target ?? [],
        mac: packageJson.build?.mac?.target ?? [],
        linux: packageJson.build?.linux?.target ?? [],
      },
      acceptance: "pending",
    },
    rust: {
      workspaceManifest: "Cargo.toml",
      lockfile: "Cargo.lock",
      crates: [...cargo.matchAll(/"([^"]*crates\/[^"]+)"/g)].map((match) => match[1]),
      releaseBinary: "target/release/roblox-control",
    },
    context: {
      authoredInputs: ["context/*.json", "docs/context/**/*.md"],
      generatedInputs: ["context/context-sections.json", "docs/generated/*.json"],
      checkCommand: "node scripts/generate-context.mjs --check",
    },
    excludedRuntimeClasses: [
      "credentials",
      "authentication state",
      "browser data",
      "runtime databases",
      "logs",
      "private screenshots",
      "portable tool archives",
      "local project caches",
    ],
  };
}

async function buildGeneratedArtifacts() {
  const protocolInventory = await loadProtocolInventory();
  const files = await listRepositoryFiles();
  const currentCapabilities = await buildCurrentCapabilities(protocolInventory);
  return {
    "current-capabilities.json": currentCapabilities,
    "codebase-map.json": await buildCodebaseMap(files, protocolInventory),
    "provider-evidence.json": buildProviderEvidence(),
    "error-codes.json": await buildErrorCodes(files),
    "ui-status-catalog.json": buildUiStatusCatalog(protocolInventory),
    "test-inventory.json": await buildTestInventory(files),
    "roblox-api-usage.json": await buildRobloxApiUsage(),
    "build-inputs.json": await buildInputs(),
  };
}

function normalizeQuestion(value) {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("en-US")
    .replace(/[^a-z0-9.-]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function classifyQuestionType(normalized) {
  if (/\b(?:why|diagnos|debug|broken|failing|failure|leak|bounc)/.test(normalized)) {
    return "debugging";
  }
  if (/\b(?:test|tests|testing|validated|verify coverage|cover the)/.test(normalized)) {
    return "testing";
  }
  if (/\b(?:deprecated|review|audit|safe|security)/.test(normalized)) return "review";
  if (/\b(?:document|documentation|context|explain)/.test(normalized)) {
    return "documentation";
  }
  return "implementation";
}

function scoreRoute(route, normalized, entityTypeRouteIds, exactEntityRequested = false) {
  let best = null;
  for (const phrase of [...route.keywords, ...route.aliases]) {
    const normalizedPhrase = normalizeQuestion(phrase);
    if (normalizedPhrase === "" || !` ${normalized} `.includes(` ${normalizedPhrase} `)) {
      continue;
    }
    const words = normalizedPhrase.split(" ").length;
    const score = 10 + words * 4 + Math.min(normalizedPhrase.length, 40) / 40;
    if (best === null || score > best.score) best = { score, phrase };
  }
  if (` ${normalized} `.includes(` ${normalizeQuestion(route.id)} `)) {
    const score = 30;
    if (best === null || score > best.score) best = { score, phrase: route.id };
  }
  if (best === null && entityTypeRouteIds.has(route.id)) {
    best = { score: 20, phrase: "registered entity system route" };
  }
  if (best === null && exactEntityRequested && route.id === "game-entity.exact") {
    best = { score: 10, phrase: "registered exact entity type" };
  }
  return best;
}

function selectSourceIds(areas) {
  const selected = [];
  const add = (id) => {
    if (!selected.includes(id)) selected.push(id);
  };
  for (const area of areas) {
    if (area === "luau") {
      add("luau.docs.home");
      add("luau.repository");
    } else if (area === "engine-api") {
      add("roblox.engine.api.agent-index");
    } else if (area === "deprecations") {
      add("roblox.engine.deprecated.inventory");
      add("roblox.engine.api.agent-index");
    } else if (area === "open-cloud") {
      add("roblox.open-cloud.agent-index");
    } else if (area === "release-notes") {
      add("roblox.release-notes.index");
    } else {
      add("roblox.creator.docs.agent-index");
    }
  }
  return selected;
}

export function sourceVerificationState(status) {
  switch (status) {
    case "verified-current":
      return "verified";
    case "verified-with-limitations":
      return "partial";
    case "needs-review":
    case "conflicted":
    case "superseded":
    case "removed":
    case "unavailable":
    case "unverified":
    case "project-specific":
      return "requires_verification";
    case "not-applicable":
      return "unknown";
    default:
      throw new TypeError("verification status is outside the canonical vocabulary.");
  }
}

function pushUniqueSelection(target, seen, value, limit) {
  let key;
  if (typeof value === "string") key = value;
  else if (typeof value.id === "string") key = `id:${value.id}`;
  else if (typeof value.documentId === "string" && typeof value.sectionId === "string") {
    key = `section:${value.documentId}#${value.sectionId}`;
  } else if (typeof value.query === "string") key = `query:${value.query}`;
  else key = JSON.stringify(value);
  if (seen.has(key)) return "duplicate";
  if (target.length >= limit) return "limit";
  seen.add(key);
  target.push(value);
  return "added";
}

function selectConfirmedEntityAliases(registries, normalized, requestedEntityTypes) {
  const matchesByAlias = new Map();
  const entityQuestion = normalized.replace(/[.-]+/g, " ").trim().replace(/\s+/g, " ");
  for (const entity of registries.entities.entities) {
    if (entity.status !== "confirmed") continue;
    if (
      requestedEntityTypes.length > 0 &&
      !requestedEntityTypes.includes("entity") &&
      !requestedEntityTypes.includes(entity.entityType)
    ) {
      continue;
    }
    const matched = [entity.id, entity.displayName, ...entity.aliases]
      .map((name) => normalizeQuestion(name).replace(/[.-]+/g, " ").trim().replace(/\s+/g, " "))
      .filter((name) => name !== "" && ` ${entityQuestion} `.includes(` ${name} `))
      .sort((left, right) => right.length - left.length || left.localeCompare(right))[0];
    if (matched === undefined) continue;
    const candidates = matchesByAlias.get(matched) ?? [];
    candidates.push(entity);
    matchesByAlias.set(matched, candidates);
  }

  const candidates = [];
  const ambiguousAliases = [];
  for (const [matched, entities] of [...matchesByAlias].sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    if (entities.length !== 1) {
      ambiguousAliases.push(matched);
      continue;
    }
    const entity = entities[0];
    candidates.push({
      entityType: entity.entityType,
      id: entity.id,
      displayName: entity.displayName,
      reason: `Matched unique confirmed entity alias "${matched}".`,
    });
  }
  candidates.sort(
    (left, right) =>
      left.entityType.localeCompare(right.entityType) || left.id.localeCompare(right.id),
  );
  return { candidates, ambiguousAliases };
}

async function capabilitySummary() {
  const filePath = path.join(GENERATED_DIR, "current-capabilities.json");
  const capabilities = (await pathExists(filePath))
    ? await readJson(filePath)
    : await buildCurrentCapabilities(await loadProtocolInventory());
  return {
    hostProtocolVersion: capabilities.hostProtocolVersion,
    readOnlyHostStatus: capabilities.readOnlyHostStatus,
    contextRouting: capabilities.contextRouting,
    mutationSupport: capabilities.mutationSupport,
    codexPromptSupport: capabilities.codexPromptSupport,
    studioReadOnlySupport: capabilities.studioReadOnlySupport,
    rojoObservationSupport: capabilities.rojoObservationSupport,
    packagingAcceptance: capabilities.packagingAcceptance,
    publishingSupport: capabilities.publishingSupport,
  };
}

export async function resolveContextPlan(question, options = {}) {
  if (typeof question !== "string" || question.trim() === "") {
    throw new TypeError("question must be a non-empty string.");
  }
  const registries = options.registryOverride ?? (await loadRegistries());
  const limits = registries.routes.limits;
  if (Buffer.byteLength(question, "utf8") > limits.maxQuestionBytes) {
    throw new RangeError(`question exceeds ${limits.maxQuestionBytes} UTF-8 bytes.`);
  }
  const sectionIndex = await buildSectionIndex();
  const normalized = normalizeQuestion(question);
  const selectionTruncations = new Set();
  const requestedEntityTypes = registries.entities.entityTypes.filter((type) =>
    ` ${normalized} `.includes(` ${type.replaceAll("-", " ")} `),
  );
  if (/\bcar\b/.test(normalized) && !requestedEntityTypes.includes("vehicle")) {
    requestedEntityTypes.push("vehicle");
  }
  if (
    requestedEntityTypes.length === 0 &&
    /\bentity\b/.test(normalized) &&
    /\b(?:specific|exact|one|particular)\b/.test(normalized)
  ) {
    requestedEntityTypes.push("entity");
  }
  const exactEntityRequested =
    requestedEntityTypes.length > 0 && /\b(?:specific|exact|one|particular)\b/.test(normalized);
  const entityAliasResolution = selectConfirmedEntityAliases(
    registries,
    normalized,
    requestedEntityTypes,
  );
  const routingEntityTypes = [
    ...new Set([
      ...requestedEntityTypes,
      ...entityAliasResolution.candidates.map((entity) => entity.entityType),
    ]),
  ];
  const entityTypeRouteIds = new Set(
    routingEntityTypes
      .map((entityType) => registries.entities.entityTypeRoutes[entityType])
      .filter((routeId) => typeof routeId === "string"),
  );
  const matchedRoutes = registries.routes.routes
    .filter((route) => route.status === "active")
    .map((route) => ({
      route,
      match: scoreRoute(
        route,
        normalized,
        entityTypeRouteIds,
        exactEntityRequested || entityAliasResolution.candidates.length > 0,
      ),
    }))
    .filter((entry) => entry.match !== null)
    .sort((left, right) => {
      const scoreOrder = right.match.score - left.match.score;
      return scoreOrder === 0 ? left.route.id.localeCompare(right.route.id) : scoreOrder;
    });
  const authoredRouteMatched = matchedRoutes.length > 0;
  if (matchedRoutes.length > limits.maxSelectedRoutes) selectionTruncations.add("routes");
  const scored = matchedRoutes.slice(0, limits.maxSelectedRoutes);
  if (scored.length === 0) {
    const fallback = registries.routes.routes.find(
      (route) => route.id === "documentation.context-system",
    );
    if (fallback !== undefined) {
      scored.push({
        route: fallback,
        match: { score: 0, phrase: "bounded fallback" },
      });
    }
  }

  const entityCandidates = entityAliasResolution.candidates;
  if (entityCandidates.length > limits.maxSelectedEntities) {
    selectionTruncations.add("entities");
  }
  const entitySelections = entityCandidates.slice(0, limits.maxSelectedEntities);

  const routes = scored.map(({ route, match }) => ({
    id: route.id,
    title: route.title,
    scope: route.scope,
    reason: `Matched authored route phrase "${match.phrase}".`,
  }));
  const primary = scored[0]?.route;
  const questionType = classifyQuestionType(normalized);
  const classification = {
    topLevelClass:
      entitySelections.length > 0 ? "game-entity" : (primary?.scope ?? "documentation"),
    questionType,
    scope: primary?.id ?? "documentation.context-system",
  };

  const documents = [];
  const documentSeen = new Set();
  const addDocument = (id, reason) => {
    if (documentSeen.has(id) || documents.length >= limits.maxSelectedDocuments) return false;
    documentSeen.add(id);
    documents.push({ id, reason });
    return true;
  };
  const documentIdFromReference = (reference) => reference.split("#", 1)[0];
  if (limits.routerDocuments > 0) {
    addDocument("context.router", "Mandatory bounded routing policy.");
  }
  if (limits.sourceOfTruthDocuments > 0) {
    addDocument("context.source-of-truth", "Mandatory evidence precedence.");
  }

  const routeDocumentCounts = new Map();
  let requiredDomainDocumentCount = 0;
  requiredRoutes: for (const { route } of scored) {
    let routeDocumentCount = routeDocumentCounts.get(route.id) ?? 0;
    const references = [
      ...route.requiredDocuments,
      ...route.requiredSections.map(documentIdFromReference),
    ];
    for (const id of references) {
      if (documentSeen.has(id)) continue;
      if (
        requiredDomainDocumentCount >= limits.requiredDomainDocuments ||
        documents.length >= limits.maxSelectedDocuments
      ) {
        selectionTruncations.add("required documents");
        break requiredRoutes;
      }
      if (routeDocumentCount >= route.maxDocuments) {
        selectionTruncations.add("required documents");
        break;
      }
      if (addDocument(id, `Required by route ${route.id}.`)) {
        requiredDomainDocumentCount += 1;
        routeDocumentCount += 1;
        routeDocumentCounts.set(route.id, routeDocumentCount);
      }
    }
  }

  let entityDocumentCount = 0;
  selectedEntities: for (const entity of entitySelections) {
    const source = registries.entities.entities.find(
      (entry) => entry.entityType === entity.entityType && entry.id === entity.id,
    );
    for (const id of source?.documents ?? []) {
      if (documentSeen.has(id)) continue;
      if (
        entityDocumentCount >= limits.entityDocuments ||
        documents.length >= limits.maxSelectedDocuments
      ) {
        selectionTruncations.add("entity documents");
        break selectedEntities;
      }
      if (addDocument(id, `Required by confirmed entity ${entity.entityType}:${entity.id}.`)) {
        entityDocumentCount += 1;
      }
    }
  }

  let optionalProjectDocumentCount = 0;
  optionalRoutes: for (const { route } of scored) {
    let routeDocumentCount = routeDocumentCounts.get(route.id) ?? 0;
    const references = [
      ...route.optionalDocuments,
      ...route.optionalSections.map(documentIdFromReference),
    ];
    for (const id of references) {
      if (documentSeen.has(id)) continue;
      if (
        optionalProjectDocumentCount >= limits.optionalProjectDocuments ||
        documents.length >= limits.maxSelectedDocuments
      ) {
        selectionTruncations.add("optional documents");
        break optionalRoutes;
      }
      if (routeDocumentCount >= route.maxDocuments) {
        selectionTruncations.add("optional documents");
        break;
      }
      if (addDocument(id, `Optional evidence for route ${route.id}.`)) {
        optionalProjectDocumentCount += 1;
        routeDocumentCount += 1;
        routeDocumentCounts.set(route.id, routeDocumentCount);
      }
    }
  }

  const sectionByRef = new Map(
    sectionIndex.sections.map((entry) => [`${entry.documentId}#${entry.sectionId}`, entry]),
  );
  const sections = [];
  const sectionSeen = new Set();
  for (const { route } of scored) {
    for (const ref of [...route.requiredSections, ...route.optionalSections]) {
      const entry = sectionByRef.get(ref);
      if (entry === undefined || !documentSeen.has(entry.documentId)) continue;
      if (
        pushUniqueSelection(
          sections,
          sectionSeen,
          {
            documentId: entry.documentId,
            sectionId: entry.sectionId,
            heading: entry.heading,
            reason: `${route.requiredSections.includes(ref) ? "Required" : "Optional"} section for route ${route.id}.`,
          },
          limits.maxSelectedSections,
        ) === "limit"
      ) {
        selectionTruncations.add("sections");
      }
    }
  }

  const codeSearches = [];
  const codeSeen = new Set();
  const tests = [];
  const testSeen = new Set();
  for (const entity of entitySelections) {
    const source = registries.entities.entities.find(
      (entry) => entry.entityType === entity.entityType && entry.id === entity.id,
    );
    for (const query of [...(source?.sourcePaths ?? []), ...(source?.configurationPaths ?? [])]) {
      if (
        pushUniqueSelection(
          codeSearches,
          codeSeen,
          { query, reason: `Confirmed source for entity ${entity.id}.` },
          limits.codeSearchResults,
        ) === "limit"
      ) {
        selectionTruncations.add("code searches");
      }
    }
    for (const query of source?.tests ?? []) {
      if (
        pushUniqueSelection(
          tests,
          testSeen,
          { query, reason: `Confirmed test for entity ${entity.id}.` },
          limits.testSearchResults,
        ) === "limit"
      ) {
        selectionTruncations.add("test searches");
      }
    }
  }
  for (const { route } of scored) {
    for (const query of route.codeSearchHints) {
      if (
        pushUniqueSelection(
          codeSearches,
          codeSeen,
          { query, reason: `Source search required by route ${route.id}.` },
          limits.codeSearchResults,
        ) === "limit"
      ) {
        selectionTruncations.add("code searches");
      }
    }
    for (const query of route.testSearchHints) {
      if (
        pushUniqueSelection(
          tests,
          testSeen,
          { query, reason: `Test search required by route ${route.id}.` },
          limits.testSearchResults,
        ) === "limit"
      ) {
        selectionTruncations.add("test searches");
      }
    }
  }

  const officialSources = [];
  const officialSourceSeen = new Set();
  const omittedOfficialSourceIds = new Set();
  for (const { route } of scored) {
    let routeSourceCount = 0;
    for (const id of selectSourceIds(route.officialSourceAreas)) {
      if (officialSourceSeen.has(id)) continue;
      const source = registries.sources.sources.find((entry) => entry.id === id);
      if (source === undefined) continue;
      if (
        routeSourceCount >= route.maxSourceSnippets ||
        officialSources.length >= limits.officialSourceExcerpts
      ) {
        omittedOfficialSourceIds.add(id);
        continue;
      }
      officialSourceSeen.add(id);
      omittedOfficialSourceIds.delete(id);
      routeSourceCount += 1;
      officialSources.push({
        id: source.id,
        title: source.title,
        verificationState: sourceVerificationState(source.verificationStatus),
        reason:
          "Selected for focused current platform verification; index reachability is not claim verification.",
      });
    }
  }
  if (omittedOfficialSourceIds.size > 0) selectionTruncations.add("official sources");

  const selectedRouteIds = new Set(routes.map((route) => route.id));
  const matchingConflicts = registries.conflicts.conflicts.filter((conflict) =>
    conflict.affectedRoutes.some((routeId) => selectedRouteIds.has(routeId)),
  );
  if (matchingConflicts.length > limits.maxConflicts) selectionTruncations.add("conflicts");
  const conflicts = matchingConflicts.slice(0, limits.maxConflicts).map((conflict) => ({
    ...conflict,
    reason: "Recorded conflict affects a selected route.",
  }));
  const unknowns = [];
  if (!authoredRouteMatched) {
    unknowns.push("TODO: Confirm an authored context route for this question.");
  }
  for (const alias of entityAliasResolution.ambiguousAliases) {
    if (unknowns.length >= limits.maxUnknowns) {
      selectionTruncations.add("unknowns");
      break;
    }
    unknowns.push(`TODO: Confirm ambiguous entity alias "${alias}" from project evidence.`);
  }
  if (exactEntityRequested) {
    const selectedEntityTypes = new Set(entitySelections.map((entity) => entity.entityType));
    for (const entityType of requestedEntityTypes.filter(
      (entityType) => !selectedEntityTypes.has(entityType),
    )) {
      if (unknowns.length >= limits.maxUnknowns) {
        selectionTruncations.add("unknowns");
        break;
      }
      unknowns.push(`TODO: Confirm exact ${entityType} identity from project evidence.`);
    }
  }
  if (officialSources.length > 0) {
    if (unknowns.length < limits.maxUnknowns) {
      unknowns.push("TODO: Verify selected platform claims on the focused current official pages.");
    } else {
      selectionTruncations.add("unknowns");
    }
  }
  if (selectionTruncations.size > 0) {
    const message = `TODO: Confirm omitted bounded context categories: ${[...selectionTruncations].join(", ")}.`;
    if (limits.maxUnknowns > 0) {
      if (unknowns.length >= limits.maxUnknowns) unknowns[limits.maxUnknowns - 1] = message;
      else unknowns.push(message);
    }
  }

  const sectionBytes = sections.reduce((total, selection) => {
    const indexed = sectionByRef.get(`${selection.documentId}#${selection.sectionId}`);
    return total + (indexed === undefined ? 0 : indexed.byteEnd - indexed.byteStart);
  }, 0);
  const plan = {
    projectToken:
      typeof options.projectToken === "string" ? options.projectToken : "project_unselected",
    question,
    classification,
    routes,
    entities: entitySelections,
    documents,
    sections,
    codeSearches,
    tests,
    officialSources,
    conflicts,
    unknowns,
    verificationState: !authoredRouteMatched
      ? "unknown"
      : conflicts.length > 0 ||
          unknowns.some(
            (unknown) =>
              unknown !==
              "TODO: Verify selected platform claims on the focused current official pages.",
          )
        ? "partial"
        : officialSources.length > 0
          ? "requires_verification"
          : "verified",
    estimatedContextBytes:
      Buffer.byteLength(question, "utf8") +
      sectionBytes +
      codeSearches.length * 96 +
      tests.length * 96,
    currentCapabilities: await capabilitySummary(),
    currentLimitations: [...CURRENT_LIMITATIONS],
  };
  if (Buffer.byteLength(JSON.stringify(plan), "utf8") > limits.maxPlanBytes) {
    throw new RangeError(`context plan exceeds ${limits.maxPlanBytes} UTF-8 bytes.`);
  }
  if (!CONTEXT_VERIFICATION_STATES.includes(plan.verificationState)) {
    throw new TypeError("context plan verification state is outside the host protocol contract.");
  }
  return plan;
}

async function writeAtomic(filePath, content) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.tmp-${process.pid}`;
  try {
    await writeFile(temporary, content, { encoding: "utf8", flag: "wx" });
    await rename(temporary, filePath);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function expectedOutputs() {
  const registries = await loadRegistries();
  const sectionIndex = await buildSectionIndex();
  const errors = validateRegistries(registries, sectionIndex);
  if (errors.length > 0) {
    throw new Error(`Context registry validation failed:\n- ${errors.join("\n- ")}`);
  }
  const generated = await buildGeneratedArtifacts();
  const outputs = new Map([[SECTION_INDEX_PATH, stableJson(sectionIndex)]]);
  for (const fileName of GENERATED_FILE_NAMES) {
    outputs.set(path.join(GENERATED_DIR, fileName), stableJson(generated[fileName]));
  }
  return outputs;
}

async function runCheck() {
  const outputs = await expectedOutputs();
  const drift = [];
  for (const [filePath, expected] of outputs) {
    if (!(await pathExists(filePath))) {
      drift.push(`${relativeToRepo(filePath)} is missing`);
      continue;
    }
    const actual = await readText(filePath);
    if (actual !== expected) drift.push(`${relativeToRepo(filePath)} differs`);
  }
  if (drift.length > 0) {
    throw new Error(`Generated context drift:\n- ${drift.join("\n- ")}`);
  }
  return outputs.size;
}

async function runGenerate() {
  const outputs = await expectedOutputs();
  for (const [filePath, content] of outputs) await writeAtomic(filePath, content);
  return outputs.size;
}

async function runCli() {
  const check = process.argv.slice(2).includes("--check");
  const count = check ? await runCheck() : await runGenerate();
  process.stdout.write(
    `${check ? "Verified" : "Generated"} ${count} deterministic context artifacts.\n`,
  );
}

const invokedPath = process.argv[1] === undefined ? "" : path.resolve(process.argv[1]);
if (invokedPath === fileURLToPath(import.meta.url)) {
  try {
    await runCli();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}

export { buildSectionIndex, isAllowedOfficialUrl, loadRegistries, stableJson, validateRegistries };
