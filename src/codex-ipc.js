import { performance } from "node:perf_hooks";
import contract from "./codex-desktop-contract.cjs";

const { CHANNELS, OPERATIONS, validateRequest, validateResponse, validateSnapshot } = contract;

const MAX_RENDERER_REQUESTS_IN_FLIGHT = 4;
const MAX_RENDERER_CANCELLATIONS_IN_FLIGHT = 1;
const MAX_RENDERER_REQUESTS_PER_WINDOW = 30;
const MAX_RENDERER_CANCELLATIONS_PER_WINDOW = 6;
const RENDERER_REQUEST_WINDOW_MS = 10_000;

const SAFE_ERRORS = Object.freeze({
  CODEX_APP_SERVER_NOT_READY: {
    message: "Codex is not ready. Retry the connection, then try again.",
    retryable: true,
  },
  CODEX_APP_SERVER_STOPPING: {
    message: "Codex is stopping. Wait for cleanup before retrying.",
    retryable: true,
  },
  CODEX_APP_SERVER_REQUIRES_STOP: {
    message: "Codex must finish cleanup before it can restart.",
    retryable: true,
  },
  CODEX_EXECUTABLE_NOT_FOUND: {
    message: "A supported, verified Codex executable is unavailable.",
    retryable: true,
  },
  CODEX_EXECUTABLE_MISMATCH: {
    message: "The Codex executable does not match the reviewed protocol lock.",
    retryable: false,
  },
  CODEX_MODEL_TOKEN_INVALID: {
    message: "The selected model is no longer available. Refresh the Codex state.",
    retryable: true,
  },
  CODEX_EFFORT_TOKEN_INVALID: {
    message: "The selected reasoning effort is no longer available. Refresh the Codex state.",
    retryable: true,
  },
  CODEX_THREAD_TOKEN_INVALID: {
    message: "The selected project thread is no longer available. Refresh the Codex state.",
    retryable: true,
  },
  CODEX_ACTIVE_THREAD_REQUIRED: {
    message: "Create or open a project thread before sending a message.",
    retryable: false,
  },
  CODEX_ACTIVE_TURN_REQUIRED: {
    message: "There is no active Codex turn to cancel.",
    retryable: false,
  },
  CODEX_TURN_ALREADY_ACTIVE: {
    message: "Wait for or cancel the active Codex turn before starting another.",
    retryable: false,
  },
  CODEX_OPERATION_IN_PROGRESS: {
    message: "Another Codex state-changing operation is already in progress.",
    retryable: true,
  },
  CODEX_THREAD_CREATE_RATE_LIMITED: {
    message: "Too many project threads were created recently. Wait before creating another.",
    retryable: true,
  },
  CODEX_THREAD_CREATE_LIMIT_REACHED: {
    message: "The bounded project-thread creation limit was reached for this app session.",
    retryable: false,
  },
  CODEX_RENDERER_BUSY: {
    message: "Too many Codex requests are already in progress. Wait before retrying.",
    retryable: true,
  },
  CODEX_RENDERER_RATE_LIMITED: {
    message: "Too many Codex requests were sent recently. Wait before retrying.",
    retryable: true,
  },
  CODEX_RESTRICTED_READ_UNAVAILABLE: {
    message:
      "Conversation changes are disabled because this verified Codex protocol cannot restrict readable filesystem roots or isolate inherited tools.",
    retryable: false,
  },
  CODEX_ARGUMENT_INVALID: {
    message: "The Codex request was rejected because its input was invalid.",
    retryable: false,
  },
  CODEX_WORKING_DIRECTORY_DENIED: {
    message: "The Codex project scope did not match the configured application root.",
    retryable: false,
  },
  CODEX_PROTOCOL_ERROR: {
    message: "Codex returned data outside the reviewed protocol contract.",
    retryable: false,
  },
  CODEX_APP_SERVER_CRASHED: {
    message: "Codex stopped unexpectedly. Retry the connection after cleanup.",
    retryable: true,
  },
});

const GENERIC_ERROR = Object.freeze({
  code: "CODEX_OPERATION_FAILED",
  message: "The Codex operation failed without exposing internal details.",
  retryable: true,
});

const RENDERER_DENIED = Object.freeze({
  code: "CODEX_RENDERER_DENIED",
  message: "This renderer is not authorized to use the Codex bridge.",
  retryable: false,
});

function safeError(error) {
  const code = typeof error?.code === "string" ? error.code : undefined;
  const known = code === undefined ? undefined : SAFE_ERRORS[code];
  return known === undefined ? GENERIC_ERROR : { code, ...known };
}

export function normalizeRendererUrl(value) {
  try {
    const url = new URL(value);
    url.hash = "";
    if (url.search.length > 0) return null;
    return url.href;
  } catch {
    return null;
  }
}

export class CodexDesktopIpc {
  constructor({ ipcMain, controller, allowedRendererUrls, now = () => performance.now() }) {
    if (
      typeof ipcMain?.handle !== "function" ||
      typeof ipcMain?.removeHandler !== "function" ||
      typeof controller?.getSnapshot !== "function" ||
      typeof controller?.subscribe !== "function"
    ) {
      throw new TypeError("CodexDesktopIpc requires compatible main-process dependencies.");
    }
    if (!Array.isArray(allowedRendererUrls) || allowedRendererUrls.length === 0) {
      throw new TypeError("At least one exact renderer URL is required.");
    }
    if (typeof now !== "function") {
      throw new TypeError("CodexDesktopIpc requires a monotonic clock function.");
    }

    this.ipcMain = ipcMain;
    this.controller = controller;
    this.allowedRendererUrls = new Set(
      allowedRendererUrls.map((value) => {
        const normalized = normalizeRendererUrl(value);
        if (normalized === null) throw new TypeError("An allowed renderer URL is invalid.");
        return normalized;
      }),
    );
    this.now = now;
    this.webContents = new Map();
    this.registered = false;
    this.unsubscribe = undefined;
  }

  register() {
    if (this.registered) return;
    for (const operation of OPERATIONS) {
      this.ipcMain.handle(CHANNELS[operation], (event, input) =>
        this.handle(operation, event, input),
      );
    }
    this.unsubscribe = this.controller.subscribe((snapshot) => this.broadcast(snapshot));
    this.registered = true;
  }

  authorize(webContents) {
    if (
      !Number.isSafeInteger(webContents?.id) ||
      typeof webContents.on !== "function" ||
      typeof webContents.removeListener !== "function" ||
      typeof webContents.send !== "function" ||
      typeof webContents.isDestroyed !== "function"
    ) {
      throw new TypeError("A compatible WebContents is required.");
    }
    if (this.webContents.has(webContents.id)) return;
    const onDestroyed = () => this.revoke(webContents);
    webContents.once("destroyed", onDestroyed);
    this.webContents.set(webContents.id, {
      webContents,
      onDestroyed,
      admission: {
        requestsInFlight: 0,
        cancellationsInFlight: 0,
        requestStarts: [],
        cancellationStarts: [],
      },
    });
  }

  revoke(webContents) {
    const entry = this.webContents.get(webContents?.id);
    if (entry === undefined || entry.webContents !== webContents) return;
    this.webContents.delete(webContents.id);
    webContents.removeListener("destroyed", entry.onDestroyed);
  }

  isTrusted(event) {
    const sender = event?.sender;
    const entry = this.webContents.get(sender?.id);
    if (entry === undefined || entry.webContents !== sender || sender.isDestroyed()) return false;
    if (event.senderFrame === undefined || event.senderFrame !== sender.mainFrame) return false;
    const normalized = normalizeRendererUrl(event.senderFrame.url);
    return normalized !== null && this.allowedRendererUrls.has(normalized);
  }

  #beginRendererRequest(operation, webContents) {
    const entry = this.webContents.get(webContents.id);
    const admission = entry.admission;
    const isCancellation = operation === "cancelActiveTurn";
    const now = this.now();
    const windowStart = now - RENDERER_REQUEST_WINDOW_MS;

    if (isCancellation) {
      if (admission.cancellationsInFlight >= MAX_RENDERER_CANCELLATIONS_IN_FLIGHT) {
        return { errorCode: "CODEX_RENDERER_BUSY" };
      }
      while (admission.cancellationStarts[0] <= windowStart) {
        admission.cancellationStarts.shift();
      }
      if (admission.cancellationStarts.length >= MAX_RENDERER_CANCELLATIONS_PER_WINDOW) {
        return { errorCode: "CODEX_RENDERER_RATE_LIMITED" };
      }
      admission.cancellationStarts.push(now);
      admission.cancellationsInFlight += 1;
    } else {
      if (admission.requestsInFlight >= MAX_RENDERER_REQUESTS_IN_FLIGHT) {
        return { errorCode: "CODEX_RENDERER_BUSY" };
      }

      while (admission.requestStarts[0] <= windowStart) admission.requestStarts.shift();
      if (admission.requestStarts.length >= MAX_RENDERER_REQUESTS_PER_WINDOW) {
        return { errorCode: "CODEX_RENDERER_RATE_LIMITED" };
      }
      admission.requestStarts.push(now);
      admission.requestsInFlight += 1;
    }

    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        if (isCancellation) admission.cancellationsInFlight -= 1;
        else admission.requestsInFlight -= 1;
      },
    };
  }

  async handle(operation, event, input) {
    if (!this.isTrusted(event)) {
      return validateResponse(operation, { ok: false, error: RENDERER_DENIED });
    }
    const admission = this.#beginRendererRequest(operation, event.sender);
    if (admission.errorCode !== undefined) {
      return validateResponse(operation, {
        ok: false,
        error: { code: admission.errorCode, ...SAFE_ERRORS[admission.errorCode] },
      });
    }

    try {
      let request;
      try {
        request = validateRequest(operation, input);
      } catch {
        return validateResponse(operation, {
          ok: false,
          error: { code: "CODEX_ARGUMENT_INVALID", ...SAFE_ERRORS.CODEX_ARGUMENT_INVALID },
        });
      }

      // The reviewed CLI's readOnly policy can read the full host filesystem and cannot
      // isolate inherited MCP tools. Keep thread creation, thread resumption, and prompt
      // text behind a main-process fail-closed gate until both restrictions are represented
      // in the reviewed stable protocol lock. Existing threads remain history-only metadata.
      if (["createThread", "openThread", "sendMessage"].includes(operation)) {
        return validateResponse(operation, {
          ok: false,
          error: {
            code: "CODEX_RESTRICTED_READ_UNAVAILABLE",
            ...SAFE_ERRORS.CODEX_RESTRICTED_READ_UNAVAILABLE,
          },
        });
      }

      try {
        const value = await this.controller[operation](request);
        return validateResponse(operation, { ok: true, value });
      } catch (error) {
        return validateResponse(operation, { ok: false, error: safeError(error) });
      }
    } finally {
      admission.release();
    }
  }

  broadcast(candidate) {
    let snapshot;
    try {
      snapshot = validateSnapshot(candidate);
    } catch {
      return;
    }
    for (const { webContents } of this.webContents.values()) {
      try {
        if (webContents.isDestroyed()) {
          this.revoke(webContents);
          continue;
        }
        const normalized = normalizeRendererUrl(webContents.getURL?.());
        if (normalized === null || !this.allowedRendererUrls.has(normalized)) continue;
        webContents.send(CHANNELS.snapshot, snapshot);
      } catch {
        this.revoke(webContents);
      }
    }
  }

  dispose() {
    if (!this.registered) return;
    for (const operation of OPERATIONS) this.ipcMain.removeHandler(CHANNELS[operation]);
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    for (const { webContents, onDestroyed } of this.webContents.values()) {
      webContents.removeListener("destroyed", onDestroyed);
    }
    this.webContents.clear();
    this.registered = false;
  }
}
