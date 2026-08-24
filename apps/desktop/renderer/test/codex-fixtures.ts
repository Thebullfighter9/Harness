import { vi } from "vitest";
import type { CodexBridge, CodexResult, CodexSnapshot } from "../codex-types";

export const modelToken = "00000000-0000-4000-8000-000000000001";
export const effortToken = "00000000-0000-4000-8000-000000000002";
export const threadToken = "00000000-0000-4000-8000-000000000003";

export function readySnapshot(
  revision: number,
  overrides: Partial<CodexSnapshot> = {},
): CodexSnapshot {
  return {
    revision,
    status: { state: "ready", projectName: "Renderer test project", error: null },
    account: { requiresOpenaiAuth: true, type: "chatgpt", planType: "plus" },
    models: [
      {
        token: modelToken,
        displayName: "Test model",
        description: "A model exposed only by the mocked bridge.",
        isDefault: true,
        defaultEffort: "Medium",
        efforts: [
          {
            token: effortToken,
            label: "Medium",
            description: "Balanced test effort.",
          },
        ],
      },
    ],
    threads: [
      {
        token: threadToken,
        status: "idle",
        createdAt: 1_700_000_000,
        updatedAt: 1_700_000_100,
        ephemeral: false,
      },
    ],
    mcpServers: [
      {
        name: "example-server",
        title: "Example MCP",
        version: "1.0.0",
        authStatus: "unsupported",
        toolCount: 1,
        tools: [{ name: "lookup", title: "Lookup" }],
        toolsTruncated: false,
      },
    ],
    activeThread: null,
    activeTurn: null,
    timeline: [],
    streamTruncated: false,
    refreshedAt: 1_700_000_200,
    ...overrides,
  };
}

export function success(snapshot: CodexSnapshot): CodexResult {
  return { ok: true, value: snapshot };
}

export function makeBridge(initialSnapshot: CodexSnapshot): CodexBridge {
  return {
    getSnapshot: vi.fn(async () => success(initialSnapshot)),
    refresh: vi.fn(async () => success(initialSnapshot)),
    retryStart: vi.fn(async () => success(initialSnapshot)),
    createThread: vi.fn(async () => success(initialSnapshot)),
    openThread: vi.fn(async () => success(initialSnapshot)),
    sendMessage: vi.fn(async () => success(initialSnapshot)),
    cancelActiveTurn: vi.fn(async () => success(initialSnapshot)),
    onSnapshot: vi.fn(() => () => undefined),
  };
}

export function installBridge(value: unknown): void {
  Object.defineProperty(window, "rbxControl", {
    configurable: true,
    value,
  });
}

export function clearBridge(): void {
  installBridge(undefined);
}
