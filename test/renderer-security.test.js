import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { isExactRendererUrl } from "../src/renderer-security.js";

test("renderer navigation accepts only the exact local document plus an inert fragment", () => {
  const expected = "file:///C:/RBX%20Control/apps/desktop/dist/index.html";
  assert.equal(isExactRendererUrl(expected, expected), true);
  assert.equal(isExactRendererUrl(`${expected}#agent`, expected), true);
  assert.equal(isExactRendererUrl(`${expected}?debug=1`, expected), false);
  assert.equal(isExactRendererUrl("https://create.roblox.com/docs", expected), false);
});

test("local renderer declares a restrictive offline content security policy", async () => {
  const html = await readFile(new URL("../apps/desktop/index.html", import.meta.url), "utf8");

  assert.match(html, /default-src 'none'/u);
  assert.match(html, /connect-src 'none'/u);
  assert.match(html, /object-src 'none'/u);
  assert.match(html, /frame-ancestors 'none'/u);
  assert.doesNotMatch(html, /unsafe-inline|unsafe-eval/u);
});

test("active Electron entry loads only the local renderer", async () => {
  const [mainSource, packageSource] = await Promise.all([
    readFile(new URL("../src/main.js", import.meta.url), "utf8"),
    readFile(new URL("../package.json", import.meta.url), "utf8"),
  ]);
  const packageJson = JSON.parse(packageSource);

  assert.match(mainSource, /apps\/desktop\/dist\/index\.html/u);
  assert.match(mainSource, /preload\.bundle\.cjs/u);
  assert.match(mainSource, /setPermissionRequestHandler/u);
  assert.equal(packageJson.build.files.includes("apps/desktop/dist/**/*"), true);
  assert.equal(packageJson.build.files.includes("node_modules/**/*"), false);
});
