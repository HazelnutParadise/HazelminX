import { Button } from "@cloudflare/kumo/components/button";
import { LIST_QUERY_KIND } from "../lists/api";
import { ListQueryResult } from "../lists/ListQueryResult";
import { Dialog } from "@cloudflare/kumo/components/dialog";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { ApiError } from "../api/client";
import { KeepFocusInside } from "../components/KeepFocusInside";
import { ApiErrorMessage, RawMessage } from "../components/RawMessage";
import { StatusLabel } from "../components/StatusLabel";
import { AnsiLog, UntrustedName } from "../components/UntrustedText";
import { usePermission } from "../nodes/hooks";
import { useNow } from "../shell/useNow";
import { groupOf, jobKeys, jobsApi, type Job, type Step } from "./api";
import { JOB_REFRESH_MS, PLATFORM_WRITE, useJob } from "./hooks";
import {
  formatDuration,
  kindLabel,
  stateLabel,
  stateTone,
  stepProgress,
  stepSeconds,
  stepTone,
  targetOf,
} from "./model";
import "./jobs.css";

/**
 * One job (board E-Job 工作面板): where it is, how long each step took, what the running step last said, and
 * for a job that did not finish, what happened and what to do. Closing the panel never stops the job.
 */
export function JobPanel({ jobId, onClose }: { jobId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const job = useJob(jobId);
  const j = job.data?.job;
  const title = j ? [kindLabel(j.kind, t), targetOf(j)].filter(Boolean).join(" ") : t("jobs.panel.title");
  return (
    <Dialog.Root open onOpenChange={(open: boolean) => !open && onClose()}>
      <Dialog className="hx-dialog hx-job-panel" size="lg">
        <KeepFocusInside />
        <Dialog.Title className="hx-dialog-title">
          <UntrustedName value={title} />
        </Dialog.Title>
        <div className="hx-dialog-body">
          {j ? (
            <JobBody job={j} />
          ) : job.isError ? (
            <ApiErrorMessage error={job.error as ApiError} />
          ) : (
            <p className="hx-note" role="status">
              {t("loading")}
            </p>
          )}
        </div>
        <div className="hx-dialog-actions">
          {j && <CancelButton job={j} />}
          <Button variant="secondary" onClick={onClose}>
            {t("jobs.panel.close")}
          </Button>
        </div>
      </Dialog>
    </Dialog.Root>
  );
}

function JobBody({ job: j }: { job: Job }) {
  const { t } = useTranslation();
  const active = groupOf(j.state) === "active";
  const now = useNow(active ? 1_000 : 60_000);
  const started = j.startedAt ?? j.createdAt;
  const total = stepSeconds({ startedAt: started, finishedAt: j.finishedAt } as Step, now);
  const d = j.diagnostics;
  return (
    <>
      <p className="hx-job-summary">
        <StatusLabel tone={stateTone(j.state)}>{stateLabel(j.state, t)}</StatusLabel>
        {stepProgress(j, t) && <span>{stepProgress(j, t)}</span>}
        {total !== undefined && (
          <span className="hx-muted">
            {t(active ? "jobs.panel.elapsed" : "jobs.panel.took", { time: formatDuration(total, t) })}
          </span>
        )}
      </p>
      {j.cancelRequested && active && <p className="hx-note">{t("jobs.panel.cancelRequested")}</p>}
      {(j.steps ?? []).length > 0 && (
        <ol className="hx-job-steps" aria-label={t("jobs.panel.steps")}>
          {j.steps.map((s) => (
            <StepRow key={s.index} step={s} now={now} current={active && s.index === j.currentStep} />
          ))}
        </ol>
      )}
      {!active && groupOf(j.state) === "failed" && (
        <section className="hx-job-problem" aria-label={t("jobs.problem.title")}>
          <RawMessage
            summary={t(`jobs.problem.state.${j.state}`, { defaultValue: t("jobs.problem.state.failed") })}
            raw={[d?.errorSummary ?? j.stateReason ?? "", d?.cause ? `cause: ${d.cause}` : "", ...(d?.residue ?? [])]
              .filter(Boolean)
              .join("\n")}
            source={t("errorReport.server")}
            meta={j.errorCode}
            defaultOpen
          />
          {(d?.suggestedActions ?? []).length > 0 && (
            <>
              <h3 className="hx-job-h3">{t("jobs.problem.next")}</h3>
              <ul className="hx-job-actions">
                {(d?.suggestedActions ?? []).map((a) => (
                  <li key={a}>{t(`jobs.action.${a}`, { defaultValue: a })}</li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
      {(j.completion?.checks ?? []).length > 0 && (
        <ul className="hx-job-checks" aria-label={t("jobs.panel.checks")}>
          {(j.completion?.checks ?? []).map((c) => (
            <li key={c.name}>
              <StatusLabel tone={c.passed ? "ok" : c.required ? "danger" : "warn"}>
                {t(c.passed ? "jobs.check.passed" : "jobs.check.failed")}
              </StatusLabel>
              <span className="hx-mono">{c.detail ? `${c.name} · ${c.detail}` : c.name}</span>
            </li>
          ))}
        </ul>
      )}
      {active && <p className="hx-note">{t("jobs.panel.keepsRunning")}</p>}
      {j.kind === LIST_QUERY_KIND && <ListQueryResult jobId={j.id} finished={j.state === "succeeded"} />}
      <FullOutput job={j} />
      <p className="hx-note hx-mono">{j.id}</p>
    </>
  );
}

function StepRow({ step: s, now, current }: { step: Step; now: Date; current: boolean }) {
  const { t } = useTranslation();
  const secs = stepSeconds(s, now);
  const tail = (s.logTail ?? []).slice(-3);
  return (
    <li aria-current={current ? "step" : undefined}>
      <div className="hx-job-step">
        <StatusLabel tone={stepTone(s.status)}>{t(`jobs.step.${s.status}`, { defaultValue: s.status })}</StatusLabel>
        <UntrustedName className="hx-job-step-name" value={s.name} />
        {secs !== undefined && s.status !== "running" && <span className="hx-muted">{formatDuration(secs, t)}</span>}
      </div>
      {current && tail.length > 0 && (
        <AnsiLog className="hx-job-tail" label={t("jobs.panel.lastOutput")} lines={tail} />
      )}
      {s.waitReason && <p className="hx-note">{s.waitReason}</p>}
      {s.error && (
        <p className="hx-job-step-error">
          <span className="hx-mono">{s.error.code}</span> · <span lang="en">{s.error.summary}</span>
        </p>
      )}
    </li>
  );
}

/** Everything every step printed, folded away until asked for. */
function FullOutput({ job: j }: { job: Job }) {
  const { t } = useTranslation();
  const steps = (j.steps ?? []).filter((s) => (s.logTail ?? []).length > 0 || (s.error?.evidence ?? []).length > 0);
  if (steps.length === 0) return null;
  return (
    <details className="hx-job-output">
      <summary>{t("jobs.panel.fullOutput")}</summary>
      {steps.map((s) => (
        <div key={s.index}>
          <h3 className="hx-job-h3">
            <UntrustedName value={s.name} />
          </h3>
          <AnsiLog lines={[...(s.logTail ?? []), ...(s.error?.evidence ?? [])]} />
          {(s.logsDropped ?? 0) > 0 && <p className="hx-note">{t("jobs.panel.dropped", { count: s.logsDropped })}</p>}
        </div>
      ))}
    </details>
  );
}

/** Asks Core to stop the job. Core answers whether it stopped or only took the request. */
function CancelButton({ job: j }: { job: Job }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const allowed = usePermission(PLATFORM_WRITE)();
  const cancel = useMutation({
    mutationFn: () => jobsApi.cancel(j.id),
    onSettled: () => qc.invalidateQueries({ queryKey: jobKeys.all }),
  });
  if (groupOf(j.state) !== "active" || j.cancelRequested) return null;
  const reason = !j.cancellable
    ? t("jobs.cancel.notNow")
    : allowed === false
      ? t("jobs.cancel.noPermission")
      : undefined;
  return (
    <span className="hx-job-cancel">
      {cancel.isError && <ApiErrorMessage error={cancel.error as unknown as ApiError} />}
      {reason && (
        <span className="hx-note" id={`hx-job-cancel-why-${j.id}`}>
          {reason}
        </span>
      )}
      <Button
        variant="destructive"
        disabled={!!reason || allowed === undefined}
        loading={cancel.isPending}
        aria-describedby={reason ? `hx-job-cancel-why-${j.id}` : undefined}
        onClick={() => cancel.mutate()}
      >
        {t("jobs.cancel.button", { what: kindLabel(j.kind, t) })}
      </Button>
    </span>
  );
}

export { JOB_REFRESH_MS };
