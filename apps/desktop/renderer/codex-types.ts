export type CodexStatusState =
  | "unavailable"
  | "starting"
  | "ready"
  | "crashed"
  | "stopping"
  | "stopped";

export interface CodexError {
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
}

export interface CodexStatus {
  readonly state: CodexStatusState;
  readonly projectName: string;
  readonly error: CodexError | null;
}

export interface CodexAccount {
  readonly requiresOpenaiAuth: boolean;
  readonly type: "none" | "chatgpt" | "apiKey" | "amazonBedrock";
  readonly planType: string | null;
}

export interface CodexEffort {
  readonly token: string;
  readonly label: string;
  readonly description: string;
}

export interface CodexModel {
  readonly token: string;
  readonly displayName: string;
  readonly description: string;
  readonly isDefault: boolean;
  readonly defaultEffort: string;
  readonly efforts: readonly CodexEffort[];
}

export interface CodexThread {
  readonly token: string;
  readonly status: "notLoaded" | "idle" | "active" | "systemError";
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly ephemeral: boolean;
}

export interface CodexMcpTool {
  readonly name: string;
  readonly title: string | null;
}

export interface CodexMcpServer {
  readonly name: string;
  readonly title: string | null;
  readonly version: string | null;
  readonly authStatus: "unknown" | "unsupported" | "notLoggedIn" | "bearerToken" | "oAuth";
  readonly toolCount: number;
  readonly tools: readonly CodexMcpTool[];
  readonly toolsTruncated: boolean;
}

export interface CodexActiveThread {
  readonly token: string;
}

export interface CodexActiveTurn {
  readonly status: "inProgress" | "completed" | "interrupted" | "failed";
  readonly startedAt: number | null;
}

export interface CodexTimelineEntry {
  readonly sequence: number;
  readonly kind:
    | "agent-message"
    | "item"
    | "command"
    | "file-change"
    | "mcp"
    | "approval"
    | "error"
    | "notice";
  readonly phase: "started" | "updated" | "completed";
  readonly title: string;
  readonly body: string | null;
  readonly status: string | null;
  readonly timestamp: number;
}

export interface CodexSnapshot {
  readonly revision: number;
  readonly status: CodexStatus;
  readonly account: CodexAccount;
  readonly models: readonly CodexModel[];
  readonly threads: readonly CodexThread[];
  readonly mcpServers: readonly CodexMcpServer[];
  readonly activeThread: CodexActiveThread | null;
  readonly activeTurn: CodexActiveTurn | null;
  readonly timeline: readonly CodexTimelineEntry[];
  readonly streamTruncated: boolean;
  readonly refreshedAt: number | null;
}

export type CodexResult =
  | { readonly ok: true; readonly value: CodexSnapshot }
  | { readonly ok: false; readonly error: CodexError };

export interface CodexBridge {
  getSnapshot(): Promise<CodexResult>;
  refresh(): Promise<CodexResult>;
  retryStart(): Promise<CodexResult>;
  createThread(input: { readonly modelToken?: string }): Promise<CodexResult>;
  openThread(input: {
    readonly threadToken: string;
    readonly modelToken?: string;
  }): Promise<CodexResult>;
  sendMessage(input: {
    readonly text: string;
    readonly modelToken?: string;
    readonly effortToken?: string;
  }): Promise<CodexResult>;
  cancelActiveTurn(): Promise<CodexResult>;
  onSnapshot(listener: (snapshot: CodexSnapshot) => void): () => void;
}

declare global {
  interface RbxControlPreload {
    readonly codex?: CodexBridge;
  }

  interface Window {
    readonly rbxControl?: RbxControlPreload;
  }
}
