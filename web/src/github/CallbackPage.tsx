import { LinkButton } from "@cloudflare/kumo/components/button";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { isApiError } from "../auth/api";
import { Notice } from "../auth/parts";
import { PageHead } from "../shell/PageShell";
import { StateBlock } from "../shell/PageStates";
import { useDocumentTitle } from "../shell/useDocumentTitle";
import { GH_CODE, githubApi, PURPOSE, type Completed } from "./api";
import { readCallback, type CallbackParams } from "./callback";
import { GitHubError } from "./parts";
import { CONNECTIONS_PATH } from "./paths";
import { authReasonKey, grantList } from "./status";
import "./github.css";

type Outcome = { kind: "done"; result: Completed } | { kind: "cancelled" } | { kind: "failed"; error: unknown };

/**
 * /sources/github/callback (GIT-015, GH-T01, GH-T14): GitHub sends the browser here with a one-time code and
 * state. They are read once, wiped from the address bar and history before anything else, and sent to Core in a
 * POST body; nothing is written to browser storage. A cancel on GitHub's side tells Core to drop the request.
 */
export function CallbackPage() {
  const { t } = useTranslation();
  useDocumentTitle(t("github.callback.title"));
  const [params] = useState(() => readCallback(window.location.search));
  const sent = useRef(false);
  const [result, setOutcome] = useState<Outcome | null>(null);
  const outcome: Outcome | null = params.state ? result : { kind: "failed", error: null };
  const run = useMutation({
    mutationFn: async (p: CallbackParams): Promise<Outcome> => {
      if (p.error) {
        if (p.state) await githubApi.cancel(p.state).catch(() => undefined);
        return { kind: "cancelled" };
      }
      const r = await githubApi.complete(p);
      return { kind: "done", result: r.result };
    },
    onSuccess: setOutcome,
    onError: (error) => setOutcome({ kind: "failed", error }),
  });

  useEffect(() => {
    window.history.replaceState(window.history.state, "", window.location.pathname);
    // The code works once: StrictMode's second effect run must not send it again.
    if (sent.current || !params.state) return;
    sent.current = true;
    run.mutate(params);
  }, [params, run]);

  return (
    <>
      <PageHead title={t("github.callback.title")} />
      {!outcome && (
        <p className="hx-note" role="status">
          {t("github.callback.working")}
        </p>
      )}
      {outcome?.kind === "done" && <Success result={outcome.result} />}
      {outcome?.kind === "cancelled" && (
        <StateBlock
          title={t("github.callback.cancelled")}
          detail={<p className="hx-note">{t("github.callback.unchanged")}</p>}
          actions={<BackButton />}
        />
      )}
      {outcome?.kind === "failed" && <Failure error={outcome.error} />}
    </>
  );
}

function BackButton() {
  const { t } = useTranslation();
  return (
    <LinkButton variant="secondary" href={CONNECTIONS_PATH}>
      {t("github.callback.back")}
    </LinkButton>
  );
}

function Success({ result }: { result: Completed }) {
  const { t } = useTranslation();
  const conns = result.connections ?? [];
  return (
    <section className="hx-gh-card">
      <Notice tone="ok">
        {result.purpose === PURPOSE.manifest
          ? t("github.callback.appCreated", { name: result.app?.name ?? "" })
          : t("github.callback.connected", { count: conns.length })}
      </Notice>
      {conns.map((c) => (
        <dl key={c.id} className="hx-gh-facts">
          <dt>{t("github.detail.account")}</dt>
          <dd>
            <span className="hx-mono">@{c.account.login}</span> · {t("github.accountId", { id: c.account.id })}
          </dd>
          <dt>{t("github.detail.kind")}</dt>
          <dd>{t(`github.kind.${c.kind}`, { defaultValue: c.kind })}</dd>
          <dt>{t("github.detail.grants")}</dt>
          <dd className="hx-mono">{grantList(c).join(", ") || t("github.access.none")}</dd>
        </dl>
      ))}
      <div className="hx-state-actions">
        <BackButton />
      </div>
    </section>
  );
}

function Failure({ error }: { error: unknown }) {
  const { t } = useTranslation();
  const reason = isApiError(error, GH_CODE.authInvalid) ? error.details.reason : undefined;
  const title = !error
    ? t("github.callback.missing")
    : reason !== undefined
      ? t(authReasonKey(reason))
      : t("github.callback.failed");
  return (
    <StateBlock
      title={title}
      detail={
        <>
          <p className="hx-note">{t("github.callback.unchanged")}</p>
          {error && reason === undefined ? <GitHubError error={error} /> : null}
        </>
      }
      actions={<BackButton />}
    />
  );
}
