import { Button } from "@cloudflare/kumo/components/button";
import { Input } from "@cloudflare/kumo/components/input";
import { Table } from "@cloudflare/kumo/components/table";
import { MagnifyingGlassIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router";
import { Notice } from "../auth/parts";
import { ActionMenu, type MenuAction } from "../components/ActionMenu";
import { StatusLabel } from "../components/StatusLabel";
import { UntrustedName } from "../components/UntrustedText";
import { AWAITING, PACKAGE_KIND, PACKAGE_PLAN_PARAM, SOURCE_KIND } from "../jobs/paths";
import { useShownRows } from "../lists/useShownRows";
import { powerApi, type Node } from "../nodes/api";
import { usePermission } from "../nodes/hooks";
import { ReadFailed } from "../nodes/system/parts";
import { LoadFailure, PageSkeleton, StateBlock } from "../shell/PageStates";
import { packageKeys, packagesApi, type Change, type PackageSource, type PackageUpdate, type ReadFailure } from "./api";
import { ChangeDialog } from "./ChangeDialog";
import { HOST_READ, useChangeBlock, useHostUpdates } from "./hooks";
import { nodeName, trustOf, validQuery } from "./model";
import { ListsAge, Reboot, UpdateKind } from "./parts";
import { AddSourceDialog, SourcePlanDialog } from "./SourceDialogs";
import "./packages.css";

const VIEWS = ["packages", "sources"] as const;

/** 系統 › 套件 of one host (board E-HostSystem): what can be updated, search to install or remove, and the sources. */
export function HostPackages({ node }: { node: Node }) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const canRead = usePermission(HOST_READ)(node.id);
  const view = params.get("view") === "sources" ? "sources" : "packages";
  if (canRead === false) return <StateBlock title={t("packages.needRead")} />;
  return (
    <>
      <PlanReview node={node} />
      <div className="hx-chips hx-pkg-chips" role="group" aria-label={t("packages.title")}>
        {VIEWS.map((v) => (
          <button
            key={v}
            type="button"
            className="hx-chip"
            aria-pressed={view === v}
            onClick={() => setParams(v === "sources" ? { view: v } : {}, { replace: true })}
          >
            {t(`packages.view.${v}`)}
          </button>
        ))}
      </div>
      {canRead === undefined ? (
        <PageSkeleton delayMs={400} />
      ) : view === "sources" ? (
        <Sources node={node} />
      ) : (
        <Packages node={node} />
      )}
    </>
  );
}

interface Read<T> {
  data?: { report: T | null; error: ReadFailure | null };
  isError: boolean;
  error: unknown;
  isFetching: boolean;
  refetch: () => unknown;
}

/** The host's answer, or why there is none. */
function Answer<T>({ read, children }: { read: Read<T>; children: (report: T) => React.ReactNode }) {
  const { t } = useTranslation();
  if (read.isError && !read.data)
    return (
      <LoadFailure
        title={t("packages.loadFailed")}
        error={read.error}
        onRetry={() => void read.refetch()}
        retrying={read.isFetching}
      />
    );
  if (!read.data) return <PageSkeleton delayMs={400} />;
  if (!read.data.report)
    return (
      <>
        {read.data.error && <ReadFailed failure={read.data.error} />}
        <div>
          <Button variant="secondary" onClick={() => void read.refetch()} loading={read.isFetching}>
            {t("nodes.system.retry")}
          </Button>
        </div>
      </>
    );
  return <>{children(read.data.report)}</>;
}

interface Asked {
  title: string;
  confirm: string;
  change: Change;
}

function Packages({ node }: { node: Node }) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const [typed, setTyped] = useState(q);
  const [asked, setAsked] = useState<Asked | null>(null);
  const block = useChangeBlock()(node);
  const text = typed.trim().replace(/\s+/g, " ");
  const usable = validQuery(text);
  // The host's package manager runs for every search, so it waits until the typing stops.
  useEffect(() => {
    const next = usable ? text : "";
    if (next === q) return;
    const timer = setTimeout(() => setParams(next ? { q: next } : {}, { replace: true }), 400);
    return () => clearTimeout(timer);
  }, [text, usable, q, setParams]);
  const updates = useHostUpdates(node, true);
  const found = useQuery({
    queryKey: packageKeys.search(node.id, q),
    queryFn: ({ signal }) => packagesApi.search(node.id, q, signal),
    enabled: validQuery(q),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
  const newer = new Map((updates.data?.report?.updates ?? []).map((u) => [u.name, u]));
  const ask = (op: "install" | "upgrade" | "remove", name: string) =>
    setAsked({
      title: t(`packages.confirm.${op === "upgrade" ? "update" : op}`, { name }),
      confirm: t(`packages.verb.${op === "upgrade" ? "update" : op}`),
      change: { op, names: [name] },
    });
  const menu = (name: string, installed: boolean, update: boolean) => {
    const lock = { locked: block.why, disabled: block.pending };
    const actions: MenuAction[] = [];
    if (!installed)
      actions.push({
        key: "install",
        label: t("packages.verb.install"),
        ...lock,
        onSelect: () => ask("install", name),
      });
    if (update)
      actions.push({ key: "update", label: t("packages.verb.update"), ...lock, onSelect: () => ask("upgrade", name) });
    if (installed)
      actions.push({
        key: "remove",
        label: t("packages.verb.remove"),
        danger: true,
        ...lock,
        onSelect: () => ask("remove", name),
      });
    return <ActionMenu label={t("nodes.moreFor", { name })} actions={actions} />;
  };
  const all = updates.data?.report?.updates ?? [];
  return (
    <section className="hx-panel" aria-labelledby="hx-packages-title">
      <div className="hx-panel-head">
        <h2 id="hx-packages-title">{t(q ? "packages.found" : "packages.canUpdate")}</h2>
        {!q && all.length > 0 && (
          <div className="hx-panel-actions">
            <Button
              variant="secondary"
              disabled={!!block.why || block.pending}
              title={block.why ?? undefined}
              onClick={() =>
                setAsked({
                  title: t("packages.confirm.all", { host: nodeName(node) }),
                  confirm: t("packages.verb.update"),
                  change: { op: "upgrade_all" },
                })
              }
            >
              {t("packages.verb.all")}
            </Button>
          </div>
        )}
      </div>
      <div className="hx-filters">
        <div className="hx-filter-search">
          <Input
            label={t("packages.search")}
            value={typed}
            spellCheck={false}
            autoCapitalize="off"
            maxLength={64}
            description={text && !usable ? t("packages.searchHint") : undefined}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => setTyped(e.target.value)}
          />
          <MagnifyingGlassIcon size={16} aria-hidden="true" className="hx-filter-search-icon" />
        </div>
      </div>
      {q ? (
        <Answer read={found as Read<NonNullable<NonNullable<typeof found.data>["report"]>>}>
          {(r) => (
            <PackageRows
              resetKey={q}
              empty={t("packages.noneFound", { q })}
              rows={(r.packages ?? []).map((p) => ({
                name: p.name,
                summary: p.summary,
                installed: p.installed,
                offered: p.candidate,
                update: newer.get(p.name),
              }))}
              menu={menu}
              note={r.more ? <span className="hx-note">{t("packages.moreFound")}</span> : null}
            />
          )}
        </Answer>
      ) : (
        <Answer read={updates as Read<NonNullable<NonNullable<typeof updates.data>["report"]>>}>
          {(r) => (
            <PackageRows
              resetKey=""
              empty={t("packages.nothingToUpdate")}
              rows={(r.updates ?? []).map((u) => ({
                name: u.name,
                installed: u.current,
                offered: u.candidate,
                update: u,
              }))}
              menu={menu}
              note={<ListsAge at={r.listsRefreshedAt} />}
            />
          )}
        </Answer>
      )}
      {asked && (
        <ChangeDialog
          title={asked.title}
          confirm={asked.confirm}
          danger={asked.change.op === "remove"}
          work={[{ node, now: asked.change }]}
          onClose={() => setAsked(null)}
        />
      )}
    </section>
  );
}

interface Row {
  name: string;
  summary?: string;
  installed: string | null;
  offered: string | null;
  update?: PackageUpdate;
}

function PackageRows({
  rows,
  resetKey,
  empty,
  menu,
  note,
}: {
  rows: Row[];
  resetKey: string;
  empty: string;
  menu: (name: string, installed: boolean, update: boolean) => React.ReactNode;
  note: React.ReactNode;
}) {
  const { t } = useTranslation();
  const drawn = useShownRows(rows, resetKey);
  return (
    <>
      {rows.length === 0 ? (
        <div className="hx-panel-body">
          <StateBlock title={empty} />
        </div>
      ) : (
        <div className="hx-table-wrap">
          <Table className="hx-table hx-cards-sm">
            <Table.Header>
              <Table.Row>
                <Table.Head>{t("packages.col.package")}</Table.Head>
                <Table.Head>{t("packages.col.version")}</Table.Head>
                <Table.Head>{t("packages.col.state")}</Table.Head>
                <Table.Head>
                  <span className="hx-visually-hidden">{t("nodes.system.col.actions")}</span>
                </Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {drawn.shown.map((p) => (
                <Table.Row key={p.name}>
                  <Table.Cell>
                    <span className="hx-pkg-name">
                      <UntrustedName value={p.name} />
                    </span>
                    {p.summary && (
                      <div className="hx-sub">
                        <UntrustedName value={p.summary} />
                      </div>
                    )}
                  </Table.Cell>
                  <Table.Cell data-label={t("packages.col.version")}>
                    <span className="hx-mono hx-pkg-version">
                      <UntrustedName value={p.installed ?? p.offered ?? "—"} />
                      {p.installed && p.update && (
                        <>
                          {" → "}
                          <UntrustedName value={p.update.candidate} />
                        </>
                      )}
                    </span>
                  </Table.Cell>
                  <Table.Cell data-label={t("packages.col.state")}>
                    {p.update ? (
                      <UpdateKind security={p.update.security} />
                    ) : (
                      <StatusLabel tone={p.installed ? "ok" : "off"}>
                        {t(p.installed ? "packages.installed" : "packages.notInstalled")}
                      </StatusLabel>
                    )}
                    {p.update?.reboot && <Reboot needed />}
                  </Table.Cell>
                  <Table.Cell className="hx-acts">{menu(p.name, !!p.installed, !!p.update)}</Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </div>
      )}
      <div className="hx-panel-note hx-list-foot">
        <div className="hx-list-foot-text">{note}</div>
        {drawn.more && (
          <div className="hx-list-foot-actions">
            <Button variant="secondary" onClick={drawn.more}>
              {t("lists.foot.more")}
            </Button>
          </div>
        )}
      </div>
    </>
  );
}

function Sources({ node }: { node: Node }) {
  const { t } = useTranslation();
  const block = useChangeBlock()(node);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<PackageSource | null>(null);
  const read = useQuery({
    queryKey: packageKeys.sources(node.id),
    queryFn: ({ signal }) => packagesApi.sources(node.id, signal),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
  const manager = read.data?.report?.manager;
  return (
    <section className="hx-panel" aria-labelledby="hx-sources-title">
      <div className="hx-panel-head">
        <h2 id="hx-sources-title">{t("packages.view.sources")}</h2>
        <div className="hx-panel-actions">
          <Button
            variant="secondary"
            disabled={!!block.why || block.pending || !manager}
            title={block.why ?? undefined}
            onClick={() => setAdding(true)}
          >
            {t("packages.source.add")}
          </Button>
        </div>
      </div>
      <Answer read={read as Read<NonNullable<NonNullable<typeof read.data>["report"]>>}>
        {(r) =>
          (r.sources ?? []).length === 0 ? (
            <div className="hx-panel-body">
              <StateBlock title={t("packages.source.none")} />
            </div>
          ) : (
            <div className="hx-table-wrap">
              <Table className="hx-table hx-cards-sm">
                <Table.Header>
                  <Table.Row>
                    <Table.Head>{t("packages.col.source")}</Table.Head>
                    <Table.Head>{t("packages.col.signature")}</Table.Head>
                    <Table.Head>
                      <span className="hx-visually-hidden">{t("nodes.system.col.actions")}</span>
                    </Table.Head>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {r.sources.map((s, i) => {
                    const trust = trustOf(s.trust);
                    return (
                      <Table.Row key={`${s.file}\n${s.name}\n${i}`}>
                        <Table.Cell>
                          <span className="hx-pkg-name">
                            <UntrustedName value={s.own?.name ?? s.name} />
                          </span>
                          <div className="hx-sub">
                            <UntrustedName value={s.url} />
                          </div>
                        </Table.Cell>
                        <Table.Cell data-label={t("packages.col.signature")}>
                          <StatusLabel tone={trust.tone}>{t(`packages.trust.${trust.key}`)}</StatusLabel>
                        </Table.Cell>
                        <Table.Cell className="hx-acts">
                          <ActionMenu
                            label={t("nodes.moreFor", { name: s.own?.name ?? s.name })}
                            actions={[
                              {
                                key: "remove",
                                label: t("packages.verb.remove"),
                                danger: true,
                                locked: block.why ?? (s.own ? null : t("packages.source.notOurs")),
                                disabled: block.pending,
                                onSelect: () => setRemoving(s),
                              },
                            ]}
                          />
                        </Table.Cell>
                      </Table.Row>
                    );
                  })}
                </Table.Body>
              </Table>
            </div>
          )
        }
      </Answer>
      {adding && manager && <AddSourceDialog node={node} apt={manager === "apt"} onClose={() => setAdding(false)} />}
      {removing?.own && <SourcePlanDialog node={node} remove={removing.own.name} onClose={() => setRemoving(null)} />}
    </section>
  );
}

/** Opens the review of a plan named in the URL (from 活動 › 待批准). One that no longer waits is said so. */
function PlanReview({ node }: { node: Node }) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const planId = params.get(PACKAGE_PLAN_PARAM);
  const q = useQuery({
    queryKey: ["change-plans", planId],
    queryFn: () => powerApi.getPlan(planId!),
    enabled: !!planId,
    retry: false,
    refetchOnWindowFocus: false,
  });
  if (!planId || q.isPending) return null;
  const close = () => setParams({}, { replace: true });
  const pl = q.data?.plan;
  const p = (pl?.params ?? {}) as { nodeId?: string; change?: Change };
  if (pl && p.nodeId === node.id && (pl.state === AWAITING || pl.state === "approved")) {
    if (pl.kind === SOURCE_KIND) return <SourcePlanDialog key={pl.id} node={node} initial={pl} onClose={close} />;
    if (pl.kind === PACKAGE_KIND && p.change)
      return (
        <ChangeDialog
          key={pl.id}
          title={t("packages.confirm.plan", { host: nodeName(node) })}
          confirm={t("packages.verb.run")}
          danger={p.change.op === "remove"}
          work={[]}
          initial={{ node, plan: pl }}
          onClose={close}
        />
      );
  }
  return <Notice tone="warn">{t("packages.planGone")}</Notice>;
}
