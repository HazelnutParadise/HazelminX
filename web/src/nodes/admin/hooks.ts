import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router";
import { usePlatformBlock } from "../../shell/platform";
import type { Node } from "../api";
import { usePermission } from "../hooks";
import { hostStatus, HOST_WRITE } from "../status";

/** Why nothing on the host can be changed now, or null; `pending` while the roles are still being read. */
export function useHostBlock(node: Node): { why: string | null; pending: boolean } {
  const { t } = useTranslation();
  const blocked = usePlatformBlock();
  const allowed = usePermission(HOST_WRITE)(node.id);
  const why =
    blocked ??
    (allowed === false
      ? t("nodes.admin.needWrite")
      : hostStatus(node).key !== "online"
        ? t("nodes.admin.needOnline")
        : null);
  return { why, pending: allowed === undefined };
}

/** One query parameter of a list, kept in the address; empty takes it out. */
export function useParam(key: string): [string, (value: string) => void] {
  const [params, setParams] = useSearchParams();
  return [
    params.get(key) ?? "",
    (value) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (value) next.set(key, value);
          else next.delete(key);
          return next;
        },
        { replace: true },
      ),
  ];
}
