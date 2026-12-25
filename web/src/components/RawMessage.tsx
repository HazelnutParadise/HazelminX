import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { impactOf, type ApiError } from "../api/client";
import { Button } from "@cloudflare/kumo/components/button";
import { StatusLabel, type StatusTone } from "./StatusLabel";
import { AnsiLog } from "./UntrustedText";
import "./system.css";

/**
 * Third-party or system output kept verbatim next to a plain-language summary (UI-001, board ShellStates):
 * the summary is one status pill with the template sentence, the original sits in a collapsed <details>.
 */
export interface RawMessageProps {
  /** Plain-language summary in the UI language (fixed template filled with values). */
  summary: ReactNode;
  /** Original text exactly as received (any language, may be multi-line). Empty string hides the original block. */
  raw: string;
  /** Where the original came from, e.g. "zentinel --validate", "HazelminX 伺服器". */
  source?: string;
  /** Extra identifier shown after the source, e.g. a trace ID. */
  meta?: string;
  /** Pill tone; failures are the common case. */
  tone?: StatusTone;
  /** Original block starts expanded. Default false. */
  defaultOpen?: boolean;
}

export function RawMessage({ summary, raw, source, meta, tone = "danger", defaultOpen = false }: RawMessageProps) {
  const { t } = useTranslation();
  const origin = [source, meta].filter(Boolean).join(" · ");
  return (
    <div className="hx-raw">
      <div>
        <StatusLabel tone={tone}>{summary}</StatusLabel>
      </div>
      {raw.trim().length > 0 && (
        <details className="hx-raw-details" open={defaultOpen}>
          <summary className="hx-raw-details-summary">
            {origin ? t("raw.source", { source: origin }) : t("raw.original")}
          </summary>
          <pre translate="no" className="hx-raw-pre">
            {raw}
          </pre>
        </details>
      )}
    </div>
  );
}

/**
 * A management API failure in four parts (UI-011): what happened, what it affects, what to do next, and the
 * evidence. The first three are sentences in the UI language; Core's own text, its code and the trace ID are
 * kept whole in a fold-out. `impact` replaces the general sentence when the page knows better (which list,
 * whether the hosts keep running).
 */
export function ApiErrorMessage({
  error,
  summary: ownSummary,
  impact,
  onRetry,
  retrying = false,
}: {
  error: ApiError;
  /** The module's own sentence for this code, in place of the general one. */
  summary?: ReactNode;
  impact?: ReactNode;
  onRetry?: () => void;
  retrying?: boolean;
}) {
  const { t, i18n } = useTranslation();
  // Only a code in Core's own form names a translation. Anything else (a proxy's body, "unknown", a dotted
  // path into other strings) gets the general sentence with the HTTP status.
  const code = /^[A-Z][A-Z0-9_]*$/.test(error.code) ? error.code : "";
  const summary =
    code && i18n.exists(`errors.${code}`) ? t(`errors.${code}`) : t("errors.unknown", { status: error.status });
  const raw = error.raw.trim().length > 0 ? error.raw : error.message;
  const next: string[] = [];
  if (error.retryAfterSeconds && error.retryAfterSeconds > 0) {
    next.push(t("errorReport.retryAfter", { count: Math.ceil(error.retryAfterSeconds) }));
  }
  if (code && i18n.exists(`errorNext.${code}`)) next.push(t(`errorNext.${code}`));
  // Core's suggestions are shown as sent: no action has a sentence of its own yet.
  for (const a of error.suggestedActions) next.push(a);
  // With a retry button and nothing else to say, the button is the next step; no sentence repeats it.
  if (next.length === 0 && !onRetry) next.push(t(error.retryable ? "errorReport.retry" : "errorReport.report"));
  const evidence = [
    `${t("errorReport.code")} ${error.code}`,
    error.status > 0 ? `HTTP ${error.status}` : null,
    error.traceId ? `${t("errorReport.trace")} ${error.traceId}` : null,
    error.requestId ? `${t("errorReport.request")} ${error.requestId}` : null,
  ].filter((x): x is string => x !== null);
  return (
    <div className="hx-raw hx-report">
      <dl className="hx-report-parts">
        <div>
          <dt>{t("errorReport.what")}</dt>
          <dd>
            <StatusLabel tone="danger">{ownSummary ?? summary}</StatusLabel>
          </dd>
        </div>
        <div>
          <dt>{t("errorReport.impact")}</dt>
          <dd>{impact ?? t(`errorReport.impactOf.${impactOf(error)}`)}</dd>
        </div>
        <div>
          <dt>{t("errorReport.next")}</dt>
          <dd>
            {next.length === 0 ? null : next.length === 1 ? (
              next[0]
            ) : (
              <ul className="hx-report-next">
                {next.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            )}
            {onRetry && (
              <div className="hx-report-actions">
                <Button variant="secondary" onClick={onRetry} disabled={retrying} loading={retrying}>
                  {t("errorReport.retryButton")}
                </Button>
              </div>
            )}
          </dd>
        </div>
      </dl>
      <details className="hx-raw-details">
        <summary className="hx-raw-details-summary">{t("errorReport.evidence")}</summary>
        <p className="hx-report-evidence hx-mono" translate="no">
          {evidence.join(" · ")}
        </p>
        {/* Core's text can quote names and output from a host, so it is drawn like any text from outside. */}
        <AnsiLog className="hx-raw-pre" lines={[raw]} label={t("errorReport.evidence")} />
      </details>
    </div>
  );
}
