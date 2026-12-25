import { Button } from "@cloudflare/kumo/components/button";
import { InputArea } from "@cloudflare/kumo/components/input";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { apiFetch } from "../../api/client";
import { isApiError } from "../../auth/api";
import { Notice } from "../../auth/parts";
import { AppDialog } from "../../components/AppDialog";
import { ConfirmDetails, ConfirmFacts } from "../../components/ConfirmFacts";
import { RawMessage } from "../../components/RawMessage";
import { StatusLabel } from "../../components/StatusLabel";
import { AnsiLog, UntrustedName } from "../../components/UntrustedText";
import { useJob } from "../../jobs/hooks";
import { groupOf } from "../../jobs/api";
import { stateLabel, stateTone } from "../../jobs/model";
import { APPROVALS_PATH } from "../../jobs/paths";
import type { Node } from "../api";
import { NodeError } from "../parts";
import { unitKeys, unitsApi, type UnitConfig, type UnitPlan } from "./api";
import { backupPath, diffLines, hasFailed, shortName } from "./model";
import { ReadFailed } from "./parts";
import { useMayApprove, useRunPlan, useStepFocus } from "./hooks";
import { PlanChecks, RunError } from "./plan";
import "../../projects/projects.css";

/** Before and after, setting by setting. A value that can be a password is named, not shown. */
function Difference({ plan }: { plan: UnitPlan }) {
  const { t } = useTranslation();
  const lines = diffLines(plan);
  if (lines.length === 0) return <p className="hx-muted">{t("nodes.system.settings.noDiff")}</p>;
  return (
    <ul className="hx-diff" aria-label={t("nodes.system.settings.diff")}>
      {lines.map((l, i) => (
        <li key={i} className={l.op === "remove" ? "is-removed" : "is-added"}>
          <span aria-hidden="true">{l.op === "remove" ? "−" : "+"}</span>
          <span className="hx-visually-hidden">
            {t(l.op === "remove" ? "nodes.system.settings.removed" : "nodes.system.settings.added")}
          </span>
          {l.text === undefined ? (
            <span>
              <UntrustedName value={l.path} /> <em>{t("nodes.system.settings.hidden")}</em>
            </span>
          ) : (
            <UntrustedName value={l.text} />
          )}
        </li>
      ))}
    </ul>
  );
}

/** What became of the change, read from its job: whether it was applied and where the earlier file is kept. */
function Outcome({ jobId }: { jobId: string }) {
  const { t } = useTranslation();
  const job = useJob(jobId).data?.job;
  const done = job && groupOf(job.state) !== "active";
  const backup = backupPath(job?.evidence);
  return (
    <>
      {!done && <p>{t("nodes.system.settings.sent")}</p>}
      {job && (
        <p role="status">
          <StatusLabel tone={stateTone(job.state)}>{stateLabel(job.state, t)}</StatusLabel>
        </p>
      )}
      {done && job.state === "succeeded" && (
        <p>
          {t("nodes.system.settings.applied")}{" "}
          {backup ? t("nodes.system.settings.backupAt") : t("nodes.system.settings.noBackup")}
          {backup && <UntrustedName className="hx-mono" value={backup} />}
        </p>
      )}
      {done && job.state !== "succeeded" && (
        <RawMessage
          summary={t("nodes.system.settings.notApplied")}
          raw={job.diagnostics?.errorSummary ?? job.stateReason ?? ""}
          source={t("errorReport.server")}
          meta={job.errorCode}
          defaultOpen
        />
      )}
      <p>
        <Link className="hx-text-link" to={`/jobs/${encodeURIComponent(jobId)}`}>
          {t("nodes.power.followJob")}
        </Link>
      </p>
    </>
  );
}

/** Someone changed the file on the host after it was read: both versions whole, and the edit is kept until chosen. */
function Conflict({
  mine,
  theirs,
  onDiscard,
  onReload,
}: {
  mine: string;
  theirs: string | null | undefined;
  onDiscard: () => void;
  onReload: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="hx-conflict" role="alert">
      <StatusLabel tone="warn">{t("nodes.system.settings.conflict")}</StatusLabel>
      <p className="hx-note">{t("conflict.detail")}</p>
      <h3 className="hx-dialog-h3">{t("conflict.yours")}</h3>
      <AnsiLog label={t("conflict.yours")} lines={mine.split("\n")} />
      <h3 className="hx-dialog-h3">{t("conflict.current")}</h3>
      {theirs == null ? (
        <p className="hx-muted">{t("nodes.system.settings.noFile")}</p>
      ) : (
        <AnsiLog label={t("conflict.current")} lines={theirs.split("\n")} />
      )}
      <div className="hx-conflict-actions">
        <Button variant="secondary" onClick={onDiscard}>
          {t("conflict.discard")}
        </Button>
        <Button variant="primary" onClick={onReload}>
          {t("conflict.reload")}
        </Button>
      </div>
    </div>
  );
}

/**
 * Change one unit's settings (SYS-005): what applies now, HazelminX's own file to edit, then the difference with
 * the checks, and where the replaced file is kept. The packages' files are shown and never written. Settings can
 * hold passwords, so what was read stays in this dialog's memory and is dropped with it.
 */
export function UnitSettings({
  node,
  unit,
  initialPlan,
  onClose,
}: {
  node: Node;
  unit: string;
  /** A plan already made, opened from the approvals list: starts at its review. */
  initialPlan?: UnitPlan;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const read = useQuery({
    queryKey: unitKeys.config(node.id, unit),
    queryFn: ({ signal }) => unitsApi.config(node.id, unit, signal),
    enabled: !initialPlan,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const c = read.data?.config;
  const before = c?.own?.content ?? "";
  const [typed, setTyped] = useState<string | null>(null);
  const text = typed ?? before;
  const [plan, setPlan] = useState<UnitPlan | null>(initialPlan ?? null);
  const [jobId, setJobId] = useState<string | null>(null);
  const run = useRunPlan((id) => {
    setJobId(id);
    void client.invalidateQueries({ queryKey: unitKeys.list(node.id) });
  });
  const mayApprove = useMayApprove(plan);
  const make = useMutation({
    mutationFn: async (content: string | null) => {
      const { draft } = await unitsApi.draft(node.id, unit, c?.own?.sha256 ?? null, content);
      return unitsApi.configPlan(node.id, unit, draft);
    },
    onSuccess: (r) => setPlan(r.plan),
  });
  const conflict = isApiError(make.error, "VERSION_MISMATCH")
    ? (make.error.details as { current?: UnitConfig | null })
    : null;
  const step = jobId ? "sent" : plan ? "review" : "edit";
  const body = useStepFocus(step);
  const name = shortName(unit);
  const busy = make.isPending || run.isPending;
  const changed = typed !== null && typed !== before;
  const unreadable = !!c?.own && c.own.content === null;
  const editable = !!c && !c.refusal && !unreadable;
  const file = plan?.changes?.[0];
  const removes = file?.op === "remove";

  // Back to the text: the plan made from the old text is withdrawn, so it does not wait for an approval.
  const back = () => {
    const id = plan?.id;
    setPlan(null);
    run.reset();
    if (id)
      void apiFetch(`/management/v1/change-plans/${encodeURIComponent(id)}/withdraw`, {
        method: "POST",
        body: { reason: "edited again" },
      }).catch(() => undefined);
  };

  const title = t(
    step === "sent"
      ? "nodes.system.settings.sentTitle"
      : step === "review"
        ? "nodes.system.settings.reviewTitle"
        : "nodes.system.settings.title",
    { name },
  );

  const actions =
    step === "sent" ? (
      <Button variant="primary" onClick={onClose}>
        {t("nodes.done")}
      </Button>
    ) : step === "review" ? (
      <>
        {!initialPlan && (
          <Button variant="secondary" onClick={back} disabled={busy}>
            {t("nodes.system.settings.back")}
          </Button>
        )}
        {mayApprove ? (
          <Button
            variant="primary"
            onClick={() => run.mutate(plan!)}
            disabled={busy || hasFailed(plan)}
            loading={run.isPending}
          >
            {t(removes ? "nodes.system.settings.remove" : "nodes.system.settings.apply")}
          </Button>
        ) : (
          <Button variant="primary" onClick={onClose}>
            {t("nodes.done")}
          </Button>
        )}
      </>
    ) : conflict ? null : (
      <>
        {c?.own && !c.refusal && (
          <Button variant="secondary-destructive" onClick={() => make.mutate(null)} disabled={busy}>
            {t("nodes.system.settings.remove")}
          </Button>
        )}
        <Button variant="secondary" onClick={onClose} disabled={busy}>
          {t("nodes.cancel")}
        </Button>
        <Button
          variant="primary"
          onClick={() => make.mutate(text)}
          disabled={busy || !editable || !changed || !text.trim()}
          loading={make.isPending}
        >
          {t("nodes.system.settings.review")}
        </Button>
      </>
    );

  return (
    <AppDialog
      title={title}
      onClose={onClose}
      size="xl"
      busy={busy}
      dirty={changed && (step === "edit" || (step === "review" && mayApprove))}
      actions={actions}
    >
      <div ref={body} tabIndex={-1} role="group" className="hx-dialog-step" aria-label={title}>
        {step === "sent" && <Outcome jobId={jobId!} />}
        {step === "review" && (
          <>
            <ConfirmFacts
              changes={
                <>
                  {t(removes ? "nodes.system.settings.removes" : "nodes.system.settings.writes")}{" "}
                  <UntrustedName className="hx-mono" value={file?.path ?? ""} />
                </>
              }
              interrupts={t("nodes.system.settings.interrupts")}
              untouched={t("nodes.system.settings.untouched")}
              undo={t(file?.op === "add" ? "nodes.system.settings.undoAdd" : "nodes.system.settings.undo")}
            />
            <h3 className="hx-dialog-h3">{t("nodes.system.settings.diff")}</h3>
            <Difference plan={plan!} />
            <PlanChecks plan={plan!} />
            {hasFailed(plan) && <p>{t("nodes.power.planBlocked")}</p>}
            {!mayApprove && (
              <p>
                {t("nodes.system.waitsForOwner")}{" "}
                <Link className="hx-text-link" to={APPROVALS_PATH}>
                  {t("nodes.power.approvals")}
                </Link>
              </p>
            )}
            <RunError error={run.error} />
          </>
        )}
        {step === "edit" && conflict && (
          <Conflict
            mine={text}
            theirs={conflict.current?.own?.content}
            onDiscard={onClose}
            onReload={() => {
              client.setQueryData(unitKeys.config(node.id, unit), { config: conflict.current ?? null, error: null });
              setTyped(null);
              make.reset();
            }}
          />
        )}
        {step === "edit" && !conflict && (
          <>
            {read.isPending && <p className="hx-note">{t("nodes.system.reading")}</p>}
            <NodeError error={read.error} />
            {read.data?.error && <ReadFailed failure={read.data.error} />}
            {c?.refusal && (
              <Notice tone="warn">
                {t("nodes.system.settings.refused")}
                <div className="hx-sub" lang="en">
                  <UntrustedName value={c.refusal} />
                </div>
              </Notice>
            )}
            {c?.needsReload && <Notice tone="warn">{t("nodes.system.settings.needsReload")}</Notice>}
            {unreadable && !c?.refusal && <Notice tone="warn">{t("nodes.system.settings.notText")}</Notice>}
            {editable && (
              <>
                <InputArea
                  label={t("nodes.system.settings.label")}
                  description={t("nodes.system.settings.hint")}
                  value={text}
                  rows={Math.min(18, Math.max(8, text.split("\n").length + 1))}
                  placeholder={"[Service]\nRestart=on-failure"}
                  className="hx-mono hx-code-area"
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setTyped(e.target.value)}
                />
                <p className="hx-note">
                  {t("nodes.system.settings.savedAs")} <UntrustedName className="hx-mono" value={c.ownPath} />
                </p>
                {c.own && !text.trim() && <p className="hx-note">{t("nodes.system.settings.emptied")}</p>}
              </>
            )}
            {c && (c.files ?? []).length > 0 && (
              <ConfirmDetails hint={t("nodes.system.settings.filesHint", { count: c.files.length })}>
                {c.files.map((f) => (
                  <section key={f.path}>
                    <h3 className="hx-dialog-h3">
                      <UntrustedName className="hx-mono" value={f.path} />
                    </h3>
                    {f.content === null ? (
                      <p className="hx-muted">{t("nodes.system.settings.notShown")}</p>
                    ) : (
                      <AnsiLog label={f.path} lines={f.content.replace(/\n$/, "").split("\n")} />
                    )}
                  </section>
                ))}
              </ConfirmDetails>
            )}
            <NodeError error={make.error} />
          </>
        )}
      </div>
    </AppDialog>
  );
}
