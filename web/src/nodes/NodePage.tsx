import { Table } from "@cloudflare/kumo/components/table";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, NavLink, useParams, useSearchParams } from "react-router";
import { isApiError } from "../auth/api";
import { Notice } from "../auth/parts";
import { Crumbs } from "../components/Crumbs";
import { StatusLabel, type StatusTone } from "../components/StatusLabel";
import { PurposeBadge } from "../components/Purpose";
import { purposeOf } from "../lib/purpose";
import { PageHead } from "../shell/PageShell";
import { FailureDetail, PageSkeleton, StaleNote, StateBlock } from "../shell/PageStates";
import { useDocumentTitle } from "../shell/useDocumentTitle";
import { jobKeys, jobsApi } from "../jobs/api";
import { useCanReadJobs } from "../jobs/hooks";
import { stateLabel, stateTone } from "../jobs/model";
import { POWER_PLAN_PARAM, jobHref } from "../jobs/paths";
import { NODE_STATE, nodeKeys, nodesApi, powerApi, type Node, type NodeControl, type PowerMode } from "./api";
import { PowerDialog } from "./PowerDialog";
import { REFRESH_MS, useCanWriteNodes } from "./hooks";
import { NodeActionDialog } from "./NodeActions";
import { HostOverview } from "./monitor/HostOverview";
import { NodeDisks } from "./storage/NodeDisks";
import { NodeSystem } from "./system/NodeSystem";
import { HostPackages } from "../packages/HostPackages";
import { Accounts } from "./admin/Accounts";
import { Processes } from "./admin/Processes";
import "../account/account.css";
import { NODES_PATH, nodeHref } from "./paths";
import {
  CertificatePill,
  Field,
  HostStatusLabel,
  LastContact,
  NodeActionsMenu,
  NodeError,
  PendingSync,
  WriteButton,
} from "./parts";
import { at, availableActions, hostStatusNote, type NodeAction } from "./status";
import "./nodes.css";
import { UntrustedName } from "../components/UntrustedText";

/**
 * One host: the 概況 tab with facts, hardware and trends (ticket 020.4) and the 設定 tab with what Core
 * knows about it and the actions it allows (ticket 125), the 磁碟 tab with its storage (ticket 030.2) and the
 * 系統 tab with its services (ticket 022.4). The other workspace tabs of the board (containers,
 * files, logs, terminal, change ledger) belong to later tickets and appear with them.
 */
export function NodePage() {
  const { t } = useTranslation();
  const { id = "", "*": tab = "" } = useParams();
  const q = useQuery({
    queryKey: nodeKeys.one(id),
    queryFn: () => nodesApi.get(id),
    refetchInterval: REFRESH_MS,
  });
  const n = q.data?.node;
  useDocumentTitle(n ? n.name || n.hostname || n.id : t("nodes.title"));
  const crumbs = (
    <Crumbs
      label={t("nodes.breadcrumb")}
      to={NODES_PATH}
      parent={t("nodes.title")}
      here={n && <UntrustedName value={n.name || n.hostname || n.id} />}
    />
  );
  if (q.isError && !n) {
    return (
      <>
        {crumbs}
        <StateBlock
          heading
          title={isApiError(q.error, "NOT_FOUND") ? t("nodes.detail.notFound", { id }) : t("nodes.detail.loadFailed")}
          detail={
            isApiError(q.error, "NOT_FOUND") ? undefined : (
              <FailureDetail
                error={q.error}
                impact={t("nodes.detailFailedImpact")}
                onRetry={() => void q.refetch()}
                retrying={q.isFetching}
              />
            )
          }
          actions={
            <Link to={NODES_PATH} className="hx-btn-link">
              {t("nodes.detail.backToList")}
            </Link>
          }
        />
      </>
    );
  }
  if (!n) return <PageSkeleton delayMs={400} />;
  return (
    <>
      {crumbs}
      {q.isError && (
        <StaleNote readAt={q.dataUpdatedAt} error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />
      )}
      <NodeDetail node={n} control={q.data?.control} tab={tab} />
    </>
  );
}

/** Board E-Host tab order; containers, files, terminal and network come with their own tickets. */
const TABS = [
  { key: "overview", path: "" },
  { key: "system", path: "system" },
  { key: "disks", path: "disks" },
  { key: "settings", path: "settings" },
] as const;

/**
 * Opens the review of a restart or power-off plan named in the URL (from 活動 › 待批准). A plan for another
 * host, of another kind, or one that is no longer waiting is said so instead of being shown as this host's.
 */
function PowerPlanReview({ node }: { node: Node }) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const planId = params.get(POWER_PLAN_PARAM);
  const plan = useQuery({
    queryKey: ["change-plans", planId],
    queryFn: () => powerApi.getPlan(planId!),
    enabled: !!planId,
    retry: false,
  });
  if (!planId) return null;
  const close = () => {
    const next = new URLSearchParams(params);
    next.delete(POWER_PLAN_PARAM);
    setParams(next, { replace: true });
  };
  if (plan.isPending) return null;
  const pl = plan.data?.plan;
  const p = (pl?.params ?? {}) as { nodeId?: string; mode?: string };
  const open = pl && pl.kind === "host.power" && p.nodeId === node.id && (p.mode === "reboot" || p.mode === "poweroff");
  if (!open || (pl.state !== "awaiting_approval" && pl.state !== "approved")) {
    return <Notice tone="warn">{t("nodes.power.planGone")}</Notice>;
  }
  return <PowerDialog node={node} mode={p.mode as PowerMode} initialPlan={pl} onClose={close} />;
}

function NodeDetail({ node: n, control, tab }: { node: Node; control?: NodeControl; tab: string }) {
  const { t } = useTranslation();
  const canWrite = useCanWriteNodes(n.id);
  const [open, setOpen] = useState<NodeAction | null>(null);
  const name = n.name || n.hostname || n.id;
  const note = hostStatusNote(n, t);
  const actions = availableActions(n);
  return (
    <>
      <PageHead
        title={name}
        badge={purposeOf(n.purpose) ? <PurposeBadge level={n.purpose} /> : undefined}
        actions={<NodeActionsMenu name={name} actions={actions} allowed={canWrite} node={n} onAction={setOpen} />}
      />
      <div className="hx-node-status">
        <HostStatusLabel node={n} />
        {note && <span className="hx-note">{note}</span>}
        <span className="hx-note">
          {t("nodes.detail.lastContact")} <LastContact node={n} />
        </span>
      </div>
      {n.state === NODE_STATE.removed && n.removal && (
        <Notice tone="info">
          {t("nodes.detail.removed", {
            mode: t(`nodes.remove.mode.${n.removal.mode}`),
            time: at(n.removal.at),
            by: n.removal.by,
          })}
        </Notice>
      )}
      {n.state === NODE_STATE.conflict && (
        <Notice tone="danger">{t("nodes.detail.conflict", { time: at(n.conflictAt) })}</Notice>
      )}
      <nav className="hx-tabs" aria-label={t("nodes.monitor.tabs.label")}>
        {TABS.map((x) => (
          <NavLink key={x.key} to={x.path ? `${nodeHref(n.id)}/${x.path}` : nodeHref(n.id)} end={x.path !== "system"}>
            {t(`nodes.monitor.tabs.${x.key}`)}
          </NavLink>
        ))}
      </nav>
      {tab === "" ? (
        <HostOverview node={n} />
      ) : tab === "disks" ? (
        <NodeDisks node={n} />
      ) : tab in SYSTEM_VIEWS ? (
        <SystemTab node={n} view={tab as keyof typeof SYSTEM_VIEWS} />
      ) : tab === "settings" ? (
        <SettingsTab node={n} control={control} canWrite={canWrite} />
      ) : (
        <StateBlock title={t("nodes.monitor.tabs.notFound")} />
      )}
      {open && <NodeActionDialog node={n} action={open} onClose={() => setOpen(null)} />}
      <PowerPlanReview node={n} />
    </>
  );
}

const SYSTEM_VIEWS = {
  system: NodeSystem,
  "system/packages": HostPackages,
  "system/processes": Processes,
  "system/accounts": Accounts,
};

/** The 系統 tab's own menu (board E-HostSystem). The board's other entries come with their own tickets. */
function SystemTab({ node: n, view }: { node: Node; view: keyof typeof SYSTEM_VIEWS }) {
  const { t } = useTranslation();
  const base = `${nodeHref(n.id)}/system`;
  const View = SYSTEM_VIEWS[view];
  return (
    <div className="hx-settings">
      <nav className="hx-settings-menu hx-scroll" aria-label={t("packages.systemMenu")}>
        <NavLink to={base} end>
          {t("nodes.system.title")}
        </NavLink>
        <NavLink to={`${base}/packages`}>{t("packages.title")}</NavLink>
        <NavLink to={`${base}/processes`}>{t("nodes.processes.title")}</NavLink>
        <NavLink to={`${base}/accounts`}>{t("nodes.accounts.title")}</NavLink>
      </nav>
      <div className="hx-settings-body">
        <View node={n} />
      </div>
    </div>
  );
}

function SettingsTab({
  node: n,
  control,
  canWrite,
}: {
  node: Node;
  control?: NodeControl;
  canWrite: boolean | undefined;
}) {
  return (
    <div className="hx-node-grid">
      <IdentityPanel node={n} />
      <ConnectionPanel node={n} control={control} />
      <CertificatePanel node={n} />
      <MaintenancePanel node={n} canWrite={canWrite} />
      <PowerPanel node={n} />
      {n.revocation && <RevocationPanel node={n} />}
      <ComponentsPanel node={n} />
    </div>
  );
}

function Panel({
  id,
  title,
  children,
  extra,
}: {
  id: string;
  title: string;
  children: React.ReactNode;
  extra?: React.ReactNode;
}) {
  return (
    <section className="hx-panel" aria-labelledby={id}>
      <div className="hx-panel-head">
        <h2 id={id}>{title}</h2>
        {extra}
      </div>
      <div className="hx-panel-body">{children}</div>
    </section>
  );
}

function IdentityPanel({ node: n }: { node: Node }) {
  const { t } = useTranslation();
  return (
    <Panel id="hx-node-identity" title={t("nodes.detail.identity")}>
      <dl className="hx-fields">
        <Field label={t("nodes.fields.hostname")} mono>
          {n.hostname || "—"}
        </Field>
        <Field label={t("nodes.fields.os")}>{[n.os, n.arch].filter(Boolean).join(" · ") || "—"}</Field>
        <Field label={t("nodes.fields.group")}>{n.group || "—"}</Field>
        <Field label={t("nodes.fields.tags")}>{(n.tags ?? []).join(t("nodes.listSeparator")) || "—"}</Field>
        <Field label={t("nodes.fields.machineId")} mono>
          {n.machineId || "—"}
        </Field>
        <Field label={t("nodes.fields.fingerprint")} mono>
          {n.fingerprint}
        </Field>
        <Field label={t("nodes.fields.id")} mono>
          {n.id}
        </Field>
        <Field label={t("nodes.fields.createdAt")}>{at(n.createdAt)}</Field>
      </dl>
    </Panel>
  );
}

/** Which pill says where the host stands against this server's control generation (decision 0040). */
const CONTROL_TONE: Record<string, StatusTone> = { confirmed: "ok", pending: "info", refused: "danger" };

function ConnectionPanel({ node: n, control }: { node: Node; control?: NodeControl }) {
  const { t } = useTranslation();
  const c = n.connection;
  return (
    <Panel id="hx-node-connection" title={t("nodes.detail.connection")}>
      <dl className="hx-fields">
        <Field label={t("nodes.col.status")}>
          <HostStatusLabel node={n} />
        </Field>
        <Field label={t("nodes.col.lastContact")}>{at(c.lastContactAt) ?? t("nodes.noContact")}</Field>
        <Field label={t("nodes.detail.connectedAt")}>{at(c.connectedAt) ?? "—"}</Field>
        <Field label={t("nodes.detail.remoteAddr")} mono>
          {c.remoteAddr || "—"}
        </Field>
        <Field label={t("nodes.detail.clockSkew")}>
          {c.clockSkewSeconds == null ? (
            "—"
          ) : c.clockSkewWarning ? (
            <StatusLabel tone="warn">{t("nodes.detail.skew", { count: c.clockSkewSeconds })}</StatusLabel>
          ) : (
            t("nodes.detail.skew", { count: c.clockSkewSeconds })
          )}
        </Field>
        <Field label={t("nodes.col.pending")}>
          <PendingSync node={n} />
        </Field>
        {control && CONTROL_TONE[control.state ?? ""] && (
          <Field label={t("nodes.control.label")}>
            <StatusLabel tone={CONTROL_TONE[control.state ?? ""]!}>{t(`nodes.control.${control.state}`)}</StatusLabel>
            <span className="hx-note">
              {t(`nodes.control.${control.state}Detail`, { when: at(control.refusedAt) ?? "" })}
            </span>
          </Field>
        )}
      </dl>
    </Panel>
  );
}

function CertificatePanel({ node: n }: { node: Node }) {
  const { t } = useTranslation();
  const c = n.certificate;
  const r = c.rotation;
  return (
    <Panel id="hx-node-cert" title={t("nodes.detail.certificate")} extra={<CertificatePill node={n} />}>
      <dl className="hx-fields">
        <Field label={t("nodes.detail.serial")} mono>
          {c.serial}
        </Field>
        <Field label={t("nodes.detail.notAfter")}>
          {t("nodes.detail.notAfterValue", { date: at(c.notAfter), count: c.expiresInDays })}
        </Field>
        {r && (
          <>
            <Field label={t("nodes.detail.newSerial")} mono>
              {r.newSerial}
            </Field>
            <Field label={t("nodes.detail.rotationRequested")}>{at(r.requestedAt)}</Field>
            <Field label={t("nodes.detail.rotationDelivered")}>{at(r.deliveredAt) ?? t("nodes.detail.notYet")}</Field>
          </>
        )}
      </dl>
      {r && !r.error && <p className="hx-note">{t("nodes.detail.rotationBoth")}</p>}
      {r?.error && <Notice tone="danger">{t("nodes.detail.rotationError", { error: r.error })}</Notice>}
    </Panel>
  );
}

const RECHECK_TONE: Record<string, StatusTone> = {
  pending: "warn",
  checking: "run",
  passed: "ok",
  failed: "danger",
  inconclusive: "warn",
};

/**
 * The last restart or power-off asked of this host through the platform, and how it ended. Read from the job
 * list, so it is shown to accounts that may read jobs; the others get no panel, not an empty one.
 */
function PowerPanel({ node: n }: { node: Node }) {
  const { t } = useTranslation();
  const allowed = useCanReadJobs();
  const last = useQuery({
    queryKey: jobKeys.list({ kind: "host.power", node: n.fingerprint }),
    queryFn: ({ signal }) => jobsApi.page({ kind: "host.power", node: n.fingerprint }, undefined, signal),
    enabled: allowed === true,
    refetchInterval: REFRESH_MS,
  });
  if (allowed !== true || last.isPending || last.error) return null;
  const job = last.data.items[0];
  if (!job) {
    return (
      <Panel id="hx-node-power" title={t("nodes.power.panel")}>
        <p className="hx-note">{t("nodes.power.never")}</p>
      </Panel>
    );
  }
  const mode = (job.params as { mode?: string } | null)?.mode;
  return (
    <Panel
      id="hx-node-power"
      title={t("nodes.power.panel")}
      extra={<StatusLabel tone={stateTone(job.state)}>{stateLabel(job.state, t)}</StatusLabel>}
    >
      <dl className="hx-fields">
        <Field label={t("nodes.power.last")}>
          {t(`nodes.power.verb.${mode}`, { defaultValue: t("nodes.power.unknownMode") })}
        </Field>
        <Field label={t("nodes.power.askedAt")}>{at(job.createdAt)}</Field>
        {job.finishedAt && <Field label={t("nodes.power.endedAt")}>{at(job.finishedAt)}</Field>}
      </dl>
      <p>
        <Link className="hx-text-link" to={jobHref(job.id)}>
          {t("nodes.power.seeJob")}
        </Link>
      </p>
    </Panel>
  );
}

function MaintenancePanel({ node: n, canWrite }: { node: Node; canWrite: boolean | undefined }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const m = n.maintenance;
  const r = m.recheck;
  const recheck = useMutation({
    mutationFn: () => nodesApi.recheck(n.id),
    onSuccess: (res) => {
      client.setQueryData(nodeKeys.one(n.id), res);
      void client.invalidateQueries({ queryKey: nodeKeys.all });
    },
  });
  if (!m.enabled && !m.endedAt && !r) {
    return (
      <Panel id="hx-node-maint" title={t("nodes.detail.maintenance")}>
        <p className="hx-note">{t("nodes.detail.notInMaintenance")}</p>
      </Panel>
    );
  }
  return (
    <Panel
      id="hx-node-maint"
      title={t("nodes.detail.maintenance")}
      extra={m.enabled ? <StatusLabel tone="info">{t("nodes.status.maintenance")}</StatusLabel> : undefined}
    >
      <dl className="hx-fields">
        {m.enabled && <Field label={t("nodes.detail.since")}>{at(m.since)}</Field>}
        {m.reason && <Field label={t("nodes.maintenance.reason")}>{m.reason}</Field>}
        {m.endedAt && <Field label={t("nodes.detail.endedAt")}>{at(m.endedAt)}</Field>}
        {m.checkedAt && <Field label={t("nodes.detail.reconnectedAt")}>{at(m.checkedAt)}</Field>}
        {r && (
          <Field label={t("nodes.detail.recheck")}>
            <StatusLabel tone={RECHECK_TONE[r.state] ?? "warn"}>
              {t(`nodes.recheck.${r.state}`, { defaultValue: r.state })}
            </StatusLabel>
          </Field>
        )}
        {r?.finishedAt && <Field label={t("nodes.detail.recheckFinished")}>{at(r.finishedAt)}</Field>}
        {r && r.state !== "pending" && r.state !== "checking" && (
          <Field label={t("nodes.detail.identityMatches")}>
            {r.identityMatches ? t("nodes.detail.yes") : t("nodes.detail.no")}
          </Field>
        )}
      </dl>
      {r?.detail && (
        <pre className="hx-raw-pre" translate="no">
          {r.detail}
        </pre>
      )}
      {r?.health != null && <HealthValues health={r.health as Record<string, unknown>} />}
      {r && (r.state === "failed" || r.state === "inconclusive") && n.state === NODE_STATE.active && (
        <>
          <NodeError error={recheck.error} />
          <WriteButton
            allowed={canWrite}
            variant="secondary"
            onClick={() => recheck.mutate()}
            disabled={recheck.isPending}
          >
            {t("nodes.detail.recheckAgain")}
          </WriteButton>
        </>
      )}
    </Panel>
  );
}

/** The host values the re-check read, as the agent reported them; unreadable ones stay "—". */
function HealthValues({ health }: { health: Record<string, unknown> }) {
  const { t } = useTranslation();
  const entries = Object.entries(health);
  if (entries.length === 0) return null;
  return (
    <details className="hx-raw-details">
      <summary className="hx-raw-details-summary">{t("nodes.detail.healthValues")}</summary>
      <pre className="hx-raw-pre" translate="no">
        {JSON.stringify(health, null, 2)}
      </pre>
    </details>
  );
}

function RevocationPanel({ node: n }: { node: Node }) {
  const { t } = useTranslation();
  const r = n.revocation!;
  return (
    <Panel id="hx-node-revocation" title={t("nodes.detail.revocation")}>
      <dl className="hx-fields">
        <Field label={t("nodes.detail.revokedAt")}>{at(r.requestedAt)}</Field>
        <Field label={t("nodes.detail.revokedBy")}>{r.by || "—"}</Field>
        <Field label={t("nodes.revoke.reason")}>{r.reason || "—"}</Field>
        <Field label={t("nodes.detail.sessionClosed")}>{at(r.sessionClosedAt) ?? t("nodes.detail.noSession")}</Field>
        <Field label={t("nodes.detail.agentNotified")}>
          {r.pending ? (
            <StatusLabel tone="warn">{t("nodes.detail.revocationPending")}</StatusLabel>
          ) : (
            (at(r.agentNotifiedAt) ?? "—")
          )}
        </Field>
        {r.propagationSeconds != null && (
          <Field label={t("nodes.detail.propagation")}>
            {t("nodes.detail.seconds", { count: r.propagationSeconds })}
          </Field>
        )}
      </dl>
    </Panel>
  );
}

function ComponentsPanel({ node: n }: { node: Node }) {
  const { t } = useTranslation();
  const list = n.components ?? [];
  return (
    <section className="hx-panel hx-node-wide" aria-labelledby="hx-node-components">
      <div className="hx-panel-head">
        <h2 id="hx-node-components">{t("nodes.detail.components")}</h2>
      </div>
      {list.length === 0 ? (
        <div className="hx-panel-body">
          <p className="hx-note">{t("nodes.detail.noComponents")}</p>
        </div>
      ) : (
        <div className="hx-table-wrap">
          <Table className="hx-table">
            <Table.Header>
              <Table.Row>
                <Table.Head>{t("nodes.detail.component")}</Table.Head>
                <Table.Head>{t("nodes.detail.version")}</Table.Head>
                <Table.Head>{t("nodes.col.status")}</Table.Head>
                <Table.Head>{t("nodes.detail.source")}</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {list.map((c) => (
                <Table.Row key={`${c.kind}:${c.name}`}>
                  <Table.Cell>
                    <div className="hx-name">{t(`nodes.component.${c.kind}`, { defaultValue: c.name })}</div>
                    <div className="hx-sub hx-mono">
                      <UntrustedName value={c.name} />
                    </div>
                  </Table.Cell>
                  <Table.Cell className="hx-mono">{c.version || "—"}</Table.Cell>
                  <Table.Cell>{t(`nodes.componentState.${c.state}`, { defaultValue: c.state })}</Table.Cell>
                  <Table.Cell className="hx-sub">
                    {t(`nodes.componentSource.${c.source}`, { defaultValue: c.source })}
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </div>
      )}
    </section>
  );
}
