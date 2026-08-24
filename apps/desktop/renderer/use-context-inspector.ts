import { useCallback, useEffect, useRef, useState } from "react";
import {
  controlClientErrors,
  invokeContextPreviewBridge,
  resolveControlBridge,
} from "./control-client";
import type { ContextPreviewPlan, ControlError } from "./control-types";

export interface ContextInspectorState {
  readonly plan: ContextPreviewPlan | null;
  readonly error: ControlError | null;
  readonly pending: boolean;
  readonly announcement: string;
  readonly preview: (question: string) => Promise<boolean>;
  readonly clear: () => void;
}

export function useContextInspector(projectToken: string | null): ContextInspectorState {
  const [plan, setPlan] = useState<ContextPreviewPlan | null>(null);
  const [error, setError] = useState<ControlError | null>(null);
  const [pending, setPending] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const mountedRef = useRef(true);
  const pendingRef = useRef(false);
  const generationRef = useRef(0);
  const projectTokenRef = useRef(projectToken);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
    };
  }, []);

  useEffect(() => {
    projectTokenRef.current = projectToken;
    generationRef.current += 1;
    pendingRef.current = false;
    setPending(false);
    setPlan(null);
    setError(null);
    setAnnouncement("");
  }, [projectToken]);

  const clear = useCallback(() => {
    generationRef.current += 1;
    pendingRef.current = false;
    setPending(false);
    setPlan(null);
    setError(null);
    setAnnouncement("The local context preview was cleared. No project files were changed.");
  }, []);

  const preview = useCallback(async (question: string): Promise<boolean> => {
    const activeProjectToken = projectTokenRef.current;
    if (activeProjectToken === null || pendingRef.current) return false;
    setPlan(null);
    setError(null);
    const bridge = resolveControlBridge();
    if (bridge === null) {
      setError(controlClientErrors.bridgeUnavailable);
      setAnnouncement(controlClientErrors.bridgeUnavailable.message);
      return false;
    }

    pendingRef.current = true;
    setPending(true);
    setAnnouncement("Planning bounded read-only context.");
    const generation = generationRef.current + 1;
    generationRef.current = generation;
    try {
      const result = await invokeContextPreviewBridge(() =>
        bridge.previewContext({ projectToken: activeProjectToken, question }),
      );
      if (!mountedRef.current || generationRef.current !== generation) return false;
      if (!result.ok) {
        setError(result.error);
        setAnnouncement(result.error.message);
        return false;
      }
      if (result.value.projectToken !== activeProjectToken || result.value.question !== question) {
        setError(controlClientErrors.invalidResponse);
        setAnnouncement(controlClientErrors.invalidResponse.message);
        return false;
      }
      setPlan(result.value);
      setAnnouncement(
        `Context preview ready with ${result.value.routes.length} selected routes and ${result.value.documents.length} documents.`,
      );
      return true;
    } finally {
      if (mountedRef.current && generationRef.current === generation) {
        pendingRef.current = false;
        setPending(false);
      }
    }
  }, []);

  return { plan, error, pending, announcement, preview, clear };
}
