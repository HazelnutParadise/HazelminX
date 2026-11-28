import type { StatusTone } from "../components/StatusPill";
import { parseRfc3339 } from "../lib/time";
import { INVENTORY, KIND, STATE, type Connection, type SyncStatus } from "./api";

/** A token that ends within this long is shown as about to expire. */
export const EXPIRY_WARNING_MS = 7 * 24 * 3600_000;

export type ConnectionStatus = "active" | "expiring" | "expired" | "disabled" | "needsReauth";

/**
 * What the list shows for a connection. A PAT past its expiry is never shown as usable even before Core's next
 * check marks it (GH-T15); an App user token renews itself, so only its refresh expiry counts.
 */
export function connectionStatus(c: Connection, now: Date): ConnectionStatus {
  if (c.state === STATE.needsReauth) return "needsReauth";
  if (c.state === STATE.disabled) return "disabled";
  const end = parseRfc3339(c.kind === KIND.appUser ? c.refreshExpiresAt : c.accessExpiresAt);
  if (c.kind === KIND.installation || !end) return "active";
  const left = end.getTime() - now.getTime();
  if (left <= 0) return "expired";
  return left <= EXPIRY_WARNING_MS ? "expiring" : "active";
}

export const STATUS_TONE: Record<ConnectionStatus, StatusTone> = {
  active: "ok",
  expiring: "warn",
  expired: "danger",
  disabled: "info",
  needsReauth: "danger",
};

/** The expiry worth showing: the PAT's own, or the App user authorization's (its token renews by itself). */
export function expiryOf(c: Connection): string | undefined {
  if (c.kind === KIND.installation) return undefined;
  return (c.kind === KIND.appUser ? c.refreshExpiresAt : c.accessExpiresAt) ?? undefined;
}

/** What renews a connection that needs it: a PAT gets a new token, an App connection is authorized again. */
export function renewAction(c: Connection): "rotate" | "reauthorize" {
  return c.kind === KIND.pat ? "rotate" : "reauthorize";
}

/**
 * Core's stateReason sentences (core/internal/github/tokens.go `setState`) and the i18n key of each. Core keeps
 * the English text, which the screen shows underneath; an unknown sentence is shown as it is.
 */
const STATE_REASONS: [prefix: string, key: string][] = [
  ["token expired", "tokenExpired"],
  ["authorization expired", "authorizationExpired"],
  ["GitHub refused the refresh", "refreshRefused"],
  ["renewed token could not be saved", "renewNotSaved"],
  ["installation removed or suspended on GitHub", "installationGone"],
  ["installation not found on GitHub", "installationNotFound"],
  ["installation now belongs to another account", "installationMoved"],
  ["installation suspended on GitHub", "installationSuspended"],
  ["GitHub no longer accepts this credential", "credentialRefused"],
  ["credential now belongs to another GitHub account", "otherAccount"],
];

export function stateReasonKey(reason: string | null | undefined): string | undefined {
  if (!reason) return undefined;
  const hit = STATE_REASONS.find(([p]) => reason.startsWith(p));
  return hit ? `github.stateReason.${hit[1]}` : undefined;
}

/** details.reason of GITHUB_AUTHORIZATION_INVALID (core/internal/github/authorize.go). */
export const AUTH_REASONS = [
  "unknown",
  "used",
  "session-mismatch",
  "expired",
  "cancelled-by-github",
  "installation-mismatch",
  "app-mismatch",
  "wrong-account",
] as const;

export function authReasonKey(reason: unknown): string {
  return typeof reason === "string" && (AUTH_REASONS as readonly string[]).includes(reason)
    ? `github.authReason.${reason}`
    : "github.authReason.other";
}

/**
 * The sync line of a connection: what is loaded is never called complete unless every source finished
 * (GH-T05, GH-T06). `stale` keeps the old list but says it was read under an earlier authorization.
 */
export type SyncView = "never" | "syncing" | "complete" | "partial" | "rateLimited" | "stale";

export function syncView(s: SyncStatus | undefined): SyncView {
  switch (s?.state) {
    case INVENTORY.complete:
      return s.complete ? "complete" : "partial";
    case INVENTORY.syncing:
      return "syncing";
    case INVENTORY.partial:
      return "partial";
    case INVENTORY.rateLimited:
      return "rateLimited";
    case INVENTORY.stale:
      return "stale";
    default:
      return "never";
  }
}

export const SYNC_TONE: Record<SyncView, StatusTone> = {
  never: "info",
  syncing: "info",
  complete: "ok",
  partial: "warn",
  rateLimited: "warn",
  stale: "warn",
};

/** The scopes or permissions a connection holds, as GitHub reported them, e.g. "contents:read". */
export function grantList(c: Connection): string[] {
  if (c.kind === KIND.pat && (c.scopes ?? []).length > 0) return [...(c.scopes ?? [])];
  return Object.entries(c.permissions ?? {})
    .map(([k, v]) => `${k}:${v}`)
    .sort();
}

/** A 40-character SHA shortened for reading; the full one stays in the title. */
export function shortSha(sha: string | null | undefined): string {
  return sha ? sha.slice(0, 7) : "—";
}
