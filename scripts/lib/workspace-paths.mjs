import path from "node:path";

function invalidAbsoluteLocalPath(value) {
  if (typeof value !== "string" || value.trim() === "" || /[\u0000-\u001f]/u.test(value)) {
    return true;
  }
  if (process.platform === "win32") {
    const normalized = value.replaceAll("/", "\\");
    const colonCount = normalized.match(/:/gu)?.length ?? 0;
    return (
      !/^[A-Za-z]:\\/u.test(normalized) ||
      colonCount !== 1 ||
      /(^|\\)\.{1,2}(\\|$)/u.test(normalized)
    );
  }
  return (
    !path.isAbsolute(value) ||
    value.startsWith("\\\\") ||
    value.includes(":") ||
    /(^|\/)\.{1,2}(\/|$)/u.test(value)
  );
}

export function requireAbsoluteLocalPath(value, name) {
  if (invalidAbsoluteLocalPath(value)) {
    throw new TypeError(`${name} must be an absolute local path.`);
  }
  const resolved = path.resolve(value);
  if (invalidAbsoluteLocalPath(resolved)) {
    throw new TypeError(`${name} must be an absolute local path.`);
  }
  return resolved;
}

export function isSafeRelativeWorkspacePath(value) {
  if (typeof value !== "string" || value.trim() === "" || path.isAbsolute(value)) return false;
  const segments = value.split(/[\\/]/u);
  return (
    segments.length > 0 &&
    segments.every(
      (segment) => segment !== "" && segment !== "." && segment !== ".." && !segment.includes(":"),
    )
  );
}
