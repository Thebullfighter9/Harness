import { useCallback, useEffect, useRef, useState } from "react";
import {
  controlClientErrors,
  createUnavailableControlSnapshot,
  invokeControlBridge,
  isControlSnapshot,
  resolveControlBridge,
} from "./control-client";
import type {
  ControlActivityEvent,
  ControlBridge,
  ControlError,
  ControlRefreshState,
  ControlSnapshot,
} from "./control-types";

export const CONTROL_ACTIVITY_VIEW_LIMIT = 150;

export type ControlPendingOperation =
  | "refresh"
  | "list-projects"
  | "select-project"
  | "activity-page";

export interface ControlClientState {
  readonly snapshot: ControlSnapshot;
  readonly bridgeAvailable: boolean;
  readonly loading: boolean;
  readonly operationError: ControlError | null;
  readonly pendingOperation: ControlPendingOperation | null;
  readonly cancelPending: boolean;
  readonly announcement: string;
  readonly refresh: () => Promise<boolean>;
  readonly cancelRefresh: () => Promise<boolean>;
  readonly listProjects: () => Promise<boolean>;
  readonly selectProject: (projectToken: string) => Promise<boolean>;
  readonly loadMoreActivity: () => Promise<boolean>;
  readonly clearActivityView: () => void;
}

function mergedActivity(
  current: ControlSnapshot["activity"],
  page: ControlSnapshot["activity"],
): ControlSnapshot["activity"] {
  const byToken = new Map<string, ControlActivityEvent>();
  for (const item of current.items) byToken.set(item.eventToken, item);
  for (const item of page.items) byToken.set(item.eventToken, item);
  const ordered = [...byToken.values()].sort((left, right) => right.timestamp - left.timestamp);
  const bounded = ordered.slice(0, CONTROL_ACTIVITY_VIEW_LIMIT);
  return {
    items: bounded,
    nextCursorToken: page.nextCursorToken,
    truncated: current.truncated || page.truncated || ordered.length > bounded.length,
  };
}

function refreshAnnouncement(
  previousState: ControlRefreshState,
  previousProgress: number | null,
  snapshot: ControlSnapshot,
): string | null {
  const current = snapshot.refresh;
  if (current.state !== previousState) {
    switch (current.state) {
      case "queued":
      case "acquiring":
      case "running":
        return "Roblox control refresh started.";
      case "cancelling":
        return "Roblox control refresh cancellation requested.";
      case "succeeded":
        return "Roblox control refresh completed.";
      case "cancelled":
        return "Roblox control refresh cancelled.";
      case "failed":
        return "Roblox control refresh failed.";
      case "timedOut":
        return "Roblox control refresh timed out.";
      case "rejected":
        return "Roblox control refresh was rejected.";
      case "idle":
        return null;
    }
  }
  if (
    current.state === "running" &&
    current.progressPercent !== null &&
    (previousProgress === null ||
      current.progressPercent === 100 ||
      Math.abs(current.progressPercent - previousProgress) >= 10)
  ) {
    return current.progressMessage === null
      ? `Roblox control refresh is ${current.progressPercent}% complete.`
      : `${current.progressMessage} ${current.progressPercent}% complete.`;
  }
  return null;
}

export function useControlClient(): ControlClientState {
  const [snapshot, setSnapshot] = useState(createUnavailableControlSnapshot);
  const [bridgeAvailable, setBridgeAvailable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [operationError, setOperationError] = useState<ControlError | null>(null);
  const [pendingOperation, setPendingOperation] = useState<ControlPendingOperation | null>(null);
  const [cancelPending, setCancelPending] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const bridgeRef = useRef<ControlBridge | null>(null);
  const snapshotRef = useRef(snapshot);
  const mountedRef = useRef(true);
  const sessionTokenRef = useRef<string | null>(null);
  const latestRevisionRef = useRef(-1);
  const pendingOperationRef = useRef<ControlPendingOperation | null>(null);
  const cancelPendingRef = useRef(false);
  const subscriptionErrorRef = useRef<ControlError | null>(null);
  const refreshStateRef = useRef<ControlRefreshState>("idle");
  const refreshProgressRef = useRef<number | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applySnapshot = useCallback((candidate: unknown): boolean => {
    if (!isControlSnapshot(candidate)) {
      if (mountedRef.current) {
        setOperationError(controlClientErrors.invalidResponse);
        setAnnouncement(controlClientErrors.invalidResponse.message);
      }
      return false;
    }

    const sessionChanged = sessionTokenRef.current !== candidate.sessionToken;
    if (!sessionChanged && candidate.revision <= latestRevisionRef.current) return false;
    sessionTokenRef.current = candidate.sessionToken;
    latestRevisionRef.current = candidate.revision;

    const nextAnnouncement = refreshAnnouncement(
      refreshStateRef.current,
      refreshProgressRef.current,
      candidate,
    );
    refreshStateRef.current = candidate.refresh.state;
    refreshProgressRef.current = candidate.refresh.progressPercent;

    if (mountedRef.current) {
      setSnapshot((current) => {
        const next = !sessionChanged
          ? { ...candidate, activity: mergedActivity(current.activity, candidate.activity) }
          : candidate;
        snapshotRef.current = next;
        return next;
      });
      setOperationError(subscriptionErrorRef.current);
      if (nextAnnouncement !== null) setAnnouncement(nextAnnouncement);
    }
    return true;
  }, []);

  const applyActivityPage = useCallback((candidate: unknown): boolean => {
    if (!isControlSnapshot(candidate)) {
      if (mountedRef.current) {
        setOperationError(controlClientErrors.invalidResponse);
        setAnnouncement(controlClientErrors.invalidResponse.message);
      }
      return false;
    }

    if (sessionTokenRef.current === null || candidate.sessionToken !== sessionTokenRef.current) {
      return false;
    }

    latestRevisionRef.current = Math.max(latestRevisionRef.current, candidate.revision);
    if (mountedRef.current) {
      setSnapshot((current) => {
        if (current.sessionToken !== candidate.sessionToken) return current;
        const next = {
          ...current,
          revision: Math.max(current.revision, candidate.revision),
          activity: mergedActivity(current.activity, candidate.activity),
        };
        snapshotRef.current = next;
        return next;
      });
      setOperationError(subscriptionErrorRef.current);
    }
    return true;
  }, []);

  useEffect(() => {
    const bridge = resolveControlBridge();
    bridgeRef.current = bridge;
    subscriptionErrorRef.current = null;
    setBridgeAvailable(bridge !== null);

    if (bridge === null) {
      setOperationError(controlClientErrors.bridgeUnavailable);
      setAnnouncement(controlClientErrors.bridgeUnavailable.message);
      setLoading(false);
      return;
    }

    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = bridge.onSnapshot((candidate) => {
        applySnapshot(candidate);
      });
      if (typeof unsubscribe !== "function") throw new TypeError("Invalid control subscription.");
    } catch {
      subscriptionErrorRef.current = controlClientErrors.subscriptionFailure;
      setOperationError(controlClientErrors.subscriptionFailure);
      setAnnouncement(controlClientErrors.subscriptionFailure.message);
    }

    void invokeControlBridge(() => bridge.getSnapshot()).then((result) => {
      if (!mountedRef.current) return;
      if (result.ok) {
        applySnapshot(result.value);
      } else {
        setOperationError(result.error);
        setAnnouncement(result.error.message);
      }
      setLoading(false);
    });

    return () => {
      bridgeRef.current = null;
      try {
        unsubscribe?.();
      } catch {
        // The component is already leaving; the preload bridge owns listener removal.
      }
    };
  }, [applySnapshot]);

  const runOperation = useCallback(
    async (
      name: ControlPendingOperation,
      operation: (bridge: ControlBridge) => Promise<unknown>,
    ): Promise<boolean> => {
      const bridge = bridgeRef.current;
      if (bridge === null) {
        if (mountedRef.current) setOperationError(controlClientErrors.bridgeUnavailable);
        return false;
      }
      if (pendingOperationRef.current !== null) return false;

      pendingOperationRef.current = name;
      if (mountedRef.current) {
        setPendingOperation(name);
        setOperationError(null);
      }

      try {
        const result = await invokeControlBridge(() => operation(bridge));
        if (!mountedRef.current) return false;
        if (!result.ok) {
          setOperationError(result.error);
          setAnnouncement(result.error.message);
          return false;
        }
        applySnapshot(result.value);
        return true;
      } finally {
        pendingOperationRef.current = null;
        if (mountedRef.current) setPendingOperation(null);
      }
    },
    [applySnapshot],
  );

  const runCancellation = useCallback(async (): Promise<boolean> => {
    const bridge = bridgeRef.current;
    const refreshToken = snapshotRef.current.refresh.refreshToken;
    if (bridge === null || refreshToken === null) {
      if (bridge === null && mountedRef.current) {
        setOperationError(controlClientErrors.bridgeUnavailable);
      }
      return false;
    }
    if (cancelPendingRef.current) return false;

    cancelPendingRef.current = true;
    if (mountedRef.current) {
      setCancelPending(true);
      setOperationError(null);
    }

    try {
      const result = await invokeControlBridge(() => bridge.cancelRefresh({ refreshToken }));
      if (!mountedRef.current) return false;
      if (!result.ok) {
        setOperationError(result.error);
        setAnnouncement(result.error.message);
        return false;
      }
      applySnapshot(result.value);
      return true;
    } finally {
      cancelPendingRef.current = false;
      if (mountedRef.current) setCancelPending(false);
    }
  }, [applySnapshot]);

  const runActivityPage = useCallback(async (): Promise<boolean> => {
    const bridge = bridgeRef.current;
    const cursorToken = snapshotRef.current.activity.nextCursorToken;
    if (bridge === null || cursorToken === null) {
      if (bridge === null && mountedRef.current) {
        setOperationError(controlClientErrors.bridgeUnavailable);
      }
      return false;
    }
    if (pendingOperationRef.current !== null) return false;

    pendingOperationRef.current = "activity-page";
    if (mountedRef.current) {
      setPendingOperation("activity-page");
      setOperationError(null);
    }

    try {
      const result = await invokeControlBridge(() => bridge.getActivityPage({ cursorToken }));
      if (!mountedRef.current) return false;
      if (!result.ok) {
        setOperationError(result.error);
        setAnnouncement(result.error.message);
        return false;
      }
      return applyActivityPage(result.value);
    } finally {
      pendingOperationRef.current = null;
      if (mountedRef.current) setPendingOperation(null);
    }
  }, [applyActivityPage]);

  const clearActivityView = useCallback(() => {
    if (!mountedRef.current) return;
    setSnapshot((current) => {
      const next = {
        ...current,
        activity: { items: [], nextCursorToken: null, truncated: false },
      };
      snapshotRef.current = next;
      return next;
    });
    setAnnouncement("The local activity view was cleared. Host records were not deleted.");
  }, []);

  return {
    snapshot,
    bridgeAvailable,
    loading,
    operationError,
    pendingOperation,
    cancelPending,
    announcement,
    refresh: () => runOperation("refresh", (bridge) => bridge.refresh()),
    cancelRefresh: runCancellation,
    listProjects: () => runOperation("list-projects", (bridge) => bridge.listProjects()),
    selectProject: (projectToken) =>
      runOperation("select-project", (bridge) => bridge.selectProject({ projectToken })),
    loadMoreActivity: runActivityPage,
    clearActivityView,
  };
}
