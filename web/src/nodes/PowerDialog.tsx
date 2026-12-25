import { stateTone } from "../jobs/model";
import { Button } from "@cloudflare/kumo/components/button";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Notice } from "../auth/parts";
import { AppDialog } from "../components/AppDialog";
import { ConfirmDetails, ConfirmFacts } from "../components/ConfirmFacts";
import { StatusLabel } from "../components/StatusLabel";
import { UntrustedName } from "../components/UntrustedText";
import { APPROVALS_PATH, jobHref } from "../jobs/paths";
import { nodeKeys, nodesApi, powerApi, type Node, type PowerImpact, type PowerMode, type PowerPlan } from "./api";
import { NodeError } from "./parts";

/** A plan check's status as a pill tone (plans.CheckStatus). */
const TONE = { failed: "danger", high_risk: "danger", warning: "warn" } as const;

/** The same check id says two things: the server is known to be on this host (high risk), or it is not known. */
function checkKey(c: { id: string; status: string }): string {
  return c.id === "hosts-platform" && c.status === "high_risk" ? "hosts-platform-yes" : c.id;
}

function ImpactLists({ impact }: { impact: PowerImpact }) {
  const { t } = useTranslation();
  const jobs = impact.unfinishedJobs ?? [];
  const apps = impact.applications ?? [];
  return (
    <>
      <h3 className="hx-dialog-h3">{t("nodes.power.jobsCount", { count: jobs.length })}</h3>
      {jobs.length === 0 ? (
        <p className="hx-muted">{t("nodes.power.noJobs")}</p>
      ) : (
        <ul className="hx-job-list" aria-label={t("nodes.power.jobs")}>
          {jobs.map((j) => (
            <li key={j.id}>
              <Link to={jobHref(j.id)} className="hx-mono">
                {j.kind}
              </Link>
              <StatusLabel tone={stateTone(j.state)}>
                {t(`nodes.jobState.${j.state}`, { defaultValue: j.state })}
              </StatusLabel>
              <span className="hx-sub hx-mono">{j.id}</span>
            </li>
          ))}
        </ul>
      )}
      <h3 className="hx-dialog-h3">{t("nodes.power.appsCount", { count: apps.length })}</h3>
      {apps.length === 0 ? (
        <p className="hx-muted">{t("nodes.power.noApps")}</p>
      ) : (
        <ul className="hx-job-list" aria-label={t("nodes.power.apps")}>
          {apps.map((a) => (
            <li key={a.unitId}>
              <UntrustedName value={a.composeProject} className="hx-mono" />
              <span className="hx-sub hx-mono">{a.revision}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Stands for the names while the sentence is taken apart; visible, because hidden characters are marked. */
const APPS = "{apps}";

/** What is cut off, by name. What cannot be read is said to be unknown, never left out. */
function Interrupted({ mode, impact, failed }: { mode: PowerMode; impact?: PowerImpact; failed: boolean }) {
  const { t } = useTranslation();
  if (failed) return <>{t("nodes.power.interruptUnknown")}</>;
  if (!impact) return <>{t("nodes.power.reading")}</>;
  const jobs = impact.unfinishedJobs ?? [];
  const apps = impact.applications ?? [];
  const [before = "", after = ""] = t(`nodes.power.interruptApps.${mode}`, { apps: APPS }).split(APPS);
  return (
    <>
      <div>
        {apps.length === 0 ? (
          t("nodes.power.noApps")
        ) : (
          <>
            {before}
            {apps.map((a, i) => (
              <Fragment key={a.unitId}>
                {i > 0 && t("nodes.listSeparator")}
                <UntrustedName value={a.composeProject} />
              </Fragment>
            ))}
            {after}
          </>
        )}
      </div>
      <div>{jobs.length === 0 ? t("nodes.power.noJobs") : t("nodes.power.interruptJobs", { count: jobs.length })}</div>
      <div>{t("nodes.power.interruptOther")}</div>
    </>
  );
}

/**
 * Restart or power off one host (SYS-010). Three screens in one dialog: what the host is running, the plan
 * Core made from it with its checks, and where to follow the job. Nothing is sent to the host before the
 * plan is approved, and the plan is made only once the lists of what stops could be read.
 */
export function PowerDialog({
  node,
  mode,
  initialPlan,
  onReboot,
  onClose,
}: {
  node: Node;
  mode: PowerMode;
  /** A plan someone already made, opened from the approvals list: the dialog starts at its review. */
  initialPlan?: PowerPlan;
  /** Offers a restart instead of powering off, before a plan is made. */
  onReboot?: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const name = node.name || node.hostname || node.id;
  const impact = useQuery({
    queryKey: nodeKeys.powerImpact(node.id),
    queryFn: () => nodesApi.powerImpact(node.id),
  });
  const [plan, setPlan] = useState<PowerPlan | null>(initialPlan ?? null);
  const [jobId, setJobId] = useState<string | null>(null);
  const approved = useRef(initialPlan?.state === "approved");
  const requestId = useRef(crypto.randomUUID());
  const create = useMutation({
    mutationFn: () => powerApi.createPlan(node.id, mode),
    onSuccess: (r) => setPlan(r.plan),
  });
  const run = useMutation({
    mutationFn: async (pl: PowerPlan) => {
      // Approved once: a second press after a failed run goes straight to running it. The request id stays
      // the same too, so a run that did reach Core is answered with its job, not started twice.
      if (!approved.current) {
        await powerApi.approve(pl.id, pl.digest);
        approved.current = true;
      }
      return powerApi.execute(pl.id, pl.digest, requestId.current);
    },
    onSuccess: (r) => setJobId(r.jobId),
  });
  const verb = t(`nodes.power.verb.${mode}`);
  const step = jobId ? "sent" : plan ? "plan" : "impact";

  // One dialog for the three screens. When the screen changes, the button that was pressed is gone and the
  // focus would fall out of the dialog; it goes to the new screen instead, which also makes a screen reader
  // read it. A dialog opened straight at the plan (from the approvals list) keeps the focus the dialog gives it.
  const body = useRef<HTMLDivElement>(null);
  const shown = useRef(step);
  useEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    body.current?.focus();
  }, [step]);

  const checks = plan?.checks ?? [];
  const failed = checks.some((c) => c.status === "failed");
  const busy = create.isPending || run.isPending;

  const title =
    step === "sent"
      ? t("nodes.power.sentTitle", { verb, name })
      : step === "plan"
        ? t("nodes.power.planTitle", { verb, name })
        : t("nodes.power.title", { verb, name });

  const actions =
    step === "sent" ? (
      <Button variant="primary" onClick={onClose}>
        {t("nodes.done")}
      </Button>
    ) : (
      <>
        <Button variant="secondary" onClick={onClose} disabled={busy}>
          {t("nodes.cancel")}
        </Button>
        {mode === "poweroff" && step === "impact" && onReboot && (
          <Button variant="secondary" onClick={onReboot} disabled={busy}>
            {t("nodes.power.rebootInstead")}
          </Button>
        )}
        {step === "plan" ? (
          <Button
            variant="destructive"
            onClick={() => run.mutate(plan!)}
            disabled={failed || run.isPending}
            loading={run.isPending}
          >
            {verb}
          </Button>
        ) : (
          <Button
            variant="primary"
            onClick={() => create.mutate()}
            disabled={!impact.data || create.isPending}
            loading={create.isPending}
          >
            {t("nodes.power.makePlan")}
          </Button>
        )}
      </>
    );

  const facts = (
    <>
      <ConfirmFacts
        changes={t(`nodes.power.effect.${mode}`)}
        interrupts={<Interrupted mode={mode} impact={impact.data} failed={impact.isError} />}
        untouched={t("nodes.power.untouched")}
        undo={t(`nodes.power.undo.${mode}`)}
      />
      {impact.data && (
        <ConfirmDetails hint={t("nodes.power.detailsHint")}>
          <ImpactLists impact={impact.data} />
        </ConfirmDetails>
      )}
    </>
  );

  return (
    <AppDialog title={title} onClose={onClose} busy={busy} actions={actions}>
      <div ref={body} tabIndex={-1} role="group" className="hx-dialog-step" aria-label={title}>
        {step === "sent" && (
          <>
            <p>{t(`nodes.power.sent.${mode}`)}</p>
            <p>
              <Link className="hx-text-link" to={jobHref(jobId!)}>
                {t("nodes.power.followJob")}
              </Link>
            </p>
          </>
        )}
        {step === "plan" && (
          <>
            <p>{t(failed ? "nodes.power.planBlocked" : "nodes.power.planReady", { verb })}</p>
            {facts}
            {checks.length > 0 && (
              <ul className="hx-job-list" aria-label={t("nodes.power.checks")}>
                {checks.map((c) => (
                  <li key={c.id}>
                    <StatusLabel tone={TONE[c.status as keyof typeof TONE] ?? "info"}>
                      {t(`nodes.power.checkStatus.${c.status}`, { defaultValue: c.status })}
                    </StatusLabel>
                    <span>{t(`nodes.power.check.${checkKey(c)}`, { defaultValue: c.detail ?? c.id })}</span>
                  </li>
                ))}
              </ul>
            )}
            {run.error ? (
              <>
                <NodeError error={run.error} />
                <p className="hx-muted">
                  {t("nodes.power.approveElsewhere")}{" "}
                  <Link className="hx-text-link" to={APPROVALS_PATH}>
                    {t("nodes.power.approvals")}
                  </Link>
                </p>
              </>
            ) : null}
          </>
        )}
        {step === "impact" && (
          <>
            {mode === "poweroff" && <Notice tone="warn">{t("nodes.power.noRemoteOn")}</Notice>}
            {impact.data?.hostsPlatform === "yes" && <Notice tone="danger">{t("nodes.power.hostsPlatform")}</Notice>}
            {impact.data?.hostsPlatform === "unknown" && (
              <Notice tone="warn">{t("nodes.power.hostsPlatformUnknown")}</Notice>
            )}
            {facts}
            {impact.error ? (
              <>
                <Notice tone="danger">{t("nodes.power.impactUnreadable")}</Notice>
                <NodeError error={impact.error} />
              </>
            ) : null}
            <p className="hx-muted">{t("nodes.power.effectPlan")}</p>
            <NodeError error={create.error} />
          </>
        )}
      </div>
    </AppDialog>
  );
}
