/**
 * Accounts, roles and invitations (core/internal/api iam_routes.go, account_routes.go, invitation_routes.go;
 * tickets 009, 015.1, 015.2). Bodies come from the generated OpenAPI schema.
 */
import { apiFetch } from "../api/client";
import type { components } from "../api/schema.gen";
import { readWholeList } from "../lists/api";

type S = components["schemas"];
export type UserDetail = S["UserDetail"];
export type Assignment = S["Assignment"];
export type Invitation = S["Invitation"];
export type IssuedInvitation = S["IssuedInvitation"];
export type InvitationPreview = S["InvitationPreview"];
export type Grant = S["TokenGrant"];
export type StatusChange = S["statusChangeResponse"];
export type RoleInfo = S["roleInfo"];

const BASE = "/management/v1";
const enc = encodeURIComponent;

/** Scope kinds a role can be given on (iam.Scope*). */
export const SCOPE_KINDS = ["global", "node", "project"] as const;
export type ScopeKind = (typeof SCOPE_KINDS)[number];
export const GLOBAL: Grant["scope"] = { kind: "global", id: "*" };

/** Invitation lifetimes offered, in hours (Core accepts 1 hour to 30 days; 72 is its default). */
export const INVITE_HOURS = [24, 72, 168, 720] as const;

export const membersApi = {
  users: (signal?: AbortSignal) => readWholeList<S["UserDetail"]>(`${BASE}/users`, signal),
  roles: (signal?: AbortSignal) => apiFetch<{ roles: RoleInfo[] }>(`${BASE}/roles`, { signal }),
  invitations: (signal?: AbortSignal) =>
    apiFetch<S["invitationsResponse"]>(`${BASE}/invitations?state=pending`, { signal }),
  invite: (body: { label: string; grants: Grant[]; expiresAt: string }) =>
    apiFetch<IssuedInvitation>(`${BASE}/invitations`, { method: "POST", body }),
  resend: (id: string) => apiFetch<IssuedInvitation>(`${BASE}/invitations/${enc(id)}/resend`, { method: "POST" }),
  revokeInvitation: (id: string) => apiFetch<void>(`${BASE}/invitations/${enc(id)}`, { method: "DELETE" }),
  setStatus: (id: string, enabled: boolean) =>
    apiFetch<StatusChange>(`${BASE}/users/${enc(id)}/${enabled ? "enable" : "disable"}`, { method: "POST" }),
  assign: (userId: string, grant: Grant) =>
    apiFetch<unknown>(`${BASE}/users/${enc(userId)}/roles`, { method: "POST", body: grant }),
  unassign: (userId: string, assignmentId: string) =>
    apiFetch<void>(`${BASE}/users/${enc(userId)}/roles/${enc(assignmentId)}`, { method: "DELETE" }),
  preview: (token: string) =>
    apiFetch<InvitationPreview>(`${BASE}/invitations/preview`, { method: "POST", body: { token } }),
  accept: (body: { token: string; username: string; password: string; displayName: string }) =>
    apiFetch<{ user: UserDetail }>(`${BASE}/invitations/accept`, { method: "POST", body }),
};

export const memberKeys = {
  all: ["members"] as const,
  users: ["members", "users"] as const,
  invitations: ["members", "invitations"] as const,
  roles: ["members", "roles"] as const,
};

/** The page that accepts an invitation; the token travels in the fragment, which is never sent to a server. */
export const INVITE_PATH = "/invite";

/** Reads the token from a location hash ("#hzi_…"); undefined when it is not one. */
export function tokenFromHash(hash: string): string | undefined {
  const t = hash.replace(/^#/, "");
  return /^hzi_[A-Za-z0-9_-]{20,190}$/.test(t) ? t : undefined;
}
