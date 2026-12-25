import { DialogShell } from "../components/AppDialog";
import { useDialogDirty } from "../components/dialogDirty";
import { Button } from "@cloudflare/kumo/components/button";
import { Checkbox } from "@cloudflare/kumo/components/checkbox";
import { Input, InputArea } from "@cloudflare/kumo/components/input";
import { Table } from "@cloudflare/kumo/components/table";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Notice } from "../auth/parts";
import { StatusLabel, type StatusTone } from "../components/StatusLabel";
import { GuardedButton, Panel, When } from "../projects/parts";
import {
  APP_CAPABILITIES,
  followAuthorization,
  githubApi,
  githubKeys,
  type AppCapability,
  type GitHubApp,
} from "./api";
import { useGitHubPermissions } from "./hooks";
import { GitHubError } from "./parts";

const NEED_MANAGE = "platform:write";

/**
 * The GitHub Apps registered here (GIT-013): created on GitHub through the guided manifest or entered by hand,
 * and the two separate reachability checks of each (GIT-031). Registering and removing needs platform:write.
 */
export function AppsPanel() {
  const { t } = useTranslation();
  const perms = useGitHubPermissions();
  const apps = useQuery({ queryKey: githubKeys.apps, queryFn: githubApi.apps, enabled: perms.use === true });
  const [adding, setAdding] = useState(false);
  const [checking, setChecking] = useState<GitHubApp | null>(null);
  const [removing, setRemoving] = useState<GitHubApp | null>(null);
  const items = apps.data?.items ?? [];
  const need = t("github.need", { action: NEED_MANAGE });
  return (
    <Panel
      id="hx-gh-apps"
      title={t("github.apps.title")}
      extra={
        <GuardedButton allowed={perms.manage} need={need} onClick={() => setAdding(true)}>
          {t("github.apps.add")}
        </GuardedButton>
      }
    >
      <p className="hx-panel-note hx-note">{t("github.apps.detail")}</p>
      {apps.isError ? (
        <div className="hx-panel-body">
          <GitHubError error={apps.error} />
        </div>
      ) : (
        <div className="hx-table-wrap">
          <Table className="hx-table hx-stack-sm">
            <Table.Header>
              <Table.Row>
                <Table.Head>{t("github.apps.col.app")}</Table.Head>
                <Table.Head>{t("github.apps.col.permissions")}</Table.Head>
                <Table.Head>{t("github.apps.col.added")}</Table.Head>
                <Table.Head>
                  <span className="hx-visually-hidden">{t("github.col.actions")}</span>
                </Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {apps.data && items.length === 0 && (
                <Table.Row>
                  <Table.Cell colSpan={4} className="hx-muted-cell">
                    {t("github.apps.none")}
                  </Table.Cell>
                </Table.Row>
              )}
              {items.map((a) => (
                <Table.Row key={a.id}>
                  <Table.Cell>
                    <div className="hx-gh-account">
                      <strong>{a.name}</strong>
                      <span className="hx-gh-sub">
                        <span className="hx-mono">@{a.owner.login}</span> · {t(`github.apps.source.${a.source}`)}
                      </span>
                    </div>
                  </Table.Cell>
                  <Table.Cell>
                    <span className="hx-mono hx-gh-sub">
                      {Object.entries(a.permissions ?? {})
                        .map(([k, v]) => `${k}:${v}`)
                        .sort()
                        .join(", ")}
                    </span>
                  </Table.Cell>
                  <Table.Cell>
                    <When iso={a.createdAt} />
                  </Table.Cell>
                  <Table.Cell className="hx-gh-actions">
                    <div className="hx-gh-actions-row">
                      <Button variant="secondary" onClick={() => setChecking(a)}>
                        {t("github.apps.reach")}
                      </Button>
                      <GuardedButton
                        allowed={perms.manage}
                        need={need}
                        variant="secondary-destructive"
                        onClick={() => setRemoving(a)}
                      >
                        {t("github.action.delete")}
                      </GuardedButton>
                    </div>
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </div>
      )}
      {adding && <AddAppDialog onClose={() => setAdding(false)} />}
      {checking && <ReachabilityDialog app={checking} onClose={() => setChecking(null)} />}
      {removing && <RemoveAppDialog app={removing} onClose={() => setRemoving(null)} />}
    </Panel>
  );
}

function Frame({
  title,
  busy = false,
  onClose,
  children,
}: {
  title: string;
  busy?: boolean;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <DialogShell title={title} onClose={onClose} busy={busy} size="lg">
      {children}
    </DialogShell>
  );
}

function AddAppDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [way, setWay] = useState<"guided" | "manual">("guided");
  return (
    <Frame title={t("github.apps.addTitle")} onClose={onClose}>
      <div className="hx-dialog-body">
        <div className="hx-chips" role="group" aria-label={t("github.apps.way")}>
          {(["guided", "manual"] as const).map((w) => (
            <button key={w} type="button" className="hx-chip" aria-pressed={way === w} onClick={() => setWay(w)}>
              {t(`github.apps.${w}`)}
            </button>
          ))}
        </div>
      </div>
      {way === "guided" ? <GuidedApp onClose={onClose} /> : <ManualApp onClose={onClose} />}
    </Frame>
  );
}

/** Each extra capability and what it is for; reading alone needs none of them and uses periodic checks. */
function GuidedApp({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState("HazelminX");
  const [org, setOrg] = useState("");
  const [caps, setCaps] = useState<AppCapability[]>([]);
  const [webhookUrl, setWebhookUrl] = useState("");
  useDialogDirty(name !== "HazelminX" || org !== "" || caps.length > 0 || webhookUrl !== "");
  const start = useMutation({
    mutationFn: async () => {
      const r = await githubApi.startManifest({
        name: name.trim(),
        organization: org.trim(),
        capabilities: caps,
        webhookUrl: caps.includes("webhook") ? webhookUrl.trim() : "",
      });
      followAuthorization(r.authorization);
    },
  });
  const toggle = (c: AppCapability, on: boolean) => setCaps((xs) => (on ? [...xs, c] : xs.filter((x) => x !== c)));
  const valid = name.trim() !== "" && (!caps.includes("webhook") || webhookUrl.trim() !== "");
  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        start.mutate();
      }}
    >
      <div className="hx-dialog-body hx-form">
        <p className="hx-note">{t("github.apps.guidedDetail")}</p>
        <Input
          label={t("github.apps.name")}
          value={name}
          autoComplete="off"
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setName(e.target.value)}
        />
        <Input
          label={t("github.apps.org")}
          value={org}
          autoComplete="off"
          className="hx-mono"
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setOrg(e.target.value)}
          description={t("github.apps.orgHint")}
        />
        <fieldset className="hx-gh-fieldset">
          <legend>{t("github.apps.extra")}</legend>
          <p className="hx-note">{t("github.apps.readOnly")}</p>
          {APP_CAPABILITIES.map((c) => (
            <div key={c} className="hx-gh-cap">
              <Checkbox
                label={t(`github.apps.cap.${c}`)}
                checked={caps.includes(c)}
                onCheckedChange={(v: boolean) => toggle(c, v)}
              />
              <span className="hx-gh-sub">{t(`github.apps.capWhy.${c}`)}</span>
            </div>
          ))}
          {caps.includes("webhook") && (
            <Input
              label={t("github.apps.webhookUrl")}
              value={webhookUrl}
              autoComplete="off"
              className="hx-mono"
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => setWebhookUrl(e.target.value)}
              description={t("github.apps.webhookUrlHint")}
            />
          )}
        </fieldset>
        <GitHubError error={start.error} />
      </div>
      <div className="hx-dialog-actions">
        <Button variant="secondary" onClick={onClose} disabled={start.isPending}>
          {t("github.cancel")}
        </Button>
        <Button variant="primary" type="submit" disabled={!valid} loading={start.isPending}>
          {t("github.apps.toGitHub")}
        </Button>
      </div>
    </form>
  );
}

const EMPTY_MANUAL = { name: "", appId: "", clientId: "", clientSecret: "", privateKey: "", webhookSecret: "" };

/** App settings typed in from GitHub's App page. Secrets go to Core once and are cleared from the form. */
function ManualApp({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [f, setF] = useState(EMPTY_MANUAL);
  useDialogDirty(f !== EMPTY_MANUAL);
  const save = useMutation({
    mutationFn: (v: typeof EMPTY_MANUAL) =>
      githubApi.createApp({
        name: v.name.trim(),
        appId: Number(v.appId),
        clientId: v.clientId.trim(),
        clientSecret: v.clientSecret,
        privateKey: v.privateKey,
        webhookSecret: v.webhookSecret,
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: githubKeys.apps });
      onClose();
    },
  });
  const set = (k: keyof typeof EMPTY_MANUAL) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setF((x) => ({ ...x, [k]: e.target.value }));
  const valid = /^\d+$/.test(f.appId.trim()) && f.clientId.trim() && f.clientSecret && f.privateKey;
  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        const v = f;
        setF((x) => ({ ...x, clientSecret: "", privateKey: "", webhookSecret: "" }));
        save.mutate(v);
      }}
    >
      <div className="hx-dialog-body hx-form">
        <p className="hx-note">{t("github.apps.manualDetail")}</p>
        <Input label={t("github.apps.name")} value={f.name} autoComplete="off" onChange={set("name")} />
        <Input
          label={t("github.apps.appId")}
          value={f.appId}
          inputMode="numeric"
          autoComplete="off"
          className="hx-mono"
          onChange={set("appId")}
        />
        <Input
          label={t("github.apps.clientId")}
          value={f.clientId}
          autoComplete="off"
          className="hx-mono"
          onChange={set("clientId")}
        />
        <Input
          label={t("github.apps.clientSecret")}
          type="password"
          value={f.clientSecret}
          autoComplete="off"
          className="hx-mono"
          onChange={set("clientSecret")}
        />
        <InputArea
          label={t("github.apps.privateKey")}
          value={f.privateKey}
          spellCheck={false}
          className="hx-mono"
          rows={4}
          onChange={set("privateKey")}
          description={t("github.apps.privateKeyHint")}
        />
        <Input
          label={t("github.apps.webhookSecret")}
          type="password"
          value={f.webhookSecret}
          autoComplete="off"
          className="hx-mono"
          onChange={set("webhookSecret")}
          description={t("github.apps.webhookSecretHint")}
        />
        <GitHubError error={save.error} />
      </div>
      <div className="hx-dialog-actions">
        <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
          {t("github.cancel")}
        </Button>
        <Button variant="primary" type="submit" disabled={!valid} loading={save.isPending}>
          {t("github.apps.check")}
        </Button>
      </div>
    </form>
  );
}

const CALLBACK_TONE: Record<string, StatusTone> = { configured: "ok", "not-configured": "warn" };
const WEBHOOK_TONE: Record<string, StatusTone> = {
  delivered: "ok",
  "no-deliveries": "off",
  "not-configured": "off",
  failing: "danger",
  unknown: "warn",
};

/** GIT-031: the browser callback and the webhook are checked and shown apart; nothing is made public. */
function ReachabilityDialog({ app, onClose }: { app: GitHubApp; onClose: () => void }) {
  const { t } = useTranslation();
  const r = useQuery({ queryKey: githubKeys.reachability(app.id), queryFn: () => githubApi.reachability(app.id) });
  const data = r.data?.reachability;
  return (
    <Frame title={t("github.reach.title", { name: app.name })} onClose={onClose}>
      <div className="hx-dialog-body hx-gh-reach">
        {r.isPending && <p className="hx-note">{t("loading")}</p>}
        <GitHubError error={r.error} />
        {data && (
          <>
            <section className="hx-gh-card" aria-labelledby="hx-gh-reach-cb">
              <h3 id="hx-gh-reach-cb">{t("github.reach.callback")}</h3>
              <StatusLabel tone={CALLBACK_TONE[data.browserCallback.status] ?? "info"}>
                {t(`github.reach.cb.${data.browserCallback.status}`, { defaultValue: data.browserCallback.status })}
              </StatusLabel>
              {data.browserCallback.callbackUrl && (
                <p className="hx-mono hx-gh-sub">{data.browserCallback.callbackUrl}</p>
              )}
              {data.browserCallback.status === "configured" && !data.browserCallback.requestHostMatches && (
                <p className="hx-note">{t("github.reach.otherHost")}</p>
              )}
              {data.browserCallback.status !== "configured" && <p className="hx-note">{t("github.reach.noPublic")}</p>}
            </section>
            <section className="hx-gh-card" aria-labelledby="hx-gh-reach-wh">
              <h3 id="hx-gh-reach-wh">{t("github.reach.webhook")}</h3>
              <StatusLabel tone={WEBHOOK_TONE[data.webhook.status] ?? "info"}>
                {t(`github.reach.wh.${data.webhook.status}`, { defaultValue: data.webhook.status })}
              </StatusLabel>
              {data.webhook.url && <p className="hx-mono hx-gh-sub">{data.webhook.url}</p>}
              {data.webhook.lastDelivery && (
                <p className="hx-gh-sub">
                  {t("github.reach.last", {
                    event: data.webhook.lastDelivery.event,
                    status: data.webhook.lastDelivery.status_code,
                  })}{" "}
                  <When iso={data.webhook.lastDelivery.delivered_at} />
                </p>
              )}
            </section>
            {data.pollingAvailable && <Notice tone="info">{t("github.reach.polling")}</Notice>}
          </>
        )}
      </div>
      <div className="hx-dialog-actions">
        <Button variant="secondary" onClick={onClose}>
          {t("github.close")}
        </Button>
      </div>
    </Frame>
  );
}

function RemoveAppDialog({ app, onClose }: { app: GitHubApp; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const del = useMutation({
    mutationFn: () => githubApi.deleteApp(app.id),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: githubKeys.apps });
      onClose();
    },
  });
  return (
    <Frame title={t("github.apps.removeTitle", { name: app.name })} busy={del.isPending} onClose={onClose}>
      <div className="hx-dialog-body">
        <p>{t("github.apps.removeDetail")}</p>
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
    </Frame>
  );
}
