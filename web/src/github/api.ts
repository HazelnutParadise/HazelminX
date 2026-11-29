/**
 * GitHub Apps, connections and browser authorization (core/internal/api/github.go, ticket 047.1), and the
 * repository inventory, refs, directories and Compose scan read through one connection
 * (core/internal/api/github_repos.go, ticket 048.1). Core never returns a token; nothing here stores one.
 * Go leaves empty lists as null, so readers treat every list as possibly missing (`?? []`).
 */
import { apiFetch } from "../api/client";
import type { components } from "../api/schema.gen";
import { readWholeList } from "../lists/api";

type S = components["schemas"];
export type GitHubApp = S["App"];
export type Connection = S["github.Connection"];
export type Capabilities = S["Capabilities"];
export type Started = S["Started"];
export type Completed = S["Completed"];
export type Reachability = S["Reachability"];
export type RepoItem = S["RepoItem"];
export type SyncStatus = S["SyncStatus"];
export type SourceStatus = S["SourceStatus"];
export type Ref = S["Ref"];
export type Commit = S["Commit"];
export type Resolved = S["Resolved"];
export type Directory = S["Directory"];
export type ComposeScan = S["ComposeScan"];
export type ComposeProject = S["ComposeProject"];
export interface Paged<T> {
  items: T[] | null;
  page: { limit: number; nextCursor?: string };
}
export interface ListPage<T> {
  items: T[] | null;
  page?: { nextCursor?: string | null; total?: number | null } | null;
}

/** Connection.kind (github.Kind*). */
export const KIND = { pat: "pat", appUser: "app-user", installation: "app-installation" } as const;
/** Connection.state (github.State*). */
export const STATE = { active: "active", disabled: "disabled", needsReauth: "needs-reauth" } as const;
/** Started.purpose / Completed.purpose (github.Purpose*). */
export const PURPOSE = { manifest: "manifest", authorize: "authorize", install: "install" } as const;
/** Extra App capabilities beyond reading (github.Capability*). */
export const APP_CAPABILITIES = ["webhook", "status-write"] as const;
export type AppCapability = (typeof APP_CAPABILITIES)[number];
/** SyncStatus.state (github.Inventory*). */
export const INVENTORY = {
  never: "never",
  syncing: "syncing",
  complete: "complete",
  partial: "partial",
  rateLimited: "rate-limited",
  stale: "stale",
} as const;
/** ComposeScan.state (github.Compose*). */
export const COMPOSE = { empty: "empty-repository", none: "none", one: "one", several: "several" } as const;
/** Error codes of the GitHub routes (core/internal/api/errcodes.go). */
export const GH_CODE = {
  rejected: "GITHUB_REJECTED",
  unavailable: "GITHUB_UNAVAILABLE",
  authInvalid: "GITHUB_AUTHORIZATION_INVALID",
  reauth: "GITHUB_REAUTHORIZATION_REQUIRED",
  empty: "GITHUB_REPOSITORY_EMPTY",
  notAvailable: "NOT_AVAILABLE",
} as const;

/** Where GitHub sends the browser back (github.CallbackPath). */
export const CALLBACK_PATH = "/sources/github/callback";

const BASE = "/management/v1/github";
const enc = encodeURIComponent;
const ifMatch = (version: number | null | undefined) => ({ "If-Match": `"v${version ?? 0}"` });
const conn = (id: string) => `${BASE}/connections/${enc(id)}`;
const repo = (c: string, r: number) => `${conn(c)}/repositories/${r}`;

function query(params: Record<string, string | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") q.set(k, v);
  const s = q.toString();
  return s ? `?${s}` : "";
}

export interface RepoQuery {
  connectionId?: string;
  q?: string;
  owner?: string;
  visibility?: string;
  archived?: "true" | "false" | "";
  cursor?: string;
}

export const githubApi = {
  apps: () => readWholeList<GitHubApp>(`${BASE}/apps`),
  createApp: (body: S["ManualApp"]) => apiFetch<{ app: GitHubApp }>(`${BASE}/apps`, { method: "POST", body }),
  deleteApp: (id: string) => apiFetch<void>(`${BASE}/apps/${enc(id)}`, { method: "DELETE" }),
  reachability: (id: string) => apiFetch<{ reachability: Reachability }>(`${BASE}/apps/${enc(id)}/reachability`),
  startManifest: (body: S["ManifestInput"]) =>
    apiFetch<{ authorization: Started }>(`${BASE}/app-manifests`, { method: "POST", body }),

  startAuthorization: (body: S["AuthorizeInput"]) =>
    apiFetch<{ authorization: Started }>(`${BASE}/authorizations`, { method: "POST", body }),
  complete: (body: S["Callback"]) =>
    apiFetch<{ result: Completed }>(`${BASE}/authorizations/complete`, { method: "POST", body }),
  cancel: (state: string) => apiFetch<void>(`${BASE}/authorizations/cancel`, { method: "POST", body: { state } }),

  connections: () => readWholeList<Connection>(`${BASE}/connections`),
  createPAT: (body: S["PATInput"]) =>
    apiFetch<{ connection: Connection }>(`${BASE}/connections`, { method: "POST", body }),
  rename: (c: Connection, name: string) =>
    apiFetch<{ connection: Connection }>(conn(c.id), { method: "PATCH", body: { name }, headers: ifMatch(c.version) }),
  setEnabled: (id: string, enabled: boolean) =>
    apiFetch<{ connection: Connection }>(`${conn(id)}/${enabled ? "enable" : "disable"}`, { method: "POST" }),
  check: (id: string) => apiFetch<{ connection: Connection }>(`${conn(id)}/check`, { method: "POST" }),
  rotate: (c: Connection, token: string) =>
    apiFetch<{ connection: Connection }>(`${conn(c.id)}/credential`, {
      method: "PUT",
      body: { token },
      headers: ifMatch(c.version),
    }),
  remove: (c: Connection) => apiFetch<void>(conn(c.id), { method: "DELETE", headers: ifMatch(c.version) }),

  repositories: (q: RepoQuery) => apiFetch<ListPage<RepoItem>>(`${BASE}/repositories${query({ limit: "50", ...q })}`),
  sync: (id: string) => apiFetch<{ sync: SyncStatus }>(`${conn(id)}/repositories/sync`),
  syncStep: (id: string) => apiFetch<{ sync: SyncStatus }>(`${conn(id)}/repositories/sync`, { method: "POST" }),
  branches: (c: string, r: number, cursor?: string) =>
    apiFetch<Paged<Ref>>(`${repo(c, r)}/branches${query({ cursor })}`),
  tags: (c: string, r: number, cursor?: string) => apiFetch<Paged<Ref>>(`${repo(c, r)}/tags${query({ cursor })}`),
  commits: (c: string, r: number, ref: string, cursor?: string) =>
    apiFetch<Paged<Commit>>(`${repo(c, r)}/commits${query({ ref, cursor })}`),
  resolve: (c: string, r: number, ref: string) =>
    apiFetch<{ resolved: Resolved }>(`${repo(c, r)}/resolve${query({ ref })}`),
  directory: (c: string, r: number, ref: string, path: string) =>
    apiFetch<{ directory: Directory }>(`${repo(c, r)}/contents${query({ ref, path })}`),
  compose: (c: string, r: number, ref: string) =>
    apiFetch<{ compose: ComposeScan }>(`${repo(c, r)}/compose-files${query({ ref })}`),
};

export const githubKeys = {
  all: ["github"] as const,
  apps: ["github", "apps"] as const,
  reachability: (id: string) => ["github", "reachability", id] as const,
  connections: ["github", "connections"] as const,
  repositories: (q: RepoQuery) => ["github", "repositories", q] as const,
  sync: (id: string) => ["github", "sync", id] as const,
  refs: (kind: "branches" | "tags", c: string, r: number) => ["github", kind, c, r] as const,
  commits: (c: string, r: number, ref: string) => ["github", "commits", c, r, ref] as const,
  resolve: (c: string, r: number, ref: string) => ["github", "resolve", c, r, ref] as const,
  directory: (c: string, r: number, sha: string, path: string) => ["github", "directory", c, r, sha, path] as const,
  compose: (c: string, r: number, sha: string) => ["github", "compose", c, r, sha] as const,
};

/**
 * Starts what Core handed back: a GET goes to the URL; the guided App creation POSTs the manifest as a form
 * field, which is how GitHub takes it. Only github.com addresses are followed.
 */
export function followAuthorization(a: Started, doc: Document = document): void {
  const url = new URL(a.url);
  if (url.protocol !== "https:" || !/(^|\.)github\.com$/.test(url.hostname)) {
    throw new Error(`refusing to leave for ${url.origin}`);
  }
  if (a.method === "POST") {
    const form = doc.createElement("form");
    form.method = "POST";
    form.action = url.href;
    const field = doc.createElement("input");
    field.type = "hidden";
    field.name = "manifest";
    field.value = typeof a.manifest === "string" ? a.manifest : JSON.stringify(a.manifest ?? {});
    form.append(field);
    doc.body.append(form);
    form.submit();
    return;
  }
  doc.defaultView?.location.assign(url.href);
}
