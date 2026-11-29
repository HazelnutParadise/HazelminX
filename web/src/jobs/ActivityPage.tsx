import { Button } from "@cloudflare/kumo/components/button";
import { Select } from "@cloudflare/kumo/components/select";
import { Table } from "@cloudflare/kumo/components/table";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router";
import { useSession } from "../auth/session";
import { StatusPill } from "../components/StatusPill";
import { UntrustedName } from "../components/UntrustedText";
import { activeLocale } from "../i18n";
import { formatRelative } from "../lib/time";
import { useNodeList } from "../nodes/hooks";
import { at } from "../nodes/status";
import { PageHead } from "../shell/PageShell";
import { LoadFailure, PageSkeleton, StaleNote, StateBlock } from "../shell/PageStates";
import { useDocumentTitle } from "../shell/useDocumentTitle";
import { useNow } from "../shell/useNow";
import { groupOf, type Job, type JobGroup, type JobQuery } from "./api";
import { useCanReadJobs, useJobCount, useJobList } from "./hooks";
import { JobPanel } from "./JobPanel";
import { kindLabel, requesterLabel, stateLabel, stateTone, stepProgress, targetOf } from "./model";
import "./jobs.css";

const GROUPS: JobGroup[] = ["active", "failed", "done", "cancelled"];

/** Filters live in the address, so a reload or a shared link shows the same list. */
function readQuery(sp: URLSearchParams): JobQuery {
  const g = sp.get("result");
  return {
    group: GROUPS.includes(g as JobGroup) ? (g as JobGroup) : undefined,
    kind: sp.get("kind") || undefined,
    node: sp.get("host") || undefined,
  };
}

/** 活動 › 工作 (board E-Jobs): every job, what it is doing and who started it; a row opens the job panel. */
export function ActivityPage() {
  const { t } = useTranslation();
  useDocumentTitle(t("nav.activity"));
  const [sp, setSp] = useSearchParams();
  const q = readQuery(sp);
  const open = sp.get("job") || undefined;
  const allowed = useCanReadJobs();
  const list = useJobList(q, allowed === true);
  const running = useJobCount("active", allowed === true);
  const failed = useJobCount("failed", allowed === true);
  const nodes = useNodeList({}, allowed === true);
  const session = useSession();

  const set = (key: string, value: string | undefined) => {
    const next = new URLSearchParams(sp);
    if (value) next.set(key, value);
    else next.delete(key);
    setSp(next, { replace: key !== "job" });
  };

  const hostNames = useMemo(
    () => new Map((nodes.data?.items ?? []).map((n) => [n.fingerprint, n.name || n.hostname || n.id])),
    [nodes.data],
  );
  const userNames = useMemo(() => {
    const m = new Map<string, string>();
    if (session.status === "signed-in") {
      m.set(session.session.user.id, session.session.user.displayName || session.session.user.username);
    }
    return m;
  }, [session]);
  // Kinds offered by the filter: those on the rows read so far, plus the one already chosen.
  const kinds = useMemo(
    () => [...new Set([...(q.kind ? [q.kind] : []), ...list.items.map((j) => j.kind)])].sort(),
    [list.items, q.kind],
  );
  const filtered = !!(q.group || q.kind || q.node);

  if (allowed === false) {
    return (
      <>
        <PageHead title={t("nav.activity")} />
        <StateBlock title={t("jobs.noAccess.title")} detail={<p className="hx-note">{t("jobs.noAccess.detail")}</p>} />
      </>
    );
  }

  return (
    <>
      <PageHead title={t("nav.activity")} />
      {running !== undefined && failed !== undefined && (
        <p className="hx-job-lead">
          {running === 0 && failed === 0 ? t("jobs.lead.quiet") : t("jobs.lead.counts", { running, failed })}
        </p>
      )}
      <section className="hx-panel" aria-labelledby="hx-jobs-title">
        <div className="hx-panel-head">
          <h2 id="hx-jobs-title">{t("jobs.title")}</h2>
        </div>
        <div className="hx-filters">
          <div className="hx-chips" role="group" aria-label={t("jobs.filter.result")}>
            <button type="button" className="hx-chip" aria-pressed={!q.group} onClick={() => set("result", undefined)}>
              {t("jobs.filter.all")}
            </button>
            {GROUPS.map((g) => {
              const n = g === "active" ? running : g === "failed" ? failed : undefined;
              return (
                <button
                  key={g}
                  type="button"
                  className="hx-chip"
                  aria-pressed={q.group === g}
                  onClick={() => set("result", g)}
                >
                  {t(`jobs.group.${g}`)}
                  {n !== undefined && n > 0 ? ` ${n}` : ""}
                </button>
              );
            })}
          </div>
          <Select
            className="hx-filter-select"
            label={t("jobs.filter.kind")}
            items={[
              { value: "", label: t("jobs.filter.any") },
              ...kinds.map((k) => ({ value: k, label: kindLabel(k, t) })),
            ]}
            value={q.kind ?? ""}
            onValueChange={(v: unknown) => set("kind", typeof v === "string" && v ? v : undefined)}
          />
          <Select
            className="hx-filter-select"
            label={t("jobs.filter.host")}
            items={[
              { value: "", label: t("jobs.filter.any") },
              ...(nodes.data?.items ?? []).map((n) => ({ value: n.fingerprint, label: n.name || n.hostname || n.id })),
            ]}
            value={q.node ?? ""}
            onValueChange={(v: unknown) => set("host", typeof v === "string" && v ? v : undefined)}
          />
        </div>
        {list.isError && list.items.length > 0 && (
          <div className="hx-panel-body">
            <StaleNote
              readAt={list.dataUpdatedAt}
              error={list.error}
              onRetry={() => void list.refetch()}
              retrying={list.isFetching}
            />
          </div>
        )}
        {list.isError && list.items.length === 0 ? (
          <div className="hx-panel-body">
            <LoadFailure
              title={t("jobs.listFailed")}
              error={list.error}
              impact={t("jobs.listFailedImpact")}
              onRetry={() => void list.refetch()}
              retrying={list.isFetching}
            />
          </div>
        ) : !list.data ? (
          <div className="hx-panel-body">
            <PageSkeleton delayMs={400} />
          </div>
        ) : list.items.length === 0 ? (
          <div className="hx-panel-body">
            <StateBlock
              title={t(filtered ? "jobs.noMatch.title" : "jobs.empty.title")}
              detail={<p className="hx-note">{t(filtered ? "jobs.noMatch.detail" : "jobs.empty.detail")}</p>}
              actions={
                filtered && (
                  <Button variant="secondary" onClick={() => setSp(new URLSearchParams(), { replace: true })}>
                    {t("jobs.noMatch.clear")}
                  </Button>
                )
              }
            />
          </div>
        ) : (
          <JobTable rows={list.items} hostNames={hostNames} userNames={userNames} onOpen={(id) => set("job", id)} />
        )}
        {list.data && list.items.length > 0 && (
          <div className="hx-panel-note hx-job-foot">
            <span className="hx-note">
              {list.meta?.timedOut
                ? t("jobs.foot.unknownTotal", { shown: list.items.length })
                : list.meta?.capped
                  ? t("jobs.foot.capped", { shown: list.items.length, cap: list.meta.queryCap, total: list.meta.total })
                  : t("jobs.foot.shown", { shown: list.items.length, total: list.meta?.total ?? list.items.length })}
            </span>
            {list.hasNextPage && (
              <Button variant="secondary" loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
                {t("jobs.foot.more")}
              </Button>
            )}
          </div>
        )}
      </section>
      {open && <JobPanel jobId={open} onClose={() => set("job", undefined)} />}
    </>
  );
}

function JobTable({
  rows,
  hostNames,
  userNames,
  onOpen,
}: {
  rows: Job[];
  hostNames: Map<string, string>;
  userNames: Map<string, string>;
  onOpen: (id: string) => void;
}) {
  const { t } = useTranslation();
  const now = useNow(30_000);
  return (
    <div className="hx-table-wrap">
      <Table className="hx-table hx-jobs">
        <Table.Header>
          <Table.Row>
            <Table.Head>{t("jobs.col.what")}</Table.Head>
            <Table.Head className="c4">{t("jobs.col.target")}</Table.Head>
            <Table.Head>{t("jobs.col.state")}</Table.Head>
            <Table.Head className="c5">{t("jobs.col.who")}</Table.Head>
            <Table.Head className="c4">{t("jobs.col.when")}</Table.Head>
            <Table.Head>
              <span className="hx-visually-hidden">{t("jobs.col.actions")}</span>
            </Table.Head>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {rows.map((j) => {
            const what = kindLabel(j.kind, t);
            const target = targetOf(j);
            const host = j.node ? (hostNames.get(j.node) ?? t("jobs.unknownHost")) : "";
            const failed = groupOf(j.state) === "failed";
            return (
              <Table.Row key={j.id}>
                <Table.Cell>
                  <UntrustedName className="hx-name" value={what} />
                  {stepProgress(j, t) && <div className="hx-sub">{stepProgress(j, t)}</div>}
                  {/* Phones hide the target column; without this line two deployments look the same. */}
                  {(target || host) && (
                    <div className="hx-sub hx-job-on">
                      <UntrustedName value={[target, host].filter(Boolean).join(" · ")} />
                    </div>
                  )}
                </Table.Cell>
                <Table.Cell className="c4">
                  {target && <UntrustedName className="hx-job-target" value={target} />}
                  {host && (
                    <div className={target ? "hx-sub" : undefined}>
                      <UntrustedName value={host} />
                    </div>
                  )}
                </Table.Cell>
                <Table.Cell>
                  <StatusPill tone={stateTone(j.state)}>{stateLabel(j.state, t)}</StatusPill>
                </Table.Cell>
                <Table.Cell className="c5">{requesterLabel(j.requester, userNames, t)}</Table.Cell>
                <Table.Cell className="hx-nowrap c4">
                  <time dateTime={j.createdAt} title={at(j.createdAt)}>
                    {formatRelative(j.createdAt, now, activeLocale(), t("jobs.justNow"))}
                  </time>
                </Table.Cell>
                <Table.Cell className="hx-acts">
                  <Button
                    variant="secondary"
                    aria-label={t(failed ? "jobs.row.whyOf" : "jobs.row.openOf", {
                      what: [what, target].filter(Boolean).join(" "),
                    })}
                    onClick={() => onOpen(j.id)}
                  >
                    {t(failed ? "jobs.row.why" : "jobs.row.open")}
                  </Button>
                </Table.Cell>
              </Table.Row>
            );
          })}
        </Table.Body>
      </Table>
    </div>
  );
}
