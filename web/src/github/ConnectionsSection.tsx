import { DialogShell } from "../components/AppDialog";
import { useDialogDirty } from "../components/dialogDirty";
import { Button } from "@cloudflare/kumo/components/button";
import { DropdownMenu } from "@cloudflare/kumo/components/dropdown";
import { Input } from "@cloudflare/kumo/components/input";
import { Select } from "@cloudflare/kumo/components/select";
import { Table } from "@cloudflare/kumo/components/table";
import { DotsThreeIcon, PlusIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Notice } from "../auth/parts";
import { useSession } from "../auth/session";
import { GuardedButton, Panel, When } from "../projects/parts";
import { ListFoot } from "../lists/ListFoot";
import { useShownRows } from "../lists/useShownRows";
import { LoadFailure, StaleNote, StateBlock } from "../shell/PageStates";
import { useNow } from "../shell/useNow";
import { AppsPanel } from "./AppsPanel";
import { followAuthorization, githubApi, githubKeys, KIND, STATE, type Connection } from "./api";
import { useGitHubPermissions } from "./hooks";
import { AppPermissions, ConnectionPill, GitHubError, StateReason } from "./parts";
import { connectionStatus, expiryOf, grantList, renewAction } from "./status";
import "../nodes/nodes.css";
import "../projects/projects.css";
import "./github.css";
import { UntrustedName } from "../components/UntrustedText";

const NEED_USE = "projects:deploy";

/**
 * 設定 › 連線 (board E-Connections, ticket 047.2): the signed-in user's GitHub connections and, below, the Apps
 * this HazelminX uses for browser authorization. Every value comes from /management/v1/github; no token is ever
 * read back, and one typed into a form is dropped from the page as soon as it was sent.
 */
export function ConnectionsSection() {
  const { t } = useTranslation();
  const perms = useGitHubPermissions();
  const list = useQuery({
    queryKey: githubKeys.connections,
    queryFn: githubApi.connections,
    enabled: perms.use === true,
  });
  const [adding, setAdding] = useState(false);
  const rows = list.data?.items ?? [];
  const drawn = useShownRows(rows);

  if (perms.use === false) {
    return (
      <StateBlock
        title={t("github.noAccess.title")}
        detail={<p className="hx-note">{t("github.noAccess.detail")}</p>}
      />
    );
  }

  return (
    <>
      <div className="hx-gh-head">
        <div className="hx-chips" role="group" aria-label={t("github.kinds")}>
          <button type="button" className="hx-chip" aria-pressed="true">
            GitHub <span className="hx-gh-count">{list.data ? rows.length : "…"}</span>
          </button>
        </div>
        <GuardedButton
          allowed={perms.use}
          need={t("github.need", { action: NEED_USE })}
          variant="primary"
          onClick={() => setAdding(true)}
        >
          <PlusIcon size={16} aria-hidden="true" /> {t("github.connect")}
        </GuardedButton>
      </div>
      <Panel id="hx-gh-connections" title={t("github.connections.title")}>
        {list.isError && list.data && (
          <div className="hx-panel-body">
            <StaleNote
              readAt={list.dataUpdatedAt}
              error={list.error}
              onRetry={() => void list.refetch()}
              retrying={list.isFetching}
            />
          </div>
        )}
        {list.isError && !list.data ? (
          <div className="hx-panel-body">
            <LoadFailure
              title={t("github.listFailed")}
              error={list.error}
              impact={t("github.listFailedImpact")}
              onRetry={() => void list.refetch()}
              retrying={list.isFetching}
            />
          </div>
        ) : (
          <div className="hx-table-wrap">
            <Table className="hx-table hx-stack-sm">
              <Table.Header>
                <Table.Row>
                  <Table.Head>{t("github.col.account")}</Table.Head>
                  <Table.Head>{t("github.col.status")}</Table.Head>
                  <Table.Head>{t("github.col.access")}</Table.Head>
                  <Table.Head>
                    <span className="hx-visually-hidden">{t("github.col.actions")}</span>
                  </Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {list.isPending && (
                  <Table.Row>
                    <Table.Cell colSpan={4} className="hx-muted-cell">
                      {t("loading")}
                    </Table.Cell>
                  </Table.Row>
                )}
                {list.data && rows.length === 0 && (
                  <Table.Row>
                    <Table.Cell colSpan={4} className="hx-muted-cell">
                      {t("github.connections.none")}
                    </Table.Cell>
                  </Table.Row>
                )}
                {drawn.shown.map((c) => (
                  <ConnectionRow key={c.id} connection={c} />
                ))}
              </Table.Body>
            </Table>
          </div>
        )}
        {list.data && rows.length > 0 && (
          <ListFoot shown={drawn.shown.length} page={list.data.page} onMore={drawn.more} />
        )}
      </Panel>
      <AppsPanel />
      {adding && <AddConnectionDialog onClose={() => setAdding(false)} />}
    </>
  );
}

type RowDialog = "details" | "rename" | "rotate" | "delete" | null;

function ConnectionRow({ connection: c }: { connection: Connection }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const now = useNow(60_000);
  const [dialog, setDialog] = useState<RowDialog>(null);
  const status = connectionStatus(c, now);
  const refresh = () => qc.invalidateQueries({ queryKey: githubKeys.all });
  const act = useMutation({
    mutationFn: async (a: "check" | "enable" | "disable" | "reauthorize") => {
      if (a === "check") return githubApi.check(c.id);
      if (a === "reauthorize") {
        const r = await githubApi.startAuthorization({
          appId: c.appId ?? "",
          connectionId: c.id,
          mode: c.kind === KIND.installation ? "install" : "authorize",
          name: "",
        });
        followAuthorization(r.authorization);
        return undefined;
      }
      return githubApi.setEnabled(c.id, a === "enable");
    },
    onSettled: refresh,
  });
  const renew = renewAction(c);
  const needsRenewal = status === "needsReauth" || status === "expired" || status === "expiring";
  const expiry = expiryOf(c);

  return (
    <Table.Row>
      <Table.Cell>
        <div className="hx-gh-account">
          <strong>
            <UntrustedName value={c.name} />
          </strong>
          <span className="hx-gh-sub">
            <span className="hx-mono">@{c.account.login}</span>
            {" · "}
            {t("github.accountId", { id: c.account.id })}
            {" · "}
            {t(`github.accountType.${c.account.type}`, { defaultValue: c.account.type })}
          </span>
        </div>
      </Table.Cell>
      <Table.Cell>
        <div className="hx-gh-status">
          <ConnectionPill connection={c} />
          {c.state === STATE.needsReauth && <StateReason reason={c.stateReason} />}
          {expiry && status !== "needsReauth" && (
            <span className="hx-gh-sub">
              {t(status === "expired" ? "github.expired" : "github.expires")} <When iso={expiry} />
            </span>
          )}
        </div>
      </Table.Cell>
      <Table.Cell>
        <div className="hx-gh-account">
          <span>{t(`github.kind.${c.kind}`, { defaultValue: c.kind })}</span>
          <span className="hx-gh-sub">{accessLine(c, t)}</span>
        </div>
      </Table.Cell>
      <Table.Cell className="hx-gh-actions">
        <div className="hx-gh-actions-row">
          {needsRenewal && (
            <Button
              variant="secondary"
              loading={act.isPending && act.variables === "reauthorize"}
              onClick={() => (renew === "rotate" ? setDialog("rotate") : act.mutate("reauthorize"))}
            >
              {t(`github.action.${renew}`)}
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenu.Trigger
              render={
                <button
                  type="button"
                  className="hx-ib hx-ib--line"
                  aria-label={t("github.moreFor", { name: c.name })}
                  title={t("github.more")}
                >
                  <DotsThreeIcon size={18} aria-hidden="true" />
                </button>
              }
            />
            <DropdownMenu.Content align="end">
              <DropdownMenu.Item onClick={() => setDialog("details")}>{t("github.action.details")}</DropdownMenu.Item>
              <DropdownMenu.Item onClick={() => setDialog("rename")}>{t("github.action.rename")}</DropdownMenu.Item>
              <DropdownMenu.Item disabled={c.state === STATE.disabled} onClick={() => act.mutate("check")}>
                {t("github.action.check")}
              </DropdownMenu.Item>
              {c.kind === KIND.pat ? (
                <DropdownMenu.Item onClick={() => setDialog("rotate")}>{t("github.action.rotate")}</DropdownMenu.Item>
              ) : (
                <DropdownMenu.Item disabled={!c.appId} onClick={() => act.mutate("reauthorize")}>
                  {t("github.action.reauthorize")}
                </DropdownMenu.Item>
              )}
              {c.state === STATE.disabled ? (
                <DropdownMenu.Item onClick={() => act.mutate("enable")}>{t("github.action.enable")}</DropdownMenu.Item>
              ) : (
                <DropdownMenu.Item onClick={() => act.mutate("disable")}>
                  {t("github.action.disable")}
                </DropdownMenu.Item>
              )}
              <DropdownMenu.Item onClick={() => setDialog("delete")}>{t("github.action.delete")}</DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu>
        </div>
        {act.isError && <GitHubError error={act.error} />}
        {dialog === "details" && <DetailsDialog connection={c} onClose={() => setDialog(null)} />}
        {dialog === "rename" && <RenameDialog connection={c} onClose={() => setDialog(null)} />}
        {dialog === "rotate" && <RotateDialog connection={c} onClose={() => setDialog(null)} />}
        {dialog === "delete" && <DeleteDialog connection={c} onClose={() => setDialog(null)} />}
      </Table.Cell>
    </Table.Row>
  );
}

/** What a connection reaches: an installation's repository selection, or a count of granted scopes. */
function accessLine(c: Connection, t: ReturnType<typeof useTranslation>["t"]): string {
  if (c.kind === KIND.installation) {
    return c.repositorySelection === "all"
      ? t("github.access.allRepos")
      : t("github.access.someRepos", { count: (c.repositoryIds ?? []).length });
  }
  const grants = grantList(c);
  return grants.length > 0 ? grants.slice(0, 3).join(", ") + (grants.length > 3 ? " …" : "") : t("github.access.none");
}

function DialogFrame({
  title,
  onClose,
  busy = false,
  dirty = false,
  children,
}: {
  title: string;
  onClose: () => void;
  busy?: boolean;
  /** Something was typed in this dialog; content rendered inside may also say so with useDialogDirty. */
  dirty?: boolean;
  children: React.ReactNode;
}) {
  return (
    <DialogShell title={title} onClose={onClose} busy={busy} dirty={dirty}>
      {children}
    </DialogShell>
  );
}

const CAPABILITIES = ["repoRead", "webhook", "statusWrite", "contentsWrite", "orgAdmin"] as const;

function DetailsDialog({ connection: c, onClose }: { connection: Connection; onClose: () => void }) {
  const { t } = useTranslation();
  const grants = grantList(c);
  return (
    <DialogFrame title={c.name} onClose={onClose}>
      <div className="hx-dialog-body">
        <dl className="hx-gh-facts">
          <dt>{t("github.detail.account")}</dt>
          <dd>
            <span className="hx-mono">@{c.account.login}</span> · {t("github.accountId", { id: c.account.id })}
          </dd>
          <dt>{t("github.detail.kind")}</dt>
          <dd>{t(`github.kind.${c.kind}`, { defaultValue: c.kind })}</dd>
          {c.installationId ? (
            <>
              <dt>{t("github.detail.installation")}</dt>
              <dd className="hx-mono">{c.installationId}</dd>
            </>
          ) : null}
          <dt>{t("github.detail.grants")}</dt>
          <dd>{grants.length ? <span className="hx-mono">{grants.join(", ")}</span> : t("github.access.none")}</dd>
          <dt>{t("github.detail.expires")}</dt>
          <dd>
            <When iso={expiryOf(c)} />
          </dd>
          <dt>{t("github.detail.checked")}</dt>
          <dd>
            <When iso={c.lastCheckedAt} />
          </dd>
        </dl>
        <h3 className="hx-gh-h3">{t("github.detail.capabilities")}</h3>
        <ul className="hx-gh-caps">
          {CAPABILITIES.map((k) => (
            <li key={k}>
              <span>{t(`github.capability.${k}`)}</span>
              <span>{t(`github.answer.${c.capabilities[k]}`, { defaultValue: c.capabilities[k] })}</span>
            </li>
          ))}
          <li>
            <span>{t("github.capability.polling")}</span>
            <span>{t(`github.answer.${c.capabilities.polling ? "yes" : "no"}`)}</span>
          </li>
        </ul>
      </div>
      <div className="hx-dialog-actions">
        <Button variant="secondary" onClick={onClose}>
          {t("github.close")}
        </Button>
      </div>
    </DialogFrame>
  );
}

function RenameDialog({ connection: c, onClose }: { connection: Connection; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [name, setName] = useState(c.name);
  const save = useMutation({
    mutationFn: () => githubApi.rename(c, name.trim()),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: githubKeys.all });
      onClose();
    },
  });
  return (
    <DialogFrame
      title={t("github.rename.title")}
      onClose={onClose}
      busy={save.isPending}
      dirty={name.trim() !== c.name}
    >
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div className="hx-dialog-body hx-form">
          <Input
            label={t("github.rename.label")}
            value={name}
            autoComplete="off"
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => setName(e.target.value)}
            description={t("github.rename.hint", { login: c.account.login })}
          />
          <GitHubError error={save.error} />
        </div>
        <div className="hx-dialog-actions">
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            {t("github.cancel")}
          </Button>
          <Button variant="primary" type="submit" disabled={!name.trim()} loading={save.isPending}>
            {t("github.save")}
          </Button>
        </div>
      </form>
    </DialogFrame>
  );
}

/** A token field that forgets its value once sent: the page never holds a token after the request. */
function useTokenField() {
  const [token, setToken] = useState("");
  return { token, setToken, clear: () => setToken("") };
}

function RotateDialog({ connection: c, onClose }: { connection: Connection; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const field = useTokenField();
  const save = useMutation({
    mutationFn: (token: string) => githubApi.rotate(c, token),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: githubKeys.all });
      onClose();
    },
  });
  return (
    <DialogFrame
      title={t("github.rotate.title", { name: c.name })}
      onClose={onClose}
      busy={save.isPending}
      dirty={field.token !== ""}
    >
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          const token = field.token.trim();
          field.clear();
          save.mutate(token);
        }}
      >
        <div className="hx-dialog-body hx-form">
          <p className="hx-note">{t("github.rotate.detail", { login: c.account.login })}</p>
          <TokenInput value={field.token} onChange={field.setToken} />
          <GitHubError error={save.error} />
        </div>
        <div className="hx-dialog-actions">
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            {t("github.cancel")}
          </Button>
          <Button variant="primary" type="submit" disabled={!field.token.trim()} loading={save.isPending}>
            {t("github.rotate.submit")}
          </Button>
        </div>
      </form>
    </DialogFrame>
  );
}

function TokenInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { t } = useTranslation();
  return (
    <Input
      label={t("github.pat.token")}
      type="password"
      value={value}
      autoComplete="off"
      spellCheck={false}
      className="hx-mono"
      onChange={(e: React.ChangeEvent<HTMLInputElement>) => onChange(e.target.value)}
      description={t("github.pat.tokenHint")}
    />
  );
}

function DeleteDialog({ connection: c, onClose }: { connection: Connection; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const del = useMutation({
    mutationFn: () => githubApi.remove(c),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: githubKeys.all });
      onClose();
    },
  });
  return (
    <DialogFrame title={t("github.delete.title", { name: c.name })} onClose={onClose} busy={del.isPending}>
      <div className="hx-dialog-body">
        <p>{t("github.delete.detail")}</p>
        <GitHubError error={del.error} />
      </div>
      <div className="hx-dialog-actions">
        <Button variant="secondary" onClick={onClose} disabled={del.isPending}>
          {t("github.cancel")}
        </Button>
        <Button variant="destructive" loading={del.isPending} onClick={() => del.mutate()}>
          {t("github.delete.submit")}
        </Button>
      </div>
    </DialogFrame>
  );
}

type Way = "browser" | "pat";

/**
 * 連結 GitHub: through a registered App in the browser (authorize the user, or install on an account), or by
 * pasting a personal access token. Both say what is asked for and that the connection belongs to the person
 * creating it. No public address means no browser way; the PAT way always works.
 */
function AddConnectionDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const session = useSession();
  const username = session.status === "signed-in" ? session.session.user.username : "";
  const [way, setWay] = useState<Way>("browser");
  return (
    <DialogFrame title={t("github.add.title")} onClose={onClose}>
      <div className="hx-dialog-body hx-form">
        <div className="hx-chips" role="group" aria-label={t("github.add.way")}>
          {(["browser", "pat"] as const).map((w) => (
            <button key={w} type="button" className="hx-chip" aria-pressed={way === w} onClick={() => setWay(w)}>
              {t(`github.add.${w}`)}
            </button>
          ))}
        </div>
        <p className="hx-note">{t("github.add.owner", { username })}</p>
      </div>
      {way === "browser" ? <BrowserWay onClose={onClose} /> : <PatWay onClose={onClose} />}
    </DialogFrame>
  );
}

function BrowserWay({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const apps = useQuery({ queryKey: githubKeys.apps, queryFn: githubApi.apps });
  const items = apps.data?.items ?? [];
  const [appId, setAppId] = useState("");
  const [mode, setMode] = useState<"authorize" | "install">("authorize");
  const [name, setName] = useState("");
  const app = items.find((a) => a.id === (appId || items[0]?.id));
  const start = useMutation({
    mutationFn: async () => {
      const r = await githubApi.startAuthorization({ appId: app?.id ?? "", mode, name: name.trim(), connectionId: "" });
      followAuthorization(r.authorization);
    },
  });
  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        start.mutate();
      }}
    >
      <div className="hx-dialog-body hx-form">
        {apps.isError && <GitHubError error={apps.error} />}
        {apps.data && items.length === 0 && <Notice tone="warn">{t("github.add.noApps")}</Notice>}
        {items.length > 0 && (
          <>
            <Select
              label={t("github.add.app")}
              items={items.map((a) => ({ value: a.id, label: `${a.name} (@${a.owner.login})` }))}
              value={app?.id ?? ""}
              onValueChange={(v: unknown) => setAppId(typeof v === "string" ? v : "")}
            />
            <div className="hx-chips" role="group" aria-label={t("github.add.mode")}>
              {(["authorize", "install"] as const).map((m) => (
                <button key={m} type="button" className="hx-chip" aria-pressed={mode === m} onClick={() => setMode(m)}>
                  {t(`github.add.mode_${m}`)}
                </button>
              ))}
            </div>
            <p className="hx-note">{t(`github.add.modeHint_${mode}`)}</p>
            {app && <AppPermissions app={app} />}
            <Input
              label={t("github.add.name")}
              value={name}
              autoComplete="off"
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => setName(e.target.value)}
              description={t("github.add.nameHint")}
            />
          </>
        )}
        <GitHubError error={start.error} />
      </div>
      <div className="hx-dialog-actions">
        <Button variant="secondary" onClick={onClose} disabled={start.isPending}>
          {t("github.cancel")}
        </Button>
        <Button variant="primary" type="submit" disabled={!app} loading={start.isPending}>
          {t("github.add.toGitHub")}
        </Button>
      </div>
    </form>
  );
}

function PatWay({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const field = useTokenField();
  const [name, setName] = useState("");
  const [created, setCreated] = useState<Connection | null>(null);
  useDialogDirty(!created && (name !== "" || field.token !== ""));
  const save = useMutation({
    mutationFn: (token: string) => githubApi.createPAT({ name: name.trim(), token }),
    onSuccess: async (r) => {
      setCreated(r.connection);
      await qc.invalidateQueries({ queryKey: githubKeys.all });
    },
  });
  if (created) {
    return (
      <>
        <div className="hx-dialog-body">
          <Notice tone="ok">{t("github.pat.saved", { login: created.account.login })}</Notice>
          <p className="hx-note">{t("github.pat.savedDetail")}</p>
          <p className="hx-mono">{grantList(created).join(", ") || t("github.access.none")}</p>
        </div>
        <div className="hx-dialog-actions">
          <Button variant="primary" onClick={onClose}>
            {t("github.done")}
          </Button>
        </div>
      </>
    );
  }
  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        const token = field.token.trim();
        field.clear();
        save.mutate(token);
      }}
    >
      <div className="hx-dialog-body hx-form">
        <p className="hx-note">{t("github.pat.needs")}</p>
        <TokenInput value={field.token} onChange={field.setToken} />
        <Input
          label={t("github.add.name")}
          value={name}
          autoComplete="off"
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setName(e.target.value)}
          description={t("github.add.nameHint")}
        />
        <GitHubError error={save.error} />
      </div>
      <div className="hx-dialog-actions">
        <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
          {t("github.cancel")}
        </Button>
        <Button variant="primary" type="submit" disabled={!field.token.trim()} loading={save.isPending}>
          {t("github.pat.submit")}
        </Button>
      </div>
    </form>
  );
}
