import { Button } from "@cloudflare/kumo/components/button";
import { useMutation } from "@tanstack/react-query";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import { FailureDetail } from "../shell/PageStates";
import { jobPanelHref, listQueriesApi, type PageMeta } from "./api";
import "../components/system.css";

/**
 * The bottom line of every list (ROB-008): how many rows are shown out of how many, and the list's own bounds
 * (page size, how far it can be browsed, when the query gives up). When more rows match than can be browsed,
 * or counting timed out, it says so and offers to run the whole query as a job.
 */
export function ListFoot({
  shown,
  page,
  onMore,
  loadingMore = false,
}: {
  /** Rows on screen. */
  shown: number;
  page: PageMeta;
  /** Loads the next page; absent when there is none. */
  onMore?: () => void;
  loadingMore?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  // A bound Core did not send is shown as "?", not as a broken page.
  const n = (v: number | null | undefined) => (typeof v === "number" ? v.toLocaleString(i18n.language) : "?");
  // One request ID per foot: a second click (or a retry after a lost answer) is the same job.
  const requestId = useRef<string>(crypto.randomUUID());
  const background = useMutation({
    mutationFn: () => listQueriesApi.submit(page.backgroundQuery!, requestId.current),
    onSuccess: (r) => void navigate(jobPanelHref(r.jobId)),
  });
  // A count that timed out is null: the foot says "unknown", it never fills in the rows it happens to have.
  const total = page.total === null || page.total === undefined ? null : n(page.total);
  const count =
    page.timedOut || total === null
      ? t("lists.foot.unknownTotal", { shown: n(shown) })
      : page.capped
        ? t("lists.foot.capped", { shown: n(shown), cap: n(page.queryCap), total })
        : t("lists.foot.shown", { shown: n(shown), total });
  return (
    <div className="hx-panel-note hx-list-foot">
      <div className="hx-list-foot-text">
        <span className="hx-note">{count}</span>
        <span className="hx-note hx-list-foot-bounds">
          {t("lists.foot.bounds", { limit: n(page.limit), cap: n(page.queryCap), seconds: page.timeoutSeconds })}
        </span>
      </div>
      <div className="hx-list-foot-actions">
        {onMore && (
          <Button variant="secondary" loading={loadingMore} onClick={onMore}>
            {t("lists.foot.more")}
          </Button>
        )}
        {page.backgroundQuery && (
          <Button variant="secondary" loading={background.isPending} onClick={() => background.mutate()}>
            {t("lists.foot.background")}
          </Button>
        )}
      </div>
      {background.isError && (
        <div className="hx-list-foot-error" role="alert">
          <FailureDetail error={background.error} />
        </div>
      )}
    </div>
  );
}
