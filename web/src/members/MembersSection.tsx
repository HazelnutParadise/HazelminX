import { Button } from "@cloudflare/kumo/components/button";
import { Dialog } from "@cloudflare/kumo/components/dialog";
import { Input } from "@cloudflare/kumo/components/input";
import { Select } from "@cloudflare/kumo/components/select";
import { Table } from "@cloudflare/kumo/components/table";
import { Tooltip } from "@cloudflare/kumo/components/tooltip";
import { CopyIcon, LockIcon, PlusIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { ApiError } from "../api/client";
import { useCopy } from "../auth/hooks";
import { Notice } from "../auth/parts";
import { useSession } from "../auth/session";
import { ApiErrorMessage } from "../components/RawMessage";
import { StatusPill } from "../components/StatusPill";
import { UntrustedName } from "../components/UntrustedText";
import { at } from "../nodes/status";
import { useNodeList, usePermission } from "../nodes/hooks";
import { projectsApi } from "../projects/api";
import { ListFoot } from "../lists/ListFoot";
import { useShownRows } from "../lists/useShownRows";
import { LoadFailure, PageSkeleton, StaleNote, StateBlock } from "../shell/PageStates";
import {
  GLOBAL,
  INVITE_HOURS,
  memberKeys,
  membersApi,
  SCOPE_KINDS,
  type Grant,
  type Invitation,
  type IssuedInvitation,
  type ScopeKind,
  type StatusChange,
  type UserDetail,
} from "./api";
import { expiryIn, grantLines, inviteLink } from "./model";
import "./members.css";
import { usePlatformBlock } from "../shell/platform";

const USERS_READ = "users:read";
const USERS_WRITE = "users:write";
const ROLES_ASSIGN = "roles:assign";

type Open =
  | { kind: "invite" }
  | { kind: "issued"; issued: IssuedInvitation }
  | { kind: "roles"; user: UserDetail }
  | { kind: "status"; user: UserDetail }
  | { kind: "withdraw"; invitation: Invitation };

/** Names of hosts and projects, so a scope reads as a name. Missing ones fall back to the id. */
function useScopeNames() {
  const nodes = useNodeList();
  const projects = useQuery({ queryKey: ["projects", "list"], queryFn: ({ signal }) => projectsApi.list(signal) });
  return useMemo(
    () => ({
      node: new Map((nodes.data?.items ?? []).map((n) => [n.id, n.name || n.hostname || n.id])),
      project: new Map((projects.data?.items ?? []).map((p) => [p.id ?? "", p.name ?? p.id ?? ""])),
    }),
    [nodes.data, projects.data],
  );
}

/** 設定 › 成員 (board E-Members): who can sign in, what each may do, and invitations not yet accepted. */
export function MembersSection() {
  const { t } = useTranslation();
  const canRead = usePermission(USERS_READ)();
  const canWrite = usePermission(USERS_WRITE)();
  const canAssign = usePermission(ROLES_ASSIGN)();
  const session = useSession();
  const me = session.status === "signed-in" ? session.session.user.id : "";
  const users = useQuery({
    queryKey: memberKeys.users,
    queryFn: ({ signal }) => membersApi.users(signal),
    enabled: canRead === true,
  });
  const invitations = useQuery({
    queryKey: memberKeys.invitations,
    queryFn: ({ signal }) => membersApi.invitations(signal),
    enabled: canRead === true,
  });
  const names = useScopeNames();
  const drawn = useShownRows(users.data?.items ?? []);
  const [open, setOpen] = useState<Open | null>(null);
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: memberKeys.all });
  const resend = useMutation({
    // The answer holds the link's token: it is not kept in the query cache.
    gcTime: 0,
    mutationFn: (id: string) => membersApi.resend(id),
    onSuccess: (issued) => {
      setOpen({ kind: "issued", issued });
      void refresh();
    },
  });

  if (canRead === false) {
    return (
      <StateBlock
        title={t("members.noAccess.title")}
        detail={<p className="hx-note">{t("members.noAccess.detail")}</p>}
      />
    );
  }
  if (users.isError && !users.data) {
    return (
      <LoadFailure
        title={t("members.listFailed")}
        error={users.error}
        impact={t("members.listFailedImpact")}
        onRetry={() => void users.refetch()}
        retrying={users.isFetching}
      />
    );
  }
  if (!users.data) return <PageSkeleton delayMs={400} />;

  const pending = invitations.data?.invitations ?? [];
  return (
    <section className="hx-panel" aria-labelledby="hx-members-title">
      {users.isError && (
        <StaleNote
          readAt={users.dataUpdatedAt}
          error={users.error}
          onRetry={() => void users.refetch()}
          retrying={users.isFetching}
        />
      )}
      <div className="hx-panel-head">
        <h2 id="hx-members-title">{t("members.title", { count: users.data.items.length })}</h2>
        <WriteAction
          allowed={canWrite}
          reason={t("members.need", { action: USERS_WRITE })}
          label={t("members.invite.open")}
        >
          <Button variant="primary" icon={<PlusIcon aria-hidden="true" />} onClick={() => setOpen({ kind: "invite" })}>
            {t("members.invite.open")}
          </Button>
        </WriteAction>
      </div>
      {resend.isError && (
        <div className="hx-panel-body">
          <ApiErrorMessage error={resend.error as unknown as ApiError} />
        </div>
      )}
      <div className="hx-table-wrap">
        <Table className="hx-table hx-members hx-cards-sm">
          <Table.Header>
            <Table.Row>
              <Table.Head>{t("members.col.name")}</Table.Head>
              <Table.Head>{t("members.col.role")}</Table.Head>
              <Table.Head className="c4">{t("members.col.scope")}</Table.Head>
              <Table.Head className="c5">{t("members.col.status")}</Table.Head>
              <Table.Head>
                <span className="hx-visually-hidden">{t("members.col.actions")}</span>
              </Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {drawn.shown.map((u) => {
              const lines = grantLines(u.assignments ?? [], names, t);
              const disabled = u.status !== "active";
              const name = u.displayName || u.username;
              return (
                <Table.Row key={u.id}>
                  <Table.Cell>
                    <UntrustedName className="hx-name" value={name} />
                    {u.id === me && <span className="hx-sub hx-members-you">{t("members.you")}</span>}
                    {u.displayName && <div className="hx-sub hx-mono">{u.username}</div>}
                  </Table.Cell>
                  <Table.Cell data-label={t("members.col.role")}>
                    <GrantList lines={lines} part="role" empty={t("roles.none")} />
                  </Table.Cell>
                  <Table.Cell className="c4" data-label={t("members.col.scope")}>
                    <GrantList lines={lines} part="scope" empty="" />
                  </Table.Cell>
                  <Table.Cell className="c5" data-label={t("members.col.status")}>
                    <StatusPill tone={disabled ? "warn" : "ok"}>
                      {t(disabled ? "members.status.disabled" : "members.status.active")}
                    </StatusPill>
                  </Table.Cell>
                  <Table.Cell className="hx-acts">
                    <div className="hx-members-acts">
                      <WriteAction
                        allowed={canAssign}
                        reason={t("members.need", { action: ROLES_ASSIGN })}
                        label={t("members.roles.open")}
                      >
                        <Button
                          variant="secondary"
                          aria-label={t("members.roles.openOf", { name })}
                          onClick={() => setOpen({ kind: "roles", user: u })}
                        >
                          {t("members.roles.open")}
                        </Button>
                      </WriteAction>
                      <WriteAction
                        allowed={u.id === me ? false : canWrite}
                        reason={
                          u.id === me ? t("members.statusDialog.self") : t("members.need", { action: USERS_WRITE })
                        }
                        label={t(disabled ? "members.enable" : "members.disable")}
                      >
                        <Button
                          variant="secondary"
                          aria-label={t(disabled ? "members.enableOf" : "members.disableOf", { name })}
                          onClick={() => setOpen({ kind: "status", user: u })}
                        >
                          {t(disabled ? "members.enable" : "members.disable")}
                        </Button>
                      </WriteAction>
                    </div>
                  </Table.Cell>
                </Table.Row>
              );
            })}
            {pending.map((inv) => {
              const lines = grantLines(inv.grants ?? [], names, t);
              return (
                <Table.Row key={inv.id}>
                  <Table.Cell>
                    <UntrustedName className="hx-name" value={inv.label} />
                    <div className="hx-sub">
                      {t("members.pending.until", { time: at(inv.expiresAt) ?? inv.expiresAt })}
                    </div>
                  </Table.Cell>
                  <Table.Cell>
                    <GrantList lines={lines} part="role" empty={t("roles.none")} />
                  </Table.Cell>
                  <Table.Cell className="c4">
                    <GrantList lines={lines} part="scope" empty="" />
                  </Table.Cell>
                  <Table.Cell className="c5">
                    <StatusPill tone="warn">{t("members.status.pending")}</StatusPill>
                  </Table.Cell>
                  <Table.Cell className="hx-acts">
                    <div className="hx-members-acts">
                      <WriteAction
                        allowed={canWrite}
                        reason={t("members.need", { action: USERS_WRITE })}
                        label={t("members.pending.resend")}
                      >
                        <Button
                          variant="secondary"
                          loading={resend.isPending && resend.variables === inv.id}
                          aria-label={t("members.pending.resendOf", { name: inv.label })}
                          onClick={() => resend.mutate(inv.id)}
                        >
                          {t("members.pending.resend")}
                        </Button>
                      </WriteAction>
                      <WriteAction
                        allowed={canWrite}
                        reason={t("members.need", { action: USERS_WRITE })}
                        label={t("members.pending.withdraw")}
                      >
                        <Button
                          variant="secondary"
                          aria-label={t("members.pending.withdrawOf", { name: inv.label })}
                          onClick={() => setOpen({ kind: "withdraw", invitation: inv })}
                        >
                          {t("members.pending.withdraw")}
                        </Button>
                      </WriteAction>
                    </div>
                  </Table.Cell>
                </Table.Row>
              );
            })}
          </Table.Body>
        </Table>
      </div>
      <ListFoot shown={drawn.shown.length} page={users.data.page} onMore={drawn.more} />
      {invitations.isError && (
        <div className="hx-panel-body">
          <ApiErrorMessage error={invitations.error as unknown as ApiError} />
        </div>
      )}
      {open?.kind === "invite" && (
        <InviteDialog
          canAssign={canAssign === true}
          onClose={() => setOpen(null)}
          onIssued={(issued) => {
            setOpen({ kind: "issued", issued });
            void refresh();
          }}
        />
      )}
      {open?.kind === "issued" && <IssuedDialog issued={open.issued} onClose={() => setOpen(null)} />}
      {open?.kind === "roles" && (
        <RolesDialog userId={open.user.id} fallback={open.user} names={names} onClose={() => setOpen(null)} />
      )}
      {open?.kind === "status" && <StatusDialog user={open.user} onClose={() => setOpen(null)} onDone={refresh} />}
      {open?.kind === "withdraw" && (
        <WithdrawDialog invitation={open.invitation} onClose={() => setOpen(null)} onDone={refresh} />
      )}
    </section>
  );
}

function GrantList({
  lines,
  part,
  empty,
}: {
  lines: { key: string; role: string; scope: string }[];
  part: "role" | "scope";
  empty: string;
}) {
  if (lines.length === 0) return empty ? <span className="hx-muted">{empty}</span> : null;
  return (
    <ul className="hx-members-grants">
      {lines.map((l) => (
        <li key={l.key}>{l[part]}</li>
      ))}
    </ul>
  );
}

/**
 * A write control: shown as is when allowed; otherwise a disabled button with a lock and the reason, for
 * every reader (DESIGN.md「權限不足的動作不藏」, same shape as the hosts page's WriteButton).
 */
function WriteAction({
  allowed,
  reason,
  label,
  children,
}: {
  allowed: boolean | undefined;
  reason: string;
  label: string;
  children: ReactNode;
}) {
  const blocked = usePlatformBlock();
  const why = blocked ?? reason;
  if (!blocked && allowed !== false) return <>{children}</>;
  return (
    <Tooltip content={why} render={<span tabIndex={0} className="hx-lock-wrap" />}>
      {/* The reason is part of the name: hidden text here would widen the page from the table's edge. */}
      <Button variant="secondary" disabled icon={<LockIcon aria-hidden="true" />} aria-label={`${label}：${why}`}>
        {label}
      </Button>
    </Tooltip>
  );
}

function Frame({
  title,
  children,
  actions,
  onClose,
  sticky = false,
}: {
  title: string;
  children: ReactNode;
  actions: ReactNode;
  onClose: () => void;
  sticky?: boolean;
}) {
  return (
    <Dialog.Root open disablePointerDismissal={sticky} onOpenChange={(o: boolean) => !o && onClose()}>
      <Dialog className="hx-dialog" size="base">
        <Dialog.Title className="hx-dialog-title">{title}</Dialog.Title>
        <div className="hx-dialog-body">{children}</div>
        <div className="hx-dialog-actions">{actions}</div>
      </Dialog>
    </Dialog.Root>
  );
}

/** Role and scope pickers shared by the invitation and the role dialog. */
function GrantFields({
  value,
  onChange,
}: {
  value: { role: string; kind: ScopeKind; id: string };
  onChange: (v: { role: string; kind: ScopeKind; id: string }) => void;
}) {
  const { t } = useTranslation();
  const roles = useQuery({
    queryKey: memberKeys.roles,
    queryFn: ({ signal }) => membersApi.roles(signal),
    staleTime: 5 * 60_000,
  });
  const names = useScopeNames();
  const targets =
    value.kind === "node" ? names.node : value.kind === "project" ? names.project : new Map<string, string>();
  // Owner covers everything by definition; Core refuses it on a narrower scope.
  const kinds = value.role === "owner" ? (["global"] as const) : SCOPE_KINDS;
  return (
    <>
      <Select
        label={t("members.fields.role")}
        items={[
          { value: "", label: t("roles.none") },
          ...(roles.data?.roles ?? []).map((r) => ({
            value: r.role,
            label: t(`roles.${r.role}`, { defaultValue: r.role }),
          })),
        ]}
        value={value.role}
        onValueChange={(v: unknown) => {
          const role = typeof v === "string" ? v : "";
          onChange(role === "owner" ? { role, kind: "global", id: "" } : { ...value, role });
        }}
      />
      {value.role && (
        <Select
          label={t("members.fields.scopeKind")}
          items={kinds.map((k) => ({ value: k, label: t(`members.scopeKind.${k}`) }))}
          value={value.kind}
          onValueChange={(v: unknown) =>
            onChange({
              ...value,
              kind: (SCOPE_KINDS as readonly string[]).includes(v as string) ? (v as ScopeKind) : "global",
              id: "",
            })
          }
        />
      )}
      {value.role && value.kind !== "global" && (
        <Select
          label={t(`members.fields.${value.kind}`)}
          items={[
            { value: "", label: t("members.fields.choose") },
            ...[...targets].map(([id, name]) => ({ value: id, label: name })),
          ]}
          value={value.id}
          onValueChange={(v: unknown) => onChange({ ...value, id: typeof v === "string" ? v : "" })}
        />
      )}
    </>
  );
}

function toGrant(v: { role: string; kind: ScopeKind; id: string }): Grant | null {
  if (!v.role) return null;
  if (v.kind === "global") return { role: v.role, scope: GLOBAL };
  return v.id ? { role: v.role, scope: { kind: v.kind, id: v.id } } : null;
}

function InviteDialog({
  canAssign,
  onClose,
  onIssued,
}: {
  canAssign: boolean;
  onClose: () => void;
  onIssued: (i: IssuedInvitation) => void;
}) {
  const { t } = useTranslation();
  const [label, setLabel] = useState("");
  const [grant, setGrant] = useState<{ role: string; kind: ScopeKind; id: string }>({
    role: "",
    kind: "global",
    id: "",
  });
  const [hours, setHours] = useState<number>(72);
  const g = toGrant(grant);
  const incomplete = !!grant.role && !g;
  const invite = useMutation({
    mutationFn: () =>
      membersApi.invite({ label: label.trim(), grants: g ? [g] : [], expiresAt: expiryIn(hours, new Date()) }),
    onSuccess: onIssued,
    gcTime: 0,
  });
  return (
    <Frame
      title={t("members.invite.title")}
      onClose={onClose}
      sticky={label !== "" || invite.isPending}
      actions={
        <>
          <Button variant="secondary" onClick={onClose} disabled={invite.isPending}>
            {t("members.cancel")}
          </Button>
          <Button
            variant="primary"
            form="hx-invite-form"
            type="submit"
            disabled={!label.trim() || incomplete}
            loading={invite.isPending}
          >
            {t("members.invite.submit")}
          </Button>
        </>
      }
    >
      <form
        id="hx-invite-form"
        className="hx-members-form"
        onSubmit={(e) => {
          e.preventDefault();
          invite.mutate();
        }}
      >
        <p className="hx-note">{t("members.invite.what")}</p>
        <Input
          label={t("members.fields.label")}
          description={t("members.fields.labelHint")}
          value={label}
          maxLength={100}
          autoComplete="off"
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setLabel(e.target.value)}
        />
        {canAssign ? (
          <GrantFields value={grant} onChange={setGrant} />
        ) : (
          <Notice tone="warn">{t("members.invite.noRoles")}</Notice>
        )}
        <Select
          label={t("members.fields.expires")}
          items={INVITE_HOURS.map((h) => ({
            value: String(h),
            label: t("members.expires", { count: h < 48 ? h : h / 24, unit: h < 48 ? "hour" : "day" }),
          }))}
          value={String(hours)}
          onValueChange={(v: unknown) => setHours(Number(v) || 72)}
        />
        {invite.isError && <ApiErrorMessage error={invite.error as unknown as ApiError} />}
      </form>
    </Frame>
  );
}

/** The link, shown once. It cannot be read again afterwards; re-sending makes a new one. */
function IssuedDialog({ issued, onClose }: { issued: IssuedInvitation; onClose: () => void }) {
  const { t } = useTranslation();
  const [copied, copy] = useCopy();
  const link = inviteLink(issued.path);
  return (
    <Frame
      title={t("members.issued.title", { name: issued.invitation.label })}
      onClose={onClose}
      sticky
      actions={
        <Button variant="primary" onClick={onClose}>
          {t("members.issued.done")}
        </Button>
      }
    >
      <Notice tone="warn">{t("members.issued.once")}</Notice>
      <div className="hx-members-link">
        <code className="hx-mono" aria-label={t("members.issued.link")} tabIndex={0}>
          {link}
        </code>
        <Button variant="secondary" icon={<CopyIcon aria-hidden="true" />} onClick={() => void copy(link)}>
          {t(copied ? "members.issued.copied" : "members.issued.copy")}
        </Button>
      </div>
      <p className="hx-note">
        {t("members.issued.expires", { time: at(issued.invitation.expiresAt) ?? issued.invitation.expiresAt })}
      </p>
      <p className="hx-note">
        {t(`members.delivery.${issued.delivery}`, { defaultValue: t("members.delivery.manual") })}
      </p>
    </Frame>
  );
}

function WithdrawDialog({
  invitation,
  onClose,
  onDone,
}: {
  invitation: Invitation;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const withdraw = useMutation({
    mutationFn: () => membersApi.revokeInvitation(invitation.id),
    onSuccess: () => {
      onDone();
      onClose();
    },
  });
  return (
    <Frame
      title={t("members.withdraw.title", { name: invitation.label })}
      onClose={onClose}
      actions={
        <>
          <Button variant="secondary" onClick={onClose} disabled={withdraw.isPending}>
            {t("members.cancel")}
          </Button>
          <Button variant="destructive" loading={withdraw.isPending} onClick={() => withdraw.mutate()}>
            {t("members.withdraw.submit")}
          </Button>
        </>
      }
    >
      <p>{t("members.withdraw.what")}</p>
      {withdraw.isError && <ApiErrorMessage error={withdraw.error as unknown as ApiError} />}
    </Frame>
  );
}

/** Disabling says first what it ends, then shows what Core reports it did. */
function StatusDialog({ user, onClose, onDone }: { user: UserDetail; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const disabling = user.status === "active";
  const name = user.displayName || user.username;
  const [result, setResult] = useState<StatusChange | null>(null);
  const change = useMutation({
    mutationFn: () => membersApi.setStatus(user.id, !disabling),
    onSuccess: (r) => {
      onDone();
      if (disabling) setResult(r);
      else onClose();
    },
  });
  if (result) {
    return (
      <Frame
        title={t("members.statusDialog.doneTitle", { name })}
        onClose={onClose}
        actions={
          <Button variant="primary" onClick={onClose}>
            {t("members.issued.done")}
          </Button>
        }
      >
        <ul className="hx-members-result">
          <li>{t("members.statusDialog.sessions", { count: result.sessionsRevoked })}</li>
          <li>{t("members.statusDialog.tokens", { count: result.tokensRevoked })}</li>
          <li>{t("members.statusDialog.jobs", { count: (result.jobsCancelRequested ?? []).length })}</li>
        </ul>
        {(result.jobsCancelRequested ?? []).length > 0 && (
          <p className="hx-note">{t("members.statusDialog.jobsNote")}</p>
        )}
      </Frame>
    );
  }
  return (
    <Frame
      title={t(disabling ? "members.statusDialog.disableTitle" : "members.statusDialog.enableTitle", { name })}
      onClose={onClose}
      actions={
        <>
          <Button variant="secondary" onClick={onClose} disabled={change.isPending}>
            {t("members.cancel")}
          </Button>
          <Button
            variant={disabling ? "destructive" : "primary"}
            loading={change.isPending}
            onClick={() => change.mutate()}
          >
            {t(disabling ? "members.statusDialog.disable" : "members.statusDialog.enable", { name })}
          </Button>
        </>
      }
    >
      <p>{t(disabling ? "members.statusDialog.disableWhat" : "members.statusDialog.enableWhat")}</p>
      {change.isError && <ApiErrorMessage error={change.error as unknown as ApiError} />}
    </Frame>
  );
}

/** The roles an account holds, with remove on each and a form to add one. */
function RolesDialog({
  userId,
  fallback,
  names,
  onClose,
}: {
  userId: string;
  fallback: UserDetail;
  names: ReturnType<typeof useScopeNames>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const users = useQuery({ queryKey: memberKeys.users, queryFn: ({ signal }) => membersApi.users(signal) });
  const user = users.data?.items.find((u) => u.id === userId) ?? fallback;
  const name = user.displayName || user.username;
  const [grant, setGrant] = useState<{ role: string; kind: ScopeKind; id: string }>({
    role: "",
    kind: "global",
    id: "",
  });
  const g = toGrant(grant);
  const done = () => qc.invalidateQueries({ queryKey: memberKeys.all });
  const add = useMutation({
    mutationFn: () => membersApi.assign(userId, g!),
    onSuccess: () => {
      setGrant({ role: "", kind: "global", id: "" });
      void done();
    },
  });
  const remove = useMutation({ mutationFn: (id: string) => membersApi.unassign(userId, id), onSuccess: done });
  const lines = grantLines(user.assignments ?? [], names, t);
  return (
    <Frame
      title={t("members.roles.title", { name })}
      onClose={onClose}
      sticky={add.isPending || remove.isPending}
      actions={
        <Button variant="secondary" onClick={onClose}>
          {t("members.close")}
        </Button>
      }
    >
      {lines.length === 0 ? (
        <p className="hx-note">{t("members.roles.none")}</p>
      ) : (
        <ul className="hx-members-roles" aria-label={t("members.roles.current")}>
          {lines.map((l) => (
            <li key={l.key}>
              <span>
                {l.role} · {l.scope}
              </span>
              <Button
                variant="secondary"
                loading={remove.isPending && remove.variables === l.key}
                aria-label={t("members.roles.removeOf", { role: l.role, scope: l.scope })}
                onClick={() => remove.mutate(l.key)}
              >
                {t("members.roles.remove")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {remove.isError && <ApiErrorMessage error={remove.error as unknown as ApiError} />}
      <form
        className="hx-members-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (g) add.mutate();
        }}
      >
        <h3 className="hx-dialog-h3">{t("members.roles.add")}</h3>
        <GrantFields value={grant} onChange={setGrant} />
        {add.isError && <ApiErrorMessage error={add.error as unknown as ApiError} />}
        <div>
          <Button variant="primary" type="submit" disabled={!g} loading={add.isPending}>
            {t("members.roles.addSubmit")}
          </Button>
        </div>
      </form>
    </Frame>
  );
}
