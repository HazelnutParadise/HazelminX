import { Button } from "@cloudflare/kumo/components/button";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Notice } from "../auth/parts";
import { AppDialog } from "../components/AppDialog";
import { StatusPill } from "../components/StatusPill";
import { UntrustedName } from "../components/UntrustedText";
import { APPROVALS_PATH } from "../jobs/paths";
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
      {impact.hostsPlatform === "yes" && <Notice tone="danger">{t("nodes.power.hostsPlatform")}</Notice>}
      {impact.hostsPlatform === "unknown" && <Notice tone="warn">{t("nodes.power.hostsPlatformUnknown")}</Notice>}
      <h3 className="hx-dialog-h3">{t("nodes.power.jobsCount", { count: jobs.length })}</h3>
      {jobs.length === 0 ? (
        <p className="hx-muted">{t("nodes.power.noJobs")}</p>
      ) : (
        <ul className="hx-job-list" aria-label={t("nodes.power.jobs")}>
          {jobs.map((j) => (
            <li key={j.id}>
              <Link to={`/jobs/${encodeURIComponent(j.id)}`} className="hx-mono">
                {j.kind}
              </Link>
              <StatusPill tone="info">{t(`nodes.jobState.${j.state}`, { defaultValue: j.state })}</StatusPill>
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

/**
 * Restart or power off one host (SYS-010). Three screens in one dialog: what the host is running, the plan
 * Core made from it with its checks, and where to follow the job. Nothing is sent to the host before the
 * plan is approved, and the plan is made only once the lists of what stops could be read.
 */
export function PowerDialog({
  node,
  mode,
  initialPlan,
  onClose,
}: {
  node: Node;
  mode: PowerMode;
  /** A plan someone already made, opened from the approvals list: the dialog starts at its review. */
  initialPlan?: PowerPlan;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const name = node.name || node.hostname || node.id;
  const impact = useQuery({
    queryKey: nodeKeys.powerImpact(node.id),
    queryFn: () => nodesApi.powerImpact(node.id),
    enabled: !initialPlan,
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

  if (jobId) {
    return (
      <AppDialog
        title={t("nodes.power.sentTitle", { verb, name })}
        onClose={onClose}
        actions={
          <Button variant="primary" onClick={onClose}>
            {t("nodes.done")}
          </Button>
        }
      >
        <p>{t(`nodes.power.sent.${mode}`)}</p>
        <p>
          <Link to={`/jobs/${encodeURIComponent(jobId)}`}>{t("nodes.power.followJob")}</Link>
        </p>
      </AppDialog>
    );
  }

  if (plan) {
    const checks = plan.checks ?? [];
    const failed = checks.some((c) => c.status === "failed");
    return (
      <AppDialog
        title={t("nodes.power.planTitle", { verb, name })}
        onClose={onClose}
        busy={run.isPending}
        actions={
          <>
            <Button variant="secondary" onClick={onClose} disabled={run.isPending}>
              {t("nodes.cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={() => run.mutate(plan)}
              disabled={failed || run.isPending}
              loading={run.isPending}
            >
              {t("nodes.power.approveRun")}
            </Button>
          </>
        }
      >
        <p>{t(failed ? "nodes.power.planBlocked" : "nodes.power.planReady", { verb })}</p>
        {checks.length > 0 && (
          <ul className="hx-job-list" aria-label={t("nodes.power.checks")}>
            {checks.map((c) => (
              <li key={c.id}>
                <StatusPill tone={TONE[c.status as keyof typeof TONE] ?? "info"}>
                  {t(`nodes.power.checkStatus.${c.status}`, { defaultValue: c.status })}
                </StatusPill>
                <span>{t(`nodes.power.check.${checkKey(c)}`, { defaultValue: c.detail ?? c.id })}</span>
              </li>
            ))}
          </ul>
        )}
        {run.error ? (
          <>
            <NodeError error={run.error} />
            <p className="hx-muted">
              {t("nodes.power.approveElsewhere")} <Link to={APPROVALS_PATH}>{t("nodes.power.approvals")}</Link>
            </p>
          </>
        ) : null}
      </AppDialog>
    );
  }

  return (
    <AppDialog
      title={t("nodes.power.title", { verb, name })}
      onClose={onClose}
      busy={create.isPending}
      actions={
        <>
          <Button variant="secondary" onClick={onClose} disabled={create.isPending}>
            {t("nodes.cancel")}
          </Button>
          <Button
            variant="primary"
            onClick={() => create.mutate()}
            disabled={!impact.data || create.isPending}
            loading={create.isPending}
          >
            {t("nodes.power.makePlan")}
          </Button>
        </>
      }
    >
      <ul className="hx-consequences">
        <li>{t(`nodes.power.effect.${mode}`)}</li>
        <li>{t("nodes.power.effectJobs")}</li>
        <li>{t("nodes.power.effectPlan")}</li>
      </ul>
      {impact.isPending && <p className="hx-muted">{t("nodes.power.reading")}</p>}
      {impact.error ? (
        <>
          <Notice tone="danger">{t("nodes.power.impactUnreadable")}</Notice>
          <NodeError error={impact.error} />
        </>
      ) : null}
      {impact.data && <ImpactLists impact={impact.data} />}
      <NodeError error={create.error} />
    </AppDialog>
  );
}
