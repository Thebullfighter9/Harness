import { useCallback, useEffect, useRef, useState } from "react";
import {
  codexClientErrors,
  createUnavailableSnapshot,
  invokeCodexBridge,
  isCodexSnapshot,
  resolveCodexBridge,
} from "./codex-client";
import type { CodexBridge, CodexError, CodexSnapshot } from "./codex-types";

export type CodexPendingOperation =
  | "refresh"
  | "retry-start"
  | "create-thread"
  | "open-thread"
  | "send-message";

export interface CodexClientState {
  readonly snapshot: CodexSnapshot;
  readonly bridgeAvailable: boolean;
  readonly loading: boolean;
  readonly operationError: CodexError | null;
  readonly pendingOperation: CodexPendingOperation | null;
  readonly cancelPending: boolean;
  readonly refresh: () => Promise<boolean>;
  readonly retryStart: () => Promise<boolean>;
  readonly createThread: (input: { readonly modelToken?: string }) => Promise<boolean>;
  readonly openThread: (input: {
    readonly threadToken: string;
    readonly modelToken?: string;
  }) => Promise<boolean>;
  readonly sendMessage: (input: {
    readonly text: string;
    readonly modelToken?: string;
    readonly effortToken?: string;
  }) => Promise<boolean>;
  readonly cancelActiveTurn: () => Promise<boolean>;
}

export function useCodexClient(): CodexClientState {
  const [snapshot, setSnapshot] = useState(createUnavailableSnapshot);
  const [bridgeAvailable, setBridgeAvailable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [operationError, setOperationError] = useState<CodexError | null>(null);
  const [pendingOperation, setPendingOperation] = useState<CodexPendingOperation | null>(null);
  const [cancelPending, setCancelPending] = useState(false);
  const bridgeRef = useRef<CodexBridge | null>(null);
  const mountedRef = useRef(true);
  const latestRevisionRef = useRef(-1);
  const pendingOperationRef = useRef<CodexPendingOperation | null>(null);
  const cancelPendingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applySnapshot = useCallback((candidate: unknown): boolean => {
    if (!isCodexSnapshot(candidate)) {
      if (mountedRef.current) setOperationError(codexClientErrors.invalidResponse);
      return false;
    }
    if (candidate.revision <= latestRevisionRef.current) return false;
    latestRevisionRef.current = candidate.revision;
    if (mountedRef.current) {
      setSnapshot(candidate);
      setOperationError(null);
    }
    return true;
  }, []);

  useEffect(() => {
    const bridge = resolveCodexBridge();
    bridgeRef.current = bridge;
    setBridgeAvailable(bridge !== null);

    if (bridge === null) {
      setOperationError(codexClientErrors.bridgeUnavailable);
      setLoading(false);
      return;
    }

    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = bridge.onSnapshot((candidate) => {
        applySnapshot(candidate);
      });
    } catch {
      setOperationError(codexClientErrors.invalidResponse);
    }

    void invokeCodexBridge(() => bridge.getSnapshot()).then((result) => {
      if (!mountedRef.current) return;
      if (result.ok) {
        applySnapshot(result.value);
      } else {
        setOperationError(result.error);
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
      name: CodexPendingOperation,
      operation: (bridge: CodexBridge) => Promise<unknown>,
    ): Promise<boolean> => {
      const bridge = bridgeRef.current;
      if (bridge === null) {
        if (mountedRef.current) setOperationError(codexClientErrors.bridgeUnavailable);
        return false;
      }
      if (pendingOperationRef.current !== null) return false;

      pendingOperationRef.current = name;
      if (mountedRef.current) {
        setPendingOperation(name);
        setOperationError(null);
      }

      try {
        const result = await invokeCodexBridge(() => operation(bridge));
        if (!mountedRef.current) return false;
        if (!result.ok) {
          setOperationError(result.error);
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
    if (bridge === null) {
      if (mountedRef.current) setOperationError(codexClientErrors.bridgeUnavailable);
      return false;
    }
    if (cancelPendingRef.current) return false;

    cancelPendingRef.current = true;
    if (mountedRef.current) {
      setCancelPending(true);
      setOperationError(null);
    }

    try {
      const result = await invokeCodexBridge(() => bridge.cancelActiveTurn());
      if (!mountedRef.current) return false;
      if (!result.ok) {
        setOperationError(result.error);
        return false;
      }
      applySnapshot(result.value);
      return true;
    } finally {
      cancelPendingRef.current = false;
      if (mountedRef.current) setCancelPending(false);
    }
  }, [applySnapshot]);

  return {
    snapshot,
    bridgeAvailable,
    loading,
    operationError,
    pendingOperation,
    cancelPending,
    refresh: () => runOperation("refresh", (bridge) => bridge.refresh()),
    retryStart: () => runOperation("retry-start", (bridge) => bridge.retryStart()),
    createThread: (input) => runOperation("create-thread", (bridge) => bridge.createThread(input)),
    openThread: (input) => runOperation("open-thread", (bridge) => bridge.openThread(input)),
    sendMessage: (input) => runOperation("send-message", (bridge) => bridge.sendMessage(input)),
    cancelActiveTurn: runCancellation,
  };
}
