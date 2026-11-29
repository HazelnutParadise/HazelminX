import { apiFetch } from "../api/client";
import type { components } from "../api/schema.gen";

type S = components["schemas"];
export type SearchResult = S["SearchResult"];
export type SearchResponse = S["searchResponse"];

/** SearchResult.kind (api.SearchKind*). */
export const SEARCH_KIND = { node: "node", project: "project", environment: "environment" } as const;

/** Longest query Core accepts (api searchMaxQuery). */
export const SEARCH_MAX_QUERY = 100;
/** How often an open search panel reads the results again, so a status that changed is seen (UI-004). */
export const SEARCH_REFRESH_MS = 5000;

export const searchApi = {
  /** Resources the account may read whose name, host name, tag, address or ID contains `q`. */
  query: (q: string, signal?: AbortSignal) =>
    apiFetch<SearchResponse>(`/management/v1/search?q=${encodeURIComponent(q)}&limit=20`, { signal }),
};

export const searchKeys = { query: (q: string) => ["search", q] as const };
