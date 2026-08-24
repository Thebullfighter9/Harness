import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_LINE_BYTES = 1_048_576;
export const MAX_SCRIPT_READ_RESULT_BYTES = 524_288;
export const MAX_SCRIPT_READ_SOURCE_BYTES = 262_144;
export const MAX_SCRIPT_READ_STRING_BYTES = 393_216;
export const MAX_SCRIPT_READ_LINES = 10_000;
export const MAX_SCRIPT_READ_DEPTH = 8;
export const MAX_SCRIPT_READ_NODES = 4_096;
export const MAX_SCRIPT_READ_LINE_NUMBER = 999_999;
export const STUDIO_MCP_READ_ONLY_SUBGATE_MARKER =
  "RBX_PHASE10B_STUDIO_MCP_READ_ONLY_SUBGATE_PASSED";
export const STUDIO_MCP_READ_ONLY_SUBGATE_LIMITATIONS = Object.freeze([
  "Caller-supplied MCP and Studio identities do not prove executable signature, process ownership, or the exact place path.",
  "The outer Studio gate must independently review the process baseline and screenshot privacy before reporting success.",
]);
const MAX_STDERR_BYTES = 65_536;
const REQUEST_TIMEOUT_MS = 15_000;
const REGISTRATION_SETTLE_MS = 5_000;
const EXIT_TIMEOUT_MS = 5_000;
const SAFE_TOOL_NAMES = Object.freeze([
  "list_roblox_studios",
  "get_studio_state",
  "script_read",
  "get_console_output",
  "screen_capture",
]);
const REQUIRED_TOOL_INPUTS = Object.freeze({
  list_roblox_studios: [],
  get_studio_state: ["studio_id"],
  script_read: ["studio_id", "target_file"],
  get_console_output: ["studio_id"],
  screen_capture: ["capture_id", "studio_id"],
});
const SUPPORTED_PROTOCOL_VERSIONS = new Set([
  "2026-07-28",
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
]);
const STUDIO_ID_PATTERN = /^(?=.{8,128}$)[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)*$/;
export const SESSION_DISCOVERY_STUDIO_ID = "discover-exact-name";
const CURRENT_MODE_KEYS = new Set(["mode", "datamodel_type", "dataModelType", "focusedDataModel"]);
const SCRIPT_READ_PADDED_SHAPE = "studio-mcp.script-read.padded-numbered-text.v1";
const SCRIPT_READ_NUMBERED_SHAPE = "studio-mcp.script-read.numbered-text.v1";
const SCRIPT_READ_SIX_COLUMN_OVERLAP_SHAPE =
  "studio-mcp.script-read.six-column-numbered-text-overlap.v1";

function fail(message) {
  const error = new Error(message);
  error.code = "RBX_PHASE10B_STUDIO_MCP_SUBGATE_FAILED";
  return error;
}

function scriptReadFail(reason, shapeId = "unknown") {
  const error = fail(`script_read payload validation failed (${reason}).`);
  error.reason = reason;
  error.shapeId = shapeId;
  return error;
}

function hasExactKeys(object, expected) {
  const actual = Object.keys(object).sort();
  const sortedExpected = [...expected].sort();
  return (
    actual.length === sortedExpected.length &&
    actual.every((value, index) => value === sortedExpected[index])
  );
}

function invalidJsonRpcMessageEnvelope() {
  return fail("Studio MCP emitted an invalid JSON-RPC message envelope.");
}

function invalidJsonRpcResponseEnvelope() {
  return fail("Studio MCP emitted an invalid JSON-RPC response envelope.");
}

function isJsonRpcRequestId(value) {
  return typeof value === "string" || Number.isSafeInteger(value);
}

function hasValidJsonRpcParams(message) {
  if (!Object.hasOwn(message, "params")) return true;
  return (
    message.params !== null && typeof message.params === "object" && !Array.isArray(message.params)
  );
}

function parseJsonRpcMessageEnvelope(message) {
  if (message === null || typeof message !== "object" || Array.isArray(message)) {
    throw invalidJsonRpcMessageEnvelope();
  }
  const hasId = Object.hasOwn(message, "id");
  const hasMethod = Object.hasOwn(message, "method");
  const hasResult = Object.hasOwn(message, "result");
  const hasError = Object.hasOwn(message, "error");

  if (hasMethod) {
    const expectedKeys = hasId
      ? Object.hasOwn(message, "params")
        ? ["id", "jsonrpc", "method", "params"]
        : ["id", "jsonrpc", "method"]
      : Object.hasOwn(message, "params")
        ? ["jsonrpc", "method", "params"]
        : ["jsonrpc", "method"];
    if (
      message.jsonrpc !== "2.0" ||
      typeof message.method !== "string" ||
      message.method.length === 0 ||
      hasResult ||
      hasError ||
      !hasExactKeys(message, expectedKeys) ||
      !hasValidJsonRpcParams(message)
    ) {
      throw invalidJsonRpcMessageEnvelope();
    }
    if (!hasId) {
      return Object.freeze({ kind: "notification", method: message.method });
    }
    if (!isJsonRpcRequestId(message.id)) throw invalidJsonRpcMessageEnvelope();
    return Object.freeze({ id: message.id, kind: "request", method: message.method });
  }

  if (
    message.jsonrpc !== "2.0" ||
    !Number.isSafeInteger(message.id) ||
    message.id < 1 ||
    hasResult === hasError
  ) {
    throw invalidJsonRpcMessageEnvelope();
  }

  if (hasResult) {
    if (!hasExactKeys(message, ["id", "jsonrpc", "result"])) {
      throw invalidJsonRpcMessageEnvelope();
    }
    return Object.freeze({ id: message.id, kind: "success", result: message.result });
  }

  if (!hasExactKeys(message, ["error", "id", "jsonrpc"])) {
    throw invalidJsonRpcMessageEnvelope();
  }
  const error = message.error;
  if (error === null || typeof error !== "object" || Array.isArray(error)) {
    throw invalidJsonRpcMessageEnvelope();
  }
  const errorKeysAreValid =
    hasExactKeys(error, ["code", "message"]) || hasExactKeys(error, ["code", "data", "message"]);
  if (
    !errorKeysAreValid ||
    !Number.isSafeInteger(error.code) ||
    typeof error.message !== "string" ||
    error.message.length === 0
  ) {
    throw invalidJsonRpcMessageEnvelope();
  }
  return Object.freeze({ code: error.code, id: message.id, kind: "error" });
}

function parseJsonRpcResponseEnvelope(message) {
  let envelope;
  try {
    envelope = parseJsonRpcMessageEnvelope(message);
  } catch {
    throw invalidJsonRpcResponseEnvelope();
  }
  if (envelope.kind !== "success" && envelope.kind !== "error") {
    throw invalidJsonRpcResponseEnvelope();
  }
  return envelope;
}

export async function persistEvidencePair({
  screenshotPath,
  screenshotBytes,
  evidencePath,
  evidenceText,
}) {
  await writeFile(screenshotPath, screenshotBytes, { flag: "wx" });
  try {
    await writeFile(evidencePath, evidenceText, { flag: "wx" });
  } catch (error) {
    try {
      await unlink(screenshotPath);
    } catch (cleanupError) {
      const combined = fail(
        `Evidence persistence failed and screenshot cleanup also failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`,
      );
      combined.cause = error;
      throw combined;
    }
    throw error;
  }
}

export function parseArguments(argv) {
  const values = new Map();
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!key?.startsWith("--") || value === undefined) {
      throw fail(`Invalid argument at position ${index + 1}.`);
    }
    if (values.has(key)) throw fail(`Duplicate argument ${key}.`);
    values.set(key, value);
  }

  const required = [
    "--mcp",
    "--studio-name",
    "--expected-studio-id",
    "--expected-fingerprint",
    "--expected-source-count",
    "--evidence-dir",
  ];
  for (const key of required) {
    if (!values.has(key)) throw fail(`Missing required argument ${key}.`);
  }

  const expectedFingerprint = values.get("--expected-fingerprint");
  if (!/^[a-f0-9]{64}$/.test(expectedFingerprint)) {
    throw fail("The expected fingerprint must be a lowercase SHA-256 digest.");
  }
  const expectedSourceCountText = values.get("--expected-source-count");
  if (!/^(?:[1-9]\d{0,3}|10000)$/.test(expectedSourceCountText)) {
    throw fail("The expected source count is invalid.");
  }
  const expectedSourceCount = Number(expectedSourceCountText);
  if (
    !Number.isSafeInteger(expectedSourceCount) ||
    expectedSourceCount < 1 ||
    expectedSourceCount > 10_000
  ) {
    throw fail("The expected source count is invalid.");
  }
  const expectedStudioId = values.get("--expected-studio-id");
  if (!STUDIO_ID_PATTERN.test(expectedStudioId)) {
    throw fail("The expected Studio ID has invalid syntax.");
  }

  return Object.freeze({
    mcpPath: path.resolve(values.get("--mcp")),
    studioName: values.get("--studio-name"),
    expectedStudioId,
    expectedFingerprint,
    expectedSourceCount,
    evidenceDirectory: path.resolve(values.get("--evidence-dir")),
  });
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function utf8Bytes(value) {
  return Buffer.byteLength(value, "utf8");
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function withTimeout(promise, milliseconds, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(fail(message)), milliseconds);
    }),
  ]).finally(() => clearTimeout(timer));
}

function assertObject(value, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw fail(`${label} must be an object.`);
  }
  return value;
}

function parseJsonText(text) {
  if (typeof text !== "string" || text.length === 0) return null;
  try {
    return JSON.parse(text);
  } catch {
    const firstObject = text.indexOf("{");
    const lastObject = text.lastIndexOf("}");
    if (firstObject >= 0 && lastObject > firstObject) {
      try {
        return JSON.parse(text.slice(firstObject, lastObject + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function structuredToolResult(result) {
  const object = assertObject(result, "tool result");
  if (object.isError === true) throw fail("Studio MCP returned an error tool result.");
  if (object.structuredContent !== undefined) return object.structuredContent;
  if (!Array.isArray(object.content)) return object;
  for (const item of object.content) {
    if (item?.type === "text") {
      const parsed = parseJsonText(item.text);
      if (parsed !== null) return parsed;
    }
  }
  return object;
}

export function findStudioRecords(value, records = [], seen = new Set()) {
  if (value === null || typeof value !== "object" || seen.has(value)) return records;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) findStudioRecords(item, records, seen);
    return records;
  }

  const id = value.id ?? value.studio_id ?? value.studioId;
  const name = value.name ?? value.studio_name ?? value.studioName;
  if (typeof id === "string" && typeof name === "string") {
    records.push({
      id,
      name,
      mode: value.mode ?? value.datamodel_type ?? value.dataModelType ?? null,
      active: value.active ?? value.is_active ?? value.isActive ?? null,
      original: value,
    });
  }
  for (const child of Object.values(value)) findStudioRecords(child, records, seen);
  return records;
}

export function selectExpectedStudio(records, expectedStudioId, expectedName) {
  if (!STUDIO_ID_PATTERN.test(expectedStudioId)) {
    throw fail("The expected Studio ID has invalid syntax.");
  }
  const discoverWithinSession = expectedStudioId === SESSION_DISCOVERY_STUDIO_ID;
  const matching = records.filter((record) =>
    discoverWithinSession
      ? STUDIO_ID_PATTERN.test(record.id) && record.name === expectedName
      : record.id === expectedStudioId,
  );
  if (matching.length !== 1) {
    throw fail(
      discoverWithinSession
        ? `Expected exactly one Studio matching the exact caller-supplied name for session discovery; found ${matching.length}.`
        : `Expected exactly one Studio matching the caller-supplied expected ID; found ${matching.length}.`,
    );
  }
  const selected = matching[0];
  if (!STUDIO_ID_PATTERN.test(selected.id)) {
    throw fail("Studio MCP returned an invalid Studio ID.");
  }
  if (selected.name !== expectedName) {
    throw fail("The expected Studio ID is registered under an unexpected name.");
  }
  return selected;
}

function collectCurrentModes(value) {
  const object = assertObject(value, "Studio mode evidence");
  const modes = [];
  for (const [key, child] of Object.entries(object)) {
    if (CURRENT_MODE_KEYS.has(key)) {
      if (typeof child !== "string" || child.length === 0) {
        throw fail(`Studio state field ${key} must be a non-empty scalar mode.`);
      }
      modes.push(child.toLowerCase());
    }
  }
  return modes;
}

export function requireExactEditMode(value, label = "Studio state") {
  const currentModes = new Set(collectCurrentModes(value));
  if (currentModes.size !== 1 || !currentModes.has("edit")) {
    const observed = [...currentModes].sort().join(", ") || "none";
    throw fail(`${label} did not prove one unambiguous Edit mode (observed: ${observed}).`);
  }
  return "Edit";
}

export function extractStudioStateEvidence(result) {
  const object = assertObject(result, "get_studio_state result");
  if (object.isError === true) throw fail("Studio MCP returned an error tool result.");
  if (object.structuredContent !== undefined) return object.structuredContent;
  if (!Array.isArray(object.content)) return object;

  const textItems = object.content.filter((item) => item?.type === "text");
  if (textItems.length !== 1 || typeof textItems[0].text !== "string") {
    throw fail("Studio state must contain exactly one reviewed text payload.");
  }
  const text = textItems[0].text;
  try {
    return assertObject(JSON.parse(text), "Studio state JSON payload");
  } catch (error) {
    if (error?.code === "RBX_PHASE10B_STUDIO_MCP_SUBGATE_FAILED") throw error;
  }

  const match =
    /^- Current Studio Mode: (Edit|Client|Server)\r?\n- Available DataModels: (Edit|Client|Server)(?:, (Edit|Client|Server))*\r?\n- Focused DataModel in the viewport: (Edit|Client|Server)$/.exec(
      text,
    );
  if (match === null) throw fail("Studio state text did not match the reviewed official format.");
  const availableLine = text.split(/\r?\n/)[1];
  const availableModes = availableLine.slice("- Available DataModels: ".length).split(", ");
  if (!availableModes.includes("Edit")) {
    throw fail("Studio state did not advertise the Edit DataModel.");
  }
  return { mode: match[1], focusedDataModel: match.at(-1) };
}

export function expectedSourceFingerprintScript(digest, sourceFileCount) {
  if (!/^[a-f0-9]{64}$/.test(digest)) {
    throw fail("The expected fingerprint must be a lowercase SHA-256 digest.");
  }
  if (!Number.isSafeInteger(sourceFileCount) || sourceFileCount < 1 || sourceFileCount > 10_000) {
    throw fail("The expected source count is invalid.");
  }
  return `--!strict
-- Generated by scripts/Update-SourceFingerprint.ps1. Do not edit by hand.

return {
\talgorithm = "SHA-256",
\tdigest = "${digest}",
\tschemaVersion = 1,
\tsourceFileCount = ${sourceFileCount},
}
`;
}

function requireExactKeys(object, expected, reason, shapeId = "unknown") {
  if (!hasExactKeys(object, expected)) throw scriptReadFail(reason, shapeId);
}

function inspectScriptReadBounds(value) {
  let nodes = 0;
  let maximumDepth = 0;
  let maximumStringBytes = 0;
  const visit = (child, depth) => {
    nodes += 1;
    maximumDepth = Math.max(maximumDepth, depth);
    if (nodes > MAX_SCRIPT_READ_NODES) throw scriptReadFail("excess-nodes");
    if (depth > MAX_SCRIPT_READ_DEPTH) throw scriptReadFail("excess-nesting");
    if (typeof child === "string") {
      const bytes = utf8Bytes(child);
      maximumStringBytes = Math.max(maximumStringBytes, bytes);
      if (bytes > MAX_SCRIPT_READ_STRING_BYTES) throw scriptReadFail("oversized-string");
      return;
    }
    if (child === null || typeof child !== "object") return;
    if (Array.isArray(child)) {
      if (child.length > MAX_SCRIPT_READ_LINES) throw scriptReadFail("oversized-array");
      for (const item of child) visit(item, depth + 1);
      return;
    }
    for (const [key, item] of Object.entries(child)) {
      if (utf8Bytes(key) > MAX_SCRIPT_READ_STRING_BYTES) {
        throw scriptReadFail("oversized-string");
      }
      visit(item, depth + 1);
    }
  };
  visit(value, 0);
  return { nodes, maximumDepth, maximumStringBytes };
}

function boundedResultBytes(value) {
  let serialized;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw scriptReadFail("unserializable-response");
  }
  if (typeof serialized !== "string") throw scriptReadFail("unknown-envelope");
  const bytes = utf8Bytes(serialized);
  if (bytes > MAX_SCRIPT_READ_RESULT_BYTES) throw scriptReadFail("oversized-result");
  return bytes;
}

function parseBoundedLineNumber(digits, shapeId) {
  if (!/^[1-9]\d*$/.test(digits)) throw scriptReadFail("invalid-line-number", shapeId);
  const value = Number(digits);
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_SCRIPT_READ_LINE_NUMBER) {
    throw scriptReadFail("line-number-out-of-range", shapeId);
  }
  return value;
}

function parseNumberedLine(line, shapeId) {
  if (shapeId === SCRIPT_READ_PADDED_SHAPE) {
    const match = /^( *)([1-9]\d*)→(.*)$/.exec(line);
    if (match === null || match[1].length + match[2].length !== 6) {
      throw scriptReadFail("malformed-numbered-line", shapeId);
    }
    return { lineNumber: parseBoundedLineNumber(match[2], shapeId), source: match[3] };
  }
  if (shapeId === SCRIPT_READ_SIX_COLUMN_OVERLAP_SHAPE) {
    const match = /^([1-9]\d{5})→(.*)$/.exec(line);
    if (match === null) throw scriptReadFail("malformed-numbered-line", shapeId);
    return { lineNumber: parseBoundedLineNumber(match[1], shapeId), source: match[2] };
  }
  const match = /^([1-9]\d*)→(.*)$/.exec(line);
  if (match === null) throw scriptReadFail("malformed-numbered-line", shapeId);
  return { lineNumber: parseBoundedLineNumber(match[1], shapeId), source: match[2] };
}

function validateExpectedRange(options, startLine, endLine, shapeId) {
  if (options === undefined) return;
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw scriptReadFail("invalid-parser-options", shapeId);
  }
  requireExactKeys(
    options,
    ["expectedEndLine", "expectedStartLine"],
    "invalid-parser-options",
    shapeId,
  );
  const { expectedStartLine, expectedEndLine } = options;
  if (
    !Number.isSafeInteger(expectedStartLine) ||
    !Number.isSafeInteger(expectedEndLine) ||
    expectedStartLine < 1 ||
    expectedEndLine < expectedStartLine ||
    expectedEndLine > MAX_SCRIPT_READ_LINE_NUMBER
  ) {
    throw scriptReadFail("invalid-parser-options", shapeId);
  }
  if (startLine !== expectedStartLine || endLine !== expectedEndLine) {
    throw scriptReadFail("range-mismatch", shapeId);
  }
}

export function parseScriptReadResult(result, options) {
  if (result === null || typeof result !== "object" || Array.isArray(result)) {
    throw scriptReadFail("unknown-envelope");
  }
  const resultBytes = boundedResultBytes(result);
  const bounds = inspectScriptReadBounds(result);
  requireExactKeys(result, ["content", "isError"], "unknown-envelope");
  if (result.isError !== false) throw scriptReadFail("tool-error");
  if (!Array.isArray(result.content) || result.content.length !== 1) {
    throw scriptReadFail("conflicting-source-blocks");
  }
  const block = result.content[0];
  if (block === null || typeof block !== "object" || Array.isArray(block)) {
    throw scriptReadFail("unsupported-content-block");
  }
  requireExactKeys(block, ["text", "type"], "unknown-content-fields");
  if (block.type !== "text") throw scriptReadFail("unsupported-content-block");
  if (typeof block.text !== "string" || block.text.length === 0) {
    throw scriptReadFail("missing-source-content");
  }
  if (block.text.includes("\r") || block.text.endsWith("\n")) {
    throw scriptReadFail("unsupported-newline-representation");
  }

  const representedLines = block.text.split("\n");
  if (representedLines.length < 1 || representedLines.length > MAX_SCRIPT_READ_LINES) {
    throw scriptReadFail("line-count-out-of-range");
  }
  const firstLine = representedLines[0];
  const firstPaddedMatch = /^( *)([1-9]\d*)→/.exec(firstLine);
  const shapeId =
    firstPaddedMatch !== null &&
    firstPaddedMatch[1].length > 0 &&
    firstPaddedMatch[1].length + firstPaddedMatch[2].length === 6
      ? SCRIPT_READ_PADDED_SHAPE
      : firstPaddedMatch !== null &&
          firstPaddedMatch[1].length === 0 &&
          firstPaddedMatch[2].length === 6
        ? SCRIPT_READ_SIX_COLUMN_OVERLAP_SHAPE
        : firstLine.startsWith(" ")
          ? SCRIPT_READ_PADDED_SHAPE
          : SCRIPT_READ_NUMBERED_SHAPE;
  const parsedLines = representedLines.map((line) => parseNumberedLine(line, shapeId));
  for (let index = 1; index < parsedLines.length; index += 1) {
    const previous = parsedLines[index - 1].lineNumber;
    const current = parsedLines[index].lineNumber;
    if (current === previous) throw scriptReadFail("duplicate-line-number", shapeId);
    if (current < previous) throw scriptReadFail("reversed-line-order", shapeId);
    if (current !== previous + 1) throw scriptReadFail("missing-line", shapeId);
  }

  const startLine = parsedLines[0].lineNumber;
  const endLine = parsedLines.at(-1).lineNumber;
  validateExpectedRange(options, startLine, endLine, shapeId);
  const source = parsedLines.map((line) => line.source).join("\n");
  const sourceBytes = utf8Bytes(source);
  if (sourceBytes > MAX_SCRIPT_READ_SOURCE_BYTES) {
    throw scriptReadFail("oversized-source", shapeId);
  }
  return Object.freeze({
    shapeId,
    source,
    sourceBytes,
    resultBytes,
    representedLineCount: parsedLines.length,
    startLine,
    endLine,
    newlineRepresentation: parsedLines.length === 1 ? "none" : "LF",
    hasFinalNewline: source.endsWith("\n"),
    bounds: Object.freeze(bounds),
  });
}

export function parseScriptReadWireResponse(response, expectedResponseId, parserOptions) {
  if (!Number.isSafeInteger(expectedResponseId) || expectedResponseId < 1) {
    throw scriptReadFail("invalid-expected-response-id");
  }
  let envelope;
  try {
    envelope = parseJsonRpcResponseEnvelope(response);
  } catch {
    throw scriptReadFail("unknown-wire-envelope");
  }
  if (envelope.id !== expectedResponseId) throw scriptReadFail("response-id-mismatch");
  if (envelope.kind !== "success") throw scriptReadFail("wire-error-response");
  return parseScriptReadResult(envelope.result, parserOptions);
}

export function extractExactScriptReadSource(result, options) {
  return parseScriptReadResult(result, options).source;
}

export function parseExactSourceFingerprintResult(result, digest, sourceFileCount) {
  const expectedSource = expectedSourceFingerprintScript(digest, sourceFileCount);
  const parsed = parseScriptReadResult(result, {
    expectedStartLine: 1,
    expectedEndLine: expectedSource.split("\n").length,
  });
  if (parsed.source !== expectedSource) {
    throw fail("The trusted SourceFingerprint script does not exactly match the expected form.");
  }
  return parsed;
}

function imageFromToolResult(result) {
  const object = assertObject(result, "screen_capture result");
  if (!Array.isArray(object.content)) return null;
  for (const item of object.content) {
    if (
      item?.type === "image" &&
      typeof item.data === "string" &&
      typeof item.mimeType === "string" &&
      /^image\/(?:png|jpeg)$/.test(item.mimeType)
    ) {
      const bytes = Buffer.from(item.data, "base64");
      if (bytes.length === 0 || bytes.length > 10 * 1024 * 1024) {
        throw fail("The Studio viewport capture size is outside the allowed range.");
      }
      return { bytes, mimeType: item.mimeType };
    }
  }
  return null;
}

function requiredInputNames(tool) {
  const required = tool?.inputSchema?.required;
  if (!Array.isArray(required)) return [];
  return required.filter((value) => typeof value === "string").sort();
}

export function validateReadOnlyToolInventory(tools) {
  if (!Array.isArray(tools) || tools.length > 128) {
    throw fail("Studio MCP returned an invalid or oversized tool inventory.");
  }
  const toolsByName = new Map(tools.map((tool) => [tool?.name, tool]));
  if (toolsByName.size !== tools.length) {
    throw fail("Studio MCP returned duplicate tool names.");
  }
  for (const name of SAFE_TOOL_NAMES) {
    const tool = toolsByName.get(name);
    if (tool === undefined) throw fail(`Required read-only Studio MCP tool ${name} is missing.`);
    const actualRequired = requiredInputNames(tool);
    const expectedRequired = REQUIRED_TOOL_INPUTS[name];
    if (expectedRequired.some((input) => !actualRequired.includes(input))) {
      throw fail(`Studio MCP tool ${name} is missing a required identity input.`);
    }
    const annotations = tool.annotations;
    if (
      annotations?.readOnlyHint !== true ||
      annotations?.destructiveHint !== false ||
      annotations?.openWorldHint !== false
    ) {
      throw fail(`Studio MCP tool ${name} does not have the exact read-only annotations.`);
    }
  }
  return toolsByName;
}

export class JsonlMcpClient {
  constructor(executable) {
    this.executable = executable;
    this.child = null;
    this.stdoutBuffer = "";
    this.stderr = "";
    this.nextId = 1;
    this.pending = new Map();
    this.exitPromise = null;
    this.exited = false;
    this.transportError = null;
  }

  start() {
    if (this.child !== null) throw fail("Studio MCP client already started.");
    this.child = spawn(this.executable, ["--stdio"], {
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.exitPromise = new Promise((resolve) => {
      this.child.once("exit", (code, signal) => {
        this.exited = true;
        for (const pending of this.pending.values()) {
          pending.reject(
            fail(`Studio MCP exited before response (code=${code}, signal=${signal}).`),
          );
        }
        this.pending.clear();
        resolve({ code, signal });
      });
    });
    this.child.once("error", (error) => this.failTransport(error));
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk) => this.receive(chunk));
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk) => {
      const remaining = MAX_STDERR_BYTES - utf8Bytes(this.stderr);
      if (remaining > 0) this.stderr += Buffer.from(chunk).subarray(0, remaining).toString("utf8");
    });
    return this.child.pid;
  }

  receive(chunk) {
    if (this.transportError !== null) return;
    this.stdoutBuffer += chunk;
    while (true) {
      const newline = this.stdoutBuffer.indexOf("\n");
      if (newline < 0) {
        if (utf8Bytes(this.stdoutBuffer) > MAX_LINE_BYTES) {
          this.failTransport(fail("Studio MCP stdout exceeded the bounded line buffer."));
        }
        break;
      }
      const line = this.stdoutBuffer.slice(0, newline).replace(/\r$/, "");
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
      if (line.length === 0) continue;
      if (utf8Bytes(line) > MAX_LINE_BYTES) {
        this.failTransport(fail("Studio MCP emitted an oversized JSONL message."));
        return;
      }
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        this.failTransport(fail("Studio MCP emitted invalid JSONL."));
        return;
      }
      let messageEnvelope;
      try {
        messageEnvelope = parseJsonRpcMessageEnvelope(message);
      } catch (error) {
        this.failTransport(error);
        return;
      }
      if (messageEnvelope.kind === "notification") continue;
      if (messageEnvelope.kind === "request") {
        if (messageEnvelope.method !== "ping") {
          this.failTransport(fail("Studio MCP emitted an unsupported server request."));
          return;
        }
        try {
          this.write({ jsonrpc: "2.0", id: messageEnvelope.id, result: {} });
        } catch (error) {
          this.failTransport(error);
          return;
        }
        continue;
      }
      const pending = this.pending.get(String(messageEnvelope.id));
      if (!pending) continue;
      this.pending.delete(String(messageEnvelope.id));
      if (messageEnvelope.kind === "error") {
        pending.reject(
          fail(
            `Studio MCP ${pending.method} returned a JSON-RPC error (code=${messageEnvelope.code}).`,
          ),
        );
      } else {
        pending.resolve(messageEnvelope.result);
      }
    }
  }

  rejectAll(error) {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }

  failTransport(error) {
    if (this.transportError !== null) return;
    this.transportError = error;
    this.stdoutBuffer = "";
    this.rejectAll(error);
    if (this.child?.stdout) {
      this.child.stdout.pause();
      this.child.stdout.removeAllListeners("data");
      this.child.stdout.destroy();
    }
    if (this.child !== null && !this.exited) this.child.kill();
  }

  write(message) {
    if (this.transportError !== null) throw this.transportError;
    const serialized = JSON.stringify(message);
    if (utf8Bytes(serialized) > MAX_LINE_BYTES)
      throw fail("Outgoing MCP request exceeds the line limit.");
    if (!this.child?.stdin.writable) throw fail("Studio MCP stdin is unavailable.");
    this.child.stdin.write(`${serialized}\n`, "utf8");
  }

  request(method, params = {}) {
    if (this.transportError !== null) return Promise.reject(this.transportError);
    const id = this.nextId++;
    const response = new Promise((resolve, reject) => {
      this.pending.set(String(id), { method, resolve, reject });
    });
    try {
      this.write({ jsonrpc: "2.0", id, method, params });
    } catch (error) {
      this.pending.delete(String(id));
      return Promise.reject(error);
    }
    return withTimeout(response, REQUEST_TIMEOUT_MS, `Studio MCP ${method} timed out.`).finally(
      () => {
        this.pending.delete(String(id));
      },
    );
  }

  notify(method, params = {}) {
    this.write({ jsonrpc: "2.0", method, params });
  }

  async callTool(name, argumentsValue) {
    if (!SAFE_TOOL_NAMES.includes(name))
      throw fail(`Tool ${name} is not in the read-only gate allowlist.`);
    return this.request("tools/call", { name, arguments: argumentsValue });
  }

  async close() {
    if (this.child === null) return { exited: true, forced: false, code: null, signal: null };
    if (!this.exited && this.child.stdin.writable) this.child.stdin.end();
    try {
      const result = await withTimeout(
        this.exitPromise,
        EXIT_TIMEOUT_MS,
        "Studio MCP did not exit after its stdio transport closed.",
      );
      return { exited: true, forced: false, ...result };
    } catch (error) {
      if (!this.exited) this.child.kill();
      await Promise.race([this.exitPromise, sleep(1_000)]);
      return { exited: this.exited, forced: true, code: null, signal: null, error: error.message };
    }
  }
}

async function run() {
  const options = parseArguments(process.argv.slice(2));
  const client = new JsonlMcpClient(options.mcpPath);
  const startedAt = new Date().toISOString();
  const evidenceSuffix = startedAt.replaceAll(":", "-").replaceAll(".", "-");
  let cleanup = null;
  let success = false;
  let evidence = null;
  let screenshot = null;

  try {
    const mcpPid = client.start();
    const initialization = assertObject(
      await client.request("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "rbx-control-phase10b-readonly-gate", version: "1.0.0" },
      }),
      "initialize result",
    );
    if (!SUPPORTED_PROTOCOL_VERSIONS.has(initialization.protocolVersion)) {
      throw fail(`Studio MCP negotiated unsupported protocol ${initialization.protocolVersion}.`);
    }
    if (initialization.serverInfo?.name !== "RobloxStudio") {
      throw fail("The MCP server identity is not RobloxStudio.");
    }
    client.notify("notifications/initialized");

    const toolInventory = assertObject(await client.request("tools/list", {}), "tools/list result");
    validateReadOnlyToolInventory(toolInventory.tools);
    await sleep(REGISTRATION_SETTLE_MS);
    const listed = await client.callTool("list_roblox_studios", {});
    const studioRecords = findStudioRecords(structuredToolResult(listed));
    const selected = selectExpectedStudio(
      studioRecords,
      options.expectedStudioId,
      options.studioName,
    );

    const studioState = await client.callTool("get_studio_state", { studio_id: selected.id });
    const verifiedStudioMode = requireExactEditMode(extractStudioStateEvidence(studioState));

    const fingerprintResult = await client.callTool("script_read", {
      target_file: "game.ReplicatedStorage.RBXControlSmoke.Generated.SourceFingerprint",
      studio_id: selected.id,
    });
    const parsedFingerprint = parseExactSourceFingerprintResult(
      fingerprintResult,
      options.expectedFingerprint,
      options.expectedSourceCount,
    );
    const fingerprintText = parsedFingerprint.source;

    const consoleResult = await client.callTool("get_console_output", { studio_id: selected.id });
    const consoleText = JSON.stringify(structuredToolResult(consoleResult));
    if (utf8Bytes(consoleText) > 65_536)
      throw fail("Studio console output exceeded the gate limit.");

    const captureResult = await client.callTool("screen_capture", {
      capture_id: "phase10b-readonly-gate",
      studio_id: selected.id,
    });
    const image = imageFromToolResult(captureResult);
    if (image === null) throw fail("Studio MCP did not return a viewport image.");

    const postCaptureState = await client.callTool("get_studio_state", {
      studio_id: selected.id,
    });
    const postCaptureStudioMode = requireExactEditMode(
      extractStudioStateEvidence(postCaptureState),
    );
    const postCaptureListed = await client.callTool("list_roblox_studios", {});
    const postCaptureRecords = findStudioRecords(structuredToolResult(postCaptureListed));
    const stableSelection = selectExpectedStudio(
      postCaptureRecords,
      selected.id,
      options.studioName,
    );
    const discoveredWithinSession = options.expectedStudioId === SESSION_DISCOVERY_STUDIO_ID;

    const extension = image.mimeType === "image/png" ? "png" : "jpg";
    const screenshotPath = path.join(
      options.evidenceDirectory,
      `phase10b-studio-readonly-${evidenceSuffix}.${extension}`,
    );
    screenshot = { path: screenshotPath, bytes: image.bytes };

    evidence = {
      schemaVersion: 1,
      gate: {
        kind: "studio-mcp-read-only-subgate",
        outerGateStatus: "not-evaluated",
        limitations: [...STUDIO_MCP_READ_ONLY_SUBGATE_LIMITATIONS],
      },
      capturedAt: new Date().toISOString(),
      startedAt,
      mcp: {
        pid: mcpPid,
        protocolVersion: initialization.protocolVersion,
        serverName: initialization.serverInfo.name,
        serverVersion: initialization.serverInfo.version,
        capabilities: initialization.capabilities,
      },
      toolInventory: toolInventory.tools.map((tool) => ({
        name: tool.name,
        readOnlyHint: tool.annotations?.readOnlyHint === true,
        destructiveHint: tool.annotations?.destructiveHint === true,
        openWorldHint: tool.annotations?.openWorldHint === true,
        requiredInputs: requiredInputNames(tool),
      })),
      invokedTools: [...SAFE_TOOL_NAMES],
      selectedStudio: {
        id: selected.id,
        name: selected.name,
        mode: verifiedStudioMode,
        postCaptureMode: postCaptureStudioMode,
        subgateSelection: {
          identitySource: discoveredWithinSession
            ? "unique-exact-name-then-session-stable-id"
            : "caller-supplied-expected-values",
          requestedStudioId: discoveredWithinSession ? null : options.expectedStudioId,
          requestedStudioName: options.studioName,
          exactIdMatch: discoveredWithinSession ? null : selected.id === options.expectedStudioId,
          exactNameMatch: selected.name === options.studioName,
          sessionIdStable: stableSelection.id === selected.id,
        },
      },
      fingerprint: {
        algorithm: "SHA-256",
        digest: options.expectedFingerprint,
        sourceFileCount: options.expectedSourceCount,
        scriptResultSha256: sha256(fingerprintText),
        comparison: "exact-source-with-final-newline-metadata",
        responseShapeId: parsedFingerprint.shapeId,
        sourceBytes: parsedFingerprint.sourceBytes,
        resultBytes: parsedFingerprint.resultBytes,
        representedLineCount: parsedFingerprint.representedLineCount,
        startLine: parsedFingerprint.startLine,
        endLine: parsedFingerprint.endLine,
        newlineRepresentation: parsedFingerprint.newlineRepresentation,
        hasFinalNewline: parsedFingerprint.hasFinalNewline,
      },
      console: {
        serializedBytes: utf8Bytes(consoleText),
        serializedSha256: sha256(consoleText),
      },
      screenshot: {
        fileName: path.basename(screenshotPath),
        mimeType: image.mimeType,
        bytes: image.bytes.length,
        sha256: sha256(image.bytes),
      },
    };
    success = true;
  } finally {
    cleanup = await client.close();
  }

  if (!success || evidence === null || screenshot === null) {
    throw fail("The Studio MCP read-only sub-gate did not complete.");
  }
  if (!cleanup.exited || cleanup.forced) {
    throw fail("Studio MCP transport cleanup was not graceful.");
  }
  evidence.cleanup = cleanup;
  await mkdir(options.evidenceDirectory, { recursive: true });
  const evidencePath = path.join(
    options.evidenceDirectory,
    `phase10b-studio-readonly-${evidenceSuffix}.json`,
  );
  await persistEvidencePair({
    screenshotPath: screenshot.path,
    screenshotBytes: screenshot.bytes,
    evidencePath,
    evidenceText: `${JSON.stringify(evidence, null, 2)}\n`,
  });
  process.stdout.write(`${STUDIO_MCP_READ_ONLY_SUBGATE_MARKER}\n`);
}

const invokedPath = process.argv[1] === undefined ? null : path.resolve(process.argv[1]);
if (invokedPath === fileURLToPath(import.meta.url)) {
  run().catch((error) => {
    const code =
      typeof error?.code === "string" ? error.code : "RBX_PHASE10B_STUDIO_MCP_SUBGATE_FAILED";
    process.stderr.write(`${code}: ${error?.message ?? String(error)}\n`);
    process.exitCode = 1;
  });
}
