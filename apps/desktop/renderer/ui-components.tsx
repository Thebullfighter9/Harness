import type { CodexTimelineEntry } from "./codex-types";
import type { ControlEvidenceLevel } from "./control-types";

export type StatusTone = "ready" | "pending" | "unknown" | "unavailable" | "blocked";

const statusGlyph: Readonly<Record<StatusTone, string>> = {
  ready: "✓",
  pending: "…",
  unknown: "?",
  unavailable: "×",
  blocked: "!",
};

const evidencePresentation: Readonly<
  Record<ControlEvidenceLevel, { readonly label: string; readonly tone: StatusTone }>
> = {
  verified: { label: "Verified", tone: "ready" },
  observed: { label: "Observed", tone: "pending" },
  inferred: { label: "Inferred", tone: "unknown" },
  unknown: { label: "Unknown", tone: "unknown" },
};

const dateTimeFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

const timelineKindLabels: Readonly<Record<CodexTimelineEntry["kind"], string>> = {
  "agent-message": "Agent message",
  item: "Item",
  command: "Command",
  "file-change": "File change",
  mcp: "MCP",
  approval: "Approval",
  error: "Error",
  notice: "Notice",
};

export function formatTimestamp(value: number | null): string {
  if (value === null) return "Never";
  const milliseconds = Math.abs(value) < 100_000_000_000 ? value * 1_000 : value;
  const date = new Date(milliseconds);
  return Number.isNaN(date.getTime()) ? "Unknown" : dateTimeFormatter.format(date);
}

function timestampAttribute(value: number): string | undefined {
  const milliseconds = Math.abs(value) < 100_000_000_000 ? value * 1_000 : value;
  const date = new Date(milliseconds);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

export function BrandMark({ compact = false }: { readonly compact?: boolean }) {
  return (
    <span className="brand-mark" data-compact={compact || undefined} aria-hidden="true">
      <svg viewBox="0 0 40 40" role="presentation" focusable="false">
        <path d="M9 12.5 20 6l11 6.5v15L20 34 9 27.5z" />
        <path d="m14 16 6-3.5 6 3.5v8l-6 3.5-6-3.5z" />
        <path d="M9 20h5m12 0h5M20 6v6.5M20 27.5V34" />
      </svg>
    </span>
  );
}

export function StatusBadge({
  label,
  tone,
}: {
  readonly label: string;
  readonly tone: StatusTone;
}) {
  return (
    <span className={`status-badge status-badge--${tone}`}>
      <span className="status-badge__icon" aria-hidden="true">
        {statusGlyph[tone]}
      </span>
      <span>{label}</span>
    </span>
  );
}

export function EvidenceBadge({ level }: { readonly level: ControlEvidenceLevel }) {
  const presentation = evidencePresentation[level];
  return (
    <span
      className={`evidence-badge evidence-badge--${level}`}
      role="img"
      aria-label={`Evidence level: ${presentation.label}`}
    >
      <span aria-hidden="true">Evidence</span>
      <strong>{presentation.label}</strong>
    </span>
  );
}

export function TimelineList({
  entries,
  showTimestamps,
  wrapText,
  emptyTitle,
  emptyDetail,
  label,
}: {
  readonly entries: readonly CodexTimelineEntry[];
  readonly showTimestamps: boolean;
  readonly wrapText: boolean;
  readonly emptyTitle: string;
  readonly emptyDetail: string;
  readonly label: string;
}) {
  if (entries.length === 0) {
    return (
      <div className="empty-state empty-state--compact">
        <span className="empty-state__glyph" aria-hidden="true">
          ○
        </span>
        <strong>{emptyTitle}</strong>
        <span>{emptyDetail}</span>
      </div>
    );
  }

  return (
    <ol className="timeline-list" aria-label={label} data-wrap={wrapText}>
      {entries.map((entry) => (
        <li className={`timeline-entry timeline-entry--${entry.kind}`} key={entry.sequence}>
          <div className="timeline-entry__heading">
            <div>
              <span className="timeline-entry__kind">{timelineKindLabels[entry.kind]}</span>
              <h3>{entry.title}</h3>
            </div>
            {showTimestamps ? (
              <time dateTime={timestampAttribute(entry.timestamp)}>
                {formatTimestamp(entry.timestamp)}
              </time>
            ) : null}
          </div>
          <div className="timeline-entry__meta">
            <span>{entry.phase}</span>
            {entry.status === null ? null : <span>{entry.status}</span>}
          </div>
          {entry.body === null ? null : <p className="timeline-entry__body">{entry.body}</p>}
        </li>
      ))}
    </ol>
  );
}
