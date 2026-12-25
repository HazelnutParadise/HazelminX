import { Button } from "@cloudflare/kumo/components/button";
import { Table } from "@cloudflare/kumo/components/table";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActionMenu, type MenuAction } from "../../components/ActionMenu";
import { StatusLabel } from "../../components/StatusLabel";
import { UntrustedName } from "../../components/UntrustedText";
import { ACCOUNT_KIND, ACCOUNT_PLAN_PARAM } from "../../jobs/paths";
import { useShownRows } from "../../lists/useShownRows";
import { StateBlock } from "../../shell/PageStates";
import type { Node } from "../api";
import { usePermission } from "../hooks";
import { at } from "../status";
import { AccountDialog, AccountPlanReview, type AccountAsk } from "./AccountDialog";
import { adminApi, adminKeys, type Account, type AccountReport } from "./api";
import { useHostBlock, useParam } from "./hooks";
import { ACCOUNT_VIEWS, canSudo, listAccounts, sudoChoice, viewOf, type AccountView } from "./model";
import { HostAnswer, ListEnd, ListTools, UrlPlan } from "./parts";
import "../system/system-tab.css";
import "./admin.css";

/** 系統 › 使用者 of one host (board E-HostSystem, SYS-007). */
export function Accounts({ node }: { node: Node }) {
  const { t } = useTranslation();
  const canRead = usePermission("host:read")(node.id);
  const q = useQuery({
    queryKey: adminKeys.accounts(node.id),
    queryFn: ({ signal }) => adminApi.accounts(node.id, signal),
    enabled: canRead === true,
    refetchInterval: 30_000,
  });
  const [asked, setAsked] = useState<AccountAsk | null>(null);
  if (canRead === false) return <StateBlock title={t("nodes.accounts.needRead")} />;
  return (
    <>
      <UrlPlan node={node} param={ACCOUNT_PLAN_PARAM} kind={ACCOUNT_KIND}>
        {(pl, close) => <AccountPlanReview key={pl.id} node={node} plan={pl} onClose={close} />}
      </UrlPlan>
      <HostAnswer read={q} failed={t("nodes.accounts.loadFailed")}>
        {(r) => <List node={node} report={r} onAsk={(ask) => setAsked({ ...ask, report: r })} />}
      </HostAnswer>
      {asked && (
        <AccountDialog
          key={`${asked.verb}:${asked.account?.name ?? ""}`}
          node={node}
          ask={asked}
          onInstead={(verb) => setAsked({ ...asked, verb })}
          onClose={() => setAsked(null)}
        />
      )}
    </>
  );
}

type Ask = Omit<AccountAsk, "report">;

function List({ node, report: r, onAsk }: { node: Node; report: AccountReport; onAsk: (ask: Ask) => void }) {
  const { t } = useTranslation();
  const [text, setText] = useParam("q");
  const [asked, setView] = useParam("show");
  const view: AccountView = asked === "system" ? "system" : "people";
  const all = useMemo(() => r.accounts ?? [], [r.accounts]);
  const rows = useMemo(() => listAccounts(all, text, view), [all, text, view]);
  const drawn = useShownRows(rows, `${view}\n${text}`);
  const block = useHostBlock(node);
  const notes = [t("nodes.accounts.foot", { shown: drawn.shown.length, total: rows.length, time: at(r.collectedAt) })];
  if (r.sudoUnavailable) notes.push(t("nodes.accounts.sudoUnavailable"));
  if (r.lastLoginUnavailable) notes.push(t("nodes.accounts.lastLoginUnavailable"));
  return (
    <section className="hx-panel" aria-labelledby="hx-accounts-title">
      <div className="hx-panel-head">
        <h2 id="hx-accounts-title">{t("nodes.accounts.title")}</h2>
        <div className="hx-panel-actions">
          <Button
            variant="secondary"
            disabled={!!block.why || block.pending}
            title={block.why ?? undefined}
            onClick={() => onAsk({ verb: "create" })}
          >
            {t("nodes.accounts.verb.create")}
          </Button>
        </div>
      </div>
      <ListTools
        label={t("nodes.accounts.viewLabel")}
        options={ACCOUNT_VIEWS.map((key) => ({
          key,
          label: t(`nodes.accounts.view.${key}`),
          count: all.filter((a) => viewOf(a) === key).length,
        }))}
        picked={view}
        onPick={(key) => setView(key === "people" ? "" : key)}
        search={t("nodes.accounts.search")}
        text={text}
        onText={setText}
      />
      {rows.length === 0 ? (
        <div className="hx-panel-body">
          <StateBlock title={t("nodes.accounts.noMatch")} />
        </div>
      ) : (
        <div className="hx-table-wrap">
          <Table className="hx-table hx-cards-sm">
            <Table.Header>
              <Table.Row>
                <Table.Head>{t("nodes.accounts.col.account")}</Table.Head>
                <Table.Head>{t("nodes.accounts.col.login")}</Table.Head>
                <Table.Head>{t("nodes.accounts.col.sudo")}</Table.Head>
                <Table.Head>{t("nodes.accounts.col.lastLogin")}</Table.Head>
                <Table.Head>
                  <span className="hx-visually-hidden">{t("nodes.system.col.actions")}</span>
                </Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {drawn.shown.map((a) => (
                <Table.Row key={`${a.name}:${a.uid}`}>
                  <Table.Cell>
                    <span className="hx-admin-name">
                      <UntrustedName value={a.name} />
                    </span>
                    {a.fullName && (
                      <div className="hx-sub">
                        <UntrustedName value={a.fullName} />
                      </div>
                    )}
                  </Table.Cell>
                  <Table.Cell data-label={t("nodes.accounts.col.login")}>
                    <Login account={a} />
                  </Table.Cell>
                  <Table.Cell data-label={t("nodes.accounts.col.sudo")}>
                    <Sudo account={a} />
                  </Table.Cell>
                  <Table.Cell data-label={t("nodes.accounts.col.lastLogin")}>
                    {a.lastLogin
                      ? at(a.lastLogin)
                      : t(r.lastLoginUnavailable ? "nodes.admin.unknown" : "nodes.accounts.noLogin")}
                  </Table.Cell>
                  <Table.Cell className="hx-acts">
                    <AccountMenu account={a} block={block} onAsk={onAsk} />
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </div>
      )}
      <ListEnd notes={notes} more={drawn.more} />
    </section>
  );
}

function Login({ account: a }: { account: Account }) {
  const { t } = useTranslation();
  if (a.expired) return <StatusLabel tone="off">{t("nodes.accounts.login.disabled")}</StatusLabel>;
  if (!a.loginShell) return <StatusLabel tone="off">{t("nodes.accounts.login.noShell")}</StatusLabel>;
  if (a.password === "empty") return <StatusLabel tone="danger">{t("nodes.accounts.login.empty")}</StatusLabel>;
  const keys = a.sshKeys ?? 0;
  if (a.password !== "set" && a.sshKeys === 0)
    return <StatusLabel tone="off">{t("nodes.accounts.login.none")}</StatusLabel>;
  if (a.password !== "set" && a.sshKeys == null)
    return <StatusLabel tone="warn">{t("nodes.accounts.login.keysUnknown")}</StatusLabel>;
  const how = [
    ...(a.password === "set" ? [t("nodes.accounts.login.password")] : []),
    ...(keys > 0 ? [t("nodes.accounts.login.keys", { count: keys })] : []),
  ];
  return <StatusLabel tone="ok">{how.join(t("nodes.listSeparator"))}</StatusLabel>;
}

function Sudo({ account: a }: { account: Account }) {
  const { t } = useTranslation();
  const can = canSudo(a);
  if (can === null) return <>{t("nodes.admin.unknown")}</>;
  if (!can) return <>{t("nodes.accounts.sudo.no")}</>;
  const rules = a.sudo ?? [];
  return (
    <>
      {t(a.uid === 0 || rules.some((r) => r.all) ? "nodes.accounts.sudo.yes" : "nodes.accounts.sudo.some")}
      {a.uid !== 0 && rules.some((r) => r.noPassword) && (
        <div className="hx-sub">{t("nodes.accounts.sudo.noPassword")}</div>
      )}
    </>
  );
}

function AccountMenu({
  account: a,
  block,
  onAsk,
}: {
  account: Account;
  block: { why: string | null; pending: boolean };
  onAsk: (ask: Ask) => void;
}) {
  const { t } = useTranslation();
  const entry = (verb: Ask["verb"], over: Partial<MenuAction> & { why?: string; allow?: boolean } = {}): MenuAction => {
    const { why, allow, ...rest } = over;
    const kept = a.protection && !(a.protection === "root" && verb === "password") ? a.protection : why;
    return {
      key: verb,
      label: t(`nodes.accounts.verb.${verb}`),
      locked: block.why ?? (kept ? t(`nodes.accounts.why.${kept}`) : null),
      disabled: block.pending,
      onSelect: () => onAsk({ verb, account: a, allow }),
      ...rest,
    };
  };
  const sudo = sudoChoice(a);
  const actions = [
    entry("password"),
    entry("groups"),
    entry("sudo", {
      label: t(sudo.allow ? "nodes.accounts.verb.sudoAllow" : "nodes.accounts.verb.sudoTake"),
      allow: sudo.allow,
      why: sudo.why,
    }),
    // A locked password alone still lets SSH keys in, so such an account can be opened and shut.
    ...(a.expired || a.password === "locked" ? [entry("enable")] : []),
    ...(a.expired ? [] : [entry("disable")]),
    entry("delete", { danger: true }),
  ];
  return <ActionMenu label={t("nodes.moreFor", { name: a.name })} actions={actions} />;
}
