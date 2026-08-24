import { access, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const checkerPath = "scripts/check-branding.mjs";
const attributionHeading = /^## Upstream attribution\s*$/imu;
const forbiddenIdentity =
  /deep[\s_-]*seek(?:[\s_-]+harness)?|ds[\s_-]+harness|\bdsh\b|\bdsh[-_]|\bdsw[-_]|api\.deepseek|deepseek\.com/giu;

const scanRoots = [
  ".github",
  ".gitignore",
  "apps/desktop",
  "assets",
  "biome.json",
  "config",
  "docs",
  "package-lock.json",
  "package.json",
  "README.md",
  "scripts",
  "src",
  "test",
  "website",
];

const ignoredDirectories = new Set([".git", "coverage", "node_modules", "target"]);
const textExtensions = new Set([
  ".cjs",
  ".css",
  ".html",
  ".js",
  ".json",
  ".jsx",
  ".md",
  ".mjs",
  ".ps1",
  ".svg",
  ".toml",
  ".ts",
  ".tsx",
  ".txt",
  ".xml",
  ".yaml",
  ".yml",
]);
const extensionlessTextFiles = new Set([".gitignore"]);
const legalOnlyFiles = new Set([
  "AGENTS.md",
  "LICENSE",
  "NOTICE.md",
  "THIRD_PARTY_NOTICES.md",
  "UPSTREAM.md",
  "third-party-licenses/deepseek-harness-LICENSE",
]);

function normalizeRelative(value) {
  return value.split(path.sep).join("/");
}

function isTextFile(relativePath) {
  return (
    extensionlessTextFiles.has(path.basename(relativePath)) ||
    textExtensions.has(path.extname(relativePath).toLocaleLowerCase())
  );
}

async function exists(absolutePath) {
  try {
    await access(absolutePath);
    return true;
  } catch {
    return false;
  }
}

async function collectFiles(rootPath) {
  if (!(await exists(rootPath))) return [];
  const entry = await readdir(rootPath, { withFileTypes: true }).catch(() => null);
  if (entry === null) return [rootPath];

  const result = [];
  const pending = [rootPath];
  while (pending.length > 0) {
    const current = pending.pop();
    const children = await readdir(current, { withFileTypes: true });
    for (const child of children) {
      if (child.isDirectory() && ignoredDirectories.has(child.name)) continue;
      const childPath = path.join(current, child.name);
      if (child.isDirectory()) pending.push(childPath);
      else if (child.isFile()) result.push(childPath);
    }
  }
  return result;
}

function lineNumberAt(source, offset) {
  let lines = 1;
  for (let index = 0; index < offset; index += 1) {
    if (source.charCodeAt(index) === 10) lines += 1;
  }
  return lines;
}

export function findForbiddenMatches(source, relativePath) {
  if (relativePath === checkerPath || legalOnlyFiles.has(relativePath)) return [];

  let searchable = source;
  if (relativePath === "README.md") {
    const heading = attributionHeading.exec(searchable);
    if (heading !== null) searchable = searchable.slice(0, heading.index);
  }

  const matches = [];
  forbiddenIdentity.lastIndex = 0;
  for (const match of searchable.matchAll(forbiddenIdentity)) {
    matches.push({
      path: relativePath,
      line: lineNumberAt(searchable, match.index ?? 0),
      value: match[0],
    });
  }
  return matches;
}

export async function checkBranding(root = repositoryRoot) {
  const files = [];
  for (const entry of scanRoots) files.push(...(await collectFiles(path.join(root, entry))));

  const violations = [];
  for (const absolutePath of files) {
    const relativePath = normalizeRelative(path.relative(root, absolutePath));
    if (legalOnlyFiles.has(relativePath) || relativePath === checkerPath) continue;

    forbiddenIdentity.lastIndex = 0;
    const nameMatch = path.basename(relativePath).match(forbiddenIdentity);
    if (nameMatch !== null) {
      violations.push({ path: relativePath, line: 0, value: nameMatch[0] });
    }

    if (!isTextFile(relativePath)) continue;
    const source = await readFile(absolutePath, "utf8");
    violations.push(...findForbiddenMatches(source, relativePath));
  }

  const forbiddenGeneratedPaths = [
    "assets/dsh-node.exe",
    "assets/windows-hidden-console.exe",
    "node_modules/@deepseek-ai",
  ];
  for (const relativePath of forbiddenGeneratedPaths) {
    if (await exists(path.join(root, relativePath))) {
      violations.push({ path: relativePath, line: 0, value: "forbidden generated runtime" });
    }
  }

  return violations;
}

async function main() {
  const violations = await checkBranding();
  if (violations.length === 0) {
    console.log("RBX_BRANDING_CHECK_PASSED");
    return;
  }

  console.error(
    `RBX branding check found ${violations.length} forbidden active-product match(es).`,
  );
  for (const violation of violations.slice(0, 100)) {
    const location = violation.line === 0 ? violation.path : `${violation.path}:${violation.line}`;
    console.error(`- ${location}: ${JSON.stringify(violation.value)}`);
  }
  if (violations.length > 100)
    console.error(`- ${violations.length - 100} additional matches omitted.`);
  process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  await main();
}
