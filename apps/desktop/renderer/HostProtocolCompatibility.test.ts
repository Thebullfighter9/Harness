import { describe, expect, expectTypeOf, it } from "vitest";
import contextProtocolFixtures from "../../../protocol/fixtures/rbx-control-host-v1.1.fixtures.json";
import protocolFixtures from "../../../protocol/fixtures/rbx-control-host-v1.fixtures.json";
import contextProtocolSchema from "../../../protocol/rbx-control-host-v1.1.schema.json";
import contextProtocolSchemaSource from "../../../protocol/rbx-control-host-v1.1.schema.json?raw";
import protocolSchema from "../../../protocol/rbx-control-host-v1.schema.json";
import protocolSchemaSource from "../../../protocol/rbx-control-host-v1.schema.json?raw";
import { isControlSnapshot } from "./control-client";
import type {
  ControlAvailability,
  ControlEvidenceLevel,
  ControlOwnership,
  ControlRefreshState,
} from "./control-types";
import { readyControlSnapshot } from "./test/control-fixtures";

interface ConstantValue<Value> {
  readonly const: Value;
}

interface EnumValue {
  readonly enum: readonly string[];
}

interface CanonicalProtocolSchema {
  readonly properties: {
    readonly protocolVersion: ConstantValue<string>;
    readonly transport: ConstantValue<string>;
    readonly methods: ConstantValue<readonly string[]>;
    readonly notifications: ConstantValue<readonly string[]>;
  };
  readonly $defs: {
    readonly protocolLimits: {
      readonly properties: Readonly<Record<string, ConstantValue<number>>>;
    };
    readonly availability: EnumValue;
    readonly evidenceLevel: EnumValue;
    readonly ownershipClass: EnumValue;
    readonly reasonCategory: {
      readonly type: readonly string[];
      readonly minLength: number;
      readonly maxLength: number;
      readonly pattern: string;
    };
    readonly observationMeta: {
      readonly required: readonly string[];
      readonly allOf: readonly [
        {
          readonly then: {
            readonly properties: {
              readonly reasonCategory: { readonly type: string };
              readonly reason: { readonly type: string; readonly minLength: number };
            };
          };
        },
      ];
    };
    readonly initializeResult: {
      readonly properties: {
        readonly protocolFingerprint: { readonly pattern: string };
      };
    };
    readonly activeRefresh: {
      readonly properties: { readonly state: EnumValue };
    };
    readonly terminalRefresh: {
      readonly properties: {
        readonly state: ConstantValue<string>;
        readonly outcome: EnumValue;
      };
    };
  };
}

interface SharedProtocolFixtures {
  readonly protocolVersion: string;
  readonly protocolFingerprint: string;
  readonly valid: {
    readonly initializeRequest: {
      readonly jsonrpc: string;
      readonly id: number;
      readonly method: string;
      readonly params: { readonly protocolVersion: string };
    };
    readonly initializeResponse: {
      readonly jsonrpc: string;
      readonly id: number;
      readonly result: {
        readonly protocolVersion: string;
        readonly protocolFingerprint: string;
        readonly limits: Readonly<Record<string, number>>;
      };
    };
    readonly snapshotResponse: {
      readonly jsonrpc: string;
      readonly id: number;
      readonly result: {
        readonly overall: string;
        readonly host: { readonly availability: string; readonly evidence: string };
        readonly projects: readonly unknown[];
        readonly warnings: readonly unknown[];
        readonly activeRefresh: null | { readonly state: string };
        readonly lastRefresh: null | { readonly state: string; readonly outcome: string };
      };
    };
    readonly refreshStartResponse: { readonly result: { readonly state: string } };
    readonly refreshProgressNotification: {
      readonly method: string;
      readonly params: { readonly state: string };
    };
    readonly refreshCompletedNotification: {
      readonly method: string;
      readonly params: { readonly state: string; readonly outcome: string };
    };
    readonly errorResponse: {
      readonly error: {
        readonly code: number;
        readonly data: { readonly code: string; readonly retryable: boolean };
      };
    };
  };
  readonly invalid: {
    readonly incompatibleInitializeRequest: {
      readonly params: { readonly protocolVersion: string };
    };
    readonly unsupportedCapabilityRequest: {
      readonly params: { readonly capabilities: { readonly required: readonly string[] } };
    };
    readonly lowercaseRefreshStateResponse: { readonly result: { readonly state: string } };
    readonly lowercaseRefreshOutcomeNotification: {
      readonly params: { readonly outcome: string };
    };
  };
}

interface SharedContextProtocolFixtures {
  readonly protocolVersion: string;
  readonly protocolFingerprint: string;
  readonly valid: {
    readonly initializeRequest: {
      readonly params: {
        readonly protocolVersion: string;
        readonly capabilities: {
          readonly notifications: boolean;
          readonly cancellation: boolean;
          readonly contextReadOnly: boolean;
          readonly required: readonly string[];
        };
      };
    };
    readonly initializeResponse: {
      readonly result: {
        readonly protocolFingerprint: string;
        readonly implementedCapabilities: readonly string[];
        readonly limits: Readonly<Record<string, number>>;
      };
    };
    readonly contextResolveRequest: {
      readonly params: { readonly projectToken: string; readonly question: string };
    };
    readonly contextResolveResponse: {
      readonly result: {
        readonly projectToken: string;
        readonly question: string;
        readonly routes: readonly unknown[];
        readonly entities: readonly unknown[];
        readonly documents: readonly unknown[];
        readonly sections: readonly unknown[];
        readonly codeSearches: readonly unknown[];
        readonly tests: readonly unknown[];
        readonly officialSources: readonly unknown[];
        readonly conflicts: readonly unknown[];
        readonly unknowns: readonly unknown[];
        readonly estimatedContextBytes: number;
        readonly [key: string]: unknown;
      };
    };
  };
  readonly invalid: {
    readonly missingContextCapabilityInitializeRequest: {
      readonly params: {
        readonly capabilities: {
          readonly contextReadOnly: boolean;
          readonly required: readonly string[];
        };
      };
    };
    readonly unsupportedMinorInitializeRequest: {
      readonly params: { readonly protocolVersion: string };
    };
    readonly pathDocumentTokenRequest: {
      readonly params: { readonly documentToken: string };
    };
  };
}

const schema = protocolSchema as unknown as CanonicalProtocolSchema;
const fixtures = protocolFixtures as unknown as SharedProtocolFixtures;
const contextSchema = contextProtocolSchema as unknown as CanonicalProtocolSchema;
const contextFixtures = contextProtocolFixtures as unknown as SharedContextProtocolFixtures;

const expectedMethods = [
  "initialize",
  "health/get",
  "snapshot/get",
  "projects/list",
  "project/get",
  "toolchain/get",
  "studio/list",
  "studio/get",
  "rojo/get",
  "studioMcp/get",
  "activity/list",
  "refresh/start",
  "refresh/cancel",
  "shutdown",
] as const;
const expectedContextMethods = [
  ...expectedMethods,
  "context/routes",
  "context/resolve",
  "context/search",
  "context/document/get",
  "context/entity/get",
  "context/source/status",
] as const;

const expectedNotifications = [
  "host/statusChanged",
  "snapshot/updated",
  "refresh/started",
  "refresh/progress",
  "refresh/completed",
  "activity/added",
  "provider/degraded",
  "provider/recovered",
] as const;

const expectedLimits = {
  requestLineBytes: 65_536,
  responseLineBytes: 262_144,
  notificationLineBytes: 32_768,
  maxNestingDepth: 16,
  maxStringBytes: 4_096,
  maxArrayItems: 128,
  maxInFlightRequests: 1,
  requestTimeoutMs: 5_000,
  providerTimeoutMs: 3_000,
  refreshTimeoutMs: 15_000,
  activityCapacity: 200,
  activityPageSize: 50,
  maxProjects: 8,
  maxStudios: 16,
  maxWarnings: 32,
  stderrCaptureBytes: 65_536,
} as const;

const rendererAvailability = [
  "ready",
  "degraded",
  "unavailable",
  "unknown",
] as const satisfies readonly ControlAvailability[];
const rendererEvidence = [
  "verified",
  "observed",
  "inferred",
  "unknown",
] as const satisfies readonly ControlEvidenceLevel[];
const rendererOwnership = [
  "appOwned",
  "phaseOwned",
  "previousTaskOwned",
  "userOwned",
  "unknown",
] as const satisfies readonly ControlOwnership[];
const rendererRefreshStates = [
  "idle",
  "queued",
  "acquiring",
  "running",
  "cancelling",
  "succeeded",
  "failed",
  "cancelled",
  "timedOut",
  "rejected",
] as const satisfies readonly ControlRefreshState[];

function protocolLimits(targetSchema: CanonicalProtocolSchema = schema): typeof expectedLimits {
  return Object.fromEntries(
    Object.entries(targetSchema.$defs.protocolLimits.properties).map(([name, value]) => [
      name,
      value.const,
    ]),
  ) as unknown as typeof expectedLimits;
}

function lowerInitial(value: string): string {
  return `${value.slice(0, 1).toLocaleLowerCase()}${value.slice(1)}`;
}

function fnv1a64(value: string): string {
  let hash = 0xcbf2_9ce4_8422_2325n;
  for (const byte of new TextEncoder().encode(value)) {
    hash ^= BigInt(byte);
    hash = BigInt.asUintN(64, hash * 0x0000_0100_0000_01b3n);
  }
  return `fnv1a64:${hash.toString(16).padStart(16, "0")}`;
}

describe("renderer and canonical host protocol compatibility", () => {
  it("pins the additive v1.1 context surface without changing v1.0", () => {
    expect(contextSchema.properties.protocolVersion.const).toBe("1.1");
    expect(contextSchema.properties.transport.const).toBe("jsonrpc-2.0-utf8-jsonl-stdio");
    expect(contextSchema.properties.methods.const).toEqual(expectedContextMethods);
    expect(contextSchema.properties.notifications.const).toEqual(expectedNotifications);
    expect(protocolLimits(contextSchema)).toEqual(expectedLimits);
    expect(schema.properties.methods.const).toEqual(expectedMethods);

    expect(contextFixtures.protocolVersion).toBe("1.1");
    expect(contextFixtures.protocolFingerprint).toBe("fnv1a64:b9db77ec85f8093a");
    expect(fnv1a64(contextProtocolSchemaSource)).toBe(contextFixtures.protocolFingerprint);
    expect(contextFixtures.valid.initializeResponse.result.protocolFingerprint).toBe(
      contextFixtures.protocolFingerprint,
    );
    expect(contextFixtures.valid.initializeRequest.params.capabilities).toEqual({
      notifications: true,
      cancellation: true,
      contextReadOnly: true,
      required: ["notifications", "cancellation", "context_read_only"],
    });
    expect(contextFixtures.valid.initializeResponse.result.implementedCapabilities).toEqual([
      "notifications",
      "cancellation",
      "read_only_observation",
      "context_read_only",
    ]);
  });

  it("consumes the bounded v1.1 context fixture and rejects unsafe compatibility cases", () => {
    const request = contextFixtures.valid.contextResolveRequest.params;
    const plan = contextFixtures.valid.contextResolveResponse.result;
    expect(plan.projectToken).toBe(request.projectToken);
    expect(plan.question).toBe(request.question);
    expect(Object.keys(plan)).toEqual([
      "projectToken",
      "question",
      "classification",
      "routes",
      "entities",
      "documents",
      "sections",
      "codeSearches",
      "tests",
      "officialSources",
      "conflicts",
      "unknowns",
      "verificationState",
      "estimatedContextBytes",
      "currentCapabilities",
      "currentLimitations",
    ]);
    expect(plan.routes.length).toBeLessThanOrEqual(8);
    expect(plan.entities.length).toBeLessThanOrEqual(4);
    expect(plan.documents.length).toBeLessThanOrEqual(8);
    expect(plan.sections.length).toBeLessThanOrEqual(12);
    expect(plan.codeSearches.length).toBeLessThanOrEqual(12);
    expect(plan.tests.length).toBeLessThanOrEqual(12);
    expect(plan.officialSources.length).toBeLessThanOrEqual(5);
    expect(plan.conflicts.length).toBeLessThanOrEqual(8);
    expect(plan.unknowns.length).toBeLessThanOrEqual(8);
    expect(plan.estimatedContextBytes).toBeLessThanOrEqual(65_536);

    const { invalid } = contextFixtures;
    expect(invalid.missingContextCapabilityInitializeRequest.params.capabilities).toMatchObject({
      contextReadOnly: false,
      required: ["notifications", "cancellation"],
    });
    expect(invalid.unsupportedMinorInitializeRequest.params.protocolVersion).not.toBe("1.1");
    expect(invalid.pathDocumentTokenRequest.params.documentToken).toMatch(/^[A-Za-z]:\\/u);
  });

  it("pins the v1 transport surface and resource limits", () => {
    expect(schema.properties.protocolVersion.const).toBe("1.0");
    expect(schema.properties.transport.const).toBe("jsonrpc-2.0-utf8-jsonl-stdio");
    expect(schema.properties.methods.const).toEqual(expectedMethods);
    expect(schema.properties.notifications.const).toEqual(expectedNotifications);
    expect(protocolLimits()).toEqual(expectedLimits);
  });

  it("pins the canonical schema fingerprint used by the Rust host", () => {
    expect(schema.$defs.initializeResult.properties.protocolFingerprint.pattern).toBe(
      "^fnv1a64:[a-f0-9]{16}$",
    );
    expect(fixtures.protocolFingerprint).toBe("fnv1a64:2dd35780c66d37a6");
    expect(fnv1a64(protocolSchemaSource)).toBe(fixtures.protocolFingerprint);
    expect(fixtures.valid.initializeResponse.result.protocolFingerprint).toBe(
      fixtures.protocolFingerprint,
    );
  });

  it("requires a bounded machine-readable category for incomplete terminal observations", () => {
    expect(schema.$defs.reasonCategory).toEqual({
      type: ["string", "null"],
      minLength: 3,
      maxLength: 64,
      pattern: "^[a-z][a-z0-9_]*$",
    });
    expect(schema.$defs.observationMeta.required).toContain("reasonCategory");
    expect(schema.$defs.observationMeta.allOf[0].then.properties.reasonCategory.type).toBe(
      "string",
    );
    expect(schema.$defs.observationMeta.allOf[0].then.properties.reason.minLength).toBe(1);
  });

  it("consumes the same valid and invalid JSON-RPC fixtures as the Rust host", () => {
    const { valid, invalid } = fixtures;
    expect(fixtures.protocolVersion).toBe(schema.properties.protocolVersion.const);
    expect(valid.initializeRequest).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "1.0" },
    });
    expect(valid.initializeResponse.result.limits).toEqual(expectedLimits);

    const snapshot = valid.snapshotResponse;
    expect(snapshot).toMatchObject({ jsonrpc: "2.0", id: 3 });
    expect(schema.$defs.availability.enum).toContain(snapshot.result.overall);
    expect(schema.$defs.availability.enum).toContain(snapshot.result.host.availability);
    expect(schema.$defs.evidenceLevel.enum).toContain(snapshot.result.host.evidence);
    expect(snapshot.result.projects.length).toBeLessThanOrEqual(expectedLimits.maxProjects);
    expect(snapshot.result.warnings.length).toBeLessThanOrEqual(expectedLimits.maxWarnings);
    expect(snapshot.result.activeRefresh).toBeNull();
    expect(snapshot.result.lastRefresh).toBeNull();

    expect(schema.$defs.activeRefresh.properties.state.enum).toContain(
      valid.refreshStartResponse.result.state,
    );
    expect(expectedNotifications).toContain(valid.refreshProgressNotification.method);
    expect(schema.$defs.activeRefresh.properties.state.enum).toContain(
      valid.refreshProgressNotification.params.state,
    );
    expect(expectedNotifications).toContain(valid.refreshCompletedNotification.method);
    expect(valid.refreshCompletedNotification.params.state).toBe(
      schema.$defs.terminalRefresh.properties.state.const,
    );
    expect(schema.$defs.terminalRefresh.properties.outcome.enum).toContain(
      valid.refreshCompletedNotification.params.outcome,
    );
    expect(valid.errorResponse).toMatchObject({
      error: {
        code: -32013,
        data: { code: "RBX_REFRESH_TOKEN_INVALID", retryable: false },
      },
    });

    expect(invalid.incompatibleInitializeRequest.params.protocolVersion).not.toBe(
      fixtures.protocolVersion,
    );
    expect(invalid.unsupportedCapabilityRequest.params.capabilities.required).toContain(
      "filesystem",
    );
    expect(schema.$defs.activeRefresh.properties.state.enum).not.toContain(
      invalid.lowercaseRefreshStateResponse.result.state,
    );
    expect(schema.$defs.terminalRefresh.properties.outcome.enum).not.toContain(
      invalid.lowercaseRefreshOutcomeNotification.params.outcome,
    );
  });

  it("keeps shared evidence and lifecycle enums compatible", () => {
    expectTypeOf<ControlAvailability>().toEqualTypeOf<(typeof rendererAvailability)[number]>();
    expectTypeOf<ControlEvidenceLevel>().toEqualTypeOf<(typeof rendererEvidence)[number]>();
    expectTypeOf<ControlOwnership>().toEqualTypeOf<(typeof rendererOwnership)[number]>();
    expectTypeOf<ControlRefreshState>().toEqualTypeOf<(typeof rendererRefreshStates)[number]>();

    expect(schema.$defs.availability.enum).toEqual(rendererAvailability);
    expect(schema.$defs.evidenceLevel.enum).toEqual(rendererEvidence);
    expect(schema.$defs.ownershipClass.enum).toEqual(rendererOwnership);

    const hostRefreshStates = [
      "idle",
      ...schema.$defs.activeRefresh.properties.state.enum.map(lowerInitial),
      ...schema.$defs.terminalRefresh.properties.outcome.enum.map(lowerInitial),
    ];
    expect(schema.$defs.terminalRefresh.properties.state.const).toBe("Completed");
    expect(hostRefreshStates).toEqual(rendererRefreshStates);
  });

  it("accepts the shared renderer fixture and enforces the protocol page size", () => {
    const valid = readyControlSnapshot(1);
    expect(isControlSnapshot(valid)).toBe(true);

    const event = valid.activity.items[0];
    expect(event).toBeDefined();
    if (!event) return;

    const maximumPage = readyControlSnapshot(2, {
      activity: {
        items: Array.from({ length: 50 }, () => event),
        nextCursorToken: null,
        truncated: false,
      },
    });
    const oversizedPage = readyControlSnapshot(3, {
      activity: {
        items: Array.from({ length: 51 }, () => event),
        nextCursorToken: null,
        truncated: false,
      },
    });

    expect(isControlSnapshot(maximumPage)).toBe(true);
    expect(isControlSnapshot(oversizedPage)).toBe(false);
    expect(protocolLimits().activityPageSize).toBe(50);
  });

  it("fails closed on bridge shapes that cannot pass the main-process contract", () => {
    const valid = readyControlSnapshot(1);
    const missingReasonCategory = structuredClone(valid) as unknown as {
      overall: Record<string, unknown>;
    };
    Reflect.deleteProperty(missingReasonCategory.overall, "reasonCategory");
    expect(isControlSnapshot(missingReasonCategory)).toBe(false);
    expect(
      isControlSnapshot({
        ...valid,
        overall: {
          ...valid.overall,
          availability: "degraded",
          reasonCategory: null,
        },
      }),
    ).toBe(false);
    expect(
      isControlSnapshot({
        ...valid,
        refreshedAt: -1,
      }),
    ).toBe(false);
    expect(
      isControlSnapshot({
        ...valid,
        toolchain: { ...valid.toolchain, totalCount: valid.toolchain.items.length + 1 },
      }),
    ).toBe(false);
    expect(
      isControlSnapshot({
        ...valid,
        selectedProject: { ...valid.selectedProject, fingerprintState: "stale" },
      }),
    ).toBe(false);
    expect(
      isControlSnapshot({
        ...valid,
        studio: { ...valid.studio, processPresent: "yes" },
      }),
    ).toBe(false);
    expect(
      isControlSnapshot({
        ...valid,
        rojo: { ...valid.rojo, processPresent: null },
      }),
    ).toBe(false);
    expect(
      isControlSnapshot({
        ...valid,
        studioMcp: { ...valid.studioMcp, processPresent: 1 },
      }),
    ).toBe(false);
    expect(
      isControlSnapshot({
        ...valid,
        overall: { ...valid.overall, reason: "invalid\ud800text" },
      }),
    ).toBe(false);
    expect(
      isControlSnapshot({
        ...valid,
        overall: { ...valid.overall, nextAction: "" },
      }),
    ).toBe(false);
    expect(
      isControlSnapshot(
        new Proxy(
          {},
          {
            ownKeys() {
              throw new Error("hostile bridge object");
            },
          },
        ),
      ),
    ).toBe(false);
  });
});
