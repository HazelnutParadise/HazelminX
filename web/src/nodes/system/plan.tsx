import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { StatusLabel } from "../../components/StatusLabel";
import { APPROVALS_PATH } from "../../jobs/paths";
import { NodeError } from "../parts";
import type { UnitPlan } from "./api";
import { checkText } from "./model";

const TONE = { failed: "danger", high_risk: "danger", warning: "warn" } as const;
const STATUS = { failed: "failed", high_risk: "high_risk", warning: "warning", pass: "pass" } as const;

/** The checks of a plan, each with what it means. Evidence lines are what the check is about. */
export function PlanChecks({ plan }: { plan: UnitPlan }) {
  const { t } = useTranslation();
  const checks = plan.checks ?? [];
  if (checks.length === 0) return null;
  return (
    <ul className="hx-job-list hx-unit-checks" aria-label={t("nodes.power.checks")}>
      {checks.map((c) => (
        <li key={c.id}>
          <StatusLabel tone={TONE[c.status as keyof typeof TONE] ?? "ok"}>
            {t(`nodes.system.checkStatus.${STATUS[c.status as keyof typeof STATUS] ?? "pass"}`)}
          </StatusLabel>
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
