import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { useSession } from "../../auth/session";
import { StatusPill } from "../../components/StatusPill";
import { AWAITING, APPROVALS_PATH } from "../../jobs/paths";
import { powerApi } from "../api";
import { NodeError } from "../parts";
import type { UnitPlan } from "./api";
import { checkText } from "./model";

/** Approves a plan where it still needs that, and runs it. Pressing again after a failure never runs it twice. */
export function useRunPlan(onSent: (jobId: string) => void) {
  const approved = useRef(new Set<string>());
  const requestId = useRef(crypto.randomUUID());
  return useMutation({
    mutationFn: async (pl: UnitPlan) => {
      if (pl.state === AWAITING && !approved.current.has(pl.id)) {
        await powerApi.approve(pl.id, pl.digest);
        approved.current.add(pl.id);
      }
      return powerApi.execute(pl.id, pl.digest, requestId.current);
    },
    onSuccess: (r) => onSent(r.jobId),
  });
}

/** Whether this account can approve the plan: a high-risk one takes a global owner. Core decides again. */
export function useMayApprove(pl: UnitPlan | null | undefined): boolean {
  const session = useSession();
  if (!pl?.approval?.ownerRequired || pl.state !== AWAITING) return true;
  if (session.status !== "signed-in") return false;
  return session.session.assignments.some((a) => a.role === "owner" && a.scope.kind === "global");
}

const TONE = { failed: "danger", high_risk: "danger", warning: "warn" } as const;
const STATUS = { failed: "failed", high_risk: "high_risk", warning: "warning", pass: "pass" } as const;

export const hasFailed = (pl: UnitPlan | null | undefined) => (pl?.checks ?? []).some((c) => c.status === "failed");

/** The checks of a plan, each with what it means. Evidence lines are what the check is about. */
export function PlanChecks({ plan }: { plan: UnitPlan }) {
  const { t } = useTranslation();
  const checks = plan.checks ?? [];
  if (checks.length === 0) return null;
  return (
    <ul className="hx-job-list hx-unit-checks" aria-label={t("nodes.power.checks")}>
      {checks.map((c) => (
        <li key={c.id}>
          <StatusPill tone={TONE[c.status as keyof typeof TONE] ?? "ok"}>
            {t(`nodes.system.checkStatus.${STATUS[c.status as keyof typeof STATUS] ?? "pass"}`)}
          </StatusPill>
          <span>{checkText(c, t)}</span>
        </li>
      ))}
    </ul>
  );
}

/** A run that failed: often because someone else has to approve, so it says where the plan waits. */
export function RunError({ error }: { error: unknown }) {
  const { t } = useTranslation();
  if (!error) return null;
  return (
    <>
      <NodeError error={error} />
      <p className="hx-muted">
        {t("nodes.power.approveElsewhere")}{" "}
        <Link className="hx-text-link" to={APPROVALS_PATH}>
          {t("nodes.power.approvals")}
        </Link>
      </p>
    </>
  );
}

/**
 * Moves the focus to the dialog's body when its screen changes: the button that was pressed is gone, and the
 * new screen is read out. The first screen keeps the focus the dialog gave it.
 */
export function useStepFocus(step: string): RefObject<HTMLDivElement | null> {
  const body = useRef<HTMLDivElement>(null);
  const shown = useRef(step);
  useEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    body.current?.focus();
  }, [step]);
  return body;
}
