import { Button } from "@cloudflare/kumo/components/button";
import { Checkbox } from "@cloudflare/kumo/components/checkbox";
import { Dialog } from "@cloudflare/kumo/components/dialog";
import { Input } from "@cloudflare/kumo/components/input";
import { Select } from "@cloudflare/kumo/components/select";
import { Table } from "@cloudflare/kumo/components/table";
import { CopyIcon, PlusIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { apiFetch, type ApiError } from "../api/client";
import type { components } from "../api/schema.gen";
import { useCopy } from "../auth/hooks";
import { Notice } from "../auth/parts";
import { ReauthCancelled, useReauth } from "../auth/reauth";
import { useSession } from "../auth/session";
import { ApiErrorMessage } from "../components/RawMessage";
import { StatusPill, type StatusTone } from "../components/StatusPill";
import { activeLocale } from "../i18n";
import { formatRelative } from "../lib/time";
import { useNodeList } from "../nodes/hooks";
import { at } from "../nodes/status";
import { LoadFailure, PageSkeleton, StaleNote, StateBlock } from "../shell/PageStates";
import { useNow } from "../shell/useNow";
import type { Grant } from "./api";
import { expiryIn, grantLines } from "./model";
import "./members.css";

type S = components["schemas"];
type Token = S["Token"];
type Created = S["CreatedToken"];

const BASE = "/management/v1";
const tokensApi = {
  list: (signal?: AbortSignal) => apiFetch<{ tokens: Token[] }>(`${BASE}/tokens`, { signal }),
  create: (body: { name: string; expiresAt: string; grants: Grant[] }) =>
    apiFetch<Created>(`${BASE}/tokens`, { method: "POST", body }),
  revoke: (id: string) => apiFetch<void>(`${BASE}/tokens/${encodeURIComponent(id)}`, { method: "DELETE" }),
};
const tokenKeys = { list: ["tokens", "mine"] as const };

/** Lifetimes offered, in days (Core accepts one minute to 366 days and has no "never"). */
const TOKEN_DAYS = [7, 30, 90, 366] as const;

const TONE: Record<string, StatusTone> = { active: "ok", expired: "warn", revoked: "danger" };

/** 設定 › 開發者 (board E-Developer): the signed-in account's API tokens. */
export function TokensSection() {
  const { t } = useTranslation();
  const now = useNow(60_000);
  const list = useQuery({ queryKey: tokenKeys.list, queryFn: ({ signal }) => tokensApi.list(signal) });
  const nodes = useNodeList();
  const names = {
    node: new Map((nodes.data?.items ?? []).map((n) => [n.id, n.name || n.hostname || n.id])),
    project: new Map<string, string>(),
  };
  const [open, setOpen] = useState<
    { kind: "new" } | { kind: "created"; created: Created } | { kind: "revoke"; token: Token } | null
  >(null);
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: tokenKeys.list });

  if (list.isError && !list.data) {
    return (
      <LoadFailure
        title={t("tokens.listFailed")}
        error={list.error}
        impact={t("tokens.listFailedImpact")}
        onRetry={() => void list.refetch()}
        retrying={list.isFetching}
      />
    );
  }
  if (!list.data) return <PageSkeleton delayMs={400} />;
  const tokens = list.data.tokens;
  const add = (
    <Button variant="primary" icon={<PlusIcon aria-hidden="true" />} onClick={() => setOpen({ kind: "new" })}>
      {t("tokens.new.open")}
    </Button>
  );
  return (
    <section className="hx-panel" aria-labelledby="hx-tokens-title">
      {list.isError && (
        <StaleNote
          readAt={list.dataUpdatedAt}
          error={list.error}
          onRetry={() => void list.refetch()}
          retrying={list.isFetching}
        />
      )}
      <div className="hx-panel-head">
        <h2 id="hx-tokens-title" className="hx-members-head">
          {t("tokens.title", { count: tokens.length })}
        </h2>
        {add}
      </div>
      {tokens.length === 0 ? (
        <div className="hx-panel-body">
          <StateBlock title={t("tokens.empty.title")} detail={<p className="hx-note">{t("tokens.empty.detail")}</p>} />
        </div>
      ) : (
        <div className="hx-table-wrap">
          <Table className="hx-table hx-members">
            <Table.Header>
              <Table.Row>
                <Table.Head>{t("tokens.col.name")}</Table.Head>
                <Table.Head className="c4">{t("tokens.col.grants")}</Table.Head>
                <Table.Head className="c5">{t("tokens.col.lastUsed")}</Table.Head>
                <Table.Head>{t("tokens.col.expires")}</Table.Head>
                <Table.Head>
                  <span className="hx-visually-hidden">{t("members.col.actions")}</span>
                </Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {tokens.map((tok) => {
                const lines = grantLines(tok.grants ?? [], names, t);
                return (
                  <Table.Row key={tok.id}>
                    <Table.Cell>
                      <span className="hx-name">{tok.name}</span>
                      <div className="hx-sub hx-mono">hzx_…{tok.hint}</div>
                    </Table.Cell>
                    <Table.Cell className="c4">
                      <ul className="hx-members-grants">
                        {lines.map((l) => (
                          <li key={l.key}>
                            {l.role} · {l.scope}
                          </li>
                        ))}
                      </ul>
                    </Table.Cell>
                    <Table.Cell className="c5">
                      {tok.lastUsedAt ? (
                        <time dateTime={tok.lastUsedAt} title={at(tok.lastUsedAt)}>
                          {formatRelative(tok.lastUsedAt, now, activeLocale(), t("jobs.justNow"))}
                        </time>
                      ) : (
                        <span className="hx-muted">{t("tokens.neverUsed")}</span>
                      )}
                    </Table.Cell>
                    <Table.Cell>
                      {tok.state === "active" ? (
                        <time dateTime={tok.expiresAt}>{at(tok.expiresAt)}</time>
                      ) : (
                        <StatusPill tone={TONE[tok.state] ?? "danger"}>
                          {t(`tokens.state.${tok.state}`, { defaultValue: tok.state })}
                        </StatusPill>
                      )}
                    </Table.Cell>
                    <Table.Cell className="hx-acts">
                      {tok.state === "active" && (
                        <Button
                          variant="secondary"
                          aria-label={t("tokens.revoke.of", { name: tok.name })}
                          onClick={() => setOpen({ kind: "revoke", token: tok })}
                        >
                          {t("tokens.revoke.open")}
                        </Button>
                      )}
                    </Table.Cell>
                  </Table.Row>
                );
              })}
            </Table.Body>
          </Table>
        </div>
      )}
      {open?.kind === "new" && (
        <NewTokenDialog
          names={names}
          onClose={() => setOpen(null)}
          onCreated={(created) => {
            setOpen({ kind: "created", created });
            void refresh();
          }}
        />
      )}
      {open?.kind === "created" && <CreatedDialog created={open.created} onClose={() => setOpen(null)} />}
      {open?.kind === "revoke" && <RevokeDialog token={open.token} onClose={() => setOpen(null)} onDone={refresh} />}
    </section>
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

/** A token can carry only what the account itself holds, so the choices are the account's own roles. */
function NewTokenDialog({
  names,
  onClose,
  onCreated,
}: {
  names: { node: Map<string, string>; project: Map<string, string> };
  onClose: () => void;
  onCreated: (c: Created) => void;
}) {
  const { t } = useTranslation();
  const session = useSession();
  const reauth = useReauth();
  const own = session.status === "signed-in" ? session.session.assignments : [];
  const lines = grantLines(own, names, t);
  const [name, setName] = useState("");
  const [days, setDays] = useState<number>(30);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const create = useMutation({
    mutationFn: () =>
      reauth(
        () =>
          tokensApi.create({
            name: name.trim(),
            expiresAt: expiryIn(days * 24, new Date()),
            grants: own.filter((a) => picked.has(a.id)).map((a) => ({ role: a.role, scope: a.scope })),
          }),
        t("tokens.new.reauth"),
      ),
    onSuccess: onCreated,
    // The answer holds the token: do not keep it in the query cache after this dialog is gone.
    gcTime: 0,
  });
  const error = create.error instanceof ReauthCancelled ? null : create.error;
  return (
    <Frame
      title={t("tokens.new.title")}
      onClose={onClose}
      sticky={name !== "" || create.isPending}
      actions={
        <>
          <Button variant="secondary" onClick={onClose} disabled={create.isPending}>
            {t("members.cancel")}
          </Button>
          <Button
            variant="primary"
            form="hx-token-form"
            type="submit"
            disabled={!name.trim() || picked.size === 0}
            loading={create.isPending}
          >
            {t("tokens.new.submit")}
          </Button>
        </>
      }
    >
      <form
        id="hx-token-form"
        className="hx-members-form"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <Input
          label={t("tokens.fields.name")}
          description={t("tokens.fields.nameHint")}
          value={name}
          maxLength={100}
          autoComplete="off"
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setName(e.target.value)}
        />
        <fieldset className="hx-tokens-grants">
          <legend>{t("tokens.fields.grants")}</legend>
          <p className="hx-note">{t("tokens.fields.grantsHint")}</p>
          {lines.length === 0 && <Notice tone="warn">{t("tokens.new.noRoles")}</Notice>}
          {lines.map((l) => (
            <Checkbox
              key={l.key}
              label={`${l.role} · ${l.scope}`}
              checked={picked.has(l.key)}
              onCheckedChange={(v: boolean) => {
                const next = new Set(picked);
                if (v === true) next.add(l.key);
                else next.delete(l.key);
                setPicked(next);
              }}
            />
          ))}
        </fieldset>
        <Select
          label={t("tokens.fields.expires")}
          items={TOKEN_DAYS.map((d) => ({ value: String(d), label: t("tokens.days", { count: d }) }))}
          value={String(days)}
          onValueChange={(v: unknown) => setDays(Number(v) || 30)}
        />
        {error ? <ApiErrorMessage error={error as unknown as ApiError} /> : null}
      </form>
    </Frame>
  );
}

function CreatedDialog({ created, onClose }: { created: Created; onClose: () => void }) {
  const { t } = useTranslation();
  const [copied, copy] = useCopy();
  return (
    <Frame
      title={t("tokens.created.title", { name: created.token.name })}
      onClose={onClose}
      sticky
      actions={
        <Button variant="primary" onClick={onClose}>
          {t("members.issued.done")}
        </Button>
      }
    >
      <Notice tone="warn">{t("tokens.created.once")}</Notice>
      <div className="hx-members-link">
        <code className="hx-mono" tabIndex={0}>
          {created.secret}
        </code>
        <Button variant="secondary" icon={<CopyIcon aria-hidden="true" />} onClick={() => void copy(created.secret)}>
          {t(copied ? "members.issued.copied" : "members.issued.copy")}
        </Button>
      </div>
      <p className="hx-note">{t("tokens.created.use")}</p>
      <p className="hx-note">
        {t("members.issued.expires", { time: at(created.token.expiresAt) ?? created.token.expiresAt })}
      </p>
    </Frame>
  );
}

function RevokeDialog({ token, onClose, onDone }: { token: Token; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const revoke = useMutation({
    mutationFn: () => tokensApi.revoke(token.id),
    onSuccess: () => {
      onDone();
      onClose();
    },
  });
  return (
    <Frame
      title={t("tokens.revoke.title", { name: token.name })}
      onClose={onClose}
      actions={
        <>
          <Button variant="secondary" onClick={onClose} disabled={revoke.isPending}>
            {t("members.cancel")}
          </Button>
          <Button variant="destructive" loading={revoke.isPending} onClick={() => revoke.mutate()}>
            {t("tokens.revoke.submit")}
          </Button>
        </>
      }
    >
      <p>{t("tokens.revoke.what")}</p>
      {revoke.isError && <ApiErrorMessage error={revoke.error as unknown as ApiError} />}
    </Frame>
  );
}
