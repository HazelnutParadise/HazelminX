import { LinkButton } from "@cloudflare/kumo/components/button";
import { useTranslation } from "react-i18next";
import type { ApiError } from "../api/client";
import { isApiError } from "../auth/api";
import { Notice } from "../auth/parts";
import { ApiErrorMessage } from "../components/RawMessage";
import { StatusPill } from "../components/StatusPill";
import { Coded } from "../projects/parts";
import { useNow } from "../shell/useNow";
import { GH_CODE, type Connection, type GitHubApp } from "./api";
import { CONNECTIONS_PATH } from "./paths";
import { connectionStatus, STATUS_TONE, stateReasonKey } from "./status";

/** Status of a connection, with Core's reason when it needs to be authorized again. */
export function ConnectionPill({ connection }: { connection: Connection }) {
  const { t } = useTranslation();
  const now = useNow(60_000);
  const s = connectionStatus(connection, now);
  return <StatusPill tone={STATUS_TONE[s]}>{t(`github.status.${s}`)}</StatusPill>;
}

/** Why a connection stopped working, in the interface language with Core's sentence underneath. */
export function StateReason({ reason }: { reason: string | null | undefined }) {
  if (!reason) return null;
  const key = stateReasonKey(reason);
  return <Coded keys={key ? [key] : []} raw={reason} />;
}

const MESSAGES: Record<string, string> = {
  [GH_CODE.rejected]: "github.errors.rejected",
  [GH_CODE.unavailable]: "github.errors.unavailable",
  [GH_CODE.reauth]: "github.errors.reauth",
  [GH_CODE.empty]: "github.errors.empty",
  [GH_CODE.notAvailable]: "github.errors.notAvailable",
  VERSION_MISMATCH: "github.errors.versionMismatch",
  VALIDATION_FAILED: "github.errors.validation",
  RESOURCE_REFERENCED: "github.errors.referenced",
  FORBIDDEN: "github.errors.forbidden",
};

/**
 * A failed GitHub call: our sentence for the GitHub codes (with when to try again after a rate limit), Core's
 * text underneath. Core never puts a token in an error, and neither does this.
 */
export function GitHubError({ error }: { error: unknown }) {
  const { t } = useTranslation();
  if (!error) return null;
  if (!isApiError(error)) {
    return <Notice tone="danger">{error instanceof Error ? error.message : JSON.stringify(error)}</Notice>;
  }
  const e = error as ApiError;
  const key = MESSAGES[e.code];
  return (
    <div role="alert" className="hx-node-error">
      {key && <Notice tone="danger">{t(key)}</Notice>}
      {e.code === GH_CODE.unavailable && e.retryAfterSeconds ? (
        <p className="hx-note">{t("github.errors.retryAfter", { seconds: e.retryAfterSeconds })}</p>
      ) : null}
      <ApiErrorMessage error={e} />
      {e.code === GH_CODE.reauth && (
        <LinkButton variant="secondary" href={CONNECTIONS_PATH}>
          {t("github.errors.toConnections")}
        </LinkButton>
      )}
    </div>
  );
}

/** What GitHub will ask the user to grant, as the App was registered. */
export function AppPermissions({ app }: { app: GitHubApp }) {
  const { t } = useTranslation();
  const perms = Object.entries(app.permissions ?? {}).sort(([a], [b]) => a.localeCompare(b));
  return (
    <div className="hx-gh-perms">
      <strong>{t("github.add.asks")}</strong>
      <ul>
        {perms.map(([k, v]) => (
          <li key={k}>
            <span className="hx-mono">
              {k}: {v}
            </span>
            <span className="hx-gh-sub">{t(`github.permission.${k}`, { defaultValue: "" })}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
