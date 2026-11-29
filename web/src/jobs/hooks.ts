import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { usePermission } from "../nodes/hooks";
import { groupOf, jobKeys, jobsApi, type Job, type JobGroup, type JobQuery } from "./api";

/** How often the work centre reads the list again. */
export const REFRESH_MS = 5_000;
/** How often an open job is read again while it is under way. */
export const JOB_REFRESH_MS = 2_000;

export const PLATFORM_READ = "platform:read";
export const PLATFORM_WRITE = "platform:write";

/** Whether the signed-in account may read jobs at all (platform:read globally). */
export function useCanReadJobs(): boolean | undefined {
  return usePermission(PLATFORM_READ)();
}

/**
 * Jobs matching `q`, newest first, a page at a time. The list is on the server, so it is the same after a
 * reload, in another browser, or after signing in again (UI-003).
 */
export function useJobList(q: JobQuery, enabled = true) {
  const query = useInfiniteQuery({
    queryKey: jobKeys.list(q),
    queryFn: ({ pageParam, signal }) => jobsApi.page(q, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.page.nextCursor || undefined,
    refetchInterval: REFRESH_MS,
    enabled,
  });
  const items = useMemo(() => {
    const seen = new Set<string>();
    const out: Job[] = [];
    // A job created between two page reads can appear on both; keep the first.
    for (const p of query.data?.pages ?? [])
      for (const j of p.items)
        if (!seen.has(j.id)) {
          seen.add(j.id);
          out.push(j);
        }
    return out;
  }, [query.data]);
  return { ...query, items, meta: query.data?.pages.at(-1)?.page };
}

/** How many jobs are in `group`; undefined until known (never shown as zero meanwhile). */
export function useJobCount(group: JobGroup, enabled = true): number | undefined {
  const q = useQuery({
    queryKey: jobKeys.count(group),
    queryFn: ({ signal }) => jobsApi.count({ group }, signal),
    refetchInterval: REFRESH_MS * 2,
    enabled,
  });
  // A capped or timed-out count is a lower bound, not the number.
  if (!q.data || q.data.capped || q.data.timedOut) return undefined;
  return q.data.total;
}

/** Jobs under way, for the shell's top bar. Accounts that cannot read jobs get no number. */
export function useRunningJobs(): number | undefined {
  const allowed = useCanReadJobs();
  return useJobCount("active", allowed === true);
}

/** One job, read again while it is under way. */
export function useJob(id: string | undefined) {
  return useQuery({
    queryKey: jobKeys.one(id ?? ""),
    queryFn: ({ signal }) => jobsApi.get(id!, signal),
    enabled: !!id,
    refetchInterval: (q) => (q.state.data && groupOf(q.state.data.job.state) !== "active" ? false : JOB_REFRESH_MS),
  });
}
