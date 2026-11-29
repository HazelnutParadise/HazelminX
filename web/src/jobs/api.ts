/**
 * Jobs (core/internal/api/jobs.go, ticket 008): the work centre lists them, opens one and cancels it. Bodies
 * come from the generated OpenAPI schema; transport and errors from apiFetch.
 */
import { apiFetch } from "../api/client";
import type { components } from "../api/schema.gen";

type S = components["schemas"];
export type Job = S["Job"];
export type Step = S["Step"];
export type PageMeta = S["PageMeta"];

const BASE = "/management/v1";
const enc = encodeURIComponent;

/** Job states grouped the way the work centre talks about them (jobs.State*). */
export const ACTIVE_STATES = [
  "created",
  "prechecking",
  "awaiting_approval",
  "queued",
  "running",
  "verifying",
  "rolling_back",
  "cancel_requested",
] as const;
/** Ended without doing what was asked, or with an outcome nobody has confirmed. */
export const FAILED_STATES = ["failed", "rolled_back", "needs_attention", "unknown"] as const;
export const DONE_STATES = ["succeeded"] as const;
export const CANCELLED_STATES = ["cancelled"] as const;

export type JobGroup = "active" | "failed" | "done" | "cancelled";

export function groupOf(state: string): JobGroup {
  if ((ACTIVE_STATES as readonly string[]).includes(state)) return "active";
  if ((DONE_STATES as readonly string[]).includes(state)) return "done";
  if ((CANCELLED_STATES as readonly string[]).includes(state)) return "cancelled";
  // An unrecognised state is shown as a problem, never as finished.
  return "failed";
}

export const GROUP_STATES: Record<JobGroup, readonly string[]> = {
  active: ACTIVE_STATES,
  failed: FAILED_STATES,
  done: DONE_STATES,
  cancelled: CANCELLED_STATES,
};

export interface JobQuery {
  /** Result filter; undefined lists every job. */
  group?: JobGroup;
  kind?: string;
  /** Host fingerprint (Job.node). */
  node?: string;
  /** Project id (Job.labels.project). */
  project?: string;
  /** Start of a commit, or any part of a branch or tag name. */
  search?: string;
}

/** Longest search text sent; a commit is 40 characters, a ref rarely more. */
export const SEARCH_MAX = 200;

/** Rows read per request. */
export const PAGE = 50;

function listUrl(q: JobQuery, limit: number, cursor?: string): string {
  const sp = new URLSearchParams();
  for (const s of q.group ? GROUP_STATES[q.group] : []) sp.append("state", s);
  if (q.kind) sp.set("kind", q.kind);
  if (q.node) sp.set("node", q.node);
  if (q.project) sp.set("project", q.project);
  if (q.search) sp.set("q", q.search);
  sp.set("sort", "-createdAt");
  sp.set("limit", String(limit));
  if (cursor) sp.set("cursor", cursor);
  return `${BASE}/jobs?${sp.toString()}`;
}

export const jobsApi = {
  page: (q: JobQuery, cursor?: string, signal?: AbortSignal) =>
    apiFetch<S["ListResponse_jobs.Job"]>(listUrl(q, PAGE, cursor), { signal }),
  /** How many jobs match `q`, without reading them (page.total of a one-row page). */
  count: async (q: JobQuery, signal?: AbortSignal) =>
    (await apiFetch<S["ListResponse_jobs.Job"]>(listUrl(q, 1), { signal })).page,
  get: (id: string, signal?: AbortSignal) => apiFetch<{ job: Job }>(`${BASE}/jobs/${enc(id)}`, { signal }),
  cancel: (id: string) => apiFetch<S["JobAccepted"]>(`${BASE}/jobs/${enc(id)}/cancel`, { method: "POST" }),
};

export const jobKeys = {
  all: ["jobs"] as const,
  // Every field of the query: a filter left out of the key would show the rows of another filter.
  list: (q: JobQuery) =>
    ["jobs", "list", q.group ?? "", q.kind ?? "", q.node ?? "", q.project ?? "", q.search ?? ""] as const,
  count: (group: JobGroup) => ["jobs", "count", group] as const,
  // The same key the deploy screen reads a job under, so both stay in step.
  one: (id: string) => ["jobs", id] as const,
};
