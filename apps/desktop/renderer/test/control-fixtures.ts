import { vi } from "vitest";
import type {
  ContextPreviewPlan,
  ContextPreviewResult,
  ControlBridge,
  ControlPublicStatus,
  ControlResult,
  ControlSnapshot,
} from "../control-types";

export const controlSessionToken = "00000000-0000-4000-8000-000000000010";
export const projectToken = "00000000-0000-4000-8000-000000000011";
export const warningToken = "00000000-0000-4000-8000-000000000012";
export const activityToken = "00000000-0000-4000-8000-000000000013";
export const refreshToken = "00000000-0000-4000-8000-000000000014";
export const cursorToken = "00000000-0000-4000-8000-000000000015";
export const contextDocumentToken = "00000000-0000-4000-8000-000000000016";
export const contextEntityToken = "00000000-0000-4000-8000-000000000017";

export function publicStatus(overrides: Partial<ControlPublicStatus> = {}): ControlPublicStatus {
  const availability = overrides.availability ?? "ready";
  return {
    availability,
    evidence: "verified",
    checkedAt: 1_700_001_000,
    reasonCategory: availability === "ready" ? null : "synthetic_observation",
    reason: "The exact reviewed local identity was verified.",
    nextAction: null,
    ...overrides,
  };
}

export function readyControlSnapshot(
  revision: number,
  overrides: Partial<ControlSnapshot> = {},
): ControlSnapshot {
  return {
    revision,
    sessionToken: controlSessionToken,
    overall: publicStatus({ reason: "Roblox control service is ready." }),
    host: publicStatus({ reason: "The local control host completed its handshake." }),
    selectedProject: {
      ...publicStatus({ reason: "The registered smoke project fingerprint matched." }),
      projectToken,
      displayName: "Roblox Toolchain Smoke",
      projectType: "smoke",
      validation: "valid",
      fingerprintState: "match",
    },
    toolchain: {
      ...publicStatus({ reason: "Every required portable tool matched the reviewed lock." }),
      readyCount: 2,
      totalCount: 2,
      items: [
        {
          ...publicStatus({ reason: "The exact pinned Rojo executable matched." }),
          name: "Rojo",
          expectedVersion: "7.7.0",
          observedVersion: "7.7.0",
        },
        {
          ...publicStatus({ reason: "The exact pinned Rokit executable matched." }),
          name: "Rokit",
          expectedVersion: "1.1.0",
          observedVersion: "1.1.0",
        },
      ],
    },
    studio: {
      ...publicStatus({ reason: "A phase-owned signed Studio session matched the smoke place." }),
      version: "0.690.0",
      processPresent: true,
      ownership: "phaseOwned",
      mode: "edit",
      placeName: "RBX Control Smoke",
      projectMatch: "match",
      controlEligible: false,
    },
    rojo: {
      ...publicStatus({ reason: "Pinned Rojo is listening for the registered project." }),
      expectedVersion: "7.7.0",
      processPresent: true,
      observedVersion: "7.7.0",
      projectMatch: "match",
      listenerState: "listening",
      pluginConnection: "connected",
    },
    studioMcp: {
      ...publicStatus({ reason: "The bounded read-only Studio MCP probe passed." }),
      processPresent: true,
      clientConnected: true,
      selectedStudioMatch: "match",
      toolCount: 8,
      probe: "passed",
    },
    warnings: [],
    activity: {
      items: [
        {
          eventToken: activityToken,
          timestamp: 1_700_001_010,
          category: "project",
          severity: "info",
          message: "Registered smoke project verified",
          details: [{ label: "Evidence", value: "Exact fixture fingerprint matched" }],
        },
      ],
      nextCursorToken: null,
      truncated: false,
    },
    refresh: {
      state: "idle",
      refreshToken: null,
      progressPercent: null,
      progressMessage: null,
      startedAt: null,
      deadlineAt: null,
    },
    dataAgeMs: 2_000,
    providerTimedOut: false,
    refreshedAt: 1_700_001_010,
    ...overrides,
  };
}

export function controlSuccess(snapshot: ControlSnapshot): ControlResult {
  return { ok: true, value: snapshot };
}

export function readyContextPreviewPlan(
  overrides: Partial<ContextPreviewPlan> = {},
): ContextPreviewPlan {
  return {
    projectToken,
    question: "How should I package the Windows desktop application?",
    classification: {
      topLevelClass: "packaging",
      questionType: "packaging",
      scope: "harness",
    },
    routes: [
      {
        id: "harness.packaging",
        title: "Desktop packaging",
        required: true,
        reason: "The question targets the Windows desktop artifact.",
      },
    ],
    entities: [],
    documents: [
      {
        token: contextDocumentToken,
        id: "packaging-context",
        title: "Packaging Context",
        required: true,
        reason: "The packaging policy is mandatory for this question.",
      },
    ],
    sections: [
      {
        documentToken: contextDocumentToken,
        documentId: "packaging-context",
        sectionId: "windows-desktop",
        heading: "Windows desktop packaging",
        reason: "Only the desktop subsection applies.",
      },
    ],
    codeSearches: [
      {
        query: "electron-builder build.files extraResources",
        reason: "Inspect the current package inputs before proposing changes.",
      },
    ],
    tests: [
      {
        query: "control-main-integration packaging inputs",
        reason: "Find the current packaging contract tests.",
      },
    ],
    officialSources: [
      {
        id: "roblox-creator-docs-agent-index",
        title: "Roblox Creator documentation agent index",
        verificationState: "partial",
        reason: "Current platform claims need a reviewed official source.",
      },
    ],
    conflicts: [],
    unknowns: [
      {
        code: "PACKAGED_RUNTIME_NOT_ACCEPTED",
        message: "The packaged runtime gate has not been accepted.",
        nextVerificationAction: "Run the packaged-runtime smoke gate before acceptance.",
      },
    ],
    verificationState: "partial",
    estimatedContextBytes: 8_192,
    currentCapabilities: ["Read-only host observation", "Bounded context route previews"],
    currentLimitations: ["Codex prompts remain blocked", "Packaging is not accepted"],
    ...overrides,
  };
}

export function contextSuccess(plan: ContextPreviewPlan): ContextPreviewResult {
  return { ok: true, value: plan };
}

export function makeControlBridge(initialSnapshot: ControlSnapshot): ControlBridge {
  return {
    getSnapshot: vi.fn(async () => controlSuccess(initialSnapshot)),
    listProjects: vi.fn(async () => controlSuccess(initialSnapshot)),
    selectProject: vi.fn(async () => controlSuccess(initialSnapshot)),
    refresh: vi.fn(async () => controlSuccess(initialSnapshot)),
    cancelRefresh: vi.fn(async () => controlSuccess(initialSnapshot)),
    getActivityPage: vi.fn(async () => controlSuccess(initialSnapshot)),
    previewContext: vi.fn(async ({ question }) =>
      contextSuccess(readyContextPreviewPlan({ question })),
    ),
    onSnapshot: vi.fn(() => () => undefined),
  };
}
