import { performance } from "node:perf_hooks";
import contract from "./control-desktop-contract.cjs";

const { CHANNELS, OPERATIONS, validateRequest, validateResponse, validateSnapshot } = contract;

const MAX_RENDERER_REQUESTS_IN_FLIGHT = 4;
const MAX_RENDERER_CANCELLATIONS_IN_FLIGHT = 1;
const MAX_RENDERER_REQUESTS_PER_WINDOW = 30;
const MAX_RENDERER_CANCELLATIONS_PER_WINDOW = 6;
const RENDERER_REQUEST_WINDOW_MS = 10_000;

const SAFE_ERRORS = Object.freeze({
  RBX_HOST_NOT_INITIALIZED: {
    message: "The local Roblox control service is not ready.",
    retryable: true,
  },
  RBX_HOST_BUSY: {
    message: "The bounded local observation lane is busy. Try again shortly.",
    retryable: true,
  },
  RBX_HOST_TIMEOUT: {
    message: "The local Roblox control service did not answer before its deadline.",
    retryable: true,
  },
  RBX_HOST_CRASHED: {
    message: "The local Roblox control service stopped unexpectedly.",
    retryable: true,
  },
  RBX_HOST_PROTOCOL_ERROR: {
    message: "The local Roblox control service returned data outside the reviewed contract.",
    retryable: false,
  },
  RBX_HOST_PROTOCOL_INCOMPATIBLE: {
    message: "The local Roblox control service uses an incompatible protocol.",
    retryable: false,
  },
  RBX_HOST_EXECUTABLE_NOT_FOUND: {
    message: "The exact RBX Control host binary is unavailable.",
    retryable: true,
  },
  RBX_HOST_RESTART_LIMIT: {
    message: "The bounded host restart limit was reached for this app session.",
    retryable: false,
  },
  RBX_PROJECT_TOKEN_INVALID: {
    message: "The selected project is stale or belongs to another renderer.",
    retryable: true,
  },
  RBX_REFRESH_ALREADY_ACTIVE: {
    message: "A bounded local observation refresh is already active.",
    retryable: true,
  },
  RBX_REFRESH_COOLDOWN: {
    message: "Wait briefly before starting another local observation refresh.",
    retryable: true,
  },
  RBX_REFRESH_TOKEN_INVALID: {
    message: "The refresh is no longer active or belongs to another renderer.",
    retryable: false,
  },
  RBX_ACTIVITY_CURSOR_INVALID: {
    message: "The activity page is stale or belongs to another renderer.",
    retryable: true,
  },
  RBX_CONTEXT_INVALID_PARAMS: {
    message: "The context preview request was rejected because its input was invalid.",
    retryable: false,
  },
  RBX_CONTEXT_TOKEN_INVALID: {
    message: "A context identifier is stale or belongs to another host session.",
    retryable: false,
  },
  RBX_CONTEXT_NOT_FOUND: {
    message: "The requested reviewed context is not available for this project.",
    retryable: false,
  },
  RBX_CONTEXT_RESULT_TOO_LARGE: {
    message: "The context plan exceeded the reviewed response limit and was rejected.",
    retryable: false,
  },
  RBX_CONTEXT_UNAVAILABLE: {
    message: "Read-only context planning is unavailable for this host session.",
    retryable: false,
  },
  RBX_CONTROLLER_DISPOSED: {
    message: "The local Roblox control service is shutting down.",
    retryable: true,
  },
  RBX_RENDERER_SESSION_STALE: {
    message: "The renderer control session is no longer valid.",
    retryable: true,
  },
  RBX_CONTROL_ARGUMENT_INVALID: {
    message: "The control request was rejected because its input was invalid.",
    retryable: false,
  },
  RBX_CONTROL_RENDERER_BUSY: {
    message: "Too many control requests are already in progress. Wait before retrying.",
    retryable: true,
  },
  RBX_CONTROL_RENDERER_RATE_LIMITED: {
    message: "Too many control requests were sent recently. Wait before retrying.",
    retryable: true,
  },
});

const GENERIC_ERROR = Object.freeze({
  code: "RBX_CONTROL_OPERATION_FAILED",
  message: "The local observation failed without exposing internal details.",
  retryable: true,
});

const RENDERER_DENIED = Object.freeze({
  code: "RBX_CONTROL_RENDERER_DENIED",
  message: "This renderer is not authorized to use the control bridge.",
  retryable: false,
});

function safeError(error) {
  const code = typeof error?.code === "string" ? error.code : undefined;
  const known = code === undefined ? undefined : SAFE_ERRORS[code];
  return known === undefined ? GENERIC_ERROR : { code, ...known };
}

export function normalizeControlRendererUrl(value) {
  try {
    const url = new URL(value);
    url.hash = "";
    if (url.search.length > 0) return null;
    return url.href;
  } catch {
    return null;
  }
}

export class ControlDesktopIpc {
  constructor({ ipcMain, controller, allowedRendererUrls, now = () => performance.now() }) {
    if (
      typeof ipcMain?.handle !== "function" ||
      typeof ipcMain?.removeHandler !== "function" ||
      typeof controller?.createRendererSession !== "function"
    ) {
      throw new TypeError("ControlDesktopIpc requires compatible main-process dependencies.");
    }
    if (!Array.isArray(allowedRendererUrls) || allowedRendererUrls.length === 0) {
      throw new TypeError("At least one exact control renderer URL is required.");
    }
    if (typeof now !== "function") throw new TypeError("A monotonic clock function is required.");
    this.ipcMain = ipcMain;
    this.controller = controller;
    this.allowedRendererUrls = new Set(
      allowedRendererUrls.map((value) => {
        const normalized = normalizeControlRendererUrl(value);
        if (normalized === null) throw new TypeError("An allowed control renderer URL is invalid.");
        return normalized;
      }),
    );
    this.now = now;
    this.webContents = new Map();
    this.registered = false;
  }

  register() {
    if (this.registered) return;
    for (const operation of OPERATIONS) {
      this.ipcMain.handle(CHANNELS[operation], (event, input) =>
        this.handle(operation, event, input),
      );
    }
    this.registered = true;
  }

  authorize(webContents) {
    if (
      !Number.isSafeInteger(webContents?.id) ||
      typeof webContents.once !== "function" ||
      typeof webContents.removeListener !== "function" ||
      typeof webContents.send !== "function" ||
      typeof webContents.isDestroyed !== "function"
    ) {
      throw new TypeError("A compatible WebContents is required.");
    }
    const existing = this.webContents.get(webContents.id);
    if (existing?.webContents === webContents) return;
    if (existing !== undefined) this.revoke(existing.webContents);
    const session = this.controller.createRendererSession();
    const onDestroyed = () => this.revoke(webContents);
    webContents.once("destroyed", onDestroyed);
    const unsubscribe = session.subscribe((snapshot) => this.sendSnapshot(webContents, snapshot));
    this.webContents.set(webContents.id, {
      webContents,
      onDestroyed,
      session,
      unsubscribe,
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
    entry.unsubscribe();
    entry.session.close();
  }

  isTrusted(event) {
    const sender = event?.sender;
    const entry = this.webContents.get(sender?.id);
    if (entry === undefined || entry.webContents !== sender || sender.isDestroyed()) return false;
    if (event.senderFrame === undefined || event.senderFrame !== sender.mainFrame) return false;
    const normalized = normalizeControlRendererUrl(event.senderFrame.url);
    return normalized !== null && this.allowedRendererUrls.has(normalized);
  }

  beginRendererRequest(operation, webContents) {
    const admission = this.webContents.get(webContents.id).admission;
    const cancellation = operation === "cancelRefresh";
    const now = this.now();
    const windowStart = now - RENDERER_REQUEST_WINDOW_MS;
    const starts = cancellation ? admission.cancellationStarts : admission.requestStarts;
    while (starts[0] <= windowStart) starts.shift();

    if (cancellation) {
      if (admission.cancellationsInFlight >= MAX_RENDERER_CANCELLATIONS_IN_FLIGHT) {
        return { errorCode: "RBX_CONTROL_RENDERER_BUSY" };
      }
      if (starts.length >= MAX_RENDERER_CANCELLATIONS_PER_WINDOW) {
        return { errorCode: "RBX_CONTROL_RENDERER_RATE_LIMITED" };
      }
      admission.cancellationsInFlight += 1;
    } else {
      if (admission.requestsInFlight >= MAX_RENDERER_REQUESTS_IN_FLIGHT) {
        return { errorCode: "RBX_CONTROL_RENDERER_BUSY" };
      }
      if (starts.length >= MAX_RENDERER_REQUESTS_PER_WINDOW) {
        return { errorCode: "RBX_CONTROL_RENDERER_RATE_LIMITED" };
      }
      admission.requestsInFlight += 1;
    }
    starts.push(now);
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        if (cancellation) admission.cancellationsInFlight -= 1;
        else admission.requestsInFlight -= 1;
      },
    };
  }

  async handle(operation, event, input) {
    if (!this.isTrusted(event)) {
      return validateResponse(operation, { ok: false, error: RENDERER_DENIED });
    }
    const admission = this.beginRendererRequest(operation, event.sender);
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
          error: {
            code: "RBX_CONTROL_ARGUMENT_INVALID",
            ...SAFE_ERRORS.RBX_CONTROL_ARGUMENT_INVALID,
          },
        });
      }
      const session = this.webContents.get(event.sender.id)?.session;
      if (session === undefined) {
        return validateResponse(operation, { ok: false, error: RENDERER_DENIED });
      }
      try {
        return validateResponse(operation, {
          ok: true,
          value: await session[operation](request),
        });
      } catch (error) {
        return validateResponse(operation, { ok: false, error: safeError(error) });
      }
    } finally {
      admission.release();
    }
  }

  sendSnapshot(webContents, candidate) {
    const entry = this.webContents.get(webContents?.id);
    if (entry === undefined || entry.webContents !== webContents) return;
    try {
      const snapshot = validateSnapshot(candidate);
      if (webContents.isDestroyed()) {
        this.revoke(webContents);
        return;
      }
      const normalized = normalizeControlRendererUrl(webContents.getURL?.());
      if (normalized === null || !this.allowedRendererUrls.has(normalized)) return;
      webContents.send(CHANNELS.snapshot, snapshot);
    } catch {
      this.revoke(webContents);
    }
  }

  dispose() {
    if (!this.registered) return;
    for (const operation of OPERATIONS) this.ipcMain.removeHandler(CHANNELS[operation]);
    for (const { webContents } of [...this.webContents.values()]) this.revoke(webContents);
    this.registered = false;
  }
}
