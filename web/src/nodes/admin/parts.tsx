import { Button } from "@cloudflare/kumo/components/button";
import { Input } from "@cloudflare/kumo/components/input";
import { MagnifyingGlassIcon } from "@phosphor-icons/react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router";
import { Notice } from "../../auth/parts";
import { AWAITING } from "../../jobs/paths";
import { LoadFailure, PageSkeleton, StaleNote } from "../../shell/PageStates";
import { powerApi, type Node } from "../api";
import { ReadFailed } from "../system/parts";
import type { Plan, Reply } from "./api";

/** What the host answered, or why there is nothing to show. */
export function HostAnswer<T>({
  read: q,
  failed,
  children,
}: {
  read: UseQueryResult<Reply<T>>;
  /** Title when Core itself did not answer. */
  failed: string;
  children: (report: T) => ReactNode;
}) {
  const { t } = useTranslation();
  const again = { onRetry: () => void q.refetch(), retrying: q.isFetching };
  if (q.isError && !q.data) return <LoadFailure title={failed} error={q.error} {...again} />;
  if (!q.data) return <PageSkeleton delayMs={400} />;
  if (!q.data.report)
    return (
      <>
        {q.data.error && <ReadFailed failure={q.data.error} />}
        <div>
          <Button variant="secondary" onClick={again.onRetry} loading={again.retrying}>
            {t("nodes.system.retry")}
          </Button>
        </div>
      </>
    );
  return (
    <>
      {q.isError && <StaleNote readAt={q.dataUpdatedAt} error={q.error} {...again} />}
      {children(q.data.report)}
    </>
  );
}

/** Chips that pick one view of a list, and its search box. */
export function ListTools<K extends string>({
  label,
  options,
  picked,
  onPick,
  search,
  text,
  onText,
}: {
  label: string;
  options: { key: K; label: string; count?: number }[];
  picked: K;
  onPick: (key: K) => void;
  search: string;
  text: string;
  onText: (value: string) => void;
}) {
  return (
    <div className="hx-filters">
      <div className="hx-chips" role="group" aria-label={label}>
        {options.map((o) => (
          <button
            key={o.key}
            type="button"
            className="hx-chip"
            aria-pressed={picked === o.key}
            onClick={() => onPick(o.key)}
          >
            {o.label}
            {o.count !== undefined && (
              <>
                {" "}
                <span className="hx-count">{o.count}</span>
              </>
            )}
          </button>
        ))}
      </div>
      <div className="hx-filter-search">
        <Input
          label={search}
          value={text}
          spellCheck={false}
          autoCapitalize="off"
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => onText(e.target.value)}
        />
        <MagnifyingGlassIcon size={16} aria-hidden="true" className="hx-filter-search-icon" />
      </div>
    </div>
  );
}

/** The line below a list: how much of it is shown and when it was read, and the button for more rows. */
export function ListEnd({ notes, more }: { notes: string[]; more?: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="hx-panel-note hx-list-foot">
      <div className="hx-list-foot-text">
        {notes.map((n) => (
          <span key={n} className="hx-note">
            {n}
          </span>
        ))}
      </div>
      {more && (
        <div className="hx-list-foot-actions">
          <Button variant="secondary" onClick={more}>
            {t("lists.foot.more")}
          </Button>
        </div>
      )}
    </div>
  );
}

/** Opens the review of a plan named in the URL (from 活動 › 待批准). One that no longer waits is said so. */
export function UrlPlan({
  node,
  param,
  kind,
  children,
}: {
  node: Node;
  param: string;
  kind: string;
  children: (plan: Plan, close: () => void) => ReactNode;
}) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const planId = params.get(param);
  const q = useQuery({
    queryKey: ["change-plans", planId],
    queryFn: () => powerApi.getPlan(planId!),
    enabled: !!planId,
    retry: false,
    refetchOnWindowFocus: false,
  });
  if (!planId || q.isPending) return null;
  const pl = q.data?.plan;
  const mine = pl?.kind === kind && ((pl.params ?? {}) as { nodeId?: string }).nodeId === node.id;
  if (pl && mine && (pl.state === AWAITING || pl.state === "approved"))
    return <>{children(pl, () => setParams({}, { replace: true }))}</>;
  return <Notice tone="warn">{t("nodes.admin.planGone")}</Notice>;
}
