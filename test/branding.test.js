import assert from "node:assert/strict";
import test from "node:test";
import { findForbiddenMatches } from "../scripts/check-branding.mjs";

test("brand enforcement rejects an inherited identity fixture", () => {
  const forbidden = ["Deep", "Seek", " Harness"].join("");
  const matches = findForbiddenMatches(`<title>${forbidden}</title>`, "src/fixture.html");

  assert.equal(matches.length, 1);
  assert.equal(matches[0].line, 1);
});

test("brand enforcement permits only the labeled README attribution section", () => {
  const historicalName = ["Deep", "Seek"].join("");
  const allowed = `# RBX Control\n\n## Upstream attribution\n\nDerived from ${historicalName}.`;
  const denied = `# ${historicalName}\n\n## Upstream attribution\n\nHistorical notice.`;

  assert.deepEqual(findForbiddenMatches(allowed, "README.md"), []);
  assert.equal(findForbiddenMatches(denied, "README.md").length, 1);
});
