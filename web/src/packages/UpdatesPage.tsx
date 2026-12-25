import { Button } from "@cloudflare/kumo/components/button";
import { Table } from "@cloudflare/kumo/components/table";
import { ClockIcon } from "@phosphor-icons/react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router";
import { ActionMenu } from "../components/ActionMenu";
import { StatusLabel } from "../components/StatusLabel";
import { UntrustedName } from "../components/UntrustedText";
import { displayTimeZone } from "../lib/time";
import { useShownRows } from "../lists/useShownRows";
import { NODE_STATE, type Node } from "../nodes/api";
import { useNodeList, usePermission } from "../nodes/hooks";
import { nodeHref } from "../nodes/paths";
import { HOST_WRITE, hostStatus } from "../nodes/status";
import { ReadFailed } from "../nodes/system/parts";
import { PageHead } from "../shell/PageShell";
import { LoadFailure, PageSkeleton, StateBlock } from "../shell/PageStates";
import { useDocumentTitle } from "../shell/useDocumentTitle";
import { packageKeys, type ReadFailure, type Window } from "./api";
import { ChangeDialog, Names } from "./ChangeDialog";
import { HOST_READ, updatesQuery, useChangeBlock } from "./hooks";
import {
  advise,
  FILTERS,
  groupUpdates,
  matchesFilter,
  nodeName,
  windowText,
  type HostUpdates,
  type UpdateFilter,
  type UpdateGroup,
  type Work,
} from "./model";
import { Reboot, UpdateKind } from "./parts";
import { WindowDialog } from "./WindowDialog";
import "./packages.css";

interface Asked {
  title: string;
  confirm: string;
  work: Work[];
  held?: { node: Node; names: string[] }[];
}

/** 更新 (board E-Updates): what every host can update, the advice for security updates, and both ways to act. */
export function UpdatesPage() {
  const { t } = useTranslation();
  useDocumentTitle(t("nav.updates"));
  const client = useQueryClient();
  const list = useNodeList();
  const canRead = usePermission(HOST_READ);
  const canWrite = usePermission(HOST_WRITE);
  const block = useChangeBlock();
  const nodes = (list.data?.items ?? []).filter((n) => n.state === NODE_STATE.active);
  const readable = nodes.filter((n) => canRead(n.id));
  const online = readable.filter((n) => hostStatus(n).key === "online");
  const reads = useQueries({ queries: online.map((n) => updatesQuery(n.id)) });
  const [asked, setAsked] = useState<Asked | null>(null);
  const [windows, setWindows] = useState(false);

  const answered: HostUpdates[] = online.flatMap((node, i) => {
    const r = reads[i]?.data?.report;
    return r ? [{ node, updates: r.updates ?? [] }] : [];
  });
  const failed = online.flatMap((node, i): { node: Node; failure: ReadFailure | null }[] => {
    const r = reads[i];
    return r?.data?.error ? [{ node, failure: r.data.error }] : r?.isError ? [{ node, failure: null }] : [];
  });
  const waiting = reads.filter((r) => r.isPending).length;
  const busy = reads.some((r) => r.isFetching);
  const away = readable.filter((n) => !["online", "maintenance"].includes(hostStatus(n).key));
  const resting = readable.filter((n) => hostStatus(n).key === "maintenance");
  const groups = groupUpdates(answered);
  const windowNodes = readable.filter((n) => canWrite(n.id));

  const summary = [
    waiting > 0
      ? t("packages.page.reading", { count: waiting })
      : groups.length > 0
        ? t("packages.page.summary", {
            hosts: answered.filter((h) => h.updates.length > 0).length,
            count: groups.length,
          })
        : null,
    away.length > 0 ? t("packages.page.away", { hosts: away.map(nodeName).join(t("nodes.listSeparator")) }) : null,
    resting.length > 0
      ? t("packages.page.resting", { hosts: resting.map(nodeName).join(t("nodes.listSeparator")) })
      : null,
  ].filter(Boolean);

  const body = () => {
    if (list.isError && !list.data)
      return (
        <LoadFailure
          title={t("packages.page.hostsFailed")}
          error={list.error}
          onRetry={() => void list.refetch()}
          retrying={list.isFetching}
        />
      );
    if (!list.data || (nodes.length > 0 && canRead(nodes[0]!.id) === undefined)) return <PageSkeleton delayMs={400} />;
    if (nodes.length === 0) return <StateBlock title={t("packages.page.noHosts")} />;
    if (readable.length === 0) return <StateBlock title={t("packages.needRead")} />;
    if (answered.length === 0)
      return waiting > 0 ? (
        <PageSkeleton delayMs={400} />
      ) : online.length === 0 ? (
        <StateBlock title={t("packages.page.noneOnline")} />
      ) : null;
    if (groups.length === 0) return waiting > 0 ? null : <StateBlock title={t("packages.page.upToDate")} />;
    return (
      <>
        <Advice hosts={answered} block={block} onAsk={setAsked} onWindows={() => setWindows(true)} />
        <UpdateList hosts={answered} groups={groups} block={block} onAsk={setAsked} />
      </>
    );
  };

  return (
    <>
      <PageHead
        title={t("nav.updates")}
        actions={
          <>
            <Button
              variant="secondary"
              icon={ClockIcon}
              onClick={() => setWindows(true)}
              disabled={!windowNodes.length}
            >
              {t("packages.window.title")}
            </Button>
            <Button
              variant="secondary"
              title={t("packages.page.recheckHint")}
              onClick={() => void client.invalidateQueries({ queryKey: packageKeys.all })}
              disabled={online.length === 0}
              loading={busy}
            >
              {t("packages.page.recheck")}
            </Button>
          </>
        }
      />
      {summary.length > 0 && (
        <p className="hx-note hx-settings-lead" role="status">
          {summary.join("")}
        </p>
      )}
      {failed.map((f) => (
        <div key={f.node.id} className="hx-pkg-host-error">
          <strong>{nodeName(f.node)}</strong>
          {f.failure ? (
            <ReadFailed failure={f.failure} />
          ) : (
            <StatusLabel tone="danger">{t("packages.loadFailed")}</StatusLabel>
          )}
        </div>
      ))}
      {body()}
      {windows && <WindowDialog nodes={windowNodes} onClose={() => setWindows(false)} />}
      {asked && (
        <ChangeDialog
          title={asked.title}
          confirm={asked.confirm}
          work={asked.work}
          note={
            asked.held?.length ? (
              <p>
                {asked.held.map((h) => (
                  <span key={h.node.id}>
                    {t("packages.advice.heldBack", { host: nodeName(h.node) })} <Names names={h.names} />{" "}
                  </span>
                ))}
              </p>
            ) : undefined
          }
          onClose={() => setAsked(null)}
        />
      )}
    </>
  );
}

type Block = ReturnType<typeof useChangeBlock>;

/** The card on top: only for security updates, and only what the numbers below it say. */
function Advice({
  hosts,
  block,
  onAsk,
  onWindows,
}: {
  hosts: HostUpdates[];
  block: Block;
  onAsk: (a: Asked) => void;
  onWindows: () => void;
}) {
  const { t } = useTranslation();
  const secure = hosts
    .map((h) => ({ ...h, updates: h.updates.filter((u) => u.security) }))
    .filter((h) => h.updates.length > 0);
  const free = secure.filter((h) => !block(h.node).why);
  if (secure.length === 0) return null;
  const count = groupUpdates(secure).length;
  const reboot = secure.filter((h) => h.updates.some((u) => u.reboot));
  const advice = free.map((h) => ({ node: h.node, ...advise(h) }));
  const work = advice.flatMap((a) => (a.work ? [a.work] : []));
  const held = advice.filter((a) => a.held.length > 0).map((a) => ({ node: a.node, names: a.held }));
  const title = t("packages.advice.title", { count });
  const off = secure.every((h) => block(h.node).why) ? block(secure[0]!.node) : null;
  const pending = secure.some((h) => block(h.node).pending);
  const later = work.some((w) => w.later?.length);
  return (
    <section className="hx-pkg-advice" aria-labelledby="hx-pkg-advice">
      <StatusLabel tone="warn">
        <span className="hx-visually-hidden">{t("nodes.system.checkStatus.warning")}</span>
      </StatusLabel>
      <div className="hx-pkg-advice-text">
        <h2 id="hx-pkg-advice">{title}</h2>
        <p>
          {reboot.length > 0
            ? t("packages.advice.reboot", { hosts: reboot.map((h) => nodeName(h.node)).join(t("nodes.listSeparator")) })
            : t("packages.advice.noReboot")}
        </p>
        {(later || held.length > 0) && (
          <p>
            <b>{t("packages.advice.label")}</b>{" "}
            {later ? t("packages.advice.split") : t("packages.advice.splitNoWindow")}
          </p>
        )}
        {held.length > 0 && (
          <p>
            {t("packages.advice.noWindow", { hosts: held.map((h) => nodeName(h.node)).join(t("nodes.listSeparator")) })}{" "}
            <button type="button" className="hx-text-link hx-link-button" onClick={onWindows}>
              {t("packages.advice.setWindow")}
            </button>
          </p>
        )}
        {off?.why && <p className="hx-muted">{off.why}</p>}
      </div>
      <div className="hx-pkg-advice-acts">
        <Button
          variant="primary"
          disabled={pending || work.length === 0}
          onClick={() =>
            onAsk({
              title: t("packages.advice.confirmTitle", { count }),
              confirm: t("packages.advice.follow"),
              work,
              held,
            })
          }
        >
          {t("packages.advice.follow")}
        </Button>
        {reboot.length > 0 && (
          <Button
            variant="secondary"
            disabled={pending || free.length === 0}
            onClick={() =>
              onAsk({
                title: t("packages.advice.allTitle", { count }),
                confirm: t("packages.advice.all"),
                work: free.map((h) => ({ node: h.node, now: { op: "upgrade_security" } })),
              })
            }
          >
            {t("packages.advice.all")}
          </Button>
        )}
      </div>
    </section>
  );
}

function UpdateList({
  hosts,
  groups,
  block,
  onAsk,
}: {
  hosts: HostUpdates[];
  groups: UpdateGroup[];
  block: Block;
  onAsk: (a: Asked) => void;
}) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const askedFor = params.get("kind") as UpdateFilter | null;
  const filter = askedFor && FILTERS.includes(askedFor) ? askedFor : "all";
  const byHost = params.get("by") === "host";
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
  const rows = useMemo(() => groups.filter((g) => matchesFilter(g, filter)), [groups, filter]);
  return (
    <section className="hx-panel" aria-label={t("packages.page.list")}>
      <div className="hx-filters">
        <div className="hx-chips hx-pkg-chips" role="group" aria-label={t("packages.page.filterLabel")}>
          {FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              className="hx-chip"
              aria-pressed={filter === f}
              onClick={() => set("kind", f === "all" ? "" : f)}
            >
              {t(`packages.filter.${f}`)}{" "}
              <span className="hx-count">{groups.filter((g) => matchesFilter(g, f)).length}</span>
            </button>
          ))}
        </div>
        <div className="hx-chips hx-pkg-chips hx-pkg-by" role="group" aria-label={t("packages.page.byLabel")}>
          <button type="button" className="hx-chip" aria-pressed={!byHost} onClick={() => set("by", "")}>
            {t("packages.page.byPackage")}
          </button>
          <button type="button" className="hx-chip" aria-pressed={byHost} onClick={() => set("by", "host")}>
            {t("packages.page.byHost")}
          </button>
        </div>
      </div>
      {rows.length === 0 ? (
        <div className="hx-panel-body">
          <StateBlock title={t("packages.page.noMatch")} />
        </div>
      ) : byHost ? (
        <ByHost hosts={hosts} filter={filter} block={block} onAsk={onAsk} />
      ) : (
        <ByPackage rows={rows} filter={filter} block={block} onAsk={onAsk} />
      )}
    </section>
  );
}

function ByPackage({
  rows,
  filter,
  block,
  onAsk,
}: {
  rows: UpdateGroup[];
  filter: string;
  block: Block;
  onAsk: (a: Asked) => void;
}) {
  const { t } = useTranslation();
  const drawn = useShownRows(rows, filter);
  return (
    <>
      <div className="hx-table-wrap">
        <Table className="hx-table hx-cards-sm">
          <Table.Header>
            <Table.Row>
              <Table.Head>{t("packages.col.package")}</Table.Head>
              <Table.Head>{t("packages.col.kind")}</Table.Head>
              <Table.Head>{t("packages.col.hosts")}</Table.Head>
              <Table.Head>{t("packages.col.reboot")}</Table.Head>
              <Table.Head>
                <span className="hx-visually-hidden">{t("nodes.system.col.actions")}</span>
              </Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {drawn.shown.map((g) => {
              const free = g.nodes.filter((n) => !block(n).why);
              const why = free.length === 0 ? block(g.nodes[0]!).why : null;
              const windowed = free.filter((n) => n.maintenanceWindow);
              const pending = g.nodes.some((n) => block(n).pending);
              const ask = (later: boolean) =>
                onAsk({
                  title: t(later ? "packages.confirm.later" : "packages.confirm.update", { name: g.name }),
                  confirm: t(later ? "packages.verb.later" : "packages.verb.update"),
                  work: (later ? windowed : free).map((node) =>
                    later ? { node, later: [g.name] } : { node, now: { op: "upgrade", names: [g.name] } },
                  ),
                });
              return (
                <Table.Row key={g.key}>
                  <Table.Cell>
                    <span className="hx-pkg-name">
                      <UntrustedName value={g.name} />
                    </span>
                    <div className="hx-sub hx-mono">
                      <UntrustedName value={g.current ?? "?"} /> → <UntrustedName value={g.candidate} />
                    </div>
                  </Table.Cell>
                  <Table.Cell data-label={t("packages.col.kind")}>
                    <UpdateKind security={g.security} />
                  </Table.Cell>
                  <Table.Cell data-label={t("packages.col.hosts")}>
                    <span>
                      <Names names={g.nodes.map(nodeName)} max={3} />
                    </span>
                  </Table.Cell>
                  <Table.Cell data-label={t("packages.col.reboot")}>
                    <Reboot needed={g.reboot} />
                  </Table.Cell>
                  <Table.Cell className="hx-acts">
                    <ActionMenu
                      label={t("nodes.moreFor", { name: g.name })}
                      actions={[
                        {
                          key: "now",
                          label: t("packages.verb.update"),
                          locked: why,
                          disabled: pending,
                          onSelect: () => ask(false),
                        },
                        {
                          key: "later",
                          label: t("packages.verb.later"),
                          locked: why ?? (windowed.length === 0 ? t("packages.window.none") : null),
                          disabled: pending,
                          onSelect: () => ask(true),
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
      {drawn.more && (
        <div className="hx-panel-note hx-list-foot">
          <div className="hx-list-foot-actions">
            <Button variant="secondary" onClick={drawn.more}>
              {t("lists.foot.more")}
            </Button>
          </div>
        </div>
      )}
    </>
  );
}

function ByHost({
  hosts,
  filter,
  block,
  onAsk,
}: {
  hosts: HostUpdates[];
  filter: UpdateFilter;
  block: Block;
  onAsk: (a: Asked) => void;
}) {
  const { t } = useTranslation();
  const rows = hosts
    .map((h) => ({ ...h, updates: h.updates.filter((u) => matchesFilter(u, filter)) }))
    .filter((h) => h.updates.length > 0);
  return (
    <div className="hx-table-wrap">
      <Table className="hx-table hx-cards-sm">
        <Table.Header>
          <Table.Row>
            <Table.Head>{t("packages.col.host")}</Table.Head>
            <Table.Head>{t("packages.col.packages")}</Table.Head>
            <Table.Head>{t("packages.col.reboot")}</Table.Head>
            <Table.Head>
              <span className="hx-visually-hidden">{t("nodes.system.col.actions")}</span>
            </Table.Head>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {rows.map(({ node, updates }) => {
            const { why, pending } = block(node);
            const whole = hosts.find((h) => h.node === node)!.updates;
            const name = nodeName(node);
            const w = node.maintenanceWindow as Window | null | undefined;
            return (
              <Table.Row key={node.id}>
                <Table.Cell>
                  <Link className="hx-text-link hx-pkg-host" to={`${nodeHref(node.id)}/system/packages`}>
                    {name}
                  </Link>
                  <div className="hx-sub">{w ? windowText(w, displayTimeZone(), t) : t("packages.window.none")}</div>
                </Table.Cell>
                <Table.Cell data-label={t("packages.col.packages")}>
                  <span>
                    <Names names={[...new Set(updates.map((u) => u.name))]} />
                  </span>
                </Table.Cell>
                <Table.Cell data-label={t("packages.col.reboot")}>
                  <Reboot needed={updates.some((u) => u.reboot)} />
                </Table.Cell>
                <Table.Cell className="hx-acts">
                  <ActionMenu
                    label={t("nodes.moreFor", { name })}
                    actions={[
                      {
                        key: "security",
                        label: t("packages.verb.security"),
                        locked: why ?? (whole.some((u) => u.security) ? null : t("packages.noSecurity")),
                        disabled: pending,
                        onSelect: () =>
                          onAsk({
                            title: t("packages.confirm.security", { host: name }),
                            confirm: t("packages.verb.update"),
                            work: [{ node, now: { op: "upgrade_security" } }],
                          }),
                      },
                      {
                        key: "all",
                        label: t("packages.verb.all"),
                        locked: why,
                        disabled: pending,
                        onSelect: () =>
                          onAsk({
                            title: t("packages.confirm.all", { host: name }),
                            confirm: t("packages.verb.update"),
                            work: [{ node, now: { op: "upgrade_all" } }],
                          }),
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
  );
}
