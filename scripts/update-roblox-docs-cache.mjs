import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { requireAbsoluteLocalPath } from "./lib/workspace-paths.mjs";

const REPO_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const SOURCE_REGISTRY_PATH = path.join(REPO_ROOT, "context", "context-sources.json");

export function resolveDefaultCacheRoot(environment = process.env) {
  const cacheOverride = environment.RBX_CONTROL_DOCS_CACHE_ROOT;
  if (typeof cacheOverride === "string" && cacheOverride.trim() !== "") {
    return requireAbsoluteLocalPath(cacheOverride, "RBX_CONTROL_DOCS_CACHE_ROOT");
  }
  const workspaceOverride = environment.RBX_CONTROL_WORKSPACE_ROOT;
  const workspaceRoot =
    typeof workspaceOverride === "string" && workspaceOverride.trim() !== ""
      ? requireAbsoluteLocalPath(workspaceOverride, "RBX_CONTROL_WORKSPACE_ROOT")
      : path.resolve(REPO_ROOT, "..");
  return path.join(workspaceRoot, "KnowledgeCache", "Roblox");
}

export const DEFAULT_CACHE_ROOT = resolveDefaultCacheRoot();
export const CACHE_DIRECTORIES = Object.freeze([
  "indexes",
  "pages",
  "manifests",
  "search",
  "snapshots",
]);
export const NETWORK_LIMITS = Object.freeze({
  maximumRedirects: 5,
  maximumResponseBytes: 2_097_152,
  connectTimeoutMs: 5_000,
  operationTimeoutMs: 15_000,
  maximumSourcesPerRun: 8,
});
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function stableJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function pathExists(filePath) {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

function safeSourceFileName(sourceId) {
  if (!/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(sourceId)) {
    throw new TypeError("source id is not a safe cache filename.");
  }
  return sourceId;
}

export function assertAllowedOfficialUrl(candidate) {
  const url = candidate instanceof URL ? new URL(candidate) : new URL(candidate);
  if (url.protocol !== "https:") throw new TypeError("official source URL must use HTTPS.");
  if (url.username !== "" || url.password !== "") {
    throw new TypeError("credential-bearing source URLs are prohibited.");
  }
  if (url.hostname === "create.roblox.com" || url.hostname === "luau.org") return url;
  if (url.hostname === "github.com") {
    const allowed =
      url.pathname === "/Roblox" ||
      url.pathname.startsWith("/Roblox/") ||
      url.pathname === "/luau-lang" ||
      url.pathname.startsWith("/luau-lang/");
    if (allowed) return url;
  }
  throw new TypeError("official source URL is outside the exact allowlist.");
}

async function readBodyBounded(response, maximumBytes) {
  const declared = response.headers.get("content-length");
  if (declared !== null && Number(declared) > maximumBytes) {
    throw new RangeError(`official source exceeds the ${maximumBytes} byte response bound.`);
  }
  if (response.body === null) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maximumBytes) {
      await reader.cancel("response bound exceeded");
      throw new RangeError(`official source exceeds the ${maximumBytes} byte response bound.`);
    }
    chunks.push(value);
  }
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

export async function fetchOfficialSource(sourceUrl, options = {}) {
  const fetchImplementation = options.fetchImplementation ?? globalThis.fetch;
  if (typeof fetchImplementation !== "function") {
    throw new TypeError("a fetch implementation is required.");
  }
  const limits = { ...NETWORK_LIMITS, ...(options.limits ?? {}) };
  let current = assertAllowedOfficialUrl(sourceUrl);
  const redirects = [];
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), limits.operationTimeoutMs);
  try {
    for (let redirectCount = 0; redirectCount <= limits.maximumRedirects; redirectCount += 1) {
      const connectionTimeout = setTimeout(() => controller.abort(), limits.connectTimeoutMs);
      let response;
      try {
        response = await fetchImplementation(current, {
          method: "GET",
          redirect: "manual",
          credentials: "omit",
          referrerPolicy: "no-referrer",
          headers: {
            accept: "text/plain, text/markdown;q=0.9, text/html;q=0.5",
            "cache-control": "no-cache",
            "user-agent": "RBX-Control-Docs-Cache/0.1",
          },
          signal: controller.signal,
        });
      } finally {
        clearTimeout(connectionTimeout);
      }
      if (REDIRECT_STATUSES.has(response.status)) {
        const location = response.headers.get("location");
        if (location === null) throw new Error("official source redirect omitted Location.");
        if (redirectCount >= limits.maximumRedirects) {
          throw new Error("official source exceeded the redirect bound.");
        }
        current = assertAllowedOfficialUrl(new URL(location, current));
        redirects.push(current.href);
        continue;
      }
      if (!response.ok) {
        throw new Error(`official source returned HTTP ${response.status}.`);
      }
      const body = await readBodyBounded(response, limits.maximumResponseBytes);
      return {
        canonicalUrl: current.href,
        status: response.status,
        redirects,
        body,
        etag: response.headers.get("etag"),
        lastModified: response.headers.get("last-modified"),
        contentType: response.headers.get("content-type"),
      };
    }
  } finally {
    clearTimeout(timeout);
  }
  throw new Error("official source redirect loop did not produce a response.");
}

async function writeAtomic(filePath, content) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.tmp-${process.pid}`;
  try {
    await writeFile(temporary, content, { flag: "wx" });
    await rename(temporary, filePath);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function readJsonIfPresent(filePath) {
  if (!(await pathExists(filePath))) return null;
  return JSON.parse(await readFile(filePath, "utf8"));
}

async function ensureCacheDirectories(cacheRoot) {
  for (const directory of CACHE_DIRECTORIES) {
    await mkdir(path.join(cacheRoot, directory), { recursive: true });
  }
}

async function rebuildSearchIndex(cacheRoot) {
  const manifestDirectory = path.join(cacheRoot, "manifests");
  const entries = [];
  for (const fileName of (await readdir(manifestDirectory)).sort()) {
    if (!fileName.endsWith(".json")) continue;
    const manifest = JSON.parse(await readFile(path.join(manifestDirectory, fileName), "utf8"));
    entries.push({
      id: manifest.id,
      title: manifest.title,
      canonicalUrl: manifest.canonicalUrl,
      topic: manifest.topic,
      retrievedTime: manifest.retrievedTime,
      sha256: manifest.sha256,
      verificationStatus: manifest.verificationStatus,
      relatedRoutes: manifest.relatedRoutes,
    });
  }
  await writeAtomic(
    path.join(cacheRoot, "search", "source-index.json"),
    stableJson({ version: 1, entries }),
  );
}

export async function updateOfficialSource(source, options = {}) {
  if (options.online !== true) {
    throw new TypeError("online source retrieval requires the explicit online action.");
  }
  const cacheRoot = requireAbsoluteLocalPath(options.cacheRoot ?? DEFAULT_CACHE_ROOT, "cacheRoot");
  const safeId = safeSourceFileName(source.id);
  const allowed = assertAllowedOfficialUrl(source.canonicalUrl);
  if (allowed.hostname !== source.allowedHost) {
    throw new TypeError("source allowedHost does not match its canonical URL.");
  }
  const cacheClass = source.cacheClass === "indexes" ? "indexes" : "pages";
  const manifestPath = path.join(cacheRoot, "manifests", `${safeId}.json`);
  const previous = await readJsonIfPresent(manifestPath);
  const fetched = await fetchOfficialSource(allowed, {
    fetchImplementation: options.fetchImplementation,
    limits: options.limits,
  });
  const digest = sha256(fetched.body);
  const changed = previous !== null && previous.sha256 !== digest;
  const retrievedTime =
    typeof options.retrievedTime === "string" ? options.retrievedTime : new Date().toISOString();
  const contentFile = `${safeId}-${digest}.cache`;
  const manifest = {
    version: 1,
    id: source.id,
    canonicalUrl: fetched.canonicalUrl,
    title: source.title,
    publisher: source.publisher,
    sourceType: source.sourceType,
    topic: source.topics,
    retrievedTime,
    publishedOrUpdatedTime: null,
    etag: fetched.etag,
    lastModified: fetched.lastModified,
    sha256: digest,
    verificationStatus: changed ? "needs-review" : source.verificationStatus,
    changedSincePrevious: changed,
    previousSha256: previous?.sha256 ?? null,
    knownLimitations: source.knownLimitations,
    relatedApis: source.relatedApis,
    relatedRoutes: source.relatedRoutes,
    relatedProjectFiles: source.relatedProjectFiles,
    cacheClass,
    contentFile,
    contentBytes: fetched.body.byteLength,
    redirects: fetched.redirects,
    contentType: fetched.contentType,
  };

  await ensureCacheDirectories(cacheRoot);
  const contentPath = path.join(cacheRoot, cacheClass, contentFile);
  if (!(await pathExists(contentPath))) await writeAtomic(contentPath, fetched.body);
  if (changed && previous !== null) {
    const snapshotPath = path.join(cacheRoot, "snapshots", `${safeId}-${previous.sha256}.json`);
    if (!(await pathExists(snapshotPath))) await copyFile(manifestPath, snapshotPath);
  }
  await writeAtomic(manifestPath, stableJson(manifest));
  await rebuildSearchIndex(cacheRoot);
  return manifest;
}

export async function readOfflineCacheStatus(options = {}) {
  const cacheRoot = requireAbsoluteLocalPath(options.cacheRoot ?? DEFAULT_CACHE_ROOT, "cacheRoot");
  const manifestDirectory = path.join(cacheRoot, "manifests");
  if (!(await pathExists(manifestDirectory))) {
    return {
      cacheRoot,
      mode: "offline",
      status: "unavailable",
      snapshotDate: null,
      sources: [],
      limitations: [
        "No cache manifest directory exists.",
        "Offline mode performed no network request.",
      ],
    };
  }
  const sources = [];
  for (const fileName of (await readdir(manifestDirectory)).sort()) {
    if (!fileName.endsWith(".json")) continue;
    const manifest = JSON.parse(await readFile(path.join(manifestDirectory, fileName), "utf8"));
    sources.push({
      id: manifest.id,
      canonicalUrl: manifest.canonicalUrl,
      retrievedTime: manifest.retrievedTime,
      sha256: manifest.sha256,
      verificationStatus: manifest.verificationStatus,
      contentBytes: manifest.contentBytes,
    });
  }
  const dates = sources
    .map((source) => source.retrievedTime)
    .filter((value) => typeof value === "string")
    .sort();
  return {
    cacheRoot,
    mode: "offline",
    status: sources.length > 0 ? "available_with_snapshot_date" : "unavailable",
    snapshotDate: dates.at(-1) ?? null,
    sources,
    limitations: [
      "Offline mode performed no network request.",
      "A cached source is not called current merely because it exists.",
      "Member-level API, lifecycle, security, yielding, thread-safety, quotas, and rollout claims still require focused review.",
    ],
  };
}

function parseArguments(arguments_) {
  const result = {
    online: false,
    all: false,
    sourceIds: [],
    cacheRoot: DEFAULT_CACHE_ROOT,
  };
  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    if (argument === "--online") result.online = true;
    else if (argument === "--all") result.all = true;
    else if (argument === "--source") {
      const value = arguments_[index + 1];
      if (value === undefined) throw new TypeError("--source requires an id.");
      result.sourceIds.push(value);
      index += 1;
    } else if (argument === "--cache-root") {
      const value = arguments_[index + 1];
      if (value === undefined) throw new TypeError("--cache-root requires a path.");
      result.cacheRoot = value;
      index += 1;
    } else {
      throw new TypeError(`unknown argument: ${argument}`);
    }
  }
  return result;
}

async function runCli() {
  const arguments_ = parseArguments(process.argv.slice(2));
  const cacheRoot = requireAbsoluteLocalPath(arguments_.cacheRoot, "--cache-root");
  if (!arguments_.online) {
    const status = await readOfflineCacheStatus({ cacheRoot });
    process.stdout.write(stableJson(status));
    return;
  }
  if (!arguments_.all && arguments_.sourceIds.length === 0) {
    throw new TypeError("online retrieval requires --all or at least one --source id.");
  }
  const registry = JSON.parse(await readFile(SOURCE_REGISTRY_PATH, "utf8"));
  const requested = arguments_.all
    ? registry.sources
    : arguments_.sourceIds.map((id) => {
        const source = registry.sources.find((candidate) => candidate.id === id);
        if (source === undefined) throw new TypeError(`unknown source id: ${id}`);
        return source;
      });
  if (requested.length > NETWORK_LIMITS.maximumSourcesPerRun) {
    throw new RangeError(
      `online update exceeds the ${NETWORK_LIMITS.maximumSourcesPerRun} source bound.`,
    );
  }
  const manifests = [];
  for (const source of requested) {
    manifests.push(
      await updateOfficialSource(source, {
        online: true,
        cacheRoot,
      }),
    );
  }
  process.stdout.write(
    stableJson({
      status: "updated_needs_review",
      cacheRoot,
      sources: manifests.map((manifest) => ({
        id: manifest.id,
        sha256: manifest.sha256,
        changedSincePrevious: manifest.changedSincePrevious,
        verificationStatus: manifest.verificationStatus,
      })),
    }),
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
