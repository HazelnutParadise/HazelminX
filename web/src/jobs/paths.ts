import { PAGES } from "../app/navigation";
import type { Plan } from "../projects/api";
import { deploysHref } from "../projects/paths";

/** 活動 › 待批准. */
export const APPROVALS_PATH = `${PAGES.activity.path}/approvals`;

/** Plan.state of a plan still waiting for its approval (plans.StateAwaitingApproval). */
export const AWAITING = "awaiting_approval";
/** Plan.kind of a Compose deployment (composedeploy.KindDeploy). */
const KIND_DEPLOY = "compose.deploy";

export const approvalKeys = { awaiting: ["change-plans", "awaiting"] as const };

/**
 * Where a plan is reviewed and approved. Only kinds with a screen have one; a plan of another kind is listed
 * with a note instead of a link that leads nowhere.
 */
export function planHref(pl: Plan): string | null {
  if (pl.kind !== KIND_DEPLOY) return null;
  const params = (pl.params ?? {}) as { projectId?: string; environmentId?: string };
  if (!params.projectId || !params.environmentId || !pl.id) return null;
  return `${deploysHref(params.projectId, params.environmentId)}?plan=${encodeURIComponent(pl.id)}`;
}
