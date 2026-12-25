import { Button } from "@cloudflare/kumo/components/button";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../api/client";
import { ApiErrorMessage } from "../components/RawMessage";
import { StatusLabel } from "../components/StatusLabel";
import { displayTimeZone, formatDateTime } from "../lib/time";
import { useBrowserOnline } from "./online";

/**
 * Empty, not-found and failed pages share one block (board ShellStates): a dashed frame with a bold
 * sentence, optional detail and the page's actions.
 */
export function StateBlock({
  title,
  detail,
  actions,
  heading = false,
}: {
  title: string;
  detail?: ReactNode;
  actions?: ReactNode;
  /** Render the title as the page's h1 (pages that have no heading row of their own). */
  heading?: boolean;
}) {
  return (
    <section className="hx-state">
      {heading ? <h1 className="hx-state-title">{title}</h1> : <strong className="hx-state-title">{title}</strong>}
      {detail}
      {actions && <div className="hx-state-actions">{actions}</div>}
    </section>
  );
}

/** First-load placeholder. Hidden for the first 2 s so fast loads never flash a skeleton. */
export function PageSkeleton({ delayMs = 2000 }: { delayMs?: number }) {
  const { t } = useTranslation();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setShown(true), delayMs);
    return () => window.clearTimeout(id);
  }, [delayMs]);
  if (!shown) return null;
  return (
    <div className="hx-skeleton" role="status" aria-label={t("loading")}>
      {[40, 90, 75, 82].map((w, i) => (
        <span key={i} style={{ width: `${w}%`, height: i === 0 ? 20 : 12 }} />
      ))}
      <SlowNote />
    </div>
  );
}

/** After 10 s a loading placeholder says the wait is unusual, so "still loading" is not read as "empty". */
function SlowNote({ afterMs = 10_000 }: { afterMs?: number }) {
  const { t } = useTranslation();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setSlow(true), afterMs);
    return () => window.clearTimeout(id);
  }, [afterMs]);
  return slow ? <p className="hx-note hx-skeleton-slow">{t("states.slow")}</p> : null;
}

/** Any thrown value as text, for failures that did not come from the management API. */
function plainError(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return typeof error === "string" ? error : JSON.stringify(error);
}

/** The four-part report for an ApiError, the plain text of anything else. */
export function FailureDetail({
  error,
  impact,
  onRetry,
  retrying,
}: {
  error: unknown;
  impact?: ReactNode;
  onRetry?: () => void;
  retrying?: boolean;
}) {
  const { t } = useTranslation();
  if (error instanceof ApiError) {
    return <ApiErrorMessage error={error} impact={impact} onRetry={onRetry} retrying={retrying} />;
  }
  return (
    <div className="hx-raw">
      <pre className="hx-raw-pre" translate="no">
        {plainError(error)}
      </pre>
      {onRetry && (
        <div className="hx-report-actions">
          <Button variant="secondary" onClick={onRetry} disabled={retrying} loading={retrying}>
            {t("errorReport.retryButton")}
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * A page or a panel that could not load at all (design E-StateError): what could not be read as the title,
 * then what happened, what it affects, what to do and the evidence. It is never drawn as an empty list.
 */
export function LoadFailure({
  title,
  error,
  impact,
  onRetry,
  retrying,
  heading = false,
}: {
  title: string;
  error: unknown;
  /** What this failure does and does not affect, in the page's words. */
  impact?: ReactNode;
  onRetry?: () => void;
  retrying?: boolean;
  heading?: boolean;
}) {
  return (
    <div role="alert">
      <StateBlock
        heading={heading}
        title={title}
        detail={<FailureDetail error={error} impact={impact} onRetry={onRetry} retrying={retrying} />}
      />
    </div>
  );
}

/**
 * Data on screen that could not be refreshed (UI-007): the time it was read, why the refresh failed, and a
 * retry. The page keeps showing what it has; without this note old data would look current.
 */
export function StaleNote({
  readAt,
  error,
  onRetry,
  retrying,
}: {
  /** When the data on screen was read (a query's dataUpdatedAt, ms since epoch). */
  readAt: number;
  error: unknown;
  onRetry?: () => void;
  retrying?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const time =
    readAt > 0 ? formatDateTime(new Date(readAt).toISOString(), i18n.language, displayTimeZone(), "time") : null;
  return (
    <div className="hx-stale" role="status">
      <StatusLabel tone="warn">{time ? t("states.stale", { time }) : t("states.staleUnknown")}</StatusLabel>
      <FailureDetail error={error} impact={t("states.staleImpact")} onRetry={onRetry} retrying={retrying} />
    </div>
  );
}

/**
 * Part of a page arrived and part did not (UI-007): names what is missing, so the rows that are shown are not
 * read as the whole answer.
 */
export function PartialNote({
  missing,
  error,
  onRetry,
  retrying,
}: {
  /** What is not shown, in the page's words: "硬體資訊", "2 台主機的指標". */
  missing: string;
  error?: unknown;
  onRetry?: () => void;
  retrying?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="hx-stale" role="status">
      <StatusLabel tone="warn">{t("states.partial", { missing })}</StatusLabel>
      {error !== undefined && error !== null && (
        <FailureDetail error={error} impact={t("states.partialImpact")} onRetry={onRetry} retrying={retrying} />
      )}
    </div>
  );
}

/**
 * Shown across the shell while this computer has no network (UI-007). It says whose connection is down: the
 * hosts and what runs on them are not affected by the browser being offline.
 */
export function OfflineBanner() {
  const { t } = useTranslation();
  const online = useBrowserOnline();
  if (online) return null;
  return (
    <div className="hx-offline" role="status">
      <StatusLabel tone="warn">{t("states.offline")}</StatusLabel>
      <span className="hx-note">{t("states.offlineDetail")}</span>
    </div>
  );
}
