export type ControlAvailability = "ready" | "degraded" | "unavailable" | "unknown";
export type ControlEvidenceLevel = "verified" | "observed" | "inferred" | "unknown";
export type ControlOwnership =
  | "appOwned"
  | "phaseOwned"
  | "previousTaskOwned"
  | "userOwned"
  | "unknown";
export type ControlProjectType = "development" | "smoke" | "unknown";
export type ControlProjectValidation = "valid" | "invalid" | "unavailable" | "unknown";
export type ControlMatchState = "match" | "mismatch" | "notChecked" | "unknown";
export type ControlStudioMode = "edit" | "play" | "unknown";
export type ControlListenerState = "listening" | "notListening" | "unknown";
export type ControlPluginConnection = "connected" | "disconnected" | "unknown";
export type ControlProbeState = "available" | "passed" | "failed" | "notRun" | "unknown";
export type ControlSeverity = "info" | "warning" | "error";
export type ControlActivityCategory =
  | "host"
  | "project"
  | "toolchain"
  | "studio"
  | "rojo"
  | "studioMcp"
  | "refresh"
  | "security"
  | "application";
export type ControlRefreshState =
  | "idle"
  | "queued"
  | "acquiring"
  | "running"
  | "cancelling"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "timedOut"
  | "rejected";

export interface ControlPublicStatus {
  readonly availability: ControlAvailability;
  readonly evidence: ControlEvidenceLevel;
  readonly checkedAt: number | null;
  readonly reasonCategory: string | null;
  readonly reason: string;
  readonly nextAction: string | null;
}

export interface ControlProjectSummary extends ControlPublicStatus {
  readonly projectToken: string;
  readonly displayName: string;
  readonly projectType: ControlProjectType;
  readonly validation: ControlProjectValidation;
  readonly fingerprintState: "match" | "mismatch" | "missing" | "unknown";
}

export interface ControlToolchainItem extends ControlPublicStatus {
  readonly name: string;
  readonly expectedVersion: string | null;
  readonly observedVersion: string | null;
}

export interface ControlToolchainSummary extends ControlPublicStatus {
  readonly readyCount: number;
  readonly totalCount: number;
  readonly items: readonly ControlToolchainItem[];
}

export interface ControlStudioSummary extends ControlPublicStatus {
  readonly version: string | null;
  readonly processPresent: boolean;
  readonly ownership: ControlOwnership;
  readonly mode: ControlStudioMode;
  readonly placeName: string | null;
  readonly projectMatch: ControlMatchState;
  readonly controlEligible: boolean;
}

export interface ControlRojoSummary extends ControlPublicStatus {
  readonly expectedVersion: string | null;
  readonly processPresent: boolean;
  readonly observedVersion: string | null;
  readonly projectMatch: ControlMatchState;
  readonly listenerState: ControlListenerState;
  readonly pluginConnection: ControlPluginConnection;
}

export interface ControlStudioMcpSummary extends ControlPublicStatus {
  readonly processPresent: boolean;
  readonly clientConnected: boolean | null;
  readonly selectedStudioMatch: ControlMatchState;
  readonly toolCount: number | null;
  readonly probe: ControlProbeState;
}

export interface ControlWarning {
  readonly warningToken: string;
  readonly severity: ControlSeverity;
  readonly message: string;
  readonly evidence: ControlEvidenceLevel;
}

export interface ControlActivityDetail {
  readonly label: string;
  readonly value: string;
}

export interface ControlActivityEvent {
  readonly eventToken: string;
  readonly timestamp: number;
  readonly category: ControlActivityCategory;
  readonly severity: ControlSeverity;
  readonly message: string;
  readonly details: readonly ControlActivityDetail[];
}

export interface ControlActivityPage {
  readonly items: readonly ControlActivityEvent[];
  readonly nextCursorToken: string | null;
  readonly truncated: boolean;
}

export interface ControlRefreshSummary {
  readonly state: ControlRefreshState;
  readonly refreshToken: string | null;
  readonly progressPercent: number | null;
  readonly progressMessage: string | null;
  readonly startedAt: number | null;
  readonly deadlineAt: number | null;
}

export interface ControlSnapshot {
  readonly revision: number;
  readonly sessionToken: string;
  readonly overall: ControlPublicStatus;
  readonly host: ControlPublicStatus;
  readonly selectedProject: ControlProjectSummary | null;
  readonly toolchain: ControlToolchainSummary;
  readonly studio: ControlStudioSummary;
  readonly rojo: ControlRojoSummary;
  readonly studioMcp: ControlStudioMcpSummary;
  readonly warnings: readonly ControlWarning[];
  readonly activity: ControlActivityPage;
  readonly refresh: ControlRefreshSummary;
  readonly dataAgeMs: number;
  readonly providerTimedOut: boolean;
  readonly refreshedAt: number | null;
}

export interface ControlError {
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
}

export type ContextTopLevelClass =
  | "harness"
  | "roblox-platform"
  | "game-system"
  | "game-entity"
  | "project-architecture"
  | "code-quality"
  | "security"
  | "performance"
  | "testing"
  | "debugging"
  | "tooling"
  | "packaging"
  | "assets"
  | "release"
  | "documentation"
  | "historical";
export type ContextQuestionType =
  | "implementation"
  | "debugging"
  | "review"
  | "testing"
  | "documentation"
  | "research"
  | "packaging"
  | "security"
  | "performance"
  | "tooling"
  | "release"
  | "historical";
export type ContextScope = "harness" | "roblox-game" | "mixed";
export type ContextVerificationState = "verified" | "partial" | "requires_verification" | "unknown";
export type ContextConfidence = "high" | "medium" | "low" | "unknown";
export type ContextBlockingImpact = "blocking" | "non_blocking" | "unknown";

export interface ContextClassification {
  readonly topLevelClass: ContextTopLevelClass;
  readonly questionType: ContextQuestionType;
  readonly scope: ContextScope;
}

export interface ContextRouteSelection {
  readonly id: string;
  readonly title: string;
  readonly required: boolean;
  readonly reason: string;
}

export interface ContextEntitySelection {
  readonly token: string;
  readonly id: string;
  readonly entityType: string;
  readonly displayName: string;
  readonly status: "confirmed";
  readonly reason: string;
}

export interface ContextDocumentSelection {
  readonly token: string;
  readonly id: string;
  readonly title: string;
  readonly required: boolean;
  readonly reason: string;
}

export interface ContextSectionSelection {
  readonly documentToken: string;
  readonly documentId: string;
  readonly sectionId: string;
  readonly heading: string;
  readonly reason: string;
}

export interface ContextSearchSelection {
  readonly query: string;
  readonly reason: string;
}

export interface ContextOfficialSourceSelection {
  readonly id: string;
  readonly title: string;
  readonly verificationState: ContextVerificationState;
  readonly reason: string;
}

export interface ContextConflict {
  readonly id: string;
  readonly claim: string;
  readonly confidence: ContextConfidence;
  readonly blockingImpact: ContextBlockingImpact;
  readonly nextVerificationAction: string;
}

export interface ContextUnknown {
  readonly code: string;
  readonly message: string;
  readonly nextVerificationAction: string;
}

export interface ContextPreviewPlan {
  readonly projectToken: string;
  readonly question: string;
  readonly classification: ContextClassification;
  readonly routes: readonly ContextRouteSelection[];
  readonly entities: readonly ContextEntitySelection[];
  readonly documents: readonly ContextDocumentSelection[];
  readonly sections: readonly ContextSectionSelection[];
  readonly codeSearches: readonly ContextSearchSelection[];
  readonly tests: readonly ContextSearchSelection[];
  readonly officialSources: readonly ContextOfficialSourceSelection[];
  readonly conflicts: readonly ContextConflict[];
  readonly unknowns: readonly ContextUnknown[];
  readonly verificationState: ContextVerificationState;
  readonly estimatedContextBytes: number;
  readonly currentCapabilities: readonly string[];
  readonly currentLimitations: readonly string[];
}

export type ControlResult =
  | { readonly ok: true; readonly value: ControlSnapshot }
  | { readonly ok: false; readonly error: ControlError };

export type ContextPreviewResult =
  | { readonly ok: true; readonly value: ContextPreviewPlan }
  | { readonly ok: false; readonly error: ControlError };

export interface ControlBridge {
  getSnapshot(): Promise<ControlResult>;
  listProjects(): Promise<ControlResult>;
  selectProject(input: { readonly projectToken: string }): Promise<ControlResult>;
  refresh(): Promise<ControlResult>;
  cancelRefresh(input: { readonly refreshToken: string }): Promise<ControlResult>;
  getActivityPage(input?: { readonly cursorToken?: string }): Promise<ControlResult>;
  previewContext(input: {
    readonly projectToken: string;
    readonly question: string;
  }): Promise<ContextPreviewResult>;
  onSnapshot(listener: (snapshot: ControlSnapshot) => void): () => void;
}

declare global {
  interface RbxControlPreload {
    readonly control?: ControlBridge;
  }
}
