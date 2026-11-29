import { apiFetch } from "../api/client";
import type { components } from "../api/schema.gen";

type S = components["schemas"];
export type PageMeta = S["PageMeta"];
export type ListQueryStatus = S["ListQueryStatus"];

/** Job kind of a background list query (core/internal/api ListQueryKind). */
export const LIST_QUERY_KIND = "list.query";

const BASE = "/management/v1";
const enc = encodeURIComponent;

export const listQueriesApi = {
  /**
   * Runs a capped or timed-out list as a job, with the query Core handed back in `page.backgroundQuery`.
   * `requestId` makes a repeated click the same job instead of a second one.
   */
  submit: (query: NonNullable<PageMeta["backgroundQuery"]>, requestId: string) =>
    apiFetch<S["JobAccepted"]>(`${BASE}/list-queries`, { method: "POST", body: { ...query, requestId } }),
  get: (jobId: string, signal?: AbortSignal) =>
    apiFetch<ListQueryStatus>(`${BASE}/list-queries/${enc(jobId)}`, { signal }),
  /** One page of the stored rows. A row is whatever the list returns; it is read as a plain object. */
  items: (jobId: string, cursor: string | undefined, signal?: AbortSignal) =>
    apiFetch<{ items: Record<string, unknown>[]; page: PageMeta }>(
      `${BASE}/list-queries/${enc(jobId)}/items?limit=100${cursor ? `&cursor=${enc(cursor)}` : ""}`,
      { signal },
    ),
};

/** Where a background query's job is shown: the job panel of 活動 › 工作. */
export const jobPanelHref = (jobId: string) => `/activity?job=${enc(jobId)}`;

export const listQueryKeys = {
  one: (jobId: string) => ["list-queries", jobId] as const,
  items: (jobId: string) => ["list-queries", jobId, "items"] as const,
};

/** A list read to its end, or to where the API stopped. */
export interface WholeList<T> {
  items: T[];
  /** The last page's metadata: total, bounds, and whether the API stopped early (capped or timedOut). */
  page: PageMeta;
}

/**
 * Reads every page of a list (ROB-008). `path` is the list's path with its filters; `limit` and `cursor` are
 * added here. The walk ends at the last page, or where Core says the list is capped or the query timed out;
 * the caller shows `page` so a list that stopped early never looks complete.
 */
export async function readWholeList<T>(path: string, signal?: AbortSignal, limit = 200): Promise<WholeList<T>> {
  const items: T[] = [];
  let cursor: string | undefined;
  for (;;) {
    // A caller that left (page closed, filters changed) stops the walk before the next page is asked for.
    signal?.throwIfAborted();
    const sep = path.includes("?") ? "&" : "?";
    const url = `${path}${sep}limit=${limit}${cursor ? `&cursor=${enc(cursor)}` : ""}`;
    const r = await apiFetch<{ items: T[] | null; page: PageMeta }>(url, { signal });
    items.push(...(r.items ?? []));
    if (!r.page.nextCursor || r.page.capped || r.page.timedOut) return { items, page: r.page };
    cursor = r.page.nextCursor;
  }
}
