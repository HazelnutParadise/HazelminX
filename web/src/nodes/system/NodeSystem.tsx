import { Input } from "@cloudflare/kumo/components/input";
import { Button } from "@cloudflare/kumo/components/button";
import { Table } from "@cloudflare/kumo/components/table";
import { MagnifyingGlassIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router";
import { Notice } from "../../auth/parts";
import { ActionMenu, type MenuAction } from "../../components/ActionMenu";
import { UntrustedName } from "../../components/UntrustedText";
import { AWAITING, UNIT_PLAN_PARAM } from "../../jobs/paths";
import { useShownRows } from "../../lists/useShownRows";
import { LoadFailure, PageSkeleton, StaleNote, StateBlock } from "../../shell/PageStates";
import { usePlatformBlock } from "../../shell/platform";
import { powerApi, type Node } from "../api";
import { usePermission } from "../hooks";
import { at, hostStatus, HOST_WRITE } from "../status";
import { UNIT_CONFIG_KIND, UNIT_KIND, unitKeys, unitsApi, VERBS, type HostUnit, type Verb } from "./api";
import {
  bootKey,
  FILTERS,
  isTimer,
  matchesFilter,
  matchesText,
  shortName,
  sortUnits,
  verbsOf,
  type UnitFilter,
} from "./model";
import { ReadFailed, UnitStatus } from "./parts";
import { UnitActionDialog } from "./UnitActionDialog";
import { UnitDetails } from "./UnitDetails";
import { UnitSettings } from "./UnitSettings";
import "./system-tab.css";

const HOST_READ = "host:read";
/** Reading asks the host through its privileged executor each time, so it is not repeated every 10 s. */
const UNITS_MS = 30_000;

type Open = { unit: HostUnit; what: Verb | "details" | "settings" };

/** The host page's 系統 tab (board E-HostSystem): services and timers, their actions and their settings. */
export function NodeSystem({ node }: { node: Node }) {
  const { t } = useTranslation();
  const canRead = usePermission(HOST_READ)(node.id);
  const q = useQuery({
    queryKey: unitKeys.list(node.id),
    queryFn: ({ signal }) => unitsApi.list(node.id, signal),
    enabled: canRead === true,
    refetchInterval: UNITS_MS,
  });
  const [open, setOpen] = useState<Open | null>(null);
  if (canRead === false) return <StateBlock title={t("nodes.system.needRead")} />;
  const report = q.data?.report;
  return (
    <>
      <PlanReview node={node} />
      {q.isError && !q.data ? (
        <LoadFailure
          title={t("nodes.system.loadFailed")}
          error={q.error}
          impact={t("nodes.system.loadFailedImpact")}
          onRetry={() => void q.refetch()}
          retrying={q.isFetching}
        />
      ) : !q.data ? (
        <PageSkeleton delayMs={400} />
      ) : !report ? (
        <>
          {q.data.error && <ReadFailed failure={q.data.error} />}
          <div>
            <Button variant="secondary" onClick={() => void q.refetch()} loading={q.isFetching}>
              {t("nodes.system.retry")}
            </Button>
          </div>
        </>
      ) : (
        <>
          {q.isError && (
            <StaleNote
              readAt={q.dataUpdatedAt}
              error={q.error}
              onRetry={() => void q.refetch()}
              retrying={q.isFetching}
            />
          )}
          <Units
            node={node}
            units={report.units ?? []}
            skipped={report.skipped}
            collectedAt={report.collectedAt}
            onOpen={(unit, what) => setOpen({ unit, what })}
          />
        </>
      )}
      {open?.what === "details" && <UnitDetails node={node} unit={open.unit} onClose={() => setOpen(null)} />}
      {open?.what === "settings" && <UnitSettings node={node} unit={open.unit.name} onClose={() => setOpen(null)} />}
      {open && open.what !== "details" && open.what !== "settings" && (
        <UnitActionDialog node={node} unit={open.unit.name} verb={open.what} onClose={() => setOpen(null)} />
      )}
    </>
  );
}

function Units({
  node,
  units,
  skipped,
  collectedAt,
  onOpen,
}: {
  node: Node;
  units: HostUnit[];
  skipped: number;
  collectedAt: string;
  onOpen: (unit: HostUnit, what: Open["what"]) => void;
}) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const asked = params.get("state") as UnitFilter | null;
  const filter = asked && FILTERS.includes(asked) ? asked : "all";
  const text = params.get("q") ?? "";
  const set = (key: string, value: string) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true },
    );
  const sorted = useMemo(() => sortUnits(units), [units]);
  const rows = useMemo(
    () => sorted.filter((u) => matchesFilter(u, filter) && matchesText(u, text)),
    [sorted, filter, text],
  );
  const drawn = useShownRows(rows, `${filter}\n${text}`);
  return (
    <section className="hx-panel" aria-labelledby="hx-units-title">
      <div className="hx-panel-head">
        <h2 id="hx-units-title">{t("nodes.system.title")}</h2>
      </div>
      <div className="hx-filters">
        <div className="hx-chips" role="group" aria-label={t("nodes.system.filterLabel")}>
          {FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              className="hx-chip"
              aria-pressed={filter === f}
              onClick={() => set("state", f === "all" ? "" : f)}
            >
              {t(`nodes.system.filter.${f}`)}{" "}
              <span className="hx-count">{units.filter((u) => matchesFilter(u, f)).length}</span>
            </button>
          ))}
        </div>
        <div className="hx-filter-search">
          <Input
            label={t("nodes.system.search")}
            value={text}
            spellCheck={false}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => set("q", e.target.value)}
          />
          <MagnifyingGlassIcon size={16} aria-hidden="true" className="hx-filter-search-icon" />
        </div>
      </div>
      {rows.length === 0 ? (
        <div className="hx-panel-body">
          <StateBlock title={t(units.length === 0 ? "nodes.system.empty" : "nodes.system.noMatch")} />
        </div>
      ) : (
        <div className="hx-table-wrap">
          <Table className="hx-table hx-units hx-cards-sm">
            <Table.Header>
              <Table.Row>
                <Table.Head>{t("nodes.system.col.unit")}</Table.Head>
                <Table.Head>{t("nodes.system.col.state")}</Table.Head>
                <Table.Head>{t("nodes.system.col.boot")}</Table.Head>
                <Table.Head>
                  <span className="hx-visually-hidden">{t("nodes.system.col.actions")}</span>
                </Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {drawn.shown.map((u) => (
                <Table.Row key={u.name}>
                  <Table.Cell>
                    <button type="button" className="hx-unit-name" onClick={() => onOpen(u, "details")}>
                      <UntrustedName value={shortName(u.name)} />
                    </button>
                    <div className="hx-sub">
                      <UntrustedName value={u.description} />
                    </div>
                  </Table.Cell>
                  <Table.Cell data-label={t("nodes.system.col.state")}>
                    <UnitStatus unit={u} />
                    {isTimer(u) && u.nextRun && (
                      <div className="hx-sub">{t("nodes.system.next", { time: u.nextRun })}</div>
                    )}
                  </Table.Cell>
                  <Table.Cell data-label={t("nodes.system.col.boot")}>
                    {t(`nodes.system.boot.${bootKey(u)}`)}
                  </Table.Cell>
                  <Table.Cell className="hx-acts">
                    <UnitMenu node={node} unit={u} onOpen={(what) => onOpen(u, what)} />
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </div>
      )}
      <div className="hx-panel-note hx-list-foot">
        <div className="hx-list-foot-text">
          <span className="hx-note">
            {t("nodes.system.foot", { shown: drawn.shown.length, total: rows.length, time: at(collectedAt) })}
          </span>
          {skipped > 0 && <span className="hx-note">{t("nodes.system.skipped", { count: skipped })}</span>}
        </div>
        {drawn.more && (
          <div className="hx-list-foot-actions">
            <Button variant="secondary" onClick={drawn.more}>
              {t("lists.foot.more")}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}

function UnitMenu({ node, unit, onOpen }: { node: Node; unit: HostUnit; onOpen: (what: Open["what"]) => void }) {
  const { t } = useTranslation();
  const blocked = usePlatformBlock();
  const allowed = usePermission(HOST_WRITE)(node.id);
  const off =
    blocked ??
    (allowed === false
      ? t("nodes.system.needWrite")
      : hostStatus(node).key !== "online"
        ? t("nodes.system.needOnline")
        : null);
  const actions: MenuAction[] = verbsOf(unit).map(({ verb, why }) => ({
    key: verb,
    label: t(`nodes.system.verb.${verb}`),
    locked: off ?? (why ? t(`nodes.system.why.${why}`) : null),
    disabled: allowed === undefined,
    onSelect: () => onOpen(verb),
  }));
  actions.push({
    key: "settings",
    label: t("nodes.system.settings.action"),
    locked: off,
    disabled: allowed === undefined,
    onSelect: () => onOpen("settings"),
  });
  return <ActionMenu label={t("nodes.moreFor", { name: shortName(unit.name) })} actions={actions} />;
}

/** Opens the review of a unit's plan named in the URL (from 活動 › 待批准). One that is not this host's, or no longer waits, is said so. */
function PlanReview({ node }: { node: Node }) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const planId = params.get(UNIT_PLAN_PARAM);
  const q = useQuery({
    queryKey: ["change-plans", planId],
    queryFn: () => powerApi.getPlan(planId!),
    enabled: !!planId,
    retry: false,
    refetchOnWindowFocus: false,
  });
  if (!planId || q.isPending) return null;
  const close = () =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete(UNIT_PLAN_PARAM);
        return next;
      },
      { replace: true },
    );
  const pl = q.data?.plan;
  const p = (pl?.params ?? {}) as { nodeId?: string; unit?: string; verb?: Verb };
  const waits = pl && p.nodeId === node.id && p.unit && (pl.state === AWAITING || pl.state === "approved");
  if (waits && pl.kind === UNIT_CONFIG_KIND)
    return <UnitSettings key={pl.id} node={node} unit={p.unit!} initialPlan={pl} onClose={close} />;
  if (waits && pl.kind === UNIT_KIND && p.verb && VERBS.includes(p.verb))
    return <UnitActionDialog key={pl.id} node={node} unit={p.unit!} verb={p.verb} initialPlan={pl} onClose={close} />;
  return <Notice tone="warn">{t("nodes.system.planGone")}</Notice>;
}
