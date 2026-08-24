import { useMemo, useState } from "react";
import type { CodexTimelineEntry } from "./codex-types";
import type {
  ControlActivityCategory,
  ControlActivityDetail,
  ControlActivityEvent,
  ControlSeverity,
} from "./control-types";
import { formatTimestamp, StatusBadge } from "./ui-components";
import type { CodexClientState } from "./use-codex-client";
import { CONTROL_ACTIVITY_VIEW_LIMIT, type ControlClientState } from "./use-control-client";

const MAX_COMBINED_ACTIVITY_ITEMS = 250;

type ActivityCategoryFilter = "all" | ControlActivityCategory | "codex";
type ActivitySeverityFilter = "all" | ControlSeverity;

interface DisplayActivityEvent {
  readonly key: string;
  readonly timestamp: number;
  readonly category: Exclude<ActivityCategoryFilter, "all">;
  readonly severity: ControlSeverity;
  readonly message: string;
  readonly details: readonly DisplayActivityDetail[];
  readonly source: "Control host" | "Codex inspection";
}

interface DisplayActivityDetail extends ControlActivityDetail {
  readonly key: string;
}

const categoryLabels: Readonly<Record<DisplayActivityEvent["category"], string>> = {
  host: "Host",
  project: "Project",
  toolchain: "Toolchain",
  studio: "Studio",
  rojo: "Rojo",
  studioMcp: "Studio MCP",
  refresh: "Refresh",
  security: "Security",
  application: "Application",
  codex: "Codex",
};

function codexSeverity(entry: CodexTimelineEntry): ControlSeverity {
  if (entry.kind === "error") return "error";
  if (entry.kind === "approval" || entry.kind === "notice") return "warning";
  return "info";
}

function withDetailKeys(
  eventKey: string,
  details: readonly ControlActivityDetail[],
): readonly DisplayActivityDetail[] {
  const occurrences = new Map<string, number>();
  return details.map((detail) => {
    const identity = JSON.stringify([detail.label, detail.value]);
    const occurrence = (occurrences.get(identity) ?? 0) + 1;
    occurrences.set(identity, occurrence);
    return { ...detail, key: `${eventKey}:detail:${identity}:${occurrence}` };
  });
}

function fromControlEvent(event: ControlActivityEvent): DisplayActivityEvent {
  const key = `control:${event.eventToken}`;
  return {
    key,
    timestamp: event.timestamp,
    category: event.category,
    severity: event.severity,
    message: event.message,
    details: withDetailKeys(key, event.details),
    source: "Control host",
  };
}

function fromCodexEntry(entry: CodexTimelineEntry): DisplayActivityEvent {
  const details: ControlActivityDetail[] = [
    { label: "Kind", value: entry.kind },
    { label: "Phase", value: entry.phase },
  ];
  if (entry.status !== null) details.push({ label: "Status", value: entry.status });
  const key = `codex:${entry.sequence}`;
  return {
    key,
    timestamp: entry.timestamp,
    category: "codex",
    severity: codexSeverity(entry),
    message: entry.title,
    details: withDetailKeys(key, details),
    source: "Codex inspection",
  };
}

function activityCopyText(event: DisplayActivityEvent): string {
  const lines = [
    `${formatTimestamp(event.timestamp)} · ${event.source} · ${categoryLabels[event.category]} · ${event.severity}`,
    event.message,
  ];
  for (const detail of event.details) lines.push(`${detail.label}: ${detail.value}`);
  return lines.join("\n");
}

async function writeClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText !== undefined) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const temporary = document.createElement("textarea");
  temporary.value = text;
  temporary.setAttribute("readonly", "");
  temporary.style.position = "fixed";
  temporary.style.opacity = "0";
  document.body.append(temporary);
  temporary.select();
  const copied = document.execCommand("copy");
  temporary.remove();
  if (!copied) throw new Error("Clipboard copy was rejected.");
}

function isCategoryFilter(value: string): value is ActivityCategoryFilter {
  return value === "all" || Object.hasOwn(categoryLabels, value);
}

function isSeverityFilter(value: string): value is ActivitySeverityFilter {
  return value === "all" || value === "info" || value === "warning" || value === "error";
}

export function ActivityPage({
  client,
  control,
  showTimestamps,
  wrapText,
}: {
  readonly client: CodexClientState;
  readonly control: ControlClientState;
  readonly showTimestamps: boolean;
  readonly wrapText: boolean;
}) {
  const [category, setCategory] = useState<ActivityCategoryFilter>("all");
  const [severity, setSeverity] = useState<ActivitySeverityFilter>("all");
  const [clearedCodexThrough, setClearedCodexThrough] = useState(0);
  const [copyStatus, setCopyStatus] = useState("");
  const [copyError, setCopyError] = useState<string | null>(null);
  const hostEntries = control.snapshot.activity.items;
  const visibleCodexEntries = client.snapshot.timeline.filter(
    (entry) => entry.sequence > clearedCodexThrough,
  );
  const combined = useMemo(
    () =>
      [...hostEntries.map(fromControlEvent), ...visibleCodexEntries.map(fromCodexEntry)]
        .sort((left, right) => right.timestamp - left.timestamp)
        .slice(0, MAX_COMBINED_ACTIVITY_ITEMS),
    [hostEntries, visibleCodexEntries],
  );
  const entries = useMemo(
    () =>
      combined.filter(
        (entry) =>
          (category === "all" || entry.category === category) &&
          (severity === "all" || entry.severity === severity),
      ),
    [category, combined, severity],
  );
  const localBounded =
    hostEntries.length + visibleCodexEntries.length > combined.length ||
    control.snapshot.activity.truncated ||
    client.snapshot.streamTruncated;
  const hostViewLimitReached = hostEntries.length >= CONTROL_ACTIVITY_VIEW_LIMIT;

  const copyEvent = async (event: DisplayActivityEvent) => {
    setCopyError(null);
    try {
      await writeClipboard(activityCopyText(event));
      setCopyStatus(`Copied sanitized ${event.source.toLowerCase()} event.`);
    } catch {
      setCopyStatus("");
      setCopyError("The sanitized event could not be copied to the clipboard.");
    }
  };

  const clearView = () => {
    const highestCodexSequence = client.snapshot.timeline.reduce(
      (maximum, entry) => Math.max(maximum, entry.sequence),
      clearedCodexThrough,
    );
    setClearedCodexThrough(highestCodexSequence);
    control.clearActivityView();
    setCopyStatus("");
    setCopyError(null);
  };

  return (
    <section className="page" aria-labelledby="activity-title" data-page-view="activity">
      <header className="page-heading">
        <div>
          <p className="eyebrow">Bounded sanitized events</p>
          <h1 id="activity-title" tabIndex={-1}>
            Activity
          </h1>
          <p>
            Control-host events and existing application inspection records are merged as inert
            plain text. Raw protocol frames, paths, process IDs, and command lines are excluded.
          </p>
        </div>
        <StatusBadge
          label={localBounded ? "History bounded" : "Session only"}
          tone={localBounded ? "pending" : "unknown"}
        />
      </header>

      <section className="metric-grid metric-grid--three" aria-label="Activity summary">
        <article className="metric-card">
          <span>Control events loaded</span>
          <strong>{hostEntries.length}</strong>
          <small>Maximum local host view: {CONTROL_ACTIVITY_VIEW_LIMIT}</small>
        </article>
        <article className="metric-card">
          <span>Application records</span>
          <strong>{visibleCodexEntries.length}</strong>
          <small>Current Codex inspection session</small>
        </article>
        <article className="metric-card">
          <span>Snapshot refreshed</span>
          <strong>{control.snapshot.refreshedAt === null ? "Never" : "Received"}</strong>
          <small>{formatTimestamp(control.snapshot.refreshedAt)}</small>
        </article>
      </section>

      {localBounded ? (
        <div className="inline-notice" role="status">
          <strong>Some earlier activity is outside this local view</strong>
          <span>
            Use bounded pagination when available; raw logs are never loaded into the renderer.
          </span>
        </div>
      ) : null}
      {control.operationError === null ? null : (
        <div className="inline-alert" role="alert">
          <strong>{control.operationError.message}</strong>
        </div>
      )}
      {copyError === null ? null : (
        <div className="inline-alert" role="alert">
          <strong>{copyError}</strong>
        </div>
      )}

      <section className="section-block" aria-labelledby="activity-stream-title">
        <div className="section-heading section-heading--controls activity-heading-controls">
          <div>
            <p className="section-kicker">Current local view</p>
            <h2 id="activity-stream-title">Sanitized activity</h2>
          </div>
          <div className="activity-filters">
            <label className="select-field" htmlFor="activity-category-filter">
              <span>Category</span>
              <select
                id="activity-category-filter"
                value={category}
                onChange={(event) => {
                  if (isCategoryFilter(event.currentTarget.value))
                    setCategory(event.currentTarget.value);
                }}
              >
                <option value="all">All categories</option>
                {Object.entries(categoryLabels).map(([value, label]) => (
                  <option value={value} key={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="select-field" htmlFor="activity-severity-filter">
              <span>Severity</span>
              <select
                id="activity-severity-filter"
                value={severity}
                onChange={(event) => {
                  if (isSeverityFilter(event.currentTarget.value))
                    setSeverity(event.currentTarget.value);
                }}
              >
                <option value="all">All severities</option>
                <option value="info">Info</option>
                <option value="warning">Warning</option>
                <option value="error">Error</option>
              </select>
            </label>
          </div>
        </div>
        <div className="activity-view-actions">
          <p className="filter-summary" aria-live="polite">
            Showing <strong>{entries.length}</strong> of {combined.length} bounded records.
          </p>
          <button
            className="button button--secondary"
            type="button"
            disabled={combined.length === 0}
            onClick={clearView}
          >
            Clear local view
          </button>
        </div>

        {entries.length === 0 ? (
          <div className="empty-state empty-state--compact">
            <strong>
              {combined.length === 0 ? "No activity in this local view" : "No matching records"}
            </strong>
            <span>
              {combined.length === 0
                ? "Refresh observations to receive new sanitized host events."
                : "Choose another category or severity filter."}
            </span>
          </div>
        ) : (
          <ol
            className="timeline-list control-activity-list"
            data-wrap={wrapText}
            aria-label="Filtered sanitized activity"
          >
            {entries.map((entry) => (
              <li
                className={`timeline-entry timeline-entry--severity-${entry.severity}`}
                key={entry.key}
              >
                <div className="timeline-entry__heading">
                  <div>
                    <span className="timeline-entry__kind">
                      {categoryLabels[entry.category]} · {entry.source}
                    </span>
                    <h3>{entry.message}</h3>
                  </div>
                  {showTimestamps ? <time>{formatTimestamp(entry.timestamp)}</time> : null}
                </div>
                <div className="timeline-entry__meta">
                  <span>{entry.severity}</span>
                  <span>{entry.category}</span>
                </div>
                {entry.details.length === 0 ? null : (
                  <dl className="activity-detail-list">
                    {entry.details.map((detail) => (
                      <div key={detail.key}>
                        <dt>{detail.label}</dt>
                        <dd>{detail.value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                <button
                  className="button button--secondary activity-copy-button"
                  type="button"
                  onClick={() => void copyEvent(entry)}
                >
                  Copy sanitized event
                </button>
              </li>
            ))}
          </ol>
        )}

        <div className="pagination-actions">
          <span>
            {hostViewLimitReached
              ? `The ${CONTROL_ACTIVITY_VIEW_LIMIT}-event local host-view limit has been reached.`
              : control.snapshot.activity.nextCursorToken === null
                ? "No additional bounded page is available."
                : "An older bounded page is available."}
          </span>
          <button
            className="button button--secondary"
            type="button"
            disabled={
              control.snapshot.activity.nextCursorToken === null ||
              control.pendingOperation !== null ||
              hostViewLimitReached
            }
            onClick={() => void control.loadMoreActivity()}
          >
            {control.pendingOperation === "activity-page" ? "Loading…" : "Load older activity"}
          </button>
        </div>
      </section>

      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {copyStatus}
      </p>
    </section>
  );
}
