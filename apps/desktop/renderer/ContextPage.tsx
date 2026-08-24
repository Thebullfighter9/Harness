import { useRef, useState } from "react";
import type {
  ContextPreviewPlan,
  ContextVerificationState,
  ControlProjectSummary,
} from "./control-types";
import { StatusBadge, type StatusTone } from "./ui-components";
import { useContextInspector } from "./use-context-inspector";

const MAX_QUESTION_BYTES = 1_024;
const MAX_COPY_BYTES = 65_536;

function verificationPresentation(state: ContextVerificationState): {
  readonly label: string;
  readonly tone: StatusTone;
} {
  switch (state) {
    case "verified":
      return { label: "Verified sources selected", tone: "ready" };
    case "partial":
      return { label: "Partially verified", tone: "pending" };
    case "requires_verification":
      return { label: "Verification required", tone: "blocked" };
    case "unknown":
      return { label: "Verification unknown", tone: "unknown" };
  }
}

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function boundedCopyText(value: string): string {
  if (utf8Bytes(value) <= MAX_COPY_BYTES) return value;
  const suffix = "\n[Copy truncated to the reviewed 65,536-byte limit]";
  const characters: string[] = [];
  let copiedBytes = 0;
  const availableBytes = MAX_COPY_BYTES - utf8Bytes(suffix);
  for (const character of value) {
    const characterBytes = utf8Bytes(character);
    if (copiedBytes + characterBytes > availableBytes) break;
    characters.push(character);
    copiedBytes += characterBytes;
  }
  return `${characters.join("")}${suffix}`;
}

function sanitizeCopyText(value: string): string {
  return value
    .replaceAll("\0", "")
    .replace(/\b[a-z]+_[a-f0-9]{16}\b/giu, "[opaque token]")
    .replace(
      /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu,
      "[opaque token]",
    )
    .replace(/\bhttps?:\/\/[^\s]+/giu, "[web address]")
    .replace(/\bfile:\/\/\/[^\r\n\s]+/giu, "[local path]")
    .replace(/\\\\[^\s\\/]+[\\/][^\r\n,;]+/gu, "[local path]")
    .replace(/\b[A-Za-z]:[\\/][^\r\n,;]+/gu, "[local path]")
    .replace(/(^|[^A-Za-z0-9._~-])\/(?=\S)[^\r\n,;]+/gu, "$1[local path]")
    .replace(/\b(?:pid|process\s+id)\s*[:=#]?\s*\d+\b/giu, "process identifier [redacted]");
}

async function writeClipboard(value: string): Promise<void> {
  const text = boundedCopyText(value);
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

function planCopyText(projectName: string, plan: ContextPreviewPlan): string {
  const lines = [
    "RBX Control bounded context plan",
    `Project: ${projectName}`,
    `Question: ${plan.question}`,
    `Classification: ${plan.classification.topLevelClass} / ${plan.classification.questionType} / ${plan.classification.scope}`,
    `Verification: ${plan.verificationState}`,
    `Estimated context: ${plan.estimatedContextBytes} bytes`,
    "",
    "Routes:",
    ...plan.routes.map(
      (route) => `- ${route.id} (${route.required ? "required" : "optional"}): ${route.reason}`,
    ),
    "",
    "Entities:",
    ...plan.entities.map((entity) => `- ${entity.id} [${entity.entityType}]: ${entity.reason}`),
    "",
    "Documents:",
    ...plan.documents.map(
      (document) =>
        `- ${document.id} (${document.required ? "required" : "optional"}): ${document.reason}`,
    ),
    "",
    "Sections:",
    ...plan.sections.map(
      (section) => `- ${section.documentId}#${section.sectionId}: ${section.reason}`,
    ),
    "",
    "Code searches:",
    ...plan.codeSearches.map((search) => `- ${search.query}: ${search.reason}`),
    "",
    "Tests:",
    ...plan.tests.map((search) => `- ${search.query}: ${search.reason}`),
    "",
    "Official sources:",
    ...plan.officialSources.map(
      (source) => `- ${source.id} [${source.verificationState}]: ${source.reason}`,
    ),
    "",
    "Conflicts:",
    ...plan.conflicts.map(
      (conflict) =>
        `- ${conflict.id} [${conflict.blockingImpact}, ${conflict.confidence}]: ${conflict.claim} Next: ${conflict.nextVerificationAction}`,
    ),
    "",
    "Unknowns:",
    ...plan.unknowns.map(
      (unknown) => `- ${unknown.code}: ${unknown.message} Next: ${unknown.nextVerificationAction}`,
    ),
    "",
    "Current capabilities:",
    ...plan.currentCapabilities.map((item) => `- ${item}`),
    "",
    "Current limitations:",
    ...plan.currentLimitations.map((item) => `- ${item}`),
  ];
  return boundedCopyText(sanitizeCopyText(lines.join("\n")));
}

function EmptyList({ message }: { readonly message: string }) {
  return <p className="context-empty-list">{message}</p>;
}

export function ContextPage({
  selectedProject,
}: {
  readonly selectedProject: ControlProjectSummary | null;
}) {
  const [question, setQuestion] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const [copyError, setCopyError] = useState<string | null>(null);
  const resultHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const inspector = useContextInspector(selectedProject?.projectToken ?? null);
  const questionBytes = utf8Bytes(question);
  const questionValid = question.trim().length > 0 && questionBytes <= MAX_QUESTION_BYTES;
  const verification =
    inspector.plan === null ? null : verificationPresentation(inspector.plan.verificationState);

  const copy = async (text: string, description: string) => {
    setCopyError(null);
    try {
      await writeClipboard(text);
      setCopyStatus(`Copied ${description}.`);
    } catch {
      setCopyStatus("");
      setCopyError(`The ${description} could not be copied to the clipboard.`);
    }
  };

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!questionValid) return;
    setCopyStatus("");
    setCopyError(null);
    if (await inspector.preview(question)) {
      requestAnimationFrame(() => resultHeadingRef.current?.focus());
    }
  };

  return (
    <section className="page page--wide" aria-labelledby="context-title" data-page-view="context">
      <header className="page-heading">
        <div>
          <p className="eyebrow">Read-only knowledge routing</p>
          <h1 id="context-title" tabIndex={-1}>
            Context
          </h1>
          <p>
            Preview the smallest bounded set of project, test, and official-source context for a
            question. Planning never starts a Codex turn and never modifies source.
          </p>
        </div>
        <StatusBadge label="Plan only" tone="blocked" />
      </header>

      <div className="security-banner" role="status">
        <span className="security-banner__icon" aria-hidden="true">
          ⛨
        </span>
        <div>
          <strong>Context planning cannot execute an agent</strong>
          <p>
            Prompt submission remains disabled while blocker <code>0004</code> is open. This page
            can only request one validated <code>previewContext</code> operation.
          </p>
        </div>
      </div>

      <form className="context-question-panel" onSubmit={submit} aria-busy={inspector.pending}>
        <div className="context-question-panel__heading">
          <div>
            <span>Selected project</span>
            <strong>{selectedProject?.displayName ?? "No project selected"}</strong>
          </div>
          <span className="context-byte-count" id="context-question-limit">
            {questionBytes} / {MAX_QUESTION_BYTES} UTF-8 bytes
          </span>
        </div>
        <label htmlFor="context-question">
          <span>Question for route preview</span>
          <textarea
            id="context-question"
            name="context-question"
            rows={4}
            maxLength={MAX_QUESTION_BYTES}
            value={question}
            aria-describedby="context-question-limit context-question-help"
            aria-invalid={question.length > 0 && !questionValid}
            placeholder="For example: How should I package the Windows desktop application?"
            onChange={(event) => setQuestion(event.currentTarget.value)}
            onKeyDown={(event) => {
              if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
          />
        </label>
        <p id="context-question-help">
          Press Ctrl+Enter to preview. Questions are sent only to the local read-only context
          resolver for the selected opaque project identity.
        </p>
        {questionBytes > MAX_QUESTION_BYTES ? (
          <div className="inline-alert" role="alert">
            <strong>The question exceeds the reviewed 1,024-byte host limit.</strong>
          </div>
        ) : null}
        {inspector.error === null ? null : (
          <div className="inline-alert" role="alert">
            <strong>{inspector.error.message}</strong>
            <details>
              <summary>Diagnostic code</summary>
              <code>{inspector.error.code}</code>
            </details>
          </div>
        )}
        <div className="context-question-actions">
          <button
            className="button button--primary"
            type="submit"
            disabled={selectedProject === null || !questionValid || inspector.pending}
          >
            {inspector.pending ? "Planning context…" : "Preview context plan"}
          </button>
          <button
            className="button button--secondary"
            type="button"
            disabled={inspector.pending || (inspector.plan === null && question.length === 0)}
            onClick={() => {
              setQuestion("");
              setCopyStatus("");
              setCopyError(null);
              inspector.clear();
            }}
          >
            Clear local preview
          </button>
        </div>
      </form>

      {copyError === null ? null : (
        <div className="inline-alert" role="alert">
          <strong>{copyError}</strong>
        </div>
      )}

      {inspector.plan === null ? (
        <div className="empty-state context-empty-state">
          <span className="empty-state__glyph" aria-hidden="true">
            ◇
          </span>
          <strong>No context plan previewed</strong>
          <span>
            {selectedProject === null
              ? "Select a validated project from Connections before requesting project context."
              : "Ask a focused question to inspect the bounded routes and evidence that would be loaded."}
          </span>
        </div>
      ) : (
        <section className="context-results" aria-labelledby="context-results-title">
          <div className="section-heading context-results__heading">
            <div>
              <p className="section-kicker">Validated local plan</p>
              <h2 id="context-results-title" tabIndex={-1} ref={resultHeadingRef}>
                Context plan
              </h2>
            </div>
            {verification === null ? null : (
              <StatusBadge label={verification.label} tone={verification.tone} />
            )}
          </div>

          <div className="context-plan-question">
            <span>Resolved question</span>
            <p>{inspector.plan.question}</p>
          </div>

          <section className="metric-grid metric-grid--three" aria-label="Context classification">
            <article className="metric-card">
              <span>Question classification</span>
              <strong>{inspector.plan.classification.topLevelClass}</strong>
              <small>{inspector.plan.classification.questionType}</small>
            </article>
            <article className="metric-card">
              <span>Question scope</span>
              <strong>{inspector.plan.classification.scope}</strong>
              <small>{inspector.plan.routes.length} bounded routes selected</small>
            </article>
            <article className="metric-card">
              <span>Estimated context size</span>
              <strong>{inspector.plan.estimatedContextBytes.toLocaleString()} bytes</strong>
              <small>Maximum estimate: 65,536 bytes</small>
            </article>
          </section>

          <div className="context-plan-actions">
            <button
              className="button button--secondary"
              type="button"
              onClick={() => {
                if (inspector.plan === null) return;
                void copy(
                  planCopyText(selectedProject?.displayName ?? "Selected project", inspector.plan),
                  "bounded context plan",
                );
              }}
            >
              Copy safe context plan
            </button>
            <span>
              No raw paths, URLs, process IDs, source bodies, or opaque tokens are copied.
            </span>
          </div>

          <div className="context-grid">
            <section className="context-card" aria-labelledby="context-routes-title">
              <h3 id="context-routes-title">Selected routes</h3>
              {inspector.plan.routes.length === 0 ? (
                <EmptyList message="No routes were selected." />
              ) : (
                <ul>
                  {inspector.plan.routes.map((route) => (
                    <li key={route.id}>
                      <div>
                        <strong>{route.title}</strong>
                        <code>{route.id}</code>
                      </div>
                      <span>{route.required ? "Required" : "Optional"}</span>
                      <p>{route.reason}</p>
                      <button type="button" onClick={() => void copy(route.id, "route ID")}>
                        Copy route ID
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="context-card" aria-labelledby="context-entities-title">
              <h3 id="context-entities-title">Selected entities</h3>
              {inspector.plan.entities.length === 0 ? (
                <EmptyList message="No confirmed project entity matched; none was invented." />
              ) : (
                <ul>
                  {inspector.plan.entities.map((entity) => (
                    <li key={entity.token}>
                      <div>
                        <strong>{entity.displayName}</strong>
                        <code>{entity.id}</code>
                      </div>
                      <span>{entity.entityType} · Confirmed</span>
                      <p>{entity.reason}</p>
                      <button type="button" onClick={() => void copy(entity.id, "entity ID")}>
                        Copy entity ID
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="context-card" aria-labelledby="context-documents-title">
              <h3 id="context-documents-title">Selected documents</h3>
              {inspector.plan.documents.length === 0 ? (
                <EmptyList message="No project document was selected." />
              ) : (
                <ul>
                  {inspector.plan.documents.map((document) => (
                    <li key={document.token}>
                      <div>
                        <strong>{document.title}</strong>
                        <code>{document.id}</code>
                      </div>
                      <span>{document.required ? "Required" : "Optional"}</span>
                      <p>{document.reason}</p>
                      <button type="button" onClick={() => void copy(document.id, "document ID")}>
                        Copy document ID
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="context-card" aria-labelledby="context-sections-title">
              <h3 id="context-sections-title">Selected document sections</h3>
              {inspector.plan.sections.length === 0 ? (
                <EmptyList message="No section-level selection was required." />
              ) : (
                <ul>
                  {inspector.plan.sections.map((section) => {
                    const safeId = `${section.documentId}#${section.sectionId}`;
                    return (
                      <li key={`${section.documentToken}:${section.sectionId}`}>
                        <div>
                          <strong>{section.heading}</strong>
                          <code>{safeId}</code>
                        </div>
                        <p>{section.reason}</p>
                        <button type="button" onClick={() => void copy(safeId, "section ID")}>
                          Copy section ID
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section className="context-card" aria-labelledby="context-code-searches-title">
              <h3 id="context-code-searches-title">Required code searches</h3>
              {inspector.plan.codeSearches.length === 0 ? (
                <EmptyList message="No bounded source search was selected." />
              ) : (
                <ul>
                  {inspector.plan.codeSearches.map((search) => (
                    <li key={`${search.query}:${search.reason}`}>
                      <code>{search.query}</code>
                      <p>{search.reason}</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="context-card" aria-labelledby="context-tests-title">
              <h3 id="context-tests-title">Required tests</h3>
              {inspector.plan.tests.length === 0 ? (
                <EmptyList message="No test search was selected." />
              ) : (
                <ul>
                  {inspector.plan.tests.map((search) => (
                    <li key={`${search.query}:${search.reason}`}>
                      <code>{search.query}</code>
                      <p>{search.reason}</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="context-card" aria-labelledby="context-official-title">
              <h3 id="context-official-title">Official sources</h3>
              {inspector.plan.officialSources.length === 0 ? (
                <EmptyList message="No official external source was required." />
              ) : (
                <ul>
                  {inspector.plan.officialSources.map((source) => (
                    <li key={source.id}>
                      <div>
                        <strong>{source.title}</strong>
                        <code>{source.id}</code>
                      </div>
                      <span>{source.verificationState.replaceAll("_", " ")}</span>
                      <p>{source.reason}</p>
                      <button type="button" onClick={() => void copy(source.id, "source ID")}>
                        Copy source ID
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section
              className="context-card context-card--attention"
              aria-labelledby="context-conflicts-title"
            >
              <h3 id="context-conflicts-title">Conflicts</h3>
              {inspector.plan.conflicts.length === 0 ? (
                <EmptyList message="No known source conflict affects this plan." />
              ) : (
                <ul>
                  {inspector.plan.conflicts.map((conflict) => (
                    <li key={conflict.id}>
                      <div>
                        <strong>{conflict.claim}</strong>
                        <code>{conflict.id}</code>
                      </div>
                      <span>
                        {conflict.blockingImpact} · {conflict.confidence} confidence
                      </span>
                      <p>Next: {conflict.nextVerificationAction}</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section
              className="context-card context-card--attention"
              aria-labelledby="context-unknowns-title"
            >
              <h3 id="context-unknowns-title">Unknowns</h3>
              {inspector.plan.unknowns.length === 0 ? (
                <EmptyList message="No unresolved project fact was returned." />
              ) : (
                <ul>
                  {inspector.plan.unknowns.map((unknown) => (
                    <li key={unknown.code}>
                      <div>
                        <strong>{unknown.message}</strong>
                        <code>{unknown.code}</code>
                      </div>
                      <p>Next: {unknown.nextVerificationAction}</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="context-card" aria-labelledby="context-capabilities-title">
              <h3 id="context-capabilities-title">Current capabilities</h3>
              {inspector.plan.currentCapabilities.length === 0 ? (
                <EmptyList message="No current capability was reported." />
              ) : (
                <ul className="context-plain-list">
                  {inspector.plan.currentCapabilities.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              )}
            </section>

            <section className="context-card" aria-labelledby="context-limitations-title">
              <h3 id="context-limitations-title">Current limitations</h3>
              {inspector.plan.currentLimitations.length === 0 ? (
                <EmptyList message="No current limitation was reported." />
              ) : (
                <ul className="context-plain-list">
                  {inspector.plan.currentLimitations.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </section>
      )}

      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {copyStatus || inspector.announcement}
      </p>
    </section>
  );
}
