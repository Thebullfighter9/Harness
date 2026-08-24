import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  DEFAULT_CACHE_ROOT,
  NETWORK_LIMITS,
  assertAllowedOfficialUrl,
  fetchOfficialSource,
  readOfflineCacheStatus,
  resolveDefaultCacheRoot,
  updateOfficialSource,
} from "../scripts/update-roblox-docs-cache.mjs";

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

const SOURCE = Object.freeze({
  id: "roblox.creator.docs.agent-index",
  title: "Roblox Creator documentation agent index",
  publisher: "Roblox",
  sourceType: "creator-docs-index",
  topics: ["creator-docs", "routing"],
  canonicalUrl: "https://create.roblox.com/docs/llms.txt",
  allowedHost: "create.roblox.com",
  cacheClass: "indexes",
  verificationStatus: "needs-review",
  knownLimitations: ["Focused page review is still required."],
  relatedApis: [],
  relatedRoutes: ["roblox.platform"],
  relatedProjectFiles: [],
});

async function temporaryCache(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "rbx-docs-cache-test-"));
  t.after(async () => {
    await rm(root, { force: true, recursive: true });
  });
  return root;
}

test("cache defaults are workspace-relative and overrides require absolute paths", () => {
  const workspaceRoot = path.join(os.tmpdir(), "rbx-control-workspace");
  assert.equal(
    resolveDefaultCacheRoot({ RBX_CONTROL_WORKSPACE_ROOT: workspaceRoot }),
    path.join(workspaceRoot, "KnowledgeCache", "Roblox"),
  );
  const explicitCacheRoot = path.join(os.tmpdir(), "rbx-control-explicit-cache");
  assert.equal(
    resolveDefaultCacheRoot({ RBX_CONTROL_DOCS_CACHE_ROOT: explicitCacheRoot }),
    explicitCacheRoot,
  );
  assert.throws(
    () => resolveDefaultCacheRoot({ RBX_CONTROL_WORKSPACE_ROOT: "relative-workspace" }),
    /must be an absolute local path/,
  );
  assert.throws(
    () => resolveDefaultCacheRoot({ RBX_CONTROL_DOCS_CACHE_ROOT: "relative-cache" }),
    /must be an absolute local path/,
  );
  assert.equal(path.isAbsolute(DEFAULT_CACHE_ROOT), true);
  for (const candidate of invalidAbsoluteLocalPaths) {
    assert.throws(
      () => resolveDefaultCacheRoot({ RBX_CONTROL_DOCS_CACHE_ROOT: candidate }),
      /must be an absolute local path/,
    );
    assert.throws(
      () => resolveDefaultCacheRoot({ RBX_CONTROL_WORKSPACE_ROOT: candidate }),
      /must be an absolute local path/,
    );
  }
});

test("cache-root validation covers programmatic and CLI entry points", async () => {
  for (const candidate of invalidAbsoluteLocalPaths) {
    await assert.rejects(
      readOfflineCacheStatus({ cacheRoot: candidate }),
      /cacheRoot must be an absolute local path/,
    );
    await assert.rejects(
      updateOfficialSource(SOURCE, { online: true, cacheRoot: candidate }),
      /cacheRoot must be an absolute local path/,
    );
  }
  const cli = spawnSync(
    process.execPath,
    ["scripts/update-roblox-docs-cache.mjs", "--cache-root", "relative-cache-proof"],
    { encoding: "utf8", timeout: 10_000 },
  );
  assert.equal(cli.error, undefined);
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /--cache-root must be an absolute local path/);
});

test("source registry records the same repository-parent cache layout", async () => {
  const registry = JSON.parse(
    await readFile(path.resolve("context", "context-sources.json"), "utf8"),
  );
  assert.equal(registry.cache.pathBase, "repositoryParent");
  assert.equal(registry.cache.root, "KnowledgeCache/Roblox");
  assert.equal(path.isAbsolute(registry.cache.root), false);
});

test("official URL allowlist accepts only exact HTTPS Roblox and Luau sources", () => {
  for (const url of [
    "https://create.roblox.com/docs/llms.txt",
    "https://luau.org/",
    "https://github.com/Roblox/creator-docs",
    "https://github.com/luau-lang/luau",
  ]) {
    assert.equal(assertAllowedOfficialUrl(url).href, new URL(url).href);
  }
  for (const url of [
    "http://create.roblox.com/docs/llms.txt",
    "https://example.com/roblox",
    "https://github.com/another-owner/roblox",
    "https://user:secret@create.roblox.com/docs/llms.txt",
    "https://create.roblox.com.evil.example/docs/llms.txt",
  ]) {
    assert.throws(() => assertAllowedOfficialUrl(url));
  }
});

test("bounded fetch omits credentials and cookies and follows only allowed redirects", async () => {
  const calls = [];
  const result = await fetchOfficialSource(SOURCE.canonicalUrl, {
    fetchImplementation: async (url, init) => {
      calls.push({ url: String(url), init });
      if (calls.length === 1) {
        return new Response(null, {
          status: 302,
          headers: { location: "https://luau.org/types/" },
        });
      }
      return new Response("reviewed", {
        status: 200,
        headers: {
          etag: '"test-etag"',
          "last-modified": "Sun, 23 Aug 2026 00:00:00 GMT",
          "content-type": "text/plain",
        },
      });
    },
  });
  assert.equal(result.canonicalUrl, "https://luau.org/types/");
  assert.equal(Buffer.from(result.body).toString("utf8"), "reviewed");
  assert.deepEqual(result.redirects, ["https://luau.org/types/"]);
  assert.equal(calls.length, 2);
  for (const { init } of calls) {
    assert.equal(init.redirect, "manual");
    assert.equal(init.credentials, "omit");
    assert.equal(init.referrerPolicy, "no-referrer");
    assert.equal(init.headers.authorization, undefined);
    assert.equal(init.headers.cookie, undefined);
  }

  await assert.rejects(
    fetchOfficialSource(SOURCE.canonicalUrl, {
      fetchImplementation: async () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://example.com/stolen" },
        }),
    }),
    /outside the exact allowlist/,
  );
});

test("bounded fetch rejects oversized content and enforces connection timeout", async () => {
  await assert.rejects(
    fetchOfficialSource(SOURCE.canonicalUrl, {
      fetchImplementation: async () =>
        new Response("x", {
          headers: {
            "content-length": String(NETWORK_LIMITS.maximumResponseBytes + 1),
          },
        }),
    }),
    /response bound/,
  );

  await assert.rejects(
    fetchOfficialSource(SOURCE.canonicalUrl, {
      limits: {
        ...NETWORK_LIMITS,
        connectTimeoutMs: 10,
        operationTimeoutMs: 100,
      },
      fetchImplementation: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener(
            "abort",
            () => reject(new DOMException("aborted", "AbortError")),
            { once: true },
          );
        }),
    }),
    /aborted/i,
  );
});

test("offline status performs no network action and displays the snapshot date", async (t) => {
  const cacheRoot = await temporaryCache(t);
  const empty = await readOfflineCacheStatus({ cacheRoot });
  assert.equal(empty.mode, "offline");
  assert.equal(empty.status, "unavailable");
  assert.equal(empty.snapshotDate, null);

  let calls = 0;
  await updateOfficialSource(SOURCE, {
    online: true,
    cacheRoot,
    retrievedTime: "2026-08-23T12:00:00.000Z",
    fetchImplementation: async () => {
      calls += 1;
      return new Response("snapshot", { status: 200 });
    },
  });
  const status = await readOfflineCacheStatus({ cacheRoot });
  assert.equal(calls, 1);
  assert.equal(status.mode, "offline");
  assert.equal(status.status, "available_with_snapshot_date");
  assert.equal(status.snapshotDate, "2026-08-23T12:00:00.000Z");
  assert.equal(status.sources.length, 1);
  assert.ok(status.limitations.some((entry) => entry.includes("no network request")));
});

test("updates require explicit online action and preserve last good cache on failure", async (t) => {
  const cacheRoot = await temporaryCache(t);
  await assert.rejects(
    updateOfficialSource(SOURCE, {
      cacheRoot,
      fetchImplementation: async () => new Response("not allowed"),
    }),
    /explicit online action/,
  );

  const first = await updateOfficialSource(SOURCE, {
    online: true,
    cacheRoot,
    retrievedTime: "2026-08-23T12:00:00.000Z",
    fetchImplementation: async () =>
      new Response("first snapshot", {
        status: 200,
        headers: { etag: '"first"' },
      }),
  });
  const manifestPath = path.join(cacheRoot, "manifests", "roblox.creator.docs.agent-index.json");
  const beforeFailure = await readFile(manifestPath, "utf8");

  await assert.rejects(
    updateOfficialSource(SOURCE, {
      online: true,
      cacheRoot,
      retrievedTime: "2026-08-23T12:05:00.000Z",
      fetchImplementation: async () => {
        throw new Error("synthetic network failure");
      },
    }),
    /synthetic network failure/,
  );
  assert.equal(await readFile(manifestPath, "utf8"), beforeFailure);

  const changed = await updateOfficialSource(SOURCE, {
    online: true,
    cacheRoot,
    retrievedTime: "2026-08-23T12:10:00.000Z",
    fetchImplementation: async () =>
      new Response("second snapshot", {
        status: 200,
        headers: { etag: '"second"' },
      }),
  });
  assert.equal(changed.changedSincePrevious, true);
  assert.equal(changed.previousSha256, first.sha256);
  assert.equal(changed.verificationStatus, "needs-review");
  assert.notEqual(changed.sha256, first.sha256);

  const snapshots = await readdir(path.join(cacheRoot, "snapshots"));
  assert.deepEqual(snapshots, [`roblox.creator.docs.agent-index-${first.sha256}.json`]);
  const search = JSON.parse(
    await readFile(path.join(cacheRoot, "search", "source-index.json"), "utf8"),
  );
  assert.equal(search.entries.length, 1);
  assert.equal(search.entries[0].sha256, changed.sha256);
});
