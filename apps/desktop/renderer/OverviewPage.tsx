import { controlStatusPresentation, isRefreshActive } from "./app-model";
import type { ControlPublicStatus } from "./control-types";
import { EvidenceBadge, formatTimestamp, StatusBadge, type StatusTone } from "./ui-components";
import type { CodexClientState } from "./use-codex-client";
import type { ControlClientState } from "./use-control-client";

function codexStatus(state: CodexClientState["snapshot"]["status"]["state"]): {
  readonly label: string;
  readonly tone: StatusTone;
} {
  switch (state) {
    case "ready":
      return { label: "Ready", tone: "ready" };
    case "starting":
    case "stopping":
      return { label: state === "starting" ? "Starting" : "Stopping", tone: "pending" };
    case "crashed":
      return { label: "Crashed", tone: "unavailable" };
    case "unavailable":
      return { label: "Unavailable", tone: "unavailable" };
    case "stopped":
      return { label: "Stopped", tone: "unknown" };
  }
}

function StateCard({
  name,
  status,
  detail,
}: {
  readonly name: string;
  readonly status: ControlPublicStatus;
  readonly detail?: string;
}) {
  const presentation = controlStatusPresentation(status);
  return (
    <article className="status-card">
      <div className="status-card__heading">
        <h3>{name}</h3>
        <StatusBadge label={presentation.label} tone={presentation.tone} />
      </div>
      <EvidenceBadge level={status.evidence} />
      <p>{detail ?? status.reason}</p>
      <small className="data-source">Checked {formatTimestamp(status.checkedAt)}</small>
      {status.nextAction === null ? null : (
        <small className="safe-next-action">{status.nextAction}</small>
      )}
    </article>
  );
}

const missingProjectStatus: ControlPublicStatus = {
  availability: "unavailable",
  evidence: "unknown",
  checkedAt: null,
  reasonCategory: "resource_unavailable",
  reason: "No registered project is selected for observation.",
  nextAction: "Refresh after the reviewed project registry is available.",
};

export function OverviewPage({
  client,
  control,
}: {
  readonly client: CodexClientState;
  readonly control: ControlClientState;
}) {
  const codex = codexStatus(client.snapshot.status.state);
  const { snapshot } = control;
  const overall = controlStatusPresentation(snapshot.overall);
  const refreshActive = isRefreshActive(snapshot.refresh.state);
  const refreshPending = control.pendingOperation === "refresh";
  const operationBusy = control.pendingOperation !== null;
  const lastActivity = snapshot.activity.items.at(0);
  const projectStatus = snapshot.selectedProject ?? missingProjectStatus;

  return (
    <section className="page" aria-labelledby="overview-title" data-page-view="overview">
      <header className="page-heading">
        <div>
          <p className="eyebrow">Read-only control plane</p>
          <h1 id="overview-title" tabIndex={-1}>
            Overview
          </h1>
          <p>
            A coherent, sanitized snapshot from the local Roblox control service. Unknown and
            inferred state stays visibly distinct from verified evidence.
          </p>
        </div>
        <StatusBadge
          label={control.loading ? "Loading" : overall.label}
          tone={control.loading ? "pending" : overall.tone}
        />
      </header>

      <div className="security-banner" role="status">
        <span className="security-banner__icon" aria-hidden="true">
          !
        </span>
        <div>
          <strong>Agent execution is locked</strong>
          <p>
            Local project observation does not make Codex model access safe. Prompt submission
            remains blocked by <code>CODEX_RESTRICTED_READ_UNAVAILABLE</code>.
          </p>
        </div>
      </div>

      {control.loading ? (
        <div className="inline-notice" role="status">
          <strong>Loading control-service state</strong>
          <span>The renderer is waiting for one validated, bounded host snapshot.</span>
        </div>
      ) : null}
      {control.operationError === null ? null : (
        <div className="inline-alert" role="alert">
          <strong>{control.operationError.message}</strong>
          <details>
            <summary>Diagnostic code</summary>
            <code>{control.operationError.code}</code>
          </details>
        </div>
      )}
      {snapshot.providerTimedOut ? (
        <div className="inline-notice" role="status">
          <strong>Some observations timed out</strong>
          <span>
            Timed-out providers remain degraded or unknown; no successful state was inferred.
          </span>
        </div>
      ) : null}

      <fieldset className="connection-actions observation-actions">
        <legend className="sr-only">Control-service observation actions</legend>
        <div>
          <strong>
            {refreshActive ? "Observation refresh active" : "Local observation snapshot"}
          </strong>
          <span>
            {snapshot.refresh.progressMessage ??
              `Last refresh: ${formatTimestamp(snapshot.refreshedAt)}`}
          </span>
          {snapshot.refresh.progressPercent === null ? null : (
            <progress
              value={snapshot.refresh.progressPercent}
              max={100}
              aria-label="Observation refresh progress"
            >
              {snapshot.refresh.progressPercent}%
            </progress>
          )}
        </div>
        <button
          className="button button--primary"
          type="button"
          disabled={!control.bridgeAvailable || control.loading || operationBusy || refreshActive}
          onClick={() => void control.refresh()}
        >
          {refreshPending ? "Starting refresh…" : "Refresh observations"}
        </button>
        {refreshActive ? (
          <button
            className="button button--secondary"
            type="button"
            disabled={
              !control.bridgeAvailable ||
              control.cancelPending ||
              snapshot.refresh.refreshToken === null
            }
            onClick={() => void control.cancelRefresh()}
          >
            {control.cancelPending ? "Cancelling…" : "Cancel refresh"}
          </button>
        ) : null}
      </fieldset>

      <section className="metric-grid" aria-label="Control summary">
        <article className="metric-card">
          <span>Selected project</span>
          <strong>{snapshot.selectedProject?.displayName ?? "None"}</strong>
          <small>
            Validation: {snapshot.selectedProject?.validation ?? "unknown"} · Evidence:{" "}
            {projectStatus.evidence}
          </small>
        </article>
        <article className="metric-card">
          <span>Toolchain readiness</span>
          <strong>
            {snapshot.toolchain.readyCount} / {snapshot.toolchain.totalCount}
          </strong>
          <small>Evidence: {snapshot.toolchain.evidence}</small>
        </article>
        <article className="metric-card">
          <span>Studio mode</span>
          <strong>{snapshot.studio.mode === "unknown" ? "Unknown" : snapshot.studio.mode}</strong>
          <small>Ownership: {snapshot.studio.ownership}</small>
        </article>
        <article className="metric-card">
          <span>Current warnings</span>
          <strong>{snapshot.warnings.length}</strong>
          <small>Snapshot age: {Math.round(snapshot.dataAgeMs / 1_000)} seconds</small>
        </article>
      </section>

      <section className="section-block" aria-labelledby="system-state-title">
        <div className="section-heading">
          <div>
            <p className="section-kicker">Authoritative local observation</p>
            <h2 id="system-state-title">Connections and control</h2>
          </div>
          <span className="section-note">Snapshot revision {snapshot.revision}</span>
        </div>
        <div className="status-card-grid">
          <StateCard name="Roblox control host" status={snapshot.host} />
          <StateCard
            name="Registered project"
            status={projectStatus}
            {...(snapshot.selectedProject === null
              ? {}
              : {
                  detail: `${snapshot.selectedProject.displayName} · ${snapshot.selectedProject.validation}`,
                })}
          />
          <StateCard name="Portable toolchain" status={snapshot.toolchain} />
          <StateCard
            name="Roblox Studio"
            status={snapshot.studio}
            detail={`${snapshot.studio.reason} Ownership: ${snapshot.studio.ownership}.`}
          />
          <StateCard
            name="Rojo"
            status={snapshot.rojo}
            detail={`${snapshot.rojo.reason} Project match: ${snapshot.rojo.projectMatch}.`}
          />
          <StateCard
            name="Studio MCP"
            status={snapshot.studioMcp}
            detail={`${snapshot.studioMcp.reason} Read-only probe: ${snapshot.studioMcp.probe}.`}
          />
          <article className="status-card">
            <div className="status-card__heading">
              <h3>Codex App Server</h3>
              <StatusBadge label={codex.label} tone={codex.tone} />
            </div>
            <EvidenceBadge level="observed" />
            <p>
              {client.snapshot.status.error?.message ??
                "Sanitized inspection metadata only. Secure conversation remains unavailable."}
            </p>
            <small className="safe-next-action">Prompt submission remains blocked.</small>
          </article>
        </div>
      </section>

      {snapshot.warnings.length === 0 ? null : (
        <section className="section-block" aria-labelledby="warning-title">
          <div className="section-heading">
            <div>
              <p className="section-kicker">Bounded public diagnostics</p>
              <h2 id="warning-title">Current warnings</h2>
            </div>
          </div>
          <ul className="warning-list">
            {snapshot.warnings.map((warning) => (
              <li key={warning.warningToken} data-severity={warning.severity}>
                <strong>{warning.severity}</strong>
                <span>{warning.message}</span>
                <EvidenceBadge level={warning.evidence} />
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="section-block" aria-labelledby="recent-activity-title">
        <div className="section-heading">
          <div>
            <p className="section-kicker">Latest sanitized host record</p>
            <h2 id="recent-activity-title">Recent activity</h2>
          </div>
        </div>
        <div className="recent-record">
          {lastActivity === undefined ? (
            <p>No control-plane activity has been received in this application session.</p>
          ) : (
            <>
              <strong>{lastActivity.message}</strong>
              <span>
                {lastActivity.category} · {lastActivity.severity} ·{" "}
                {formatTimestamp(lastActivity.timestamp)}
              </span>
            </>
          )}
        </div>
      </section>
    </section>
  );
}
