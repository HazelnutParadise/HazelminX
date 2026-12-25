import { PAGES } from "../app/navigation";
import type { Plan } from "../projects/api";
import { nodeHref } from "../nodes/paths";
import { deploysHref } from "../projects/paths";

/** 活動 › 待批准. */
export const APPROVALS_PATH = `${PAGES.activity.path}/approvals`;

/** The job panel, open over 活動. */
export const jobHref = (id: string) => `${PAGES.activity.path}?${new URLSearchParams({ job: id }).toString()}`;

/** Plan.state of a plan still waiting for its approval (plans.StateAwaitingApproval). */
export const AWAITING = "awaiting_approval";
/** Plan.kind of a Compose deployment (composedeploy.KindDeploy). */
const KIND_DEPLOY = "compose.deploy";
/** Plan.kind of a host restart or power-off (hostpower.Kind); it is reviewed on the host's page. */
const KIND_POWER = "host.power";
/** The host page's query parameter that opens the review of such a plan. */
export const POWER_PLAN_PARAM = "power-plan";

/** Plan.kind of a systemd unit's action and of its settings (hostunits.Kind, ConfigKind). */
const KIND_UNITS = ["host.unit", "host.unit-config"];
/** The host's 系統 tab opens the review of such a plan from this query parameter. */
export const UNIT_PLAN_PARAM = "unit-plan";

/** Plan.kind of a package change and of a package source (hostpackages.Kind, SourceKind). */
export const PACKAGE_KIND = "host.packages";
export const SOURCE_KIND = "host.package-source";
/** The host's 套件 view opens the review of such a plan from this query parameter. */
export const PACKAGE_PLAN_PARAM = "package-plan";

/** Plan.kind of a change to a process and to an account (hostprocesses.Kind, hostaccounts.Kind). */
export const PROCESS_KIND = "host.process";
export const ACCOUNT_KIND = "host.account";
/** The host's 程序 and 使用者 views open the review of such a plan from these query parameters. */
export const PROCESS_PLAN_PARAM = "process-plan";
export const ACCOUNT_PLAN_PARAM = "account-plan";

export const approvalKeys = { awaiting: ["change-plans", "awaiting"] as const };

/**
 * Where a plan is reviewed and approved. Only kinds with a screen have one; a plan of another kind is listed
 * with a note instead of a link that leads nowhere.
 */
export function planHref(pl: Plan): string | null {
  if (pl.kind === KIND_POWER) {
    const nodeId = ((pl.params ?? {}) as { nodeId?: string }).nodeId;
    return nodeId && pl.id ? `${nodeHref(nodeId)}?${POWER_PLAN_PARAM}=${encodeURIComponent(pl.id)}` : null;
  }
  if (KIND_UNITS.includes(pl.kind ?? "")) {
    const nodeId = ((pl.params ?? {}) as { nodeId?: string }).nodeId;
    return nodeId && pl.id ? `${nodeHref(nodeId)}/system?${UNIT_PLAN_PARAM}=${encodeURIComponent(pl.id)}` : null;
  }
  if (pl.kind === PACKAGE_KIND || pl.kind === SOURCE_KIND) {
    const nodeId = ((pl.params ?? {}) as { nodeId?: string }).nodeId;
    return nodeId && pl.id
      ? `${nodeHref(nodeId)}/system/packages?${PACKAGE_PLAN_PARAM}=${encodeURIComponent(pl.id)}`
      : null;
  }
  if (pl.kind === PROCESS_KIND || pl.kind === ACCOUNT_KIND) {
    const nodeId = ((pl.params ?? {}) as { nodeId?: string }).nodeId;
    const [view, param] =
      pl.kind === PROCESS_KIND ? ["processes", PROCESS_PLAN_PARAM] : ["accounts", ACCOUNT_PLAN_PARAM];
    return nodeId && pl.id ? `${nodeHref(nodeId)}/system/${view}?${param}=${encodeURIComponent(pl.id)}` : null;
  }
  if (pl.kind !== KIND_DEPLOY) return null;
  const params = (pl.params ?? {}) as { projectId?: string; environmentId?: string };
  if (!params.projectId || !params.environmentId || !pl.id) return null;
  return `${deploysHref(params.projectId, params.environmentId)}?plan=${encodeURIComponent(pl.id)}`;
}
