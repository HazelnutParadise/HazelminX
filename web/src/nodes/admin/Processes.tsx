import { Input } from "@cloudflare/kumo/components/input";
import { Table } from "@cloudflare/kumo/components/table";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActionMenu, type MenuAction } from "../../components/ActionMenu";
import { UntrustedName } from "../../components/UntrustedText";
import { PROCESS_KIND, PROCESS_PLAN_PARAM } from "../../jobs/paths";
import { useShownRows } from "../../lists/useShownRows";
import { StateBlock } from "../../shell/PageStates";
import type { Node } from "../api";
import { usePermission } from "../hooks";
import { bytes, percent } from "../monitor/format";
import { at } from "../status";
import { adminApi, adminKeys, type Plan, type Process, type ProcessReport, type ProcessVerb } from "./api";
import { useHostBlock, useParam } from "./hooks";
import { listProcesses, processLock, SORTS, userOf, type ProcessSort } from "./model";
import { HostAnswer, ListEnd, ListTools, UrlPlan } from "./parts";
import { PlanDialog } from "./PlanDialog";
import "../system/system-tab.css";
import "./admin.css";

/** Each reading makes the host measure for half a second. */
const PROCESSES_MS = 15_000;
const VERBS = ["priority", "terminate", "kill"] as const;

/** 系統 › 程序 of one host (board E-HostSystem, SYS-006). */
export function Processes({ node }: { node: Node }) {
  const { t } = useTranslation();
  const canRead = usePermission("host:read")(node.id);
  const q = useQuery({
    queryKey: adminKeys.processes(node.id),
    queryFn: ({ signal }) => adminApi.processes(node.id, signal),
    enabled: canRead === true,
    refetchInterval: PROCESSES_MS,
  });
  const [open, setOpen] = useState<{ process: Process; verb: ProcessVerb } | null>(null);
  if (canRead === false) return <StateBlock title={t("nodes.processes.needRead")} />;
  return (
    <>
      <UrlPlan node={node} param={PROCESS_PLAN_PARAM} kind={PROCESS_KIND}>
        {(pl, close) => <ProcessDialog key={pl.id} node={node} verb={verbOf(pl)} initialPlan={pl} onClose={close} />}
      </UrlPlan>
      <HostAnswer read={q} failed={t("nodes.processes.loadFailed")}>
        {(r) => <List node={node} report={r} onOpen={(process, verb) => setOpen({ process, verb })} />}
      </HostAnswer>
      {open && (
        <ProcessDialog
          key={`${open.verb}:${open.process.process.pid}`}
          node={node}
          process={open.process}
          verb={open.verb}
          onInstead={(verb) => setOpen({ ...open, verb })}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}

/** A plan's value: a name, or a priority, which is a number. */
const shown = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "");

const verbOf = (pl: Plan) => ((pl.params ?? {}) as { verb: ProcessVerb }).verb;

function List({
  node,
  report: r,
  onOpen,
}: {
  node: Node;
  report: ProcessReport;
  onOpen: (process: Process, verb: ProcessVerb) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useParam("q");
  const [asked, setSort] = useParam("sort");
  const sort: ProcessSort = asked === "memory" ? "memory" : "cpu";
  const rows = useMemo(() => listProcesses(r.processes ?? [], text, sort), [r.processes, text, sort]);
  const drawn = useShownRows(rows, `${sort}\n${text}`);
  const block = useHostBlock(node);
  const notes = [t("nodes.processes.foot", { shown: drawn.shown.length, total: rows.length, time: at(r.collectedAt) })];
  if (r.skipped > 0) notes.push(t("nodes.processes.skipped", { count: r.skipped }));
  if (r.kernelThreads > 0) notes.push(t("nodes.processes.kernel", { count: r.kernelThreads }));
  return (
    <section className="hx-panel" aria-labelledby="hx-processes-title">
      <div className="hx-panel-head">
        <h2 id="hx-processes-title">{t("nodes.processes.title")}</h2>
      </div>
      <ListTools
        label={t("nodes.processes.sortLabel")}
        options={SORTS.map((key) => ({ key, label: t(`nodes.processes.sort.${key}`) }))}
        picked={sort}
        onPick={(key) => setSort(key === "cpu" ? "" : key)}
        search={t("nodes.processes.search")}
        text={text}
        onText={setText}
      />
      {rows.length === 0 ? (
        <div className="hx-panel-body">
          <StateBlock title={t("nodes.processes.noMatch")} />
        </div>
      ) : (
        <div className="hx-table-wrap">
          <Table className="hx-table hx-cards-sm">
            <Table.Header>
              <Table.Row>
                <Table.Head>{t("nodes.processes.col.process")}</Table.Head>
                <Table.Head>{t("nodes.processes.col.cpu")}</Table.Head>
                <Table.Head>{t("nodes.processes.col.memory")}</Table.Head>
                <Table.Head>{t("nodes.processes.col.user")}</Table.Head>
                <Table.Head>
                  <span className="hx-visually-hidden">{t("nodes.system.col.actions")}</span>
                </Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {drawn.shown.map((p) => {
                const user = userOf(p);
                const lock = processLock(p);
                const actions: MenuAction[] = VERBS.map((verb) => ({
                  key: verb,
                  label: t(`nodes.processes.verb.${verb}`),
                  danger: verb !== "priority",
                  locked: block.why ?? (lock && t(`nodes.processes.why.${lock}`)),
                  disabled: block.pending,
                  onSelect: () => onOpen(p, verb),
                }));
                return (
                  <Table.Row key={`${p.process.pid}:${p.process.startTicks}`}>
                    <Table.Cell>
                      <span className="hx-admin-name">
                        <UntrustedName value={p.name} />
                      </span>
                      <div className="hx-sub">
                        PID {p.process.pid}
                        {p.startedAt && <> · {t("nodes.processes.since", { time: at(p.startedAt) })}</>}
                        {p.nice !== 0 && <> · {t("nodes.processes.nice", { nice: p.nice })}</>}
                      </div>
                      {p.unit && (
                        <div className="hx-sub">
                          <UntrustedName value={p.unit} />
                        </div>
                      )}
                      {p.containerId && (
                        <div className="hx-sub">
                          {t("nodes.processes.container", { id: p.containerId.slice(0, 12) })}
                        </div>
                      )}
                    </Table.Cell>
                    <Table.Cell data-label={t("nodes.processes.col.cpu")} className="hx-mono hx-admin-figure">
                      {percent(p.cpuPercent) ?? t("nodes.processes.notYet")}
                    </Table.Cell>
                    <Table.Cell data-label={t("nodes.processes.col.memory")} className="hx-mono hx-admin-figure">
                      {bytes(p.memoryBytes)}
                    </Table.Cell>
                    <Table.Cell data-label={t("nodes.processes.col.user")} className="hx-admin-user">
                      {user === null ? t("nodes.admin.unknown") : <UntrustedName value={user} />}
                    </Table.Cell>
                    <Table.Cell className="hx-acts">
                      <ActionMenu
                        label={t("nodes.moreFor", { name: `${p.name} (PID ${p.process.pid})` })}
                        actions={actions}
                      />
                    </Table.Cell>
                  </Table.Row>
                );
              })}
            </Table.Body>
          </Table>
        </div>
      )}
      <ListEnd notes={notes} more={drawn.more} />
    </section>
  );
}

function ProcessDialog({
  node,
  process: p,
  verb,
  initialPlan,
  onInstead,
  onClose,
}: {
  node: Node;
  /** Left out for a plan from the approvals list, which says itself what it is about. */
  process?: Process;
  verb: ProcessVerb;
  initialPlan?: Plan;
  /** Opens the dialog for another verb; a plan somebody else sent has no other. */
  onInstead?: (verb: ProcessVerb) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [nice, setNice] = useState(String(p?.nice ?? 0));
  const value = Number(nice);
  const valid = /^-?\d{1,2}$/.test(nice.trim()) && value >= -20 && value <= 19;
  const params = (initialPlan?.params ?? {}) as { pid?: number };
  const before = initialPlan?.changes?.[0]?.before;
  const pid = p?.process.pid ?? params.pid;
  const program = p?.name ?? (verb !== "priority" && typeof before === "string" ? before : null);
  const name = program ? `${program} (PID ${pid})` : `PID ${pid}`;
  return (
    <PlanDialog
      title={t(`nodes.processes.confirm.${verb}`, { name })}
      confirm={t(`nodes.processes.verb.${verb}`)}
      verb={verb}
      words="nodes.processes.check"
      danger={verb !== "priority"}
      form={
        verb === "priority" && !initialPlan
          ? {
              ready: valid && value !== p!.nice,
              dirty: nice !== String(p!.nice),
              body: (
                <Input
                  label={t("nodes.processes.priority.label")}
                  description={t("nodes.processes.priority.hint", { now: p!.nice })}
                  type="number"
                  min={-20}
                  max={19}
                  step={1}
                  value={nice}
                  error={valid ? undefined : t("nodes.processes.priority.range")}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNice(e.target.value)}
                />
              ),
            }
          : undefined
      }
      make={() =>
        adminApi.planProcess(
          node.id,
          verb === "priority" ? { ...p!.process, verb, nice: value } : { ...p!.process, verb },
        )
      }
      facts={(pl) => {
        const c = pl.changes?.[0];
        const services = (pl.affected ?? []).map((a) => a.name);
        return {
          changes: t(`nodes.processes.effect.${verb}`, {
            name,
            from: shown(c?.before),
            to: shown(c?.after),
          }),
          interrupts: (
            <>
              {t(`nodes.processes.interrupt.${verb}`)}
              {services.map((s) => (
                <div key={s}>
                  {t("nodes.processes.ofService")} <UntrustedName value={s} />
                </div>
              ))}
            </>
          ),
          untouched: t("nodes.processes.untouched"),
          undo: t(`nodes.processes.undo.${verb}`, { from: shown(c?.before) }),
        };
      }}
      safer={
        verb === "kill" && onInstead
          ? { label: t("nodes.processes.askFirst"), onSelect: () => onInstead("terminate") }
          : undefined
      }
      sentNote={verb === "terminate" ? t("nodes.processes.mayStay") : undefined}
      refresh={adminKeys.processes(node.id)}
      initialPlan={initialPlan}
      onClose={onClose}
    />
  );
}
