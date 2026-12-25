import { Button } from "@cloudflare/kumo/components/button";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Notice } from "../../auth/parts";
import { AppDialog } from "../../components/AppDialog";
import { ConfirmFacts } from "../../components/ConfirmFacts";
import { UntrustedName } from "../../components/UntrustedText";
import { APPROVALS_PATH } from "../../jobs/paths";
import type { Node } from "../api";
import { NodeError } from "../parts";
import { unitKeys, unitsApi, type UnitPlan, type Verb } from "./api";
import { affectedNames, hasFailed, interruptsVerb, shortName } from "./model";
import { useMayApprove, useRunPlan, useStepFocus } from "./hooks";
import { PlanChecks, RunError } from "./plan";
import { ReadFailed } from "./parts";

/** Names of units in a sentence, each drawn as text from the host. */
function Names({ names }: { names: string[] }) {
  const { t } = useTranslation();
  return (
    <>
      {names.map((n, i) => (
        <span key={n}>
          {i > 0 && t("nodes.listSeparator")}
          <UntrustedName value={shortName(n)} />
        </span>
      ))}
    </>
  );
}

/**
 * Start, stop, restart, reload or change start-at-boot of one unit (SYS-004). The dialog reads the unit first,
 * so its four answers name what stops along with it. Pressing the button makes the plan, and runs it at once
 * only when the plan says what the dialog said; anything new is shown and takes another press.
 */
export function UnitActionDialog({
  node,
  unit,
  verb,
  initialPlan,
  onClose,
}: {
  node: Node;
  unit: string;
  verb: Verb;
  /** A plan already made, opened from the approvals list. */
  initialPlan?: UnitPlan;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const one = useQuery({
    queryKey: unitKeys.one(node.id, unit),
    queryFn: ({ signal }) => unitsApi.one(node.id, unit, signal),
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  const u = one.data?.report?.units?.[0];
  const dep = one.data?.report?.dependencies;
  const [plan, setPlan] = useState<UnitPlan | null>(initialPlan ?? null);
  const [jobId, setJobId] = useState<string | null>(null);
  const run = useRunPlan((id) => {
    setJobId(id);
    void client.invalidateQueries({ queryKey: unitKeys.list(node.id) });
  });
  const mayApprove = useMayApprove(plan);
  const cutsOff = interruptsVerb(verb);
  const alsoStops = plan ? affectedNames(plan) : cutsOff ? [...(dep?.alsoStops ?? [])].sort() : [];
  const triggers = verb === "stop" ? (u?.triggeredBy ?? []) : [];
  const create = useMutation({
    mutationFn: () => unitsApi.plan(node.id, unit, verb),
    onSuccess: ({ plan: pl }) => {
      const same = JSON.stringify(affectedNames(pl)) === JSON.stringify(alsoStops);
      const told = (pl.checks ?? []).every((c) => c.id === "started-again" && triggers.length > 0);
      setPlan(pl);
      if (same && told && !hasFailed(pl) && !pl.approval.ownerRequired) run.mutate(pl);
    },
  });
  const busy = create.isPending || run.isPending;
  const step = jobId ? "sent" : "confirm";
  const body = useStepFocus(step);
  const name = shortName(unit);
  const verbText = t(`nodes.system.verb.${verb}`);
  const refused = cutsOff && !!dep?.carriesPlatform;
  const title = t(step === "sent" ? "nodes.system.sentTitle" : "nodes.system.confirmTitle", { verb: verbText, name });
  const waitsForOwner = !!plan && !mayApprove;

  const actions =
    step === "sent" || waitsForOwner ? (
      <Button variant="primary" onClick={onClose}>
        {t("nodes.done")}
      </Button>
    ) : (
      <>
        <Button variant="secondary" onClick={onClose} disabled={busy}>
          {t("nodes.cancel")}
        </Button>
        <Button
          variant={verb === "stop" ? "destructive" : "primary"}
          onClick={() => (plan ? run.mutate(plan) : create.mutate())}
          disabled={busy || refused || hasFailed(plan) || (!plan && !u)}
          loading={busy}
        >
          {verbText}
        </Button>
      </>
    );

  return (
    <AppDialog title={title} onClose={onClose} busy={busy} actions={actions}>
      <div ref={body} tabIndex={-1} role="group" className="hx-dialog-step" aria-label={title}>
        {step === "sent" ? (
          <>
            <p>{t("nodes.system.sent")}</p>
            <p>
              <Link className="hx-text-link" to={`/jobs/${encodeURIComponent(jobId!)}`}>
                {t("nodes.power.followJob")}
              </Link>
            </p>
          </>
        ) : (
          <>
            {refused && <Notice tone="danger">{t("nodes.system.check.carries-platform")}</Notice>}
            <ConfirmFacts
              changes={
                <>
                  {t(`nodes.system.effect.${verb}`, { name })}
                  {triggers.length > 0 && (
                    <div>
                      {t("nodes.system.startedAgain")} <Names names={triggers} />
                    </div>
                  )}
                </>
              }
              interrupts={
                one.isPending && !plan ? (
                  t("nodes.system.reading")
                ) : !plan && !u ? (
                  t("nodes.system.interruptUnknown")
                ) : !cutsOff ? (
                  t("nodes.system.interruptNone")
                ) : (
                  <>
                    <div>{t(`nodes.system.interrupt.${verb}`, { name })}</div>
                    {alsoStops.length > 0 && (
                      <div>
                        {t(`nodes.system.along.${verb}`)} <Names names={alsoStops} />
                      </div>
                    )}
                  </>
                )
              }
              untouched={t("nodes.system.untouched")}
              undo={t(
                alsoStops.length > 0 && verb === "stop" ? "nodes.system.undoStopAll" : `nodes.system.undo.${verb}`,
              )}
            />
            {one.data?.error && !plan && <ReadFailed failure={one.data.error} />}
            {one.isError && !plan && <NodeError error={one.error} />}
            {plan && !run.isPending && (
              <>
                {hasFailed(plan) ? (
                  <p>{t("nodes.power.planBlocked")}</p>
                ) : waitsForOwner ? (
                  <p>
                    {t("nodes.system.waitsForOwner")}{" "}
                    <Link className="hx-text-link" to={APPROVALS_PATH}>
                      {t("nodes.power.approvals")}
                    </Link>
                  </p>
                ) : null}
                <PlanChecks plan={plan} />
              </>
            )}
            <NodeError error={create.error} />
            <RunError error={run.error} />
          </>
        )}
      </div>
    </AppDialog>
  );
}
