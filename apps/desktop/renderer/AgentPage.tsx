import { useEffect, useRef, useState } from "react";
import type { CodexSnapshot, CodexStatusState } from "./codex-types";
import { formatTimestamp, StatusBadge, type StatusTone, TimelineList } from "./ui-components";
import type { CodexClientState } from "./use-codex-client";

const ANNOUNCEMENT_DELAY_MS = 300;
const PROMPT_SECURITY_CODE = "CODEX_RESTRICTED_READ_UNAVAILABLE";
const PROMPT_SECURITY_MESSAGE =
  "Restricted readable roots and complete inherited-capability isolation are not proven for the verified Codex runtime. Prompt submission stays disabled.";

const accountLabels = {
  none: "Not connected",
  chatgpt: "ChatGPT managed",
  apiKey: "Codex-managed API key",
  amazonBedrock: "Amazon Bedrock managed",
} as const;

const threadStatusLabels = {
  notLoaded: "Not loaded",
  idle: "Idle",
  active: "Active",
  systemError: "System error",
} as const;

const turnStateLabels = {
  inProgress: "Active",
  completed: "Completed",
  interrupted: "Interrupted",
  failed: "Failed",
} as const;

function statusPresentation(state: CodexStatusState): {
  readonly label: string;
  readonly tone: StatusTone;
} {
  if (state === "ready") return { label: "Ready", tone: "ready" };
  if (state === "starting" || state === "stopping") {
    return { label: state === "starting" ? "Starting" : "Stopping", tone: "pending" };
  }
  if (state === "unavailable" || state === "crashed") {
    return { label: state === "crashed" ? "Crashed" : "Unavailable", tone: "unavailable" };
  }
  return { label: "Stopped", tone: "unknown" };
}

type TurnStatus = NonNullable<CodexSnapshot["activeTurn"]>["status"] | null;

function completedSequence(snapshot: CodexSnapshot): number {
  return snapshot.timeline.reduce(
    (maximum, entry) => (entry.phase === "completed" ? Math.max(maximum, entry.sequence) : maximum),
    0,
  );
}

function conciseTitle(title: string): string {
  const normalized = title.replace(/\s+/gu, " ").trim();
  return normalized.length <= 80 ? normalized : `${normalized.slice(0, 77)}…`;
}

function turnStatusAnnouncement(previous: TurnStatus, current: TurnStatus): string | null {
  if (previous === current) return null;
  if (current === "inProgress") return "Codex turn started.";
  if (current === "completed") return "Codex turn completed.";
  if (current === "interrupted") return "Codex turn interrupted.";
  if (current === "failed") return "Codex turn failed.";
  return previous === "inProgress" ? "Codex turn ended." : null;
}

function useTurnAnnouncement(snapshot: CodexSnapshot, active: boolean): string {
  const [announcement, setAnnouncement] = useState("");
  const activeRef = useRef(false);
  const threadTokenRef = useRef<string | null>(null);
  const turnStatusRef = useRef<TurnStatus>(null);
  const completedSequenceRef = useRef(0);
  const pendingMessagesRef = useRef<string[]>([]);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    [],
  );

  useEffect(() => {
    const currentThreadToken = snapshot.activeThread?.token ?? null;
    const currentTurnStatus = snapshot.activeTurn?.status ?? null;
    const currentCompletedSequence = completedSequence(snapshot);

    if (!active) {
      activeRef.current = false;
      threadTokenRef.current = currentThreadToken;
      turnStatusRef.current = currentTurnStatus;
      completedSequenceRef.current = currentCompletedSequence;
      pendingMessagesRef.current = [];
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = null;
      setAnnouncement("");
      return;
    }

    if (!activeRef.current || threadTokenRef.current !== currentThreadToken) {
      activeRef.current = true;
      threadTokenRef.current = currentThreadToken;
      turnStatusRef.current = currentTurnStatus;
      completedSequenceRef.current = currentCompletedSequence;
      pendingMessagesRef.current = [];
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = null;
      setAnnouncement("");
      return;
    }

    const messages: string[] = [];
    const statusMessage = turnStatusAnnouncement(turnStatusRef.current, currentTurnStatus);
    if (statusMessage !== null) messages.push(statusMessage);
    turnStatusRef.current = currentTurnStatus;

    const newCompletedEntries = snapshot.timeline.filter(
      (entry) => entry.phase === "completed" && entry.sequence > completedSequenceRef.current,
    );
    completedSequenceRef.current = Math.max(completedSequenceRef.current, currentCompletedSequence);
    const latestEntry = newCompletedEntries.at(-1);
    if (latestEntry !== undefined) {
      const itemLabel = newCompletedEntries.length === 1 ? "item" : "items";
      messages.push(
        `Codex added ${newCompletedEntries.length} completed ${itemLabel}. Latest: ${conciseTitle(latestEntry.title)}.`,
      );
    }

    if (messages.length === 0) return;
    for (const message of messages) {
      if (!pendingMessagesRef.current.includes(message)) pendingMessagesRef.current.push(message);
    }
    if (timerRef.current !== null) return;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setAnnouncement(pendingMessagesRef.current.join(" "));
      pendingMessagesRef.current = [];
    }, ANNOUNCEMENT_DELAY_MS);
  }, [active, snapshot]);

  return announcement;
}

export function AgentPage({
  active,
  client,
  compactLayout,
  showTimestamps,
  wrapText,
}: {
  readonly active: boolean;
  readonly client: CodexClientState;
  readonly compactLayout: boolean;
  readonly showTimestamps: boolean;
  readonly wrapText: boolean;
}) {
  const { snapshot, bridgeAvailable, loading, operationError, cancelPending, cancelActiveTurn } =
    client;
  const [contextOpen, setContextOpen] = useState(false);
  const [threadsOpen, setThreadsOpen] = useState(false);
  const threadsToggleRef = useRef<HTMLButtonElement | null>(null);
  const threadsCloseRef = useRef<HTMLButtonElement | null>(null);
  const turnAnnouncement = useTurnAnnouncement(snapshot, active);
  const status = statusPresentation(snapshot.status.state);
  const turnInProgress = snapshot.activeTurn?.status === "inProgress";
  const defaultModel = snapshot.models.find((model) => model.isDefault);
  const modelSummary =
    defaultModel === undefined
      ? snapshot.models.length === 0
        ? "No models reported"
        : `${snapshot.models.length} available · no default reported`
      : `${defaultModel.displayName} · ${snapshot.models.length} available`;
  const effortSummary =
    defaultModel === undefined
      ? "No default effort reported"
      : `${defaultModel.defaultEffort} · ${defaultModel.efforts.length} reported`;
  const threadSummary =
    snapshot.activeThread === null
      ? snapshot.threads.length === 0
        ? "New conversation unavailable · no history"
        : "New conversation unavailable · history only"
      : snapshot.activeTurn === null
        ? "Selected metadata · history only · continuation blocked"
        : "Current-session thread · turn recorded";
  const turnSummary = turnInProgress
    ? cancelPending
      ? "Active · cancellation pending"
      : bridgeAvailable && !loading
        ? "Active · cancel available"
        : "Active · cancel unavailable"
    : snapshot.activeTurn === null
      ? "No active turn"
      : `${turnStateLabels[snapshot.activeTurn.status]} · no cancel`;
  const ThreadsPanel = compactLayout ? "div" : "aside";

  useEffect(() => {
    if (!compactLayout) setThreadsOpen(false);
  }, [compactLayout]);

  useEffect(() => {
    if (!compactLayout || !threadsOpen) return;
    threadsCloseRef.current?.focus();
    const onDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setThreadsOpen(false);
        threadsToggleRef.current?.focus();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = [...document.querySelectorAll<HTMLElement>("#agent-threads button")].filter(
        (element) => !element.hasAttribute("disabled"),
      );
      const first = focusable.at(0);
      const last = focusable.at(-1);
      if (first === undefined || last === undefined) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (!focusable.includes(document.activeElement as HTMLElement)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onDocumentKeyDown);
    return () => document.removeEventListener("keydown", onDocumentKeyDown);
  }, [compactLayout, threadsOpen]);

  return (
    <section className="page page--wide" aria-labelledby="agent-title" data-page-view="agent">
      <header className="page-heading agent-heading">
        <div>
          <p className="eyebrow">Secure inspection workspace</p>
          <h1 id="agent-title" tabIndex={-1}>
            Agent
          </h1>
          <p>
            Inspect bounded Codex metadata and current-session records. Legacy threads remain
            history-only, and no renderer prompt can enter the App Server.
          </p>
        </div>
        <div className="heading-actions">
          <StatusBadge label={status.label} tone={status.tone} />
          {compactLayout ? (
            <button
              className="button button--secondary agent-threads-toggle"
              type="button"
              aria-expanded={threadsOpen}
              aria-controls="agent-threads"
              data-agent-threads-toggle
              ref={threadsToggleRef}
              onClick={() => setThreadsOpen(true)}
            >
              View threads
            </button>
          ) : null}
          <button
            className="button button--secondary"
            type="button"
            aria-expanded={contextOpen}
            aria-controls="agent-context"
            onClick={() => setContextOpen((current) => !current)}
          >
            {contextOpen ? "Hide context" : "Show context"}
          </button>
        </div>
      </header>

      <dl className="agent-status-summary" aria-label="Agent session summary">
        <div>
          <dt>Project</dt>
          <dd title={snapshot.status.projectName}>{snapshot.status.projectName}</dd>
        </div>
        <div>
          <dt>Thread</dt>
          <dd>{threadSummary}</dd>
        </div>
        <div>
          <dt>Default model</dt>
          <dd>{modelSummary}</dd>
        </div>
        <div>
          <dt>Default effort</dt>
          <dd>{effortSummary}</dd>
        </div>
        <div>
          <dt>Connection</dt>
          <dd>{status.label}</dd>
        </div>
        <div>
          <dt>Security</dt>
          <dd>Prompts blocked</dd>
        </div>
        <div>
          <dt>Turn</dt>
          <dd>{turnSummary}</dd>
        </div>
      </dl>

      {snapshot.status.error === null ? null : (
        <div className="inline-alert" role="alert">
          <strong>{snapshot.status.error.message}</strong>
          <span>{snapshot.status.error.code}</span>
        </div>
      )}
      {operationError === null || operationError.code === snapshot.status.error?.code ? null : (
        <div className="inline-alert" role="alert">
          <strong>{operationError.message}</strong>
          <span>{operationError.code}</span>
        </div>
      )}

      <div
        className="agent-shell"
        data-context-open={contextOpen}
        data-threads-open={threadsOpen || undefined}
      >
        {compactLayout && threadsOpen ? (
          <button
            className="agent-threads-backdrop"
            type="button"
            aria-label="Dismiss thread list"
            onClick={() => {
              setThreadsOpen(false);
              threadsToggleRef.current?.focus();
            }}
          />
        ) : null}
        <ThreadsPanel
          className="agent-threads"
          id="agent-threads"
          aria-labelledby="agent-threads-title"
          aria-modal={compactLayout || undefined}
          data-mobile-sheet={compactLayout || undefined}
          hidden={compactLayout && !threadsOpen}
          role={compactLayout ? "dialog" : undefined}
        >
          <div className="panel-heading">
            <div>
              <p className="section-kicker">Bounded metadata</p>
              <h2 id="agent-threads-title">Threads</h2>
            </div>
            <div className="agent-threads__heading-actions">
              <span className="compact-state">{snapshot.threads.length}</span>
              {compactLayout ? (
                <button
                  className="button button--secondary agent-threads-close"
                  type="button"
                  aria-label="Close thread list"
                  ref={threadsCloseRef}
                  onClick={() => {
                    setThreadsOpen(false);
                    threadsToggleRef.current?.focus();
                  }}
                >
                  ×
                </button>
              ) : null}
            </div>
          </div>
          <div className="history-only-notice">
            <strong>History only</strong>
            <span>Conversation history is unavailable. Threads cannot be opened or continued.</span>
          </div>
          {snapshot.threads.length === 0 ? (
            <div className="empty-state empty-state--compact">
              <strong>No project threads</strong>
              <span>No thread metadata was returned for this workspace.</span>
            </div>
          ) : (
            <ol className="thread-list">
              {snapshot.threads.map((thread, index) => {
                const selected = snapshot.activeThread?.token === thread.token;
                return (
                  <li key={thread.token} data-selected={selected || undefined}>
                    <div className="thread-list__heading">
                      <strong>Thread {index + 1}</strong>
                      <StatusBadge label="History only" tone="blocked" />
                    </div>
                    <span>
                      {threadStatusLabels[thread.status]} ·{" "}
                      {thread.ephemeral ? "temporary" : "saved"}
                    </span>
                    {showTimestamps ? (
                      <small>Updated {formatTimestamp(thread.updatedAt)}</small>
                    ) : null}
                    <small>History unavailable</small>
                  </li>
                );
              })}
            </ol>
          )}
        </ThreadsPanel>

        <section className="agent-conversation" aria-labelledby="agent-conversation-title">
          <div className="panel-heading panel-heading--bordered">
            <div>
              <p className="section-kicker">Plain-text session stream</p>
              <h2 id="agent-conversation-title">Conversation</h2>
            </div>
            <span className="compact-state">{snapshot.timeline.length} / 200</span>
          </div>

          <p className="approval-policy-note">
            Approval and elicitation requests are auto-declined by main-process policy and can only
            appear as inert text records. This renderer has no approval action.
          </p>
          {snapshot.streamTruncated ? (
            <p className="bounded-note" role="status">
              Earlier records were omitted to preserve the reviewed snapshot bounds.
            </p>
          ) : null}

          <TimelineList
            entries={snapshot.timeline}
            showTimestamps={showTimestamps}
            wrapText={wrapText}
            emptyTitle="No current-session conversation"
            emptyDetail="Legacy thread transcripts are not loaded, and this application has not started a turn."
            label="Current-session Codex timeline"
          />

          <section className="composer" aria-labelledby="composer-title">
            <div className="panel-heading">
              <div>
                <p className="section-kicker">Fail-closed boundary</p>
                <h2 id="composer-title">Prompt</h2>
              </div>
              <StatusBadge label="Blocked" tone="blocked" />
            </div>
            <label htmlFor="agent-prompt">Message</label>
            <textarea
              id="agent-prompt"
              value=""
              rows={5}
              aria-describedby="agent-prompt-security agent-prompt-code"
              placeholder="Prompt submission is unavailable."
              disabled
              readOnly
            />
            <div className="composer__security" id="agent-prompt-security">
              <strong>Prompt submission is intentionally disabled</strong>
              <span>{PROMPT_SECURITY_MESSAGE}</span>
              <code id="agent-prompt-code">{PROMPT_SECURITY_CODE}</code>
            </div>
            <div className="composer__actions">
              <span>
                {loading
                  ? "Loading the inspected snapshot…"
                  : bridgeAvailable
                    ? "Secure bridge available for inspection only"
                    : "Secure bridge unavailable"}
              </span>
              <div>
                <button
                  className="button button--secondary"
                  type="button"
                  disabled={!turnInProgress || !bridgeAvailable || loading || cancelPending}
                  onClick={() => void cancelActiveTurn()}
                >
                  {cancelPending ? "Canceling…" : "Cancel active turn"}
                </button>
                <button className="button button--primary" type="button" disabled>
                  Send unavailable
                </button>
              </div>
            </div>
          </section>
        </section>

        {contextOpen ? (
          <aside className="agent-context" id="agent-context" aria-labelledby="agent-context-title">
            <div className="panel-heading">
              <div>
                <p className="section-kicker">Optional inspection</p>
                <h2 id="agent-context-title">Context</h2>
              </div>
            </div>

            <section aria-labelledby="account-context-title">
              <h3 id="account-context-title">Account</h3>
              <dl className="fact-list">
                <div>
                  <dt>Connection</dt>
                  <dd>{accountLabels[snapshot.account.type]}</dd>
                </div>
                <div>
                  <dt>Plan</dt>
                  <dd>{snapshot.account.planType ?? "Not reported"}</dd>
                </div>
                <div>
                  <dt>Active turn</dt>
                  <dd>{snapshot.activeTurn?.status ?? "None"}</dd>
                </div>
              </dl>
            </section>

            <section aria-labelledby="model-context-title">
              <div className="context-section-heading">
                <h3 id="model-context-title">Models</h3>
                <span>{snapshot.models.length}</span>
              </div>
              {snapshot.models.length === 0 ? (
                <p>No model inventory received.</p>
              ) : (
                <ul className="context-list">
                  {snapshot.models.map((model) => (
                    <li key={model.token}>
                      <strong>{model.displayName}</strong>
                      <span>{model.isDefault ? "Default" : "Available"}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section aria-labelledby="mcp-context-title">
              <div className="context-section-heading">
                <h3 id="mcp-context-title">MCP servers</h3>
                <span>{snapshot.mcpServers.length}</span>
              </div>
              {snapshot.mcpServers.length === 0 ? (
                <p>No MCP inventory received.</p>
              ) : (
                <ul className="context-list">
                  {snapshot.mcpServers.map((server) => (
                    <li key={server.name}>
                      <strong>{server.title ?? server.name}</strong>
                      <span>{server.toolCount} tools reported</span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="context-caveat">
                Observed inventory is not capability-isolation proof.
              </p>
            </section>
          </aside>
        ) : null}
      </div>

      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {turnAnnouncement}
      </p>
    </section>
  );
}
