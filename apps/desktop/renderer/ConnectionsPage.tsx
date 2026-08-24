import { controlStatusPresentation, isRefreshActive } from "./app-model";
import type { ControlEvidenceLevel, ControlPublicStatus } from "./control-types";
import { EvidenceBadge, formatTimestamp, StatusBadge, type StatusTone } from "./ui-components";
import type { CodexClientState } from "./use-codex-client";
import type { ControlClientState } from "./use-control-client";

function codexPresentation(state: CodexClientState["snapshot"]["status"]["state"]): {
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

function ConnectionCard({
  name,
  status,
  children,
}: {
  readonly name: string;
  readonly status: ControlPublicStatus;
  readonly children?: React.ReactNode;
}) {
  const presentation = controlStatusPresentation(status);
  return (
    <article className="connection-card">
      <div className="status-card__heading">
        <h2>{name}</h2>
        <StatusBadge label={presentation.label} tone={presentation.tone} />
      </div>
      <EvidenceBadge level={status.evidence} />
      <p>{status.reason}</p>
      {children}
      <dl className="connection-evidence">
        <div>
          <dt>Connection evidence</dt>
          <dd>{status.evidence}</dd>
        </div>
        {status.reasonCategory === null ? null : (
          <div>
            <dt>Reason category</dt>
            <dd>
              <code>{status.reasonCategory}</code>
            </dd>
          </div>
        )}
        <div>
          <dt>Last observation</dt>
          <dd>{formatTimestamp(status.checkedAt)}</dd>
        </div>
        <div>
          <dt>Safe next action</dt>
          <dd>{status.nextAction ?? "No action is required."}</dd>
        </div>
      </dl>
    </article>
  );
}

function localStatus(
  availability: ControlPublicStatus["availability"],
  evidence: ControlEvidenceLevel,
  reason: string,
  nextAction: string | null,
  checkedAt: number | null,
): ControlPublicStatus {
  return {
    availability,
    evidence,
    checkedAt,
    reasonCategory: availability === "ready" ? null : "observation_incomplete",
    reason,
    nextAction,
  };
}

function processPresenceLabel(
  present: boolean,
  status: ControlPublicStatus,
  presentLabel: string,
  absentLabel: string,
): string {
  if (present) return presentLabel;
  if (status.checkedAt === null || status.evidence === "unknown") return "not observed";
  return absentLabel;
}

function controlEligibilityLabel(
  eligible: boolean,
  status: ControlPublicStatus,
): "eligible" | "not eligible" | "not evaluated" {
  if (eligible) return "eligible";
  if (status.checkedAt === null || status.evidence === "unknown") return "not evaluated";
  return "not eligible";
}

export function ConnectionsPage({
  client,
  control,
}: {
  readonly client: CodexClientState;
  readonly control: ControlClientState;
}) {
  const { snapshot } = control;
  const overall = controlStatusPresentation(snapshot.overall);
  const codex = codexPresentation(client.snapshot.status.state);
  const refreshActive = isRefreshActive(snapshot.refresh.state);
  const operationBusy = control.pendingOperation !== null;
  const desktopBridgeStatus = localStatus(
    control.bridgeAvailable ? "ready" : "unavailable",
    control.bridgeAvailable ? "verified" : "unknown",
    control.bridgeAvailable
      ? "The fixed, runtime-validated desktop observation bridge is available."
      : "The fixed desktop observation bridge is unavailable.",
    control.bridgeAvailable ? null : "Restart RBX Control and inspect the host startup result.",
    snapshot.host.checkedAt,
  );
  const projectStatus =
    snapshot.selectedProject ??
    localStatus(
      "unavailable",
      "unknown",
      "No registered project is selected for observation.",
      "Refresh after the reviewed project registry is available.",
      null,
    );
  const codexStatus = localStatus(
    client.snapshot.status.state === "ready" ? "ready" : "unavailable",
    client.bridgeAvailable ? "observed" : "unknown",
    client.snapshot.status.error?.message ??
      "Sanitized Codex inspection metadata is available, but project-only model access is not verified.",
    "Keep prompt submission disabled until blocker 0004 is resolved.",
    client.snapshot.refreshedAt,
  );

  return (
    <section className="page" aria-labelledby="connections-title" data-page-view="connections">
      <header className="page-heading">
        <div>
          <p className="eyebrow">Sanitized local observations</p>
          <h1 id="connections-title" tabIndex={-1}>
            Connections
          </h1>
          <p>
            Each service reports availability, evidence quality, observation time, and a safe next
            action. No connect, restart, install, or process-control action is exposed here.
          </p>
        </div>
        <StatusBadge
          label={control.loading ? "Loading" : overall.label}
          tone={control.loading ? "pending" : overall.tone}
        />
      </header>

      <fieldset className="connection-actions observation-actions">
        <legend className="sr-only">Control-service observation actions</legend>
        <div>
          <strong>{refreshActive ? "Observation refresh active" : "Roblox control service"}</strong>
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
          {control.pendingOperation === "refresh" ? "Starting refresh…" : "Refresh observations"}
        </button>
        {refreshActive ? (
          <button
            className="button button--secondary"
            type="button"
            disabled={control.cancelPending || snapshot.refresh.refreshToken === null}
            onClick={() => void control.cancelRefresh()}
          >
            {control.cancelPending ? "Cancelling…" : "Cancel refresh"}
          </button>
        ) : null}
      </fieldset>

      {control.operationError === null ? null : (
        <div className="inline-alert" role="alert">
          <strong>{control.operationError.message}</strong>
          <details>
            <summary>Diagnostic code</summary>
            <code>{control.operationError.code}</code>
          </details>
        </div>
      )}

      <section className="connection-grid" aria-label="Connection status">
        <ConnectionCard name="Desktop bridge" status={desktopBridgeStatus} />
        <ConnectionCard name="Roblox control host" status={snapshot.host} />
        <ConnectionCard name="Registered project" status={projectStatus}>
          {snapshot.selectedProject === null ? null : (
            <dl className="fact-list fact-list--compact">
              <div>
                <dt>Project</dt>
                <dd>{snapshot.selectedProject.displayName}</dd>
              </div>
              <div>
                <dt>Type</dt>
                <dd>{snapshot.selectedProject.projectType}</dd>
              </div>
              <div>
                <dt>Validation</dt>
                <dd>{snapshot.selectedProject.validation}</dd>
              </div>
              <div>
                <dt>Source fingerprint</dt>
                <dd>{snapshot.selectedProject.fingerprintState}</dd>
              </div>
            </dl>
          )}
        </ConnectionCard>
        <ConnectionCard name="Portable toolchain" status={snapshot.toolchain}>
          <p>
            {snapshot.toolchain.readyCount} of {snapshot.toolchain.totalCount} reviewed tools are
            ready.
          </p>
        </ConnectionCard>
        <ConnectionCard name="Roblox Studio" status={snapshot.studio}>
          <dl className="fact-list fact-list--compact">
            <div>
              <dt>Version</dt>
              <dd>{snapshot.studio.version ?? "not reported"}</dd>
            </div>
            <div>
              <dt>Studio process</dt>
              <dd>
                {processPresenceLabel(
                  snapshot.studio.processPresent,
                  snapshot.studio,
                  "detected",
                  "not detected",
                )}
              </dd>
            </div>
            <div>
              <dt>Place identity</dt>
              <dd>{snapshot.studio.placeName ?? "unknown"}</dd>
            </div>
            <div>
              <dt>Studio ownership</dt>
              <dd>{snapshot.studio.ownership}</dd>
            </div>
            <div>
              <dt>Edit state</dt>
              <dd>{snapshot.studio.mode}</dd>
            </div>
            <div>
              <dt>Project match</dt>
              <dd>{snapshot.studio.projectMatch}</dd>
            </div>
            <div>
              <dt>Studio control eligibility</dt>
              <dd>{controlEligibilityLabel(snapshot.studio.controlEligible, snapshot.studio)}</dd>
            </div>
          </dl>
        </ConnectionCard>
        <ConnectionCard name="Rojo" status={snapshot.rojo}>
          <dl className="fact-list fact-list--compact">
            <div>
              <dt>Rojo process</dt>
              <dd>
                {processPresenceLabel(
                  snapshot.rojo.processPresent,
                  snapshot.rojo,
                  "running",
                  "not running",
                )}
              </dd>
            </div>
            <div>
              <dt>Project match</dt>
              <dd>{snapshot.rojo.projectMatch}</dd>
            </div>
            <div>
              <dt>Loopback listener</dt>
              <dd>{snapshot.rojo.listenerState}</dd>
            </div>
            <div>
              <dt>Rojo plugin</dt>
              <dd>{snapshot.rojo.pluginConnection}</dd>
            </div>
          </dl>
        </ConnectionCard>
        <ConnectionCard name="Studio MCP" status={snapshot.studioMcp}>
          <dl className="fact-list fact-list--compact">
            <div>
              <dt>Studio MCP process</dt>
              <dd>
                {processPresenceLabel(
                  snapshot.studioMcp.processPresent,
                  snapshot.studioMcp,
                  "detected",
                  "not detected",
                )}
              </dd>
            </div>
            <div>
              <dt>Studio MCP client</dt>
              <dd>
                {snapshot.studioMcp.clientConnected === null
                  ? "unknown"
                  : snapshot.studioMcp.clientConnected
                    ? "connected"
                    : "not connected"}
              </dd>
            </div>
            <div>
              <dt>Studio selection</dt>
              <dd>{snapshot.studioMcp.selectedStudioMatch}</dd>
            </div>
            <div>
              <dt>Read-only probe</dt>
              <dd>{snapshot.studioMcp.probe}</dd>
            </div>
            <div>
              <dt>Tool inventory</dt>
              <dd>{snapshot.studioMcp.toolCount ?? "not reported"}</dd>
            </div>
          </dl>
        </ConnectionCard>
        <article className="connection-card">
          <div className="status-card__heading">
            <h2>Codex App Server</h2>
            <StatusBadge label={codex.label} tone={codex.tone} />
          </div>
          <EvidenceBadge level={codexStatus.evidence} />
          <p>{codexStatus.reason}</p>
          <dl className="connection-evidence">
            <div>
              <dt>Last checked</dt>
              <dd>{formatTimestamp(codexStatus.checkedAt)}</dd>
            </div>
            <div>
              <dt>Safe next action</dt>
              <dd>{codexStatus.nextAction}</dd>
            </div>
          </dl>
        </article>
      </section>

      <section className="section-block" aria-labelledby="tool-readiness-title">
        <div className="section-heading">
          <div>
            <p className="section-kicker">Portable toolchain lock</p>
            <h2 id="tool-readiness-title">Toolchain observations</h2>
          </div>
          <EvidenceBadge level={snapshot.toolchain.evidence} />
        </div>
        {snapshot.toolchain.items.length === 0 ? (
          <div className="empty-state empty-state--compact">
            <strong>No tool observations received</strong>
            <span>The host has not returned a validated portable-toolchain inventory.</span>
          </div>
        ) : (
          <ul className="tool-readiness-list">
            {snapshot.toolchain.items.map((item) => {
              const presentation = controlStatusPresentation(item);
              return (
                <li key={item.name}>
                  <div>
                    <strong>{item.name}</strong>
                    <span>{item.reason}</span>
                  </div>
                  <StatusBadge label={presentation.label} tone={presentation.tone} />
                  <small>
                    Expected {item.expectedVersion ?? "not reported"} · Observed{" "}
                    {item.observedVersion ?? "not reported"}
                  </small>
                  <EvidenceBadge level={item.evidence} />
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </section>
  );
}
