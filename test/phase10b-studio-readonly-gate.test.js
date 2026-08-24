import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  expectedSourceFingerprintScript,
  extractExactScriptReadSource,
  extractStudioStateEvidence,
  JsonlMcpClient,
  MAX_LINE_BYTES,
  MAX_SCRIPT_READ_DEPTH,
  MAX_SCRIPT_READ_LINE_NUMBER,
  MAX_SCRIPT_READ_LINES,
  MAX_SCRIPT_READ_RESULT_BYTES,
  MAX_SCRIPT_READ_SOURCE_BYTES,
  MAX_SCRIPT_READ_STRING_BYTES,
  parseArguments,
  parseExactSourceFingerprintResult,
  parseScriptReadResult,
  parseScriptReadWireResponse,
  persistEvidencePair,
  requireExactEditMode,
  SESSION_DISCOVERY_STUDIO_ID,
  STUDIO_MCP_READ_ONLY_SUBGATE_LIMITATIONS,
  STUDIO_MCP_READ_ONLY_SUBGATE_MARKER,
  selectExpectedStudio,
  validateReadOnlyToolInventory,
} from "../scripts/phase10b-studio-readonly-gate.mjs";

const PHASE_STUDIO_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const USER_STUDIO_ID = "11111111-2222-4333-8444-555555555555";
const STUDIO_NAME = "RobloxToolchainSmoke.rbxlx";
const scriptReadFixtureDocument = JSON.parse(
  await readFile(
    new URL("./fixtures/studio-mcp-script-read-fixtures.json", import.meta.url),
    "utf8",
  ),
);

function textScriptRead(text, extra = {}) {
  return { content: [{ type: "text", text }], isError: false, ...extra };
}

function paddedLine(lineNumber, source) {
  return `${String(lineNumber).padStart(6, " ")}→${source}`;
}

function requireScriptReadError(callback, reason) {
  assert.throws(callback, (error) => {
    assert.equal(error.code, "RBX_PHASE10B_STUDIO_MCP_SUBGATE_FAILED");
    assert.equal(error.reason, reason);
    assert.equal(typeof error.shapeId, "string");
    return true;
  });
}

test("labels the script as an MCP sub-gate and cannot emit the outer Studio gate marker", async () => {
  const source = await readFile(
    new URL("../scripts/phase10b-studio-readonly-gate.mjs", import.meta.url),
    "utf8",
  );

  assert.equal(
    STUDIO_MCP_READ_ONLY_SUBGATE_MARKER,
    "RBX_PHASE10B_STUDIO_MCP_READ_ONLY_SUBGATE_PASSED",
  );
  assert.doesNotMatch(source, /RBX_PHASE10B_STUDIO_READ_ONLY_GATE_PASSED/);
  assert.doesNotMatch(source, /RBX_PHASE10B_STUDIO_GATE_FAILED/);
  assert.doesNotMatch(
    source,
    /playEntered|executeLuauInvoked|mutationToolInvoked|saveInvoked|publishInvoked/,
  );
  assert.deepEqual(STUDIO_MCP_READ_ONLY_SUBGATE_LIMITATIONS, [
    "Caller-supplied MCP and Studio identities do not prove executable signature, process ownership, or the exact place path.",
    "The outer Studio gate must independently review the process baseline and screenshot privacy before reporting success.",
  ]);
});

function requiredArguments(...extra) {
  return [
    "--mcp",
    "C:\\Tools\\StudioMCP.exe",
    "--studio-name",
    STUDIO_NAME,
    "--expected-studio-id",
    PHASE_STUDIO_ID,
    "--expected-fingerprint",
    "a".repeat(64),
    "--expected-source-count",
    "14",
    "--evidence-dir",
    "C:\\Evidence",
    ...extra,
  ];
}

function attachSyntheticChild(client) {
  const lifecycle = { paused: 0, removed: 0, destroyed: 0, killed: 0 };
  client.child = {
    stdout: {
      pause() {
        lifecycle.paused += 1;
      },
      removeAllListeners(eventName) {
        assert.equal(eventName, "data");
        lifecycle.removed += 1;
      },
      destroy() {
        lifecycle.destroyed += 1;
      },
    },
    kill() {
      lifecycle.killed += 1;
    },
  };
  return lifecycle;
}

test("arguments require a syntactically bounded caller-expected Studio ID", () => {
  assert.equal(parseArguments(requiredArguments()).expectedStudioId, PHASE_STUDIO_ID);

  const withoutIdentity = requiredArguments();
  withoutIdentity.splice(withoutIdentity.indexOf("--expected-studio-id"), 2);
  assert.throws(
    () => parseArguments(withoutIdentity),
    /Missing required argument --expected-studio-id/,
  );

  const invalidIdentity = requiredArguments();
  invalidIdentity[invalidIdentity.indexOf("--expected-studio-id") + 1] = "../not-an-id";
  assert.throws(() => parseArguments(invalidIdentity), /expected Studio ID has invalid syntax/);

  for (const invalidId of ["", "short", "--------", `${"a".repeat(128)}-b`]) {
    const invalid = requiredArguments();
    invalid[invalid.indexOf("--expected-studio-id") + 1] = invalidId;
    assert.throws(() => parseArguments(invalid), /expected Studio ID has invalid syntax/);
  }

  for (const invalidCount of ["0", "14junk", "01", "10001"]) {
    const invalid = requiredArguments();
    invalid[invalid.indexOf("--expected-source-count") + 1] = invalidCount;
    assert.throws(() => parseArguments(invalid), /expected source count is invalid/);
  }
});

function readOnlyTool(name, required = []) {
  return {
    name,
    inputSchema: { type: "object", required },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  };
}

test("allowlisted tools require exact non-destructive closed-world annotations", () => {
  const tools = [
    readOnlyTool("list_roblox_studios"),
    readOnlyTool("get_studio_state", ["studio_id"]),
    readOnlyTool("script_read", ["target_file", "studio_id"]),
    readOnlyTool("get_console_output", ["studio_id"]),
    readOnlyTool("screen_capture", ["capture_id", "studio_id"]),
  ];
  assert.equal(validateReadOnlyToolInventory(tools).size, tools.length);
  assert.throws(() => validateReadOnlyToolInventory([...tools, tools[0]]), /duplicate tool names/);

  for (const annotations of [
    { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    { readOnlyHint: true, destructiveHint: true, openWorldHint: false },
    { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    { readOnlyHint: true, destructiveHint: false },
  ]) {
    const changed = structuredClone(tools);
    changed[0].annotations = annotations;
    assert.throws(() => validateReadOnlyToolInventory(changed), /exact read-only annotations/);
  }
});

test("Studio selection binds the exact expected ID and name without requiring unadvertised mode", () => {
  const records = [
    { id: USER_STUDIO_ID, name: STUDIO_NAME, mode: "Edit" },
    { id: PHASE_STUDIO_ID, name: STUDIO_NAME },
  ];
  assert.equal(selectExpectedStudio(records, PHASE_STUDIO_ID, STUDIO_NAME).id, PHASE_STUDIO_ID);
  assert.throws(
    () => selectExpectedStudio(records, "99999999-aaaa-4bbb-8ccc-dddddddddddd", STUDIO_NAME),
    /caller-supplied expected ID; found 0/,
  );
  assert.throws(
    () => selectExpectedStudio(records, PHASE_STUDIO_ID, "UnrelatedPlace.rbxlx"),
    /unexpected name/,
  );
  assert.throws(
    () => selectExpectedStudio(records, PHASE_STUDIO_ID.toUpperCase(), STUDIO_NAME),
    /caller-supplied expected ID; found 0/,
  );
  assert.throws(
    () => selectExpectedStudio([...records, records[1]], PHASE_STUDIO_ID, STUDIO_NAME),
    /caller-supplied expected ID; found 2/,
  );
});

test("session-scoped Studio IDs are discovered by one unique exact name and then bind exactly", () => {
  const records = [
    { id: USER_STUDIO_ID, name: "Roblox Studio" },
    { id: PHASE_STUDIO_ID, name: STUDIO_NAME },
  ];
  const selected = selectExpectedStudio(records, SESSION_DISCOVERY_STUDIO_ID, STUDIO_NAME);
  assert.equal(selected.id, PHASE_STUDIO_ID);
  assert.equal(selectExpectedStudio(records, selected.id, STUDIO_NAME).id, PHASE_STUDIO_ID);
  assert.throws(
    () =>
      selectExpectedStudio(
        [...records, { id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", name: STUDIO_NAME }],
        SESSION_DISCOVERY_STUDIO_ID,
        STUDIO_NAME,
      ),
    /exact caller-supplied name for session discovery; found 2/,
  );
  assert.throws(
    () => selectExpectedStudio(records, SESSION_DISCOVERY_STUDIO_ID, "MissingPlace.rbxlx"),
    /exact caller-supplied name for session discovery; found 0/,
  );
});

test("Edit-mode verification accepts only reviewed scalar fields with one exact value", () => {
  assert.equal(
    requireExactEditMode({
      mode: "Edit",
      availableDataModels: ["Edit"],
      focusedDataModel: "edit",
    }),
    "Edit",
  );
  assert.equal(requireExactEditMode({ dataModelType: "EDIT" }), "Edit");

  for (const unsafeState of [
    { mode: "Server", availableDataModels: ["Edit"] },
    { mode: "Play", focusedDataModel: "Client", availableDataModels: ["Edit"] },
    { mode: "Edit", focusedDataModel: "Server" },
    { availableDataModels: ["Edit"] },
    { description: "Edit context available" },
    { result: { mode: "Edit" } },
    { mode: "Editing" },
    { mode: " Edit " },
  ]) {
    assert.throws(() => requireExactEditMode(unsafeState), /unambiguous Edit mode/);
  }
  assert.throws(() => requireExactEditMode({ mode: ["Edit"] }), /must be a non-empty scalar mode/);
});

test("Studio state accepts the exact official text format without substring inference", () => {
  const officialText = {
    content: [
      {
        type: "text",
        text: "- Current Studio Mode: Edit\n- Available DataModels: Edit\n- Focused DataModel in the viewport: Edit",
      },
    ],
    isError: false,
  };
  assert.equal(requireExactEditMode(extractStudioStateEvidence(officialText)), "Edit");

  for (const unsafeResult of [
    {
      content: [
        {
          type: "text",
          text: "- Current Studio Mode: Server\n- Available DataModels: Edit, Server\n- Focused DataModel in the viewport: Server",
        },
      ],
    },
    { content: [{ type: "text", text: "Edit context available" }] },
    {
      content: [
        { type: "text", text: "- Current Studio Mode: Edit" },
        { type: "text", text: "Edit" },
      ],
    },
    {
      content: [
        {
          type: "text",
          text: "- Current Studio Mode: Edit\n- Available DataModels: Client\n- Focused DataModel in the viewport: Edit",
        },
      ],
    },
  ]) {
    assert.throws(
      () => requireExactEditMode(extractStudioStateEvidence(unsafeResult)),
      /Edit mode|reviewed official format|exactly one reviewed text payload|Edit DataModel/,
    );
  }
});

test("sanitized fixtures preserve the reviewed wire shapes without runtime identities", () => {
  assert.equal(scriptReadFixtureDocument.fixtureVersion, 1);
  assert.equal(scriptReadFixtureDocument.fixtures.length, 2);
  const serialized = JSON.stringify(scriptReadFixtureDocument);
  assert.equal(
    /C:\\Users|local-account-name|studio_id|processId/i.test(serialized),
    false,
    "Sanitized fixture contains a prohibited private identity or path field.",
  );
  assert.equal(
    /[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i.test(serialized),
    false,
    "Sanitized fixture contains a prohibited runtime UUID.",
  );

  for (const fixture of scriptReadFixtureDocument.fixtures) {
    assert.deepEqual(Object.keys(fixture.wireResponse).sort(), ["id", "jsonrpc", "result"]);
    const actual = parseScriptReadWireResponse(fixture.wireResponse, fixture.wireResponse.id);
    assert.deepEqual(actual, parseScriptReadResult(fixture.wireResponse.result));
    for (const [key, value] of Object.entries(fixture.expected)) {
      assert.deepEqual(actual[key], value, `${fixture.id} ${key}`);
    }
    assert.equal(fixture.metadata.toolName, "script_read");
    assert.equal(fixture.metadata.responseShapeId, actual.shapeId);
  }
});

test("script_read wire responses require the exact JSON-RPC success envelope", () => {
  const fixture = scriptReadFixtureDocument.fixtures.find(
    (entry) => entry.id === "current-runtime-padded-numbered-text-v1",
  );
  assert.notEqual(fixture, undefined);
  const wireResponse = fixture.wireResponse;
  const privateErrorMarker = "DO_NOT_EXPOSE_WIRE_ERROR_32d1";
  const cases = [
    [{ ...wireResponse, authority: "write" }, wireResponse.id, "unknown-wire-envelope"],
    [{ ...wireResponse, jsonrpc: "1.0" }, wireResponse.id, "unknown-wire-envelope"],
    [{ jsonrpc: "2.0", result: wireResponse.result }, wireResponse.id, "unknown-wire-envelope"],
    [
      { ...wireResponse, error: { code: -32_000, message: privateErrorMarker } },
      wireResponse.id,
      "unknown-wire-envelope",
    ],
    [wireResponse, wireResponse.id + 1, "response-id-mismatch"],
    [wireResponse, 0, "invalid-expected-response-id"],
    [
      {
        jsonrpc: "2.0",
        id: wireResponse.id,
        error: { code: -32_000, message: privateErrorMarker },
      },
      wireResponse.id,
      "wire-error-response",
    ],
  ];
  for (const [response, expectedId, reason] of cases) {
    assert.throws(
      () => parseScriptReadWireResponse(response, expectedId),
      (error) => {
        assert.equal(error.reason, reason);
        assert.doesNotMatch(error.message, new RegExp(privateErrorMarker));
        assert.doesNotMatch(String(error.stack), new RegExp(privateErrorMarker));
        return true;
      },
    );
  }
});

test("SourceFingerprint evidence preserves the complete canonical final newline", () => {
  const digest = "a".repeat(64);
  const expected = expectedSourceFingerprintScript(digest, 14);
  assert.equal(expected.endsWith("\n"), true);
  const lines = expected.split("\n");
  const legacyNumbered = lines.map((line, index) => `${String(index + 1)}→${line}`).join("\n");
  const currentNumbered = lines.map((line, index) => paddedLine(index + 1, line)).join("\n");
  assert.equal(extractExactScriptReadSource(textScriptRead(legacyNumbered)), expected);
  assert.equal(extractExactScriptReadSource(textScriptRead(currentNumbered)), expected);
  assert.equal(
    parseExactSourceFingerprintResult(textScriptRead(currentNumbered), digest, 14).source,
    expected,
  );

  const shiftedNumbered = lines.map((line, index) => paddedLine(index + 50, line)).join("\n");
  requireScriptReadError(
    () => parseExactSourceFingerprintResult(textScriptRead(shiftedNumbered), digest, 14),
    "range-mismatch",
  );

  for (const unsafeResult of [
    textScriptRead(`1→-- ${digest}\n2→sourceFileCount = 14`),
    textScriptRead(`${legacyNumbered}\n10→-- extra`),
    textScriptRead(legacyNumbered.replace("8→", "9→")),
    { content: [{ type: "text", text: legacyNumbered }], isError: false, structuredContent: {} },
    {
      content: [
        { type: "text", text: legacyNumbered },
        { type: "text", text: "duplicate" },
      ],
      isError: false,
    },
  ]) {
    assert.throws(() => {
      const actual = extractExactScriptReadSource(unsafeResult);
      if (actual !== expected) throw new Error("exact fingerprint mismatch");
    });
  }
});

test("script_read normalization preserves single, multiline, empty, and range semantics", () => {
  const single = parseScriptReadResult(textScriptRead("1→return true"));
  assert.deepEqual(
    {
      source: single.source,
      startLine: single.startLine,
      endLine: single.endLine,
      representedLineCount: single.representedLineCount,
      newlineRepresentation: single.newlineRepresentation,
      hasFinalNewline: single.hasFinalNewline,
    },
    {
      source: "return true",
      startLine: 1,
      endLine: 1,
      representedLineCount: 1,
      newlineRepresentation: "none",
      hasFinalNewline: false,
    },
  );

  const rangedText = [paddedLine(7, "alpha"), paddedLine(8, "beta"), paddedLine(9, "")].join("\n");
  const ranged = parseScriptReadResult(textScriptRead(rangedText), {
    expectedStartLine: 7,
    expectedEndLine: 9,
  });
  assert.equal(ranged.source, "alpha\nbeta\n");
  assert.equal(ranged.shapeId, "studio-mcp.script-read.padded-numbered-text.v1");
  assert.equal(ranged.hasFinalNewline, true);

  const sixColumnTransition = parseScriptReadResult(
    textScriptRead(`${paddedLine(99_999, "before")}\n${paddedLine(100_000, "after")}`),
    { expectedStartLine: 99_999, expectedEndLine: 100_000 },
  );
  assert.equal(sixColumnTransition.source, "before\nafter");
  assert.equal(sixColumnTransition.shapeId, "studio-mcp.script-read.padded-numbered-text.v1");
  const sixDigitOverlap = parseScriptReadResult(
    textScriptRead(`${String(MAX_SCRIPT_READ_LINE_NUMBER)}→maximum`),
  );
  assert.equal(sixDigitOverlap.startLine, MAX_SCRIPT_READ_LINE_NUMBER);
  assert.equal(sixDigitOverlap.source, "maximum");
  assert.equal(
    sixDigitOverlap.shapeId,
    "studio-mcp.script-read.six-column-numbered-text-overlap.v1",
  );

  const emptyCompatibilitySource = parseScriptReadResult(textScriptRead("1→"));
  assert.equal(emptyCompatibilitySource.source, "");
  assert.equal(emptyCompatibilitySource.sourceBytes, 0);
  assert.equal(emptyCompatibilitySource.representedLineCount, 1);
});

test("script_read rejects malformed line sequences and inconsistent ranges", () => {
  const cases = [
    [textScriptRead("1→a\n1→b"), undefined, "duplicate-line-number"],
    [textScriptRead("1→a\n3→b"), undefined, "missing-line"],
    [textScriptRead("2→a\n1→b"), undefined, "reversed-line-order"],
    [textScriptRead("-1→a"), undefined, "malformed-numbered-line"],
    [textScriptRead("01→a"), undefined, "malformed-numbered-line"],
    [textScriptRead("9007199254740992→a"), undefined, "line-number-out-of-range"],
    [
      textScriptRead(`${String(MAX_SCRIPT_READ_LINE_NUMBER + 1)}→a`),
      undefined,
      "line-number-out-of-range",
    ],
    [textScriptRead("    1→a"), undefined, "malformed-numbered-line"],
    [textScriptRead(`${paddedLine(1, "a")}\n2→b`), undefined, "malformed-numbered-line"],
    [
      textScriptRead(`${paddedLine(7, "a")}\n${paddedLine(8, "b")}`),
      { expectedStartLine: 7, expectedEndLine: 9 },
      "range-mismatch",
    ],
  ];
  for (const [result, options, reason] of cases) {
    requireScriptReadError(() => parseScriptReadResult(result, options), reason);
  }
});

test("script_read rejects unknown envelopes, blocks, fields, and newline encodings", () => {
  const cases = [
    [null, "unknown-envelope"],
    [[], "unknown-envelope"],
    [
      { content: [{ type: "text", text: "1→a" }], isError: false, authority: "write" },
      "unknown-envelope",
    ],
    [
      { content: [{ type: "text", text: "1→a", uri: "private" }], isError: false },
      "unknown-content-fields",
    ],
    [{ content: [{ type: "image", data: "AA==" }], isError: false }, "unknown-content-fields"],
    [{ content: [{ type: "image", text: "1→a" }], isError: false }, "unsupported-content-block"],
    [{ content: [{ type: "text", text: "" }], isError: false }, "missing-source-content"],
    [{ content: [], isError: false }, "conflicting-source-blocks"],
    [
      {
        content: [
          { type: "text", text: "1→a" },
          { type: "text", text: "1→b" },
        ],
        isError: false,
      },
      "conflicting-source-blocks",
    ],
    [{ content: [{ type: "text", text: "1→a" }], isError: true }, "tool-error"],
    [textScriptRead("1→a\r\n2→b"), "unsupported-newline-representation"],
    [textScriptRead("1→a\n"), "unsupported-newline-representation"],
  ];
  for (const [result, reason] of cases) {
    requireScriptReadError(() => parseScriptReadResult(result), reason);
  }
});

test("script_read enforces result, source, string, line-count, and depth bounds", () => {
  const atSourceLimit = parseScriptReadResult(
    textScriptRead(`1→${"x".repeat(MAX_SCRIPT_READ_SOURCE_BYTES)}`),
  );
  assert.equal(atSourceLimit.sourceBytes, MAX_SCRIPT_READ_SOURCE_BYTES);
  requireScriptReadError(
    () =>
      parseScriptReadResult(textScriptRead(`1→${"x".repeat(MAX_SCRIPT_READ_SOURCE_BYTES + 1)}`)),
    "oversized-source",
  );
  requireScriptReadError(
    () =>
      parseScriptReadResult(textScriptRead(`1→${"x".repeat(MAX_SCRIPT_READ_STRING_BYTES + 1)}`)),
    "oversized-string",
  );
  requireScriptReadError(
    () =>
      parseScriptReadResult(textScriptRead(`1→${"x".repeat(MAX_SCRIPT_READ_RESULT_BYTES + 1)}`)),
    "oversized-result",
  );

  const tooManyLines = Array.from(
    { length: MAX_SCRIPT_READ_LINES + 1 },
    (_, index) => `${String(index + 1)}→`,
  ).join("\n");
  requireScriptReadError(
    () => parseScriptReadResult(textScriptRead(tooManyLines)),
    "line-count-out-of-range",
  );

  const deep = {};
  let cursor = deep;
  for (let depth = 0; depth < MAX_SCRIPT_READ_DEPTH + 2; depth += 1) {
    cursor.child = {};
    cursor = cursor.child;
  }
  requireScriptReadError(
    () =>
      parseScriptReadResult({
        content: [{ type: "text", text: "1→safe" }],
        isError: false,
        extra: deep,
      }),
    "excess-nesting",
  );
});

test("script_read errors are structured and never include raw source", () => {
  const privateSourceMarker = "DO_NOT_EXPOSE_PRIVATE_SOURCE_7f56";
  assert.throws(
    () => parseScriptReadResult(textScriptRead(`1→safe\n3→${privateSourceMarker}`)),
    (error) => {
      assert.equal(error.code, "RBX_PHASE10B_STUDIO_MCP_SUBGATE_FAILED");
      assert.equal(error.reason, "missing-line");
      assert.equal(error.shapeId, "studio-mcp.script-read.numbered-text.v1");
      assert.doesNotMatch(error.message, new RegExp(privateSourceMarker));
      assert.doesNotMatch(String(error.stack), new RegExp(privateSourceMarker));
      return true;
    },
  );

  const cyclic = textScriptRead(`1→${privateSourceMarker}`);
  cyclic.loop = cyclic;
  requireScriptReadError(() => parseScriptReadResult(cyclic), "unserializable-response");
});

test("evidence persistence removes an orphan screenshot when JSON persistence fails", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "rbx-phase10b-evidence-"));
  t.after(async () => {
    await rm(directory, { recursive: true, force: true });
  });
  const screenshotPath = path.join(directory, "capture.png");
  const evidencePath = path.join(directory, "evidence.json");
  await writeFile(evidencePath, "existing evidence", { flag: "wx" });

  await assert.rejects(
    persistEvidencePair({
      screenshotPath,
      screenshotBytes: Buffer.from("synthetic screenshot"),
      evidencePath,
      evidenceText: "replacement evidence",
    }),
    { code: "EEXIST" },
  );
  await assert.rejects(access(screenshotPath), { code: "ENOENT" });
  assert.equal(await readFile(evidencePath, "utf8"), "existing evidence");
});

test("oversized stdout fails the transport once, clears retained bytes, and stops the child", async () => {
  const client = new JsonlMcpClient("unused.exe");
  const lifecycle = attachSyntheticChild(client);
  const pending = new Promise((_resolve, reject) => {
    client.pending.set("1", { method: "synthetic", resolve: () => {}, reject });
  });
  const rejected = assert.rejects(pending, /stdout exceeded the bounded line buffer/);

  client.receive("x".repeat(MAX_LINE_BYTES + 1));
  await rejected;
  assert.equal(client.stdoutBuffer, "");
  assert.equal(client.pending.size, 0);
  assert.match(client.transportError.message, /bounded line buffer/);
  assert.deepEqual(lifecycle, { paused: 1, removed: 1, destroyed: 1, killed: 1 });

  client.receive("later bytes must be ignored");
  assert.equal(client.stdoutBuffer, "");
  assert.deepEqual(lifecycle, { paused: 1, removed: 1, destroyed: 1, killed: 1 });
  assert.throws(() => client.write({ jsonrpc: "2.0" }), /bounded line buffer/);
  await assert.rejects(client.request("tools/list"), /bounded line buffer/);
  assert.equal(client.pending.size, 0);
});

test("invalid JSONL and oversized completed messages are fatal framing errors", () => {
  for (const message of [
    "{not-json}\n",
    '{"jsonrpc":"2.0"\n',
    `${"x".repeat(MAX_LINE_BYTES + 1)}\n`,
  ]) {
    const client = new JsonlMcpClient("unused.exe");
    const lifecycle = attachSyntheticChild(client);
    client.receive(message);
    assert.equal(client.stdoutBuffer, "");
    assert.notEqual(client.transportError, null);
    assert.deepEqual(lifecycle, { paused: 1, removed: 1, destroyed: 1, killed: 1 });
  }
});

test("JSONL transport accepts only strict JSON-RPC response envelopes and redacts errors", async () => {
  const successClient = new JsonlMcpClient("unused.exe");
  const expectedResult = { content: [{ type: "text", text: "1→safe" }], isError: false };
  const success = new Promise((resolve, reject) => {
    successClient.pending.set("1", { method: "tools/call", resolve, reject });
  });
  successClient.receive(`${JSON.stringify({ jsonrpc: "2.0", id: 1, result: expectedResult })}\n`);
  assert.deepEqual(await success, expectedResult);
  assert.equal(successClient.transportError, null);

  const privateErrorMarker = "DO_NOT_EXPOSE_TRANSPORT_ERROR_a781";
  const errorClient = new JsonlMcpClient("unused.exe");
  const errorResponse = new Promise((resolve, reject) => {
    errorClient.pending.set("1", { method: "tools/call", resolve, reject });
  });
  const redactedRejection = assert.rejects(errorResponse, (error) => {
    assert.match(error.message, /JSON-RPC error \(code=-32000\)/);
    assert.doesNotMatch(error.message, new RegExp(privateErrorMarker));
    assert.doesNotMatch(String(error.stack), new RegExp(privateErrorMarker));
    return true;
  });
  errorClient.receive(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32_000, message: privateErrorMarker },
    })}\n`,
  );
  await redactedRejection;
  assert.equal(errorClient.transportError, null);

  const malformedResponses = [
    null,
    [{ jsonrpc: "2.0", id: 1, result: expectedResult }],
    { jsonrpc: "2.0", id: 1, result: expectedResult, authority: "write" },
    { jsonrpc: "1.0", id: 1, result: expectedResult },
    { jsonrpc: "2.0", result: expectedResult },
    {
      jsonrpc: "2.0",
      id: 1,
      result: expectedResult,
      error: { code: -32_000, message: privateErrorMarker },
    },
    { jsonrpc: "2.0", id: "1", result: expectedResult },
  ];
  for (const response of malformedResponses) {
    const client = new JsonlMcpClient("unused.exe");
    const lifecycle = attachSyntheticChild(client);
    const pending = new Promise((resolve, reject) => {
      client.pending.set("1", { method: "tools/call", resolve, reject });
    });
    const rejected = assert.rejects(pending, (error) => {
      assert.match(error.message, /invalid JSON-RPC message envelope/);
      assert.doesNotMatch(error.message, new RegExp(privateErrorMarker));
      assert.doesNotMatch(String(error.stack), new RegExp(privateErrorMarker));
      return true;
    });
    client.receive(`${JSON.stringify(response)}\n`);
    await rejected;
    assert.notEqual(client.transportError, null);
    assert.deepEqual(lifecycle, { paused: 1, removed: 1, destroyed: 1, killed: 1 });
  }
});

test("JSONL transport validates notifications and promptly answers server ping", () => {
  const client = new JsonlMcpClient("unused.exe");
  const outbound = [];
  client.write = (message) => outbound.push(message);

  client.receive(
    `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" })}\n`,
  );
  client.receive(
    `${JSON.stringify({
      jsonrpc: "2.0",
      method: "notifications/progress",
      params: { progress: 1, progressToken: "safe-token" },
    })}\n`,
  );
  client.receive(`${JSON.stringify({ jsonrpc: "2.0", id: "ping-1", method: "ping" })}\n`);

  assert.equal(client.transportError, null);
  assert.deepEqual(outbound, [{ jsonrpc: "2.0", id: "ping-1", result: {} }]);
});

test("JSONL transport rejects malformed id-less messages and unsupported server requests", () => {
  const malformedMessages = [
    {},
    { jsonrpc: "1.0", method: "notifications/synthetic" },
    { jsonrpc: "2.0", method: 7 },
    { jsonrpc: "2.0", method: "notifications/synthetic", params: [] },
    { jsonrpc: "2.0", method: "notifications/synthetic", authority: "write" },
    { jsonrpc: "2.0", id: null, method: "ping" },
  ];
  for (const message of malformedMessages) {
    const client = new JsonlMcpClient("unused.exe");
    client.receive(`${JSON.stringify(message)}\n`);
    assert.match(client.transportError?.message ?? "", /invalid JSON-RPC message envelope/);
  }

  const unsupportedRequestClient = new JsonlMcpClient("unused.exe");
  unsupportedRequestClient.receive(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: "request-1",
      method: "sampling/createMessage",
      params: {},
    })}\n`,
  );
  assert.match(
    unsupportedRequestClient.transportError?.message ?? "",
    /unsupported server request/,
  );
});

test("one stdout chunk may contain several individually bounded JSONL messages", () => {
  const client = new JsonlMcpClient("unused.exe");
  const message = JSON.stringify({
    jsonrpc: "2.0",
    method: "notifications/synthetic",
    params: { padding: "x".repeat(Math.floor(MAX_LINE_BYTES / 2)) },
  });
  client.receive(`${message}\n${message}\n${message}\n`);
  assert.equal(client.stdoutBuffer, "");
  assert.equal(client.transportError, null);
});
