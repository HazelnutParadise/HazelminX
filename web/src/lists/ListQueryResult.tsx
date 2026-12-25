import { Table } from "@cloudflare/kumo/components/table";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../api/client";
import { StatusLabel } from "../components/StatusLabel";
import { UntrustedName } from "../components/UntrustedText";
import { displayTimeZone, formatDateTime } from "../lib/time";
import { FailureDetail } from "../shell/PageStates";
import { listQueriesApi, listQueryKeys } from "./api";
import { columnsOf, isPlain, isTimeField } from "./columns";
import { ListFoot } from "./ListFoot";

/**
 * What a background list query stored (ROB-008, T-164, T-182): how many rows of how many, whether the result
 * was cut at the store's limit, until when it is kept, and the rows page by page. Shown in the job panel of a
 * `list.query` job once it has finished.
 */
export function ListQueryResult({ jobId, finished }: { jobId: string; finished: boolean }) {
  const { t, i18n } = useTranslation();
  const status = useQuery({
    queryKey: listQueryKeys.one(jobId),
    queryFn: ({ signal }) => listQueriesApi.get(jobId, signal),
    enabled: finished,
  });
  const s = status.data;
  const readable = !!s && !s.purged && s.stored > 0;
  const items = useInfiniteQuery({
    queryKey: listQueryKeys.items(jobId),
    queryFn: ({ pageParam, signal }) => listQueriesApi.items(jobId, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.page.nextCursor || undefined,
    enabled: readable,
  });
  const rows = useMemo(() => (items.data?.pages ?? []).flatMap((p) => p.items ?? []), [items.data]);
  const columns = useMemo(() => columnsOf(rows, s?.list), [rows, s?.list]);
  if (!finished) return null;
  // Core answers "not found" to everyone but the account that ran the query, and to that account once its
  // permissions for the list have changed. That is the rule working, not a failure.
  if (status.isError && !s && status.error instanceof ApiError && status.error.code === "NOT_FOUND") {
    return (
      <section className="hx-job-result" aria-label={t("lists.result.title")}>
        <p className="hx-note">{t("lists.result.notYours")}</p>
      </section>
    );
  }
  if (status.isError && !s) {
    return (
      <section className="hx-job-result" aria-label={t("lists.result.title")}>
        <FailureDetail error={status.error} onRetry={() => void status.refetch()} retrying={status.isFetching} />
      </section>
    );
  }
  if (!s) return null;
  const n = (v: number) => v.toLocaleString(i18n.language);
  const until = formatDateTime(s.expiresAt, i18n.language, displayTimeZone());
  const lastPage = items.data?.pages.at(-1)?.page;
  // Times are shown in the account's zone like everywhere else; a value that is not a time stays as sent.
  const cellText = (key: string, v: string | number | boolean) =>
    (isTimeField(key) && typeof v === "string" && formatDateTime(v, i18n.language, displayTimeZone())) || String(v);
  return (
    <section className="hx-job-result" aria-labelledby="hx-list-result-title">
      <h3 id="hx-list-result-title" className="hx-job-h3">
        {t("lists.result.title")}
      </h3>
      <p className="hx-note">
        {s.total === null || s.total === undefined
          ? t("lists.result.storedUnknown", { stored: n(s.stored) })
          : t("lists.result.stored", { stored: n(s.stored), total: n(s.total) })}
        {until && !s.purged ? ` · ${t("lists.result.keptUntil", { time: until })}` : ""}
      </p>
      {s.truncated && <StatusLabel tone="warn">{t("lists.result.truncated", { stored: n(s.stored) })}</StatusLabel>}
      {s.purged ? (
        <StatusLabel tone="warn">{t("lists.result.purged")}</StatusLabel>
      ) : s.stored === 0 ? (
        <p className="hx-note">{t("lists.result.none")}</p>
      ) : items.isError && rows.length === 0 ? (
        <FailureDetail error={items.error} onRetry={() => void items.refetch()} retrying={items.isFetching} />
      ) : rows.length > 0 ? (
        <>
          <div className="hx-table-wrap">
            <Table className="hx-table">
              <Table.Header>
                <Table.Row>
                  {columns.map((c) => (
                    <Table.Head key={c} className="hx-mono">
                      {c}
                    </Table.Head>
                  ))}
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {rows.map((r, i) => (
                  <Table.Row key={i}>
                    {columns.map((c) => (
                      <Table.Cell key={c}>
                        {isPlain(r[c]) ? (
                          <UntrustedName value={cellText(c, r[c])} />
                        ) : (
                          <span className="hx-muted">—</span>
                        )}
                      </Table.Cell>
                    ))}
                  </Table.Row>
                ))}
              </Table.Body>
            </Table>
          </div>
          {lastPage && (
            <ListFoot
              shown={rows.length}
              page={lastPage}
              onMore={items.hasNextPage ? () => void items.fetchNextPage() : undefined}
              loadingMore={items.isFetchingNextPage}
            />
          )}
        </>
      ) : null}
    </section>
  );
}
