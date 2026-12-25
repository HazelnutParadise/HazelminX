import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { Node } from "../nodes/api";
import { usePermission } from "../nodes/hooks";
import { hostStatus, HOST_WRITE } from "../nodes/status";
import { usePlatformBlock } from "../shell/platform";
import { packageKeys, packagesApi } from "./api";

export const HOST_READ = "host:read";
/** Asking for updates makes the host's package manager work: only again when asked, or after this long. */
export const UPDATES_STALE_MS = 10 * 60_000;

export const updatesQuery = (nodeId: string) => ({
  queryKey: packageKeys.updates(nodeId),
  queryFn: ({ signal }: { signal: AbortSignal }) => packagesApi.updates(nodeId, signal),
  staleTime: UPDATES_STALE_MS,
  refetchOnWindowFocus: false,
  retry: false,
});

/** Why the host's packages cannot be changed now, or null; `pending` while the roles are still being read. */
export function useChangeBlock(): (node: Node) => { why: string | null; pending: boolean } {
  const { t } = useTranslation();
  const blocked = usePlatformBlock();
  const can = usePermission(HOST_WRITE);
  return (node) => {
    const allowed = can(node.id);
    const why =
      blocked ??
      (allowed === false
        ? t("packages.needWrite")
        : hostStatus(node).key !== "online"
          ? t("packages.needOnline")
          : null);
    return { why, pending: allowed === undefined };
  };
}

export function useHostUpdates(node: Node, enabled: boolean) {
  return useQuery({ ...updatesQuery(node.id), enabled });
}
