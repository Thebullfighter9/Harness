import type {
  ControlAvailability,
  ControlPublicStatus,
  ControlRefreshState,
} from "./control-types";
import type { StatusTone } from "./ui-components";

export interface StatusPresentation {
  readonly label: string;
  readonly tone: StatusTone;
}

export const availabilityLabels: Readonly<Record<ControlAvailability, string>> = {
  ready: "Ready",
  degraded: "Degraded",
  unavailable: "Unavailable",
  unknown: "Unknown",
};

export function controlStatusPresentation(status: ControlPublicStatus): StatusPresentation {
  if (status.availability === "unavailable") {
    return { label: availabilityLabels.unavailable, tone: "unavailable" };
  }
  if (status.availability === "degraded") {
    return { label: availabilityLabels.degraded, tone: "pending" };
  }
  if (status.availability === "unknown") {
    return { label: availabilityLabels.unknown, tone: "unknown" };
  }
  if (status.evidence === "verified") {
    return { label: availabilityLabels.ready, tone: "ready" };
  }
  if (status.evidence === "observed") {
    return { label: "Observed ready", tone: "pending" };
  }
  return { label: "Needs verification", tone: "unknown" };
}

export function isRefreshActive(state: ControlRefreshState): boolean {
  return (
    state === "queued" || state === "acquiring" || state === "running" || state === "cancelling"
  );
}
