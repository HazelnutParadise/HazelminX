import { useQuery } from "@tanstack/react-query";
import { useSession } from "../auth/session";
import { nodeKeys, nodesApi } from "../nodes/api";

/**
 * Who may use GitHub connections (core/internal/api/github.go `githubCanUse`): projects:deploy on any scope, or
 * platform:write on the global scope. `manage` is the latter alone, which registering or removing Apps needs.
 * Undefined while loading. Core checks again on every call: this only decides how the screen is drawn.
 */
export function useGitHubPermissions(): { use: boolean | undefined; manage: boolean | undefined } {
  const session = useSession();
  const roles = useQuery({ queryKey: nodeKeys.roles, queryFn: nodesApi.roles, staleTime: 5 * 60_000 });
  if (session.status !== "signed-in" || !roles.data) return { use: undefined, manage: undefined };
  const grants = new Map(roles.data.roles.map((r) => [r.role, r.actions]));
  const has = (role: string, action: string) => {
    const actions = grants.get(role) ?? [];
    return actions.includes("*") || actions.includes(action);
  };
  const manage = session.session.assignments.some((a) => a.scope.kind === "global" && has(a.role, "platform:write"));
  const deploy = session.session.assignments.some((a) => has(a.role, "projects:deploy"));
  return { use: manage || deploy, manage };
}
